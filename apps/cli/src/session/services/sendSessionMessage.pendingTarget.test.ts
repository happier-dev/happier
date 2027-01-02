import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { resolveAccountSettingsCachePath, writeAccountSettingsCacheAtomic } from '@/settings/accountSettings/accountSettingsCache';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { deriveSessionGitIdentityKeyV1, openSessionGitIdentityV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';
import { sendSessionMessage } from './sendSessionMessage';
import { serializeAccessibleMachineRow, serializeMachineHostFacts } from '../../../../server/sources/app/machines/machineSerialization';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@/api/encryption';
import { admitOwnEncryptedPendingWake } from '@/daemon/sessionEncryption/ownMachineAccountKeys';
import { decryptSessionPayload, encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import {
  buildPendingSessionWakeBindingV1, buildTrustedHostSessionInputAdmissionV1,
  projectSettledSessionInputMeta, readSessionInputRequest, settleSessionInputRequest,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

describe('ordinary Session Send selected pending target', () => {
  it.each([
    { record: 'without a model', runtime: {} },
    { record: 'with the model chosen for a start on somebody else\u2019s computer', runtime: { modelSelectionIntentV2: { v: 2, updatedAt: 42,
      ref: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model' } } } },
    { record: 'retried after the Agent finishes its first turn', runtime: {}, replay: true },
    { record: 'while the Session moves to another computer', runtime: {}, moved: true },
  ])('a paired terminal sends a message $record', async ({ runtime, replay, moved }) => {
    const app = fastify();
    const sessionId = 'c123456789012345678901237';
    const origin = 'http://paired-send.test';
    const machineKey = new Uint8Array(32).fill(5);
    const dek = new Uint8Array(32).fill(19);
    const ctx = { encryptionKey: dek, encryptionVariant: 'dataKey' as const };
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = new Uint8Array(32).fill(13);
    const encryption = { type: 'dataKey' as const, publicKey, machineKey, ...(replay ? { contentRoot } : {}) };
    const randomBytes = (length: number) => new Uint8Array(length).fill(11);
    const dataEncryptionKey = encodeBase64(replay
      ? sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', dataKey: dek, contentRoot, randomBytes })
      : sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: dek, recipientPublicKey: publicKey, randomBytes }));
    let nativeSession: { codexSessionId: string } | undefined;
    const ownerMetadataView = () => SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { machineId: 'machine-a', path: '/workspace' },
      runtime, ...(replay ? { sessionId } : {}), ...(nativeSession ? { nativeSession } : {}) });
    const openedOwner = ownerMetadataView();
    // The person's device seals this record before the start; only the computer names the Agent, in the shared part.
    const sharedMetadata = { v: 1 as const, agentPresentation: { agentId: 'codex' } };
    const sealOwnerMetadata = () => sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'dataKey', machineKey }, ownerMetadata: ownerMetadataView(), randomBytes: length => new Uint8Array(length).fill(24) });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'e2ee', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: moved === true || replay === true && !nativeSession, share: null, encryptionMode: 'e2ee', dataEncryptionKey,
      metadata: encryptSessionPayload({ ctx, payload: sharedMetadata }), metadataLayoutVersion: 1, ownerMetadata: sealOwnerMetadata() }) }));
    const machineRow = { id: 'machine-a', kind: 'persistent' as const, managedResource: null, metadata: 'sealed', metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null, installationId: 'installation', seq: 1, active: true,
      lastActiveAt: new Date(), revokedAt: null, createdAt: new Date(), updatedAt: new Date() };
    const access = { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage' as const,
      resourceMode: 'e2ee' as const, accessState: 'ready' as const };
    // Home answers each projection with its own fields, so its real rows decide what the sender can name.
    app.get('/v1/machines/machine-a', async request => ({ machine: request.headers.accept?.includes('host-facts')
      ? serializeMachineHostFacts(machineRow, access)
      : serializeAccessibleMachineRow(machineRow, { access, owned: true, callerDataEncryptionKey: null }) }));
    const stored: string[] = [];
    const destinationPending = new Map<string, string>();
    let committedCiphertext: string | undefined;
    // Home hands over the Agent's settled transcript, while equality still uses the original Pending request.
    app.get(`/v2/sessions/${sessionId}/pending`, async () => ({ pending: [] }));
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/:localId`, async (_request, reply) => committedCiphertext
      ? { message: { id: 'message', seq: 1, localId: 'paired-input', content: { t: 'encrypted', c: committedCiphertext }, createdAt: 1, updatedAt: 1 } }
      : reply.code(404).send({ error: 'Message not found' }));
    app.post(`/v2/sessions/${sessionId}/pending`, async (request, reply) => {
      const body = request.body as { localId: string; ciphertext: string; requestedAction: unknown; targetMachineId?: string };
      // The detail read saw the source. Home sees the destination at the Pending write.
      if (moved) {
        if (body.targetMachineId !== undefined && body.targetMachineId !== 'machine-b') {
          return reply.code(404).send({
            error: 'session-not-found', code: 'session_input_target_unavailable',
            failureCause: { phase: 'session.input.machine_target_mismatch', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: null },
          });
        }
        destinationPending.set(body.localId, body.ciphertext);
      }
      stored.push(body.ciphertext);
      if (replay && nativeSession) {
        expect(body.localId).toBe('paired-input');
        expect(body.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
        if (body.ciphertext !== stored[0]) {
          return reply.code(400).send({ error: 'invalid-params', code: 'session_input_idempotency_conflict' });
        }
        return { didWrite: false, terminal: true };
      }
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const credentials = { token: `x.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'terminal', tokenEpoch: 1,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.y`,
      encryption, credentialProvenance: 'stored_session' as const };
    try {
      const send = (message = 'go on') => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials, idOrPrefix: sessionId, message,
        localId: 'paired-input', explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 1000,
        ...(replay ? { requestedAction: { v: 1 as const, kind: 'enqueue' as const }, resumeInactiveSession: false } : {}),
        inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
        serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
          capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } }) },
      }));
      const first = await send();
      if (moved) {
        expect(first).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId: 'paired-input' } });
        expect([...destinationPending.keys()]).toEqual(['paired-input']);
        expect(decryptSessionPayload({ ctx, ciphertextBase64: destinationPending.get('paired-input')! }))
          .toMatchObject({ role: 'user', content: { type: 'text', text: 'go on' } });
        return;
      }
      expect(stored).toHaveLength(1);
      if (replay) {
        expect(first).toMatchObject({ ok: true, admissionResult: { status: 'accepted' } });
        const original = decryptSessionPayload({ ctx, ciphertextBase64: stored[0]! }) as { meta: Record<string, unknown> };
        const request = readSessionInputRequest(original.meta, 'stored');
        if (!request) throw new Error('Pending input did not carry its protected request');
        const receipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'owner', sessionRelationship: 'owner' } as const;
        const authority = settleSessionInputRequest({ request, inputAdmissionReceipt: receipt,
          currentSessionPermissionCeiling: 'default' });
        committedCiphertext = encryptSessionPayload({ ctx, payload: { ...original,
          meta: projectSettledSessionInputMeta({ meta: original.meta, request, authority, inputAdmissionReceipt: receipt, encryptionMode: 'e2ee' }),
        } });
        nativeSession = { codexSessionId: 'provider-conversation' };
        const result = await send();
        const opened = stored.map(ciphertextBase64 => decryptSessionPayload({ ctx, ciphertextBase64 }));
        const comparable = opened.map(value => {
          const { meta, ...record } = value as { meta: Record<string, unknown> };
          const { happierPendingWakeProofV1: proof, ...authoredMeta } = meta;
          return { record, authoredMeta };
        });
        expect(comparable[1]).toEqual(comparable[0]);
        expect(result).toMatchObject({ ok: true, admissionResult: { status: 'alreadyAccepted', localId: 'paired-input' } });
        expect((await send('different message')).admissionResult).toMatchObject({
          status: 'rejected', code: 'session_input_idempotency_conflict',
        });
        return;
      }
      const started = await admitOwnEncryptedPendingWake({ installed: credentials, accountMadeSessionKey: false,
        message: decryptSessionPayload({ ctx, ciphertextBase64: stored[0]! }),
        binding: buildPendingSessionWakeBindingV1({
          target: { homeId: 'srv_home', accountId: 'owner', sessionId, machineId: 'machine-a', installationId: 'installation' },
          localId: 'paired-input', sessionKey: dek,
          launch: projectSessionWakeLaunchFromMetadata(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: openedOwner })),
        }) });
      expect(started).not.toBeNull();
    } finally {
      restore();
      await app.close();
    }
  });

  it('derives the exact Machine from requester-owned metadata and freezes it into ordinary admission', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901234';
    const origin = 'http://requester-send.test';
    const requests: Array<{ targetMachineId?: string; localId?: string }> = [];
    app.addHook('onRequest', async request => {
      expect(request.headers.authorization).toBe('Bearer bob-ordinary');
    });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ machineId: 'selected-alice-machine', path: '/workspace', flavor: 'codex' }),
    }) }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { targetMachineId?: string; localId?: string; requestedAction: unknown };
      requests.push(body);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      expect(await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials: { token: 'bob-ordinary', encryption: null },
        idOrPrefix: sessionId, message: 'hello', localId: 'selected-input', wait: false, timeoutMs: 1000,
      }))).toMatchObject({ ok: true, localId: 'selected-input' });
      expect(requests).toEqual([expect.objectContaining({ targetMachineId: 'selected-alice-machine', localId: 'selected-input' })]);
      requests.length = 0;
      expect(await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials: { token: 'bob-ordinary', encryption: null },
        idOrPrefix: sessionId, message: 'hello', targetMachineId: 'wrong-machine',
        localId: 'wrong-input', wait: false, timeoutMs: 1000,
      }))).toMatchObject({ ok: false, admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' } });
      expect(requests).toEqual([]);
    } finally {
      restore();
      await app.close();
    }
  });

  it('brings the sender\u2019s commit name into somebody else\u2019s Session, sealed to its computer, and none into their own', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901235';
    const origin = 'http://requester-name.test';
    const host = { installationPrivateKey: new Uint8Array(64).fill(7), homeId: 'home', sessionId };
    const sent: Array<{ sealed?: string; body: string }> = [];
    let share: { accessLevel: 'edit'; canApprovePermissions: boolean } | null = { accessLevel: 'edit', canApprovePermissions: false };
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ version: 1,
      content: { t: 'plain', v: { scmGitIdentity: { name: 'Bob Guest', email: 'bob@example.test' } } } }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null, share,
      metadata: JSON.stringify({ machineId: 'machine', path: '/workspace', flavor: 'codex', gitIdentityKeyV1: deriveSessionGitIdentityKeyV1(host) }),
    }) }));
    const waiting: Array<{ localId?: string; content: unknown }> = [];
    app.get(`/v2/sessions/${sessionId}/pending`, async () => ({ pending: waiting }));
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/:localId`, async (_request, reply) => reply.code(404).send({ error: 'Message not found' }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId?: string; requestedAction: unknown; content: { v: { meta: { sealedGitIdentityV1?: string } } } };
      waiting.push({ localId: body.localId, content: body.content });
      sent.push({ sealed: body.content.v.meta.sealedGitIdentityV1, body: JSON.stringify(body) });
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const send = (localId: string) => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
      credentials: { token: `x.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.y`, encryption: null }, idOrPrefix: sessionId, message: 'commit this', localId,
      explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 1000 }));
    try {
      expect(await send('guest-input')).toMatchObject({ ok: true });
      waiting.splice(1);
      expect(await send('guest-input')).toMatchObject({ ok: true });
      expect(sent[1]!.sealed).toBe(sent[0]!.sealed);
      waiting.length = 0;
      expect(await send('guest-input')).toMatchObject({ ok: true });
      expect(sent[2]!.sealed).not.toBe(sent[0]!.sealed);
      share = null;
      expect(await send('own-input')).toMatchObject({ ok: true });
      expect(openSessionGitIdentityV1({ ...host, accountId: 'bob', messageId: 'guest-input', sealed: sent[0]!.sealed! }))
        .toEqual({ name: 'Bob Guest', email: 'bob@example.test' });
      expect(sent[0]!.body).not.toContain('bob@example.test');
      expect(sent[3]!.sealed).toBeUndefined();
    } finally {
      restore();
      await app.close();
    }
  });

  it.each([
    { given: 'a stopped Session', kind: 'enqueue', active: false, resumeInactiveSession: undefined, asks: true },
    { given: 'a stopped Session, as an Agent sends it', kind: 'steer_if_active', active: false, resumeInactiveSession: undefined, asks: true },
    { given: 'a stopped Session it should not start', kind: 'enqueue', active: false, resumeInactiveSession: false, asks: false },
    { given: 'a running Session', kind: 'enqueue', active: true, resumeInactiveSession: undefined, asks: undefined },
    { given: 'a running Session it should only queue for', kind: 'enqueue', active: true, resumeInactiveSession: false, asks: false },
  ] as const)('asks the Home for the start of somebody else\u2019s Session with a message to $given: $asks', async ({ kind, active, resumeInactiveSession, asks }) => {
    const app = fastify();
    const sessionId = 'c123456789012345678901237';
    const origin = 'http://guest-start.test';
    const sent: Array<{ requestedAction: unknown; resumeWhenAvailable?: boolean }> = [];
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: {} } }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active, encryptionMode: 'plain', dataEncryptionKey: null, share: { accessLevel: 'edit', canApprovePermissions: false },
      metadata: JSON.stringify({ flavor: 'codex' }) }) }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId?: string; requestedAction: unknown; resumeWhenAvailable?: boolean };
      sent.push(body);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      const result = await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
        credentials: { token: `x.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.y`, encryption: null },
        idOrPrefix: sessionId, message: 'Go on', explicitMessageSend: true, inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'), executionAuthority: 'present_user', wait: false, timeoutMs: 1000,
        requestedAction: { v: 1, kind }, ...(resumeInactiveSession === undefined ? {} : { resumeInactiveSession }) }));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(sent).toEqual([expect.objectContaining({ requestedAction: { v: 1, kind } })]);
      expect(sent[0]!.resumeWhenAvailable).toBe(asks);
    } finally {
      restore();
      await app.close();
    }
  });

  it('brings no commit name that its person has removed, though this computer still has saved Settings with it', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901236';
    const origin = normalizeServerHttpBaseUrl(configuration.apiServerUrl);
    const token = `x.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.y`;
    const secret = new Uint8Array(32).fill(1);
    const credentials = { token, encryption: { type: 'legacy' as const, secret } };
    const seal = (payload: Record<string, unknown>) => ({ t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
      material: { type: 'legacy', secret }, payload, randomBytes: length => new Uint8Array(length).fill(1) }) });
    const named = { scmGitIdentity: { name: 'Bob Guest', email: 'bob@example.test' } };
    let homeSettings: Record<string, unknown> = named;
    const sent: Array<string | undefined> = [];
    const currentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    app.get('/v1/account/encryption/currentness', async () => (await currentness()).data);
    app.get('/v2/account/settings', async () => ({ version: 2, content: seal(homeSettings) }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null, share: { accessLevel: 'edit', canApprovePermissions: false },
      metadata: JSON.stringify({ machineId: 'machine', path: '/workspace', flavor: 'codex',
        gitIdentityKeyV1: deriveSessionGitIdentityKeyV1({ installationPrivateKey: new Uint8Array(64).fill(7), homeId: 'home', sessionId }) }),
    }) }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId?: string; requestedAction: unknown; content: { v: { meta: { sealedGitIdentityV1?: string } } } };
      sent.push(body.content.v.meta.sealedGitIdentityV1);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const send = () => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials, idOrPrefix: sessionId, message: 'commit this',
      explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 1000 }));
    try {
      await writeAccountSettingsCacheAtomic(resolveAccountSettingsCachePath(credentials),
        { version: 2, cachedAt: Date.now(), settingsContent: seal(named), settingsVersion: 1 });
      expect(await send()).toMatchObject({ ok: true });
      homeSettings = {};
      expect(await send()).toMatchObject({ ok: true });
      expect(sent).toEqual([expect.any(String), undefined]);
    } finally {
      restore();
      await app.close();
    }
  });
});
