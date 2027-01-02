// Keep the real UI Account/Sync owners below their canonical native boundaries.
import '../../../../ui/sources/dev/vitestSetup';
import axios, { AxiosHeaders } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { machineRowKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionMetadataInactiveModelIntentOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { AccountSettingsSchema, FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER, RPC_METHODS,
  SessionCurrentProjectionRecordV1Schema, SessionTeamCredentialBindingMetadataPatchV1Schema, SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema,
  SessionOwnerMetadataEnvelopeV1Schema, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol';
import { SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_CONFIG_OPTION_IDS_SOURCE_ID, SESSION_CONFIG_OPTION_VALUES_SOURCE_ID } from '@happier-dev/protocol/sessions/control/sessionConfigOptionV1';
import { parseSocketRpcAuthorizationContext } from '@happier-dev/protocol/rpc';
import { createSessionActiveModelSelection, projectSessionModelRefToExecutionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, createAccountTokenForTests } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture } from '@/testkit/backends/sessionFixtures';
import { standardCleanup } from '../../../../ui/sources/dev/testkit/cleanup/standardCleanup';
import { applyActiveModelFacts } from '@/providers/sessions/applyActiveModelFacts';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createSessionConfigOptionEnvironmentOwner, registerMachineSessionConfigOptionRpcHandlers } from '@/api/machine/rpcHandlers.sessionConfigOptions';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createRequesterSessionRuntimeContextResolver, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { TrackedSession } from '@/daemon/types';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

vi.mock('socket.io-client', async importOriginal =>
  (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

let daemonAnswer: (method: string, params: unknown, context: RpcHandlerContext) => unknown;
installDisconnectedServerSocketBoundary(socket => {
  vi.mocked(socket.connect).mockImplementation(() => {
    socket.connected = true;
    for (const listener of socket.listeners('connect')) listener();
    return socket;
  });
  vi.spyOn(socket, 'timeout').mockReturnValue(socket);
  vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload: unknown) => {
    if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
    if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
      throw new Error('Invalid daemon RPC');
    }
    const authorization = parseSocketRpcAuthorizationContext('authorization' in payload ? payload.authorization : undefined);
    try {
      return { ok: true, result: await daemonAnswer(payload.method, payload.params, {
        ...(authorization ? { authorization } : {}), signal: new AbortController().signal,
      }) };
    } catch (error) {
      const errorCode = readRpcErrorCode(error);
      if (!errorCode) throw error;
      return { ok: true, result: { errorCode, error: error instanceof Error ? error.message : 'Unknown error' } };
    }
  });
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await (await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('../../../../ui/sources/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverId: string;
const accountId = 'session-parity-account';
const sessionId = 'c123456789012345678901234';
const machineId = 'session-parity-machine';
const credentials = { token: createAccountTokenForTests(accountId), encryption: null } as const;
const controls = [SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1] as const;

beforeEach(async () => {
  await homes.reset();
  serverId = await homes.addHome({ name: 'Session parity', serverUrl: 'https://session-parity.test', accountId });
  connection = await restoreServerAccountForTest({ serverUrl: 'https://session-parity.test', accountId, request: homes.request });
  installHomeGovernanceBoundaries(homes);
  // The CLI's Axios HTTP leaf shares the same Home fixtures as the UI fetch leaf.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(AxiosHeaders.from(config?.headers).toJSON())) {
      if (value != null) headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
    }
    const response = await homes.request(String(url), { method: 'GET', headers });
    return { status: response.status, data: await response.json() };
  });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, config) => {
    const headers = new Headers(AxiosHeaders.from(config?.headers).toJSON() as Record<string, string>);
    const response = await homes.request(String(url), { method: 'PATCH', headers, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  });
  const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
    approvalWaivedSurfaces: Object.fromEntries(controls.map(id => [id, ['agent', 'mcp', 'cli']])) } });
  storage.setState({ settings });
  homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
  const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
  storage.setState(state => ({ profile: { ...state.profile!, id: accountId }, machines: { [machineId]: machine }, machineListByServerId: {} }));
  const machineRow = createPlainMachineRowFixture({ id: machineId, accountId });
  homes.answer(serverId, '/v1/machines', { body: [machineRow] });
  homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: machineRow } });
  daemonAnswer = () => { throw new Error('Unexpected daemon RPC'); };
});
afterEach(async () => {
  standardCleanup();
  if (connection) { await connection.dispose(); connection = undefined; }
  vi.restoreAllMocks();
});

function installConfigSession(metadata: NonNullable<ReturnType<typeof createSessionFixture>['metadata']> = { path: '/checkout', host: 'test', flavor: 'opencode', machineId,
    sessionModelsV1: { v: 1 as const, agentId: 'opencode', updatedAt: 1, currentModelId: 'vendor/model',
      availableModels: [{ id: 'vendor/model', name: 'Current model', modelOptions: [
        { id: 'enabled', name: 'Enabled', type: 'boolean' as const, currentValue: false },
      ] }] },
    sessionConfigOptionsV1: { v: 1 as const, agentId: 'opencode', updatedAt: 1, configOptions: [{ id: 'effort',
      name: 'Thinking', type: 'select' as const, currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] } }, modern = false, active = true) {
  const session = createSessionFixture({ id: sessionId, serverId, active, metadata });
  storage.setState({ sessions: { [sessionId]: session } });
  let row = modern ? createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active, metadata }) : SessionCurrentProjectionRecordV1Schema.parse({ ...session, metadataLayoutVersion: 0, metadata: JSON.stringify(metadata),
    effectiveAccess: { v: 1, level: session.access!.level, sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
    responsibleAccountId: null, responsibleAccount: null, share: null, archivedAt: null, agentState: null, dataEncryptionKey: null,
    pendingCount: 0, pendingVersion: 0 });
  const answer = { select: (input: unknown) => {
    if (input == null) return { body: { session: row } };
    const teamPatch = SessionTeamCredentialBindingMetadataPatchV1Schema.safeParse(input);
    const patch = teamPatch.success ? teamPatch.data
      : SessionMetadataInactiveModelIntentOwnerPatchV1Schema.safeParse(input).data ?? SessionMetadataTuplePatchV1Schema.parse(input);
    if (patch.mode === 'owner_inactive_model_intent' && row.active) return { status: 409, body: { code: 'session_active' } };
    if (patch.mode === 'shared_editor') throw new Error('Expected owner config write');
    const target = patch.mode === 'owner_migration' ? patch.target : patch;
    row = SessionCurrentProjectionRecordV1Schema.parse({ ...row, metadataLayoutVersion: 1,
      metadata: target.sharedMetadata.ciphertext, ownerMetadata: target.ownerMetadata, agentState: target.agentState.ciphertext,
      metadataVersion: row.metadataVersion + 1, agentStateVersion: (row.agentStateVersion ?? 0) + 1 });
    return { body: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } }) };
  } };
  homes.answer(serverId, `/v2/sessions/${sessionId}`, answer);
  homes.answer(serverId, `/v2/sessions/${sessionId}?accessProjectionVersion=1`, answer);
  return () => row;
}

function installEncryptedConfigSession(machineKey: Uint8Array, contentRoot: Uint8Array) {
  const metadata = { path: '/checkout', host: 'test', flavor: 'codex', machineId };
  const content = createEncryptedSessionContentFixture({ sessionId, metadata,
    machineKey, contentRoot, keyMadeByAccount: true });
  const session = createSessionFixture({ id: sessionId, serverId, active: true, encryptionMode: 'e2ee', metadata });
  storage.setState({ sessions: { [sessionId]: session } });
  const row = SessionCurrentProjectionRecordV1Schema.parse({ ...session, ...content, metadataLayoutVersion: 1,
    effectiveAccess: { v: 1, level: session.access!.level, sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
    responsibleAccountId: null, responsibleAccount: null, share: null, agentState: null, agentStateVersion: 1,
    pendingCount: 0, pendingVersion: 0 });
  const answer = { select: () => ({ body: { session: row } }) };
  homes.answer(serverId, `/v2/sessions/${sessionId}`, answer);
  homes.answer(serverId, `/v2/sessions/${sessionId}?accessProjectionVersion=1`, answer);
}

describe('CLI current-Session control owners', () => {
  it('lets a signed-in plain Session owner pick their connected account on a shared Full Machine', async () => {
    installConfigSession({ path: '/checkout', host: 'test', flavor: 'codex', machineId }, true);
    const custodianAccountId = 'machine-custodian';
    const row = {
      ...createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId,
        machine: createMachineFixture({ id: machineId, activeAt: Date.now(), presenceProtocolVersion: 1, accessClass: 'full' }) }),
      ...machineRowKeysFixture(installationKeyPairFixture(), 'test-installation'),
    };
    homes.answer(serverId, '/v1/machines', { body: [row] });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: row } });
    const signedIn = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      credentialProvenance: 'stored_session' as const, encryption: null };
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executorOptions = { credentials: signedIn, serverId, serverApiUrl: 'https://session-parity.test',
      externalActionClient: true, serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready' as const, features, provenance: 'authenticated' as const }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) };
    const original = createCliActionExecutorFromCredentials(executorOptions);
    const actionId = SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1;
    const mintPath = `/v1/actions/${actionId}/execution-authorization`;
    const http = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const path = new URL(String(url)).pathname;
      if (path === mintPath) {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId,
          failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: 'unsupported_operation' } } };
      }
      const headers = new Headers(AxiosHeaders.from(config?.headers).toJSON() as Record<string, string>);
      const response = await homes.request(String(url), { method: 'POST', headers, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    });
    const serviceId = 'happier.agent.codex/openai-codex';
    const selections = (profileId: string) => ({ sessionId, machineId,
      routing: { agentId: 'external-agent', selectedServiceId: serviceId, bindings: { v: 2 as const, bindingsByServiceId: {
        [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId },
      } } } });
    const applied: string[] = [];
    daemonAnswer = (method, raw, context) => {
      expect(method).toBe(`${machineId}:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`);
      expect(context.authorization).toEqual({ kind: 'session.write', sessionId });
      const chosen = SessionConnectedServiceAuthSwitchRpcParamsSchema.parse(raw).bindings.bindingsByServiceId[serviceId];
      if (chosen?.source !== 'connected' || chosen.selection !== 'profile' || !chosen.profileId) throw new Error('Expected a connected profile');
      applied.push(chosen.profileId);
      return { ok: true, action: 'metadata_updated' };
    };
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    const native = createCliActionExecutorFromCredentials({ ...executorOptions, pluginActionExecutionOwner: 'current_process' });
    expect(await native.execute(actionId, selections('first'), context))
      .toMatchObject({ ok: true, result: { ok: true, action: 'metadata_updated' } });

    const result = await original.execute(actionId, selections('second'), context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, action: 'metadata_updated' } });
    expect(applied).toEqual(['first', 'second']);
    expect(http.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain(mintPath);
  });

  it('lets a signed-in encrypted Session owner pick their connected account on a shared Full Machine', async () => {
    const machineKey = new Uint8Array(32).fill(19);
    const contentRoot = new Uint8Array(32).fill(23);
    installEncryptedConfigSession(machineKey, contentRoot);
    const custodianAccountId = 'machine-custodian';
    const row = {
      ...createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId,
        machine: createMachineFixture({ id: machineId, activeAt: Date.now(), presenceProtocolVersion: 1, accessClass: 'full' }) }),
      ...machineRowKeysFixture(installationKeyPairFixture(), 'test-installation'),
    };
    homes.answer(serverId, '/v1/machines', { body: [row] });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: row } });
    const signedIn = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      credentialProvenance: 'stored_session' as const,
      encryption: { type: 'dataKey' as const, machineKey, contentRoot, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(signedIn);
    const readHttp = vi.mocked(axios.get).getMockImplementation();
    if (!readHttp) throw new Error('Expected the shared HTTP fixture');
    vi.mocked(axios.get).mockImplementation(async (url, config) =>
      new URL(String(url)).pathname === '/v1/account/encryption/currentness'
        ? await readCurrentness()
        : new URL(String(url)).pathname === '/v1/account/encryption'
          ? { status: 200, data: { mode: 'e2ee', updatedAt: 1 } }
          : await readHttp(url, config));
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId,
        failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: 'unsupported_operation' } } };
    });
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executor = createCliActionExecutorFromCredentials({ credentials: signedIn, serverId, serverApiUrl: 'https://session-parity.test',
      externalActionClient: true, serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready' as const, features, provenance: 'authenticated' as const }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
    const serviceId = 'happier.agent.codex/openai-codex';
    const routing = { agentId: 'external-agent', selectedServiceId: serviceId, bindings: {
      v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'encrypted' } },
    } };
    const context = { surface: 'cli', authority: 'present_user' } as const;
    daemonAnswer = (method, raw, context) => {
      expect(method).toBe(`${machineId}:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`);
      expect(context.authorization).toEqual({ kind: 'session.write', sessionId });
      expect(SessionConnectedServiceAuthSwitchRpcParamsSchema.parse(raw).bindings.bindingsByServiceId[serviceId])
        .toEqual({ source: 'connected', selection: 'profile', profileId: 'encrypted' });
      return { ok: true, action: 'metadata_updated' };
    };
    const result = await executor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, {
      sessionId, machineId, routing,
    }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, action: 'metadata_updated' } });
    await expect(executor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, {
      sessionId, machineId: 'another-machine', routing,
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'session_address_mismatch' });
  });

  it('saves the signed-in guest’s model intent for their stopped plain Session on a Full Machine', async () => {
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const oldSelection = { agentTargetKey, providerConnectionId: null, modelId: 'vendor/previous' };
    const readRow = installConfigSession({ path: '/checkout', host: 'test', flavor: 'opencode', machineId,
      modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: oldSelection } }, true, false);
    const machine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'machine-custodian',
      machine: createMachineFixture({ id: machineId, activeAt: Date.now(), presenceProtocolVersion: 1, accessClass: 'full' }) });
    homes.answer(serverId, '/v1/machines', { body: [machine] });
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine } });
    const readIntent = () => {
      const row = readRow();
      const owner = SessionOwnerMetadataEnvelopeV1Schema.parse(row.ownerMetadata);
      if (owner.t !== 'plain') throw new Error('Expected the guest’s plaintext owner metadata');
      return projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(row.metadata), ownerMetadata: owner.v }).modelSelectionIntentV1;
    };

    const actionId = SESSION_MODEL_SET_ACTION_ID_V1;
    const actionPath = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe(actionPath);
      const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
      expect(envelope.target).toEqual({ kind: 'session', sessionId });
      return { status: 200, data: { v: 1, actionId, requestId: envelope.requestId,
        execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } } };
    });
    const signedIn = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      credentialProvenance: 'stored_session' as const, encryption: null };
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executor = createCliActionExecutorFromCredentials({ credentials: signedIn, serverId, serverApiUrl: 'https://session-parity.test',
      serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features, provenance: 'authenticated' }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
    const modelId = 'vendor/next';
    expect(readIntent()).toMatchObject({ selection: oldSelection });
    const result = await executor.execute(actionId, { sessionId, modelId }, { surface: 'cli', authority: 'present_user' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true, status: 'intent_updated', sessionId, modelId } });
    expect(readIntent()).toMatchObject({ selection: { ...oldSelection, modelId } });
    expect(readRow().active).toBe(false);
  });

  it.each([false, true])('uses the requester’s Qwen effort options on a shared Machine (limited Team model: %s)', async limited => {
    const agentId = 'qwen';
    const agentTargetKey = 'agent:happier.agent.qwen/qwen';
    const modelId = 'standin-2';
    const oldModelId = 'standin-1';
    const model = { id: modelId, name: 'Shared model' };
    const teamRef = { source: 'team_resource' as const, deliveryMode: 'brokered' as const,
      agentTargetKey, teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 3, modelId };
    const effort = { id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select' as const,
      currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }] };
    const activeSelection = createSessionActiveModelSelection({
      source: 'runtime_readback', runner: { pid: 42, processStartTimeMs: 1 },
      selection: { agentTargetKey, providerConnectionId: null, modelId: oldModelId },
      teamCredentialModel: projectSessionModelRefToExecutionModelSelection({ ...teamRef, modelId: oldModelId }).teamCredentialModel,
    });
    if (!activeSelection) throw new Error('Expected the Agent’s admitted Team model');
    const nativeEffort = { ...effort, id: 'thought_level', category: 'thought_level',
      options: [...effort.options, { value: 'high', name: 'High' }] };
    const readRow = installConfigSession({
      path: '/checkout', host: 'test', flavor: agentId, machineId,
      sessionConfigOptionsV1: { v: 1, agentId, updatedAt: 2, configOptions: [nativeEffort] },
      ...(limited ? {
        modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: { ...teamRef, modelId: oldModelId } },
        sessionModelsV1: { v: 1, agentId, updatedAt: 2, currentModelId: oldModelId,
          availableModels: [{ id: oldModelId, name: 'Previous model' }],
          currentModel: { id: oldModelId, name: 'Previous model' },
          activeSelectionV1: activeSelection,
        },
      } : {}),
    }, limited);
    const custodian = { token: createAccountTokenForTests('machine-custodian'), encryption: null };
    const installationId = 'test-installation';
    const attribution = { serverId, accountId, machineId, installationId };
    // Retain the authenticated requester supplied by the Machine runtime. HTTP remains
    // the mocked boundary, and the actual resolver checks this Session and attribution.
    const requester = { bootstrap: { attribution, credentials, serverHttpBaseUrl: 'https://session-parity.test',
      getBoundSessionId: () => sessionId }, isCurrent: async () => true } as unknown as RequesterSessionRuntimeContext;
    const tracked = { happySessionId: sessionId, requesterSessionRuntimeContext: requester,
      requesterWorkAttributionV1: attribution } as TrackedSession;
    const trackedSessions = new Map([[sessionId, tracked]]);
    const custody = createRequesterSessionAccountContextCustody({ trackedSessions, serverId, machineId,
      externalActionAccountId: 'machine-custodian', isRetired: () => false,
      resolveRequesterSessionRuntimeContext: createRequesterSessionRuntimeContextResolver({
        trackedSessions, getCreateRuntime: () => null, recoverBootstrap: async () => null,
      }),
    });
    const handlers = new Map<string, RpcHandler>();
    registerMachineSessionConfigOptionRpcHandlers({
      withEnvironment: createSessionConfigOptionEnvironmentOwner({
        machineId, serverId, credentials: custodian, ...custody,
        readTeamModel: async ({ ref, credentials: reader }) => {
          expect(reader.token).toBe(credentials.token);
          return ref.modelId === modelId && ref.resourceId === teamRef.resourceId ? { ...model, modelOptions: [effort] } : undefined;
        },
      }),
      rpcHandlerManager: { registerHandler: (method, handler) => handlers.set(method, handler as RpcHandler) },
    });
    const context: RpcHandlerContext = { signal: new AbortController().signal,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'machine-custodian',
        machineId, installationId, role: 'use', encryptionMode: 'plain' } };
    const read = handlers.get(RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_CHOICES)!;
    const write = handlers.get(RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET)!;
    if (limited) {
      daemonAnswer = (method, raw, rpcContext) => runWithServerHttpBaseUrl('https://session-parity.test',
        () => Promise.resolve(handlers.get(method.slice(machineId.length + 1))!(raw, { ...rpcContext, ...context })));
      const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: 'https://session-parity.test',
        pluginActionExecutionOwner: 'current_process', serverIdentityId: 'srv_session_parity',
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features, provenance: 'authenticated' }),
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
      const actionContext = { surface: 'cli' as const, authority: 'account_automation' as const, defaultSessionId: sessionId };
      const app = createDefaultActionExecutor({ readSelectedTeamModelOptions: () => [effort] });
      const appContext = { serverId, expectedAccountId: accountId, surface: 'ui' as const };
      const selection = projectSessionModelRefToExecutionModelSelection(teamRef).teamCredentialModel;
      expect(await app.execute(SESSION_MODEL_SET_ACTION_ID_V1, { sessionId, teamCredentialModel: selection }, appContext))
        .toMatchObject({ ok: false, errorCode: 'restart_required', details: { requestedTeamSelection: selection } });
      const request = { sessionId, configId: effort.id, valueId: 'low' };
      expect(await app.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, request, appContext))
        .toMatchObject({ ok: true, result: request });
      expect(await executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, {
        actionId: SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, fieldPath: 'valueId',
        optionsSourceId: SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, sessionId, draftInput: { sessionId, configId: effort.id },
      }, actionContext)).toMatchObject({
        ok: true, result: { options: [{ value: 'low' }, { value: 'medium' }, { value: null }] },
      });
      const owner = SessionOwnerMetadataEnvelopeV1Schema.parse(readRow().ownerMetadata);
      if (owner.t !== 'plain') throw new Error('Expected plain Account metadata');
      const visible = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(readRow().metadata), ownerMetadata: owner.v });
      expect(visible.modelSelectionIntentV2).toMatchObject({ ref: teamRef });
      expect(visible.sessionModelsV1).toMatchObject({ currentModelId: oldModelId });
      expect(visible.acpConfigOptionOverridesV1).toMatchObject({ overrides: { [effort.id]: { value: 'low' } } });
      for (const configId of [effort.id, nativeEffort.id]) {
        await expect(executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { ...request, configId, valueId: 'high' }, actionContext))
          .resolves.toMatchObject({ ok: false, errorCode: 'reasoning_effort_not_allowed',
            error: 'This Team does not allow the selected reasoning effort for this model.' });
      }
      const aliasWrite = await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
        { ...request, configId: 'thought_level', valueId: 'medium' }, actionContext);
      expect(aliasWrite).toMatchObject({ ok: true, result: { ...request, configId: 'thought_level', valueId: 'medium' } });
      const stored = SessionOwnerMetadataEnvelopeV1Schema.parse(readRow().ownerMetadata);
      if (stored.t !== 'plain') throw new Error('Expected plain Account metadata');
      expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(readRow().metadata), ownerMetadata: stored.v })
        .acpConfigOptionOverridesV1).toMatchObject({ overrides: { [effort.id]: { value: 'medium' } } });
      await expect(executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
        { ...request, configId: nativeEffort.id, valueId: null }, actionContext)).resolves.toMatchObject({ ok: true });
      const cleared = SessionOwnerMetadataEnvelopeV1Schema.parse(readRow().ownerMetadata);
      if (cleared.t !== 'plain') throw new Error('Expected plain Account metadata');
      expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(readRow().metadata), ownerMetadata: cleared.v })
        .acpConfigOptionOverridesV1).toMatchObject({ overrides: { [effort.id]: { value: null } } });
    } else {
      const request = { sessionId, configId: nativeEffort.id, valueId: 'high' };
      expect(await read({ sessionId }, context)).toMatchObject({
        options: [{ id: nativeEffort.id, values: nativeEffort.options.map(choice => ({ id: choice.value })) }],
      });
      expect(await write(request, context)).toEqual({ ...request, metadataVersion: readRow().metadataVersion });
    }
    const reads = vi.mocked(axios.get).mock.calls
      .filter(([url]) => String(url).includes(`/v2/sessions/${sessionId}`))
      .map(([, config]) => AxiosHeaders.from(config?.headers).get('Authorization') === `Bearer ${credentials.token}`);
    const writes = vi.mocked(axios.patch).mock.calls
      .filter(([url]) => String(url).includes(`/v2/sessions/${sessionId}`))
      .map(([, , config]) => AxiosHeaders.from(config?.headers).get('Authorization') === `Bearer ${credentials.token}`);
    expect(writes.length).toBeGreaterThan(0);
    expect(reads.length).toBeGreaterThan(0);
    expect({ reads: reads.every(Boolean), writes: writes.every(Boolean) }).toEqual({ reads: true, writes: true });
  });

  it.each([
    ['muse', 'meta/muse-spark-1.3-contributor', 'meta/muse-spark-1.2-contributor', 'agent'],
    ['muse', 'meta/muse-spark-1.3-contributor', 'meta/muse-spark-1.2-contributor', 'cli'],
    ['opencode', 'vendor/previous', 'vendor/next', 'agent'],
    ['codex', 'standin/old', 'standin/new', 'cli'],
  ] as const)('admits the next %s model option (%s → %s) on %s', async (agentId, before, after, surface) => {
    const agentTargetKey = `agent:happier.agent.${agentId}/${agentId}`;
    const configId = 'reasoning_effort';
    const prior = {
      path: '/checkout', host: 'test', flavor: agentId, machineId,
      modelSelectionIntentV1: { v: 1, updatedAt: 12, selection: { agentTargetKey, providerConnectionId: null, modelId: after } },
      sessionModelsV1: { v: 1, agentId, updatedAt: 11, currentModelId: before, availableModels: [
        { id: before, name: 'Previous', modelOptions: [
          { id: configId, name: 'Thinking', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
        ] },
        { id: after, name: 'Next', modelOptions: [
          { id: configId, name: 'Thinking', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
        ] },
      ] },
    } satisfies Parameters<typeof installConfigSession>[0];
    const gatewayRef = { source: 'connected_account' as const, agentTargetKey, modelId: after,
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' },
      endpointTemplateId: 'api' };
    const acceptedValue = agentId === 'codex' ? 'medium' : 'high';
    const selection = { agentTargetKey, providerConnectionId: null, modelId: after };
    const readRow = installConfigSession(agentId === 'codex' ? applyActiveModelFacts({
      ...prior,
      modelSelectionIntentV1: undefined,
      modelSelectionIntentV2: { v: 2, updatedAt: 12, ref: gatewayRef },
      connectedServices: { v: 2, bindingsByServiceId: {
        'acme.gateway/accounts': { source: 'connected', selection: 'profile', profileId: 'other-account' },
      } },
    }, {
      selection,
      sessionBindingMetadata: null,
      providerBinding: { model: { id: after, name: 'Restarted model', modelOptions: [
        { id: configId, name: 'Thinking', type: 'select', currentValue: 'low',
          options: [{ value: 'medium', name: 'Medium' }] },
      ] } },
    }, agentId, createSessionActiveModelSelection({ selection, source: 'runtime_readback',
      runner: { pid: 123, processStartTimeMs: 2000 }, teamCredentialModel: null, connectedAccountSelection: gatewayRef })) : prior);
    const handlers = new Map<string, RpcHandler>();
    registerMachineSessionConfigOptionRpcHandlers({
      withEnvironment: async (_sessionId, context, operation) => operation({ credentials, machineId, signal: context?.signal }),
      rpcHandlerManager: { registerHandler: (method, handler) => handlers.set(`${machineId}:${method}`, handler as RpcHandler) },
    });
    daemonAnswer = (method, raw, context) => runWithServerHttpBaseUrl('https://session-parity.test',
      () => Promise.resolve(handlers.get(method)!(raw, context)));
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: 'https://session-parity.test',
      pluginActionExecutionOwner: 'current_process', serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features, provenance: 'authenticated' }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
    const context = { surface, authority: 'account_automation' as const, defaultSessionId: sessionId };
    const config = { sessionId, configId, valueId: acceptedValue };
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, config, context))
      .toMatchObject({ ok: true, result: config });
    const owner = SessionOwnerMetadataEnvelopeV1Schema.parse(readRow().ownerMetadata);
    if (owner.t !== 'plain') throw new Error('Expected plain Account metadata');
    const visible = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(readRow().metadata), ownerMetadata: owner.v });
    expect(visible.acpConfigOptionOverridesV1).toMatchObject({ overrides: { [configId]: { value: acceptedValue } } });
    const acceptedVersion = readRow().metadataVersion;
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { ...config, valueId: 'low' }, context))
      .toMatchObject({ ok: false, errorCode: 'session_config_option_choice_not_offered' });
    expect(readRow().metadataVersion).toBe(acceptedVersion);
  });

  it.each(['agent', 'cli'] as const)('reads retained Session models without a Machine on %s', async surface => {
    const model = { id: 'vendor/retained', name: 'Retained model', searchRank: 42 };
    installConfigSession({
      path: '/checkout', host: 'test', flavor: 'opencode',
      sessionModelsV1: { v: 1, agentId: 'happier.agent.opencode/opencode', updatedAt: 11,
        currentModelId: model.id, availableModels: [model] },
    });
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: 'https://session-parity.test',
      pluginActionExecutionOwner: 'current_process', serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features, provenance: 'authenticated' }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
    expect(await executor.execute('agents.models.list', { agentId: 'opencode' }, { surface, defaultSessionId: sessionId }))
      .toMatchObject({ ok: true, result: { source: 'session_metadata', items: expect.arrayContaining([
        { id: model.id, label: model.name, searchRank: model.searchRank },
      ]) } });
  });

  it.each(['agent', 'mcp', 'cli'] as const)('writes connected-account routing without an app on %s', async surface => {
    const readRow = installConfigSession();
    // The Socket transport is mocked. The receiving handlers, choice admission
    // and metadata tuple writer are real and there is no reverse-dispatch client.
    const daemonHandlers = new Map<string, RpcHandler>();
    registerMachineSessionConfigOptionRpcHandlers({
      withEnvironment: async (_sessionId, context, operation) => operation({ credentials, machineId, signal: context?.signal }),
      rpcHandlerManager: { registerHandler: (method, handler) => daemonHandlers.set(`${machineId}:${method}`, handler as RpcHandler) },
    });
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_session_parity' } } });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: 'https://session-parity.test',
      pluginActionExecutionOwner: 'current_process', serverIdentityId: 'srv_session_parity',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features, provenance: 'authenticated' }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: storage.getState().settings }) });
    const authContext = { surface, authority: 'account_automation' as const, defaultSessionId: sessionId };
    const context = { ...authContext, surface: surface === 'cli' ? 'agent' as const : surface };
    const config = { sessionId, configId: 'effort', valueId: 'high' };
    const service = 'happier.agent.codex/openai-codex';
    const routing = { agentId: 'external-agent', selectedServiceId: service,
      bindings: { v: 2 as const, bindingsByServiceId: { [service]: { source: 'native' as const } } } };
    const auth = { sessionId, machineId, serverId, routing };
    const applied: unknown[] = [];
    const switchIssued = Promise.withResolvers<void>();
    const switchCompleted = Promise.withResolvers<void>();
    daemonAnswer = (method, raw, received) => {
      const configHandler = daemonHandlers.get(method);
      if (configHandler) {
        return runWithServerHttpBaseUrl('https://session-parity.test', () => Promise.resolve(configHandler(raw, received)));
      }
      if (method === `${machineId}:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS}`) {
        expect(raw).toEqual({ sessionId, ...(surface === 'cli' ? {} : { conversationLabels: true }) });
        return { ok: true, options: [{ label: 'Native sign-in', routing }] };
      }
      expect(method).toBe(`${machineId}:${RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH}`);
      const input = SessionConnectedServiceAuthSwitchRpcParamsSchema.parse(raw);
      applied.push(input);
      switchIssued.resolve();
      return switchCompleted.promise.then(() => ({ ok: true, action: 'metadata_updated',
        materializedTargetByServiceId: { internal: '/private/runtime' },
        verificationByServiceId: { internal: { accountId: 'another-account' } } }));
    };
    const readOptions = (fieldPath: 'configId' | 'valueId', optionsSourceId: string, draftInput: Record<string, string>) =>
      executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, {
        actionId: SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, fieldPath, optionsSourceId, sessionId, draftInput,
      }, context);
    expect(await readOptions('configId', SESSION_CONFIG_OPTION_IDS_SOURCE_ID, {})).toMatchObject({
      ok: true, result: { options: [{ value: 'enabled', label: 'Enabled' }, { value: 'effort', label: 'Thinking' }] },
    });
    expect(await readOptions('valueId', SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, { configId: 'effort' })).toMatchObject({
      ok: true, result: { options: [{ value: 'medium' }, { value: 'high' }, { value: null }] },
    });
    expect(await readOptions('valueId', SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, { configId: 'enabled' })).toMatchObject({
      ok: true, result: { options: [{ value: 'false' }, { value: 'true' }, { value: null }] },
    });
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, config, context))
      .toEqual(expect.objectContaining({ ok: true, result: { ...config, metadataVersion: readRow().metadataVersion } }));
    const owner = SessionOwnerMetadataEnvelopeV1Schema.parse(readRow().ownerMetadata);
    if (owner.t !== 'plain') throw new Error('Expected plain Account metadata');
    const visible = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(readRow().metadata), ownerMetadata: owner.v });
    expect(visible.acpConfigOptionOverridesV1).toMatchObject({ overrides: { effort: { value: 'high' } } });
    vi.useFakeTimers();
    try {
      const switching = executor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, auth, authContext);
      await switchIssued.promise;
      // The live Session can reach its next turn boundary after the generic Machine RPC deadline.
      await vi.advanceTimersByTimeAsync(30_000);
      switchCompleted.resolve();
      await expect(switching).resolves.toMatchObject({ ok: true, result: { ok: true, action: 'metadata_updated' } });
    } finally {
      switchCompleted.resolve();
      vi.useRealTimers();
    }
    expect(applied).toEqual([expect.objectContaining({ sessionId, agentId: routing.agentId, bindings: routing.bindings })]);
    const acceptedVersion = readRow().metadataVersion;
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { ...config, valueId: 'unadvertised' }, context))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(readRow().metadataVersion).toBe(acceptedVersion);
    expect(await executor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, auth, authContext))
      .toEqual(expect.objectContaining({ ok: true, result: { ok: true, action: 'metadata_updated' } }));
    const options = await executor.execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, {
      actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
      fieldPath: 'routing',
      optionsSourceId: SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID,
      sessionId,
      draftInput: { machineId },
    }, authContext);
    expect(options).toMatchObject({ ok: true, result: { options: [{ label: 'Native sign-in', value: routing }] } });
    expect(await executor.execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { ...config, valueId: null }, context))
      .toEqual(expect.objectContaining({ ok: true, result: {
        sessionId, configId: config.configId, valueId: null, metadataVersion: readRow().metadataVersion,
      } }));
    if (!options.ok) throw new Error('Expected eligible routing choices');
    const published = options.result as { options: Array<{ value: unknown }> };
    expect(await executor.execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, { ...auth, routing: published.options[0].value }, authContext))
      .toEqual(expect.objectContaining({ ok: true, result: { ok: true, action: 'metadata_updated' } }));
    expect(applied).toHaveLength(3);
  });
});
