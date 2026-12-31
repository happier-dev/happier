import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_OPEN_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { readTrackedRunnerPid } from '../../src/testkit/providers/harness/daemonRunnerContinuity';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { repoRootDir } from '../../src/testkit/paths';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';

let fixture: TeamSetupFFixture | undefined;
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let accounts: Record<'plain' | 'e2ee', Account>;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;

const cliLaunchSpec = { command: process.execPath, args: [resolve(repoRootDir(), 'apps/cli/src/index.ts')],
  cwd: resolve(repoRootDir(), 'apps/cli') };

const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1' };

beforeAll(async () => {
  const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
    ?? (postgres = await startDatabaseWorkbenchPostgres()).homeDatabaseUrl;
  fixture = await startTeamSetupFFixture({ testDir: await mkdtemp(join(tmpdir(), 'workflow-placement-')),
    dbProvider: 'postgres', daemonAuthentication: 'existing-terminal',
    serverEnv: { ...features, DATABASE_URL: databaseUrl, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const e2ee = await fixture.createAccount('placement-encrypted');
  await fixture.claimHomeOwner(e2ee);
  const read = await e2ee.execute('home.governance.get', {});
  if (!read.ok) throw new Error(read.errorCode);
  const home = HomeGovernanceProjectionV1Schema.parse(read.result);
  const updated = await e2ee.execute('home.policy.set', {
    expectedRevision: home.policy.revision, confirmWidening: true,
    authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
  }, { presentUserConfirmation: { actionId: 'home.policy.set' } });
  if (!updated.ok) throw new Error(updated.errorCode);
  HomeGovernancePolicyProjectionV1Schema.parse(updated.result);
  accounts = { e2ee, plain: await fixture.createAccount('placement-plain', { encryptionMode: 'plain' }) };
}, 0);

async function enrollOwnComputers(fixture: TeamSetupFFixture, account: Account) {
  const original = await fixture.enrollDaemon(account, { cliLaunchSpec, env: features });
  const selected = await fixture.enrollDaemon({ ...account, name: `${account.name}-selected` }, { cliLaunchSpec, env: features });
  return { original, selected };
}

afterEach(async () => { await fixture?.stopDaemons(); }, 180_000);

afterAll(async () => {
  try { await fixture?.stop(); } finally { await postgres?.stop(); }
}, 0);

it('J6 starts a saved Workflow trigger on its selected Machine and retains that placement for its Session', async () => {
  if (!fixture) throw new Error('Fixture is unavailable');
  const account = accounts.e2ee;
  const { original, selected } = await enrollOwnComputers(fixture, account);
  await fixture.assertKnownGoodSessionControl(account, original);
  await fixture.assertKnownGoodSessionControl(account, selected);
  expect(selected.target.machineId).not.toBe(original.target.machineId);
  const authored = await account.execute('workflow.trigger.add', {
    project: { machineId: original.target.machineId, directory: selected.workspaceDir,
      sessionPlacement: { kind: 'machine', target: selected.target } },
    target: { kind: 'inline', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        conversation: { kind: 'fresh' }, permissionMode: 'read-only', terminal: { mode: 'plain' } },
      blocks: [{ kind: 'step', id: 'placed-session', inputMode: 'none',
        document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } },
    trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
  }, { presentUserConfirmation: { actionId: 'workflow.trigger.add' } });
  expect(authored.ok, JSON.stringify(authored)).toBe(true);
  if (!authored.ok) throw new Error(authored.errorCode);
  const { set } = WorkflowTriggerWriteResultV1Schema.parse(authored.result);
  const fired = await account.execute('workflow.trigger.run_now', { automationId: set.automationId },
    { presentUserConfirmation: { actionId: 'workflow.trigger.run_now' } });
  expect(fired.ok, JSON.stringify(fired)).toBe(true);
  if (!fired.ok) throw new Error(fired.errorCode);
  expect(AutomationV3RunMutationResponseSchema.parse(fired.result).run.automationId).toBe(set.automationId);
  let runId: string | undefined;
  await waitFor(async () => {
    const listed = await account.execute('workflow.run.list', { automationId: set.automationId });
    if (!listed.ok) throw new Error(listed.errorCode);
    const run = WorkflowRunListResultV1Schema.parse(listed.result).runs[0];
    if (!run) return false;
    expect(run.machineId).toBe(selected.target.machineId);
    runId = run.id;
    return true;
  }, { timeoutMs: 60_000, context: 'saved Workflow trigger Run publication' });
  if (!runId) throw new Error('Workflow Run is unavailable');
  const waited = await account.execute('workflow.run.wait', { runId, conditions: ['terminal'] });
  expect(waited.ok, JSON.stringify(waited)).toBe(true);
  if (!waited.ok) throw new Error(waited.errorCode);
  const terminal = WorkflowRunWaitResultV1Schema.parse(waited.result);
  const { state, errorCode, machineId, workflowCustodyState } = terminal.run;
  expect(terminal.observation, JSON.stringify({ state, errorCode, machineId, workflowCustodyState })).toBe('terminal');
  expect(state, JSON.stringify({ errorCode, machineId, workflowCustodyState })).toBe('succeeded');
  const retained = await account.execute('workflow.run.get', { runId });
  expect(retained.ok, JSON.stringify(retained)).toBe(true);
  if (!retained.ok) throw new Error(retained.errorCode);
  expect(WorkflowRunGetResultV1Schema.parse(retained.result).acceptedContext).toMatchObject({
    workspaceTarget: { sessionPlacement: { kind: 'machine', target: selected.target } },
  });
  const listed = await account.execute('workflow.run.invocations.list', { runId, includeContent: true });
  expect(listed.ok, JSON.stringify(listed)).toBe(true);
  if (!listed.ok) throw new Error(listed.errorCode);
  const placedStep = WorkflowInvocationListResultV1Schema.parse(listed.result).invocationDetails
    ?.find(row => row.progress.blockKind === 'step')?.progress;
  const execution = placedStep?.execution;
  expect(execution?.kind, placedStep?.reason?.code).toMatch(/^session(?:_ready)?$/);
  if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') throw new Error('Workflow Session did not start');
  expect(await account.readSessionMetadata(execution.sessionId)).toMatchObject({
    machineId: selected.target.machineId, path: selected.workspaceDir,
  });
});

describe.each(['e2ee', 'plain'] as const)('owned Session schedule (%s)', mode => {
  async function prepareComputers() {
    if (!fixture) throw new Error('Fixture is unavailable');
    const account = accounts[mode];
    const options = { cliLaunchSpec, env: features };
    const prefs = await account.execute('follow.preferences.set', {
      assigned: true, direct: false, team: false, group: false, runReportPolicy: { preset: 'everything' },
    });
    expect(prefs, JSON.stringify(prefs)).toMatchObject({ ok: true, result: { runReportPolicy: { preset: 'everything' } } });
    const original = await fixture.prepareSessionControl(account, options)();
    const execute = await fixture.resolveSessionControlExecute(account, original);
    const firstTurn = await execute('session.message.send', {
      sessionId: original.sessionControl.sessionId, message: 'Confirm the original chat is ready.', reply: 'wait',
    });
    expect(firstTurn, JSON.stringify(firstTurn)).toMatchObject({ ok: true, result: { status: 'replied',
      outcome: { kind: 'answer', text: expect.stringContaining('FAKE_CLAUDE_OK_') } } });
    const selected = await fixture.enrollDaemon({ ...account, name: `${account.name}-selected` }, options);
    await fixture.assertKnownGoodMachineControl(account, selected);
    expect(selected.target.machineId).not.toBe(original.target.machineId);
    const foreign = mode === 'e2ee' ? await fixture.enrollDaemon(accounts.plain, options) : undefined;
    if (foreign) await fixture.assertKnownGoodMachineControl(accounts.plain, foreign);
    return { account, original, selected, foreign, serverUrl: fixture.server.baseUrl };
  }
  let computers: Awaited<ReturnType<typeof prepareComputers>>;

  beforeAll(async () => { computers = await prepareComputers(); }, 0);

  it('runs a Session schedule at its selected Project while the original Machine is offline and reports on return', async () => {
    const { account, original, selected, foreign, serverUrl } = computers;
    const { sessionId } = original.sessionControl;
    const act = async (actionId: ActionId, input: unknown) => {
      const result = await account.execute(actionId, input, { presentUserConfirmation: { actionId }, defaultSessionId: sessionId });
      if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode} ${JSON.stringify(result.details)}`);
      return result.result;
    };

    const timezone = 'Pacific/Kiritimati';
    const minuteMs = 60_000;
    const scheduledFor = Math.ceil(Date.now() / minuteMs) * minuteMs + minuteMs;
    const localDue = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', day: 'numeric', month: 'numeric',
    }).formatToParts(scheduledFor).map(({ type, value }) => [type, value]));
    const schedule = { kind: 'cron', scheduleExpr: `${Number(localDue.minute)} ${Number(localDue.hour)} ${Number(localDue.day)} ${Number(localDue.month)} *`,
      everyMs: null, timezone };
    const overlapPolicy = 'queue_all';
    const lifetimeSession = { sessionId, onComplete: { kind: 'originating_session' } };
    const authored = {
      project: { machineId: selected.target.machineId, directory: selected.workspaceDir },
      target: { kind: 'inline', definition: { version: 1,
        inputs: [{ name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' } }],
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          conversation: { kind: 'fresh' }, permissionMode: 'read-only', terminal: { mode: 'plain' } },
        blocks: [{ kind: 'step', id: 'repeat-result', document: { text: 'Prepare the last month report.', references: [], attachments: [] },
          input: [{ kind: 'input', name: 'period' }], result: { kind: 'text' } }],
      } },
      trigger: { kind: 'schedule', enabled: true, overlapPolicy, schedule },
    };
    if (foreign) {
      const foreignSave = { ...authored, project: { machineId: foreign.target.machineId, directory: foreign.workspaceDir } };
      const context = { presentUserConfirmation: { actionId: 'workflow.trigger.add' as const }, defaultSessionId: sessionId };
      const refusedAccount = await account.execute('workflow.trigger.add', foreignSave, context);
      expect(refusedAccount.ok, JSON.stringify(refusedAccount)).toBe(false);
      if (refusedAccount.ok) throw new Error('Another Account’s Machine was accepted');
      const refusedScoped = await account.execute('workflow.trigger.add', { ...foreignSave, lifetimeSession }, context);
      expect(refusedScoped).toMatchObject({ ok: false, errorCode: refusedAccount.errorCode });
    }

    const { triggerId, set } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', { ...authored, lifetimeSession }));
    expect(set.scopeSessionId).toBe(sessionId);
    expect(set.triggers).toMatchObject([{ id: triggerId, schedule, overlapPolicy, nextRunAt: scheduledFor }]);

    const listRuns = async () => WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', {
      automationId: set.automationId, triggerId,
    })).runs;
    const reportEvents = async (runId: string, read = act) => {
      const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(await read('session.transcript.get', {
        sessionId, scope: 'main', includeEvents: true, includeRaw: true,
      }));
      return items.flatMap(item => {
        const row = TranscriptRawRecordV1Schema.safeParse(item.raw);
        if (!row.success || row.data.role !== 'agent') return [];
        const { content } = row.data;
        const event = content.type === 'event' ? content.data
          : content.type === 'acp' && content.data.type === 'event' ? content.data.data : undefined;
        if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'worker-update' || !('update' in event)) return [];
        const update = WorkerUpdateV1Schema.safeParse(event.update);
        return update.success && update.data.workerKind === 'workflow_run'
          && update.data.workerId === runId && update.data.ownerState === 'succeeded' ? [item.id] : [];
      });
    };
    const readOrigin = () => fetchSessionV2(serverUrl, account.auth.token, sessionId);
    const homeSeesComputer = async (active: boolean) => {
      const { status, data } = await fetchJson<Array<{ id: string; active?: boolean }>>(`${serverUrl}/v1/machines`, {
        headers: { Authorization: `Bearer ${account.auth.token}`,
          ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
      });
      return status === 200 && data.some(row => row.id === original.target.machineId && row.active === active);
    };
    const runnerPid = await readTrackedRunnerPid({ daemon: original.daemon.state, sessionId });
    let completed: ReturnType<typeof WorkflowRunWaitResultV1Schema.parse> | undefined;
    await original.restart(async () => {
      // Simulate the computer going offline without changing the person's chat settings.
      process.kill(runnerPid, 'SIGKILL');
      expect(Date.now()).toBeLessThan(scheduledFor);
      await waitFor(async () => (await listRuns()).length > 0, {
        timeoutMs: 180_000, context: 'the scheduled Run is published while the origin Machine is offline', failFast: true,
      });
      const [run] = await listRuns();
      if (!run) throw new Error('The schedule did not publish its Run');
      completed = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
        runId: run.id, conditions: ['terminal', 'attention'], timeoutSeconds: 120,
      }));
      expect(completed, JSON.stringify(completed.run)).toMatchObject({
        observation: 'terminal', run: { machineId: selected.target.machineId, state: 'succeeded', automationScopeSessionId: sessionId,
          origin: { kind: 'automation', automationId: set.automationId, originSessionId: sessionId,
            cause: { kind: 'trigger', triggerKind: 'schedule', triggerId, evidence: { scheduledFor } } } },
      });
      expect(await reportEvents(run.id)).toEqual([]);
      await waitFor(async () => !(await readOrigin()).active, {
        timeoutMs: 60_000, context: 'Home sees the original Session go offline', failFast: true,
      });
    });
    if (!completed) throw new Error('The Run did not complete while the origin Machine was offline');
    const { id: runId, revision: completedRevision } = completed.run;
    const readRun = async () => WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    expect((await readRun()).acceptedContext).toMatchObject({
      machineId: selected.target.machineId, inputs: { period: previousCalendarMonth(scheduledFor, timezone) },
    });
    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
    const step = history.invocationDetails?.find(row => row.progress.blockKind === 'step')?.progress.execution;
    if (step?.kind !== 'session' && step?.kind !== 'session_ready') throw new Error('The Workflow did not start a fresh Session');
    expect(await account.readSessionMetadata(step.sessionId)).toMatchObject({
      machineId: selected.target.machineId, path: selected.workspaceDir,
    });

    await waitFor(() => homeSeesComputer(true), {
      timeoutMs: 60_000, context: 'Home sees the original computer reconnect', failFast: true,
    });
    const enrolled = await account.actionsFromEnrolledCli(original);
    const resumed = await enrolled.execute(SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
    if (!resumed.ok && resumed.errorCode !== 'action_outcome_unknown') {
      throw new Error(`The original chat could not reopen: ${JSON.stringify(resumed)}`);
    }
    // A lost daemon reply leaves the open unconfirmed. The report receipt proves the runner came back.
    await waitFor(async () => {
      const { run } = await readRun();
      return run.originDeliveryAckRevision !== null && run.originDeliveryAckRevision >= completedRevision;
    }, { timeoutMs: 120_000, context: resumed.ok ? 'the original Machine acknowledges the scheduled report'
      : 'the original Machine acknowledges the scheduled report after its reopen reply was lost', failFast: true });
    const reports = await reportEvents(runId);
    expect(reports).toHaveLength(1);
    const reader = await account.actionsFromAccountCli();
    expect(await reportEvents(runId, async (id, input) => {
      const response = await reader.execute(id, input, { defaultSessionId: sessionId });
      if (!response.ok) throw new Error(`${id} refused: ${response.errorCode}`);
      return response.result;
    })).toEqual(reports);

    const listSchedules = async () => WorkflowTriggerListResultV1Schema.parse(await act('workflow.trigger.list', {
      lifetimeSession: { sessionId },
    })).sets;
    const [before] = await listSchedules();
    expect(before).toMatchObject({ automationId: set.automationId, context: { onComplete: { kind: 'originating_session' } } });
    if (!before) throw new Error('The saved schedule is missing');
    const originProject = { machineId: original.target.machineId, directory: original.workspaceDir };
    const reset = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.update', {
      automationId: set.automationId, triggerId, expectedRevision: before.revision, patch: {
        project: originProject,
        target: { ...authored.target, definition: { ...authored.target.definition,
          defaults: { ...authored.target.definition.defaults, conversation: { kind: 'origin_session' } },
        } },
        onComplete: null,
      },
    }));
    expect(reset).toMatchObject({ triggerId, set: { automationId: set.automationId, project: originProject } });
    expect(reset.set).not.toHaveProperty('context.onComplete');
    const saved = await listSchedules();
    expect(saved).toMatchObject([{ automationId: set.automationId, project: originProject, triggers: [{ id: triggerId }] }]);
    expect(saved[0]).not.toHaveProperty('context.onComplete');
    expect(await reportEvents(runId)).toEqual(reports);
  }, 420_000);
});
