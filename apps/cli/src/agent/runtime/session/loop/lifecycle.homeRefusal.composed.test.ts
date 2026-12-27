import { EventEmitter, once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { rm } from 'node:fs/promises';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1, SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionTurnMutationV1Schema, type SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

const home = vi.hoisted(() => {
  const directory = `${process.env.TMPDIR ?? '/tmp'}/happier-home-refusal-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = directory;
  return directory;
});

import { startSessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { WITHHELD_SESSION_CREDENTIALS } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { resetSessionClientDurableMutationOutboxStateForTests } from '@/api/session/client/transport/mutations/createSessionClientDurableMutationOutbox';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { resolveExistingSessionSpawnPreGate } from '@/daemon/spawn/resolveExistingSessionSpawnPreGate';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { createPlainSessionFixture, createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub, createSessionTurnMutationAppliedSocketAck } from '@/testkit/backends/apiSessionSocketHarness';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from './lifecycle';

afterEach(() => { vi.unstubAllEnvs(); resetSessionClientDurableMutationOutboxStateForTests(); });
afterAll(() => rm(home, { recursive: true, force: true }));

const SESSION_ID = 'c1'.padEnd(25, '0');
const ANSWER = 'The work is done.';
const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { session: {
  pendingInput: { protocolVersion: 1 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 },
} } });

/** Home's HTTP and Socket.IO are the only stand-ins; its answer to a new connection can change. */
async function openHome() {
  const turns: SessionTurnMutationV1[] = [];
  const rows: string[] = [];
  /** Answers in place of the Home, or of one of its paths; false lets the Home answer. */
  let instead: ((path: string, response: ServerResponse) => boolean) | undefined;
  let answeredInstead = 0;
  let metadata = { value: JSON.stringify({ v: 1 }), version: 1 };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    if (instead?.(request.url?.split('?')[0] ?? '', response)) return void (answeredInstead += 1);
    response.setHeader('content-type', 'application/json');
    if (request.url?.startsWith('/v1/features')) return void response.end(JSON.stringify(features));
    if (request.url?.split('?')[0] === `/v2/sessions/${SESSION_ID}`) {
      if (request.method === 'PATCH') {
        const { sharedMetadata } = JSON.parse(Buffer.concat(chunks).toString()) as { sharedMetadata: { ciphertext: string; expectedVersion: number } };
        metadata = { value: sharedMetadata.ciphertext, version: sharedMetadata.expectedVersion + 1 };
        return void response.end(JSON.stringify({ success: true, metadataLayoutVersion: 1, metadata: metadata.value, metadataVersion: metadata.version }));
      }
      return void response.end(JSON.stringify({ session: createCurrentSessionProjectionRecordFixture({ id: SESSION_ID, encryptionMode: 'plain',
        effectiveAccess: { v: 1, level: 'edit', sources: [], capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) },
        metadataLayoutVersion: 1, metadata: metadata.value, metadataVersion: metadata.version }) }));
    }
    response.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP endpoint');
  const url = `http://127.0.0.1:${address.port}`;
  const connect = () => {
    const transcript = createSessionTranscriptHomeStub();
    const activity = createSessionRuntimeActivityHomeStub({ machineId: 'fixture-machine' });
    const fallback = createApiSessionSocketStub();
    const socket = createApiSessionSocketStub({ connected: false, emitWithAck: (event, payload) => {
      if (!socket.connected) return new Promise(() => {});
      const observed = event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 ? [payload]
        : event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1 ? (payload as { observations: unknown[] }).observations : [];
      rows.push(...observed.filter(row => JSON.stringify(row).includes(ANSWER)).map(row => (row as { localId: string }).localId));
      if (event === 'session-turn-mutation') {
        const mutation = SessionTurnMutationV1Schema.parse(payload);
        turns.push(mutation);
        return createSessionTurnMutationAppliedSocketAck(mutation);
      }
      return transcript.answer(event, payload) ?? activity.answer(event, payload) ?? fallback.emitWithAck(event, payload);
    } });
    return socket;
  };
  return { url, turns, rows, connect,
    answerWith(answer: typeof instead) { instead = answer; answeredInstead = 0; },
    answeredInstead: () => answeredInstead,
    async close() { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); } };
}

type Person = 'guest' | 'guest without a sign-in here' | 'owner';

async function openRunner(account: Person, startedBy: 'daemon' | 'terminal' = 'daemon', refusedDuringStart = false, installedAccount = false) {
  const registry = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () =>
    resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistry(), pluginIds: [] }) });
  const homeServer = await openHome();
  let refusedBeforeLoop = false;
  const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: homeServer.url, token: 'fixture-token' });
  expect(snapshot.status).toBe('ready');
  const socket = homeServer.connect();
  /** The Home restarts; what it says to the next connection is given. */
  const reconnect = (answer: string | null) => {
    socket.connect.mockImplementation(() => {
      if (answer === null) { socket.connected = true; socket.trigger('connect'); }
      else queueMicrotask(() => socket.trigger('connect_error', answer === 'invalid-token'
        // The Home's own handshake answer.
        ? Object.assign(new Error(answer), { data: { statusCode: 401, error: answer } }) : new Error(answer)));
      return socket;
    });
    socket.connected = false;
    socket.trigger('disconnect', 'transport close');
  };
  const transport = { serverId: 'fixture-home', serverUrl: homeServer.url,
    createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) };
  const attribution = { serverId: 'fixture-home', accountId: 'bob', machineId: 'fixture-machine', installationId: 'installation' };
  const credentials: SessionLoopLifecycleParams['opts']['credentials'] = account === 'guest'
    ? bindRequesterSessionCredentialScope({ token: 'fixture-token', encryption: null }, {
      serverId: 'fixture-home', serverHttpBaseUrl: homeServer.url, requesterSession: { sessionId: SESSION_ID, attribution } })
    : account === 'owner' ? { token: 'fixture-token', encryption: null } : WITHHELD_SESSION_CREDENTIALS;
  let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  let sequence = 0;
  const emit = (event: Record<string, unknown>) => publish!(AgentSessionRuntimeEventSchema.parse({
    sessionId: SESSION_ID, sequence: ++sequence, emittedAtMs: Date.now(), ...event }));
  let turnId = '';
  let queue: ReturnType<typeof createPermissionModeQueueState>['messageQueue'] | undefined;
  let stop: (() => Promise<void>) | undefined;
  let sessionClient: ApiSessionClient | undefined;
  let disposed = false;
  let reportInstalledAccountRefusal: (() => void) | undefined;
  const errors: unknown[] = [];
  const hostProcess = new EventEmitter();
  const host = await startSessionHost({ process: hostProcess, exit: () => {}, readTrustedCaller: () => captureProcessBirthWitness(process.pid),
    runSessionCommand: async (_argv, _launch, bindInstalledAccountContact) => {
      try {
        if (installedAccount) {
          expect(bindInstalledAccountContact('fixture-token')).toBe(true);
          const reportRefusal = readHostedSessionScope()?.onInstalledAccountAuthRefusal;
          expect(reportRefusal).toBeTypeOf('function');
          reportInstalledAccountRefusal = () => reportRefusal?.(
            { status: 'auth_failed', reasonCode: 'account_access_revoked', statusCode: 401 }, 'fixture-token',
          );
        }
        const fixture = createPlainSessionFixture({ id: SESSION_ID, metadataLayoutVersion: 1 });
        const client = new ApiSessionClient('fixture-token', fixture, {
          getServerFeaturesSnapshot: () => snapshot, metadataAuthority: { kind: 'shared_editor' }, runtimePrincipalAccountId: 'bob',
          localMachineId: 'fixture-machine', transport,
        });
        sessionClient = client;
        // The Agent's own process is the external boundary; the host's handling of what it reports is real.
        const native: AgentSessionRuntime = {
          async send(request) {
            turnId = request.delivery.turnId;
            emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            emit({ kind: 'turn-start', turnId, startedBy: 'host' });
            return { status: 'admitted' };
          },
          watch(listener) { publish = listener; return { dispose() {} }; },
          dispose: async () => { disposed = true; },
        };
        const runtime = createNativeAgentSessionOperations(native, SESSION_ID, undefined, undefined, undefined, undefined, undefined, {
          // This fixture uses no native control.
          context: { agent: { id: 'fixture-agent' }, signal: new AbortController().signal } as AgentSessionRuntimeContext,
          cwd: home, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
          cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        });
        const permissionModeState = createPermissionModeQueueState({ session: client, agentTargetKey: 'fixture-agent', initialPermissionMode: 'default' });
        queue = permissionModeState.messageQueue;
        if (refusedDuringStart) {
          await vi.waitFor(() => expect(socket.connected).toBe(true), { timeout: 15_000 });
          const refused = new Promise<void>(resolve => { client.subscribeToSessionConnectionState(state => { if (state.phase === 'auth_failed') resolve(); }); });
          reconnect('invalid-token');
          await refused;
          refusedBeforeLoop = true;
        }
        await runSessionLoopLifecycle({
          opts: { credentials, startedBy },
          config: {
            flavor: 'default', policyAgentId: 'fixture-agent', backendDisplayName: 'Fixture Agent', uiLogPrefix: '[Fixture]',
            providerName: 'Fixture Agent', waitingForCommandLabel: 'Fixture Agent', agentMessageType: 'fixture-agent',
            runtimeActivityApplicability: 'not_applicable',
            machineMetadata: { host: 'fixture-host', platform: 'linux', happyCliVersion: 'test', homeDir: home, happyHomeDir: home },
            loadTerminalDisplay: async () => () => null, shouldRenderTerminalDisplay: () => false,
            formatPromptErrorMessage: String, processLifecycleOwnership: installedAccount ? 'self' : 'caller', onRuntimeStopReady: value => { stop = value; },
          },
          api: { push: () => null }, session: client, runtime, hookRuntime: runtime,
          registerProviderAcceptedEffect: () => {}, resolveFreshSessionSystemPrompt: async () => '',
          messageBuffer: new MessageBuffer(),
          permissionHandler: createProviderEnforcedPermissionHandler({ session: client, logPrefix: '[Fixture]' }),
          permissionModeState,
          sessionSwapStrategy: { requestSessionSwap: async () => { throw new Error('No Session swap requested'); } },
          runtimeDirectory: home, runtimeMetadata: fixture.metadata, machineId: 'fixture-machine', memoryRecallGuidanceEnabled: false,
          policyAgentId: 'fixture-agent', setActiveAgentCompositionToolSelection: () => {}, happyMcpServerStop: () => {},
          reconnectionHandle: null, startupCoordinator: null, runtimeState: { thinking: false }, setAbortRequestedCallback: () => {},
          transitionModelSelection: async () => { throw new Error('No model transition requested'); },
          deps: { notifyDaemonConnectedServiceTurnLifecycleFn: async () => ({ status: 'continue', turnCustody: { status: 'recorded' } }) as never },
          initialResumeId: '',
        });
      } catch (error) { errors.push(error); throw error; }
    },
  });
  let ended = false;
  const session = host.addSession({ trackingKey: 'runner', argv: [SESSION_ID, '--started-by', startedBy], cwd: home, env: {},
    ...(installedAccount ? { launch: { account: { accountId: 'bob', credentialEpoch: 1, machineId: 'fixture-machine' } } } : {}),
  });
  void session.then(() => { ended = true; }, () => { ended = true; });
  await vi.waitFor(() => { expect(errors).toEqual([]);
    if (refusedDuringStart) return expect(refusedBeforeLoop).toBe(true);
    expect(publish).toBeDefined(); expect(stop).toBeDefined(); expect(socket.connected).toBe(true); }, { timeout: 15_000 });
  return {
    homeServer,
    transport,
    hasEnded: () => ended,
    isDisposed: () => disposed,
    async startTurn() {
      queue!.push({ text: 'Do the work', localId: 'message-1', userMessageSeq: 1 }, { permissionMode: 'default' });
      await vi.waitFor(() => { expect(errors).toEqual([]); expect(homeServer.turns.map(turn => turn.action)).toContain('begin'); }, { timeout: 15_000 });
    },
    finishTurn() {
      emit({ kind: 'message-delta', turnId, channel: 'assistant', text: ANSWER });
      emit({ kind: 'turn-complete', turnId });
    },
    reconnect,
    /** What the Session's Run owner tells its Session client about a background Run. */
    publishRun: (status: 'running' | 'succeeded') => {
      const observe: unknown = Reflect.get(sessionClient!, 'observeExecutionRunPublicState');
      if (typeof observe !== 'function') throw new Error('Missing the Run observation');
      Reflect.apply(observe, sessionClient!, [{ runId: 'run-1', status, runClass: 'bounded' }]);
    },
    reportInstalledAccountRefusal: () => reportInstalledAccountRefusal!(),
    stop: () => stop!(),
    /** One request of the running Session beside its connection. */
    readTranscript: () => sessionClient!.fetchCommittedTranscriptIdentitySnapshot().catch(() => undefined),
    connectCalls: () => socket.connect.mock.calls.length,
    /** What the daemon decides for the person's Resume. */
    resume: async () => (await resolveExistingSessionSpawnPreGate({
      existingSessionId: SESSION_ID, trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence: async () => ({ state: host.watchSession('runner') ? 'runner_present' : 'runner_absent' }) as never,
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: () => {}, logWarn: () => {},
    })).shortCircuitResult,
    async close() {
      if (!ended) { await stop?.(); await session.catch(() => undefined); }
      hostProcess.emit('SIGTERM');
      await host.whenEnded;
      await homeServer.close();
      registry.release();
    },
  };
}

it.each(['guest', 'guest without a sign-in here', 'owner'] as const)('ends the runner of a Session (%s) after its turn once the Home refused it for good, and the next runner sends its answer', { timeout: 90_000 }, async account => {
  const runner = await openRunner(account);
  try {
    await runner.startTurn();
    runner.reconnect('invalid-token');
    await vi.waitFor(() => expect(runner.connectCalls()).toBeGreaterThan(1), { timeout: 15_000 });
    await new Promise(resolve => setTimeout(resolve, 300));
    // The admitted turn goes on, and nobody starts a second runner beside it.
    expect(runner.hasEnded()).toBe(false);
    expect(await runner.resume()).toMatchObject({ type: 'success' });
    runner.finishTurn();
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
    expect(runner.isDisposed()).toBe(true);
    // Null: the daemon starts a new runner, with the sign-in the person has now.
    expect(await runner.resume()).toBeNull();
    expect(runner.homeServer.rows).toEqual([]);

    resetSessionClientDurableMutationOutboxStateForTests();
    const socket = runner.homeServer.connect();
    const next = new ApiSessionClient('new-token', createPlainSessionFixture({ id: SESSION_ID, metadataLayoutVersion: 1 }), {
      metadataAuthority: { kind: 'shared_editor' }, runtimePrincipalAccountId: 'bob', localMachineId: 'fixture-machine',
      transport: { ...runner.transport, createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
    });
    try {
      await vi.waitFor(async () => {
        await next.flush();
        expect(runner.homeServer.rows).toHaveLength(1);
        expect(runner.homeServer.turns.map(turn => turn.action)).toContain('complete');
      }, { timeout: 20_000 });
      // Finished work is not told as failed.
      expect(runner.homeServer.turns.map(turn => turn.action)).not.toContain('fail');
    } finally { await next.close(); }
  } finally { await runner.close(); }
});

it.each(['guest', 'guest without a sign-in here', 'owner'] as const)('ends an idle runner (%s) at once when the Home refuses it for good', { timeout: 60_000 }, async account => {
  const runner = await openRunner(account);
  try {
    runner.reconnect('invalid-token');
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
    expect(await runner.resume()).toBeNull();
  } finally { await runner.close(); }
});

it.each(['the Run ends', 'the person stops the Session'] as const)('keeps a runner whose Home refused it for good until %s, while a background Run works', { timeout: 60_000 }, async until => {
  const runner = await openRunner('guest');
  try {
    runner.publishRun('running');
    runner.reconnect('invalid-token');
    await vi.waitFor(() => expect(runner.connectCalls()).toBeGreaterThan(1), { timeout: 15_000 });
    await new Promise(resolve => setTimeout(resolve, 1_000));
    expect(runner.hasEnded()).toBe(false);
    expect(runner.isDisposed()).toBe(false);
    if (until === 'the Run ends') runner.publishRun('succeeded');
    else void runner.stop();
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
    expect(await runner.resume()).toBeNull();
  } finally { await runner.close(); }
});

it('drains an installed Account runner after its admitted turn and background Run finish', { timeout: 60_000 }, async () => {
  const runner = await openRunner('owner', 'daemon', false, true);
  try {
    await runner.startTurn();
    runner.publishRun('running');
    runner.reportInstalledAccountRefusal();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(runner.isDisposed()).toBe(false);
    runner.finishTurn();
    await vi.waitFor(() => expect(runner.homeServer.turns.map(turn => turn.action)).toContain('complete'));
    expect(runner.hasEnded()).toBe(false);
    runner.publishRun('succeeded');
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
  } finally { await runner.close(); }
});

it('ends a runner that the Home refused while it was still starting', { timeout: 60_000 }, async () => {
  const runner = await openRunner('guest', 'daemon', true);
  try {
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
    expect(await runner.resume()).toBeNull();
  } finally { await runner.close(); }
});

it('keeps the runner through an outage', { timeout: 60_000 }, async () => {
  const runner = await openRunner('guest');
  try {
    await runner.startTurn();
    runner.reconnect('xhr poll error');
    await vi.waitFor(() => expect(runner.connectCalls()).toBeGreaterThan(2), { timeout: 20_000 });
    runner.finishTurn();
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(runner.hasEnded()).toBe(false);
    expect(await runner.resume()).toMatchObject({ type: 'success' });
    runner.reconnect(null);
    await vi.waitFor(() => expect(runner.homeServer.turns.map(turn => turn.action)).toContain('complete'), { timeout: 20_000 });
    expect(runner.homeServer.rows).toHaveLength(1);
    expect(runner.hasEnded()).toBe(false);
  } finally { await runner.close(); }
});

const page = (status: number, body = '<html>Please sign in</html>', type = 'text/html') => (response: ServerResponse) => {
  response.writeHead(status, { 'content-type': type }).end(body);
};
it.each([
  { home: 'starts', answer: page(503, '{"error":"unavailable"}', 'application/json') },
  { home: 'has no database', answer: page(500, '{"error":"internal"}', 'application/json') },
  { home: 'hangs up', answer: (response: ServerResponse) => void response.destroy() },
  { home: 'has a page on its sign-in check', path: '/v1/auth/ping', answer: page(401) },
  { home: 'has a page on its features', path: '/v1/features', answer: page(401) },
  { home: 'is behind a page', answer: page(401) },
  { home: 'is behind a page (403)', answer: page(403) },
  { home: 'is behind a page (200)', answer: page(200, '<html>We are back soon</html>') },
  { home: 'is behind a page (404)', answer: page(404, '404 page not found', 'text/plain') },
])('keeps the runner while its Home $home', { timeout: 60_000 }, async ({ path, answer }) => {
  const runner = await openRunner('guest');
  try {
    await runner.startTurn();
    runner.homeServer.answerWith((requested, response) => (!path || requested === path) && (answer(response), true));
    runner.reconnect(null);
    await vi.waitFor(() => expect(runner.homeServer.answeredInstead()).toBeGreaterThan(0), { timeout: 20_000 });
    runner.finishTurn();
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(runner.hasEnded()).toBe(false);
    runner.homeServer.answerWith(undefined);
    await vi.waitFor(() => expect(runner.homeServer.turns.map(turn => turn.action)).toContain('complete'), { timeout: 30_000 });
    expect(runner.hasEnded()).toBe(false);
  } finally { await runner.close(); }
});

it.each([
  { by: 'a page', answer: page(401) },
  { by: 'the Home, for that request only', answer: page(403, '{"error":"forbidden"}', 'application/json') },
])('keeps a connected runner when one request is refused by $by', { timeout: 60_000 }, async ({ answer }) => {
  const runner = await openRunner('guest');
  try {
    await runner.startTurn();
    runner.homeServer.answerWith((requested, response) => requested.startsWith('/v1/sessions/') && (answer(response), true));
    await runner.readTranscript();
    expect(runner.homeServer.answeredInstead()).toBeGreaterThan(0);
    runner.finishTurn();
    await vi.waitFor(() => expect(runner.homeServer.turns.map(turn => turn.action)).toContain('complete'), { timeout: 30_000 });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(runner.hasEnded()).toBe(false);
    expect(runner.connectCalls()).toBe(1);
  } finally { await runner.close(); }
});

it('ends a connected runner when a request is refused because its sign-in ended', { timeout: 60_000 }, async () => {
  const runner = await openRunner('guest');
  try {
    runner.homeServer.answerWith((requested, response) => requested !== '/v1/features'
      && (page(401, '{"error":"invalid-token"}', 'application/json')(response), true));
    await runner.readTranscript();
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
  } finally { await runner.close(); }
});

it.each([
  { what: 'ended the sign-in', answer: page(401, '{"error":"invalid-token"}', 'application/json') },
  { what: 'refuses the Account', answer: page(403, '{"error":"account-disabled"}', 'application/json') },
])('ends the runner when its Home $what, which the check of the sign-in says', { timeout: 60_000 }, async ({ answer }) => {
  const runner = await openRunner('guest');
  try {
    runner.homeServer.answerWith((requested, response) => requested === '/v1/auth/ping' && (answer(response), true));
    runner.reconnect(null);
    await vi.waitFor(() => expect(runner.hasEnded()).toBe(true), { timeout: 20_000 });
    expect(await runner.resume()).toBeNull();
  } finally { await runner.close(); }
});

it('keeps a program that its owner opened in a terminal', { timeout: 60_000 }, async () => {
  const runner = await openRunner('owner', 'terminal');
  try {
    await runner.startTurn();
    runner.reconnect('invalid-token');
    await vi.waitFor(() => expect(runner.connectCalls()).toBeGreaterThan(1), { timeout: 15_000 });
    runner.finishTurn();
    await new Promise(resolve => setTimeout(resolve, 1_000));
    expect(runner.hasEnded()).toBe(false);
    expect(runner.isDisposed()).toBe(false);
  } finally { await runner.close(); }
});
