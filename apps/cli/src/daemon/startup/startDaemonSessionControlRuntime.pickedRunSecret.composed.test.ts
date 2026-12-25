import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRunnerExecutionRunSnapshotResolver } from '@/agent/runtime/session/process/runnerExecutionRunSnapshot';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { deriveConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import * as daemonControlHttp from '@/daemon/controlHttp';
import * as controlServer from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(() => pluginReloadController.shutdown());

const KEY = 'PICKED_PROVIDER_KEY';
const providerRequirements = { acceptsProtocols: ['openai-responses'], required: { streaming: true },
  credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
  authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [KEY] },
  materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true };

it.each([
  { scenario: 'opens the Agent of a Session’s Run with the Saved Secret the person picked for it', readable: true, preset: false },
  { scenario: 'opens the Agent of a Session’s Run with the Saved Secret its Preset names', readable: true, preset: true },
  // The Session has its own value of the same name; it must never stand in for the picked one.
  { scenario: 'does not start with the Session’s value when the picked Saved Secret is gone', readable: false, preset: false },
  { scenario: 'does not start with the Session’s value when the Saved Secret of its Preset is gone', readable: false, preset: true },
])('$scenario', async ({ readable, preset }) => {
  vi.stubEnv(KEY, 'session-owner-value');
  vi.stubEnv(HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify([KEY]));
  let installed: Parameters<typeof controlServer.startDaemonControlServer>[0] | null = null;
  // The listener is a process boundary; the daemon behind it stays real.
  vi.spyOn(controlServer, 'startDaemonControlServer').mockImplementation(async input => { installed = input; return { port: 43129, stop: async () => {} }; });
  const realFetch = globalThis.fetch;
  const h = await createInstalledProjectAgentDaemonFixture(() => installed, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch',
      hostAccess: { required: [{ id: 'native-process', capability: 'process', reason: 'Open the native Agent',
        scope: { envKeys: [KEY], executables: [{ kind: 'systemTool', id: 'agent-cli' }] } }], optional: [] },
      contributes: { systemTools: [{ id: 'agent-cli', title: 'Agent', executableNames: ['sh'] }],
        agents: [{ id: 'agent', title: 'Picked key Agent', runtime: { kind: 'custom' }, primary: 'sessions', providerRequirements,
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } } }] } } as never),
    files: {
      // Like a real Agent: its own process gets the launch environment, and it can't open without its key.
      'runtime.mjs': `export function createRuntime() { return { sessions: { async open(opened, context) {
        const tool = await context.services.exec.systemTools.resolve({ toolId: 'agent-cli', purpose: 'Open the Agent', preferredPath: '/bin/sh' });
        const result = await context.services.exec.run({ executable: tool.executable, cwd: { root: 'workspace', relativePath: '' },
          args: ['-c', 'if [ "$${KEY}" = picked-value ]; then printf picked; else printf "other $${KEY}"; fi'], env: opened.launchEnvironment.values });
        const answer = new TextDecoder().decode(result.stdout);
        let listener; let sequence = 0;
        const emit = event => listener?.({ sessionId: opened.sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...event });
        return { watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: 'picked-run' });
          return { dispose() { listener = undefined; } }; },
          async send(request) { const { turnId } = request.delivery;
            emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            emit({ kind: 'turn-start', turnId, startedBy: 'host' });
            emit({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ summary: 'key ' + answer, deliverables: [] }) });
            emit({ kind: 'turn-complete', turnId }); return { status: 'admitted' }; },
          async cancel(request) { return { status: 'requested', turnId: request.turnId }; }, async dispose() {} };
      } } }; }`,
      'daemon.mjs': `import { createRuntime } from './runtime.mjs'; export function activate(api) {
        api.agents.register('agent', createRuntime, { sessionRunnerFactory: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
          providerBinding: { v: 1, adapterVersion: 1, prepare() { return { v: 1, materialization: 'spawnEnv' }; },
            async materialize() { throw new Error('No Provider was picked'); } } }); }`,
    },
  }, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'requester',
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_run-home', machineId: 'machine' }),
  });
  const control = controlServer.createDaemonControlApp(installed!);
  const { controlToken } = installed as unknown as { controlToken: string };
  vi.spyOn(daemonControlHttp, 'daemonPost').mockImplementation(async (path, body, options) => (await control.inject({ method: 'POST', url: path,
    payload: body ?? {}, headers: { 'x-happier-daemon-token': options?.authScope === 'connected-service-run-materialize'
      ? deriveConnectedServiceRunMaterializeToken(controlToken) : controlToken } })).json());
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', ((input, init) => new URL(String(input)).hostname === '127.0.0.1' ? realFetch(input, init) : homeFetch(input, init)) satisfies typeof fetch);
  const authority = await createSessionDaemonAuthorityFixture({ sessionId: h.sessionId, retainedAgent: h.retainedAgent,
    execute: async () => { throw new Error('No parent Action'); },
    dispatchService: async request => await h.dispatch(request.operation, request.context.executionRunSnapshotId) });
  const parent = createMutableApiSessionClientFixture({ sessionId: h.sessionId, metadata: createTestMetadata({ machineId: 'machine', path: h.cwd }) });
  const rpc = new RpcHandlerManager({ scopePrefix: h.sessionId, encryptionMode: 'plain', logger: () => {} });
  let host: ExecutionRunHostBridge | undefined;
  const rows: unknown[] = [];
  const registration = registerExecutionRunHandlers(rpc, {
    sessionId: h.sessionId, machineId: 'machine', serverId: 'session-home', runtimeAccountId: 'requester', readHomeServerIdentityId: () => 'srv_run-home',
    cwd: h.cwd, parentProvider: 'codex', sendAcp: async (...row) => { rows.push(row); },
    resolveExecutionRunProfileCatalog: createRunnerExecutionRunSnapshotResolver({ sessionId: h.sessionId, machineId: 'machine' }),
    readPromptCredentials: async () => h.f.bootstrap.credentials,
    resolveAccountSettings: () => ({}), resolveRunReportPolicy: async () => ({ preset: 'important' }),
    // Home's answer: the Saved Secret this person may use.
    resolveAccountSettingsSnapshot: async () => ({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready', savedSecretResources: !readable ? [] : [{ resourceId: 'picked', ownerAccountId: 'requester',
        displayName: 'Picked', kind: 'apiKey', encryptionMode: 'plain', revision: 7, materialStatus: 'ready',
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'picked', mode: 'plain',
          content: { v: 1, name: 'Picked', kind: 'apiKey', value: 'picked-value' } }) }] }),
    sessionInteractionHost: { session: parent, machineId: 'machine',
      permissionHandler: new ProviderEnforcedPermissionHandler(parent, { logPrefix: '[Picked key]' }),
      readAppliedChildSelection: () => ({ status: 'applied', backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
        modelId: null, connectedServices: null }), readCurrentTurnId: () => 'source-turn' },
    onManagerCreated: created => { host = created; },
  });
  try {
    const reply = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      intent: 'delegate', backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId }, instructions: 'Say whether you got your key.',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      ...(preset ? { presetSecretReferences: { [KEY]: 'happier:shared-secret:v1:picked' } }
        : { secretReferenceOverlay: { v: 1, bindings: { [KEY]: { ref: 'happier:shared-secret:v1:picked', revision: 7 } } } }),
    }, { verifiedPeerAuthority: 'present_user', localActionContext: { surface: 'rpc', authority: 'present_user',
      // Home's admission of the person who owns this Machine.
      machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'machine',
        installationId: h.f.installation.installationId, role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } });
    if (!readable) {
      expect(reply).toMatchObject({ errorCode: 'provider_secret_missing' });
      expect(host!.listPublic()).toEqual([]);
      expect(rows).toEqual([]);
      return;
    }
    const started = ExecutionRunStartResponseSchema.safeParse(reply);
    if (!started.success) throw new Error(`The Run was refused: ${JSON.stringify(reply)}`);
    await host!.waitForTerminal(started.data.runId);
    const run = host!.getPublic(started.data.runId);
    expect({ status: run?.status, error: run?.error }).toEqual({ status: 'succeeded', error: undefined });
    expect(JSON.stringify(rows)).toContain('key picked');
  } finally {
    registration.dispose(); await host?.dispose(); await parent.close(); await authority.close(); await control.close();
  }
}, 120_000);
