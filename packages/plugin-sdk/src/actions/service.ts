import { pluginActionDeclarationIsReadOnlyForInput as canonicalPluginActionDeclarationIsReadOnlyForInput } from '@happier-dev/protocol/plugins/actions/readOnly';
import { getActionSpec as canonicalGetActionSpec, PLUGIN_ACTION_INPUT_SCHEMAS, PluginInvocableActionIdSchema } from '@happier-dev/protocol/actions/actionSpecs';
import type { PluginActionDeclaration } from '../definePlugin.js';

import type { JsonValue, PluginContributionRef } from '../identity.js';
import type { PluginMachineMaterializationRefV1 } from '../invocation.js';
import type { QualifiedConnectedAccountRef } from '../connectedAccounts.js';
import type { PluginCancellationOptions } from '../lifecycle.js';
import type { ActionSessionAddressV1 } from '../sessions/sessionTargets.js';
import type { Disposable } from '../lifecycle.js';
import {
  actionInputOptionValueKey,
  isSameActionInputOptionValue,
  normalizeActionInputByFieldHints,
  readActionInputOptionValue,
  resolveEffectiveActionInputFields,
} from './inputHints.js';
import { PluginMachineExecutionOriginV1Schema } from './executionOrigin.js';
import type { PluginMachineExecutionRoutingV1 } from './executionOrigin.js';
import type { ActionExecuteResult, ActionApprovalRequestCreatedResult } from './dtos/pluginActionDtoSupport.generated.js';
import type {
  ActionInputFieldHint,
  ActionInputHints,
  ActionInputOption,
  ActionInputOptionValue,
  ActionInputPredicate,
  ActionSpec,
  EffectiveActionInputField,
  PluginActionInputById,
  PluginActionResultById,
  PluginActionContributionV2,
  PluginInvocableActionId,
  PluginMachineExecutionOriginV1,
  SessionTranscriptGetExternalShareableInputV1,
  SessionTranscriptGetExternalShareableResultV1,
} from './actionTypeMap.generated.js';
import type { ActionContract, ActionHandler } from './contracts.js';
export type { PluginActionInvocationBindingV1 } from '@happier-dev/protocol/plugins/actions/v2';
/** Statically declared input operands rendered by the host's Action confirmation. */
export type { PluginActionConfirmationInputFieldV2 as ActionConfirmationInputField } from '@happier-dev/protocol/plugins/actions/v2';
import { projectProtocolValue } from '../protocol/projectProtocolValue.js';
import type {
  AdmittedTargetedOperationExecutionHandle,
  AdmittedTargetedOperationIdentity,
} from './admittedTargetedOperation.js';

export {
  isPluginActionHandlerInvocationNotStartedAdvisory,
} from '../errors.js';
export type { PluginActionHandlerInvocation } from '../errors.js';

export type {
  ActionContract,
  PluginActionReadObserver,
  PluginActionReadInvalidation,
  ActionHandler,
  PluginActionInvocationSurfaceV2,
  PluginClientActionUi,
    PluginAccountActionContext,
    PluginAccountActionHandler,
} from './contracts.js';
/**
 * Client-targeted Action invocation types are only available in a client
 * runtime artifact.
 * @realm client
 */
export type {
  PluginClientActionContext,
  PluginClientActionHandler,
} from './contracts.js';
export type {
  AdmittedTargetedOperationExecutionHandle,
  AdmittedTargetedOperationIdentity,
} from './admittedTargetedOperation.js';

/** Exact Protocol execution-origin evidence returned by contributed Action execution. */
export { PluginMachineExecutionOriginV1Schema };
/** Exact Protocol execution-origin fact used for contributed Action currentness. */
export type {
  ActionApprovalRequestCreatedResult,
  ActionExecuteResult,
  ActionInputFieldHint,
  ActionInputHints,
  ActionInputOption,
  ActionInputOptionValue,
  ActionInputPredicate,
  ActionSpec,
  EffectiveActionInputField,
  PluginActionInputById,
  PluginActionResultById,
  PluginActionContributionV2 as ActionContribution,
  PluginInvocableActionId,
  PluginMachineExecutionOriginV1,
  SessionTranscriptGetExternalShareableInputV1,
  SessionTranscriptGetExternalShareableResultV1,
};

/** Canonical host Action identifier accepted by {@link getActionSpec}. */
export type ActionId = ActionSpec['id'];

/** Canonical definition result projected by the host Workflow Action. */
export type { PluginActionWorkflowDefinitionV1 } from './dtos/pluginActionDtoSupport.generated.js';

/** Evaluates the declaration's read-only fact through the canonical invocation owner. */
export const pluginActionDeclarationIsReadOnlyForInput: (
  declaration: Pick<PluginActionDeclaration, 'readOnly'>,
  input: unknown,
) => boolean = /* @__PURE__ */ projectProtocolValue(canonicalPluginActionDeclarationIsReadOnlyForInput);

/** Looks up one canonical host ActionSpec without changing its runtime identity. */
export const getActionSpec: (
  id: ActionId,
) => ActionSpec = /* @__PURE__ */ projectProtocolValue(canonicalGetActionSpec);

const hostActionIdParser: Readonly<{ parse(value: unknown): PluginInvocableActionId }> =
  /* @__PURE__ */ projectProtocolValue(PluginInvocableActionIdSchema);

/** A dynamic request validated by the canonical plugin-surface Action schemas. */
export type PluginHostActionInvocation = Readonly<{
  actionId: PluginInvocableActionId;
  input: PluginActionInputById[PluginInvocableActionId];
}>;

// Dynamic lookup returns the facade's input union, not a union of every
// distinct parser signature. Exact per-Action types remain in the public map.
const hostActionInputParsers: Readonly<Record<PluginInvocableActionId, Readonly<{
  parse(value: unknown): PluginHostActionInvocation['input'];
}>>> = /* @__PURE__ */ projectProtocolValue(PLUGIN_ACTION_INPUT_SCHEMAS);

/** Validate dynamic data before ordinary `actions.execute`; this grants no admission or approval. */
export function parsePluginHostActionInvocation(action: unknown, input: unknown): PluginHostActionInvocation {
  const actionId = hostActionIdParser.parse(action);
  return { actionId, input: hostActionInputParsers[actionId].parse(input) };
}
export {
  actionInputOptionValueKey,
  isSameActionInputOptionValue,
  normalizeActionInputByFieldHints,
  readActionInputOptionValue,
  resolveEffectiveActionInputFields,
};

/**
 * Result of a contributed Action invocation whose exact target execution
 * origin was freshly stamped by the host after the Action completed.
 * @realm daemon
 */
export type ContributedActionExecutionWithOriginResult<
  TResult extends JsonValue | void = JsonValue | void,
> = Readonly<{
  result: TResult extends void ? null : TResult;
  executionOrigin: PluginMachineExecutionOriginV1;
}>;

/**
 * Equality-only currentness precondition for a contributed Action target.
 * The host validates this origin and never treats it as dispatch input or a
 * target selector.
 * @realm daemon
 */
export type ContributedActionExecutionWithOriginOptions = PluginCancellationOptions & Readonly<{
  expectedExecutionOrigin?: PluginMachineExecutionOriginV1;
  expectedExecutionRouting?: PluginMachineExecutionRoutingV1;
}>;

/** Exact Machine placement and equality-only currentness pins for a contributed read. @realm any */
export type ContributedActionReadObservationOptions = PluginCancellationOptions & Pick<ActionExecutionOptions, 'machineId' | 'machineAvailability'> & Readonly<{
  expectedExecutionOrigin?: PluginMachineExecutionOriginV1;
  expectedExecutionRouting?: PluginMachineExecutionRoutingV1;
}>;

/**
 * One outer target Action's exact credential correspondence for a selected
 * admitted operation. The host validates it before the target contributor can
 * observe input; it is neither Action input nor a credential capability.
 * @realm daemon
 */
export type AdmittedTargetedOperationExecutionOptions = PluginCancellationOptions & Pick<ActionExecutionOptions, 'machineAvailability'> & Readonly<{
  expectedSelectedConnectedAccountRef?: QualifiedConnectedAccountRef | null;
}>;

/**
 * The admitted-operation credential correspondence plus the existing target
 * execution-origin currentness condition.
 * @realm daemon
 */
export type AdmittedTargetedOperationExecutionWithOriginOptions =
  AdmittedTargetedOperationExecutionOptions & ContributedActionExecutionWithOriginOptions;

export { isPluginActionApprovalRequestCreated } from './approvalRequestCreated.js';

/**
 * Canonical host and contributed-action invocation for one bound plugin caller.
 * @realm daemon
 */
/** Invocation routing and availability preferences; these never grant permission or resolve a selector. */
export type ActionExecutionOptions = PluginCancellationOptions & Readonly<{
  sessionAddress?: ActionSessionAddressV1;
  /** From an Account Action, address a declared daemon Action on this exact Machine in the same Home. */
  machineId?: string;
  /** Host-local continuation of an exact Session status read; the ordinary rounds when somebody else owns the Session. */
  captureSessionAutomaticFixRounds?: (rounds: number | null) => void;
  /** Requested Machine placement; the Action owner admits any required Project context. */
  externalActionTarget?: Extract<
    import('@happier-dev/protocol/actions').ActionExecutorContext['externalActionTarget'],
    { kind: 'machine' }
  >;
  /** Base source chosen by the hosted Start. */
  sessionStartBaseProvenance?: import('@happier-dev/protocol/actions').ActionExecutorContext['sessionStartBaseProvenance'];
  /** The Task owner admitted this Start on the same host. */
  admittedTaskStart?: import('@happier-dev/protocol/actions').ActionExecutorContext['admittedTaskStart'];
  /** Private byte custody for the current host's Artifact effect. Never sent to a different executor. */
  artifactBinaryTransfer?: import('@happier-dev/protocol/actions').ActionExecutorContext['artifactBinaryTransfer'];
  /** Private Cloud Social post body transfer; never serialized as Action input. */
  cloudSocialPost?: import('@happier-dev/protocol/actions').ActionExecutorContext['cloudSocialPost'];
  /** Read available sources now rather than awaiting an optional Machine connection.
   * Inherited by nested Actions. Omission retains ordinary connection settlement.
   * This is a latency hint, never authority or an execution target. */
  machineAvailability?: 'current';
  /** For an optional safe read, return approval_required instead of creating a waiting approval. */
  refuseOnApprovalRequired?: true;
}>;

export type CloudSocialScheduleSlot = Readonly<{
  automationId: string;
  triggerId: string;
  triggerRevision: number;
  scheduledAt: number;
}>;
export type CloudSocialScheduleStop = Readonly<{ t: 'plain'; v: JsonValue } | { t: 'encrypted'; c: string }>;
export type CloudSocialScheduleBroker = Readonly<{
  review(input: CloudSocialScheduleSlot & Readonly<{
    targets: readonly Readonly<{
      account: import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence').QualifiedConnectedAccountRef;
      parts: readonly JsonValue[];
    }>[];
    replaces?: import('@happier-dev/protocol/broker/brokerPermissionV1').BrokerPermissionRefV1;
    predecessorStop?: CloudSocialScheduleStop;
  }>): Promise<Readonly<{
    brokerId: string;
    entryDigests: readonly string[];
    permission: import('@happier-dev/protocol/broker/brokerPermissionV1').BrokerPermissionRefV1;
    stop: CloudSocialScheduleStop;
  }>>;
  publish?(input: Readonly<{
    operationId: string;
    mediaBodies?: readonly Uint8Array[];
    targets: readonly Readonly<{
      account: import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence').QualifiedConnectedAccountRef;
      parts: readonly JsonValue[];
    }>[];
  }>): Promise<JsonValue>;
  continuePublication?(input: Readonly<{
    operationId: string;
    continuationOperationId: string;
    targets: readonly Readonly<{
      account: import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence').QualifiedConnectedAccountRef;
      parts: readonly JsonValue[];
    }>[];
  }>): Promise<JsonValue>;
  preparePress?(input: Readonly<{
    account: import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence').QualifiedConnectedAccountRef;
    brokerId: string;
    entryDigest: string;
    permission: import('@happier-dev/protocol/broker/brokerPermissionV1').BrokerPermissionRefV1;
    continuationOperationId?: string;
    parts: readonly JsonValue[];
  }>): Promise<import('@happier-dev/protocol/broker/brokerJobV1').SignedBrokerPressV1>;
  withdraw(input: Readonly<{
    brokerId: string;
    permission: import('@happier-dev/protocol/broker/brokerPermissionV1').BrokerPermissionRefV1;
    stop: CloudSocialScheduleStop;
  }>): Promise<void>;
}>;

export interface ActionsService {
  /** Optional host port over the present requester's Broker credentials. */
  cloudSocialSchedule?: CloudSocialScheduleBroker;

  /**
   * Current routing of this invocation's own plugin, stamped by the same host
   * owner as contributed-Action callers. Null means unavailable or retired.
   * Older hosts omit this read; placement-sensitive work must then stay inert.
   * This is evidence only, never a selector or permission to invoke a target.
   */
  getCurrentExecutionRouting?(options?: PluginCancellationOptions): Promise<PluginMachineExecutionRoutingV1 | null>;

  /**
   * Returns the Action's domain result. Host admission failures reject with
   * PluginError; they are not returned as domain-result error arms.
   * For session.spawn_new, target_unavailable is a refusal before creation.
   * An unclassified exception does not establish whether creation occurred;
   * retain the creation key when recovering an unknown outcome.
   * @throws PluginError when the host refuses or cannot settle the invocation.
   */
  execute<K extends PluginInvocableActionId>(
    actionId: K,
    input: PluginActionInputById[K],
    options?: ActionExecutionOptions,
  ): Promise<PluginActionResultById[K] | ActionApprovalRequestCreatedResult>;

  execute<TRef extends PluginContributionRef>(
    action: TRef,
    input: NoInfer<
      TRef extends ActionContract<infer TInput, JsonValue | void> ? TInput : JsonValue
    >,
    options?: ActionExecutionOptions,
  ): Promise<
    TRef extends ActionContract<JsonValue, infer TResult> ? TResult : JsonValue | void
  >;

  /**
   * Observes an admitted contributed read without running its handler, or watches
   * the exact source address of an Artifact or hosted Analytics query. Session
   * operands must already be host-resolved exact Session ids; unresolved selectors
   * are refused by the read boundary. Cancellation retires the observer.
   */
  observe<TRef extends PluginContributionRef | 'artifact.get' | 'deployments.environments.analytics.query'>(
    action: TRef,
    input: NoInfer<
      TRef extends 'artifact.get' ? Pick<PluginActionInputById['artifact.get'], 'artifactId'>
        : TRef extends 'deployments.environments.analytics.query'
          ? Pick<PluginActionInputById['deployments.environments.analytics.query']['input'], 'serverId' | 'environmentId'>
          : TRef extends ActionContract<infer TInput, JsonValue | void> ? TInput : JsonValue
    >,
    invalidate: () => void,
    options?: ContributedActionReadObservationOptions,
  ): Promise<Disposable>;

  /**
   * Executes one original host-created admitted target operation. A copied
   * descriptive handle has no execution authority and is refused before the
   * target contributor can run.
   */
  executeAdmittedTargetedOperation<TInput extends JsonValue, TResult extends JsonValue | void>(
    operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
    input: NoInfer<TInput>,
    options?: AdmittedTargetedOperationExecutionOptions,
  ): Promise<TResult>;

  /**
   * Installs the target's registered read observer without executing its Action.
   * The original handle, normalized input and readOnly declaration must still
   * be admitted. A target without an observer rejects with
   * plugin_action_read_observation_unavailable; other admission failures remain
   * failures rather than a snapshot-only observation.
   */
  observeAdmittedTargetedOperation<TInput extends JsonValue, TResult extends JsonValue | void>(
    operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
    input: NoInfer<TInput>,
    invalidate: () => void,
    options?: AdmittedTargetedOperationExecutionOptions,
  ): Promise<Disposable>;

  /**
   * Invokes one contributed Action and returns its ordinary result with the
   * exact current target execution origin. Host Actions deliberately have no
   * overload for this method.
   */
  executeWithExecutionOrigin<TRef extends PluginContributionRef>(
    action: TRef,
    input: NoInfer<
      TRef extends ActionContract<infer TInput, JsonValue | void> ? TInput : JsonValue
    >,
    options?: ContributedActionExecutionWithOriginOptions,
  ): Promise<ContributedActionExecutionWithOriginResult<
    TRef extends ActionContract<JsonValue, infer TResult> ? TResult : JsonValue | void
  >>;

  /**
   * Executes one original host-created admitted target operation and returns
   * its result with the exact current target execution origin.
   */
  executeAdmittedTargetedOperationWithExecutionOrigin<
    TInput extends JsonValue,
    TResult extends JsonValue | void,
  >(
    operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>,
    input: NoInfer<TInput>,
    options?: AdmittedTargetedOperationExecutionWithOriginOptions,
  ): Promise<Readonly<{
    result: TResult;
    executionOrigin: PluginMachineExecutionOriginV1;
    /** The admitted Machine publisher for a source-backed target, when declared. */
    executionMaterialization?: PluginMachineMaterializationRefV1;
  }>>;
}

export { readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/failureAuthorPayload';
export { readExecutionRunStartRunCreation } from '@happier-dev/protocol/execution/runs/responseSchemas';
