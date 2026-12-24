import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { createDaemonControlApp, startDaemonControlServer } from '@/daemon/controlServer';
import { reloadConfiguration } from '@/configuration';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { publishSessionLiveWorkToDaemon } from '@/agent/runtime/session/input/sessionLiveWorkPublisher';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { createRuntimeSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import { createRegisteredSessionStateFieldMutation } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { notifyDaemonSessionActivityChanged } from '@/daemon/controlClient';

const boundary = vi.hoisted(() => ({
  control: null as unknown,
  app: null as ReturnType<typeof createDaemonControlApp> | null,
}));
// Substitute the OS listener, retaining actual daemon composition and strict control ingress.
vi.mock('@/daemon/controlServer', async original => {
  const actual = await original<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: async (input: Parameters<typeof actual.startDaemonControlServer>[0]) => {
    boundary.control = input;
    const app = actual.createDaemonControlApp(input);
    boundary.app = app;
    return { port: 46313, stop: async () => { await app.close(); } };
  } };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); });

it('consumes actual provider readiness through the existing runner activity authority', async () => {
  const fixture = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const { tracked, sessionId } = fixture;
  expect(tracked.providerInputAdmissionReady).toBeUndefined();
  const app = boundary.app;
  if (!app) throw new Error('Daemon control listener was not constructed');
  const notify = (providerInputAdmissionReady: boolean) => app.inject({ method: 'POST', url: '/session-activity-changed',
    headers: { 'x-happier-daemon-token': (boundary.control as Parameters<typeof startDaemonControlServer>[0]).controlToken },
    payload: { sessionId, providerInputAdmissionReady },
  });
  expect((await notify(false)).statusCode).toBe(200);
  expect(tracked.providerInputAdmissionReady).toBe(false);
  expect((await notify(true)).statusCode).toBe(200);
  expect(tracked.providerInputAdmissionReady).toBe(true);
});

type Activity = Readonly<{ state: 'idle' | 'active' | 'unknown'; activeCount: number }>;
const idle: Activity = { state: 'idle', activeCount: 0 };
const working: Activity = { state: 'active', activeCount: 1 };
const minute = 60_000;

/** The runner's own reports reach the daemon over its control port; the Home answers what the runner saves there. */
async function startReportingRunner() {
  const { daemon, sessionId } = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0]);
  const app = boundary.app!;
  const { controlToken } = boundary.control as Parameters<typeof startDaemonControlServer>[0];
  const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
  const target = { target: { pid: process.pid, httpPort: Number(address.port), controlToken } };
  let clock = minute;
  let home = { ...idle, observedAt: 0, revision: 0 } as Activity & { observedAt: number; revision: number };
  const outbox = createRuntimeSessionClientDurableMutationOutbox({
    token: 'token', sessionId, getSocket: () => ({ connected: true, emit: () => undefined }), requestReconnect: () => undefined,
    deliverRegisteredSessionStateFieldMutation: async mutation => {
      const value = (mutation.op.kind === 'set' ? mutation.op.value : idle) as Activity;
      const unchanged = home.revision > 0 && home.state === value.state && home.activeCount === value.activeCount;
      // Long enough for the runner to look while its report is on the way.
      await new Promise(resolve => setTimeout(resolve, 20));
      if (!unchanged) home = { ...value, observedAt: clock, revision: home.revision + 1 };
      return { delivered: true, settlement: { status: unchanged ? 'unchanged' : 'applied', committedProjection: home, committedRevision: home.revision } };
    },
  });
  await outbox.awaitReady();
  await outbox.setSessionSyncPendingInputServerContract({ mode: 'session_sync_v2_pending_input_v1', runtimeActivity: 'v2', pendingInput: 'v1',
    publisherAuthority: 'indeterminate', sessionConnectionEpoch: 1, socket: {}, transcriptTransport: { mode: 'session_transcript_observation_v1' } });
  const say = async (value: Activity) => {
    await outbox.enqueueRegisteredSessionStateFieldMutation(createRegisteredSessionStateFieldMutation({ sessionId, fieldId: 'runtime.activity',
      source: 'runtime', observedAt: Date.now(), deliveryClass: 'durable_best_effort', op: { kind: 'set', value } }));
    await vi.waitFor(() => expect(outbox.readRuntimeActivitySnapshotTail().custody).toBeNull());
  };
  const queue = new MessageQueue2<string>(() => 'mode');
  let agents = 0;
  let agentsChanged = () => {};
  const pending = { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 } as const;
  const consumer = createSessionProviderInputConsumer({ messageQueue: queue, session: {
    waitForMetadataUpdate: () => new Promise<boolean>(() => {}), getMetadataSnapshot: () => ({}), getAgentStateSnapshot: () => ({}),
    readSubagentLiveWork: () => ({ state: agents ? 'active' : 'settled', activeCount: agents }),
    subscribeSubagentLiveWork: listener => { agentsChanged = listener; return () => {}; },
    readRuntimeActivitySnapshotTail: () => outbox.readRuntimeActivitySnapshotTail(),
    waitForRuntimeActivitySnapshotTailChange: (sequence, signal) => outbox.waitForRuntimeActivitySnapshotTailChange(sequence, signal),
    getPendingQueueState: () => pending, getCurrentPendingQueueStateForLiveWork: () => pending, readPendingQueueStateForLiveWork: async () => pending,
  } });
  const inventory = createManagedActivityInventory({ producers: [daemon.sessionLiveWorkProducer], now: () => clock });
  const decisions: unknown[] = [];
  inventory.subscribe(decision => decisions.push(decision));
  await inventory.read('changed');
  const unpublish = publishSessionLiveWorkToDaemon({ consumer, readSessionId: () => sessionId, onUnavailable: () => {}, daemon: target });
  onTestFinished(async () => { unpublish(); inventory.dispose(); await outbox.close(); });
  return {
    say, queue, decisions,
    runAgents(count: number) { agents = count; agentsChanged(); },
    pass(ms: number) { clock += ms; },
    decision: () => inventory.getCurrentDecision(),
    /** What a Session process does after each lost connection: say its last activity again, then accept input again. */
    async reconnect() {
      // The Home doesn't know what a Session does while its connection is gone, and dates what it says next anew.
      home = { state: 'unknown', activeCount: 0, observedAt: clock, revision: home.revision + 1 };
      await say(outbox.readRuntimeActivitySnapshotTail().settlement!.desiredValue as Activity);
      await notifyDaemonSessionActivityChanged(sessionId, undefined, undefined, true, undefined, target);
      await new Promise(resolve => setTimeout(resolve, 100));
    },
  };
}

it('keeps the time a computer became unused while its Session loses the connection again and again', async () => {
  const runner = await startReportingRunner();
  await runner.say(working);
  runner.pass(minute);
  await runner.say(idle);
  await vi.waitFor(() => expect(runner.decision()).toEqual({ kind: 'idle', since: 2 * minute }));
  runner.decisions.length = 0;
  for (let cut = 0; cut < 3; cut += 1) { runner.pass(2 * minute); await runner.reconnect(); }
  expect(runner.decision()).toEqual({ kind: 'idle', since: 2 * minute });
  expect(runner.decisions).toEqual([]);
});

it.each([
  ['a turn', async (runner: Awaited<ReturnType<typeof startReportingRunner>>) => { await runner.say(working); await runner.say(idle); }],
  ['a prompt', async (runner: Awaited<ReturnType<typeof startReportingRunner>>) => {
    runner.queue.pushImmediate('fixture input', 'mode'); runner.queue.discardMatching(() => true); }],
])('starts the time again after %s that began and ended between two looks', async (_name, work) => {
  const runner = await startReportingRunner();
  await runner.say(idle);
  await vi.waitFor(() => expect(runner.decision()).toEqual({ kind: 'idle', since: minute }));
  runner.pass(2 * minute);
  await work(runner);
  await vi.waitFor(() => expect(runner.decision()).toEqual({ kind: 'idle', since: 3 * minute }));
});

it.each([
  ['a turn', 'session', async (runner: Awaited<ReturnType<typeof startReportingRunner>>) => { await runner.say(working); }],
  ['a waiting prompt', 'input', async (runner: Awaited<ReturnType<typeof startReportingRunner>>) => { runner.queue.pushImmediate('fixture input', 'mode'); }],
  ['a background Agent', 'agents', async (runner: Awaited<ReturnType<typeof startReportingRunner>>) => { runner.runAgents(1); }],
])('stays in use when the connection is lost during %s', async (_name, reason, work) => {
  const runner = await startReportingRunner();
  await runner.say(idle);
  await work(runner);
  await vi.waitFor(() => expect(runner.decision()).toEqual({ kind: 'busy', reasons: [reason] }));
  runner.pass(6 * minute);
  await runner.reconnect();
  expect(runner.decision()).toEqual({ kind: 'busy', reasons: [reason] });
});

it('is not unused while a Session process does not say what it does', async () => {
  const runner = await startReportingRunner();
  await runner.say({ state: 'unknown', activeCount: 0 });
  await runner.reconnect();
  expect(runner.decision().kind).toBe('unknown');
});
