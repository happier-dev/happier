import { FilesystemReadFileOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import { configuration } from '@/configuration';
import { openFilesystemEffectWorktreeCheckout, type FilesystemEffectChannel } from '@/rpc/handlers/fileSystem/filesystemEffectChannel';
import { readInlineFilesystemWriteLimit } from '@/rpc/handlers/fileSystem/writeFileForRpc';
import { harFailure, harFileExpectation, type ReviewedHarFileInput } from './saveHar';

export async function readNativeHarWorkspaceFile(channel: FilesystemEffectChannel, input: Readonly<{ rootPath: string; path: string }>) {
    const unavailable = (error: string) => createActionExecuteFailureError({
        ok: false, errorCode: 'browser_request_rules_recording_unavailable', error,
    });
    const length = readInlineFilesystemWriteLimit();
    const chunks: Buffer[] = [];
    let sizeBytes: number | undefined;
    let offset = 0;
    for (;;) {
        const result = FilesystemReadFileOutputSchema.parse(await channel.request({
            kind: 'action', actionId: 'daemon.filesystem.readFile', input: { ...input, offset, length },
        }));
        if (!result.success) throw createActionExecuteFailureError({ ok: false,
            errorCode: result.errorCode ?? 'browser_request_rules_recording_unavailable', error: result.error, details: result.details });
        if (result.sizeBytes === undefined || result.sizeBytes > configuration.filesDownloadMaxFileBytes) {
            throw unavailable('Recording exceeds the Workspace download limit or has no file size');
        }
        sizeBytes ??= result.sizeBytes;
        const chunk = Buffer.from(result.content, 'base64');
        if (result.sizeBytes !== sizeBytes || chunk.length !== Math.min(length, sizeBytes - offset)) {
            throw unavailable('Recording changed during download. Try again');
        }
        chunks.push(chunk);
        offset += chunk.length;
        if (offset === sizeBytes) return Buffer.concat(chunks, sizeBytes);
    }
}

export async function saveNativeHarWorkspaceFile(channel: FilesystemEffectChannel,
    input: ReviewedHarFileInput & Readonly<{ rootPath: string; signal?: AbortSignal }>) {
    const checkout = await openFilesystemEffectWorktreeCheckout(channel, input.rootPath);
    if (!checkout) return harFailure('workspace_target_unavailable');
    try {
        const result = await checkout.replaceFile({
            path: input.recordingFile, bytes: Buffer.from(input.bytes), expectedHash: harFileExpectation(input.expectedHash),
        });
        return result.success ? { recordingFile: input.recordingFile, hash: result.hash }
            : harFailure(result.errorCode, result.error);
    } catch (error) {
        if (input.signal?.aborted || !(error instanceof Error) || !('code' in error)
            || typeof error.code !== 'string' || error.code === 'cancelled') throw error;
        return harFailure(error.code, error.message);
    }
}
