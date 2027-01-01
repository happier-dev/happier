import type { DiscussionSessionKeyV1 } from '@happier-dev/protocol/discussions/participants';

import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import type { Tx } from '@/storage/inTx';
import { readSessionProjectSelectionInTx } from './sessionSecretGrants';

/**
 * Keeps an encrypted Discussion's key for a Session on another person's computer, sealed by the Session's own person.
 * False when that isn't the computer the Session runs on now.
 */
export async function setSessionDiscussionGrantInTx(tx: Tx, input: Readonly<{
    accountId: string; sessionId: string; discussionId: string; key: DiscussionSessionKeyV1;
}>): Promise<boolean> {
    const { accountId, sessionId, discussionId, key: { machineId, installationId, sealedContent } } = input;
    const current = await readSessionProjectSelectionInTx(tx, { accountId, sessionId });
    if (current?.machineId !== machineId || current.installationId !== installationId) return false;
    const subjectKey = machineSecretGrantStorageKey({ v: 1, kind: 'session', sessionId, machineId, installationId,
        credential: { kind: 'discussion', discussionId } });
    const content = { name: discussionId, contentEnvelope: sealedContent };
    await tx.machineSecretGrant.upsert({ where: { subjectKey },
        create: { subjectKey, kind: 'session', sessionId, machineId, installationId, ...content }, update: content, select: { subjectKey: true } });
    return true;
}

/** The person's Sessions that got this Discussion's key with their invitation. */
export async function listSessionsWithDiscussionGrantInTx(tx: Tx, input: Readonly<{
    accountId: string; discussionId: string; sessionIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    if (input.sessionIds.length === 0) return new Set();
    const rows = await tx.machineSecretGrant.findMany({ where: { kind: 'session', name: input.discussionId,
        sessionId: { in: [...input.sessionIds] }, session: { accountId: input.accountId } }, select: { sessionId: true } });
    return new Set(rows.flatMap(({ sessionId }) => sessionId === null ? [] : [sessionId]));
}

/** A Session that leaves the Discussion leaves its key too. */
export async function deleteSessionDiscussionGrantInTx(tx: Tx, input: Readonly<{ sessionId: string; discussionId: string }>): Promise<void> {
    await tx.machineSecretGrant.deleteMany({ where: { kind: 'session', sessionId: input.sessionId, name: input.discussionId } });
}
