import { autonomousCheckInPendingWhere, ordinaryPendingMessageWhere, pendingNextTurnFollowWhere } from '@/app/session/pending/pendingQueueVisibility';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { SessionMessagePageActivityV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { PENDING_DELIVERY_BLOCKED_REASONS } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { doesPendingDeliveryOwnTranscriptV1, isPendingDeliveryProviderEffectPossibleV1, normalizePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { parseStoredSessionLatestTurnStatus } from '@/app/session/listing/rows';

const PENDING_DELIVERY_BLOCKED_NO_EFFECT_REASONS = PENDING_DELIVERY_BLOCKED_REASONS.filter(reason =>
    !isPendingDeliveryProviderEffectPossibleV1({ status: 'blocked', reason }));

/** Activity and page-local crossover witnesses belong to the caller's transcript snapshot. */
export async function readSessionMessagePageActivity(tx: Tx, input: Readonly<{
    sessionId: string;
    includeActivity: boolean;
    messages: readonly Readonly<{ localId: string | null }>[];
}>): Promise<Readonly<{
    activity: SessionMessagePageActivityV1 | undefined;
    pendingOwnsTranscriptLocalIds: ReadonlySet<string>;
}>> {
    const session = input.includeActivity ? await tx.session.findUniqueOrThrow({
        where: { id: input.sessionId },
        select: {
            pendingCount: true,
            pendingBlockedCount: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            latestTurnStatus: true,
            _count: { select: { pendingMessages: { where: {
                // Prisma may aggregate before joining Session; scope that work to this key too.
                sessionId: input.sessionId,
                OR: [{ targetExecutionRunId: null }, autonomousCheckInPendingWhere],
                status: 'queued',
                deliveryState: 'blocked',
                deliveryBlockedReason: { in: PENDING_DELIVERY_BLOCKED_NO_EFFECT_REASONS },
            } } } },
        },
    }) : null;
    const nextTurnFollowCount = session && session.pendingCount > 0 ? await tx.sessionPendingMessage.count({
        where: {
            sessionId: input.sessionId,
            targetExecutionRunId: null,
            status: 'queued',
            messageRole: 'user',
            OR: [{ deliveryState: null }, { deliveryState: 'delivering' }],
            AND: [ordinaryPendingMessageWhere(), pendingNextTurnFollowWhere(input.sessionId)],
        },
    }) : 0;
    const uniqueLocalIds = [...new Set(input.messages.flatMap(message => message.localId ? [message.localId] : []))];
    // The page is the demand boundary: never read the queue inventory or its content.
    const twins: Array<{
        localId: string;
        status: string;
        deliveryState: string | null;
        deliveryBlockedReason: string | null;
        discardedReason: string | null;
    }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueLocalIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        twins.push(...await tx.sessionPendingMessage.findMany({
            where: { sessionId: input.sessionId, targetExecutionRunId: null, localId: { in: [...chunk] } },
            select: { localId: true, status: true, deliveryState: true, deliveryBlockedReason: true, discardedReason: true },
        }));
    }
    return {
        activity: session ? {
            pendingCount: Math.max(0, session.pendingCount - nextTurnFollowCount),
            pendingBlockedCount: session.pendingBlockedCount,
            pendingBlockedNoEffectCount: session._count.pendingMessages,
            pendingPermissionRequestCount: session.pendingPermissionRequestCount,
            pendingUserActionRequestCount: session.pendingUserActionRequestCount,
            latestTurnStatus: parseStoredSessionLatestTurnStatus(session.latestTurnStatus) ?? null,
        } : undefined,
        pendingOwnsTranscriptLocalIds: new Set(twins
            .filter(twin => doesPendingDeliveryOwnTranscriptV1(normalizePendingDeliveryStatusV1(twin)))
            .map(twin => twin.localId)),
    };
}
