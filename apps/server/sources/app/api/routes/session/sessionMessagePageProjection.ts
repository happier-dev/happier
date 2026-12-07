import { SessionMessagePageActivityV1Schema, type SessionMessagePageActivityV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { Prisma } from "@prisma/client";
import type { FastifyRequest } from "fastify";
import { z } from "zod/mini";
import { SessionTranscriptSurfaceItemReferenceInputV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { catchupFollowupReturnedCounter } from "@/app/monitoring/metrics/index";
import { SessionMessageDeliveryResolutionV1Schema, readStoredSessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { FollowDeliveryProjectionV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import { SESSION_LIST_PREVIEW_MESSAGE_ROLES, SessionMessageRoleSchema, type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { MessageActionReferenceV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { ExternalShareableActorV1Schema, ExternalShareableTranscriptSnapshotV1Schema, deriveExternalShareableActorFromAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1';
import { SessionMessageAccountActorV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionMessageToolOutputAvailabilitySchema, SessionStoredMessageContentSchema, StrictSessionStoredMessageContentEnvelopeSchema, type StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionTranscriptObservationProvenanceV1Schema, isRecoveredHistoryTranscriptObservationProvenance } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { parseSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import { issueSessionMessageActionReference } from "@/app/session/sessionMessageActionLookup";
import { projectSessionInputAdmissionReceipt } from "@/app/session/messages/sessionInputAdmission";
import { projectSessionFollowWakeBatchDelivery } from "@/app/session/follow/projectSessionFollowWakeBatchDelivery";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
type SessionStoredMessageContent = z.infer<typeof SessionStoredMessageContentSchema>;
export const SessionTranscriptStoredContentUnavailableResponseSchema = z.strictObject({
    error: z.literal("session_transcript_stored_content_unavailable"),
});
export type SessionListPreviewQuery = Readonly<{
    messageId?: string;
    includeToolOutput?: "true";
    scope?: unknown;
    sidechainId?: unknown;
    limit?: number;
    beforeSeq?: number;
    afterSeq?: number;
    role?: unknown;
    roles?: unknown;
    projection?: unknown;
}>;
/**
 * `session.list` needs one current main-chain user/agent row for its optional preview. The
 * Machine signature proves who may make the request; this route-owned projection keeps that
 * proof from becoming general transcript pagination authority.
 */
export function isAdmittedSessionListPreviewRequest(input: Readonly<{
    request: Pick<FastifyRequest, "externalActionExecutionAuthorized" | "externalActionEffectActionId" | "externalActionExecutionTarget">;
    sessionId: string;
    query: SessionListPreviewQuery | undefined;
}>): boolean {
    if (input.request.externalActionExecutionAuthorized !== true
        || input.request.externalActionEffectActionId !== "session.list") {
        return true;
    }
    const target = input.request.externalActionExecutionTarget;
    if (!target)
        return false;
    if (target.kind === "session" && target.sessionId !== input.sessionId)
        return false;
    const query = input.query;
    return query?.limit === 1
        && query.scope === "main"
        && query.roles === SESSION_LIST_PREVIEW_MESSAGE_ROLES.join(",")
        && query.sidechainId === undefined
        && query.messageId === undefined
        && query.beforeSeq === undefined
        && query.afterSeq === undefined
        && query.role === undefined
        && query.projection === undefined;
}
export const SessionTranscriptMessagePageResponseSchema = z.strictObject({
    messages: z.array(z.strictObject({
        id: z.string(),
        seq: z.number().check(z.int(), z.minimum(0)),
        content: SessionStoredMessageContentSchema,
        toolOutputAvailability: z.optional(SessionMessageToolOutputAvailabilitySchema),
        toolOutputPart: z.optional(StrictSessionStoredMessageContentEnvelopeSchema),
        localId: z.nullable(z.string()),
        sidechainId: z.optional(z.string().check(z.minLength(1))),
        messageRole: z.optional(SessionMessageRoleSchema),
        deliveryResolution: z.optional(SessionMessageDeliveryResolutionV1Schema),
        pendingOwnsTranscript: z.optional(z.literal(true)),
        followDeliveryProjection: z.optional(FollowDeliveryProjectionV1Schema),
        createdAt: z.number().check(z.int(), z.minimum(0)),
        updatedAt: z.number().check(z.int(), z.minimum(0)),
        sourceCreatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
        sourceUpdatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
        transcriptObservationProvenance: z.optional(SessionTranscriptObservationProvenanceV1Schema),
        surfaceItemReference: z.optional(z.nullable(SessionTranscriptSurfaceItemReferenceInputV1Schema)),
        externalShareableActor: z.optional(ExternalShareableActorV1Schema),
        /**
         * Authenticated-reader only. External/public-link projections keep their
         * deliberately coarse `externalShareableActor` contract and never carry
         * an Account identity or profile.
         */
        accountActor: z.optional(z.nullable(SessionMessageAccountActorV1Schema)),
        inputAdmissionReceipt: z.optional(SessionInputAdmissionReceiptV1Schema),
        messageActionReference: z.optional(MessageActionReferenceV1Schema),
    })),
    hasMore: z.boolean(),
    nextBeforeSeq: z.nullable(z.number().check(z.int(), z.minimum(0))),
    nextAfterSeq: z.nullable(z.number().check(z.int(), z.minimum(0))),
    publicationBlocked: z.optional(z.boolean()),
    externalShareableSnapshot: z.optional(ExternalShareableTranscriptSnapshotV1Schema),
    activity: z.optional(SessionMessagePageActivityV1Schema),
});
export function deriveExternalShareableActor(params: Readonly<{
    inputAdmissionReceipt: unknown;
    messageRole: unknown;
    transcriptObservationProvenance: unknown;
}>) {
    const admittedActor = deriveExternalShareableActorFromAdmissionReceiptV1(params.inputAdmissionReceipt, 'stored');
    if (admittedActor)
        return admittedActor;
    if (parseSessionMessageRole(params.messageRole) !== "user")
        return null;
    return isRecoveredHistoryTranscriptObservationProvenance(params.transcriptObservationProvenance) ? "machine" : null;
}
type ExternalShareableReferencedUserSourceRow = Readonly<{
    id: unknown;
    seq: unknown;
    localId: unknown;
    messageRole: unknown;
    sidechainId: unknown;
    content: unknown;
    createdAt: unknown;
    updatedAt: unknown;
    inputAdmissionReceipt: unknown;
    transcriptObservationProvenance: unknown;
}>;
export function readExternalShareableSequence(value: unknown): number | null {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value
        : null;
}
/**
 * The server snapshot is the disclosure boundary for out-of-page consumed
 * inputs. Keep the database-only receipt behind this projection even though
 * it is needed briefly to derive the coarse actor.
 */
export function projectExternalShareableReferencedUserRow(row: ExternalShareableReferencedUserSourceRow) {
    const seq = readExternalShareableSequence(row.seq);
    const content = SessionStoredMessageContentSchema.safeParse(row.content);
    if (typeof row.id !== "string"
        || !row.id
        || seq === null
        || typeof row.localId !== "string"
        || !row.localId
        || parseSessionMessageRole(row.messageRole) !== "user"
        || row.sidechainId !== null
        || !content.success
        || !(row.createdAt instanceof Date)
        || !(row.updatedAt instanceof Date)) {
        return null;
    }
    const externalShareableActor = deriveExternalShareableActor({
        inputAdmissionReceipt: row.inputAdmissionReceipt,
        messageRole: row.messageRole,
        transcriptObservationProvenance: row.transcriptObservationProvenance,
    });
    return {
        id: row.id,
        seq,
        localId: row.localId,
        messageRole: "user" as const,
        content: content.data,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        ...(externalShareableActor ? { externalShareableActor } : {}),
    };
}
function parseSessionMessageRoleCsv(value: unknown): {
    ok: true;
    roles: string[];
} | {
    ok: false;
} {
    if (typeof value !== "string")
        return { ok: false };
    const roles = value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    return roles.length > 0 ? { ok: true, roles } : { ok: false };
}
export function resolveRequestedMessageRoles(query: Readonly<{
    role?: unknown;
    roles?: unknown;
}> | undefined): {
    ok: true;
    roles: SessionMessageRole[];
} | {
    ok: false;
} {
    if (!query || (query.role === undefined && query.roles === undefined))
        return { ok: true, roles: [] };
    if (Array.isArray(query.role) || Array.isArray(query.roles))
        return { ok: false };
    const roles: SessionMessageRole[] = [];
    if (query.role !== undefined) {
        const parsed = SessionMessageRoleSchema.safeParse(query.role);
        if (!parsed.success)
            return { ok: false };
        roles.push(parsed.data);
    }
    if (query.roles !== undefined) {
        const parsedCsv = parseSessionMessageRoleCsv(query.roles);
        if (!parsedCsv.ok)
            return { ok: false };
        for (const rawRole of parsedCsv.roles) {
            const parsed = SessionMessageRoleSchema.safeParse(rawRole);
            if (!parsed.success)
                return { ok: false };
            roles.push(parsed.data);
        }
    }
    return { ok: true, roles: Array.from(new Set(roles)) };
}
export function buildRequestedMessageRoleWhere(roles: readonly SessionMessageRole[]): Prisma.SessionMessageWhereInput | null {
    if (roles.length === 0)
        return null;
    const concreteRoleFilter = roles.length === 1 ? roles[0] : { in: [...roles] };
    if (!roles.includes("user")) {
        return { messageRole: concreteRoleFilter };
    }
    return {
        OR: [
            { messageRole: concreteRoleFilter },
            { messageRole: null },
        ],
    };
}
export const SESSION_MESSAGE_PAGE_DEFAULT_LIMIT = 150;
export const SESSION_BATCH_MESSAGE_ROLES = ['user', 'agent', 'event'] as const;
export const SESSION_MESSAGE_PAGE_ROW_SELECT = {
    id: true,
    sessionId: true,
    seq: true,
    localId: true,
    sidechainId: true,
    messageRole: true,
    contentBytes: true, content: true,
    toolOutputExpiredAfterDays: true,
    deliveryResolution: true,
    acceptedTurnKind: true,
    acceptedTurnId: true,
    turnStartWitnessId: true,
    createdAt: true,
    updatedAt: true,
    sourceCreatedAt: true,
    sourceUpdatedAt: true,
    transcriptObservationProvenance: true,
    surfaceItemReference: true,
    inputAdmissionReceipt: true,
    authorAccountId: true,
} as const satisfies Prisma.SessionMessageSelect;
type SelectedSessionMessageRow = Prisma.SessionMessageGetPayload<{
    select: typeof SESSION_MESSAGE_PAGE_ROW_SELECT;
}>;

export type SessionMessagePageRow = Omit<SelectedSessionMessageRow, "content" | "contentBytes"> & {
    content: PrismaJson.SessionMessageContent;
};

export type PostgresSessionMessagePageRawRow = Omit<
    SelectedSessionMessageRow,
    "seq" | "contentBytes" | "createdAt" | "updatedAt" | "sourceCreatedAt" | "sourceUpdatedAt"
> & Readonly<{
    seq: number | bigint;
    contentBytes: Uint8Array | null;
    createdAt: Date | string;
    updatedAt: Date | string;
    sourceCreatedAt: Date | string | null;
    sourceUpdatedAt: Date | string | null;
    hasToolOutput: boolean;
}>;

/**
 * Canonical column list for PostgreSQL message page queries. Computing
 * `("toolOutputBytes" IS NOT NULL)` in the same row scan avoids both transferring
 * tool output blobs and issuing the separate `findAvailableSessionToolOutputs` query.
 */
export const POSTGRES_SESSION_MESSAGE_PAGE_COLUMNS_SQL = [
    '"id"',
    '"sessionId"',
    '"seq"',
    '"localId"',
    '"sidechainId"',
    '"messageRole"',
    '"contentBytes"',
    '"content"',
    '"toolOutputExpiredAfterDays"',
    '"deliveryResolution"',
    '"acceptedTurnKind"',
    '"acceptedTurnId"',
    '"turnStartWitnessId"',
    '"createdAt"',
    '"updatedAt"',
    '"sourceCreatedAt"',
    '"sourceUpdatedAt"',
    '"transcriptObservationProvenance"',
    '"surfaceItemReference"',
    '"inputAdmissionReceipt"',
    '"authorAccountId"',
    '("toolOutputBytes" IS NOT NULL) AS "hasToolOutput"',
].join(', ');

export type PostgresSessionMessageRawReader = Readonly<{
    $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
}>;

export function getPostgresSessionMessageRawReader(tx: unknown): PostgresSessionMessageRawReader | null {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres'
        && typeof tx === 'object'
        && tx !== null
        && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === 'function'
        ? tx as PostgresSessionMessageRawReader
        : null;
}

function toMessageDate(value: Date | string): Date {
    return value instanceof Date ? value : new Date(value);
}

function toNullableMessageDate(value: Date | string | null): Date | null {
    return value === null ? null : toMessageDate(value);
}

export function normalizePostgresSessionMessageRawRow(row: PostgresSessionMessagePageRawRow) {
    return {
        id: row.id,
        sessionId: row.sessionId,
        seq: Number(row.seq),
        localId: row.localId,
        sidechainId: row.sidechainId,
        messageRole: row.messageRole,
        contentBytes: row.contentBytes === null
            ? null
            : new Uint8Array(row.contentBytes) as Uint8Array<ArrayBuffer>,
        content: row.content,
        toolOutputExpiredAfterDays: row.toolOutputExpiredAfterDays === null ? null : Number(row.toolOutputExpiredAfterDays),
        deliveryResolution: row.deliveryResolution,
        acceptedTurnKind: row.acceptedTurnKind,
        acceptedTurnId: row.acceptedTurnId,
        turnStartWitnessId: row.turnStartWitnessId,
        createdAt: toMessageDate(row.createdAt),
        updatedAt: toMessageDate(row.updatedAt),
        sourceCreatedAt: toNullableMessageDate(row.sourceCreatedAt),
        sourceUpdatedAt: toNullableMessageDate(row.sourceUpdatedAt),
        transcriptObservationProvenance: row.transcriptObservationProvenance,
        surfaceItemReference: row.surfaceItemReference,
        inputAdmissionReceipt: row.inputAdmissionReceipt,
        authorAccountId: row.authorAccountId,
        hasToolOutput: Boolean(row.hasToolOutput),
    };
}

export function collectAvailableSessionToolOutputsFromProjection(
    rows: readonly Readonly<{ id: string; localId: string | null; toolOutputExpiredAfterDays: number | null; hasToolOutput: boolean }>[],
): ReadonlySet<string> {
    const available = new Set<string>();
    for (const row of rows) {
        if (row.localId !== null && row.toolOutputExpiredAfterDays === null && row.hasToolOutput) {
            available.add(row.id);
        }
    }
    return available;
}

export async function findAvailableSessionToolOutputs(
    tx: Pick<Prisma.TransactionClient, 'sessionMessage'>,
    rows: readonly SessionMessagePageRow[],
): Promise<ReadonlySet<string>> {
    const candidates = rows.filter(row => row.localId !== null && row.toolOutputExpiredAfterDays === null)
        .map(row => row.id);
    const available = new Set<string>();
    // Prisma adds LIMIT and OFFSET bindings to this filter.
    for (const ids of portableQueryChunks({ values: candidates, bindingsPerValue: 1, fixedBindings: 2 })) {
        const found = await tx.sessionMessage.findMany({
            where: { id: { in: [...ids] }, toolOutputBytes: { not: null } },
            select: { id: true },
        });
        for (const row of found) available.add(row.id);
    }
    return available;
}
export type SessionMessagePageResponse = {
    status: 200;
    body: z.output<typeof SessionTranscriptMessagePageResponseSchema>;
} | {
    status: 400 | 403 | 404 | 503;
    body: {
        error: string;
        code?: string;
    };
};
export function projectSessionMessagePage(input: Readonly<{
    sessionId: string;
    resultMessages: readonly SessionMessagePageRow[];
    hasMore: boolean;
    publicationBlocked?: boolean;
    externalShareableSnapshot?: z.infer<typeof ExternalShareableTranscriptSnapshotV1Schema>;
    activity?: SessionMessagePageActivityV1;
    availableToolOutputIds?: ReadonlySet<string>;
    exactToolOutput?: Readonly<{ id: string; part: StrictSessionStoredMessageContentEnvelope }>;
    pendingOwnsTranscriptLocalIds?: ReadonlySet<string>;
    turnProjectionNextBeforeSeq: number | null;
    pageAccountActors: readonly (z.infer<typeof SessionMessageAccountActorV1Schema> | null)[] | undefined;
    sessionListPreviewProjection: boolean;
    externalShareableProjection: boolean;
    turnProjection: boolean;
    afterSeq?: number;
}>): SessionMessagePageResponse {
    const { sessionId, resultMessages, hasMore, publicationBlocked, externalShareableSnapshot, activity, availableToolOutputIds, exactToolOutput, pendingOwnsTranscriptLocalIds, turnProjectionNextBeforeSeq, pageAccountActors, sessionListPreviewProjection, externalShareableProjection, turnProjection, afterSeq } = input;
    const parsedResultContents: SessionStoredMessageContent[] = [];
    for (const message of resultMessages) {
        const parsedContent = SessionStoredMessageContentSchema.safeParse(message.content);
        if (!parsedContent.success) {
            return { status: 503, body: {
                    error: "session_transcript_stored_content_unavailable",
                } };
        }
        parsedResultContents.push(parsedContent.data);
    }
    if (afterSeq !== undefined) {
        catchupFollowupReturnedCounter.inc({ type: 'session-messages-afterSeq' }, resultMessages.length);
    }
    const nextBeforeSeq = afterSeq !== undefined
        ? null
        // The turn projection pages by TURN, so its cursor is the oldest prompt kept —
        // the last ROW returned is a reply, and paging below that would skip its prompt.
        : turnProjection
            ? turnProjectionNextBeforeSeq
            : hasMore && resultMessages.length > 0
                ? resultMessages[resultMessages.length - 1].seq
                : null;
    const nextAfterSeq = afterSeq !== undefined
        ? hasMore && resultMessages.length > 0
            ? resultMessages[resultMessages.length - 1].seq
            : null
        : null;
    // Every member below is admitted here (stored values through their own schemas,
    // the rest typed construction); the route's serializer does not parse the page again.
    return { status: 200, body: recordAssembledResponse(SessionTranscriptMessagePageResponseSchema, {
            // Members follow the response schema's order, the order its parse emitted.
            messages: resultMessages.map((v, index) => ({
                id: v.id,
                seq: v.seq,
                content: parsedResultContents[index]!,
                localId: v.localId,
                ...(!sessionListPreviewProjection && typeof v.sidechainId === "string" && v.sidechainId
                    ? { sidechainId: v.sidechainId }
                    : {}),
                ...(() => {
                    const messageRole = parseSessionMessageRole(v.messageRole);
                    return messageRole ? { messageRole } : {};
                })(),
                ...(!externalShareableProjection && !sessionListPreviewProjection
                    ? (v.toolOutputExpiredAfterDays != null
                        ? { toolOutputAvailability: { status: "expired" as const, days: v.toolOutputExpiredAfterDays } }
                        : availableToolOutputIds?.has(v.id)
                            ? { toolOutputAvailability: { status: "available" as const } }
                            : {})
                    : {}),
                ...(exactToolOutput?.id === v.id ? { toolOutputPart: exactToolOutput.part } : {}),
                ...(!sessionListPreviewProjection && v.deliveryResolution != null ? (() => {
                    const deliveryResolution = readStoredSessionMessageDeliveryResolutionV1(v.deliveryResolution);
                    return deliveryResolution ? { deliveryResolution } : {};
                })() : {}),
                ...(!externalShareableProjection && !sessionListPreviewProjection
                    ? projectSessionFollowWakeBatchDelivery(v) : {}),
                ...(pendingOwnsTranscriptLocalIds?.has(v.localId ?? '') ? { pendingOwnsTranscript: true as const } : {}),
                createdAt: v.createdAt.getTime(),
                updatedAt: v.updatedAt.getTime(),
                ...(!sessionListPreviewProjection && v.sourceCreatedAt
                    ? { sourceCreatedAt: v.sourceCreatedAt.getTime() }
                    : {}),
                ...(!sessionListPreviewProjection && v.sourceUpdatedAt
                    ? { sourceUpdatedAt: v.sourceUpdatedAt.getTime() }
                    : {}),
                ...(!sessionListPreviewProjection && v.transcriptObservationProvenance != null ? (() => {
                    const provenance = SessionTranscriptObservationProvenanceV1Schema.safeParse(v.transcriptObservationProvenance);
                    return provenance.success ? { transcriptObservationProvenance: provenance.data } : {};
                })() : {}),
                // Ordinary pages carry admitted occurrences when present. Only
                // the explicit publication page asserts completeness with null.
                ...(externalShareableProjection
                    ? { surfaceItemReference: v.surfaceItemReference == null ? null : SessionTranscriptSurfaceItemReferenceInputV1Schema.parse(v.surfaceItemReference) }
                    : !sessionListPreviewProjection && v.surfaceItemReference != null
                        ? { surfaceItemReference: SessionTranscriptSurfaceItemReferenceInputV1Schema.parse(v.surfaceItemReference) } : {}),
                ...(() => {
                    if (!externalShareableProjection)
                        return {};
                    const externalShareableActor = deriveExternalShareableActor({
                        inputAdmissionReceipt: v.inputAdmissionReceipt,
                        messageRole: v.messageRole,
                        transcriptObservationProvenance: v.transcriptObservationProvenance,
                    });
                    return externalShareableActor ? { externalShareableActor } : {};
                })(),
                // Transcript pages state object-or-null so clients can retract
                // stale attribution. Derived evidence may omit presentation.
                ...(externalShareableProjection || sessionListPreviewProjection
                    ? {}
                    : { ...(pageAccountActors === undefined ? {} : { accountActor: pageAccountActors[index] ?? null }),
                        ...projectSessionInputAdmissionReceipt(v.inputAdmissionReceipt) }),
                ...(!sessionListPreviewProjection ? (() => {
                    const reference = issueSessionMessageActionReference({
                        sessionId,
                        messageId: v.id,
                        updatedAt: v.updatedAt,
                    });
                    return reference ? { messageActionReference: reference } : {};
                })() : {}),
            })),
            hasMore: sessionListPreviewProjection
                ? false
                : hasMore
                    || publicationBlocked
                    || externalShareableSnapshot?.publicationBlockedFromSeq !== undefined
                    || externalShareableSnapshot?.turnSettlementBlockedFromSeq !== undefined,
            nextBeforeSeq: sessionListPreviewProjection ? null : nextBeforeSeq,
            nextAfterSeq: sessionListPreviewProjection ? null : nextAfterSeq,
            ...(externalShareableProjection ? { publicationBlocked, externalShareableSnapshot } : {}),
            ...(activity ? { activity } : {}),
        }) };
}
