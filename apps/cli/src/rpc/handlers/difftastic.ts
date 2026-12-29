import { logger } from '@/ui/logger';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { run as runDifftastic } from '@/integrations/difftastic/index';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from './fileSystem/accessPolicy/filesystemPathAuthorization';
import { assertFilesystemEffectCurrent } from './fileSystem/accessPolicy/filesystemEffectAdmission';

interface DifftasticRequest {
    args: string[];
    cwd?: string;
}

interface DifftasticResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
    errorCode?: string;
}

export function registerDifftasticHandler(
    rpcHandlerManager: RpcHandlerRegistrar,
    workingDirectory: string,
    opts?: Readonly<{ accessPolicy?: FilesystemAccessPolicy }>,
): void {
    const accessPolicy = opts?.accessPolicy ?? { kind: 'osUser' };
    // Difftastic handler - raw interface to difftastic
    rpcHandlerManager.registerHandler<DifftasticRequest, DifftasticResponse>(RPC_METHODS.DIFFTASTIC, async (data, context) => {
        logger.debug('Difftastic request with args:', data.args, 'cwd:', data.cwd);

        let cwd = workingDirectory;
        if (data.cwd) {
            const validation = authorizeFilesystemPath({
                targetPath: data.cwd,
                defaultDirectory: workingDirectory,
                accessPolicy,
            });
            if (!validation.valid) return { success: false, error: validation.error, errorCode: validation.errorCode };
            cwd = validation.resolvedPath;
        }

        try {
            await assertFilesystemEffectCurrent(context);
            const result = await runDifftastic(data.args, { cwd, signal: context?.signal });
            await assertFilesystemEffectCurrent(context);
            return {
                success: true,
                exitCode: result.exitCode,
                stdout: result.stdout.toString(),
                stderr: result.stderr.toString()
            };
        } catch (error) {
            logger.debug('Failed to run difftastic:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Failed to run difftastic'
            };
        }
    });
}
