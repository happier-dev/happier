import type { SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hexToBytes } from '@noble/hashes/utils.js';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { hashBinaryContent } from '@/sync/encryption/binaryContent';
import { HomePictureUploadIdsV1Schema, readBoundHomePictureUploadId } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerFetch } from '@/sync/http/client';
import { openLocalUploadSourceReader } from '@/sync/runtime/files/localUploadSourceReader';

type PictureTarget = Readonly<{ sessionId: string } | { creationKey: string }>;

/** Exact local sources for one Action attempt. An uncertain submission reuses its staged IDs. */
export type HomeSessionPictureSubmission = {
    readonly drafts: readonly AttachmentDraft[];
    uploadIds?: readonly string[];
    onUploadIdsChanged?: (uploadIds: readonly string[] | undefined) => void | Promise<void>;
    /** The exact authored request handed to Home, including the staged picture IDs. */
    onSendPrepared?: (input: SessionMessageSendAuthoredInput) => void | Promise<void>;
    readonly retainedSendInput?: SessionMessageSendAuthoredInput;
};

function refusePicture(errorCode: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false });
}

const endpoint = '/v1/session-input-pictures';

export function isHomeSessionPictureUploadRequest(url: URL, method: string, sessionId: string): boolean {
    if (url.searchParams.get('sessionId') !== sessionId || url.searchParams.has('creationKey')) return false;
    if (method === 'POST') return url.pathname === endpoint;
    if (method !== 'DELETE' || !url.pathname.startsWith(`${endpoint}/`)) return false;
    const uploadId = url.pathname.slice(endpoint.length + 1);
    return uploadId.length > 0 && !uploadId.includes('/');
}

export function createHomeSessionPictureUpload(request: ServerFetch, target: PictureTarget, signal?: AbortSignal) {
    const query = new URLSearchParams(target).toString();
    const discard = async (uploadIds: readonly string[]) => {
        await Promise.allSettled(uploadIds.map(uploadId => request(`${endpoint}/${encodeURIComponent(uploadId)}?${query}`,
            { method: 'DELETE' }, { includeAuth: true, retry: 'none' })));
    };
    return {
        discard,
        async stage(drafts: readonly AttachmentDraft[]): Promise<readonly string[]> {
            const uploadIds: string[] = [];
            const uploadAttemptId = 'creationKey' in target ? randomUUID() : null;
            try {
                for (const draft of drafts) {
                    signal?.throwIfAborted();
                    if (draft.source.kind === 'folder' || draft.errorCode === 'attachment_source_missing') {
                        refusePicture('session_input_picture_invalid');
                    }
                    const reader = await openLocalUploadSourceReader(draft.source);
                    try {
                        const { sizeBytes } = reader;
                        if (!sizeBytes) refusePicture('session_input_picture_invalid');
                        const bytes = await reader.readBytes(0, sizeBytes);
                        signal?.throwIfAborted();
                        const stageQuery = uploadAttemptId
                            ? new URLSearchParams({
                                ...target, uploadAttemptId, ...(uploadIds.length === 0 ? { beginAttempt: 'true' } : {}),
                            }).toString()
                            : query;
                        const response = await request(`${endpoint}?${stageQuery}`, {
                            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
                            body: new Uint8Array(bytes).buffer, signal,
                        }, { includeAuth: true, retry: 'none' });
                        const body: unknown = await response.json().catch(() => undefined);
                        if (!response.ok) {
                            refusePicture(body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
                                ? body.error : 'session_input_picture_invalid');
                        }
                        const parsed = HomePictureUploadIdsV1Schema.safeParse([
                            body && typeof body === 'object' && 'uploadId' in body ? body.uploadId : undefined,
                        ]);
                        if (!parsed.success) refusePicture('session_input_picture_invalid');
                        uploadIds.push(...parsed.data);
                        const binding = readBoundHomePictureUploadId(parsed.data[0]!);
                        if (binding && (binding.size !== bytes.byteLength || binding.sha256 !== encodeBase64(hexToBytes(hashBinaryContent(bytes)), 'base64url'))) {
                            refusePicture('session_input_picture_invalid');
                        }
                    } finally {
                        await reader.close();
                    }
                }
            } catch (error) {
                await discard(uploadIds);
                throw error;
            }
            return uploadIds;
        },
    };
}
