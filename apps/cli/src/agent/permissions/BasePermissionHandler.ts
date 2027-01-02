import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionMemberStartConfirmationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { isNativePlanExit, mayCarryPermissionModeAfterPlan } from './nativePlanExit';
import { readStoredHappierMetaEnvelope } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { hasWaitingSessionPlanOffer } from './sessionPlanOfferState';
import { SESSION_PLAN_OFFER_META_KIND_V1, SessionPlanOfferInputV1Schema, SessionPlanOfferResponseV1Schema, SessionPlanOfferV1Schema } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import type { WaitingSessionPlanOfferV1 } from '@happier-dev/protocol';
import type { RunnerMcpSessionWithContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { enterSessionPlanConfinement, readSessionPlanModeId } from './sessionPlanConfinement';
import { releaseSessionModeIntent } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { SESSION_PLAN_OFFER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { evaluatePermissionResponseAuthorityV1 } from '@happier-dev/agents/permissions';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import type { SessionMessageProvenanceV2 } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { readWorkflowAnswerInvocationV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
/**
 * Base Permission Handler
 *
 * Abstract base class for permission handlers that manage tool approval requests.
 * Shared by Codex and Gemini permission handlers.
 *
 * @module BasePermissionHandler
 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deepEqual } from '@/utils/deterministicJson';
import { normalizeStrictJsonValue, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { z } from 'zod/mini';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { SessionNeedsYouRaiseInputV1Schema, type SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { SESSION_NEEDS_YOU_REQUEST_SOURCE } from './requestKind';
import { resolvePermissionIntentFromMetadataSnapshot } from '@/agent/runtime/permissions/modeFromMetadata';
import { isApprovalReviewerModelEligible } from './approvalReviewerEligibility';
import { logger } from "@/ui/logger";
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { configuration } from '@/configuration';
import type { ApiSessionClient } from "@/api/session/sessionClient";
import { AgentState } from "@/api/types";
import { updateAgentStateBestEffort as updateAgentStateBestEffortShared } from "@/api/session/sessionWritesBestEffort";
import { isToolAllowedForSession, makeToolIdentifier, readSessionToolConfinement } from './permissionToolIdentifier';
import {
    applyCompletedRequestApprovalsToAllowlist,
    recordApprovedPermissionAnswer,
} from './applyPermissionAllowlistUpdates';
import { recordToolTraceEvent } from '@/agent/tools/trace/toolTrace';
import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol/tools/v2/meta';
import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { SessionPermissionExternalHumanDecisionActorV1Schema, SessionPermissionRemoteRespondInputV1Schema, SessionUserActionRemoteAnswerInputV1Schema, SessionPermissionRequestIdV1Schema, SESSION_PERMISSION_REMOTE_QUESTION_CHOICE_UTF8_BYTES, SESSION_PERMISSION_REMOTE_QUESTION_TEXT_UTF8_BYTES, SESSION_PERMISSION_REMOTE_SUMMARY_DETAIL_UTF8_BYTES, SESSION_PERMISSION_REMOTE_SUMMARY_TITLE_UTF8_BYTES, SESSION_PERMISSION_REMOTE_SUMMARY_TOOL_LABEL_UTF8_BYTES } from '@happier-dev/protocol/sessions/permissions/v1';
import { SessionPermissionRemoteGrantRecordV1Schema, SessionPermissionRemoteSettlementRecordV1Schema, SESSION_REMOTE_PERMISSION_ACTIVE_GRANTS_MAX, SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX } from '@happier-dev/protocol/sessions/permissions/mediationRecordsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { isNativePlanRevisionFeedback, NativePermissionChoiceAnswerV1Schema, NativePermissionChoicesV1Schema, type NativePermissionChoiceAnswerV1, type NativePermissionChoicesV1, type SessionPermissionRespondRpcParamsV1, type SessionUserActionHandoverRpcParamsV1, type SessionUserActionLaterRpcParamsV1, SessionPermissionRespondRpcParamsV1Schema, SessionUserActionAnswerRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { isSessionQuestionManagerHandlerV1, readAgentQuestionAnswerRefusalV1, readSessionQuestionHandoverV1, readSessionQuestionHandoverPredecessorV1, type AgentQuestionAnswerRefusalV1, type SessionAnswerConsentOutcomeV1, type SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { NATIVE_TOOL_APPROVAL_REQUEST_SOURCE, NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import { SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { StructuredQuestionAnswersV1Schema, StructuredQuestionResponseV1Schema, type StructuredQuestionAnswerDetailsV1 } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import { TurnIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import type { AccountSettings, SessionPermissionRemoteRespondInputV1, SessionPermissionRemoteRespondOutputV1, SessionPermissionRemotePendingListOutputV1, SessionUserActionRemoteAnswerInputV1, SessionUserActionRemoteAnswerOutputV1, SessionPermissionRemoteGrantRecordV1, SessionPermissionRemoteGrantsListOutputV1, SessionPermissionRemoteGrantRevokeOutputV1, SessionPermissionExternalHumanDecisionActorV1, SessionPermissionSourceAuthorityV1, AgentRequestQuestionSummary, StructuredQuestionAnswersV1 } from '@happier-dev/protocol';
import { buildAgentRequestSemanticSummary, formatPermissionRequestSummary, hasSecretAgentRequestQuestion, requiresFullFormForRemoteUserAction, summarizeToolInputForNotification } from '@happier-dev/protocol/activity/agentRequestSummary';
import { resolveRequestToolLabel } from './requestToolLabel';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import type { SessionPermissionDecisionRequest } from '@happier-dev/plugin-sdk/sessions';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS, parseSocketRpcAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import type { SocketRpcSessionPermissionRespondAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type {
    PermissionRequestPushSender as PermissionRequestPushSenderFromSettings,
} from '@/settings/notifications/permissionRequestPush';
import { HAPPIER_ACTION_REQUEST_SOURCE, isAgentStructuredQuestionRequest, isDurableAgentStructuredQuestionRequest, resolveAgentRequestKind, resolveStructuredQuestionRequestMetadata } from './requestKind';
import { admitManagerQuestionAnswer, isQuestionHandoverSession, readQuestionManagerMove, resolveInitialQuestionHandler, resolveOfflineQuestionHandler } from './sessionQuestionManager';
import { normalizeStructuredQuestionPermissionAnswers, readStructuredQuestionPermissionQuestions } from './structuredQuestionAnswers';
import { admitPermissionResponseMode, nativePermissionResult, projectNativePermissionChoiceAvailability, resolveMediatedNativePermissionChoice, resolveNativePermissionChoice, resolvePlainNativePermissionChoice } from './nativePermissionChoice';
import { AgentStateRequestStore, FOREGROUND_TURN_STOPPED_REASON, isQuestionClosedForKeptAnswer } from './agentStateRequestStore';
import { markPermissionRefusalByPerson } from './markPermissionRefusalByPerson';
import type {
    AgentStateRequestCompletion,
    AgentStateRequestResponseTarget,
    PermissionResponseClaim,
    PermissionResponseClaimSettlement,
} from './agentStateRequestStore';
import {
    createPermissionRequestCoordinator,
    type PermissionRequestCoordinator,
    type PermissionRequestCoordinatorCompletedRequest,
    type PermissionRequestCoordinatorContext,
} from './permissionRequestCoordinator';
import {
    isPermissionRequestOwnedByPlugin,
    isPermissionRequestOwnedByPluginTurn,
    normalizePermissionRequestOwner,
    permissionRequestOwnersEqual,
    type PermissionRequestOwner,
} from './permissionRequestOwner';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import type {
    PermissionMediationRecordIdentity,
    PermissionMediationRecordStore,
    PermissionMediationStoredRecord,
    PermissionMediationRecordWrite,
} from './mediation/permissionMediationRecordStore';
import { createPermissionMediationRecordStore } from './mediation/permissionMediationRecordStore';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import type { CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import type { PendingNativeAnswerOutcomeV1, PendingNativeAnswerRefusalV1, PendingNativeAnswerV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

/** A present-user answer comes from a person or from automation acting for one. */
type PresentUserDecisionActor = Extract<PermissionResponseClaim, { origin: 'presentUser' }>['actor'];

type AgentStateRequestStoreBindableSession = Readonly<{
    bindAgentStateRequestStore?: (store: AgentStateRequestStore) => void;
    respondToSessionActionConfirmation?: (
        response: PermissionResponse,
        actor: SocketRpcSessionPermissionRespondAuthorizationContext['actor'],
    ) => Promise<'resolved' | 'not_found' | 'invalid'>;
}>;

export type PermissionRequestPushSender = PermissionRequestPushSenderFromSettings;

type QuestionResponseCompletion = Pick<AgentStateRequestCompletion,
    'structuredAnswersV1' | 'answerDetails' | 'secretAnsweredQuestionIds' | 'answerConsentOutcome'>;

const ApprovalReviewerAnswerSchema = z.strictObject({
    decision: z.enum(['allow_once', 'escalate']),
    reason: z.optional(z.string()),
});

/**
 * Permission response from the mobile app.
 */
export interface PermissionResponse {
    id: string;
    /** Exact host-projected turn custody; absent only for released legacy requests. */
    turnId?: string;
    /** Creation time of the request being answered. */
    requestCreatedAt?: number;
    /** The giving this answer belongs to; absent for a person who answers without having been given the question. */
    handoverLocalId?: string;
    approved?: boolean;
    nativeChoice?: NativePermissionChoiceAnswerV1;
    memberStartResult?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionMemberStartResultV1;
    mode?: SessionPermissionRespondRpcParamsV1['mode'];
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
    answeringClientCategory?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionPermissionAnsweringClientCategoryV1;
    // When the user chooses "don't ask again (session)", the UI may send a tool allowlist.
    allowedTools?: string[];
    allowTools?: string[]; // legacy alias
    // Claude Agent SDK / Claude Code hook responses may attach provider-specific permission updates.
    updatedPermissions?: unknown;
    /**
     * Structured user answers (AskUserQuestion user action).
     *
     * When present, the agent can complete the request without requiring an additional free-form user message.
     */
    answers?: StructuredQuestionAnswersV1 | Readonly<Record<string, string>>;
    answerConsentOutcome?: SessionAnswerConsentOutcomeV1;
    answerDetails?: StructuredQuestionAnswerDetailsV1;
    reason?: string;
    execPolicyAmendment?: {
        command: string[];
    };
    automationAttribution?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionPermissionAutomationAttributionV1;
}

/**
 * Pending permission request stored while awaiting user response.
 */
export interface PendingRequest {
    nativeChoices?: NativePermissionChoicesV1;
    resolve: (value: PermissionResult) => void;
    reject: (error: Error) => void;
    toolName: string;
    input: unknown;
    responseTarget?: AgentStateRequestResponseTarget;
    subagentRef?: unknown;
    sidechainId?: string;
    permissionSuggestions?: readonly unknown[];
    owner?: PermissionRequestOwner;
    causalPermissionContext?: AcpPermissionCallContext;
    /**
     * A handler-owned policy reread for this pending request. The permission
     * owner remains here; this callback can only preserve or narrow a terminal
     * result using the handler's current causal mode/ceiling.
     */
    resolveCurrentPermissionDecision?: (carryModeAfterPlan?: boolean) => PermissionResult;
    acknowledgeDecisionApplication?: (decision: PermissionResult) => Promise<void>;
    coordinatorManaged?: boolean;
}

/**
 * Result of a permission request.
 */
export interface PermissionResult {
    /** The refusal was an explicit answer from a person. */
    personRefused?: true;
    nativeChoice?: NativePermissionChoiceAnswerV1;
    rationale?: string;
    /** Stable cause to carry to the terminal request record. */
    storedRefusalReason?: import('@happier-dev/protocol/sessions/permissions/v1').WorkspaceWriteRefusalReasonV1;
    permissionModeAfterPlan?: import('@/api/types').PermissionMode;
    mayCarryPermissionModeAfterPlan?: true;
    /** A host policy code suitable for native Agent replies. */
    reasonCode?: string;
    mode?: SessionPermissionRespondRpcParamsV1['mode'];
    allowedTools?: readonly string[];
    updatedPermissions?: unknown;
    decision: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
    execPolicyAmendment?: {
        command: string[];
    };
    answers?: StructuredQuestionAnswersV1;
    answerDetails?: StructuredQuestionAnswerDetailsV1;
}

/**
 * The stored offer's chosen grant is masked and no raw copy of it is held for the waiting Agent
 * (the runner restarted before the Agent asked again): the request stays pending and is asked again.
 */
const NATIVE_CHOICE_GRANT_UNAVAILABLE = 'native_choice_grant_unavailable';
const STOP_NOT_OFFERED = 'stop_not_offered';
const QUESTION_ANSWER_MISMATCH = 'question_answer_mismatch';

/**
 * Outcome of routing an inbound permission/user-action response to a pending request.
 *
 * `not_found` covers an unknown or gone request. A conflicting response may carry the
 * retained decision when the completed claim matches the caller and request.
 */
export type PermissionResponseRoutingResult =
    | { status: 'resolved' }
    | { status: 'not_found'; decision?: PermissionResult['decision'] }
    | { status: 'waiting' }
    | { status: 'invalid';
        cause?: Exclude<PendingNativeAnswerRefusalV1, 'permission_request_not_found' | 'permission_response_invalid'>;
        failureCause?: ActionFailureCauseV1 };

/**
 * Typed RPC result for `session.permission.respond` / `session.user_action.answer` / `permission`.
 *
 * Resolving a pending request returns `void` (unchanged success contract). An unknown explicit id
 * returns a typed `permission_request_not_found` so a stale UI tap cannot read as silent success.
 */
export type PermissionRespondRpcResult =
    | void
    | Readonly<{
        ok: false;
        errorCode:
            | 'permission_request_not_found'
            | 'permission_actor_unattributable'
            | 'permission_response_invalid'
            | 'question_handover_taken_back'
            | 'question_later_owner_required'
            | 'question_later_delivery_unavailable'
            | 'question_later_save_unavailable'
            | 'present_user_required';
        requestId: string;
        details?: { decision: PermissionResult['decision'] };
        errorMessage?: string;
        failureCause?: ActionFailureCauseV1;
    }>;

type UnknownRecord = Readonly<Record<string, unknown>>;
type ActiveRemoteMediationGrant = Extract<
    PermissionMediationStoredRecord,
    Readonly<{ kind: 'remote_grant.v1' }>
>;

type RemoteMediationLedgerAdmission =
    | Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'unavailable' }>
    | Readonly<{ status: 'sessionGrantCapacityExceeded' }>;

function asUnknownRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function hasOnlyKeys(record: UnknownRecord, keys: readonly string[]): boolean {
    const allowed = new Set(keys);
    return Object.keys(record).every((key) => allowed.has(key));
}

function normalizePermissionRuleIdentifier(rule: unknown): string | null {
    if (typeof rule === 'string') return rule.trim() || null;
    const record = asUnknownRecord(rule);
    if (!record || !hasOnlyKeys(record, ['toolName', 'ruleContent'])) return null;
    const toolName = typeof record.toolName === 'string' ? record.toolName.trim() : '';
    if (!toolName) return null;
    if (typeof record.ruleContent === 'undefined') return toolName;
    if (typeof record.ruleContent !== 'string') return null;
    const ruleContent = record.ruleContent.trim();
    return ruleContent ? `${toolName}(${ruleContent})` : toolName;
}

function remoteMediationSourceAuthoritiesEqual(
    left: SessionPermissionSourceAuthorityV1,
    right: SessionPermissionSourceAuthorityV1,
): boolean {
    return left.kind === right.kind
        && left.mediatorPluginId === right.mediatorPluginId
        && left.sourceRef === right.sourceRef
        && left.sourceRevisionOrEpoch === right.sourceRevisionOrEpoch
        && left.admittedPermissionCeiling === right.admittedPermissionCeiling
        && left.remoteApprovalMaxScope === right.remoteApprovalMaxScope;
}

function mediationRecordIdentity(input: Readonly<{
    sessionId: string;
    turnId: string;
    requestId: string;
    nativeChoice?: NativePermissionChoiceAnswerV1;
    scope?: string;
    idempotencyKey?: string;
}>): PermissionMediationRecordIdentity {
    return {
        sessionId: input.sessionId,
        turnId: input.turnId,
        requestId: input.requestId,
        ...(input.nativeChoice && input.scope === 'request' && input.idempotencyKey
            ? { responseKey: input.idempotencyKey } : {}),
    };
}

function mediationRecordIdentityKey(identity: PermissionMediationRecordIdentity): string {
    return JSON.stringify([identity.sessionId, identity.turnId, identity.requestId, ...(identity.responseKey ? [identity.responseKey] : [])]);
}

/**
 * One bounded page of the remote pending-permission projection. The bound is
 * the protocol's own `max(32)` on the projected array, not a nearby number.
 */
const REMOTE_PENDING_PERMISSION_PAGE_SIZE = 32;

type MediatedPendingPermissionKeyset = Readonly<{
    createdAtMs: number;
    turnId: string;
    requestId: string;
}>;

type MediatedPendingRequest = SessionPermissionRemotePendingListOutputV1['requests'][number];
type MediatedPendingRequestSummary = MediatedPendingRequest['agentRequestSummary'];
type MediatedPendingUserActionQuestion = Extract<
    MediatedPendingRequest,
    Readonly<{ kind: 'user_action' }>
>['agentRequestSummary']['questions'][number];
type MediatedPendingPermissionScopes = Extract<
    MediatedPendingRequest,
    Readonly<{ kind: 'permission' }>
>['allowedScopes'];

/**
 * The single total order the projection is sorted by and its keyset cursor is
 * compared with. Sorting and resuming must never use two comparators, or a
 * page boundary can skip or repeat a request.
 */
function compareMediatedPendingPermissions(
    left: MediatedPendingPermissionKeyset,
    right: MediatedPendingPermissionKeyset,
): number {
    return left.createdAtMs - right.createdAtMs
        || left.turnId.localeCompare(right.turnId)
        || left.requestId.localeCompare(right.requestId);
}

function encodeMediatedPendingPermissionCursor(entry: MediatedPendingPermissionKeyset): string {
    return Buffer.from(
        JSON.stringify([entry.createdAtMs, entry.turnId, entry.requestId]),
        'utf8',
    ).toString('base64url');
}

function decodeMediatedPendingPermissionCursor(
    cursor: string,
): MediatedPendingPermissionKeyset | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [createdAtMs, turnId, requestId] = parsed;
    if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs)) return null;
    if (typeof turnId !== 'string' || typeof requestId !== 'string') return null;
    return { createdAtMs, turnId, requestId };
}

const REMOTE_MEDIATION_TEXT_ENCODER = new TextEncoder();

/**
 * One credential-redacted text ingress for the complete remote
 * `agentRequestSummary`. Redaction precedes normalization, byte accounting,
 * truncation, persistence by downstream custody, and provider projection.
 */
function normalizeRedactedRemoteMediationText(value: string): string {
    return redactBugReportSensitiveText(value).normalize('NFC');
}

function truncateRemoteMediationText(value: string, fallback: string, maxUtf8Bytes: number): string {
    const normalized = normalizeRedactedRemoteMediationText(value.trim() || fallback);
    if (REMOTE_MEDIATION_TEXT_ENCODER.encode(normalized).byteLength <= maxUtf8Bytes) return normalized;

    const ellipsis = '…';
    const suffixBytes = REMOTE_MEDIATION_TEXT_ENCODER.encode(ellipsis).byteLength;
    let retained = '';
    let retainedBytes = 0;
    for (const codePoint of normalized) {
        const nextBytes = REMOTE_MEDIATION_TEXT_ENCODER.encode(codePoint).byteLength;
        if (retainedBytes + nextBytes + suffixBytes > maxUtf8Bytes) break;
        retained += codePoint;
        retainedBytes += nextBytes;
    }
    return retained ? `${retained}${ellipsis}` : ellipsis;
}

function projectRemoteMediatedQuestion(
    question: AgentRequestQuestionSummary,
): MediatedPendingUserActionQuestion | null {
    const questionText = normalizeRedactedRemoteMediationText(question.question);
    if (
        questionText.trim().length === 0
        || REMOTE_MEDIATION_TEXT_ENCODER.encode(questionText).byteLength
            > SESSION_PERMISSION_REMOTE_QUESTION_TEXT_UTF8_BYTES
    ) {
        return null;
    }

    const choiceLabels = new Set<string>();
    const choiceValues = new Set<string>();
    const choices: string[] = [];
    for (const choice of question.choices) {
        const label = normalizeRedactedRemoteMediationText(choice.label);
        if (
            label.trim().length === 0
            || REMOTE_MEDIATION_TEXT_ENCODER.encode(label).byteLength
                > SESSION_PERMISSION_REMOTE_QUESTION_CHOICE_UTF8_BYTES
            || choiceLabels.has(label)
            || choiceValues.has(choice.value)
        ) {
            return null;
        }
        choiceLabels.add(label);
        choiceValues.add(choice.value);
        choices.push(label);
    }
    Object.freeze(choices);

    return {
        question: questionText,
        selection: question.selection,
        required: question.required,
        allowCustom: question.allowCustom,
        choices,
    };
}

function projectInlineRemoteMediatedQuestions(
    semanticQuestions: readonly AgentRequestQuestionSummary[],
): MediatedPendingUserActionQuestion[] | null {
    if (semanticQuestions.length === 0 || requiresFullFormForRemoteUserAction(semanticQuestions)) return null;
    const answerKeys = new Set<string>();
    const questions: MediatedPendingUserActionQuestion[] = [];
    for (const question of semanticQuestions) {
        if (answerKeys.has(question.answerKey)) return null;
        answerKeys.add(question.answerKey);
        const projectedQuestion = projectRemoteMediatedQuestion(question);
        if (!projectedQuestion) return null;
        questions.push(projectedQuestion);
    }
    return questions;
}

function projectRemoteMediatedRequestSummary(params: Readonly<{
    kind: 'permission' | 'user_action';
    toolName: string;
    toolInput: unknown;
    questionV1?: SessionQuestionContextV1;
    resolveFullFormUrl?: () => string;
}>): MediatedPendingRequestSummary | null {
    if (params.kind === 'permission') {
        const toolLabel = resolveRequestToolLabel(params.toolName, params.toolInput);
        const semantic = buildAgentRequestSemanticSummary({ ...params, toolLabel });
        return {
            kind: 'permission',
            toolLabel: truncateRemoteMediationText(
                semantic.toolLabel,
                'tool operation',
                SESSION_PERMISSION_REMOTE_SUMMARY_TOOL_LABEL_UTF8_BYTES,
            ),
            title: truncateRemoteMediationText(
                formatPermissionRequestSummary({ toolName: params.toolName, toolInput: params.toolInput, toolLabel }),
                'Permission required',
                SESSION_PERMISSION_REMOTE_SUMMARY_TITLE_UTF8_BYTES,
            ),
            detail: truncateRemoteMediationText(
                summarizeToolInputForNotification(params.toolName, params.toolInput) ?? '',
                'Details unavailable',
                SESSION_PERMISSION_REMOTE_SUMMARY_DETAIL_UTF8_BYTES,
            ),
        };
    }

    const semantic = buildAgentRequestSemanticSummary(params);
    if (semantic.questions.length === 0) return null;
    const questions = projectInlineRemoteMediatedQuestions(semantic.questions);
    if (questions) return { kind: 'user_action', questions };
    if (!params.resolveFullFormUrl) return null;
    return {
        kind: 'user_action',
        questions: [],
        fullForm: { questionCount: semantic.questionCount, url: params.resolveFullFormUrl() },
    };
}

function resolveRemoteMediatedQuestionValues(params: Readonly<{
    question: AgentRequestQuestionSummary;
    choiceLabels: readonly string[];
    values: readonly string[];
}>): readonly string[] | null {
    const { question, choiceLabels, values } = params;
    if (question.selection !== 'multiple' && values.length !== 1) return null;
    const resolved: string[] = [];
    const identityKeys = new Set<string>();
    let customCount = 0;
    for (const value of values) {
        const normalizedValue = value.normalize('NFC');
        const choiceIndex = choiceLabels.indexOf(normalizedValue);
        if (choiceIndex !== -1) {
            const resolvedValue = question.choices[choiceIndex]!.value;
            const identity = `choice:${resolvedValue}`;
            if (identityKeys.has(identity)) return null;
            identityKeys.add(identity);
            resolved.push(resolvedValue);
            continue;
        }
        if (!question.allowCustom) return null;
        customCount += 1;
        if (customCount > 1) return null;
        const identity = `custom:${normalizedValue}`;
        if (identityKeys.has(identity)) return null;
        identityKeys.add(identity);
        resolved.push(value);
    }
    return Object.freeze(resolved);
}

function isExactPendingPermissionUpdate(params: Readonly<{
    update: unknown;
    toolName: string;
    toolInput: unknown;
    permissionSuggestions?: readonly unknown[];
}>): boolean {
    const update = asUnknownRecord(params.update);
    if (!update) return false;
    if (update.type === 'setMode') {
        const generatedCurrentUiUpdate = hasOnlyKeys(update, ['type', 'mode', 'destination'])
            && update.mode === 'acceptEdits'
            && update.destination === 'session';
        return generatedCurrentUiUpdate
            || Boolean(params.permissionSuggestions?.some((suggestion) => isDeepStrictEqual(params.update, suggestion)));
    }
    if (update.type === 'addRules') {
        if (
            update.behavior !== 'allow'
            || update.destination !== 'session'
            || !hasOnlyKeys(update, ['type', 'rules', 'behavior', 'destination'])
            || !Array.isArray(update.rules)
            || update.rules.length === 0
        ) {
            return false;
        }
        return update.rules.every((rule) => {
            const identifier = normalizePermissionRuleIdentifier(rule);
            return identifier !== null
                && isToolAllowedForSession([identifier], params.toolName, params.toolInput);
        });
    }

    return Boolean(params.permissionSuggestions?.some((suggestion) => isDeepStrictEqual(params.update, suggestion)));
}

function readProposedExecPolicyAmendment(input: unknown): readonly string[] | null {
    const record = asUnknownRecord(input);
    if (!record) return null;
    const camelProposal = record.proposedExecpolicyAmendment;
    const snakeProposal = record.proposed_execpolicy_amendment;
    if (
        typeof camelProposal !== 'undefined'
        && typeof snakeProposal !== 'undefined'
        && !isDeepStrictEqual(camelProposal, snakeProposal)
    ) {
        return null;
    }
    const proposal = camelProposal ?? snakeProposal;
    if (!Array.isArray(proposal) || proposal.length === 0) return null;
    if (!proposal.every((part) => typeof part === 'string' && part.length > 0)) return null;
    return proposal;
}

function isPermissionResponseAuthorityValid(params: Readonly<{
    response: PermissionResponse;
    context: Readonly<{
        toolName: string;
        toolInput: unknown;
        kind?: PermissionRequestCoordinatorContext['kind'];
        questionV1?: SessionQuestionContextV1;
        source?: string;
        permissionSuggestions?: readonly unknown[];
    }>;
}>): boolean {
    const { response, context } = params;
    const requestKind = resolveAgentRequestKind(context.toolName, context.kind, context.questionV1);
    const hasAllowedTools = typeof response.allowedTools !== 'undefined' || typeof response.allowTools !== 'undefined';
    const hasUpdatedPermissions = typeof response.updatedPermissions !== 'undefined';
    const hasExecPolicyAmendment = typeof response.execPolicyAmendment !== 'undefined';
    const hasAnswers = typeof response.answers !== 'undefined';
    const approvedDecision = response.decision === 'approved'
        || response.decision === 'approved_for_session'
        || response.decision === 'approved_execpolicy_amendment';
    const deniedDecision = response.decision === 'denied' || response.decision === 'abort';

    if ((response.approved && deniedDecision) || (!response.approved && approvedDecision)) return false;

    if (context.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE && (
        hasAllowedTools || hasUpdatedPermissions || hasExecPolicyAmendment
        || response.decision === 'approved_for_session' || response.decision === 'approved_execpolicy_amendment'
    )) return false;

    if (context.source === HAPPIER_ACTION_REQUEST_SOURCE) {
        const input = readRecord(context.toolInput);
        if (input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            && SessionMemberStartConfirmationV1Schema.safeParse(input.preview).success) {
            // The Session confirmation owner settles the App's start result on the current response path.
            return false;
        }
        return !hasAllowedTools && !hasUpdatedPermissions && !hasExecPolicyAmendment && !hasAnswers
            && (response.decision === undefined || response.decision === 'approved'
                || response.decision === 'denied' || response.decision === 'abort');
    }

    if (!response.approved) {
        return !hasAllowedTools && !hasUpdatedPermissions && !hasExecPolicyAmendment && !hasAnswers;
    }
    if (requestKind === 'user_action') {
        return !hasAllowedTools && !hasUpdatedPermissions && !hasExecPolicyAmendment
            && (response.decision === undefined || response.decision === 'approved');
    }
    if (hasAnswers) return false;

    if (
        typeof response.allowedTools !== 'undefined'
        && typeof response.allowTools !== 'undefined'
        && !isDeepStrictEqual(response.allowedTools, response.allowTools)
    ) {
        return false;
    }
    const allowedTools = response.allowedTools ?? response.allowTools;
    if (typeof allowedTools !== 'undefined') {
        if (!Array.isArray(allowedTools) || allowedTools.length === 0) return false;
        if (!allowedTools.every((identifier) => (
            typeof identifier === 'string'
            && identifier.trim().length > 0
            && isToolAllowedForSession([identifier.trim()], context.toolName, context.toolInput)
        ))) {
            return false;
        }
    }

    if (hasUpdatedPermissions) {
        if (!Array.isArray(response.updatedPermissions) || response.updatedPermissions.length === 0) return false;
        if (!response.updatedPermissions.every((update) => isExactPendingPermissionUpdate({
            update,
            toolName: context.toolName,
            toolInput: context.toolInput,
            ...(Array.isArray(context.permissionSuggestions)
                ? { permissionSuggestions: context.permissionSuggestions }
                : {}),
        }))) {
            return false;
        }
    }

    if (response.decision === 'approved_execpolicy_amendment') {
        const proposal = readProposedExecPolicyAmendment(context.toolInput);
        const amendment = asUnknownRecord(response.execPolicyAmendment);
        return Boolean(
            proposal
            && amendment
            && hasOnlyKeys(amendment, ['command'])
            && isDeepStrictEqual(amendment.command, proposal),
        );
    }
    return !hasExecPolicyAmendment;
}

/**
 * Host-stamped mediation response. The action layer supplies the exact
 * plugin contribution identity; external identity is persisted only in the
 * encrypted host-owned mediation record.
 */
export type MediatedPermissionResponseInput = Readonly<{
    /**
     * Exact caller-supplied Session custody. The handler rejects a response
     * routed to a different Session before it can claim a request by ID.
     */
    sessionId: string;
    /** Exact host-stamped turn custody; never inferred by the response path. */
    turnId: string;
    requestId: string;
    sourceRef: string;
    sourceRevisionOrEpoch: string;
    idempotencyKey: string;
    actor: Readonly<{ namespace: string; principalId: string }>;
    decision?: 'allow' | 'deny';
    scope?: 'request' | 'session';
    nativeChoice?: NativePermissionChoiceAnswerV1;
    mediator: Readonly<{ pluginId: string; contributionLocalId: string }>;
    signal?: AbortSignal;
}>;

/**
 * Host-stamped mediator input for one AskUserQuestion completion. Unlike a
 * permission decision this has no scope, grant, settlement row, or parallel
 * replay ledger: the incumbent request coordinator remains the sole answer
 * owner and resolves the bounded indices against its current request.
 */
export type MediatedUserActionResponseInput = Readonly<{
    sessionId: string;
    turnId: string;
    requestId: string;
    sourceRef: string;
    sourceRevisionOrEpoch: string;
    answers: readonly Readonly<{
        questionIndex: number;
        values: readonly string[];
    }>[];
    mediator: Readonly<{ pluginId: string; contributionLocalId: string }>;
    signal?: AbortSignal;
}>;

type PreparedMediatedPermissionResponse = Readonly<{
    input: SessionPermissionRemoteRespondInputV1 & Readonly<{ decision: 'allow' | 'deny'; scope: 'request' | 'session' }>;
    existingRecord?: Awaited<ReturnType<PermissionMediationRecordStore['read']>>;
    mediator: Readonly<{ pluginId: string; contributionLocalId: string }>;
    actor: SessionPermissionExternalHumanDecisionActorV1;
    claim: PermissionResponseClaim;
}>;

/** An answer to a form that asks for a secret never becomes a message, also when only its other questions are answered. */
function asksForSecret(form: Pick<Parameters<typeof buildAgentRequestSemanticSummary>[0], 'toolName' | 'toolInput' | 'questionV1'>): boolean {
    return hasSecretAgentRequestQuestion(buildAgentRequestSemanticSummary({ kind: 'user_action',
        toolName: form.toolName, toolInput: form.toolInput, questionV1: form.questionV1 }).questions);
}

/**
 * Abstract base class for permission handlers.
 *
 * Subclasses must implement:
 * - `getLogPrefix()` - returns the log prefix (e.g., '[Codex]')
 */
export abstract class BasePermissionHandler {
    protected pendingRequests = new Map<string, PendingRequest>();
    protected session: ApiSessionClient;
    private resetPromise: Promise<void> | null = null;
    private readonly allowedToolIdentifiers = new Map<string, number | null | undefined>();
    private readonly allowedToolIdentifiersByOwner = new Map<string, typeof this.allowedToolIdentifiers>();
    private readonly requestStore: AgentStateRequestStore;
    private releaseQuestionManagerChanged: (() => void) | undefined;
    private releaseQuestionManagerOffline: (() => void) | undefined;
    private readonly requestCoordinator: PermissionRequestCoordinator<PermissionResult>;
    private readonly onAbortRequested: (() => void | Promise<void>) | null;
    private readonly getAccountSettingsSnapshotFn: () => AccountSettings | null;
    private readonly getCodingPromptBehaviorFn: (() => CodingPromptBehaviorV1 | null) | null;
    private readonly getWorkspaceWrites: (() => RoleWorkspaceWritesV1 | undefined) | null;
    private readonly getAccountRoleOverrides: () => AccountRoleOverridesReadV1;
    private readonly toolTrace: (() => ToolNormalizationSourceV3 | null) | null;
    private readonly triggerAbortCallbackOnAbortDecision: boolean;
    /** Runtime-registry currentness for a mediator whose grant may have survived admission. */
    private readonly isMediatorPluginCurrent: (pluginId: string) => boolean;
    /** Runtime-registry currentness for the exact mediator contribution that asserted a grant. */
    private readonly isMediatorContributionCurrent: (mediator: Readonly<{
        pluginId: string;
        contributionLocalId: string;
    }>) => boolean;
    private mediationRecordStore: PermissionMediationRecordStore | null;
    /** An injected store is test/host-owned and must survive a session swap. */
    private readonly injectedMediationRecordStore: PermissionMediationRecordStore | null | undefined;
    private readonly activeRemoteMediationGrants = new Map<string, ActiveRemoteMediationGrant>();
    /**
     * A hydrated terminal mediation row without its first-answer claim is a
     * permanent non-authorizing barrier for that exact request tuple. This is
     * derived only from canonical record reconciliation; it neither owns
     * request readiness nor replaces AgentState custody.
     */
    private readonly inertRemoteMediationRequestIdentities = new Set<string>();
    private remoteMediationGrantHydration: Promise<boolean> | null = null;
    /**
     * Serializes only this handler instance's capacity scan, exact-revision
     * prune, and create. It is neither a plugin-wide lock nor persisted
     * coordination: it prevents two local responses from both seeing slot
     * 1,024 before either creates row 1,025.
     */
    private remoteMediationLedgerMutation: Promise<void> = Promise.resolve();

    /**
     * Returns the log prefix for this handler.
     */
    protected abstract getLogPrefix(): string;

    protected readWorkspaceWrites(): RoleWorkspaceWritesV1 | undefined {
        if (this.getWorkspaceWrites) return this.getWorkspaceWrites();
        const metadata = this.session.getMetadataSnapshot();
        const read = this.getAccountRoleOverrides();
        const roles = readSessionRolesV1(metadata);
        const inherited = roles?.roleId ? roles.sessionRoles[roles.roleId] : undefined;
        return read.status === 'ready'
            ? readSessionWorkspaceWritesV1(metadata, { settingsOverrides: read.overrides })
            : inherited ? readSessionWorkspaceWritesV1(metadata) : 'deny';
    }

    private readonly approvalReviews = new Map<string, Promise<'allow_once' | 'escalate'>>();

    protected getApprovalReviewerPermissionMode(): string {
        const metadata = this.session.getMetadataSnapshot();
        const intent = resolvePermissionIntentFromMetadataSnapshot({ metadata })?.intent;
        if (intent) return intent;
        // Absence is the fresh-session default; an unknown explicit mode is not.
        return metadata && Object.prototype.hasOwnProperty.call(metadata, 'permissionMode') ? 'unavailable' : 'default';
    }

    private isApprovalReviewerEnabled(): boolean {
        const metadata = this.session.getMetadataSnapshot();
        const enabled = metadata && Object.prototype.hasOwnProperty.call(metadata, 'approvalReviewerEnabled')
            ? metadata.approvalReviewerEnabled === true
            : this.getAccountSettingsSnapshot()?.approvalReviewerEnabled === true;
        const mode = this.getApprovalReviewerPermissionMode();
        // The permission owner normalizes legacy Accept edits to safe-yolo.
        // Preserve that explicit spelling for this opt-in; safe-yolo itself is not in scope.
        const acceptEdits = mode === 'acceptEdits'
            || (mode === 'safe-yolo' && metadata?.permissionMode === 'acceptEdits');
        return enabled && (mode === 'default' || acceptEdits);
    }

    /** Model work never holds the durable claim or delays publication/human notification. */
    respondAsApprovalReviewer(requestId: string): Promise<'allow_once' | 'escalate'> {
        const existing = this.approvalReviews.get(requestId);
        if (existing) return existing;
        const review = this.reviewPermissionRequest(requestId).catch((error: unknown) => {
            logger.debug(`${this.getLogPrefix()} Approval reviewer unavailable; request remains pending`, error);
            return 'escalate' as const;
        }).finally(() => {
            if (this.approvalReviews.get(requestId) === review) this.approvalReviews.delete(requestId);
        });
        this.approvalReviews.set(requestId, review);
        return review;
    }

    private async reviewPermissionRequest(requestId: string): Promise<'allow_once' | 'escalate'> {
        const context = this.requestCoordinator.getResponseContext(requestId);
        const pending = this.pendingRequests.get(requestId);
        const currentDecision = pending?.resolveCurrentPermissionDecision?.();
        if (!context || !pending?.coordinatorManaged || pending.causalPermissionContext?.requireExplicitApproval
            || !this.isApprovalReviewerEnabled() || context.source === HAPPIER_ACTION_REQUEST_SOURCE
            || context.kind === 'user_action' || resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) !== 'permission'
            || currentDecision?.decision === 'denied' || currentDecision?.decision === 'abort') return 'escalate';
        // Public permission sources may carry non-JSON records. Admit a strict,
        // immutable snapshot before disclosure or JSON-value comparison.
        let reviewedInput: ReturnType<typeof normalizeStrictJsonValue>;
        try {
            reviewedInput = normalizeStrictJsonValue(context.toolInput);
        } catch {
            return 'escalate';
        }
        const matchesReviewedInput = (candidate: unknown): boolean => {
            try {
                // Mutable sources can leave the JSON domain across any await,
                // including the durable claim write. Never omit invalid members.
                return sameStrictJsonValue(normalizeStrictJsonValue(candidate), reviewedInput);
            } catch {
                return false;
            }
        };
        const metadata = this.session.getMetadataSnapshot();
        if (!await isApprovalReviewerModelEligible(context.toolName, reviewedInput, metadata?.path ?? '')) return 'escalate';
        const projection = projectRemoteMediatedRequestSummary({ kind: 'permission', toolName: context.toolName, toolInput: reviewedInput });
        if (!projection || !this.isApprovalReviewerEnabled()) return 'escalate';
        const start = await this.session.executionRuns.start({
            roleId: 'approval_reviewer', intent: 'task',
            permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            // Target-host admission owns the role engine, Launch Profile and
            // rendered role block. This is only the request-specific task.
            // Naming an Agent here would replace the one chosen for the Role.
            instructions: 'Assess this pending tool request and return the requested JSON result.',
            intentInput: { input: projection, resultSchema: {
                type: 'object', properties: { decision: { type: 'string', enum: ['allow_once', 'escalate'] }, reason: { type: 'string' } },
                required: ['decision'], additionalProperties: false,
            } },
        });
        if (!start.ok) return 'escalate';
        const started = ExecutionRunStartResponseSchema.safeParse(start.data);
        if (!started.success) return 'escalate';
        // Observation timeouts are not decision deadlines. Continue on the same run handle.
        let observed = started.data.wait;
        while (!observed || (observed.ok && observed.status === 'running')) {
            if (!this.isApprovalReviewerEnabled() || !this.requestCoordinator.getResponseContext(requestId)) return 'escalate';
            const waitRun = this.session.executionRuns.wait;
            if (!waitRun) return 'escalate';
            const wait = await waitRun({ runId: started.data.runId });
            if (!wait.ok) return 'escalate';
            const parsed = ExecutionRunWaitResultSchema.safeParse('data' in wait ? wait.data : wait);
            if (!parsed.success) return 'escalate';
            observed = parsed.data;
        }
        if (!observed.ok || observed.status !== 'succeeded' || observed.result.run.runId !== started.data.runId) return 'escalate';
        const answer = ApprovalReviewerAnswerSchema.safeParse(observed.result.latestToolResult);
        if (!answer.success || answer.data.decision !== 'allow_once') return 'escalate';
        return this.requestCoordinator.withResponseClaim(requestId, async () => {
            const current = this.requestCoordinator.getResponseContext(requestId);
            const eligible = () => {
                const decision = this.pendingRequests.get(requestId)?.resolveCurrentPermissionDecision?.()
                    ?? (current ? this.resolveCurrentPermissionDecisionForOutstandingRequest(current) : null);
                return this.pendingRequests.get(requestId) === pending
                    && matchesReviewedInput(pending.input)
                    && this.isApprovalReviewerEnabled() && decision?.decision !== 'denied' && decision?.decision !== 'abort';
            };
            if (!current || this.pendingRequests.get(requestId) !== pending || !eligible() || current.turnId !== context.turnId
                || current.toolName !== context.toolName || !matchesReviewedInput(current.toolInput)) return 'escalate';
            const claim: PermissionResponseClaim = { version: 1, origin: 'approvalReviewer',
                ...(current.turnId ? { turnId: current.turnId } : {}), decision: 'approved', scope: 'request' };
            const acquired = await this.requestCoordinator.acquireResponseClaim({ requestId, claim });
            if (acquired.status !== 'acquired') return 'escalate';
            let completed = false;
            try {
                if (this.pendingRequests.get(requestId) !== pending || !eligible()) return 'escalate';
                completed = await this.completePendingPermissionRequest(requestId, current, { decision: 'approved' }, {
                    status: 'approved', decision: 'approved',
                    isCurrent: () => this.pendingRequests.get(requestId) === pending && eligible(),
                    extraCompletedFields: { permissionDecisionClaimV1: claim, permissionDecisionActorV1: { kind: 'approvalReviewer' } },
                });
                return completed ? 'allow_once' : 'escalate';
            } finally {
                if (!completed) await this.requestCoordinator.releaseResponseClaim({ requestId, claim });
            }
        });
    }

    /**
     * The concrete permission-policy owner decides a remote allow once, at
     * its response admission and before any mediation row is written. An
     * admitted answer then finishes; a narrowed policy refuses the next
     * admission. Base has no policy of its own, so an unimplemented live
     * handler fails closed.
     */
    protected isCurrentRemoteMediationAllowEligible(_params: Readonly<{
        requestId: string;
        toolName: string;
        input: unknown;
        causalPermissionContext: AcpPermissionCallContext;
    }>): boolean {
        return false;
    }

    /**
     * A restarted handler has only the durable AgentState projection. Concrete
     * policy owners may re-read their incumbent current policy before that
     * projection accepts an approval; Base has no independent policy to add.
     */
    protected resolveCurrentPermissionDecisionForOutstandingRequest(
        _context: PermissionRequestCoordinatorContext,
    ): PermissionResult | null {
        return null;
    }

    protected updateAgentStateBestEffort(updater: (state: AgentState) => AgentState, reason: string): void {
        updateAgentStateBestEffortShared(this.session, updater, this.getLogPrefix(), reason);
    }

    constructor(
        session: ApiSessionClient,
        opts?: {
            requestCoverage?: import('@happier-dev/agents').AgentStateRequestCoverageOptions;
            pushSender?: PermissionRequestPushSender | null;
            getAccountSettings?: (() => AccountSettings | null) | null;
            readNotificationAccountOperation?: () => SavedSecretOperationContextV1 | undefined;
            getCodingPromptBehavior?: (() => CodingPromptBehaviorV1 | null) | null;
            /** Canonical host resolution includes Artifact/plugin and workflow role layers. */
            getWorkspaceWrites?: (() => RoleWorkspaceWritesV1 | undefined) | null;
            getAccountSettingsSecretsReadKeys?: (() => ReadonlyArray<Uint8Array | null | undefined>) | null;
            onAbortRequested?: (() => void | Promise<void>) | null;
            toolTrace?: (() => ToolNormalizationSourceV3 | null) | null;
            triggerAbortCallbackOnAbortDecision?: boolean;
            mediationRecordStore?: PermissionMediationRecordStore | null;
            isMediatorPluginCurrent?: ((pluginId: string) => boolean) | null;
            isMediatorContributionCurrent?: ((mediator: Readonly<{
                pluginId: string;
                contributionLocalId: string;
            }>) => boolean) | null;
        }
    ) {
        this.session = session;
        this.getAccountSettingsSnapshotFn = typeof opts?.getAccountSettings === 'function' ? opts.getAccountSettings : (() => null);
        this.getCodingPromptBehaviorFn = opts?.getCodingPromptBehavior ?? null;
        this.getWorkspaceWrites = opts?.getWorkspaceWrites ?? null;
        const accountScope = getActiveAccountSettingsSnapshot()?.scopeKey;
        this.getAccountRoleOverrides = accountScope
            ? createActionSettingsProvider({ scopeKey: accountScope }).getAccountRoleOverrides
            : () => ({ status: 'unavailable', reason: 'source-unavailable' });
        // A remote grant is an external authorization effect. A host runtime
        // that has not supplied the registry-owned lifecycle read must not
        // continue using it after mediator state changes.
        this.isMediatorPluginCurrent = typeof opts?.isMediatorPluginCurrent === 'function'
            ? opts.isMediatorPluginCurrent
            : (() => false);
        this.isMediatorContributionCurrent = typeof opts?.isMediatorContributionCurrent === 'function'
            ? opts.isMediatorContributionCurrent
            : (() => false);
        this.requestStore = new AgentStateRequestStore({
            session,
            ...(opts && 'requestCoverage' in opts ? { requestCoverage: opts.requestCoverage } : {}),
            logPrefix: this.getLogPrefix(),
            pushSender: opts?.pushSender ?? null,
            getAccountSettings: this.getAccountSettingsSnapshotFn,
            readNotificationAccountOperation: opts?.readNotificationAccountOperation,
            getAccountSettingsSecretsReadKeys:
                typeof opts?.getAccountSettingsSecretsReadKeys === 'function'
                    ? opts.getAccountSettingsSecretsReadKeys
                    : (() => []),
        });
        this.requestCoordinator = createPermissionRequestCoordinator<PermissionResult>({
            store: this.requestStore,
            resolveAutomaticDecision: (request) => this.readSessionToolConfinement(request.toolName, request.toolInput) === 'denied'
                ? { result: { decision: 'denied' }, completedRequest: { status: 'denied', decision: 'denied' } }
                : null,
        });
        this.bindRequestStoreToSession(session);
        this.onAbortRequested = typeof opts?.onAbortRequested === 'function' ? opts.onAbortRequested : null;
        this.triggerAbortCallbackOnAbortDecision = opts?.triggerAbortCallbackOnAbortDecision ?? true;
        this.injectedMediationRecordStore = opts?.mediationRecordStore;
        this.mediationRecordStore = this.injectedMediationRecordStore
            ?? createPermissionMediationRecordStore(session);
        this.startRemoteMediationGrantHydration();
        this.toolTrace = opts?.toolTrace ?? null;
        this.setupRpcHandler();
        this.seedAllowedToolsFromAgentState();
    }

    protected getAccountSettingsSnapshot(): AccountSettings | null {
        try {
            return this.getAccountSettingsSnapshotFn();
        } catch (error) {
            logger.debug(`${this.getLogPrefix()} Failed to read account settings`, error);
            return null;
        }
    }

    protected getCodingPromptBehavior(): CodingPromptBehaviorV1 | null | undefined {
        return this.getCodingPromptBehaviorFn?.();
    }

    /**
     * Session-scoped Launch Profile identity, read from the same authority the
     * effective-prompt owner reads (`agent/runtime/session/loop/lifecycle.ts`
     * uses `session.getMetadataSnapshot()?.profileId`). Kept as a read of the
     * live session reference rather than a constructor-injected callback so a
     * post-`updateSession` swap cannot leave a stale profile behind.
     */
    protected getSessionProfileId(): string | null {
        try {
            return this.session.getMetadataSnapshot()?.profileId ?? null;
        } catch (error) {
            logger.debug(`${this.getLogPrefix()} Failed to read session profile id`, error);
            return null;
        }
    }

    /**
     * Update the session reference (used after offline reconnection swaps sessions).
     * This is critical for avoiding stale session references after onSessionSwap.
     */
    updateSession(newSession: ApiSessionClient): void {
        const pendingContexts = new Map([...this.pendingRequests.keys()].map((id) =>
            [id, this.requestCoordinator.getResponseContext(id)] as const));

        logger.debug(`${this.getLogPrefix()} Session reference updated`);
        this.session = newSession;
        if (this.injectedMediationRecordStore === undefined) {
            // A session swap changes both the bearer and encryption context;
            // retain neither a stale writer nor its decrypting key.
            this.mediationRecordStore = createPermissionMediationRecordStore(newSession);
        }
        this.startRemoteMediationGrantHydration();
        // Re-setup RPC handler with new session
        this.setupRpcHandler();
        // Prevent per-session allowlists from leaking across session references.
        // The new session snapshot will re-seed any persisted per-session approvals.
        this.allowedToolIdentifiers.clear();
        this.allowedToolIdentifiersByOwner.clear();
        this.requestStore.updateSession(newSession);
        this.bindRequestStoreToSession(newSession);
        this.seedAllowedToolsFromAgentState();

        // If we were mid-permission when the session reference swapped (offline reconnect),
        // republish still-pending items into the new agentState and re-attempt push notifications.
        for (const [id, pending] of this.pendingRequests.entries()) {
            const context = pendingContexts.get(id);
            if (!context) continue;
            if (!this.requestStore.hasOutstandingRequest(id)) {
                this.requestStore.publishRequest(context);
            } else {
                this.requestStore.notifyPermissionRequestPushBestEffort({
                    permissionId: id,
                    toolName: pending.toolName,
                    toolInput: pending.input,
                });
            }
        }
    }

    private hasPersistedRemoteMediationState(session: ApiSessionClient): boolean {
        if (typeof session.getAgentStateSnapshot !== 'function') return true;
        const snapshot = session.getAgentStateSnapshot();
        if (!snapshot) return true;
        if (snapshot.requests && typeof snapshot.requests === 'object' && !Array.isArray(snapshot.requests)) {
            for (const value of Object.values(snapshot.requests)) {
                const entry = asUnknownRecord(value);
                if (!entry) continue;
                if (Object.prototype.hasOwnProperty.call(entry, 'permissionResponseClaimV1')) return true;
                const owner = asUnknownRecord(entry.owner);
                if (owner && Object.prototype.hasOwnProperty.call(owner, 'sourceAuthority') && owner.sourceAuthority != null) {
                    return true;
                }
            }
        }
        if (snapshot.completedRequests && typeof snapshot.completedRequests === 'object' && !Array.isArray(snapshot.completedRequests)) {
            for (const value of Object.values(snapshot.completedRequests)) {
                const entry = asUnknownRecord(value);
                if (typeof entry?.remoteMediationSettlementId === 'string' && entry.remoteMediationSettlementId.length > 0) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Restores only durable remote grants. The map is empty until a complete
     * bounded scan succeeds, so a transport, envelope or currentness failure
     * can never turn into an optimistic permission allow. Ordinary sessions
     * without persisted mediation state defer this scan until first mediation demand.
     */
    private startRemoteMediationGrantHydration(): void {
        this.activeRemoteMediationGrants.clear();
        this.inertRemoteMediationRequestIdentities.clear();
        this.remoteMediationGrantHydration = null;
        if (this.mediationRecordStore && this.hasPersistedRemoteMediationState(this.session)) {
            void this.ensureRemoteMediationGrantsHydrated();
        }
    }

    private async hydrateRemoteMediationGrants(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
    }>): Promise<boolean> {
        const records: PermissionMediationStoredRecord[] = [];
        let cursor: string | null = null;
        let scanned = 0;
        while (true) {
            if (!this.isCurrentRemoteMediationLedger(params)) return false;
            const page = await params.store.list({ cursor, limit: 500 });
            if (!this.isCurrentRemoteMediationLedger(params)) return false;
            if (page.status !== 'ready') return false;
            scanned += page.records.length;
            if (scanned > SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX) return false;
            records.push(...page.records);
            if (!page.hasNext) break;
            if (!page.nextCursor || page.nextCursor === cursor) return false;
            cursor = page.nextCursor;
        }
        if (!await this.reconcileCommittedRemoteMediationClaims({ ...params, records })) return false;

        const hydrated = new Map<string, ActiveRemoteMediationGrant>();
        for (const stored of records) {
            if (!this.addRemoteMediationGrant(stored, hydrated)) return false;
        }
        if (
            this.session !== params.session
            || this.session.sessionId !== params.sessionId
            || this.mediationRecordStore !== params.store
        ) {
            return false;
        }
        this.activeRemoteMediationGrants.clear();
        for (const [identityKey, grant] of hydrated) {
            this.activeRemoteMediationGrants.set(identityKey, grant);
        }
        return true;
    }

    /**
     * A System Record can commit before the ordinary AgentState completion.
     * On restart, recover only a matching durable first-answer claim through
     * the incumbent coordinator; a record without that claim remains inert.
     */
    private async reconcileCommittedRemoteMediationClaims(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        records: readonly PermissionMediationStoredRecord[];
    }>): Promise<boolean> {
        const ledger = {
            store: params.store,
            session: params.session,
            sessionId: params.sessionId,
        } as const;
        for (const stored of params.records) {
            if (!this.isCurrentRemoteMediationLedger(ledger)) return false;
            // Historic rows ordinarily have no outstanding request. Avoid a
            // no-op AgentState mutation per retained audit row; a later race
            // can only leave the record inert, never authorize from it.
            const outstanding = this.requestStore.readOutstandingRequest(stored.identity.requestId);
            if (
                !outstanding
                || stored.identity.sessionId !== params.sessionId
                || stored.identity.turnId !== outstanding.turnId
            ) continue;

            const prepared = this.prepareMediatedPermissionRecovery(stored);
            if (!prepared) return false;
            const outcome = stored.kind === 'remote_grant.v1' && stored.record.revoked
                ? null
                : this.resolveRemoteMediationRecordOutcome(
                    stored,
                    prepared.input,
                    prepared.mediator,
                    'alreadyApplied',
                );
            if (outcome?.status === 'rejected') return false;

            const reconciled = await this.requestCoordinator.withResponseClaim(
                stored.identity.requestId,
                async () => {
                    const claim = await this.requestCoordinator.rejoinResponseClaim({
                        requestId: stored.identity.requestId,
                        claim: prepared.claim,
                    });
                    if (claim.status === 'unclaimed' || claim.status === 'not_pending') {
                        this.inertRemoteMediationRequestIdentities.add(
                            mediationRecordIdentityKey(stored.identity),
                        );
                        return true;
                    }
                    if (claim.status !== 'rejoined') return false;

                    if (stored.kind === 'remote_grant.v1' && stored.record.revoked) {
                        const settlement = await this.settleMediatedPermissionNonAuthorizing({
                            requestId: stored.identity.requestId,
                            settlementId: stored.record.settlementId,
                            nativeChoice: stored.record.nativeChoice,
                        });
                        return settlement !== 'unavailable';
                    }
                    if (!outcome) return false;

                    const rejection = await this.replayRemoteMediationCompletionIfPending({
                        stored,
                        input: prepared.input,
                        mediator: prepared.mediator,
                        outcome,
                        ...ledger,
                        mustComplete: true,
                        skipRemoteMediationGrantHydration: true,
                        deferRemoteMediationGrantActivation: true,
                        onGrantNeutralized: () => undefined,
                    });
                    return !rejection || rejection.code !== 'mediationStateUnavailable';
                },
            );
            if (!reconciled || !this.isCurrentRemoteMediationLedger(ledger)) return false;
        }
        return true;
    }

    private prepareMediatedPermissionRecovery(
        stored: PermissionMediationStoredRecord,
    ): PreparedMediatedPermissionResponse | null {
        const parsed = stored.kind === 'remote_grant.v1'
            ? createStoredReadSchema(SessionPermissionRemoteGrantRecordV1Schema).safeParse(stored.record)
            : createStoredReadSchema(SessionPermissionRemoteSettlementRecordV1Schema).safeParse(stored.record);
        if (!parsed.success) return null;
        const record = parsed.data;
        return this.prepareMediatedPermissionResponse({
            input: {
                sessionId: stored.identity.sessionId,
                turnId: stored.identity.turnId,
                requestId: stored.identity.requestId,
                sourceRef: record.sourceAuthority.sourceRef,
                sourceRevisionOrEpoch: record.sourceAuthority.sourceRevisionOrEpoch,
                idempotencyKey: record.idempotencyKey,
                actor: {
                    namespace: record.actor.namespace,
                    principalId: record.actor.principalId,
                },
                decision: record.decision,
                scope: record.requestedScope,
                ...(record.nativeChoice ? { nativeChoice: record.nativeChoice } : {}),
            },
            mediator: record.actor.assertedBy,
        }, stored);
    }

    private addRemoteMediationGrant(
        stored: PermissionMediationStoredRecord,
        destination: Map<string, ActiveRemoteMediationGrant>,
    ): boolean {
        if (stored.kind !== 'remote_grant.v1') return true;
        const parsed = createStoredReadSchema(SessionPermissionRemoteGrantRecordV1Schema).safeParse(stored.record);
        if (!parsed.success) return false;
        if (parsed.data.revoked) return true;
        // The System Record is the remote first-answer claim, not an active
        // permission grant by itself. Activation has one ordinary completion
        // owner: the matching AgentState terminal projection.
        if (!this.hasOrdinaryRemoteMediationGrantCompletion(parsed.data)) return true;
        const identityKey = mediationRecordIdentityKey(stored.identity);
        if (!destination.has(identityKey) && destination.size >= SESSION_REMOTE_PERMISSION_ACTIVE_GRANTS_MAX) {
            return false;
        }
        destination.set(identityKey, {
            identity: stored.identity,
            kind: 'remote_grant.v1',
            record: parsed.data,
            revision: stored.revision,
        });
        return true;
    }

    private hasOrdinaryRemoteMediationGrantCompletion(
        record: SessionPermissionRemoteGrantRecordV1,
    ): boolean {
        const completed = this.session.getAgentStateSnapshot?.()?.completedRequests?.[record.requestId];
        const entry = asUnknownRecord(completed);
        return TurnIdSchema.safeParse(entry?.turnId).success
            && entry?.turnId === record.turnId
            && entry?.status === 'approved'
            && entry.remoteMediationSettlementId === record.settlementId;
    }

    private async ensureRemoteMediationGrantsHydrated(): Promise<boolean> {
        if (this.remoteMediationGrantHydration === null) {
            const store = this.mediationRecordStore;
            if (!store) return false;
            const session = this.session;
            const attempt = this.hydrateRemoteMediationGrants({ store, session, sessionId: session.sessionId })
                .catch(() => {
                    logger.debug(`${this.getLogPrefix()} Remote mediation grant hydration unavailable`);
                    return false;
                })
                .then(hydrated => {
                    if (!hydrated && this.remoteMediationGrantHydration === attempt) {
                        this.remoteMediationGrantHydration = null;
                    }
                    return hydrated;
                });
            this.remoteMediationGrantHydration = attempt;
        }
        return await this.remoteMediationGrantHydration;
    }

    private isCurrentRemoteMediationLedger(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
    }>): boolean {
        return this.session === params.session
            && this.session.sessionId === params.sessionId
            && this.mediationRecordStore === params.store;
    }

    private async withRemoteMediationLedgerMutation<T>(
        work: () => Promise<T>,
    ): Promise<T> {
        const previous = this.remoteMediationLedgerMutation;
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.remoteMediationLedgerMutation = previous.then(() => held, () => held);
        await previous.catch(() => undefined);
        try {
            return await work();
        } finally {
            release();
        }
    }

    private async listCurrentRemoteMediationLedger(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        signal?: AbortSignal;
    }>): Promise<readonly PermissionMediationStoredRecord[] | null> {
        const records: PermissionMediationStoredRecord[] = [];
        let cursor: string | null = null;
        while (true) {
            if (params.signal?.aborted || !this.isCurrentRemoteMediationLedger(params)) return null;
            const remaining = SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX - records.length;
            if (remaining <= 0) return null;
            const page = await params.store.list({
                cursor,
                limit: Math.min(500, remaining),
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if (
                page.status !== 'ready'
                || params.signal?.aborted
                || !this.isCurrentRemoteMediationLedger(params)
                || records.length + page.records.length > SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX
            ) {
                return null;
            }
            records.push(...page.records);
            if (!page.hasNext) return records;
            // A next page after the 1,024th row proves the ledger exceeds its
            // bounded retention budget; never create into an unsafe ledger.
            if (
                records.length >= SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX
                || !page.nextCursor
                || page.nextCursor === cursor
            ) {
                return null;
            }
            cursor = page.nextCursor;
        }
    }

    private reconcileActiveRemoteMediationGrantsFromLedger(
        records: readonly PermissionMediationStoredRecord[],
        params: Readonly<{
            store: PermissionMediationRecordStore;
            session: ApiSessionClient;
            sessionId: string;
        }>,
    ): boolean {
        const active = new Map<string, ActiveRemoteMediationGrant>();
        for (const stored of records) {
            if (!this.addRemoteMediationGrant(stored, active)) return false;
        }
        if (!this.isCurrentRemoteMediationLedger(params)) return false;
        this.activeRemoteMediationGrants.clear();
        for (const [identityKey, grant] of active) {
            this.activeRemoteMediationGrants.set(identityKey, grant);
        }
        return true;
    }

    private oldestInactiveRemoteMediationRecord(
        records: readonly PermissionMediationStoredRecord[],
    ): PermissionMediationStoredRecord | null {
        const inactive = records.filter((stored) => (
            stored.kind !== 'remote_grant.v1' || stored.record.revoked
        ));
        if (inactive.length === 0) return null;
        inactive.sort((left, right) => {
            const createdAtDifference = left.record.createdAtMs - right.record.createdAtMs;
            if (createdAtDifference !== 0) return createdAtDifference;
            const settlementIdDifference = left.record.settlementId.localeCompare(right.record.settlementId);
            if (settlementIdDifference !== 0) return settlementIdDifference;
            return left.identity.turnId.localeCompare(right.identity.turnId)
                || left.identity.requestId.localeCompare(right.identity.requestId);
        });
        return inactive[0] ?? null;
    }

    private async admitRemoteMediationLedgerWrite(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        recordWrite: PermissionMediationRecordWrite;
        signal?: AbortSignal;
    }>): Promise<RemoteMediationLedgerAdmission> {
        if (
            params.signal?.aborted
            || !this.isCurrentRemoteMediationLedger(params)
            || !await this.ensureRemoteMediationGrantsHydrated()
            || !this.isCurrentRemoteMediationLedger(params)
        ) {
            return { status: 'unavailable' };
        }

        // One conflict gets a fresh, complete selection. A second conflict is
        // unsafe to guess through, so callers fail closed and leave the
        // request pending for a later retry.
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const records = await this.listCurrentRemoteMediationLedger(params);
            if (!records || !this.reconcileActiveRemoteMediationGrantsFromLedger(records, params)) {
                return { status: 'unavailable' };
            }
            if (
                params.recordWrite.kind === 'remote_grant.v1'
                && this.activeRemoteMediationGrants.size >= SESSION_REMOTE_PERMISSION_ACTIVE_GRANTS_MAX
            ) {
                return { status: 'sessionGrantCapacityExceeded' };
            }
            if (records.length < SESSION_REMOTE_PERMISSION_MEDIATION_ROWS_MAX) {
                return { status: 'ready' };
            }
            const oldestInactive = this.oldestInactiveRemoteMediationRecord(records);
            if (!oldestInactive) return { status: 'unavailable' };
            const pruned = await params.store.pruneInactive({
                identity: oldestInactive.identity,
                expectedRevision: oldestInactive.revision,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if (
                params.signal?.aborted
                || !this.isCurrentRemoteMediationLedger(params)
                || pruned.status === 'unavailable'
            ) {
                return { status: 'unavailable' };
            }
            if (pruned.status === 'pruned') return { status: 'ready' };
        }
        return { status: 'unavailable' };
    }

    /**
     * A remote session grant is bounded to the exact admitted causal source,
     * its revision and ceiling, and to one exact tool identifier. It never
     * consults or modifies the present-user `allowedTools` path.
     */
    protected isAllowedByRemoteMediationGrant(
        toolName: string,
        input: unknown,
        sourceAuthority: SessionPermissionSourceAuthorityV1 | undefined,
    ): boolean {
        if (!sourceAuthority) return false;
        const sessionId = this.session.sessionId;
        try {
            if (this.isMediatorPluginCurrent(sourceAuthority.mediatorPluginId) !== true) return false;
        } catch (error) {
            logger.debug(`${this.getLogPrefix()} Failed to resolve remote mediator currentness`, error);
            return false;
        }
        const identifier = makeToolIdentifier(toolName, input);
        if (identifier === null) return false;
        for (const grant of this.activeRemoteMediationGrants.values()) {
            if (grant.identity.sessionId !== sessionId) continue;
            const record = grant.record;
            try {
                if (this.isMediatorContributionCurrent(record.actor.assertedBy) !== true) continue;
            } catch (error) {
                logger.debug(`${this.getLogPrefix()} Failed to resolve remote mediator contribution currentness`, error);
                continue;
            }
            if (
                record.revoked
                || record.effect.kind !== 'sessionGrant'
                || record.effect.rule.kind !== 'exactTool'
                || record.effect.rule.identifier !== identifier
                || !remoteMediationSourceAuthoritiesEqual(record.sourceAuthority, sourceAuthority)
            ) {
                continue;
            }
            return true;
        }
        return false;
    }

    private bindRequestStoreToSession(session: ApiSessionClient): void {
        const binder = (session as AgentStateRequestStoreBindableSession).bindAgentStateRequestStore;
        binder?.call(session, this.requestStore);
        session.bindPendingNativeAnswerHandler?.((answer, params) => this.applyPendingNativeAnswer(answer, params));
        this.releaseQuestionManagerChanged?.();
        this.releaseQuestionManagerChanged = session.subscribeQuestionManagerChanged?.(async previousManagerSessionId => {
            const pending = this.requestStore.listOutstandingRequests().flatMap(request => {
                const { currentHandler } = request;
                return isSessionQuestionManagerHandlerV1(currentHandler)
                    && request.questionV1?.lasting === false && isAgentStructuredQuestionRequest(request)
                    ? [{ request, currentHandler }] : [];
            });
            if (pending.length === 0) return;
            const resolveHandler = await readQuestionManagerMove({ sessionId: session.sessionId, previousManagerSessionId,
                readSession: id => session.readQuestionSessionSnapshot(id) });
            if (!resolveHandler || this.session !== session) return;
            for (const { request, currentHandler: expectedHandler } of pending) {
                const currentHandler = await resolveHandler(expectedHandler.sessionId, {
                    questionV1: request.questionV1, questionKind: request.questionKind, isSecret: asksForSecret(request),
                });
                if (!currentHandler) continue;
                await this.requestCoordinator.withResponseClaim(request.requestId, async () => {
                    if (this.session !== session) return;
                    await this.requestCoordinator.changeQuestionHandler({ requestId: request.requestId,
                        expectedCreatedAt: request.createdAt, expectedHandler, currentHandler });
                });
            }
        });
        this.releaseQuestionManagerOffline?.();
        this.releaseQuestionManagerOffline = session.subscribeQuestionManagerOffline?.(async managerSessionId => {
            const pending = this.requestStore.listOutstandingRequests().filter(request =>
                isSessionQuestionManagerHandlerV1(request.currentHandler) && request.currentHandler.sessionId === managerSessionId
                && request.questionV1?.lasting === false && isAgentStructuredQuestionRequest(request));
            if (pending.length === 0) return;
            const currentHandler = await resolveOfflineQuestionHandler({ managerSessionId,
                readSession: id => session.readQuestionSessionSnapshot(id) });
            if (!currentHandler || this.session !== session) return;
            for (const request of pending) {
                await this.requestCoordinator.withResponseClaim(request.requestId, async () => {
                    if (this.session !== session) return;
                    await this.requestCoordinator.changeQuestionHandler({ requestId: request.requestId,
                        expectedCreatedAt: request.createdAt, expectedHandler: { kind: 'session', sessionId: managerSessionId },
                        currentHandler });
                });
            }
        });
    }

    private seedAllowedToolsFromAgentState(): void {
        try {
            const snapshot = this.session.getAgentStateSnapshot?.() ?? null;
            const completed = snapshot?.completedRequests;
            if (!completed) return;
            const completedRecord = completed && typeof completed === 'object' && !Array.isArray(completed)
                ? completed as Record<string, unknown>
                : null;
            if (!completedRecord) return;

            const metadata = this.session.getMetadataSnapshot?.();
            const currentModeVersion = (metadata && readAcpSessionModeIntentFromMetadata(metadata)?.updatedAt) ?? null;
            for (const value of Object.values(completedRecord)) {
                if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
                const entry = value as Record<string, unknown>;
                if (entry.status !== 'approved') continue;
                if (entry.source === HAPPIER_ACTION_REQUEST_SOURCE) continue;
                // Answered from a chat: its remote grant holds it, for that chat and until it is revoked.
                if (entry.remoteMediationSettlementId) continue;

                const toolName = typeof entry.tool === 'string' ? entry.tool : '';
                if (!toolName) continue;
                const decision = entry.decision === 'approved'
                    || entry.decision === 'approved_for_session'
                    || entry.decision === 'approved_execpolicy_amendment'
                    || entry.decision === 'denied'
                    || entry.decision === 'abort'
                    ? entry.decision
                    : undefined;
                const replayedResponse: PermissionResponse = {
                    id: 'completed-request-replay',
                    approved: true,
                    ...(decision ? { decision } : {}),
                    ...(Array.isArray(entry.allowedTools) ? { allowedTools: entry.allowedTools } : {}),
                    ...(Array.isArray(entry.allowTools) ? { allowTools: entry.allowTools } : {}),
                    ...(typeof entry.updatedPermissions !== 'undefined'
                        ? { updatedPermissions: entry.updatedPermissions }
                        : {}),
                    ...(entry.execPolicyAmendment && typeof entry.execPolicyAmendment === 'object'
                        ? { execPolicyAmendment: entry.execPolicyAmendment as PermissionResponse['execPolicyAmendment'] }
                        : {}),
                };
                // An answer the Agent offered names its own extent, which only the same offer can match.
                const offeredAnswer = resolveNativePermissionChoice(entry.nativeChoices, entry.nativeChoice);
                if (!offeredAnswer && !isPermissionResponseAuthorityValid({
                    response: replayedResponse,
                    context: {
                        toolName,
                        toolInput: entry.arguments,
                        ...(typeof entry.source === 'string' ? { source: entry.source } : {}),
                    },
                })) {
                    continue;
                }

                const storedVersion = entry.nativeSessionGrantModeVersion;
                const modeVersion = storedVersion === undefined ? undefined
                    : typeof storedVersion === 'number' && Number.isFinite(storedVersion) ? storedVersion : null;
                applyCompletedRequestApprovalsToAllowlist(
                    this.recordSessionToolApprovals(entry.owner, modeVersion, currentModeVersion), entry);
            }
        } catch (error) {
            logger.debug(`${this.getLogPrefix()} Failed to seed allowlist from agentState`, error);
        }
    }

    private buildPermissionResult(response: PermissionResponse, context?: PermissionRequestCoordinatorContext | null): PermissionResult {
        if (response.nativeChoice && response.decision) {
            return nativePermissionResult({ ...response, decision: response.decision });
        }
        if (response.approved) {
            const wantsExecpolicyAmendment =
                response.decision === 'approved_execpolicy_amendment' && Boolean(response.execPolicyAmendment?.command?.length);

            if (wantsExecpolicyAmendment) {
                return {
                    decision: 'approved_execpolicy_amendment',
                    execPolicyAmendment: response.execPolicyAmendment,
                };
            }

            if (response.decision === 'approved_for_session') {
                return { decision: 'approved_for_session' };
            }

            return { decision: 'approved' };
        }

        const dismissesQuestion = response.decision === undefined && context && isAgentStructuredQuestionRequest(context);
        return { decision: response.decision === 'denied' || dismissesQuestion ? 'denied' : 'abort' };
    }

    private buildCompletedRequestForResponse(
        response: PermissionResponse,
        result: PermissionResult,
        responseAllowedTools: readonly string[] | undefined,
        updatedPermissions: unknown,
        requestSource: Readonly<{ toolName: string; input: unknown }>,
        permissionDecisionActorV1?: import('@happier-dev/protocol/sessions/permissions/v1').SessionPermissionDecisionActorV1,
        remoteMediationSettlementId?: string,
    ): PermissionRequestCoordinatorCompletedRequest {
        const wantsDerivedAllowTools =
            response.approved
            && !Array.isArray(responseAllowedTools)
            && result.decision === 'approved_for_session';
        const derivedAllowTools = Array.isArray(responseAllowedTools)
            ? responseAllowedTools
            : (wantsDerivedAllowTools ? [makeToolIdentifier(requestSource.toolName, requestSource.input)].filter(identifier => identifier !== null) : undefined);

        const reason = result.storedRefusalReason
            ?? (permissionDecisionActorV1?.kind === 'automation' ? response.reason : undefined);
        const nativePlanAnswerFeedback = !response.approved && !response.nativeChoice
            && permissionDecisionActorV1?.kind !== 'automation' && isNativePlanExit(requestSource.toolName)
            ? response.reason : undefined;

        return {
            status: response.approved ? 'approved' : 'denied',
            decision: result.decision,
            ...(reason ? { reason } : {}),
            ...(nativePlanAnswerFeedback !== undefined ? { nativePlanAnswerFeedback } : {}),
            ...(response.mode !== undefined ? { mode: response.mode } : {}),
            ...(typeof derivedAllowTools !== 'undefined' ? { allowedTools: derivedAllowTools } : {}),
            ...(typeof updatedPermissions !== 'undefined' ? { updatedPermissions } : {}),
            ...(permissionDecisionActorV1 ? {
                extraCompletedFields: {
                    permissionDecisionActorV1,
                    ...(response.nativeChoice ? { nativeChoice: response.nativeChoice } : {}),
                    ...(response.answeringClientCategory ? { answeringClientCategory: response.answeringClientCategory } : {}),
                },
            } : remoteMediationSettlementId ? {
                // The encrypted, host-owned System Record is the sole place
                // that carries the asserted external person. AgentState keeps
                // only this non-authorizing correlation pointer.
                extraCompletedFields: { remoteMediationSettlementId, ...(response.nativeChoice ? { nativeChoice: response.nativeChoice } : {}) },
            } : response.nativeChoice ? { extraCompletedFields: { nativeChoice: response.nativeChoice } } : {}),
        };
    }

    private applyPermissionResponseAnswers(response: PermissionResponse, result: PermissionResult): boolean {
        if (!response.approved) return true;
        if (response.answerDetails !== undefined) result.answerDetails = response.answerDetails;
        if (typeof response.answers === 'undefined') return true;

        const answersRaw = response.answers;
        if (!answersRaw || typeof answersRaw !== 'object' || Array.isArray(answersRaw)) return false;

        const structured = StructuredQuestionAnswersV1Schema.safeParse(answersRaw);
        if (structured.success) {
            result.answers = structured.data;
            return true;
        }

        // Compatibility reader for UI/action clients through the released 0.2.2 preview,
        // which wrote question -> scalar answer. Remove after that preview is outside the
        // supported mixed-version window and stored/in-flight requests cannot carry it.
        const normalized = Object.create(null) as Record<string, readonly string[]>;
        for (const [key, value] of Object.entries(answersRaw)) {
            if (!key || typeof value !== 'string') return false;
            normalized[key] = [value];
        }

        result.answers = normalized;
        return true;
    }

    private applyPermissionResponseSideEffects(params: Readonly<{
        response: PermissionResponse;
        result: PermissionResult;
        responseAllowedTools: readonly string[] | undefined;
        updatedPermissions: unknown;
        requestSource: Readonly<{ toolName: string; input: unknown }>;
        owner?: PermissionRequestOwner;
        /** Answered from a chat: only its remote grant holds it, for that chat and until it is revoked. */
        answeredFromChat: boolean;
        nativeSessionGrantModeVersion?: number | null;
        debugMessage: string;
    }>): void {
        const { response, result, responseAllowedTools, updatedPermissions, requestSource } = params;
        if (response.approved && !params.answeredFromChat) {
            recordApprovedPermissionAnswer(this.recordSessionToolApprovals(params.owner, params.nativeSessionGrantModeVersion), {
                ...requestSource, decision: result.decision, allowedTools: responseAllowedTools, updatedPermissions,
            });
        }

        const toolTraceSource = this.toolTrace?.();
        if (toolTraceSource) {
            recordToolTraceEvent({
                direction: 'inbound',
                sessionId: this.session.sessionId,
                source: toolTraceSource,
                kind: 'permission-response',
                payload: {
                    type: 'permission-response',
                    permissionId: response.id,
                    approved: response.approved,
                    decision: result.decision,
                },
            });
        }

        if (result.decision === 'abort' && this.triggerAbortCallbackOnAbortDecision
            // The offered native choice applies to the retained Run; this callback stops the foreground Session.
            && !(result.nativeChoice && readRunScopedExecutionPermissionRequestIdentity(response.id))) {
            try {
                const cb = this.onAbortRequested;
                if (cb) {
                    Promise.resolve(cb()).catch((error) => {
                        logger.debug(`${this.getLogPrefix()} onAbortRequested failed (non-fatal)`, error);
                    });
                }
            } catch (error) {
                logger.debug(`${this.getLogPrefix()} onAbortRequested threw (non-fatal)`, error);
            }
        }

        logger.debug(`${this.getLogPrefix()} ${params.debugMessage}`);
    }

    private async raiseNeedsYouQuestion(input: unknown, context?: RpcHandlerContext) {
        const parsed = SessionNeedsYouRaiseInputV1Schema.safeParse(input);
        if (!parsed.success) return { ok: false, errorCode: 'question_input_invalid' } as const;
        const origin = context?.sessionActionOrigin;
        if (origin?.caller.kind !== 'session' || origin.caller.sessionId !== this.session.sessionId
            || (parsed.data.sessionId !== undefined && parsed.data.sessionId !== this.session.sessionId)) {
            return { ok: false, errorCode: 'question_author_forbidden' } as const;
        }
        const data = parsed.data;
        if ('withdraw' in data) {
            return this.requestCoordinator.withResponseClaim(data.requestId, async () => {
                const request = this.requestStore.readOutstandingRequest(data.requestId);
                if (!request || !isAgentStructuredQuestionRequest(request)) {
                    return { ok: false, errorCode: 'permission_request_not_found', requestId: data.requestId } as const;
                }
                const withdrawn = await this.requestStore.completeRequest({ requestId: data.requestId,
                    status: 'canceled', decision: 'abort', reason: data.withdraw });
                if (withdrawn) {
                    this.requestCoordinator.cancelRequest(data.requestId, data.withdraw);
                    if (request.questionV1?.mode === 'wait' && request.turnId) {
                        await this.session.enqueueSessionTurnMutation({
                            v: 1, sessionId: this.session.sessionId, turnId: request.turnId,
                            action: 'cancel', reason: 'question_withdrawn', observedAt: Date.now(), mutationId: randomUUID(),
                        });
                    }
                }
                return withdrawn
                    ? { ok: true, requestId: data.requestId, withdrawn: true } as const
                    : { ok: false, errorCode: 'permission_request_not_found', requestId: data.requestId } as const;
            });
        }
        if (context?.signal.aborted) return { ok: false, errorCode: 'question_author_cancelled' } as const;
        if (data.mode === 'wait') {
            const snapshot = this.session.getServerFeaturesSnapshot?.();
            const wireVersion = snapshot?.status === 'ready'
                ? snapshot.features.capabilities.accountStoredContentCompatibility?.currentProtocolVersion : undefined;
            // This is wire admission, not a feature toggle: older strict Homes
            // cannot persist the wait mutation after the native turn has ended.
            if (typeof this.session.prepareQuestionTurnYield !== 'function'
                || wireVersion === undefined || wireVersion < ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION) {
                return { ok: false, errorCode: 'question_turn_yield_unavailable' } as const;
            }
        }
        // Reuse the admitted Action identity rather than minting a second retry identity.
        const requestId = origin.requestId;
        return this.requestCoordinator.withResponseClaim(requestId, async () => {
            const existing = this.requestStore.readOutstandingRequest(requestId);
            const completed = this.session.getAgentStateSnapshot?.()?.completedRequests?.[requestId];
            if (existing || completed) {
                const prior = existing ?? completed!;
                if (prior.source !== SESSION_NEEDS_YOU_REQUEST_SOURCE) {
                    return { ok: false, errorCode: 'question_request_conflict', requestId } as const;
                }
                if (existing?.questionV1?.mode === 'wait' && !existing.deferred) {
                    const yieldTurn = existing.turnId && this.session.prepareQuestionTurnYield?.(existing.turnId);
                    if (!yieldTurn || !await yieldTurn()) {
                        return { ok: false, errorCode: 'question_turn_yield_unavailable', requestId } as const;
                    }
                }
                return { ok: true, requestId, mode: prior.questionV1?.mode ?? data.mode } as const;
            }
            const ownerAccountId = data.task && (data.task.ownerAccountId
                ?? await Promise.resolve(this.session.getAuthenticatedAccountId?.()).catch(() => null));
            if (data.task && !ownerAccountId) return { ok: false, errorCode: 'question_task_owner_unavailable' } as const;
            const proposal = data.proposal && await context?.readAnswerConsentProposal?.(data.proposal, context.signal);
            if (data.proposal && !proposal) return { ok: false, errorCode: 'question_proposal_unavailable' } as const;
            const questionV1: SessionQuestionContextV1 = { mode: data.mode, type: data.type,
                lasting: data.proposal !== undefined || data.lasting === true, ...(data.assumption === undefined ? {} : { assumption: data.assumption }),
                ...(data.recommendation === undefined ? {} : { recommendation: data.recommendation }),
                ...(proposal ? { proposal } : {}),
                ...(data.reason === undefined ? {} : { reason: data.reason }) };
            return this.withPendingRequestPreparation({ requestId, toolName: 'AskUserQuestion', input: data,
                signal: context?.signal }, async (assertCurrent) => {
                const form = normalizeInteractionTransientQuestionsV1({ kind: 'questions',
                    questions: data.questions, ...(data.title === undefined ? {} : { title: data.title }) });
                const currentHandler = typeof this.session.readQuestionSessionSnapshot === 'function'
                    ? await resolveInitialQuestionHandler({ sessionId: this.session.sessionId, questionV1, questionKind: data.questionKind,
                        isSecret: hasSecretAgentRequestQuestion(form.questions),
                        readSession: sessionId => this.session.readQuestionSessionSnapshot(sessionId) })
                    : { kind: 'person' as const };
                assertCurrent();
                const yieldTurn = data.mode === 'wait'
                    ? this.session.prepareQuestionTurnYield?.(origin.sourceTurnId, { requestId, input: data }) : null;
                if (data.mode === 'wait' && !yieldTurn) {
                    return { ok: false, errorCode: 'question_turn_yield_unavailable' } as const;
                }
                await this.requestStore.publishRequestAndWait({ requestId, toolName: 'AskUserQuestion',
                    toolInput: toStructuredQuestionPermissionInput({ ...form,
                        ...(data.task && ownerAccountId ? { task: { taskId: data.task.taskId, ownerAccountId } } : {}),
                        ...(data.projectSecret ? { projectSecret: data.projectSecret } : {}) }), createdAt: Date.now(),
                    turnId: origin.sourceTurnId, kind: 'user_action', source: SESSION_NEEDS_YOU_REQUEST_SOURCE,
                    questionV1, questionKind: data.questionKind, currentHandler,
                    responseTarget: { kind: 'session_question_answer', sessionId: this.session.sessionId, sourceTurnId: origin.sourceTurnId,
                        ...(origin.sourceInputId ? { sourceInputId: origin.sourceInputId } : {}),
                        ...(origin.actionRequestAttributionV1 ? { actionRequestAttributionV1: origin.actionRequestAttributionV1 } : {}) },
                });
                assertCurrent();
                this.pendingRequests.delete(requestId);
                if (yieldTurn && !await yieldTurn()) {
                    // The durable question remains recoverable; never claim a turn ended when it did not.
                    return { ok: false, errorCode: 'question_turn_yield_unavailable', requestId } as const;
                }
                return { ok: true, requestId, mode: data.mode } as const;
            });
        });
    }

    private async offerSessionPlan(input: unknown, context?: RpcHandlerContext) {
        const parsed = SessionPlanOfferInputV1Schema.safeParse(input);
        if (!parsed.success) return { ok: false, errorCode: 'plan_offer_input_invalid' } as const;
        const origin = context?.sessionActionOrigin;
        const session = this.session;
        if (origin?.caller.kind !== 'session' || origin.caller.sessionId !== session.sessionId
            || (parsed.data.sessionId !== undefined && parsed.data.sessionId !== session.sessionId)) {
            return { ok: false, errorCode: 'plan_offer_author_forbidden' } as const;
        }

        const { mode, plan, begunParts } = parsed.data;
        if (mode === 'wait') {
            const features = session.getServerFeaturesSnapshot?.();
            const wireVersion = features?.status === 'ready'
                ? features.features.capabilities.accountStoredContentCompatibility?.currentProtocolVersion : undefined;
            if (wireVersion === undefined || wireVersion < ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION) {
                return { ok: false, errorCode: 'plan_offer_turn_yield_unavailable' } as const;
            }
        }

        return await this.requestCoordinator.withResponseClaim(SESSION_PLAN_OFFER_ACTION_ID_V1, async () => {
            if (context?.signal.aborted || this.session !== session) {
                return { ok: false, errorCode: 'plan_offer_author_cancelled' } as const;
            }
            const offerId = origin.requestId;
            const state = session.getAgentStateSnapshot();
            const previous = state?.waitingSessionPlanOfferV1;
            const waiting = hasWaitingSessionPlanOffer(state, session.getMetadataSnapshot());
            if (previous?.offer.offerId === offerId && (!waiting || previous.offer.status !== 'waiting')) return { offerId };
            if (mode === 'continue' && waiting) {
                return { ok: false, errorCode: 'plan_offer_waiting_for_answer' } as const;
            }
            const yieldTurn = mode === 'wait' ? session.prepareQuestionTurnYield?.(origin.sourceTurnId) : undefined;
            if (mode === 'wait' && !yieldTurn) return { ok: false, errorCode: 'plan_offer_turn_yield_unavailable' } as const;
            if (previous?.offer.offerId !== offerId) {
                if (plan.trackerDestination) {
                    const readDestination = context?.readPlanTrackerDestination;
                    const errorCode = readDestination && context
                        ? await readDestination(plan.trackerDestination, context.signal) : 'taskSourceUnavailable';
                    if (context?.signal.aborted || this.session !== session) return { ok: false, errorCode: 'plan_offer_author_cancelled' } as const;
                    if (errorCode) return { ok: false, errorCode } as const;
                }
                const hold = mode === 'wait' ? await this.enterOfferedPlanHold(session, waiting ? previous?.hold : undefined) : null;
                const ongoing = waiting || previous?.offer.status === 'continuing' || previous?.offer.status === 'changed';
                const earlier = ongoing ? previous?.offer : undefined;
                const taskIds = new Set(plan.tasks?.map(task => task.id));
                const carried = earlier?.begunParts?.map(part =>
                    part.taskId && !taskIds.has(part.taskId) ? { title: part.title } : part,
                );
                const reportedParts = begunParts ?? carried ?? (mode === 'continue' ? [] : undefined);
                await this.requestStore.publishSessionPlanOffer({
                    offer: {
                        mode, plan, offerId, held: hold !== null, status: mode === 'wait' ? 'waiting' : 'continuing',
                        ...(reportedParts ? { begunParts: reportedParts } : {}),
                    },
                    createdAt: Date.now(),
                    ...(hold ? { hold: hold.hold } : {}),
                    ...(yieldTurn ? { responseTarget: {
                        sourceTurnId: origin.sourceTurnId,
                        ...(origin.sourceInputId ? { sourceInputId: origin.sourceInputId } : {}),
                    } } : {}),
                }, { revisionOf: earlier, signal: context?.signal });
                const previousTurn = previous?.responseTarget?.sourceTurnId;
                if (previousTurn && previousTurn !== origin.sourceTurnId) {
                    await session.clearQuestionWaitTurn?.([previousTurn], 'complete');
                }
            }
            if (yieldTurn && !await yieldTurn()) return { ok: false, errorCode: 'plan_offer_turn_yield_unavailable', offerId } as const;
            return { offerId };
        });
    }

    private async enterOfferedPlanHold(session: ApiSessionClient, carried?: WaitingSessionPlanOfferV1['hold']) {
        const currentMode = readAcpSessionModeIntentFromMetadata(session.getMetadataSnapshot() ?? {});
        if (carried) {
            return { hold: carried, deferredToNextTurn: false };
        }
        const runtime: RunnerMcpSessionWithContext<ApiSessionClient> = session;
        const modeId = readSessionPlanModeId(runtime);
        if (!modeId) return null;
        if (currentMode?.modeId === modeId) {
            return { hold: { modeId, updatedAt: currentMode.updatedAt, personOwned: true as const }, deferredToNextTurn: false };
        }
        return await enterSessionPlanConfinement(runtime, modeId, false);
    }

    private async respondToSessionPlanOffer(input: unknown, context?: RpcHandlerContext) {
        if (!context?.actingAccountId) {
            return { ok: false, errorCode: 'plan_offer_response_forbidden' } as const;
        }
        const parsed = SessionPlanOfferResponseV1Schema.safeParse(input);
        if (!parsed.success) return { ok: false, errorCode: 'plan_offer_response_invalid' } as const;
        const session = this.session;
        return await this.requestCoordinator.withResponseClaim(SESSION_PLAN_OFFER_ACTION_ID_V1, async () => {
            if (context.signal.aborted || this.session !== session) {
                return { ok: false, errorCode: 'plan_offer_response_cancelled' } as const;
            }
            const current = session.getAgentStateSnapshot()?.waitingSessionPlanOfferV1;
            const { decision, offerId, responseId } = parsed.data;
            const currentStatus = current?.offer.status;
            const open = currentStatus === 'waiting' || currentStatus === 'continuing';
            if (!current || current.offer.offerId !== offerId || (!open && !(currentStatus === 'changed' && decision === 'decline'))) {
                if (decision !== 'start' && decision !== 'change' && decision !== 'check_start') {
                    return { ok: false, errorCode: 'plan_offer_stale' } as const;
                }
                // Read the same settlement the transcript exposes, including for a lost answer.
                const answer = current?.offer.offerId === offerId ? current.offer
                    : await this.readSessionPlanOffer(session, offerId, context.signal);
                return { ok: false, errorCode: 'plan_offer_stale', ...(answer && {
                    details: { status: answer.status, ...(answer.responseId ? { responseId: answer.responseId } : {}) },
                }) } as const;
            }
            const authorization = context.authorization;
            if (current.offer.plan.sharedWorkflow && (decision === 'start' || decision === 'check_start')
                && (authorization?.kind !== 'session.write' || authorization.authority !== 'sessionOwner')) {
                return { ok: false, errorCode: 'plan_offer_response_forbidden' } as const;
            }
            if (decision === 'check_start') return { ok: true } as const;
            if (decision === 'wait') {
                if (currentStatus === 'waiting') return { ok: true } as const;
                const hold = await this.enterOfferedPlanHold(session);
                if (!await this.requestStore.updateSessionPlanOffer(current, {
                    ...current,
                    offer: { ...current.offer, mode: 'wait', held: Boolean(hold && !hold.deferredToNextTurn), status: 'waiting' },
                    ...(hold ? { hold: hold.hold } : {}),
                })) return { ok: false, errorCode: 'plan_offer_stale' } as const;
                return { ok: true } as const;
            }
            const status = decision === 'start' ? 'started' : decision === 'change' ? 'changed' : 'declined';
            const canReleasePersonMode = status === 'started' && authorization?.kind === 'session.write'
                && (authorization.authority === 'sessionOwner' || authorization.approveRuntimePermissions === true);
            const { hold, responseTarget, ...retained } = current;
            const next: WaitingSessionPlanOfferV1 = {
                ...retained,
                ...(status === 'changed' && hold ? { hold } : {}),
                offer: {
                    ...current.offer,
                    status,
                    responseId,
                },
            };
            if (!await this.requestStore.updateSessionPlanOffer(current, next)) {
                return { ok: false, errorCode: 'plan_offer_stale' } as const;
            }
            if (status !== 'changed' && hold && (!hold.personOwned || canReleasePersonMode)) {
                await session.updateMetadataAsCurrentPublisher(state => releaseSessionModeIntent(state, hold, Date.now()));
            }
            if (responseTarget) {
                await session.clearQuestionWaitTurn([responseTarget.sourceTurnId], 'complete');
            }
            return { ok: true } as const;
        });
    }

    private async readSessionPlanOffer(session: ApiSessionClient, offerId: string, signal: AbortSignal) {
        try {
            const row = await session.readCommittedTranscriptMessageByLocalId(offerId, { signal });
            if (row.type !== 'found') return undefined;
            const body = openSessionMessageContent({ ...session.getStoredContentEncryptionContext(), content: row.message.content });
            const envelope = readStoredHappierMetaEnvelope(readRecord(readRecord(body).meta).happier);
            if (envelope?.kind !== SESSION_PLAN_OFFER_META_KIND_V1) return undefined;
            const parsed = SessionPlanOfferV1Schema.safeParse(envelope.payload);
            return parsed.success && parsed.data.offerId === offerId ? parsed.data : undefined;
        } catch {
            // An unavailable row cannot identify who answered the offer.
            return undefined;
        }
    }

    /** Setup RPC handlers at the existing request owner. */
    protected setupRpcHandler(): void {
        this.session.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_NEEDS_YOU_RAISE,
            (input: unknown, context) => this.raiseNeedsYouQuestion(input, context));
        this.session.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_PLAN_OFFER,
            (input: unknown, context) => this.offerSessionPlan(input, context));
        this.session.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1,
            (input: unknown, context) => this.respondToSessionPlanOffer(input, context));
        const parsePermissionResponse = (input: unknown, legacy = false): PermissionResponse | null => {
            let candidate = input;
            if (legacy && input && typeof input === 'object' && !Array.isArray(input)) {
                const { allowTools, allowedTools, answers, ...rest } = input as Record<string, unknown>;
                if (allowTools !== undefined && allowedTools !== undefined && !isDeepStrictEqual(allowTools, allowedTools)) {
                    return null;
                }
                // The inspected 0.2 predecessor sends scalar answers over `permission`.
                // Translate that historical carrier, then use the same strict current parser.
                const normalizedAnswers = answers && typeof answers === 'object' && !Array.isArray(answers)
                    && Object.values(answers).every((value) => typeof value === 'string')
                    ? Object.fromEntries(Object.entries(answers).map(([question, value]) => [question, [value]]))
                    : answers;
                candidate = {
                    ...rest,
                    ...(allowedTools === undefined && allowTools === undefined ? {} : { allowedTools: allowedTools ?? allowTools }),
                    ...(answers === undefined ? {} : { answers: normalizedAnswers }),
                };
            }
            const parsed = SessionPermissionRespondRpcParamsV1Schema.safeParse(candidate);
            return parsed.success ? parsed.data : null;
        };
        const invalidResponse = (input: unknown): PermissionRespondRpcResult => ({
            ok: false,
            errorCode: 'permission_response_invalid',
            requestId: input && typeof input === 'object' && 'id' in input && typeof input.id === 'string' ? input.id : '',
        });
        const requestIdFor = (response: PermissionResponse): string => (
            typeof response?.id === 'string' ? response.id : ''
        );
        const resolveVerifiedAutomationAttribution = (
            rpcContext: RpcHandlerContext | undefined,
        ): import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionPermissionAutomationAttributionV1 | null => {
            const localCaller = rpcContext?.localActionContext?.actionCaller;
            if (localCaller?.kind === 'workflowRun') {
                const triggerId = localCaller.automation?.cause?.kind === 'trigger'
                    ? localCaller.automation.cause.triggerId
                    : undefined;
                return {
                    workflowRunId: localCaller.runId,
                    ...(localCaller.workflowId ? { workflowDefinitionId: localCaller.workflowId } : {}),
                    ...(localCaller.automation?.automationId ? { automationId: localCaller.automation.automationId } : {}),
                    ...(triggerId ? { triggerId } : {}),
                };
            }
            if (localCaller?.kind === 'automationRun') {
                const triggerId = localCaller.cause?.kind === 'trigger' ? localCaller.cause.triggerId : undefined;
                return {
                    automationId: localCaller.automationId,
                    ...(triggerId ? { triggerId } : {}),
                };
            }
            const externalWorkflowOrigin = rpcContext?.callerInputAuthorization?.binding?.workflowActionOrigin;
            if (externalWorkflowOrigin) {
                return {
                    workflowRunId: externalWorkflowOrigin.runId,
                };
            }
            return null;
        };
        const handleAttributedPermissionResponse = async (
            response: PermissionResponse,
            rpcContext?: RpcHandlerContext,
            expectedRequestKind?: 'permission' | 'user_action',
        ): Promise<PermissionRespondRpcResult> => {
            const permissionDecisionActorV1 = this.resolvePresentUserPermissionActor(rpcContext);
            const verifiedAutomation = resolveVerifiedAutomationAttribution(rpcContext);
            const isNonPerson = verifiedAutomation !== null
                || (rpcContext?.callerAuthority !== undefined && rpcContext.callerAuthority !== 'present_user')
                || (rpcContext?.localActionContext?.authority !== undefined && rpcContext.localActionContext.authority !== 'present_user');
            // The predecessor's single method carries both kinds. Its codec
            // adapter must not bypass the canonical question authority owner.
            const context = expectedRequestKind === undefined
                ? this.requestCoordinator.getResponseContext(response.id) : null;
            if (context && resolvePendingRequestAttentionReasonV1({
                kind: resolveAgentRequestKind(context.toolName, context.kind, context.questionV1), source: context.source,
            }) === 'user_action_required'
                && (rpcContext?.sessionActionOrigin || permissionDecisionActorV1)) {
                return await handleUserActionAnswer(response, rpcContext, !isNonPerson ? (permissionDecisionActorV1 ?? undefined) : undefined);
            }
            if (!permissionDecisionActorV1) {
                return {
                    ok: false,
                    errorCode: 'permission_actor_unattributable',
                    requestId: requestIdFor(response),
                } as const;
            }
            // Only a person answers what a Happier Action asks the person.
            if (isNonPerson && this.requestCoordinator.getResponseContext(response.id)?.source === HAPPIER_ACTION_REQUEST_SOURCE) {
                return questionAnswerRefusal(response.id, rpcContext, 'happier_action');
            }
            if (expectedRequestKind === 'permission' && !isNonPerson) {
                const actionOutcome = await (this.session as AgentStateRequestStoreBindableSession)
                    .respondToSessionActionConfirmation?.(response, permissionDecisionActorV1);
                if (actionOutcome === 'resolved') return undefined;
                if (actionOutcome === 'invalid') {
                    return {
                        ok: false,
                        errorCode: 'permission_response_invalid',
                        requestId: requestIdFor(response),
                    } as const;
                }
            }
            if (response.memberStartResult) {
                return { ok: false, errorCode: isNonPerson ? 'present_user_required' : 'permission_response_invalid',
                    requestId: requestIdFor(response) } as const;
            }
            const effectiveDecisionActor: PresentUserDecisionActor =
                isNonPerson
                    ? {
                        kind: 'automation',
                        accountId: permissionDecisionActorV1.accountId,
                        ...(verifiedAutomation ?? {}),
                    }
                    : permissionDecisionActorV1;
            const outcome = await this.handleIncomingPermissionResponse(response, {
                ...(expectedRequestKind ? { expectedRequestKind } : {}),
                permissionDecisionActorV1: effectiveDecisionActor,
            });
            if (outcome.status === 'not_found') {
                return {
                    ok: false,
                    errorCode: 'permission_request_not_found',
                    requestId: requestIdFor(response),
                    ...(outcome.decision ? {
                        errorMessage: `Already answered: ${outcome.decision}`,
                        details: { decision: outcome.decision },
                    } : {}),
                } as const;
            }
            if (outcome.status === 'invalid') {
                return {
                    ok: false,
                    errorCode: 'permission_response_invalid',
                    requestId: requestIdFor(response),
                    ...(outcome.cause === STOP_NOT_OFFERED ? { errorMessage:
                        'This question offers no Stop. Answer "deny" to refuse it, or stop the turn with session.turn.cancel.' } : {}),
                    ...(outcome.failureCause ? { failureCause: outcome.failureCause } : outcome.cause ? { failureCause: {
                        phase: 'rpc.handler.permission.native_choice', errorCode: outcome.cause, errorClass: 'RpcError', httpStatus: null,
                    } } : {}),
                } as const;
            }
            return undefined;
        };
        const questionAnswerRefusal = (
            requestId: string, rpcContext: RpcHandlerContext | undefined, clause: string,
            policyRefusal?: AgentQuestionAnswerRefusalV1,
        ): PermissionRespondRpcResult => {
            const errorCode = 'present_user_required';
            logger.info('Question answer refused', {
                clause, workerSessionId: this.session.sessionId, requestId,
                callId: rpcContext?.transportRequestId ?? rpcContext?.sessionActionOrigin?.requestId,
            });
            return { ok: false, errorCode, requestId, failureCause: {
                phase: `rpc.handler.manager_question.${clause}`, errorCode: policyRefusal ?? errorCode, errorClass: 'RpcError', httpStatus: null,
            } };
        };
        const handleManagerQuestionResponse = async (
            requestId: string,
            rpcContext: RpcHandlerContext | undefined,
            response: PermissionResponse | null,
            handoverLocalId: string | undefined,
        ): Promise<PermissionRespondRpcResult> => {
            const origin = rpcContext?.sessionActionOrigin;
            if (!rpcContext || !origin) return questionAnswerRefusal(requestId, rpcContext, 'origin_missing');
            return await this.requestCoordinator.withResponseClaim(requestId, async (): Promise<PermissionRespondRpcResult> => {
                const context = this.requestCoordinator.getResponseContext(requestId);
                if (!context) return { ok: false, errorCode: 'permission_request_not_found', requestId };
                const actor = this.resolvePresentUserPermissionActor(rpcContext);
                const readSession = this.session.readQuestionSessionSnapshot?.bind(this.session);
                if (!actor) return questionAnswerRefusal(requestId, rpcContext, 'actor_missing');
                if (!context.currentHandler) return questionAnswerRefusal(requestId, rpcContext, 'handler_missing');
                const handover = readSessionQuestionHandoverV1(context.currentHandler);
                if (handover?.localId !== handoverLocalId) return { ok: false, errorCode: 'permission_request_not_found', requestId };
                if (!readSession) return questionAnswerRefusal(requestId, rpcContext, 'reader_missing');
                if (rpcContext.signal.aborted) return questionAnswerRefusal(requestId, rpcContext, 'aborted');
                if (response && (!response.approved || !response.answers
                    || (response.decision !== undefined && response.decision !== 'approved'))) {
                    return questionAnswerRefusal(requestId, rpcContext, 'response_ineligible');
                }
                let admitted: boolean;
                try {
                    admitted = await admitManagerQuestionAnswer({
                        sessionId: this.session.sessionId, callerSessionId: origin.caller.sessionId,
                        accountId: actor.accountId, handler: context.currentHandler,
                        question: isAgentStructuredQuestionRequest(context),
                        readSession,
                    });
                } catch {
                    return questionAnswerRefusal(requestId, rpcContext, 'admission_unavailable');
                }
                if (!admitted) return questionAnswerRefusal(requestId, rpcContext, 'admission_refused');
                if (rpcContext.signal.aborted) return questionAnswerRefusal(requestId, rpcContext, 'aborted');
                if (!response) {
                    let currentHandler: SessionQuestionHandlerV1;
                    try {
                        // Declining gives the question back to the person, who gave it.
                        currentHandler = handover ? { kind: 'person', retiredHandoverLocalId: handover.localId } : await resolveInitialQuestionHandler({
                            sessionId: origin.caller.sessionId, questionV1: context.questionV1,
                            questionKind: context.questionKind, isSecret: asksForSecret(context), readSession,
                        });
                    } catch {
                        return questionAnswerRefusal(requestId, rpcContext, 'pass_up_unavailable');
                    }
                    if (rpcContext.signal.aborted) return questionAnswerRefusal(requestId, rpcContext, 'aborted');
                    const changed = await this.requestCoordinator.changeQuestionHandler({
                        requestId, expectedCreatedAt: context.createdAt, expectedHandler: context.currentHandler, currentHandler,
                    });
                    return changed ? undefined : { ok: false, errorCode: 'permission_request_not_found', requestId };
                }
                const refusal = readAgentQuestionAnswerRefusalV1({
                    kind: 'user_action', questionV1: context.questionV1, questionKind: context.questionKind,
                    isSecret: asksForSecret(context),
                });
                if (refusal) return questionAnswerRefusal(requestId, rpcContext, 'policy', refusal);
                const outcome = await this.handleIncomingPermissionResponseUnclaimed(response, {
                    expectedRequestKind: 'user_action',
                    answeredBy: { kind: 'session', sessionId: origin.caller.sessionId },
                    isCurrent: () => {
                        const current = this.requestCoordinator.getResponseContext(requestId);
                        return !rpcContext.signal.aborted && current?.createdAt === context.createdAt
                            && isDeepStrictEqual(current.currentHandler, context.currentHandler);
                    },
                });
                return outcome.status === 'resolved' ? undefined : {
                    ok: false, errorCode: outcome.status === 'invalid' ? 'permission_response_invalid' : 'permission_request_not_found', requestId,
                };
            });
        };
        const isNonPersonCall = (rpcContext: RpcHandlerContext | undefined): boolean =>
            (rpcContext?.callerAuthority !== undefined && rpcContext.callerAuthority !== 'present_user')
            || (rpcContext?.localActionContext?.authority !== undefined && rpcContext.localActionContext.authority !== 'present_user');
        const readPresentQuestionActor = (rpcContext: RpcHandlerContext | undefined) =>
            rpcContext?.sessionActionOrigin || resolveVerifiedAutomationAttribution(rpcContext) || isNonPersonCall(rpcContext)
                ? null : this.resolvePresentUserPermissionActor(rpcContext);
        const handleQuestionLater = async (
            change: SessionUserActionLaterRpcParamsV1, rpcContext: RpcHandlerContext | undefined,
        ): Promise<PermissionRespondRpcResult> => {
            const actor = readPresentQuestionActor(rpcContext);
            if (actor?.relationship !== 'owner') return { ok: false, errorCode: 'question_later_owner_required', requestId: change.id };
            return this.requestCoordinator.withResponseClaim(change.id, async () => {
                const request = this.requestStore.readOutstandingRequest(change.id);
                if (!request || request.source !== SESSION_NEEDS_YOU_REQUEST_SOURCE
                    || !readSessionBotV1(this.session.getMetadataSnapshot()?.bot)
                    || !isDurableAgentStructuredQuestionRequest(request)
                    || request.currentHandler?.kind !== 'person' || readSessionQuestionHandoverV1(request.currentHandler)
                    || request.createdAt !== change.requestCreatedAt || request.turnId !== change.turnId) {
                    return { ok: false, errorCode: 'permission_request_not_found', requestId: change.id };
                }
                const outcome = await this.requestStore.deferQuestion(request);
                switch (outcome) {
                    case 'applied': return undefined;
                    case 'not_found': return { ok: false, requestId: change.id, errorCode: 'permission_request_not_found' };
                    case 'delivery_unavailable': return { ok: false, requestId: change.id, errorCode: 'question_later_delivery_unavailable' };
                    case 'save_unavailable': return { ok: false, requestId: change.id, errorCode: 'question_later_save_unavailable' };
                }
            });
        };
        const handleQuestionHandover = async (
            change: SessionUserActionHandoverRpcParamsV1, rpcContext: RpcHandlerContext | undefined,
        ): Promise<PermissionRespondRpcResult> => {
            const actor = readPresentQuestionActor(rpcContext);
            if (!actor) return questionAnswerRefusal(change.id, rpcContext, 'handover_needs_person');
            const outcome = await this.changeQuestionHandover(change, actor);
            if (outcome === 'applied') return undefined;
            return outcome === 'permission_request_not_found' || outcome === 'question_handover_taken_back'
                ? { ok: false, errorCode: outcome, requestId: change.id }
                : questionAnswerRefusal(change.id, rpcContext, outcome,
                    outcome === 'handover_recipient_ineligible' || outcome === 'handover_owner_required' ? undefined : outcome);
        };
        const handleUserActionAnswer = async (
            response: PermissionResponse,
            rpcContext?: RpcHandlerContext,
            permissionDecisionActorV1?: SocketRpcSessionPermissionRespondAuthorizationContext['actor'],
        ): Promise<PermissionRespondRpcResult> => {
            if (rpcContext?.sessionActionOrigin) return await handleManagerQuestionResponse(response.id, rpcContext, response, response.handoverLocalId);
            const verifiedAutomation = resolveVerifiedAutomationAttribution(rpcContext);
            const reviewedDigest = rpcContext?.localActionContext?.reviewedQuestionAnswerDigest;
            if (reviewedDigest !== undefined && (response.requestCreatedAt === undefined
                || reviewedDigest !== computeActionInputApprovalDigestV1(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
                    sessionId: this.session.sessionId, response,
                }))) return invalidResponse(response);
            const nonPerson = verifiedAutomation !== null || isNonPersonCall(rpcContext);
            const tokenQuestionContext = nonPerson ? this.requestCoordinator.getResponseContext(response.id) : null;
            const isTokenQuestionAnswerEligible = (): boolean => {
                // RpcHandlerManager has already verified this exact request's
                // signed input binding and grant. This domain exception is
                // conversational only: it cannot authorize approval wrappers.
                const binding = rpcContext?.callerInputAuthorization?.binding;
                const context = this.requestCoordinator.getResponseContext(response.id);
                return Boolean(!rpcContext?.signal.aborted && binding && 'grant' in binding
                    && binding.actionId === 'session.user_action.answer'
                    && binding.target.kind === 'session' && binding.target.sessionId === this.session.sessionId
                    && context && context.createdAt === tokenQuestionContext?.createdAt
                    && isAgentStructuredQuestionRequest(context));
            };
            const verifiedAutomationActor = nonPerson && verifiedAutomation
                ? this.resolvePresentUserPermissionActor(rpcContext)
                : null;
            if (verifiedAutomationActor && !rpcContext?.signal.aborted
                && response.requestCreatedAt !== undefined
                && (!tokenQuestionContext || !this.matchesResponseOccurrence(response, tokenQuestionContext, false))) {
                return { ok: false, errorCode: 'permission_request_not_found', requestId: response.id };
            }
            const isVerifiedWorkflowQuestionAnswerEligible = (): boolean => {
                const context = this.requestCoordinator.getResponseContext(response.id);
                return Boolean(!rpcContext?.signal.aborted && verifiedAutomation && verifiedAutomationActor
                    && context && context.createdAt === tokenQuestionContext?.createdAt
                    && isAgentStructuredQuestionRequest(context));
            };
            const workflowQuestionEligible = nonPerson && isVerifiedWorkflowQuestionAnswerEligible();
            const tokenQuestionEligible = nonPerson && !workflowQuestionEligible && isTokenQuestionAnswerEligible();
            if (nonPerson && !workflowQuestionEligible && !tokenQuestionEligible) {
                return questionAnswerRefusal(response.id, rpcContext, 'token_ineligible');
            }
            if (nonPerson) {
                const refusal = readAgentQuestionAnswerRefusalV1({
                    kind: 'user_action', questionV1: tokenQuestionContext?.questionV1, questionKind: tokenQuestionContext?.questionKind,
                    isSecret: tokenQuestionContext ? asksForSecret(tokenQuestionContext) : undefined,
                });
                const reviewedAnswer = workflowQuestionEligible && reviewedDigest !== undefined;
                if (reviewedAnswer && refusal === 'question_lasting') {
                    return questionAnswerRefusal(response.id, rpcContext, 'token_ineligible');
                }
                if (refusal && !(reviewedAnswer && (refusal === 'question_kind_unknown'
                    || refusal === 'question_money' || refusal === 'question_customer_message'))) {
                    return questionAnswerRefusal(response.id, rpcContext, 'policy', refusal);
                }
            }
            permissionDecisionActorV1 ??= !nonPerson
                ? this.resolvePresentUserPermissionActor(rpcContext) ?? undefined : undefined;
            const effectiveDecisionActor: PresentUserDecisionActor | undefined =
                workflowQuestionEligible && verifiedAutomation && verifiedAutomationActor
                    ? {
                        kind: 'automation',
                        accountId: verifiedAutomationActor.accountId,
                        ...verifiedAutomation,
                    }
                    : permissionDecisionActorV1;
            const effectiveAnsweredBy: SessionQuestionHandlerV1 | undefined =
                workflowQuestionEligible && verifiedAutomation && verifiedAutomationActor
                    ? {
                        kind: 'automation',
                        accountId: verifiedAutomationActor.accountId,
                        ...(verifiedAutomation.workflowRunId ? { workflowRunId: verifiedAutomation.workflowRunId } : {}),
                        ...(verifiedAutomation.automationId ? { automationId: verifiedAutomation.automationId } : {}),
                    }
                    : !nonPerson && permissionDecisionActorV1
                        ? { kind: 'person' as const, accountId: permissionDecisionActorV1.accountId }
                        : undefined;
            const workflowRunId = workflowQuestionEligible ? verifiedAutomation?.workflowRunId : undefined;
            const localAction = rpcContext?.localActionContext;
            const invocation = workflowRunId ? readWorkflowAnswerInvocationV1(workflowRunId,
                localAction?.actionCaller?.kind === 'workflowRun' ? localAction.actionRequestId ?? undefined
                    : rpcContext?.callerInputAuthorization?.binding.workflowActionOrigin?.requestId) : null;
            const outcome = await this.handleIncomingPermissionResponse(response, {
                expectedRequestKind: 'user_action',
                ...(workflowRunId && invocation ? { answeredByWorkflow: {
                    v: 2, kind: 'workflow_invocation', runId: workflowRunId, invocationRecordId: invocation.logicalInvocationId,
                } } : {}),
                ...(effectiveDecisionActor ? { permissionDecisionActorV1: effectiveDecisionActor } : {}),
                ...(effectiveAnsweredBy ? { answeredBy: effectiveAnsweredBy } : {}),
                ...(nonPerson ? { isCurrent: workflowQuestionEligible ? isVerifiedWorkflowQuestionAnswerEligible : isTokenQuestionAnswerEligible } : {}),
            });
            if (outcome.status === 'not_found') {
                return {
                    ok: false,
                    errorCode: 'permission_request_not_found',
                    requestId: requestIdFor(response),
                } as const;
            }
            if (outcome.status === 'invalid') {
                return {
                    ok: false,
                    errorCode: 'permission_response_invalid',
                    requestId: requestIdFor(response),
                    ...(outcome.cause === QUESTION_ANSWER_MISMATCH ? { errorMessage:
                        "The answer doesn't match the waiting question or its choices, so it wasn't sent." } : {}),
                    ...(outcome.cause ? { failureCause: {
                        phase: 'rpc.handler.permission.native_choice', errorCode: outcome.cause, errorClass: 'RpcError', httpStatus: null,
                    } } : {}),
                } as const;
            }
            return undefined;
        };
        this.session.rpcHandlerManager.registerHandler<unknown, PermissionRespondRpcResult>(
            'session.permission.respond',
            (input, rpcContext) => {
                const response = parsePermissionResponse(input);
                return response ? handleAttributedPermissionResponse(response, rpcContext, 'permission') : invalidResponse(input);
            },
        );
        this.session.rpcHandlerManager.registerHandler<unknown, PermissionRespondRpcResult>(
            'session.user_action.answer',
            (input, rpcContext) => {
                const response = SessionUserActionAnswerRpcParamsV1Schema.safeParse(input);
                if (!response.success) return invalidResponse(input);
                if ('disposition' in response.data) {
                    switch (response.data.disposition) {
                        case 'pass_up': return handleManagerQuestionResponse(response.data.id, rpcContext, null, response.data.handoverLocalId);
                        case 'later': return handleQuestionLater(response.data, rpcContext);
                        default: return handleQuestionHandover(response.data, rpcContext);
                    }
                }
                return handleUserActionAnswer(response.data, rpcContext);
            },
        );
        // Moving 0.2 predecessor codec: retain its lossless carrier and void
        // success contract, delegating authorization and completion in place.
        this.session.rpcHandlerManager.registerHandler<unknown, PermissionRespondRpcResult>(
            SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1,
            (input, rpcContext) => {
                const response = StructuredQuestionResponseV1Schema.safeParse(input);
                return response.success ? handleUserActionAnswer({
                    id: response.data.id, approved: true, answers: response.data.structuredAnswersV1,
                }, rpcContext) : invalidResponse(input);
            },
        );
        this.updateAgentStateBestEffort((state) => ({
            ...state, capabilities: { ...state.capabilities, structuredQuestionAnswersV1Supported: true },
        }), 'structured-question-answer-capability');
        this.session.rpcHandlerManager.registerHandler<unknown, PermissionRespondRpcResult>(
            'permission',
            // Compatibility adapter for released clients that used this one
            // legacy RPC for both permission and structured-question answers.
            // It has no independent completion logic and still requires the
            // server-derived actor before it can resolve either request shape.
            (input, rpcContext) => {
                const response = parsePermissionResponse(input, true);
                return response ? handleAttributedPermissionResponse(response, rpcContext) : invalidResponse(input);
            },
        );
    }

    /**
     * Project only bounded semantic facts for source-bound requests that a
     * host-stamped mediator can answer. This keeps live and AgentState-only
     * correlation at the existing request owner; it never exposes raw tool
     * input or creates a Channels-owned request model.
     */
    listMediatedPendingRequests(params: Readonly<{
        mediatorPluginId: string;
        sourceRef: string;
        sourceRevisionOrEpoch: string;
        cursor?: string | null;
        occurrence?: Readonly<{ requestId: string; turnId: string }>;
    }>): SessionPermissionRemotePendingListOutputV1 {
        const mediatorPluginId = params.mediatorPluginId.trim();
        const sourceRef = params.sourceRef.trim();
        const sourceRevisionOrEpoch = params.sourceRevisionOrEpoch.trim();
        if (!mediatorPluginId || !sourceRef || !sourceRevisionOrEpoch) {
            return { requests: [], truncated: false, nextCursor: null };
        }
        const after = params.cursor === undefined || params.cursor === null
            ? null
            : decodeMediatedPendingPermissionCursor(params.cursor);
        if (after === null && params.cursor !== undefined && params.cursor !== null) {
            // An undecodable continuation cannot certify an exact negative to a
            // mediator that still holds custody, so it fails closed instead of
            // silently restarting at the oldest request.
            return { requests: [], truncated: true, nextCursor: null };
        }

        // A durable source-matched request can survive a handler restart before
        // its provider reattaches the live waiter. It is not yet answerable,
        // so omit it from the projection, but do not falsely certify an exact
        // negative list to a mediator that must retain its custody. This is a
        // whole-projection fact, so it is reported on every page.
        let hasUnprojectedSourceRequest = false;
        const requests: MediatedPendingRequest[] = [];
        const exact = params.occurrence ? this.requestCoordinator.getResponseContext(params.occurrence.requestId) : null;
        const contexts = params.occurrence ? (exact ? [exact] : []) : this.requestCoordinator.listResponseContexts();
        for (const context of contexts) {
            const kind = resolveAgentRequestKind(context.toolName, context.kind, context.questionV1);
            if (kind !== 'permission' && kind !== 'user_action') continue;
            const sourceAuthority = context.owner?.sourceAuthority;
            if (
                !sourceAuthority
                || sourceAuthority.mediatorPluginId !== mediatorPluginId
                || sourceAuthority.sourceRef !== sourceRef
                || sourceAuthority.sourceRevisionOrEpoch !== sourceRevisionOrEpoch
                || (kind === 'permission' && sourceAuthority.remoteApprovalMaxScope === 'off')
                || !Number.isFinite(context.createdAt)
            ) {
                continue;
            }
            // Do not trim or normalize the opaque request identity here:
            // it is one member of the exact durable tuple.
            const requestId = context.requestId;
            if (!SessionPermissionRequestIdV1Schema.safeParse(requestId).success) continue;
            // `requestId` is not sufficient custody for a remote mediator.
            // Old/corrupt records without a host-stamped turn remain locally
            // resolvable but are deliberately invisible to this authority-bearing projection.
            const turnId = TurnIdSchema.safeParse(context.turnId);
            if (!turnId.success) continue;
            if (params.occurrence && turnId.data !== params.occurrence.turnId) continue;
            if (context.correlation !== 'record' || context.status !== 'live') {
                const identity = mediationRecordIdentityKey({
                    sessionId: this.session.sessionId,
                    turnId: turnId.data,
                    requestId,
                });
                if (!this.inertRemoteMediationRequestIdentities.has(identity)) {
                    hasUnprojectedSourceRequest = true;
                }
                continue;
            }

            const agentRequestSummary = projectRemoteMediatedRequestSummary({
                kind,
                toolName: context.toolName,
                toolInput: context.toolInput,
                questionV1: context.questionV1,
                resolveFullFormUrl: () => {
                    const url = new URL(`/session/${encodeURIComponent(this.session.sessionId)}`, configuration.webappUrl);
                    url.username = '';
                    url.password = '';
                    const snapshot = this.session.getServerFeaturesSnapshot();
                    const serverIdentityId = snapshot?.status === 'ready'
                        ? snapshot.features.capabilities.serverIdentity.serverIdentityId
                        : undefined;
                    if (serverIdentityId) url.searchParams.set('serverId', serverIdentityId);
                    return url.toString();
                },
            });
            if (!agentRequestSummary) {
                hasUnprojectedSourceRequest = true;
                continue;
            }
            if (kind === 'user_action') {
                if (agentRequestSummary.kind !== 'user_action') {
                    hasUnprojectedSourceRequest = true;
                    continue;
                }
                requests.push({
                    kind,
                    requestId,
                    turnId: turnId.data,
                    createdAtMs: context.createdAt,
                    agentRequestSummary,
                });
                continue;
            }

            if (agentRequestSummary.kind !== 'permission') {
                hasUnprojectedSourceRequest = true;
                continue;
            }
            const allowedScopes: MediatedPendingPermissionScopes =
                sourceAuthority.remoteApprovalMaxScope === 'session'
                    ? ['request', 'session']
                    : ['request'];
            requests.push({
                kind,
                requestId,
                turnId: turnId.data,
                createdAtMs: context.createdAt,
                allowedScopes,
                ...(context.nativeChoices ? { nativeChoices: { ...context.nativeChoices, choices: [...context.nativeChoices.choices] },
                    nativeChoiceAvailability: projectNativePermissionChoiceAvailability(context.nativeChoices),
                } : {}),
                agentRequestSummary,
            });
        }
        requests.sort(compareMediatedPendingPermissions);
        const remaining = after === null
            ? requests
            : requests.filter((entry) => compareMediatedPendingPermissions(entry, after) > 0);
        const page = remaining.slice(0, REMOTE_PENDING_PERMISSION_PAGE_SIZE);
        const last = page.at(-1);
        return {
            requests: page,
            // `truncated` is the existing protocol signal that a durable
            // source-matched request exists that this projection cannot yet
            // answer for. A caller can therefore never use an empty result to
            // suppress custody during restart hydration. Further pages are a
            // different fact and are reported by `nextCursor`.
            truncated: hasUnprojectedSourceRequest,
            nextCursor: last !== undefined && remaining.length > page.length
                ? encodeMediatedPendingPermissionCursor(last)
                : null,
        };
    }

    /**
     * Projects durable session grants without exposing encrypted record payloads
     * or generic System Records access. Plugin callers see only their own
     * grants; the host owner sees the exact rule and revocation provenance.
     */
    async listMediatedPermissionGrants(params: Readonly<{
        viewer: Readonly<{ kind: 'host' } | { kind: 'mediatorPlugin'; pluginId: string }>;
        limit: number;
        cursor?: string | null;
        signal?: AbortSignal;
    }>): Promise<SessionPermissionRemoteGrantsListOutputV1 | null> {
        const store = this.mediationRecordStore;
        if (!store) return null;
        const session = this.session;
        const sessionId = session.sessionId;
        const ledger = { store, session, sessionId } as const;
        if (
            params.signal?.aborted
            || !await this.ensureRemoteMediationGrantsHydrated()
            || !this.isCurrentRemoteMediationLedger(ledger)
        ) return null;
        const outputLimit = Math.min(200, Math.max(1, Math.floor(params.limit)));
        const grants: SessionPermissionRemoteGrantsListOutputV1['grants'] = [];

        const appendVisibleGrants = (records: readonly PermissionMediationStoredRecord[]): void => {
            for (const stored of records) {
                if (stored.kind !== 'remote_grant.v1') continue;
                const record = stored.record;
                if (record.effect.kind !== 'sessionGrant') continue;
                if (
                    params.viewer.kind === 'mediatorPlugin'
                    && record.mediatorPluginId !== params.viewer.pluginId
                ) {
                    continue;
                }
                grants.push({
                    turnId: stored.identity.turnId,
                    requestId: record.requestId,
                    settlementId: record.settlementId,
                    grantId: record.effect.grantId,
                    sourceRef: record.sourceAuthority.sourceRef,
                    sourceRevisionOrEpoch: record.sourceAuthority.sourceRevisionOrEpoch,
                    admittedPermissionCeiling: record.sourceAuthority.admittedPermissionCeiling,
                    actor: {
                        namespace: record.actor.namespace,
                        principalId: record.actor.principalId,
                    },
                    createdAtMs: record.createdAtMs,
                    ...(record.revoked ? { revokedAtMs: record.revoked.atMs } : {}),
                    projection: params.viewer.kind === 'mediatorPlugin'
                        ? { kind: 'mediator' as const }
                        : {
                            kind: 'owner' as const,
                            rule: record.effect.rule,
                            ...(record.revoked ? { revocationActor: record.revoked.actor } : {}),
                        },
                });
            }
        };

        if (params.viewer.kind === 'host') {
            const page = await store.list({
                limit: outputLimit,
                ...(params.cursor ? { cursor: params.cursor } : {}),
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if (
                params.signal?.aborted
                || page.status !== 'ready'
                || !this.isCurrentRemoteMediationLedger(ledger)
            ) return null;
            appendVisibleGrants(page.records);
            return {
                grants: grants.slice(0, outputLimit),
                nextCursor: page.hasNext ? page.nextCursor : null,
            };
        }

        // A plugin can see only its own rows.  Continue canonical pages until
        // the requested output is filled, the source ends, or the bounded
        // 500-record scan budget is exhausted; each batch is no larger than
        // the output still needed, so the returned cursor skips no row that
        // this invocation has not examined.
        let cursor = params.cursor ?? null;
        let scanned = 0;
        while (grants.length < outputLimit && scanned < 500) {
            const page = await store.list({
                limit: Math.min(outputLimit - grants.length, 500 - scanned),
                ...(cursor ? { cursor } : {}),
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if (
                params.signal?.aborted
                || page.status !== 'ready'
                || !this.isCurrentRemoteMediationLedger(ledger)
            ) return null;
            scanned += page.records.length;
            appendVisibleGrants(page.records);
            if (!page.hasNext) {
                return { grants, nextCursor: null };
            }
            if (!page.nextCursor || page.nextCursor === cursor || page.records.length === 0) {
                return null;
            }
            cursor = page.nextCursor;
        }
        return {
            grants,
            nextCursor: cursor,
        };
    }

    /** CAS-only durable revocation. It never deletes the audit record. */
    async revokeMediatedPermissionGrant(params: Readonly<{
        turnId: string;
        requestId: string;
        grantId: string;
        caller: Readonly<{ kind: 'host' } | { kind: 'mediatorPlugin'; pluginId: string }>;
        signal?: AbortSignal;
    }>): Promise<SessionPermissionRemoteGrantRevokeOutputV1> {
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        const store = this.mediationRecordStore;
        if (!store) return { status: 'rejected', code: 'mediationStateUnavailable' };
        const session = this.session;
        const sessionId = session.sessionId;
        const identity = mediationRecordIdentity({
            sessionId,
            turnId: params.turnId,
            requestId: params.requestId,
        });
        const ledger = { store, session, sessionId } as const;
        // Hydration can rejoin this request's response claim. Wait for it
        // before taking that claim, then carry the exact ledger through the
        // serialized CAS so a session swap cannot mutate its replacement.
        if (
            !await this.ensureRemoteMediationGrantsHydrated()
            || !this.isCurrentRemoteMediationLedger(ledger)
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        // A grant's final ordinary completion and its revoke CAS share the
        // per-request and ledger-mutation owners. Otherwise a stale created
        // row can activate after a newer durable revocation has succeeded.
        return await this.requestCoordinator.withResponseClaim(
            identity.requestId,
            async () => await this.revokeMediatedPermissionGrantClaimHeld({
                identity,
                grantId: params.grantId,
                caller: params.caller,
                ...(params.signal ? { signal: params.signal } : {}),
            }, ledger),
        );
    }

    /** Caller already owns this request's coordinator response claim and completed its hydration precondition. */
    private async revokeMediatedPermissionGrantClaimHeld(params: Readonly<{
        identity: PermissionMediationRecordIdentity;
        grantId: string;
        caller: Readonly<{ kind: 'host' } | { kind: 'mediatorPlugin'; pluginId: string }>;
        signal?: AbortSignal;
    }>, ledger: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
    }>): Promise<SessionPermissionRemoteGrantRevokeOutputV1> {
        return await this.withRemoteMediationLedgerMutation(
            async () => await this.revokeMediatedPermissionGrantClaimHeldWithinLedgerMutation(params, ledger),
        );
    }

    private async revokeMediatedPermissionGrantClaimHeldWithinLedgerMutation(params: Readonly<{
        identity: PermissionMediationRecordIdentity;
        grantId: string;
        caller: Readonly<{ kind: 'host' } | { kind: 'mediatorPlugin'; pluginId: string }>;
        signal?: AbortSignal;
    }>, ledger: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
    }>): Promise<SessionPermissionRemoteGrantRevokeOutputV1> {
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (!this.isCurrentRemoteMediationLedger(ledger)) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const found = await ledger.store.read({ identity: params.identity, ...(params.signal ? { signal: params.signal } : {}) });
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (!this.isCurrentRemoteMediationLedger(ledger)) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (found.status === 'unavailable') return { status: 'rejected', code: 'mediationStateUnavailable' };
        if (found.status !== 'found' || found.stored.kind !== 'remote_grant.v1') {
            return { status: 'rejected', code: 'notFound' };
        }
        const record = found.stored.record;
        if (record.effect.kind !== 'sessionGrant' || record.effect.grantId !== params.grantId) {
            return { status: 'rejected', code: 'notFound' };
        }
        let actor: { kind: 'accountUser'; accountId: string } | { kind: 'mediatorPlugin'; pluginId: string };
        if (params.caller.kind === 'mediatorPlugin') {
            if (record.mediatorPluginId !== params.caller.pluginId) return { status: 'rejected', code: 'notFound' };
            actor = { kind: 'mediatorPlugin', pluginId: params.caller.pluginId };
        } else {
            const accountId = await ledger.session.getAuthenticatedAccountId?.();
            if (!accountId || !this.isCurrentRemoteMediationLedger(ledger)) {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            actor = { kind: 'accountUser', accountId };
        }
        if (record.revoked) {
            this.activeRemoteMediationGrants.delete(mediationRecordIdentityKey(found.stored.identity));
            return { status: 'alreadyRevoked', grantId: record.effect.grantId };
        }
        const nextRecord = SessionPermissionRemoteGrantRecordV1Schema.safeParse({
            ...record,
            revoked: { atMs: Date.now(), actor },
        });
        if (!nextRecord.success) return { status: 'rejected', code: 'mediationStateUnavailable' };
        if (!this.isCurrentRemoteMediationLedger(ledger)) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const updated = await ledger.store.compareAndSet({
            identity: params.identity,
            expectedRevision: found.stored.revision,
            kind: 'remote_grant.v1',
            record: nextRecord.data,
            ...(params.signal ? { signal: params.signal } : {}),
        });
        const ledgerStillCurrent = this.isCurrentRemoteMediationLedger(ledger);
        // A CAS may have committed even when its result is unavailable, and
        // every conflicting writer is another revocation. While this ledger
        // remains current, all such outcomes must fail closed in memory before
        // cancellation or transport status is reported.
        if (ledgerStillCurrent) this.activeRemoteMediationGrants.delete(mediationRecordIdentityKey(found.stored.identity));
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (!ledgerStillCurrent) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (updated.status === 'unavailable') return { status: 'rejected', code: 'mediationStateUnavailable' };
        if (updated.status === 'conflict') {
            const afterConflict = await ledger.store.read({ identity: params.identity, ...(params.signal ? { signal: params.signal } : {}) });
            if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
            if (!this.isCurrentRemoteMediationLedger(ledger)) {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            if (
                afterConflict.status === 'found'
                && afterConflict.stored.kind === 'remote_grant.v1'
                && afterConflict.stored.record.effect.kind === 'sessionGrant'
                && afterConflict.stored.record.effect.grantId === params.grantId
                && afterConflict.stored.record.revoked
            ) {
                return { status: 'alreadyRevoked', grantId: params.grantId };
            }
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        return { status: 'revoked', grantId: params.grantId };
    }

    /**
     * Settles a source-bound pending permission through the host-owned remote
     * mediation record. This is the only owner-local path that may turn a
     * plugin-attributed external decision into a terminal permission result.
     */
    async respondToMediatedPendingPermission(
        params: MediatedPermissionResponseInput,
    ): Promise<SessionPermissionRemoteRespondOutputV1> {
        const requestId = typeof params?.requestId === 'string' ? params.requestId : '';
        if (!SessionPermissionRequestIdV1Schema.safeParse(requestId).success) {
            return { status: 'rejected', code: 'requestNotFound' };
        }
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        const parsedInput = SessionPermissionRemoteRespondInputV1Schema.safeParse({
            sessionId: params.sessionId, turnId: params.turnId, requestId: params.requestId,
            sourceRef: params.sourceRef, sourceRevisionOrEpoch: params.sourceRevisionOrEpoch,
            idempotencyKey: params.idempotencyKey, actor: params.actor,
            ...(params.nativeChoice ? { nativeChoice: params.nativeChoice } : {}),
            ...(params.decision !== undefined ? { decision: params.decision } : {}),
            ...(params.scope !== undefined ? { scope: params.scope } : {}),
        });
        if (!parsedInput.success) return { status: 'rejected', code: 'actorUnattributable' };
        if (parsedInput.data.sessionId !== this.session.sessionId) return { status: 'rejected', code: 'requestNotFound' };
        const store = this.mediationRecordStore;
        if (!store) return { status: 'rejected', code: 'mediationStateUnavailable' };
        // A staged native tool can keep its request and turn ids. Look up the
        // command's settlement before resolving the current native offer, so an
        // exact retry still replays its own answer after the next stage appears.
        let existingRecord = await store.read({ identity: {
            ...mediationRecordIdentity(parsedInput.data), responseKey: parsedInput.data.idempotencyKey,
        }, signal: params.signal });
        if (existingRecord.status === 'absent') {
            existingRecord = await store.read({ identity: {
                sessionId: parsedInput.data.sessionId, turnId: parsedInput.data.turnId, requestId,
            }, signal: params.signal });
        }
        if (existingRecord.status === 'unavailable' || this.mediationRecordStore !== store)
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        const selected = this.prepareMediatedPermissionResponse({ input: parsedInput.data, mediator: params.mediator },
            existingRecord.status === 'found' ? existingRecord.stored : undefined);
        const prepared = selected ? { ...selected, existingRecord } : null;
        if (!prepared) return { status: 'rejected', code: 'actorUnattributable' };
        // `requestId` is Session-local. Claim it only after all three public
        // custody members identify this handler's live Session and turn.
        if (prepared.input.sessionId !== this.session.sessionId) {
            return { status: 'rejected', code: 'requestNotFound' };
        }
        if (!this.isMediatedPermissionResponseAddressable(prepared)) {
            // A stale session grant remains as exact durable audit evidence
            // after the host revokes it. A replacement handler may report
            // that exact retry as non-pending, but may not use the row to
            // replay, authorize, or mint a response claim.
            if (await this.hasExactRevokedRemoteMediationGrant(prepared, params.signal)) {
                return { status: 'rejected', code: 'requestNotPending' };
            }
            if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
            return { status: 'rejected', code: 'requestNotFound' };
        }

        // The durable answer already owns its claim. Replaying it must not
        // claim a later native stage that reuses the same request id.
        if (existingRecord.status === 'found') {
            return await this.respondToMediatedPendingPermissionUnclaimed(
                params, prepared, false, false, () => undefined, () => undefined,
            );
        }

        const acquisition = await this.requestCoordinator.acquireResponseClaim({
            requestId,
            claim: prepared.claim,
        }).catch((error) => {
            logger.debug(`${this.getLogPrefix()} Failed to durably claim remote permission response`, error);
            return null;
        });
        if (!acquisition) return { status: 'rejected', code: 'mediationStateUnavailable' };
        if (acquisition.status === 'conflict') {
            return { status: 'rejected', code: 'decisionConflict' };
        }

        let settlementPersisted = false;
        try {
            return await this.respondToMediatedPendingPermissionUnclaimed(
                params,
                prepared,
                acquisition.status === 'rejoined',
                acquisition.status === 'not_pending',
                () => {
                    settlementPersisted = true;
                },
                () => {
                    settlementPersisted = false;
                },
            );
        } finally {
            // If no remote row/effect exists, a later valid response must
            // remain admissible (for example after a narrowed allow is
            // rejected). Once a row has existed, retain the first-answer
            // claim through completion or a deliberate stale-row
            // neutralization; an exact retry must not turn that invalid
            // external decision into a fresh terminal owner.
            if (acquisition.status !== 'not_pending' && !settlementPersisted) {
                await this.requestCoordinator.releaseResponseClaim({
                    requestId,
                    claim: prepared.claim,
                });
            }
        }
    }

    /**
     * Routes a source-bound external answer through the incumbent
     * user-action completion path. This deliberately has no permission scope,
     * settlement record, grant, or result lookup: an AskUserQuestion remains
     * a live Session request and the request coordinator is its only owner.
     */
    async respondToMediatedPendingUserAction(
        params: MediatedUserActionResponseInput,
    ): Promise<SessionUserActionRemoteAnswerOutputV1> {
        const requestId = typeof params?.requestId === 'string' ? params.requestId : '';
        if (!SessionPermissionRequestIdV1Schema.safeParse(requestId).success) {
            return { status: 'rejected', code: 'requestNotFound' };
        }
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (
            !PluginIdSchema.safeParse(params.mediator?.pluginId).success
            || !PluginContributionLocalIdSchema.safeParse(params.mediator?.contributionLocalId).success
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const parsed = SessionUserActionRemoteAnswerInputV1Schema.safeParse({
            sessionId: params.sessionId,
            turnId: params.turnId,
            requestId,
            sourceRef: params.sourceRef,
            sourceRevisionOrEpoch: params.sourceRevisionOrEpoch,
            answers: params.answers,
        });
        if (!parsed.success) return { status: 'rejected', code: 'answerInvalid' };
        const input = parsed.data;
        if (input.sessionId !== this.session.sessionId) {
            return { status: 'rejected', code: 'requestNotFound' };
        }

        const context = this.currentMediatedUserActionContext({
            input,
            mediatorPluginId: params.mediator.pluginId,
        });
        if (!context) return { status: 'rejected', code: 'requestNotFound' };
        const answers = this.resolveMediatedUserActionAnswers({ context, input });
        if (!answers) return { status: 'rejected', code: 'answerInvalid' };

        const isCurrent = (): boolean => this.currentMediatedUserActionContext({
            input,
            mediatorPluginId: params.mediator.pluginId,
        }) !== null;
        if (!isCurrent()) return { status: 'rejected', code: 'requestNotPending' };
        const outcome = await this.handleIncomingPermissionResponse({
            id: input.requestId,
            requestCreatedAt: context.createdAt,
            approved: true,
            decision: 'approved',
            answers,
        }, {
            expectedRequestKind: 'user_action',
            isCurrent,
        });
        if (outcome.status === 'resolved') {
            return { status: 'applied', requestId: input.requestId };
        }
        return {
            status: 'rejected',
            code: outcome.status === 'invalid' ? 'answerInvalid' : 'requestNotPending',
        };
    }

    private currentMediatedUserActionContext(params: Readonly<{
        input: SessionUserActionRemoteAnswerInputV1;
        mediatorPluginId: string;
    }>): PermissionRequestCoordinatorContext | null {
        const context = this.requestCoordinator.getResponseContext(params.input.requestId);
        if (
            !context
            || context.correlation !== 'record'
            || context.status !== 'live'
            || resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) !== 'user_action'
            || !matchesMediatedPermissionTurnId(context.turnId, params.input)
            || !matchesRemoteMediationSourceAuthority(
                context.owner?.sourceAuthority,
                params.input,
                params.mediatorPluginId,
            )
        ) {
            return null;
        }
        return context;
    }

    private resolveMediatedUserActionAnswers(params: Readonly<{
        context: PermissionRequestCoordinatorContext;
        input: SessionUserActionRemoteAnswerInputV1;
    }>): StructuredQuestionAnswersV1 | null {
        const semantic = buildAgentRequestSemanticSummary({
            kind: 'user_action',
            toolName: params.context.toolName,
            toolInput: params.context.toolInput,
            questionV1: params.context.questionV1,
        });
        const inlineQuestions = projectInlineRemoteMediatedQuestions(semantic.questions);
        if (!inlineQuestions) return null;
        const answersByQuestionIndex = new Map<number, readonly string[]>();
        for (const answer of params.input.answers) {
            if (
                answer.questionIndex >= semantic.questions.length
                || answersByQuestionIndex.has(answer.questionIndex)
            ) {
                return null;
            }
            answersByQuestionIndex.set(answer.questionIndex, answer.values);
        }
        const answers: Record<string, readonly string[]> = Object.create(null);
        for (const [questionIndex, question] of semantic.questions.entries()) {
            const values = answersByQuestionIndex.get(questionIndex);
            if (!values) {
                if (question.required) return null;
                continue;
            }
            const resolvedValues = resolveRemoteMediatedQuestionValues({
                question,
                choiceLabels: inlineQuestions[questionIndex]!.choices,
                values,
            });
            if (!resolvedValues) return null;
            answers[question.answerKey] = resolvedValues;
        }
        const parsed = StructuredQuestionAnswersV1Schema.safeParse(answers);
        return parsed.success ? parsed.data : null;
    }

    private prepareMediatedPermissionResponse(
        params: Readonly<{
            input: SessionPermissionRemoteRespondInputV1;
            mediator: MediatedPermissionResponseInput['mediator'];
        }>,
        admittedRecord?: PermissionMediationStoredRecord,
    ): PreparedMediatedPermissionResponse | null {
        const mediatorPluginId = PluginIdSchema.safeParse(params.mediator?.pluginId);
        const mediatorContributionLocalId = PluginContributionLocalIdSchema.safeParse(
            params.mediator?.contributionLocalId,
        );
        if (!mediatorPluginId.success || !mediatorContributionLocalId.success) return null;
        const mediator = {
            pluginId: mediatorPluginId.data,
            contributionLocalId: mediatorContributionLocalId.data,
        } as const;
        const actor = SessionPermissionExternalHumanDecisionActorV1Schema.safeParse({
            kind: 'externalHuman',
            assurance: 'pluginAsserted',
            namespace: params.input.actor.namespace,
            principalId: params.input.actor.principalId,
            assertedBy: mediator,
        });
        if (!actor.success) return null;
        let decision = params.input.decision;
        let scope = params.input.scope;
        let nativeChoice = params.input.nativeChoice;
        if (admittedRecord) {
            // A retry consumes the already-admitted owner record, never caller proof.
            if (!nativeChoice && admittedRecord.record.nativeChoice) {
                if (decision !== admittedRecord.record.decision || scope !== admittedRecord.record.requestedScope) return null;
                nativeChoice = admittedRecord.record.nativeChoice;
            }
            if (!isDeepStrictEqual(admittedRecord.record.nativeChoice, nativeChoice)) return null;
            if (nativeChoice) {
                decision = admittedRecord.record.decision;
                scope = admittedRecord.record.requestedScope;
            }
        } else {
            const context = this.requestCoordinator.getResponseContext(params.input.requestId);
            if (context) {
                if (context.nativeChoices) {
                    nativeChoice ??= resolveMediatedNativePermissionChoice(context.nativeChoices, decision, scope);
                }
                const response = this.resolveIncomingPermissionResponse({
                    id: params.input.requestId, turnId: params.input.turnId,
                    ...(nativeChoice ? { nativeChoice } : {}),
                    approved: params.input.decision === 'allow',
                    decision: params.input.decision === 'allow' ? 'approved' : 'denied',
                }, context);
                if (!response || typeof response === 'string') return null;
                if (response.nativeChoice) {
                    const choice = context.nativeChoices?.choices.find(candidate => candidate.id === response.nativeChoice?.choiceId);
                    if (!choice) return null;
                    decision = response.approved ? 'allow' : 'deny';
                    scope = choice.scope === 'session' ? 'session' : 'request';
                }
            } else if (params.input.nativeChoice) return null;
        }
        if (decision === undefined || scope === undefined) return null;
        const input = { ...params.input, decision, scope, ...(nativeChoice ? { nativeChoice } : {}) };

        return {
            input,
            mediator,
            actor: actor.data,
            claim: {
                version: 1,
                origin: 'remoteMediation',
                actor: actor.data,
                mediatorPluginId: mediator.pluginId,
                turnId: params.input.turnId,
                sourceRef: params.input.sourceRef,
                sourceRevisionOrEpoch: params.input.sourceRevisionOrEpoch,
                idempotencyKey: params.input.idempotencyKey,
                ...(input.nativeChoice ? { nativeChoice: input.nativeChoice } : {}),
                decision: input.decision,
                scope: input.scope,
            },
        };
    }

    /**
     * A new remote answer may enter the terminal-claim path only through this
     * handler's live coordinator record. Durable claims and completed
     * projections remain addressable for their existing recovery/retry paths;
     * a raw AgentState-only outstanding request must first reattach through
     * the incumbent request owner.
     */
    private isMediatedPermissionResponseAddressable(
        prepared: PreparedMediatedPermissionResponse,
    ): boolean {
        const context = this.requestCoordinator.getResponseContext(prepared.input.requestId);
        if (
            context
            && context.correlation === 'record'
            && context.status === 'live'
            && resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) === 'permission'
            && matchesMediatedPermissionTurnId(context.turnId, prepared.input)
            && matchesRemoteMediationSourceAuthority(
                context.owner?.sourceAuthority,
                prepared.input,
                prepared.mediator.pluginId,
            )
        ) {
            return true;
        }
        const outstanding = this.requestStore.readOutstandingRequest(prepared.input.requestId);
        const hasMatchingOutstandingClaim = Boolean(
            outstanding
            && resolveAgentRequestKind(outstanding.toolName, outstanding.kind, outstanding.questionV1) === 'permission'
            && matchesMediatedPermissionTurnId(outstanding.turnId, prepared.input)
            && matchesRemoteMediationSourceAuthority(
                outstanding.owner?.sourceAuthority,
                prepared.input,
                prepared.mediator.pluginId,
            )
            && this.requestStore.hasPermissionResponseClaim(prepared.input.requestId),
        );
        return hasMatchingOutstandingClaim
            || this.isCompletedMediatedPermissionRequestVisible({
                input: prepared.input,
                mediatorPluginId: prepared.mediator.pluginId,
            });
    }

    /**
     * A revoked session-grant row is a non-authorizing exact-retry barrier.
     * This deliberately admits no live response path: it only preserves the
     * stable `requestNotPending` result after a handler restart. All payload
     * members, including the host-stamped turn, must match the one canonical
     * durable record before it is observable this way.
     */
    private async hasExactRevokedRemoteMediationGrant(
        prepared: PreparedMediatedPermissionResponse,
        signal: AbortSignal | undefined,
    ): Promise<boolean> {
        const store = this.mediationRecordStore;
        if (!store) return false;
        const session = this.session;
        const sessionId = session.sessionId;
        const found = await store.read({
            identity: mediationRecordIdentity(prepared.input),
            ...(signal ? { signal } : {}),
        });
        if (
            signal?.aborted
            || !this.isCurrentRemoteMediationLedger({ store, session, sessionId })
            || found.status !== 'found'
        ) {
            return false;
        }
        const outcome = this.resolveRemoteMediationRecordOutcome(
            found.stored,
            prepared.input,
            prepared.mediator,
            'alreadyApplied',
        );
        return outcome.status === 'rejected' && outcome.code === 'requestNotPending';
    }

    private isCompletedMediatedPermissionRequestVisible(params: Readonly<{
        input: SessionPermissionRemoteRespondInputV1;
        mediatorPluginId: string;
    }>): boolean {
        const completed = this.session.getAgentStateSnapshot?.()?.completedRequests?.[params.input.requestId];
        if (!completed || typeof completed !== 'object' || Array.isArray(completed)) return false;
        const entry = completed as Readonly<Record<string, unknown>>;
        if (typeof entry.tool !== 'string' || resolveAgentRequestKind(entry.tool, entry.kind, entry.questionV1) !== 'permission') return false;
        if (!matchesMediatedPermissionTurnId(entry.turnId, params.input)) return false;
        const owner = normalizePermissionRequestOwner(entry.owner, 'stored');
        return matchesRemoteMediationSourceAuthority(
            owner?.sourceAuthority,
            params.input,
            params.mediatorPluginId,
        );
    }

    /**
     * A row that committed after its request/policy became stale must not be
     * left as a future replay or restart authority. Reuse the fixed record
     * lifecycle: settlements are inactive and may be pruned; grants retain
     * their audit row through the existing host revocation CAS.
     */
    private async neutralizeStaleMediatedPermissionRecord(params: Readonly<{
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        stored: PermissionMediationStoredRecord;
    }>): Promise<boolean> {
        const ledger = {
            store: params.store,
            session: params.session,
            sessionId: params.sessionId,
        } as const;
        if (!this.isCurrentRemoteMediationLedger(ledger)) return false;

        if (params.stored.kind === 'remote_settlement.v1') {
            const pruned = await params.store.pruneInactive({
                identity: params.stored.identity,
                expectedRevision: params.stored.revision,
            });
            if (!this.isCurrentRemoteMediationLedger(ledger)) return false;
            if (pruned.status === 'pruned') return true;
            if (pruned.status !== 'conflict') return false;
            const afterConflict = await params.store.read({ identity: params.stored.identity });
            return this.isCurrentRemoteMediationLedger(ledger) && afterConflict.status === 'absent';
        }

        if (params.stored.record.effect.kind !== 'sessionGrant') return false;
        const revoked = await this.revokeMediatedPermissionGrantClaimHeld({
            identity: params.stored.identity,
            grantId: params.stored.record.effect.grantId,
            caller: { kind: 'host' },
        }, ledger);
        return this.isCurrentRemoteMediationLedger(ledger)
            && (revoked.status === 'revoked' || revoked.status === 'alreadyRevoked');
    }

    private async respondToMediatedPendingPermissionUnclaimed(
        params: MediatedPermissionResponseInput,
        prepared: PreparedMediatedPermissionResponse,
        rejoinedExistingClaim: boolean,
        requestWasNotPending: boolean,
        onSettlementPersisted: () => void,
        onSettlementNeutralized: () => void,
    ): Promise<SessionPermissionRemoteRespondOutputV1> {
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };

        const { input, mediator, actor } = prepared;

        const recordStore = this.mediationRecordStore;
        if (!recordStore) return { status: 'rejected', code: 'mediationStateUnavailable' };
        const recordSession = this.session;
        const recordSessionId = recordSession.sessionId;
        const identity = mediationRecordIdentity(input);

        const existing = prepared.existingRecord ?? await recordStore.read({ identity, signal: params.signal });
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (!this.isCurrentRemoteMediationLedger({
            store: recordStore,
            session: recordSession,
            sessionId: recordSessionId,
        })) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (existing.status === 'unavailable') {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (existing.status === 'found') {
            const outcome = this.resolveRemoteMediationRecordOutcome(existing.stored, input, mediator, 'alreadyApplied');
            if (outcome.status === 'rejected') return outcome;
            onSettlementPersisted();
            const replayRejection = await this.replayRemoteMediationCompletionAfterHydration({
                stored: existing.stored,
                input,
                mediator,
                outcome,
                store: recordStore,
                session: recordSession,
                sessionId: recordSessionId,
                mustComplete: false,
                onGrantNeutralized: onSettlementNeutralized,
            });
            return replayRejection ?? outcome;
        }

        // A rejoined remote claim without its companion System Record is an
        // ambiguous prior terminal attempt. In particular, this is the state
        // left after pruning a stale allow settlement. Finish that claimed
        // operation non-authorizing rather than minting a fresh row or leaving
        // its original provider waiter stranded.
        if (rejoinedExistingClaim) {
            onSettlementPersisted();
            const settlement = await this.requestCoordinator.withResponseClaim(
                input.requestId,
                async () => await this.settleMediatedPermissionNonAuthorizing({ requestId: input.requestId, nativeChoice: input.nativeChoice }),
            );
            if (settlement === 'unavailable') {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            return { status: 'rejected', code: 'requestNotPending' };
        }
        if (requestWasNotPending) {
            return this.isCompletedMediatedPermissionRequestVisible({
                input,
                mediatorPluginId: mediator.pluginId,
            })
                ? { status: 'rejected', code: 'requestNotPending' }
                : { status: 'rejected', code: 'requestNotFound' };
        }

        const legacyPending = this.pendingRequests.get(input.requestId);
        const context: PermissionRequestCoordinatorContext | null = this.requestCoordinator.getResponseContext(input.requestId)
            ?? (legacyPending
                ? {
                    requestId: input.requestId,
                    toolName: legacyPending.toolName,
                    toolInput: legacyPending.input,
                    createdAt: Date.now(),
                    ...(legacyPending.owner ? { owner: legacyPending.owner } : {}),
                    sourceLocalId: null,
                    correlation: 'record' as const,
                    status: 'live' as const,
                }
                : null);
        if (
            !context
            || resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) !== 'permission'
            || !matchesMediatedPermissionTurnId(context.turnId, input)
        ) {
            return this.isCompletedMediatedPermissionRequestVisible({
                input,
                mediatorPluginId: mediator.pluginId,
            })
                ? { status: 'rejected', code: 'requestNotPending' }
                : { status: 'rejected', code: 'requestNotFound' };
        }
        const sourceAuthority = context.owner?.sourceAuthority;
        if (!sourceAuthority || !matchesRemoteMediationSourceAuthority(sourceAuthority, input, mediator.pluginId)) {
            // Deliberately do not reveal whether another mediator owns the
            // request or whether its source authority changed.
            return { status: 'rejected', code: 'requestNotFound' };
        }
        if (sourceAuthority.remoteApprovalMaxScope === 'off') {
            return { status: 'rejected', code: 'remoteApprovalDisabled' };
        }
        if (input.decision === 'allow' && input.scope === 'session') {
            if (sourceAuthority.remoteApprovalMaxScope !== 'session'
                || context.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE) {
                return { status: 'rejected', code: 'scopeExceedsPolicy' };
            }
        }
        const causalPermissionContext = legacyPending?.causalPermissionContext ?? {
            causalPermissionAuthority: {
                kind: 'admittedSessionInputV1' as const,
                admittedPermissionCeiling: sourceAuthority.admittedPermissionCeiling,
                sourceAuthority,
            },
        };
        if (
            input.decision === 'allow'
            && !this.isCurrentRemoteMediationAllowEligible({
                requestId: input.requestId,
                toolName: context.toolName,
                input: context.toolInput,
                causalPermissionContext,
            })
        ) {
            return { status: 'rejected', code: 'permissionCeilingExceeded' };
        }

        const recordPayload = {
            version: 1,
            settlementId: randomUUID(),
            turnId: input.turnId,
            requestId: input.requestId,
            mediatorPluginId: mediator.pluginId,
            idempotencyKey: input.idempotencyKey,
            sourceAuthority,
            actor,
            decision: input.decision,
            requestedScope: input.scope,
            ...(input.nativeChoice ? { nativeChoice: input.nativeChoice } : {}),
            effect: input.decision === 'allow' && input.scope === 'session'
                ? {
                    kind: 'sessionGrant',
                    grantId: randomUUID(),
                    rule: {
                        kind: 'exactTool',
                        identifier: makeToolIdentifier(context.toolName, context.toolInput),
                    },
                }
                : input.decision === 'allow' ? { kind: 'allowOnce' } : { kind: 'deny' },
            createdAtMs: Date.now(),
        } as const;
        let recordWrite: PermissionMediationRecordWrite;
        if (input.decision === 'allow' && input.scope === 'session') {
            const grant = SessionPermissionRemoteGrantRecordV1Schema.safeParse(recordPayload);
            if (grant.success === false) {
                // A request the host cannot express as a canonical exact-tool
                // rule has no Session scope. That is a permanent property of
                // this request, not a transient ledger failure: telling the
                // mediator so is what keeps request scope usable.
                if (grant.error.issues.some((issue) => (
                    issue.path[0] === 'effect'
                    && issue.path[1] === 'rule'
                    && issue.path[2] === 'identifier'
                ))) {
                    return { status: 'rejected', code: 'sessionScopeUnsupported' };
                }
                logger.debug(`${this.getLogPrefix()} Failed to construct a valid remote permission grant`, grant.error);
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            recordWrite = { kind: 'remote_grant.v1', record: grant.data };
        } else {
            const settlement = SessionPermissionRemoteSettlementRecordV1Schema.safeParse(recordPayload);
            if (!settlement.success) {
                logger.debug(`${this.getLogPrefix()} Failed to construct a valid remote permission settlement`, settlement.error);
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            recordWrite = { kind: 'remote_settlement.v1', record: settlement.data };
        }

        // Hydration can neutralize a stale grant through the same incumbent
        // ledger-mutation owner used below. Finish that recovery before taking
        // the owner so neither side waits for the other while holding it.
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if (
            !await this.ensureRemoteMediationGrantsHydrated()
            || !this.isCurrentRemoteMediationLedger({
                store: recordStore,
                session: recordSession,
                sessionId: recordSessionId,
            })
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }

        // The answer was admitted above. Later steps keep only request/turn/
        // source custody and the first-answer claim; they do not re-decide
        // policy, so an owner's later narrowing applies to the next admission.
        const creation = await this.withRemoteMediationLedgerMutation(async () => {
            const admission = await this.admitRemoteMediationLedgerWrite({
                store: recordStore,
                session: recordSession,
                sessionId: recordSessionId,
                recordWrite,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            if (admission.status !== 'ready') return { admission } as const;
            if (!this.isCurrentRemoteMediationLedger({
                store: recordStore,
                session: recordSession,
                sessionId: recordSessionId,
            })) {
                return { admission: { status: 'unavailable' } } as const;
            }
            const currentContext = this.requestCoordinator.getResponseContext(input.requestId);
            const currentSourceAuthority = currentContext?.owner?.sourceAuthority;
            if (
                params.signal?.aborted
                || !currentContext
                || !matchesMediatedPermissionTurnId(currentContext.turnId, input)
                || !currentSourceAuthority
                || !matchesRemoteMediationSourceAuthority(currentSourceAuthority, input, mediator.pluginId)
            ) {
                return { currentnessLost: true } as const;
            }
            const reaffirmedClaim = await this.requestCoordinator.rejoinResponseClaim({
                requestId: input.requestId,
                claim: prepared.claim,
            });
            if (reaffirmedClaim.status !== 'rejoined') {
                return { claimLost: reaffirmedClaim } as const;
            }
            const created = await recordStore.createExpectedAbsent({
                identity,
                ...recordWrite,
                ...(params.signal ? { signal: params.signal } : {}),
            });
            const claimAfterRecordCas = await this.requestCoordinator.rejoinResponseClaim({
                requestId: input.requestId,
                claim: prepared.claim,
            });
            if (claimAfterRecordCas.status !== 'rejoined') {
                if (created.status === 'created') {
                    onSettlementPersisted();
                    return {
                        staleCreated: created.stored,
                        staleRejection: claimAfterRecordCas.status === 'conflict'
                            ? { status: 'rejected' as const, code: 'decisionConflict' as const }
                            : { status: 'rejected' as const, code: 'requestNotPending' as const },
                    } as const;
                }
                return { claimLost: claimAfterRecordCas } as const;
            }
            if (created.status === 'created') {
                // The System Record is now the first-answer evidence. Retain
                // the coordinator claim until this exact row has been
                // neutralized or completed.
                onSettlementPersisted();
            }
            if (!this.isCurrentRemoteMediationLedger({
                store: recordStore,
                session: recordSession,
                sessionId: recordSessionId,
            })) {
                return { admission: { status: 'unavailable' } } as const;
            }
            return { created } as const;
        });
        if ('staleCreated' in creation && creation.staleCreated) {
            const neutralized = await this.requestCoordinator.withResponseClaim(
                input.requestId,
                async () => await this.neutralizeStaleMediatedPermissionRecord({
                    store: recordStore,
                    session: recordSession,
                    sessionId: recordSessionId,
                    stored: creation.staleCreated,
                }),
            );
            if (neutralized && creation.staleCreated.kind === 'remote_grant.v1') {
                // A revoked grant is its own durable replay barrier, so the
                // temporary coordinator claim can be released for reset and
                // ordinary cancellation without reopening authorization.
                onSettlementNeutralized();
            }
            if (neutralized && creation.staleCreated.kind === 'remote_settlement.v1') {
                const settlement = await this.requestCoordinator.withResponseClaim(
                    input.requestId,
                    async () => await this.settleMediatedPermissionNonAuthorizing({
                        requestId: input.requestId,
                        settlementId: creation.staleCreated.record.settlementId,
                        nativeChoice: creation.staleCreated.record.nativeChoice,
                    }),
                );
                if (settlement === 'unavailable') {
                    return { status: 'rejected', code: 'mediationStateUnavailable' };
                }
            }
            return neutralized
                ? creation.staleRejection
                : { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
        if ('currentnessLost' in creation && creation.currentnessLost) {
            return { status: 'rejected', code: 'requestNotPending' };
        }
        if ('claimLost' in creation && creation.claimLost) {
            return creation.claimLost.status === 'conflict'
                ? { status: 'rejected', code: 'decisionConflict' }
                : { status: 'rejected', code: 'requestNotPending' };
        }
        if ('admission' in creation && creation.admission) {
            return creation.admission.status === 'sessionGrantCapacityExceeded'
                ? { status: 'rejected', code: 'sessionGrantCapacityExceeded' }
                : { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const created = creation.created;
        if (created.status === 'unavailable') {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (created.status === 'conflict') {
            const afterConflict = await recordStore.read({ identity, signal: params.signal });
            if (params.signal?.aborted) return { status: 'rejected', code: 'canceled' };
            if (afterConflict.status === 'found') {
                const outcome = this.resolveRemoteMediationRecordOutcome(
                    afterConflict.stored,
                    input,
                    mediator,
                    'alreadyApplied',
                );
                if (outcome.status === 'rejected') return outcome;
                onSettlementPersisted();
                const replayRejection = await this.replayRemoteMediationCompletionAfterHydration({
                    stored: afterConflict.stored,
                    input,
                    mediator,
                    outcome,
                    store: recordStore,
                    session: recordSession,
                    sessionId: recordSessionId,
                    mustComplete: false,
                    onGrantNeutralized: onSettlementNeutralized,
                });
                return replayRejection ?? outcome;
            }
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }

        const applied = this.resolveRemoteMediationRecordOutcome(created.stored, input, mediator, 'applied');
        if (applied.status === 'rejected') {
            logger.debug(`${this.getLogPrefix()} Remote permission record writer returned a non-matching created row`);
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const replayRejection = await this.replayRemoteMediationCompletionAfterHydration({
            stored: created.stored,
            input,
            mediator,
            outcome: applied,
            store: recordStore,
            session: recordSession,
            sessionId: recordSessionId,
            mustComplete: true,
            onGrantNeutralized: onSettlementNeutralized,
        });
        return replayRejection ?? applied;
    }

    /**
     * Hydration can recover the same durable response claim. Complete that
     * scan before taking the local response claim, then retain the captured
     * ledger through replay so a session swap fails closed rather than waiting
     * on its replacement hydration under the claim.
     */
    private async replayRemoteMediationCompletionAfterHydration(params: Readonly<{
        stored: PermissionMediationStoredRecord;
        input: SessionPermissionRemoteRespondInputV1;
        mediator: Readonly<{ pluginId: string; contributionLocalId: string }>;
        outcome: Exclude<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>>;
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        /** A newly-created row must complete this still-live request. */
        mustComplete: boolean;
        /** A successful stale-grant revocation is durable without this claim. */
        onGrantNeutralized: () => void;
    }>): Promise<Extract<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>> | null> {
        const ledger = {
            store: params.store,
            session: params.session,
            sessionId: params.sessionId,
        } as const;
        if (
            params.stored.kind === 'remote_grant.v1'
            && (
                !this.isCurrentRemoteMediationLedger(ledger)
                || !await this.ensureRemoteMediationGrantsHydrated()
                || !this.isCurrentRemoteMediationLedger(ledger)
            )
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        return await this.requestCoordinator.withResponseClaim(
            params.input.requestId,
            async () => await this.replayRemoteMediationCompletionIfPending({
                ...params,
                ...(params.stored.kind === 'remote_grant.v1'
                    ? { skipRemoteMediationGrantHydration: true }
                    : {}),
            }),
        );
    }

    /**
     * A durable mediation row is the terminal decision claim, but it is not
     * itself the permission completion owner. If the process is interrupted
     * between creating that row and completing the coordinator, a retry must
     * drive the same coordinator path rather than reporting an idempotent
     * success while the original request remains pending.
     *
     * This is deliberately a no-op for an already-completed or no-longer-live
     * request. The stored row remains the idempotency result in that case; it
     * must not recreate a completion from stale state.
     */
    private async replayRemoteMediationCompletionIfPending(params: Readonly<{
        stored: PermissionMediationStoredRecord;
        input: SessionPermissionRemoteRespondInputV1;
        mediator: Readonly<{ pluginId: string; contributionLocalId: string }>;
        outcome: Exclude<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>>;
        store: PermissionMediationRecordStore;
        session: ApiSessionClient;
        sessionId: string;
        /** A newly-created row must complete this still-live request. */
        mustComplete: boolean;
        /** Avoid waiting on the hydration promise that is replaying this row. */
        skipRemoteMediationGrantHydration?: boolean;
        /** Hydration publishes the fully reconciled active map as one step. */
        deferRemoteMediationGrantActivation?: boolean;
        /** A successful stale-grant revocation is durable without this claim. */
        onGrantNeutralized: () => void;
    }>): Promise<Extract<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>> | null> {
        const ledger = {
            store: params.store,
            session: params.session,
            sessionId: params.sessionId,
        } as const;
        if (!this.isCurrentRemoteMediationLedger(ledger)) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }

        const staleRecordRejection = async (
            rejection: Extract<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>>,
        ): Promise<Extract<SessionPermissionRemoteRespondOutputV1, Readonly<{ status: 'rejected' }>> | null> => {
            const live = this.requestCoordinator.getResponseContext(params.input.requestId);
            if (!live || resolveAgentRequestKind(live.toolName, live.kind, live.questionV1) !== 'permission') {
                return params.mustComplete
                    ? { status: 'rejected', code: 'requestNotPending' }
                    : null;
            }
            const neutralized = await this.neutralizeStaleMediatedPermissionRecord({
                ...ledger,
                stored: params.stored,
            });
            if (neutralized && params.stored.kind === 'remote_grant.v1') {
                params.onGrantNeutralized();
            }
            if (neutralized && params.stored.kind === 'remote_settlement.v1') {
                const settlement = await this.settleMediatedPermissionNonAuthorizing({
                    requestId: params.input.requestId,
                    settlementId: params.stored.record.settlementId,
                    nativeChoice: params.stored.record.nativeChoice,
                });
                if (settlement === 'unavailable') {
                    return { status: 'rejected', code: 'mediationStateUnavailable' };
                }
            }
            return neutralized
                ? rejection
                : { status: 'rejected', code: 'mediationStateUnavailable' };
        };

        if (params.stored.kind === 'remote_grant.v1' && !params.skipRemoteMediationGrantHydration) {
            if (!await this.ensureRemoteMediationGrantsHydrated() || !this.isCurrentRemoteMediationLedger(ledger)) {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
        }

        // The row records an admitted answer; it finishes without a fresh
        // policy decision. Resolve request/turn/source custody once, after
        // hydration, immediately before completion or grant activation.
        const legacyPending = this.pendingRequests.get(params.input.requestId);
        const context: PermissionRequestCoordinatorContext | null = this.requestCoordinator.getResponseContext(params.input.requestId)
            ?? (legacyPending
                ? {
                    requestId: params.input.requestId,
                    toolName: legacyPending.toolName,
                    toolInput: legacyPending.input,
                    createdAt: Date.now(),
                    ...(legacyPending.owner ? { owner: legacyPending.owner } : {}),
                    sourceLocalId: null,
                    correlation: 'record' as const,
                    status: 'live' as const,
                }
                : null);
        if (!context || resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) !== 'permission') {
            return params.mustComplete
                ? { status: 'rejected', code: 'requestNotPending' }
                : null;
        }
        const sourceAuthority = context.owner?.sourceAuthority;
        if (!matchesMediatedPermissionTurnId(context.turnId, params.input) || !sourceAuthority || !matchesRemoteMediationSourceAuthority(
            sourceAuthority,
            params.input,
            params.mediator.pluginId,
        )) {
            return await staleRecordRejection({ status: 'rejected', code: 'requestNotFound' });
        }

        let completionStored = params.stored;
        if (params.stored.kind === 'remote_grant.v1') {
            // The record CAS and ordinary AgentState completion are separate
            // durable operations. Re-read the exact row while this request's
            // coordinator claim is held so a completed revoke cannot be
            // followed by activation from the stale create result.
            const current = await params.store.read({ identity: params.stored.identity });
            if (!this.isCurrentRemoteMediationLedger(ledger) || current.status === 'unavailable') {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            if (current.status !== 'found' || current.stored.kind !== 'remote_grant.v1') {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            const originalGrant = params.stored.record;
            const currentGrant = current.stored.record;
            if (
                originalGrant.effect.kind !== 'sessionGrant'
                || currentGrant.effect.kind !== 'sessionGrant'
                || currentGrant.settlementId !== originalGrant.settlementId
                || currentGrant.effect.grantId !== originalGrant.effect.grantId
            ) {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            if (currentGrant.revoked) {
                const settlement = await this.settleMediatedPermissionNonAuthorizing({
                    requestId: currentGrant.requestId,
                    settlementId: currentGrant.settlementId,
                    nativeChoice: currentGrant.nativeChoice,
                });
                if (settlement === 'unavailable') {
                    return { status: 'rejected', code: 'mediationStateUnavailable' };
                }
                params.onGrantNeutralized();
                return { status: 'rejected', code: 'requestNotPending' };
            }
            if (current.stored.revision !== params.stored.revision) {
                return { status: 'rejected', code: 'mediationStateUnavailable' };
            }
            completionStored = current.stored;
        }
        const completionIsCurrent = () => (
            completionStored.identity.sessionId === ledger.sessionId
            && this.isCurrentRemoteMediationLedger(ledger)
        );
        if (!completionIsCurrent()) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        const routed = await this.handleIncomingPermissionResponse({
            id: completionStored.record.requestId,
            turnId: completionStored.record.turnId,
            // A press recorded before this request was made belongs to an earlier one with the same ID.
            ...(completionStored.record.createdAtMs >= context.createdAt ? { requestCreatedAt: context.createdAt } : {}),
            approved: completionStored.record.decision === 'allow',
            decision: completionStored.record.decision === 'allow' ? 'approved' : 'denied',
            ...(completionStored.record.nativeChoice ? { nativeChoice: completionStored.record.nativeChoice } : {}),
        }, {
            expectedRequestKind: 'permission',
            admittedRemoteRecord: completionStored,
            isCurrent: completionIsCurrent,
        });
        const completed = routed.status === 'resolved';
        if (!completed && params.mustComplete) {
            // Lifecycle cancellation may win after the System Record CAS but
            // while the ordinary AgentState terminal write is in flight. The
            // coordinator's durable canceled result is then authoritative;
            // remove this newly-created nonauthorizing row through the same
            // ledger owner so an exact retry cannot report it as applied.
            const neutralized = await this.neutralizeStaleMediatedPermissionRecord({
                ...ledger,
                stored: completionStored,
            });
            if (neutralized) params.onGrantNeutralized();
            return neutralized
                ? { status: 'rejected', code: 'requestNotPending' }
                : { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (!completionIsCurrent()) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (
            completed
            && completionStored.kind === 'remote_grant.v1'
            && !params.deferRemoteMediationGrantActivation
            && !this.addRemoteMediationGrant(completionStored, this.activeRemoteMediationGrants)
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        return null;
    }

    private async settleMediatedPermissionNonAuthorizing(params: Readonly<{
        requestId: string;
        settlementId?: string;
        nativeChoice?: NativePermissionChoiceAnswerV1;
    }>): Promise<'completed' | 'not_pending' | 'unavailable'> {
        const legacyPending = this.pendingRequests.get(params.requestId);
        const context: PermissionRequestCoordinatorContext | null = this.requestCoordinator.getResponseContext(params.requestId)
            ?? (legacyPending
                ? {
                    requestId: params.requestId,
                    toolName: legacyPending.toolName,
                    toolInput: legacyPending.input,
                    createdAt: Date.now(),
                    ...(legacyPending.owner ? { owner: legacyPending.owner } : {}),
                    sourceLocalId: null,
                    correlation: 'record' as const,
                    status: 'live' as const,
                }
                : null);
        if (!context || resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) !== 'permission') return 'not_pending';
        // Neutralization retires the admitted occurrence, never a replacement
        // that reused its request id while the remote record was committing.
        if ((context.nativeChoices !== undefined || params.nativeChoice !== undefined)
            && (!context.nativeChoices || context.nativeChoices.requirementId !== params.nativeChoice?.requirementId)) {
            return 'not_pending';
        }

        const completed = await this.handlePermissionResponseWithContext({
            response: {
                id: params.requestId,
                approved: false,
                decision: 'denied',
            },
            context,
            legacyPending,
            ...(params.settlementId ? { remoteMediationSettlementId: params.settlementId } : {}),
        });
        if (completed) return 'completed';
        return this.requestCoordinator.getResponseContext(params.requestId) ? 'unavailable' : 'not_pending';
    }

    private resolveRemoteMediationRecordOutcome(
        stored: PermissionMediationStoredRecord,
        input: SessionPermissionRemoteRespondInputV1,
        mediator: Readonly<{ pluginId: string; contributionLocalId: string }>,
        status: 'applied' | 'alreadyApplied',
    ): SessionPermissionRemoteRespondOutputV1 {
        const record = stored.record;
        const expectedIdentity = mediationRecordIdentity(input);
        if (
            mediationRecordIdentityKey(stored.identity) !== mediationRecordIdentityKey(expectedIdentity)
            || record.turnId !== stored.identity.turnId
            || record.requestId !== stored.identity.requestId
        ) {
            return { status: 'rejected', code: 'mediationStateUnavailable' };
        }
        if (!matchesRemoteMediationSourceAuthority(record.sourceAuthority, input, mediator.pluginId)) {
            return { status: 'rejected', code: 'requestNotFound' };
        }
        if (
            record.requestId !== input.requestId
            || record.turnId !== input.turnId
            || record.idempotencyKey !== input.idempotencyKey
            || record.decision !== input.decision
            || record.requestedScope !== input.scope
            || !isDeepStrictEqual(record.nativeChoice, input.nativeChoice)
            || record.actor.namespace !== input.actor.namespace
            || record.actor.principalId !== input.actor.principalId
            || record.actor.assertedBy.pluginId !== mediator.pluginId
        ) {
            return { status: 'rejected', code: 'decisionConflict' };
        }
        if (stored.kind === 'remote_grant.v1' && record.revoked) {
            // A host-revoked stale grant remains durable audit evidence, but
            // no longer replays or activates through an exact retry.
            return { status: 'rejected', code: 'requestNotPending' };
        }
        if (record.decision === 'deny') {
            return {
                status,
                settlementId: record.settlementId,
                requestId: record.requestId,
                decision: 'deny',
                effect: { kind: 'deny' },
            };
        }
        if (stored.kind === 'remote_settlement.v1' && record.effect.kind === 'allowOnce') {
            return {
                status,
                settlementId: record.settlementId,
                requestId: record.requestId,
                decision: 'allow',
                effect: { kind: 'allowOnce' },
            };
        }
        if (stored.kind === 'remote_grant.v1' && record.effect.kind === 'sessionGrant') {
            return {
                status,
                settlementId: record.settlementId,
                requestId: record.requestId,
                decision: 'allow',
                effect: {
                    kind: 'sessionGrant',
                    grantId: record.effect.grantId,
                    sourceRef: record.sourceAuthority.sourceRef,
                    sourceRevisionOrEpoch: record.sourceAuthority.sourceRevisionOrEpoch,
                    admittedPermissionCeiling: record.sourceAuthority.admittedPermissionCeiling,
                },
            };
        }
        return { status: 'rejected', code: 'decisionConflict' };
    }

    private resolvePresentUserPermissionActor(
        rpcContext: RpcHandlerContext | undefined,
    ): SocketRpcSessionPermissionRespondAuthorizationContext['actor'] | null {
        const authorization = parseSocketRpcAuthorizationContext(rpcContext?.authorization);
        if (
            !authorization
            || authorization.kind !== SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND
            || authorization.sessionId !== this.session.sessionId
        ) {
            return null;
        }
        return authorization.actor;
    }

    /** The one place a waiting question changes hands by a person's choice, called directly or from a kept change. */
    private async changeQuestionHandover(
        change: SessionUserActionHandoverRpcParamsV1,
        { accountId: byAccountId, relationship }: SocketRpcSessionPermissionRespondAuthorizationContext['actor'],
    ): Promise<'applied' | 'permission_request_not_found' | 'handover_recipient_ineligible' | 'handover_owner_required'
        | 'question_handover_taken_back' | AgentQuestionAnswerRefusalV1> {
        if (relationship !== 'owner') return 'handover_owner_required';
        return await this.requestCoordinator.withResponseClaim(change.id, async () => {
            const context = this.requestCoordinator.getResponseContext(change.id);
            const held = context?.currentHandler;
            if (!context || !held || context.createdAt !== change.requestCreatedAt || context.turnId !== change.turnId
                || !isAgentStructuredQuestionRequest(context)) return 'permission_request_not_found';
            const activeLocalId = readSessionQuestionHandoverV1(held)?.localId;
            const retiredHandoverLocalId = held.kind === 'person' ? held.retiredHandoverLocalId : undefined;
            let currentHandler: SessionQuestionHandlerV1;
            if (change.disposition === 'take_back') {
                if (activeLocalId !== change.handoverLocalId) {
                    return retiredHandoverLocalId === change.handoverLocalId && !activeLocalId ? 'applied' : 'permission_request_not_found';
                }
                currentHandler = { kind: 'person', retiredHandoverLocalId: change.handoverLocalId };
            } else {
                const { to, message } = change.handover;
                if (message.localId === retiredHandoverLocalId) return 'question_handover_taken_back';
                currentHandler = { ...to, handover: { ...message, byAccountId },
                    ...(to.kind === 'person' && retiredHandoverLocalId ? { retiredHandoverLocalId } : {}) };
                // The giver can repeat the active giving after a lost reply.
                if (isDeepStrictEqual(held, currentHandler)) return 'applied';
                if (message.localId === activeLocalId || readSessionQuestionHandoverPredecessorV1(held) !== change.handoverLocalId) {
                    return !activeLocalId && retiredHandoverLocalId ? 'question_handover_taken_back' : 'permission_request_not_found';
                }
            }
            if (currentHandler.kind === 'session') {
                const refusal = readAgentQuestionAnswerRefusalV1({
                    kind: 'user_action', questionV1: context.questionV1, questionKind: context.questionKind,
                    isSecret: asksForSecret(context),
                });
                if (refusal) return refusal;
                const readSession = this.session.readQuestionSessionSnapshot?.bind(this.session);
                if (!readSession || !await isQuestionHandoverSession({ sessionId: this.session.sessionId,
                    holderSessionId: currentHandler.sessionId, accountId: byAccountId, readSession,
                }).catch(() => false)) return 'handover_recipient_ineligible';
            }
            return await this.requestCoordinator.changeQuestionHandler({ requestId: change.id, expectedCreatedAt: context.createdAt,
                expectedHandler: held, currentHandler,
            }) ? 'applied' : 'permission_request_not_found';
        });
    }

    private async applyPendingNativeAnswer(
        answer: PendingNativeAnswerV1,
        params: unknown,
    ): Promise<PendingNativeAnswerOutcomeV1 | 'waiting'> {
        const { sessionId, actor } = answer.authorization;
        const isQuestionAnswer = answer.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER;
        const parsed = (isQuestionAnswer ? SessionUserActionAnswerRpcParamsV1Schema
            : SessionPermissionRespondRpcParamsV1Schema).safeParse(params);
        if (sessionId !== this.session.sessionId || !parsed.success
            || !('turnId' in parsed.data) || !TurnIdSchema.safeParse(parsed.data.turnId).success) {
            return 'permission_request_not_found';
        }
        if ('disposition' in parsed.data) {
            if (parsed.data.disposition === 'later') return 'permission_response_invalid';
            const changed = await this.changeQuestionHandover(parsed.data, actor);
            return changed === 'handover_recipient_ineligible' || changed === 'handover_owner_required' ? 'permission_response_invalid' : changed;
        }
        if (!isQuestionAnswer) {
            // As for a direct answer: a Happier Action's own confirmation comes first.
            const confirmation = await (this.session as AgentStateRequestStoreBindableSession)
                .respondToSessionActionConfirmation?.(parsed.data, actor);
            if (confirmation === 'resolved') return 'applied';
            if (confirmation === 'invalid' || ('memberStartResult' in parsed.data && parsed.data.memberStartResult)) return 'permission_response_invalid';
        }
        const give = () => this.handleIncomingPermissionResponse(parsed.data, {
            expectedRequestKind: isQuestionAnswer ? 'user_action' : 'permission',
            permissionDecisionActorV1: actor,
            ...(isQuestionAnswer ? { answeredBy: { kind: 'person', accountId: actor.accountId } } : {}),
            pendingNativeOnly: true,
        });
        let outcome = await give();
        // Stopping or restarting the Agent can close its question during the first attempt.
        if (outcome.status === 'not_found' && isQuestionAnswer && isQuestionClosedForKeptAnswer(
            this.session.getAgentStateSnapshot?.()?.completedRequests?.[parsed.data.id])) outcome = await give();
        if (outcome.status === 'resolved') return 'applied';
        if (outcome.status === 'waiting') return 'waiting';
        // The request still waits: the person learns why, as they do from a direct answer.
        return outcome.status === 'invalid' ? outcome.cause ?? 'permission_response_invalid' : 'permission_request_not_found';
    }

    private resolveIncomingPermissionResponse(
        response: PermissionResponse,
        context: PermissionRequestCoordinatorContext,
        relationship?: 'owner' | 'sharedApprover',
        admitted = false,
    ): PermissionResponse | typeof NATIVE_CHOICE_GRANT_UNAVAILABLE | typeof STOP_NOT_OFFERED | 'permission_exceeds_ceiling' | 'policy_denied_field' | null {
        let selected = response;
        let nativeScope: NativePermissionChoicesV1['choices'][number]['scope'] | undefined;
        let nativeChoice: { id: string; source: string } | undefined;
        let grant: NativePermissionChoicesV1['choices'][number]['response'] | null | undefined;
        if (context.nativeChoices !== undefined) {
            const native = resolveNativePermissionChoice(context.nativeChoices, response.nativeChoice
                ?? resolvePlainNativePermissionChoice(context.nativeChoices ?? undefined, response));
            if (!native) return response.nativeChoice === undefined && response.decision === 'abort'
                && context.nativeChoices?.choices.every(choice => choice.decision !== 'abort') ? STOP_NOT_OFFERED : null;
            const { choice } = native;
            nativeScope = choice.scope;
            if (context.nativeChoices) nativeChoice = { id: choice.id, source: context.nativeChoices.source };
            grant = this.requestCoordinator.readNativeChoiceGrant(context.requestId, native.answer.requirementId, choice);
            // An exact offered requirement identifies the native occurrence.
            // Bind choice-only answers to its owned turn; explicit turns still
            // pass through the shared custody check unchanged.
            const turnId = response.turnId ?? context.turnId;
            selected = {
                ...(grant ?? choice.response),
                approved: native.response.approved,
                decision: native.response.decision,
                nativeChoice: native.response.nativeChoice,
                id: response.id,
                ...(turnId !== undefined ? { turnId } : {}),
                ...(response.requestCreatedAt !== undefined ? { requestCreatedAt: response.requestCreatedAt } : {}),
                ...(response.answeringClientCategory !== undefined ? { answeringClientCategory: response.answeringClientCategory } : {}),
            };
        } else if (response.nativeChoice !== undefined || response.approved === undefined
            || !isPermissionResponseAuthorityValid({ response, context })) return null;
        if (!admitted) {
            const authority = evaluatePermissionResponseAuthorityV1({ response: selected, nativeScope, nativeChoice, relationship,
                admitMode: admitPermissionResponseMode });
            if (!authority.allowed) return authority.reason === 'owner_required' ? null : authority.reason;
        }
        // Never deliver a stored (masked) grant: the Agent would apply a different rule.
        return grant === null ? NATIVE_CHOICE_GRANT_UNAVAILABLE : selected;
    }

    private async handleIncomingPermissionResponse(
        response: PermissionResponse,
        options?: Readonly<{
            expectedRequestKind?: 'permission' | 'user_action';
            permissionDecisionActorV1?: PresentUserDecisionActor;
            answeredBy?: SessionQuestionHandlerV1;
            answeredByWorkflow?: SessionMessageProvenanceV2;
            admittedRemoteRecord?: PermissionMediationStoredRecord;
            isCurrent?: () => boolean;
            pendingNativeOnly?: true;
            /** The question's turn is over: its kept answer goes to the Session, as a direct one does. */
            pendingNativeTurnEnded?: true;
        }>,
    ): Promise<PermissionResponseRoutingResult> {
        const admit = async (): Promise<PermissionResponseRoutingResult> => {
            const actor = options?.permissionDecisionActorV1;
            const recordedEarlier = Boolean(options?.pendingNativeOnly || options?.admittedRemoteRecord);
            let context = this.requestCoordinator.getResponseContext(response.id);
            // Establish which request the reply answers before interpreting its choices.
            if (context && !this.matchesResponseOccurrence(response, context, recordedEarlier)) return { status: 'not_found' };
            // An answer to an earlier giving never settles the question for whoever holds it now.
            if (response.handoverLocalId !== undefined) {
                if (context) {
                    if (readSessionQuestionHandoverV1(context.currentHandler)?.localId !== response.handoverLocalId) return { status: 'not_found' };
                } else if (!options?.pendingNativeOnly || options.expectedRequestKind !== 'user_action') {
                    return { status: 'not_found' };
                }
            }
            const completed = !context ? this.session.getAgentStateSnapshot?.()?.completedRequests?.[response.id] : undefined;
            if (options?.pendingNativeOnly) {
                if (!context) {
                    if (response.requestCreatedAt === undefined) return { status: 'not_found' };
                    if (options.expectedRequestKind === 'user_action') {
                        if (!completed || completed.turnId !== response.turnId || completed.createdAt !== response.requestCreatedAt
                            || response.nativeChoice || !actor) return { status: 'not_found' };
                        if (response.handoverLocalId !== undefined) {
                            const holder = completed.currentHandler;
                            if (holder?.kind !== 'person' || holder.accountId !== actor.accountId
                                || holder.handover?.localId !== response.handoverLocalId) return { status: 'not_found' };
                        }
                        // A dismissal carries no words: once its question is finished, by an answer or without one, nothing is left to do.
                        if (response.approved === false) return { status: 'resolved' };
                        if (response.approved !== true) return { status: 'not_found' };
                        const form = { toolName: completed.tool, toolInput: completed.arguments, questionV1: completed.questionV1 };
                        const closedForKeptAnswer = isQuestionClosedForKeptAnswer(completed);
                        if (closedForKeptAnswer && asksForSecret(form)) return { status: 'not_found' };
                        const answered = normalizeStructuredQuestionPermissionAnswers({
                            ...form,
                            answers: response.answers ?? {},
                            ...(response.answerDetails === undefined ? {} : { answerDetails: response.answerDetails }),
                        });
                        if (closedForKeptAnswer) {
                            if (!answered) return { status: 'invalid', cause: QUESTION_ANSWER_MISMATCH };
                            // No Agent waits for it any more, so the person's words go to the Session as a message.
                            return await this.requestStore.completeRequest({
                                requestId: response.id, closedQuestionOccurrence: { createdAt: completed.createdAt },
                                status: 'approved', decision: 'approved', structuredAnswersV1: answered.answers,
                                ...(answered.answerDetails === undefined ? {} : { answerDetails: answered.answerDetails }),
                                ...(options.answeredBy ? { answeredBy: options.answeredBy } : {}),
                                extraCompletedFields: { reason: undefined, ...this.sendAnswerToSession(completed) },
                            }) ? { status: 'resolved' } : { status: 'not_found' };
                        }
                        return answered && completed.status === 'approved' && completed.answeredBy?.kind === 'person'
                            && completed.answeredBy.accountId === actor.accountId && completed.structuredAnswersV1
                            && deepEqual(answered.answers, completed.structuredAnswersV1)
                            && deepEqual(answered.answerDetails, completed.answerDetails)
                            ? { status: 'resolved' } : { status: 'not_found' };
                    }
                } else {
                    const turnId = response.turnId;
                    if (turnId === undefined || turnId !== context.turnId || context.source === HAPPIER_ACTION_REQUEST_SOURCE) {
                        return { status: 'not_found' };
                    }
                    // Bind a legacy response to the occurrence this Session has admitted.
                    response = { ...response, requestCreatedAt: context.createdAt };
                    if (!this.isPendingNativeResponseContext(response, context)) {
                        if (context.responseTarget !== undefined) return { status: 'not_found' };
                        const turnEnded = await this.isSessionTurnKnownEnded(turnId);
                        // Its Agent may have asked again, or withdrawn the request, during that read.
                        context = this.requestCoordinator.getResponseContext(response.id);
                        if (!context || !this.matchesResponseOccurrence(response, context, recordedEarlier)) return { status: 'not_found' };
                        if (!this.isPendingNativeResponseContext(response, context)) {
                            if (!turnEnded) return { status: 'waiting' };
                            if (!isAgentStructuredQuestionRequest(context) || response.approved !== false && asksForSecret(context)) return { status: 'not_found' };
                            options = { ...options, pendingNativeTurnEnded: true };
                        }
                    }
                }
            }
            const completedNativeChoices = NativePermissionChoicesV1Schema.safeParse(completed?.nativeChoices);
            const nativeContext = context ?? (completed?.nativeChoices !== undefined ? {
                requestId: response.id, toolName: completed.tool, toolInput: completed.arguments,
                createdAt: completed.createdAt, nativeChoices: completedNativeChoices.success ? completedNativeChoices.data : null,
                ...(completed.turnId !== undefined ? { turnId: completed.turnId } : {}),
                sourceLocalId: null, correlation: 'agent_state' as const, status: 'agent_state_only' as const,
            } : null);
            if (nativeContext) {
                const canonical = this.resolveIncomingPermissionResponse(response, nativeContext,
                    actor?.kind === 'accountUser' ? actor.relationship : undefined, Boolean(options?.admittedRemoteRecord));
                if (typeof canonical === 'string') return { status: 'invalid', cause: canonical };
                if (!canonical) return { status: 'invalid' };
                response = canonical;
            } else if (response.nativeChoice !== undefined) return { status: 'not_found' };
            const result = actor ? this.buildPermissionResult(response, context) : null;
            const responseTurnId = TurnIdSchema.safeParse(response.turnId);
            const contextTurnId = context?.turnId;
            const hasMatchingTurnCustody = context
                ? contextTurnId
                    ? responseTurnId.success && responseTurnId.data === contextTurnId
                    : typeof response.turnId === 'undefined'
                : true;
            const claim: PermissionResponseClaim | null = actor && result && options?.expectedRequestKind !== 'user_action'
                ? {
                    version: 1,
                    origin: 'presentUser',
                    ...(response.nativeChoice ? { nativeChoice: response.nativeChoice } : {}),
                    actor,
                    ...(contextTurnId
                        ? { turnId: contextTurnId }
                        : responseTurnId.success
                            ? { turnId: responseTurnId.data }
                            : {}),
                    decision: result.decision,
                    scope: result.decision === 'approved_for_session' ? 'session' : 'request',
                }
                : null;
            const routeSettledClaim = (settled: PermissionResponseClaimSettlement): PermissionResponseRoutingResult => {
                if (settled.status === 'rejoined') return { status: 'resolved' };
                if (options?.expectedRequestKind === 'permission' && settled.status === 'conflict' && settled.decision) {
                    return { status: 'not_found', decision: settled.decision };
                }
                return { status: 'not_found' };
            };
            if (!context && claim) {
                const settled = this.requestCoordinator.readCompletedResponseClaim({
                    requestId: response.id,
                    requestCreatedAt: response.requestCreatedAt,
                    claim,
                });
                if (settled.status !== 'not_settled') return routeSettledClaim(settled);
            }
            const isPresentPermissionResponse = Boolean(
                actor
                && context
                && hasMatchingTurnCustody
                && options?.expectedRequestKind !== 'user_action'
                && resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) === 'permission'
                && (response.nativeChoice !== undefined || isPermissionResponseAuthorityValid({ response, context })),
            );
            if (actor && context && options?.expectedRequestKind !== 'user_action' && !hasMatchingTurnCustody) {
                return { status: 'not_found' };
            }
            const pending = this.pendingRequests.get(response.id);
            const feedback = response.nativeChoice?.feedback;
            const admitPlanRevision = pending?.causalPermissionContext?.admitPlanRevision;
            const revisionWords = admitPlanRevision && response.decision === 'denied'
                && typeof feedback === 'string' && isNativePlanRevisionFeedback(feedback) ? feedback : undefined;
            if (revisionWords !== undefined && actor?.kind === 'accountUser' && actor.relationship !== 'owner') {
                return { status: 'invalid', cause: 'policy_denied_field' };
            }
            if (!isPresentPermissionResponse || !actor || !claim) {
                return await this.handleIncomingPermissionResponseUnclaimed(response, options);
            }

            if (context?.status === 'live' && pending?.coordinatorManaged && !pending.acknowledgeDecisionApplication
                && !context.responseTarget && !options?.admittedRemoteRecord
                && context.source !== HAPPIER_ACTION_REQUEST_SOURCE && response.nativeChoice === undefined) {
                // The provider consumes the result only after the terminal CAS.
                // There is no pre-completion effect to protect with a separate claim.
                return await this.handleIncomingPermissionResponseUnclaimed(response, {
                    ...options, directResponse: { occurrence: context, claim },
                });
            }
            const acquisition = await this.requestCoordinator.acquireResponseClaim({
                requestId: response.id,
                claim,
            });
            if (acquisition.status === 'conflict') {
                return { status: 'not_found' };
            }
            if (acquisition.status === 'not_pending') {
                const settled = this.requestCoordinator.readCompletedResponseClaim({
                    requestId: response.id,
                    requestCreatedAt: response.requestCreatedAt,
                    claim,
                });
                return routeSettledClaim(settled);
            }

            let responseCompleted = false;
            try {
                if (admitPlanRevision && revisionWords !== undefined && actor.kind === 'accountUser' && actor.relationship === 'owner') {
                    const admission = await admitPlanRevision(response.id, revisionWords, actor.accountId);
                    if (admission.status !== 'accepted' && admission.status !== 'alreadyAccepted') {
                        return { status: 'invalid', failureCause: ('failureCause' in admission ? admission.failureCause : undefined)
                            ?? { phase: 'session.input.admission', errorCode: admission.code, errorClass: 'RpcError', httpStatus: null } };
                    }
                }
                const routed = await this.handleIncomingPermissionResponseUnclaimed(response, options);
                responseCompleted = routed.status === 'resolved';
                return routed;
            } finally {
                if (!responseCompleted) {
                    await this.requestCoordinator.releaseResponseClaim({
                        requestId: response.id,
                        claim,
                    });
                }
            }
        };
        return options?.admittedRemoteRecord ? await admit()
            : await this.requestCoordinator.withResponseClaim(response.id, admit);
    }

    /** An answer recorded earlier may be meant for a request that this one replaced; a direct one is for what is shown now. */
    private matchesResponseOccurrence(
        response: PermissionResponse,
        context: PermissionRequestCoordinatorContext,
        recordedEarlier: boolean,
    ): boolean {
        return (response.turnId === undefined || response.turnId === context.turnId)
            && (response.requestCreatedAt === undefined
                ? !recordedEarlier || !this.requestStore.hasReplacedRequestOccurrence(response.id, context.turnId, context.createdAt)
                : response.requestCreatedAt === context.createdAt);
    }

    /**
     * Without an answer of the Home the turn may still run, so only its answer ends one. The Home refuses a late end
     * of a turn that a later one followed, so only the latest turn counts as running.
     */
    private async isSessionTurnKnownEnded(turnId: string): Promise<boolean> {
        const projection = await this.session.readSessionTurnsProjection?.().catch(() => null);
        return projection != null && !(projection.latestTurnId === turnId
            && projection.turns.some(turn => turn.turnId === turnId && turn.status === 'in_progress'));
    }

    private isPendingNativeResponseContext(
        response: PermissionResponse,
        context: PermissionRequestCoordinatorContext | null,
        turnEnded = false,
    ): boolean {
        // A target takes the answer itself: a question of Happier's own is delivered whenever its Session can,
        // any other target (a Run) must be here now. A request of the Agent itself needs its live waiter,
        // except a question whose turn is over.
        const target = context?.responseTarget;
        return context !== null && context.turnId === response.turnId
            && response.requestCreatedAt !== undefined && context.createdAt === response.requestCreatedAt
            && context.source !== HAPPIER_ACTION_REQUEST_SOURCE
            && (context.status === 'live' || (target
                ? target.kind === 'session_question_answer' || this.requestStore.hasResponseTargetHandler(target.kind)
                : turnEnded && isAgentStructuredQuestionRequest(context)));
    }

    private async handleIncomingPermissionResponseUnclaimed(
        response: PermissionResponse,
        options?: Readonly<{
            expectedRequestKind?: 'permission' | 'user_action';
            permissionDecisionActorV1?: PresentUserDecisionActor;
            answeredBy?: SessionQuestionHandlerV1;
            answeredByWorkflow?: SessionMessageProvenanceV2;
            admittedRemoteRecord?: PermissionMediationStoredRecord;
            isCurrent?: () => boolean;
            pendingNativeOnly?: true;
            pendingNativeTurnEnded?: true;
            directResponse?: PermissionRequestCoordinatorCompletedRequest['directResponse'];
        }>,
    ): Promise<PermissionResponseRoutingResult> {
        const legacyPending = this.pendingRequests.get(response.id);
        const context: PermissionRequestCoordinatorContext | null = this.requestCoordinator.getResponseContext(response.id)
            ?? (legacyPending
                ? {
                    requestId: response.id,
                    toolName: legacyPending.toolName,
                    toolInput: legacyPending.input,
                    createdAt: Date.now(),
                    ...(legacyPending.owner ? { owner: legacyPending.owner } : {}),
                    sourceLocalId: null,
                    correlation: 'record' as const,
                    status: 'live' as const,
                }
                : null);
        if (!context || (options?.pendingNativeOnly
            && !this.isPendingNativeResponseContext(response, context, options.pendingNativeTurnEnded))) {
            logger.debug(
                `${this.getLogPrefix()} Permission response received without pending request and without agentState request; ignored`,
            );
            return { status: 'not_found' };
        }
        if (!this.matchesResponseOccurrence(response, context, Boolean(options?.pendingNativeOnly || options?.admittedRemoteRecord))) {
            return { status: 'not_found' };
        }
        const responseTurnId = response.turnId;
        const expectedQuestionOccurrence = isAgentStructuredQuestionRequest(context) ? context : undefined;
        const isCurrent = responseTurnId !== undefined || response.nativeChoice !== undefined
            ? () => {
                if (options?.isCurrent && !options.isCurrent()) return false;
                if (options?.pendingNativeOnly
                    && !this.isPendingNativeResponseContext(response, this.requestCoordinator.getResponseContext(response.id),
                        options.pendingNativeTurnEnded)) return false;
                // The terminal writer checks currentness before removing the request.
                const current = this.requestStore.readOutstandingRequest(response.id);
                return (responseTurnId === undefined || current?.turnId === responseTurnId)
                    && (response.requestCreatedAt === undefined || current?.createdAt === response.requestCreatedAt)
                    && (response.nativeChoice === undefined || current?.nativeChoices?.requirementId === response.nativeChoice.requirementId);
            }
            : options?.isCurrent;
        if (
            options?.expectedRequestKind
            && resolvePendingRequestAttentionReasonV1({
                kind: resolveAgentRequestKind(context.toolName, context.kind, context.questionV1), source: context.source,
            }) !== `${options.expectedRequestKind}_required`
        ) {
            logger.debug(`${this.getLogPrefix()} Permission response arrived on the wrong RPC route; ignored`);
            return { status: 'not_found' };
        }
        if (response.nativeChoice === undefined && !isPermissionResponseAuthorityValid({ response, context })) {
            logger.debug(`${this.getLogPrefix()} Permission response authority did not match the current request; ignored`);
            return { status: 'invalid' };
        }

        let questionCompletion: QuestionResponseCompletion | undefined;
        if (response.answerConsentOutcome !== undefined) {
            const actor = options?.permissionDecisionActorV1;
            if (actor?.kind !== 'accountUser' || actor.relationship !== 'owner'
                || !response.approved || !context.questionV1?.proposal) {
                return { status: 'invalid' };
            }
            questionCompletion = { answerConsentOutcome: response.answerConsentOutcome };
        } else if (response.approved && isAgentStructuredQuestionRequest(context)) {
            const answered = normalizeStructuredQuestionPermissionAnswers({
                toolName: context.toolName, toolInput: context.toolInput, questionV1: context.questionV1, answers: response.answers ?? {},
                ...(response.answerDetails === undefined ? {} : { answerDetails: response.answerDetails }),
            });
            if (!answered) return { status: 'invalid', cause: QUESTION_ANSWER_MISMATCH };
            const { completion, ...liveAnswer } = answered;
            questionCompletion = completion;
            response = { ...response, ...liveAnswer, answerDetails: liveAnswer.answerDetails };
        }

        const completed = await this.handlePermissionResponseWithContext({
            response,
            context,
            legacyPending,
            questionCompletion,
            ...(options?.permissionDecisionActorV1 ? {
                permissionDecisionActorV1: options.permissionDecisionActorV1,
            } : {}),
            ...(options?.answeredBy ? { answeredBy: options.answeredBy } : {}),
            ...(options?.answeredByWorkflow ? { answeredByWorkflow: options.answeredByWorkflow } : {}),
            ...(options?.admittedRemoteRecord ? { remoteMediationSettlementId: options.admittedRemoteRecord.record.settlementId } : {}),
            ...(isCurrent ? { isCurrent } : {}),
            ...(options?.directResponse ? { directResponse: options.directResponse } : {}),
            ...(expectedQuestionOccurrence ? { expectedQuestionOccurrence } : {}),
        });
        return completed ? { status: 'resolved' } : { status: 'not_found' };
    }

    /** What sends a question's answer to its Session as a message, once no Agent waits for it. */
    private sendAnswerToSession(question: Readonly<{ questionV1?: unknown; turnId?: string; actionRequestAttributionV1?: unknown }>) {
        return {
            questionV1: question.questionV1 ?? { mode: 'wait', lasting: false, type: 'decision' },
            responseTarget: { kind: 'session_question_answer', sessionId: this.session.sessionId,
                ...(question.turnId ? { sourceTurnId: question.turnId } : {}),
                ...(question.actionRequestAttributionV1 ? { actionRequestAttributionV1: question.actionRequestAttributionV1 } : {}) },
        };
    }

    private async handlePermissionResponseWithContext(params: Readonly<{
        response: PermissionResponse;
        context: PermissionRequestCoordinatorContext;
        legacyPending: PendingRequest | undefined;
        questionCompletion?: QuestionResponseCompletion;
        permissionDecisionActorV1?: import('@happier-dev/protocol/sessions/permissions/v1').SessionPermissionDecisionActorV1;
        answeredBy?: SessionQuestionHandlerV1;
        answeredByWorkflow?: SessionMessageProvenanceV2;
        remoteMediationSettlementId?: string;
        isCurrent?: () => boolean;
    }> & Pick<PermissionRequestCoordinatorCompletedRequest, 'expectedQuestionOccurrence' | 'directResponse'>): Promise<boolean> {
        const {
            response,
            context,
            legacyPending,
            questionCompletion,
            permissionDecisionActorV1,
            answeredBy,
            answeredByWorkflow,
            remoteMediationSettlementId,
            isCurrent,
            expectedQuestionOccurrence,
            directResponse,
        } = params;
        // One point-of-effect policy decision for an approval. A remote answer
        // (settlement id present) was already decided at its admission.
        const currentDecision = response.approved && remoteMediationSettlementId === undefined
            ? legacyPending?.resolveCurrentPermissionDecision?.(
                isNativePlanExit(context.toolName)
                && context.responseTarget?.kind !== 'execution_run_host_bridge'
                && mayCarryPermissionModeAfterPlan(response, permissionDecisionActorV1),
            )
                ?? (context.source !== HAPPIER_ACTION_REQUEST_SOURCE
                    && !legacyPending && context.status === 'agent_state_only'
                    ? this.resolveCurrentPermissionDecisionForOutstandingRequest(context)
                    : undefined)
            : undefined;
        const currentDecisionBlocksApproval =
            currentDecision?.decision === 'denied' || currentDecision?.decision === 'abort';
        const effectiveResponse: PermissionResponse = currentDecision && currentDecisionBlocksApproval
            ? {
                id: response.id,
                ...(response.nativeChoice ? { nativeChoice: response.nativeChoice } : {}),
                approved: false,
                decision: currentDecision.decision,
            }
            : response;
        const responseAllowedTools = effectiveResponse.allowedTools ?? effectiveResponse.allowTools;
        const updatedPermissions = effectiveResponse.updatedPermissions;
        const result = markPermissionRefusalByPerson(
            this.buildPermissionResult(effectiveResponse, context),
            currentDecisionBlocksApproval ? undefined : permissionDecisionActorV1,
        );
        if (!currentDecisionBlocksApproval && currentDecision?.permissionModeAfterPlan !== undefined) {
            result.permissionModeAfterPlan = currentDecision.permissionModeAfterPlan;
        }
        if (currentDecisionBlocksApproval && currentDecision.storedRefusalReason) {
            result.storedRefusalReason = currentDecision.storedRefusalReason;
        }
        if (!this.applyPermissionResponseAnswers(effectiveResponse, result)) {
            throw new Error('Invalid structured question answers');
        }

        const requestSource = { toolName: context.toolName, input: context.toolInput };
        const responseCompletion = this.buildCompletedRequestForResponse(
            effectiveResponse,
            result,
            responseAllowedTools,
            updatedPermissions,
            requestSource,
            currentDecisionBlocksApproval ? undefined : permissionDecisionActorV1,
            remoteMediationSettlementId,
        );
        // The selected Mode revision is shared by the App and daemon.
        let nativeSessionGrantModeVersion: number | null | undefined;
        if (effectiveResponse.approved && effectiveResponse.nativeChoice
            && effectiveResponse.mode === undefined && (responseAllowedTools?.length ?? 0) > 1) {
            const metadata = this.session.getMetadataSnapshot?.();
            nativeSessionGrantModeVersion = (metadata && readAcpSessionModeIntentFromMetadata(metadata)?.updatedAt) ?? null;
        }
        const markedAnswer = effectiveResponse.approved && questionCompletion?.secretAnsweredQuestionIds !== undefined;
        const liveRunTarget = context.responseTarget?.kind === 'execution_run_host_bridge';
        const orphanedQuestionAnswer = effectiveResponse.approved && isAgentStructuredQuestionRequest(context)
            && context.status !== 'live' && !context.responseTarget;
        if (markedAnswer && context.status !== 'live' && !liveRunTarget) {
            await this.completePendingPermissionRequest(effectiveResponse.id, context, { decision: 'abort' }, {
                status: 'canceled',
                decision: 'abort',
                extraCompletedFields: { responseTarget: undefined },
                ...(isCurrent ? { isCurrent } : {}),
                ...(expectedQuestionOccurrence ? { expectedQuestionOccurrence } : {}),
                ...(directResponse ? { directResponse } : {}),
            });
            return false;
        }
        const askedFor = orphanedQuestionAnswer
            ? this.session.getAgentStateSnapshot?.()?.requests?.[context.requestId]?.actionRequestAttributionV1 : undefined;
        const completedRequest = {
            ...responseCompletion,
            ...(effectiveResponse.approved && questionCompletion ? questionCompletion : {
                ...(result.answers ? { structuredAnswersV1: result.answers } : {}),
                ...(result.answerDetails === undefined ? {} : { answerDetails: result.answerDetails }),
            }),
            ...(markedAnswer && liveRunTarget && result.answers ? {
                liveQuestionAnswer: { answers: result.answers,
                    ...(result.answerDetails === undefined ? {} : { answerDetails: result.answerDetails }) },
            } : {}),
            ...(answeredBy ? { answeredBy } : {}),
            ...(orphanedQuestionAnswer || nativeSessionGrantModeVersion !== undefined || answeredByWorkflow ? { extraCompletedFields: {
                ...responseCompletion.extraCompletedFields,
                ...(effectiveResponse.approved && answeredByWorkflow ? { answeredByWorkflow } : {}),
                ...(nativeSessionGrantModeVersion !== undefined ? { nativeSessionGrantModeVersion } : {}),
                ...(orphanedQuestionAnswer ? { questionKind: context.questionKind,
                    ...this.sendAnswerToSession({ ...context, ...(askedFor ? { actionRequestAttributionV1: askedFor } : {}) }) } : {}),
            } } : {}),
            ...(isCurrent ? { isCurrent } : {}),
            ...(expectedQuestionOccurrence ? { expectedQuestionOccurrence } : {}),
            ...(directResponse ? { directResponse } : {}),
        };
        const completed = await this.completePendingPermissionRequest(
            effectiveResponse.id,
            context,
            result,
            completedRequest,
        );

        if (!completed && (expectedQuestionOccurrence || !legacyPending || legacyPending.coordinatorManaged)) {
            logger.debug(`${this.getLogPrefix()} Permission response did not complete any pending request`);
            return false;
        }
        // `isCurrent` already fences the incumbent AgentState terminal write.
        // A successful completion removes the live request by design, so a
        // second check afterwards must not reinterpret that committed answer
        // as a stale rejection (notably for remote AskUserQuestion answers).
        if (!completed && isCurrent && !isCurrent()) return false;

        if (context.source !== HAPPIER_ACTION_REQUEST_SOURCE) this.applyPermissionResponseSideEffects({
            response: effectiveResponse,
            result,
            responseAllowedTools,
            updatedPermissions,
            requestSource,
            ...(context.owner ? { owner: context.owner } : {}),
            answeredFromChat: remoteMediationSettlementId !== undefined,
            ...(nativeSessionGrantModeVersion !== undefined ? { nativeSessionGrantModeVersion } : {}),
            debugMessage:
                context.correlation === 'agent_state'
                    ? 'Permission response received without pending request; finalized agentState best-effort'
                    : `Permission ${effectiveResponse.approved ? 'approved' : 'denied'} for ${context.toolName}`,
        });

        if (!legacyPending?.coordinatorManaged && this.pendingRequests.has(effectiveResponse.id)) {
            this.pendingRequests.delete(effectiveResponse.id);
            legacyPending?.resolve(result);
        }

        if (effectiveResponse.approved && context.source !== HAPPIER_ACTION_REQUEST_SOURCE) {
            this.autoApproveNowAllowedPendingRequests(effectiveResponse.id);
        }

        return completed || Boolean(legacyPending && !legacyPending.coordinatorManaged);
    }

    private autoApproveNowAllowedPendingRequests(excludePermissionId: string): void {
        for (const [permissionId, pending] of this.pendingRequests.entries()) {
            if (permissionId === excludePermissionId) continue;
            if (resolveAgentRequestKind(pending.toolName) !== 'permission') continue;
            const resolveCurrentPermissionDecision = (): PermissionResult | null => {
                const answer = this.resolveSessionAnswerForPendingRequest(pending);
                if (!answer) return null;
                const current = pending.resolveCurrentPermissionDecision?.();
                return current?.decision === 'denied' || current?.decision === 'abort' ? current : answer;
            };
            const currentResult = resolveCurrentPermissionDecision();
            if (!currentResult) continue;

            this.resolvePendingPermissionRequest(
                permissionId,
                currentResult,
                undefined,
                resolveCurrentPermissionDecision,
            );
        }
    }

    /** What an earlier Session answer says about a request that is already waiting. */
    protected resolveSessionAnswerForPendingRequest(pending: PendingRequest): PermissionResult | null {
        return pending.nativeChoices === undefined
            && this.isGrantedForSessionForOwner(pending.toolName, pending.input, pending.owner, pending.causalPermissionContext)
            ? { decision: 'approved' } : null;
    }

    protected isAllowedForSession(toolName: string, input: unknown): boolean {
        return this.isGrantedForSessionForOwner(toolName, input, null)
            || this.isAllowedBySessionToolPolicy(toolName, input);
    }

    private readPermissionToolCallLink(context: AcpPermissionCallContext | undefined) {
        if (!context?.toolCallId) return context?.sidechainId ? { sidechainId: context.sidechainId } : {};
        const { toolCallId, sidechainId } = context;
        const turnId = resolvePermissionRequestTurnId(context);
        return {
            toolCallId,
            ...(turnId ? { turnId } : {}),
            ...(sidechainId ? { sidechainId } : {}),
        };
    }

    protected recordAutoDecision(
        toolCallId: string,
        toolName: string,
        input: unknown,
        decision: PermissionResult['decision'],
        options?: Readonly<{
            owner?: PermissionRequestOwner | null;
            source?: string | null;
            reason?: string;
            isCurrent?: () => boolean;
            causalPermissionContext?: AcpPermissionCallContext;
            signal?: AbortSignal;
        }>,
    ): Promise<boolean> {
        const allowedTools = decision === 'approved_for_session'
            ? [makeToolIdentifier(toolName, input)].filter(identifier => identifier !== null)
            : undefined;
        const owner = normalizePermissionRequestOwner(options?.owner);
        const source = typeof options?.source === 'string' ? options.source.trim() : '';
        return this.requestStore.recordCompletedRequest({
            requestId: toolCallId,
            toolName,
            toolInput: input,
            status: decision === 'denied' || decision === 'abort' ? 'denied' : 'approved',
            decision,
            allowedTools,
            ...(options?.reason !== undefined ? { reason: options.reason } : {}),
            ...(source ? { source } : {}),
            ...(owner ? { owner } : {}),
            ...(options?.isCurrent ? { isCurrent: options.isCurrent } : {}),
            signal: options?.signal,
            ...this.readPermissionToolCallLink(options?.causalPermissionContext),
        });
    }

    /**
     * Direct automatic paths do not first create a pending request, but their
     * AgentState terminal write is still asynchronous. Reuse the pending
     * automatic path's current-decision callback at that writer boundary so
     * Agent-specific handlers only supply their existing policy resolver.
     */
    protected resolveAndRecordAutoDecision(params: Readonly<{
        toolCallId: string;
        toolName: string;
        input: unknown;
        resolve: () => PermissionResult | null;
        options?: Readonly<{
            owner?: PermissionRequestOwner | null;
            source?: string | null;
            causalPermissionContext?: AcpPermissionCallContext;
            signal?: AbortSignal;
        }>;
    }>): Promise<PermissionResult | null> | null {
        // Keep the existing pending-request admission synchronous when this
        // policy has no automatic answer. Only a real automatic answer needs
        // the asynchronous AgentState terminal write/currentness loop.
        const initialCandidate = params.resolve();
        if (!initialCandidate) return null;

        const { toolCallId, toolName, input, options } = params;
        const owner = resolvePermissionRequestOwner({ owner: options?.owner, causalPermissionContext: options?.causalPermissionContext });
        return this.withPendingRequestPreparation({
            requestId: toolCallId, toolName, input, owner: owner ?? undefined,
            causalPermissionContext: options?.causalPermissionContext,
            signal: options?.signal,
        }, async (assertCurrent, signal) => {
            let candidate = initialCandidate;
            while (true) {
                let candidateIsCurrent = true;
                const reason = candidate.storedRefusalReason ?? candidate.rationale;
                const recorded = await this.recordAutoDecision(
                    params.toolCallId,
                    params.toolName,
                    params.input,
                    candidate.decision,
                    {
                        ...(params.options?.owner ? { owner: params.options.owner } : {}),
                        ...(params.options?.source ? { source: params.options.source } : {}),
                        causalPermissionContext: options?.causalPermissionContext,
                        signal,
                        ...(reason !== undefined ? { reason } : {}),
                        isCurrent: () => {
                            const current = params.resolve();
                            candidateIsCurrent = current !== null && isDeepStrictEqual(current, candidate);
                            return candidateIsCurrent;
                        },
                    },
                );
                assertCurrent();
                if (recorded) return candidate;
                // An opaque first-answer claim also makes the writer return false.
                // Only retry when the false result was caused by this automatic
                // decision losing currentness; otherwise leave the live request to
                // its existing terminal owner.
                if (candidateIsCurrent) return null;
                const nextCandidate = params.resolve();
                if (!nextCandidate) return null;
                candidate = nextCandidate;
            }
        });
    }

    protected readSessionToolConfinement(toolName: string, input: unknown): 'listed' | 'denied' | undefined {
        return readSessionToolConfinement(this.session.getMetadataSnapshot?.(), toolName, input);
    }

    protected isAllowedBySessionToolPolicy(toolName: string, input: unknown): boolean {
        return isToolAllowedForSession(this.session.getMetadataSnapshot?.()?.allowedTools ?? [], toolName, input);
    }

    protected isGrantedForSessionForOwner(
        toolName: string,
        input: unknown,
        owner: PermissionRequestOwner | null | undefined,
        _context?: AcpPermissionCallContext,
    ): boolean {
        return isToolAllowedForSession(this.getAllowedToolIdentifiersForOwner(owner), toolName, input);
    }

    private recordSessionToolApprovals(
        owner: unknown,
        modeVersion: number | null | undefined,
        restoreModeVersion?: number | null,
    ): { add(identifier: string): void } {
        const approvals = this.getSessionToolApprovals(owner);
        return { add(identifier) {
            const previous = approvals.get(identifier);
            // An unscoped approval wins. On replay keep the group for the restored Mode regardless of row order.
            if (approvals.has(identifier) && previous === undefined) return;
            if (modeVersion !== undefined && restoreModeVersion !== undefined && previous === restoreModeVersion) return;
            approvals.set(identifier, modeVersion);
        } };
    }

    protected getAllowedToolIdentifiersForOwner(owner: unknown, askFirstModeVersion?: number) {
        const approvals = this.getSessionToolApprovals(owner);
        const has = (identifier: string) => {
            const approvedModeVersion = approvals.get(identifier);
            if (approvedModeVersion === undefined) return approvals.has(identifier);
            return askFirstModeVersion === undefined || approvedModeVersion === askFirstModeVersion;
        };
        return {
            has,
            *[Symbol.iterator]() {
                for (const identifier of approvals.keys()) {
                    if (has(identifier)) yield identifier;
                }
            },
        };
    }

    private getSessionToolApprovals(owner: unknown): typeof this.allowedToolIdentifiers {
        const normalizedOwner = normalizePermissionRequestOwner(owner);
        // A chat's request with no owner of its own carries its mediator's name. A person's answer to it in the App is
        // this Session's answer; what people in the chat answer is kept as remote grants, never here.
        if (!normalizedOwner || normalizedOwner.sourceAuthority?.mediatorPluginId === normalizedOwner.pluginId) {
            return this.allowedToolIdentifiers;
        }
        const key = permissionRequestOwnerAllowlistKey(normalizedOwner);
        let allowedIdentifiers = this.allowedToolIdentifiersByOwner.get(key);
        if (!allowedIdentifiers) {
            allowedIdentifiers = new Map();
            this.allowedToolIdentifiersByOwner.set(key, allowedIdentifiers);
        }
        return allowedIdentifiers;
    }

    protected async withPendingRequestPreparation<T>(params: Readonly<{
        requestId: string;
        toolName: string;
        input: unknown;
        owner?: PermissionRequestOwner;
        causalPermissionContext?: AcpPermissionCallContext;
        signal?: AbortSignal;
    }>, work: (assertCurrent: () => void, signal: AbortSignal) => Promise<T>): Promise<T> {
        const lifetime = new AbortController();
        const { promise: cancellation, reject } = Promise.withResolvers<never>();
        const rejectPreparation = (error: Error) => {
            lifetime.abort(error);
            reject(error);
        };
        const pending: PendingRequest = { toolName: params.toolName, input: params.input,
            ...(params.owner ? { owner: params.owner } : {}),
            ...(params.causalPermissionContext ? { causalPermissionContext: params.causalPermissionContext } : {}),
            resolve: () => rejectPreparation(new Error('Permission request aborted')), reject: rejectPreparation };
        this.pendingRequests.set(params.requestId, pending);
        const onAbort = () => rejectPreparation(new Error('Permission request aborted'));
        params.signal?.addEventListener('abort', onAbort, { once: true });
        if (params.signal?.aborted) onAbort();
        const assertCurrent = () => {
            if (this.pendingRequests.get(params.requestId) !== pending || params.signal?.aborted) {
                throw new Error('Permission request aborted');
            }
        };
        try {
            const preparation = (async () => {
                assertCurrent();
                return work(assertCurrent, lifetime.signal);
            })();
            return await Promise.race([preparation, cancellation]);
        } finally {
            params.signal?.removeEventListener('abort', onAbort);
            if (this.pendingRequests.get(params.requestId) === pending) this.pendingRequests.delete(params.requestId);
        }
    }

    /** Record only an owned native question or native tool result, without applying another choice. */
    async settleObservedDecision(params: Readonly<{
        requestId: string;
        source: string;
        owner: PermissionRequestOwner;
        decision: 'approved' | 'denied' | 'abort';
        answers?: StructuredQuestionAnswersV1;
        answerDetails?: StructuredQuestionAnswerDetailsV1;
    }>): Promise<boolean> {
        const pending = this.pendingRequests.get(params.requestId);
        const context = this.requestCoordinator.getResponseContext(params.requestId);
        const outstanding = this.requestStore.readOutstandingRequest(params.requestId);
        const occurrenceQuestion = pending?.causalPermissionContext?.origin === 'host_occurrence_question'
            && outstanding?.lifetime === 'occurrence'
            && context !== null && isAgentStructuredQuestionRequest(context);
        const nativeApproval = context !== null
            && (context.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE
                || context.source === NATIVE_TOOL_APPROVAL_REQUEST_SOURCE
                || context.nativeChoices !== undefined)
            && resolveAgentRequestKind(context.toolName, context.kind, context.questionV1) === 'permission';
        if (!pending || !context || !outstanding
            || (!occurrenceQuestion && !nativeApproval)
            || !params.source.trim() || context.source !== params.source.trim()
            || !permissionRequestOwnersEqual(
                normalizePermissionRequestOwnerWithoutSourceAuthority(context.owner),
                normalizePermissionRequestOwnerWithoutSourceAuthority(params.owner),
            )) return false;
        const answers = params.answers === undefined ? undefined : StructuredQuestionAnswersV1Schema.parse(params.answers);
        const answerDetails = params.answerDetails;
        const normalized = occurrenceQuestion && answers ? normalizeStructuredQuestionPermissionAnswers({
            toolName: context.toolName, toolInput: context.toolInput, questionV1: context.questionV1, answers, answerDetails,
        }) : null;
        if (occurrenceQuestion && answers && !normalized) return false;
        const result: PermissionResult = { decision: params.decision, ...(answers ? { answers: normalized?.answers ?? answers } : {}),
            ...((normalized ? normalized.answerDetails : answerDetails) === undefined ? {} : {
                answerDetails: normalized ? normalized.answerDetails : answerDetails,
            }) };
        return await this.requestCoordinator.completeObservedResponse({ context, completion: {
            result,
            completedRequest: {
                status: params.decision === 'abort' ? 'canceled' : params.decision,
                decision: params.decision,
                answeredBy: { kind: 'person' },
                ...(normalized?.completion ?? {
                    ...(answers ? { structuredAnswersV1: answers } : {}),
                    ...(answerDetails === undefined ? {} : { answerDetails }),
                }),
            },
        } });
    }

    protected async requestPermissionDecision(
        toolCallId: string,
        toolName: string,
        input: unknown,
        options?: Readonly<{
            owner?: PermissionRequestOwner | null;
            source?: string | null;
            traceSummary?: SessionPermissionDecisionRequest['traceSummary'];
            nativeChoices?: NativePermissionChoicesV1;
            signal?: AbortSignal;
            causalPermissionContext?: AcpPermissionCallContext;
            resolveCurrentPermissionDecision?: (carryModeAfterPlan?: boolean) => PermissionResult;
            acknowledgeDecisionApplication?: (decision: PermissionResult) => Promise<void>;
            mcpTool?: import('@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1').ResolvedMcpToolIdentityV1;
        }>,
    ): Promise<PermissionResult> {
        const source = typeof options?.source === 'string' ? options.source.trim() : '';
        const existingQuestion = this.requestCoordinator.getResponseContext(toolCallId);
        const question = resolveStructuredQuestionRequestMetadata({ toolName, source,
            nativeChoices: options?.nativeChoices }, existingQuestion);
        const isQuestion = question !== null;
        const questionV1 = question?.questionV1;
        const currentHandler = question?.currentHandler;
        const publish = (currentHandler: SessionQuestionHandlerV1 | undefined): Promise<PermissionResult> => {
            const hasExistingContext = this.requestCoordinator.getResponseContext(toolCallId) !== null;
            if (!hasExistingContext) {
                this.recordPermissionRequestTrace(toolCallId, toolName, options?.traceSummary);
            }

            const owner = resolvePermissionRequestOwner({
                owner: options?.owner,
                causalPermissionContext: options?.causalPermissionContext,
            });
            const turnId = resolvePermissionRequestTurnId(options?.causalPermissionContext);
            let ownsPendingRecord = false;
            let pendingRecord = this.pendingRequests.get(toolCallId);
            if (!pendingRecord) {
                pendingRecord = {
                    toolName,
                    input,
                    ...(options?.nativeChoices ? { nativeChoices: options.nativeChoices } : {}),
                    ...(owner ? { owner } : {}),
                    ...(options?.causalPermissionContext ? { causalPermissionContext: options.causalPermissionContext } : {}),
                    ...(options?.resolveCurrentPermissionDecision
                        ? { resolveCurrentPermissionDecision: options.resolveCurrentPermissionDecision }
                        : {}),
                    ...(options?.acknowledgeDecisionApplication
                        ? { acknowledgeDecisionApplication: options.acknowledgeDecisionApplication }
                        : {}),
                    coordinatorManaged: true,
                    resolve: (value) => {
                        this.resolvePendingPermissionRequest(toolCallId, value);
                    },
                    reject: (error) => {
                        this.rejectPendingPermissionRequest(toolCallId, error);
                    },
                };
                this.pendingRequests.set(toolCallId, pendingRecord);
                ownsPendingRecord = true;
            } else if (options?.nativeChoices && !isDeepStrictEqual(pendingRecord.nativeChoices, options.nativeChoices)) {
                pendingRecord.nativeChoices = options.nativeChoices;
                pendingRecord.acknowledgeDecisionApplication = options.acknowledgeDecisionApplication;
                pendingRecord.resolveCurrentPermissionDecision = options.resolveCurrentPermissionDecision;
            }

            const pending = this.requestCoordinator.requestDecision({
                requestId: toolCallId,
                toolName,
                toolInput: input,
                ...(!isQuestion && options?.causalPermissionContext?.promptDescription !== undefined
                    ? { promptDescription: options.causalPermissionContext.promptDescription } : {}),
                ...(options?.nativeChoices ? { nativeChoices: options.nativeChoices,
                    nativeChoiceAvailability: projectNativePermissionChoiceAvailability(options.nativeChoices, 'owner'),
                } : {}),
                createdAt: Date.now(),
                ...(options?.mcpTool ? { mcpTool: options.mcpTool } : {}),
                ...(options?.causalPermissionContext?.requesterAccountId
                    ? { requesterAccountId: options.causalPermissionContext.requesterAccountId } : {}),
                ...(turnId ? { turnId } : {}),
                ...this.readPermissionToolCallLink(options?.causalPermissionContext),
                ...(options?.causalPermissionContext?.lifetime ? { lifetime: options.causalPermissionContext.lifetime } : {}),
                ...(source ? { source } : {}),
                ...(options?.nativeChoices ? { kind: 'permission' as const } : {}),
                ...(questionV1 ? { questionV1, questionKind: existingQuestion?.questionKind, currentHandler, kind: 'user_action',
                    ...(options?.causalPermissionContext?.actionRequestAttributionV1
                        ? { actionRequestAttributionV1: options.causalPermissionContext.actionRequestAttributionV1 } : {}) } : {}),
                ...(owner ? { owner } : {}),
            }, { signal: options?.signal });

            if (existingQuestion?.status === 'agent_state_only') this.session.notifyPendingNativeAnswerRequestReady?.();
            if (ownsPendingRecord && !options?.nativeChoices) void this.respondAsApprovalReviewer(toolCallId);

            return pending.finally(() => {
                if (ownsPendingRecord && this.pendingRequests.get(toolCallId) === pendingRecord) {
                    this.pendingRequests.delete(toolCallId);
                }
            });
        };
        if (!isQuestion || existingQuestion || typeof this.session.readQuestionSessionSnapshot !== 'function') {
            return publish(currentHandler);
        }
        const owner = resolvePermissionRequestOwner({ owner: options?.owner,
            causalPermissionContext: options?.causalPermissionContext });
        return this.withPendingRequestPreparation({ requestId: toolCallId, toolName, input,
            ...(owner ? { owner } : {}),
            ...(options?.causalPermissionContext ? { causalPermissionContext: options.causalPermissionContext } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
        }, async (assertCurrent) => {
            const handler = await resolveInitialQuestionHandler({ sessionId: this.session.sessionId,
                questionV1,
                isSecret: asksForSecret({ toolName, toolInput: input, questionV1 }),
                readSession: (sessionId) => this.session.readQuestionSessionSnapshot(sessionId) });
            assertCurrent();
            // Transfer the same preparation identity to the live coordinator
            // synchronously, without an unowned await before publication.
            this.pendingRequests.delete(toolCallId);
            return publish(handler);
        });
    }

    /**
     * Add a pending request to the agent state.
     */
    protected addPendingRequestToState(toolCallId: string, toolName: string, input: unknown): void {
        this.recordPermissionRequestTrace(toolCallId, toolName);
        this.requestStore.publishRequest({
            requestId: toolCallId,
            toolName,
            toolInput: input,
            createdAt: Date.now(),
        });
    }

    private recordPermissionRequestTrace(
        toolCallId: string,
        toolName: string,
        traceSummary?: SessionPermissionDecisionRequest['traceSummary'],
    ): void {
        const toolTraceSource = this.toolTrace?.();
        if (toolTraceSource) {
            recordToolTraceEvent({
                direction: 'outbound',
                sessionId: this.session.sessionId,
                source: toolTraceSource,
                kind: 'permission-request',
                payload: {
                    type: 'permission-request',
                    permissionId: toolCallId,
                    toolName,
                    description: `${toolName} permission`,
                    options: { input: resolvePermissionRequestTraceInput(traceSummary) },
                },
            });
        }
    }

    protected resolvePendingPermissionRequest(
        requestId: string,
        result: PermissionResult,
        completedRequest?: PermissionRequestCoordinatorCompletedRequest,
        revalidate?: () => PermissionResult | null,
    ): void {
        void this.resolvePendingPermissionRequestDurably(requestId, result, completedRequest, revalidate).catch((error) => {
            logger.debug(`${this.getLogPrefix()} Failed to durably complete automatic permission request`, error);
            // `PermissionRequestCoordinator.completeResponse()` retains the
            // canonical live request and waiter after a terminal write error.
            // Do not cancel it here: a later policy transition or an explicit
            // response must use that same durable owner rather than reviving a
            // parallel permission path.
        });
    }

    private async resolvePendingPermissionRequestDurably(
        requestId: string,
        result: PermissionResult,
        completedRequest: PermissionRequestCoordinatorCompletedRequest | undefined,
        revalidate: (() => PermissionResult | null) | undefined,
    ): Promise<void> {
        await this.requestCoordinator.withResponseClaim(requestId, async () => {
            const context = this.requestCoordinator.getResponseContext(requestId);
            if (!context) {
                logger.debug(`${this.getLogPrefix()} Automatic permission completion lacked a durable pending request`);
                return;
            }
            if (this.requestStore.hasPermissionResponseClaim(requestId)) return;

            // Decide once inside the response claim. The terminal write keeps
            // only first-answer custody: a person's claimed answer wins.
            const currentResult = revalidate ? revalidate() : result;
            if (!currentResult) return;
            const currentCompletedRequest = completedRequest && !revalidate
                ? completedRequest
                : {
                    status: currentResult.decision === 'denied' || currentResult.decision === 'abort'
                        ? 'denied'
                        : 'approved',
                    decision: currentResult.decision,
                    ...(currentResult.storedRefusalReason ? { reason: currentResult.storedRefusalReason } : {}),
                    isCurrent: () => !this.requestStore.hasPermissionResponseClaim(requestId),
                };
            await this.completePendingPermissionRequest(
                requestId,
                context,
                currentResult,
                currentCompletedRequest,
            );
        });
    }

    private rejectPendingPermissionRequest(requestId: string, error: Error): void {
        this.pendingRequests.delete(requestId);
        this.requestCoordinator.cancelRequest(requestId, error.message);
    }

    private async completePendingPermissionRequest(
        requestId: string,
        context: PermissionRequestCoordinatorContext,
        result: PermissionResult,
        completedRequest: PermissionRequestCoordinatorCompletedRequest,
    ): Promise<boolean> {
        const pending = this.pendingRequests.get(requestId);
        const completed = await this.requestCoordinator.completeResponse({
            context,
            ...(pending?.acknowledgeDecisionApplication
                ? { acknowledgeDecisionApplication: pending.acknowledgeDecisionApplication }
                : {}),
            completion: {
                result,
                completedRequest,
            },
        });
        if (pending && !pending.coordinatorManaged && (completed || !completedRequest.expectedQuestionOccurrence)) {
            this.pendingRequests.delete(requestId);
            pending.resolve(result);
            return completed;
        }
        if (completed) {
            this.pendingRequests.delete(requestId);
        }
        return completed;
    }

    private cancelUncoordinatedPendingRequests(requests: Iterable<readonly [string, PendingRequest]>, reason: string): void {
        for (const [requestId, pending] of requests) {
            if (pending.coordinatorManaged || this.pendingRequests.get(requestId) !== pending) continue;
            this.pendingRequests.delete(requestId);
            try {
                pending.reject(new Error(reason));
            } catch (err) {
                logger.debug(`${this.getLogPrefix()} Error rejecting legacy pending request:`, err);
            }
        }
    }

    private async cancelPendingRequests(
        reason: string,
        options?: Parameters<PermissionRequestCoordinator<PermissionResult>['cancelAll']>[1],
    ): Promise<void> {
        const pendingSnapshot = Array.from(this.pendingRequests.entries()).filter(
            ([requestId]) => options?.scope !== 'foreground' || !readRunScopedExecutionPermissionRequestIdentity(requestId),
        );
        // Retire preparation before awaiting durable cancellation, so shared
        // hydration cannot advance a cancelled request into publication.
        this.cancelUncoordinatedPendingRequests(pendingSnapshot, reason);
        await this.requestCoordinator.cancelAll(reason, options);
        for (const [requestId, pending] of pendingSnapshot) {
            if (this.pendingRequests.get(requestId) === pending) this.pendingRequests.delete(requestId);
        }
    }

    async cancelByPluginTurn(pluginId: string, turnId: string, reason: string): Promise<void> {
        const pendingSnapshot = Array.from(this.pendingRequests.entries()).filter(([, pending]) => {
            const requestTurnId = resolvePermissionRequestTurnId(pending.causalPermissionContext);
            return isPermissionRequestOwnedByPluginTurn({ owner: pending.owner,
                ...(requestTurnId ? { turnId: requestTurnId } : {}), lifetime: pending.causalPermissionContext?.lifetime }, pluginId, turnId);
        });
        this.cancelUncoordinatedPendingRequests(pendingSnapshot, reason);
        await this.requestCoordinator.cancelByPluginTurn(pluginId, turnId, reason);
    }

    async cancelByPlugin(pluginId: string, reason: string = 'plugin_deactivated'): Promise<void> {
        const normalizedPluginId = pluginId.trim();
        if (!normalizedPluginId) return;

        const legacyPendingSnapshot = Array.from(this.pendingRequests.entries()).filter(
            ([, pending]) => !pending.coordinatorManaged && isPermissionRequestOwnedByPlugin(pending.owner, normalizedPluginId),
        );
        this.cancelUncoordinatedPendingRequests(legacyPendingSnapshot, reason);
        await this.requestCoordinator.cancelByPlugin(normalizedPluginId, reason);
    }

    async abortPendingRequestsAndFlush(reason: string = 'Aborted by user', options?: Readonly<{ preserveQuestions?: boolean }>): Promise<void> {
        await this.cancelPendingRequests(reason, options);
        try {
            await this.session.flush?.();
        } catch (error) {
            logger.debug(`${this.getLogPrefix()} Failed to flush session after permission abort (non-fatal)`, error);
        }
    }

    async abortPendingRequestAndFlush(requestId: string, reason: string = 'Aborted by user', options?: Readonly<{ preserveQuestions?: boolean }>): Promise<void> {
        const pending = this.pendingRequests.get(requestId);
        if (pending) this.cancelUncoordinatedPendingRequests([[requestId, pending]], reason);
        const request = this.requestStore.readOutstandingRequest(requestId) ?? pending;
        if (options?.preserveQuestions && request && isAgentStructuredQuestionRequest(request)) {
            this.requestCoordinator.cancelRequest(requestId, reason);
        } else await this.requestCoordinator.cancelRequests([requestId], reason);
    }

    /**
     * Reset state for new sessions. Foreground Stop only withdraws its prompts;
     * independent Runs retain the shared store and Session permission policy.
     * An Agent restart inside the Session (a mode or model change) keeps the Session answers;
     * the current mode still decides whether each one counts.
     * Whole-Session reset is idempotent - safe to call multiple times.
     */
    reset(options?: Readonly<{ scope: 'foreground' | 'agent_restart'; stoppedByPerson?: boolean }>): Promise<void> {
        // Stop withdraws foreground prompts while shared Run/policy owners stay alive.
        if (options?.scope === 'foreground') {
            return this.cancelPendingRequests(FOREGROUND_TURN_STOPPED_REASON, {
                scope: options.scope,
                ...(options.stoppedByPerson ? { stoppedByPerson: true } : {}),
            });
        }
        if (this.resetPromise) {
            logger.debug(`${this.getLogPrefix()} Reset already in progress, awaiting active cleanup`);
            return this.resetPromise;
        }
        const resetPromise = this.performReset(options?.scope === 'agent_restart');
        this.resetPromise = resetPromise;
        return resetPromise;
    }

    private async performReset(keepSessionAnswers: boolean): Promise<void> {
        try {
            this.releaseQuestionManagerChanged?.();
            this.releaseQuestionManagerChanged = undefined;
            this.releaseQuestionManagerOffline?.();
            this.releaseQuestionManagerOffline = undefined;
            await this.cancelPendingRequests('Session reset', { preserveQuestions: true });

            if (!keepSessionAnswers) {
                this.allowedToolIdentifiers.clear();
                this.allowedToolIdentifiersByOwner.clear();
            }
            this.requestStore.dispose();
            logger.debug(`${this.getLogPrefix()} Permission handler reset`);
        } finally {
            this.resetPromise = null;
        }
    }
}

function permissionRequestOwnerAllowlistKey(owner: PermissionRequestOwner): string {
    return `${owner.pluginId}\u0000${owner.runtimeId ?? ''}`;
}

function matchesRemoteMediationSourceAuthority(
    sourceAuthority: PermissionRequestOwner['sourceAuthority'] | undefined,
    input: Readonly<{
        sourceRef: string;
        sourceRevisionOrEpoch: string;
    }>,
    mediatorPluginId: string,
): boolean {
    return Boolean(
        sourceAuthority
        && sourceAuthority.mediatorPluginId === mediatorPluginId
        && sourceAuthority.sourceRef === input.sourceRef
        && sourceAuthority.sourceRevisionOrEpoch === input.sourceRevisionOrEpoch,
    );
}

/** A mediated row and its AgentState claim must carry the same causal turn. */
function matchesMediatedPermissionTurnId(
    value: unknown,
    input: Readonly<{ turnId: string }>,
): boolean {
    const turnId = TurnIdSchema.safeParse(value);
    return turnId.success && turnId.data === input.turnId;
}

/**
 * Request ownership can be supplied by a trusted runtime, but mediated source
 * authority is only valid when it came through the causal admitted-input
 * carrier. Keeping both facts in the incumbent owner makes reload-safe
 * pending projections possible without turning arbitrary request input into
 * remote approval authority.
 */
export function resolvePermissionRequestOwner(params: Readonly<{
    owner?: PermissionRequestOwner | null;
    causalPermissionContext?: AcpPermissionCallContext;
}>): PermissionRequestOwner | null {
    const owner = normalizePermissionRequestOwnerWithoutSourceAuthority(params.owner);
    const causalAuthority = params.causalPermissionContext?.causalPermissionAuthority;
    const parsedCausalAuthority = causalAuthority
        ? SessionInputCausalPermissionAuthorityV1Schema.safeParse(causalAuthority)
        : null;
    const sourceAuthority = parsedCausalAuthority?.success
        ? parsedCausalAuthority.data.sourceAuthority
        : undefined;
    if (!sourceAuthority) return owner;

    return normalizePermissionRequestOwner({
        ...(owner ?? {
            kind: 'plugin',
            pluginId: sourceAuthority.mediatorPluginId,
        }),
        sourceAuthority,
    });
}

/**
 * Turn custody is admitted only from the host-stamped causal carrier. Do not
 * derive it from a request ID, a mutable current turn, or plugin input.
 */
function resolvePermissionRequestTurnId(
    causalPermissionContext: AcpPermissionCallContext | undefined,
): string | null {
    const parsed = TurnIdSchema.safeParse(causalPermissionContext?.turnId);
    return parsed.success ? parsed.data : null;
}

function normalizePermissionRequestOwnerWithoutSourceAuthority(
    value: PermissionRequestOwner | null | undefined,
): PermissionRequestOwner | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return normalizePermissionRequestOwner(value);
    }
    const { sourceAuthority: _ignoredSourceAuthority, ...owner } = value;
    return normalizePermissionRequestOwner(owner);
}

function resolvePermissionRequestTraceInput(traceSummary: SessionPermissionDecisionRequest['traceSummary']): unknown {
    return { redacted: true, ...traceSummary };
}
