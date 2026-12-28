import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionAttachmentUploadInitRequestV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentUploadInitRequestV1';

import type { AttachmentUploadSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';

export function createPartialFolderAttachmentUpload(sessionId: string, interruptionCode: string = RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
    const source: Extract<AttachmentUploadSource, { kind: 'folder' }> = { kind: 'folder', name: 'project', mimeType: 'inode/directory', entries: [
        { relativePath: 'a.txt', source: { kind: 'memory', name: 'a.txt', bytes: new Uint8Array([11]) } },
        { relativePath: 'b.txt', source: { kind: 'memory', name: 'b.txt', bytes: new Uint8Array([22]) } },
    ] };
    const uploads = new Map<string, { request: ReturnType<typeof SessionAttachmentUploadInitRequestV1Schema.parse>; bytes: number[] }>();
    const committed = new Map<string, number[]>();
    const completionAttempts: Array<{ path: string; errorCode?: string }> = [];
    let interruptSecondFile = true;
    let folder: { id: string; name: string; path: string; sizeBytes: number; sha256: string;
        attachmentHandle: { v: 1; sessionId: string; id: string } } | undefined;

    function answer(method: string, input: unknown) {
        if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT) {
            const request = SessionAttachmentUploadInitRequestV1Schema.parse(input);
            const uploadId = `folder-transfer-${uploads.size + 1}`;
            uploads.set(uploadId, { request, bytes: [] });
            return { success: true, uploadId, chunkSizeBytes: 2, expiresAt: Date.now() + 60_000 };
        }
        if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT) return { success: true };
        if (method !== RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK && method !== RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE) return undefined;
        if (!input || typeof input !== 'object' || !('uploadId' in input) || typeof input.uploadId !== 'string') {
            throw new Error('Expected upload transfer identity');
        }
        const upload = uploads.get(input.uploadId);
        if (!upload?.request.relativePath) throw new Error('Expected a folder upload path');
        if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK) {
            if (!('contentBase64' in input) || typeof input.contentBase64 !== 'string') throw new Error('Expected attachment chunk content');
            upload.bytes.push(...decodeBase64(input.contentBase64));
            return { success: true };
        }
        const path = upload.request.relativePath;
        if (interruptSecondFile && upload.request.fileName === 'b.txt') {
            interruptSecondFile = false;
            completionAttempts.push({ path, errorCode: interruptionCode });
            return { success: false, errorCode: interruptionCode, error: 'Second child upload interrupted' };
        }
        // The daemon finalizes without replacing a path that already exists.
        if (committed.has(path)) {
            completionAttempts.push({ path, errorCode: 'EEXIST' });
            return { success: false, errorCode: 'EEXIST', error: 'Destination already exists' };
        }
        completionAttempts.push({ path });
        committed.set(path, upload.bytes);
        const sizeBytes = upload.bytes.length;
        const sha256 = 'a'.repeat(64);
        const attachmentHandle = { v: 1 as const, sessionId, id: input.uploadId };
        if (upload.request.directoryEntries !== undefined) {
            if (!upload.request.attachmentId) throw new Error('Expected the folder draft identity');
            folder = { id: upload.request.attachmentId, name: source.name, path, sizeBytes: 2, sha256, attachmentHandle };
        }
        return { success: true, path, sizeBytes, sha256, attachmentHandle };
    }

    return { source, answer, committed, completionAttempts, uploads, get folder() { return folder; } };
}
