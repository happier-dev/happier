import { validateWorkspacePath } from '@/rpc/handlers/pathSecurity';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import type { ActionExecutorContext } from '@happier-dev/protocol';

export type SaveReviewedHar = (input: Readonly<{ recordingFile: string; bytes: string }>,
    context: ActionExecutorContext) => Promise<unknown>;

export function harFailure(errorCode: string, error = errorCode) {
    return { ok: false as const, errorCode, error };
}

export async function writeReviewedHar(input: Readonly<{ recordingFile: string; bytes: string; rootPath: string; signal?: AbortSignal }>) {
    const { recordingFile, bytes, rootPath, signal } = input;
    const destination = await validateWorkspacePath(recordingFile, rootPath);
    if (!destination.valid) return harFailure(destination.errorCode ?? 'invalid_parameters', destination.error);
    signal?.throwIfAborted();
    const result = await currentWorkspaceSource().replaceFile({
        destPath: destination.resolvedPath, source: { kind: 'bytes', bytes: Buffer.from(bytes) },
        expectation: null, projectFile: true, prepareCommit: async () => { signal?.throwIfAborted(); },
    });
    return result.success ? { recordingFile, hash: result.hash } : harFailure(result.errorCode, result.error);
}
