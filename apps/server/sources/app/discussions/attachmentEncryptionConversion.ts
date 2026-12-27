import type { BinaryBlobAccountEncryptionStageV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { AccountEncryptionMigrateDiscussionsDirectiveV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { inTx } from '@/storage/inTx';
import { discardAfterRefusal, discussionAttachmentConversionUploadPrefix } from '@/storage/privateFiles/accountPrivateFileCustody';
import { preparePrivateBinaryConversion, type PreparedPrivateBinaryConversion } from '@/storage/privateFiles/privateBinaryConversion';
import { prepareDiscussionAttachmentWrite, openDiscussionAttachmentBytes, completeDiscussionAttachmentCandidateCustodyInTx,
    discardDiscussionAttachmentCandidate, discussionAttachmentCandidateStorageKey, discussionAttachmentRejectedUploadReuseKey,
    type DiscussionAttachmentRow } from './attachmentService';

export const discussionConversionAttachmentCustody = (row: Omit<DiscussionAttachmentRow, 'messageId'>) =>
    `${discussionAttachmentConversionUploadPrefix}${row.blobId}:${row.encryptionMode}:${row.storedSizeBytes}`;
export type PreparedDiscussionAttachmentConversion = PreparedPrivateBinaryConversion<DiscussionAttachmentRow>;
export type PreparedDiscussionAttachmentConversions = ReadonlyMap<string, PreparedDiscussionAttachmentConversion>;
export const discussionConversionAttachmentKey = (messageId: string, blobId: string) => `${messageId}/${blobId}`;

/** Staging never changes the binding or mode; the signed Account transaction activates it. */
export async function stageDiscussionAttachmentAccountEncryptionConversion(input: Readonly<{
    accountId: string; discussionId: string; messageId: string; blobId: string; content: PrivateBinaryContentInput;
}>): Promise<BinaryBlobAccountEncryptionStageV1> {
    const source = await db.discussionAttachment.findFirst({ where: { blobId: input.blobId, messageId: input.messageId, removedByAccountId: null,
        message: { discussionId: input.discussionId, discussion: { ownerAccountId: input.accountId } } },
        include: { message: { select: { discussion: { select: { encryptionMode: true, ownerAccount: { select: { encryptionMode: true } } } } } } } });
    const targetMode = input.content.t === 'plain' ? 'plain' : 'e2ee';
    if (!source || source.encryptionMode !== source.message.discussion.encryptionMode
        || source.encryptionMode !== source.message.discussion.ownerAccount.encryptionMode || source.encryptionMode === targetMode) {
        throw new Error('Discussion conversion source unavailable');
    }
    const candidate = await prepareDiscussionAttachmentWrite(input);
    try {
        await inTx(async tx => {
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, 'content');
            const current = await tx.discussionAttachment.findFirst({ where: { blobId: input.blobId, messageId: input.messageId, removedByAccountId: null,
                storageKey: source.storageKey, encryptionMode: source.encryptionMode, storedSizeBytes: source.storedSizeBytes,
                message: { discussionId: input.discussionId, discussion: { ownerAccountId: input.accountId, encryptionMode: source.encryptionMode } } } });
            if (fence.status !== 'ready' || fence.account.currentness.encryptionMode !== source.encryptionMode || !current) {
                throw new Error('Discussion conversion source changed');
            }
            await completeDiscussionAttachmentCandidateCustodyInTx(tx, candidate, discussionConversionAttachmentCustody(candidate.row));
        });
    } catch (error) {
        await discardAfterRefusal(() => discardDiscussionAttachmentCandidate(candidate));
        throw error;
    }
    return { t: input.content.t, uploadId: candidate.row.storageKey.split('/').at(-1)!, contentSha256: candidate.contentSha256 };
}

/** Shared byte verification runs before the Account lock, one source/target pair at a time. */
export async function prepareDiscussionAttachmentAccountEncryptionConversions(input: Readonly<{
    accountId: string; directive?: AccountEncryptionMigrateDiscussionsDirectiveV1;
}>): Promise<PreparedDiscussionAttachmentConversions> {
    const result = new Map<string, PreparedDiscussionAttachmentConversion>();
    const entries: Array<Readonly<{
        discussionId: string;
        messageId: string;
        attachment: NonNullable<NonNullable<AccountEncryptionMigrateDiscussionsDirectiveV1['items'][number]['messages'][number]['attachments']>[number]>;
    }>> = [];
    for (const item of input.directive?.items ?? []) {
        for (const message of item.messages) {
            for (const attachment of message.attachments ?? []) {
                entries.push({ discussionId: item.discussionId, messageId: message.id, attachment });
            }
        }
    }
    if (entries.length === 0) return result;

    const uniqueBlobIds = [...new Set(entries.map(entry => entry.attachment.blobId))];
    const sourceByTriple = new Map<string, DiscussionAttachmentRow>();
    const attachmentRowChunks = await Promise.all(
        portableQueryChunks({ values: uniqueBlobIds, bindingsPerValue: 1, fixedBindings: 1 }).map((blobIds) =>
            db.discussionAttachment.findMany({
                where: {
                    blobId: { in: [...blobIds] },
                    removedByAccountId: null,
                    message: { discussion: { ownerAccountId: input.accountId } },
                },
                select: {
                    blobId: true,
                    messageId: true,
                    storageKey: true,
                    encryptionMode: true,
                    storedSizeBytes: true,
                    message: { select: { discussionId: true } },
                },
            }),
        ),
    );
    for (const rows of attachmentRowChunks) {
        for (const row of rows) {
            sourceByTriple.set(
                `${row.message.discussionId}\u0000${row.messageId}\u0000${row.blobId}`,
                {
                    blobId: row.blobId,
                    messageId: row.messageId,
                    storageKey: row.storageKey,
                    encryptionMode: row.encryptionMode,
                    storedSizeBytes: row.storedSizeBytes,
                },
            );
        }
    }

    const candidateStorageKeys = new Set<string>();
    for (const entry of entries) {
        const source = sourceByTriple.get(`${entry.discussionId}\u0000${entry.messageId}\u0000${entry.attachment.blobId}`);
        if (!source) continue;
        const storageKey = discussionAttachmentCandidateStorageKey(entry.attachment.blobId, entry.attachment.content.uploadId);
        if (source.storageKey !== storageKey) candidateStorageKeys.add(storageKey);
    }

    const custodyReuseKeyByPath = new Map<string, string>();
    if (candidateStorageKeys.size > 0) {
        const custodyRowChunks = await Promise.all(
            portableQueryChunks({ values: [...candidateStorageKeys], bindingsPerValue: 1, fixedBindings: 2 }).map((paths) =>
                db.uploadedFile.findMany({
                    where: {
                        accountId: input.accountId,
                        path: { in: [...paths] },
                        reuseKey: { startsWith: discussionAttachmentConversionUploadPrefix },
                    },
                    select: { path: true, reuseKey: true },
                }),
            ),
        );
        for (const custodyRows of custodyRowChunks) {
            for (const row of custodyRows) {
                if (row.reuseKey !== null) custodyReuseKeyByPath.set(row.path, row.reuseKey);
            }
        }
    }

    const conversionCandidates: Array<Readonly<{
        key: string;
        source: DiscussionAttachmentRow;
        target: DiscussionAttachmentRow;
        stage: BinaryBlobAccountEncryptionStageV1;
        expectedContentSha256: string;
    }>> = [];
    for (const { discussionId, messageId, attachment } of entries) {
        const source = sourceByTriple.get(`${discussionId}\u0000${messageId}\u0000${attachment.blobId}`);
        if (!source) continue;
        const storageKey = discussionAttachmentCandidateStorageKey(attachment.blobId, attachment.content.uploadId);
        let target = source;
        if (source.storageKey !== storageKey) {
            const prefix = `${discussionAttachmentConversionUploadPrefix}${attachment.blobId}:`;
            const reuseKey = custodyReuseKeyByPath.get(storageKey);
            if (!reuseKey || !reuseKey.startsWith(prefix)) continue;
            const [mode, size] = reuseKey.slice(prefix.length).split(':');
            if ((mode !== 'plain' && mode !== 'e2ee') || !/^\d+$/.test(size ?? '')) continue;
            target = { ...source, storageKey, encryptionMode: mode, storedSizeBytes: BigInt(size!) };
        }
        conversionCandidates.push({
            key: discussionConversionAttachmentKey(messageId, attachment.blobId),
            source,
            target,
            stage: attachment.content,
            expectedContentSha256: attachment.expectedContentSha256,
        });
    }

    const preparedEntries = await Promise.all(
        conversionCandidates.map(async (candidate) => ({
            key: candidate.key,
            prepared: await preparePrivateBinaryConversion({
                accountId: input.accountId,
                source: candidate.source,
                target: candidate.target,
                stage: candidate.stage,
                expectedContentSha256: candidate.expectedContentSha256,
                open: openDiscussionAttachmentBytes,
            }),
        })),
    );
    for (const { key, prepared } of preparedEntries) {
        if (prepared) result.set(key, prepared);
    }
    return result;
}

/** The existing Account fence serializes cancellation with activation and Account erasure. */
export async function cancelDiscussionAttachmentAccountEncryptionConversion(input: Readonly<{ accountId: string; uploadId: string }>): Promise<void> {
    const candidates = await db.uploadedFile.findMany({
        where: {
            accountId: input.accountId,
            path: { endsWith: `/${input.uploadId}` },
            reuseKey: { startsWith: discussionAttachmentConversionUploadPrefix },
        },
        select: { id: true, path: true, reuseKey: true },
    });
    for (const candidate of candidates) {
        const [blobId, encryptionMode, size] = candidate.reuseKey!.slice(discussionAttachmentConversionUploadPrefix.length).split(':');
        if (!blobId || (encryptionMode !== 'plain' && encryptionMode !== 'e2ee') || !/^\d+$/.test(size ?? '')
            || candidate.path !== discussionAttachmentCandidateStorageKey(blobId, input.uploadId)) continue;
        const prepared = await inTx(async tx => {
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, 'content');
            if (fence.status === 'account_not_found') return null;
            const updated = await tx.uploadedFile.updateMany({
                where: {
                    id: candidate.id,
                    accountId: input.accountId,
                    path: candidate.path,
                    reuseKey: candidate.reuseKey,
                },
                data: { reuseKey: discussionAttachmentRejectedUploadReuseKey(blobId) },
            });
            if (updated.count !== 1) return null;
            return { accountId: input.accountId, row: { blobId, storageKey: candidate.path, encryptionMode, storedSizeBytes: BigInt(size!) } };
        });
        if (prepared) await discardDiscussionAttachmentCandidate(prepared);
    }
}
