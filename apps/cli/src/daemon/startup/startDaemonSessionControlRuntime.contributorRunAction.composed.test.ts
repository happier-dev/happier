import axios from 'axios';
import { z } from 'zod/mini';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as controlServer from '@/daemon/controlServer';
import * as daemonControlHttp from '@/daemon/controlHttp';
import { deriveConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createRunnerExecutionRunSnapshotResolver } from '@/agent/runtime/session/process/runnerExecutionRunSnapshot';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import * as sessionRpcTransport from '@/session/transport/rpc/sessionRpc';
import { configuration } from '@/configuration';
import { writeDaemonState } from '@/persistence';
import { publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(() => pluginReloadController.shutdown());

/** The request a Session host accepted before it could name a Run's requester. It is strict, so an added field refuses the whole request. */
const PreviousBrokerAuthorityRequestSchema = z.strictObject({
  v: z.literal(1), executionRunId: z.string(), expectedOccurrenceId: z.nullable(z.string()),
});

/** One live attached Run whose Actions cross the runner's client, the daemon's HTTP route, its admission and the Run host. */
async function openLiveRun(input: Readonly<{ requestedBy?: string; ordinary?: true; previousSessionHost?: true }>) {
  const { requestedBy } = input;
  let installed: Parameters<typeof controlServer.startDaemonControlServer>[0] | null = null;
  vi.spyOn(controlServer, 'startDaemonControlServer').mockImplementation(async input => { installed = input; return { port: 43129, stop: async () => {} }; });
  const realFetch = globalThis.fetch;
  const identity = { pluginId: 'acme.project-launch', localId: 'agent' };
  // A protected Session acts with its requester's Account, not this custodian's. The ordinary fixture
  // installs its own Account, 'requester', on the Machine.
  const custodian = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null };
  const h = await createInstalledProjectAgentDaemonFixture(() => installed, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: identity.pluginId, hostAccess: { required: [{ id: 'live-run-home', capability: 'environment',
      reason: 'Give each person their own Agent home', scope: { keys: ['LIVE_RUN_HOME'] } }], optional: [] }, contributes: { agents: [{ id: identity.localId,
      title: 'Live Run Agent', runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: {
        open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } } }] } }),
    files: {
      'runtime.mjs': `export function createRuntime() { return { sessions: { async open(opened) {
        let listener; let sequence = 0;
        const emit = event => listener?.({ sessionId: opened.sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...event });
        return { watch(next) { listener = next; emit({ kind: 'provider-session-id', providerSessionId: 'live-run' });
          return { dispose() { listener = undefined; } }; },
          async send(request) { emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            emit({ kind: 'turn-start', turnId: request.delivery.turnId, startedBy: 'host' }); return { status: 'admitted' }; },
          async cancel(request) { emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
            return { status: 'requested', turnId: request.turnId }; }, async dispose() {} };
      } } }; }`,
      'daemon.mjs': `import { createRuntime } from './runtime.mjs'; export function activate(api) {
        api.agents.register('agent', createRuntime, { sessionRunnerFactory: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
          // A guest's Run starts only with an Agent that has a home of its own for them.
          connectedAccountLaunch: { stateSharingDescriptor: { providerSupportStatus: 'supported',
            nativeHome: { environmentKey: 'LIVE_RUN_HOME', defaultRelativePath: '.live-run', requesterEnvironment: { paths: { HOME: '.' }, values: {} } },
            config: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
            state: { supported: false, modes: ['isolated'], entries: [], unavailableReason: 'not_implemented' },
            authIsolation: { mode: 'process_env', secretEntries: [] } } } }); }`,
    },
  }, undefined, {
    credentials: custodian,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_run-home', machineId: 'machine' }),
    ...(input.ordinary ? { ordinaryAccountSession: true as const } : {}),
  });
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', ((input, init) => new URL(String(input)).hostname === '127.0.0.1' ? realFetch(input, init) : homeFetch(input, init)) satisfies typeof fetch);
  const control = controlServer.createDaemonControlApp(installed!);
  const controlToken = (installed as unknown as { controlToken: string }).controlToken;
  // A Run's host finds its daemon through the file the daemon writes when it starts.
  writeDaemonState({ pid: process.pid, httpPort: 43129, controlToken, startedAt: Date.now(), startedWithCliVersion: 'test' });
  vi.spyOn(daemonControlHttp, 'daemonPost').mockImplementation(async (path, body, options) => {
    const reply = await control.inject({ method: 'POST', url: path, payload: body ?? {},
      headers: { 'x-happier-daemon-token': options?.authScope === 'connected-service-run-materialize'
        ? deriveConnectedServiceRunMaterializeToken(controlToken) : controlToken } });
    expect(reply.statusCode, path).toBe(200);
    return reply.json();
  });
  const artifact = { id: 'selected', ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain',
    header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Private', bundleSchemaId: 'skills.skill_md_v1' }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [{ path: 'SKILL.md',
      contentBase64: Buffer.from('---\nname: private-review\ndescription: Private\n---\nPRIVATE-BODY').toString('base64'), contentKind: 'utf8' }] }) }),
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  const calls: string[] = [];
  const brokerRequests: unknown[] = [];
  let recording = false;
  const note = (method: string, url: unknown, options: unknown) => {
    const header = String((options as { headers?: { Authorization?: string } } | undefined)?.headers?.Authorization ?? '');
    let who = 'none'; try { who = readAccountIdFromToken(header.replace('Bearer ', '')) ?? 'unknown'; } catch { who = 'opaque'; }
    if (recording) calls.push(`${method} ${new URL(String(url)).pathname} as ${who}`);
  };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    note('GET', args[0], args[1]);
    const path = new URL(String(args[0])).pathname;
    if (path === '/v1/artifacts/selected') return { status: 200, data: artifact };
    if (path === '/v1/artifacts') return { status: 200, data: [artifact] };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    return await get(...args);
  });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    note('POST', args[0], args[2]);
    const path = new URL(String(args[0])).pathname;
    if (path === '/v1/artifacts') return { status: 200, data: { ...artifact, ...(args[1] as object) } };
    return await post(...args);
  });
  for (const method of ['delete', 'request', 'put', 'patch'] as const) {
    vi.spyOn(axios, method).mockImplementation((async (...args: unknown[]) => {
      const config = method === 'request' ? args[0] as { url: string; method?: string } : null;
      note(config?.method ?? method.toUpperCase(), config?.url ?? args[0], config ?? args.at(-1));
      if (method === 'delete') return { status: 200, data: { success: true } };
      return { status: 404, data: { error: 'unserved' } };
    }) as never);
  }
  const metadata = createTestMetadata({ machineId: 'machine', path: h.cwd });
  const parent = createMutableApiSessionClientFixture({ sessionId: h.sessionId, metadata });
  const rpc = new RpcHandlerManager({ scopePrefix: h.sessionId, encryptionMode: 'plain', logger: () => {} });
  // Session RPC transport is the process boundary. The registered Run host answers it.
  vi.spyOn(sessionRpcTransport, 'callSessionRpc').mockImplementation(async request => {
    if (request.method.endsWith(SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1)) {
      brokerRequests.push(request.request);
      if (input.previousSessionHost && !PreviousBrokerAuthorityRequestSchema.safeParse(request.request).success) {
        return { ok: false, error: 'Invalid params', errorCode: 'execution_run_invalid_action_input' };
      }
    }
    return await rpc.handleRequest({ method: request.method, params: request.request, callerAuthority: 'present_user' });
  });
  const authority = await createSessionDaemonAuthorityFixture({ sessionId: h.sessionId, retainedAgent: h.retainedAgent,
    execute: async () => { throw new Error('No parent Action'); },
    dispatchService: async request => await h.dispatch(request.operation, request.context.executionRunSnapshotId) });
  let manager: ExecutionRunHostBridge | undefined;
  const registration = registerExecutionRunHandlers(rpc, {
    sessionId: h.sessionId, cwd: h.cwd, parentProvider: 'codex', sendAcp: async () => {},
    resolveExecutionRunProfileCatalog: createRunnerExecutionRunSnapshotResolver({ sessionId: h.sessionId, machineId: 'machine' }),
    readPromptCredentials: async () => h.f.bootstrap.credentials,
    resolveAccountSettings: () => ({}), resolveRunReportPolicy: async () => ({ preset: 'important' }),
    sessionInteractionHost: { session: parent, machineId: 'machine',
      permissionHandler: new ProviderEnforcedPermissionHandler(parent, { logPrefix: '[P3]' }),
      readAppliedChildSelection: () => ({ status: 'applied' as const, backendTarget: { kind: 'backend' as const, backendId: h.retainedAgent.agentId },
        modelId: 'fixture-model', connectedServices: null }), readCurrentTurnId: () => 'source-turn' },
    onManagerCreated: created => { manager = created; },
  });
  if (!manager) throw new Error('Missing Run host');
  const host = manager;
  const close = async () => {
    registration.dispose(); await host.dispose(); await parent.close(); await authority.close(); await control.close();
  };
  try {
    const started = await host.start({ sessionId: h.sessionId, cwd: h.cwd, intent: 'delegate',
      backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
      modelId: 'fixture-model', instructions: 'Wait.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      ...(requestedBy ? { requesterWorkAttributionV1: { ...h.f.bootstrap.attribution, accountId: requestedBy } } : {}),
    } as never);
    const read = () => host.resolveLiveBrokerAuthority({ v: 1, executionRunId: started.runId, expectedOccurrenceId: null });
    await vi.waitFor(() => { const now = read(); expect(now, JSON.stringify({ now, error: host.get(started.runId)?.error })).toMatchObject({ status: 'current', runtimeState: 'active_turn' }); }, { timeout: 20_000 });
    const live = read();
    if (live.status !== 'current' || !live.activeTurnId) throw new Error('Run is not live');
    const turnId = live.activeTurnId;
    // From here the runner's published capability addresses the real daemon control server.
    const { trackingKey: _key, happySessionId: _session, runnerAgentInvocationContext: _invocation, ...runnerAuthority } = authority.trackedSession;
    Object.assign(h.tracked, runnerAuthority);
    await control.listen({ host: '127.0.0.1', port: 0 });
    const address = control.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing daemon control endpoint');
    await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path: runnerAuthority.agentRuntimeDaemonServiceAuthorityFilePath, sessionId: h.sessionId, runner: authority.runner,
      retainedAgent: h.retainedAgent, httpPort: address.port, capability: 'A'.repeat(43) });
    const executor = createSessionAccountActionExecutor({
      base: { execute: async () => { throw new Error('These Actions belong to the daemon'); } },
      client: { sessionId: h.sessionId,
        getActiveTurnAdmissionWitness: () => ({ turnId, inputId: 'run-input', userMessageSeq: null, userMessageSeqs: [], workDepth: 1,
          agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 1, turnDepth: 1 }, callerPermissionMode: 'yolo' }),
        getSessionActionConfirmationBinding: () => ({ turnId, lifetimeSignal: h.signal, isCurrent: () => true,
          run: { runId: started.runId, occurrenceId: live.occurrenceId, sidechainId: 'sidechain' } }) } as never,
    });
    return {
      close, brokerRequests,
      askSessionHost: (request: unknown) => rpc.handleRequest({
        method: `${h.sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1}`, params: request, callerAuthority: 'present_user' }),
      previousRequest: { v: 1, executionRunId: started.runId, expectedOccurrenceId: live.occurrenceId },
      act: async (actionId: 'skills.read' | 'artifact.delete') => {
        calls.length = 0; recording = true;
        try {
          const outcome = await executor.execute(actionId, actionId === 'skills.read' ? { skillId: 'selected' }
            : { artifactId: 'selected', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, { surface: 'agent' } as never);
          // Reading the Session row belongs to admission; everything else is the Action's own work.
          return { outcome, homeCalls: calls.filter(call => !call.includes(' /v2/sessions/')) };
        } finally { recording = false; }
      },
    };
  } catch (error) { await close(); throw error; }
}

const refused = { ok: false, errorCode: 'execution_run_requester_refused' };

describe('Account Actions of an attached Run', () => {
  it('lets the protected requester\'s own Run act with their Account', async () => {
    const run = await openLiveRun({ requestedBy: 'requester' });
    try {
      const read = await run.act('skills.read');
      expect(read.outcome).toMatchObject({ ok: true, result: { skillId: 'selected', skillMd: expect.stringContaining('PRIVATE-BODY') } });
      const write = await run.act('artifact.delete');
      expect(write.outcome).not.toMatchObject(refused);
      expect(write.homeCalls).toContain('POST /v1/actions/artifact.delete/execution-authorization as requester');
    } finally { await run.close(); }
  }, 120_000);

  it.each(['contributor', undefined])('refuses the protected requester\'s Account to a Run requested by %s', async requestedBy => {
    const run = await openLiveRun({ ...(requestedBy ? { requestedBy } : {}) });
    try {
      for (const actionId of ['skills.read', 'artifact.delete'] as const) {
        const { outcome, homeCalls } = await run.act(actionId);
        expect(JSON.stringify(outcome)).not.toContain('PRIVATE-BODY');
        expect(outcome).toMatchObject(refused);
        expect(homeCalls).toEqual([]);
      }
    } finally { await run.close(); }
  }, 120_000);

  it.each(['contributor', undefined])('leaves an ordinary Session\'s Run requested by %s unchanged', async requestedBy => {
    const run = await openLiveRun({ ordinary: true, previousSessionHost: true, ...(requestedBy ? { requestedBy } : {}) });
    try {
      const { outcome, homeCalls } = await run.act('skills.read');
      expect(outcome).not.toMatchObject(refused);
      expect(homeCalls, JSON.stringify({ outcome, homeCalls })).toContain('GET /v1/artifacts/selected as requester');
      expect(run.brokerRequests).toEqual([run.previousRequest]);
    } finally { await run.close(); }
  }, 120_000);

  it('asks for a Session restart when a protected Session\'s host cannot name the Run\'s requester', async () => {
    const run = await openLiveRun({ requestedBy: 'requester', previousSessionHost: true });
    try {
      const { outcome, homeCalls } = await run.act('skills.read');
      expect(outcome).toMatchObject({ ...refused, error: expect.stringContaining('Restart the Session') });
      expect(homeCalls).toEqual([]);
    } finally { await run.close(); }
  }, 120_000);

  it('answers a daemon that predates the requester field exactly as before', async () => {
    const run = await openLiveRun({ requestedBy: 'requester' });
    try {
      const answer = await run.askSessionHost(run.previousRequest);
      expect(answer).toMatchObject({ status: 'current' });
      expect(answer).not.toHaveProperty('requesterAccountId');
    } finally { await run.close(); }
  }, 120_000);
});
