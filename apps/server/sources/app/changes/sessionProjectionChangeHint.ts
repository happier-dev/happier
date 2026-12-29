import { readSessionFollowProjectionOnlySinceCursorV1, readSessionMemoryInputsProjectionOnlySinceCursorV1, readSessionMemoryIndexableAppendUnchangedSinceCursorV1, readSessionMemoryLocalityProjectionOnlySinceCursorV1, readSessionTeamSharedResourcesUnchangedSinceCursorV1, readSessionUsageAccountingProjectionOnlySinceCursorV1, readSessionWorkflowOriginUnchangedSinceCursorV1, SessionDeletedChangeHintV1Schema } from '@happier-dev/protocol/changes';
import { SESSION_UPDATED_MESSAGE_HINT_KEYS, SessionPendingActivationCoalescedHintV1Schema } from '@happier-dev/protocol/sessions/board/changeHint';
import type { Tx } from '@/storage/inTx';

function readDeletionHint(hint: unknown) {
    if (!hint || typeof hint !== 'object' || !('lifecycle' in hint) || hint.lifecycle !== 'deleted') return null;
    const deletion = SessionDeletedChangeHintV1Schema.safeParse(hint);
    return deletion.success ? deletion.data : null;
}

const SESSION_CURSOR_FACTS = [
    'followReceiverAvailabilityChangedAtCursor',
    'transcriptRevisedAtCursor',
    'retainedTranscriptRevision',
    'pendingActivationHint',
    'usageLimitWaitChangedAtCursor',
    'workflowOriginUnchangedSinceCursor',
    'teamSharedResourcesUnchangedSinceCursor',
] as const;

const PROJECTION_ONLY_FACTS = [
    ['followSourceChanged', 'followSourceUnchangedSinceCursor', readSessionFollowProjectionOnlySinceCursorV1],
    ['usageAccountingChanged', 'usageAccountingUnchangedSinceCursor', readSessionUsageAccountingProjectionOnlySinceCursorV1],
    ['memoryInputsChanged', 'memoryInputsUnchangedSinceCursor', readSessionMemoryInputsProjectionOnlySinceCursorV1],
    ['memoryIndexableAppendChanged', 'memoryIndexableAppendUnchangedSinceCursor', readSessionMemoryIndexableAppendUnchangedSinceCursorV1],
    ['memoryLocalityChanged', 'memoryLocalityUnchangedSinceCursor', readSessionMemoryLocalityProjectionOnlySinceCursorV1],
] as const;

const SOURCE_PROJECTION_FACTS = [
    'pendingActivationRequestId',
    'usageLimitWaitChanged',
    'followSourceChanged',
    'followSourceUnchangedSinceCursor',
    'usageAccountingChanged',
    'usageAccountingUnchangedSinceCursor',
    'memoryInputsChanged',
    'memoryInputsUnchangedSinceCursor',
    'memoryIndexableAppendChanged',
    'memoryIndexableAppendUnchangedSinceCursor',
    'memoryLocalityChanged',
    'memoryLocalityUnchangedSinceCursor',
    'teamSharedResourcesAffect',
    'teamSharedResourcesUnchangedSinceCursor',
] as const;

const SESSION_CURSOR_FACT_SET: ReadonlySet<string> = new Set(SESSION_CURSOR_FACTS);

export function sessionChangeHint(hint: unknown): Record<string, unknown> {
    const deletion = readDeletionHint(hint);
    if (deletion) return deletion;
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)) {
        return { followReceiverAvailabilityChanged: false };
    }
    const record = hint as Record<string, unknown>;
    let hasCursorFact = false;
    for (let i = 0; i < SESSION_CURSOR_FACTS.length; i += 1) {
        if (SESSION_CURSOR_FACTS[i]! in record) {
            hasCursorFact = true;
            break;
        }
    }
    if (!hasCursorFact) {
        return { ...record, followReceiverAvailabilityChanged: record.followReceiverAvailabilityChanged === true };
    }
    // Cursor-stamped facts are server-owned. Only the coalescing merge writes them.
    const result: Record<string, unknown> = {};
    for (const key in record) {
        if (SESSION_CURSOR_FACT_SET.has(key)) continue;
        result[key] = record[key];
    }
    result.followReceiverAvailabilityChanged = record.followReceiverAvailabilityChanged === true;
    return result;
}

/**
 * Retain each coalesced event's original Account cursor, never the later coalescing cursor:
 * receiver availability, transcript revisions and the Team count impact preceding read-state writes.
 */
export function mergeSessionCoalescedHint(
    current: { hint: unknown; cursor: number } | null | undefined, hint: unknown, cursor: number,
): Record<string, unknown> {
    const next = sessionChangeHint(hint);
    // Physical deletion has a closed authority envelope, not an open row hint.
    if (readDeletionHint(next)) return next;
    const previous = current?.hint && typeof current.hint === 'object' && !Array.isArray(current.hint)
        ? current.hint as Record<string, unknown> : {};
    const isCursor = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
    const revisedSeq = next.updatedMessageSeq;
    const revisedAt = typeof revisedSeq === 'number' ? cursor
        : isCursor(previous.transcriptRevisedAtCursor) ? previous.transcriptRevisedAtCursor : undefined;
    const retainedRevision = typeof revisedSeq === 'number'
        ? typeof next.updatedMessageId === 'string' && next.updatedMessageId.length > 0
            ? { messageId: next.updatedMessageId, seq: revisedSeq,
                ...(typeof next.updatedMessageUpdatedAt === 'number' ? { updatedAt: next.updatedMessageUpdatedAt } : {}) }
            : undefined
        : previous.retainedTranscriptRevision;
    const workflowOriginSince = readSessionWorkflowOriginUnchangedSinceCursorV1(previous);
    const teamCountsSince = readSessionTeamSharedResourcesUnchangedSinceCursorV1(previous);
    const previousCursor = current?.cursor ?? 0;
    const incomingActivation = next.pendingActivationRequestId !== undefined && next.pendingVersion !== undefined
        ? SessionPendingActivationCoalescedHintV1Schema.safeParse({
            requestId: next.pendingActivationRequestId, pendingVersion: next.pendingVersion, afterCursor: cursor,
        })
        : null;
    let activation = incomingActivation?.success ? incomingActivation.data : undefined;
    if (activation === undefined) {
        const previousActivationCandidate = previous.pendingActivationHint !== undefined
            ? previous.pendingActivationHint
            : previous.pendingActivationRequestId !== undefined && previous.pendingVersion !== undefined
                ? { requestId: previous.pendingActivationRequestId, pendingVersion: previous.pendingVersion, afterCursor: previousCursor }
                : undefined;
        if (previousActivationCandidate !== undefined) {
            const retainedActivation = SessionPendingActivationCoalescedHintV1Schema.safeParse(previousActivationCandidate);
            if (retainedActivation.success) activation = retainedActivation.data;
        }
    }
    const usageLimitWaitChangedAt = next.usageLimitWaitChanged === true ? cursor
        : isCursor(previous.usageLimitWaitChangedAtCursor) ? previous.usageLimitWaitChangedAtCursor : undefined;
    const merged = {
        ...next,
        ...(usageLimitWaitChangedAt === undefined ? {} : { usageLimitWaitChangedAtCursor: usageLimitWaitChangedAt }),
        ...(activation === undefined ? {} : { pendingActivationHint: activation }),
        ...(revisedAt === undefined ? {} : {
            transcriptRevisedAtCursor: revisedAt,
            ...(retainedRevision === undefined ? {} : { retainedTranscriptRevision: retainedRevision }),
        }),
        ...(next.teamSharedResourcesAffect === false ? {
            teamSharedResourcesUnchangedSinceCursor: teamCountsSince !== null && teamCountsSince < previousCursor
                ? teamCountsSince : previousCursor,
        } : {}),
        ...(next.kind === 'workflow-run-delivery' ? {} : {
            workflowOriginUnchangedSinceCursor: workflowOriginSince !== null && workflowOriginSince < cursor
                ? workflowOriginSince : cursor - 1,
        }),
    };
    if (next.followReceiverAvailabilityChanged === true) return { ...merged, followReceiverAvailabilityChangedAtCursor: cursor };
    if (previous.followReceiverAvailabilityChanged === true && isCursor(previous.followReceiverAvailabilityChangedAtCursor)) {
        return { ...merged, followReceiverAvailabilityChanged: true,
            followReceiverAvailabilityChangedAtCursor: previous.followReceiverAvailabilityChangedAtCursor };
    }
    return merged;
}

function buildSessionCoalescedHintSql(existing: string, next: string, cursor: string, previousCursor: string): string {
    return `CASE WHEN ${next}->>'lifecycle' = 'deleted' THEN ${next}
        ELSE (CASE WHEN ${next}->>'followReceiverAvailabilityChanged' = 'true'
        THEN ${next} || jsonb_build_object('followReceiverAvailabilityChangedAtCursor', ${cursor})
        WHEN ${existing}->>'followReceiverAvailabilityChanged' = 'true'
            AND jsonb_typeof(${existing}->'followReceiverAvailabilityChangedAtCursor') = 'number'
        THEN ${next} || jsonb_build_object('followReceiverAvailabilityChanged', true,
            'followReceiverAvailabilityChangedAtCursor', ${existing}->'followReceiverAvailabilityChangedAtCursor')
        ELSE ${next} END) || (CASE WHEN jsonb_typeof(${next}->'updatedMessageSeq') = 'number'
        THEN jsonb_strip_nulls(jsonb_build_object('transcriptRevisedAtCursor', ${cursor},
            'retainedTranscriptRevision', CASE WHEN jsonb_typeof(${next}->'updatedMessageId') = 'string'
                AND ${next}->>'updatedMessageId' <> ''
            THEN jsonb_build_object('messageId', ${next}->'updatedMessageId', 'seq', ${next}->'updatedMessageSeq',
                'updatedAt', CASE WHEN jsonb_typeof(${next}->'updatedMessageUpdatedAt') = 'number'
                    THEN ${next}->'updatedMessageUpdatedAt' END)
            END))
        WHEN jsonb_typeof(${existing}->'transcriptRevisedAtCursor') = 'number'
        THEN jsonb_strip_nulls(jsonb_build_object('transcriptRevisedAtCursor', ${existing}->'transcriptRevisedAtCursor',
            'retainedTranscriptRevision', ${existing}->'retainedTranscriptRevision'))
        ELSE '{}'::jsonb END) || (CASE WHEN ${next}->>'kind' = 'workflow-run-delivery'
        THEN '{}'::jsonb
        WHEN jsonb_typeof(${existing}->'workflowOriginUnchangedSinceCursor') = 'number'
        THEN jsonb_build_object('workflowOriginUnchangedSinceCursor', ${existing}->'workflowOriginUnchangedSinceCursor')
        ELSE jsonb_build_object('workflowOriginUnchangedSinceCursor', (${cursor}) - 1) END)
        || (CASE WHEN ${next}->'teamSharedResourcesAffect' = 'false'::jsonb THEN
            jsonb_build_object('teamSharedResourcesUnchangedSinceCursor', CASE
                WHEN ${existing}->'teamSharedResourcesAffect' = 'false'::jsonb
                    AND jsonb_typeof(${existing}->'teamSharedResourcesUnchangedSinceCursor') = 'number'
                    AND ${existing}->'teamSharedResourcesUnchangedSinceCursor' >= '0'::jsonb
                    AND ${existing}->'teamSharedResourcesUnchangedSinceCursor' < to_jsonb(${previousCursor})
                THEN ${existing}->'teamSharedResourcesUnchangedSinceCursor'
                ELSE to_jsonb(${previousCursor}) END)
        ELSE '{}'::jsonb END)
        || (CASE
            WHEN jsonb_typeof(${next}->'pendingActivationRequestId') = 'string'
                AND jsonb_typeof(${next}->'pendingVersion') = 'number'
            THEN jsonb_build_object('pendingActivationHint', jsonb_build_object(
                'requestId', ${next}->'pendingActivationRequestId', 'pendingVersion', ${next}->'pendingVersion',
                'afterCursor', ${cursor}))
            WHEN jsonb_typeof(${existing}->'pendingActivationHint') = 'object'
            THEN jsonb_build_object('pendingActivationHint', ${existing}->'pendingActivationHint')
            WHEN jsonb_typeof(${existing}->'pendingActivationRequestId') = 'string'
                AND jsonb_typeof(${existing}->'pendingVersion') = 'number'
            THEN jsonb_build_object('pendingActivationHint', jsonb_build_object(
                'requestId', ${existing}->'pendingActivationRequestId', 'pendingVersion', ${existing}->'pendingVersion',
                'afterCursor', ${previousCursor}))
            ELSE '{}'::jsonb END)
        || (CASE
            WHEN ${next}->'usageLimitWaitChanged' = 'true'::jsonb
            THEN jsonb_build_object('usageLimitWaitChangedAtCursor', ${cursor})
            WHEN jsonb_typeof(${existing}->'usageLimitWaitChangedAtCursor') = 'number'
            THEN jsonb_build_object('usageLimitWaitChangedAtCursor', ${existing}->'usageLimitWaitChangedAtCursor')
            ELSE '{}'::jsonb END) END`;
}

const STATIC_COALESCED_CONFLICT_SQL = buildSessionCoalescedHintSql(
    '"AccountChange"."hint"',
    'EXCLUDED."hint"',
    'EXCLUDED."cursor"',
    '"AccountChange"."cursor"',
);

/** The PostgreSQL form of `mergeSessionCoalescedHint`, over trusted publication columns/parameters, not caller text. */
export function sessionCoalescedHintSql(existing: string, next: string, cursor: string, previousCursor = '0'): string {
    if (
        existing === '"AccountChange"."hint"'
        && next === 'EXCLUDED."hint"'
        && cursor === 'EXCLUDED."cursor"'
        && previousCursor === '"AccountChange"."cursor"'
    ) {
        return STATIC_COALESCED_CONFLICT_SQL;
    }
    return buildSessionCoalescedHintSql(existing, next, cursor, previousCursor);
}

const WITHDRAWN_SOURCE_HINT_KEYS = [...new Set([
    ...SOURCE_PROJECTION_FACTS, ...SESSION_CURSOR_FACTS, ...SESSION_UPDATED_MESSAGE_HINT_KEYS,
])];
const WITHDRAWN_SOURCE_HINT_SQL_KEYS = WITHDRAWN_SOURCE_HINT_KEYS.map(key => `'${key}'`).join(', ');

/** A generic source invalidation withdraws per-event facts while preserving the previous repair floor. */
export function retainSessionSourceChangeHint(hint: unknown): unknown {
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return hint;
    const retained = { ...(hint as Record<string, unknown>) };
    for (const key of WITHDRAWN_SOURCE_HINT_KEYS) delete retained[key];
    // A generic invalidation may retain display metadata, but it publishes no new Workflow delivery.
    if (retained.kind === 'workflow-run-delivery') delete retained.kind;
    return retained;
}

/** PostgreSQL form of the generic source invalidation before cursor coalescence. */
export function sessionSourceChangeHintSql(existing: string): string {
    return `(CASE WHEN ${existing}->>'lifecycle' = 'deleted' THEN ${existing}
        ELSE (CASE WHEN jsonb_typeof(${existing}) = 'object'
            THEN ${existing} - ARRAY[${WITHDRAWN_SOURCE_HINT_SQL_KEYS}]::text[] - CASE
                WHEN ${existing}->>'kind' = 'workflow-run-delivery' THEN ARRAY['kind']::text[]
                ELSE ARRAY[]::text[] END
            ELSE '{}'::jsonb END) || jsonb_build_object('followReceiverAvailabilityChanged', false)
        END)`;
}

function buildSessionPointCoalescedHintSql(existing: string, next: string, cursor: string, previousCursor: string): string {
    const incoming = `COALESCE(${next}, ${sessionSourceChangeHintSql(existing)})`;
    const proofs = PROJECTION_ONLY_FACTS.map(([changed, unchangedSince]) => {
        const previousProof = `${existing}->'${unchangedSince}'`;
        const numericProof = `(${existing}->>'${unchangedSince}')::numeric`;
        return `CASE WHEN ${next}->'${changed}' = 'false'::jsonb THEN
            jsonb_build_object('${unchangedSince}', CASE
                WHEN ${existing}->'${changed}' = 'false'::jsonb AND jsonb_typeof(${previousProof}) = 'number'
                THEN CASE WHEN ${numericProof} >= 0 AND ${numericProof} = trunc(${numericProof})
                    AND ${numericProof} < ${previousCursor}
                    THEN ${previousProof} ELSE to_jsonb(${previousCursor}) END
                ELSE to_jsonb(${previousCursor}) END)
            ELSE '{}'::jsonb END`;
    });
    const coalesced = buildSessionCoalescedHintSql(existing, incoming, cursor, previousCursor);
    return `(${coalesced}) || ${proofs.join(' || ')}`;
}

const STATIC_POINT_INSERT_SQL = buildSessionPointCoalescedHintSql('NULL::jsonb', '$5::jsonb', 'next."seq"', '0');
const STATIC_POINT_CONFLICT_SQL = buildSessionPointCoalescedHintSql(
    '"AccountChange"."hint"',
    '$5::jsonb',
    'EXCLUDED."cursor"',
    '"AccountChange"."cursor"',
);

/** PostgreSQL computes proof floors from the exact row being coalesced, under the Account writer fence. */
export function sessionPointCoalescedHintSql(existing: string, next: string, cursor: string, previousCursor = '0'): string {
    if (next === '$5::jsonb') {
        if (existing === 'NULL::jsonb' && cursor === 'next."seq"' && previousCursor === '0') {
            return STATIC_POINT_INSERT_SQL;
        }
        if (
            existing === '"AccountChange"."hint"'
            && cursor === 'EXCLUDED."cursor"'
            && previousCursor === '"AccountChange"."cursor"'
        ) {
            return STATIC_POINT_CONFLICT_SQL;
        }
    }
    return buildSessionPointCoalescedHintSql(existing, next, cursor, previousCursor);
}

/** The existing Account publication fence protects this exact coalesced row. */
export async function coalesceSessionProjectionChangeHintInTx(
    tx: Tx, accountId: string, entityId: string, hint: unknown,
    cursor: number,
): Promise<unknown> {
    const deletion = readDeletionHint(hint);
    if (deletion) return deletion;
    const current = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId, kind: 'session', entityId } },
        select: { cursor: true, hint: true },
    });
    return coalesceSessionProjectionChangeHint(current, hint, cursor);
}

/** Coalesce against the row already read under the Account writer fence. */
export function coalesceSessionProjectionChangeHint(
    current: { hint: unknown; cursor: number } | null | undefined, hint: unknown, cursor: number,
): Record<string, unknown> {
    const deletion = readDeletionHint(hint);
    if (deletion) return deletion;
    const incoming = sessionChangeHint(hint);
    // Generic invalidation withdraws the proof and does not create an availability event.
    const next = hint === undefined ? { ...sessionChangeHint(retainSessionSourceChangeHint(current?.hint)),
        followReceiverAvailabilityChanged: incoming.followReceiverAvailabilityChanged } : incoming;
    for (const [changed, unchangedSince, readSince] of PROJECTION_ONLY_FACTS) {
        if (next[changed] !== false) continue;
        const since = readSince(current?.hint);
        next[unchangedSince] = since !== null && current && since < current.cursor ? since : current?.cursor ?? 0;
    }
    return mergeSessionCoalescedHint(current, next, cursor);
}
