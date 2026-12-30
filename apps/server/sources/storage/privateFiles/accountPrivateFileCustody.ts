import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { assertPrivateStorageAvailable, deletePrivateFile, writePrivateFile } from '@/storage/blob/files';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { log, warn } from '@/utils/logging/log';
import type { PrivateFileWrite } from './privateFiles';

// Existing Artifact prefix bytes are retained: they already identify physical
// UploadedFile custody independently of an Artifact's content/encryption mode.
export const artifactBlobWritingUploadPrefix = 'artifact-blob-writing-v1:';
export const artifactBlobRejectedUploadPrefix = 'artifact-blob-rejected-v1:';
export const artifactBlobConversionUploadPrefix = 'artifact-blob-conversion-v1:';
export const discussionAttachmentWritingUploadPrefix = 'discussion-attachment-writing-v1:';
export const discussionAttachmentRejectedUploadPrefix = 'discussion-attachment-rejected-v1:';
export const discussionAttachmentConversionUploadPrefix = 'discussion-attachment-conversion-v1:';
export const publicProfilePictureWritingReuseKey = 'public-profile-picture-writing-v1:';
export const publicProfilePictureRejectedReuseKey = 'public-profile-picture-rejected-v1:';
export const publicProfilePictureAppliedReuseKey = 'public-profile-picture-applied-v1:';

export const homeSessionInputPictureUploadPrefix = 'home-session-input-picture-v1:';

export const workflowRunFileUploadPrefix = 'workflow-run-file-v1:';

const privatePrefixes = [workflowRunFileUploadPrefix, homeSessionInputPictureUploadPrefix, artifactBlobWritingUploadPrefix, discussionAttachmentWritingUploadPrefix,
    publicProfilePictureWritingReuseKey, artifactBlobRejectedUploadPrefix, artifactBlobConversionUploadPrefix,
    discussionAttachmentRejectedUploadPrefix, discussionAttachmentConversionUploadPrefix,
    publicProfilePictureRejectedReuseKey, publicProfilePictureAppliedReuseKey];

/** Physical erasure routing has one owner; domain envelopes never choose a file backend. */
export function isAccountPrivateFileUpload(row: Readonly<{ reuseKey: string | null }>): boolean {
    const reuseKey = row.reuseKey;
    return reuseKey !== null && privatePrefixes.some(prefix => reuseKey.startsWith(prefix));
}

async function readActiveAccountPrivateFileUploadModeInTx(tx: Tx, accountId: string): Promise<'plain' | 'e2ee' | null> {
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
    if (fence.status !== 'ready') return null;
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { status: true } });
    return account?.status === 'active' ? fence.account.currentness.encryptionMode : null;
}

export async function isAccountPrivateFileUploadActiveInTx(tx: Tx, accountId: string): Promise<boolean> {
    return await readActiveAccountPrivateFileUploadModeInTx(tx, accountId) !== null;
}

/** Capture the exact private locator before IO, under the existing Account fence. */
export async function captureAccountPrivateFileUploadInTx(tx: Tx, input: Readonly<{
    accountId: string; path: string; reuseKey: string;
    id?: string;
    requirePlainAccount?: true;
    metadata?: Readonly<{ width?: number; height?: number; thumbhash?: string; storedSizeBytes?: bigint }>;
}>): Promise<Readonly<{ id: string }> | null> {
    const mode = await readActiveAccountPrivateFileUploadModeInTx(tx, input.accountId);
    if (mode === null) return null;
    if (input.requirePlainAccount && mode !== 'plain') throw new PrivateUploadAccountModeMismatchError();
    return await tx.uploadedFile.create({ data: { accountId: input.accountId, path: input.path,
        reuseKey: input.reuseKey, ...(input.id === undefined ? {} : { id: input.id }), ...input.metadata }, select: { id: true } });
}

/** Domain owners settle writing custody atomically with their own authoritative binding. */
export async function settleAccountPrivateFileUploadInTx(tx: Tx, input: Readonly<{
    accountId: string; file: Readonly<{ path: string }> | Readonly<{ id: string }>;
    writingReuseKey: string; reuseKey?: string;
}>): Promise<'settled' | 'account_unavailable' | 'custody_unavailable'> {
    if (!await isAccountPrivateFileUploadActiveInTx(tx, input.accountId)) return 'account_unavailable';
    const where = { accountId: input.accountId, ...input.file, reuseKey: input.writingReuseKey };
    const settled = input.reuseKey === undefined
        ? await tx.uploadedFile.deleteMany({ where })
        : await tx.uploadedFile.updateMany({ where, data: { reuseKey: input.reuseKey } });
    return settled.count === 1 ? 'settled' : 'custody_unavailable';
}

/** Batch-settle multiple writing-custody rows for one Account atomically with admission. */
export async function settleAccountPrivateFileUploadsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    files: readonly Readonly<{ path: string; writingReuseKey: string }>[];
}>): Promise<'settled' | 'account_unavailable' | 'custody_unavailable'> {
    if (input.files.length === 0) return 'settled';
    if (!await isAccountPrivateFileUploadActiveInTx(tx, input.accountId)) return 'account_unavailable';
    if (new Set(input.files.map(file => file.path)).size !== input.files.length) return 'custody_unavailable';
    let settled = 0;
    for (const files of portableQueryChunks({ values: input.files, bindingsPerValue: 3, fixedBindings: 1 })) {
        const deleted = await tx.uploadedFile.deleteMany({
            where: {
                accountId: input.accountId,
                path: { in: files.map(file => file.path) },
                OR: files.map(file => ({ path: file.path, reuseKey: file.writingReuseKey })),
            },
        });
        settled += deleted.count;
    }
    return settled === input.files.length ? 'settled' : 'custody_unavailable';
}

/** Failed physical deletion leaves its exact Account-owned locator available for retry. */
export async function deleteAccountPrivateFileUpload(input: Readonly<{
    accountId: string; id: string; path: string; reuseKey?: string | null;
}>): Promise<void> {
    await deletePrivateFile(input.path);
    await db.uploadedFile.deleteMany({ where: input });
}

const PRIVATE_FILE_DELETE_CONCURRENCY = 8;

/** Delete rejected upload custody rows in one bounded-parallel wave while retaining failed locators. */
export async function deleteAccountPrivateFileUploads(
    uploads: readonly Readonly<{ accountId: string; id: string; path: string; reuseKey?: string | null }>[],
    concurrency = PRIVATE_FILE_DELETE_CONCURRENCY,
): Promise<void> {
    if (uploads.length === 0) return;
    let nextIndex = 0;
    let firstError: unknown;
    let hasError = false;
    const deleted: Array<Readonly<{ accountId: string; id: string; path: string; reuseKey?: string | null }>> = [];
    const workerCount = Math.min(concurrency, uploads.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= uploads.length) return;
            const upload = uploads[index]!;
            try {
                await deletePrivateFile(upload.path);
                deleted.push(upload);
            } catch (error) {
                if (!hasError) {
                    hasError = true;
                    firstError = error;
                }
            }
        }
    }));
    if (deleted.length > 0) {
        const byAccount = new Map<string, Array<Readonly<{ id: string; path: string; reuseKey?: string | null }>>>();
        for (const item of deleted) {
            let group = byAccount.get(item.accountId);
            if (!group) {
                group = [];
                byAccount.set(item.accountId, group);
            }
            group.push({ id: item.id, path: item.path, ...(item.reuseKey === undefined ? {} : { reuseKey: item.reuseKey }) });
        }
        if (byAccount.size > 1) {
            for (const chunk of portableQueryChunks({ values: deleted, bindingsPerValue: 5 })) {
                await db.uploadedFile.deleteMany({
                    where: {
                        id: { in: chunk.map(item => item.id) },
                        OR: chunk.map(item => ({
                            accountId: item.accountId,
                            id: item.id,
                            path: item.path,
                            ...(item.reuseKey === undefined ? {} : { reuseKey: item.reuseKey }),
                        })),
                    },
                });
            }
        } else {
            for (const [accountId, items] of byAccount) {
                for (const chunk of portableQueryChunks({ values: items, bindingsPerValue: 4, fixedBindings: 1 })) {
                    await db.uploadedFile.deleteMany({
                        where: {
                            accountId,
                            id: { in: chunk.map(item => item.id) },
                            OR: chunk.map(item => ({
                                id: item.id,
                                path: item.path,
                                ...(item.reuseKey === undefined ? {} : { reuseKey: item.reuseKey }),
                            })),
                        },
                    });
                }
            }
        }
    }
    if (hasError) throw firstError;
}

/**
 * Delete a candidate that no row records any more.
 * Every candidate has a random name of its own, so this can never be another entry's file.
 */
export async function deleteUnrecordedPrivateFile(path: string): Promise<void> {
    try { await deletePrivateFile(path); }
    catch (error) {
        warn({ module: 'private-files', path, ...readUnexpectedActionErrorDiagnosticV1(error) },
            'An upload outlived its custody and its file could not be deleted. Delete this private file by hand.');
        throw error;
    }
}

/**
 * Mark the candidate rejected before its file is deleted, so a failed deletion can be retried. Only a candidate that is
 * still being written, or was rejected already, is deleted: once settled, its file belongs to saved content, also when
 * the writer never got the answer.
 */
export async function discardAccountPrivateFileCandidate(input: Readonly<{
    accountId: string; path: string; writingReuseKey: string; rejectedReuseKey: string;
    /** The caller keeps a custody row after successful settlement. */
    deleteIfUnrecorded?: true;
}>): Promise<void> {
    const { accountId, path, writingReuseKey, rejectedReuseKey } = input;
    const claimed = await db.uploadedFile.updateMany({
        where: { accountId, path, reuseKey: { in: [writingReuseKey, rejectedReuseKey] } },
        data: { reuseKey: rejectedReuseKey },
    });
    if (claimed.count === 0) {
        const retained = input.deleteIfUnrecorded
            ? await db.uploadedFile.findUnique({ where: { accountId_path: { accountId, path } }, select: { id: true } })
            // Some callers remove custody when their saved content starts owning the file.
            : await db.account.findUnique({ where: { id: accountId }, select: { id: true } });
        if (!retained) await deleteUnrecordedPrivateFile(path);
        return;
    }
    await deletePrivateFile(path);
    await db.uploadedFile.deleteMany({ where: { accountId, path, reuseKey: rejectedReuseKey } });
}

/** Discard after a refusal that is already the result: cleanup custody retries the file, so a failure here is only logged. */
export async function discardAfterRefusal(discard: () => Promise<void>): Promise<void> {
    try { await discard(); }
    catch (error) {
        log({ module: 'private-files', level: 'warn', errorName: error instanceof Error ? error.name : undefined },
            'A refused upload stays in cleanup custody');
    }
}

export class PrivateUploadAccountUnavailableError extends Error {
    constructor() {
        super('Private upload Account is unavailable');
        this.name = 'PrivateUploadAccountUnavailableError';
    }
}

export class PrivateUploadAccountModeMismatchError extends Error {
    constructor() {
        super('This private upload requires a plaintext Account');
        this.name = 'PrivateUploadAccountModeMismatchError';
    }
}

/** Capture before external IO; a failed write retains exact private cleanup custody. */
export async function writeAccountPrivateFileCandidate(input: Readonly<{
    accountId: string; path: string; writingReuseKey: string; rejectedReuseKey: string; bytes: PrivateFileWrite;
    id?: string;
    storedSizeBytes?: bigint;
    requirePlainAccount?: true;
    deleteIfUnrecorded?: true;
}>): Promise<Readonly<{ id: string }>> {
    // Plain-only uploads settle the Account policy before touching the blob backend.
    if (!input.requirePlainAccount) await assertPrivateStorageAvailable();
    const captured = await inTx(tx => captureAccountPrivateFileUploadInTx(tx, {
        accountId: input.accountId, path: input.path, reuseKey: input.writingReuseKey, id: input.id,
        requirePlainAccount: input.requirePlainAccount,
        ...(input.storedSizeBytes === undefined ? {} : { metadata: { storedSizeBytes: input.storedSizeBytes } }),
    }));
    if (!captured) throw new PrivateUploadAccountUnavailableError();
    try { await writePrivateFile(input.path, input.bytes); }
    catch (error) {
        await discardAfterRefusal(() => discardAccountPrivateFileCandidate(input));
        throw error;
    }
    return captured;
}
