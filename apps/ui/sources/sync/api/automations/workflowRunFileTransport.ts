import { BinaryBlobAccountEncryptionStageV1Schema } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { StageWorkflowRunFilmConversionV1, WorkflowRunFileConversionSourceV1 } from '@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1';
import type { WorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
    bindWorkflowRunFileHttpPathV1, WORKFLOW_RUN_FILE_CANCEL_CONVERSION_HTTP_PATH,
    WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH,
    WORKFLOW_RUN_FILM_CONTENT_TYPE_V1,
} from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { iterateBinaryUploadFrameV1 } from '@happier-dev/transfers';
import { createBinaryContentEncryption, hashBinaryContent, openBinaryBytes, sealBinaryBytes } from '@/sync/encryption/binaryContent';
import type { ServerFetch } from '@/sync/http/client';
import { createBinaryUploadBody } from '@/sync/runtime/files/binaryUploadBody';
import { HappyError } from '@/utils/errors/errors';

async function requireRunFileResponse(response: Response): Promise<void> {
    if (response.ok) return;
    const payload: unknown = await response.json().catch(() => null);
    const code = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error : 'content_unavailable';
    throw new HappyError(code, false, { code, status: response.status, requestId: response.headers.get('x-request-id') ?? undefined });
}

/** The stored bytes of one Run file, and what they hold once opened with the Run's mode and key. */
export async function downloadWorkflowRunFile(input: Readonly<{
    request: ServerFetch;
    assertCurrent: () => void;
    signal?: AbortSignal;
    runId: string;
    source: WorkflowRunDataKeyV1;
}> & WorkflowRunFileConversionSourceV1): Promise<Readonly<{ stored: Uint8Array; bytes: Uint8Array }>> {
    const { assertCurrent, reference, request, runId, signal, source } = input;
    const path = bindWorkflowRunFileHttpPathV1(WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH, runId, input.reference === undefined ? input.fileId : input.reference.blobId);
    const response = await request(path, { method: 'GET', signal }, { retry: 'none' });
    await requireRunFileResponse(response);
    const stored = new Uint8Array(await response.arrayBuffer());
    assertCurrent();
    const bytes = await openBinaryBytes({
        reference, bytes: stored, mode: source.mode,
        encryption: source.mode === 'e2ee' ? createBinaryContentEncryption(source.runDataKey) : null,
    });
    return { stored, bytes };
}

export function createWorkflowRunFilmConversionTransport(options: Readonly<{
    request: ServerFetch;
    signal?: AbortSignal;
    assertCurrent: () => void;
    onStaged: (uploadId: string) => void;
}>): StageWorkflowRunFilmConversionV1 {
    const { request, signal, assertCurrent, onStaged } = options;
    return async (input) => {
        const { runId, target } = input;
        const fileId = input.reference === undefined ? input.fileId : input.reference.blobId;
        assertCurrent();
        signal?.throwIfAborted();
        const { bytes, stored } = await downloadWorkflowRunFile({ ...input, request, assertCurrent, signal });
        const expectedContentSha256 = hashBinaryContent(stored);
        const replacement = await sealBinaryBytes(bytes, target.mode,
            target.mode === 'e2ee' ? createBinaryContentEncryption(target.runDataKey) : null);
        const t = target.mode === 'plain' ? 'plain' : 'encrypted';
        const segment = { storedSizeBytes: replacement.byteLength, bytes: replacement };
        const frame = iterateBinaryUploadFrameV1({ t, storedSizeBytes: segment.storedSizeBytes }, [segment]);
        const upload = await createBinaryUploadBody(frame, { signal, assertCurrent });
        try {
            const path = bindWorkflowRunFileHttpPathV1(WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, runId, fileId);
            const staged = await request(path, { method: 'POST', headers: { 'Content-Type': WORKFLOW_RUN_FILM_CONTENT_TYPE_V1 },
                body: upload.body, signal }, { retry: 'none' });
            await requireRunFileResponse(staged);
            const content = BinaryBlobAccountEncryptionStageV1Schema.parse(await staged.json());
            onStaged(content.uploadId);
            assertCurrent();
            if (content.t !== t || content.contentSha256 !== hashBinaryContent(replacement)) {
                throw new HappyError('File conversion integrity check failed', false, { code: 'content_unavailable' });
            }
            return { expectedContentSha256, content };
        } finally {
            await upload.dispose();
        }
    };
}

export async function cancelWorkflowRunFileConversion(request: ServerFetch, uploadId: string): Promise<void> {
    const path = WORKFLOW_RUN_FILE_CANCEL_CONVERSION_HTTP_PATH.replace(':uploadId', encodeURIComponent(uploadId));
    await requireRunFileResponse(await request(path, { method: 'DELETE' }, { retry: 'none' }));
}
