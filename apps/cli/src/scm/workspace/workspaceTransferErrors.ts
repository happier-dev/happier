import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/normalizeActionExecutorThrownError';
import { WORKSPACE_FILE_UNSUPPORTED } from '@happier-dev/protocol/workspaces/manifestSchema';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

export function buildNonPortableWorkspacePathError(relativePath: string): Error {
    return new Error(`Workspace transfer contains non-portable workspace path: ${relativePath}`);
}

/** A selected path cannot be included in this workspace transfer. */
export class WorkspaceTransferUnsupportedPathError extends RpcError {
    public readonly code = WORKSPACE_FILE_UNSUPPORTED;
    public readonly effectAttempted = false;

    public constructor(public readonly path: string, message: string) {
        super(message, WORKSPACE_FILE_UNSUPPORTED);
        this.name = 'WorkspaceTransferUnsupportedPathError';
    }
}

export function readWorkspaceTransferUnsupportedMessage(error: unknown): string | undefined {
    return readActionErrorCodeV1(error) === WORKSPACE_FILE_UNSUPPORTED ? normalizeActionExecutorThrownError(error).error : undefined;
}

export function readWorkspaceTransferUnsupportedPath(error: unknown): string | undefined {
    return error instanceof WorkspaceTransferUnsupportedPathError ? error.path : undefined;
}

export class WorkspaceTransferSourcePathError extends Error {
    public readonly code = 'source_path_unreadable';
    public readonly sourcePath: string;

    public constructor(params: Readonly<{
        sourcePath: string;
        cause: unknown;
    }>) {
        super(`Workspace transfer source path is not readable: ${params.sourcePath}`, {
            cause: params.cause,
        });
        this.name = 'WorkspaceTransferSourcePathError';
        this.sourcePath = params.sourcePath;
    }
}
