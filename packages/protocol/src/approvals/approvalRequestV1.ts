import { isDiscussionTaskReturnLocalId } from '../discussions/content.js';
import { ApprovedLaunchProfileV1Schema, readNestedSessionStartKindV1, readStartLaunchProfileIdV1 } from '../profiles/launchProfileRevisionV1.js';
import { AdmittedPresetSecretBindingsV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { isWorkspaceSyncRelationshipWriteActionId, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import { AdmittedSessionBirthSettingsV1Schema } from '../sessions/creation/sessionStartProvenanceV1.js';
import { readInitiatingActionCallerV1 } from '../actions/invocationAuthority.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { ApprovalAutomaticChecksV1Schema, isApprovalRequestExecutionApproved } from './approvalAutomaticChecks.js';
import { resolveApprovalExecutor } from './resolveApprovalExecutor.js';
import { parseRetainedApprovalActionInput } from './approvalActionInput.js';
import { ApprovalRequestStatusSchema, ApprovalRequestV2StatusSchema } from './approvalRequestStatus.js';
export { ApprovalRequestStatusSchema, ApprovalRequestV2StatusSchema, isApprovalRequestV2InFlightStatus, isApprovalRequestV2TerminalStatus, type ApprovalRequestStatus } from './approvalRequestStatus.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";

import { ActionApprovalSchema, resolveActionApprovalFlow } from '../actions/actionApprovalMetadata.js';
import { ActionIdSchema, isCrewRowRunActionV1, SECRET_REQUEST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { ApprovalProfileIdV1Schema, WorkflowApprovalProfileSourceV1Schema } from '../actions/approvalProfileIdV1.js';
import { readSessionStartOperandV1 } from '../profiles/launchProfileRevisionV1.js';
import { ActionResolvedSessionTargetsV1Schema, normalizeSessionTargetV1 } from '../actions/sessionTargetV1.js';
import { InputPathSchema } from '../inputs/inputPredicates.js';
import { readNonEmptyString, readRecord } from '../inputs/inputRecords.js';
import { bindActionSessionTargetOperands, readActionSessionTargetOperands } from '../actions/sessionTargetOperandsV1.js';
import { PluginContributionLocalIdSchema } from '../plugins/contributionIdentity.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { isPluginPermissionGrantRequestActionV1 } from '../plugins/permissions/actions.js';
import { PluginMachineMaterializationRefV1Schema } from '../plugins/availability/materializationRefV1.js';
import {
  SessionCreationDirectoryApprovalV1Schema,
} from '../sessions/creation/sessionCreationTargetPreparationV1.js';
import { HandoffTargetReplacementApprovalV1Schema } from '../sessions/control/handoff/handoffTargetReplacementApprovalV1.js';
import { ActionRequiredAuthoritySchema, ActionSurfaceSchema } from '../actions/metadata.js';
import { ActionApprovalScopeV1Schema, AdmittedActionEnvironmentApprovalScopeV1Schema } from '../actions/actionSettings.js';
import { computeActionInputApprovalDigestV1 } from '../actions/decisionAuthority.js';
import type { ActionId } from '../actions/actionIds.js';
import type { ActionExecutorContext } from '../actions/executor/types.js';
import { ActionCallerSurfaceV1Schema } from '../actions/actionSettings.js';
import { ActionRequestAttributionV1Schema, isSharedRequesterActionV1, type ActionRequestAttributionV1 } from '../actions/actionRequestAttributionV1.js';
import { ActionFailureCauseV1Schema, ActionOperationCredentialUseV1Schema, type ActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import { SessionMessageRefV1Schema } from '../sessions/messages/sessionMessageRefV1.js';
import { WorkflowInvocationRecordIdSchema } from '../workflows/workflowIdsV1.js';
import { DiscussionReplyReturnV1Schema } from '../workflows/workflowDiscussionPublicationV1.js';
import { DiscussionIdSchema } from '../discussions/references.js';
import { ReviewCommentActorRefV1Schema } from '../reviews/comments/v1.js';
import { SessionMessageAccountActorV1Schema } from '../sessions/messages/sessionMessageAccountActorV1.js';
import { requiresLiveApprovalInput } from '../actions/specs/definition.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actions/actionSpecs.js';
import {
  ExternalActionTargetV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema,
  ExternalActionRequestEnvelopeV2Schema,
  type ExternalActionRequestEnvelope,
  isExternalActionResolvedTargetAllowedV1,
  isExternalActionMachineWorkflowActionIdV1,
  isExternalActionDeploymentWorkflowActionIdV1,
} from '../actions/externalActionApi.js';
import { isExternalActionAuthorizationBoundToEnvelope } from '../actions/externalActionExecutionAuthorization.js';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_CREATE_ACTION_ID_V1 } from '../actions/actionIds.js';
export { isRequesterAppSessionAccessV1, isRequesterAppSessionStartV1, isRequesterAppWorkflowStartV1, resolveApprovalExecutor, type ApprovalExecutor } from './resolveApprovalExecutor.js';
export { liveCliApprovalOriginScope, readLiveCliApprovalOriginScope, LIVE_CLI_APPROVAL_DECIDE_METHOD, isLiveCliApprovalOriginMethod } from './liveCliOrigin.js';
import { AutomationRunCauseSchema } from '../automations/automationRunCause.js';
import { AgentPermissionIntentV1Schema } from '../runtime/permissionIntentV1.js';
import { SessionAgentSpawnPolicyV1StrictSchema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { SessionWorkDepthV1Schema } from '../sessions/creation/sessionCreateOriginV1.js';
import {
  SessionInputCausalPermissionAuthorityV1Schema,
  SessionInputSourceSessionV1Schema,
} from '../sessions/messages/sessionInputAdmission.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import { WorkflowAcceptedAuthorizationBaseV1Schema, WorkflowAcceptedAuthorizationV1Schema, WorkflowAcceptedOriginV1Schema, WorkflowRunStartedByV1Schema } from '../workflows/workflowDefinitionV1.js';
import { AgentStartSessionCallerV1Schema } from '../account/settings/admitAgentStartV1.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { validateConfidentialApprovalRequest } from './confidential.js';
import { MachineStorageTrashMoveInputV1Schema, PileApplyResultStoredV1Schema, PileApplyResultV1Schema } from '../storage/storageV1.js';
import { prepareDocDiscussionMutationV1 } from '../artifacts/artifactCollaborationActionsV1.js';
import { RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1 } from '../providers/providerActionsV1.js';
import { ApprovalReceiptDigestV1Schema, ApprovalReceiptFactsV1Schema } from './approvalReceiptFactsV1.js';
import { isApprovalRequestV2TerminalStatus } from './approvalRequestStatus.js';
import { ResolvedRoleV1Schema } from '../prompts/roles/rolesV1.js';
import { SessionRolesV1Schema, StartedCrewRowV1Schema } from '../prompts/roles/sessionRolesSnapshot.js';
export { ApprovalStaleReasonSchema, ApprovalStaleFailureDetailsSchema, type ApprovalStaleReason } from './approvalStaleReason.js';

const ApprovalRequestedSurfaceSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));

/**
 * Released ApprovalRequestV1 artifacts may name this retired interactive
 * picker. It remains history-only: current Action catalog and V2 replay use
 * ActionIdSchema directly.
 */
const ApprovalRequestV1HistoricalActionIdSchema = lazyZodSchema(() => z.union([
  ActionIdSchema,
  z.literal('session.spawn_picker'),
  z.literal(RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1),
]));

export const APPROVAL_RESULT_LOCAL_ID_PREFIX = 'approval-result:';

/** Whether a Session input is a decided approval's answer, by its reserved key. */
export function isApprovalResultLocalIdV1(localId: string | null | undefined): boolean {
  return localId?.startsWith(APPROVAL_RESULT_LOCAL_ID_PREFIX) === true;
}

/**
 * Whether a Session input is the Home's own approval-result publication, the only sender `session.message.send`
 * admits under the reserved key. A caller is `host` here only when the host stamped it.
 */
export function isHostApprovalResultInputV1(input: Readonly<{
  authority?: string;
  actionCaller?: Readonly<{ kind: string }>;
  localId?: string | null;
}>): boolean {
  return input.authority === 'account_automation' && input.actionCaller?.kind === 'host'
    && isApprovalResultLocalIdV1(input.localId);
}

export const ApprovalRequestOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('transcript_tool_call'),
  sessionId: z.string().check(z.minLength(1)),
  messageId: z.optional(z.string().check(z.minLength(1))),
  parentMessageId: z.optional(z.string().check(z.minLength(1))),
  toolCallId: z.optional(z.string().check(z.minLength(1))),
  mcpRequestId: z.optional(z.string().check(z.minLength(1))),
  toolName: z.optional(z.string().check(z.minLength(1))),
  toolInput: z.optional(z.unknown()),
  toolInputDigest: z.optional(ApprovalReceiptDigestV1Schema),
}).check(z.superRefine((value, ctx) => {
  if (value.messageId || value.parentMessageId || value.toolCallId || value.toolName) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    path: ['origin'],
    message: 'transcript tool-call approval origins require a messageId, parentMessageId, toolCallId, or toolName',
  });
})));
export type ApprovalRequestOriginV1 = z.infer<typeof ApprovalRequestOriginV1Schema>;

export const ApprovalRequestCreatedBySchema = lazyZodSchema(() => z.strictObject({
  surface: z.enum(['voice', 'agent', 'session_agent', 'mcp', 'cli', 'system']),
  agentId: z.optional(z.string().check(z.minLength(1))),
  pluginId: zMini.optional(asProtocolZod(PluginIdSchema)),
  contributionLocalId: zMini.optional(asProtocolZod(PluginContributionLocalIdSchema)),
  sessionId: z.optional(z.string().check(z.minLength(1))),
}));
export type ApprovalRequestCreatedBy = z.infer<typeof ApprovalRequestCreatedBySchema>;

export const ApprovalDecisionV1Schema = lazyZodSchema(() => z.looseObject({
  kind: z.enum(['approve', 'reject']),
  decidedAtMs: z.number().check(z.int(), z.minimum(0)),
}));
export type ApprovalDecisionV1 = z.infer<typeof ApprovalDecisionV1Schema>;

// Current decision authority is host-stamped. Released V1 history retains its
// original passthrough schema and never authorizes current operand edits.
export const ApprovalDecisionV2Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ApprovalDecisionV1Schema, {
  authority: z.optional(z.literal('present_user')),
  decidingAccountId: z.optional(SessionMessageAccountActorV1Schema.shape.accountId),
  /** Host-stamped delegated decision modality; absence preserves historical unknown. `settings`: nobody looked at the Ask. */
  decidedVia: z.optional(z.enum(['voice', 'settings', 'agent'])),
  narrowedInput: zMini.optional(StrictJsonValueSchema),
})));

/** Host-captured exact requester subject, covered by the incumbent installation signature. */
export const ApprovalRequesterConfirmationV1Schema = lazyZodSchema(() => z.strictObject({
  requestRef: z.string().check(z.minLength(1)),
  requesterAccountId: SessionMessageAccountActorV1Schema.shape.accountId,
  /** Admitting Bot Session, not the original cause persona preserved in attribution. */
  personaSessionRef: SessionMessageRefV1Schema.shape.session,
  executionAccountId: SessionMessageAccountActorV1Schema.shape.accountId,
  inputDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
}));
export type ApprovalRequesterConfirmationV1 = z.infer<typeof ApprovalRequesterConfirmationV1Schema>;

/** A decision on an ordinary approval does not carry requester-specific replay custody. */
export function readApprovalRequesterDecisionV1(
  request: Readonly<{ v: number; requesterConfirmation?: ApprovalRequesterConfirmationV1 }>,
  decision: 'approve' | 'reject' | 'cancel' | undefined,
): Readonly<{ subject: ApprovalRequesterConfirmationV1; decision: 'approve' | 'reject' | 'cancel' }> | null {
  return decision && request.requesterConfirmation ? { subject: request.requesterConfirmation, decision } : null;
}

export const ApprovalExecutionV1Schema = lazyZodSchema(() => z.looseObject({
  executedAtMs: z.number().check(z.int(), z.minimum(0)),
  ok: z.boolean(),
  result: z.optional(z.unknown()),
  errorCode: z.optional(z.string().check(z.minLength(1))),
  error: z.optional(z.string().check(z.minLength(1))),
}));
export type ApprovalExecutionV1 = z.infer<typeof ApprovalExecutionV1Schema>;

/**
 * Current execution history. Failure details are admitted only by the
 * request-bound validator below; this field is not an arbitrary error bag.
 */
export const ApprovalExecutionV2Schema = lazyZodSchema(() => z.strictObject({
  executedAtMs: z.number().check(z.int(), z.minimum(0)),
  /** Producer's failure correlation; distinct from the approval execution origin. */
  requestId: z.optional(z.string().check(z.minLength(1))),
  /** False only when the approval settled before its Action effect was invoked. */
  effectAttempted: z.optional(z.boolean()),
  ok: z.boolean(),
  result: z.optional(z.unknown()),
  errorCode: z.optional(z.string().check(z.minLength(1))),
  error: z.optional(z.string().check(z.minLength(1))),
  details: z.optional(z.unknown()),
  /** Private binding to the failure details admitted before replay input is erased. */
  receiptDetailsDigest: z.optional(ApprovalReceiptDigestV1Schema),
  failureCause: z.optional(ActionFailureCauseV1Schema),
  /** Host-stamped actual credential admissions, not plugin result data or replay authority. */
  operationCredentialUses: z.optional(z.array(ActionOperationCredentialUseV1Schema)),
}).check(z.superRefine((value, ctx) => {
  if (value.effectAttempted === false && value.operationCredentialUses?.length) {
    ctx.addIssue({ code: 'custom', path: ['operationCredentialUses'], message: 'Unattempted effects cannot claim credential use' });
  }
})));
export type ApprovalExecutionV2 = z.infer<typeof ApprovalExecutionV2Schema>;

/**
 * Read-only receipt from the public approval projection, never replay authority.
 * Additive display metadata is dropped; private execution origins are not parsed.
 */
export const ApprovalRequestPublicSettlementSchema = lazyZodSchema(() => z.object({
  v: z.union([z.literal(1), z.literal(2)]),
  actionId: ApprovalRequestV1HistoricalActionIdSchema,
  status: z.enum(['executed', 'failed', 'outcome_unknown']),
  execution: ApprovalExecutionV2Schema,
}).check(z.refine(value => value.execution.ok === (value.status === 'executed'),
  'Public approval status must match its execution outcome')));

const ApprovalExecutionOriginSurfaceV1Schema = lazyZodSchema(() => z.enum([
  'ui',
  'voice',
  'agent',
  'mcp',
  'cli',
  'rpc',
  'api',
  'plugin',
]));

const approvalOriginDirectCallers = () => [
  z.strictObject({ kind: z.literal('host') }),
  AgentStartSessionCallerV1Schema,
  z.strictObject({
    kind: z.literal('plugin'),
    pluginId: asProtocolZod(PluginIdSchema),
    contributionLocalId: asProtocolZod(PluginContributionLocalIdSchema),
    sourceCustody: PluginSourceCustodyV1Schema,
    /** Bounded descriptive admission fact for durable replay, never recursive authority. */
    startedBy: zMini.optional(WorkflowRunStartedByV1Schema),
  }),
  z.strictObject({
    kind: z.literal('automationRun'),
    runId: z.string().check(z.trim(), z.minLength(1)),
    automationId: z.string().check(z.trim(), z.minLength(1)),
    cause: AutomationRunCauseSchema,
  }),
] as const;
/**
 * Host-stamped provenance for an admitted Workflow Run, carrying the exact
 * accepted authorization the live Workflow admission already owns. Replay
 * currentness resolves the admitted Run and invocation; the Run identity is immutable.
 */
const ApprovalExecutionOriginWorkflowRunCallerV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workflowRun'),
  runId: z.string().check(z.trim(), z.minLength(1)),
  authorization: WorkflowAcceptedAuthorizationV1Schema,
  authenticatedStarterV1: WorkflowAcceptedOriginV1Schema.shape.authenticatedStarterV1,
  discussionModelReservation: z.optional(z.strictObject({
    discussionId: DiscussionIdSchema, participantSlotId: DiscussionIdSchema,
    policySurface: z.optional(z.keyof(ActionSurfaceSchema)),
  })),
}));
export const ApprovalExecutionOriginCallerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ...approvalOriginDirectCallers(), ApprovalExecutionOriginWorkflowRunCallerV1Schema,
]));
/** The caller a public approval read shows: a Run without the signed authority its host keeps. */
export const ApprovalPublicExecutionOriginCallerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ...approvalOriginDirectCallers(),
  z.strictObject({ ...ApprovalExecutionOriginWorkflowRunCallerV1Schema.shape, authorization: WorkflowAcceptedAuthorizationBaseV1Schema }),
]));
export type ApprovalExecutionOriginCallerV1 = z.infer<typeof ApprovalExecutionOriginCallerV1Schema>;

/** Classify the signed root. Key possession still requires opening the transport. */
export function classifyOwnEncryptedApprovalKeyEvidenceV1(
  authorization: Pick<z.infer<typeof ExternalActionExecutionAuthorizationV1Schema>, 'binding' | 'invocationTransportKey'>,
  askedActionId: string,
  callerKind?: ApprovalExecutionOriginCallerV1['kind'],
  envelope?: ExternalActionRequestEnvelope,
): 'session_proposal' | 'nested_action' | undefined {
  const { binding } = authorization;
  if (binding.actionId === askedActionId || !('authentication' in binding)
    || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')
    || binding.accountEncryptionMode !== 'e2ee' || binding.accountId !== binding.custodianAccountId
    || authorization.invocationTransportKey || binding.restrictedSessionSpawnCodec || binding.workflowActionOrigin
    || binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 || callerKind === 'workflowRun'
    || envelope && (envelope.v !== 2 || envelope.invocationKeys || envelope.managedCreationCodec)) return undefined;
  if (binding.actionId !== APPROVAL_REQUEST_CREATE_ACTION_ID_V1) return binding.restrictedTarget ? undefined : 'nested_action';
  if (binding.sessionActionOrigin && (callerKind === undefined || callerKind === 'session')) return 'session_proposal';
}

/**
 * A host child of the admitted root (Guard Undo's way back, a Second opinion
 * step) opens its own Ask under its own derived ID. The installation signature
 * over the child Action, operands and target binds it; it never carries the
 * root envelope. Only a host-invoked Account root qualifies; PAT, Session and
 * Workflow roots keep their own caller-bound identities.
 */
export function isExternalActionRootHostChildOriginV1(
  origin: Readonly<{ caller: Readonly<{ kind: string }>; actionId: string; originalActionEnvelope?: unknown }>,
  binding: z.infer<typeof ExternalActionExecutionAuthorizationV1Schema>['binding'],
): boolean {
  return origin.caller.kind === 'host' && 'authentication' in binding
    && !binding.sessionActionOrigin && !binding.workflowActionOrigin
    && binding.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1
    && origin.actionId !== binding.actionId && origin.originalActionEnvelope === undefined;
}

/**
 * Immutable authority and routing facts captured when a durable approval is
 * admitted. External invocation authorization is Machine-bound authorization
 * material; it contains no PAT bearer and cannot authenticate without that
 * Machine's signature. Descriptive `createdBy`/`origin` is display metadata.
 */
export const ApprovalExecutionOriginV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  authority: ActionRequiredAuthoritySchema,
  surface: ApprovalExecutionOriginSurfaceV1Schema,
  /** Host-observed originating policy audience, not an execution grant. */
  callerSurface: z.optional(ActionCallerSurfaceV1Schema),
  /** Original admitted preference reference; replay must not inherit the deciding caller's selection. */
  approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  /** Whether the admitted profile may only tighten Account policy. */
  approvalProfileTeamOrGroupDerived: z.optional(z.boolean()),
  /** The admitted Workflow profile was the reason this Action asked. The Run retains its typed cause. */
  approvalProfileSource: z.optional(WorkflowApprovalProfileSourceV1Schema),
  /** The admitted Workflow trigger's Ask, retained across a plugin caller's approval. */
  workflowTriggerAsk: z.optional(z.literal(true)),
  /** No longer written or read. Requests stored while outside events were restricted by default still hold it. */
  newSessionApprovalProfileId: z.optional(ApprovalProfileIdV1Schema),
  /** Host-admitted native Workflow leaf depth, retained through its approval: of the started work, or of the turn a message starts. */
  agentStartWorkDepth: z.optional(SessionWorkDepthV1Schema),
  caller: ApprovalExecutionOriginCallerV1Schema,
  /** Exact publisher custody stamped by the plugin host on the admitted grant Action. */
  pluginPermissionGrantCallerMaterializationV1: zMini.optional(PluginMachineMaterializationRefV1Schema),
  /**
   * Opened inside the executor's private host-child dispatch of an admitted
   * parent (Guard Undo's way back). Replay admits the child exactly as that
   * dispatch did: settings and policy, not the public surface exposure.
   */
  hostChild: z.optional(z.literal(true)),
  /** Host-admitted author identity; request proofs, intent and Workflow scope are not replayable. */
  reviewCommentActor: z.optional(ReviewCommentActorRefV1Schema),
  /** Local profile identifier used to route the replay to its configured Home. */
  serverId: z.string().check(z.trim(), z.minLength(1)),
  /** Cryptographic Home identity, required for a Home-signed external invocation. */
  serverIdentityId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  accountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  principalId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  credentialId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Verified API-token family root, retained beside the leaf credential for self-approval admission. */
  parentTokenId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
  externalActionExecutionAuthorization: zMini.optional(ExternalActionExecutionAuthorizationV1Schema),
  /** Exact signed invocation input retained only while finite daemon replay still needs it. */
  originalActionEnvelope: zMini.optional(ExternalActionRequestEnvelopeSchema),
  /** Private encrypted evidence of the original Account request. */
  proposalKeyEvidence: zMini.optional(ExternalActionRequestEnvelopeV2Schema),
  externalActionInputSignature: z.optional(MachineInstallationStatementSignatureSchema),
  workflowSessionStartDirectory: z.optional(z.string().check(z.minLength(1))),
  sessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Original host corpus binding; current resource admission remains mandatory. */
  sessionListAccess: z.optional(z.enum(['current_session', 'led_subtree', 'unavailable', 'mounted_ui'])),
  /** Immutable qualified targets selected before confirmation; never re-expand a selector on replay. */
  sessionTargetsV1: z.optional(ActionResolvedSessionTargetsV1Schema),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Session host captured at admission for deferred result publication. */
  requesterSessionMachineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  runId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  runOccurrenceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** The Workflow step's own progress record, so an approved message replays as that step. */
  workflowInvocationRecordId: zMini.optional(WorkflowInvocationRecordIdSchema),
  /** Original admitted permission inputs; current runtime policy is rechecked before replay. */
  callerPermissionMode: zMini.optional(zMini.nullable(asProtocolZod(AgentPermissionIntentV1Schema))),
  sessionAgentSpawnPolicyV1: zMini.optional(SessionAgentSpawnPolicyV1StrictSchema),
  causalPermissionAuthority: zMini.optional(zMini.nullable(SessionInputCausalPermissionAuthorityV1Schema)),
  sessionInputSource: zMini.optional(zMini.nullable(SessionInputSourceSessionV1Schema)),
  discussionReplyReturn: z.optional(DiscussionReplyReturnV1Schema),
  /** Exact admitted cause; never itself a deciding-person credential. */
  actionRequestAttributionV1: z.optional(ActionRequestAttributionV1Schema),
  target: zMini.optional(ExternalActionTargetV1Schema),
  actionId: ActionIdSchema,
  requestId: z.string().check(z.trim(), z.minLength(1)),
}).check(z.superRefine((value, ctx) => {
  if (value.workflowInvocationRecordId !== undefined && value.caller.kind !== 'workflowRun') {
    ctx.addIssue({ code: 'custom', path: ['workflowInvocationRecordId'], message: 'Workflow invocation placement requires a Workflow caller' });
  }
  const sessionStartLeaf = value.externalActionExecutionAuthorization?.binding.workflowActionOrigin?.sessionStartLeaf;
  if ((sessionStartLeaf !== undefined) !== (value.workflowSessionStartDirectory !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['workflowSessionStartDirectory'], message: 'A fresh Workflow leaf retains its committed directory' });
  }
  const grantCaller = value.pluginPermissionGrantCallerMaterializationV1;
  if (grantCaller && (!isPluginPermissionGrantRequestActionV1(value.actionId) || value.caller.kind !== 'plugin'
    || grantCaller.pluginId !== value.caller.pluginId || grantCaller.machineId !== value.machineId
    || !value.accountId || !value.serverIdentityId
    || value.target?.kind === 'machine' && value.target.machineId !== grantCaller.machineId)) {
    ctx.addIssue({ code: 'custom', path: ['pluginPermissionGrantCallerMaterializationV1'],
      message: 'Grant publisher custody must match its admitted plugin, Machine, Account and Home' });
  }
  if (value.requesterSessionMachineId !== undefined && value.caller.kind !== 'session') {
    ctx.addIssue({ code: 'custom', path: ['requesterSessionMachineId'], message: 'Result placement requires a Session caller' });
  }
  if (value.hostChild && value.caller.kind !== 'host') {
    ctx.addIssue({ code: 'custom', path: ['hostChild'], message: 'Only a host caller opens a host child' });
  }
  const reviewActor = value.reviewCommentActor;
  if (reviewActor && (reviewActor.kind !== 'agent' || value.caller.kind !== 'session'
    || reviewActor.sessionId !== value.caller.sessionId)) {
    ctx.addIssue({ code: 'custom', path: ['reviewCommentActor'], message: 'Review actor must match its admitted Session caller' });
  }
  const starter = !value.actionRequestAttributionV1 && value.caller.kind === 'workflowRun'
    ? value.caller.authenticatedStarterV1 : undefined;
  if (starter && (starter.requester.accountId !== value.accountId
    || starter.requester.serverId !== (value.serverIdentityId ?? value.serverId))) {
    ctx.addIssue({ code: 'custom', path: ['caller', 'authenticatedStarterV1'], message: 'Workflow starter must match its admitted Account and Home' });
  }
  if (value.caller.kind === 'workflowRun' && value.caller.discussionModelReservation
    && value.actionId !== 'discussion.invite') {
    ctx.addIssue({ code: 'custom', path: ['caller', 'discussionModelReservation'], message: 'Reservation scope requires an invitation' });
  }
  const returned = value.discussionReplyReturn;
  const workflowCaller = value.caller.kind === 'workflowRun' && returned
    && value.caller.runId === ('kind' in returned ? returned.producer.runId : returned.workflow?.runId);
  const discussionReturnSessionId = value.caller.kind === 'session' ? value.caller.sessionId
    : (value.caller.kind === 'host' || workflowCaller) && value.machineId ? value.sessionId : undefined;
  if (returned && 'kind' in returned) {
    if (value.actionId !== 'discussion.reply' || !workflowCaller || !value.machineId || !value.accountId
      || value.sessionId !== undefined || value.sessionInputSource != null || returned.serverId !== value.serverIdentityId) {
      ctx.addIssue({ code: 'custom', path: ['discussionReplyReturn'], message: 'Workflow return must retain its exact Machine, Account and Home' });
    }
  } else if (returned && (value.actionId !== 'discussion.reply' || !discussionReturnSessionId
    || value.sessionId !== undefined && value.sessionId !== discussionReturnSessionId || returned.serverId !== value.serverIdentityId
    || value.sessionInputSource && (value.sessionInputSource.sourceSessionId !== discussionReturnSessionId
      || value.sessionInputSource.sourceInputId !== returned.requestLocalId
      || value.sessionInputSource.sourceTurnId !== returned.acceptedTurnId))) {
    ctx.addIssue({ code: 'custom', path: ['discussionReplyReturn'], message: 'Discussion return must retain its exact original Session and Home' });
  }
  if (value.sessionTargetsV1) {
    const declaration = getActionSpec(value.actionId).sessionTarget;
    const targets = value.sessionTargetsV1;
    // The wrapper's declaration is supplied by the current contributed Action,
    // not a second static entry in the host catalog. Its request schema binds
    // this canonical input-prefixed snapshot to the parsed invocation below.
    const contributedOperand = value.actionId === 'action.invoke' && targets.field.startsWith('input.')
      && InputPathSchema.safeParse(targets.field.slice('input.'.length)).success;
    if (targets.actionId !== value.actionId || (!contributedOperand && (!declaration
      || targets.field !== declaration.field
      // Collection operands each select one Session; their union can contain many.
      || declaration.cardinality === 'one' && (targets.selector
        || !declaration.field.includes('*') && targets.targets.length !== 1)))) {
      ctx.addIssue({ code: 'custom', path: ['sessionTargetsV1'], message: 'Resolved targets must match the declared Action operand and cardinality' });
    }
  }
  if (value.sessionListAccess === 'mounted_ui' && (value.surface !== 'plugin' || value.caller.kind !== 'plugin')) {
    ctx.addIssue({ code: 'custom', path: ['sessionListAccess'],
      message: 'Mounted UI Session-list scope requires an exact plugin contribution origin' });
  }
  if ((value.sessionListAccess === 'current_session' || value.sessionListAccess === 'led_subtree') && !value.sessionId) {
    ctx.addIssue({ code: "custom", path: ['sessionListAccess'],
      message: 'Current-Session list scope requires an exact Session binding' });
  }
  if (
    value.actionId === 'session.list'
    && (value.surface === 'agent' || value.surface === 'mcp' || value.surface === 'plugin')
    && value.sessionListAccess !== 'current_session'
    && value.sessionListAccess !== 'led_subtree'
    && value.sessionListAccess !== 'mounted_ui'
    // Without a narrower host scope, an Agent's own Session lists what its requester may see, as an unasked call does.
    && !(value.surface === 'agent' && value.caller.kind === 'session' && value.sessionListAccess === undefined)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['sessionListAccess'],
      message: 'Autonomous Session-list approval origins require their exact admitted Session corpus',
    });
  }
  const authorization = value.externalActionExecutionAuthorization;
  if (value.originalActionEnvelope && (!authorization
    || !isExternalActionAuthorizationBoundToEnvelope(authorization.binding, { actionId: value.actionId,
      machineId: value.machineId ?? '', envelope: value.originalActionEnvelope }))) {
    ctx.addIssue({ code: 'custom', path: ['originalActionEnvelope'], message: 'Original envelope must match the exact signed invocation' });
  }
  if (authorization) {
    const binding = authorization.binding;
    if (authorization.invocationTransportKey && (value.originalActionEnvelope?.v !== 2
      || authorization.invocationTransportKey.installationId !== binding.installationId
      || authorization.requesterAccountContext || !('authentication' in binding)
      || binding.accountEncryptionMode !== 'e2ee' || binding.accountId === binding.custodianAccountId)) {
      ctx.addIssue({ code: 'custom', path: ['externalActionExecutionAuthorization', 'invocationTransportKey'],
        message: 'Invocation transport custody requires the exact encrypted root without requester credentials' });
    }
    // A Workflow leaf has its own correlation ID while retaining the exact
    // Home-admitted Run root. The active Run/invocation reader owns admission.
    const retainedWorkflowRoot = value.caller.kind === 'workflowRun'
      && binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
      && sameStrictJsonValue(value.caller.authorization.externalActionExecutionAuthorization, authorization);
    const hostChildOfRoot = isExternalActionRootHostChildOriginV1(value, binding);
    const admittedTarget = value.target !== undefined
      && isExternalActionResolvedTargetAllowedV1({
        authorizedTarget: binding.target,
        resolvedTarget: value.target,
        selectedMachineId: binding.machineId,
      });
    const principalMatches = 'authentication' in binding
      ? value.principalId === undefined && value.credentialId === undefined
        && (retainedWorkflowRoot
          ? value.authority === 'account_automation' && value.surface === 'agent'
          : binding.sessionActionOrigin
          ? value.authority === 'account_automation'
            && (value.surface === 'agent' && sameStrictJsonValue(value.caller, binding.sessionActionOrigin.caller)
              // A nested plugin remains the immediate caller; the original
              // Session admission is retained by the signed source binding.
              || value.surface === 'plugin' && value.caller.kind === 'plugin')
            && value.callerPermissionMode === binding.sessionActionOrigin.callerPermissionMode
            && sameStrictJsonValue(value.causalPermissionAuthority ?? null, binding.sessionActionOrigin.causalPermissionAuthority ?? null)
            && sameStrictJsonValue(value.actionRequestAttributionV1 ?? null, binding.sessionActionOrigin.actionRequestAttributionV1 ?? null)
            && value.sessionInputSource?.sourceSessionId === binding.sessionActionOrigin.caller.sessionId
            && value.sessionInputSource.sourceTurnId === binding.sessionActionOrigin.sourceTurnId
            && value.sessionInputSource.via === 'action'
          : binding.workflowActionOrigin
            ? value.authority === 'account_automation' && value.surface === 'agent'
              && (value.caller.kind === 'host' || value.caller.kind === 'workflowRun'
                && value.caller.runId === binding.workflowActionOrigin.runId)
              && (binding.target.kind === 'machine' && (sessionStartLeaf
                ? binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && value.caller.kind === 'workflowRun'
                : isExternalActionMachineWorkflowActionIdV1(binding.actionId))
              && value.sessionId === undefined && value.sessionInputSource == null
                || !sessionStartLeaf && binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && binding.designBuildArtifactId !== undefined
                && binding.target.kind === 'session' && value.caller.kind === 'workflowRun'
                && value.caller.runId === binding.workflowActionOrigin.runId
                && value.sessionId === binding.target.sessionId
                && binding.workflowActionOrigin.sessionAuthority?.runOriginSessionId === binding.target.sessionId
                && sameStrictJsonValue(value.caller.authorization, binding.workflowActionOrigin.sessionAuthority.authorization)
                && (value.sessionInputSource == null || value.sessionInputSource.sourceSessionId === binding.target.sessionId))
            : ((value.surface === 'ui' || value.surface === 'cli'
                || value.surface === 'voice' && value.authority === 'present_user' && binding.authentication.kind === 'account')
                && value.caller.kind === 'host'
              || value.surface === 'plugin' && value.caller.kind === 'plugin')
            && (value.authority === 'present_user'
              // A Home-admitted paired terminal can propose an approval while
              // retaining automation authority; only the decision grants consent.
              || value.authority === 'account_automation'))
      : value.surface === 'api' && value.authority === 'account_automation'
        && value.principalId === binding.principalId && value.credentialId === binding.credentialId;
    const unboundField = !principalMatches ? 'externalActionExecutionAuthorization'
      : value.serverIdentityId !== binding.serverIdentityId ? 'serverIdentityId'
      : value.accountId !== binding.accountId ? 'accountId'
      : !retainedWorkflowRoot && !hostChildOfRoot && value.requestId !== binding.requestId ? 'requestId'
      : value.machineId !== binding.machineId ? 'machineId'
      : !admittedTarget ? 'target' : null;
    if (unboundField) {
      ctx.addIssue({ code: "custom", path: [unboundField],
        message: 'Execution authorization must match the exact originating invocation' });
    }
  }
  const credentialFieldCount = [value.principalId, value.credentialId]
    .filter((field) => field !== undefined).length;
  if (credentialFieldCount === 1 || (credentialFieldCount === 2 && !value.accountId)) {
    ctx.addIssue({
      code: "custom",
      path: ['credentialId'],
      message: 'external approval origins require accountId, principalId, and credentialId together',
    });
  }
  if (value.surface === 'api' && (!value.accountId || credentialFieldCount !== 2)) {
    ctx.addIssue({
      code: "custom",
      path: ['credentialId'],
      message: 'API approval origins require verified credential provenance',
    });
  }
  if (value.target?.kind === 'session' && value.sessionId !== value.target.sessionId) {
    ctx.addIssue({
      code: "custom",
      path: ['sessionId'],
      message: 'Session-target approval origins require the same exact Session id',
    });
  }
  if (value.target?.kind === 'machine' && value.machineId !== value.target.machineId) {
    ctx.addIssue({
      code: "custom",
      path: ['machineId'],
      message: 'Machine-target approval origins require the same exact machine id',
    });
  }
  if (value.caller.kind === 'automationRun' && value.runId !== value.caller.runId) {
    ctx.addIssue({
      code: "custom",
      path: ['runId'],
      message: 'Automation-run approval origins require the same exact Run id',
    });
  }
})));
export type ApprovalExecutionOriginV1 = z.infer<typeof ApprovalExecutionOriginV1Schema>;

/** Retire exact replay inputs when the approval becomes a receipt. */
export function settleApprovalExecutionOriginReplayInputsV1(origin: ApprovalExecutionOriginV1): ApprovalExecutionOriginV1 {
  const { originalActionEnvelope: _envelope, proposalKeyEvidence: _keyEvidence, externalActionExecutionAuthorization, ...receipt } = origin;
  if (!externalActionExecutionAuthorization) return receipt;
  const { invocationTransportKey: _key, ...authorization } = externalActionExecutionAuthorization;
  return { ...receipt, externalActionExecutionAuthorization: authorization };
}

export function buildApprovalRequesterConfirmationV1(params: Readonly<{
  context: ActionExecutorContext; actionId: ActionId; input: unknown;
}>): ApprovalRequesterConfirmationV1 | null {
  const cause = params.context.actionRequestAttributionV1;
  const executionAccountId = params.context.runtimeAccountId;
  const sessionId = params.context.defaultSessionId;
  const serverId = params.context.serverId;
  if (!cause?.requester || !executionAccountId || cause.requester.accountId === executionAccountId
    || !sessionId || !serverId || cause.requester.serverId !== cause.persona.serverId) return null;
  const parsed = ApprovalRequesterConfirmationV1Schema.safeParse({
    requestRef: cause.requestRef, requesterAccountId: cause.requester.accountId,
    personaSessionRef: { serverId, sessionId }, executionAccountId,
    inputDigest: computeActionInputApprovalDigestV1(params.actionId, params.input),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * An input a mediated external sender (a Channel) wrote into this Session has no Happier Account.
 * Both facts are host-stamped on admission: the causal authority names its external mediator, and
 * the cause names no requester. The asking Session that admitted the input, on this Home, is the one
 * asking. The Home is compared by its identity, the one the cause's persona carries; a daemon's local
 * server id names the same Home differently and never stands in for it.
 */
export function isExternalSenderRequestV1(params: Readonly<{
  attribution?: ActionRequestAttributionV1; causalPermissionAuthority?: unknown;
  /** The Session whose input caused the request, not a Session the request targets. */
  sessionId?: string | null; serverIdentityId?: string | null;
}>): boolean {
  const cause = params.attribution;
  if (!cause || cause.requester !== null || !params.sessionId || !params.serverIdentityId) return false;
  const authority = SessionInputCausalPermissionAuthorityV1Schema.safeParse(params.causalPermissionAuthority);
  return authority.success && authority.data.sourceAuthority?.kind === 'mediatedExternal'
    && cause.persona.sessionId === params.sessionId && cause.persona.serverId === params.serverIdentityId;
}

/** The same decision for a stored request: its asking Session is the input's Session, never the request's target. */
export function isExternalSenderApprovalOriginV1(origin: Pick<ApprovalExecutionOriginV1,
  'actionRequestAttributionV1' | 'causalPermissionAuthority' | 'sessionInputSource' | 'caller' | 'serverIdentityId'>): boolean {
  return isExternalSenderRequestV1({ attribution: origin.actionRequestAttributionV1,
    causalPermissionAuthority: origin.causalPermissionAuthority, serverIdentityId: origin.serverIdentityId,
    sessionId: origin.sessionInputSource?.sourceSessionId ?? (origin.caller.kind === 'session' ? origin.caller.sessionId : undefined) });
}

export const APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1 =
  'This action needs confirmation, but the person who requested it could not be identified. Send a new request from your signed-in Happier app.';

/** The person is known, but this turn has no signed way to bring them the question and use their answer. */
export const APPROVAL_REQUESTER_NOT_ASKABLE_MESSAGE_V1 =
  'This action needs confirmation from the person who requested it, but Happier can\u2019t ask them for it here. The Session owner can send this request instead.';

/** Signed Account Workflow roots may open an ordinary Account Ask without asserting a person started the Run. */
function isOwnAccountWorkflowApprovalV1(input: Readonly<{
  authorization?: z.infer<typeof ExternalActionExecutionAuthorizationV1Schema> | null;
  actionId: string; requestId?: string | null; runId: string; accountId?: string | null;
}>): boolean {
  const binding = input.authorization?.binding;
  const workflow = binding?.workflowActionOrigin;
  return binding !== undefined && 'authentication' in binding && binding.authentication.kind === 'account'
    && binding.target.kind === 'machine' && binding.accountId === binding.custodianAccountId
    && binding.accountId === input.accountId && binding.actionId === input.actionId
    && binding.requestId === input.requestId && workflow?.requestId === binding.requestId && workflow.runId === input.runId
    && !workflow.sessionLeaf && !workflow.sessionAuthority && !workflow.reviewedChild
    && (workflow.sessionStartLeaf
      ? input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.workflowSessionStartAdmission !== undefined
      : isExternalActionDeploymentWorkflowActionIdV1(input.actionId));
}

/** Classify a Provider bind's signed Account custody for preparation and approval. */
export function classifySignedProviderSecretBindV1(params: Readonly<{
  authorization?: z.infer<typeof ExternalActionExecutionAuthorizationV1Schema> | null;
  actionId: string; input: unknown; sessionId?: string; requestId?: string | null;
}>): 'own_account_session' | 'foreign_account' | null {
  const binding = params.authorization?.binding;
  if (params.actionId !== PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.bindSecret
    || binding?.actionId !== params.actionId) return null;
  if (binding.accountId !== binding.custodianAccountId) return 'foreign_account';
  const { scope, savedSecretId } = readRecord(params.input);
  // Home signs the authenticated Account and the admitted Machine custodian for both sign-in types.
  return scope === 'account' && typeof savedSecretId === 'string' && 'authentication' in binding
    && binding.requestId === params.requestId && params.sessionId !== undefined
    && binding.sessionActionOrigin?.caller.sessionId === params.sessionId ? 'own_account_session' : null;
}

/** Required requester consent never falls back to the executor's Account owner. */
export function resolveApprovalRequesterConfirmationV1(params: Readonly<{
  context?: ActionExecutorContext; actionId: ActionId; input: unknown; required: boolean;
}>): Readonly<{ ok: true; requesterConfirmation: ApprovalRequesterConfirmationV1 | null }>
  | Readonly<{ ok: false; errorCode: 'approval_requester_unavailable'; error: typeof APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1;
    failureCause: ActionFailureCauseV1 }> {
  const refuse = () => ({
    ok: false,
    errorCode: 'approval_requester_unavailable',
    error: APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1,
    failureCause: { phase: params.actionId, errorClass: 'Error', errorCode: 'approval_requester_unavailable', httpStatus: null },
  } as const);
  const caller = readInitiatingActionCallerV1(params.context?.actionCaller);
  // A Workflow's origin Session and daemon custody do not identify a person.
  const context = params.context;
  const starter = caller?.kind === 'workflowRun' && !context?.actionRequestAttributionV1
    ? caller.authenticatedStarterV1 : undefined;
  const starterBound = starter && starter.requester.accountId === context?.runtimeAccountId
    && starter.requester.serverId === (context?.serverIdentityId ?? context?.serverId);
  if (caller?.kind === 'workflowRun' && !context?.actionRequestAttributionV1?.requester && !starterBound) {
    // The installed ingress is the producer of the recovered caller and signs the exact Ask.
    const accountWorkflowAsk = !params.required && context?.authority === 'account_automation'
      && context.executionRunWorkflowRunId === caller.runId && context.signExternalActionApprovalInput !== undefined
      && isOwnAccountWorkflowApprovalV1({ authorization: context.externalActionExecutionAuthorization,
        actionId: params.actionId, requestId: context.actionRequestId, runId: caller.runId, accountId: context.runtimeAccountId });
    if (!accountWorkflowAsk) return refuse();
  }
  // A detached Workflow Agent has no Session persona to bind requester
  // confirmation. This owner runs only when an approval is being prepared.
  if (params.context?.executionRunWorkflowRunId && !params.context.defaultSessionId) {
    // A detached Agent's root is its native contribution.
    if (caller?.kind === 'plugin') return refuse();
  }
  if (!params.required) return { ok: true, requesterConfirmation: null };
  // The Session's own Account decides an Ask caused by an external sender; no Happier requester exists to confirm it.
  if (params.context && isExternalSenderRequestV1({ attribution: params.context.actionRequestAttributionV1,
    causalPermissionAuthority: params.context.causalPermissionAuthority, sessionId: params.context.defaultSessionId,
    serverIdentityId: params.context.serverIdentityId })) return { ok: true, requesterConfirmation: null };
  const requesterConfirmation = params.context
    ? buildApprovalRequesterConfirmationV1({ ...params, context: params.context }) : null;
  return requesterConfirmation
    ? { ok: true, requesterConfirmation }
    : refuse();
}

export function isApprovalRequesterConfirmationBoundToOriginV1(
  subject: ApprovalRequesterConfirmationV1, origin: ApprovalExecutionOriginV1,
): boolean {
  const cause = origin.actionRequestAttributionV1;
  const binding = origin.externalActionExecutionAuthorization?.binding;
  const sessionId = origin.sessionInputSource?.sourceSessionId
    ?? (origin.caller.kind === 'session' ? origin.caller.sessionId : undefined)
    ?? (binding && 'authentication' in binding ? binding.sessionActionOrigin?.caller.sessionId : undefined);
  // Shared requester consent must bind to the same immutable signed source
  // that the original daemon's existing replay/currentness owner verifies.
  return Boolean(origin.externalActionExecutionAuthorization && origin.externalActionInputSignature)
    && subject.executionAccountId === origin.accountId
    && subject.requesterAccountId !== subject.executionAccountId
    && cause?.requestRef === subject.requestRef
    && cause.requester?.accountId === subject.requesterAccountId
    && cause.requester.serverId === cause.persona.serverId
    && origin.serverId === subject.personaSessionRef.serverId
    && (sessionId === undefined || sessionId === subject.personaSessionRef.sessionId);
}

type ApprovalRequesterAdmissionParamsV1 = Readonly<{
  request: Readonly<{ requesterConfirmation?: ApprovalRequesterConfirmationV1;
    executionOriginV1?: StoredApprovalRequestV2['executionOriginV1']; actionId: ApprovalRequestV1['actionId']; actionArgs: unknown; status: string;
    automaticChecks?: StoredApprovalRequestV2['automaticChecks'] }>;
  context: ActionExecutorContext;
}>;

type ApprovalRequesterAdmissionResultV1 = Readonly<{ ok: true }> | Readonly<{
  ok: false; errorCode: 'present_user_required' | 'approval_stale' | 'approval_requester_unavailable';
  error: 'present_user_required' | 'approval_stale' | typeof APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1;
}>;

/** Admission for an explicit saved approval decision. */
export async function admitApprovalRequesterDecisionV1(params: ApprovalRequesterAdmissionParamsV1 & Readonly<{
  decision: 'approve' | 'reject' | 'cancel';
}>): Promise<ApprovalRequesterAdmissionResultV1 | Readonly<{
  ok: false; errorCode: 'approval_self_approval_forbidden'; error: string; effectAttempted: false;
}>> {
  const { request, context, decision } = params;
  const credential = context.externalActionCredential;
  const origin = request.executionOriginV1;
  if (decision === 'approve' && request.status === 'open' && credential
    && ((credential.parentTokenId ?? credential.credentialId) === (origin?.parentTokenId ?? origin?.credentialId)
      || credential.credentialId === origin?.credentialId)) {
    return { ok: false, errorCode: 'approval_self_approval_forbidden', effectAttempted: false,
      error: 'This request came from the same token or connection, so it cannot approve it. Ask someone to approve it in Happier, or use a different token with Approve.' };
  }
  const admission = await admitApprovalRequesterReplayV1(params);
  if (admission.ok || admission.errorCode !== 'approval_requester_unavailable' || decision !== 'reject'
    || request.status !== 'open' || context.requesterApprovalDecision || context.authority !== 'present_user') return admission;
  // Declining runs nothing. Without a person who can confirm, the Account the request waits with may still turn it down.
  return origin?.accountId !== undefined && origin.accountId === context.runtimeAccountId
    && (origin.serverIdentityId ?? origin.serverId) === (context.serverIdentityId ?? context.serverId) ? { ok: true } : admission;
}

/** Verify the requester binding for the stored result or an admitted continuation. */
export async function admitApprovalRequesterReplayV1({ request, context }: ApprovalRequesterAdmissionParamsV1):
  Promise<ApprovalRequesterAdmissionResultV1> {
  const subject = request.requesterConfirmation;
  if (!subject) {
    const origin = request.executionOriginV1;
    const starter = !origin?.actionRequestAttributionV1 && origin?.caller.kind === 'workflowRun'
      ? origin.caller.authenticatedStarterV1 : undefined;
    const authorization = origin?.caller.kind === 'workflowRun' && origin.externalActionInputSignature !== undefined
      ? ExternalActionExecutionAuthorizationV1Schema.safeParse(origin.externalActionExecutionAuthorization)
      : undefined;
    const accountWorkflowAsk = origin?.caller.kind === 'workflowRun' && authorization?.success
      && isOwnAccountWorkflowApprovalV1({ authorization: authorization.data,
        actionId: origin.actionId, requestId: origin.requestId, runId: origin.caller.runId, accountId: origin.accountId });
    if (!isApprovalRequestV2TerminalStatus(request.status)
      && origin?.caller.kind === 'workflowRun' && !origin.actionRequestAttributionV1?.requester && !starter && !accountWorkflowAsk) {
      return { ok: false, errorCode: 'approval_requester_unavailable', error: APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1 };
    }
    const checkOnlyExecutionApproved = request.automaticChecks?.humanApprovalRequired === false
      && isApprovalRequestExecutionApproved(request);
    const externalSenderAsk = origin?.accountId !== undefined && isExternalSenderApprovalOriginV1(origin);
    const providerSecretAsk = origin?.actionId === PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.bindSecret
      && origin.caller.kind === 'session' && origin.externalActionInputSignature !== undefined
      && classifySignedProviderSecretBindV1({ authorization: origin.externalActionExecutionAuthorization,
        actionId: request.actionId, input: request.actionArgs, requestId: origin.requestId,
        sessionId: origin.caller.sessionId }) === 'own_account_session';
    const decidingAccount = starter?.requester.accountId ?? (accountWorkflowAsk ? origin?.accountId : undefined)
      ?? (externalSenderAsk || providerSecretAsk ? origin?.accountId : undefined);
    const decidingHome = starter?.requester.serverId ?? (accountWorkflowAsk ? origin?.serverIdentityId : undefined)
      ?? (externalSenderAsk || providerSecretAsk ? origin?.serverIdentityId : undefined);
    if (decidingAccount && (!checkOnlyExecutionApproved && context.authority !== 'present_user'
      || context.runtimeAccountId !== decidingAccount
      || (context.serverIdentityId ?? context.serverId) !== decidingHome)) {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    // Session-only proof cannot authorize an ordinary Account-owned request.
    // Retained shared/unknown requests cannot infer a replacement approver;
    // attribution-absent history and settled observation retain their custody.
    if (context.requesterApprovalDecision
      || !isApprovalRequestV2TerminalStatus(request.status)
        && origin?.actionRequestAttributionV1 && !externalSenderAsk && !providerSecretAsk
        && (!origin.accountId || isSharedRequesterActionV1({
          actionRequestAttributionV1: origin.actionRequestAttributionV1, runtimeAccountId: origin.accountId,
        }))) {
      return { ok: false, errorCode: 'approval_requester_unavailable', error: APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1 };
    }
    return { ok: true };
  }
  const proof = context.requesterApprovalDecision;
  if (context.authority !== 'present_user' || !proof || proof.actor.kind !== 'accountUser'
    || proof.actor.accountId !== subject.requesterAccountId || proof.sessionId !== subject.personaSessionRef.sessionId) {
    return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
  }
  const actionId = ActionIdSchema.safeParse(request.actionId);
  const origin = request.executionOriginV1;
  if (!origin || origin.actionId === RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1
    || !isApprovalRequesterConfirmationBoundToOriginV1(subject, origin)
    || !actionId.success
    || context.runtimeAccountId !== undefined && context.runtimeAccountId !== subject.executionAccountId
    || !isApprovalRequestV2TerminalStatus(request.status)
      && computeActionInputApprovalDigestV1(actionId.data, request.actionArgs) !== subject.inputDigest
    || context.signal?.aborted || !await proof.isCurrent().catch(() => false) || context.signal?.aborted) {
    return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
  }
  return { ok: true };
}

/** Live Session retirement may close a pending Ask before anyone answers it. */
export function isUnansweredSessionSecretTargetFailureV1(value: Readonly<Record<string, unknown>>): boolean {
  if (value.v !== 2 || value.status !== 'failed' || value.actionId !== SECRET_REQUEST_ACTION_ID_V1
    || value.decision !== undefined || value.delivery !== undefined
    || readRecord(value.approval).flow !== 'deferred'
    || !readNonEmptyString(readRecord(value.preview).sessionSecretRequestInstance)) return false;
  const origin = readRecord(value.executionOriginV1);
  const execution = value.execution as ApprovalExecutionV2 | undefined;
  return Boolean(origin.sessionId && origin.machineId && origin.accountId)
    && execution?.ok === false && execution.effectAttempted === false
    && execution.errorCode === 'target_unavailable' && execution.error === 'target_unavailable'
    && execution.result === undefined && execution.details === undefined && execution.failureCause === undefined
    && execution.requestId === undefined && execution.operationCredentialUses === undefined;
}

function validateApprovalRequestLifecycle(
  value: Readonly<Record<string, unknown> & { actionId: string }>,
  ctx: z.core.$RefinementCtx,
): void {
  const status = value.status as z.infer<typeof ApprovalRequestV2StatusSchema>;
  const decision = value.decision as ApprovalDecisionV1 | undefined;
  const execution = value.execution as ApprovalExecutionV1 | undefined;
  const automatic = value.v === 2 ? value.automaticChecks as z.infer<typeof ApprovalAutomaticChecksV1Schema> | undefined : undefined;
  const automaticPass = automatic?.phase === 'passed';
  const automaticRefusal = automatic?.phase === 'refused' && status === 'failed'
    && (execution as ApprovalExecutionV2 | undefined)?.effectAttempted === false;
  const preEffectRefusal = automaticRefusal || isUnansweredSessionSecretTargetFailureV1(value);
  const requiresDecision = !automaticPass && !preEffectRefusal && (status === 'approved'
    || status === 'executing'
    || status === 'rejected'
    || status === 'executed'
    || status === 'failed' || status === 'outcome_unknown');
  const requiresExecution = status === 'executed' || status === 'failed' || status === 'outcome_unknown';

  if (status === 'open') {
    if (decision != null) ctx.addIssue({ code: "custom", path: ['decision'], message: 'open approval requests must not include a decision' });
    if (execution != null) ctx.addIssue({ code: "custom", path: ['execution'], message: 'open approval requests must not include execution metadata' });
  }
  if (requiresDecision && decision == null) ctx.addIssue({ code: "custom", path: ['decision'], message: `status ${status} requires a decision` });
  if (requiresExecution && execution == null) ctx.addIssue({ code: "custom", path: ['execution'], message: `status ${status} requires execution metadata` });
  if (!requiresExecution && execution != null) ctx.addIssue({ code: "custom", path: ['execution'], message: `status ${status} must not include execution metadata` });
  if ((status === 'approved' || status === 'executing' || status === 'executed' || status === 'failed' || status === 'outcome_unknown')
    && !preEffectRefusal && !isApprovalRequestExecutionApproved({ decision, automaticChecks: automatic })) {
    ctx.addIssue({ code: "custom", path: ['decision'], message: `status ${status} requires an approve decision` });
  }
  if (status === 'rejected' && decision?.kind !== 'reject') ctx.addIssue({ code: "custom", path: ['decision'], message: 'status rejected requires a reject decision' });
  if (status === 'canceled' && decision != null) ctx.addIssue({ code: "custom", path: ['decision'], message: 'canceled approval requests must not include a decision' });
  if (automatic && status === 'open' && (automatic.phase === 'passed' || automatic.phase === 'refused')) {
    ctx.addIssue({ code: 'custom', path: ['automaticChecks', 'phase'], message: 'Settled automatic checks must settle the pending request' });
  }
  if (automatic && !automaticPass && !preEffectRefusal
    && status !== 'open' && status !== 'canceled' && status !== 'rejected') {
    ctx.addIssue({ code: 'custom', path: ['automaticChecks', 'phase'], message: 'Pending checks cannot claim the Action effect' });
  }
  if (automaticPass && automatic?.results.some(result => result.outcome !== 'passed') && decision?.kind !== 'approve') {
    ctx.addIssue({ code: 'custom', path: ['decision'], message: 'A failed check requires the ordinary override decision' });
  }
  if (status === 'executed' && execution?.ok !== true) ctx.addIssue({ code: "custom", path: ['execution'], message: 'status executed requires a successful execution result' });
  if (status === 'failed' && execution?.ok !== false) ctx.addIssue({ code: "custom", path: ['execution'], message: 'status failed requires a failed execution result' });
  if (status === 'outcome_unknown' && (value.v !== 2 || execution?.ok !== false
    || (execution as ApprovalExecutionV2).effectAttempted === false)) {
    ctx.addIssue({ code: 'custom', path: ['execution'], message: 'Unknown approval outcomes require a possibly attempted V2 execution' });
  }
  if (value.v === 2 && execution?.ok === true && Object.hasOwn(execution, 'details')) {
    ctx.addIssue({ code: "custom", path: ['execution', 'details'], message: 'successful approval execution cannot include failure details' });
  }

  if (value.admittedPresetSecretBindingsV1 !== undefined && value.actionId !== 'session.spawn_new'
    && !(value.v === 2 && value.launchProfile)) {
    ctx.addIssue({ code: "custom", path: ['admittedPresetSecretBindingsV1'], message: 'Admitted Preset bindings require a Session start.' });
  }
  if (value.v === 2 && value.admittedSessionBirthSettings !== undefined && value.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) {
    ctx.addIssue({ code: 'custom', path: ['admittedSessionBirthSettings'], message: 'Admitted birth settings require a Session start.' });
  }
  if (value.v === 2 && value.admittedSessionRolesV1 !== undefined && !readSessionStartOperandV1(value.actionId, value.actionArgs)) {
    ctx.addIssue({ code: 'custom', path: ['admittedSessionRolesV1'], message: 'Admitted Session roles require a Session start.' });
  }
  if (value.v === 2 && value.startedCrewRunRow !== undefined && !isCrewRowRunActionV1(value.actionId)) {
    ctx.addIssue({ code: 'custom', path: ['startedCrewRunRow'], message: 'An admitted Crew row requires a Run start.' });
  }
  if (value.v === 2 && value.startedCrewRunRole !== undefined && value.startedCrewRunRow === undefined) {
    ctx.addIssue({ code: 'custom', path: ['startedCrewRunRole'], message: 'An admitted Crew role requires an admitted row.' });
  }
  if (value.sessionCreationDirectoryApproval !== undefined && value.actionId !== 'session.spawn_new') {
    ctx.addIssue({ code: "custom", path: ['sessionCreationDirectoryApproval'], message: 'Directory creation approval evidence belongs only to session.spawn_new.' });
  }
  if (value.handoffTargetReplacementApproval !== undefined
    && value.actionId !== 'session.handoff'
    && !(value.v === 2 && isWorkspaceSyncRelationshipWriteActionId(value.actionId))) {
    ctx.addIssue({ code: "custom", path: ['handoffTargetReplacementApproval'], message: 'Workspace target approval evidence belongs only to destination-choosing Actions.' });
  }
  validateConfidentialApprovalRequest(value, ctx);
}

/** Read-only retry receipts belong to the original failed items, never to replay authority. */
function validateStorageRetryResults(value: Readonly<Record<string, unknown>>, ctx: z.core.$RefinementCtx): void {
  if (value.storageRetryResults === undefined) return;
  const issue = () => ctx.addIssue({ code: "custom", path: ['storageRetryResults'],
    message: 'Storage retry receipts require distinct settled batches for the proposal’s unsuccessful items' });
  const original = PileApplyResultStoredV1Schema.safeParse((value.execution as ApprovalExecutionV2 | undefined)?.result);
  const facts = ApprovalReceiptFactsV1Schema.safeParse(value.settledReceiptV1);
  const args = facts.success ? null : MachineStorageTrashMoveInputV1Schema.safeParse(value.actionArgs);
  const refs = facts.success ? facts.data.storageRetryRefs : args?.success ? args.data.items.map(item => item.ref) : undefined;
  const retries = z.array(PileApplyResultV1Schema).check(z.minLength(1)).safeParse(value.storageRetryResults);
  if (value.v !== 2 || value.status !== 'executed' || value.actionId !== 'machines.storage.trash.move'
    || !original.success || !refs || !retries.success) { issue(); return; }
  const requested = new Set(refs.map(ref => ref.itemId));
  const unsuccessful = new Set(original.data.outcomes.filter(outcome => requested.has(outcome.itemId)
    && outcome.status !== 'moved' && outcome.status !== 'deleted').map(outcome => outcome.itemId));
  const batches = new Set([original.data.batchId]);
  const entries = new Set(original.data.trashEntryIds ?? []);
  for (const retry of retries.data) {
    const items = new Set<string>();
    if (retry.mode !== 'trash' || batches.has(retry.batchId) || retry.trashEntryIds === undefined
      || retry.outcomes.length === 0 || retry.trashEntryIds.length > retry.outcomes.filter(outcome => outcome.status === 'moved').length) {
      issue(); return;
    }
    batches.add(retry.batchId);
    for (const outcome of retry.outcomes) {
      if (!unsuccessful.has(outcome.itemId) || items.has(outcome.itemId)) { issue(); return; }
      items.add(outcome.itemId);
      if (outcome.status === 'moved' || outcome.status === 'deleted') unsuccessful.delete(outcome.itemId);
    }
    for (const entryId of retry.trashEntryIds) {
      if (entries.has(entryId)) { issue(); return; }
      entries.add(entryId);
    }
  }
}

export const ApprovalRequestV1Schema = lazyZodSchema(() => z.looseObject({
  v: z.literal(1),
  status: ApprovalRequestStatusSchema,
  createdAtMs: z.number().check(z.int(), z.minimum(0)),
  updatedAtMs: z.number().check(z.int(), z.minimum(0)),
  createdBy: ApprovalRequestCreatedBySchema,
  requestedSurface: z.optional(ApprovalRequestedSurfaceSchema),
  origin: z.optional(ApprovalRequestOriginV1Schema),
  approval: zMini.optional(ActionApprovalSchema),
  actionId: ApprovalRequestV1HistoricalActionIdSchema,
  actionArgs: z.unknown(),
  summary: z.string().check(z.minLength(1)),
  preview: z.optional(z.unknown()),
  /**
   * Host-stamped target evidence for a deferred `session.spawn_new` directory
   * creation approval. It is not Action input and cannot authorize another
   * Action family.
   */
  sessionCreationDirectoryApproval: zMini.optional(SessionCreationDirectoryApprovalV1Schema),
  admittedPresetSecretBindingsV1: zMini.optional(AdmittedPresetSecretBindingsV1Schema),
  /** Host-stamped workspace destination evidence; never Action input. */
  handoffTargetReplacementApproval: zMini.optional(HandoffTargetReplacementApprovalV1Schema),
  decision: z.optional(ApprovalDecisionV1Schema),
  execution: z.optional(ApprovalExecutionV1Schema),
}).check(z.superRefine((value, ctx) => {
  validateApprovalRequestLifecycle(value, ctx);
})));
export type ApprovalRequestV1 = z.infer<typeof ApprovalRequestV1Schema>;

const BuiltInEnvironmentApprovalScopeV1Schema = lazyZodSchema(() => z.nullable(AdmittedActionEnvironmentApprovalScopeV1Schema));

/** Current durable replay format. V1 remains readable history but carries no replay authority. */
export const ApprovalRequestV2Schema: z.ZodMiniObject<{
  v: z.ZodMiniLiteral<2>;
  status: typeof ApprovalRequestV2StatusSchema;
  deciderRequirement: z.ZodMiniOptional<z.ZodMiniLiteral<'person'>>;
  createdAtMs: z.ZodMiniNumber;
  updatedAtMs: z.ZodMiniNumber;
  createdBy: typeof ApprovalRequestCreatedBySchema;
  requestedSurface: z.ZodMiniOptional<typeof ApprovalRequestedSurfaceSchema>;
  origin: z.ZodMiniOptional<typeof ApprovalRequestOriginV1Schema>;
  actionId: typeof ActionIdSchema;
  actionArgs: z.ZodMiniUnknown;
  summary: z.ZodMiniString;
  preview: z.ZodMiniOptional<z.ZodMiniUnknown>;
  approval: z.ZodMiniOptional<typeof ActionApprovalSchema>;
  sessionCreationDirectoryApproval: z.ZodMiniOptional<typeof SessionCreationDirectoryApprovalV1Schema>;
  launchProfile: z.ZodMiniOptional<typeof ApprovedLaunchProfileV1Schema>;
  admittedPresetSecretBindingsV1: z.ZodMiniOptional<typeof AdmittedPresetSecretBindingsV1Schema>;
  admittedSessionRolesV1: z.ZodMiniOptional<typeof SessionRolesV1Schema>;
  admittedSessionBirthSettings: z.ZodMiniOptional<typeof AdmittedSessionBirthSettingsV1Schema>;
  startedCrewRunRow: z.ZodMiniOptional<typeof StartedCrewRowV1Schema>;
  startedCrewRunRole: z.ZodMiniOptional<typeof ResolvedRoleV1Schema>;
  handoffTargetReplacementApproval: z.ZodMiniOptional<typeof HandoffTargetReplacementApprovalV1Schema>;
  executionOriginV1: typeof ApprovalExecutionOriginV1Schema;
  requestInputDigest: z.ZodMiniOptional<z.ZodMiniString>;
  settledReceiptV1: z.ZodMiniOptional<typeof ApprovalReceiptFactsV1Schema>;
  environmentApprovalScope: z.ZodMiniOptional<typeof BuiltInEnvironmentApprovalScopeV1Schema>;
  requesterConfirmation: z.ZodMiniOptional<typeof ApprovalRequesterConfirmationV1Schema>;
  discussionDraftReview: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
  approvalScope: z.ZodMiniOptional<typeof ActionApprovalScopeV1Schema>;
  decision: z.ZodMiniOptional<typeof ApprovalDecisionV2Schema>;
  automaticChecks: z.ZodMiniOptional<typeof ApprovalAutomaticChecksV1Schema>;
  execution: z.ZodMiniOptional<typeof ApprovalExecutionV2Schema>;
  delivery: z.ZodMiniOptional<typeof SessionInputAdmissionResultV1Schema>;
  storageRetryResults: z.ZodMiniOptional<z.ZodMiniArray<typeof PileApplyResultV1Schema>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  status: ApprovalRequestV2StatusSchema,
  /** Fixed by approval admission and carried through every decision and replay. */
  deciderRequirement: z.optional(z.literal('person')),
  createdAtMs: z.number().check(z.int(), z.minimum(0)),
  updatedAtMs: z.number().check(z.int(), z.minimum(0)),
  createdBy: ApprovalRequestCreatedBySchema,
  requestedSurface: z.optional(ApprovalRequestedSurfaceSchema),
  origin: z.optional(ApprovalRequestOriginV1Schema),
  executionOriginV1: ApprovalExecutionOriginV1Schema,
  /** Private binding of the original admitted input, including live-only operands. */
  requestInputDigest: z.optional(ApprovalReceiptDigestV1Schema),
  settledReceiptV1: z.optional(ApprovalReceiptFactsV1Schema),
  /** Private admitted scope in the immutable approval subject. Null denotes admitted global scope. */
  environmentApprovalScope: z.optional(BuiltInEnvironmentApprovalScopeV1Schema),
  requesterConfirmation: z.optional(ApprovalRequesterConfirmationV1Schema),
  /** Immutable private presentation fact; it grants no publication or decision authority. */
  discussionDraftReview: z.optional(z.literal(true)),
  /**
   * The saved version of the launch Profile this request showed. The start runs only that version;
   * the Profile's environment and secrets stay with the Profile and are never copied here.
   */
  launchProfile: z.optional(ApprovedLaunchProfileV1Schema),
  /**
   * The Machine or Environment that scope admission resolved for this invocation, never raw
   * input. Presentation only: the approval sheet offers "allow on this Machine/Environment in
   * this Session" exactly when it is present. Replay uses its private admitted scope.
   */
  approvalScope: z.optional(ActionApprovalScopeV1Schema),
  approval: zMini.optional(ActionApprovalSchema),
  actionId: ActionIdSchema,
  actionArgs: z.unknown(),
  summary: z.string().check(z.minLength(1)),
  preview: z.optional(z.unknown()),
  sessionCreationDirectoryApproval: zMini.optional(SessionCreationDirectoryApprovalV1Schema),
  admittedPresetSecretBindingsV1: zMini.optional(AdmittedPresetSecretBindingsV1Schema),
  admittedSessionRolesV1: zMini.optional(SessionRolesV1Schema),
  admittedSessionBirthSettings: z.optional(AdmittedSessionBirthSettingsV1Schema),
  startedCrewRunRow: zMini.optional(StartedCrewRowV1Schema),
  startedCrewRunRole: zMini.optional(ResolvedRoleV1Schema),
  handoffTargetReplacementApproval: zMini.optional(HandoffTargetReplacementApprovalV1Schema),
  decision: z.optional(ApprovalDecisionV2Schema),
  automaticChecks: z.optional(ApprovalAutomaticChecksV1Schema),
  execution: z.optional(ApprovalExecutionV2Schema),
  /** Receipt for returning the result to its asking Session. */
  delivery: z.optional(SessionInputAdmissionResultV1Schema),
  /** Settled results of new UI retries; original execution and approval authority stay immutable. */
  storageRetryResults: z.optional(z.array(PileApplyResultV1Schema).check(z.minLength(1))),
}).check(z.superRefine((value, ctx) => {
  validateApprovalRequestLifecycle(value, ctx);
  validateStorageRetryResults(value, ctx);
  const terminal = isApprovalRequestV2TerminalStatus(value.status);
  if (!terminal && value.settledReceiptV1) {
    ctx.addIssue({ code: 'custom', path: ['settledReceiptV1'], message: 'Receipt facts require a terminal approval' });
  }
  // The settled receipt retains the admitted version even when the Action withholds its operands.
  if (value.launchProfile && !(terminal && value.actionArgs === null)
    && value.launchProfile.profileId !== readStartLaunchProfileIdV1(value.actionId, value.actionArgs)) {
    ctx.addIssue({ code: 'custom', path: ['launchProfile'], message: 'The recorded preset must be the one this start names' });
  }
  const nestedStart = value.launchProfile?.nested;
  if (nestedStart && nestedStart.kind !== readNestedSessionStartKindV1(value.actionId)) {
    ctx.addIssue({ code: 'custom', path: ['launchProfile', 'nested'], message: 'The admitted selection must belong to this preset and Action' });
  }
  if (value.discussionDraftReview && value.actionId !== 'discussion.post' && value.actionId !== 'discussion.reply') {
    ctx.addIssue({ code: 'custom', path: ['discussionDraftReview'], message: 'Draft review describes a Discussion publication' });
  }
  if (value.requesterConfirmation && !isApprovalRequesterConfirmationBoundToOriginV1(value.requesterConfirmation, value.executionOriginV1)) {
    ctx.addIssue({ code: 'custom', path: ['requesterConfirmation'], message: 'Requester confirmation must match the exact admitted cause and original executor' });
  }
  if (value.executionOriginV1.actionId !== value.actionId) {
    ctx.addIssue({ code: "custom", path: ['executionOriginV1', 'actionId'], message: 'execution origin Action must match the approved Action' });
  }
  const targets = value.executionOriginV1.sessionTargetsV1;
  if (value.actionId === 'action.invoke' && targets && !(terminal && value.actionArgs === null)) {
    const invocation = getActionSpec('action.invoke').inputSchema.safeParse(value.actionArgs);
    let matches = false;
    if (invocation.success && invocation.data && typeof invocation.data === 'object' && !Array.isArray(invocation.data)) {
      const input = invocation.data as Readonly<Record<string, unknown>>;
      if (targets.operands) matches = bindActionSessionTargetOperands(input, targets,
        { field: targets.field, cardinality: 'one' }, true) !== null;
      else {
        const operands = readActionSessionTargetOperands(input, targets.field);
        if (operands.length === 1) {
          try {
            const operand = normalizeSessionTargetV1(operands[0]!.value);
            matches = typeof operand === 'string'
              ? targets.targets.length === 1 && operand === targets.targets[0]!.sessionId
              : targets.selector;
          } catch { /* The canonical operand schema refuses malformed retained input. */ }
        }
      }
    }
    if (!matches) ctx.addIssue({ code: 'custom', path: ['actionArgs'],
      message: 'Contributed Session approval targets must match the original invocation operand' });
  }
  // A signed external invocation retains its nested descriptive caller surface.
  // PAT origins stay `api`; ordinary Account host automation stays `ui`/`cli`.
  // The strict origin above owns principal, proof, target and replay authority;
  // a descriptive surface cannot turn automation into a present-user gesture.
  const approvalOrigin = value.executionOriginV1;
  const externalBinding = approvalOrigin.externalActionExecutionAuthorization?.binding;
  const nestedExternalInvocation = externalBinding !== undefined
    && (approvalOrigin.surface === 'api'
      || 'authentication' in externalBinding && !externalBinding.sessionActionOrigin && !externalBinding.workflowActionOrigin
        && approvalOrigin.authority === 'account_automation' && approvalOrigin.caller.kind === 'host'
        && (approvalOrigin.surface === 'ui' || approvalOrigin.surface === 'cli'));
  if (
    value.requestedSurface !== undefined
    && value.requestedSurface !== value.executionOriginV1.surface
    && !nestedExternalInvocation
  ) {
    ctx.addIssue({ code: "custom", path: ['requestedSurface'], message: 'requested surface must match the immutable execution origin' });
  }
  const originCaller = value.executionOriginV1.caller;
  if (originCaller.kind === 'plugin') {
    if (value.createdBy.pluginId !== undefined && value.createdBy.pluginId !== originCaller.pluginId) {
      ctx.addIssue({ code: "custom", path: ['createdBy', 'pluginId'], message: 'display plugin must match the immutable execution origin' });
    }
    if (
      value.createdBy.contributionLocalId !== undefined
      && value.createdBy.contributionLocalId !== originCaller.contributionLocalId
    ) {
      ctx.addIssue({ code: "custom", path: ['createdBy', 'contributionLocalId'], message: 'display contribution must match the immutable execution origin' });
    }
  } else if (value.createdBy.pluginId !== undefined || value.createdBy.contributionLocalId !== undefined) {
    ctx.addIssue({ code: "custom", path: ['createdBy'], message: 'display plugin identity requires a plugin execution origin' });
  }
})));
export type ApprovalRequestV2 = z.infer<typeof ApprovalRequestV2Schema>;

export const ApprovalRequestSchema: z.ZodMiniDiscriminatedUnion<[
  typeof ApprovalRequestV1Schema,
  typeof ApprovalRequestV2Schema,
], 'v'> = lazyZodSchema(() => z.discriminatedUnion('v', [
  ApprovalRequestV1Schema,
  ApprovalRequestV2Schema,
]));
export type CurrentApprovalRequest = z.infer<typeof ApprovalRequestSchema>;
/** Retired combined Publish approvals retain their exact private history, never replay authority. */
export const HistoricalPublishApprovalRequestV2Schema = lazyZodSchema(() => z.strictObject({
  ...ApprovalRequestV2Schema.shape,
  actionId: z.literal(RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1),
  executionOriginV1: z.strictObject({
    ...ApprovalExecutionOriginV1Schema.shape,
    actionId: z.literal(RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1),
    externalActionExecutionAuthorization: z.optional(StrictJsonValueSchema),
    originalActionEnvelope: z.optional(StrictJsonValueSchema),
  }),
}).check(z.superRefine((value, ctx) => {
  validateApprovalRequestLifecycle(value, ctx);
})));
/** Update candidates retain strict validation before the stored subject/transition admission. */
export const ApprovalRequestUpdateSchema: z.ZodMiniUnion<[typeof ApprovalRequestSchema, typeof HistoricalPublishApprovalRequestV2Schema]> = lazyZodSchema(() => z.union([
  ApprovalRequestSchema,
  HistoricalPublishApprovalRequestV2Schema,
]));
export const StoredApprovalRequestSchema: ReturnType<typeof createStoredReadSchema<typeof ApprovalRequestUpdateSchema>> = createStoredReadSchema(ApprovalRequestUpdateSchema);
export type ApprovalRequest = z.infer<typeof StoredApprovalRequestSchema>;
export type StoredApprovalRequestV2 = Extract<ApprovalRequest, { v: 2 }>;
export type HistoricalPublishApprovalRequestV2 = z.infer<typeof HistoricalPublishApprovalRequestV2Schema>;

export function isHistoricalPublishApprovalRequestV2(request: ApprovalRequest): request is HistoricalPublishApprovalRequestV2 {
  return request.v === 2 && request.actionId === RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1;
}

export function resolveApprovalRequestAppExecutionPlacement(approval: ApprovalRequest): 'account' | 'client' | null {
  const actionId = ActionIdSchema.safeParse(approval.actionId);
  const spec = actionId.success ? getActionSpec(actionId.data) : null;
  const input = spec ? parseRetainedApprovalActionInput(spec, approval.actionArgs) : null;
  // The admitted request owns its flow; authored specs may omit the default
  // or be routed as deferred proposals. A blocking show-once result belongs
  // to the original invocation, never the approving app or durable history.
  const retainedLiveResult = spec?.approvalResultCustody === 'live_only'
    && resolveActionApprovalFlow(approval.approval ?? spec.approval) === 'blocking';
  if (!spec || !input?.success || spec.workspaceWrite === true
    || requiresLiveApprovalInput(spec, approval.actionArgs) || retainedLiveResult) return null;
  const placement = resolveActionExecutionPlacementForInput(spec, input.data,
    approval.v === 2 ? approval.executionOriginV1.caller : undefined,
    approval.v === 2 ? approval.executionOriginV1.surface
      : approval.createdBy.surface === 'session_agent' ? 'agent'
        : approval.createdBy.surface === 'system' ? 'ui' : approval.createdBy.surface);
  return placement === 'account' || placement === 'client' ? placement : null;
}

/** Eligibility only: the host must still prove current source custody and own the live waiter. */
export function isMountedPluginBlockingApprovalEligibleForLiveClient(approval: ApprovalRequest): boolean {
  if (approval.v !== 2 || !approval.approval || resolveActionApprovalFlow(approval.approval) !== 'blocking'
    || resolveApprovalRequestAppExecutionPlacement(approval) === null) return false;
  const origin = approval.executionOriginV1;
  return origin.surface === 'plugin' && origin.authority === 'account_automation'
    && origin.caller.kind === 'plugin' && Boolean(origin.serverIdentityId && origin.accountId && origin.machineId)
    && origin.externalActionExecutionAuthorization === undefined && origin.externalActionInputSignature === undefined
    && origin.originalActionEnvelope === undefined && origin.principalId === undefined && origin.credentialId === undefined
    && origin.sessionId === undefined && origin.sessionListAccess === undefined && origin.sessionInputSource === undefined
    && origin.runId === undefined && origin.runOccurrenceId === undefined && origin.callerPermissionMode === undefined
    && origin.causalPermissionAuthority === undefined && origin.sessionAgentSpawnPolicyV1 === undefined
    && (origin.target === undefined || origin.target.kind === 'machine' && origin.target.machineId === origin.machineId);
}

/** Compatibility projection; execution custody is decided by the canonical resolver. */
export function requiresExactDaemonApprovalReplay(approval: ApprovalRequest): boolean {
  const executor = resolveApprovalExecutor(approval);
  return executor.kind === 'daemon'
    || executor.kind === 'live_invocation' && Boolean(executor.daemonMachineId)
    || executor.kind === 'unavailable' && executor.reason !== 'legacy_request';
}


/** A return draft is reviewed in its originating Session's ordinary approval. */
export function isDiscussionTaskReturnApproval(approval: ApprovalRequest): boolean {
  if (approval.v !== 2 || !approval.discussionDraftReview || approval.requesterConfirmation
    || approval.actionId !== 'discussion.post' || approval.executionOriginV1.caller.kind !== 'session'
    || !isDiscussionTaskReturnLocalId(approval.executionOriginV1.requestId)) return false;
  if (isApprovalRequestV2TerminalStatus(approval.status)) return true;
  const args = getActionSpec('discussion.post').inputSchema.safeParse(approval.actionArgs);
  return args.success && typeof args.data === 'object' && args.data !== null && 'discussionId' in args.data
    && 'localId' in args.data && args.data.localId === approval.executionOriginV1.requestId;
}

/** Session and accepted Workflow publication custody share this replay classification. */
export function isSessionDiscussionApprovalPublicationV1(approval: ApprovalRequest): boolean {
  if (approval.v !== 2) return false;
  const origin = approval.executionOriginV1;
  if (origin.caller.kind !== 'session' && !((origin.caller.kind === 'host' || origin.caller.kind === 'workflowRun')
    && origin.discussionReplyReturn && origin.machineId
    && ('kind' in origin.discussionReplyReturn || origin.sessionId))) return false;
  let publicationActionId = approval.actionId;
  if (approval.actionId === 'doc.comment.reply' || approval.actionId === 'doc.edit.propose') {
    const serverId = approval.executionOriginV1.serverId;
    // Unresolved/invalid publication intent never transfers to the approving
    // app. Execution admission still validates before issuing a replay witness.
    if (!serverId) return true;
    const input = getActionSpec(approval.actionId).inputSchema.safeParse(approval.actionArgs);
    if (!input.success) return true;
    publicationActionId = prepareDocDiscussionMutationV1(approval.actionId, input.data, serverId).actionId;
  }
  return publicationActionId === 'discussion.create' || publicationActionId === 'discussion.post' || publicationActionId === 'discussion.reply'
    || publicationActionId === 'discussion.second_opinion.start';
}
