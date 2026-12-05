import { readSessionFollowProjectionOnlySinceCursorV1, readSessionMemoryInputsProjectionOnlySinceCursorV1, readSessionMemoryLocalityProjectionOnlySinceCursorV1, readSessionTeamSharedResourcesUnchangedSinceCursorV1, readSessionUsageAccountingProjectionOnlySinceCursorV1, readSessionWorkflowOriginUnchangedSinceCursorV1, SessionDeletedChangeHintV1Schema } from '@happier-dev/protocol/changes';
import { SessionPendingActivationCoalescedHintV1Schema } from '@happier-dev/protocol/sessions/board/changeHint';
import type { Tx } from '@/storage/inTx';

function readDeletionHint(hint: unknown) {
    if (!hint || typeof hint !== 'object' || !('lifecycle' in hint) || hint.lifecycle !== 'deleted') return null;
    const deletion = SessionDeletedChangeHintV1Schema.safeParse(hint);
    return deletion.success ? deletion.data : null;
}

export function sessionChangeHint(hint: unknown): Record<string, unknown> {
    const deletion = readDeletionHint(hint);
    if (deletion) return deletion;
    const record = hint && typeof hint === 'object' && !Array.isArray(hint) ? hint as Record<string, unknown> : {};
    const result = { ...record, followReceiverAvailabilityChanged: record.followReceiverAvailabilityChanged === true };
    // Cursor-stamped facts are server-owned: only the coalescing merge below writes them.
    delete (result as Record<string, unknown>).followReceiverAvailabilityChangedAtCursor;
    delete (result as Record<string, unknown>).transcriptRevisedAtCursor;
    delete (result as Record<string, unknown>).pendingActivationHint;
    delete (result as Record<string, unknown>).usageLimitWaitChangedAtCursor;
    delete (result as Record<string, unknown>).workflowOriginUnchangedSinceCursor;
    delete (result as Record<string, unknown>).teamSharedResourcesUnchangedSinceCursor;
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
    const revisedAt = typeof next.updatedMessageSeq === 'number' ? cursor
        : isCursor(previous.transcriptRevisedAtCursor) ? previous.transcriptRevisedAtCursor : undefined;
    const workflowOriginSince = readSessionWorkflowOriginUnchangedSinceCursorV1(previous);
    const teamCountsSince = readSessionTeamSharedResourcesUnchangedSinceCursorV1(previous);
    const previousCursor = current?.cursor ?? 0;
    const incomingActivation = SessionPendingActivationCoalescedHintV1Schema.safeParse({
        requestId: next.pendingActivationRequestId, pendingVersion: next.pendingVersion, afterCursor: cursor,
    });
    const retainedActivation = SessionPendingActivationCoalescedHintV1Schema.safeParse(previous.pendingActivationHint
        ?? { requestId: previous.pendingActivationRequestId, pendingVersion: previous.pendingVersion, afterCursor: previousCursor });
    const activation = incomingActivation.success ? incomingActivation.data : retainedActivation.data;
    const usageLimitWaitChangedAt = next.usageLimitWaitChanged === true ? cursor
        : isCursor(previous.usageLimitWaitChangedAtCursor) ? previous.usageLimitWaitChangedAtCursor : undefined;
    const merged = {
        ...next,
        ...(usageLimitWaitChangedAt === undefined ? {} : { usageLimitWaitChangedAtCursor: usageLimitWaitChangedAt }),
        ...(activation === undefined ? {} : { pendingActivationHint: activation }),
        ...(revisedAt === undefined ? {} : { transcriptRevisedAtCursor: revisedAt }),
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

/** The PostgreSQL form of `mergeSessionCoalescedHint`, over trusted publication columns/parameters, not caller text. */
export function sessionCoalescedHintSql(existing: string, next: string, cursor: string, previousCursor = '0'): string {
    return `CASE WHEN ${next}->>'lifecycle' = 'deleted' THEN ${next}
        ELSE (CASE WHEN ${next}->>'followReceiverAvailabilityChanged' = 'true'
        THEN ${next} || jsonb_build_object('followReceiverAvailabilityChangedAtCursor', ${cursor})
        WHEN ${existing}->>'followReceiverAvailabilityChanged' = 'true'
            AND jsonb_typeof(${existing}->'followReceiverAvailabilityChangedAtCursor') = 'number'
        THEN ${next} || jsonb_build_object('followReceiverAvailabilityChanged', true,
            'followReceiverAvailabilityChangedAtCursor', ${existing}->'followReceiverAvailabilityChangedAtCursor')
        ELSE ${next} END) || (CASE WHEN jsonb_typeof(${next}->'updatedMessageSeq') = 'number'
        THEN jsonb_build_object('transcriptRevisedAtCursor', ${cursor})
        WHEN jsonb_typeof(${existing}->'transcriptRevisedAtCursor') = 'number'
        THEN jsonb_build_object('transcriptRevisedAtCursor', ${existing}->'transcriptRevisedAtCursor')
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

/** A generic source invalidation must withdraw a retained projection-only fact. */
export function retainSessionSourceChangeHint(hint: unknown): unknown {
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return hint;
    const retained = { ...(hint as Record<string, unknown>) };
    delete retained.pendingActivationRequestId;
    delete retained.usageLimitWaitChanged;
    delete retained.followSourceChanged;
    delete retained.followSourceUnchangedSinceCursor;
    delete retained.usageAccountingChanged;
    delete retained.usageAccountingUnchangedSinceCursor;
    delete retained.memoryInputsChanged;
    delete retained.memoryInputsUnchangedSinceCursor;
    delete retained.memoryLocalityChanged;
    delete retained.memoryLocalityUnchangedSinceCursor;
    delete retained.teamSharedResourcesAffect;
    delete retained.teamSharedResourcesUnchangedSinceCursor;
    // A generic invalidation may retain display metadata, but it publishes no new Workflow delivery.
    if (retained.kind === 'workflow-run-delivery') delete retained.kind;
    return retained;
}

/** The existing Account publication fence protects this exact coalesced row. */
export async function coalesceSessionProjectionChangeHintInTx(
    tx: Tx, accountId: string, entityId: string, hint: unknown,
    cursor?: number,
): Promise<unknown> {
    const deletion = readDeletionHint(hint);
    if (deletion) return deletion;
    const projectionOnly = hint && typeof hint === 'object' && !Array.isArray(hint)
        && ((hint as Record<string, unknown>).followSourceChanged === false
            || (hint as Record<string, unknown>).usageAccountingChanged === false
            || (hint as Record<string, unknown>).memoryInputsChanged === false
            || (hint as Record<string, unknown>).memoryLocalityChanged === false);
    if (cursor === undefined && hint !== undefined && !projectionOnly) return sessionChangeHint(hint);
    const current = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId, kind: 'session', entityId } },
        select: { cursor: true, hint: true },
    });
    const merge = (next: unknown) => {
        const incoming = { ...sessionChangeHint(next),
            followReceiverAvailabilityChanged: sessionChangeHint(hint).followReceiverAvailabilityChanged };
        return cursor === undefined ? incoming : mergeSessionCoalescedHint(current, incoming, cursor);
    };
    if (!projectionOnly) return merge(hint === undefined ? retainSessionSourceChangeHint(current?.hint) : hint);
    const next = { ...(hint as Record<string, unknown>) };
    // One existing coalesced-row read owns both independent projection proofs.
    for (const [changed, unchangedSince, readSince] of [
        ['followSourceChanged', 'followSourceUnchangedSinceCursor', readSessionFollowProjectionOnlySinceCursorV1],
        ['usageAccountingChanged', 'usageAccountingUnchangedSinceCursor', readSessionUsageAccountingProjectionOnlySinceCursorV1],
        ['memoryInputsChanged', 'memoryInputsUnchangedSinceCursor', readSessionMemoryInputsProjectionOnlySinceCursorV1],
        ['memoryLocalityChanged', 'memoryLocalityUnchangedSinceCursor', readSessionMemoryLocalityProjectionOnlySinceCursorV1],
    ] as const) {
        if (next[changed] !== false) continue;
        const since = readSince(current?.hint);
        next[unchangedSince] = since !== null && current && since < current.cursor ? since : current?.cursor ?? 0;
    }
    return merge(next);
}
