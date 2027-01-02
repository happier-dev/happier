import { WorkflowAddressedReadingV1Schema, type WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { isWorkflowSeriesCondition, readWorkflowValuePathV1, WorkflowArtifactImageInputV1Schema, type WorkflowArtifactImageInputV1, type WorkflowAuthoredResultReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import type { WorkflowMetricInvestigationEvidenceV1, WORKFLOW_TEST_EVENT_VALUE_MISSING } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowTriggerEventValueV1, type WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { WorkflowSessionContextV1Schema } from '@happier-dev/protocol/workflows/workflowSessionContextV1';
import { WorkflowMetricSeriesUnavailableV1Schema, WorkflowMetricSeriesV1Schema, type WorkflowMetricSeriesV1 } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowSessionContextV1, WorkflowAuthoredInputV1, WorkflowAuthoredProducerRef, WorkflowCondition, WorkflowSeriesCondition, WorkflowDefinitionV1, WorkflowStepComposerDocument, WorkflowValueReference } from '@happier-dev/protocol/workflows';
import type { AutomationRunPluginEventTriggerEvidenceV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationEventSourceInstanceIdV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { readAutomationTriggerDefinitionStoredPayloadV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readAdmittedAutomationMissedIssueEvidenceV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import {
  ASSIGNED_ISSUE_INPUT_V1, ASSIGNMENT_RESPONDER_INPUT_V1, ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1,
} from '@happier-dev/protocol/workflows/builtins/examples';
import type { WorkflowRoleOverridesV1 } from '@happier-dev/protocol/workflows/workflowRoleOverridesV1';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { AutomationConversationOccurrenceEvidenceV1Schema, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunConversationTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunRecipeSchemaV1';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { readWorkflowStepInputIndexV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import type { WorkflowActionFieldBindingV1, WorkflowActionValueReferenceV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { listWorkflowActionTextInputIndexesV1, renderWorkflowActionTextV1, type WorkflowActionTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { describePreparedReviewForPrompt } from './preparedReviewPrompt';
import { compactWorkflowPromptContext, projectWorkflowPromptContext, renderWorkflowPromptContext, type WorkflowPromptContext, type WorkflowPromptResultSource } from './workflowPromptContext';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './workflowValues';
import type { WorkflowHomeViewCheckCrossingV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { type WorkflowMetricCrossingV1, deriveLatestCompleteMetricPeriod, deriveMetricSeriesRange, evaluateWorkflowMetricSeries, formatWorkflowMetricAlertPeriodLabel, formatWorkflowThresholdNoticeLimit } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

export { isWorkflowJsonObject } from './workflowValues';
export type { WorkflowJsonValue } from './workflowValues';

export type WorkflowInputResolutionErrorCode =
  | 'missing_reference'
  | typeof WORKFLOW_TEST_EVENT_VALUE_MISSING
  | 'referenced_step_did_not_run'
  | 'invalid_reference_scope'
  | 'invalid_condition'
  | 'invalid_input'
  | 'missing_required_input'
  | 'target_unavailable'
  | 'workflow_session_context_unavailable'
  | 'workflow_session_context_session_not_started_by_run'
  | 'workflow_discussion_context_unavailable'
  | 'workflow_input_too_large'
  | Extract<WorkflowReadingV1, { kind: 'unavailable' }>['reason'];

export class WorkflowInputResolutionError extends Error {
  readonly code: WorkflowInputResolutionErrorCode;

  constructor(code: WorkflowInputResolutionErrorCode) {
    super(code);
    this.name = 'WorkflowInputResolutionError';
    this.code = code;
  }
}

export function readBoundPluginEventTrigger(
  automationId: string,
  cause: AutomationRunCause | undefined,
  payload: unknown,
) {
  if (cause?.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent') return undefined;
  return readAutomationTriggerDefinitionStoredPayloadV1({
    binding: { v: 1, automationId, triggerId: cause.triggerId, triggerRevision: cause.triggerRevision,
      triggerKind: 'pluginEvent', eventRef: cause.evidence.eventRef, sourceSelectorId: cause.evidence.sourceSelectorId },
    payload,
  });
}

/**
 * Projects one immutable Automation occurrence into the named-input seed.
 *
 * Schedule/session/Run-lifecycle/Action evidence already belongs to the bounded Run
 * cause. Plugin and Conversation payloads remain opaque to the server and are
 * opened only by the assigned daemon. This adapter deliberately does not
 * merge the two sources or infer fields from current trigger state.
 */
export function resolveAutomationWorkflowOccurrenceInputSources(params: Readonly<{
  automationId: string;
  cause: AutomationRunCause;
  openedEvidence: unknown | null;
  diffFingerprint?: string;
  matchedPluginEvent?: AutomationRunPluginEventTriggerEvidenceV1 | AutomationPluginEventOccurrenceEvidenceV1;
  admittedPluginTrigger?: ReturnType<typeof readBoundPluginEventTrigger>;
  roleOverrides?: WorkflowRoleOverridesV1;
}>): Readonly<{
  occurrenceEvidence: Readonly<Record<string, WorkflowJsonValue>>;
  hostFacts: Readonly<Record<string, WorkflowJsonValue>>;
}> {
  // Run admission owns this identity; opaque event payloads and trigger constants cannot replace it.
  const admittedEvidence = { automationId: params.automationId,
    ...(params.cause.kind === 'trigger' ? { firingTrigger: {
      automationId: params.automationId, triggerId: params.cause.triggerId, expectedRevision: params.cause.triggerRevision,
    } } : {}),
    ...(params.diffFingerprint === undefined ? {} : { diffFingerprint: params.diffFingerprint }) };
  if (params.cause.kind === 'manual') {
    if (params.openedEvidence !== null) throw new WorkflowInputResolutionError('invalid_input');
    return { occurrenceEvidence: {}, hostFacts: admittedEvidence };
  }
  if (params.cause.kind === 'trigger' && params.cause.triggerKind === 'schedule') {
    if (params.openedEvidence !== null) throw new WorkflowInputResolutionError('invalid_input');
    return { occurrenceEvidence: { scheduledFor: params.cause.evidence.scheduledFor },
      hostFacts: { triggerId: params.cause.triggerId, ...admittedEvidence, occurrenceKey: params.cause.occurrenceKey } };
  }
  if (params.cause.kind === 'trigger'
    && (params.cause.triggerKind === 'sessionLifecycle' || params.cause.triggerKind === 'runLifecycle'
      || params.cause.triggerKind === 'action')) {
    if (params.openedEvidence !== null) throw new WorkflowInputResolutionError('invalid_input');
    return { occurrenceEvidence: params.cause.evidence,
      hostFacts: { triggerId: params.cause.triggerId, ...admittedEvidence, occurrenceKey: params.cause.occurrenceKey } };
  }
  if (!isWorkflowJsonObject(params.openedEvidence)) {
    throw new WorkflowInputResolutionError('invalid_input');
  }
  let evidence = params.openedEvidence;
  if (params.cause.kind === 'conversation' && evidence.kind === 'conversation') {
    const occurrence = AutomationConversationOccurrenceEvidenceV1Schema.safeParse(evidence);
    const input = occurrence.success
      ? occurrence.data.input
      : AutomationRunConversationTriggerEvidenceV1Schema.safeParse(evidence).data?.input;
    if (!isWorkflowJsonObject(input)) throw new WorkflowInputResolutionError('invalid_input');
    evidence = input;
  }
  if (!isWorkflowJsonObject(evidence)) throw new WorkflowInputResolutionError('invalid_input');
  const event = params.matchedPluginEvent;
  const trigger = params.admittedPluginTrigger;
  const sourceInstanceId = event && 'sourceInstanceId' in event ? event.sourceInstanceId
    : trigger?.kind === 'available' && isWorkflowJsonObject(trigger.definition)
      ? AutomationEventSourceInstanceIdV1Schema.safeParse(trigger.definition.sourceInstanceId).data
      : undefined;
  const assignment = event && sourceInstanceId && readAdmittedAutomationMissedIssueEvidenceV1({
    pluginId: event.eventRef.pluginId, payload: event.payload, sourceInstanceId,
  });
  const watched = trigger?.kind === 'available' && isWorkflowJsonObject(trigger.definition) ? trigger.definition.sourceConfig : undefined;
  const watchedAccount = isWorkflowJsonObject(watched) ? QualifiedConnectedAccountRefSchema.safeParse(watched.credentialRef) : null;
  const watchedAs = watchedAccount?.success ? watchedAccount.data : undefined;
  // Contributed Actions launch their own Sessions and have no native Workflow role binding.
  const targetKey = assignment
    ? params.roleOverrides?.find(role => role.roleId === ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1)?.engine?.agentTargetKey
    : undefined;
  const issue = event?.payload && isWorkflowJsonObject(event.payload) ? event.payload.issue : undefined;
  const issueIdentifier = isWorkflowJsonObject(issue) && typeof issue.identifier === 'string' && issue.identifier
    ? issue.identifier : undefined;
  const projectedEvidence: Readonly<Record<string, WorkflowJsonValue>> = assignment ? { ...evidence,
    // The event's source id names what is watched. The list that opens the issue has ids of its own, so it gets the account.
    [ASSIGNED_ISSUE_INPUT_V1]: { entryRef: assignment.entryRef, ...(watchedAs ? { preferredAccount: watchedAs } : {}),
      ...(issueIdentifier === undefined ? {} : { issueIdentifier }) },
    [ASSIGNMENT_RESPONDER_INPUT_V1]: targetKey === undefined ? { kind: 'configured' } : { kind: 'target', targetKey },
  } : evidence;
  return { occurrenceEvidence: projectedEvidence, hostFacts: {
    ...(params.cause.triggerId === undefined ? {} : { triggerId: params.cause.triggerId }),
    ...admittedEvidence, occurrenceKey: params.cause.occurrenceKey,
  } };
}

export function resolveAutomationWorkflowOccurrenceSeed(params: Parameters<typeof resolveAutomationWorkflowOccurrenceInputSources>[0]) {
  const { occurrenceEvidence, hostFacts } = resolveAutomationWorkflowOccurrenceInputSources(params);
  return { ...occurrenceEvidence, ...hostFacts };
}

function matchesDeclaredInputType(value: WorkflowJsonValue, valueType: WorkflowDefinitionV1['inputs'][number]['valueType']): boolean {
  return valueType === 'json' || typeof value === valueType;
}

/**
 * Binds immutable Automation occurrence evidence to declared workflow inputs
 * by exact name. Undeclared evidence (for example schedule {scheduledFor}
 * for a zero-input workflow) is ignored: the immutable cause retains the full
 * evidence, but only declared exact-name inputs are selected and type-checked.
 * It never rewrites Composer text or guesses fields from an
 * event kind. The Automation adapter is responsible for supplying the
 * occurrence evidence object it admitted.
 */
export function bindAutomationWorkflowInputs(params: Parameters<typeof bindAutomationWorkflowInputsWithProvenance>[0]) {
  return bindAutomationWorkflowInputsWithProvenance(params).inputs;
}

export function bindAutomationWorkflowInputsWithProvenance(params: Readonly<{
  definition: Pick<WorkflowDefinitionV1, 'inputs'>;
  evidence: Readonly<Record<string, WorkflowJsonValue>>;
  hostFacts?: Readonly<Record<string, WorkflowJsonValue>>;
  constants?: Readonly<Record<string, WorkflowJsonValue>>;
  admittedSchedule?: Readonly<{ at: number; timeZone: string | null }>;
}>) {
  const inputs: Record<string, WorkflowJsonValue> = {};
  const evidenceInputNames: string[] = [];
  for (const input of params.definition.inputs) {
    const hostSupplied = params.hostFacts !== undefined && Object.hasOwn(params.hostFacts, input.name);
    const evidenceSupplied = !hostSupplied && Object.hasOwn(params.evidence, input.name);
    const hasConstant = params.constants !== undefined && Object.prototype.hasOwnProperty.call(params.constants, input.name);
    const value = hostSupplied ? params.hostFacts![input.name]
      : evidenceSupplied ? params.evidence[input.name]
      : hasConstant ? params.constants![input.name]
        : typeof input.defaultFrom === 'object' && params.admittedSchedule
          ? previousCalendarMonth(params.admittedSchedule.at, params.admittedSchedule.timeZone ?? input.defaultFrom.timeZone)
          : input.default;
    if (value === undefined) {
      if (input.required && input.defaultFrom !== 'origin_session') throw new WorkflowInputResolutionError('missing_required_input');
      continue;
    }
    if (!matchesDeclaredInputType(value, input.valueType)
      || (input.enum !== undefined && (typeof value !== 'string' || !input.enum.includes(value)))) {
      throw new WorkflowInputResolutionError('invalid_input');
    }
    inputs[input.name] = value;
    if (evidenceSupplied) evidenceInputNames.push(input.name);
  }
  return { inputs, evidenceInputNames };
}

export type WorkflowValueResolutionRuntime = Readonly<{
  inputs: Readonly<Record<string, WorkflowJsonValue>>;
  metricSeriesAnchorMs?: number;
  /** Seasonality of each alert condition reading this series. */
  metricSeriesSeasonalities?: readonly WorkflowSeriesCondition['seasonality'][];
  stepFailure?: Readonly<{ reason?: string; failureCause?: ActionFailureCauseV1 }>;
  triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
  missingTriggerEventValueCode?: typeof WORKFLOW_TEST_EVENT_VALUE_MISSING;
  item?: Readonly<{ value: WorkflowJsonValue; index: number; position: number; count: number }>;
  iteration?: Readonly<{
    index: number;
    position: number;
    count: number;
    stopReason: WorkflowJsonValue | null;
  }>;
  resolveResult: (
    producer: WorkflowAuthoredProducerRef,
  ) => Promise<WorkflowJsonValue>;
  resolveResultPath?: (
    producer: WorkflowAuthoredProducerRef,
    path: readonly (string | number)[],
    missingPathCode?: 'invalid_reference_scope' | 'missing_reference',
    projection?: 'comparison' | 'local_session_context',
  ) => Promise<WorkflowJsonValue>;
  resolveResultSource?: (producer: WorkflowAuthoredProducerRef, path: readonly (string | number)[]) => Promise<WorkflowPromptResultSource>;
  resolveWorkspace: (
    producer: WorkflowAuthoredProducerRef,
  ) => Promise<Readonly<{ directory: string; checkoutRootPath: string }>>;
  resolveProducerSession?: (reference: Extract<WorkflowValueReference, { kind: 'session' }>) => Promise<WorkflowJsonValue>;
  resolveProducerGoalRevision?: (producer: WorkflowAuthoredProducerRef) => Promise<string | null | undefined>;
  resolveLoopTrailingCount?: (
    reference: Extract<WorkflowValueReference, { kind: 'loop_trailing_count' }>,
  ) => Promise<number>;
  resolveSessionContext?: (recentTurns: number, sessionId?: string) => Promise<WorkflowSessionContextV1>;
  resolveSessionContextField?: (field: Exclude<Extract<WorkflowValueReference, { kind: 'session_context_field' }>['field'], 'goal.revision'>) => Promise<string | number | null>;
  /** Captures only demanded sources for one condition; the next evaluation starts fresh. */
  createSessionContextFieldResolver?: () => NonNullable<WorkflowValueResolutionRuntime['resolveSessionContextField']>;
  /** C3 supplies authorized content and its frontier; Workflow never reads history itself. */
  resolveDiscussionContext?: (scope: Extract<WorkflowValueReference, { kind: 'discussion_context' }>['scope']) => Promise<WorkflowJsonValue>;
}>;

/** One input preparation fixes each requested Discussion frontier, even with repeated references. */
export function captureWorkflowDiscussionContext(runtime: WorkflowValueResolutionRuntime): WorkflowValueResolutionRuntime {
  if (!runtime.resolveDiscussionContext) return runtime;
  const read = runtime.resolveDiscussionContext;
  const captured = new Map<Parameters<typeof read>[0], ReturnType<typeof read>>();
  return { ...runtime, resolveDiscussionContext: scope => {
    let value = captured.get(scope);
    if (!value) { value = read(scope); captured.set(scope, value); }
    return value;
  } };
}

export function selectWorkflowResultPath(
  value: WorkflowJsonValue,
  path: readonly (string | number)[],
  missingCode: 'invalid_reference_scope' | 'missing_reference' = 'invalid_reference_scope',
): WorkflowJsonValue {
  const selected = readWorkflowValuePathV1(value, path);
  if (selected === undefined) throw new WorkflowInputResolutionError(missingCode);
  return selected;
}

/**
 * Resolve each authored field through the value owner, preserving its object or list shape.
 * Text with values inside resolves only the values it uses, encoded as the frozen field type
 * declares (`readWorkflowActionFieldTextEncodingV1`); without that decision it fails closed.
 */
export async function resolveWorkflowActionFieldBinding(
  binding: WorkflowActionFieldBindingV1,
  runtime: WorkflowValueResolutionRuntime,
  originSessionId?: string,
  textEncoding?: WorkflowActionTextEncodingV1,
): Promise<WorkflowJsonValue> {
  const resolve = async (reference: WorkflowActionValueReferenceV1): Promise<WorkflowJsonValue> =>
    reference.kind === 'origin_session_id' ? originSessionId ?? null : await resolveWorkflowValueReference(reference, runtime);
  if (binding.kind === 'text') {
    if (textEncoding === undefined) throw new WorkflowInputResolutionError('invalid_input');
    const indexes = listWorkflowActionTextInputIndexesV1(binding.document);
    for (const index of indexes) {
      if (binding.input[index] === undefined) throw new WorkflowInputResolutionError('missing_reference');
    }
    const entries = await Promise.all(indexes.map(async (index) => {
      const reference = binding.input[index]!;
      try {
        return { ok: true as const, index, value: await resolve(reference) };
      } catch (error) {
        if (reference.kind === 'trigger_event' && error instanceof WorkflowInputResolutionError && error.code === 'missing_reference') {
          return { ok: true as const, index, value: undefined };
        }
        return { ok: false as const, error };
      }
    }));
    const values = new Map<number, WorkflowJsonValue | undefined>();
    for (const entry of entries) {
      if (!entry.ok) throw entry.error;
      if (entry.value !== undefined) values.set(entry.index, describePreparedReviewForPrompt(entry.value) ?? entry.value);
    }
    const rendered = renderWorkflowActionTextV1(binding.document, textEncoding, index => values.get(index));
    if (!rendered.ok) throw new WorkflowInputResolutionError('invalid_input');
    return rendered.value;
  }
  if (binding.kind === 'list') return await Promise.all(binding.items.map(resolve));
  if (binding.kind === 'object') return Object.fromEntries(await Promise.all(Object.entries(binding.fields)
    .map(async ([field, reference]) => [field, await resolve(reference)] as const)));
  return await resolve(binding);
}

export async function resolveWorkflowValueReference(
  reference: WorkflowValueReference,
  runtime: WorkflowValueResolutionRuntime,
  resultProjection?: 'comparison' | 'local_session_context',
): Promise<WorkflowJsonValue> {
  switch (reference.kind) {
    case 'metric_series_range':
      if (reference.seasonality === undefined) return deriveLatestCompleteMetricPeriod(Date.now(), reference.granularity);
      if (runtime.metricSeriesAnchorMs === undefined) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return deriveMetricSeriesRange(runtime.metricSeriesAnchorMs, reference.granularity, reference.seasonality, ...(runtime.metricSeriesSeasonalities ?? []));
    case 'literal':
      return reference.value;
    case 'discussion_context': {
      if (!runtime.resolveDiscussionContext) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return await runtime.resolveDiscussionContext(reference.scope);
    }
    case 'session_context': {
      let sessionId: string | undefined;
      if (reference.session) {
        const optional = reference.session.optional === true;
        const value = await resolveWorkflowValueReference(reference.session, runtime,
          reference.session.kind === 'result' && optional ? 'local_session_context' : undefined).catch((error: unknown) => {
          if (optional && error instanceof WorkflowInputResolutionError
            && (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run')) return undefined;
          throw error;
        });
        if (value == null && optional) return { usage: { kind: 'unavailable' }, turns: [], truncated: false };
        if (typeof value !== 'string' || value.trim() === '') {
          throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
        }
        sessionId = value;
      }
      if (!runtime.resolveSessionContext) throw new WorkflowInputResolutionError('invalid_reference_scope');
      const context = sessionId === undefined
        ? await runtime.resolveSessionContext(reference.recentTurns)
        : await runtime.resolveSessionContext(reference.recentTurns, sessionId);
      return projectNativeJsonValueForTransport(WorkflowSessionContextV1Schema.parse(context));
    }
    case 'session_context_field': {
      if (reference.field === 'goal.revision') {
        const revision = await runtime.resolveProducerGoalRevision?.(reference.producer);
        if (revision === undefined) throw new WorkflowInputResolutionError('invalid_reference_scope');
        return revision;
      }
      if (!runtime.resolveSessionContextField) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return await runtime.resolveSessionContextField(reference.field);
    }
    case 'input': {
      if (!Object.prototype.hasOwnProperty.call(runtime.inputs, reference.name)) {
        throw new WorkflowInputResolutionError('missing_reference');
      }
      return selectWorkflowResultPath(runtime.inputs[reference.name]!, reference.path ?? [], 'missing_reference');
    }
    case 'trigger_event': {
      const value = readWorkflowTriggerEventValueV1(runtime.triggerEventValues, reference);
      if (value === undefined) throw new WorkflowInputResolutionError(runtime.missingTriggerEventValueCode ?? 'missing_reference');
      return value;
    }
    case 'result': {
      const missingPathCode = reference.optional ? 'missing_reference' : undefined;
      if (runtime.resolveResultPath) return await runtime.resolveResultPath(reference.producer, reference.path, missingPathCode, resultProjection);
      const result = await runtime.resolveResult(reference.producer);
      return selectWorkflowResultPath(result, reference.path, missingPathCode);
    }
    case 'workspace': {
      const workspace = await runtime.resolveWorkspace(reference.producer);
      return workspace[reference.field];
    }
    case 'session': {
      if (!runtime.resolveProducerSession) throw new WorkflowInputResolutionError('target_unavailable');
      return await runtime.resolveProducerSession(reference);
    }
    case 'loop_trailing_count': {
      if (!runtime.resolveLoopTrailingCount) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return await runtime.resolveLoopTrailingCount(reference);
    }
    case 'step_failure': {
      const failure = runtime.stepFailure;
      if (!failure) throw new WorkflowInputResolutionError('invalid_reference_scope');
      const errorCode = failure.failureCause?.errorCode ?? failure.reason;
      if (reference.field === 'cause' && failure.failureCause) return failure.failureCause;
      if (errorCode === undefined) throw new WorkflowInputResolutionError('missing_reference');
      return reference.field === 'cause' ? { errorCode } : errorCode;
    }
    case 'item': {
      if (!runtime.item) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return selectWorkflowResultPath(runtime.item[reference.field], reference.path ?? [], 'missing_reference');
    }
    case 'iteration': {
      if (!runtime.iteration) throw new WorkflowInputResolutionError('invalid_reference_scope');
      return runtime.iteration[reference.field];
    }
  }
}

async function referenceExists(
  reference: WorkflowValueReference,
  runtime: WorkflowValueResolutionRuntime,
): Promise<boolean> {
  try {
    // An absent selected result is false; an invalid producer scope is still an error.
    await resolveWorkflowValueReference(reference.kind === 'result' ? { ...reference, optional: true } : reference, runtime);
    return true;
  } catch (error) {
    if (error instanceof WorkflowInputResolutionError) {
      // Exists is a guard for an explicitly absent value, including an unrun producer in cleanup.
      if (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run') return false;
      if (error.code === 'workflow_session_context_unavailable' || error.code === 'workflow_discussion_context_unavailable') throw error;
      throw new WorkflowInputResolutionError('invalid_condition');
    }
    throw error;
  }
}

async function resolveConditionValue(
  reference: WorkflowValueReference,
  runtime: WorkflowValueResolutionRuntime,
  projection?: 'comparison',
): Promise<WorkflowJsonValue | undefined> {
  try {
    return await resolveWorkflowValueReference(reference, runtime, projection);
  } catch (error) {
    if ((reference.kind === 'session_context_field' || reference.kind === 'trigger_event')
      && error instanceof WorkflowInputResolutionError && error.code === 'missing_reference') return undefined;
    if (error instanceof WorkflowInputResolutionError && (error.code === 'workflow_session_context_unavailable'
      || error.code === 'workflow_discussion_context_unavailable' || error.code === 'referenced_step_did_not_run')) throw error;
    if (error instanceof WorkflowInputResolutionError) {
      throw new WorkflowInputResolutionError('invalid_condition');
    }
    throw error;
  }
}

export async function evaluateWorkflowCondition(
  condition: WorkflowCondition,
  runtime: WorkflowValueResolutionRuntime,
): Promise<boolean> {
  return evaluateCapturedWorkflowCondition(condition, captureWorkflowConditionRuntime(runtime));
}

export function captureWorkflowConditionRuntime(runtime: WorkflowValueResolutionRuntime): WorkflowValueResolutionRuntime {
  return runtime.createSessionContextFieldResolver
    ? { ...runtime, resolveSessionContextField: runtime.createSessionContextFieldResolver() }
    : runtime;
}

async function evaluateCapturedWorkflowCondition(
  condition: WorkflowCondition,
  runtime: WorkflowValueResolutionRuntime,
): Promise<boolean> {
  // Definitions have no nesting limit. Keep traversal off the JavaScript call
  // stack while retaining authored order and all/any short-circuiting.
  const pending: (
    | Readonly<{ kind: 'not' }>
    | Readonly<{ kind: 'all' | 'any'; conditions: readonly WorkflowCondition[]; next: number }>
  )[] = [];
  let current = condition;
  let result: boolean;
  for (;;) {
    switch (current.kind) {
      case 'not':
        pending.push({ kind: 'not' });
        current = current.condition;
        continue;
      case 'all':
      case 'any':
        if (current.conditions.length > 0) {
          pending.push({ kind: current.kind, conditions: current.conditions, next: 1 });
          current = current.conditions[0]!;
          continue;
        }
        result = current.kind === 'all';
        break;
      default:
        result = await evaluateWorkflowConditionLeaf(current, runtime);
    }
    for (;;) {
      const parent = pending.pop();
      if (!parent) return result;
      if (parent.kind === 'not') {
        result = !result;
      } else if (result === (parent.kind === 'all') && parent.next < parent.conditions.length) {
        pending.push({ ...parent, next: parent.next + 1 });
        current = parent.conditions[parent.next]!;
        break;
      }
    }
  }
}

async function evaluateWorkflowConditionLeaf(
  condition: Exclude<WorkflowCondition, { kind: 'all' | 'any' | 'not' }>,
  runtime: WorkflowValueResolutionRuntime,
): Promise<boolean> {
  if (isWorkflowSeriesCondition(condition)) {
    return (await evaluateWorkflowAnomalyCondition(condition, runtime)).evaluation.kind === 'anomaly';
  }
  switch (condition.kind) {
    case 'list_changed':
      throw new WorkflowInputResolutionError('invalid_condition');
    case 'exists':
      return await referenceExists(condition.value, runtime);
    case 'compare': {
      const [leftResult, rightResult] = await Promise.allSettled([
        resolveConditionValue(condition.left, runtime, 'comparison'),
        resolveConditionValue(condition.right, runtime, 'comparison'),
      ]);
      if (leftResult.status === 'rejected') throw leftResult.reason;
      if (rightResult.status === 'rejected') throw rightResult.reason;
      if (leftResult.value === undefined || rightResult.value === undefined) return false;
      const left = leftResult.value;
      const right = rightResult.value;
      if (condition.operator === 'eq') return sameStrictJsonValue(left, right);
      if (condition.operator === 'neq') return !sameStrictJsonValue(left, right);
      // Ordering compares homogeneous operands only: two numbers numerically,
      // two strings by ordinary JavaScript lexical (UTF-16 code unit) order —
      // no locale transform, no coercion. This matches the Protocol
      // validator's admission contract for lt/lte/gt/gte.
      if ((typeof left === 'number' && typeof right === 'number')
        || (typeof left === 'string' && typeof right === 'string')) {
        switch (condition.operator) {
          case 'lt': return left < right;
          case 'lte': return left <= right;
          case 'gt': return left > right;
          case 'gte': return left >= right;
        }
      }
      throw new WorkflowInputResolutionError('invalid_condition');
    }
  }
}

/** The notification leaf consumes this typed result and its exact observed period. */
export function usesAddressedMetricReading(condition: WorkflowSeriesCondition): boolean {
  return sameStrictJsonValue(condition.series.path, [WORKFLOW_READING_RESULT_FIELD_V1]);
}

export async function readWorkflowAnomalySeries(
  condition: WorkflowSeriesCondition, runtime: WorkflowValueResolutionRuntime,
): Promise<WorkflowMetricSeriesV1> {
  const source = await resolveConditionValue(condition.series, runtime);
  if (usesAddressedMetricReading(condition)) {
    const report = WorkflowAddressedReadingV1Schema.safeParse(source);
    if (report.success) {
      const reading = report.data.reading;
      if (reading.kind === 'unavailable') throw new WorkflowInputResolutionError(reading.reason);
      if (reading.kind === 'series') return reading.series;
      const complete = reading.coverage === 'complete';
      return {
        periods: complete ? [{ period: reading.period, value: reading.value,
          ...(reading.samples ? { sampleCount: reading.samples.observed } : {}) }] : [],
        ...(complete ? {} : { incompleteCurrentPeriod: reading.period }),
        provenance: { queryRef: report.data.source.invocation, completeness: { complete } },
      };
    }
  }
  const series = WorkflowMetricSeriesV1Schema.safeParse(source);
  if (!series.success) {
    const unavailable = WorkflowMetricSeriesUnavailableV1Schema.safeParse(source);
    throw new WorkflowInputResolutionError(unavailable.success ? unavailable.data.unavailable : 'invalid_condition');
  }
  return series.data;
}

export async function evaluateWorkflowAnomalyCondition(
  condition: WorkflowSeriesCondition,
  runtime: WorkflowValueResolutionRuntime,
): Promise<ReturnType<typeof evaluateWorkflowMetricSeries> & Readonly<{ viewId?: string; latestValue?: number }>> {
  const series = await readWorkflowAnomalySeries(condition, runtime);
  const observation = evaluateWorkflowMetricSeries(series, condition);
  const { viewId } = series.provenance;
  return { ...observation, latestValue: series.periods.at(-1)?.value,
    ...(typeof viewId === 'string' ? { viewId } : {}) };
}

/** Uses ordinary short-circuit semantics and retains only the top-level winning arm. */
export async function evaluateWorkflowStopCondition(
  condition: WorkflowCondition,
  runtime: WorkflowValueResolutionRuntime,
): Promise<Readonly<{ matched: boolean; arm?: number }>> {
  const captured = captureWorkflowConditionRuntime(runtime);
  if (condition.kind !== 'any') return { matched: await evaluateCapturedWorkflowCondition(condition, captured) };
  for (const [arm, child] of condition.conditions.entries()) {
    if (await evaluateCapturedWorkflowCondition(child, captured)) return { matched: true, arm };
  }
  return { matched: false };
}

export type MaterializedWorkflowStepInput = Readonly<{
  text: string;
  /** Full leaf-rendered prompt frozen at its original admission. */
  renderedText?: string;
  compactForInstructions?: (maxChars: number) => string | null;
  displayText?: string;
  references: WorkflowStepComposerDocument['references'];
  attachments: WorkflowStepComposerDocument['attachments'];
  values: readonly WorkflowJsonValue[];
  imageInputs?: readonly WorkflowArtifactImageInputV1[];
  discussionReplyTo?: import('@happier-dev/protocol/workflows/workflowDestinationsV1').WorkflowDiscussionOriginV1;
}>;

export type WorkflowHomeViewCheckContext = WorkflowHomeViewCheckCrossingV1;
export type WorkflowMetricReadingReference = Pick<WorkflowAuthoredResultReference, 'producer' | 'path'>;

function materializeWorkflowMetricReading(
  document: WorkflowStepComposerDocument,
  inputs: readonly WorkflowValueReference[],
  reading: WorkflowMetricReadingReference,
  value: number,
) {
  const readingMentions = document.references.filter(mention => {
    if (mention.kind !== MENTION_KIND_V1.workflowInput) return false;
    const index = readWorkflowStepInputIndexV1(mention.ref);
    const input = index === null ? undefined : inputs[index];
    return input?.kind === 'result' && sameStrictJsonValue(input.producer, reading.producer)
      && sameStrictJsonValue(input.path, reading.path);
  });
  const primary = { text: document.text, references: readingMentions };
  const display = document.displayText === undefined ? undefined : { ...primary, text: document.displayText };
  const indexes = new Set([...listWorkflowActionTextInputIndexesV1(primary),
    ...(display ? listWorkflowActionTextInputIndexesV1(display) : [])]);
  if (indexes.size === 0) return undefined;
  const render = (source: typeof primary) => {
    const rendered = renderWorkflowActionTextV1(source, 'plain', () => value);
    return rendered.ok && typeof rendered.value === 'string' ? rendered.value : source.text;
  };
  return {
    indexes,
    document: {
      ...document,
      text: render(primary),
      ...(display ? { displayText: render(display) } : {}),
      references: document.references.filter(mention => !readingMentions.includes(mention)),
    },
  };
}

function describeWorkflowMetricCrossing(crossing: WorkflowMetricCrossingV1 | WorkflowMetricInvestigationEvidenceV1): string {
  const reading = (value: number, from: number, to: number) =>
    `For ${formatWorkflowMetricAlertPeriodLabel(to, from)} the number was ${value}.`;
  const lines = [reading(crossing.value, crossing.period.from, crossing.period.to)];
  if (crossing.limit !== null) {
    const side = crossing.chart?.limit?.side ?? (crossing.value >= crossing.limit ? 'above' : 'below');
    lines.push(formatWorkflowThresholdNoticeLimit({ side, limit: String(crossing.limit) }));
  }
  if (crossing.chart) {
    for (const point of crossing.chart.points.slice(0, crossing.chart.pointIndex)) {
      lines.push(reading(point.value, point.periodStart, point.periodEnd));
    }
  } else if ('readings' in crossing) {
    for (const point of crossing.readings) {
      if (point.period.to < crossing.period.to) lines.push(reading(point.value, point.period.from, point.period.to));
    }
  }
  if ('link' in crossing && crossing.link) lines.push(`Chart: ${crossing.link.artifactId}.`);
  return lines.join('\n');
}

export async function materializeWorkflowStepInput(params: Readonly<{
  document: WorkflowStepComposerDocument;
  references: readonly WorkflowValueReference[];
  imageReferences?: readonly WorkflowAuthoredResultReference[];
  retainedInput?: WorkflowAuthoredInputV1;
  compactForRunStart?: boolean;
  runtime: WorkflowValueResolutionRuntime;
  reviewContext?: Readonly<{ runId: string; invocationRecordId: string; publicationOnly?: true }>;
  /** Immutable Automation origin, carried only for prompt presentation. */
  automationCause?: AutomationRunCause;
  homeViewCheck?: WorkflowHomeViewCheckContext;
  metricReactionCrossing?: WorkflowMetricInvestigationEvidenceV1;
  metricReactionReading?: WorkflowMetricReadingReference;
}>): Promise<MaterializedWorkflowStepInput & Readonly<{ metricReadingDocument?: WorkflowStepComposerDocument }>> {
  const retained = params.retainedInput;
  if (retained?.renderedText !== undefined) {
    return {
      text: retained.renderedText, renderedText: retained.renderedText,
      displayText: retained.document.displayText ?? retained.document.text,
      references: retained.document.references.filter(mention => mention.kind !== MENTION_KIND_V1.workflowInput),
      attachments: retained.document.attachments,
      values: retained.input,
      ...(retained.imageInputs === undefined ? {} : { imageInputs: retained.imageInputs }),
    };
  }
  const metricValue = params.metricReactionCrossing?.value;
  const metricReading = metricValue !== undefined && params.metricReactionReading
    ? materializeWorkflowMetricReading(params.document, params.references, params.metricReactionReading, metricValue)
    : undefined;
  const document = metricReading?.document ?? params.document;
  const values: WorkflowJsonValue[] = [];
  const tokens = new Map<number, string>();
  for (const mention of document.references) {
    if (mention.kind !== MENTION_KIND_V1.workflowInput) continue;
    const index = readWorkflowStepInputIndexV1(mention.ref);
    if (index === null) continue;
    if (!tokens.has(index)) tokens.set(index, mention.token);
  }
  const resolvedInputs: { token?: string; reference: WorkflowValueReference; value: WorkflowJsonValue }[] = [];
  const runtime = captureWorkflowDiscussionContext(params.runtime);
  const imageInputs: WorkflowArtifactImageInputV1[] = [...(retained?.imageInputs ?? [])];
  if (!retained) {
    for (const reference of params.imageReferences ?? []) {
      let value: WorkflowJsonValue;
      try {
        value = await resolveWorkflowValueReference(reference, runtime);
      } catch (error) {
        if (reference.optional && error instanceof WorkflowInputResolutionError
          && (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run')) continue;
        throw error;
      }
      for (const image of Array.isArray(value) ? value : [value]) {
        const parsed = WorkflowArtifactImageInputV1Schema.safeParse(image);
        if (!parsed.success) throw new WorkflowInputResolutionError('invalid_input');
        imageInputs.push(parsed.data);
      }
    }
  }
  const references = runtime.resolveDiscussionContext && !params.references.some(reference => reference.kind === 'discussion_context')
    ? [...params.references, { kind: 'discussion_context' as const, scope: 'addressing_message' as const }]
    : params.references;
  for (const [index, reference] of references.entries()) {
    try {
      const value = metricValue !== undefined && metricReading?.indexes.has(index)
        ? metricValue : await resolveWorkflowValueReference(reference, runtime);
      values.push(value);
      const token = tokens.get(index);
      resolvedInputs.push({ ...(token === undefined ? {} : { token }), reference, value });
    } catch (error) {
      if (error instanceof WorkflowInputResolutionError
        && ((reference.kind === 'trigger_event' && error.code === 'missing_reference')
          || (reference.kind === 'result' && reference.optional === true
            && (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run')))) continue;
      throw error;
    }
  }
  if (params.metricReactionCrossing) values.push(params.metricReactionCrossing);
  const promptContext = (await Promise.all(resolvedInputs.map(async entry => projectWorkflowPromptContext({ ...entry,
    ...(entry.reference.kind === 'result' && runtime.resolveResultSource
      ? { resultSource: await runtime.resolveResultSource(entry.reference.producer, entry.reference.path) } : {}) })))).flat();
  const crossing = params.metricReactionCrossing ?? params.homeViewCheck;
  const authoredText = crossing === undefined ? document.text
    : `${document.text}\n\n${describeWorkflowMetricCrossing(crossing)}`;
  const render = (projection = promptContext) => {
    const authored = resolvedInputs.length === 0 ? authoredText
      : `${authoredText}\n\n${renderWorkflowPromptContext(projection)}`;
    if (params.reviewContext?.publicationOnly) {
      const target = JSON.stringify({ runId: params.reviewContext.runId, invocation: { recordId: params.reviewContext.invocationRecordId } });
      return `${authored}\n\nYou may publish a provisional result with workflow.run.invocations.publish_draft using ${target} and value. For the first publication, use the exact invocation’s content revision as expectedContentRevision. For subsequent publications, take expectedContentRevision from invocation.index.contentRevision in the previous answer. Read the row again only after currentness_conflict. Hand in the final result when you finish.`;
    }
    return params.reviewContext === undefined ? authored
      : `${authored}\n\nThis step requires human review. You may publish a provisional result with workflow.run.invocations.publish_draft using ${JSON.stringify({ runId: params.reviewContext.runId, invocation: { recordId: params.reviewContext.invocationRecordId } })} and value. Read the exact invocation and use its current content revision as expectedContentRevision. Publishing does not approve the result or continue the workflow.`;
  };
  // The host reads the prepared round from `values`; the reviewer reads its description.
  const preparedReviews = promptContext.flatMap(entry => {
    const stored = entry.value;
    const description = describePreparedReviewForPrompt(stored);
    return description === null ? [] : [{ entry, stored }];
  });
  for (const { entry } of preparedReviews) entry.value = '';
  for (const { entry, stored } of preparedReviews) {
    entry.value = describePreparedReviewForPrompt(stored, Buffer.byteLength(render(), 'utf8'));
  }
  const fitPrompt = (
    projection: WorkflowPromptContext[], inputs: typeof resolvedInputs, projectedValues: WorkflowJsonValue[],
    text: string, maxChars?: number,
  ) => {
    const fits = (candidate: string) => Buffer.byteLength(candidate, 'utf8') <= MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES
      && (maxChars === undefined || candidate.trim().length <= maxChars);
    const renderProjection = () => render(projection);
    while (!fits(text)) {
      const index = inputs.findIndex((entry) => entry.reference.kind === 'session_context'
        && isWorkflowJsonObject(entry.value) && Array.isArray(entry.value.turns) && entry.value.turns.length > 0);
      if (index < 0) {
        const compacted = compactWorkflowPromptContext(projection, renderProjection, text, maxChars);
        if (compacted === null) return null;
        text = compacted;
        continue;
      }
      const entry = inputs[index]!;
      const context = WorkflowSessionContextV1Schema.parse(entry.value);
      const projected = projection.find(projected => projected.reference === entry.reference);
      const dropOldestTurns = (count: number) => {
        entry.value = projectNativeJsonValueForTransport({ ...context, turns: context.turns.slice(count), truncated: true });
        projectedValues[index] = entry.value;
        if (projected) projected.value = entry.value;
        return renderProjection();
      };
      // Removing Session turns reduces the encoded array. Find the same first
      // fitting suffix without reparsing and rendering every discarded prefix.
      text = dropOldestTurns(context.turns.length);
      if (!fits(text)) continue;
      let first = 1;
      let last = context.turns.length;
      while (first < last) {
        const middle = first + Math.floor((last - first) / 2);
        const candidate = dropOldestTurns(middle);
        if (fits(candidate)) last = middle;
        else first = middle + 1;
      }
      text = dropOldestTurns(first);
    }
    return text;
  };
  const rendered = render();
  const text = fitPrompt(promptContext, resolvedInputs, values, rendered);
  if (text === null) throw new WorkflowInputResolutionError('workflow_input_too_large');
  const projectionByReference = new Map<WorkflowValueReference, typeof promptContext>();
  for (const projected of promptContext) {
    if (preparedReviews.some(({ entry }) => entry === projected)) continue;
    const bucket = projectionByReference.get(projected.reference);
    if (bucket) bucket.push(projected);
    else projectionByReference.set(projected.reference, [projected]);
  }
  for (const [index, entry] of resolvedInputs.entries()) {
    const projection = projectionByReference.get(entry.reference);
    if (projection?.some(projected => projected.incomplete)) {
      values[index] = StrictJsonValueSchema.parse({ incomplete: true, reference: entry.reference, projection });
    }
  }
  return {
    text,
    ...(params.compactForRunStart ? {
      compactForInstructions: (maxChars: number) => fitPrompt(
        promptContext.map(entry => ({ ...entry })), resolvedInputs.map(entry => ({ ...entry })), [...values], text, maxChars,
      ),
    } : {}),
    displayText: document.displayText ?? document.text,
    ...(metricReading ? { metricReadingDocument: document } : {}),
    references: document.references.filter((mention) => mention.kind !== MENTION_KIND_V1.workflowInput),
    attachments: document.attachments,
    values,
    ...(imageInputs.length ? { imageInputs } : {}),
  };
}
