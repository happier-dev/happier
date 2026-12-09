import { z } from 'zod/mini';
import { V2SessionRecordSchema, V2SessionByIdResponseSchema, SessionLookupByTagsResponseV2Schema, SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchDetailV1Schema, type SessionReadBatchDetailV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { orderAsDeclared } from '@/app/api/utils/enableSchemaValidation';

type ProjectedSessionRecord = Readonly<Record<string, unknown>> & Readonly<{
    ownerMetadata?: SessionOwnerMetadataEnvelopeV1 | null;
}>;

// Only the recipient projector's already-admitted envelope skips a second payload
// scan. Every other field and record refinement keeps its canonical admission.
const recordResponse = z.safeExtend(V2SessionRecordSchema, {
    ownerMetadata: z.optional(z.nullable(z.custom<SessionOwnerMetadataEnvelopeV1>())),
});
const byIdResponse = z.safeExtend(V2SessionByIdResponseSchema, { session: recordResponse });
const lookupResponse = z.safeExtend(SessionLookupByTagsResponseV2Schema, {
    sessions: z.array(recordResponse).check(z.maxLength(SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2)),
});
const batchDetailResponse = z.union([
    z.safeExtend(SessionReadBatchDetailV1Schema._zod.def.options[0], { body: byIdResponse }),
    SessionReadBatchDetailV1Schema._zod.def.options[1],
]);

// Records already assembled or parsed by this module in declared schema key order.
// Weakly held so lifetime matches the response object; any clone/mutation misses and
// falls back to full Zod admission.
const admittedProjectedRecords = new WeakSet<object>();

const BATCH_FAILURE_STATUSES = new Set<number>([400, 401, 403, 404, 409, 426, 429, 500, 503]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function tryAssembleAdmittedByIdBody(body: unknown): Record<string, unknown> | null {
    if (!isPlainObject(body)) return null;
    const session = body.session;
    if (session === null || typeof session !== 'object' || !admittedProjectedRecords.has(session)) {
        return null;
    }
    let hasCursor = false;
    let cursorValue: number | undefined;
    let hasCreated = false;
    let createdValue: boolean | undefined;
    let keyIndex = 0;
    let lastDeclaredRank = -1;
    let inOrder = true;
    for (const key in body) {
        let rank: number;
        if (key === 'session') {
            rank = 0;
        } else if (key === 'observationCursor') {
            const v = body.observationCursor;
            if (!isNonNegativeSafeInteger(v)) return null;
            hasCursor = true;
            cursorValue = v;
            rank = 1;
        } else if (key === 'created') {
            const v = body.created;
            if (typeof v !== 'boolean') return null;
            hasCreated = true;
            createdValue = v;
            rank = 2;
        } else {
            // Uncommon declared fields (e.g. organizationPlacement) or passthrough keys
            // defer to canonical Zod parsing.
            return null;
        }
        if (rank < lastDeclaredRank) inOrder = false;
        lastDeclaredRank = rank;
        keyIndex += 1;
    }
    if (keyIndex === 0) return null;
    if (inOrder) return body;
    const ordered: Record<string, unknown> = { session };
    if (hasCursor) ordered.observationCursor = cursorValue;
    if (hasCreated) ordered.created = createdValue;
    return ordered;
}

function tryAssembleSimpleBatchFailureBody(body: unknown): { error: string; code?: string } | null {
    if (!isPlainObject(body)) return null;
    const error = body.error;
    if (typeof error !== 'string') return null;
    let hasCode = false;
    let codeValue: string | undefined;
    let inOrder = true;
    let seenError = false;
    for (const key in body) {
        if (key === 'error') {
            seenError = true;
        } else if (key === 'code') {
            const v = body.code;
            if (typeof v !== 'string') return null;
            if (!seenError) inOrder = false;
            hasCode = true;
            codeValue = v;
        } else {
            // Upgrade-required / operation-update-required envelopes or unrecognized keys
            // defer to canonical Zod union parsing.
            return null;
        }
    }
    if (!seenError) return null;
    if (inOrder) return body as { error: string; code?: string };
    return hasCode ? { error, code: codeValue } : { error };
}

/**
 * The record producer (`mapV2SessionRow` and the detail owner's additions) validates each
 * stored value where it enters and builds every other member by typed construction, so its
 * record is emitted as it is: no whole-record parse, which cost about 47 KiB and 60-117 µs per
 * Session. Members take the order the record admission emitted.
 */
export function assembleProjectedSessionRecord<T extends ProjectedSessionRecord>(record: T): T {
    const assembled = orderAsDeclared(recordResponse, record);
    admittedProjectedRecords.add(assembled);
    return assembled;
}

export function parseProjectedSessionRecord(record: ProjectedSessionRecord) {
    const parsed = recordResponse.parse(record);
    admittedProjectedRecords.add(parsed);
    return parsed;
}

export function parseProjectedSessionByIdResponse(body: Readonly<Record<string, unknown>> & Readonly<{
    session: ProjectedSessionRecord;
}>) {
    const parsed = byIdResponse.parse(body);
    if (parsed.session !== null && typeof parsed.session === 'object') {
        admittedProjectedRecords.add(parsed.session);
    }
    return parsed;
}

export function parseProjectedSessionLookupResponse(body: Readonly<{
    sessions: readonly ProjectedSessionRecord[];
    externalIdentities?: readonly Readonly<{ sessionId: string; externalIdentityTag: string | null; tagMatched: boolean }>[];
}>) {
    if (isPlainObject(body) && Array.isArray(body.sessions) && body.sessions.length <= SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2) {
        let onlySessionsKey = true;
        for (const key in body) {
            if (key !== 'sessions') {
                onlySessionsKey = false;
                break;
            }
        }
        if (onlySessionsKey) {
            let allAdmitted = true;
            const sessions = body.sessions;
            for (let i = 0; i < sessions.length; i += 1) {
                const item = sessions[i];
                if (item === null || typeof item !== 'object' || !admittedProjectedRecords.has(item)) {
                    allAdmitted = false;
                    break;
                }
            }
            if (allAdmitted) {
                return { sessions } as ReturnType<typeof lookupResponse.parse>;
            }
        }
    }
    const parsed = lookupResponse.parse(body);
    for (let i = 0; i < parsed.sessions.length; i += 1) {
        const item = parsed.sessions[i];
        if (item !== null && typeof item === 'object') admittedProjectedRecords.add(item);
    }
    return parsed;
}

/** Compatibility projections return `unknown`; this parse is their typed admission. */
export function parseProjectedSessionBatchDetail(detail: unknown): SessionReadBatchDetailV1 {
    if (isPlainObject(detail)) {
        let keyCount = 0;
        let sawStatus = false;
        let sawBody = false;
        let inOrder = true;
        for (const key in detail) {
            if (key === 'status') {
                sawStatus = true;
            } else if (key === 'body') {
                if (!sawStatus) inOrder = false;
                sawBody = true;
            } else {
                // strictObject rejects any extra key — defer to Zod for exact error shape.
                return batchDetailResponse.parse(detail);
            }
            keyCount += 1;
        }
        if (keyCount === 2 && sawStatus && sawBody) {
            const status = detail.status;
            if (status === 200) {
                const orderedBody = tryAssembleAdmittedByIdBody(detail.body);
                if (orderedBody !== null) {
                    if (inOrder && orderedBody === detail.body) return detail as SessionReadBatchDetailV1;
                    return { status: 200, body: orderedBody } as SessionReadBatchDetailV1;
                }
            } else if (typeof status === 'number' && BATCH_FAILURE_STATUSES.has(status)) {
                const orderedBody = tryAssembleSimpleBatchFailureBody(detail.body);
                if (orderedBody !== null) {
                    if (inOrder && orderedBody === detail.body) return detail as SessionReadBatchDetailV1;
                    return { status, body: orderedBody } as SessionReadBatchDetailV1;
                }
            }
        }
    }
    return batchDetailResponse.parse(detail);
}
