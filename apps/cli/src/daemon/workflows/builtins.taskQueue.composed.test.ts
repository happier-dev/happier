import { engine, defaultWorkspace, accepted, harness, taskResultActionDefinitions } from './builtins.composed.testkit';
import { TodoItemV1Schema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import { describe, expect, it, vi } from 'vitest';
import { type ActionExecutorContext, ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { InternalTaskPlanCreateAppliedSchema, type InternalTaskStartChoiceV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { PlanOutputV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { getWorkflowStarterExamplesV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { workflowInvocationKey } from './coordinator';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('works both free Tasks in a job once and leaves the waiting Task alone', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'work-through-a-job');
    if (!starter) throw new Error('Expected the job starter');
    const scope = { serverId: 'home', accountId: 'account' };
    const todos = [
      { id: 'job', title: 'Job', group: true },
      { id: 'phase', title: 'Phase', group: true, parentId: 'job' },
      { id: 'first', title: 'First free Task', parentId: 'phase' },
      { id: 'second', title: 'Second free Task', parentId: 'job' },
      { id: 'waiting', title: 'Waiting Task', parentId: 'phase', blockedBy: ['first'] },
    ].map(fields => createTodoItemV1(fields, 1));
    const rows = new Map<string, AccountJsonKvRow>(todos.map(todo => [
      `todo.${todo.id}`, { key: `todo.${todo.id}`, value: todo, version: 1 },
    ]));
    const read = (key: string) => rows.get(key) ?? { key, value: null, version: -1 };
    const port: AccountJsonKvCollectionPort = {
      read: async key => read(key),
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const errors = mutations.map(row => read(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
        if (errors.length > 0) return { success: false, errors };
        const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) rows.set(row.key, row);
        return { success: true, results };
      },
    };
    const h = harness({
      workSessionId: 'job-work-session',
      originalCommittedRevision: 'a'.repeat(40),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'tasks.internal.transition': ['agent'],
      } }),
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/fixture/job', checkoutRootPath: '/fixture/job', branchName: 'job' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      internalTaskAction: async ({ actionId, input, claimant, context }) => executeInternalTaskAction({
        actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart, scope, port, requireCurrent() {}, createId: () => 'unused',
      }),
      session: () => 'Work and checks finished',
      agentResult: 'Job summary',
    });
    const waiting = structuredClone(read('todo.waiting'));
    const inputs = { taskId: 'job', ownerAccountId: scope.accountId };
    await expect(h.run(starter.definition, inputs, false, 'job-first-start')).resolves.toMatchObject({ state: 'succeeded' });
    for (const id of ['first', 'second']) {
      expect(read(`todo.${id}`)).toMatchObject({ version: 3, value: {
        state: 'ready_for_review', report: 'Work and checks finished',
      } });
    }
    expect(read('todo.waiting')).toEqual(waiting);
    const afterFirstStart = structuredClone(rows);
    await expect(h.run(starter.definition, inputs, false, 'job-second-start')).resolves.toMatchObject({ state: 'succeeded' });
    expect(rows).toEqual(afterFirstStart);
    expect(h.sessionInputs.filter(input => input.stepId === 'work-task')).toHaveLength(2);
  });

  it('compiles the labelled queue with Task result posting enabled', async () => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'work-a-labelled-queue');
    if (!starter) throw new Error('Expected the labelled queue starter');
    await expect(accepted(starter.definition, { base: 'main', reviewEngine: engine, postResult: true }, false, false,
      { contributedActions: taskResultActionDefinitions() })).resolves.toMatchObject({ inputs: { postResult: true } });
  });

  it('returns the labelled Task when a push moves the PR head before settlement', () => withTempDir('happier-queue-pr-', async repository => {
    runGit(repository, ['init', '--initial-branch=main']);
    runGit(repository, ['config', 'user.name', 'Workflow Test']);
    runGit(repository, ['config', 'user.email', 'workflow-test@example.invalid']);
    runGit(repository, ['commit', '--allow-empty', '-m', 'Project base']);
    const originalCommittedRevision = runGit(repository, ['rev-parse', 'HEAD']);
    runGit(repository, ['checkout', '-b', 'feature']);
    await writeFile(join(repository, 'queue.txt'), 'Queue fix\n');
    runGit(repository, ['add', 'queue.txt']);
    runGit(repository, ['commit', '-m', 'Queue fix']);
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'work-a-labelled-queue');
    if (!starter?.eventSeed) throw new Error('Expected the labelled queue starter and its event');
    const scope = { serverId: 'home', accountId: 'account' };
    const taskId = 'ready-to-work';
    const taskKey = `todo.${taskId}`;
    const rows = new Map<string, AccountJsonKvRow>([[taskKey, {
      key: taskKey, value: createTodoItemV1({ id: taskId, title: 'Fix the queue' }, 1), version: 1,
    }]]);
    const read = (key: string) => rows.get(key) ?? { key, value: null, version: -1 };
    const port: AccountJsonKvCollectionPort = {
      read: async key => read(key),
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const errors = mutations.map(row => read(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
        if (errors.length > 0) return { success: false, errors };
        const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of results) rows.set(row.key, row);
        return { success: true, results };
      },
    };
    const url = 'https://example.test/pr/1';
    const headSha = runGit(repository, ['rev-parse', 'HEAD']);
    const laterHead = 'c'.repeat(40);
    let liveHead = headSha;
    const runId = 'labelled-task-run';
    const h = harness({
      workSessionId: 'queue-worker',
      projectDirectory: repository,
      openedPullRequestHead: headSha,
      originalCommittedRevision,
      realReviewComparison: true,
      checks: ['Findings'],
      onInvocationCommitted: invocation => {
        if (invocation.blockId === 'open-pr' && invocation.lifecycle === 'completed') liveHead = laterHead;
      },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'tasks.internal.transition': ['agent'], 'scm.remote.push': ['agent'], 'scm.pullRequest.openOrReuse': ['agent'],
      } }),
      workspaceScm: {
        realizeWorktree: async () => ({ directory: repository, checkoutRootPath: repository, branchName: 'feature' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      internalTaskAction: async ({ actionId, input, claimant, context }) => executeInternalTaskAction({
        actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart, scope, port, requireCurrent() {}, createId: () => 'unused',
        linkedEvidence: {
          readPullRequest: async () => ({ url, state: 'open', headBranch: 'feature', headSha: liveHead }),
          readDeployment: async () => null,
          compareCommit: async () => undefined,
        },
      }),
      session: id => id === 'fix' ? { ready: true, branch: 'feature', title: 'Fix the queue', body: 'Details' } : 'Findings',
    });
    const snapshot = await accepted(starter.definition, { base: 'main', reviewEngine: engine }, false, false, {
      contributedActions: taskResultActionDefinitions(),
      authenticatedStarterV1: { requestRef: 'labelled-task-request', requester: scope },
      workspaceTarget: { project: { ...defaultWorkspace, directory: repository, checkoutRootPath: repository }, originalCommittedRevision },
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }),
        eventOccurrence: { event: starter.eventSeed.eventRef, payload: { task: { taskId, ownerAccountId: scope.accountId } } } },
    });
    const outcome = await runWithScmAccountScope(scope.accountId, () => runWithRealGitScmRuntime(() => h.runAccepted(snapshot, false, runId)));
    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(liveHead).toBe(laterHead);
    const finish = h.store.list().find(invocation => invocation.blockId === 'finish-task')?.result;
    expect(finish, JSON.stringify(finish)).toMatchObject({ status: 'applied' });
    const returned = read(taskKey).value;
    expect(returned).toMatchObject({
      state: 'ready_for_review', runLink: { runId }, handoff: { prRef: { url, headSha } },
    });
    expect(returned).not.toHaveProperty('attemptBinding');
  }));

  it.each(['returned', 'ordinary blocker', 'missing ref', 'never returned', 'canceled predecessor', 'merged predecessor', 'reopened after merge', 'replay from Session start', 'foreign replay from Session start',
    'chosen branch', 'chosen default', 'returned without a branch, default chosen', 'returned without a branch, branch chosen',
    'reopened before choosing a branch', 'reopened before choosing the default', 'ordinary blocker with a choice', 'pause with a choice', 'resumed worker',
    'Session requester', 'ungranted Session requester'] as const)(
    'starts Workflow Task work from the saved plan with %s',
    (scenario) => withTempDir('happier-workflow-task-base-', async root => {
      const repository = join(root, 'repository');
      await mkdir(repository);
      runGit(repository, ['init', '--initial-branch=main']);
      runGit(repository, ['config', 'user.name', 'Workflow Test']);
      runGit(repository, ['config', 'user.email', 'workflow-test@example.invalid']);
      runGit(repository, ['commit', '--allow-empty', '-m', 'Project base']);
      const foreignReplay = scenario === 'foreign replay from Session start';
      const replays = scenario === 'replay from Session start' || foreignReplay;
      const reopenedAfterChooser = scenario === 'reopened before choosing a branch' || scenario === 'reopened before choosing the default';
      const reopened = reopenedAfterChooser || scenario === 'reopened after merge';
      const chooseBranch = scenario === 'chosen branch' || scenario === 'reopened before choosing a branch'
        || scenario === 'returned without a branch, branch chosen';
      const missingReturnedBranch = reopenedAfterChooser || scenario === 'returned without a branch, default chosen'
        || scenario === 'returned without a branch, branch chosen';
      let originalCommittedRevision = runGit(repository, ['rev-parse', 'HEAD']);
      const predecessorBranch = 'prepare-deployment';
      runGit(repository, ['checkout', '-b', predecessorBranch]);
      await writeFile(join(repository, 'predecessor.txt'), 'Only the predecessor committed this file.\n');
      runGit(repository, ['add', 'predecessor.txt']);
      runGit(repository, ['commit', '-m', 'Predecessor result']);
      const predecessorRevision = runGit(repository, ['rev-parse', 'HEAD']);
      runGit(repository, ['checkout', 'main']);
      const replacementBranch = 'replacement-base';
      if (chooseBranch) {
        runGit(repository, ['checkout', '-b', replacementBranch]);
        await writeFile(join(repository, 'replacement.txt'), 'The chosen base committed this file.\n');
        runGit(repository, ['add', 'replacement.txt']);
        runGit(repository, ['commit', '-m', 'Replacement base']);
        runGit(repository, ['checkout', 'main']);
      }

      const scope = { serverId: 'home', accountId: 'owner' };
      const rows = new Map<string, AccountJsonKvRow>();
      const read = (key: string) => rows.get(key) ?? { key, value: null, version: -1 };
      const port: AccountJsonKvCollectionPort = {
        read: async key => read(key),
        list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
        mutate: async mutations => {
          const errors = mutations.map(row => read(row.key)).filter((row, i) => row.version !== mutations[i]!.version);
          if (errors.length > 0) return { success: false, errors };
          const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
          for (const row of results) rows.set(row.key, row);
          return { success: true, results };
        },
      };
      const ownerAction = (actionId: 'tasks.internal.create' | 'tasks.internal.edit' | 'tasks.internal.read' | 'tasks.internal.transition', input: unknown,
        claimant?: { sessionId: string; runId?: string }) => executeInternalTaskAction({
        actionId, input, claimant, scope, port, requireCurrent() {}, createId: () => 'unused',
      });
      const plan = PlanOutputV1Schema.parse({
        runRef: { runId: 'deployment-plan', callId: 'plan-call', backendId: 'planner' },
        summary: 'Prepare and test the deployment', sections: [], generatedAtMs: 1,
        tasks: [
          { id: 'prepare', title: 'Prepare the deployment' },
          { id: 'build', title: 'Build on the preparation', blockedBy: ['prepare'], baseFromTaskId: 'prepare' },
          { id: 'verify', title: 'Verify the completed preparation', blockedBy: ['prepare'] },
        ],
      });
      const saved = InternalTaskPlanCreateAppliedSchema.parse(await ownerAction('tasks.internal.create', {
        plan: { source: { kind: 'plan_run', id: plan.runRef.runId }, sessionId: 'lead-session', tasks: plan.tasks },
      }));
      const lookup = (localId: string) => {
        const mapped = saved.tasks.find(({ planTaskId }) => planTaskId === localId);
        if (!mapped) throw new Error(`The plan did not save Task ${localId}`);
        return mapped.taskId;
      };
      const predecessorId = lookup('prepare');
      const ordinaryBlocker = scenario === 'ordinary blocker' || scenario === 'ordinary blocker with a choice';
      const targetId = lookup(ordinaryBlocker ? 'verify' : 'build');
      const predecessorRow = () => read(`todo.${predecessorId}`);
      if (scenario === 'pause with a choice') {
        expect(await ownerAction('tasks.internal.edit', { taskId: targetId,
          expectedVersion: read(`todo.${targetId}`).version, fields: { hold: { reason: 'Too early to deploy' } },
        })).toMatchObject({ status: 'applied' });
      }
      if (scenario !== 'never returned' && scenario !== 'pause with a choice') {
        const claimant = { sessionId: 'predecessor-worker', runId: 'predecessor-run' };
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'started', claim: { kind: 'take' },
        }, claimant)).toMatchObject({ status: 'applied' });
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'ready_for_review',
          claim: { kind: 'result', report: 'Preparation is ready', ...(missingReturnedBranch ? {} : { branch: predecessorBranch }) },
        }, claimant)).toMatchObject({ status: 'applied', todo: { state: 'ready_for_review' } });
        if (missingReturnedBranch) {
          expect(await ownerAction('tasks.internal.read', { taskId: targetId, start: {} })).toMatchObject({
            status: 'refused', reason: 'task_base_unavailable', baseUnavailable: {
              predecessor: { ownerAccountId: scope.accountId, taskId: predecessorId }, choices: ['branch', 'default'],
            },
          });
        } else {
          expect(predecessorRow().value).toHaveProperty('branch', predecessorBranch);
        }
        if (reopenedAfterChooser) {
          expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
            expectedVersion: predecessorRow().version, state: 'started', claim: {
              kind: 'take', replaceAttempt: claimant, attemptBinding: { sessionId: 'correction-worker' }, requestChanges: true,
            },
          })).toMatchObject({ status: 'applied', todo: { state: 'started' } });
          expect(await ownerAction('tasks.internal.read', { taskId: targetId, start: {} })).toEqual({
            status: 'refused', reason: 'blocker_not_terminal', blockerTitles: ['Prepare the deployment'],
          });
        }
        if (scenario === 'merged predecessor' || scenario === 'reopened after merge') {
          runGit(repository, ['merge', '--squash', predecessorBranch]);
          runGit(repository, ['commit', '-m', 'Land the predecessor']);
          const mergeCommitSha = runGit(repository, ['rev-parse', 'HEAD']);
          runGit(repository, ['commit', '--allow-empty', '-m', 'Advance the project branch']);
          originalCommittedRevision = runGit(repository, ['rev-parse', 'HEAD']);
          const { key, version, value } = predecessorRow();
          expect(await port.mutate([{ key, version, value: {
            ...TodoItemV1Schema.parse(value), done: true, state: 'completed',
            handoff: { kind: 'mark_completed_on_merge', prRef: { url: 'https://example.invalid/pr/1' },
              taskId: predecessorId, attempt: claimant, mergeCommitSha },
          } }])).toMatchObject({ success: true });
          if (scenario === 'reopened after merge') {
            expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
              expectedVersion: predecessorRow().version, state: 'unstarted', requestChanges: true,
            })).toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
            expect(predecessorRow().value).toHaveProperty('handoff.mergeCommitSha', mergeCommitSha);
          }
        }
        if (scenario === 'missing ref' || scenario === 'chosen branch' || scenario === 'merged predecessor'
          || replays) runGit(repository, ['branch', '-D', predecessorBranch]);
        if (scenario === 'canceled predecessor') {
          expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
            expectedVersion: predecessorRow().version, state: 'canceled',
          })).toMatchObject({ status: 'applied' });
        }
      }

      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
      if (!starter) throw new Error('Expected the incident starter');
      const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: scope.serverId, projectSourceId: 'source' });
      const interruption = new AbortController();
      const workerDirectories: string[] = [];
      const taskActions: string[] = [];
      const workerBases: Array<ActionExecutorContext['sessionStartBaseProvenance']> = [];
      const ungranted = scenario === 'ungranted Session requester';
      const requester = ungranted || scenario === 'Session requester';
      const actorAccountId = ungranted ? 'ungranted-guest' : scope.accountId;
      const installedAccountId = requester ? 'installed-custodian' : scope.accountId;
      const unexpectedCrypto = () => { throw new Error('No encrypted Task content was admitted'); };
      const requireCurrent = () => {};
      const h = harness({
        accountId: installedAccountId,
        ...(requester ? { machineAdmission: { actorAccountId, custodianAccountId: installedAccountId,
          machineId: defaultWorkspace.machineId, installationId: '00000000-0000-4000-8000-000000000a13',
          role: 'manage', encryptionMode: 'plain' } } : {}),
        projectDirectory: repository,
        observeWorkerWorkspace: ({ directory }, base) => {
          workerDirectories.push(directory);
          workerBases.push(base);
        },
        onInvocationCommitted: row => {
          if (scenario === 'resumed worker' && row.blockId === 'acquire-work-session' && row.workspace?.descriptor && !row.execution) {
            interruption.abort();
          }
        },
        originalCommittedRevision,
        workspaceScm: createGitWorkflowWorkspaceTestDependencies(),
        workSessionId: 'incident-worker',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'tasks.internal.transition': ['agent'],
        } }),
        deploymentAction: async () => ({ ok: true, environment, targetLinks: [] }),
        internalTaskAction: async ({ actionId, input, claimant, context }) => {
          taskActions.push(actionId);
          if (requester) expect(context).toMatchObject({
            actionCaller: { kind: 'workflowRun', authorization: { principal: { kind: 'session', sessionId: 'requester-session' } } },
            machineAdmission: { actorAccountId, custodianAccountId: installedAccountId },
          });
          const accountId = context?.machineAdmission?.actorAccountId ?? installedAccountId;
          // The Home answers the exact requester-bound read without exposing the private Task.
          const resources = accountId === scope.accountId ? undefined : {
            accountId, requireCurrent,
            request: async () => ({ status: 404, body: { error: 'task_not_found' } }),
            crypto: { randomBytes: unexpectedCrypto, openAccount: unexpectedCrypto, sealAccount: unexpectedCrypto,
              openKey: unexpectedCrypto, open: unexpectedCrypto, seal: unexpectedCrypto },
          };
          return await executeInternalTaskAction({ actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart,
            scope: { serverId: scope.serverId, accountId }, port, requireCurrent, createId: () => 'unused',
            ...(resources ? { resources } : {}) });
        },
        session: id => id === 'fix' ? { ready: false, branch: 'worker', title: 'Work in progress', body: 'Details' } : 'Findings',
      });
      const originDeclaration = TRIAGE_MANIFEST.contributes.actions.find(
        action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1,
      );
      if (!originDeclaration) throw new Error('Expected the Task origin Action');
      const choice: InternalTaskStartChoiceV1 | undefined = chooseBranch ? { kind: 'branch', ref: replacementBranch }
        : scenario === 'chosen default' || scenario === 'returned without a branch, default chosen' || reopened
          || scenario === 'ordinary blocker with a choice' || scenario === 'pause with a choice'
          ? { kind: 'default' } : undefined;
      const definition: WorkflowDefinitionV1 = choice ? { ...starter.definition, blocks: starter.definition.blocks.map(block =>
        block.kind === 'action' && block.actionId === 'tasks.internal.read'
          ? { ...block, input: { ...block.input, start: { kind: 'literal', value: { base: choice } } } } : block),
      } : starter.definition;
      const snapshot = await accepted(definition, { taskId: targetId, ownerAccountId: scope.accountId,
        environment: { serverId: scope.serverId, environmentId: environment.id }, base: 'main', reviewEngine: engine,
      }, false, false, {
        ...(requester ? { authorization: { principal: { kind: 'session', sessionId: 'requester-session' } } } : {}),
        contributedActions: [projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, originDeclaration), ...taskResultActionDefinitions()],
      });
      const before = runGit(repository, ['worktree', 'list', '--porcelain']);
      const originalTask = read(`todo.${targetId}`);
      const sourceRunId = 'c0c01212-9bc5-4efe-a8ed-b8ff8a399914';
      const start = () => h.runAccepted(snapshot, false, sourceRunId, interruption.signal);
      let outcome: Awaited<ReturnType<typeof start>>;
      if (scenario === 'resumed worker') {
        await expect(start()).rejects.toThrow('runtime_interrupted');
        expect(workerDirectories).toEqual([]);
        expect(taskActions).toEqual(['tasks.internal.read']);
        expect(await ownerAction('tasks.internal.transition', { taskId: predecessorId,
          expectedVersion: predecessorRow().version, state: 'canceled',
        })).toMatchObject({ status: 'applied' });
        outcome = await h.runRetained(sourceRunId);
      } else if (replays) {
        await expect(start()).resolves.toMatchObject({ state: 'interrupted', reason: 'task_base_unavailable' });
        const cut = h.store.list().find(row => row.blockId === 'acquire-work-session')!;
        expect(cut).toMatchObject({ reason: 'task_base_unavailable' });
        const root = workflowInvocationKey({ runId: sourceRunId, blockId: '$root', scope: [], attempt: 0 });
        const facts = await Promise.all([...new Set([root, ...h.store.list().map(row => row.recordId)])].map(async id => {
          const { index, progress } = (await h.store.readInvocationBindingRow(id))!;
          const { attempt, blockKind, invocationPath, frame, container, result } = progress;
          return { index, progress: { attempt, blockKind, invocationPath,
            ...(frame === undefined ? {} : { frame }),
            ...(container === undefined || index.id === cut.recordId ? {} : { container }),
            ...(result === undefined || index.lifecycle !== 'completed' ? {} : { result }),
          } };
        }));
        runGit(repository, ['branch', predecessorBranch, predecessorRevision]);
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const nextRunId = 'd47661d6-e1fd-482b-8fa4-9da4683ef74a';
        outcome = await h.runAccepted({ ...snapshot,
          origin: { kind: 'direct', authenticatedStarterV1: {
            requestRef: 'restart-task-work',
            requester: { serverId: 'stack_main__id_default', accountId: foreignReplay ? 'other-account' : scope.accountId },
          } },
          executionSeed: { kind: 'replay', fromOccurrencePath: cut.path,
          source: { seededFromRunId: sourceRunId, sourceAttemptId: cut.recordId, definition: snapshot.authoredDefinition,
            frozenChildren: snapshot.frozenChildren, inputs: snapshot.inputs, facts },
          },
        }, false, nextRunId);
        if (foreignReplay) {
          expect(outcome).toMatchObject({ state: 'interrupted', reason: 'source_workspace_unavailable' });
          expect(workerDirectories).toEqual([]);
          expect(runGit(repository, ['worktree', 'list', '--porcelain'])).toBe(before);
          expect(taskActions).toEqual(['tasks.internal.read']);
          return;
        }
      } else {
        outcome = await start();
      }
      const worktrees = runGit(repository, ['worktree', 'list', '--porcelain']);
      expect.soft(taskActions.filter(actionId => actionId === 'tasks.internal.read')).toHaveLength(1);
      if (ordinaryBlocker || scenario === 'missing ref' || scenario === 'never returned'
        || scenario === 'canceled predecessor' || scenario === 'pause with a choice' || reopened || ungranted) {
        expect.soft(workerDirectories, JSON.stringify(outcome)).toEqual([]);
        expect.soft(worktrees).toBe(before);
        expect.soft(h.sessionInputs).toEqual([]);
        expect(taskActions).toEqual(['tasks.internal.read']);
        expect(read(`todo.${targetId}`)).toEqual(originalTask);
        if (scenario === 'missing ref' || scenario === 'canceled predecessor') {
          const refusalRow = h.store.list().find(row => row.blockId === (
            scenario === 'missing ref' ? 'acquire-work-session' : 'read-task'
          ));
          expect(refusalRow).toMatchObject({ reason: 'task_base_unavailable', result: {
            status: 'refused', reason: 'task_base_unavailable',
            baseUnavailable: { predecessor: { ownerAccountId: scope.accountId, taskId: predecessorId }, choices: ['branch', 'default'] },
          } });
        } else {
          const reason = ungranted ? 'task_not_found'
            : ordinaryBlocker || reopened || scenario === 'never returned' ? 'blocker_not_terminal' : 'on_hold';
          expect(h.store.list().find(row => row.blockId === 'read-task')).toMatchObject({
            reason, result: { status: 'refused', reason,
              ...(reason === 'blocker_not_terminal' ? { blockerTitles: ['Prepare the deployment'] } : {}) },
          });
        }
        return;
      }
      const newWorktrees = worktrees.split('\n').filter(line => line.startsWith('worktree ') && !before.includes(line));
      expect(newWorktrees, JSON.stringify(outcome)).toHaveLength(1);
      const workerDirectory = newWorktrees[0]!.slice('worktree '.length);
      expect(workerDirectories).toEqual([workerDirectory]);
      expect(h.store.list().find(row => row.blockId === 'take-task')?.result).toMatchObject({ status: 'applied', scope });
      const usesProjectBranch = scenario === 'merged predecessor';
      expect(workerBases).toEqual([usesProjectBranch ? undefined
        : choice?.kind === 'default' ? 'project' : choice?.kind === 'branch' ? 'composer' : 'predecessor']);
      if (choice?.kind === 'default' || usesProjectBranch) {
        expect(runGit(workerDirectory, ['rev-parse', 'HEAD'])).toBe(originalCommittedRevision);
      } else if (choice?.kind === 'branch') {
        await expect(readFile(join(workerDirectory, 'replacement.txt'), 'utf8')).resolves.toBe('The chosen base committed this file.\n');
      } else {
        await expect(readFile(join(workerDirectory, 'predecessor.txt'), 'utf8')).resolves.toBe('Only the predecessor committed this file.\n');
      }
    }),
  );
});
