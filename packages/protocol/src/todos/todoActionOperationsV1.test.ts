import { ARTIFACT_GET_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '../artifacts/artifactKindV1.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '../actions/actionIdsReviewHumanV1.js';
import { ReviewReviewersSetInputV1Schema } from '../reviews/reviewHumanV1.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewArtifactV1.js';
import { InternalTaskListOutputSchema, InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema } from '../actions/internalTaskActions.js';
import { InternalTaskStartAdmissionV1Schema } from './todoStartV1.js';
import { ReviewCommentListActionRequestV1Schema } from '../reviews/comments/actions.js';
import { deriveSessionRecordAssociationKeyV1 } from '../sessions/listing/recordHistory.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { ReviewCommentV1Schema } from '../reviews/comments/v1.js';
import { buildManagedSessionDefaultsContext } from '../teams/managedDefaults.js';
import { ActionsSettingsV1Schema } from '../actions/actionSettings.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { describe, expect, it, vi } from 'vitest';
import type { ActionId } from '../actions/actionIds.js';
import type { ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { projectSessionAllowedOutcome } from '../actions/executor/sessionAllowedOutcome.js';
import { createTodoLinkedEvidenceReaderV1 } from '../actions/executor/taskLinkedEvidence.js';
import { createActionExecutorWithEmptyAutomationPort } from '../actions/executor/actionAutomationAdmission.testkit.js';
import type { ActionExecutorContext } from '../actions/executor/types.js';
import type { ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { createDeploymentReceiptHeaderV1 } from '../testing/deploymentHeaderFixturesV1.js';
import { createTaskAcceptanceSelectionV1, executeInternalTaskAction, executeInternalTaskReorder, type AccountJsonKvCollectionPort } from './todoActionOperationsV1.js';
import { TODO_LABEL_CATALOG_KEY_V1 } from './todoLabelColoursV1.js';
import { TaskResourceMutateRequestV1Schema, TaskResourceSelectionV1Schema, type TaskResourceV1 } from './taskResourceV1.js';
import { applyTodoSessionLinkV1, buildTodoSessionLinkKeyV1, createTodoItemV1, createTodoStateReaderV1,
  digestTodoWorkerSessionIdV1, makeTodoGiveBackTakeKeyV1, hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, selectTodoStatusSessionsV1, TodoItemV1Schema } from './todoSessionLinkV1.js';
import { getUsageQueryKey } from '../inputs/usageQuery.js';
import { aggregateUsageContributionCosts, createEmptyUsageTokens } from '../usage/usageAggregation.js';
import { serializeUsageCostBasis } from '../usage/usageCostFacts.js';
import { checkWorkSpendingLimitV1, type WorkSpendingLimitCheckV1 } from '../usage/workSpendingLimitV1.js';
import { getWorkflowStarterExamplesV1 } from '../workflows/builtins/catalog.js';
import { collectWorkflowLeavesV1 } from '../workflows/workflowDestinationsV1.js';
import { renderWorkflowActionTextV1 } from '../workflows/workflowActionTextV1.js';

describe('Internal Task Action revisions', () => {
  it.each([
    ['held', 'task_claimed'],
    ['waiting', 'blocker_not_terminal'],
    ['in review', 'task_review_pending'],
    ['finished', 'task_terminal'],
    ['renamed', 'task_version_conflict'],
  ])('refuses a stale Start with the current reason when the Task is %s', async (scenario, reason) => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const task = createTodoItemV1({ id: 'piece', title: 'The piece' }, 1);
    const value = scenario === 'held' ? { ...task, state: 'started', attemptBinding: { sessionId: 'other' }, claimedAt: 1 }
      : scenario === 'waiting' ? { ...task, blockedBy: ['predecessor'] }
      : scenario === 'in review' ? { ...task, state: 'ready_for_review' }
      : scenario === 'finished' ? { ...task, state: 'completed', done: true }
      : { ...task, title: 'Renamed' };
    rows.set('todo.piece', { key: 'todo.piece', version: 2, value });
    rows.set('todo.predecessor', { key: 'todo.predecessor', version: 1,
      value: createTodoItemV1({ id: 'predecessor', title: 'Predecessor' }, 1) });
    const read = (expectedVersion: number, replaceAttempt?: { sessionId: string }) => executeInternalTaskAction({ actionId: 'tasks.internal.read',
      input: { taskId: task.id, start: { expectedVersion, ...(replaceAttempt === undefined ? {} : { replaceAttempt }) } },
      scope, port, requireCurrent() {}, createId: () => 'unused' });
    expect(await read(1)).toMatchObject({ status: 'refused', reason });
    if (scenario === 'waiting') {
      expect(InternalTaskReadOutputSchema.parse(await read(1, { sessionId: 'lost' }))).toEqual({
        status: 'refused', reason: 'blocker_not_terminal', currentTask: { version: 2, title: 'The piece' }, blockerTitles: ['Predecessor'],
      });
    }
    if (scenario === 'renamed') expect(await read(2)).toMatchObject({ status: 'applied', todo: { title: 'Renamed' } });
    expect(rows.get('todo.piece')?.version).toBe(2);
  });

  it('says why an automated Start or Take refuses, and still lets a person start Backlog work', async () => {
    const { port, rows } = planGraphFixture();
    for (const fields of [
      { id: 'backlog', title: 'Backlog item', state: 'backlog' as const },
      { id: 'waiting', title: 'Waiting item', blockedBy: ['backlog'] },
    ]) {
      const key = `todo.${fields.id}`;
      rows.set(key, { key, version: 1, value: createTodoItemV1(fields, 1) });
    }
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {},
      createId: () => 'unused', claimant: { sessionId: 'worker' } };
    const cause = { kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
      occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 } } as const;
    for (const [taskId, reason, blockerTitles] of [
      ['backlog', 'task_in_backlog', undefined],
      ['waiting', 'blocker_not_terminal', ['Backlog item']],
    ] as const) {
      const refusal = { status: 'refused', reason, ...(blockerTitles === undefined ? {} : { blockerTitles }) };
      expect.soft(await executeInternalTaskAction({ ...base, workflowAutomationCause: cause, actionId: 'tasks.internal.read',
        input: { taskId, start: { expectedVersion: 1 } },
      })).toEqual(refusal);
      expect.soft(await executeInternalTaskAction({ ...base, workflowAutomationCause: cause, actionId: 'tasks.internal.transition',
        input: { taskId, expectedVersion: 1, state: 'started', claim: { kind: 'take' } },
      })).toEqual(refusal);
    }
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: { taskId: 'backlog', expectedVersion: 1, state: 'started', claim: { kind: 'take' } },
    })).toMatchObject({ status: 'applied', todo: { state: 'started' } });
  });

  it.each([
    { title: 'App press', context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
      actor: { kind: 'person', accountId: 'owner' } },
    { title: 'Triage press', context: { surface: 'plugin', actionCaller: {
      kind: 'plugin', pluginId: 'triage', startedBy: 'user',
    } }, actor: { kind: 'person', accountId: 'owner' } },
    { title: 'background plugin', context: { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'triage' } } },
    { title: 'Session', context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'finisher' } },
      actor: { kind: 'session', sessionId: 'finisher' } },
    { title: 'Automation', context: { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' } } },
    { title: 'Workflow', context: { surface: 'agent', actionCaller: { kind: 'workflowRun', runId: 'workflow',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } },
    { title: 'Run', context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'carrier' }, runtimeRunId: 'detached' } },
    { title: 'unknown caller', context: { surface: 'mcp' } },
  ] satisfies Array<{ title: string; context: ActionExecutorContext; actor?: object }>)(
    'records only the known completion actor for $title and keeps the first completion', async ({ context, actor }) => {
      const { port, rows } = planGraphFixture();
      const scope = { serverId: 'home', accountId: 'owner' };
      const stored = createTodoItemV1({ id: 'task', title: 'Original' }, 1);
      const sibling = { future: { label: 'Keep this' } };
      rows.set('todo.task', { key: 'todo.task', version: 1, value: { ...stored, ...sibling } });
      rows.set('todo.group', { key: 'todo.group', version: 1,
        value: createTodoItemV1({ id: 'group', title: 'Group', group: true }, 1) });
      const executor = createActionExecutor({
        internalTaskAction: async args => executeInternalTaskAction({ ...args, scope, port, requireCurrent() {}, createId: () => 'unused' }),
      } as ActionExecutorDeps);
      const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'owner' } as const;
      const transition = (state: string, origin: ActionExecutorContext) =>
        executor.execute('tasks.internal.transition', { taskId: 'task', state }, origin);
      const result = await transition('completed', { ...context, runtimeAccountId: 'owner' });
      expect(result).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'completed', completedAt: expect.any(Number) } } });
      const first = (await port.read('todo.task')).value;
      if (actor === undefined) expect(first).not.toHaveProperty('completedBy');
      else expect(first).toHaveProperty('completedBy', actor);
      const clock = vi.spyOn(Date, 'now').mockReturnValue((first as { completedAt: number }).completedAt + 1);
      const repeated = await transition('completed', person).finally(() => clock.mockRestore());
      expect(repeated).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'completed' } } });
      expect((await port.read('todo.task')).value).toHaveProperty('completedAt', (first as { completedAt: number }).completedAt);
      if (actor === undefined) expect((await port.read('todo.task')).value).not.toHaveProperty('completedBy');
      else {
        for (const fields of [{ title: 'Renamed' }, { parentId: 'group' }, { labels: ['reviewed'] }]) {
          expect(await executor.execute('tasks.internal.edit', { taskId: 'task', fields }, person))
            .toMatchObject({ ok: true, result: { status: 'applied', todo: { ...fields, completedBy: actor } } });
          expect((await port.read('todo.task')).value).toMatchObject({ ...sibling, completedBy: actor });
        }
      }
      expect(await transition('unstarted', person)).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'unstarted' } } });
      const reopened = (await port.read('todo.task')).value;
      expect(reopened).not.toHaveProperty('completedAt');
      expect(reopened).not.toHaveProperty('completedBy');
    });

  it.each([
    { actor: { kind: 'session', sessionId: 'private-finisher' } },
    { actor: { kind: 'person', accountId: 'unlisted-person' } },
    { actor: { kind: 'person', accountId: 'owner' }, ownerDisplayName: 'Pat', visible: true },
    { actor: { kind: 'person', accountId: 'owner' }, ownerDisplayName: null },
    { actor: { kind: 'session', sessionId: 'stale-finisher' }, noDate: true },
  ])('projects the admitted completion actor for a shared Task ($actor, $ownerDisplayName)', async ({ actor, ownerDisplayName, visible, noDate }) => {
    const { port } = planGraphFixture();
    const stored = { ...createTodoItemV1({ id: 'task', title: 'Shared', state: 'completed' }, 1), completedBy: actor };
    if (noDate) delete stored.completedAt;
    const executor = createActionExecutor({
      internalTaskAction: async args => {
        const accountId = args.context.runtimeAccountId!;
        const row = { ownerAccountId: 'owner', taskId: 'task', version: 1, access: accountId === 'owner' ? 'owner' : 'view',
          encryptionMode: 'plain', content: { t: 'plain', v: stored }, encryptedDataKey: null, ownerDisplayName };
        return executeInternalTaskAction({ ...args, scope: { serverId: 'home', accountId }, port, requireCurrent() {}, createId: () => 'unused',
          resources: { accountId, requireCurrent() {},
            request: async ({ path }) => ({ status: 200, body: path === '/v1/tasks' ? { tasks: [row] } : row }),
            crypto: { randomBytes: length => new Uint8Array(length), open: async () => null, seal: async () => '',
              openKey: async () => null, openAccount: async () => ({ value: null }), sealAccount: async () => '' } },
        });
      },
    } as ActionExecutorDeps);
    const read = (runtimeAccountId: string) => executor.execute('tasks.internal.read', { taskId: 'task', ownerAccountId: 'owner' },
      { surface: 'ui', runtimeAccountId });
    const owner = await read('owner');
    const exact = await read('viewer');
    const list = await executor.execute('tasks.internal.list', {}, { surface: 'ui', runtimeAccountId: 'viewer' });
    expect(exact).toMatchObject({ ok: true, result: { todo: { id: 'task' } } });
    expect(list).toMatchObject({ ok: true, result: { todos: [{ id: 'task' }] } });
    for (const [result, path] of [[exact, 'result.todo.completedBy'], [list, 'result.todos.0.completedBy']] as const) {
      if (visible) expect(result).toHaveProperty(path, actor);
      else expect(result).not.toHaveProperty(path);
    }
    expect(owner).toMatchObject({ ok: true, result: { todo: { id: 'task' } } });
    if (noDate) expect(owner).not.toHaveProperty('result.todo.completedBy');
    else expect(owner).toHaveProperty('result.todo.completedBy', actor);
  });

  it('accepts the other selected returns when the Home refuses the shared read for one unreadable Task', async () => {
    const attempt = { sessionId: 'worker', runId: 'run' };
    const returned = (taskId: string, access: 'edit' | 'view') => ({ ownerAccountId: 'colleague', taskId, access, version: 1,
      encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: { ...createTodoItemV1({ id: taskId, title: 'Returned' }, 1),
        state: 'ready_for_review', settledClaim: { attempt, expectedVersion: 0 } } } });
    const rows = new Map([['readable', returned('readable', 'edit')], ['view-only', returned('view-only', 'view')]]);
    const { port } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'reviewer' };
    const items = [{ ownerAccountId: 'reviewer', taskId: 'unreadable' }, { ownerAccountId: 'colleague', taskId: 'view-only' },
      { ownerAccountId: 'colleague', taskId: 'hidden' }, { ownerAccountId: 'colleague', taskId: 'readable' }];
    const readAcceptanceBasis = createTaskAcceptanceSelectionV1(scope, items);
    let selectedReads = 0;
    const accept = (item: typeof items[number]) => executeInternalTaskAction({
      actionId: 'tasks.internal.transition', input: { ...item, expectedVersion: 1, claim: { kind: 'accept', returnVersion: 1 } },
      scope, port, requireCurrent() {}, createId: () => 'unused', readAcceptanceBasis,
      resources: { accountId: scope.accountId, requireCurrent() {},
        crypto: { randomBytes: length => new Uint8Array(length), open: async () => null, seal: async () => '',
          openKey: async () => null, openAccount: async () => ({ value: null }), sealAccount: async () => '' },
        // The Home answers a whole selection with this error when one owned Task can't be read.
        request: async ({ method, path, body }) => {
          if (path.startsWith('/v1/tasks?selection=')) { selectedReads++; return { status: 409, body: { error: 'task_content_unavailable' } }; }
          const taskId = path.split('/').at(-1)!;
          if (taskId === 'unreadable') return { status: 409, body: { error: 'task_content_unavailable' } };
          const row = rows.get(taskId);
          if (!row || (method === 'PUT' && row.access === 'view')) return { status: 404, body: { error: 'task_not_found' } };
          if (method === 'PUT') return { status: 200, body: { ...row, version: 2, content: TaskResourceMutateRequestV1Schema.parse(body).content } };
          return { status: 200, body: row };
        } },
    });
    const results = [];
    for (const item of items) results.push(await accept(item));
    expect(results).toMatchObject([
      { status: 'refused', reason: 'task_content_unavailable' },
      { status: 'refused', reason: 'task_not_found' },
      { status: 'refused', reason: 'task_not_found' },
      { status: 'applied', todo: { id: 'readable', state: 'completed', returnAcceptances: [
        { returnVersion: 1, acceptedBy: { kind: 'person', accountId: 'reviewer' } }] } },
    ]);
    expect(selectedReads).toBe(1);
  });

  it('moves a saved plan root from its retained origin, and only one caller wins the same Task revision', async () => {
    const { adopt, port, rows } = planGraphFixture();
    const saved = await adopt({ tasks: [{ id: 'implement', title: 'Implement' }, { id: 'verify', title: 'Verify' }] });
    if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error('Expected the saved plan root');
    const taskId = saved.jobTaskId;
    const scope = { serverId: 'home', accountId: 'account' };
    const run = (actionId: 'tasks.internal.read' | 'tasks.internal.edit' | 'tasks.internal.list', input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused' });
    const read = () => run('tasks.internal.read', { taskId });
    const list = () => run('tasks.internal.list', {});
    const handover = (expectedLeadSessionId: string, expectedVersion: number, sessionId: string) =>
      run('tasks.internal.edit', { taskId, expectedVersion, expectedLeadSessionId, fields: { assignee: { kind: 'session', sessionId } } });

    const held = await run('tasks.internal.edit', { taskId, fields: { owner: 'responsible', hold: { reason: 'Awaiting review' } } });
    if (held.status !== 'applied' || held.todo.version === undefined) throw new Error('Expected an editable saved Task revision');
    const version = held.todo.version;
    const ordinaryState = { id: taskId, owner: 'responsible', hold: { reason: 'Awaiting review' } };
    expect(await read()).toMatchObject({ status: 'applied', todo: { ...ordinaryState, version, savedLeadSessionId: 'lead' } });
    expect(await list()).toMatchObject({ status: 'ok', todos: expect.arrayContaining([
      expect.objectContaining({ id: taskId, version, savedLeadSessionId: 'lead' }),
    ]) });
    expect(await handover('unrelated', version, 'replacement')).toEqual({ status: 'refused', reason: 'task_lead_changed' });

    const results = await Promise.all([handover('lead', version, 'replacement-a'), handover('lead', version, 'replacement-b')]);
    const winners = results.filter(result => result.status === 'applied');
    expect(winners).toHaveLength(1);
    expect(results).toContainEqual({ status: 'refused', reason: 'task_version_conflict' });
    const winner = winners[0]!;
    const assignee = winner.todo.assignee;
    if (assignee?.kind !== 'session') throw new Error('Expected the replacement Session');
    expect(winner.todo).toMatchObject({ ...ordinaryState, version: version + 1, savedLeadSessionId: assignee.sessionId });
    expect(await read()).toMatchObject({ status: 'applied', todo: winner.todo });
    expect(await list()).toMatchObject({ status: 'ok', todos: expect.arrayContaining([
      expect.objectContaining({ id: taskId, version: version + 1, savedLeadSessionId: assignee.sessionId }),
    ]) });
    expect(await handover('lead', version + 1, 'stale-retry')).toEqual({ status: 'refused', reason: 'task_lead_changed' });
    expect(await handover(assignee.sessionId, version + 1, 'next-lead')).toMatchObject({ status: 'applied', todo: {
      ...ordinaryState, version: version + 2, assignee: { kind: 'session', sessionId: 'next-lead' },
    } });
    expect(rows.get(`todo.${taskId}`)?.value).toMatchObject({ createdBy: scope.accountId, planOrigin: { sessionId: 'lead' } });
  });

  it.each([
    { response: 'pause', at: 12, bound: 'exact', status: 'reached', held: true, notices: 0 },
    { response: 'ask', at: 12, bound: 'at_least', status: 'reached', held: true, notices: 1 },
    { response: 'tell', at: 12, bound: 'exact', status: 'reached', held: false, notices: 1 },
    { response: 'pause', at: 11, bound: 'exact', status: 'below_limit', held: false, notices: 0 },
    { response: 'pause', at: null, bound: 'partial', status: 'unresolved', held: false, notices: 0 },
    { response: 'pause', at: null, bound: 'unknown', status: 'limit_not_known_here', held: false, notices: 0 },
  ] as const)('uses the saved job once per Ready selection ($response, $status)', async scenario => {
    const { port, rows, writes } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const basis = scenario.bound === 'at_least'
      ? { unit: 'cost_usd', basis: 'money_billed' } as const
      : { unit: 'total_tokens', basis: 'tokens' } as const;
    const limit = { ...basis, amount: '12', period: { kind: 'job' }, response: scenario.response } as const;
    const job = createTodoItemV1({ id: 'job', title: 'Saved job', group: true, workSpendingLimit: limit }, 1);
    rows.set('todo.job', { key: 'todo.job', version: 1, value: job });
    const children = Array.from({ length: 12 }, (_, i) => {
      const task = { ...createTodoItemV1({ id: 'piece-' + i, title: 'Piece ' + i, parentId: job.id }, 1),
        linkedSessions: { ['worker-' + i]: { title: 'Helper', linkedAt: 1 } } };
      rows.set('todo.' + task.id, { key: 'todo.' + task.id, version: 1, value: task });
      return task.id;
    });
    let count = 0;
    let notices = 0;
    let amount = scenario.at as number | null;
    const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused',
        spending: {
          check: (async request => {
            const { members, limit: terms } = request;
            count++;
            expect(members.map(member => member.sessionId).sort())
              .toEqual(Array.from({ length: 12 }, (_, i) => 'worker-' + i).sort());
            if (scenario.bound === 'at_least') {
              return checkWorkSpendingLimitV1(request, async ({ queries: [query] }) => {
                expect(query?.session).toHaveLength(12);
                const cost = aggregateUsageContributionCosts([
                  { id: 'priced', cost: { reportedUsd: amount, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
                  { id: 'unpriced', cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' } },
                ], 'reported');
                return {
                  v: 1,
                  results: [{
                    key: getUsageQueryKey(query!), requestedQuery: query!, shownQuery: query!, sources: [], pending: false,
                    accounting: {
                      v: 1,
                      totals: { eventCount: 2, tokens: createEmptyUsageTokens(), cost: serializeUsageCostBasis(cost, 'reported') },
                      coverage: { status: 'partial', reasons: ['unpriced_tokens'], range: { complete: true },
                        missingDimensions: [], ranked: [], sources: [] },
                    },
                  }],
                };
              });
            }
            if (scenario.status === 'limit_not_known_here') return { status: scenario.status } as const;
            if (scenario.status === 'unresolved') return { status: scenario.status, amount, bound: scenario.bound };
            return amount !== null && amount >= Number(terms.amount)
              ? { status: 'reached', response: terms.response, amount, bound: scenario.bound }
              : { status: 'below_limit', amount, bound: scenario.bound };
          }) satisfies WorkSpendingLimitCheckV1,
          notice: async () => { notices++; },
        },
      });
    const ready = () => run('tasks.internal.list', { ready: true });
    const selected = () => run('tasks.internal.list', { admitStarts: children.map(taskId => ({ taskId })) });
    const first = scenario.status === 'reached' ? await Promise.all([ready(), selected()]) : [await ready()];
    expect(count).toBe(first.length);
    for (const result of first) {
      expect(result).toMatchObject({ status: 'ok' });
      if (scenario.held) {
        if (result === first[0]) expect(result).toMatchObject({ todos: [], notReadyTasks: expect.arrayContaining([
          { ownerAccountId: scope.accountId, taskId: children[0], reason: 'on_hold' },
        ]) });
        else expect(result).toMatchObject({ todos: expect.arrayContaining([
          expect.objectContaining({ id: children[0], readiness: expect.objectContaining({ reason: 'on_hold' }) }),
        ]) });
      } else {
        expect(result).toMatchObject({ todos: expect.arrayContaining([expect.objectContaining({ id: children[0] })]) });
      }
    }
    expect(notices).toBe(scenario.notices);
    if (scenario.status === 'limit_not_known_here') {
      expect(first[0]).toMatchObject({ unknownSpendingLimits: [{ ownerAccountId: scope.accountId, taskId: job.id }] });
    }
    if (scenario.status !== 'reached') {
      expect(writes).toEqual([]);
      return;
    }
    expect(writes.filter(batch => Array.isArray(batch) && batch.some(row => row.key === 'todo.job' && row.version === 1)))
      .toHaveLength(2);
    const read = () => run('tasks.internal.read', { taskId: job.id });
    expect(await read()).toMatchObject({ status: 'applied', todo: { version: 2, workSpendingLimitReachedAt: expect.any(Number) } });
    if (scenario.held) {
      expect(await run('tasks.internal.edit', { taskId: job.id, expectedVersion: 2, fields: { hold: null } }))
        .toMatchObject({ status: 'applied', todo: { version: 3 } });
    }
    expect(await ready()).toMatchObject({ todos: expect.arrayContaining([expect.objectContaining({ id: children[0] })]) });
    const afterAllow = scenario.held ? 3 : 2;
    expect(count).toBe(afterAllow);
    expect(notices).toBe(scenario.notices);
    const edit = await run('tasks.internal.edit', { taskId: job.id, fields: { workSpendingLimit: { ...limit, amount: '13' } } });
    expect(edit).not.toHaveProperty('todo.workSpendingLimitReachedAt');
    await ready();
    expect(count).toBe(afterAllow + 1);
    expect(notices).toBe(scenario.notices);
    expect(await read()).not.toHaveProperty('todo.workSpendingLimitReachedAt');
    amount = 13;
    await ready();
    expect(count).toBe(afterAllow + 2);
    expect(await read()).toHaveProperty('todo.workSpendingLimitReachedAt');
    expect(notices).toBe(scenario.notices * 2);
  });

  it.each(['ask', 'pause', 'tell'] as const)('checks the spending limit again after Allow (%s)', async response => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '10', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response } as const;
    const job = createTodoItemV1({ id: 'job', title: 'Saved job', group: true, workSpendingLimit: limit }, 1);
    const worker = { sessionId: 'worker' };
    rows.set('todo.job', { key: 'todo.job', version: 1, value: job });
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const value = { ...createTodoItemV1({ id, title: id, parentId: job.id }, 1),
        linkedSessions: { [worker.sessionId]: { title: 'Worker', linkedAt: 1 } } };
      rows.set('todo.' + id, { key: 'todo.' + id, version: 1, value });
    }
    const notices: string[] = [];
    let used = 12;
    let reads = 0;
    let concurrentReads: (() => Promise<void>) | undefined;
    const cost = serializeUsageCostBasis(aggregateUsageContributionCosts([], 'reported'), 'reported');
    const spending = {
      check: (request: Parameters<WorkSpendingLimitCheckV1>[0]) => checkWorkSpendingLimitV1(request, async ({ queries }) => {
        reads++;
        await concurrentReads?.();
        return { v: 1, results: queries.map(query => ({
          key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, sources: [], pending: false,
          accounting: { v: 1, totals: { eventCount: 1, tokens: { ...createEmptyUsageTokens(), total: used }, cost },
            coverage: { status: 'complete', reasons: [], range: { complete: true }, missingDimensions: [], ranked: [], sources: [] } },
        })) };
      }),
      notice: async (notice: { response: string }) => { notices.push(notice.response); },
    };
    const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown, taking = false) =>
      executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused', spending,
        ...(taking && { claimant: worker, acceptanceAuthor: { kind: 'session' as const, ...worker } }) });
    const take = (taskId: string) => run('tasks.internal.transition', { taskId, expectedVersion: 1,
      state: 'started', claim: { kind: 'take', takeKey: 'take-' + taskId } }, true);
    const edit = (fields: object) => run('tasks.internal.edit', { taskId: job.id, fields });
    const clear = async () => { expect(await edit({ hold: null })).toMatchObject({ status: 'applied' }); };
    const stored = () => rows.get('todo.job')?.value;
    const held = { status: 'refused', reason: 'on_hold' };
    const started = { status: 'applied', todo: { state: 'started' } };

    if (response === 'pause') {
      expect(await edit({ hold: {} })).toMatchObject({ status: 'applied' });
      await clear();
      expect(stored()).not.toHaveProperty('workSpendingLimitReachedAt');
    }
    if (response !== 'tell') {
      expect(await take('a')).toEqual(held);
      expect(notices).toEqual(response === 'ask' ? ['ask'] : []);
      await clear();
      for (const selection of [{ ready: true }, { ready: true }]) {
        expect(await run('tasks.internal.list', selection)).toMatchObject({ status: 'ok', todos: expect.arrayContaining([
          expect.objectContaining({ id: 'a', readiness: { ready: true } }),
        ]) });
        expect(stored()).not.toHaveProperty('workSpendingAllowedAmount');
      }
    }
    const a = await take('a');
    expect(a).toMatchObject(started);
    expect(await take('b')).toMatchObject(started);
    if (response === 'tell') {
      used = 13;
      expect(await take('c')).toMatchObject(started);
      expect(notices).toEqual(['tell']);
      expect(stored()).not.toHaveProperty('workSpendingAllowedAmount');
      return;
    }
    used = 13;
    expect(await take('c')).toEqual(held);
    expect(stored()).not.toHaveProperty('workSpendingAllowedAmount');
    expect(notices).toEqual(response === 'ask' ? ['ask', 'ask'] : []);
    const readsBeforeReplay = reads;
    expect(await take('a')).toEqual(a);
    expect(reads).toBe(readsBeforeReplay);
    expect(notices).toHaveLength(response === 'ask' ? 2 : 0);
    await clear();

    const before = rows.get('todo.job')!.version;
    const gate = Promise.withResolvers<void>();
    let pendingReads = 0;
    concurrentReads = () => {
      if (++pendingReads === 2) gate.resolve();
      return gate.promise;
    };
    const afterAllow = await Promise.all([take('c'), take('d')]);
    concurrentReads = undefined;
    for (const result of afterAllow) expect(result, JSON.stringify(afterAllow)).toMatchObject(started);
    expect(rows.get('todo.job')!.version).toBe(before + 1);
    expect(stored()).toHaveProperty('workSpendingAllowedAmount', 13);
    expect(await run('tasks.internal.read', { taskId: job.id })).not.toHaveProperty('todo.workSpendingAllowedAmount');
    expect(JSON.stringify(await run('tasks.internal.list', {}))).not.toContain('workSpendingAllowedAmount');

    used = 12;
    if (response === 'ask') {
      expect(await take('e')).toEqual(held);
    } else {
      expect(stored()).toHaveProperty('workSpendingAllowedAmount', 13);
    }
    expect(await edit({ workSpendingLimit: { ...limit, amount: '20' } })).toMatchObject({ status: 'applied' });
    expect(stored()).not.toHaveProperty('workSpendingLimitReachedAt');
    expect(stored()).not.toHaveProperty('workSpendingAllowedAmount');
    expect(stored()).not.toHaveProperty('hold');
    used = 21;
    expect(await take('f')).toEqual(held);
    await clear();
    expect(await take('f')).toMatchObject(started);
    expect(await edit({ workSpendingLimit: null })).toMatchObject({ status: 'applied' });
    expect(stored()).not.toHaveProperty('workSpendingAllowedAmount');
    expect(stored()).not.toHaveProperty('workSpendingLimitReachedAt');
  });

  it.each([
    { mode: 'start', response: 'ask' },
    { mode: 'partial', response: 'ask' },
    { mode: 'rename', response: 'ask' },
    { mode: 'rename', response: 'pause' },
    { mode: 'replace returned', response: 'ask' },
    { mode: 'replace listed', response: 'ask' },
    { mode: 'replace active', response: 'ask' },
    { mode: 'replace same Session', response: 'ask' },
  ] as const)('enforces the job spending limit during $mode ($response)', async ({ mode, response }) => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '10', unit: 'cost_usd', basis: 'money_billed', period: { kind: 'job' }, response } as const;
    const job = createTodoItemV1({ id: 'job', title: 'Job', group: true, workSpendingLimit: limit }, 1);
    const task = createTodoItemV1({ id: 'piece', title: 'Piece', parentId: job.id }, 1);
    const prior = { sessionId: 'prior', runId: 'old-run' };
    const claimant = { sessionId: mode === 'replace same Session' ? prior.sessionId : 'next', runId: 'new-run' };
    const replacing = mode.startsWith('replace');
    rows.set('todo.job', { key: 'todo.job', version: 1, value: job });
    rows.set('todo.piece', { key: 'todo.piece', version: 1, value: mode === 'replace returned' || mode === 'replace listed'
      ? { ...task, state: 'ready_for_review', settledClaim: { attempt: prior, expectedVersion: 0 } }
      : replacing ? { ...task, state: 'started', attemptBinding: prior, claimedAt: 1 } : task });
    let amount = 12;
    let bound: 'exact' | 'at_least' = 'exact';
    let rename = mode === 'rename';
    let notices = 0;
    const check = vi.fn<WorkSpendingLimitCheckV1>().mockImplementation(async () => {
      if (rename) {
        rename = false;
        await executeInternalTaskAction({ actionId: 'tasks.internal.edit', input: { taskId: job.id, fields: { title: 'Renamed' } },
          scope, port, requireCurrent() {}, createId: () => 'unused' });
      }
      return { status: 'reached', response, amount, bound };
    });
    const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused',
        spending: { check, notice: async () => { notices++; } },
        ...(actionId === 'tasks.internal.transition' && { claimant, acceptanceAuthor: { kind: 'session' as const, ...claimant } }) });
    const list = () => run('tasks.internal.list', { admitStarts: [{ taskId: task.id }] });
    const take = () => run('tasks.internal.transition', { taskId: task.id, expectedVersion: 1, state: 'started',
      claim: { kind: 'take', takeKey: 'press', ...(replacing && { replaceAttempt: prior }) } });
    const allow = () => run('tasks.internal.edit', { taskId: job.id, fields: { hold: null } });
    const held = { status: 'refused', reason: 'on_hold' };
    const heldList = { status: 'ok', todos: [{ id: task.id, readiness: { reason: 'on_hold' } }] };
    const readyList = { status: 'ok', todos: [{ id: task.id, readiness: { ready: true } }] };
    const stored = () => rows.get('todo.job')?.value;

    if (mode === 'rename') {
      expect(await take()).toEqual({ status: 'refused', reason: 'task_version_conflict' });
      expect(stored()).toMatchObject({ title: 'Renamed' });
      expect(stored()).not.toHaveProperty('hold');
      expect(rows.get('todo.piece')?.version).toBe(1);
      expect(notices).toBe(0);
      return;
    }
    if (replacing) {
      if (mode === 'replace same Session') {
        // Work this Session already has goes on: neither the limit nor a pause asks it again.
        expect(await take()).toMatchObject({ status: 'applied', todo: { attemptBinding: claimant } });
        expect(check).not.toHaveBeenCalled();
        expect(stored()).toEqual(job);
        expect(notices).toBe(0);
        return;
      }
      if (mode === 'replace listed') expect(await list()).toMatchObject(heldList);
      else expect(await take()).toEqual(held);
      expect(await allow()).toMatchObject({ status: 'applied' });
      const accepted = await take();
      expect(accepted).toMatchObject({ status: 'applied', todo: { attemptBinding: claimant } });
      const checked = check.mock.calls.length;
      amount = 13;
      expect(await take()).toEqual(accepted);
      expect(check).toHaveBeenCalledTimes(checked);
      expect(notices).toBe(1);
      return;
    }
    expect(await take()).toEqual(held);
    expect(await allow()).toMatchObject({ status: 'applied' });
    if (mode === 'start') {
      expect(await list()).toMatchObject(readyList);
      expect(stored()).toHaveProperty('workSpendingAllowedAmount', 12);
      const admittedJob = rows.get('todo.job');
      expect(await list()).toMatchObject(readyList);
      expect(rows.get('todo.job')).toEqual(admittedJob);
      amount = 13;
      expect(await list()).toMatchObject(heldList);
      expect(notices).toBe(2);
      return;
    }
    amount = 15;
    expect(await take()).toMatchObject({ status: 'applied' });
    const snapshot = rows.get('todo.job');
    amount = 11;
    bound = 'at_least';
    const another = createTodoItemV1({ id: 'another', title: 'Another', parentId: job.id }, 1);
    rows.set('todo.another', { key: 'todo.another', version: 1, value: another });
    expect(await run('tasks.internal.list', { admitStarts: [{ taskId: another.id }] }))
      .toMatchObject({ status: 'ok', todos: [{ id: another.id, readiness: { ready: true } }] });
    expect(rows.get('todo.job')).toEqual(snapshot);
    expect(notices).toBe(1);
  });

  it('counts plan origin and Sessions from released, replaced and returned claims once', async () => {
    const { adopt, port, rows } = planGraphFixture();
    const saved = await adopt({ tasks: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }] });
    if (saved.status !== 'plan_applied' || !saved.jobTaskId) throw new Error('Expected the saved plan root');
    const jobId = saved.jobTaskId;
    const piece = [...rows.values()].map(({ value }) => TodoItemV1Schema.safeParse(value))
      .find(result => result.success && !result.data.group && result.data.title === 'One');
    if (!piece?.success) throw new Error('Expected a saved piece');
    const taskId = piece.data.id;
    const scope = { serverId: 'home', accountId: 'account' };
    const base = { scope, port, requireCurrent() {}, createId: () => 'unused' };
    const change = async (sessionId: string, state: string, claim: object) => {
      const current = rows.get('todo.' + taskId);
      const result = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
        input: { taskId, expectedVersion: current?.version, state, claim }, claimant: { sessionId } });
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied' });
    };
    await change('released', 'started', { kind: 'take' });
    await change('released', 'unstarted', { kind: 'release' });
    await change('replaced', 'started', { kind: 'take' });
    await change('returned', 'started', { kind: 'take', replaceAttempt: { sessionId: 'replaced' } });
    await change('returned', 'ready_for_review', { kind: 'result' });
    await change('lead', 'started', { kind: 'take', replaceAttempt: { sessionId: 'returned' } });
    await change('lead', 'ready_for_review', { kind: 'result' });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit', input: { taskId: jobId,
      expectedVersion: rows.get('todo.' + jobId)?.version, expectedLeadSessionId: 'lead',
      fields: { assignee: { kind: 'session', sessionId: 'other-lead' } },
    } })).toMatchObject({ status: 'applied', todo: { assignee: { sessionId: 'other-lead' } } });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit', input: { taskId: jobId,
      fields: { workSpendingLimit: {
        amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause',
      } },
    } })).toMatchObject({ status: 'applied' });
    const check = vi.fn<WorkSpendingLimitCheckV1>().mockResolvedValue({ status: 'unresolved', amount: null, bound: 'unknown' });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.list', input: { ready: true },
      spending: { check, notice: async () => {} } })).toMatchObject({ status: 'ok' });
    expect(check).toHaveBeenCalledTimes(1);
    const spending = check.mock.calls[0]![0];
    expect(spending.leadSessionIds).toEqual(['lead', 'other-lead']);
    expect(spending.members.map(({ sessionId }) => sessionId).sort())
      .toEqual(['lead', 'other-lead', 'replaced', 'returned']);
    expect(spending.workerSessionDigests?.slice().sort())
      .toEqual(['lead', 'other-lead', 'released', 'replaced', 'returned'].map(digestTodoWorkerSessionIdV1).sort());
  });

  it.each([false, true])('admits both nested limits once, even when the phase is marked (%s)', async (marked) => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } as const;
    const todos = [
      createTodoItemV1({ id: 'job', title: 'Job', workSpendingLimit: limit, group: true }, 1),
      { ...createTodoItemV1({ id: 'phase', title: 'Phase', group: true, parentId: 'job',
        workSpendingLimit: { ...limit, amount: '9' } }, 1), ...(marked ? { workSpendingLimitReachedAt: 2 } : {}) },
      createTodoItemV1({ id: 'group', title: 'No terms', group: true, parentId: 'phase' }, 1),
      ...['first', 'second'].map(id => createTodoItemV1({ id, title: id, parentId: 'group' }, 1)),
    ];
    for (const todo of todos) rows.set('todo.' + todo.id, { key: 'todo.' + todo.id, version: 1, value: todo });
    const check = vi.fn<WorkSpendingLimitCheckV1>().mockResolvedValue({ status: 'reached', response: 'pause', amount: 12, bound: 'exact' });
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.list',
      input: { admitStarts: [{ taskId: 'first' }, { taskId: 'second' }] },
      scope, port, createId: () => 'unused', requireCurrent() {},
      spending: { check, notice: async () => {} },
    });
    expect(check.mock.calls.map(([request]) => request.limit.amount).sort()).toEqual(['12', '9']);
    expect(result).toMatchObject({ status: 'ok', todos: [
      expect.objectContaining({ readiness: expect.objectContaining({ reason: 'on_hold' }) }),
      expect.objectContaining({ readiness: expect.objectContaining({ reason: 'on_hold' }) }),
    ] });
  });

  it('continues a start when its Usage read throws, while retaining the current Account guard', async () => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } as const;
    const job = createTodoItemV1({ id: 'job', title: 'Job', workSpendingLimit: limit, group: true }, 1);
    const piece = createTodoItemV1({ id: 'piece', title: 'Piece', parentId: 'job' }, 1);
    for (const todo of [job, piece]) rows.set('todo.' + todo.id, { key: 'todo.' + todo.id, version: 1, value: todo });
    const check = vi.fn<WorkSpendingLimitCheckV1>().mockRejectedValue(new Error('Usage unavailable'));
    let currentAfterCheck = false;
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.list', input: { admitStarts: [{ taskId: 'piece' }] },
      scope, port, createId: () => 'unused',
      requireCurrent() { if (check.mock.calls.length > 0) currentAfterCheck = true; },
      spending: { check, notice: async () => {} } });
    expect(result).toMatchObject({ status: 'ok', todos: [{ id: 'piece', readiness: { ready: true } }] });
    expect(currentAfterCheck).toBe(true);
  });

  it('clears only a hold made by changed or cleared terms', async () => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } as const;
    for (const [id, at] of [['threshold', 2], ['personal', 3]] as const) {
      rows.set('todo.' + id, { key: 'todo.' + id, version: 1,
        value: { ...createTodoItemV1({ id, title: id, group: true, workSpendingLimit: limit }, 1),
          workSpendingLimitReachedAt: 2, hold: { at, by: { kind: 'person', accountId: scope.accountId } } } });
    }
    const edit = (taskId: string, workSpendingLimit: object | null) => executeInternalTaskAction({
      actionId: 'tasks.internal.edit', scope, port, createId: () => 'unused', requireCurrent() {},
      input: { taskId, fields: { workSpendingLimit } },
    });
    const threshold = await edit('threshold', { ...limit, amount: '13' });
    expect(threshold).toMatchObject({ status: 'applied', todo: { workSpendingLimit: { amount: '13' } } });
    expect(threshold).not.toHaveProperty('todo.workSpendingLimitReachedAt');
    expect(threshold).not.toHaveProperty('todo.hold');
    const personal = await edit('personal', null);
    expect(personal).toMatchObject({ status: 'applied', todo: { hold: { at: 3 } } });
    expect(personal).not.toHaveProperty('todo.workSpendingLimitReachedAt');
  });

  it.each(['create', 'edit'] as const)('refuses a monthly Task limit at the %s boundary', async operation => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const job = createTodoItemV1({ id: 'job', title: 'Job', group: true }, 1);
    rows.set('todo.job', { key: 'todo.job', value: job, version: 1 });
    const workSpendingLimit = {
      amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'month', timeZoneOffsetMinutes: 0 }, response: 'pause',
    };
    const result = await executeInternalTaskAction({ actionId: `tasks.internal.${operation}`, scope, port, createId: () => 'new-job',
      requireCurrent() {}, input: operation === 'create'
        ? { fields: { title: 'New job', group: true, workSpendingLimit } }
        : { taskId: job.id, fields: { workSpendingLimit } } });
    expect(result).toEqual({ status: 'refused', reason: 'invalid_input' });
    expect(rows.get('todo.job')?.version).toBe(1);
    expect(rows.has('todo.new-job')).toBe(false);
  });

  it('allows shared Task edits while keeping limits and Bot picks with the owner', async () => {
    const { port } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'recipient' };
    const job = { ...createTodoItemV1({ id: 'job', title: 'Shared job', group: true }, 1),
      assignee: { kind: 'bot', botId: 'owner-bot' } as const };
    let resource: TaskResourceV1 = { ownerAccountId: 'owner', taskId: job.id, version: 1, access: 'edit',
      encryptionMode: 'plain', content: { t: 'plain', v: job }, encryptedDataKey: null };
    const edit = (fields: object) => executeInternalTaskAction({ actionId: 'tasks.internal.edit', scope, port, createId: () => 'unused',
      requireCurrent() {}, input: { ownerAccountId: 'owner', taskId: 'job', expectedVersion: resource.version, fields },
      resources: { accountId: scope.accountId, requireCurrent() {},
        request: async ({ method, body }) => {
          if (method === 'PUT') {
            const write = TaskResourceMutateRequestV1Schema.parse(body);
            resource = { ...resource, version: resource.version + 1, content: write.content };
          }
          return { status: 200, body: resource };
        },
        crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
          openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
      },
    });
    const edited = await edit({ title: 'Edited by a recipient' });
    expect(edited).toMatchObject({ status: 'applied', todo: { title: 'Edited by a recipient' } });
    expect(edited).not.toHaveProperty('todo.assignee');
    expect(await edit({ assignee: { kind: 'bot', botId: 'recipient-bot' } }))
      .toEqual({ status: 'refused', reason: 'task_not_found' });
    expect(await edit({ workSpendingLimit: {
      amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause',
    } })).toEqual({ status: 'refused', reason: 'task_not_found' });
    expect(resource.version).toBe(2);
  });

  it.each([
    { kind: 'session' as const, sessionId: 'worker' },
    { kind: 'session' as const, sessionId: 'worker', runId: 'work-run' },
    { kind: 'workflowRun' as const, runId: 'workflow-run' },
  ])('pauses a $kind Take ($runId) and keeps the existing exact human Start', async (author) => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } as const;
    const job = createTodoItemV1({ id: 'job', title: 'Saved job', group: true, workSpendingLimit: limit }, 1);
    const piece = { ...createTodoItemV1({ id: 'piece', title: 'Piece', parentId: job.id }, 1),
      linkedSessions: { helper: { title: 'Helper', linkedAt: 1 } } };
    for (const value of [job, piece]) rows.set('todo.' + value.id, { key: 'todo.' + value.id, version: 1, value });
    const check = vi.fn<WorkSpendingLimitCheckV1>().mockResolvedValue({ status: 'reached', response: 'pause', amount: 12, bound: 'exact' });
    const base = { scope, port, requireCurrent() {}, createId: () => 'unused', actionId: 'tasks.internal.transition' as const };
    const take = await executeInternalTaskAction({ ...base,
      input: { taskId: piece.id, expectedVersion: 1, state: 'started', claim: { kind: 'take' } },
      acceptanceAuthor: author.kind === 'workflowRun' ? author : { kind: author.kind, sessionId: author.sessionId },
      claimant: { sessionId: 'worker', ...('runId' in author ? { runId: author.runId } : {}) },
      spending: { check, notice: async () => {} },
    });
    expect(take).toEqual({ status: 'refused', reason: 'task_not_ready' });
    expect(check).toHaveBeenCalledTimes(1);
    expect(rows.get('todo.piece')).toMatchObject({ version: 1 });
    expect(rows.get('todo.job')).toMatchObject({ version: 2, value: { hold: { at: expect.any(Number) } } });
    await expect(executeInternalTaskAction({ ...base,
      input: { taskId: piece.id, expectedVersion: 1, state: 'started' },
      acceptanceAuthor: { kind: 'person', accountId: scope.accountId },
    })).resolves.toMatchObject({ status: 'applied', todo: { state: 'started' } });
  });

  it.each(['plain', 'encrypted'] as const)('reopens spending terms and the reached mark after versioned writes on a %s Account', async (mode) => {
    const { port } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'owner' };
    const job = createTodoItemV1({ id: 'job', title: 'Saved job', group: true }, 1);
    // Stand in for the Account crypto boundary. The HTTP boundary receives ciphertext in encrypted mode.
    const sealed = new Map<string, unknown>();
    const sealAccount = async (value: unknown) => {
      const ciphertext = `sealed-${sealed.size}`;
      sealed.set(ciphertext, value);
      return ciphertext;
    };
    let resource: TaskResourceV1 = { ownerAccountId: scope.accountId, taskId: job.id, version: 1, access: 'owner',
      encryptionMode: mode === 'plain' ? 'plain' : 'e2ee',
      content: mode === 'plain' ? { t: 'plain', v: job } : { t: 'encrypted', c: await sealAccount(job) },
      encryptedDataKey: null };
    const piece = { ...createTodoItemV1({ id: 'piece', title: 'Piece', parentId: job.id }, 1),
      linkedSessions: { helper: { title: 'Helper', linkedAt: 1 } } };
    const pieceResource: TaskResourceV1 = { ...resource, taskId: piece.id,
      content: mode === 'plain' ? { t: 'plain', v: piece } : { t: 'encrypted', c: await sealAccount(piece) } };
    const run = (actionId: 'tasks.internal.read' | 'tasks.internal.edit' | 'tasks.internal.list', fields?: { expectedVersion: number; fields: object }) =>
      executeInternalTaskAction({ actionId, input: actionId === 'tasks.internal.list' ? { ready: true } : { taskId: job.id, ...fields },
        scope, port, requireCurrent() {}, createId: () => 'unused',
        spending: { check: async () => ({ status: 'reached', response: 'pause', amount: 12000000, bound: 'exact' }), notice: async () => {} },
        resources: {
          accountId: scope.accountId, requireCurrent() {},
          request: async ({ method, path, body }) => {
            if (method === 'GET' && /\/tasks(?:\?|$)/.test(path)) {
              return { status: 200, body: { tasks: [resource, pieceResource] } };
            }
            if (method === 'PUT') {
              const write = TaskResourceMutateRequestV1Schema.parse(body);
              expect(write.content.t).toBe(mode);
              if (write.expectedVersion !== resource.version) return { status: 409, body: { error: 'task_version_conflict' } };
              resource = { ...resource, version: resource.version + 1, content: write.content };
            }
            return { status: 200, body: resource };
          },
          crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
            openAccount: async ciphertext => ({ value: sealed.get(ciphertext) }), seal: async () => '', sealAccount },
        },
      });
    const limit = { amount: '12000000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' };
    expect(await run('tasks.internal.read')).toMatchObject({ status: 'applied', todo: { id: job.id, version: 1 } });
    expect(await run('tasks.internal.edit', { expectedVersion: 1, fields: { workSpendingLimit: limit } }))
      .toMatchObject({ status: 'applied', todo: { version: 2, workSpendingLimit: limit } });
    expect(await run('tasks.internal.edit', { expectedVersion: 2, fields: { title: 'Reopened job' } }))
      .toMatchObject({ status: 'applied', todo: { version: 3 } });
    expect(await run('tasks.internal.read'))
      .toMatchObject({ status: 'applied', todo: { title: 'Reopened job', version: 3, workSpendingLimit: limit } });
    await expect(run('tasks.internal.list')).resolves.toMatchObject({ status: 'ok', todos: [],
      notReadyTasks: expect.arrayContaining([expect.objectContaining({ taskId: piece.id, reason: 'on_hold' })]) });
    const marked = await run('tasks.internal.read');
    expect(marked).toMatchObject({ status: 'applied', todo: { version: 4, workSpendingLimitReachedAt: expect.any(Number) } });
    if (marked.status !== 'applied') throw new Error('Task could not be reopened');
    expect(marked.todo.hold?.at).toBe(marked.todo.workSpendingLimitReachedAt);
    expect(await run('tasks.internal.edit', { expectedVersion: 4, fields: { workSpendingLimit: null } }))
      .toMatchObject({ status: 'applied', todo: { version: 5 } });
    const reopened = await run('tasks.internal.read');
    expect(reopened).toMatchObject({ status: 'applied', todo: { version: 5 } });
    expect(reopened).not.toHaveProperty('todo.workSpendingLimit');
    expect(reopened).not.toHaveProperty('todo.workSpendingLimitReachedAt');
  });

  it('retains the Workflow with a finished Take and clears it when a Take is given back', async () => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const attemptBinding = { sessionId: 'worker' };
    const run = (actionId: 'tasks.internal.read' | 'tasks.internal.transition', input: unknown, workflowTakeRunId?: string) =>
      executeInternalTaskAction({ actionId, input, workflowTakeRunId, scope, port, requireCurrent() {},
        createId: () => 'unused', acceptanceAuthor: { kind: 'person', accountId: scope.accountId } });
    const read = async (taskId: string, sharePreview?: true) =>
      InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', { taskId, ...(sharePreview ? { sharePreview } : {}) }));

    for (const [taskId, settledState] of [['returned', 'ready_for_review'], ['returned-again', 'ready_for_review'], ['given-back', 'unstarted']] as const) {
      rows.set(`todo.${taskId}`, { key: `todo.${taskId}`, version: 1, value: createTodoItemV1({ id: taskId, title: taskId }, 1) });
      expect(await read(taskId)).not.toHaveProperty('startedByWorkflowRunId');
      const takeKey = makeTodoGiveBackTakeKeyV1(taskId);
      const take = await run('tasks.internal.transition', { taskId, expectedVersion: 1, state: 'started',
        claim: { kind: 'take', attemptBinding, takeKey } }, 'fix-issue');
      expect(take).toMatchObject({ status: 'applied', todo: { version: 2 } });
      expect(take).not.toHaveProperty('todo.startedByWorkflowRunId');
      expect(await read(taskId)).toHaveProperty('startedByWorkflowRunId', 'fix-issue');
      expect(await read(taskId, true)).not.toHaveProperty('startedByWorkflowRunId');

      const settle = await executeInternalTaskAction({
        actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, createId: () => 'unused',
        claimant: attemptBinding, acceptanceAuthor: { kind: 'person', accountId: scope.accountId },
        input: { taskId, expectedVersion: 2, state: settledState,
          claim: settledState === 'ready_for_review' ? { kind: 'result' } : { kind: 'release', attemptBinding,
            beforeTake: { takeKey, state: 'unstarted' } } },
      });
      expect(settle).toMatchObject({ status: 'applied', todo: { state: settledState } });
      const reopened = await read(taskId);
      if (settledState === 'ready_for_review') expect(reopened).toHaveProperty('startedByWorkflowRunId', 'fix-issue');
      else expect(reopened).not.toHaveProperty('startedByWorkflowRunId');
    }
    await expect(run('tasks.internal.transition', { taskId: 'given-back', expectedVersion: 3, state: 'started',
      claim: { kind: 'take', attemptBinding },
    })).resolves.toMatchObject({ status: 'applied', todo: { state: 'started' } });
    expect(await read('given-back')).not.toHaveProperty('startedByWorkflowRunId');

    for (const [taskId, states] of [['returned', ['completed', 'unstarted', 'started']], ['returned-again', ['started']]] as const) {
      for (const [index, state] of states.entries()) {
        await expect(run('tasks.internal.transition', { taskId, expectedVersion: index + 3, state }))
          .resolves.toMatchObject({ status: 'applied', todo: { state } });
        if (state === 'completed') expect(await read(taskId)).toHaveProperty('startedByWorkflowRunId', 'fix-issue');
        else expect(await read(taskId)).not.toHaveProperty('startedByWorkflowRunId');
      }
    }

    const taskId = 'failed-attempt';
    const failedAttempt = { ...attemptBinding, runId: 'failed-worker' };
    rows.set(`todo.${taskId}`, { key: `todo.${taskId}`, version: 1, value: createTodoItemV1({ id: taskId, title: taskId }, 1) });
    await expect(run('tasks.internal.transition', { taskId, expectedVersion: 1, state: 'started',
      claim: { kind: 'take', attemptBinding: failedAttempt },
    }, 'fix-issue')).resolves.toMatchObject({ status: 'applied', todo: { version: 2 } });
    expect(await read(taskId)).toHaveProperty('startedByWorkflowRunId', 'fix-issue');
    await expect(executeInternalTaskAction({
      actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, createId: () => 'unused', claimant: failedAttempt,
      input: { taskId, expectedVersion: 2, state: 'unstarted', claim: { kind: 'release', attemptFailed: true } },
    })).resolves.toMatchObject({ status: 'applied', todo: { version: 3, state: 'unstarted', lastAttemptFailed: true } });
    const released = await read(taskId);
    await expect(run('tasks.internal.transition', { taskId, expectedVersion: 3, state: 'started' }))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'started' } });
    expect(await read(taskId)).not.toHaveProperty('startedByWorkflowRunId');
    expect(released).not.toHaveProperty('startedByWorkflowRunId');
  });

  it('rejoins a plan Take saved by an older App without acquiring it', async () => {
    const { port, rows } = planGraphFixture();
    rows.set('todo.task', { key: 'todo.task', version: 4, value: createTodoItemV1({ id: 'task', title: 'Saved step' }, 1) });
    const run = (input: unknown) => executeInternalTaskAction({ actionId: 'tasks.internal.transition',
      input, scope: { serverId: 'home', accountId: 'account' }, port, createId: () => 'unused', requireCurrent() {} });
    const originalKey = JSON.stringify(['session_plan_offer', 'lead', 'offer', 'task']);
    const giveBackKey = makeTodoGiveBackTakeKeyV1(originalKey);
    const take = (key: string) => run({ taskId: 'task', expectedVersion: 4, state: 'started',
      claim: { kind: 'take', attemptBinding: { sessionId: 'lead' }, takeKey: key } });
    await expect(take(originalKey)).resolves.toMatchObject({ status: 'applied', todo: { version: 5 } });
    const replay = await take(giveBackKey);
    expect(replay).toMatchObject({ status: 'applied', todo: { version: 5 } });
    expect(replay).not.toHaveProperty('beforeTake');
    expect(rows.get('todo.task')?.version).toBe(5);
    await expect(take(makeTodoGiveBackTakeKeyV1(JSON.stringify(['session_plan_offer', 'lead', 'another-offer', 'task']))))
      .resolves.toMatchObject({ status: 'refused', reason: 'task_claimed' });
  });

  it('returns the pre-Take facts only for the committing call and refuses a stale give-back', async () => {
    const { port, rows } = planGraphFixture();
    const previous = { sessionId: 'original' };
    const assignee = { kind: 'session', sessionId: 'different-assignee' };
    const attemptBinding = { sessionId: 'new-worker' };
    rows.set('todo.task', { key: 'todo.task', version: 4, value: {
      ...createTodoItemV1({ id: 'task', title: 'Returned work' }, 1),
      state: 'ready_for_review', assignee, settledClaim: { attempt: previous, expectedVersion: 2 },
    } });
    const run = (actionId: 'tasks.internal.transition' | 'tasks.internal.edit', input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId: 'account' },
        port, createId: () => 'unused', requireCurrent() {} });
    const claim = { kind: 'take', replaceAttempt: previous, attemptBinding, takeKey: makeTodoGiveBackTakeKeyV1('first-press') };
    const input = { taskId: 'task', expectedVersion: 4, state: 'started', claim };
    const taken = await run('tasks.internal.transition', input);
    const beforeTake = { takeKey: claim.takeKey, state: 'ready_for_review', assignee };
    expect(taken).toMatchObject({ status: 'applied', claimOwnedByCall: true, beforeTake, todo: { version: 5 } });
    expect(rows.get('todo.task')?.value).not.toHaveProperty('beforeTake');
    const other = await run('tasks.internal.transition', { ...input, claim: { ...claim, takeKey: 'other-press' } });
    expect(other).toMatchObject({ status: 'refused', reason: 'task_version_conflict' });
    expect(other).not.toHaveProperty('beforeTake');
    const replay = await run('tasks.internal.transition', input);
    expect(replay).toMatchObject({ status: 'applied', todo: { version: 5 } });
    expect(replay).not.toHaveProperty('beforeTake');
    expect(await run('tasks.internal.transition', { taskId: 'task', expectedVersion: 5, state: 'unstarted',
      claim: { kind: 'release', attemptBinding, beforeTake: { ...beforeTake, takeKey: makeTodoGiveBackTakeKeyV1('other') } },
    })).toMatchObject({ status: 'refused', reason: 'task_claim_lost' });
    expect(await run('tasks.internal.edit', { taskId: 'task', fields: { title: 'Edited after Take' } }))
      .toMatchObject({ status: 'applied', todo: { version: 6 } });
    const edited = rows.get('todo.task');
    expect(await run('tasks.internal.transition', { taskId: 'task', expectedVersion: 5, state: 'unstarted',
      claim: { kind: 'release', attemptBinding, beforeTake },
    })).toMatchObject({ status: 'refused', reason: 'task_version_conflict' });
    expect(rows.get('todo.task')).toEqual(edited);
  });

  it.each(['selected', 'empty', 'lost_reply', 'fresh_confirmation', 'moved_on', 'read_only', 'failed_start_then_retry', 'page_give', 'lost_take', 'failed_message', 'failed_retry_read', 'held_give', 'held_after_birth', 'new_fix_lost_take', 'standalone',
    'other_pr_apply', 'other_pr_give', 'same_pr_apply', 'same_pr_give', 'pr_replay', 'pr_give_replay', 'pr_url_only_give',
    'same_document_apply', 'same_document_give', 'document_new_round', 'pr_new_round_apply', 'pr_new_round_give', 'pr_new_round_replaced',
    'pr_before_return', 'pr_before_return_computer_offline', 'pr_before_return_unknown_url', 'pr_before_return_other_pr_apply', 'pr_before_return_other_pr_give', 'revision_range_at_return', 'document_new_edition', 'pr_start_task_unavailable'] as const)(
    'takes the returned Task through an actual Review correction: %s', async scenario => {
      const handover = ['failed_start_then_retry', 'page_give', 'lost_take', 'failed_message', 'failed_retry_read', 'held_give', 'held_after_birth', 'new_fix_lost_take',
        'other_pr_give', 'same_pr_give', 'pr_give_replay', 'pr_url_only_give', 'same_document_give', 'pr_new_round_give', 'pr_before_return_other_pr_give'].includes(scenario);
      const pullRequest = scenario.includes('_pr_') || scenario.startsWith('pr_');
      const prUrl = 'https://github.com/acme/reviews/pull/';
      const prSource = { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/reviews', number: 42 } } as const;
      const headSha = '2'.repeat(40);
      const baseOid = '1'.repeat(40);
      const range = scenario === 'revision_range_at_return';
      const source = range ? { kind: 'revisionRange', baseOid, headOid: headSha } as const : prSource;
      const scm = pullRequest || range;
      const beforeReturn = range || scenario.startsWith('pr_before_return');
      const otherPullRequest = scenario.includes('other_pr_');
      const returnedPullRequestNumber = otherPullRequest ? 43 : 42;
      const returnUrl = (number: number) => scenario === 'pr_before_return_unknown_url'
        ? `https://forge.example/change/${number}` : prUrl + number;
      let captureHead = headSha;
      let captureComputerOnline = true;
      let bodyVersion = 1;
      const fixture = planGraphFixture();
      const scope = { serverId: 'home', accountId: 'account' };
      const worker = { sessionId: 'worker' };
      const task = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown, claimant?: typeof worker) =>
        executeInternalTaskAction({ actionId, input, scope, claimant, port: fixture.port, createId: () => 'task', requireCurrent() {},
          linkedEvidence: {
            readPullRequest: async ({ prRef }) => ({ url: prRef.url, state: 'open', headBranch: 'topic', headSha: captureHead }),
            compareCommit: async () => undefined, readDeployment: async () => null,
          },
        });
      const created = await task('tasks.internal.create', { fields: { title: 'Update the guide' } });
      if (created.status !== 'applied' || !('todo' in created)) throw new Error('Task was not created');
      const taskId = created.todo.id;
      const returned = async (version: number, work: { prNumber: number; second?: true; existingAttempt?: typeof worker;
        replaceAttempt?: typeof worker }) => {
        let attempt = work.existingAttempt;
        if (!attempt) {
          const newAttempt = { ...worker, runId: work.replaceAttempt ? 'third-run' : work.second ? 'second-run' : 'first-run' };
          const replaceAttempt = work.replaceAttempt ?? (work.second ? { ...worker, runId: 'first-run' } : undefined);
          const take = await task('tasks.internal.transition', { taskId, expectedVersion: version, state: 'started',
            claim: { kind: 'take', attemptBinding: newAttempt, ...(replaceAttempt ? { replaceAttempt } : {}), takeKey: newAttempt.runId } });
          if (take.status !== 'applied' || !('todo' in take)) throw new Error('Task was not taken: ' + JSON.stringify(take));
          version = take.todo.version;
          attempt = newAttempt;
        }
        const result = await task('tasks.internal.transition', { taskId, expectedVersion: version, state: 'ready_for_review',
          claim: { kind: 'result', ...(scm ? { finish: { prRef: { url: returnUrl(work.prNumber),
            ...(scenario === 'pr_url_only_give' ? {} : { headSha: captureHead }) } } }
            : { results: [{ artifactId: 'guide', bodyVersion }] }) } }, attempt);
        if (result.status !== 'applied' || !('todo' in result)) throw new Error('Task was not returned: ' + JSON.stringify(result));
        return result.todo;
      };
      let firstReturn = beforeReturn ? created.todo : await returned(created.todo.version, { prNumber: 42 });
      const subject = { kind: 'document' as const, artifactId: 'guide', bodyVersion: 1 };
      const owningTask = { ownerAccountId: created.scope.accountId, taskId };
      const records = createInMemoryReviewRecordPortV1();
      const makeComments = (reviewId: string) => Array.from({ length: 20 }, (_, index) => {
        const id = 'finding-' + index;
        return ReviewCommentV1Schema.parse({ v: 1, id, threadId: id, reviewId, accountId: scope.accountId,
          runId: 'review-run', findingId: id, findingIdentity: (index + 1).toString(16).padStart(64, '0'),
          body: 'Correct paragraph ' + index + '.', bodyVersion: 1, state: 'open', reviewTriageStatus: 'accept',
          serverRevision: 1, createdAt: 1, updatedAt: 1, edits: [], flags: {}, dispositions: {}, transitions: [],
          anchor: { kind: 'finding', runId: 'review-run', findingId: id }, snapshot: { kind: 'none', capturedAt: 1 },
          author: { kind: 'user', userId: scope.accountId } });
      });
      const context = { serverId: scope.serverId, runtimeAccountId: scope.accountId, defaultSessionMachineId: 'machine',
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
      const deliveries = new Map<string, string>();
      const history = new Set<string>();
      let lostReply = scenario === 'lost_reply';
      let starts = 0;
      let loseTake = scenario === 'lost_take' || scenario === 'failed_retry_read' || scenario === 'new_fix_lost_take';
      let failRead = scenario === 'pr_start_task_unavailable';
      let failMessage = scenario === 'failed_message';
      const handoverSession = 'next-worker';
      const executionTarget = { serverId: scope.serverId, machineId: 'machine' };
      let summaryReads = 0;
      let transitions = 0;
      let taskReads = 0;
      const executor = createActionExecutor({
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
        prepareSessionSpawnNewInput: async input => ({
          input: { ...input, agentTarget: input.agentTarget ?? {
            kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          } },
          defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} },
        }),
        reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'machine',
        artifactAction: async ({ actionId }) => {
          expect(actionId).toBe(ARTIFACT_GET_ACTION_ID_V1);
          return { artifact: { artifactId: subject.artifactId, ownerAccountId: scope.accountId, access: 'owner', publicAudience: 'none',
            header: { v: 1, title: 'Guide', kind: PROMPT_DOC_ARTIFACT_KIND_V2 },
            body: JSON.stringify({ v: 1, markdown: 'The guide.', createdAtMs: 1, updatedAtMs: 2 }),
            revision: { headerVersion: 1, bodyVersion }, seq: 1, createdAt: 1, updatedAt: 2,
          } };
        },
        scmActionExecute: async ({ actionId, input }) => {
          if (!captureComputerOnline) return { success: false, errorCode: 'DIFF_UNAVAILABLE', error: 'Capture computer offline' };
          expect(actionId).toBe('scm.diffSummary.capture');
          return { success: true, comparison: { id: (captureHead === headSha ? 'a' : 'b').repeat(64), source,
            repository: { rootPath: '/repo' }, endpoints: { before: baseOid, after: captureHead },
            ...(pullRequest ? { pullRequest: { baseOid, url: prUrl + prSource.locator.number } } : {}),
            inventory: { state: 'complete', reasons: [], files: [{ path: 'a.ts', changeKind: 'modified', binary: false,
              generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }] },
          }, metadata: { source, sourceKey: 'selected-pr' } };
        },
        homeDomainAction: async ({ actionId, input }) => {
          const humanState = (reviewId: string, roundOrdinal: number) => ({
            reviewId, roundOrdinal, requests: [], verdicts: [], needsYou: {
              reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: true, requestedVerdict: true,
              pendingDecisions: false, canSubmitVerdict: true,
            },
          });
          if (actionId === REVIEW_HUMAN_ACTION_IDS_V1.setReviewers) {
            const { reviewId, roundOrdinal } = ReviewReviewersSetInputV1Schema.parse(input);
            return humanState(reviewId, roundOrdinal);
          }
          expect(actionId).toBe('review.get');
          summaryReads++;
          const metadata = records.readMetadata(reviewId)!;
          return { review: { ...metadata, ...(scenario === 'page_give' ? { owningTask: undefined } : {}), reviewId, createdAt: 1, updatedAt: 1,
            counts: { total: comments.length, needsDecision: 0 } },
          human: humanState(reviewId, metadata.currentRoundOrdinal) };
        },
        reviewCommentAction: async ({ input }) => {
          const metadata = records.readMetadata(reviewId)!;
          const { commentIds: selected, includeTaskLink } = ReviewCommentListActionRequestV1Schema.parse(input);
          return { items: comments.filter(comment => !selected || selected.includes(comment.id)), cursor: null,
            ...(includeTaskLink && metadata.owningTask
              ? { taskLink: { currentRoundOrdinal: metadata.currentRoundOrdinal, owningTask: metadata.owningTask } } : {}) };
        },
        internalTaskAction: async ({ actionId, input, claimant, context }) => {
          if (actionId === 'tasks.internal.transition' && context.runtimeAccountId !== scope.accountId) {
            return { status: 'refused', reason: 'resource_permission_denied' };
          }
          if (actionId === 'tasks.internal.read') taskReads++;
          if (actionId === 'tasks.internal.read' && failRead) {
            failRead = false;
            throw new Error('Task Home unavailable during retry');
          }
          if (actionId === 'tasks.internal.transition') transitions++;
          const outcome = await task(actionId, input, claimant);
          if (actionId === 'tasks.internal.transition' && loseTake && outcome.status === 'applied') {
            loseTake = false;
            throw new Error('Take committed before the connection dropped');
          }
          return outcome;
        },
        discussionAction: async ({ actionId, input }) => {
          if (actionId !== 'discussion.post') throw new Error('Unexpected Discussion action');
          const { localId, content } = input as { localId: string; content: unknown };
          history.add(localId);
          return { v: 1, serverId: scope.serverId, messageSeq: 1, message: {
            id: localId, discussionId: 'correction', localId, seq: 1, authorAccountId: null, accountActor: null,
            producerV1: null, createdAt: 1, mentionedAccountIds: [], content,
            messageRef: { kind: 'discussion', discussion: { serverId: scope.serverId, discussionId: 'correction' }, messageId: localId },
          } };
        },
        resolveSessionReference: async ({ sessionId }) => ({ kind: 'unique', address: { serverId: scope.serverId, sessionId: sessionId! } }),
        sessionSpawnNew: async ({ initialInput, admittedInput }) => {
          expect(initialInput).toBeUndefined();
          if (scenario === 'new_fix_lost_take') {
            expect(admittedInput?.creationKey).toBe('fix-one');
          } else {
            expect(admittedInput?.recordAssociationKey).toBe(recordKey);
          }
          starts++;
          if (scenario === 'held_after_birth') {
            expect(await task('tasks.internal.edit', { taskId, fields: { hold: {} } })).toMatchObject({ status: 'applied' });
          }
          if (starts === 1 && scenario === 'failed_start_then_retry') return { type: 'error', code: 'spawn_failed', retryable: false };
          return { type: 'success', disposition: 'created', sessionId: handoverSession, executionTarget,
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        },
        sessionSendMessage: async ({ sessionId, localId, message }) => {
          const live = await task('tasks.internal.read', { taskId });
          if (scenario !== 'standalone') expect(live).toMatchObject({ status: 'applied', todo: { state: 'started', attemptBinding: { sessionId } } });
          if (failMessage) {
            failMessage = false;
            return { status: 'rejected', code: 'session_input_cancelled' };
          }
          deliveries.set(localId, message);
          if (lostReply) {
            lostReply = false;
            throw new Error('Reply lost after accepting the message');
          }
          return { status: 'accepted', localId };
        },
      });
      const started = await executor.execute('review.start', {
        ...(scm ? { source, cwd: '/repo', sessionId: worker.sessionId } : { sessionId: worker.sessionId, scope: 'document', subject }),
        instructions: 'Review the returned work.',
        reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: 'reviewer' }, required: true }],
        ...(scenario === 'standalone' ? {} : { owningTask }),
      }, context);
      if (scenario === 'pr_start_task_unavailable') failRead = false;
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { reviewRound: { roundOrdinal: 1 } } });
      if (!started.ok) throw new Error('Review did not start');
      const firstRound = ReviewRoundBindingV1Schema.parse((started.result as { reviewRound: unknown }).reviewRound);
      const { reviewId } = firstRound;
      let { roundOrdinal } = firstRound;
      const comments = makeComments(reviewId);
      const selected = comments.slice(0, 2).map(comment => comment.id);
      const press = (actionRequestId: string, commentIds = selected) => executor.execute('review.apply', {
        reviewId, roundOrdinal, sessionId: worker.sessionId, commentIds,
      }, { serverId: scope.serverId, runtimeAccountId: scenario === 'read_only' ? 'reader' : scope.accountId,
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId });
      if (beforeReturn) firstReturn = await returned(firstReturn.version, { prNumber: returnedPullRequestNumber });
      if (scenario === 'pr_before_return_computer_offline') captureComputerOnline = false;
      let replacement = firstReturn;
      if (scenario.startsWith('pr_new_round_') || scenario === 'document_new_edition') {
        expect(await press('round-one')).toMatchObject({ ok: true });
        expect(deliveries.size).toBe(1);
        const live = await task('tasks.internal.read', { taskId });
        if (live.status !== 'applied' || !('todo' in live) || !live.todo.attemptBinding) throw new Error('Fix did not take the Task');
        if (pullRequest) captureHead = '3'.repeat(40);
        else bodyVersion = 2;
        replacement = await returned(live.todo.version, { prNumber: 42, existingAttempt: live.todo.attemptBinding });
        deliveries.clear();
        history.clear();
        transitions = 0;
      }
      if (scenario.startsWith('pr_new_round_') || scenario === 'document_new_round' || scenario === 'document_new_edition') {
        const readsBeforeRound = taskReads;
        const next = pullRequest ? await executor.execute('review.prepare_round', {
          reviewRound: firstRound, previousRoundContext: {},
          reviewInput: { source, cwd: '/repo', sessionId: worker.sessionId, instructions: 'Review the revised work.',
            reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: 'reviewer' }, required: true }] },
          comparisonCapture: { source, cwd: '/repo', sessionId: worker.sessionId },
        }, context) : await executor.execute('review.new_round', { reviewId, subject: { ...subject, bodyVersion } }, context);
        expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { reviewRound: { roundOrdinal: 2 } } });
        if (!next.ok) throw new Error('Review did not continue');
        ({ roundOrdinal } = ReviewRoundBindingV1Schema.parse((next.result as { reviewRound: unknown }).reviewRound));
        if (scenario === 'pr_new_round_replaced') {
          expect.soft(taskReads - readsBeforeRound, 'Task reads to start round 2').toBe(1);
          expect.soft((await records.read(reviewId))?.rounds[1]?.taskReturn, 'round 2 sealed return').toEqual({
            task: owningTask, version: replacement.lastReturned?.version,
          });
        }
      }
      const metadata = records.readMetadata(reviewId)!;
      const recordKey = deriveSessionRecordAssociationKeyV1({
        accountId: scope.accountId, record: { kind: 'reviewHandover', id: `${reviewId}:${roundOrdinal}` },
      });
      if (scenario === 'held_give') {
        expect(await task('tasks.internal.edit', { taskId, fields: { hold: {} } })).toMatchObject({ status: 'applied' });
      }
      const replaced = scenario === 'moved_on' || scenario.startsWith('same_') || scenario.startsWith('other_pr_');
      if (replaced) {
        bodyVersion = scenario === 'moved_on' ? 2 : 1;
        replacement = await returned(firstReturn.version, { prNumber: returnedPullRequestNumber, second: true });
        expect(replacement.lastReturned?.version).not.toBe(firstReturn.lastReturned?.version);
      }
      if (scenario === 'pr_new_round_replaced') {
        const reviewedReturn = replacement.lastReturned!;
        replacement = await returned(replacement.version, { prNumber: 42, replaceAttempt: reviewedReturn.by });
        expect(replacement.lastReturned?.by).not.toEqual(reviewedReturn.by);
      }
      // Corrections reopen the sealed Review and read the saved Task through their normal ports.
      expect((await records.read(reviewId))?.rounds[roundOrdinal - 1]).toMatchObject(scm
        ? { reviewedHead: captureHead }
        : { subject: { ...subject, bodyVersion: replaced ? 1 : bodyVersion } });
      if (scm) expect(replacement.handoff?.prRef).toMatchObject({
        headSha: captureHead, url: returnUrl(returnedPullRequestNumber),
      });
      if (scenario.startsWith('pr_before_return')) {
        const round = (await records.read(reviewId))?.rounds[0];
        expect(round?.comparisonCapture?.input.source).toEqual(prSource);
        expect(round?.taskReturn).toBeUndefined();
      }
      const stale = replaced || scenario === 'pr_new_round_replaced' || (beforeReturn && otherPullRequest);
      const expectUntouched = async (result: ActionExecuteResult) => {
        expect(result).toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
        expect(transitions).toBe(0);
        expect(starts).toBe(0);
        expect(deliveries.size).toBe(0);
        expect(history.size).toBe(0);
        expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: replacement });
      };
      if (scenario === 'new_fix_lost_take') {
        const fix = (actionRequestId: string) => executor.execute('review.apply', {
          reviewId, roundOrdinal: metadata.currentRoundOrdinal, task: metadata.owningTask,
          destination: 'newSession', creationKey: 'fix-one', commentIds: selected, text: 'Correct the selected paragraphs.',
          executionTarget, directory: '/repo',
        }, { serverId: scope.serverId, runtimeAccountId: scope.accountId,
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId });
        const first = await fix('request-one');
        expect(first, JSON.stringify(first)).toMatchObject({ ok: false,
          details: { reviewHandoverSessionId: handoverSession, retryReviewHandover: true } });
        expect(deliveries.size).toBe(0);
        const retry = await fix('request-two');
        expect(retry).toMatchObject({ ok: true, result: { status: 'spawned',
          spawn: { sessionId: handoverSession, initialInput: { status: 'accepted' } } } });
        expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: {
          state: 'started', version: replacement.version + 1, attemptBinding: { sessionId: handoverSession },
        } });
        expect(deliveries.size).toBe(1);
        return;
      }
      if (handover) {
        const handOver = (creationKey: string) => executor.execute('session.spawn_new', {
          creationKey, recordAssociationKey: recordKey, executionTarget, directory: { kind: 'path', path: '/repo' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          initialInput: { text: 'Continue the guide' },
          reviewHandover: { reviewId, roundOrdinal: metadata.currentRoundOrdinal,
            ...(scenario === 'page_give' ? { task: { ownerAccountId: created.scope.accountId, taskId } } : {}) },
        }, { serverId: scope.serverId, runtimeAccountId: scope.accountId, surface: 'ui', authority: 'present_user',
          actionCaller: { kind: 'host' }, actionRequestId: creationKey });
        const first = await handOver('first-start');
        if (stale) {
          await expectUntouched(first);
          return;
        }
        if (scenario === 'pr_give_replay' || scenario === 'pr_new_round_give' || scenario === 'pr_url_only_give') {
          expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { sessionId: handoverSession,
            initialInput: { status: 'accepted' } } });
          await expect(handOver('first-start')).resolves.toMatchObject({ ok: true, result: { sessionId: handoverSession } });
          expect(deliveries.size).toBe(1);
          expect(history.size).toBe(1);
          expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: {
            state: 'started', version: replacement.version + 1, attemptBinding: { sessionId: handoverSession },
          } });
          return;
        }
        if (scenario === 'held_give') {
          expect(first).toMatchObject({ ok: false, errorCode: 'on_hold' });
          expect(starts).toBe(0);
          expect(deliveries.size).toBe(0);
          return;
        }
        if (scenario === 'held_after_birth') {
          expect(first, JSON.stringify(first)).toMatchObject({ ok: false, errorCode: 'task_version_conflict',
            details: { reviewHandoverSessionId: handoverSession, retryReviewHandover: true } });
          const remaining = await task('tasks.internal.read', { taskId });
          expect(remaining).toMatchObject({ status: 'applied',
            todo: { state: 'ready_for_review', lastReturned: firstReturn.lastReturned } });
          expect(remaining).not.toHaveProperty('todo.attemptBinding');
          expect(starts).toBe(1);
          expect(deliveries.size).toBe(0);
          return;
        }
        if (scenario !== 'page_give') {
          expect(starts, JSON.stringify(first)).toBe(1);
          if (scenario === 'failed_start_then_retry') {
            expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: {
              state: 'ready_for_review', version: firstReturn.version, results: [{ artifactId: subject.artifactId, bodyVersion: subject.bodyVersion }],
            } });
          } else {
            expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: {
              state: 'started', attemptBinding: { sessionId: handoverSession },
            } });
            expect(first, JSON.stringify(first)).toMatchObject(scenario === 'failed_message'
              ? { ok: true, result: { sessionId: handoverSession, initialInput: { status: 'rejected', code: 'session_input_cancelled' } } }
              : { ok: false, details: { reviewHandoverSessionId: handoverSession, retryReviewHandover: true } });
          }
          expect(deliveries.size).toBe(0);
        }
        if (scenario === 'failed_retry_read') {
          failRead = true;
          expect(await handOver('first-start')).toMatchObject({ ok: false });
          expect(starts).toBe(1);
        }
        const retry = scenario === 'page_give' ? first
          : await handOver(scenario === 'failed_start_then_retry' ? 'second-start' : 'first-start');
        expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true, result: { type: 'success',
          sessionId: handoverSession, initialInput: { status: 'accepted' } } });
        expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: {
          state: 'started', version: replacement.version + 1, attemptBinding: { sessionId: handoverSession }, results: [{ artifactId: subject.artifactId, bodyVersion: subject.bodyVersion }],
        } });
        expect(deliveries.size).toBe(1);
        return;
      }
      const outcome = await press('first-press', scenario === 'empty' ? [] : selected);
      if (scenario === 'standalone') {
        expect(outcome).toMatchObject({ ok: true });
        expect(summaryReads).toBe(0);
        expect(deliveries.size).toBe(1);
        return;
      }
      if (stale) {
        await expectUntouched(outcome);
        return;
      }
      if (scenario === 'empty' || scenario === 'read_only') {
        expect(outcome).toMatchObject(scenario === 'empty' ? { ok: true, result: { status: 'unchanged' } }
          : { ok: false, errorCode: 'resource_permission_denied' });
        expect(deliveries.size).toBe(0);
        expect(history.size).toBe(0);
        expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: { state: 'ready_for_review' } });
        return;
      }
      if (scenario === 'lost_reply') {
        expect(outcome).toMatchObject({ ok: false });
        expect(await press('first-press')).toMatchObject({ ok: true });
      } else {
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
      }
      if (scenario === 'pr_replay' || scenario === 'pr_new_round_apply') await expect(press('first-press')).resolves.toMatchObject({ ok: true });
      expect(deliveries.size).toBe(1);
      expect(history.size).toBe(1);
      const [message] = deliveries.values();
      for (const [index, comment] of comments.entries()) {
        if (index < 2) expect(message).toContain(comment.body);
        else expect(message).not.toContain(comment.body);
      }
      if (scenario === 'fresh_confirmation') {
        expect(await press('second-press', comments.slice(2).map(comment => comment.id))).toMatchObject({ ok: true });
        expect(deliveries.size).toBe(2);
        expect(history.size).toBe(2);
      }
      expect(await task('tasks.internal.read', { taskId })).toMatchObject({ status: 'applied', todo: { version: replacement.version + 1 } });
    });

  it('creates, replaces and clears a Discussion link and keeps it across title-only edits', async () => {
    const { port } = planGraphFixture();
    const base = { scope: { serverId: 'task-home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'task' };
    const first = { serverId: 'discussion-home', discussionId: 'thread-1' };
    const second = { serverId: 'other-home', discussionId: 'thread-1' };
    const edit = (fields: object) => executeInternalTaskAction({
      ...base, actionId: 'tasks.internal.edit', input: { taskId: 'task', fields },
    });
    const read = () => executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId: 'task' } });

    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.create',
      input: { fields: { title: 'Follow up', discussion: first } },
    })).resolves.toMatchObject({ status: 'applied', todo: { discussion: first } });
    await expect(edit({ discussion: second })).resolves.toMatchObject({ status: 'applied' });
    await expect(edit({ dueAt: 1798588800000 })).resolves.toMatchObject({ status: 'applied', todo: { discussion: second } });
    await expect(edit({ title: 'New title' })).resolves.toMatchObject({ status: 'applied' });
    await expect(read()).resolves.toMatchObject({ status: 'applied', todo: { title: 'New title', discussion: second } });
    await expect(edit({ discussion: null })).resolves.toMatchObject({ status: 'applied' });
    const cleared = await read();
    expect(cleared).toMatchObject({ status: 'applied' });
    expect(cleared).not.toHaveProperty('todo.discussion');
  });

  it('lets a Session pause its own Task and asks before the same Session allows it', async () => {
    const f = planGraphFixture();
    const task = createTodoItemV1({ id: 'phase', title: 'Review phase', group: true }, 1);
    f.rows.set('todo.phase', { key: 'todo.phase', value: task, version: 1 });
    let approval: ApprovalRequest | null = null;
    const scope = { serverId: 'home', accountId: 'account' };
    const executor = createActionExecutorWithEmptyAutomationPort({
      sessionList: async () => ({ sessions: [] }),
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'allow-review' }; },
      approvalsGet: async () => approval,
      approvalsUpdate: async ({ request }) => { approval = request; return { ok: true }; },
      sessionSendMessage: async input => ({ status: 'accepted', localId: input.localId }),
      internalTaskAction: async ({ actionId, input, claimant }) => executeInternalTaskAction({
        actionId, input, scope, claimant, port: f.port, requireCurrent() {}, createId: () => 'unused',
      }),
    });
    const context = { serverId: 'home', serverIdentityId: 'home-identity', runtimeAccountId: 'account' };
    const session: ActionExecutorContext = { ...context, surface: 'agent', authority: 'account_automation',
      defaultSessionId: 'worker', actionCaller: { kind: 'session', sessionId: 'worker', starterDepth: 1, turnDepth: 2 } };

    await expect(executor.execute('tasks.internal.edit', { taskId: task.id, expectedVersion: 1,
      fields: { hold: { reason: 'Finish the review' } }, }, { ...session, actionRequestId: 'pause' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'applied', todo: {
        hold: { by: { kind: 'session', sessionId: 'worker' }, reason: 'Finish the review' },
      } } });

    const allow = { taskId: task.id, expectedVersion: 2, fields: { hold: null } };
    await expect(executor.execute('tasks.internal.edit', allow, { ...session, actionRequestId: 'allow' }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'allow-review' } });
    expect(f.rows.get('todo.phase')).toMatchObject({ version: 2, value: { hold: { by: { sessionId: 'worker' } } } });
    expect(approval).toMatchObject({ status: 'open', actionArgs: allow, requestedSurface: 'agent', approval: { flow: 'deferred' } });

    await expect(executor.execute('approval.request.decide', { artifactId: 'allow-review', decision: 'approve' }, {
      ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(f.rows.get('todo.phase')).toMatchObject({ version: 3 });
    expect(f.rows.get('todo.phase')?.value).not.toHaveProperty('hold');
    const limit = { amount: '12', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } as const;
    for (const [index, workSpendingLimit] of [limit, { ...limit, amount: '13' }, null].entries()) {
      const expectedVersion = 3 + index;
      const terms = { taskId: task.id, expectedVersion, fields: { workSpendingLimit } };
      await expect(executor.execute('tasks.internal.edit', terms, { ...session, actionRequestId: 'terms-' + index }))
        .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(f.rows.get('todo.phase')?.version).toBe(expectedVersion);
      await expect(executor.execute('tasks.internal.edit', terms, {
        ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      })).resolves.toMatchObject({ ok: true, result: { status: 'applied', todo: { version: expectedVersion + 1 } } });
    }
  });

  it('takes the reason afterwards from whoever paused, and from nobody else', async () => {
    const f = planGraphFixture();
    const mine = { at: 5, by: { kind: 'person' as const, accountId: 'account' } };
    const agents = { at: 5, by: { kind: 'session' as const, sessionId: 'worker' }, reason: 'Finish the review' };
    f.rows.set('todo.mine', { key: 'todo.mine', value: { ...createTodoItemV1({ id: 'mine', title: 'Mine' }, 1), hold: mine }, version: 1 });
    f.rows.set('todo.agents', { key: 'todo.agents', value: { ...createTodoItemV1({ id: 'agents', title: 'Agents' }, 1), hold: agents }, version: 1 });
    const pause = (taskId: string, hold: { reason?: string }) => executeInternalTaskAction({
      actionId: 'tasks.internal.edit', input: { taskId, fields: { hold } }, scope: { serverId: 'home', accountId: 'account' },
      port: f.port, requireCurrent() {}, createId: () => 'unused',
    });
    await pause('mine', { reason: 'Until Sam has read it' });
    expect(f.rows.get('todo.mine')?.value).toMatchObject({ hold: { ...mine, reason: 'Until Sam has read it' } });
    // Pausing again without words keeps the ones that stand there.
    await pause('mine', {});
    expect(f.rows.get('todo.mine')?.value).toMatchObject({ hold: { ...mine, reason: 'Until Sam has read it' } });
    await pause('agents', { reason: 'Something else' });
    expect(f.rows.get('todo.agents')?.value).toMatchObject({ hold: agents });
  });

  it('previews a job at the status a recipient reads without its private sub-Tasks', async () => {
    const { port } = planGraphFixture();
    const job = createTodoItemV1({ id: 'job', title: 'Job', group: true, state: 'unstarted' }, 1);
    const phase = createTodoItemV1({ id: 'phase', title: 'Private phase', group: true, parentId: 'job' }, 1);
    const child = createTodoItemV1({ id: 'child', title: 'Private work', parentId: 'phase', state: 'completed' }, 23);
    const read = (accountId: string, sharePreview?: true, taskId = 'job') => {
      const access = accountId === 'owner' ? 'owner' : 'view';
      const row = (task: typeof job) => ({ ownerAccountId: 'owner', taskId: task.id, version: 1, access,
        encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: task } });
      return executeInternalTaskAction({ actionId: 'tasks.internal.read', input: { taskId, ownerAccountId: 'owner', sharePreview },
        scope: { serverId: 'home', accountId }, port, requireCurrent() {}, createId: () => 'unused',
        resources: { accountId, requireCurrent() {},
          request: async ({ path }) => ({ status: 200, body: path === '/v1/tasks'
            ? { tasks: accountId === 'owner' ? [row(job), row(phase), row(child)] : [row(job)] }
            : row(taskId === 'phase' ? phase : job) }),
          crypto: { randomBytes: length => new Uint8Array(length), open: async () => null, seal: async () => '',
            openKey: async () => null, openAccount: async () => ({ value: null }), sealAccount: async () => '' } },
      });
    };
    const owner = await read('owner');
    const recipient = await read('recipient');
    const preview = await read('owner', true);
    expect(owner).toMatchObject({ status: 'applied', todo: { state: 'completed', done: true, completedAt: 23 } });
    expect(recipient).toMatchObject({ status: 'applied', todo: { state: 'unstarted', done: false } });
    expect(preview).toMatchObject({ status: 'applied', sharePreviewGroup: 'job', todo: { state: 'unstarted', done: false } });
    expect(preview).not.toHaveProperty('todo.completedAt');
    const phasePreview = await read('owner', true, 'phase');
    expect(phasePreview).toMatchObject({ status: 'applied', sharePreviewGroup: 'phase' });
    expect(phasePreview).not.toHaveProperty('todo.parentId');
  });

  it('reads the same job state in the exact Action and filtered list without writing the job', async () => {
    const { port, rows } = planGraphFixture();
    const write = (fields: Parameters<typeof createTodoItemV1>[0]) => rows.set(`todo.${fields.id}`, {
      key: `todo.${fields.id}`, value: createTodoItemV1(fields, 1), version: 1,
    });
    write({ id: 'phase', title: 'Build', group: true, parentId: 'job' });
    write({ id: 'canceled', title: 'Skipped', parentId: 'phase', state: 'canceled' });
    const run = (actionId: 'tasks.internal.read' | 'tasks.internal.list' | 'tasks.internal.transition', input: unknown) =>
      executeInternalTaskAction({ actionId, input, port, scope: { serverId: 'home', accountId: 'account' },
        requireCurrent() {}, createId: () => 'unused', claimant: { sessionId: 'worker' } });
    const job = (state: 'unstarted' | 'started' | 'backlog') => rows.set('todo.job', {
      key: 'todo.job', version: 1,
      value: {
        ...createTodoItemV1({ id: 'job', title: 'Job', group: true, state, createdBy: 'account' }, 1),
        planOrigin: { sessionId: 'lead', source: { kind: 'plan_run', id: 'plan' }, digest: 'saved' },
      },
    });
    const read = async (state: string) => {
      expect(await run('tasks.internal.read', { taskId: 'job' })).toMatchObject({
        status: 'applied', todo: { id: 'job', state, done: state === 'completed', version: 1, savedLeadSessionId: 'lead' },
      });
      expect(await run('tasks.internal.list', { state })).toMatchObject({
        status: 'ok', todos: expect.arrayContaining([expect.objectContaining({ id: 'job', state })]),
      });
      if (state !== 'unstarted') {
        const open = await run('tasks.internal.list', { state: 'unstarted' });
        expect(open).toMatchObject({ status: 'ok' });
        if (open.status === 'ok') expect(open.todos.map(todo => todo.id)).not.toContain('job');
      }
    };
    job('unstarted');
    await read('unstarted');
    job('started');
    await read('started');
    write({ id: 'work', title: 'Work', parentId: 'phase', state: 'ready_for_review' });
    job('unstarted');
    await read('started');
    const before = structuredClone(rows.get('todo.job'));
    expect(await run('tasks.internal.transition', { taskId: 'work', state: 'completed' })).toMatchObject({ status: 'applied' });
    await read('completed');
    expect(rows.get('todo.job')).toEqual(before);
    job('started');
    await read('completed');
    job('backlog');
    await read('backlog');
    job('unstarted');
    write({ id: 'another', title: 'Finished work', parentId: 'phase', state: 'completed' });
    await read('completed');
    expect(await run('tasks.internal.transition', { taskId: 'work', state: 'unstarted' })).toMatchObject({ status: 'applied' });
    await read('started');
  });

  it('hides a former or retained lead Session from another Account read and list', async () => {
    const { port, rows } = planGraphFixture();
    const lead = { kind: 'session' as const, sessionId: 'lead-session' };
    const resources: TaskResourceV1[] = [];
    const write = (id: string, planOrigin: string, formerWorkers?: readonly string[]) => rows.set(`todo.${id}`, {
      key: `todo.${id}`, version: 1,
      value: (() => {
        const todo = { ...createTodoItemV1({ id, title: id, group: true, state: 'started' }, 1),
        assignee: lead,
        ...(formerWorkers === undefined ? {} : { formerWorkers }),
        planOrigin: { sessionId: planOrigin, source: { kind: 'plan_run', id: 'plan' }, digest: id } };
        resources.push({ ownerAccountId: 'owner', taskId: id, version: 1, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null,
          content: { t: 'plain', v: todo } });
        return todo;
      })(),
    });
    write('origin-lead', 'lead-session');
    write('former-lead', 'another-session', [digestTodoWorkerSessionIdV1(lead.sessionId)]);
    const resourceOptions = (accountId: string) => ({ accountId, requireCurrent() {},
      crypto: { randomBytes: (length: number) => new Uint8Array(length), openAccount: async () => ({ value: null }),
        sealAccount: async () => '', openKey: async () => null, open: async () => null, seal: async () => '' },
      request: async ({ method, path }: { method: 'GET' | 'PUT' | 'POST' | 'DELETE'; path: string }) => {
        if (method !== 'GET') return { status: 405, body: { error: 'method_not_allowed' } };
        if (path === '/v1/tasks') return { status: 200, body: { tasks: resources } };
        const match = path.match(/^\/v1\/tasks\/owner\/([^/]+)$/);
        const resource = resources.find(item => item.taskId === match?.[1]);
        return resource ? { status: 200, body: resource } : { status: 404, body: { error: 'task_not_found' } };
      },
    });
    const run = (accountId: string, actionId: 'tasks.internal.read' | 'tasks.internal.list', input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId }, port,
        requireCurrent() {}, createId: () => 'unused', resources: resourceOptions(accountId) });

    for (const id of ['origin-lead', 'former-lead']) {
      await expect(run('owner', 'tasks.internal.read', { ownerAccountId: 'owner', taskId: id })).resolves.toMatchObject({
        status: 'applied', todo: { id, assignee: lead },
      });
      await expect(run('viewer', 'tasks.internal.read', { ownerAccountId: 'owner', taskId: id })).resolves.toMatchObject({ status: 'applied' });
      const hidden = await run('viewer', 'tasks.internal.read', { ownerAccountId: 'owner', taskId: id });
      expect(hidden).not.toHaveProperty('todo.assignee');
    }
    const listed = await run('viewer', 'tasks.internal.list', {});
    expect(listed).toMatchObject({ status: 'ok' });
    if (listed.status === 'ok') {
      for (const todo of listed.todos.filter(todo => todo.id === 'origin-lead' || todo.id === 'former-lead')) {
        expect(todo).not.toHaveProperty('assignee');
      }
    }
  });

  it.each([
    { state: 'completed', childState: 'unstarted', ready: false },
    { state: 'canceled', childState: 'unstarted', ready: false },
    { state: 'completed', childState: undefined, ready: false },
    { state: 'completed', childState: 'canceled', ready: true },
  ] as const)('shows a phase marked $state with child $childState and keeps its dependency ready=$ready', async ({ state, childState, ready }) => {
    const { port, rows } = planGraphFixture();
    const write = (fields: Parameters<typeof createTodoItemV1>[0]) => rows.set(`todo.${fields.id}`, {
      key: `todo.${fields.id}`, value: createTodoItemV1(fields, 1), version: 1,
    });
    write({ id: 'phase', title: 'Phase', group: true, state });
    if (childState !== undefined) write({ id: 'work', title: 'Work', parentId: 'phase', state: childState });
    write({ id: 'waiting', title: 'Waiting', blockedBy: ['phase'] });
    const run = (actionId: 'tasks.internal.read' | 'tasks.internal.list' | 'tasks.internal.transition', input: unknown) =>
      executeInternalTaskAction({ actionId, input, port, scope: { serverId: 'home', accountId: 'account' },
        requireCurrent() {}, createId: () => 'unused', claimant: { sessionId: 'worker' } });
    expect(await run('tasks.internal.read', { taskId: 'phase' })).toMatchObject({ todo: { state } });
    const readiness = ready ? { ready: true } : { ready: false, reason: 'blocker_not_terminal', blockerTitles: ['Phase'] };
    expect(await run('tasks.internal.read', { taskId: 'waiting' })).toMatchObject({ todo: { readiness } });
    expect(await run('tasks.internal.list', {})).toMatchObject({
      todos: expect.arrayContaining([expect.objectContaining({ id: 'waiting', readiness })]),
    });
    const take = await run('tasks.internal.transition', {
      taskId: 'waiting', expectedVersion: 1, state: 'started', claim: { kind: 'take' },
    });
    expect(take).toMatchObject(ready ? { status: 'applied' } : { status: 'refused', reason: 'task_not_ready' });
  });

  it('keeps a foreign phase blocker unresolved even when it is marked Done', () => {
    const group = createTodoItemV1({ id: 'phase', title: 'Phase', group: true, state: 'completed' }, 1);
    const project = (...children: ReturnType<typeof createTodoItemV1>[]) => createTodoStateReaderV1(
      [group, ...children].map(todo => ({ ownerAccountId: 'owner', todo })), 'viewer', new Set(), 'viewer',
    ).blocker;
    const child = createTodoItemV1({ id: 'child', title: 'Child', parentId: 'phase', state: 'ready_for_review' }, 1);
    expect(project(child)('owner', 'phase')).toBe('unstarted');
    expect(project({ ...child, done: true, state: 'completed' })('owner', 'phase')).toBeUndefined();
    expect(project()('owner', 'phase')).toBeUndefined();
  });

  it('offers only free work beneath the selected job or phase and carries inherited waits', async () => {
    const { rows, port } = planGraphFixture();
    for (const [id, fields] of Object.entries({
      job: { group: true },
      phase: { group: true, parentId: 'job' },
      nested: { group: true, parentId: 'phase', blockedBy: ['decision'] },
      held: { parentId: 'nested' },
      decision: { parentId: 'job' },
      ordinary: { parentId: 'phase' },
      child: { parentId: 'ordinary' },
      review: { parentId: 'phase', state: 'ready_for_review' as const },
      unrelated: {},
    })) {
      rows.set(`todo.${id}`, { key: `todo.${id}`, value: createTodoItemV1({ id, title: id, ...fields }, 1), version: 1 });
    }
    const list = (taskId: string, ready?: boolean) => executeInternalTaskAction({
      actionId: 'tasks.internal.list', input: { descendantsOf: { ownerAccountId: 'account', taskId }, ready },
      scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused',
    });
    const ids = (result: Awaited<ReturnType<typeof list>>) => {
      expect(result.status).toBe('ok');
      return result.status === 'ok' ? result.todos.map(todo => todo.id).sort() : [];
    };
    const job = await list('job', true);
    expect(ids(job)).toEqual(['child', 'decision', 'ordinary']);
    expect(job).toMatchObject({ descendantsOf: { ownerAccountId: 'account', taskId: 'job', complete: true }, notReadyTasks: expect.arrayContaining([
      { ownerAccountId: 'account', taskId: 'held', reason: 'blocker_not_terminal' },
      { ownerAccountId: 'account', taskId: 'review', reason: 'task_review_pending' },
    ]) });
    expect(ids(await list('phase', true))).toEqual(['child', 'ordinary']);
    expect(ids(await list('phase'))).toEqual(['child', 'held', 'ordinary', 'review']);
    expect(await list('ordinary', true)).toEqual({ status: 'unavailable' });
  });

  it('uses the entire phase subtree for list and Take, including after a child reopens', async () => {
    const f = planGraphFixture();
    const write = (id: string, fields: Parameters<typeof createTodoItemV1>[0]) => {
      f.rows.set(`todo.${id}`, { key: `todo.${id}`, value: createTodoItemV1(fields, 1), version: 1 });
    };
    write('phase', { id: 'phase', title: 'Phase', group: true });
    write('nested', { id: 'nested', title: 'Nested phase', group: true, parentId: 'phase', state: 'completed' });
    write('done', { id: 'done', title: 'Canceled', parentId: 'phase', state: 'canceled' });
    write('review', { id: 'review', title: 'Review', parentId: 'nested', state: 'ready_for_review' });
    write('waiting', { id: 'waiting', title: 'Waiting', blockedBy: ['phase'] });
    const run = (actionId: 'tasks.internal.list' | 'tasks.internal.transition', input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId: 'account' },
        port: f.port, requireCurrent() {}, createId: () => 'unused', claimant: { sessionId: 'worker' } });
    const list = () => run('tasks.internal.list', { ready: true });
    const take = () => run('tasks.internal.transition', { taskId: 'waiting', expectedVersion: 1, state: 'started', claim: { kind: 'take' } });
    const blocked = { taskId: 'waiting', reason: 'blocker_not_terminal' };
    expect(await list()).toMatchObject({ notReadyTasks: expect.arrayContaining([expect.objectContaining(blocked)]) });
    expect(await take()).toMatchObject({ status: 'refused', reason: 'task_not_ready' });
    await run('tasks.internal.transition', { taskId: 'review', state: 'completed' });
    expect(await list()).toMatchObject({ todos: expect.arrayContaining([expect.objectContaining({ id: 'waiting' })]) });
    await run('tasks.internal.transition', { taskId: 'review', state: 'unstarted' });
    expect(await list()).toMatchObject({ notReadyTasks: expect.arrayContaining([expect.objectContaining(blocked)]) });
    await run('tasks.internal.transition', { taskId: 'review', state: 'completed' });
    expect(await take()).toMatchObject({ status: 'applied', todo: { id: 'waiting', state: 'started' } });
  });

  it('records a created Session step Task once, even when the same step is submitted again', async () => {
    const { port } = planGraphFixture();
    const actionId = 'tasks.internal.create';
    const input = {
      fields: { title: 'Verify the change' },
      sessionStep: { sessionId: '5b6d59df-fdee-4f3d-af17-0b45cb70a94b', stepId: 'verify' },
    };
    const execute = () => executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId: 'account' },
      port, requireCurrent() {}, createId: () => 'unused' });
    const first = await execute();
    const replay = await execute();
    expect(first).toMatchObject({ status: 'applied', todo: { title: input.fields.title, version: 0 } });
    expect(replay).toMatchObject({ status: 'applied', todo: { title: input.fields.title, version: 0 } });
    const outcome = (result: typeof first) =>
      projectSessionAllowedOutcome(getActionSpec(actionId), {
        ok: true, allowedInSession: true, result: InternalTaskMutationOutputSchema.parse(result),
      }, input);
    expect([outcome(first), outcome(replay)]).toEqual(['done', undefined]);
  });

  it('inherits waits from each readable ancestor and leaves ordinary parents takeable', async () => {
    const f = planGraphFixture();
    const run = (actionId: 'tasks.internal.create' | 'tasks.internal.read' | 'tasks.internal.transition', input: unknown, id = 'unused') =>
      executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId: 'account' },
        port: f.port, requireCurrent() {}, createId: () => id, claimant: { sessionId: 'worker' } });
    for (const [id, fields] of Object.entries({ decide: { group: true }, build: { group: true, blockedBy: ['decide'] },
      intermediate: { parentId: 'build' }, waiting: { parentId: 'intermediate' } })) {
      expect(await run('tasks.internal.create', { fields: { title: id, ...fields } }, id)).toMatchObject({ status: 'applied' });
    }
    const read = (taskId: string) => run('tasks.internal.read', { taskId });
    expect(await read('decide')).toMatchObject({ todo: { readiness: { ready: false, reason: 'task_group' } } });
    expect(await read('waiting')).toMatchObject({ todo: { readiness: { ready: false, reason: 'blocker_not_terminal' } } });
    expect(await run('tasks.internal.create', { fields: { title: 'Decision', parentId: 'decide', state: 'canceled' } }, 'choice'))
      .toMatchObject({ status: 'applied' });
    expect(await read('waiting')).toMatchObject({ todo: { readiness: { ready: true } } });
    expect(await run('tasks.internal.transition', { taskId: 'intermediate', expectedVersion: 0, state: 'started', claim: { kind: 'take' } }))
      .toMatchObject({ status: 'applied' });
  });

  it('refuses observed cycles through phase membership and permits removing an edge', async () => {
    const f = planGraphFixture();
    const run = (actionId: 'tasks.internal.create' | 'tasks.internal.edit', input: unknown, id = 'unused') =>
      executeInternalTaskAction({ actionId, input, scope: { serverId: 'home', accountId: 'account' },
        port: f.port, requireCurrent() {}, createId: () => id });
    const edit = (taskId: string, fields: Record<string, unknown>) => run('tasks.internal.edit', { taskId, fields });
    for (const id of ['phase', 'child', 'waiting']) {
      expect(await run('tasks.internal.create', { fields: { title: id, ...(id === 'child' ? { parentId: 'phase' } : {}),
        ...(id === 'phase' ? { group: true } : {}) } }, id))
        .toMatchObject({ status: 'applied' });
    }
    const ownPhase = await edit('child', { blockedBy: ['phase'] });
    expect(ownPhase).toEqual({ status: 'refused', reason: 'task_dependency_cycle' });
    expect(await edit('phase', { parentId: 'child' })).toEqual({ status: 'refused', reason: 'task_parent_cycle' });
    expect(await edit('waiting', { blockedBy: ['phase'] })).toMatchObject({ status: 'applied' });
    expect(await edit('child', { blockedBy: ['waiting'] })).toEqual(ownPhase);
    expect(await edit('waiting', { blockedBy: null })).toMatchObject({ status: 'applied' });
    expect(await edit('child', { blockedBy: ['waiting'] })).toMatchObject({ status: 'applied' });
  });

  it.each(['started', 'ready_for_review', 'completed', 'canceled', 'claimed'] as const)(
    'refuses a new blocker for a %s Task and permits removing its existing blocker', async state => {
      const f = planGraphFixture();
      const todo = createTodoItemV1({ id: 'task', title: 'Begun', blockedBy: ['prior'],
        state: state === 'claimed' ? 'unstarted' : state }, 1);
      if (state === 'claimed') todo.attemptBinding = { sessionId: 'worker' };
      f.rows.set('todo.task', { key: 'todo.task', value: todo, version: 1 });
      const edit = (blockedBy: string[] | null) => executeInternalTaskAction({
        actionId: 'tasks.internal.edit', input: { taskId: 'task', fields: { blockedBy } },
        scope: { serverId: 'home', accountId: 'account' }, port: f.port, requireCurrent() {}, createId: () => 'unused',
      });
      expect(await edit(['prior', 'another'])).toEqual({ status: 'refused', reason: 'task_blocker_added_after_start' });
      expect(f.writes).toHaveLength(0);
      expect(await edit(null)).toMatchObject({ status: 'applied' });
    },
  );

  it('adopts the exact plan graph in one Task write, retaining only the branch hint', async () => {
    const fixture = planGraphFixture();
    const result = await fixture.adopt({
      tasks: [
        { id: 'implementation', title: 'Implement', details: 'Write the change' },
        { id: 'review', title: 'Review', blockedBy: ['implementation'], baseFromTaskId: 'implementation' },
        { id: 'verify', title: 'Verify', blockedBy: ['implementation', 'review'] },
      ],
    });
    expect(result).toMatchObject({ status: 'plan_applied' });
    if (result.status !== 'plan_applied') throw new Error('Plan was not applied');
    const [implementation, review, verify] = result.tasks.map(task => task.taskId);
    expect(result.tasks.map(task => task.planTaskId)).toEqual(['implementation', 'review', 'verify']);
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.rows.get('todo.index')).toMatchObject({ value: { undoneOrder: [result.jobTaskId, implementation, review, verify] } });
    expect(fixture.rows.get(`todo.${implementation}`)).toMatchObject({ value: {
      title: 'Implement', notes: 'Write the change', parentId: result.jobTaskId,
    } });
    expect(fixture.rows.get(`todo.${review}`)).toMatchObject({ value: {
      blockedBy: [implementation], planWorker: { baseFromTaskId: implementation },
    } });
    expect(fixture.rows.get(`todo.${verify}`)).toMatchObject({ value: { blockedBy: [implementation, review] } });
    for (const task of result.tasks) expect(fixture.rows.get(`todo.${task.taskId}`)?.value).not.toHaveProperty('sessionConsents');
  });

  it.each([
    { tasks: [{ id: 'first', title: 'First', blockedBy: ['missing'] }] },
    { tasks: [{ id: 'first', title: 'First', blockedBy: ['second'] }, { id: 'second', title: 'Second', blockedBy: ['first'] }] },
    { tasks: [{ id: 'first', title: 'First', blockedBy: ['first'] }] },
    { tasks: [{ id: 'first', title: 'First' }, { id: 'first', title: 'Duplicate' }] },
    { tasks: [{ id: 'first', title: 'First', sessionConsents: ['allow-all'] }] },
  ])('refuses a malformed or cyclic plan before committing any Task (%j)', async ({ tasks }) => {
    const fixture = planGraphFixture();
    expect(await fixture.adopt({ tasks })).toMatchObject({ status: 'refused', reason: 'invalid_input' });
    expect(fixture.writes).toHaveLength(0);
  });

  it('reuses the Account KV transaction boundary and never commits a partial or duplicate graph', async () => {
    const fixture = planGraphFixture();
    const tasks = Array.from({ length: 250 }, (_, index) => ({ id: String(index), title: `Task ${index}` }));
    const saved = await fixture.adopt({ tasks });
    expect(saved).toMatchObject({ status: 'plan_applied' });
    expect(fixture.writes).toHaveLength(1);
    const committed = new Map(fixture.rows);
    expect(committed.size).toBe(tasks.length + 2);
    expect(await fixture.adopt({ tasks })).toEqual(saved);
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.rows).toEqual(committed);
  });

  it('leaves create uncertain after a lost reply when its fresh row is absent', async () => {
    const read = vi.fn<AccountJsonKvCollectionPort['read']>(async () => ({ value: null, version: -1 }));
    const mutate = vi.fn<AccountJsonKvCollectionPort['mutate']>(async () => { throw new Error('Connection lost'); });
    const actionId = 'tasks.internal.create';
    const input = { fields: { title: 'Unconfirmed' } };
    const result = await executeInternalTaskAction({
      actionId, input,
      scope: { serverId: 'home', accountId: 'account' }, requireCurrent() {}, createId: () => 'fresh',
      port: { read, list: async () => [], mutate },
    });
    expect(result).toEqual({ status: 'uncertain', reason: 'task_storage_unavailable' });
    expect(projectSessionAllowedOutcome(getActionSpec(actionId), {
      ok: true, allowedInSession: true, result: InternalTaskMutationOutputSchema.parse(result),
    }, input)).toBe('unknown');
    expect(read.mock.calls).toEqual([['todo.index'], ['todo.fresh']]);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('retains the committed label membership change across equivalent edits', async () => {
    let value: unknown = null;
    let version = -1;
    const port: AccountJsonKvCollectionPort = {
      read: async (key) => key === 'todo.task' ? { value, version } : { value: null, version: 0 },
      list: async () => [],
      mutate: async mutations => {
        const row = mutations.find(mutation => mutation.key === 'todo.task')!;
        if (row.version !== version) return { success: false, errors: [{ key: row.key, value, version }] };
        value = row.value;
        version = row.version + 1;
        return { success: true, results: mutations.map(mutation => ({ key: mutation.key, version: mutation.version + 1 })) };
      },
    };
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'task' };
    const createOnlyPort = { ...port, read: async (key: string) => {
      if (key !== 'todo.index') throw new Error('Task create has no permission to read an existing task');
      return port.read(key);
    } };
    await expect(executeInternalTaskAction({ ...base, port: createOnlyPort, actionId: 'tasks.internal.create',
      input: { fields: { title: 'Queue item' } },
    })).resolves.toMatchObject({ status: 'applied', todo: { version: 0 } });
    expect(value).not.toHaveProperty('labelChange');
    const edit = (fields: { labels?: string[]; notes?: string }, expectedVersion?: number) => executeInternalTaskAction({
      ...base, actionId: 'tasks.internal.edit', input: { taskId: 'task', ownerAccountId: 'account', expectedVersion, fields },
    });
    await expect(edit({ labels: ['first', 'second'] }, 0)).resolves.toMatchObject({
      status: 'applied', todo: { version: 1, labelChange: { version: 1, occurredAt: expect.any(Number) } },
    });
    await expect(edit({ labels: ['second', 'first'], notes: 'Revised' })).resolves.toMatchObject({
      status: 'applied', todo: { version: 2, labelChange: { version: 1 } },
    });
    expect(value).toMatchObject({ labels: ['second', 'first'], labelChange: { version: 1 } });
    await expect(edit({ labels: [] })).resolves.toMatchObject({
      status: 'applied', todo: { version: 3, labelChange: { version: 3 } },
    });
  });

  it('keeps the caller revision when the stored Task has already advanced', async () => {
    const todo = createTodoItemV1({ id: 'task', title: 'First writer' }, 1);
    const port: AccountJsonKvCollectionPort = {
      read: async key => key === 'todo.task' ? { value: todo, version: 2 } : { value: null, version: 0 },
      list: async () => [],
      mutate: async mutations => {
        if (mutations.some(mutation => mutation.key === 'todo.task' && mutation.version !== 2)) {
          return { success: false, errors: [{ key: 'todo.task', value: todo, version: 2 }] };
        }
        throw new Error('A stale writer must never replace the latest revision');
      },
    };
    const invocation = {
      scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused',
    };
    expect(await executeInternalTaskAction({ ...invocation, actionId: 'tasks.internal.read', input: { taskId: 'task' } }))
      .toMatchObject({ status: 'applied', todo: { version: 2 } });
    expect(await executeInternalTaskAction({ ...invocation, actionId: 'tasks.internal.edit',
      input: { taskId: 'task', expectedVersion: 1, fields: { title: 'Stale writer' } },
    })).toEqual({ status: 'refused', reason: 'task_version_conflict' });
  });

  it('batches label-catalog and todo.index into one readMany call during tasks.internal.list', async () => {
    const todo = createTodoItemV1({ id: 'task-1', title: 'Batched read', labels: ['bug'] }, 10);
    const readSpy = vi.fn<AccountJsonKvCollectionPort['read']>(async () => ({ value: null, version: -1 }));
    const readManySpy = vi.fn(async (keys: readonly string[]) => new Map<string, Readonly<{ value: unknown; version: number }>>(
      keys.map(key => {
        if (key === TODO_LABEL_CATALOG_KEY_V1) return [key, { value: { v: 1, colors: { bug: 'danger' } }, version: 3 }];
        if (key === 'todo.index') return [key, { value: { undoneOrder: ['task-1'], completedOrder: [] }, version: 5 }];
        return [key, { value: null, version: -1 }];
      }),
    ));
    const port: AccountJsonKvCollectionPort = {
      read: readSpy,
      readMany: readManySpy,
      list: async () => [],
      mutate: async () => ({ success: true, results: [] }),
    };
    const result = await executeInternalTaskAction({
      scope: { serverId: 'home', accountId: 'account' },
      port,
      requireCurrent() {},
      createId: () => 'unused',
      actionId: 'tasks.internal.list',
      input: {},
      resources: {
        accountId: 'account',
        requireCurrent() {},
        crypto: {
          randomBytes: () => new Uint8Array(32),
          seal: async () => 'sealed',
          open: async () => todo,
          openAccount: async () => ({ value: todo }),
          sealAccount: async () => 'sealed',
          openKey: async () => new Uint8Array(32),
        },
        request: async () => ({
          status: 200,
          body: {
            tasks: [{
              taskId: 'task-1',
              ownerAccountId: 'account',
              access: 'owner',
              version: 1,
              encryptionMode: 'plain',
              encryptedDataKey: null,
              content: { t: 'plain', v: todo },
            }],
          },
        }),
      },
    });
    expect(result).toMatchObject({
      status: 'ok',
      undoneOrder: ['task-1'],
      completedOrder: [],
      labelCatalog: [{ name: 'bug', colorToken: 'danger' }],
    });
    expect(readManySpy).toHaveBeenCalledTimes(1);
    expect(readManySpy).toHaveBeenCalledWith([TODO_LABEL_CATALOG_KEY_V1, 'todo.index']);
    expect(readSpy).toHaveBeenCalledTimes(0);
  });

  it.each(['KV', 'resource'] as const)('reports only a direct hold cleared by the committed %s write', async writer => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const hold = { at: 2, by: { kind: 'session' as const, sessionId: 'worker' }, reason: 'Finish the review' };
    const task = { ...createTodoItemV1({ id: 'phase', title: 'Review phase' }, 1), hold };
    const row = { key: 'todo.phase', value: task, version: 1 };
    rows.set(row.key, row);
    let resource: TaskResourceV1 = { ownerAccountId: scope.accountId, taskId: task.id, version: 1, access: 'owner',
      encryptionMode: 'plain', content: { t: 'plain', v: task }, encryptedDataKey: null };
    let conflict = true;
    const executor = createActionExecutorWithEmptyAutomationPort({
      sessionList: async () => ({ sessions: [] }),
      sessionSendMessage: async input => ({ status: 'accepted', localId: input.localId }),
      internalTaskAction: async ({ actionId, input, claimant }) => executeInternalTaskAction({
        actionId, input, scope, claimant, createId: () => 'unused', requireCurrent() {},
        port: { ...port, mutate: mutations => {
          if (writer === 'resource') throw new Error('Expected the resource writer');
          return conflict ? Promise.resolve({ success: false, errors: [row] }) : port.mutate(mutations);
        } },
        resources: writer === 'KV' ? undefined : {
          accountId: scope.accountId, requireCurrent() {},
          request: async ({ method, body }) => {
            if (method === 'GET') return { status: 200, body: resource };
            if (method !== 'PUT') throw new Error('Expected a resource write');
            const write = TaskResourceMutateRequestV1Schema.parse(body);
            if (conflict || write.expectedVersion !== resource.version) {
              return { status: 409, body: { error: 'task_version_conflict' } };
            }
            resource = { ...resource, version: resource.version + 1, content: write.content };
            return { status: 200, body: resource };
          },
          crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
            openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        },
      }),
    });
    const allow = (expectedVersion: number) => executor.execute('tasks.internal.edit', {
      taskId: task.id, expectedVersion, fields: { hold: null },
    }, { serverId: scope.serverId, serverIdentityId: 'home-identity', runtimeAccountId: scope.accountId,
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    const stored = () => writer === 'KV' ? rows.get(row.key)?.value : resource.content;

    expect(await allow(1)).toEqual({ ok: false, errorCode: 'task_version_conflict', error: 'task_version_conflict' });
    expect(stored()).toEqual(writer === 'KV' ? task : { t: 'plain', v: task });

    conflict = false;
    const cleared = await allow(1);
    expect(cleared).toMatchObject({ ok: true, result: { status: 'applied', clearedHold: hold, todo: { version: 2 } } });
    expect(cleared).not.toHaveProperty('result.todo.hold');
    expect(stored()).not.toHaveProperty(writer === 'KV' ? 'hold' : 'v.hold');

    const alreadyClear = await allow(2);
    expect(alreadyClear).toMatchObject({ ok: true, result: { status: 'applied', todo: { version: 3 } } });
    expect(alreadyClear).not.toHaveProperty('result.clearedHold');
  });

  it.each(['own', 'inherited', 'no'] as const)('checks a different Session replacement with %s hold', async holdKind => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const prior = { sessionId: 'ended-session', runId: 'ended-run' };
    const replacement = { sessionId: 'new-session' };
    const hold = { at: 2, by: { kind: 'person' as const, accountId: scope.accountId } };
    const job = { ...createTodoItemV1({ id: 'job', title: 'Job' }, 1), group: true,
      ...(holdKind === 'inherited' ? { hold } : {}) };
    const task = { ...createTodoItemV1({ id: 'task', title: 'Task', parentId: job.id }, 1),
      state: 'started' as const, attemptBinding: prior, claimedAt: 1, ...(holdKind === 'own' ? { hold } : {}) };
    rows.set('todo.job', { key: 'todo.job', version: 1, value: job });
    rows.set('todo.task', { key: 'todo.task', version: 1, value: task });
    const take = (attemptBinding?: typeof replacement, claimant?: typeof replacement) =>
      executeInternalTaskAction({ actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, claimant,
        input: { taskId: task.id, expectedVersion: 1, state: 'started', claim: {
          kind: 'take', replaceAttempt: prior, ...(attemptBinding === undefined ? {} : { attemptBinding }),
        } }, createId: () => 'unused' });

    if (holdKind === 'no') {
      expect(await take(replacement)).toMatchObject({ status: 'applied', todo: { attemptBinding: replacement } });
      return;
    }
    const refused = { status: 'refused', reason: 'task_not_ready' };
    expect(await take(replacement)).toEqual(refused);
    expect(await take(undefined, replacement)).toEqual(refused);
    expect(await take(replacement, prior)).toEqual(refused);
    expect(await take(prior, replacement)).toEqual(refused);
    // A press that gives the Task away learns that new work is paused, so it can say so.
    expect(await executeInternalTaskAction({ actionId: 'tasks.internal.transition', scope, port, requireCurrent() {}, createId: () => 'unused',
      input: { taskId: task.id, expectedVersion: 1, state: 'started',
        claim: { kind: 'take', replaceAttempt: prior, attemptBinding: replacement, takeKey: 'press' } },
    })).toEqual({ status: 'refused', reason: 'on_hold' });
    expect(rows.get('todo.task')).toMatchObject({ version: 1, value: { attemptBinding: prior } });
  });

  it('pauses new claims through a job, keeps admitted work, and clears only the edited hold', async () => {
    const { port, rows, writes } = planGraphFixture();
    for (const [id, parentId] of [['job', undefined], ['phase', 'job'], ['task', 'phase'], ['working', 'phase']] as const) {
      const group = id === 'job' || id === 'phase';
      const value = { ...createTodoItemV1({ id, title: id, parentId }, 1), ...(group ? { group: true } : {}) };
      rows.set(`todo.${id}`, { key: `todo.${id}`, version: 1, value });
    }
    const scope = { serverId: 'home', accountId: 'account' };
    const prior = { sessionId: 'worker', runId: 'first' };
    const replacement = { sessionId: 'worker', runId: 'replacement' };
    const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown, claimant?: typeof prior,
      spending?: Pick<Parameters<typeof executeInternalTaskAction>[0], 'spending' | 'acceptanceAuthor'>) =>
      executeInternalTaskAction({ actionId, input, scope, port, requireCurrent() {}, createId: () => 'unused', claimant, ...spending });
    const pause = (taskId: string, hold: { reason?: string } | null, claimant?: typeof prior) =>
      run('tasks.internal.edit', { taskId, fields: { hold } }, claimant);
    const take = (taskId: string, expectedVersion: number, claimant = prior, replaceAttempt?: typeof prior) =>
      run('tasks.internal.transition', { taskId, expectedVersion, state: 'started', claim: {
        kind: 'take', ...(replaceAttempt === undefined ? {} : { replaceAttempt }),
      } }, claimant);
    const read = (taskId: string) => run('tasks.internal.read', { taskId });

    expect(await take('working', 1)).toMatchObject({ status: 'applied' });
    expect(await run('tasks.internal.create', { fields: { title: 'Forged hold', hold: {} } }))
      .toEqual({ status: 'refused', reason: 'invalid_input' });
    writes.length = 0;
    const paused = await pause('job', { reason: 'Waiting for review' });
    const jobHold = { at: expect.any(Number), by: { kind: 'person', accountId: scope.accountId }, reason: 'Waiting for review' };
    expect(paused).toMatchObject({ status: 'applied', todo: { hold: jobHold } });
    expect(writes).toEqual([[expect.objectContaining({ key: 'todo.job' })]]);
    expect(await pause('job', { reason: 'Overwrite' }, prior)).toMatchObject({ status: 'applied', todo: { hold: jobHold } });

    expect(await run('tasks.internal.edit', { taskId: 'job', fields: { title: 'Renamed by an older caller' } }))
      .toMatchObject({ status: 'applied', todo: { title: 'Renamed by an older caller', hold: jobHold } });
    const jobReadiness = { ready: false, reason: 'on_hold', taskId: 'job', hold: jobHold };
    expect(await run('tasks.internal.list', {})).toMatchObject({ todos: expect.arrayContaining([
      expect.objectContaining({ id: 'task', readiness: jobReadiness }),
    ]) });
    expect(await run('tasks.internal.list', { ready: true })).toMatchObject({ notReadyTasks: expect.arrayContaining([
      expect.objectContaining({ taskId: 'task', reason: 'on_hold' }),
    ]) });
    expect(await read('task')).toMatchObject({ status: 'applied', todo: { readiness: jobReadiness } });
    expect(await read('phase')).toMatchObject({ todo: { readiness: jobReadiness } });
    const inheritedOnly = await pause('phase', null);
    expect(inheritedOnly).toMatchObject({ status: 'applied' });
    expect(inheritedOnly).not.toHaveProperty('clearedHold');
    expect(await take('task', 1)).toEqual({ status: 'refused', reason: 'task_not_ready' });

    expect(await pause('task', {}, prior)).toMatchObject({ status: 'applied', todo: {
      hold: { by: { kind: 'session', sessionId: prior.sessionId } },
    } });
    expect(await read('task')).toMatchObject({ todo: { readiness: { reason: 'on_hold', taskId: 'task' } } });
    expect(await pause('task', null)).toMatchObject({ status: 'applied' });
    expect(await read('task')).toMatchObject({ todo: { readiness: jobReadiness } });

    // As an Agent's Take really arrives, with the spending check beside it.
    expect(await run('tasks.internal.transition', { taskId: 'working', expectedVersion: 2, state: 'started',
      claim: { kind: 'take', replaceAttempt: prior } }, replacement, { acceptanceAuthor: { kind: 'session', ...replacement },
      spending: { check: async () => { throw new Error('Unexpected spending check'); }, notice: async () => {} } }))
      .toMatchObject({ status: 'applied', todo: { attemptBinding: replacement } });
    expect(await run('tasks.internal.transition', { taskId: 'working', expectedVersion: 3, state: 'completed',
      claim: { kind: 'result', report: 'Finished during pause' } }, replacement))
      .toMatchObject({ status: 'applied', todo: { report: 'Finished during pause' } });
    expect(await read('working')).toMatchObject({ todo: { readiness: { ready: false, reason: 'task_terminal' } } });
    expect(await pause('job', null)).toMatchObject({ status: 'applied', clearedHold: jobHold });
    expect(await read('phase')).toMatchObject({ todo: { readiness: { ready: false, reason: 'task_group' } } });
    expect(await read('task')).toMatchObject({ todo: { readiness: { ready: true } } });
    expect(await take('task', 3)).toMatchObject({ status: 'applied' });

    for (const parentId of ['job', 'task']) {
      expect(await run('tasks.internal.edit', { taskId: 'job', fields: { parentId } }))
        .toEqual({ status: 'refused', reason: 'task_parent_cycle' });
    }
  });

  it.each(['hidden', 'unopenable', 'read_failed', 'readable'] as const)('handles a %s parent consistently in list, read, edit and Take', async visibility => {
    const scope = { serverId: 'home', accountId: 'guest' };
    const ownerAccountId = 'owner';
    const heldParent = { ...createTodoItemV1({ id: 'parent', title: 'Private parent' }, 1),
      hold: { at: 2, by: { kind: 'person', accountId: ownerAccountId }, reason: 'Private reason' } };
    const child = { ...createTodoItemV1({ id: 'child', title: 'Shared child', parentId: heldParent.id }, 1),
      ...(visibility === 'readable' ? { createdBy: ownerAccountId,
        planOrigin: { sessionId: 'old-lead', source: { kind: 'message', id: 'saved-offer' }, digest: 'saved-digest' },
      } : {}) };
    let childRow = { ownerAccountId, taskId: child.id, version: 1, access: 'edit', encryptionMode: 'plain',
      content: { t: 'plain', v: child }, encryptedDataKey: null };
    const parentRow = { ...childRow, taskId: heldParent.id, content: { t: 'plain',
      v: visibility === 'readable' ? heldParent : { ...heldParent, title: null } } };
    const { port } = planGraphFixture();
    type Admission = Parameters<typeof executeInternalTaskAction>[0]['admittedTaskStart'];
    const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown, admittedTaskStart?: Admission) =>
      executeInternalTaskAction({ actionId, input, scope, port, admittedTaskStart, requireCurrent() {}, createId: () => 'unused',
        claimant: { sessionId: 'guest-session' }, resources: {
          accountId: scope.accountId, requireCurrent() {},
          request: async ({ method, path, body }) => {
            if (method === 'PUT' && body && typeof body === 'object' && 'content' in body) {
              const write = TaskResourceMutateRequestV1Schema.parse(body);
              if (write.expectedVersion !== childRow.version) return { status: 409, body: { error: 'task_version_conflict' } };
              if (write.content.t !== 'plain') throw new Error('Expected plaintext Task content');
              childRow = { ...childRow, version: childRow.version + 1, content: { t: 'plain', v: TodoItemV1Schema.parse(write.content.v) } };
              return { status: 200, body: childRow };
            }
            const query = path.split('?selection=')[1];
            if (query === undefined) return { status: 200, body: childRow };
            const { tasks } = TaskResourceSelectionV1Schema.parse(JSON.parse(decodeURIComponent(query)));
            if (tasks.some(task => task.taskId === child.id)) return { status: 200, body: { tasks: [childRow], selectionApplied: true } };
            if (visibility === 'read_failed') throw new Error('Parent request failed');
            return { status: 200, body: { tasks: visibility === 'hidden' ? [] : [parentRow], selectionApplied: true } };
          },
          crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
            openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        } });
    const address = { ownerAccountId, taskId: child.id };
    const listed = await run('tasks.internal.list', { selection: { kind: 'ids', tasks: [address] } });
    const readiness = visibility === 'hidden' ? { ready: true }
      : visibility === 'readable' ? { ready: false, reason: 'on_hold', taskId: heldParent.id, hold: heldParent.hold }
      : { ready: false, reason: 'blocker_unreadable' };
    expect(listed).toMatchObject({ status: 'ok', todos: [{ id: child.id, readiness }] });
    const read = await run('tasks.internal.read', address);
    expect(read).toMatchObject({ status: 'applied', todo: { readiness } });
    const edit = await run('tasks.internal.edit', { ...address, expectedVersion: 1, fields: { title: 'Renamed child' } });
    expect(edit).toMatchObject({ status: 'applied', todo: { title: 'Renamed child', version: 2 } });
    if (visibility === 'readable') expect(edit).toHaveProperty('todo.parentId', heldParent.id);
    else expect(edit).not.toHaveProperty('todo.parentId');
    expect(childRow.content.v.parentId).toBe(heldParent.id);
    if (visibility === 'readable') {
      expect(listed).not.toHaveProperty('todos.0.savedLeadSessionId');
      expect(read).not.toHaveProperty('todo.savedLeadSessionId');
      expect(edit).not.toHaveProperty('todo.savedLeadSessionId');
      const current = childRow;
      expect(await run('tasks.internal.edit', { ...address, expectedVersion: 2, expectedLeadSessionId: 'old-lead',
        fields: { assignee: { kind: 'session', sessionId: 'new-lead' } },
      })).toEqual({ status: 'refused', reason: 'task_not_found' });
      expect(childRow).toEqual(current);
    }
    const admission = { task: address, scope, version: 2 };
    const editedReceipt = { ...admission, parentVisible: true };
    const taken = await run('tasks.internal.transition', { ...address, expectedVersion: 2, state: 'started', claim: { kind: 'take' } },
      visibility === 'hidden' ? editedReceipt : undefined);
    if (visibility === 'hidden') {
      expect(JSON.stringify(listed)).not.toContain('parent');
      expect(JSON.stringify(read)).not.toContain('parent');
      expect(taken).toMatchObject({ status: 'applied', todo: { state: 'started' } });
      expect(taken).not.toHaveProperty('todo.parentId');
      expect(InternalTaskStartAdmissionV1Schema.safeParse(editedReceipt).success).toBe(false);
      expect(InternalTaskStartAdmissionV1Schema.parse(admission)).toEqual(admission);
    } else {
      expect(taken).toEqual({ status: 'refused', reason: 'task_not_ready' });
    }
  });

  it('admits only the predecessor addressed by the saved Task under the requester', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const ownerAccountId = 'task-owner';
    const predecessor = { ownerAccountId, taskId: 'implementation' };
    const successor = { ownerAccountId, taskId: 'verification' };
    const work = createTodoItemV1({ id: predecessor.taskId, title: 'Implement' }, 1);
    const child = { ...createTodoItemV1({ id: successor.taskId, title: 'Verify', blockedBy: [predecessor.taskId] }, 1),
      planWorker: { baseFromTaskId: predecessor.taskId } };
    const taskRow = (address: typeof predecessor, todo: unknown) => ({ ...address, version: 1, access: 'edit',
      encryptionMode: 'plain', content: { t: 'plain', v: todo }, encryptedDataKey: null });
    let predecessorState: 'unreadable' | 'unstarted' | 'returned' | 'no-branch' | 'canceled' = 'unreadable';
    const run = (base?: { kind: 'default' }) => executeInternalTaskAction({
      actionId: 'tasks.internal.read', input: { ...successor, start: { base } }, scope, port: planGraphFixture().port,
      requireCurrent() {}, createId: () => 'unused', resources: {
        accountId: scope.accountId, requireCurrent() {},
        request: async ({ method, path }) => {
          expect(method).toBe('GET');
          const query = path.split('?selection=')[1];
          if (query === undefined) return { status: 200, body: taskRow(successor, child) };
          const { tasks } = TaskResourceSelectionV1Schema.parse(JSON.parse(decodeURIComponent(query)));
          expect(tasks).toEqual([predecessor]);
          return { status: 200, body: { tasks: [
            taskRow({ ...predecessor, ownerAccountId: scope.accountId }, { ...work, state: 'ready_for_review', branch: 'wrong-account' }),
            ...(predecessorState === 'unreadable' ? [] : [taskRow(predecessor, { ...work,
              state: predecessorState === 'canceled' || predecessorState === 'unstarted' ? predecessorState : 'ready_for_review',
              done: predecessorState === 'canceled', ...(predecessorState === 'no-branch' ? {} : { branch: 'returned-work' }),
            })]),
          ], selectionApplied: true } };
        },
        crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
          openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
      },
    });
    expect(await run({ kind: 'default' })).toEqual({ status: 'refused', reason: 'blocker_unreadable' });
    expect(await run()).not.toHaveProperty('baseUnavailable');
    predecessorState = 'unstarted';
    expect(await run()).toEqual({ status: 'refused', reason: 'blocker_not_terminal', blockerTitles: ['Implement'] });
    expect(await run({ kind: 'default' })).toEqual({ status: 'refused', reason: 'blocker_not_terminal', blockerTitles: ['Implement'] });
    predecessorState = 'no-branch';
    expect(await run()).toMatchObject({ status: 'refused', reason: 'task_base_unavailable',
      baseUnavailable: { predecessor, title: 'Implement', choices: ['branch', 'default'] },
    });
    expect(await run({ kind: 'default' })).toMatchObject({ status: 'applied', start: { task: successor,
      base: { source: 'project', predecessor },
    } });
    predecessorState = 'returned';
    expect(await run()).toMatchObject({ status: 'applied', start: {
      task: successor, scope, version: 1, base: { source: 'predecessor', ref: 'returned-work', predecessor },
    } });
    predecessorState = 'canceled';
    expect(await run()).toMatchObject({ status: 'refused', reason: 'task_base_unavailable',
      baseUnavailable: { predecessor, title: 'Implement', choices: ['branch', 'default'] },
    });
    expect(await run({ kind: 'default' })).toMatchObject({ status: 'applied', start: { task: successor,
      base: { source: 'project', predecessor },
    } });
  });

  it.each([false, true])('lists a Task after a branchless return without admitting a new worker (completed: %s)', async done => {
    const { port, rows } = planGraphFixture();
    const earlier = createTodoItemV1({ id: 'earlier', title: 'Prepare' }, 1);
    const successor = { ...createTodoItemV1({ id: 'next', title: 'Verify', blockedBy: ['earlier'], labels: ['queue'] }, 1),
      planWorker: { baseFromTaskId: 'earlier' } };
    rows.set('todo.next', { key: 'todo.next', value: successor, version: 1 });
    const setEarlier = (done: boolean) => rows.set('todo.earlier', { key: 'todo.earlier', version: 1,
      value: { ...earlier, done, state: done ? 'completed' : 'ready_for_review' } });
    const list = (ready?: true) => executeInternalTaskAction({ actionId: 'tasks.internal.list',
      input: { label: 'queue', ready, includeStartAdmissions: true, includeAutomationReadiness: true },
      scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused',
    });
    setEarlier(done);
    const listed = InternalTaskListOutputSchema.parse(await list());
    expect(listed).toMatchObject({ status: 'ok', todos: [{ id: 'next', readiness: { ready: true } }],
      manualStartOnlyTasks: [{ ownerAccountId: 'account', taskId: 'next' }],
    });
    expect(listed).not.toHaveProperty('todos.0.start');
    expect(await list(true)).toMatchObject({ status: 'ok', todos: [] });
  });

  it('answers the same blocked fact for one Task as for the list', async () => {
    const rows = [
      { key: 'todo.task', value: createTodoItemV1({ id: 'task', title: 'Waits', blockedBy: ['blocker'] }, 1), version: 1 },
      { key: 'todo.blocker', value: createTodoItemV1({ id: 'blocker', title: 'Open' }, 1), version: 1 },
    ];
    const base = { scope: { serverId: 'home', accountId: 'account' }, requireCurrent() {}, createId: () => 'unused', port: {
      read: async (key: string) => rows.find(row => row.key === key) ?? { value: null, version: 0 },
      list: async () => rows,
      mutate: async () => { throw new Error('A read must not write'); },
    } };
    const listed = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.list', input: {} });
    const readiness = { ready: false, reason: 'blocker_not_terminal', blockerTitles: ['Open'] };
    expect(listed).toMatchObject({ todos: expect.arrayContaining([expect.objectContaining({ id: 'task', readiness })]) });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId: 'task' } }))
      .toMatchObject({ status: 'applied', todo: { id: 'task', readiness } });
  });

  it.each([2, 20])('opens one blocked Task without reading %i unrelated Tasks', async unrelatedCount => {
    const rows = new Map([
      ['todo.task', { value: createTodoItemV1({ id: 'task', title: 'Waits', blockedBy: ['blocker'] }, 1), version: 1 }],
      ['todo.blocker', { value: createTodoItemV1({ id: 'blocker', title: 'Open' }, 1), version: 1 }],
    ]);
    const unrelated = Array.from({ length: unrelatedCount }, (_, index) => {
      const id = `unrelated-${index}`;
      return { key: `todo.${id}`, value: index === 0 ? 'unreadable' : createTodoItemV1({ id, title: id }, 1), version: 1 };
    });
    let unrelatedRowsRead = 0;
    const readMany = vi.fn(async (keys: readonly string[]) =>
      new Map(Array.from(rows).filter(([key]) => keys.includes(key))));
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows.get(key) ?? { value: null, version: 0 },
      readMany,
      list: async () => {
        unrelatedRowsRead += unrelated.length;
        return [...Array.from(rows, ([key, row]) => ({ key, ...row })), ...unrelated];
      },
      mutate: async () => { throw new Error('A read must not write'); },
    };

    await expect(executeInternalTaskAction({ actionId: 'tasks.internal.read', input: { taskId: 'task' },
      scope: { serverId: 'home', accountId: 'account' }, requireCurrent() {}, createId: () => 'unused', port,
    })).resolves.toMatchObject({ status: 'applied', todo: { readiness: { ready: false, reason: 'blocker_not_terminal' } } });
    expect(unrelatedRowsRead).toBe(0);
    expect(readMany.mock.calls).toEqual([[['todo.blocker']]]);
  });

  it('excludes unreadable blockers and keeps result-back bound to the exact attempt', async () => {
    const futureTask = { futurePresentation: { caption: 'Newer version' } };
    const futureIndex = { futureOrder: { revision: 3 } };
    let index = { undoneOrder: ['task'], completedOrder: [], ...futureIndex };
    let indexVersion = 0;
    let todo = { ...createTodoItemV1({ id: 'task', title: 'Dependency', blockedBy: ['hidden'] }, 1),
      ...futureTask, report: 'Prior check passed', branch: 'worker/prior-task', runLink: { sessionId: 'earlier-session', runId: 'earlier-run' } };
    let version = 1;
    const rows = () => [
      { key: 'todo.task', value: todo, version },
      { key: 'todo.index', value: index, version: indexVersion },
    ];
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows().find(row => row.key === key) ?? { value: null, version: 0 },
      list: async () => rows(),
      mutate: async mutations => {
        const write = mutations.find(mutation => mutation.key === 'todo.task')!;
        if (write.version !== version) return { success: false, errors: rows() };
        todo = write.value as typeof todo;
        version += 1;
        const indexWrite = mutations.find(mutation => mutation.key === 'todo.index');
        if (indexWrite) {
          index = indexWrite.value as typeof index;
          indexVersion += 1;
        }
        return { success: true, results: mutations.map(mutation => ({ key: mutation.key, version: mutation.version + 1 })) };
      },
    };
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused' };
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.list', input: { ready: true } }))
      .toMatchObject({ status: 'ok', todos: [], notReadyTasks: [{ taskId: 'task', reason: 'blocker_unreadable' }] });

    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit',
      input: { taskId: 'task', expectedVersion: 1, fields: { blockedBy: null } },
    })).toMatchObject({ status: 'applied' });
    const prior = { sessionId: 'worker', runId: 'old-run' };
    const take = { taskId: 'task', expectedVersion: 2, state: 'started', claim: { kind: 'take' } };
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: take,
    })).toEqual({ status: 'refused', reason: 'task_claim_lost' });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: take, claimant: prior,
    })).toMatchObject({ status: 'applied', todo: { attemptBinding: prior, runLink: { sessionId: 'earlier-session', runId: 'earlier-run' } } });
    expect.soft((await port.read('todo.task')).value).toMatchObject(futureTask);
    expect((await port.read('todo.task')).value).not.toHaveProperty('blockedBy');
    expect.soft((await port.read('todo.index')).value).toMatchObject(futureIndex);
    const release = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: { taskId: 'task', expectedVersion: 3, state: 'unstarted', claim: { kind: 'release' } },
    });
    expect(release).toMatchObject({ status: 'applied', todo: {
      state: 'unstarted', report: 'Prior check passed', branch: 'worker/prior-task', runLink: { sessionId: 'earlier-session', runId: 'earlier-run' },
    } });
    if (release.status !== 'applied' || !('todo' in release)) throw new Error('Release was not applied');
    expect(release.todo.attemptBinding).toBeUndefined();
    const releasedRow = await port.read('todo.task');
    expect(releasedRow.value).toMatchObject(futureTask);
    expect(releasedRow.value).not.toHaveProperty('attemptBinding');
    expect(releasedRow.value).not.toHaveProperty('claimedAt');
    expect(releasedRow.value).toHaveProperty('linkedSessions', {});
    expect((await port.read('todo.index')).value).toMatchObject(futureIndex);
    const binding = { sessionId: 'worker', runId: 'new-run' };
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: { taskId: 'task', expectedVersion: 4, state: 'started', claim: { kind: 'take', attemptBinding: binding } },
    })).toMatchObject({ status: 'applied', todo: { attemptBinding: binding, runLink: { sessionId: 'earlier-session', runId: 'earlier-run' } } });
    const outcome = { taskId: 'task', expectedVersion: 5, state: 'ready_for_review', claim: { kind: 'result', branch: 'worker/task' } };
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition', input: outcome,
      claimant: prior,
    })).toEqual({ status: 'refused', reason: 'task_claim_lost' });
    const applied = await executeInternalTaskAction({
      ...base, actionId: 'tasks.internal.transition', input: outcome, claimant: binding,
    });
    expect(applied).toMatchObject({ status: 'applied', todo: { state: 'ready_for_review', branch: 'worker/task', runLink: binding } });
    if (applied.status !== 'applied' || !('todo' in applied)) throw new Error('Result was not applied');
    expect(applied.todo.attemptBinding).toBeUndefined();
    // The earlier attempt's report never stands beside this attempt's branch.
    expect(applied.todo.report).toBeUndefined();

    const transition = (expectedVersion: number, state: string, claim?: unknown, claimant?: { sessionId: string; runId?: string }) =>
      executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
        input: { taskId: 'task', expectedVersion, state, ...(claim ? { claim } : {}) }, ...(claimant ? { claimant } : {}) });
    const session = { sessionId: 'second-worker' };
    expect(await transition(6, 'unstarted')).toMatchObject({ status: 'applied' });
    expect(await transition(7, 'started', { kind: 'take' }, session)).toMatchObject({ status: 'applied' });
    const reported = await transition(8, 'ready_for_review', { kind: 'result', report: 'Rechecked by hand' }, session);
    expect(reported).toMatchObject({ status: 'applied', todo: { report: 'Rechecked by hand' } });
    if (reported.status !== 'applied' || !('todo' in reported)) throw new Error('Second result was not applied');
    expect(reported.todo.branch).toBeUndefined();
    expect(reported.todo.runLink).toBeUndefined();
    expect(await transition(8, 'ready_for_review', { kind: 'result', report: 'Rechecked by hand' }, session))
      .toEqual(reported);
    expect(await transition(8, 'ready_for_review', { kind: 'result' }, session))
      .toEqual({ status: 'refused', reason: 'task_version_conflict' });

    const returnedRow = await port.read('todo.task');
    expect(returnedRow.value).toMatchObject(futureTask);
    expect(returnedRow.value).not.toHaveProperty('attemptBinding');
    expect(returnedRow.value).not.toHaveProperty('claimedAt');

    const replacement = { sessionId: 'replacement-worker', runId: 'replacement-run' };
    await expect(transition(9, 'started', { kind: 'take', replaceAttempt: session, attemptBinding: replacement }))
      .resolves.toMatchObject({ status: 'applied' });
    const handedOverRow = await port.read('todo.task');
    expect(handedOverRow.value).toMatchObject(futureTask);
    expect(handedOverRow.value).toHaveProperty('attemptBinding', replacement);

    const nextSession = { sessionId: 'next-worker' };
    await expect(transition(10, 'started', { kind: 'take', replaceAttempt: replacement, attemptBinding: nextSession }))
      .resolves.toMatchObject({ status: 'applied' });
    const replacedRow = await port.read('todo.task');
    expect(replacedRow.value).toMatchObject(futureTask);
    expect(replacedRow.value).toHaveProperty('attemptBinding', nextSession);
  });

  it('refuses a late return and hands over a Task created with a settled result at revision zero', async () => {
    const { port, rows } = planGraphFixture();
    const attempt = { sessionId: 'previous-worker', runId: 'finished-run' };
    const replacement = { sessionId: 'next-worker' };
    const taskId = 'returned';
    const stored = { ...createTodoItemV1({ id: taskId, title: 'Finished', state: 'ready_for_review' }, 1),
      assignee: { kind: 'session', sessionId: attempt.sessionId }, settledClaim: { attempt },
      report: 'Already fixed', branch: 'worker/fix', runLink: attempt };
    rows.set(`todo.${taskId}`, { key: `todo.${taskId}`, version: 0, value: stored });
    const base = { port, scope: { serverId: 'home', accountId: 'account' }, requireCurrent() {}, createId: () => 'unused' };
    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId } }))
      .resolves.toMatchObject({ status: 'applied', todo: { lastReturned: { by: attempt, version: 0 } } });
    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition', claimant: attempt,
      input: { taskId, expectedVersion: 0, state: 'ready_for_review', claim: { kind: 'result', report: stored.report, branch: stored.branch } },
    })).resolves.toEqual({ status: 'refused', reason: 'task_claim_lost' });
    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition', claimant: replacement,
      input: { taskId, expectedVersion: 0, state: 'started', claim: { kind: 'take', replaceAttempt: attempt } },
    })).resolves.toMatchObject({ status: 'applied', todo: {
      state: 'started', attemptBinding: replacement, lastReturned: { by: attempt, version: 0 },
      report: stored.report, branch: stored.branch, runLink: attempt,
    } });
    expect(rows.get(`todo.${taskId}`)?.value).toMatchObject({
      settledClaim: { attempt }, linkedSessions: { [attempt.sessionId]: { title: '', linkedAt: expect.any(Number) } },
    });
  });

  it.each([
    { title: 'person', actor: { kind: 'person', accountId: 'lead' } as const,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const },
    { title: 'Session', actor: { kind: 'session', sessionId: 'reviewer' } as const,
      context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'reviewer' } } as const },
  ])('accepts a return saved at edition zero for a $title and keeps the attribution on replay', async ({ context, actor }) => {
    const { port, rows } = planGraphFixture();
    const taskId = 'returned-on-save';
    const attempt = { sessionId: 'helper', runId: 'finished-run' };
    rows.set(`todo.${taskId}`, { key: `todo.${taskId}`, version: 0, value: {
      ...createTodoItemV1({ id: taskId, title: 'Finished', state: 'ready_for_review' }, 1),
      settledClaim: { attempt }, report: 'Saved finished work',
    } });
    const base = { port, scope: { serverId: 'home', accountId: 'lead' }, requireCurrent() {}, createId: () => 'unused' };
    const executor = createActionExecutor({
      internalTaskAction: async args => executeInternalTaskAction({ ...base, ...args }),
    } as ActionExecutorDeps);
    const runtime = { ...context, runtimeAccountId: 'lead',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'tasks.internal.transition': ['agent'] } }),
    };
    const read = () => executor.execute('tasks.internal.read', { taskId }, runtime);
    const accept = () => executor.execute('tasks.internal.transition', {
      taskId, expectedVersion: 0, claim: { kind: 'accept', returnVersion: 0 },
    }, runtime);
    const lastReturned = { by: attempt, version: 0, addedAtSave: true };
    expect(await read()).toMatchObject({ ok: true, result: { status: 'applied', todo: { version: 0, lastReturned } } });
    const accepted = await accept();
    expect(accepted).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      version: 1, lastReturned, state: 'completed', completedBy: actor, returnAcceptances: [
        { returnVersion: 0, attempt, acceptedBy: actor },
      ],
    } } });
    const settledRow = await port.read(`todo.${taskId}`);
    expect(await accept()).toEqual(accepted);
    expect(await port.read(`todo.${taskId}`)).toEqual(settledRow);
  });

  it('accepts a return added when saving a Task at edition zero and leaves replay unchanged', async () => {
    const { port, rows } = planGraphFixture();
    const taskId = 'returned-on-save';
    const attempt = { sessionId: 'helper', runId: 'finished-run' };
    rows.set(`todo.${taskId}`, { key: `todo.${taskId}`, version: 0, value: {
      ...createTodoItemV1({ id: taskId, title: 'Finished', state: 'ready_for_review' }, 1),
      settledClaim: { attempt }, report: 'Saved finished work',
    } });
    const base = { port, scope: { serverId: 'home', accountId: 'lead' }, requireCurrent() {}, createId: () => 'unused' };
    const executor = createActionExecutor({
      internalTaskAction: async ({ actionId, input, acceptanceAuthor }) => executeInternalTaskAction({
        ...base, actionId, input, acceptanceAuthor,
      }),
    } as ActionExecutorDeps);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const read = () => executor.execute('tasks.internal.read', { taskId }, context);
    const accept = () => executor.execute('tasks.internal.transition', {
      taskId, expectedVersion: 0, claim: { kind: 'accept', returnVersion: 0 },
    }, context);
    const lastReturned = { by: attempt, version: 0, addedAtSave: true };
    expect(await read()).toMatchObject({ ok: true, result: { status: 'applied', todo: { version: 0, lastReturned } } });
    const accepted = await accept();
    expect(accepted).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      version: 1, lastReturned, state: 'completed', returnAcceptances: [
        { returnVersion: 0, attempt, acceptedBy: { kind: 'person', accountId: 'lead' } },
      ],
    } } });
    const settledRow = await port.read(`todo.${taskId}`);
    expect(await accept()).toEqual(accepted);
    expect(await port.read(`todo.${taskId}`)).toEqual(settledRow);
  });

  it('reads a 0.2 Task with a bare Session link and no handoff fields', async () => {
    const row = { id: 'legacy', title: 'Existing task', done: true, createdAt: 1, updatedAt: 2, completedAt: 2,
      linkedSessions: { 'old-session': { title: 'Previous Session', linkedAt: 1 } } };
    const scope = { serverId: 'home', accountId: 'account' };
    const port: AccountJsonKvCollectionPort = {
      async read(key) { return key === `todo.${row.id}` ? { value: row, version: 3 } : { value: null, version: 0 }; },
      async list() { return []; },
      async mutate() { throw new Error('Task read must not write'); },
    };
    expect(await executeInternalTaskAction({ actionId: 'tasks.internal.read', input: { taskId: row.id },
      scope, port, requireCurrent() {}, createId: () => 'unused',
    })).toMatchObject({ status: 'applied', todo: { ...row, state: 'completed', version: 3 } });
  });

  it('lets a person accept a versioned return without a PR, once, and retains that fact on replacement', async () => {
    const task = linkedTaskFixture();
    const scope = { ...task.scope, accountId: 'peer' };
    const executor = createActionExecutor({
      internalTaskAction: async ({ actionId, input, claimant }) => executeInternalTaskAction({
        actionId, input, claimant, scope, port: task.port, requireCurrent() {}, createId: () => 'unused',
      }),
    } as ActionExecutorDeps);
    const person = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const accept = (expectedVersion: number) => executor.execute('tasks.internal.transition', {
      taskId: 'task', expectedVersion, claim: { kind: 'accept', returnVersion: 2 },
    }, person);
    expect(await task.transition(1, 'ready_for_review', { kind: 'result', report: 'First result' }))
      .toMatchObject({ status: 'applied', todo: { version: 2, state: 'ready_for_review' } });
    const applied = await accept(2);
    expect(applied).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      version: 3, state: 'completed', returnAcceptances: [{ returnVersion: 2, attempt: task.attempt,
        acceptedBy: { kind: 'person', accountId: 'peer' } }],
    } } });
    expect(await accept(2)).toEqual(applied);
    expect(await task.transition(3, 'ready_for_review', undefined)).toMatchObject({ todo: { version: 4 } });
    // Set back by hand, the same return is accepted again. Its record stays the one it had.
    expect(await accept(4)).toMatchObject({ ok: true, result: { todo: { version: 5, state: 'completed',
      returnAcceptances: [{ returnVersion: 2, acceptedBy: { kind: 'person', accountId: 'peer' } }] } } });
    expect(await task.transition(5, 'unstarted', undefined)).toMatchObject({ todo: { version: 6 } });
    expect(await task.transition(6, 'started', { kind: 'take' })).toMatchObject({ todo: { version: 7 } });
    expect(await task.transition(7, 'ready_for_review', { kind: 'result', report: 'Second result' }))
      .toMatchObject({ todo: { version: 8, state: 'ready_for_review',
        returnAcceptances: [{ returnVersion: 2, acceptedBy: { kind: 'person', accountId: 'peer' } }],
      } });
    expect(await accept(8)).toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
    expect(task.current().version).toBe(8);
  });

  it('leaves a waiting or returned Task out and takes it back as it was, still to be accepted', async () => {
    const task = linkedTaskFixture();
    for (const state of ['backlog', 'unstarted'] as const) {
      const { version } = await task.transition(task.current().version, state, undefined).then(() => task.current());
      expect(await task.transition(version, 'canceled', undefined)).toMatchObject({ status: 'applied', todo: { state: 'canceled', version: version + 1 } });
      expect(await task.transition(version, state, undefined)).toEqual({ status: 'refused', reason: 'task_version_conflict' });
      expect(await task.transition(version + 1, state, undefined)).toMatchObject({ status: 'applied', todo: { state, done: false } });
    }
    await task.transition(task.current().version, 'started', { kind: 'take' });
    await task.transition(task.current().version, 'ready_for_review', { kind: 'result', report: 'Done' });
    const returned = task.current().version;
    await task.transition(returned, 'canceled', undefined);
    expect(await task.transition(returned + 1, 'ready_for_review', undefined)).toMatchObject({ todo: { state: 'ready_for_review', lastReturned: { version: returned } } });
    expect(await task.transition(returned + 2, 'completed', { kind: 'accept', returnVersion: returned }))
      .toMatchObject({ status: 'applied', todo: { state: 'completed', returnAcceptances: [{ returnVersion: returned }] } });
  });

  it('gives up whoever had a Task that is left out, so that it comes back free and their late return changes nothing', async () => {
    const task = linkedTaskFixture();
    await task.transition(task.current().version, 'unstarted', { kind: 'release' });
    expect(await task.transition(task.current().version, 'started', { kind: 'take' })).toMatchObject({ status: 'applied', todo: { assignee: { sessionId: task.attempt.sessionId } } });
    await task.transition(task.current().version, 'canceled', undefined);
    const back = await task.transition(task.current().version, 'unstarted', undefined);
    expect(back).toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
    expect((back as { todo: object }).todo).not.toHaveProperty('attemptBinding');
    expect((back as { todo: object }).todo).not.toHaveProperty('assignee');
    expect(await task.transition(task.current().version, 'completed', { kind: 'result', report: 'Late' })).toEqual({ status: 'refused', reason: 'task_claim_lost' });
    expect(await task.transition(task.current().version, 'started', { kind: 'take' }, { ...task.attempt, sessionId: 'another' })).toMatchObject({ status: 'applied', todo: { state: 'started', assignee: { sessionId: 'another' } } });
  });

  it('hands out ready Tasks in the order the person gave them', async () => {
    const scope = { serverId: 'home', accountId: 'account' };
    const rows = new Map<string, { value: unknown; version: number }>([
      ...['first', 'second', 'third'].map((id): [string, { value: unknown; version: number }] => [`todo.${id}`, { version: 0, value: { id, title: id, done: false, createdAt: 1, updatedAt: 1 } }]),
      ['todo.index', { version: 0, value: { undoneOrder: ['first', 'second', 'third'], completedOrder: [] } }],
    ]);
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows.get(key) ?? { value: null, version: -1 },
      list: async prefix => [...rows].flatMap(([key, row]) => key.startsWith(prefix) ? [{ key, ...row }] : []),
      mutate: async writes => {
        for (const { key, value, version } of writes) rows.set(key, { value, version: version + 1 });
        return { success: true as const, results: writes.map(({ key, version }) => ({ key, version: version + 1 })) };
      },
    };
    const requireCurrent = () => {};
    expect(await executeInternalTaskReorder({ scope, port, requireCurrent, input: { scope, sourceId: 'third', position: { anchorId: null, placement: 'before' } } })).toEqual({ status: 'applied' });
    const list = await executeInternalTaskAction({ actionId: 'tasks.internal.list', input: { ready: true }, scope, port, requireCurrent, createId: () => 'unused' });
    expect((list as { todos: readonly { id: string }[] }).todos.map(({ id }) => id)).toEqual(['third', 'first', 'second']);
  });

  it('retains the accepted return and its version when reading the Task status', async () => {
    const task = linkedTaskFixture();
    await expect(task.transition(1, 'ready_for_review', { kind: 'result', report: 'What changed' }))
      .resolves.toMatchObject({ status: 'applied', todo: { lastReturned: { by: task.attempt, version: 2 } } });
    const base = { scope: task.scope, port: task.port, requireCurrent() {}, createId: () => 'unused' };
    const accepted = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: { taskId: 'task', expectedVersion: 2, claim: { kind: 'accept', returnVersion: 2 } },
    });
    expect(accepted).toMatchObject({ status: 'applied', todo: { state: 'completed', returnAcceptances: [
      { returnVersion: 2, attempt: task.attempt, acceptedBy: { kind: 'person', accountId: task.scope.accountId } },
    ] } });
    if (accepted.status !== 'applied' || !('todo' in accepted)) throw new Error('Expected accepted Task');
    const before = await task.port.read('todo.task');
    const read = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId: 'task' } });
    if (read.status !== 'applied' || !('todo' in read)) throw new Error('Expected Task status');
    expect(selectTodoStatusSessionsV1(readTodoClaimedSessionIdV1(read.todo),
      () => [task.attempt.sessionId], hasTodoEarlierWorkV1(read.todo))).toEqual([]);
    expect(read.todo).toMatchObject({
      state: 'completed', lastReturned: { by: task.attempt, version: 2 }, returnAcceptances: accepted.todo.returnAcceptances,
    });
    expect(await task.port.read('todo.task')).toEqual(before);
  });

  it('records ordinary completion of a moved return without claiming a merge', async () => {
    const task = linkedTaskFixture();
    await task.transition(1, 'ready_for_review', { kind: 'result', finish: { prRef: task.prRef, requireAccept: true } });
    await task.transition(2, 'unstarted', undefined);
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.transition',
      input: { taskId: 'task', expectedVersion: 3, state: 'completed' }, scope: task.scope, port: task.port,
      requireCurrent() {}, createId: () => 'unused',
    });
    expect(result).toMatchObject({ status: 'applied', todo: { version: 4, state: 'completed', handoff: { returnVersion: 2 },
      returnAcceptances: [{ returnVersion: 2, acceptedBy: { kind: 'person', accountId: 'account' } }],
    } });
    expect(task.current().todo.handoff?.mergeCommitSha).toBeUndefined();
  });

  it('keeps the returned PR head after a push and replays it through the Action executor', async () => {
    const task = linkedTaskFixture();
    const firstHead = '1'.repeat(40);
    const secondHead = '2'.repeat(40);
    const firstResults = [{ artifactId: 'original', bodyVersion: 3 }];
    let prReads = 0;
    const executor = createActionExecutor({
      internalTaskAction: async ({ actionId, input, claimant, acceptanceAuthor, linkedEvidence }) => executeInternalTaskAction({
        actionId, input, claimant, acceptanceAuthor, linkedEvidence, scope: task.scope, port: task.port, requireCurrent() {}, createId: () => 'task',
      }),
      scmActionExecute: async () => {
        prReads++;
        return { success: true, pullRequest: {
          provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, title: 'The fix', baseBranch: 'main', ...task.pr,
        } };
      },
    } as ActionExecutorDeps);
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'session', sessionId: task.attempt.sessionId },
      defaultSessionId: task.attempt.sessionId, runtimeRunId: task.attempt.runId } as const;
    const report = (headSha: string, results = firstResults) => executor.execute('tasks.internal.transition', { taskId: 'task', expectedVersion: 1,
      state: 'ready_for_review', claim: { kind: 'result', report: 'Result', results,
        finish: { prRef: { ...task.prRef, headSha } } } }, context);
    task.pr.headSha = secondHead;
    expect(await executor.execute('tasks.internal.transition', { taskId: 'task', expectedVersion: 1,
      claim: { kind: 'accept', returnVersion: 1, acceptedBy: { kind: 'person', accountId: 'reviewer' } },
    }, context)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(task.current().version).toBe(1);
    expect(await report(firstHead)).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      version: 2, state: 'ready_for_review', results: firstResults, handoff: { prRef: { headSha: firstHead } },
    } } });
    task.pr = { ...task.pr, state: 'merged', headSha: firstHead, mergeCommitSha: task.sha };
    const merge = await executor.execute('tasks.internal.transition', { taskId: 'task', expectedVersion: 2,
      state: 'completed', claim: { kind: 'merge' } },
    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: task.scope.accountId });
    expect(merge).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'completed', version: 3 } } });
    expect(merge).not.toHaveProperty('result.todo.completedBy');
    expect(task.current().todo).not.toHaveProperty('completedBy');
    await task.edit(3, 'Edited title');
    task.pr.headSha = secondHead;
    expect(await report(firstHead, [{ artifactId: 'another', bodyVersion: 7 }])).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      title: 'Fix the regression', version: 2, state: 'ready_for_review', results: firstResults,
      handoff: { prRef: { headSha: firstHead } },
    } } });
    expect(prReads).toBe(2);
    expect(task.current()).toMatchObject({ version: 4, todo: { title: 'Edited title', state: 'completed', results: firstResults } });
  });

  it.each([
    { scenario: 'same head', settled: true },
    { scenario: 'forge descendant', containsReturnedHead: true, settled: true },
    { scenario: 'rewritten history', containsReturnedHead: false, reason: 'task_pr_head_rewritten' },
    { scenario: 'unsupported forge with complete local history', localForward: true, settled: true },
    { scenario: 'unavailable local history', reason: 'task_pr_comparison_unavailable' },
    { scenario: 'offline Session', interruption: { ok: false, errorCode: 'machine_offline', error: 'offline' }, reason: 'machine_offline' },
    { scenario: 'native refusal', interruption: { ok: true, result: { success: false, errorCode: 'BACKEND_UNAVAILABLE',
      actionErrorCode: 'agent_isolation_unavailable', effectAttempted: false } }, reason: 'agent_isolation_unavailable' },
    { scenario: 'approval waiting', interruption: { ok: true, result: { kind: 'approval_request_created',
      artifactId: 'ask', actionId: 'scm.log.list' } }, reason: 'task_evidence_approval_required' },
    { scenario: 'a return without a commit', headless: true, reason: 'task_pr_returned_head_missing' },
    { scenario: 'missing merged head', missingMergedHead: true, reason: 'task_pr_comparison_unavailable' },
    { scenario: 'a confirmed merge without its commit', missingMergeCommit: true, reason: 'task_pr_comparison_unavailable' },
  ] satisfies Array<{
    scenario: string; containsReturnedHead?: boolean; settled?: boolean; localForward?: boolean;
    interruption?: ActionExecuteResult; headless?: boolean; missingMergedHead?: boolean; missingMergeCommit?: boolean; reason?: string;
  }>)('settles a linked Task with $scenario', async ({ scenario, containsReturnedHead, settled, localForward, interruption, headless, missingMergedHead, missingMergeCommit, reason }) => {
    const task = linkedTaskFixture();
    const returnedHeadSha = '1'.repeat(40);
    const laterHead = '2'.repeat(40);
    task.pr.headSha = headless ? undefined : returnedHeadSha;
    const calls: ActionId[] = [];
    const linkedEvidence = createTodoLinkedEvidenceReaderV1(async (actionId, params, sessionId) => {
      expect(sessionId).toBe(task.attempt.sessionId);
      calls.push(actionId);
      if (actionId === 'scm.pullRequest.get') {
        return { ok: true, result: { success: true, pullRequest: {
          provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com' },
          title: 'The fix', baseBranch: 'main', ...task.pr,
          ...((params as { returnedHeadSha?: string }).returnedHeadSha === returnedHeadSha && containsReturnedHead !== undefined
            ? { containsReturnedHead } : {}),
        } } };
      }
      expect(actionId).toBe('scm.log.list');
      return interruption ?? { ok: true, result: localForward
        ? { success: true, revisionRange: { kind: 'revisionRange', baseOid: returnedHeadSha,
          headOid: laterHead, historyComplete: true, graphRelation: 'forward' } }
        : { success: false, errorCode: 'COMMAND_FAILED' } };
    });
    const transition = (expectedVersion: number, claim: unknown) => executeInternalTaskAction({
      actionId: 'tasks.internal.transition', input: { taskId: 'task', expectedVersion, claim,
        ...(expectedVersion === 1 ? { state: 'ready_for_review' } : {}) },
      scope: task.scope, port: task.port, requireCurrent() {}, createId: () => 'task', claimant: task.attempt, linkedEvidence,
    });
    const prRef = { url: task.prRef.url, ...(headless ? {} : { headSha: returnedHeadSha }) };
    expect(await transition(1, { kind: 'result', finish: { prRef } })).toMatchObject({
      status: 'applied', todo: { version: 2, state: 'ready_for_review' },
    });
    task.pr = { ...task.pr, state: 'merged', mergeCommitSha: missingMergeCommit ? undefined : task.sha,
      headSha: missingMergedHead ? undefined : scenario === 'same head' ? returnedHeadSha : laterHead };
    const before = task.current();
    const result = await transition(2, { kind: 'merge' });
    if (settled) {
      expect(result).toMatchObject({ status: 'applied', todo: { version: 3, state: 'completed',
        handoff: { mergeCommitSha: task.sha } } });
      expect(await transition(2, { kind: 'merge' })).toEqual(result);
    } else {
      expect(result).toMatchObject({ reason });
      expect(task.current()).toEqual(before);
    }
    const local = containsReturnedHead === undefined && scenario !== 'same head' && !headless && !missingMergedHead && !missingMergeCommit;
    expect(calls).toEqual(['scm.pullRequest.get', 'scm.pullRequest.get', ...(local ? ['scm.log.list'] : [])]);
  });

  it('refuses caller-asserted acceptance even for the current reviewable return', async () => {
    const task = linkedTaskFixture();
    await expect(task.transition(1, 'ready_for_review', { kind: 'result', finish: { prRef: task.prRef, requireAccept: true } }))
      .resolves.toMatchObject({ status: 'applied', todo: { version: 2, state: 'ready_for_review' } });
    const executor = createActionExecutor({
      internalTaskAction: async ({ actionId, input }) => executeInternalTaskAction({
        actionId, input, scope: task.scope, port: task.port, requireCurrent() {}, createId: () => 'task',
      }),
    } as ActionExecutorDeps);
    const before = task.current();
    await expect(executor.execute('tasks.internal.transition', { taskId: 'task', expectedVersion: 2,
      claim: { kind: 'accept', returnVersion: 2, reviewId: 'review', roundId: 'round',
        acceptedBy: { kind: 'person', accountId: 'reviewer' } },
    }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({
      ok: false, errorCode: 'invalid_parameters',
    });
    expect(task.current()).toEqual(before);
  });

  it.each(['merge-first', 'accept-first'] as const)('joins required deployment and acceptance once with %s', async order => {
    const task = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'project-source' };
    const acceptedBy = { kind: 'session', sessionId: task.attempt.sessionId };
    const accept = { kind: 'accept', returnVersion: 2 };
    const merge = { kind: 'merge' };
    task.pr.headSha = '1'.repeat(40);
    const result = await task.transition(1, 'ready_for_review', { kind: 'result', finish: {
      prRef: task.prRef, requireAccept: true, requireCleanDeployment: true, deployTo,
    } });
    expect(result).toMatchObject({ todo: { version: 2, state: 'ready_for_review' } });
    task.pr = { ...task.pr, state: 'merged', mergeCommitSha: task.sha };
    const deploy = (expectedVersion: number, deploymentId: string, clean: boolean) => {
      task.deployment = { ...deployTo, deploymentId, state: clean ? 'succeeded' : 'failed', sha: task.sha };
      return task.transition(expectedVersion, undefined, { kind: 'deployment', deploymentId, comparison: clean ? 'clean' : 'regression' });
    };
    const first = order === 'merge-first' ? merge : accept;
    expect(await task.transition(2, undefined, first)).toMatchObject({ todo: { version: 3, state: 'ready_for_review' } });
    if (order === 'merge-first') {
      expect(await deploy(3, 'failed', false)).toMatchObject({ todo: { version: 4, state: 'ready_for_review', handoff: { mergeCommitSha: task.sha } } });
      expect(await deploy(4, 'clean', true)).toMatchObject({ todo: { version: 5, state: 'ready_for_review', handoff: { deploymentId: 'clean' } } });
      expect(await task.transition(5, undefined, accept)).toMatchObject({ todo: { version: 6, state: 'completed', handoff: {
        mergeCommitSha: task.sha, deploymentId: 'clean',
      }, returnAcceptances: [{ returnVersion: 2, acceptedBy }] } });
      expect(await task.transition(5, undefined, accept)).toMatchObject({ todo: { version: 6, state: 'completed' } });
    } else {
      expect(await task.transition(3, undefined, merge)).toMatchObject({ todo: { version: 4, state: 'ready_for_review', returnAcceptances: [{ returnVersion: 2, acceptedBy }] } });
      expect(await deploy(4, 'failed', false)).toMatchObject({ todo: { version: 5, state: 'ready_for_review', handoff: {
        mergeCommitSha: task.sha,
      }, returnAcceptances: [{ returnVersion: 2, acceptedBy }] } });
      expect(await deploy(5, 'clean', true)).toMatchObject({ todo: { version: 6, state: 'completed', handoff: {
        mergeCommitSha: task.sha, deploymentId: 'clean',
      }, returnAcceptances: [{ returnVersion: 2, acceptedBy }] } });
      task.deployment = null;
      expect(await task.transition(5, undefined, { kind: 'deployment', deploymentId: 'clean', comparison: 'clean' }))
        .toMatchObject({ todo: { version: 6, state: 'completed' } });
    }
    expect(task.current()).toMatchObject({ version: 6, todo: { state: 'completed' } });
  });

  it.each(['merge-first', 'accept-first'] as const)('leaves incidental regressions independent of %s', async order => {
    const task = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'project-source' };
    const acceptedBy = { kind: 'session', sessionId: task.attempt.sessionId };
    const accept = { kind: 'accept', returnVersion: 2 };
    const merge = { kind: 'merge' };
    await task.transition(1, 'ready_for_review', { kind: 'result', finish: { prRef: task.prRef, requireAccept: true, deployTo } });
    task.pr = { ...task.pr, state: 'merged', mergeCommitSha: task.sha };
    const first = order === 'merge-first' ? merge : accept;
    const last = order === 'merge-first' ? accept : merge;
    expect(await task.transition(2, undefined, first)).toMatchObject({ todo: { version: 3, state: 'ready_for_review' } });
    task.deployment = { ...deployTo, deploymentId: 'failed', state: 'failed', sha: task.sha };
    expect(await task.transition(3, undefined, { kind: 'deployment', deploymentId: 'failed' })).toMatchObject({
      todo: { version: 4, state: order === 'merge-first' ? 'ready_for_review' : 'completed', handoff: { deploymentOutcome: 'regression' } },
    });
    expect(await task.transition(4, undefined, last)).toMatchObject({
      todo: { version: order === 'merge-first' ? 5 : 4, state: 'completed' },
    });
  });

  it('does not apply an acceptance for an older return to the replacement return', async () => {
    const task = linkedTaskFixture();
    const finish = { prRef: task.prRef, requireAccept: true };
    const oldAcceptance = { kind: 'accept', returnVersion: 2 };
    expect(await task.transition(1, 'ready_for_review', { kind: 'result', finish })).toMatchObject({ todo: { version: 2 } });
    expect(await task.transition(2, undefined, oldAcceptance)).toMatchObject({ todo: { version: 3 } });
    expect(await task.transition(3, 'unstarted', undefined)).toMatchObject({ todo: { version: 4 } });
    expect(await task.transition(4, 'started', { kind: 'take' })).toMatchObject({ todo: { version: 5 } });
    expect(await task.transition(5, 'ready_for_review', { kind: 'result', finish })).toMatchObject({ todo: { version: 6 } });
    expect(await task.transition(6, undefined, oldAcceptance)).toEqual({ status: 'refused', reason: 'task_version_conflict' });
    expect(task.current().todo).toMatchObject({ returnAcceptances: [
      { returnVersion: 2, attempt: task.attempt, acceptedBy: { kind: 'session', sessionId: task.attempt.sessionId } },
    ] });
    task.pr = { ...task.pr, state: 'merged', mergeCommitSha: task.sha };
    expect(await task.transition(6, undefined, { kind: 'merge' })).toMatchObject({ todo: { version: 7, state: 'ready_for_review' } });
  });

  it('assigns the Responsible person through create and makes Take the only worker assignment', async () => {
    const { port, current } = linkedTaskFixture();
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'task' };
    const worker = { kind: 'session', sessionId: 'not-the-claimant' };
    const original = current();
    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.create',
      input: { fields: { title: 'Queue item', assignee: worker } },
    })).resolves.toEqual({ status: 'refused', reason: 'invalid_input' });
    await expect(executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit',
      input: { taskId: 'task', expectedVersion: 1, fields: { assignee: worker } },
    })).resolves.toEqual({ status: 'refused', reason: 'invalid_input' });
    expect(current()).toEqual(original);
    const person = createTodoItemV1({ id: 'owned', title: 'Queue item', assignee: { kind: 'person', accountId: 'mara' } }, 1);
    expect(person.owner).toBe('mara');
    expect(person.assignee).toBeUndefined();
  });

  it('records a picked Bot without taking the Task or replacing a worker', async () => {
    const { port, current, transition, attempt } = linkedTaskFixture();
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused' };
    const assignee = { kind: 'bot', botId: 'picked-bot' };
    const edit = (expectedVersion: number) => executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit',
      input: { taskId: 'task', expectedVersion, fields: { assignee } },
    });
    const working = current();
    await expect(edit(1)).resolves.toMatchObject({ status: 'refused' });
    expect(current()).toEqual(working);
    await expect(transition(1, 'unstarted', { kind: 'release', attemptBinding: attempt }))
      .resolves.toMatchObject({ status: 'applied', todo: { version: 2 } });
    await expect(edit(2)).resolves.toMatchObject({ status: 'applied', todo: { version: 3, state: 'unstarted', assignee } });
    const saved = current().todo;
    expect(saved).toMatchObject({ assignee, state: 'unstarted' });
    expect(saved).not.toHaveProperty('attemptBinding');
    expect(saved).not.toHaveProperty('owner');
    const botAttempt = { sessionId: assignee.botId };
    await expect(transition(3, 'started', { kind: 'take', attemptBinding: botAttempt }, botAttempt))
      .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: botAttempt, assignee: { kind: 'session', sessionId: assignee.botId } } });
  });

  it('keeps an exact review-pending replacement blocked when a predecessor is unreadable', async () => {
    const work = linkedTaskFixture(['hidden-predecessor']);
    const next = { sessionId: 'next-worker' };
    await expect(work.transition(1, 'ready_for_review', { kind: 'result', report: 'Review me' }))
      .resolves.toMatchObject({ status: 'applied' });
    const before = work.current();
    await expect(work.transition(2, 'started', { kind: 'take', replaceAttempt: work.attempt, attemptBinding: next }, next))
      .resolves.toEqual({ status: 'refused', reason: 'task_not_ready' });
    expect(work.current()).toEqual(before);
  });

  it('hands over reviewed work, keeps the exact previous result through reopen and rejects the replaced worker', async () => {
    const work = linkedTaskFixture();
    const next = { sessionId: 'worker-two', runId: 'run-two' };
    const final = { sessionId: 'worker-three', runId: 'run-three' };
    const finish = { kind: 'leave_in_review', prRef: work.prRef };
    const outcome = await work.transition(1, 'ready_for_review', { kind: 'result', report: 'First report', finish });
    const earlier = { report: 'First report', branch: 'worker/fix',
      runLink: work.attempt, handoff: { prRef: work.prRef }, lastReturned: { by: work.attempt, version: 2 } };
    expect(outcome).toMatchObject({ status: 'applied', todo: earlier });

    const handover = (version: number, replaces: typeof next, attemptBinding: typeof next) =>
      work.transition(version, 'started', { kind: 'take', replaceAttempt: replaces, attemptBinding }, attemptBinding);
    await expect(handover(2, next, final)).resolves.toEqual({ status: 'refused', reason: 'task_claim_lost' });
    await expect(handover(2, work.attempt, next)).resolves.toMatchObject({
      status: 'applied', todo: { ...earlier, attemptBinding: next, state: 'started' },
    });
    await expect(handover(3, work.attempt, final)).resolves.toEqual({ status: 'refused', reason: 'task_claim_lost' });
    await expect(handover(3, next, final)).resolves.toMatchObject({
      status: 'applied', todo: { ...earlier, attemptBinding: final, state: 'started' },
    });
    const beforeLateReturn = work.current();
    await expect(work.transition(3, 'ready_for_review', { kind: 'result', report: 'Too late' }, next)).resolves
      .toEqual({ status: 'refused', reason: 'task_claim_lost' });
    expect(work.current()).toEqual(beforeLateReturn);

    const returned = await work.transition(4, 'completed', { kind: 'result', report: 'Last report' }, final);
    expect(returned).toMatchObject({ status: 'applied', todo: {
      report: 'Last report', runLink: final, lastReturned: { by: final, version: 5 },
    } });
    const reopened = await work.transition(5, 'unstarted', undefined, final);
    expect(reopened).toMatchObject({ status: 'applied', todo: {
      state: 'unstarted', report: 'Last report', runLink: final, lastReturned: { by: final, version: 5 },
    } });
    if (reopened.status !== 'applied' || !('todo' in reopened)) throw new Error('Reopen did not apply');
    expect(reopened.todo).not.toHaveProperty('handoff');
    expect(reopened.todo).not.toHaveProperty('branch');

    // The stored Task retains both former workers while this response exposes only the history flag.
    expect(reopened.todo.hadEarlierWorker).toBe(true);
    expect(reopened.todo.linkedSessions).toEqual({});
    expect(work.current().todo.linkedSessions).toEqual({
      [work.attempt.sessionId]: { title: '', linkedAt: expect.any(Number) },
      [next.sessionId]: { title: '', linkedAt: expect.any(Number) },
    });
    await changeWorkerLink(work, { ...work.scope, sessionId: work.attempt.sessionId }, false);
    await expect(executeInternalTaskAction({ ...work, actionId: 'tasks.internal.read', input: { taskId: 'task' },
      requireCurrent() {}, createId: () => 'unused',
    })).resolves.toMatchObject({ status: 'applied', todo: {
      hadEarlierWorker: true, report: 'Last report',
      linkedSessions: expect.not.objectContaining({ [next.sessionId]: expect.anything() }),
    } });
    expect(Object.keys(work.current().todo.linkedSessions ?? {})).toEqual([next.sessionId]);
  });

  it('takes no status from the worker that handed over a Task after nobody works on it', async () => {
    const work = linkedTaskFixture();
    const next = { sessionId: 'worker-two', runId: 'run-two' };
    await work.transition(1, 'started', { kind: 'take', replaceAttempt: work.attempt, attemptBinding: next }, next);
    await expect(work.transition(2, 'unstarted', { kind: 'release', attemptBinding: next }, next))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
    const read = async () => {
      const result = await executeInternalTaskAction({ ...work, actionId: 'tasks.internal.read', input: { taskId: 'task' },
        requireCurrent() {}, createId: () => 'unused' });
      if (result.status !== 'applied' || !('todo' in result)) throw new Error('Expected the Task');
      return result.todo;
    };
    const released = await read();
    expect(released.hadEarlierWorker).toBe(true);
    expect(released.linkedSessions).toEqual({});
    expect(Object.keys(work.current().todo.linkedSessions ?? {})).toEqual([work.attempt.sessionId]);
    expect(selectTodoStatusSessionsV1(readTodoClaimedSessionIdV1(released), () => Object.keys(released.linkedSessions ?? {}),
      hasTodoEarlierWorkV1(released))).toEqual([]);
  });

  it('takes no status from the former worker of a Task that was released, or canceled and opened again', async () => {
    for (const leave of ['release', 'cancel'] as const) {
      const work = linkedTaskFixture();
      // The App links a worker's Session itself, so the link outlives the claim.
      await changeWorkerLink(work, { ...work.scope, sessionId: work.attempt.sessionId }, true);
      if (leave === 'cancel') {
        await expect(work.transition(2, 'canceled')).resolves.toMatchObject({ status: 'applied', todo: { state: 'canceled' } });
        await work.transition(3, 'unstarted');
      } else {
        await work.transition(2, 'unstarted', { kind: 'release', attemptBinding: work.attempt });
      }
      const { todo } = work.current();
      expect(todo.state).toBe('unstarted');
      // The way to the chat stays; whoever works on it next has to take it.
      expect(Object.keys(todo.linkedSessions ?? {})).toHaveLength(1);
      expect(readTodoClaimedSessionIdV1(todo)).toBeUndefined();
      expect(selectTodoStatusSessionsV1(undefined, () => [work.attempt.sessionId], hasTodoEarlierWorkV1(todo))).toEqual([]);
    }
  });

  it('takes the status from a linked Session while nobody has had the Task', () => {
    const todo = { ...createTodoItemV1({ id: 'task', title: 'Fix the regression' }, 1), linkedSessions: { chat: { title: 'Chat', linkedAt: 1 } } };
    expect(selectTodoStatusSessionsV1(undefined, () => ['chat'], hasTodoEarlierWorkV1(todo))).toEqual(['chat']);
  });

  it('keeps an existing qualified link and does not add a link for a new Run in the same Session', async () => {
    const work = linkedTaskFixture();
    const session = { ...work.scope, sessionId: work.attempt.sessionId };
    const sameSession = { ...work.attempt, runId: 'new-run' };
    await expect(work.transition(1, 'started', { kind: 'take', replaceAttempt: work.attempt }, sameSession))
      .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: sameSession } });
    expect(work.current().todo.linkedSessions).toEqual({});

    await changeWorkerLink(work, session, true);
    const original = work.current().todo.linkedSessions;
    expect(original).toMatchObject({ [buildTodoSessionLinkKeyV1(session)]: { title: 'Linked Session', session } });
    const replacement = { sessionId: 'another-worker', runId: 'replacement-run' };
    await expect(work.transition(3, 'started', { kind: 'take', replaceAttempt: sameSession }, replacement))
      .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: replacement } });
    expect(work.current().todo.linkedSessions).toEqual(original);
  });

  it('keeps the previous worker when a link with the same Session ID points to another Home', async () => {
    const work = linkedTaskFixture();
    const session = { ...work.scope, serverId: 'other-home', sessionId: work.attempt.sessionId };
    await changeWorkerLink(work, session, true);
    const original = work.current().todo.linkedSessions;
    const replacement = { sessionId: 'another-worker', runId: 'replacement-run' };
    await expect(work.transition(2, 'started', { kind: 'take', replaceAttempt: work.attempt }, replacement))
      .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: replacement } });
    expect(work.current().todo.linkedSessions).toEqual({
      ...original, [work.attempt.sessionId]: { title: '', linkedAt: expect.any(Number) },
    });
  });

  it.each(['merge', 'deployment'] as const)('completes a URL-only Task return by %s using the head read at settlement', async kind => {
    const work = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'source' };
    await expect(work.transition(1, 'ready_for_review', {
      kind: 'result', finish: { prRef: { url: work.prRef.url },
        ...(kind === 'deployment' ? { deployTo, requireCleanDeployment: true } : {}) },
    })).resolves.toMatchObject({ status: 'applied', todo: { handoff: { prRef: work.prRef } } });

    work.pr = { ...work.pr, state: 'merged', mergeCommitSha: work.sha };
    work.deployment = { ...deployTo, deploymentId: 'deploy-1', state: 'succeeded', sha: work.sha };
    await expect(work.transition(2, undefined, kind === 'merge' ? { kind } : { kind, deploymentId: 'deploy-1' }))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'completed', handoff: {
        prRef: work.prRef, mergeCommitSha: work.sha,
        ...(kind === 'deployment' ? { deploymentOutcome: 'clean' } : {}),
      } } });
  });

  it.each([
    { scenario: 'equal heads', relation: 'equal', state: 'completed' },
    { scenario: 'forward history', relation: 'forward', state: 'completed' },
    { scenario: 'rewritten history', relation: 'diverged', state: 'ready_for_review' },
    { scenario: 'unknown history', relation: undefined, state: 'ready_for_review' },
    { scenario: 'a URL-only return', relation: 'equal', urlOnly: true, state: 'completed' },
    { scenario: 'forward history with acceptance required', relation: 'forward', requireAccept: true, state: 'ready_for_review' },
  ] satisfies Array<{
    scenario: string;
    relation: 'equal' | 'forward' | 'diverged' | undefined;
    state: 'completed' | 'ready_for_review';
    urlOnly?: boolean;
    requireAccept?: boolean;
  }>)('returns an already merged PR with $scenario', async ({ relation, state, urlOnly, requireAccept }) => {
      const work = linkedTaskFixture();
      const liveHead = relation === 'equal' ? work.prRef.headSha : '2'.repeat(40);
      work.pr = { ...work.pr, state: 'merged', headSha: liveHead, mergeCommitSha: work.sha };
      work.compareCommit = async () => relation;
      await expect(work.transition(1, 'ready_for_review', {
        kind: 'result', report: 'Already merged', finish: {
          prRef: urlOnly ? { url: work.prRef.url } : work.prRef,
          ...(requireAccept ? { requireAccept } : {}),
        },
      })).resolves.toMatchObject({ status: 'applied', todo: { state, handoff: { prRef: work.prRef },
        ...(state === 'completed' ? { lifecycle: { completed: { occurredAt: expect.any(Number) } } } : {}),
      } });
      expect(work.current().todo.handoff?.mergeCommitSha).toBe(relation === 'equal' || relation === 'forward' ? work.sha : undefined);
      expect(work.current().todo.attemptBinding).toBeUndefined();
  });

  it.each([{ comparisonAvailable: true }, { comparisonAvailable: false }])(
    'returns an already merged PR when the forge comparison is available: $comparisonAvailable', async ({ comparisonAvailable }) => {
      const work = linkedTaskFixture();
      const laterHead = '2'.repeat(40);
      const linkedEvidence = createTodoLinkedEvidenceReaderV1(async (actionId, input) => {
        if (actionId === 'scm.log.list') {
          return { ok: false, errorCode: 'scm_unavailable', error: 'Local history is unavailable' };
        }
        expect(actionId).toBe('scm.pullRequest.get');
        const pinned = (input as { returnedHeadSha?: string }).returnedHeadSha === work.prRef.headSha;
        if (pinned && !comparisonAvailable) return { ok: false, errorCode: 'scm_unavailable', error: 'Forge comparison is unavailable' };
        return { ok: true, result: { success: true, pullRequest: {
          provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com' },
          title: 'The fix', baseBranch: 'main', ...work.pr, state: 'merged', headSha: laterHead,
          mergeCommitSha: work.sha, ...(pinned ? { containsReturnedHead: true } : {}),
        } } };
      });
      const result = await executeInternalTaskAction({ actionId: 'tasks.internal.transition',
        input: { taskId: 'task', expectedVersion: 1, state: 'ready_for_review',
          claim: { kind: 'result', finish: { prRef: work.prRef } } },
        scope: work.scope, port: work.port, claimant: work.attempt, linkedEvidence, requireCurrent() {}, createId: () => 'unused',
      });
      expect(result).toMatchObject({ status: 'applied', todo: {
        state: comparisonAvailable ? 'completed' : 'ready_for_review', handoff: { prRef: work.prRef },
      } });
      expect(work.current().todo.handoff?.mergeCommitSha).toBe(comparisonAvailable ? work.sha : undefined);
      expect(work.current().todo.attemptBinding).toBeUndefined();
    });

  it('hands off only the claimed Task to an open PR and completes it only after that PR is verified merged', async () => {
    const handoff = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'project-source' };
    const result = { kind: 'result', report: 'Reviewed exact changes', finish: { kind: 'mark_completed_on_merge',
      prRef: handoff.prRef, sentryIssueRef: incidentIssueRef('6'), deployTo } };
    handoff.pr = { ...handoff.pr, url: 'https://github.com/my-org/other/pull/2' };
    await expect(handoff.transition(1, 'ready_for_review', result)).resolves.toEqual({ status: 'refused', reason: 'task_pr_mismatch' });
    expect(handoff.current()).toMatchObject({ version: 1, todo: { state: 'started', attemptBinding: handoff.attempt } });

    handoff.pr = { ...handoff.pr, ...handoff.prRef };
    await expect(handoff.transition(1, 'ready_for_review', { ...result, branch: 'another-branch' }))
      .resolves.toEqual({ status: 'refused', reason: 'task_pr_mismatch' });
    expect(handoff.current().todo.attemptBinding).toEqual(handoff.attempt);
    await expect(handoff.transition(1, 'ready_for_review', result, { ...handoff.attempt, runId: 'stale' })).resolves
      .toEqual({ status: 'refused', reason: 'task_claim_lost' });
    await expect(handoff.transition(1, 'ready_for_review', result)).resolves.toMatchObject({ status: 'applied', todo: {
      version: 2, state: 'ready_for_review', report: 'Reviewed exact changes', handoff: { prRef: handoff.prRef },
    } });
    expect(handoff.current().todo.attemptBinding).toBeUndefined();
    expect(handoff.current().todo.runLink).toEqual(handoff.attempt);

    const merge = { kind: 'merge' };
    await expect(handoff.transition(2, 'completed', merge)).resolves.toEqual({ status: 'refused', reason: 'task_pr_not_merged' });
    handoff.pr = { ...handoff.pr, state: 'merged', mergeCommitSha: handoff.sha };
    await expect(handoff.transition(1, 'completed', merge)).resolves.toEqual({ status: 'refused', reason: 'task_version_conflict' });
    await expect(handoff.transition(2, 'completed', merge)).resolves.toMatchObject({ status: 'applied', todo: {
      version: 3, state: 'completed', handoff: { prRef: handoff.prRef, mergeCommitSha: handoff.sha },
    } });
    handoff.prAvailable = false;
    handoff.deployment = { ...deployTo, deploymentId: 'deploy-5', state: 'failed', sha: handoff.sha };
    await expect(handoff.transition(3, undefined, { kind: 'deployment', deploymentId: 'deploy-5' })).resolves.toMatchObject({
      status: 'applied', todo: { version: 4, state: 'completed', handoff: {
        deploymentId: 'deploy-5', deploymentOutcome: 'regression', mergeCommitSha: handoff.sha,
      } },
    });
  });

  it.each([
    { status: 'succeeded', state: 'completed' },
    { status: 'running_unverified', state: 'completed' },
    { status: 'failed', state: 'unstarted' },
  ] as const)(
    'applies a $status deploy only to the linked incident Task with an exact verified repository revision', async ({ status, state }) => {
      const handoff = linkedTaskFixture();
      const deployTo = { environmentId: 'production', projectSourceId: 'service-source' };
      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
      if (!starter) throw new Error('Missing incident starter');
      const finish = collectWorkflowLeavesV1(starter.definition).find(leaf => leaf.id === 'finish-task');
      if (finish?.kind !== 'action' || finish.input.claim?.kind !== 'text') throw new Error('Missing incident finish claim');
      const binding = finish.input.claim;
      const sentryIssueRef = incidentIssueRef('53');
      const claim = renderWorkflowActionTextV1(binding.document, 'json', index => {
        const reference = binding.input[index];
        if (reference?.kind === 'result' && reference.producer.blockId === 'work') return handoff.prRef;
        if (reference?.kind === 'result' && reference.producer.blockId === 'read-task-origin') {
          return sentryIssueRef;
        }
        if (reference?.kind === 'result' && reference.producer.blockId === 'read-environment') return deployTo.projectSourceId;
        if (reference?.kind === 'input' && reference.name === 'environment') return deployTo.environmentId;
        throw new Error('Unexpected incident finish reference');
      });
      if (!claim.ok) throw new Error('Invalid incident finish claim');
      await expect(handoff.transition(1, 'ready_for_review', claim.value)).resolves.toMatchObject({ status: 'applied', todo: { state: 'ready_for_review', handoff: {
        taskId: 'task', sentryIssueRef, prRef: handoff.prRef,
      } } });
      handoff.pr = { ...handoff.pr, state: 'merged', mergeCommitSha: handoff.sha };
      await expect(handoff.transition(2, 'completed', { kind: 'merge' })).resolves.toEqual({ status: 'refused', reason: 'task_handoff_mismatch' });
      const deploy = { kind: 'deployment', deploymentId: 'deploy-6', ...(state === 'completed' ? { comparison: 'clean' } : {}) };
      const receipt = { ...deployTo, deploymentId: 'deploy-6', state: status, sha: handoff.sha };
      handoff.deployment = { ...receipt, deploymentId: 'other-deploy' };
      const wrongDeployment = await handoff.transition(2, state, deploy);
      handoff.deployment = { ...receipt, projectSourceId: 'other-source' };
      const wrongSource = await handoff.transition(2, state, deploy);
      handoff.deployment = { ...receipt, sha: 'a'.repeat(40) };
      const wrongCommit = await handoff.transition(2, state, deploy);
      const beforeMatchingReceipt = handoff.current();
      handoff.deployment = receipt;
      await expect(handoff.transition(2, state, deploy)).resolves.toMatchObject({ status: 'applied', todo: { version: 3, state,
        handoff: { sentryIssueRef, deploymentId: 'deploy-6' },
      } });
      for (const result of [wrongDeployment, wrongSource, wrongCommit]) {
        expect(result).toEqual({ status: 'refused', reason: 'task_deployment_mismatch' });
      }
      expect(beforeMatchingReceipt).toMatchObject({ version: 2, todo: { state: 'ready_for_review' } });
      await expect(handoff.transition(3, undefined, deploy)).resolves.toMatchObject({ status: 'applied', todo: { version: 3, state } });
    },
  );

  it('settles the earlier merge when the only deployment contains both merges', async () => {
    const handoff = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'service-source' };
    const deploymentSha = 'b'.repeat(40);
    await expect(handoff.transition(1, 'ready_for_review', { kind: 'result', finish: {
      kind: 'leave_in_review', prRef: handoff.prRef, sentryIssueRef: incidentIssueRef('123'), deployTo,
    } })).resolves.toMatchObject({ status: 'applied' });
    handoff.pr = { ...handoff.pr, state: 'merged', mergeCommitSha: handoff.sha };
    handoff.deployment = { ...deployTo, deploymentId: 'deploy-b', state: 'succeeded', sha: deploymentSha };
    handoff.compareCommit = async ({ sessionId, baseOid, headOid }) =>
      sessionId === handoff.attempt.sessionId && baseOid === handoff.sha && headOid === deploymentSha ? 'forward' : undefined;

    await expect(handoff.transition(2, 'completed', { kind: 'deployment', deploymentId: 'deploy-b', comparison: 'clean' }))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'completed', handoff: {
        mergeCommitSha: handoff.sha, deploymentId: 'deploy-b',
      } } });
  });

  it('reopens the linked incident when a successful deployment regresses and preserves the Task CAS', async () => {
    const handoff = linkedTaskFixture();
    const deployTo = { environmentId: 'production', projectSourceId: 'service-source' };
    await expect(handoff.transition(1, 'ready_for_review', { kind: 'result', finish: {
      kind: 'leave_in_review', prRef: handoff.prRef, sentryIssueRef: incidentIssueRef('53'), deployTo,
    } })).resolves.toMatchObject({ status: 'applied', todo: { version: 2 } });
    handoff.pr = { ...handoff.pr, state: 'merged', mergeCommitSha: handoff.sha };
    handoff.deployment = { ...deployTo, deploymentId: 'deploy-6', state: 'succeeded', sha: handoff.sha };
    const claim = { kind: 'deployment', deploymentId: 'deploy-6', comparison: 'regression' };

    await expect(handoff.transition(1, 'unstarted', claim)).resolves.toEqual({
      status: 'refused', reason: 'task_version_conflict',
    });
    await expect(handoff.transition(2, 'unstarted', claim)).resolves.toMatchObject({ status: 'applied', todo: {
      version: 3, state: 'unstarted', handoff: { deploymentId: 'deploy-6', sentryIssueRef: incidentIssueRef('53') },
    } });
  });
});

const incidentIssueRef = (entryId: string) => ({
  source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
  collisionScope: 'sentry-home-and-organization', entryId,
});

function planGraphFixture() {
  const rows = new Map<string, { key: string; value: unknown; version: number }>();
  const writes: unknown[] = [];
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async () => [...rows.values()],
    mutate: async mutations => {
      writes.push(mutations);
      const errors = mutations.flatMap(mutation => {
        const previous = rows.get(mutation.key) ?? { key: mutation.key, value: null, version: -1 };
        return mutation.version === previous.version ? [] : [previous];
      });
      if (errors.length) return { success: false, errors };
      return { success: true, results: mutations.map(mutation => {
        const row = { ...mutation, version: mutation.version + 1 };
        rows.set(row.key, row);
        return { key: row.key, version: row.version };
      }) };
    },
  };
  const adopt = (fields: { tasks: unknown }) => executeInternalTaskAction({
    scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused',
    actionId: 'tasks.internal.create', input: { plan: { source: { kind: 'plan_run', id: 'run' }, sessionId: 'lead', ...fields } },
  });
  return { adopt, rows, writes, port };
}

async function changeWorkerLink(work: ReturnType<typeof linkedTaskFixture>,
  session: { serverId: string; accountId: string; sessionId: string }, linked: boolean): Promise<void> {
  const key = 'todo.task';
  await applyTodoSessionLinkV1({ taskId: 'task', scope: work.scope, session, linked }, {
    read: () => work.port.read(key),
    compareAndSet: async (value, version) => {
      const result = await work.port.mutate([{ key, value, version }]);
      if (result.success) return { success: true, version: result.results[0]!.version };
      return { success: false, ...await work.port.read(key) };
    },
  }, { requireCurrent() {}, title: 'Linked Session' });
}

function linkedTaskFixture(blockedBy?: string[]) {
  const attempt = { sessionId: 'worker', runId: 'work-run' };
  const prRef = { url: 'https://github.com/my-org/my-repo/pull/2', headSha: '1'.repeat(40) };
  let todo = { ...createTodoItemV1({ id: 'task', title: 'Fix the regression', blockedBy }, 1),
    state: 'started' as const, attemptBinding: attempt, runLink: attempt };
  let version = 1;
  const port: AccountJsonKvCollectionPort = {
    read: async key => key === 'todo.task' ? { value: todo, version } : { value: null, version: 0 },
    list: async () => [],
    mutate: async mutations => {
      const write = mutations.find(mutation => mutation.key === 'todo.task')!;
      if (write.version !== version) return { success: false, errors: [{ key: write.key, value: todo, version }] };
      todo = write.value as typeof todo;
      version += 1;
      return { success: true, results: mutations.map(mutation => ({ key: mutation.key, version: mutation.version + 1 })) };
    },
  };
  const evidence = {
    pr: { ...prRef, state: 'open', headBranch: 'worker/fix' } as { url: string; state: 'open' | 'merged'; headBranch: string; headSha?: string; mergeCommitSha?: string },
    prAvailable: true,
    compareCommit: async ({ baseOid, headOid }: { sessionId: string; baseOid: string; headOid: string }):
      Promise<'equal' | 'forward' | 'diverged' | undefined> => baseOid === headOid ? 'equal' : undefined,
    deployment: null as null | {
      deploymentId: string;
      environmentId: string;
      projectSourceId: string;
      state: 'succeeded' | 'running_unverified' | 'failed';
      sha: string;
    },
  };
  const { readDeployment } = createTodoLinkedEvidenceReaderV1(async (actionId, input) => {
    expect(actionId).toBe(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1);
    expect(input).toMatchObject({ serverId: 'home', projection: 'investigation' });
    const receipt = evidence.deployment;
    if (!receipt) throw new Error('Expected configured deployment evidence');
    return { ok: true, result: {
      ok: true,
      deployment: createDeploymentReceiptHeaderV1({
        id: receipt.deploymentId, environmentId: receipt.environmentId, state: receipt.state,
      }),
      investigation: {
        source: { kind: 'repository', projectSourceId: receipt.projectSourceId, sourceRevision: 1, sha: receipt.sha },
        sourceLabel: { kind: 'repository', sha: receipt.sha },
      },
    } };
  });
  const scope = { serverId: 'home', accountId: 'account' };
  return Object.assign(evidence, {
    scope, port,
    edit(expectedVersion: number, title: string) {
      return executeInternalTaskAction({ actionId: 'tasks.internal.edit', input: { taskId: 'task', expectedVersion, fields: { title } },
        scope, port, requireCurrent() {}, createId: () => 'task' });
    },
    attempt, prRef, sha: '9'.repeat(40), current: () => ({ version, todo }),
    transition(expectedVersion: number, state: string | undefined, claim: unknown, claimant = attempt) {
      const linkedEvidence = { readPullRequest: async ({ sessionId }: { sessionId: string }) => evidence.prAvailable && sessionId === attempt.sessionId ? evidence.pr : null,
        readDeployment, compareCommit: evidence.compareCommit };
      const invocation = { scope: { serverId: 'home', accountId: 'account' }, port,
        requireCurrent() {}, createId: () => 'task', claimant, linkedEvidence };
      return executeInternalTaskAction({ ...invocation, actionId: 'tasks.internal.transition', input: { taskId: 'task', expectedVersion, state, claim } });
    },
  });
}
