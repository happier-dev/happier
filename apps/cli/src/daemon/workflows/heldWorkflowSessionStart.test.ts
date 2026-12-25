import { randomBytes as nodeRandomBytes } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1, SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { openMachineSessionSecretGrantV1, SessionSecretGrantRequestV1Schema, type SessionSecretGrantRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';

import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createRequesterAccountOperationContext } from '@/daemon/externalActions/executionAdmission';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { openServedSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { configuration } from '@/configuration';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { prepareHeldWorkflowSessionStart } from './heldWorkflowSessionStart';
import { isAcceptedWorkflowStep } from './heldWorkflowStepSession';
import { createWorkflowInvocationRecoveryObserver, resolveWorkflowAuthorizedSession } from './invocationRecoveryObserver';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import { enqueueWorkflowSessionInput } from './stepExecution';
import { deriveWorkflowSessionCreationTag, runObservedWorkflowSessionStartup } from './workflowSessionStartup';

type LaunchOptions = Parameters<typeof commitDaemonLaunchSession>[0]['options'];
/** The fields of a Session birth that the stand-in Home keeps. */
const SessionBirthSchema = z.looseObject({ tag: z.string(), preparedFinalSessionId: z.string(), dataEncryptionKey: z.string(),
  sharedMetadata: z.object({ ciphertext: z.string() }), ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema, agentState: z.string().nullable() });

const homeId = 'srv_cliFixture';
const machineId = 'installed-machine';
const runId = '11111111-1111-4111-8111-111111111111';
const secrets = { guest: new Uint8Array(32).fill(41), later: new Uint8Array(32).fill(42) };
const token = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub, sid: `${sub}-sign-in` })).toString('base64url')}.signature`;
const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));

/** Alice's Full computer, signed in as Alice, holding the one Run that Bob's device started there. */
async function withGuestRun(homeNames: keyof typeof secrets, run: (f: Awaited<ReturnType<typeof createFixture>>) => Promise<void>) {
  await withRestrictedMachineStartupClient(async installed => {
    await installed.installUnsigned({ accountId: 'alice', machineId });
    await run(await createFixture(homeNames, installed));
  });
}

type RunSignIns = NonNullable<NonNullable<StoredCredentials['heldWorkflowRun']>['birth']['signIns']>;
const anthropic = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const pick = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
  'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId } } });
const pickPool = (groupId: string) => ({ v: 2 as const, bindingsByServiceId: {
  'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'group' as const, groupId } } });

async function createFixture(homeNames: keyof typeof secrets,
  installed: Readonly<{ installationId: string; installationEd25519Pk: string; installationXWingPk: string }>) {
  const installation = await readOrCreateInstallationIdentity();
  const proof = (key: keyof typeof secrets) => createArtifactOwnerRecipientFixture({ homeId, accountId: 'bob', accountSecret: secrets[key] });
  const homeProof = await proof(homeNames);
  const runDataKey = randomBytes(32);
  const guest: StoredCredentials = { token: token('bob'), encryption: null,
    accountXWingPublicKey: new Uint8Array(Buffer.from((await proof('guest')).signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')) };
  const held = bindHeldWorkflowRun({ ...guest }, { runId, birth: { runDataKey: encodeBase64(runDataKey),
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot: deriveAccountContentRootV2(secrets.guest), dataKey: runDataKey, randomBytes })),
    launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
  const order: string[] = [];
  const home = { installationXWingPk: installed.installationXWingPk, recipientChanged: false, servesKeyCopy: false, grants: new Array<SessionSecretGrantRequestV1>() };
  const births: z.infer<typeof SessionBirthSchema>[] = [];
  const bearers = new Set<string>();
  // The Home: it names one Session per tag and keeps what it was given.
  const rows = new Map<string, ReturnType<typeof createSessionRecordFixture>>();
  let machineEnvelope: string | null = null;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
    capabilities: { serverIdentity: { serverIdentityId: homeId } } })), { status: 200, headers: { 'content-type': 'application/json' } })));
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, sent, config) => {
    const path = new URL(String(url)).pathname;
    const bearer = String(config?.headers?.Authorization);
    if (path.endsWith('/execution-authorization')) {
      order.push('mint');
      bearers.add(bearer);
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(sent);
      expect(body.restrictedSpawnBeforeActionSelection).toEqual([]);
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
        // What the Home signs for the sign-in the guest's device had it make for this computer.
        actionId: 'session.spawn_new', authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
        accountId: 'bob', custodianAccountId: 'alice', admittedMachineRole: 'use', serverIdentityId: homeId, machineId,
        installationId: installed.installationId, requestId: body.envelope.requestId, target: { kind: 'machine', machineId },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
        restrictedTarget: true, restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [],
      }, sessionSpawnInstallation: { installationId: installed.installationId, installationPublicKey: installed.installationEd25519Pk,
        installationXWingPublicKey: home.installationXWingPk, accessClass: 'full' } }) };
    }
    if (path === '/v1/sessions') {
      if (home.recipientChanged) return { status: 409, data: { error: 'recipient_changed' } };
      const body = SessionBirthSchema.parse(sent);
      const existing = rows.get(body.tag);
      order.push(existing ? 'rejoin' : 'birth');
      births.push(body);
      const row = existing ?? createSessionRecordFixture({ id: body.preparedFinalSessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
        metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata, agentState: body.agentState,
        dataEncryptionKey: body.dataEncryptionKey, share: null });
      rows.set(body.tag, row);
      return { status: 200, data: { created: !existing, session: { id: row.id, encryptionMode: 'e2ee' } } };
    }
    if (path.startsWith('/v1/access-keys/')) {
      order.push('key');
      expect(bearer).toBe(`Bearer ${token('bob')}`);
      if (machineEnvelope) return { status: 409, data: { error: 'Access key already exists' } };
      ({ machineEnvelope } = z.object({ machineEnvelope: z.string() }).parse(sent));
      return { status: 200, data: { success: true } };
    }
    if (path.endsWith('/machine-secret-grants')) {
      const body = SessionSecretGrantRequestV1Schema.parse(sent);
      // The Session's own process asks for its grants here too.
      if (body.operation === 'read') return { status: 200, data: { ok: true, grants: [] } };
      order.push('grants');
      home.grants.push(body);
      return { status: 200, data: { ok: true, grants: [] } };
    }
    // The Agent never got the step's message, so nothing waits in the Session.
    if (path.includes('/pending')) throw new AxiosError('Not found', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 404, data: { error: 'not-found' }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } });
    throw new Error(`Unexpected POST ${path}`);
  });
  vi.spyOn(axios, 'put').mockImplementation(async () => ({ status: 409, data: { error: 'machine-envelope-already-set' } }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45)), ...homeProof }) };
    if (path.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
    const row = [...rows.values()].find(({ id }) => path === `/v2/sessions/${id}`);
    if (!row) throw new Error(`Unexpected GET ${path}`);
    order.push('attach');
    return { status: 200, data: { session: { ...row, ...(home.servesKeyCopy ? {} : { dataEncryptionKey: null }) }, accessKey: { machineEnvelope }, restrictedRuntimeAdmission: { v: 1 } } };
  });
  // The loop's own context owner, with the start facts the guest's device sealed.
  const admission = { actorAccountId: 'bob', custodianAccountId: 'alice', machineId, installationId: installation.installationId,
    role: 'use' as const, encryptionMode: 'plain' as const };
  const resolveContext = async () => ({ serverIdentityId: homeId, ...await createWorkflowActionContextResolver(
    async () => ({ agentStartPolicySnapshot: held.heldWorkflowRun!.birth.launchFacts } as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>),
    undefined, async () => ({ machineAdmission: admission, verifyMachineAdmissionCurrent: async () => true }))({
    runId, sessionStartup: true, workDepth: 0, workspace: { machineId, directory: process.cwd() },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'guest-start', requester: { accountId: 'bob', serverId: configuration.activeServerId } } },
  }) });
  const prepare = async (credentials: StoredCredentials = held, creationKey = `workflow:${runId}:step`,
    connectedServices?: ConnectedServiceBindingsV2, isAcceptedStep: (name: string) => boolean = () => true) => {
    const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey,
      executionTarget: { serverId: configuration.activeServerId, machineId }, directory: { kind: 'path', path: process.cwd() },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, ...(connectedServices ? { connectedServices } : {}) }));
    return prepareHeldWorkflowSessionStart({ credentials, runId, creationKey, workDepth: 1, admission: { input, context: await resolveContext() },
      serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: 'http://home.test', machineId,
      installation, isCurrent: async () => true, isAcceptedStep });
  };
  // The computer itself is signed in as Alice; only the signed start says whose Session this is.
  const launch = async ({ authorization }: Awaited<ReturnType<typeof prepare>>, options?: LaunchOptions) => await commitDaemonLaunchSession({
    api: { getOrCreateSession: async () => { throw new Error('The owner of the computer must not create this Session'); } },
    credentials: { token: token('alice'), encryption: null }, directory: '/repo', onCommitted: () => { order.push('receipt'); },
    options: options ?? { directory: '/repo', spawnActionContext: { externalActionExecutionAuthorization: authorization } } });
  return { rows, installation, home, recipientFingerprint: projectVerifiedOtherResourceRecipientV1(homeProof.signedXWingRecipient.binding).bindingFingerprint, guest, held, runDataKey, order, births, bearers, post, prepare, launch };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('prepareHeldWorkflowSessionStart', () => {
  it('starts a step of an encrypted guest Run as the guest, and finds the same Session when the step repeats', async () => {
    await withGuestRun('guest', async f => {
      const first = await f.launch(await f.prepare());
      if (!first.ok) throw new Error(JSON.stringify(first.result));
      expect(f.order).toEqual(['mint', 'birth', 'key', 'receipt', 'attach']);
      expect(f.births[0]).toMatchObject({ encryptionMode: 'e2ee', originKind: 'run_step', originRunId: runId, workDepth: 1,
        ownerRecipientContentPublicKeyFingerprint: f.recipientFingerprint });
      expect([...f.bearers]).toEqual([`Bearer ${f.guest.token}`]);

      // The guest's device opens the Session with its own Account key and recognises it by the Run's key.
      const [birth] = f.births;
      if (!birth) throw new Error('The Home got no Session');
      const { sessionId } = first.session;
      const opened = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: birth.dataEncryptionKey, purpose: 'session' });
      if (!opened) throw new Error('The guest cannot open the step Session');
      expect(openWorkflowStepSessionOwnerFactsV1({ runDataKey: f.runDataKey, sessionId, sessionDataKey: opened,
        ownerMetadata: birth.ownerMetadata })).toMatchObject({ sessionId });

      // The step loop reads and writes that Session with the held Run, and no other Session.
      const served = { id: sessionId, metadataLayoutVersion: 1, encryptionMode: 'e2ee' as const, metadata: birth.sharedMetadata.ciphertext,
        dataEncryptionKey: birth.dataEncryptionKey };
      expect((await openServedSessionDataEncryptionKey({ credential: f.held, session: served }))?.key).toEqual(opened);
      expect(await openServedSessionDataEncryptionKey({ credential: f.held, session: { ...served, id: 'another-session' } })).toBeNull();
      expect(await openServedSessionDataEncryptionKey({ credential: f.guest, session: served })).toBeNull();

      // Nothing of the guest beyond this Session reaches its process.
      const handed = JSON.stringify(first.session);
      expect(handed).not.toContain(f.guest.token);
      expect(handed).not.toContain(encodeBase64(f.runDataKey));

      const again = await f.launch(await f.prepare());
      expect(again).toMatchObject({ ok: true, session: { sessionId, created: false } });
      expect(f.births[1]?.tag).toBe(f.births[0]?.tag);
      const other = await f.prepare(f.held, `workflow:${runId}:other-step`);
      expect(other.authorization.binding.requestId).not.toBe((await f.prepare()).authorization.binding.requestId);
    });
  });

  it('starts nothing for a step the Home signed but the opened definition does not have', async () => {
    await withGuestRun('guest', async f => {
      const recorded = new Map([['step', 'review'], ['foreign', 'not-in-the-definition']]);
      const prepare = (recordId: string) => {
        const creationKey = `workflow:${runId}:${recordId}`;
        return f.prepare(f.held, creationKey, undefined, name => isAcceptedWorkflowStep({ runId, creationKey: name,
          materializedLeaves: [{ kind: 'step', blockId: 'review' }],
          readRecordedStep: id => {
            const blockId = recorded.get(id);
            return blockId ? { progress: { blockKind: 'step', invocationPath: { blockId, scope: [] } } } : undefined;
          } }));
      };
      await expect(prepare('step')).resolves.toMatchObject({ authorization: { binding: { requestId: `workflow:${runId}:step` } } });
      for (const recordId of ['foreign', 'never-recorded']) await expect(prepare(recordId)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      // The Home signed all three; only the first can become a Session.
      expect(f.order).toEqual(['mint', 'mint', 'mint']);
    });
  });

  it('finds a running step Session again after the App has taken over its private facts', async () => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const sessionCreationTag = deriveWorkflowSessionCreationTag(homeId, runId, `workflow:${runId}:step`);
      const row = [...f.rows.values()][0]!;
      // The guest's App sealed them under the guest's own key, which never comes to this computer.
      const owner = createSessionOwnerMetadataV1({ metadata: { machineId, path: '/repo' } });
      if (!owner.ok) throw new Error('No owner facts');
      Object.assign(row, { active: true, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { ...owner.ownerMetadata, sessionId }, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secrets.guest) } }) });
      f.home.servesKeyCopy = true;
      const trackingKey = mintSessionTrackingKey();
      const runsFor = (accountId: string) => writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        metadata: { machineId, path: '/repo' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId, machineId, installationId: f.installation.installationId } } });
      const resolve = (creationKey?: string) => runWithServerHttpBaseUrl('http://home.test', () => resolveWorkflowAuthorizedSession({
        credentials: f.held, sessionId, machineId, ...(creationKey ? { sessionCreationTag, creationKey } : {}) }));

      expect(await resolve()).toBeNull();
      await runsFor('bob');
      expect(await resolve()).toMatchObject({ machineId, metadata: { path: '/repo' } });
      expect(await resolve(`workflow:${runId}:step`)).toMatchObject({ machineId });
      expect(await resolve(`workflow:${runId}:other-step`)).toBeNull();
      await runsFor('carol');
      expect(await resolve()).toBeNull();
    });
  });

  it.each([['a chosen model', 'the guest', true], ['no chosen model', 'the guest', false],
    ['a chosen model', 'the Account itself on its own computer', true], ['no chosen model', 'the Account itself on its own computer', false]] as const)(
    'gives the step its message with %s for %s, while only that Account can open the Session\'s private facts', async (_name, who, chosen) => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      const row = [...f.rows.values()][0]!;
      const owner = createSessionOwnerMetadataV1({ metadata: { machineId, path: '/repo', flavor: 'claude' } });
      if (!owner.ok) throw new Error('No owner facts');
      Object.assign(row, { active: true, ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { ...owner.ownerMetadata, sessionId }, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
        material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secrets.guest) } }) });
      f.home.servesKeyCopy = true;
      // What the Session's own process reported to this computer when it started.
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        metadata: { machineId, path: '/repo', flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId } } });
      const send = (localId: string) => runWithServerHttpBaseUrl('http://home.test', () => enqueueWorkflowSessionInput({ sessionId,
        credentials: who === 'the guest' ? f.held : { token: f.guest.token, encryption: { type: 'legacy', secret: secrets.guest } },
        workflow: { purpose: 'invocation', runId, invocationRecordId: 'step' }, text: 'Summarize the changes', targetMachineId: machineId,
        ...(chosen ? { modelSelectionInput: { agentTargetKey: `agent:${localId}`, providerConnectionId: null, modelId: 'claude-sonnet' } } : {}),
        machineAdmissionTransport: async request => ({ status: 'accepted', localId: request.localId }) }));
      expect(await send('happier.agent.claude/claude')).toMatchObject({ status: 'accepted' });
      // A model of another Agent stays refused.
      if (chosen) expect(await send('happier.agent.codex/codex')).toMatchObject({ status: 'rejected',
        failureCause: { errorCode: 'model_selection_agent_target_unknown' } });
    });
  });

  it('sends a step\'s message to a Session of the same Run, and says that the key is missing for another Session of the guest', async () => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const [stepSession] = f.rows.values();
      if (!stepSession) throw new Error('The Home got no Session');
      Object.assign(stepSession, { active: true });
      // What the Session's own process reported to this computer when it started.
      const trackingKey = mintSessionTrackingKey();
      await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: stepSession.id, startedBy: 'daemon',
        metadata: { machineId, path: '/repo', flavor: 'claude' },
        scopedSessionRequester: { homeServerIdentityId: homeId, attribution: { serverId: homeId, accountId: 'bob', machineId, installationId: f.installation.installationId } } });
      // A Session the guest started from their own device. This computer never got its key.
      const otherKey = randomBytes(32);
      const other = createSessionRecordFixture({ ...stepSession, id: 'guest-own-session',
        metadata: await createSessionDataKeyCipher(otherKey).seal({ v: 1, name: 'Notes' }),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
          contentRoot: deriveAccountContentRootV2(secrets.guest), dataKey: otherKey, randomBytes })) });
      f.rows.set('guest-own-session', other);
      f.home.servesKeyCopy = true;
      const received: string[] = [];
      const executor = createCliActionExecutorFromCredentials({ credentials: f.held, serverId: configuration.activeServerId,
        serverApiUrl: 'http://home.test', serverIdentityId: homeId, machineId,
        machineAdmissionTransport: async request => { received.push(request.sessionId); return { status: 'accepted', localId: request.localId }; } });
      const send = (sessionId: string) => runWithServerHttpBaseUrl('http://home.test', () => executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1,
        { sessionId, message: 'Summarize the changes' }, { ...buildWorkflowActionContext({ runId, invocationRecordId: 'message-step', workDepth: 1,
          authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } }, workspace: { machineId },
          origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'guest-start', requester: { accountId: 'bob', serverId: homeId } } } }),
          bypassApprovals: true, actionRequestId: `${runId}/message`, serverId: configuration.activeServerId, serverIdentityId: homeId }));
      const reused = await send(stepSession.id);
      expect(reused, JSON.stringify(reused)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await send('guest-own-session')).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
      expect(received).toEqual([stepSession.id]);
      // Its process has ended since, and with it this computer's note of where it ran.
      await removeSessionMarker(trackingKey);
      Object.assign(stepSession, { active: false });
      const ended = await send(stepSession.id);
      expect(ended, JSON.stringify(ended)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(received).toEqual([stepSession.id, stepSession.id]);
    });
  });

  it.each([['its process is gone', false, 'cancelled'], ['its process still runs', true, 'unresolved']] as const)(
    'ends a stopped guest step when %s', async (_name, active, kind) => {
    await withGuestRun('guest', async f => {
      const launched = await f.launch(await f.prepare());
      if (!launched.ok) throw new Error(JSON.stringify(launched.result));
      const { sessionId } = launched.session;
      Object.assign([...f.rows.values()][0]!, { active });
      const creationKey = `workflow:${runId}:step`;
      const stop = (created: string) => {
        const operation = { version: 1, operationId: 'startup', revision: 3, actionId: 'session.spawn_new', requestId: creationKey,
          scope: { accountId: 'bob', machineId }, title: 'Create', state: 'succeeded', cancellation: 'supported',
          createdAt: 1, startedAt: 1, settledAt: 2, result: { sessionId: created } };
        const observe = createWorkflowInvocationRecoveryObserver({ credentials: f.held, machineId,
          actionExecutor: { execute: async () => { throw new Error('Stop starts nothing'); } },
          nativeActionOperations: { get: async () => ({ kind: 'found', operation }),
            cancel: async () => { throw new Error('The start already ended'); }, wait: async () => { throw new Error('The start already ended'); } } });
        return runWithServerHttpBaseUrl('http://home.test', () => observe({ run: { id: runId, state: 'cancelled' }, index: { id: 'step', lifecycle: 'admitting' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'step', scope: [] }, attempt: '0',
            logicalInvocationRecordId: 'step', execution: { kind: 'action', actionId: 'session.spawn_new', actionRequestId: creationKey,
              localInputId: creationKey, input: { creationKey }, output: { operation },
              awaitedOperations: [{ key: 'startup', serverId: homeId, machineId, operationId: 'startup' }] } },
          terminalParent: true, cancellationRequested: true }));
      };
      expect(await stop(sessionId)).toMatchObject({ kind });
      // A Session this step didn't start is never stopped for it.
      Object.assign([...f.rows.values()][0]!, { active: false, id: 'another-session' });
      expect(await stop('another-session')).toMatchObject({ kind: 'unresolved' });
    });
  });

  it('carries the guest start through the Workflow startup of this computer to its Session launch', async () => {
    await withGuestRun('guest', async f => {
      const started = await f.prepare();
      const operations = createHostActionOperationRuntime({ serverId: configuration.activeServerId, machineId,
        resolveAccountId: async () => 'alice', generateOperationId: () => 'held-step-operation',
        custodyBinding: { serverId: configuration.activeServerId, installationId: f.installation.installationId } });
      const rpcContext = createRequesterAccountOperationContext({ machineId, custodianAccountId: 'alice', installationIdentity: f.installation })(
          // Only the Machine's own encryption mode is read from its Home connection here.
          { getMachineEncryptionMode: () => 'plain' } as Parameters<ReturnType<typeof createRequesterAccountOperationContext>>[0], { authorization: started.authorization, isCurrent: async () => true });
      const result = await runWithServerHttpBaseUrl('http://home.test', () => runObservedWorkflowSessionStartup({ creationKey: `workflow:${runId}:step`,
        request: { credentials: f.held, directory: process.cwd(), machineId, accountEncryptionCurrentness: null, workDepth: 1,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        actionAdmission: started.admission, onObservation: async () => {} }, { serverId: configuration.activeServerId, machineId,
        rpcContext,
        observeExecution: operations.observeExecution, readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        sessionCreationInstallation: f.installation,
        machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
          if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT)
            return await prepareSessionCreationTarget({ request: SessionCreationTargetPreparationRequestV1Schema.parse(request) });
          if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.claude': {
            ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
              update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
            protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: { claude: { id: 'claude', title: 'Claude',
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
          throw new Error(`Unexpected Machine boundary: ${method}`);
        } },
        transport: operation => ({
          // The native runner is the boundary. Everything up to its launch is the real owner.
          spawn: async (request, options) => {
            const committed = await f.launch(started, { ...request,
              spawnActionContext: { ...options?.localActionContext, ...operation }, projectSetupOperation: operation });
            if (!committed.ok) return committed.result;
            return { type: 'success', sessionId: committed.session.sessionId, sessionCreationOutcome: committed.session.sessionCreationOutcome };
          },
          resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
        }),
        observeOperation: (operation, options) => operations.handlers.getV2({ operationId: operation.operationId,
          ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
          ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, { ...rpcContext, ...(options.signal ? { signal: options.signal } : {}) }),
        cancelOperation: async operation => operations.runner.cancel({ accountId: 'bob', machineId }, operation.operationId), cleanupOnFailure: async () => {},
      }));
      expect(result).toEqual({ sessionId: f.births[0]?.preparedFinalSessionId });
      expect(f.births[0]).toMatchObject({ originKind: 'run_step', originRunId: runId });
      expect(f.order).toEqual(['mint', 'birth', 'key', 'receipt', 'attach']);
    });
  });

  it('refuses a key the Home names in place of the one the guest sealed', async () => {
    await withGuestRun('later', async f => {
      await expect(f.prepare()).rejects.toMatchObject({ code: 'recipient_changed' });
      expect(f.post).not.toHaveBeenCalled();
    });
  });

  it('seals nothing to a receiving key the Home names in place of this computer\'s own', async () => {
    await withGuestRun('guest', async f => {
      f.home.installationXWingPk = Buffer.from((await createXWingDraft11Recipient(randomBytes(32))).publicKey).toString('base64url');
      await expect(f.prepare()).rejects.toMatchObject({ code: 'credential_scope_denied' });
      expect(f.order).toEqual(['mint']);
    });
  });

  it('says that the recovery key changed when the Home learns it between the check and the start', async () => {
    await withGuestRun('guest', async f => {
      const prepared = await f.prepare();
      f.home.recipientChanged = true;
      expect(await f.launch(prepared)).toMatchObject({ ok: false, result: { errorDetail: { kind: 'session_creation_access_refused', code: 'recipient_changed' } } });
    });
  });

  it('gives a step only the account it uses, sealed for its Session, and stops at one the guest could not lend', async () => {
    await withGuestRun('guest', async f => {
      const content = (apiKey: string) => ({ kind: 'connectedService' as const, authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`,
        payload: { v: 1 as const, values: { apiKey } } });
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, accounts: [
        { account: { service: anthropic, accountId: 'work' }, content: content('fixture-work-key') },
        { account: { service: anthropic, accountId: 'private' }, content: content('fixture-private-key') },
        { account: { service: anthropic, accountId: 'old' }, content: { refusal: 'access_only_expired' } }] };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const started = await f.launch(await f.prepare(lending, undefined, pick('work')));
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(f.order).toEqual(['mint', 'birth', 'key', 'grants', 'receipt', 'attach']);
      expect(f.home.grants).toMatchObject([{ sessionId: started.session.sessionId, machineId,
        grants: [{ credential: { kind: 'connectedService', service: anthropic, accountId: 'work' } }] }]);
      const sessionKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'legacy', secret: secrets.guest } },
        dataEncryptionKey: String(f.births[0]?.dataEncryptionKey), purpose: 'session' });
      if (!sessionKey) throw new Error('The guest cannot open the step Session');
      const [lent] = f.home.grants;
      const grant = lent?.operation === 'set' ? lent.grants[0] : undefined;
      if (!grant) throw new Error('The Home got no grant');
      const installationXWingSeed = await readOrCreateInstallationXWingSeed(f.installation);
      const open = (key: Uint8Array | null) => openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'bob' }, grant,
        sessionId: started.session.sessionId, machineId, installationId: f.installation.installationId,
        installationXWingSeed, sessionCipher: key && createSessionDataKeyCipher(key) });
      expect(await open(sessionKey)).toEqual(content('fixture-work-key'));
      expect(await open(null)).toBeNull();
      // The Home sees sealed bytes only, and the Session is given nothing about the other account.
      const published = JSON.stringify([f.home.grants, f.births, started.session]);
      for (const secret of ['fixture-work-key', 'fixture-private-key', '"private"']) expect(published).not.toContain(secret);

      const posts = f.post.mock.calls.length;
      await expect(f.prepare(lending, `workflow:${runId}:old`, pick('old'))).rejects.toMatchObject({ code: 'access_only_expired' });
      // A Pool without an account starts nothing, neither without one nor on what the owner of the computer is signed in to.
      await expect(f.prepare(lending, `workflow:${runId}:empty`, pickPool('empty'))).rejects.toMatchObject({ code: 'connected_account_not_lendable' });
      expect(f.post.mock.calls).toHaveLength(posts);
    });
  });

  it('gives a step with a Pool the account that Pool used when the Run started', async () => {
    await withGuestRun('guest', async f => {
      const signIns: RunSignIns = { defaultsByAgentTargetKey: {}, pools: [{ service: anthropic, groupId: 'pool', accountId: 'spare' }],
        accounts: ['work', 'spare'].map(accountId => ({ account: { service: anthropic, accountId }, content: { kind: 'connectedService' as const,
          authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1 as const, values: { apiKey: `fixture-${accountId}` } } } })) };
      const lending = bindHeldWorkflowRun({ ...f.guest }, { runId, birth: { ...f.held.heldWorkflowRun!.birth, signIns } });
      const prepared = await f.prepare(lending, undefined, pickPool('pool'));
      expect(prepared.admission.input.connectedServices).toEqual(pick('spare'));
      const started = await f.launch(prepared);
      if (!started.ok) throw new Error(JSON.stringify(started.result));
      expect(f.home.grants).toMatchObject([{ sessionId: started.session.sessionId, grants: [{ credential: { kind: 'connectedService', service: anthropic, accountId: 'spare' } }] }]);
    });
  });

  it('starts nothing without the guest Run it holds', async () => {
    await withGuestRun('guest', async f => {
      await expect(f.prepare(f.guest)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      const foreign = bindHeldWorkflowRun({ ...f.guest }, { runId: '22222222-2222-4222-8222-222222222222', birth: f.held.heldWorkflowRun!.birth });
      await expect(f.prepare(foreign)).rejects.toMatchObject({ code: 'credential_scope_denied' });
      expect(f.post).not.toHaveBeenCalled();
      expect(decodeBase64(f.held.heldWorkflowRun!.birth.runDataKey)).toEqual(f.runDataKey);
    });
  });
});
