import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { decodeSessionMessageContentFromStorage, decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import { canReadSessionConnectedAccountReferences, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Prisma } from "@prisma/client";
import type { FastifyRequest } from "fastify";
import { catchupFollowupFetchesCounter } from "@/app/monitoring/metrics/index";
import { EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1, EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_REFERENCED_USER_ROWS_V1, EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_SNAPSHOT_TURNS_V1, ExternalShareableTranscriptSnapshotShapeV1Schema, isExternalShareableTranscriptWirePayloadWithinLimitV1, type ExternalShareableTranscriptSnapshotV1 } from '@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1';
import { projectSessionMessageAccountActors } from "@/app/session/messages/projectSessionMessageAccountActors";
import { parseSessionMessageSidechainId } from "@/app/session/parseSessionMessageSidechainId";
import { buildSessionMessagePublicationWhere, buildShareableSessionMessagePublicationWhere, isExternalShareableSessionTurnVisible, isSessionTranscriptPublicationBlocked, hasSessionTranscriptPublicationLiveFacts, loadSessionTranscriptPublication, POSTGRES_MESSAGE_PUBLICATION_CEILING_CLAUSE, resolveExternalShareableTranscriptBlockedFromSeq, resolveExternalShareableTranscriptTurnSettlementBlockedFromSeq, resolveSessionTranscriptPublicationCeiling } from "@/app/session/sessionTranscriptPublicationPolicy";
import { parseStoredSessionTurns } from "@/app/session/turns/parseSessionTurnState";
import { isSessionTurnTranscriptAnchorProjectionCurrent } from "@/app/session/turns/sessionTurnTranscriptAnchorProjection";
import { ensureSessionTurnTranscriptAnchorProjection } from "@/app/session/turns/sessionTurnTranscriptAnchorProjectionBackfill";
import { resolveSessionTurnProjectionSeqs, type SessionTurnProjectionSeqs } from "./resolveSessionTurnProjectionSeqs";
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { postgresAccountDisplayProfileJsonSql, type AccountDisplayProfileRow } from "@/app/account/profile/accountDisplayProfile";
import { isSessionCollaborationEnabled, parsePostgresSessionAccessRawRow, POSTGRES_SESSION_PAGE_ACCESS_PROJECTION_SQL, readSessionAccessProjectionRowInTx, resolveSessionAccessForOperation, type PostgresSessionPageAccessRawRow } from '@/app/session/access/sessionAccess';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { db } from "@/storage/db";
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { PRESENT_USER_REQUIRED_ERROR } from "@/app/api/utils/apiTokenRouteAdmission";
import { type SessionMessagePageResponse, type SessionListPreviewQuery, isAdmittedSessionListPreviewRequest, readExternalShareableSequence, projectExternalShareableReferencedUserRow, resolveRequestedMessageRoles, buildRequestedMessageRoleWhere, SESSION_MESSAGE_PAGE_ROW_SELECT, findAvailableSessionToolOutputs, projectSessionMessagePage, SESSION_MESSAGE_PAGE_DEFAULT_LIMIT, POSTGRES_SESSION_MESSAGE_PAGE_COLUMNS_SQL, getPostgresSessionMessageRawReader, normalizePostgresSessionMessageRawRow, collectAvailableSessionToolOutputsFromProjection, type PostgresSessionMessagePageRawRow } from './sessionMessagePageProjection';
import { isSideQuestionTranscriptCallId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SESSION_MESSAGE_NOT_FOUND_ERROR } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { decodeSessionMessageToolOutput } from '@/storage/sessionMessageToolOutput';
import { readSessionMessagePageActivity } from './readSessionMessagePageActivity';
import { groupStoredMessageReactionFacts, readMessageReactionsForTargetsInTx } from '@/app/expressions/messageReactions';

const MAX_CACHED_MESSAGE_PAGE_CTE_SQL = 64;
const messagePageCteSqlCache = new Map<string, string>();

function buildSingleStatementMessagePageCteSql(
    filterSql: string,
    orderDirection: 'ASC' | 'DESC',
    limitParam: string,
    includeReactions: boolean,
): string {
    const key = `${orderDirection}\0${limitParam}\0${filterSql}\0${includeReactions}`;
    let sql = messagePageCteSqlCache.get(key);
    if (sql !== undefined) return sql;
    sql = `WITH session_access AS (
${POSTGRES_SESSION_PAGE_ACCESS_PROJECTION_SQL}
),
page_rows AS (
    SELECT
        ROW_NUMBER() OVER (ORDER BY m."seq" ${orderDirection}) AS "__rn",
        m."id" AS "msg_id",
        m."sessionId" AS "msg_sessionId",
        m."seq" AS "msg_seq",
        m."localId" AS "msg_localId",
        m."sidechainId" AS "msg_sidechainId",
        m."messageRole" AS "msg_messageRole",
        m."contentBytes" AS "msg_contentBytes",
        m."content" AS "msg_content",
        m."toolOutputExpiredAfterDays" AS "msg_toolOutputExpiredAfterDays",
        m."deliveryResolution" AS "msg_deliveryResolution",
        m."acceptedTurnKind" AS "msg_acceptedTurnKind",
        m."acceptedTurnId" AS "msg_acceptedTurnId",
        m."turnStartWitnessId" AS "msg_turnStartWitnessId",
        m."createdAt" AS "msg_createdAt",
        m."updatedAt" AS "msg_updatedAt",
        m."sourceCreatedAt" AS "msg_sourceCreatedAt",
        m."sourceUpdatedAt" AS "msg_sourceUpdatedAt",
        m."transcriptObservationProvenance" AS "msg_transcriptObservationProvenance",
        m."surfaceItemReference" AS "msg_surfaceItemReference",
        m."inputAdmissionReceipt" AS "msg_inputAdmissionReceipt",
        m."authorAccountId" AS "msg_authorAccountId",
        (m."toolOutputBytes" IS NOT NULL) AS "msg_hasToolOutput"
    FROM session_access sa
    CROSS JOIN LATERAL (
        SELECT m.*
        FROM "SessionMessage" m
        WHERE m."sessionId" = sa."id"
          AND NOT sa."needsTeamAuthQualification" AND ${filterSql}
        ORDER BY m."seq" ${orderDirection}
        LIMIT ${limitParam}
    ) m
),
author_profiles AS (
    SELECT COALESCE(jsonb_agg(${postgresAccountDisplayProfileJsonSql("a")}), '[]'::jsonb) AS "profiles"
    FROM "Account" a
    WHERE a."id" IN (
        SELECT DISTINCT pr."msg_authorAccountId" FROM page_rows pr WHERE pr."msg_authorAccountId" IS NOT NULL
        UNION
        SELECT DISTINCT pr."msg_inputAdmissionReceipt"->>'actorAccountId'
        FROM page_rows pr
        WHERE pr."msg_inputAdmissionReceipt" IS NOT NULL
          AND pr."msg_inputAdmissionReceipt"->>'actorAccountId' IS NOT NULL
    )
)
SELECT
    sa."id", sa."primaryTeamId", sa."accountId", sa."seq", sa."currentStorageState",
    sa."acceptedThroughServerSeq", sa."materializationPublicationId",
    sa."materializedThroughSourceAt", sa."publishedThroughServerSeq",
    sa."metadataLayoutVersion", sa."latestTurnId", sa."updatedAt",
    sa."accountStatus", sa."needsTeamAuthQualification",
    CASE WHEN pr."__rn" IS NULL OR pr."__rn" = 1 THEN sa."grants" ELSE NULL END AS "grants",
    CASE WHEN pr."__rn" IS NULL OR pr."__rn" = 1 THEN ap."profiles" ELSE NULL END AS "authorProfiles",
    pr."msg_id", pr."msg_sessionId", pr."msg_seq", pr."msg_localId", pr."msg_sidechainId",
    pr."msg_messageRole", pr."msg_contentBytes", pr."msg_content",
    pr."msg_toolOutputExpiredAfterDays", pr."msg_deliveryResolution",
    pr."msg_acceptedTurnKind", pr."msg_acceptedTurnId", pr."msg_turnStartWitnessId",
    pr."msg_createdAt", pr."msg_updatedAt", pr."msg_sourceCreatedAt", pr."msg_sourceUpdatedAt",
    pr."msg_transcriptObservationProvenance", pr."msg_surfaceItemReference",
    pr."msg_inputAdmissionReceipt", pr."msg_authorAccountId", pr."msg_hasToolOutput",
    ${includeReactions ? `(
        SELECT jsonb_agg(jsonb_build_object(
            'targetKind', r."targetKind", 'targetId', r."targetId", 'actorId', r."actorId",
            'equalityToken', r."equalityToken", 'encryptedPayload', r."encryptedPayload"
        ) ORDER BY r."actorId", r."equalityToken")
        FROM "MessageReaction" r
        WHERE r."targetKind" = 'session_message' AND r."targetId" = pr."msg_id"
          AND pr."__rn" < ${limitParam}
    )` : 'NULL'} AS "reactionFacts"
FROM session_access sa
CROSS JOIN author_profiles ap
LEFT JOIN page_rows pr ON TRUE
ORDER BY pr."__rn" ASC NULLS LAST`;
    if (messagePageCteSqlCache.size < MAX_CACHED_MESSAGE_PAGE_CTE_SQL) {
        messagePageCteSqlCache.set(key, sql);
    }
    return sql;
}

type PostgresSingleStatementMessagePageRow = PostgresSessionPageAccessRawRow & Readonly<{
    authorProfiles: readonly AccountDisplayProfileRow[] | string | null;
    reactionFacts: readonly unknown[] | string | null;
    msg_id: string | null;
    msg_sessionId: string | null;
    msg_seq: number | bigint | null;
    msg_localId: string | null;
    msg_sidechainId: string | null;
    msg_messageRole: string | null;
    msg_contentBytes: Uint8Array | null;
    msg_content: PrismaJson.SessionMessageStoredContent | null;
    msg_toolOutputExpiredAfterDays: number | null;
    msg_deliveryResolution: PostgresSessionMessagePageRawRow['deliveryResolution'] | null;
    msg_acceptedTurnKind: string | null;
    msg_acceptedTurnId: string | null;
    msg_turnStartWitnessId: string | null;
    msg_createdAt: Date | string | null;
    msg_updatedAt: Date | string | null;
    msg_sourceCreatedAt: Date | string | null;
    msg_sourceUpdatedAt: Date | string | null;
    msg_transcriptObservationProvenance: PostgresSessionMessagePageRawRow['transcriptObservationProvenance'] | null;
    msg_surfaceItemReference: PostgresSessionMessagePageRawRow['surfaceItemReference'] | null;
    msg_inputAdmissionReceipt: PostgresSessionMessagePageRawRow['inputAdmissionReceipt'] | null;
    msg_authorAccountId: string | null;
    msg_hasToolOutput: boolean | null;
}>;

/** Paginated projections share admission and row projection with first-page batches. */
export async function readSessionMessagePage(input: Readonly<{
    userId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    query?: SessionListPreviewQuery;
    previewRequest?: Pick<FastifyRequest, "externalActionExecutionAuthorized" | "externalActionEffectActionId" | "externalActionExecutionTarget">;
}>): Promise<SessionMessagePageResponse> {
    const { userId, sessionId, authentication, query } = input;
    const previewRequest = input.previewRequest ?? {};
    if (!isAdmittedSessionListPreviewRequest({ request: previewRequest, sessionId, query })) {
        return { status: 403, body: { error: PRESENT_USER_REQUIRED_ERROR } };
    }
    const sessionListPreviewProjection = previewRequest.externalActionExecutionAuthorized === true
        && previewRequest.externalActionEffectActionId === "session.list";
    const externalShareableProjection = query?.projection === "externalShareableV1";
    const turnProjection = query?.projection === "turns";
    const activityProjection = query?.projection === "activity";
    const { beforeSeq, afterSeq, messageSeq, targetExecutionRunId } = query ?? {};
    const limit = messageSeq === undefined
        ? query?.limit ?? (externalShareableProjection
            ? EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1
            : SESSION_MESSAGE_PAGE_DEFAULT_LIMIT)
        : 1;
    const parsedRoles = resolveRequestedMessageRoles(query);
    if (!parsedRoles.ok) {
        return { status: 400, body: { error: "Invalid parameters", code: "invalid-role" } };
    }
    const roles = parsedRoles.roles;
    const scope = (() => {
        const raw = query?.scope;
        if (raw === "all" || raw === "sidechain" || raw === "main")
            return raw;
        return "main";
    })();
    if (activityProjection && scope !== "main") {
        return { status: 400, body: { error: "Invalid parameters", code: "invalid-activity-scope" } };
    }
    const parsedSidechainId = parseSessionMessageSidechainId(query?.sidechainId, { emptyString: "null" });
    const sidechainId = parsedSidechainId.ok ? parsedSidechainId.sidechainId : null;
    if (scope === "sidechain" && sidechainId === null) {
        return { status: 400, body: { error: "Invalid parameters", code: "missing-sidechain-id" } };
    }
    if (afterSeq !== undefined) {
        catchupFollowupFetchesCounter.inc({ type: 'session-messages-afterSeq' });
    }
    const where: Prisma.SessionMessageWhereInput = {
        sessionId,
        ...(query?.messageId === undefined ? {} : { id: query.messageId }),
        ...(messageSeq === undefined ? {} : { seq: messageSeq }),
        ...(targetExecutionRunId === undefined ? {} : { targetExecutionRunId }),
    };
    if (scope === "main")
        where.sidechainId = null;
    if (scope === "sidechain")
        where.sidechainId = sidechainId;
    const roleWhere = buildRequestedMessageRoleWhere(roles);
    if (roleWhere)
        Object.assign(where, roleWhere);
    if (beforeSeq !== undefined) {
        where.seq = { lt: beforeSeq };
    }
    if (afterSeq !== undefined) {
        where.seq = { gt: afterSeq };
    }
    // Admit once before writing the requested Session's predecessor projections.
    // Conversion pages must not run inside the finite transcript read snapshot.
    const admittedAccessDecision = turnProjection || externalShareableProjection
        ? await captureReadSnapshot(tx => resolveSessionAccessForOperation(tx, { accountId: userId,
            sessionId, authentication, capability: 'readTranscript' }))
        : undefined;
    if (admittedAccessDecision?.status === 'allowed') {
        await ensureSessionTurnTranscriptAnchorProjection(sessionId);
    }
    // On PostgreSQL, an ordinary transcript page (no turn/external/activity/detached-output
    // projection, no runtime principal, no cross-session disclosure check) captures Session
    // access, publication ceiling, SessionMessage rows (+ inline hasToolOutput), and author
    // display profiles in ONE atomic MVCC CTE with 0 interactive TXs and 0 pool pinning.
    // Exact selection shares the finite snapshot used by the portable reader so the
    // selected envelope and any promotion marker use the same publication ceiling.
    const canUseSingleStatementPostgresPage = messageSeq === undefined
        && !turnProjection
        && !externalShareableProjection
        && !activityProjection
        && query?.includeToolOutput !== "true"
        && !authentication.sessionRuntimePrincipal
        && (!authentication.contentDisclosureSessionId || authentication.contentDisclosureSessionId === sessionId)
        && resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres';
    if (canUseSingleStatementPostgresPage) {
        const params: unknown[] = [
            [sessionId],
            [userId],
            isSessionCollaborationEnabled(),
            [...TEAM_PRINCIPAL_ROLES_V1],
        ];
        const filterClauses: string[] = [POSTGRES_MESSAGE_PUBLICATION_CEILING_CLAUSE];
        if (query?.messageId !== undefined) {
            params.push(query.messageId);
            filterClauses.push(`m."id" = $${params.length}`);
        }
        if (targetExecutionRunId !== undefined) {
            params.push(targetExecutionRunId);
            filterClauses.push(`m."targetExecutionRunId" = $${params.length}`);
        }
        if (scope === "main") {
            filterClauses.push('m."sidechainId" IS NULL');
        } else if (scope === "sidechain") {
            params.push(sidechainId);
            filterClauses.push(`m."sidechainId" = $${params.length}`);
        }
        if (roles.length > 0) {
            params.push(roles);
            filterClauses.push(roles.includes("user")
                ? `(m."messageRole" = ANY($${params.length}::text[]) OR m."messageRole" IS NULL)`
                : `m."messageRole" = ANY($${params.length}::text[])`);
        }
        if (beforeSeq !== undefined) {
            params.push(beforeSeq);
            filterClauses.push(`m."seq" < $${params.length}`);
        }
        if (afterSeq !== undefined) {
            params.push(afterSeq);
            filterClauses.push(`m."seq" > $${params.length}`);
        }
        const orderDirection = afterSeq !== undefined ? 'ASC' : 'DESC';
        params.push(limit + 1);
        const limitParam = `$${params.length}`;
        const cteSql = buildSingleStatementMessagePageCteSql(
            filterClauses.join(' AND '),
            orderDirection,
            limitParam,
            !sessionListPreviewProjection,
        );

        const rawRows = await inReadSnapshot(async (tx) => {
            const pgReader = getPostgresSessionMessageRawReader(tx);
            if (!pgReader) return null;
            return pgReader.$queryRawUnsafe<PostgresSingleStatementMessagePageRow[]>(cteSql, ...params);
        }, { singleStatementRead: true });

        if (rawRows !== null) {
            const firstRow = rawRows[0];
            if (!firstRow) {
                return { status: 404, body: { error: 'Session not found' } };
            }
            if (!firstRow.needsTeamAuthQualification) {
                const sessionAccessRow = parsePostgresSessionAccessRawRow(firstRow);
                const accessDecision = await resolveSessionAccessForOperation(db, {
                    accountId: userId,
                    sessionId,
                    authentication,
                    capability: 'readTranscript',
                    row: sessionAccessRow,
                });
                if (accessDecision.status === "authentication_required") {
                    return { status: 403, body: { error: "team_authentication_required" } };
                }
                if (accessDecision.status === "authentication_unavailable") {
                    return { status: 503, body: { error: "team_authentication_unavailable" } };
                }
                if (accessDecision.status !== "allowed") {
                    return { status: 404, body: { error: 'Session not found' } };
                }
                // Single pass capped at `limit`: normalize and decode directly into one row object
                // (avoids 3 intermediate object allocations and rest-destructuring per message row).
                const resultMessages: (ReturnType<typeof normalizePostgresSessionMessageRawRow> extends infer N
                    ? Omit<N, "content" | "contentBytes"> & { content: PrismaJson.SessionMessageContent }
                    : never)[] = [];
                const storedReactionFacts: unknown[] = [];
                let hasMore = false;
                for (let i = 0; i < rawRows.length; i += 1) {
                    const row = rawRows[i]!;
                    if (row.msg_id === null) continue;
                    if (resultMessages.length === limit) {
                        hasMore = true;
                        break;
                    }
                    if (row.reactionFacts !== null) {
                        const facts = typeof row.reactionFacts === 'string'
                            ? JSON.parse(row.reactionFacts) as unknown[] : row.reactionFacts;
                        for (const fact of facts) storedReactionFacts.push(fact);
                    }
                    const rawSeq = row.msg_seq!;
                    const rawExpired = row.msg_toolOutputExpiredAfterDays;
                    const rawCreatedAt = row.msg_createdAt!;
                    const rawUpdatedAt = row.msg_updatedAt!;
                    const rawSourceCreatedAt = row.msg_sourceCreatedAt;
                    const rawSourceUpdatedAt = row.msg_sourceUpdatedAt;
                    const rawContentBytes = row.msg_contentBytes;
                    const normalizedBytes = rawContentBytes === null
                        ? null
                        : rawContentBytes instanceof Uint8Array
                            ? (rawContentBytes as Uint8Array<ArrayBuffer>)
                            : (new Uint8Array(rawContentBytes) as Uint8Array<ArrayBuffer>);
                    const decodedContent = decodeSessionMessageContentFromStorage({
                        content: row.msg_content!,
                        contentBytes: normalizedBytes,
                    });
                    resultMessages.push({
                        id: row.msg_id,
                        sessionId: row.msg_sessionId!,
                        seq: typeof rawSeq === "number" ? rawSeq : Number(rawSeq),
                        localId: row.msg_localId,
                        sidechainId: row.msg_sidechainId,
                        messageRole: row.msg_messageRole,
                        content: decodedContent,
                        toolOutputExpiredAfterDays: rawExpired === null
                            ? null
                            : typeof rawExpired === "number"
                                ? rawExpired
                                : Number(rawExpired),
                        deliveryResolution: row.msg_deliveryResolution,
                        acceptedTurnKind: row.msg_acceptedTurnKind,
                        acceptedTurnId: row.msg_acceptedTurnId,
                        turnStartWitnessId: row.msg_turnStartWitnessId,
                        createdAt: rawCreatedAt instanceof Date ? rawCreatedAt : new Date(rawCreatedAt),
                        updatedAt: rawUpdatedAt instanceof Date ? rawUpdatedAt : new Date(rawUpdatedAt),
                        sourceCreatedAt: rawSourceCreatedAt === null
                            ? null
                            : rawSourceCreatedAt instanceof Date
                                ? rawSourceCreatedAt
                                : new Date(rawSourceCreatedAt),
                        sourceUpdatedAt: rawSourceUpdatedAt === null
                            ? null
                            : rawSourceUpdatedAt instanceof Date
                                ? rawSourceUpdatedAt
                                : new Date(rawSourceUpdatedAt),
                        transcriptObservationProvenance: row.msg_transcriptObservationProvenance,
                        surfaceItemReference: row.msg_surfaceItemReference,
                        inputAdmissionReceipt: row.msg_inputAdmissionReceipt,
                        authorAccountId: row.msg_authorAccountId,
                        hasToolOutput: row.msg_hasToolOutput === true,
                    });
                }
                const availableToolOutputIds = sessionListPreviewProjection
                    ? undefined
                    : collectAvailableSessionToolOutputsFromProjection(resultMessages);
                let pageAccountActors: Awaited<ReturnType<typeof projectSessionMessageAccountActors>>;
                if (sessionListPreviewProjection) {
                    pageAccountActors = new Array(resultMessages.length).fill(null);
                } else {
                    const rawProfiles = firstRow.authorProfiles;
                    const parsedProfiles: readonly AccountDisplayProfileRow[] = rawProfiles === null
                        ? []
                        : typeof rawProfiles === 'string'
                            ? (JSON.parse(rawProfiles) as AccountDisplayProfileRow[])
                            : rawProfiles;
                    let profilesById: Map<string, AccountDisplayProfileRow> | undefined;
                    if (parsedProfiles.length > 0) {
                        profilesById = new Map();
                        for (let i = 0; i < parsedProfiles.length; i += 1) {
                            const profile = parsedProfiles[i]!;
                            profilesById.set(profile.id, profile);
                        }
                    }
                    pageAccountActors = await projectSessionMessageAccountActors({
                        readSupporterEnabled: () => isServerFeatureEnabledForHome("supporter"),
                        account: {
                            findMany: async (args) => {
                                if (!profilesById) return [];
                                const matched: AccountDisplayProfileRow[] = [];
                                const ids = args.where.id.in;
                                for (let i = 0; i < ids.length; i += 1) {
                                    const profile = profilesById.get(ids[i]!);
                                    if (profile) matched.push(profile);
                                }
                                return matched;
                            },
                        },
                    }, resultMessages);
                }
                const reactionFactsByTarget = storedReactionFacts.length > 0
                    ? groupStoredMessageReactionFacts(storedReactionFacts) : undefined;
                return projectSessionMessagePage({
                    sessionId,
                    isOwner: accessDecision.access.level === 'owner',
                    resultMessages,
                    hasMore,
                    publicationBlocked: false,
                    externalShareableSnapshot: undefined,
                    turnProjectionNextBeforeSeq: null,
                    pageAccountActors,
                    activity: undefined,
                    pendingOwnsTranscriptLocalIds: undefined,
                    availableToolOutputIds,
                    reactionFactsByTarget,
                    sessionListPreviewProjection,
                    externalShareableProjection: false,
                    turnProjection: false,
                    afterSeq,
                });
            }
        }
    }
    const readPageInTx = async (tx: Tx) => {
        // The access projection already selects all transcript publication columns;
        // load the Session row once in this snapshot instead of querying it twice.
        const sessionAccessRow = admittedAccessDecision === undefined
            ? await readSessionAccessProjectionRowInTx(tx, sessionId, userId)
            : undefined;
        const accessDecision = admittedAccessDecision ?? await resolveSessionAccessForOperation(tx, { accountId: userId,
            sessionId, authentication, capability: 'readTranscript', row: sessionAccessRow });
        if (accessDecision.status !== 'allowed')
            return { messages: [], hasMore: false,
                publicationBlocked: false, externalShareableSnapshot: undefined, accessDecision,
                turnProjectionNextBeforeSeq: null, pageAccountActors: [], activity: undefined, pendingOwnsTranscriptLocalIds: undefined };
        const publication = sessionAccessRow ?? await loadSessionTranscriptPublication(tx, sessionId);
        const currentParticipantWhere = { id: sessionId };
        // TURN PROJECTION: each prompt plus that turn's final reply, read from the anchors
        // `SessionTurn` already materialises. Constraining `where` HERE (rather than
        // querying messages directly) is what keeps the publication filter below applying
        // to this projection exactly as it does to an ordinary page.
        let turnProjectionPaging: SessionTurnProjectionSeqs | null = null;
        if (turnProjection) {
            const turnRows = await tx.sessionTurn.findMany({
                where: {
                    sessionId,
                    session: currentParticipantWhere,
                    transcriptAnchorProjectionVersion: 1,
                    ...(beforeSeq !== undefined
                        ? { transcriptAnchorMinSeq: { lt: beforeSeq } }
                        : {}),
                    // PostgreSQL sorts a turn that has no range yet first; it holds no message to page.
                    transcriptAnchorMaxSeq: { not: null },
                },
                // Uses SessionTurn_transcript_anchor_range_idx.
                orderBy: { transcriptAnchorMaxSeq: 'desc' },
                // One extra turn so `hasMore` is observed rather than guessed.
                take: limit + 1,
                select: {
                    transcriptAnchorsJson: true,
                    transcriptAnchorMinSeq: true,
                    transcriptAnchorMaxSeq: true,
                },
            });
            turnProjectionPaging = resolveSessionTurnProjectionSeqs({ turnRows, turnLimit: limit });
            where.seq = { in: [...turnProjectionPaging.seqs] };
        }
        let inlineAvailableToolOutputIds: ReadonlySet<string> | undefined;
        let fetchedMessages: Awaited<ReturnType<typeof decodeStoredSessionMessages<
            Prisma.SessionMessageGetPayload<{ select: typeof SESSION_MESSAGE_PAGE_ROW_SELECT }>
        >>>;
        const pgMessageReader = messageSeq === undefined && !externalShareableProjection ? getPostgresSessionMessageRawReader(tx) : null;
        if (pgMessageReader) {
            if (turnProjectionPaging !== null && turnProjectionPaging.seqs.length === 0) {
                fetchedMessages = [];
                inlineAvailableToolOutputIds = new Set();
            } else {
                const params: unknown[] = [sessionId];
                const clauses: string[] = ['"sessionId" = $1'];
                if (query?.messageId !== undefined) {
                    params.push(query.messageId);
                    clauses.push(`"id" = $${params.length}`);
                }
                if (targetExecutionRunId !== undefined) {
                    params.push(targetExecutionRunId);
                    clauses.push(`"targetExecutionRunId" = $${params.length}`);
                }
                if (scope === "main") {
                    clauses.push('"sidechainId" IS NULL');
                } else if (scope === "sidechain") {
                    params.push(sidechainId);
                    clauses.push(`"sidechainId" = $${params.length}`);
                }
                if (roles.length > 0) {
                    params.push(roles);
                    clauses.push(roles.includes("user")
                        ? `("messageRole" = ANY($${params.length}::text[]) OR "messageRole" IS NULL)`
                        : `"messageRole" = ANY($${params.length}::text[])`);
                }
                if (turnProjectionPaging !== null) {
                    params.push([...turnProjectionPaging.seqs]);
                    clauses.push(`"seq" = ANY($${params.length}::int[])`);
                } else {
                    if (beforeSeq !== undefined) {
                        params.push(beforeSeq);
                        clauses.push(`"seq" < $${params.length}`);
                    }
                    if (afterSeq !== undefined) {
                        params.push(afterSeq);
                        clauses.push(`"seq" > $${params.length}`);
                    }
                }
                const ceiling = resolveSessionTranscriptPublicationCeiling(publication);
                if (ceiling !== null) {
                    params.push(ceiling);
                    clauses.push(`"seq" <= $${params.length}`);
                }
                const orderDirection = afterSeq !== undefined ? 'ASC' : 'DESC';
                const limitSql = turnProjectionPaging === null
                    ? (() => { params.push(limit + 1); return ` LIMIT $${params.length}`; })()
                    : '';
                const rawRows = await pgMessageReader.$queryRawUnsafe<PostgresSessionMessagePageRawRow[]>(
                    `SELECT ${POSTGRES_SESSION_MESSAGE_PAGE_COLUMNS_SQL} FROM "SessionMessage" WHERE ${clauses.join(' AND ')} ORDER BY "seq" ${orderDirection}${limitSql}`,
                    ...params,
                );
                const decodedRows = decodeStoredSessionMessages(rawRows.map(normalizePostgresSessionMessageRawRow));
                const pageSlice = turnProjectionPaging !== null || decodedRows.length <= limit
                    ? decodedRows
                    : decodedRows.slice(0, limit);
                inlineAvailableToolOutputIds = sessionListPreviewProjection
                    ? undefined
                    : collectAvailableSessionToolOutputsFromProjection(pageSlice);
                fetchedMessages = decodedRows;
            }
        } else if (turnProjectionPaging !== null) {
            if (turnProjectionPaging.seqs.length === 0) {
                fetchedMessages = [];
            } else {
                const orderDirection = afterSeq !== undefined ? 'asc' : 'desc';
                const seqChunks = portableQueryChunks({
                    values: turnProjectionPaging.seqs,
                    bindingsPerValue: 1,
                    fixedBindings: 16,
                });
                const combined: typeof fetchedMessages = [];
                for (const seqChunk of seqChunks) {
                    const chunkWhere: Prisma.SessionMessageWhereInput = { ...where, seq: { in: [...seqChunk] } };
                    const publicationWhere = externalShareableProjection
                        ? buildShareableSessionMessagePublicationWhere({
                            where: chunkWhere,
                            publication,
                            additionalSessionWhere: currentParticipantWhere,
                        })
                        : buildSessionMessagePublicationWhere({
                            where: {
                                ...chunkWhere,
                                session: currentParticipantWhere,
                            },
                            publication,
                        });
                    const chunkRows = await tx.sessionMessage.findMany({
                        where: publicationWhere,
                        orderBy: { seq: orderDirection },
                        select: SESSION_MESSAGE_PAGE_ROW_SELECT,
                    }).then(row => decodeStoredSessionMessages(row));
                    combined.push(...chunkRows);
                }
                if (seqChunks.length > 1) {
                    combined.sort((a, b) => (orderDirection === 'asc' ? a.seq - b.seq : b.seq - a.seq));
                }
                fetchedMessages = combined;
            }
        } else {
            const publicationWhere = externalShareableProjection
                ? buildShareableSessionMessagePublicationWhere({
                    where,
                    publication,
                    additionalSessionWhere: currentParticipantWhere,
                })
                : buildSessionMessagePublicationWhere({
                    where: {
                        ...where,
                        session: currentParticipantWhere,
                    },
                    publication,
                });
            fetchedMessages = await tx.sessionMessage.findMany({
                where: publicationWhere,
                orderBy: { seq: afterSeq !== undefined ? 'asc' : 'desc' },
                take: limit + 1,
                select: SESSION_MESSAGE_PAGE_ROW_SELECT,
            }).then(row => decodeStoredSessionMessages(row));
        }
        const hasMore = turnProjectionPaging !== null
            ? turnProjectionPaging.hasMore
            : fetchedMessages.length > limit;
        let messages = turnProjectionPaging !== null
            ? fetchedMessages
            : hasMore ? fetchedMessages.slice(0, limit) : fetchedMessages;
        const selectedSidechainId = messageSeq === undefined ? null : messages[0]?.sidechainId;
        if (selectedSidechainId && isSideQuestionTranscriptCallId(selectedSidechainId)) {
            const promotionMarker = await tx.sessionMessage.findFirst({
                where: buildSessionMessagePublicationWhere({
                    where: { sessionId, localId: selectedSidechainId, sidechainId: null },
                    publication,
                }),
                select: SESSION_MESSAGE_PAGE_ROW_SELECT,
            });
            // The authorized decrypting client still interprets the opaque marker.
            messages = promotionMarker ? [...messages, ...decodeStoredSessionMessages([promotionMarker])] : [];
        }
        const activitySnapshot = activityProjection && hasSessionTranscriptPublicationLiveFacts(publication)
            ? await readSessionMessagePageActivity(tx, { sessionId, messages,
                includeActivity: beforeSeq === undefined && afterSeq === undefined })
            : undefined;
        let externalShareableSnapshot: ExternalShareableTranscriptSnapshotV1 | undefined;
        let turnSettlementBlockedFromSeq: number | null = null;
        let publicationBlockedFromSeq: number | null = null;
        if (externalShareableProjection) {
            const pageSeqs = messages
                .map((message) => readExternalShareableSequence(message.seq))
                .filter((seq): seq is number => seq !== null);
            const firstPageSeq = pageSeqs.length > 0 ? Math.min(...pageSeqs) : null;
            const lastPageSeq = pageSeqs.length > 0 ? Math.max(...pageSeqs) : null;
            let hasLegacyTurnProjection = false;
            let turnSnapshotExhausted = false;
            let hasInconsistentTurnProjection = false;
            let turnRows: Awaited<ReturnType<typeof tx.sessionTurn.findMany>> = [];
            if (firstPageSeq !== null
                && lastPageSeq !== null) {
                const legacyTurn = await tx.sessionTurn.findFirst({
                    where: {
                        sessionId,
                        session: currentParticipantWhere,
                        transcriptAnchorProjectionVersion: 0,
                    },
                    select: { id: true },
                });
                turnRows = await tx.sessionTurn.findMany({
                    where: {
                        sessionId,
                        session: currentParticipantWhere,
                        transcriptAnchorProjectionVersion: 1,
                        OR: [
                            {
                                transcriptAnchorMinSeq: { lte: lastPageSeq },
                                transcriptAnchorMaxSeq: { gte: firstPageSeq },
                            },
                            // An in-progress turn can have no range yet while its
                            // admitted input is already publication-visible. Keep
                            // that bounded unknown in the same snapshot rather than
                            // allowing a client to cross it and guess later.
                            {
                                status: { in: ["in_progress", "waiting"] },
                                OR: [
                                    { transcriptAnchorMinSeq: null },
                                    { transcriptAnchorMaxSeq: null },
                                ],
                            },
                        ],
                    },
                    orderBy: [{ updatedAt: "asc" }, { createdAt: "asc" }],
                    take: EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_SNAPSHOT_TURNS_V1,
                });
                hasLegacyTurnProjection = legacyTurn !== null;
                turnSnapshotExhausted = turnRows.length >= EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_SNAPSHOT_TURNS_V1;
                hasInconsistentTurnProjection = turnRows.some((row) => !isSessionTurnTranscriptAnchorProjectionCurrent(row));
            }
            const consistentTurnRows = turnRows.filter((row) => isSessionTurnTranscriptAnchorProjectionCurrent(row));
            publicationBlockedFromSeq = resolveExternalShareableTranscriptBlockedFromSeq({
                rows: consistentTurnRows,
                publication,
            });
            turnSettlementBlockedFromSeq = resolveExternalShareableTranscriptTurnSettlementBlockedFromSeq({
                messages,
                turns: consistentTurnRows,
                hasLegacyTurnProjection,
                turnSnapshotExhausted,
                hasInconsistentTurnProjection,
            });
            const visibleTurns = parseStoredSessionTurns(
                consistentTurnRows.filter((row) => isExternalShareableSessionTurnVisible({ row, publication })),
                accessDecision.access.level === 'owner' && canReadSessionConnectedAccountReferences(authentication),
            );
            const pageSeqSet = new Set(pageSeqs);
            const referencedUserSeqs = new Set<number>();
            let exactInputWitnessBlockedFromSeq: number | null = null;
            const completedPageFinals = visibleTurns.flatMap((turn) => {
                const finalAssistantMessageSeq = turn.transcriptAnchors?.finalAssistantMessageSeq;
                return turn.status === "completed"
                    && typeof finalAssistantMessageSeq === "number"
                    && pageSeqSet.has(finalAssistantMessageSeq)
                    ? [{ turn, finalAssistantMessageSeq }]
                    : [];
            }).sort((left, right) => left.finalAssistantMessageSeq - right.finalAssistantMessageSeq);
            for (const { turn, finalAssistantMessageSeq } of completedPageFinals) {
                const outOfPageUserMessageSeqs = (turn.transcriptAnchors?.userMessageSeqs ?? [])
                    .filter((userMessageSeq) => !pageSeqSet.has(userMessageSeq));
                const newlyReferencedUserSeqs = new Set(outOfPageUserMessageSeqs.filter((userMessageSeq) => !referencedUserSeqs.has(userMessageSeq)));
                if (outOfPageUserMessageSeqs.length > EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_REFERENCED_USER_ROWS_V1
                    || referencedUserSeqs.size + newlyReferencedUserSeqs.size
                        > EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_REFERENCED_USER_ROWS_V1) {
                    exactInputWitnessBlockedFromSeq = exactInputWitnessBlockedFromSeq === null
                        ? finalAssistantMessageSeq
                        : Math.min(exactInputWitnessBlockedFromSeq, finalAssistantMessageSeq);
                    break;
                }
                for (const userMessageSeq of newlyReferencedUserSeqs) {
                    referencedUserSeqs.add(userMessageSeq);
                }
            }
            const canReadReferencedUsers = !turnSnapshotExhausted
                && referencedUserSeqs.size <= EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_REFERENCED_USER_ROWS_V1;
            const referencedRows = canReadReferencedUsers && referencedUserSeqs.size > 0
                ? await tx.sessionMessage.findMany({
                    where: buildShareableSessionMessagePublicationWhere({
                        where: {
                            sessionId,
                            seq: { in: [...referencedUserSeqs] },
                        },
                        publication,
                        additionalSessionWhere: currentParticipantWhere,
                    }),
                    orderBy: { seq: "asc" },
                    take: EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_REFERENCED_USER_ROWS_V1,
                    select: { contentBytes: true,
                        id: true,
                        seq: true,
                        localId: true,
                        sidechainId: true,
                        messageRole: true,
                        content: true,
                        createdAt: true,
                        updatedAt: true,
                        transcriptObservationProvenance: true,
                        inputAdmissionReceipt: true,
                    },
                }).then(row => decodeStoredSessionMessages(row))
                : [];
            const referencedUserRows = referencedRows.flatMap((row) => {
                const projected = projectExternalShareableReferencedUserRow(row);
                return projected ? [projected] : [];
            });
            if (exactInputWitnessBlockedFromSeq !== null
                && (turnSettlementBlockedFromSeq === null
                    || exactInputWitnessBlockedFromSeq < turnSettlementBlockedFromSeq)) {
                turnSettlementBlockedFromSeq = exactInputWitnessBlockedFromSeq;
            }
            externalShareableSnapshot = ExternalShareableTranscriptSnapshotShapeV1Schema.parse({
                turns: visibleTurns,
                ...(publicationBlockedFromSeq !== null ? { publicationBlockedFromSeq } : {}),
                ...(turnSettlementBlockedFromSeq !== null ? { turnSettlementBlockedFromSeq } : {}),
                ...(referencedUserRows.length > 0 ? { referencedUserRows } : {}),
            });
        }
        const outputRows = query?.includeToolOutput === "true" && query.projection === undefined && !sessionListPreviewProjection
            ? new Map(messages.filter(row => row.localId !== null && row.toolOutputExpiredAfterDays === null)
                .map(row => [row.id, row.content.t] as const))
            : undefined;
        const toolOutputParts = outputRows && new Map<string, ReturnType<typeof decodeSessionMessageToolOutput> | undefined>();
        if (outputRows?.size && toolOutputParts) {
            // The unprojected page's row limit fits the portable DB binding budget.
            const found = await tx.sessionMessage.findMany({
                where: { sessionId, id: { in: [...outputRows.keys()] }, toolOutputExpiredAfterDays: null, toolOutputBytes: { not: null } },
                select: { id: true, toolOutputBytes: true },
            });
            for (const { id, toolOutputBytes } of found) {
                const mode = outputRows.get(id);
                if (mode === undefined || toolOutputBytes === null) continue;
                try {
                    toolOutputParts.set(id, decodeSessionMessageToolOutput(toolOutputBytes, mode));
                } catch (error) {
                    if (mode !== "plain" || !(error instanceof SyntaxError || error instanceof TypeError)) throw error;
                    // Keep the availability fact so the reader can mark the unreadable part.
                    toolOutputParts.set(id, undefined);
                }
            }
        }
        return {
            messages,
            hasMore,
            reactionFactsByTarget: externalShareableProjection || sessionListPreviewProjection
                ? undefined : await readMessageReactionsForTargetsInTx(tx, 'session_message', messages.map(message => message.id)),
            toolOutputParts,
            activity: activitySnapshot?.activity,
            availableToolOutputIds: externalShareableProjection || sessionListPreviewProjection
                ? undefined
                : toolOutputParts ?? inlineAvailableToolOutputIds ?? await findAvailableSessionToolOutputs(tx, messages),
            pendingOwnsTranscriptLocalIds: activitySnapshot?.pendingOwnsTranscriptLocalIds,
            publicationBlocked: externalShareableProjection
                && isSessionTranscriptPublicationBlocked(publication),
            externalShareableSnapshot,
            accessDecision,
            turnProjectionNextBeforeSeq: turnProjectionPaging?.nextBeforeSeq ?? null,
            // Keep the whole read off SQLite's write pool, including actor profiles.
            pageAccountActors: externalShareableProjection || sessionListPreviewProjection
                ? messages.map(() => null)
                : await projectSessionMessageAccountActors(tx, messages.map((v) => ({
                    messageRole: v.messageRole,
                    inputAdmissionReceipt: v.inputAdmissionReceipt,
                    authorAccountId: v.authorAccountId,
                }))),
        };
    };
    const { messages: resultMessages, hasMore, publicationBlocked, externalShareableSnapshot, accessDecision,
        turnProjectionNextBeforeSeq, pageAccountActors, activity, pendingOwnsTranscriptLocalIds, availableToolOutputIds, toolOutputParts, reactionFactsByTarget,
    } = await captureReadSnapshot(readPageInTx);
    if (accessDecision.status === "authentication_required") {
        return { status: 403, body: { error: "team_authentication_required" } };
    }
    if (accessDecision.status === "authentication_unavailable") {
        return { status: 503, body: { error: "team_authentication_unavailable" } };
    }
    if (accessDecision.status !== "allowed") {
        return { status: 404, body: { error: 'Session not found' } };
    }
    if (messageSeq !== undefined && resultMessages.length === 0) {
        return { status: 404, body: { error: SESSION_MESSAGE_NOT_FOUND_ERROR } };
    }
    const page = projectSessionMessagePage({ sessionId, isOwner: accessDecision.access.level === 'owner', resultMessages, hasMore, publicationBlocked, externalShareableSnapshot,
        turnProjectionNextBeforeSeq, pageAccountActors, activity, pendingOwnsTranscriptLocalIds, availableToolOutputIds, toolOutputParts, reactionFactsByTarget, sessionListPreviewProjection, externalShareableProjection, turnProjection, afterSeq, selectedMessageSeq: messageSeq });
    if (!externalShareableProjection || page.status !== 200 || isExternalShareableTranscriptWirePayloadWithinLimitV1(page.body)) return page;
    // Its reader refuses a page this large, so read a shorter one, with that page's own witnesses and cursor.
    return resultMessages.length > 1
        ? await readSessionMessagePage({ ...input, query: { ...query, limit: Math.ceil(resultMessages.length / 2) } })
        : { status: 503, body: { error: "session_transcript_stored_content_unavailable" } };
}
