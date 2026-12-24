import type { SessionLegacyStateBackfillV1 } from '@happier-dev/protocol/sessions/metadata/sessionLegacyStateV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { markSessionFollowReceiversChangedInTx } from '@/app/session/follow/changes';
import { acquireSessionManagerHomeFenceInTx } from '@/app/session/follow/sessionManagerFence';
import { publishPendingManagerNoticesInTx } from '@/app/session/follow/sessionManagerNotice';
import { publishSessionUsageLimitWaitInTx } from './sessionUsageLimitWait';

export async function listOwnedSessionLegacyStateIds(input: Readonly<{ accountId: string; cursor?: string; limit: number }>) {
    const rows = await db.session.findMany({
        where: { accountId: input.accountId, ...(input.cursor ? { id: { gt: input.cursor } } : {}) },
        orderBy: { id: 'asc' }, take: input.limit + 1, select: { id: true },
    });
    const sessionIds = rows.slice(0, input.limit).map(row => row.id);
    return { sessionIds, nextCursor: rows.length > input.limit ? sessionIds.at(-1) ?? null : null };
}

/** Seeds only missing projections from the owner's authenticated observation of released metadata. */
export async function backfillOwnedSessionLegacyState(input: Readonly<{
    accountId: string; sessionId: string; observation: SessionLegacyStateBackfillV1;
}>): Promise<'settled' | 'stale' | 'missing'> {
    const { accountId, sessionId, observation } = input;
    return await inTx(async tx => {
        if (observation.managerChanged) await acquireSessionManagerHomeFenceInTx(tx);
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [accountId]);
        const owned = await tx.session.findFirst({
            where: { id: sessionId, accountId },
            select: { archivedAt: true, metadataVersion: true, managerNotice: { select: { sessionId: true } }, usageLimitWait: { select: { sessionId: true } } },
        });
        if (!owned) return 'missing' as const;
        const backfillManager = observation.managerChanged && !owned.managerNotice;
        const backfillWait = observation.usageLimitWait?.status === 'armed' && !owned.usageLimitWait;
        if (!backfillManager && !backfillWait) return 'settled' as const;
        if (owned.metadataVersion !== observation.observedMetadataVersion) return 'stale' as const;
        if (backfillManager) {
            await publishPendingManagerNoticesInTx(tx, [sessionId]);
            await markSessionFollowReceiversChangedInTx(tx, new Map([[sessionId, [accountId]]]));
        }
        if (backfillWait && observation.usageLimitWait) {
            await publishSessionUsageLimitWaitInTx(tx, {
                accountId, sessionId, archived: owned.archivedAt !== null, intentRevision: owned.metadataVersion, wait: observation.usageLimitWait,
            });
            await markSessionProjectionRecipientsChanged({
                tx, sessionId, recipientAccountIds: [accountId], hint: { usageLimitWaitChanged: true },
                followSourceChanged: false, usageAccountingChanged: false, memoryInputsChanged: false,
            });
        }
        return 'settled' as const;
    });
}
