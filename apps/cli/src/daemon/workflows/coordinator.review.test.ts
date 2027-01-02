import { classifyWorkflowSessionInputResult } from './stepExecution';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { projectWorkflowRetainedRuntimeSelectionV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import {  workflowInvocationKey, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { createWorkflowDetachedExecutionRunStepExecutor } from './executionRunStepExecutor';
import { createProductionWorkflowConversationOwner, createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { buildWorkflowActionContext } from './workflowActionContext';
import { logger } from '@/ui/logger';
import { createWorkflowStepReportSettlement } from './workflowStepReports';
import type { WorkflowCoordinatorDependencies } from './coordinator';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { SessionUpdatePostInputV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';


const authorization = { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } as const;
const executionTarget = { kind: 'session' } as const;
function createCoordinatorReportSettlement(
  openPublication: Parameters<typeof createWorkflowStepReportSettlement>[0],
): NonNullable<WorkflowCoordinatorDependencies['settleStepResult']> {
  const settle = createWorkflowStepReportSettlement(openPublication);
  return ({ step, result, invocation, execution, sessionId }) => settle({
    step, result, runId: invocation.runId, recordId: invocation.recordId, sessionId,
    directory: execution.workspace.directory, origin: execution.origin, signal: execution.signal,
  });
}

const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } as const;
const leaf = (id: string, pauseForReview = false) => ({ kind: 'step' as const, id, pauseForReview,
  document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
const definition = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({ version: 1, inputs: [],
  defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('workflow review pipeline', () => {
  it('keeps the unsigned Agent diagnosis when a tester refusal settles the Review', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const { reviewRound } = await records.start({ reviewId: 'ledger-review', title: 'Ledger', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['tester'], startedAt: 1 });
    const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', agentId: 'codex',
      code: 'provider_endpoint_auth_required', occurredAt: 2,
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', retryable: false } } as const;
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('Review settlement must not launch an Agent'); },
      action: {
        executor: createActionExecutor({ reviewRecords: () => records }),
        buildContext: async execution => buildWorkflowActionContext(execution),
        observeRun: async () => { throw new Error('Review settlement must not launch a child Run'); },
      },
    });
    const authored = definition([{ kind: 'action', id: 'settle', actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1,
      input: { reviewRound: { kind: 'literal', value: reviewRound }, reviewerResults: { kind: 'literal', value: [{
        reviewRound, reviewedFingerprint: null, commentIds: [], perEngineOutcome: [{
          key: 'tester', outcome: 'launch_failed', errorCode: runtimeIssueV1.code, runtimeIssueV1,
        }],
      }] } } }]);
    await expect(coordinator.run({ runId: 'ledger-run', definition: authored, inputs: {}, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'failed', reason: runtimeIssueV1.code });
    expect(store.list().find(row => row.blockId === 'settle')).toMatchObject({
      lifecycle: 'failed', reason: runtimeIssueV1.code, runtimeIssueV1,
    });
  });
  it('CC2 retains runtime evidence when a generation attention result enters review', async () => {
    const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1, failureCause: { phase: 'client_start', failureReason: 'usage_limit', retryable: false } } as const;
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = definition([leaf('quota', true)]);
    const key = workflowInvocationKey({ runId: 'quota-review', blockId: 'quota', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'quota-row', runId: 'quota-review', blockKind: 'step', blockId: 'quota', memberOrdinal: '0',
      path: { blockId: 'quota', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior', workspace: { descriptor: workspace },
      execution: { kind: 'detached_run', runId: 'native', localInputId: 'prior-input',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ ...authored.defaults, permissionMode: 'default' }) },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => ({ kind: 'needs_attention', code: 'continuation_unavailable', runtimeIssueV1 }) });
    expect((await coordinator.run({ runId: 'quota-review', definition: authored, inputs: {}, executionTarget: { kind: 'detached_run' }, authorization })).state).toBe('waiting_for_review');
    expect([...store.records.values()].find(row => row.attempt === 1)).toMatchObject({ runtimeIssueV1 });
  });
  it('keeps Session context materialization in flight until an independent leaf can execute', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const contextRead = deferred<void>();
    const releaseContext = deferred<void>();
    const executed: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      sessionContext: { resolveSessionContext: async () => {
        contextRead.resolve(); await releaseContext.promise;
        return { usage: { kind: 'accounted' as const, tokensUsed: 42 }, turns: [], truncated: false };
      } },
      executeStep: async (params) => {
        executed.push(params.step.id);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: params.step.id, localInputId: params.step.id });
        return { kind: 'completed', result: params.step.id };
      } });
    const activity: string[] = [];
    const unsubscribe = coordinator.liveWorkProducer.subscribe(() => {
      const observation = coordinator.liveWorkProducer.read();
      if (observation instanceof Promise) throw new Error('coordinator_activity_must_be_owner_local');
      activity.push(observation.items.some(item => item.state === 'active') ? 'busy' : 'idle');
    });
    expect(await coordinator.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
    const running = coordinator.run({ runId: 'materialization', originSessionId: 'origin-session', definition: definition([{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop',
      branches: [{ id: 'a', blocks: [leaf('held', true)] }, { id: 'b', blocks: [{ ...leaf('context'),
        input: [{ kind: 'session_context', recentTurns: 0 }] }] }] }]), inputs: {}, executionTarget, authorization });
    await contextRead.promise;
    expect(await coordinator.liveWorkProducer.read()).toMatchObject({ coverage: 'complete', items: [
      { category: 'workflow_run', state: 'active', attribution: { kind: 'unknown' } },
    ] });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseContext.resolve();
    expect((await running).state).toBe('waiting_for_review');
    expect(executed).toContain('context');
    expect(await coordinator.liveWorkProducer.read()).toEqual({ coverage: 'complete', items: [] });
    expect(activity).toContain('busy');
    expect(activity.at(-1)).toBe('idle');
    unsubscribe();
  });
  it('parks on the admitted date and retains it when the runner reopens', async () => {
    const runId = 'bound-wait-date';
    const deadline = '2030-07-14T13:00:00.000Z';
    const store = createInMemoryWorkflowCoordinatorStore();
    const createCoordinator = () => createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('A dated Wait must not launch an Agent'); },
    });
    const authored = {
      ...definition([{
        kind: 'wait', id: 'reading', dateOnly: true,
        waitEndsAtFrom: { kind: 'input', name: 'readingDate' },
        document: { text: 'Read results', references: [], attachments: [] },
      }]),
      inputs: [{ name: 'readingDate', valueType: 'string' as const, required: true }],
    };
    const run = (readingDate: string) => createCoordinator().run({
      runId, definition: authored, inputs: { readingDate }, executionTarget, authorization,
    });

    await expect(run(deadline)).resolves.toMatchObject({ state: 'waiting_for_review' });
    const key = workflowInvocationKey({ runId, blockId: 'reading', scope: [], attempt: 0 });
    expect(store.records.get(key)?.wait).toEqual({ dateOnly: true, waitEndsAt: deadline });
    await expect(run('2030-07-15T13:00:00.000Z')).resolves.toMatchObject({ state: 'waiting_for_review' });
    expect(store.records.get(key)?.wait).toEqual({ dateOnly: true, waitEndsAt: deadline });
  });
  it.each([
    ['sometime next week', 'invalid_input'],
    [undefined, 'missing_reference'],
  ] as const)('settles an unresolved bound Wait (%s) and retains its reason on reopen', async (readingDate, reason) => {
    const runId = 'unresolved-wait-date';
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = {
      ...definition([{
        kind: 'wait', id: 'reading', dateOnly: true,
        waitEndsAtFrom: { kind: 'input', name: 'readingDate' },
        document: { text: 'Read results', references: [], attachments: [] },
      }]),
      inputs: [{ name: 'readingDate', valueType: 'string' as const, required: false }],
    };
    const run = (inputs: Record<string, string>) => createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('A dated Wait must not launch an Agent'); },
    }).run({ runId, definition: authored, inputs, executionTarget, authorization });

    await expect(run(readingDate === undefined ? {} : { readingDate })).resolves.toMatchObject({ state: 'failed', reason });
    const key = workflowInvocationKey({ runId, blockId: 'reading', scope: [], attempt: 0 });
    expect(store.records.get(key)).toMatchObject({ lifecycle: 'failed', reason });
    expect(store.records.get(key)?.wait).toBeUndefined();
    await expect(run({ readingDate: '2030-07-14T13:00:00.000Z' })).resolves.toMatchObject({ state: 'failed', reason });
    expect(store.records.get(key)?.wait).toBeUndefined();
  });
  it.each([undefined, null] as const)('preserves fieldless Continue versus an actual JSON null value (%s)', async (value) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const key = workflowInvocationKey({ runId: 'continue', blockId: 'person', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'person-row', runId: 'continue', blockKind: 'wait', blockId: 'person', memberOrdinal: '0',
      path: { blockId: 'person', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'completed', review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } },
      ...(value === undefined ? {} : { result: value }) });
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        expect(params.input.values).toEqual(value === undefined ? [] : [null]);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: 'done' };
      } });
    expect((await coordinator.run({ runId: 'continue', definition: definition([{ kind: 'wait', id: 'person',
      document: { text: 'Continue', references: [], attachments: [] }, ...(value === undefined ? {} : { result: { kind: 'json', schema: {} } }) },
      { ...leaf('tail'), input: [{ kind: 'result', producer: { scope: { kind: 'current' }, blockId: 'person' }, path: [], optional: true }] }]),
      inputs: {}, executionTarget, authorization })).state).toBe('succeeded');
  });
  it.each(['use_result', 'withdraw'] as const)('reports the missing final-output reference after a Wait completes with %s and no result', async (kind) => {
    const runId = 'fieldless-wait-output';
    const store = createInMemoryWorkflowCoordinatorStore();
    const key = workflowInvocationKey({ runId, blockId: 'review-ready', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'wait-row', runId, blockKind: 'wait', blockId: 'review-ready', memberOrdinal: '0',
      path: { blockId: 'review-ready', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'completed',
      review: { decision: { kind, requestedFromContentRevision: '0' } } });
    const workflow = definition([{ kind: 'wait', id: 'review-ready', document: { text: 'Confirm readiness', references: [], attachments: [] },
      ...(kind === 'withdraw' ? { choices: [{ id: 'ready', label: 'Ready' }] } : {}) }]);
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async () => { throw new Error('Wait must not launch an Agent'); } });
    await expect(coordinator.run({ runId, definition: { ...workflow,
      finalOutput: { kind: 'result', producer: { blockId: 'review-ready', scope: { kind: 'current' } }, path: [] } },
      inputs: {}, executionTarget, authorization })).resolves.toMatchObject({ state: 'failed', reason: 'missing_reference' });
    expect(store.records.get(key)?.lifecycle).toBe('completed');
    await expect(coordinator.run({ runId, definition: workflow, inputs: {}, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'succeeded' });
  });
  it('compares a recorded Wait choice without a result contract after resuming', async () => {
    const runId = 'choice-without-result-contract';
    const store = createInMemoryWorkflowCoordinatorStore();
    const workflow = definition([
      { kind: 'wait', id: 'ready-check', document: { text: 'Confirm readiness', references: [], attachments: [] },
        choices: [{ id: 'ready', label: 'Ready' }, { id: 'retry', label: 'Retry' }] },
      { kind: 'if', id: 'route', when: { kind: 'compare', operator: 'eq',
        left: { kind: 'result', producer: { blockId: 'ready-check', scope: { kind: 'current' } }, path: [] },
        right: { kind: 'literal', value: 'ready' } },
        then: [{ kind: 'finish', id: 'ready', outcome: 'no_work' }], otherwise: [] },
    ]);
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async () => { throw new Error('Wait and Finish must not launch an Agent'); },
    });
    const run = () => coordinator.run({ runId, definition: workflow, inputs: {}, executionTarget, authorization });

    await expect(run()).resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = store.list().find(row => row.blockId === 'ready-check');
    expect(held).toMatchObject({ lifecycle: 'waiting_for_review' });
    if (!held) throw new Error('Expected the persisted Wait hold');
    await store.commitFact({ key: held.key, lifecycle: 'completed', result: 'ready',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    await expect(run()).resolves.toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
  });
  it('releases the retained conversation gate at durable entry before notification while keeping the draft fixed', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const notificationDelivered = deferred<void>();
    const executed: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      onReviewEntered: async () => { await notificationDelivered.promise; }, executeStep: async (params) => {
        executed.push(params.step.id);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'detached_run', runId: 'native', localInputId: params.step.id,
          runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) });
        if (params.step.id === 'later') notificationDelivered.resolve();
        return { kind: 'completed', result: params.step.id };
      } });
    const shared = { conversation: { kind: 'shared_run' as const } };
    const outcome = await coordinator.run({ runId: 'shared-review', definition: definition([{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop',
      branches: [{ id: 'a', blocks: [{ ...leaf('draft', true), execution: shared }] },
        { id: 'b', blocks: [{ ...leaf('later'), execution: shared }] }] }]), inputs: {}, executionTarget: { kind: 'detached_run' }, authorization });
    expect(outcome.state).toBe('waiting_for_review');
    expect(executed).toEqual(['draft', 'later']);
    expect([...store.records.values()].find((row) => row.blockId === 'draft')).toMatchObject({ lifecycle: 'waiting_for_review', result: 'draft' });
  });
  it('settles the native Session result before showing Review and reuses the accepted answer', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const publish = vi.fn(async () => ({ artifactId: 'entry', revision: { bodyVersion: 1 } }));
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      settleStepResult: createCoordinatorReportSettlement(async () => ({
        projectKey: 'project', publish, publishItem: async () => ({ ok: true }), recordReturn: async () => ({ ok: true }),
      })),
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: JSON.stringify({
          summary: 'report', deliverables: [{ kind: 'workspace_file', sessionId: 'session', path: 'report.md', title: 'Report' }],
        }) };
      },
    });
    const run = () => coordinator.run({ runId: 'report-review', originSessionId: 'lead',
      origin: { kind: 'direct', originSessionId: 'lead' },
      definition: { ...definition([leaf('report', true)]), finalOutput: { kind: 'result',
        producer: { blockId: 'report', scope: { kind: 'current' } }, path: [] } }, inputs: {}, executionTarget, authorization });
    await expect(run()).resolves.toMatchObject({ state: 'waiting_for_review' });
    const held = store.list().find(row => row.blockId === 'report');
    expect(held).toMatchObject({ lifecycle: 'waiting_for_review', result: 'report\nReport, version 1 (Artifact entry)' });
    if (!held) throw new Error('Expected the persisted review hold');
    await store.commitFact({ key: held.key, lifecycle: 'completed',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    await expect(run()).resolves.toMatchObject({ state: 'succeeded',
      finalResult: { result: { kind: 'text', value: 'report\nReport, version 1 (Artifact entry)' } } });
    expect(publish).toHaveBeenCalledExactlyOnceWith({ path: 'report.md', title: 'Report' }, expect.objectContaining({
      projectKey: 'project', eventId: JSON.stringify(['report-review', held.recordId]), outputIndex: 0,
      returned: expect.objectContaining({ by: { kind: 'workflow_run', id: 'report-review', sessionId: 'session' }, forSessionId: 'lead' }),
    }), expect.any(AbortSignal));
  });
  describe('Session report rendering', () => {
    const file = { kind: 'workspace_file', sessionId: 'session', path: 'report.md' } as const;
    const report = { summary: 'Ready', deliverables: [file] };
    it.each([
      { step: leaf('ordinary'), result: '  ordinary answer\n', expected: '  ordinary answer\n' },
      { step: leaf('unlisted'), result: '{ "summary": "Ready" }', expected: '{ "summary": "Ready" }' },
      { step: leaf('foreign'), result: JSON.stringify({ ...report, deliverables: [{ ...file, sessionId: 'another' }] }),
        expected: 'Ready\nreport.md: Not kept. It is still on that computer.' },
      { step: leaf('incomplete'), result: JSON.stringify({ summary: 'Ready', deliverables: [
        { path: 'broken.md' },
        file,
        { kind: 'pull_request', url: 'https://test.example/pr' },
        { kind: 'check_outcome', name: 'build', outcome: 'failed' },
      ], nextStep: 'Fix the build' }), expected: [
        'Ready', 'report.md: Not kept. The report wasn’t complete.', 'Pull request: https://test.example/pr',
        'Check failed: build', 'Next step: Fix the build',
      ].join('\n') },
      { step: { ...leaf('unrelated'), result: { kind: 'json' as const, schema: { type: 'object' } } },
        result: report, expected: report },
      { step: { ...leaf('report-json'), result: { kind: 'json' as const,
        schema: zodSchemaToJsonSchemaObject(SessionUpdatePostInputV1Schema, { target: 'draft-7', unrepresentable: 'any' }) } },
        result: report, expected: report },
      { step: leaf('all-facts'), result: JSON.stringify({ summary: 'Ready', deliverables: [
        { kind: 'artifact', artifactId: 'note', bodyVersion: 2, sourcePath: 'saved.md' },
        { kind: 'screenshot', artifactId: 'image' },
        { kind: 'workspace_file', sessionId: 'session', path: 'absent.md' },
        { kind: 'check_outcome', name: 'lint', outcome: 'passed' },
        { kind: 'preview_url', url: 'https://test.example/preview' },
        { kind: 'source_item', title: 'Warehouse count', address: { kind: 'url', url: 'https://test.example/count/42' } },
        { kind: 'pull_request', url: 'https://test.example/pr' },
        { kind: 'check_outcome', name: 'build', outcome: 'failed' },
        { kind: 'check_outcome', name: 'browser', outcome: 'skipped' },
      ], deviations: 'Changed the name', nextStep: 'Open the preview' }), expected: [
        'Ready', 'saved.md, version 2 (Artifact note)', 'Picture (Artifact image)',
        'absent.md: Not kept. The file wasn’t there.', 'Pull request: https://test.example/pr',
        'Preview: https://test.example/preview', 'Warehouse count (https://test.example/count/42)', 'Check passed: lint', 'Check failed: build', 'Check skipped: browser',
        'Different from what was asked: Changed the name', 'Next step: Open the preview',
      ].join('\n') },
    ])('settles $step.id', async ({ step, result, expected }) => {
      const publish = vi.fn(async () => ({ ok: false as const, errorCode: 'ENOENT', error: 'ENOENT' }));
      const settle = createCoordinatorReportSettlement(async () => ({ publish, publishItem: async () => ({ ok: true }), recordReturn: async () => ({ ok: true }) }));
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createWorkflowCoordinator({
        store, resolveWorkspace: async () => ({ ok: true, workspace }), settleStepResult: settle,
        executeStep: async params => {
          await params.beforeInputAdmission();
          await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: step.id });
          return { kind: 'completed', result, resultEncoding: 'typed' };
        },
      });
      await expect(coordinator.run({ runId: step.id, definition: definition([step]), inputs: {}, executionTarget, authorization }))
        .resolves.toMatchObject({ state: 'succeeded' });
      expect(store.list().find(row => row.blockId === step.id)?.result).toEqual(expected);
      expect(publish).toHaveBeenCalledTimes(step.id === 'all-facts' ? 1 : 0);
    });

    it('says a shared reason once and still names every file that was not kept', async () => {
      const files = [['a.md', 'Prices', 'ENOENT'], ['deep/b.md', undefined, 'ENOENT'], ['c.md', 'Notes', 'artifact_source_forbidden'],
        ['d.md', undefined, 'other'], ['e.md', 'Plan', 'another']] as const;
      const settle = createWorkflowStepReportSettlement(async () => ({
        publish: async ({ path }) => {
          const errorCode = files.find(file => file[0] === path)![2];
          return { ok: false as const, errorCode, error: errorCode };
        },
        publishItem: async () => ({ ok: true }),
        recordReturn: async () => ({ ok: true }),
      }));
      const text = await settle({ step: leaf('several'), runId: 'run', recordId: 'record', sessionId: 'session', directory: workspace.directory,
        result: JSON.stringify({ summary: 'Ready', deliverables: files.map(([path, title]) => ({ ...file, path, ...(title ? { title } : {}) })) }) });
      expect(text).toBe(['Ready', 'Not kept. The files weren’t there: Prices, b.md', 'Notes: Not kept. It isn’t in this step’s folder.',
        'Not kept. They are still on that computer: d.md, Plan'].join('\n'));
    });

    it.each([
      [1, 'Stopped before File 1 was confirmed. If it was kept, it is under Came back.'],
      [3, 'Stopped before File 1, File 2 and File 3 were confirmed. Those that were kept are under Came back.'],
      [24, 'Stopped before 24 files were confirmed. Those that were kept are under Came back.'],
    ])('says once that Stop came before %i files were confirmed', async (count, expected) => {
      const stop = new AbortController();
      let sent = 0;
      const settle = createWorkflowStepReportSettlement(async () => ({
        publish: () => { if (++sent === count) stop.abort('workflow_cancel_requested'); return new Promise(() => {}); },
        publishItem: async () => ({ ok: true }),
        recordReturn: async () => ({ ok: true }),
      }));
      const text = await settle({ step: leaf('stopped'), runId: 'run', recordId: 'record', sessionId: 'session', directory: workspace.directory,
        signal: stop.signal, result: JSON.stringify({ summary: 'Ready', deliverables: Array.from({ length: count },
          (_, index) => ({ ...file, path: `${index + 1}.md`, title: `File ${index + 1}` })) }) });
      expect(text).toBe(`Ready\n${expected}`);
    });

    it('logs only the code when opening report publication fails', async () => {
      const log = vi.spyOn(logger, 'infoFile');
      try {
        const settle = createWorkflowStepReportSettlement(async () => {
          throw Object.assign(new Error('private report contents and path'), { code: 'ENOENT' });
        });
        await settle({ step: leaf('unavailable'), result: JSON.stringify(report), runId: 'run', recordId: 'record', sessionId: 'session', directory: workspace.directory });
        expect(log).toHaveBeenCalledExactlyOnceWith('[Artifacts] Could not open report publication', { code: 'ENOENT' });
      } finally {
        log.mockRestore();
      }
    });
  });
  it('uses the same publication identity on replay and a different one for another attempt', async () => {
    const entries = new Map<string, string>();
    const settle = createCoordinatorReportSettlement(async () => ({
      publish: async (_file, { eventId }) => {
        const artifactId = entries.get(eventId) ?? `entry-${entries.size + 1}`;
        entries.set(eventId, artifactId);
        return { artifactId, revision: { bodyVersion: 1 } };
      },
      publishItem: async () => ({ ok: true }),
      recordReturn: async () => ({ ok: true }),
    }));
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      settleStepResult: async input => {
        const first = await settle(input);
        expect(await settle(input)).toBe(first);
        const next = await settle({ ...input, invocation: { ...input.invocation, recordId: 'next-attempt' } });
        expect(next).toBe('Ready\nreport.md, version 1 (Artifact entry-2)');
        return first;
      },
      executeStep: async params => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: JSON.stringify({
          summary: 'Ready', deliverables: [{ kind: 'workspace_file', sessionId: 'session', path: 'report.md' }],
        }) };
      },
    });
    await expect(coordinator.run({ runId: 'retry-report', definition: definition([leaf('report')]), inputs: {}, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'report')?.result).toBe('Ready\nreport.md, version 1 (Artifact entry-1)');
    expect(entries.size).toBe(2);
  });
  it('stops keeping on claim cancellation and retains the finished answer', async () => {
    const claim = new AbortController();
    const started = deferred<void>();
    const settle = createCoordinatorReportSettlement(async () => ({
      publish: async (_file, _returned, signal) => {
        expect(signal).toBe(claim.signal);
        const stopped = new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        started.resolve();
        return await stopped;
      },
      publishItem: async () => ({ ok: true }),
      recordReturn: async () => ({ ok: true }),
    }));
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace: async () => ({ ok: true, workspace }),
      settleStepResult: input => settle({ ...input, execution: { ...input.execution, signal: claim.signal } }),
      executeStep: async params => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: JSON.stringify({
          summary: 'Ready', deliverables: [{ kind: 'workspace_file', sessionId: 'session', path: 'report.md' }],
        }) };
      },
    });
    const running = coordinator.run({ runId: 'stop-report', definition: definition([leaf('report')]), inputs: {}, executionTarget, authorization });
    await started.promise;
    claim.abort(new Error('private Stop details'));
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'report')?.result)
      .toBe('Ready\nStopped before report.md was confirmed. If it was kept, it is under Came back.');
  });
  it('supplies exact draft publication context without changing authored inputs', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        expect(params.input.text).toContain('workflow.run.invocations.publish_draft');
        expect(params.input.text).toContain('context-run');
        expect(params.input.text).toContain(params.invocationRecordId!);
        expect(params.input.text).not.toContain('"expectedContentRevision":');
        expect(params.input.text).toContain('Read the exact invocation and use its current content revision as expectedContentRevision');
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: 'draft' };
      } });
    expect((await coordinator.run({ runId: 'context-run', definition: definition([leaf('held', true)]),
      inputs: {}, executionTarget, authorization })).state).toBe('waiting_for_review');
    expect([...store.records.values()].find((row) => row.blockId === 'held')?.input?.document.text).toBe('held');
  });
  it.each(['completed', 'failed', 'cancelled', 'person_stopped', 'stop_pending'] as const)('consumes one generation intent through a same-conversation replacement (%s)', async (terminal) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const key = workflowInvocationKey({ runId: 'generate', blockId: 'held', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'held-row', runId: 'generate', blockKind: 'step', blockId: 'held', memberOrdinal: '0',
      path: { blockId: 'held', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior',
      input: { document: leaf('held', true).document, input: [], renderedText: 'STALE_ORIGINAL_RENDERED_INPUT' },
      execution: { kind: 'session', sessionId: 'session', localInputId: 'prior-input' }, workspace: { descriptor: workspace },
      review: { resultSource: { kind: 'execution_input' }, decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    const inputs: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        inputs.push(params.invocationRecordId!);
        expect(params.input.renderedText).toBeUndefined();
        expect(params.input.text).toContain('Generate the required result');
        expect(params.input.text).not.toContain('STALE_ORIGINAL_RENDERED_INPUT');
        expect(params.recoveryPreviousExecution).toMatchObject({ sessionId: 'session', localInputId: 'prior-input' });
        expect(params.invocation.review).toBeUndefined();
        if (terminal !== 'cancelled' && terminal !== 'person_stopped') expect(params.invocation.observationDeadline).toBeUndefined();
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'generated-input' }, 1000);
        if (terminal === 'person_stopped') {
          const outcome = classifyWorkflowSessionInputResult({ kind: 'cancelled', message: 'Stopped' }, { kind: 'cancelled', stoppedByPerson: true });
          if (outcome.kind !== 'cancelled') throw new Error('Expected the Session reply to cancel the replacement');
          return outcome;
        }
        return terminal === 'completed' ? { kind: 'completed', result: 'generated' }
          : terminal === 'failed' ? { kind: 'failed', code: 'provider_failed' }
          : terminal === 'stop_pending' ? { kind: 'needs_attention', code: 'session_input_result_read_failed' }
          : { kind: 'cancelled', code: 'provider_stopped' };
      } });
    const outcome = await coordinator.run({ runId: 'generate', definition: definition([{ ...leaf('held', true), timeoutMs: 100 }]), inputs: {}, executionTarget, authorization });
    expect(outcome.state).toBe(terminal === 'completed' ? 'succeeded' : terminal === 'stop_pending' ? 'interrupted' : 'waiting_for_review');
    expect(inputs).toHaveLength(1);
    const prior = store.records.get(key)!;
    expect(prior).toMatchObject({ lifecycle: 'superseded', result: 'prior', execution: { localInputId: 'prior-input' } });
    const replacement = [...store.records.values()].find((row) => row.attempt === 1)!;
    expect(replacement).toMatchObject({ previousAttemptRecordId: 'held-row',
      lifecycle: terminal === 'completed' ? 'completed' : terminal === 'stop_pending' ? 'needs_attention' : 'waiting_for_review' });
    expect(replacement.observationDeadline).toEqual({ kind: 'at', expiresAt: new Date(1100).toISOString() });
    if (terminal === 'completed') expect(replacement.result).toBe('generated');
  });

  it('reholds offline generation with a typed reason when retained workspace material is lost', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = definition([leaf('held', true)]);
    const key = workflowInvocationKey({ runId: 'lost-generation', blockId: 'held', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'held-row', runId: 'lost-generation', blockKind: 'step', blockId: 'held', memberOrdinal: '0',
      path: { blockId: 'held', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior',
      execution: { kind: 'detached_run', runId: 'native', localInputId: 'prior-input',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ ...authored.defaults, permissionMode: 'default' }) },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    let sent = false;
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0,
      actionExecutor: { execute: async () => { sent = true; throw new Error('lost_material_must_not_send'); } },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      buildActionContext: () => ({ surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'default' }) });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace }) });
    expect((await coordinator.run({ runId: 'lost-generation', definition: authored, inputs: {},
      executionTarget: { kind: 'detached_run' }, authorization })).state).toBe('waiting_for_review');
    expect(sent).toBe(false);
    expect(store.records.get(key)).toMatchObject({ lifecycle: 'superseded', result: 'prior' });
    expect([...store.records.values()].find(row => row.attempt === 1)).toMatchObject({ lifecycle: 'waiting_for_review',
      reason: 'workflow_conversation_unavailable', previousAttemptRecordId: 'held-row' });
  });

  it.each(['session', 'detached_run'] as const)('allows an explicit second Generate after retained material is restored (%s)', async kind => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = definition([leaf('held', true)]);
    const key = workflowInvocationKey({ runId: 'restored-generation', blockId: 'held', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'held-row', runId: 'restored-generation', blockKind: 'step', blockId: 'held', memberOrdinal: '0',
      logicalInvocationRecordId: 'held-row', path: { blockId: 'held', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior', workspace: { descriptor: workspace },
      execution: kind === 'session' ? { kind, sessionId: 'conversation', localInputId: 'prior-input' }
        : { kind, runId: 'native', localInputId: 'prior-input',
            runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ ...authored.defaults, permissionMode: 'default' }) },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    let restored = false;
    let admittedId = '';
    const conversations = createProductionWorkflowConversationOwner({ machineId: 'machine',
      createFreshConversation: async () => { throw new Error('generation_must_not_create_another_conversation'); },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      resolveExistingSessionConversation: async ({ sessionId }) => restored
        ? { sessionId, machineId: 'machine', directory: '/repo', agentTarget: authored.defaults.agentTarget } : null });
    const executeStep = kind === 'session' ? createWorkflowSessionStepExecutor({ credentials: { token: 'token', encryption: null },
      prepareConversation: conversations.prepare,
      materializeConversation: async (prepared, params) => ({ ...(await conversations.materialize(prepared, params)),
        machineAdmissionTransport: async () => { throw new Error('injected_session_network_ports_own_transport'); } }),

      // Network-only ports: conversation selection, custody, rendering and result decoding remain real.
      sessionInput: { enqueue: async ({ sessionId, workflow }) => {
          expect(sessionId).toBe('conversation');
          admittedId = workflow.invocationRecordId;
          return { status: 'accepted', localId: admittedId };
        }, observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId,
          result: { kind: 'final_text', text: 'generated' } }) } })
      : createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0,
        resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
        buildActionContext: () => ({ surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'default' }),
        actionExecutor: { execute: async (actionId, input) => {
          if (actionId === 'execution.run.send') {
            if (!restored) return { ok: false, errorCode: 'execution_run_not_found', error: 'offline' };
            if (!input || typeof input !== 'object' || !('localInputId' in input)) throw new Error('missing_native_input');
            expect(input).toMatchObject({ runId: 'native' });
            admittedId = String(input.localInputId);
            return { ok: true, result: { ok: true } };
          }
          if (actionId === 'execution.run.get') return { ok: true, result: { run: { runId: 'native', callId: 'call', sidechainId: 'sidechain',
            intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
            inputTurns: { occurrenceId: 'occurrence', last: { turnId: 'generated', inputIds: [admittedId], state: 'completed',
              result: { kind: 'text', value: 'generated' } } } } } };
          throw new Error(`unexpected_native_action:${actionId}`);
        } } });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace }) });
    const params = { runId: 'restored-generation', definition: authored, inputs: {}, executionTarget: { kind }, authorization };
    expect((await coordinator.run(params)).state).toBe('waiting_for_review');
    const held = [...store.records.values()].find(row => row.attempt === 1)!;
    expect(held).toMatchObject({ lifecycle: 'waiting_for_review', reason: kind === 'session'
      ? 'workflow_conversation_unavailable' : 'continuation_unavailable', previousAttemptRecordId: 'held-row' });
    expect(held.execution).toBeUndefined();
    expect(admittedId).toBe('');
    restored = true;
    await store.commitFact({ key: held.key, lifecycle: 'waiting_for_review',
      review: { decision: { kind: 'generate', requestedFromContentRevision: held.contentRevision! } } });
    expect((await coordinator.run(params)).state).toBe('succeeded');
    expect([...store.records.values()].find(row => row.attempt === 2)).toMatchObject({ lifecycle: 'completed', result: 'generated',
      previousAttemptRecordId: held.recordId, execution: kind === 'session' ? { sessionId: 'conversation' } : { runId: 'native' } });
    expect(admittedId).not.toBe('prior-input');
    expect(store.records.get(key)).toMatchObject({ lifecycle: 'superseded', result: 'prior', execution: { localInputId: 'prior-input' } });
  });

  it.each([
    { errorCode: 'execution_run_not_found', reason: 'continuation_unavailable', lifecycle: 'waiting_for_review', state: 'waiting_for_review' },
    { errorCode: 'execution_run_not_allowed', reason: 'execution_run_not_allowed', lifecycle: 'waiting_for_review', state: 'waiting_for_review' },
    { errorCode: 'execution_run_send_outcome_unknown', reason: 'execution_run_send_outcome_unknown', lifecycle: 'outcome_uncertain', state: 'outcome_uncertain' },
    { errorCode: 'execution_run_initial_input_outcome_unknown', reason: 'execution_run_initial_input_outcome_unknown', lifecycle: 'needs_attention', state: 'interrupted' },
  ] as const)('preserves exact generation custody after a live retained owner refusal ($errorCode)', async (scenario) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = definition([leaf('held', true)]);
    const key = workflowInvocationKey({ runId: 'refused-generation', blockId: 'held', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'held-row', runId: 'refused-generation', blockKind: 'step', blockId: 'held', memberOrdinal: '0',
      path: { blockId: 'held', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior', workspace: { descriptor: workspace },
      execution: { kind: 'detached_run', runId: 'native', localInputId: 'prior-input',
        runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1({ ...authored.defaults, permissionMode: 'default' }) },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    const actions: string[] = [];
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0,
      actionExecutor: { execute: async (actionId) => {
        actions.push(actionId);
        return { ok: false, errorCode: scenario.errorCode, error: 'Retained owner refused input' };
      } }, resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      buildActionContext: () => ({ surface: 'rpc', authority: 'account_automation', callerPermissionMode: 'default' }) });
    const coordinator = createWorkflowCoordinator({ store, executeStep,
      resolveWorkspace: async () => ({ ok: true, workspace }) });
    expect((await coordinator.run({ runId: 'refused-generation', definition: authored, inputs: {},
      executionTarget: { kind: 'detached_run' }, authorization })).state).toBe(scenario.state);
    expect(actions).toEqual(scenario.errorCode === 'execution_run_send_outcome_unknown'
      ? ['execution.run.send', 'execution.run.get']
      : ['execution.run.send']);
    const current = [...store.records.values()].find(row => row.attempt === 1)!;
    expect(current).toMatchObject({ lifecycle: scenario.lifecycle, reason: scenario.reason });
    expect(current.execution).toBeUndefined();
    expect(store.records.get(key)).toMatchObject({ lifecycle: 'superseded', result: 'prior', execution: { localInputId: 'prior-input' } });
  });

  it('does not park while an executor terminal fact is still committing', async () => {
    const original = createInMemoryWorkflowCoordinatorStore();
    const committing = deferred<void>();
    const release = deferred<void>();
    let confirms = 0;
    const store = { ...original,
      commitFact: async (fact: Parameters<typeof original.commitFact>[0]) => {
        if (fact.key.includes(':slow:') && fact.lifecycle === 'completed') {
          committing.resolve();
          await release.promise;
        }
        return await original.commitFact(fact);
      },
      confirmReviewHolds: async (params: Parameters<typeof original.confirmReviewHolds>[0]) => {
        confirms += 1;
        return await original.confirmReviewHolds(params);
      },
    };
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: params.step.id, localInputId: params.step.id });
        return { kind: 'completed', result: 'value' };
      } });
    const running = coordinator.run({ runId: 'handoff', definition: definition([{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop',
      branches: [{ id: 'a', blocks: [leaf('held', true)] }, { id: 'b', blocks: [leaf('slow')] }] }]),
      inputs: {}, executionTarget, authorization });
    await committing.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(confirms).toBe(0);
    release.resolve();
    expect((await running).state).toBe('waiting_for_review');
    expect(confirms).toBeGreaterThan(0);
  });

  it('keeps generated input in stop custody when Run cancellation has only requested the Session turn stop', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const key = workflowInvocationKey({ runId: 'cancel-generation', blockId: 'held', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId: 'held-row', runId: 'cancel-generation', blockKind: 'step', blockId: 'held', memberOrdinal: '0',
      path: { blockId: 'held', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'waiting_for_review', result: 'prior',
      execution: { kind: 'session', sessionId: 'session', localInputId: 'prior-input' }, workspace: { descriptor: workspace },
      review: { decision: { kind: 'generate', requestedFromContentRevision: '0' } } });
    const controller = new AbortController();
    let reviewEntries = 0;
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), onReviewEntered: async () => { reviewEntries++; },
      executeStep: async (params) => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'generated-input' });
        controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        return { kind: 'needs_attention', code: 'session_input_result_read_failed' };
      } });
    expect(await coordinator.run({ runId: 'cancel-generation', definition: definition([leaf('held', true)]), inputs: {},
      executionTarget, authorization, signal: controller.signal })).toMatchObject({ state: 'interrupted' });
    expect([...store.records.values()].find((row) => row.attempt === 1)).toMatchObject({ lifecycle: 'needs_attention',
      execution: { localInputId: 'generated-input' } });
    expect(reviewEntries).toBe(0);
  });

  it('holds a successful initial turn whose required structured result is invalid', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: 'input' });
        return { kind: 'completed', result: 'not JSON' };
      } });
    const outcome = await coordinator.run({ runId: 'invalid', definition: definition([{ ...leaf('held', true), result: { kind: 'json',
      schema: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } }, additionalProperties: false } } }]),
      inputs: {}, executionTarget, authorization });
    expect(outcome.state).toBe('waiting_for_review');
    expect([...store.records.values()].find((row) => row.blockId === 'held')).toMatchObject({ lifecycle: 'waiting_for_review', reasonMessage: 'not_json' });
    expect([...store.records.values()].find((row) => row.blockId === 'held')?.result).toBeUndefined();
  });

  it('holds before its successor and parks with an immutable parent token', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const started: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        started.push(params.step.id);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: params.step.id });
        return { kind: 'completed', result: 'draft' };
      } });
    const outcome = await coordinator.run({ runId: 'review', definition: definition([leaf('held', true), leaf('later')]),
      inputs: {}, executionTarget, authorization });
    expect(outcome).toMatchObject({ state: 'waiting_for_review', parkRevision: 0 });
    expect(started).toEqual(['held']);
    expect([...store.records.values()].find((row) => row.blockId === 'held')).toMatchObject({ lifecycle: 'waiting_for_review', result: 'draft' });
  });

  it.each([
    ['wait', 'skipped'], ['branch', 'completed'], ['branch', 'skipped'],
  ] as const)('starts no later step when an unanswered wait is read back as finished (%s reads %s)', async (changed, lifecycle) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const started: string[] = [];
    const authored = definition([{ kind: 'parallel', id: 'p', maxConcurrent: 1, failurePolicy: 'fail_stop', branches: [{ id: 'a',
      blocks: [{ kind: 'wait', id: 'human', document: { text: 'May I deploy?', references: [], attachments: [] } }] }] }, leaf('later')]);
    // A new coordinator each time, as after a daemon restart.
    const run = () => createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
      started.push(params.step.id);
      await params.beforeInputAdmission();
      await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: params.step.id });
      return { kind: 'completed', result: 'done' };
    } }).run({ runId: 'unanswered', definition: authored, inputs: {}, executionTarget, authorization });
    expect(await run()).toMatchObject({ state: 'waiting_for_review' });
    const row = store.list().find(({ blockId, container }) => changed === 'wait' ? blockId === 'human' : container?.kind === 'body')!;
    store.records.set(row.key, { ...row, lifecycle });
    expect(await run()).toMatchObject(changed === 'wait'
      ? { state: 'failed', reason: 'content_unavailable' } : { state: 'waiting_for_review' });
    expect(started).toEqual([]);
  });

  it('keeps a held slot occupied and never activates the capped sibling during park unwind', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const started: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        started.push(params.step.id);
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'session', localInputId: params.step.id });
        return { kind: 'completed', result: 'draft' };
      } });
    const outcome = await coordinator.run({ runId: 'capped', definition: definition([{ kind: 'parallel', id: 'p', maxConcurrent: 1,
      failurePolicy: 'fail_stop', branches: [{ id: 'a', blocks: [leaf('held', true)] }, { id: 'b', blocks: [leaf('other')] }] }]),
      inputs: {}, executionTarget, authorization });
    expect(outcome.state).toBe('waiting_for_review');
    expect(started).toEqual(['held']);
    expect([...store.records.values()].find((row) => row.path.scope.some((part) => part.kind === 'branch' && part.branchId === 'b'))?.lifecycle)
      .toBe('waiting_for_capacity');
    expect([...store.records.values()].some((row) => row.reason?.startsWith('container_fail_stop'))).toBe(false);
  });

  it('keeps a retained Code tool approval in flight while an independent branch waits for review', async () => {
    const { createActionExecutor, ActionsSettingsV1Schema, ApprovalRequestV2Schema } = await import('@happier-dev/protocol');
    const { createBlockingApprovalCoordinator } = await import('@happier-dev/protocol/actions/blockingApprovalCoordinator');
    const { buildWorkflowActionContext } = await import('./workflowActionContext');
    const store = createInMemoryWorkflowCoordinatorStore();
    const approvalReady = deferred<void>();
    const releaseStep = deferred<void>();
    const approvalCoordinator = createBlockingApprovalCoordinator();
    const toolAbort = new AbortController();
    let approval: import('@happier-dev/protocol').ApprovalRequest | null = null;
    let effects = 0;
    const executor = createActionExecutor({
      // Only durable Artifact I/O and the MCP transport are substituted.
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId: 'live-tool' }; },
      approvalsGet: async () => approval,
      approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      approvalsResolveBlockingDecision: args => approvalCoordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const pending = approvalCoordinator.waitForDecision({ ...args, signal: toolAbort.signal });
        args.signal?.addEventListener('abort', () => toolAbort.abort(), { once: true });
        approvalReady.resolve();
        const decision = await pending;
        return { ...decision, request: ApprovalRequestV2Schema.parse(decision.request) };
      },
    });
    const coordinator = createWorkflowCoordinator({ store,
      resolveWorkspace: async () => ({ ok: true, workspace: { ...workspace, directory: process.cwd(), checkoutRootPath: process.cwd() } }),
      executeStep: async params => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'review', localInputId: params.step.id });
        await releaseStep.promise;
        return { kind: 'completed', result: 'review me' };
      },
      action: { executor,
        buildContext: async input => ({ ...buildWorkflowActionContext(input), serverId: 'home', serverIdentityId: 'home',
          runtimeAccountId: 'account', expectedAccountId: 'account',
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['agent'] } }),
        }),
        openCodeModeMcpBroker: async ({ requestApproval }) => ({ bridge: {
          list: async () => ({ tools: [], warnings: [] }),
          describe: async () => undefined,
          call: async (request, signal) => {
            if (!requestApproval || !signal) throw new Error('Expected the retained approval port and its cancellation signal');
            return requestApproval({ source: request.source, toolName: request.toolName, args: request.args, signal,
              execute: async () => { effects++; return { ok: true, result: { ok: true, result: { delivered: true } } }; } });
          },
        } }),
        observeRun: async () => ({ kind: 'outcome_uncertain', code: 'unused' }),
      },
    });
    let settled = false;
    const running = coordinator.run({ runId: 'code-review-live', definition: definition([{ kind: 'parallel', id: 'parallel',
      failurePolicy: 'fail_stop', branches: [
        { id: 'code-branch', blocks: [{ kind: 'code', id: 'tool', code: "const result = await mcp.fixture.echo({}); return { outcome: 'continue', data: result };", input: [] }] },
        { id: 'review-branch', blocks: [leaf('held', true)] },
      ] }]), inputs: {}, executionTarget, authorization,
      origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId: 'account' } } },
    });
    void running.then(() => { settled = true; }, () => { settled = true; });
    try {
      await approvalReady.promise;
      releaseStep.resolve();
      await vi.waitFor(() => expect([...store.records.values()].find(row => row.blockId === 'held')?.lifecycle).toBe('waiting_for_review'));
      // Exercise the real parking decision after the independent branch enters review.
      await coordinator.refreshReviewHolds();
      expect(settled, 'Code Ask lost its Run hold when a sibling entered review').toBe(false);
      expect(toolAbort.signal.aborted).toBe(false);
      expect(approval).toMatchObject({ status: 'open' });
      const decided = await executor.execute('approval.request.decide', { artifactId: 'live-tool', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
      });
      expect(decided.ok, JSON.stringify(decided)).toBe(true);
      const outcome = await running;
      expect(outcome, JSON.stringify({ outcome, invocations: [...store.records.values()].map(row => ({
        blockId: row.blockId, lifecycle: row.lifecycle, result: row.result,
      })) })).toMatchObject({ state: 'waiting_for_review' });
      expect(effects).toBe(1);
      expect([...store.records.values()].find(row => row.blockId === 'tool')).toMatchObject({ lifecycle: 'completed' });
      expect(approval).toMatchObject({ status: 'executed' });
    } finally {
      releaseStep.resolve();
      toolAbort.abort();
      approvalCoordinator.dispose();
      await running.catch(() => undefined);
    }
  });

  it('resolves one hold while an independent dependency remains active without parking', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const slow = deferred<void>();
    const held = deferred<void>();
    const next = deferred<void>();
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }), executeStep: async (params) => {
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: params.step.id, localInputId: params.step.id });
        if (params.step.id === 'slow') await slow.promise;
        if (params.step.id === 'held') held.resolve();
        if (params.step.id === 'next') next.resolve();
        return { kind: 'completed', result: 'value' };
      } });
    const running = coordinator.run({ runId: 'live', definition: definition([{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop',
      branches: [{ id: 'a', blocks: [leaf('held', true), leaf('next')] }, { id: 'b', blocks: [leaf('slow')] }] }]),
      inputs: {}, executionTarget, authorization });
    await held.promise;
    // A macrotask lets the terminal capture commit through the real store.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const row = [...store.records.values()].find((record) => record.blockId === 'held')!;
    expect(row.lifecycle).toBe('waiting_for_review');
    await store.commitFact({ key: row.key, lifecycle: 'completed', review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    await coordinator.refreshReviewHolds();
    await next.promise;
    slow.resolve();
    expect((await running).state).toBe('succeeded');
  });

  it('Wait enters review without preparation, execution or workspace work', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const effects: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => { effects.push('workspace'); return { ok: true, workspace }; },
      prepareStep: async () => { effects.push('prepare'); return {}; },
      executeStep: async () => { effects.push('execute'); return { kind: 'completed', result: 'bad' }; } });
    const outcome = await coordinator.run({ runId: 'wait', definition: definition([{ kind: 'wait', id: 'person',
      document: { text: 'Please continue', references: [], attachments: [] }, result: { kind: 'text' } }]),
      inputs: {}, executionTarget, authorization });
    expect(outcome.state).toBe('waiting_for_review');
    expect(effects).toEqual([]);
    expect([...store.records.values()].find((row) => row.blockId === 'person')).toMatchObject({ lifecycle: 'waiting_for_review' });
  });
});

it('refuses a recovered Workflow tool approval before claiming an effect without its retained invocation', async () => {
  const { createActionExecutor, ApprovalRequestV2Schema } = await import('@happier-dev/protocol');
  const { SESSION_TOOLS_CALL_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } = await import('@/daemon/externalActions/daemonExternalActionTargetResolver');
  const { installAxiosFastifyAdapter } = await import('@/testkit/http/axiosAdapter');
  const { registerAccountHomeHttp } = await import('@/session/actions/widgetApproval.testkit');
  const { default: fastify } = await import('fastify');
  const { onTestFinished } = await import('vitest');
  const home = 'https://retained-restart.example.test';
  const app = fastify();
  registerAccountHomeHttp(app, { accountId: 'requester', serverId: 'home' });
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
  onTestFinished(async () => { restoreHttp(); await app.close(); });
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  const currentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
    credentials, machineId: 'machine-1', serverId: 'home', serverApiUrl: home,
    // Installation identity is an OS boundary; all origin and Account checks remain real.
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine-1', serverIdentityId: 'home' }),
  });
  if (!currentness) throw new Error('fixture_currentness_owner_missing');
  let stored: import('@happier-dev/protocol').ApprovalRequest | null = null;
  const writes: import('@happier-dev/protocol').ApprovalRequest['status'][] = [];
  let effects = 0;
  const context: import('@happier-dev/protocol').ActionExecutorContext = {
    surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
    runtimeAccountId: 'requester', expectedAccountId: 'requester', actionRequestId: 'workflow-tool',
    executionRunTargetMachineId: 'machine-1', executionRunWorkflowRunId: 'workflow-1',
    actionCaller: { kind: 'workflowRun', runId: 'workflow-1',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      authenticatedStarterV1: { requestRef: 'workflow-start', requester: { serverId: 'home', accountId: 'requester' } } },
  };
  const artifactBoundary = {
    approvalsCreate: async ({ request }: Parameters<NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsCreate']>>[0]) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'restart-tool' };
    },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }: Parameters<NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['approvalsUpdate']>>[0]) => {
      writes.push(request.status);
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    },
  };
  const original = createActionExecutor({ ...artifactBoundary,
    // The transport observer exits with the daemon; the durable Artifact remains open.
    approvalsWaitForDecision: async () => { throw new Error('daemon_stopped'); },
  });
  await expect(original.requestApprovalForAdmittedInvocation({ actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
    input: { source: 'fixture', tool: 'echo', args: {} }, context,
    execute: async () => { effects++; return { ok: true, result: { ok: true, result: 'effect' } }; },
  })).rejects.toThrow('daemon_stopped');
  expect(stored).toMatchObject({ status: 'open', approval: { flow: 'blocking' },
    executionOriginV1: { caller: { kind: 'workflowRun', runId: 'workflow-1' } } });
  const recovered = createActionExecutor({ ...artifactBoundary, isApprovalExecutionOriginCurrent: currentness });
  const decided = await recovered.execute('approval.request.decide', { artifactId: 'restart-tool', decision: 'approve' }, {
    surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'requester',
  });
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'failed', execution: {
    ok: false, errorCode: 'approval_origin_unavailable', details: { reason: 'live_invocation_unavailable' }, effectAttempted: false,
  } } });
  expect(stored).toMatchObject({ status: 'failed', execution: {
    ok: false, errorCode: 'approval_origin_unavailable', details: { reason: 'live_invocation_unavailable' }, effectAttempted: false,
  } });
  expect(writes).not.toContain('executing');
  expect(effects).toBe(0);
});
