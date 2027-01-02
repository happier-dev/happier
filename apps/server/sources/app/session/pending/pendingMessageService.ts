import { isTerminalWorkflowReturnForOriginInTx } from '@/app/workflows/workflowRunService';
import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, INPUT_STOPPED_BEFORE_READ, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { SessionPendingWithdrawReasonV1 } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import { randomUUID } from 'node:crypto';
import { AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, readAutonomousExchangeRootAfterMessageMissInTx,
    updatePendingAutonomousExchangeRootInTx } from './pendingAutonomousExchangeRoot';

import { HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY, HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { matchesSessionSpawnInitialInputLocalIdV1 } from "@happier-dev/protocol/sessions/messages/spawnedFirstTurn";
import { isApprovalResultLocalIdV1 } from "@happier-dev/protocol/approvals/approvalRequestV1";
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/spawnSession';
import { restoreRestrictedSessionSignInInTx } from '@/app/auth/accountSignIns';
import { resolveEffectiveMachineAccessClassInTx } from '@/app/machines/machineAccess';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { readSessionReplacementContinuationsInTx } from '@/app/session/metadata/sessionComputerBinding';
import { readOwnSessionContentRootTargetInTx } from '@/app/session/create/readOwnSessionContentRootTargetInTx';
import { hasProtectedSessionOwnerEnvelopeInTx } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { buildMessageUpdatedUpdate, eventRouter } from '@/app/events/eventRouter';
import { updateSessionMessageAtCurrentRevisionInTx } from '@/app/session/sessionMessageRevisionWrite';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { isTransactionStorageError } from '@/storage/transactionErrors';
import { PENDING_TRANSACTION_RETRY_AFTER_MS } from './pendingTransactionRetry';
import { admitPendingResetWitness, canPendingResetEndOnMachine, pendingResetStartActionWhere, queuedPrimaryPendingWhere } from './pendingResetCustody';
import { normalizeSessionMessageContentForStorage, stripUnboundHomePictureCustody } from "@/app/session/normalizeSessionMessageContentForStorage";
import { DiscussionMessageAddressingV1Schema } from '@happier-dev/protocol/discussions/references';
import { isFollowDeliveryMutedV1, readPersistedFollowDeliveryMutesV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { buildSessionInputAdmissionReceipt, isSameSessionInputAdmission, isSameSessionInputAdmissionIssuer, readCurrentSessionInputMachineTargetInTx, readCurrentCommittedSessionInputMachineTargetForSessionInTx, readPlacedWorkflowInputInvocation, readRetainedSessionMachineBinding, readStoredCommittedSessionInputMachineTarget, readStoredSessionMachineBinding, resolveCommittedSessionInputMachineTargetInTx, readStoredSessionInputAdmissionReceipt, isSessionInputTargetCurrentForPublisherInTx, areCurrentSessionInputMachineTargetsInTx, SessionInputPermissionModesDisjointError } from "@/app/session/messages/sessionInputAdmission";
import { markSessionProjectionRecipientsChanged, type SessionRecipientCursor, type SessionRecipientPublication } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import { markPendingStateChangedRecipients } from "@/app/session/pending/markPendingStateChangedRecipients";
import type { AgentSessionSelectionV1 } from '@happier-dev/protocol/runtime';
import type { SignedBrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { coerceSessionUserPromptV1 } from '@happier-dev/protocol/sessions/messages/coerceSessionUserPromptV1';
import type { PrivateBrokerSendAdmission } from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import { admitHomeCloudBrokerSend } from '../cloud/admitHomeCloudBrokerSend';
import type { HomeCloudRequester } from '../cloud/homeCloudRequester';
import { readRetainedHomeCloudAction } from '../cloud/readRetainedHomeCloudAction';
import { matchesHomeCloudPendingWorkflowInvocation, readHomeCloudPendingRequester, storeHomeCloudPendingRequester } from './homeCloudPendingRequester';
import { pendingPublicationResult, type PendingPublicationFields } from "./pendingPublicationResult";
import {
    isCancelledPreparedFirstInput,
    isPristinePreparedBirth,
    projectWaitingPreparedFirstInput,
    readOwnPreparedFirstInputReceipt,
    readPreparedFirstInputLocalId,
    readPreparedFirstInputReceipt,
    readPreparedFirstResendReason,
    readPreparedFirstResendRequired,
    readWaitingPreparedFirstInputTarget,
} from './preparedFirstPendingInput';
import type { SessionPendingPreparedFirstResendRequiredV1, SessionPendingPreparedFirstWaitingV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { publishSessionArchiveTransition } from '@/app/session/archive/publishSessionArchiveTransition';
import { transitionSessionArchiveStateInTx } from '@/app/session/archive/transitionSessionArchiveStateInTx';
import { withdrawRetainedPendingNativeAnswerInTx } from "./retainedPendingNativeAnswer";
import type { RemainingNativeRequestCountsV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { isRetainedPendingContextForPublisherInTx, placeInputAdmissionReceipt, reopenPendingReplyAfterSuccessorHoldInTx } from './retainedPendingContext';
import { isPendingStartSignInRefusal, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { derivePendingSendAsNewLocalId, isRefusedPendingInput, isUnavailablePendingProviderPredecessor, RETURNED_CONDITIONAL_STEER_REASON, wasRefusedInputSentAgain } from './selectPendingProviderInvocation';
import { resolveSessionAccountChangePublications, type SessionAccountChangePublication } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";
import { reconcileSessionPendingQueueStateInTx } from "@/app/session/pending/reconcileSessionPendingQueueState";
import { applyPendingSessionStateChange } from "@/app/session/pending/applyPendingSessionStateChange";
import { buildVisiblePendingDiscardedWhere, claimedRunInputWhere, ordinaryPendingMessageWhere, pendingQueueCountChange, readPendingQueueCountsInTx, visibleMainPendingMessageWhere } from './pendingQueueVisibility';
import { readAdmittedHomeSessionMessagePicture } from '@/app/session/inputPictures/readCommittedHomeSessionInputPicture';
import { isPendingReplyRestoreBlocked, mapPendingMessageRow, projectPendingDeliveryRecovery, readEndedPersonalWait } from "@/app/session/pending/mapPendingMessageRow";
import type { MachineReachDenialDetailsV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { readEffectiveMachineDriveReachInTx, readMachineDriveRefusalInTx, type MachineDriveCaller, type VerifiedMachineDriveReach } from '@/app/machines/machineDriveReach';
import {
    assertSessionOwnerInTx,
    resolveStructuralSessionAccess,
    resolveStructuralSessionAccessForAccountsInTx,
    resolveSessionAccessForOperation,
    resolveSessionAccessForRowsInTx,
    type SessionAccessOperationDecision,
    buildSessionAccessProjectionSelect,
    readSessionAccessProjectionContextInTx,
    SESSION_ACCESS_SESSION_BATCH_SIZE,
    type SessionAccessProjectionRow,
    type EffectiveSessionAccess,
} from "@/app/session/access/sessionAccess";
import { asksWithLimitedAccess, readEmbedVisitorSender, type EmbedVisitorSender, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { buildSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import type { PendingResetStartBindingV1, PendingResetStartReleaseRequestV1, PendingResetStartsReadInputV1, PendingResetStartsReadResultV1, TimedPendingResetStartV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ApiTokenGrantV1Schema, type CallerInputConstraintsV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { projectPendingDeliveryFailureRuntimeIssueV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import type { PendingMessageWithdrawOutcomeV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { isSessionCredentialRefusal, isSessionStopCredentialRefusal } from "@/app/session/turns/decideSessionTurnMutation";
import type { PendingMessageRow, PendingMessageRowRaw } from "@/app/session/pending/mapPendingMessageRow";
import { projectSessionMessageAccountActors, resolveSessionMessageAccountActor, SESSION_MESSAGE_ACTOR_PROFILE_BATCH_SIZE } from "@/app/session/messages/projectSessionMessageAccountActors";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { jsonPathEquals } from "@/storage/jsonPathFilter";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { afterTx, inReadSnapshot, inTx, isTransactionConflictExhaustedError, isTransactionAcquisitionUnavailableError, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { isPendingDeliveryArchivedUncertaintyReasonV1, isPendingDeliveryAwaitingSuccessorV1, isPendingDeliveryProviderEffectPossibleV1, isPendingDeliveryRetainedResolutionV1, isPendingDeliveryStatusTransitionAllowedV1, normalizePendingDeliveryStatusV1, type PendingDeliveryStatusTransitionTargetV1, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { pendingDeliveryStatusToPersistence } from './pendingDeliveryPersistence';
import { isStoredContentKindAllowedForSessionByStoragePolicy, type SessionStoredContentKind } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { isConditionalPendingSteerClaim, isPendingTerminalTeamRefusal, normalizePendingDeliveryBlockedReason, type PendingDeliveryBlockedReason } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { isSessionAgentTransitionDividerLocalId } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { isSessionReactionWakeLocalIdV1, SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { normalizePendingRequestedActionV1, PendingMessageRequestedActionV1Schema, PendingRequestedActionV1StoredSchema,
    PENDING_NATIVE_ANSWER_REQUESTED_ACTION, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { buildRuntimeAuthRecoveryAttemptId, buildTurnSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createContinuationLocalId, deriveRestrictedSessionContinuationLocalId, isContinuationLocalId, isHostSentLocalId, isPendingLocalId, readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { PendingMessageMutationFingerprintV1Schema } from '@happier-dev/protocol/sessions/pending/pendingMessageMutationFingerprintV1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { isWorkflowRunHeldByMachine, isWorkflowRunHeldForGuestInTx } from '@/app/workflows/workflowRunHeldByMachine';
import { readRunningRestrictedMachineSessionInTx } from '@/app/api/utils/apiTokenRouteAdmission';
import type { VerifiedExternalActionExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { projectActionFailureCauseV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { assertSessionInputStartedWorkReturnV1, deriveStartedExecutionRunHandoverLocalIdV1, deriveStartedWorkflowReturnLocalIdV1, rejectMachineReachDeniedSessionInputV1, rejectUnavailableSessionInputV1, SessionInputAdmissionReceiptV1Schema, SessionInputRequestEqualityEvidenceV1Schema, SESSION_INPUT_REQUEST_META_KEY, SESSION_INPUT_AUTHORITY_META_KEY, readSessionInputAuthority, readSessionInputRequest, requiresAuthenticatedMachineAdmissionForSessionInput, projectSettledSessionInputMeta, settleSessionInputRequest, deriveWorkflowSessionInputLocalIdV2, type SessionInputAdmissionReceiptV1, type SessionInputAdmissionResultV1, type SessionInputEnqueueResultV1, type SessionInputRequestEqualityEvidenceV1, type SessionInputMachineTargetV1, type SessionInputExecutionRunHandoverV1, type SessionInputWorkflowRunReturnV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionPendingRunHandoverCheckByMachineRequestV1, SessionPendingWorkflowReturnCheckByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { isPreDispatchInputRejectionCodeV1, SessionInputAdmissionRejectionCodeV1Schema, type SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { createDeliveryMuteReaderInTx } from '@/app/session/follow/sessionDeliveryMuteService';
import { isSessionManagerPathSetByAnotherPersonInTx } from '@/app/session/follow/sessionManagerService';
import { readSessionFollowInputSuppressionInTx, retainSuppressedFollowInputInTx, retainSuppressedSessionFollowInputInTx } from '@/app/session/follow/sessionFollowSuppression';
import { reconcileAutonomousExchangeAcceptedTurnInTx } from '@/app/session/pending/reconcileAutonomousExchangeAcceptedTurnInTx';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Fastify } from '@/app/api/types';
import { readCurrentExecutionRunFollowSource, type ExecutionRunFollowFrontierWitness } from '@/app/session/follow/executionRunFollowSource';
import { readAutonomousExchangeSourceRoot, readCommittedPersonFollowRootInTx, readInputlessTurnExchangeRootInTx, readReceiverAutonomousExchangeRootInTx,
    isAutonomousExchangeRootReceiptForAccount, readAutonomousExchangeRootReceiptForAccount,
    isOwnMessageAskedByColleagueInTx, isOwnWorkAskedByColleagueInTx, AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { readDiscussionSettingsInTx } from '@/app/discussions/settings';
import { AutonomousExchangeStateV1Schema, DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS, createAutonomousExchangeStateV1,
    readAutonomousExchangeAdmissionV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { supportsMachineOperationProtocolCapabilityV1, supportsMachineSessionInputAdmissionProtocolVersion } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { ExecutionRunIdSchema, SidechainIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { readParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { type PendingActivationFailureCodeV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { type ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { type SessionInputSettlementValidationV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { SessionStoredMessageContentSchema, type SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { type SessionAccessErrorCodeV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import {
    readStoredSessionMessageDeliveryResolutionV1,
    SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1,
    SessionMessageAcceptedDeliveryContentV1Schema,
    SessionMessageAcceptedTurnV1Schema,
    type SessionMessageAcceptedDeliveryContentV1,
    type SessionMessageAcceptedTurnV1,
    type SessionMessageNotDeliveredV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { resolveEncryptionWriteRejectionCode, type EncryptionPolicyRejectionCode } from "@/app/session/encryptionRejectionCodes";
import { inPendingQueuePositionTx, peekNextPendingQueuePosition, reserveNextPendingQueuePosition } from "@/app/session/pending/reserveNextPendingQueuePosition";
import { endSessionUsageLimitWaitInTx } from '@/app/session/metadata/sessionUsageLimitWait';
import { parseStoredSessionRuntimeIssue, parseStoredSessionTurnTranscriptAnchors, readStoredSessionTurnAuthorityInput } from '@/app/session/turns/parseSessionTurnState';
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { parseSessionMessageRole, readSuppliedMessageRole, resolveSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { hasExactCurrentPublisherAuthorityInTx, readExactCurrentPublisherSessionInTx, type HomeSessionPublisherAuthority } from "@/app/session/pending/hasExactCurrentPublisherAuthorityInTx";
import type { CurrentSessionPublisherAuthority } from "@/app/presence/sessionPublisherPresence";
import {
    createSessionMessageFromPending,
    type PendingTranscriptMessage,
} from "@/app/session/pending/pendingMessageTranscriptCommit";
import {
    deriveAccountEncryptedRequestDigest,
    derivePlainRequestEqualityEvidence,
    matchesAccountEncryptedRequestDigest,
    StoredPendingRequestEqualityEvidenceV1Schema,
    type StoredPendingRequestEqualityEvidenceV1,
} from "./pendingRequestEqualityEvidence";
import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import { isSessionTranscriptKeptOutsideHome } from '@/app/session/sessionTranscriptMessageInsert';
import { compareSessionMessageContentAndRole } from "@/app/session/sessionTranscriptWrite";
import {
    resolveReadyProjectionEventType,
    updateSessionMessageActivityProjection,
    type SessionReadyProjectionUpdate,
} from "@/app/session/sessionWriteService";
import { isDeepStrictEqual } from "node:util";
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { log, warn } from "@/utils/logging/log";
import {
    armPendingActivationAuthorizationInTx,
    hasPresentOwnerStartRequest,
    PENDING_ACTIVATION_ARMING_SESSION_SELECT,
    markPendingActivationAuthorizationFailedInTx,
    reconcilePendingActivationAuthorizationForRemovedRequestInTx,
    shouldArmPendingActivationAuthorization,
    readPendingOwnerInputAdmission,
    readPendingActivationControllerAccountIdsInTx,
    readPendingActivationHoldReasonsInTx,
    type PendingActivationTarget,
    readWaitingGuestStartsInTx,
    type ProvenMachineInstallation,
} from "@/app/session/pending/pendingActivationAuthorization";
import { hasFullGuestSignInAccessInTx, readPlacementWaitingForRequesterSignInInTx } from '@/app/session/secretGrants/requesterSignInGrant';
import { wasFullAccessRestoredForWaitingStartInTx } from '@/app/session/secretGrants/requesterSignInRenewal';
import { emitPendingChanged, type PendingResetStartWakeTarget } from "@/app/session/pending/publishPendingMutation";
import { readSessionMachineBindingStateInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { assertManagedWakeOriginCurrentInTx } from '@/app/machines/managed/managedWake';
import { readManagedSessionInputLifecycleInTx } from '@/app/machines/managed/managedWakeBinding';
import { readManagedWakeForPendingReplayInTx } from '@/app/machines/managed/managedWakePlacement';
import { ManagedMachineError, readManagedCurrentRequestId } from '@/app/machines/managed/managedRows';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { isPendingActivationTeamModelFailureReasonV1, type PendingActivationAuthorizationV1, type PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { SessionMessageReplyAdmissionV1Schema, SessionMessageReplyProgressV1Schema,
    deriveSessionMessageReplyReturnLocalIdV1, isSessionMessageReplyPublicationLocalIdV1, type SessionMessageReplyAdmissionV1, type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createSessionInputReplyProgressInTx, bindSessionInputReplyAcceptedTurnInTx, projectSessionInputRepliesFromTurnInTx,
    readAdmittedAccountAgentReturnSource, reopenUnacceptedSessionInputReplyAfterRefusalInTx, settleUnacceptedSessionInputReplyInTx } from '@/app/session/messages/sessionMessageReply';
import { admitDiscussionFollowAddressingInTx, acknowledgeDiscussionFollowInputInTx, admitSessionFollowRelationsForInputInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import type { SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import type { SessionPendingTemplateOnboardingInputV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { admitSessionFollowRuleOccurrenceInTx, isSessionFollowInputDeliveryAllowed, isSessionFollowReport, readAdmittedSessionFollowInputInTx, readOwnFollowReportMute, readOwnWorkerSourceMute, resolveSessionFollowInputSelectedDelivery, sessionFollowInputFrontiers, settleSessionFollowInputReasonsInTx, settleSessionFollowInputFromReceiptInTx, type SessionFollowRuleProgressAdmission } from '@/app/session/follow/sessionFollowRuleProgress';
import { deriveSessionFollowOriginalOccurrenceKeyV1, deriveSessionFollowInputLocalIdV1, deriveStartedSessionTurnReturnLocalIdV1, isRunFollowOriginalV1, isSessionFollowQuestionHandlerV1, resolveSessionFollowTurnEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { DiscussionProducerV1Schema } from '@happier-dev/protocol/discussions/content';
import { markDiscussionReadersChangedInTx } from '@/app/discussions/changes';
import { resolveDiscussionAudienceInTx } from '@/app/discussions/access';
import type { UsageTimingBoundsV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';

type RecipientCursor = SessionRecipientCursor;

/** C7 replay has not admitted foreign Discussion causes. Retain their original
 * custody without borrowing a private source's permission or receiver authority.
 * Both ingress and provider settlement consume this one Pending-owned decision. */
async function isForeignDiscussionCauseHeldInTx(tx: Tx, input: Readonly<{
    accountId: string; reply: SessionMessageReplyAdmissionV1;
}>): Promise<boolean> {
    const discussion = input.reply.discussion;
    if (!discussion || !input.reply.sourceSession) return false;
    const message = await tx.discussionMessage.findFirst({ where: { id: discussion.messageId, discussionId: discussion.discussionId,
        seq: discussion.throughSeq }, select: { addressingV1: true, producerV1: true } });
    const addressing = createStoredReadSchema(DiscussionMessageAddressingV1Schema).safeParse(message?.addressingV1);
    const producer = createStoredReadSchema(DiscussionProducerV1Schema).safeParse(message?.producerV1);
    if (!addressing.success || addressing.data.throughSeq !== discussion.throughSeq
        || !addressing.data.participantSessionIds.includes(discussion.participantSessionId)
        || !producer.success || producer.data.kind !== 'agent' || producer.data.sessionId !== input.reply.sourceSession.sourceSessionId
        || !isDeepStrictEqual(producer.data.sourceSession, input.reply.sourceSession)) return false;
    const source = await tx.session.findUnique({ where: { id: producer.data.sessionId }, select: { accountId: true } });
    return source !== null && source.accountId !== input.accountId;
}

type PendingResetSession = Readonly<{ id: string; accountId: string; archivedAt: Date | null }>;
type PendingResetInput = Parameters<typeof readPendingOwnerInputAdmission>[0]['pending'];
type CurrentPendingResetStartTarget = SessionInputMachineTargetV1 & PendingResetStartWakeTarget;

/** Reset eligibility consumes the exact owner receipt from the admitted Session. */
function readPendingResetStartAdmission(sessionId: string, session: PendingResetSession | null, pending: PendingResetInput,
    actorAccountId?: string) {
    if (!session || session.id !== sessionId || session.archivedAt !== null
        || actorAccountId !== undefined && actorAccountId !== session.accountId) return undefined;
    return readPendingOwnerInputAdmission({ sessionId, accountId: session.accountId, pending });
}

async function readCurrentPendingResetStartTargetInTx(tx: Tx, sessionId: string, pending: Readonly<{
    messageRole: string | null; authorAccountId: string | null; inputAdmissionReceipt: unknown;
}>, actorAccountId?: string, newReset?: PendingResetStartBindingV1) {
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { id: true, accountId: true, archivedAt: true } });
    const target = readPendingResetStartAdmission(sessionId, session, pending, actorAccountId)?.admittedTarget ?? null;
    const [current] = await readCurrentPendingResetStartTargetsInTx(tx, [target]);
    return current && (!newReset || canPendingResetEndOnMachine({ ...current, reset: newReset })) ? current : null;
}

/** Point mutations and snapshot lists consume the same exact reset-target decision. */
async function readCurrentPendingResetStartTargetsInTx(tx: Tx, targets: readonly (SessionInputMachineTargetV1 | null)[]):
    Promise<readonly (CurrentPendingResetStartTarget | null)[]> {
    const admittedTargets = targets.filter((target): target is SessionInputMachineTargetV1 => target !== null);
    if (admittedTargets.length === 0) return targets.map(() => null);
    const currentness = await areCurrentSessionInputMachineTargetsInTx(tx, admittedTargets);
    const machineIds = [...new Set(admittedTargets.map(target => target.machineId))];
    const resetCustodians = new Map<string, string>();
    for (let offset = 0; offset < machineIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const capabilities = await tx.machine.findMany({ where: { id: { in: machineIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE) } },
            select: { id: true, accountId: true, operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true } });
        for (const machine of capabilities) {
            if (machine.operationProtocolCapabilitiesRevision
                && supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, 'sessionPendingResetStart')) {
                resetCustodians.set(machine.id, machine.accountId);
            }
        }
    }
    const current = new Map(admittedTargets.map((target, index) => [target, currentness[index] === true]));
    return targets.map(target => {
        if (!target || current.get(target) !== true) return null;
        const custodianAccountId = resetCustodians.get(target.machineId);
        return custodianAccountId === undefined ? null : { ...target, custodianAccountId };
    });
}

/** The holds another person has on exactly this installation, while they may use it and the Session belongs there. */
async function readTimedPendingResetStarts(input: Readonly<{ custodianAccountId: string; machineId: string; installationId: string; sessionId?: string }>):
    Promise<readonly Readonly<{ sessionId: string; localId: string; reset: PendingResetStartBindingV1 & Readonly<{ resetAtMs: number }> }>[]> {
    return inReadSnapshot(async tx => {
        const rows = await tx.sessionPendingMessage.findMany({
            where: { ...queuedPrimaryPendingWhere, requestedAction: pendingResetStartActionWhere(),
                session: { ...(input.sessionId ? { id: input.sessionId } : {}), accountId: { not: input.custodianAccountId }, archivedAt: null,
                    accessKeys: { some: { machineId: input.machineId } } } },
            select: { sessionId: true, localId: true, requestedAction: true, inputAdmissionReceipt: true, messageRole: true, authorAccountId: true,
                session: { select: { id: true, accountId: true, archivedAt: true } } },
            orderBy: [{ sessionId: 'asc' }, { position: 'asc' }] });
        const holds = rows.flatMap(row => {
            const action = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
            const target = readPendingResetStartAdmission(row.sessionId, row.session, row)?.admittedTarget;
            if (!action.success || action.data.kind !== 'reset_start' || action.data.reset.resetAtMs === undefined
                || target?.machineId !== input.machineId || target.installationId !== input.installationId) return [];
            return [{ target, sessionId: row.sessionId, localId: row.localId, reset: { ...action.data.reset, resetAtMs: action.data.reset.resetAtMs } }];
        });
        const current = await readCurrentPendingResetStartTargetsInTx(tx, holds.map(hold => hold.target));
        return holds.flatMap(({ target: _target, ...hold }, index) => current[index]?.custodianAccountId === input.custodianAccountId ? [hold] : []);
    }, { transactionClass: 'pending-reset-starts-read' });
}

export async function listTimedPendingResetStarts(input: Parameters<typeof readTimedPendingResetStarts>[0]): Promise<TimedPendingResetStartV1[]> {
    return (await readTimedPendingResetStarts(input)).map(({ sessionId, localId, reset }) => ({ sessionId, localId, resetAtMs: reset.resetAtMs }));
}

/** The installed computer releases the exact hold it was told about: its own person's by binding, another person's by its time. */
export async function releasePendingResetStart(input: Readonly<{ custodianAccountId: string; authentication: SessionAccessAuthentication;
    machineId: string; installationId: string; request: PendingResetStartReleaseRequestV1 }>): Promise<UpdatePendingRequestedActionResult> {
    const { custodianAccountId, machineId, installationId, request } = input;
    const { sessionId, localId } = request;
    const reset = 'reset' in request ? request.reset
        : (await readTimedPendingResetStarts({ custodianAccountId, machineId, installationId, sessionId }))
            .find(hold => hold.localId === localId && hold.reset.resetAtMs === request.resetAtMs)?.reset;
    if (!reset) return { ok: false, error: 'action-conflict' };
    return updatePendingRequestedAction({ actorUserId: custodianAccountId, authentication: input.authentication, sessionId, localId,
        requestedAction: { v: 1, kind: 'enqueue' }, expectedRequestedAction: { v: 1, kind: 'reset_start', reset },
        resumeWhenAvailable: true, automaticResetReleaseTarget: { machineId, installationId } });
}

/** Session reconnect needs only IDs whose own Pending queue contains an unreleased reset. */
export async function listOwnedPendingResetStartReceivers(accountId: string): Promise<{ sessionIds: string[] }> {
    const rows = await db.sessionPendingMessage.findMany({
        where: { ...queuedPrimaryPendingWhere, requestedAction: pendingResetStartActionWhere(),
            session: { accountId, archivedAt: null } },
        select: { sessionId: true, requestedAction: true },
    });
    const waiting = new Set<string>();
    for (const row of rows) {
        const action = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
        if (action.success && action.data.kind === 'reset_start') waiting.add(row.sessionId);
    }
    return { sessionIds: [...waiting].sort() };
}

/** Reads Pending metadata, Session access and target authority from one coherent read-only view. */
export async function listPendingResetStartsForSource(params: Readonly<{
    actorUserId: string; authentication: SessionAccessAuthentication; source: PendingResetStartsReadInputV1['source'];
}>): Promise<PendingResetStartsReadResultV1> {
    return listPendingResetStarts({ actorUserId: params.actorUserId, authentication: params.authentication, sources: [params.source] });
}

export async function listPendingResetStarts(params: Readonly<{
    actorUserId: string; authentication: SessionAccessAuthentication; sources: readonly PendingResetStartsReadInputV1['source'][];
}>): Promise<PendingResetStartsReadResultV1> {
    const sourceKeys = new Set(params.sources.map(createCanonicalJsonSigningInput));
    return inReadSnapshot(async tx => {
        const accessWhere = await buildSessionAccessWhere({ mode: 'effective_access_v1', tx,
            accountId: params.actorUserId, capability: 'readTranscript', authentication: params.authentication });
        const rows = await tx.sessionPendingMessage.findMany({ where: {
            ...queuedPrimaryPendingWhere, session: accessWhere,
            OR: [{ requestedAction: pendingResetStartActionWhere() }, {
                session: { accountId: params.actorUserId, archivedAt: null },
                authorAccountId: params.actorUserId, messageRole: 'user',
                inputAdmissionReceipt: { not: getActivePrismaRuntime().AnyNull },
                requestedAction: { not: getActivePrismaRuntime().JsonNull },
            }],
        },
            select: { sessionId: true, localId: true, requestedAction: true, inputAdmissionReceipt: true, messageRole: true, authorAccountId: true,
                session: { select: { id: true, accountId: true, archivedAt: true } } },
            orderBy: [{ sessionId: 'asc' }, { position: 'asc' }] });
        // The query preselects held resets or owned unbound input. Admission
        // still checks the exact stored receipt and current target.
        const candidates = rows.flatMap(row => {
            const action = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
            if (!action.success || action.data.kind === 'reset_start' && !sourceKeys.has(createCanonicalJsonSigningInput(action.data.reset.source))) return [];
            const receipt = readPendingResetStartAdmission(row.sessionId, row.session, row, params.actorUserId);
            if (action.data.kind !== 'reset_start' && (row.authorAccountId !== params.actorUserId || !receipt)) return [];
            return [{ sessionId: row.sessionId, localId: row.localId, action: action.data, admittedTarget: receipt?.admittedTarget ?? null }];
        });
        if (candidates.length === 0) return { entries: [] };
        const sessionIds = [...new Set(candidates.map(candidate => candidate.sessionId))];
        const bySession = new Map<string, SessionAccessProjectionRow>();
        const projectionContext = await readSessionAccessProjectionContextInTx(tx, [params.actorUserId]);
        for (let offset = 0; offset < sessionIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            const sessionRows = await tx.session.findMany({ where: { id: { in: sessionIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE) } },
                select: withSessionContentSelect(buildSessionAccessProjectionSelect(params.actorUserId, projectionContext)) }).then(decodeSessionStoredContent);
            for (const row of sessionRows) bySession.set(row.id, row);
        }
        const currentTargets = await readCurrentPendingResetStartTargetsInTx(tx, candidates.map(candidate => candidate.admittedTarget));
        // Held rows use read access with a submit-authority hint. An unbound
        // row also needs the exact reset Action grant for its current Machine.
        const candidateGroups = candidates.map(({ action }, index) => action.kind !== 'reset_start' && params.authentication.apiTokenGrant
            ? currentTargets[index]?.machineId ?? null : undefined);
        const sessionRowsByMachine = new Map<string | null | undefined, Map<string, SessionAccessProjectionRow>>();
        for (const [index, { sessionId }] of candidates.entries()) {
            const sessionRow = bySession.get(sessionId);
            if (!sessionRow) continue;
            const group = candidateGroups[index];
            const rows = sessionRowsByMachine.get(group) ?? new Map<string, SessionAccessProjectionRow>();
            rows.set(sessionId, sessionRow);
            sessionRowsByMachine.set(group, rows);
        }
        const accessByMachine = new Map<string | null | undefined, ReadonlyMap<string, SessionAccessOperationDecision>>();
        for (const [machineId, rows] of sessionRowsByMachine) {
            accessByMachine.set(machineId, await resolveSessionAccessForRowsInTx(tx, {
                accountId: params.actorUserId, capability: 'submitAgentInput', authentication: params.authentication,
                ...(machineId !== undefined ? { apiTokenAction: { actionId: 'session.pending.resetStart.set', targetMachineId: machineId ?? undefined } } : {}),
            }, [...rows.values()]));
        }
        const entries: PendingResetStartsReadResultV1['entries'] = [];
        const unboundEntries: NonNullable<PendingResetStartsReadResultV1['unboundEntries']> = [];
        for (const [index, { sessionId, localId, action }] of candidates.entries()) {
            if (!bySession.has(sessionId)) continue;
            const allowed = accessByMachine.get(candidateGroups[index])?.get(sessionId)?.status === 'allowed';
            const authorityCurrent = currentTargets[index] != null;
            if (action.kind === 'reset_start') {
                entries.push({ sessionId, localId, reset: action.reset, authorityCurrent: allowed && authorityCurrent });
            } else if (allowed) {
                unboundEntries.push({ sessionId, localId, authorityCurrent });
            }
        }
        return { entries, ...(unboundEntries.length ? { unboundEntries } : {}) };
    }, { transactionClass: "pending-reset-starts-read" });
}

type PendingOperationErrorContext = Readonly<{
    operation: "enqueue" | "provider-acceptance" | "requested-action";
    sessionId: string;
    localId: string;
    diagnosticCorrelationId?: string;
    prismaCode?: string;
    error: unknown;
}>;

function reportPendingOperationError(context: PendingOperationErrorContext, message: string): void {
    warn(
        {
            module: "session-pending-service",
            operation: context.operation,
            sessionId: context.sessionId,
            localId: context.localId,
            correlationId: context.diagnosticCorrelationId ?? null,
            ...(context.prismaCode ? { prismaCode: context.prismaCode } : {}),
            err: context.operation === "requested-action"
                ? readUnexpectedActionErrorDiagnosticV1(context.error)
                : isTransactionConflictExhaustedError(context.error)
                ? { name: context.error.name, code: context.error.code }
                : context.error,
        },
        message,
    );
}

/** Only a person's own press counts, not one an Agent, a token or a computer makes. */
function isRefusedInputSentAgainByPerson(
    existing: Parameters<typeof isRefusedPendingInput>[0] & Readonly<{ targetExecutionRunId: string | null; requestedAction: unknown }>,
    authentication: SessionAccessAuthentication,
): boolean {
    return existing.targetExecutionRunId === null && authentication.verifiedPresentAccountCredential === true
        && !asksWithLimitedAccess(authentication)
        && (isRefusedPendingInput(existing) || existing.deliveryState === null && wasRefusedInputSentAgain(existing.requestedAction));
}

function storedRequestedAction(requestedAction: PendingRequestedActionV1, sentAgainAfterRefusal: boolean) {
    return sentAgainAfterRefusal ? { ...requestedAction, sentAgainAfterRefusal: true } : requestedAction;
}

function pendingRequestedActionReplacementData(
    requestedAction: PendingRequestedActionV1,
    updatedAt: Date,
    preserveRequestEqualityEvidence = false,
    sentAgainAfterRefusal = false,
) {
    return {
        requestedAction: storedRequestedAction(requestedAction, sentAgainAfterRefusal),
        ...(preserveRequestEqualityEvidence ? {} : { requestEqualityEvidenceV1: getActivePrismaRuntime().DbNull }),
        providerAction: null,
        deliveryState: null,
        deliveryBlockedReason: null,
        deliveryFailure: getActivePrismaRuntime().DbNull,
        updatedAt,
    } as const;
}
type PendingServiceTx = Tx;

function parsePendingExecutionTarget(value: string | null | undefined):
    | { ok: true; targetExecutionRunId: string | null }
    | { ok: false; error: "invalid-params" } {
    if (value == null) return { ok: true, targetExecutionRunId: null };
    const parsed = ExecutionRunIdSchema.safeParse(value);
    return parsed.success
        ? { ok: true, targetExecutionRunId: parsed.data }
        : { ok: false, error: "invalid-params" };
}

/**
 * Ordinary editor, delete, discard, restore, and reorder operations must not
 * race a delivery whose provider effect may already exist. The delivery-status
 * protocol owns that classification so newly represented uncertainty cannot
 * silently become editable here.
 */
function isOrdinaryPendingMutationFenced(fields: Readonly<{
    status: unknown;
    deliveryState?: unknown;
    deliveryBlockedReason?: unknown;
    discardedReason?: unknown;
}>): boolean {
    return isPendingDeliveryProviderEffectPossibleV1(normalizePendingDeliveryStatusV1(fields));
}

function isPendingDeliveryResolutionRaceError(error: unknown): boolean {
    return isPrismaErrorCode(error, "P2002") || isPrismaErrorCode(error, "P2025");
}

async function rejoinPendingDeliveryResolutionRace<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    } catch (error) {
        if (!isPendingDeliveryResolutionRaceError(error)) {
            throw error;
        }
        return operation();
    }
}

export type { PendingMessageRow } from "@/app/session/pending/mapPendingMessageRow";

/**
 * After an interruption the queued message replaces the continuation. `queued_user_input_only` asks for its start
 * alone: nothing is stored, also when nothing is queued.
 */
export type PendingContinuationAdmissionMode = "continuation_if_no_queued_user_input" | "queued_user_input_only";

function readVerifiedPendingSender(
    sender: Readonly<{
        localId: string;
        replacementLocalId?: string | null;
        followDeliveryV1?: SessionInputAdmissionReceiptV1['followDeliveryV1'];
        admissionMode?: PendingContinuationAdmissionMode;
        automatedInput?: true;
    } & ({ authentication: SessionAccessAuthentication }
        | { verifiedSignedSenderAccountId?: string; sessionOwnerAccountId: string })>,
): Readonly<{ verifiedPresentUser: true; actorAccountId?: string; sessionRelationship?: "owner" | "nonOwner" }> | undefined {
    if (sender.automatedInput || sender.followDeliveryV1 || sender.admissionMode !== undefined
        || isApprovalResultLocalIdV1(sender.localId)
        || isApprovalResultLocalIdV1(sender.replacementLocalId)) return undefined;
    if ("authentication" in sender) {
        return sender.authentication.verifiedPresentAccountCredential === true ? { verifiedPresentUser: true } : undefined;
    }
    const actorAccountId = sender.verifiedSignedSenderAccountId;
    if (!actorAccountId) return undefined;
    return { verifiedPresentUser: true, actorAccountId,
        sessionRelationship: actorAccountId === sender.sessionOwnerAccountId ? "owner" : "nonOwner" };
}

export type PendingSessionAuthenticationError = Extract<
    SessionAccessErrorCodeV1,
    "session_access_authentication_required" | "session_access_authentication_unavailable"
>;

type PendingSessionAccessError = "session-not-found" | "team_seat_required" | PendingSessionAuthenticationError;

/**
 * Preserve the credential continuation and missing-Session fallback shared by
 * Pending reads and queue controls. Input admission also exposes a typed refusal.
 */
function projectPendingSessionAccessError(
    status: Exclude<SessionAccessOperationDecision["status"], "allowed">,
): PendingSessionAccessError {
    if (status === "authentication_required") return "session_access_authentication_required";
    if (status === "authentication_unavailable") return "session_access_authentication_unavailable";
    if (status === "team_seat_required") return status;
    return "session-not-found";
}

function projectPendingInputAccessFailure(status: Exclude<SessionAccessOperationDecision["status"], "allowed">) {
    return status === "forbidden"
        ? { ok: false, error: "forbidden", code: "session_access_forbidden" } as const
        : { ok: false, error: projectPendingSessionAccessError(status) } as const;
}

async function projectPendingMessageRows(
    reader: Tx, rows: readonly PendingMessageRowRaw[], isOwner: boolean, recipientAccountId?: string,
): Promise<PendingMessageRow[]> {
    const actors = await projectSessionMessageAccountActors(reader, rows.map((row) => ({
        messageRole: row.messageRole,
        inputAdmissionReceipt: row.inputAdmissionReceipt,
        authorAccountId: row.authorAccountId,
    })));
    return rows.map((row, index) => mapPendingMessageRow(row, actors[index], isOwner, recipientAccountId));
}

/** Only managed wake diagnostics and autonomous check-in roots need more than author profiles. */
export function needsPendingSessionHydration(rows: readonly PendingMessageRowRaw[]): boolean {
    return rows.some(row => row.status === 'queued' && (
        (row.deliveryState == null && row.providerAction == null
            && readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt)?.admittedTarget != null)
        || (row.deliveryState === 'blocked' && row.deliveryBlockedReason === 'autonomous_check_in'
            && row.autonomousExchangeRootSessionId && row.autonomousExchangeRootLocalId)
    ));
}

async function projectPendingAutonomousExchangeRootsInTx(
    tx: Tx, sessionId: string, actorAccountId: string, authentication: SessionAccessAuthentication,
    rows: readonly PendingMessageRowRaw[], pending: PendingMessageRow[],
): Promise<PendingMessageRow[]> {
    // A shared viewer can inspect Pending without seeing the owning Account's
    // original input pointer. Read exact stored roots in a batch; never infer
    // an exchange from the newest transcript message.
    const roots = new Map<string, NonNullable<PendingMessageRow['autonomousExchangeRoot']>>();
    const held = rows.filter(row => row.status === 'queued' && row.deliveryState === 'blocked'
        && row.deliveryBlockedReason === 'autonomous_check_in'
        && row.autonomousExchangeRootSessionId && row.autonomousExchangeRootLocalId);
    if (held.length && !authentication.sessionRuntimePrincipal && !authentication.contentDisclosureSessionId && !authentication.apiTokenGrant
        && await tx.session.findFirst({ where: { id: sessionId, accountId: actorAccountId }, select: { id: true } })) {
        const accessWhere = await buildSessionAccessWhere({ mode: 'effective_access_v1', tx,
            accountId: actorAccountId, capability: 'readTranscript', authentication });
        for (let offset = 0; offset < held.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            const readable = await tx.sessionMessage.findMany({ where: {
                OR: held.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE).map(row => ({
                    sessionId: row.autonomousExchangeRootSessionId!, localId: row.autonomousExchangeRootLocalId!,
                })), session: { AND: [{ accountId: actorAccountId, archivedAt: null }, accessWhere] },
            }, select: { sessionId: true, localId: true } });
            for (const root of readable) if (root.localId) roots.set(JSON.stringify([root.sessionId, root.localId]),
                { sessionId: root.sessionId, localId: root.localId });
        }
    }
    const rawByLocalId = new Map(held.map(row => [row.localId, row]));
    if (!roots.size) return pending;
    return pending.map(row => {
        const raw = rawByLocalId.get(row.localId);
        const root = raw && roots.get(JSON.stringify([raw.autonomousExchangeRootSessionId, raw.autonomousExchangeRootLocalId]));
        return root ? { ...row, autonomousExchangeRoot: root } : row;
    });
}

async function projectPendingSessionMessageRows(sessionId: string, actorAccountId: string, rows: readonly PendingMessageRowRaw[],
    authentication: SessionAccessAuthentication, isOwner: boolean): Promise<PendingMessageRow[]> {
    if (rows.length === 0) return [];
    const recipientAccountId = authentication.sentByEmbedVisitor ? undefined : actorAccountId;
    if (!needsPendingSessionHydration(rows)) {
        // At most one actor per row. Keep a coherent snapshot for multi-batch profile reads.
        return inReadSnapshot(tx => projectPendingMessageRows(tx, rows, isOwner, recipientAccountId), {
            singleStatementRead: rows.length <= SESSION_MESSAGE_ACTOR_PROFILE_BATCH_SIZE,
        });
    }
    return inReadSnapshot(async tx => {
        const pending = await projectPendingMessageRows(tx, rows, isOwner, recipientAccountId);
        const holds = await readPendingActivationHoldReasonsInTx(tx, { sessionId, actorAccountId, rows,
            forEmbedVisitor: authentication.sentByEmbedVisitor !== undefined });
        const withRoots = await projectPendingAutonomousExchangeRootsInTx(tx, sessionId, actorAccountId, authentication, rows, pending);
        return withRoots.map(row => {
            const activationHoldReason = holds.get(row.localId);
            return activationHoldReason ? { ...row, activationHoldReason } : row;
        });
    }, { transactionClass: 'pending-activation-holds-read' });
}

export type ListPendingMessagesResult =
    | { ok: true; pending: PendingMessageRow[]; targetPendingState?: TargetPendingState;
        preparedFirstInput?: true; preparedFirstWithdrawn?: true; waiting?: SessionPendingPreparedFirstWaitingV1;
        preparedFirstResendRequired?: SessionPendingPreparedFirstResendRequiredV1;
        /** Main-route custody read: the statuses are current at least through this version. */
        pendingVersion?: number }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "internal" };

export type ReadSessionPendingStateResult =
    | { ok: true; pendingCount: number; pendingBlockedCount: number; pendingVersion: number }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "internal" };

export {
    listQueuedExecutionRunPendingTargetsForSessions,
    type QueuedExecutionRunPendingTarget,
} from "@/app/session/pending/queuedExecutionRunPendingTargets";

export async function readSessionPendingState(params: {
    actorUserId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
}): Promise<ReadSessionPendingStateResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";

    if (!actorUserId || !sessionId) return { ok: false, error: "invalid-params" };

    const decision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
    });
    if (decision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(decision.status) };
    if (decision.access.level !== "owner") return { ok: false, error: "forbidden" };

    try {
        const session = await db.session.findUnique({
            where: { id: sessionId },
            select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });
        if (!session) return { ok: false, error: "session-not-found" };
        return {
            ok: true,
            pendingCount: session.pendingCount ?? 0,
            pendingBlockedCount: session.pendingBlockedCount ?? 0,
            pendingVersion: session.pendingVersion ?? 0,
        };
    } catch {
        return { ok: false, error: "internal" };
    }
}

const PENDING_MESSAGE_ROW_SELECT = {
    localId: true,
    autonomousExchangeRootSessionId: true,
    autonomousExchangeRootLocalId: true,
    targetExecutionRunId: true,
    messageRole: true,
    providerAction: true,
    replyProgress: true,
    deliveryFailure: true,
    content: true,
    requestedAction: true,
    status: true,
    deliveryState: true,
    deliveryBlockedReason: true,
    position: true,
    createdAt: true,
    updatedAt: true,
    discardedAt: true,
    discardedReason: true,
    authorAccountId: true,
    inputAdmissionReceipt: true,
} as const;

export type PendingMessageListProjection = "full" | "localIds";

export type PendingMessageLocalIdRow = Readonly<{ localId: string }>;

export type ListPendingMessageLocalIdsResult =
    | { ok: true; pending: PendingMessageLocalIdRow[]; targetPendingState?: TargetPendingState; pendingVersion?: number }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "internal" };

type ListPendingMessagesParams = {
    actorUserId: string;
    sessionId: string;
    activationRequestId?: string;
    includeDiscarded?: boolean;
    includeNativeAnswers?: boolean;
    targetExecutionRunId?: string | null;
    authentication: SessionAccessAuthentication;
};

const PENDING_QUEUED_ORDER_BY = [
    { position: "asc" as const },
    { createdAt: "asc" as const },
    { localId: "asc" as const },
];

const PENDING_DISCARDED_ORDER_BY = [
    { updatedAt: "desc" as const },
    { createdAt: "desc" as const },
];

const PENDING_MESSAGE_LOCAL_ID_SELECT = { localId: true } as const;
const PENDING_MESSAGE_EXECUTION_RUN_LOCAL_ID_SELECT = { localId: true, deliveryState: true, deliveryBlockedReason: true } as const;

export async function readPendingHomeSessionInputPicture(params: Readonly<{
    accountId: string;
    sessionId: string;
    localId: string;
    uploadId: string;
    authentication: SessionAccessAuthentication;
}>) {
    const { accountId, sessionId, localId, uploadId, authentication } = params;
    const selection = await inReadSnapshot(async tx => {
        const decision = await resolveSessionAccessForOperation(tx, { accountId, sessionId, authentication, capability: 'readTranscript' });
        if (decision.status !== 'allowed') return { ok: false, error: projectPendingSessionAccessError(decision.status) } as const;
        const row = await tx.sessionPendingMessage.findUnique({
            where: { ...visibleMainPendingMessageWhere(sessionId), sessionId_localId: { sessionId, localId } },
            select: { localId: true, authorAccountId: true, inputAdmissionReceipt: true, messageRole: true, content: true },
        });
        return { ok: true, row } as const;
    });
    if (!selection.ok) return selection;
    return { ok: true, picture: await readAdmittedHomeSessionMessagePicture({ sessionId, uploadId, row: selection.row }) } as const;
}

export async function listPendingMessages(
    params: ListPendingMessagesParams & { projection: "localIds" },
): Promise<ListPendingMessageLocalIdsResult>;
export async function listPendingMessages(
    params: ListPendingMessagesParams & { projection: "full" },
): Promise<ListPendingMessagesResult>;
export async function listPendingMessages(
    params: ListPendingMessagesParams & { projection: PendingMessageListProjection },
): Promise<ListPendingMessagesResult | ListPendingMessageLocalIdsResult>;
export async function listPendingMessages(
    params: ListPendingMessagesParams & { projection?: undefined },
): Promise<ListPendingMessagesResult>;
export async function listPendingMessages(
    params: ListPendingMessagesParams & { projection?: PendingMessageListProjection },
): Promise<ListPendingMessagesResult | ListPendingMessageLocalIdsResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const includeDiscarded = params.includeDiscarded === true;
    const projection: PendingMessageListProjection = params.projection ?? "full";
    const localIdsOnly = projection === "localIds";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;

    if (!actorUserId || !sessionId) return { ok: false, error: "invalid-params" };

    const decision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
    });
    if (decision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(decision.status) };

    const visibility = params.includeNativeAnswers === true ? {} : { AND: ordinaryPendingMessageWhere() };
    if (params.activationRequestId !== undefined) {
        if (targetExecutionRunId !== null || localIdsOnly || includeDiscarded || params.includeNativeAnswers) {
            return { ok: false, error: "invalid-params" };
        }
        if (decision.access.level !== 'owner') return { ok: false, error: 'forbidden' };
        try {
            const requestId = params.activationRequestId;
            const readRow = (reader: Pick<Tx, 'sessionPendingMessage'>) => reader.sessionPendingMessage.findUnique({
                where: {
                    // The request that wakes a Session may also be a message to one of its background Runs.
                    sessionId_localId: { sessionId, localId: requestId },
                    ...visibility,
                },
                select: { ...PENDING_MESSAGE_ROW_SELECT, session: { select: {
                    pendingActivationRequestId: true, pendingActivationStatus: true, pendingActivationRequestedAt: true,
                    active: true, archivedAt: true, publisherGeneration: true, seq: true,
                } } },
            });
            type ExactRow = NonNullable<Awaited<ReturnType<typeof readRow>>>;
            const readResendReason = async (reader: Pick<Tx, 'machine' | 'account'>, row: ExactRow | null) => {
                if (!row || row.session.pendingActivationStatus !== 'waiting'
                    || row.session.pendingActivationRequestId !== requestId || !row.session.pendingActivationRequestedAt
                    || !isPristinePreparedBirth(row.session) || row.session.archivedAt) return undefined;
                const target = readWaitingPreparedFirstInputTarget(row, actorUserId);
                if (target?.sessionId !== sessionId || target.accountId !== actorUserId) return undefined;
                return readPreparedFirstResendReason(reader, target, row.createdAt);
            };
            let row = await readRow(db);
            if (await readResendReason(db, row)) {
                const settled = await inTx(async tx => {
                    await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
                    const current = await readRow(tx);
                    const reason = await readResendReason(tx, current);
                    if (!current || !reason) return { row: current };
                    await tx.sessionPendingMessage.update({
                        where: {
                            sessionId_localId: { sessionId, localId: requestId }, targetExecutionRunId: null,
                            status: 'queued', deliveryState: null, providerAction: null,
                        },
                        data: {
                            ...pendingDeliveryStatusToPersistence({ status: 'discarded', reason }),
                            discardedAt: new Date(),
                        },
                        select: { id: true },
                    });
                    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId });
                    const state = await applyPendingSessionStateChange({
                        tx, sessionId, ...pendingQueueCountChange(null, readPendingDeliveryStatus(current), { status: 'discarded', reason }),
                    });
                    afterTx(tx, () => {
                        void emitPendingChanged({
                            sessionId, changedByAccountId: actorUserId,
                            ...state, recipientCursors: resolveSessionAccountChangePublications(state.recipientCursors),
                        });
                    });
                    return { reason };
                });
                if (settled.reason) {
                    return { ok: true, pending: [], preparedFirstInput: true,
                        ...(params.authentication.verifiedPresentAccountCredential ? { preparedFirstResendRequired: settled.reason } : {}) };
                }
                row = settled.row ?? null;
            }
            // Normal publication moves the immutable receipt into the exact transcript row.
            const receiptRow = row ?? await db.sessionMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId: requestId },
                    targetExecutionRunId: null, sidechainId: null, messageRole: 'user' },
                select: { inputAdmissionReceipt: true, authorAccountId: true },
            });
            const prepared: Readonly<{ preparedFirstInput?: true; preparedFirstWithdrawn?: true }> = receiptRow && readOwnPreparedFirstInputReceipt(receiptRow, actorUserId)
                ? { preparedFirstInput: true as const,
                    ...(isCancelledPreparedFirstInput(row) ? { preparedFirstWithdrawn: true as const } : {}) }
                : {};
            const resend = params.authentication.verifiedPresentAccountCredential && prepared.preparedFirstInput
                ? readPreparedFirstResendRequired(row) : undefined;
            if (resend) return { ok: true, pending: [], ...prepared, preparedFirstResendRequired: resend };
            const requestedAt = row?.session.pendingActivationRequestedAt;
            if (!row || row.session.pendingActivationStatus !== 'waiting'
                || row.session.pendingActivationRequestId !== params.activationRequestId) {
                return { ok: true, pending: [], ...prepared };
            }
            const pending = await inReadSnapshot(tx => projectPendingMessageRows(tx, [row], true), { singleStatementRead: true });
            const [candidate] = pending;
            if (candidate && requestedAt && hasPresentOwnerStartRequest(row.inputAdmissionReceipt)) {
                return { ok: true, pending: [{ ...candidate, personMessageAt: requestedAt.getTime() }], ...prepared };
            }
            const waiting = requestedAt && !row.session.active && row.session.archivedAt === null
                ? projectWaitingPreparedFirstInput(row, actorUserId) : undefined;
            return { ok: true, pending, ...prepared, ...(waiting ? { waiting } : {}) };
        } catch {
            return { ok: false, error: 'internal' };
        }
    }
    const queuedWhere = { sessionId, targetExecutionRunId, status: "queued" as const, ...visibility };
    const discardedWhere = { ...buildVisiblePendingDiscardedWhere(sessionId, targetExecutionRunId, params.includeNativeAnswers), ...visibility };

    try {
        if (targetExecutionRunId !== null) {
            return await inReadSnapshot(async (tx) => {
                const session = await tx.session.findUnique({ where: { id: sessionId }, select: { pendingVersion: true } });
                if (!session) return { ok: false, error: "session-not-found" } as const;
                const queued = await tx.sessionPendingMessage.findMany({
                    where: queuedWhere,
                    orderBy: PENDING_QUEUED_ORDER_BY,
                    select: localIdsOnly ? PENDING_MESSAGE_EXECUTION_RUN_LOCAL_ID_SELECT : PENDING_MESSAGE_ROW_SELECT,
                });
                const discarded = includeDiscarded
                    ? await tx.sessionPendingMessage.findMany({
                        where: discardedWhere,
                        orderBy: PENDING_DISCARDED_ORDER_BY,
                        select: localIdsOnly ? PENDING_MESSAGE_LOCAL_ID_SELECT : PENDING_MESSAGE_ROW_SELECT,
                    })
                    : [];
                const counted = queued.filter(row => !isPendingTerminalTeamRefusal(row.deliveryState, row.deliveryBlockedReason));
                const pendingBlockedCount = counted.filter(row => row.deliveryState === "blocked").length;
                const targetPendingState: TargetPendingState = {
                    pendingCount: counted.length,
                    pendingBlockedCount,
                    pendingVersion: session.pendingVersion,
                };
                if (localIdsOnly) {
                    return {
                        ok: true,
                        pending: [...queued, ...discarded].map((row) => ({ localId: row.localId })),
                        targetPendingState,
                    } as const;
                }
                const rows = [...queued, ...discarded] as PendingMessageRowRaw[];
                const pending = await projectPendingMessageRows(tx, rows, decision.access.level === 'owner',
                    params.authentication.sentByEmbedVisitor ? undefined : actorUserId);
                return {
                    ok: true,
                    pending: await projectPendingAutonomousExchangeRootsInTx(tx, sessionId, actorUserId, params.authentication, rows, pending),
                    targetPendingState,
                } as const;
            });
        }

        const select = localIdsOnly ? PENDING_MESSAGE_LOCAL_ID_SELECT : PENDING_MESSAGE_ROW_SELECT;
        const buildMainResult = async (
            rows: ReadonlyArray<{ localId: string }>,
            pendingVersion?: number,
        ): Promise<ListPendingMessagesResult | ListPendingMessageLocalIdsResult> => {
            const version = pendingVersion === undefined ? {} : { pendingVersion };
            if (localIdsOnly) {
                return { ok: true, pending: rows.map((row) => ({ localId: row.localId })), ...version };
            }
            return {
                ok: true,
                pending: await projectPendingSessionMessageRows(
                    sessionId,
                    actorUserId,
                    rows as PendingMessageRowRaw[],
                    params.authentication,
                    decision.access.level === 'owner',
                ),
                ...version,
            };
        };

        if (!includeDiscarded) {
            const rows = await db.sessionPendingMessage.findMany({
                where: queuedWhere,
                orderBy: PENDING_QUEUED_ORDER_BY,
                select,
            });
            return await buildMainResult(rows);
        }

        // Read before the rows: every delivery-status writer bumps `pendingVersion` in its own
        // transaction, so rows read after this version are at least as new as it (never older).
        const versionRow = await db.session.findUnique({ where: { id: sessionId }, select: { pendingVersion: true } });
        if (!versionRow) return { ok: false, error: "session-not-found" };
        const [queued, discarded] = await Promise.all([
            db.sessionPendingMessage.findMany({
                where: queuedWhere,
                orderBy: PENDING_QUEUED_ORDER_BY,
                select,
            }),
            db.sessionPendingMessage.findMany({
                where: discardedWhere,
                orderBy: PENDING_DISCARDED_ORDER_BY,
                select,
            }),
        ]);

        return await buildMainResult([...queued, ...discarded], versionRow.pendingVersion);
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type EnqueuePendingMessageResult =
    | {
        ok: true;
        terminal?: false;
        suppressed?: false;
        didWrite: boolean;
        pending: PendingMessageRow;
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        recipientCursors: RecipientCursor[];
        meaningfulActivityAt?: Date;
        activationTarget?: PendingActivationTarget;
        resetStartWakeTarget?: PendingResetStartWakeTarget;
        managedActivationLocalId?: string;
        pendingActivationAuthorization?: PendingActivationAuthorizationV1;
        preparedFirstWaiting?: SessionPendingPreparedFirstWaitingV1;
      }
    | {
        ok: true;
        terminal: true;
        acceptedFollowInputLocalId?: string;
        suppressed?: false;
        didWrite: false;
        message: PendingTranscriptMessage & { requestedAction: PendingRequestedActionV1 };
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        recipientCursors: [];
      }
    | {
        ok: true;
        terminal?: false;
        suppressed: true;
        didWrite: false;
        pendingCount: number;
        pendingBlockedCount: number;
        pendingVersion: number;
        recipientCursors: RecipientCursor[];
        /** The queued message that took over the start this continuation asked for. */
        activationTarget?: PendingActivationTarget;
      }
    | {
        ok: false;
        error: "forbidden";
        code: "machine_reach_denied";
        details: MachineReachDenialDetailsV1;
      }
    | {
        ok: false;
        error: PendingSessionAccessError | "forbidden" | "invalid-params" | "internal";
        code?: EncryptionPolicyRejectionCode | "session_access_forbidden" | "encryption_material_unavailable";
        admissionRejectionCode?: SessionInputAdmissionRejectionCodeV1;
        failureCause?: ActionFailureCauseV1;
        requestId?: string;
      }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number; correlationId?: string };

export type PendingMessageDriveReach = Readonly<{
    callerMachineId: MachineDriveCaller;
    verifiedDriveReach?: VerifiedMachineDriveReach;
}>;

type PendingMessageInput = {
    mayWait?: SessionPendingEnqueueByMachineRequestV1['mayWait'];
    usageTimingV1?: UsageTimingBoundsV1 | null;
    nextTurnNote?: SessionInputAdmissionReceiptV1['nextTurnNote'];
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
    followSources?: SessionInputAdmissionReceiptV1['followSources'];
    followRelations?: SessionInputAdmissionReceiptV1['followRelations'];
    followDeliveryV1?: SessionInputAdmissionReceiptV1['followDeliveryV1'];
    reply?: SessionMessageReplyAdmissionV1;
    recovery?: SessionPendingEnqueueByMachineRequestV1['recovery'];
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    targetMachineId?: string;
    localId: string;
    messageRole?: unknown;
    deliveryMode?: "external_handoff";
    automatedInput?: true;

    admissionMode?: PendingContinuationAdmissionMode;
    requestedAction: PendingRequestedActionV1;
    resumeWhenAvailable?: boolean;
    requestEqualityEvidenceV1?: SessionInputRequestEqualityEvidenceV1;
    diagnosticCorrelationId?: string;
    homeCloudAction?: Readonly<{ placement: HomeSessionRuntimePlacement; requestId: HomeCloudRequester['requestId'];
        brokerJob?: HomeCloudRequester['brokerJob']; brokerSendAdmission?: HomeCloudRequester['brokerSendAdmission'];
        workflowInvocation?: HomeCloudRequester['workflowInvocation']; bindPicturesInTx?(tx: Tx): Promise<boolean> }>;
} & (
    | Readonly<{ ciphertext: string; content?: never }>
    | Readonly<{ content: PrismaJson.SessionPendingMessageContent; ciphertext?: never }>
);

type EnqueuePendingMessageInput = PendingMessageInput & { driveReach: PendingMessageDriveReach | null };

type PendingMessageAdmissionContext =
    | (Readonly<{
        kind: "account";
        authentication: SessionAccessAuthentication;
      }> & (
        | Readonly<{ access: EffectiveSessionAccess; requireOwner?: never;
            sessionActionOrigin?: HomeCloudRequester['sessionActionOrigin'] }>
        | Readonly<{ access?: never; requireOwner: true;
            requesterBootstrap?: SessionPendingTemplateOnboardingInputV1['requesterBootstrap'];
            preparedFirstMessage?: true }>
      ))
    | Readonly<{
        kind: "machine";
        sourceMachineId: string;
        /** The installation that proved itself on the sending connection. */
        sourceInstallationId?: string | null;
        /** A guest signed the start of this Run and the target is another computer: only their own Sessions, only as that Run. */
        onlyForGuestRun?: boolean;
        targetMachineId: string;
        verifiedSignedSenderAccountId?: string;
        collectionAccountId: string;
        verifiedSessionSpawnFirstInput?: true;
        restrictedQuotaContinuation?: RestrictedQuotaContinuation;
        scopedSessionFollowInput?: ScopedSessionFollowInput;
        inputAdmissionReceipt: Extract<SessionInputAdmissionReceiptV1, { issuer: "authenticatedMachine" }>;
      }>;

type RestrictedQuotaContinuation = NonNullable<VerifiedExternalActionExecutionRequest['restrictedQuotaContinuation']>;
type ScopedSessionFollowInput = NonNullable<VerifiedExternalActionExecutionRequest['scopedSessionFollowInput']>;

/** The computer that starts an Embed visitor's chat also sends the first message they gave with it. That message is theirs. */
async function withEmbedVisitorSenderInTx(tx: Tx, input: Readonly<{
    sessionTag: string; localId: string; createdByApiTokenId: string;
    receipt: Extract<SessionInputAdmissionReceiptV1, { issuer: "authenticatedMachine" }>;
}>): Promise<SessionInputAdmissionReceiptV1> {
    const { receipt } = input;
    // Only a start with a creation tag records the token it came with.
    if (!matchesSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: input.sessionTag, localId: input.localId })) return receipt;
    const token = await tx.accountApiToken.findUnique({ where: { id: input.createdByApiTokenId },
        select: { parentTokenId: true, accessGrant: true, parent: { select: { embedConfig: true } } } });
    const sentByEmbedVisitor = token ? readEmbedVisitorSender({ parentTokenId: token.parentTokenId, embedConfig: token.parent?.embedConfig }) : undefined;
    if (!token || !sentByEmbedVisitor) return receipt;
    const grant = createStoredReadSchema(ApiTokenGrantV1Schema).safeParse(token.accessGrant).data;
    return { ...receipt, ...buildSessionInputAdmissionReceipt({ issuer: "authenticatedMachine", sentByEmbedVisitor,
        callerInputConstraints: receipt.callerInputConstraints ?? grant }) };
}

function isAuthenticatedAccountRetryOfHostVerifiedEncryptedBytes(params: Readonly<{
    admission: PendingMessageAdmissionContext;
    actorUserId: string;
    authorAccountId: string | null;
    inputAdmissionReceipt: unknown;
    requestEqualityEvidenceV1: unknown;
    existingContent: PrismaJson.SessionMessageContent;
    candidateContent: PrismaJson.SessionMessageContent;
}>): boolean {
    if (
        params.admission.kind !== "account"
        || params.authorAccountId !== null && params.authorAccountId !== params.actorUserId
        || params.existingContent.t !== "encrypted"
        || params.candidateContent.t !== "encrypted"
        || !isDeepStrictEqual(params.existingContent, params.candidateContent)
    ) {
        return false;
    }
    const receipt = readStoredSessionInputAdmissionReceipt(params.inputAdmissionReceipt);
    const evidence = createStoredReadSchema(SessionInputRequestEqualityEvidenceV1Schema).safeParse(params.requestEqualityEvidenceV1);
    return receipt?.issuer === "authenticatedAccount"
        && receipt.actorAccountId === params.actorUserId
        && evidence.success
        && evidence.data.kind === "e2eeTag";
}

export async function enqueuePendingMessage(
    params: PendingMessageInput & Readonly<{ authentication: SessionAccessAuthentication;
        followSourceApp?: Pick<Fastify, 'forwardRpcForUser'>;
        driveReach?: PendingMessageDriveReach | null;
        sessionActionOrigin?: HomeCloudRequester['sessionActionOrigin'] }>,
): Promise<EnqueuePendingMessageResult> {
    // Ordinary Account ingress cannot author host-derived E2EE correspondence.
    // Machine admission and the finite signed template-birth ingress carry it
    // through their separately verified admission contexts.
    if (params.requestEqualityEvidenceV1 !== undefined) {
        return { ok: false, error: "invalid-params" };
    }
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    if (!actorUserId || !sessionId) return { ok: false, error: "invalid-params" };
    const decision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
        ...(params.homeCloudAction ? {
            apiTokenAction: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, targetMachineId: null },
        } : {}),
    });
    if (decision.status !== "allowed") return projectPendingInputAccessFailure(decision.status);
    const limits = params.authentication.callerInputConstraints ?? params.authentication.apiTokenGrant;
    if (params.targetExecutionRunId && decision.access.level !== "owner" && limits?.permissionModes) {
        // The Run compares a token's limits with its own mode and model. In a collaborator's receipt
        // the modes can't be told from what sharing allows, so the Run could not. Sharing never limits models.
        return { ok: false, error: "forbidden", admissionRejectionCode: "session_input_unauthorized" };
    }
    let executionRunFrontier: ExecutionRunFollowFrontierWitness | undefined;
    const original = params.followDeliveryV1?.original;
    if (original && isRunFollowOriginalV1(original) && original.source.kind === 'execution_run') {
        if (!params.followSourceApp) return { ok: false, error: 'forbidden' };
        const read = await readCurrentExecutionRunFollowSource({ app: params.followSourceApp, accountId: actorUserId,
            ...original.source, authentication: params.authentication });
        if (!read.ok || 'terminalEventId' in original && read.value.terminalEventId !== original.terminalEventId) return { ok: false, error: 'forbidden' };
        executionRunFrontier = read.value;
    }
    return await enqueuePendingMessageWithAdmission({
        ...params,
        driveReach: params.driveReach ?? null,
        ...(executionRunFrontier ? { executionRunFrontier } : {}),
    }, {
        kind: "account",
        authentication: params.authentication,
        access: decision.access,
        sessionActionOrigin: params.sessionActionOrigin,
    });
}

async function enqueuePendingMessageWithAdmission(
    params: EnqueuePendingMessageInput,
    admission: PendingMessageAdmissionContext,
): Promise<EnqueuePendingMessageResult> {
    const prepared = preparePendingMessageAdmission(params, admission);
    if (!prepared.ok) return prepared;
    const { sessionId } = params;
    const { localId } = prepared;
    const replyDiscussionId = params.reply?.discussion?.discussionId;
    try {
        const startedAt = performance.now();
        const result = await inPendingQueuePositionTx(sessionId, tx => pendingPublicationResult<EnqueuePendingMessageResult>(
            () => prepared.admitInTx(tx),
        ), admission.kind === "machine" ? admission.targetMachineId : params.targetMachineId,
        replyDiscussionId ? async tx => [...await resolveDiscussionAudienceInTx(tx, replyDiscussionId)].sort() : undefined);
        if (result.ok && result.didWrite && result.pending.messageRole === "user"
            && /^[a-zA-Z0-9:_-]+$/.test(sessionId) && /^[a-zA-Z0-9:_-]+$/.test(localId)) {
            log({
                module: "session-input-journey",
                phase: "home_pending_input_accepted",
                sessionId,
                localId,
                durationMs: performance.now() - startedAt,
            }, "[Session input] Pending admission");
        }
        return result;
    } catch (error) {
        // inTx owns terminal classification. Preserve its typed refusal;
        // raw indeterminate commit failures remain on the unknown-outcome path.
        const acquisitionUnavailable = isTransactionAcquisitionUnavailableError(error);
        if (isTransactionStorageError(error)) {
            reportPendingOperationError({
                operation: "enqueue",
                sessionId,
                localId,
                diagnosticCorrelationId: params.diagnosticCorrelationId,
                ...(acquisitionUnavailable ? { prismaCode: "P2028" } : {}),
                error,
            }, acquisitionUnavailable
                ? "pending delivery transaction acquisition failed"
                : "pending delivery transaction temporarily unavailable");
            return {
                ok: false,
                error: "transaction-unavailable",
                retryAfterMs: PENDING_TRANSACTION_RETRY_AFTER_MS,
                ...(params.diagnosticCorrelationId ? { correlationId: params.diagnosticCorrelationId } : {}),
            };
        }
        if (error instanceof SessionInputPermissionModesDisjointError) {
            return { ok: false, error: "forbidden", admissionRejectionCode: error.code };
        }
        reportPendingOperationError({
            operation: "enqueue",
            sessionId,
            localId,
            diagnosticCorrelationId: params.diagnosticCorrelationId,
            error,
        }, "pending delivery operation failed");
        return { ok: false, error: "internal" };
    }
}

type PendingMessageEnqueueFailure = Extract<EnqueuePendingMessageResult, { ok: false }>;

/** Use the transcript admission of a newly inserted reaction, under the Pending queue transaction. */
export async function enqueueSessionReactionWakeInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    actorUserId: string;
    authentication: SessionAccessAuthentication;
    access: EffectiveSessionAccess;
    content?: PrismaJson.SessionPendingMessageContent;
}>): Promise<
    | { status: "fact_only" }
    | { status: "queued"; localId: string }
    | { status: "rejected"; failure: PendingMessageEnqueueFailure }
> {
    if (!input.access.capabilities.submitAgentInput) return { status: "fact_only" };
    if (!input.content) return { status: "rejected", failure: { ok: false, error: "invalid-params" } };
    // The reaction fact owns retry identity. Only its new admitted occurrence
    // calls this function, and a remove/re-add gets a fresh Pending identity.
    const localId = `${SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1}${randomUUID()}`;
    const prepared = preparePendingMessageAdmission({
        actorUserId: input.actorUserId,
        sessionId: input.sessionId,
        localId,
        content: input.content,
        messageRole: "user",
        requestedAction: { v: 1, kind: "enqueue" },
        resumeWhenAvailable: true,
        driveReach: null,
    }, { kind: "account", authentication: input.authentication, access: input.access }, 'reaction');
    if (!prepared.ok) return { status: "rejected", failure: prepared };
    let result: PendingPublicationFields<EnqueuePendingMessageResult>;
    try {
        result = await prepared.admitInTx(tx);
    } catch (error) {
        if (error instanceof SessionInputPermissionModesDisjointError) {
            return { status: "rejected", failure: { ok: false, error: "forbidden", admissionRejectionCode: error.code } };
        }
        throw error;
    }
    if (!result.ok) return { status: "rejected", failure: result };
    const committed = await pendingPublicationResult<EnqueuePendingMessageResult>(async () => result);
    afterTx(tx, () => {
        void publishPendingInputAdmissionResult({ accountId: input.actorUserId, sessionId: input.sessionId, localId },
            committed.resolveResult()).catch(error => reportPendingOperationError({
            operation: "enqueue", sessionId: input.sessionId, localId, error,
        }, "failed to publish reaction wake"));
    });
    return { status: "queued", localId };
}

function preparePendingMessageAdmission(params: EnqueuePendingMessageInput, admission: PendingMessageAdmissionContext,
    eventKind?: Extract<SessionInputAdmissionReceiptV1, { issuer: 'authenticatedAccount' }>['eventKind']):
    | PendingMessageEnqueueFailure
    | Readonly<{ ok: true; localId: string; admitInTx: (tx: Tx) => Promise<PendingPublicationFields<EnqueuePendingMessageResult>> }> {
    const requestAccountId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const localId = readPendingLocalId(params.localId) ?? "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const deliveryMode = params.deliveryMode === undefined || params.deliveryMode === "external_handoff"
        ? params.deliveryMode
        : null;
    const admissionMode = params.admissionMode === undefined || params.admissionMode === "continuation_if_no_queued_user_input"
        || params.admissionMode === "queued_user_input_only"
        ? params.admissionMode
        : null;
    const requestedActionResult = PendingMessageRequestedActionV1Schema.safeParse(params.requestedAction);
    const requestEqualityEvidenceResult = params.requestEqualityEvidenceV1 === undefined
        ? undefined
        : SessionInputRequestEqualityEvidenceV1Schema.safeParse(params.requestEqualityEvidenceV1);
    const ciphertext = "ciphertext" in params && typeof params.ciphertext === "string" ? params.ciphertext : "";
    const rawContent =
        "content" in params ? params.content : ciphertext ? ({ t: "encrypted", c: ciphertext } satisfies PrismaJson.SessionPendingMessageContent) : null;

    if (
        !requestAccountId
        || !sessionId
        || !localId
        || !rawContent
        || deliveryMode === null
        || admissionMode === null
        || !requestedActionResult.success
        || requestEqualityEvidenceResult !== undefined && !requestEqualityEvidenceResult.success
    ) {
        return { ok: false, error: "invalid-params" };
    }
    const recovery = params.recovery;
    const restrictedQuotaContinuation = admission.kind === 'machine' ? admission.restrictedQuotaContinuation : undefined;
    const scopedSessionFollowInput = admission.kind === 'machine' ? admission.scopedSessionFollowInput : undefined;
    if (recovery && (admission.kind !== 'machine' || requestedActionResult.data.kind !== 'enqueue' || targetExecutionRunId !== null)) {
        return { ok: false, error: 'invalid-params' };
    }
    const staleRecovery = { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_recovery_stale' } as const;
    if (restrictedQuotaContinuation && recovery?.kind !== 'resume') return staleRecovery;
    // A provider-quota continuation keeps its ordinary priority over waiting inputs.
    const requestedAction = restrictedQuotaContinuation ? { v: 1, kind: 'send_now' } as const : requestedActionResult.data;
    if (requestedAction.kind === 'recover_execution_run' && targetExecutionRunId === null) {
        return { ok: false, error: 'invalid-params' };
    }
    if (params.nextTurnNote !== undefined && (params.nextTurnNote !== 'file_review_note.v1'
        || requestedAction.kind !== 'enqueue' || targetExecutionRunId !== null
        || deliveryMode !== undefined || admissionMode !== undefined || params.resumeWhenAvailable === true
        || params.reply !== undefined || params.followDeliveryV1 !== undefined)) {
        return { ok: false, error: 'invalid-params' };
    }
    if (requestedAction.kind === 'reset_start' && (targetExecutionRunId !== null || deliveryMode !== undefined
        || admissionMode !== undefined || params.resumeWhenAvailable === true)) return { ok: false, error: 'invalid-params' };
    const directTokenInput = admission.kind === "account" && admission.authentication.apiTokenGrant !== undefined;
    if (directTokenInput && params.messageRole !== undefined && params.messageRole !== null && params.messageRole !== "user") {
        return { ok: false, error: "invalid-params" };
    }
    if (targetExecutionRunId !== null && (deliveryMode !== undefined || admissionMode !== undefined)) {
        return { ok: false, error: "invalid-params" };
    }
    if (rawContent.t === "encrypted" && (!rawContent.c || typeof rawContent.c !== "string")) return { ok: false, error: "invalid-params" };
    if (rawContent.t === "plain" && !("v" in rawContent)) return { ok: false, error: "invalid-params" };
    const content = normalizeSessionMessageContentForStorage(
        params.homeCloudAction?.bindPicturesInTx ? rawContent : stripUnboundHomePictureCustody(rawContent),
    );
    if (!content) return { ok: false, error: "invalid-params" };
    if (restrictedQuotaContinuation && content.t === 'plain' && resolveSessionMessageRole({ content }).messageRole !== 'user') {
        return { ok: false, error: 'invalid-params' };
    }
    if (admission.kind === 'machine' && params.reply) {
        params = { ...params, reply: bindWorkflowReplyAdmission(params.reply, content) };
    }
    if (
        content.t === "plain" && requestEqualityEvidenceResult !== undefined
        || content.t === "encrypted"
            && requestEqualityEvidenceResult !== undefined
            && requestEqualityEvidenceResult.data.kind !== "e2eeTag"
    ) {
        return { ok: false, error: "invalid-params" };
    }
    const requestEqualityEvidenceV1 = requestEqualityEvidenceResult?.data;

    // A Pending row materializes into a transcript row under its own localId,
    // so every Pending ingress is a generic client-facing message ingress. The
    // reserved Agent-transition divider namespace is refused HERE, at the one
    // admission choke point every Pending adapter funnels through, rather than
    // at each adapter: an authenticated Machine on the same Account reaches
    // this owner without passing any route, and a row planted at the
    // deterministic divider id would permanently conflict every future cutover
    // for that Session. `invalid-params` is the already-understood typed
    // failure — the HTTP adapter answers 400 `invalid-params` and the Machine
    // adapter answers `rejected`/`session_input_invalid`.
    const sentByEmbedVisitor = admission.kind === "account"
        ? admission.authentication.sentByEmbedVisitor : admission.inputAdmissionReceipt.sentByEmbedVisitor;
    if (isSessionAgentTransitionDividerLocalId(localId) || (!eventKind && isSessionReactionWakeLocalIdV1(localId))
        || (sentByEmbedVisitor && (isHostSentLocalId(localId) || isApprovalResultLocalIdV1(localId)))) {
        return { ok: false, error: "invalid-params" };
    }
    const continuation = isContinuationLocalId(localId);
    const preparedFirstAdmission = admission.kind === 'account' && admission.requireOwner && admission.preparedFirstMessage
        ? admission : undefined;
    if (preparedFirstAdmission && preparedFirstAdmission.authentication.verifiedPresentAccountCredential !== true) {
        return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' };
    }
    const canReleaseOrdinaryInputHold = targetExecutionRunId === null && deliveryMode === undefined && !eventKind
        && (requestedAction.kind === 'enqueue' || requestedAction.kind === 'steer_if_active');
    const collectionRequested = params.mayWait === true && targetExecutionRunId === null
        && requestedAction.kind === 'enqueue' && !continuation && !eventKind && !recovery && !params.nextTurnNote
        && !params.reply && !params.followDeliveryV1 && !params.followSources && !params.followRelations
        && !deliveryMode && !admissionMode && !isSessionMessageReplyPublicationLocalIdV1(localId);
    const authenticatedSourceSessionId = admission.kind === 'account' && admission.authentication.authority === 'account_automation'
        && (admission.authentication.sessionRuntimePrincipal || admission.authentication.externalActionExecutionAuthorized === true)
        ? admission.authentication.contentDisclosureSessionId : undefined;
    const verifiedPeerSessionId = authenticatedSourceSessionId !== sessionId ? authenticatedSourceSessionId : undefined;
    const protectedCollectionRequest = collectionRequested && content.t === 'plain'
        ? readSessionInputRequest(readPlainMessageMeta(content)) : undefined;
    const canCollect = collectionRequested
        && (admission.kind === 'machine' ? !admission.verifiedSignedSenderAccountId : verifiedPeerSessionId !== undefined)
        && (content.t === 'encrypted' || (protectedCollectionRequest?.v === 1
            && !protectedCollectionRequest.replyIntent && !protectedCollectionRequest.returnedAnswer
            && !protectedCollectionRequest.followDeliveryV1 && !protectedCollectionRequest.discussionAddressing
            && !protectedCollectionRequest.sourceSession?.discussionAddressing
            && (admission.kind === 'account' || Boolean(protectedCollectionRequest.sourceSession
                && protectedCollectionRequest.sourceSession.sourceSessionId !== sessionId))));
    const noRecipientCursors: SessionAccountChangePublication[] = [];
    return { ok: true, localId, admitInTx: async tx => {
            if (restrictedQuotaContinuation && !await readRunningRestrictedMachineSessionInTx(
                tx, restrictedQuotaContinuation.placement, sessionId, { admittedWork: true },
            )) return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' } as const;
            const session = await tx.session.findUnique({
                where: { id: sessionId },
                select: {
                    tag: true,
                    archivedAt: true,
                    ...(preparedFirstAdmission ? { publisherGeneration: true, seq: true } as const : {}),
                    ...(verifiedPeerSessionId ? { deliveryMutes: true } as const : {}),
                    ...(continuation || recovery ? { latestTurnStatus: true, latestTurnId: true } as const : {}),
                    ...(recovery ? { runtimeActivityState: true } as const : {}),
                    encryptionMode: true,
                    pendingCount: true,
                    pendingBlockedCount: true,
                    pendingVersion: true,
                    runtimeMachineTarget: true,
                    createdByApiTokenId: true,
                    ...(canReleaseOrdinaryInputHold ? { usageLimitWait: { select: { armed: true, dueAtMs: true } } } as const : {}),
                    ...PENDING_ACTIVATION_ARMING_SESSION_SELECT,
                },
            });
            if (!session) return { ok: false, error: "session-not-found" } as const;
            // Hosted requester custody permits ordinary input, not authoring or
            // probing the requester's Account-private Follow rule witnesses.
            if (admission.kind === 'machine' && admission.inputAdmissionReceipt.followSources?.length
                && requestAccountId !== session.accountId) return {
                ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized',
            } as const;
            // One read of each retained row for this localId serves reply, suppression and idempotency checks:
            // nothing below writes either row before the idempotency decision.
            const isApprovalAnswer = targetExecutionRunId === null && isApprovalResultLocalIdV1(localId);
            const retainedPending = await tx.sessionPendingMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId } },
                select: {
                    id: true,
                    deliveryFailure: isApprovalAnswer,
                    localId: true,
                    targetExecutionRunId: true,
                    messageRole: true,
                    content: true,
                    requestedAction: true,
                    status: true,
                    deliveryState: true,
                    deliveryBlockedReason: true,
                    position: true,
                    createdAt: true,
                    updatedAt: true,
                    discardedAt: true,
                    discardedReason: true,
                    authorAccountId: true,
                    inputAdmissionReceipt: true,
                    requestEqualityEvidenceV1: true,
                    providerAction: true,
                    replyProgress: true,
                },
            });
            if (isDeepStrictEqual(retainedPending?.requestedAction, PENDING_NATIVE_ANSWER_REQUESTED_ACTION)) {
                return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_idempotency_conflict' } as const;
            }
            const readRetainedTranscript = () => tx.sessionMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId } },
                select: { contentBytes: true,
                    id: true,
                    seq: true,
                    localId: true,
                    sidechainId: true,
                    targetExecutionRunId: true,
                    content: true,
                    messageRole: true,
                    deliveryResolution: true,
                    inputAdmissionReceipt: true,
                    authorAccountId: true,
                    requestEqualityEvidenceV1: true,
                    replyProgress: true,
                    createdAt: true,
                    updatedAt: true,
                },
            }).then(row => decodeStoredSessionMessage(row));
            const retainedTranscript = retainedPending ? undefined : await readRetainedTranscript();
            const retainedReplyRow = retainedPending ?? retainedTranscript;
            const readRecoveryOriginal = (witness: NonNullable<typeof recovery>) => tx.sessionMessage.findFirst({
                where: { sessionId, localId: witness.originalLocalId, acceptedTurnId: witness.turnId, acceptedTurnKind: 'newTurn',
                    targetExecutionRunId: null, sidechainId: null, messageRole: 'user' },
                select: { seq: true, ...(restrictedQuotaContinuation ? { inputAdmissionReceipt: true, replyProgress: true } as const : {}) },
            });
            const restrictedOriginal = restrictedQuotaContinuation && recovery ? await readRecoveryOriginal(recovery) : null;
            const step = restrictedQuotaContinuation?.step;
            const workflow = restrictedQuotaContinuation && restrictedOriginal && step
                ? readPlacedWorkflowInputInvocation(restrictedOriginal, step.runId, { ...restrictedQuotaContinuation.placement, sessionId })
                : undefined;
            if (restrictedQuotaContinuation && recovery) {
                if (!restrictedOriginal || step && !workflow) return staleRecovery;
                if (localId !== deriveRestrictedSessionContinuationLocalId(sessionId, recovery.originalLocalId, recovery.turnId)) return staleRecovery;
            }
            const suppressedReceipt = retainedPending?.status === 'discarded' && retainedPending.discardedReason === 'session_input_muted'
                ? readStoredSessionInputAdmissionReceipt(retainedPending.inputAdmissionReceipt) : undefined;
            const suppressedDiscussionReplay = suppressedReceipt?.issuer === 'authenticatedMachine'
                && suppressedReceipt.discussionAddressing !== undefined
                && isDeepStrictEqual(suppressedReceipt.discussionAddressing, params.reply?.discussion);
            // Rejected custody deliberately has no live reply obligation. Its
            // exact replay still passes Machine/target/issuer admission below.
            if (retainedReplyRow && !suppressedDiscussionReplay) {
                const retained = retainedReplyRow.replyProgress == null ? null : SessionMessageReplyProgressV1Schema.safeParse(retainedReplyRow.replyProgress);
                if (retained && (!retained.success || !matchesOriginalReplyAdmission(retained.data, params.reply, undefined, restrictedQuotaContinuation ? localId : undefined))
                    || !retained && params.reply !== undefined) return { ok: false, error: 'invalid-params' } as const;
            }
            // A Machine hosting a requester Session authenticates as its
            // custodian, not the Session owner. Only the exact hosting Machine
            // may use that owner's tuple; current AccessKey/C41 admission below
            // still decides whether that tuple can receive input.
            // A cross-Machine started-work return uses the verified source's owner tuple.
            const startedWork = admission.kind === 'machine' ? admission.inputAdmissionReceipt.startedWorkReturn : undefined;
            const runHandover = startedWork?.kind === 'execution_run_handover' ? startedWork : undefined;
            if (admission.kind === 'machine' && runHandover
                && !await canAttestExecutionRunHandoverInTx(tx, session.accountId, admission, runHandover)) {
                return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' } as const;
            }
            const forSessionOwner = admission.kind === "machine" && (runHandover !== undefined || admission.sourceMachineId === admission.targetMachineId
                || await isWorkflowRunInputForSessionOwnerInTx(tx, { admission, requestAccountId, ownerAccountId: session.accountId, content,
                    ordinaryMessage: requestedAction.v === 1 && requestedAction.kind !== 'reset_start' && targetExecutionRunId === null && !recovery }));
            if (admission.kind === "machine" && admission.onlyForGuestRun && !forSessionOwner) {
                return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' } as const;
            }
            const actorUserId = forSessionOwner ? session.accountId : requestAccountId;
            const access = admission.kind === "account" && !admission.requireOwner
                ? { ok: true, access: admission.access } as const
                : await assertSessionOwnerInTx({ tx, accountId: actorUserId, sessionId });
            if (!access.ok) return { ok: false, error: projectPendingSessionAccessError(access.reason) } as const;
            if (preparedFirstAdmission) {
                if (requestedAction.kind !== 'send_now' || readPreparedFirstInputLocalId(session.tag) !== localId
                    || !preparedFirstAdmission.requesterBootstrap || session.createdByApiTokenId !== null) {
                    return { ok: false, error: 'invalid-params' } as const;
                }
                const retainedReceipt = readPreparedFirstInputReceipt(retainedReplyRow?.inputAdmissionReceipt);
                if (retainedReplyRow && (!retainedReceipt || retainedReceipt.actorAccountId !== actorUserId
                    || retainedReceipt.admittedTarget?.machineId !== params.targetMachineId)) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_idempotency_conflict' } as const;
                }
                if (isCancelledPreparedFirstInput(retainedPending)) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_cancelled' } as const;
                }
                if (!retainedReplyRow && (!isPristinePreparedBirth(session) || session.pendingCount !== 0
                    || session.pendingActivationRequestId !== null)) {
                    return { ok: false, error: 'invalid-params' } as const;
                }
            }
            const recipientAccountId = admission.kind === 'account' && !admission.authentication.sentByEmbedVisitor
                ? actorUserId : undefined;
            const acknowledgesManagedActivation = admission.kind === 'account'
                && access.access.level === 'owner' && targetExecutionRunId === null;
            let inputAdmissionReceipt = admission.kind === "account"
                ? SessionInputAdmissionReceiptV1Schema.parse({
                    ...buildSessionInputAdmissionReceipt({ issuer: "authenticatedAccount", access: access.access,
                        verifiedPresentUser: readVerifiedPendingSender({
                            authentication: admission.authentication, localId, followDeliveryV1: params.followDeliveryV1, admissionMode,
                            automatedInput: preparedFirstAdmission ? true : params.automatedInput,
                        })?.verifiedPresentUser,
                        callerInputConstraints: admission.authentication.callerInputConstraints ?? admission.authentication.apiTokenGrant,
                        sentByEmbedVisitor: admission.authentication.sentByEmbedVisitor,
                        ...(params.nextTurnNote ? { nextTurnNote: params.nextTurnNote } : {}) }),
                    ...(eventKind ? { eventKind } : {}),
                    ...(preparedFirstAdmission ? { preparedFirstMessageState: 'retained' } : {}),
                    ...(params.followSources ? { followSources: params.followSources } : {}),
                    ...(params.followRelations ? { followRelations: params.followRelations } : {}),
                    ...(params.followDeliveryV1 ? { followDeliveryV1: params.followDeliveryV1 } : {}),
                })
                : session.createdByApiTokenId === null ? admission.inputAdmissionReceipt
                    : await withEmbedVisitorSenderInTx(tx, { sessionTag: session.tag, localId, createdByApiTokenId: session.createdByApiTokenId,
                        receipt: admission.inputAdmissionReceipt });
            if (session.archivedAt !== null) {
                return {
                    ok: false,
                    error: "invalid-params",
                    admissionRejectionCode: "session_input_archived",
                } as const;
            }
            const retainedPlacement = readStoredCommittedSessionInputMachineTarget({ ...session, id: sessionId });
            // External handoff reserves caller-owned delivery. The Session's placement
            // admits its main runner only, including ordinary input held while it is stopped.
            const usesSessionRunner = deliveryMode !== "external_handoff";
            const usesHomeRunner = usesSessionRunner && retainedPlacement != null && 'kind' in retainedPlacement;
            const requiresMachineTarget = usesSessionRunner && !usesHomeRunner;
            // The target this transaction admitted under the census lock of its controllers.
            let transactionAdmittedTarget: SessionInputMachineTargetV1 | undefined;
            let foreignCommittedTarget = false;
            let targetIsStarting = false;
            let validatedTargetMachineId: string | null = null;
            // The computer the Session runs on hears it too: its own owner took the access away.
            const discloseWithdrawal = admission.kind === 'machine'
                ? retainedPlacement != null && 'machineId' in retainedPlacement && retainedPlacement.machineId === admission.sourceMachineId
                : acknowledgesManagedActivation && admission.authentication.authority === 'present_user'
                    && !session.active && requestedAction.kind === 'enqueue';
            const committedTarget = !requiresMachineTarget || session.runtimeMachineTarget == null ? undefined
                : await resolveCommittedSessionInputMachineTargetInTx(tx, { ...session, id: sessionId },
                    discloseWithdrawal ? { discloseToSessionOwner: true } : undefined);
            const bindingUnavailable = acknowledgesManagedActivation
                ? { error: 'forbidden', admissionRejectionCode: 'session_input_machine_binding_unavailable' } as const
                : { error: 'session-not-found', admissionRejectionCode: 'session_input_target_unavailable',
                    failureCause: projectActionFailureCauseV1(undefined, 'session.input.committed_machine_binding') } as const;
            const actionPlacement = params.homeCloudAction?.placement;
            if (actionPlacement && (!usesHomeRunner || retainedPlacement.homeId !== actionPlacement.homeId
                || retainedPlacement.accountId !== actionPlacement.accountId || retainedPlacement.sessionId !== actionPlacement.sessionId)) {
                return { ok: false, ...bindingUnavailable } as const;
            }
            if (committedTarget === 'access_removed') {
                return { ok: false, ...bindingUnavailable,
                    failureCause: { phase: 'session.input.committed_machine_binding', errorClass: 'HttpStatusError',
                        errorCode: committedTarget, httpStatus: 403 },
                    ...(params.diagnosticCorrelationId ? { requestId: params.diagnosticCorrelationId } : {}),
                } as const;
            }
            if (usesHomeRunner) {
                const provenance = readSessionMessageProvenance(readPlainMessageMeta(content), 'stored');
                if (provenance?.kind === 'workflow_invocation'
                    && !isDeepStrictEqual(provenance, params.homeCloudAction?.workflowInvocation)) {
                    return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_untrusted_assertion' } as const;
                }
                if (admission.kind !== 'account' || targetExecutionRunId !== null || params.targetMachineId !== undefined) {
                    return { ok: false, ...bindingUnavailable } as const;
                }
                if (session.encryptionMode !== 'plain') {
                    return { ok: false, error: 'invalid-params', code: 'encryption_material_unavailable' } as const;
                }
            }
            const sessionEncryptionMode: "e2ee" | "plain" = session.encryptionMode === "plain" ? "plain" : "e2ee";
            const messageRole = resolveSessionMessageRole({
                content,
                suppliedRole: readSuppliedMessageRole({ actorAccountId: actorUserId, ownerAccountId: session.accountId,
                    withApiToken: directTokenInput, content, messageRole: params.messageRole, waitsToBeSent: true }),
                telemetry: {
                    sessionId,
                    storageMode: sessionEncryptionMode,
                    source: "pending-message",
                },
            }).messageRole;
            if (directTokenInput && messageRole !== "user") return { ok: false, error: "invalid-params" } as const;
            // The owner can hold input on this Session while its replacement starts. This receipt
            // holds text at the Home and does not admit a Machine to deliver it.
            const waitForReplacement = requiresMachineTarget && committedTarget === undefined
                && retainedPlacement != null && 'machineId' in retainedPlacement
                && (params.targetMachineId === undefined || params.targetMachineId === retainedPlacement.machineId)
                && acknowledgesManagedActivation && admission.kind === 'account' && !session.active
                && inputAdmissionReceipt.issuer === 'authenticatedAccount' && inputAdmissionReceipt.verifiedPresentUser === true
                && messageRole === 'user' && !params.driveReach && !eventKind && !params.reply && !admissionMode
                && params.resumeWhenAvailable === false
                && (requestedAction.kind === 'enqueue' || requestedAction.kind === 'steer_if_active' || requestedAction.kind === 'send_now')
                && (await readSessionReplacementContinuationsInTx(tx, actorUserId, [{ ...session, id: sessionId }]))
                    .get(sessionId)?.status === 'resume';
            if (requiresMachineTarget && !waitForReplacement && session.runtimeMachineTarget != null && !committedTarget) {
                return { ok: false, ...bindingUnavailable } as const;
            }
            if (requiresMachineTarget && !waitForReplacement && (admission.kind === "machine" || targetExecutionRunId !== null || params.targetMachineId !== undefined || committedTarget)) {
                if (admission.kind === "machine" && session.accountId !== actorUserId) {
                    return {
                        ok: false,
                        error: "session-not-found",
                        admissionRejectionCode: "session_input_unauthorized",
                    } as const;
                }
                const targetMachineId = admission.kind === "machine" ? admission.targetMachineId : params.targetMachineId ?? committedTarget?.machineId;
                if (!targetMachineId) return {
                    ok: false, error: "session-not-found", admissionRejectionCode: "session_input_target_unavailable",
                    failureCause: projectActionFailureCauseV1(undefined, 'session.input.machine_target_missing'),
                } as const;
                if (committedTarget && targetMachineId !== committedTarget.machineId) return {
                    ok: false, error: "session-not-found", admissionRejectionCode: "session_input_target_unavailable",
                    failureCause: projectActionFailureCauseV1(undefined, 'session.input.machine_target_mismatch'),
                } as const;
                const sourceMachine = admission.kind === "machine"
                    ? await tx.machine.findFirst({
                        where: { accountId: requestAccountId, id: admission.sourceMachineId },
                        select: { revokedAt: true, replacedByMachineId: true },
                    })
                    : null;
                if (
                    admission.kind === "machine" && (!sourceMachine
                    || sourceMachine.revokedAt !== null
                    || sourceMachine.replacedByMachineId !== null)
                ) {
                    return {
                        ok: false,
                        error: "forbidden",
                        admissionRejectionCode: "session_input_unauthorized",
                    } as const;
                }
                const targetAccess = await tx.accessKey.findUnique({
                    where: {
                        accountId_machineId_sessionId: {
                            accountId: session.accountId,
                            machineId: targetMachineId,
                            sessionId,
                        },
                    },
                    select: {
                        session: { select: { accountId: true } },
                        machine: {
                            select: {
                                accountId: true,
                                installationId: true,
                                revokedAt: true,
                                replacedByMachineId: true,
                                installationXWingPublicKey: true,
                                operationProtocolCapabilities: true,
                                operationProtocolCapabilitiesRevision: true,
                            },
                        },
                    },
                });
                // The committed placement was admitted for this exact tuple just above.
                const admittedTarget = committedTarget?.machineId === targetMachineId ? committedTarget
                    : await readCurrentSessionInputMachineTargetInTx(tx, {
                        accountId: session.accountId, sessionId, machineId: targetMachineId,
                    });
                // The released owned, uninstalled tuple predates installation admission.
                // It retains the old receipt/hint, never a foreign or installed fallback.
                const legacyOwnedTarget = !preparedFirstAdmission && admission.kind === 'account' && targetExecutionRunId === null
                    && targetAccess?.machine.accountId === session.accountId
                    && targetAccess.machine.installationId === null
                    && await readSessionMachineBindingStateInTx(tx, { accountId: session.accountId, sessionId,
                        machineId: targetMachineId }) === 'available';
                if (
                    !targetAccess
                    || targetAccess.session.accountId !== session.accountId
                    || targetAccess.machine.revokedAt !== null
                    || targetAccess.machine.replacedByMachineId !== null
                    || !admittedTarget && !legacyOwnedTarget
                ) {
                    return { ok: false, ...bindingUnavailable } as const;
                }
                if (preparedFirstAdmission && (!committedTarget || admittedTarget !== committedTarget
                    || targetAccess.machine.accountId !== session.accountId)) {
                    return { ok: false, ...bindingUnavailable } as const;
                }
                // This key's presence says only that an updated program registered here, and proves nothing else.
                // Until that program first says what it can do it is still starting, so the message waits for it.
                const startingTarget = !preparedFirstAdmission && targetAccess.machine.operationProtocolCapabilitiesRevision === null
                    && targetAccess.machine.installationXWingPublicKey !== null;
                if (
                    !preparedFirstAdmission && !legacyOwnedTarget && !startingTarget && (typeof targetAccess.machine.operationProtocolCapabilitiesRevision !== "number"
                    || targetAccess.machine.operationProtocolCapabilitiesRevision < 1
                    || !supportsMachineSessionInputAdmissionProtocolVersion(
                        targetAccess.machine.operationProtocolCapabilities,
                        requestedAction.kind === 'recover_execution_run' ? 3 : targetExecutionRunId === null ? 1 : 2,
                    ))
                ) {
                    return {
                        ok: false,
                        error: "invalid-params",
                        admissionRejectionCode: "session_input_target_update_required",
                    } as const;
                }
                if (admittedTarget) {
                    const signedSender = admission.kind === "machine"
                        ? readVerifiedPendingSender({
                            localId, followDeliveryV1: params.followDeliveryV1, admissionMode,
                            verifiedSignedSenderAccountId: admission.verifiedSignedSenderAccountId,
                            sessionOwnerAccountId: admittedTarget.accountId,
                        }) : undefined;
                    const firstSpawnInput = admission.kind === 'machine' && targetExecutionRunId === null
                        && requestedAction.kind === 'send_now'
                        && (admission.verifiedSessionSpawnFirstInput === true
                            || (admission.sourceMachineId === admittedTarget.machineId
                                && admission.sourceInstallationId === admittedTarget.installationId
                                && matchesSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: session.tag, localId })));
                    inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
                        ...inputAdmissionReceipt, admittedTarget, ...signedSender,
                        ...(firstSpawnInput ? { sessionSpawnFirstInput: true } : {}),
                    });
                }
                transactionAdmittedTarget = admittedTarget;
                foreignCommittedTarget = committedTarget !== undefined && admittedTarget === committedTarget
                    && targetAccess.machine.accountId !== session.accountId;
                targetIsStarting = startingTarget;
                validatedTargetMachineId = targetMachineId;
            }
            if ((preparedFirstAdmission || runHandover) && !transactionAdmittedTarget) return { ok: false, ...bindingUnavailable } as const;
            if (messageRole === 'user' && targetExecutionRunId === null
                && !inputAdmissionReceipt.sentByEmbedVisitor && !inputAdmissionReceipt.verifiedPresentUser) {
                const mayWait = canCollect && !isApprovalAnswer;
                const collectionAccountId = admission.kind === 'machine'
                    ? admission.collectionAccountId : mayWait ? requestAccountId : undefined;
                if (collectionAccountId) {
                    inputAdmissionReceipt = { ...inputAdmissionReceipt, collectionAccountId, ...(mayWait ? { mayWait: true as const } : {}) };
                }
            }
            if (params.driveReach) {
                const policy = await readEffectiveMachineDriveReachInTx(
                    tx,
                    params.driveReach.callerMachineId,
                    params.driveReach.verifiedDriveReach,
                );
                if (policy.restricted || policy.rule.kind !== 'any') {
                    // Check reach against the exact validated delivery target (never an
                    // unvalidated request targetMachineId on external_handoff), reusing the
                    // Session row already read in this write transaction.
                    const driveTargetMachineId = validatedTargetMachineId
                        ?? (usesSessionRunner
                            ? null
                            : readStoredSessionMachineBinding({ ...session, id: sessionId })?.machineId ?? null);
                    const denied = await readMachineDriveRefusalInTx(tx, {
                        callerMachineId: params.driveReach.callerMachineId, targetMachineId: driveTargetMachineId, policy,
                    });
                    if (denied) return { ok: false, error: "forbidden", code: denied.code, details: denied.details } as const;
                }
            }
            const work = inputAdmissionReceipt.issuer === 'authenticatedMachine' ? inputAdmissionReceipt.startedWorkReturn : undefined;
            if (retainedReplyRow) {
                const retainedReceipt = readStoredSessionInputAdmissionReceipt(retainedReplyRow.inputAdmissionReceipt);
                const retainedWork = retainedReceipt?.issuer === 'authenticatedMachine' ? retainedReceipt.startedWorkReturn : undefined;
                if ((runHandover || retainedWork?.kind === 'execution_run_handover') && !isDeepStrictEqual(runHandover, retainedWork)) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_idempotency_conflict' } as const;
                }
            }
            if (admission.kind === 'machine' && work?.kind === 'workflow_run') {
                if (!transactionAdmittedTarget || !await canAttestWorkflowReturnInTx(tx, transactionAdmittedTarget, admission, work)) {
                    return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' } as const;
                }
                const retainedReceipt = readMatchingWorkflowReturnReceipt(
                    readStoredSessionInputAdmissionReceipt(retainedReplyRow?.inputAdmissionReceipt), transactionAdmittedTarget, work);
                if (retainedReplyRow && retainedReceipt) {
                    // Replay acknowledges the frozen delivery, even if the starter chain has since changed.
                    return {
                        ok: true, terminal: true, didWrite: false,
                        message: {
                            id: retainedReplyRow.id, seq: retainedTranscript?.seq ?? 0, localId,
                            sidechainId: retainedTranscript?.sidechainId ?? null,
                            requestedAction: normalizePendingRequestedActionV1(retainedPending?.requestedAction, 'stored') ?? requestedAction,
                            inputAdmissionReceipt: retainedReceipt,
                            authorAccountId: retainedReplyRow.authorAccountId ?? null,
                            messageRole: parseSessionMessageRole(retainedReplyRow.messageRole),
                            content: retainedReplyRow.content as PrismaJson.SessionMessageContent,
                            deliveryResolution: null,
                            createdAt: retainedReplyRow.createdAt, updatedAt: retainedReplyRow.updatedAt,
                        },
                        pendingCount: session.pendingCount ?? 0, pendingBlockedCount: session.pendingBlockedCount ?? 0,
                        pendingVersion: session.pendingVersion ?? 0, recipientCursors: noRecipientCursors,
                    } as const;
                }
            }
            const requesterBootstrap = admission.kind === 'account' && admission.requireOwner
                ? admission.requesterBootstrap : undefined;
            if (requesterBootstrap && requesterBootstrap.installationId !== transactionAdmittedTarget?.installationId) {
                return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_target_unavailable',
                    failureCause: projectActionFailureCauseV1(undefined, 'session.input.requester_installation_mismatch') } as const;
            }
            if (requesterBootstrap) {
                const usesOwnRoot = requesterBootstrap.kind === 'own_content_root_v1';
                const hasProtectedOwner = session.encryptionMode === 'e2ee' && await hasProtectedSessionOwnerEnvelopeInTx(tx, {
                    sessionId, ownerAccountId: session.accountId,
                });
                if (usesOwnRoot !== hasProtectedOwner || (usesOwnRoot && (!transactionAdmittedTarget || await readOwnSessionContentRootTargetInTx(tx, transactionAdmittedTarget) !== 'ready'))) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_target_unavailable' } as const;
                }
            }

            if (scopedSessionFollowInput && (session.accountId !== scopedSessionFollowInput.accountId
                || ('id' in scopedSessionFollowInput.start ? sessionId !== scopedSessionFollowInput.start.id
                    : session.tag !== scopedSessionFollowInput.start.tag)
                || !committedTarget || committedTarget.homeId !== scopedSessionFollowInput.homeId
                || committedTarget.machineId !== scopedSessionFollowInput.machineId
                || committedTarget.installationId !== scopedSessionFollowInput.installationId)) {
                return { ok: false, error: 'forbidden', admissionRejectionCode: 'session_input_unauthorized' } as const;
            }

            let followMayActivate = true;
            let suppressedFollow: Pick<Parameters<typeof retainSuppressedSessionFollowInputInTx>[1], 'delivery' | 'progresses' | 'relations'> | undefined;
            const readMuted = createDeliveryMuteReaderInTx(tx, { accountId: session.accountId,
                receiver: { kind: 'session', sessionId } });
            if (inputAdmissionReceipt.followSources || inputAdmissionReceipt.followRelations || inputAdmissionReceipt.followDeliveryV1) {
                const delivery = inputAdmissionReceipt.followDeliveryV1;
                const questionHandler = delivery !== undefined && isSessionFollowQuestionHandlerV1(delivery, sessionId);
                if (!delivery || !inputAdmissionReceipt.admittedTarget
                    || !scopedSessionFollowInput && requestAccountId !== session.accountId
                    || (!questionHandler && !inputAdmissionReceipt.followSources?.length && !inputAdmissionReceipt.followRelations?.length)) {
                    return { ok: false, error: 'invalid-params' } as const;
                }
                if ('sourceTurn' in delivery.original && (!('event' in delivery)
                    || !isDeepStrictEqual(delivery.event, resolveSessionFollowTurnEventV1(delivery.original.sourceTurn)))) {
                    return { ok: false, error: 'forbidden' } as const;
                }
                if ((scopedSessionFollowInput || isRunFollowOriginalV1(delivery.original) || 'sourceTurn' in delivery.original)
                    && localId !== deriveSessionFollowInputLocalIdV1({
                    destinationSessionId: sessionId, original: delivery.original,
                })) return { ok: false, error: 'invalid-params' } as const;
                const suppressed = await readSessionFollowInputSuppressionInTx(tx, {
                    accountId: session.accountId, destinationSessionId: sessionId, receipt: inputAdmissionReceipt, readMuted,
                });
                if (suppressed === null) return { ok: false, error: 'forbidden' } as const;
                const mutedOwnWorker = Boolean(inputAdmissionReceipt.followSources?.length)
                    && inputAdmissionReceipt.followRelations?.some(relation => relation.relation === 'manager')
                    && await readOwnWorkerSourceMute(delivery, readMuted);
                const progresses: SessionFollowRuleProgressAdmission[] = [];
                for (const witness of inputAdmissionReceipt.followSources ?? []) {
                    if (!('sourceSessionId' in delivery.original)) return { ok: false, error: 'invalid-params' } as const;
                    if (witness.destinationSessionId !== sessionId || witness.sourceSessionId !== delivery.original.sourceSessionId
                        || !isDeepStrictEqual(witness.sourceMessage ?? witness.sourceRequests ?? witness.sourceTurn,
                            'sourceMessage' in delivery.original ? delivery.original.sourceMessage
                                : 'sourceRequests' in delivery.original ? delivery.original.sourceRequests : delivery.original.sourceTurn)) {
                        return { ok: false, error: 'forbidden' } as const;
                    }
                    const admitted = await admitSessionFollowRuleOccurrenceInTx(tx, { accountId: session.accountId, witness, readMuted,
                        ...(suppressed || mutedOwnWorker ? { settleSuppressedOriginal: true as const } : {}),
                        authority: admission.kind === 'machine' ? { kind: 'source_machine', machineId: admission.sourceMachineId }
                            : { kind: 'account', authentication: admission.authentication } });
                    if (!admitted) return { ok: false, error: 'forbidden' } as const;
                    progresses.push(admitted.progress);
                }
                const relations = inputAdmissionReceipt.followRelations || questionHandler ? await admitSessionFollowRelationsForInputInTx(tx, {
                    accountId: session.accountId, destinationSessionId: sessionId,
                    ...(admission.kind === 'machine' ? { sourceMachineId: admission.sourceMachineId }
                        : { authentication: admission.authentication }),
                    delivery, relations: inputAdmissionReceipt.followRelations ?? [], readMuted,
                    ...(scopedSessionFollowInput ? { scopedSourceInstallation: scopedSessionFollowInput } : {}),
                    ...(suppressed ? { settleSuppressedOriginal: true as const } : {}),
                    ...(params.executionRunFrontier ? { executionRunFrontier: params.executionRunFrontier } : {}),
                }) : [];
                if (!relations) return { ok: false, error: 'forbidden' } as const;
                const privateVotes = (inputAdmissionReceipt.followSources ?? []).map(witness => witness.selectedDelivery);
                // A report's signed offer is checked before applying its mute. A muted worker's
                // other offers are authorized by its relation, with private witnesses kept for settlement.
                const excludeMutedRuleVotes = mutedOwnWorker && !isSessionFollowReport(delivery);
                const selected = resolveSessionFollowInputSelectedDelivery(delivery, relations, privateVotes, questionHandler, excludeMutedRuleVotes);
                if (!isSessionFollowInputDeliveryAllowed(delivery.delivery, selected)) {
                    return { ok: false, error: 'forbidden' } as const;
                }
                followMayActivate = delivery.delivery === 'wake' && !await readOwnFollowReportMute(delivery, readMuted);
                // An owner's own follow or rule must independently authorize the signed delivery.
                // A question passed up has no relation here.
                const ownDelivery = resolveSessionFollowInputSelectedDelivery(delivery,
                    relations.filter(relation => !relation.setByAnotherPerson), privateVotes, false, excludeMutedRuleVotes);
                if (!isSessionFollowInputDeliveryAllowed(delivery.delivery, ownDelivery)
                    && (relations.some(relation => relation.setByAnotherPerson) || questionHandler && 'sourceSessionId' in delivery.original
                        && await isSessionManagerPathSetByAnotherPersonInTx(tx, delivery.original.sourceSessionId, sessionId))) {
                    inputAdmissionReceipt = { ...inputAdmissionReceipt, followSetByAnotherPerson: true };
                }
                // What a colleague asked of this owner's worker isn't the owner's request either.
                const reportedTurnId = 'sourceTurn' in delivery.original ? delivery.original.sourceTurn.id
                    : 'sourceRequests' in delivery.original ? delivery.original.sourceRequests.requests[0]?.turnId : undefined;
                if ('sourceMessage' in delivery.original ? await isOwnMessageAskedByColleagueInTx(tx, { accountId: session.accountId,
                    sourceSessionId: delivery.original.sourceSessionId, sourceMessage: delivery.original.sourceMessage })
                    : reportedTurnId && 'sourceSessionId' in delivery.original && await isOwnWorkAskedByColleagueInTx(tx, {
                        accountId: session.accountId, sourceSessionId: delivery.original.sourceSessionId, turnId: reportedTurnId })) {
                    inputAdmissionReceipt = { ...inputAdmissionReceipt, followSetByAnotherPerson: true };
                }
                if (suppressed) suppressedFollow = { delivery, progresses, relations };
                const originalKey = deriveSessionFollowOriginalOccurrenceKeyV1(delivery.original);
                if (!originalKey) return { ok: false, error: 'invalid-params' } as const;
                const accepted = await tx.sessionMessage.findFirst({ where: { sessionId, acceptedFollowOriginalKey: originalKey },
                    select: { contentBytes: true, id: true, seq: true, localId: true, sidechainId: true, messageRole: true, content: true,
                        inputAdmissionReceipt: true, authorAccountId: true, deliveryResolution: true, createdAt: true, updatedAt: true,
                        acceptedTurnId: true } }).then(row => decodeStoredSessionMessage(row));
                if (accepted?.localId && accepted.messageRole === 'user' && (accepted.acceptedTurnId !== null
                    || readStoredSessionMessageDeliveryResolutionV1(accepted.deliveryResolution)?.kind === 'provider_accepted')) {
                    if (!await settleSessionFollowInputReasonsInTx(tx, { progresses, relations,
                        observed: sessionFollowInputFrontiers(delivery).observed, delivery })) throw new TransactionReplayRequiredError('follow-input-settlement-conflict');
                    return { ok: true, terminal: true, didWrite: false, acceptedFollowInputLocalId: accepted.localId,
                        message: { ...accepted, localId: accepted.localId, messageRole: parseSessionMessageRole(accepted.messageRole),
                            content: accepted.content as PrismaJson.SessionMessageContent, requestedAction,
                            inputAdmissionReceipt: readStoredSessionInputAdmissionReceipt(accepted.inputAdmissionReceipt) ?? null,
                            deliveryResolution: readStoredSessionMessageDeliveryResolutionV1(accepted.deliveryResolution) },
                        pendingCount: session.pendingCount, pendingBlockedCount: session.pendingBlockedCount,
                        pendingVersion: session.pendingVersion, recipientCursors: noRecipientCursors } as const;
                }
            }

            const resetStartWakeTarget = requestedAction.kind === 'reset_start'
                ? await readCurrentPendingResetStartTargetInTx(tx, sessionId, { messageRole, authorAccountId: actorUserId, inputAdmissionReceipt }, actorUserId, requestedAction.reset)
                : null;
            if (requestedAction.kind === 'reset_start' && !resetStartWakeTarget) return { ok: false, error: 'invalid-params',
                admissionRejectionCode: 'session_input_target_update_required' } as const;
            if (requestedAction.kind === 'reset_start' && !retainedPending
                && !await admitPendingResetWitness(actorUserId, requestedAction.reset, tx)) {
                return { ok: false, error: 'invalid-params' } as const;
            }
            const writeKind: SessionStoredContentKind = content.t === "plain" ? "plain" : "encrypted";
            const policy = readEncryptionFeatureEnv(process.env);
            if (!isStoredContentKindAllowedForSessionByStoragePolicy(policy.storagePolicy, sessionEncryptionMode, writeKind)) {
                return {
                    ok: false,
                    error: "invalid-params",
                    code: resolveEncryptionWriteRejectionCode({
                        storagePolicy: policy.storagePolicy,
                        sessionEncryptionMode,
                        writeKind,
                    }),
                } as const;
            }

            const existing = retainedPending;
            if (existing) {
                const identityConflict = {
                    ok: false,
                    error: "invalid-params",
                    admissionRejectionCode: "session_input_idempotency_conflict",
                } as const;
                if (existing.targetExecutionRunId !== targetExecutionRunId) {
                    return identityConflict;
                }
                if (
                    deliveryMode === "external_handoff"
                    && (
                        existing.status !== "queued"
                        || existing.deliveryState !== "external_handoff"
                    )
                ) {
                    return { ok: false, error: "invalid-params" } as const;
                }
                // For authenticated encrypted main input, the opaque tag binds
                // the authored action. The retained action is the original
                // delivery decision and is never replaced by an admission retry.
                const hasOpaqueMachineEquality = admission.kind === "machine"
                    && targetExecutionRunId === null
                    && requestEqualityEvidenceV1?.kind === "e2eeTag";
                if (!hasOpaqueMachineEquality
                    && !isDeepStrictEqual(normalizePendingRequestedActionV1(existing.requestedAction, 'stored'), requestedAction)
                ) {
                    return identityConflict;
                }
                const existingReceipt = existing.inputAdmissionReceipt == null
                    ? null
                    : readStoredSessionInputAdmissionReceipt(existing.inputAdmissionReceipt);
                const matchedAccountAdmissionIssuer = admission.kind === "account"
                    && (existing.authorAccountId === null || existing.authorAccountId === actorUserId)
                    && (existingReceipt === null
                        ? existing.authorAccountId === actorUserId
                        : existingReceipt?.issuer === "authenticatedAccount"
                            && existingReceipt.actorAccountId === actorUserId
                            && isSameSessionInputAdmissionIssuer(existingReceipt, inputAdmissionReceipt));
                if (
                    admission.kind === "account"
                        ? !matchedAccountAdmissionIssuer
                        : existing.authorAccountId !== null
                            || existingReceipt === null
                            || !existingReceipt
                            || !isSameSessionInputAdmissionIssuer(existingReceipt, inputAdmissionReceipt)
                ) {
                    return {
                        ok: false,
                        error: "invalid-params",
                        admissionRejectionCode: "session_input_idempotency_conflict",
                    } as const;
                }
                if (existing.status === 'discarded' && existing.discardedReason === 'session_input_muted'
                    && existingReceipt && (existingReceipt.followDeliveryV1 && inputAdmissionReceipt.followDeliveryV1
                        && deriveSessionFollowOriginalOccurrenceKeyV1(existingReceipt.followDeliveryV1.original)
                            === deriveSessionFollowOriginalOccurrenceKeyV1(inputAdmissionReceipt.followDeliveryV1.original)
                        || suppressedDiscussionReplay)) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_muted' } as const;
                }
                // Delivered, with no message row on this Home: answer as for a committed message.
                const alreadyDelivered = isPendingDeliveryRetainedResolutionV1(existing) ? {
                    ok: true, terminal: true, didWrite: false,
                    message: {
                        id: existing.id, seq: 0, localId, sidechainId: null, requestedAction,
                        inputAdmissionReceipt: existingReceipt ?? null,
                        authorAccountId: existing.authorAccountId ?? null,
                        messageRole: parseSessionMessageRole(existing.messageRole),
                        content: existing.content as PrismaJson.SessionMessageContent, deliveryResolution: null,
                        createdAt: existing.createdAt, updatedAt: existing.updatedAt,
                    },
                    pendingCount: session.pendingCount ?? 0, pendingBlockedCount: session.pendingBlockedCount ?? 0,
                    pendingVersion: session.pendingVersion ?? 0, recipientCursors: noRecipientCursors,
                } as const : null;
                const retainedFollow = existingReceipt && existingReceipt.issuer === 'authenticatedAccount'
                    ? existingReceipt.followDeliveryV1 : undefined;
                const currentFollow = inputAdmissionReceipt.issuer === 'authenticatedAccount'
                    ? inputAdmissionReceipt.followDeliveryV1 : undefined;
                let frozenAccountFollowReplay = false;
                if (existingReceipt && retainedFollow && currentFollow) {
                    const retainedKey = deriveSessionFollowOriginalOccurrenceKeyV1(retainedFollow.original);
                    const currentKey = deriveSessionFollowOriginalOccurrenceKeyV1(currentFollow.original);
                    const sameEvent = 'event' in retainedFollow && 'event' in currentFollow
                        ? isDeepStrictEqual(retainedFollow.event, currentFollow.event)
                        : 'requestEvents' in retainedFollow && 'requestEvents' in currentFollow
                            && isDeepStrictEqual(retainedFollow.requestEvents, currentFollow.requestEvents);
                    if (!retainedKey || retainedKey !== currentKey || !sameEvent) return identityConflict;
                    if (alreadyDelivered) return alreadyDelivered;
                    frozenAccountFollowReplay = existing.status === 'queued'
                        && (existing.messageRole === null || existing.messageRole === messageRole)
                        && existing.content.t === content.t
                        && isDeepStrictEqual(existingReceipt, inputAdmissionReceipt)
                        && await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } }, select: { id: true } }) !== null;
                    // A complete, freshly admitted fanout can change while its
                    // ordinary original is still an editable draft. Replace
                    // that draft atomically, including reasons-only changes;
                    // never treat changed sealed bytes as generic equality.
                    const changed = !isDeepStrictEqual(existingReceipt, inputAdmissionReceipt)
                        || !isDeepStrictEqual(existing.content, content);
                    if (!frozenAccountFollowReplay && changed) {
                        if (admission.kind !== 'account' || requestedAction.kind !== 'enqueue' || targetExecutionRunId !== null
                            || params.reply !== undefined || existing.replyProgress !== null || existing.status !== 'queued'
                            || existing.providerAction !== null || isOrdinaryPendingMutationFenced(existing)
                            || await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } }, select: { id: true } })) {
                            return identityConflict;
                        }
                        const pending = await tx.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId, localId } },
                            data: { content, messageRole, inputAdmissionReceipt,
                                ...(params.usageTimingV1 !== undefined
                                    ? { usageTimingV1: params.usageTimingV1 ?? getActivePrismaRuntime().DbNull }
                                    : isDeepStrictEqual(existing.content, content) ? {}
                                        : { usageTimingV1: getActivePrismaRuntime().DbNull }),
                                requestEqualityEvidenceV1: requestEqualityEvidenceV1 ?? derivePlainRequestEqualityEvidence({ content, requestedAction })
                                    ?? getActivePrismaRuntime().DbNull },
                        });
                        const state = await applyPendingSessionStateChange({ tx, sessionId });
                        return { ok: true, didWrite: true, pending: (await projectPendingMessageRows(tx, [pending], access.access.level === 'owner', recipientAccountId))[0]!, ...state } as const;
                    }
                }
                const existingPlainEqualityEvidence = existing.requestEqualityEvidenceV1 == null
                    ? derivePlainRequestEqualityEvidence({
                        content: existing.content as PrismaJson.SessionMessageContent,
                        requestedAction: normalizePendingRequestedActionV1(existing.requestedAction, 'stored'),
                    })
                    : undefined;
                const existingEqualityEvidence = existing.requestEqualityEvidenceV1 == null
                    ? existingPlainEqualityEvidence === undefined ? null : { success: true as const, data: existingPlainEqualityEvidence }
                    : StoredPendingRequestEqualityEvidenceV1Schema.safeParse(existing.requestEqualityEvidenceV1);
                if (existingEqualityEvidence !== null && !existingEqualityEvidence.success) {
                    return { ok: false, error: "invalid-params" } as const;
                }
                const expectedPlainEqualityEvidence = derivePlainRequestEqualityEvidence({
                    content,
                    requestedAction,
                });
                const matchedPlainEquality = expectedPlainEqualityEvidence !== undefined
                    && existingEqualityEvidence !== null
                    && isDeepStrictEqual(existingEqualityEvidence.data, expectedPlainEqualityEvidence);
                const matchedOpaqueEquality = requestEqualityEvidenceV1?.kind === "e2eeTag"
                    && existingEqualityEvidence !== null
                    && isDeepStrictEqual(existingEqualityEvidence.data, requestEqualityEvidenceV1);
                const matchedAccountEncryptedRequest = matchedAccountAdmissionIssuer
                    && matchesAccountEncryptedRequestDigest(existingEqualityEvidence?.data, { content, requestedAction });
                // Account Follow content is derived from the source original;
                // re-encryption need not reproduce its ciphertext. Without a
                // supplied tag, exact original/event/receipt identity above
                // permits only a no-op rejoin of frozen custody. Plaintext and
                // tagged retries must still match their retained evidence.
                const matchedFrozenAccountFollowIdentity = frozenAccountFollowReplay
                    && content.t === "encrypted" && requestEqualityEvidenceV1 === undefined;
                const matchedAccountRetryAfterHostEquality = requestEqualityEvidenceV1 === undefined
                    && isAuthenticatedAccountRetryOfHostVerifiedEncryptedBytes({
                        admission,
                        actorUserId,
                        authorAccountId: existing.authorAccountId,
                        inputAdmissionReceipt: existing.inputAdmissionReceipt,
                        requestEqualityEvidenceV1: existing.requestEqualityEvidenceV1,
                        existingContent: existing.content as PrismaJson.SessionMessageContent,
                        candidateContent: content,
                    });
                if (
                    requestEqualityEvidenceV1 !== undefined && !matchedOpaqueEquality
                    || requestEqualityEvidenceV1 === undefined
                        && existingEqualityEvidence !== null
                        && !matchedPlainEquality
                        && !matchedAccountEncryptedRequest
                        && !matchedAccountRetryAfterHostEquality
                        && !matchedFrozenAccountFollowIdentity
                    || !matchedPlainEquality && !matchedOpaqueEquality && !matchedFrozenAccountFollowIdentity
                        && !matchedAccountEncryptedRequest
                        && !isDeepStrictEqual(existing.content, content)
                    || existing.messageRole !== null && existing.messageRole !== messageRole
                ) {
                    return identityConflict;
                }
                if (alreadyDelivered) return alreadyDelivered;
                // The exact receipt and authored answer matched. A refused start settled as
                // resume_failed or a proven sign-in block can return to Pending under that identity.
                if (isApprovalAnswer && existing.replyProgress === null && existing.providerAction === null) {
                    const previous = normalizePendingDeliveryStatusV1(existing);
                    if ((previous.status === 'discarded' && previous.reason === 'resume_failed')
                        || isPendingApprovalAnswerBlockedOnSignIn(previous)) {
                        const position = previous.status === 'discarded' ? await peekNextPendingQueuePosition(tx, sessionId) : undefined;
                        const pending = await tx.sessionPendingMessage.update({
                            where: { sessionId_localId: { sessionId, localId } },
                            data: { ...pendingRequeuedDeliveryData(), ...(position === undefined ? {} : { position }) },
                        });
                        const state = await applyPendingSessionStateChange({
                            tx, sessionId,
                            ...pendingQueueCountChange(targetExecutionRunId, previous, { status: 'queued' }),
                            ...(position === undefined ? {} : { pendingQueueSeq: position }),
                        });
                        return { ok: true, didWrite: true, pending: (await projectPendingMessageRows(tx, [pending], access.access.level === 'owner', recipientAccountId))[0]!, ...state } as const;
                    }
                }
                if (existing.status === "discarded") {
                    const rejection = SessionInputAdmissionRejectionCodeV1Schema.safeParse(existing.discardedReason);
                    if (!rejection.success) return { ok: false, error: "invalid-params" } as const;
                    return {
                        ok: false,
                        error: "invalid-params",
                        admissionRejectionCode: rejection.data,
                    } as const;
                }
                let pending: PendingMessageRowRaw = existing;
                if (
                    !frozenAccountFollowReplay
                    && existing.messageRole === null
                    && messageRole !== null
                    && (matchedOpaqueEquality || isDeepStrictEqual(existing.content, content))
                ) {
                    pending = await tx.sessionPendingMessage.update({
                        where: { sessionId_localId: { sessionId, localId } },
                        data: { messageRole },
                        select: {
                            localId: true,
                            targetExecutionRunId: true,
                            messageRole: true,
                            content: true,
                            requestedAction: true,
                            replyProgress: true,
                            status: true,
                            deliveryState: true,
                            deliveryBlockedReason: true,
                            position: true,
                            createdAt: true,
                            updatedAt: true,
                            discardedAt: true,
                            discardedReason: true,
                            authorAccountId: true,
                            inputAdmissionReceipt: true,
                            requestEqualityEvidenceV1: true,
                        },
                    });
                }
                const managedWakeTargetV1 = acknowledgesManagedActivation
                    ? await readManagedWakeForPendingReplayInTx(tx, { ...session, id: sessionId }, existing)
                    : undefined;
                const origin = managedWakeTargetV1?.origin;
                const waiting = preparedFirstAdmission && !session.active && session.pendingActivationStatus === 'waiting'
                    && session.pendingActivationRequestId === localId ? projectWaitingPreparedFirstInput(existing, actorUserId) : undefined;
                return {
                    ok: true,
                    didWrite: false,
                    pending: (await projectPendingMessageRows(tx, [pending], access.access.level === 'owner', recipientAccountId))[0]!,
                    pendingCount: session.pendingCount ?? 0,
                    pendingBlockedCount: session.pendingBlockedCount ?? 0,
                    pendingVersion: session.pendingVersion ?? 0,
                    recipientCursors: [],
                    ...(waiting ? { preparedFirstWaiting: waiting } : {}),
                    ...(managedWakeTargetV1 ? { managedActivationLocalId: localId } : {}),
                    ...(managedWakeTargetV1 && origin?.kind === 'session-input' && origin.pendingRequestId === localId
                        ? { pendingActivationAuthorization: { requestId: localId, requestedAt: origin.requestedAt,
                            status: 'waiting' as const, managedWakeTargetV1 } } : {}),
                };
            }

            const terminalTranscript = retainedTranscript !== undefined ? retainedTranscript : await readRetainedTranscript();
            if (terminalTranscript) {
                const identityConflict = {
                    ok: false,
                    error: "invalid-params",
                    ...(targetExecutionRunId !== null
                        || terminalTranscript.targetExecutionRunId !== null
                        || terminalTranscript.sidechainId !== null
                        || terminalTranscript.inputAdmissionReceipt != null
                        ? { admissionRejectionCode: "session_input_idempotency_conflict" as const }
                        : {}),
                } as const;
                if (terminalTranscript.targetExecutionRunId !== targetExecutionRunId) {
                    return identityConflict;
                }
                const terminalReceipt = terminalTranscript.inputAdmissionReceipt == null
                    ? null
                    : readStoredSessionInputAdmissionReceipt(terminalTranscript.inputAdmissionReceipt);
                const terminalAuthorAccountId = deriveSessionMessageAuthorAccountIdV1({
                    messageRole: terminalTranscript.messageRole,
                    inputAdmissionReceipt: terminalTranscript.inputAdmissionReceipt,
                }, 'stored');
                if (
                    terminalTranscript.authorAccountId != null
                    && terminalTranscript.authorAccountId !== terminalAuthorAccountId
                ) {
                    return {
                        ok: false,
                        error: "invalid-params",
                        admissionRejectionCode: "session_input_idempotency_conflict",
                    } as const;
                }
                if (
                    terminalReceipt !== null
                    && (!terminalReceipt || !isSameSessionInputAdmissionIssuer(terminalReceipt, inputAdmissionReceipt))
                    || admission.kind === "machine" && terminalReceipt === null
                ) {
                    return {
                        ok: false,
                        error: "invalid-params",
                        admissionRejectionCode: "session_input_idempotency_conflict",
                    } as const;
                }
                const expectedPlainEqualityEvidence = derivePlainRequestEqualityEvidence({
                    content,
                    requestedAction,
                });
                const terminalEqualityEvidence = terminalTranscript.requestEqualityEvidenceV1 == null
                    ? null
                    : StoredPendingRequestEqualityEvidenceV1Schema.safeParse(terminalTranscript.requestEqualityEvidenceV1);
                if (terminalEqualityEvidence !== null && !terminalEqualityEvidence.success) {
                    return identityConflict;
                }
                const matchedTerminalPlainEquality = expectedPlainEqualityEvidence !== undefined
                    && terminalEqualityEvidence !== null
                    && isDeepStrictEqual(terminalEqualityEvidence.data, expectedPlainEqualityEvidence);
                const matchedTerminalOpaqueEquality = requestEqualityEvidenceV1?.kind === "e2eeTag"
                    && terminalEqualityEvidence !== null
                    && isDeepStrictEqual(terminalEqualityEvidence.data, requestEqualityEvidenceV1);
                const matchedTerminalAccountEncryptedRequest = terminalReceipt?.issuer === "authenticatedAccount"
                    && matchesAccountEncryptedRequestDigest(terminalEqualityEvidence?.data, { content, requestedAction });
                const matchedTerminalAccountRetryAfterHostEquality = requestEqualityEvidenceV1 === undefined
                    && isAuthenticatedAccountRetryOfHostVerifiedEncryptedBytes({
                        admission,
                        actorUserId,
                        authorAccountId: terminalTranscript.authorAccountId,
                        inputAdmissionReceipt: terminalTranscript.inputAdmissionReceipt,
                        requestEqualityEvidenceV1: terminalTranscript.requestEqualityEvidenceV1,
                        existingContent: terminalTranscript.content as PrismaJson.SessionMessageContent,
                        candidateContent: content,
                    });
                if (
                    expectedPlainEqualityEvidence !== undefined
                    && terminalEqualityEvidence !== null
                    && !matchedTerminalPlainEquality
                    || requestEqualityEvidenceV1 !== undefined && !matchedTerminalOpaqueEquality
                    || requestEqualityEvidenceV1 === undefined
                        && terminalEqualityEvidence !== null
                        && !matchedTerminalPlainEquality
                        && !matchedTerminalAccountEncryptedRequest
                        && !matchedTerminalAccountRetryAfterHostEquality
                ) {
                    return identityConflict;
                }
                let existingMessageRole: SessionMessageRole | null;
                if (matchedTerminalPlainEquality || matchedTerminalOpaqueEquality) {
                    existingMessageRole = parseSessionMessageRole(terminalTranscript.messageRole);
                } else {
                    const compatibility = compareSessionMessageContentAndRole({
                        // The digest already proves request equality. Reuse the
                        // stored role check independently of the host rewrite.
                        existing: matchedTerminalAccountEncryptedRequest
                            ? { content, messageRole: terminalTranscript.messageRole }
                            : terminalTranscript,
                        candidate: { content, messageRole },
                    });
                    if (compatibility.kind !== "match") {
                        return identityConflict;
                    }
                    existingMessageRole = compatibility.existingMessageRole;
                }
                return {
                    ok: true,
                    terminal: true,
                    didWrite: false,
                    message: {
                        id: terminalTranscript.id,
                        seq: terminalTranscript.seq,
                        localId: terminalTranscript.localId ?? localId,
                        sidechainId: terminalTranscript.sidechainId,
                        inputAdmissionReceipt: terminalReceipt ?? null,
                        authorAccountId: terminalTranscript.authorAccountId,
                        messageRole: existingMessageRole,
                        content: terminalTranscript.content as PrismaJson.SessionMessageContent,
                        requestedAction,
                        deliveryResolution: readStoredSessionMessageDeliveryResolutionV1(terminalTranscript.deliveryResolution),
                        createdAt: terminalTranscript.createdAt,
                        updatedAt: terminalTranscript.updatedAt,
                    },
                    pendingCount: session.pendingCount ?? 0,
                    pendingBlockedCount: session.pendingBlockedCount ?? 0,
                    pendingVersion: session.pendingVersion ?? 0,
                    recipientCursors: noRecipientCursors,
                } as const;
            }

            // Shared Account admission strips the peer from the message. Match the receiver's
            // policy against verified request context without exposing either the origin or scopes.
            if (verifiedPeerSessionId && requestAccountId !== session.accountId
                && messageRole === 'user' && targetExecutionRunId === null && requestedAction.kind === 'enqueue'
                && !inputAdmissionReceipt.verifiedPresentUser && !inputAdmissionReceipt.sentByEmbedVisitor
                && !eventKind && !inputAdmissionReceipt.followDeliveryV1 && !deliveryMode && !admissionMode) {
                const scopes = session.deliveryMutes === undefined ? null : readPersistedFollowDeliveryMutesV1(session.deliveryMutes);
                if (scopes === null) return { ok: false, error: 'invalid-params',
                    admissionRejectionCode: 'session_input_target_unavailable' } as const;
                if (isFollowDeliveryMutedV1(scopes, { senderSessionId: verifiedPeerSessionId,
                    source: { kind: 'session', sessionId: verifiedPeerSessionId } })) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_muted' } as const;
                }
            }

            const turnId = session.latestTurnId;
            const cancelled = continuation && session.latestTurnStatus === 'cancelled';
            // A choice may put the cancelled sign-in Turn first in Pending without starting the Session.
            // Its stable ID is tied to the same Turn. Generic or automatic Continue still observes Stop.
            const stoppedSignInAttemptId = cancelled && turnId
                ? buildRuntimeAuthRecoveryAttemptId(buildTurnSignInReportId(turnId)) : null;
            const stoppedTurn = turnId && stoppedSignInAttemptId && !session.active && !recovery && admissionMode === undefined
                && params.resumeWhenAvailable !== true && access.access.level === 'owner' && requestedAction.kind === 'send_now'
                && localId === createContinuationLocalId(sessionId, stoppedSignInAttemptId, stoppedSignInAttemptId)
                ? await tx.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId, turnId } },
                    select: { lastRuntimeIssueJson: true } }) : null;
            const suppressContinuation = cancelled && !isSessionStopCredentialRefusal(
                parseStoredSessionRuntimeIssue(stoppedTurn?.lastRuntimeIssueJson),
            );
            const cancelledPriorityContinuation = suppressContinuation && admissionMode === undefined
                && (!recovery || restrictedQuotaContinuation && recovery.turnId === session.latestTurnId);

            let continuationReply: SessionMessageReplyAdmissionV1 | undefined;
            if (recovery && !cancelledPriorityContinuation) {
                const emptyReply = recovery.kind === 'emptyReply';
                if (session.archivedAt !== null || session.runtimeActivityState === 'active' || session.latestTurnId !== recovery.turnId
                    || session.latestTurnStatus !== (emptyReply ? 'completed' : 'failed') || emptyReply && !session.active) return staleRecovery;
                const original = restrictedOriginal ?? await readRecoveryOriginal(recovery);
                if (!original) return staleRecovery;
                if (restrictedQuotaContinuation) {
                    const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId, turnId: recovery.turnId },
                        status: 'failed', terminalAt: { not: null } }, select: { lastRuntimeIssueJson: true } });
                    const issue = parseStoredSessionRuntimeIssue(turn?.lastRuntimeIssueJson);
                    if (issue?.source !== 'usage_limit' || issue.usageLimit?.quotaScope !== 'account') return staleRecovery;

                    if (step && workflow) {
                        if (!step.pressed && !await isWorkflowRunHeldByMachine({ accountId: session.accountId,
                            runId: step.runId, machineId: restrictedQuotaContinuation.placement.machineId }, tx)) return staleRecovery;
                        // Observe this turn through the usual Reply path. The original keeps its own outcome and destination.
                        continuationReply = { mode: 'wait', workflow };
                    }
                    const originalReceipt = readStoredSessionInputAdmissionReceipt(original.inputAdmissionReceipt);
                    if (!originalReceipt) return staleRecovery;
                    if (originalReceipt.callerInputConstraints) {
                        inputAdmissionReceipt = { ...inputAdmissionReceipt, callerInputConstraints: originalReceipt.callerInputConstraints };
                    }
                } else {
                    const queued = await tx.sessionPendingMessage.findFirst({ where: { sessionId, targetExecutionRunId: null,
                        status: 'queued', messageRole: 'user' }, select: { localId: true } });
                    if (queued) return staleRecovery;
                    if (emptyReply) {
                        const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId, turnId: recovery.turnId } },
                            select: { transcriptAnchorsJson: true, rollbackState: true } });
                        const anchors = parseStoredSessionTurnTranscriptAnchors(turn?.transcriptAnchorsJson);
                        if (!turn || turn.rollbackState === 'rolled_back' || anchors?.toolsRan !== false
                            || anchors.finalAssistantMessageSeq !== null || anchors.userMessageSeqs?.length !== 1
                            || anchors.userMessageSeqs[0] !== original.seq) return staleRecovery;
                    }
                }
            }

            if (suppressedFollow) {
                const position = await reserveNextPendingQueuePosition(tx, sessionId);
                await retainSuppressedSessionFollowInputInTx(tx, { ...suppressedFollow,
                    destinationSessionId: sessionId, localId, content, requestedAction, receipt: inputAdmissionReceipt, position });
                return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_muted' } as const;
            }

            // A stopped turn leaves nothing for the opaque Continue to resume.
            // A message already waiting can still take over the requested start.
            if (admissionMode !== undefined || suppressContinuation) {
                // A blocked message starts nothing until its sender acts, so it can't replace the continuation.
                const queuedUserInput = (await tx.sessionPendingMessage.findMany({
                    where: {
                        sessionId, targetExecutionRunId: null, status: "queued", messageRole: "user",
                        ...(cancelledPriorityContinuation ? { deliveryState: null, providerAction: null, AND: ordinaryPendingMessageWhere() } : {}),
                    },
                    orderBy: { position: "asc" },
                    select: { localId: true, authorAccountId: true, deliveryState: true },
                })).filter(row => row.deliveryState !== "blocked");
                if (cancelledPriorityContinuation && queuedUserInput.length === 0) {
                    return { ok: false, error: "invalid-params", admissionRejectionCode: "session_input_cancelled" } as const;
                }
                if (suppressContinuation || queuedUserInput.length > 0 || admissionMode === "queued_user_input_only") {
                    // The queued message replaces the continuation, so it also takes over its start. It may
                    // have been sent while a runner was alive, which stored no start of its own.
                    let activationTarget: Awaited<ReturnType<typeof armPendingActivationAuthorizationInTx>>;
                    // Only the owner asks for this start: it runs another message than the caller's own.
                    if (access.access.level === "owner" && !session.active && session.pendingActivationStatus !== "waiting"
                        && shouldArmPendingActivationAuthorization({ requestedAction, resumeWhenAvailable: params.resumeWhenAvailable })) {
                        for (const queued of queuedUserInput) {
                            if (queued.deliveryState !== null) continue;
                            // The start belongs to the message's sender, under the access that person has now.
                            const senderAccountId = queued.authorAccountId ?? session.accountId;
                            const senderAccess = (await resolveStructuralSessionAccessForAccountsInTx(tx, {
                                sessionId, accountIds: [senderAccountId] })).get(senderAccountId);
                            if (!senderAccess) continue;
                            activationTarget = await armPendingActivationAuthorizationInTx({ tx, sessionId,
                                requestId: queued.localId, currentAccess: senderAccess, resumeWhenAvailable: true,
                                askedWithLimitedAccess: admission.kind === 'account' && asksWithLimitedAccess(admission.authentication) });
                            if (activationTarget) break;
                        }
                    }
                    if (activationTarget) {
                        return { ok: true, suppressed: true, didWrite: false, activationTarget,
                            ...await applyPendingSessionStateChange({ tx, sessionId, activationTarget }) } as const;
                    }
                    return {
                        ok: true,
                        suppressed: true,
                        didWrite: false,
                        pendingCount: session.pendingCount ?? 0,
                        pendingBlockedCount: session.pendingBlockedCount ?? 0,
                        pendingVersion: session.pendingVersion ?? 0,
                        recipientCursors: noRecipientCursors,
                    } as const;
                }
            }

            const reply = params.reply === undefined ? undefined : SessionMessageReplyAdmissionV1Schema.safeParse(params.reply);
            if (reply !== undefined) {
                if (!reply.success) return { ok: false, error: 'invalid-params' } as const;
                const { mode, sourceSession, humanOrigin, discussion, workflow, actionRequestAttributionV1 } = reply.data;
                if (admission.kind === 'machine' && humanOrigin !== undefined) return { ok: false, error: 'invalid-params' } as const;
                if (admission.kind === 'account') {
                    const agentReturn = mode === 'return' && verifiedPeerSessionId !== undefined
                        && sourceSession?.sourceSessionId === verifiedPeerSessionId && !sourceSession.discussionAddressing && !humanOrigin;
                    if (discussion || workflow || actionRequestAttributionV1
                        || humanOrigin && admission.authentication.authority !== 'present_user'
                        || !agentReturn && (sourceSession || mode !== 'wait' && !humanOrigin)) {
                        return { ok: false, error: 'invalid-params' } as const;
                    }
                }
            }
            if (reply?.success && reply.data.discussion?.participantSessionId !== undefined
                && reply.data.discussion.participantSessionId !== sessionId) return { ok: false, error: 'invalid-params' } as const;
            const foreignDiscussionHold = admission.kind === 'machine' && reply?.success
                && await isForeignDiscussionCauseHeldInTx(tx, { accountId: actorUserId, reply: reply.data });
            if ((admission.kind === 'machine' || reply?.success && reply.data.humanOrigin) && content.t === 'plain') {
                const protectedRequest = protectedCollectionRequest === undefined
                    ? readSessionInputRequest(readPlainMessageMeta(content)) : protectedCollectionRequest;
                if (reply?.success && reply.data.humanOrigin && (!protectedRequest
                    || requiresAuthenticatedMachineAdmissionForSessionInput(protectedRequest))) return { ok: false, error: 'invalid-params' } as const;
                const protectedReply = protectedRequest?.replyIntent
                    ? { mode: protectedRequest.replyIntent.mode, ...(protectedRequest.sourceSession ? { sourceSession: protectedRequest.sourceSession } : {}),
                        ...(protectedRequest.replyIntent.humanOrigin ? { humanOrigin: protectedRequest.replyIntent.humanOrigin } : {}),
                        ...(protectedRequest.discussionAddressing ? { discussion: protectedRequest.discussionAddressing } : {}),
                        ...(protectedRequest.v === 2 ? { workflow: protectedRequest.workflow } : {}),
                        ...(protectedRequest.actionRequestAttributionV1 ? { actionRequestAttributionV1: protectedRequest.actionRequestAttributionV1 } : {}) } : undefined;
                // A proven foreign original may enter blocked custody before
                // private source hydration. It carries no executable authority.
                const custodyOnly = foreignDiscussionHold && readPlainMessageMeta(content) === null;
                if (!custodyOnly && !isDeepStrictEqual(protectedReply, reply?.success ? reply.data : undefined)) return { ok: false, error: 'invalid-params' } as const;
            }
            const replyAdmission = continuationReply ?? (reply?.success ? reply.data : undefined);
            const replyProgress = replyAdmission ? await createSessionInputReplyProgressInTx(tx, { accountId: actorUserId, reply: replyAdmission, requestSessionId: sessionId,
                ...(admission.kind === 'account' ? { authentication: admission.authentication } : {}) }) : null;
            if (replyAdmission && !replyProgress) return { ok: false, error: 'invalid-params' } as const;
            if (!continuationReply && replyProgress?.workflow && localId !== deriveWorkflowSessionInputLocalIdV2(replyProgress.workflow)) return { ok: false, error: 'invalid-params' } as const;
            if (replyProgress?.discussion && !replyProgress.workflow && (localId !== deriveDiscussionFollowInputLocalIdV1(replyProgress.discussion)
                || !await admitDiscussionFollowAddressingInTx(tx, { accountId: actorUserId, discussion: replyProgress.discussion }))) {
                return { ok: false, error: 'invalid-params' } as const;
            }
            if (replyProgress?.discussion && inputAdmissionReceipt.issuer === 'authenticatedMachine') {
                inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ ...inputAdmissionReceipt,
                    discussionAddressing: replyProgress.discussion });
            }
            const replyTargetMachineId = admission.kind === 'machine' ? admission.targetMachineId
                : replyProgress?.humanOrigin ? inputAdmissionReceipt.admittedTarget?.machineId : undefined;
            if (replyProgress?.humanOrigin && !replyTargetMachineId) return { ok: false, error: 'invalid-params',
                admissionRejectionCode: 'session_input_target_unavailable',
                failureCause: projectActionFailureCauseV1(undefined, 'session.input.reply_machine_target') } as const;
            if (replyProgress && replyTargetMachineId) {
                const machine = await tx.machine.findUnique({ where: { id: replyTargetMachineId },
                    select: { operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true } });
                if (!machine?.operationProtocolCapabilitiesRevision || !supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, 'sessionMessageReply')) {
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_target_update_required' } as const;
                }
            }
            if (replyProgress?.discussion && !replyProgress.workflow) {
                const muted = await readSessionFollowInputSuppressionInTx(tx, {
                    accountId: session.accountId, destinationSessionId: sessionId, receipt: inputAdmissionReceipt, readMuted,
                });
                if (muted === null) return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_target_unavailable',
                    failureCause: projectActionFailureCauseV1(undefined, 'session.input.follow_mute_authority') } as const;
                if (muted) {
                    const position = await reserveNextPendingQueuePosition(tx, sessionId);
                    await retainSuppressedFollowInputInTx(tx, { destinationSessionId: sessionId, localId,
                        content, requestedAction, receipt: inputAdmissionReceipt, position });
                    // Keep per-original rejected custody without moving the
                    // accepted frontier past any earlier unresolved question.
                    return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_muted' } as const;
                }
            }
            if (acknowledgesManagedActivation && transactionAdmittedTarget && messageRole === 'user'
                && (requestedAction.kind === 'enqueue' || requestedAction.kind === 'steer_if_active')) {
                const lifecycle = await readManagedSessionInputLifecycleInTx(tx, transactionAdmittedTarget);
                if (lifecycle?.kind === 'refused') return {
                    ok: false, error: 'session-not-found', admissionRejectionCode: 'session_input_target_unavailable',
                    failureCause: lifecycle.failureCause,
                } as const;
            }
            const retainedRequester = usesHomeRunner && admission.kind === 'account' && !admission.requireOwner
                ? storeHomeCloudPendingRequester({
                    accountId: actorUserId,
                    requestId: params.homeCloudAction?.requestId ?? randomUUID(),
                    workflowInvocation: params.homeCloudAction?.workflowInvocation,
                    brokerJob: params.homeCloudAction?.brokerJob,
                    brokerSendAdmission: params.homeCloudAction?.brokerSendAdmission,
                    authentication: admission.authentication,
                    sessionActionOrigin: admission.sessionActionOrigin,
                })
                : requesterBootstrap;
            const bindPicturesInTx = params.homeCloudAction?.bindPicturesInTx;
            if (bindPicturesInTx && !await bindPicturesInTx(tx)) {
                return { ok: false, error: 'invalid-params', admissionRejectionCode: 'session_input_invalid' } as const;
            }
            const position = await peekNextPendingQueuePosition(tx, sessionId);
            const created = await tx.sessionPendingMessage.create({
                data: {
                    sessionId,
                    localId,
                    targetExecutionRunId,
                    messageRole,
                    content,
                    usageTimingV1: params.usageTimingV1 ?? getActivePrismaRuntime().DbNull,
                    requestedAction,
                    ...(replyProgress ? { replyProgress, replyDisposition: replyProgress.disposition,
                        replySourceSessionId: replyProgress.humanOrigin?.sessionId ?? replyProgress.sourceSession?.sourceSessionId,
                        replySourceTurnId: replyProgress.sourceSession?.sourceTurnId,
                        replyTargetMachineId: replyTargetMachineId ?? null } : {}),
                    status: "queued",
                    deliveryState: foreignDiscussionHold ? 'blocked' : deliveryMode === "external_handoff" ? "external_handoff" : undefined,
                    ...(foreignDiscussionHold ? { deliveryBlockedReason: 'session_input_target_unavailable' } : {}),
                    position,
                    authorAccountId: deriveSessionMessageAuthorAccountIdV1({ messageRole, inputAdmissionReceipt }),
                    inputAdmissionReceipt,
                    // Compare with Account encryption transitions on the Home clock after the Account lock.
                    ...(preparedFirstAdmission ? { createdAt: new Date() } : {}),
                    ...(retainedRequester ? { requesterBootstrap: retainedRequester } : {}),
                    ...(requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1 } : {}),
                },
                select: {
                    localId: true,
                    targetExecutionRunId: true,
                    messageRole: true,
                    content: true,
                    requestedAction: true,
                    replyProgress: true,
                    status: true,
                    deliveryState: true,
                    providerAction: true,
                    deliveryBlockedReason: true,
                    position: true,
                    createdAt: true,
                    updatedAt: true,
                    discardedAt: true,
                    discardedReason: true,
                    authorAccountId: true,
                    inputAdmissionReceipt: true,
                    requestEqualityEvidenceV1: true,
                },
            });

            // A new ordinary Send releases these holds after the idempotency check. Pending
            // keeps the original queue positions so unread messages can drain before this one.
            let releasedAfterStop = 0;
            if (canReleaseOrdinaryInputHold && messageRole === 'user' && !foreignDiscussionHold
                && inputAdmissionReceipt.verifiedPresentUser && !inputAdmissionReceipt.sentByEmbedVisitor
                && !inputAdmissionReceipt.nextTurnNote && !inputAdmissionReceipt.followDeliveryV1) {
                if (session.usageLimitWait?.armed && session.usageLimitWait.dueAtMs === null) {
                    await endSessionUsageLimitWaitInTx(tx, { id: sessionId, accountId: session.accountId }, { undatedOnly: true });
                }
                if (session.pendingBlockedCount > 0) {
                    const released = await tx.sessionPendingMessage.updateMany({
                        where: {
                            sessionId, status: 'queued', targetExecutionRunId: null, deliveryState: 'blocked',
                            deliveryBlockedReason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
                            AND: [
                                { deliveryFailure: jsonPathEquals(['code'], INPUT_STOPPED_BEFORE_READ) },
                                // The exact refused prompt keeps its separate usage-limit hold.
                                { deliveryFailure: jsonPathEquals(['source'], 'unknown') },
                            ],
                        },
                        data: pendingRequeuedDeliveryData(),
                    });
                    releasedAfterStop = released.count;
                }
            }

            if (replyProgress?.discussion && !replyProgress.workflow) await acknowledgeDiscussionFollowInputInTx(tx, {
                addressing: replyProgress.discussion, localInputId: localId,
            });
            // Accepting this exact original clears its pending notice without
            // appending a Discussion message. The existing reader hint also
            // carries the foreign-source hold when custody remains blocked.
            if (replyProgress?.discussion && (!replyProgress.workflow || foreignDiscussionHold)) {
                await markDiscussionReadersChangedInTx({ tx, discussionId: replyProgress.discussion.discussionId });
            }
            if (admission.kind === 'account' && inputAdmissionReceipt.issuer === 'authenticatedAccount'
                && inputAdmissionReceipt.sessionRelationship === 'owner' && inputAdmissionReceipt.verifiedPresentUser
                && messageRole === 'user' && targetExecutionRunId === null && requestedAction.kind !== 'reset_start'
                && !eventKind && !foreignDiscussionHold && foreignCommittedTarget && transactionAdmittedTarget
                && await resolveEffectiveMachineAccessClassInTx(tx, { actorAccountId: session.accountId,
                    machineId: transactionAdmittedTarget.machineId }) === 'restricted') {
                await restoreRestrictedSessionSignInInTx(tx, transactionAdmittedTarget, admission.authentication.tokenEpoch);
            }
            // The App starts a stopped Session itself only while its computer looks connected. One that is still starting
            // doesn't yet, so the message of a person who didn't ask to wait asks for the start here.
            const asksStartingTarget = targetIsStarting && params.resumeWhenAvailable === undefined && params.nextTurnNote === undefined
                && admission.kind === 'account' && admission.authentication.authority === 'present_user';
            const activationTarget = !foreignDiscussionHold && followMayActivate ? await armPendingActivationAuthorizationInTx({
                tx,
                sessionId,
                requestId: localId,
                targetExecutionRunId,
                currentAccess: access.access,
                ...(inputAdmissionReceipt.admittedTarget === undefined
                    || isDeepStrictEqual(inputAdmissionReceipt.admittedTarget, transactionAdmittedTarget)
                    ? { admittedInTransaction: { pending: created, session } } : {}),
                ...(!restrictedQuotaContinuation && recovery?.kind === 'resume' || asksStartingTarget ? { resumeWhenAvailable: true }
                    : params.resumeWhenAvailable !== undefined ? { resumeWhenAvailable: params.resumeWhenAvailable } : {}),
            }) : undefined;
            const { pendingCount, pendingBlockedCount, pendingVersion, recipientCursors, meaningfulActivityAt } = await applyPendingSessionStateChange({
                tx,
                sessionId,
                pendingCountDelta: targetExecutionRunId === null ? 1 : 0,
                pendingBlockedCountDelta: (foreignDiscussionHold ? 1 : 0) - releasedAfterStop,
                pendingQueueSeq: position,
                meaningfulActivityAt: created.createdAt,
                activationTarget,
            });

            return {
                ok: true,
                didWrite: true,
                pending: (await projectPendingMessageRows(tx, [created], access.access.level === 'owner', recipientAccountId))[0]!,
                pendingCount,
                pendingBlockedCount,
                pendingVersion,
                recipientCursors,
                meaningfulActivityAt,
                ...(activationTarget ? { activationTarget } : {}),
                ...(preparedFirstAdmission && activationTarget?.authorization.status === 'waiting' && activationTarget.machinePublication
                    ? { preparedFirstWaiting: { machineId: activationTarget.machinePublication.target.machineId } } : {}),
                ...(resetStartWakeTarget ? { resetStartWakeTarget } : {}),
                ...(acknowledgesManagedActivation && activationTarget
                    ? { pendingActivationAuthorization: activationTarget.authorization } : {}),
                ...(acknowledgesManagedActivation && activationTarget?.managedControllerPublication
                    ? { managedActivationLocalId: activationTarget.requestId } : {}),
            };
    } };
}

/**
 * Existing authenticated Machine socket admission. Source/target Machine ids
 * are revalidated transactionally; only the admitted exact target is retained in the receipt.
 */
function matchesWorkflowReturnAddress(work: SessionInputWorkflowRunReturnV1, sessionId: string, localId: string): boolean {
    return work.sessionId === sessionId && work.localId === localId && deriveStartedWorkflowReturnLocalIdV1(work) === localId;
}

async function canAttestWorkflowReturnInTx(
    tx: Tx,
    target: SessionInputMachineTargetV1,
    source: Readonly<{ sourceMachineId: string; sourceInstallationId?: string | null }>,
    work: SessionInputWorkflowRunReturnV1,
): Promise<boolean> {
    return target.machineId === source.sourceMachineId && target.installationId === source.sourceInstallationId
        && await isTerminalWorkflowReturnForOriginInTx(tx, { ...work, accountId: target.accountId });
}

async function readRetainedStartedWorkReceiptInTx(tx: Tx, sessionId: string, localId: string) {
    const identity = { where: { sessionId_localId: { sessionId, localId } }, select: { inputAdmissionReceipt: true } } as const;
    const row = await tx.sessionPendingMessage.findUnique(identity) ?? await tx.sessionMessage.findUnique(identity);
    const receipt = readStoredSessionInputAdmissionReceipt(row?.inputAdmissionReceipt);
    return receipt?.issuer === 'authenticatedMachine' ? receipt : undefined;
}

function readMatchingWorkflowReturnReceipt(
    receipt: ReturnType<typeof readStoredSessionInputAdmissionReceipt> | undefined,
    target: SessionInputMachineTargetV1,
    work: SessionInputWorkflowRunReturnV1,
) {
    return receipt?.issuer === 'authenticatedMachine' && isDeepStrictEqual(receipt.admittedTarget, target)
        && isDeepStrictEqual(receipt.startedWorkReturn, work) ? receipt : undefined;
}

/** Reads the retained decision without choosing a new Run or reading message content. */
export async function readAcceptedWorkflowReturnByAuthenticatedMachine(
    request: SessionPendingWorkflowReturnCheckByMachineRequestV1,
    source: Readonly<{ sourceMachineId: string; sourceInstallationId: string }>,
): Promise<SessionInputEnqueueResultV1> {
    const { sessionId, localId, startedWorkReturn } = request;
    if (!matchesWorkflowReturnAddress(startedWorkReturn, sessionId, localId)) {
        return { status: 'rejected', code: 'session_input_invalid' };
    }
    return await inReadSnapshot<SessionInputEnqueueResultV1>(async tx => {
        const session = await tx.session.findUnique({ where: { id: sessionId },
            select: { accountId: true, archivedAt: true, runtimeMachineTarget: true } });
        const target = !session || session.archivedAt !== null ? undefined
            : session.runtimeMachineTarget != null
                ? await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, { ...session, id: sessionId })
                : await readCurrentSessionInputMachineTargetInTx(tx, {
                    accountId: session.accountId, sessionId, machineId: request.targetMachineId,
                });
        if (!target || target.machineId !== request.targetMachineId
            || !await canAttestWorkflowReturnInTx(tx, target, source, startedWorkReturn)) {
            return { status: 'rejected', code: 'session_input_unauthorized' };
        }
        const receipt = await readRetainedStartedWorkReceiptInTx(tx, sessionId, localId);
        return readMatchingWorkflowReturnReceipt(receipt, target, startedWorkReturn)
            ? { status: 'alreadyAccepted', localId }
            : { status: 'rejected', code: 'session_input_workflow_return_not_accepted' };
    });
}

export async function readAcceptedRunHandoverByAuthenticatedMachine(
    request: SessionPendingRunHandoverCheckByMachineRequestV1,
    source: Readonly<{ sourceMachineId: string; sourceInstallationId: string }>,
): Promise<SessionInputEnqueueResultV1> {
    const { sessionId, localId, startedWorkReturn } = request;
    if (startedWorkReturn.sessionId !== sessionId || startedWorkReturn.localId !== localId
        || deriveStartedExecutionRunHandoverLocalIdV1(startedWorkReturn) !== localId) {
        return { status: 'rejected', code: 'session_input_invalid' };
    }
    return await inReadSnapshot<SessionInputEnqueueResultV1>(async tx => {
        const session = await tx.session.findUnique({ where: { id: sessionId }, select: { accountId: true } });
        if (!session || !await canAttestExecutionRunHandoverInTx(tx, session.accountId, source, startedWorkReturn)) {
            return { status: 'rejected', code: 'session_input_unauthorized' };
        }
        const receipt = await readRetainedStartedWorkReceiptInTx(tx, sessionId, localId);
        return isDeepStrictEqual(receipt?.startedWorkReturn, startedWorkReturn)
            ? { status: 'alreadyAccepted', localId }
            : { status: 'rejected', code: 'session_input_run_handover_not_accepted' };
    });
}

async function canAttestExecutionRunHandoverInTx(
    tx: Tx,
    ownerAccountId: string,
    source: Readonly<{ sourceMachineId: string; sourceInstallationId?: string | null }>,
    work: SessionInputExecutionRunHandoverV1,
): Promise<boolean> {
    const session = await tx.session.findUnique({ where: { id: work.sourceSessionId },
        select: { accountId: true, archivedAt: true, runtimeMachineTarget: true } });
    if (session?.accountId !== ownerAccountId || !source.sourceInstallationId) return false;
    const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, { ...session, id: work.sourceSessionId });
    return target?.machineId === source.sourceMachineId && target.installationId === source.sourceInstallationId;
}

export async function enqueuePendingMessageByAuthenticatedMachine(params: Readonly<{
    /** Verified by the Machine ingress, independent of present-person attribution. */
    collectionAccountId?: string;
    mayWait?: SessionPendingEnqueueByMachineRequestV1['mayWait'];
    /** Home verified the signed Machine proof for the original Session spawn input. */
    verifiedSessionSpawnFirstInput?: true;
    /** Requester from the original Action's verified signed person proof. */
    verifiedSignedSenderAccountId?: string;
    restrictedQuotaContinuation?: RestrictedQuotaContinuation;
    scopedSessionFollowInput?: ScopedSessionFollowInput;
    /** An Embed's visitor signed the Action that sends this. */
    sentByEmbedVisitor?: EmbedVisitorSender;
    usageTimingV1?: UsageTimingBoundsV1 | null;
    nextTurnNote?: SessionInputAdmissionReceiptV1['nextTurnNote'];
    followSourceApp?: Pick<Fastify, 'forwardRpcForUser'>;
    sourceAuthentication?: SessionAccessAuthentication;
    reply?: SessionMessageReplyAdmissionV1;
    recovery?: SessionPendingEnqueueByMachineRequestV1['recovery'];
    resumeWhenAvailable?: boolean;
    accountId: string;
    sourceMachineId: string;
    /** The installation that proved itself on the sending connection. */
    sourceInstallationId?: string | null;
    /** A guest signed the start of this Run and the target is another computer: only their own Sessions, only as that Run. */
    onlyForGuestRun?: boolean;
    targetMachineId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    content: PrismaJson.SessionPendingMessageContent;
    requestedAction: PendingRequestedActionV1;
    requestEqualityEvidenceV1?: SessionInputRequestEqualityEvidenceV1;
    /** Server-verified immutable invocation constraints; never read from encrypted content. */
    callerInputConstraints?: CallerInputConstraintsV1;
    followSources?: SessionPendingEnqueueByMachineRequestV1['followSources'];
    followRelations?: SessionPendingEnqueueByMachineRequestV1['followRelations'];
    followDeliveryV1?: SessionPendingEnqueueByMachineRequestV1['followDeliveryV1'];
    startedWorkReturn?: SessionPendingEnqueueByMachineRequestV1['startedWorkReturn'];
    driveReach?: PendingMessageDriveReach | null;
}>): Promise<SessionInputAdmissionResultV1> {
    const startedWork = params.startedWorkReturn;
    if (startedWork?.kind === 'execution_run_handover'
        && (startedWork.sourceSessionId === params.sessionId
            || deriveStartedExecutionRunHandoverLocalIdV1(startedWork) !== params.localId
            || params.targetExecutionRunId || params.requestedAction.kind !== 'enqueue'
            || params.onlyForGuestRun || params.callerInputConstraints || params.followSources || params.followRelations
            || params.followDeliveryV1 || params.reply || params.recovery || params.nextTurnNote || params.sentByEmbedVisitor)) {
        return { status: 'rejected', code: 'session_input_invalid' };
    }
    if (startedWork && (startedWork.kind === 'workflow_run'
        ? !matchesWorkflowReturnAddress(startedWork, params.sessionId, params.localId)
        : startedWork.localId !== params.localId || startedWork.sessionId !== params.sessionId
            || startedWork.kind === 'execution_run' && !params.targetExecutionRunId
            || startedWork.kind === 'session' && (startedWork.sourceSessionId === params.sessionId
                || deriveStartedSessionTurnReturnLocalIdV1(startedWork) !== params.localId))) {
        return { status: 'rejected', code: 'session_input_invalid' };
    }
    let executionRunFrontier: ExecutionRunFollowFrontierWitness | undefined;
    const original = params.followDeliveryV1?.original;
    if (original && isRunFollowOriginalV1(original) && original.source.kind === 'execution_run') {
        if (!params.followSourceApp) return rejectUnavailableSessionInputV1('session.input.run_follow_source_transport');
        const read = await readCurrentExecutionRunFollowSource({ app: params.followSourceApp, accountId: params.accountId,
            ...original.source,
            authentication: params.sourceAuthentication ?? backgroundDeliveryAuthentication() });
        if (!read.ok || 'terminalEventId' in original && read.value.terminalEventId !== original.terminalEventId)
            return rejectUnavailableSessionInputV1('session.input.run_follow_source_frontier');
        executionRunFrontier = read.value;
    }
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({
        ...buildSessionInputAdmissionReceipt({ issuer: "authenticatedMachine", callerInputConstraints: params.callerInputConstraints,
            sentByEmbedVisitor: params.sentByEmbedVisitor,
            ...(params.nextTurnNote ? { nextTurnNote: params.nextTurnNote } : {}) }),
        ...(params.followSources ? { followSources: params.followSources } : {}),
        ...(params.followRelations ? { followRelations: params.followRelations } : {}),
        ...(params.followDeliveryV1 ? { followDeliveryV1: params.followDeliveryV1 } : {}),
        ...(startedWork ? { startedWorkReturn: startedWork } : {}),
    });
    if (inputAdmissionReceipt.issuer !== "authenticatedMachine") {
        throw new Error("Machine admission receipt parsed to the wrong issuer arm");
    }
    const result = await enqueuePendingMessageWithAdmission({
        ...(params.nextTurnNote ? { nextTurnNote: params.nextTurnNote } : {}),
        ...(executionRunFrontier ? { executionRunFrontier } : {}),
        ...(params.mayWait ? { mayWait: params.mayWait } : {}),
        ...(params.reply ? { reply: params.reply } : {}),
        ...(params.recovery ? { recovery: params.recovery } : {}),
        ...(params.resumeWhenAvailable !== undefined ? { resumeWhenAvailable: params.resumeWhenAvailable } : {}),
        actorUserId: params.accountId,
        sessionId: params.sessionId,
        targetExecutionRunId: params.targetExecutionRunId,
        localId: params.localId,
        messageRole: "user",
        content: params.content,
        usageTimingV1: params.usageTimingV1,
        requestedAction: params.requestedAction,
        driveReach: params.driveReach ?? null,
        ...(params.requestEqualityEvidenceV1
            ? { requestEqualityEvidenceV1: params.requestEqualityEvidenceV1 }
            : {}),
    }, {
        kind: "machine",
        sourceMachineId: params.sourceMachineId,
        sourceInstallationId: params.sourceInstallationId,
        onlyForGuestRun: params.onlyForGuestRun,
        targetMachineId: params.targetMachineId,
        verifiedSignedSenderAccountId: params.verifiedSignedSenderAccountId,
        collectionAccountId: params.collectionAccountId ?? params.accountId,
        verifiedSessionSpawnFirstInput: params.verifiedSessionSpawnFirstInput,
        restrictedQuotaContinuation: params.restrictedQuotaContinuation,
        scopedSessionFollowInput: params.scopedSessionFollowInput,
        inputAdmissionReceipt,
    });

    return await publishPendingInputAdmissionResult(params, result);
}

/** Host onboarding uses the ordinary Pending target owner and requires Session ownership. */
export async function enqueuePendingTemplateOnboarding(params: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    driveReach: PendingMessageDriveReach | null;
    request: SessionPendingTemplateOnboardingInputV1;
}>): Promise<SessionInputEnqueueResultV1 & Readonly<{ waiting?: SessionPendingPreparedFirstWaitingV1 }>> {
    const { request } = params;
    const result = await enqueuePendingMessageWithAdmission({ actorUserId: params.accountId,
        sessionId: request.sessionId, targetMachineId: request.targetMachineId, localId: request.localId,
        messageRole: 'user', content: request.content, requestedAction: request.requestedAction,
        usageTimingV1: request.usageTimingV1,
        driveReach: params.driveReach,
        ...(request.requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1: request.requestEqualityEvidenceV1 } : {}),
    }, { kind: 'account', requireOwner: true, authentication: params.authentication,
        ...(request.requesterBootstrap ? { requesterBootstrap: request.requesterBootstrap } : {}),
        ...(request.preparedFirstMessage ? { preparedFirstMessage: true } : {}) });
    const admission = await publishPendingInputAdmissionResult({ accountId: params.accountId, sessionId: request.sessionId,
        localId: request.localId }, result);
    return { ...admission, ...(result.ok && !result.terminal && !result.suppressed && result.preparedFirstWaiting
        ? { waiting: result.preparedFirstWaiting } : {}) };
}

/** Machine and finite requester ingress publish and project the same committed Pending result. */
async function publishPendingInputAdmissionResult(params: Readonly<{
    accountId: string; sessionId: string; localId: string; targetExecutionRunId?: string | null;
}>, result: EnqueuePendingMessageResult): Promise<SessionInputEnqueueResultV1> {
    if (result.ok) {
        if (result.didWrite) {
            await emitPendingChanged({
                sessionId: params.sessionId,
                changedByAccountId: params.accountId,
                pendingCount: result.pendingCount,
                pendingBlockedCount: result.pendingBlockedCount,
                pendingVersion: result.pendingVersion,
                meaningfulActivityAt: result.meaningfulActivityAt,
                recipientCursors: result.recipientCursors,
                ...(params.targetExecutionRunId
                    ? { recipient: { kind: "execution_run" as const, runId: params.targetExecutionRunId } }
                    : {}),
                ...(result.activationTarget ? { activationTarget: result.activationTarget } : {}),
                ...(result.resetStartWakeTarget ? { resetStartWakeTarget: result.resetStartWakeTarget } : {}),
            });
        }
    }
    return projectPendingInputAdmissionResult(params.localId, result);
}

/** Project the committed outcome without publishing the same Pending mutation again. */
export function projectPendingInputAdmissionResult(localId: string, result: EnqueuePendingMessageResult): SessionInputEnqueueResultV1 {
    if (result.ok) {
        return {
            status: result.didWrite ? "accepted" : "alreadyAccepted",
            localId: result.terminal && result.acceptedFollowInputLocalId ? result.acceptedFollowInputLocalId : localId,
        };
    }
    if (result.error === "forbidden" && result.code === "machine_reach_denied") {
        return rejectMachineReachDeniedSessionInputV1(result.details);
    }
    if (result.error === "transaction-unavailable" || result.admissionRejectionCode === "session_input_storage_unavailable") {
        return { status: "rejected", code: "session_input_storage_unavailable" };
    }
    if (result.error === "internal") {
        return {
            status: "outcomeUnknown",
            localId,
            code: "session_input_admission_outcome_unknown",
        };
    }
    if (result.admissionRejectionCode === 'session_input_target_unavailable' ||
        (!result.admissionRejectionCode && !result.code && result.error === 'session-not-found')) {
        return rejectUnavailableSessionInputV1('session.input.pending_session_lookup', result);
    }
    return {
        status: "rejected",
        code: result.admissionRejectionCode
            ?? (result.code
                ? "session_input_encryption_mode_mismatch"
                : result.error === "forbidden"
                    ? "session_input_unauthorized"
                    : "session_input_invalid"),
    };
}

export type SettlePendingInputAdmissionResult =
    | Readonly<{
        ok: true;
        result: SessionInputAdmissionResultV1;
        /** The Run whose queue held the input; absent for the Session's own queue. */
        executionRunId?: string;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursorsPending: RecipientCursor[];
        recipientCursorsMessage: RecipientCursor[];
        message?: PendingTranscriptMessage;
        readyProjection?: SessionReadyProjectionUpdate;
      }>
    | Readonly<{
        ok: false;
        error: "forbidden" | "invalid-params" | "not-found" | "conflict" | "internal";
      }>;

function readPlainMessageMeta(content: SessionStoredMessageContent): Record<string, unknown> | null {
    if (content.t !== "plain" || !content.v || typeof content.v !== "object" || Array.isArray(content.v)) return null;
    const meta = (content.v as Record<string, unknown>).meta;
    return meta && typeof meta === "object" && !Array.isArray(meta)
        ? meta as Record<string, unknown>
        : null;
}

function hasConflictingPendingRunRecipient(
    content: SessionStoredMessageContent,
    targetRunId: string,
    mode: 'input' | 'stored' = 'input',
): boolean {
    const recipient = readParticipantRecipientRoutingIdentityV1(readPlainMessageMeta(content), mode);
    return recipient !== null && (recipient.kind !== "execution_run" || recipient.runId !== targetRunId);
}

function isExactPlainRequestToAuthorityReplacement(params: Readonly<{
    requestContent: SessionStoredMessageContent;
    finalContent: SessionStoredMessageContent;
    inputAdmissionReceipt: SessionInputAdmissionReceiptV1;
    admittedWorkflowInvocation?: HomeCloudRequester['workflowInvocation'];
}>): boolean {
    if (params.requestContent.t !== "plain" || params.finalContent.t !== "plain") return false;
    if (
        !params.requestContent.v
        || typeof params.requestContent.v !== "object"
        || Array.isArray(params.requestContent.v)
        || !params.finalContent.v
        || typeof params.finalContent.v !== "object"
        || Array.isArray(params.finalContent.v)
    ) return false;
    const requestMeta = readPlainMessageMeta(params.requestContent);
    const finalMeta = readPlainMessageMeta(params.finalContent);
    const request = readSessionInputRequest(requestMeta, 'stored');
    const authority = readSessionInputAuthority(finalMeta);
    if (!request || !authority || request.v !== authority.v) return false;
    let expectedMeta: Record<string, unknown>;
    try {
        const expectedAuthority = settleSessionInputRequest({
            request,
            currentSessionPermissionCeiling: authority.permission.admittedPermissionCeiling,
            inputAdmissionReceipt: params.inputAdmissionReceipt,
        });
        expectedMeta = projectSettledSessionInputMeta({
            meta: requestMeta, request, authority: expectedAuthority,
            inputAdmissionReceipt: params.inputAdmissionReceipt,
            retainWorkflowProvenance: matchesHomeCloudPendingWorkflowInvocation(requestMeta, params.admittedWorkflowInvocation),
        });
    } catch {
        return false;
    }
    const expected = {
        ...(params.requestContent.v as Record<string, unknown>),
        meta: expectedMeta,
    };
    return isDeepStrictEqual(params.finalContent.v, expected);
}

/** Plain originals expose their protected binding; encrypted originals carry the Machine's sidecar. */
function bindWorkflowReplyAdmission(reply: SessionMessageReplyAdmissionV1, content: PrismaJson.SessionPendingMessageContent): SessionMessageReplyAdmissionV1 {
    if (reply.workflow !== undefined || content.t !== 'plain') return reply;
    const meta = readPlainMessageMeta(content);
    const request = readSessionInputRequest(meta) ?? readSessionInputAuthority(meta);
    return request?.v === 2 ? { ...reply, workflow: request.workflow } : reply;
}

/**
 * The Home can read the step only in a Session that isn't encrypted. It takes the step's request, never a mode the
 * sending computer says was already admitted: the Session's own computer admits it under that Session's mode.
 */
async function isWorkflowRunInputForSessionOwnerInTx(tx: Tx, params: Readonly<{
    admission: Extract<PendingMessageAdmissionContext, { kind: "machine" }>; requestAccountId: string; ownerAccountId: string;
    content: PrismaJson.SessionPendingMessageContent; ordinaryMessage: boolean;
}>): Promise<boolean> {
    const { admission: { sourceMachineId, sourceInstallationId }, ownerAccountId } = params;
    if (ownerAccountId === params.requestAccountId || !sourceInstallationId || !params.ordinaryMessage) return false;
    const request = params.content.t === 'plain' ? readSessionInputRequest(readPlainMessageMeta(params.content)) : null;
    return request?.v === 2 && await isWorkflowRunHeldForGuestInTx(tx, { accountId: ownerAccountId, runId: request.workflow.runId,
        machineId: sourceMachineId, installationId: sourceInstallationId });
}

/** Retry and target settlement must preserve the same original routing facts. */
// Account Pending retains the private return destination. The receiving host
// settles the neutral protected request without carrying that destination.
function matchesSettledReplyAdmission(progress: SessionMessageReplyProgressV1, reply: SessionMessageReplyAdmissionV1 | undefined,
    receipt: SessionInputAdmissionReceiptV1 | undefined, content: PrismaJson.SessionPendingMessageContent, localId: string): boolean {
    return reply === undefined && Boolean(readAdmittedAccountAgentReturnSource(progress,
        receipt?.issuer === 'authenticatedAccount' ? receipt.actorAccountId : null))
        || matchesOriginalReplyAdmission(progress, reply, content, localId);
}

function matchesOriginalReplyAdmission(progress: SessionMessageReplyProgressV1, reply: SessionMessageReplyAdmissionV1 | undefined,
    content?: PrismaJson.SessionPendingMessageContent, localId?: string): boolean {
    if (!reply && isContinuationLocalId(localId) && progress.mode === 'wait' && progress.workflow?.purpose === 'invocation') {
        // Only signed quota recovery admits a continuation ID with a Workflow Reply. Its intent was retained at admission.
        return true;
    }
    if (reply && content) reply = bindWorkflowReplyAdmission(reply, content);
    return progress.mode === reply?.mode && isDeepStrictEqual(progress.sourceSession, reply?.sourceSession)
        && isDeepStrictEqual(progress.humanOrigin, reply?.humanOrigin)
        && isDeepStrictEqual(progress.discussion, reply?.discussion)
        && isDeepStrictEqual(progress.workflow, reply?.workflow)
        && isDeepStrictEqual(progress.actionRequestAttributionV1, reply?.actionRequestAttributionV1);
}

const SETTLEMENT_ORIGINAL_PROJECTION = { replyProgress: true, inputAdmissionReceipt: true, turnStartWitnessId: true,
    autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true } as const;

async function initializeAutonomousExchangeRootStateInTx(tx: Tx, accountAfterTurns: number | null, discussionId?: string) {
    const discussion = discussionId ? await readDiscussionSettingsInTx(tx, discussionId) : undefined;
    const override = discussion?.ok ? discussion.value.settings.coordination?.autonomousCheckIn : undefined;
    return createAutonomousExchangeStateV1(accountAfterTurns, override);
}

async function validateInputSettlementDomainFactsInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    targetSessionId: string;
    targetExecutionRunId: string | null;
    localId: string;
    validation?: SessionInputSettlementValidationV1;
    settledOriginal?: true;
    admittingPending?: true;
    /** The admitted original already read in this transaction under the Session lock. */
    original?: Readonly<{ replyProgress: unknown; inputAdmissionReceipt: unknown; turnStartWitnessId: string | null;
        autonomousExchangeRootSessionId: string | null; autonomousExchangeRootLocalId: string | null }>;
}>): Promise<
    | Readonly<{ ok: true; exchangeRoot?: { sessionId: string; localId: string };
        exchangeCause?: 'agent_session' | 'returned_answer';
        exchangeRootState?: ReturnType<typeof createAutonomousExchangeStateV1>;
        /** Another person's Session sent this input, or the Account's own Session while it worked for another person. */
        askedByAnotherPerson?: true }>
    | Readonly<{ ok: false; exchangeRoot?: { sessionId: string; localId: string };
        rejectionCode?: SessionInputAdmissionRejectionCodeV1;
        holdReason?: 'autonomous_check_in' | 'session_input_target_unavailable';
        /** What the message's own row shows, when it says more than the reason the runner gets. */
        blockedReason?: PendingDeliveryBlockedReason;
        failureCause?: ActionFailureCauseV1 }>
> {
    // Settlement reads its admitted original, including materialized inputs.
    const original = params.original ?? await params.tx.sessionPendingMessage.findUnique({ where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: {
        sessionId: params.targetSessionId, localId: params.localId,
    } }, select: SETTLEMENT_ORIGINAL_PROJECTION }) ?? await params.tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: params.targetSessionId, localId: params.localId,
    } }, select: SETTLEMENT_ORIGINAL_PROJECTION });
    const originalProgress = SessionMessageReplyProgressV1Schema.safeParse(original?.replyProgress);
    const originalReceipt = readStoredSessionInputAdmissionReceipt(original?.inputAdmissionReceipt);
    const followDelivery = originalReceipt?.followDeliveryV1;
    // A next-turn original enters retained context at first admission. Wakes
    // reach this check when they rejoin transcript custody before dispatch.
    if (followDelivery && 'sourceSessionId' in followDelivery.original && original?.turnStartWitnessId === null
        && (params.settledOriginal || (params.admittingPending && followDelivery.delivery === 'next_turn'))) {
        const custody = await readAdmittedSessionFollowInputInTx(params.tx, {
            accountId: params.accountId, destinationSessionId: params.targetSessionId, localInputId: params.localId,
            authority: { kind: 'account', authentication: backgroundDeliveryAuthentication() },
        });
        if (!custody?.nativeAccepted && !custody?.effectiveDelivery) return { ok: false, rejectionCode: 'session_input_cancelled' };
    }
    const retainedRoot = params.settledOriginal && !params.validation?.autonomousCheckIn
        && original?.autonomousExchangeRootSessionId && original.autonomousExchangeRootLocalId
        ? { sessionId: original.autonomousExchangeRootSessionId, localId: original.autonomousExchangeRootLocalId }
        : undefined;
    if (originalProgress.success && originalProgress.data.humanOrigin) {
        if (originalReceipt?.issuer !== 'authenticatedAccount') {
            return { ok: false, rejectionCode: 'session_input_unauthorized' };
        }
    }
    const addressing = originalReceipt?.issuer === 'authenticatedMachine'
        ? originalReceipt.discussionAddressing : undefined;
    let ambientDiscussionWatch = false;
    if (addressing) {
        if (!originalProgress.success || !isDeepStrictEqual(originalProgress.data.discussion, addressing)
            || originalProgress.data.disposition === 'released') return { ok: false, rejectionCode: 'session_input_cancelled' };
        if (await isForeignDiscussionCauseHeldInTx(params.tx, { accountId: params.accountId, reply: originalProgress.data })) {
            return { ok: false, failureCause: projectActionFailureCauseV1(undefined, 'session.input.foreign_discussion_cause'), holdReason: 'session_input_target_unavailable' };
        }
        const question = await params.tx.discussionMessage.findUnique({ where: { id: addressing.messageId }, select: { addressingV1: true } });
        const snapshot = createStoredReadSchema(DiscussionMessageAddressingV1Schema).safeParse(question?.addressingV1);
        ambientDiscussionWatch = snapshot.success && snapshot.data.watcherSessionIds?.includes(params.targetSessionId) === true;
    }
    const runDelivery = followDelivery && isRunFollowOriginalV1(followDelivery.original) ? followDelivery : undefined;
    // The protected receipt supplies Follow's source; direct sends supply
    // their own source assertion through validation.
    const followWake = followDelivery?.delivery === 'wake' && 'sourceSessionId' in followDelivery.original
        ? followDelivery.original : undefined;
    const unstartedFollowWake = followWake && original?.turnStartWitnessId === null ? followWake : undefined;
    const followOriginal = retainedRoot ? undefined : unstartedFollowWake;
    const requests = followOriginal && 'sourceRequests' in followOriginal ? followOriginal.sourceRequests.requests : [];
    const requestTurnId = requests[0]?.turnId;
    const followTurnId = followOriginal && 'sourceTurn' in followOriginal ? followOriginal.sourceTurn.id
        : requestTurnId && requests.every(request => request.turnId === requestTurnId) ? requestTurnId : undefined;
    const sourceSession = followDelivery
        ? followOriginal && followTurnId ? { sourceSessionId: followOriginal.sourceSessionId, sourceTurnId: followTurnId,
            sourceInputId: undefined } : undefined
        : params.validation?.sourceSession;
    let exchangeRoot: { sessionId: string; localId: string } | undefined;
    let askedByAnotherPerson = false;
    if (params.targetExecutionRunId === null && followOriginal && 'sourceMessage' in followOriginal
        && followDelivery && 'event' in followDelivery && followDelivery.event.kind === 'person_wrote') {
        exchangeRoot = await readCommittedPersonFollowRootInTx(params.tx, {
            accountId: params.accountId, sourceSessionId: followOriginal.sourceSessionId, sourceMessage: followOriginal.sourceMessage,
        });
    }
    const runWake = runDelivery?.delivery === 'wake';
    if (runWake && params.targetExecutionRunId === null) {
        exchangeRoot = original?.turnStartWitnessId && original.autonomousExchangeRootSessionId && original.autonomousExchangeRootLocalId
            ? { sessionId: original.autonomousExchangeRootSessionId, localId: original.autonomousExchangeRootLocalId }
            : await readReceiverAutonomousExchangeRootInTx(params.tx, {
                accountId: params.accountId, sessionId: params.targetSessionId, selection: 'latest_person',
            }) ?? { sessionId: params.targetSessionId, localId: params.localId };
    }
    if (ambientDiscussionWatch && !sourceSession && params.targetExecutionRunId === null) {
        // Opt-in consideration is an agent-started turn even when the original
        // was human conversation. Reuse the receiver's existing check-in root.
        exchangeRoot = await readReceiverAutonomousExchangeRootInTx(params.tx, {
            accountId: params.accountId, sessionId: params.targetSessionId,
        }) ?? { sessionId: params.targetSessionId, localId: params.localId };
    }
    if (sourceSession) {
        const source = await params.tx.session.findUnique({
            where: { id: sourceSession.sourceSessionId }, select: { accountId: true },
        });
        if (!source) return { ok: false };
        if (source.accountId !== params.accountId) {
            // A foreign cause uses only the receiver's own inputs.
            askedByAnotherPerson = !followDelivery;
            exchangeRoot = await readReceiverAutonomousExchangeRootInTx(params.tx, {
                accountId: params.accountId, sessionId: params.targetSessionId, targetExecutionRunId: params.targetExecutionRunId,
            }) ?? { sessionId: params.targetSessionId, localId: params.localId };
        } else {
            const sourceKey = sourceSession.sourceInputId
                ? { sessionId: sourceSession.sourceSessionId, localId: sourceSession.sourceInputId } : null;
            const readSourceMessage = () => sourceKey ? params.tx.sessionMessage.findUnique({
                where: { sessionId_localId: sourceKey },
                select: { ...AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT, replyProgress: true },
            }) : null;
            let sourceMessage = await readSourceMessage();
            const claimedRunInput = sourceKey && (!sourceMessage || sourceMessage.targetExecutionRunId !== null && sourceMessage.acceptedTurnId === null)
                ? await params.tx.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: sourceKey, ...claimedRunInputWhere, AND: ordinaryPendingMessageWhere() },
                    select: { localId: true, targetExecutionRunId: true, turnStartWitnessId: true, replyProgress: true,
                        inputAdmissionReceipt: true, autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true },
                }) : null;
            if (sourceKey && !claimedRunInput && (!sourceMessage || sourceMessage.targetExecutionRunId !== null && sourceMessage.acceptedTurnId === null)) {
                sourceMessage = await readSourceMessage();
            }
            const exactInput = claimedRunInput ? { ...claimedRunInput, acceptedTurnId: null, acceptedTurnKind: null } : sourceMessage;
            const sourceExecutionRunId = exactInput?.targetExecutionRunId ?? undefined;
            const unacceptedRunInput = sourceExecutionRunId !== undefined && exactInput?.acceptedTurnId === null;
            if (sourceExecutionRunId !== undefined && !unacceptedRunInput && exactInput?.acceptedTurnId !== sourceSession.sourceTurnId) {
                return { ok: false, rejectionCode: 'session_input_invalid' };
            }
            const primaryTurn = sourceExecutionRunId === undefined ? await params.tx.sessionTurn.findUnique({
                where: { sessionId_turnId: { sessionId: sourceSession.sourceSessionId, turnId: sourceSession.sourceTurnId } },
                select: { initiator: true, transcriptAnchorsJson: true },
            }) : null;
            // A direct Run send can come from a turn that has no Home input.
            // In that case the receiving Run supplies the root, never its lead's input.
            const inputlessRunTurn = !primaryTurn && (unacceptedRunInput
                || sourceExecutionRunId === undefined && !exactInput && !followDelivery
                    && params.targetExecutionRunId !== null);
            if (sourceExecutionRunId === undefined && !primaryTurn && !inputlessRunTurn) return { ok: false };
            const startingRunInput = exactInput?.acceptedTurnKind === 'steer' && sourceExecutionRunId !== undefined
                ? await params.tx.sessionMessage.findFirst({
                    where: { sessionId: sourceSession.sourceSessionId, targetExecutionRunId: sourceExecutionRunId,
                        acceptedTurnId: sourceSession.sourceTurnId, acceptedTurnKind: { in: ['newTurn', 'followUp'] } },
                    orderBy: { seq: 'asc' },
                    select: { ...AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT, replyProgress: true },
                }) : exactInput;
            const sourceInputs = sourceSession.sourceInputId
                ? startingRunInput ? [startingRunInput] : []
                : primaryTurn ? await params.tx.sessionMessage.findMany({
                    where: { sessionId: sourceSession.sourceSessionId, targetExecutionRunId: null,
                        acceptedTurnId: sourceSession.sourceTurnId },
                    select: AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT,
                }) : [];
            const inputlessTurnRoot = sourceInputs.length === 0 && primaryTurn ? await readInputlessTurnExchangeRootInTx(params.tx, {
                accountId: params.accountId, sourceSessionId: sourceSession.sourceSessionId,
                turnInitiator: primaryTurn.initiator, receiverSessionId: params.targetSessionId,
                receiverExecutionRunId: params.targetExecutionRunId, sentLocalId: params.localId,
            }) : null;
            const resolved = inputlessTurnRoot ? { status: 'found' as const, root: inputlessTurnRoot } : await readAutonomousExchangeSourceRoot({
                tx: params.tx,
                sourceSessionId: sourceSession.sourceSessionId,
                actorAccountId: params.accountId,
                expectedTurnId: sourceSession.sourceTurnId,
                sourceExecutionRunId,
                unacceptedRunInput,
                ...(sourceSession.sourceInputId && primaryTurn ? {
                    currentAuthorityInput: readStoredSessionTurnAuthorityInput(primaryTurn.transcriptAnchorsJson),
                } : {}),
                sourceInputs,
            });
            if (resolved.status === 'colleague' || inputlessRunTurn && resolved.status !== 'found') {
                exchangeRoot = await readReceiverAutonomousExchangeRootInTx(params.tx, {
                    accountId: params.accountId, sessionId: params.targetSessionId, targetExecutionRunId: params.targetExecutionRunId,
                }) ?? { sessionId: params.targetSessionId, localId: params.localId };
            } else if (resolved.status !== 'found') {
                if (resolved.status === 'invalid') return { ok: false, rejectionCode: 'session_input_invalid' };
                log({ module: 'pending-input', event: 'pending.input_settlement_held',
                    phase: 'session.input.follow_source_turn_root', code: 'session_input_target_unavailable',
                    sessionId: params.targetSessionId, localId: params.localId,
                    sourceSessionId: sourceSession.sourceSessionId, sourceTurnId: sourceSession.sourceTurnId });
                return { ok: false, failureCause: projectActionFailureCauseV1(undefined, 'session.input.follow_source_turn_root'), holdReason: 'session_input_target_unavailable' };
            } else exchangeRoot = resolved.root;
            // A Follow delivery already received this fact at admission.
            if (!followDelivery && (primaryTurn || sourceExecutionRunId !== undefined)) {
                askedByAnotherPerson = await isOwnWorkAskedByColleagueInTx(params.tx, {
                    accountId: params.accountId, sourceSessionId: sourceSession.sourceSessionId, turnId: sourceSession.sourceTurnId,
                    targetExecutionRunId: sourceExecutionRunId ?? null,
                    includeClaimedInputs: Boolean(sourceSession.sourceInputId) && sourceInputs[0]?.acceptedTurnId === null,
                });
            }
        }
    }
    const returnedAnswer = runDelivery ? undefined : params.validation?.returnedAnswer;
    try {
        assertSessionInputStartedWorkReturnV1(returnedAnswer, originalReceipt);
    } catch {
        return { ok: false, rejectionCode: 'session_input_untrusted_assertion' };
    }
    if (returnedAnswer?.requestSessionId && returnedAnswer.requestLocalId && !sourceSession && !returnedAnswer.startedWork) {
        // The original reply owner already holds the protected request and
        // destination. A caller's return annotation alone cannot create a root.
        const originalPending = await params.tx.sessionPendingMessage.findUnique({
            where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId: returnedAnswer.requestSessionId,
                localId: returnedAnswer.requestLocalId } },
            select: { replyProgress: true, autonomousExchangeRootSessionId: true,
                autonomousExchangeRootLocalId: true },
        });
        const originalMessage = await params.tx.sessionMessage.findUnique({
            where: { sessionId_localId: { sessionId: returnedAnswer.requestSessionId,
                localId: returnedAnswer.requestLocalId } },
            select: { replyProgress: true, ...AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT },
        });
        const original = originalPending ?? originalMessage;
        const progress = original?.replyProgress == null ? null
            : createStoredReadSchema(SessionMessageReplyProgressV1Schema).safeParse(original.replyProgress);
        if (original && progress?.success && progress.data.mode === 'return'
            && (progress.data.humanOrigin?.sessionId ?? progress.data.sourceSession?.sourceSessionId) === params.targetSessionId
            && progress.data.outcome?.kind === returnedAnswer.outcome
            && ['return_pending', 'returned'].includes(progress.data.disposition)
            && returnedAnswer.senderSessionId === returnedAnswer.requestSessionId
            && params.localId === deriveSessionMessageReplyReturnLocalIdV1({
                sessionId: returnedAnswer.requestSessionId,
                localId: returnedAnswer.requestLocalId,
                acceptedTurnId: progress.data.acceptedTurnId,
            })) {
            // The answer belongs to the work that asked for it: a turn of this Session, or a person's own question.
            const { sourceSession: asker, acceptedTurnId } = progress.data;
            askedByAnotherPerson = await isOwnWorkAskedByColleagueInTx(params.tx, { accountId: params.accountId,
                ...(asker ? { sourceSessionId: asker.sourceSessionId, turnId: asker.sourceTurnId }
                    : { sourceSessionId: returnedAnswer.requestSessionId, turnId: acceptedTurnId }) });
            if (originalMessage && progress.data.acceptedTurnId) {
                // Pending keeps reply custody; the materialized input witnesses
                // acceptance and the shared owner derives inherited or human roots.
                const resolved = await readAutonomousExchangeSourceRoot({ tx: params.tx, sourceSessionId: returnedAnswer.requestSessionId,
                    actorAccountId: params.accountId, expectedTurnId: progress.data.acceptedTurnId,
                    preserveHumanReturnRoot: Boolean(progress.data.humanOrigin),
                    sourceExecutionRunId: originalMessage.targetExecutionRunId ?? undefined,
                    sourceInputs: [{ ...originalMessage,
                        autonomousExchangeRootSessionId: original.autonomousExchangeRootSessionId,
                        autonomousExchangeRootLocalId: original.autonomousExchangeRootLocalId }] });
                if (resolved.status === 'invalid') return { ok: false };
                const rootOwner = resolved.status === 'found' ? await params.tx.session.findUnique({ where: { id: resolved.root.sessionId },
                    select: { accountId: true } }) : null;
                // A returned answer carries the original human cause across
                // Accounts without counting or acquiring control of that root.
                if (resolved.status === 'found' && (rootOwner?.accountId === params.accountId || progress.data.humanOrigin)) {
                    exchangeRoot = resolved.root;
                }
            }
        }
    }
    const automation = runDelivery ? undefined : params.validation?.automation;
    if (automation) {
        const run = await params.tx.automationRun.findUnique({
            where: { id: automation.runId },
            select: { accountId: true, automationId: true, state: true },
        });
        if (
            !run
            || run.accountId !== params.accountId
            || run.automationId !== automation.automationId
        ) return { ok: false };
        if (run.state === "cancelled") {
            return { ok: false, rejectionCode: "session_input_cancelled" };
        }
    }
    let exchangeRootState: ReturnType<typeof createAutonomousExchangeStateV1> | undefined;
    if (retainedRoot) exchangeRoot = retainedRoot;
    if (exchangeRoot && !returnedAnswer) {
        // A receiver whose choice can't be read holds nothing back: its exchange keeps the check-in it has, or starts with the default.
        const choice = params.validation?.autonomousCheckIn;
        const initialAfterTurns = choice ? choice.afterTurns : DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS;
        const committedRoot = await params.tx.sessionMessage.findUnique({
            where: { sessionId_localId: exchangeRoot },
            select: { ...AUTONOMOUS_EXCHANGE_ROOT_STATE_SELECT, rowRevision: true },
        });
        const isIncomingRoot = exchangeRoot.sessionId === params.targetSessionId && exchangeRoot.localId === params.localId;
        const root = committedRoot ? { storage: 'message' as const, ...committedRoot }
            : isIncomingRoot ? null : await readAutonomousExchangeRootAfterMessageMissInTx(params.tx, exchangeRoot);
        // With no local input yet, the protected incoming input itself becomes
        // the receiving Account's root when this admission materializes it.
        if (!root && isIncomingRoot && originalReceipt && isAutonomousExchangeRootReceiptForAccount(
                originalReceipt, params.accountId, params.targetSessionId)) {
            exchangeRootState = await initializeAutonomousExchangeRootStateInTx(params.tx, initialAfterTurns, addressing?.discussionId);
        } else {
            const rootReceipt = root?.session.accountId === params.accountId
                ? readAutonomousExchangeRootReceiptForAccount(root.inputAdmissionReceipt, params.accountId, exchangeRoot.sessionId)
                : null;
            if (!root || !rootReceipt) {
                return { ok: false, failureCause: projectActionFailureCauseV1(undefined, 'session.input.exchange_root_custody'), holdReason: 'session_input_target_unavailable', exchangeRoot };
            }
            const discussionId = rootReceipt.issuer === 'authenticatedMachine' ? rootReceipt.discussionAddressing?.discussionId : undefined;
            const state = createStoredReadSchema(AutonomousExchangeStateV1Schema).safeParse(root.autonomousExchangeState);
            // An admitted local input may predate an available Account choice.
            // Initialize only this Account's existing root once it is available.
            if (!state.success && root.autonomousExchangeState !== null) return { ok: false };
            if (state.success && state.data.stopped) return { ok: false, rejectionCode: 'session_input_cancelled' };
            // Discussion roots retain their creation-time choice, including explicit Never pause.
            const current = state.success
                ? discussionId || !choice || state.data.afterTurns === choice.afterTurns ? state.data
                    : { ...state.data, afterTurns: choice.afterTurns }
                : await initializeAutonomousExchangeRootStateInTx(params.tx, initialAfterTurns, discussionId);
            if (!state.success || current !== state.data) {
                if (root.storage === 'pending') {
                    await updatePendingAutonomousExchangeRootInTx(params.tx, root, current);
                } else {
                    const updated = await params.tx.sessionMessage.updateMany({
                        where: { id: root.id, rowRevision: root.rowRevision },
                        data: { autonomousExchangeState: current, rowRevision: { increment: BigInt(1) } },
                    });
                    if (updated.count !== 1) throw new TransactionReplayRequiredError('autonomous-exchange-root-changed');
                }
            }
            const exchangeAdmission = readAutonomousExchangeAdmissionV1(current);
            if (exchangeAdmission === 'stopped') {
                return { ok: false, rejectionCode: 'session_input_cancelled' };
            }
            if (exchangeAdmission === 'check_in' && (!params.settledOriginal || choice || unstartedFollowWake)) {
                return { ok: false, holdReason: 'autonomous_check_in', exchangeRoot };
            }
        }
    }
    return { ok: true, ...(exchangeRoot ? { exchangeRoot } : {}),
        ...(exchangeRootState ? { exchangeRootState } : {}),
        ...(askedByAnotherPerson ? { askedByAnotherPerson } : {}),
        ...(returnedAnswer ? { exchangeCause: 'returned_answer' as const }
            : exchangeRoot ? { exchangeCause: 'agent_session' as const } : {}) };
}

/** Bind prepared input custody; only an unstarted Run wake may follow a newer receiver person root. */
async function bindAutonomousExchangeInputRootInTx(tx: Tx, input: Readonly<{
    sessionId: string; localId: string; receipt: SessionInputAdmissionReceiptV1;
    root: { sessionId: string; localId: string };
    state?: ReturnType<typeof createAutonomousExchangeStateV1>;
    cause?: 'agent_session' | 'returned_answer';
}>): Promise<boolean> {
    const materialized = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: input.sessionId, localId: input.localId } },
        select: { autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true, turnStartWitnessId: true },
    }) ?? await tx.sessionPendingMessage.findUnique({
        where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId: input.sessionId, localId: input.localId } },
        select: { autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true, turnStartWitnessId: true },
    });
    const canReanchor = input.receipt.followDeliveryV1?.delivery === 'wake'
        && isRunFollowOriginalV1(input.receipt.followDeliveryV1.original) && materialized?.turnStartWitnessId === null;
    if (!materialized || materialized.autonomousExchangeRootSessionId !== null
        && (materialized.autonomousExchangeRootSessionId !== input.root.sessionId
            || materialized.autonomousExchangeRootLocalId !== input.root.localId) && !canReanchor) return false;
    const data = { autonomousExchangeRootSessionId: input.root.sessionId, autonomousExchangeRootLocalId: input.root.localId,
        ...(input.state ? { autonomousExchangeState: input.state } : {}),
        ...(input.cause ? { autonomousExchangeCause: input.cause } : {}) };
    await tx.sessionMessage.updateMany({ where: { sessionId: input.sessionId, localId: input.localId }, data });
    await tx.sessionPendingMessage.updateMany({ where: { sessionId: input.sessionId, localId: input.localId }, data });
    return true;
}

type QueuedPendingInputForRejection = Readonly<{
    targetExecutionRunId?: string | null;
    turnStartWitnessId?: string | null;
    status: string;
    deliveryState: string | null;
    deliveryBlockedReason?: string | null;
    content: unknown;
    requestedAction: unknown;
    requestEqualityEvidenceV1: unknown;
}>;

async function rejectQueuedPendingInputInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    localId: string;
    existing: QueuedPendingInputForRejection;
    code: SessionInputAdmissionRejectionCodeV1;
    runtimeIssueV1?: SessionRuntimeIssueV1;
}>) {
    if (params.existing.status !== "queued") return null;
    const requestContent = params.existing.content as PrismaJson.SessionPendingMessageContent;
    const requestedAction = PendingRequestedActionV1StoredSchema.safeParse(params.existing.requestedAction);
    if (!requestedAction.success) return null;

    let requestEqualityEvidenceV1: StoredPendingRequestEqualityEvidenceV1 | undefined;
    // A publisher refusing this exact claim leaves its original content and equality evidence intact.
    const preDispatchRefusal = isPreDispatchInputRejectionCodeV1(params.code);
    // A Main encrypted input may have no equality tag after an edit. A
    // refusal of its exact claimed assertion archives the existing bytes,
    // just as cancelling an existing input does; neither supplies new content.
    const canKeepMissingEncryptedEvidence = requestContent.t === "encrypted"
        && params.existing.requestEqualityEvidenceV1 == null
        && (params.code === "session_input_cancelled"
            || (params.code === "session_input_untrusted_assertion"
                && params.existing.targetExecutionRunId === null
                && params.existing.turnStartWitnessId === null
                && params.existing.deliveryState === "delivering"));
    if (!preDispatchRefusal && requestContent.t === "plain") {
        const derived = derivePlainRequestEqualityEvidence({
            content: requestContent,
            requestedAction: requestedAction.data,
        });
        if (!derived) return null;
        requestEqualityEvidenceV1 = derived;
    } else if (!preDispatchRefusal && !canKeepMissingEncryptedEvidence) {
        const parsed = StoredPendingRequestEqualityEvidenceV1Schema.safeParse(
            params.existing.requestEqualityEvidenceV1,
        );
        if (!parsed.success || parsed.data.kind === "plainDigest") return null;
        requestEqualityEvidenceV1 = parsed.data;
    }

    const discardedFields = pendingDeliveryStatusToPersistence({
        status: "discarded",
        reason: params.code,
    });
    await params.tx.sessionPendingMessage.update({
        where: {
            sessionId_localId: {
                sessionId: params.sessionId,
                localId: params.localId,
            },
        },
        data: {
            ...discardedFields,
            discardedAt: new Date(),
            ...(params.code === 'attachment_unavailable' && params.runtimeIssueV1
                ? { deliveryFailure: projectSessionRuntimeIssueMetadataV1(params.runtimeIssueV1) }
                : {}),
            ...(requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1 } : {}),
        },
    });
    await settleUnacceptedSessionInputReplyInTx(params.tx, params.sessionId, params.localId, 'failed', params.runtimeIssueV1);
    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
        tx: params.tx,
        sessionId: params.sessionId,
        requestId: params.localId,
    });
    return applyPendingSessionStateChange({
        tx: params.tx,
        sessionId: params.sessionId,
        ...pendingQueueCountChange(params.existing.targetExecutionRunId, readPendingDeliveryStatus(params.existing),
            { status: "discarded", reason: params.code }),
    });
}

type QueuedSessionFollowReceipt = NonNullable<ReturnType<typeof readStoredSessionInputAdmissionReceipt>>;
type QueuedSessionFollowOriginal = NonNullable<QueuedSessionFollowReceipt['followDeliveryV1']>['original'];

async function retireQueuedSessionFollowInputsInTx(tx: Tx, input: Readonly<{
    destinationSessionIds: readonly string[];
    sourceSessionId: string;
    changedByAccountId: string;
    shouldRetire: (candidate: Readonly<{
        localId: string;
        original: QueuedSessionFollowOriginal;
        receipt: QueuedSessionFollowReceipt;
    }>) => boolean | Promise<boolean>;
}>) {
    const latestChanges = new Map<string, NonNullable<Awaited<ReturnType<typeof rejectQueuedPendingInputInTx>>>>();
    for (const chunk of portableQueryChunks({ values: input.destinationSessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const queued = await tx.sessionPendingMessage.findMany({
            where: { sessionId: { in: [...chunk] }, status: 'queued', AND: ordinaryPendingMessageWhere(),
                inputAdmissionReceipt: { not: getActivePrismaRuntime().DbNull } },
            select: { sessionId: true, localId: true, targetExecutionRunId: true, status: true, deliveryState: true,
                deliveryBlockedReason: true, discardedReason: true, content: true, requestedAction: true,
                inputAdmissionReceipt: true, requestEqualityEvidenceV1: true },
        });
        for (const row of queued) {
            if (isOrdinaryPendingMutationFenced(row)) continue;
            const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
            const original = receipt?.followDeliveryV1?.original;
            if (!receipt || !original || !('sourceSessionId' in original) || original.sourceSessionId !== input.sourceSessionId
                || !await input.shouldRetire({ localId: row.localId, original, receipt })) continue;
            const change = await rejectQueuedPendingInputInTx({
                tx, sessionId: row.sessionId, localId: row.localId, existing: row, code: 'session_input_cancelled',
            });
            if (change) latestChanges.set(row.sessionId, change);
        }
    }
    for (const [sessionId, state] of latestChanges) {
        afterTx(tx, () => {
            void emitPendingChanged({
                sessionId, changedByAccountId: input.changedByAccountId, pendingCount: state.pendingCount,
                pendingBlockedCount: state.pendingBlockedCount, pendingVersion: state.pendingVersion,
                recipientCursors: resolveSessionAccountChangePublications(state.recipientCursors),
            }).catch(error => {
                warn({ module: "session-pending-service", operation: "follow-input-cancellation", sessionId, err: error },
                    "failed to publish Follow pending input cancellation");
            });
        });
    }
}

/** Settle pre-dispatch custody after removal of a Session follower edge. */
export async function withdrawUnroutedSessionFollowPendingInputsInTx(tx: Tx, input: Readonly<{
    destinationSessionId: string;
    destinationAccountId: string;
    sourceSessionId: string;
    changedByAccountId: string;
}>) {
    await retireQueuedSessionFollowInputsInTx(tx, {
        destinationSessionIds: [input.destinationSessionId],
        sourceSessionId: input.sourceSessionId,
        changedByAccountId: input.changedByAccountId,
        shouldRetire: async ({ localId, receipt }) => {
            if (!receipt.followRelations?.some(relation => relation.relation === 'follower')) return false;
            const custody = await readAdmittedSessionFollowInputInTx(tx, {
                accountId: input.destinationAccountId, destinationSessionId: input.destinationSessionId, localInputId: localId,
                sourceSessionId: input.sourceSessionId,
                authority: { kind: 'account', authentication: backgroundDeliveryAuthentication() },
            });
            return !custody?.effectiveDelivery;
        },
    });
}

/** The admitted receipt identifies a cancelled turn without opening Session content. */
export async function retireCancelledTurnFollowPendingInputsInTx(tx: Tx, input: Readonly<{
    destinationSessionIds: readonly string[];
    sourceSessionId: string;
    startedTurnId: string;
    changedByAccountId: string;
}>): Promise<void> {
    await retireQueuedSessionFollowInputsInTx(tx, {
        ...input,
        shouldRetire: ({ original }) => 'sourceTurn' in original && original.sourceTurn.status === 'cancelled'
            && original.sourceTurn.id !== input.startedTurnId,
    });
}

/** Retires the exact deterministic queued Session input owned by one Automation Run. */
export async function retireAutomationPendingInputInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sessionId: string;
    runId: string;
}>): Promise<boolean> {
    const localId = `automation:run:${params.runId}`;
    const existing = await params.tx.sessionPendingMessage.findUnique({
        where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId: params.sessionId, localId } },
        select: {
            status: true,
            deliveryState: true,
            deliveryBlockedReason: true,
            content: true,
            requestedAction: true,
            requestEqualityEvidenceV1: true,
        },
    });
    if (!existing || existing.status !== "queued") return false;
    const state = await rejectQueuedPendingInputInTx({
        tx: params.tx,
        sessionId: params.sessionId,
        localId,
        existing,
        code: "session_input_cancelled",
    });
    if (!state) throw new Error("Automation pending input could not be retired");
    afterTx(params.tx, () => {
        void emitPendingChanged({
            sessionId: params.sessionId,
            changedByAccountId: params.accountId,
            pendingCount: state.pendingCount,
            pendingBlockedCount: state.pendingBlockedCount,
            pendingVersion: state.pendingVersion,
            recipientCursors: resolveSessionAccountChangePublications(state.recipientCursors),
        }).catch((error) => {
            warn(
                {
                    module: "session-pending-service",
                    operation: "automation-input-cancellation",
                    sessionId: params.sessionId,
                    localId,
                    err: error,
                },
                "failed to publish Automation pending input cancellation",
            );
        });
    });
    return true;
}

/** Target-only protected request settlement, before any Agent/provider effect. */
export async function settlePendingInputAdmission(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    localId: string;
    publisherAuthority: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    decision:
        | Readonly<{
            kind: "admit";
            finalContent: SessionStoredMessageContent;
            usageTimingV1?: UsageTimingBoundsV1 | null;
            requestEqualityEvidenceV1?: SessionInputRequestEqualityEvidenceV1;
            validation?: SessionInputSettlementValidationV1;
          }>
        | Readonly<{
            kind: "reject";
            code: SessionInputAdmissionRejectionCodeV1;
            runtimeIssueV1?: SessionRuntimeIssueV1;
            validation?: SessionInputSettlementValidationV1;
          }>;
}>): Promise<SettlePendingInputAdmissionResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const localId = readPendingLocalId(params.localId) ?? "";
    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const target: { executionRunId?: string | null } = {};
    try {
        const settled = await inTx(async (tx) => pendingPublicationResult<SettlePendingInputAdmissionResult>(async () => {
            // Custody-only recovery has no caller-authored request/validation.
            // Fence the actual retained original's publication audience before
            // any Account/Session write, just as ordinary admission does. The
            // audience census runs only where the fence locks rows (not SQLite).
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [], { readAdditionalAccountIdsInTx: async currentTx => {
                const original = await currentTx.sessionPendingMessage.findUnique({ where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId } }, select: { replyProgress: true } })
                    ?? await currentTx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } }, select: { replyProgress: true } });
                const originalReplyProgress = createStoredReadSchema(SessionMessageReplyProgressV1Schema).safeParse(original?.replyProgress);
                const discussionId = originalReplyProgress.success ? originalReplyProgress.data.discussion?.discussionId : undefined;
                return discussionId ? await resolveDiscussionAudienceInTx(currentTx, discussionId) : [];
            } });
            // The authority read also carries the Session facts this settlement decides from.
            const publisher = await readExactCurrentPublisherSessionInTx(
                tx,
                params.publisherAuthority,
                actorUserId,
                sessionId,
                undefined,
                { admittedWork: true },
            );
            if (!publisher) return { ok: false, error: "forbidden" } as const;

            const assertedReply = params.decision.validation?.reply;
            // The Home publisher settles the retained reply intent directly.
            const usesRetainedHomeReply = 'kind' in params.publisherAuthority && assertedReply === undefined;
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId } },
                select: {
                    targetExecutionRunId: true,
                    status: true,
                    deliveryState: true,
                    deliveryBlockedReason: true,
                    discardedReason: true,
                    messageRole: true,
                    authorAccountId: true,
                    content: true,
                    requestedAction: true,
                    requesterBootstrap: true,
                    position: true,
                    predecessorLocalId: true,
                    requestEqualityEvidenceV1: true,
                    updatedAt: true,
                    // Under the Session lock nothing else writes this row: domain validation and the
                    // reply check below read these facts from this one read.
                    ...SETTLEMENT_ORIGINAL_PROJECTION,
                },
            });
            target.executionRunId = existing?.targetExecutionRunId;
            if (!existing) {
                const committed = await tx.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId } },
                    select: { contentBytes: true, id: true, seq: true, localId: true, sidechainId: true, targetExecutionRunId: true, messageRole: true, content: true, inputAdmissionReceipt: true, authorAccountId: true, deliveryResolution: true, replyProgress: true, turnStartWitnessId: true, createdAt: true, updatedAt: true },
                }).then(row => decodeStoredSessionMessage(row));
                const state = await readCurrentPendingMutationState(tx, sessionId);
                if (!committed) return { ok: false, error: "not-found" } as const;
                const receipt = readStoredSessionInputAdmissionReceipt(committed.inputAdmissionReceipt);
                const progress = committed.replyProgress == null ? null : SessionMessageReplyProgressV1Schema.safeParse(committed.replyProgress);
                if (progress && (!progress.success || !usesRetainedHomeReply && !matchesSettledReplyAdmission(progress.data, assertedReply, receipt, committed.content, localId))
                    || !progress && assertedReply !== undefined) return { ok: false, error: 'conflict' } as const;
                // Materialization is custody, not permission for a later provider
                // effect. Reuse the original destination admission decision here.
                const unstartedRunWake = receipt && receipt.followDeliveryV1?.delivery === 'wake'
                    && isRunFollowOriginalV1(receipt.followDeliveryV1.original) && committed.turnStartWitnessId === null
                    && readStoredSessionMessageDeliveryResolutionV1(committed.deliveryResolution)?.kind !== 'provider_accepted';
                const unstartedSessionFollow = receipt && receipt.followDeliveryV1
                    && 'sourceSessionId' in receipt.followDeliveryV1.original && committed.turnStartWitnessId === null
                    && readStoredSessionMessageDeliveryResolutionV1(committed.deliveryResolution)?.kind !== 'provider_accepted';
                if (receipt && (receipt.issuer === 'authenticatedMachine' && receipt.discussionAddressing
                    || progress?.success && progress.data.humanOrigin || unstartedRunWake || unstartedSessionFollow)) {
                    if (!await isSessionInputTargetCurrentForPublisherInTx(tx, receipt, params.publisherAuthority)) {
                        return { ok: false, error: 'forbidden' } as const;
                    }
                    const validation = await validateInputSettlementDomainFactsInTx({
                        tx, accountId: actorUserId, targetSessionId: sessionId,
                        targetExecutionRunId: committed.targetExecutionRunId, localId,
                        settledOriginal: true,
                        ...(params.decision.validation ? { validation: params.decision.validation } : {}),
                    });
                    if (!validation.ok) {
                        if (!validation.rejectionCode && !validation.holdReason) return { ok: false, error: 'conflict' } as const;
                        return {
                            ok: true,
                            result: validation.rejectionCode
                                ? { status: 'rejected', code: validation.rejectionCode } as const
                                : { status: 'held', localId, code: validation.holdReason!,
                                    ...(validation.failureCause ? { failureCause: validation.failureCause } : {}) } as const,
                            ...state,
                            recipientCursorsPending: state.recipientCursors,
                            recipientCursorsMessage: [],
                        } as const;
                    }
                    if ((unstartedRunWake || unstartedSessionFollow) && validation.exchangeRoot
                        && !await bindAutonomousExchangeInputRootInTx(tx, {
                            sessionId, localId, receipt: receipt, root: validation.exchangeRoot,
                            cause: validation.exchangeCause,
                            ...(validation.exchangeRootState ? { state: validation.exchangeRootState } : {}),
                        })) return { ok: false, error: 'conflict' } as const;
                }
                const { targetExecutionRunId: _targetExecutionRunId, replyProgress: _replyProgress,
                    turnStartWitnessId: _turnStartWitnessId, ...committedMessage } = committed;
                return {
                    ok: true,
                    result: { status: "alreadyAccepted", localId },
                    ...state,
                    recipientCursorsPending: state.recipientCursors,
                    recipientCursorsMessage: [],
                    message: {
                        ...committedMessage,
                        localId: committed.localId ?? localId,
                        messageRole: parseSessionMessageRole(committed.messageRole),
                        content: committed.content as PrismaJson.SessionMessageContent,
                        inputAdmissionReceipt: receipt ?? null,
                        deliveryResolution: readStoredSessionMessageDeliveryResolutionV1(committed.deliveryResolution),
                    },
                } as const;
            }
            if (existing.status === "discarded") {
                const rejection = SessionInputAdmissionRejectionCodeV1Schema.safeParse(existing.discardedReason);
                const delivered = isPendingDeliveryRetainedResolutionV1(existing);
                if (!rejection.success && !delivered) return { ok: false, error: "conflict" } as const;
                const state = await readCurrentPendingMutationState(tx, sessionId);
                if (!rejection.success) return { ok: true, result: { status: "alreadyAccepted", localId }, ...state,
                    recipientCursorsPending: [], recipientCursorsMessage: [] } as const;
                return {
                    ok: true,
                    result: { status: "rejected", code: rejection.data },
                    ...state,
                    recipientCursorsPending: state.recipientCursors,
                    recipientCursorsMessage: [],
                } as const;
            }
            if (existing.deliveryState !== "delivering") return { ok: false, error: "conflict" } as const;
            const receipt = readStoredSessionInputAdmissionReceipt(existing.inputAdmissionReceipt);
            // 0.2 queued ordinary Session input without a receipt. It has no protected authority to settle, so only
            // its exact stored original may be admitted; refusing it would hold everything queued behind it for good.
            const isReleasedInput = existing.inputAdmissionReceipt == null
                && existing.targetExecutionRunId === null
                && params.decision.validation === undefined
                && (params.decision.kind === "reject" || isDeepStrictEqual(existing.content, params.decision.finalContent));
            if (!receipt && !isReleasedInput) return { ok: false, error: "conflict" } as const;
            const admissionReceipt = receipt ?? null;
            if (!await isSessionInputTargetCurrentForPublisherInTx(tx, admissionReceipt, params.publisherAuthority)) {
                return { ok: false, error: "forbidden" } as const;
            }
            const repeatsStoredContent = params.decision.kind === 'admit'
                && isDeepStrictEqual(existing.content, params.decision.finalContent);
            const existingEquality = existing.requestEqualityEvidenceV1 == null
                ? undefined
                : StoredPendingRequestEqualityEvidenceV1Schema.safeParse(existing.requestEqualityEvidenceV1);
            // Exact Run admission keeps its transformed envelope on the Pending row until the provider accepts it.
            const rejoiningRunAdmission = existing.targetExecutionRunId !== null && repeatsStoredContent
                && existingEquality?.success === true
                && (existing.content.t === 'encrypted'
                    || readSessionInputAuthority(readPlainMessageMeta(existing.content), 'stored') !== null);
            const repeatsPrimaryContent = existing.targetExecutionRunId === null && repeatsStoredContent;
            const { currentStorageState } = publisher.session;
            const boundSessions = await readExternalLinkedInputAuthority([{ id: sessionId, currentStorageState }], undefined, tx);
            const keptOutsideHome = isSessionTranscriptKeptOutsideHome(currentStorageState, boundSessions.has(sessionId));
            const committedAdmission = repeatsPrimaryContent && !keptOutsideHome
                ? await tx.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId } },
                    select: { contentBytes: true, content: true, inputAdmissionReceipt: true },
                }).then(row => decodeStoredSessionMessage(row)) : null;
            // This is the existing exact admission-rejoin proof, before any
            // domain continuation asks for a current Account preference.
            const settledOriginal = committedAdmission !== null
                && isDeepStrictEqual(committedAdmission.content, existing.content)
                && isSameSessionInputAdmission(readStoredSessionInputAdmissionReceipt(committedAdmission.inputAdmissionReceipt) ?? null, admissionReceipt)
                // Without a message row, what settlement wrote on this entry is that proof.
                || repeatsPrimaryContent && keptOutsideHome && (existing.content.t === "encrypted"
                    // A tag can arrive with the message; only settlement writes the digest of the replaced envelope.
                    ? StoredPendingRequestEqualityEvidenceV1Schema.safeParse(existing.requestEqualityEvidenceV1).data?.kind === "accountEncryptedRequestDigest"
                    : existing.requestEqualityEvidenceV1 != null
                        && readSessionInputAuthority(readPlainMessageMeta(existing.content), 'stored') !== null);
            const followOriginal = admissionReceipt?.followDeliveryV1?.original;
            const withdrawUnstartedInput = params.decision.kind === 'reject' && params.decision.code === 'session_input_cancelled'
                && existing.targetExecutionRunId === null && existing.turnStartWitnessId === null;
            const withdrawAnsweredRequest = withdrawUnstartedInput && followOriginal !== undefined && 'sourceRequests' in followOriginal;
            const withdrawParentRunFollow = withdrawUnstartedInput
                && admissionReceipt?.admittedTarget !== undefined && followOriginal !== undefined && 'terminalEventId' in followOriginal
                && 'sessionId' in followOriginal.source && followOriginal.source.sessionId === sessionId;
            // The current publisher is retiring an exact claim before dispatch. No
            // provider input or autonomous exchange is being admitted in this case.
            const domainValidation: Awaited<ReturnType<typeof validateInputSettlementDomainFactsInTx>> = (rejoiningRunAdmission && (existing.autonomousExchangeRootLocalId !== null || !params.decision.validation?.sourceSession))
                || withdrawParentRunFollow || withdrawAnsweredRequest
                ? { ok: true }
                // Only a receipt carries another person's authorship and permission limit into the turn.
                : !admissionReceipt && params.decision.kind === "admit" && existing.authorAccountId !== actorUserId
                ? { ok: false, holdReason: "session_input_target_unavailable", blockedReason: "author_must_resend",
                    failureCause: projectActionFailureCauseV1(undefined, "session.input.released_author") }
                : await validateInputSettlementDomainFactsInTx({
                    tx,
                    accountId: actorUserId,
                    targetSessionId: sessionId,
                    targetExecutionRunId: existing.targetExecutionRunId,
                    localId,
                    original: existing,
                    ...(settledOriginal ? { settledOriginal: true } : {}),
                    ...(params.decision.kind === "admit" ? { admittingPending: true } : {}),
                    ...(params.decision.validation ? { validation: params.decision.validation } : {}),
                });
            if (!domainValidation.ok && domainValidation.holdReason) {
                const held = { status: 'blocked', reason: domainValidation.blockedReason ?? domainValidation.holdReason } as const;
                const blocked = pendingDeliveryStatusToPersistence(held);
                await tx.sessionPendingMessage.update({
                    where: { sessionId_localId: { sessionId, localId } },
                    data: { status: blocked.status, deliveryState: blocked.deliveryState,
                        deliveryBlockedReason: blocked.deliveryBlockedReason,
                        discardedReason: blocked.discardedReason,
                        ...(domainValidation.exchangeRoot ? {
                            autonomousExchangeRootSessionId: domainValidation.exchangeRoot.sessionId,
                            autonomousExchangeRootLocalId: domainValidation.exchangeRoot.localId,
                            autonomousExchangeCause: 'agent_session',
                        } : {}) },
                });
                if (admissionReceipt?.issuer === 'authenticatedMachine' && admissionReceipt.discussionAddressing) {
                    await markDiscussionReadersChangedInTx({ tx, discussionId: admissionReceipt.discussionAddressing.discussionId });
                }
                const state = await applyPendingSessionStateChange({ tx, sessionId,
                    ...pendingQueueCountChange(existing.targetExecutionRunId, readPendingDeliveryStatus(existing), held) });
                return { ok: true, result: { status: 'held', localId,
                    code: domainValidation.holdReason,
                    ...(domainValidation.failureCause ? { failureCause: domainValidation.failureCause } : {}) }, ...state,
                    recipientCursorsPending: state.recipientCursors,
                    recipientCursorsMessage: [] } as const;
            }
            // Domain validation may update the existing exchange root before this input is settled.
            const progress = existing.replyProgress == null ? null : SessionMessageReplyProgressV1Schema.safeParse(existing.replyProgress);
            const preDispatchRefusal = params.decision.kind === "reject" && isPreDispatchInputRejectionCodeV1(params.decision.code);
            if (preDispatchRefusal && (existing.targetExecutionRunId !== null || existing.turnStartWitnessId !== null)) {
                return { ok: false, error: "conflict" } as const;
            }
            // A current publisher's refusal of the exact claim does not change its original reply intent.
            if (progress && (!progress.success || !usesRetainedHomeReply && (!preDispatchRefusal || assertedReply !== undefined)
                && !matchesSettledReplyAdmission(progress.data, assertedReply, receipt, existing.content, localId))) {
                return { ok: false, error: 'conflict' } as const;
            }
            const predecessorLocalId = existing.predecessorLocalId !== null
                && derivePendingSendAsNewLocalId(sessionId, existing.predecessorLocalId) === localId
                ? existing.predecessorLocalId
                : null;
            if (!progress && assertedReply !== undefined) {
                // The copied envelope can still describe the original wait.
                // Validate that assertion against its archived owner without
                // giving the replacement the original's reply obligation.
                const archived = predecessorLocalId === null ? null : await tx.sessionPendingMessage.findUnique({
                    where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId: predecessorLocalId }, status: "discarded",
                        discardedReason: "resent_as_new", targetExecutionRunId: existing.targetExecutionRunId },
                    select: { replyProgress: true },
                });
                const originalReply = SessionMessageReplyProgressV1Schema.safeParse(archived?.replyProgress);
                if (!originalReply.success || !matchesOriginalReplyAdmission(originalReply.data, assertedReply, existing.content)) {
                    return { ok: false, error: 'conflict' } as const;
                }
            }
            if (!domainValidation.ok && !domainValidation.rejectionCode) {
                return { ok: false, error: "conflict" } as const;
            }
            const decision = !domainValidation.ok && domainValidation.rejectionCode
                ? {
                    kind: "reject" as const,
                    code: domainValidation.rejectionCode,
                    ...(params.decision.validation ? { validation: params.decision.validation } : {}),
                }
                : params.decision;
            // Under the Session lock: the publisher-authority read's own row (its owner is the actor).
            const session = publisher.session;
            const requestContent = existing.content as PrismaJson.SessionPendingMessageContent;
            const requestedAction = PendingRequestedActionV1StoredSchema.safeParse(existing.requestedAction);
            if (!requestedAction.success) return { ok: false, error: "conflict" } as const;

            if (decision.kind === "reject") {
                const state = await rejectQueuedPendingInputInTx({
                    tx,
                    sessionId,
                    localId,
                    existing,
                    code: decision.code,
                    runtimeIssueV1: decision.kind === 'reject' && 'runtimeIssueV1' in decision ? decision.runtimeIssueV1 : undefined,
                });
                if (!state) return { ok: false, error: "conflict" } as const;
                if (withdrawParentRunFollow && admissionReceipt) {
                    await settleSessionFollowInputFromReceiptInTx(tx, { destinationSessionId: sessionId, receipt: admissionReceipt });
                }
                return {
                    ok: true,
                    result: { status: "rejected", code: decision.code },
                    ...state,
                    recipientCursorsPending: state.recipientCursors,
                    recipientCursorsMessage: [],
                } as const;
            }

            const finalContent = decision.finalContent as PrismaJson.SessionMessageContent;
            const publisherEquality = decision.requestEqualityEvidenceV1 === undefined
                ? undefined
                : SessionInputRequestEqualityEvidenceV1Schema.safeParse(decision.requestEqualityEvidenceV1);
            if (publisherEquality !== undefined && (
                !publisherEquality.success
                || publisherEquality.data.kind !== "e2eeTag"
                || finalContent.t !== "encrypted"
                || existing.targetExecutionRunId === null
            )) return { ok: false, error: "conflict" } as const;
            if (existing.targetExecutionRunId !== null && requestContent.t === "encrypted" && !publisherEquality?.success) {
                return { ok: false, error: "conflict" } as const;
            }
            // A message that is claimed again after its admission holds the admitted form, whose tag differs from its request's.
            if (publisherEquality?.success && existingEquality !== undefined && !isDeepStrictEqual(requestContent, finalContent)
                && (!existingEquality.success || !isDeepStrictEqual(publisherEquality.data, existingEquality.data))) {
                return { ok: false, error: "conflict" } as const;
            }
            if (existing.targetExecutionRunId === null && isDeepStrictEqual(requestContent, finalContent)) {
                // Admission may have committed while its ACK was lost. Only the
                // exact committed admission can rejoin without admitting again.
                if (settledOriginal) {
                    if (admissionReceipt?.followDeliveryV1?.delivery === 'wake'
                        && (isRunFollowOriginalV1(admissionReceipt.followDeliveryV1.original)
                            || existing.turnStartWitnessId === null && existing.autonomousExchangeRootLocalId === null)
                        && domainValidation.ok && domainValidation.exchangeRoot && !await bindAutonomousExchangeInputRootInTx(tx, {
                            sessionId, localId, receipt: admissionReceipt, root: domainValidation.exchangeRoot,
                            cause: domainValidation.exchangeCause,
                            ...(domainValidation.exchangeRootState ? { state: domainValidation.exchangeRootState } : {}),
                        })) return { ok: false, error: 'conflict' } as const;
                    const state = await readCurrentPendingMutationState(tx, sessionId);
                    return { ok: true, result: { status: "alreadyAccepted", localId }, ...state, recipientCursorsPending: [], recipientCursorsMessage: [] } as const;
                }
            }
            if (existing.targetExecutionRunId !== null && existingEquality !== undefined && repeatsStoredContent) {
                if (!rejoiningRunAdmission) return { ok: false, error: "conflict" } as const;
                const state = await readCurrentPendingMutationState(tx, sessionId);
                return { ok: true, result: { status: "alreadyAccepted", localId }, ...state, recipientCursorsPending: [], recipientCursorsMessage: [] } as const;
            }
            const requestMeta = readPlainMessageMeta(requestContent);
            // Legacy main input has no protected request to replace. Commit its
            // exact original before delivery; Pending still owns provider custody.
            const unchangedLegacyInput = existing.targetExecutionRunId === null
                && isDeepStrictEqual(requestContent, finalContent)
                && !Object.hasOwn(requestMeta ?? {}, SESSION_INPUT_REQUEST_META_KEY)
                && !Object.hasOwn(requestMeta ?? {}, SESSION_INPUT_AUTHORITY_META_KEY);
            // For a plaintext resend of already-settled content, only the
            // predecessor's committed envelope can vouch for copied authority.
            const settledPredecessor = predecessorLocalId !== null && requestContent.t === "plain"
                && Object.hasOwn(requestMeta ?? {}, SESSION_INPUT_AUTHORITY_META_KEY)
                && isDeepStrictEqual(requestContent, finalContent)
                ? await tx.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId: predecessorLocalId },
                        targetExecutionRunId: existing.targetExecutionRunId },
                    select: { contentBytes: true, content: true, inputAdmissionReceipt: true },
                }).then(row => decodeStoredSessionMessage(row)) ?? (keptOutsideHome ? await tx.sessionPendingMessage.findUnique({
                    where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId: predecessorLocalId },
                        targetExecutionRunId: existing.targetExecutionRunId },
                    select: { content: true, inputAdmissionReceipt: true },
                }) : null)
                : null;
            const unchangedResendAuthority = admissionReceipt !== null && settledPredecessor !== null
                && isDeepStrictEqual(settledPredecessor.content, requestContent)
                && isSameSessionInputAdmission(readStoredSessionInputAdmissionReceipt(settledPredecessor.inputAdmissionReceipt) ?? null, admissionReceipt);
            if (
                requestContent.t !== finalContent.t
                || requestContent.t === "plain"
                    && !unchangedLegacyInput
                    && !unchangedResendAuthority
                    && (!admissionReceipt || !isExactPlainRequestToAuthorityReplacement({
                        requestContent,
                        finalContent,
                        inputAdmissionReceipt: admissionReceipt,
                        admittedWorkflowInvocation: 'kind' in params.publisherAuthority
                            ? readHomeCloudPendingRequester(existing.requesterBootstrap)?.workflowInvocation : undefined,
                    }))
            ) return { ok: false, error: "conflict" } as const;
            const accountEncryptedRequestDigest = existingEquality === undefined
                && admissionReceipt?.issuer === "authenticatedAccount"
                && requestContent.t === "encrypted" && finalContent.t === "encrypted"
                && requestContent.c !== finalContent.c
                ? deriveAccountEncryptedRequestDigest({ content: requestContent, requestedAction: requestedAction.data })
                : undefined;
            const settledReceipt = admissionReceipt && domainValidation.ok && domainValidation.askedByAnotherPerson
                ? { ...admissionReceipt, followSetByAnotherPerson: true as const } : admissionReceipt;
            if (existing.targetExecutionRunId !== null) {
                if (hasConflictingPendingRunRecipient(finalContent, existing.targetExecutionRunId)) {
                    return { ok: false, error: "conflict" } as const;
                }
                const equality = requestContent.t === "plain"
                    ? derivePlainRequestEqualityEvidence({ content: requestContent, requestedAction: requestedAction.data })
                    : accountEncryptedRequestDigest ?? publisherEquality?.data;
                if (!equality) return { ok: false, error: "conflict" } as const;
                await tx.sessionPendingMessage.update({
                    where: { sessionId_localId: { sessionId, localId }, targetExecutionRunId: existing.targetExecutionRunId, deliveryState: "delivering" },
                    // Preparing a Run claim can change the envelope without changing its delivery revision.
                    data: { content: finalContent, usageTimingV1: decision.usageTimingV1 ?? getActivePrismaRuntime().DbNull,
                        requestEqualityEvidenceV1: equality, updatedAt: existing.updatedAt,
                        ...(settledReceipt && settledReceipt !== admissionReceipt ? { inputAdmissionReceipt: settledReceipt } : {}),
                        ...(domainValidation.ok && domainValidation.exchangeCause
                            ? { autonomousExchangeCause: domainValidation.exchangeCause } : {}),
                        ...(domainValidation.ok && domainValidation.exchangeRoot ? {
                            autonomousExchangeRootSessionId: domainValidation.exchangeRoot.sessionId,
                            autonomousExchangeRootLocalId: domainValidation.exchangeRoot.localId,
                            ...(domainValidation.exchangeRootState ? { autonomousExchangeState: domainValidation.exchangeRootState } : {}),
                        } : {}),
                    },
                });
                const state = await applyPendingSessionStateChange({ tx, sessionId });
                return { ok: true, result: { status: "accepted", localId }, ...state, recipientCursorsPending: state.recipientCursors, recipientCursorsMessage: [] } as const;
            }
            const policy = readEncryptionFeatureEnv(process.env);
            const sessionEncryptionMode = session.encryptionMode === "plain" ? "plain" : "e2ee";
            if (existingEquality !== undefined && !existingEquality.success) return { ok: false, error: "conflict" } as const;
            const retainedEquality = existingEquality?.data ?? accountEncryptedRequestDigest;
            const committed = await createSessionMessageFromPending(tx, {
                sessionId,
                sessionEncryptionMode,
                storagePolicy: policy.storagePolicy,
                localId,
                targetExecutionRunId: existing.targetExecutionRunId,
                executionStorage: { currentStorageState, keptOutsideHome },
                requestContentForEquality: requestContent,
                content: finalContent,
                usageTimingV1: decision.usageTimingV1,
                messageRole: "user",
                pendingRequestedAction: requestedAction.data,
                ...(settledReceipt ? { inputAdmissionReceipt: settledReceipt } : {}),
                ...(retainedEquality ? { requestEqualityEvidenceV1: retainedEquality } : {}),
            });
            if (!committed.ok) return { ok: false, error: "conflict" } as const;
            if (domainValidation.ok && domainValidation.exchangeCause && !domainValidation.exchangeRoot) {
                if (committed.message) await tx.sessionMessage.update({
                    where: { sessionId_localId: { sessionId, localId } },
                    data: { autonomousExchangeCause: domainValidation.exchangeCause },
                });
                await tx.sessionPendingMessage.update({
                    where: { sessionId_localId: { sessionId, localId } },
                    data: { autonomousExchangeCause: domainValidation.exchangeCause },
                });
            }
            if (domainValidation.ok && !domainValidation.exchangeRoot
                && !domainValidation.exchangeCause && !params.decision.validation?.automation && !admissionReceipt?.followDeliveryV1
                && params.decision.validation?.autonomousCheckIn
                && admissionReceipt?.issuer === 'authenticatedAccount'
                && admissionReceipt.actorAccountId === actorUserId) {
                const state = createAutonomousExchangeStateV1(
                    params.decision.validation.autonomousCheckIn.afterTurns);
                if (committed.message) await tx.sessionMessage.update({ where: { sessionId_localId: { sessionId, localId } },
                    data: { autonomousExchangeState: state } });
                await tx.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId, localId } },
                    data: { autonomousExchangeState: state } });
            }
            if (domainValidation.ok && domainValidation.exchangeRoot) {
                if (!admissionReceipt || !await bindAutonomousExchangeInputRootInTx(tx, { sessionId, localId, receipt: admissionReceipt,
                    root: domainValidation.exchangeRoot,
                    cause: domainValidation.exchangeCause,
                    ...(domainValidation.exchangeRootState ? { state: domainValidation.exchangeRootState } : {}),
                })) return { ok: false, error: 'conflict' } as const;
            }
            const readyProjection = committed.didWrite
                ? await updateSessionMessageActivityProjection(tx, {
                    sessionId,
                    created: committed.message,
                    trustedSessionEventType: resolveReadyProjectionEventType({
                        actorUserId,
                        sessionOwnerId: session.accountId,
                        content: finalContent,
                    }),
                })
                : undefined;
            // Host admission is not provider acceptance. Keep the frozen claim
            // with its settled envelope so an ACK loss rejoins it and a provider
            // rejection can block it. Exact provider settlement owns retirement.
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId, localId } },
                data: {
                    content: finalContent,
                    ...(settledReceipt && settledReceipt !== admissionReceipt ? { inputAdmissionReceipt: settledReceipt } : {}),
                    ...(requestContent.t === "plain" ? {
                        requestEqualityEvidenceV1: derivePlainRequestEqualityEvidence({ content: requestContent, requestedAction: requestedAction.data }),
                    } : accountEncryptedRequestDigest ? { requestEqualityEvidenceV1: accountEncryptedRequestDigest } : {}),
                },
            });
            if (!committed.message) {
                const state = await applyPendingSessionStateChange({ tx, sessionId, meaningfulActivityAt: new Date() });
                return { ok: true, result: { status: "accepted", localId }, ...state,
                    recipientCursorsPending: state.recipientCursors, recipientCursorsMessage: [] } as const;
            }
            const state = await applyPendingSessionStateChange({
                tx,
                sessionId,
                meaningfulActivityAt: committed.didWrite ? committed.message.createdAt : undefined,
            });
            const recipientCursorsMessage = committed.didWrite || committed.didUpdate
                ? await markSessionProjectionRecipientsChanged({
                    tx,
                    sessionId,
                    hint: { lastMessageSeq: committed.message.seq, lastMessageId: committed.message.id },
                    memoryLocalityChanged: false,
                    // Pending admission publishes the committed message to each Session audience.
                    sessionAudienceReceivesUpdate: true,
                })
                : [];
            return {
                ok: true,
                result: { status: "accepted", localId },
                ...state,
                recipientCursorsPending: state.recipientCursors,
                recipientCursorsMessage,
                message: committed.message,
                ...(readyProjection ? { readyProjection } : {}),
            } as const;
        }));
        return settled.ok && target.executionRunId ? { ...settled, executionRunId: target.executionRunId } : settled;
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type UpdatePendingMessageResult =
    | { ok: false; error: 'broker-admission-refused'; failure: ActionExecuteFailure }
    | { ok: true; localId: string; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; meaningfulActivityAt?: Date }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "local-id-conflict" | "pending-mutation-conflict" | "delivery-settlement-conflict" | "internal"; code?: EncryptionPolicyRejectionCode | SessionInputPermissionModesDisjointError["code"] | "session_access_forbidden" };

export type UpdatePendingRequestedActionResult =
    | {
        ok: true;
        didUpdate: boolean;
        requestedAction: PendingRequestedActionV1;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursors: RecipientCursor[];
        activationTarget?: PendingActivationTarget;
        resetStartWakeTarget?: PendingResetStartWakeTarget;
        homeWakePlacement?: HomeSessionRuntimePlacement;
      }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "already-sent" | "action-conflict" | "reset-start-unsupported" | "internal" }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number }
    | typeof pendingBrokerSignerUnavailable;

function isPendingReconnectIssue(code: string | undefined): boolean {
    return code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
        || code === TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1;
}

export async function updatePendingRequestedAction(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    requestedAction: PendingRequestedActionV1;
    expectedRequestedAction?: PendingRequestedActionV1;
    /** Verified installed Machine socket identity; never accepted from an HTTP body. */
    automaticResetReleaseTarget?: Readonly<{ machineId: string; installationId: string }>;
    resumeWhenAvailable?: boolean;
    expectedQuotaRefusalAtMs?: number;
    authentication: SessionAccessAuthentication;
    /** Internal result of Broker retry admission, never read from a Pending PATCH. */
    admittedBrokerStartRetry?: Readonly<{ requester: HomeCloudRequester; previousOperationId: string }>;
}>): Promise<UpdatePendingRequestedActionResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    if (targetExecutionRunId !== null && params.resumeWhenAvailable !== undefined) {
        return { ok: false, error: "invalid-params" };
    }
    const localId = readPendingLocalId(params.localId) ?? "";
    const requestedActionResult = PendingMessageRequestedActionV1Schema.safeParse(params.requestedAction);
    const expectedActionResult = params.expectedRequestedAction === undefined ? undefined
        : PendingMessageRequestedActionV1Schema.safeParse(params.expectedRequestedAction);
    if (!actorUserId || !sessionId || !localId || !requestedActionResult.success) {
        return { ok: false, error: "invalid-params" };
    }
    if (expectedActionResult && !expectedActionResult.success) return { ok: false, error: "invalid-params" };
    if (requestedActionResult.data.kind === "reset_start"
        && (targetExecutionRunId !== null || params.resumeWhenAvailable !== undefined)) {
        return { ok: false, error: "invalid-params" };
    }
    if (params.automaticResetReleaseTarget && (targetExecutionRunId !== null || requestedActionResult.data.kind !== "enqueue"
        || !expectedActionResult?.success || expectedActionResult.data.kind !== "reset_start")) {
        return { ok: false, error: "invalid-params" };
    }
    if (params.expectedQuotaRefusalAtMs !== undefined
        && (targetExecutionRunId !== null || requestedActionResult.data.kind !== "enqueue"
            || params.resumeWhenAvailable === true || params.automaticResetReleaseTarget)) {
        return { ok: false, error: "invalid-params" };
    }
    const requestsHomeWake = targetExecutionRunId === null
        && (requestedActionResult.data.kind === "send_now" || requestedActionResult.data.kind === "steer_now");
    const accessDecision = params.automaticResetReleaseTarget ? undefined : await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
        ...(requestsHomeWake ? { routing: "placement" as const } : {}),
    });
    if (accessDecision) {
        if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
        if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };
    }

    const routing = accessDecision?.routingSession;
    const placement = routing?.placement
        ? readStoredCommittedSessionInputMachineTarget({ ...routing, ...routing.placement }) : undefined;

    try {
        // Freeze the request's observed revision before transaction acquisition. `inTx` may
        // replay its callback after a serialization/SQLite conflict; rereading inside that
        // callback would silently reinterpret a stale writer as a fresh/idempotent writer.
        const existing = await db.sessionPendingMessage.findUnique({
            where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
            select: {
                status: true,
                deliveryState: true,
                deliveryBlockedReason: true,
                discardedReason: true,
                deliveryFailure: true,
                requesterBootstrap: true,
                targetExecutionRunId: true,
                providerAction: true,
                requestedAction: true,
                inputAdmissionReceipt: true,
                content: true,
                requestEqualityEvidenceV1: true,
                updatedAt: true,
                messageRole: true,
                authorAccountId: true,
            },
        });
        if (!existing) {
            // Provider settlement retires Pending but retains the exact accepted
            // input in the transcript. A stale confirmation must not infer
            // delivery from absence, manual handling, or another recipient.
            const committed = !params.automaticResetReleaseTarget
                ? await db.sessionMessage.findFirst({
                    where: { sessionId, localId, targetExecutionRunId, messageRole: "user" },
                    select: { deliveryResolution: true },
                })
                : null;
            return { ok: false, error: readStoredSessionMessageDeliveryResolutionV1(committed?.deliveryResolution)?.kind === "provider_accepted"
                ? "already-sent" : "not-found" } as const;
        }
        if (isPendingDeliveryRetainedResolutionV1(existing)) return { ok: false,
            error: existing.discardedReason === "provider_accepted" ? "already-sent" : "not-found" } as const;
        const signedStart = readHomeCloudPendingRequester(existing.requesterBootstrap)?.brokerJob?.press.request;
        const changesDispatch = requestedActionResult.data.kind === "send_now" || requestedActionResult.data.kind === "steer_now";
        const retry = params.admittedBrokerStartRetry;
        if (retry && signedStart?.operationId !== retry.previousOperationId) {
            return { ok: false, error: "action-conflict" } as const;
        }
        if (changesDispatch && signedStart?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && !retry) {
            return pendingBrokerSignerUnavailable;
        }
        const currentActionResult = PendingRequestedActionV1StoredSchema.safeParse(
            existing.requestedAction ?? { v: 1, kind: "enqueue" },
        );
        if (!currentActionResult.success) return { ok: false, error: "invalid-params" } as const;
        const currentAction = currentActionResult.data;
        if (expectedActionResult?.success && !isDeepStrictEqual(expectedActionResult.data, currentAction)) {
            return { ok: false, error: "action-conflict" } as const;
        }
        if (currentAction.kind === "reset_start" && requestedActionResult.data.kind !== "reset_start"
            && !params.automaticResetReleaseTarget) return { ok: false, error: "action-conflict" } as const;
        const canReplaceQueued = existing.status === "queued" && existing.deliveryState === null;
        const canReplaceBlocked = existing.status === "queued"
            && existing.deliveryState === "blocked"
            && (retry !== undefined || !isPendingDeliveryProviderEffectPossibleV1(normalizePendingDeliveryStatusV1({
                status: existing.status,
                deliveryState: existing.deliveryState,
                deliveryBlockedReason: existing.deliveryBlockedReason,
            })));
        let matchedRefusal: SessionRuntimeIssueV1 | undefined;
        if (params.expectedQuotaRefusalAtMs !== undefined) {
            const issue = SessionRuntimeIssueV1Schema.safeParse(existing.deliveryFailure).data;
            const startupSignIn = isPendingStartSignInRefusal(issue);
            const alreadyKeptAfterSignIn = params.resumeWhenAvailable === false
                && existing.status === "queued" && existing.deliveryState === "blocked"
                && existing.deliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                && issue?.code === INPUT_STOPPED_BEFORE_READ
                && issue.occurredAt === params.expectedQuotaRefusalAtMs;
            if (existing.authorAccountId !== actorUserId
                && (startupSignIn || alreadyKeptAfterSignIn
                    || accessDecision?.access.level !== "owner" || asksWithLimitedAccess(params.authentication))) {
                return { ok: false, error: "forbidden" } as const;
            }
            // The original input can already be queued or delivering when the
            // daemon retries after losing the release response. Acknowledge it
            // without resetting its delivery or reopening its reply again.
            if (currentAction.kind === "enqueue" && (canReplaceQueued || alreadyKeptAfterSignIn
                || (existing.status === "queued" && existing.deliveryState === "delivering"))) {
                const session = await db.session.findUnique({
                    where: { id: sessionId },
                    select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                });
                if (!session) return { ok: false, error: "not-found" } as const;
                return { ok: true, didUpdate: false, requestedAction: currentAction, ...session, recipientCursors: [] } as const;
            }
            const matchesRefusal = issue && (issue.source === "usage_limit"
                ? currentAction.kind === "enqueue"
                : (currentAction.kind === "enqueue" || currentAction.kind === "send_now")
                    && isSessionCredentialRefusal(issue)
                    && (issue.code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
                        ? accessDecision?.access.level === "owner" && !asksWithLimitedAccess(params.authentication)
                        : issue.code !== TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1));
            const matchesStartSignIn = startupSignIn
                && existing.deliveryBlockedReason === "runtime_config_blocked"
                && existing.messageRole === "user" && existing.providerAction === null;
            if (params.resumeWhenAvailable === false && !matchesStartSignIn) {
                return { ok: false, error: "invalid-params" } as const;
            }
            if (!canReplaceBlocked || !issue
                || (!matchesStartSignIn
                    && !(matchesRefusal && existing.deliveryBlockedReason === "provider_rejected_before_acceptance"))
                || issue.code === INPUT_STOPPED_BEFORE_READ
                || issue.occurredAt !== params.expectedQuotaRefusalAtMs) {
                return { ok: false, error: "action-conflict" } as const;
            }
            matchedRefusal = issue;
        }
        if (!canReplaceQueued && !canReplaceBlocked) {
            return { ok: false, error: "action-conflict" } as const;
        }
        const frozenWhere = {
            sessionId,
            localId,
            targetExecutionRunId,
            status: "queued" as const,
            deliveryState: canReplaceBlocked ? "blocked" as const : null,
            deliveryBlockedReason: existing.deliveryBlockedReason,
            providerAction: existing.providerAction,
            updatedAt: existing.updatedAt,
            ...(existing.requestedAction === null
                ? {}
                : { requestedAction: { equals: existing.requestedAction } }),
        };
        const nextUpdatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
        // A Home row that already carries its settled authority content keeps the
        // exact equality evidence admitted with that original input. Changing
        // how the provider retries it cannot mint a different input identity.
        const preserveRequestEqualityEvidence = targetExecutionRunId === null
            && readSessionInputAuthority(readPlainMessageMeta(existing.content as SessionStoredMessageContent), 'stored') !== null
            && StoredPendingRequestEqualityEvidenceV1Schema.safeParse(existing.requestEqualityEvidenceV1).success;

        const result = await inTx(async (tx) => pendingPublicationResult<UpdatePendingRequestedActionResult>(async () => {
            const controllerAccountIds = await readPendingActivationControllerAccountIdsInTx(
                tx, readStoredSessionInputAdmissionReceipt(existing.inputAdmissionReceipt)?.admittedTarget?.machineId,
            );
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId], controllerAccountIds);
            const requested = requestedActionResult.data;
            // A visitor, or a token with its own models or permission modes, has the owner's access, and a computer that releases a reset asks for nobody.
            const askedWithLimitedAccess = asksWithLimitedAccess(params.authentication);
            const askedByOwner = accessDecision?.access.level === "owner" && !askedWithLimitedAccess;
            const resetTarget = requested.kind === "reset_start" || params.automaticResetReleaseTarget
                ? await readCurrentPendingResetStartTargetInTx(tx, sessionId, existing,
                    params.automaticResetReleaseTarget ? undefined : actorUserId,
                    requested.kind === "reset_start" ? requested.reset : undefined)
                : null;
            if (requested.kind === "reset_start" || params.automaticResetReleaseTarget) {
                if (!resetTarget
                    || params.automaticResetReleaseTarget && (resetTarget.machineId !== params.automaticResetReleaseTarget.machineId
                        || resetTarget.installationId !== params.automaticResetReleaseTarget.installationId)) {
                    return { ok: false, error: "reset-start-unsupported" } as const;
                }
                if (requested.kind === 'reset_start' && (currentAction.kind !== 'reset_start' || !isDeepStrictEqual(requested.reset, currentAction.reset))
                    && !await admitPendingResetWitness(actorUserId, requested.reset, tx)) {
                    return { ok: false, error: 'invalid-params' } as const;
                }
                if (params.automaticResetReleaseTarget) {
                    // The installed custodian releases an already admitted requester input;
                    // it does not gain requester Account or arbitrary Session authority.
                    const custodian = await tx.machine.findFirst({ where: { id: resetTarget.machineId,
                        accountId: actorUserId, installationId: resetTarget.installationId }, select: { id: true } });
                    if (!custodian) return { ok: false, error: "reset-start-unsupported" } as const;
                }
            }
            // A released reset starts the Session for its owner, who set the hold, whoever's computer releases it.
            const activationAccess = accessDecision?.access
                ?? (resetTarget && { accountId: resetTarget.accountId, sessionId, level: "owner" as const });
            const releasesSignedOutStart = isPendingStartSignInRefusal(matchedRefusal);
            const resumeWhenAvailable = releasesSignedOutStart ? (params.resumeWhenAvailable ?? true) : params.resumeWhenAvailable;
            const stoppedRefusal = releasesSignedOutStart && resumeWhenAvailable === false && requested.kind === "enqueue"
                ? matchedRefusal : undefined;
            const shouldArmActivation = targetExecutionRunId === null && shouldArmPendingActivationAuthorization({
                requestedAction: requested, resumeWhenAvailable,
            });
            if (!retry && !canReplaceBlocked && existing.providerAction === null && isDeepStrictEqual(currentAction, requestedActionResult.data)) {
                const retained = await tx.sessionPendingMessage.count({ where: frozenWhere });
                if (retained !== 1) {
                    return { ok: false, error: "action-conflict" } as const;
                }
                const session = await reconcileSessionPendingQueueStateInTx(tx, sessionId);
                const activationTarget = shouldArmActivation && activationAccess
                    ? await armPendingActivationAuthorizationInTx({
                        tx,
                        sessionId,
                        requestId: localId,
                        currentAccess: activationAccess,
                        askedByOwner, askedWithLimitedAccess,
                        verifiedPresentAccountCredential: params.authentication.verifiedPresentAccountCredential,
                        ...(params.resumeWhenAvailable === true ? { resumeWhenAvailable: true as const } : {}),
                    })
                    : undefined;
                const didClearActivation = targetExecutionRunId === null && params.resumeWhenAvailable === false
                    && await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
                if (activationTarget || didClearActivation) {
                    const state = await applyPendingSessionStateChange({ tx, sessionId, activationTarget });
                    return {
                        ok: true,
                        didUpdate: true,
                        requestedAction: currentAction,
                        ...(activationTarget ? { activationTarget } : {}),
                        ...state,
                    } as const;
                }
                const recipientCursors = session.didRepair
                    ? await markPendingStateChangedRecipients({
                        tx,
                        sessionId,
                        pendingCount: session.pendingCount,
                        pendingBlockedCount: session.pendingBlockedCount,
                        pendingVersion: session.pendingVersion,
                    })
                    : [];
                return {
                    ok: true,
                    didUpdate: false,
                    requestedAction: currentAction,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    pendingVersion: session.pendingVersion,
                    recipientCursors,
                } as const;
            }
            const updatedCount = (await tx.sessionPendingMessage.updateMany({
                where: frozenWhere,
                data: {
                    ...pendingRequestedActionReplacementData(
                        requestedActionResult.data,
                        nextUpdatedAt,
                        preserveRequestEqualityEvidence,
                        retry !== undefined || (matchedRefusal
                            ? wasRefusedInputSentAgain(existing.requestedAction)
                            : isRefusedInputSentAgainByPerson(existing, params.authentication)),
                    ),
                    // Sign-in clears the startup refusal. The existing per-input Stop hold
                    // keeps this input out of automatic delivery, even after a later Send.
                    ...(stoppedRefusal ? {
                        deliveryState: "blocked",
                        deliveryBlockedReason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
                        deliveryFailure: {
                            v: 1, scope: "primary_session", status: "failed", source: "agent_session_error",
                            code: INPUT_STOPPED_BEFORE_READ, occurredAt: stoppedRefusal.occurredAt,
                        } satisfies SessionRuntimeIssueV1,
                    } : {}),
                    // A later Send now that already waited can use the retained refusal and
                    // this release's updatedAt to preserve the interrupted input's queue place.
                    ...(targetExecutionRunId === null && isSessionCredentialRefusal(matchedRefusal)
                        ? { deliveryFailure: existing.deliveryFailure ?? getActivePrismaRuntime().DbNull } : {}),
                    ...(retry ? {
                        requesterBootstrap: storeHomeCloudPendingRequester(retry.requester),
                        deliveryFailure: existing.deliveryFailure ?? getActivePrismaRuntime().DbNull,
                    } : {}),
                },
            })).count;
            if (updatedCount !== 1) {
                return { ok: false, error: "action-conflict" } as const;
            }
            if (matchedRefusal) await reopenUnacceptedSessionInputReplyAfterRefusalInTx(tx, sessionId, localId, matchedRefusal);
            const activationTarget = shouldArmActivation && activationAccess
                ? await armPendingActivationAuthorizationInTx({
                    tx,
                    sessionId,
                    requestId: localId,
                    currentAccess: activationAccess,
                    askedByOwner: askedByOwner && !releasesSignedOutStart, askedWithLimitedAccess,
                    verifiedPresentAccountCredential: params.authentication.verifiedPresentAccountCredential,
                    ...(resumeWhenAvailable === true ? { resumeWhenAvailable: true as const } : {}),
                })
                : undefined;
            if (targetExecutionRunId === null && !shouldArmActivation) {
                await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
            }
            const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(tx, {
                sessionId,
                targetExecutionRunId: null,
            });
            const session = await tx.session.update({
                where: { id: sessionId },
                data: { pendingCount, pendingBlockedCount, pendingVersion: { increment: 1 } },
                select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
            });
            const recipientCursors = await markPendingStateChangedRecipients({
                tx,
                sessionId,
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion,
                activationTarget,
            });
            return {
                ok: true,
                didUpdate: true,
                requestedAction: requestedActionResult.data,
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion,
                recipientCursors,
                ...(activationTarget ? { activationTarget } : {}),
                ...(requested.kind === 'reset_start' && resetTarget ? { resetStartWakeTarget: resetTarget } : {}),
            } as const;
        }));
        return result.ok && placement && 'kind' in placement ? { ...result, homeWakePlacement: placement } : result;
    } catch (error) {
        reportPendingOperationError({ operation: "requested-action", sessionId, localId, error }, "pending requested action failed");
        if (isTransactionStorageError(error)) {
            return { ok: false, error: "transaction-unavailable", retryAfterMs: PENDING_TRANSACTION_RETRY_AFTER_MS };
        }
        return { ok: false, error: "internal" };
    }
}

const pendingBrokerSignerUnavailable = {
    ok: false, error: 'broker-admission-refused',
    failure: { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' },
} as const;

export async function updatePendingMessage(params: {
    brokerPress?: SignedBrokerPressV1;
    sessionSelection?: AgentSessionSelectionV1;
    usageTimingV1?: UsageTimingBoundsV1 | null;
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    /**
     * A daemon-prepared changed attachment snapshot needs a new admission
     * identity. Rotate the existing row in this transaction so its queue
     * position and durable row id remain unchanged.
     */
    replacementLocalId?: string;
    /**
     * Canonical admitted payload digest for the one response-loss rejoin
     * associated with replacementLocalId. This is not a Message identity.
     */
    replacementMutationFingerprint?: string;
    messageRole?: unknown;
    authentication: SessionAccessAuthentication;
} & (
    | Readonly<{ ciphertext: string; content?: never }>
    | Readonly<{ content: PrismaJson.SessionPendingMessageContent; ciphertext?: never }>
)): Promise<UpdatePendingMessageResult> {
    const directTokenInput = params.authentication.apiTokenGrant !== undefined;
    if (directTokenInput && params.messageRole !== undefined && params.messageRole !== null && params.messageRole !== "user") {
        return { ok: false, error: "invalid-params" };
    }
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";
    const replacementLocalId = typeof params.replacementLocalId === "undefined"
        ? null
        : readPendingLocalId(params.replacementLocalId);
    const replacementMutationFingerprint = typeof params.replacementMutationFingerprint === "undefined"
        ? null
        : PendingMessageMutationFingerprintV1Schema.safeParse(params.replacementMutationFingerprint);
    const replacementMutationFingerprintValue = replacementMutationFingerprint?.success
        ? replacementMutationFingerprint.data
        : null;
    const ciphertext = "ciphertext" in params && typeof params.ciphertext === "string" ? params.ciphertext : "";
    const rawContent =
        "content" in params ? params.content : ciphertext ? ({ t: "encrypted", c: ciphertext } satisfies PrismaJson.SessionPendingMessageContent) : null;

    const requestsReplacement = params.replacementLocalId !== undefined || params.replacementMutationFingerprint !== undefined;
    if (
        !actorUserId
        || !sessionId
        || !localId
        || isSessionReactionWakeLocalIdV1(localId)
        || !rawContent
        || requestsReplacement
            && (
                !replacementLocalId
                || replacementLocalId === localId
                || isSessionReactionWakeLocalIdV1(replacementLocalId)
                || replacementMutationFingerprintValue === null
            )
    ) {
        return { ok: false, error: "invalid-params" };
    }
    if (rawContent.t === "encrypted" && (!rawContent.c || typeof rawContent.c !== "string")) return { ok: false, error: "invalid-params" };
    if (rawContent.t === "plain" && !("v" in rawContent)) return { ok: false, error: "invalid-params" };
    const content = normalizeSessionMessageContentForStorage(rawContent);
    if (!content) return { ok: false, error: "invalid-params" };
    if (targetExecutionRunId !== null && content.t === "plain") {
        const recipient = readParticipantRecipientRoutingIdentityV1(readPlainMessageMeta(content));
        if (recipient?.kind !== "execution_run" || recipient.runId !== targetExecutionRunId) {
            return { ok: false, error: "invalid-params" };
        }
    }

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return projectPendingInputAccessFailure(accessDecision.status);

    if (params.sessionSelection && !params.brokerPress) return pendingBrokerSignerUnavailable;
    let brokerSendAdmission: PrivateBrokerSendAdmission | undefined;
    if (params.brokerPress) {
        const message = content.t === 'plain' ? coerceSessionUserPromptV1(content.v)?.text : undefined;
        const rawPictures = readPlainMessageMeta(content)?.[HOME_PICTURE_UPLOAD_IDS_META_KEY];
        const pictures = rawPictures === undefined ? undefined : HomePictureUploadIdsV1Schema.safeParse(rawPictures);
        if (message === undefined || (!message.trim() && !pictures?.data?.length) || pictures?.success === false
            || requestsReplacement || targetExecutionRunId !== null) {
            return { ok: false, error: 'invalid-params' };
        }
        const requester: HomeCloudRequester = {
            accountId: actorUserId, requestId: randomUUID(), authentication: params.authentication,
            brokerJob: { press: params.brokerPress, input: { sessionId, localId, message,
                ...(pictures?.success ? { homePictureUploadIds: pictures.data } : {}),
                ...(params.sessionSelection ? { sessionSelection: params.sessionSelection } : {}) } },
        };
        const target = await readRetainedHomeCloudAction({
            sessionId, requester, operation: { kind: 'send', readOwnerMetadata: true },
        });
        if (target.kind !== 'queue') return pendingBrokerSignerUnavailable;
        const startOperationId = target.sendMetadata?.runtime?.cloudBrokerStartOperationId;
        if (!startOperationId) return pendingBrokerSignerUnavailable;
        const result = await admitHomeCloudBrokerSend({ requester, placement: target.placement, startOperationId });
        if (!result.ok) return { ok: false, error: 'broker-admission-refused', failure: result };
        brokerSendAdmission = result.result;
    }

    try {
        return await inTx(async (tx) => pendingPublicationResult<UpdatePendingMessageResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const session = await tx.session.findUnique({
                where: { id: sessionId },
                select: {
                    accountId: true,
                    encryptionMode: true,
                    pendingCount: true,
                    pendingBlockedCount: true,
                    pendingVersion: true,
                },
            });
            if (!session) return { ok: false, error: "session-not-found" } as const;

            const sessionEncryptionMode: "e2ee" | "plain" = session.encryptionMode === "plain" ? "plain" : "e2ee";
            const messageRole = resolveSessionMessageRole({
                content,
                suppliedRole: readSuppliedMessageRole({ actorAccountId: actorUserId, ownerAccountId: session.accountId,
                    withApiToken: directTokenInput, content, messageRole: params.messageRole, waitsToBeSent: true }),
                telemetry: {
                    sessionId,
                    storageMode: sessionEncryptionMode,
                    source: "pending-message",
                },
            }).messageRole;
            if (directTokenInput && messageRole !== "user") return { ok: false, error: "invalid-params" } as const;
            const writeKind: SessionStoredContentKind = content.t === "plain" ? "plain" : "encrypted";
            const policy = readEncryptionFeatureEnv(process.env);
            if (!isStoredContentKindAllowedForSessionByStoragePolicy(policy.storagePolicy, sessionEncryptionMode, writeKind)) {
                return {
                    ok: false,
                    error: "invalid-params",
                    code: resolveEncryptionWriteRejectionCode({
                        storagePolicy: policy.storagePolicy,
                        sessionEncryptionMode,
                        writeKind,
                    }),
                } as const;
            }

            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                select: {
                    id: true,
                    content: true,
                    status: true,
                    deliveryState: true,
                    deliveryBlockedReason: true,
                    providerAction: true,
                    discardedReason: true,
                    inputAdmissionReceipt: true,
                    replyProgress: true,
                    requesterBootstrap: true,
                },
            });
            if (!existing || isPendingDeliveryRetainedResolutionV1(existing)) {
                if (!replacementLocalId || replacementMutationFingerprintValue === null) {
                    return { ok: false, error: "not-found" } as const;
                }
                const replayed = await tx.sessionPendingMessage.findUnique({
                    where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId: replacementLocalId }, targetExecutionRunId },
                    select: {
                        status: true,
                        deliveryState: true,
                        deliveryBlockedReason: true,
                        predecessorLocalId: true,
                        replacementMutationFingerprint: true,
                    },
                });
                if (
                    !replayed
                    || isOrdinaryPendingMutationFenced(replayed)
                    || replayed.predecessorLocalId !== localId
                    || replayed.replacementMutationFingerprint !== replacementMutationFingerprintValue
                ) {
                    return { ok: false, error: "pending-mutation-conflict" } as const;
                }
                return {
                    ok: true,
                    localId: replacementLocalId,
                    pendingVersion: session.pendingVersion ?? 0,
                    pendingCount: session.pendingCount ?? 0,
                    pendingBlockedCount: session.pendingBlockedCount ?? 0,
                    recipientCursors: [],
                } as const;
            }
            if (existing.replyProgress !== null || readPreparedFirstInputReceipt(existing.inputAdmissionReceipt)) {
                return { ok: false, error: 'delivery-settlement-conflict' } as const;
            }
            if (isOrdinaryPendingMutationFenced(existing)) {
                // Exact provider custody (a real claim with providerAction) has
                // consumed the editable draft: the ordinary editor sees the
                // same absence the in-flight message has, and only the
                // delivery settlement owners may still mutate the row. Rows
                // that are provider-effect-possible without an exact claim
                // keep the explicit settlement fence.
                if (existing.deliveryState === "delivering" && existing.providerAction !== null) {
                    return { ok: false, error: "not-found" } as const;
                }
                return { ok: false, error: "delivery-settlement-conflict" } as const;
            }

            if (replacementLocalId) {
                const replacementCollision = await tx.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: { sessionId, localId: replacementLocalId } },
                    select: { id: true },
                });
                if (replacementCollision) return { ok: false, error: "local-id-conflict" } as const;
            }

            const retainedReceipt = readStoredSessionInputAdmissionReceipt(existing.inputAdmissionReceipt);
            if (existing.inputAdmissionReceipt != null && !retainedReceipt) return { ok: false, error: "invalid-params" } as const;
            const inputAdmissionReceipt = buildSessionInputAdmissionReceipt({ issuer: "authenticatedAccount", access: accessDecision.access,
                verifiedPresentUser: readVerifiedPendingSender({
                    authentication: params.authentication, localId, replacementLocalId,
                    followDeliveryV1: retainedReceipt?.followDeliveryV1,
                })?.verifiedPresentUser,
                admittedTarget: retainedReceipt?.admittedTarget,
                callerInputConstraints: params.authentication.callerInputConstraints ?? params.authentication.apiTokenGrant,
                sentByEmbedVisitor: params.authentication.sentByEmbedVisitor });
            // A picture stays with the requester and occurrence that admitted its bytes.
            const cloudRequester = readHomeCloudPendingRequester(existing.requesterBootstrap);
            if ((brokerSendAdmission && !cloudRequester)
                || (cloudRequester?.brokerJob && !cloudRequester.brokerSendAdmission)
                || (cloudRequester?.brokerSendAdmission && !brokerSendAdmission)) {
                return pendingBrokerSignerUnavailable;
            }
            const retainedMeta = cloudRequester ? readPlainMessageMeta(existing.content) : undefined;
            const pictureRefs = retainedMeta?.[HOME_PICTURE_UPLOAD_IDS_META_KEY];
            if (pictureRefs !== undefined && (cloudRequester?.accountId !== actorUserId
                || cloudRequester.authentication?.embedVisitorCredentialId !== params.authentication.embedVisitorCredentialId)) {
                return { ok: false, error: 'forbidden' } as const;
            }
            const meta = readPlainMessageMeta(content);
            let editedContent = content;
            if (pictureRefs !== undefined || meta?.[HOME_PICTURE_UPLOAD_IDS_META_KEY] !== undefined
                || meta?.[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY] !== undefined) {
                if (content.t !== 'plain' || !content.v || typeof content.v !== 'object' || Array.isArray(content.v)) {
                    return { ok: false, error: 'invalid-params' } as const;
                }
                const editedMeta = { ...meta };
                delete editedMeta[HOME_PICTURE_UPLOAD_IDS_META_KEY];
                delete editedMeta[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY];
                if (pictureRefs !== undefined) {
                    editedMeta[HOME_PICTURE_UPLOAD_IDS_META_KEY] = pictureRefs;
                    editedMeta[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY] =
                        retainedMeta?.[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY] ?? localId;
                }
                editedContent = { t: 'plain', v: { ...content.v, meta: editedMeta } };
            }

            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId, localId } },
                data: {
                    content: editedContent,
                    ...(params.usageTimingV1 !== undefined
                        ? { usageTimingV1: params.usageTimingV1 ?? getActivePrismaRuntime().DbNull }
                        : isDeepStrictEqual(existing.content, editedContent) ? {}
                            : { usageTimingV1: getActivePrismaRuntime().DbNull }),
                    messageRole,
                    requestEqualityEvidenceV1: getActivePrismaRuntime().DbNull,
                    authorAccountId: deriveSessionMessageAuthorAccountIdV1({ messageRole, inputAdmissionReceipt }),
                    inputAdmissionReceipt,
                    ...(cloudRequester ? { requesterBootstrap: storeHomeCloudPendingRequester({
                        accountId: actorUserId, requestId: cloudRequester.requestId, authentication: params.authentication,
                        brokerSendAdmission,
                    }) } : {}),
                    ...(replacementLocalId
                        ? {
                            localId: replacementLocalId,
                            predecessorLocalId: localId,
                            replacementMutationFingerprint: replacementMutationFingerprintValue,
                        }
                        : {
                            predecessorLocalId: null,
                            replacementMutationFingerprint: null,
                        }),
                },
            });
            if (replacementLocalId) {
                await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
            }

            const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
                tx,
                sessionId,
            });
            return {
                ok: true,
                localId: replacementLocalId ?? localId,
                pendingVersion,
                pendingCount,
                pendingBlockedCount,
                recipientCursors,
            };
        }));
    } catch (error) {
        if (error instanceof SessionInputPermissionModesDisjointError) {
            return { ok: false, error: "invalid-params", code: error.code };
        }
        return { ok: false, error: "internal" };
    }
}

export type DeletePendingMessageResult =
    | { ok: true; outcome?: PendingMessageWithdrawOutcomeV1; remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; meaningfulActivityAt?: Date }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "delivery-settlement-conflict" | "internal" };

export async function deletePendingMessage(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    withdraw?: boolean;
    withdrawReason?: SessionPendingWithdrawReasonV1;
    authentication: SessionAccessAuthentication;
}): Promise<DeletePendingMessageResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";

    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await inTx(tx => pendingPublicationResult<DeletePendingMessageResult>(async () => {
            const canRetirePreparedBirth = params.withdraw === true && targetExecutionRunId === null
                && accessDecision.access.level === 'owner' && params.authentication.verifiedPresentAccountCredential === true;
            const preLockInput = canRetirePreparedBirth ? await tx.sessionPendingMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId } },
                select: { inputAdmissionReceipt: true },
            }) : null;
            const retirementCandidate = readPreparedFirstInputReceipt(preLockInput?.inputAdmissionReceipt);
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [],
                retirementCandidate ? { includeLifecyclePublications: true } : undefined);
            return deletePendingMessageInTx(tx, { sessionId, localId, targetExecutionRunId, withdraw: params.withdraw === true,
                withdrawReason: params.withdrawReason, nativeAnswerAuthorAccountId: actorUserId,
                preparedBirthOwnerAccountId: retirementCandidate ? actorUserId : undefined });
        }));
    } catch {
        return { ok: false, error: "internal" };
    }
}

type QueuedInput = Readonly<{ sessionId: string; actorUserId: string; localId: string }>;

/** Withdraw the admitted occurrence retained by the authenticated reactor's fact. */
export async function withdrawSessionReactionWakeInTx(tx: Tx, input: QueuedInput): Promise<PendingMessageWithdrawOutcomeV1> {
    const outcome = await withdrawQueuedInputInTx(tx, input, "reaction-wake-withdrawal");
    // A refused wake is taken back although the transcript already shows it.
    if (outcome !== 'delivery_unknown') {
        await markWithdrawnReactionWakeInTx(tx, input);
    }
    return outcome;
}

/**
 * Takes back the tasks of an ending Workflow Run that no Agent has taken yet, so a Session that wakes later
 * doesn't start them. The computer that would do it may be off. Returns the steps whose task nobody had.
 */
export async function withdrawWorkflowRunTasksInTx(tx: Tx, input: Readonly<{
    accountId: string;
    runId: string;
    invocationRecordIds: readonly string[];
}>): Promise<readonly string[]> {
    const recordOfTask = new Map(input.invocationRecordIds.map(invocationRecordId =>
        [deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: input.runId, invocationRecordId }), invocationRecordId]));
    if (recordOfTask.size === 0) return [];
    const queued = { status: 'queued' as const, targetExecutionRunId: null, localId: { in: [...recordOfTask.keys()] } };
    const select = { id: true, sessionId: true, localId: true } as const;
    // Keep the Session-owner lookup indexed and avoid joining unrelated rows in the author lookup.
    const owned = await tx.sessionPendingMessage.findMany({
        where: { ...queued, session: { accountId: input.accountId } },
        select,
    });
    const authored = await tx.sessionPendingMessage.findMany({
        where: { ...queued, authorAccountId: input.accountId },
        select,
    });
    const ownedIds = new Set(owned.map(task => task.id));
    const waiting = [...owned, ...authored.filter(task => !ownedIds.has(task.id))];
    if (waiting.length === 0) return [];
    await acquireSessionAccountCursorLocksInTx(tx, [...new Set(waiting.map(task => task.sessionId))]);
    const removed: string[] = [];
    for (const task of waiting) {
        const record = recordOfTask.get(task.localId);
        const outcome = await withdrawQueuedInputInTx(tx, {
            sessionId: task.sessionId, localId: task.localId, actorUserId: input.accountId,
            requiredAuthorAccountId: ownedIds.has(task.id) ? undefined : input.accountId,
        }, "workflow-run-ended");
        if (record !== undefined && outcome === 'removed') removed.push(record);
    }
    return removed;
}

/** Find only the input admitted for this invocation, and retire it if Pending still owns it. */
export async function prepareAdmittedHomeWorkflowInputStop(input: QueuedInput & Readonly<{
    runId: string;
    invocationRecordId: string;
}>): Promise<{ kind: 'withdrawn' | 'unconfirmed' } | { kind: 'turn'; acceptedTurnId: string | null }> {
    const { sessionId, localId, actorUserId } = input;
    const matchesInvocation = (provenance: ReturnType<typeof readSessionMessageProvenance>) =>
        provenance?.kind === 'workflow_invocation' && provenance.runId === input.runId
        && provenance.invocationRecordId === input.invocationRecordId;
    return await inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
        const pending = await tx.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId, localId } },
            select: { authorAccountId: true, targetExecutionRunId: true, requesterBootstrap: true },
        });
        if (pending?.authorAccountId === actorUserId && pending.targetExecutionRunId === null
            && matchesInvocation(readHomeCloudPendingRequester(pending.requesterBootstrap)?.workflowInvocation ?? null)) {
            const outcome = await withdrawQueuedInputInTx(tx, { ...input, requiredAuthorAccountId: actorUserId }, 'workflow-run-ended');
            if (outcome === 'removed') return { kind: 'withdrawn' };
        }
        const message = await tx.sessionMessage.findUnique({
            where: { sessionId_localId: { sessionId, localId } },
            select: { authorAccountId: true, targetExecutionRunId: true, messageRole: true, content: true,
                acceptedTurnKind: true, acceptedTurnId: true },
        });
        if (message?.authorAccountId !== actorUserId || message.targetExecutionRunId !== null || message.messageRole !== 'user') {
            return { kind: 'unconfirmed' };
        }
        const content = SessionStoredMessageContentSchema.safeParse(message.content);
        if (!content.success || !matchesInvocation(readSessionMessageProvenance(readPlainMessageMeta(content.data), 'stored'))) {
            return { kind: 'unconfirmed' };
        }
        return { kind: 'turn', acceptedTurnId: message.acceptedTurnKind === 'newTurn' ? message.acceptedTurnId : null };
    });
}

async function withdrawQueuedInputInTx(tx: Tx, input: QueuedInput & Readonly<{
    requiredAuthorAccountId?: string;
}>, operation: string): Promise<PendingMessageWithdrawOutcomeV1> {
    const result = await deletePendingMessageInTx(tx, { ...input, targetExecutionRunId: null, withdraw: true });
    if (!result.ok || !result.outcome) throw new Error("Pending input withdrawal did not settle");
    if (result.outcome === "removed" && result.recipientCursors.length) {
        afterTx(tx, () => {
            void emitPendingChanged({
                sessionId: input.sessionId,
                changedByAccountId: input.actorUserId,
                pendingCount: result.pendingCount,
                pendingBlockedCount: result.pendingBlockedCount,
                pendingVersion: result.pendingVersion,
                recipientCursors: resolveSessionAccountChangePublications(result.recipientCursors),
            }).catch(error => warn({ module: "session-pending-service", operation,
                sessionId: input.sessionId, err: error }, "failed to publish pending input withdrawal"));
        });
    }
    return result.outcome;
}

async function markWithdrawnReactionWakeInTx(tx: Tx, input: Readonly<{ sessionId: string; localId: string }>): Promise<void> {
    await markWithdrawnTranscriptInputInTx(tx, input, { reactionWithdrawn: true });
}

/** The transcript keeps an input that was withdrawn after it was written there; the mark says what became of it. */
async function markWithdrawnTranscriptInputInTx(tx: Tx, input: Readonly<{ sessionId: string; localId: string }>,
    mark: { reactionWithdrawn: true } | { notDelivered: SessionMessageNotDeliveredV1 }): Promise<void> {
    const row = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: input.sessionId, localId: input.localId } },
        select: { id: true, rowRevision: true, updatedAt: true, deliveryResolution: true, usageTimingV1: true },
    });
    if (!row || 'reactionWithdrawn' in mark && row.deliveryResolution?.reactionWithdrawn === true) return;
    const deliveryResolution = readStoredSessionMessageDeliveryResolutionV1(row.deliveryResolution);
    if ('notDelivered' in mark && deliveryResolution !== null) return;
    const updated = await updateSessionMessageAtCurrentRevisionInTx({
        tx, id: row.id, rowRevision: row.rowRevision,
        data: {
            deliveryResolution: 'notDelivered' in mark ? mark : { ...deliveryResolution, ...mark },
            // The mark changes neither the accepted input nor its timing evidence.
            usageTimingV1: row.usageTimingV1 ?? getActivePrismaRuntime().DbNull,
            updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)),
            rowRevision: { increment: 1n },
        },
    });
    const recipientCursors = await markSessionProjectionRecipientsChanged({
        tx, sessionId: input.sessionId,
        hint: { updatedMessageSeq: updated.seq, updatedMessageId: updated.id, updatedMessageUpdatedAt: updated.updatedAt.getTime() },
        followSourceChanged: false, usageAccountingChanged: false, memoryInputsChanged: false,
    });
    afterTx(tx, async () => {
        try {
            const message = {
                ...updated, messageRole: parseSessionMessageRole(updated.messageRole), deliveryResolution,
                ...mark, accountActor: await resolveSessionMessageAccountActor(updated),
            };
            for (const { accountId, cursor } of resolveSessionAccountChangePublications(recipientCursors)) {
                eventRouter.emitUpdate({
                    userId: accountId,
                    payload: buildMessageUpdatedUpdate(message, input.sessionId, cursor, randomKeyNaked(12)),
                    recipientFilter: { type: 'all-interested-in-session', sessionId: input.sessionId },
                });
            }
        } catch (error) {
            warn({ module: 'session-pending-service', sessionId: input.sessionId, err: error }, 'failed to publish withdrawn input history update');
        }
    });
}

async function deletePendingMessageInTx(tx: Tx, {
    sessionId, localId, targetExecutionRunId, withdraw, withdrawReason, requiredAuthorAccountId, preparedBirthOwnerAccountId, nativeAnswerAuthorAccountId,
}: Readonly<{
    sessionId: string;
    localId: string;
    targetExecutionRunId: string | null;
    withdraw: boolean;
    withdrawReason?: SessionPendingWithdrawReasonV1;
    requiredAuthorAccountId?: string;
    preparedBirthOwnerAccountId?: string;
    nativeAnswerAuthorAccountId?: string;
}>): Promise<PendingPublicationFields<DeletePendingMessageResult>> {
    const author = requiredAuthorAccountId === undefined ? {} : { authorAccountId: requiredAuthorAccountId };
    const existing = await tx.sessionPendingMessage.findUnique({
        where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId, ...author },
        select: { status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true, providerAction: true,
            replyProgress: true, deliveryFailure: true, inputAdmissionReceipt: true, authorAccountId: true },
    });
    if (!existing && withdraw && withdrawReason === undefined && targetExecutionRunId === null && nativeAnswerAuthorAccountId !== undefined) {
        const removedAnswer = await withdrawRetainedPendingNativeAnswerInTx(tx, { sessionId, localId, authorAccountId: nativeAnswerAuthorAccountId });
        if (removedAnswer) return removedAnswer;
    }
    if (requiredAuthorAccountId !== undefined && !existing) {
        return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), outcome: 'delivery_unknown' } as const;
    }
    if (isPendingDeliveryRetainedResolutionV1(existing)) return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)),
        ...(withdraw ? { outcome: 'already_delivered' as const } : {}) } as const;
    const alreadyDelivered = withdraw
        ? await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } },
            select: { deliveryResolution: true, replyProgress: true } })
        : null;
    // Continue can take the input once the original failed wait is preserved in the transcript.
    const movingRefusedWait = withdrawReason === SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1
        && alreadyDelivered !== null && existing?.status === 'discarded' && existing.discardedReason === 'resume_failed'
        && readEndedPersonalWait(existing.replyProgress) === 'failed'
        && isDeepStrictEqual(alreadyDelivered.replyProgress, existing.replyProgress);
    // Host admission writes the user transcript before provider acceptance.
    // Pending custody, or its terminal delivery resolution, decides withdrawal. A discarded row that
    // Re-queue would send again was not delivered.
    if (alreadyDelivered && (!existing && !alreadyDelivered.deliveryResolution?.notDelivered || existing && existing.status !== 'queued' && (existing.replyProgress !== null && !movingRefusedWait
            || isPendingDeliveryArchivedUncertaintyReasonV1(existing.discardedReason))
        || readStoredSessionMessageDeliveryResolutionV1(alreadyDelivered.deliveryResolution) !== null)) {
        return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), outcome: 'already_delivered' } as const;
    }

    if (!existing) {
        const committed = withdraw
            ? await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } }, select: { id: true } })
            : null;
        const session = await tx.session.findUnique({
            where: { id: sessionId },
            select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });
        return {
            ok: true,
            pendingVersion: session?.pendingVersion ?? 0,
            pendingCount: session?.pendingCount ?? 0,
            pendingBlockedCount: session?.pendingBlockedCount ?? 0,
            recipientCursors: [],
            ...(withdraw ? { outcome: alreadyDelivered ? 'removed' as const : committed ? 'already_delivered' as const : 'delivery_unknown' as const } : {}),
        };
    }
    const preparedReceipt = readPreparedFirstInputReceipt(existing.inputAdmissionReceipt);
    if (preparedReceipt) {
        if (!withdraw) return { ok: false, error: 'delivery-settlement-conflict' } as const;
        const current = async (outcome: PendingMessageWithdrawOutcomeV1) =>
            ({ ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), outcome }) as const;
        if (preparedBirthOwnerAccountId !== preparedReceipt.actorAccountId
            || existing.authorAccountId !== preparedBirthOwnerAccountId) return current('delivery_unknown');
        if (isCancelledPreparedFirstInput(existing)) return current('removed');
        const resendRequired = readPreparedFirstResendRequired(existing);
        if (isOrdinaryPendingMutationFenced(existing) || (!resendRequired && existing.status !== 'queued') || alreadyDelivered) {
            return current('delivery_unknown');
        }
        const birth = await tx.session.findUnique({
            where: { id: sessionId },
            select: { id: true, accountId: true, tag: true, active: true, archivedAt: true,
                publisherGeneration: true, seq: true, pendingCount: true },
        });
        if (!birth || birth.accountId !== preparedBirthOwnerAccountId || !isPristinePreparedBirth(birth)
            || birth.pendingCount !== (resendRequired ? 0 : 1) || readPreparedFirstInputLocalId(birth.tag) !== localId) return current('delivery_unknown');

        const archivedAt = birth.archivedAt ?? new Date();
        const removed = await tx.sessionPendingMessage.updateMany({ where: {
            sessionId, localId, targetExecutionRunId, status: existing.status, deliveryState: existing.deliveryState,
            providerAction: existing.providerAction, deliveryBlockedReason: existing.deliveryBlockedReason, discardedReason: existing.discardedReason,
        }, data: {
            ...pendingDeliveryStatusToPersistence({ status: 'discarded', reason: 'session_input_cancelled' }),
            discardedAt: archivedAt, requesterBootstrap: getActivePrismaRuntime().DbNull,
            inputAdmissionReceipt: { ...preparedReceipt, preparedFirstMessageState: 'withdrawn' },
        } });
        if (removed.count !== 1) return current('delivery_unknown');
        await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
        const state = await applyPendingSessionStateChange({
            tx, sessionId,
            ...pendingQueueCountChange(targetExecutionRunId, readPendingDeliveryStatus(existing), { status: 'discarded', reason: null }),
        });
        if (birth.archivedAt === null) {
            await transitionSessionArchiveStateInTx({ tx, sessionId, accountId: birth.accountId, wasArchived: false, archivedAt });
            const projection = { archivedAt: archivedAt.getTime() };
            const recipients = await markSessionProjectionRecipientsChanged({ tx, sessionId, hint: projection });
            afterTx(tx, () => publishSessionArchiveTransition({
                sessionId, projection, recipientCursors: resolveSessionAccountChangePublications(recipients),
            }));
        }
        return { ok: true, ...state, outcome: 'removed' } as const;
    }
    if (isOrdinaryPendingMutationFenced(existing)
        || (existing.status === "discarded" && isPendingDeliveryArchivedUncertaintyReasonV1(existing.discardedReason))) {
        if (withdraw) return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), outcome: 'delivery_unknown' } as const;
        return { ok: false, error: "delivery-settlement-conflict" } as const;
    }
    if (existing.replyProgress !== null && !movingRefusedWait) {
        const progress = SessionMessageReplyProgressV1Schema.safeParse(existing.replyProgress);
        if (!progress.success) return { ok: false, error: 'delivery-settlement-conflict' } as const;
        if (progress.data.acceptedTurnId) return withdraw
            ? { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), outcome: 'already_delivered' } as const
            : { ok: false, error: 'delivery-settlement-conflict' } as const;
        if (existing.status === 'discarded') {
            await settleUnacceptedSessionInputReplyInTx(tx, sessionId, localId, 'cancelled');
            return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)),
                ...(withdraw ? { outcome: 'removed' as const } : {}) } as const;
        }
        // Keep original outcome/identity custody while removing the input from the executable queue.
        const removed = await tx.sessionPendingMessage.updateMany({ where: {
            sessionId, localId, targetExecutionRunId, ...author, status: existing.status, deliveryState: existing.deliveryState,
            providerAction: existing.providerAction, deliveryBlockedReason: existing.deliveryBlockedReason, discardedReason: existing.discardedReason,
        }, data: { ...pendingDeliveryStatusToPersistence({ status: 'discarded', reason: 'cancelled' }), discardedAt: new Date() } });
        if (removed.count !== 1) return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)),
            ...(withdraw ? { outcome: 'delivery_unknown' as const } : {}) } as const;
        await settleUnacceptedSessionInputReplyInTx(tx, sessionId, localId, 'cancelled');
    } else if (withdraw) {
        // Delivery claim and removal contend on this same row; a stale read cannot withdraw claimed input.
        const removed = await tx.sessionPendingMessage.deleteMany({ where: {
            sessionId, localId, targetExecutionRunId, ...author, status: existing.status,
            deliveryState: existing.deliveryState, providerAction: existing.providerAction,
            deliveryBlockedReason: existing.deliveryBlockedReason, discardedReason: existing.discardedReason,
        } });
        if (removed.count !== 1) {
            const committed = await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } }, select: { id: true } });
            return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)),
                outcome: committed ? 'already_delivered' as const : 'delivery_unknown' as const };
        }
    } else {
        await tx.sessionPendingMessage.delete({ where: { sessionId_localId: { sessionId, localId } } });
    }
    if (existing.replyProgress === null || movingRefusedWait) {
        // The transcript has it since its first hand-over. Without its Pending row it would stand there as sent.
        const status = normalizePendingDeliveryStatusV1(existing);
        await markWithdrawnTranscriptInputInTx(tx, { sessionId, localId }, { notDelivered: withdrawReason ? { reason: withdrawReason } : {
            ...('reason' in status && status.reason ? { reason: status.reason } : {}),
            ...(status.status === 'blocked' && status.runtimeIssueV1 ? { runtimeIssueV1: status.runtimeIssueV1 } : {}),
        } });
    }
    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });

    const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
        tx,
        sessionId,
        ...pendingQueueCountChange(targetExecutionRunId, readPendingDeliveryStatus(existing), { status: "discarded", reason: null }),
    });
    return { ok: true, pendingVersion, pendingCount, pendingBlockedCount, recipientCursors,
        ...(withdraw ? { outcome: 'removed' as const } : {}) };
}

export type MarkPendingActivationFailedResult =
    | { ok: true; didFail: boolean; pendingCount: number; pendingBlockedCount: number; pendingVersion: number; recipientCursors: RecipientCursor[] }
    | { ok: false; error: "session-not-found" | "forbidden" | "invalid-params" | "internal" };

/** A failed resume proves no provider effect only while this input remains unclaimed. */
async function blockUnclaimedPendingInputInTx(tx: Tx, sessionId: string, localId: string,
    refusal: PendingDeliveryBlockedReason | Readonly<{ reason: 'runtime_config_blocked'; issue: SessionRuntimeIssueV1 }>,
    recipient: 'foreground' | 'activation' = 'foreground', scopedReopen?: Readonly<{ requestedAt: number }>) {
    const { reason, issue } = typeof refusal === 'string' ? { reason: refusal, issue: undefined } : refusal;
    const existing = await tx.sessionPendingMessage.findUnique({
        where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId },
            ...(recipient === 'foreground' ? { targetExecutionRunId: null } : {}),
            ...(scopedReopen ? { createdAt: new Date(scopedReopen.requestedAt), messageRole: 'user' } : {}) },
        select: { status: true, deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true, providerAction: true,
            requestedAction: true, updatedAt: true, targetExecutionRunId: true },
    });
    if (!existing) return 'not-found' as const;
    const returnedBeforeDispatch = scopedReopen && isPendingDeliveryAwaitingSuccessorV1(normalizePendingDeliveryStatusV1(existing));
    if (existing.status === 'queued' && existing.deliveryState === 'blocked'
        && existing.deliveryBlockedReason === reason && !(returnedBeforeDispatch && issue)) return 'unchanged' as const;
    if (scopedReopen) {
        const action = normalizePendingRequestedActionV1(existing.requestedAction, 'stored');
        if (action.kind === 'reset_start' || action.kind === 'recover_execution_run') return 'conflict' as const;
    }
    if (existing.status !== 'queued' || (!returnedBeforeDispatch
        && (existing.deliveryState !== null || existing.providerAction !== null))) return 'conflict' as const;
    const updated = await tx.sessionPendingMessage.updateMany({
        where: { sessionId, localId, targetExecutionRunId: existing.targetExecutionRunId, status: 'queued', deliveryState: existing.deliveryState,
            deliveryBlockedReason: existing.deliveryBlockedReason, providerAction: existing.providerAction, updatedAt: existing.updatedAt },
        data: { deliveryState: 'blocked', deliveryBlockedReason: reason, providerAction: null, deliveryFailure: issue
            ? projectSessionRuntimeIssueMetadataV1(issue) : getActivePrismaRuntime().DbNull },
    });
    if (updated.count !== 1) return 'conflict' as const;
    if (returnedBeforeDispatch) {
        if (issue) {
            await reopenPendingReplyAfterSuccessorHoldInTx(tx, sessionId, { ...existing, localId });
            await settleUnacceptedSessionInputReplyInTx(tx, sessionId, localId, 'failed', issue);
        }
        return 'updated' as const;
    }
    return existing.targetExecutionRunId === null ? 'blocked' as const : 'blocked-run' as const;
}

/** Applies a refusal to its exact waiting activation or to the exact undispatched input of a scoped reopen. */
export async function markPendingActivationFailed(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    requestId: string;
    requestedAt: number;
    failureCode: PendingActivationFailureCodeV1;
    failureDetails?: PendingActivationFailureDetailsV1;
    /** Only the installation-proof HTTP owner supplies this authenticated authority. */
    managedController?: Readonly<{
        custodianAccountId: string;
        target: ManagedWakeTargetV1;
        refusedWakeClaim?: Readonly<{ requestId: string; intentRevision: number }>;
    }>;
    /** Only the machine socket supplies this, from what it proved: the computer a guest's start waits for. */
    guestStartComputer?: ProvenMachineInstallation;
    /** Only the authenticated Session runtime call can report a reopen without a waiting activation. */
    scopedReopen?: boolean;
    /** Authenticated route facts only; an Account bearer has no Machine identity. */
    diagnosticContext?: Readonly<{ route: string; callerMachineId: string | null; callerInstallationId: string | null }>;
}>): Promise<MarkPendingActivationFailedResult> {
    log({ module: 'pending-activation', event: 'pending.activation_failure_report',
        route: params.diagnosticContext?.route ?? 'internal', failureCode: params.failureCode,
        callerMachineId: params.diagnosticContext?.callerMachineId ?? null,
        callerInstallationId: params.diagnosticContext?.callerInstallationId ?? null,
        sessionId: params.sessionId, pendingId: params.requestId, requestedAt: params.requestedAt });
    if (
        !params.actorUserId
        || !params.sessionId
        || !params.requestId
        || !Number.isSafeInteger(params.requestedAt)
        || params.requestedAt < 0
    ) return { ok: false, error: "invalid-params" };
    if (!params.managedController && !params.guestStartComputer) {
        const access = await resolveStructuralSessionAccess(db, { accountId: params.actorUserId, sessionId: params.sessionId });
        if (!access) return { ok: false, error: "session-not-found" };
        if (access.level !== "owner") return { ok: false, error: "forbidden" };
    }
    try {
        return await inTx(async (tx) => pendingPublicationResult<MarkPendingActivationFailedResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId]);
            let retainQueueForManualStart = false;
            if (params.managedController) {
                const { target, custodianAccountId, refusedWakeClaim } = params.managedController;
                const row = await tx.managedMachine.findUnique({ where: { id: target.managedId } });
                if (!row || custodianAccountId !== params.actorUserId || row.custodianAccountId !== custodianAccountId
                    || (refusedWakeClaim && (row.intentRevision !== refusedWakeClaim.intentRevision
                        || readManagedCurrentRequestId(row) !== refusedWakeClaim.requestId))
                    || target.origin.kind !== 'session-input' || target.origin.session.sessionId !== params.sessionId
                    || target.origin.pendingRequestId !== params.requestId || target.origin.requestedAt !== params.requestedAt) {
                    throw new ManagedMachineError('permission_denied');
                }
                const current = await tx.session.findUnique({ where: { id: params.sessionId }, select: {
                    pendingActivationStatus: true, pendingActivationRequestId: true, pendingActivationRequestedAt: true,
                    pendingCount: true, pendingBlockedCount: true, pendingVersion: true,
                } });
                if (!current) return { ok: false, error: 'session-not-found' } as const;
                if (current.pendingActivationStatus !== 'waiting' || current.pendingActivationRequestId !== params.requestId
                    || current.pendingActivationRequestedAt?.getTime() !== params.requestedAt) return {
                    ok: true, didFail: false, pendingCount: current.pendingCount, pendingBlockedCount: current.pendingBlockedCount,
                    pendingVersion: current.pendingVersion, recipientCursors: [],
                } as const;
                await assertManagedWakeOriginCurrentInTx(tx, { row, target, allowUnavailableObservation: true });
            } else if (params.guestStartComputer) {
                const [start] = await readWaitingGuestStartsInTx(tx, params.guestStartComputer, [params.sessionId]);
                if (start?.requestId !== params.requestId || start.requestedAt !== params.requestedAt) {
                    return { ok: false, error: "session-not-found" } as const;
                }
                const { machineId, installationId } = params.guestStartComputer;
                if (await hasFullGuestSignInAccessInTx(tx, { machineId, accountId: start.accountId })) {
                    const { encryptionMode } = await tx.session.findUniqueOrThrow({
                        where: { id: params.sessionId }, select: { encryptionMode: true },
                    });
                    const accessRestored = await wasFullAccessRestoredForWaitingStartInTx(tx, {
                        machineId, installationId, accountId: start.accountId, requestedAt: start.requestedAt,
                    });
                    // Preserve the queue for the person's next start after access returns.
                    if (encryptionMode === 'e2ee' && accessRestored) return { ok: false, error: "session-not-found" } as const;
                    retainQueueForManualStart = accessRestored;
                }
            } else {
                const authority = await assertSessionOwnerInTx({ tx, accountId: params.actorUserId, sessionId: params.sessionId });
                if (!authority.ok) return { ok: false, error: "session-not-found" } as const;
            }
            const runtimeReason = params.failureDetails?.runtimeReason;
            const rpcFailed = params.failureDetails?.reason === 'spawn-rejected' && runtimeReason === 'rpc_failed';
            const runtimeConfigBlocked = params.failureCode === 'runtime_start_failed'
                && params.failureDetails?.reason === 'spawn-rejected' && !rpcFailed;
            const issue: SessionRuntimeIssueV1 | undefined = runtimeConfigBlocked && (
                runtimeReason === TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 || isPendingActivationTeamModelFailureReasonV1(runtimeReason)
            )
                ? { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', code: runtimeReason,
                    occurredAt: Date.now() } : undefined;
            if (params.scopedReopen && runtimeConfigBlocked && !issue) {
                const waiting = await tx.session.findUniqueOrThrow({ where: { id: params.sessionId }, select: {
                    id: true, accountId: true, archivedAt: true, encryptionMode: true, createdAt: true, runtimeMachineTarget: true,
                    pendingCount: true, pendingBlockedCount: true, pendingVersion: true,
                } });
                // Nothing starts there before this person's App brings their sign-in again, and that wakes the waiting message.
                if (await readPlacementWaitingForRequesterSignInInTx(tx, waiting)) return {
                    ok: true, didFail: false, pendingCount: waiting.pendingCount, pendingBlockedCount: waiting.pendingBlockedCount,
                    pendingVersion: waiting.pendingVersion, recipientCursors: [],
                } as const;
            }
            const didFail = await markPendingActivationAuthorizationFailedInTx({
                tx,
                sessionId: params.sessionId,
                requestId: params.requestId,
                requestedAt: new Date(params.requestedAt),
                failureCode: params.failureCode,
                failureDetails: params.failureDetails,
            });
            const startSignInIssue: SessionRuntimeIssueV1 | undefined = runtimeConfigBlocked
                && params.failureDetails?.spawnErrorCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT
                ? { v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error',
                    code: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT, occurredAt: Date.now(),
                    failureCause: { phase: 'client_start', failureReason: 'authentication_required' } }
                : undefined;
            const blockedIssue = issue ?? startSignInIssue;
            const blockedReason = blockedIssue ? { reason: 'runtime_config_blocked', issue: blockedIssue } as const : runtimeConfigBlocked
                ? 'runtime_config_blocked' : 'session_input_target_unavailable';
            // A failed probe settles this start attempt. The existing queue can still deliver its input on reopen.
            if (didFail && !retainQueueForManualStart && !rpcFailed && params.failureCode === 'runtime_start_failed' && params.failureDetails
                && params.failureDetails.runtimeReason !== 'held_by_person') {
                const blocked = await blockUnclaimedPendingInputInTx(tx, params.sessionId, params.requestId, blockedReason, 'activation');
                if (blocked === 'blocked' || blocked === 'blocked-run') {
                    // Keep the exact failed activation stamp for diagnostics and retries.
                    const state = await applyPendingSessionStateChange({ tx, sessionId: params.sessionId,
                        pendingBlockedCountDelta: blocked === 'blocked' ? 1 : 0 });
                    return { ok: true, didFail, ...state } as const;
                }
            }
            const session = await tx.session.findUniqueOrThrow({
                where: { id: params.sessionId },
                select: { active: true, pendingActivationStatus: true, pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
            });
            if (!didFail && params.scopedReopen && !session.active && session.pendingActivationStatus !== 'waiting' && issue) {
                // A scoped runner can reopen for input that arrived while its predecessor was active. Its report
                // names that input's creation time because no Home activation was armed for it.
                const block = await blockUnclaimedPendingInputInTx(tx, params.sessionId, params.requestId, blockedReason, 'foreground', {
                    requestedAt: params.requestedAt,
                });
                if (block === 'blocked' || block === 'updated') {
                    const state = await applyPendingSessionStateChange({ tx, sessionId: params.sessionId,
                        pendingBlockedCountDelta: block === 'blocked' ? 1 : 0 });
                    return { ok: true, didFail: true, ...state } as const;
                }
            }
            const recipientCursors = didFail
                ? await markPendingStateChangedRecipients({
                    tx,
                    sessionId: params.sessionId,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    pendingVersion: session.pendingVersion,
                })
                : [];
            return { ok: true, didFail, pendingCount: session.pendingCount, pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion, recipientCursors } as const;
        }));
    } catch (error) {
        if (params.managedController && error instanceof ManagedMachineError) throw error;
        return { ok: false, error: "internal" };
    }
}

type PendingMutationState = {
    pendingVersion: number;
    pendingCount: number;
    pendingBlockedCount: number;
    recipientCursors: SessionRecipientPublication[];
};

type TargetPendingState = Pick<PendingMutationState, "pendingCount" | "pendingBlockedCount" | "pendingVersion">;

/** Target ACK counts are separate from the main Session projection published after commit. */
async function withTargetPendingStateInTx<T extends { ok: boolean; pendingVersion?: number }>(
    tx: Tx,
    sessionId: string,
    targetExecutionRunId: string | null,
    result: T,
): Promise<T & { targetPendingState?: TargetPendingState }> {
    if (!result.ok || targetExecutionRunId === null || result.pendingVersion === undefined) return result;
    const { pendingCount, pendingBlockedCount } = await readPendingQueueCountsInTx(tx, {
        sessionId,
        targetExecutionRunId,
    });
    return { ...result, targetPendingState: { pendingCount, pendingBlockedCount, pendingVersion: result.pendingVersion } };
}

async function readCurrentPendingMutationState(tx: Tx, sessionId: string): Promise<PendingMutationState> {
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });
    return {
        pendingVersion: session?.pendingVersion ?? 0,
        pendingCount: session?.pendingCount ?? 0,
        pendingBlockedCount: session?.pendingBlockedCount ?? 0,
        recipientCursors: [],
    };
}

export type ResolveAcceptedPendingDeliveryResult =
    | {
        ok: true;
        targetPendingState?: TargetPendingState;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursors: RecipientCursor[];
        recipientCursorsPending?: RecipientCursor[];
        recipientCursorsMessage?: RecipientCursor[];
        didResolve: boolean;
        didWrite?: boolean;
        didUpdate?: boolean;
        message?: PendingTranscriptMessage;
        readyProjection?: SessionReadyProjectionUpdate;
      }
    | {
        ok: false;
        error: "session-not-found" | "forbidden" | "invalid-params" | "not-found" | "not-materialized" | "turn-publication-pending" | "blocked-by-earlier-pending" | "transcript-conflict" | "internal";
        pendingStateChanged?: boolean;
        pendingVersion?: number;
        pendingCount?: number;
        pendingBlockedCount?: number;
        recipientCursors?: RecipientCursor[];
      }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number; correlationId?: string };

type PendingDeliveryResolutionInput = Readonly<{
    usageTimingV1?: unknown;
    targetExecutionRunId?: string | null;
    status: string;
    deliveryState: string | null;
    deliveryBlockedReason: string | null;
    discardedReason?: string | null;
    messageRole: string | null;
    content: unknown;
    requestedAction: unknown;
    position: number;
    inputAdmissionReceipt?: unknown;
    requestEqualityEvidenceV1?: unknown;
    replyDisposition?: string | null;
}>;

type PendingDeliveryBlockRowInput = Readonly<{
    localId: string;
    status: string;
    deliveryState: string | null;
    deliveryBlockedReason?: string | null;
    discardedReason?: string | null;
}>;

type PendingDeliveryPersistedFieldsInput = Readonly<{
    status: string;
    deliveryState: string | null;
    deliveryBlockedReason?: string | null;
    discardedReason?: string | null;
}>;

function readPendingDeliveryStatus(fields: PendingDeliveryPersistedFieldsInput): PendingDeliveryStatusV1 {
    return normalizePendingDeliveryStatusV1({
        status: fields.status,
        deliveryState: fields.deliveryState,
        deliveryBlockedReason: fields.deliveryBlockedReason ?? null,
        discardedReason: fields.discardedReason ?? null,
    });
}

function isPendingApprovalAnswerBlockedOnSignIn(status: PendingDeliveryStatusV1): boolean {
    const { AGENT_SIGNED_OUT } = SPAWN_SESSION_ERROR_CODES;
    if (status.status !== 'blocked' || status.reason !== 'runtime_config_blocked') return false;
    const issue = status.runtimeIssueV1;
    return issue?.code === AGENT_SIGNED_OUT
        && issue.failureCause?.actionCause?.phase === DIRECT_SIGN_IN_RESTART_FAILURE_PHASE;
}

function pendingRequeuedDeliveryData() {
    return {
        ...pendingDeliveryStatusToPersistence({ status: 'queued' }),
        discardedAt: null,
        providerAction: null,
        deliveryFailure: getActivePrismaRuntime().DbNull,
    };
}

function canTransitionPendingDeliveryStatus(
    fields: PendingDeliveryPersistedFieldsInput,
    target: PendingDeliveryStatusTransitionTargetV1,
): boolean {
    return isPendingDeliveryStatusTransitionAllowedV1(readPendingDeliveryStatus(fields), target);
}

async function markPendingDeliveryRowsBlocked(
    tx: PendingServiceTx,
    params: Readonly<{
        sessionId: string;
        rows: readonly PendingDeliveryBlockRowInput[];
        reason: PendingDeliveryBlockedReason;
        runtimeIssue?: SessionRuntimeIssueV1;
    }>,
): Promise<Readonly<{ updatedCount: number; pendingCountDelta: number; pendingBlockedCountDelta: number }>> {
    const target = { status: "blocked", reason: params.reason } as const;
    const rowsToBlock = params.rows.filter((row) => {
        if (!isPendingLocalId(row.localId) || !canTransitionPendingDeliveryStatus(row, target)) return false;
        const current = readPendingDeliveryStatus(row);
        // The Protocol status graph deliberately allows an idempotent same-state
        // transition. Home is the publication owner, so an already identical
        // block must not produce another Pending version or recipient event.
        return current.status !== "blocked" || current.reason !== target.reason;
    });
    const localIds = [...new Set(rowsToBlock.map((row) => row.localId))];
    if (localIds.length === 0) return { updatedCount: 0, pendingCountDelta: 0, pendingBlockedCountDelta: 0 };

    let pendingCountDelta = 0;
    let pendingBlockedCountDelta = 0;
    for (const row of rowsToBlock) {
        const change = pendingQueueCountChange(null, readPendingDeliveryStatus(row), target);
        pendingCountDelta += change.pendingCountDelta ?? 0;
        pendingBlockedCountDelta += change.pendingBlockedCountDelta ?? 0;
    }
    const persisted = pendingDeliveryStatusToPersistence(target);
    const updated = await tx.sessionPendingMessage.updateMany({
        where: {
            sessionId: params.sessionId,
            localId: { in: localIds },
            status: "queued",
        },
        data: {
            ...persisted,
            ...(params.runtimeIssue ? { deliveryFailure: projectSessionRuntimeIssueMetadataV1(params.runtimeIssue) } : {}),
        },
    });

    return {
        updatedCount: updated.count,
        pendingCountDelta,
        pendingBlockedCountDelta,
    };
}

/** Retain unread messages when the exact current refusal is explicitly stopped. */
export async function holdUnreadPendingAfterRefusalStopInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    turnId: string;
    changedByAccountId: string;
    observedAt: number;
}>): Promise<void> {
    const { sessionId } = input;
    const queued = await tx.sessionPendingMessage.findMany({
        where: {
            sessionId, status: 'queued', deliveryState: null, providerAction: null,
            targetExecutionRunId: null, messageRole: 'user',
            OR: [{ turnStartWitnessId: null }, { turnStartWitnessId: input.turnId }],
        },
        select: {
            localId: true, status: true, deliveryState: true, requestedAction: true,
            turnStartWitnessId: true, deliveryFailure: true,
        },
    });
    const waiting = queued.filter(row => !isHostSentLocalId(row.localId)
        // The reopened input can still carry the start witness of this refused Turn.
        && (row.turnStartWitnessId === null
            || isSessionStopCredentialRefusal(SessionRuntimeIssueV1Schema.safeParse(row.deliveryFailure).data))
        && (row.requestedAction === null || PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction).data?.kind === 'enqueue'));
    const blocked = await markPendingDeliveryRowsBlocked(tx, {
        sessionId,
        rows: waiting,
        reason: PROVIDER_REJECTED_BEFORE_ACCEPTANCE,
        runtimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed',
            code: INPUT_STOPPED_BEFORE_READ, source: 'unknown', occurredAt: input.observedAt,
        },
    });
    if (blocked.updatedCount === 0) return;

    const activation = await tx.session.findUnique({
        where: { id: sessionId }, select: { pendingActivationRequestId: true },
    });
    const requestId = activation?.pendingActivationRequestId;
    if (requestId && waiting.some(row => row.localId === requestId)) {
        await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId });
    }
    const state = await applyPendingSessionStateChange({
        tx, sessionId, pendingCountDelta: blocked.pendingCountDelta, pendingBlockedCountDelta: blocked.pendingBlockedCountDelta,
    });
    afterTx(tx, () => {
        void emitPendingChanged({
            sessionId, changedByAccountId: input.changedByAccountId,
            pendingCount: state.pendingCount, pendingBlockedCount: state.pendingBlockedCount, pendingVersion: state.pendingVersion,
            recipientCursors: resolveSessionAccountChangePublications(state.recipientCursors),
        });
    });
}

async function commitResolvedPendingDelivery(
    tx: PendingServiceTx,
    params: Readonly<{
        actorUserId: string;
        sessionId: string;
        localId: string;
        existing: PendingDeliveryResolutionInput;
        expectedSidechainId?: string | null;
        target: Extract<PendingDeliveryStatusTransitionTargetV1, { status: "resolved" }>;
        acceptedDelivery?: SessionMessageAcceptedDeliveryContentV1;
        deliveryUsageTimingV1?: UsageTimingBoundsV1 | null;
        acceptedTurn?: SessionMessageAcceptedTurnV1;
        localCommandFailure?: SessionRuntimeIssueV1;
    }>,
): Promise<PendingPublicationFields<
    | {
        ok: true;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursors: RecipientCursor[];
        recipientCursorsPending: RecipientCursor[];
        recipientCursorsMessage: RecipientCursor[];
        didWrite: boolean;
        didUpdate: boolean;
        message?: PendingTranscriptMessage;
        readyProjection?: SessionReadyProjectionUpdate;
      }
    | { ok: false; error: "session-not-found" | "invalid-params" | "turn-publication-pending" }
    | {
        ok: false;
        error: "transcript-conflict";
        pendingStateChanged?: true;
        pendingVersion?: number;
        pendingCount?: number;
        pendingBlockedCount?: number;
        recipientCursors?: RecipientCursor[];
      }
>> {
    if (!canTransitionPendingDeliveryStatus(params.existing, params.target)) {
        return { ok: false, error: "invalid-params" };
    }


    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true, encryptionMode: true },
    });
    if (!session) return { ok: false, error: "session-not-found" };

    const sessionEncryptionMode: "e2ee" | "plain" = session.encryptionMode === "plain" ? "plain" : "e2ee";
    if (params.acceptedDelivery !== undefined && params.acceptedDelivery.t !== (
        sessionEncryptionMode === "plain" ? "plain" : "encrypted"
    )) {
        return { ok: false, error: "invalid-params" };
    }
    const content = params.existing.content as PrismaJson.SessionPendingMessageContent;
    const messageRole = resolveSessionMessageRole({
        content,
        suppliedRole: params.existing.messageRole,
        telemetry: {
            sessionId: params.sessionId,
            storageMode: sessionEncryptionMode,
            source: "pending-materialization",
        },
    }).messageRole;
    const writeKind: SessionStoredContentKind = content.t === "plain" ? "plain" : "encrypted";
    const policy = readEncryptionFeatureEnv(process.env);
    if (!isStoredContentKindAllowedForSessionByStoragePolicy(policy.storagePolicy, sessionEncryptionMode, writeKind)) {
        return { ok: false, error: "invalid-params" };
    }
    const inputAdmissionReceipt = params.existing.inputAdmissionReceipt == null
        ? undefined
        : readStoredSessionInputAdmissionReceipt(params.existing.inputAdmissionReceipt);
    const requestEqualityEvidenceV1 = params.existing.requestEqualityEvidenceV1 == null
        ? undefined
        : StoredPendingRequestEqualityEvidenceV1Schema.safeParse(params.existing.requestEqualityEvidenceV1);
    if (
        params.existing.inputAdmissionReceipt != null && !inputAdmissionReceipt
        || requestEqualityEvidenceV1 !== undefined && !requestEqualityEvidenceV1.success
    ) {
        return { ok: false, error: "invalid-params" };
    }

    const acceptedTurn = params.acceptedTurn
        ?? (params.acceptedDelivery?.t === 'plain' ? params.acceptedDelivery.v.delivery : undefined);
    // Acceptance can precede the independently queued begin. Keep Pending until
    // the exact primary turn exists, including an already terminal turn. Runs
    // have a separate turn owner; historical opaque acceptance has no identity.
    const primaryTurn = params.existing.targetExecutionRunId == null ? acceptedTurn : undefined;
    const publishedTurn = primaryTurn && await tx.sessionTurn.findUnique({
        where: { sessionId_turnId: { sessionId: params.sessionId, turnId: primaryTurn.turnId } },
        select: { sessionId: true, turnId: true, status: true, transcriptAnchorsJson: true, lastRuntimeIssueJson: true },
    });
    if (primaryTurn && !publishedTurn) return { ok: false, error: "turn-publication-pending" };

    if (params.target.reason === 'provider_accepted' && !await bindSessionInputReplyAcceptedTurnInTx(tx, {
        sessionId: params.sessionId, localId: params.localId,
        acceptedTurnId: acceptedTurn?.turnId,
        handledWithoutTurn: params.acceptedDelivery === undefined && acceptedTurn === undefined,
        localCommandFailure: params.localCommandFailure,
    })) return { ok: false, error: 'invalid-params' };
    const committed = await createSessionMessageFromPending(tx, {
        sessionId: params.sessionId,
        sessionEncryptionMode,
        storagePolicy: policy.storagePolicy,
        localId: params.localId,
        expectedSidechainId: params.expectedSidechainId ?? null,
        targetExecutionRunId: params.existing.targetExecutionRunId,
        content,
        messageRole,
        pendingRequestedAction: params.existing.requestedAction,
        usageTimingV1: params.existing.usageTimingV1,
        deliveryUsageTimingV1: params.deliveryUsageTimingV1,
        ...(inputAdmissionReceipt === undefined
            ? {}
            : { inputAdmissionReceipt }),
        ...(requestEqualityEvidenceV1 === undefined
            ? {}
            : { requestEqualityEvidenceV1: requestEqualityEvidenceV1.data }),
        ...(params.target.reason === "manual_handled"
            ? { deliveryResolution: { v: 1, kind: "manual_handled" } as const }
            : params.acceptedDelivery === undefined ? {} : {
                deliveryResolution: { v: 1, kind: "provider_accepted", content: params.acceptedDelivery } as const,
            }),
    });
    if (!committed.ok) {
        if (committed.error === "storage-mode-conflict") {
            return { ok: false, error: "invalid-params" };
        }
        const blocked = await markPendingDeliveryRowsBlocked(tx, {
            sessionId: params.sessionId,
            rows: [{
                localId: params.localId,
                status: params.existing.status,
                deliveryState: params.existing.deliveryState,
                deliveryBlockedReason: params.existing.deliveryBlockedReason,
                discardedReason: params.existing.discardedReason,
            }],
            reason: "unknown",
        });
        if (blocked.updatedCount === 0) {
            return { ok: false, error: committed.error };
        }
        await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
            tx,
            sessionId: params.sessionId,
            requestId: params.localId,
        });
        const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
            tx,
            sessionId: params.sessionId,
            ...(params.existing.targetExecutionRunId == null
                ? { pendingCountDelta: blocked.pendingCountDelta, pendingBlockedCountDelta: blocked.pendingBlockedCountDelta } : {}),
        });
        return {
            ok: false,
            error: committed.error,
            pendingStateChanged: true,
            pendingVersion,
            pendingCount,
            pendingBlockedCount,
            recipientCursors,
        };
    }
    const targetExecutionRunId = params.existing.targetExecutionRunId ?? null;
    const retiredRunInput = targetExecutionRunId !== null && committed.message
        ? await tx.sessionPendingMessage.delete({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.localId } },
            select: { autonomousExchangeCause: true, autonomousExchangeRootSessionId: true,
                autonomousExchangeRootLocalId: true, autonomousExchangeState: true },
        }) : null;
    if (params.target.reason === 'provider_accepted') {
        const receipt = inputAdmissionReceipt;
        const originalKey = receipt?.followDeliveryV1
            ? deriveSessionFollowOriginalOccurrenceKeyV1(receipt.followDeliveryV1.original) : null;
        if (originalKey && receipt && (params.acceptedDelivery || params.acceptedTurn)) {
            if (committed.message) await tx.sessionMessage.update({ where: { id: committed.message.id },
                data: { acceptedFollowOriginalKey: originalKey, updatedAt: committed.message.updatedAt } });
            await settleSessionFollowInputFromReceiptInTx(tx, { destinationSessionId: params.sessionId, receipt });
        }
        if (committed.message && (acceptedTurn || retiredRunInput?.autonomousExchangeState != null)) {
            const runExchangeCause = retiredRunInput?.autonomousExchangeCause;
            const runExchangeRootSessionId = retiredRunInput?.autonomousExchangeRootSessionId;
            const runExchangeRootLocalId = retiredRunInput?.autonomousExchangeRootLocalId;
            const stamped = await tx.sessionMessage.updateMany({
                where: { sessionId: params.sessionId, localId: params.localId, acceptedTurnId: null },
                data: {
                    ...(acceptedTurn ? { acceptedTurnKind: acceptedTurn.kind, acceptedTurnId: acceptedTurn.turnId } : {}),
                    ...(runExchangeCause ? { autonomousExchangeCause: runExchangeCause } : {}),
                    ...(targetExecutionRunId !== null && runExchangeRootSessionId && runExchangeRootLocalId ? {
                        autonomousExchangeRootSessionId: runExchangeRootSessionId,
                        autonomousExchangeRootLocalId: runExchangeRootLocalId,
                    } : {}),
                    ...(retiredRunInput?.autonomousExchangeState == null ? {} : {
                        autonomousExchangeState: retiredRunInput.autonomousExchangeState,
                    }),
                    // Preserve the transcript revision already captured for the live update.
                    updatedAt: committed.message.updatedAt,
                },
            });
            if (acceptedTurn && stamped.count !== 1) {
                const existingTurn = await tx.sessionMessage.findUnique({
                    where: { sessionId_localId: { sessionId: params.sessionId, localId: params.localId } },
                    select: { acceptedTurnKind: true, acceptedTurnId: true },
                });
                if (existingTurn?.acceptedTurnKind !== acceptedTurn.kind
                    || existingTurn.acceptedTurnId !== acceptedTurn.turnId) {
                    return { ok: false, error: 'invalid-params' };
                }
            }
            if (acceptedTurn && targetExecutionRunId === null) {
                await reconcileAutonomousExchangeAcceptedTurnInTx(tx, {
                    sessionId: params.sessionId, turnId: acceptedTurn.turnId,
                });
            } else if (acceptedTurn && targetExecutionRunId !== null && runExchangeCause === 'agent_session' && runExchangeRootSessionId && runExchangeRootLocalId
                && acceptedTurn.kind !== 'steer') {
                await reconcileAutonomousExchangeAcceptedTurnInTx(tx, {
                    sessionId: params.sessionId, turnId: acceptedTurn.turnId, targetExecutionRunId,
                });
            }
        }
        if (publishedTurn && params.existing.replyDisposition != null) {
            await projectSessionInputRepliesFromTurnInTx(tx, publishedTurn, params.localId);
        }
    }
    const readyProjection = committed.didWrite
        ? await updateSessionMessageActivityProjection(tx, {
            sessionId: params.sessionId,
            created: committed.message,
            trustedSessionEventType: resolveReadyProjectionEventType({
                actorUserId: params.actorUserId,
                sessionOwnerId: session.accountId,
                content,
            }),
        })
        : undefined;

    if (committed.message) {
        if (!retiredRunInput) await tx.sessionPendingMessage.delete({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.localId } },
        });
    } else {
        // No message row proves this delivery, so its own entry does: the text goes, the identity stays.
        await tx.sessionPendingMessage.update({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.localId } },
            data: {
                ...pendingDeliveryStatusToPersistence({ status: "discarded", reason: params.target.reason }),
                discardedAt: new Date(),
                content: content.t === "plain" ? { t: "plain", v: null } : { t: "encrypted", c: "" },
                usageTimingV1: getActivePrismaRuntime().DbNull,
                deliveryFailure: getActivePrismaRuntime().DbNull,
                ...(committed.requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1: committed.requestEqualityEvidenceV1 } : {}),
            },
        });
    }
    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({
        tx,
        sessionId: params.sessionId,
        requestId: params.localId,
    });

    const previousDeliveryStatus = readPendingDeliveryStatus(params.existing);
    const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
        tx,
        sessionId: params.sessionId,
        ...pendingQueueCountChange(params.existing.targetExecutionRunId, previousDeliveryStatus, { status: "discarded", reason: params.target.reason }),
        meaningfulActivityAt: committed.didWrite ? committed.message.createdAt : undefined,
    });
    const recipientCursorsMessage = committed.message && (committed.didWrite || committed.didUpdate)
        ? await markSessionProjectionRecipientsChanged({
            tx,
            sessionId: params.sessionId,
            hint: { lastMessageSeq: committed.message.seq, lastMessageId: committed.message.id },
            memoryLocalityChanged: false,
        })
        : [];

    return {
        ok: true,
        pendingVersion,
        pendingCount,
        pendingBlockedCount,
        recipientCursors,
        recipientCursorsPending: recipientCursors,
        recipientCursorsMessage,
        didWrite: committed.didWrite,
        didUpdate: committed.didUpdate,
        ...(committed.message ? { message: committed.message } : {}),
        ...(readyProjection ? { readyProjection } : {}),
    };
}

export async function resolveAcceptedPendingDelivery(params: {
    usageTimingV1?: UsageTimingBoundsV1 | null;
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    expectedSidechainId?: string | null;
    localId: string;
    publisherAuthority: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    diagnosticCorrelationId?: string;
    acceptedDelivery?: SessionMessageAcceptedDeliveryContentV1;
    acceptedTurn?: SessionMessageAcceptedTurnV1;
    localCommandFailure?: SessionRuntimeIssueV1;
}): Promise<ResolveAcceptedPendingDeliveryResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const acceptedDelivery = params.acceptedDelivery === undefined
        ? undefined : SessionMessageAcceptedDeliveryContentV1Schema.safeParse(params.acceptedDelivery);
    if (acceptedDelivery !== undefined && !acceptedDelivery.success) return { ok: false, error: "invalid-params" };
    const acceptedTurn = params.acceptedTurn === undefined
        ? undefined : SessionMessageAcceptedTurnV1Schema.safeParse(params.acceptedTurn);
    if (acceptedTurn !== undefined && !acceptedTurn.success) return { ok: false, error: "invalid-params" };
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const sidechain = params.expectedSidechainId == null ? null : SidechainIdSchema.safeParse(params.expectedSidechainId);
    if (sidechain !== null && !sidechain.success) return { ok: false, error: "invalid-params" };
    const expectedSidechainId = sidechain?.data ?? null;
    if ((targetExecutionRunId === null) !== (expectedSidechainId === null)) return { ok: false, error: "invalid-params" };
    const localId = readPendingLocalId(params.localId) ?? "";
    if (!actorUserId || !sessionId || !localId) {
        return { ok: false, error: "invalid-params" };
    }

    try {
        return await rejoinPendingDeliveryResolutionRace(() => inTx(async (tx) => pendingPublicationResult<ResolveAcceptedPendingDeliveryResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const result: PendingPublicationFields<ResolveAcceptedPendingDeliveryResult> = await (async () => {
                if (!await hasExactCurrentPublisherAuthorityInTx(
                    tx,
                    params.publisherAuthority,
                    actorUserId,
                    sessionId,
                    undefined,
                    { admittedWork: true },
                )) {
                    // Preserve the existing outward visibility classification
                    // only on refusal; an admitted publisher never re-enters ACL.
                    const visible = await resolveStructuralSessionAccess(tx, { accountId: actorUserId, sessionId });
                    return { ok: false, error: visible ? "forbidden" : "session-not-found" } as const;
                }
                const existing = await tx.sessionPendingMessage.findUnique({
                    where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                    select: {
                        targetExecutionRunId: true,
                        status: true,
                        deliveryState: true,
                        deliveryBlockedReason: true,
                        discardedReason: true,
                        messageRole: true,
                        content: true,
                        usageTimingV1: true,
                        requestedAction: true,
                        providerAction: true,
                        position: true,
                        inputAdmissionReceipt: true,
                        requestEqualityEvidenceV1: true,
                        replyDisposition: true,
                    },
                });

                if (!existing) {
                    const committed = await tx.sessionMessage.findFirst({
                        where: {
                            sessionId,
                            localId,
                            sidechainId: expectedSidechainId,
                            OR: [
                                { messageRole: "user" },
                                { messageRole: null },
                            ],
                        },
                        select: { contentBytes: true, id: true, seq: true, localId: true, sidechainId: true, targetExecutionRunId: true, messageRole: true, content: true, inputAdmissionReceipt: true, authorAccountId: true, deliveryResolution: true, createdAt: true, updatedAt: true },
                    }).then(row => decodeStoredSessionMessage(row));
                    if (!committed) {
                        return { ok: false, error: "not-found" } as const;
                    }
                    if (committed.targetExecutionRunId !== targetExecutionRunId) {
                        return { ok: false, error: "transcript-conflict" } as const;
                    }
                    if (targetExecutionRunId !== null && hasConflictingPendingRunRecipient(
                        committed.content as PrismaJson.SessionMessageContent, targetExecutionRunId, 'stored',
                    )) {
                        return { ok: false, error: "transcript-conflict" } as const;
                    }

                    return {
                        ok: true,
                        ...(await readCurrentPendingMutationState(tx, sessionId)),
                        didResolve: false,
                        message: {
                            id: committed.id,
                            seq: committed.seq,
                            localId: committed.localId ?? localId,
                            sidechainId: committed.sidechainId,
                            inputAdmissionReceipt: readStoredSessionInputAdmissionReceipt(committed.inputAdmissionReceipt) ?? null,
                            authorAccountId: committed.authorAccountId,
                            messageRole: parseSessionMessageRole(committed.messageRole),
                            content: committed.content as PrismaJson.SessionMessageContent,
                            deliveryResolution: readStoredSessionMessageDeliveryResolutionV1(committed.deliveryResolution),
                            createdAt: committed.createdAt,
                            updatedAt: committed.updatedAt,
                        },
                    } as const;
                }

                if (isPendingDeliveryRetainedResolutionV1(existing)) {
                    return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didResolve: true } as const;
                }
                if (!await isSessionInputTargetCurrentForPublisherInTx(tx, existing.inputAdmissionReceipt, params.publisherAuthority)) {
                    return { ok: false, error: "forbidden" } as const;
                }
                if (targetExecutionRunId !== null) {
                    // Publisher registration can mark a previously dispatched claim uncertain while its Agent is still finishing.
                    const settlingUncertainClaim = existing.deliveryState === "blocked"
                        && existing.deliveryBlockedReason === "delivery_outcome_uncertain"
                        && existing.providerAction !== null;
                    if (existing.status !== "queued" || (existing.deliveryState !== "delivering" && !settlingUncertainClaim)) {
                        return { ok: false, error: "not-materialized" } as const;
                    }
                    const content = existing.content as PrismaJson.SessionPendingMessageContent;
                    if (content.t === "plain" && (
                        hasConflictingPendingRunRecipient(content, targetExecutionRunId, 'stored')
                        || readSessionInputRequest(readPlainMessageMeta(content), 'stored') !== null
                    )) return { ok: false, error: "transcript-conflict" } as const;
                }
                if (!canTransitionPendingDeliveryStatus(existing, { status: "resolved", reason: "provider_accepted" })) {
                    return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didResolve: false };
                }

                const requestedAction = PendingRequestedActionV1StoredSchema.safeParse(existing.requestedAction);
                const isExactAction = requestedAction.success && requestedAction.data.kind !== "enqueue";
                // The provider claim establishes queue order before dispatch. Settlement
                // consumes that decision even if the earlier held original is still queued.
                const hasProviderClaim = existing.providerAction !== null
                    && isPendingDeliveryProviderEffectPossibleV1(readPendingDeliveryStatus(existing));
                const earlierUnresolved = hasProviderClaim || isExactAction ? [] : await tx.sessionPendingMessage.findMany({
                    where: {
                        sessionId,
                        targetExecutionRunId,
                        status: "queued",
                        position: { lt: existing.position },
                        AND: ordinaryPendingMessageWhere(),
                    },
                    select: { status: true, targetExecutionRunId: true, deliveryState: true, deliveryBlockedReason: true, providerAction: true,
                        inputAdmissionReceipt: true, autonomousExchangeCause: true, deliveryFailure: true },
                });
                for (const row of earlierUnresolved) {
                    if (isUnavailablePendingProviderPredecessor(targetExecutionRunId, row)) continue;
                    if (!await isRetainedPendingContextForPublisherInTx(tx, row, params.publisherAuthority)) {
                        return { ok: false, error: "blocked-by-earlier-pending" } as const;
                    }
                }

                const resolved = await commitResolvedPendingDelivery(tx, {
                    actorUserId,
                    sessionId,
                    localId,
                    existing,
                    expectedSidechainId,
                    target: { status: "resolved", reason: "provider_accepted" },
                    ...(acceptedDelivery === undefined ? {} : { acceptedDelivery: acceptedDelivery.data }),
                    deliveryUsageTimingV1: params.usageTimingV1,
                    ...(acceptedTurn === undefined ? {} : { acceptedTurn: acceptedTurn.data }),
                    localCommandFailure: params.localCommandFailure,
                });
                if (!resolved.ok) return resolved;
                return { ...resolved, didResolve: true };
            })();
            return await withTargetPendingStateInTx(tx, sessionId, targetExecutionRunId, result);
        }), { transactionClass: "pending-provider-acceptance" }));
    } catch (error) {
        const acquisitionUnavailable = isTransactionAcquisitionUnavailableError(error);
        if (isTransactionStorageError(error)) {
            reportPendingOperationError({
                operation: "provider-acceptance",
                sessionId,
                localId,
                diagnosticCorrelationId: params.diagnosticCorrelationId,
                ...(acquisitionUnavailable ? { prismaCode: "P2028" } : {}),
                error,
            }, acquisitionUnavailable
                ? "pending delivery transaction acquisition failed"
                : "pending delivery transaction temporarily unavailable");
            return {
                ok: false,
                error: "transaction-unavailable",
                retryAfterMs: PENDING_TRANSACTION_RETRY_AFTER_MS,
                ...(params.diagnosticCorrelationId ? { correlationId: params.diagnosticCorrelationId } : {}),
            };
        }
        return { ok: false, error: "internal" };
    }
}

export type BlockPendingDeliveryResult =
    | { ok: true; targetPendingState?: TargetPendingState; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; didUpdate: boolean }
    | { ok: false; error: "session-not-found" | "forbidden" | "invalid-params" | "not-found" | "delivery-settlement-conflict" | "internal" };

export async function blockPendingDelivery(params: {
    actorUserId: string;
    sessionId: string;
    authentication?: SessionAccessAuthentication;
    targetExecutionRunId?: string | null;
    publisherAuthority?: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    localId: string;
    reason: PendingDeliveryBlockedReason | 'preparation_pending';
    claimUpdatedAt?: number;
    runtimeIssueV1?: SessionRuntimeIssueV1;
    onlyIfUnclaimed?: true;
    onlyIfUndispatched?: true;
}): Promise<BlockPendingDeliveryResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";
    const reason = params.reason === 'preparation_pending' ? params.reason : normalizePendingDeliveryBlockedReason(params.reason);

    if (!actorUserId || !sessionId || !localId || !reason) return { ok: false, error: "invalid-params" };
    if (reason === 'preparation_pending' && params.claimUpdatedAt === undefined) {
        return { ok: false, error: "invalid-params" };
    }

    const publisher = params.publisherAuthority;
    const homePublisher = publisher && 'kind' in publisher;
    const requiresPublisher = targetExecutionRunId !== null || homePublisher || reason === 'preparation_pending';
    const admittedPublisher = requiresPublisher ? publisher : undefined;
    if (params.authentication && !admittedPublisher) {
        const decision = await resolveSessionAccessForOperation(db, {
            accountId: actorUserId,
            sessionId,
            authentication: params.authentication,
            capability: "editSessionRecords",
        });
        if (decision.status !== "allowed") return { ok: false, error: "session-not-found" };
    } else if (!admittedPublisher) {
        const access = await resolveStructuralSessionAccess(db, { accountId: actorUserId, sessionId });
        if (!access) return { ok: false, error: "session-not-found" };
        if (access.level !== "owner") return { ok: false, error: "forbidden" };
    }

    try {
        return await inTx(async (tx) => pendingPublicationResult<BlockPendingDeliveryResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const result: PendingPublicationFields<BlockPendingDeliveryResult> = await (async () => {
                if (requiresPublisher && (!admittedPublisher
                    || !await hasExactCurrentPublisherAuthorityInTx(tx,
                        admittedPublisher, actorUserId, sessionId, undefined, { admittedWork: true }))) {
                    const visible = await resolveStructuralSessionAccess(tx, { accountId: actorUserId, sessionId });
                    return { ok: false, error: visible ? "forbidden" : "session-not-found" } as const;
                }
                if (targetExecutionRunId === null && reason === "session_input_target_unavailable") {
                    const blocked = await blockUnclaimedPendingInputInTx(tx, sessionId, localId, 'session_input_target_unavailable');
                    if (blocked === 'not-found') return { ok: false, error: 'not-found' } as const;
                    if (blocked === 'conflict') return { ok: false, error: 'delivery-settlement-conflict' } as const;
                    if (blocked === 'unchanged') {
                        return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didUpdate: false } as const;
                    }
                    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
                    const state = await applyPendingSessionStateChange({ tx, sessionId, pendingBlockedCountDelta: 1 });
                    return { ok: true, ...state, didUpdate: true } as const;
                }
                const existing = await tx.sessionPendingMessage.findUnique({
                    where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                    select: {
                        status: true,
                        deliveryState: true,
                        deliveryBlockedReason: true,
                        discardedReason: true,
                        requestedAction: true,
                        providerAction: true,
                        updatedAt: true,
                        replyProgress: true,
                        inputAdmissionReceipt: true,
                        deliveryFailure: true,
                    },
                });
                if (!existing) return { ok: false, error: "not-found" } as const;
                if (admittedPublisher && !await isSessionInputTargetCurrentForPublisherInTx(tx,
                    existing.inputAdmissionReceipt, admittedPublisher)) {
                    return { ok: false, error: "forbidden" } as const;
                }
                if (reason === "host_retired_before_dispatch" && (existing.status !== "queued"
                    || existing.deliveryState !== "delivering" && !(existing.deliveryState === "blocked"
                        && existing.deliveryBlockedReason === "host_retired_before_dispatch"))) {
                    // A delayed retiring host cannot turn a successor's
                    // uncertainty (or a terminal disposition) into replay proof.
                    return { ok: false, error: "delivery-settlement-conflict" } as const;
                }
                if (reason === RETURNED_CONDITIONAL_STEER_REASON || reason === 'preparation_pending') {
                    const requestedAction = PendingRequestedActionV1StoredSchema.safeParse(existing.requestedAction);
                    const preparationPending = reason === 'preparation_pending';
                    if (
                        existing.status === "queued"
                        && existing.deliveryState === null
                        && existing.providerAction === null
                        && (preparationPending || existing.deliveryBlockedReason === reason && requestedAction.success
                            && isConditionalPendingSteerClaim({ requestedAction: requestedAction.data, providerAction: 'steer' }))
                    ) {
                        return {
                            ok: true,
                            ...(await readCurrentPendingMutationState(tx, sessionId)),
                            didUpdate: false,
                        } as const;
                    }
                    if (
                        existing.status !== "queued"
                        || existing.deliveryState !== "delivering"
                        || (preparationPending ? existing.updatedAt.getTime() !== params.claimUpdatedAt
                            : !requestedAction.success || !isConditionalPendingSteerClaim({
                                requestedAction: requestedAction.data,
                                providerAction: existing.providerAction,
                            }))
                    ) {
                        return { ok: false, error: "delivery-settlement-conflict" } as const;
                    }
                    const nextUpdatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
                    const updated = await tx.sessionPendingMessage.updateMany({
                        where: {
                            sessionId,
                            localId,
                            status: "queued",
                            deliveryState: "delivering",
                            targetExecutionRunId,
                            deliveryBlockedReason: existing.deliveryBlockedReason,
                            providerAction: existing.providerAction,
                            updatedAt: existing.updatedAt,
                        },
                        data: {
                            deliveryState: null,
                            deliveryBlockedReason: preparationPending ? null : reason,
                            providerAction: null,
                            updatedAt: nextUpdatedAt,
                        },
                    });
                    if (updated.count !== 1) {
                        return { ok: false, error: "delivery-settlement-conflict" } as const;
                    }
                    await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
                    const state = await applyPendingSessionStateChange({ tx, sessionId });
                    return { ok: true, ...state, didUpdate: true } as const;
                }
                const current = readPendingDeliveryStatus(existing);
                const exactQuotaStop = reason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                    && params.runtimeIssueV1?.source === 'usage_limit'
                    && params.runtimeIssueV1.code === INPUT_STOPPED_BEFORE_READ;
                const exactReconnect = current.status === 'blocked' && current.reason === reason
                    && reason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                    && isPendingReconnectIssue(params.runtimeIssueV1?.code);
                const refinesRefusal = exactQuotaStop || exactReconnect;
                if (refinesRefusal) {
                    const previous = SessionRuntimeIssueV1Schema.safeParse(existing.deliveryFailure).data;
                    const accepted = SessionMessageReplyProgressV1Schema.safeParse(existing.replyProgress).data?.acceptedTurnId;
                    if (targetExecutionRunId !== null || accepted || current.status !== 'blocked' || current.reason !== reason
                        || !previous || previous.occurredAt !== params.runtimeIssueV1?.occurredAt
                        || (exactQuotaStop ? previous.source !== 'usage_limit' : !isSessionCredentialRefusal(previous))) {
                        return { ok: false, error: 'delivery-settlement-conflict' } as const;
                    }
                    if (previous.code === params.runtimeIssueV1?.code) {
                        return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didUpdate: false };
                    }
                }

                // A definite refusal ends an automatic input. Typed input keeps its place for the person.
                const retireAutomaticInput = !refinesRefusal && isHostSentLocalId(localId)
                    && (reason === "provider_rejected_before_acceptance" || reason === "provider_unavailable_before_acceptance");
                const target = retireAutomaticInput ? { status: "discarded", reason } as const : { status: "blocked", reason } as const;
                if (current.status === "discarded"
                    || (retireAutomaticInput && current.status === "blocked" && isPendingDeliveryProviderEffectPossibleV1(current))
                    || (!refinesRefusal && !isPendingDeliveryStatusTransitionAllowedV1(current, target))) {
                    return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didUpdate: false };
                }
                if (params.onlyIfUndispatched && (existing.status !== "queued"
                    || !(existing.deliveryState === null && existing.providerAction === null
                        || existing.deliveryState === "blocked" && existing.deliveryBlockedReason === "host_retired_before_dispatch"))) {
                    return { ok: false, error: "delivery-settlement-conflict" } as const;
                }
                const alreadyBlocked = !refinesRefusal && existing.deliveryState === "blocked" && existing.deliveryBlockedReason === reason;
                if (alreadyBlocked && params.onlyIfUnclaimed) return { ok: false, error: "delivery-settlement-conflict" } as const;
                const deliveryFailure = params.runtimeIssueV1 ? projectSessionRuntimeIssueMetadataV1(params.runtimeIssueV1) : undefined;
                if (!alreadyBlocked) {
                    const persisted = pendingDeliveryStatusToPersistence(target);
                    const { count } = await tx.sessionPendingMessage.updateMany({
                        where: {
                            sessionId,
                            localId,
                            targetExecutionRunId,
                            ...(params.onlyIfUnclaimed ? {
                                status: "queued" as const,
                                deliveryState: null,
                                providerAction: null,
                                updatedAt: existing.updatedAt,
                            } : {}),
                            ...(params.onlyIfUndispatched ? {
                                status: "queued" as const,
                                deliveryState: existing.deliveryState,
                                deliveryBlockedReason: existing.deliveryBlockedReason,
                                providerAction: existing.providerAction,
                                updatedAt: existing.updatedAt,
                            } : {}),
                        },
                        data: {
                            ...persisted,
                            ...(refinesRefusal ? { updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)) } : {}),
                            ...(target.status === "discarded" ? { discardedAt: new Date() } : {}),
                            deliveryFailure: deliveryFailure ?? getActivePrismaRuntime().DbNull,
                        },
                    });
                    if (count !== 1) return { ok: false, error: "delivery-settlement-conflict" } as const;
                }
                const progress = SessionMessageReplyProgressV1Schema.safeParse(existing.replyProgress);
                const definitiveRefusal = reason === 'provider_rejected_before_acceptance' || reason === 'team_access_removed';
                const waitsForSuccessor = targetExecutionRunId === null && isPendingDeliveryAwaitingSuccessorV1(alreadyBlocked
                    ? normalizePendingDeliveryStatusV1(existing)
                    : { ...target, ...(deliveryFailure ? { runtimeIssueV1: deliveryFailure } : {}) });
                if (!waitsForSuccessor && !refinesRefusal && reason !== 'delivery_outcome_uncertain'
                    && (params.runtimeIssueV1 || definitiveRefusal)
                    && progress.success
                    && (progress.data.workflow
                        ? localId === deriveWorkflowSessionInputLocalIdV2(progress.data.workflow)
                        : definitiveRefusal && params.runtimeIssueV1 !== undefined)) {
                    await settleUnacceptedSessionInputReplyInTx(tx, sessionId, localId, 'failed', params.runtimeIssueV1);
                }
                if (alreadyBlocked) {
                    return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didUpdate: false };
                }
                await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });

                const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
                    tx,
                    sessionId,
                    ...pendingQueueCountChange(targetExecutionRunId, current, target),
                });
                return { ok: true, pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, didUpdate: true };
            })();
            return await withTargetPendingStateInTx(tx, sessionId, targetExecutionRunId, result);
        }));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type SendPendingDeliveryAsNewResult =
    | {
        ok: true;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursors: RecipientCursor[];
        didWrite: boolean;
        activationTarget?: PendingActivationTarget;
        newLocalId: string;
      }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "delivery-settlement-conflict" | "identity-conflict" | "internal" };

export async function sendPendingDeliveryAsNew(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    authentication: SessionAccessAuthentication;
}): Promise<SendPendingDeliveryAsNewResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";

    if (!actorUserId || !sessionId || !localId) {
        return { ok: false, error: "invalid-params" };
    }
    const newLocalId = derivePendingSendAsNewLocalId(sessionId, localId);

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await inPendingQueuePositionTx(sessionId, async (tx) => pendingPublicationResult<SendPendingDeliveryAsNewResult>(async () => {
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                select: {
                    status: true,
                    deliveryState: true,
                    deliveryBlockedReason: true,
                    discardedReason: true,
                    messageRole: true,
                    content: true,
                    position: true,
                    usageTimingV1: true,
                    requestedAction: true,
                    authorAccountId: true,
                    inputAdmissionReceipt: true,
                    requestEqualityEvidenceV1: true,
                    requesterBootstrap: true,
                    replyProgress: true,
                },
            });
            if (!existing) return { ok: false, error: "not-found" } as const;
            const existingStatus = readPendingDeliveryStatus(existing);
            const alreadyResent = existingStatus.status === "discarded" && existingStatus.reason === "resent_as_new";
            if (!alreadyResent && !projectPendingDeliveryRecovery(existingStatus, existing.replyProgress).canSendAsNew) {
                return { ok: false, error: "delivery-settlement-conflict" } as const;
            }

            const replacement = await tx.sessionPendingMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId: newLocalId } },
                select: { targetExecutionRunId: true, status: true, deliveryState: true, messageRole: true, content: true, requestedAction: true },
            });
            const replacementAction = { v: 1, kind: "enqueue" } as const;
            const cloudRequester = readHomeCloudPendingRequester(existing.requesterBootstrap);
            // A replacement gets a new delivery and keeps its original admitted picture custody.
            if (cloudRequester && readPlainMessageMeta(existing.content)?.[HOME_PICTURE_UPLOAD_IDS_META_KEY] !== undefined
                && (cloudRequester.accountId !== actorUserId
                    || cloudRequester.authentication?.embedVisitorCredentialId !== params.authentication.embedVisitorCredentialId)) {
                return { ok: false, error: "forbidden" } as const;
            }
            if (alreadyResent) {
                if (
                    replacement
                    && replacement.targetExecutionRunId === targetExecutionRunId
                    && replacement.status === "queued"
                    && replacement.deliveryState === null
                    && replacement.messageRole === existing.messageRole
                    && isDeepStrictEqual(replacement.content, existing.content)
                    && isDeepStrictEqual(normalizePendingRequestedActionV1(replacement.requestedAction, 'stored'), replacementAction)
                ) {
                    return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didWrite: false, newLocalId };
                }
                return { ok: false, error: "identity-conflict" } as const;
            }
            if (replacement) return { ok: false, error: "identity-conflict" } as const;
            const transcriptCollision = await tx.sessionMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId: newLocalId } },
                select: { id: true },
            });
            if (transcriptCollision) return { ok: false, error: "identity-conflict" } as const;

            const persisted = pendingDeliveryStatusToPersistence({ status: "discarded", reason: "resent_as_new" });
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId, localId } },
                data: {
                    ...persisted,
                    discardedAt: new Date(),
                },
            });
            await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
            const session = await tx.session.findUniqueOrThrow({ where: { id: sessionId },
                select: { id: true, accountId: true, runtimeMachineTarget: true, active: true } });
            // The Home's own provider acts for whoever wrote it. A computer's key packet stays with the first delivery.
            await tx.sessionPendingMessage.create({
                data: {
                    sessionId,
                    localId: newLocalId,
                    targetExecutionRunId,
                    messageRole: existing.messageRole,
                    content: existing.content,
                    usageTimingV1: existing.usageTimingV1 ?? getActivePrismaRuntime().DbNull,
                    requestedAction: replacementAction,
                    predecessorLocalId: localId,
                    status: "queued",
                    // The person repeats this message, so it keeps its place before later ones.
                    position: existing.position,
                    authorAccountId: existing.authorAccountId,
                    ...(cloudRequester ? { requesterBootstrap: storeHomeCloudPendingRequester(cloudRequester) } : {}),
                    ...(existing.inputAdmissionReceipt == null
                        ? {}
                        : { inputAdmissionReceipt: (targetExecutionRunId === null
                            ? placeInputAdmissionReceipt(existing.inputAdmissionReceipt, readRetainedSessionMachineBinding(session)) : undefined)
                            ?? existing.inputAdmissionReceipt }),
                },
            });

            // Sending it again is the person's own request: a stopped Session starts for it, as for Deliver and resume.
            const activationTarget = targetExecutionRunId === null && !session.active ? await armPendingActivationAuthorizationInTx({
                tx, sessionId, requestId: newLocalId, currentAccess: accessDecision.access, resumeWhenAvailable: true,
                askedByOwner: accessDecision.access.level === "owner" && !asksWithLimitedAccess(params.authentication),
                askedWithLimitedAccess: asksWithLimitedAccess(params.authentication),
            }) : undefined;
            const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
                tx,
                sessionId,
                activationTarget,
                ...pendingQueueCountChange(targetExecutionRunId, existingStatus, { status: "queued" }),
            });
            return { ok: true, pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, didWrite: true, newLocalId,
                ...(activationTarget ? { activationTarget } : {}) };
        }));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type MarkPendingDeliveryHandledResult =
    | {
        ok: true;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        recipientCursors: RecipientCursor[];
        recipientCursorsPending?: RecipientCursor[];
        recipientCursorsMessage?: RecipientCursor[];
        didResolve: boolean;
        didWrite?: boolean;
        didUpdate?: boolean;
        message?: PendingTranscriptMessage;
        readyProjection?: SessionReadyProjectionUpdate;
      }
    | {
        ok: false;
        error: PendingSessionAccessError | "forbidden" | "invalid-params" | "transcript-conflict" | "turn-publication-pending" | "internal";
        pendingStateChanged?: boolean;
        pendingVersion?: number;
        pendingCount?: number;
        pendingBlockedCount?: number;
        recipientCursors?: RecipientCursor[];
      };

export async function markPendingDeliveryHandled(params: {
    actorUserId: string;
    sessionId: string;
    localId: string;
    authentication: SessionAccessAuthentication;
}): Promise<MarkPendingDeliveryHandledResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const localId = readPendingLocalId(params.localId) ?? "";

    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await rejoinPendingDeliveryResolutionRace(() => inTx(async (tx) => pendingPublicationResult<MarkPendingDeliveryHandledResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId: null },
                select: {
                    status: true,
                    deliveryState: true,
                    deliveryBlockedReason: true,
                    discardedReason: true,
                    messageRole: true,
                    content: true,
                    usageTimingV1: true,
                    requestedAction: true,
                    position: true,
                    inputAdmissionReceipt: true,
                    requestEqualityEvidenceV1: true,
                },
            });
            if (!existing || !canTransitionPendingDeliveryStatus(existing, { status: "resolved", reason: "manual_handled" })) {
                return { ok: true, ...(await readCurrentPendingMutationState(tx, sessionId)), didResolve: false };
            }

            const resolved = await commitResolvedPendingDelivery(tx, {
                actorUserId,
                sessionId,
                localId,
                existing,
                target: { status: "resolved", reason: "manual_handled" },
            });
            if (!resolved.ok) return resolved;
            return { ...resolved, didResolve: true };
        })));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type DismissPendingDeliveryResult =
    | { ok: true; didDismiss: boolean; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "delivery-settlement-conflict" | "internal" };

export async function dismissPendingDelivery(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    now?: Date;
    authentication: SessionAccessAuthentication;
}): Promise<DismissPendingDeliveryResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";
    const now = params.now instanceof Date ? params.now : new Date();
    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await rejoinPendingDeliveryResolutionRace(() => inTx(async (tx) => pendingPublicationResult<DismissPendingDeliveryResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                select: { status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true },
            });
            if (!existing) return { ok: false, error: "not-found" } as const;
            const status = readPendingDeliveryStatus(existing);
            if (status.status === "discarded" && status.reason === "dismissed_uncertain") {
                return { ok: true, didDismiss: false, ...(await readCurrentPendingMutationState(tx, sessionId)) } as const;
            }
            if (!isPendingDeliveryProviderEffectPossibleV1(status)) {
                return { ok: false, error: "delivery-settlement-conflict" } as const;
            }

            const persisted = pendingDeliveryStatusToPersistence({ status: "discarded", reason: "dismissed_uncertain" });
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId, localId } },
                data: {
                    ...persisted,
                    discardedAt: now,
                },
            });
            await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });
            const state = await applyPendingSessionStateChange({
                tx,
                sessionId,
                ...pendingQueueCountChange(targetExecutionRunId, status, { status: "discarded", reason: "dismissed_uncertain" }),
            });
            return { ok: true, didDismiss: true, ...state } as const;
        })));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type DiscardPendingMessageResult =
    | { ok: true; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; meaningfulActivityAt?: Date }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "delivery-settlement-conflict" | "internal" };

export async function discardPendingMessage(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    reason?: string;
    errorDetail?: import('@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1').PendingDeliveryFailureV1['errorDetail'];
    now?: Date;
    authentication: SessionAccessAuthentication;
}): Promise<DiscardPendingMessageResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";
    const reason = typeof params.reason === "string" ? params.reason : null;
    const now = params.now instanceof Date ? params.now : new Date();

    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };
    if (isPendingDeliveryArchivedUncertaintyReasonV1(reason)) {
        return { ok: false, error: "delivery-settlement-conflict" };
    }

    try {
        return await inTx(async (tx) => pendingPublicationResult<DiscardPendingMessageResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                select: { status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true,
                    inputAdmissionReceipt: true, replyProgress: true },
            });
            if (!existing) return { ok: false, error: "not-found" } as const;
            if (readPreparedFirstInputReceipt(existing.inputAdmissionReceipt)) return { ok: false, error: 'delivery-settlement-conflict' } as const;
            const reply = reason === 'session_input_cancelled'
                ? SessionMessageReplyProgressV1Schema.safeParse(existing.replyProgress).data
                : undefined;
            const workflow = reply?.workflow;
            const retiresWorkflowInput = workflow?.purpose === 'invocation' && localId === deriveWorkflowSessionInputLocalIdV2(workflow);
            if (retiresWorkflowInput && isPendingDeliveryRetainedResolutionV1(existing)) {
                return { ok: false, error: 'not-found' } as const;
            }
            // Workflow settlement and refused resume can only retire input still held by Home.
            if ((reason === 'resume_failed' || retiresWorkflowInput) && isOrdinaryPendingMutationFenced(existing)
                || retiresWorkflowInput && (reply?.acceptedTurnId || isPendingDeliveryArchivedUncertaintyReasonV1(existing.discardedReason))) {
                return { ok: false, error: 'delivery-settlement-conflict' } as const;
            }
            // The delivery transition below also serves explicit discard, which can dismiss claimed input.
            const target = { status: "discarded", reason } as const;
            if (readPendingDeliveryStatus(existing).status === "discarded" || !canTransitionPendingDeliveryStatus(existing, target)) {
                const session = await tx.session.findUnique({
                    where: { id: sessionId },
                    select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
                });
                return {
                    ok: true,
                    pendingVersion: session?.pendingVersion ?? 0,
                    pendingCount: session?.pendingCount ?? 0,
                    pendingBlockedCount: session?.pendingBlockedCount ?? 0,
                    recipientCursors: [],
                } as const;
            }

            const persisted = pendingDeliveryStatusToPersistence(target);
            await tx.sessionPendingMessage.update({
                where: { sessionId_localId: { sessionId, localId } },
                data: {
                    ...persisted,
                    discardedAt: now,
                    ...(reason === 'resume_failed' ? { deliveryFailure: { code: 'resume_failed', ...(params.errorDetail ? { errorDetail: params.errorDetail } : {}) } } : {}),
                },
            });
            await settleUnacceptedSessionInputReplyInTx(tx, sessionId, localId, reason === 'resume_failed' ? 'failed' : 'cancelled',
                reason === 'resume_failed' ? projectPendingDeliveryFailureRuntimeIssueV1(params.errorDetail, now.getTime()) : undefined);
            await reconcilePendingActivationAuthorizationForRemovedRequestInTx({ tx, sessionId, requestId: localId });

            const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
                tx,
                sessionId,
                ...pendingQueueCountChange(targetExecutionRunId, readPendingDeliveryStatus(existing), target),
            });
            return { ok: true, pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, };
        }));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type RestorePendingMessageResult =
    | { ok: true; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; meaningfulActivityAt?: Date }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "not-found" | "delivery-settlement-conflict" | "internal" }
    | { ok: false; error: "transaction-unavailable"; retryAfterMs: number };

export async function restorePendingMessage(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    localId: string;
    authentication: SessionAccessAuthentication;
}): Promise<RestorePendingMessageResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const localId = readPendingLocalId(params.localId) ?? "";

    if (!actorUserId || !sessionId || !localId) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await inPendingQueuePositionTx(sessionId, async (tx) => pendingPublicationResult<RestorePendingMessageResult>(async () => {
            const existing = await tx.sessionPendingMessage.findUnique({
                where: { AND: ordinaryPendingMessageWhere(), sessionId_localId: { sessionId, localId }, targetExecutionRunId },
                select: { status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true, replyProgress: true,
                    targetExecutionRunId: true, requestedAction: true, deliveryFailure: true, inputAdmissionReceipt: true },
            });
            if (isCancelledPreparedFirstInput(existing) || readPreparedFirstResendRequired(existing)) {
                return { ok: false, error: 'delivery-settlement-conflict' } as const;
            }
            if (!existing || isPendingDeliveryRetainedResolutionV1(existing)) return { ok: false, error: "not-found" } as const;
            if (existing.status === 'discarded' && isPendingReplyRestoreBlocked(existing.replyProgress)) {
                return { ok: false, error: 'delivery-settlement-conflict' } as const;
            }
            if (existing.status === "discarded" && isPendingDeliveryArchivedUncertaintyReasonV1(existing.discardedReason)) {
                return { ok: false, error: "delivery-settlement-conflict" } as const;
            }
            if (isOrdinaryPendingMutationFenced(existing)) {
                return { ok: false, error: "delivery-settlement-conflict" } as const;
            }

            const target = { status: "queued" } as const;
            const previous = readPendingDeliveryStatus(existing);
            let reservedPosition: number | undefined;
            if (canTransitionPendingDeliveryStatus(existing, target) && previous.status !== "queued") {
                // A blocked message never left the queue and keeps its place.
                const position = previous.status === "discarded" ? await peekNextPendingQueuePosition(tx, sessionId) : undefined;
                reservedPosition = position;
                const sentAgain = isRefusedInputSentAgainByPerson(existing, params.authentication);
                const requestedAction = sentAgain || wasRefusedInputSentAgain(existing.requestedAction)
                    ? PendingRequestedActionV1StoredSchema.parse(existing.requestedAction ?? { v: 1, kind: "enqueue" }) : null;

                await tx.sessionPendingMessage.update({
                    where: { sessionId_localId: { sessionId, localId } },
                    data: {
                        ...pendingRequeuedDeliveryData(),
                        ...(requestedAction ? { requestedAction: storedRequestedAction(requestedAction, sentAgain) } : {}),
                        ...(position === undefined ? {} : { position }),
                    },
                });
            }

            const { pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, } = await applyPendingSessionStateChange({
                tx,
                sessionId,
                ...pendingQueueCountChange(targetExecutionRunId, previous, target),
                ...(reservedPosition !== undefined ? { pendingQueueSeq: reservedPosition } : {}),
            });
            return { ok: true, pendingVersion, pendingCount, pendingBlockedCount, recipientCursors, };
        }));
    } catch (error) {
        if (isTransactionStorageError(error)) {
            return { ok: false, error: "transaction-unavailable", retryAfterMs: PENDING_TRANSACTION_RETRY_AFTER_MS };
        }
        return { ok: false, error: "internal" };
    }
}

export type ReorderPendingMessagesResult =
    | { ok: true; didWrite: boolean; pendingVersion: number; pendingCount: number; pendingBlockedCount: number; recipientCursors: RecipientCursor[]; meaningfulActivityAt?: Date }
    | { ok: false; error: PendingSessionAccessError | "forbidden" | "invalid-params" | "internal" };

export async function reorderPendingMessages(params: {
    actorUserId: string;
    sessionId: string;
    targetExecutionRunId?: string | null;
    orderedLocalIds: string[];
    authentication: SessionAccessAuthentication;
}): Promise<ReorderPendingMessagesResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const target = parsePendingExecutionTarget(params.targetExecutionRunId);
    if (!target.ok) return target;
    const { targetExecutionRunId } = target;
    const orderedLocalIds = Array.isArray(params.orderedLocalIds) ? params.orderedLocalIds.filter(isPendingLocalId) : [];

    if (!actorUserId || !sessionId || orderedLocalIds.length === 0) return { ok: false, error: "invalid-params" };
    if (new Set(orderedLocalIds).size !== orderedLocalIds.length) return { ok: false, error: "invalid-params" };

    const accessDecision = await resolveSessionAccessForOperation(db, {
        accountId: actorUserId,
        sessionId,
        authentication: params.authentication,
        capability: "submitAgentInput",
    });
    if (accessDecision.status !== "allowed") return { ok: false, error: projectPendingSessionAccessError(accessDecision.status) };
    if (!accessDecision.access.capabilities.submitAgentInput) return { ok: false, error: "forbidden" };

    try {
        return await inTx(async (tx) => pendingPublicationResult<ReorderPendingMessagesResult>(async () => {
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
            const queued = await tx.sessionPendingMessage.findMany({
                where: { sessionId, targetExecutionRunId, status: "queued", AND: ordinaryPendingMessageWhere() },
                select: { id: true, localId: true, deliveryState: true, deliveryBlockedReason: true, position: true },
                orderBy: { position: "asc" },
            });
            if (queued.length !== orderedLocalIds.length) return { ok: false, error: "invalid-params" } as const;
            const orderedIndexByLocalId = new Map(orderedLocalIds.map((localId, index) => [localId, index]));
            const moves: Array<{ id: string; position: number }> = [];
            for (const [existingIndex, row] of queued.entries()) {
                const nextIndex = orderedIndexByLocalId.get(row.localId);
                if (nextIndex === undefined) return { ok: false, error: "invalid-params" } as const;
                if (nextIndex === existingIndex) continue;
                if (isOrdinaryPendingMutationFenced({ status: "queued", ...row })) {
                    // A provider-effect-possible row keeps its queue slot, so
                    // an ordering that would move it is invalid for the
                    // current queue rather than a settlement conflict.
                    return { ok: false, error: "invalid-params" } as const;
                }
                const position = queued[nextIndex].position;
                if (position !== row.position) moves.push({ id: row.id, position });
            }

            if (moves.length === 0) {
                return { ok: true, didWrite: false, ...(await readCurrentPendingMutationState(tx, sessionId)) } as const;
            }
            const { sql, identifier } = storageSql();
            const id = identifier("id");
            const position = identifier("position");
            const updatedAt = new Date();
            for (const chunk of portableQueryChunks({ values: moves, bindingsPerValue: 3, fixedBindings: 2 })) {
                const positions = sql.join(chunk.map(move => sql.sql`WHEN ${move.id} THEN ${move.position}`), " ");
                await tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("SessionPendingMessage")}
                    SET ${position} = CASE ${id} ${positions} ELSE ${position} END,
                        ${identifier("updatedAt")} = ${updatedAt}
                    WHERE ${identifier("sessionId")} = ${sessionId} AND ${id} IN (${sql.join(chunk.map(move => move.id))})
                `);
            }

            return { ok: true, didWrite: true, ...(await applyPendingSessionStateChange({ tx, sessionId })) } as const;
        }));
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type { MaterializeNextPendingMessageResult } from "@/app/session/pending/materializeNextPendingMessage";
export {
    mapPendingMaterializationError,
    materializeNextPendingMessage,
    materializeNextPendingMessageInTx,
} from "@/app/session/pending/materializeNextPendingMessage";
