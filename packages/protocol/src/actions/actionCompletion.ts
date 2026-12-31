import { ACTION_INVOKE_ACTION_ID_V1, MACHINES_COMMAND_RUN_ACTION_ID_V1 } from './actionIds.js';
import { isWorkflowReadingReportActionV1 } from '../workflows/workflowReportDeclarationV1.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from './projectActionIdsV1.js';
import { WorkflowRunnerReadingV1Schema } from '../workflows/commandOutputV1.js';
import { WorkflowReadingV1Schema, type WorkflowAddressedReadingV1 } from '../workflows/workflowReadingV1.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { EXECUTION_RUN_KIND_BY_INTENT } from '../execution/runs/startRequest.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

import { isJsonObject, sameStrictJsonValue, projectNativeJsonValueForTransport, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { validateExecutionRunProfileResult } from '../execution/runs/resultContract.js';
import { normalizePluginJsonSchema } from '../plugins/actions/protocolComposableSchema.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/jsonSchema.js';
import { zodSchemaToJsonSchemaObject } from './actionInputJsonSchema.js';
import { isActionOutcomeUnknownErrorCodeV1, isActionRefusedBeforeEffectV1, readActionErrorCodeV1, type ActionExecuteFailure, type ActionExecuteResult, type ActionFailureCauseV1 } from './actionExecutionResult.js';
import { readActionFailureEnvelope } from './executor/actionFailureEnvelope.js';
import type { ExecutionRunGetResponse } from '../execution/runs/responseSchemas.js';
import { ExecutionRunUsageV1Schema, type ExecutionRunUsageV1 } from '../execution/runs/runPrimitives.js';
import { ExecutionRunStartRunCreationSchema, type ExecutionRunStartRunCreation } from '../execution/runs/responseSchemas.js';
import { ExecutionRunOutputObservationSchema, type ExecutionRunOutputObservation } from '../reviews/reviewNarration.js';
import { ScmDiffSummaryGenerateOutputSchema, type ScmDiffSummaryReviewRun } from '../scm/diffSummary.js';
import { ScmDiffSummaryResultErrorCodeSchema } from '../scm/diffSummaryResult.js';
import { projectReviewQuestionSummaryV1, projectReviewRunReasonV1, ReviewPublicationEvidenceSchema, type ReviewPublicationMaterialization, ReviewReviewerOutcomeV1Schema, type ReviewReviewerOutcomeV1 } from '../reviews/reviewPublicationEvidence.js';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from './operations/v1.js';
import { DeploymentExecutionFailureDetailsV1Schema } from '../deployments/deploymentReceiptEventsV1.js';
import type { DeploymentReceiptResultV1 } from '../deployments/deploymentActionsV1.js';
import type { WorkflowRunWaitResultV1 } from '../workflows/actionsV1.js';
import { isTerminalAutomationRunStateV3 } from '../automations/automationRunStateV3.js';

import { projectSessionRuntimeIssueMetadataV1 } from '../sessions/control/runtimeIssueMetadataV1.js';
import { SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '../sessions/control/runtimeIssueV1.js';

export type ActionCompletionRun = Readonly<{ key: string; runId: string; sessionId?: string; observation?: ExecutionRunOutputObservation }>;
export type ActionCompletionLaunchFailure = Readonly<{ key: string; errorCode: string; runCreation: ExecutionRunStartRunCreation }>;
export type ReviewRunMaterialization = ReviewPublicationMaterialization;

/** Terminal evidence supplied by the execution-run observation owner, never an Action poll. */
export type ExecutionRunTerminalObservation = (
  | Readonly<{
    kind: 'completed'; result: JsonValue;
    reviewedFingerprint?: string | null;
    commentIds?: readonly string[];
    materialization?: ReviewRunMaterialization;
    reviewOutcome?: ReviewReviewerOutcomeV1['reviewOutcome'];
    quality?: ReviewReviewerOutcomeV1['quality'];
    reviewReason?: NonNullable<ReturnType<typeof projectReviewRunReasonV1>>;
  }>
  | Readonly<{ kind: 'failed'; code: string; error?: string; failureCause?: ActionFailureCauseV1; inputDispatch?: 'not_attempted'; runtimeIssueV1?: SessionRuntimeIssueV1; reviewedRuns?: readonly ScmDiffSummaryReviewRun[] }>
  | Readonly<{ kind: 'cancelled'; code?: string; reviewedRuns?: readonly ScmDiffSummaryReviewRun[] }>
  | Readonly<{ kind: 'outcome_uncertain'; code: string }>) & Readonly<{ questionSummary?: ReviewReviewerOutcomeV1['questionSummary'] }>;
/** A settled run carries its own start and finish from the run record, in epoch ms. */
export type ExecutionRunTerminalObservationWithTiming = ExecutionRunTerminalObservation & Readonly<{ startedAt?: number; finishedAt?: number;
  /** What the Run reported using; absent when it reported nothing. */
  usage?: ExecutionRunUsageV1 }>;
/** Transport loss leaves exact accepted Run correspondence available for a later observation. */
export type ActionCompletionRunObservation = ExecutionRunTerminalObservationWithTiming
  | Readonly<{ kind: 'observation_pending'; code: string }>;

type NativeRunSnapshot = Readonly<{
  run: Pick<ExecutionRunGetResponse['run'], 'status' | 'error'> & Partial<Pick<ExecutionRunGetResponse['run'], 'startedAtMs' | 'finishedAtMs'>>;
  reviewFindings?: ExecutionRunGetResponse['reviewFindings'];
  latestToolResult?: unknown;
  structuredMeta?: ExecutionRunGetResponse['structuredMeta'];
  usage?: ExecutionRunGetResponse['usage'];
}>;

/** Adapts a validated native terminal snapshot, not a polling Action or raw findings. */
export function readActionCompletionRunObservationV1(native: NativeRunSnapshot,
  observation?: ExecutionRunOutputObservation): ExecutionRunTerminalObservationWithTiming {
  const settled = readNativeRunTerminalObservation(native, observation);
  if (settled.kind === 'outcome_uncertain') return settled;
  const questionSummary = projectReviewQuestionSummaryV1(native.reviewFindings ?? native.structuredMeta?.payload ?? native.latestToolResult);
  return { ...settled, ...(questionSummary ? { questionSummary } : {}), ...(native.run.startedAtMs === undefined ? {} : { startedAt: native.run.startedAtMs }),
    ...(native.run.finishedAtMs === undefined ? {} : { finishedAt: native.run.finishedAtMs }),
    ...(native.usage ? { usage: native.usage } : {}) };
}

function readNativeRunTerminalObservation(native: NativeRunSnapshot, observation?: ExecutionRunOutputObservation): ExecutionRunTerminalObservation {
  const runtimeIssueV1 = native.run.error?.runtimeIssueV1;
  const runtimeEvidence = runtimeIssueV1 ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(runtimeIssueV1) } : {};
  if (observation) {
    if (native.run.error?.code === 'execution_run_send_outcome_unknown') {
      return { kind: 'outcome_uncertain', code: native.run.error.code };
    }
    const tool = native.latestToolResult;
    const raw = native.structuredMeta?.kind === EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary ? native.structuredMeta.payload
      : tool;
    const output = createStoredReadSchema(ScmDiffSummaryGenerateOutputSchema).safeParse(raw);
    const matches = output.success && output.data.comparison?.id === observation.comparisonId
      && (!observation.resultId || output.data.resultId === observation.resultId);
    // A refused/cancelled prose operation does not erase genuine reviewer
    // evidence. Its saved revision need not advance for that earlier fact.
    const reviewedRuns = matches && output.data.producer?.kind === 'review'
      ? output.data.producer.reviewedRuns?.filter((run) => !run.comparisonId || run.comparisonId === observation.comparisonId)
      : undefined;
    const reviewEvidence = reviewedRuns?.length ? { reviewedRuns } : {};
    const publicationFailure = ScmDiffSummaryResultErrorCodeSchema.safeParse(native.run.error?.code);
    if (publicationFailure.success) return { kind: 'failed', code: publicationFailure.data, ...runtimeEvidence, ...reviewEvidence };
    if (matches
      && (observation.afterRevision === undefined || output.data.revision !== undefined && output.data.revision > observation.afterRevision)) {
      const state = output.data.outputs?.[observation.kind === 'scm_diff_summary' ? observation.output : 'walkthrough']?.state;
      if (state && state !== 'pending' && state !== 'writing') {
        return { kind: 'completed', result: projectNativeJsonValueForTransport(output.data) };
      }
    }
    if (native.run.status === 'failed' || native.run.status === 'timeout') {
      return { kind: 'failed', code: native.run.error?.code ?? 'execution_run_failed', ...runtimeEvidence, ...reviewEvidence };
    }
    if (native.run.status === 'cancelled') return { kind: 'cancelled', ...reviewEvidence };
    if (native.run.status === 'succeeded') return { kind: 'outcome_uncertain', code: 'execution_run_result_unavailable' };
    return { kind: 'outcome_uncertain', code: 'execution_run_output_not_settled' };
  }
  if (native.run.status === 'failed' || native.run.status === 'timeout') {
    const error = native.run.error;
    if (error && isActionOutcomeUnknownErrorCodeV1(error.code)) return { kind: 'outcome_uncertain', code: error.code };
    return { kind: 'failed', code: error?.code ?? 'execution_run_failed',
      ...(error?.message === undefined ? {} : { error: error.message }),
      ...(error?.failureCause === undefined ? {} : { failureCause: error.failureCause }),
      ...(error?.inputDispatch ? { inputDispatch: error.inputDispatch } : {}), ...runtimeEvidence };
  }
  if (native.run.status === 'cancelled') {
    const code = native.run.error?.code;
    return { kind: 'cancelled', ...(code === undefined ? {} : { code }) };
  }
  if (native.run.status !== 'succeeded') return { kind: 'outcome_uncertain', code: 'execution_run_not_terminal' };
  let result: JsonValue;
  try { result = projectNativeJsonValueForTransport(native.latestToolResult); }
  catch { return { kind: 'outcome_uncertain', code: 'execution_run_result_unavailable' }; }
  const evidence = createStoredReadSchema(ReviewPublicationEvidenceSchema).safeParse(result);
  const review = evidence.success ? evidence.data : undefined;
  const reviewReason = projectReviewRunReasonV1(native.run, review?.reviewOutcome);
  return { kind: 'completed', result, ...review, ...(reviewReason ? { reviewReason } : {}) };
}

/** Unknown admission is settled uncertainty; only missing completion evidence remains pending. */
export function isActionCompletionRunObservationPendingV1(observation: ExecutionRunTerminalObservation): boolean {
  return observation.kind === 'outcome_uncertain'
    && (observation.code === 'execution_run_output_not_settled' || observation.code === 'execution_run_not_terminal');
}

export type ActionCompletionOperation = Readonly<{ key: string; serverId: string; machineId: string; operationId: string }>;
export type ActionCompletionWorkflow = Readonly<{ key: string; runId: string }>;
export type ActionCompletionContextV1 = Readonly<{
  serverId?: string | null;
  /** The admitted invocation's frozen input, also retained by Workflow recovery. */
  input?: unknown;
}>;

export type ExecutionRunCompletionDeclaration = Readonly<{
  awaits: 'execution_runs';
  /** The Action's outcome follows the Runs, with partial success returned as data. */
  settleFromRuns?: true;
  launched: (output: unknown, purpose?: 'input' | 'stored') => Readonly<{
    runs: readonly ActionCompletionRun[];
    failed: readonly ActionCompletionLaunchFailure[];
  }>;
  terminalOutputSchema: z.ZodMiniType;
  terminal: (output: unknown, runs: readonly Readonly<
    ActionCompletionRun & { outcome: ExecutionRunTerminalObservationWithTiming }
  >[], purpose?: 'input' | 'stored') => unknown;
}>;

type OperationCompletionDeclaration = Readonly<{
  awaits: 'action_operations';
  /** Whether a direct response carries evidence of a terminal operation failure. */
  terminalFailure?: (failure: Pick<ActionExecuteFailure, 'errorCode' | 'details'>) => boolean;
  /** Explicit producer evidence that no finite launch is required. Never readiness. */
  immediateResultSchema?: z.ZodMiniType;
  launched: (output: unknown, context?: ActionCompletionContextV1) => Readonly<{
    operations: readonly ActionCompletionOperation[];
  }>;
  terminalOutputSchema: z.ZodMiniType;
  terminal: (output: unknown, operations: readonly Readonly<
    ActionCompletionOperation & { operation: ActionOperationSnapshotV1 }
  >[]) => unknown;
}>;
type WorkflowCompletionDeclaration = Readonly<{
  awaits: 'workflow_runs';
  immediateResultSchema?: z.ZodMiniType;
  /** Direct starts retain their existing native completion owner. */
  executionRuns?: ExecutionRunCompletionDeclaration;
  launched: (output: unknown, context?: ActionCompletionContextV1) => Readonly<{
    workflows: readonly ActionCompletionWorkflow[];
  }>;
  terminalOutputSchema: z.ZodMiniType;
  terminal: (output: unknown, workflows: readonly Readonly<
    ActionCompletionWorkflow & { workflow: WorkflowRunWaitResultV1 }
  >[]) => unknown;
}>;
export type ActionCompletionDeclaration = ExecutionRunCompletionDeclaration | OperationCompletionDeclaration | WorkflowCompletionDeclaration;

export const ActionCompletionContractV1Schema = lazyZodSchema(() => z.strictObject({
  awaits: z.enum(['execution_runs', 'action_operations', 'workflow_runs']),
  terminalOutputSchema: PluginJsonSchemaV2Schema,
}));
export type ActionCompletionContractV1 = z.infer<typeof ActionCompletionContractV1Schema>;

const ActionCompletionRunSchema = lazyZodSchema(() => z.strictObject({ key: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)),
  sessionId: z.optional(z.string().check(z.minLength(1))),
  observation: z.optional(ExecutionRunOutputObservationSchema),
}));
const ActionCompletionLaunchesSchema = lazyZodSchema(() => z.strictObject({
  runs: z.array(ActionCompletionRunSchema),
  failed: z.array(z.strictObject({ key: z.string().check(z.minLength(1)), errorCode: z.string().check(z.minLength(1)), runCreation: ExecutionRunStartRunCreationSchema })),
}));
const ActionCompletionOperationSchema = lazyZodSchema(() => z.strictObject({
  key: z.string().check(z.minLength(1)), serverId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.string().check(z.trim(), z.minLength(1)), operationId: z.string().check(z.trim(), z.minLength(1)),
}));
const ActionCompletionOperationLaunchesSchema = lazyZodSchema(() => z.strictObject({
  operations: z.array(ActionCompletionOperationSchema).check(z.minLength(1)),
}));
const ActionCompletionWorkflowSchema = lazyZodSchema(() => z.strictObject({
  key: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)),
}));
const ActionCompletionWorkflowLaunchesSchema = lazyZodSchema(() => z.strictObject({
  workflows: z.array(ActionCompletionWorkflowSchema),
}));
export const ActionCompletionStateV1Schema = lazyZodSchema(() => z.strictObject({
  output: StrictJsonValueSchema,
  awaitedRuns: z.optional(z.array(ActionCompletionRunSchema).check(z.minLength(1))),
  awaitedOperations: z.optional(z.array(ActionCompletionOperationSchema).check(z.minLength(1))),
  awaitedWorkflows: z.optional(z.array(ActionCompletionWorkflowSchema).check(z.minLength(1))),
}).check(z.refine(state => [state.awaitedRuns, state.awaitedOperations, state.awaitedWorkflows].filter(owner => owner !== undefined).length === 1, {
  message: 'Completion retains exactly one observation owner.',
})));
export type ActionCompletionStateV1 = z.infer<typeof ActionCompletionStateV1Schema>;

export type ActionCompletionResult =
  | Readonly<{ kind: 'completed'; value: JsonValue }>
  | Readonly<{ kind: 'skipped'; errorCode: string; value?: JsonValue }>
  | Readonly<{ kind: 'failed'; errorCode: string; error?: string; value?: JsonValue; failureCause?: ActionFailureCauseV1; terminalFailure?: true }>
  | Readonly<{ kind: 'cancelled'; errorCode: 'cancelled'; value?: JsonValue }>
  | Readonly<{ kind: 'outcome_uncertain'; errorCode: 'outcome_uncertain'; value?: JsonValue }>;

type ActionCompletionObservationResult = (ActionCompletionResult
  | Readonly<{ kind: 'observation_pending'; errorCode: string; value?: never }>)
  & Readonly<{ observationOutput?: JsonValue }>;

// The independently validated launch receipt stays readable to older readers.
// Terminal sibling evidence stays here while the attempt waits for another Run.
const RetainedFanoutObservationSchema = lazyZodSchema(() => {
  const common = {
    startedAt: ReviewReviewerOutcomeV1Schema.shape.startedAt,
    finishedAt: ReviewReviewerOutcomeV1Schema.shape.finishedAt,
    questionSummary: ReviewReviewerOutcomeV1Schema.shape.questionSummary,
    usage: z.optional(ExecutionRunUsageV1Schema),
  };
  return z.array(z.strictObject({
    key: ActionCompletionRunSchema.shape.key,
    runId: ActionCompletionRunSchema.shape.runId,
    outcome: z.discriminatedUnion('kind', [
      z.strictObject({ ...common, kind: z.literal('completed'), result: StrictJsonValueSchema }),
      z.strictObject({ ...common, kind: z.literal('failed'), code: z.string(),
        error: ReviewReviewerOutcomeV1Schema.shape.error, failureCause: ReviewReviewerOutcomeV1Schema.shape.failureCause,
        runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema) }),
      z.strictObject({ ...common, kind: z.literal('cancelled'), code: z.optional(z.string()) }),
    ]),
  }));
});

export function readActionCompletionPendingObservationCodeV1(output: JsonValue | undefined): string | undefined {
  return isJsonObject(output) && typeof output.pendingRunObservationCode === 'string'
    ? output.pendingRunObservationCode : undefined;
}

function readActionCompletionLaunchOutput(output: JsonValue): JsonValue {
  if (!isJsonObject(output) || !Object.hasOwn(output, 'pendingRunObservationCode') && !Object.hasOwn(output, 'retainedRunObservations')) return output;
  const { pendingRunObservationCode: _code, retainedRunObservations: _observations, ...launch } = output;
  return launch;
}

const frozenActionCompletionCache = new WeakMap<ActionCompletionDeclaration, ActionCompletionContractV1>();

function deepFreezeContractValue<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeContractValue(child);
  return value;
}

export function freezeActionCompletionContractV1(declaration: ActionCompletionDeclaration): ActionCompletionContractV1 {
  const cached = frozenActionCompletionCache.get(declaration);
  if (cached) return cached;
  const frozen: ActionCompletionContractV1 = deepFreezeContractValue({
    awaits: declaration.awaits,
    terminalOutputSchema: normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(
      declaration.terminalOutputSchema, { target: 'draft-7', reused: 'ref' },
    )),
  });
  frozenActionCompletionCache.set(declaration, frozen);
  return frozen;
}

/** Separate runner evidence from the ordinary result before a Workflow validates or settles it. */
export function projectSettledActionReadingV1(
  actionId: string,
  value: JsonValue | undefined,
  context: Readonly<{
    declared: boolean;
    succeeded: boolean;
    invocation: WorkflowAddressedReadingV1['source']['invocation'];
    input: JsonValue | undefined;
  }>,
): Readonly<{ result: JsonValue | undefined; reading?: WorkflowAddressedReadingV1 }> {
  if (!context.declared) return { result: value };
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
    if (!context.succeeded || !isJsonObject(context.input)
      || context.input.requiredReadOnly !== true) return { result: value };
    const selected = PluginContributionIdentityV1Schema.safeParse(context.input.action);
    if (!selected.success) return { result: value };
    const parsed = WorkflowReadingV1Schema.safeParse(value);
    let reading: WorkflowAddressedReadingV1['reading'] = { kind: 'unavailable',
      reason: value === undefined ? 'missing_report' : 'malformed_report' };
    if (parsed.success) {
      if (parsed.data.kind === 'value') reading = parsed.data;
      else {
        const { nextSample: _sample, ...measured } = parsed.data;
        reading = measured;
      }
    }
    return {
      result: value,
      reading: {
        reading,
        source: { kind: 'catalog', invocation: context.invocation, action: selected.data },
      },
    };
  }
  if (!isWorkflowReadingReportActionV1(actionId)) return { result: value };
  let result = value;
  let report: JsonValue | undefined;
  if (actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 && isJsonObject(value)) {
    const { report: candidate, ...output } = value;
    report = candidate;
    result = output;
  } else if (actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1 && isJsonObject(value) && isJsonObject(value.operation)) {
    const operation = value.operation;
    if (operation.state === 'succeeded' && isJsonObject(operation.result)) {
      const { report: candidate, ...output } = operation.result;
      report = candidate;
      result = { ...value, operation: { ...operation, result: output } };
    } else if (operation.state === 'failed' && isJsonObject(operation.error) && isJsonObject(operation.error.details)) {
      const { report: candidate, ...details } = operation.error.details;
      report = candidate;
      result = { ...value, operation: { ...operation, error: { ...operation.error, details } } };
    }
  }

  const parsed = WorkflowRunnerReadingV1Schema.safeParse(report);
  const { reading, ...execution } = parsed.success ? parsed.data : {
    reading: { kind: 'unavailable', reason: report === undefined ? 'missing_report' : 'malformed_report' } as const,
    revision: 'unavailable', environment: 'unavailable', runner: 'unavailable',
  };
  return { result, reading: { reading, source: { ...execution, invocation: context.invocation } } };
}

export function prepareActionCompletionV1(
  declaration: ActionCompletionDeclaration | undefined,
  executed: ActionExecuteResult,
  context?: ActionCompletionContextV1,
): ActionCompletionResult
  | Readonly<{ kind: 'failed'; errorCode: string; error?: string; value?: JsonValue; failureCause?: ActionFailureCauseV1; noRunsLaunched: true }>
  | Readonly<{ kind: 'awaiting'; state: ActionCompletionStateV1 }> {
  if (!executed.ok) {
    const details = StrictJsonValueSchema.safeParse(executed.details);
    const noEffectAttempted = declaration !== undefined && isActionRefusedBeforeEffectV1(executed);
    return { kind: 'failed', errorCode: executed.errorCode, error: executed.error, ...(details.success ? { value: details.data } : {}),
      ...(executed.failureCause === undefined ? {} : { failureCause: executed.failureCause }),
      ...(noEffectAttempted ? { noRunsLaunched: true as const } : {}),
      ...(declaration?.awaits === 'action_operations' && declaration.terminalFailure?.(executed) ? { terminalFailure: true as const } : {}) };
  }
  let output: JsonValue;
  try {
    output = projectNativeJsonValueForTransport(executed.result);
  } catch {
    return { kind: 'failed', errorCode: 'invalid_action_output' };
  }
  if (!declaration) return { kind: 'completed', value: output };
  try {
    if (declaration.awaits === 'workflow_runs') {
      if (declaration.immediateResultSchema?.safeParse(output).success) return { kind: 'completed', value: output };
      const launched = ActionCompletionWorkflowLaunchesSchema.parse(declaration.launched(output, context));
      if (launched.workflows.length > 0) return { kind: 'awaiting', state: { output: output, awaitedWorkflows: launched.workflows } };
      if (!declaration.executionRuns) return { kind: 'outcome_uncertain', errorCode: 'outcome_uncertain' };
      declaration = declaration.executionRuns;
    }
    if (declaration.awaits === 'action_operations') {
      const immediate = declaration.immediateResultSchema?.safeParse(output);
      if (immediate?.success) return { kind: 'completed', value: output };
      const launched = ActionCompletionOperationLaunchesSchema.parse(declaration.launched(output, context));
      return { kind: 'awaiting', state: { output: output, awaitedOperations: launched.operations } };
    }
    output = readActionCompletionLaunchOutput(output);
    const launched = ActionCompletionLaunchesSchema.parse(declaration.launched(output));
    if (launched.runs.length === 0) {
      const firstFailed = launched.failed[0];
      const uncertainLaunches = declaration.settleFromRuns ? readUncertainLaunches(launched.failed) : [];
      const retained = declaration.settleFromRuns && launched.failed.length > 0
        ? readTerminalRunValue(declaration, output, [], freezeActionCompletionContractV1(declaration).terminalOutputSchema) : undefined;
      if (uncertainLaunches.length) return { kind: 'outcome_uncertain', errorCode: 'outcome_uncertain',
        value: withUncertainRunOutcomes(retained, uncertainLaunches) };
      const rawFailedItem = firstFailed && output && typeof output === 'object' && !Array.isArray(output)
        && Array.isArray((output as Readonly<Record<string, unknown>>).results)
        ? (output as Readonly<{ results: readonly unknown[] }>).results.find(
            (item) => item && typeof item === 'object' && !Array.isArray(item)
              && (item as Readonly<Record<string, unknown>>).ok === false
              && (item as Readonly<Record<string, unknown>>).key === firstFailed.key,
          )
        : undefined;
      const failedEnvelope = rawFailedItem ? readActionFailureEnvelope(rawFailedItem) : null;
      const hasExplicitError = rawFailedItem && typeof rawFailedItem === 'object' && !Array.isArray(rawFailedItem)
        && typeof (rawFailedItem as Readonly<Record<string, unknown>>).error === 'string'
        && ((rawFailedItem as Readonly<Record<string, unknown>>).error as string).trim().length > 0;
      const failedDetails = failedEnvelope?.details !== undefined
        ? StrictJsonValueSchema.safeParse(failedEnvelope.details)
        : undefined;
      return {
        kind: 'failed',
        errorCode: failedEnvelope?.errorCode ?? firstFailed?.errorCode ?? 'action_failed',
        ...(failedEnvelope && hasExplicitError ? { error: failedEnvelope.error } : {}),
        ...(retained !== undefined ? { value: retained } : failedDetails?.success ? { value: failedDetails.data } : {}),
        ...(failedEnvelope?.failureCause === undefined ? {} : { failureCause: failedEnvelope.failureCause }),
        ...(launched.failed.length > 0 && launched.failed.every((failure) => failure.runCreation === 'noRunCreated')
          ? { noRunsLaunched: true as const } : {}),
      };
    }
    // This fact must be persisted by the caller before invoking the observation phase.
    return { kind: 'awaiting', state: { output: output, awaitedRuns: launched.runs } };
  } catch {
    // The invoke has already happened: invalid launch correspondence cannot safely be retried.
    return { kind: 'outcome_uncertain', errorCode: 'outcome_uncertain' };
  }
}

type ResumeActionCompletionParams = Readonly<{
  actionId: string;
  completion: unknown;
  state: unknown;
  context?: ActionCompletionContextV1;
  resolveDeclaration: (actionId: string) => ActionCompletionDeclaration | undefined;
  observeRun?: (run: ActionCompletionRun) => Promise<ActionCompletionRunObservation>;
  observeOperation?: (operation: ActionCompletionOperation) => Promise<unknown>;
  observeWorkflow?: (workflow: ActionCompletionWorkflow) => Promise<unknown>;
}>;

/** A settled Action, with what the Runs it waited for reported using together. */
export async function resumeActionCompletionV1(
  params: ResumeActionCompletionParams,
): Promise<ActionCompletionObservationResult & Readonly<{ usage?: ExecutionRunUsageV1 }>> {
  const reports: Array<ExecutionRunUsageV1 | undefined> = [];
  const completion = await settleActionCompletion(params, usage => { reports.push(usage); });
  if (completion.kind === 'outcome_uncertain' || completion.kind === 'observation_pending'
    || !reports.some(report => report)) return completion;
  const { createWorkflowRunUsageAccumulatorV1 } = await import('../workflows/workflowProgressV1.js');
  const total = createWorkflowRunUsageAccumulatorV1();
  for (const report of reports) total.addReport(report);
  const usage = total.read();
  return usage ? { ...completion, usage } : completion;
}

async function settleActionCompletion(
  params: ResumeActionCompletionParams,
  reportUsage: (usage: ExecutionRunUsageV1 | undefined) => void,
): Promise<ActionCompletionObservationResult> {
  const uncertain = { kind: 'outcome_uncertain', errorCode: 'outcome_uncertain' } as const;
  const contract = createStoredReadSchema(ActionCompletionContractV1Schema).safeParse(params.completion);
  const state = createStoredReadSchema(ActionCompletionStateV1Schema).safeParse(params.state);
  if (!contract.success || !state.success) return uncertain;
  if (state.data.awaitedWorkflows) {
    try {
      const declaration = params.resolveDeclaration(params.actionId);
      if (contract.data.awaits !== 'workflow_runs' || declaration?.awaits !== 'workflow_runs' || !params.observeWorkflow) return uncertain;
      const launched = ActionCompletionWorkflowLaunchesSchema.parse(declaration.launched(state.data.output, params.context));
      if (!sameStrictJsonValue(launched.workflows, state.data.awaitedWorkflows)) return uncertain;
      // Workflow contracts themselves depend on completion correspondence. Resolve
      // their observation schema only after the module graph has initialized.
      const { WorkflowRunWaitResultV1Schema } = await import('../workflows/actionsV1.js');
      const observed = await Promise.all(state.data.awaitedWorkflows.map(async target => {
        const workflow = WorkflowRunWaitResultV1Schema.parse(await params.observeWorkflow!(target));
        if (workflow.run.id !== target.runId || workflow.observation !== 'terminal' || !isTerminalAutomationRunStateV3(workflow.run.state)) {
          throw new Error('workflow_terminal_observation_unavailable');
        }
        reportUsage(workflow.run.usageSummary);
        return { ...target, workflow };
      }));
      const failed = observed.find(({ workflow }) => workflow.run.state !== 'succeeded' && workflow.run.state !== 'cancelled' && workflow.run.state !== 'skipped');
      if (failed) return failed.workflow.run.state === 'outcome_uncertain' ? uncertain
        : { kind: 'failed', errorCode: failed.workflow.run.errorCode ?? 'action_failed' };
      if (observed.some(({ workflow }) => workflow.run.state === 'cancelled')) return { kind: 'cancelled', errorCode: 'cancelled' };
      const skipped = observed.find(({ workflow }) => workflow.run.state === 'skipped');
      if (skipped) {
        return {
          kind: 'skipped',
          errorCode: skipped.workflow.run.skippedReason ?? skipped.workflow.run.errorCode ?? 'no_work',
        };
      }
      const value = StrictJsonValueSchema.safeParse(declaration.terminal(state.data.output, observed));
      if (!value.success) return { kind: 'failed', errorCode: 'invalid_action_output' };
      const validated = validateExecutionRunProfileResult(value.data, { kind: 'json', schema: contract.data.terminalOutputSchema });
      return validated.ok ? { kind: 'completed', value: validated.value } : { kind: 'failed', errorCode: 'invalid_action_output' };
    } catch { return uncertain; }
  }
  if (contract.data.awaits === 'action_operations') {
    try {
      const declaration = params.resolveDeclaration(params.actionId);
      if (declaration?.awaits !== 'action_operations' || !state.data.awaitedOperations || !params.observeOperation) return uncertain;
      const launched = ActionCompletionOperationLaunchesSchema.parse(declaration.launched(state.data.output,
        { ...params.context, serverId: state.data.awaitedOperations[0]?.serverId }));
      if (!sameStrictJsonValue(launched.operations, state.data.awaitedOperations)) return uncertain;
      const observations = await Promise.all(state.data.awaitedOperations.map(async target => {
        const operation = ActionOperationSnapshotV1Schema.parse(await params.observeOperation!(target));
        if (operation.operationId !== target.operationId || operation.scope.machineId !== target.machineId
          || operation.actionId !== params.actionId
          || (operation.state === 'accepted' || operation.state === 'running') && !operation.setupReview) {
          throw new Error('action_operation_terminal_observation_unavailable');
        }
        return { ...target, operation };
      }));
      const value = StrictJsonValueSchema.safeParse(declaration.terminal(state.data.output, observations));
      if (!value.success) return { kind: 'failed', errorCode: 'invalid_action_output' };
      const review = observations.find(({ operation }) => operation.setupReview)?.operation.setupReview;
      if (review) {
        return { kind: 'failed', errorCode: review.code, value: value.data };
      }
      const validated = validateExecutionRunProfileResult(value.data, { kind: 'json', schema: contract.data.terminalOutputSchema });
      if (!validated.ok) return { kind: 'failed', errorCode: 'invalid_action_output' };
      const failure = observations.find(({ operation }) => operation.state === 'failed')?.operation;
      if (failure) return { kind: 'failed', errorCode: failure.error!.errorCode, error: failure.error!.error, value: validated.value,
        ...(failure.error!.failureCause === undefined ? {} : { failureCause: failure.error!.failureCause }) };
      if (observations.some(({ operation }) => operation.state === 'cancelled')) {
        return { kind: 'cancelled', errorCode: 'cancelled', value: validated.value };
      }
      return { kind: 'completed', value: validated.value };
    } catch { return uncertain; }
  }
  if (!state.data.awaitedRuns || !params.observeRun) return uncertain;
  const observeRun = params.observeRun;
  const output = readActionCompletionLaunchOutput(state.data.output);
  const clearedObservation = output === state.data.output ? {} : { observationOutput: output };
  let declaration: ExecutionRunCompletionDeclaration | undefined;
  let launchFailures: readonly ActionCompletionLaunchFailure[];
  try {
    const current = params.resolveDeclaration(params.actionId);
    declaration = current?.awaits === 'workflow_runs' ? current.executionRuns : current?.awaits === 'execution_runs' ? current : undefined;
    if (!declaration || declaration.awaits !== 'execution_runs') return uncertain;
    const launches = ActionCompletionLaunchesSchema.parse(declaration.launched(output, 'stored'));
    if (!sameStrictJsonValue(launches.runs, state.data.awaitedRuns)) return uncertain;
    launchFailures = launches.failed;
  } catch {
    return uncertain;
  }
  const saved = declaration.settleFromRuns && isJsonObject(state.data.output)
    ? createStoredReadSchema(RetainedFanoutObservationSchema).safeParse(state.data.output.retainedRunObservations) : undefined;
  const priorByKey = new Map((saved?.success ? saved.data : []).map(entry => [entry.key, entry]));
  // The exact terminal observation stays authoritative if the native Run later becomes unavailable.
  const observed = await Promise.all(state.data.awaitedRuns.map(async (run) => {
    const prior = priorByKey.get(run.key);
    if (prior?.runId === run.runId) return { ...run, outcome: prior.outcome };
    try {
      return { ...run, outcome: await observeRun(run) };
    } catch (error) {
      return { ...run, outcome: { kind: 'observation_pending' as const,
        code: readActionErrorCodeV1(error) ?? 'execution_run_observation_unavailable' } };
    }
  }));
  const runs: Array<ActionCompletionRun & { outcome: ExecutionRunTerminalObservationWithTiming }> = [];
  const uncertainOutcomes = readUncertainLaunches(launchFailures);
  let resultLost = uncertainOutcomes.length > 0;
  let pendingObservationCode: string | undefined;
  for (const { outcome, ...run } of observed) {
    if (outcome.kind === 'observation_pending' || outcome.kind === 'outcome_uncertain') {
      const { key, runId } = run;
      uncertainOutcomes.push({ key, runId, errorCode: outcome.code });
      if (outcome.kind === 'observation_pending') {
        pendingObservationCode ??= outcome.code;
      } else {
        resultLost = true;
      }
    } else {
      reportUsage(outcome.usage);
      runs.push({ ...run, outcome });
    }
  }
  if (pendingObservationCode && !resultLost) {
    const observations = declaration.settleFromRuns && runs.length
      ? createStoredReadSchema(RetainedFanoutObservationSchema).safeParse(runs.map(({ key, runId, outcome }) => ({ key, runId, outcome })))
      : undefined;
    return { kind: 'observation_pending', errorCode: pendingObservationCode,
      ...(isJsonObject(output) ? { observationOutput: projectNativeJsonValueForTransport({
        ...output, pendingRunObservationCode: pendingObservationCode,
        ...(observations?.success ? { retainedRunObservations: observations.data } : {}),
      }) } : {}) };
  }
  if (uncertainOutcomes.length && !declaration.settleFromRuns) return { ...uncertain, ...clearedObservation };
  let value: JsonValue | undefined;
  try {
    value = readTerminalRunValue(declaration, output, runs, contract.data.terminalOutputSchema);
  } catch {
    // The current retained-state parser no longer understands this persisted invocation.
    return uncertain;
  }
  if (resultLost) return { ...uncertain, ...clearedObservation, value: withUncertainRunOutcomes(value, uncertainOutcomes) };
  if (value === undefined) return { kind: 'failed', errorCode: 'invalid_action_output', ...clearedObservation };
  if (declaration.settleFromRuns && !runs.some(({ outcome }) => outcome.kind === 'completed')) {
    const failed = runs.find(({ outcome }) => outcome.kind === 'failed')?.outcome;
    if (failed?.kind === 'failed') return { kind: 'failed', errorCode: failed.code, value, ...clearedObservation,
      ...(failed.error === undefined ? {} : { error: failed.error }),
      ...(failed.failureCause === undefined ? {} : { failureCause: failed.failureCause }) };
    return launchFailures[0] ? { kind: 'failed', errorCode: launchFailures[0].errorCode, value, ...clearedObservation }
      : { kind: 'cancelled', errorCode: 'cancelled', value, ...clearedObservation };
  }
  return { kind: 'completed', value, ...clearedObservation };
}

type UncertainRunOutcome = Readonly<{ key: string; runId?: string; errorCode: string }>;

function readUncertainLaunches(launches: readonly ActionCompletionLaunchFailure[]): UncertainRunOutcome[] {
  return launches.flatMap(({ key, errorCode, runCreation }) => runCreation === 'outcomeUnknown' ? [{ key, errorCode }] : []);
}

function withUncertainRunOutcomes(value: JsonValue | undefined, uncertainOutcomes: UncertainRunOutcome[]): JsonValue {
  // Incomplete evidence is invocation data. Completed outputs keep their frozen terminal schema.
  return { ...(value !== undefined && isJsonObject(value) ? value : {}), uncertainOutcomes };
}

function readTerminalRunValue(
  declaration: ExecutionRunCompletionDeclaration,
  output: JsonValue,
  runs: Parameters<ExecutionRunCompletionDeclaration['terminal']>[1],
  schema: ActionCompletionContractV1['terminalOutputSchema'],
): JsonValue | undefined {
  const value = StrictJsonValueSchema.safeParse(declaration.terminal(output, runs, 'stored'));
  if (!value.success) return undefined;
  // Typed producer output is already decoded: do not JSON.parse strings a second time.
  const validated = validateExecutionRunProfileResult(value.data, { kind: 'json', schema });
  return validated.ok ? validated.value : undefined;
}

export const ActionOperationCompletionOutputV1Schema = lazyZodSchema(() => z.strictObject({ operation: ActionOperationSnapshotV1Schema }));
export const ProjectCommandActionOutputV1Schema = ActionOperationCompletionOutputV1Schema;

/** One finite completion owner; preparation can also produce strict no-launch final facts. */
export function createProjectCommandActionCompletionV1(options: Readonly<{ immediateResultSchema?: z.ZodMiniType }> = {}): OperationCompletionDeclaration {
  const immediateResultSchema = options.immediateResultSchema;
  return {
    awaits: 'action_operations',
    ...(immediateResultSchema ? { immediateResultSchema } : {}),
    terminalOutputSchema: lazyZodSchema(() => immediateResultSchema
      ? z.union([ProjectCommandActionOutputV1Schema, immediateResultSchema]) : ProjectCommandActionOutputV1Schema),
    launched: (output, context) => {
      const { operation } = ProjectCommandActionOutputV1Schema.parse(output);
      if (!context?.serverId || operation.domainRef?.kind !== 'projectCommand') throw new Error('action_operation_context_unavailable');
      return { operations: [{ key: 'command', serverId: context.serverId, machineId: operation.scope.machineId,
        operationId: operation.operationId }] };
    },
    terminal: (output, operations) => {
      const accepted = ProjectCommandActionOutputV1Schema.parse(output).operation;
      const operation = operations[0]?.operation;
      const prior = accepted.domainRef;
      const current = operation?.domainRef;
      if (!operation || operation.scope.accountId !== accepted.scope.accountId
        || operation.scope.sessionId !== accepted.scope.sessionId || prior?.kind !== 'projectCommand'
        || current?.kind !== 'projectCommand' || current.serverId !== prior.serverId || current.machineId !== prior.machineId
        || current.workspaceRefId !== prior.workspaceRefId
        || !sameStrictJsonValue(current.originRun ?? null, prior.originRun ?? null)) {
        throw new Error('action_operation_correspondence_mismatch');
      }
      return { operation };
    },
  };
}

/** Finite command acceptance is an observation handle, never a completed workflow leaf. */
export const projectCommandActionCompletionV1 = createProjectCommandActionCompletionV1();

/** The accepted host operation, not a pending storage acknowledgement, completes this leaf. */
export function createDeploymentDeployActionCompletionV1(resultSchema: z.ZodMiniType<DeploymentReceiptResultV1>): OperationCompletionDeclaration {
  const completedResultSchema = lazyZodSchema(() => resultSchema.check(z.refine(
    value => !value.ok || 'deploymentId' in value && (value.state === 'succeeded' || value.state === 'running_unverified'),
    { message: 'A retained pending deployment is not terminal evidence.' },
  )));
  return {
    awaits: 'action_operations',
    immediateResultSchema: completedResultSchema,
    terminalFailure: failure => {
      const details = DeploymentExecutionFailureDetailsV1Schema.safeParse(failure.details);
      return details.success && details.data.failure.phase === 'build' && details.data.failure.code === failure.errorCode
        && !isActionOutcomeUnknownErrorCodeV1(failure.errorCode);
    },
    terminalOutputSchema: lazyZodSchema(() => z.union([completedResultSchema, ActionOperationCompletionOutputV1Schema])),
    launched: output => {
      const pending = resultSchema.parse(output);
      if (!pending.ok || !('kind' in pending) || pending.kind !== 'pending' || !pending.operation
        || pending.operation.operationId !== pending.actionOperationId) {
        throw new Error('deployment_operation_context_unavailable');
      }
      return { operations: [{ key: 'deployment', ...pending.operation }] };
    },
    terminal: (output, operations) => {
      const pending = resultSchema.parse(output);
      const observed = operations[0];
      const operation = observed?.operation;
      if (!pending.ok || !('kind' in pending) || pending.kind !== 'pending' || !pending.operation
        || operations.length !== 1 || !observed || !operation || operation.operationId !== pending.actionOperationId
        || observed.serverId !== pending.operation.serverId || observed.machineId !== pending.operation.machineId
        || observed.operationId !== pending.operation.operationId
        || operation.scope.machineId !== pending.operation.machineId || operation.actionId !== 'deployments.deploy') {
        throw new Error('deployment_operation_correspondence_mismatch');
      }
      if (operation.state !== 'succeeded') return { operation };
      const receipt = completedResultSchema.parse(operation.result);
      if (receipt.ok && receipt.environmentId !== pending.environmentId) {
        throw new Error('deployment_operation_correspondence_mismatch');
      }
      return receipt;
    },
  };
}
