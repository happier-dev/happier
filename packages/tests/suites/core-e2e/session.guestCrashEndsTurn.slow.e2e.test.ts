
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const FEATURES = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
/** The fake Agent goes on answering for many minutes. */
const LONG_ANSWER = 'lsl 400 20 100';
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, actionId: ActionId, input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

/** The process that runs this Session; `working` waits until that computer has recorded which answer it is working on. */
async function readRunnerPid(homeDir: string, sessionId: string, working: boolean): Promise<number | null> {
  const directory = join(homeDir, 'tmp');
  for (const name of await readdir(directory, { recursive: true })) {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
    const marker = JSON.parse(await readFile(join(directory, name), 'utf8').catch(() => 'null')) as
      { happySessionId?: unknown; pid?: unknown; activeTurnId?: unknown } | null;
    if (marker?.happySessionId === sessionId && typeof marker.pid === 'number' && marker.pid > 1
      && (!working || marker.activeTurnId)) return marker.pid;
  }
  return null;
}

/** What the computer wrote last, so a refusal in this test says why. */
async function daemonLogTail(homeDir: string, about = /./u): Promise<string> {
  const directory = join(homeDir, 'logs');
  const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.log'));
  const lines = await Promise.all(names.map(async name => (await readFile(join(directory, name), 'utf8').catch(() => '')).split('\n')
    .filter(line => about.test(line)).slice(-80).map(line => `${name}: ${line.slice(0, 400)}`)));
  return lines.flat().join('\n');
}

/** A computer whose owner lets a Team member work on it. */
async function sharedComputer(daemonEnv: Readonly<Record<string, string>> = {}) {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-crash-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: { ...FEATURES,
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, ...daemonEnv, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
  return { fixture, owner, guest, agent, machine };
}

async function startSession(execute: Person['executeAsPerson'], machine: Awaited<ReturnType<typeof sharedComputer>>['machine']) {
  const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
    approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
  const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
  if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
  return session.sessionId;
}

it("closes a guest's cut-off answer and ends their Workflow after somebody else's computer crashed", async () => {
  const { fixture, guest, agent, machine } = await sharedComputer();
  const { machineId } = machine.target;
  const onMachine = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } } as const;
  const readSession = (sessionId: string) => fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId);

  await guest.withPersonActionClient(async execute => {
    const act = async (actionId: ActionId, input: unknown, context: Parameters<typeof execute>[2] = {}) => {
      const settled = await execute(actionId, input, context);
      if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
      return settled.result;
    };
    const sessionId = await startSession(execute, machine);
    const [asked, step] = [`guest-asked-${randomUUID()}`, `guest-step-${randomUUID()}`];
    await act('session.message.send', { sessionId, message: `${asked} ${LONG_ANSWER}`, reply: 'none' });
    const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', { runId: randomUUID(),
      executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: { version: 1, inputs: [],
        defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{ kind: 'step', id: 'ask', input: [], result: { kind: 'text' },
          document: { text: `${step} ${LONG_ANSWER}`, references: [], attachments: [] }, execution: { conversation: { kind: 'fresh' } } }] } } }, onMachine));
    const invocations = async () => JSON.stringify(await act('workflow.run.invocations.list', { runId: run.id, includeContent: true }, onMachine));
    for (const text of [asked, step]) {
      await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)).catch(async cause => {
        throw new Error(`The Agent never got ${text}: ${await invocations()}`, { cause });
      });
    }
    const stepSessionId = /"sessionId":"([^"]+)"/u.exec(await invocations())?.[1];
    if (!stepSessionId) throw new Error(`The step has no Session: ${await invocations()}`);
    const sessionIds = [sessionId, stepSessionId];

    const runnerPids: number[] = [];
    for (const sessionId of sessionIds) {
      await waitFor(async () => (await readSession(sessionId)).latestTurnStatus === 'in_progress'
        && await readRunnerPid(machine.homeDir, sessionId, true) !== null, { timeoutMs: 60_000, context: 'the Agent is answering' });
      runnerPids.push((await readRunnerPid(machine.homeDir, sessionId, true))!);
    }
    await machine.restart(async () => { for (const pid of runnerPids) process.kill(pid, 'SIGKILL'); });

    for (const sessionId of sessionIds) {
      await waitFor(async () => (await readSession(sessionId)).latestTurnStatus !== 'in_progress',
        { timeoutMs: 90_000, context: `the cut-off answer in ${sessionId === stepSessionId ? "the step's Session" : 'the Session'} is closed` });
      expect(await readSession(sessionId)).toMatchObject({ latestTurnStatus: 'failed', lastRuntimeIssue: { code: 'session_host_lost' } });
    }
    // The computer owner's own Workflow says the same after such a crash: Interrupted, start fresh.
    const runState = async () => WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, onMachine)).run.state;
    await waitFor(async () => await runState() === 'interrupted', { timeoutMs: 90_000, context: 'the Workflow says Interrupted' })
      .catch(async cause => { throw new Error(`The Workflow says ${await runState()}: ${await invocations()}\n${await daemonLogTail(machine.homeDir, /workflow|requester/iu)}`, { cause }); });
  });
}, 900_000);

/** The Agent had the message, and its process died before the Home knew: only the person can say whether to ask again. */
it.each([
  { after: 'the computer starts the Agent again by itself', respawn: '1' },
  { after: 'nothing starts the Agent again', respawn: '0' },
])('asks the person about a message whose Agent died in the first second, and goes on after their choice: $after', async ({ respawn }) => {
  const { fixture, owner, guest, agent, machine } = await sharedComputer({ HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: respawn });
  const received = async (text: string) => (await readFile(agent.logPath, 'utf8')).split('\n')
    .filter(line => line.includes('sdk_stdin') && line.includes(text)).length;
  for (const [who, person] of [['guest', guest], ['owner', owner]] as const) {
    await person.withPersonActionClient(async execute => {
      const act = async (actionId: ActionId, input: unknown) => {
        const settled = await execute(actionId, input);
        if (!settled.ok) throw new Error(`${who}: ${actionId} refused: ${JSON.stringify(settled)}\n${await daemonLogTail(machine.homeDir)}`);
      };
      const sessionId = await startSession(execute, machine);
      const read = async () => {
        const row = await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId);
        const waiting = (await listPendingQueueV2({ baseUrl: fixture.server.baseUrl, token: person.auth.token, sessionId })).data.pending ?? [];
        return { row, waiting, told: `${who}: ${JSON.stringify([row.active, row.latestTurnStatus, row.lastRuntimeIssue, row.pendingBlockedCount, waiting])}` };
      };
      const eventually = async (context: string, done: () => Promise<boolean>) => await waitFor(done, { timeoutMs: 120_000, context })
        .catch(async cause => { throw new Error(`${context}: ${(await read()).told}`, { cause }); });
      const say = async (text: string) => await act('session.message.send', { sessionId, message: text, reply: 'none' });
      const [ready, cutOff, waiting] = ['ready', 'cut-off', 'waiting'].map(name => `${who}-${name}-${randomUUID()}`) as [string, string, string];
      await say(ready);
      await eventually('the first answer is complete', async () => await received(ready) === 1 && (await read()).row.latestTurnStatus === 'completed');
      const pid = await readRunnerPid(machine.homeDir, sessionId, false);
      expect(pid).not.toBeNull();
      await say(cutOff);
      await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(cutOff), { pollMs: 5 });
      process.kill(pid!, 'SIGKILL');
      await say(waiting);

      await eventually('the person is asked about the cut-off message', async () => (await read()).row.pendingBlockedCount === 1);
      const { waiting: rows, told } = await read();
      const asked = rows.find(row => JSON.stringify(row).includes('delivery_outcome_uncertain'));
      if (!asked) throw new Error(`No message waits for a choice: ${told}`);
      expect([await received(cutOff), await received(waiting)], told).toEqual([1, 0]);

      await act('session.pending.sendAsNew', { sessionId, localId: asked.localId });
      await eventually('both messages reach the Agent', async () => await received(cutOff) === 2 && await received(waiting) === 1);
      await eventually('nothing waits any more', async () => (await read()).waiting.length === 0 && (await read()).row.latestTurnStatus === 'completed');
    });
  }
}, 900_000);
