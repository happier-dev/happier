import { validateWorkspacePath } from '@/rpc/handlers/pathSecurity';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { BrowserFileAnswerRecordingV1 } from '@happier-dev/protocol/browser/requestRules/v1';

export type ReviewedHarFileInput = Readonly<{
    recordingFile: string;
    bytes: string;
    expectedHash?: BrowserFileAnswerRecordingV1['expectedHash'];
}>;

export type SaveReviewedHar = (input: ReviewedHarFileInput,
    context: ActionExecutorContext) => Promise<Readonly<{ recordingFile: string; hash: string }> | ReturnType<typeof harFailure>>;

export function harFailure(errorCode: string, error = errorCode) {
    return { ok: false as const, errorCode, error };
}

export function harFileExpectation(expectedHash: ReviewedHarFileInput['expectedHash']) {
    return expectedHash === undefined || expectedHash === 'absent' ? null : expectedHash;
}

export async function writeReviewedHar(input: ReviewedHarFileInput & Readonly<{ rootPath: string; signal?: AbortSignal }>) {
    const { recordingFile, bytes, rootPath, signal, expectedHash } = input;
    const destination = await validateWorkspacePath(recordingFile, rootPath);
    if (!destination.valid) return harFailure(destination.errorCode ?? 'invalid_parameters', destination.error);
    signal?.throwIfAborted();
    const result = await currentWorkspaceSource().replaceFile({
        destPath: destination.resolvedPath, source: { kind: 'bytes', bytes: Buffer.from(bytes) },
        expectation: harFileExpectation(expectedHash), projectFile: true, prepareCommit: async () => { signal?.throwIfAborted(); },
    });
    return result.success ? { recordingFile, hash: result.hash } : harFailure(result.errorCode, result.error);
}
