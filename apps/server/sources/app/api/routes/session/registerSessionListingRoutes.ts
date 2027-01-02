import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { buildAccountStoredContentUpgradeRequired, type AccountStoredContentCompatibilityEvaluation } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { z } from "zod/mini";
import type { Prisma } from '@prisma/client';
import { hasSessionComputerBindingCandidate, readSessionComputerBindingsInTx, readSessionReplacementContinuationsInTx } from '@/app/session/metadata/sessionComputerBinding';
import { readWorkflowOriginSessionBindingsInTx } from '@/app/workflows/workflowRunService';

import { AnyClientUpgradeRequiredV1Schema } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import { OperationUpdateRequiredV1Schema } from '@happier-dev/protocol/compat/operationUpdateRequiredV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, postgresAccountDisplayProfileJsonSql } from "@/app/account/profile/accountDisplayProfile";
import { SESSION_LIST_PAGE_DEFAULT_LIMIT, SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { SESSION_RECORD_HISTORY_PATH_V1, SessionRecordHistoryRequestV1Schema, SessionRecordHistoryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SESSION_DETAIL_FINISHED_TURN_PROJECTION, SESSION_DETAIL_MANAGED_CAPACITY_HEADER, SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, SESSION_DETAIL_STATUS_PROJECTION, V2SessionByIdNotFoundSchema, V2SessionByIdResponseSchema, V2SessionListResponseSchema, V2SessionStatusByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AdmittedSessionBrowserPolicyV1Schema, SESSION_BROWSER_POLICY_PROJECTION } from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';
import { readAdmittedSessionBrowserPolicyInTx } from '@/app/session/access/sessionBrowserPolicy';
import { encodeSessionTeamCredentialSlotKeyV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ExecutionRunIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SESSION_DETAIL_EMBED_RECIPIENT_HEADER } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { readSessionEmbedRecipientEnvelopeInTx } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_EMBED_KEY_PENDING_ERROR } from '@happier-dev/protocol/auth/accountApiTokens';
import { auth } from '@/app/auth/auth';
import { activePendingMessageSql, primaryDeliveringInputPostgresSql, readPrimaryDeliveringInputAtInTx } from '@/app/session/pending/pendingQueueVisibility';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { db } from "@/storage/db";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    captureReadSnapshot,
    isActiveReadSnapshotTx,
    recordReadSnapshotOwnerAccountCurrentness,
    recordReadSnapshotSessionRelationCounts,
    type ReadSnapshotOwnerAccountCurrentnessRow,
    type ReadSnapshotSessionRelationCounts,
} from "@/storage/captureReadSnapshot";
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { AUTOMATION_RUN_NON_TERMINAL_STATES } from '@/app/automations/automationTypes';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { resolveSessionRollbackEligibleTurnRelationLimit } from '@/app/session/listing/readLimits';
import { isSessionTranscriptShareable } from '@/app/session/sessionTranscriptPublicationPolicy';
import { parseStoredSessionTurnTranscriptAnchors, type SessionTurnStoredRow } from '@/app/session/turns/parseSessionTurnState';
import { QUIET_SESSION_PERSONAL_DISCUSSION_FACTS } from '@/app/session/personal/discussionFacts';
import { sessionEvidenceSql } from '@/app/usage/query/sessionEvidenceSql';
import { readSessionObservationCursorInTx } from '@/app/session/access/readObservation';
import { type Fastify } from "../../types";
import {
    createV2SessionListRowSelect,
    createV2SessionDetailWithoutViewerSelect,
    omitSessionListProjectionFallbackColumns,
    mapV2SessionListRow,
    readSessionResponsibilitySupporterDecision,
    type V2SessionListRow,
} from "@/app/session/listing/rows";
import { readSessionListOtherNamedCollaboratorFacts, readSessionListViewerDiscussionFacts } from "@/app/session/listing/page";
import {
    runWithSessionListProjectionFallback,
    V2_ACTIVE_SESSION_LIST_ROW_LIMIT,
} from "@/app/session/listing/page";
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { listSessionsForAccount, SessionListInvalidCursorError } from "@/app/session/listing/service";
import { attachSessionPendingFromOthersInTx, loadSessionLatestFailureSequencesInTx } from "@/app/session/personal/projection";
import { loadSessionRuleReadStatesInTx, type SessionRuleReadBoundary } from "@/app/session/personal/readState";
import { readSessionManagerFinishedPersonRouteInTx } from "@/app/session/follow/sessionManagerService";
import { readAccountDefaultFollowPreferences, readAccountFollowRuleProjectionRowsInTx, projectAccountFollowRuleReceiverCounts } from "@/app/session/follow/accountFollowRuleService";
import { createV2SessionListServerTiming } from "@/app/session/listing/timing";
import { registerSessionFilteredListingRoute } from "./registerSessionFilteredListingRoute";
import { assembleProjectedSessionRecord, parseProjectedSessionByIdResponse } from './sessionRecordResponse';
import { projectSessionTurnsBody, readSessionTurnsForRowsInTx, type SessionTurnsReadResponse } from './readSessionTurns';
import type { SessionTranscriptAccessWitness } from '@/app/session/access/readSessionTranscriptRows';
import {
    createSessionMetadataListRepresentabilityWhere,
    createSessionMetadataPrivacyUpgradeRequiredResponse,
    isSessionMetadataPrivacyUpgradeRequiredError,
    deriveSessionMetadataOwnerAccountMode,
    sessionMetadataOwnerAccountCurrentnessSelect,
    requiresSessionMetadataOwnerAccountMode,
    listSessionMetadataPrivacyUpgradeIdsInTx,
} from "@/app/session/metadata/sessionMetadataRecipientProjection";
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
    readAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { buildSessionAccessProjectionSelect, readSessionAccessProjectionContextInTx, resolveSessionAccessForRowsInTx, resolveSessionAccessCapabilitiesForRowsInTx, resolveSessionAccessForOperation, SESSION_ACCESS_SESSION_BATCH_SIZE, type SessionAccessOperationDecision, type SessionAccessProjectionContext, type SessionAccessProjectionRow } from "@/app/session/access/sessionAccess";
import { createSessionDataKeyEnvelopeViewerSelect, projectViewerSessionDataKey } from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import { canReadSessionConnectedAccountReferences, readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { listQueuedExecutionRunPendingTargetsForSessions } from "@/app/session/pending/pendingMessageService";
import { readPeerWakeInTx } from '@/app/session/pending/pendingActivationAuthorization';
import { loadPendingActivationPublicationsInTx } from '@/app/session/pending/publishPendingMutation';
import { readPendingActivationTargetInTx } from '@/app/session/pending/pendingActivationAuthorization';
import { resolveMachineAccessInTx } from '@/app/machines/machineAccess';
import { PRESENT_USER_REQUIRED_ERROR, resolveRestrictedMachineSessionDetailAdmissionInTx } from "@/app/api/utils/apiTokenRouteAdmission";
import { projectSessionManagerForRowsInTx, readSessionFinishedTurnsInTx, readSessionLatestTurnHelpersOutInTx, SESSION_FINISHED_TURN_SELECT } from "@/app/session/awareness/sessionManagerProjection";
import { projectSessionTurnWaitingCompatibility } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { readAcceptedSessionTeamCredentialProviderModelBindingInTx, readAcceptedSessionTeamCredentialProviderModelBindingsInTx } from '@/app/teams/credentials/sessionBinding';
import { readSessionManagedSubtreeSessionIdsInTx, projectSessionRuntimeManagedSubtreeAccess } from '@/app/session/follow/sessionManagerSubtree';
import { SessionRuntimeManagedSubtreeSnapshotRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';

const SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_RESPONSE_SCHEMA = z.strictObject({
    error: z.literal("Session metadata privacy upgrade required"),
    code: z.literal("metadata_privacy_upgrade_required"),
});

const V2_ACTIVE_SESSION_LIST_QUERYSTRING_SCHEMA = z.optional(z.object({
    limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(V2_ACTIVE_SESSION_LIST_ROW_LIMIT)), V2_ACTIVE_SESSION_LIST_ROW_LIMIT),
}));

const OPTIONAL_BOOLEAN_QUERY_PARAM_SCHEMA = z.optional((<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => {
    if (value === true || value === "true" || value === "1") return true;
    if (value === false || value === "false" || value === "0") return false;
    return value;
}), z.boolean()));

const V2_PAGED_SESSION_LIST_QUERYSTRING_SCHEMA = z.optional(z.object({
    cursor: z.optional(z.string()),
    limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
}));

const V2_SESSION_LIST_QUERYSTRING_SCHEMA = z.optional(z.object({
    cursor: z.optional(z.string()),
    attentionCursor: z.optional(z.string()),
    limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_LIST_PAGE_MAX_LIMIT)), SESSION_LIST_PAGE_DEFAULT_LIMIT),
    includeAttention: OPTIONAL_BOOLEAN_QUERY_PARAM_SCHEMA,
    includeActive: OPTIONAL_BOOLEAN_QUERY_PARAM_SCHEMA,
    includePinned: OPTIONAL_BOOLEAN_QUERY_PARAM_SCHEMA,
    pendingActivation: z.optional(z.literal("waiting")),
}).check(
    z.refine((value) => !(value.cursor && value.attentionCursor), { message: "cursor and attentionCursor cannot be combined" }),
    z.refine((value) => !value.pendingActivation || (!value.attentionCursor && !value.includeAttention && !value.includeActive),
        { message: "pendingActivation requires ordinary pagination" }),
));

async function findV2SessionDetailRowsInTx(tx: Tx, params: Readonly<{
    userId: string;
    omitViewer: boolean;
    sessionIds: readonly string[];
    accessProjectionVersion?: number;
    usageProjection?: boolean;
    ownerMetadataOnly?: boolean;
    finishedTurn?: boolean;
}> & SessionAccessProjectionContext) {
    const current = params.omitViewer ? createV2SessionDetailWithoutViewerSelect(params) : createV2SessionListRowSelect(params);
    const legacy = omitSessionListProjectionFallbackColumns(current);
    const finishedTurnSelect = params.finishedTurn ? SESSION_FINISHED_TURN_SELECT : {};
    const detailSnapshotCounts = isActiveReadSnapshotTx(tx) ? {
        _count: {
            select: {
                grants: true,
                followSourceEdges: { where: { relation: 'manager' } },
                followDestinationEdges: { where: { relation: 'manager' } },
            },
        },
    } : {};
    const captureDetailRows = <T extends Readonly<{ id: string; accountId: string }>>(rows: T[]): T[] => {
        if (!isActiveReadSnapshotTx(tx)) return rows;
        for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i] as T & {
                account?: Partial<ReadSnapshotOwnerAccountCurrentnessRow>;
                _count?: ReadSnapshotSessionRelationCounts;
            };
            if (row.account && 'encryptionMode' in row.account && 'publicKey' in row.account) {
                recordReadSnapshotOwnerAccountCurrentness(tx, row.accountId, {
                    publicKey: row.account.publicKey ?? null,
                    encryptionMode: row.account.encryptionMode ?? null,
                    contentPublicKey: row.account.contentPublicKey ?? null,
                    contentPublicKeySig: row.account.contentPublicKeySig ?? null,
                });
            }
            if (row._count !== undefined) {
                recordReadSnapshotSessionRelationCounts(tx, row.id, row._count);
                delete row._count;
            }
        }
        return rows;
    };
    const readCurrentRows = async () => {
        const select = { ...current, ...finishedTurnSelect, account: { select: { ...current.account.select, ...sessionMetadataOwnerAccountCurrentnessSelect } }, ...detailSnapshotCounts };
        if (params.usageProjection) {
            const rows = captureDetailRows(await tx.session.findMany({ where: { id: { in: [...params.sessionIds] } }, select: withSessionContentSelect({ ...select, ownerMetadata: false, metadata: false, agentState: false }) }).then(decodeSessionStoredContent));
            return rows.map(row => ({ ...row, ownerMetadata: null, metadata: '', agentState: null }));
        }
        if (params.ownerMetadataOnly) {
            const rows = captureDetailRows(await tx.session.findMany({ where: { id: { in: [...params.sessionIds] } },
                select: withSessionContentSelect({ ...select, agentState: false }) }).then(decodeSessionStoredContent));
            return rows.map(row => ({ ...row, agentState: null }));
        }
        return captureDetailRows(await tx.session.findMany({ where: { id: { in: [...params.sessionIds] } }, select: withSessionContentSelect(select) }).then(decodeSessionStoredContent));
    };
    const readLegacyRows = async () => {
        const select = { ...legacy, ...finishedTurnSelect, account: { select: { ...legacy.account.select, ...sessionMetadataOwnerAccountCurrentnessSelect } } };
        if (params.usageProjection) {
            const rows = await tx.session.findMany({ where: { id: { in: [...params.sessionIds] } }, select: withSessionContentSelect({ ...select, ownerMetadata: false, metadata: false, agentState: false }) }).then(decodeSessionStoredContent);
            return rows.map(row => ({ ...row, ownerMetadata: null, metadata: '', agentState: null }));
        }
        if (params.ownerMetadataOnly) {
            const rows = await tx.session.findMany({ where: { id: { in: [...params.sessionIds] } },
                select: withSessionContentSelect({ ...select, agentState: false }) }).then(decodeSessionStoredContent);
            return rows.map(row => ({ ...row, agentState: null }));
        }
        return tx.session.findMany({ where: { id: { in: [...params.sessionIds] } }, select: withSessionContentSelect(select) }).then(decodeSessionStoredContent);
    };
    type Row = Awaited<ReturnType<typeof readCurrentRows>>[number] | Awaited<ReturnType<typeof readLegacyRows>>[number];
    // Only the released adapter permits migration-skew fallback. Current detail
    // must load its complete projection, including the canonical access facts.
    return params.accessProjectionVersion === 1 ? readCurrentRows()
        : runWithSessionListProjectionFallback<Row[]>(readCurrentRows, readLegacyRows);
}

/** Project admitted plain documents at storage; encrypted content remains opaque. */
async function readUsageDetailDocumentsInTx(tx: Tx, sessionIds: readonly string[]) {
    const sql = sessionEvidenceSql();
    const owner = sql.column('ownerMetadata');
    const document = `(${sql.parseText(owner)})`;
    const withoutCursors = sql.remove(document, 'v', 'cursors');
    const projected = `CASE WHEN ${sql.text(document, 't')} = 'plain' AND ${sql.type(sql.json(document, 'v'))} = 'object'
        THEN CAST(${withoutCursors} AS ${sql.dialect === 'mysql' ? 'CHAR' : 'TEXT'}) ELSE ${owner} END`;
    const metadata = sql.column('metadata');
    const plain = `${sql.column('encryptionMode')} = 'plain'`;
    const shared = `CASE WHEN ${plain} AND ${sql.isObjectText(metadata)} THEN CAST(${sql.remove(`(${sql.parseText(metadata)})`, 'actionConfirmationsV1')} AS ${sql.dialect === 'mysql' ? 'CHAR' : 'TEXT'}) ELSE ${metadata} END`;
    const agentState = `CASE WHEN ${plain} THEN NULL ELSE ${sql.column('agentState')} END`;
    const rows = await tx.$queryRaw<{ id: string; ownerMetadata: string | null; metadata: string; metadataBytes: Uint8Array | null; agentState: string | null; agentStateBytes: Uint8Array | null }[]>(prismaRuntime.sql`
        SELECT ${prismaRuntime.raw(sql.column('id'))}, ${prismaRuntime.raw(projected)} AS ${prismaRuntime.raw(owner)},
            ${prismaRuntime.raw(shared)} AS ${prismaRuntime.raw(metadata)}, ${prismaRuntime.raw(sql.column('metadataBytes'))},
            ${prismaRuntime.raw(agentState)} AS ${prismaRuntime.raw(sql.column('agentState'))}, ${prismaRuntime.raw(sql.column('agentStateBytes'))}
        FROM ${prismaRuntime.raw(sql.column('Session'))} WHERE ${prismaRuntime.raw(sql.column('id'))} IN (${prismaRuntime.join([...sessionIds])})`);
    return new Map(rows.map(row => [row.id, decodeSessionStoredContent(row)]));
}

type SessionDetailInput = Readonly<{ userId: string; authentication: SessionAccessAuthentication; accessProjectionVersion?: number; storedContentCompatibility: AccountStoredContentCompatibilityEvaluation;
    /** The batch owner adds these after detail admission in its containing snapshot. */
    includePrivateRuleProjection?: boolean;
    /** Usage consumes projected state facts separately; encrypted documents stay opaque. */
    usageProjection?: boolean;
    /** A nonpublishing caller opens the admitted metadata and key tuple only. */
    ownerMetadataOnly?: boolean;
    /**
     * The Session runner's snapshot consumes only shared Session state (metadata, Agent state,
     * organization, archive, pending queue and execution-run targets, latest turn status), so
     * the viewer's personal facts and the owner's launch/activation facts are neither loaded nor sent.
     */
    runtimeSnapshot?: boolean;
    includeManagedSessionCapacity?: boolean;
    finishedTurn?: boolean;
    finishedPerson?: true;
    peerWake?: true;
    /** Internal evidence authority from the existing recipient projector, never a wire field. */
    onUsageStateAdmission?: (sessionId: string, admitted: boolean) => void;
    /**
     * Read-batch's turns component, filled from the same Session rows for every admitted
     * detail. The component decides its own `readTranscript` permission from those rows.
     */
    turnResults?: Map<string, PromiseSettledResult<SessionTurnsReadResponse>>;
}>;
export type SessionDetailResponse =
    | { status: 200; body: z.infer<typeof V2SessionByIdResponseSchema> }
    | { status: 403; body: { error: 'team_authentication_required'; signInTeamId: string } }
    | { status: 404; body: { error: 'Session not found' } }
    | { status: 409; body: ReturnType<typeof createSessionMetadataPrivacyUpgradeRequiredResponse> }
    | { status: 426; body: z.infer<typeof OperationUpdateRequiredV1Schema> | z.infer<typeof AnyClientUpgradeRequiredV1Schema> }
    | { status: 503; body: { error: 'team_authentication_unavailable' } };

type SessionDetailCapture =
    | { kind: 'found'; session: z.infer<typeof V2SessionByIdResponseSchema>['session']; observationCursor?: number }
    | { kind: 'response'; response: SessionDetailResponse }
    | { kind: 'error'; error: unknown };

function assembleSessionOwnerMetadataDetail(row: z.infer<typeof V2SessionByIdResponseSchema>['session']) {
    const { id, ownerAccountId, seq, createdAt, updatedAt, active, activeAt, encryptionMode, runtimePlacement,
        metadata, metadataVersion, metadataLayoutVersion, ownerMetadata, displayProjectionV1,
        agentState, agentStateVersion, dataEncryptionKey, projectKey, share, effectiveAccess } = row;
    return assembleProjectedSessionRecord({ id, ownerAccountId, seq, createdAt, updatedAt,
        active, activeAt, encryptionMode, runtimePlacement, metadata, metadataVersion, metadataLayoutVersion,
        ...(ownerMetadata !== undefined ? { ownerMetadata } : {}), displayProjectionV1,
        ...(projectKey != null ? { projectKey } : {}),
        agentState, agentStateVersion, dataEncryptionKey, share, effectiveAccess });
}

function sessionDetailDenial(decision: Exclude<SessionAccessOperationDecision, { status: 'allowed' }> | undefined): SessionDetailResponse {
    if (decision?.status === 'authentication_required') {
        return { status: 403, body: { error: 'team_authentication_required', signInTeamId: decision.signInTeamId } };
    }
    if (decision?.status === 'authentication_unavailable') return { status: 503, body: { error: 'team_authentication_unavailable' } };
    return { status: 404, body: { error: 'Session not found' } };
}

function sessionDetailFailure(error: unknown): SessionDetailCapture {
    return isSessionMetadataPrivacyUpgradeRequiredError(error)
        ? { kind: 'response', response: { status: 409, body: createSessionMetadataPrivacyUpgradeRequiredResponse() } }
        : { kind: 'error', error };
}

type PostgresSessionDetailRollbackTurnJson = Readonly<{
    transcriptAnchorsJson: string | null;
    rollbackState: string | null;
}>;

type PostgresSessionDetailTurnJson = Readonly<{
    turnId: string;
    agentId: string | null;
    agentTurnId: string | null;
    status: string;
    initiator: string;
    workDepth: number;
    workflowInvocationJson: string | null;
    automationLifecycleFactsJson: string | null;
    startedAt: string;
    updatedAt: string;
    terminalAt: string | null;
    lastRuntimeIssueJson: string | null;
    transcriptAnchorsJson: string | null;
    usageWaitsJson: string | null;
    rollbackState: string | null;
    rollbackReason: string | null;
    agentRollbackOrdinal: number | null;
    rollbackUpdatedAt: string | null;
    lastMutationId: string | null;
}>;

type PostgresSessionDetailRawRow = Readonly<{
    id: string;
    originKind: string;
    originRunId: string | null;
    originDiscussionId: string | null;
    originDiscussionParticipantSlotId: string | null;
    workDepth: number;
    accountId: string;
    primaryTeamId: string | null;
    seq: number | bigint;
    currentStorageState: string;
    acceptedThroughServerSeq: number | bigint | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | bigint | null;
    createdAt: Date | string;
    updatedAt: Date | string;
    meaningfulActivityAt: Date | string | null;
    archivedAt: Date | string | null;
    cloudCopyLeftAt: Date | string | null;
    encryptionMode: string;
    metadata: string;
    metadataBytes: Uint8Array | Buffer | null;
    metadataVersion: number | bigint;
    metadataLayoutVersion: number | bigint;
    projectKey: string | null;
    workspaceId: string | null;
    botPausedAt: bigint | number | string | null;
    projectKeyNone: boolean;
    ownerMetadata: string | null;
    displayProjectionV1: string | null;
    agentState: string | null;
    agentStateBytes: Uint8Array | Buffer | null;
    agentStateVersion: number | bigint;
    pendingPermissionRequestCount: number | bigint;
    pendingSharedActionConfirmationCount: number | bigint;
    pendingUserActionRequestCount: number | bigint;
    pendingRequestObservedAt: Date | string | null;
    latestTurnId: string | null;
    latestTurnStatus: string | null;
    latestTurnStatusObservedAt: bigint | number | string | null;
    runtimeMachineTarget: Prisma.JsonValue | null;
    lastRuntimeIssue: string | null;
    runtimeActivityState: string;
    runtimeActivityActiveCount: number | bigint;
    runtimeActivityScheduledWake: Prisma.JsonValue | null;
    runtimeActivityObservedAt: bigint | number | string | null;
    runtimeActivityRevision: bigint | number | string;
    latestReadyEventSeq: number | bigint | null;
    latestReadyEventAt: Date | string | null;
    thinking: boolean;
    thinkingAt: Date | string | null;
    pendingCount: number | bigint;
    pendingBlockedCount: number | bigint;
    pending_delivering_input_at: Date | string | null;
    pendingVersion: number | bigint;
    pendingActivationRequestId: string | null;
    pendingActivationRequestedAt: Date | string | null;
    pendingActivationStatus: string | null;
    pendingActivationFailureCode: string | null;
    pendingActivationManagedTarget: Prisma.JsonValue | null;
    responsibleAccountId: string | null;
    active: boolean;
    lastActiveAt: Date | string;
    owner_status: SessionAccessProjectionRow['account']['status'];
    owner_publicKey: string | null;
    owner_encryptionMode: string;
    owner_contentPublicKey: Uint8Array | Buffer | null;
    owner_contentPublicKeySig: Uint8Array | Buffer | null;
    viewer_id: string | null;
    viewer_seq: number | bigint | null;
    viewer_status: SessionAccessProjectionRow['account']['status'] | null;
    viewer_publicKey: string | null;
    viewer_encryptionMode: string | null;
    viewer_contentPublicKey: Uint8Array | Buffer | null;
    viewer_contentPublicKeySig: Uint8Array | Buffer | null;
    responsibleAccount: Prisma.AccountGetPayload<{ select: typeof ACCOUNT_DISPLAY_PROFILE_SELECT }> | null;
    vg_id: string | null;
    vg_effectiveAt: Date | string | null;
    vg_accessLevel: SessionAccessProjectionRow['grants'][number]['accessLevel'] | null;
    vg_canApprovePermissions: boolean | null;
    vg_requiredByTeamPolicy: boolean | null;
    rs_accountId: string | null;
    rs_lastViewedSessionSeq: number | bigint | null;
    rs_unreadSince: Date | string | null;
    af_accountId: string | null;
    af_following: boolean | null;
    af_includeInVoice: boolean | null;
    af_followPolicy: string | null;
    af_notifyOnce: string | null;
    af_hasPersistentFollow: boolean | null;
    is_pinned: boolean;
    sas_accountId: string | null;
    sas_standing: boolean | null;
    sas_remindAt: Date | string | null;
    dke_encryptedDataKey: Uint8Array | Buffer | null;
    viewer_authored_message: boolean;
    has_collective_grant: boolean;
    has_other_direct_share: boolean;
    has_discussions: boolean;
    has_manager_edge: boolean;
    has_team_credential_binding: boolean;
    has_replaced_computer: boolean;
    viewer_has_follow_rules: boolean;
    pending_review_runs: number | bigint;
    latest_failed_turn_anchors: string | null;
    rollback_turns: readonly PostgresSessionDetailRollbackTurnJson[] | string | null;
    pending_run_ids: readonly (string | null)[] | string | null;
    pending_from_others: number | bigint;
    all_turns: readonly PostgresSessionDetailTurnJson[] | string | null;
}>;

const PROVIDER_MODEL_SLOT_KEY_BYTES = Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'provider_model' }));
const FOLLOW_RULE_PREFIX_LIKE = `${SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1}%`;
const EMPTY_MANAGED_SESSIONS = Object.freeze({
    total: 0,
    working: 0,
    needsYou: 0,
    stalled: 0,
    finished: 0,
    attentionPrimary: null,
    archived: 0,
});

const POSTGRES_SESSION_DETAIL_BATCH_SQL = `SELECT
    s."id",
    s."originKind",
    s."originRunId",
    s."originDiscussionId",
    s."originDiscussionParticipantSlotId",
    s."workDepth",
    s."accountId",
    s."primaryTeamId",
    s."seq",
    s."currentStorageState",
    s."acceptedThroughServerSeq",
    s."materializationPublicationId",
    s."materializedThroughSourceAt",
    s."publishedThroughServerSeq",
    s."createdAt",
    s."updatedAt",
    s."meaningfulActivityAt",
    s."archivedAt",
    s."cloudCopyLeftAt",
    s."encryptionMode",
    s."metadata",
    s."metadataBytes",
    s."metadataVersion",
    s."metadataLayoutVersion",
    s."projectKey",
    s."workspaceId",
    s."botPausedAt",
    s."projectKeyNone",
    s."ownerMetadata",
    s."displayProjectionV1",
    CASE WHEN NOT $9::boolean THEN s."agentState" END AS "agentState",
    CASE WHEN NOT $9::boolean THEN s."agentStateBytes" END AS "agentStateBytes",
    s."agentStateVersion",
    s."pendingPermissionRequestCount",
    s."pendingSharedActionConfirmationCount",
    s."pendingUserActionRequestCount",
    s."pendingRequestObservedAt",
    s."latestTurnId",
    s."latestTurnStatus",
    s."latestTurnStatusObservedAt",
    s."runtimeMachineTarget",
    s."lastRuntimeIssue",
    s."runtimeActivityState",
    s."runtimeActivityActiveCount",
    s."runtimeActivityScheduledWake",
    s."runtimeActivityObservedAt",
    s."runtimeActivityRevision",
    s."latestReadyEventSeq",
    s."latestReadyEventAt",
    s."thinking",
    s."thinkingAt",
    s."pendingCount",
    s."pendingBlockedCount",
    CASE WHEN NOT $9::boolean AND s."pendingCount" > 0 THEN (
        SELECT MAX(pm."updatedAt")
        FROM "SessionPendingMessage" pm
        WHERE pm."sessionId" = s."id" AND ${primaryDeliveringInputPostgresSql('pm')}
    ) END AS "pending_delivering_input_at",
    s."pendingVersion",
    s."pendingActivationRequestId",
    s."pendingActivationRequestedAt",
    s."pendingActivationStatus",
    s."pendingActivationFailureCode",
    s."pendingActivationManagedTarget",
    s."responsibleAccountId",
    s."active",
    s."lastActiveAt",
    CAST(owner_acc."status" AS TEXT) AS "owner_status",
    owner_acc."publicKey" AS "owner_publicKey",
    owner_acc."encryptionMode" AS "owner_encryptionMode",
    owner_acc."contentPublicKey" AS "owner_contentPublicKey",
    owner_acc."contentPublicKeySig" AS "owner_contentPublicKeySig",
    viewer_acc."id" AS "viewer_id",
    viewer_acc."seq" AS "viewer_seq",
    CAST(viewer_acc."status" AS TEXT) AS "viewer_status",
    viewer_acc."publicKey" AS "viewer_publicKey",
    viewer_acc."encryptionMode" AS "viewer_encryptionMode",
    viewer_acc."contentPublicKey" AS "viewer_contentPublicKey",
    viewer_acc."contentPublicKeySig" AS "viewer_contentPublicKeySig",
    CASE WHEN resp_acc."id" IS NOT NULL THEN ${postgresAccountDisplayProfileJsonSql("resp_acc")} END AS "responsibleAccount",
    vg."id" AS "vg_id",
    vg."effectiveAt" AS "vg_effectiveAt",
    CAST(vg."accessLevel" AS TEXT) AS "vg_accessLevel",
    vg."canApprovePermissions" AS "vg_canApprovePermissions",
    vg."requiredByTeamPolicy" AS "vg_requiredByTeamPolicy",
    rs."accountId" AS "rs_accountId",
    rs."lastViewedSessionSeq" AS "rs_lastViewedSessionSeq",
    rs."unreadSince" AS "rs_unreadSince",
    af."accountId" AS "af_accountId",
    af."following" AS "af_following",
    af."includeInVoice" AS "af_includeInVoice",
    af."followPolicy" AS "af_followPolicy",
    af."notifyOnce" AS "af_notifyOnce",
    af."hasPersistentFollow" AS "af_hasPersistentFollow",
    (sp."accountId" IS NOT NULL) AS "is_pinned",
    sas."accountId" AS "sas_accountId",
    sas."standing" AS "sas_standing",
    sas."remindAt" AS "sas_remindAt",
    dke."encryptedDataKey" AS "dke_encryptedDataKey",
    EXISTS (
        SELECT 1 FROM "SessionMessage" sm
        WHERE sm."authorAccountId" = $2 AND sm."sessionId" = s."id"
    ) AS "viewer_authored_message",
    EXISTS (
        SELECT 1 FROM "SessionShare" cg
        WHERE cg."sessionId" = s."id" AND cg."principalKind" IN ('team', 'group')
    ) AS "has_collective_grant",
    EXISTS (
        SELECT 1 FROM "SessionShare" og
        INNER JOIN "Account" oga ON oga."id" = og."sharedWithUserId" AND oga."status" = 'active'
        WHERE og."sessionId" = s."id"
          AND og."principalKind" = 'account'
          AND og."sharedWithUserId" <> $2
    ) AS "has_other_direct_share",
    EXISTS (
        SELECT 1 FROM "Discussion" d
        WHERE d."anchorSessionId" = s."id"
    ) AS "has_discussions",
    (
        EXISTS (
            SELECT 1 FROM "SessionFollowEdge" fe
            WHERE fe."relation" = 'manager' AND fe."sourceSessionId" = s."id"
        )
        OR EXISTS (
            SELECT 1 FROM "SessionFollowEdge" fe
            WHERE fe."relation" = 'manager' AND fe."destinationSessionId" = s."id"
        )
    ) AS "has_manager_edge",
    (
        s."accountId" = $2
        AND EXISTS (
            SELECT 1 FROM "SessionTeamCredentialBinding" cb
            WHERE cb."sessionId" = s."id" AND cb."slotKey" = $5
        )
    ) AS "has_team_credential_binding",
    (NOT $9::boolean AND s."accountId" = $2 AND NOT s."active" AND s."archivedAt" IS NULL AND EXISTS (
        SELECT 1 FROM "Machine" m
        WHERE m."id" = s."runtimeMachineTarget"->>'machineId' AND m."accountId" = s."accountId"
          AND m."replacedByMachineId" IS NOT NULL
    )) AS "has_replaced_computer",
    (
        $7::boolean
        AND EXISTS (
            SELECT 1 FROM "UserKVStore" kv
            WHERE kv."accountId" = $2 AND kv."key" LIKE $8
        )
    ) AS "viewer_has_follow_rules",
    COALESCE(ar_cnt."cnt", 0) AS "pending_review_runs",
    (
        SELECT ft."transcriptAnchorsJson"
        FROM "SessionTurn" ft
        WHERE s."latestTurnStatus" = 'failed'
          AND s."latestTurnId" IS NOT NULL
          AND ft."sessionId" = s."id"
          AND ft."turnId" = s."latestTurnId"
          AND ft."status" = 'failed'
        LIMIT 1
    ) AS "latest_failed_turn_anchors",
    rt_agg."rollback_turns",
    pm_agg."pending_run_ids",
    pm_agg."pending_from_others",
    st_agg."all_turns"
FROM "Session" s
INNER JOIN "Account" owner_acc ON owner_acc."id" = s."accountId"
LEFT JOIN "Account" viewer_acc ON viewer_acc."id" = $2
LEFT JOIN "Account" resp_acc ON resp_acc."id" = s."responsibleAccountId"
LEFT JOIN "SessionShare" vg
    ON vg."sessionId" = s."id"
    AND vg."principalKind" = 'account'
    AND vg."sharedWithUserId" = $2
    AND viewer_acc."status" = 'active'
LEFT JOIN "AccountSessionReadState" rs
    ON rs."accountId" = $2 AND rs."sessionId" = s."id"
LEFT JOIN "AccountSessionFollow" af
    ON af."accountId" = $2 AND af."sessionId" = s."id"
LEFT JOIN "SessionPin" sp
    ON sp."accountId" = $2 AND sp."sessionId" = s."id"
LEFT JOIN "SessionAttentionStanding" sas
    ON sas."accountId" = $2 AND sas."sessionId" = s."id"
LEFT JOIN "SessionDataKeyEnvelope" dke
    ON dke."sessionId" = s."id" AND dke."recipientAccountId" = $2
LEFT JOIN (
    SELECT ar."causeSourceSessionId", COUNT(*)::int AS "cnt"
    FROM "AutomationRun" ar
    WHERE ar."causeSourceSessionId" = ANY($1::text[])
      AND ar."causeTriggerKind" = 'sessionLifecycle'::"AutomationTriggerKind"
      AND ar."causeSessionLifecycleEvent" IN (
          'parentTurnCompleted'::"AutomationSessionLifecycleEvent",
          'parentTurnFailed'::"AutomationSessionLifecycleEvent",
          'parentTurnCancelled'::"AutomationSessionLifecycleEvent"
      )
      AND ar."state" = ANY($4::"AutomationRunState"[])
    GROUP BY ar."causeSourceSessionId"
) ar_cnt ON ar_cnt."causeSourceSessionId" = s."id"
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'transcriptAnchorsJson', rt."transcriptAnchorsJson",
        'rollbackState', rt."rollbackState"
    )), '[]'::jsonb) AS "rollback_turns"
    FROM (
        SELECT t."transcriptAnchorsJson", t."rollbackState"
        FROM "SessionTurn" t
        WHERE t."sessionId" = s."id" AND t."rollbackState" = 'eligible'
        ORDER BY t."updatedAt" DESC, t."createdAt" DESC, t."id" DESC
        LIMIT $3
    ) rt
) rt_agg ON TRUE
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(pm."targetExecutionRunId" ORDER BY pm."position" ASC)
            FILTER (WHERE pm."targetExecutionRunId" IS NOT NULL), '[]'::jsonb) AS "pending_run_ids",
        COUNT(*) FILTER (WHERE pm."targetExecutionRunId" IS NULL AND pm."authorAccountId" <> s."accountId"
            AND ${activePendingMessageSql('pm', 'postgres')}) AS "pending_from_others"
    FROM "SessionPendingMessage" pm
    WHERE s."accountId" = $2
      AND (s."pendingVersion" > 0 OR s."pendingCount" > 0)
      AND pm."sessionId" = s."id"
      AND pm."status" = 'queued'
) pm_agg ON TRUE
LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'turnId', st."turnId",
        'agentId', st."agentId",
        'agentTurnId', st."agentTurnId",
        'status', st."status",
        'initiator', st."initiator",
        'workDepth', st."workDepth",
        'workflowInvocationJson', st."workflowInvocationJson",
        'automationLifecycleFactsJson', st."automationLifecycleFactsJson",
        'startedAt', CAST(st."startedAt" AS TEXT),
        'updatedAt', CAST(st."updatedAt" AS TEXT),
        'terminalAt', CAST(st."terminalAt" AS TEXT),
        'lastRuntimeIssueJson', st."lastRuntimeIssueJson",
        'transcriptAnchorsJson', st."transcriptAnchorsJson",
        'usageWaitsJson', st."usageWaitsJson",
        'rollbackState', st."rollbackState",
        'rollbackReason', st."rollbackReason",
        'agentRollbackOrdinal', st."agentRollbackOrdinal",
        'rollbackUpdatedAt', CAST(st."rollbackUpdatedAt" AS TEXT),
        'lastMutationId', st."lastMutationId"
    ) ORDER BY st."updatedAt" ASC, st."createdAt" ASC), '[]'::jsonb) AS "all_turns"
    FROM "SessionTurn" st
    WHERE $6::boolean AND st."sessionId" = s."id"
) st_agg ON TRUE
WHERE s."id" = ANY($1::text[])`;

function toPgDate(value: Date | string): Date {
    return value instanceof Date ? value : new Date(value);
}

function toPgNullableDate(value: Date | string | null): Date | null {
    return value === null ? null : toPgDate(value);
}

function toPgBigInt(value: bigint | number | string): bigint {
    return typeof value === 'bigint' ? value : BigInt(value);
}

function toPgNullableBigInt(value: bigint | number | string | null): bigint | null {
    return value === null ? null : toPgBigInt(value);
}

function toPgNullableBytes(value: Uint8Array | Buffer | null): Uint8Array<ArrayBuffer> | null {
    if (value === null) return null;
    if (value instanceof Uint8Array && value.buffer instanceof ArrayBuffer) {
        return value as Uint8Array<ArrayBuffer>;
    }
    return new Uint8Array(value);
}

const EMPTY_PG_JSON_ARRAY: readonly never[] = Object.freeze([]);

function parsePgJsonArray<T>(raw: readonly T[] | string | null | undefined): readonly T[] {
    if (raw === null || raw === undefined || raw === '[]') return EMPTY_PG_JSON_ARRAY;
    if (typeof raw === 'string') return JSON.parse(raw) as T[];
    return raw.length === 0 ? EMPTY_PG_JSON_ARRAY : raw;
}

type DecodedPostgresDetailRow = V2SessionListRow & Readonly<{
    account: V2SessionListRow['account'] & Readonly<{
        publicKey: string | null;
        encryptionMode: string;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>;
}>;

function hydratePostgresSessionDetailRow(raw: PostgresSessionDetailRawRow, userId: string): DecodedPostgresDetailRow {
    const rawRollbackTurns = parsePgJsonArray(raw.rollback_turns);
    const rollbackTurns = rawRollbackTurns.length === 0
        ? []
        : rawRollbackTurns.map(turn => ({
            transcriptAnchorsJson: turn.transcriptAnchorsJson,
            rollbackState: turn.rollbackState,
        }));
    const grants: SessionAccessProjectionRow['grants'] = raw.vg_id !== null && raw.vg_accessLevel !== null
        ? [{
            id: raw.vg_id,
            principalKind: 'account',
            accountId: userId,
            teamId: null,
            teamGroupId: null,
            effectiveAt: toPgNullableDate(raw.vg_effectiveAt),
            accessLevel: raw.vg_accessLevel,
            canApprovePermissions: raw.vg_canApprovePermissions === true,
            requiredByTeamPolicy: raw.vg_requiredByTeamPolicy === true,
            account: { status: raw.viewer_status ?? 'active' },
            team: null,
            teamGroup: null,
        }]
        : [];
    const viewerDataKey = toPgNullableBytes(raw.dke_encryptedDataKey);
    const rowWithBytes = {
        id: raw.id,
        originKind: raw.originKind,
        originRunId: raw.originRunId,
        originDiscussionId: raw.originDiscussionId,
        originDiscussionParticipantSlotId: raw.originDiscussionParticipantSlotId,
        workDepth: Number(raw.workDepth),
        accountId: raw.accountId,
        primaryTeamId: raw.primaryTeamId,
        seq: Number(raw.seq),
        currentStorageState: raw.currentStorageState,
        acceptedThroughServerSeq: raw.acceptedThroughServerSeq === null ? null : Number(raw.acceptedThroughServerSeq),
        materializationPublicationId: raw.materializationPublicationId,
        materializedThroughSourceAt: toPgNullableBigInt(raw.materializedThroughSourceAt),
        publishedThroughServerSeq: raw.publishedThroughServerSeq === null ? null : Number(raw.publishedThroughServerSeq),
        createdAt: toPgDate(raw.createdAt),
        updatedAt: toPgDate(raw.updatedAt),
        meaningfulActivityAt: toPgNullableDate(raw.meaningfulActivityAt),
        archivedAt: toPgNullableDate(raw.archivedAt),
        cloudCopyLeftAt: toPgNullableDate(raw.cloudCopyLeftAt),
        encryptionMode: raw.encryptionMode,
        metadata: raw.metadata,
        metadataBytes: toPgNullableBytes(raw.metadataBytes),
        metadataVersion: Number(raw.metadataVersion),
        metadataLayoutVersion: Number(raw.metadataLayoutVersion),
        projectKey: raw.projectKey,
        workspaceId: raw.workspaceId,
        botPausedAt: toPgNullableBigInt(raw.botPausedAt),
        projectKeyNone: raw.projectKeyNone,
        ownerMetadata: raw.ownerMetadata,
        displayProjectionV1: raw.displayProjectionV1,
        agentState: raw.agentState,
        agentStateBytes: toPgNullableBytes(raw.agentStateBytes),
        agentStateVersion: Number(raw.agentStateVersion),
        pendingPermissionRequestCount: Number(raw.pendingPermissionRequestCount),
        pendingSharedActionConfirmationCount: Number(raw.pendingSharedActionConfirmationCount),
        pendingUserActionRequestCount: Number(raw.pendingUserActionRequestCount),
        pendingRequestObservedAt: toPgNullableDate(raw.pendingRequestObservedAt),
        latestTurnId: raw.latestTurnId,
        latestTurnStatus: raw.latestTurnStatus,
        latestTurnStatusObservedAt: toPgNullableBigInt(raw.latestTurnStatusObservedAt),
        runtimeMachineTarget: raw.runtimeMachineTarget,
        lastRuntimeIssue: raw.lastRuntimeIssue,
        runtimeActivityState: raw.runtimeActivityState,
        runtimeActivityActiveCount: Number(raw.runtimeActivityActiveCount),
        runtimeActivityScheduledWake: raw.runtimeActivityScheduledWake,
        runtimeActivityObservedAt: toPgNullableBigInt(raw.runtimeActivityObservedAt),
        runtimeActivityRevision: toPgBigInt(raw.runtimeActivityRevision),
        latestReadyEventSeq: raw.latestReadyEventSeq === null ? null : Number(raw.latestReadyEventSeq),
        latestReadyEventAt: toPgNullableDate(raw.latestReadyEventAt),
        thinking: raw.thinking,
        thinkingAt: toPgNullableDate(raw.thinkingAt),
        pendingCount: Number(raw.pendingCount),
        pendingBlockedCount: Number(raw.pendingBlockedCount),
        pendingVersion: Number(raw.pendingVersion),
        pendingActivationRequestId: raw.pendingActivationRequestId,
        pendingActivationRequestedAt: toPgNullableDate(raw.pendingActivationRequestedAt),
        pendingActivationStatus: raw.pendingActivationStatus,
        pendingActivationFailureCode: raw.pendingActivationFailureCode,
        pendingActivationManagedTarget: raw.pendingActivationManagedTarget,
        responsibleAccountId: raw.responsibleAccountId,
        responsibleAccount: raw.responsibleAccount,
        active: raw.active,
        lastActiveAt: toPgDate(raw.lastActiveAt),
        account: {
            status: raw.owner_status,
            publicKey: raw.owner_publicKey,
            encryptionMode: raw.owner_encryptionMode,
            contentPublicKey: toPgNullableBytes(raw.owner_contentPublicKey),
            contentPublicKeySig: toPgNullableBytes(raw.owner_contentPublicKeySig),
        },
        grants,
        turns: rollbackTurns,
        messages: raw.viewer_authored_message ? [{ id: '1' }] : [],
        accountReadStates: raw.rs_accountId !== null ? [{
            accountId: raw.rs_accountId,
            lastViewedSessionSeq: Number(raw.rs_lastViewedSessionSeq),
            unreadSince: toPgNullableDate(raw.rs_unreadSince),
        }] : [],
        accountFollows: raw.af_accountId !== null ? [{
            accountId: raw.af_accountId,
            following: raw.af_following === true,
            includeInVoice: raw.af_includeInVoice === true,
            followPolicy: raw.af_followPolicy,
            notifyOnce: raw.af_notifyOnce,
            hasPersistentFollow: raw.af_hasPersistentFollow === true,
        }] : [],
        sessionPins: raw.is_pinned ? [{ accountId: userId }] : [],
        sessionAttentionStandings: raw.sas_accountId !== null ? [{
            accountId: raw.sas_accountId,
            standing: raw.sas_standing === true,
            remindAt: toPgNullableDate(raw.sas_remindAt),
        }] : [],
        dataKeyEnvelopes: viewerDataKey !== null && raw.viewer_id !== null ? [{
            encryptedDataKey: viewerDataKey,
            recipientAccount: {
                id: raw.viewer_id,
                publicKey: raw.viewer_publicKey,
                encryptionMode: raw.viewer_encryptionMode,
                contentPublicKey: toPgNullableBytes(raw.viewer_contentPublicKey),
                contentPublicKeySig: toPgNullableBytes(raw.viewer_contentPublicKeySig),
            },
        }] : [],
    };
    return decodeSessionStoredContent(rowWithBytes) as unknown as DecodedPostgresDetailRow;
}

function hydratePostgresTurnRow(raw: PostgresSessionDetailTurnJson): SessionTurnStoredRow {
    return {
        turnId: raw.turnId,
        agentId: raw.agentId,
        agentTurnId: raw.agentTurnId,
        status: raw.status,
        initiator: raw.initiator,
        workDepth: Number(raw.workDepth),
        workflowInvocationJson: raw.workflowInvocationJson,
        automationLifecycleFactsJson: raw.automationLifecycleFactsJson,
        startedAt: BigInt(raw.startedAt),
        updatedAt: BigInt(raw.updatedAt),
        terminalAt: raw.terminalAt === null ? null : BigInt(raw.terminalAt),
        lastRuntimeIssueJson: raw.lastRuntimeIssueJson,
        transcriptAnchorsJson: raw.transcriptAnchorsJson,
        usageWaitsJson: raw.usageWaitsJson,
        rollbackState: raw.rollbackState,
        rollbackReason: raw.rollbackReason,
        agentRollbackOrdinal: raw.agentRollbackOrdinal,
        rollbackUpdatedAt: raw.rollbackUpdatedAt === null ? null : BigInt(raw.rollbackUpdatedAt),
        lastMutationId: raw.lastMutationId,
    };
}

function parseQueuedPendingRunIds(raw: PostgresSessionDetailRawRow['pending_run_ids']): string[] {
    const parsedCandidates = parsePgJsonArray(raw);
    if (parsedCandidates.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of parsedCandidates) {
        const parsed = ExecutionRunIdSchema.safeParse(candidate);
        if (!parsed.success || seen.has(parsed.data)) continue;
        seen.add(parsed.data);
        out.push(parsed.data);
    }
    return out;
}

function canUsePostgresSessionDetailFastPath(
    input: SessionDetailInput & Readonly<{ underSessionId?: string }>,
    reader: unknown,
): reader is Pick<Tx, '$queryRawUnsafe'> {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres'
        && typeof reader === 'object'
        && reader !== null
        && typeof (reader as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === 'function'
        && input.underSessionId === undefined
        && input.authentication.sessionRuntimePrincipal === undefined
        && !input.authentication.contentDisclosureSessionId
        && input.usageProjection !== true
        && input.runtimeSnapshot !== true
        && input.finishedTurn !== true
        && input.peerWake !== true;
}

type PostgresSessionDetailFastBatchOutcome = Readonly<{
    captured: Map<string, SessionDetailCapture>;
    ruleReceiverCounts: ReadonlyMap<string, number> | null;
    ruleBoundaries: ReadonlyMap<string, readonly SessionRuleReadBoundary[]>;
}>;

/**
 * Single-statement PostgreSQL MVCC read for ordinary personal & direct-shared Session
 * details (and optional turns + empty private-rule projection). Falls back cleanly to
 * `null` for team/group grants, anchored discussions, manager relations, pending
 * activation publications, team credential bindings, computer bindings, or custom
 * account follow rules.
 */
async function tryReadSessionDetailsBatchPostgres(params: Readonly<{
    batch: readonly string[];
    input: SessionDetailInput & Readonly<{ underSessionId?: string }>;
    snapshot?: Readonly<{ tx?: Tx; transcriptAccess?: Map<string, SessionTranscriptAccessWitness> }>;
    includeRuleProjectionForBatch?: boolean;
}>): Promise<PostgresSessionDetailFastBatchOutcome | null> {
    const { batch, input, snapshot } = params;
    const targetClient = snapshot?.tx ?? db;
    if (!canUsePostgresSessionDetailFastPath(input, targetClient)) return null;

    const { userId, authentication } = input;
    const accessMode = input.accessProjectionVersion === 1 ? 'effective_access_v1' : 'legacy_owner_or_direct';
    const includeTurns = input.turnResults !== undefined;
    const checkFollowRules = input.includePrivateRuleProjection !== false || params.includeRuleProjectionForBatch === true;

    const executeQuery = (client: Tx) => client.$queryRawUnsafe<PostgresSessionDetailRawRow[]>(
        POSTGRES_SESSION_DETAIL_BATCH_SQL,
        [...batch],
        userId,
        resolveSessionRollbackEligibleTurnRelationLimit(),
        [...AUTOMATION_RUN_NON_TERMINAL_STATES],
        PROVIDER_MODEL_SLOT_KEY_BYTES,
        includeTurns,
        checkFollowRules,
        FOLLOW_RULE_PREFIX_LIKE,
        input.ownerMetadataOnly === true,
    );

    const rawRows = snapshot?.tx
        ? await executeQuery(snapshot.tx)
        : await inReadSnapshot(executeQuery, { singleStatementRead: true });

    const result = new Map<string, SessionDetailCapture>();
    if (rawRows.length === 0) {
        if (snapshot?.transcriptAccess) {
            for (const id of batch) snapshot.transcriptAccess.set(id, null);
        }
        for (const id of batch) {
            result.set(id, { kind: 'response', response: { status: 404, body: { error: 'Session not found' } } });
        }
        return { captured: result, ruleReceiverCounts: null, ruleBoundaries: new Map() };
    }

    const first = rawRows[0]!;
    // Missing viewer Account falls back so readSessionObservationCursorInTx preserves its exact error.
    if (first.viewer_id === null) return null;
    if (checkFollowRules && first.viewer_has_follow_rules) return null;

    for (const raw of rawRows) {
        if (
            raw.has_collective_grant
            || raw.has_discussions
            || raw.has_manager_edge || raw.has_replaced_computer
            || (raw.accountId === userId && raw.pendingActivationStatus !== null)
            || (raw.accountId === userId && raw.has_team_credential_binding)
            || hasSessionComputerBindingCandidate(raw, userId)
            || (raw.responsibleAccountId !== null && raw.responsibleAccount === null)
        ) {
            return null;
        }
    }

    const observationCursor = authentication.authority === 'present_user'
        ? Number(first.viewer_seq)
        : undefined;

    let ruleReceiverCounts: ReadonlyMap<string, number> | null = null;
    if (checkFollowRules && !(authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(authentication.apiTokenGrant))) {
        const viewerActive = first.viewer_status !== null && isActiveHomeAccountStatus(first.viewer_status);
        if (viewerActive) {
            const viewerCurrentness = deriveAccountEncryptionCurrentnessFromRow({
                publicKey: first.viewer_publicKey,
                encryptionMode: first.viewer_encryptionMode,
                contentPublicKey: toPgNullableBytes(first.viewer_contentPublicKey),
                contentPublicKeySig: toPgNullableBytes(first.viewer_contentPublicKeySig),
            });
            if (viewerCurrentness.status === 'ready') {
                ruleReceiverCounts = new Map<string, number>();
            }
        }
    }

    const rawById = new Map(rawRows.map(raw => [raw.id, raw] as const));
    const rows = rawRows.map(raw => hydratePostgresSessionDetailRow(raw, userId));
    // All collective grants were ruled out above and there is no runtime/disclosure principal,
    // so canonical access resolution runs 0 SQL queries and guarantees 100% access parity.
    const combined = (input.turnResults || snapshot?.transcriptAccess)
        ? await resolveSessionAccessCapabilitiesForRowsInTx(targetClient as Tx, { accountId: userId, authentication }, rows,
            [{ accessMode }, { capability: 'readTranscript' }])
        : undefined;
    const admissions = combined?.[0]
        ?? await resolveSessionAccessForRowsInTx(targetClient as Tx, { accountId: userId, authentication, accessMode }, rows);

    if (snapshot?.transcriptAccess && combined) {
        for (const id of batch) snapshot.transcriptAccess.set(id, null);
        for (const row of rows) {
            const decision = combined[1]?.get(row.id);
            if (decision) snapshot.transcriptAccess.set(row.id, { row, decision });
        }
    }

    const candidates = rows.filter(session => admissions.get(session.id)?.status === 'allowed'
        && (session.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1 || input.storedContentCompatibility.supportsCurrentProtocol));

    for (const id of batch) {
        const admission = admissions.get(id);
        result.set(id, {
            kind: 'response',
            response: !admission || admission.status !== 'allowed'
                ? sessionDetailDenial(admission)
                : { status: 426, body: input.storedContentCompatibility.upgradeRequired ?? buildAccountStoredContentUpgradeRequired() },
        });
    }

    if (candidates.length === 0) {
        return { captured: result, ruleReceiverCounts, ruleBoundaries: new Map() };
    }

    const discussionFacts = new Map(candidates.map(session => [session.id, QUIET_SESSION_PERSONAL_DISCUSSION_FACTS] as const));
    const latestFailureSequences = new Map<string, number>();
    for (const candidate of candidates) {
        const raw = rawById.get(candidate.id)!;
        if (raw.latest_failed_turn_anchors) {
            const seq = parseStoredSessionTurnTranscriptAnchors(raw.latest_failed_turn_anchors)?.endSeqInclusive;
            if (typeof seq === 'number') latestFailureSequences.set(candidate.id, seq);
        }
    }

    const ownerModes = new Map<string, ReturnType<typeof deriveSessionMetadataOwnerAccountMode>>();
    const includeReceivedRuleCount = input.includePrivateRuleProjection !== false && ruleReceiverCounts !== null;
    const supporterEnabled = await readSessionResponsibilitySupporterDecision(candidates, { tx: snapshot?.tx });

    const boundSessions = await readExternalLinkedInputAuthority(candidates, userId, targetClient);
    for (const session of candidates) {
        try {
            const admission = admissions.get(session.id)!;
            if (admission.status !== 'allowed') continue;
            const raw = rawById.get(session.id)!;
            if (requiresSessionMetadataOwnerAccountMode({ session }) && !ownerModes.has(session.accountId)) {
                ownerModes.set(session.accountId, deriveSessionMetadataOwnerAccountMode(session.account));
            }
            const hasOtherNamedCollaborator = (raw.owner_status === 'active' && raw.accountId !== userId)
                || (isSessionTranscriptShareable(session) && raw.has_other_direct_share);
            const mapped = mapV2SessionListRow({
                row: { ...session, pendingFromOthersCount: Number(raw.pending_from_others) },
                externalLinkedRuntimeBound: boundSessions.has(session.id),
                supporterEnabled,
                userId,
                ownerAccountMode: ownerModes.get(session.accountId),
                discussionFacts,
                latestFailureSequences,
                hasOtherNamedCollaborator,
                effectiveAccess: admission.access,
                accessMode,
                omitViewer: input.ownerMetadataOnly,
                includeRuntimePlacement: true,
            });
            if (input.ownerMetadataOnly) {
                result.set(session.id, { kind: 'found', session: assembleSessionOwnerMetadataDetail(mapped), observationCursor });
                continue;
            }
            const isOwner = admission.access.level === 'owner';
            const receivedRuleCount = includeReceivedRuleCount && ruleReceiverCounts !== null && session.accountId === userId
                ? ruleReceiverCounts.get(session.id) ?? 0
                : undefined;
            const baseRecord = isOwner
                ? {
                    acceptedTeamCredentialBinding: null,
                    primaryTeamId: session.primaryTeamId ?? null,
                    ...mapped,
                    managedSessions: { ...EMPTY_MANAGED_SESSIONS },
                    pendingReviewRuns: Number(raw.pending_review_runs),
                    ...(receivedRuleCount !== undefined ? { receivedRuleCount } : {}),
                    pendingExecutionRunIds: parseQueuedPendingRunIds(raw.pending_run_ids),
                }
                : {
                    ...mapped,
                    managedSessions: { ...EMPTY_MANAGED_SESSIONS },
                    pendingReviewRuns: Number(raw.pending_review_runs),
                    ...(receivedRuleCount !== undefined ? { receivedRuleCount } : {}),
                };
            const normalizedBaseRecord = 'manager' in baseRecord
                ? (({ manager: _omitted, ...rest }) => rest)(baseRecord as typeof baseRecord & { manager?: unknown })
                : baseRecord;
            const payload = {
                session: assembleProjectedSessionRecord({
                    ...normalizedBaseRecord,
                    ...(mapped.pendingCount === undefined ? {}
                        : { pendingDeliveringInputAt: toPgNullableDate(raw.pending_delivering_input_at)?.getTime() ?? null }),
                }),
            };
            result.set(session.id, { kind: 'found', session: payload.session, observationCursor });
        } catch (error) {
            result.set(session.id, sessionDetailFailure(error));
        }
    }

    if (input.turnResults) {
        const canReadConnectedAccountReferences = canReadSessionConnectedAccountReferences(authentication);
        const rowsById = new Map(rows.map(row => [row.id, row] as const));
        for (const id of batch) {
            if (result.get(id)?.kind !== 'found') continue;
            try {
                const row = rowsById.get(id);
                const decision = combined?.[1]?.get(id);
                if (!row || decision?.status !== 'allowed') {
                    input.turnResults.set(id, { status: 'fulfilled', value: { status: 404, body: { error: 'Session not found' } } });
                    continue;
                }
                const raw = rawById.get(id)!;
                const storedTurns = parsePgJsonArray(raw.all_turns).map(hydratePostgresTurnRow);
                input.turnResults.set(id, {
                    status: 'fulfilled',
                    value: { status: 200, body: projectSessionTurnsBody(row, storedTurns, canReadConnectedAccountReferences && decision.access.level === 'owner') },
                });
            } catch (reason) {
                input.turnResults.set(id, { status: 'rejected', reason });
            }
        }
    }

    return { captured: result, ruleReceiverCounts, ruleBoundaries: new Map() };
}

export type SessionBatchPostgresSingleStatementResult = Readonly<{
    details: Map<string, PromiseSettledResult<SessionDetailResponse>>;
    turnResults?: Map<string, PromiseSettledResult<SessionTurnsReadResponse>>;
    ruleProjection?: Readonly<{
        receiverCounts: ReadonlyMap<string, number> | null;
        boundaries: ReadonlyMap<string, readonly SessionRuleReadBoundary[]>;
    }>;
}>;

/**
 * Single-statement PostgreSQL MVCC batch loader (`tx = 0, sql = 1, orm = 1`) for
 * `POST /v2/sessions/read-batch` when reading ordinary snapshots (with optional turns
 * and private rule projection, without messages or initialTranscript). Returns `null`
 * whenever any session requires fallback to the multi-statement `inReadSnapshot` path.
 */
export async function tryReadSessionBatchPostgresSingleStatement(input: Readonly<{
    userId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
    accessProjectionVersion?: number;
    storedContentCompatibility: AccountStoredContentCompatibilityEvaluation;
    underSessionId?: string;
    runtimeSnapshot?: boolean;
    ownerMetadataOnly?: boolean;
    includeTurns: boolean;
}>): Promise<SessionBatchPostgresSingleStatementResult | null> {
    const ids = [...new Set(input.sessionIds)];
    if (ids.length === 0 || ids.length > SESSION_ACCESS_SESSION_BATCH_SIZE) return null;
    if (input.accessProjectionVersion !== undefined && input.accessProjectionVersion !== 1) return null;
    const turnResults = input.includeTurns
        ? new Map<string, PromiseSettledResult<SessionTurnsReadResponse>>()
        : undefined;
    const detailInput: SessionDetailInput & Readonly<{ underSessionId?: string }> = {
        userId: input.userId,
        authentication: input.authentication,
        accessProjectionVersion: input.accessProjectionVersion,
        storedContentCompatibility: input.storedContentCompatibility,
        underSessionId: input.underSessionId,
        includePrivateRuleProjection: false,
        runtimeSnapshot: input.runtimeSnapshot,
        ownerMetadataOnly: input.ownerMetadataOnly,
        ...(turnResults ? { turnResults } : {}),
    };
    const fast = await tryReadSessionDetailsBatchPostgres({
        batch: ids,
        input: detailInput,
        includeRuleProjectionForBatch: true,
    });
    if (!fast) return null;
    const details = new Map<string, PromiseSettledResult<SessionDetailResponse>>();
    let hasAdmittedViewer = false;
    for (const [id, row] of fast.captured) {
        if (row.kind === 'error') {
            details.set(id, { status: 'rejected', reason: row.error });
        } else if (row.kind === 'found') {
            if (row.session.viewer) hasAdmittedViewer = true;
            details.set(id, {
                status: 'fulfilled',
                value: {
                    status: 200,
                    body: {
                        session: row.session,
                        ...(row.observationCursor !== undefined ? { observationCursor: row.observationCursor } : {}),
                    },
                },
            });
        } else {
            details.set(id, { status: 'fulfilled', value: row.response });
        }
    }
    return {
        details,
        ...(turnResults ? { turnResults } : {}),
        ...(hasAdmittedViewer ? {
            ruleProjection: {
                receiverCounts: fast.ruleReceiverCounts,
                boundaries: fast.ruleBoundaries,
            },
        } : {}),
    };
}

/** One canonical detail owner: fact families are loaded per transport batch, never per Session. */
export async function readSessionDetails(input: SessionDetailInput & Readonly<{ sessionIds: readonly string[]; underSessionId?: string }>,
    snapshot?: Readonly<{ tx?: Tx; transcriptAccess?: Map<string, SessionTranscriptAccessWitness> }>,
): Promise<ReadonlyMap<string, PromiseSettledResult<SessionDetailResponse>>> {
    const results = new Map<string, PromiseSettledResult<SessionDetailResponse>>();
    const ids = [...new Set(input.sessionIds)];
    if (ids.length === 0) return results;
    if (input.accessProjectionVersion !== undefined && input.accessProjectionVersion !== 1) {
        for (const id of ids) results.set(id, { status: 'fulfilled', value: { status: 426, body: {
            kind: 'update_required', operation: 'session.detail', component: 'client', reason: 'access_projection_version_unsupported',
        } } });
        return results;
    }
    const { userId, authentication } = input;
    const accessMode = input.accessProjectionVersion === 1 ? 'effective_access_v1' : 'legacy_owner_or_direct';
    const admissionInput = { accountId: userId, authentication, accessMode } as const;
    const runtimeManagedSubtree = input.underSessionId !== undefined && authentication.sessionRuntimePrincipal !== undefined;
    const viewAccess = (sessionId: string) => projectSessionRuntimeManagedSubtreeAccess({ accountId: userId, sessionId });
    // The graph/access owner supplies the corpus, including current runtime proof.
    // This never changes the exact-detail authority of a runtime credential.
    const readManagedIds = async (tx: Tx, sessionIds: readonly string[]) => input.underSessionId === undefined ? null : new Set(
        await readSessionManagedSubtreeSessionIdsInTx(tx, { accountId: userId, rootSessionId: input.underSessionId,
            authentication, sessionIds, ...(runtimeManagedSubtree ? { allowSessionRuntimeManagedSubtreeRead: true as const } : {}) }));
    const capture = <T>(read: (tx: Tx) => Promise<T>) => snapshot?.tx ? read(snapshot.tx) : captureReadSnapshot(read);
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        try {
            const fast = await tryReadSessionDetailsBatchPostgres({ batch, input, snapshot });
            const captured = fast ? fast.captured : await capture(async (tx): Promise<Map<string, SessionDetailCapture>> => {
                const observationCursor = await readSessionObservationCursorInTx(tx, userId, authentication);
                const managedIds = await readManagedIds(tx, batch);
                const verifiedSessionRuntimePrincipal = authentication.sessionRuntimePrincipal !== undefined;
                // Runtime credentials never acquire their hosting Account's private facts; a runtime snapshot never reads them.
                const omitViewer = verifiedSessionRuntimePrincipal || input.runtimeSnapshot === true || input.ownerMetadataOnly === true;
                const ruleRows = omitViewer || input.includePrivateRuleProjection === false ? null
                    : await readAccountFollowRuleProjectionRowsInTx(tx, { accountId: userId, authentication });
                const result = new Map<string, SessionDetailCapture>();
                // A shared transcript read can use Team grants even when detail itself is owner/direct only.
                const includeTranscriptAccess = !runtimeManagedSubtree && Boolean(input.turnResults || snapshot?.transcriptAccess);
                const accessContext: SessionAccessProjectionContext = accessMode === 'legacy_owner_or_direct' && !includeTranscriptAccess
                    ? { mode: accessMode }
                    : await readSessionAccessProjectionContextInTx(tx, [userId]);
                const rows = await findV2SessionDetailRowsInTx(tx, { ...input, omitViewer, ...accessContext,
                    sessionIds: managedIds ? batch.filter(id => managedIds.has(id)) : batch });
                const combined = includeTranscriptAccess
                    ? await resolveSessionAccessCapabilitiesForRowsInTx(tx, { accountId: userId, authentication }, rows,
                        [{ accessMode }, { capability: 'readTranscript' }]) : undefined;
                const admissions = runtimeManagedSubtree
                    ? new Map<string, SessionAccessOperationDecision>(rows.map(row => [row.id, { status: 'allowed', access: viewAccess(row.id) }]))
                    : combined?.[0] ?? await resolveSessionAccessForRowsInTx(tx, admissionInput, rows);
                // The explicit messages component may be allowed even if detail or its
                // stored-content projection is denied. Carry its own capability decision.
                if (snapshot?.transcriptAccess && combined) {
                    for (const id of batch) snapshot.transcriptAccess.set(id, null);
                    for (const row of rows) {
                        const decision = combined[1]?.get(row.id);
                        if (decision) snapshot.transcriptAccess.set(row.id, { row, decision });
                    }
                }
                let candidates = rows.filter(session => admissions.get(session.id)?.status === 'allowed'
                    && (session.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1 || input.storedContentCompatibility.supportsCurrentProtocol));
                for (const id of batch) {
                    const admission = admissions.get(id);
                    result.set(id, { kind: 'response', response: !admission || admission.status !== 'allowed'
                        ? sessionDetailDenial(admission)
                        : { status: 426, body: input.storedContentCompatibility.upgradeRequired ?? buildAccountStoredContentUpgradeRequired() } });
                }
                if (!candidates.length) return result;
                if (input.usageProjection) {
                    const documents = await readUsageDetailDocumentsInTx(tx, candidates.map(session => session.id));
                    candidates = candidates.map(session => ({ ...session, ...documents.get(session.id) }));
                }
                if (!omitViewer) candidates = await attachSessionPendingFromOthersInTx(tx, candidates, [userId]);
                const discussionFacts = omitViewer ? undefined : await readSessionListViewerDiscussionFacts(candidates, userId, authentication, tx);
                const latestFailureSequences = omitViewer ? undefined : await loadSessionLatestFailureSequencesInTx(tx, candidates);
                const ruleReadStates = omitViewer || input.includePrivateRuleProjection === false ? undefined
                    : await loadSessionRuleReadStatesInTx(tx, { accountId: userId, authentication, rows: candidates, ruleRows });
                const otherNamed = runtimeManagedSubtree || input.runtimeSnapshot || input.ownerMetadataOnly
                    ? undefined : await readSessionListOtherNamedCollaboratorFacts(candidates, userId, tx);
                const ownerModes = new Map<string, ReturnType<typeof deriveSessionMetadataOwnerAccountMode>>();
                const supporterEnabled = await readSessionResponsibilitySupporterDecision(candidates, { tx });
                const boundSessions = await readExternalLinkedInputAuthority(candidates, userId, tx);
                const mapped = candidates.flatMap(session => {
                    try {
                        const admission = admissions.get(session.id)!;
                        if (admission.status !== 'allowed') return [];
                        if (requiresSessionMetadataOwnerAccountMode({ session }) && !ownerModes.has(session.accountId)) {
                            ownerModes.set(session.accountId, deriveSessionMetadataOwnerAccountMode(session.account));
                        }
                        return [mapV2SessionListRow({ row: session, userId, supporterEnabled,
                            externalLinkedRuntimeBound: boundSessions.has(session.id),
                            ownerAccountMode: ownerModes.get(session.accountId),
                            discussionFacts, latestFailureSequences, ruleReadStates,
                            defaultFollowPreferences: readAccountDefaultFollowPreferences(ruleRows),
                            hasOtherNamedCollaborator: otherNamed?.get(session.id), effectiveAccess: admission.access, accessMode, omitViewer,
                            includeRuntimePlacement: !input.runtimeSnapshot,
                            ...(input.usageProjection ? { onMetadataDocumentProjection: descriptor =>
                                input.onUsageStateAdmission?.(session.id, descriptor.agentStateDocument === 'omitted') } : {}) })];
                    } catch (error) { result.set(session.id, sessionDetailFailure(error)); return []; }
                });
                if (input.ownerMetadataOnly) {
                    for (const row of mapped) {
                        result.set(row.id, { kind: 'found', session: assembleSessionOwnerMetadataDetail(row), observationCursor });
                    }
                    return result;
                }
                const projected = runtimeManagedSubtree ? mapped : await projectSessionManagerForRowsInTx(tx, { ...admissionInput, sessions: mapped,
                    ruleReceiverCounts: projectAccountFollowRuleReceiverCounts(ruleRows), nowMs: Date.now(),
                    includeManagedSessionCapacity: input.includeManagedSessionCapacity });
                const ownerIds = projected.filter(session => {
                    const admission = admissions.get(session.id);
                    return admission?.status === 'allowed' && admission.access.level === 'owner';
                }).map(session => session.id);
                const candidatesById = new Map(candidates.map(row => [row.id, row] as const));
                // Run-targeted and main pending enqueues both monotonically advance `pendingVersion`.
                // Sessions with `pendingVersion === 0 && pendingCount === 0` cannot have queued targets.
                const pendingTargetOwnerIds = ownerIds.filter(id => {
                    const candidate = candidatesById.get(id);
                    return !candidate || candidate.pendingVersion > 0 || candidate.pendingCount > 0;
                });
                const targets = pendingTargetOwnerIds.length > 0
                    ? await listQueuedExecutionRunPendingTargetsForSessions({ accountId: userId, sessionIds: pendingTargetOwnerIds, reader: tx })
                    : [];
                const pendingRuns = new Map<string, string[]>();
                for (const target of targets) {
                    const runs = pendingRuns.get(target.sessionId) ?? [];
                    runs.push(target.runId);
                    pendingRuns.set(target.sessionId, runs);
                }
                const finishedTurnRows = input.finishedTurn && ownerIds.length
                    ? ownerIds.flatMap(id => {
                        const candidate = candidatesById.get(id);
                        // Both detail selects include SESSION_FINISHED_TURN_SELECT when requested.
                        return candidate ? [candidate as Prisma.SessionGetPayload<{ select: typeof SESSION_FINISHED_TURN_SELECT }>] : [];
                    })
                    : undefined;
                const finishedTurnIds = input.finishedTurn && ownerIds.length
                    ? await readSessionFinishedTurnsInTx(tx,
                        finishedTurnRows && finishedTurnRows.length === ownerIds.length
                            ? finishedTurnRows
                            : await (async () => {
                                const fetched: Array<Prisma.SessionGetPayload<{ select: typeof SESSION_FINISHED_TURN_SELECT }>> = [];
                                for (const chunk of portableQueryChunks({ values: ownerIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                                    fetched.push(...await tx.session.findMany({
                                        where: { id: { in: [...chunk] } },
                                        select: SESSION_FINISHED_TURN_SELECT,
                                    }));
                                }
                                return fetched;
                            })(),
                        Date.now(), { recoverFromSnapshot: true })
                    : undefined;
                const launchFactIds = input.runtimeSnapshot ? [] : ownerIds;
                const bindings = await readAcceptedSessionTeamCredentialProviderModelBindingsInTx(tx, launchFactIds);
                // Reuse the already-loaded `pendingActivationStatus` column so sessions with no
                // pending activation avoid a duplicate `SELECT ... FROM "Session"` round-trip.
                const activationCandidateIds = launchFactIds.filter(id => {
                    const candidate = candidatesById.get(id);
                    return !candidate || !('pendingActivationStatus' in candidate) || candidate.pendingActivationStatus != null;
                });
                const activations = activationCandidateIds.length > 0
                    ? await loadPendingActivationPublicationsInTx(tx, activationCandidateIds)
                    : new Map<string, Awaited<ReturnType<typeof loadPendingActivationPublicationsInTx>> extends ReadonlyMap<string, infer V> ? V : never>();
                const owners = new Set(ownerIds);
                const workflowOriginBindings = input.runtimeSnapshot && !verifiedSessionRuntimePrincipal && ownerIds.length
                    ? await readWorkflowOriginSessionBindingsInTx(tx, { accountId: userId, sessionIds: ownerIds })
                    : undefined;
                // Owner detail: the Team context a Fork child is created in, as Home holds it.
                const teamContexts = new Map(candidates.map(row => [row.id, row.primaryTeamId] as const));
                const computerBindings = await readSessionComputerBindingsInTx(tx, {
                    accountId: userId,
                    sessions: omitViewer ? [] : projected.flatMap(session => {
                        const candidate = candidatesById.get(session.id);
                        return candidate ? [candidate] : [];
                    }),
                });
                const continuations = omitViewer ? undefined
                    : await readSessionReplacementContinuationsInTx(tx, userId, candidates);
                const deliveringInputs = await readPrimaryDeliveringInputAtInTx(tx, omitViewer ? [] : projected
                    .filter(session => (session.pendingCount ?? 0) > 0)
                    .map(session => session.id));
                for (const session of projected) {
                    try {
                        const binding = bindings.get(session.id);
                        if (binding?.status === 'rejected') throw binding.reason;
                        const computerMachineBinding = computerBindings.get(session.id);
                        const wakeCandidate = input.peerWake && batch.length === 1 && !omitViewer
                            ? candidatesById.get(session.id) : undefined;
                        const access = admissions.get(session.id);
                        const peerWake = wakeCandidate && 'runtimeMachineTarget' in wakeCandidate
                            && access?.status === 'allowed'
                            && access.access.level !== 'owner'
                            && access.access.capabilities.submitAgentInput
                            ? await readPeerWakeInTx(tx, { session: wakeCandidate, ownerAccountMode: ownerModes.get(wakeCandidate.accountId) })
                            : undefined;
                        const detail = {
                            ...session,
                            ...(computerMachineBinding ? { computerMachineBinding } : {}),
                            ...(peerWake ? { peerWake } : {}),
                            ...(!omitViewer && session.pendingCount !== undefined
                                ? { pendingDeliveringInputAt: deliveringInputs.get(session.id) ?? null } : {}),
                        };
                        const offlineManager = input.finishedPerson && !omitViewer && owners.has(session.id)
                            && await readSessionManagerFinishedPersonRouteInTx(tx, session.id) === 'offline';
                        // A runtime credential's record is admitted by its own subtree schema; every
                        // other record is the producer's validated record, emitted without a re-parse.
                        const payload = runtimeManagedSubtree
                            ? parseProjectedSessionByIdResponse({ session: SessionRuntimeManagedSubtreeSnapshotRecordV1Schema.parse(session) })
                            : { session: assembleProjectedSessionRecord(owners.has(session.id) ? { ...detail,
                                ...(input.runtimeSnapshot ? {} : { acceptedTeamCredentialBinding: binding?.status === 'fulfilled' ? binding.value : null,
                                    primaryTeamId: teamContexts.get(session.id) ?? null }),
                                ...(workflowOriginBindings ? { workflowOriginBound: workflowOriginBindings.has(session.id) } : {}),
                                ...(offlineManager ? { finishedPersonRoute: 'offline_manager_pass_up' as const } : {}),
                                ...(finishedTurnIds?.has(session.id) ? { finishedTurnId: finishedTurnIds.get(session.id) } : {}),
                                ...(continuations?.has(session.id) ? { replacementContinuation: continuations.get(session.id) } : {}),
                                pendingActivationAuthorization: activations.get(session.id), pendingExecutionRunIds: pendingRuns.get(session.id) ?? [],
                            } : detail) };
                        result.set(session.id, { kind: 'found', session: payload.session, observationCursor });
                    } catch (error) { result.set(session.id, sessionDetailFailure(error)); }
                }
                if (input.turnResults) {
                    const admittedIds = batch.filter(id => result.get(id)?.kind === 'found');
                    try {
                        const turns = await readSessionTurnsForRowsInTx(tx, { userId, authentication, sessionIds: admittedIds,
                            rows: new Map(rows.map(row => [row.id, row])), decisions: combined?.[1] });
                        for (const [id, turn] of turns) input.turnResults.set(id, turn);
                    } catch (reason) {
                        // The turns component fails alone; its detail rows are already projected.
                        for (const id of admittedIds) input.turnResults.set(id, { status: 'rejected', reason });
                    }
                }
                return result;
            });
            for (const [id, row] of captured) results.set(id, row.kind === 'error' ? { status: 'rejected', reason: row.error }
                : { status: 'fulfilled', value: row.kind === 'found' ? { status: 200, body: {
                    session: row.session, ...(row.observationCursor !== undefined ? { observationCursor: row.observationCursor } : {}),
                } } : row.response });
        } catch (reason) {
            for (const id of batch) {
                results.set(id, { status: 'rejected', reason });
                input.turnResults?.set(id, { status: 'rejected', reason });
            }
        }
    }
    return results;
}

/** Scalar consumers use the same admitted fact loader as batches. */
export async function readSessionDetail(
    input: SessionDetailInput & Readonly<{ sessionId: string }>,
    tx?: Tx,
): Promise<SessionDetailResponse> {
    const result = (await readSessionDetails({ ...input, sessionIds: [input.sessionId] }, tx ? { tx } : undefined)).get(input.sessionId)!;
    if (result.status === 'rejected') throw result.reason;
    return result.value;
}

type SessionStatusDetailResponse =
    | { status: 200; body: z.infer<typeof V2SessionStatusByIdResponseSchema> }
    | { status: 403; body: { error: "team_authentication_required"; signInTeamId: string } }
    | { status: 404; body: { error: "Session not found" } }
    | { status: 426; body: z.infer<typeof OperationUpdateRequiredV1Schema> | z.infer<typeof AnyClientUpgradeRequiredV1Schema> }
    | { status: 503; body: { error: "team_authentication_unavailable" } };

async function readSessionStatusDetail(
    input: Readonly<{
        sessionId: string;
        userId: string;
        authentication: SessionAccessAuthentication;
        storedContentCompatibility: AccountStoredContentCompatibilityEvaluation;
        omitDataEncryptionKey?: boolean;
    }>,
    tx?: Tx,
): Promise<SessionStatusDetailResponse> {
    const run = async (readTx: Tx): Promise<SessionStatusDetailResponse> => {
        const accessContext = await readSessionAccessProjectionContextInTx(readTx, [input.userId]);
        const row = await readTx.session.findUnique({
            where: { id: input.sessionId },
            select: {
                ...buildSessionAccessProjectionSelect(input.userId, accessContext),
                id: true,
                seq: true,
                createdAt: true,
                updatedAt: true,
                active: true,
                lastActiveAt: true,
                archivedAt: true,
                thinking: true,
                thinkingAt: true,
                ...createSessionDataKeyEnvelopeViewerSelect({ viewerAccountId: input.userId }),
                metadataVersion: true,
                metadataLayoutVersion: true,
                agentStateVersion: true,
                latestTurnId: true,
                latestTurnStatus: true,
                pendingCount: true,
                pendingBlockedCount: true,
                pendingVersion: true,
            },
        });
        if (!row) return { status: 404, body: { error: "Session not found" } };
        const admissions = await resolveSessionAccessForRowsInTx(
            readTx,
            { accountId: input.userId, authentication: input.authentication, accessMode: "effective_access_v1" },
            [row],
        );
        const admission = admissions.get(row.id);
        if (!admission || admission.status !== "allowed") {
            const denial = sessionDetailDenial(admission);
            return denial as SessionStatusDetailResponse;
        }
        if (
            row.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
            && !input.storedContentCompatibility.supportsCurrentProtocol
        ) {
            return {
                status: 426,
                body: input.storedContentCompatibility.upgradeRequired ?? buildAccountStoredContentUpgradeRequired(),
            };
        }
        const encryptionMode = row.encryptionMode === "plain" ? "plain" : "e2ee";
        const dataEncryptionKey = input.omitDataEncryptionKey
            ? null
            : projectViewerSessionDataKey(row);
        const hideWaitingTurn = row.latestTurnStatus === "waiting"
            && (input.storedContentCompatibility.declaration?.protocolVersion ?? 0) < ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION;
        return {
            status: 200,
            body: {
                session: {
                    id: row.id,
                    seq: row.seq,
                    createdAt: row.createdAt.getTime(),
                    updatedAt: row.updatedAt.getTime(),
                    active: row.active,
                    activeAt: row.lastActiveAt.getTime(),
                    archivedAt: row.archivedAt ? row.archivedAt.getTime() : null,
                    thinking: hideWaitingTurn ? false : row.thinking,
                    thinkingAt: row.thinkingAt ? row.thinkingAt.getTime() : 0,
                    encryptionMode,
                    dataEncryptionKey,
                    metadataVersion: row.metadataVersion,
                    agentStateVersion: row.agentStateVersion,
                    latestTurnId: row.latestTurnId ?? null,
                    latestTurnStatus: hideWaitingTurn ? null : (row.latestTurnStatus ?? null),
                    pendingCount: row.pendingCount,
                    pendingBlockedCount: row.pendingBlockedCount,
                    pendingVersion: row.pendingVersion,
                },
            },
        };
    };
    return tx ? run(tx) : inReadSnapshot(run);
}

export function registerSessionListingRoutes(app: Fastify) {
    registerSessionFilteredListingRoute(app);

    app.post(SESSION_RECORD_HISTORY_PATH_V1, {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'sessions.list') },
        schema: {
            body: SessionRecordHistoryRequestV1Schema,
            response: { 200: SessionRecordHistoryResponseV1Schema },
        },
    }, async (request, reply) => {
        const { associationKey, cursor, limit } = request.body;
        const cursorDate = cursor ? new Date(cursor.createdAt) : undefined;
        // Exact owner scope and record key, served by the Session history index.
        const rows = await inReadSnapshot(tx => tx.session.findMany({
            where: {
                accountId: request.userId,
                recordAssociationKey: associationKey,
                ...(cursor && cursorDate ? { OR: [
                    { createdAt: { lt: cursorDate } },
                    { createdAt: cursorDate, id: { lt: cursor.sessionId } },
                ] } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true, createdAt: true },
            take: limit + 1,
        }), { singleStatementRead: true });
        const sessions = rows.slice(0, limit).map(row => ({ sessionId: row.id, createdAt: row.createdAt.getTime() }));
        return reply.header('Cache-Control', 'no-store').send({
            sessions,
            nextCursor: rows.length > limit ? sessions.at(-1)! : null,
        });
    });

    app.get('/v2/sessions/metadata-upgrades', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "sessions.list") },
        schema: { response: { 200: z.strictObject({ sessionIds: z.array(z.string()) }) } },
    }, async (request, reply) => {
        const sessionIds = await inReadSnapshot(tx => listSessionMetadataPrivacyUpgradeIdsInTx(tx, request.userId));
        return reply.header("Cache-Control", "no-store").send({ sessionIds });
    });

    app.get('/v2/sessions/active', {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "sessions.list"),
        },
        schema: {
            response: {
                200: V2SessionListResponseSchema,
                304: z.undefined(),
                409: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_RESPONSE_SCHEMA,
            },
            querystring: V2_ACTIVE_SESSION_LIST_QUERYSTRING_SCHEMA,
        },
    }, async (request, reply) => {
        const timing = createV2SessionListServerTiming(request);
        try {
            const payload = await listSessionsForAccount({
                userId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                source: {
                    kind: "legacy",
                    storage: "active",
                    activeOnly: true,
                    limit: request.query?.limit ?? V2_ACTIVE_SESSION_LIST_ROW_LIMIT,
                },
                timing,
                rowRepresentabilityWhere: createSessionMetadataListRepresentabilityWhere(
                    readAccountStoredContentCompatibilityForHttpRequest(request),
                ),
            });
            if (!payload) return;
            timing.apply(reply);
            const projected = projectSessionTurnWaitingCompatibility(
                payload,
                readAccountStoredContentCompatibilityForHttpRequest(request),
            ) as typeof payload;
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                recordAssembledResponse(V2SessionListResponseSchema, projected, { order: "declared" }),
            );
        } catch (error) {
            if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
            }
            throw error;
        }
    });

    app.get('/v2/sessions', {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: V2SessionListResponseSchema,
                304: z.undefined(),
                400: z.object({ error: z.literal('Invalid cursor format') }),
                409: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_RESPONSE_SCHEMA,
            },
            querystring: V2_SESSION_LIST_QUERYSTRING_SCHEMA,
        },
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "sessions.list"),
        },
    }, async (request, reply) => {
        const timing = createV2SessionListServerTiming(request);
        try {
            const payload = await listSessionsForAccount({
                userId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                source: { kind: "legacy", storage: "active", ...request.query },
                retentionEnv: await readRequestHomeEnv(request),
                timing,
                rowRepresentabilityWhere: createSessionMetadataListRepresentabilityWhere(
                    readAccountStoredContentCompatibilityForHttpRequest(request),
                ),
            });
            if (!payload) return;
            timing.apply(reply);
            const projected = projectSessionTurnWaitingCompatibility(
                payload,
                readAccountStoredContentCompatibilityForHttpRequest(request),
            ) as typeof payload;
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                recordAssembledResponse(V2SessionListResponseSchema, projected, { order: "declared" }),
            );
        } catch (error) {
            if (error instanceof SessionListInvalidCursorError) {
                return reply.code(400).send({ error: "Invalid cursor format" });
            }
            if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
            }
            throw error;
        }
    });

    app.get('/v2/sessions/archived', {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "sessions.list"),
        },
        schema: {
            response: {
                200: V2SessionListResponseSchema,
                304: z.undefined(),
                400: z.object({ error: z.literal('Invalid cursor format') }),
                409: SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_RESPONSE_SCHEMA,
            },
            querystring: V2_PAGED_SESSION_LIST_QUERYSTRING_SCHEMA,
        },
    }, async (request, reply) => {
        const timing = createV2SessionListServerTiming(request);
        try {
            const payload = await listSessionsForAccount({
                userId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                source: { kind: "legacy", storage: "archived", ...request.query },
                retentionEnv: await readRequestHomeEnv(request),
                timing,
                rowRepresentabilityWhere: createSessionMetadataListRepresentabilityWhere(
                    readAccountStoredContentCompatibilityForHttpRequest(request),
                ),
            });
            if (!payload) return;
            timing.apply(reply);
            const projected = projectSessionTurnWaitingCompatibility(
                payload,
                readAccountStoredContentCompatibilityForHttpRequest(request),
            ) as typeof payload;
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                recordAssembledResponse(V2SessionListResponseSchema, projected, { order: "declared" }),
            );
        } catch (error) {
            if (error instanceof SessionListInvalidCursorError) {
                return reply.code(400).send({ error: "Invalid cursor format" });
            }
            if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
            }
            throw error;
        }
    });

    app.get('/v2/sessions/:sessionId', {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.detail"),
            apiTokenSessionAction: "session.transcript.get",
        },
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            querystring: z.optional(z.object({
                accessProjectionVersion: z.optional(z.coerce.number().check(z.int(), z.positive())),
                peerWake: z.optional(z.literal('1')),
                finishedPerson: z.optional(z.literal('1')),
                includeHelpersOut: z.optional(z.literal('1')),
                projection: z.optional(z.union([
                    z.literal(SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION),
                    z.literal(SESSION_DETAIL_FINISHED_TURN_PROJECTION),
                    z.literal(SESSION_DETAIL_STATUS_PROJECTION),
                    z.literal(SESSION_BROWSER_POLICY_PROJECTION),
                ])),
            })),
            response: {
                200: z.union([V2SessionByIdResponseSchema, V2SessionStatusByIdResponseSchema, AdmittedSessionBrowserPolicyV1Schema]),
                304: z.undefined(),
                403: z.union([
                    z.strictObject({ error: z.literal("team_authentication_required"), signInTeamId: z.string() }),
                    z.strictObject({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                    z.strictObject({ error: z.literal("credential_scope_denied") }),
                ]),
                404: V2SessionByIdNotFoundSchema,
                409: z.union([
                    SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_RESPONSE_SCHEMA,
                    z.strictObject({ error: z.literal(SESSION_EMBED_KEY_PENDING_ERROR) }),
                    z.strictObject({ error: z.literal("session_archived") }),
                ]),
                426: z.union([
                    OperationUpdateRequiredV1Schema,
                    AnyClientUpgradeRequiredV1Schema,
                ]),
                503: z.strictObject({ error: z.literal("team_authentication_unavailable") }),
            },
        },
    }, async (request, reply) => {
        const input = {
            sessionId: request.params.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            accessProjectionVersion: request.query?.accessProjectionVersion,
            storedContentCompatibility: readAccountStoredContentCompatibilityForHttpRequest(request),
        };
        const isStatusProjection = request.query?.projection === SESSION_DETAIL_STATUS_PROJECTION;
        const includeManagedSessionCapacity = request.headers[SESSION_DETAIL_MANAGED_CAPACITY_HEADER] === '1';
        const includeHelpersOut = request.query?.includeHelpersOut === '1'
            && !request.apiTokenPrincipal && !request.sessionRuntimePrincipal && !request.externalActionKeylessSessionStatusAdmitted
            && request.headers[SESSION_DETAIL_EMBED_RECIPIENT_HEADER] !== '1';
        if (request.query?.projection === SESSION_BROWSER_POLICY_PROJECTION) {
            if (request.authTokenKind === "restricted_machine" || request.restrictedMachineSessionAdmission) {
                return reply.code(403).send({ error: "credential_scope_denied" });
            }
            const result = await captureReadSnapshot(async tx => {
                const decision = await resolveSessionAccessForOperation(tx, { accountId: request.userId,
                    sessionId: input.sessionId, capability: 'readTranscript', authentication: input.authentication });
                if (decision.status !== 'allowed') return sessionDetailDenial(decision);
                const policy = await readAdmittedSessionBrowserPolicyInTx(tx, input.sessionId);
                return policy ? { status: 200, body: policy } as const : sessionDetailDenial(undefined);
            });
            return reply.code(result.status).send(result.body);
        }
        if (request.authTokenKind === "restricted_machine" || request.restrictedMachineSessionAdmission?.kind === "runtime-detail") {
            const result = await captureReadSnapshot(async tx => {
                const admission = await resolveRestrictedMachineSessionDetailAdmissionInTx(tx, request);
                if (!admission) return { status: 403, body: { error: "credential_scope_denied" } } as const;
                if (admission === "session_archived") return { status: 409, body: { error: admission } } as const;
                if (admission === "session_gone") return { status: 404, body: { error: "Session not found" } } as const;

                if (isStatusProjection) {
                    const statusDetail = await readSessionStatusDetail({
                        sessionId: input.sessionId,
                        userId: admission.accountId,
                        authentication: input.authentication,
                        storedContentCompatibility: input.storedContentCompatibility,
                        omitDataEncryptionKey: true,
                    }, tx);
                    if (statusDetail.status !== 200 || request.externalActionKeylessSessionStatusAdmitted) return statusDetail;
                    return {
                        status: 200,
                        body: {
                            session: statusDetail.body.session,
                            accessKey: { machineEnvelope: admission.machineEnvelope },
                            ...(admission.signedRuntime ? { restrictedRuntimeAdmission: { v: 1 as const } } : {}),
                        },
                    } as const;
                }

                // Only this admitted Session uses its owner's stored runtime projection.
                const detail = await readSessionDetail({ ...input, userId: admission.accountId, runtimeSnapshot: true,
                    includeManagedSessionCapacity: includeManagedSessionCapacity && admission.signedRuntime }, tx);
                if (detail.status !== 200) return detail;
                // A computer that was away missed the live notice; the Session's signed start reads the same request here.
                const waiting = admission.signedRuntime ? await readPendingActivationTargetInTx(tx, input.sessionId) : undefined;
                // The computer runs the Team model the person's own device recorded here, and asks for no other.
                const teamModel = admission.signedRuntime ? await readAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, input.sessionId) : null;
                // The computer asks its rules again before it starts a stopped Session, with the role the person has there now.
                const machine = admission.signedRuntime && !detail.body.session.active && request.restrictedMachineSessionAdmission?.kind === "runtime-detail"
                    ? await resolveMachineAccessInTx(tx, { machineId: request.restrictedMachineSessionAdmission.machineId, actorAccountId: admission.accountId }) : null;
                return { status: 200, body: parseProjectedSessionByIdResponse({
                    session: { ...detail.body.session, dataEncryptionKey: null, ...(teamModel ? { acceptedTeamCredentialBinding: teamModel } : {}), ...(waiting?.machinePublication ? { pendingActivationAuthorization: {
                        status: 'waiting', requestId: waiting.requestId, requestedAt: waiting.machinePublication.requestedAt,
                        admittedTarget: waiting.machinePublication.target } } : {}) },
                    accessKey: { machineEnvelope: admission.machineEnvelope },
                    ...(admission.signedRuntime ? { restrictedRuntimeAdmission: { v: 1, ...(machine ? { machineRole: machine.role } : {}) } } : {}),
                }) } as const;
            });
            if (result.status === 200) {
                return sendJsonWithHttpEntityTag(
                    request,
                    reply,
                    projectSessionTurnWaitingCompatibility(result.body, input.storedContentCompatibility),
                );
            }
            return reply.code(result.status).send(result.body);
        }
        if (isStatusProjection) {
            const statusResult = await readSessionStatusDetail({
                sessionId: input.sessionId,
                userId: request.userId,
                authentication: input.authentication,
                storedContentCompatibility: input.storedContentCompatibility,
                omitDataEncryptionKey: request.externalActionKeylessSessionStatusAdmitted,
            });
            if (statusResult.status === 200) {
                return sendJsonWithHttpEntityTag(request, reply, statusResult.body);
            }
            return reply.code(statusResult.status).send(statusResult.body);
        }
        if (request.headers[SESSION_DETAIL_EMBED_RECIPIENT_HEADER] === '1') {
            const principal = request.apiTokenPrincipal;
            // A visitor's credential gets its Session key through the frame.
            if (!principal || (principal.parentTokenId !== null && principal.embedConfig !== null) || !isApiTokenGrantRestrictedV1(principal.grant)) {
                return reply.code(403).send({ error: "credential_scope_denied" });
            }
            const result = await captureReadSnapshot(async tx => {
                const detail = await readSessionDetail({ ...input, userId: request.userId }, tx);
                if (detail.status !== 200 || detail.body.session.encryptionMode !== 'e2ee') return detail;
                const { session } = detail.body;
                if (session.ownerAccountId !== request.userId || session.metadataLayoutVersion !== 1 || session.dataEncryptionKey === null) {
                    return detail;
                }
                const envelope = await readSessionEmbedRecipientEnvelopeInTx(tx, {
                    sessionId: input.sessionId, embedTokenId: principal.credentialId,
                });
                if (!envelope) {
                    const recipient = await auth.readApiTokenEmbedParentRecipientInTx(tx, {
                        accountId: request.userId, tokenId: principal.credentialId, serverIdentityId: await getOrCreateServerIdentityId(),
                    });
                    return recipient ? { status: 409, body: { error: SESSION_EMBED_KEY_PENDING_ERROR } } as const : detail;
                }
                // The exact key handoff carries the shared view of the admitted Session.
                // Keeping the owner projection role here would require its owner envelope.
                const { id, seq, createdAt, updatedAt, active, activeAt, encryptionMode,
                    metadata, metadataVersion, metadataLayoutVersion, agentStateVersion } = detail.body.session;
                return { status: 200 as const, body: { session: {
                    id, seq, createdAt, updatedAt, active, activeAt, encryptionMode,
                    metadata, metadataVersion, metadataLayoutVersion, agentStateVersion,
                    agentState: null,
                    share: { accessLevel: 'view' as const, canApprovePermissions: false },
                    dataEncryptionKey: encodeBase64(envelope),
                } } };
            });
            if (result.status !== 200) return reply.code(result.status).send(result.body);
            return sendJsonWithHttpEntityTag(request, reply,
                projectSessionTurnWaitingCompatibility(result.body, input.storedContentCompatibility));
        }
        const detailInput = { ...input, userId: request.userId,
            ...(request.query?.peerWake === '1' ? { peerWake: true as const } : {}),
            ...(request.query?.finishedPerson === '1' ? { finishedPerson: true as const } : {}),
            ...(request.query?.projection === SESSION_DETAIL_FINISHED_TURN_PROJECTION
                ? { runtimeSnapshot: true as const, finishedTurn: true as const }
                : request.query?.projection === SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION
                    ? { runtimeSnapshot: true as const, includeManagedSessionCapacity } : {}) };
        const result = includeHelpersOut ? await captureReadSnapshot(async tx => {
            const detail = await readSessionDetail(detailInput, tx);
            if (detail.status !== 200 || !detail.body.session.latestTurnId) return detail;
            const session = detail.body.session;
            const helpersOut = await readSessionLatestTurnHelpersOutInTx(tx, [session]);
            return {
                status: 200 as const,
                body: { ...detail.body, session: assembleProjectedSessionRecord({
                    ...session, latestTurnHelpersOut: session.active ? helpersOut.get(session.id) ?? null : null,
                }) },
            };
        }) : await readSessionDetail(detailInput);
        // readSessionDetails admitted this body with the same response schema.
        if (result.status === 200) {
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                projectSessionTurnWaitingCompatibility(result.body, input.storedContentCompatibility),
            );
        }
        return reply.code(result.status).send(result.body);
    });
}
