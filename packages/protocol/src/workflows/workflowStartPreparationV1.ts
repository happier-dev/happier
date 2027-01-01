import { readSavedExperimentCommandsV1 } from './builtins/experimentCommandBindingsV1.js';
import { findWorkflowVisitorGoalMeasureV1, WorkflowVisitorAddressInputV1Schema, WorkflowVisitorComparisonV1Schema,
  WorkflowVisitorSharesV1Schema, WorkflowVisitorTimingV1Schema } from './workflowVisitorReleaseV1.js';
import { WorkflowGoalConditionWithoutSourceV1Schema } from './workflowGoalConditionsV1.js';
import { planWorkflowVisitorDurationV1, planWorkflowVisitorTimingV1 } from './workflowVisitorRoundsV1.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN, WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from './workflowStarterOriginV1.js';
export { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from './workflowStarterOriginV1.js';
import { WorkflowCommittedRevisionV1Schema } from './workflowWorkspaceV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { WorkflowRunAcceptedContextV1, WorkflowRunStartRequestV1 } from './actionsV1.js';
import type { WorkflowBlock, WorkflowDefinitionV1, WorkflowLeafExecutionTargetV1, WorkflowParallelBranch, WorkflowStep } from './workflowV1.js';
import type { WorkflowAcceptedSnapshotV1 } from './workflowDefinitionV1.js';
import type { ActionSessionAddressV1 } from '../actions/sessionTargetV1.js';
import { validateInputFieldSchema } from '../inputs/inputTypeRuntime.js';
import { workflowChildLists, workflowInputToFieldHint, type WorkflowValidationIssue } from './workflowV1.js';
import { createWorkflowAuthoredOccurrenceLocatorV1 } from './workflowInvocationStructureV1.js';
import { parseWorkflowDefinitionRefV1, type WorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import type { WorkflowAcceptedTestSelectionV1, WorkflowSelectedTestV1, WorkflowTestSelectionRequestV1 } from './workflowTestSelectionV1.js';
import type { WorkflowIngressContextV1 } from './workflowV1.js';
import type { WorkflowInvocationPathV1 } from './workflowInvocationPathV1.js';
import { findWorkflowStepRefusingSessionV1, isWorkflowSessionListInputV1, readWorkflowInputSessionListV1 } from './workflowInputSessionV1.js';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import { readReviewEngineOptionsV1, ReviewStartInputSchema, reviewReviewerIdForSelectionV1, reviewStepsForStartV1, type ReviewReviewerSelectionV1 } from '../reviews/reviewStart.js';
import { resolveWorkflowAcceptedStepSelectionV1 } from './workflowStepSelectionV1.js';

export type WorkflowResolvedSessionTargetV1 = Readonly<{ address: ActionSessionAddressV1; machineId: string }>;
export type ResolveWorkflowSessionTargetV1 = (value: JsonValue) => Promise<WorkflowResolvedSessionTargetV1 | null>;

/** A suite's tests in authored order; its setup, cleanup and failure steps are not tests. */
export function listWorkflowSuiteTestsV1(definition: Pick<WorkflowDefinitionV1, 'blocks'>) {
  const tests: Extract<WorkflowBlock, { kind: 'workflow' }>[] = [];
  const visit = (blocks: readonly WorkflowBlock[]) => {
    for (const block of blocks) {
      if (block.runWhen === 'always' || block.runWhen === 'failure'
        || (block.kind === 'group' && block.purpose === 'setup')) continue;
      if (block.kind === 'workflow') tests.push(block);
      for (const list of workflowChildLists(block)) {
        if (list.path[0] !== 'always' && list.path[0] !== 'onFailure') visit(list.blocks);
      }
    }
  };
  visit(definition.blocks);
  return tests;
}

/** The suite editor puts one test and its per-test hooks in their own Group. */
export function readWrappedWorkflowSuiteTestV1(block: Extract<WorkflowBlock, { kind: 'group' }>, purpose: WorkflowDefinitionV1['purpose']) {
  if (purpose !== 'suite' || block.purpose === 'setup') return undefined;
  const [first, second] = block.body;
  if (block.body.length === 2 && first?.kind === 'group' && first.purpose === 'setup' && second?.kind === 'workflow') {
    return { test: second, index: 1 };
  }
  if (block.body.length === 1 && first?.kind === 'workflow' && block.always?.length) {
    return { test: first, index: 0 };
  }
  return undefined;
}

export function createWorkflowSuiteTestLocatorV1(definition: WorkflowDefinitionV1) {
  const members = new Map(listWorkflowSuiteTestsV1(definition).map(test => [test.id, test]));
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(definition, {});
  return ({ blockId, scope }: WorkflowSelectedTestV1) => {
    const member = members.get(blockId);
    return member && (scope === undefined || sameStrictJsonValue(locate({ blockId, scope })?.block, member))
      ? member : undefined;
  };
}

/** The suite's own test that holds an invocation, however deep inside it that is. Shared setup and cleanup are in none. */
export function createWorkflowEnclosingSuiteTestLocatorV1(definition: WorkflowDefinitionV1) {
  const locate = createWorkflowSuiteTestLocatorV1(definition);
  return ({ scope }: WorkflowInvocationPathV1): WorkflowInvocationPathV1 | undefined => {
    // The first call from the suite encloses every call made inside the test.
    const callIndex = scope.findIndex(marker => marker.kind === 'workflow');
    const call = scope[callIndex];
    const test = call && { blockId: call.blockId, scope: scope.slice(0, callIndex) };
    return test && locate(test) ? test : undefined;
  };
}

/**
 * A reused suite test path must call the same Workflow and keep the same authored list values.
 */
export function workflowSuiteTestRowsMatchV1(previous: WorkflowDefinitionV1, current: WorkflowDefinitionV1,
  tests: readonly WorkflowSelectedTestV1[]): boolean {
  const locatePrevious = createWorkflowAuthoredOccurrenceLocatorV1(previous, {});
  const locateCurrent = createWorkflowAuthoredOccurrenceLocatorV1(current, {});
  const previousTest = createWorkflowSuiteTestLocatorV1(previous);
  const currentTest = createWorkflowSuiteTestLocatorV1(current);
  const literalItems = (block: WorkflowBlock | undefined) => {
    const repetition = block?.kind === 'loop' ? block.repetition : undefined;
    if (repetition?.kind !== 'items' || repetition.items.kind !== 'literal') return undefined;
    return Array.isArray(repetition.items.value) ? repetition.items.value : undefined;
  };
  return tests.every(test => {
    const before = previousTest(test);
    if (!before || currentTest(test)?.workflowRef !== before.workflowRef) return false;
    const { scope = [] } = test;
    return scope.every((marker, depth) => {
      if (marker.kind !== 'iteration') return true;
      const path = { blockId: marker.blockId, scope: scope.slice(0, depth) };
      const previousItems = literalItems(locatePrevious(path)?.block);
      if (!previousItems) return true;
      const currentItems = literalItems(locateCurrent(path)?.block);
      return currentItems !== undefined && marker.index < previousItems.length && marker.index < currentItems.length
        && sameStrictJsonValue(previousItems[marker.index], currentItems[marker.index]);
    });
  });
}

/** Freeze the selection against the same source reads used by Run materialization. */
export async function resolveWorkflowRunTestSelectionV1(params: Readonly<{
  definition: WorkflowDefinitionV1;
  request: WorkflowTestSelectionRequestV1;
  /** A trigger's saved choice can outlive a test: the others still run, and the Run says how many are gone. */
  saved?: boolean;
  priorFailures?: readonly Readonly<{ test: WorkflowSelectedTestV1; workflowRef: string }>[];
  ingressContext?: WorkflowIngressContextV1;
  readDefinition: (ref: WorkflowDefinitionRefV1) => Promise<Readonly<{ definition: unknown }> | null>;
  matchesChangedPaths: (patterns: readonly string[], paths: readonly string[]) => boolean;
}>): Promise<WorkflowAcceptedTestSelectionV1> {
  const { definition, request } = params;
  if (definition.purpose !== 'suite') throw new WorkflowInputErrorV1('testSelection', 'invalid_input');
  const tests = listWorkflowSuiteTestsV1(definition);
  const testBlockIds = tests.map(test => test.id);
  if (request.kind === 'failed_in_run') {
    if (!params.priorFailures) throw new WorkflowInputErrorV1('testSelection', 'invalid_input');
    const locate = createWorkflowSuiteTestLocatorV1(definition);
    const tests: WorkflowSelectedTestV1[] = [];
    const missingTests: WorkflowSelectedTestV1[] = [];
    for (const { test, workflowRef } of params.priorFailures) {
      (locate(test)?.workflowRef === workflowRef ? tests : missingTests).push(test);
    }
    return { request, testBlockIds, tests, ...(missingTests.length ? { missingTests } : {}) };
  }
  if (request.kind === 'exact') {
    const locate = createWorkflowSuiteTestLocatorV1(definition);
    const missingTests = request.tests.filter(test => !locate(test));
    const missing = missingTests[0];
    if (missing && params.saved && missingTests.length < request.tests.length) {
      return { request, testBlockIds, tests: request.tests.filter(test => locate(test)), missingTests };
    }
    if (missing) throw new WorkflowInputErrorV1('testSelection', 'invalid_input', {
      blockId: missing.blockId, message: `The suite has no test at the selected location for "${missing.blockId}".`,
    });
    return { request, testBlockIds, tests: request.tests };
  }
  if (!request.complete || request.paths === undefined) {
    return { request, testBlockIds, tests: tests.map(({ id }) => ({ blockId: id })), changedFilesIncomplete: true };
  }
  const { validateWorkflowDefinition } = await import('./workflowValidationV1.js');
  const selected: WorkflowAcceptedTestSelectionV1['tests'] = [];
  for (const test of tests) {
    const ref = parseWorkflowDefinitionRefV1(test.workflowRef);
    const source = ref ? await params.readDefinition(ref) : null;
    const child = source ? validateWorkflowDefinition(source.definition, { context: params.ingressContext }) : null;
    // Let ordinary materialization carry a missing or invalid source's typed refusal.
    const patterns = child?.normalizedDefinition?.pathPatterns;
    if (!patterns?.length || params.matchesChangedPaths(patterns, request.paths)) selected.push({ blockId: test.id });
  }
  return { request, testBlockIds, tests: selected };
}


export async function readWorkflowContinuationFromOutcomesV1(
  definition: Pick<WorkflowDefinitionV1, 'starterOrigin'>, outcomes: readonly unknown[],
) {
  if (definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) {
    const { readWorkflowExperimentRoundContextV1 } = await import('./workflowExperimentV1.js');
    const { decision } = readWorkflowExperimentRoundContextV1(outcomes);
    if (decision?.status === 'kept') return decision.revision;
  }
}

/** Authored support only; access, terminal state and control eligibility remain caller facts. */
export function supportsWorkflowAnotherRoundV1(definition: Pick<WorkflowDefinitionV1, 'inputs'>): boolean {
  return definition.inputs.some(input => input.name === WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 && input.valueType === 'json');
}

/** Shared preview/default projection; missing required values stay editable in forms. */
export function resolveWorkflowContextInputDefaultsV1(definition: Pick<WorkflowDefinitionV1, 'inputs'>,
  supplied: Readonly<Record<string, JsonValue>> | undefined, originSession?: ActionSessionAddressV1): Record<string, JsonValue> {
  const inputs = { ...supplied };
  for (const field of definition.inputs) {
    if (!Object.hasOwn(inputs, field.name) && field.defaultFrom === 'origin_session' && originSession) {
      inputs[field.name] = { ...originSession };
    }
  }
  return inputs;
}

type WorkflowInputStepsV1 = Pick<WorkflowDefinitionV1, 'inputs'> & Partial<Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd' | 'starterOrigin'>>;

/** Refuses an existing Session chosen for a step that works somewhere else. A Run and a saved trigger ask the same. */
export function assertWorkflowInputSessionsV1(definition: WorkflowInputStepsV1, inputs: Readonly<Record<string, JsonValue>> | undefined): void {
  const { blocks, defaults } = definition;
  if (!blocks || !defaults) return;
  for (const field of definition.inputs) {
    if (!field.inputType || !('hostType' in field.inputType) || field.inputType.hostType !== 'agentParticipant') continue;
    const value = inputs?.[field.name] ?? field.default;
    if (![value].flat().some(choice => normalizeAuthoredExecutableParticipantSelectionV1(choice)?.kind === 'session')) continue;
    const blockId = findWorkflowStepRefusingSessionV1({ ...definition, blocks, defaults }, field.name);
    if (blockId !== undefined) throw new WorkflowInputErrorV1(field.name, 'invalid_input', { blockId,
      message: 'This step works in its own folder, such as a new worktree. Choose an Agent or a model for it, not an existing Session.' });
  }
}

/** Exact source binding shared by direct, trigger and nested-frame admission. */
export async function resolveWorkflowContextInputsV1(params: Readonly<{
  definition: WorkflowInputStepsV1; inputs: Readonly<Record<string, JsonValue>> | undefined;
  originSessionId?: string; resolveSessionTarget?: ResolveWorkflowSessionTargetV1;
}>): Promise<Record<string, JsonValue>> {
  let origin: WorkflowResolvedSessionTargetV1 | null | undefined;
  const supplied = { ...params.inputs };
  for (const field of params.definition.inputs) {
    if (!Object.hasOwn(supplied, field.name) && field.defaultFrom === 'origin_session' && params.originSessionId) {
      origin ??= await params.resolveSessionTarget?.(params.originSessionId) ?? null;
      if (!origin || origin.address.sessionId !== params.originSessionId) throw workflowInputErrorV1(field.name, 'invalid_input');
      supplied[field.name] = { ...origin.address };
    }
  }
  const inputs = resolveWorkflowRunStartInputsV1(params.definition, supplied);
  for (const field of params.definition.inputs) {
    if (inputs[field.name] !== undefined && field.conflictsWith?.some(name => inputs[name] !== undefined)) {
      throw workflowInputErrorV1(field.name, 'invalid_input');
    }
  }
  for (const field of params.definition.inputs) {
    const value = inputs[field.name];
    if (value === undefined || !field.inputType || !('hostType' in field.inputType)
      || !field.defaultFrom && field.inputType.hostType !== 'agentParticipant') continue;
    if (field.inputType.hostType === 'agentParticipant' && field.multiple && !Array.isArray(value)) {
      throw workflowInputErrorV1(field.name, 'invalid_input');
    }
    const validation = validateInputFieldSchema({ field: workflowInputToFieldHint(field), value });
    if (validation.status !== 'valid') throw workflowInputErrorV1(field.name, 'invalid_input');
    inputs[field.name] = validation.value;
    if (field.multiple && Array.isArray(validation.value)) {
      if (field.minItems !== undefined && validation.value.length < field.minItems
        || field.uniqueItems && hasDuplicateStrictJsonValues(validation.value)) {
        throw workflowInputErrorV1(field.name, 'invalid_input');
      }
    }
  }
  assertWorkflowInputSessionsV1(params.definition, inputs);
  return inputs;
}

export class WorkflowInputErrorV1 extends Error {
  readonly code = 'invalid_input';
  readonly issues: readonly WorkflowValidationIssue[];
  readonly details: Readonly<{ issues: readonly WorkflowValidationIssue[] }>;
  constructor(name: string, issueCode: 'invalid_input' | 'missing_reference', refusal?: Readonly<{ message: string; blockId: string }>) {
    const missingInput = issueCode === 'missing_reference'
      ? `Choose a value for the required Workflow input "${name}".` : undefined;
    super(refusal?.message ?? missingInput ?? 'invalid_input');
    this.issues = [{ code: issueCode,
      path: `/inputs/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`, severity: 'error',
      message: refusal?.message ?? missingInput ?? 'The selected input is unavailable or invalid.',
      ...(refusal ? { blockId: refusal.blockId } : {}) }];
    this.details = { issues: this.issues };
  }
}

export function workflowInputErrorV1(name: string, issueCode: 'invalid_input' | 'missing_reference'): WorkflowInputErrorV1 {
  return new WorkflowInputErrorV1(name, issueCode);
}

export type WorkflowRunStartPreparationV1 = Readonly<{
  definition: WorkflowDefinitionV1;
  inputs?: Readonly<Record<string, JsonValue>>;
  source: Extract<WorkflowRunStartRequestV1['source'], { kind: 'inline' }>;
  project?: NonNullable<WorkflowRunAcceptedContextV1['workspaceTarget']>['project'];
  executionTarget?: NonNullable<WorkflowRunAcceptedContextV1['executionTarget']>;
  roleOverrides?: WorkflowRunAcceptedContextV1['roleOverrides'];
  metadata?: WorkflowRunStartRequestV1['metadata'];
  originSessionId?: string;
  origin?: WorkflowRunStartRequestV1['origin'];
  onComplete?: WorkflowRunStartRequestV1['onComplete'];
  /** Exact accepted Review roster; absent when retained participant facts are unavailable. */
  reviewReviewers?: readonly WorkflowReviewNewRoundReviewerV1[];
}>;

export type WorkflowReviewNewRoundReviewerV1 = Readonly<{
  id: string;
  reviewer: ReviewReviewerSelectionV1;
  continuity: 'continues' | 'fresh' | 'asked_again';
}>;

/** Another Run replays the frozen program, not its prior leaf executions. */
function projectWorkflowReviewNewRoundReviewersV1(
  accepted: WorkflowRunAcceptedContextV1 | WorkflowAcceptedSnapshotV1,
): readonly WorkflowReviewNewRoundReviewerV1[] | undefined {
  const parsed = ReviewStartInputSchema.safeParse(accepted.inputs.reviewInput);
  if (!parsed.success) return undefined;
  const leaves = new Map(accepted.materializedLeaves.filter(leaf => leaf.sourceKey === '$root')
    .map(leaf => [leaf.blockId, leaf]));
  const rows: WorkflowReviewNewRoundReviewerV1[] = [];
  const stages = reviewStepsForStartV1(parsed.data);
  for (const [stepIndex, stage] of stages.entries()) {
    for (const [reviewerIndex, reviewer] of stage.reviewers.entries()) {
      const id = reviewReviewerIdForSelectionV1(reviewerIndex, stepIndex);
      if (reviewer.kind === 'person') {
        rows.push({ id, reviewer, continuity: 'asked_again' });
        continue;
      }
      const leaf = leaves.get(id);
      if (!leaf) return undefined;
      if (reviewer.kind === 'engine') {
        const options = readReviewEngineOptionsV1({ reviewers: [reviewer], engines: parsed.data.engines });
        const runnerAgentTarget = reviewer.runnerAgentTarget ?? parsed.data.runnerAgentTarget;
        rows.push({ id, reviewer: Object.assign({}, reviewer,
          options === undefined ? {} : { options }, runnerAgentTarget ? { runnerAgentTarget } : {},
          reviewer.profileId ?? parsed.data.profileId ? { profileId: reviewer.profileId ?? parsed.data.profileId } : {},
          reviewer.profileSourceCustody ?? parsed.data.profileSourceCustody
            ? { profileSourceCustody: reviewer.profileSourceCustody ?? parsed.data.profileSourceCustody } : {}), continuity: 'fresh' });
        continue;
      }
      const { participant } = resolveWorkflowAcceptedStepSelectionV1(leaf, undefined, accepted.inputs);
      if (!participant) return undefined;
      rows.push({ id, reviewer, continuity: participant.kind === 'session' ? 'continues' : 'fresh' });
    }
  }
  return rows;
}

/** Existing, accessible Machines in the invocation's Home; callers own fresh access/reachability reads. */
export type WorkflowCombinedActionHostMachineV1 = Readonly<{ machineId: string; online: boolean }>;
export type WorkflowCombinedActionHostReviewV1 = Readonly<{
  machineId: string | null;
  machines: readonly WorkflowCombinedActionHostMachineV1[];
}>;
export const WorkflowCombinedActionHostReviewV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  machines: z.array(z.strictObject({ machineId: z.string().check(z.trim(), z.minLength(1)), online: z.boolean() })),
}));
export type WorkflowCombinedActionHostAdmissionV1 =
  | Readonly<{ kind: 'ready'; machineId: string }>
  | Readonly<{ kind: 'unavailable'; code: 'machine_unavailable'; machineId: string; role: 'controller' }>;
export type WorkflowCombinedActionHostResolutionV1 =
  | (WorkflowCombinedActionHostAdmissionV1 & Readonly<{ review: WorkflowCombinedActionHostReviewV1 }>)
  | Readonly<{ kind: 'selection_required'; review: WorkflowCombinedActionHostReviewV1 }>;

/** Re-admit the reviewed/accepted host at dispatch; never resolve defaults again after review. */
export function admitCombinedActionWorkflowHostV1(params: Readonly<{
  machineId: string;
  machines: readonly WorkflowCombinedActionHostMachineV1[];
  createdMachineIds?: readonly string[];
}>): WorkflowCombinedActionHostAdmissionV1 {
  if (params.createdMachineIds?.includes(params.machineId)
    || !params.machines.some(machine => machine.machineId === params.machineId && machine.online)) {
    return { kind: 'unavailable', code: 'machine_unavailable', machineId: params.machineId, role: 'controller' };
  }
  return { kind: 'ready', machineId: params.machineId };
}

/**
 * Combined Setup Action preparation. Feed ready.machineId
 * into the existing Workflow materializer's context and host-resolved project;
 * review is display data only, never authority or an Account preference.
 */
export function resolveCombinedActionWorkflowHostV1(params: Readonly<{
  machines: readonly WorkflowCombinedActionHostMachineV1[];
  createdMachineIds?: readonly string[];
  agentMachineId?: string;
  selectedMachineId?: string;
  actionId: 'machines.setup.apply'; targetMachineIds: readonly string[];
}>): WorkflowCombinedActionHostResolutionV1 {
  const created = new Set(params.createdMachineIds ?? []);
  const machines = params.machines.filter(machine => !created.has(machine.machineId));
  let machineId = params.selectedMachineId ?? params.agentMachineId;
  if (machineId === undefined) {
    const byId = new Map(machines.map(machine => [machine.machineId, machine]));
    machineId = params.targetMachineIds.find(id => byId.get(id)?.online);
  }
  if (machineId === undefined) {
    return { kind: 'selection_required',
      review: { machineId: null, machines } };
  }
  return { ...admitCombinedActionWorkflowHostV1({ machineId, machines }), review: { machineId, machines } };
}

function hasDuplicateStrictJsonValues(values: readonly JsonValue[]): boolean {
  if (values.length <= 1) return false;
  const seen = new Set<string>();
  for (const value of values) {
    const key = createCanonicalJsonSigningInput(value);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function applyStepExecutionTarget(
  block: WorkflowStep,
  target: WorkflowLeafExecutionTargetV1['kind'],
): WorkflowStep {
  const execution = block.execution ?? {};
  if (execution.executionTarget?.kind === target) return block;
  return { ...block, execution: { ...execution, executionTarget: { kind: target } } };
}

function applyWorkflowStepExecutionTargets(
  blocks: readonly WorkflowBlock[],
  targetsByBlockId: ReadonlyMap<string, WorkflowLeafExecutionTargetV1['kind']>,
): readonly WorkflowBlock[] {
  const rewriteList = (list: readonly WorkflowBlock[]): readonly WorkflowBlock[] => {
    let listChanged = false;
    const next = list.map((block): WorkflowBlock => {
      const target = targetsByBlockId.get(block.id);
      if (target !== undefined) {
        if (block.kind !== 'step') return block;
        const replacement = applyStepExecutionTarget(block, target);
        if (replacement !== block) listChanged = true;
        return replacement;
      }
      switch (block.kind) {
        case 'step':
        case 'action':
        case 'workflow':
        case 'wait':
        case 'code': {
          if (!block.onFailure?.steps) return block;
          const steps = rewriteList(block.onFailure.steps);
          if (steps === block.onFailure.steps) return block;
          listChanged = true;
          return { ...block, onFailure: { ...block.onFailure, steps: [...steps] } };
        }
        case 'finish':
          return block;
        case 'parallel': {
          let branchChanged = false;
          const branches = block.branches.map((branch): WorkflowParallelBranch => {
            const inner = rewriteList(branch.blocks);
            if (inner === branch.blocks) return branch;
            branchChanged = true;
            return { ...branch, blocks: inner };
          });
          if (!branchChanged) return block;
          listChanged = true;
          return { ...block, branches };
        }
        case 'loop': {
          const body = rewriteList(block.body);
          let repetition = block.repetition;
          if (block.repetition.kind === 'evaluate') {
            const evaluator = block.repetition.evaluator;
            const evalTarget = targetsByBlockId.get(evaluator.id);
            const replacement = evalTarget !== undefined
              ? (evaluator.kind === 'step' ? applyStepExecutionTarget(evaluator, evalTarget) : evaluator)
              : rewriteList([evaluator])[0]!;
            if (replacement !== evaluator && (replacement.kind === 'step' || replacement.kind === 'action')) {
              repetition = { ...block.repetition, evaluator: replacement };
            }
          }
          if (body === block.body && repetition === block.repetition) return block;
          listChanged = true;
          return { ...block, body, repetition };
        }
        case 'if': {
          const thenBlocks = rewriteList(block.then);
          const otherwiseBlocks = rewriteList(block.otherwise);
          if (thenBlocks === block.then && otherwiseBlocks === block.otherwise) return block;
          listChanged = true;
          return { ...block, then: thenBlocks, otherwise: otherwiseBlocks };
        }
        case 'group': {
          const body = rewriteList(block.body);
          const always = block.always && rewriteList(block.always);
          if (body === block.body && always === block.always) return block;
          listChanged = true;
          return { ...block, body, ...(always === undefined ? {} : { always }) };
        }
      }
    });
    return listChanged ? next : list;
  };
  return rewriteList(blocks);
}

/** One preparation owner for new starts and reviewed accepted-run repeats. Admission reopens replay authority. */
export function prepareWorkflowRunStartV1(params: Readonly<{
  definition: WorkflowDefinitionV1;
  acceptedContext?: WorkflowRunAcceptedContextV1 | WorkflowAcceptedSnapshotV1;
  inputs?: Readonly<Record<string, JsonValue>>;
  frozenChildren?: Extract<WorkflowRunStartRequestV1['source'], { kind: 'inline' }>['frozenChildren'];
  replay?: NonNullable<Extract<WorkflowRunStartRequestV1['source'], { kind: 'inline' }>['replay']>;
}>): WorkflowRunStartPreparationV1 {
  const accepted = params.acceptedContext;
  let targetByBlockId: Map<string, WorkflowLeafExecutionTargetV1['kind']> | undefined;
  for (const leaf of accepted?.materializedLeaves ?? []) {
    if (leaf.sourceKey === '$root' && leaf.kind === 'step') {
      targetByBlockId ??= new Map();
      targetByBlockId.set(leaf.blockId, leaf.executionTarget.kind);
    }
  }
  const blocks = targetByBlockId !== undefined
    ? applyWorkflowStepExecutionTargets(params.definition.blocks, targetByBlockId)
    : params.definition.blocks;
  const definition = blocks === params.definition.blocks ? params.definition : { ...params.definition, blocks };
  const originSessionId = accepted && 'origin' in accepted && accepted.origin && 'originSessionId' in accepted.origin
    ? accepted.origin.originSessionId : undefined;
  const discussion = accepted && 'origin' in accepted ? accepted.origin?.discussion : undefined;
  const reviewReviewers = accepted && params.replay?.intent === 'another_round'
    ? projectWorkflowReviewNewRoundReviewersV1(accepted) : undefined;
  const { onRunFailure, alwaysAtEnd, pathPatterns, ...inlineDefinitionRest } = definition;
  return {
    definition,
    inputs: params.inputs ?? accepted?.inputs,
    source: {
      kind: 'inline',
      definition: {
        ...inlineDefinitionRest,
        ...(pathPatterns === undefined ? {} : { pathPatterns: [...pathPatterns] }),
        inputs: [...definition.inputs],
        blocks: [...definition.blocks],
        ...(onRunFailure === undefined ? {} : { onRunFailure: [...onRunFailure] }),
        ...(alwaysAtEnd === undefined ? {} : { alwaysAtEnd: [...alwaysAtEnd] }),
      },
      ...(params.frozenChildren === undefined ? {} : { frozenChildren: params.frozenChildren }),
      ...(params.replay === undefined ? {} : { replay: params.replay }),
    },
    ...(reviewReviewers === undefined ? {} : { reviewReviewers }),
    ...(accepted === undefined ? {} : {
      ...(accepted.workspaceTarget ? { project: accepted.workspaceTarget.project } : {}),
      ...(accepted.executionTarget ? { executionTarget: accepted.executionTarget } : {}),
      ...(accepted.roleOverrides === undefined ? {} : { roleOverrides: accepted.roleOverrides }),
      ...(accepted.metadata == null ? {} : { metadata: accepted.metadata }),
      ...(originSessionId ? { originSessionId } : {}),
      ...(discussion ? { origin: { kind: 'discussion' as const, discussion: discussion.discussion,
        addressingMessageId: discussion.messageId } } : {}),
    }),
  };
}

export function assertWorkflowInputNamesV1(known: ReadonlySet<string>, names: readonly string[]): void {
  for (const name of names) if (!known.has(name)) throw workflowInputErrorV1(name, 'invalid_input');
}

/** Declared input/default admission shared by every start surface. */
export function resolveWorkflowRunStartInputsV1(definition: WorkflowInputStepsV1, supplied: Readonly<Record<string, JsonValue>> | undefined, admission?: 'trigger'): Record<string, JsonValue> {
  const inputs: Record<string, JsonValue> = {};
  const known = new Set(definition.inputs.map(input => input.name));
  assertWorkflowInputNamesV1(known, Object.keys(supplied ?? {}));
  for (const input of definition.inputs) {
    const value = supplied && Object.prototype.hasOwnProperty.call(supplied, input.name) ? supplied[input.name] : input.default;
    if (value === undefined) {
      if (input.required) throw workflowInputErrorV1(input.name, 'missing_reference');
      continue;
    }
    if ((input.valueType === 'string' && typeof value !== 'string')
      || (input.valueType === 'number' && typeof value !== 'number')
      || (input.valueType === 'boolean' && typeof value !== 'boolean')
      || (input.enum !== undefined && (typeof value !== 'string' || !input.enum.includes(value)))) throw workflowInputErrorV1(input.name, 'invalid_input');
    if (isWorkflowSessionListInputV1(input)) {
      const addresses = readWorkflowInputSessionListV1(value, input);
      if (!addresses) throw workflowInputErrorV1(input.name, 'invalid_input');
      inputs[input.name] = addresses;
    } else {
      inputs[input.name] = value;
    }
  }
  if (definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN && known.has('answer')) {
    if (inputs.answer === undefined) {
      if (!(supplied && Object.hasOwn(supplied, 'measurement')) && !readSavedExperimentCommandsV1(definition).measurement) {
        throw workflowInputErrorV1('measurement', 'missing_reference');
      }
    } else {
      if (!WorkflowVisitorAddressInputV1Schema.safeParse(inputs.answer).success) throw workflowInputErrorV1('answer', 'invalid_input');
      if (!WorkflowVisitorSharesV1Schema.safeParse(inputs.shares).success) throw workflowInputErrorV1('shares', 'invalid_input');
      const comparison = WorkflowVisitorComparisonV1Schema.safeParse(inputs.comparison);
      if (!comparison.success) throw workflowInputErrorV1('comparison', 'invalid_input');
      if (inputs.goodEnough != null) {
        const measures = [comparison.data.goal, ...comparison.data.furtherGoals];
        if (!findWorkflowVisitorGoalMeasureV1(WorkflowGoalConditionWithoutSourceV1Schema.safeParse(inputs.goodEnough).data, measures)) {
          throw new WorkflowInputErrorV1('goodEnough', 'invalid_input', { blockId: 'visitor-plan',
            message: `goodEnough must be a measure with proof "self" that names what the site counts, in its own unit: ${
              measures.map(({ id, unit }) => `measure "${id}", unit "${unit}"`).join(' or ')}. A rate is a share from 0 to 1.` });
        }
      }
      if (typeof inputs.maxRounds !== 'number' || !Number.isSafeInteger(inputs.maxRounds) || inputs.maxRounds < 1) {
        throw workflowInputErrorV1('maxRounds', 'invalid_input');
      }
      for (const name of ['roundDays', 'readingAfterDays'] as const) {
        if (inputs[name] === undefined) throw workflowInputErrorV1(name, 'missing_reference');
      }
      const bindOnStart = admission === 'trigger';
      if (!bindOnStart && inputs.endsAtMs == null) throw workflowInputErrorV1('endsAtMs', 'missing_reference');
      if (bindOnStart && inputs.visitorDurationMs == null) throw workflowInputErrorV1('visitorDurationMs', 'missing_reference');
      const endsAtMs = bindOnStart ? null : inputs.endsAtMs;
      const timing = WorkflowVisitorTimingV1Schema.safeParse({
        roundDays: inputs.roundDays, readingAfterDays: inputs.readingAfterDays, endsAtMs, durationMs: inputs.visitorDurationMs,
      });
      if (!timing.success) throw workflowInputErrorV1(timing.error.issues[0]?.path[0]?.toString() ?? 'endsAtMs', 'invalid_input');
      const plan = timing.data.endsAtMs === null
        ? planWorkflowVisitorDurationV1(timing.data)
        : planWorkflowVisitorTimingV1({ ...timing.data, endsAtMs: timing.data.endsAtMs }, Date.now());
      if (!plan.ok) {
        const name = plan.reason === 'reading_before_enrollment_end' ? 'readingAfterDays' : plan.reason === 'invalid_duration' ? 'roundDays' : 'endsAtMs';
        throw new WorkflowInputErrorV1(name, 'invalid_input', { message: plan.reason, blockId: 'visitor-plan' });
      }
      inputs.endsAtMs = timing.data.endsAtMs;
    }
  }
  if (definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN && inputs.keepVersion) {
    const { keepVersion, mode, versions } = inputs;
    if (mode !== 'compare' || !WorkflowCommittedRevisionV1Schema.safeParse(keepVersion).success
      || !Array.isArray(versions) || !versions.some(version => version && typeof version === 'object'
        && !Array.isArray(version) && version.revision === keepVersion)) throw workflowInputErrorV1('keepVersion', 'invalid_input');
  }
  return inputs;
}
