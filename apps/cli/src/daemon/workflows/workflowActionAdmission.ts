import { SCM_GIT_ACTION_SPECS } from '@happier-dev/protocol/actions/scmGitActionSpecs';
import { isScmHostingOperationRootActionV1 } from '@happier-dev/protocol/actions/scmHostingActionIdsV1';
import { hasWorkflowPullRequestEventInputs } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import type { AccountNoticeListItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { isAxiosError } from 'axios';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkflowCheckToldNoticeV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { PluginInvocationCaller, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { WorkflowAcceptedSnapshotV1, WorkflowApprovedOperationV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowTriggerConsentSteps } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { readWorkflowTriggerEventValueV1, type WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { resolveWorkflowInvocationSourceV1, WorkflowRunSummaryV1Reader, WorkflowRunInvocationIndexV1Reader,
  type WorkflowProgressEnvelopeV1, type WorkflowRunInvocationIndexV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { isWorkflowVersionOfOwnerV1 } from '@happier-dev/protocol/workflows/workflowVersionOwnerV1';
import { readWorkflowRunRequesterStartV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readAdmittedWorkflowRunVisibleTeamIdV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { admitHeldWorkflowRunEncryptionV1, resolveWorkflowRunDataKeyV1, type HeldWorkflowRunV1, type WorkflowRunReadEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { createWorkflowRunRevisionHistoryV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, openWorkflowRunRevisionRangeV1,
  parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { BrowserPreparationRow, BrowserPreparationRows } from './workflowBrowserPreparation';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import type { StoredCredentials } from '@/persistence';
import { createAutomationAccountEncryptionMaterialSnapshotV1,
  resolveValidatedAutomationAccountEncryptionV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { resolveWorkflowInvocationStructureV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';

import type { WorkflowCanvasDiscussionCreationV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';

const workflowStepAdmissionWitness = Symbol('workflowStepAdmissionWitness');
const workflowMetricNotice = Symbol('workflowMetricNotice');
export type WorkflowMetricNotice = Readonly<{
  kind: 'crossing' | 'recovery';
  curve?: WorkflowMetricNoticeCurveV1;
  occurrenceRequestId?: string;
}>;
export type WorkflowPrivateNotice = WorkflowMetricNotice
  | Readonly<{ kind: 'list'; items: readonly AccountNoticeListItemV1[] }>;
type WorkflowPrivateNoticeContext = Readonly<{
  [workflowMetricNotice]?: Readonly<{
    actionRequestId: string;
    notice?: WorkflowPrivateNotice;
    onInboxWritten?: (notice: WorkflowCheckToldNoticeV1) => void;
  }>;
}>;

export function withWorkflowPrivateNotice<T extends ActionExecutorContext>(
  context: T,
  actionRequestId: string,
  notice: WorkflowPrivateNotice | undefined,
  onInboxWritten?: (notice: WorkflowCheckToldNoticeV1) => void,
): T & WorkflowPrivateNoticeContext {
  return { ...context, [workflowMetricNotice]: { actionRequestId, notice, onInboxWritten } };
}

function readWorkflowPrivateNoticeContext(context: ActionExecutorContext) {
  const snapshot = (context as ActionExecutorContext & WorkflowPrivateNoticeContext)[workflowMetricNotice];
  return snapshot?.actionRequestId === context.actionRequestId ? snapshot : undefined;
}

export function readWorkflowPrivateNotice(context: ActionExecutorContext): WorkflowPrivateNotice | undefined {
  return readWorkflowPrivateNoticeContext(context)?.notice;
}

export function reportWorkflowPrivateNoticeWritten(context: ActionExecutorContext, notice: WorkflowCheckToldNoticeV1): void {
  readWorkflowPrivateNoticeContext(context)?.onInboxWritten?.(notice);
}

export type WorkflowCanvasDiscussionAdmission = Readonly<{
  machineId: string;
  creation: WorkflowCanvasDiscussionCreationV1;
  acquireRequester?: (signal?: AbortSignal) => Promise<Readonly<{ credentials: StoredCredentials; release(): Promise<void> }> | null>;
}>;
type WorkflowActionWitnesses = Readonly<{
  step: WorkflowStepAdmissionWitnessSource;
  canvasDiscussion?: () => WorkflowCanvasDiscussionAdmission | undefined;
}>;
type WorkflowActionWitnessContext = ActionExecutorContext & { [workflowStepAdmissionWitness]?: WorkflowActionWitnesses };

/** Host-private witness shared only in-process for one exact admitted Run/step; never serialized or reused across requests. */
export type WorkflowStepAdmissionWitness =
  | Readonly<{ kind: 'absent_approved_operation'; runId: string }>
  | Readonly<{ kind: 'unpersisted_prepare'; runId: string }>
  | WorkflowApprovalReplayAdmission
  | Readonly<{
    kind: 'step_witness';
    runId: string;
    actionRequestId: string;
    nativeAccountId?: string;
    externalAuthorization: ActionExecutorContext['externalActionExecutionAuthorization'];
    actionCaller: ActionExecutorContext['actionCaller'];
    admission: WorkflowActionAdmission;
    actionInvocation: WorkflowInvocationBindingRowV1;
    structure?: NonNullable<Awaited<ReturnType<typeof resolveWorkflowInvocationStructureV1>>> | null;
    ancestorRowsById?: ReadonlyMap<string, WorkflowInvocationBindingRowV1 | undefined>;
  }>;

/** Approval replay can expose the stored Automation admission without carrying dispatch authority. */
export type WorkflowApprovalReplayAdmission = Readonly<{
  kind: 'approval_replay';
  runId: string;
  actionRequestId: string;
  caller?: Extract<PluginInvocationCaller, { kind: 'automationRun' }>;
  workflowTriggerAsk?: true;
  admission: Pick<WorkflowActionAdmission, 'run' | 'accepted'>;
}>;

export type WorkflowStepAdmissionWitnessSource =
  | WorkflowStepAdmissionWitness
  | (() => WorkflowStepAdmissionWitness | undefined);

export function withWorkflowStepAdmissionWitness<T extends ActionExecutorContext>(
  context: T,
  witness: WorkflowStepAdmissionWitnessSource,
  canvasDiscussion?: WorkflowActionWitnesses['canvasDiscussion'],
): T {
  const replayAsks = typeof witness !== 'function' && witness.kind === 'approval_replay' && witness.actionRequestId === context.actionRequestId && witness.workflowTriggerAsk;
  return { ...context, ...(replayAsks ? { workflowTriggerAsk: true as const } : {}),
    [workflowStepAdmissionWitness]: { step: witness, canvasDiscussion } };
}

export function readWorkflowStepAdmissionWitness(
  context: ActionExecutorContext | undefined,
): WorkflowStepAdmissionWitness | undefined {
  if (!context || typeof context !== 'object') return undefined;
  const witness = (context as WorkflowActionWitnessContext)[workflowStepAdmissionWitness]?.step;
  return typeof witness === 'function' ? witness() : witness;
}

/** Host approval and ordinary execution expose the same Automation caller to plugins. */
export function projectAutomationInvocationCaller(caller: ActionExecutorContext['actionCaller']):
  Extract<PluginInvocationCaller, { kind: 'automationRun' }> | undefined {
  if (caller?.kind === 'automationRun') return caller;
  if (caller?.kind === 'workflowRun' && caller.automation) {
    return { kind: 'automationRun', runId: caller.runId, ...caller.automation };
  }
  return undefined;
}

export function projectWorkflowApprovalReplayAdmission(
  admission: WorkflowActionAdmission, actionRequestId: string, workflowTriggerAsk: boolean,
): WorkflowApprovalReplayAdmission {
  const { run, accepted } = admission;
  const { origin } = run;
  const caller = origin.kind === 'automation' && origin.cause
    ? { kind: 'automationRun' as const, runId: run.id, automationId: origin.automationId, cause: origin.cause }
    : undefined;
  return { kind: 'approval_replay', runId: run.id, actionRequestId, caller,
    ...(workflowTriggerAsk ? { workflowTriggerAsk: true } : {}), admission: { run, accepted } };
}

function readWorkflowPluginTriggerEvent(run: WorkflowRunSummaryV1) {
  const origin = run.origin;
  return origin.kind === 'automation' && origin.cause?.kind === 'trigger' && origin.cause.triggerKind === 'pluginEvent'
    ? { automationId: origin.automationId, event: origin.cause.evidence.eventRef }
    : undefined;
}

export function projectWorkflowTriggerEventInvocationBinding(
  context: ActionExecutorContext | undefined,
  caller: PluginInvocationCaller | undefined,
): Pick<PluginInvocationContext, 'readAcceptedWorkflowTriggerEventValue'> {
  if (caller?.kind !== 'automationRun') return {};
  const witness = readWorkflowStepAdmissionWitness(context);
  if ((witness?.kind !== 'step_witness' && witness?.kind !== 'approval_replay') || witness.runId !== caller.runId
    || witness.actionRequestId !== context?.actionRequestId) return {};
  const trigger = readWorkflowPluginTriggerEvent(witness.admission.run);
  if (!trigger || trigger.automationId !== caller.automationId) return {};
  const { event } = trigger;
  const values = witness.admission.accepted.triggerEventValues;
  if (values === undefined) return {};
  return { readAcceptedWorkflowTriggerEventValue: path => readWorkflowTriggerEventValueV1(values, { kind: 'trigger_event', event, path: [...path] }) };
}

type RepositoryApproval = Extract<WorkflowAcceptedSnapshotV1['source'], { kind: 'repo' }>['versionApproval'];

export function readRepositoryStepConsentMode(approval: RepositoryApproval,
  eventValues: readonly WorkflowTriggerEventValueV1[] | undefined): 'owner' | 'occurrence' | undefined {
  if (approval?.kind === 'start') return 'occurrence';
  if (approval?.kind === 'pullRequest') return hasWorkflowPullRequestEventInputs(approval, eventValues) ? 'occurrence' : 'owner';
  if (approval?.kind === 'schedule' && !eventValues?.length) return 'owner';
  return undefined;
}

export function workflowActionOperand(actionId: string | undefined, input: unknown) {
  if (actionId !== ACTION_INVOKE_ACTION_ID_V1) return { actionId, input };
  const envelope = record(input);
  const target = PluginContributionIdentityV1Schema.safeParse(envelope.action);
  return target.success ? { actionId: formatQualifiedPluginActionId(target.data), input: envelope.input } : null;
}

/** Actions that work at a hosting provider, without the ones that only read or only write the local checkout. */
const hostingWriteActions = new Set<string>(SCM_GIT_ACTION_SPECS
  .filter(spec => ('hostingCredentials' in spec && spec.hostingCredentials === true || isScmHostingOperationRootActionV1(spec.id))
    && spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'write')
  .map(spec => spec.id));

export function isWorkflowGithubAction(actionId: string | undefined, input: unknown): boolean {
  const target = workflowActionOperand(actionId, input)?.actionId;
  return !!target && (hostingWriteActions.has(target)
    || parseQualifiedPluginActionId(target)?.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId);
}

/** File trust cannot supply the own-step waiver to GitHub. The publisher has its own operand-scoped approval. */
export function omitPullRequestGithubStepOwnership(context: ActionExecutorContext,
  source: WorkflowAcceptedSnapshotV1['source'] | undefined, actionId: string, input: unknown): ActionExecutorContext {
  const caller = context.actionCaller;
  if (source?.kind !== 'repo' || source.versionApproval?.kind !== 'pullRequest'
    || caller?.kind !== 'workflowRun' || !caller.stepSavedByOwner || !isWorkflowGithubAction(actionId, input)) return context;
  const { stepSavedByOwner: _stepSavedByOwner, ...actionCaller } = caller;
  return { ...context, actionCaller };
}

/**
 * Whether an owner or their Agent saved the version, or the owner trusted the exact Repository Workflow for its trigger.
 * Somebody else with access may have changed a shared Workflow or a repository file. A Workflow inside this one gets its
 * values from the Workflows around it, so its steps also depend on those versions. A trigger set to Ask always asks.
 * `by: 'person'` requires the owner's personal authorship or trust.
 */
export function isWorkflowStepOfOwner(accepted: Pick<WorkflowAcceptedSnapshotV1, 'source' | 'frozenChildrenSavedBy' | 'origin'>
  & Readonly<{ triggerEventValues?: readonly WorkflowTriggerEventValueV1[] }>,
  sourceKey: string | undefined, ownerAccountId: string, by?: 'person'): boolean {
  const { source, frozenChildrenSavedBy } = accepted;
  if (accepted.origin?.triggerAsks) return false;
  // Approving an Agent's start does not turn it into the person's scheduled or repeated Run.
  if (source.kind === 'repo' && accepted.origin?.authenticatedStarterV1 === undefined) return false;
  const savedBy = source.kind === 'repo'
    ? source.versionApproval && readRepositoryStepConsentMode(source.versionApproval, accepted.triggerEventValues) === 'owner'
      ? { kind: 'person' as const, accountId: source.versionApproval.accountId } : null
    : source.kind === 'saved' || source.kind === 'automation' && source.definitionId !== undefined ? source.savedBy ?? null
    : source.kind === 'automation' ? source.inlineSavedBy
    : source.kind === 'inline' && (source.sourceArtifactId !== undefined || source.sourceSavedBy !== undefined)
      ? source.sourceSavedBy ?? null : undefined;
  const children = sourceKey === '$root' ? [] : frozenChildrenSavedBy === undefined ? [null] : Object.values(frozenChildrenSavedBy);
  return isWorkflowVersionOfOwnerV1([...(savedBy === undefined && !by ? [] : [savedBy]), ...children], ownerAccountId, by);
}

export function readWorkflowRepositoryVersionConsent(run: WorkflowRunSummaryV1, accepted: WorkflowAcceptedSnapshotV1) {
  const { source, origin, triggerEventValues } = accepted;
  const approval = source.kind === 'repo' ? source.versionApproval : undefined;
  if (!approval || approval.accountId !== run.ownerAccountId || origin?.triggerAsks) return undefined;
  if (approval.kind === 'pullRequest') {
    return origin?.authenticatedStarterV1?.requester.accountId === approval.accountId
      && readWorkflowPluginTriggerEvent(run)?.event.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId ? approval : undefined;
  }
  if (triggerEventValues?.length) return undefined;
  if (approval.kind === 'start') return run.origin.kind === 'direct' ? approval : undefined;
  return run.origin.kind === 'automation' && run.origin.cause?.kind === 'trigger' && run.origin.cause.triggerKind === 'schedule'
    && origin?.authenticatedStarterV1?.requester.accountId === run.ownerAccountId ? approval : undefined;
}

type RepositoryOccurrence = Pick<WorkflowProgressEnvelopeV1['invocationPath'], 'scope' | 'blockId'> & Readonly<{
  sourceKey: string;
  inputs: WorkflowAcceptedSnapshotV1['inputs'];
  execution: Extract<WorkflowProgressEnvelopeV1['execution'], { kind: 'action' }>;
}>;

function readRepositoryOccurrence(accepted: WorkflowAcceptedSnapshotV1, occurrence: RepositoryOccurrence,
  starterInputs: readonly string[]) {
  let definition = accepted.authoredDefinition;
  let names = new Set(starterInputs);
  let suiteBrowserProfileId: string | undefined;
  const sourceKey = resolveWorkflowInvocationSourceV1(occurrence.scope, (_source, blockId) => {
    const call = walkWorkflowBlocks(definition.blocks).find(block => block.id === blockId);
    if (call?.kind !== 'workflow') return undefined;
    const child = accepted.frozenChildren[call.workflowRef];
    if (!child) return undefined;
    names = new Set(child.inputs.filter(({ name, default: value, defaultFrom }) => {
      const binding = call.input[name];
      return binding === undefined ? !defaultFrom && value !== undefined : binding.kind === 'literal'
        || (binding.kind === 'input' && names.has(binding.name));
    }).map(({ name }) => name));
    if (definition.purpose === 'suite') suiteBrowserProfileId = definition.defaults.browserProfileId ?? suiteBrowserProfileId;
    definition = child;
    return call.workflowRef;
  });
  return sourceKey === occurrence.sourceKey
    ? { approvedInputs: names, browserProfileId: definition.defaults.browserProfileId ?? suiteBrowserProfileId } : undefined;
}

export function workflowRunHasConsent(run: WorkflowRunSummaryV1, accepted: WorkflowAcceptedSnapshotV1): boolean {
  const kind = readWorkflowRepositoryVersionConsent(run, accepted)?.kind;
  return kind === 'start' || kind === 'pullRequest' || readWorkflowRunConsents(run, accepted).length > 0;
}

/**
 * What this Run's owner already said yes to: the review stored with the Run, and the steps of their own Workflow, as written.
 * They said that yes when they pressed Start, approved the start their Agent asked for, or switched the trigger on.
 */
export function readWorkflowRunConsents(run: WorkflowRunSummaryV1, accepted: WorkflowAcceptedSnapshotV1,
  occurrence?: RepositoryOccurrence | null): readonly WorkflowApprovedOperationV1[] {
  const stored = accepted.approvedOperation ? [accepted.approvedOperation] : [];
  const { origin } = accepted;
  const approval = readWorkflowRepositoryVersionConsent(run, accepted);
  let repositoryOccurrence: ReturnType<typeof readRepositoryOccurrence>;
  if (approval && readRepositoryStepConsentMode(approval, accepted.triggerEventValues) === 'occurrence') {
    if (!occurrence) return stored;
    if (occurrence.sourceKey !== '$root' && !isWorkflowVersionOfOwnerV1(Object.keys(accepted.frozenChildren)
      .filter(ref => !Object.hasOwn(accepted.repositoryDigests ?? {}, ref))
      .map(ref => accepted.frozenChildrenSavedBy?.[ref] ?? null), run.ownerAccountId)) return stored;
    const eventInputNames = new Set(approval.kind === 'pullRequest' ? approval.eventInputNames : undefined);
    const approvedInputs = approval.kind === 'start' ? approval.inputNames ?? []
      : accepted.authoredDefinition.inputs.filter(({ name, default: value, defaultFrom }) =>
        !eventInputNames.has(name) && value !== undefined && !defaultFrom && sameStrictJsonValue(accepted.inputs[name], value)).map(({ name }) => name);
    repositoryOccurrence = readRepositoryOccurrence(accepted, occurrence, approvedInputs);
    if (!repositoryOccurrence) return stored;
  } else if (!approval && (accepted.source.kind === 'repo'
    || (origin?.authenticatedStarterV1?.requester ?? origin?.startApprovedBy)?.accountId !== run.ownerAccountId)) {
    return stored;
  }
  const occurrenceChild = occurrence && accepted.frozenChildren[occurrence.sourceKey];
  const steps = projectWorkflowTriggerConsentSteps({ definition: accepted.authoredDefinition,
    children: !occurrence ? accepted.frozenChildren : occurrenceChild ? { [occurrence.sourceKey]: occurrenceChild } : {},
    materializedLeaves: accepted.materializedLeaves.filter(leaf => occurrence
      ? leaf.sourceKey === occurrence.sourceKey && leaf.blockId === occurrence.blockId
      : isWorkflowStepOfOwner(accepted, leaf.sourceKey, run.ownerAccountId)),
    deployment: false, unreviewedValues: true,
    repository: occurrence && repositoryOccurrence ? {
      ...repositoryOccurrence, inputs: occurrence.inputs, execution: occurrence.execution,
    } : undefined,
  });
  return steps.length === 0 ? stored
    : [...stored, { parent: { actionId: 'workflow.run.start', input: {} }, approvedBy: { accountId: run.ownerAccountId }, steps }];
}

export function workflowActionUsesStepAdmissionWitness(run: WorkflowRunSummaryV1, accepted: WorkflowAcceptedSnapshotV1,
  hasRunConsent: boolean): boolean {
  return hasRunConsent || ((accepted.triggerEventValues?.length ?? 0) > 0
    && readWorkflowPluginTriggerEvent(run) !== undefined);
}

export function readWorkflowCanvasDiscussionAdmission(context: ActionExecutorContext): WorkflowCanvasDiscussionAdmission | undefined {
  return (context as WorkflowActionWitnessContext)[workflowStepAdmissionWitness]?.canvasDiscussion?.();
}

export function withWorkflowCanvasDiscussionReplay<T extends ActionExecutorContext>(
  context: T, admission: WorkflowCanvasDiscussionAdmission,
): T {
  const witnesses = (context as WorkflowActionWitnessContext)[workflowStepAdmissionWitness];
  return withWorkflowStepAdmissionWitness(context, witnesses?.step ?? (() => undefined), () => admission);
}

function parseWorkflowActionRequestId(
  runId: string,
  requestId: string | undefined,
): Readonly<{ logicalInvocationId: string; attempt: string }> | null {
  if (!requestId || !requestId.startsWith(`${runId}/`)) return null;
  const identity = requestId.slice(runId.length + 1);
  const separator = identity.lastIndexOf('/');
  const logicalInvocationId = identity.slice(0, separator);
  const attempt = identity.slice(separator + 1);
  if (separator <= 0 || !/^(0|[1-9][0-9]*)$/.test(attempt)) return null;
  return { logicalInvocationId, attempt };
}

/** Builds the existing in-process `step_witness` from the coordinator's already-committed Run and `admitting` row. */
export function createWorkflowStepAdmissionWitness(params: Readonly<{
  run: WorkflowRunSummaryV1;
  accepted: WorkflowAcceptedSnapshotV1;
  nativeAccountId?: string;
  context: ActionExecutorContext;
  actionInvocation: WorkflowInvocationBindingRowV1;
  openInvocation: WorkflowActionAdmission['openInvocation'];
  readInvocation: WorkflowActionAdmission['readInvocation'];
  revisions: WorkflowActionAdmission['revisions'];
  ancestorRowsById?: ReadonlyMap<string, WorkflowInvocationBindingRowV1 | undefined>;
}>): Extract<WorkflowStepAdmissionWitness, { kind: 'step_witness' }> | undefined {
  const runId = params.run.id;
  const requestId = params.context.actionRequestId;
  const externalOrigin = params.context.externalActionExecutionAuthorization?.binding.workflowActionOrigin;
  const externalRun = externalOrigin?.runId === runId && externalOrigin.requestId === requestId;
  const localCaller = params.context.actionCaller;
  const localRun = localCaller?.kind === 'workflowRun' && localCaller.runId === runId
    && params.context.executionRunWorkflowRunId === runId;
  if (!requestId || !(externalRun || localRun)) return undefined;
  const parsed = parseWorkflowActionRequestId(runId, requestId);
  if (!parsed) return undefined;
  if (!(params.run.state === 'claimed' || params.run.state === 'running')
    || params.run.workflowCustodyState !== 'pending'
    || (params.nativeAccountId !== undefined && params.run.ownerAccountId !== params.nativeAccountId)) return undefined;
  if (!externalRun && params.context.externalActionExecutionAuthorization
    && (!localRun || !sameStrictJsonValue(params.accepted.authorization.externalActionExecutionAuthorization,
      { v: params.context.externalActionExecutionAuthorization.v, token: params.context.externalActionExecutionAuthorization.token,
        binding: params.context.externalActionExecutionAuthorization.binding }))) return undefined;
  const { index, progress } = params.actionInvocation;
  if (index.runId !== runId || index.attempt !== parsed.attempt || index.lifecycle !== 'admitting'
    || progress.logicalInvocationRecordId !== parsed.logicalInvocationId
    || progress.blockKind !== 'action') return undefined;
  const admission: WorkflowActionAdmission = {
    run: params.run,
    accepted: params.accepted,
    visibleTeamId: localCaller?.kind === 'workflowRun' ? localCaller.visibleTeamId : undefined,
    logicalInvocationId: parsed.logicalInvocationId,
    attempt: parsed.attempt,
    openInvocation: params.openInvocation,
    readInvocation: params.readInvocation,
    revisions: params.revisions,
    readActionInvocation: async invocationPhase => invocationPhase === 'dispatch' ? params.actionInvocation : undefined,
  };
  return {
    kind: 'step_witness',
    runId,
    actionRequestId: requestId,
    ...(params.nativeAccountId !== undefined ? { nativeAccountId: params.nativeAccountId } : {}),
    externalAuthorization: params.context.externalActionExecutionAuthorization,
    actionCaller: params.context.actionCaller,
    admission,
    actionInvocation: params.actionInvocation,
    ...(params.ancestorRowsById ? { ancestorRowsById: params.ancestorRowsById } : {}),
  };
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

export type WorkflowActionAdmissionReaderParams = Readonly<{
  /** Credentialed native Account scope, never supplied by approval content. */
  nativeAccountId?: string;
  storage: Pick<ReturnType<typeof createWorkflowRunStorageClient>, 'execute'>;
  resolveEncryption: (context: ActionExecutorContext) => Promise<WorkflowRunReadEncryptionV1 | null>;
}>;

export type WorkflowActionAdmission = Readonly<{
  run: WorkflowRunSummaryV1;
  accepted: WorkflowAcceptedSnapshotV1;
  visibleTeamId?: string | null;
  logicalInvocationId: string;
  attempt: string;
  openInvocation(value: unknown): WorkflowInvocationBindingRowV1 | undefined;
  readInvocation(id: string): Promise<WorkflowInvocationBindingRowV1 | undefined>;
  readActionInvocation(phase: 'prepare' | 'dispatch' | 'approval_replay'): Promise<WorkflowInvocationBindingRowV1 | undefined>;
  sessionStartInvocation?: WorkflowInvocationBindingRowV1;
  revisions: ReturnType<typeof createWorkflowRunRevisionHistoryV1>;
  sessionStartVisibleTeamId?: string | null;
  browserPreparationRows?: BrowserPreparationRows;
  /** Only a Run read back from Home; a running coordinator has its own rows. */
  readFinishedSteps?(): Promise<readonly Readonly<{ runId: string; lifecycle: WorkflowRunInvocationIndexV1['lifecycle'];
    execution?: WorkflowProgressEnvelopeV1['execution'] }>[]>;
}>;

function canReadWorkflowApprovalReplay(row: WorkflowInvocationBindingRowV1, requestId: string): boolean {
  const execution = row.progress.execution;
  if (execution?.kind !== 'action' || execution.actionRequestId !== requestId) return false;
  // The observer can record Running before the approved effect reads its admission.
  return row.index.lifecycle === 'waiting_for_approval'
    || (row.index.lifecycle === 'running' && ActionApprovalRequestCreatedResultSchema.safeParse(execution.output).success);
}

/** Session access inherits the accepted Run audience. An encrypted Run seals its Team. */
export function readWorkflowSessionStartVisibleTeamId(
  mode: 'plain' | 'e2ee',
  accepted: Readonly<{ visibleTeamId?: string | null }>,
  census: Readonly<{ visibleTeamId: string | null }>,
): string | null {
  return mode === 'e2ee' ? accepted.visibleTeamId ?? null : census.visibleTeamId;
}

/** Credentialed ingress and approval replay share the Account mode/material owner. */
export function createCredentialedWorkflowActionAdmissionReader(params: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  heldWorkflowRun?: HeldWorkflowRunV1;
}>): ReturnType<typeof createWorkflowActionAdmissionReader> {
  return createWorkflowActionAdmissionReader({
    nativeAccountId: readAccountIdFromToken(params.credentials.token) ?? undefined,
    storage: createWorkflowRunStorageClient({ token: params.credentials.token, serverHttpBaseUrl: params.serverHttpBaseUrl }),
    resolveEncryption: createCredentialedWorkflowRunEncryptionResolver(params),
  });
}

/** Crypto for the existing Run-bound reader, never an API root's content fallback. */
export function createCredentialedWorkflowRunEncryptionResolver(params: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  heldWorkflowRun?: HeldWorkflowRunV1;
  homeReadConnection?: HomeReadConnection;
}>): WorkflowActionAdmissionReaderParams['resolveEncryption'] {
  return async context => {
    const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
    const signal = context.signal ?? new AbortController().signal;
    const resolved = await resolveValidatedAutomationAccountEncryptionV1({ signal,
      resolveAccountEncryptionCurrentness: async currentnessSignal => requester?.accountEncryptionCurrentness
        ?? exchangeAfterHomeReconnect(params.homeReadConnection, currentnessSignal, () =>
          readAccountEncryptionCurrentnessForRead({ token: params.credentials.token, credentials: params.credentials,
            serverBaseUrl: params.serverHttpBaseUrl, signal: currentnessSignal })),
      resolveAccountEncryptionMaterial: async () => createAutomationAccountEncryptionMaterialSnapshotV1(params.credentials),
    });
    const admitted = admitHeldWorkflowRunEncryptionV1(resolved, params.credentials.heldWorkflowRun ?? params.heldWorkflowRun);
    return admitted.kind === 'available' ? admitted : null;
  };
}

/** One exact accepted Run and its sealed invocation rows, shared by policy and reviewed consent. */
export function createWorkflowActionAdmissionReader(params: WorkflowActionAdmissionReaderParams):
  (request: Readonly<{ runId: string; context: ActionExecutorContext; phase?: 'approval_replay'; invocationRecordId?: string }>) => Promise<WorkflowActionAdmission | null> {
  return async ({ runId, context, phase, invocationRecordId }) => {
    const requestId = context.actionRequestId;
    const externalOrigin = context.externalActionExecutionAuthorization?.binding.workflowActionOrigin;
    const externalRun = externalOrigin?.runId === runId && externalOrigin.requestId === requestId;
    const localCaller = context.actionCaller;
    const localRun = localCaller?.kind === 'workflowRun' && localCaller.runId === runId
      && context.executionRunWorkflowRunId === runId;
    // Signed replay retains its Run-start root. Native replay uses the
    // credentialed Account and sealed authorization below, never Artifact policy.
    if (phase === 'approval_replay' && !externalRun
      && (!localRun || !context.externalActionExecutionAuthorization && !params.nativeAccountId)) return null;
    if (!requestId || !(externalRun
      || localRun)) return null;
    const sessionStartLeaf = externalRun ? externalOrigin?.sessionStartLeaf : undefined;
    const parsedRequestId = sessionStartLeaf ? null : parseWorkflowActionRequestId(runId, requestId);
    const retainedInvocationId = !parsedRequestId && phase === 'approval_replay' ? invocationRecordId : undefined;
    if (!sessionStartLeaf && !parsedRequestId && !retainedInvocationId) return null;
    context.signal?.throwIfAborted();
    const options = context.signal ? { signal: context.signal } : {};
    const [rawStored, material] = await Promise.all([
      params.storage.execute({ operation: 'get', runId }, options),
      params.resolveEncryption(context),
    ]);
    const stored = record(rawStored);
    const run = WorkflowRunSummaryV1Reader.safeParse(stored.run);
    const census = WorkflowRunRecipientCensusResponseV1Schema.safeParse(stored.keyCensus);
    if (!run.success || run.data.id !== runId
      // Home signs the fresh leaf only after admitting the exact invocation.
      || (!sessionStartLeaf && (!(run.data.state === 'claimed' || run.data.state === 'running'
        || phase === 'approval_replay' && run.data.state === 'paused') || run.data.workflowCustodyState !== 'pending'))
      || !census.success || census.data.runId !== runId
      || census.data.ownerAccountId !== run.data.ownerAccountId || typeof stored.acceptedEnvelope !== 'string') return null;
    if (!material) return null;
    const key = await resolveWorkflowRunDataKeyV1({ encryption: material, census: census.data, accountMadeOnly: true });
    if (key.kind !== 'available') return null;
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.encryption.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.data.ownerAccountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(stored.acceptedEnvelope) });
    if (opened.kind !== 'available') return null;
    if (phase === 'approval_replay' && !externalRun && !context.externalActionExecutionAuthorization
      && (params.nativeAccountId !== run.data.ownerAccountId || context.runtimeAccountId !== params.nativeAccountId
        || opened.content.authorization.externalActionExecutionAuthorization && !readWorkflowRunRequesterStartV1(opened.content.authorization)
        || localCaller?.kind !== 'workflowRun'
        || !sameStrictJsonValue(localCaller.authorization, opened.content.authorization))) return null;
    if (!externalRun && context.externalActionExecutionAuthorization
      && (!localRun || !sameStrictJsonValue(opened.content.authorization.externalActionExecutionAuthorization,
        { v: context.externalActionExecutionAuthorization.v, token: context.externalActionExecutionAuthorization.token,
          binding: context.externalActionExecutionAuthorization.binding }))) return null;
    const openInvocationWithRow = (detail: Readonly<Record<string, unknown>>, row: WorkflowInvocationBindingRowV1['index']): WorkflowInvocationBindingRowV1 | undefined => {
      if (row.runId !== runId || typeof detail.contentEnvelope !== 'string') return undefined;
      const progress = openWorkflowProgressStoredEnvelopeV1({ ...key.encryption.runCrypto,
        binding: { v: 1, purpose: 'invocation_progress', accountId: census.data.ownerAccountId, runId,
          recordId: row.id, sequence: row.sequence, parentRecordId: row.parentRecordId,
          memberOrdinal: row.memberOrdinal, attempt: row.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(detail.contentEnvelope) });
      return progress.kind === 'available' && progress.content.attempt === row.attempt
        ? { index: row, progress: progress.content } : undefined;
    };
    const openInvocation = (value: unknown): WorkflowInvocationBindingRowV1 | undefined => {
      const detail = record(value);
      const index = WorkflowRunInvocationIndexV1Reader.safeParse(detail.index);
      if (!index.success) return undefined;
      return openInvocationWithRow(detail, index.data);
    };
    const readInvocation = async (id: string) => {
      const row = openInvocation(record(await params.storage.execute({ operation: 'invocations.get', runId,
        invocationId: id }, options)).invocation);
      return row?.index.id === id ? row : undefined;
    };
    const retained = retainedInvocationId ? await readInvocation(retainedInvocationId) : undefined;
    const sessionStartInvocation = sessionStartLeaf ? await readInvocation(sessionStartLeaf.invocationId).catch(error => {
      if (isAxiosError(error) && error.response?.status === 404) return undefined;
      throw error;
    }) : undefined;
    const identity = sessionStartInvocation
      ? { logicalInvocationId: sessionStartInvocation.progress.logicalInvocationRecordId, attempt: sessionStartInvocation.index.attempt }
      : parsedRequestId ?? (retained?.progress.blockKind === 'step' && canReadWorkflowApprovalReplay(retained, requestId)
      ? { logicalInvocationId: retained.progress.logicalInvocationRecordId, attempt: retained.index.attempt } : null);
    if (!identity) return null;
    const { logicalInvocationId, attempt } = identity;
    const readActionInvocation = async (invocationPhase: 'prepare' | 'dispatch' | 'approval_replay') => {
      if (sessionStartLeaf || (invocationPhase === 'approval_replay') !== (phase === 'approval_replay')) return undefined;
      if (retained) return retained;
      let detail = record(record(await params.storage.execute({ operation: 'invocations.get', runId,
        invocationId: logicalInvocationId }, options)).invocation);
      let index = WorkflowRunInvocationIndexV1Reader.safeParse(detail.index);
      // Recovery keeps the logical request while the slot owner selects its physical attempt.
      if (index.success && index.data.attempt !== attempt && index.data.parentRecordId) {
        detail = record(record(await params.storage.execute({ operation: 'invocations.current', runId,
          parentRecordId: index.data.parentRecordId, memberOrdinal: index.data.memberOrdinal }, options)).invocation);
        index = WorkflowRunInvocationIndexV1Reader.safeParse(detail.index);
      }
      if (!index.success || index.data.runId !== runId || index.data.attempt !== attempt
        || (invocationPhase !== 'approval_replay' && index.data.lifecycle !== 'admitting'
          && !(invocationPhase === 'prepare' && index.data.lifecycle === 'pending'))) return undefined;
      const row = openInvocationWithRow(detail, index.data);
      if (row?.progress.logicalInvocationRecordId !== logicalInvocationId || row.progress.blockKind !== 'action') return undefined;
      return invocationPhase !== 'approval_replay' || canReadWorkflowApprovalReplay(row, requestId) ? row : undefined;
    };
    const readCompletedInvocations = async (required = false) => {
      const steps: WorkflowInvocationBindingRowV1[] = [];
      let cursor: string | undefined;
      do {
        const page = record(await params.storage.execute({ operation: 'invocations.list', runId, lifecycles: ['completed'],
          progressEnvelopes: true, ...(cursor ? { cursor } : {}), pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, options));
        if (required && !Array.isArray(page.invocations)) throw new Error('workflow_invocations_unavailable');
        const envelopes = record(page.progressEnvelopesByInvocationId);
        for (const value of Array.isArray(page.invocations) ? page.invocations : []) {
          const index = WorkflowRunInvocationIndexV1Reader.parse(value);
          // Home leaves out an envelope that no longer fits the page.
          const step = openInvocationWithRow({ contentEnvelope: envelopes[index.id] }, index) ?? await readInvocation(index.id);
          if (step) steps.push(step);
          else if (required) throw new Error('workflow_invocation_progress_unavailable');
        }
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
      } while (cursor);
      return steps;
    };
    const projectPreparationRow = ({ index, progress }: WorkflowInvocationBindingRowV1): BrowserPreparationRow => ({
      recordId: index.id, path: progress.invocationPath, lifecycle: index.lifecycle, sequence: index.sequence,
      acceptedAtMs: Date.parse(index.createdAt), parentKey: index.parentRecordId ?? undefined,
      memberOrdinal: index.memberOrdinal, execution: progress.execution,
    });
    const browserPreparationRows: BrowserPreparationRows = {
      completed: async () => (await readCompletedInvocations(true)).map(projectPreparationRow),
      parent: async key => {
        const parent = await readInvocation(key);
        if (!parent) throw new Error('workflow_invocation_progress_unavailable');
        return projectPreparationRow(parent);
      },
      isCurrent: async row => {
        if (!row.parentKey || row.memberOrdinal === undefined) throw new Error('workflow_invocation_slot_unavailable');
        const detail = record(await params.storage.execute({ operation: 'invocations.current', runId,
          parentRecordId: row.parentKey, memberOrdinal: row.memberOrdinal }, options));
        const current = WorkflowRunInvocationIndexV1Reader.parse(record(detail.invocation).index);
        return current.runId === runId && current.id === row.recordId;
      },
    };
    const readFinishedSteps = async () => (await readCompletedInvocations())
      .map(({ index, progress }) => ({ runId: index.runId, lifecycle: index.lifecycle, execution: progress.execution }));
    return { run: run.data, accepted: opened.content, logicalInvocationId, attempt,
      visibleTeamId: readAdmittedWorkflowRunVisibleTeamIdV1(key.encryption.runCrypto.mode, opened.content, census.data),
      openInvocation, readInvocation, readActionInvocation, sessionStartInvocation, browserPreparationRows, readFinishedSteps,
      revisions: createWorkflowRunRevisionHistoryV1(async range => {
        const { revisionRecords } = record(await params.storage.execute({
          operation: 'run-revisions.read', runId, selector: range,
        }, options));
        const revisions = openWorkflowRunRevisionRangeV1({ ...key.encryption.runCrypto,
          accountId: census.data.ownerAccountId, runId, range, revisionRecords });
        return revisions.kind === 'available' ? revisions.contents : undefined;
      }),
      ...(sessionStartInvocation ? {
        sessionStartVisibleTeamId: readWorkflowSessionStartVisibleTeamId(key.encryption.runCrypto.mode, opened.content, census.data),
      } : {}),
    };
  };
}
