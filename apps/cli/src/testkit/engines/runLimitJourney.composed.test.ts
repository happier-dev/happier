import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { AGENT_STATE_SHARING_DESCRIPTOR } from '../../../../../packages/plugins/claude/src/agent/definition';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { claudeModelPoolBindings, startClaudeModelPoolDaemon } from '@/agent/runtime/bridges/executionRun/testkit/claudeQuotaPool.testkit';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { withClaudeEngine } from './claude';
import { openSession, resolveRunEngine, startRun as openRun } from './host';
import recording from './recordings/claude.json';
import type { SimulatedEngine } from './types';

const OWNER = 'computer-owner';
const GUEST = 'guest';
const MACHINE = 'machine';
const SERVER = 'home';

let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
}, 120_000);
afterAll(async () => { await plugins?.dispose(); });

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-run-limit-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.stubEnv('HAPPIER_EXPERIMENTAL_EXECUTION_RUNS', '1');
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

/** The computer as other devices reach it: the Run requests of its daemon, each with the person Home admitted. */
async function withComputer(engine: SimulatedEngine, act: (computer: Computer) => Promise<void>) {
  // The login each vendor process was started with.
  const logins: (string | undefined)[] = [];
  const exec = engine.services.exec as ExecService;
  const spawn: ExecService['clients']['spawn'] = async (...input) => {
    logins.push(input[0].launch.env?.CLAUDE_CONFIG_DIR);
    return await exec.clients.spawn(...input);
  };
  const { profileCatalog, engineRegistry } = await resolveRunEngine({ ...engine, connectedAccountLaunch: { stateSharingDescriptor: AGENT_STATE_SHARING_DESCRIPTOR },
    services: { ...engine.services, exec: { ...exec, clients: { ...exec.clients, spawn } } } });
  let host: ExecutionRunHostBridge | null = null;
  const daemon = await startClaudeModelPoolDaemon({ directory: engine.cwd, machineId: MACHINE, serverId: SERVER,
    accountIds: [OWNER, GUEST], readRunHost: () => host });
  let rpc!: RpcHandlerManager;
  let registration: ReturnType<typeof registerExecutionRunRpcHandlers> | undefined;
  const boot = () => {
    rpc = new RpcHandlerManager({ scopePrefix: MACHINE, encryptionMode: 'plain' });
    registration = registerExecutionRunRpcHandlers(rpc, {
      sessionId: null, machineId: MACHINE, serverId: SERVER, parentProvider: 'daemon.executionRuns', cwd: engine.cwd,
      runtimeAccountId: OWNER, sendAcp: async () => {},
      resolveExecutionRunProfileCatalog: async () => ({ profileCatalog, engineRegistry }),
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } }) }),
      onManagerCreated: created => { host = created; },
    });
  };
  const shutDown = async () => { registration?.dispose(); await host?.dispose(); host = null; };
  boot();
  try {
    await act({
      logins, daemon,
      as: accountId => (method, input) => rpc.invokeLocal(method, input, { rpcContext: { signal: new AbortController().signal, callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: OWNER, machineId: MACHINE, installationId: 'installation',
          role: accountId === OWNER ? 'manage' : 'use', encryptionMode: 'plain' },
        // What Home hands the computer for somebody who isn't its owner.
        ...(accountId === OWNER ? {} : { requesterSessionBootstrap: { credentials: { token: accountId, encryption: null }, allowNativeAccountCredentials: false,
          attribution: { serverId: SERVER, accountId, machineId: MACHINE, installationId: 'installation' }, isCurrent: async () => true } }) } }),
      async restart() { await shutDown(); boot(); },
    });
  } finally {
    await shutDown();
    await daemon.dispose();
  }
}
type Ask = (method: string, input: Record<string, unknown>) => Promise<unknown>;
type Computer = Readonly<{
  as(accountId: string): Ask;
  restart(): Promise<void>;
  logins: readonly (string | undefined)[];
  daemon: Awaited<ReturnType<typeof startClaudeModelPoolDaemon>>;
}>;

async function startRun(ask: Ask, engine: SimulatedEngine, connectedServices?: typeof claudeModelPoolBindings) {
  const started = await ask('execution.run.start', { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: engine.agentId },
    modelId: engine.model, instructions: 'Repair the build', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
    ioMode: 'request_response', ...(connectedServices ? { connectedServices } : {}) });
  const parsed = ExecutionRunStartResponseSchema.safeParse(started);
  if (!parsed.success) throw new Error(`The Run did not start: ${JSON.stringify(started)}`);
  return parsed.data.runId;
}
const readRun = async (ask: Ask, runId: string) => {
  const read = await ask('execution.run.get', { runId, includeStructured: true });
  const parsed = ExecutionRunGetResponseSchema.safeParse(read);
  if (!parsed.success) throw new Error(`The Run cannot be read: ${JSON.stringify(read)}`);
  return parsed.data;
};

/** Waits until Claude was asked this many times; a Run that ended instead shows why. */
const prompted = (ask: Ask, engine: SimulatedEngine, runId: string, times: number) => vi.waitFor(async () =>
  expect({ prompts: engine.vendor.prompts.length, error: (await readRun(ask, runId)).run.error }).toEqual({ prompts: times, error: undefined }), { timeout: 10_000 });

const turnResult = (run: Awaited<ReturnType<typeof readRun>>['run']) => run.inputTurns?.last?.result;

/** Starts a Run on the person's pool and lets the first login reach its limit; resolves once the work goes on. */
async function startAndHitLimit(computer: Computer, engine: SimulatedEngine, accountId: string) {
  const ask = computer.as(accountId);
  const { vendor } = engine;
  const runId = await startRun(ask, engine, claudeModelPoolBindings);
  await prompted(ask, engine, runId, 1);
  await vendor.say('Half the build is repaired');
  await vendor.replay!(recording.cases['the five-hour limit is used up'].frames);
  await prompted(ask, engine, runId, 2);
  // The other login takes up the same conversation; the task itself is not given twice.
  const [first, second] = vendor.prompts;
  expect(first).toMatchObject({ text: 'Repair the build', resumed: null });
  expect(second!.resumed).toBe(first!.conversation);
  expect(second!.text).not.toContain('Repair the build');
  expect(computer.daemon.readChanges(accountId)).toEqual(['backup']);
  expect(computer.logins).toEqual(['primary', 'backup'].map(login => computer.daemon.loginDirectory(accountId, login as 'primary' | 'backup')));
  expect((await readRun(ask, runId)).run.status).toBe('running');
  return { ask, runId };
}

/** As the App sends into a Run that is working. */
const sendWhileBusy = (ask: Ask, runId: string, delivery: 'steer_if_supported' | 'prompt' | 'interrupt') =>
  ask('execution.run.send', { runId, message: 'Also run the tests', delivery });

function replayPlainRateLimit(engine: SimulatedEngine) {
  const [, assistant, result] = recording.cases['the five-hour limit is used up'].frames;
  return engine.vendor.replay!([
    {
      ...assistant, api_error: undefined, api_error_params: undefined,
      message: { ...assistant?.message, content: [{ type: 'text', text: 'Too many requests' }] },
    },
    { ...result, api_error: undefined, result: 'Too many requests' },
  ]);
}

it.each([['Session', openSession], ['Run', openRun]] as const)('shows a plain 429 as too many requests in a %s', (_surface, open) =>
  withClaudeEngine(async engine => {
    const conversation = await open(engine, 'Repair the build');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await replayPlainRateLimit(engine);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringMatching(/too many requests/i) });
    } finally { await conversation.dispose(); }
  }));

it('schedules a plain 429 retry for the same login without consuming the backup login', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(OWNER);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await prompted(ask, engine, runId, 1);
    await replayPlainRateLimit(engine);
    await vi.waitFor(() => expect(computer.daemon.readRetry(OWNER, runId)).toMatchObject({ profileId: 'primary' }),
      { timeout: 5_000 });
    expect(computer.daemon.readChanges(OWNER)).toEqual([]);
  })), 60_000);

/** Lets Claude finish; the Run then has this one answer, wherever the person looks. */
async function finishWith(ask: Ask, engine: SimulatedEngine, runId: string, answer: string) {
  await engine.vendor.say(answer);
  await engine.vendor.finishTurn();
  expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'succeeded' });
  const { run, latestToolResult } = await readRun(ask, runId);
  expect(String(latestToolResult).split(answer)).toHaveLength(2);
  expect(turnResult(run)).toEqual({ kind: 'text', value: latestToolResult });
}

it('changes to the other login at a limit, gives its one result to the person who started it and can be reopened', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    await finishWith(ask, engine, runId, 'The build is repaired');
    const finished = await readRun(ask, runId);
    // Nobody else can read it, and it is still there after the computer restarted.
    expect(await computer.as(GUEST)('execution.run.get', { runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
    await computer.restart();
    expect((await readRun(ask, runId)).latestToolResult).toBe(finished.latestToolResult);

    expect(await ask('execution.run.send', { runId, message: 'What did you do?', resume: true, localInputId: 'question' })).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect(vendor.prompts[2]).toMatchObject({ text: 'What did you do?', resumed: vendor.prompts[0]!.conversation });
    // It goes on with the login that still has room.
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
    await finishWith(ask, engine, runId, 'I repaired the build');
  })), 60_000);

// What Claude received after the login changed decides, for each of the person's choices on its own.
it('adds a message to the running turn after the login changed', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const sent = sendWhileBusy(ask, runId, 'steer_if_supported');
    await vi.waitFor(() => expect(vendor.steers).toEqual(['Also run the tests']), { timeout: 5_000 });
    expect(await sent).toMatchObject({ ok: true });
    await finishWith(ask, engine, runId, 'The build is repaired and the tests pass');
    expect({ turns: vendor.prompts.length, stops: vendor.stops, logins: computer.logins.length }).toEqual({ turns: 2, stops: 0, logins: 2 });
  })), 60_000);

it('keeps a message for the next turn after the login changed when the person chose to wait', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const sent = sendWhileBusy(ask, runId, 'prompt');
    await vendor.say('The build is repaired');
    expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 2, steers: [], stops: 0 });
    await vendor.finishTurn();
    expect(await sent).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect(vendor.prompts[2]).toMatchObject({ text: 'Also run the tests', conversation: vendor.prompts[0]!.conversation });
    await finishWith(ask, engine, runId, 'The tests pass');
    expect({ steers: vendor.steers, stops: vendor.stops, logins: computer.logins.at(-1) })
      .toEqual({ steers: [], stops: 0, logins: computer.daemon.loginDirectory(OWNER, 'backup') });
  })), 60_000);

it('stops the turn and sends the message after the login changed when the person chose that', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    expect(await sendWhileBusy(ask, runId, 'interrupt')).toMatchObject({ ok: true });
    await prompted(ask, engine, runId, 3);
    expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 1 });
    expect(vendor.prompts[2]).toMatchObject({ text: expect.stringMatching(/Also run the tests$/), conversation: vendor.prompts[0]!.conversation });
    await finishWith(ask, engine, runId, 'The tests pass');
    expect(computer.logins.at(-1)).toBe(computer.daemon.loginDirectory(OWNER, 'backup'));
  })), 60_000);

it("gives a guest's result to the guest, not to the computer's owner", () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(GUEST);
    const runId = await startRun(ask, engine);
    await prompted(ask, engine, runId, 1);
    await finishWith(ask, engine, runId, 'The build is repaired');
    expect(await computer.as(OWNER)('execution.run.get', { runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
  })), 60_000);

// `captureExecutionRunConnectedServicesRunnerIdentity` gives a guest's own background Run no accounts; only a Workflow's Run gets them.
// Both cases change when Runs are Sessions (track CORE): the first shows today's exact end, the second what the guest should get.
it("refuses a guest's Run on the guest's own logins with a reason and never spends the owner's", () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const ask = computer.as(GUEST);
    const runId = await startRun(ask, engine, claudeModelPoolBindings);
    await vi.waitFor(async () => expect((await readRun(ask, runId)).run).toMatchObject({ status: 'failed',
      error: { code: 'connected_service_run_materialization_blocked', inputDispatch: 'not_attempted' } }), { timeout: 5_000 });
    expect({ prompts: engine.vendor.prompts, logins: computer.logins, changes: computer.daemon.readChanges(OWNER) }).toEqual({ prompts: [], logins: [], changes: [] });
  })), 60_000);

it.fails("goes on with the guest's own other login when a guest started it", () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { ask, runId } = await startAndHitLimit(computer, engine, GUEST);
    await finishWith(ask, engine, runId, 'The build is repaired');
    expect(computer.daemon.readChanges(OWNER)).toEqual([]);
    expect(await computer.as(OWNER)('execution.run.get', { runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
  })), 60_000);

it('ends for good when the person presses Stop after the login changed', () =>
  withClaudeEngine(engine => withComputer(engine, async computer => {
    const { vendor } = engine;
    const { ask, runId } = await startAndHitLimit(computer, engine, OWNER);
    const waiting = sendWhileBusy(ask, runId, 'steer_if_supported').catch(error => error);

    expect(await ask('execution.run.stop', { runId })).toMatchObject({ ok: true });
    await waiting;
    expect(await ask('execution.run.wait', { runId })).toMatchObject({ ok: true, status: 'cancelled' });
    const stopped = await readRun(ask, runId);
    // Claude still answers after the Stop.
    await vendor.say('The build is repaired').catch(() => undefined);
    await vendor.finishTurn().catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(await readRun(ask, runId)).toEqual(stopped);
    expect(JSON.stringify(stopped)).not.toContain('The build is repaired');
    expect(vendor.prompts).toHaveLength(2);
    expect(computer.logins).toHaveLength(2);
    expect(computer.daemon.readChanges(OWNER)).toEqual(['backup']);
  })), 60_000);
