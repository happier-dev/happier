import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { loadInstallationKeysV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import axios, { AxiosHeaders } from 'axios';
import { randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createApiSessionSocketStub, respondToExactMachineSessionSpawnRpc } from '@/testkit/backends/apiSessionSocketHarness';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, FeaturesResponseSchema, SessionSpawnNewInputV2Schema, accountSettingsParse } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionPendingTemplateOnboardingRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createLocalMachineActionTransportFixture } from '@/testkit/apiMachineTransport';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectPresentSessionSpawnFirstInputCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { retainRestrictedSessionBirthCarrier } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { decryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createSpawnedSession, type CreateSpawnedSessionParams } from '@/session/services/createSpawnedSession';
import { buildSessionSpawnInitialInputAdmissionForLocalIdV1 } from '@/session/services/sessionInputAdmissionIdentity';
// Load the real lazy creation graph during collection, before the test budget.
import '@/session/services/createSpawnedSession';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// HTTP and the remote Machine socket are replaced boundaries: requester scope, Action admission,
// creation, mode resolution and metadata serialization remain real.
vi.mock('socket.io-client', () => ({ io: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn(), request: vi.fn() } };
});
let runningInvocation: Promise<unknown> | undefined;
let cancellation: AbortController | undefined;
afterEach(async () => {
  // Vitest timing out does not cancel an async Action. Settle it while its own
  // HTTP boundaries are still installed, before the next Account fixture.
  cancellation?.abort();
  try {
    await runningInvocation?.catch(() => undefined);
  } finally {
    runningInvocation = undefined;
    cancellation = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
  }
});

it.each([
  { mode: 'plain', credentialAccountId: 'custodian', quietMinutes: undefined },
  { mode: 'plain', credentialAccountId: 'custodian', quietMinutes: null },
  { mode: 'e2ee', credentialAccountId: 'custodian', quietMinutes: undefined },
  { mode: 'e2ee', credentialAccountId: 'requester', quietMinutes: undefined },
  ...(['plain', 'e2ee'] as const).flatMap(mode => [undefined, 3, 8].map(quietMinutes => ({
    mode, credentialAccountId: 'requester' as const, quietMinutes, receiverLock: true,
  }))),
] as const)('creates only with the no-box PAT requester Account custody ($mode, $credentialAccountId, quiet: $quietMinutes, company lock: $receiverLock)', async row => {
  const { mode, credentialAccountId, quietMinutes } = row;
  const receiverLock = 'receiverLock' in row;
  if (receiverLock) {
    const original = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
    Object.defineProperty(configuration, 'organizationPolicy', { configurable: true, value: {
      status: 'loaded', policy: { schemaVersion: 2, organization: 'Receiver company', sessionDefaults: {
        locked: true, values: { settings: { coordinationHelperQuietReport: { afterMinutes: 8 } } },
      } },
    } });
    onTestFinished(() => { Object.defineProperty(configuration, 'organizationPolicy', original); });
  }
  cancellation = new AbortController();
  const sessionId = `requester-${mode}-${credentialAccountId}-${quietMinutes}-session`;
  const keys = installationKeyPairFixture();
  // Socket.IO is the remote Machine boundary used for directory preflight.
  // The published Machine is Plain independently of the requester's Account mode.
  vi.mocked(io).mockImplementation(() => createApiSessionSocketStub({
    emitWithAck: (event, payload) => new Promise(resolve => {
      if (!respondToExactMachineSessionSpawnRpc({ event, args: [payload, resolve], machineId: 'machine-1', sessionId })) {
        throw new Error(`Unexpected Machine socket event ${event}:${payload && typeof payload === 'object' ? Reflect.get(payload, 'method') : ''}`);
      }
    }),
  }) as ReturnType<typeof io>);
  // An own-Machine Start reads the installed catalog and CLI probe through the daemon's local transport.
  const localMachine = createLocalMachineActionTransportFixture('machine-1');
  const machineActionDirectTargetTransport: typeof localMachine = { ...localMachine, invoke: async (method, ...args) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return { protocolVersion: 1, projection: { v: 2, generation: 1,
        familiesById: {}, agentsById: { codex: { id: 'codex', title: 'Codex', capabilities: {
          sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
    }
    if (method === RPC_METHODS.CAPABILITIES_DETECT) {
      return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 1, data: {
        installed: true, version: '1.0', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
    }
    return await localMachine.invoke(method, ...args);
  } };
  const token = `e30.${Buffer.from(JSON.stringify({ sub: credentialAccountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
  const grant = { ...API_TOKEN_FULL_GRANT_V1,
    targets: { sessions: [], machines: ['machine-1'], environments: [] } };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-template-root', binding: {
    accountId: 'requester', principalId: 'requester', credentialId: 'pat', grant, accountEncryptionMode: mode,
    custodianAccountId: 'custodian', serverIdentityId: 'home-a', machineId: 'machine-1', installationId: 'installation-1',
    actionId: 'template.instantiate', requestId: 'requester-birth', target: { kind: 'machine', machineId: 'machine-1' },
    requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'requester-birth',
    executionTarget: { serverId: 'home-a', machineId: 'machine-1' }, directory: { kind: 'path', path: '/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false,
    ...(receiverLock ? { manager: { sessionId: 'lead-session' } } : {}),
    ...(quietMinutes !== undefined ? { startSettings: { coordinationHelperQuietReport: { afterMinutes: quietMinutes } } } : {}),
  });
  if (receiverLock) retainRestrictedSessionBirthCarrier(authorization, { startValues: { crewLeadMemoryEnabled: false } });
  const senderContext = { homeDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } };
  const senderBirthSettings = resolveSessionBirthSettingsV1({
    ...senderContext, nearer: [{ source: 'request', settings: input.startSettings }],
  }, {}, { record: {} });
  const signed = { authorizationToken: authorization.token, effectActionId: 'template.instantiate',
    target: authorization.binding.target, installationId: 'installation-1', requestId: authorization.binding.requestId,
    publicKey: keys.publicKey };
  const currentnessReads: string[] = [];
  const births: unknown[] = [];
  const events: string[] = [];
  const unexpectedRequests: string[] = [];
  let bornSession: Record<string, unknown> | undefined;
  vi.mocked(axios.request).mockImplementation(async config => {
    const url = new URL(String(config.url));
    const headers = AxiosHeaders.from(config.headers);
    expect(headers.has('Authorization')).toBe(false);
    if (url.pathname === '/v1/home/governance/get') {
      expect(config.data).toEqual({ projection: 'session_defaults' });
      expect(verifyExternalActionMachineRequestV1({ ...signed, effectActionId: 'home.governance.get',
        method: 'POST', path: url.pathname, body: config.data,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { homeDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } } };
    }
    unexpectedRequests.push(`REQUEST ${url}`);
    throw new Error(`Unexpected HTTP request ${url}`);
  });
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    if (String(url).includes('/v2/session-organization?')) {
      const path = new URL(String(url)).pathname + new URL(String(url)).search;
      const headers = AxiosHeaders.from(config?.headers);
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'GET', path,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { snapshot: { schemaVersion: 1, version: 1, pins: [], folders: [],
        folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] } } };
    }
    if (String(url).endsWith(`/v2/sessions/${sessionId}`)) {
      const headers = AxiosHeaders.from(config?.headers);
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'GET', path: `/v2/sessions/${sessionId}`,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { session: bornSession } };
    }
    if (String(url).endsWith('/v1/machines/machine-1')) {
      const headers = AxiosHeaders.from(config?.headers);
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'GET', path: '/v1/machines/machine-1',
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { machine: { id: 'machine-1', active: true, storageMode: 'plain', dataEncryptionKey: null,
        access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
        revokedAt: null, replacedByMachineId: null, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1, 2, 3, 4] },
          sessionSpawnPlacementOrigin: { protocolVersions: [1] } } } } };
    }
    if (String(url).includes('/v1/access-keys/')) {
      // The real binding owner requires the Session owner's Account, not the
      // selected Machine custodian's bearer (sessionMachineAccessKeyMutations).
      const headers = AxiosHeaders.from(config?.headers);
      if (headers.has('Authorization') && credentialAccountId !== 'requester') {
        return { status: 404, data: { error: 'Session or machine not found' } };
      }
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'GET', path: `/v1/access-keys/${sessionId}/machine-1`,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      events.push('machine-binding-read');
      return { status: 200, data: { accessKey: null } };
    }
    if (String(url).endsWith('/v1/account/encryption/currentness')) {
      const headers = AxiosHeaders.from(config?.headers);
      currentnessReads.push(headers.has('Authorization') ? 'custodian' : 'requester');
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'GET', path: '/v1/account/encryption/currentness',
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    }
    unexpectedRequests.push(`GET ${url}`);
    throw new Error(`Unexpected HTTP read ${url}`);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body: unknown, config) => {
    if (String(url).includes('/v1/access-keys/')) {
      expect(AxiosHeaders.from(config?.headers).has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'POST', path: `/v1/access-keys/${sessionId}/machine-1`, body,
        signature: String(AxiosHeaders.from(config?.headers).get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      events.push('machine-binding-write');
      return { status: 200, data: { success: true } };
    }
    if (String(url).endsWith(`/v2/sessions/${sessionId}/pending/template-onboarding`)) {
      const admission = SessionPendingTemplateOnboardingRequestV1Schema.parse(body);
      const headers = AxiosHeaders.from(config?.headers);
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'POST',
        path: `/v2/sessions/${sessionId}/pending/template-onboarding`, body,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      events.push('onboarding');
      return { status: 200, data: { v: 1, result: { status: 'accepted', localId: admission.request.localId } } };
    }
    if (String(url).endsWith('/lookup-by-tags')) {
      const headers = AxiosHeaders.from(config?.headers);
      expect(headers.has('Authorization')).toBe(false);
      expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'POST', path: '/v2/sessions/lookup-by-tags', body,
        signature: String(headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
      return { status: 200, data: { sessions: [] } };
    }
    if (!String(url).endsWith('/v1/sessions')) {
      unexpectedRequests.push(`POST ${url}`);
      throw new Error(`Unexpected HTTP write ${url}`);
    }
    births.push(body);
    expect(AxiosHeaders.from(config?.headers).has('Authorization')).toBe(false);
    expect(verifyExternalActionMachineRequestV1({ ...signed, method: 'POST', path: '/v1/sessions', body,
      signature: String(AxiosHeaders.from(config?.headers).get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
    events.push('birth');
    if (!body || typeof body !== 'object') throw new Error('Missing birth');
    const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(Reflect.get(body, 'ownerMetadata'));
    const sharedMetadata: unknown = Reflect.get(body, 'sharedMetadata');
    if (!sharedMetadata || typeof sharedMetadata !== 'object') throw new Error('Missing shared metadata');
    expect(ownerMetadata.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
    expect(Reflect.get(body, 'encryptionMode')).toBe(mode);
    bornSession = { id: sessionId, seq: 0,
      createdAt: 1, updatedAt: 1, active: false, activeAt: 1, archivedAt: null,
      metadataVersion: 1, metadataLayoutVersion: 1, metadata: Reflect.get(sharedMetadata, 'ciphertext'),
      ownerMetadata, encryptionMode: mode, agentState: null, agentStateVersion: 0,
      dataEncryptionKey: Reflect.get(body, 'dataEncryptionKey') ?? null, share: null };
    return { status: 200, data: { created: true, session: bornSession } };
  });
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    if (String(url).endsWith('/v1/features')) return Response.json(FeaturesResponseSchema.parse({ features: { sessions: { enabled: true }, sharing: { session: { enabled: true } } },
      capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } }));
    unexpectedRequests.push(`FETCH ${url}`);
    throw new Error(`Unexpected fetch ${url}`);
  }));
  const spawn = vi.fn(async () => ({ type: 'success', sessionId }));
  const executor = createCliActionExecutor({ credentials, token, sessionId: '', mode: 'plain', ctx: null, rawSession: {},
    serverId: 'home-a', serverIdentityId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test',
    externalActionMachineInstallationId: 'installation-1', externalActionMachineRequestPrivateKey: keys.secretKey,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    machineActionDirectTargetTransport,
    sessionSpawnDirectTargetTransport: { machineId: 'machine-1',
      // The daemon supplies its already-opened local metadata at this boundary.
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
      prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
      spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } },
  });
  const context: ActionExecutorContext = { surface: 'rpc', authority: 'account_automation', actionCaller: { kind: 'host' }, signal: cancellation.signal,
    runtimeAccountId: 'requester', serverId: 'home-a', serverIdentityId: 'home-a', actionRequestId: 'requester-birth',
    ...(receiverLock || mode === 'plain' ? { sessionCreationDefaults: { context: senderContext, authoredChoices: { executionTarget: input.executionTarget },
      ...senderBirthSettings } } : {}),
    externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
    externalActionCredential: { accountId: 'requester', principalId: 'requester', credentialId: 'pat', grant },
    machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: 'machine-1',
      installationId: 'installation-1', role: 'use', encryptionMode: 'e2ee' },
  };
  const invocation = invokeHostReviewedChildV1({ parent: { actionId: 'template.instantiate', input: { creation: input } }, context,
    child: { action: 'session.spawn_new', role: 'create_bot', input },
    admittedReview: { action: 'session.spawn_new', role: 'create_bot', surface: 'rpc' },
    invocationServices: { sessionCreation: { beforeLaunch: async () => {},
      hostOnboarding: { templateName: 'Scoped helper', templateVersion: '1.0.0' } } },
    execute: (childInput, childContext, actionId) => executor.execute(actionId, childInput, childContext),
  });
  runningInvocation = invocation;
  const result = await invocation;
  if (receiverLock && quietMinutes === 3) {
    expect(result).toMatchObject({ ok: false, errorCode: 'organization_policy_locked', effectAttempted: false });
    expect(births).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
    return;
  }
  if (receiverLock) {
    expect(result, JSON.stringify({ result, events, unexpectedRequests })).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(births).toHaveLength(1);
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: mode,
      envelope: bornSession?.ownerMetadata, material: credentials.encryption });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { runtime: { tellLeadWhenQuietAfterMs: 480_000 } } });
    if (!opened.ok) throw new Error('Expected the requester to open the birth');
    expect(opened.ownerMetadata.work?.sessionStartSettingsV1).toMatchObject({
      coordinationHelperQuietReport: { value: { afterMinutes: 8 }, source: 'policy', fixed: true },
    });
    return;
  }
  if (mode === 'plain' || credentialAccountId === 'requester') {
    expect(result, JSON.stringify({ result, currentnessReads, birthCount: births.length, events, unexpectedRequests })).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
    expect(currentnessReads).toEqual(['requester', 'requester']);
    expect(births).toHaveLength(1);
    if (mode === 'plain') {
      if (quietMinutes === undefined) {
        expect(bornSession?.ownerMetadata).toMatchObject({ t: 'plain',
          v: { work: { sessionStartSettingsV1: { coordinationHelperQuietReport: { value: { afterMinutes: 3 }, source: 'home' } } } },
        });
      } else {
        expect(bornSession?.ownerMetadata).toMatchObject({
          t: 'plain',
          v: { work: { sessionStartSettingsV1: { coordinationHelperQuietReport: {
            value: { afterMinutes: quietMinutes }, source: 'request',
          } } } },
        });
      }
    }
    expect(unexpectedRequests).toEqual([]);
    expect(events).toEqual(['birth', 'machine-binding-read', 'machine-binding-write', 'onboarding']);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: sessionId, freshSessionCreation: true }),
      expect.objectContaining({ localActionContext: expect.objectContaining({ runtimeAccountId: 'requester' }) }));
  } else {
    expect(result, JSON.stringify({ result, currentnessReads, birthCount: births.length })).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    // A readable plugin release supplies content, never the requester's E2EE custody.
    runningInvocation = executor.execute('template.instantiate', {
      source: { kind: 'plugin', registryItem: { sourceId: 'npm', itemId: 'helper', version: '1.0.0' }, contributionId: 'template' },
      expectedVersion: '1.0.0', creation: input,
    }, context);
    expect(await runningInvocation).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    expect(currentnessReads).toEqual([]);
    expect(births).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
  }
});

// A guest starts a Session on another person's Machine. Home answers the guest's signed Start and hides
// the Session from the Machine owner's credential alone, as its Session detail route does.
async function startAsGuest(mode: 'plain' | 'e2ee', options: { signedFirstInput?: false; withholdKeyAfterLaunch?: true; homeKeyAfterLaunch?: true; retry?: true | 'unreadable'; guestCapacity?: { first: number; onRetry: number }; nativeResume?: true } = {}) {
  return await withRestrictedMachineStartupClient(async installed => {
    const [sessionId, machineId, homeId, serverHttpBaseUrl] = ['guest-session', 'owner-machine', 'srv_cliFixture', 'http://home.test'];
    const { installationId } = installed;
    const installation = await readOrCreateInstallationIdentity();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'machine-owner', sid: 'installed-sign-in' })).toString('base64url')}.signature`;
    // The owner's Account can open its own content; none of it may serve the guest's Session.
    const credentials = { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
    await installed.installUnsigned({ accountId: 'machine-owner', machineId });
    const target = { kind: 'machine' as const, machineId };
    const spawnInput = SessionSpawnNewInputV2Schema.parse({ creationKey: 'guest-start', executionTarget: { serverId: homeId, machineId },
      directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      initialInput: { text: 'Start here.' } });
    // Home projects this tag from the present person's Start (auth.ts, verifiedPresentSessionSpawnCreationTag).
    const creationTag = projectPresentSessionSpawnFirstInputCreationTagV1(spawnInput, 'guest-request');
    if (!creationTag) throw new Error('Expected a first-input creation tag');
    const minted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-start', binding: {
      actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: mode,
      accountId: 'guest', custodianAccountId: 'machine-owner', serverIdentityId: homeId, machineId, installationId,
      requestId: 'guest-request', requestEnvelopeDigest: 'a'.repeat(43), target, restrictedTarget: true,
      ...(options.signedFirstInput === false ? {} : { verifiedPresentSessionSpawnCreationTag: creationTag }),
      ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
    } });
    const dataKey = new Uint8Array(randomBytes(32));
    let sealedStart = minted;
    let birth: Parameters<typeof retainRestrictedSessionBirthCarrier>[1]['birth'] | undefined;
    let machineEnvelope: string | null = null;
    const homeKey = new Uint8Array(randomBytes(32));
    let homeKeyEnvelope: string | null = null;
    if (mode === 'e2ee') {
      birth = { sessionId: 'guest-session', sessionDataKey: encodeBase64(dataKey),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', contentRoot: randomBytes(32), purpose: 'session', dataKey, randomBytes })),
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          ownerMetadata: { v: 1, workspace: { path: '/repo', host: 'guest' } }, randomBytes }) };
      sealedStart = sealManagedControllerActionCodecV1({ authorization: minted, restrictedSessionBirth: birth,
        material: { type: 'dataKey', machineKey: new Uint8Array(randomBytes(32)) },
        invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
        ...await loadInstallationKeysV1({ installationMlDsa65PublicKey: installed.installationMlDsa65Pk, installationXWingPublicKey: installed.installationXWingPk }), randomBytes });
      const recoverySecret = randomBytes(32);
      const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))).toString('base64url');
      const recipient = { v: 1 as const, homeId, machineId, installationId, accountId: 'machine-owner',
        installationMlDsa65Pk: installed.installationMlDsa65Pk, installationXWingPk: installed.installationXWingPk };
      const paired = await signMachineInstallationBindingV1({ payload: recipient, recoverySecret, accountMlDsa65Pk, randomBytes });
      const sealSessionKey = async (key: Uint8Array) => {
        const sealed = paired && await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: key, binding: paired, expected: recipient,
          accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes });
        if (!sealed) throw new Error('Expected the Session key sealed to this installation');
        return encodeBase64(sealed);
      };
      machineEnvelope = await sealSessionKey(dataKey);
      homeKeyEnvelope = await sealSessionKey(homeKey);
    }
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: sealedStart, serverId: configuration.activeServerId,
      serverIdentityId: homeId, serverHttpBaseUrl, target, installationId, privateKey: installation.privateKey, rootAdmitted: true,
      isCurrent: async () => true });
    if (!authorization) throw new Error('Expected the installed daemon to hold the signed Start');
    if (birth) retainRestrictedSessionBirthCarrier(authorization, { birth });

    const ownerReads: string[] = [];
    let launched = false;
    let retrying = false;
    let bornSession: ReturnType<typeof createSessionRecordFixture> | undefined;
    vi.mocked(axios.post).mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/sessions') {
        const created = bornSession === undefined;
        const row = body as Parameters<typeof createSessionRecordFixture>[0] & { sharedMetadata: { ciphertext: string } };
        bornSession ??= createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 1, active: true,
          metadata: row.sharedMetadata.ciphertext, ownerMetadata: row.ownerMetadata, agentState: row.agentState, dataEncryptionKey: null, share: null });
        return { status: 200, data: { created, session: { id: sessionId, encryptionMode: mode } } };
      }
      if (path === `/v1/sessions/${sessionId}/machine-secret-grants`) return { status: 200, data: { ok: true, grants: [] } };
      // The guest's Session is in none of the Machine owner's lookups.
      if (path === '/v2/sessions/lookup-by-tags') { ownerReads.push(path); return { status: 200, data: { sessions: [] } }; }
      throw new Error(`Unexpected Home write ${path}`);
    });
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        ownerReads.push(path);
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      if (path.startsWith('/v2/sessions')) {
        const signature = AxiosHeaders.from(config?.headers).get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER);
        if (!signature || !verifyExternalActionMachineRequestV1({ authorizationToken: 'home-signed-start', effectActionId: 'session.spawn_new',
          target, installationId, requestId: 'guest-request', publicKey: decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url'),
          method: 'GET', path, signature: String(signature) })) {
          ownerReads.push(path);
          return { status: 404, data: { error: 'Session not found' } };
        }
        // Home answers a signed read it no longer admits, or whose key was not delivered, with this refusal.
        if (launched && (options.withholdKeyAfterLaunch || retrying && options.retry === 'unreadable')) {
          return { status: 403, data: { error: 'credential_scope_denied' } };
        }
        return { status: 200, data: { session: bornSession, restrictedRuntimeAdmission: { v: 1 },
          accessKey: { machineEnvelope: launched && options.homeKeyAfterLaunch ? homeKeyEnvelope : machineEnvelope } } };
      }
      // The spawn's own sign-in check is the one read the Machine owner makes.
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'machine-owner' } };
      ownerReads.push(path);
      // Home lets the owner read their own Account, but that Account must not decide anything for the guest.
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      return { status: 403, data: { error: 'credential_scope_denied' } };
    });
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      const { pathname } = new URL(url instanceof Request ? url.url : String(url));
      if (pathname === '/v1/account/profile') return Response.json({ id: 'machine-owner' });
      if (pathname !== '/v1/features') {
        ownerReads.push(pathname);
        return Response.json({ error: 'credential_scope_denied' }, { status: 403 });
      }
      return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    }));

    // The Machine socket to Home is the boundary: Home stores one input per localId.
    const admitted: { request: ReturnType<typeof SessionPendingEnqueueByMachineRequestV1Schema.parse>; authorization: unknown }[] = [];
    const machineAdmissionTransport: NonNullable<CreateSpawnedSessionParams['machineAdmissionTransport']> = async (raw, context) => {
      const request = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
      const status = admitted.some(input => input.request.localId === request.localId) ? 'alreadyAccepted' as const : 'accepted' as const;
      admitted.push({ request, authorization: context?.callerInputAuthorization });
      return { status, localId: request.localId };
    };
    const start = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createSpawnedSession({ credentials, serverIdentityId: homeId,
      directory: '/repo', machineId, accountEncryptionCurrentness: null, sessionCreationTag: creationTag,
      ...(options.nativeResume ? { resume: 'retained-provider-session' } : {}),
      ...(options.guestCapacity ? {
        startSettingsApplied: { coordinationWorkAtOnce: {
          value: { limit: retrying ? options.guestCapacity.onRetry : options.guestCapacity.first }, source: 'request' as const,
        } },
        accountSettings: { coordinationWorkAtOnce: { limit: 9 } },
      } : {}),
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      initialInput: { text: 'Start here.' },
      // The Start Action hands over only a root that carries the signed first-input tag.
      ...(options.signedFirstInput === false ? {} : { initialInputAuthorization: authorization }),
      buildInitialInputHandoff: localId => buildSessionSpawnInitialInputAdmissionForLocalIdV1({
        actionCaller: { kind: 'host' }, callerSurface: 'ui', callerAuthority: 'present_user', localId }),
      machineAdmissionTransport,
      directTransport: { resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }), spawn: async request => {
        // The Agent process is the boundary; the Session birth and attach use the production owner.
        const committed = await commitDaemonLaunchSession({ credentials, directory: request.directory,
          api: { getOrCreateSession: async () => { throw new Error('The Machine owner must not create the guest Session'); } },
          options: { ...request, spawnActionContext: { externalActionExecutionAuthorization: authorization } } });
        if (!committed.ok) return committed.result;
        launched = true;
        return { type: 'success', sessionId, sessionCreationOutcome: committed.session.sessionCreationOutcome };
      } } }));
    const retry = () => { launched = false; retrying = true; return start(); };
    const first = await start();
    const firstMetadata = bornSession?.ownerMetadata;
    const retried = options.retry ? await retry() : undefined;
    return { sessionId, homeId, machineId, creationTag, authorization, dataKey, admitted, ownerReads,
      first, retried, firstMetadata, reopenedMetadata: bornSession?.ownerMetadata };
  });
}

it.each(['plain', 'e2ee'] as const)("admits a guest's first message as the guest on another person's Machine, and rejoins it on retry (%s)", async mode => {
  const f = await startAsGuest(mode, { retry: true });
  const localId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: f.creationTag });
  expect(f.first).toMatchObject({ disposition: 'created', sessionId: f.sessionId, initialInput: { status: 'accepted', localId } });
  expect(f.admitted[0]).toMatchObject({ authorization: { binding: { accountId: 'guest' } },
    request: { sessionId: f.sessionId, targetMachineId: f.machineId, localId, requestedAction: { kind: 'send_now' },
      content: { t: mode === 'plain' ? 'plain' : 'encrypted' } } });
  const { content } = f.admitted[0]!.request;
  const record = content.t === 'plain' ? content.v
    : decryptSessionPayload({ ctx: { encryptionKey: f.dataKey, encryptionVariant: 'dataKey' }, ciphertextBase64: content.c });
  expect(record).toMatchObject({ role: 'user', content: { type: 'text', text: 'Start here.' }, meta: { happierInputRequestV1: {
    actionRequestAttributionV1: { requester: { serverId: f.homeId, accountId: 'guest' } } } } });

  expect(f.retried).toMatchObject({ disposition: 'rejoined', sessionId: f.sessionId, initialInput: { status: 'alreadyAccepted', localId } });
  expect(f.admitted).toHaveLength(2);
  expect(f.admitted[1]!.request.requestEqualityEvidenceV1).toEqual(f.admitted[0]!.request.requestEqualityEvidenceV1);
  expect(f.ownerReads).toEqual([]);
});

it('leaves capacity absent when continuing a native Provider Session', async () => {
  const birth = await startAsGuest('plain', { nativeResume: true, guestCapacity: { first: 3, onRetry: 7 } });
  expect(birth.first).toMatchObject({ disposition: 'created' });
  const metadata = birth.firstMetadata;
  if (metadata?.t !== 'plain') throw new Error('Expected plain Session metadata');
  expect(metadata.v).not.toHaveProperty('workCapacityV1');
});

it("keeps the guest's own initial capacity when reopening on another person's Machine", async () => {
  const birth = await startAsGuest('plain', { retry: true, guestCapacity: { first: 3, onRetry: 7 } });
  expect(birth.first).toMatchObject({ disposition: 'created' });
  expect(birth.firstMetadata).toMatchObject({ t: 'plain', v: { workCapacityV1: { v: 1, limit: 3 } } });
  expect(birth.retried).toMatchObject({ disposition: 'rejoined' });
  expect(birth.reopenedMetadata).toEqual(birth.firstMetadata);
  expect(birth.ownerReads).toEqual([]);
});

it.each(['plain', 'e2ee'] as const)("refuses a first message the guest did not sign instead of sending it as the Machine owner (%s)", async mode => {
  const f = await startAsGuest(mode, { signedFirstInput: false });
  expect(f.first).toMatchObject({ sessionId: f.sessionId, initialInput: { status: 'rejected', code: 'session_input_unauthorized' } });
  expect(f.admitted).toEqual([]);
  expect(f.ownerReads).toEqual([]);
});

it.each(['plain', 'e2ee'] as const)("does not report an accepted first message as unsent when the retry cannot open the Session (%s)", async mode => {
  const f = await startAsGuest(mode, { retry: 'unreadable' });
  expect(f.first).toMatchObject({ initialInput: { status: 'accepted' } });
  expect(f.retried).toMatchObject({ disposition: 'rejoined', initialInput: { status: 'outcomeUnknown',
    localId: buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: f.creationTag }), code: 'session_input_rejoin_unavailable' } });
  expect(f.admitted).toHaveLength(1);
  expect(f.ownerReads).toEqual([]);
});

it("refuses an encrypted guest's first message when this installation has no key for it", async () => {
  const f = await startAsGuest('e2ee', { withholdKeyAfterLaunch: true });
  expect(f.first).toMatchObject({ sessionId: f.sessionId, initialInput: { status: 'rejected', code: 'session_input_target_unavailable' } });
  expect(f.admitted).toEqual([]);
  expect(f.ownerReads).toEqual([]);
});

it("does not send an encrypted guest's first message under a key the Home sealed to this installation", async () => {
  const f = await startAsGuest('e2ee', { homeKeyAfterLaunch: true });
  expect(f.first).toMatchObject({ sessionId: f.sessionId, initialInput: { status: 'rejected', code: 'session_input_target_unavailable' } });
  expect(f.admitted).toEqual([]);
});
