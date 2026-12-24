// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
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

/** The process that runs this Session, once that computer has recorded which answer it is working on. */
async function readWorkingRunnerPid(homeDir: string, sessionId: string): Promise<number | null> {
  const directory = join(homeDir, 'tmp');
  for (const name of await readdir(directory, { recursive: true })) {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
    const marker = JSON.parse(await readFile(join(directory, name), 'utf8').catch(() => 'null')) as
      { happySessionId?: unknown; pid?: unknown; activeTurnId?: unknown } | null;
    if (marker?.happySessionId === sessionId && typeof marker.pid === 'number' && marker.pid > 1 && marker.activeTurnId) return marker.pid;
  }
  return null;
}

it("closes a guest's cut-off answer and ends their Workflow after somebody else's computer crashed", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-crash-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: { ...FEATURES,
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
  const machine = await fixture.enrollDaemon(owner, { env: { ...FEATURES, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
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
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
      approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
    const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    const [asked, step] = [`guest-asked-${randomUUID()}`, `guest-step-${randomUUID()}`];
    await act('session.message.send', { sessionId: session.sessionId, message: `${asked} ${LONG_ANSWER}`, reply: 'none' });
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
    const sessionIds = [session.sessionId, stepSessionId];

    const runnerPids: number[] = [];
    for (const sessionId of sessionIds) {
      await waitFor(async () => (await readSession(sessionId)).latestTurnStatus === 'in_progress'
        && await readWorkingRunnerPid(machine.homeDir, sessionId) !== null, { timeoutMs: 60_000, context: 'the Agent is answering' });
      runnerPids.push((await readWorkingRunnerPid(machine.homeDir, sessionId))!);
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
      .catch(async cause => { throw new Error(`The Workflow says ${await runState()}: ${await invocations()}`, { cause }); });
  });
}, 900_000);
