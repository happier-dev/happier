import type { StorageInventoryKindV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { DiscussionContext } from '@/app/discussions/access';
import { resolveDiscussionQuoteReadabilityInTx } from '@/app/discussions/quoteReadAdmission';
import type { DiscussionResult } from '@/app/discussions/serviceTypes';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readStorageInventoryInTx } from './artifactStorageService';

/** Bill the admitted owner for all files, while participants see only their readable messages. */
export async function readDiscussionStorageInventoryInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    discussion: DiscussionContext;
    kinds?: readonly StorageInventoryKindV1[];
    cursor?: string;
}>, rowsOnly: boolean) {
    const { accountId, authentication, discussion, kinds, cursor } = input;
    const discussionId = discussion.discussionId;
    const selection = { discussion: { id: discussionId }, kinds, cursor };
    if (accountId === discussion.ownerAccountId) {
        return readStorageInventoryInTx(tx, accountId, selection, rowsOnly);
    }
    const admissions = new Map<string, DiscussionResult<void>>();
    const readWithheld = async (messageIds?: readonly string[]) => {
        if (messageIds !== undefined && messageIds.length === 0) return new Set<string>();
        const storedTargets: Array<{ id: string; replyTargetV1: unknown }> = [];
        if (messageIds !== undefined) {
            for (const ids of portableQueryChunks({ values: [...new Set(messageIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
                storedTargets.push(...await tx.discussionMessage.findMany({
                    where: { discussionId, id: { in: [...ids] } },
                    select: { id: true, replyTargetV1: true },
                }));
            }
        } else {
            storedTargets.push(...await tx.discussionMessage.findMany({
                where: { discussionId, attachments: { some: { removedByAccountId: null } } },
                select: { id: true, replyTargetV1: true },
            }));
        }
        if (storedTargets.length === 0) return new Set<string>();
        const quotes = await resolveDiscussionQuoteReadabilityInTx(tx, {
            actorAccountId: accountId,
            authentication,
            groups: [{
                discussionId,
                ...(discussion.discussionRow ? { discussion: discussion.discussionRow } : {}),
                storedTargets,
            }],
            admissions,
        });
        return quotes.ok ? new Set(quotes.value.failures.keys()) : null;
    };
    if (rowsOnly) return readStorageInventoryInTx(tx, accountId, selection, true, undefined, readWithheld);
    const withheld = await readWithheld();
    if (!withheld) return null;
    return readStorageInventoryInTx(tx, accountId, { ...selection, discussion: { id: discussionId, withheldMessageIds: [...withheld] } });
}
