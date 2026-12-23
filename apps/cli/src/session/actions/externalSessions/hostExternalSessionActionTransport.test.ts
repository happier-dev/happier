import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AccountEncryptionCurrentnessResponseSchema, EXTERNAL_AGENT_OBSERVATION_MAX_WATCH_FILES_V1, RPC_METHODS, V2SessionByIdResponseSchema,
  projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { resolveSocketRpcCallerAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { loadPersistedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { createHostExternalSessionActionAdapter, createHostExternalSessionActionTransport } from './hostExternalSessionActionTransport';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { socketRpcCodec } from '@happier-dev/sync-client/rpc/socketRpcCodec';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createExternalSessionFollowLeaseManager } from '@/api/session/external/leases/createExternalSessionFollowLeaseManager';
import { createExternalSessionObservationReconciler } from '@/api/session/external/leases/createExternalSessionObservationReconciler';
import { createExternalSessionObservationProjection } from '@/api/session/external/leases/createExternalSessionObservationProjection';
import type { ExternalSessionObservationLinkInput } from '@/api/session/external/leases/resolveExternalSessionObservationLinkInput';
import { startExternalSessionPassiveObservation } from '@/api/session/external/leases/startExternalSessionPassiveObservation';
import { executeExternalSessionFollowPolicySetAction } from './backgroundFollowAction';
import { executePluginExternalSessionAction } from './pluginExternalSessionActionExecutor';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { createCredentialAccountEncryptionCurrentness, registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readExternalSessionOperationSharedPresentation, assertExternalSessionOperationProgressCanBeSelected } from './operationProgressPublisher';
import { ExternalSessionOperationProgressV1Schema, EXTERNAL_SESSION_OPERATION_TIMELINES_V1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { readExternalSessionAttentionV1, resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linkedSessionMetadata';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import { logger } from '@/ui/logger';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
  import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async original =>
  createBundledPluginPublicationFsFixture(await original<typeof import('node:fs')>()));

const boundary = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), rpc: vi.fn(), activeServerDir: undefined as string | undefined }));
vi.mock('@/configuration', async original => {
  const actual = await original<typeof import('@/configuration')>();
  return { ...actual, configuration: new Proxy(actual.configuration, {
    get(target, key) {
      if (key === 'activeServerDir' && boundary.activeServerDir) return boundary.activeServerDir;
      return Reflect.get(target, key, target);
    },
  }) };
});
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const actual = await importOriginal<typeof import('@/api/client/credentialAxios')>();
  return { ...actual, default: { ...actual.default, get: boundary.get, patch: boundary.patch } };
});
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => credentials,
}));
// Only the outgoing Machine transport is replaced. Session access, encryption
// envelopes, linked identity, semantic admission and output projection stay real.
vi.mock('@/session/transport/rpc/machineRpc', async original => ({
  ...await original<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc: boundary.rpc,
}));

const credentials = { token: 'fixture-token', encryption: null } as const;
const machineId = 'follow-machine';
const sessionId = 'follow-session';
const remoteSessionId = '  native\nremote/AB+cd==  ';
function installSession(externalBinding: Record<string, unknown> = {
  agentId: 'codex', remoteSessionId, source: { kind: 'codexHome', home: '/tmp/follow-home' },
  qualifiedIdentity: { v: 1, agent: { pluginId: 'example.codex', localId: 'codex' },
    source: { kind: 'codexHome', contractVersion: 1 } },
}) {
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    agentState: null, metadata: { machineId, externalSessionV1: { v: 1, machineId, linkedAtMs: 1,
      ...externalBinding } } });
  const session = createCurrentSessionProjectionRecordFixture({ id: sessionId, encryptionMode: 'plain', share: null,
    metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  let response = V2SessionByIdResponseSchema.parse({ session });
  boundary.patch.mockImplementation(async (_url: string, raw: unknown) => {
    const patch = SessionMetadataTuplePatchV1Schema.parse(raw);
    if (patch.mode === 'shared_editor') throw new Error('Follow policy requires owner metadata');
    const target = patch.mode === 'owner_migration' ? patch.target : patch;
    response = V2SessionByIdResponseSchema.parse({ session: { ...response.session, metadataLayoutVersion: 1,
      metadata: target.sharedMetadata.ciphertext, ownerMetadata: target.ownerMetadata,
      agentState: target.agentState.ciphertext, metadataVersion: response.session.metadataVersion + 1,
      agentStateVersion: (response.session.agentStateVersion ?? 0) + 1 } });
    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: response.session.metadataVersion }, agentState: { version: response.session.agentStateVersion } }) };
  });
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
  boundary.get.mockImplementation(async (url: string) => {
    const path = new URL(url, 'https://fixture.invalid').pathname;
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: response };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
    throw new Error(`unexpected_http:${path}`);
  });
}
function transport() {
  return createHostExternalSessionActionTransport({ credentials, serverId: 'follow-home', serverHttpBaseUrl: 'https://follow.test',
    resolveSessionMachineId: async id => {
      const loaded = await loadPersistedLinkedExternalSession({ credentials, sessionId: id });
      return loaded.ok ? loaded.session.machineId : null;
    } });
}
beforeEach(() => {
  boundary.get.mockReset(); boundary.patch.mockReset(); boundary.rpc.mockReset(); installSession();
  boundary.rpc.mockResolvedValue({ ok: true, enabled: true, leaseActive: true, updatedAtMs: 42 });
});
describe('host External Session operation intent over Machine RPC', () => {
  it('preserves the caller authority for Resume across the terminal relay', async () => {
    const actionId = 'sessions.external.operation.resume';
    const input = { sessionId, operationId: 'operation-1', revision: 1 };
    const failure = { ok: false, error: { code: 'not_allowed', message: 'Fixture launch refused' } };
    const receivedAuthorities: string[] = [];
    boundary.rpc.mockImplementation(async ({ authorityCeiling }: { authorityCeiling?: unknown }) => {
      receivedAuthorities.push(resolveSocketRpcCallerAuthority({ credentialKind: 'terminal', authorityCeiling }));
      return failure;
    });
    const execute = transport();
    await expect(execute({ actionId, input, context: { surface: 'cli', authority: 'account_automation' } }))
      .resolves.toEqual({ ok: true, result: failure });
    await expect(execute({ actionId, input, context: { surface: 'cli', authority: 'present_user' } }))
      .resolves.toEqual({ ok: true, result: failure });
    await expect(execute({ actionId, input, context: { surface: 'cli' } }))
      .resolves.toEqual({ ok: true, result: failure });
    expect(receivedAuthorities).toEqual(['account_automation', 'present_user', 'account_automation']);
  });
});

describe('host External Session follow semantic continuation', () => {
  it('borrows the connected Account witness for read-only operation presentation and admission', async () => {
    const held = createCredentialAccountEncryptionCurrentness({ accountId: 'follow-account',
      serverBaseUrl: 'https://follow.test', readToken: () => credentials.token });
    held.connected({ refresh: false });
    const unregister = registerConnectedAccountEncryptionCurrentness({ accountId: 'follow-account',
      token: credentials.token, serverBaseUrl: 'https://follow.test' }, held);
    try {
      await held.readWitness();
      boundary.get.mockClear();
      await runWithServerHttpBaseUrl('https://follow.test', async () => {
        expect(await readExternalSessionOperationSharedPresentation(sessionId, { credentials })).toEqual({ kind: 'absent' });
        expect(await assertExternalSessionOperationProgressCanBeSelected({ sessionId, credentials,
          progress: ExternalSessionOperationProgressV1Schema.parse({ v: 1, operationId: 'operation', revision: 1,
            request: { plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null },
            status: 'running', phase: 'publishing', timeline: EXTERNAL_SESSION_OPERATION_TIMELINES_V1.materialize,
            updatedAtMs: 1, priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
            checkpoint: { sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0,
              requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false } },
            fence: { kind: 'none' } }),
        })).toBeUndefined();
      });
      expect(boundary.get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/encryption/currentness')).toHaveLength(0);
    } finally { unregister(); held.dispose(); }
  });
  it('projects loose Machine output through the existing public follow result owner', async () => {
    boundary.rpc.mockResolvedValue({ ok: true, enabled: true, leaseActive: true, updatedAtMs: 42,
      privateNativeObservation: { path: '/private/native' } });
    expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: true },
      context: { surface: 'cli' } })).toEqual({ ok: true, result: { ok: true, enabled: true, leaseActive: true, updatedAtMs: 42 } });
  });
  it('reads takeover readiness by linked Session id without disclosing private Machine status', async () => {
    boundary.rpc.mockResolvedValue({ ok: true, machineOnline: true, runnerActive: false, activity: 'idle',
      canTakeOverDirect: false, canTakeOverPersist: true, canForceStop: false, trustedPid: 42 });
    expect(await transport()({ actionId: 'sessions.external.status.get', input: { sessionId },
      context: { surface: 'agent' } })).toEqual({ ok: true, result: { ok: true, machineOnline: true,
        runnerActive: false, activity: 'idle', canTakeOverDirect: false, canTakeOverPersist: true, canForceStop: false } });
    expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId,
      method: RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET,
      request: { sessionId, machineId, agentId: 'codex', remoteSessionId,
        source: { kind: 'codexHome', home: '/tmp/follow-home' } } }));
  });
  it.each([
    { actionId: 'sessions.external.follow', input: { sessionId, ttlMs: 45_000 },
      output: { ok: true, leaseId: 'viewer-lease', expiresAtMs: 120_000, renewed: false },
      method: RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH, request: { sessionId, machineId, ttlMs: 45_000,
        agentId: 'codex', remoteSessionId, source: { kind: 'codexHome', home: '/tmp/follow-home' } } },
    { actionId: 'sessions.external.unfollow', input: { sessionId, leaseId: 'viewer-lease' },
      output: { ok: true, detached: true }, method: RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH,
      request: { sessionId, machineId, leaseId: 'viewer-lease' } },
  ] as const)('executes $actionId on the linked Machine', async ({ actionId, input, output, method, request }) => {
    boundary.rpc.mockResolvedValue(output);
    const context = { surface: 'api', externalActionTarget: { kind: 'machine', machineId } } as const;
    await expect(transport()({ actionId, input, context })).resolves.toEqual({ ok: true, result: output });
    expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId, method, request }));
  });
  it('refuses to open a Viewer lease on a different receiving Machine', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: {
      ok: true, leaseId: 'wrong-machine-lease', expiresAtMs: 120_000, renewed: false,
    } }));
    const invocation = { credentials, execute, receivingMachineId: 'another-machine' };
    await expect(createHostExternalSessionActionAdapter(invocation)({
      actionId: 'sessions.external.follow', input: { sessionId }, context: { surface: 'api' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request', error: 'machine_mismatch' });
    expect(execute).not.toHaveBeenCalled();
  });
  it('captures the current linked takeover source and preserves the semantic failure without inventing caller provenance', async () => {
    const request = { v: 1, idempotencyKey: 'takeover-1', sessionId, plan: 'takeover',
      targetStorageMode: 'persisted', targetDirectory: '/workspace', targetRuntimeMode: 'terminal' };
    const failure = { ok: false, error: { code: 'source_unavailable', message: 'Source is unavailable' } };
    boundary.rpc.mockResolvedValueOnce(failure);
    expect(await transport()({ actionId: 'sessions.external.takeover.start', input: { request },
      context: { surface: 'mcp' } })).toEqual({ ok: true, result: failure });
    expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId,
      method: RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START,
      request: { request: { ...request, source: { machineId, remoteSessionId, linkGeneration: '1',
        qualifiedIdentity: { v: 1, agent: { pluginId: 'example.codex', localId: 'codex' },
          source: { kind: 'codexHome', contractVersion: 1 } } } } } }));
  });
  it('applies semantic daemon recovery through the real metadata tuple writer and retains raw exact-link refusals', async () => {
    const followLeaseManager = createExternalSessionFollowLeaseManager();
    const reconciler = createExternalSessionObservationReconciler({ acquireObserver: async () => {
      throw new Error('Disabling follow must not acquire an Agent observer');
    } });
    const observationProjection = createExternalSessionObservationProjection({ reconciler,
      publishField: async () => { throw new Error('Disabling an unobserved link must not publish an observation'); } });
    const passiveObservation = startExternalSessionPassiveObservation({ machineId, projection: observationProjection,
      followLeaseManager, startPaused: true, isRestoreEnabled: () => false });
    await passiveObservation.resume();
    const context = { followLeaseManager, observationProjection,
      reconcilePassiveFollowSession: passiveObservation.reconcileSession };
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    registerActionSpecRpcHandlers({
      rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
      actionIds: ['sessions.external.backgroundFollow.set'],
      actionExecutor: { execute: async (_actionId, input) => ({
        ok: true, result: await executeExternalSessionFollowPolicySetAction(input, context),
      }) },
    });
    boundary.rpc.mockImplementation(async (request: Readonly<{ method: string; request: unknown }>) => {
      const handler = handlers.get(request.method);
      if (!handler) throw new Error('missing_follow_rpc_registration');
      return await handler(request.request);
    });
    try {
      expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: false },
        context: { surface: 'cli' } })).toMatchObject({ ok: true, result: { ok: true, enabled: false, leaseActive: false } });
      expect(boundary.get.mock.calls.filter(([url]) => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`)).toHaveLength(2);
      const visible = await loadPersistedLinkedExternalSession({ credentials, sessionId });
      expect(visible).toMatchObject({ ok: true, session: { metadata: { externalSessionV1: {
        remoteSessionId, followPolicyV1: { policy: 'attached_only' } } } } });
      expect(boundary.patch).toHaveBeenCalledTimes(1);
      expect(await handlers.get(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET)?.({
        sessionId, enabled: false, machineId, agentId: 'codex', remoteSessionId: 'stale-remote',
        source: { kind: 'codexHome', home: '/tmp/follow-home' },
      })).toEqual({ ok: false, errorCode: 'invalid_request', error: 'linked_session_identity_mismatch' });
      expect(boundary.patch).toHaveBeenCalledTimes(1);
    } finally { await passiveObservation.dispose(); await observationProjection.dispose(); await reconciler.dispose(); await followLeaseManager.dispose(); }
  });
  it.each(['host', 'plugin'] as const)('routes semantic intent to the Machine that owns link admission for %s', async caller => {
    const result = caller === 'host'
      ? await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: true }, context: { surface: 'cli' } })
      : await executePluginExternalSessionAction({ actionId: 'sessions.external.backgroundFollow.set',
          input: { sessionId, enabled: true }, credentials, pluginId: 'acme.follow' });
    expect(result).toEqual({ ok: true, result: { ok: true, enabled: true, leaseActive: true, updatedAtMs: 42 } });
    expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId,
      method: RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET,
      request: { sessionId, enabled: true } }));
  });
  it.each(['copilot', 'fx'] as const)('pushes a linked %s native change after Follow is enabled by a plugin', async (agentId) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-plugin-follow-'));
    const nativeSessionId = 'plugin-follow-native';
    const pluginId = `happier.agent.${agentId}`;
    vi.stubEnv('HOME', root);
    vi.stubEnv('USERPROFILE', root);
    boundary.activeServerDir = root;
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
    try {
      let source: { kind: string; storageRoot?: string; homeDir?: string };
      let changeNativeHistory: () => Promise<void>;
      if (agentId === 'fx') {
        const storageRoot = join(root, '.fx', 'sessions');
        const directory = join(storageRoot, nativeSessionId);
        const resultDirectory = join(directory, 'tool-results');
        const result = join(resultDirectory, 'result-read_file-1111111111111111-2222222222222222.txt');
        await mkdir(resultDirectory, { recursive: true });
        const capturedLog = new URL('../../../../../../packages/plugins/fx/src/agent/externalSessions/__fixtures__/fx-v0.0.14-events.jsonl', import.meta.url);
        await writeFile(join(directory, 'events.jsonl'), await readFile(capturedLog));
        await writeFile(join(directory, 'session.json'), JSON.stringify({ schema_version: 4,
          id: nativeSessionId, origin_workspace_root: root, workspace_root: root, created_at_ms: 1792490400000, updated_at_ms: 1792490400010,
          conversation_language: 'en', provider: 'openai', model: 'fixture-model', effort: 'medium',
          fast_mode: false, title: 'Linked FX before sidecar change', subagent_child: false }));
        await writeFile(result, 'initial result');
        await Promise.all(Array.from({ length: EXTERNAL_AGENT_OBSERVATION_MAX_WATCH_FILES_V1 }, (_, index) =>
          writeFile(join(resultDirectory, `retained-result-${index}.txt`), 'previous tool result')));
        source = { kind: 'fxHome', storageRoot };
        changeNativeHistory = () => writeFile(result, 'replacement body written only to the sidecar');
      } else {
        const homeDir = join(root, '.copilot');
        const file = join(homeDir, 'session-state', nativeSessionId, 'events.jsonl');
        const timestamp = new Date().toISOString();
        const line = (value: object) => JSON.stringify({ timestamp, ...value }) + '\n';
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, line({ type: 'session.start', id: 'start',
          data: { version: 1, sessionId: nativeSessionId, context: { cwd: root } } })
          + line({ type: 'user.message', id: 'prompt', data: { content: 'Initial question' } }));
        source = { kind: 'copilotHome', homeDir };
        changeNativeHistory = () => appendFile(file, line({ type: 'assistant.message', id: 'answer', data: { content: 'Native append' } }));
      }
      runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        happyHomeDir: join(root, 'happier'), runtimeOptions: {
          pluginIds: [pluginId],
          contributes: createResolvedContributionRegistry(resolveBuiltInContributions()),
        },
      });
      installSession({ agentId, remoteSessionId: nativeSessionId, source,
        qualifiedIdentity: { v: 1, agent: { pluginId, localId: agentId },
          source: { kind: source.kind, contractVersion: 1 } } });
      const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain' });
      registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc, machineId,
        statusDemand: { machineId, channel: {
          onExternalSessionStatusDemand: () => () => {},
          onConnectionStateChange: () => () => {},
        } },
        startPassiveObservation: options => startExternalSessionPassiveObservation({ ...options, isRestoreEnabled: () => false }),
      });
      await registration.connectivityResource?.resume();
      boundary.rpc.mockImplementation(async ({ method, request }) => rpc.handleRequest({
        method: `${machineId}:${method}`, params: request, timeoutMs: null,
      }));
      const follow = (enabled: boolean) => executePluginExternalSessionAction({
        actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled }, credentials, pluginId: 'acme.follow',
      });
      const debug = vi.spyOn(logger, 'debug');
      try {
        const enabled = await follow(true);
        expect(enabled, JSON.stringify({ enabled, failures: debug.mock.calls.filter(([event]) => event === '[externalSessions][internal_error]') }))
          .toMatchObject({ ok: true, result: { ok: true, enabled: true, leaseActive: true } });
      } finally {
        debug.mockRestore();
      }
      const readFollowWitness = async () => {
        const result = await loadPersistedLinkedExternalSession({ credentials, sessionId });
        if (!result.ok) throw new Error('Expected the persisted native link');
        if (agentId === 'fx') {
          const link = resolveLinkedExternalSessionMetadataV1(result.session.metadata, 'stored');
          if (!link.ok) throw new Error('Expected the persisted FX Follow status');
          return link.linkedSession.followStatusV1?.reason;
        }
        return readExternalSessionAttentionV1(result.session.metadata.externalSessionAttentionV1)?.observedProgressToken;
      };
      const baseline = await readFollowWitness();
      await changeNativeHistory();
      await vi.waitFor(async () => {
        const witness = await readFollowWitness();
        expect(witness).toEqual(agentId === 'fx' ? 'follow_refresh_resynced' : expect.any(String));
        expect(witness).not.toEqual(baseline);
      });
      expect(await follow(false)).toMatchObject({ ok: true, result: { ok: true, enabled: false, leaseActive: false } });
    } finally {
      await registration?.dispose();
      await runtime?.dispose();
      vi.unstubAllEnvs();
      boundary.activeServerDir = undefined;
      await rm(root, { force: true, recursive: true });
    }
  });
  it('reconciles an admitted active Follow without reloading its link or reacquiring its existing follower', async () => {
    const persisted = await loadPersistedLinkedExternalSession({ credentials, sessionId });
    if (!persisted.ok) throw new Error('Expected the real persisted link');
    const linked = { ...persisted.session, sessionPath: null };
    const resource = { linkGeneration: linked.linkGeneration, occurrenceId: 'follow-occurrence' };
    const observation = {
      resource: { pluginId: 'example.codex', agentLocalId: 'codex', occurrenceId: resource.occurrenceId, resourceKey: 'native-home' },
      link: { sessionId, linkGeneration: linked.linkGeneration, linkKey: remoteSessionId,
        linkedSource: { source: linked.source, remoteSessionId, linkData: {} }, changeObservation: 'observe_resource' },
      target: { qualifiedLinkIdentity: { v: 1, agent: { pluginId: 'example.codex', localId: 'codex' },
        source: { kind: 'codexHome', contractVersion: 1 } }, linkGeneration: linked.linkGeneration },
    } satisfies ExternalSessionObservationLinkInput;
    const followLeaseManager = createExternalSessionFollowLeaseManager();
    let acquisitions = 0;
    await followLeaseManager.setBackgroundFollowEnabled({ sessionId, enabled: true, resource,
      acquireFollowLease: async () => { acquisitions++; return { release: async () => {} }; } });
    // The external observer subscription is the I/O boundary; the lifecycle,
    // projection, reconciler and follow-lease owner below remain real.
    const reconciler = createExternalSessionObservationReconciler({ acquireObserver: async () => ({ dispose: async () => {} }) });
    const projection = createExternalSessionObservationProjection({ reconciler, publishField: async () => {} });
    const passive = startExternalSessionPassiveObservation({ machineId, projection, followLeaseManager,
      startPaused: true, isRestoreEnabled: () => false });
    try {
      await passive.resume();
      boundary.get.mockClear();
      expect(await passive.reconcileSession(sessionId, { state: 'active', linked, credentials, observation,
        surface: { resource, providerOps: {
          pageTranscript: async () => { throw new Error('An existing follower must not reread its transcript'); },
          readAfterTranscript: async () => ({ outcome: 'already_current' }),
        } } })).toEqual({ status: 'settled' });
      expect(boundary.get).not.toHaveBeenCalled();
      expect(acquisitions).toBe(1);
      expect(followLeaseManager.hasBackgroundFollowLease(sessionId)).toBe(true);
    } finally { await passive.dispose(); await projection.dispose(); await reconciler.dispose(); await followLeaseManager.dispose(); }
  });
  it('retains the exact-route fence before any effect', async () => {
    expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: true },
      context: { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'other-machine' } } }))
      .toMatchObject({ ok: false, errorCode: 'target_not_local' });
    expect(boundary.rpc).not.toHaveBeenCalled();
  });
  it('typed-refuses predecessor enable without invoking the retired legacy data plane', async () => {
    boundary.rpc.mockRejectedValue(new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND));
    expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: true },
      context: { surface: 'cli' } })).toEqual({ ok: true, result: {
        ok: false, errorCode: 'agent_unavailable', error: 'background_follow_not_supported' } });
    expect(boundary.rpc).toHaveBeenCalledTimes(1);
  });
  it('preserves predecessor disable and typed transport failure without replay', async () => {
    installSession({ agentId: 'happier.agent.codex/codex', remoteSessionId, source: { kind: 'codexHome', home: '/tmp/follow-home' },
      qualifiedIdentity: { v: 1, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
        source: { kind: 'codexHome', contractVersion: 1 } } });
    boundary.rpc.mockRejectedValueOnce(new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND))
      .mockResolvedValueOnce({ ok: true, enabled: false, leaseActive: false, updatedAtMs: 84 });
    expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: false },
      context: { surface: 'cli' } })).toEqual({ ok: true, result: { ok: true, enabled: false, leaseActive: false, updatedAtMs: 84 } });
    expect(boundary.rpc).toHaveBeenLastCalledWith(expect.objectContaining({
      method: RPC_METHODS.DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET_LEGACY,
      machineId,
      request: { sessionId, enabled: false, machineId, providerId: 'codex', remoteSessionId,
        source: { kind: 'codexHome', home: '/tmp/follow-home' } } }));
    boundary.rpc.mockClear();
    boundary.rpc.mockRejectedValue(new RpcError('Method unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE));
    expect(await transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: false },
      context: { surface: 'cli' } })).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
    expect(boundary.rpc).toHaveBeenCalledTimes(1);
  });
  it('carries an exact Machine refusal through the headless Follow result', async () => {
    const failure = {
      ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'RpcError', errorCode: 'machine_unavailable', httpStatus: null },
      details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
    };
    boundary.rpc.mockImplementationOnce(async () => await socketRpcCodec.decodeResult({ mode: 'plain' }, failure, 'fixture'));
    await expect(transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: false },
      context: { surface: 'cli' } })).resolves.toEqual(failure);
    expect(boundary.rpc).toHaveBeenCalledOnce();
  });
  it('does not continue to a predecessor after an application method refusal', async () => {
    const failure = { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Operation handler refused',
      effectAttempted: true } as const;
    boundary.rpc.mockRejectedValueOnce(Object.assign(new RpcError(failure.error, failure.errorCode), failure));
    await expect(transport()({ actionId: 'sessions.external.backgroundFollow.set', input: { sessionId, enabled: false },
      context: { surface: 'cli' } })).resolves.toEqual(failure);
    expect(boundary.rpc).toHaveBeenCalledOnce();
  });
});
