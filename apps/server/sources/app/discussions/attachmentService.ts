import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import type { BinaryBlobReferenceV1, BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { DiscussionAttachmentReadRequestV1, DiscussionAttachmentReadInputV1, DiscussionAttachmentReadResponseV1,
    DiscussionAttachmentRemovedV1 } from '@happier-dev/protocol/discussions/attachments';
import type { DiscussionPostRequestV1 } from '@happier-dev/protocol/discussions/api';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { normalizePrivateFileKey } from '@/storage/privateFiles/privateFileKeys';
import { preparePrivateBinaryContent, openPrivateBinaryContent, type PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { writeAccountPrivateFileCandidate, settleAccountPrivateFileUploadInTx, settleAccountPrivateFileUploadsInTx,
    discardAccountPrivateFileCandidate, deleteAccountPrivateFileUploads,
    discussionAttachmentWritingUploadPrefix, discussionAttachmentRejectedUploadPrefix } from '@/storage/privateFiles/accountPrivateFileCustody';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { log } from '@/utils/logging/log';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readDiscussionMessageWithContextInTx } from './queries';
import { isDiscussionCredentialCurrentInTx, prepareDiscussionMutationAccounts } from './access';
import { viewerMayRemoveDiscussionAttachment } from './attachmentRemovalAuthority';
import { markDiscussionReadersChangedInTx } from './changes';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';

export type DiscussionAttachmentRow = Readonly<{
    blobId: string; messageId: string; storageKey: string; encryptionMode: string; storedSizeBytes: bigint;
}>;
export type PreparedDiscussionAttachmentWrite = Readonly<{
    accountId: string; row: Omit<DiscussionAttachmentRow, 'messageId'>;
    sizeBytes: number; contentSha256: string;
}>;
const binaryPath = (blobId: string) => ['storage', 'discussion-attachment', blobId, 'v1'];
export const discussionAttachmentCandidateStorageKey = (blobId: string, uploadId: string) =>
    normalizePrivateFileKey(`discussions/${blobId}/${uploadId}`);
export const discussionAttachmentRejectedUploadReuseKey = (blobId: string) => `${discussionAttachmentRejectedUploadPrefix}${blobId}`;

/** Keep exact private object locators under the storage owner before removing live references. */
export async function retainDiscussionAttachmentUploadsInTx(
    tx: Tx,
    accountId: string,
    attachments: readonly Pick<DiscussionAttachmentRow, 'blobId' | 'storageKey'>[],
) {
    const uploads = attachments.map(({ blobId, storageKey }) => ({
        id: randomUUID(), accountId, path: storageKey, reuseKey: discussionAttachmentRejectedUploadReuseKey(blobId),
    }));
    // Prisma also supplies createdAt and updatedAt for each row.
    for (const data of portableQueryChunks({ values: uploads, bindingsPerValue: 6 })) {
        await tx.uploadedFile.createMany({ data: [...data] });
    }
    return uploads;
}

export async function deleteRetainedDiscussionAttachmentUploads(uploads: Parameters<typeof deleteAccountPrivateFileUploads>[0]): Promise<void> {
    try {
        await deleteAccountPrivateFileUploads(uploads);
    } catch {
        log({ module: 'api', level: 'warn' }, 'Discussion private file cleanup failed; the file is kept for a later attempt');
    }
}

export async function openDiscussionAttachmentBytes(row: Pick<DiscussionAttachmentRow, 'blobId' | 'storageKey' | 'encryptionMode'>): Promise<Uint8Array> {
    return openPrivateBinaryContent(binaryPath(row.blobId), row);
}

/** A unique, Account-captured candidate cannot overwrite any committed message's bytes. */
export async function prepareDiscussionAttachmentWrite(input: Readonly<{
    accountId: string; blobId: string; content: PrivateBinaryContentInput;
}>): Promise<PreparedDiscussionAttachmentWrite> {
    const storageKey = discussionAttachmentCandidateStorageKey(input.blobId, randomUUID());
    const { stored, sizeBytes, contentSha256 } = preparePrivateBinaryContent(binaryPath(input.blobId), input.content);
    const prepared: PreparedDiscussionAttachmentWrite = { accountId: input.accountId,
        row: { blobId: input.blobId, storageKey, encryptionMode: input.content.t === 'plain' ? 'plain' : 'e2ee',
            storedSizeBytes: BigInt(stored.byteLength) },
        sizeBytes, contentSha256 };
    await writeAccountPrivateFileCandidate({ accountId: input.accountId, path: storageKey, bytes: stored,
        writingReuseKey: `${discussionAttachmentWritingUploadPrefix}${input.blobId}`,
        rejectedReuseKey: discussionAttachmentRejectedUploadReuseKey(input.blobId) });
    return prepared;
}

export async function completeDiscussionAttachmentCandidateCustodyInTx(tx: Tx, prepared: Pick<PreparedDiscussionAttachmentWrite, 'accountId' | 'row'>, reuseKey?: string): Promise<void> {
    const settled = await settleAccountPrivateFileUploadInTx(tx, { accountId: prepared.accountId, file: { path: prepared.row.storageKey },
        writingReuseKey: `${discussionAttachmentWritingUploadPrefix}${prepared.row.blobId}`, ...(reuseKey === undefined ? {} : { reuseKey }) });
    if (settled !== 'settled') throw new Error('Discussion upload custody is unavailable');
}

export async function discardDiscussionAttachmentCandidate(prepared: Pick<PreparedDiscussionAttachmentWrite, 'accountId' | 'row'> | undefined): Promise<void> {
    if (!prepared) return;
    // A response-loss retry may retain candidates after the original committed.
    // Only the exact committed locator protects bytes; a shared blob id does not.
    if (await db.discussionAttachment.findFirst({ where: { storageKey: prepared.row.storageKey }, select: { blobId: true } })) return;
    await discardAccountPrivateFileCandidate({ accountId: prepared.accountId, path: prepared.row.storageKey,
        writingReuseKey: `${discussionAttachmentWritingUploadPrefix}${prepared.row.blobId}`,
        rejectedReuseKey: discussionAttachmentRejectedUploadReuseKey(prepared.row.blobId) });
}

export async function cleanupRejectedDiscussionAttachmentUploads(accountId: string): Promise<void> {
    const candidates = await db.uploadedFile.findMany({
        where: { accountId, reuseKey: { startsWith: discussionAttachmentRejectedUploadPrefix } },
        select: { id: true, path: true, reuseKey: true },
    });
    await deleteRetainedDiscussionAttachmentUploads(candidates.map(candidate => ({
        id: candidate.id, accountId, path: candidate.path, reuseKey: candidate.reuseKey,
    })));
}

/** The message writer owns admission and calls this before allocating any sequence. */
export async function admitDiscussionAttachmentsInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string; mode: 'plain' | 'e2ee'; request: DiscussionPostRequestV1;
    plainReferences: readonly BinaryBlobReferenceV1[] | null;
    prepared?: readonly PreparedDiscussionAttachmentWrite[]; existingMessageId?: string;
}>): Promise<boolean> {
    const bindings = input.request.attachments ?? [];
    const bindingIds = new Set(bindings.map(binding => binding.blobId));
    const expectedKind = input.mode === 'plain' ? 'plain' : 'encrypted';
    if (bindings.some(binding => binding.t !== expectedKind)) return false;
    if (input.existingMessageId) {
        const retained = await tx.discussionAttachment.findMany({ where: { messageId: input.existingMessageId },
            select: { blobId: true, encryptionMode: true, removedByAccountId: true } });
        return retained.length === bindings.length && retained.every(row =>
            (row.removedByAccountId !== null || row.encryptionMode === input.mode) && bindingIds.has(row.blobId));
    }
    const prepared = input.prepared ?? [];
    const byBlobId = new Map(prepared.map(item => [item.row.blobId, item]));
    if (prepared.length !== bindings.length || byBlobId.size !== prepared.length || bindingIds.size !== bindings.length) return false;
    if (input.plainReferences !== null) {
        const references = input.plainReferences;
        if (new Set(references.map(reference => reference.blobId)).size !== bindings.length) return false;
        for (const reference of references) {
            const candidate = byBlobId.get(reference.blobId);
            if (!candidate || reference.sizeBytes !== candidate.sizeBytes || reference.sha256 !== candidate.contentSha256) return false;
        }
    }
    const candidates: PreparedDiscussionAttachmentWrite[] = [];
    for (const binding of bindings) {
        const candidate = byBlobId.get(binding.blobId);
        if (!candidate || candidate.accountId !== input.ownerAccountId || candidate.row.encryptionMode !== input.mode) return false;
        candidates.push(candidate);
    }
    if (candidates.length === 0) return true;

    for (const blobIds of portableQueryChunks({ values: candidates.map(candidate => candidate.row.blobId), bindingsPerValue: 1 })) {
        const existing = await tx.discussionAttachment.findMany({
            where: { blobId: { in: [...blobIds] } },
            select: { blobId: true },
        });
        if (existing.length > 0) return false;
    }

    const reuseKeyByPath = new Map<string, string | null>();
    for (const paths of portableQueryChunks({ values: candidates.map(candidate => candidate.row.storageKey), bindingsPerValue: 1, fixedBindings: 1 })) {
        const uploaded = await tx.uploadedFile.findMany({
            where: { accountId: input.ownerAccountId, path: { in: [...paths] } },
            select: { path: true, reuseKey: true },
        });
        for (const row of uploaded) reuseKeyByPath.set(row.path, row.reuseKey);
    }
    for (const candidate of candidates) {
        if (reuseKeyByPath.get(candidate.row.storageKey) !== `${discussionAttachmentWritingUploadPrefix}${candidate.row.blobId}`) {
            return false;
        }
    }
    return true;
}

/** Bind and settle custody in the existing post/create transaction, never in a second writer. */
export async function bindDiscussionAttachmentsInTx(tx: Tx, messageId: string, prepared: readonly PreparedDiscussionAttachmentWrite[] = []): Promise<void> {
    if (prepared.length === 0) return;
    await tx.discussionAttachment.createMany({
        data: prepared.map(candidate => ({ ...candidate.row, messageId })),
    });
    const byAccount = new Map<string, Array<Readonly<{ path: string; writingReuseKey: string }>>>();
    for (const candidate of prepared) {
        const files = byAccount.get(candidate.accountId) ?? [];
        files.push({
            path: candidate.row.storageKey,
            writingReuseKey: `${discussionAttachmentWritingUploadPrefix}${candidate.row.blobId}`,
        });
        byAccount.set(candidate.accountId, files);
    }
    for (const [accountId, files] of byAccount) {
        const settled = await settleAccountPrivateFileUploadsInTx(tx, { accountId, files });
        if (settled !== 'settled') throw new Error('Discussion upload custody is unavailable');
    }
}

type Reader = DiscussionAttachmentReadInputV1 & Readonly<{ actorAccountId: string; authentication: SessionAccessAuthentication }>;
async function captureAttachmentInTx(tx: Tx, input: Reader) {
    const read = await readDiscussionMessageWithContextInTx(tx, { ...input, recipientEnvelopeUse: 'ordinary_read' });
    if (!read.ok) return read;
    const { message, context } = read.value;
    if (!message || input.throughSeq !== undefined && message.seq > input.throughSeq) return discussionFailure('discussion_not_found');
    if (!context.keyReadiness) return discussionFailure('discussion_content_unavailable');
    const row = await tx.discussionAttachment.findFirst({ where: { blobId: input.blobId, messageId: input.messageId,
        message: { discussionId: input.discussionId } } });
    if (!row) return discussionFailure('discussion_not_found');
    if (row.removedByAccountId !== null) return discussionSuccess({ removed: { blobId: row.blobId, removedByAccountId: row.removedByAccountId } });
    if (row.encryptionMode !== context.storageMode) return discussionFailure('discussion_encryption_mode_mismatch');
    return discussionSuccess({ row, mode: context.storageMode, dataEncryptionKey: context.dataEncryptionKey, ownerAccountId: context.ownerAccountId });
}

/** Capture authorized message, mode, key and immutable locator before slow private IO. */
export async function readDiscussionAttachment(input: Reader): Promise<DiscussionResult<DiscussionAttachmentReadResponseV1>> {
    return captureReadSnapshot({ capture: tx => captureAttachmentInTx(tx, input), materialize: async (captured): Promise<DiscussionResult<DiscussionAttachmentReadResponseV1>> => {
        if (!captured.ok) return captured;
        if ('removed' in captured.value) return discussionSuccess(captured.value.removed);
        try {
            const bytes = privacyKit.encodeBase64(await openDiscussionAttachmentBytes(captured.value.row));
            const content: BinaryBlobStoredContentV1 = captured.value.mode === 'plain' ? { t: 'plain', v: bytes } : { t: 'encrypted', c: bytes };
            return discussionSuccess({ blobId: input.blobId, content });
        } catch { return discussionFailure('discussion_content_unavailable'); }
    } });
}

/** The author and the Discussion's storage owner can withdraw the attachment; private cleanup can be retried. */
export async function removeDiscussionAttachment(input: DiscussionAttachmentReadRequestV1 &
    Readonly<{ actorAccountId: string; authentication: SessionAccessAuthentication }>): Promise<DiscussionResult<DiscussionAttachmentRemovedV1>> {
    const { actorAccountId, authentication, discussionId, messageId, blobId } = input;
    const result = await inTx(async tx => {
        if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: actorAccountId, authentication })) {
            return discussionFailure('discussion_manage_denied');
        }
        const row = await tx.discussionAttachment.findFirst({ where: { blobId, messageId, message: { discussionId } },
            select: { storageKey: true, removedByAccountId: true,
                message: { select: { seq: true, authorAccountId: true, discussion: { select: { ownerAccountId: true } } } },
            },
        });
        if (!row || !viewerMayRemoveDiscussionAttachment(actorAccountId, row.message.authorAccountId, row.message.discussion.ownerAccountId)) {
            return discussionFailure('discussion_manage_denied');
        }
        const accountId = row.message.discussion.ownerAccountId;
        let custody: Parameters<typeof deleteAccountPrivateFileUploads>[0];
        if (row.removedByAccountId === null) {
            custody = await retainDiscussionAttachmentUploadsInTx(tx, accountId, [{ blobId, storageKey: row.storageKey }]);
            await tx.discussionAttachment.update({ where: { blobId },
                data: { removedByAccountId: actorAccountId, storedSizeBytes: 0 } });
            await markDiscussionReadersChangedInTx({ tx, discussionId, messageSeq: row.message.seq });
        } else {
            custody = await tx.uploadedFile.findMany({
                where: { accountId, path: row.storageKey, reuseKey: discussionAttachmentRejectedUploadReuseKey(blobId) },
                select: { id: true, accountId: true, path: true, reuseKey: true },
            });
        }
        return discussionSuccess({ removed: { blobId, removedByAccountId: row.removedByAccountId ?? actorAccountId }, custody });
    }, { prepare: () => prepareDiscussionMutationAccounts(input) });
    if (!result.ok) return result;
    await deleteRetainedDiscussionAttachmentUploads(result.value.custody);
    return discussionSuccess(result.value.removed);
}
