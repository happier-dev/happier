import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { decodeStoredSessionMessage, decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import { UsageTimingBoundsV1Schema, type UsageTimingBoundsV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { isPrismaErrorCode, isPrismaUniqueConstraintError } from '@/storage/prisma';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { readPrismaDriverErrorCause } from '@/storage/prismaErrors';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { encodeSessionMessageContentForStorage } from '@/storage/sessionMessageContent';
import type { Prisma } from '@prisma/client';
import { createLegacyInlineContentDigestV1, readSessionToolOutputBindingV1 } from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';
import { prepareSessionMessageToolOutputForWrite, SessionMessageToolOutputInvalidError } from '@/storage/sessionMessageToolOutput';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { normalizeSessionMessageContentForStorage } from "@/app/session/normalizeSessionMessageContentForStorage";
import { isSessionAgentTransitionDividerLocalId } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { SessionIndexedIdentifierMaxLengthV1 } from '@happier-dev/protocol/sessions/idsV1';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';
import { type SessionMessageAttentionImpact } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { isStoredContentKindAllowedForSessionByStoragePolicy, type SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { isMessageStructuredPresentationV1Candidate, readMessageStructuredPresentationV1 } from '@happier-dev/protocol/sessions/messages/messageStructuredPresentationV1';
import { SessionMessageRoleSchema, type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { type SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { StoredPendingRequestEqualityEvidenceV1 } from "./pending/pendingRequestEqualityEvidence";
import { type SessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { type SessionTranscriptObservationProvenanceV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { listActivelyFollowingAccountIdsInTx } from "./personal/followFacts";
import { advanceCaughtUpViewerReadCursorsInTx, stampViewerUnreadEntryInTx } from "./personal/readState";
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "./sessionTranscriptPublicationPolicy";
import { resolveMessageAttentionImpact } from "./messageAttentionImpact";
import { isDeepStrictEqual } from "node:util";
import { ACCOUNT_DISPLAY_PROFILE_SELECT, type AccountDisplayProfileRow } from "@/app/account/profile/accountDisplayProfile";

import { resolveEncryptionWriteRejectionCode, type EncryptionPolicyRejectionCode } from "@/app/session/encryptionRejectionCodes";
import { inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import {
    allocateSessionTranscriptSequenceInTx,
    isSessionTranscriptWriteAuthorityAllowed,
    notifySessionTranscriptMessageBatchInsertAfterCommit,
    notifySessionTranscriptMessageInsertAfterCommit,
    prepareSessionTranscriptMessageInsertData,
    TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH,
} from './sessionTranscriptMessageInsert';
import { SessionTranscriptSurfaceItemReferenceInputV1Schema, getSessionTranscriptSurfaceItemReferenceSourceKeyV1, readSessionTranscriptSurfaceItemReferencesV1, type SessionTranscriptSurfaceItemReferenceInputV1, type SessionTranscriptSurfaceItemReferencesV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import type { SessionSystemRecordStored } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import {
    readPublishedSessionSurfaceItemInTx,
    readPublishedSessionSurfaceItemsBatchInTx,
} from './systemRecords/sessionSystemRecordService';
import { isSessionSystemRecordRevisionAtLeastAcknowledged } from './systemRecords/sessionSystemRecordRevision';
import { SessionMessageRowRevisionRaceError, updateSessionMessageAtCurrentRevisionInTx } from './sessionMessageRevisionWrite';

let resolvedSurfaceItemReferenceSchema: typeof SessionTranscriptSurfaceItemReferenceInputV1Schema | null = null;
function getSurfaceItemReferenceSchema(): typeof SessionTranscriptSurfaceItemReferenceInputV1Schema {
    if (resolvedSurfaceItemReferenceSchema === null) {
        void SessionTranscriptSurfaceItemReferenceInputV1Schema._zod;
        resolvedSurfaceItemReferenceSchema = getResolvedLazyDefinitionValue(
            SessionTranscriptSurfaceItemReferenceInputV1Schema,
        ) as typeof SessionTranscriptSurfaceItemReferenceInputV1Schema;
    }
    return resolvedSurfaceItemReferenceSchema;
}

let resolvedSessionMessageRoleSchema: typeof SessionMessageRoleSchema | null = null;
function getSessionMessageRoleSchema(): typeof SessionMessageRoleSchema {
    if (resolvedSessionMessageRoleSchema === null) {
        void SessionMessageRoleSchema._zod;
        resolvedSessionMessageRoleSchema = getResolvedLazyDefinitionValue(
            SessionMessageRoleSchema,
        ) as typeof SessionMessageRoleSchema;
    }
    return resolvedSessionMessageRoleSchema;
}

let resolvedUsageTimingBoundsSchema: typeof UsageTimingBoundsV1Schema | null = null;
function getUsageTimingBoundsSchema(): typeof UsageTimingBoundsV1Schema {
    if (resolvedUsageTimingBoundsSchema === null) {
        void UsageTimingBoundsV1Schema._zod;
        resolvedUsageTimingBoundsSchema = getResolvedLazyDefinitionValue(
            UsageTimingBoundsV1Schema,
        ) as typeof UsageTimingBoundsV1Schema;
    }
    return resolvedUsageTimingBoundsSchema;
}

/** A candidate is a publication hint, never authority over another Session or a record incarnation. */
export async function admitSessionTranscriptSurfaceItemReferenceInTx(tx: Tx, params: Readonly<{
    accountId?: string;
    sessionId: string;
    sessionEncryptionMode: SessionEncryptionMode;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
    prefetchedSurfaceItems?: ReadonlyMap<string, SessionSystemRecordStored | null>;
}>): Promise<SessionTranscriptSurfaceItemReferencesV1 | undefined> {
    if (params.surfaceItemReference === undefined) return undefined;
    const candidate = getSurfaceItemReferenceSchema().safeParse(params.surfaceItemReference);
    if (!candidate.success) return undefined;
    const accountId = params.accountId ?? (await tx.session.findUnique({
        where: { id: params.sessionId }, select: { accountId: true },
    }))?.accountId;
    if (!accountId) return undefined;
    let prefetched = params.prefetchedSurfaceItems;
    if (!prefetched && candidate.data.references.length > 1) {
        prefetched = await readPublishedSessionSurfaceItemsBatchInTx(tx, {
            accountId,
            sessionId: params.sessionId,
            itemIds: candidate.data.references.map(ref => ref.itemId),
            encryptionMode: params.sessionEncryptionMode,
        });
    }
    const references: SessionTranscriptSurfaceItemReferencesV1['references'] = [];
    for (const reference of candidate.data.references) {
        const record = prefetched && prefetched.has(reference.itemId)
            ? prefetched.get(reference.itemId) ?? null
            : await readPublishedSessionSurfaceItemInTx(tx, {
                accountId, sessionId: params.sessionId,
                itemId: reference.itemId, encryptionMode: params.sessionEncryptionMode,
            });
        if (record && isSessionSystemRecordRevisionAtLeastAcknowledged(record.revision, reference.itemRevision)) {
            references.push(reference);
        }
    }
    return references.length ? { v: 1, references } : undefined;
}

/** Historical retry and late native settlement enrich the same row without rewriting its body or sequence. */
export async function enrichSessionTranscriptSurfaceItemReferencesInTx(tx: Tx, params: Readonly<{
    accountId?: string;
    sessionId: string;
    sessionEncryptionMode: SessionEncryptionMode;
    stored: Readonly<{ id: string; rowRevision: bigint; surfaceItemReference?: unknown }>;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
    prefetchedSurfaceItems?: ReadonlyMap<string, SessionSystemRecordStored | null>;
}>) {
    const admitted = await admitSessionTranscriptSurfaceItemReferenceInTx(tx, params);
    if (!admitted) return null;
    const references = new Map<string, SessionTranscriptSurfaceItemReferencesV1['references'][number]>();
    const candidates: SessionTranscriptSurfaceItemReferencesV1['references'] = [...admitted.references,
        ...(readSessionTranscriptSurfaceItemReferencesV1(params.stored.surfaceItemReference) ?? [])];
    for (const reference of candidates) {
        const key = 'sourceItemId' in reference
            ? getSessionTranscriptSurfaceItemReferenceSourceKeyV1(reference)
            : `legacy:${JSON.stringify(reference)}`;
        if (!references.has(key)) references.set(key, reference);
    }
    const enriched: SessionTranscriptSurfaceItemReferencesV1 = { v: 1, references: [...references.values()] };
    if (isDeepStrictEqual(params.stored.surfaceItemReference, enriched)) return null;
    const updated = await updateSessionMessageAtCurrentRevisionInTx({
        tx, id: params.stored.id, rowRevision: params.stored.rowRevision,
        data: { surfaceItemReference: enriched, rowRevision: { increment: BigInt(1) } },
    });
    return { ...updated, surfaceItemReference: enriched };
}

export const SESSION_TRANSCRIPT_WRITE_SELECT = {
    id: true,
    sessionId: true,
    seq: true,
    localId: true,
    sidechainId: true,
    messageRole: true,
    contentBytes: true, content: true,
    sourceCreatedAt: true,
    sourceUpdatedAt: true,
    transcriptObservationProvenance: true,
    deliveryResolution: true,
    createdAt: true,
    updatedAt: true,
    // Server-internal: publishers derive the sanitized Account actor from the
    // receipt without rereading the row. Neither field is a wire field.
    inputAdmissionReceipt: true,
    authorAccountId: true,
} as const;

export type SessionTranscriptStoragePolicy = "required_e2ee" | "optional" | "plaintext_only";
export type SessionTranscriptWriteAuthority = "hosted" | "historical_import";
export type SessionTranscriptWriteRejectionCode =
    | EncryptionPolicyRejectionCode
    | "session_storage_authority_mismatch"
    | "session_message_role_conflict"
    | "session_tool_output_part_invalid"
    | "session_tool_output_already_expired"
    | "session_structured_presentation_invalid"
    | "session_structured_presentation_unavailable";

/**
 * Canonical provenance for history observations. Historical-import adapters
 * must preserve it so the batch writer's stable identity remains closed.
 */
export const HISTORICAL_IMPORT_TRANSCRIPT_OBSERVATION_PROVENANCE = {
    kind: "non_dependent",
    source: "history",
} as const satisfies SessionTranscriptObservationProvenanceV1;

/**
 * One canonical comparison for a stored Session Message and an incoming
 * same-localId candidate. Callers own whether a content correction is an
 * update or a conflict; role identity itself is settled here.
 */
export type SessionMessageContentRoleComparison =
    | Readonly<{
        kind: "content-mismatch";
        existingMessageRole: SessionMessageRole | null;
      }>
    | Readonly<{
        kind: "role-conflict";
        existingMessageRole: SessionMessageRole;
      }>
    | Readonly<{
        kind: "match";
        existingMessageRole: SessionMessageRole | null;
        backfillsRole: boolean;
      }>;

export function compareSessionMessageContentAndRole(params: Readonly<{
    existing: Readonly<{
        content: unknown;
        messageRole: unknown;
    }>;
    candidate: Readonly<{
        content: PrismaJson.SessionMessageContent;
        messageRole: SessionMessageRole | null;
    }>;
}>): SessionMessageContentRoleComparison {
    const parsedExistingRole = params.existing.messageRole === null || params.existing.messageRole === undefined
        ? null
        : getSessionMessageRoleSchema().safeParse(params.existing.messageRole);
    const existingMessageRole = parsedExistingRole?.success ? parsedExistingRole.data : null;

    if (!isDeepStrictEqual(params.existing.content, params.candidate.content)) {
        return { kind: "content-mismatch", existingMessageRole };
    }
    if (
        existingMessageRole !== null
        && params.candidate.messageRole !== null
        && existingMessageRole !== params.candidate.messageRole
    ) {
        return { kind: "role-conflict", existingMessageRole };
    }
    return {
        kind: "match",
        existingMessageRole,
        // Preserve the established backfill contract: only an actual stored
        // null is backfilled, never an invalid legacy value treated as null.
        backfillsRole: params.existing.messageRole === null && params.candidate.messageRole !== null,
    };
}

export type SessionTranscriptStorageModeConflict = Readonly<{
    ok: false;
    error: "storage-mode-conflict";
    code: SessionTranscriptWriteRejectionCode;
}>;

export async function validateSessionTranscriptWriteAuthorityInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        writeAuthority: SessionTranscriptWriteAuthority;
    }>,
): Promise<Readonly<{ ok: true }> | SessionTranscriptStorageModeConflict> {
    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { currentStorageState: true },
    });
    if (session && isSessionTranscriptWriteAuthorityAllowed(
        session.currentStorageState,
        params.writeAuthority,
    )) {
        return { ok: true };
    }
    return TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH;
}

export function validateSessionTranscriptStoredContent(params: Readonly<{
    content: PrismaJson.SessionMessageContent;
    sessionEncryptionMode: SessionEncryptionMode;
    storagePolicy: SessionTranscriptStoragePolicy;
}>): Readonly<{ ok: true }> | SessionTranscriptStorageModeConflict {
    const writeKind = params.content.t === "plain" ? "plain" : "encrypted";
    if (!isStoredContentKindAllowedForSessionByStoragePolicy(
        params.storagePolicy,
        params.sessionEncryptionMode,
        writeKind,
    )) {
        return {
            ok: false,
            error: "storage-mode-conflict",
            code: resolveEncryptionWriteRejectionCode({
                storagePolicy: params.storagePolicy,
                sessionEncryptionMode: params.sessionEncryptionMode,
                writeKind,
            }),
        };
    }

    // The server cannot inspect E2EE ciphertext. For its readable plain
    // canonical Message envelope, reserve the structured-presentation member
    // until every reachable reader can replay it. This single writer
    // admission covers direct, Pending, and historical import paths without a
    // route-local compatibility branch.
    if (params.content.t === "plain" && isMessageStructuredPresentationV1Candidate(params.content.v)) {
        if (readMessageStructuredPresentationV1(params.content.v) !== null) {
            return {
                ok: false,
                error: "storage-mode-conflict",
                code: "session_structured_presentation_unavailable",
            };
        }
        return {
            ok: false,
            error: "storage-mode-conflict",
            code: "session_structured_presentation_invalid",
        };
    }

    return { ok: true };
}

export type SessionTranscriptMessageWriteParams = Readonly<{
    sessionId: string;
    writeAuthority: SessionTranscriptWriteAuthority;
    sessionEncryptionMode: SessionEncryptionMode;
    storagePolicy: SessionTranscriptStoragePolicy;
    content: PrismaJson.SessionMessageContent;
    usageTimingV1?: UsageTimingBoundsV1 | null;
    toolOutputPart?: StrictSessionStoredMessageContentEnvelope;
    localId: string | null;
    sidechainId: string | null;
    messageRole: SessionMessageRole | null;
    /** Authenticated command classification; absent uses the canonical content classifier. */
    attentionImpact?: SessionMessageAttentionImpact;
    createdAt?: Date;
    /** The message is meaningful Session activity: the sequence write also sets `meaningfulActivityAt` to its `createdAt`. */
    recordsMeaningfulActivity?: boolean;
    /** The Session's active followers, when the caller already read them in this transaction. */
    activelyFollowingAccountIds?: readonly string[];
    sourceCreatedAt?: Date;
    sourceUpdatedAt?: Date;
    transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1;
    deliveryResolution?: SessionMessageDeliveryResolutionV1;
    /** Only the Pending admission/settlement owner may supply immutable input evidence. */
    inputAdmissionReceipt?: SessionInputAdmissionReceiptV1;
    /** Already-locked Account display profile read in the same transaction, avoiding a redundant lookup. */
    knownAuthorAccountProfile?: AccountDisplayProfileRow | null;
    requestEqualityEvidenceV1?: StoredPendingRequestEqualityEvidenceV1;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
}>;

export type HistoricalSessionMessageItem = Readonly<{
    localId: string;
    sidechainId: string | null;
    messageRole: SessionMessageRole | null;
    content: PrismaJson.SessionMessageContent;
    toolOutputPart?: StrictSessionStoredMessageContentEnvelope;
    legacyInlineContentDigest?: string;
    usageTimingV1?: UsageTimingBoundsV1 | null;
    sourceCreatedAt?: Date;
    sourceUpdatedAt?: Date;
    transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
}>;

async function readSurvivingSessionMessageAuthorInTx<Select extends Prisma.AccountSelect>(
    tx: Tx,
    actorAccountId: string | null,
    select: Select,
) {
    if (actorAccountId === null) return null;
    // Erasure clears the relational projection, not the immutable admission.
    // An already-admitted input can still settle after its Account disappears.
    return await tx.account.findUnique({ where: { id: actorAccountId }, select });
}

export async function resolveSurvivingSessionMessageAuthorAccountIdInTx(
    tx: Tx,
    actorAccountId: string | null,
): Promise<string | null> {
    const account = await readSurvivingSessionMessageAuthorInTx(tx, actorAccountId, { id: true });
    return account?.id ?? null;
}

function assertValidSessionTranscriptUsageTiming(usageTiming: UsageTimingBoundsV1 | null | undefined): void {
    if (usageTiming !== undefined && usageTiming !== null && !getUsageTimingBoundsSchema().safeParse(usageTiming).success) {
        throw new Error('Invalid message Usage timing');
    }
}

async function applyHostedTranscriptAttentionInTx(
    tx: Tx,
    session: Readonly<{ tag: string; accountId: string; seq: number }>,
    message: Pick<SessionTranscriptMessageWriteParams, 'sessionId' | 'content' | 'localId' | 'sidechainId' | 'attentionImpact' | 'activelyFollowingAccountIds'>,
    createdAt: Date,
    readBatchFollowers?: () => Promise<readonly string[]>,
): Promise<void> {
    const voiceHistory = session.tag === VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG;
    const impact = resolveMessageAttentionImpact({
        content: message.content,
        localId: message.localId,
        explicitAttentionImpact: message.attentionImpact,
    });
    if (voiceHistory || message.sidechainId !== null || !impact.affectsUnread) {
        await advanceCaughtUpViewerReadCursorsInTx(tx, {
            sessionId: message.sessionId,
            // Voice history is the existing system-Session exception: it never creates unread.
            previousVisibleSeq: voiceHistory ? 0 : session.seq - 1,
            nextVisibleSeq: session.seq,
            ownerAccountId: session.accountId,
            activelyFollowingAccountIds: message.activelyFollowingAccountIds ?? await readBatchFollowers?.(),
        });
    } else {
        await stampViewerUnreadEntryInTx(tx, {
            sessionId: message.sessionId,
            visibleSessionSeq: session.seq,
            at: createdAt,
            openedReaders: { ownerAccountId: session.accountId },
        });
    }
}

type PostgresAllocatedHostedSessionRow = Readonly<{
    _allocated: boolean;
    _insertedMessageId?: string | null;
    id: string | null;
    tag: string | null;
    accountId: string | null;
    seq: number | string | null;
    currentStorageState: string | null;
    acceptedThroughServerSeq: number | string | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | string | null;
}>;

const POSTGRES_INSERT_HOSTED_MESSAGE_CTE = `inserted_message AS (
    INSERT INTO "SessionMessage" (
        "id",
        "sessionId",
        "seq",
        "localId",
        "sidechainId",
        "messageRole",
        "content",
        "contentBytes",
        "toolOutputBytes",
        "usageTimingV1",
        "inputAdmissionReceipt",
        "authorAccountId",
        "requestEqualityEvidenceV1",
        "sourceCreatedAt",
        "sourceUpdatedAt",
        "transcriptObservationProvenance",
        "deliveryResolution",
        "createdAt",
        "updatedAt"
    )
    SELECT
        $7::text,
        allocated."id",
        allocated."seq",
        $8::text,
        $9::text,
        $10::text,
        CAST($11 AS jsonb),
        $12::bytea,
        $13::bytea,
        CAST($14 AS jsonb),
        CAST($15 AS jsonb),
        $16::text,
        CAST($17 AS jsonb),
        CAST($18 AS timestamp),
        CAST($19 AS timestamp),
        CAST($20 AS jsonb),
        CAST($21 AS jsonb),
        CAST($4 AS timestamp),
        CAST($4 AS timestamp)
    FROM allocated
    RETURNING "id"
)`;

const POSTGRES_ALLOCATE_INSERT_HOSTED_AND_STAMP_UNREAD_SQL = `WITH allocated AS (
    UPDATE "Session"
    SET "seq" = "seq" + 1,
        "meaningfulActivityAt" = COALESCE(CAST($3 AS timestamp), "meaningfulActivityAt"),
        "updatedAt" = CAST($4 AS timestamp)
    WHERE "id" = $1 AND "currentStorageState" = $2
    RETURNING "id", "tag", "accountId", "seq", "currentStorageState",
              "acceptedThroughServerSeq", "materializationPublicationId",
              "materializedThroughSourceAt", "publishedThroughServerSeq"
),
read_state_stamp AS (
    UPDATE "AccountSessionReadState" AS r
    SET "unreadSince" = CAST($4 AS timestamp)
    FROM allocated, "Account" AS a
    WHERE allocated."tag" <> $6
      AND r."sessionId" = allocated."id"
      AND r."unreadSince" IS NULL
      AND (r."accountId" = allocated."accountId" OR NOT EXISTS (
          SELECT 1 FROM "AccountSessionFollow" AS f
          WHERE f."accountId" = r."accountId" AND f."sessionId" = r."sessionId" AND NOT f."following"
      ))
      AND r."lastViewedSessionSeq" < allocated."seq"
      AND a."id" = r."accountId"
      AND a."status" = 'active'
),
read_state_voice AS (
    UPDATE "AccountSessionReadState" AS r
    SET "lastViewedSessionSeq" = allocated."seq", "unreadSince" = NULL
    FROM allocated, "Account" AS a
    WHERE allocated."tag" = $6
      AND r."sessionId" = allocated."id"
      AND (r."accountId" = allocated."accountId" OR r."accountId" = ANY($5::text[]))
      AND r."lastViewedSessionSeq" >= 0
      AND r."lastViewedSessionSeq" < allocated."seq"
      AND a."id" = r."accountId"
      AND a."status" = 'active'
),
${POSTGRES_INSERT_HOSTED_MESSAGE_CTE}
SELECT (a."id" IS NOT NULL) AS "_allocated", (SELECT "id" FROM inserted_message LIMIT 1) AS "_insertedMessageId", a.*
FROM (SELECT 1) AS _probe
LEFT JOIN allocated AS a ON TRUE`;

const POSTGRES_ALLOCATE_INSERT_HOSTED_AND_ADVANCE_CAUGHT_UP_SQL = `WITH allocated AS (
    UPDATE "Session"
    SET "seq" = "seq" + 1,
        "meaningfulActivityAt" = COALESCE(CAST($3 AS timestamp), "meaningfulActivityAt"),
        "updatedAt" = CAST($4 AS timestamp)
    WHERE "id" = $1 AND "currentStorageState" = $2
    RETURNING "id", "tag", "accountId", "seq", "currentStorageState",
              "acceptedThroughServerSeq", "materializationPublicationId",
              "materializedThroughSourceAt", "publishedThroughServerSeq"
),
read_state_advance AS (
    UPDATE "AccountSessionReadState" AS r
    SET "lastViewedSessionSeq" = allocated."seq", "unreadSince" = NULL
    FROM allocated, "Account" AS a
    WHERE r."sessionId" = allocated."id"
      AND (r."accountId" = allocated."accountId" OR r."accountId" = ANY($5::text[]))
      AND r."lastViewedSessionSeq" >= CASE WHEN allocated."tag" = $6 THEN 0 ELSE GREATEST(0, allocated."seq" - 1) END
      AND r."lastViewedSessionSeq" < allocated."seq"
      AND a."id" = r."accountId"
      AND a."status" = 'active'
),
${POSTGRES_INSERT_HOSTED_MESSAGE_CTE}
SELECT (a."id" IS NOT NULL) AS "_allocated", (SELECT "id" FROM inserted_message LIMIT 1) AS "_insertedMessageId", a.*
FROM (SELECT 1) AS _probe
LEFT JOIN allocated AS a ON TRUE`;

function rethrowNormalizedUniqueConstraintError(error: unknown): never {
    if (isPrismaUniqueConstraintError(error) && !isPrismaErrorCode(error, 'P2002')) {
        const cause = readPrismaDriverErrorCause(error);
        const extractedIndex = cause?.constraint?.index
            ?? /unique constraint "([^"]+)"/iu.exec(cause?.message ?? (error instanceof Error ? error.message : ''))?.[1];
        const normalized = new Error(
            error instanceof Error ? error.message : 'Unique constraint failed on SessionMessage',
        ) as Error & { code: string; meta?: Record<string, unknown> };
        normalized.code = 'P2002';
        normalized.meta = {
            modelName: 'SessionMessage',
            driverAdapterError: {
                cause: {
                    kind: 'UniqueConstraintViolation',
                    originalCode: cause?.code ?? '23505',
                    originalMessage: cause?.message,
                    constraint: {
                        ...(cause?.constraint?.fields ? { fields: cause.constraint.fields } : {}),
                        ...(extractedIndex ? { index: extractedIndex } : {}),
                    },
                },
            },
        };
        throw normalized;
    }
    throw error;
}

function generateSessionMessageCuidLikeId(): string {
    return `c${randomKeyNaked(24).toLowerCase()}`;
}

async function tryAllocateInsertHostedMessageAndApplyAttentionPostgresInTx(
    tx: Tx,
    params: SessionTranscriptMessageWriteParams,
    createdAt: Date,
    toolOutputBytes: Uint8Array<ArrayBuffer> | null,
    authorAccountId: string | null,
): Promise<
    | Readonly<{
        ok: true;
        session: Readonly<{
            tag: string;
            accountId: string;
            seq: number;
            currentStorageState: string;
            acceptedThroughServerSeq: number | null;
            materializationPublicationId: string | null;
            materializedThroughSourceAt: bigint | null;
            publishedThroughServerSeq: number | null;
        }>;
        messageId: string;
      }>
    | SessionTranscriptStorageModeConflict
    | null
> {
    if (
        params.writeAuthority !== "hosted"
        || params.activelyFollowingAccountIds === undefined
        || params.surfaceItemReference !== undefined
        || resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres"
        || typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== "function"
    ) {
        return null;
    }
    const impact = params.attentionImpact ?? resolveMessageAttentionImpact({
        content: params.content,
        localId: params.localId,
    });
    const sql = params.sidechainId === null && impact.affectsUnread
        ? POSTGRES_ALLOCATE_INSERT_HOSTED_AND_STAMP_UNREAD_SQL
        : POSTGRES_ALLOCATE_INSERT_HOSTED_AND_ADVANCE_CAUGHT_UP_SQL;
    const storedContent = encodeSessionMessageContentForStorage(params.content);
    const createdAtIso = createdAt.toISOString();
    const messageId = generateSessionMessageCuidLikeId();
    let rows: PostgresAllocatedHostedSessionRow[];
    try {
        rows = await tx.$queryRawUnsafe<PostgresAllocatedHostedSessionRow[]>(
            sql,
            params.sessionId,
            "hosted",
            params.recordsMeaningfulActivity ? createdAtIso : null,
            createdAtIso,
            [...params.activelyFollowingAccountIds],
            VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
            messageId,
            params.localId,
            params.sidechainId,
            params.messageRole,
            storedContent.content === null ? "null" : JSON.stringify(storedContent.content),
            storedContent.contentBytes === null ? null : Buffer.from(storedContent.contentBytes),
            toolOutputBytes === null ? null : Buffer.from(toolOutputBytes),
            params.usageTimingV1 === undefined || params.usageTimingV1 === null ? null : JSON.stringify(params.usageTimingV1),
            params.inputAdmissionReceipt === undefined ? null : JSON.stringify(params.inputAdmissionReceipt),
            authorAccountId,
            params.requestEqualityEvidenceV1 === undefined ? null : JSON.stringify(params.requestEqualityEvidenceV1),
            params.sourceCreatedAt ? params.sourceCreatedAt.toISOString() : null,
            params.sourceUpdatedAt ? params.sourceUpdatedAt.toISOString() : null,
            params.transcriptObservationProvenance === undefined ? null : JSON.stringify(params.transcriptObservationProvenance),
            params.deliveryResolution === undefined ? null : JSON.stringify(params.deliveryResolution),
        );
    } catch (error) {
        rethrowNormalizedUniqueConstraintError(error);
    }
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row || typeof row._allocated !== "boolean") {
        return null;
    }
    if (!row._allocated || typeof row.accountId !== "string" || typeof row.tag !== "string" || row.seq === null) {
        return TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH;
    }
    if (typeof row._insertedMessageId !== "string") {
        return null;
    }
    return {
        ok: true as const,
        messageId: row._insertedMessageId,
        session: {
            tag: row.tag,
            accountId: row.accountId,
            seq: Number(row.seq),
            currentStorageState: row.currentStorageState ?? "hosted",
            acceptedThroughServerSeq: row.acceptedThroughServerSeq === null ? null : Number(row.acceptedThroughServerSeq),
            materializationPublicationId: row.materializationPublicationId,
            materializedThroughSourceAt: row.materializedThroughSourceAt === null
                ? null
                : typeof row.materializedThroughSourceAt === "bigint"
                    ? row.materializedThroughSourceAt
                    : BigInt(row.materializedThroughSourceAt),
            publishedThroughServerSeq: row.publishedThroughServerSeq === null ? null : Number(row.publishedThroughServerSeq),
        },
    };
}

/**
 * Canonical transaction-local transcript insert.
 *
 * This is the sole owner of storage-mode admission followed by session sequence allocation. The
 * caller owns command-specific dedupe and projections, and must already be inside `inTx` so a
 * failed row insert rolls the sequence increment back with it.
 */
export async function writeSessionTranscriptMessageInTx(
    tx: Tx,
    params: SessionTranscriptMessageWriteParams,
) {
    assertValidSessionTranscriptUsageTiming(params.usageTimingV1);
    const content = normalizeSessionMessageContentForStorage(params.content);
    if (!content) throw new Error("Session message content cannot be represented in storage");
    if (content !== params.content) {
        params = { ...params, content };
    }
    const storageAdmission = validateSessionTranscriptStoredContent(params);
    if (!storageAdmission.ok) return storageAdmission;
    let toolOutputBytes: Uint8Array<ArrayBuffer> | null;
    try {
        if (params.toolOutputPart && !params.localId) throw new SessionMessageToolOutputInvalidError();
        toolOutputBytes = prepareSessionMessageToolOutputForWrite(content, params.toolOutputPart && params.localId
            ? { sessionId: params.sessionId, localId: params.localId, part: params.toolOutputPart } : undefined);
    } catch (error) {
        if (!(error instanceof SessionMessageToolOutputInvalidError)) throw error;
        return { ok: false, error: "storage-mode-conflict", code: error.code } as const;
    }

    // Writing a transcript row changes no Session audience.
    await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId], [], { reuseHeldAudience: true });
    const createdAt = params.createdAt ?? new Date();
    // A surviving author is derived in the same transaction as the immutable receipt.
    const admittedAuthorId = params.messageRole === 'user' && params.inputAdmissionReceipt != null
        ? deriveSessionMessageAuthorAccountIdV1({
            messageRole: params.messageRole,
            inputAdmissionReceipt: params.inputAdmissionReceipt,
        })
        : null;
    const canRunCombinedInsert =
        admittedAuthorId === null || params.knownAuthorAccountProfile?.id === admittedAuthorId;
    if (canRunCombinedInsert) {
        const knownAuthorAccountProfile = admittedAuthorId === null ? null : params.knownAuthorAccountProfile ?? null;
        const combined = await tryAllocateInsertHostedMessageAndApplyAttentionPostgresInTx(
            tx,
            params,
            createdAt,
            toolOutputBytes,
            knownAuthorAccountProfile?.id ?? null,
        );
        if (combined !== null) {
            if (!combined.ok) return combined;
            const message = {
                id: combined.messageId,
                sessionId: params.sessionId,
                seq: combined.session.seq,
                localId: params.localId,
                sidechainId: params.sidechainId,
                messageRole: params.messageRole,
                content,
                sourceCreatedAt: params.sourceCreatedAt ?? null,
                sourceUpdatedAt: params.sourceUpdatedAt ?? null,
                transcriptObservationProvenance: params.transcriptObservationProvenance ?? null,
                deliveryResolution: params.deliveryResolution ?? null,
                createdAt,
                updatedAt: createdAt,
                inputAdmissionReceipt: params.inputAdmissionReceipt ?? null,
                authorAccountId: knownAuthorAccountProfile?.id ?? null,
            };
            notifySessionTranscriptMessageInsertAfterCommit(tx, message);
            return {
                ok: true as const,
                message,
                publication: combined.session,
                authorAccountProfile: knownAuthorAccountProfile,
            };
        }
    }

    const allocation = await allocateSessionTranscriptSequenceInTx(tx, {
        sessionId: params.sessionId,
        writeAuthority: params.writeAuthority,
        count: 1,
        select: withSessionContentSelect({ tag: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT }),
        ...(params.recordsMeaningfulActivity ? { meaningfulActivityAt: createdAt } : {}),
    });
    if (!allocation.ok) return allocation;
    const next = decodeSessionStoredContent(allocation.session);
    const surfaceItemReference = params.surfaceItemReference === undefined
        ? undefined
        : await admitSessionTranscriptSurfaceItemReferenceInTx(tx, {
            sessionId: params.sessionId,
            sessionEncryptionMode: params.sessionEncryptionMode, surfaceItemReference: params.surfaceItemReference,
        });
    const authorAccountProfile = admittedAuthorId !== null && params.knownAuthorAccountProfile?.id === admittedAuthorId
        ? params.knownAuthorAccountProfile
        : await readSurvivingSessionMessageAuthorInTx(tx, admittedAuthorId, ACCOUNT_DISPLAY_PROFILE_SELECT);
    const message = await tx.sessionMessage.create({
        data: prepareSessionTranscriptMessageInsertData(params, {
            seq: next.seq, createdAt, toolOutputBytes, surfaceItemReference, authorAccountId: authorAccountProfile?.id ?? null,
        }),
        select: SESSION_TRANSCRIPT_WRITE_SELECT,
    }).then(row => decodeStoredSessionMessage(row));

    if (params.writeAuthority === "hosted") {
        await applyHostedTranscriptAttentionInTx(tx, next, params, createdAt);
    }

    notifySessionTranscriptMessageInsertAfterCommit(tx, message);

    return { ok: true as const, message, publication: next, authorAccountProfile };
}

/** Historical import is deliberately only a command-specific name over the canonical writer. */
export async function writeHistoricalSessionMessageInTx(
    tx: Tx,
    params: Omit<SessionTranscriptMessageWriteParams, "writeAuthority">,
) {
    return await writeSessionTranscriptMessageInTx(tx, {
        ...params,
        writeAuthority: "historical_import",
    });
}

function historicalItemMatchesStoredMessage(
    item: HistoricalSessionMessageItem,
    stored: Readonly<{
        localId: string | null;
        sidechainId: string | null;
        messageRole: unknown;
        content: PrismaJson.SessionMessageContent;
        sourceCreatedAt: Date | null;
        sourceUpdatedAt: Date | null;
        transcriptObservationProvenance: unknown;
    }>,
    matchesLegacyContent: boolean,
): boolean {
    return stored.localId === item.localId
        && stored.sidechainId === item.sidechainId
        && stored.messageRole === item.messageRole
        && (isDeepStrictEqual(stored.content, item.content) || matchesLegacyContent)
        && stored.sourceCreatedAt?.getTime() === item.sourceCreatedAt?.getTime()
        && stored.sourceUpdatedAt?.getTime() === item.sourceUpdatedAt?.getTime()
        && isDeepStrictEqual(
            stored.transcriptObservationProvenance ?? undefined,
            item.transcriptObservationProvenance,
        );
}

/**
 * Canonical stable-history batch core. The caller declares the storage authority
 * it already owns. The hosted authority applies ordinary transcript attention
 * in sequence order. Publication, Pending and hosted-turn effects belong to callers.
 */
export async function writeHistoricalSessionMessageBatchInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        writeAuthority?: SessionTranscriptWriteAuthority;
        storagePolicy: SessionTranscriptStoragePolicy;
        items: readonly HistoricalSessionMessageItem[];
    }>,
) {
    // Read encryption and storage authority under the same fence as sequence allocation.
    await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId]);
    const session = await tx.session.findUnique({
        where: { id: params.sessionId },
        select: { accountId: true, encryptionMode: true, currentStorageState: true },
    });
    if (!session) return { ok: false as const, error: "session-not-found" as const };
    const writeAuthority = params.writeAuthority ?? "historical_import";
    if (!isSessionTranscriptWriteAuthorityAllowed(session.currentStorageState, writeAuthority)) {
        return TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH;
    }
    const sessionEncryptionMode = session.encryptionMode === "plain" ? "plain" : "e2ee";

    if (params.items.length === 0) {
        return { ok: true as const, didWrite: false, messages: [], insertedMessages: [], firstSeq: null, lastSeq: null };
    }

    const itemByLocalId = new Map<string, {
        item: HistoricalSessionMessageItem;
        toolOutputBytes: Uint8Array<ArrayBuffer> | null;
    }>();
    for (const rawItem of params.items) {
        const content = normalizeSessionMessageContentForStorage(rawItem.content);
        if (!content) return { ok: false as const, error: "invalid-item" as const };
        const item = { ...rawItem, content };
        // MySQL stores localId as VARCHAR(191), measured in Unicode characters.
        if (!item.localId || (item.localId.length > SessionIndexedIdentifierMaxLengthV1
            && [...item.localId].length > SessionIndexedIdentifierMaxLengthV1)) {
            return { ok: false as const, error: "invalid-item" as const };
        }
        // The Agent-transition divider local-ID namespace is reserved for the
        // owner-only transition service. It is refused HERE, at the canonical
        // historical-batch owner, rather than at any one of its adapters: the
        // hosted `/transcript/import` route authorizes ordinary edit/admin
        // collaborators, and the external-Session historical import command
        // reaches this same writer. A row planted at the reserved localId would
        // both forge a departure boundary and permanently block every future
        // cutover's divider append on that Session. The whole batch is refused,
        // because a partial write would still let the caller choose what lands.
        if (isSessionAgentTransitionDividerLocalId(item.localId)) {
            return { ok: false as const, error: "reserved-local-id" as const };
        }
        const storageAdmission = validateSessionTranscriptStoredContent({
            content: item.content,
            sessionEncryptionMode,
            storagePolicy: params.storagePolicy,
        });
        if (!storageAdmission.ok) return storageAdmission;
        const output = item.toolOutputPart;
        if (item.legacyInlineContentDigest !== undefined && (!output || writeAuthority !== "historical_import")) {
            return { ok: false as const, error: "invalid-item" as const };
        }
        let toolOutputBytes: Uint8Array<ArrayBuffer> | null;
        try {
            toolOutputBytes = prepareSessionMessageToolOutputForWrite(item.content, output
                ? { sessionId: params.sessionId, localId: item.localId, part: output } : undefined);
        } catch (error) {
            if (!(error instanceof SessionMessageToolOutputInvalidError)) throw error;
            return { ok: false, error: "storage-mode-conflict", code: error.code } as const;
        }
        const prior = itemByLocalId.get(item.localId);
        if (prior && !isDeepStrictEqual(prior.item, item)) {
            return { ok: false as const, error: "stable-item-conflict" as const, localId: item.localId };
        }
        itemByLocalId.set(item.localId, { item, toolOutputBytes });
    }

    const orderedItems = [...itemByLocalId.values()];
    const fetchExistingChunk = async (chunk: readonly string[]) => decodeStoredSessionMessages(await tx.sessionMessage.findMany({
        where: { sessionId: params.sessionId, localId: { in: [...chunk] } },
        select: { ...SESSION_TRANSCRIPT_WRITE_SELECT, surfaceItemReference: true, rowRevision: true, toolOutputExpiredAfterDays: true },
    }));
    const existing: Awaited<ReturnType<typeof fetchExistingChunk>> = [];
    for (const chunk of portableQueryChunks({ values: orderedItems.map(({ item }) => item.localId), bindingsPerValue: 1, fixedBindings: 1 })) {
        existing.push(...await fetchExistingChunk(chunk));
    }
    const existingByLocalId = new Map(
        existing.flatMap((message) => message.localId ? [[message.localId, message] as const] : []),
    );
    const legacyCandidates = orderedItems.flatMap(({ item }) => {
        const stored = existingByLocalId.get(item.localId);
        return stored && item.legacyInlineContentDigest !== undefined && stored.toolOutputExpiredAfterDays === null
            && stored.content.t === item.content.t && !isDeepStrictEqual(stored.content, item.content)
            && (stored.content.t === 'encrypted' || readSessionToolOutputBindingV1(stored.content.v).status === 'absent')
            ? [stored.id] : [];
    });
    const inlineRowIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: legacyCandidates, bindingsPerValue: 1, fixedBindings: 1 })) {
        const chunkRows = await tx.sessionMessage.findMany({
            where: { sessionId: params.sessionId, id: { in: [...chunk] }, toolOutputBytes: null },
            select: { id: true },
        });
        for (const row of chunkRows) inlineRowIds.add(row.id);
    }
    for (const { item } of orderedItems) {
        const stored = existingByLocalId.get(item.localId);
        const matchesLegacyContent = stored !== undefined && inlineRowIds.has(stored.id)
            && item.legacyInlineContentDigest === createLegacyInlineContentDigestV1(params.sessionId, item.localId, stored.content);
        if (stored && !historicalItemMatchesStoredMessage(item, stored, matchesLegacyContent)) {
            return { ok: false as const, error: "stable-item-conflict" as const, localId: item.localId, storedSeq: stored.seq };
        }
    }

    const distinctSurfaceItemIds = new Set<string>();
    for (const { item } of orderedItems) {
        if (item.surfaceItemReference === undefined) continue;
        const parsedRef = getSurfaceItemReferenceSchema().safeParse(item.surfaceItemReference);
        if (!parsedRef.success) continue;
        for (const ref of parsedRef.data.references) {
            distinctSurfaceItemIds.add(ref.itemId);
        }
    }
    const prefetchedSurfaceItems = distinctSurfaceItemIds.size > 0
        ? await readPublishedSessionSurfaceItemsBatchInTx(tx, {
            accountId: session.accountId,
            sessionId: params.sessionId,
            itemIds: [...distinctSurfaceItemIds],
            encryptionMode: sessionEncryptionMode,
        })
        : undefined;

    const messages = [];
    const insertedMessages = [];
    const inserts: typeof orderedItems = [];
    let didWrite = false;
    for (const candidate of orderedItems) {
        const { item } = candidate;
        const stored = existingByLocalId.get(item.localId);
        if (stored) {
            // Only an explicit retry can enrich an exact existing native row. Omitted or
            // unavailable associations never withdraw its previously admitted members.
            const updated = await enrichSessionTranscriptSurfaceItemReferencesInTx(tx, {
                accountId: session.accountId,
                sessionId: params.sessionId, sessionEncryptionMode,
                stored,
                surfaceItemReference: item.surfaceItemReference,
                ...(prefetchedSurfaceItems ? { prefetchedSurfaceItems } : {}),
            });
            if (!updated) {
                messages.push(stored);
                continue;
            }
            didWrite = true;
            messages.push({ ...stored, updatedAt: updated.updatedAt, rowRevision: updated.rowRevision,
                surfaceItemReference: updated.surfaceItemReference });
            continue;
        }
        inserts.push(candidate);
    }

    if (inserts.length > 0) {
        const allocation = await allocateSessionTranscriptSequenceInTx(tx, {
            sessionId: params.sessionId,
            writeAuthority,
            count: inserts.length,
            select: { seq: true, tag: true, accountId: true },
        });
        if (!allocation.ok) return allocation;
        const firstSeq = allocation.session.seq - inserts.length + 1;
        const data: Prisma.SessionMessageCreateManyInput[] = [];
        for (const [index, { item, toolOutputBytes }] of inserts.entries()) {
            assertValidSessionTranscriptUsageTiming(item.usageTimingV1);
            const surfaceItemReference = await admitSessionTranscriptSurfaceItemReferenceInTx(tx, {
                accountId: allocation.session.accountId,
                sessionId: params.sessionId,
                sessionEncryptionMode,
                surfaceItemReference: item.surfaceItemReference,
                ...(prefetchedSurfaceItems ? { prefetchedSurfaceItems } : {}),
            });
            const row = prepareSessionTranscriptMessageInsertData({ ...item, sessionId: params.sessionId }, {
                seq: firstSeq + index, createdAt: new Date(), toolOutputBytes, surfaceItemReference, authorAccountId: null,
            });
            // Keep the insert shape stable for mixed nullable fields in the same batch.
            data.push({
                ...row,
                toolOutputBytes: row.toolOutputBytes ?? null,
                sourceCreatedAt: row.sourceCreatedAt ?? null,
                sourceUpdatedAt: row.sourceUpdatedAt ?? null,
            });
        }
        // createMany plus one read of the newly allocated rows preserves Prisma-generated IDs on all providers.
        await tx.sessionMessage.createMany({ data });
        const inserted = await tx.sessionMessage.findMany({
            where: { sessionId: params.sessionId, seq: { gte: firstSeq, lte: allocation.session.seq } },
            orderBy: { seq: "asc" },
            select: SESSION_TRANSCRIPT_WRITE_SELECT,
        }).then(decodeStoredSessionMessages);
        if (writeAuthority === "hosted") {
            let activelyFollowingAccountIds: readonly string[] | undefined;
            const readBatchFollowers = async () => {
                activelyFollowingAccountIds ??= await listActivelyFollowingAccountIdsInTx(tx, { sessionId: params.sessionId });
                return activelyFollowingAccountIds;
            };
            for (const message of inserted) {
                await applyHostedTranscriptAttentionInTx(
                    tx, { ...allocation.session, seq: message.seq }, message, message.createdAt, readBatchFollowers,
                );
            }
        }
        notifySessionTranscriptMessageBatchInsertAfterCommit(tx, inserted);
        insertedMessages.push(...inserted);
        didWrite = true;
    }

    const orderedMessages = [...messages, ...insertedMessages].sort((left, right) => left.seq - right.seq);
    return {
        ok: true as const,
        didWrite,
        messages: orderedMessages,
        insertedMessages,
        firstSeq: orderedMessages[0]?.seq ?? null,
        lastSeq: orderedMessages[orderedMessages.length - 1]?.seq ?? null,
    };
}

/**
 * Run one historical batch atomically. A concurrent identical importer can win the stable-local-id
 * constraint after this transaction's initial lookup, so retry the complete transaction once and
 * let the canonical exact-retry check return the durable winner.
 */
export async function writeHistoricalSessionMessageBatch(
    params: Readonly<{
        sessionId: string;
        storagePolicy: SessionTranscriptStoragePolicy;
        items: readonly HistoricalSessionMessageItem[];
    }>,
) {
    const attempt = async () => await inTx(
        async (tx) => await writeHistoricalSessionMessageBatchInTx(tx, params),
        { isolationLevel: "ReadCommitted" },
    );
    try {
        return await attempt();
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002") && !(error instanceof SessionMessageRowRevisionRaceError)) throw error;
        return await attempt();
    }
}
