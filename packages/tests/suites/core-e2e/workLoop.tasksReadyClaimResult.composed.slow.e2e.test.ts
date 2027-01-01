import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createActionExecutor,
  ExecutionRunGetResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  InternalTaskCreateOutputSchema,
  InternalTaskDeleteOutputSchema,
  InternalTaskListOutputSchema,
  InternalTaskMutationOutputSchema,
  InternalTaskReadOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { connectUiTriageActionClient } from '@happier-tests/ui-action-client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createCliActionDeps } from '../../../../apps/cli/src/session/actions/createCliActionDeps';
import { readWorkerResult } from '../../../../apps/ui/sources/components/sessions/work/readWorkerResult';
import { pushRuntimeFetchOverlay } from '../../../../apps/ui/sources/utils/system/runtimeFetch';
import type { RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesPage, maxMessageSeq } from '../../src/testkit/sessions';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const workflowFeatures = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const isKvWrite = (request: RecordedHttpProxyRequest) => request.method === 'POST' && request.path === '/v1/kv';
const testDir = createRunDirs({ runLabel: 'work-loop-durable-tasks' }).testDir('ready-claim-result');
let database: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
let ui: Awaited<ReturnType<typeof connectUiTriageActionClient>> | undefined;
let claimRace: { path: string; writes: number; gate: PromiseWithResolvers<void> } | undefined;

beforeAll(async () => {
  database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'postgres',
    serverEnv: { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api', ...workflowFeatures },
    personActionSurface: 'coreAction', observeActionRequests: true, advertiseRequestObservationEndpoint: true,
    requestObservation: { captureRequestBody: isKvWrite },
    beforeHttpRequest: async request => {
      const race = claimRace;
      if (!race || request.method !== 'PUT' || request.path !== race.path) return;
      race.writes += 1;
      if (race.writes === 2) race.gate.resolve();
      await race.gate.promise;
    } });
}, 360_000);

afterAll(async () => {
  claimRace?.gate.resolve();
  const failures: unknown[] = [];
  for (const close of [() => ui?.close(), () => fixture?.stop(), () => database?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Durable Tasks journey cleanup failed');
});

it('admits one claimant per revision, rejects an evicted result and leaves unknown blockers out of Ready', async ({ onTestFinished }) => {
  const home = fixture;
  if (!home) throw new Error('Task fixture did not start');
  const account = await home.createAccount('durable-triage-tasks');
  const root = repoRootDir();
  const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-json' });
  const machine = await home.enrollDaemon(account, {
    env: { HAPPIER_CLAUDE_PATH: native.executablePath },
    cliLaunchSpec: {
      command: process.execPath,
      args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')],
      cwd: root,
    },
  });
  const lead = await home.assertKnownGoodSessionControl(account, machine);
  const transcript = { baseUrl: home.server.baseUrl, token: account.auth.token, sessionId: lead.sessionId };
  const beforeTurn = maxMessageSeq((await fetchMessagesPage({ ...transcript, afterSeq: 0 })).messages);
  const control = await account.execute('session.message.send', {
    sessionId: lead.sessionId, message: 'Durable Tasks control turn',
  });
  if (!control.ok) throw new Error(`Session control refused (${control.errorCode})`);
  SessionMessageSendResultV1Schema.parse(control.result);
  await waitForFakeClaudeUserText(native.logPath, text => text.includes('Durable Tasks control turn'));
  await waitFor(async () => (await fetchMessagesPage({ ...transcript, afterSeq: beforeTurn, role: 'agent' }))
    .messages.length > 0, { context: 'ordinary Session reply is committed to Postgres' });
  const worker = await home.assertKnownGoodSessionControl(account, machine);

  const client = await connectUiTriageActionClient({
    ...home.personActionConnection, accountSecret: account.auth.accountSigningSeed, withAccountLifecycle: true,
  });
  onTestFinished(() => client.close());
  await waitFor(() => client.isAccountReady(), { context: 'durable Tasks Account readiness' });
  const execute = (actionId: ActionId, input: unknown) => client.executeConfirmed(actionId, input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: client.serverId, serverIdentityId: home.serverId,
  });
  const invoke = async (actionId: ActionId, input: unknown) => {
    const result = await execute(actionId, input);
    if (!result.ok) throw createActionExecuteFailureError(result);
    return result.result;
  };

  const title = 'Concurrent claim';
  const createTask = async (fields: { title: string; blockedBy?: string[] }) => {
    const created = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.create', { fields }));
    if (created.status !== 'applied') throw new Error(`Task creation settled as ${created.status}`);
    return created;
  };
  const created = await createTask({ title });
  const taskId = created.todo.id;
  const read = InternalTaskReadOutputSchema.parse(await invoke('tasks.internal.read', { taskId }));
  expect(read).toMatchObject({ status: 'applied', todo: { id: taskId, title } });
  if (read.status !== 'applied') throw new Error('Task control read failed');

  const listed = await invoke('action.invoke', {
    action: { pluginId: 'happier.triage', localId: 'tasks/list-v1' },
    input: { v: 1, sources: { kind: 'allConfigured' }, limit: 20, order: 'newest', tasks: { completedSinceMs: 0 } },
  });
  expect(listed).toMatchObject({ window: { rows: expect.arrayContaining([
    expect.objectContaining({ observation: expect.objectContaining({
      outcome: expect.objectContaining({ kind: 'present', snapshot: expect.objectContaining({ title, assigneeLabel: null }) }),
    }) }),
  ]) } });

  const expectedVersion = read.todo.version;
  expect(expectedVersion).toEqual(expect.any(Number));
  const cliRead = await account.execute('tasks.internal.read', { taskId });
  expect(cliRead).toMatchObject({ ok: true, result: { status: 'applied', todo: { version: expectedVersion } } });
  const attempts = [{ sessionId: lead.sessionId, runId: randomUUID() }, { sessionId: worker.sessionId, runId: randomUUID() }];
  const take = (attemptBinding: typeof attempts[number]) => ({
    taskId, expectedVersion, state: 'started', claim: { kind: 'take', attemptBinding },
  });
  const race = { path: `/v1/tasks/${created.scope.accountId}/${taskId}`, writes: 0, gate: Promise.withResolvers<void>() };
  claimRace = race;
  // Hold both real HTTP writes after their reads so the losing Action sees the server's CAS refusal.
  const results = await Promise.all([
    execute('tasks.internal.transition', take(attempts[0]!)).finally(() => race.gate.resolve()),
    account.execute('tasks.internal.transition', take(attempts[1]!)).finally(() => race.gate.resolve()),
  ]);
  claimRace = undefined;
  expect.soft(home.takeRequestObservations().filter(request => request.method === 'PUT' && request.path === race.path)
    .map(request => request.statusCode).sort()).toEqual([200, 409]);
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ ok: true, result: expect.objectContaining({ status: 'applied' }) }),
    expect.objectContaining({ ok: false, errorCode: 'task_version_conflict' }),
  ]));
  const winnerIndex = results.findIndex(result => result.ok);
  const winner = results[winnerIndex];
  if (!winner?.ok) throw new Error('Claim did not settle');
  const claimed = InternalTaskMutationOutputSchema.parse(winner.result);
  if (claimed.status !== 'applied') throw new Error('Claim did not apply');
  const evicted = attempts[winnerIndex]!;
  const current = attempts[1 - winnerIndex]!;
  expect(claimed.todo.attemptBinding).toEqual(evicted);
  expect(claimed.todo.runLink).toBeUndefined();
  const released = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.transition', {
    taskId, expectedVersion: claimed.todo.version, state: 'unstarted', claim: { kind: 'release' },
  }));
  if (released.status !== 'applied') throw new Error('Release did not apply');
  expect(released.todo.attemptBinding).toBeUndefined();
  expect(released.todo.runLink).toBeUndefined();
  const retaken = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.transition', {
    ...take(current), expectedVersion: released.todo.version,
  }));
  if (retaken.status !== 'applied') throw new Error('Re-Take did not apply');
  expect(retaken.todo.attemptBinding).toEqual(current);
  expect(retaken.todo.runLink).toBeUndefined();
  const resultInput = { taskId, expectedVersion: retaken.todo.version, state: 'ready_for_review',
    claim: { kind: 'result', report: 'Verified by the claimant', branch: 'work/claim' } };
  // Test the host-side Action executor with an admitted context. The fixture
  // Run IDs do not have live approval origins in the public terminal router.
  const createRunActions = () => createActionExecutor(createCliActionDeps({
    token: account.credentials.token, credentials: account.credentials, sessionId: lead.sessionId,
    mode: account.credentials.encryption === null ? 'plain' : 'e2ee', ctx: null,
    serverId: home.serverId, serverHttpBaseUrl: home.actionServerApiUrl,
  }));
  const runActions = createRunActions();
  const settle = (attempt: typeof current, executor = runActions) => executor.execute('tasks.internal.transition', resultInput, {
    surface: 'agent', authority: 'account_automation', bypassApprovals: true,
    serverId: home.serverId, defaultSessionId: attempt.sessionId, runtimeAccountId: created.scope.accountId,
    approvalProfileId: null,
    actionCaller: { kind: 'session', sessionId: attempt.sessionId, starterDepth: 0, turnDepth: 0 },
    runtimeRunId: attempt.runId,
  });
  expect(await settle(evicted)).toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
  const wrongRun = await settle({ ...current, runId: evicted.runId });
  expect(wrongRun, JSON.stringify(wrongRun)).toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
  const settled = await settle(current);
  expect(settled).toMatchObject({ ok: true, result: {
    status: 'applied', todo: { state: 'ready_for_review', runLink: current, report: resultInput.claim.report, branch: 'work/claim' },
  } });
  // Recreate the Action executor so replay depends on persisted Task state.
  // The existing fixture still supplies synthetic Run IDs.
  const replay = createRunActions();
  expect(await settle(current, replay)).toEqual(settled);
  expect(await settle(evicted, replay)).toMatchObject({ ok: false, errorCode: 'task_claim_lost' });

  const blocker = await createTask({ title: 'Blocking predecessor' });
  const waiting = await createTask({ title: 'Waiting on predecessor', blockedBy: [blocker.todo.id] });
  const unknown = await createTask({ title: 'Unresolved blocker', blockedBy: [randomUUID()] });
  const readReady = async () => {
    const list = InternalTaskListOutputSchema.parse(await invoke('tasks.internal.list', { ready: true }));
    if (list.status !== 'ok') throw new Error(`Ready list settled as ${list.status}`);
    return list;
  };
  const before = await readReady();
  expect(before.todos.map(todo => todo.id)).not.toContain(waiting.todo.id);
  expect(before.todos.map(todo => todo.id)).not.toContain(unknown.todo.id);
  expect(before.notReadyTasks).toContainEqual({
    ownerAccountId: unknown.scope.accountId, taskId: unknown.todo.id, reason: 'blocker_unreadable',
  });
  expect(await invoke('tasks.internal.transition', {
    taskId: blocker.todo.id, state: 'completed', expectedVersion: blocker.todo.version,
  })).toMatchObject({ status: 'applied' });
  expect((await readReady()).todos.map(todo => todo.id)).toContain(waiting.todo.id);
  expect(InternalTaskDeleteOutputSchema.parse(await invoke('tasks.internal.delete', { taskId }))).toMatchObject({
    status: 'deleted', taskId,
  });
  expect(await invoke('tasks.internal.read', { taskId })).toMatchObject({ status: 'refused', reason: 'task_not_found' });
}, 360_000);

it('reopens moved, paused and reparented Tasks through the App while keeping a shared child independent', async () => {
  const home = fixture;
  if (!home) throw new Error('Task fixture did not start');
  const owner = await home.createAccount('living-job-owner');
  const guest = await home.createAccount('living-job-guest');
  const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'living-job-native'),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-json' });
  const root = repoRootDir();
  const startWorker = async (account: typeof owner) => {
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath },
      cliLaunchSpec: { command: process.execPath, cwd: root,
        args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')] },
    });
    const session = await home.assertKnownGoodSessionControl(account, machine);
    return { sessionId: session.sessionId, runId: randomUUID() };
  };
  const ownerAttempt = await startWorker(owner);
  const guestAttempt = await startWorker(guest);

  type Execute = Parameters<Parameters<typeof owner.withPersonActionClient>[0]>[0];
  const actions = (execute: Execute) => {
    const invoke = async (id: ActionId, input: unknown) => {
      const response = await execute(id, input);
      if (!response.ok) throw createActionExecuteFailureError(response);
      return response.result;
    };
    const change = async (id: 'tasks.internal.create' | 'tasks.internal.edit' | 'tasks.internal.transition', input: unknown) => {
      const result = InternalTaskMutationOutputSchema.parse(await invoke(id, input));
      if (result.status !== 'applied') throw new Error(`Task write settled as ${JSON.stringify(result)}`);
      return result;
    };
    return {
      invoke, change,
      create: (title: string, fields: { parentId?: string; group?: true; blockedBy?: string[] } = {}) =>
        change('tasks.internal.create', { fields: { title, ...fields } }),
      read: async (taskId: string, ownerAccountId?: string) =>
        InternalTaskReadOutputSchema.parse(await invoke('tasks.internal.read', { taskId, ownerAccountId })),
      children: async (ownerAccountId: string, taskId: string) => {
        const page = InternalTaskListOutputSchema.parse(await invoke('tasks.internal.list', { parent: { ownerAccountId, taskId } }));
        if (page.status !== 'ok') throw new Error(`Child list settled as ${page.status}`);
        return page.todos.map(todo => todo.id);
      },
    };
  };

  // A Task can only be shared with a person one is connected with.
  const accountIdOf = (account: typeof owner) => {
    const accountId = readAccountIdFromToken(account.credentials.token);
    if (!accountId) throw new Error('Fixture token lacks an Account id');
    return accountId;
  };
  const guestAccountId = accountIdOf(guest);
  for (const account of [owner, guest]) {
    await setUsername(home.actionServerApiUrl, account.credentials.token, `job${accountIdOf(account).replaceAll('-', '').slice(0, 12)}`);
  }
  await addFriend(home.actionServerApiUrl, owner.credentials.token, guestAccountId);
  await addFriend(home.actionServerApiUrl, guest.credentials.token, accountIdOf(owner));
  const take = (todo: { id: string; version?: number }, attemptBinding: typeof ownerAttempt) => ({
    taskId: todo.id, expectedVersion: todo.version, state: 'started', claim: { kind: 'take', attemptBinding },
  });

  const paused = await owner.withPersonActionClient(async execute => {
    const app = actions(execute);
    const job = await app.create('Original living job', { group: true });
    const ownerAccountId = job.scope.accountId;
    const phase = await app.create('Living job phase to delete', { group: true, parentId: job.todo.id });
    const nextPhase = await app.create('Living job dependent phase', { group: true, parentId: job.todo.id, blockedBy: [phase.todo.id] });
    const waiting = await app.create('Living job waiting for the phase', { parentId: nextPhase.todo.id });
    const moved = await app.create('Calibrate the living job dial', { parentId: phase.todo.id });
    const retained = await app.create('Living job child to reparent', { parentId: phase.todo.id });
    const target = await app.create('Paused destination living job', { group: true });
    const sibling = await app.create('Living job visible sibling', { parentId: target.todo.id });
    const guestChild = await app.create('Living job shared child', { parentId: target.todo.id });

    expect(await app.children(ownerAccountId, job.todo.id)).toEqual(expect.arrayContaining([phase.todo.id, nextPhase.todo.id]));
    expect(await app.children(ownerAccountId, phase.todo.id)).toEqual(expect.arrayContaining([moved.todo.id, retained.todo.id]));
    const relocated = await app.change('tasks.internal.edit', { taskId: moved.todo.id, fields: { parentId: target.todo.id } });
    expect(await app.children(ownerAccountId, phase.todo.id)).toEqual([retained.todo.id]);
    expect(await app.children(ownerAccountId, target.todo.id)).toContain(moved.todo.id);
    expect(await app.read(moved.todo.id)).toMatchObject({ todo: { parentId: target.todo.id } });

    const working = await app.change('tasks.internal.transition', take(relocated.todo, ownerAttempt));
    await app.change('tasks.internal.edit', { taskId: target.todo.id, fields: { hold: {} } });
    expect(await execute('tasks.internal.transition', take(sibling.todo, ownerAttempt)))
      .toMatchObject({ ok: false, errorCode: 'task_not_ready' });
    expect(await app.read(sibling.todo.id)).toMatchObject({ status: 'applied', todo: {
      readiness: { reason: 'on_hold', taskId: target.todo.id },
    } });

    const runActions = createActionExecutor(createCliActionDeps({
      token: owner.credentials.token, credentials: owner.credentials, sessionId: ownerAttempt.sessionId,
      mode: owner.credentials.encryption === null ? 'plain' : 'e2ee', ctx: null,
      serverId: home.serverId, serverHttpBaseUrl: home.actionServerApiUrl,
    }));
    const report = 'Completed while the job was paused';
    expect(await runActions.execute('tasks.internal.transition', { taskId: moved.todo.id, expectedVersion: working.todo.version,
      state: 'ready_for_review', claim: { kind: 'result', report } }, {
      surface: 'agent', authority: 'account_automation', bypassApprovals: true, serverId: home.serverId,
      defaultSessionId: ownerAttempt.sessionId, runtimeAccountId: ownerAccountId, approvalProfileId: null,
      actionCaller: { kind: 'session', sessionId: ownerAttempt.sessionId, starterDepth: 0, turnDepth: 0 }, runtimeRunId: ownerAttempt.runId,
    })).toMatchObject({ ok: true, result: { status: 'applied', todo: { report } } });

    const shared = await app.invoke('tasks.internal.share', { scope: job.scope, ownerAccountId, taskId: guestChild.todo.id,
      principal: { kind: 'account', accountId: guestAccountId }, accessLevel: 'edit' });
    expect(shared, JSON.stringify(shared)).toMatchObject({ status: 'applied' });
    return { ownerAccountId, job, phase, nextPhase, waiting, moved, retained, target, sibling, guestChild, report };
  });

  const { ownerAccountId, job, phase, nextPhase, waiting, moved, retained, target, sibling, guestChild, report } = paused;
  await guest.withPersonActionClient(async execute => {
    const app = actions(execute);
    const shared = await app.read(guestChild.todo.id, ownerAccountId);
    expect(shared).toMatchObject({ status: 'applied', todo: { readiness: { ready: true } } });
    if (shared.status !== 'applied') throw new Error('Shared Task was not readable');
    expect(shared.todo.parentId).toBeUndefined();
    expect(await app.read(target.todo.id, ownerAccountId)).toMatchObject({ status: 'refused' });
    expect(await app.read(sibling.todo.id, ownerAccountId)).toMatchObject({ status: 'refused' });
    const started = await app.change('tasks.internal.transition', { ...take(shared.todo, guestAttempt), ownerAccountId });
    expect(started.todo).toMatchObject({ state: 'started', attemptBinding: guestAttempt });
    expect(started.todo.parentId).toBeUndefined();
  });

  const remaining = await owner.withPersonActionClient(async execute => {
    const app = actions(execute);
    const preview = async () => {
      const result = InternalTaskReadOutputSchema.parse(await app.invoke('tasks.internal.read', { taskId: phase.todo.id, preview: { kind: 'delete' } }));
      if (result.status !== 'applied' || result.preview === undefined) throw new Error('Phase delete preview was unavailable');
      expect(result.preview).toMatchObject({ children: 1, released: [] });
      return result.preview;
    };
    const remove = (expected: Awaited<ReturnType<typeof preview>>) => app.invoke('tasks.internal.delete', { scope: job.scope, taskId: phase.todo.id, expected });
    const stale = await preview();
    await app.change('tasks.internal.edit', { taskId: retained.todo.id, fields: { title: 'Edited after preview' } });
    expect(await remove(stale)).toMatchObject({ status: 'refused', reason: 'task_graph_changed' });
    expect(await app.read(phase.todo.id)).toMatchObject({ status: 'applied' });
    expect(await app.read(retained.todo.id)).toMatchObject({ todo: { parentId: phase.todo.id, title: 'Edited after preview' } });
    expect(await app.read(nextPhase.todo.id)).toMatchObject({ todo: { blockedBy: [phase.todo.id] } });
    expect(await app.read(waiting.todo.id)).toMatchObject({ todo: { readiness: { ready: false } } });
    expect(await remove(await preview())).toMatchObject({ status: 'deleted', taskId: phase.todo.id });
    return { ownerAccountId, jobId: job.todo.id, phaseId: phase.todo.id, retainedId: retained.todo.id, nextId: nextPhase.todo.id,
      targetId: target.todo.id, movedId: moved.todo.id, siblingId: sibling.todo.id, waitingId: waiting.todo.id, report };
  });

  await owner.withPersonActionClient(async execute => {
    const reopened = actions(execute);
    expect(await reopened.read(remaining.movedId)).toMatchObject({ todo: { parentId: remaining.targetId, report: remaining.report, state: 'ready_for_review' } });
    expect(await reopened.read(remaining.siblingId)).toMatchObject({ todo: { readiness: { reason: 'on_hold', taskId: remaining.targetId } } });
    expect(await reopened.read(remaining.phaseId)).toMatchObject({ status: 'refused', reason: 'task_not_found' });
    expect(await reopened.children(remaining.ownerAccountId, remaining.jobId)).toEqual(expect.arrayContaining([remaining.retainedId, remaining.nextId]));
    expect(await reopened.read(remaining.retainedId)).toMatchObject({ todo: { parentId: remaining.jobId } });
    expect(await reopened.read(remaining.nextId)).toMatchObject({ status: 'applied', todo: { blockedBy: [remaining.retainedId] } });
    expect(await reopened.read(remaining.waitingId)).toMatchObject({ todo: { readiness: { ready: false } } });
  });
}, 720_000);

it('takes only the open part of saved live Work through Ready Automation after a lost reply', async ({ onTestFailed, signal }) => {
  const home = fixture;
  if (!home) throw new Error('Task fixture did not start');
  const account = await home.createAccount('save-live-work');
  const root = repoRootDir();
  const release = join(testDir, 'release-working-part');
  const native = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'save-live-work'), scenario: 'delegate-json', runtimeContinuityReleaseFile: release,
    captureEnvironmentKeys: [], logFullStdin: true,
  });
  const machine = await home.enrollDaemon(account, {
    env: { HAPPIER_CLAUDE_PATH: native.executablePath, ...workflowFeatures },
    cliLaunchSpec: { command: process.execPath, cwd: root,
      args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')] },
  });
  const lead = await home.assertKnownGoodSessionControl(account, machine);
  let checkpoint = 'open the Ready subscription';
  onTestFailed(() => { console.error(`Save Work journey checkpoint: ${checkpoint}`); });

  const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
  const act = async (actionId: ActionId, input: unknown, targeted = false) => {
    const response = await account.execute(actionId, input, { presentUserConfirmation: { actionId },
      ...(targeted ? { externalActionTarget: { kind: 'machine', machineId: project.machineId, project } } : {}) });
    if (!response.ok) throw createActionExecuteFailureError(response);
    return response.result;
  };
  const catalog = WorkflowEventsListOutputV1Schema.parse(await act('workflow.events.list', machine.target));
  const event = catalog.events.find(({ event }) =>
    event.identity.pluginId === 'happier.triage' && event.identity.localId === 'task-ready');
  if (!event?.observationBinding) throw new Error('Task Ready event is unavailable');
  const source = PluginEventAutomationSetupResultV1Schema.parse(await act('action.invoke', {
    action: event.setupAction.identity, expectedContributorOccurrenceId: event.setupAction.occurrenceId,
    input: { v: 1, serverId: home.serverId },
  }, true));
  const eventValue = (field: string) => ({ kind: 'trigger_event', event: event.event.identity, path: ['task', field] });
  const address = { taskId: eventValue('taskId'), ownerAccountId: eventValue('ownerAccountId') };
  const linked = await account.executeAsPerson('workflow.trigger.add', {
    target: { kind: 'inline', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [
      { kind: 'step', id: 'acquire', document: { text: '', references: [], attachments: [] },
        input: [], inputMode: 'none', result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } } },
      { kind: 'action', id: 'read', actionId: 'tasks.internal.read', input: address },
      { kind: 'action', id: 'take', actionId: 'tasks.internal.transition',
        execution: { conversation: { kind: 'from_step', producer: { blockId: 'acquire', scope: { kind: 'current' } } } },
        input: { ...address, state: { kind: 'literal', value: 'started' }, claim: { kind: 'literal', value: { kind: 'take' } },
          expectedVersion: { kind: 'result', producer: { blockId: 'read', scope: { kind: 'current' } }, path: ['todo', 'version'] } } },
    ] } },
    project,
    trigger: {
      kind: 'pluginEvent', enabled: true, eventRef: event.event.identity,
      sourceInstanceId: source.sourceInstanceId, sourceContractVersion: source.sourceContractVersion,
      sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: event.observationBinding.materializationRef },
      filter: null, maximumObservationAgeMs: null,
    },
  });
  if (!linked.ok) throw createActionExecuteFailureError(linked);
  const trigger = WorkflowTriggerWriteResultV1Schema.parse(linked.result);
  const { automationId } = trigger.set;
  await waitFor(async () => {
    const snapshot = WorkflowTriggerListResultV1Schema.parse(await act('workflow.trigger.list', { automationId, triggerId: trigger.triggerId }));
    const row = snapshot.sets.flatMap(set => set.triggers).find(row => row.id === trigger.triggerId);
    return row?.kind === 'pluginEvent' && row.sourceStatus?.state === 'observing';
  }, { context: 'Ready Automation is observing before Save', failFast: true });
  const history = async () => WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', {
    automationId, triggerId: trigger.triggerId, includeTriggerDispositions: true,
  }));
  const proxy = home.requestProxy;
  if (!proxy) throw new Error('Task HTTP recording is unavailable');
  const saveWrites = (request: RecordedHttpProxyRequest) =>
    isKvWrite(request) && request.body?.text.includes('"key":"todo.plan-') === true;

  const connect = async () => {
    const client = await connectUiTriageActionClient({
      ...home.personActionConnection, accountSecret: account.auth.accountSigningSeed, withAccountLifecycle: true,
    });
    ui = client;
    await waitFor(() => client.isAccountReady(), { context: 'signed-in App can read Work Tasks' });
    return { client, invoke: async (actionId: ActionId, input: unknown) => {
      const result = await client.executeConfirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: client.serverId, serverIdentityId: home.serverId, defaultSessionId: lead.sessionId, signal,
      });
      if (!result.ok) throw createActionExecuteFailureError(result);
      return result.result;
    } };
  };
  try {
    checkpoint = 'start real helpers and read the returned report from the lead transcript';
    const desktop = await connect();
    await desktop.invoke('follow.preferences.set', { runReportPolicy: { preset: 'everything' } });
    const start = async (instructions: string) => ExecutionRunStartResponseSchema.parse(await desktop.invoke('execution.run.start', {
      sessionId: lead.sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions, notifyParentOnCompletion: true, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    })).runId;
    const working = await start('DAEMON_RUNTIME_CONTINUITY_HOLD_BEFORE_RECEIPT_WORK: keep the first part open.');
    await waitForFakeClaudeUserText(native.logPath, text => text.includes('DAEMON_RUNTIME_CONTINUITY_HOLD_BEFORE_RECEIPT_WORK'));
    const returned = await start('Write the checked report for the second part.');
    expect(ExecutionRunWaitResultSchema.parse(await desktop.invoke('execution.run.wait', {
      sessionId: lead.sessionId, runId: returned, condition: 'terminal', timeoutSeconds: 60,
    }))).toMatchObject({ ok: true, status: 'succeeded' });

    const attempt = (runId: string) => ({ sessionId: lead.sessionId, runId });
    const stillWorking = ExecutionRunGetResponseSchema.parse(await desktop.invoke('execution.run.get', attempt(working)));
    expect(stillWorking.run.status).toBe('running');
    const readReport = async () => {
      const { items } = SessionTranscriptGetSemanticSuccessSchema.parse(await desktop.invoke('session.transcript.get', {
        sessionId: lead.sessionId, scope: 'main', includeEvents: true, includeRaw: true,
      }));
      for (const item of items) {
        const row = TranscriptRawRecordV1Schema.safeParse(item.raw);
        if (!row.success || row.data.role !== 'agent') continue;
        const { content } = row.data;
        const event = content.type === 'event' ? content.data
          : content.type === 'acp' && content.data.type === 'event' ? content.data.data : undefined;
        if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'worker-update') continue;
        const update = WorkerUpdateV1Schema.parse('update' in event ? event.update : undefined);
        if (update.workerKind === 'execution_run' && update.workerId === returned && update.ownerState === 'succeeded') {
          return readWorkerResult(update).text;
        }
      }
    };
    let report: string | undefined;
    await waitFor(async () => Boolean(report = await readReport()), {
      context: 'the returned helper report is committed in the lead transcript', failFast: true,
    });
    if (!report) throw new Error('The returned helper has no report');

    // Submit the Work payload from owner facts without mounting the App's activity roster.
    const workingKey = `run:${working}`;
    const returnedKey = `run:${returned}`;
    const openKey = 'release-notes';
    const plan = {
      sessionId: lead.sessionId,
      source: { kind: 'session_work' as const, id: workingKey },
      tasks: [
        { id: workingKey, title: 'Build the first part', work: { state: 'working', attempt: attempt(working) } },
        { id: returnedKey, title: 'Check the second part', work: { state: 'returned', attempt: attempt(returned), report } },
        { id: openKey, title: 'Add release notes' },
      ],
    };
    expect((await history()).runs).toHaveLength(0);

    checkpoint = 'lose the successful Save reply and Check on the submitting App';
    let lostReply = false;
    const restoreTransport = pushRuntimeFetchOverlay(next => async (input, init) => {
      const response = await next(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!lostReply && init?.method === 'POST' && url.pathname === '/v1/kv'
        && typeof init.body === 'string' && init.body.includes('"key":"todo.plan-') && response.status === 200) {
        lostReply = true;
        await response.body?.cancel();
        throw new TypeError('fetch failed');
      }
      return response;
    });
    try {
      const saved = InternalTaskCreateOutputSchema.parse(await desktop.invoke('tasks.internal.create', { plan }));
      expect(lostReply, 'the real successful Home reply was discarded at the App transport').toBe(true);
      expect(saved).toMatchObject({ status: 'uncertain' });
    } finally {
      restoreTransport();
    }
    const checked = InternalTaskReadOutputSchema.parse(await desktop.invoke('tasks.internal.read', { plan }));
    if (checked.status !== 'plan_applied' || !checked.jobTaskId) throw new Error(`Check failed: ${JSON.stringify(checked)}`);
    expect(checked.tasks.map(row => row.planTaskId)).toEqual(plan.tasks.map(task => task.id));
    expect(proxy.count(saveWrites)).toBe(1);

    checkpoint = 'save the same stable helper addresses from a fresh App';
    await desktop.client.close();
    ui = undefined;
    const phone = await connect();
    const replay = InternalTaskCreateOutputSchema.parse(await phone.invoke('tasks.internal.create', { plan }));
    expect(replay).toEqual({ ...checked, alreadySaved: plan.tasks.map(task => task.id) });
    expect(proxy.count(saveWrites)).toBe(1);
    const read = async (taskId: string) => {
      const result = InternalTaskReadOutputSchema.parse(await phone.invoke('tasks.internal.read', { taskId }));
      if (result.status !== 'applied') throw new Error(`Could not open ${taskId}: ${JSON.stringify(result)}`);
      return result.todo;
    };
    const partId = (key: string) => {
      const row = checked.tasks.find(task => task.planTaskId === key);
      if (!row) throw new Error(`Check omitted ${key}`);
      return row.taskId;
    };
    const openTaskId = partId(openKey);

    checkpoint = 'observe exactly one Workflow take and both untouched attempts';
    let automationRunId: string | undefined;
    await waitFor(async () => {
      const { runs } = await history();
      expect(runs.length).toBeLessThanOrEqual(1);
      automationRunId = runs[0]?.id;
      return automationRunId !== undefined;
    }, { context: 'the Ready subscription starts a Workflow for the committed work', failFast: true });
    expect(await act('workflow.run.wait', { runId: automationRunId, conditions: ['terminal'] }))
      .toMatchObject({ observation: 'terminal', run: { id: automationRunId, state: 'succeeded' } });
    const taken = await read(openTaskId);
    expect(taken).toMatchObject({ state: 'started', parentId: checked.jobTaskId,
      attemptBinding: { sessionId: expect.any(String), runId: automationRunId } });
    expect(taken.attemptBinding?.sessionId).not.toBe(lead.sessionId);
    expect(await read(checked.jobTaskId)).toMatchObject({ group: true, readiness: { reason: 'task_group' } });
    expect(await read(partId(workingKey))).toMatchObject({ state: 'started', parentId: checked.jobTaskId,
      attemptBinding: { sessionId: lead.sessionId, runId: working } });
    expect(await read(partId(returnedKey))).toMatchObject({ state: 'ready_for_review', parentId: checked.jobTaskId,
      report, lastReturned: { by: attempt(returned), addedAtSave: true }, runLink: { sessionId: lead.sessionId, runId: returned } });
    const listed = InternalTaskListOutputSchema.parse(await phone.invoke('tasks.internal.list', {}));
    if (listed.status !== 'ok') throw new Error(`Task list failed: ${JSON.stringify(listed)}`);
    expect(listed.todos.map(todo => todo.id).sort()).toEqual([checked.jobTaskId, ...checked.tasks.map(row => row.taskId)].sort());
    const observed = await history();
    expect(observed.runs.map(run => run.id)).toEqual([automationRunId]);
    expect(observed.triggerDispositions?.filter(row => row.disposition === 'admitted_ran'))
      .toEqual([expect.objectContaining({ runId: automationRunId })]);
  } finally {
    await writeFile(release, '');
  }
}, 360_000);
