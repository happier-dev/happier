import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { SessionPendingWithdrawReasonV1Schema } from "@happier-dev/protocol/sessions/control/pendingWithdrawV1";
import { PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1, PendingDeliveryFailureCauseV1Schema } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { AgentSessionSelectionV1Schema } from '@happier-dev/protocol/runtime';
import { SignedBrokerPressV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { z } from "zod/mini";
import { logUnexpectedRequestError } from '@/app/api/utils/logUnexpectedRequestError';
import { sendTransactionUnavailable } from '@/app/api/utils/sendTransactionUnavailable';
import { AutonomousExchangeControlRequestV1Schema, AutonomousExchangeStatusV1Schema } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { SessionMessageReplyAdmissionV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { type Fastify } from "../../types";
import { buildMessageUpdatedUpdate, buildNewMessageUpdate, eventRouter } from "@/app/events/eventRouter";
import { serializePendingMaterializedMessage } from "@/app/session/pending/serializePendingMaterializedMessage";
import {
    deletePendingMessage,
    dismissPendingDelivery,
    discardPendingMessage,
    enqueuePendingMessage,
    enqueuePendingTemplateOnboarding,
    listPendingMessages,
    readPendingHomeSessionInputPicture,
    needsPendingSessionHydration,
    listOwnedPendingResetStartReceivers,
    listPendingResetStarts,
    listPendingResetStartsForSource,
    blockPendingDelivery,
    markPendingActivationFailed,
    markPendingDeliveryHandled,
    reorderPendingMessages,
    sendPendingDeliveryAsNew,
    restorePendingMessage,
    updatePendingRequestedAction,
    updatePendingMessage,
    type ListPendingMessageLocalIdsResult,
    type ListPendingMessagesResult,
    type PendingMessageListProjection,
    type PendingMessageLocalIdRow,
    type PendingMessageRow,
} from "@/app/session/pending/pendingMessageService";
import {
    projectSessionMessageAccountActors,
    resolveSessionMessageAccountActor,
    type SessionMessageAccountActorSourceRow,
} from "@/app/session/messages/projectSessionMessageAccountActors";
import { postgresAccountDisplayProfileJsonSql, type AccountDisplayProfileRow } from "@/app/account/profile/accountDisplayProfile";
import {
    isSessionCollaborationEnabled,
    parsePostgresSessionAccessRawRow,
    POSTGRES_SESSION_PAGE_ACCESS_PROJECTION_SQL,
    resolveSessionAccessForOperation,
    type PostgresSessionPageAccessRawRow,
} from "@/app/session/access/sessionAccess";
import { mapPendingMessageRow, type PendingMessageRowRaw } from "@/app/session/pending/mapPendingMessageRow";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { inTx } from "@/storage/inTx";
import { publishSessionReadyProjectionUpdate } from "@/app/session/ready/publishSessionReadyProjectionUpdate";
import { db } from "@/storage/db";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { log } from "@/utils/logging/log";
import { isSessionAgentTransitionDividerLocalId } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { ExecutionRunIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { SessionExecutionRunPendingEnqueueRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG, PendingDeliveryBlockedReasonSchema, PROVIDER_REJECTED_BEFORE_ACCEPTANCE } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { PendingMessageMutationFingerprintV1Schema } from '@happier-dev/protocol/sessions/pending/pendingMessageMutationFingerprintV1';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, PENDING_NATIVE_ANSWER_REQUESTED_ACTION, PendingMessageRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { PendingActivationFailureRequestV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { SessionStoredMessageContentSchema, StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { captureHomeCloudActionRequester } from "@/app/session/cloud/homeCloudRequester";
import { PendingActivationFailureQueryV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { PENDING_RESET_START_RECEIVERS_PATH_V1, PendingResetStartReceiversV1Schema, PENDING_RESET_STARTS_READ_BATCH_PATH, PendingResetStartsReadBatchInputV1Schema, PendingResetStartsReadInputV1Schema, PendingResetStartsReadResultV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import {
    emitPendingChanged,
} from "@/app/session/pending/publishPendingMutation";
import { publishBlockedPendingDelivery, publishEnqueuedPendingMessage } from "@/app/session/pending/publishPendingSettlement";
import { controlAutonomousExchange, readAutonomousExchangeControl } from '@/app/session/pending/autonomousExchangeControl';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { SESSION_FOLLOW_INPUT_ADMISSION_FIELDS_V1, SESSION_PENDING_AUTOMATED_INPUT_FIELDS_V1, SESSION_NEXT_TURN_NOTE_ADMISSION_FIELDS_V1, SESSION_PENDING_COLLECTION_ADMISSION_FIELDS_V1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionPendingTemplateOnboardingResponseV1Schema, SessionPendingTemplateOnboardingRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { MachineReachDenialDetailsV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { readRequestMachineDriveCaller } from '@/app/machines/machineDriveReach';
import { UsageWriteTimingBoundsV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';

type SessionStoredMessageContent = z.infer<typeof SessionStoredMessageContentSchema>;
const PendingWithdrawBodySchema = z.strictObject({ reason: z.optional(SessionPendingWithdrawReasonV1Schema) });

function toPendingJson(row: PendingMessageRow) {
    return {
        localId: row.localId,
        ...(row.hostFollowInput ? { hostFollowInput: row.hostFollowInput } : {}),
        ...(row.startedWorkReturnAdmitted ? { startedWorkReturnAdmitted: true } : {}),
        ...(row.reactionWakeAdmitted ? { reactionWakeAdmitted: row.reactionWakeAdmitted } : {}),
        ...(row.startAskedByOwner ? { startAskedByOwner: true } : {}),
        ...(row.personMessageAt !== undefined ? { personMessageAt: row.personMessageAt } : {}),
        ...(row.sentWithLimitedAccess ? { sentWithLimitedAccess: true } : {}),
        ...(row.recipient ? { recipient: row.recipient } : {}),
        ...(typeof row.messageRole === "string" ? { messageRole: row.messageRole } : {}),
        content: row.content,
        ...(row.requestedAction ? { requestedAction: row.requestedAction } : {}),
        ...(row.requestedActionMalformed ? { requestedActionMalformed: true } : {}),
        ...(row.activationHoldReason ? { activationHoldReason: row.activationHoldReason } : {}),
        ...(row.autonomousExchangeRoot ? { autonomousExchangeRoot: row.autonomousExchangeRoot } : {}),
        status: row.status,
        deliveryStatus: row.deliveryStatus,
        ...(row.failure ? { failure: row.failure } : {}),
        recovery: row.recovery,
        ...(row.deliveryState ? { deliveryState: row.deliveryState } : {}),
        ...(row.deliveryState === "blocked" && row.deliveryBlockedReason ? { deliveryBlockedReason: row.deliveryBlockedReason } : {}),
        position: row.position,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        discardedAt: row.discardedAt ? row.discardedAt.getTime() : null,
        discardedReason: row.discardedReason,
        authorAccountId: row.authorAccountId,
        accountActor: row.accountActor,
    };
}

function getOptionalErrorCode(value: unknown): string | undefined {
    if (!value || typeof value !== "object") return undefined;
    const code = "admissionRejectionCode" in value ? value.admissionRejectionCode : "code" in value ? value.code : undefined;
    return typeof code === "string" && code.length > 0 ? code : undefined;
}

function pendingAuthenticationStatus(error: string): 403 | 503 | null {
    if (error === "session_access_authentication_required" || error === "team_seat_required") return 403;
    if (error === "session_access_authentication_unavailable") return 503;
    return null;
}

type PostgresSingleStatementPendingRow = PostgresSessionPageAccessRawRow & Readonly<{
    session_pendingVersion: number | bigint;
    authorProfiles: readonly AccountDisplayProfileRow[] | string | null;
    pm_localId: string | null;
    pm_autonomousExchangeRootSessionId: string | null;
    pm_autonomousExchangeRootLocalId: string | null;
    pm_targetExecutionRunId: string | null;
    pm_messageRole: string | null;
    pm_providerAction: unknown;
    pm_replyProgress: unknown;
    pm_deliveryFailure: unknown;
    pm_content: PrismaJson.SessionPendingMessageContent | null;
    pm_requestedAction: unknown;
    pm_status: "queued" | "discarded" | null;
    pm_deliveryState: string | null;
    pm_deliveryBlockedReason: string | null;
    pm_position: number | bigint | null;
    pm_createdAtIso: string | null;
    pm_updatedAtIso: string | null;
    pm_discardedAtIso: string | null;
    pm_discardedReason: string | null;
    pm_authorAccountId: string | null;
    pm_inputAdmissionReceipt: unknown;
}>;

const POSTGRES_PENDING_FULL_ROW_COLUMNS_SQL = `,
        pm."autonomousExchangeRootSessionId" AS "pm_autonomousExchangeRootSessionId",
        pm."autonomousExchangeRootLocalId" AS "pm_autonomousExchangeRootLocalId",
        pm."targetExecutionRunId" AS "pm_targetExecutionRunId",
        pm."messageRole" AS "pm_messageRole",
        pm."providerAction" AS "pm_providerAction",
        pm."replyProgress" AS "pm_replyProgress",
        pm."deliveryFailure" AS "pm_deliveryFailure",
        pm."content" AS "pm_content",
        pm."requestedAction" AS "pm_requestedAction",
        CAST(pm."status" AS TEXT) AS "pm_status",
        pm."deliveryState" AS "pm_deliveryState",
        pm."deliveryBlockedReason" AS "pm_deliveryBlockedReason",
        pm."position" AS "pm_position",
        to_char(pm."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "pm_createdAtIso",
        to_char(pm."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "pm_updatedAtIso",
        CASE WHEN pm."discardedAt" IS NULL THEN NULL ELSE to_char(pm."discardedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "pm_discardedAtIso",
        pm."discardedReason" AS "pm_discardedReason",
        pm."authorAccountId" AS "pm_authorAccountId",
        pm."inputAdmissionReceipt" AS "pm_inputAdmissionReceipt"`;

const POSTGRES_PENDING_AUTHOR_PROFILES_CTE_SQL = `,
author_profiles AS (
    SELECT COALESCE(jsonb_agg(${postgresAccountDisplayProfileJsonSql("a")}), '[]'::jsonb) AS "profiles"
    FROM "Account" a
    WHERE a."id" IN (
        SELECT DISTINCT op."pm_authorAccountId" FROM ordered_pending op WHERE op."pm_authorAccountId" IS NOT NULL
        UNION
        SELECT DISTINCT op."pm_inputAdmissionReceipt"->>'actorAccountId'
        FROM ordered_pending op
        WHERE op."pm_inputAdmissionReceipt" IS NOT NULL
          AND op."pm_inputAdmissionReceipt"->>'actorAccountId' IS NOT NULL
    )
)`;

const POSTGRES_PENDING_FULL_OUTER_COLUMNS_SQL = `,
    CASE WHEN op."__ord" IS NULL OR op."__ord" = 1 THEN ap."profiles" ELSE NULL END AS "authorProfiles",
    op."pm_autonomousExchangeRootSessionId", op."pm_autonomousExchangeRootLocalId",
    op."pm_targetExecutionRunId", op."pm_messageRole", op."pm_providerAction",
    op."pm_replyProgress", op."pm_deliveryFailure", op."pm_content", op."pm_requestedAction",
    op."pm_status", op."pm_deliveryState", op."pm_deliveryBlockedReason", op."pm_position",
    op."pm_createdAtIso", op."pm_updatedAtIso", op."pm_discardedAtIso", op."pm_discardedReason",
    op."pm_authorAccountId", op."pm_inputAdmissionReceipt"`;

/**
 * Single-statement PostgreSQL MVCC CTE for main-route `GET /v2/sessions/:sessionId/pending`
 * (0 interactive TXs, 1 SQL statement, 0 predicate locks), collapsing Session access,
 * `Session.pendingVersion`, queued + optional visible discarded `SessionPendingMessage` rows,
 * and (for full projection) author display profiles into one atomic snapshot.
 *
 * Falls back cleanly to `listPendingMessages` for team/group qualification, managed wake
 * activation hold candidates, `autonomous_check_in` roots, runtime/cross-session-disclosure
 * auth, non-Postgres providers, and mocked unit tests.
 */
async function tryListMainPendingMessagesPostgres(params: Readonly<{
    actorUserId: string;
    sessionId: string;
    includeDiscarded: boolean;
    includeNativeAnswers: boolean;
    authentication: ReturnType<typeof readSessionAccessAuthenticationFromRequest>;
    projection: PendingMessageListProjection;
}>): Promise<ListPendingMessagesResult | ListPendingMessageLocalIdsResult | null> {
    if (
        !params.actorUserId
        || !params.sessionId
        || resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres"
        || typeof (db as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== "function"
        || Boolean(params.authentication.sessionRuntimePrincipal)
        || (Boolean(params.authentication.contentDisclosureSessionId)
            && params.authentication.contentDisclosureSessionId !== params.sessionId)
    ) {
        return null;
    }

    const localIdsOnly = params.projection === "localIds";
    const rowColumnsSql = localIdsOnly ? "" : POSTGRES_PENDING_FULL_ROW_COLUMNS_SQL;
    const sqlParams: unknown[] = [
        [params.sessionId],
        [params.actorUserId],
        isSessionCollaborationEnabled(),
        [...TEAM_PRINCIPAL_ROLES_V1],
        params.includeDiscarded,
        [...PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1],
        params.includeNativeAnswers,
        PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind,
    ];
    const cteSql = `WITH session_access AS (
${POSTGRES_SESSION_PAGE_ACCESS_PROJECTION_SQL}
),
queued_rows AS (
    SELECT
        0 AS "__bucket",
        ROW_NUMBER() OVER (ORDER BY pm."position" ASC, pm."createdAt" ASC, pm."localId" ASC) AS "__rn",
        pm."localId" AS "pm_localId"${rowColumnsSql}
    FROM session_access sa
    INNER JOIN "SessionPendingMessage" pm
        ON pm."sessionId" = sa."id"
       AND pm."targetExecutionRunId" IS NULL
       AND pm."status" = 'queued'
       AND ($7::boolean OR pm."requestedAction"->>'kind' IS DISTINCT FROM $8::text)
    WHERE NOT sa."needsTeamAuthQualification"
),
discarded_rows AS (
    SELECT
        1 AS "__bucket",
        ROW_NUMBER() OVER (ORDER BY pm."updatedAt" DESC, pm."createdAt" DESC) AS "__rn",
        pm."localId" AS "pm_localId"${rowColumnsSql}
    FROM session_access sa
    INNER JOIN "SessionPendingMessage" pm
        ON pm."sessionId" = sa."id"
       AND pm."targetExecutionRunId" IS NULL
       AND pm."status" = 'discarded'
       AND ($7::boolean OR pm."requestedAction"->>'kind' IS DISTINCT FROM $8::text)
       AND (pm."discardedReason" IS NULL OR pm."discardedReason" <> ALL($6::text[]))
    WHERE $5::boolean AND NOT sa."needsTeamAuthQualification"
),
pending_rows AS (
    SELECT * FROM queued_rows
    UNION ALL
    SELECT * FROM discarded_rows
),
ordered_pending AS (
    SELECT
        ROW_NUMBER() OVER (ORDER BY "__bucket" ASC, "__rn" ASC) AS "__ord",
        *
    FROM pending_rows
)${localIdsOnly ? "" : POSTGRES_PENDING_AUTHOR_PROFILES_CTE_SQL}
SELECT
    sa."id", sa."primaryTeamId", sa."accountId", sa."seq", sa."currentStorageState",
    sa."acceptedThroughServerSeq", sa."materializationPublicationId",
    sa."materializedThroughSourceAt", sa."publishedThroughServerSeq",
    sa."metadataLayoutVersion", sa."latestTurnId", sa."updatedAt",
    sa."accountStatus", sa."needsTeamAuthQualification",
    s_ver."pendingVersion" AS "session_pendingVersion",
    CASE WHEN op."__ord" IS NULL OR op."__ord" = 1 THEN sa."grants" ELSE NULL END AS "grants",
    op."pm_localId"${localIdsOnly ? "" : POSTGRES_PENDING_FULL_OUTER_COLUMNS_SQL}
FROM session_access sa
INNER JOIN "Session" s_ver ON s_ver."id" = sa."id"${localIdsOnly ? "" : "\nCROSS JOIN author_profiles ap"}
LEFT JOIN ordered_pending op ON TRUE
ORDER BY op."__ord" ASC NULLS LAST`;

    const rawRows = await inTx(async (tx) => {
        if (typeof tx.$queryRawUnsafe !== "function") return null;
        return await tx.$queryRawUnsafe<PostgresSingleStatementPendingRow[]>(cteSql, ...sqlParams);
    }, {
        readOnly: true,
        singleStatementRead: true,
        isolationLevel: "RepeatableRead",
    });

    if (!Array.isArray(rawRows)) return null;
    const firstRow = rawRows[0];
    if (!firstRow) return { ok: false, error: "session-not-found" };
    if (typeof firstRow.id !== "string" || typeof firstRow.accountId !== "string") return null;

    if (firstRow.needsTeamAuthQualification) return null;

    const sessionAccessRow = parsePostgresSessionAccessRawRow(firstRow);
    const decision = await resolveSessionAccessForOperation(db, {
        accountId: params.actorUserId,
        sessionId: params.sessionId,
        authentication: params.authentication,
        row: sessionAccessRow,
    });
    if (decision.status === "authentication_required") {
        return { ok: false, error: "session_access_authentication_required" };
    }
    if (decision.status === "authentication_unavailable") {
        return { ok: false, error: "session_access_authentication_unavailable" };
    }
    if (decision.status !== "allowed") {
        return { ok: false, error: "session-not-found" };
    }

    if (localIdsOnly) {
        const pending: PendingMessageLocalIdRow[] = [];
        for (const row of rawRows) {
            if (typeof row.pm_localId === "string") {
                pending.push({ localId: row.pm_localId });
            }
        }
        return params.includeDiscarded
            ? { ok: true, pending, pendingVersion: Number(firstRow.session_pendingVersion) }
            : { ok: true, pending };
    }

    const pendingRows: PendingMessageRowRaw[] = [];
    for (const row of rawRows) {
        if (row.pm_localId === null || row.pm_status === null || row.pm_createdAtIso === null || row.pm_updatedAtIso === null) {
            continue;
        }
        pendingRows.push({
            localId: row.pm_localId,
            autonomousExchangeRootSessionId: row.pm_autonomousExchangeRootSessionId,
            autonomousExchangeRootLocalId: row.pm_autonomousExchangeRootLocalId,
            targetExecutionRunId: row.pm_targetExecutionRunId,
            messageRole: row.pm_messageRole,
            providerAction: row.pm_providerAction,
            replyProgress: row.pm_replyProgress,
            deliveryFailure: row.pm_deliveryFailure,
            content: row.pm_content!,
            requestedAction: row.pm_requestedAction,
            status: row.pm_status,
            deliveryState: row.pm_deliveryState,
            deliveryBlockedReason: row.pm_deliveryBlockedReason,
            position: Number(row.pm_position ?? 0),
            createdAt: new Date(row.pm_createdAtIso),
            updatedAt: new Date(row.pm_updatedAtIso),
            discardedAt: row.pm_discardedAtIso ? new Date(row.pm_discardedAtIso) : null,
            discardedReason: row.pm_discardedReason,
            authorAccountId: row.pm_authorAccountId,
            inputAdmissionReceipt: row.pm_inputAdmissionReceipt,
        });
    }

    if (sessionAccessRow.accountId === params.actorUserId && needsPendingSessionHydration(pendingRows)) return null;

    const rawProfiles = firstRow.authorProfiles;
    const parsedProfiles: readonly AccountDisplayProfileRow[] = rawProfiles === null
        ? []
        : typeof rawProfiles === "string"
            ? (JSON.parse(rawProfiles) as AccountDisplayProfileRow[])
            : rawProfiles;
    const profilesById = new Map(parsedProfiles.map(profile => [profile.id, profile] as const));
    const actors = pendingRows.length === 0
        ? []
        : await projectSessionMessageAccountActors({
            readSupporterEnabled: () => isServerFeatureEnabledForHome("supporter"),
            account: {
                findMany: async (args) => args.where.id.in.flatMap(id => {
                    const profile = profilesById.get(id);
                    return profile ? [profile] : [];
                }),
            },
        }, pendingRows.map(row => ({
            messageRole: row.messageRole,
            inputAdmissionReceipt: row.inputAdmissionReceipt,
            authorAccountId: row.authorAccountId,
        })));

    const pending = pendingRows.map((row, index) => mapPendingMessageRow(row, actors[index] ?? null, decision.access.level === 'owner'));
    if (!params.includeDiscarded) {
        return { ok: true, pending };
    }
    return {
        ok: true,
        pending,
        pendingVersion: Number(firstRow.session_pendingVersion),
    };
}

function toPendingStateJson(value: { pendingCount: number; pendingBlockedCount?: number; pendingVersion: number }, runId?: string) {
    if (runId) return { pendingVersion: value.pendingVersion, recipient: { kind: "execution_run" as const, runId } };
    return {
        pendingCount: value.pendingCount,
        ...(typeof value.pendingBlockedCount === "number" ? { pendingBlockedCount: value.pendingBlockedCount } : {}),
        pendingVersion: value.pendingVersion,
    };
}

async function emitCommittedPendingDeliveryMessage(params: {
    sessionId: string;
    message?: Parameters<typeof buildNewMessageUpdate>[0] & SessionMessageAccountActorSourceRow;
    eventKind?: "new-message" | "message-updated";
    recipientCursors?: Array<{ accountId: string; cursor: number }>;
    readyProjection?: Parameters<typeof publishSessionReadyProjectionUpdate>[0]["readyProjection"];
}): Promise<void> {
    if (!params.message || !params.recipientCursors || params.recipientCursors.length === 0) return;
    const buildMessageUpdate = params.eventKind === "message-updated"
        ? buildMessageUpdatedUpdate
        : buildNewMessageUpdate;
    // Settlement and materialization publish the same actor the authenticated
    // page resolves, so the row never visually switches authors when a Pending
    // card becomes a transcript message.
    const message = {
        ...params.message,
        accountActor: await resolveSessionMessageAccountActor(params.message),
    };
    const results = await Promise.allSettled(
        params.recipientCursors.map(async ({ accountId, cursor }) => {
            const payload = buildMessageUpdate(message, params.sessionId, cursor, randomKeyNaked(12));
            eventRouter.emitUpdate({
                userId: accountId,
                payload,
                recipientFilter: { type: "all-interested-in-session", sessionId: params.sessionId },
            });
        }),
    );
    results.forEach((result, index) => {
        if (result.status === "fulfilled") return;
        const accountId = params.recipientCursors?.[index]?.accountId ?? "unknown";
        log(
            { module: "session-pending-routes", level: "warn", sessionId: params.sessionId, accountId },
            params.eventKind === "message-updated"
                ? "failed to emit message-updated update after pending delivery resolution"
                : "failed to emit new-message update after pending delivery resolution",
            result.reason,
        );
    });
    await publishSessionReadyProjectionUpdate({
        sessionId: params.sessionId,
        readyProjection: params.readyProjection,
    });
}

export function sessionPendingRoutes(app: Fastify) {
    app.post('/v2/sessions/:sessionId/pending/template-onboarding', {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ sessionId: z.string().check(z.minLength(1)) }),
            body: SessionPendingTemplateOnboardingRequestV1Schema,
            response: { 200: SessionPendingTemplateOnboardingResponseV1Schema,
                403: z.union([
                    z.strictObject({ error: z.literal('machine_reach_denied'), details: MachineReachDenialDetailsV1Schema }),
                    z.strictObject({ error: z.string() }),
                    AccountRouteAuthenticationForbiddenResponseSchema,
                ]) } },
        config: { allowApiToken: true,
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async (request, reply) => {
        if (request.params.sessionId !== request.body.request.sessionId) {
            return reply.code(403).send({ error: 'forbidden' });
        }
        const { waiting, ...result } = await enqueuePendingTemplateOnboarding({ accountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            driveReach: readRequestMachineDriveCaller(request) ?? null,
            request: request.body.request });
        if (result.status === 'rejected' && result.code === 'session_input_unauthorized') {
            if (result.failureCause?.errorCode === 'machine_reach_denied' && result.details) {
                return reply.code(403).send({ error: 'machine_reach_denied', details: result.details });
            }
            return reply.code(403).send({ error: 'forbidden' });
        }
        return reply.send({ v: 1 as const, result, ...(waiting ? { waiting } : {}) });
    });
    const exchangePath = '/v2/sessions/:sessionId/exchanges/:originInputLocalId';
    const exchangeParams = z.strictObject({ sessionId: z.string().check(z.minLength(1)),
        originInputLocalId: PendingLocalIdSchema });
    const exchangeErrorResponse = z.strictObject({ error: z.string() });
    const exchangeResponses = { 200: AutonomousExchangeStatusV1Schema,
        403: z.union([exchangeErrorResponse, AccountRouteAuthenticationForbiddenResponseSchema]),
        404: exchangeErrorResponse, 409: exchangeErrorResponse };
    app.get(exchangePath, {
        preHandler: app.authenticate,
        schema: { params: exchangeParams, response: exchangeResponses },
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' },
            apiTokenSessionAction: 'session.exchange.control',
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async (request, reply) => {
        const result = await readAutonomousExchangeControl({ actorUserId: request.userId, ...request.params });
        return result.ok ? reply.send({ state: result.state, observedRevision: result.observedRevision,
            ...(result.participants ? { participants: result.participants } : {}) })
            : reply.code(result.error === 'not-found' ? 404 : result.error === 'forbidden' ? 403 : 409).send({ error: result.error });
    });
    app.post(exchangePath, {
        preHandler: app.authenticate,
        schema: { params: exchangeParams, body: AutonomousExchangeControlRequestV1Schema,
            response: exchangeResponses },
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' },
            apiTokenSessionAction: 'session.exchange.control',
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async (request, reply) => {
        const result = await controlAutonomousExchange({ actorUserId: request.userId,
            ...request.params, request: request.body });
        return result.ok ? reply.send({ state: result.state, observedRevision: result.observedRevision })
            : reply.code(result.error === 'not-found' ? 404 : result.error === 'forbidden' ? 403 : 409).send({ error: result.error });
    });
    app.get(PENDING_RESET_START_RECEIVERS_PATH_V1, {
        preHandler: app.authenticate,
        schema: { response: { 200: PendingResetStartReceiversV1Schema } },
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async request => listOwnedPendingResetStartReceivers(request.userId));
    app.post('/v2/pending/reset-starts/read', {
        preHandler: app.authenticate,
        schema: { body: PendingResetStartsReadInputV1Schema, response: { 200: PendingResetStartsReadResultV1Schema } },
        config: { restrictedCredentialBinding: { scope: 'account' },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async request => listPendingResetStartsForSource({ actorUserId: request.userId,
        authentication: readSessionAccessAuthenticationFromRequest(request), source: request.body.source }));
    app.post(PENDING_RESET_STARTS_READ_BATCH_PATH, {
        preHandler: app.authenticate,
        schema: { body: PendingResetStartsReadBatchInputV1Schema, response: { 200: PendingResetStartsReadResultV1Schema } },
        config: { restrictedCredentialBinding: { scope: 'account' },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending') },
    }, async request => listPendingResetStarts({ actorUserId: request.userId,
        authentication: readSessionAccessAuthenticationFromRequest(request), sources: request.body.sources }));
    app.get('/v2/sessions/:sessionId/pending/:localId/pictures/:uploadId', {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' },
            apiTokenSessionAction: 'session.transcript.get',
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.pending'),
        },
        schema: { params: z.object({ sessionId: z.string(), localId: PendingLocalIdSchema, uploadId: z.string() }) },
    }, async (request, reply) => {
        const result = await readPendingHomeSessionInputPicture({
            ...request.params,
            accountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (!result.ok) {
            const status = pendingAuthenticationStatus(result.error);
            if (status !== null) return reply.code(status).send({ error: result.error });
        }
        if (!result.ok || !result.picture) return reply.code(404).send({ error: 'picture_not_found' });
        return reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
            .type(result.picture.mimeType).send(result.picture.bytes);
    });
    registerSessionPendingResource(app, false);
    registerSessionPendingResource(app, true);
}

function registerSessionPendingResource(app: Fastify, executionRunTarget: boolean) {
    const basePath = executionRunTarget
        ? "/v2/sessions/:sessionId/execution-runs/:runId/pending"
        : "/v2/sessions/:sessionId/pending";
    const runId = executionRunTarget ? ExecutionRunIdSchema : z.optional(z.never());
    const mutationBody = <T extends z.core.$ZodShape>(shape: T) => executionRunTarget ? z.strictObject(shape) : z.object(shape);
    app.get(
        basePath,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string() }),
                querystring: z.optional(z
                    .object({
                        includeDiscarded: z.optional(z
                            .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])),
                        projection: z.optional(z.literal("localIds")),
                        includeNativeAnswers: z.optional(z.literal('1')),
                        reconcileAdmittedStart: z.optional(z.literal('1')),
                        activationRequestId: z.optional(z.string().check(z.minLength(1))),
                    })),
            },
            config: {
                restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                apiTokenSessionAction: "session.transcript.get",
            },
        },
        async (request, reply) => {
            const { sessionId } = request.params;
            const includeDiscardedRaw = request.query?.includeDiscarded;
            const includeDiscarded = includeDiscardedRaw === "true" || includeDiscardedRaw === "1";
            const projection: PendingMessageListProjection = request.query?.projection ?? "full";

            const authentication = readSessionAccessAuthenticationFromRequest(request);
            const activationRequestId = request.query?.activationRequestId;
            const includeNativeAnswers = request.query?.includeNativeAnswers === '1' && projection === 'full'
                && !request.params.runId && authentication.authority === 'present_user'
                && !authentication.sessionRuntimePrincipal && !authentication.sentByEmbedVisitor;
            const fastRes = !request.params.runId && activationRequestId === undefined
                ? await tryListMainPendingMessagesPostgres({
                    actorUserId: request.userId,
                    sessionId,
                    includeDiscarded,
                    includeNativeAnswers,
                    authentication,
                    projection,
                })
                : null;
            const res = fastRes ?? await listPendingMessages({
                actorUserId: request.userId,
                authentication,
                sessionId,
                ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                ...(activationRequestId !== undefined ? { activationRequestId } : {}),
                includeDiscarded,
                includeNativeAnswers,
                projection,
            });

            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                const payload: { error: string; code?: string } = { error: res.error };
                const code = getOptionalErrorCode(res);
                if (code) payload.code = code;
                if (res.error === "invalid-params") {
                    return reply.code(400).send(payload);
                }
                if (res.error === "forbidden") return reply.code(403).send(payload);
                if (res.error === "session-not-found") return reply.code(404).send(payload);
                return reply.code(500).send({ error: res.error });
            }

            const targetPendingState = request.params.runId ? res.targetPendingState : undefined;
            if (request.params.runId && !targetPendingState) {
                return reply.code(500).send({ error: "internal" });
            }
            const fullRows = projection === 'full' ? res.pending as PendingMessageRow[] : undefined;
            if (request.query?.reconcileAdmittedStart === '1' && !request.params.runId && activationRequestId === undefined
                && authentication.verifiedPresentAccountCredential && fullRows) {
                const candidateLocalIds = fullRows.filter(row => row.status === 'queued' && row.content.t === 'plain'
                    && row.authorAccountId === request.userId
                    && (row.deliveryBlockedReason === PROVIDER_REJECTED_BEFORE_ACCEPTANCE
                        || row.deliveryBlockedReason === 'delivery_outcome_uncertain' || row.requestedAction?.kind === 'send_now'))
                    .map(row => row.localId);
                if (candidateLocalIds.length) {
                    const reportCleanupFailure = (error: unknown) => logUnexpectedRequestError(error, {
                        module: 'fastify-error', httpRequestId: request.id, method: request.method, route: request.routeOptions.url,
                    });
                    void import('@/app/session/cloud/retryAdmittedHomeCloudStart').then(({ recoverAdmittedHomeCloudStartOnPendingRead }) =>
                        recoverAdmittedHomeCloudStartOnPendingRead({ sessionId, accountId: request.userId, candidateLocalIds,
                            openPublisher: app.openHomeCloudPublisher, reportCleanupFailure })).catch(reportCleanupFailure);
                }
            }
            const pendingJson = fullRows ? fullRows.map(toPendingJson) : res.pending.map(row => ({ localId: row.localId }));
            return sendJsonWithHttpEntityTag(request, reply, { pending: pendingJson,
                ...('preparedFirstInput' in res && res.preparedFirstInput ? { preparedFirstInput: res.preparedFirstInput } : {}),
                ...('preparedFirstWithdrawn' in res && res.preparedFirstWithdrawn ? { preparedFirstWithdrawn: res.preparedFirstWithdrawn } : {}),
                ...('preparedFirstResendRequired' in res && res.preparedFirstResendRequired
                    ? { preparedFirstResendRequired: res.preparedFirstResendRequired } : {}),
                ...('waiting' in res && res.waiting ? { waiting: res.waiting } : {}),
                ...(!request.params.runId && typeof res.pendingVersion === "number" ? { pendingVersion: res.pendingVersion } : {}),
                ...(request.params.runId ? {
                recipient: { kind: "execution_run", runId: request.params.runId },
                ...targetPendingState,
            } : {}) });
        },
    );

    app.post(
        basePath,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string() }),
                body: executionRunTarget ? SessionExecutionRunPendingEnqueueRequestV1Schema : z.union([
                    z.strictObject({
                        ciphertext: z.string().check(z.minLength(1)),
                        usageTimingV1: UsageWriteTimingBoundsV1Schema,
                        ...SESSION_FOLLOW_INPUT_ADMISSION_FIELDS_V1,
                        ...SESSION_NEXT_TURN_NOTE_ADMISSION_FIELDS_V1,
                        ...SESSION_PENDING_AUTOMATED_INPUT_FIELDS_V1,
                        ...SESSION_PENDING_COLLECTION_ADMISSION_FIELDS_V1,
                        reply: z.optional(SessionMessageReplyAdmissionV1Schema),
                        localId: PendingLocalIdSchema,
                        messageRole: z.optional(z.unknown()),
                        deliveryMode: z.optional(z.union([
                            z.literal("external_handoff"),
                            z.literal("continuation_if_no_queued_user_input"),
                            z.literal("queued_user_input_only"),
                        ])),
                        requestedAction: z.optional(PendingMessageRequestedActionV1Schema),
                        resumeWhenAvailable: z.optional(z.boolean()),
                        targetMachineId: z.optional(z.string().check(z.minLength(1))),
                    }),
                    z.strictObject({
                        content: SessionStoredMessageContentSchema,
                        usageTimingV1: UsageWriteTimingBoundsV1Schema,
                        ...SESSION_FOLLOW_INPUT_ADMISSION_FIELDS_V1,
                        ...SESSION_NEXT_TURN_NOTE_ADMISSION_FIELDS_V1,
                        ...SESSION_PENDING_AUTOMATED_INPUT_FIELDS_V1,
                        ...SESSION_PENDING_COLLECTION_ADMISSION_FIELDS_V1,
                        reply: z.optional(SessionMessageReplyAdmissionV1Schema),
                        localId: PendingLocalIdSchema,
                        messageRole: z.optional(z.unknown()),
                        deliveryMode: z.optional(z.union([
                            z.literal("external_handoff"),
                            z.literal("continuation_if_no_queued_user_input"),
                            z.literal("queued_user_input_only"),
                        ])),
                        requestedAction: z.optional(PendingMessageRequestedActionV1Schema),
                        resumeWhenAvailable: z.optional(z.boolean()),
                        targetMachineId: z.optional(z.string().check(z.minLength(1))),
                    }),
                ]),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                apiTokenSessionAction: "session.message.send" as const,
                // A hosted Session runtime doesn't write to its own Runs through Home.
                restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId",
                    ...(executionRunTarget ? { allowSessionRuntime: false as const } : {}) },
            },
        },
        async (request, reply) => {
            const { sessionId } = request.params;
            const body = request.body;
            const { localId } = body;
            // The reserved Agent-transition divider namespace is ENFORCED by the
            // shared Pending admission owner, which every adapter funnels
            // through. This early refusal is kept only because the account
            // adapter resolves session edit access before reaching that owner,
            // so deleting it would turn this 400 into a 403/404 for a caller
            // without edit access. It cannot disagree with the owner: same
            // protocol predicate, same `invalid-params` 400.
            if (isSessionAgentTransitionDividerLocalId(localId)) {
                return reply.code(400).send({ error: "invalid-params" });
            }
            const ciphertext = "ciphertext" in body ? body.ciphertext : null;
            const content = "content" in body ? body.content : null;
            const messageRole = "messageRole" in body ? body.messageRole : null;
            const requestedDeliveryMode = "deliveryMode" in body ? body.deliveryMode : undefined;
            const deliveryMode = requestedDeliveryMode === "external_handoff" ? "external_handoff" as const : undefined;
            const admissionMode = requestedDeliveryMode === "continuation_if_no_queued_user_input"
                || requestedDeliveryMode === "queued_user_input_only" ? requestedDeliveryMode : undefined;
            const requestedAction = body.requestedAction ?? DEFAULT_PENDING_REQUESTED_ACTION_V1;
            const resumeWhenAvailable = "resumeWhenAvailable" in body ? body.resumeWhenAvailable : undefined;
            const targetMachineId = body.targetMachineId;
            const replyIntent = body.reply;
            const inputAdmission = {
                followSourceApp: app,
                ...("usageTimingV1" in body ? { usageTimingV1: body.usageTimingV1 } : {}),
                ...("followSources" in body ? { followSources: body.followSources } : {}),
                ...("followRelations" in body ? { followRelations: body.followRelations } : {}),
                ...("followDeliveryV1" in body ? { followDeliveryV1: body.followDeliveryV1 } : {}),
                ...(body.automatedInput === true ? { automatedInput: true as const } : {}),
                ...("nextTurnNote" in body ? { nextTurnNote: body.nextTurnNote } : {}),
                ...("mayWait" in body && body.mayWait === true ? { mayWait: true as const } : {}),
            };
            const driveReach = readRequestMachineDriveCaller(request) ?? null;
            const res = await (content
                ? enqueuePendingMessage({
                      ...inputAdmission,
                      actorUserId: request.userId,
                      ...(replyIntent ? { reply: replyIntent } : {}),
                      authentication: readSessionAccessAuthenticationFromRequest(request),
                      driveReach,
                      sessionId,
                      ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                      localId,
                      ...(targetMachineId ? { targetMachineId } : {}),
                      content,
                      messageRole,
                      ...(deliveryMode ? { deliveryMode } : {}),
                      ...(admissionMode ? { admissionMode } : {}),
                      requestedAction,
                      ...(resumeWhenAvailable !== undefined ? { resumeWhenAvailable } : {}),
                      ...(typeof request.id === "string" ? { diagnosticCorrelationId: request.id } : {}),
                  })
                : enqueuePendingMessage({
                      ...inputAdmission,
                      actorUserId: request.userId,
                      ...(replyIntent ? { reply: replyIntent } : {}),
                      authentication: readSessionAccessAuthenticationFromRequest(request),
                      driveReach,
                      sessionId,
                      ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                      localId,
                      ciphertext: ciphertext ?? "",
                      ...(targetMachineId ? { targetMachineId } : {}),
                      messageRole,
                      ...(deliveryMode ? { deliveryMode } : {}),
                      ...(admissionMode ? { admissionMode } : {}),
                      requestedAction,
                      ...(resumeWhenAvailable !== undefined ? { resumeWhenAvailable } : {}),
                      ...(typeof request.id === "string" ? { diagnosticCorrelationId: request.id } : {}),
                  }));

            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "forbidden" && res.code === "machine_reach_denied") {
                    return reply.code(403).send({ error: res.code, details: res.details });
                }
                const code = getOptionalErrorCode(res);
                const payload = { error: res.error, ...(code ? { code } : {}),
                    ...('failureCause' in res && res.failureCause ? { failureCause: res.failureCause } : {}),
                    ...('requestId' in res && res.requestId ? { requestId: res.requestId } : {}) };
                if (res.error === "invalid-params") {
                    return reply.code(400).send(payload);
                }
                if (res.error === "forbidden") return reply.code(403).send(payload);
                if (res.error === "session-not-found") return reply.code(404).send(payload);
                if (res.error === "transaction-unavailable") return sendTransactionUnavailable(reply, res);
                return reply.code(500).send({ error: res.error });
            }

            await publishEnqueuedPendingMessage({
                actorUserId: request.userId, sessionId, executionRunId: request.params.runId, result: res,
            });

            if (res.suppressed === true) {
                return reply.send({
                    didWrite: false,
                    suppressed: true,
                    ...toPendingStateJson(res, request.params.runId),
                });
            }

            return reply.send({
                didWrite: res.didWrite,
                ...(res.terminal === true
                    ? {
                        terminal: true as const,
                        message: serializePendingMaterializedMessage(res.message),
                    }
                    : {
                        pending: toPendingJson(res.pending),
                        ...(res.managedActivationLocalId ? { managedActivationLocalId: res.managedActivationLocalId } : {}),
                        ...(request.authTokenKind === 'account' && res.pendingActivationAuthorization
                            ? { pendingActivationAuthorization: res.pendingActivationAuthorization } : {}),
                    }),
                ...(res.terminal === true
                    ? { requestedAction: res.message.requestedAction }
                    : res.pending.requestedAction
                        ? { requestedAction: res.pending.requestedAction }
                        : {}),
                ...toPendingStateJson(res, request.params.runId),
            });
        },
    );

    app.patch(
        `${basePath}/:localId/action`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: executionRunTarget
                    ? z.strictObject({ requestedAction: PendingMessageRequestedActionV1Schema })
                    : z.strictObject({
                        requestedAction: PendingMessageRequestedActionV1Schema,
                        resumeWhenAvailable: z.optional(z.boolean()),
                        expectedQuotaRefusalAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
                    }),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                ...(!executionRunTarget ? { apiTokenSessionAction: "session.message.send" as const,
                    restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId" } } : {}),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const requester = captureHomeCloudActionRequester(request, undefined, request.id);
            const res = await updatePendingRequestedAction({
                actorUserId: requester.accountId,
                authentication: requester.authentication,
                sessionId,
                ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                localId,
                requestedAction: request.body.requestedAction,
                ...('expectedQuotaRefusalAtMs' in request.body && typeof request.body.expectedQuotaRefusalAtMs === 'number'
                    ? { expectedQuotaRefusalAtMs: request.body.expectedQuotaRefusalAtMs } : {}),
                ...(!executionRunTarget
                    && "resumeWhenAvailable" in request.body
                    && typeof request.body.resumeWhenAvailable === "boolean"
                    ? { resumeWhenAvailable: request.body.resumeWhenAvailable }
                    : {}),
            });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "action-conflict" || res.error === "already-sent") return reply.code(409).send({ error: res.error });
                if (res.error === "reset-start-unsupported") return reply.code(409).send({ error: res.error });
                if (res.error === 'broker-admission-refused') return reply.code(409).send(res.failure);
                if (res.error === "transaction-unavailable") return sendTransactionUnavailable(reply, res);
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                recipientCursors: res.recipientCursors,
                ...(res.activationTarget ? { activationTarget: res.activationTarget } : {}),
                ...(res.resetStartWakeTarget ? { resetStartWakeTarget: res.resetStartWakeTarget } : {}),
            });
            if (res.homeWakePlacement) {
                const reportCleanupFailure = (error: unknown) => logUnexpectedRequestError(error, {
                    module: 'fastify-error', httpRequestId: request.id, method: request.method, route: request.routeOptions.url,
                });
                const placement = res.homeWakePlacement;
                void import('@/app/session/cloud/reopenAdmittedHomeCloudSession').then(({ scheduleIdleHomeCloudWake }) =>
                    scheduleIdleHomeCloudWake({
                        placement, localId, requester, openPublisher: app.openHomeCloudPublisher, reportCleanupFailure,
                        context: { surface: 'api', serverId: placement.homeId, actionRequestId: requester.requestId },
                    })).catch(reportCleanupFailure);
            }
            return reply.send({ ok: true, didUpdate: res.didUpdate, requestedAction: res.requestedAction, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    if (!executionRunTarget) app.post(
        `${basePath}/activation/fail`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string() }),
                body: PendingActivationFailureRequestV1Schema,
                querystring: PendingActivationFailureQueryV1Schema,
            },
            config: {
                restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
            },
        },
        async (request, reply) => {
            const res = await markPendingActivationFailed({
                actorUserId: request.userId,
                sessionId: request.params.sessionId,
                requestId: request.body.requestId,
                requestedAt: request.body.requestedAt,
                failureCode: request.body.failureCode,
                failureDetails: request.query.failureDetails,
                scopedReopen: request.restrictedMachineSessionAdmission?.kind === 'runtime-call',
                diagnosticContext: { route: `${basePath}/activation/fail`,
                    callerMachineId: request.externalActionExecutionMachineId ?? null,
                    callerInstallationId: request.externalActionExecutionAuthorizationBinding?.installationId ?? null },
            });
            if (!res.ok) {
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found") return reply.code(404).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }
            if (res.didFail) {
                await emitPendingChanged({
                    sessionId: request.params.sessionId,
                    changedByAccountId: request.userId,
                    pendingCount: res.pendingCount,
                    pendingBlockedCount: res.pendingBlockedCount,
                    pendingVersion: res.pendingVersion,
                    recipientCursors: res.recipientCursors,
                });
            }
            return reply.send({ ok: true, didFail: res.didFail });
        },
    );

    app.patch(
        `${basePath}/:localId`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: z.union([
                    mutationBody({
                        ciphertext: z.string().check(z.minLength(1)),
                        usageTimingV1: UsageWriteTimingBoundsV1Schema,
                        replacementLocalId: z.optional(PendingLocalIdSchema),
                        replacementMutationFingerprint: z.optional(PendingMessageMutationFingerprintV1Schema),
                        messageRole: z.optional(z.unknown()),
                    }),
                    mutationBody({
                        content: executionRunTarget ? StrictSessionStoredMessageContentEnvelopeSchema : SessionStoredMessageContentSchema,
                        ...(!executionRunTarget ? { brokerPress: z.optional(SignedBrokerPressV1Schema),
                            sessionSelection: z.optional(AgentSessionSelectionV1Schema) } : {}),
                        usageTimingV1: UsageWriteTimingBoundsV1Schema,
                        replacementLocalId: z.optional(PendingLocalIdSchema),
                        replacementMutationFingerprint: z.optional(PendingMessageMutationFingerprintV1Schema),
                        messageRole: z.optional(z.unknown()),
                    }),
                ]),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                ...(!executionRunTarget ? { apiTokenSessionAction: "session.message.send" as const,
                    restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId" } } : {}),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const body = request.body as unknown;
            const ciphertext =
                body && typeof body === "object" && "ciphertext" in body && typeof (body as { ciphertext?: unknown }).ciphertext === "string"
                    ? (body as { ciphertext: string }).ciphertext
                    : null;
            const content =
                body && typeof body === "object" && "content" in body
                    ? ((body as { content: SessionStoredMessageContent }).content ?? null)
                    : null;
            const messageRole =
                body && typeof body === "object" && "messageRole" in body
                    ? (body as { messageRole?: unknown }).messageRole
                    : null;
            const replacementLocalId =
                body && typeof body === "object"
                    && "replacementLocalId" in body
                    && typeof (body as { replacementLocalId?: unknown }).replacementLocalId === "string"
                    ? (body as { replacementLocalId: string }).replacementLocalId
                    : undefined;
            const replacementMutationFingerprint =
                body && typeof body === "object"
                    && "replacementMutationFingerprint" in body
                    && typeof (body as { replacementMutationFingerprint?: unknown }).replacementMutationFingerprint === "string"
                    ? (body as { replacementMutationFingerprint: string }).replacementMutationFingerprint
                    : undefined;
            const usageTimingV1 = body && typeof body === 'object' && 'usageTimingV1' in body
                ? UsageWriteTimingBoundsV1Schema.parse(body.usageTimingV1) : undefined;

            const brokerPress = body && typeof body === 'object' && 'brokerPress' in body
                ? SignedBrokerPressV1Schema.parse(body.brokerPress) : undefined;
            const sessionSelection = body && typeof body === 'object' && 'sessionSelection' in body
                ? AgentSessionSelectionV1Schema.parse(body.sessionSelection) : undefined;
            const res = await (content
                ? updatePendingMessage({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId, content, usageTimingV1, replacementLocalId, replacementMutationFingerprint, messageRole, brokerPress, sessionSelection })
                : updatePendingMessage({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId, ciphertext: ciphertext ?? "", usageTimingV1, replacementLocalId, replacementMutationFingerprint, messageRole }));
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") {
                    const payload: { error: string; code?: string } = { error: res.error };
                    const code = getOptionalErrorCode(res);
                    if (code) payload.code = code;
                    return reply.code(400).send(payload);
                }
                if (res.error === "forbidden") {
                    return reply.code(403).send({ error: res.error, ...(res.code ? { code: res.code } : {}) });
                }
                if (res.error === "session-not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "local-id-conflict") return reply.code(409).send({ error: res.error });
                if (res.error === "pending-mutation-conflict") return reply.code(409).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                if (res.error === 'broker-admission-refused') return reply.code(409).send(res.failure);
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                meaningfulActivityAt: res.meaningfulActivityAt,
                recipientCursors: res.recipientCursors,
            });
            return reply.send({ ok: true, localId: res.localId, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    for (const withdraw of [false, true]) app.route({
            method: withdraw ? 'POST' : 'DELETE',
            url: `${basePath}/:localId${withdraw ? '/withdraw' : ''}`,
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                ...(withdraw ? { body: PendingWithdrawBodySchema } : {}),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                ...(withdraw || !executionRunTarget ? { apiTokenSessionAction: withdraw ? 'session.pending.withdraw' as const : "session.message.send" as const,
                    restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId" } } : {}),
            },
        handler: async (request, reply) => {
            const { sessionId, localId } = request.params;
            const res = await deletePendingMessage({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId,
                ...(withdraw ? { withdraw: true, withdrawReason: (request.body as z.infer<typeof PendingWithdrawBodySchema>).reason } : {}) });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") {
                    const payload: { error: string; code?: string } = { error: res.error };
                    const code = getOptionalErrorCode(res);
                    if (code) payload.code = code;
                    return reply.code(400).send(payload);
                }
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                remainingNativeRequestCountsV1: res.remainingNativeRequestCountsV1,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                meaningfulActivityAt: res.meaningfulActivityAt,
                recipientCursors: res.recipientCursors,
            });
            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId), ...(withdraw && res.outcome ? { outcome: res.outcome } : {}) });
        },
    });

    app.post(
        `${basePath}/:localId/discard`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: z.optional(mutationBody({ reason: z.optional(z.string()), errorDetail: z.optional(PendingDeliveryFailureCauseV1Schema) })),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
                ...(!executionRunTarget ? { apiTokenSessionAction: "session.message.send" as const,
                    restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId" } } : {}),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const reason = request.body?.reason;

            const res = await discardPendingMessage({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId, reason, ...(request.body?.errorDetail ? { errorDetail: request.body.errorDetail } : {}) });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                meaningfulActivityAt: res.meaningfulActivityAt,
                recipientCursors: res.recipientCursors,
            });
            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    app.post(
        `${basePath}/:localId/restore`,
        {
            preHandler: app.authenticate,
            schema: { params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }) },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const res = await restorePendingMessage({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId });
            if (!res.ok) {
                if (res.error === "transaction-unavailable") return sendTransactionUnavailable(reply, res);
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                meaningfulActivityAt: res.meaningfulActivityAt,
                recipientCursors: res.recipientCursors,
            });
            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    app.post(
        `${basePath}/reorder`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string() }),
                body: mutationBody({ orderedLocalIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)) }),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending"),
            },
        },
        async (request, reply) => {
            const { sessionId } = request.params;
            const res = await reorderPendingMessages({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), orderedLocalIds: request.body.orderedLocalIds });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found") return reply.code(404).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            if (res.didWrite) {
                await emitPendingChanged({
                    sessionId,
                    changedByAccountId: request.userId,
                    pendingCount: res.pendingCount,
                    pendingBlockedCount: res.pendingBlockedCount,
                    pendingVersion: res.pendingVersion,
                    ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                    recipientCursors: res.recipientCursors,
                });
            }
            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    if (!executionRunTarget) app.post(
        `${basePath}/:localId/delivery/block`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: z.object({
                    reason: z.union([PendingDeliveryBlockedReasonSchema, z.literal(BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG)]),
                    runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
                }),
            },
            config: {
                restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending.materialize"),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const reason = request.body.reason === BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG ? 'runtime_config_blocked' : request.body.reason;
            const res = await blockPendingDelivery({
                actorUserId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                sessionId,
                ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                localId,
                reason,
                runtimeIssueV1: request.body.runtimeIssueV1,
                onlyIfUndispatched: request.body.reason === BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG ? true : undefined,
            });
            if (!res.ok) {
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            await publishBlockedPendingDelivery({
                actorUserId: request.userId, sessionId, executionRunId: request.params.runId, result: res,
            });

            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    app.post(
        `${basePath}/:localId/delivery/dismiss`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: z.optional(mutationBody({})),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending.materialize"),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const res = await dismissPendingDelivery({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}), localId });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict") return reply.code(409).send({ error: res.error });
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                recipientCursors: res.recipientCursors,
            });
            return reply.send({ ok: true, didDismiss: res.didDismiss, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    app.post(
        `${basePath}/:localId/delivery/send-as-new`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }),
                body: mutationBody({}),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending.materialize"),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const res = await sendPendingDeliveryAsNew({
                actorUserId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                sessionId,
                ...(request.params.runId ? { targetExecutionRunId: request.params.runId } : {}),
                localId,
            });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found" || res.error === "not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "delivery-settlement-conflict" || res.error === "identity-conflict") {
                    return reply.code(409).send({ error: res.error });
                }
                return reply.code(500).send({ error: res.error });
            }

            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                recipientCursors: res.recipientCursors,
                ...(res.activationTarget ? { activationTarget: res.activationTarget } : {}),
            });
            return reply.send({ ok: true, newLocalId: res.newLocalId, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    if (!executionRunTarget) app.post(
        `${basePath}/:localId/delivery/handled`,
        {
            preHandler: app.authenticate,
            schema: { params: z.object({ runId, sessionId: z.string(), localId: PendingLocalIdSchema }) },
            config: {
                restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending.materialize"),
            },
        },
        async (request, reply) => {
            const { sessionId, localId } = request.params;
            const res = await markPendingDeliveryHandled({ actorUserId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request), sessionId, localId });
            if (!res.ok) {
                const authenticationStatus = pendingAuthenticationStatus(res.error);
                if (authenticationStatus) return reply.code(authenticationStatus).send({ error: res.error });
                if (res.error === "invalid-params") return reply.code(400).send({ error: res.error });
                if (res.error === "forbidden") return reply.code(403).send({ error: res.error });
                if (res.error === "session-not-found") return reply.code(404).send({ error: res.error });
                if (res.error === "transcript-conflict") {
                    if (res.pendingStateChanged === true) {
                        const recipientCursors = res.recipientCursors ?? [];
                        await emitPendingChanged({
                            sessionId,
                            changedByAccountId: request.userId,
                            pendingCount: res.pendingCount ?? 0,
                            pendingBlockedCount: res.pendingBlockedCount,
                            pendingVersion: res.pendingVersion ?? 0,
                            ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                            recipientCursors,
                        });
                    }
                    return reply.code(409).send({ error: res.error });
                }
                return reply.code(500).send({ error: res.error });
            }

            await emitCommittedPendingDeliveryMessage({
                sessionId,
                message: res.message,
                eventKind: res.didUpdate === true && res.didWrite !== true ? "message-updated" : "new-message",
                recipientCursors: res.recipientCursorsMessage,
                readyProjection: res.readyProjection,
            });
            await emitPendingChanged({
                sessionId,
                changedByAccountId: request.userId,
                pendingCount: res.pendingCount,
                pendingBlockedCount: res.pendingBlockedCount,
                pendingVersion: res.pendingVersion,
                ...(request.params.runId ? { recipient: { kind: "execution_run" as const, runId: request.params.runId } } : {}),
                recipientCursors: res.recipientCursorsPending ?? res.recipientCursors,
            });
            return reply.send({ ok: true, ...toPendingStateJson(res, request.params.runId) });
        },
    );

    if (!executionRunTarget) app.post(
        `${basePath}/materialize-next`,
        {
            preHandler: app.authenticate,
            schema: {
                params: z.object({ runId, sessionId: z.string() }),
                body: z.optional(z.object({
                    deliveryState: z.optional(z.literal("provider")),
                    deliveryTiming: z.optional(z.enum(["after_foreground_ready", "after_runtime_idle"])),
                    foregroundState: z.optional(z.enum(["ready", "active_steerable", "active_unsteerable"])),
                })),
            },
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.pending.materialize"),
            },
        },
        async (_request, reply) => {
            return reply.code(403).send({ error: "forbidden" });
        },
    );
}
