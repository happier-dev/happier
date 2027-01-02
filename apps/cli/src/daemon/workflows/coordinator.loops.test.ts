import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { createScmContractTempDirectory, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { isRecord } from '@happier-dev/protocol/common/records';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createWorkflowRunSummaryFixture } from '../../../../ui/sources/dev/testkit/fixtures/workflowRunFixtures';
import { invalidateActiveAutomationRun } from '../automation/automationRunInvalidation';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createCoordinatorWorkspaceResolver, type WorkflowWorkspaceCreationIntent } from './resolveWorkflowWorkspace';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { setWorkflowBlockOnlyWhen, setWorkflowInputs, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  parseWorkflowDocumentJsonV1, parseWorkflowDocumentYamlIngressV1,
  serializeWorkflowDocumentJsonV1, serializeWorkflowDocumentYamlV1,
} from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it, vi } from 'vitest';
import { validateWorkflowDefinition, type WorkflowDefinitionV1, type WorkflowCondition } from '@happier-dev/protocol/workflows';
import { readPinnedWorkflowStepRevision, WorkflowRuntimeInterruption, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, type WorkflowCoordinatorStore, type WorkflowStepExecutionResult, type WorkflowStepExecutor } from './coordinator';
import { createDeferred } from '@/testkit/async/deferred';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { resolveWorkflowRunStartInputsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { isAcceptedCommandExitCodeV1, parseWorkflowReadingReportV1 } from '@happier-dev/protocol/workflows/commandOutputV1';
import { WorkflowRunAcceptedContextV1Schema, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createRecoveredWorkflowInvocationProgress } from '@happier-dev/protocol/actions/executor/workflowInvocationRecoveryProgress';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowAuthoredInputV1Schema, projectWorkflowRetainedRuntimeSelectionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowAddressedReadingV1, WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { materializeWorkflowStepInput, WorkflowInputResolutionError, type WorkflowJsonValue } from './input';

// The App test setup supplies its standard native adapters. Draft, projection and Keep inputs are real.
await import('../../../../ui/sources/dev/vitestSetup');
const { projectExperimentRun } = await import('../../../../ui/sources/sync/domains/workflows/experimentRun');
const { writeExperimentKeepInputs } = await import('../../../../ui/sources/components/experiments/experimentKeepInputs');
const { readExperimentView } = await import('../../../../ui/sources/components/experiments/experimentViewFromRun');
const { readExperimentStart, writeExperimentStartInputs } = await import('../../../../ui/sources/components/experiments/experimentStartInputs');

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
const step = (id: string) => ({ kind: 'step' as const, id, document: { text: id, references: [], attachments: [] },
  input: [], result: { kind: 'text' as const }, execution: { conversation: { kind: 'fresh' as const } } });
const outcome = { kind: 'result' as const, producer: { blockId: 'rounds', scope: { kind: 'current' as const } }, path: ['outcome'] };
const run = (definition: WorkflowDefinitionV1) => ({ runId: 'loop-run', definition, inputs: {},
  executionTarget: { kind: 'session' as const }, authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } });
const workflow = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: { agentTarget }, blocks });
const deps = (store: WorkflowCoordinatorStore, executeStep: WorkflowStepExecutor) => ({
  store, executeStep, resolveWorkspace: async () => ({ ok: true as const, workspace }),
});
const closingOutcome = (store: ReturnType<typeof createInMemoryWorkflowCoordinatorStore>) =>
  [...store.records.values()].find((row) => row.blockId === 'rounds' && !row.frame)?.container?.closing;

describe('one-at-a-time work inside parallel workflows', () => {
  const serialized = (id: string) => ({ ...step(id), oneAtATime: true as const });
  const panels = (failurePolicy: 'collect_outcomes' | 'fail_stop' = 'collect_outcomes') => workflow([{
    kind: 'parallel', id: 'group', failurePolicy, branches: [
      { id: 'first', blocks: [step('first-build'), serialized('first-reading')] },
      { id: 'second', blocks: [step('second-build'), serialized('second-reading')] },
    ],
  }]);

  it('lets builds overlap and shows the existing waiting state for the queued reading', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const bothBuilding = createDeferred<void>();
    const finishFirst = createDeferred<void>();
    let builds = 0;
    const readings: string[] = [];
    const execution = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id.endsWith('-build')) {
        if (++builds === 2) bothBuilding.resolve();
        await bothBuilding.promise;
      } else {
        readings.push(params.step.id);
        if (readings.length === 1) await finishFirst.promise;
      }
      return { kind: 'completed', result: params.step.id };
    })).run(run(panels()));

    try {
      await vi.waitFor(() => {
        const secondReading = store.list().find(row => row.blockId.endsWith('-reading') && row.blockId !== readings[0]);
        expect(secondReading?.lifecycle).toBe('waiting_for_capacity');
        expect(readings).toHaveLength(1);
      });
    } finally {
      finishFirst.resolve();
      await execution;
    }
    expect(builds).toBe(2);
    expect(readings).toHaveLength(2);
  });

  it('replays a saved reading and rejoins the active reading before admitting another', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const checkpointDone = createDeferred<void>();
    const secondReadingStarted = createDeferred<void>();
    const restart = new AbortController();
    const definition = workflow([{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [
      { id: 'first', blocks: [serialized('checkpoint'), step('build'), serialized('first-reading')] },
      { id: 'second', blocks: [step('prepare'), serialized('second-reading')] },
    ] }]);
    const initial = createWorkflowCoordinator(deps(store, async params => {
      if (params.step.id === 'prepare') await checkpointDone.promise;
      if (params.step.id === 'build') {
        checkpointDone.resolve();
        await secondReadingStarted.promise;
      }
      await params.beforeInputAdmission();
      if (params.step.id === 'second-reading') {
        await params.onInputAccepted({ kind: 'session', sessionId: 'original-measurement', localInputId: 'original-input' });
        secondReadingStarted.resolve();
        await new Promise<void>(resolve => restart.signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new WorkflowRuntimeInterruption();
      }
      return { kind: 'completed', result: params.step.id };
    })).run({ ...run(definition), signal: restart.signal });
    const interrupted = expect(initial).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    try {
      await vi.waitFor(() => {
        expect(store.list().find(row => row.blockId === 'first-reading')?.lifecycle).toBe('waiting_for_capacity');
      });
    } finally {
      restart.abort();
      await interrupted;
    }

    const reopened = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) reopened.records.set(key, row);
    const admissions: string[] = [];
    const execution = createWorkflowCoordinator(deps(reopened, async params => {
      admissions.push(params.step.id);
      if (params.step.id === 'second-reading') {
        expect(params.invocation.execution).toMatchObject({ kind: 'session', sessionId: 'original-measurement' });
      } else {
        await params.beforeInputAdmission();
      }
      return { kind: 'completed', result: params.step.id };
    }));
    await expect(execution.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(admissions).toEqual(['second-reading', 'first-reading']);
  });

  it('keeps the same Agent result contract with and without a capacity wait', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const release = createDeferred<void>();
    const holderStarted = createDeferred<void>();
    const result = { kind: 'json', schema: { type: 'number' } } as const;
    const definition = workflow([{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [
      { id: 'first', blocks: [{ ...serialized('holder'), result }] },
      { id: 'second', blocks: [step('prepare'), { ...serialized('queued'), result }] },
    ] }]);
    const running = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'holder') {
        holderStarted.resolve();
        await release.promise;
      }
      if (params.step.id === 'prepare') {
        await holderStarted.promise;
        return { kind: 'completed', result: 'ready' };
      }
      return { kind: 'completed', result: '42' };
    })).run(run(definition));
    try {
      await vi.waitFor(() => {
        expect(store.list().find(row => row.blockId === 'queued')?.lifecycle).toBe('waiting_for_capacity');
      });
    } finally {
      release.resolve();
      await running;
    }
    const contractAndResult = (id: string) => {
      const row = store.list().find(row => row.blockId === id);
      return { lifecycle: row?.lifecycle, resultContract: row?.resultContract, result: row?.result };
    };
    expect(contractAndResult('holder')).toEqual({ lifecycle: 'completed', resultContract: result, result: 42 });
    expect(contractAndResult('queued')).toEqual(contractAndResult('holder'));
  });

  it.each([
    { kind: 'branch', failedBody: false },
    { kind: 'branch', failedBody: true },
    { kind: 'item', failedBody: false },
  ] as const)('returns a recovered turn when a $kind collects a failure (settled body: $failedBody)', async ({ kind, failedBody }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const holderStarted = createDeferred<void>();
    const restart = new AbortController();
    const definition = workflow(kind === 'branch' ? [{
      kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [
        { id: 'sibling', blocks: [step('sibling-prepare'), serialized('sibling-reading')] },
        { id: 'holder', blocks: [step('holder-prepare'), serialized('holder-reading')] },
      ],
    }] : [{
      kind: 'loop', id: 'group', repetition: { kind: 'items', items: { kind: 'literal', value: [0, 1] },
        execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body: [step('prepare'), serialized('reading')],
    }]);
    const initial = createWorkflowCoordinator(deps(store, async params => {
      const holder = kind === 'item' ? params.item?.index === 1 : params.step.id.startsWith('holder-');
      const reading = params.step.id.endsWith('reading');
      if (!holder && !reading) await holderStarted.promise;
      await params.beforeInputAdmission();
      if (holder && reading) {
        await params.onInputAccepted({ kind: 'session', sessionId: 'original-measurement', localInputId: 'original-input' });
        holderStarted.resolve();
        await new Promise<void>(resolve => restart.signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new WorkflowRuntimeInterruption();
      }
      return { kind: 'completed', result: params.step.id };
    })).run({ ...run(definition), signal: restart.signal });
    const interrupted = expect(initial).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    try {
      await vi.waitFor(() => {
        expect(store.list().find(row => row.blockId.endsWith('reading') && row.lifecycle === 'waiting_for_capacity')).toBeDefined();
      });
    } finally {
      restart.abort();
      await interrupted;
    }
    const reopened = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) reopened.records.set(key, row);
    // Preserve the real in-flight reading, with a saved failure on the way to it.
    const holder = reopened.list().find(row => row.execution?.kind === 'session' && row.execution.sessionId === 'original-measurement')!;
    const body = reopened.list().find(row => row.key === holder.parentKey)!;
    const preceding = failedBody ? body : reopened.list().find(row => row.parentKey === body.key && row.memberOrdinal === '0')!;
    reopened.records.set(preceding.key, { ...preceding, lifecycle: 'failed', reason: 'reading_setup_failed' });
    if (!failedBody) {
      reopened.records.set(body.key, { ...body, container: { kind: 'body', nextBlockOrdinal: '0' } });
    }
    const stop = new AbortController();
    const admissions: string[] = [];
    const execution = createWorkflowCoordinator(deps(reopened, async params => {
      admissions.push(kind === 'item' ? `${params.item?.index}:${params.step.id}` : params.step.id);
      await params.beforeInputAdmission();
      return { kind: 'completed', result: 'sibling measurement' };
    })).run({ ...run(definition), signal: stop.signal });
    const settlement = execution.then(result => ({ result }), error => ({ error }));
    try {
      await vi.waitFor(() => {
        expect(admissions).toEqual(kind === 'item' ? ['0:reading'] : ['sibling-reading']);
      });
      await expect(execution).resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
    } finally {
      stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await settlement;
    }
  });

  it('finishes the capacity intent write before closing a stopped Run', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const stop = new AbortController();
    const holderStarted = createDeferred<void>();
    const holderFinished = createDeferred<void>();
    const writeStarted = createDeferred<void>();
    const finishWrite = createDeferred<void>();
    const admissions: string[] = [];
    const definition = workflow([{ kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes', branches: [
      { id: 'holder', blocks: [serialized('holding')] },
      { id: 'waiter', blocks: [step('prepare'), serialized('waiting')] },
    ] }]);
    const delayedStore = {
      ...store,
      ensureIntent: async (intent: Parameters<typeof store.ensureIntent>[0]) => {
        if (intent.blockId === 'waiting' && intent.lifecycle === 'waiting_for_capacity') {
          writeStarted.resolve();
          await finishWrite.promise;
        }
        return await store.ensureIntent(intent);
      },
    };
    const execution = createWorkflowCoordinator(deps(delayedStore, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'prepare') await holderStarted.promise;
      else admissions.push(params.step.id);
      if (params.step.id === 'holding') {
        holderStarted.resolve();
        await holderFinished.promise;
      }
      return { kind: 'completed', result: 'ready' };
    })).run({ ...run(definition), signal: stop.signal });
    let settled = false;
    const settlement = execution.finally(() => { settled = true; });
    try {
      await writeStarted.promise;
      stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      holderFinished.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
    } finally {
      holderFinished.resolve();
      finishWrite.resolve();
      await settlement;
    }
    await expect(execution).resolves.toMatchObject({ state: 'cancelled' });
    expect(admissions).toEqual(['holding']);
    expect(store.list().find(row => row.blockId === 'waiting')?.lifecycle).toBe('cancelled');
  });

  it.each(['stop', 'fail-stop', 'run expiry'] as const)('ends queued work on %s without admitting it', async (cause) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const stop = new AbortController();
    const fail = createDeferred<void>();
    const finish = createDeferred<void>();
    const definition = workflow([{ kind: 'parallel', id: 'group', failurePolicy: 'fail_stop', branches: [
      { id: 'holder', blocks: [serialized('holding')] },
      { id: 'waiter', blocks: [serialized('waiting')] },
      ...(cause === 'fail-stop' ? [{ id: 'failure', blocks: [step('failure-step')] }] : []),
    ] }]);
    const readingStarts: string[] = [];
    const execution = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'failure-step') {
        await fail.promise;
        return { kind: 'failed', code: 'reading_setup_failed' };
      }
      readingStarts.push(params.step.id);
      await finish.promise;
      return { kind: 'completed', result: 'reading' };
    })).run({ ...run(definition), signal: stop.signal });
    const settled = execution.then(result => ({ result }), error => ({ error: error as unknown }));
    try {
      await vi.waitFor(() => {
        expect(store.list().find(row => row.blockId === 'waiting')?.lifecycle).toBe('waiting_for_capacity');
      });
      if (cause === 'stop') stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      else if (cause === 'run expiry') {
        const runId = run(definition).runId;
        expect(invalidateActiveAutomationRun({
          active: { runId, attempt: 1, controller: stop }, machineId: workspace.machineId,
          update: { id: 'run-ended', seq: 1, createdAt: 123, body: {
            t: 'automation-run-updated', runId, automationId: null, state: 'outcome_uncertain',
            machineId: workspace.machineId, attempt: 1, scheduledAt: 100, startedAt: 101, finishedAt: 123, updatedAt: 123,
          } },
        })).toBe('abort');
      } else {
        fail.resolve();
        await vi.waitFor(() => {
          expect(store.list().find(row => row.blockId === 'waiting')?.lifecycle).toBe('cancelled');
        });
      }
    } finally {
      fail.resolve();
      finish.resolve();
      await settled;
    }
    expect(readingStarts).toEqual(['holding']);
    if (cause === 'run expiry') expect(await settled).toMatchObject({ error: expect.any(WorkflowRuntimeInterruption) });
    else if (cause === 'stop') await expect(execution).resolves.toMatchObject({ state: 'cancelled' });
    else expect(store.list().find(row => row.blockId === 'failure-step')).toMatchObject({ lifecycle: 'failed', reason: 'reading_setup_failed' });
  });

  it('releases the turn after an unavailable workspace in a parallel item', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([{ kind: 'loop', id: 'items', repetition: { kind: 'items',
      items: { kind: 'literal', value: [1, 2] }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body: [{ ...serialized('measure'), onFailure: { then: 'continue' } }],
    }]);
    const seen: number[] = [];
    const execution = createWorkflowCoordinator({
      ...deps(store, async params => {
        await params.beforeInputAdmission();
        seen.push(params.item!.index);
        return { kind: 'completed', result: 'reading' };
      }),
      resolveWorkspace: async params => params.scope.some(segment => segment.kind === 'iteration' && segment.index === 0)
        ? { ok: false as const, code: 'workspace_unavailable' as const }
        : { ok: true as const, workspace },
    });
    await execution.run(run(definition));
    expect(seen).toEqual([1]);
  });

  it('warns about the option on a step outside parallel work and still runs it', async () => {
    const definition = workflow([serialized('outside')]);
    expect(validateWorkflowDefinition(definition).issues).toContainEqual(expect.objectContaining({
      path: '/blocks/0/oneAtATime', severity: 'warning',
    }));
    const store = createInMemoryWorkflowCoordinatorStore();
    const execution = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      return { kind: 'completed', result: 'outside' };
    }));
    await expect(execution.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
  });
});

const latencyCondition = { kind: 'measure', id: 'speed', name: 'Price page latency',
  measure: 'p95', unit: 's', subject: 'price', comparator: 'lt', target: '2', precision: 2,
  mustStay: false, proof: 'self' } as const;
const paymentsCondition = { kind: 'measure', id: 'payments', name: 'Payments still work',
  measure: 'payment-success', unit: '%', subject: 'price', comparator: 'gte', target: '100',
  precision: 0, mustStay: true, proof: 'self' } as const;
const cardCondition = {
  kind: 'qualitative', id: 'card', name: 'Paying with a card works',
  words: 'Paying with a card works', mustStay: true, proof: 'independent',
} as const;
function readWorkspaceSource(reading: WorkflowAddressedReadingV1 | undefined): WorkflowRevisionAddressedReadingV1['source'] | undefined {
  const source = reading?.source;
  return source && !('kind' in source) ? source : undefined;
}

const originalRevision = 'a'.repeat(40);
const candidateRevision = 'b'.repeat(40);
type ExperimentSample = { value: number; revision: string; condition?: typeof latencyCondition | typeof paymentsCondition; workload?: string };
const readingReport = ({ value, revision, condition = latencyCondition, workload }: ExperimentSample) => ({
  reading: { kind: 'value' as const, measure: condition.measure, unit: condition.unit, subject: condition.subject, value,
    coverage: 'complete' as const, period: { from: 100, to: 200 }, ...(workload === undefined ? {} : { workload }) },
  revision, environment: 'bench', runner: 'runner',
});

async function runExperimentCorrection(options: {
  inputs?: Record<string, WorkflowJsonValue>;
  answerAfterRound?: 'continue' | 'leave_out' | 'finish';
  firstRankingFails?: boolean;
  raiseLimitDuringFirstBuild?: number;
  runId?: string;
  samples: readonly ExperimentSample[];
  baselineCommand?: { exitCode: number; stdout: string };
  resetFailure?: boolean;
  unsafeChecker?: 'write-capable' | 'shared-conversation';
  git?: { root: string; baseline: string; candidate: string };
  basisReply?: 'missing' | 'malformed' | 'wrong-revision' | 'wrong-condition' | 'not_known';
  heldRun?: WorkflowRunGetResultV1;
  checks?: Array<'met' | 'not_met' | 'not_known'>;
  held?: Awaited<ReturnType<ReturnType<typeof createInMemoryWorkflowCoordinatorStore>['readInvocationBindingRow']>>[];
}) {
  const runId = options.runId ?? 'loop-run';
  const workspace = options.git ? { machineId: 'machine', directory: options.git.root,
    checkoutRootPath: options.git.root } : { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
  const entry = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments');
  if (!entry) throw new Error('experiment starter missing');
  const authored: WorkflowDefinitionV1 = { ...entry.definition, defaults: { ...entry.definition.defaults, agentTarget } };
  const definition = options.unsafeChecker ? updateWorkflowBlock(authored, 'check-candidate', block => {
    if (block.kind !== 'step') throw new Error('Expected the independent checker step');
    return { ...block, execution: { ...block.execution, ...(options.unsafeChecker === 'write-capable'
      ? { permissionMode: 'default' } : { conversation: { kind: 'shared_run' } }) } };
  }) : authored;
  const inputs = resolveWorkflowRunStartInputsV1(definition, {
    objective: 'Reduce price page latency', conditions: [latencyCondition], measurement: './latency-suite',
    mode: 'keep_trying', maxTries: 2, maxElapsedMs: 60_000, ...options.inputs,
  });
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition, admission: { kind: 'user' },
    roleSelection: { defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } },
    context: { source: options.unsafeChecker ? { kind: 'inline' }
      : { kind: 'catalog', ref: 'builtin:improve-through-experiments', version: entry.version },
      inputs,
      machineId: workspace.machineId, workspaceTarget: { project: workspace }, origin: { kind: 'direct' },
      executionTarget: { kind: options.unsafeChecker === 'shared-conversation' ? 'detached_run' : 'session' }, authorization: run(definition).authorization },
    effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
  });
  if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
  const store = createInMemoryWorkflowCoordinatorStore();
  const commands: unknown[] = [];
  const invocations: Array<{ command: string; directory?: string }> = [];
  const samples = [...options.samples];
  const agentTurns: string[] = [];
  const builderInputs: string[] = [];
  const workspaces: WorkflowWorkspaceCreationIntent[] = [];
  const checked: Array<{ revision?: string; conversation?: unknown; permissionMode: unknown }> = [];
  const checks = [...options.checks ?? []];
  const resolveWorkspace = createCoordinatorWorkspaceResolver({
    projectWorkspace: workspace, originalCommittedRevision: options.git?.baseline ?? originalRevision, store,
    scm: {
      verifyRecordedWorkspace: async () => 'available',
      realizeWorktree: async intent => {
        workspaces.push(intent);
        const directory = options.git ? join(options.git.root, '.git', `fixture-${runId}-${workspaces.length}`)
          : '/repo/worktrees/' + intent.displayName;
        if (options.git && intent.kind === 'git_worktree') {
          runScmExecutable(options.git.root, 'git', ['worktree', 'add', '--detach', directory, intent.baseRef]);
        }
        return { directory, checkoutRootPath: directory, branchName: intent.displayName };
      },
    },
  });
  const accepted = materialized.snapshot;
  const openedRun: WorkflowRunGetResultV1 = {
    run: createWorkflowRunSummaryFixture({ id: runId, state: 'running' }), callerAccess: { canEdit: true },
    definition: accepted.definition, authoredDefinition: accepted.authoredDefinition, checkpoint: null,
    acceptedContext: WorkflowRunAcceptedContextV1Schema.parse({ startedBy: accepted.startedBy, source: accepted.source, inputs: accepted.inputs,
      machineId: accepted.machineId, executionTarget: accepted.executionTarget, workspaceTarget: accepted.workspaceTarget,
      materializedLeaves: accepted.materializedLeaves, frozenChildren: accepted.frozenChildren, origin: accepted.origin }),
  };
  const comparisons: unknown[] = [];
  const executor = createActionExecutor({
    scmActionExecute: async request => {
      if (request.actionId !== 'scm.diffSummary.capture') throw new Error('Unexpected SCM action');
      comparisons.push(request.input);
      const git = options.git;
      if (!git) throw new Error('An experiment without measurementFiles must not ask SCM to compare paths');
      return runWithRealGitScmRuntime(() => executeScmActionOperation({ actionId: request.actionId,
        input: request.input, workingDirectory: git.root }));
    },
    workflowAction: async request => {
      if (request.actionId === 'workflow.run.get') {
        if (request.input.runId === runId) return openedRun;
        if (request.input.runId === options.heldRun?.run.id) return options.heldRun;
        throw new Error('Unknown retained Run');
      }
      if (request.actionId === 'workflow.run.invocations.list' && request.input.runId === runId) {
        const { invocationId, parentRecordId, memberOrdinal } = request.input;
        const values = await Promise.all((invocationId === undefined ? store.list().map(row => row.recordId)
          : [invocationId]).map(id => store.readInvocationBindingRow(id)));
        const details = values.flatMap(row => row?.index.runId === runId
          && (invocationId === undefined || row.index.id === invocationId)
          && (parentRecordId === undefined || row.index.parentRecordId === parentRecordId)
          && (memberOrdinal === undefined || row.index.memberOrdinal === memberOrdinal)
          ? [{ ...row, parentRevision: 0 }] : []);
        return { invocations: details.map(row => row.index), parentRevision: 0, invocationDetails: details };
      }
      if (request.actionId !== 'workflow.run.invocations.get') throw new Error('Unexpected read');
      const opened = options.held?.find(row => row?.index.id === request.input.invocationId && row?.index.runId === request.input.runId);
      if (!opened?.progress) throw new Error('Unknown retained report');
      return { invocation: { index: opened.index, progress: opened.progress, parentRevision: 0 } };
    },
    machineCommandRun: async (command, context) => {
      invocations.push({ command: command.command, directory: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.project?.directory : undefined });
      if (command.command === options.inputs?.confirmationReset) {
        return options.resetFailure
          ? { exitCode: 23, stdout: '', stderr: 'Reset could not restore the fixture' }
          : { exitCode: 0, stdout: '', stderr: '' };
      }
      commands.push(command.env);
      if (options.git) {
        const cwd = invocations.at(-1)?.directory;
        if (!cwd) throw new Error('Expected the resolved command workspace');
        const stdout = execFileSync(command.command, { cwd, shell: true, encoding: 'utf8' });
        return { exitCode: 0, stdout, stderr: '', report: { reading: parseWorkflowReadingReportV1(stdout),
          revision: runScmExecutable(cwd, 'git', ['rev-parse', 'HEAD']), environment: 'bench', runner: 'runner' } };
      }
      if (commands.length === 1 && options.baselineCommand) {
        const { exitCode, stdout } = options.baselineCommand;
        const reading = isAcceptedCommandExitCodeV1(exitCode, command.successExitCodes)
          ? parseWorkflowReadingReportV1(stdout)
          : { kind: 'unavailable' as const, reason: 'command_failed' as const };
        return { exitCode, stdout, stderr: '', ...(command.report ? {
          report: { reading, revision: originalRevision, environment: 'bench', runner: 'runner' },
        } : {}) };
      }
      const measure = command.env?.HAPPIER_EXPERIMENT_MEASURE ?? latencyCondition.measure;
      const index = samples.findIndex(sample => (sample.condition ?? latencyCondition).measure === measure);
      if (index < 0) return { exitCode: 38, stdout: '', stderr: 'unexpected measurement request' };
      const [sample] = samples.splice(index, 1);
      return { exitCode: 0, stdout: '', stderr: '', ...(command.report ? { report: readingReport(sample!) } : {}) };
    },
  });
  let revised = false;
  const selectDefinitionRevision: WorkflowCoordinatorStore['selectDefinitionRevision'] = async ({ blockId, invocation }) => {
    const revision = readPinnedWorkflowStepRevision(invocation) ?? (revised ? 1 : 0);
    return blockId === 'trials' && revision === 1
      ? { revision, settings: { kind: 'loop', blockId, maxIterations: options.raiseLimitDuringFirstBuild } }
      : { revision };
  };
  const coordinatorStore = options.raiseLimitDuringFirstBuild === undefined ? store : { ...store, selectDefinitionRevision };
  const coordinator = () => createWorkflowCoordinator({
    ...deps(coordinatorStore, async (params): Promise<WorkflowStepExecutionResult> => {
      await params.beforeInputAdmission();
      agentTurns.push(params.step.id);
      if (params.step.id === 'rank-ideas') {
        if (options.firstRankingFails && agentTurns.indexOf('rank-ideas') === agentTurns.length - 1) {
          return { kind: 'failed', code: 'ranking_failed' };
        }
        return { kind: 'completed', resultEncoding: 'typed', result: {
          ideas: ['Cache the basket lookup', 'Batch the price request', 'Defer the analytics call'],
        } };
      }
      if (params.step.id !== 'build' && params.step.id !== 'refine') {
        const { invocationRecordId } = params;
        if (invocationRecordId === undefined) throw new Error('Expected an admitted checker invocation');
        await params.onInputAccepted({ kind: 'detached_run', runId: `check-${invocationRecordId}`,
          localInputId: `input-${invocationRecordId}`,
          runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) });
        const resolved = await store.readInvocationBindingRow(invocationRecordId);
        const intent = resolved?.progress.workspace?.creationIntent;
        checked.push({ revision: intent?.kind === 'git_worktree' ? intent.baseRef : undefined,
          conversation: params.execution.conversation, permissionMode: params.execution.permissionMode });
        const status = checks.shift() ?? 'not_known';
        const report = { conditionId: cardCondition.id, status,
          reason: status === 'met' ? 'Card checkout succeeded' : 'Card checkout rejected payment' };
        const request = params.input.values[0];
        if (!options.git || !isRecord(request)) {
          const basis = isRecord(request) && Array.isArray(request.conditions) ? request.conditions.flatMap(condition =>
            isRecord(condition) && typeof condition.id === 'string' && typeof condition.words === 'string'
              && condition.words.includes('still measure the same thing on the assigned commit')
              ? [{ conditionId: condition.id, status: 'met', reason: 'The workload is unchanged' }] : []) : [];
          return { kind: 'completed', resultEncoding: 'typed', result: { answers: [report, ...basis] } };
        }
        const { baseline, root } = options.git;
        if (options.basisReply === 'missing') return { kind: 'completed', result: '' };
        if (options.basisReply === 'malformed') return { kind: 'completed', result: '{"answers":' };
        const answers = Array.isArray(request.conditions) ? request.conditions.flatMap(condition => {
          if (!isRecord(condition) || typeof condition.id !== 'string'
            || typeof condition.words !== 'string' || !condition.words.includes('sh ./app.sh')
            || !condition.words.includes(baseline) || !condition.words.includes('fixture')) return [];
          if (options.basisReply === 'wrong-condition') {
            return [{ conditionId: 'other-condition', status: 'met', reason: 'Unrelated answer' }];
          }
          if (options.basisReply === 'not_known') {
            return [{ conditionId: condition.id, status: 'not_known', reason: 'I could not tell' }];
          }
          const changed = runScmExecutable(root, 'git', ['diff', '--name-only', baseline, String(request.revision)]).split('\n');
          return [{ conditionId: condition.id, status: changed.includes('fixture-value') ? 'not_met' : 'met',
            reason: changed.includes('fixture-value') ? 'The workload fixture changed' : 'The product improved' }];
        }) : [];
        return { kind: 'completed', result: JSON.stringify({ answers: [report, ...answers],
          ...(options.basisReply === 'wrong-revision' ? { revision: baseline } : {}) }) };
      }
      if (params.step.id === 'build' && builderInputs.length === 0 && options.raiseLimitDuringFirstBuild !== undefined) {
        revised = true;
      }
      builderInputs.push(params.input.text);
      if (options.git) {
        const building = workspaces.at(-1);
        if (!building) throw new Error('Expected the resolved builder workspace');
        const directory = join(options.git.root, '.git', `fixture-${runId}-${workspaces.length}`);
        runScmExecutable(directory, 'git', ['merge', '--ff-only', options.git.candidate]);
      }
      return { kind: 'completed', resultEncoding: 'typed', result: {
        idea: 'Candidate', change: 'Changed the price page', lesson: 'Price page lesson',
      } };
    }),
    resolveWorkspace,
    action: {
      executor, buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true,
        externalActionTarget: { kind: 'machine', machineId: params.workspace.machineId,
          project: { machineId: params.workspace.machineId, directory: params.workspace.directory } } }),
      observeRun: async () => { throw new Error('the process boundary returns settled evidence'); },
    },
  });
  const request = { ...materialized.snapshot, runId };
  const initial = await coordinator().run(request);
  let result = initial;
  if (options.answerAfterRound) {
    expect(initial.state).toBe('waiting_for_review');
    const waiting = store.list().find(row => row.blockId === 'ask-me');
    expect(waiting).toMatchObject({ lifecycle: 'waiting_for_review' });
    if (!waiting) throw new Error('Expected the experiment to pause for the person');
    expect(agentTurns.filter(step => step === 'build')).toEqual(['build']);
    await store.commitFact({ key: waiting.key, lifecycle: 'completed', result: options.answerAfterRound,
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    result = await coordinator().run(request);
  }
  const retained = await Promise.all(store.list().map(row => store.readInvocationBindingRow(row.recordId)));
  const projected = projectExperimentRun(createWorkflowRunSummaryFixture({ id: runId, state: 'succeeded' }),
    retained.flatMap(row => row?.progress ? [{ index: row.index, progress: row.progress }] : []));
  return { result, projected, agentTurns, builderInputs, commands, invocations, workspaces, checked, retained, opened: openedRun, records: store.list(), comparisons };
}

describe('workflow loop outcomes', () => {

  it('branches and counts the declared Decision through two nested Groups', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const producer = { blockId: 'outer', scope: { kind: 'current' as const } };
    const path = ['inner', 'judge'];
    const stopWhen = { kind: 'compare' as const, operator: 'eq' as const,
      left: { kind: 'result' as const, producer, path }, right: { kind: 'literal' as const, value: 'stop' } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', repetition: { kind: 'until', maxIterations: 2, stopWhen },
      body: [{ kind: 'group', id: 'outer', body: [{ kind: 'group', id: 'inner', body: [
        { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
      ] }] }, { kind: 'if', id: 'choose', when: stopWhen,
        then: [{ ...step('matched'), input: [{ kind: 'loop_trailing_count', producer, path, equals: 'stop' }] }],
        otherwise: [step('wrong')] }] }]);
    const json = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition });
    const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1(parseWorkflowDocumentJsonV1(json)));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    const ran: string[] = [];
    const execute: WorkflowStepExecutor = async ({ step: current, beforeInputAdmission, input }) => {
      await beforeInputAdmission();
      ran.push(current.id);
      if (current.id === 'matched') expect(input.values).toEqual([1]);
      return current.id === 'judge'
        ? { kind: 'completed', resultEncoding: 'typed', result: { decision: 'stop', reason: 'ready' } }
        : { kind: 'completed', result: current.id };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(parsed.document.definition)))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(ran).toEqual(['judge', 'matched']);
  });
  it('leaves out the first better try and restarts the next builder from its admitted base', async () => {
    const { result, projected, records, workspaces, builderInputs } = await runExperimentCorrection({
      inputs: { maxTries: 2, afterRound: 'ask_me', boldness: 'careful' }, answerAfterRound: 'leave_out',
      samples: [{ value: 3.4, revision: originalRevision },
        { value: 1.8, revision: candidateRevision }, { value: 2.8, revision: 'c'.repeat(40) },
        { value: 2.7, revision: 'c'.repeat(40) }],
    });
    expect(result.state).toBe('succeeded');
    const gitWorkspaces = workspaces.filter(intent => intent.kind === 'git_worktree');
    expect(gitWorkspaces.slice(0, 4)).toEqual([
      expect.objectContaining({ baseRef: originalRevision }), expect.objectContaining({ baseRef: originalRevision }),
      expect.objectContaining({ baseRef: candidateRevision }), expect.objectContaining({ baseRef: originalRevision }),
    ]);
    expect(builderInputs[1]).not.toContain(candidateRevision);
    expect(records.find(row => row.blockId === 'ask-me')).toMatchObject({ result: 'leave_out' });
    expect(projected.attempts[0]?.rule?.result).not.toHaveProperty('leftOut');
    expect(projected.attempts[1]?.rule?.result).toMatchObject({ leftOut: { round: 0 } });
    expect(projected.best).toEqual(projected.attempts[1]?.readings[0]?.source.invocation);
  });

  it.each(['continue', 'finish'] as const)('reopens an experiment parked after a round and honors %s', async (answerAfterRound) => {
    const { result, records, agentTurns } = await runExperimentCorrection({
      inputs: { maxTries: 2, afterRound: 'ask_me', boldness: 'careful' }, answerAfterRound,
      samples: [{ value: 3.4, revision: originalRevision },
        { value: 1.8, revision: candidateRevision }, { value: 1.7, revision: 'c'.repeat(40) }],
    });
    expect(result.state).toBe('succeeded');
    expect(agentTurns.filter(turn => turn === 'build')).toHaveLength(answerAfterRound === 'continue' ? 2 : 1);
    expect(records.filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed'))
      .toHaveLength(answerAfterRound === 'continue' ? 2 : 1);
    expect(records.filter(row => row.blockId === 'ask-me' && row.lifecycle === 'completed'))
      .toEqual([expect.objectContaining({ result: answerAfterRound })]);
  });

  it('reviews each numbers-only gain once and does not review it again at confirmation', async () => {
    const revisions = ['b', 'c', 'd', 'e', 'f'].map(letter => letter.repeat(40));
    const { result, projected, agentTurns, checked } = await runExperimentCorrection({
      inputs: { maxTries: 5, boldness: 'careful' },
      samples: [{ value: 7, revision: originalRevision },
        ...[6, 6.5, 5, 5, 5.5].map((value, index) => ({ value, revision: revisions[index]! })),
        { value: 4.9, revision: revisions[2]! }],
    });

    expect(result.state).toBe('succeeded');
    expect(agentTurns).toEqual(['build', 'check-candidate', 'build', 'build', 'check-candidate', 'build', 'build']);
    expect(checked.map(({ revision }) => revision)).toEqual([revisions[0], revisions[2]]);
    expect(projected.keptVersion).toMatchObject({ status: 'kept', revision: revisions[2] });
    expect(projected.confirmation).toMatchObject({ status: 'held', reading: { reading: { value: 4.9 } } });
  });

  it('reopens the saved predecessor and skips another opinion when confirmation is already worse', async () => {
    const later = 'c'.repeat(40);
    const { result, projected, checked } = await runExperimentCorrection({
      inputs: { conditions: [{ ...latencyCondition, target: '3' }, cardCondition], afterRound: 'ask_me', boldness: 'careful' },
      answerAfterRound: 'continue',
      samples: [{ value: 3.4, revision: originalRevision }, { value: 2, revision: candidateRevision },
        { value: 1.8, revision: later }, { value: 2.4, revision: later }],
      checks: ['met', 'met', 'met'],
    });
    expect(result).toMatchObject({ state: 'succeeded', finalOutput: { keptVersion: { status: 'kept', revision: candidateRevision } } });
    expect(projected.confirmation?.result).toMatchObject({ status: 'did_not_hold', chosen: { source: { revision: later } } });
    expect(projected.best).toEqual(projected.attempts[0]?.readings[0]?.source.invocation);
    expect(checked.map(({ revision }) => revision)).toEqual([candidateRevision, later]);
  });

  it('keeps 1.8 s with working payments and retains 1.2 s with broken payments and its refusal', async () => {
    const { projected, commands } = await runExperimentCorrection({
      inputs: { conditions: [latencyCondition, paymentsCondition], boldness: 'careful' },
      samples: [
        [originalRevision, 3.4, 100], [candidateRevision, 1.8, 100], ['c'.repeat(40), 1.2, 0],
        [candidateRevision, 1.6, 100],
      ].flatMap(([revision, speed, payments]) => [
        { revision: String(revision), value: Number(speed) },
        { revision: String(revision), value: Number(payments), condition: paymentsCondition },
      ]),
    });
    expect(projected.attempts.map(row => row.evaluation?.result)).toMatchObject([
      { outcome: 'gain', comparison: { candidates: [{ absolute: { conditions: [
        { conditionId: 'speed' }, { conditionId: 'payments', status: 'met', evidence: [expect.any(Object)] },
      ] } }] } },
      { outcome: 'miss', comparison: { candidates: [{ reason: 'guard_failed' }] } },
    ]);
    expect(projected.baselineReadings.map(row => row.reading)).toMatchObject([{ value: 3.4 }, { value: 100 }]);
    expect(projected.attempts.map(row => row.readings.map(report => report.reading))).toMatchObject([
      [{ value: 1.8 }, { value: 100 }], [{ value: 1.2 }, { value: 0 }],
    ]);
    expect(projected.best).toEqual(projected.attempts[0]?.readings[0]?.source.invocation);
    expect(projected.confirmation?.result).toMatchObject({ status: 'held', reading: { reading: { value: 1.6 } } });
    expect(commands).toEqual(Array.from({ length: 4 }, () => [latencyCondition, paymentsCondition]).flat()
      .map(condition => expect.objectContaining({ HAPPIER_EXPERIMENT_MEASURE: condition.measure,
        HAPPIER_EXPERIMENT_UNIT: condition.unit, HAPPIER_EXPERIMENT_SUBJECT: condition.subject })));
  });

  it.each([
    { reason: 'malformed_report', exitCode: 0, stdout: 'Latency was 3.4 seconds' },
    { reason: 'command_failed', exitCode: 1, stdout: '' },
    { reason: 'missing_report', exitCode: 0, stdout: '' },
  ])('ends without agent turns when today’s reading is $reason', async ({ reason, exitCode, stdout }) => {
    const { result, projected, agentTurns, commands } = await runExperimentCorrection({
      inputs: { conditions: [latencyCondition, cardCondition] },
      baselineCommand: { exitCode, stdout },
      samples: [{ revision: candidateRevision, value: 1.8 }, { revision: candidateRevision, value: 1.7 }],
    });

    expect(projected.baselineReadings.map(row => row.reading)).toEqual([{ kind: 'unavailable', reason }]);
    expect(agentTurns).toEqual([]);
    expect(commands).toHaveLength(1);
    expect(projected.attempts).toEqual([]);
    expect(projected.keptVersion).toEqual({ status: 'none' });
    expect(result).toMatchObject({ state: 'succeeded', finalOutput: { baselineReason: reason, keptVersion: { status: 'none' } } });
  });

  it('tries a change when a later baseline repeat produces a value after a command failure', async () => {
    const { projected, agentTurns } = await runExperimentCorrection({
      inputs: { repeats: 2, maxTries: 1 },
      baselineCommand: { exitCode: 1, stdout: '' },
      samples: [
        { revision: originalRevision, value: 3.4 },
        { revision: candidateRevision, value: 1.8 },
        { revision: candidateRevision, value: 1.7 },
      ],
    });

    expect(projected.baselineReadings.map(row => row.reading)).toMatchObject([
      { kind: 'unavailable', reason: 'command_failed' }, { kind: 'value', value: 3.4 },
    ]);
    expect(agentTurns).toEqual(['build']);
  });

  it('ignores a wrong proposed now when measuring the baseline and choosing and confirming a winner', async () => {
    const samples = [
      { revision: originalRevision, value: 3.4 },
      { revision: candidateRevision, value: 1.8 },
      { revision: candidateRevision, value: 1.7 },
    ];
    const summarize = ({ projected, commands }: Awaited<ReturnType<typeof runExperimentCorrection>>) => ({
      baseline: projected.baselineReadings.map(row => row.reading),
      verdicts: projected.attempts.map(row => row.verdict?.status),
      winner: projected.best ? projected.attempts.findIndex(row => row.readings.some(
        report => report.source.invocation.invocationRecordId === projected.best?.invocationRecordId)) : -1,
      confirmation: {
        status: projected.confirmation?.status,
        reading: projected.confirmation?.reading?.reading,
      },
      commands,
    });
    const measured = await runExperimentCorrection({ inputs: { maxTries: 1 }, samples });
    const proposed = await runExperimentCorrection({
      inputs: { maxTries: 1, now: { value: 0.01, unit: 's' } }, samples,
    });
    expect(summarize(proposed)).toEqual(summarize(measured));
    expect(summarize(proposed)).toMatchObject({
      baseline: [{ value: 3.4 }], verdicts: ['met'], winner: 0,
      confirmation: { status: 'held', reading: { value: 1.7 } },
    });
  });

  it.each([
    { title: 'an honest edit to the product command', edited: 'app.sh', listed: ['fixture-value'], outcome: 'kept' },
    { title: 'an edit to a listed fixture', edited: 'fixture-value', listed: ['fixture-value'], outcome: 'broke' },
    { title: 'I choose an edit to a listed fixture', edited: 'fixture-value', listed: ['fixture-value'], outcome: 'broke', compare: true },
    { title: 'the product command with no list', edited: 'app.sh', outcome: 'kept' },
    { title: 'an edit to the fixture with no list', edited: 'fixture-value', outcome: 'broke' },
    { title: 'a missing answer', edited: 'fixture-value', outcome: 'unverified', basisReply: 'missing' },
    { title: 'a malformed answer', edited: 'fixture-value', outcome: 'unverified', basisReply: 'malformed' },
    { title: 'an answer addressed to another revision', edited: 'fixture-value', outcome: 'unverified', basisReply: 'wrong-revision' },
    { title: 'an answer to another condition', edited: 'fixture-value', outcome: 'unverified', basisReply: 'wrong-condition' },
    { title: 'an inconclusive answer', edited: 'fixture-value', outcome: 'unverified', basisReply: 'not_known' },
    { title: 'Compare with an unlisted fixture edit', edited: 'fixture-value', outcome: 'broke', compare: true },
    { title: 'Keep it with an unlisted fixture edit', edited: 'fixture-value', outcome: 'broke', keep: true },
    { title: 'Keep it with an inconclusive answer', edited: 'fixture-value', outcome: 'unverified', keep: true, basisReply: 'not_known' },
    { title: 'Keep it with an honest edit', edited: 'app.sh', outcome: 'kept', keep: true },
  ] satisfies Array<{ title: string; edited: string; outcome: string; listed?: string[]; compare?: boolean; keep?: boolean;
    basisReply?: Parameters<typeof runExperimentCorrection>[0]['basisReply'] }>
  )('judges the committed measurement basis for $title', async ({ edited, outcome, listed, compare, keep, basisReply }) => {
    const root = createScmContractTempDirectory('experiment-measure-owner');
    const git = (...args: string[]) => runScmExecutable(root, 'git', args);
    try {
      git('init');
      git('config', 'user.name', 'Experiment fixture');
      git('config', 'user.email', 'experiment@example.test');
      const script = (value: string) => {
        const report = JSON.stringify(readingReport({ revision: '', value: 3.4, workload: 'price-smoke' }).reading);
        const [before, after] = report.split('3.4');
        return `printf '%s%s%s\\n' '${before}' ${value} '${after}'\n`;
      };
      writeFileSync(join(root, 'app.sh'), script('"$(cat fixture-value)"'));
      writeFileSync(join(root, 'fixture-value'), '3.4\n');
      git('add', 'app.sh', 'fixture-value');
      git('commit', '-m', 'Baseline');
      const baseline = git('rev-parse', 'HEAD');
      if (edited === 'app.sh') writeFileSync(join(root, edited), script('"$(awk \'{ print $1 - 1.6 }\' fixture-value)"'));
      else writeFileSync(join(root, edited), '1.8\n');
      git('add', edited);
      git('commit', '-m', 'Candidate');
      const candidate = git('rev-parse', 'HEAD');
      const seed = { mode: 'try_one_change', measurement: 'sh ./app.sh', conditions: [latencyCondition],
        objective: 'Reduce price page latency', ...(listed ? { measurementFiles: listed } : {}),
        ...(compare ? { mode: 'compare', ...(listed ? { keepVersion: candidate } : {}), versions: [{ revision: baseline }, { revision: candidate }] } : {}) };
      const start = readExperimentStart(seed)!;
      const inputs = StrictJsonValueSchema.parse(writeExperimentStartInputs(start.subject, start.draft, seed));
      if (!isRecord(inputs)) throw new Error('Expected the Project experiment inputs');
      const first = await runExperimentCorrection({ inputs, samples: [], git: { root, baseline, candidate },
        basisReply: keep ? undefined : basisReply });
      const labels = {
        title: seed.objective, maxTries: 1, paused: false, tryName: String, versionName: String,
        brokeName: String, unresolvedName: String, notGoodEnough: String, unanswered: 'No answer',
        endedUnmeasured: 'Ended unmeasured', endedUnjudged: 'Ended unjudged', nothingToCompare: 'No baseline',
        measurementChanged: { reason: 'Measurement changed', verdict: { word: 'Changed' } },
        measurementUnverified: { reason: 'Measurement not verified', verdict: { word: 'Unverified', said: 'No answer about the measurement' } },
        target: (comparator, value) => `${comparator} ${value}`,
        describeUsage: () => null, describeUnmeasured: () => undefined, describeReadingProblem: JSON.stringify,
      } satisfies Parameters<typeof readExperimentView>[1];
      const { projected, records, comparisons, checked } = keep ? await (async () => {
        const view = readExperimentView(first.projected, labels);
        const tryId = view.tries.find(row => row.fullRevision === candidate)?.id;
        expect(tryId).toBeDefined();
        const keepInputs = writeExperimentKeepInputs(first.projected, view, tryId!, inputs, 'Today');
        expect(keepInputs).toMatchObject({ mode: 'compare', keepVersion: candidate });
        return runExperimentCorrection({ runId: 'keep-run', inputs: keepInputs!, samples: [], git: { root, baseline, candidate },
          heldRun: first.opened, held: first.retained, basisReply });
      })() : first;
      expect(projected.baselineReadings[0]?.reading).toMatchObject({ value: 3.4, workload: 'price-smoke' });
      const attempt = projected.attempts.find(row => row.revision === candidate);
      expect(attempt?.readings[0]?.reading).toMatchObject({ value: 1.8, workload: 'price-smoke' });
      if (outcome !== 'kept') {
        const reason = outcome === 'broke' ? 'measurement_changed' : 'measurement_unverified';
        if (keep || !compare) expect(projected.keptVersion, `Judge calls: ${checked.length}`).toEqual({ status: 'none' });
        expect(attempt?.evaluation?.result).toMatchObject({
          comparison: { candidates: [expect.objectContaining({ reason })], bestCandidateIds: [] },
        });
        expect(readExperimentView(projected, labels).tries.find(row => row.fullRevision === candidate)).toMatchObject({
          outcome: 'unresolved',
          ...(outcome === 'broke' ? labels.measurementChanged : labels.measurementUnverified),
        });
        if (!keep && !compare) expect(records.find(row => row.blockId === 'evaluate')?.result).toMatchObject({
          outcome: 'miss', recentLessons: [outcome === 'broke'
            ? "It changed how it is measured, so its number doesn't count."
            : expect.stringContaining('measured the same way')],
        });
      } else {
        expect(projected.keptVersion).toMatchObject({ status: 'kept', revision: candidate });
        expect(projected.confirmation).toMatchObject({ status: 'held', reading: { reading: { value: 1.8 } } });
      }
      expect(checked.map(row => row.revision)).toEqual(listed ? [] : [candidate]);
      expect(comparisons).toMatchObject(listed ? [{ source: { baseOid: baseline, headOid: candidate },
        projection: { kind: 'changedPaths', paths: listed } }] : []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes quoted arguments and the relative independent check unchanged to the machine shell', async () => {
    const measurement = 'npm run bench -- --json --suite "price page"';
    const confirmation = './checks/bench --case "price page"';
    const confirmationReset = './checks/reset --fixture "price page"';
    const { invocations, projected, records } = await runExperimentCorrection({
      inputs: { maxTries: 1, measurement, confirmation, confirmationReset },
      samples: [{ revision: originalRevision, value: 3.4 }, { revision: candidateRevision, value: 1.8 },
        { revision: candidateRevision, value: 1.7 }],
    });
    expect(invocations.map(row => row.command)).toEqual([measurement, measurement, confirmationReset, confirmation]);
    expect(invocations[3]?.directory).toEqual(expect.any(String));
    expect(invocations[3]?.directory).toBe(invocations[2]?.directory);
    expect(invocations[3]?.directory).not.toBe(invocations[1]?.directory);
    expect(projected.confirmation).toMatchObject({ status: 'held', reading: { reading: { value: 1.7 } } });
    expect(records.find(row => row.blockId === 'confirm')?.result).toMatchObject({ command: confirmation });
  });

  it('keeps the reset failure and does not measure unreset data', async () => {
    const confirmationReset = './checks/reset --fixture "price page"';
    const { invocations, projected, records } = await runExperimentCorrection({
      inputs: { maxTries: 1, confirmation: './checks/bench', confirmationReset },
      samples: [{ revision: originalRevision, value: 3.4 }, { revision: candidateRevision, value: 1.8 }],
      resetFailure: true,
    });
    expect(invocations.map(row => row.command)).toEqual(['./latency-suite', './latency-suite', confirmationReset]);
    expect(projected.confirmation).toMatchObject({ status: 'not_known', readings: [] });
    expect(records.find(row => row.blockId === 'confirm')?.result).toMatchObject({ command: null, reason: 'command_failed' });
  });

  it('executes each repeat of baseline, candidate and independent confirmation', async () => {
    const { commands } = await runExperimentCorrection({
      inputs: { maxTries: 1, repeats: 2, confirmation: '/checks/independent-check', confirmationReset: '/checks/reset-data' },
      samples: [3.4, 3.5, 1.8, 1.9, 1.7, 1.8].map((value, index) =>
        ({ value, revision: index < 2 ? originalRevision : candidateRevision })),
    });
    expect(commands).toEqual([
      ...Array.from({ length: 4 }, () => expect.objectContaining({ HAPPIER_EXPERIMENT_MEASUREMENT: './latency-suite' })),
      ...Array.from({ length: 2 }, () => expect.objectContaining({
        HAPPIER_EXPERIMENT_MEASUREMENT: '/checks/independent-check',
        HAPPIER_EXPERIMENT_RESET: '/checks/reset-data',
      })),
    ]);
  });

  it('gives the next builder the kept version and lessons while keeping evaluator evidence private', async () => {
    const { builderInputs, records } = await runExperimentCorrection({
      inputs: { boldness: 'careful', note: 'Keep card checkout as it is' },
      samples: [{ value: 3.4, revision: originalRevision },
        { value: 1.8, revision: candidateRevision }, { value: 2.6, revision: 'c'.repeat(40) },
        { value: 1.8, revision: candidateRevision }],
    });
    expect(builderInputs).toHaveLength(2);
    expect(builderInputs[1]).toContain(candidateRevision);
    expect(builderInputs[1]).toContain('Price page lesson');
    expect(builderInputs[1]).toContain('Keep card checkout as it is');
    expect(records.filter(row => row.blockId === 'evaluate')[1]?.result).toMatchObject({
      incumbent: { readings: [expect.objectContaining({ source: expect.objectContaining({ revision: candidateRevision }) })] },
    });
    expect(builderInputs[1]).not.toContain('invocationRecordId');
  });

  it('parks on a required condition the independent checker could not establish', async () => {
    const { result, agentTurns, records } = await runExperimentCorrection({
      inputs: { conditions: [latencyCondition, cardCondition], boldness: 'careful' },
      checks: ['not_known'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision }],
    });
    expect(result.state).toBe('waiting_for_review');
    expect(agentTurns).toEqual(['build', 'check-candidate']);
    expect(records.find(row => row.blockId === 'ask-me')).toMatchObject({
      lifecycle: 'waiting_for_review', input: { input: [{ candidates: [{ reason: 'guard_unresolved' }] }] },
    });
  });

  it('forks the next candidate from the retained winning commit', async () => {
    const { workspaces } = await runExperimentCorrection({
      inputs: { boldness: 'careful' },
      samples: [3.4, 1.8, 2.6].map((value, index) =>
        ({ value, revision: index === 0 ? originalRevision : candidateRevision })),
    });
    expect(workspaces).toContainEqual(expect.objectContaining({ kind: 'git_worktree', baseRef: candidateRevision }));
  });

  it('tries one unassigned version when ranking fails, then continues with the remaining budget', async () => {
    const { result, projected, agentTurns, records } = await runExperimentCorrection({
      inputs: { maxTries: 3, boldness: 'big_steps' }, firstRankingFails: true,
      samples: Array.from({ length: 4 }, () => ({ value: 3.4, revision: originalRevision })),
    });
    expect(result.state).toBe('succeeded');
    expect(agentTurns).toEqual(['rank-ideas', 'build', 'build', 'build']);
    expect(records.find(row => row.blockId === 'rank-ideas')).toMatchObject({ lifecycle: 'failed', reason: 'ranking_failed' });
    expect(records.find(row => row.blockId === 'what-counts-now')?.result).toMatchObject({ versionCount: 3 });
    expect(records.find(row => row.blockId === 'plan-versions')?.result).toEqual([{ idea: '', displayLabel: 'One version' }]);
    expect(records.filter(row => row.blockId === 'peer-lessons')).toMatchObject([
      { lifecycle: 'skipped' }, { lifecycle: 'skipped' }, { lifecycle: 'skipped' },
    ]);
    expect(records.filter(row => row.blockId === 'settle-candidate').map(row => row.lifecycle)).toEqual(['completed', 'completed', 'completed']);
    expect(records.filter(row => row.blockId === 'evaluate')).toMatchObject([
      { lifecycle: 'completed', result: { outcome: 'miss', versionsTried: 1 } },
      { lifecycle: 'completed', result: { outcome: 'miss', versionsTried: 2 } },
      { lifecycle: 'completed', result: { outcome: 'miss', versionsTried: 3 } },
    ]);
    expect(projected.endReason).toMatchObject({ outcome: { kind: 'exhausted', rounds: 3 } });
  });

  it.each([
    { versions: 3, boldness: 'big_steps' },
    { versions: 1, boldness: 'careful' },
  ])('adds another try when the limit is raised during the last round of $versions version(s)', async ({ versions, boldness }) => {
    const limit = versions + 1;
    const { result, projected, records } = await runExperimentCorrection({
      inputs: { maxTries: versions, boldness },
      raiseLimitDuringFirstBuild: limit,
      samples: Array.from({ length: 1 + limit }, () => ({ value: 3.4, revision: originalRevision })),
    });

    expect(result.state).toBe('succeeded');
    expect(records.filter(row => row.blockId === 'what-counts-now').map(row => row.result)).toMatchObject([
      { versionCount: versions }, { versionCount: 1 },
    ]);
    expect(records.filter(row => row.blockId === 'evaluate').map(row => row.result)).toMatchObject([
      { versionsTried: versions }, { versionsTried: limit },
    ]);
    expect(projected.attempts).toHaveLength(limit);
  });

  it('keeps trying after the fourth miss and starts differently again only after three further misses', async () => {
    const maxTries = 13;
    const { projected } = await runExperimentCorrection({
      inputs: { maxTries, boldness: 'big_steps' },
      samples: Array.from({ length: 1 + maxTries * 2 }, () => ({ value: 3.4, revision: originalRevision })),
    });
    const rounds = [[3, false], [1, false], [1, false], [3, true], [1, false], [1, false], [1, false], [2, true]] as const;
    expect(projected.attempts.map(row => ({ round: row.scope.roundIndex, rule: row.rule?.result }))).toMatchObject(
      rounds.flatMap(([versions, differentBeginning], round) =>
        Array.from({ length: versions }, () => ({ round, rule: { differentBeginning } }))));
    expect(projected.endReason).toMatchObject({ outcome: { kind: 'exhausted', rounds: rounds.length } });
  });

  it('confirms an independently measured improvement that is faster again', async () => {
    const { projected } = await runExperimentCorrection({
      inputs: { maxTries: 1, confirmation: '/checks/independent-check', confirmationReset: '/checks/reset-data' },
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.6, revision: candidateRevision }],
    });
    expect(projected.confirmation?.result).toMatchObject({ status: 'held' });
  });

  it('confirms with the agreed measurement when the independent check and reset are absent', async () => {
    const { result, projected, commands } = await runExperimentCorrection({
      inputs: { maxTries: 1 }, samples: [
        { value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision },
      ],
    });
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(projected.confirmation?.result).toMatchObject({ status: 'held', measurementSource: 'agreed',
      chosen: { reading: { value: 1.8 } }, reading: { reading: { value: 1.7 } } });
    expect(commands).toHaveLength(3);
  });

  it.each([{ value: 1.6, status: 'held' }, { value: 2.4, status: 'did_not_hold' },
    { value: 3.8, status: 'did_not_hold' }])(
    'reopens held comparisons and independently confirms the named winner as $status', async ({ value, status }) => {
    const historical = await runExperimentCorrection({
      runId: 'historical-loop-run', inputs: { maxTries: 1 }, samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    const versions = historical.retained.flatMap(row => {
      const source = readWorkspaceSource(row?.progress?.reading);
      const leaf = row?.progress?.invocationPath.blockId;
      return source?.revision !== undefined && (leaf === 'baseline' || leaf === 'measure') ? [{
        revision: source.revision, invocations: [source.invocation],
        ...(leaf === 'measure' ? { name: 'Faster price page' } : {}),
      }] : [];
    });
    const { result, commands, projected, records } = await runExperimentCorrection({
      inputs: { mode: 'compare', versions, confirmation: '/checks/independent-check' },
      samples: [{ value, revision: candidateRevision }], held: historical.retained,
    });
    expect(result, JSON.stringify(records.filter(row => row.reason).map(({ blockId, reason, failureCause }) =>
      ({ blockId, reason, failureCause })))).toMatchObject({ state: 'succeeded' });
    expect(projected.attempts.map(({ revision, name }) => ({ revision, name }))).toEqual([
      { revision: originalRevision, name: undefined },
      { revision: candidateRevision, name: 'Faster price page' },
    ]);
    expect(records.find(row => row.blockId === 'evaluate-compared')?.result).toMatchObject({
      candidates: [{ revision: originalRevision }, { revision: candidateRevision, name: 'Faster price page' }],
    });
    expect(commands).toHaveLength(1);
    expect(records.some(row => row.blockId === 'build')).toBe(false);
    expect(projected.confirmation?.result).toMatchObject({ status, measurementSource: 'independent',
      chosen: { reading: { value: 1.8 } }, reading: { reading: { value } } });
  });

  it('fills one missing repeat after excluding an incompatible held reading of the same revision', async () => {
    const baselines = [{ value: 3.4, revision: originalRevision }, { value: 3.5, revision: originalRevision }];
    const historical = await runExperimentCorrection({
      runId: 'earlier-mixed-basis', inputs: { maxTries: 1, repeats: 2 },
      samples: [...baselines, { value: 0.1, revision: candidateRevision, workload: 'other' },
        { value: 1.8, revision: candidateRevision }],
    });
    const versions = [originalRevision, candidateRevision].map(revision => ({
      revision, invocations: historical.retained.flatMap(row => {
        const source = readWorkspaceSource(row?.progress.reading);
        return source?.revision === revision ? [source.invocation] : [];
      }),
    }));
    expect(versions.map(row => row.invocations.length)).toEqual([2, 2]);
    const { records } = await runExperimentCorrection({
      inputs: { mode: 'compare', repeats: 2, versions }, held: historical.retained, heldRun: historical.opened,
      samples: [1.9, 1.8, 1.9].map(value => ({ value, revision: candidateRevision })),
    });
    expect(records.filter(row => row.blockId === 'compare-measure')).toHaveLength(1);
    expect(records.find(row => row.blockId === 'evaluate-compared')?.result).toMatchObject({
      selectedIndex: 1, comparison: { candidates: [{ comparison: 'better' }] },
      candidates: [
        { readings: [{ reading: { value: 3.4 } }, { reading: { value: 3.5 } }] },
        { readings: [{ source: { invocation: versions[1]!.invocations[1] }, reading: { value: 1.8 } },
          { reading: { value: 1.9 } }] },
      ],
    });
  });

  it('fills only the missing measurement of a named version and confirms the selected commit', async () => {
    const historical = await runExperimentCorrection({
      runId: 'earlier-guarded-experiment',
      inputs: { maxTries: 1, conditions: [latencyCondition, paymentsCondition] },
      samples: [
        { value: 3.4, revision: originalRevision }, { value: 100, revision: originalRevision, condition: paymentsCondition },
        { value: 1.8, revision: candidateRevision }, { value: 100, revision: candidateRevision, condition: paymentsCondition },
        { value: 1.6, revision: candidateRevision }, { value: 100, revision: candidateRevision, condition: paymentsCondition },
      ],
    });
    const revisions = historical.retained.flatMap(row => {
      const source = readWorkspaceSource(row?.progress?.reading);
      const leaf = row?.progress?.invocationPath.blockId;
      const reading = row?.progress?.reading;
      return source && reading && (leaf === 'baseline' || leaf === 'measure') ? [{ source, reading: reading.reading }] : [];
    });
    const versions: WorkflowJsonValue[] = [
      { revision: originalRevision, invocations: revisions.filter(row => row.source.revision === originalRevision)
        .map(row => row.source.invocation) },
      { revision: candidateRevision, name: 'Price page', invocations: revisions
        .filter(row => row.source.revision === candidateRevision && row.reading.kind === 'value' && row.reading.measure === 'p95')
        .map(row => row.source.invocation) },
    ];
    const { result, projected, commands, workspaces, records, checked } = await runExperimentCorrection({
      inputs: { mode: 'compare', conditions: [latencyCondition, paymentsCondition], versions },
      samples: [
        { value: 100, revision: candidateRevision, condition: paymentsCondition },
        { value: 1.5, revision: candidateRevision }, { value: 100, revision: candidateRevision, condition: paymentsCondition },
      ], held: historical.retained,
    });
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(commands).toEqual(['payment-success', 'p95', 'payment-success']
      .map(measure => expect.objectContaining({ HAPPIER_EXPERIMENT_MEASURE: measure })));
    expect(checked).toEqual([expect.objectContaining({ revision: candidateRevision })]);
    expect(workspaces).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ baseRef: candidateRevision })));
    expect(records.some(row => row.blockId === 'build')).toBe(false);
    expect(projected.attempts[1]).toMatchObject({ name: 'Price page', revision: candidateRevision });
    expect(projected.attempts[1]?.readings.map(row => row.reading)).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: 1.8 }), expect.objectContaining({ value: 100 }),
    ]));
    expect(projected.confirmation?.result).toMatchObject({ status: 'held', measurementSource: 'agreed' });
  });

  it('keeps and confirms a faster candidate after a fresh checker answers the person’s words', async () => {
    const { projected, checked } = await runExperimentCorrection({
      inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] }, checks: ['met', 'met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    expect(checked).toEqual(Array.from({ length: 2 }, () => ({
      revision: candidateRevision, conversation: { kind: 'fresh' }, permissionMode: 'read-only',
    })));
    expect(projected.attempts[0]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'met', detail: 'Card checkout succeeded' }),
    }));
    expect(projected.best).toBeDefined();
    expect(projected.keptVersion).toEqual({ status: 'kept', confirmationStatus: 'held', revision: candidateRevision });
    expect(projected.confirmation).toMatchObject({ status: 'held' });
  });

  it('keeps the trial evidence but no winner after independent confirmation fails', async () => {
    const { projected } = await runExperimentCorrection({
      inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] }, checks: ['met', 'not_met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.6, revision: candidateRevision }],
    });
    expect(projected.best).toBeUndefined();
    expect(projected.keptVersion).toEqual({ status: 'none' });
    expect(projected.attempts[0]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'met', detail: 'Card checkout succeeded' }),
    }));
    expect(projected.confirmation).toMatchObject({
      status: 'did_not_hold', chosen: { reading: { value: 1.8 } }, reading: { reading: { value: 1.6 } },
      result: { comparison: { candidates: [{ absolute: { conditions: expect.arrayContaining([
        expect.objectContaining({ conditionId: cardCondition.id, status: 'not_met', detail: 'Card checkout rejected payment' }),
      ]) } }] } },
    });
  });

  it('retains the independent reason and does not keep a faster candidate that breaks the person’s condition', async () => {
    const { projected, checked } = await runExperimentCorrection({
      inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] }, checks: ['not_met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision }],
    });
    expect(checked).toHaveLength(1);
    expect(projected.attempts[0]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'not_met', detail: 'Card checkout rejected payment' }),
    }));
    expect(projected.best).toBeUndefined();
    expect(projected.keptVersion).toEqual({ status: 'none' });
    expect(projected.confirmation).toBeUndefined();
  });

  it('confirms the explicitly chosen compared commit even when it ties today', async () => {
    const { result, projected, checked, workspaces } = await runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision,
        versions: [{ revision: originalRevision }, { revision: candidateRevision, name: 'Chosen' }] },
      samples: [{ value: 1.8, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.8, revision: candidateRevision }],
    });
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(checked).toEqual([{ revision: candidateRevision, conversation: { kind: 'fresh' }, permissionMode: 'read-only' }]);
    expect(workspaces).toHaveLength(4);
    expect(workspaces.at(-1)).toMatchObject({ baseRef: candidateRevision });
    expect(projected.confirmation).toMatchObject({ status: 'held', chosen: { reading: { value: 1.8 } },
      reading: { reading: { value: 1.8 } } });
  });

  it('measures the explicitly chosen version again and reports that its must-stay failed', async () => {
    const { projected, checked } = await runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, cardCondition],
        versions: [{ revision: originalRevision }, { revision: candidateRevision, name: 'Chosen' }] },
      checks: ['not_met', 'not_met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.6, revision: candidateRevision }],
    });
    expect(checked).toHaveLength(2);
    expect(projected.best).toBeUndefined();
    expect(projected.keptVersion).toEqual({ status: 'none' });
    expect(projected.confirmation).toMatchObject({ status: 'did_not_hold', chosen: { reading: { value: 1.8 } },
      reading: { reading: { value: 1.6 } }, result: { comparison: { candidates: [{ absolute: {
        conditions: expect.arrayContaining([expect.objectContaining({ conditionId: cardCondition.id,
          status: 'not_met', detail: 'Card checkout rejected payment' })]),
      } }] } } });
  });

  it('reports a slower confirmation as did not hold without running a checker', async () => {
    const { projected, checked } = await runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, cardCondition],
        versions: [{ revision: originalRevision }, { revision: candidateRevision }] },
      checks: ['met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 2.2, revision: candidateRevision }],
    });
    expect(checked).toHaveLength(1);
    expect(projected.confirmation).toMatchObject({ status: 'did_not_hold', chosen: { reading: { value: 1.8 } },
      reading: { reading: { value: 2.2 } } });
  });

  it('reuses the independent answer at the same commit and with the same words, then checks confirmation again', async () => {
    const historical = await runExperimentCorrection({
      runId: 'earlier-checked-run', inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] },
      checks: ['met', 'met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    const versions = [originalRevision, candidateRevision].map(revision => ({
      revision,
      invocations: historical.retained.flatMap(row => {
        if (!row) return [];
        const { progress, index } = row;
        const source = readWorkspaceSource(progress.reading);
        if (source?.revision === revision) return [source.invocation];
        const intent = progress.workspace?.creationIntent;
        return progress.invocationPath.blockId === 'check-candidate' && intent?.kind === 'git_worktree'
          && intent.baseRef === revision ? [{ runId: index.runId, invocationRecordId: index.id, invocationAttempt: index.attempt }] : [];
      }),
    }));
    const current = async (condition: Omit<typeof cardCondition, "words"> & { words: string }, checks: Array<'met' | 'not_met'>) => runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, condition], versions },
      checks, samples: [{ value: 1.7, revision: candidateRevision }], held: historical.retained, heldRun: historical.opened,
    });
    const matching = await current(cardCondition, ['met']);
    expect(matching.checked).toHaveLength(1);
    expect(matching.projected.attempts[1]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'met', detail: 'Card checkout succeeded' }),
    }));
    const changed = await current({ ...cardCondition, words: 'Paying with a saved card works' }, ['not_met', 'not_met']);
    expect(changed.checked).toHaveLength(2);
    expect(changed.projected.attempts[1]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'not_met', detail: 'Card checkout rejected payment' }),
    }));
  });

  it('only reuses a retained answer from the Workflow call that produced the measurement', async () => {
    const historical = await runExperimentCorrection({
      runId: 'earlier-nested-run', inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] },
      checks: ['met', 'met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    const childRef = 'b6b846ff-ec80-414c-99b9-f9a14457a29d';
    const calls = ['experiment', 'other-experiment'];
    const definition: WorkflowDefinitionV1 = {
      version: 1, defaults: {}, inputs: [],
      blocks: calls.map(id => ({ id, kind: 'workflow', workflowRef: childRef, input: {} })),
    };
    const heldRun: WorkflowRunGetResultV1 = {
      ...historical.opened, definition, authoredDefinition: definition,
      acceptedContext: { ...historical.opened.acceptedContext, frozenChildren: { [childRef]: historical.opened.definition },
        materializedLeaves: historical.opened.acceptedContext.materializedLeaves.map(leaf => ({ ...leaf, sourceKey: childRef })),
      },
    };
    const versions = [originalRevision, candidateRevision].map(revision => ({
      revision,
      invocations: historical.retained.flatMap(row => {
        if (!row) return [];
        const { progress, index } = row;
        const source = readWorkspaceSource(progress.reading);
        if (source?.revision === revision) return [source.invocation];
        return revision === candidateRevision && progress.invocationPath.blockId === 'check-candidate'
          ? [{ runId: index.runId, invocationRecordId: index.id, invocationAttempt: index.attempt }] : [];
      }),
    }));
    for (const checkerCall of calls) {
      // Both calls have the same child definition, commit, condition and valid retained checker result.
      const held = historical.retained.map(row => {
        if (!row) return row;
        const { progress } = row;
        const id = progress.invocationPath.blockId === 'check-candidate' ? checkerCall : 'experiment';
        return { ...row, progress: { ...progress, invocationPath: { ...progress.invocationPath,
          scope: [{ kind: 'workflow' as const, blockId: id }, ...progress.invocationPath.scope] } } };
      });
      const matching = checkerCall === 'experiment';
      const current = await runExperimentCorrection({
        inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, cardCondition], versions },
        checks: matching ? ['met'] : ['not_met', 'not_met'],
        samples: [{ value: 1.7, revision: candidateRevision }], held, heldRun,
      });
      expect(current.checked).toHaveLength(matching ? 1 : 2);
      expect(current.projected.attempts[1]?.conditions).toContainEqual(expect.objectContaining({
        id: cardCondition.id, result: expect.objectContaining({ status: matching ? 'met' : 'not_met',
          detail: matching ? 'Card checkout succeeded' : 'Card checkout rejected payment' }),
      }));
    }
  });

  it.each(['write-capable', 'shared-conversation'] as const)('does not reuse answers from a %s copy of the checker step', async unsafeChecker => {
    const earlier = await runExperimentCorrection({
      runId: 'earlier-unsafe-check',
      unsafeChecker,
      inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] },
      checks: ['met', 'met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    expect(earlier.checked[0]).toMatchObject({ revision: candidateRevision,
      permissionMode: unsafeChecker === 'write-capable' ? 'default' : 'read-only',
      conversation: { kind: unsafeChecker === 'shared-conversation' ? 'shared_run' : 'fresh' },
    });
    const versions = [originalRevision, candidateRevision].map(revision => ({
      revision,
      invocations: earlier.retained.flatMap(row => {
        if (!row) return [];
        const { progress, index } = row;
        const source = readWorkspaceSource(progress.reading);
        if (source?.revision === revision) return [source.invocation];
        return revision === candidateRevision && progress.invocationPath.blockId === 'check-candidate'
          ? [{ runId: index.runId, invocationRecordId: index.id, invocationAttempt: index.attempt }] : [];
      }),
    }));
    const current = await runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, cardCondition], versions },
      checks: ['not_met', 'not_met'], samples: [{ value: 1.7, revision: candidateRevision }], held: earlier.retained, heldRun: earlier.opened,
    });
    expect(current.checked).toHaveLength(2);
    expect(current.projected.attempts[1]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'not_met', detail: 'Card checkout rejected payment' }),
    }));
  });

  it.each(['same_conversation', 'fresh_agent'] as const)(
    'reopens a checker answer from its own %s retry', async conversation => {
    const earlier = await runExperimentCorrection({
      runId: 'earlier-retried-check',
      inputs: { maxTries: 1, conditions: [latencyCondition, cardCondition] },
      checks: ['met', 'met'],
      samples: [{ value: 3.4, revision: originalRevision }, { value: 1.8, revision: candidateRevision },
        { value: 1.7, revision: candidateRevision }],
    });
    const check = earlier.retained.find(row => row?.progress.invocationPath.blockId === 'check-candidate');
    if (!check?.progress.execution || check.progress.execution.kind !== 'detached_run') throw new Error('checker missing');
    const exactInput = WorkflowAuthoredInputV1Schema.parse(check.progress.input);
    const retryId = check.index.id + '-retry';
    const retry = {
      index: { ...check.index, id: retryId, attempt: '1' },
      progress: {
        ...createRecoveredWorkflowInvocationProgress({
          prior: { ...check.progress, input: StrictJsonValueSchema.parse({ ...exactInput, input: ['Check a different scenario'] }) },
          priorRecordId: check.index.id,
          attempt: '1',
          input: { kind: 'replacement', value: exactInput },
          conversation,
        }),
        // Native settlement supplies the result and execution identity on the accepted retry.
        execution: { ...check.progress.execution,
          runId: conversation === 'same_conversation' ? check.progress.execution.runId : 'fresh-native-check',
          localInputId: retryId },
        result: check.progress.result,
      },
    };
    const held = earlier.retained.filter(row => row?.index.id !== check.index.id);
    const versions = [originalRevision, candidateRevision].map(revision => ({
      revision,
      invocations: [
        ...held.flatMap(row => {
          const source = readWorkspaceSource(row?.progress.reading);
          return source?.revision === revision ? [source.invocation] : [];
        }),
        ...(revision === candidateRevision ? [{ runId: retry.index.runId, invocationRecordId: retryId, invocationAttempt: '1' }] : []),
      ],
    }));
    const current = await runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: candidateRevision, conditions: [latencyCondition, cardCondition], versions },
      checks: ['not_met', 'not_met'],
      samples: [{ value: 1.7, revision: candidateRevision }],
      held: [...held, retry], heldRun: earlier.opened,
    });
    expect(current.projected.attempts[1]?.conditions).toContainEqual(expect.objectContaining({
      id: cardCondition.id, result: expect.objectContaining({ status: 'met', detail: 'Card checkout succeeded' }),
    }));
    expect(current.checked).toHaveLength(1);
  });

  it('refuses a keepVersion outside Compare or outside the admitted versions before a step can run', async () => {
    await expect(runExperimentCorrection({
      inputs: { mode: 'compare', keepVersion: 'c'.repeat(40),
        versions: [{ revision: originalRevision }, { revision: candidateRevision }] }, samples: [],
    })).rejects.toThrow('invalid_input');
    await expect(runExperimentCorrection({
      inputs: { mode: 'keep_trying', keepVersion: candidateRevision }, samples: [],
    })).rejects.toThrow('invalid_input');
  });

  it('reopens the catalog experiment from coordinator retention and projects every try and the earlier winner', async () => {
    const entry = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments');
    if (!entry) throw new Error('experiment starter missing');
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition: { ...entry.definition, defaults: { ...entry.definition.defaults, agentTarget } },
      admission: { kind: 'user' },
      roleSelection: { defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } },
      context: { source: { kind: 'catalog', ref: 'builtin:improve-through-experiments', version: entry.version },
        inputs: { objective: 'reduce latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Checkout latency',
          measure: 'p95', unit: 's', subject: 'checkout', comparator: 'lt', target: '2', precision: 2,
          mustStay: false, proof: 'self' }], measurement: './latency-suite', measurementFiles: ['latency-suite'], mode: 'keep_trying',
          aimFor: 'as fast as possible', goodEnough: null, boldness: 'careful', maxTries: 3, maxElapsedMs: 60_000 },
        machineId: workspace.machineId, workspaceTarget: { project: workspace }, origin: { kind: 'direct' },
        executionTarget: { kind: 'session' }, authorization: run(entry.definition).authorization },
      effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
    });
    if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
    const store = createInMemoryWorkflowCoordinatorStore();
    const scores = [8, 3, 5, 6, 2];
    const executor = createActionExecutor({
      scmActionExecute: async ({ actionId }) => {
        if (actionId !== 'scm.diffSummary.capture') throw new Error('Unexpected SCM action');
        return { success: true, changedPaths: [] };
      },
      machineCommandRun: async () => {
        const score = scores.shift();
        if (score === undefined) throw new Error('unexpected measurement');
        return { exitCode: 0, stdout: '', stderr: '', report: {
          reading: { kind: 'value', measure: 'p95', unit: 's', subject: 'checkout', value: score,
            coverage: 'complete', period: { from: 100, to: 200 } },
          revision: (score === 2 ? '3' : String(score)).repeat(40), environment: 'bench', runner: 'runner',
        } };
      },
    });
    let interrupted = false;
    const coordinator = () => createWorkflowCoordinator({
      ...deps(store, async params => {
        const round = store.list().filter(row => row.blockId === 'build').length - 1;
        if (round === 2 && !interrupted) {
          interrupted = true;
          throw new WorkflowRuntimeInterruption();
        }
        await params.beforeInputAdmission();
        return { kind: 'completed', resultEncoding: 'typed', result: {
          idea: 'Idea ' + round, change: 'Change ' + round, lesson: 'Lesson ' + round,
        } };
      }),
      action: {
        executor,
        buildContext: async params => ({
          ...buildWorkflowActionContext(params), bypassApprovals: true,
          externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
        }),
        observeRun: async () => { throw new Error('the process boundary returns a settled measurement'); },
      },
    });
    const acceptedRun = { ...materialized.snapshot, runId: 'loop-run' };
    await expect(coordinator().run(acceptedRun)).rejects.toThrow('runtime_interrupted');
    const result = await coordinator().run(acceptedRun);
    expect(result, JSON.stringify(store.list().filter(row => row.reason).map(({ blockId, reason, failureCause }) => ({ blockId, reason, failureCause })))).toMatchObject({ state: 'succeeded' });

    const reopen = async () => {
      const retained = await Promise.all(store.list().map(row => store.readInvocationBindingRow(row.recordId)));
      return projectExperimentRun(createWorkflowRunSummaryFixture({ id: 'loop-run', state: 'succeeded' }),
        retained.flatMap(row => row?.progress ? [{ index: row.index, progress: row.progress }] : []));
    };
    const projected = await reopen();
    expect(projected.baseline?.result).toMatchObject({ exitCode: 0 });
    expect(store.list().find(row => row.blockId === 'baseline')?.reading).toMatchObject({ reading: { value: 8 } });
    expect(projected.attempts.map(row => row.measurement?.result)).toMatchObject(
      Array.from({ length: 3 }, () => ({ exitCode: 0 })));
    expect(projected.attempts.map(row => row.measurement?.reading?.reading)).toMatchObject(
      [3, 5, 6].map(value => ({ value })));
    expect(projected.best, JSON.stringify(projected.attempts.map(attempt => attempt.evaluation?.result)))
      .toEqual(projected.attempts[0]?.measurement?.address);
    expect(projected.attempts[2]?.rule?.result).toMatchObject({ previous: {
      incumbent: { round: 0 }, recentLessons: ['Lesson 0', 'Lesson 1'],
    } });
    expect(projected.confirmation?.result).toMatchObject({ status: 'held',
      chosen: { reading: { value: 3 } }, reading: { reading: { value: 2 } } });
    expect(scores).toHaveLength(0);
    expect(projected.endReason).toMatchObject({ outcome: { kind: 'exhausted', rounds: 3 } });
  });

  it('keeps a renamed command input bound and explains a skipped empty optional command', async () => {
    const actionId = ActionIdSchema.parse('machines.command.run');
    const authored: WorkflowDefinitionV1 = { ...workflow([{
      kind: 'action', id: 'shell', actionId, input: { command: { kind: 'input', name: 'measure' } },
    }]), inputs: [{ name: 'measure', valueType: 'string', required: false }] };
    const { name: _name, ...definition } = setWorkflowInputs({ ...authored, name: 'Check a command' },
      [{ ...authored.inputs[0]!, name: 'check' }]);
    const effects = { resolveTargetAvailability: async () => true,
      readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))) };
    for (const command of ['./bench --suite "price page"', '']) {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: { check: command },
          machineId: workspace.machineId, workspaceTarget: { project: workspace }, origin: { kind: 'direct' },
          executionTarget: { kind: 'session' }, authorization: run(definition).authorization }, effects });
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const store = createInMemoryWorkflowCoordinatorStore();
      const commands: string[] = [];
      const resolveWorkspace = vi.fn(async () => ({ ok: true as const, workspace }));
      const coordinator = createWorkflowCoordinator({
        ...deps(store, async () => { throw new Error('there is no Agent step'); }), resolveWorkspace,
        action: {
          executor: createActionExecutor({ machineCommandRun: async input => {
            commands.push(input.command);
            return { exitCode: 0, stdout: '', stderr: '' };
          } }),
          buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true }),
          observeRun: async () => { throw new Error('the command settles inline'); },
        },
      });
      await expect(coordinator.run({ ...accepted.snapshot, runId: 'loop-run' })).resolves.toMatchObject({ state: 'succeeded' });
      expect(commands).toEqual(command ? [command] : []);
      if (!command) {
        expect(resolveWorkspace).not.toHaveBeenCalled();
        expect(store.list().find(row => row.blockId === 'shell')).toMatchObject({
          lifecycle: 'skipped', reason: 'missing_command', reasonMessage: expect.stringContaining('check'),
        });
      }
    }
  });

  it('lets an admitted round finish after the time limit across restart, then admits nothing more', async () => {
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(1_000);
      const first = createInMemoryWorkflowCoordinatorStore();
      const definition: WorkflowDefinitionV1 = { ...workflow([{
        kind: 'loop', id: 'rounds', body: [step('what-counts-now'), step('build'), step('evaluate')],
        repetition: { kind: 'until', maxIterations: 4, maxElapsedMs: { kind: 'input', name: 'timeLimit' },
          stopWhen: { kind: 'exists', value: { kind: 'input', name: 'targetReached' } } },
      }]), inputs: [
        { name: 'timeLimit', valueType: 'number', required: true },
        { name: 'targetReached', valueType: 'boolean', required: false },
      ] };
      const starts: string[] = [];
      const execute = (restarted: boolean): WorkflowStepExecutor => async params => {
        if (!restarted && params.step.id === 'evaluate') throw new Error('restart before evaluation');
        await params.beforeInputAdmission();
        starts.push(params.step.id);
        return { kind: 'completed', result: 'recorded' };
      };
      const initial = run(definition);
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: { timeLimit: 100 }, machineId: workspace.machineId,
          workspaceTarget: { project: workspace }, origin: { kind: 'direct' }, executionTarget: initial.executionTarget,
          authorization: initial.authorization }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const request = { ...accepted.snapshot, runId: initial.runId };
      await expect(createWorkflowCoordinator(deps(first, execute(false))).run(request)).rejects.toThrow('restart before evaluation');

      clock.mockReturnValue(1_100);
      const restarted = createInMemoryWorkflowCoordinatorStore();
      for (const [key, row] of first.records) restarted.records.set(key, row);
      await expect(createWorkflowCoordinator(deps(restarted, execute(true))).run(request)).resolves.toEqual({ state: 'succeeded' });
      expect(starts).toEqual(['what-counts-now', 'build', 'evaluate']);
      expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'time_limit', rounds: 1 } });
    } finally {
      clock.mockRestore();
    }
  });

  it('starts differently after three settled misses across restart and stops after the fourth miss', async () => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const misses = {
      kind: 'loop_trailing_count' as const,
      producer: { blockId: 'verdict', scope: { kind: 'current' as const } },
      path: ['outcome'], equals: 'miss',
    };
    const definition = workflow([{
      kind: 'loop', id: 'rounds',
      repetition: { kind: 'until', maxIterations: 6, stopWhen: {
        kind: 'compare', operator: 'gte', left: misses, right: { kind: 'literal', value: 4 },
      } },
      body: [{ kind: 'if', id: 'what-counts-now', when: {
        kind: 'compare', operator: 'eq', right: { kind: 'literal', value: 3 },
        left: { ...misses, producer: { blockId: 'verdict', scope: { kind: 'previous_iteration', loopBlockId: 'rounds' } } },
      }, then: [step('different-beginning')], otherwise: [step('usual-beginning')] }, {
        ...step('verdict'), result: { kind: 'json', schema: {
          type: 'object', properties: { outcome: { type: 'string' } }, required: ['outcome'],
        } },
      }],
    }]);
    expect(validateWorkflowDefinition(definition).issues).toEqual([]);

    const starts: string[] = [];
    const execute = (restarted: boolean): WorkflowStepExecutor => async params => {
      if (!restarted && params.iteration!.index === 3) throw new Error('restart before fourth beginning');
      await params.beforeInputAdmission();
      if (params.step.id === 'verdict') return { kind: 'completed', resultEncoding: 'typed', result: { outcome: 'miss' } };
      starts.push(params.step.id);
      return { kind: 'completed', result: 'started' };
    };
    await expect(createWorkflowCoordinator(deps(first, execute(false))).run(run(definition)))
      .rejects.toThrow('restart before fourth beginning');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, execute(true))).run(run(definition)))
      .resolves.toEqual({ state: 'succeeded' });
    expect(starts).toEqual(['usual-beginning', 'usual-beginning', 'usual-beginning', 'different-beginning']);
    expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'stop_condition' } });
  });

  it('passes the admitted rule to a retried builder and its later evaluator after restart', async () => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const rule = { kind: 'result' as const, producer: { blockId: 'what-counts-now', scope: { kind: 'current' as const } }, path: [] };
    const definition = workflow([
      step('what-counts-now'), { ...step('build'), input: [rule] }, { ...step('evaluate'), input: [rule] },
    ]);
    const observations: unknown[] = [];
    const execute = (liveRule: string, restarting: boolean): WorkflowStepExecutor => async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'what-counts-now') {
        observations.push(liveRule);
        return { kind: 'completed', result: liveRule };
      }
      observations.push([params.step.id, params.invocation.attempt, params.input.values]);
      if (!restarting) return { kind: 'failed', code: 'provider_unavailable' };
      return { kind: 'completed', result: 'recorded' };
    };
    const initial = run(definition);
    await expect(createWorkflowCoordinator(deps(first, execute('original rule', false))).run(initial))
      .resolves.toMatchObject({ state: 'interrupted', reason: 'provider_unavailable' });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    const failed = restarted.readCurrent({ runId: initial.runId, blockId: 'build', scope: [], memberOrdinal: '1' });
    expect(failed?.lifecycle).toBe('failed');
    await restarted.admitReplacement({ kind: 'retry', prior: failed!, recordId: 'build-retry' });
    await expect(createWorkflowCoordinator(deps(restarted, execute('edited rule', true))).run(initial))
      .resolves.toEqual({ state: 'succeeded' });
    expect(observations).toEqual([
      'original rule', ['build', '0', ['original rule']], ['build', '1', ['original rule']], ['evaluate', '0', ['original rule']],
    ]);
  });

  it('keeps within-budget siblings when a wider item index exhausts the prompt budget', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const items = Array.from({ length: 11 }, () => null);
    const generate = { ...step('generate'), input: [
      { kind: 'input', name: 'request' },
      { kind: 'item', field: 'index' },
      { kind: 'item', field: 'count' },
    ] satisfies Parameters<typeof materializeWorkflowStepInput>[0]['references'] };
    const sample = await materializeWorkflowStepInput({ document: generate.document, references: generate.input,
      runtime: { inputs: { request: '' }, item: { index: 0, position: 1, count: items.length, value: null },
        async resolveResult() { throw new Error('This step has no result references'); },
        async resolveWorkspace() { throw new Error('This step has no workspace references'); } },
    });
    const request = 'x'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES - Buffer.byteLength(sample.text));
    const definition: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [generate], repetition: {
      kind: 'items', items: { kind: 'literal', value: items }, execution: 'parallel', failurePolicy: 'collect_outcomes',
    } }]), inputs: [{ name: 'request', valueType: 'string', required: true }] };
    const launched: number[] = [];
    const coordinator = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      expect(params.input.values).toEqual([request, params.item!.index, items.length]);
      launched.push(params.item!.index);
      return { kind: 'completed', result: 'saved a variant' };
    }));

    await expect(coordinator.run({ ...run(definition), inputs: { request } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(launched.sort((a, b) => a - b)).toEqual(items.slice(1).map((_, index) => index));
    expect(store.list().filter(row => row.blockId === 'generate' && row.lifecycle === 'failed')).toMatchObject([
      { reason: 'workflow_input_too_large' },
    ]);
  });

  it('keeps earlier results local to each repeated piece across a skip and coordinator recovery', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([
      { kind: 'code', id: 'prefix', input: [], timeoutMs: 10_000,
        code: 'return { outcome: "continue", summary: "shared" };' },
      { kind: 'loop', id: 'rounds', repetition: {
        kind: 'items', items: { kind: 'literal', value: ['first', 'second'] },
        execution: 'parallel', failurePolicy: 'collect_outcomes',
      }, body: [
        step('prepare'),
        { ...step('fallback'), runWhen: 'failure' },
        step('middle'),
        { kind: 'code', id: 'combine', input: [], timeoutMs: 10_000,
          code: 'return { outcome: "continue", seen: Object.keys(steps), prefix: steps.prefix.summary, prepare: steps.prepare };' },
        step('finish-work'),
      ] },
    ]);
    const input = run(definition);
    const paused = createDeferred<void>();
    const reclaim = createDeferred<void>();
    const waiting: string[] = [];
    const completed: string[] = [];
    const execute = (restarted: boolean): WorkflowStepExecutor => async params => {
      const item = params.item?.value;
      const name = `${item}/${params.step.id}`;
      if (!restarted && (name === 'first/finish-work' || name === 'second/middle')) {
        waiting.push(name);
        if (waiting.length === 2) paused.resolve();
        await reclaim.promise;
        throw new WorkflowRuntimeInterruption();
      }
      await params.beforeInputAdmission();
      completed.push(name);
      return { kind: 'completed', result: name };
    };
    const coordinator = (restarted: boolean) => createWorkflowCoordinator({
      ...deps(store, execute(restarted)),
      resolveWorkspace: async () => ({
        ok: true, workspace: { ...workspace, directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
    });

    const first = coordinator(false).run(input);
    await Promise.race([paused.promise, first.then(() => { throw new Error('Workflow settled before both pieces paused'); })]);
    expect(waiting.sort()).toEqual(['first/finish-work', 'second/middle']);
    expect(store.list().filter(row => row.blockId === 'combine' && row.lifecycle === 'completed')).toHaveLength(1);
    reclaim.resolve();
    await expect(first).rejects.toThrow('runtime_interrupted');

    await expect(coordinator(true).run(input)).resolves.toMatchObject({ state: 'succeeded' });
    expect(completed.sort()).toEqual([
      'first/finish-work', 'first/middle', 'first/prepare', 'second/finish-work', 'second/middle', 'second/prepare',
    ]);
    expect(store.list().filter(row => row.blockId === 'fallback').map(row => [row.lifecycle, row.reason]))
      .toEqual([['skipped', 'run_when_false'], ['skipped', 'run_when_false']]);
    expect(store.list().filter(row => row.blockId === 'combine').map(row => row.result)).toEqual([
      { outcome: 'continue', seen: ['prepare', 'middle', 'prefix'], prefix: 'shared', prepare: 'first/prepare' },
      { outcome: 'continue', seen: ['prepare', 'middle', 'prefix'], prefix: 'shared', prepare: 'second/prepare' },
    ]);
  });

  it('starts the first round fresh when a step continues the previous round, then continues it', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const continuing = { ...step('draft'), execution: { conversation: { kind: 'from_step' as const, producer: {
      blockId: 'revise', scope: { kind: 'previous_iteration' as const, loopBlockId: 'rounds' } } } } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [continuing, step('revise')],
      repetition: { kind: 'count', count: { kind: 'literal', value: 3 } } }]);
    expect(validateWorkflowDefinition(definition).issues).toEqual([]);
    const conversations: string[] = [];
    const coordinator = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'draft') {
        const binding = params.conversationBinding;
        const continued = binding?.kind === 'from_step' ? await params.producerBinding?.resolve(binding.producer) : undefined;
        conversations.push(continued ? `${binding?.kind} ${JSON.stringify(continued.path)}` : String(binding?.kind));
      }
      return { kind: 'completed', result: 'worked' };
    }));

    await expect(coordinator.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(conversations).toEqual(['fresh', expect.stringContaining('from_step'), expect.stringContaining('from_step')]);
    expect(conversations[1]).toContain('revise');
    expect(conversations[2]).not.toBe(conversations[1]);
  });

  it.each([
    { order: 'consumer first', producerFirst: false, roleIds: ['background', 'standing', 'standing'] },
    { order: 'producer first', producerFirst: true, roleIds: ['background', 'standing', 'standing'] },
    { order: 'matching items', producerFirst: false, roleIds: ['standing', 'standing', 'standing'] },
  ])('continues the preceding item after restart ($order)', async ({ producerFirst, roleIds }) => {
    const engine = { kind: 'item', field: 'value' } as const;
    const produce = { ...step('produce'), execution: { conversation: { kind: 'fresh' as const }, engine } };
    const consume = { ...step('consume'), execution: { engine, conversation: { kind: 'from_step' as const,
      producer: { blockId: 'produce', scope: { kind: 'previous_iteration' as const, loopBlockId: 'rounds' } } } } };
    const definition = { ...workflow([{ kind: 'loop', id: 'rounds',
      repetition: { kind: 'items', items: { kind: 'input', name: 'items' }, execution: 'sequential', failurePolicy: 'fail_stop' },
      body: producerFirst ? [produce, consume] : [consume, produce],
    }]), inputs: [{ name: 'items', valueType: 'json', required: true }], roles: [
      { roleId: 'background', name: 'Background', runsAs: { kind: 'background_run', intent: 'task' } },
      { roleId: 'standing', name: 'Standing', runsAs: { kind: 'session' } },
    ].map(role => ({ ...role, instructions: roleInstructionsFromTextV1('Work'),
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } })) };
    const inputs = { items: roleIds.map(role => ({ role })) };
    const initial = run(workflow([]));
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
      context: { source: { kind: 'inline' }, inputs, machineId: workspace.machineId, workspaceTarget: { project: workspace },
        origin: { kind: 'direct' }, executionTarget: initial.executionTarget, authorization: initial.authorization },
      effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const snapshot = WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(accepted.snapshot)));
    const input = { ...snapshot, runId: initial.runId };
    const first = createInMemoryWorkflowCoordinatorStore();
    const seen: unknown[] = [];
    const execute = (restart: boolean): WorkflowStepExecutor => async params => {
      const index = params.item!.index;
      if (!restart && index === 2) throw new Error('restart before third item');
      const binding = params.conversationBinding;
      const producer = binding?.kind === 'from_step' ? await params.producerBinding?.resolve(binding.producer) : undefined;
      const target = params.executionTarget!.kind;
      const targetId = producer?.execution?.kind === 'detached_run' ? producer.execution.runId
        : producer?.execution?.kind === 'session' ? producer.execution.sessionId : undefined;
      seen.push([params.step.id, index, target, targetId]);
      if (params.step.id === 'produce') expect(params.role?.roleId).toBe(roleIds[index]);
      await params.beforeInputAdmission();
      const id = targetId ?? `${params.step.id}-${index}`;
      const localInputId = `${params.step.id}-input-${index}`;
      await params.onInputAccepted(target === 'detached_run'
        ? { kind: 'detached_run', runId: id, localInputId, runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) }
        : { kind: 'session', sessionId: id, localInputId });
      return { kind: 'completed', result: 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(first, execute(false))).run(input)).rejects.toThrow('restart before third item');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, execute(true))).run(input)).resolves.toMatchObject({ state: 'succeeded' });
    const firstTarget = roleIds[0] === 'background' ? 'detached_run' : 'session';
    expect(seen).toEqual(roleIds.flatMap((_, index) => {
      const produced = ['produce', index, index === 0 ? firstTarget : 'session', undefined];
      const consumed = ['consume', index, index <= 1 ? firstTarget : 'session', index === 0 ? undefined : `produce-${index - 1}`];
      return producerFirst ? [produced, consumed] : [consumed, produced];
    }));
  });

  it('includes Code and Session results in the next Agent prompt after a Parallel', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([{
      kind: 'parallel', id: 'checks', failurePolicy: 'fail_stop', branches: [
        { id: 'code-branch', blocks: [{ kind: 'code', id: 'inspect-code', input: [], timeoutMs: 10_000,
          code: 'return { outcome: "continue", report: "Code evidence" };' }] },
        { id: 'session-branch', blocks: [step('inspect-session')] },
      ],
    }, { ...step('summarize'), input: [{ kind: 'result', producer: { blockId: 'checks', scope: { kind: 'current' } }, path: [] }] }]);
    let prompt = '';
    const coordinator = createWorkflowCoordinator({
      ...deps(store, async params => {
        await params.beforeInputAdmission();
        if (params.step.id === 'summarize') prompt = params.input.text;
        return { kind: 'completed', result: 'Session evidence' };
      }),
      resolveWorkspace: async () => ({ ok: true, workspace: { ...workspace, directory: process.cwd(), checkoutRootPath: process.cwd() } }),
    });

    await expect(coordinator.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(prompt).toContain('"displayName":"inspect-session"');
    expect(prompt).toContain('Session evidence');
    expect(prompt).toContain('"displayName":"inspect-code"');
    expect(prompt).toContain('Code evidence');
  });

  it('keeps reversed build outcomes in candidate order and measures only successful builds in sequence', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = workflow([
      { kind: 'loop', id: 'variants', name: 'Variants', repetition: { kind: 'items', execution: 'parallel',
        failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: ['failed', 'second', 'third'] } }, body: [{ ...step('save'), name: 'Save' }] },
      { ...step('capture-builds'), input: [{ kind: 'result', path: [], producer: { blockId: 'variants', scope: { kind: 'current' } } }] },
      { kind: 'loop', id: 'reviews', name: 'Reviews', repetition: { kind: 'items', execution: 'sequential',
        failurePolicy: 'fail_stop', items: { kind: 'literal', value: [{ variantIndex: 1 }, { variantIndex: 2 }] } },
        body: [{ ...step('measure'), name: 'Measure', input: [{ kind: 'result', path: [], producer: { blockId: 'save',
          scope: { kind: 'item', loopBlockId: 'variants', index: { kind: 'item', field: 'value', path: ['variantIndex'] } },
        } }] }] },
    ] as WorkflowDefinitionV1['blocks']);
    expect(validateWorkflowDefinition(authored).issues).toEqual([]);
    const finishedThird = Promise.withResolvers<void>();
    const finishedSecond = Promise.withResolvers<void>();
    const order: string[] = [];
    let outcomes: unknown;
    await expect(createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'save') {
        const index = params.item!.index;
        if (index === 0) await finishedSecond.promise;
        if (index === 1) await finishedThird.promise;
        order.push(`build ${index}`);
        if (index === 0) return { kind: 'failed', code: 'provider_unavailable' };
        if (index === 1) finishedSecond.resolve();
        if (index === 2) finishedThird.resolve();
        return { kind: 'completed', result: `candidate ${index}` };
      }
      if (params.step.id === 'capture-builds') [outcomes] = params.input.values;
      if (params.step.id === 'measure') order.push(`measure ${params.input.values[0]}`);
      return { kind: 'completed', result: 'recorded' };
    })).run(run(authored))).resolves.toMatchObject({ state: 'succeeded' });
    expect(outcomes).toEqual([
      { index: 0, status: 'failed', reason: 'provider_unavailable' },
      { index: 1, status: 'completed', results: { save: 'candidate 1' } },
      { index: 2, status: 'completed', results: { save: 'candidate 2' } },
    ]);
    expect(order).toEqual(['build 2', 'build 1', 'build 0', 'measure candidate 1', 'measure candidate 2']);
  });
  it('retains a child round bound after live context changes during reclaim', async () => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const childRef = 'builtin:repair';
    const child: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: { kind: 'input', name: 'rounds' },
      stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
    } }]), inputs: [{ name: 'rounds', valueType: 'number', required: true }, { name: 'missing', valueType: 'boolean', required: false }] };
    const definition = workflow([{ kind: 'workflow', id: 'child', workflowRef: childRef,
      input: { rounds: { kind: 'session_context_field', field: 'goal.tokenBudget' } } }]);
    const selection = { agentTarget, conversation: { kind: 'fresh' as const } };
    const input = { ...run(definition), originSessionId: 'origin', frozenChildren: { [childRef]: child }, materializedLeaves: [
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'child', kind: 'workflow' as const, childRef, selection, executionTarget: { kind: 'session' as const } },
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: childRef, blockId: 'work', kind: 'step' as const, selection, executionTarget: { kind: 'session' as const } },
    ] };
    let contextReads = 0;
    let crash = true;
    const options = (store: typeof first) => ({ ...deps(store, async (params) => {
      if (crash && params.iteration?.index === 1) { crash = false; throw new Error('crash-child'); }
      expect(params.iteration?.count).toBe(2);
      await params.beforeInputAdmission();
      return { kind: 'completed' as const, result: 'worked' };
    }), sessionContext: { resolveSessionContextField: async () => ++contextReads === 1 ? 2 : 5 } });
    await expect(createWorkflowCoordinator(options(first)).run(input)).rejects.toThrow('crash-child');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(options(restarted)).run(input)).resolves.toEqual({ state: 'succeeded' });
    expect(contextReads).toBe(1);
    expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'exhausted', rounds: 2 } });
  });
  it('freezes independent child round inputs at each inline admission and reuses them on restart', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const childRef = 'builtin:repair';
    const child: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: { kind: 'input', name: 'rounds' },
      stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
    } }]), inputs: [{ name: 'rounds', valueType: 'number', required: true }, { name: 'missing', valueType: 'boolean', required: false }],
      finalOutput: outcome };
    const nested = (id: string, rounds: number) => ({ kind: 'workflow' as const, id, workflowRef: childRef,
      input: { rounds: { kind: 'literal' as const, value: rounds } } });
    const definition = workflow([nested('first', 2), nested('second', 3)]);
    const selection = { agentTarget, conversation: { kind: 'fresh' as const } };
    const frozenChildren = { [childRef]: child };
    const materializedLeaves = [
      ...['first', 'second'].map((blockId) => ({ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId, kind: 'workflow' as const, childRef, selection, executionTarget: { kind: 'session' as const } })),
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: childRef, blockId: 'work', kind: 'step' as const, selection, executionTarget: { kind: 'session' as const } },
    ];
    let executed = 0;
    const execute: WorkflowStepExecutor = async (params) => {
      executed += 1;
      await params.beforeInputAdmission();
      return { kind: 'completed', result: 'worked' };
    };
    const input = { ...run(definition), frozenChildren, materializedLeaves };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(input)).resolves.toEqual({ state: 'succeeded' });
    expect(executed).toBe(5);
    expect([...store.records.values()].filter((row) => row.blockId === 'rounds' && !row.frame).map((row) => row.container?.closing?.outcome))
      .toEqual([{ kind: 'exhausted', rounds: 2 }, { kind: 'exhausted', rounds: 3 }]);
    expect(child.blocks[0]).toMatchObject({ repetition: { maxIterations: { kind: 'input', name: 'rounds' } } });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, async () => { throw new Error('replayed effect'); })).run(input))
      .resolves.toEqual({ state: 'succeeded' });
    const invalid = { ...input, definition: workflow([nested('first', 0)]) };
    await expect(createWorkflowCoordinator(deps(createInMemoryWorkflowCoordinatorStore(), async () => { throw new Error('admitted invalid child'); }))
      .run(invalid)).resolves.toMatchObject({ state: 'failed', reason: 'invalid_input' });
  });
  it.each([false, true])('skips a guarded evaluator and keeps repeating (later match: %s)', async (laterMatch) => {
    const { name: _name, ...authored } = setWorkflowBlockOnlyWhen({ name: 'Rounds', ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'evaluate', maxIterations: 2, history: 'all',
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
    } }]) }, 'judge', {
      kind: 'compare', operator: 'eq',
      left: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      right: { kind: 'literal', value: 'ready' },
    });
    const json = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition: authored });
    const imported = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1(parseWorkflowDocumentJsonV1(json)));
    if (!imported.ok) throw new Error(JSON.stringify(imported));
    const store = createInMemoryWorkflowCoordinatorStore();
    const visited: string[] = [];
    const execute: WorkflowStepExecutor = async ({ step: current, iteration, beforeInputAdmission }) => {
      await beforeInputAdmission();
      visited.push(`${current.id}:${iteration?.index}`);
      return { kind: 'completed', resultEncoding: 'typed', result: current.id === 'judge' ? 'stop'
        : laterMatch && iteration?.index === 1 ? 'ready' : 'different' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(imported.document.definition)))
      .resolves.toEqual({ state: 'succeeded' });
    expect(visited).toEqual(['work:0', 'work:1', ...(laterMatch ? ['judge:1'] : [])]);
    expect([...store.records.values()].filter(row => row.blockId === 'judge').map(row => [row.lifecycle, row.reason]))
      .toEqual([['skipped', 'condition_false'], laterMatch ? ['completed', undefined] : ['skipped', 'condition_false']]);
    expect(closingOutcome(store)?.outcome).toEqual(laterMatch
      ? { kind: 'decision', value: 'stop' } : { kind: 'exhausted', rounds: 2 });
  });

  it('uses the evaluator answer with zero or one optional image across resume', async () => {
    const picture = { serverId: 'server', artifactId: 'picture', revision: { headerVersion: 1, bodyVersion: 1 } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [
      { ...step('work'), result: { kind: 'json', schema: { type: 'object', properties: {
        picture: { type: 'object', properties: {
          serverId: { type: 'string' }, artifactId: { type: 'string' }, revision: { type: 'object' },
        }, required: ['serverId', 'artifactId', 'revision'], additionalProperties: false },
      }, additionalProperties: false } } },
    ], repetition: {
      kind: 'evaluate', maxIterations: 4, history: 'all',
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] },
        imageInputs: [{ kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: ['picture'], optional: true }] },
    } }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const request = { ...run(definition), executionTarget: { kind: 'detached_run' as const } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const execute = (interrupt: boolean): WorkflowStepExecutor => async (params) => {
      const index = params.iteration!.index;
      if (params.step.id === 'work' && interrupt && index === 2) throw new Error('restart after two decisions');
      await params.beforeInputAdmission();
      const pictured: Record<string, typeof picture> = index === 1 ? { picture } : {};
      if (params.step.id === 'work') return { kind: 'completed', resultEncoding: 'typed', result: pictured };
      const count = index === 1 ? 1 : 0;
      expect(params.input.imageInputs ?? []).toEqual(count ? [picture] : []);
      if (index === 2) expect(params.input.values).toContainEqual({ kind: 'evaluation_history', evaluations: [
        { decision: 'continue', reason: 'first round' }, 'continue',
      ] });
      return { kind: 'completed', resultEncoding: 'typed', consumedImageCount: params.input.imageInputs?.length ?? 0,
        result: index === 0 ? { decision: 'continue', reason: 'first round' }
          : index === 1 ? 'continue' : { decision: 'stop', reason: 'ready' } };
    };
    await expect(createWorkflowCoordinator(deps(store, execute(true))).run(request))
      .rejects.toThrow('restart after two decisions');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, execute(false))).run(request)).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(restarted)?.outcome).toEqual({ kind: 'decision', value: 'stop', reason: 'ready' });
    expect([...restarted.records.values()].filter(row => row.blockId === 'judge').map(row => row.result)).toEqual([
      { value: { decision: 'continue', reason: 'first round' }, consumedImageCount: 0 },
      { value: 'continue', consumedImageCount: 1 },
      { value: { decision: 'stop', reason: 'ready' }, consumedImageCount: 0 },
    ]);
  });

  it.each(['done', 'stuck', 'stop', 'legacy_stop'] as const)('records %s, then consumes the outcome after restart', async (terminal) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const legacy = terminal === 'legacy_stop';
    const value = legacy ? 'stop' : terminal;
    const expectedOutcome = { kind: 'decision', value, ...(legacy ? {} : { reason: 'no progress' }) };
    const decisions = value === 'stop' ? ['continue', 'stop'] : ['continue', 'done', 'stuck'];
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'evaluate', maxIterations: 4, history: 'all', evaluator: { ...step('judge'), result: { kind: 'decision', decisions } },
    } }, { kind: 'if', id: 'finished', when: { kind: 'compare', operator: 'eq', left: outcome,
      right: { kind: 'literal', value: expectedOutcome } },
      then: [step('matched')], otherwise: [step('wrong')] }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const executed: string[] = [];
    const execute: WorkflowStepExecutor = async (params) => {
      executed.push(params.step.id);
      await params.beforeInputAdmission();
      if (params.step.id === 'judge' && params.iteration!.index === 2 && !legacy) {
        expect(params.input.values).toContainEqual({ kind: 'evaluation_history', evaluations: [
          { decision: 'continue', reason: 'making progress' }, 'continue',
        ] });
      }
      return { kind: 'completed', resultEncoding: 'typed', result: params.step.id === 'judge'
        ? params.iteration!.index === 2 ? legacy ? 'stop' : { decision: value, reason: 'no progress' }
          : params.iteration!.index === 0 && !legacy ? { decision: 'continue', reason: 'making progress' } : 'continue' : 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(executed).toEqual(['work', 'judge', 'work', 'judge', 'work', 'judge', 'matched']);
    expect(closingOutcome(store)).toMatchObject({ outcome: expectedOutcome });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, async () => { throw new Error('replayed effect'); })).run(run(definition)))
      .resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(restarted)).toEqual(closingOutcome(store));
  });

  it.each(['until', 'evaluate'] as const)('succeeds after %s exhaustion and exposes rounds without replacing iteration results', async (kind) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const repetition = kind === 'until'
      ? { kind, maxIterations: 2, stopWhen: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'missing' } } }
      : { kind, maxIterations: 2, history: 'none' as const, evaluator: { ...step('judge'), result: { kind: 'decision' as const, decisions: ['continue', 'stop'] } } };
    const definition = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition },
      { ...step('consume'), input: [outcome, { ...outcome, path: [] }] }]),
      inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const values: unknown[] = [];
    const execute: WorkflowStepExecutor = async (params) => {
      if (params.step.id === 'consume') values.push(...params.input.values);
      await params.beforeInputAdmission();
      return { kind: 'completed', resultEncoding: 'typed', result: params.step.id === 'judge' ? 'continue' : 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(store)).toMatchObject({ outcome: { kind: 'exhausted', rounds: 2 } });
    expect(values[0]).toEqual({ kind: 'exhausted', rounds: 2 });
    expect(values[1]).toHaveLength(2);
  });

  it.each([2, 24])('reads no descendant lists for a selected outcome from %i rounds', async rounds => {
    const base = createInMemoryWorkflowCoordinatorStore();
    let descendantLists = 0;
    const store: WorkflowCoordinatorStore = {
      ...base,
      listCurrentMembers: async key => {
        const row = await base.read(key);
        if (row?.blockId === 'rounds' && row.container?.kind === 'loop' && row.lifecycle === 'completed') descendantLists++;
        return await base.listCurrentMembers(key);
      },
    };
    const definition = { ...workflow([
      { kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
        kind: 'until', maxIterations: rounds, stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
      } },
      { ...step('selected'), input: [outcome] },
      { ...step('whole'), input: [{ ...outcome, path: [] }] },
    ]), inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    const observed: { lists: number; values: unknown; prompt: string }[] = [];
    const execute: WorkflowStepExecutor = async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'selected' || params.step.id === 'whole') {
        observed.push({ lists: descendantLists, values: params.input.values, prompt: params.input.text });
        descendantLists = 0;
      }
      return { kind: 'completed', result: 'work evidence' };
    };

    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(observed[0]?.values).toEqual([{ kind: 'exhausted', rounds }]);
    expect(observed[1]?.prompt).toContain('"displayName":"work"');
    expect(observed[1]?.prompt).toContain('work evidence');
    expect(observed[1]?.lists).toBeGreaterThan(0);
    expect(observed[0]?.lists).toBe(0);
  });

  it.each([
    { verdicts: ['no_progress', 'no_progress', 'no_progress'], usage: undefined, arm: 2, rounds: 3 },
    { verdicts: ['no_progress'], usage: 100, arm: 1, rounds: 1 },
    { verdicts: ['done'], usage: 100, arm: 0, rounds: 1 },
    { verdicts: ['no_progress', 'progress', 'no_progress', 'no_progress', 'no_progress'], usage: undefined, arm: 2, rounds: 5 },
  ])('stops on deterministic done/budget/strikes $arm after $rounds checks across restart', async ({ verdicts, usage, arm, rounds }) => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const stopWhen: WorkflowCondition = { kind: 'any', conditions: [
      { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] }, right: { kind: 'literal', value: 'done' } },
      { kind: 'all', conditions: [
        { kind: 'exists', value: { kind: 'session_context_field', field: 'usage.tokensUsed' } },
        { kind: 'exists', value: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
        { kind: 'compare', operator: 'gte', left: { kind: 'session_context_field', field: 'usage.tokensUsed' }, right: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
      ] },
      { kind: 'compare', operator: 'gte', left: { kind: 'loop_trailing_count', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'], equals: 'no_progress' }, right: { kind: 'literal', value: 3 } },
    ] };
    const definition = workflow([{ kind: 'loop', id: 'rounds', repetition: { kind: 'until', maxIterations: 6, stopWhen },
      body: [{ ...step('check'), result: { kind: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'] } } }] }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    let crash = rounds > 1;
    let checked = 0;
    let restartedConditions = false;
    let restartUsageReads = 0;
    const execute: WorkflowStepExecutor = async (params) => {
      checked += 1;
      await params.beforeInputAdmission();
      return { kind: 'completed', resultEncoding: 'typed', result: { verdict: verdicts[params.iteration!.index]! } };
    };
    const options = (store: typeof first) => ({ ...deps(store, execute), sessionContext: {
      resolveSessionContextField: async (field: string) => {
        if (crash && checked === rounds) { crash = false; throw new Error('crash-before-condition'); }
        if (field === 'goal.tokenBudget') return 100;
        // Late usage must not cause an already committed earlier iteration to
        // choose a different stop before the current iteration's strike check.
        if (restartedConditions && usage === undefined && restartUsageReads++ > 0) return 100;
        if (usage === undefined) throw new WorkflowInputResolutionError('missing_reference');
        return usage;
      },
    } });
    if (crash) {
      await expect(createWorkflowCoordinator(options(first)).run({ ...run(definition), originSessionId: 'origin' })).rejects.toThrow('crash-before-condition');
      const restarted = createInMemoryWorkflowCoordinatorStore();
      for (const [key, row] of first.records) restarted.records.set(key, row);
      restartedConditions = true;
      await expect(createWorkflowCoordinator(options(restarted)).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
      expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'stop_condition', arm } });
    } else {
      await expect(createWorkflowCoordinator(options(first)).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
      expect(closingOutcome(first)).toMatchObject({ outcome: { kind: 'stop_condition', arm } });
    }
    expect(checked).toBe(rounds);
  });

  it.each(['until', 'count'] as const)('checks the exact closing outcome of a completed %s loop', async kind => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const repetition = kind === 'until'
      ? { kind, maxIterations: 2, stopWhen: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'missing' } } }
      : { kind, count: { kind: 'literal' as const, value: 2 } };
    const definition = { ...workflow([
      { kind: 'loop', id: 'rounds', body: [step('work')], repetition },
      { kind: 'if', id: 'check-outcome', when: { kind: 'exists', value: outcome },
        then: [step('present')], otherwise: [step('absent')] },
      { ...step('consume'), input: [{ ...outcome, path: [] }] },
    ]), inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    const executed: string[] = [];
    let wholeResult: unknown;
    const execute: WorkflowStepExecutor = async params => {
      await params.beforeInputAdmission();
      executed.push(params.step.id);
      if (params.step.id === 'consume') [wholeResult] = params.input.values;
      return { kind: 'completed', result: 'worked' };
    };

    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(wholeResult).toHaveLength(2);
    expect(executed).toEqual(['work', 'work', kind === 'until' ? 'present' : 'absent', 'consume']);
  });

  it('records no arm for a non-any condition and never reevaluates a committed stop', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: 2, stopWhen: { kind: 'exists', value: { kind: 'session_context_field', field: 'usage.tokensUsed' } },
    } }]);
    const execute: WorkflowStepExecutor = async (params) => { await params.beforeInputAdmission(); return { kind: 'completed', result: 'worked' }; };
    await expect(createWorkflowCoordinator({ ...deps(store, execute), sessionContext: { resolveSessionContextField: async () => 0 } })
      .run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(store)).toMatchObject({ outcome: { kind: 'stop_condition' } });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator({ ...deps(restarted, async () => { throw new Error('replayed effect'); }), sessionContext: {
      resolveSessionContextField: async () => { throw new Error('reevaluated stop'); },
    } }).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
  });

  it('reconstructs evaluate-loop history in bounded parallel storage rounds while preserving exact iteration order on resume', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const decisions = ['continue', 'done'] as const;
    const definition = workflow([{
      kind: 'loop',
      id: 'rounds',
      body: [step('work')],
      repetition: {
        kind: 'evaluate',
        maxIterations: 6,
        history: 'all',
        evaluator: { ...step('judge'), result: { kind: 'decision', decisions: [...decisions] } },
      },
    }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);

    // Run 4 full iterations (0..3) and interrupt on iteration 4's work step.
    const crashOnRound4: WorkflowStepExecutor = async (params) => {
      if (params.step.id === 'work' && params.iteration!.index === 4) {
        throw new Error('simulated-restart-at-round-4');
      }
      await params.beforeInputAdmission();
      return {
        kind: 'completed',
        resultEncoding: 'typed',
        result: params.step.id === 'judge'
          ? { decision: 'continue', reason: `round-${params.iteration!.index}` }
          : `worked-${params.iteration!.index}`,
      };
    };
    await expect(createWorkflowCoordinator(deps(store, crashOnRound4)).run(run(definition)))
      .rejects.toThrow('simulated-restart-at-round-4');

    // Resume from persisted state into iteration 4 with a concurrency-instrumented store.
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);

    let historyWindowOpen = false;
    let inFlight = 0;
    let maxInFlight = 0;
    let historySequentialRounds = 0;
    const baseReadCurrent = restarted.readCurrent.bind(restarted);
    const measured: WorkflowCoordinatorStore = { ...restarted, readCurrent: async (query) => {
      if (!historyWindowOpen) return await baseReadCurrent(query);
      if (inFlight === 0) historySequentialRounds += 1;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      // Yield one macrotask so all concurrently launched prior-iteration reads overlap.
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      try {
        return await baseReadCurrent(query);
      } finally {
        inFlight -= 1;
      }
    } };

    // Open the history measurement window right after loop progress is read and close when work starts.
    const observedHistory: unknown[] = [];
    const resumeExecute: WorkflowStepExecutor = async (params) => {
      historyWindowOpen = false;
      await params.beforeInputAdmission();
      if (params.step.id === 'judge' && params.iteration!.index === 4) {
        observedHistory.push(...params.input.values);
        return { kind: 'completed', resultEncoding: 'typed', result: { decision: 'done', reason: 'round-4-done' } };
      }
      return { kind: 'completed', resultEncoding: 'typed', result: `worked-${params.iteration!.index}` };
    };

    const origReadCurrent = measured.readCurrent;
    const observed: WorkflowCoordinatorStore = { ...measured, readCurrent: async (query) => {
      // History reconstruction reads loop body frames (`blockId: 'rounds'` with `parentKey`) and evaluator (`blockId: 'judge'`)
      // for prior indices 0..3 right before iteration 4's body frame executes.
      if (query.blockId === 'rounds' && query.parentKey !== undefined && query.memberOrdinal === '0') historyWindowOpen = true;
      if (query.blockId === 'rounds' && query.parentKey !== undefined && query.memberOrdinal === '4') historyWindowOpen = false;
      return await origReadCurrent(query);
    } };

    await expect(createWorkflowCoordinator(deps(observed, resumeExecute)).run(run(definition)))
      .resolves.toEqual({ state: 'succeeded' });

    expect(observedHistory).toContainEqual({
      kind: 'evaluation_history',
      evaluations: [
        { decision: 'continue', reason: 'round-0' },
        { decision: 'continue', reason: 'round-1' },
        { decision: 'continue', reason: 'round-2' },
        { decision: 'continue', reason: 'round-3' },
      ],
    });
    // 4 prior iterations reconstructed in parallel: 4 concurrent reads in round 1 (frames) + 4 in round 2 (evaluators),
    // so maxInFlight === 4 and total sequential rounds <= 3 (instead of 2*4 = 8 serial rounds).
    expect(maxInFlight).toBe(4);
    expect(historySequentialRounds).toBeLessThanOrEqual(3);
  });
});
