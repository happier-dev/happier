import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { connectUiPersonActionClient, installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { evaluateWorkflowGoalV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';
import { WorkflowAddressedReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { HomeRetentionDryRunResultV1Schema } from '@happier-dev/protocol/home/governance';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionGetResultV1Schema, WorkflowDefinitionListResultV1Schema,
  WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunCancelResultV1Schema, WorkflowRunGetResultV1Schema,
  WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { resolveSessionAgentPickerSelectionFields } from '../../../../apps/ui/sources/components/sessions/agentPicker/sessionAgentPickerSelectionFields';
import { SessionHeaderRunningProgramsPill } from '../../../../apps/ui/sources/components/sessions/localServices/SessionHeaderRunningProgramsPill';
import { SessionRunningProgramRow } from '../../../../apps/ui/sources/components/sessions/localServices/SessionRunningProgramsPill';
import { renderMountedCurrentUiContext } from '../../../../apps/ui/sources/dev/testkit/harness/mountedCurrentUiContext';
import { waitForTestEvent } from '../../../../apps/ui/sources/dev/testkit/hooks/waitForTestEvent';
import { listAutomationDefinitionRuns } from '../../../../apps/ui/sources/sync/api/automations/apiAutomationRuns';
import { getAutomationDefinition, getAutomationRunDetail } from '../../../../apps/ui/sources/sync/api/automations/apiAutomations';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '../../../../apps/ui/sources/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '../../../../apps/ui/sources/sync/domains/workflows/workflowEditorDraft';
import { createWorkflowRunListRowRoute, readWorkflowRunTarget } from '../../../../apps/ui/sources/sync/domains/workflows/workflowRunRoute';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { bindSessionMcpAgent, settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { connectStdioMcp, parseToolJson } from '../../src/testkit/externalMcp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { waitFor } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { createRunDirs } from '../../src/testkit/runDir';

// Every mutation enters the same UI Action executor used by a present person.
// The fixture owns its SQLite database and daemon; shared QA is never used.
describe('FIN saved Workflow journeys through UI Actions and a real daemon', () => {
  type Fixture = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
  const run = createRunDirs({ runLabel: 'fin-command-journeys' });
  let fixture: Fixture | undefined;
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  let account: Awaited<ReturnType<Fixture['createAccount']>>;
  let machine: Awaited<ReturnType<Fixture['enrollDaemon']>>;
  async function startFixture(daemonEnv: Readonly<Record<string, string>> = {}) {
    fixture = await startProjectDaemonFixture({ testDir: run.testDir(randomUUID()),
      dbProvider: 'sqlite',
      serverEnv: { ...process.env,
        HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_LOCAL_SERVICES_ACTIONS_TERMINATE__ENABLED: '1' } });
    account = await fixture.createAccount('FIN author');
    await fixture.claimHomeOwner(account);
    machine = await fixture.enrollDaemon(account, { env: { ...process.env,
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', ...daemonEnv } });
    ui = await connectUiPersonActionClient({ serverUrl: fixture!.actionServerApiUrl,
      accountSecret: account.auth.accountSigningSeed });
    // enrollDaemon already waits for the daemon owner's control-ready signal.
    await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machine.target.machineId),
      { context: 'FIN mounted UI observes the enrolled daemon' });
  }
  afterEach(async () => {
    try { await ui?.close(); }
    finally { ui = undefined; await fixture?.stop(); fixture = undefined; }
  });

  function itWithDaemon(name: string, journey: () => Promise<void>) {
    it(name, async () => {
      // Home startup and terminal enrollment share the slow journey's budget.
      await startFixture();
      await journey();
    });
  }

  async function act(actionId: ActionId, input: unknown, scope: 'machine-project' | 'account' | typeof machine = 'machine-project') {
    if (!ui || !fixture) throw new Error('FIN Action client did not start');
    const target = scope === 'machine-project' ? machine : scope;
    const result = await ui.executeConfirmed(actionId, input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID(),
      ...(target !== 'account' ? {
        externalActionTarget: { kind: 'machine', machineId: target.target.machineId,
          project: { machineId: target.target.machineId, directory: target.workspaceDir } },
      } : {}),
    });
    expect(result.ok, `${actionId}: ${JSON.stringify(result)}`).toBe(true);
    if (!result.ok) throw new Error(`${actionId}: ${result.errorCode}`);
    return result.result;
  }
  const command = (text: string) => ({ version: 1, blocks: [
    { kind: 'action', id: 'command', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: text } } },
  ] });
  async function save(title: string, text: string) {
    return WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title }, definition: command(text),
    }));
  }

  async function approveHeldAction(runId: string, blockId: string, scope?: typeof machine) {
    expect(await act('workflow.run.wait', { runId, conditions: ['attention'] }, scope))
      .toMatchObject({ observation: 'needs_attention', run: { id: runId } });
    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }, scope));
    const invocation = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === blockId);
    if (!invocation || invocation.index.lifecycle !== 'waiting_for_approval' || invocation.progress.execution?.kind !== 'action') {
      throw new Error(`The step ${blockId} has no retained approval`);
    }
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(invocation.progress.execution.output);
    await act('approval.request.decide', { artifactId, decision: 'approve' }, scope);
  }

  itWithDaemon('WAITDATE settles a date already past and reopens its skipped occurrence', async () => {
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), source: { kind: 'inline', definition: { version: 1, blocks: [
        { kind: 'wait', id: 'dated-wait', waitEndsAt: new Date(Date.now() - 60_000).toISOString(),
          document: { text: 'Private question', references: [], attachments: [] } },
        { kind: 'wait', id: 'continued', dateOnly: true, waitEndsAt: new Date(0).toISOString(),
          document: { text: 'Reached the next step', references: [], attachments: [] } },
      ] } },
    }));
    expect(await act('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    const reopened = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list',
      { runId, includeContent: true }, 'account'));
    expect(reopened.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'dated-wait'))
      .toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_expired' } } });
    expect(reopened.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'continued'))
      .toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_date_reached' } } });
  });

  it.each(['before', 'after'] as const)('WAITDATE recovers a parked date-only wait with Home restarted %s the date', async (restart) => {
    await startFixture();
    const home = fixture!;
    // The restart-before case includes a cold Home boot on the worker.
    const deadlineDelayMs = restart === 'before' ? 150_000 : 45_000;
    const deadline = Date.now() + deadlineDelayMs;
    const privateText = 'Private reading';
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), source: { kind: 'inline', definition: { version: 1, blocks: [
        { kind: 'wait', id: 'reading-date', dateOnly: true, waitEndsAt: new Date(deadline).toISOString(),
          document: { text: privateText, references: [], attachments: [] } },
      ] } },
    }));
    const history = () => act('workflow.run.invocations.list', { runId, includeContent: true }, 'account')
      .then(value => WorkflowInvocationListResultV1Schema.parse(value));
    const hold = () => act('workflow.run.get', { runId }, 'account').then(value => WorkflowRunGetResultV1Schema.parse(value));
    await waitFor(async () => (await hold()).run.state === 'waiting_for_review', { context: 'Run released the Machine' });
    expect((await hold()).run.attentionRequired).not.toBe(true);
    const before = (await history()).invocationDetails?.find(row => row.progress.invocationPath.blockId === 'reading-date');
    if (!before) throw new Error('The App did not reopen the parked date wait');
    expect(before).toMatchObject({ index: { lifecycle: 'waiting_for_review', waitDateOnly: true },
      progress: { input: { document: { text: privateText } }, wait: { dateOnly: true, waitEndsAt: new Date(deadline).toISOString() } } });
    const invocationId = before.index.id;
    function readHomeWait() {
      const storage = new DatabaseSync(join(home.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
      try {
        return storage.prepare('SELECT lifecycle, waitEndsAt, contentEnvelope FROM WorkflowRunInvocation WHERE id = ?').get(invocationId);
      } finally { storage.close(); }
    }
    const parked = readHomeWait();
    if (!parked || typeof parked.contentEnvelope !== 'string'
      || (typeof parked.waitEndsAt !== 'number' && typeof parked.waitEndsAt !== 'string')) {
      throw new Error('Home did not persist the date and its sealed wait content');
    }
    expect(parked.lifecycle).toBe('waiting_for_review');
    expect(new Date(parked.waitEndsAt).toISOString()).toBe(new Date(deadline).toISOString());
    expect(parseWorkflowStoredContentEnvelopeV1(parked.contentEnvelope)).toMatchObject({ t: 'encrypted' });
    expect(parked.contentEnvelope).not.toContain(privateText);
    await machine.daemon.stop();
    await ui!.close();
    ui = undefined;
    await home.restartHome(restart === 'after' ? async () => {
      await waitFor(() => Date.now() >= deadline, { timeoutMs: deadlineDelayMs, context: 'date passes while Home is off' });
    } : undefined);
    expect(Date.now() < deadline).toBe(restart === 'before');
    // Keep the App and Machine offline while Home settles, including after boot.
    if (restart === 'before') {
      await waitFor(() => Date.now() >= deadline, { timeoutMs: deadlineDelayMs, context: 'date passes with Home running' });
    }
    await waitFor(() => readHomeWait()?.lifecycle === 'skipped', { context: 'Home settled the unopened wait' });
    ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: account.auth.accountSigningSeed });
    await waitFor(() => ui!.isAccountReady(), { context: 'reopened App observes Home' });
    await waitFor(async () => (await hold()).run.state === 'queued', { context: 'Home released the Run on its own' });
    expect((await history()).invocationDetails?.find(row => row.index.id === invocationId))
      .toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_date_reached' } } });
    expect(readHomeWait()).toEqual({ ...parked, lifecycle: 'skipped' });
    await machine.restart();
    expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
  });

  itWithDaemon('J2 saves a blank draft with the selected Agent and no native mode, then reopens and edits it', async () => {
    const title = 'Agent default mode';
    const blank = createWorkflowEditorDraft({ draftId: randomUUID(), name: title });
    const [step] = blank.blocks;
    if (step?.kind !== 'step') throw new Error('The blank draft did not open with an Agent step');
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const modelId = 'claude-sonnet-4-6';
    const fields = resolveSessionAgentPickerSelectionFields({ agentTarget, updatedAt: Date.now(),
      selection: { modelId, sessionModeId: '', configOverrides: {} } });
    const text = 'Answer with the current project name.';
    const draft = { ...blank, blocks: [{ ...step, document: { ...step.document, text }, execution: { agentTarget, ...fields } }] };
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title }, definition: buildWorkflowDefinitionCandidate(draft),
    }));

    const library = WorkflowDefinitionListResultV1Schema.parse(await act('workflow.definition.list', {}));
    const row = library.definitions.find(entry => entry.metadata?.title === title);
    expect(row?.definitionId).toBe(saved.definitionId);
    if (!row) throw new Error('The saved Workflow is missing from the Library');
    const opened = WorkflowDefinitionGetResultV1Schema.parse(await act('workflow.definition.get', { definitionId: row.definitionId }));
    expect(opened.definition.blocks).toMatchObject([{ kind: 'step', document: { text }, execution: {
      agentTarget, modelSelection: { ref: { modelId } }, acpSessionModeId: null,
    } }]);

    const renamed = buildWorkflowEditorDraftFromDefinition({ draftId: randomUUID(), name: `${title} edited`, definition: opened.definition });
    const updated = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.update', {
      definitionId: row.definitionId, expectedRevision: opened.revision,
      metadata: { title: renamed.name }, definition: buildWorkflowDefinitionCandidate(renamed),
    }));
    const reopened = WorkflowDefinitionGetResultV1Schema.parse(await act('workflow.definition.get', { definitionId: row.definitionId }));
    expect(reopened).toMatchObject({ definitionId: saved.definitionId, revision: updated.revision,
      metadata: { title: renamed.name }, definition: opened.definition });
    expect(reopened.revision).not.toEqual(opened.revision);
  });

  itWithDaemon('J4 retains a missed occurrence while the Machine is offline and opens that exact History row', async () => {
    if (!ui || !fixture) throw new Error('FIN Action client did not start');
    const { actionServerApiUrl } = fixture;
    const { serverId } = ui;
    const requestContext = { serverId, request: (path: string, init?: RequestInit) => fetch(new URL(path, actionServerApiUrl), init) };
    const saved = await save('Offline schedule', 'echo FIN-J4');
    const scheduledAt = Date.now() + 60_000;
    const trigger = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
      workflow: saved.definitionId, project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }));
    const { triggerId, set: { automationId } } = trigger;
    expect(trigger.set).toMatchObject({ enabled: true, triggers: [{ id: triggerId, enabled: true, nextRunAt: scheduledAt }] });
    if (!triggerId) throw new Error('Save did not return the schedule trigger identity');
    await machine.daemon.stop();
    await waitFor(() => ui!.isMachineActive(machine.target.machineId) === false, { context: 'the Home reports the Machine offline' });

    let history: ReturnType<typeof WorkflowRunListResultV1Schema.parse> | undefined;
    try {
      await waitFor(async () => {
        history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { triggerId }, 'account'));
        return history.runs.length > 0;
      }, { context: 'the real scheduler retains the offline occurrence', intervalMs: 1_000, timeoutMs: 130_000, failFast: true });
    } catch (cause) {
      const [definition, occurrences] = await Promise.all([
        getAutomationDefinition(account.uiCredentials, automationId, requestContext),
        listAutomationDefinitionRuns({ automationId, credentials: account.uiCredentials, requestContext }),
      ]);
      const schedule = definition.triggers.find(row => row.id === triggerId);
      throw new Error(`Trigger History did not return a row: ${JSON.stringify({
        enabled: definition.enabled, schedule: schedule?.kind === 'schedule' ? schedule.nextRunAt : schedule?.kind,
        occurrences: occurrences.runs.map(({ id, state, errorCode }) => ({ id, state, errorCode })),
      })}`, { cause });
    }
    if (!history) throw new Error('Trigger History was not read');
    expect(history.runs.map(row => row.state)).toEqual(['missed']);
    const [row] = history.runs;
    if (!row) throw new Error('The missed History row is unavailable');
    const viewerAccountId = readAccountIdFromToken(account.credentials.token);
    if (!viewerAccountId) throw new Error('History viewer Account identity unavailable');
    const route = new URL(createWorkflowRunListRowRoute({ id: row.id, summary: row, automation: null }, serverId, viewerAccountId), actionServerApiUrl);
    expect(route.searchParams.get('serverId')).toBe(serverId);
    const target = readWorkflowRunTarget({ ...Object.fromEntries(route.searchParams), runId: decodeURIComponent(route.pathname.split('/').at(-1)!) });
    expect(target).toEqual({ kind: 'occurrence', automationId: trigger.set.automationId, runId: row.id });
    if (target?.kind !== 'occurrence') throw new Error('History did not open the occurrence reader');

    const detail = await getAutomationRunDetail(account.uiCredentials, target.automationId, target.runId, requestContext);
    expect(detail).toMatchObject({ id: row.id, automationId: trigger.set.automationId, triggerId: trigger.triggerId,
      state: 'missed', dueAt: scheduledAt, startedAt: null, producedSessionId: null, errorCode: 'machine_offline' });
  });

  itWithDaemon('settles two consecutive scheduled occurrences with code_step_failed', async () => {
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Failing nightly report' },
      definition: { version: 1, blocks: [
        { kind: 'code', id: 'report', input: [], code: 'throw new Error("Cannot produce nightly report");' },
      ] },
    }));
    const { triggerId } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
      workflow: saved.definitionId, project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'interval', everyMs: 30_000, timezone: null, scheduleExpr: null } },
    }));
    if (!triggerId) throw new Error('Schedule identity unavailable');

    const readHistory = async () => WorkflowRunListResultV1Schema.parse(
      await act('workflow.run.list', { triggerId }, 'account'),
    ).runs;
    for (const count of [1, 2]) {
      let settled: Awaited<ReturnType<typeof readHistory>> = [];
      await waitFor(async () => {
        settled = (await readHistory()).filter(run => run.state === 'failed' || run.state === 'interrupted');
        return settled.length >= count;
      }, { context: `scheduled Code occurrence ${count} settles`, intervalMs: 1_000, timeoutMs: 120_000, failFast: true });
      expect(settled.slice(0, count)).toMatchObject(Array.from({ length: count }, () => ({
        state: 'failed', errorCode: 'code_step_failed',
      })));
    }
  });

  itWithDaemon('J3 Save a command → Start as the person → open its accepted content', async () => {
    const saved = await save('Fresh command', 'echo FIN-start');
    const started = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
      executionTarget: { kind: 'session' },
    }));
    const opened = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: started.run.id }));
    expect(opened.authoredDefinition).toEqual(saved.definition);
    expect(opened.run.machineId).toBe(machine.target.machineId);
    const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { sourceArtifactId: saved.definitionId }));
    expect(history.runs.map(run => run.id)).toContain(started.run.id);

    const launch = await resolveCliTestLaunchSpec({ testDir: run.testDir('external-mcp'), env: process.env },
      { preferSourceEntrypoint: true, skipSharedDepsBuild: true });
    try {
      const { client } = await connectStdioMcp({ command: launch.command, args: [...launch.args, 'mcp', 'serve'],
        cwd: launch.cwd, env: { ...process.env, ...launch.env, CI: '1',
          HAPPIER_HOME_DIR: machine.homeDir, HAPPIER_SERVER_URL: fixture!.actionServerApiUrl } });
      try {
        const reply = await client.callTool({ name: 'action_execute', arguments: {
          actionId: 'workflow.run.get', input: { runId: started.run.id },
        } });
        expect(reply.isError).not.toBe(true);
        const external = WorkflowRunGetResultV1Schema.parse(parseToolJson(reply));
        expect(external.run).toMatchObject({ id: started.run.id, machineId: machine.target.machineId });
        expect(external.authoredDefinition).toEqual(saved.definition);
        expect(external.definition).toEqual(opened.definition);
        expect(external.acceptedContext).toEqual(opened.acceptedContext);
      } finally {
        await client.close();
      }
    } finally {
      await launch.cleanup?.();
    }
  });

  itWithDaemon('evaluates a reopened Workflow reading reported by the selected worker Script', async () => {
    const worker = await fixture!.enrollDaemon(account, { env: { ...process.env,
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    await waitFor(() => ui!.isMachineActive(worker.target.machineId), { context: 'UI observes the Script worker' });
    const period = { from: Date.UTC(2026, 11, 1), to: Date.UTC(2026, 11, 2) };
    const prepareBenchmark = async (directory: string, value: number) => {
      await initGitRepo({ repoDir: directory });
      await mkdir(join(directory, '.happier'), { recursive: true });
      await writeFile(join(directory, '.happier/project.json'), JSON.stringify({ version: 1, scripts: {
        benchmark: { source: { kind: 'command', command: 'cat benchmark-reading.json > "$HAPPIER_SCRIPT_REPORT_PATH"' },
          report: { kind: 'reading' } },
      } }));
      await writeFile(join(directory, 'benchmark-reading.json'), JSON.stringify({
        kind: 'value', measure: 'latency', unit: 's', subject: 'checkout', period, value, coverage: 'complete',
        samples: { observed: 34, expected: 34 },
      }));
      execGit(directory, ['add', '.happier/project.json', 'benchmark-reading.json']);
      execGit(directory, ['commit', '-m', 'Benchmark fixture']);
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
    };
    const [primaryRevision, workerRevision] = await Promise.all([
      prepareBenchmark(machine.workspaceDir, 1),
      prepareBenchmark(worker.workspaceDir, 3),
    ]);
    expect(workerRevision).not.toBe(primaryRevision);

    const opened = OpenProjectResultV1Schema.parse(await act('projects.open', {
      ...worker.target, source: { kind: 'folder', path: worker.workspaceDir }, materialization: { kind: 'attach' },
    }, 'account'));
    if (opened.kind !== 'opened') throw new Error(`The worker Project did not open: ${opened.kind}`);
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Measure worker checkout latency' },
      definition: { version: 1, blocks: [{ kind: 'action', id: 'benchmark', actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, report: { kind: 'reading' },
        input: {
          workspace: { kind: 'literal', value: opened.workspace },
          selection: { kind: 'literal', value: { kind: 'named', name: 'benchmark' } },
        },
      }], finalOutput: { kind: 'result', producer: { blockId: 'benchmark', scope: { kind: 'current' } }, path: ['reading'] } },
    }, worker));
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' },
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
    }, worker));
    const result = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId, conditions: ['terminal', 'attention'],
    }, worker));
    if (result.observation === 'needs_attention') {
      await approveHeldAction(runId, 'benchmark', worker);
    }
    expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }, worker))
      .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded', machineId: worker.target.machineId } });

    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }, worker));
    const attempt = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'benchmark');
    if (!attempt) throw new Error('The saved Workflow has no benchmark invocation');
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', {
      runId, invocationId: attempt.index.id,
    }, worker));
    const addressed = WorkflowAddressedReadingV1Schema.parse(invocation.progress.reading);
    if (!('revision' in addressed.source)) throw new Error('Expected the command execution source');
    const address = { runId, invocationRecordId: invocation.index.id, invocationAttempt: invocation.index.attempt };
    expect(addressed).toMatchObject({
      reading: { kind: 'value', value: 3, period, coverage: 'complete', samples: { observed: 34, expected: 34 } },
      source: { invocation: address, revision: workerRevision, runner: worker.target.machineId },
    });
    const reopenedRun = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }, worker));
    expect(reopenedRun.finalOutputInvocationId).toBe(invocation.index.id);
    const finalReading = WorkflowAddressedReadingV1Schema.parse(reopenedRun.result);
    expect(finalReading).toEqual(addressed);

    const goalRevision = randomUUID();
    const verdict = evaluateWorkflowGoalV1({
      conditions: [{ kind: 'measure', id: 'latency', name: 'Checkout latency',
        measure: 'latency', subject: 'checkout', unit: 's', comparator: 'lt', target: '2.0',
        precision: 1, mustStay: false, proof: 'self' }],
      expected: { revision: goalRevision, basis: {
        revision: workerRevision, environment: addressed.source.environment, runner: worker.target.machineId,
      }, selections: [{ conditionId: 'latency', invocation: address, period }] },
      evidence: [{ conditionId: 'latency', revision: goalRevision, reading: finalReading }],
    });
    expect(verdict).toMatchObject({ status: 'not_met', conditions: [{ conditionId: 'latency', status: 'not_met', value: 3 }] });
  });

  itWithDaemon('F07 runs only the error branch that matches a real failed command', async () => {
    const handler = (id: string, errorCode: string) => ({
      kind: 'action', id, actionId: 'machines.list', input: {},
      onlyWhen: { kind: 'compare', operator: 'eq',
        left: { kind: 'step_failure', field: 'errorCode' },
        right: { kind: 'literal', value: errorCode } },
    });
    const failed = command('exit 7').blocks[0];
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(),
      source: { kind: 'inline', definition: { version: 1, blocks: [
        { ...failed, onFailure: { then: 'continue', steps: [
          handler('matched-cause', 'command_failed'),
          handler('unrelated-cause', 'workspace_unavailable'),
        ] } },
        { kind: 'action', id: 'continued', actionId: 'machines.list', input: {} },
      ] } },
    }));
    expect(await act('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });

    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }));
    const step = (id: string) => history.invocationDetails?.find(row => row.progress.invocationPath.blockId === id);
    expect(step('command')).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: 'command_failed' }, result: { exitCode: 7 } },
    });
    expect(step('matched-cause')).toMatchObject({ index: { lifecycle: 'completed' } });
    expect(step('unrelated-cause')).toMatchObject({
      index: { lifecycle: 'skipped' },
      progress: { reason: { code: 'condition_false' } },
    });
    expect(step('continued')).toMatchObject({ index: { lifecycle: 'completed' } });
  });

  itWithDaemon('QA-TEAM-3-1216 Row 13 retains both native failures while Group and root Always cleanup settle', async () => {
    const body = command('exit 7').blocks[0];
    const groupAlways = command('exit 23').blocks[0];
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(),
      source: { kind: 'inline', definition: {
        version: 1,
        blocks: [{
          kind: 'group', id: 'failing-group',
          body: [{ ...body, id: 'group-body-failure' }],
          always: [{ ...groupAlways, id: 'group-always-failure' }],
        }],
        alwaysAtEnd: [{ kind: 'action', id: 'root-always', actionId: 'machines.list', input: {} }],
      } },
    }));
    expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'failed' } });

    const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }));
    const step = (id: string) => history.invocationDetails?.find(row => row.progress.invocationPath.blockId === id);
    expect(step('group-body-failure')).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: 'command_failed' }, result: { exitCode: 7 } },
    });
    expect(step('group-always-failure')).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: 'command_failed' }, result: { exitCode: 23 } },
    });
    expect(step('root-always')).toMatchObject({ index: { lifecycle: 'completed' } });
  });

  itWithDaemon('QA-TEAM-3-1216 Row 13 cancels offline reviewed Workflows without admitting later or cleanup work', async () => {
    const workflow = (withCleanup: boolean) => {
      const firstMarker = `first-${randomUUID()}`;
      const laterMarker = `later-${randomUUID()}`;
      const cleanupMarker = `cleanup-${randomUUID()}`;
      const first = command(`printf ${firstMarker}`).blocks[0];
      const later = command(`printf ${laterMarker}`).blocks[0];
      const cleanup = command(`printf ${cleanupMarker}`).blocks[0];
      return {
        firstMarker, withCleanup,
        definition: {
          version: 1,
          blocks: [
            { ...first, id: 'first-command' },
            { kind: 'wait', id: 'authored-wait', document: { text: 'Review the command output', references: [], attachments: [] } },
            { ...later, id: 'later-command' },
          ],
          ...(withCleanup ? { alwaysAtEnd: [{ ...cleanup, id: 'root-always-command' }] } : {}),
        },
      };
    };
    const variants = [workflow(true), workflow(false)];
    const runs = await Promise.all(variants.map(async variant => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
        runId: randomUUID(), source: { kind: 'inline', definition: variant.definition },
      }));
      expect(WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', { runId: run.id, conditions: ['attention'] })))
        .toMatchObject({ observation: 'needs_attention', run: { id: run.id } });
      await waitFor(async () => {
        const { run: current } = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, 'account'));
        return current.state === 'waiting_for_review';
      }, { context: `Run ${run.id} settles the authored Wait before the Machine is stopped`, failFast: true });
      const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
        runId: run.id, includeContent: true,
      }, 'account'));
      const step = (id: string) => history.invocationDetails?.find(row => row.progress.invocationPath.blockId === id);
      expect(step('first-command')).toMatchObject({
        index: { lifecycle: 'completed' }, progress: { result: { exitCode: 0, stdout: variant.firstMarker } },
      });
      expect(step('authored-wait')).toMatchObject({ index: { lifecycle: 'waiting_for_review' } });
      expect(step('later-command')).toBeUndefined();
      return {
        ...variant,
        run: WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, 'account')).run,
      };
    }));

    await machine.daemon.stop();
    await waitFor(() => ui!.isMachineActive(machine.target.machineId) === false,
      { context: 'the paired daemon is offline before signed Workflow cancellation' });
    const cancelled = await Promise.all(runs.map(async ({ run }) => WorkflowRunCancelResultV1Schema.parse(
      await act('workflow.run.cancel', { runId: run.id, expectedRevision: run.revision }, 'account'),
    )));

    for (const [index, variant] of variants.entries()) {
      const run = runs[index]!.run;
      const result = cancelled[index]!;
      expect(result).toMatchObject({ intent: 'cancelled', run: { id: run.id, state: 'cancelled' } });
      if (!('run' in result)) throw new Error('Account Cancel did not return the retained Run');
      const expectedCleanupError = variant.withCleanup ? WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1 : null;
      expect(result.run.errorCode ?? null).toBe(expectedCleanupError);
      const history = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
        runId: run.id, includeContent: true,
      }, 'account'));
      const step = (id: string) => history.invocationDetails?.find(row => row.progress.invocationPath.blockId === id);
      expect(step('first-command')).toMatchObject({
        index: { lifecycle: 'completed' }, progress: { result: { exitCode: 0, stdout: variant.firstMarker } },
      });
      expect(step('authored-wait')).toMatchObject({ index: { lifecycle: 'cancelled' } });
      expect(step('later-command')).toBeUndefined();
      expect(step('root-always-command')).toBeUndefined();
      const current = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, 'account'));
      expect(current.run).toMatchObject({ id: run.id, state: 'cancelled' });
      expect(current.run.errorCode ?? null).toBe(expectedCleanupError);
    }
  });

  itWithDaemon('QA-TEAM-3-1216: mounted Programs Stop terminates exactly the selected detected session listener', async () => {
    if (!fixture || !ui) throw new Error('FIN fixture is unavailable');
    const testDir = run.testDir('detected-programs');
    const seedSession = await prepareRetainedEncryptedSession(fixture.server.baseUrl, account.credentials);
    const { sessionId } = await seedSession({
      path: testDir, machineId: machine.target.machineId, host: 'detected-programs', flavor: 'claude',
    }, { requests: {}, completedRequests: {} });
    const selected = { port: await reserveAvailablePort(), marker: `selected-${randomUUID()}` };
    const sibling = { port: await reserveAvailablePort(), marker: `sibling-${randomUUID()}` };
    const terminalIds: string[] = [];
    const launchListener = async (listener: typeof selected) => {
      const script = join(testDir, `detected-program-${listener.port}-${randomUUID()}.py`);
      await writeFile(script, `from http.server import BaseHTTPRequestHandler, HTTPServer

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(${JSON.stringify(listener.marker)}.encode('utf-8'))

    def log_message(self, format, *args):
        return

HTTPServer(('127.0.0.1', ${listener.port}), Handler).serve_forever()
`);
      const opened = DaemonTerminalEnsureResponseSchema.parse(await act('machines.terminal.open', {
        serverId: fixture!.serverId,
        machineId: machine.target.machineId,
        sessionId,
        cwd: testDir,
        terminalKey: `detected-program-${randomUUID()}`,
        launch: { kind: 'shell_command', command: `exec python3 -u '${script.replaceAll("'", "'\\\\''")}'` },
      }, 'account'));
      if (!opened.ok) throw new Error(`Detected listener terminal unavailable (${opened.errorCode})`);
      terminalIds.push(opened.terminalId);
    };
    const readListener = async (port: number): Promise<
      | Readonly<{ kind: 'open'; body: string }>
      | Readonly<{ kind: 'http_status'; status: number }>
      | Readonly<{ kind: 'refused'; code: 'ECONNREFUSED' }>
      | Readonly<{ kind: 'transport_error'; code: string | null }>
    > => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}`);
        return response.ok ? { kind: 'open', body: await response.text() } : { kind: 'http_status', status: response.status };
      } catch (error) {
        const cause = error instanceof Error && 'cause' in error ? error.cause : undefined;
        const code = typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
          ? cause.code
          : null;
        return code === 'ECONNREFUSED' ? { kind: 'refused', code } : { kind: 'transport_error', code };
      }
    };

    let screen: Awaited<ReturnType<typeof renderMountedCurrentUiContext>> | undefined;
    let primaryFailure: unknown;
    try {
      await launchListener(selected);
      await launchListener(sibling);
      await waitFor(async () => {
        const [selectedProbe, siblingProbe] = await Promise.all([readListener(selected.port), readListener(sibling.port)]);
        return selectedProbe.kind === 'open' && selectedProbe.body === selected.marker
          && siblingProbe.kind === 'open' && siblingProbe.body === sibling.marker;
      }, { context: 'detected Python listener readiness' });
      screen = await renderMountedCurrentUiContext(React.createElement(SessionHeaderRunningProgramsPill, {
        sessionId,
        paneScopeId: `detected-programs-${randomUUID()}`,
        serverId: ui.serverId,
        machineId: machine.target.machineId,
        available: true,
        open: true,
        fromOverflow: false,
        onOpenChange: () => undefined,
      }), { withModalProvider: true });
      const rowsForListeners = () => screen!.findAllByType(SessionRunningProgramRow).map(row => row.props.program);
      await waitForTestEvent(screen.subscribe, rowsForListeners, rows => selected.port !== sibling.port
        && rows.some(row => row.ports?.includes(selected.port) && row.canStop)
        && rows.some(row => row.ports?.includes(sibling.port) && row.canStop));
      const selectedProgram = rowsForListeners().find(row => row.ports?.includes(selected.port));
      if (!selectedProgram) throw new Error('Mounted Programs did not render the selected listener');
      expect(screen.findAllHostsByTestId(`session-program-row-${selectedProgram.id}`)).toHaveLength(1);
      expect(screen.findAllHostsByTestId(`session-program-stop-${selectedProgram.id}`)).toHaveLength(1);

      expect(selectedProgram.closingTerminal?.port).toBe(selected.port);
      await screen.pressByTestIdAsync(`session-program-stop-${selectedProgram.id}`);
      const confirmClose = 'machine-processes-port-close-terminal-confirm';
      await waitForTestEvent(screen.subscribe, () => screen!.findAllHostsByTestId(confirmClose), buttons => buttons.length === 1);
      await screen.pressByTestIdAsync(confirmClose);
      await waitFor(async () => {
        const probe = await readListener(selected.port);
        return probe.kind === 'refused' && probe.code === 'ECONNREFUSED';
      }, { context: 'selected detected listener socket refusal' });
      expect(await readListener(selected.port)).toEqual({ kind: 'refused', code: 'ECONNREFUSED' });
      expect(await readListener(sibling.port)).toEqual({ kind: 'open', body: sibling.marker });
      await waitForTestEvent(screen.subscribe, rowsForListeners, rows => {
        const ports = rows.flatMap(row => row.ports ?? []);
        return ports.length === 1 && ports[0] === sibling.port;
      });
    } catch (error) {
      primaryFailure = error;
    } finally {
      const settled = await Promise.allSettled([
        ...(screen ? [screen.unmount()] : []),
        ...terminalIds.map(terminalId => act('machines.terminal.close', {
          serverId: fixture!.serverId, machineId: machine.target.machineId, terminalId,
        }, 'account')),
      ]);
      const cleanupFailures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (primaryFailure) {
        if (cleanupFailures.length) {
          throw new AggregateError([primaryFailure, ...cleanupFailures], 'Detected Programs test and cleanup failed');
        }
        throw primaryFailure;
      }
      if (cleanupFailures.length) throw new AggregateError(cleanupFailures, 'Detected Programs cleanup failed');
    }
  });

  it('FD1-1 saves the flaky-test Check first starter and opens a quiet Run without starting the Agent branch', async () => {
    await startFixture({ HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath() });
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(({ key }) => key === 'check-first-flaky-test-evidence');
    if (!starter) throw new Error('The flaky-test starter is missing');
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Check flaky tests' }, definition: starter.definition,
    }));
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, inputs: { flakes: [] },
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
    }));
    const terminal = await act('workflow.run.wait', { runId, conditions: ['terminal'] });
    expect(terminal).toMatchObject({ observation: 'terminal', run: { id: runId, state: 'skipped', skippedReason: 'no_work' } });
    const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { sourceArtifactId: saved.definitionId }));
    expect(history.runs).toEqual([expect.objectContaining({ id: runId, state: 'skipped', skippedReason: 'no_work' })]);
    const invocations = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId, includeContent: true,
    }));
    const blocks = invocations.invocationDetails?.map(({ progress }) => progress.invocationPath.blockId);
    expect(blocks).toContain('finish-no-work');
    expect(blocks).not.toContain('collect-flake-evidence');
  });

  itWithDaemon('J1 retention: schedule → run → remove the trigger → reopen History and definition', async () => {
    // Retention is independent of command approval. A read-only Action still
    // traverses the real Workflow executor and produces a completed Run.
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Retained Machine read' },
      definition: { version: 1, blocks: [{ kind: 'action', id: 'read-machine', actionId: 'machines.list', input: {} }] },
    }));
    const trigger = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
      workflow: saved.definitionId, project: { machineId: machine.target.machineId, directory: machine.workspaceDir },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
    }));
    await act('workflow.trigger.run_now', { automationId: trigger.set.automationId });
    let runId: string | undefined;
    await waitFor(async () => {
      const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId: trigger.set.automationId }));
      runId = history.runs[0]?.id;
      return runId !== undefined;
    }, { context: 'FIN scheduled Run appears in History' });
    if (!runId) throw new Error('Scheduled Run missing');
    expect(await act('workflow.run.wait', { runId, conditions: ['terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    const before = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    await act('workflow.trigger.remove', { automationId: trigger.set.automationId, triggerId: trigger.triggerId });
    // 3a517717 fixed sweep selection, not the DELETE response. Exercise the
    // real retention owner before reading History so the old exception is seen.
    const retention = HomeRetentionDryRunResultV1Schema.parse(await act('home.retention.dryRun', {}));
    expect(retention.byDomain.automationRuns).toMatchObject({ wouldDelete: 0 });
    const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId: trigger.set.automationId }));
    expect(history.runs.map(run => run.id)).toContain(runId);
    const after = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    expect(after.authoredDefinition).toEqual(before.authoredDefinition);
    expect(after.run.origin).toEqual(before.run.origin);
    expect(WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.get', {
      definitionId: saved.definitionId,
    })).definition).toEqual(saved.definition);
  });

  itWithDaemon('WAITDATE FD4 reruns from a later occurrence without reopening a wait that expired', async () => {
    const waitEndsAt = new Date(Date.now() - 60_000).toISOString();
    const definition = (code: string) => ({
      version: 1,
      blocks: [
        { kind: 'wait', id: 'dated-wait', waitEndsAt, document: { text: 'Deadline for the inventory', references: [], attachments: [] } },
        { kind: 'action', id: 'list-machines', actionId: 'machines.list', input: {} },
        { kind: 'code', id: 'report', code,
          input: [{ kind: 'result', producer: { blockId: 'list-machines', scope: { kind: 'current' } }, path: [] }] },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'report', scope: { kind: 'current' } }, path: [] },
    });
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Editable Machine report' },
      definition: definition('throw new Error("Cannot format the Machine inventory");'),
    }));
    const first = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' },
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
    }));
    expect(await act('workflow.run.wait', { runId: first.run.id, conditions: ['attention'] }))
      .toMatchObject({ observation: 'needs_attention', run: { state: 'interrupted' } });
    const failedHistory = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId: first.run.id, includeContent: true,
    }));
    expect(failedHistory.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'dated-wait'))
      .toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'wait_expired' } } });
    expect(failedHistory.invocationDetails).toEqual(expect.arrayContaining([
      expect.objectContaining({ index: expect.objectContaining({ lifecycle: 'completed' }),
        progress: expect.objectContaining({ invocationPath: { blockId: 'list-machines', scope: [] } }) }),
    ]));
    const failedAttempt = failedHistory.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'report');
    if (!failedAttempt) throw new Error('The failed Code step is missing from Run History');
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', {
      runId: first.run.id, invocationId: failedAttempt.index.id,
    }));
    expect(invocation).toMatchObject({
      index: { lifecycle: 'failed' },
      progress: { reason: { code: 'code_step_failed', message: expect.stringContaining('Cannot format the Machine inventory') } },
    });

    const updated = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.update', {
      definitionId: saved.definitionId, expectedRevision: saved.revision,
      metadata: { title: 'Edited Machine report' },
      definition: definition('return { inventory: input };'),
    }));
    const second = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' },
      source: { kind: 'inline', sourceArtifactId: saved.definitionId, definition: updated.definition,
        replay: { intent: 'from_occurrence', runId: first.run.id, targetRevision: updated.revision,
          sourceAttemptId: invocation.index.id, fromOccurrencePath: invocation.progress.invocationPath } },
    }));
    const replayOutcome = await act('workflow.run.wait', { runId: second.run.id, conditions: ['terminal'] });
    const replayHistory = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId: second.run.id, includeContent: true,
    }));
    expect(replayOutcome, JSON.stringify(replayHistory.invocationDetails?.map(({ progress }) => ({
      blockId: progress.invocationPath.blockId, reason: progress.reason?.code,
    })))).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    expect(replayHistory.invocationDetails?.filter(row => row.progress.invocationPath.blockId !== '$root')
      .map(row => [row.progress.invocationPath.blockId, row.index.lifecycle])).toEqual([['report', 'completed']]);
    expect(second.run.id).not.toBe(first.run.id);
    const firstHistory = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: first.run.id }));
    const secondHistory = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: second.run.id }));
    expect(firstHistory.authoredDefinition).toEqual(saved.definition);
    expect(secondHistory.authoredDefinition).toEqual(updated.definition);
    expect(secondHistory.result).toMatchObject({ inventory: { items: [expect.objectContaining({ machineId: machine.target.machineId })] } });
    const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { sourceArtifactId: saved.definitionId }));
    expect(history.runs.map(run => run.id)).toEqual(expect.arrayContaining([first.run.id, second.run.id]));
  });
});

it('reopens a measured Workflow started by a guest Agent Session on its custodian’s computer', async () => {
  const testDir = createRunDirs({ runLabel: 'fin-guest-reading' }).testDir(randomUUID());
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    personActionSurface: 'coreAction', serverEnv: { ...features, HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => home.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const custodian = await home.createAccount('custodian', { encryptionMode: 'plain' });
  const guest = await home.createAccount('guest requester', { encryptionMode: 'plain' });
  const provider = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
  const runner = await home.enrollDaemon(custodian, { env: { ...features, HAPPIER_CLAUDE_PATH: provider.executablePath,
    HAPPIER_CLAUDE_CONFIG_DIR: provider.configDir } });
  const serverUrl = home.server.baseUrl;
  const custodianId = await fetchAccountId(serverUrl, custodian.auth.token);
  const guestId = await fetchAccountId(serverUrl, guest.auth.token);
  expect(guestId).not.toBe(custodianId);
  await setUsername(serverUrl, custodian.auth.token, 'reading_custodian');
  await setUsername(serverUrl, guest.auth.token, 'reading_requester');
  await addFriend(serverUrl, custodian.auth.token, guestId);
  await addFriend(serverUrl, guest.auth.token, custodianId);
  expect(await custodian.executeAsPerson('machines.access.grant.set', {
    ...runner.target, principal: { kind: 'account', accountId: guestId }, level: 'admin', accessClass: 'full',
  })).toMatchObject({ ok: true, result: { kind: 'saved' } });

  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const started = await joinSessionStart(guest, runner.target.serverId, await guest.executeAsPerson(SESSION_SPAWN_NEW_ACTION_ID_V1, {
    executionTarget: runner.target, directory: { kind: 'path', path: runner.workspaceDir }, agentTarget,
    permissionMode: 'default', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} },
  }));
  if (!started.ok) throw new Error(`The guest Session was refused (${started.errorCode}): ${started.error}`);
  const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
  if (session.type !== 'success') throw new Error(`The guest Session did not start (${session.type})`);
  const executeAsPerson = (actionId: ActionId, input: unknown) => guest.executeAsPerson(actionId, input);
  const agent = await bindSessionMcpAgent({ sessionId: session.sessionId, logPath: provider.logPath, executeAsPerson });
  const act = async (actionId: ActionId, input: unknown) => {
    const outcome = await executeAsPerson(actionId, input);
    if (!outcome.ok) throw new Error(`${actionId} was refused (${outcome.errorCode}): ${outcome.error}`);
    return outcome.result;
  };

  const period = { from: Date.UTC(2026, 11, 1), to: Date.UTC(2026, 11, 2) };
  const reading = { kind: 'value', measure: 'latency', unit: 's', subject: 'guest-workload', period,
    value: 7, coverage: 'complete' } as const;
  await initGitRepo({ repoDir: runner.workspaceDir });
  await writeFile(join(runner.workspaceDir, 'guest-reading.json'), JSON.stringify(reading));
  const runId = randomUUID();
  const admitted = await settleReviewedSessionMcpAction(await agent.execute('workflow.run.start', {
    runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: { version: 1, blocks: [{
      kind: 'action', id: 'measure', actionId: 'machines.command.run', report: { kind: 'reading' },
      input: { command: { kind: 'literal', value: 'cat guest-reading.json' } },
    }], finalOutput: { kind: 'result', producer: { blockId: 'measure', scope: { kind: 'current' } }, path: ['reading'] } } },
  }), { serverId: runner.target.serverId, serverHttpBaseUrl: home.actionServerApiUrl, token: guest.credentials.token,
    execute: guest.execute, decide: artifactId => executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' }) });
  if (!admitted.ok) throw new Error(`The Agent’s Workflow was refused (${admitted.errorCode}): ${admitted.error}`);
  expect(WorkflowRunStartResultV1Schema.parse(admitted.result).run.id).toBe(runId);

  const wait = () => act('workflow.run.wait', { runId, conditions: ['terminal', 'attention'] }).then(
    value => WorkflowRunWaitResultV1Schema.parse(value));
  const progress = () => act('workflow.run.invocations.list', { runId, includeContent: true }).then(
    value => WorkflowInvocationListResultV1Schema.parse(value));
  if ((await wait()).observation === 'needs_attention') {
    const held = (await progress()).invocationDetails?.find(row => row.progress.invocationPath.blockId === 'measure');
    if (held?.progress.execution?.kind !== 'action') throw new Error('The measured Command did not expose its held approval');
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(held.progress.execution.output);
    await act('approval.request.decide', { artifactId, decision: 'approve' });
  }
  expect(await wait()).toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded',
    machineId: runner.target.machineId, origin: { kind: 'direct', originSessionId: session.sessionId } } });

  const measured = (await progress()).invocationDetails?.find(row => row.progress.invocationPath.blockId === 'measure');
  if (!measured) throw new Error('The guest’s measure invocation did not settle');
  const target = { runId, invocationId: measured.index.id };
  expect(await custodian.executeAsPerson('workflow.run.invocations.get', target)).toMatchObject({ ok: false });
  const reopened = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', target));
  const addressed = WorkflowAddressedReadingV1Schema.parse(reopened.invocation.progress.reading);
  expect(addressed).toMatchObject({ reading, source: { runner: runner.target.machineId,
    invocation: { runId, invocationRecordId: measured.index.id, invocationAttempt: measured.index.attempt } } });
  const run = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
  expect(run.result).toEqual(addressed);
}, 600_000);
