import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomBytes } from 'node:crypto';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { PendingResetStartSetInputV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, projectExternalActionPendingResetStartAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionHttpBodyV1,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1,
  EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => vi.restoreAllMocks());

function fixture(protocolVersion = 4, weeklyClock?: { observedAtMs: number; resetAtMs: number }) {
  const observedAtMs = weeklyClock?.observedAtMs ?? 250;
  const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'account' } };
  const recordKey = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
  const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
    providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'subject' }, observedAtMs, fetchedAtMs: observedAtMs,
    staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
    meters: [{ meterId: 'weekly', label: 'Weekly', used: 50, limit: 100, utilizationPct: 50, unit: 'requests',
      resetsAt: weeklyClock?.resetAtMs ?? 1000, windowDurationMs: weeklyClock ? 7 * 24 * 60 * 60 * 1000 : 1000, status: 'ok', details: {} }] });
  const reset = { source, recordId: snapshot.recordId, meterId: 'weekly', witness: { id: 'accepted', observedAtMs } };
  const requestedAction = { v: 1 as const, kind: 'reset_start' as const, reset };
  const record = (value = snapshot) => ({ content: { t: 'plain', v: value }, metadata: {
    fetchedAt: value.fetchedAtMs, staleAfterMs: value.staleAfterMs, status: 'ok' }, sources: [source] });
  const features = FeaturesResponseSchema.parse({ features: { sharing: { session: { enabled: true }, public: { enabled: true },
    contentKeys: { enabled: true }, pendingQueueV2: { enabled: true } } }, capabilities: { session: { pendingInput: { protocolVersion } } } });
  const deps = createCliActionDeps({ token: 'account-token', credentials: { token: 'account-token', encryption: null },
    sessionId: 'session', mode: 'plain', ctx: null, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
  return { source, snapshot, reset, requestedAction, record, features, deps };
}

/** This host can't read the Account's Automations, and a change says so. */
const automationNotices = [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }];

describe('CLI reset start admission', () => {
  it.each([undefined, 'run/one'])('restores discarded Pending through CLI composition for recipient %s', async targetExecutionRunId => {
    const { deps } = fixture();
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const controller = new AbortController();
    expect(await createActionExecutor(deps).execute('session.pending.requeue', {
      sessionId: 'session/one', localId: 'input/one', ...(targetExecutionRunId ? { targetExecutionRunId } : {}),
    }, { surface: 'cli', authority: 'present_user', signal: controller.signal,
      presentUserConfirmation: { actionId: 'session.pending.requeue' } })).toEqual({ ok: true, result: { ok: true }, automationNotices });
    const recipient = targetExecutionRunId ? '/execution-runs/run%2Fone' : '';
    expect(post).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/session%2Fone${recipient}/pending/input%2Fone/restore`), {},
      expect.objectContaining({ signal: controller.signal, headers: expect.objectContaining({ Authorization: 'Bearer account-token' }) }));
  });

  it.each([
    [409, 'delivery-settlement-conflict', { errorCode: 'delivery-settlement-conflict', error: expect.stringContaining('may already have received it') }],
    [404, 'not-found', { errorCode: 'not-found', error: expect.stringContaining('no longer waiting') }],
    // The status alone says nothing about this message.
    [409, 'another-conflict', { errorCode: 'action_failed' }],
  ])('answers a requeue by the reason Home names (%i %s)', async (status, homeReason, failure) => {
      const { deps } = fixture();
      const origin = 'http://pending-requeue-refusal.home.test';
      const app = fastify();
      app.post('/v2/sessions/*', async (_request, reply) => reply.code(status).send({ error: homeReason }));
      const restore = installAxiosFastifyAdapter({ app, origin });
      try {
        expect(await runWithServerHttpBaseUrl(origin, () => createActionExecutor(deps).execute('session.pending.requeue',
          { sessionId: 'session', localId: 'one-input' },
          { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'session.pending.requeue' } })))
          .toMatchObject({ ok: false, ...failure });
      } finally {
        restore();
        await app.close();
      }
    });

  it.each([false, undefined])('preserves the explicit inactive-resume choice (%s) through the pending Action', async resumeWhenAvailable => {
    const { deps } = fixture();
    const requestedAction = { v: 1, kind: 'enqueue' } as const;
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, requestedAction } });
    expect(await createActionExecutor(deps).execute('session.pending.action.set', {
      sessionId: 'session/one', localId: 'input/one', requestedAction,
      ...(resumeWhenAvailable !== undefined ? { resumeWhenAvailable } : {}),
    }, { surface: 'ui', authority: 'present_user', presentUserConfirmation: { actionId: 'session.pending.action.set' } }))
      .toEqual({ ok: true, result: { didUpdate: true, requestedAction }, automationNotices });
    expect(patch).toHaveBeenCalledWith(expect.stringContaining('/v2/sessions/session%2Fone/pending/input%2Fone/action'),
      { requestedAction, ...(resumeWhenAvailable !== undefined ? { resumeWhenAvailable } : {}) },
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer account-token' }) }));
  });

  it.each(['session.pending.markHandled', 'session.pending.dismiss', 'session.pending.sendAsNew'] as const)(
    'delivers %s through the registered Action and existing pending HTTP owner', async actionId => {
      const { deps } = fixture();
      const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true, newLocalId: 'replacement' } });
      const targetExecutionRunId = actionId === 'session.pending.markHandled' ? undefined : 'run/one';
      const input = { sessionId: 'session/one', localId: 'input/one', ...(targetExecutionRunId ? { targetExecutionRunId } : {}) };
      expect(await createActionExecutor(deps).execute(actionId, input, { surface: 'ui', authority: 'present_user',
        presentUserConfirmation: { actionId } })).toEqual({ ok: true,
          result: actionId === 'session.pending.sendAsNew' ? { newLocalId: 'replacement' } : { ok: true }, automationNotices });
      const action = actionId === 'session.pending.markHandled' ? 'handled' : actionId === 'session.pending.dismiss' ? 'dismiss' : 'send-as-new';
      const owner = targetExecutionRunId ? '/execution-runs/run%2Fone' : '';
      expect(post).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/session%2Fone${owner}/pending/input%2Fone/delivery/${action}`), {},
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer account-token' }) }));
    });

  it.each([[false, 0, undefined], [true, 0, undefined], [true, 1_000, 'present_user'], [true, 4_000, 'account_automation']] as const)(
    'admits the witnessed future window through one pending mutation (initial %s, reset-clock change %i ms, sent by %s)', async (initial, driftMs, authority) => {
    const resetAtMs = 1_800_000_120_000;
    const observedAtMs = resetAtMs - 20_000;
    const { source, snapshot, reset, record, deps } = fixture(4, { observedAtMs, resetAtMs });
    // A plain Account's Home reads the usage itself, so the time tells it nothing new.
    const requestedAction = { v: 1 as const, kind: 'reset_start' as const, reset: { ...reset, resetAtMs } };
    const current = { ...snapshot, observedAtMs: observedAtMs + 500, fetchedAtMs: observedAtMs + 500,
      meters: snapshot.meters.map(meter => ({ ...meter, resetsAt: resetAtMs + driftMs })) };
    vi.spyOn(Date, 'now').mockReturnValue(current.observedAtMs);
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).endsWith('/encryption/currentness')
      ? { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
      : String(url).includes('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: current.fetchedAtMs, staleAfterMs: 1000 }
      : String(url).includes('/history') ? { entries: [{ id: 'accepted', observedAtMs, record: record() }], nextCursor: null }
      : record(current) }));
    const post = vi.spyOn(axios, 'post').mockImplementation(async url => ({ status: 200,
      data: String(url).endsWith('/reset-starts/read') ? { entries: [] } : { ok: true, didWrite: true } }));
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, requestedAction } });
    const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'prepared work' } } };
    const result = await deps.sessionPendingResetStartSet!({ sessionId: 'session', localId: 'one-input', reset,
      ...(initial ? { initialInput: { content, targetMachineId: 'machine' } } : {}), context: { surface: 'cli', ...(authority ? { authority } : {}) } });
    expect(result).toEqual({ didUpdate: true, requestedAction });
    const inputs = post.mock.calls.filter(([url]) => String(url).endsWith('/sessions/session/pending'));
    expect(inputs).toHaveLength(initial ? 1 : 0);
    if (initial) {
      expect(inputs[0]?.[1]).toEqual({ localId: 'one-input', content, messageRole: 'user', targetMachineId: 'machine',
        // Only a person's own message goes without the mark.
        requestedAction, ...(authority === 'present_user' ? {} : { automatedInput: true }) });
      expect(patch).not.toHaveBeenCalled();
    } else expect(patch).toHaveBeenCalledOnce();
  });

  it.each([
    { initial: true, refusal: { error: 'invalid-params', code: 'session_input_target_update_required' }, errorCode: 'session_input_target_update_required' },
    { initial: false, refusal: { error: 'reset-start-unsupported' }, errorCode: 'reset_start_unsupported' },
  ])('keeps the Home refusal $errorCode when it declines the hold, and says why', async ({ initial, refusal, errorCode }) => {
    const { source, snapshot, reset, record, deps } = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(500);
    const origin = 'http://pending-reset-refusal.home.test';
    const app = fastify();
    app.get('/v1/account/encryption/currentness', async () => (
      { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/*', async request => request.url.includes('/sources/resolve')
      ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 }
      : request.url.includes('/history') ? { entries: [{ id: 'accepted', observedAtMs: 250, record: record() }], nextCursor: null } : record());
    app.route({ method: ['POST', 'PATCH'], url: '/v2/sessions/*', handler: async (_request, reply) =>
      reply.code(initial ? 400 : 409).send(refusal) });
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'prepared work' } } };
      expect(await runWithServerHttpBaseUrl(origin, () => createActionExecutor(deps).execute('session.pending.resetStart.set', {
        sessionId: 'session', localId: 'one-input', reset, ...(initial ? { initialInput: { content, targetMachineId: 'machine' } } : {}),
      }, { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'session.pending.resetStart.set' } })))
        .toMatchObject({ ok: false, errorCode, error: "This Session's computer can't hold this message until the reset. Updating Happier on that computer or choosing the reset in the app may help." });
    } finally {
      restore();
      await app.close();
    }
  });

  it.each([
    { name: 'an encrypted Account on another person’s computer', custodian: 'friend', mode: 'e2ee', sendsTime: true },
    { name: 'an encrypted Account on its own computer', custodian: 'person', mode: 'e2ee', sendsTime: false },
    { name: 'a plain Account on another person’s computer', custodian: 'friend', mode: 'plain', sendsTime: true },
    { name: 'a plain Account on its own computer', custodian: 'person', mode: 'plain', sendsTime: true },
  ] as const)('keeps the reset time from the Home only for an encrypted Account on its own computer: $name', async ({ custodian, mode, sendsTime }) => {
    const { source, snapshot, reset, record, features } = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(500);
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'person' })).toString('base64url')}.fixture`;
    const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const quota = mode === 'plain' ? record() : { ...record(), content: { t: 'encrypted' as const, c: sealProviderAccountUsageSnapshot({
      material: encryption, writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), randomBytes, snapshot }).ciphertext } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      return { status: 200, data: path.endsWith('/encryption/currentness')
        ? createAccountEncryptionCurrentnessFixture(mode === 'plain' ? {} : { mode, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
          nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(encryption.secret)).publicKey) })
        : path.endsWith('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 }
        : path.endsWith('/history') ? { entries: [{ id: 'accepted', observedAtMs: 250, record: quota }], nextCursor: null }
        : path === '/v2/sessions/session' ? { session: createSessionRecordFixture({ id: 'session', encryptionMode: 'plain', share: null, ownerAccountId: 'person',
          metadata: JSON.stringify({ machineId: 'machine', path: '/repo' }), dataEncryptionKey: null }) }
        : path === '/v1/machines/machine' ? { machine: { id: 'machine', active: true, revokedAt: null, replacedByMachineId: null, access: { role: custodian === 'person' ? 'manage' : 'use', accessState: 'ready', resourceMode: 'plain',
          recipientEnvelope: null, custodian: { accountId: custodian, displayName: custodian } } } }
        : quota };
    });
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => ({ status: 200,
      data: { ok: true, didUpdate: true, requestedAction: (body as { requestedAction: unknown }).requestedAction } }));
    const deps = createCliActionDeps({ token, credentials: { token, encryption: mode === 'plain' ? null : encryption }, sessionId: 'session', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    expect(await deps.sessionPendingResetStartSet!({ sessionId: 'session', localId: 'held', reset, context: { surface: 'cli', authority: 'present_user' } }))
      .toMatchObject({ didUpdate: true });
    expect(patch.mock.calls[0]?.[1]).toEqual({ requestedAction: { v: 1, kind: 'reset_start',
      reset: { ...reset, ...(sendsTime ? { resetAtMs: 1000 } : {}) } } });
  });

  it('opens the agent Session requester’s quota on a different installed Account and refuses foreign custody', async () => {
    const { source, snapshot, reset, requestedAction, record, features } = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(500);
    const home = 'home';
    const origin = 'http://pending-reset.home.test';
    const machine = { machineId: 'machine', installationId: 'installation' };
    const keys = installationKeyPairFixture();
    const accountId = 'agent-session-account';
    const custodianAccountId = 'installed-account';
    const token = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
    const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const credentials = { token: token(accountId), encryption };
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(encryption.secret)).publicKey),
    });
    const quota = { ...record(), content: { t: 'encrypted' as const, c: sealProviderAccountUsageSnapshot({
      material: encryption, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      randomBytes, snapshot,
    }).ciphertext } };
    const input = PendingResetStartSetInputV1Schema.parse({ sessionId: 'session', localId: 'held-input', reset });
    const target = { kind: 'session' as const, sessionId: input.sessionId };
    const actionId = 'session.pending.resetStart.set';
    const requestId = 'pending-reset-request';
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-set', binding: {
      accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'e2ee',
      serverIdentityId: home, ...machine, actionId, requestId, requestEnvelopeDigest: 'a'.repeat(43), target,
      pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1(input),
      sessionActionOrigin: { v: 1, requestId, caller: { kind: 'session', sessionId: input.sessionId, starterDepth: 0, turnDepth: 1 },
        sourceTurnId: 'agent-turn', callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } },
      sessionActionSource: machine,
    } });
    const app = fastify();
    const effects: unknown[] = [];
    app.route({ method: ['GET', 'POST', 'PATCH'], url: '/*', handler: async (request, reply) => {
      const path = request.url.split('?')[0];
      if (request.headers.authorization === `Bearer ${credentials.token}` && path === '/v1/account/encryption/currentness') {
        return currentness;
      }
      const frame = decodeExternalActionHttpBodyV1(request.body);
      const method = request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1
        ? 'GET' : request.method;
      if (request.headers.authorization || !frame || frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== root.token
        || !verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: actionId, target,
          installationId: machine.installationId, requestId, method, path: request.url, body: frame.body,
          signature: String(frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })) {
        return reply.code(403).send({ error: 'action_forbidden' });
      }
      if (path === '/v1/account/encryption/currentness' && method === 'GET') return currentness;
      if (path.endsWith('/sources/resolve') && method === 'GET') {
        return { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 };
      }
      if (path.endsWith('/record') && method === 'GET') return quota;
      if (path.endsWith('/history') && method === 'GET') {
        return { entries: [{ id: reset.witness.id, observedAtMs: reset.witness.observedAtMs, record: quota }], nextCursor: null };
      }
      if (path === '/v2/sessions/session/pending/held-input/action' && method === 'PATCH') {
        effects.push(frame.body);
        return { ok: true, didUpdate: true, requestedAction };
      }
      return reply.code(404).send({ error: 'unexpected_request' });
    } });
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const signed = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
        serverId: home, serverIdentityId: home, serverHttpBaseUrl: origin, target, installationId: machine.installationId,
        privateKey: keys.secretKey, rootAdmitted: true, resolvedTargetAdmitted: true });
      expect(signed).not.toBeNull();
      const bootstrap = { credentials, attribution: { serverId: home, accountId, ...machine },
        serverHttpBaseUrl: origin, isCurrent: async () => true, getBoundSessionId: () => input.sessionId };
      const projection = await projectRequesterAccountActionAuthorization({ authorization: signed!, serverIdentityId: home, bootstrap });
      expect(projection).not.toBeNull();
      expect(await projectRequesterAccountActionAuthorization({ authorization: signed!, serverIdentityId: home,
        bootstrap: { ...bootstrap, attribution: { ...bootstrap.attribution, accountId: custodianAccountId } } })).toBeNull();

      const installed = { token: token(custodianAccountId), encryption: { ...encryption, secret: new Uint8Array(32).fill(8) } };
      const deps = createCliActionDeps({ token: installed.token, credentials: installed, sessionId: input.sessionId,
        mode: 'e2ee', ctx: null, serverId: home, serverIdentityId: home, serverHttpBaseUrl: origin,
        externalActionMachineInstallationId: machine.installationId, externalActionMachineRequestPrivateKey: keys.secretKey,
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
      const executor = createActionExecutor(deps);
      const context = { surface: 'agent' as const, authority: 'account_automation' as const, bypassApprovals: true,
        externalActionTarget: target, runtimeAccountId: accountId };
      expect(await executor.execute(actionId, input, { ...context, externalActionExecutionAuthorization: signed! }))
        .toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable' });
      expect(effects).toEqual([]);

      expect(await executor.execute(actionId, input, { ...context, externalActionExecutionAuthorization: projection! }))
        .toMatchObject({ ok: true, result: { didUpdate: true, requestedAction } });
      expect(effects).toEqual([{ requestedAction }]);
    } finally {
      restore();
      await app.close();
    }
  });

  it('names the missing encryption access when an API token sets a hold on an encrypted Account', async () => {
    const { reset, features } = fixture();
    const home = 'home';
    const actionId = 'session.pending.resetStart.set';
    const input = PendingResetStartSetInputV1Schema.parse({ sessionId: 'session', localId: 'held-input', reset });
    const target = { kind: 'session' as const, sessionId: input.sessionId };
    const identity = { accountId: 'requester', principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'api-token-set', binding: {
      ...identity, serverIdentityId: home, machineId: 'machine', custodianAccountId: 'custodian', installationId: 'installation',
      actionId, requestId: 'api-token-set-request', target, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'e2ee',
      pendingResetStartAdmission: projectExternalActionPendingResetStartAdmissionV1(input),
    } });
    const get = vi.spyOn(axios, 'get');
    const patch = vi.spyOn(axios, 'patch');
    const deps = createCliActionDeps({ token: 'custodian-token', credentials: { token: 'custodian-token', encryption: null },
      sessionId: input.sessionId, mode: 'plain', ctx: null, serverId: home, serverIdentityId: home,
      serverHttpBaseUrl: 'http://pending-reset.home.test', externalActionMachineInstallationId: 'installation',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    expect(await deps.sessionPendingResetStartSet!({ ...input, context: { surface: 'api', authority: 'account_automation',
      externalActionTarget: target, externalActionCredential: identity, externalActionExecutionAuthorization: authorization } }))
      .toEqual(apiTokenEncryptionAccessRequired());
    expect(get).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });

  it('refuses a known unsupported Home before creating initial custody', async () => {
    const { reset, requestedAction, deps } = fixture(3);
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true, didWrite: true } });
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, requestedAction } });
    expect(await createActionExecutor(deps).execute('session.pending.resetStart.set', { sessionId: 'session', localId: 'one-input', reset,
      initialInput: { content: { t: 'plain', v: {} } } }, { surface: 'ui', authority: 'present_user',
        presentUserConfirmation: { actionId: 'session.pending.resetStart.set' } }))
      .toMatchObject({ ok: false, errorCode: 'reset_start_unsupported' });
    expect(post).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });

  it.each(['stale', 'changed', 'witnessMissing', 'cancelled'] as const)('withholds initial input when reset evidence is %s', async scenario => {
    const { source, snapshot, reset, requestedAction, record, deps } = fixture();
    vi.spyOn(Date, 'now').mockReturnValue(scenario === 'stale' ? 1500 : 500);
    const controller = new AbortController();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/history') && scenario === 'cancelled') controller.abort();
      return { status: 200, data: String(url).endsWith('/encryption/currentness')
        ? { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
        : String(url).includes('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 }
        : String(url).includes('/history') ? { entries: scenario === 'witnessMissing' ? [] : [{ id: 'accepted', observedAtMs: 250, record: record() }], nextCursor: null }
        : record(scenario === 'changed' ? { ...snapshot, meters: [{ ...snapshot.meters[0]!, resetsAt: 2000 }] } : snapshot) };
    });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { entries: [] } });
    const patch = vi.spyOn(axios, 'patch').mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, requestedAction } });
    const input = { sessionId: 'session', localId: 'one-input', reset, initialInput: { content: { t: 'plain' as const, v: {} } } };
    if (scenario === 'stale') {
      expect(await createActionExecutor(deps).execute('session.pending.resetStart.set', input,
        { surface: 'ui', authority: 'present_user', presentUserConfirmation: { actionId: 'session.pending.resetStart.set' } }))
        .toMatchObject({ ok: false, errorCode: 'reset_start_unavailable', details: { reason: 'quota_stale' } });
    } else if (scenario === 'cancelled') {
      await expect(deps.sessionPendingResetStartSet!({ ...input, context: { surface: 'cli', signal: controller.signal } })).rejects.toThrow();
    } else {
      expect(await deps.sessionPendingResetStartSet!({ ...input, context: { surface: 'cli', signal: controller.signal } }))
        .toMatchObject({ ok: false, errorCode: 'reset_start_unavailable', details: { reason: scenario === 'changed' ? 'window_changed' : 'witness_unavailable' } });
    }
    expect(post.mock.calls.filter(([url]) => String(url).endsWith('/sessions/session/pending'))).toHaveLength(0);
    expect(patch).not.toHaveBeenCalled();
  });
});
