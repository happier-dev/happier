import { readRecord } from '../../inputs/inputRecords.js';
import { type ActionId } from '../actionIds.js';
import type { ActionExecutorContext, ActionPreparedInvocation, ActionPrepareOptions, ActionPrepareResult } from './types.js';
import type { ActionApprovalPolicyScopeV1 } from '../actionApprovalPolicy.js';
import type { ActionsSettingsV1 } from '../actionSettings.js';
import { type MemoryWriteAdmissionV1 } from './memoryDocumentActions.js';
import { type DiscussionStoredParticipantLaunchV1 } from '../../discussions/modelParticipantLaunch.js';
import type { ActionExecutorDeps, MachineSetupApplyPlacement } from './types.js';
import type { ActionSpec } from '../actionSpecs.js';
import type { DiscussionAnswerPolicyV1 } from '../../discussions/participants.js';
import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import type { WorkflowSessionScopeV1 } from '../../workflows/workflowSessionScopeV1.js';
import type { SessionVisualAdmissionV1 } from './sessionVisualAdmission.js';
import type { WidgetSurfaceReadV1 } from '../../widgets/actionsV1.js';

export type SessionAllowedActionSettlement = Readonly<{
  operationId: string;
  settledAtMs: number;
  succeeded: boolean;
}>;

export type SessionAllowedActionEvent = Extract<
  import('../../sessions/messages/transcriptRawRecordV1.js').TranscriptRawAgentEventV1, { type: 'allowed-action' }
>;

export type AdmittedSessionAllowedAction = Readonly<{
  invocationId: string;
  input: unknown;
  title: string;
  commit: NonNullable<ActionExecutorContext['sessionAllowedActionHistory']>['commit'];
}>;

/** Capture history custody only after the caller's Session Allow admitted the effect. */
export function admitSessionAllowedActionHistory(
  context: ActionExecutorContext | undefined,
  input: unknown,
  title: (history: NonNullable<ActionExecutorContext['sessionAllowedActionHistory']>) => string,
  createId: () => string = () => globalThis.crypto.randomUUID(),
): AdmittedSessionAllowedAction | undefined {
  const history = context?.sessionAllowedActionHistory;
  if (!history || history.sessionId !== context?.sessionApprovalConsents?.sessionId || readRecord(input).dryRun === true) return undefined;
  try {
    return { invocationId: createId(), input, title: title(history), commit: history.commit };
  } catch { return undefined; }
}

/** Keep the outer Action's history ownership across an in-process or daemon-routed child. */
export function omitChildSessionAllowedActionHistory(context: ActionExecutorContext): ActionExecutorContext {
  const executeChild = context.executeOrdinaryChildAction;
  return {
    ...context,
    sessionAllowedActionHistory: undefined,
    ...(executeChild ? { executeOrdinaryChildAction: (id, input, options) =>
      executeChild(id, input, { ...options, omitSessionAllowedActionHistory: true }) } : {}),
  };
}

/** A continued operation owns its terminal time and identity. History never changes the Action result. */
export async function publishSettledSessionAllowedAction(
  admission: AdmittedSessionAllowedAction,
  actionId: string,
  outcome: SessionAllowedActionEvent['outcome'],
  succeeded: boolean,
  operation?: ActionExecutorContext['operationAcceptance'],
): Promise<void> {
  const publish = async ({ operationId, settledAtMs, succeeded }: SessionAllowedActionSettlement) => {
    if (outcome === 'done' && !succeeded) return;
    try {
      await admission.commit(operationId, { type: 'allowed-action', v: 1, actionId, title: admission.title, settledAtMs, outcome });
    } catch { /* History publication must preserve the already settled Action result. */ }
  };
  if (operation?.actionId === actionId) operation.onSessionAllowedActionSettled?.(publish);
  else await publish({ operationId: admission.invocationId, settledAtMs: Date.now(), succeeded });
}

/** Invocation-local policy read by the executor, never caller-authored or persisted. */
export type DiscussionPublicationPolicy = Readonly<{
  ok: true; discussionId: string; answerPolicy: DiscussionAnswerPolicyV1; informationalReturn: boolean;
  exactPersonDiscussionAnswer?: true;
  reviewedInDocument?: true;
}> | ActionExecuteFailure | null;

export type PreparedCoreAdmission = Readonly<{
    actionId: ActionId;
    input: unknown;
    /** Post-hook semantic operands before domain preparation creates effect refs. */
    semanticInput?: unknown;
    context: ActionExecutorContext;
    /** Keep a creator requirement across preparation of this invocation only. */
    creatorDeciderRequirement?: ActionExecutorContext['approvalDeciderRequirement'];
    /** Failed exact IDs stay on the host side of the read-set handler. */
    sessionReadSetFailures?: readonly import('../sessionTargetV1.js').ActionSessionReadSetFailureV1[];
    /** Core-resolved review classification, including contextual overrides; never caller input. */
    safety?: ActionSpec['safety'];
    /** The approval policy found a stored "Ask first" that this Voice request still has to answer. */
    askStored?: true;
    /** The Session's saved Allow answered this invocation's Ask at admission. */
    allowedInSession?: true;
    sessionAllowedAction?: AdmittedSessionAllowedAction;
    receiverApprovalRequired?: true;
    /** Selected native Review profile facts, shared by policy and dispatch. */
    reviewEngineAdmission?: import('./review/engineAdmission.js').ReviewEngineAdmissionV1;
    /** Exact host-derived scope for this admitted Action; never caller context or persisted. */
    workflowSessionScope?: WorkflowSessionScopeV1 | null;
    /** Private parent-child admission survives preparation; never caller-authored or persisted. */
    hostInternal?: true;
    /** Home equivalence inherited from a verified parent replay, kept on local dispatch only. */
    sameHome?: ActionHomeEquivalence;
    approvalScope?: ActionApprovalPolicyScopeV1;
    globalEnvironmentScope?: true;
    /** An immediate read admits global-only policy against one settings snapshot. */
    approvalSettings?: ActionsSettingsV1;
    /** One full Environment GET, available only to immediate dispatch of the same invocation. */
    readAdmittedEnvironment?: import('./approvalScope.js').ActionApprovalScopeAdmissionV1['readAdmittedEnvironment'];
    /** Catalog policy settings for the immediate search, keyed by effective surface. */
    discoverySettings?: Map<ActionExecutorContext['surface'], ActionExecutorContext['actionsSettings']>;
    automationSubjects?: readonly import('../../automations/automationSubjectV1.js').AutomationSubjectContextV1[];
    memoryAdmission?: MemoryWriteAdmissionV1;
    /** Keep the original creation consequence after effective policy narrows the input. */
    visualAdmission?: SessionVisualAdmissionV1;
    /** Placement already read by this invocation; approval replay admits afresh. */
    widgetSurfaceRead?: WidgetSurfaceReadV1;
    /** Public prepare is deferred; immediate execute and its operation dispatch retain admission. */
    memoryAdmissionAtExecution?: true;
    /** Exact host preparation retained across the person's review and dispatch. */
    deploymentReview?: import('../../json/strictJsonValue.js').JsonValue;
    defaultDeployUiConfirmation?: boolean;
    /** Placement retained only for immediate dispatch of this Setup Apply. */
    machineSetupPlacement?: MachineSetupApplyPlacement;
    /** Workflow-step-local approved-operation read reused from prepare to dispatch; never crosses steps/replay. */
    workflowApprovedOperationResolved?: true;
    workflowApprovedOperation?: import('./types.js').ActionApprovedOperationAdmissionV1 | null;
    hostReviewedChildren?: import('./types.js').HostReviewedChildrenPlanV1;
    hostReviewedChildPolicies?: readonly import('./deploymentRoleChild.js').HostReviewedChildPolicyV1[];
    /** The child issuer already admitted this exact effect before prepared dispatch. */
    admittedReviewedChild?: true;
    /** The producer's closure retains its exact prepared facts without persisting domain state. */
    executeAdmittedAction?: import('./types.js').HostReviewedChildrenPreparationV1['executeAdmittedAction'];
    /** Deferred requester enrichment runs after review and before child-port binding. */
    prepareExecutionContext?: import('./types.js').HostReviewedChildrenPreparationV1['prepareExecutionContext'];
    /** The host continuation already invoked this private admitted dispatch callback. */
    admittedExecutionContinued?: true;
    /** The admitted client request has reached its local effect or presenting realm. */
    clientExecutionContinued?: true;
    /** The same parent review already answered this invocation's Ask, including demanded children. */
    reviewAdmitted?: true;
    /** In-process only; durable approval replay must prepare this afresh. */
    observePendingOperation?: (context: ActionExecutorContext) => Promise<import('../actionExecutionResult.js').ActionExecuteResult>;
    legacyMetadataLabel?: string;
    /** Selected intent, before ordinary Role/Profile/permission resolution. Not authority. */
    discussionParticipantLaunch?: DiscussionStoredParticipantLaunchV1;
    /** The host runner has already admitted this exact effect, including a scope refusal. */
    operationObserved?: true;
  }>;

export type PrivatePrepareResult =
    | Extract<ActionPrepareResult, { kind: 'settled' }>
    | Readonly<{ kind: 'ready'; invocation: ActionPreparedInvocation; admission: PreparedCoreAdmission }>;

export type ActionHomeEquivalence = (left: string | null | undefined, right: string | null | undefined) => boolean;

export type CoreOptions = Pick<ActionPrepareOptions, 'reviewOnly' | 'retainSessionBirth' | 'resolveWorkflowApproval'> & Readonly<{
      prepareOnly?: boolean;
      /** Immediate execute retains its already prepared memory admission across dispatch. */
      dispatchImmediately?: boolean;
      prepared?: PreparedCoreAdmission;
      /** The issuing host parent's admitted corpus; private to this invocation chain. */
      workflowSessionScope?: WorkflowSessionScopeV1 | null;
      /** Private schema admission for this exact value, invalidated by input binding. */
      admittedInputSchema?: ActionSpec['inputSchema'];
      discussionPublicationPolicy?: DiscussionPublicationPolicy;
      hostInternal?: boolean;
      /** The public Review Action entered through its Session Run RPC carrier. */
      reviewRunRpcCarrier?: true;
      approvalReplay?: boolean;
      /** This private dispatch already holds a concrete address, even if its ID resembles shorthand. */
      sessionTargetLeaf?: boolean;
      approvedApiTokenExecution?: import('../blockingApprovalCoordinator.js').BlockingApprovalTokenExecution;
      /** Private Home binding from the already-verified approval replay owner. */
      sameHome?: ActionHomeEquivalence;
      onAutomationAdmission?: (context: ActionExecutorContext) => void;
      onSessionAllowDispatch?: (admission?: AdmittedSessionAllowedAction) => void;
      sessionAllowedToolInput?: unknown;
      onEffectDispatch?: () => void;
    }>;

export type DispatchFacts = {
  executionRunStartDispatched: boolean;
  dispatchedPluginSessionInputLocalId: string | null;
};

export type CoreInvocation = Readonly<{
  actionId: ActionId;
  spec: ActionSpec;
  ctx: ActionExecutorContext;
  admittedInput: unknown;
  parsed: { data: unknown };
  data: Record<string, unknown>;
  deps: ActionExecutorDeps;
  options: CoreOptions | undefined;
}>;
