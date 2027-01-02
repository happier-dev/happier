import { readRemainingNativeRequestCountsInTx } from '@/app/session/personal/pendingRequestAttention';
import type { RemainingNativeRequestCountsV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import type { ReadyAccountEncryptionTransitionFence } from '@/app/encryption/accountEncryptionTransition';
import { areAccountScopedWritesAllowedForFencedRow, readAccountScopedTargetWritesRejectionInTx } from '@/app/encryption/accountScopedWritePolicy';
import { readSessionOwnerContentWrites } from '@/app/session/metadata/sessionOwnerContentWrites';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, type AccountDisplayProfileRow } from "@/app/account/profile/accountDisplayProfile";
import { publishSessionUsageLimitWaitInTx } from './metadata/sessionUsageLimitWait';
import { createHash } from 'node:crypto';
import { eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { decodeSessionStoredContent, encodeSessionStoredContent, sessionStoredContentWhere, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { prepareSessionMessageToolOutputForWrite, SessionMessageToolOutputInvalidError } from '@/storage/sessionMessageToolOutput';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { type UsageTimingBoundsV1, type UsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { nextSessionUsageTiming } from './metadata/sessionUsageTiming';
import { normalizeSessionMessageContentForStorage, stripUnboundHomePictureCustody } from "@/app/session/normalizeSessionMessageContentForStorage";
import { addWaitingSessionTurnAncestorsInTx, projectSessionInputRepliesFromTurnInTx } from './messages/sessionMessageReply';
import * as z from 'zod/mini';
import { buildSessionInputAdmissionReceipt, isSameSessionInputAdmissionIssuer, readRetainedSessionMachineBinding, readStoredSessionInputAdmissionReceipt, SessionInputPermissionModesDisjointError } from "./messages/sessionInputAdmission";
import type { MachineReachDenialDetailsV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import type { MachineDriveCaller, VerifiedMachineDriveReach } from '@/app/machines/machineDriveReach';
import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { matchesAdmittedDirectModelChange, readAdmittedDirectModelChangeInTx, requiresDirectModelInstallationGrantInTx,
    writeDirectModelInstallationGrantInTx } from './secretGrants/directModelChange';
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { assertSessionCapabilityInTx, assertSessionOwnerInTx, buildSessionDeliveryAccessSelect, isSessionCollaborationEnabled, readSessionAccessProjectionContextInTx, readSessionDeliveryAccessInTx, readSessionMachineDriveRefusalInTx, resolveSessionAccessForOperation, type SessionCapabilityAssertion, type EffectiveSessionAccess, type SessionCapability, type SessionDeliveryAccess, type SessionDeliveryAccessRow } from "@/app/session/access/sessionAccess";
import { TEAM_PRINCIPAL_ROLES_V1 } from "@happier-dev/protocol/teams";
import type { TeamRole } from "@/storage/enums.generated";
import { isSessionTranscriptShareable } from "./sessionTranscriptPublicationPolicy";
import { buildSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { resolveCurrentSessionRecipientAccountIdsInTx } from "@/app/session/access/sessionRecipients";
import { markSessionProjectionRecipientsChanged, type SessionRecipientCursor, type SessionRecipientPublication } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import { sessionRecipientPublicationResult, type SessionRecipientPublicationResult } from "@/app/session/changeTracking/sessionRecipientPublicationResult";
import { writeLegacySessionTupleInTx } from "@/app/session/metadata/writeLegacySessionTuple";
import type { SessionCurrentViewPublicationSourceV1, SessionCurrentViewStoredPlacement } from "@/app/session/metadata/publishSessionCurrentViewUpdates";
import { resolveSessionAccountChangePublications } from "@/app/session/changeTracking/markAccountChangesForSessionAccounts";
import {
    acquireSessionAccountCursorLocksInTx,
    acquireSessionAccountCursorLocksWithMutationContextInTx,
    prepareSessionAccountCursorLocks,
} from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { sessionAccessGrantMutationCursorLockOptions } from "@/app/session/access/sessionAccessGrantService";
import { acquireSessionAccessTransitionCursorLocksInTx } from "@/app/session/access/sessionAccessTransitionEffects";
import { reconcileAutonomousExchangeAcceptedTurnInTx } from "@/app/session/pending/reconcileAutonomousExchangeAcceptedTurnInTx";
import { holdUnreadPendingAfterRefusalStopInTx } from "@/app/session/pending/pendingMessageService";
import { observeCreateSessionMessageStage } from "@/app/monitoring/metrics/sessionWriteMetrics";
import { db } from "@/storage/db";
import { afterTx, inReadSnapshot, inTx, transactionResult, type TransactionResult, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, isPrismaErrorCode, isPrismaUniqueConstraintError, prismaRuntime } from "@/storage/prisma";
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { readPrismaUniqueConstraint } from "@/storage/prismaErrors";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import type { SessionTranscriptSurfaceItemReferenceInputV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { log, warn } from "@/utils/logging/log";
import type { Prisma } from "@prisma/client";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { admitConcurrentInteractiveRunInTx } from "@/app/plans/accountPlanEntitlement";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { scheduleSessionPersonalEvent } from "@/app/session/personal/publishPersonalEvent";
import { buildSessionUserActionRequiredLifecycleOccurrence } from '../automations/automationSessionLifecycleCause';
import { readSessionFinishedTurnInTx, readSessionLatestTurnHelpersOutInTx, SESSION_FINISHED_TURN_SELECT } from './awareness/sessionManagerProjection';
import { readSessionManagerInTx } from './follow/sessionManagerService';
import { acceptSessionPersonalEventOnceInTx, canSessionFollowEventSelectAnyCandidate } from '@/app/session/personal/eventEligibility';
import { projectSessionFollowCandidatesFromRows, readSessionFollowCandidatesInTx, type SessionFollowCandidateRow, type SessionFollowCandidates } from '@/app/session/personal/followFacts';
import { SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT, agentEventLocalIdAttentionImpact, buildAgentEventLocalId, type SessionMessageAttentionImpact } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { AccountEncryptionMigrateSessionsDirectiveSchema, isAccountEncryptionMigrateRetainedSessionItem, type AccountEncryptionMigrateSessionsDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';
import { ExactSessionTurnEndMutationV1Schema, isSessionTurnEndNoticeIssueCode, SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE, SESSION_HOST_LOST_TURN_ISSUE_CODE, SessionTurnMutationActionV1Schema, SessionTurnMutationV1Schema, type SessionTurnMutationActionV1, type SessionTurnMutationDecisionV1, type SessionTurnMutationReceiptV1, type SessionTurnMutationV1, type SessionTurnHelpersOutV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { sanitizeSessionRuntimeIssueV1, type PrimaryTurnStatusV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { parseSessionRuntimeActivityProjectionFields, sessionRuntimeScheduledWakesEqual, SessionRuntimeActivitySnapshotSchema, SessionRuntimeScheduledWakeSchema, type SessionRuntimeScheduledWakeOutcome, type SessionRuntimeActivityState, type SessionRuntimeScheduledWake } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { SessionTranscriptObservationProvenanceV1Schema, isRecoveredHistoryTranscriptObservationProvenance, type SessionTranscriptObservationProvenanceV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import {
    SESSION_MESSAGE_PROVENANCE_META_KEY,
    settleSessionMessageProvenanceV1,
    stripSessionInputProtectedMeta,
    type SessionInputAdmissionReceiptV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1, SessionSharedMetadataV1Schema, SessionMetadataTuplePatchV1Schema, SessionMetadataInactiveModelIntentOwnerPatchV1Schema, SESSION_METADATA_LAYOUT_VERSION_V1, type SessionMetadataInactiveModelIntentExpectationV1, type SessionOwnerMetadataEnvelopeV1, type SessionMetadataOwnerMigrationPatchV1, type SessionMetadataOwnerPatchV1, type SessionMetadataInactiveModelIntentOwnerPatchV1, type SessionMetadataPublisherPreconditionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionUserActionRequiredOccurrenceV1Schema, type SessionNewAgentRequestV1, type SessionUserActionRequiredOccurrenceV1 } from '@happier-dev/protocol/sessions/userActionRequiredOccurrenceV1';
import { SessionDisplayProjectionV1Schema, validateSessionDisplayProjectionV1, type SessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { validateSessionOwnerDisplayEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { projectSessionDisplayForRecipient } from './metadata/sessionMetadataRecipientProjection';
import { mayBeMemoryIndexableMainTranscriptAppend, type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { isDeepStrictEqual } from "node:util";
import {
    scheduleSessionActivityRemoteAlerts,
    type SubmitSessionActivityRemoteAlertsParams,
} from "@/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts";
import { scheduleSessionTurnFollowAlertInTx, type SessionTurnFollowOccurrence } from '@/app/activity/remoteAlerts/scheduleSessionTurnFollowAlert';
import { parseSessionMessageSidechainId } from "./parseSessionMessageSidechainId";
import {
    type SessionReadCursorOperation,
} from "./readCursor/resolveSessionReadCursorOperation";
import { applyViewerReadCursorOperation, applyViewerReadCursorOperationInTx, type ApplyViewerReadCursorOperationResult } from "./personal/readState";
import { parseSessionMessageRole, readSuppliedMessageRole, resolveSessionMessageRole } from "./messageRole/resolveSessionMessageRole";
import type { CurrentSessionPublisherAuthority } from "@/app/presence/sessionPublisherPresence";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import { verifyCurrentMaterializedRunnerPrincipalInTx } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import {
    fenceExactCurrentPublisherAuthorityInTx,
    readExactCurrentPublisherSessionInTx,
    hasExactCurrentPublisherAuthorityInTx,
    type HomeSessionPublisherAuthority,
} from "./pending/hasExactCurrentPublisherAuthorityInTx";
import {
    compareSessionMessageContentAndRole,
    admitSessionTranscriptSurfaceItemReferenceInTx,
    resolveSurvivingSessionMessageAuthorAccountIdInTx,
    validateSessionTranscriptWriteAuthorityInTx,
    validateSessionTranscriptStoredContent,
    writeSessionTranscriptMessageInTx,
    type SessionTranscriptStoragePolicy,
    type SessionTranscriptWriteRejectionCode,
} from "./sessionTranscriptWrite";
import { isSessionTranscriptKeptOutsideHome, isSessionTranscriptWriteAuthorityAllowed } from "./sessionTranscriptMessageInsert";
import { parseStoredSessionTurnFacts, parseStoredSessionTurnTranscriptAnchors } from "./turns/parseSessionTurnState";
import { deriveSessionTurnTranscriptAnchorProjection } from "./turns/sessionTurnTranscriptAnchorProjection";
import { decideSessionTurnMutation, isSessionStopCredentialRefusal, isSessionStopEligibleRefusal, resolveSessionTurnTerminalStatus } from "./turns/decideSessionTurnMutation";
import {
    applySessionTranscriptPublicationCeilingToProjection,
    buildSessionMessagePublicationWhere,
    SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    type SessionTranscriptPublicationFields,
    type SessionTranscriptPublicationRecipientProjectionRow,
} from "./sessionTranscriptPublicationPolicy";
import { createPlainTranscriptRecordReader, resolveMessageAttentionImpact, type PlainTranscriptRecordReader } from "./messageAttentionImpact";
import {
    isTerminalPrimaryTurnStatus,
    maxReadSeq,
    normalizeReadSeq,
    parseStoredPrimaryTurnStatus,
} from "./readCursor/manualUnreadBoundary";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { markAccountChanged, markSessionAccountsChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import {
    canRetainEncryptedStepSessionOwnerMetadata,
    parsePersistedSessionOwnerMetadataEnvelopeV1,
    resolveStoredSessionOwnerMetadataMode,
} from "@/app/session/metadata/sessionOwnerMetadataPersistence";
import {
    admitSessionLifecycleAutomationRunsTx,
    prepareSessionLifecyclePoolSelections,
    type SessionLifecyclePoolSelections,
    type SessionLifecyclePoolTransport,
    type SessionLifecycleAdmissionResult,
} from "@/app/automations/automationSessionLifecycleAdmission";
import { rejoinAutomationOccurrenceInsertRace } from "@/app/automations/automationOccurrencePersistence";
import { producesAutomationSessionLifecycleOccurrence } from "@/app/automations/automationSessionLifecycleTerminalTruth";
import { SESSION_MESSAGE_WRITE_SELECT, SessionMessageRowRevisionRaceError, SessionMessageToolOutputAlreadyExpiredError, updateSessionMessageAtCurrentRevisionInTx } from './sessionMessageRevisionWrite';
import { loadSessionRollbackEligibleTurnStartsInTx } from "./turns/sessionRollbackEligibilityProjection";
import { SessionTeamCredentialBindingMetadataPatchV1Schema, type SessionTeamCredentialBindingMetadataPatchV1, type SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import {
    readSessionProviderModelTeamCredentialBindingsInTx,
    areSessionTeamCredentialBindingIntentsCurrentInTx,
    readSessionTeamCredentialBindingInTx,
    validateExistingSessionTeamCredentialResourceInTx,
    writeSessionTeamCredentialBindingsInTx,
} from "@/app/teams/credentials/sessionBinding";

export {
    writeHistoricalSessionMessageBatch,
    writeHistoricalSessionMessageBatchInTx,
    writeHistoricalSessionMessageInTx,
} from "./sessionTranscriptWrite";

type RecipientCursor = SessionRecipientCursor;
type SessionWriteInTxResult<T> = T | SessionRecipientPublicationResult<T>;
const JSON_PARSE_FAILED = Symbol("json-parse-failed");

function scheduleSessionLifecycleAdmissionDiagnostics(params: Readonly<{
    tx: Tx;
    admissions: readonly SessionLifecycleAdmissionResult[];
    accountId: string;
    sourceSessionId: string;
    sourceTurnId: string;
}>): void {
    for (const admission of params.admissions) {
        const result = admission.result;
        if (result.kind !== "ineligible") continue;
        afterTx(params.tx, () => {
            warn(
                {
                    module: "session-write",
                    event: "automation_session_lifecycle_admission_ineligible",
                    reason: result.reason,
                    triggerId: admission.triggerId,
                    accountId: params.accountId,
                    sourceSessionId: params.sourceSessionId,
                    sourceTurnId: params.sourceTurnId,
                },
                "Session lifecycle Automation admission was ineligible after Session settlement",
            );
        });
    }
}

type AccountEncryptionMigrationSessionRow = Readonly<{
    id: string;
    accountId: string;
    encryptionMode: string;
    runtimeMachineTarget: unknown;
    originKind: string;
    originRunId: string | null;
    displayProjectionV1: string | null;
    metadata: string;
    metadataVersion: number;
    metadataLayoutVersion: number;
    ownerMetadata: string | null;
    usageTimingV1?: unknown;
    agentState: string | null;
    agentStateVersion: number;
    archivedAt: Date | null;
}>;

export class SessionAccountEncryptionMigrationConflictError
    extends Error {
    constructor(readonly check: string) {
        super(
            "Session account-encryption migration lost its tuple precondition",
        );
        this.name =
            "SessionAccountEncryptionMigrationConflictError";
    }
}

export type SessionAccountEncryptionMigrationResult =
    | Readonly<{
        status: "applied";
        sessions: readonly Readonly<{
            session: AccountEncryptionMigrationSessionRow;
            ownerCursor: number;
        }>[];
      }>
    | Readonly<{ status: "not_empty" }>
    | Readonly<{ status: "migration_incomplete"; check: string }>
    | Readonly<{ status: "invalid_content" }>;

export type SessionAccountEncryptionMigrationPostStateResult =
    | Readonly<{ status: "matched" }>
    | Readonly<{ status: "mismatch" }>;

export type SessionAccountEncryptionMigrationInTxResult =
    | Exclude<SessionAccountEncryptionMigrationResult, { status: "applied" }>
    | (Readonly<{
        status: "applied";
        sessions: readonly Readonly<{
            session: AccountEncryptionMigrationSessionRow;
            ownerCursor: AccountChangePublication;
        }>[];
    }> & TransactionResult<Extract<SessionAccountEncryptionMigrationResult, { status: "applied" }>>);

async function readAccountEncryptionMigrationSessionRows(
    tx: Tx,
    accountId: string,
): Promise<readonly AccountEncryptionMigrationSessionRow[]> {
    return await tx.session.findMany({
        where: {
            accountId,
            OR: [
                { metadataLayoutVersion: { not: 0 } },
                { ownerMetadata: { not: null } },
            ],
        },
        orderBy: { id: "asc" },
        select: withSessionContentSelect({
            id: true,
            accountId: true,
            encryptionMode: true,
            runtimeMachineTarget: true,
            originKind: true,
            originRunId: true,
            displayProjectionV1: true,
            metadata: true,
            metadataVersion: true,
            usageTimingV1: true,
            metadataLayoutVersion: true,
            ownerMetadata: true,
            agentState: true,
            agentStateVersion: true,
            archivedAt: true,
        }),
    }).then(decodeSessionStoredContent);
}

function classifySessionAccountEncryptionMigrationInventory(
    params: Readonly<{
        rows: readonly AccountEncryptionMigrationSessionRow[];
        mode: "plain" | "e2ee";
        directive: AccountEncryptionMigrateSessionsDirective;
        envelopeSide: "source" | "target";
    }>,
):
    | Readonly<{
        status: "ready";
        itemsById: ReadonlyMap<
            string,
            Extract<
                AccountEncryptionMigrateSessionsDirective,
                Readonly<{ action: "migrate" }>
            >["items"][number]
        >;
        retainedSessionIds: ReadonlySet<string>;
      }>
    | Exclude<SessionAccountEncryptionMigrationResult, { status: "applied" }> {
    const retainedSessionIds = new Set<string>();
    if (params.directive.action === "assert_empty") {
        return params.rows.length === 0
            ? { status: "ready", itemsById: new Map(), retainedSessionIds }
            : { status: "not_empty" };
    }
    const itemsById = new Map(
        params.directive.items.map((item) => [
            item.sessionId,
            item,
        ]),
    );
    if (
        itemsById.size !== params.directive.items.length
        || itemsById.size !== params.rows.length
    ) {
        return { status: "migration_incomplete", check: "sessions.census" };
    }
    for (const row of params.rows) {
        const item = itemsById.get(row.id);
        const retain = item !== undefined && isAccountEncryptionMigrateRetainedSessionItem(item);
        // Only a stored E2EE Workflow step can carry an opaque tuple across Account modes.
        if (retain && !canRetainEncryptedStepSessionOwnerMetadata(row)) {
            return { status: "invalid_content" };
        }
        const ownerMetadataMode = retain ? 'e2ee'
            : resolveStoredSessionOwnerMetadataMode({ accountMode: params.mode, session: row });
        const ownerMetadata = parsePersistedSessionOwnerMetadataEnvelopeV1({
            metadataLayoutVersion: row.metadataLayoutVersion,
            accountMode: ownerMetadataMode,
            ownerMetadata: row.ownerMetadata,
        });
        if (!ownerMetadata) return { status: "invalid_content" };
        if (
            !item
            || item.expectedMetadataLayoutVersion !== row.metadataLayoutVersion
            || !isDeepStrictEqual(ownerMetadata, params.envelopeSide === 'source' ? item.expectedOwnerMetadata : item.ownerMetadata)
        ) {
            return { status: "migration_incomplete", check: "sessions.source-tuple" };
        }
        if (params.envelopeSide === "source" || retain) {
            // An opaque retained tuple keeps the source Account's view on replay.
            const sourceMode = params.envelopeSide === "source" ? params.mode
                : params.mode === "plain" ? "e2ee" : "plain";
            const sourceDisplay = projectSessionDisplayForRecipient({
                session: row,
                recipient: { type: 'owner', accountId: row.accountId, accountMode: sourceMode },
            });
            if (!isDeepStrictEqual(sourceDisplay?.owner, item.expectedOwnerDisplay)) {
                return { status: "migration_incomplete", check: "sessions.owner-display" };
            }
        }
        if (retain) retainedSessionIds.add(row.id);
    }
    return { status: "ready", itemsById, retainedSessionIds };
}

/**
 * Canonical Session tuple owner for Account-mode owner-envelope rewrites.
 *
 * The Account transition already holds exclusive Account admission. This
 * owner inventories active and archived layout-1 Sessions, validates the exact
 * source tuple, changes owner metadata/display, and advances the owner's canonical
 * Account Session-change cursor. Shared recipients are not published because
 * their visible Session bytes do not change.
 */
export async function migrateSessionAccountEncryptionInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
        directive: unknown;
        fence?: ReadyAccountEncryptionTransitionFence;
    }>,
): Promise<SessionAccountEncryptionMigrationInTxResult> {
    const directiveResult =
        AccountEncryptionMigrateSessionsDirectiveSchema.safeParse(
            params.directive,
        );
    if (!directiveResult.success) {
        return { status: "invalid_content" };
    }
    const directive = directiveResult.data;
    const rows =
        await readAccountEncryptionMigrationSessionRows(
            params.tx,
            params.accountId,
        );
    const sourceInventory =
        classifySessionAccountEncryptionMigrationInventory({
            rows,
            mode: params.fromMode,
            directive,
            envelopeSide: "source",
        });
    if (sourceInventory.status !== "ready") {
        return sourceInventory;
    }
    if (directive.action === "assert_empty") {
        return { status: "applied", sessions: [], ...transactionResult(() => ({ status: "applied" as const, sessions: [] })) };
    }
    const writes = [];
    for (const row of rows) {
        if (sourceInventory.retainedSessionIds.has(row.id)) continue;
        const item = sourceInventory.itemsById.get(row.id)!;
        const ownerMetadataMode = resolveStoredSessionOwnerMetadataMode({ accountMode: params.toMode, session: row });
        if (!validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
            accountMode: ownerMetadataMode,
            envelope: item.ownerMetadata,
        }).ok || (item.ownerDisplay !== undefined && !validateSessionOwnerDisplayEnvelopeForAccountModeV1({
            accountMode: params.toMode, envelope: item.ownerDisplay,
        }).ok)) {
            return { status: "invalid_content" };
        }
        writes.push(...readSessionOwnerContentWrites(item.ownerMetadata, item.ownerDisplay));
    }

    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode, writes, params.fence)) {
        return { status: "invalid_content" };
    }
    const updatedSessions: AccountEncryptionMigrationSessionRow[] = [];
    for (const row of rows) {
        if (sourceInventory.retainedSessionIds.has(row.id)) continue;
        const item = sourceInventory.itemsById.get(row.id)!;
        const targetEnvelope = item.ownerMetadata;
        const nextOwnerMetadata =
            JSON.stringify(
                targetEnvelope,
            );
        // Account-private content and display change in this same tuple CAS.
        // The Session-key shared leaf and its outer linkage stay byte-exact.
        const sharedDisplay = projectSessionDisplayForRecipient({
            session: row,
            recipient: { type: 'shared', accountId: null, ownerAccountMode: params.fromMode },
        });
        const nextDisplayProjectionV1 = sharedDisplay ? JSON.stringify({ ...sharedDisplay,
            ...(item.ownerDisplay !== undefined ? { owner: item.ownerDisplay } : {}),
        }) : null;
        const updated = await params.tx.session.updateMany({
            where: {
                accountId: params.accountId,
                id: item.sessionId,
                metadataLayoutVersion:
                    SESSION_METADATA_LAYOUT_VERSION_V1,
                ownerMetadata: row.ownerMetadata,
                displayProjectionV1: row.displayProjectionV1,
            },
            data: {
                ownerMetadata: nextOwnerMetadata,
                usageTimingV1: nextSessionUsageTiming({ current: row.usageTimingV1, metadataWritten: true, metadataChanged: true, agentStateWritten: false, agentStateChanged: false }),
                displayProjectionV1: nextDisplayProjectionV1,
            },
        });
        if (updated.count !== 1) {
            throw new
                SessionAccountEncryptionMigrationConflictError("sessions.write-precondition");
        }
        updatedSessions.push({
            ...row,
            ownerMetadata: nextOwnerMetadata,
            displayProjectionV1: nextDisplayProjectionV1,
        });
    }
    const recipientsBySession = new Map<string, readonly string[]>(
        updatedSessions.map((session) => [session.id, [params.accountId]] as const),
    );
    const publications = await markSessionAccountsChanged(params.tx, recipientsBySession);
    const sortedSessionIds = [...recipientsBySession.keys()].sort();
    const cursorBySessionId = new Map<string, AccountChangePublication>(
        sortedSessionIds.map((sessionId, index) => [sessionId, publications[index]!] as const),
    );
    const sessions = updatedSessions.map((session) => ({
        session,
        ownerCursor: cursorBySessionId.get(session.id)!,
    }));
    return {
        status: "applied",
        sessions,
        ...transactionResult(() => ({
            status: "applied" as const,
            sessions: sessions.map(({ session, ownerCursor }) => ({ session, ownerCursor: ownerCursor.resolveCursor() })),
        })),
    };
}

/**
 * Read-only exact post-state matcher used by Account-transition replay.
 */
export async function matchSessionAccountEncryptionMigrationPostStateInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: "plain" | "e2ee";
        directive: unknown;
    }>,
): Promise<SessionAccountEncryptionMigrationPostStateResult> {
    const directiveResult =
        AccountEncryptionMigrateSessionsDirectiveSchema.safeParse(
            params.directive,
        );
    if (!directiveResult.success) {
        return { status: "mismatch" };
    }
    const rows =
        await readAccountEncryptionMigrationSessionRows(
            params.tx,
            params.accountId,
        );
    const inventory =
        classifySessionAccountEncryptionMigrationInventory({
            rows,
            mode: params.toMode,
            directive: directiveResult.data,
            envelopeSide: "target",
        });
    if (inventory.status !== 'ready') return { status: 'mismatch' };
    if (directiveResult.data.action === 'migrate') {
        for (const row of rows) {
            if (inventory.retainedSessionIds.has(row.id)) continue;
            const item = inventory.itemsById.get(row.id)!;
            if (item.ownerDisplay !== undefined && !validateSessionOwnerDisplayEnvelopeForAccountModeV1({
                accountMode: params.toMode, envelope: item.ownerDisplay,
            }).ok) return { status: 'mismatch' };
            const storedDisplay = SessionDisplayProjectionV1Schema.safeParse(parseJsonForComparison(row.displayProjectionV1 ?? ''));
            if (!storedDisplay.success) continue;
            const sharedDisplay = projectSessionDisplayForRecipient({ session: row,
                recipient: { type: 'shared', accountId: null, ownerAccountMode: params.toMode } });
            // Unavailable optional display never makes matching full content
            // unusable. A current shared projection, however, must carry the
            // exact admitted target owner leaf (or its deliberate absence).
            if (!sharedDisplay) continue;
            const expectedDisplay = { ...sharedDisplay,
                ...(item.ownerDisplay !== undefined ? { owner: item.ownerDisplay } : {}) };
            if (!isDeepStrictEqual(storedDisplay.data, expectedDisplay)) return { status: 'mismatch' };
        }
    }
    return { status: 'matched' };
}

function parseJsonForComparison(
    value: string,
): unknown | typeof JSON_PARSE_FAILED {
    try {
        return JSON.parse(value);
    } catch {
        return JSON_PARSE_FAILED;
    }
}

type SessionMessageWriteRow = {
    id: string;
    sessionId: string;
    seq: number;
    localId: string | null;
    sidechainId: string | null;
    messageRole: SessionMessageRole | null;
    content: PrismaJson.SessionMessageContent;
    createdAt: Date;
    updatedAt: Date;
    sourceCreatedAt: Date | null;
    sourceUpdatedAt: Date | null;
    transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1 | null;
    /**
     * Server-internal admission evidence carried to the immediate publisher so
     * it can project the sanitized Account actor without rereading the row.
     * Neither field is ever serialized onto the wire.
     */
    inputAdmissionReceipt: SessionInputAdmissionReceiptV1 | null;
    authorAccountId: string | null;
    /** Server-internal display fields captured with the insert's author foreign key. */
    authorAccountProfile?: import("@/app/account/profile/accountDisplayProfile").AccountDisplayProfileRow | null;
    /** Set when this write stored a separate tool output; its publisher announces that, never the output. */
    toolOutputAvailability?: Readonly<{ status: "available" }>;
};

type SessionMessageWriteRowInput = Omit<
    SessionMessageWriteRow,
    "messageRole" | "transcriptObservationProvenance" | "inputAdmissionReceipt"
> & Readonly<{
    inputAdmissionReceipt: unknown;
    messageRole: unknown;
    transcriptObservationProvenance: unknown;
    rowRevision?: bigint;
}>;

let resolvedTranscriptProvenanceSchema: typeof SessionTranscriptObservationProvenanceV1Schema | null = null;
function getTranscriptProvenanceSchema(): typeof SessionTranscriptObservationProvenanceV1Schema {
    if (resolvedTranscriptProvenanceSchema === null) {
        void SessionTranscriptObservationProvenanceV1Schema._zod;
        resolvedTranscriptProvenanceSchema = getResolvedLazyDefinitionValue(
            SessionTranscriptObservationProvenanceV1Schema,
        ) as typeof SessionTranscriptObservationProvenanceV1Schema;
    }
    return resolvedTranscriptProvenanceSchema;
}

let resolvedRuntimeActivitySnapshotSchema: typeof SessionRuntimeActivitySnapshotSchema | null = null;
function getRuntimeActivitySnapshotSchema(): typeof SessionRuntimeActivitySnapshotSchema {
    if (resolvedRuntimeActivitySnapshotSchema === null) {
        void SessionRuntimeActivitySnapshotSchema._zod;
        resolvedRuntimeActivitySnapshotSchema = getResolvedLazyDefinitionValue(
            SessionRuntimeActivitySnapshotSchema,
        ) as typeof SessionRuntimeActivitySnapshotSchema;
    }
    return resolvedRuntimeActivitySnapshotSchema;
}

function toSessionMessageWriteRow(
    row: SessionMessageWriteRowInput,
    authorAccountProfileOverride?: AccountDisplayProfileRow | null,
    storedToolOutput?: StrictSessionStoredMessageContentEnvelope,
): SessionMessageWriteRow {
    const rawProvenance = row.transcriptObservationProvenance;
    const provenance = rawProvenance === null || rawProvenance === undefined
        ? null
        : getTranscriptProvenanceSchema().safeParse(rawProvenance);
    const parsedReceipt = row.inputAdmissionReceipt === null || row.inputAdmissionReceipt === undefined
        ? null
        : readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt) ?? null;
    const out: SessionMessageWriteRow = {
        id: row.id,
        sessionId: row.sessionId,
        seq: row.seq,
        localId: row.localId,
        sidechainId: row.sidechainId,
        messageRole: parseSessionMessageRole(row.messageRole),
        content: row.content,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        sourceCreatedAt: row.sourceCreatedAt,
        sourceUpdatedAt: row.sourceUpdatedAt,
        inputAdmissionReceipt: parsedReceipt,
        authorAccountId: row.authorAccountId,
    };
    const profile = authorAccountProfileOverride !== undefined ? authorAccountProfileOverride : row.authorAccountProfile;
    if (profile !== undefined) {
        out.authorAccountProfile = profile;
    }
    if (provenance?.success) {
        out.transcriptObservationProvenance = provenance.data;
    }
    if (storedToolOutput) out.toolOutputAvailability = { status: "available" };
    return out;
}

export async function updateSessionMessageActivityProjection(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        created: Pick<SessionMessageWriteRow, "seq" | "createdAt" | "localId">;
        trustedSessionEventType?: "ready";
    }>,
): Promise<SessionReadyProjectionUpdate | undefined> {
    // Meaningful activity is written by the transcript writer's sequence update
    // (`writeSessionTranscriptMessageInTx` `recordsMeaningfulActivity`), not here.
    if (params.trustedSessionEventType !== "ready") return undefined;

    const readyProjection: SessionReadyProjectionUpdate = {
        latestReadyEventSeq: params.created.seq,
        latestReadyEventAt: params.created.createdAt.getTime(),
        ...(params.created.localId ? { latestReadyEventLocalId: params.created.localId } : {}),
    };
    const update = await tx.session.updateMany({
        where: {
            id: params.sessionId,
            OR: [
                { latestReadyEventSeq: null },
                { latestReadyEventSeq: { lt: params.created.seq } },
            ],
        },
        data: {
            latestReadyEventSeq: params.created.seq,
            latestReadyEventAt: params.created.createdAt,
        },
    });
    return update.count > 0 ? readyProjection : undefined;
}

export function resolveReadyProjectionEventType(params: Readonly<{
    actorUserId: string;
    sessionOwnerId: string;
    content: PrismaJson.SessionMessageContent;
    requestedSessionEventType?: "ready";
    readPlainRecord?: PlainTranscriptRecordReader;
}>): "ready" | undefined {
    if (params.actorUserId !== params.sessionOwnerId) return undefined;
    if (params.requestedSessionEventType === "ready") return "ready";
    if (params.content.t !== "plain") return undefined;

    const record = (params.readPlainRecord ?? createPlainTranscriptRecordReader(params.content))();
    if (!record) return undefined;

    return record.role === "agent"
        && record.content.type === "event"
        && record.content.data.type === "ready"
        ? "ready"
        : undefined;
}

/** The original publisher's existing opaque local ID keeps encrypted event bodies private. */
function readPublishedOriginalFollowEvent(content: PrismaJson.SessionMessageContent, localId: string | null, readPlainRecord: PlainTranscriptRecordReader): Readonly<{ kind: 'goal_changed' | 'update_posted' }> | undefined {
    if (content.t === 'plain') {
        const record = readPlainRecord();
        if (!record || record.role !== 'agent' || record.content.type !== 'event') return undefined;
        if (record.sidechainId || 'sidechainId' in record.content && record.content.sidechainId) return undefined;
        const type = record.content.data.type;
        return type === 'goal-changed' ? { kind: 'goal_changed' } : type === 'worker-report' ? { kind: 'update_posted' } : undefined;
    }
    for (const [type, kind] of [['goal-changed', 'goal_changed'], ['worker-report', 'update_posted']] as const) {
        const prefix = `${buildAgentEventLocalId(type, [])}:`;
        if (localId?.startsWith(prefix) && localId.length > prefix.length) return { kind };
    }
    return undefined;
}

function resolveSessionOwnedAttentionImpact(sessionTag: string): SessionMessageAttentionImpact | null {
    return sessionTag === VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG
        ? SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT
        : null;
}


/** The fields one select names, from a row read with a wider select. */
function pickSelectedFields<Row extends object, Select extends Readonly<Record<string, true>>>(
    row: Row,
    select: Select,
): Pick<Row, Extract<keyof Select, keyof Row>> {
    return Object.fromEntries(Object.keys(select).filter(key => key in row)
        .map(key => [key, (row as Record<string, unknown>)[key]])) as Pick<Row, Extract<keyof Select, keyof Row>>;
}

function parseStoredRuntimeIssue(value: unknown): SessionRuntimeIssueV1 | null {
    if (!value) return null;
    if (typeof value === "string") {
        try {
            return sanitizeSessionRuntimeIssueV1(JSON.parse(value));
        } catch {
            return null;
        }
    }
    return sanitizeSessionRuntimeIssueV1(value);
}

function buildLegacyThinkingProjectionWriteData(params: Readonly<{
    latestTurnStatus: unknown;
    latestTurnStatusObservedAt: bigint | number | null;
}>): { thinking?: boolean; thinkingAt?: Date } {
    const latestTurnStatus = parseStoredPrimaryTurnStatus(params.latestTurnStatus);
    const observedAt =
        typeof params.latestTurnStatusObservedAt === "bigint"
            ? Number(params.latestTurnStatusObservedAt)
            : params.latestTurnStatusObservedAt;
    if (typeof observedAt !== "number" || !Number.isFinite(observedAt)) {
        return {};
    }
    if (latestTurnStatus === "in_progress") {
        return {
            thinking: true,
            thinkingAt: new Date(observedAt),
        };
    }
    if (isTerminalPrimaryTurnStatus(latestTurnStatus) || latestTurnStatus === "waiting") {
        return {
            thinking: false,
            thinkingAt: new Date(observedAt),
        };
    }
    return {};
}

const SESSION_MUTATION_CONTEXT_SELECT = {
    tag: true, encryptionMode: true, agentStateVersion: true, latestTurnStatusObservedAt: true, meaningfulActivityAt: true,
    projectKey: true, runtimeMachineTarget: true, launchProfileDigest: true, runtimeActivityScheduledWake: true,
    ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
    latestReadyEventSeq: true, latestTurnId: true, pendingCount: true, pendingBlockedCount: true,
    pendingPermissionRequestCount: true, pendingUserActionRequestCount: true, latestTurnStatus: true,
    lastRuntimeIssue: true, active: true, archivedAt: true,
} as const;
type SessionMutationContextState = Prisma.SessionGetPayload<{ select: typeof SESSION_MUTATION_CONTEXT_SELECT }>;

export type SessionMutationContextResult =
    | {
        ok: true;
        sessionOwnerId: string;
        access: EffectiveSessionAccess;
        sessionTag: string;
        sessionEncryptionMode: "e2ee" | "plain";
        recipientAccountIds: string[];
        /** The same locked Session read, for writers that decide from its turn and storage facts. */
        sessionState: SessionMutationContextState;
        /** The same locked read's access facts for the actor, which the write's fan-out decides from. */
        deliveryAccess: SessionDeliveryAccess;
        /** The Session owner's display profile loaded in the same joined read, avoiding a second Account lookup. */
        sessionOwnerAccountProfile?: AccountDisplayProfileRow | null;
        /** Active Follow candidates loaded in the same locked Session read when requested by transcript writes. */
        followCandidates?: SessionFollowCandidates;
      }
    | { ok: false; error: "session-not-found" | "forbidden" };

type SessionMutationContextTypedResult = Exclude<SessionMutationContextResult, { ok: false }>
    | { ok: false; error: "session-not-found" | Extract<SessionCapabilityAssertion, { ok: false }>["reason"] };

type SessionMutationContextInput =
    | Readonly<{ actorUserId: string; sessionId: string; kind: "owner"; admittedAccess?: EffectiveSessionAccess; includeFollowCandidates?: boolean }>
    | Readonly<{ actorUserId: string; sessionId: string; kind: "capability"; capability: SessionCapability; authentication: SessionAccessAuthentication; preserveAccessFailure?: boolean; admittedAccess?: EffectiveSessionAccess; includeFollowCandidates?: boolean }>;
type SessionMutationContextPreservingInput = Readonly<{
    actorUserId: string;
    sessionId: string;
    kind: "capability";
    capability: SessionCapability;
    authentication: SessionAccessAuthentication;
    preserveAccessFailure: true;
    includeFollowCandidates?: boolean;
}>;

function isTypedSessionMutationContextInput(input: SessionMutationContextInput): input is SessionMutationContextPreservingInput {
    return input.kind === "capability" && input.preserveAccessFailure === true;
}

function mapSessionMutationContextFailure(
    input: SessionMutationContextInput,
    reason: Extract<SessionCapabilityAssertion, { ok: false }>["reason"],
): Extract<SessionCapabilityAssertion, { ok: false }>["reason"] {
    return isTypedSessionMutationContextInput(input) ? reason : "forbidden";
}

function mapSharedEditorAccessFailure(
    error: Extract<SessionMutationContextTypedResult, { ok: false }>["error"],
): Extract<UpdateSessionMetadataEnvelopeTupleResult, { ok: false }>["error"] {
    if (error === "authentication_required") return "session_access_authentication_required";
    if (error === "authentication_unavailable") return "session_access_authentication_unavailable";
    return error === "unavailable" ? "forbidden" : error;
}

function loadSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextPreservingInput,
): Promise<SessionMutationContextTypedResult>;
function loadSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextInput,
): Promise<SessionMutationContextResult>;

async function loadSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextInput,
): Promise<SessionMutationContextResult | SessionMutationContextTypedResult> {
    // Loading the context adds no audience: an exact scope this attempt already
    // admitted (for example by the publisher fence) is not censused again.
    // On PostgreSQL, when no prior audience is held and the Session has no
    // grants and is owned by `actorUserId`, the entry fence CTE returns the
    // post-lock EPQ-refreshed context in the same round-trip (-1 ORM / -1 SQL).
    const folded = await acquireSessionAccountCursorLocksWithMutationContextInTx(tx, {
        sessionId: params.sessionId,
        actorUserId: params.actorUserId,
        includeFollowCandidates: params.includeFollowCandidates,
    });
    if (folded !== null) {
        if (folded.sessionNotFound) {
            return { ok: false, error: "session-not-found" };
        }
        if (folded.foldedRow !== null) {
            return buildPostgresMutationContextResultFromRow(
                tx,
                params,
                folded.foldedRow as unknown as PostgresMutationContextRawRow,
            );
        }
        return readSessionMutationContextInTx(tx, params);
    }
    await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId], [], { reuseHeldAudience: true });
    return readSessionMutationContextInTx(tx, params);
}

type PostgresMutationContextGrantJson = Readonly<{
    id: string;
    principalKind: string;
    accountId: string | null;
    teamId: string | null;
    teamGroupId: string | null;
    effectiveAt: string | null;
    accessLevel: SessionDeliveryAccessRow['grants'][number]['accessLevel'];
    canApprovePermissions: boolean;
    requiredByTeamPolicy: boolean;
    account: Readonly<{ status: SessionDeliveryAccessRow['account']['status'] }> | null;
    team: Readonly<{
        authenticationPolicy: Prisma.JsonValue | null;
        memberships: readonly Readonly<{
            accountId: string;
            role: NonNullable<SessionDeliveryAccessRow['grants'][number]['team']>['memberships'][number]['role'];
            sessionAccessStartsAt: string | null;
        }>[];
    }> | null;
    teamGroup: Readonly<{
        teamId: string;
        team: Readonly<{ authenticationPolicy: Prisma.JsonValue | null; paidSeats: number; planEndsAt: string | null }>;
        memberships: readonly Readonly<{
            sessionAccessStartsAt: string | null;
            teamMembership: Readonly<{ accountId: string; role: TeamRole }>;
        }>[];
    }> | null;
}>;

type PostgresMutationContextRawRow = Readonly<{
    id: string;
    primaryTeamId: string | null;
    metadataLayoutVersion: number | string;
    accountId: string;
    seq: number | string;
    currentStorageState: string;
    acceptedThroughServerSeq: number | string | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | string | null;
    tag: string;
    encryptionMode: string;
    agentStateVersion: number | string;
    latestTurnStatusObservedAt: bigint | number | string | null;
    meaningfulActivityAt: Date | string | null;
    projectKey: string | null;
    runtimeMachineTarget: Prisma.JsonValue | null;
    launchProfileDigest: string | null;
    runtimeActivityScheduledWake: Prisma.JsonValue | null;
    latestReadyEventSeq: number | string | null;
    latestTurnId: string | null;
    pendingCount: number | string;
    pendingBlockedCount: number | string;
    pendingPermissionRequestCount: number | string;
    pendingUserActionRequestCount: number | string;
    latestTurnStatus: string | null;
    lastRuntimeIssue: string | null;
    active: boolean;
    archivedAt: Date | string | null;
    accountStatus: SessionDeliveryAccessRow['account']['status'];
    ownerAccountId: string;
    ownerAccountName: string | null;
    ownerAccountFirstName: string | null;
    ownerAccountLastName: string | null;
    ownerAccountUsername: string | null;
    ownerAccountAvatar: unknown;
    grants?: readonly PostgresMutationContextGrantJson[] | string | null;
    followCandidates: readonly SessionFollowCandidateRow[] | string | null;
}>;

const POSTGRES_SESSION_MUTATION_CONTEXT_SQL = `SELECT
    s."id",
    s."primaryTeamId",
    s."metadataLayoutVersion",
    s."accountId",
    s."seq",
    s."currentStorageState",
    s."acceptedThroughServerSeq",
    s."materializationPublicationId",
    s."materializedThroughSourceAt",
    s."publishedThroughServerSeq",
    s."tag",
    s."encryptionMode",
    s."agentStateVersion",
    s."latestTurnStatusObservedAt",
    s."meaningfulActivityAt",
    s."projectKey",
    s."runtimeMachineTarget",
    s."launchProfileDigest",
    s."runtimeActivityScheduledWake",
    s."latestReadyEventSeq",
    s."latestTurnId",
    s."pendingCount",
    s."pendingBlockedCount",
    s."pendingPermissionRequestCount",
    s."pendingUserActionRequestCount",
    s."latestTurnStatus",
    s."lastRuntimeIssue",
    s."active",
    s."archivedAt",
    CAST(owner_acc."status" AS TEXT) AS "accountStatus",
    owner_acc."id" AS "ownerAccountId",
    owner_acc."name" AS "ownerAccountName",
    owner_acc."firstName" AS "ownerAccountFirstName",
    owner_acc."lastName" AS "ownerAccountLastName",
    owner_acc."username" AS "ownerAccountUsername",
    owner_acc."avatar" AS "ownerAccountAvatar",
    grant_agg."grants" AS "grants",
    follow_agg."followCandidates" AS "followCandidates"
FROM "Session" s
INNER JOIN "Account" owner_acc ON owner_acc."id" = s."accountId"
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(grant_row), '[]'::jsonb) AS "grants"
    FROM (
        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', jsonb_build_object('status', CAST(ga."status" AS TEXT)),
                'team', NULL,
                'teamGroup', NULL
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "Account" ga ON ga."id" = g."sharedWithUserId" AND ga."status" = 'active'
        WHERE g."sessionId" = s."id"
          AND g."principalKind" = 'account'

        UNION ALL

        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', NULL,
                'team', jsonb_build_object(
                    'authenticationPolicy', t."authenticationPolicy",
                    'memberships', COALESCE(tm_agg."memberships", '[]'::jsonb)
                ),
                'teamGroup', NULL
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "Team" t ON t."id" = g."teamId" AND t."archivedAt" IS NULL
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                'accountId', tm."accountId",
                'role', CAST(tm."role" AS TEXT),
                'sessionAccessStartsAt', to_char(tm."sessionAccessStartsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )) AS "memberships"
            FROM "TeamMembership" tm
            INNER JOIN "Account" tma ON tma."id" = tm."accountId" AND tma."status" = 'active'
            WHERE tm."teamId" = t."id"
              AND tm."status" = 'active'
              AND CAST(tm."role" AS TEXT) = ANY($4::text[])
              AND tm."accountId" = $2
        ) tm_agg ON TRUE
        WHERE $3::boolean
          AND g."sessionId" = s."id"
          AND g."principalKind" = 'team'

        UNION ALL

        SELECT
            jsonb_build_object(
                'id', g."id",
                'principalKind', g."principalKind",
                'accountId', g."sharedWithUserId",
                'teamId', g."teamId",
                'teamGroupId', g."teamGroupId",
                'effectiveAt', to_char(g."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'accessLevel', CAST(g."accessLevel" AS TEXT),
                'canApprovePermissions', g."canApprovePermissions",
                'requiredByTeamPolicy', g."requiredByTeamPolicy",
                'account', NULL,
                'team', NULL,
                'teamGroup', jsonb_build_object(
                    'teamId', tg."teamId",
                    'team', jsonb_build_object(
                        'authenticationPolicy', t."authenticationPolicy",
                        'paidSeats', t."paidSeats",
                        'planEndsAt', to_char(t."planEndsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ),
                    'memberships', COALESCE(tgm_agg."memberships", '[]'::jsonb)
                )
            ) AS grant_row
        FROM "SessionShare" g
        INNER JOIN "TeamGroup" tg ON tg."id" = g."teamGroupId" AND tg."archivedAt" IS NULL
        INNER JOIN "Team" t ON t."id" = tg."teamId" AND t."archivedAt" IS NULL
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                'sessionAccessStartsAt', to_char(tgm."sessionAccessStartsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'teamMembership', jsonb_build_object('accountId', tm."accountId", 'role', CAST(tm."role" AS TEXT))
            )) AS "memberships"
            FROM "TeamGroupMembership" tgm
            INNER JOIN "TeamMembership" tm ON tm."id" = tgm."teamMembershipId" AND tm."teamId" = tgm."teamId"
            INNER JOIN "Account" tma ON tma."id" = tm."accountId" AND tma."status" = 'active'
            WHERE tgm."teamGroupId" = tg."id"
              AND tgm."teamId" = tg."teamId"
              AND tm."status" = 'active'
              AND tm."accountId" = $2
        ) tgm_agg ON TRUE
        WHERE $3::boolean
          AND g."sessionId" = s."id"
          AND g."principalKind" = 'group'
    ) grant_rows
) grant_agg ON TRUE
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'accountId', f."accountId",
        'following', f."following",
        'followPolicy', f."followPolicy",
        'notifyOnce', f."notifyOnce",
        'hasPersistentFollow', f."hasPersistentFollow"
    )), '[]'::jsonb) AS "followCandidates"
    FROM "AccountSessionFollow" f
    WHERE f."sessionId" = s."id"
      AND ((f."following" = true AND f."hasPersistentFollow" = true)
        OR f."notifyOnce" IS NOT NULL
        OR f."accountId" = s."accountId")
) follow_agg ON $5::boolean
WHERE s."id" = $1`;

function parsePgNullableBigInt(value: bigint | number | string | null): bigint | null {
    if (value === null) return null;
    return typeof value === "bigint" ? value : BigInt(value);
}

function parsePgNullableDate(value: Date | string | null): Date | null {
    if (value === null) return null;
    return value instanceof Date ? value : new Date(value);
}

async function buildPostgresMutationContextResultFromRow(
    tx: Tx,
    params: SessionMutationContextInput,
    raw: PostgresMutationContextRawRow,
): Promise<SessionMutationContextResult | SessionMutationContextTypedResult> {
    const input = { tx, accountId: params.actorUserId, sessionId: params.sessionId };
    const includeFollowCandidates = params.includeFollowCandidates === true;
    const parsedAllGrants: readonly PostgresMutationContextGrantJson[] = raw.grants == null
        ? []
        : typeof raw.grants === "string"
            ? (JSON.parse(raw.grants) as PostgresMutationContextGrantJson[])
            : Array.isArray(raw.grants)
                ? raw.grants
                : [];

    let hasCollectiveGrant = false;
    const directRecipientIds: string[] = [];
    const actorGrants: SessionDeliveryAccessRow["grants"] = [];
    for (const grant of parsedAllGrants) {
        if (grant.principalKind === "account") {
            if (typeof grant.accountId === "string" && grant.accountId.length > 0) {
                directRecipientIds.push(grant.accountId);
            }
            if (grant.accountId === params.actorUserId) {
                actorGrants.push({
                    id: grant.id,
                    principalKind: grant.principalKind,
                    accountId: grant.accountId,
                    teamId: grant.teamId,
                    teamGroupId: grant.teamGroupId,
                    effectiveAt: parsePgNullableDate(grant.effectiveAt),
                    accessLevel: grant.accessLevel,
                    canApprovePermissions: grant.canApprovePermissions,
                    requiredByTeamPolicy: grant.requiredByTeamPolicy,
                    account: grant.account ? { status: grant.account.status } : null,
                    team: null,
                    teamGroup: null,
                });
            }
        } else if (grant.principalKind === "team") {
            hasCollectiveGrant = true;
            if (grant.team && grant.team.memberships.length > 0) {
                actorGrants.push({
                    id: grant.id,
                    principalKind: grant.principalKind,
                    accountId: grant.accountId,
                    teamId: grant.teamId,
                    teamGroupId: grant.teamGroupId,
                    effectiveAt: parsePgNullableDate(grant.effectiveAt),
                    accessLevel: grant.accessLevel,
                    canApprovePermissions: grant.canApprovePermissions,
                    requiredByTeamPolicy: grant.requiredByTeamPolicy,
                    account: null,
                    team: {
                        authenticationPolicy: grant.team.authenticationPolicy,
                        memberships: grant.team.memberships.map((member) => ({
                            accountId: member.accountId,
                            role: member.role,
                            sessionAccessStartsAt: parsePgNullableDate(member.sessionAccessStartsAt),
                        })),
                    },
                    teamGroup: null,
                });
            }
        } else if (grant.principalKind === "group") {
            hasCollectiveGrant = true;
            if (grant.teamGroup && grant.teamGroup.memberships.length > 0) {
                actorGrants.push({
                    id: grant.id,
                    principalKind: grant.principalKind,
                    accountId: grant.accountId,
                    teamId: grant.teamId,
                    teamGroupId: grant.teamGroupId,
                    effectiveAt: parsePgNullableDate(grant.effectiveAt),
                    accessLevel: grant.accessLevel,
                    canApprovePermissions: grant.canApprovePermissions,
                    requiredByTeamPolicy: grant.requiredByTeamPolicy,
                    account: null,
                    team: null,
                    teamGroup: {
                        teamId: grant.teamGroup.teamId,
                        team: { ...grant.teamGroup.team, planEndsAt: parsePgNullableDate(grant.teamGroup.team.planEndsAt) },
                        memberships: grant.teamGroup.memberships.map((member) => ({
                            sessionAccessStartsAt: parsePgNullableDate(member.sessionAccessStartsAt),
                            teamMembership: { ...member.teamMembership },
                        })),
                    },
                });
            }
        }
    }

    const session: SessionMutationContextState = {
        tag: raw.tag,
        encryptionMode: raw.encryptionMode,
        agentStateVersion: Number(raw.agentStateVersion),
        latestTurnStatusObservedAt: parsePgNullableBigInt(raw.latestTurnStatusObservedAt),
        meaningfulActivityAt: parsePgNullableDate(raw.meaningfulActivityAt),
        projectKey: raw.projectKey,
        runtimeMachineTarget: raw.runtimeMachineTarget,
        launchProfileDigest: raw.launchProfileDigest,
        runtimeActivityScheduledWake: raw.runtimeActivityScheduledWake,
        accountId: raw.accountId,
        seq: Number(raw.seq),
        currentStorageState: raw.currentStorageState,
        acceptedThroughServerSeq: raw.acceptedThroughServerSeq === null ? null : Number(raw.acceptedThroughServerSeq),
        materializationPublicationId: raw.materializationPublicationId,
        materializedThroughSourceAt: parsePgNullableBigInt(raw.materializedThroughSourceAt),
        publishedThroughServerSeq: raw.publishedThroughServerSeq === null ? null : Number(raw.publishedThroughServerSeq),
        latestReadyEventSeq: raw.latestReadyEventSeq === null ? null : Number(raw.latestReadyEventSeq),
        latestTurnId: raw.latestTurnId,
        pendingCount: Number(raw.pendingCount),
        pendingBlockedCount: Number(raw.pendingBlockedCount),
        pendingPermissionRequestCount: Number(raw.pendingPermissionRequestCount),
        pendingUserActionRequestCount: Number(raw.pendingUserActionRequestCount),
        latestTurnStatus: raw.latestTurnStatus,
        lastRuntimeIssue: raw.lastRuntimeIssue,
        active: raw.active,
        archivedAt: parsePgNullableDate(raw.archivedAt),
    };
    const deliveryRow: SessionDeliveryAccessRow = {
        id: raw.id,
        primaryTeamId: raw.primaryTeamId,
        metadataLayoutVersion: Number(raw.metadataLayoutVersion),
        accountId: session.accountId,
        seq: session.seq,
        currentStorageState: session.currentStorageState,
        acceptedThroughServerSeq: session.acceptedThroughServerSeq,
        materializationPublicationId: session.materializationPublicationId,
        materializedThroughSourceAt: session.materializedThroughSourceAt,
        publishedThroughServerSeq: session.publishedThroughServerSeq,
        account: { status: raw.accountStatus },
        grants: actorGrants,
    };
    const admitted: SessionCapabilityAssertion = params.admittedAccess
        ? { ok: true, access: params.admittedAccess }
        : params.kind === "owner"
            ? await assertSessionOwnerInTx({ ...input, row: deliveryRow })
            : await assertSessionCapabilityInTx({ ...input, capability: params.capability, authentication: params.authentication, row: deliveryRow });
    if (!admitted.ok) return { ok: false, error: mapSessionMutationContextFailure(params, admitted.reason) };

    let recipientAccountIds: string[];
    if (hasCollectiveGrant) {
        recipientAccountIds = await resolveCurrentSessionRecipientAccountIdsInTx(tx, {
            sessionId: params.sessionId,
            session: deliveryRow,
        });
    } else if (directRecipientIds.length === 0) {
        recipientAccountIds = deliveryRow.account.status === "active" ? [deliveryRow.accountId] : [];
    } else {
        const recipientSet = new Set<string>();
        if (deliveryRow.account.status === "active") {
            recipientSet.add(deliveryRow.accountId);
        }
        if (isSessionTranscriptShareable(deliveryRow)) {
            for (const accountId of directRecipientIds) recipientSet.add(accountId);
        }
        recipientAccountIds = [...recipientSet].sort();
    }

    const sessionOwnerAccountProfile: AccountDisplayProfileRow = {
        id: raw.ownerAccountId,
        name: raw.ownerAccountName ?? null,
        firstName: raw.ownerAccountFirstName ?? null,
        lastName: raw.ownerAccountLastName ?? null,
        username: raw.ownerAccountUsername ?? null,
        avatar: raw.ownerAccountAvatar ?? null,
    };
    const followCandidates = includeFollowCandidates
        ? projectSessionFollowCandidatesFromRows(
            session.accountId,
            raw.followCandidates === null
                ? []
                : typeof raw.followCandidates === "string"
                    ? (JSON.parse(raw.followCandidates) as SessionFollowCandidateRow[])
                    : raw.followCandidates,
        )
        : undefined;
    return {
        ok: true,
        sessionOwnerId: session.accountId,
        access: admitted.access,
        sessionTag: session.tag,
        sessionEncryptionMode: session.encryptionMode === "plain" ? "plain" : "e2ee",
        recipientAccountIds,
        sessionState: session,
        deliveryAccess: new Map([[params.actorUserId, deliveryRow]]),
        sessionOwnerAccountProfile,
        ...(followCandidates ? { followCandidates } : {}),
    };
}

function readSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextPreservingInput,
): Promise<SessionMutationContextTypedResult>;
function readSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextInput,
): Promise<SessionMutationContextResult>;
async function readSessionMutationContextInTx(
    tx: Tx,
    params: SessionMutationContextInput,
): Promise<SessionMutationContextResult | SessionMutationContextTypedResult> {
    const contextSelect = SESSION_MUTATION_CONTEXT_SELECT;
    const input = { tx, accountId: params.actorUserId, sessionId: params.sessionId };

    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function"
    ) {
        const collaborationEnabled = isSessionCollaborationEnabled();
        const includeFollowCandidates = params.includeFollowCandidates === true;
        const rows = await tx.$queryRawUnsafe<PostgresMutationContextRawRow[]>(
            POSTGRES_SESSION_MUTATION_CONTEXT_SQL,
            params.sessionId,
            params.actorUserId,
            collaborationEnabled,
            [...TEAM_PRINCIPAL_ROLES_V1],
            includeFollowCandidates,
        );
        const raw = Array.isArray(rows) ? rows[0] : undefined;
        if (Array.isArray(rows) && rows.length === 0) return { ok: false, error: "session-not-found" };
        if (raw && typeof raw.accountStatus === "string") {
            return buildPostgresMutationContextResultFromRow(tx, params, raw);
        }
    }

    // One Session read (after the Session lock) serves the context, the access decision, the
    // owner's display profile, optional Follow candidates, and the current recipients: the access projection already joins Account.
    const deliverySelect = buildSessionDeliveryAccessSelect([params.actorUserId],
        await readSessionAccessProjectionContextInTx(tx, [params.actorUserId]));
    const row = await tx.session.findUnique({ where: { id: params.sessionId },
        select: withSessionContentSelect({
            ...deliverySelect,
            ...contextSelect,
            account: { select: { ...deliverySelect.account.select, ...ACCOUNT_DISPLAY_PROFILE_SELECT } },
            ...(params.includeFollowCandidates ? {
                accountFollows: {
                    where: {
                        OR: [
                            { following: true, hasPersistentFollow: true },
                            { notifyOnce: { not: null } },
                            { accountId: params.actorUserId },
                        ],
                    },
                    select: {
                        accountId: true,
                        following: true,
                        followPolicy: true,
                        notifyOnce: true,
                        hasPersistentFollow: true,
                    },
                },
            } : {}),
        }) }).then(decodeSessionStoredContent);
    if (!row) return { ok: false, error: "session-not-found" };
    const session = pickSelectedFields(row, contextSelect);
    const admitted: SessionCapabilityAssertion = params.admittedAccess
        ? { ok: true, access: params.admittedAccess }
        : params.kind === "owner"
            ? await assertSessionOwnerInTx({ ...input, row })
            : await assertSessionCapabilityInTx({ ...input, capability: params.capability, authentication: params.authentication, row });
    if (!admitted.ok) return { ok: false, error: mapSessionMutationContextFailure(params, admitted.reason) };
    const rawOwnerAccount = row.account as Partial<AccountDisplayProfileRow> | undefined;
    const sessionOwnerAccountProfile: AccountDisplayProfileRow | null =
        rawOwnerAccount && typeof rawOwnerAccount.id === "string"
            ? {
                id: rawOwnerAccount.id,
                name: rawOwnerAccount.name ?? null,
                firstName: rawOwnerAccount.firstName ?? null,
                lastName: rawOwnerAccount.lastName ?? null,
                username: rawOwnerAccount.username ?? null,
                avatar: rawOwnerAccount.avatar ?? null,
            }
            : null;
    const rawAccountFollows = "accountFollows" in row ? (row as { accountFollows?: unknown }).accountFollows : undefined;
    const followCandidates = params.includeFollowCandidates && session.accountId === params.actorUserId && Array.isArray(rawAccountFollows)
        ? projectSessionFollowCandidatesFromRows(session.accountId, rawAccountFollows as SessionFollowCandidateRow[])
        : undefined;
    return {
        ok: true,
        sessionOwnerId: session.accountId,
        access: admitted.access,
        sessionTag: session.tag,
        sessionEncryptionMode: session.encryptionMode === "plain" ? "plain" : "e2ee",
        recipientAccountIds: await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId: params.sessionId, session: row }),
        sessionState: session,
        deliveryAccess: new Map([[params.actorUserId, row]]),
        sessionOwnerAccountProfile,
        ...(followCandidates ? { followCandidates } : {}),
    };
}

async function loadSessionMutationContextPreservingAccessFailureInTx(
    tx: Tx,
    params: SessionMutationContextPreservingInput,
): Promise<SessionMutationContextTypedResult> {
    return loadSessionMutationContextInTx(tx, params);
}

/** Loads mutation context only after canonical input admission in this transaction. */
export async function loadSessionInputMutationContextInTx(tx: Tx, params: { actorUserId: string; sessionId: string; authentication: SessionAccessAuthentication }): Promise<SessionMutationContextResult> {
    return loadSessionMutationContextInTx(tx, { ...params, kind: "capability", capability: "submitAgentInput" });
}

type SessionInputAccessRefusalCode = "session_access_forbidden" | "team_seat_required" | "team_authentication_required" | "team_authentication_unavailable";

async function loadSessionInputWriteContextInTx(
    tx: Tx, params: { actorUserId: string; sessionId: string; authentication: SessionAccessAuthentication; includeFollowCandidates?: boolean },
): Promise<SessionMutationContextResult | { ok: false; error: "forbidden"; code: SessionInputAccessRefusalCode }> {
    const context = await loadSessionMutationContextPreservingAccessFailureInTx(tx, {
        ...params, kind: "capability", capability: "submitAgentInput", preserveAccessFailure: true,
    });
    if (context.ok) return context;
    if (context.error === "forbidden") return { ok: false, error: "forbidden", code: "session_access_forbidden" };
    if (context.error === "team_seat_required") return { ok: false, error: "forbidden", code: context.error };
    if (context.error === "authentication_required" || context.error === "authentication_unavailable") {
        return { ok: false, error: "forbidden", code: `team_${context.error}` };
    }
    return { ok: false, error: context.error === "unavailable" || context.error === "session-not-found" ? "session-not-found" : "forbidden" };
}

async function loadSessionMutationContextForCapabilityInTx(
    tx: Tx,
    params: { actorUserId: string; sessionId: string; authentication: SessionAccessAuthentication },
    capability: SessionCapability,
): Promise<SessionMutationContextResult> {
    return loadSessionMutationContextInTx(tx, { ...params, kind: "capability", capability });
}

/** Publisher and storage-owner mutation context never broadens to collaborators. */
export async function loadSessionOwnerMutationContextInTx(tx: Tx, params: { actorUserId: string; sessionId: string; admittedAccess?: EffectiveSessionAccess; includeFollowCandidates?: boolean }): Promise<SessionMutationContextResult> {
    return loadSessionMutationContextInTx(tx, { actorUserId: params.actorUserId, sessionId: params.sessionId,
        kind: "owner", ...(params.admittedAccess ? { admittedAccess: params.admittedAccess } : {}),
        ...(params.includeFollowCandidates ? { includeFollowCandidates: true } : {}) });
}

async function preflightOwnerSessionLifecycleAccess(accountId: string, sessionId: string): Promise<EffectiveSessionAccess | undefined> {
    const admission = await inReadSnapshot(tx => assertSessionOwnerInTx({ tx, accountId, sessionId }));
    return admission.ok ? admission.access : undefined;
}

/** The violated unique constraint as names: its fields (SQLite) or its index name (PostgreSQL, MySQL). */
function readUniqueConstraintNames(error: unknown): string[] {
    const constraint = readPrismaUniqueConstraint(error);
    return constraint?.index !== undefined ? [constraint.index] : [...(constraint?.fields ?? [])];
}

/** A P2002 naming SessionMessage (sessionId, localId). A violation that names no constraint
 * stays a candidate; the create path's winner comparison adjudicates it from current rows. */
function isSessionMessageLocalIdConflict(error: unknown): boolean {
    if (!isPrismaErrorCode(error, "P2002") && !isPrismaUniqueConstraintError(error)) return false;
    const names = readUniqueConstraintNames(error).join(",");
    return names === "" || (names.includes("localId") && names.includes("sessionId"));
}

function isDuplicateSessionTurnMutationRace(error: unknown): boolean {
    if (!isPrismaErrorCode(error, "P2002")) return false;
    const targetFields = readUniqueConstraintNames(error);
    if (targetFields.length === 0) return true;
    const joined = targetFields.join(",");
    return (
        (joined.includes("sessionId") && joined.includes("mutationId"))
        || (joined.includes("sessionId") && joined.includes("turnId"))
    );
}

export type CreateSessionMessageResult =
    | {
        ok: true;
        didWrite: true;
        didUpdate: false;
        attentionImpact: SessionMessageAttentionImpact;
        message: SessionMessageWriteRow;
        recipientCursors: RecipientCursor[];
        /** Server-internal: the recipients' committed access facts for the local fan-out. */
        deliveryAccess: SessionDeliveryAccess;
        readyProjection?: SessionReadyProjectionUpdate;
      }
    | {
        ok: true;
        didWrite: false;
        didUpdate: true;
        attentionImpact: SessionMessageAttentionImpact;
        message: SessionMessageWriteRow;
        /** Present when the content changed: the stored revision it replaced. */
        previousRevision?: Readonly<{ updatedAt: Date; sourceUpdatedAt: Date | null }>;
        recipientCursors: RecipientCursor[];
        /** Server-internal: the recipients' committed access facts for the local fan-out. */
        deliveryAccess: SessionDeliveryAccess;
      }
    | {
        ok: true;
        didWrite: false;
        didUpdate: false;
        message: SessionMessageWriteRow;
        recipientCursors: [];
      }
    | { ok: false; error: "invalid-params" | "forbidden" | "session-not-found" | "internal"; code?: SessionTranscriptWriteRejectionCode | SessionInputPermissionModesDisjointError["code"]; databaseErrorCause?: unknown }
    | { ok: false; error: "forbidden"; code: SessionInputAccessRefusalCode }
    | { ok: false; error: "forbidden"; code: "session_publisher_authority_lost" }
    | { ok: false; error: "forbidden"; code: "machine_reach_denied"; details: MachineReachDenialDetailsV1 }
    | { ok: false; error: "local-id-conflict" };

type CreateSessionMessageParamsBase = Readonly<{
    usageTimingV1?: UsageTimingBoundsV1 | null;
    /** Classified by the ingress, never inferred from a user-looking role or content. */
    actorUserId: string;
    sessionId: string;
    localId?: string | null;
    /**
     * A reserved local-ID operation may opt out of ordinary content correction:
     * only an exact stored message is replayable; every difference is refused.
     */
    localIdConflictPolicy?: "identical-or-conflict";
    sidechainId?: string | null;
    messageRole?: unknown;
    trustedSessionEventType?: "ready";
    trustedAttentionImpact?: SessionMessageAttentionImpact;
    publisherAuthority?: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority;
    /** A reserved transcript-only operation admitted by the active publisher. */
    transitionPublisher?: SessionMetadataPublisherPreconditionV1;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams['runtimeComposition'];
    trustedSourceTimestamps?: Readonly<{ createdAt: number; updatedAt: number }>;
    trustedTranscriptObservationProvenance?: SessionTranscriptObservationProvenanceV1;
    trustedSurfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
    trustedToolOutputPart?: StrictSessionStoredMessageContentEnvelope;
    driveReach?: Readonly<{
        callerMachineId: MachineDriveCaller;
        verifiedDriveReach?: VerifiedMachineDriveReach;
        resolveCurrentSessionMachine?: (actor: { accountId: string; sessionId: string }) => Promise<string | null>;
    }>;
}>;

type CreateSessionMessageParams = CreateSessionMessageParamsBase & (
    | Readonly<{ ciphertext: string; content?: never }>
    | Readonly<{ content: PrismaJson.SessionMessageContent; ciphertext?: never }>
) & (
    | Readonly<{ inputAdmission: "authenticatedAccount"; authentication: SessionAccessAuthentication }>
    | Readonly<{ inputAdmission: "transcriptOnly"; authentication?: never }>
);

export type SessionReadyProjectionUpdate = Readonly<{
    latestReadyEventSeq: number;
    latestReadyEventAt: number;
    latestReadyEventLocalId?: string;
}>;

type SuccessfulSessionEditAccess = Extract<SessionMutationContextResult, { ok: true }>;

type TrustedLocalIdReconciliation =
    | {
        status: "not-found";
        access: SuccessfulSessionEditAccess;
        resolvedRole: SessionMessageRole | null;
        attentionImpact: SessionMessageAttentionImpact;
      }
    | {
        status: "reconciled";
        result: SessionWriteInTxResult<CreateSessionMessageResult>;
      };

function resolveSessionMessageRoleForWrite(params: Readonly<{
    content: PrismaJson.SessionMessageContent;
    suppliedRole: unknown;
    sessionId: string;
    storageMode: "e2ee" | "plain";
}>): SessionMessageRole | null {
    return resolveSessionMessageRole({
        content: params.content,
        suppliedRole: params.suppliedRole,
        telemetry: {
            sessionId: params.sessionId,
            storageMode: params.storageMode,
            source: "session-message",
        },
    }).messageRole;
}

async function reconcileExistingTrustedLocalIdInTx(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    sessionId: string;
    localId: string;
    sidechainId: string | null;
    content: PrismaJson.SessionMessageContent;
    suppliedRole: unknown;
    trustedAttentionImpact?: SessionMessageAttentionImpact;
    sourceCreatedAt: Date;
    sourceUpdatedAt: Date;
    usageTimingV1?: UsageTimingBoundsV1 | null;
    provenance: SessionTranscriptObservationProvenanceV1;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
    toolOutputPart?: StrictSessionStoredMessageContentEnvelope;
    storagePolicy: SessionTranscriptStoragePolicy;
}>): Promise<TrustedLocalIdReconciliation> {
    const accessStartedAt = Date.now();
    const access = await loadSessionOwnerMutationContextInTx(params.tx, {
        actorUserId: params.actorUserId,
        sessionId: params.sessionId,
        includeFollowCandidates: true,
    });
    observeCreateSessionMessageStage({
        stage: "access",
        durationMs: Date.now() - accessStartedAt,
        result: access.ok ? "ok" : "error",
    });
    if (!access.ok) {
        return { status: "reconciled", result: { ok: false, error: access.error } };
    }

    // Existing trusted local-id rows can advance their source watermark or
    // backfill role without traversing the insert writer. Delegate their
    // content admission to that same canonical owner before either mutation.
    const storageAdmission = validateSessionTranscriptStoredContent({
        content: params.content,
        sessionEncryptionMode: access.sessionEncryptionMode,
        storagePolicy: params.storagePolicy,
    });
    if (!storageAdmission.ok) {
        return {
            status: "reconciled",
            result: {
                ok: false,
                error: "invalid-params",
                code: storageAdmission.code,
            },
        };
    }

    const resolvedRole = resolveSessionMessageRoleForWrite({
        content: params.content,
        suppliedRole: params.suppliedRole,
        sessionId: params.sessionId,
        storageMode: access.sessionEncryptionMode,
    });
    const trustedLocalIdAttentionImpact = access.sessionOwnerId === params.actorUserId && resolvedRole === "event"
        ? agentEventLocalIdAttentionImpact(params.localId)
        : null;
    const attentionImpact = resolveMessageAttentionImpact({
        content: params.content,
        localId: params.localId ?? null,
        explicitAttentionImpact:
            resolveSessionOwnedAttentionImpact(access.sessionTag)
            ?? params.trustedAttentionImpact
            ?? trustedLocalIdAttentionImpact
            ?? undefined,
    });
    const existing = await params.tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: params.sessionId, localId: params.localId } },
        select: SESSION_MESSAGE_WRITE_SELECT,
    }).then(row => decodeStoredSessionMessage(row));
    if (!existing) {
        return {
            status: "not-found",
            access,
            resolvedRole,
            attentionImpact,
        };
    }

    const toolOutput = params.toolOutputPart
        ? { sessionId: params.sessionId, localId: params.localId, part: params.toolOutputPart } : undefined;
    prepareSessionMessageToolOutputForWrite(params.content, toolOutput);

    // A pre-provenance writer may already have committed this deterministic
    // history local id before transcript-observation metadata existed. The
    // local id remains the idempotency authority: acknowledge that exact
    // recovered-history effect without rewriting randomized ciphertext or
    // allowing a live observation to cross the compatibility seam.
    if (
        existing.transcriptObservationProvenance == null
        && isRecoveredHistoryTranscriptObservationProvenance(params.provenance)
    ) {
        if ((existing.sidechainId ?? null) !== params.sidechainId) {
            return { status: "reconciled", result: { ok: false, error: "invalid-params" } };
        }
        return {
            status: "reconciled",
            result: {
                ok: true,
                didWrite: false,
                didUpdate: false,
                message: toSessionMessageWriteRow(existing),
                recipientCursors: [],
            },
        };
    }

    const parsedExistingProvenance = SessionTranscriptObservationProvenanceV1Schema.safeParse(
        existing.transcriptObservationProvenance,
    );
    if (
        (existing.sidechainId ?? null) !== params.sidechainId
        || !parsedExistingProvenance.success
        || !isDeepStrictEqual(parsedExistingProvenance.data, params.provenance)
    ) {
        return { status: "reconciled", result: { ok: false, error: "invalid-params" } };
    }

    // Worker updates are original publications. An Action replay can reseal
    // the report with fresh source timestamps; return its existing receipt.
    if (params.sidechainId === null && resolvedRole === "event" && existing.messageRole === "event"
        && params.provenance.kind === "non_dependent" && params.provenance.source === "background"
        && readPublishedOriginalFollowEvent(params.content, params.localId, createPlainTranscriptRecordReader(params.content))?.kind === "update_posted"
        && readPublishedOriginalFollowEvent(existing.content, existing.localId, createPlainTranscriptRecordReader(existing.content))?.kind === "update_posted") {
        return {
            status: "reconciled",
            result: {
                ok: true,
                didWrite: false,
                didUpdate: false,
                message: toSessionMessageWriteRow(existing),
                recipientCursors: [],
            },
        };
    }

    if (
        existing.sourceCreatedAt?.getTime() !== params.sourceCreatedAt.getTime()
        || existing.sourceUpdatedAt === null
        || params.sourceUpdatedAt.getTime() < existing.sourceUpdatedAt.getTime()
    ) {
        return { status: "reconciled", result: { ok: false, error: "invalid-params" } };
    }

    const contentRoleComparison = compareSessionMessageContentAndRole({
        existing,
        candidate: { content: params.content, messageRole: resolvedRole },
    });
    if (contentRoleComparison.kind === "role-conflict") {
        return {
            status: "reconciled",
            result: {
                ok: false,
                error: "invalid-params",
                code: "session_message_role_conflict",
            },
        };
    }
    const advancesWatermark = params.sourceUpdatedAt.getTime() > existing.sourceUpdatedAt.getTime();
    const backfillsRole = contentRoleComparison.kind === "match" && contentRoleComparison.backfillsRole;
    if (contentRoleComparison.kind === "match" && !advancesWatermark && !backfillsRole) {
        return {
            status: "reconciled",
            result: {
                ok: true,
                didWrite: false,
                didUpdate: false,
                message: toSessionMessageWriteRow(existing),
                recipientCursors: [],
            },
        };
    }

    const writeAuthority = await validateSessionTranscriptWriteAuthorityInTx(params.tx, {
        sessionId: params.sessionId,
        writeAuthority: "hosted",
    });
    if (!writeAuthority.ok) {
        return {
            status: "reconciled",
            result: {
                ok: false,
                error: "invalid-params",
                code: writeAuthority.code,
            },
        };
    }

    if (contentRoleComparison.kind === "match") {
        const updated = await updateSessionMessageAtCurrentRevisionInTx({
            tx: params.tx,
            id: existing.id,
            rowRevision: existing.rowRevision,
            data: {
                ...(advancesWatermark ? { sourceUpdatedAt: params.sourceUpdatedAt } : {}),
                ...(backfillsRole ? { messageRole: resolvedRole } : {}),
                rowRevision: { increment: BigInt(1) },
            },
        });
        if (!backfillsRole) {
            return {
                status: "reconciled",
                result: {
                    ok: true,
                    didWrite: false,
                    didUpdate: false,
                    message: toSessionMessageWriteRow(updated),
                    recipientCursors: [],
                },
            };
        }
        const recipientCursors = await markSessionProjectionRecipientsChanged({
            tx: params.tx,
            sessionId: params.sessionId,
            hint: { updatedMessageSeq: updated.seq, updatedMessageId: updated.id, updatedMessageUpdatedAt: updated.updatedAt.getTime() },
            // Transcript rows never change owner metadata (Memory locality).
            memoryLocalityChanged: false,
            recipientAccountIds: access.recipientAccountIds,
            // Every createSessionMessage caller pushes `message-updated` to each recipient.
            sessionAudienceReceivesUpdate: true,
        });
        return {
            status: "reconciled",
            result: sessionRecipientPublicationResult({
                ok: true,
                didWrite: false,
                didUpdate: true,
                attentionImpact,
                message: toSessionMessageWriteRow(updated),
                recipientCursors,
                deliveryAccess: await readSessionDeliveryAccessInTx(params.tx, { sessionId: params.sessionId,
                    recipientAccountIds: recipientCursors.map(cursor => cursor.accountId), known: access.deliveryAccess }),
            }),
        };
    }

    const admittedSurfaceItemReference = await admitSessionTranscriptSurfaceItemReferenceInTx(params.tx, {
        accountId: access.sessionOwnerId, sessionId: params.sessionId,
        sessionEncryptionMode: access.sessionEncryptionMode, surfaceItemReference: params.surfaceItemReference,
    });
    const updated = await updateSessionMessageAtCurrentRevisionInTx({
        tx: params.tx,
        id: existing.id,
        rowRevision: existing.rowRevision,
        toolOutput,
        data: {
            content: params.content,
            usageTimingV1: params.usageTimingV1 ?? prismaRuntime.DbNull,
            surfaceItemReference: admittedSurfaceItemReference ?? prismaRuntime.DbNull,
            sidechainId: params.sidechainId,
            messageRole: resolvedRole,
            sourceUpdatedAt: params.sourceUpdatedAt,
            rowRevision: { increment: BigInt(1) },
        },
    });
    const recipientCursors = await markSessionProjectionRecipientsChanged({
        tx: params.tx,
        sessionId: params.sessionId,
        hint: { updatedMessageSeq: updated.seq, updatedMessageId: updated.id, updatedMessageUpdatedAt: updated.updatedAt.getTime() },
        // Transcript rows never change owner metadata (Memory locality).
        memoryLocalityChanged: false,
        recipientAccountIds: access.recipientAccountIds,
        // Every createSessionMessage caller pushes `message-updated` to each recipient.
        sessionAudienceReceivesUpdate: true,
    });
    return {
        status: "reconciled",
        result: sessionRecipientPublicationResult({
            ok: true,
            didWrite: false,
            didUpdate: true,
            attentionImpact,
            message: toSessionMessageWriteRow(updated, undefined, params.toolOutputPart),
            // The stored revision this content replaced: publishers relay a producer's
            // append only when it names exactly this base.
            previousRevision: { updatedAt: existing.updatedAt, sourceUpdatedAt: existing.sourceUpdatedAt },
            recipientCursors,
            deliveryAccess: await readSessionDeliveryAccessInTx(params.tx, { sessionId: params.sessionId,
                recipientAccountIds: recipientCursors.map(cursor => cursor.accountId), known: access.deliveryAccess }),
        }),
    };
}

function settleDirectMessageContent(
    content: PrismaJson.SessionMessageContent,
    receipt: SessionInputAdmissionReceiptV1 | null | undefined,
): PrismaJson.SessionMessageContent {
    if (content.t !== "plain" || !receipt) return content;
    const body = content.v;
    if (!body || typeof body !== "object" || Array.isArray(body)) return content;
    const provenance = settleSessionMessageProvenanceV1({ directInputAdmissionReceipt: receipt });
    if (!provenance) return content;
    const meta = 'meta' in body && body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)
        ? body.meta as Record<string, unknown>
        : undefined;
    return {
        t: "plain",
        v: {
            ...body,
            meta: { ...stripSessionInputProtectedMeta(meta), [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance },
        },
    };
}

export async function createSessionMessage(params: CreateSessionMessageParams): Promise<CreateSessionMessageResult> {
    return await createSessionMessageAttempt(params, true);
}

async function createSessionMessageAttempt(
    params: CreateSessionMessageParams,
    retryOnRowRevisionRace: boolean,
): Promise<CreateSessionMessageResult> {
    const totalStartedAt = Date.now();
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const ciphertext = "ciphertext" in params && typeof params.ciphertext === "string" ? params.ciphertext : "";
    const directTokenInput = params.inputAdmission === "authenticatedAccount" && params.authentication.apiTokenGrant !== undefined;
    if (directTokenInput && (
        params.messageRole !== undefined && params.messageRole !== null && params.messageRole !== "user"
        || params.trustedSessionEventType !== undefined
        || params.trustedTranscriptObservationProvenance !== undefined
        || params.trustedSurfaceItemReference !== undefined
        || params.trustedToolOutputPart !== undefined
    )) return { ok: false, error: "invalid-params" };
    const localId = typeof params.localId === "string" ? params.localId : null;
    const parsedSidechainId = parseSessionMessageSidechainId(params.sidechainId, { emptyString: "invalid" });
    if (!parsedSidechainId.ok) {
        return { ok: false, error: "invalid-params" };
    }
    const sidechainId = parsedSidechainId.sidechainId;
    const sourceTimestamps = params.trustedSourceTimestamps;
    const hasTrustedProvenance = params.trustedTranscriptObservationProvenance !== undefined;
    const publisher = params.publisherAuthority;
    const isHomePublisher = publisher !== undefined && "kind" in publisher;
    if (isHomePublisher && (params.inputAdmission !== "transcriptOnly" || params.transitionPublisher)) {
        return { ok: false, error: "invalid-params" };
    }
    const requiresPublisherFence = isHomePublisher || hasTrustedProvenance;
    const readPublisherRefusal = async (tx: Tx) => {
        if (publisher && await fenceExactCurrentPublisherAuthorityInTx(tx, publisher, actorUserId, sessionId, { admittedWork: true })) {
            return null;
        }
        return isHomePublisher
            ? { ok: false, error: "forbidden", code: "session_publisher_authority_lost" } as const
            : { ok: false, error: "forbidden" } as const;
    };
    if ((params.trustedSurfaceItemReference !== undefined && !hasTrustedProvenance)
        || (params.trustedToolOutputPart !== undefined && (!hasTrustedProvenance || !localId))) {
        return { ok: false, error: 'invalid-params' };
    }
    if ((sourceTimestamps === undefined) !== !hasTrustedProvenance) {
        return { ok: false, error: "invalid-params" };
    }
    if (sourceTimestamps && (
        !Number.isSafeInteger(sourceTimestamps.createdAt)
        || sourceTimestamps.createdAt < 0
        || !Number.isSafeInteger(sourceTimestamps.updatedAt)
        || sourceTimestamps.updatedAt < sourceTimestamps.createdAt
    )) {
        return { ok: false, error: "invalid-params" };
    }
    const sourceCreatedAt = sourceTimestamps ? new Date(sourceTimestamps.createdAt) : null;
    const sourceUpdatedAt = sourceTimestamps ? new Date(sourceTimestamps.updatedAt) : null;
    if (
        sourceTimestamps
        && (!Number.isFinite(sourceCreatedAt?.getTime()) || !Number.isFinite(sourceUpdatedAt?.getTime()))
    ) {
        return { ok: false, error: "invalid-params" };
    }

    const rawContent = "content" in params ? params.content : ciphertext ? ({ t: "encrypted", c: ciphertext } satisfies PrismaJson.SessionMessageContent) : null;

    if (!sessionId || !actorUserId || !rawContent) {
        return { ok: false, error: "invalid-params" };
    }

    if (rawContent.t === "encrypted" && (!rawContent.c || typeof rawContent.c !== "string")) {
        return { ok: false, error: "invalid-params" };
    }
    if (rawContent.t === "plain" && !("v" in rawContent)) {
        return { ok: false, error: "invalid-params" };
    }
    const content = normalizeSessionMessageContentForStorage(stripUnboundHomePictureCustody(rawContent));
    if (!content) return { ok: false, error: "invalid-params" };
    const readPlainRecord = createPlainTranscriptRecordReader(content);
    const admitDirectInput = (access: SuccessfulSessionEditAccess, role: SessionMessageRole | null) => {
        // A collaborator's declared transcript role cannot establish the role of opaque input.
        if (params.inputAdmission !== "authenticatedAccount" || hasTrustedProvenance
            || (role !== "user" && access.access.level === "owner" && params.authentication.sentByEmbedVisitor === undefined)) {
            return undefined;
        }
        return buildSessionInputAdmissionReceipt({
            issuer: "authenticatedAccount",
            access: access.access,
            sentByEmbedVisitor: params.authentication.sentByEmbedVisitor,
            callerInputConstraints: params.authentication.callerInputConstraints ?? params.authentication.apiTokenGrant,
        });
    };

    const encryptionPolicy = readEncryptionFeatureEnv(process.env);

    const resolveRoleForStorageMode = (storageMode: "e2ee" | "plain", ownerAccountId = actorUserId) =>
        resolveSessionMessageRoleForWrite({
            content,
            suppliedRole: readSuppliedMessageRole({ actorAccountId: actorUserId, ownerAccountId, withApiToken: directTokenInput, content,
                messageRole: params.messageRole }),
            sessionId,
            storageMode,
        });
    if (directTokenInput && content.t === "plain" && resolveRoleForStorageMode("plain") !== "user") {
        return { ok: false, error: "invalid-params" };
    }

    try {
        return await inTx(async (tx): Promise<SessionWriteInTxResult<CreateSessionMessageResult>> => {
            if (params.driveReach) {
                const denied = await readSessionMachineDriveRefusalInTx(tx, {
                    accountId: actorUserId,
                    sessionId,
                    callerMachineId: params.driveReach.callerMachineId,
                    ...(params.driveReach.verifiedDriveReach ? { verifiedDriveReach: params.driveReach.verifiedDriveReach } : {}),
                    resolveCurrentSessionMachine: params.driveReach.resolveCurrentSessionMachine,
                });
                if (denied) return { ok: false, error: "forbidden", code: denied.code, details: denied.details };
            }
            if (requiresPublisherFence) {
                const publisherRefusal = await readPublisherRefusal(tx);
                if (publisherRefusal) return publisherRefusal;
            }
            let access: SuccessfulSessionEditAccess;
            let resolvedRole: SessionMessageRole | null;
            let attentionImpact: SessionMessageAttentionImpact;
            if (localId && hasTrustedProvenance) {
                if (
                    !sourceCreatedAt
                    || !sourceUpdatedAt
                    || !params.trustedTranscriptObservationProvenance
                ) {
                    return { ok: false, error: "invalid-params" };
                }
                const reconciliation = await reconcileExistingTrustedLocalIdInTx({
                    tx,
                    actorUserId,
                    sessionId,
                    localId,
                    sidechainId,
                    content,
                    suppliedRole: params.messageRole,
                    trustedAttentionImpact: params.trustedAttentionImpact,
                    sourceCreatedAt,
                    sourceUpdatedAt,
                    usageTimingV1: params.usageTimingV1,
                    provenance: params.trustedTranscriptObservationProvenance,
                    surfaceItemReference: params.trustedSurfaceItemReference,
                    toolOutputPart: params.trustedToolOutputPart,
                    storagePolicy: encryptionPolicy.storagePolicy,
                });
                if (reconciliation.status === "reconciled") {
                    if (!reconciliation.result.ok) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                    }
                    return reconciliation.result;
                }
                ({ access, resolvedRole, attentionImpact } = reconciliation);
            } else {
                if (params.transitionPublisher && !await fenceExactCurrentPublisherAuthorityInTx(tx, {
                    accountId: actorUserId,
                    sessionId,
                    machineId: params.transitionPublisher.machineId,
                    publisherGeneration: BigInt(params.transitionPublisher.publisherGeneration),
                }, actorUserId, sessionId)) {
                    return { ok: false, error: "forbidden", code: "session_publisher_authority_lost" };
                }
                const accessStartedAt = Date.now();
                const accessResult = params.inputAdmission === "authenticatedAccount"
                    ? await loadSessionInputWriteContextInTx(tx, {
                        actorUserId,
                        sessionId,
                        authentication: params.authentication,
                        includeFollowCandidates: true,
                    })
                    : await loadSessionOwnerMutationContextInTx(tx, { actorUserId, sessionId, includeFollowCandidates: true });
                observeCreateSessionMessageStage({
                    stage: "access",
                    durationMs: Date.now() - accessStartedAt,
                    result: accessResult.ok ? "ok" : "error",
                });
                if (!accessResult.ok) {
                    observeCreateSessionMessageStage({
                        stage: "total",
                        durationMs: Date.now() - totalStartedAt,
                        result: "error",
                    });
                    return accessResult;
                }
                access = accessResult;
                resolvedRole = resolveRoleForStorageMode(access.sessionEncryptionMode, access.sessionOwnerId);
                const trustedLocalIdAttentionImpact = access.sessionOwnerId === actorUserId && resolvedRole === "event"
                    ? agentEventLocalIdAttentionImpact(localId)
                    : null;
                attentionImpact = resolveMessageAttentionImpact({
                    content,
                    readPlainRecord,
                    localId: localId ?? null,
                    explicitAttentionImpact:
                        resolveSessionOwnedAttentionImpact(access.sessionTag)
                        ?? params.trustedAttentionImpact
                        ?? trustedLocalIdAttentionImpact
                        ?? undefined,
                });
            }

            const persistStartedAt = Date.now();
            // One Follow read serves the writer's read-state stamping and the alert decision below.
            const followCandidates = access.followCandidates
                ?? await readSessionFollowCandidatesInTx(tx, { sessionId, ownerAccountId: access.sessionOwnerId });
            const inputAdmissionReceipt = admitDirectInput(access, resolvedRole);
            const persisted = await writeSessionTranscriptMessageInTx(tx, {
                usageTimingV1: params.usageTimingV1,
                sessionId,
                activelyFollowingAccountIds: followCandidates.activelyFollowingAccountIds,
                // The sequence write records meaningful activity in the same Session row write.
                recordsMeaningfulActivity: attentionImpact.affectsMeaningfulActivity,
                writeAuthority: "hosted",
                sessionEncryptionMode: access.sessionEncryptionMode,
                storagePolicy: encryptionPolicy.storagePolicy,
                content: settleDirectMessageContent(content, inputAdmissionReceipt),
                attentionImpact,
                localId,
                sidechainId,
                messageRole: resolvedRole,
                surfaceItemReference: params.trustedSurfaceItemReference,
                toolOutputPart: params.trustedToolOutputPart,
                inputAdmissionReceipt,
                knownAuthorAccountProfile: access.sessionOwnerAccountProfile,
                ...(sourceCreatedAt ? { sourceCreatedAt } : {}),
                ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
                ...(params.trustedTranscriptObservationProvenance
                    ? { transcriptObservationProvenance: params.trustedTranscriptObservationProvenance }
                    : {}),
            });
            if (!persisted.ok) {
                observeCreateSessionMessageStage({
                    stage: "total",
                    durationMs: Date.now() - totalStartedAt,
                    result: "error",
                });
                return { ok: false, error: "invalid-params", code: persisted.code };
            }
            const created = persisted.message;
            const originalFollowEvent = resolvedRole === 'event' && sidechainId === null
                && actorUserId === access.sessionOwnerId
                && !isRecoveredHistoryTranscriptObservationProvenance(params.trustedTranscriptObservationProvenance)
                && publisher
                // A trusted observation or a Home write already fenced its publisher in this transaction.
                && (isHomePublisher || hasTrustedProvenance
                    || await hasExactCurrentPublisherAuthorityInTx(tx, publisher, actorUserId, sessionId,
                        undefined, { admittedWork: true }))
                ? readPublishedOriginalFollowEvent(content, localId, readPlainRecord) : undefined;
            if (params.inputAdmission === "authenticatedAccount" && resolvedRole === "user") {
                for (const recipientAccountId of access.recipientAccountIds) {
                    scheduleSessionPersonalEvent(tx, recipientAccountId, {
                        type: "session-personal-event", sessionId, eventId: created.id, event: "human_message",
                        message: { sequenceDomain: "session_transcript", messageSeq: created.seq }, sourceAccountId: actorUserId,
                    });
                }
                // Remote alerts never notify `sourceAccountId` about its own human post.
                // When the owner posts on a Session with no other active follower, skip the
                // post-commit recipient/device census completely across all dialects.
                if (
                    access.sessionOwnerId !== actorUserId
                    || followCandidates.activelyFollowingAccountIds.some((accountId) => accountId !== actorUserId)
                ) {
                    afterTx(tx, () => scheduleSessionActivityRemoteAlerts({
                        sessionId,
                        event: "human_message",
                        committedMessage: { domain: "session_transcript", seq: created.seq },
                        sourceAccountId: actorUserId,
                    }));
                }
            }
            const readyProjection = await updateSessionMessageActivityProjection(tx, {
                sessionId,
                created,
                trustedSessionEventType: resolveReadyProjectionEventType({
                    actorUserId,
                    sessionOwnerId: access.sessionOwnerId,
                    content,
                    readPlainRecord,
                    requestedSessionEventType: params.trustedSessionEventType,
                }),
            });
            if (
                !(params.inputAdmission === "authenticatedAccount" && resolvedRole === "user")
                && attentionImpact.affectsUnread
                && !readyProjection
            ) {
                // The canonical attention-impact classifier distinguishes a
                // newly published material message from replay/history and
                // non-attention system rows without reading ciphertext here.
                for (const recipientAccountId of access.recipientAccountIds) {
                    scheduleSessionPersonalEvent(tx, recipientAccountId, {
                        type: "session-personal-event", sessionId, eventId: created.id, event: "message",
                        message: { sequenceDomain: "session_transcript", messageSeq: created.seq },
                        ...(originalFollowEvent ? { followEvent: originalFollowEvent } : {}),
                    });
                }
                // Most streamed lines can reach nobody (no candidate's Follow selects them): no alert work.
                if (canSessionFollowEventSelectAnyCandidate({ event: "message", candidates: followCandidates,
                    ...(originalFollowEvent ? { followEvent: originalFollowEvent } : {}) })) afterTx(tx, () => scheduleSessionActivityRemoteAlerts({
                    sessionId,
                    event: "message",
                    committedMessage: { domain: "session_transcript", seq: created.seq },
                    ...(originalFollowEvent ? { followEvent: originalFollowEvent } : {}),
                    // Only the native main-session agent/event observer owns
                    // this semantic sender. Raw user observations have no
                    // protected human admission and remain Home-owned.
                    ...(params.runtimeComposition && (resolvedRole === 'agent' || resolvedRole === 'event')
                        && sidechainId === null && actorUserId === access.sessionOwnerId
                        && !isRecoveredHistoryTranscriptObservationProvenance(params.trustedTranscriptObservationProvenance)
                        ? { runtimeComposition: params.runtimeComposition } : {}),
                }));
            }
            observeCreateSessionMessageStage({
                stage: "persist",
                durationMs: Date.now() - persistStartedAt,
                result: "ok",
            });

            const changeTrackingStartedAt = Date.now();
            const recipientCursors = await markSessionProjectionRecipientsChanged({
                tx,
                sessionId,
                hint: {
                    lastMessageSeq: created.seq,
                    lastMessageId: created.id,
                    memoryIndexableAppendChanged: mayBeMemoryIndexableMainTranscriptAppend({ messageRole: resolvedRole, sidechainId }),
                },
                // Transcript rows never change owner metadata (Memory locality).
                memoryLocalityChanged: false,
                recipientAccountIds: access.recipientAccountIds,
                publication: persisted.publication,
                // Every createSessionMessage caller pushes `new-message` to each recipient.
                sessionAudienceReceivesUpdate: true,
            });
            observeCreateSessionMessageStage({
                stage: "change_tracking",
                durationMs: Date.now() - changeTrackingStartedAt,
                result: "ok",
            });

            observeCreateSessionMessageStage({
                stage: "total",
                durationMs: Date.now() - totalStartedAt,
                result: "ok",
            });

            const deliveryAccess = recipientCursors.length === 1 && access.deliveryAccess.has(recipientCursors[0]!.accountId)
                ? access.deliveryAccess
                : await readSessionDeliveryAccessInTx(tx, {
                    sessionId,
                    recipientAccountIds: recipientCursors.map(cursor => cursor.accountId),
                    known: access.deliveryAccess,
                });
            return sessionRecipientPublicationResult({
                ok: true,
                didWrite: true,
                didUpdate: false,
                attentionImpact,
                message: toSessionMessageWriteRow(created, persisted.authorAccountProfile, params.trustedToolOutputPart),
                recipientCursors,
                deliveryAccess,
                ...(readyProjection ? { readyProjection } : {}),
            });
        }, { isolationLevel: "ReadCommitted" });
    } catch (e) {
        if (e instanceof SessionInputPermissionModesDisjointError) {
            return { ok: false, error: "invalid-params", code: e.code };
        }
        if (e instanceof SessionMessageToolOutputAlreadyExpiredError || e instanceof SessionMessageToolOutputInvalidError) {
            return { ok: false, error: "invalid-params", code: e.code };
        }
        if (e instanceof SessionMessageRowRevisionRaceError && retryOnRowRevisionRace) {
            // The conditional update did not mutate or publish. Restart through
            // the same owner once so access, publisher currentness, authority,
            // and the winner comparison are all evaluated from current rows.
            return await createSessionMessageAttempt(params, false);
        }
        if (localId && isSessionMessageLocalIdConflict(e)) {
            if (hasTrustedProvenance) {
                try {
                    return await inTx(async (tx): Promise<SessionWriteInTxResult<CreateSessionMessageResult>> => {
                        if (
                            !sourceCreatedAt
                            || !sourceUpdatedAt
                            || !params.trustedTranscriptObservationProvenance
                        ) {
                            return { ok: false, error: "invalid-params" };
                        }
                        if (requiresPublisherFence) {
                            const publisherRefusal = await readPublisherRefusal(tx);
                            if (publisherRefusal) return publisherRefusal;
                        }
                        const reconciliation = await reconcileExistingTrustedLocalIdInTx({
                            tx,
                            actorUserId,
                            sessionId,
                            localId,
                            sidechainId,
                            content,
                            suppliedRole: params.messageRole,
                            trustedAttentionImpact: params.trustedAttentionImpact,
                            sourceCreatedAt,
                            sourceUpdatedAt,
                            usageTimingV1: params.usageTimingV1,
                            provenance: params.trustedTranscriptObservationProvenance,
                            surfaceItemReference: params.trustedSurfaceItemReference,
                            toolOutputPart: params.trustedToolOutputPart,
                            storagePolicy: encryptionPolicy.storagePolicy,
                        });
                        return reconciliation.status === "reconciled"
                            ? reconciliation.result
                            : { ok: false, error: "invalid-params" };
                    }, { isolationLevel: "ReadCommitted" });
                } catch (error) {
                    if (error instanceof SessionMessageToolOutputAlreadyExpiredError || error instanceof SessionMessageToolOutputInvalidError) {
                        return { ok: false, error: "invalid-params", code: error.code };
                    }
                    if (error instanceof SessionMessageRowRevisionRaceError && retryOnRowRevisionRace) {
                        return await createSessionMessageAttempt(params, false);
                    }
                    if (readDatabaseErrorCode(error) !== null) {
                        return { ok: false, error: "internal", databaseErrorCause: error };
                    }
                    return { ok: false, error: "internal" };
                }
            }
            try {
                return await inTx(async (tx): Promise<SessionWriteInTxResult<CreateSessionMessageResult>> => {
                    if (requiresPublisherFence) {
                        const publisherRefusal = await readPublisherRefusal(tx);
                        if (publisherRefusal) return publisherRefusal;
                    }
                    const accessStartedAt = Date.now();
                    const access = params.inputAdmission === "authenticatedAccount"
                        ? await loadSessionInputWriteContextInTx(tx, {
                            actorUserId,
                            sessionId,
                            authentication: params.authentication,
                        })
                        : await loadSessionOwnerMutationContextInTx(tx, { actorUserId, sessionId });
                    observeCreateSessionMessageStage({
                        stage: "access",
                        durationMs: Date.now() - accessStartedAt,
                        result: access.ok ? "ok" : "error",
                    });
                    if (!access.ok) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return access;
                    }

                    const existing = await tx.sessionMessage.findUnique({
                        where: { sessionId_localId: { sessionId, localId } },
                        select: SESSION_MESSAGE_WRITE_SELECT,
                    }).then(row => decodeStoredSessionMessage(row));
                    if (!existing) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return { ok: false as const, error: "internal" as const };
                    }
                    const requiresIdenticalLocalId = params.localIdConflictPolicy === "identical-or-conflict";
                    if ((existing.sidechainId ?? null) !== sidechainId) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return requiresIdenticalLocalId
                            ? { ok: false as const, error: "local-id-conflict" as const }
                            : { ok: false as const, error: "invalid-params" as const };
                    }

                    const resolvedRole = resolveRoleForStorageMode(access.sessionEncryptionMode, access.sessionOwnerId);
                    const storedReceipt = existing.inputAdmissionReceipt == null ? null
                        : readStoredSessionInputAdmissionReceipt(existing.inputAdmissionReceipt);
                    const admittedReceipt = admitDirectInput(access, resolvedRole) ?? null;
                    if (storedReceipt !== null && (!storedReceipt
                        || admittedReceipt !== null && !isSameSessionInputAdmissionIssuer(storedReceipt, admittedReceipt))) {
                        return { ok: false as const, error: "local-id-conflict" as const };
                    }
                    // Every row another Account wrote carries that Account's receipt. A row without one
                    // came from the Session's own process or its owner, so only the owner may change it.
                    // Compare Accounts, not access levels: the owner's restricted Runner has edit access.
                    if (storedReceipt === null && actorUserId !== access.sessionOwnerId) {
                        return { ok: false as const, error: "local-id-conflict" as const };
                    }
                    const settledReceipt = storedReceipt ?? admittedReceipt;
                    const settledContent = settleDirectMessageContent(content, settledReceipt);
                    const derivedAuthor = deriveSessionMessageAuthorAccountIdV1({
                        messageRole: parseSessionMessageRole(existing.messageRole) ?? resolvedRole,
                        inputAdmissionReceipt: settledReceipt,
                    });
                    if (existing.authorAccountId != null && existing.authorAccountId !== derivedAuthor) {
                        return { ok: false as const, error: "local-id-conflict" as const };
                    }
                    const needsReceiptBackfill = storedReceipt === null && admittedReceipt !== null;
                    const survivingAuthor = existing.authorAccountId == null
                        ? await resolveSurvivingSessionMessageAuthorAccountIdInTx(tx, derivedAuthor)
                        : existing.authorAccountId;
                    const needsAuthorBackfill = existing.authorAccountId == null && survivingAuthor !== null;
                    const needsAdmissionBackfill = needsReceiptBackfill || needsAuthorBackfill;
                    const trustedLocalIdAttentionImpact = access.sessionOwnerId === actorUserId && resolvedRole === "event"
                        ? agentEventLocalIdAttentionImpact(localId)
                        : null;
                    const attentionImpact = resolveMessageAttentionImpact({
                        content,
                        localId: localId ?? null,
                        explicitAttentionImpact:
                            resolveSessionOwnedAttentionImpact(access.sessionTag)
                            ?? params.trustedAttentionImpact
                            ?? trustedLocalIdAttentionImpact
                            ?? undefined,
                    });
                    const contentRoleComparison = compareSessionMessageContentAndRole({
                        existing,
                        candidate: { content: settledContent, messageRole: resolvedRole },
                    });
                    if (requiresIdenticalLocalId) {
                        if (contentRoleComparison.kind === "match" && !contentRoleComparison.backfillsRole && !needsAdmissionBackfill) {
                            observeCreateSessionMessageStage({
                                stage: "total",
                                durationMs: Date.now() - totalStartedAt,
                                result: "ok",
                            });
                            return {
                                ok: true as const,
                                didWrite: false as const,
                                didUpdate: false as const,
                                message: toSessionMessageWriteRow(existing),
                                recipientCursors: [],
                            };
                        }
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return { ok: false as const, error: "local-id-conflict" as const };
                    }
                    if (contentRoleComparison.kind === "role-conflict") {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return {
                            ok: false as const,
                            error: "invalid-params" as const,
                            code: "session_message_role_conflict" as const,
                        };
                    }
                    if (contentRoleComparison.kind === "match" && !contentRoleComparison.backfillsRole && !needsAdmissionBackfill) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "ok",
                        });
                        return {
                            ok: true as const,
                            didWrite: false as const,
                            didUpdate: false as const,
                            message: toSessionMessageWriteRow(existing),
                            recipientCursors: [],
                        };
                    }

                    const duplicateStorageAdmission = validateSessionTranscriptStoredContent({
                        content: settledContent,
                        sessionEncryptionMode: access.sessionEncryptionMode,
                        storagePolicy: encryptionPolicy.storagePolicy,
                    });
                    if (!duplicateStorageAdmission.ok) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return {
                            ok: false as const,
                            error: "invalid-params" as const,
                            code: duplicateStorageAdmission.code,
                        };
                    }
                    const duplicateWriteAuthority = await validateSessionTranscriptWriteAuthorityInTx(tx, {
                        sessionId,
                        writeAuthority: "hosted",
                    });
                    if (!duplicateWriteAuthority.ok) {
                        observeCreateSessionMessageStage({
                            stage: "total",
                            durationMs: Date.now() - totalStartedAt,
                            result: "error",
                        });
                        return {
                            ok: false as const,
                            error: "invalid-params" as const,
                            code: duplicateWriteAuthority.code,
                        };
                    }

                    const duplicateUpdateStartedAt = Date.now();
                    const updated = await updateSessionMessageAtCurrentRevisionInTx({
                        tx,
                        id: existing.id,
                        rowRevision: existing.rowRevision,
                        data: contentRoleComparison.kind === "match"
                            ? {
                                ...(contentRoleComparison.backfillsRole ? { messageRole: resolvedRole } : {}),
                                ...(needsReceiptBackfill ? { inputAdmissionReceipt: admittedReceipt! } : {}),
                                ...(needsAuthorBackfill ? { authorAccountId: survivingAuthor } : {}),
                                rowRevision: { increment: BigInt(1) },
                            }
                            : {
                                content: settledContent,
                                usageTimingV1: params.usageTimingV1 ?? prismaRuntime.DbNull,
                                sidechainId,
                                messageRole: resolvedRole,
                                ...(needsReceiptBackfill ? { inputAdmissionReceipt: admittedReceipt! } : {}),
                                ...(needsAuthorBackfill ? { authorAccountId: survivingAuthor } : {}),
                                rowRevision: { increment: BigInt(1) },
                            },
                    });
                    observeCreateSessionMessageStage({
                        stage: "persist",
                        durationMs: Date.now() - duplicateUpdateStartedAt,
                        result: "ok",
                    });

                    if (contentRoleComparison.kind === "match" && !contentRoleComparison.backfillsRole && !needsAdmissionBackfill) {
                        return {
                            ok: true as const,
                            didWrite: false as const,
                            didUpdate: false as const,
                            message: toSessionMessageWriteRow(updated),
                            recipientCursors: [],
                        };
                    }

                    const duplicateChangeTrackingStartedAt = Date.now();
                    const recipientCursors = await markSessionProjectionRecipientsChanged({
                        tx,
                        sessionId,
                        hint: { updatedMessageSeq: updated.seq, updatedMessageId: updated.id, updatedMessageUpdatedAt: updated.updatedAt.getTime() },
                        // Transcript rows never change owner metadata (Memory locality).
                        memoryLocalityChanged: false,
                        recipientAccountIds: access.recipientAccountIds,
                        // Every createSessionMessage caller pushes `message-updated` to each recipient.
                        sessionAudienceReceivesUpdate: true,
                    });
                    observeCreateSessionMessageStage({
                        stage: "change_tracking",
                        durationMs: Date.now() - duplicateChangeTrackingStartedAt,
                        result: "ok",
                    });

                    observeCreateSessionMessageStage({
                        stage: "total",
                        durationMs: Date.now() - totalStartedAt,
                        result: "ok",
                    });

                    return sessionRecipientPublicationResult({
                        ok: true as const,
                        didWrite: false as const,
                        didUpdate: true as const,
                        attentionImpact,
                        message: toSessionMessageWriteRow(updated),
                        recipientCursors,
                        deliveryAccess: await readSessionDeliveryAccessInTx(tx, { sessionId,
                            recipientAccountIds: recipientCursors.map(cursor => cursor.accountId), known: access.deliveryAccess }),
                    });
                }, { isolationLevel: "ReadCommitted" });
            } catch (error) {
                if (error instanceof SessionInputPermissionModesDisjointError) {
                    return { ok: false, error: "invalid-params", code: error.code };
                }
                if (error instanceof SessionMessageToolOutputAlreadyExpiredError || error instanceof SessionMessageToolOutputInvalidError) {
                    return { ok: false, error: "invalid-params", code: error.code };
                }
                if (error instanceof SessionMessageRowRevisionRaceError && retryOnRowRevisionRace) {
                    return await createSessionMessageAttempt(params, false);
                }
                observeCreateSessionMessageStage({
                    stage: "total",
                    durationMs: Date.now() - totalStartedAt,
                    result: "error",
                });
                if (readDatabaseErrorCode(error) !== null) {
                    return { ok: false, error: "internal", databaseErrorCause: error };
                }
                return { ok: false, error: "internal" };
            }
        }
        observeCreateSessionMessageStage({
            stage: "total",
            durationMs: Date.now() - totalStartedAt,
            result: "error",
        });
        if (readDatabaseErrorCode(e) !== null) {
            return { ok: false, error: "internal", databaseErrorCause: e };
        }
        return { ok: false, error: "internal" };
    }
}

export type UpdateSessionMetadataResult =
    | { ok: true; version: number; metadata: string; recipientCursors: RecipientCursor[]; privateReadCursor?: Extract<ApplyViewerReadCursorOperationResult, { ok: true }> }
    | { ok: false; error: "invalid-params" | "forbidden" | "publisher-superseded" | "session-not-found" | "version-mismatch" | "metadata_privacy_upgrade_required" | "internal"; current?: { version: number; metadata: string } };

export async function updateSessionMetadata(params: {
    actorUserId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    expectedVersion: number;
    metadataCiphertext: string;
    usageTimingV1?: UsageSessionTimingV1;
    readCursorHintV1?: { lastViewedSessionSeq: number };
    publisherAuthority?: CurrentSessionPublisherAuthority;
    publishCurrentView?: true;
}): Promise<UpdateSessionMetadataResult> {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const metadataCiphertext = typeof params.metadataCiphertext === "string" ? params.metadataCiphertext : "";
    const expectedVersion = typeof params.expectedVersion === "number" ? params.expectedVersion : NaN;
    const lastViewedSessionSeqHint =
        typeof params.readCursorHintV1?.lastViewedSessionSeq === "number" && Number.isFinite(params.readCursorHintV1.lastViewedSessionSeq)
            ? Math.max(0, Math.floor(params.readCursorHintV1.lastViewedSessionSeq))
            : null;

    if (!sessionId || !actorUserId || !metadataCiphertext || !Number.isFinite(expectedVersion)) {
        return { ok: false, error: "invalid-params" };
    }

    try {
        return await inTx(async (tx): Promise<UpdateSessionMetadataResult | TransactionResult<UpdateSessionMetadataResult>> => {
            const operationAccess = await resolveSessionAccessForOperation(tx, {
                accountId: actorUserId,
                sessionId,
                authentication: params.authentication,
            });
            if (operationAccess.status !== "allowed" || operationAccess.access.level !== "owner") {
                return { ok: false, error: "forbidden" };
            }
            // This writer uses the admitted owner and the tuple CAS's current
            // fields. Only a committed change needs the current publication audience.
            await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [], { reuseHeldAudience: true });
            if (
                params.publisherAuthority
                && !await fenceExactCurrentPublisherAuthorityInTx(
                    tx,
                    params.publisherAuthority,
                    actorUserId,
                    sessionId,
                    { admittedWork: true },
                )
            ) {
                // A delete can win between admission and the Session lock.
                const session = await tx.session.findUnique({ where: { id: sessionId }, select: { id: true } });
                return { ok: false, error: session ? "publisher-superseded" : "session-not-found" };
            }

            const written = await writeLegacySessionTupleInTx(tx, {
                sessionId, metadata: { ciphertext: metadataCiphertext, expectedVersion }, usageTimingV1: params.usageTimingV1,
            });
            if (!written.ok) {
                if (written.error === "version-mismatch") return {
                    ok: false, error: "version-mismatch",
                    ...(written.current ? { current: { version: written.current.metadata.version,
                        metadata: written.current.metadata.value } } : {}),
                };
                if (written.error === "session-not-found" || written.error === "metadata_privacy_upgrade_required") {
                    return { ok: false, error: written.error };
                }
                return { ok: false, error: "internal" };
            }
            let privateReadCursor: Extract<Awaited<ReturnType<typeof applyViewerReadCursorOperationInTx>>, { ok: true }> | undefined;
            if (typeof lastViewedSessionSeqHint === "number") {
                const read = await applyViewerReadCursorOperationInTx(tx, {
                    accountId: actorUserId, sessionId,
                    operation: { kind: "advance", lastViewedSessionSeq: lastViewedSessionSeqHint },
                    authentication: params.authentication,
                });
                if (!read.ok) throw new Error("Released metadata read hint could not update the viewer frontier");
                privateReadCursor = read;
            }
            const recipientCursors = written.didWrite ? await markSessionProjectionRecipientsChanged({
                tx, sessionId,
                hint: { metadataVersion: written.metadata.version }, followSourceChanged: false, usageAccountingChanged: false,
                ...(params.publishCurrentView ? { currentViewPublication: { kind: 'legacy_v0', sessionOwnerId: actorUserId } } as const : {}),
            }) : [];
            return transactionResult(() => ({
                ok: true as const, version: written.metadata.version, metadata: written.metadata.value,
                recipientCursors: resolveSessionAccountChangePublications(recipientCursors),
                ...(privateReadCursor ? { privateReadCursor: privateReadCursor.resolveResult() } : {}),
            }));
        });
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type UpdateSessionAgentStateResult =
    | {
        ok: true;
        version: number;
        agentState: string | null;
        recipientCursors: RecipientCursor[];
        pendingPermissionRequestCount?: number;
        pendingUserActionRequestCount?: number;
        pendingRequestObservedAt?: number | null;
        remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1;
        newAgentRequests?: readonly SessionNewAgentRequestV1[];
        newAgentRequestCreatedAtById?: Readonly<Record<string, number>>;
      }
    | { ok: false; error: "invalid-params" | "forbidden" | "session-not-found" | "version-mismatch" | "metadata_privacy_upgrade_required" | "internal"; current?: { version: number; agentState: string | null } };

export type SessionRuntimeActivityProjectionUpdate = {
    runtimeActivityState: SessionRuntimeActivityState;
    runtimeActivityActiveCount: number;
    runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
    runtimeActivityObservedAt: number | null;
    runtimeActivityRevision: number;
};

export type SessionRuntimeActivityProjectionInTxResult =
    | { status: "applied"; projection: SessionRuntimeActivityProjectionUpdate; becameIdle?: true }
    | { status: "unchanged"; projection: SessionRuntimeActivityProjectionUpdate }
    | { status: "rejected"; reason: "invalid-params" | "invalid_storage" | "not_found" | "revision_overflow" | "contention" };

export type AuthorizedSessionRuntimeActivityProjectionResult =
    | { status: "applied"; projection: SessionRuntimeActivityProjectionUpdate; recipientCursors: RecipientCursor[]; becameIdle?: true }
    | { status: "unchanged"; projection: SessionRuntimeActivityProjectionUpdate; recipientCursors: [] }
    | { status: "rejected"; reason: "invalid-params" | "invalid_storage" | "not_found" | "unauthorized" | "archived" | "superseded" | "revision_overflow" | "contention" };

function normalizeRuntimeActivityInteger(value: unknown): number | null {
    if (typeof value === "bigint") {
        const numberValue = Number(value);
        return Number.isSafeInteger(numberValue) && numberValue >= 0 ? numberValue : null;
    }
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseStoredRuntimeActivityProjection(value: Readonly<{
    runtimeActivityState?: unknown;
    runtimeActivityActiveCount?: unknown;
    runtimeActivityScheduledWake?: unknown;
    runtimeActivityObservedAt?: unknown;
    runtimeActivityRevision?: unknown;
}>): SessionRuntimeActivityProjectionUpdate | null {
    const observedAt = value.runtimeActivityObservedAt === null
        ? null
        : normalizeRuntimeActivityInteger(value.runtimeActivityObservedAt);
    const revision = normalizeRuntimeActivityInteger(value.runtimeActivityRevision);
    if (revision === null || (value.runtimeActivityObservedAt !== null && observedAt === null)) {
        return null;
    }
    const parsed = parseSessionRuntimeActivityProjectionFields({
        runtimeActivityState: value.runtimeActivityState,
        runtimeActivityActiveCount: value.runtimeActivityActiveCount,
        ...(value.runtimeActivityScheduledWake != null ? { runtimeActivityScheduledWake: value.runtimeActivityScheduledWake } : {}),
        runtimeActivityObservedAt: observedAt,
        runtimeActivityRevision: revision,
    });
    if (parsed.kind !== "valid") return null;
    return {
        runtimeActivityState: parsed.projection.state,
        runtimeActivityActiveCount: parsed.projection.activeCount,
        ...(parsed.projection.scheduledWake ? { runtimeActivityScheduledWake: parsed.projection.scheduledWake } : {}),
        runtimeActivityObservedAt: parsed.projection.observedAt,
        runtimeActivityRevision: parsed.projection.revision,
    };
}

function runtimeActivityProjectionEquals(
    a: SessionRuntimeActivityProjectionUpdate,
    b: Pick<SessionRuntimeActivityProjectionUpdate, "runtimeActivityState" | "runtimeActivityActiveCount" | "runtimeActivityScheduledWake">,
): boolean {
    return a.runtimeActivityState === b.runtimeActivityState
        && a.runtimeActivityActiveCount === b.runtimeActivityActiveCount
        && sessionRuntimeScheduledWakesEqual(a.runtimeActivityScheduledWake, b.runtimeActivityScheduledWake);
}

export async function clearSessionRuntimeActivityProjectionInTx(params: {
    tx: Tx;
    sessionId: string;
}): Promise<
    | { didWrite: false }
    | { didWrite: true; projection: SessionRuntimeActivityProjectionUpdate }
> {
    const result = await writeSessionRuntimeActivityProjectionInTx({
        ...params,
        state: "unknown",
        activeCount: 0,
        retireWakeOutcome: true,
    });
    if (result.status === "applied") return { didWrite: true, projection: result.projection };
    if (result.status === "unchanged" || result.reason === "not_found") return { didWrite: false };
    if (result.reason === "invalid_storage") throw new Error("Invalid stored Runtime Activity projection");
    if (result.reason === "revision_overflow") throw new Error("Runtime Activity revision overflow");
    if (result.reason === "contention") throw new Error("Runtime Activity projection changed concurrently");
    throw new Error("Invalid Runtime Activity clear request");
}

/**
 * Clears the CURRENT runtime's turn, issue, request and thinking projections when the runtime
 * that published them is being replaced.
 *
 * These are plaintext projections derived from a live Agent process, not Session
 * history: once that process is gone they describe nothing, and a stale nonzero
 * count keeps a permission badge lit against a runtime that no longer exists.
 * `agentState` is cleared by the caller's own metadata write; these columns are
 * its derived siblings and must go with it.
 *
 * The request counters normally clear at strict idle, but failed-turn state and
 * crash leftovers can outlive the source process. The cutover retires those
 * projections together; historical SessionTurn rows remain unchanged.
 */
export async function clearSessionSourceRuntimeProjectionsInTx(params: {
    tx: Tx;
    sessionId: string;
    previousTurnStatusObservedAt: bigint | null;
}): Promise<{
    latestTurnId: null;
    latestTurnStatus: null;
    latestTurnStatusObservedAt: number | null;
    lastRuntimeIssue: null;
}> {
    // A cutover starts a new current runtime, while SessionTurn rows retain history.
    // Stay in the runner's clock domain so the target's next turn remains newer.
    const primaryTurnProjection = {
        latestTurnId: null, latestTurnStatus: null,
        latestTurnStatusObservedAt: params.previousTurnStatusObservedAt === null ? null : Number(params.previousTurnStatusObservedAt) + 1,
        lastRuntimeIssue: null,
    };
    await params.tx.session.updateMany({
        where: { id: params.sessionId },
        data: {
            ...primaryTurnProjection,
            latestTurnStatusObservedAt: primaryTurnProjection.latestTurnStatusObservedAt === null ? null : BigInt(primaryTurnProjection.latestTurnStatusObservedAt),
            thinking: false,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            pendingRequestObservedAt: null,
        },
    });
    afterTx(params.tx, () => eventRouter.announceSessionInputReplyChange({ sessionId: params.sessionId, pendingRequestsChanged: true }));
    return primaryTurnProjection;
}

export async function writeSessionRuntimeActivityProjectionInTx(params: {
    tx: Tx;
    sessionId: string;
    state: unknown;
    activeCount: unknown;
    scheduledWake?: unknown;
    preserveWake?: true;
    retireWakeOutcome?: true;
}): Promise<SessionRuntimeActivityProjectionInTxResult> {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const snapshot = getRuntimeActivitySnapshotSchema().safeParse({
        state: params.state,
        activeCount: params.activeCount,
        ...(params.scheduledWake !== undefined ? { scheduledWake: params.scheduledWake } : {}),
    });
    if (!sessionId || !snapshot.success) {
        return { status: "rejected", reason: "invalid-params" };
    }

    await acquireSessionAccountCursorLocksInTx(params.tx, [sessionId]);
    const current = await params.tx.session.findUnique({
        where: { id: sessionId },
        select: {
            runtimeActivityState: true,
            runtimeActivityActiveCount: true,
            runtimeActivityScheduledWake: true,
            runtimeActivityObservedAt: true,
            runtimeActivityRevision: true,
        },
    });
    if (!current) {
        return { status: "rejected", reason: "not_found" };
    }

    const normalizedCurrent = parseStoredRuntimeActivityProjection(current);
    if (!normalizedCurrent) {
        return { status: "rejected", reason: "invalid_storage" };
    }
    const previousWake = normalizedCurrent.runtimeActivityScheduledWake;
    const scheduledWake = params.preserveWake ? previousWake
        : retainInterruptedWake(snapshot.data.scheduledWake, previousWake, params.retireWakeOutcome);
    const candidate: SessionRuntimeActivityProjectionUpdate = {
        runtimeActivityState: snapshot.data.state,
        runtimeActivityActiveCount: snapshot.data.activeCount,
        ...(scheduledWake ? { runtimeActivityScheduledWake: scheduledWake } : {}),
        runtimeActivityObservedAt: normalizedCurrent.runtimeActivityObservedAt,
        runtimeActivityRevision: normalizedCurrent.runtimeActivityRevision,
    };
    if (runtimeActivityProjectionEquals(normalizedCurrent, candidate)) {
        return { status: "unchanged", projection: normalizedCurrent };
    }

    if (normalizedCurrent.runtimeActivityRevision >= Number.MAX_SAFE_INTEGER) {
        return { status: "rejected", reason: "revision_overflow" };
    }
    const projection: SessionRuntimeActivityProjectionUpdate = {
        ...candidate,
        runtimeActivityObservedAt: Date.now(),
        runtimeActivityRevision: normalizedCurrent.runtimeActivityRevision + 1,
    };

    const write = await params.tx.session.updateMany({
        where: {
            id: sessionId,
            runtimeActivityRevision: current.runtimeActivityRevision,
        },
        data: {
            runtimeActivityState: projection.runtimeActivityState,
            runtimeActivityActiveCount: projection.runtimeActivityActiveCount,
            runtimeActivityScheduledWake: projection.runtimeActivityScheduledWake ?? prismaRuntime.DbNull,
            runtimeActivityObservedAt: BigInt(projection.runtimeActivityObservedAt!),
            runtimeActivityRevision: BigInt(projection.runtimeActivityRevision),
        },
    });
    if (write.count === 1 && scheduledWake?.outcome && !sessionRuntimeScheduledWakesEqual(previousWake, scheduledWake)) {
        const session = await params.tx.session.findUnique({
            where: { id: sessionId },
            select: { accountId: true, latestTurnStatus: true, latestTurnId: true, agentStateVersion: true, seq: true },
        });
        if (session?.latestTurnStatus === "completed" && session.latestTurnId) {
            await publishInterruptedSessionWakeInTx(params.tx, {
                ownerAccountId: session.accountId,
                sessionId, turnId: session.latestTurnId, outcome: scheduledWake.outcome,
                agentStateVersion: session.agentStateVersion, transcriptSeq: session.seq,
            });
        }
    }
    return write.count === 1
        ? {
            status: "applied",
            projection,
            ...(normalizedCurrent.runtimeActivityState !== "idle" && projection.runtimeActivityState === "idle"
                ? { becameIdle: true as const }
                : {}),
        }
        : { status: "rejected", reason: "contention" };
}

/** A provider restart or a dropped connection cannot settle the interrupted Turn a second time. */
function retainInterruptedWake(
    incoming: SessionRuntimeScheduledWake | undefined,
    current: SessionRuntimeScheduledWake | undefined,
    retireWakeOutcome?: true,
): SessionRuntimeScheduledWake | undefined {
    if (!retireWakeOutcome && current?.outcome && (!incoming || incoming.pendingUntil === current.pendingUntil)) return current;
    return incoming;
}

/** Preserves explicit idle on observer loss; every other valid Activity becomes unknown. */
export async function writeSessionRuntimeActivityObserverLossInTx(params: {
    tx: Tx;
    sessionId: string;
    stopScheduledWake?: true;
}): Promise<SessionRuntimeActivityProjectionInTxResult> {
    const current = await params.tx.session.findUnique({
        where: { id: params.sessionId },
        select: {
            runtimeActivityState: true,
            runtimeActivityActiveCount: true,
            runtimeActivityScheduledWake: true,
            runtimeActivityObservedAt: true,
            runtimeActivityRevision: true,
        },
    });
    if (!current) return { status: "rejected", reason: "not_found" };
    const normalized = parseStoredRuntimeActivityProjection(current);
    if (!normalized) return { status: "rejected", reason: "invalid_storage" };
    const idle = normalized.runtimeActivityState === "idle";
    const wake = normalized.runtimeActivityScheduledWake;
    const stoppedWake = params.stopScheduledWake && wake && !wake.outcome
        ? { ...wake, outcome: "stopped" as const } : undefined;
    if (idle && !stoppedWake) {
        return { status: "unchanged", projection: normalized };
    }
    return await writeSessionRuntimeActivityProjectionInTx({
        tx: params.tx,
        sessionId: params.sessionId,
        state: idle ? "idle" : "unknown",
        activeCount: 0,
        ...(stoppedWake ? { scheduledWake: stoppedWake } : { preserveWake: true }),
    });
}

type SessionRuntimeActivityPublisher = Readonly<{
    accountId: string;
    machineId: string;
    sessionId: string;
    boundCommittedFence: Date;
}>;

/** Read publisher identity and Activity data without reopening request admission. */
async function readSessionRuntimeActivityPublisherInTx(tx: Tx, params: SessionRuntimeActivityPublisher) {
    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: {
            active: true, archivedAt: true, lastActiveAt: true, publisherGenerationLastActiveAt: true,
            runtimeActivityState: true, runtimeActivityActiveCount: true, runtimeActivityScheduledWake: true,
            runtimeActivityObservedAt: true, runtimeActivityRevision: true,
        },
    });
    if (!session) return { status: "rejected", reason: "not_found" } as const;
    if (session.archivedAt !== null) return { status: "rejected", reason: "archived" } as const;
    if (!session.active || session.lastActiveAt.getTime() !== params.boundCommittedFence.getTime()
        || session.publisherGenerationLastActiveAt?.getTime() !== params.boundCommittedFence.getTime()) {
        return { status: "rejected", reason: "superseded" } as const;
    }
    return { status: "current", session } as const;
}

/** Applies a complete Activity snapshot only for the exact current authenticated publisher fence. */
export async function updateSessionRuntimeActivityProjection(params: SessionRuntimeActivityPublisher & {
    state: unknown;
    activeCount: unknown;
    scheduledWake?: unknown;
}): Promise<AuthorizedSessionRuntimeActivityProjectionResult> {
    const snapshot = getRuntimeActivitySnapshotSchema().safeParse({
        state: params.state,
        activeCount: params.activeCount,
        ...(params.scheduledWake !== undefined ? { scheduledWake: params.scheduledWake } : {}),
    });
    if (!snapshot.success) return { status: "rejected", reason: "invalid-params" };
    // Reoffering the already committed snapshot changes no state, timestamp or
    // cursor. Linearize that acknowledgement at one coherent read of publisher
    // authority and Activity instead of waiting for unrelated Account writers.
    const unchanged = await inReadSnapshot(async (tx): Promise<AuthorizedSessionRuntimeActivityProjectionResult | null> => {
        const publisher = await readSessionRuntimeActivityPublisherInTx(tx, params);
        if (publisher.status === "rejected") return publisher;
        const projection = parseStoredRuntimeActivityProjection(publisher.session);
        if (!projection) return { status: "rejected", reason: "invalid_storage" };
        return runtimeActivityProjectionEquals(projection, {
            runtimeActivityState: snapshot.data.state,
            runtimeActivityActiveCount: snapshot.data.activeCount,
            runtimeActivityScheduledWake: retainInterruptedWake(snapshot.data.scheduledWake, projection.runtimeActivityScheduledWake),
        }) ? { status: "unchanged", projection, recipientCursors: [] } : null;
    }, { transactionClass: "session.runtime-activity" });
    if (unchanged) return unchanged;
    return await inTx(async (tx): Promise<SessionWriteInTxResult<AuthorizedSessionRuntimeActivityProjectionResult>> => {
        // Stabilize Account admission and serialize publisher replacement at
        // the Session resource. Account cursor publication runs after domain
        // work, while RC observes the current admitted Session row.
        await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId]);
        const publisher = await readSessionRuntimeActivityPublisherInTx(tx, params);
        if (publisher.status === "rejected") return publisher;
        const activity = await writeSessionRuntimeActivityProjectionInTx({
            tx,
            sessionId: params.sessionId,
            ...snapshot.data,
        });
        if (activity.status === "rejected") return activity;
        if (activity.status === "unchanged") return { ...activity, recipientCursors: [] };
        if (activity.projection.runtimeActivityState === "idle") {
            await publishSettledSessionFinishedInTx({ tx, sessionId: params.sessionId });
        }
        const recipientCursors = await markSessionProjectionRecipientsChanged({
            tx,
            sessionId: params.sessionId,
            hint: { runtimeActivityRevision: activity.projection.runtimeActivityRevision },
            usageAccountingChanged: false,
            followSourceChanged: false,
            memoryInputsChanged: false,
            // publishRuntimeActivitySnapshotResult sends this revision at the committed cursor
            // to the Session audience. Other Account sockets still need the durable wake.
            sessionAudienceReceivesUpdate: true,
        });
        return sessionRecipientPublicationResult({ ...activity, recipientCursors });
    }, { isolationLevel: "ReadCommitted", transactionClass: "session.runtime-activity" });
}

/** Normalize the session-wide request summary from its Agent-state owner. */
function normalizePendingRequestActivitySummary(
    summary: Readonly<{
        pendingPermissionRequestCount?: number;
        pendingUserActionRequestCount?: number;
        pendingRequestNewestCreatedAt?: number | null;
    }>,
) {
    const count = (value: number | undefined) =>
        typeof value === "number" && Number.isFinite(value)
            ? Math.max(0, Math.floor(value))
            : undefined;
    const permissionCount = count(summary.pendingPermissionRequestCount);
    const userActionCount = count(summary.pendingUserActionRequestCount);
    const hasCounts = permissionCount !== undefined || userActionCount !== undefined;
    const newestCreatedAt = typeof summary.pendingRequestNewestCreatedAt === "number"
        && Number.isFinite(summary.pendingRequestNewestCreatedAt)
        ? Math.max(0, Math.floor(summary.pendingRequestNewestCreatedAt))
        : null;
    return {
        ...(permissionCount !== undefined
            ? { pendingPermissionRequestCount: permissionCount } : {}),
        ...(userActionCount !== undefined
            ? { pendingUserActionRequestCount: userActionCount } : {}),
        ...(hasCounts ? { pendingRequestObservedAt:
            (permissionCount ?? 0) + (userActionCount ?? 0) > 0
                ? new Date(newestCreatedAt ?? Date.now()) : null,
        } : {}),
    };
}

async function publishPendingRequestCountChangeInTx(
    tx: Tx,
    sessionId: string,
    previous: Readonly<{ pendingPermissionRequestCount: number; pendingUserActionRequestCount: number }>,
    next: ReturnType<typeof normalizePendingRequestActivitySummary>,
    options: Readonly<{
        runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
        hasNewSessionQuestionAnswer?: true;
    }> = {},
): Promise<void> {
    const permissionCount = next.pendingPermissionRequestCount ?? previous.pendingPermissionRequestCount;
    const userActionCount = next.pendingUserActionRequestCount ?? previous.pendingUserActionRequestCount;
    if (permissionCount === previous.pendingPermissionRequestCount && userActionCount === previous.pendingUserActionRequestCount) return;
    afterTx(tx, () => eventRouter.announceSessionInputReplyChange({ sessionId, pendingRequestsChanged: true }));
    // A committed reply wakes the Session. Its next completion owns Finished.
    if (permissionCount === 0 && userActionCount === 0
        && !options.hasNewSessionQuestionAnswer) {
        await publishSettledSessionFinishedInTx({ tx, sessionId, runtimeComposition: options.runtimeComposition });
    }
}

/** Both Agent-state writers publish the same committed request occurrence. */
async function publishCommittedSessionRequestOccurrencesInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    ownerAccountId: string;
    sourceSession: import("@/app/automations/automationSessionLifecycleSubjects").AutomationSessionLifecycleSourceFacts;
    recipientAccountIds: readonly string[];
    agentStateVersion: number;
    source: Readonly<{ latestTurnId: string | null; latestTurnStatus: string | null; seq: number }>;
    occurrences: readonly SessionUserActionRequiredOccurrenceV1[];
    presetPoolSelections?: SessionLifecyclePoolSelections;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams['runtimeComposition'];
}>): Promise<void> {
    for (const occurrence of input.occurrences) {
        const lifecycleAdmissions = await admitSessionLifecycleAutomationRunsTx({
            tx, accountId: input.ownerAccountId,
            presetPoolSelections: input.presetPoolSelections,
            sourceSession: { ...input.sourceSession, knownRecipientAccountIds: input.recipientAccountIds },
            recipientAccountIds: input.recipientAccountIds,
            sourceLatestTurnId: input.source.latestTurnId, planProposed: occurrence.planProposed,
            occurrence: buildSessionUserActionRequiredLifecycleOccurrence({ sessionId: input.sessionId, occurrence }),
        });
        scheduleSessionLifecycleAdmissionDiagnostics({
            tx, admissions: lifecycleAdmissions, accountId: input.ownerAccountId,
            sourceSessionId: input.sessionId, sourceTurnId: occurrence.sourceTurnId,
        });
        // Only this exact, still non-terminal primary Turn establishes personal
        // delivery. Counts or a later decrypted snapshot cannot replace it.
        if (occurrence.sourceTurnId !== input.source.latestTurnId
            || isTerminalPrimaryTurnStatus(parseStoredPrimaryTurnStatus(input.source.latestTurnStatus))) continue;
        const event = occurrence.requestKind === 'permission' ? 'permission_required' as const : 'user_action_required' as const;
        const onceOccurrence = {
            event: occurrence.requestKind === 'permission'
                || occurrence.followEvent?.kind === 'needs_you' && occurrence.followEvent.type === 'approval'
                ? 'permission_required' as const : 'user_action_required' as const,
            turnId: occurrence.sourceTurnId, requestId: occurrence.requestId,
            agentStateVersion: input.agentStateVersion, transcriptSeq: input.source.seq,
        };
        const acceptedOnceAccountIds = await acceptSessionPersonalEventOnceInTx(tx, {
            sessionId: input.sessionId, event, followEvent: occurrence.followEvent, onceOccurrence,
        });
        afterTx(tx, () => scheduleSessionActivityRemoteAlerts({
            sessionId: input.sessionId, event, committedRequestId: occurrence.requestId,
            committedTurnId: occurrence.sourceTurnId,
            committedRequestCreatedAt: occurrence.occurredAt,
            followEvent: occurrence.followEvent, onceOccurrence, acceptedOnceAccountIds,
            ...(input.runtimeComposition ? { runtimeComposition: input.runtimeComposition } : {}),
        }));
        afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: 'session.needs_you', accountId: input.ownerAccountId, sessionId: input.sessionId,
            turnId: occurrence.sourceTurnId, requestId: occurrence.requestId, occurredAt: Date.now(),
            askedAt: occurrence.occurredAt,
            // Only a structured question has a mode, and only its answer may name the time it was asked.
            ...(occurrence.followEvent?.kind === 'needs_you' && occurrence.followEvent.mode !== undefined
                ? { requestCreatedAt: occurrence.occurredAt } : {}) }));
    }
}

const SessionUserActionRequiredOccurrencesArraySchema = z.array(SessionUserActionRequiredOccurrenceV1Schema);

function projectNewAgentRequests(occurrences: readonly SessionUserActionRequiredOccurrenceV1[]) {
    if (occurrences.length === 0) return {};
    return {
        newAgentRequests: occurrences.map(({ requestId, sourceTurnId, requestKind }) => ({ requestId, sourceTurnId, requestKind })),
        newAgentRequestCreatedAtById: Object.fromEntries(occurrences.map(({ requestId, occurredAt }) => [requestId, occurredAt])),
    };
}

export async function updateSessionAgentState(params: {
    actorUserId: string;
    sessionId: string;
    expectedVersion: number;
    agentStateCiphertext: string | null;
    usageTimingV1?: UsageSessionTimingV1;
    publishCurrentView?: true;
    pendingPermissionRequestCount?: number;
    pendingUserActionRequestCount?: number;
    pendingRequestNewestCreatedAt?: number | null;
    hasNewSessionQuestionAnswer?: true;
    userActionRequiredOccurrences?: readonly SessionUserActionRequiredOccurrenceV1[];
    poolTransport?: SessionLifecyclePoolTransport;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
    restrictedRuntimePrecondition?: Readonly<{
        publisherAuthority: CurrentSessionPublisherAuthority;
        principal: VerifiedEphemeralSessionRunnerPrincipal;
    }>;
}): Promise<UpdateSessionAgentStateResult> {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const expectedVersion = typeof params.expectedVersion === "number" ? params.expectedVersion : NaN;
    const agentStateCiphertext =
        typeof params.agentStateCiphertext === "string" || params.agentStateCiphertext === null ? params.agentStateCiphertext : undefined;
    const parsedUserActionRequiredOccurrences = params.userActionRequiredOccurrences === undefined
        ? ({ success: true as const, data: [] as z.infer<typeof SessionUserActionRequiredOccurrencesArraySchema> })
        : SessionUserActionRequiredOccurrencesArraySchema.safeParse(
            params.userActionRequiredOccurrences,
        );

    if (
        !sessionId
        || !actorUserId
        || !Number.isFinite(expectedVersion)
        || agentStateCiphertext === undefined
        || !parsedUserActionRequiredOccurrences.success
    ) {
        return { ok: false, error: "invalid-params" };
    }

    try {
        const admittedAccess = params.poolTransport && parsedUserActionRequiredOccurrences.data.length > 0
            ? await preflightOwnerSessionLifecycleAccess(actorUserId, sessionId) : undefined;
        const presetPoolSelections = params.poolTransport && parsedUserActionRequiredOccurrences.data.length > 0 && admittedAccess
            ? await prepareSessionLifecyclePoolSelections({ sessionId, event: 'userActionRequired',
                requests: parsedUserActionRequiredOccurrences.data, transport: params.poolTransport })
            : undefined;
        return await inTx(async (tx): Promise<SessionWriteInTxResult<UpdateSessionAgentStateResult>> => {
            if (parsedUserActionRequiredOccurrences.data.length > 0) {
                await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [], { includeLifecyclePublications: true });
            }
            if (
                params.restrictedRuntimePrecondition
                && (
                    !await verifyCurrentMaterializedRunnerPrincipalInTx(
                        tx,
                        params.restrictedRuntimePrecondition.principal,
                    )
                    || !await fenceExactCurrentPublisherAuthorityInTx(
                        tx,
                        params.restrictedRuntimePrecondition.publisherAuthority,
                        actorUserId,
                        sessionId,
                        { admittedWork: true },
                    )
                )
            ) {
                return { ok: false, error: "forbidden" };
            }
            const access = await loadSessionOwnerMutationContextInTx(tx, {
                actorUserId,
                sessionId,
                ...(admittedAccess ? { admittedAccess } : {}),
            });
            if (!access.ok) {
                return { ok: false, error: access.error };
            }

            // An attention occurrence makes this the canonical Automation
            // admission transaction, so it takes the same existing Account
            // transition fence terminal settlement takes, in the same order:
            // before the AgentState row it settles can change.
            if (parsedUserActionRequiredOccurrences.data.length > 0) {
                const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
                    tx,
                    access.sessionOwnerId,
                    "content",
                );
                if (accountFence.status !== "ready") {
                    return { ok: false, error: "internal" };
                }
            }

            const pendingSummary = normalizePendingRequestActivitySummary(params);
            const written = await writeLegacySessionTupleInTx(tx, {
                sessionId, agentState: { ciphertext: agentStateCiphertext, expectedVersion }, usageTimingV1: params.usageTimingV1,
                activitySummary: pendingSummary,
            });
            if (!written.ok) {
                if (written.error === "version-mismatch") return {
                    ok: false, error: "version-mismatch",
                    ...(written.current ? { current: { version: written.current.agentState.version,
                        agentState: written.current.agentState.value } } : {}),
                };
                if (written.error === "session-not-found" || written.error === "metadata_privacy_upgrade_required") {
                    return { ok: false, error: written.error };
                }
                return { ok: false, error: "internal" };
            }
            if (!written.didWrite) return {
                ok: true, version: written.agentState.version, agentState: written.agentState.value,
                recipientCursors: [],
            };
            await publishPendingRequestCountChangeInTx(tx, sessionId, written.previous, pendingSummary, params);
            await publishCommittedSessionRequestOccurrencesInTx(tx, {
                sessionId, ownerAccountId: access.sessionOwnerId, source: written.previous,
                sourceSession: { ...access.sessionState, id: sessionId }, recipientAccountIds: access.recipientAccountIds,
                agentStateVersion: written.agentState.version, occurrences: parsedUserActionRequiredOccurrences.data,
                presetPoolSelections,
                ...(params.runtimeComposition ? { runtimeComposition: params.runtimeComposition } : {}),
            });
            const recipientCursors = await markSessionProjectionRecipientsChanged({
                tx, sessionId, recipientAccountIds: access.recipientAccountIds,
                hint: { agentStateVersion: written.agentState.version },
                usageAccountingChanged: false,
                // Agent state is not a Memory input (eligibility reads transcript seq, metadata, archive).
                memoryInputsChanged: false,
                ...(params.publishCurrentView ? { currentViewPublication: { kind: 'legacy_v0', sessionOwnerId: access.sessionOwnerId } } as const : {}),
            });
            const settledPendingRequestObservedAt = pendingSummary.pendingRequestObservedAt instanceof Date
                ? pendingSummary.pendingRequestObservedAt.getTime() : pendingSummary.pendingRequestObservedAt;
            const remainingNativeRequestCountsV1 = params.publishCurrentView
                && (written.agentStateChanged || pendingSummary.pendingPermissionRequestCount !== undefined
                    || pendingSummary.pendingUserActionRequestCount !== undefined)
                ? await readRemainingNativeRequestCountsInTx(tx, sessionId, { onlyWhenRetained: true })
                : undefined;
            return sessionRecipientPublicationResult({
                ok: true, remainingNativeRequestCountsV1, version: written.agentState.version, agentState: written.agentState.value,
                recipientCursors,
                ...(written.agentStateChanged ? projectNewAgentRequests(parsedUserActionRequiredOccurrences.data) : {}),
                ...(pendingSummary.pendingPermissionRequestCount !== undefined
                    ? { pendingPermissionRequestCount: pendingSummary.pendingPermissionRequestCount } : {}),
                ...(pendingSummary.pendingUserActionRequestCount !== undefined
                    ? { pendingUserActionRequestCount: pendingSummary.pendingUserActionRequestCount } : {}),
                ...(settledPendingRequestObservedAt !== undefined
                    ? { pendingRequestObservedAt: settledPendingRequestObservedAt } : {}),
            });
        });
    } catch {
        return { ok: false, error: "internal" };
    }
}

export type ApplySessionTurnMutationNoOpReason =
    | "duplicate-mutation"
    | "terminal-turn"
    | "stale-in-progress"
    | "no-current-turn";

export type ApplySessionTurnMutationResult =
    | {
        ok: true;
        didApply: boolean;
        reason?: ApplySessionTurnMutationNoOpReason;
        receipt: SessionTurnMutationReceiptV1;
        latestTurnId: string | null;
        latestTurnAuthorityInput?: import('@happier-dev/protocol/sessions/turns/sessionTurnV1').SessionTurnAuthorityInputV1;
        latestTurnStatus: PrimaryTurnStatusV1 | null;
        latestTurnStatusObservedAt: number | null;
        lastRuntimeIssue: SessionRuntimeIssueV1 | null;
        recipientCursors: RecipientCursor[];
        rollbackEligibleTurnStarts?: number[];
        /** Server-internal: an applied mutation's Session recipient projection, returned by its own update (null when nothing applied). */
        recipientProjection: SessionTranscriptPublicationRecipientProjectionRow | null;
        /** Server-internal: an applied mutation's recipients' committed access facts for the local fan-out. */
        deliveryAccess?: SessionDeliveryAccess;
      }
    | {
        ok: false;
        error: "invalid-params";
        code?:
            | SessionTranscriptWriteRejectionCode
            | "session_team_credential_binding_rejected"
            | "concurrent_interactive_runs_limit"
            | "plan_config_unavailable";
        reason?: SessionTeamCredentialBindingRejectionV1;
        limit?: number;
        current?: number;
      }
    | { ok: false; error: "forbidden"; code: "session_publisher_authority_lost" }
    | { ok: false; error: "forbidden" | "session-not-found" | "internal" };

type SessionTurnApplicationRow = Readonly<{
    id: string;
    sessionId: string;
    turnId: string;
    agentId: string | null;
    agentTurnId: string | null;
    status: string;
    helpersOut: string | null;
    initiator: string;
    workDepth: number;
    workflowInvocationJson: string | null;
    automationLifecycleFactsJson: string | null;
    startedAt: bigint | number;
    updatedAt: bigint | number;
    terminalAt: bigint | number | null;
    usageWaitsJson: string | null;
    lastRuntimeIssueJson: string | null;
    transcriptAnchorsJson: string | null;
    rollbackState: string | null;
    rollbackReason: string | null;
    agentRollbackOrdinal: number | null;
    rollbackUpdatedAt: bigint | number | null;
    lastMutationId: string | null;
}>;

class SessionTurnTeamCredentialBindingCurrentnessError extends Error {
    constructor(readonly reason: SessionTeamCredentialBindingRejectionV1, readonly facts:
        | Readonly<{ stage: "accepted_bindings"; bindingCount: number }>
        | Readonly<{ stage: "binding_validation"; deliveryMode: TeamCredentialRouteV1 }>
        | Readonly<{ stage: "publisher_principal" }>) {
        super(reason);
        this.name = "SessionTurnTeamCredentialBindingCurrentnessError";
    }
}

class SessionTurnConcurrentRunLimitError extends Error {
    constructor(
        readonly code: "concurrent_interactive_runs_limit" | "plan_config_unavailable",
        readonly limit?: number,
        readonly current?: number,
    ) {
        super(code);
        this.name = "SessionTurnConcurrentRunLimitError";
    }
}

function projectTurnBindingRefusal(error: SessionTurnTeamCredentialBindingCurrentnessError): ApplySessionTurnMutationResult {
    const code = "session_team_credential_binding_rejected";
    try {
        warn({ module: "session-write", event: "session_turn_binding_refused", operation: "begin",
            code, reason: error.reason, ...error.facts }, "Team credential binding refused at Turn publication");
    } catch { /* The diagnostic sink cannot replace the refusal. */ }
    return { ok: false, error: "invalid-params", code, reason: error.reason };
}

async function resolveSessionTurnTeamCredentialWitnessInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    publisherAccountId: string;
    homeRequesterAccountId?: string;
    authentication: SessionAccessAuthentication;
}>): Promise<Readonly<{
    usageActorAccountId: string | null;
    teamCredentialResourceId: string | null;
    credentialDeliveryMode: TeamCredentialRouteV1 | null;
}>> {
    const bindings = await readSessionProviderModelTeamCredentialBindingsInTx(params.tx, params.sessionId);
    if (bindings.length > 1) {
        throw new SessionTurnTeamCredentialBindingCurrentnessError("resource_corrupt", {
            stage: "accepted_bindings", bindingCount: bindings.length,
        });
    }
    const binding = bindings[0];
    if (!binding) {
        return {
            usageActorAccountId: null,
            teamCredentialResourceId: null,
            credentialDeliveryMode: null,
        };
    }
    const admission = await validateExistingSessionTeamCredentialResourceInTx(params.tx, {
        sessionId: params.sessionId,
        accountId: params.publisherAccountId,
        homeRequesterAccountId: params.homeRequesterAccountId,
        resourceId: binding.resourceId,
        // The witness names the accepted resource and route; its recorded
        // revision is not a lock. The resource's policy is admitted as it is
        // now (`teams-lane-10/11` A2(4)).
        deliveryMode: binding.deliveryMode,
        authentication: params.authentication,
    });
    // A native Agent can take the input before the broker refuses a withdrawn share.
    // Publish that receipt and its failed answer; the broker still owns provider access.
    if (!admission.ok && !(binding.deliveryMode === "brokered"
        && (admission.reason === "disabled" || admission.reason === "access_removed"))) {
        throw new SessionTurnTeamCredentialBindingCurrentnessError(admission.reason, {
            stage: "binding_validation", deliveryMode: binding.deliveryMode,
        });
    }
    return {
        usageActorAccountId: params.homeRequesterAccountId ?? params.publisherAccountId,
        teamCredentialResourceId: binding.resourceId,
        credentialDeliveryMode: binding.deliveryMode,
    };
}

type SessionTurnMaterializedSession = Readonly<{
    latestTurnId?: string | null;
    latestTurnStatus?: string | null;
    latestTurnStatusObservedAt?: bigint | number | null;
    lastRuntimeIssue?: string | null;
}>;

function toObservedAtNumber(value: bigint | number | null | undefined): number | null {
    if (typeof value === "bigint") return Number(value);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toObservedAtBigInt(value: number): bigint {
    return BigInt(Math.max(0, Math.floor(value)));
}

function readObservedAtNumber(value: unknown): number | null {
    return typeof value === "bigint" || typeof value === "number" ? toObservedAtNumber(value) : null;
}

function materializedSessionTurnState(session: SessionTurnMaterializedSession): Pick<
    Extract<ApplySessionTurnMutationResult, { ok: true }>,
    "latestTurnId" | "latestTurnStatus" | "latestTurnStatusObservedAt" | "lastRuntimeIssue"
> {
    return {
        latestTurnId: session.latestTurnId ?? null,
        latestTurnStatus: parseStoredPrimaryTurnStatus(session.latestTurnStatus),
        latestTurnStatusObservedAt: toObservedAtNumber(session.latestTurnStatusObservedAt),
        lastRuntimeIssue: parseStoredRuntimeIssue(session.lastRuntimeIssue),
    };
}

function sessionTurnRowStatus(row: SessionTurnApplicationRow | null): PrimaryTurnStatusV1 | null {
    return parseStoredPrimaryTurnStatus(row?.status);
}

function sessionTurnRowRuntimeIssue(row: SessionTurnApplicationRow | null): SessionRuntimeIssueV1 | null {
    return parseStoredRuntimeIssue(row?.lastRuntimeIssueJson);
}

function buildTranscriptAnchorsJson(mutation: SessionTurnMutationV1): string | undefined {
    const authorityInputId = mutation.action === "begin" || mutation.action === "touch_active"
        ? mutation.currentAuthorityInputId : undefined;
    const transcriptAnchors = "transcriptAnchors" in mutation ? mutation.transcriptAnchors : undefined;
    if (!transcriptAnchors && authorityInputId === undefined) return undefined;
    const anchors: Record<string, unknown> = { ...transcriptAnchors };
    // Only the closed host mutation can supply the current admitted source.
    delete anchors.admittedAuthorityInput;
    if (authorityInputId !== undefined && "turnId" in mutation) anchors.admittedAuthorityInput = {
        turnId: mutation.turnId, localId: authorityInputId, observedAt: mutation.observedAt,
    };
    return JSON.stringify(anchors);
}

function parseTranscriptAnchorsJson(value: string | null | undefined): Record<string, unknown> {
    return parseStoredSessionTurnTranscriptAnchors(value) as Record<string, unknown> | undefined ?? {};
}

function readFiniteNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function isTrustedAnchorSeq(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

function hasTrustedRollbackAnchorsJson(value: string | null | undefined): boolean {
    const anchors = parseTranscriptAnchorsJson(value);
    return isTrustedAnchorSeq(anchors.startUserMessageSeq)
        && (
            isTrustedAnchorSeq(anchors.endSeqInclusive)
            || anchors.providerCheckpoint !== undefined
        );
}

function mergeTranscriptAnchorsJson(
    currentJson: string | null | undefined,
    mutation: SessionTurnMutationV1,
): string | undefined {
    const authorityInputId = mutation.action === "begin" || mutation.action === "touch_active"
        ? mutation.currentAuthorityInputId : undefined;
    const transcriptAnchors = "transcriptAnchors" in mutation ? mutation.transcriptAnchors : undefined;
    if (!transcriptAnchors && authorityInputId === undefined) return undefined;
    const existing = parseTranscriptAnchorsJson(currentJson);
    const incoming: Record<string, unknown> = { ...transcriptAnchors };
    delete incoming.admittedAuthorityInput;
    if (authorityInputId !== undefined && "turnId" in mutation) incoming.admittedAuthorityInput = {
        turnId: mutation.turnId, localId: authorityInputId, observedAt: mutation.observedAt,
    };
    const merged: Record<string, unknown> = { ...existing, ...incoming };
    if (existing.continuesTurnId !== undefined) merged.continuesTurnId = existing.continuesTurnId;
    const existingSeqs = Array.isArray(existing.userMessageSeqs) ? existing.userMessageSeqs : [];
    const incomingSeqs = Array.isArray(incoming.userMessageSeqs) ? incoming.userMessageSeqs : [];
    const userMessageSeqs = [...existingSeqs, ...incomingSeqs]
        .map(readFiniteNumber)
        .filter((value): value is number => value !== undefined);
    if (userMessageSeqs.length > 0) {
        merged.userMessageSeqs = [...new Set(userMessageSeqs)].sort((a, b) => a - b);
    }
    return JSON.stringify(merged);
}

/**
 * Use the turn's accepted prompts to fill missing anchors for a turn-end notice.
 */
async function withAcceptedPromptAnchors(
    tx: Tx, mutation: SessionTurnMutationV1, issue: SessionRuntimeIssueV1 | null,
    anchorsJson: string | null | undefined, latestTurnId: string | null,
): Promise<string | undefined> {
    if (!isSessionTurnEndNoticeIssueCode(issue?.code) || !("turnId" in mutation) || !mutation.turnId) return undefined;
    const anchors = parseStoredSessionTurnTranscriptAnchors(anchorsJson);
    if (anchors?.startUserMessageSeq !== undefined && anchors.userMessageSeqs !== undefined) return undefined;
    const prompts = await tx.sessionMessage.findMany({
        where: {
            sessionId: mutation.sessionId, acceptedTurnId: mutation.turnId,
            targetExecutionRunId: null, sidechainId: null, messageRole: "user",
        },
        select: { seq: true },
        orderBy: { seq: "asc" },
    });
    if (!prompts[0] && !anchors && mutation.turnId === latestTurnId) {
        // Released computers linked neither a Turn to its rows nor a prompt to its Turn. The newest prompt asked for the running Turn.
        const newest = await tx.sessionMessage.findFirst({
            where: { sessionId: mutation.sessionId, targetExecutionRunId: null, sidechainId: null, messageRole: "user" },
            select: { seq: true, acceptedTurnId: true },
            orderBy: { seq: "desc" },
        });
        if (newest && newest.acceptedTurnId === null) prompts.push({ seq: newest.seq });
    }
    if (!prompts[0]) return undefined;
    return JSON.stringify({
        ...anchors,
        startUserMessageSeq: anchors?.startUserMessageSeq ?? prompts[0].seq,
        userMessageSeqs: anchors?.userMessageSeqs ?? prompts.map(({ seq }) => seq),
    });
}

class InvalidSessionTurnCompletionAnchorError extends Error {}

async function assertValidFinalAssistantAnchor(params: Readonly<{
    tx: Tx;
    mutation: SessionTurnMutationV1;
    transcriptAnchorsJson: string | null | undefined;
}>): Promise<void> {
    if (params.mutation.action !== "complete" && params.mutation.action !== "append_transcript_anchors") return;
    const finalSeq = params.mutation.transcriptAnchors?.finalAssistantMessageSeq;
    if (finalSeq === null || finalSeq === undefined) return;
    const anchors = parseTranscriptAnchorsJson(params.transcriptAnchorsJson);
    const startSeqInclusive = readFiniteNumber(anchors.startSeqInclusive);
    const endSeqInclusive = readFiniteNumber(anchors.endSeqInclusive);
    if (
        startSeqInclusive === undefined
        || endSeqInclusive === undefined
        || finalSeq < startSeqInclusive
        || finalSeq > endSeqInclusive
    ) {
        throw new InvalidSessionTurnCompletionAnchorError("Final assistant anchor is outside the turn transcript range");
    }
    const row = await params.tx.sessionMessage.findFirst({
        where: {
            sessionId: params.mutation.sessionId,
            seq: finalSeq,
        },
        select: {
            seq: true,
            messageRole: true,
            sidechainId: true,
        },
    });
    if (!row || row.seq !== finalSeq || row.messageRole !== "agent" || row.sidechainId !== null) {
        throw new InvalidSessionTurnCompletionAnchorError("Final assistant anchor does not identify one main-chain assistant row");
    }
}

function resolveSessionTurnLastRuntimeIssue(
    mutation: SessionTurnMutationV1, turn: SessionTurnApplicationRow | null,
): SessionRuntimeIssueV1 | null {
    const disconnected = mutation.action === "end_session"
        ? mutation.publisherDisconnected === true
        : mutation.action === "fail" && mutation.issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE;
    if (disconnected && turn?.agentTurnId && parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson)?.cloudTranscript) {
        return sanitizeSessionRuntimeIssueV1({
            v: 1, scope: "primary_session", status: "failed", source: "stream_error",
            code: SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE, occurredAt: mutation.observedAt,
            ...(turn.agentId ? { agentId: turn.agentId } : {}),
        });
    }
    return mutation.action === "fail" ? sanitizeSessionRuntimeIssueV1(mutation.issue) : null;
}

function mapSessionTurnNoOpReasonToDecision(reason: ApplySessionTurnMutationNoOpReason): SessionTurnMutationDecisionV1 {
    if (reason === "duplicate-mutation") return "duplicate-mutation";
    if (reason === "stale-in-progress") return "stale-in-progress";
    if (reason === "terminal-turn") return "stale-terminal";
    return "missing-turn";
}

function buildSessionTurnMutationReceipt(params: {
    mutation: SessionTurnMutationV1;
    decision: SessionTurnMutationDecisionV1;
    appliedAt?: number;
    turnId?: string | null;
}): SessionTurnMutationReceiptV1 {
    return {
        v: 1,
        sessionId: params.mutation.sessionId,
        mutationId: params.mutation.mutationId,
        ...(params.turnId ? { turnId: params.turnId } : "turnId" in params.mutation && params.mutation.turnId ? { turnId: params.mutation.turnId } : {}),
        action: params.mutation.action,
        decision: params.decision,
        observedAt: params.mutation.observedAt,
        appliedAt: params.appliedAt ?? Date.now(),
    };
}

function isSessionTurnMutationDecision(value: unknown): value is SessionTurnMutationDecisionV1 {
    return value === "applied"
        || value === "duplicate-mutation"
        || value === "duplicate-terminal"
        || value === "missing-turn"
        || value === "stale-in-progress"
        || value === "stale-terminal";
}

function parseSessionTurnMutationAction(value: unknown): SessionTurnMutationActionV1 | null {
    const parsed = SessionTurnMutationActionV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function storedSessionTurnMutationReceipt(params: {
    row: {
        sessionId?: unknown;
        mutationId?: unknown;
        turnId?: unknown;
        action?: unknown;
        decision?: unknown;
        observedAt?: unknown;
        appliedAt?: unknown;
    };
    mutation: SessionTurnMutationV1;
}): SessionTurnMutationReceiptV1 {
    const turnId = typeof params.row.turnId === "string" ? params.row.turnId : undefined;
    const observedAt = readObservedAtNumber(params.row.observedAt) ?? params.mutation.observedAt;
    const appliedAt = readObservedAtNumber(params.row.appliedAt) ?? Date.now();
    const action = parseSessionTurnMutationAction(params.row.action) ?? params.mutation.action;
    return {
        v: 1,
        sessionId: typeof params.row.sessionId === "string" ? params.row.sessionId : params.mutation.sessionId,
        mutationId: typeof params.row.mutationId === "string" ? params.row.mutationId : params.mutation.mutationId,
        ...(turnId ? { turnId } : {}),
        action,
        decision: isSessionTurnMutationDecision(params.row.decision) ? params.row.decision : "duplicate-mutation",
        observedAt,
        appliedAt,
    };
}

function buildSessionTurnReceiptData(
    mutation: SessionTurnMutationV1,
    decision: SessionTurnMutationDecisionV1,
    appliedAt: number,
    turnId?: string | null,
) {
    return {
        sessionId: mutation.sessionId,
        mutationId: mutation.mutationId,
        turnId: turnId ?? ("turnId" in mutation ? mutation.turnId ?? null : null),
        action: mutation.action,
        decision,
        observedAt: toObservedAtBigInt(mutation.observedAt),
        appliedAt: toObservedAtBigInt(appliedAt),
    };
}

async function createSessionTurnMutationReceipt(
    tx: Tx,
    mutation: SessionTurnMutationV1,
    decision: SessionTurnMutationDecisionV1,
    turnId?: string | null,
): Promise<
    | { status: "created"; receipt: SessionTurnMutationReceiptV1 }
    | { status: "duplicate"; receipt: SessionTurnMutationReceiptV1 | null }
> {
    const appliedAt = Date.now();
    try {
        await tx.sessionTurnMutationReceipt.create({
            data: buildSessionTurnReceiptData(mutation, decision, appliedAt, turnId),
        });
        return {
            status: "created",
            receipt: buildSessionTurnMutationReceipt({
                mutation,
                decision,
                appliedAt,
                turnId,
            }),
        };
    } catch (error) {
        if (isPrismaErrorCode(error, "P2002")) {
            const existingReceipt = await tx.sessionTurnMutationReceipt.findUnique({
                where: {
                    sessionId_mutationId: {
                        sessionId: mutation.sessionId,
                        mutationId: mutation.mutationId,
                    },
                },
            });
            return {
                status: "duplicate",
                receipt: existingReceipt ? storedSessionTurnMutationReceipt({ row: existingReceipt, mutation }) : null,
            };
        }
        throw error;
    }
}

async function updateSessionTurnMutationReceipt(
    tx: Tx,
    mutation: SessionTurnMutationV1,
    decision: SessionTurnMutationDecisionV1,
    turnId: string | null,
): Promise<SessionTurnMutationReceiptV1> {
    const appliedAt = Date.now();
    await tx.sessionTurnMutationReceipt.update({
        where: {
            sessionId_mutationId: {
                sessionId: mutation.sessionId,
                mutationId: mutation.mutationId,
            },
        },
        data: {
            turnId,
            action: mutation.action,
            decision,
            observedAt: toObservedAtBigInt(mutation.observedAt),
            appliedAt: toObservedAtBigInt(appliedAt),
        },
    });
    return buildSessionTurnMutationReceipt({
        mutation,
        decision,
        appliedAt,
        turnId,
    });
}

async function loadMaterializedSessionTurnState(tx: Tx, sessionId: string) {
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            latestTurnId: true,
            latestTurnStatus: true,
            latestTurnStatusObservedAt: true,
            lastRuntimeIssue: true,
        },
    });
    return session ? materializedSessionTurnState(session) : null;
}

function createSessionTurnNoOpResult(params: {
    reason: ApplySessionTurnMutationNoOpReason;
    state: ReturnType<typeof materializedSessionTurnState>;
    receipt: SessionTurnMutationReceiptV1;
}): Extract<ApplySessionTurnMutationResult, { ok: true }> {
    return {
        ok: true,
        didApply: false,
        reason: params.reason,
        receipt: params.receipt,
        ...params.state,
        recipientCursors: [],
        recipientProjection: null,
    };
}

function createSessionTurnAppliedResult(params: {
    mutation: SessionTurnMutationV1;
    turn: SessionTurnApplicationRow;
    receipt: SessionTurnMutationReceiptV1;
    latestTurnStatusObservedAt: number | null;
    state?: ReturnType<typeof materializedSessionTurnState>;
    recipientCursors: SessionRecipientPublication[];
    rollbackEligibleTurnStarts?: number[];
    recipientProjection: SessionTranscriptPublicationRecipientProjectionRow;
    deliveryAccess: SessionDeliveryAccess;
    latestTurnAuthorityInput?: import('@happier-dev/protocol/sessions/turns/sessionTurnV1').SessionTurnAuthorityInputV1;
}): SessionWriteInTxResult<Extract<ApplySessionTurnMutationResult, { ok: true }>> {
    const result = {
        ok: true,
        didApply: true,
        receipt: params.receipt,
        latestTurnId: params.state?.latestTurnId ?? params.turn.turnId,
        ...(params.latestTurnAuthorityInput ? { latestTurnAuthorityInput: params.latestTurnAuthorityInput } : {}),
        latestTurnStatus: params.state?.latestTurnStatus ?? sessionTurnRowStatus(params.turn),
        latestTurnStatusObservedAt: params.state?.latestTurnStatusObservedAt ?? params.latestTurnStatusObservedAt,
        lastRuntimeIssue: params.state ? params.state.lastRuntimeIssue : sessionTurnRowRuntimeIssue(params.turn),
        recipientCursors: params.recipientCursors,
        recipientProjection: params.recipientProjection,
        deliveryAccess: params.deliveryAccess,
        ...(params.rollbackEligibleTurnStarts !== undefined
            ? { rollbackEligibleTurnStarts: params.rollbackEligibleTurnStarts }
            : {}),
    } as const;
    return params.recipientCursors.length > 0
        ? sessionRecipientPublicationResult(result)
        : { ...result, recipientCursors: [] };
}

/** Publish one Home verdict to the runtime and the personal one-shot. */
export async function publishSettledSessionFinishedInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    completedTurn?: SessionTurnApplicationRow;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
}>): Promise<void> {
    const { tx, sessionId } = params;
    const manager = await readSessionManagerInTx(tx, sessionId);
    const sessions = await tx.session.findMany({
        where: {
            id: { in: manager ? [sessionId, manager.destinationSessionId] : [sessionId] },
            OR: [
                { latestTurnStatus: "completed" },
                { id: sessionId, active: false, latestTurnStatus: { in: ["failed", "cancelled"] } },
            ],
            archivedAt: null,
        },
        select: { ...SESSION_FINISHED_TURN_SELECT, agentStateVersion: true },
    });
    const nowMs = Date.now();
    const helpersOutBySession = await readSessionLatestTurnHelpersOutInTx(tx, sessions);
    for (const session of sessions) {
        const helpersOut = helpersOutBySession.get(session.id);
        const inactiveHelperSettlement = !session.active && params.sessionId === session.id && helpersOut != null;
        if (!session.active && params.completedTurn?.sessionId !== session.id && !inactiveHelperSettlement) continue;
        const { latestTurnStatus } = session;
        const interruption = latestTurnStatus === "failed" || latestTurnStatus === "cancelled" ? latestTurnStatus : undefined;
        if (interruption && !inactiveHelperSettlement) continue;
        const wakeOutcome = interruption || session.runtimeActivityScheduledWake === null ? undefined
            : SessionRuntimeScheduledWakeSchema.safeParse(session.runtimeActivityScheduledWake).data?.outcome;
        if (wakeOutcome) {
            // The activity report can arrive before the corresponding foreground completion.
            if (params.completedTurn?.sessionId === session.id && params.completedTurn.turnId === session.latestTurnId) {
                await publishInterruptedSessionWakeInTx(tx, {
                    ownerAccountId: session.accountId, sessionId: session.id, turnId: params.completedTurn.turnId, outcome: wakeOutcome,
                    agentStateVersion: session.agentStateVersion, transcriptSeq: session.seq,
                });
            }
            continue;
        }
        const turnId = interruption ? session.latestTurnId
            : await readSessionFinishedTurnInTx(tx, session, nowMs, { helpersOutBySession });
        if (turnId === null) continue;
        if (!interruption && (session.active || params.completedTurn?.sessionId === session.id)) {
            afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: 'session.finished', accountId: session.accountId, sessionId: session.id, turnId,
                outcome: 'completed', occurredAt: nowMs }));
        }
        if (session.active) {
            const payload = { id: randomKeyNaked(12), createdAt: nowMs, body: {
                t: 'session-finished' as const, sessionId: session.id, turnId,
            } };
            afterTx(tx, () => { void eventRouter.emitSessionBroadcast({ userId: session.accountId, sessionId: session.id, payload }); });
        }
        const event = interruption ?? "ready";
        const onceOccurrence: SessionTurnFollowOccurrence = {
            event, turnId, agentStateVersion: session.agentStateVersion, transcriptSeq: session.seq,
            ...(session.active && helpersOut ? { helpersOut } : {}),
        };
        const acceptedOnceAccountIds = await acceptSessionPersonalEventOnceInTx(tx, {
            sessionId: session.id, event, onceOccurrence,
        });
        if (acceptedOnceAccountIds.length === 0) continue;
        const turn = params.completedTurn?.sessionId === session.id && params.completedTurn.turnId === turnId
            ? params.completedTurn : undefined;
        await scheduleSessionTurnFollowAlertInTx(tx, {
            sessionId: session.id, onceOccurrence, turn, acceptedOnceAccountIds,
            ...(session.id === sessionId && params.runtimeComposition ? { runtimeComposition: params.runtimeComposition } : {}),
        });
    }
}

/** Use the same interruption delivery for a turn mutation and a confirmed publisher exit. */
async function publishSessionTurnInterruptionInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string;
    sessionId: string;
    event: "failed" | "cancelled";
    turnId: string;
    eventId: string;
    agentStateVersion: number;
    transcriptSeq: number;
    recipientAccountIds: readonly string[];
    wakeExit?: true;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
    helpersOut?: SessionTurnHelpersOutV1;
}>): Promise<void> {
    const { sessionId, event, turnId, eventId, agentStateVersion, transcriptSeq } = input;
    const onceOccurrence = { event, turnId, agentStateVersion, transcriptSeq,
        ...(input.helpersOut ? { helpersOut: input.helpersOut } : {}),
        ...(input.wakeExit ? { wakeExit: true as const } : {}) };
    const acceptedOnceAccountIds = await acceptSessionPersonalEventOnceInTx(tx, {
        sessionId, event, onceOccurrence,
    });
    afterTx(tx, () => eventRouter.announceMcpEventNotice({ name: 'session.finished', accountId: input.ownerAccountId, sessionId, turnId,
        outcome: event === "failed" ? 'failed' : 'stopped', occurredAt: Date.now() }));
    for (const recipientAccountId of input.recipientAccountIds) {
        scheduleSessionPersonalEvent(tx, recipientAccountId, { type: "session-personal-event", sessionId, eventId, event, turnId });
    }
    afterTx(tx, () => scheduleSessionActivityRemoteAlerts({
        sessionId, event, committedTurnId: turnId, onceOccurrence, acceptedOnceAccountIds,
        ...(input.runtimeComposition ? { runtimeComposition: input.runtimeComposition } : {}),
    }));
}

async function publishInterruptedSessionWakeInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string;
    sessionId: string;
    turnId: string;
    outcome: SessionRuntimeScheduledWakeOutcome;
    agentStateVersion: number;
    transcriptSeq: number;
}>): Promise<void> {
    await publishSessionTurnInterruptionInTx(tx, {
        ...input,
        event: input.outcome === "failed" ? "failed" : "cancelled",
        eventId: randomKeyNaked(12),
        wakeExit: true,
        recipientAccountIds: await resolveCurrentSessionRecipientAccountIdsInTx(tx, { sessionId: input.sessionId }),
    });
}

async function applySessionTurnMutationWithOwnerAccessInTx(params: {
    archiveWaitingTurn?: true;
    tx: Tx;
    actorUserId: string;
    turnMutation: SessionTurnMutationV1;
    markParticipants: boolean;
    principal:
        | Readonly<{ kind: "credential"; authentication: SessionAccessAuthentication }>
        | Readonly<{ kind: "session_owner_runtime" }>
        | Readonly<{
            kind: "home_publisher";
            authority: HomeSessionPublisherAuthority;
            turnRequester?: HomeTurnRequester;
        }>;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
    presetPoolSelections?: SessionLifecyclePoolSelections;
    admittedAccess?: EffectiveSessionAccess;
    preserveAcceptedCloudTurn?: true;
}): Promise<SessionWriteInTxResult<ApplySessionTurnMutationResult>> {
    const tx = params.tx;
    const sessionId = params.turnMutation.sessionId;
    const requestedTerminalStatus = resolveSessionTurnTerminalStatus(params.turnMutation);
    // These annotations change only SessionTurn and its durable receipt. They
    // publish neither a Session projection nor an Account cursor. Serialize all
    // turn mutations at Session instead of making annotations join that audience.
    const annotationOnly = params.turnMutation.action === "attach_agent_turn_id"
        || params.turnMutation.action === "append_transcript_anchors";
    const createsTopLevelTurn = params.turnMutation.action === "begin"
        && (params.turnMutation.workDepth ?? 0) === 0;
    if (!annotationOnly) {
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [], {
            includeLifecyclePublications: producesAutomationSessionLifecycleOccurrence(params.turnMutation.action),
            ...(createsTopLevelTurn ? { intent: "exclusive" as const } : {}),
        });
    }
    if (params.principal.kind === "home_publisher" && !await fenceExactCurrentPublisherAuthorityInTx(
        tx, params.principal.authority, params.actorUserId, sessionId, { admittedWork: true },
    )) {
        return { ok: false, error: "forbidden", code: "session_publisher_authority_lost" };
    }
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect !== "sqlite") {
        await tx.$queryRawUnsafe(
            dialect === "postgres"
                ? 'SELECT "id" FROM "Session" WHERE "id" = $1 FOR NO KEY UPDATE'
                : 'SELECT `id` FROM `Session` WHERE `id` = ? FOR UPDATE',
            sessionId,
        );
    }
    // Compatible Account admission precedes the Session resource lock; turn
    // decisions and receipt reservation follow it, with cursor publication last.
    const access = await readSessionMutationContextInTx(tx, {
        actorUserId: params.actorUserId,
        sessionId,
        ...(params.principal.kind === "credential"
            ? { kind: "capability", capability: "submitAgentInput", authentication: params.principal.authentication,
                ...(params.admittedAccess ? { admittedAccess: params.admittedAccess } : {}) } as const
            : { kind: "owner" } as const),
    });
        if (!access.ok) {
            return { ok: false, error: access.error };
        }

        // The context's one locked Session read carries the storage authority and turn facts.
        const session = access.sessionState;
        const writeAuthority = isSessionTranscriptWriteAuthorityAllowed(session.currentStorageState, "hosted")
            || isSessionTranscriptKeptOutsideHome(session.currentStorageState,
                (await readExternalLinkedInputAuthority([{ id: sessionId, currentStorageState: session.currentStorageState }],
                    undefined, tx)).has(sessionId)) ? { accountId: session.accountId } : null;
        if (!writeAuthority) {
            return {
                ok: false,
                error: "invalid-params",
                code: "session_storage_authority_mismatch",
            };
        }

        const existingReceipt = await tx.sessionTurnMutationReceipt.findUnique({
            where: {
                sessionId_mutationId: {
                    sessionId: params.turnMutation.sessionId,
                    mutationId: params.turnMutation.mutationId,
                },
            },
        });
        if (existingReceipt) {
            const state = await loadMaterializedSessionTurnState(tx, params.turnMutation.sessionId);
            if (!state) return { ok: false, error: "session-not-found" };
            return createSessionTurnNoOpResult({
                reason: "duplicate-mutation",
                state,
                receipt: storedSessionTurnMutationReceipt({ row: existingReceipt, mutation: params.turnMutation }),
            });
        }

        // Every terminal settlement is a canonical exact-turn Automation
        // admission transaction, not completion alone. Take the existing
        // Account transition fence before a new mutation receipt or
        // SessionTurn can be changed so a non-current Account cannot commit
        // the turn without its eligible Run. A committed mutation receipt
        // remains independently replayable above.
        if (requestedTerminalStatus !== null) {
            const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
                tx,
                writeAuthority.accountId,
                "content",
            );
            if (accountFence.status !== "ready") {
                return { ok: false, error: "internal" };
            }
        }

        const reservationResult = await createSessionTurnMutationReceipt(tx, params.turnMutation, "stale-in-progress");
        if (reservationResult.status === "duplicate") {
            const state = await loadMaterializedSessionTurnState(tx, params.turnMutation.sessionId);
            if (!state) return { ok: false, error: "session-not-found" };
            return createSessionTurnNoOpResult({
                reason: "duplicate-mutation",
                state,
                receipt: reservationResult.receipt ?? buildSessionTurnMutationReceipt({
                    mutation: params.turnMutation,
                    decision: "duplicate-mutation",
                }),
            });
        }

        if (params.turnMutation.action === 'session_opened') {
            const state = materializedSessionTurnState(session);
            const issue = state.lastRuntimeIssue;
            const resolved = issue?.scope === 'primary_session' && issue.status === 'failed'
                && readSessionStartupFailurePreview(issue.code) !== null
                && params.turnMutation.observedAt > Math.max(issue.occurredAt, state.latestTurnStatusObservedAt ?? 0);
            const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation,
                resolved ? 'applied' : 'stale-terminal', session.latestTurnId);
            if (!resolved) return createSessionTurnNoOpResult({ reason: 'terminal-turn', state, receipt });
            // Opening resolves the Session's startup projection, not the failed
            // historical turn. Advance its existing freshness frontier so a late
            // heartbeat of that turn cannot restore the resolved issue.
            const publication = await tx.session.update({ where: { id: sessionId }, select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT, data: {
                lastRuntimeIssue: null,
                latestTurnStatusObservedAt: toObservedAtBigInt(params.turnMutation.observedAt),
            } });
            const recipientCursors = params.markParticipants ? await markSessionProjectionRecipientsChanged({
                tx, sessionId, recipientAccountIds: access.recipientAccountIds, publication,
                hint: { latestTurnStatusObservedAt: params.turnMutation.observedAt },
                usageAccountingChanged: false,
                // Turn rows and the latest-status projection: no transcript seq, metadata or archive change.
                memoryInputsChanged: false,
                // Participant-marking callers (applySessionTurnMutation) publish through publishSessionTurnMutationUpdate.
                sessionAudienceReceivesUpdate: true,
            }) : [];
            return sessionRecipientPublicationResult({ ok: true as const, didApply: true, receipt,
                ...state, lastRuntimeIssue: null, latestTurnStatusObservedAt: params.turnMutation.observedAt,
                recipientCursors, recipientProjection: publication,
                deliveryAccess: await readSessionDeliveryAccessInTx(tx, { sessionId,
                    recipientAccountIds: recipientCursors.map(cursor => cursor.accountId), known: access.deliveryAccess }),
            });
        }

        const requestedTurnId = "turnId" in params.turnMutation ? params.turnMutation.turnId : undefined;
        const targetTurnId = requestedTurnId ?? session.latestTurnId ?? null;
        if (!targetTurnId) {
            const reason = "no-current-turn";
            const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation, mapSessionTurnNoOpReasonToDecision(reason), null);
            return createSessionTurnNoOpResult({
                reason,
                state: materializedSessionTurnState(session),
                receipt,
            });
        }

        const currentTurn = await tx.sessionTurn.findUnique({
            where: {
                sessionId_turnId: {
                    sessionId: params.turnMutation.sessionId,
                    turnId: targetTurnId,
                },
            },
        }) as SessionTurnApplicationRow | null;
        const transition = await decideSessionTurnMutation({
            mutation: params.turnMutation, currentTurn, targetTurnId, requestedTurnId,
            latestTurnId: session.latestTurnId, terminalStatus: requestedTerminalStatus,
            readCurrentTurnIssue: () => sessionTurnRowRuntimeIssue(currentTurn),
            archiveWaitingTurn: params.archiveWaitingTurn,
            loadLatestTurn: async turnId => {
                const latest = await tx.sessionTurn.findUnique({
                    where: { sessionId_turnId: { sessionId, turnId } },
                    select: { status: true, transcriptAnchorsJson: true },
                });
                return latest ? { status: latest.status,
                    continuesTurnId: parseStoredSessionTurnTranscriptAnchors(latest.transcriptAnchorsJson)?.continuesTurnId } : null;
            },
            readWaitingAncestors: async continuesTurnId => {
                const waitingTurns = new Map<string, readonly number[]>();
                await addWaitingSessionTurnAncestorsInTx(tx, sessionId, continuesTurnId, waitingTurns);
                return waitingTurns;
            },
        });
        if (!transition.ok) {
            const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation, transition.decision, targetTurnId);
            return createSessionTurnNoOpResult({
                reason: transition.reason, state: materializedSessionTurnState(session), receipt,
            });
        }
        const { updatesRollbackFacet, completesWaitingTurn, stoppedRefusalIssue } = transition;
        if (stoppedRefusalIssue) {
            await holdUnreadPendingAfterRefusalStopInTx(tx, {
                sessionId, turnId: targetTurnId, changedByAccountId: params.actorUserId, observedAt: params.turnMutation.observedAt,
            });
        }
        const observedAt = toObservedAtBigInt(params.turnMutation.observedAt);
        const lastRuntimeIssue = resolveSessionTurnLastRuntimeIssue(params.turnMutation, currentTurn);
        // Stop clears the Session's failure. Keep the refused Turn's evidence for an explicit account choice.
        const stoppedCredentialIssue = isSessionStopCredentialRefusal(stoppedRefusalIssue)
            ? sanitizeSessionRuntimeIssueV1(stoppedRefusalIssue) : null;
        const keepsStoppedRefusal = stoppedCredentialIssue !== null;
        // Detaching the publisher leaves accepted work running at the cloud provider.
        const keepsAcceptedCloudTurn = params.preserveAcceptedCloudTurn && currentTurn?.status === "in_progress"
            && lastRuntimeIssue?.code === SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE;
        const terminalStatus = keepsAcceptedCloudTurn ? null : requestedTerminalStatus;
        const mergedTranscriptAnchorsJson = currentTurn
            ? mergeTranscriptAnchorsJson(currentTurn.transcriptAnchorsJson, params.turnMutation)
            : buildTranscriptAnchorsJson(params.turnMutation);
        const transcriptAnchorsJson = currentTurn
            ? await withAcceptedPromptAnchors(tx, params.turnMutation, lastRuntimeIssue,
                mergedTranscriptAnchorsJson ?? currentTurn.transcriptAnchorsJson, session.latestTurnId) ?? mergedTranscriptAnchorsJson
            : mergedTranscriptAnchorsJson;
        const transcriptAnchorProjection = deriveSessionTurnTranscriptAnchorProjection(
            transcriptAnchorsJson ?? currentTurn?.transcriptAnchorsJson,
        );
        await assertValidFinalAssistantAnchor({
            tx,
            mutation: params.turnMutation,
            transcriptAnchorsJson,
        });
        const lastRuntimeIssueJson = lastRuntimeIssue === null ? null : JSON.stringify(lastRuntimeIssue);

        if (params.turnMutation.action === "mark_rollback_eligible" && !hasTrustedRollbackAnchorsJson(transcriptAnchorsJson ?? currentTurn?.transcriptAnchorsJson)) {
            const reason = "terminal-turn";
            const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation, mapSessionTurnNoOpReasonToDecision(reason), targetTurnId);
            return createSessionTurnNoOpResult({
                reason,
                state: materializedSessionTurnState(session),
                receipt,
            });
        }

        let teamCredentialWitness: Awaited<ReturnType<typeof resolveSessionTurnTeamCredentialWitnessInTx>> | null = null;
        if (!currentTurn && params.turnMutation.action === "begin") {
            // Home writes under the current publisher fence. Credential accounting still belongs
            // to the admitted input requester, even when the Session belongs to another Account.
            const turnRequester = params.principal.kind === "credential"
                ? { accountId: params.actorUserId, authentication: params.principal.authentication }
                : params.principal.kind === "home_publisher" ? params.principal.turnRequester : undefined;
            if (!turnRequester) {
                throw new SessionTurnTeamCredentialBindingCurrentnessError("authentication_unavailable", { stage: "publisher_principal" });
            }
            teamCredentialWitness = await resolveSessionTurnTeamCredentialWitnessInTx({
                tx,
                sessionId: params.turnMutation.sessionId,
                publisherAccountId: params.actorUserId,
                homeRequesterAccountId: params.principal.kind === "home_publisher" ? turnRequester.accountId : undefined,
                authentication: turnRequester.authentication,
            });
        }
        const usageWaits = 'usageWaits' in params.turnMutation ? params.turnMutation.usageWaits : undefined;
        const helpersOut = terminalStatus && (params.turnMutation.action === 'complete' || params.turnMutation.action === 'fail' || params.turnMutation.action === 'cancel')
            ? ('helpersOut' in params.turnMutation ? params.turnMutation.helpersOut ?? null : null) : null;
        const usageWaitWrite = terminalStatus && usageWaits !== undefined && currentTurn?.usageWaitsJson == null
            ? { usageWaitsJson: JSON.stringify(usageWaits) } : {};
        let appliedTurn: SessionTurnApplicationRow;
        if (!currentTurn) {
            const workDepth = params.turnMutation.action === "begin" ? params.turnMutation.workDepth ?? 0 : 0;
            if (workDepth === 0 && params.turnMutation.action === "begin") {
                const runAdmission = await admitConcurrentInteractiveRunInTx(tx, {
                    accountId: session.accountId,
                    env: await readHomeEffectiveEnv({ tx }),
                    now: await readTransactionDatabaseTime(tx),
                });
                if (!runAdmission.ok) {
                    throw new SessionTurnConcurrentRunLimitError(
                        runAdmission.error === "plan_config_unavailable"
                            ? "plan_config_unavailable"
                            : "concurrent_interactive_runs_limit",
                        runAdmission.limit,
                        runAdmission.current,
                    );
                }
            }
            try {
                appliedTurn = await tx.sessionTurn.create({
                    data: {
                        sessionId: params.turnMutation.sessionId,
                        turnId: targetTurnId,
                        agentId: params.turnMutation.agentId ?? null,
                        agentTurnId: "agentTurnId" in params.turnMutation ? params.turnMutation.agentTurnId ?? null : null,
                        status: terminalStatus ?? "in_progress",
                        helpersOut,
                        // Only insertion establishes facts; re-begin updates
                        // the existing turn without changing its origin.
                        initiator: params.turnMutation.action === "begin" ? params.turnMutation.initiator ?? "user" : "user",
                        workDepth: params.turnMutation.action === "begin" ? params.turnMutation.workDepth ?? 0 : 0,
                        workflowInvocationJson: params.turnMutation.action === "begin" && params.turnMutation.workflowInvocation
                            ? JSON.stringify(params.turnMutation.workflowInvocation) : null,
                        startedAt: observedAt,
                        updatedAt: observedAt,
                        terminalAt: terminalStatus ? observedAt : null,
                        ...usageWaitWrite,
                        lastRuntimeIssueJson: terminalStatus ? lastRuntimeIssueJson : null,
                        transcriptAnchorsJson: transcriptAnchorsJson ?? null,
                        ...transcriptAnchorProjection,
                        rollbackState: null,
                        rollbackReason: null,
                        agentRollbackOrdinal: null,
                        rollbackUpdatedAt: null,
                        lastMutationId: params.turnMutation.mutationId,
                        ...(teamCredentialWitness ?? {}),
                    },
                }) as SessionTurnApplicationRow;
            } catch (error) {
                if (!isPrismaErrorCode(error, "P2002")) {
                    throw error;
                }
                const state = await loadMaterializedSessionTurnState(tx, params.turnMutation.sessionId);
                if (!state) return { ok: false, error: "session-not-found" };
                const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation, "duplicate-mutation", targetTurnId);
                return createSessionTurnNoOpResult({
                    reason: "duplicate-mutation",
                    state,
                    receipt,
                });
            }
        } else {
            const nextStatus = terminalStatus ?? currentTurn.status;
            appliedTurn = await tx.sessionTurn.update({
                where: { id: currentTurn.id },
                data: {
                    agentId: params.turnMutation.agentId ?? currentTurn.agentId,
                    ...("agentTurnId" in params.turnMutation && params.turnMutation.agentTurnId
                        ? { agentTurnId: params.turnMutation.agentTurnId }
                        : {}),
                    status: nextStatus,
                    ...(terminalStatus ? { helpersOut } : {}),
                    updatedAt: observedAt,
                    ...(terminalStatus && !completesWaitingTurn ? { terminalAt: observedAt } : {}),
                    ...usageWaitWrite,
                    ...(terminalStatus || keepsAcceptedCloudTurn
                        ? { lastRuntimeIssueJson: stoppedCredentialIssue ? JSON.stringify(stoppedCredentialIssue) : lastRuntimeIssueJson }
                        : {}),
                    ...(terminalStatus ? { automationLifecycleFactsJson: 'automationLifecycleFacts' in params.turnMutation
                        && params.turnMutation.automationLifecycleFacts !== undefined
                        ? JSON.stringify(params.turnMutation.automationLifecycleFacts) : null } : {}),
                    ...(transcriptAnchorsJson !== undefined ? { transcriptAnchorsJson } : {}),
                    ...transcriptAnchorProjection,
                    ...(params.turnMutation.action === "mark_rollback_eligible"
                        ? {
                            rollbackState: "eligible",
                            agentRollbackOrdinal: params.turnMutation.agentRollbackOrdinal ?? currentTurn.agentRollbackOrdinal,
                            rollbackUpdatedAt: observedAt,
                        }
                        : {}),
                    ...(params.turnMutation.action === "mark_rolled_back"
                        ? {
                            rollbackState: "rolled_back",
                            agentRollbackOrdinal: params.turnMutation.agentRollbackOrdinal ?? currentTurn.agentRollbackOrdinal,
                            rollbackUpdatedAt: observedAt,
                        }
                        : {}),
                    lastMutationId: params.turnMutation.mutationId,
                },
            }) as SessionTurnApplicationRow;
        }

        // A late first turn establishes the pre-limit start boundary used by recorded spend.
        if (!currentTurn) await refreshTeamCredentialUsageCountersInTx(tx, { sessionIds: [sessionId], changedObservedAts: [] });

        if (params.turnMutation.action === 'begin') {
            await reconcileAutonomousExchangeAcceptedTurnInTx(tx, {
                sessionId: params.turnMutation.sessionId, turnId: targetTurnId,
                ...(params.turnMutation.startingInputId
                    ? { startingInputId: params.turnMutation.startingInputId } : {}),
            });
        }
        await projectSessionInputRepliesFromTurnInTx(tx, appliedTurn, undefined,
            params.turnMutation.action === 'cancel'
                && (params.turnMutation.reason === 'user' || params.turnMutation.credentialRefusal !== undefined) ? true : undefined);
        if (terminalStatus !== null && terminalStatus !== 'waiting') {
            // Held reads of inputs without reply custody still observe the committed turn.
            afterTx(tx, () => eventRouter.announceSessionInputReplyChange({ sessionId }));
        }

        const lifecycleEvent = !currentTurn && params.turnMutation.action === "begin"
            ? "parentTurnStarted" as const
            : currentTurn?.status === "in_progress"
            ? appliedTurn.status === "completed"
                ? "parentTurnCompleted" as const
                : appliedTurn.status === "failed"
                    ? "parentTurnFailed" as const
                    : appliedTurn.status === "cancelled"
                        ? "parentTurnCancelled" as const
                        : null
            : null;
        if (lifecycleEvent !== null && !params.archiveWaitingTurn) {
            const reason = lastRuntimeIssue?.failureCause?.failureReason;
            const source = lastRuntimeIssue?.source;
            const providerLimited = lifecycleEvent === "parentTurnFailed" && (
                source === "usage_limit" || source === "auth_error" ||
                reason === "usage_limit" || reason === "rate_limit" ||
                reason === "auth_expired" || reason === "authentication_required"
            );
            const lifecycleAdmissions = await admitSessionLifecycleAutomationRunsTx({
                tx,
                accountId: writeAuthority.accountId,
                presetPoolSelections: params.presetPoolSelections,
                sourceSession: { ...session, id: sessionId, knownRecipientAccountIds: access.recipientAccountIds },
                recipientAccountIds: access.recipientAccountIds,
                sourceTurnFacts: parseStoredSessionTurnFacts(appliedTurn),
                providerLimited,
                occurrence: {
                    v: 1,
                    kind: "sessionLifecycle",
                    event: lifecycleEvent,
                    sourceSessionId: params.turnMutation.sessionId,
                    sourceTurnId: targetTurnId,
                    occurredAt: params.turnMutation.observedAt,
                    ...('automationLifecycleFacts' in params.turnMutation
                        ? { facts: params.turnMutation.automationLifecycleFacts } : {}),
                },
            });
            scheduleSessionLifecycleAdmissionDiagnostics({
                tx,
                admissions: lifecycleAdmissions,
                accountId: writeAuthority.accountId,
                sourceSessionId: params.turnMutation.sessionId,
                sourceTurnId: targetTurnId,
            });
            if (lifecycleEvent === "parentTurnFailed" || lifecycleEvent === "parentTurnCancelled") {
                await publishSessionTurnInterruptionInTx(tx, {
                    ownerAccountId: writeAuthority.accountId,
                    sessionId,
                    event: lifecycleEvent === "parentTurnFailed" ? "failed" : "cancelled",
                    turnId: targetTurnId,
                    eventId: params.turnMutation.mutationId,
                    agentStateVersion: session.agentStateVersion,
                    transcriptSeq: session.seq,
                    recipientAccountIds: access.recipientAccountIds,
                    ...(helpersOut ? { helpersOut } : {}),
                    runtimeComposition: params.runtimeComposition,
                });
            }
        }

        const nextLatestTurnId = params.turnMutation.action === "begin" ? targetTurnId : session.latestTurnId ?? targetTurnId;
        const shouldMaterialize = nextLatestTurnId === targetTurnId
            && (params.turnMutation.action === "begin" || params.turnMutation.action === "touch_active"
                || keepsAcceptedCloudTurn || terminalStatus !== null);
        // Non-current settlements and annotations still change stored Turn facts.
        // The update returns this Session's publication fields for the recipient fanout below and its
        // recipient projection for the after-commit push (no re-read).
        // A touch changes activity/input presentation, not the current status's clock.
        // The Runner commits the last output before reporting when it observed the end.
        // Settle the Session projection through that already committed activity.
        const statusObservedAtMs = shouldMaterialize && terminalStatus !== null
            ? Math.max(params.turnMutation.observedAt, session.meaningfulActivityAt?.getTime() ?? 0)
            : params.turnMutation.observedAt;
        const statusObservedAt = params.turnMutation.action === "touch_active" || keepsAcceptedCloudTurn
            ? session.latestTurnStatusObservedAt : toObservedAtBigInt(statusObservedAtMs);
        const publication = await tx.session.update({
            where: { id: params.turnMutation.sessionId },
            select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
            data: shouldMaterialize ? {
                latestTurnId: targetTurnId,
                latestTurnStatus: appliedTurn.status,
                latestTurnStatusObservedAt: statusObservedAt,
                lastRuntimeIssue: keepsStoppedRefusal ? null : appliedTurn.lastRuntimeIssueJson ?? null,
                ...buildLegacyThinkingProjectionWriteData({
                    latestTurnStatus: appliedTurn.status,
                    latestTurnStatusObservedAt: statusObservedAt,
                }),
            } : { updatedAt: new Date() },
        });

        if (shouldMaterialize && lifecycleEvent === "parentTurnStarted" && session.runtimeActivityScheduledWake !== null
            && SessionRuntimeScheduledWakeSchema.safeParse(session.runtimeActivityScheduledWake).data?.outcome) {
            const previous = await tx.session.findUniqueOrThrow({ where: { id: sessionId },
                select: { runtimeActivityState: true, runtimeActivityActiveCount: true } });
            const activity = await writeSessionRuntimeActivityProjectionInTx({
                tx, sessionId, state: previous.runtimeActivityState, activeCount: previous.runtimeActivityActiveCount,
                retireWakeOutcome: true,
            });
            if (activity.status === "rejected") throw new Error(`Could not retire the previous wake outcome: ${activity.reason}`);
        }
        if (shouldMaterialize && lifecycleEvent !== null && lifecycleEvent !== "parentTurnStarted" && !params.archiveWaitingTurn) {
            await publishSettledSessionFinishedInTx({
                tx, sessionId,
                ...(lifecycleEvent === "parentTurnCompleted" ? { completedTurn: appliedTurn } : {}),
                runtimeComposition: params.runtimeComposition,
            });
        }
        const receipt = await updateSessionTurnMutationReceipt(tx, params.turnMutation, "applied", targetTurnId);

        const updatesRecipientProjection = shouldMaterialize || updatesRollbackFacet;
        const recipientCursors = updatesRecipientProjection && params.markParticipants
            ? await markSessionProjectionRecipientsChanged({
                tx,
                sessionId: params.turnMutation.sessionId,
                recipientAccountIds: access.recipientAccountIds,
                publication,
                hint: params.turnMutation.action === "touch_active" ? {} : { latestTurnStatusObservedAt: statusObservedAtMs },
                ...(shouldMaterialize && lifecycleEvent === "parentTurnStarted"
                    ? { startedTurn: { id: targetTurnId, accountId: params.actorUserId } }
                    : {}),
                usageAccountingChanged: false,
                // Turn rows and the latest-status projection: no transcript seq, metadata or archive change.
                memoryInputsChanged: false,
                // Participant-marking callers (applySessionTurnMutation) publish through publishSessionTurnMutationUpdate.
                sessionAudienceReceivesUpdate: true,
            })
            : [];
        const rollbackEligibleTurnStarts = updatesRollbackFacet
            ? await loadSessionRollbackEligibleTurnStartsInTx(tx, params.turnMutation.sessionId)
            : undefined;

        return createSessionTurnAppliedResult({
            mutation: params.turnMutation,
            turn: appliedTurn,
            receipt,
            latestTurnStatusObservedAt: toObservedAtNumber(statusObservedAt),
            ...(!shouldMaterialize ? { state: materializedSessionTurnState(session) }
                : keepsStoppedRefusal ? { state: {
                    latestTurnId: targetTurnId,
                    latestTurnStatus: sessionTurnRowStatus(appliedTurn),
                    latestTurnStatusObservedAt: toObservedAtNumber(statusObservedAt),
                    lastRuntimeIssue: null,
                } } : {}),
            ...(shouldMaterialize && appliedTurn.status === "in_progress"
                && (params.turnMutation.action === "begin" || params.turnMutation.action === "touch_active")
                && params.turnMutation.currentAuthorityInputId
                ? { latestTurnAuthorityInput: { turnId: appliedTurn.turnId, localId: params.turnMutation.currentAuthorityInputId,
                    observedAt: params.turnMutation.observedAt } }
                : {}),
            recipientCursors,
            recipientProjection: publication,
            deliveryAccess: await readSessionDeliveryAccessInTx(tx, { sessionId: params.turnMutation.sessionId,
                recipientAccountIds: recipientCursors.map(cursor => cursor.accountId), known: access.deliveryAccess }),
            ...(rollbackEligibleTurnStarts !== undefined ? { rollbackEligibleTurnStarts } : {}),
        });
}

function prepareTurnLifecyclePoolSelections(
    mutation: SessionTurnMutationV1, transport: SessionLifecyclePoolTransport,
) {
    return prepareSessionLifecyclePoolSelections({
        sessionId: mutation.sessionId,
        event: mutation.action === 'begin' ? 'parentTurnStarted'
            : mutation.action === 'fail' ? 'parentTurnFailed'
            : mutation.action === 'cancel' || mutation.action === 'end_session'
                ? 'parentTurnCancelled' : 'parentTurnCompleted',
        transport,
    });
}

async function applySessionTurnMutationWithOwnerAccess(params: {
    actorUserId: string;
    turnMutation: SessionTurnMutationV1;
    authentication: SessionAccessAuthentication;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
    poolTransport?: SessionLifecyclePoolTransport;
}): Promise<ApplySessionTurnMutationResult> {
    const hasLifecycleOccurrence = producesAutomationSessionLifecycleOccurrence(params.turnMutation.action);
    const preflightAccess = params.poolTransport && hasLifecycleOccurrence
        ? await inReadSnapshot(tx => resolveSessionAccessForOperation(tx, {
            accountId: params.actorUserId, sessionId: params.turnMutation.sessionId,
            capability: 'submitAgentInput', authentication: params.authentication,
        })) : null;
    const admittedAccess = preflightAccess?.status === 'allowed' ? preflightAccess.access : undefined;
    const presetPoolSelections = params.poolTransport && hasLifecycleOccurrence && admittedAccess
        ? await prepareTurnLifecyclePoolSelections(params.turnMutation, params.poolTransport) : undefined;
    const operation = async () => await inTx(
        async (tx) => await applySessionTurnMutationWithOwnerAccessInTx({
            tx,
            ...params,
            presetPoolSelections,
            admittedAccess,
            markParticipants: true,
            principal: { kind: "credential", authentication: params.authentication },
        }),
    );
    // Failure, cancellation, and end-of-session settle lifecycle occurrences
    // exactly like completion, so they need the same occurrence-uniqueness
    // restart. Only this caller owns its transaction; the composed in-caller
    // form cannot restart someone else's transaction and is excluded.
    return producesAutomationSessionLifecycleOccurrence(params.turnMutation.action)
        ? await rejoinAutomationOccurrenceInsertRace(operation)
        : await operation();
}

/** Settle a current refused turn for a Stop already admitted by the Session RPC owner. */
export async function applyUndeliveredSessionTurnStop(params: Readonly<{
    sessionId: string;
    ownerAccountId: string;
    mutationId: string;
    observedAt: number;
}>): Promise<ApplySessionTurnMutationResult | null> {
    return await rejoinAutomationOccurrenceInsertRace(() => inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId], [], { includeLifecyclePublications: true });
        const session = await tx.session.findUnique({
            where: { id: params.sessionId },
            select: { latestTurnId: true, latestTurnStatus: true, lastRuntimeIssue: true },
        });
        if (session?.latestTurnStatus !== "failed" || !session.latestTurnId
            || !isSessionStopEligibleRefusal(parseStoredRuntimeIssue(session.lastRuntimeIssue))) return null;
        return await applySessionTurnMutationWithOwnerAccessInTx({
            tx,
            actorUserId: params.ownerAccountId,
            turnMutation: { v: 1, sessionId: params.sessionId, turnId: session.latestTurnId,
                mutationId: params.mutationId, observedAt: params.observedAt, action: "cancel", reason: "explicit_stop" },
            markParticipants: true,
            principal: { kind: "session_owner_runtime" },
        });
    }));
}

/** Home's admitted Archive changes lifecycle through the same receipt/turn/projection owner. */
export async function applySessionArchiveWaitingTurnsInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    ownerAccountId: string;
    archivedAt: Date;
}>): Promise<void> {
    const turns = await params.tx.sessionTurn.findMany({
        where: { sessionId: params.sessionId, status: 'waiting' },
        select: { turnId: true },
    });
    for (const { turnId } of turns) {
        const result = await applySessionTurnMutationWithOwnerAccessInTx({
            tx: params.tx,
            actorUserId: params.ownerAccountId,
            turnMutation: {
                v: 1, sessionId: params.sessionId, turnId,
                mutationId: `home-archive:${createHash('sha256').update(JSON.stringify([
                    params.sessionId, params.archivedAt.getTime(), turnId,
                ])).digest('hex')}`,
                observedAt: params.archivedAt.getTime(), action: 'cancel', reason: 'session_archived',
            },
            archiveWaitingTurn: true,
            markParticipants: false,
            principal: { kind: 'session_owner_runtime' },
        });
        if (!result.ok) throw new Error(`Archive Turn settlement failed: ${result.error}`);
    }
}

export async function applyLatestSessionTurnEndInTx(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    sessionId: string;
    mutationId: string;
    observedAt: number;
    machineDeleted?: true;
    publisherDisconnected?: true;
    preserveAcceptedCloudTurn?: true;
    presetPoolSelections?: SessionLifecyclePoolSelections;
    admittedAccess?: EffectiveSessionAccess;
}>): Promise<ApplySessionTurnMutationResult | null> {
    const session = await params.tx.session.findUnique({
        where: { id: params.sessionId },
        select: { latestTurnId: true, latestTurnStatus: true, latestTurnStatusObservedAt: true },
    });
    if (!session?.latestTurnId) return null;

    const end = {
        v: 1,
        sessionId: params.sessionId,
        mutationId: params.mutationId,
        turnId: session.latestTurnId,
        observedAt: params.machineDeleted
            ? Math.max(params.observedAt, Number(session.latestTurnStatusObservedAt ?? 0))
            : params.observedAt,
    };
    const result = await applySessionTurnMutationWithOwnerAccessInTx({
        tx: params.tx,
        actorUserId: params.actorUserId,
        turnMutation: params.machineDeleted && session.latestTurnStatus === "waiting"
            ? SessionTurnMutationV1Schema.parse({ ...end, action: "cancel", reason: "explicit_stop" })
            : ExactSessionTurnEndMutationV1Schema.parse({ ...end, action: "end_session",
                ...(params.publisherDisconnected ? { publisherDisconnected: true } : {}),
            }),
        markParticipants: false,
        principal: { kind: "session_owner_runtime" },
        presetPoolSelections: params.presetPoolSelections,
        admittedAccess: params.admittedAccess,
        preserveAcceptedCloudTurn: params.preserveAcceptedCloudTurn,
    });
    if ("resolveResult" in result) {
        throw new Error("Turn settlement without participant publication returned deferred cursors");
    }
    return result;
}

type HomeTurnRequester = Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
}>;

export async function applySessionTurnMutation(params: {
    mutation: unknown;
    runtimeComposition?: SubmitSessionActivityRemoteAlertsParams["runtimeComposition"];
} & (
    | {
        actorUserId: string;
        authentication: SessionAccessAuthentication;
        poolTransport?: SessionLifecyclePoolTransport;
        homePublisher?: never;
        homeTurnRequester?: never;
    }
    | {
        homePublisher: HomeSessionPublisherAuthority;
        homeTurnRequester?: HomeTurnRequester;
        actorUserId?: never;
        authentication?: never;
        poolTransport?: SessionLifecyclePoolTransport;
    }
)): Promise<ApplySessionTurnMutationResult> {
    const actorUserId = params.homePublisher?.accountId
        ?? (typeof params.actorUserId === "string" ? params.actorUserId : "");
    const mutation = SessionTurnMutationV1Schema.safeParse(params.mutation);
    if (!actorUserId || !mutation.success) {
        return { ok: false, error: "invalid-params" };
    }
    const turnMutation = mutation.data;

    const apply = async () => {
        if (params.homePublisher) {
            const authority = params.homePublisher;
            const hasLifecycleOccurrence = producesAutomationSessionLifecycleOccurrence(turnMutation.action);
            const presetPoolSelections = params.poolTransport && hasLifecycleOccurrence
                && await inReadSnapshot(tx => readExactCurrentPublisherSessionInTx(
                    tx, authority, actorUserId, turnMutation.sessionId, undefined, { admittedWork: true },
                ))
                ? await prepareTurnLifecyclePoolSelections(turnMutation, params.poolTransport)
                : undefined;
            const operation = () => inTx(tx => applySessionTurnMutationWithOwnerAccessInTx({
                tx,
                actorUserId,
                turnMutation,
                presetPoolSelections,
                markParticipants: true,
                principal: { kind: "home_publisher", authority, turnRequester: params.homeTurnRequester },
                runtimeComposition: params.runtimeComposition,
            }));
            return hasLifecycleOccurrence
                ? rejoinAutomationOccurrenceInsertRace(operation)
                : operation();
        }
        return applySessionTurnMutationWithOwnerAccess({
            actorUserId,
            turnMutation,
            authentication: params.authentication,
            ...(params.runtimeComposition ? { runtimeComposition: params.runtimeComposition } : {}),
            ...(params.poolTransport ? { poolTransport: params.poolTransport } : {}),
        });
    };
    try {
        return await apply();
    } catch (error) {
        if (error instanceof InvalidSessionTurnCompletionAnchorError) {
            return { ok: false, error: "invalid-params" };
        }
        if (error instanceof SessionTurnTeamCredentialBindingCurrentnessError) {
            return projectTurnBindingRefusal(error);
        }
        if (error instanceof SessionTurnConcurrentRunLimitError) {
            return {
                ok: false,
                error: "invalid-params",
                code: error.code,
                ...(error.limit !== undefined ? { limit: error.limit } : {}),
                ...(error.current !== undefined ? { current: error.current } : {}),
            };
        }
        if (isDuplicateSessionTurnMutationRace(error)) {
            try {
                return await apply();
            } catch (retryError) {
                if (retryError instanceof SessionTurnTeamCredentialBindingCurrentnessError) {
                    return projectTurnBindingRefusal(retryError);
                }
                return { ok: false, error: "internal" };
            }
        }
        return { ok: false, error: "internal" };
    }
}

export type ApplySessionReadCursorOperationResult = ApplyViewerReadCursorOperationResult;

/** Released route/socket entry point; viewer storage and admission have one owner. */
export async function applySessionReadCursorOperation(params: {
    actorUserId: string;
    sessionId: string;
    operation: SessionReadCursorOperation;
    authentication: SessionAccessAuthentication;
}): Promise<ApplySessionReadCursorOperationResult> {
    return applyViewerReadCursorOperation({
        accountId: params.actorUserId,
        sessionId: params.sessionId,
        operation: params.operation,
        authentication: params.authentication,
    });
}

export type UpdateSessionReadCursorResult = ApplySessionReadCursorOperationResult;

export async function updateSessionReadCursor(params: {
    actorUserId: string;
    sessionId: string;
    lastViewedSessionSeq: number;
    authentication: SessionAccessAuthentication;
}): Promise<UpdateSessionReadCursorResult> {
    return applySessionReadCursorOperation({
        actorUserId: params.actorUserId,
        sessionId: params.sessionId,
        operation: { kind: "advance", lastViewedSessionSeq: params.lastViewedSessionSeq },
        authentication: params.authentication,
    });
}

export type PatchSessionResult =
    | {
        ok: true;
        recipientCursors: RecipientCursor[];
        currentView?: SessionCurrentViewPublicationSourceV1;
        metadata?: { version: number; value: string | null };
        agentState?: { version: number; value: string | null };
      }
    | {
        ok: false;
        error: "invalid-params" | "forbidden" | "session-not-found" | "session_active" | "session_archived" | "version-mismatch" | "metadata_privacy_upgrade_required" | "internal";
        current?: {
            metadata?: { version: number; value: string | null };
            agentState?: { version: number; value: string | null };
        };
      };

/**
 * Opt-in row precondition for a metadata write whose operation is meaningless on
 * an archived Session.
 *
 * Archive is user intent, and ordinary metadata writers — `setSessionModel`, the
 * Action executor, the patch route — are deliberately still allowed on an
 * archived row. So this is a per-call CAS precondition rather than a property of
 * the `inactive_model_intent` expectation those writers share. It exists because
 * a caller that pre-reads `archivedAt` cannot close the window between that read
 * and its write: the archive route updates the same inactive row with no version
 * of its own, so without the predicate both operations commit and unarchiving
 * later reveals a change the user never saw happen.
 *
 * It is deliberately NOT part of the wire input: the patch route spreads a
 * client body into the tuple owner, and no client may select this precondition.
 */
export type SessionMetadataWritePreconditionsV1 = Readonly<{
    /** Candidate sealed publication carried by the grant route. */
    directModelPublication?: Readonly<{ proof: string; grant: MachineSessionSecretGrantV1 }>;
    requireUnarchivedSession?: boolean;
    /** Internal authority from Home's active publisher, distinct from a Machine wire precondition. */
    homePublisher?: HomeSessionPublisherAuthority;
    /**
     * An owner-mode write from a Session-key holder that is not the owner (a
     * restricted Session process): the owner metadata envelope and the owner
     * display leaf must stay exactly as stored, so only Session-key leaves change.
     */
    requireUnchangedOwnerLeaves?: boolean;
}>;

function isExactInactiveModelIntentExpectation(
    value: unknown,
): value is SessionMetadataInactiveModelIntentExpectationV1 {
    return typeof value === "object"
        && value !== null
        && !Array.isArray(value)
        && Object.keys(value).length === 1
        && (value as { kind?: unknown }).kind === "inactive_model_intent";
}

export async function patchSession(params: {
    actorUserId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    usageTimingV1?: UsageSessionTimingV1;
    metadata?: { ciphertext: string; expectedVersion: number };
    agentState?: { ciphertext: string | null; expectedVersion: number };
    sessionExpectation?: SessionMetadataInactiveModelIntentExpectationV1;
    publishCurrentView?: true;
}): Promise<PatchSessionResult> {
    try {
        return await inTx(async (tx): Promise<SessionWriteInTxResult<PatchSessionResult>> => {
            const operationAccess = await resolveSessionAccessForOperation(tx, {
                accountId: params.actorUserId,
                sessionId: params.sessionId,
                authentication: params.authentication,
            });
            if (operationAccess.status !== "allowed" || operationAccess.access.level !== "owner") {
                return { ok: false, error: "forbidden" };
            }
            return await patchSessionAfterAdmissionInTx(tx, params, undefined, operationAccess.access);
        });
    } catch {
        return { ok: false, error: "internal" };
    }
}

/**
 * Transaction-local layout-zero metadata/AgentState CAS core. `patchSession`
 * wraps it in its own transaction; the Agent-transition current-view commit
 * reuses it so the metadata write and the runtime-projection clears land in ONE
 * transaction. There is no second layout-zero CAS, inactive predicate, or
 * currentness check.
 */
export async function patchSessionInTx(tx: Tx, params: {
    actorUserId: string;
    sessionId: string;
    usageTimingV1?: UsageSessionTimingV1;
    metadata?: { ciphertext: string; expectedVersion: number };
    agentState?: { ciphertext: string | null; expectedVersion: number };
    sessionExpectation?: SessionMetadataInactiveModelIntentExpectationV1;
    publishCurrentView?: true;
}, preconditions?: SessionMetadataWritePreconditionsV1): Promise<SessionWriteInTxResult<PatchSessionResult>> {
    return patchSessionAfterAdmissionInTx(tx, params, preconditions);
}

async function patchSessionAfterAdmissionInTx(
    tx: Tx,
    params: Parameters<typeof patchSessionInTx>[1],
    preconditions?: SessionMetadataWritePreconditionsV1,
    admittedAccess?: EffectiveSessionAccess,
): Promise<SessionWriteInTxResult<PatchSessionResult>> {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const metadata = params.metadata;
    const agentState = params.agentState;
    const sessionExpectation = params.sessionExpectation;

    if (!sessionId || !actorUserId) {
        return { ok: false, error: "invalid-params" };
    }
    if (!metadata && !agentState) {
        return { ok: false, error: "invalid-params" };
    }
    if (metadata && (typeof metadata.ciphertext !== "string" || typeof metadata.expectedVersion !== "number")) {
        return { ok: false, error: "invalid-params" };
    }
    if (agentState && (typeof agentState.expectedVersion !== "number" || (typeof agentState.ciphertext !== "string" && agentState.ciphertext !== null))) {
        return { ok: false, error: "invalid-params" };
    }
    if (
        sessionExpectation !== undefined
        && (
            !metadata
            || !isExactInactiveModelIntentExpectation(sessionExpectation)
        )
    ) {
        return { ok: false, error: "invalid-params" };
    }

    const access = await loadSessionMutationContextInTx(tx, {
        actorUserId,
        sessionId,
        kind: "owner",
        admittedAccess,
    });
    if (!access.ok) {
        return { ok: false, error: access.error };
    }

    const written = await writeLegacySessionTupleInTx(tx, {
        sessionId, metadata, agentState, usageTimingV1: params.usageTimingV1,
        requireInactiveSession: sessionExpectation !== undefined,
        requireUnarchivedSession: preconditions?.requireUnarchivedSession,
    });
    if (!written.ok) return { ...written, ...(written.current ? { current: {
        ...(metadata ? { metadata: written.current.metadata } : {}),
        ...(agentState ? { agentState: written.current.agentState } : {}),
    } } : {}) };
    const legacyOwner = { kind: 'legacy_v0', sessionOwnerId: access.sessionOwnerId } as const;
    const currentView: SessionCurrentViewPublicationSourceV1 | undefined = !params.publishCurrentView ? undefined
        : written.metadataChanged ? {
            ...legacyOwner,
            metadata: written.metadata,
            ...(written.agentStateChanged ? { agentState: written.agentState } : {}),
        }
        : written.agentStateChanged ? { ...legacyOwner, agentState: written.agentState } : undefined;
    const recipientCursors = written.didWrite ? await markSessionProjectionRecipientsChanged({
        tx, sessionId, recipientAccountIds: access.recipientAccountIds,
        ...(currentView ? { currentViewPublication: currentView } : {}),
        followSourceChanged: written.agentStateChanged,
        usageAccountingChanged: false,
        ...(written.metadataChanged ? {} : { memoryInputsChanged: false as const }),
        hint: {
            ...(written.metadataChanged ? { metadataVersion: written.metadata.version } : {}),
            ...(written.agentStateChanged ? { agentStateVersion: written.agentState.version } : {}),
        },
    }) : [];
    return sessionRecipientPublicationResult({
        ok: true, recipientCursors,
        ...(currentView ? { currentView } : {}),
        ...(metadata ? { metadata: written.metadata } : {}),
        ...(agentState ? { agentState: written.agentState } : {}),
    });
}

export type UpdateSessionMetadataEnvelopeTupleInput =
    | (SessionMetadataOwnerMigrationPatchV1 & Readonly<{
        actorUserId: string;
        sessionId: string;
      }>)
    | (SessionMetadataOwnerPatchV1 & Readonly<{
        actorUserId: string;
        sessionId: string;
      }>)
    | (SessionMetadataInactiveModelIntentOwnerPatchV1 & Readonly<{
        actorUserId: string;
        sessionId: string;
      }>)
    | (SessionTeamCredentialBindingMetadataPatchV1 & Readonly<{
        actorUserId: string;
        sessionId: string;
        authentication: SessionAccessAuthentication;
      }>)
    | Readonly<{
        mode: "shared_editor";
        actorUserId: string;
        sessionId: string;
        authentication: SessionAccessAuthentication;
        metadataLayoutVersion: typeof SESSION_METADATA_LAYOUT_VERSION_V1;
        usageTimingV1?: UsageSessionTimingV1;
        mutationIntent?: "rename_session";
        sharedActionConfirmationSummaryV1?: SessionMetadataOwnerPatchV1['sharedActionConfirmationSummaryV1'];
        sharedMetadata: Readonly<{ ciphertext: string; expectedVersion: number }>;
        displayProjectionV1?: Omit<SessionDisplayProjectionV1, 'owner'> | null;
      }>;

export type UpdateSessionMetadataEnvelopeTupleResult =
    | Readonly<{
        ok: true;
        recipientCursors: RecipientCursor[];
        sessionOwnerId: string;
        ownerAccountMode: "plain" | "e2ee";
        sessionPlacement?: SessionCurrentViewStoredPlacement;
        metadataLayoutVersion: typeof SESSION_METADATA_LAYOUT_VERSION_V1;
        sharedMetadata: Readonly<{ version: number; value: string }>;
        agentStateVersion: number;
        ownerMetadata: Readonly<{ value: string }>;
        agentState: Readonly<{ version: number; value: string | null }>;
        /** Present only when this owner patch admitted a Project classification; null is "no Project". */
        projectKey?: string | null;
        workspaceId?: string | null;
        botPausedAt?: number | null;
        runtimeProjection?: SessionCurrentViewPublicationSourceV1['runtimeProjection'];
        /** Which private parts this commit changed; absent on an exact retry, which publishes nothing. */
        changed?: SessionCurrentViewPublicationSourceV1['changed'];
      }>
    | Readonly<{
        ok: false;
        error:
            | "invalid-params"
            | "forbidden"
            | "session_access_authentication_required"
            | "session_access_authentication_unavailable"
            | "team_seat_required"
            | "session-not-found"
            | "session_active"
            | "session_archived"
            | "version-mismatch"
            | "metadata_privacy_upgrade_required"
            | "publisher-superseded"
            | "session_team_credential_binding_rejected"
            | "internal";
        reason?: SessionTeamCredentialBindingRejectionV1;
        current?: Readonly<{
            metadataLayoutVersion: number;
            sharedMetadata: Readonly<{ version: number; value: string }>;
            ownerMetadata?: Readonly<{ value: string }>;
            agentState?: Readonly<{ version: number; value: string | null }>;
        }>;
      }>;

/** The current-view publication source for a committed tuple; the route and the restricted socket publish it alike. */
export function toEnvelopeTupleCurrentViewSource(
    committed: Extract<UpdateSessionMetadataEnvelopeTupleResult, { ok: true }>,
): SessionCurrentViewPublicationSourceV1 {
    return {
        kind: "envelope_tuple_v1",
        sessionOwnerId: committed.sessionOwnerId,
        ownerAccountMode: committed.ownerAccountMode,
        ...(committed.sessionPlacement ? { sessionPlacement: committed.sessionPlacement } : {}),
        sharedMetadata: committed.sharedMetadata,
        ownerMetadata: committed.ownerMetadata,
        agentState: committed.agentState,
        runtimeProjection: committed.runtimeProjection,
        ...(committed.changed ? { changed: committed.changed } : {}),
        ...(committed.projectKey !== undefined ? { projectKey: committed.projectKey } : {}),
        ...(committed.workspaceId !== undefined ? { workspaceId: committed.workspaceId } : {}),
        ...(committed.botPausedAt !== undefined ? { botPausedAt: committed.botPausedAt } : {}),
    };
}

class SessionTeamCredentialBindingMutationError extends Error {
    constructor(readonly reason: SessionTeamCredentialBindingRejectionV1) {
        super(reason);
        this.name = "SessionTeamCredentialBindingMutationError";
    }
}

type ActiveSessionMetadataEnvelopeTupleInput = Exclude<
    UpdateSessionMetadataEnvelopeTupleInput,
    Readonly<{ mode: "owner_migration" }>
>;

type StoredSessionMetadataEnvelopeTuple = Readonly<{
    active: boolean;
    displayProjectionV1: string | null;
    metadataLayoutVersion: number;
    metadataVersion: number;
    metadata: string;
    ownerMetadata: string | null;
    usageTimingV1?: unknown;
    agentStateVersion: number;
    agentState: string | null;
}>;

export function doesStoredSessionDisplayMatchTupleWrite(
    current: string | null,
    requested: SessionDisplayProjectionV1 | null | undefined,
    sharedEditor: boolean,
): boolean {
    if (requested == null) return current === null;
    if (current === null) return false;
    const parsed = SessionDisplayProjectionV1Schema.safeParse(parseJsonValue(current));
    if (!parsed.success) return false;
    const { owner: _owner, ...shared } = parsed.data;
    return isDeepStrictEqual(sharedEditor ? shared : parsed.data, JSON.parse(JSON.stringify(requested)));
}

/** The stored owner display leaf, or null when the row has none. */
function readStoredSessionOwnerDisplayLeaf(stored: string | null): unknown {
    if (stored === null) return null;
    const parsed = SessionDisplayProjectionV1Schema.safeParse(parseJsonValue(stored));
    return parsed.success ? parsed.data.owner ?? null : null;
}

function isExactMetadataEnvelopeTupleRetry(
    current: StoredSessionMetadataEnvelopeTuple & Readonly<{ projectKey: string | null; workspaceId: string | null; projectKeyNone: boolean; botPausedAt: bigint | null }>,
    params: ActiveSessionMetadataEnvelopeTupleInput,
): boolean {
    if (
        current.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1
        || current.metadataVersion !== params.sharedMetadata.expectedVersion + 1
        || current.metadata !== params.sharedMetadata.ciphertext
        || !doesStoredSessionDisplayMatchTupleWrite(current.displayProjectionV1, params.displayProjectionV1, params.mode === 'shared_editor')
        || (params.mode === "owner" && params.botPausedAt !== undefined
            && (current.botPausedAt === null ? null : Number(current.botPausedAt)) !== params.botPausedAt)
        || (params.mode === "owner" && params.projectKey !== undefined
            && (current.projectKey !== params.projectKey || current.projectKeyNone !== (params.projectKey === null)))
        || (params.mode === "owner" && params.workspaceId !== undefined && current.workspaceId !== params.workspaceId)
    ) {
        return false;
    }
    if (params.mode === "shared_editor") return true;
    return current.ownerMetadata ===
            JSON.stringify(params.ownerMetadata)
        && (current.agentStateVersion === params.agentState.expectedVersion
            || current.agentStateVersion === params.agentState.expectedVersion + 1)
        && current.agentState === params.agentState.ciphertext;
}

function isExactOwnerMigrationRetry(
    current: StoredSessionMetadataEnvelopeTuple,
    params: SessionMetadataOwnerMigrationPatchV1,
    target: Readonly<{
        sharedMetadata: string;
        ownerMetadata: string;
        agentState: string | null;
        displayProjectionV1: string | null;
    }>,
): boolean {
    return (
        current.metadataLayoutVersion
            === SESSION_METADATA_LAYOUT_VERSION_V1
        && current.metadataVersion
            === params.source.metadata.version + 1
        && current.metadata === target.sharedMetadata
        && current.ownerMetadata === target.ownerMetadata
        && current.agentStateVersion
            === params.source.agentState.version + 1
        && current.agentState === target.agentState
        && current.displayProjectionV1 === target.displayProjectionV1
    );
}

function toOwnerMigrationSuccess(
    current: StoredSessionMetadataEnvelopeTuple,
    recipientCursors: SessionRecipientPublication[],
    sessionOwnerId: string,
    ownerAccountMode: "plain" | "e2ee",
    runtimeProjection?: SessionCurrentViewPublicationSourceV1['runtimeProjection'],
): SessionRecipientPublicationResult<Extract<UpdateSessionMetadataEnvelopeTupleResult, { ok: true }>> {
    return sessionRecipientPublicationResult({
        ok: true,
        recipientCursors,
        sessionOwnerId,
        ownerAccountMode,
        ...(runtimeProjection ? { runtimeProjection } : {}),
        metadataLayoutVersion:
            SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: {
            version: current.metadataVersion,
            value: current.metadata,
        },
        agentStateVersion: current.agentStateVersion,
        ownerMetadata: { value: current.ownerMetadata! },
        agentState: {
            version: current.agentStateVersion,
            value: current.agentState,
        },
    });
}

function toOwnerMigrationConflict(
    current: StoredSessionMetadataEnvelopeTuple,
): UpdateSessionMetadataEnvelopeTupleResult {
    return {
        ok: false,
        error:
            current.metadataLayoutVersion
                === SESSION_METADATA_LAYOUT_VERSION_V1
                ? "version-mismatch"
                : "metadata_privacy_upgrade_required",
        current: {
            metadataLayoutVersion:
                current.metadataLayoutVersion,
            sharedMetadata: {
                version: current.metadataVersion,
                value: current.metadata,
            },
            ...(typeof current.ownerMetadata === "string"
                ? {
                    ownerMetadata: {
                        value: current.ownerMetadata,
                    },
                }
                : {}),
            agentState: {
                version: current.agentStateVersion,
                value: current.agentState,
            },
        },
    };
}

function toMetadataEnvelopeTupleSuccess(
    current: StoredSessionMetadataEnvelopeTuple,
    params: ActiveSessionMetadataEnvelopeTupleInput,
    recipientCursors: SessionRecipientPublication[],
    sessionOwnerId: string,
    ownerAccountMode: "plain" | "e2ee",
    runtimeProjection?: SessionCurrentViewPublicationSourceV1['runtimeProjection'],
    changed?: SessionCurrentViewPublicationSourceV1['changed'],
    sessionPlacement?: SessionCurrentViewStoredPlacement,
): SessionRecipientPublicationResult<Extract<UpdateSessionMetadataEnvelopeTupleResult, { ok: true }>> {
    return sessionRecipientPublicationResult({
        ok: true,
        recipientCursors,
        sessionOwnerId,
        ownerAccountMode,
        ...(sessionPlacement ? { sessionPlacement } : {}),
        ...(runtimeProjection ? { runtimeProjection } : {}),
        ...(changed ? { changed } : {}),
        ...(params.mode === "owner" && params.projectKey !== undefined
            ? { projectKey: params.projectKey }
            : {}),
        ...(params.mode === "owner" && params.workspaceId !== undefined
            ? { workspaceId: params.workspaceId }
            : {}),
        ...(params.mode === "owner" && params.botPausedAt !== undefined
            ? { botPausedAt: params.botPausedAt }
            : {}),
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: {
            version: current.metadataVersion,
            value: current.metadata,
        },
        agentStateVersion: current.agentStateVersion,
        ownerMetadata: { value: current.ownerMetadata! },
        agentState: {
            version: current.agentStateVersion,
            value: current.agentState,
        },
    });
}

function toMetadataEnvelopeTupleVersionMismatch(
    current: StoredSessionMetadataEnvelopeTuple,
    params: ActiveSessionMetadataEnvelopeTupleInput,
): UpdateSessionMetadataEnvelopeTupleResult {
    return {
        ok: false,
        error: "version-mismatch",
        current: {
            metadataLayoutVersion: current.metadataLayoutVersion,
            sharedMetadata: {
                version: current.metadataVersion,
                value: current.metadata,
            },
            ...(params.mode !== "shared_editor"
                ? {
                    ...(typeof current.ownerMetadata === "string"
                        ? { ownerMetadata: { value: current.ownerMetadata } }
                        : {}),
                    agentState: {
                        version: current.agentStateVersion,
                        value: current.agentState,
                    },
                }
                : {}),
        },
    };
}

function parseSessionMetadataEnvelopeTupleInput(
    params: UpdateSessionMetadataEnvelopeTupleInput & Readonly<{ authentication?: SessionAccessAuthentication }>,
): UpdateSessionMetadataEnvelopeTupleInput | null {
    // Actor identity and authentication are server context. Keep every other
    // field so the canonical strict mutation schema can reject unknown input.
    const { actorUserId, sessionId, authentication: _authentication, ...patch } = params;
    if (typeof actorUserId !== "string" || actorUserId.length === 0
        || typeof sessionId !== "string" || sessionId.length === 0) return null;
    const parsed = patch.mode === "owner_team_credential_binding"
        ? SessionTeamCredentialBindingMetadataPatchV1Schema.safeParse(patch)
        : patch.mode === "owner_inactive_model_intent"
            ? SessionMetadataInactiveModelIntentOwnerPatchV1Schema.safeParse(patch)
            : SessionMetadataTuplePatchV1Schema.safeParse(patch);
    if (!parsed.success) return null;
    if (parsed.data.mode === "shared_editor" || parsed.data.mode === "owner_team_credential_binding") {
        return params.mode === "shared_editor" || params.mode === "owner_team_credential_binding"
            ? { actorUserId, sessionId, ...parsed.data, authentication: params.authentication }
            : null;
    }
    return { actorUserId, sessionId, ...parsed.data,
        // Source witnesses retain their exact caller value; target serialization
        // consumes the canonical parsed projection instead of reparsing it later.
        ...('expectedOwnerMetadata' in params ? { expectedOwnerMetadata: params.expectedOwnerMetadata } : {}),
        ...(_authentication ? { authentication: _authentication } : {}) };
}

function parseJsonValue(value: string): unknown | typeof JSON_PARSE_FAILED {
    try {
        return JSON.parse(value);
    } catch {
        return JSON_PARSE_FAILED;
    }
}

function isValidLayoutOneSessionPayload(params: Readonly<{
    encryptionMode: string | null;
    sharedMetadata: string;
    agentState: string | null;
}>): boolean {
    if (params.encryptionMode !== "plain") return true;
    const sharedMetadata = parseJsonValue(params.sharedMetadata);
    if (
        sharedMetadata === JSON_PARSE_FAILED
        || !SessionSharedMetadataV1Schema.safeParse(sharedMetadata).success
    ) {
        return false;
    }
    if (params.agentState === null) return true;
    const agentState = parseJsonValue(params.agentState);
    return agentState !== JSON_PARSE_FAILED
        && typeof agentState === "object"
        && agentState !== null
        && !Array.isArray(agentState);
}

function validatePlainOwnerMigrationProjection(
    params: SessionMetadataOwnerMigrationPatchV1,
): Readonly<{
    ownerMetadata: string;
    sharedMetadata: string;
    agentState: string | null;
}> | null {
    if (
        params.expectedAccountEncryptionMode !== "plain"
        || !validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
            accountMode: "plain",
            envelope: params.target.ownerMetadata,
        }).ok
    ) {
        return null;
    }
    const legacyMetadata = parseJsonValue(
        params.source.metadata.ciphertext,
    );
    const legacyAgentState =
        params.source.agentState.ciphertext === null
            ? null
            : parseJsonValue(params.source.agentState.ciphertext);
    if (
        legacyMetadata === JSON_PARSE_FAILED
        || legacyAgentState === JSON_PARSE_FAILED
    ) {
        return null;
    }
    const ownerProjection = createSessionOwnerMetadataV1({
        metadata: legacyMetadata,
    }, 'stored');
    if (!ownerProjection.ok) return null;
    const canonicalOwnerEnvelope =
        createPlainSessionOwnerMetadataEnvelopeV1(
            ownerProjection.ownerMetadata,
        );
    const canonicalSharedMetadata = projectSessionSharedMetadataV1({
        metadata: legacyMetadata,
        agentState: legacyAgentState ?? undefined,
        sourceMetadataLayoutVersion: 0,
    });
    const targetSharedMetadata = parseJsonValue(
        params.target.sharedMetadata.ciphertext,
    );
    const targetAgentState =
        params.target.agentState.ciphertext === null
            ? null
            : parseJsonValue(params.target.agentState.ciphertext);
    if (
        targetSharedMetadata === JSON_PARSE_FAILED
        || targetAgentState === JSON_PARSE_FAILED
        || !isDeepStrictEqual(
            canonicalOwnerEnvelope,
            params.target.ownerMetadata,
        )
        || !isDeepStrictEqual(
            canonicalSharedMetadata,
            targetSharedMetadata,
        )
        || !isDeepStrictEqual(legacyAgentState, targetAgentState)
    ) {
        return null;
    }
    return {
        ownerMetadata:
            JSON.stringify(canonicalOwnerEnvelope),
        sharedMetadata: JSON.stringify(canonicalSharedMetadata),
        agentState:
            targetAgentState === null
                ? null
                : JSON.stringify(targetAgentState),
    };
}

function sessionMetadataTupleRequestOccurrences(
    params: UpdateSessionMetadataEnvelopeTupleInput,
): readonly SessionUserActionRequiredOccurrenceV1[] {
    return params.mode === 'owner' || params.mode === 'owner_migration'
        ? params.activitySummaryV1?.newUserActionRequiredOccurrences ?? [] : [];
}

/**
 * Canonical Session-row/CAS owner for the CPX-R26 safe/private envelope tuple.
 * The owner-migration wire remains strict, and layout-one owner and
 * shared-editor writes use this same Account-current tuple/CAS path. Legacy
 * layout-zero writers are fenced once layout one exists. Shared editors cannot
 * observe or mutate owner metadata or full Agent state.
 */
export async function updateSessionMetadataEnvelopeTupleInTx(
    tx: Tx,
    params: UpdateSessionMetadataEnvelopeTupleInput,
    preconditions?: SessionMetadataWritePreconditionsV1,
    publication?: Readonly<{ publishCurrentView: true }>,
    presetPoolSelections?: SessionLifecyclePoolSelections,
): Promise<SessionWriteInTxResult<UpdateSessionMetadataEnvelopeTupleResult>> {
    const admitted = parseSessionMetadataEnvelopeTupleInput(params);
    if (admitted === null) {
        return { ok: false, error: "invalid-params" };
    }
    params = admitted;

    // Transaction-composing callers admit their complete audience and lock
    // Session resources before entering the shared metadata mutation body.
    const consent = params.mode === "owner_team_credential_binding" ? params.teamVisibilityGrantConsent : undefined;
    if (consent) {
        await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId], [],
            { ...sessionAccessGrantMutationCursorLockOptions({ actorAccountId: params.actorUserId, sessionId: params.sessionId,
                subjects: [{ kind: "team", teamId: consent.teamId }],
            }), includeLifecyclePublications: true });
    } else {
        await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId], [params.actorUserId],
            { includeLifecyclePublications: params.mode === 'owner_team_credential_binding'
                || sessionMetadataTupleRequestOccurrences(params).length > 0 });
    }
    return updateSessionMetadataEnvelopeTupleAfterCursorFenceInTx(tx, params, preconditions, publication, presetPoolSelections);
}

async function updateSessionMetadataEnvelopeTupleAfterCursorFenceInTx(
    tx: Tx,
    params: UpdateSessionMetadataEnvelopeTupleInput,
    preconditions?: SessionMetadataWritePreconditionsV1,
    publication?: Readonly<{ publishCurrentView: true }>,
    presetPoolSelections?: SessionLifecyclePoolSelections,
    admittedAccess?: EffectiveSessionAccess,
): Promise<SessionWriteInTxResult<UpdateSessionMetadataEnvelopeTupleResult>> {
    const homePublisher = preconditions?.homePublisher;
    if (homePublisher && (params.mode !== "owner" || params.publisherPrecondition)) {
        return { ok: false, error: "invalid-params" };
    }
    // Publish the same normalized facts this tuple commits. Native requests use
    // this HTTP writer rather than the legacy update-state socket writer.
    const pendingSummary = normalizePendingRequestActivitySummary(
        params.mode === 'owner' || params.mode === 'owner_migration' ? params.activitySummaryV1 ?? {} : {},
    );
    const runtimeProjection = {
        ...pendingSummary,
        pendingRequestObservedAt: pendingSummary.pendingRequestObservedAt === undefined
            ? undefined : pendingSummary.pendingRequestObservedAt?.getTime() ?? null,
    };
    // Same metadata CAS, independent contribution: owner Agent-state refreshes
    // and shared-confirmation settlement cannot replace each other's counts.
    const sharedConfirmationSummary = "sharedActionConfirmationSummaryV1" in params && params.sharedActionConfirmationSummaryV1
        ? { pendingSharedActionConfirmationCount: params.sharedActionConfirmationSummaryV1.pendingPermissionRequestCount }
        : {};
    const pendingRequestCountsWereWritten = pendingSummary.pendingPermissionRequestCount !== undefined
        || pendingSummary.pendingUserActionRequestCount !== undefined
        || sharedConfirmationSummary.pendingSharedActionConfirmationCount !== undefined;

    if (params.mode !== "shared_editor") {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, params.actorUserId, "content");
    }

    const access = params.mode !== "shared_editor"
        ? await loadSessionOwnerMutationContextInTx(tx, { ...params,
            ...(admittedAccess ? { admittedAccess } : {}) })
        : params.mutationIntent === "rename_session"
            ? await loadSessionMutationContextPreservingAccessFailureInTx(tx, { ...params, kind: "capability", capability: "renameSession", preserveAccessFailure: true })
            : await loadSessionMutationContextPreservingAccessFailureInTx(tx, { ...params, kind: "capability", capability: "submitAgentInput", preserveAccessFailure: true });
    if (!access.ok) {
        return { ok: false, error: mapSharedEditorAccessFailure(access.error) };
    }

    const account = await tx.account.findUnique({
        where: { id: access.sessionOwnerId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            accountScopedWriteV2At: true,
        },
    });
    if (!account) {
        return { ok: false, error: "forbidden" };
    }
    const accountCurrentness =
        deriveAccountEncryptionCurrentnessFromRow(account);
    if (accountCurrentness.status !== "ready") {
        return { ok: false, error: "invalid-params" };
    }

    const accountMode = accountCurrentness.currentness.encryptionMode;
    const sessionPlacement = { encryptionMode: access.sessionEncryptionMode, runtimeMachineTarget: access.sessionState.runtimeMachineTarget };
    const ownerMetadataMode = resolveStoredSessionOwnerMetadataMode({ accountMode,
        session: { ...sessionPlacement, id: params.sessionId, accountId: access.sessionOwnerId } });

    const requestedDisplay = params.mode === 'owner_migration'
        ? params.target.displayProjectionV1 : params.displayProjectionV1;
    const displayVersion = params.mode === 'owner_migration'
        ? params.source.metadata.version + 1 : params.sharedMetadata.expectedVersion + 1;
    const displayAdmission = requestedDisplay == null ? null : validateSessionDisplayProjectionV1({
        projection: requestedDisplay,
        sessionMode: access.sessionEncryptionMode === 'plain' ? 'plain' : 'e2ee',
        accountMode: accountCurrentness.currentness.encryptionMode,
        metadataVersion: displayVersion,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
    });
    if ((displayAdmission !== null && !displayAdmission.ok)
        || (params.mode === 'shared_editor' && requestedDisplay != null && Object.hasOwn(requestedDisplay, 'owner'))) {
        return { ok: false, error: 'invalid-params' };
    }
    const admittedDisplay = displayAdmission?.ok ? displayAdmission.projection : null;

    if (params.mode === "owner_migration") {
        if (
            accountCurrentness.currentness.encryptionMode
                !== params.expectedAccountEncryptionMode
            || !validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
                accountMode:
                    accountCurrentness.currentness.encryptionMode,
                envelope: params.target.ownerMetadata,
            }).ok
            || (
                params.expectedAccountEncryptionMode === "e2ee"
                && (
                    accountCurrentness.currentness
                        .contentPublicKeyFingerprint
                    !==
                        params.expectedAccountContentPublicKeyFingerprint
                )
            )
        ) {
            return {
                ok: false,
                error: "metadata_privacy_upgrade_required",
            };
        }
        const plainProjection =
            params.expectedAccountEncryptionMode === "plain"
                ? validatePlainOwnerMigrationProjection(params)
                : null;
        if (
            params.expectedAccountEncryptionMode === "plain"
                ? plainProjection === null
                : !isValidLayoutOneSessionPayload({
                    encryptionMode: access.sessionEncryptionMode,
                    sharedMetadata:
                        params.target.sharedMetadata.ciphertext,
                    agentState: params.target.agentState.ciphertext,
                })
        ) {
            return { ok: false, error: "invalid-params" };
        }
        const nextSharedMetadata =
            plainProjection?.sharedMetadata
            ?? params.target.sharedMetadata.ciphertext;
        const nextOwnerMetadata =
            plainProjection?.ownerMetadata
            ?? JSON.stringify(
                params.target.ownerMetadata,
            );
        const nextAgentState =
            plainProjection?.agentState
            ?? params.target.agentState.ciphertext;
        const nextMetadataVersion =
            params.source.metadata.version + 1;
        const nextAgentStateVersion =
            params.source.agentState.version + 1;
        const target = {
            sharedMetadata: nextSharedMetadata,
            ownerMetadata: nextOwnerMetadata,
            agentState: nextAgentState,
            displayProjectionV1: admittedDisplay ? JSON.stringify(admittedDisplay) : null,
        };
        const current = await tx.session.findUnique({
            where: { id: params.sessionId },
            select: withSessionContentSelect({
                active: true,
                latestTurnId: true,
                latestTurnStatus: true,
                pendingPermissionRequestCount: true,
                pendingUserActionRequestCount: true,
                seq: true,
                displayProjectionV1: true,
                metadataLayoutVersion: true,
                metadataVersion: true,
                usageTimingV1: true,
                metadata: true,
                ownerMetadata: true,
                agentStateVersion: true,
                agentState: true,
            }),
        }).then(decodeSessionStoredContent);
        if (!current) return { ok: false, error: "session-not-found" };
        if (isExactOwnerMigrationRetry(current, params, target)) {
            return toOwnerMigrationSuccess(
                current,
                [],
                access.sessionOwnerId,
                accountCurrentness.currentness.encryptionMode,
            );
        }
        if (
            current.metadataLayoutVersion !== 0
            || current.ownerMetadata !== null
            || current.metadataVersion
                !== params.source.metadata.version
            || current.metadata
                !== params.source.metadata.ciphertext
            || current.agentStateVersion
                !== params.source.agentState.version
            || current.agentState
                !== params.source.agentState.ciphertext
        ) {
            return toOwnerMigrationConflict(current);
        }
        if (!areAccountScopedWritesAllowedForFencedRow(account, readSessionOwnerContentWrites(
            params.target.ownerMetadata, admittedDisplay?.owner,
        ))) return { ok: false, error: 'invalid-params' };
        const updated = await tx.session.updateMany({
            where: {
                id: params.sessionId,
                metadataLayoutVersion: 0,
                metadataVersion: params.source.metadata.version,
                ownerMetadata: null,
                agentStateVersion:
                    params.source.agentState.version,
                AND: [sessionStoredContentWhere({ metadata: params.source.metadata.ciphertext, agentState: params.source.agentState.ciphertext })],
            },
            data: encodeSessionStoredContent({
                metadataLayoutVersion:
                    SESSION_METADATA_LAYOUT_VERSION_V1,
                usageTimingV1: params.usageTimingV1 ?? { v: 1, metadata: null, agentState: null },
                metadata: nextSharedMetadata,
                metadataVersion: nextMetadataVersion,
                ownerMetadata: nextOwnerMetadata,
                displayProjectionV1: target.displayProjectionV1,
                agentState: nextAgentState,
                agentStateVersion: nextAgentStateVersion,
                ...pendingSummary,
                ...sharedConfirmationSummary,
            }),
        });
        if (updated.count !== 1) {
            const fresh = await tx.session.findUnique({
                where: { id: params.sessionId },
                select: withSessionContentSelect({
                    active: true,
                    displayProjectionV1: true,
                    metadataLayoutVersion: true,
                    metadataVersion: true,
                    usageTimingV1: true,
                    metadata: true,
                    ownerMetadata: true,
                    agentStateVersion: true,
                    agentState: true,
                }),
            }).then(decodeSessionStoredContent);
            if (!fresh) {
                return {
                    ok: false,
                    error: "session-not-found",
                };
            }
            if (isExactOwnerMigrationRetry(
                fresh,
                params,
                target,
            )) {
                return toOwnerMigrationSuccess(
                    fresh,
                    [],
                    access.sessionOwnerId,
                    accountCurrentness.currentness.encryptionMode,
                );
            }
            return toOwnerMigrationConflict(fresh);
        }
        await publishPendingRequestCountChangeInTx(tx, params.sessionId, current, pendingSummary, params.activitySummaryV1);
        await publishCommittedSessionRequestOccurrencesInTx(tx, {
            sessionId: params.sessionId, ownerAccountId: access.sessionOwnerId, source: current,
            sourceSession: { ...access.sessionState, id: params.sessionId }, recipientAccountIds: access.recipientAccountIds,
            agentStateVersion: nextAgentStateVersion,
            occurrences: sessionMetadataTupleRequestOccurrences(params),
            presetPoolSelections,
        });
        const recipientCursors =
            await markSessionProjectionRecipientsChanged({
                tx,
                sessionId: params.sessionId,
                recipientAccountIds: access.recipientAccountIds,
                usageAccountingChanged: false,
            });
        return toOwnerMigrationSuccess(
            {
                active: current.active,
                displayProjectionV1: target.displayProjectionV1,
                metadataLayoutVersion:
                    SESSION_METADATA_LAYOUT_VERSION_V1,
                metadataVersion: nextMetadataVersion,
                metadata: nextSharedMetadata,
                ownerMetadata: nextOwnerMetadata,
                agentStateVersion: nextAgentStateVersion,
                agentState: nextAgentState,
            },
            recipientCursors,
            access.sessionOwnerId,
            accountCurrentness.currentness.encryptionMode,
            { ...runtimeProjection, ...projectNewAgentRequests(sessionMetadataTupleRequestOccurrences(params)),
                ...(publication?.publishCurrentView && (pendingRequestCountsWereWritten || nextAgentStateVersion !== current.agentStateVersion)
                    ? { remainingNativeRequestCountsV1: await readRemainingNativeRequestCountsInTx(tx, params.sessionId,
                        sharedConfirmationSummary.pendingSharedActionConfirmationCount === undefined ? { onlyWhenRetained: true } : undefined) } : {}) },
        );
    }

    if (
        params.mode !== "shared_editor"
        && (
                !validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
                    accountMode: ownerMetadataMode,
                    envelope: params.expectedOwnerMetadata,
                }).ok
                || !validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
                    accountMode: ownerMetadataMode,
                    envelope: params.ownerMetadata,
                }).ok
        )
    ) {
        return { ok: false, error: "invalid-params" };
    }
    if (
        !isValidLayoutOneSessionPayload({
            encryptionMode: access.sessionEncryptionMode,
            sharedMetadata: params.sharedMetadata.ciphertext,
            agentState:
                params.mode === "shared_editor"
                    ? null
                    : params.agentState.ciphertext,
        })
    ) {
        return { ok: false, error: "invalid-params" };
    }

    const machinePublisher = (params.mode === "owner" || params.mode === "owner_team_credential_binding")
        && params.publisherPrecondition;
    const publisher = homePublisher ?? (machinePublisher ? {
        accountId: params.actorUserId,
        machineId: machinePublisher.machineId,
        sessionId: params.sessionId,
        publisherGeneration: BigInt(machinePublisher.publisherGeneration),
    } : undefined);
    if (publisher && !await fenceExactCurrentPublisherAuthorityInTx(
        tx, publisher, params.actorUserId, params.sessionId, { admittedWork: true },
    )) {
        return { ok: false, error: "publisher-superseded" };
    }

    const current = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: withSessionContentSelect({
            active: true,
            archivedAt: true,
            latestTurnId: true,
            latestTurnStatus: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            seq: true,
            projectKey: true,
            workspaceId: true,
            botPausedAt: true,
            projectKeyNone: true,
            encryptionMode: true,
            lastActiveAt: true,
            displayProjectionV1: true,
            metadataLayoutVersion: true,
            metadataVersion: true,
            usageTimingV1: true,
            metadata: true,
            ownerMetadata: true,
            agentStateVersion: true,
            agentState: true,
        }),
    }).then(decodeSessionStoredContent);
    if (!current) return { ok: false, error: "session-not-found" };

    const requiresInactiveSession =
        params.mode === "owner_inactive_model_intent"
        || (
            params.mode === "owner_team_credential_binding"
            && params.sessionExpectation !== undefined
        );
    const requireUnarchivedSession = preconditions?.requireUnarchivedSession === true;
    if (
        current.metadataLayoutVersion
        !== SESSION_METADATA_LAYOUT_VERSION_V1
    ) {
        return {
            ok: false,
            error: "metadata_privacy_upgrade_required",
        };
    }
    const currentOwnerMetadata =
        parsePersistedSessionOwnerMetadataEnvelopeV1({
            metadataLayoutVersion: current.metadataLayoutVersion,
            accountMode: ownerMetadataMode,
            ownerMetadata: current.ownerMetadata,

        });
    if (currentOwnerMetadata === null) {
        return {
            ok: false,
            error: "metadata_privacy_upgrade_required",
        };
    }
    if (
        isExactMetadataEnvelopeTupleRetry(current, params)
        && (
            params.mode !== "owner_team_credential_binding"
            || await areSessionTeamCredentialBindingIntentsCurrentInTx(tx, {
                sessionId: params.sessionId,
                intents: params.teamCredentialBindings,
            })
        )
    ) {
        return toMetadataEnvelopeTupleSuccess(
            current,
            params,
            [],
            access.sessionOwnerId,
            accountCurrentness.currentness.encryptionMode,
        );
    }
    if (requiresInactiveSession && current.active) {
        return { ok: false, error: "session_active" };
    }
    if (
        current.metadataVersion !== params.sharedMetadata.expectedVersion
        || (
            params.mode !== "shared_editor"
            && (
                !isDeepStrictEqual(currentOwnerMetadata, params.expectedOwnerMetadata)
                || current.agentStateVersion
                    !== params.agentState.expectedVersion
            )
        )
    ) {
        return toMetadataEnvelopeTupleVersionMismatch(current, params);
    }
    const modelPublication = preconditions?.directModelPublication;
    let previousDirectModel: Awaited<ReturnType<typeof readSessionTeamCredentialBindingInTx>> = null;
    const modelIntent = params.mode === 'owner_team_credential_binding' && params.operation === SESSION_MODEL_SET_ACTION_ID_V1
        ? params.teamCredentialBindings[0] : undefined;
    if (modelPublication && (!modelIntent || params.mode !== 'owner_team_credential_binding')) {
        return { ok: false, error: 'invalid-params' };
    }
    const modelPlacement = modelIntent && readRetainedSessionMachineBinding({
        id: params.sessionId, accountId: access.sessionOwnerId,
        runtimeMachineTarget: access.sessionState.runtimeMachineTarget,
    });
    if (modelIntent && modelPlacement) {
        previousDirectModel = await readSessionTeamCredentialBindingInTx(tx, {
            sessionId: params.sessionId, slot: modelIntent.slot, deliveryMode: 'direct',
        });
    }
    if (modelPublication && params.mode === 'owner_team_credential_binding') {
        const admitted = await readAdmittedDirectModelChangeInTx(tx, {
            proof: modelPublication.proof, sessionId: params.sessionId, accountId: params.actorUserId, lockAuthority: true,
        });
        const { grant } = modelPublication;
        const credential = grant.credential;
        if (!admitted || !matchesAdmittedDirectModelChange(admitted.selection, params.teamCredentialBindings)
            || grant.sessionId !== admitted.placement.sessionId || grant.machineId !== admitted.placement.machineId
            || grant.installationId !== admitted.placement.installationId || credential.kind !== 'teamCredential'
            || credential.resourceId !== admitted.selection.resourceId || credential.teamId !== admitted.selection.teamId
            || credential.resourceRevision !== admitted.selection.expectedResourceRevision) {
            return { ok: false, error: 'session_team_credential_binding_rejected', reason: 'access_removed' };
        }
    } else if (modelIntent?.resourceId != null && modelIntent.deliveryMode === 'direct' && modelPlacement
        && (previousDirectModel?.resourceId !== modelIntent.resourceId
            || previousDirectModel.resourceRevision !== modelIntent.expectedResourceRevision)
        && await requiresDirectModelInstallationGrantInTx(tx, modelPlacement)) {
        // An older device has no installation seal for this change.
        return { ok: false, error: 'session_team_credential_binding_rejected', reason: 'authentication_unavailable' };
    }
    const nextMetadataVersion =
        params.sharedMetadata.expectedVersion + 1;
    const agentStateChanged = params.mode !== "shared_editor"
        && current.agentState !== params.agentState.ciphertext;
    // Writers re-send the exact retained owner envelope when no owner fact changed.
    const ownerMetadataChanged = params.mode !== "shared_editor"
        && !isDeepStrictEqual(currentOwnerMetadata, params.ownerMetadata);
    if (ownerMetadataChanged && params.usageTimingV1 && params.usageTimingV1.metadata === undefined) {
        return { ok: false, error: "invalid-params" };
    }
    if (preconditions?.requireUnchangedOwnerLeaves === true && (ownerMetadataChanged
        || !isDeepStrictEqual(readStoredSessionOwnerDisplayLeaf(current.displayProjectionV1),
            JSON.parse(JSON.stringify(admittedDisplay?.owner ?? null))))) {
        return { ok: false, error: "forbidden" };
    }
    const previousDisplay = admittedDisplay && (params.mode === 'shared_editor' || admittedDisplay.owner?.t === 'encrypted')
        ? projectSessionDisplayForRecipient({
            session: { ...current, accountId: access.sessionOwnerId },
            recipient: { type: 'owner', accountId: access.sessionOwnerId,
                accountMode: accountCurrentness.currentness.encryptionMode },
        })
        : undefined;
    const previousOwnerDisplay = previousDisplay?.owner;
    const suppliedOwnerDisplay = admittedDisplay?.owner;
    const ownerDisplayChanged = suppliedOwnerDisplay?.t === 'encrypted'
        && (previousOwnerDisplay?.t !== 'encrypted' || previousOwnerDisplay.c !== suppliedOwnerDisplay.c);
    if (params.mode !== 'shared_editor' && !areAccountScopedWritesAllowedForFencedRow(account, readSessionOwnerContentWrites(
        ownerMetadataChanged ? params.ownerMetadata : undefined, ownerDisplayChanged ? suppliedOwnerDisplay : undefined,
    ))) return { ok: false, error: 'invalid-params' };
    const nextAgentStateVersion = agentStateChanged
        ? params.agentState.expectedVersion + 1
        : current.agentStateVersion;
    const nextDisplayProjectionV1 = admittedDisplay ? JSON.stringify({
        ...admittedDisplay,
        ...(params.mode === 'shared_editor' && previousDisplay?.owner ? { owner: previousDisplay.owner } : {}),
    }) : null;
    const metadataChanged = current.metadata !== params.sharedMetadata.ciphertext;
    const displayProjectionChanged = current.displayProjectionV1 !== nextDisplayProjectionV1;
    const usageTimingV1 = nextSessionUsageTiming({ current: current.usageTimingV1, supplied: params.usageTimingV1,
        metadataWritten: true, metadataChanged: metadataChanged || ownerMetadataChanged,
        agentStateWritten: params.mode !== 'shared_editor', agentStateChanged, sharedEditor: params.mode === 'shared_editor' });
    const updateData = params.mode !== "shared_editor"
        ? {
            usageTimingV1,
            ...(displayProjectionChanged ? { displayProjectionV1: nextDisplayProjectionV1 } : {}),
            ...(metadataChanged ? { metadata: params.sharedMetadata.ciphertext } : {}),
            metadataVersion: nextMetadataVersion,
            ...(ownerMetadataChanged ? { ownerMetadata: JSON.stringify(params.ownerMetadata) } : {}),
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            ...(agentStateChanged ? { agentState: params.agentState.ciphertext, agentStateVersion: nextAgentStateVersion } : {}),
            ...(params.mode === "owner" && params.projectKey !== undefined
                ? { projectKey: params.projectKey, projectKeyNone: params.projectKey === null } : {}),
            ...(params.mode === "owner" && params.workspaceId !== undefined
                ? { workspaceId: params.workspaceId } : {}),
            ...(params.mode === "owner" && params.botPausedAt !== undefined
                ? { botPausedAt: params.botPausedAt === null ? null : BigInt(params.botPausedAt) } : {}),
            ...pendingSummary,
            ...sharedConfirmationSummary,
        }
        : {
            usageTimingV1,
            ...(displayProjectionChanged ? { displayProjectionV1: nextDisplayProjectionV1 } : {}),
            ...(metadataChanged ? { metadata: params.sharedMetadata.ciphertext } : {}),
            metadataVersion: nextMetadataVersion,
            ...sharedConfirmationSummary,
        };
    const { count } = await tx.session.updateMany({
        where: {
            id: params.sessionId,
            ...(requiresInactiveSession ? { active: false } : {}),
            ...(requireUnarchivedSession ? { archivedAt: null } : {}),
            metadataLayoutVersion: current.metadataLayoutVersion,
            metadataVersion: params.sharedMetadata.expectedVersion,
            ...(params.mode !== "shared_editor"
                ? {
                    ownerMetadata: current.ownerMetadata,
                    agentStateVersion: params.agentState.expectedVersion,
                }
                : {
                    // The exact retained owner leaf is proved unchanged by this
                    // same durable tuple CAS, not a preceding read alone.
                    ownerMetadata: current.ownerMetadata,
                }),
        },
        data: encodeSessionStoredContent(updateData),
    });

    const nextTuple: StoredSessionMetadataEnvelopeTuple = {
        active: current.active,
        displayProjectionV1: nextDisplayProjectionV1,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        metadataVersion: nextMetadataVersion,
        metadata: params.sharedMetadata.ciphertext,
        ownerMetadata: params.mode !== "shared_editor"
            ? (ownerMetadataChanged ? JSON.stringify(params.ownerMetadata) : current.ownerMetadata)
            : current.ownerMetadata,
        agentStateVersion: nextAgentStateVersion,
        agentState: params.mode !== "shared_editor"
            ? params.agentState.ciphertext
            : current.agentState,
    };
    if (count === 0) {
        const fresh = await tx.session.findUnique({
            where: { id: params.sessionId },
            select: withSessionContentSelect({
                active: true,
                archivedAt: true,
                projectKey: true,
                workspaceId: true,
                botPausedAt: true,
                projectKeyNone: true,
                displayProjectionV1: true,
                metadataLayoutVersion: true,
                metadataVersion: true,
                usageTimingV1: true,
                metadata: true,
                ownerMetadata: true,
                agentStateVersion: true,
                agentState: true,
            }),
        }).then(decodeSessionStoredContent);
        if (!fresh) return { ok: false, error: "session-not-found" };
        if (
            fresh.metadataLayoutVersion
            !== SESSION_METADATA_LAYOUT_VERSION_V1
        ) {
            return {
                ok: false,
                error: "metadata_privacy_upgrade_required",
            };
        }
        if (
            isExactMetadataEnvelopeTupleRetry(fresh, params)
            && (
                params.mode !== "owner_team_credential_binding"
                || await areSessionTeamCredentialBindingIntentsCurrentInTx(tx, {
                    sessionId: params.sessionId,
                    intents: params.teamCredentialBindings,
                })
            )
        ) {
            return toMetadataEnvelopeTupleSuccess(
                fresh,
                params,
                [],
                access.sessionOwnerId,
                accountCurrentness.currentness.encryptionMode,
            );
        }
        if (requiresInactiveSession && fresh.active) {
            return { ok: false, error: "session_active" };
        }
        // Losing to a concurrent archive is a distinct state from losing the
        // version CAS: nothing about this write is stale, the Session simply
        // stopped being a legal target for it.
        if (requireUnarchivedSession && fresh.archivedAt !== null) {
            return { ok: false, error: "session_archived" };
        }
        return toMetadataEnvelopeTupleVersionMismatch(fresh, params);
    }

    if (params.mode === "owner_team_credential_binding") {
        const bindingWrite = await writeSessionTeamCredentialBindingsInTx(tx, {
            sessionId: params.sessionId,
            accountId: params.actorUserId,
            intents: params.teamCredentialBindings,
            authentication: params.authentication,
            teamVisibilityGrantConsent: params.teamVisibilityGrantConsent,
            sealedDirectModelGrant: modelPublication?.grant.sealedContent,
        });
        if (!bindingWrite.ok) {
            throw new SessionTeamCredentialBindingMutationError(bindingWrite.reason);
        }
        if (modelPublication) await writeDirectModelInstallationGrantInTx(tx, modelPublication.grant);
        if (previousDirectModel && modelPlacement && (modelIntent?.resourceId == null || modelIntent.deliveryMode !== 'direct'
            || modelIntent.resourceId !== previousDirectModel.resourceId
            || modelIntent.expectedResourceRevision !== previousDirectModel.resourceRevision)) {
            const oldResource = { resourceId: previousDirectModel.resourceId, resourceRevision: previousDirectModel.resourceRevision };
            const retained = await tx.sessionTeamCredentialBinding.findFirst({
                where: { sessionId: params.sessionId, ...oldResource, slotKind: { endsWith: ':direct' } },
                select: { sessionId: true },
            });
            // Its sealed key goes. The row stays, so an open Run that began on this model still hears of a withdrawal.
            if (!retained) await tx.machineSecretGrant.updateMany({ where: {
                kind: 'session', sessionId: params.sessionId, machineId: modelPlacement.machineId, installationId: modelPlacement.installationId,
                teamCredentialResourceId: oldResource.resourceId, resourceRevision: oldResource.resourceRevision,
            }, data: { contentEnvelope: '' } });
        }
    }

    const usageLimitWait = 'usageLimitWaitV1' in params ? params.usageLimitWaitV1 : undefined;
    if (usageLimitWait) {
        await publishSessionUsageLimitWaitInTx(tx, {
            sessionId: params.sessionId, accountId: access.sessionOwnerId, archived: current.archivedAt !== null,
            intentRevision: nextMetadataVersion, wait: usageLimitWait,
        });
    }

    const runtimeComposition = machinePublisher ? {
        publisherAuthority: {
            accountId: params.actorUserId, sessionId: params.sessionId,
            machineId: machinePublisher.machineId, committedFence: current.lastActiveAt,
        },
        ownerActivityDelivery: "rich_sender" as const,
    } : undefined;
    await publishPendingRequestCountChangeInTx(tx, params.sessionId, current, pendingSummary, {
        runtimeComposition,
        hasNewSessionQuestionAnswer: params.mode === 'owner' ? params.activitySummaryV1?.hasNewSessionQuestionAnswer : undefined,
    });
    if (params.mode === 'owner') await publishCommittedSessionRequestOccurrencesInTx(tx, {
        sessionId: params.sessionId, ownerAccountId: access.sessionOwnerId, source: current,
        sourceSession: { ...access.sessionState, id: params.sessionId }, recipientAccountIds: access.recipientAccountIds,
        agentStateVersion: nextAgentStateVersion,
        occurrences: sessionMetadataTupleRequestOccurrences(params),
        presetPoolSelections,
        ...(runtimeComposition ? { runtimeComposition } : {}),
    });
    const recipientCursors = await markSessionProjectionRecipientsChanged({
        tx,
        sessionId: params.sessionId,
        recipientAccountIds: access.recipientAccountIds,
        hintForRecipient: accountId => ({
            sharedMetadataVersion: nextMetadataVersion,
            ...(accountId === access.sessionOwnerId && usageLimitWait
                ? { usageLimitWaitChanged: true } : {}),
        }),
        ...(publication?.publishCurrentView ? { currentViewPublication: { kind: 'envelope_tuple_v1', sessionOwnerId: access.sessionOwnerId } } as const : {}),
        followSourceChanged: agentStateChanged,
        usageAccountingChanged: false,
        // The tuple CAS fences the existing owner envelope. Shared metadata
        // and Agent state cannot change V1 Memory locality.
        ...(!ownerMetadataChanged ? { memoryLocalityChanged: false as const } : {}),
    });
    return toMetadataEnvelopeTupleSuccess(
        nextTuple,
        params,
        recipientCursors,
        access.sessionOwnerId,
        accountCurrentness.currentness.encryptionMode,
        {
            ...runtimeProjection,
            ...(agentStateChanged ? projectNewAgentRequests(sessionMetadataTupleRequestOccurrences(params)) : {}),
            ...(publication?.publishCurrentView && (agentStateChanged || pendingRequestCountsWereWritten)
                ? { remainingNativeRequestCountsV1: await readRemainingNativeRequestCountsInTx(tx, params.sessionId,
                    sharedConfirmationSummary.pendingSharedActionConfirmationCount === undefined ? { onlyWhenRetained: true } : undefined) } : {}),
        },
        { ownerMetadata: ownerMetadataChanged, agentState: agentStateChanged },
        ownerMetadataMode !== accountMode ? sessionPlacement : undefined,
    );
}

export async function updateSessionMetadataEnvelopeTuple(
    params: UpdateSessionMetadataEnvelopeTupleInput,
): Promise<UpdateSessionMetadataEnvelopeTupleResult> {
    const admitted = parseSessionMetadataEnvelopeTupleInput(params);
    return admitted === null ? { ok: false, error: "invalid-params" }
        : updateAdmittedSessionMetadataEnvelopeTuple(admitted);
}

/** HTTP's canonical strict body parser has already admitted this patch. */
export async function updateAdmittedSessionMetadataEnvelopeTuple(
    params: UpdateSessionMetadataEnvelopeTupleInput,
    publication?: Readonly<{ publishCurrentView: true }>,
    poolTransport?: SessionLifecyclePoolTransport,
    preconditions?: SessionMetadataWritePreconditionsV1,
): Promise<UpdateSessionMetadataEnvelopeTupleResult> {
    try {
        const requests = sessionMetadataTupleRequestOccurrences(params);
        const admittedAccess = poolTransport && requests.length > 0
            ? await preflightOwnerSessionLifecycleAccess(params.actorUserId, params.sessionId) : undefined;
        const presetPoolSelections = poolTransport && admittedAccess
            ? await prepareSessionLifecyclePoolSelections({ sessionId: params.sessionId,
                event: 'userActionRequired', requests, transport: poolTransport }) : undefined;
        const consent = params.mode === "owner_team_credential_binding" ? params.teamVisibilityGrantConsent : undefined;
        return await inTx(async (tx) =>
            updateSessionMetadataEnvelopeTupleAfterCursorFenceInTx(tx, params, preconditions, publication,
                presetPoolSelections, admittedAccess), {
                // Consent changes access, so admit its prospective Team audience
                // with the strongest intent before the shared CAS body. Ordinary
                // metadata retains its prepared content-audience discovery.
                prepare: consent
                    ? async () => async tx => { await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId], [],
                        { ...sessionAccessGrantMutationCursorLockOptions({ actorAccountId: params.actorUserId, sessionId: params.sessionId,
                            subjects: [{ kind: "team", teamId: consent.teamId }],
                        }), includeLifecyclePublications: true }); }
                    : () => prepareSessionAccountCursorLocks([params.sessionId], [params.actorUserId],
                        { includeLifecyclePublications: params.mode === 'owner_team_credential_binding'
                            || requests.length > 0 }),
            });
    } catch (error) {
        if (error instanceof SessionTeamCredentialBindingMutationError) {
            return {
                ok: false,
                error: "session_team_credential_binding_rejected",
                reason: error.reason,
            };
        }
        throw error;
    }
}
