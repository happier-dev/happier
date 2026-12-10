import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { StoredAttachmentPayloadV1Schema,
    type StoredAttachmentPayloadV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPayloadV1';
import { AttachmentNameV1Schema, normalizeAttachmentRelativePathV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPathV1';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { AttachmentsUploadFileSource, AttachmentUploadSource } from './attachmentsUploadFileSource';
import { describeAttachmentUploadFileSource } from './attachmentsUploadFileSource';
import { openLocalUploadSourceReader } from '@/sync/runtime/files/localUploadSourceReader';
import { hashBinaryContent } from '@/sync/encryption/binaryContent';
import { randomUUID } from '@/platform/randomUUID';
import { HappyError } from '@/utils/errors/errors';

export type PreparedAttachmentSource = Readonly<{ reference: BinaryBlobReferenceV1; source: AttachmentsUploadFileSource }>;
export type PreparedAttachmentPayloads = Readonly<{
    attachments: readonly StoredAttachmentPayloadV1[];
    sources: readonly PreparedAttachmentSource[];
}>;

const ATTACHMENT_PREPARE_CONCURRENCY = 4;

async function mapBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    let firstError: unknown;
    let failed = false;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(
        Array.from({ length: workerCount }, async () => {
            for (;;) {
                if (failed) return;
                const index = nextIndex;
                nextIndex += 1;
                if (index >= items.length) return;
                try {
                    results[index] = await worker(items[index]!, index);
                } catch (error) {
                    if (!failed) {
                        failed = true;
                        firstError = error;
                    }
                    return;
                }
            }
        }),
    );
    if (failed) throw firstError;
    return results;
}

/** Captures environment sources under the existing tray identity, without uploading. */
export async function prepareAttachmentPayloads(input: Readonly<{
    drafts: readonly Readonly<{ id: string; source: AttachmentUploadSource }>[];
    maxFileBytes: number;
    previous?: readonly StoredAttachmentPayloadV1[];
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>): Promise<PreparedAttachmentPayloads> {
    const assertCurrent = () => {
        if (input.signal?.aborted || input.isCurrent?.() === false) throw new HappyError('Attachment preparation canceled', false, { code: 'canceled' });
    };
    assertCurrent();

    // Validate paths & prepare task descriptors up front in deterministic order, then overlap IO/hashing with bounded concurrency.
    type FileTask = Readonly<{
        draftId: string;
        isFolder: boolean;
        file: AttachmentsUploadFileSource;
        retained?: BinaryBlobReferenceV1;
    }>;
    type DraftPlan = Readonly<{
        draftId: string;
        name: string;
        previous?: StoredAttachmentPayloadV1;
        kind: 'file' | 'folder';
        taskOffset: number;
        entries?: readonly Readonly<{ relativePath: string }>[];
        directories?: readonly string[];
    }>;

    const tasks: FileTask[] = [];
    const plans: DraftPlan[] = [];
    for (const draft of input.drafts) {
        const retainedPayload = input.previous?.find(attachment => attachment.id === draft.id);
        const previous = retainedPayload === undefined ? undefined : StoredAttachmentPayloadV1Schema.parse(retainedPayload);
        const source = draft.source;
        const name = AttachmentNameV1Schema.parse((source.kind === 'folder' ? source.name : describeAttachmentUploadFileSource(source).name).normalize('NFC'));
        const taskOffset = tasks.length;
        if (source.kind === 'folder') {
            const entries: Array<Readonly<{ relativePath: string }>> = [];
            for (const entry of source.entries) {
                const relativePath = normalizeAttachmentRelativePathV1(entry.relativePath);
                if (!relativePath) throw new HappyError('Invalid attachment relative path', false, { code: 'attachment_source_unavailable' });
                const retained = previous?.kind === 'folder' ? previous.entries.find(value => value.relativePath === relativePath)?.file : undefined;
                entries.push({ relativePath });
                tasks.push({ draftId: draft.id, isFolder: true, file: entry.source, retained });
            }
            const directories = (source.directories ?? []).map(path => {
                const normalized = normalizeAttachmentRelativePathV1(path);
                if (!normalized) throw new HappyError('Invalid attachment directory path', false, { code: 'attachment_source_unavailable' });
                return normalized;
            });
            plans.push({ draftId: draft.id, name, previous, kind: 'folder', taskOffset, entries, directories });
        } else {
            tasks.push({ draftId: draft.id, isFolder: false, file: source, retained: previous?.kind === 'file' ? previous.file : undefined });
            plans.push({ draftId: draft.id, name, previous, kind: 'file', taskOffset });
        }
    }

    const preparedFiles = await mapBounded(tasks, ATTACHMENT_PREPARE_CONCURRENCY, async (task): Promise<PreparedAttachmentSource> => {
        const bytes = await readAttachmentFileBytes(task.file, { maxFileBytes: input.maxFileBytes, assertCurrent });
        const mime = describeAttachmentUploadFileSource(task.file).mimeType;
        const reference: BinaryBlobReferenceV1 = {
            blobId: task.retained?.blobId ?? (task.isFolder ? randomUUID() : task.draftId),
            mime: mime || 'application/octet-stream',
            sizeBytes: bytes.byteLength,
            sha256: hashBinaryContent(bytes),
        };
        if (task.retained && !sameStrictJsonValue(reference, task.retained, { omitUndefinedObjectMembers: true })) {
            throw new HappyError('Attachment source changed', false, { code: 'attachment_source_changed' });
        }
        return { reference, source: task.file };
    });

    const attachments: StoredAttachmentPayloadV1[] = [];
    for (const plan of plans) {
        let attachment: StoredAttachmentPayloadV1;
        if (plan.kind === 'folder') {
            attachment = StoredAttachmentPayloadV1Schema.parse({
                kind: 'folder',
                id: plan.draftId,
                name: plan.name,
                entries: plan.entries!.map((entry, idx) => ({
                    relativePath: entry.relativePath,
                    file: preparedFiles[plan.taskOffset + idx]!.reference,
                })),
                directories: plan.directories!,
            });
        } else {
            attachment = StoredAttachmentPayloadV1Schema.parse({
                kind: 'file',
                id: plan.draftId,
                name: plan.name,
                file: preparedFiles[plan.taskOffset]!.reference,
            });
        }
        if (plan.previous && !sameStrictJsonValue(attachment, plan.previous, { omitUndefinedObjectMembers: true })) {
            throw new HappyError('Attachment source changed', false, { code: 'attachment_source_changed' });
        }
        attachments.push(attachment);
    }
    assertCurrent();
    return { attachments, sources: preparedFiles };
}

/** The platform file reader owns web/native/memory IO; no Machine is needed. */
export async function readAttachmentFileBytes(source: AttachmentsUploadFileSource,
    options: Readonly<{ maxFileBytes?: number; assertCurrent?: () => void }> = {}): Promise<Uint8Array> {
    options.assertCurrent?.();
    const reader = await openLocalUploadSourceReader(source);
    try {
        options.assertCurrent?.();
        const size = reader.sizeBytes;
        if (size === null || !Number.isSafeInteger(size) || size < 0) throw new HappyError('Attachment size is unavailable', false, { code: 'attachment_source_unavailable' });
        if (options.maxFileBytes !== undefined && size > options.maxFileBytes) throw new HappyError('Attachment exceeds selected size limit', false, { code: 'attachment_too_large' });
        const bytes = await reader.readBytes(0, size);
        options.assertCurrent?.();
        if (bytes.byteLength !== size) throw new HappyError('Attachment source was interrupted', false, { code: 'attachment_source_unavailable' });
        return bytes;
    } finally { await reader.close(); }
}
