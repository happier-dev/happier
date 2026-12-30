import { join } from 'node:path';
import {
  ExecutionRunGetResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  InternalTaskCreateOutputSchema,
  InternalTaskDeleteOutputSchema,
  InternalTaskListOutputSchema,
  InternalTaskMutationOutputSchema,
  InternalTaskReadOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { PlanOutputV1Schema, type PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { connectUiTriageActionClient } from '@happier-tests/ui-action-client';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import type { RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const testDir = createRunDirs({ runLabel: 'work-loop-save-plan' }).testDir('save-and-start-elsewhere');
let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
let ui: Awaited<ReturnType<typeof connectUiTriageActionClient>> | undefined;
let dropPlanReply = false;

const isKvMutation = (request: Pick<RecordedHttpProxyRequest, 'method' | 'path'>) =>
  request.method === 'POST' && request.path === '/v1/kv';
const isTaskWrite = (request: Pick<RecordedHttpProxyRequest, 'method' | 'path'>) =>
  isKvMutation(request) || (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
    && request.path.startsWith('/v1/tasks'));

beforeAll(async () => {
  fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite',
    personActionSurface: 'coreAction', observeActionRequests: true, advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureRequestBody: isKvMutation,
      beforeForwardResponse(request) {
        if (!dropPlanReply || !isKvMutation(request) || request.statusCode !== 200
          || !request.body?.text.includes('"key":"todo.plan-')) return;
        dropPlanReply = false;
        // The Home has answered successfully. Cut the socket before its response reaches the App.
        fixture?.requestProxy?.dropConnections();
      },
    },
  });
}, 360_000);

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [() => ui?.close(), () => fixture?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Save plan and start elsewhere cleanup failed');
});

it('recovers a lost Save reply and takes Tasks from native and Run plans through the App', async ({ onTestFailed, signal }) => {
  let checkpoint = 'enroll computer A';
  onTestFailed(() => { console.error(`Save plan journey checkpoint: ${checkpoint}`); });
  const home = fixture;
  if (!home) throw new Error('Task fixture did not start');
  const account = await home.createAccount('save-plan-elsewhere');
  const root = repoRootDir();
  const enroll = async (label: string, scenario: 'plan-json' | 'permission-redirect-plan') => {
    const native = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, label), captureEnvironmentKeys: [], logFullStdin: true, scenario,
    });
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath },
      cliLaunchSpec: {
        command: process.execPath,
        args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')],
        cwd: root,
      },
    });
    return { native, machine };
  };
  const computerA = await enroll('computer-a', 'plan-json');
  const lead = await home.assertKnownGoodSessionControl(account, computerA.machine);

  const connect = async () => {
    const client = await connectUiTriageActionClient({
      ...home.personActionConnection, accountSecret: account.auth.accountSigningSeed,
    });
    ui = client;
    await waitFor(() => client.isAccountReady(), { context: 'signed-in Tasks Account is ready' });
    const execute = (actionId: ActionId, input: unknown) => client.executeConfirmed(actionId, input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: client.serverId, serverIdentityId: home.serverId, defaultSessionId: lead.sessionId, signal,
    });
    const invoke = async (actionId: ActionId, input: unknown) => {
      const result = await execute(actionId, input);
      if (!result.ok) throw createActionExecuteFailureError(result);
      return result.result;
    };
    return {
      serverId: client.serverId, execute, invoke, openSession: client.openSession, readSessionAgentState: client.readSessionAgentState,
      async readTask(taskId: string) {
        const result = InternalTaskReadOutputSchema.parse(await invoke('tasks.internal.read', { taskId }));
        if (result.status !== 'applied') throw new Error(`Could not open Task ${taskId}: ${JSON.stringify(result)}`);
        return result.todo;
      },
      async close() {
        await client.close();
        ui = undefined;
      },
    };
  };

  checkpoint = 'open lead Session and verify Task Actions';
  const desktop = await connect();
  const controlMessage = 'Confirm the lead is running on computer A';
  await desktop.invoke('session.message.send', { sessionId: lead.sessionId, message: controlMessage });
  await waitForFakeClaudeUserText(computerA.native.logPath, text => text.includes(controlMessage));

  // Exercise an ordinary Task write and read through this App client before introducing lost delivery.
  const control = InternalTaskCreateOutputSchema.parse(await desktop.invoke('tasks.internal.create', {
    fields: { title: 'Save plan fixture control' },
  }));
  if (control.status !== 'applied') throw new Error(`Task control failed: ${JSON.stringify(control)}`);
  expect(await desktop.readTask(control.todo.id)).toMatchObject({ title: 'Save plan fixture control' });
  expect(InternalTaskDeleteOutputSchema.parse(await desktop.invoke('tasks.internal.delete', {
    taskId: control.todo.id,
  }))).toMatchObject({ status: 'deleted' });

  const startPlanRun = async (instructions: string) => {
    const { runId } = ExecutionRunStartResponseSchema.parse(await desktop.invoke('execution.run.start', {
      sessionId: lead.sessionId, intent: 'plan', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions, permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }));
    expect(ExecutionRunWaitResultSchema.parse(await desktop.invoke('execution.run.wait', {
      sessionId: lead.sessionId, runId, condition: 'terminal', timeoutSeconds: 60,
    }))).toMatchObject({ ok: true, status: 'succeeded' });
    return runId;
  };
  checkpoint = 'start the source Run for lost Save';
  const lostSaveRunId = await startPlanRun('Plan the schema, backfill, and release notes.');

  // Only the lost-reply case supplies a graph. The other walks use the stand-in's actual plan output.
  const authoredTasks = (prefix: string): PlanOutputTaskV1[] => [
    { id: `${prefix}-schema`, title: 'Prepare schema' },
    { id: `${prefix}-backfill`, title: 'Backfill records', blockedBy: [`${prefix}-schema`] },
    { id: `${prefix}-notes`, title: 'Write release notes' },
  ];
  const plan = {
    sessionId: lead.sessionId, source: { kind: 'plan_run' as const, id: lostSaveRunId },
    tasks: authoredTasks('draft'),
  };
  checkpoint = 'recover the committed Save with a lost reply';
  home.takeRequestObservations();
  dropPlanReply = true;
  const lostSave = await desktop.invoke('tasks.internal.create', { plan });
  expect(home.takeRequestObservations().filter(isTaskWrite)).toEqual([
    expect.objectContaining({ method: 'POST', path: '/v1/kv', statusCode: 200 }),
  ]);
  expect(dropPlanReply).toBe(false);
  expect(lostSave).toMatchObject({ status: 'uncertain' });

  const regeneratedPlan = { ...plan, tasks: authoredTasks('regenerated') };
  const checkSave = await desktop.execute('tasks.internal.read', { plan: regeneratedPlan });
  if (!checkSave.ok) throw new Error(`Check save failed (${checkSave.errorCode})`);
  const checked = InternalTaskReadOutputSchema.parse(checkSave.result);
  expect(home.takeRequestObservations().filter(isTaskWrite)).toEqual([]);
  if (checked.status !== 'plan_applied' || checked.jobTaskId === undefined) {
    throw new Error(`Check save did not return a job: ${JSON.stringify(checked)}`);
  }
  expect(checked.tasks.map(task => task.planTaskId).sort()).toEqual(regeneratedPlan.tasks.map(task => task.id).sort());
  const taskId = (planTaskId: string) => {
    const saved = checked.tasks.find(task => task.planTaskId === planTaskId);
    if (!saved) throw new Error(`Check save omitted ${planTaskId}`);
    return saved.taskId;
  };
  const jobId = checked.jobTaskId;
  const schemaId = taskId('regenerated-schema');
  const backfillId = taskId('regenerated-backfill');
  const notesId = taskId('regenerated-notes');
  const schemaTask = await desktop.readTask(schemaId);
  const editedTitle = 'Prepare schema after the maintenance window';
  expect(InternalTaskMutationOutputSchema.parse(await desktop.invoke('tasks.internal.edit', {
    taskId: schemaId, expectedVersion: schemaTask.version, fields: { title: editedTitle },
  }))).toMatchObject({ status: 'applied', todo: { id: schemaId, title: editedTitle } });

  home.takeRequestObservations();
  expect(await desktop.invoke('tasks.internal.create', { plan: regeneratedPlan })).toEqual(checked);
  expect(home.takeRequestObservations().filter(isTaskWrite)).toEqual([]);

  // Read a different Run so the transport fault's Save cannot supply this plan's Tasks.
  checkpoint = 'read the planning Run’s published Tasks';
  const sourceRunId = await startPlanRun('AAW_E2E_PLAN_TASKS: Plan the test rollout with Tasks and their dependencies.');
  const { structuredMeta } = ExecutionRunGetResponseSchema.parse(await desktop.invoke('execution.run.get', {
    sessionId: lead.sessionId, runId: sourceRunId, includeStructured: true,
  }));
  expect(structuredMeta).toMatchObject({ kind: 'plan_output.v1' });
  const publishedPlan = PlanOutputV1Schema.parse(structuredMeta?.payload);
  expect(publishedPlan).toMatchObject({
    runRef: { runId: sourceRunId }, summary: expect.stringMatching(/^FAKE_PLAN_SUMMARY_/),
  });

  if (!publishedPlan.tasks?.length) throw new Error('The published plan_output.v1 omitted the Tasks the agent supplied');

  checkpoint = 'close the first client and stop computer A';
  await desktop.close();
  await computerA.machine.daemon.stop();
  checkpoint = 'enroll computer B';
  const computerB = await enroll('computer-b', 'permission-redirect-plan');
  expect(computerB.machine.target.machineId).not.toBe(computerA.machine.target.machineId);

  // The fixture owns one active App singleton, so sign in again on a fresh connection.
  checkpoint = 'read recovered Tasks and Ready on the second client';
  const phone = await connect();
  home.takeRequestObservations();
  const inventory = InternalTaskListOutputSchema.parse(await phone.invoke('tasks.internal.list', {}));
  if (inventory.status !== 'ok') throw new Error(`Phone Task list failed: ${JSON.stringify(inventory)}`);
  expect(inventory.todos.map(task => task.id).sort()).toEqual([jobId, schemaId, backfillId, notesId].sort());
  const [job, schemaOnPhone, backfill, notes] = await Promise.all([
    phone.readTask(jobId), phone.readTask(schemaId), phone.readTask(backfillId), phone.readTask(notesId),
  ]);
  expect(home.takeRequestObservations()).toEqual(expect.arrayContaining([
    expect.objectContaining({ method: 'GET', path: '/v1/tasks', statusCode: 200 }),
    expect.objectContaining({ method: 'GET', path: `/v1/tasks/${checked.scope.accountId}/${schemaId}`, statusCode: 200 }),
  ]));
  expect(job).toMatchObject({ id: jobId, group: true, state: 'unstarted' });
  expect(schemaOnPhone).toMatchObject({ id: schemaId, parentId: jobId, title: editedTitle, state: 'unstarted' });
  expect(backfill).toMatchObject({ id: backfillId, parentId: jobId, blockedBy: [schemaId], state: 'unstarted' });
  expect(notes).toMatchObject({ id: notesId, parentId: jobId, title: 'Write release notes', state: 'unstarted' });

  const ready = InternalTaskListOutputSchema.parse(await phone.invoke('tasks.internal.list', { ready: true }));
  expect(ready).toMatchObject({
    status: 'ok',
    notReadyTasks: expect.arrayContaining([
      expect.objectContaining({ taskId: jobId, reason: 'task_group' }),
      expect.objectContaining({ taskId: backfillId, reason: 'blocker_not_terminal' }),
    ]),
  });
  if (ready.status !== 'ok') throw new Error(`Phone Ready list failed: ${JSON.stringify(ready)}`);
  expect(ready.todos.map(task => task.id).sort()).toEqual([schemaId, notesId].sort());

  const target = computerB.machine.target;
  const updatedAtMs = Date.now();
  checkpoint = 'start the worker Session on computer B';
  const started = await phone.execute('session.spawn_new', {
    executionTarget: target, directory: { kind: 'path', path: computerB.machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    permissionMode: 'default', approvalProfileId: null,
    configuration: { mode: { value: 'plan', updatedAtMs }, model: { value: null, updatedAtMs, selectionSource: 'explicit' },
      permissionIntent: { value: 'default', updatedAtMs }, options: {} },
    connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
  });
  checkpoint = 'join the App’s worker Session start receipt';
  const joined = await joinSessionStart({ executeAsPerson: phone.execute }, phone.serverId, started);
  if (!joined.ok) throw createActionExecuteFailureError(joined);
  const worker = SessionSpawnNewActionResultV1Schema.parse(joined.result);
  if (worker.type !== 'success') throw new Error(`Worker start did not settle: ${JSON.stringify(worker)}`);
  checkpoint = 'read the worker Session’s Machine from Home';
  expect(await account.readSessionMetadata(worker.sessionId)).toMatchObject({ machineId: target.machineId });

  const attemptBinding = { sessionId: worker.sessionId };
  const take = (app: typeof phone, todo: { id: string; version?: number }) => app.execute('tasks.internal.transition', {
    taskId: todo.id, expectedVersion: todo.version, state: 'started', claim: { kind: 'take', attemptBinding },
  });
  checkpoint = 'take the ready Task and check both refusals';
  expect(await take(phone, job)).toMatchObject({ ok: false, errorCode: 'task_not_ready' });
  expect(await take(phone, backfill)).toMatchObject({ ok: false, errorCode: 'task_not_ready' });
  expect(await take(phone, schemaOnPhone)).toMatchObject({
    ok: true, result: { status: 'applied', todo: { id: schemaId, state: 'started', attemptBinding } },
  });
  checkpoint = 'receive the native plan in the worker Session';
  const workerMessage = `AAW_E2E_PLAN_TASKS: Start saved Task ${schemaId} by proposing a rollout plan with Tasks.`;
  await phone.invoke('session.message.send', { sessionId: worker.sessionId, message: workerMessage });
  await waitForFakeClaudeUserText(computerB.native.logPath, text => text.includes(workerMessage));

  checkpoint = 'reopen a fresh App client and read the claim';
  await phone.close();
  const reopenedDesktop = await connect();
  expect(await reopenedDesktop.readTask(schemaId)).toMatchObject({
    id: schemaId, title: editedTitle, state: 'started', attemptBinding, assignee: { kind: 'session', sessionId: worker.sessionId },
  });

  const saveAndTake = async (plan: {
    sessionId: string;
    source: { kind: 'native_exit_plan' | 'plan_run'; id: string };
    tasks: PlanOutputTaskV1[];
  }) => {
    home.takeRequestObservations();
    const saved = InternalTaskCreateOutputSchema.parse(await reopenedDesktop.invoke('tasks.internal.create', { plan }));
    if (saved.status !== 'plan_applied') throw new Error(`Save did not return Tasks: ${JSON.stringify(saved)}`);
    const ids = new Map(saved.tasks.map(task => [task.planTaskId, task.taskId]));
    expect([...ids.keys()].sort()).toEqual(plan.tasks.map(task => task.id).sort());
    expect(new Set(ids.values()).size).toBe(plan.tasks.length);
    if (plan.tasks.length > 1) {
      expect(saved.jobTaskId).toBeDefined();
      expect(await reopenedDesktop.readTask(saved.jobTaskId!)).toMatchObject({
        id: saved.jobTaskId, group: true, title: plan.tasks[0]!.title,
      });
    } else {
      expect(saved.jobTaskId).toBeUndefined();
    }

    const children = await Promise.all(plan.tasks.map(async task => {
      const committed = await reopenedDesktop.readTask(ids.get(task.id)!);
      expect(committed).toMatchObject({ id: ids.get(task.id), title: task.title, state: 'unstarted' });
      expect(committed.parentId).toBe(saved.jobTaskId);
      expect(committed.blockedBy ?? []).toEqual((task.blockedBy ?? []).map(id => ids.get(id)));
      return committed;
    }));
    expect(home.takeRequestObservations()).toEqual(expect.arrayContaining(
      [...ids.values(), ...(saved.jobTaskId ? [saved.jobTaskId] : [])].map(id =>
        expect.objectContaining({ method: 'GET', path: `/v1/tasks/${saved.scope.accountId}/${id}`, statusCode: 200 })),
    ));
    const readyTask = children.find(task => !task.blockedBy?.length);
    if (!readyTask) throw new Error('The saved plan has no ready Task');
    expect(await take(reopenedDesktop, readyTask)).toMatchObject({
      ok: true, result: { status: 'applied', todo: { id: readyTask.id, state: 'started', attemptBinding } },
    });
    const claimed = await reopenedDesktop.readTask(readyTask.id);
    expect(claimed).toMatchObject({ id: readyTask.id, state: 'started', attemptBinding });
    return claimed;
  };

  // A. The App reads the native offer from computer B and passes its Tasks to Save.
  checkpoint = 'open the worker Session and read ExitPlanMode';
  const openWorker = await reopenedDesktop.openSession(worker.sessionId);
  try {
    const readNativeOffer = () => Object.entries(reopenedDesktop.readSessionAgentState(worker.sessionId)?.requests ?? {})
      .find(([, request]) => request.tool === 'ExitPlanMode');
    await waitFor(() => Boolean(readNativeOffer()), { context: 'native ExitPlanMode reaches the signed-in App' });
    const nativeOffer = readNativeOffer();
    if (!nativeOffer) throw new Error('The App lost the pending ExitPlanMode offer');
    const [requestId, request] = nativeOffer;
    const { readExitPlanInput } = await import('../../../../apps/ui/sources/components/sessions/plans/exitPlanApproval');
    const nativePlan = readExitPlanInput(request.arguments);
    expect(nativePlan.plan).toBe('Use the existing test fixture.');
    expect(nativePlan.invalidTasks).toBe(false);

    if (!nativePlan.tasks?.length) throw new Error('The pending ExitPlanMode input omitted the Tasks the agent supplied');
    checkpoint = 'Save and Take the native plan’s Tasks';
    const nativeClaim = await saveAndTake({
      sessionId: worker.sessionId, source: { kind: 'native_exit_plan', id: requestId }, tasks: nativePlan.tasks,
    });
    const { nativeChoices } = request;
    const allow = nativeChoices?.choices.find(choice => choice.response.approved && choice.scope === 'once');
    if (!allow || !nativeChoices) throw new Error('ExitPlanMode did not offer native approval');
    const start = () => reopenedDesktop.execute('session.permission.respond', {
      sessionId: worker.sessionId, requestId, turnId: request.turnId,
      nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: allow.id },
    });
    const answers = async () => (await readFakeClaudeLogEvents(computerB.native.logPath))
      .filter(event => event.type === 'permission_plan_answer');
    checkpoint = 'press native Start twice';
    expect(await start()).toMatchObject({ ok: true });
    await waitFor(async () => (await answers()).length > 0, { context: 'native Claude receives Start' });
    home.takeRequestObservations();
    expect(await start()).toMatchObject({ ok: true });
    expect(await answers()).toEqual([expect.objectContaining({ behavior: 'allow' })]);
    expect(home.takeRequestObservations().filter(isTaskWrite)).toEqual([]);
    expect(await reopenedDesktop.readTask(nativeClaim.id)).toEqual(nativeClaim);
  } finally {
    openWorker.close();
  }

  // B. The Run's published Tasks reach Save and Take.
  checkpoint = 'Save and Take the Run’s published Tasks';
  await saveAndTake({ sessionId: lead.sessionId, source: { kind: 'plan_run', id: sourceRunId }, tasks: publishedPlan.tasks });
});
