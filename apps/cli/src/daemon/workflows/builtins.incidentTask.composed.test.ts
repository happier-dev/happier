import { engine, accepted, harness, taskResultActionDefinitions } from './builtins.composed.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { InternalTaskSnapshotSchema, InternalTaskTransitionInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github/manifest';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1, TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1, TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1 } from '../../../../../packages/protocol/src/workflows/workflowEffectActionIdsV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { readReturnedItemArtifactV1, RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createWorkflowFinalActionReportSettlement } from './workflowStepReports';
import { projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each<{
    ready: boolean; linked: boolean; environmentRefused: boolean; restart: boolean;
    posting?: 'default' | 'off' | 'no-links' | 'unavailable' | 'other-provider' | 'refused-settlement' | 'applied' | 'failed' | 'uncertain';
  }>([
    { ready: false, linked: true, environmentRefused: false, restart: false },
    { ready: true, linked: false, environmentRefused: false, restart: false },
    { ready: true, linked: true, environmentRefused: false, restart: false },
    { ready: true, linked: true, environmentRefused: false, restart: true },
    { ready: true, linked: true, environmentRefused: true, restart: false },
    ...(['default', 'off', 'no-links', 'unavailable', 'other-provider', 'refused-settlement', 'applied', 'failed', 'uncertain'] as const)
      .map(posting => ({ ready: true, linked: posting !== 'applied', environmentRefused: false, restart: false, posting })),
  ])('handles an incident Task with ready=$ready, linked issue=$linked, Environment refusal=$environmentRefused, restart=$restart, posts Task result=$posting',
    async ({ ready, linked, environmentRefused, restart, posting }) => {
    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
    if (!starter) throw new Error('Expected the incident starter');
    const transitions: ReturnType<typeof InternalTaskTransitionInputSchema.parse>[] = [];
    const transcriptReads: string[] = [];
    const watches: unknown[] = [];
    const workSessionId = 'incident-work-session';
    const workMarker = 'The work Session found a stale deployment.';
    const otherMarker = 'The other Session was preparing release notes.';
    const interruption = new AbortController();
    const scope = { serverId: 'home', accountId: 'owner' };
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: scope.serverId, projectSourceId: 'source' });
    const taskEntry = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
      collisionScope: 'account:owner', entryId: 'incident' };
    const declaration = TRIAGE_MANIFEST.contributes.actions.find(action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1);
    if (!declaration) throw new Error('Expected the Task origin Action');
    const originAction = projectDaemonContributedActionDefinition(TRIAGE_MANIFEST, declaration);
    const declarations = [originAction, ...taskResultActionDefinitions()];
    const taskLinks = posting === undefined || posting === 'no-links' ? []
      : [{ url: 'https://example.test/not-a-conversation' }, { url: 'https://github.com/octo/repo/issues/42', title: 'Original issue' }];
    const source = { pluginId: posting === 'other-provider' ? 'happier.scm.forge.gitlab' : GITHUB_MANIFEST.id, localId: 'github-forge' };
    const sourceInstance = { source, sourceInstanceId: '00000000-0000-4000-8000-000000000033' };
    const localRef = { kindId: 'issue', collisionScope: 'github:42', entryId: '42' };
    const locator = { v: 1, routingToken: 'octo/repo' };
    const instance = { v: 1, instance: sourceInstance, localInstanceKey: 'octo/repo',
      configuration: { v: 1, token: 'repo-42' }, binding: { purpose: 'github-source', source: 'native',
        service: { pluginId: GITHUB_MANIFEST.id, localId: 'github' } } };
    const postingActions: { id: string; input: unknown }[] = [];
    const failure = { class: 'permission', code: 'github_request_denied' };
    const task = (version: number, state: 'unstarted' | 'started' | 'ready_for_review') =>
      InternalTaskSnapshotSchema.parse({ id: 'incident', title: 'The incident Task',
        done: false, createdAt: 1, updatedAt: 1, version, state, links: taskLinks });
    const headSha = linked ? 'b'.repeat(40) : undefined;
    const prRef = { url: 'https://example.test/pr/1', ...(headSha ? { headSha } : {}) };
    const h = harness({
      workSessionId,
      openedPullRequestHead: headSha,
      onInvocationCommitted: row => {
        if (restart && row.blockId === 'investigate' && row.lifecycle === 'completed') interruption.abort();
      },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'tasks.internal.transition': ['agent'], 'scm.remote.push': ['agent'],
        'scm.pullRequest.openOrReuse': ['agent'], 'workflow.trigger.add': ['agent'],
        [GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1]: ['agent'],
      } }),
      originalCommittedRevision: 'a'.repeat(40),
      checks: ['Findings'],
      deploymentAction: async (id, input) => {
        expect(id).toBe(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1);
        expect(input).toMatchObject({ serverId: scope.serverId, environmentId: environment.id });
        return environmentRefused ? { ok: false, error: 'deployment_access_denied' }
          : { ok: true, environment, targetLinks: [] };
      },
      contributedActions: declarations,
      invokeContributedAction: async ({ action, input }) => {
        const id = `${action.pluginId}/actions/${action.localId}`;
        if (id !== originAction.id) {
          expect(transitions.at(-1)?.claim?.kind).toBe('result');
          postingActions.push({ id, input });
          if (id === TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1) return { ok: true, result: posting === 'unavailable'
            ? { kind: 'unavailable', code: 'sourceUnavailable', remedy: 'Connect a source' }
            : { kind: 'resolved', sourceInstance, entryRef: { source, ...localRef }, locator } };
          if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1) return { ok: true, result: { kind: 'read', instance, linkedSessions: [] } };
          if (id === GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1) {
            if (posting === 'failed' || posting === 'uncertain') return { ok: true, result: { kind: posting, failure } };
            return { ok: true, result: { kind: 'applied', effect: 'changed', comment: { id: 'comment-id', body: 'posted' } } };
          }
          throw new Error(`Unexpected contributed Action: ${id}`);
        }
        expect(input).toEqual({ v: 1, entryRef: taskEntry });
        return { ok: true, result: { v: 1, originError: linked ? {
          entryRef: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
            collisionScope: 'fixture', entryId: 'sentry-issue' },
          display: { title: 'Broken build', scopeLabel: 'Application' },
        } : null } };
      },
      workspaceScm: {
        realizeWorktree: async () => ({ directory: '/worktrees/fix', checkoutRootPath: '/worktrees/fix', branchName: 'feature' }),
        verifyRecordedWorkspace: async () => 'available',
      },
      internalTaskAction: async ({ actionId, input }) => {
        if (actionId === 'tasks.internal.read') return { status: 'applied', scope, todo: task(17, 'unstarted'),
          start: { task: { ownerAccountId: scope.accountId, taskId: task(17, 'unstarted').id }, scope, version: 17,
            base: { source: 'project' } },
        };
        if (actionId !== 'tasks.internal.transition') throw new Error(`Unexpected Task Action: ${actionId}`);
        const transition = InternalTaskTransitionInputSchema.parse(input);
        transitions.push(transition);
        if (posting === 'refused-settlement' && transition.claim?.kind === 'result') {
          return { status: 'refused', reason: 'task_claim_conflict' };
        }
        return { status: 'applied', scope, todo: task(17 + transitions.length,
          transition.state === 'started' ? 'started' : ready ? 'ready_for_review' : 'unstarted') };
      },
      sessionTranscriptGet: async ({ sessionId }) => {
        transcriptReads.push(sessionId);
        return { ok: true, sessionId, items: [{ id: 'm1', createdAt: 1, kind: 'text',
          semanticRole: 'assistant', role: 'assistant', text: sessionId === workSessionId ? workMarker : otherMarker }],
          nextCursor: null, hasMore: false,
          diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
      },
      session: id => id === 'fix' ? { ready, branch: 'feature', title: 'Fix the incident', body: 'Details' } : 'Findings',
      workflowAction: async ({ actionId, input }) => {
        if (actionId !== 'workflow.trigger.add') throw new Error(`Unexpected Workflow Action: ${actionId}`);
        watches.push(input);
        return { set: { automationId: 'origin-automation', revision: 1, enabled: true, health: 'available', triggers: [] } };
      },
    });

    const snapshot = await accepted(starter.definition, { taskId: 'incident', ownerAccountId: 'owner', taskEntry,
      environment: { serverId: scope.serverId, environmentId: environment.id },
      base: 'main', reviewEngine: engine, ...(posting !== undefined && posting !== 'default'
        ? { postResult: posting !== 'off' } : {}) }, false, false, { contributedActions: declarations });
    const start = () => h.runAccepted(snapshot, false, 'builtin-run', interruption.signal);
    if (restart) {
      await expect(start()).rejects.toThrow('runtime_interrupted');
      expect(h.sessionInputs).toContainEqual(expect.objectContaining({ stepId: 'investigate', sessionId: workSessionId }));
      expect(transcriptReads).toEqual([]);
      expect(watches).toEqual([]);
    }
    const result = restart ? await h.runRetained('builtin-run') : await start();
    if (environmentRefused) {
      expect(result).toMatchObject({ state: 'failed', reason: 'deployment_access_denied' });
      expect(transitions).toEqual([]);
      expect(h.sessionTargets).toEqual([]);
      return;
    }
    expect(h.sessionInputs.map(({ stepId }) => stepId), JSON.stringify({ result, transitions,
      invocations: h.store.list().map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })),
    })).toContain('fix');
    expect(transcriptReads).toEqual([workSessionId]);
    const reviewerRequest = h.launches.find(({ request }) => request.intent === 'review')?.request;
    expect(reviewerRequest?.instructions).toEqual(expect.stringContaining(workMarker));
    expect(reviewerRequest?.instructions).not.toContain(otherMarker);
    expect(watches).toEqual(ready ? [expect.objectContaining({ lifetimeSession: { sessionId: workSessionId } })] : []);
    expect(transitions.map(({ claim }) => claim)).toEqual([{ kind: 'take' }, ready ? {
      kind: 'result', finish: { kind: 'leave_in_review', prRef,
        ...(linked ? { sentryIssueRef: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
            collisionScope: 'fixture', entryId: 'sentry-issue' },
          deployTo: { environmentId: environment.id, projectSourceId: environment.projectSourceId } } : {}) },
    } : { kind: 'release' }]);
    const evidence = JSON.stringify({ result, steps: h.store.list().filter(row => row.lifecycle !== 'completed')
      .map(({ blockId, lifecycle, reason }) => ({ blockId, lifecycle, reason })) });
    const resolveTarget = { id: TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1, input: { v: 1, kind: 'conversationAmongLinks', links: taskLinks } };
    const readDetail = { id: TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1, input: { v: 1, entryRef: { source, ...localRef },
      sourceInstanceId: sourceInstance.sourceInstanceId } };
    if (posting === 'applied' || posting === 'failed' || posting === 'uncertain') {
      expect(postingActions, evidence).toEqual([resolveTarget, readDetail,
        { id: GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1, input: { v: 1, instance, localRef,
          routingToken: locator.routingToken, body: 'Fix the incident\n\nPull request: https://example.test/pr/1' } },
      ]);
      if (posting !== 'applied') {
        expect(h.store.list().filter(row => row.blockId === 'post-task-result')).toEqual([
          expect.objectContaining({ lifecycle: posting === 'failed' ? 'failed' : 'outcome_uncertain', reason: failure.code }),
        ]);
        await h.runRetained('builtin-run');
        expect(postingActions).toHaveLength(3);
        expect(transitions).toHaveLength(2);
        return;
      }
    } else {
      expect(postingActions).toEqual(posting === 'unavailable' || posting === 'other-provider' ? [resolveTarget] : []);
    }
    if (posting === 'unavailable') {
      expect(h.store.list().find(row => row.blockId === 'resolve-task-result-target')).toMatchObject({
        lifecycle: 'completed', result: { kind: 'unavailable', remedy: 'Connect a source' },
      });
    }
    if (posting === 'refused-settlement') {
      expect(h.store.list().find(row => row.blockId === 'finish-task')).toMatchObject({
        result: { status: 'refused', reason: 'task_claim_conflict' },
      });
    }
    expect(result, evidence).toMatchObject(ready
      ? { state: 'succeeded', finalOutput: {
          summary: expect.any(String), deliverables: [{ kind: 'pull_request', ...prRef }],
        } }
      : { state: 'skipped', skippedReason: 'no_work' });
  });
});


it('reopens the incident Task’s returned Run and kept pull request after a push before settlement', async () => {
  const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'fix-an-incident');
  if (!starter) throw new Error('Expected the incident starter');

  const scope = { accountId: 'incident-requester', serverId: 'home' };
  const people = createRequesterHopFixture({ installed: { accountId: 'computer-owner' }, requester: scope,
    foreign: { accountId: 'unrelated' }, sessionId: 'request-session' });
  const { credentials } = people.requester;
  let artifacts: ReturnType<typeof createPlainAccountArtifactHttpBoundary> | undefined;
  onTestFinished(() => { vi.restoreAllMocks(); });

  const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: scope.serverId, projectSourceId: 'source' });
  const runId = 'returned-incident-run';
  const workSessionId = 'incident-work-session';
  const serverHttpBaseUrl = 'https://incident-home.test';
  const authenticatedStarterV1 = { requestRef: 'incident-request', requester: scope };
  const settleReport = createWorkflowFinalActionReportSettlement({
    ...scope, credentials, serverHttpBaseUrl,
    origin: { kind: 'direct', authenticatedStarterV1 },
    buildContext: () => ({ surface: 'cli', authority: 'account_automation' }),
    resolveProjectKey: async () => undefined,
  });

  const taskId = 'incident';
  const todo = createTodoItemV1({ id: taskId, title: 'The incident Task' }, 1);
  let row: AccountJsonKvRow = { key: `todo.${taskId}`, value: todo, version: 1 };
  const port: AccountJsonKvCollectionPort = {
    read: async key => key === row.key ? row : { key, value: null, version: -1 },
    list: async prefix => row.key.startsWith(prefix) ? [row] : [],
    mutate: async ([mutation]) => {
      if (!mutation || mutation.key !== row.key || mutation.version !== row.version) return { success: false, errors: [row] };
      row = { ...mutation, version: row.version + 1 };
      return { success: true, results: [row] };
    },
  };
  const headSha = 'b'.repeat(40);
  const laterHead = 'c'.repeat(40);
  const url = 'https://example.test/pr/1';
  let liveHead = headSha;
  let merged = false;
  const linkedEvidence = {
    readPullRequest: async () => merged
      ? { url, state: 'merged' as const, headBranch: 'feature', headSha: liveHead, mergeCommitSha: 'd'.repeat(40) }
      : { url, state: 'open' as const, headBranch: 'feature', headSha: liveHead },
    readDeployment: async () => null,
    compareCommit: vi.fn(async () => 'diverged' as const),
  };
  const executeTask = (operation: Pick<Parameters<typeof executeInternalTaskAction>[0], 'actionId' | 'input' | 'claimant' | 'admittedTaskStart'>) =>
    executeInternalTaskAction({ ...operation, scope, port, linkedEvidence, requireCurrent() {}, createId: () => 'unused' });
  const manifest = PluginManifestV2Schema.parse(TRIAGE_MANIFEST);
  const declaration = manifest.contributes.actions?.find(action => action.id === TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1);
  if (!declaration) throw new Error('Expected the Task origin Action');
  const contributedActions = [projectDaemonContributedActionDefinition(manifest, declaration), ...taskResultActionDefinitions()];
  const h = harness({
    accountId: scope.accountId, workSessionId, openedPullRequestHead: headSha,
    onInvocationCommitted: invocation => {
      if (invocation.blockId === 'open-pr' && invocation.lifecycle === 'completed') liveHead = laterHead;
    },
    originalCommittedRevision: 'a'.repeat(40),
    checks: ['Findings'],
    settleFinalActionReport: input => {
      artifacts ??= createPlainAccountArtifactHttpBoundary(scope.accountId);
      return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => settleReport(input));
    },
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'tasks.internal.transition': ['agent'], 'scm.remote.push': ['agent'],
      'scm.pullRequest.openOrReuse': ['agent'], 'workflow.trigger.add': ['agent'],
    } }),
    workspaceScm: {
      realizeWorktree: async () => ({ directory: '/worktrees/fix', checkoutRootPath: '/worktrees/fix', branchName: 'feature' }),
      verifyRecordedWorkspace: async () => 'available',
    },
    contributedActions,
    invokeContributedAction: async () => ({ ok: true, result: { v: 1, originError: null } }),
    deploymentAction: async () => ({ ok: true, environment, targetLinks: [] }),
    internalTaskAction: async ({ actionId, input, claimant, context }) =>
      executeTask({ actionId, input, claimant, admittedTaskStart: context?.admittedTaskStart }),
    sessionTranscriptGet: async ({ sessionId }) => ({ ok: true, sessionId, items: [], nextCursor: null, hasMore: false,
      diagnostics: { rawRowsScanned: 0, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } }),
    session: id => id === 'fix' ? { ready: true, branch: 'feature', title: 'Fix the incident', body: 'Details' } : 'Findings',
    workflowAction: async () => ({ set: { automationId: 'watcher', revision: 1, enabled: true, health: 'available', triggers: [] } }),
  });

  const taskEntry = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
    collisionScope: `account:${scope.accountId}`, entryId: taskId };
  const snapshot = await accepted(starter.definition, { taskId, taskEntry, ownerAccountId: scope.accountId, base: 'main', reviewEngine: engine,
    environment: { serverId: scope.serverId, environmentId: environment.id },
  }, false, false, { admission: { kind: 'user' }, authenticatedStarterV1, contributedActions });
  const expectedItem = { kind: 'pull_request', url, headSha };
  const outcome = await h.runAccepted(snapshot, false, runId);
  const producer = h.store.list().find(invocation => invocation.blockId === 'open-pr');
  expect(producer?.result).toMatchObject({ returnedReport: { deliverables: [expectedItem] } });
  expect(outcome).toMatchObject({ state: 'succeeded', finalResult: { producerInvocation: { recordId: producer?.recordId } } });

  expect(liveHead).toBe(laterHead);
  expect(h.store.list().find(invocation => invocation.blockId === 'finish-task-without-issue')?.result)
    .toMatchObject({ status: 'applied' });
  const readTask = () => executeTask({ actionId: 'tasks.internal.read', input: { taskId } });
  const task = await readTask();
  expect(task).toMatchObject({ status: 'applied', todo: {
    state: 'ready_for_review', runLink: { runId }, handoff: { prRef: { url, headSha } },
  } });
  if (task.status !== 'applied' || !('todo' in task) || !task.todo?.runLink) {
    throw new Error('Expected the Task to link to its returned Run');
  }
  const returnedRunId = task.todo.runLink.runId;
  expect(h.store.list().find(invocation => invocation.recordId === producer?.recordId)?.runId).toBe(returnedRunId);

  if (!artifacts) throw new Error('Expected the report keeper to use the Artifact store');
  const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
  await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const { items } = await store.list({ kinds: [RETURNED_ITEM_ARTIFACT_KIND_V1] }, undefined, undefined, { includeProvenance: true });
    const fromTaskRun = items.filter(item => {
      const by = readArtifactReturnedV1(item.provenance)?.by;
      return by?.kind === 'workflow_run' && by.id === returnedRunId;
    });
    expect(fromTaskRun).toHaveLength(1);
    const [listed] = fromTaskRun;
    const returned = readArtifactReturnedV1(listed?.provenance);
    if (!listed || !returned) throw new Error('Expected a kept result from the Task’s Run');
    const bodyVersion = readReturnedBodyVersionV1(returned);
    const opened = await store.read(listed.artifactId, { bodyVersion });
    expect(opened).toMatchObject({ artifactId: listed.artifactId, ownerAccountId: scope.accountId, revision: { bodyVersion } });
    expect(readReturnedItemArtifactV1(opened?.header)).toEqual(expectedItem);
    expect(readReturnedItemArtifactV1(listed.header)).toEqual(expectedItem);
  });
  const publication = artifacts.writes.mock.calls.find(([address]) => new URL(address).pathname !== '/v1/artifacts/read');
  expect(publication?.[2]?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
  expect(publication?.[2]?.headers?.Authorization).not.toBe(`Bearer ${people.installed.credentials.token}`);

  merged = true;
  await expect(executeTask({ actionId: 'tasks.internal.transition', input: { taskId, expectedVersion: row.version, claim: { kind: 'merge' } } }))
    .resolves.toMatchObject({ status: 'refused', reason: 'task_pr_head_rewritten' });
  expect(linkedEvidence.compareCommit).toHaveBeenCalledWith({ sessionId: workSessionId, baseOid: headSha, headOid: laterHead });
  expect(await readTask()).toEqual(task);
});
