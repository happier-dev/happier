import {
  ArtifactDesignBuildReviewV1Schema,
  DESIGN_BUILD_SAVE_ACTION_REF_V1,
  REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1,
  ReviewedArtifactDesignBuildAudienceV1Schema,
} from '../artifacts/artifactDesignBuildUploadV1.js';
import { isDatabaseActionIdV1 } from '../actions/actionIdsDatabaseV1.js';
import { DatabaseAccessRefusalV1Schema } from '../databases/databaseAccessSummaryV1.js';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '../actions/actionIds.js';
import { readInitiatingActionCallerV1 } from '../actions/invocationAuthority.js';
import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ApprovalRequestV2StatusSchema } from './approvalRequestStatus.js';
import { ApprovalInputCustodySchema, readSettledApprovalInputCustodyV1 } from './approvalInputCustody.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { isJsonObject } from '../json/strictJsonValue.js';
import {
  ApprovalExecutionOriginV1Schema,
  ApprovalExecutionV2Schema,
  ApprovalRequestCreatedBySchema,
  ApprovalRequesterConfirmationV1Schema,
  ApprovalDecisionV2Schema,
  isApprovalRequesterConfirmationBoundToOriginV1,
} from './approvalRequestV1.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { computeActionInputApprovalDigestV1 } from '../actions/decisionAuthority.js';
import { AgentRuntimeJsonValueV1Schema } from '../runtime/agentSessionV1.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import { DeviceLabelSchema } from '../auth/deviceLabel.js';
import { InputPathSchema } from '../inputs/inputPredicates.js';
import { PluginActionConfirmationInputFieldV2Schema } from '../plugins/actions/v2.js';
import { ApprovalAutomaticChecksV1Schema, isApprovalRequestExecutionApproved } from './approvalAutomaticChecks.js';
import { ActionArtifactApprovalScopeV1Schema, ActionPluginTargetApprovalScopeV1Schema, AdmittedActionEnvironmentApprovalScopeV1Schema } from '../actions/actionSettings.js';
import { MessageActionReferenceV1Schema } from '../sessions/messages/messageActionReferenceV1.js';
import { SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';

export const TARGET_ACTION_APPROVAL_LIMITS_V1 = Object.freeze({
  artifactJsonBytes: 64 * 1024,
  idUtf16Units: 512,
  surfaceUtf16Units: 64,
  summaryUtf16Units: 1_024,
  detailUtf16Units: 4_096,
});

export const ARTIFACT_DESIGN_BUILD_AUDIENCE_TOO_LARGE_CODE = 'artifact_design_build_audience_too_large';
const designBuildSaveActionId = formatQualifiedPluginActionId(DESIGN_BUILD_SAVE_ACTION_REF_V1);

const boundedId = z.string().check(z.minLength(1), maxCodeUnits(TARGET_ACTION_APPROVAL_LIMITS_V1.idUtf16Units));

/**
 * Host-stamped routing evidence for an automated or live-only-input Action approval. It is
 * durable approval subject data, never caller-supplied Action input.
 */
export const TargetActionApprovalReplayPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: boundedId,
  machineId: boundedId,
  defaultSessionId: z.optional(boundedId),
}));
export type TargetActionApprovalReplayPlacementV1 = z.infer<
  typeof TargetActionApprovalReplayPlacementV1Schema
>;

/** The retained review can narrow only the explicit public operands shown to the person. */
export function isTargetActionApprovalInputEdit(
  request: Pick<TargetActionApprovalRequestV1, 'inputFields'>,
  input: import('../json/strictJsonValue.js').JsonValue,
): input is import('../json/strictJsonValue.js').JsonObject {
  if (!isJsonObject(input)) return false;
  const keys = Object.keys(input);
  return keys.length > 0 && keys.every(key => request.inputFields?.some(field =>
    !key.includes('.') && !key.includes('[') && field.path === key && field.editable === true));
}

export const TargetActionApprovalRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('plugin_target_action'), status: ApprovalRequestV2StatusSchema,
  createdAtMs: z.number().check(z.int(), z.minimum(0)), updatedAtMs: z.number().check(z.int(), z.minimum(0)),
  createdBy: ApprovalRequestCreatedBySchema,
  requestedSurface: z.string().check(z.minLength(1), maxCodeUnits(TARGET_ACTION_APPROVAL_LIMITS_V1.surfaceUtf16Units)),
  qualifiedActionId: z.string().check(maxCodeUnits(TARGET_ACTION_APPROVAL_LIMITS_V1.idUtf16Units), z.regex(/^[a-z0-9][a-z0-9._-]*\/actions\/[a-z0-9][a-z0-9/-]*$/)),
  input: AgentRuntimeJsonValueV1Schema, accountId: z.optional(boundedId), resourceId: z.optional(boundedId),
  approvalPreparation: z.optional(z.strictObject({
    preview: AgentRuntimeJsonValueV1Schema,
    retained: AgentRuntimeJsonValueV1Schema,
    sessionConsentScope: z.optional(ActionPluginTargetApprovalScopeV1Schema),
  })),
  /** The App this effect runs in: its live connection and the device name it gave Home. Absent when the Action runs in no App. */
  answeringApp: z.optional(z.strictObject({ id: boundedId, deviceLabel: DeviceLabelSchema })),
  /** The exact committed Message selected for an App Action. */
  messageActionReference: z.optional(MessageActionReferenceV1Schema),
  /** Absent on older development requests, which remain readable but cannot disclose their input safely. */
  secretInputPaths: z.optional(z.array(InputPathSchema)),
  secretInputLabels: z.optional(z.record(InputPathSchema, z.string())),
  /** Authored review paths and titles. Operand values come from the projected input. */
  inputFields: z.optional(z.array(PluginActionConfirmationInputFieldV2Schema)),
  /** Replay requires the original live invocation, including any confidential raw operands. */
  approvalInputCustody: z.optional(ApprovalInputCustodySchema),
  sourceCustody: PluginSourceCustodyV1Schema,
  policyFingerprint: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  subjectFingerprint: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  /** Private, immutable scope bound into the consent fingerprint. Null means global-only. */
  environmentApprovalScope: z.optional(z.nullable(z.extend(AdmittedActionEnvironmentApprovalScopeV1Schema, {
    inheritedEnvironmentId: z.optional(boundedId),
  }))),
  artifactApprovalScope: z.optional(ActionArtifactApprovalScopeV1Schema),
  replayPlacement: z.optional(TargetActionApprovalReplayPlacementV1Schema),
  designBuildReview: z.optional(ArtifactDesignBuildReviewV1Schema),
  executionOriginV1: z.optional(ApprovalExecutionOriginV1Schema),
  /** Immutable host admission. Older target requests retain ordinary approval delegation. */
  deciderRequirement: z.optional(z.literal('person')),
  /** The target's own setting asks for every such change (a database set to "asks first"), so no Session answer ends the question. */
  targetAsksEveryTime: z.optional(z.literal(true)),
  /** Asked only because the call needs what the person saved, which their App sends with the yes. Their own settings may answer it. */
  askedForSavedData: z.optional(z.literal(true)),
  requesterConfirmation: z.optional(ApprovalRequesterConfirmationV1Schema),
  summary: z.string().check(z.minLength(1), maxCodeUnits(TARGET_ACTION_APPROVAL_LIMITS_V1.summaryUtf16Units)),
  detail: z.optional(z.string().check(z.minLength(1), maxCodeUnits(TARGET_ACTION_APPROVAL_LIMITS_V1.detailUtf16Units))),
  decision: z.optional(ApprovalDecisionV2Schema), execution: z.optional(ApprovalExecutionV2Schema),
  automaticChecks: z.optional(ApprovalAutomaticChecksV1Schema),
  /** Receipt for returning the result to its asking Session. */
  delivery: z.optional(SessionInputAdmissionResultV1Schema),
}).check(z.superRefine((value, ctx) => {
  const checkEditedDecision = (decision: typeof value.decision, path: string[]) => {
    if (decision?.narrowedInput === undefined) return;
    if (decision.kind !== 'approve' || decision.authority !== 'present_user'
      || !value.executionOriginV1?.accountId || decision.decidingAccountId !== value.executionOriginV1.accountId
      || !value.replayPlacement || value.approvalInputCustody === 'live_only' || value.requesterConfirmation
      || !isTargetActionApprovalInputEdit(value, decision.narrowedInput)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'narrowedInput'], message: 'Only the owning person may edit a retained Action’s declared approval operands' });
    }
  };
  checkEditedDecision(value.decision, ['decision']);
  checkEditedDecision(value.automaticChecks?.humanDecision, ['automaticChecks', 'humanDecision']);
  if (value.requesterConfirmation) {
    const invocation = projectTargetActionApprovalInvocationV1(value);
    const settledLiveInput = readSettledApprovalInputCustodyV1(value) === 'live_only' && value.input === null;
    if (!value.executionOriginV1 || !isApprovalRequesterConfirmationBoundToOriginV1(value.requesterConfirmation, value.executionOriginV1)
      || !invocation || (!settledLiveInput && value.requesterConfirmation.inputDigest !== computeActionInputApprovalDigestV1(invocation.actionId, invocation.actionArgs))) {
      ctx.addIssue({ code: 'custom', path: ['requesterConfirmation'], message: 'Requester confirmation must bind the original target Action and execution origin' });
    }
    if (value.decision && (!ApprovalDecisionV2Schema.safeParse(value.decision).success
      || value.decision.authority !== 'present_user'
      || value.decision.decidingAccountId !== value.requesterConfirmation.requesterAccountId
      || value.decision.narrowedInput !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['decision'], message: 'Requester confirmation requires the exact deciding person' });
    }
  }
  if (value.status === 'open' && (value.decision || value.execution)) ctx.addIssue({ code: 'custom', message: 'open target-action approval cannot contain a decision or execution' });
  if (value.status === 'open' && (value.automaticChecks?.phase === 'passed' || value.automaticChecks?.phase === 'refused')) ctx.addIssue({ code: 'custom', path: ['automaticChecks'], message: 'Open target-action approval cannot be settled' });
  const admitted = isApprovalRequestExecutionApproved(value);
  const machineRefusal = value.status === 'failed' && value.automaticChecks?.phase === 'refused' && value.execution?.effectAttempted === false;
  if ((value.status === 'approved' || value.status === 'executing' || value.status === 'executed' || value.status === 'failed' || value.status === 'outcome_unknown') && !admitted && !machineRefusal && !isSavedDataApprovalRefusal(value)) ctx.addIssue({ code: 'custom', message: `${value.status} target-action approval requires approval admission` });
  if (value.status === 'rejected' && value.decision?.kind !== 'reject') ctx.addIssue({ code: 'custom', message: 'rejected target-action approval requires reject' });
  if (value.status === 'canceled' && value.decision) ctx.addIssue({ code: 'custom', message: 'canceled target-action approval cannot contain a decision' });
  if ((value.status === 'executed' || value.status === 'failed' || value.status === 'outcome_unknown') !== Boolean(value.execution)) ctx.addIssue({ code: 'custom', message: 'target-action approval execution/status mismatch' });
  if (value.status === 'outcome_unknown' && (value.execution?.ok !== false || value.execution.effectAttempted !== true)) {
    ctx.addIssue({ code: 'custom', message: 'Unknown target-action approval outcomes require a possibly attempted execution' });
  }
  if (value.requestedSurface === 'api' && value.replayPlacement === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['replayPlacement'],
      message: 'API target-action approval requires an exact daemon replay placement',
    });
  }
  if (value.requestedSurface === 'api' && value.executionOriginV1 === undefined) {
    ctx.addIssue({ code: 'custom', path: ['executionOriginV1'], message: 'API target-action approval requires its immutable execution origin' });
  }
  if (value.executionOriginV1 !== undefined && value.executionOriginV1.actionId !== 'action.invoke') {
    ctx.addIssue({ code: 'custom', path: ['executionOriginV1', 'actionId'], message: 'Target-action approval origin must bind action.invoke' });
  }
  if (value.replayPlacement && value.executionOriginV1 && (
    value.executionOriginV1.serverId !== value.replayPlacement.serverId
    || value.executionOriginV1.machineId !== value.replayPlacement.machineId
    || (value.replayPlacement.defaultSessionId !== undefined
      && value.executionOriginV1.sessionId !== value.replayPlacement.defaultSessionId)
  )) {
    ctx.addIssue({ code: 'custom', path: ['executionOriginV1'], message: 'Target-action approval origin must match its exact replay placement' });
  }
  const strictJson = AgentRuntimeJsonValueV1Schema.safeParse(value);
  if (!strictJson.success) {
    ctx.addIssue({ code: 'custom', message: 'target-action approval artifact must be strict JSON' });
  } else if (new TextEncoder().encode(JSON.stringify(strictJson.data)).byteLength > TARGET_ACTION_APPROVAL_LIMITS_V1.artifactJsonBytes) {
    const audience = value.qualifiedActionId === designBuildSaveActionId && isJsonObject(value.input)
      ? ReviewedArtifactDesignBuildAudienceV1Schema.safeParse(value.input[REVIEWED_ARTIFACT_DESIGN_BUILD_AUDIENCE_FIELD_V1])
      : undefined;
    ctx.addIssue({
      code: 'custom',
      message: 'target-action approval artifact byte limit exceeded',
      ...(audience?.success
        ? { params: { reason: ARTIFACT_DESIGN_BUILD_AUDIENCE_TOO_LARGE_CODE } }
        : {}),
    });
  }
})));
export type TargetActionApprovalRequestV1 = z.infer<typeof TargetActionApprovalRequestV1Schema>;
/** A saved database can refuse before anyone approves or attempts the effect. */
export function isSavedDataApprovalRefusal(request: Pick<TargetActionApprovalRequestV1,
  'status' | 'qualifiedActionId' | 'askedForSavedData' | 'requesterConfirmation' | 'decision' | 'execution'>): boolean {
  return request.status === 'failed' && request.askedForSavedData === true && !request.requesterConfirmation
    && !request.decision && isDatabaseActionIdV1(request.qualifiedActionId)
    && request.execution?.ok === false && request.execution.effectAttempted === false
    && request.execution.operationCredentialUses === undefined
    && DatabaseAccessRefusalV1Schema.safeParse(request.execution.errorCode).success;
}

export function readSavedDataAskSessionId(request: TargetActionApprovalRequestV1): string | undefined {
  const origin = request.executionOriginV1;
  const caller = readInitiatingActionCallerV1(origin?.caller);
  if (request.status !== 'open' || !request.askedForSavedData || caller?.kind !== 'session') return undefined;
  return !origin?.sessionId || origin.sessionId === caller.sessionId ? caller.sessionId : undefined;
}

export function savedDataAskDigestV1(artifactId: string, request: TargetActionApprovalRequestV1): string {
  return computeActionInputApprovalDigestV1(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, ask: request });
}

export const StoredTargetActionApprovalRequestV1Schema: typeof TargetActionApprovalRequestV1Schema = createStoredReadSchema(TargetActionApprovalRequestV1Schema);

/** One canonical public invocation retained by the target approval subject. */
export function projectTargetActionApprovalInvocationV1(
  request: Pick<TargetActionApprovalRequestV1, 'qualifiedActionId' | 'input'>,
): { actionId: 'action.invoke'; actionArgs: {
  action: { pluginId: string; localId: string }; input: TargetActionApprovalRequestV1['input'];
} } | null {
  const action = parseQualifiedPluginActionId(request.qualifiedActionId);
  return action ? { actionId: 'action.invoke' as const, actionArgs: {
    action: { pluginId: action.pluginId, localId: action.localId }, input: request.input,
  } } : null;
}
