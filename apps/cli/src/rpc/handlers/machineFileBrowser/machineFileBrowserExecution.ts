import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';

import { resolveMachineFileBrowserConfig } from './machineFileBrowserConfig';
import { listMachineBrowseDirectory } from './listMachineBrowseDirectory';
import { listMachineBrowseRoots } from './listMachineBrowseRoots';
import { resolveMachineBrowseRoots } from './resolveMachineBrowseRoots';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { addressesManagedBrowseDirectory, assertFilesystemEffectCurrent } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { ProjectOpenRuntime } from '@/workspaces/activation/openProject';

export type MachineFileBrowserExecutionParams = Readonly<{
  workingDirectory: string;
  accessPolicy?: FilesystemAccessPolicy;
  startAtUserDirectories?: boolean;
  deps?: Readonly<{
    resolveRoots?: typeof resolveMachineBrowseRoots;
    maxEntries?: number;
    statConcurrency?: number;
    platform?: NodeJS.Platform;
    openManagedProjectWorkspace?: ProjectOpenRuntime['openManagedProjectWorkspace'];
  }>;
}>;

export function createMachineFileBrowserActionExecutor(params: MachineFileBrowserExecutionParams): RpcActionExecutor {
  const config = resolveMachineFileBrowserConfig();
  const resolveRoots = params.deps?.resolveRoots ?? resolveMachineBrowseRoots;
  const maxEntries = params.deps?.maxEntries ?? config.maxEntries;
  const statConcurrency = params.deps?.statConcurrency ?? config.statConcurrency;
  const platform = params.deps?.platform ?? process.platform;
  const workingDirectory = params.workingDirectory;
  const accessPolicy = params.accessPolicy;
  return {
    execute: async (actionId, input, context) => {
      try {
        await assertFilesystemEffectCurrent(context);
        if (actionId === 'daemon.filesystem.listRoots') {
          const result = await listMachineBrowseRoots({
            resolveRoots: async () => await resolveRoots({
              platform,
              workingDirectory,
              accessPolicy,
              startAtUserDirectories: params.startAtUserDirectories,
            }),
          });
          await assertFilesystemEffectCurrent(context);
          return {
            ok: true,
            result,
          };
        }
        if (actionId === FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory) {
          if (addressesManagedBrowseDirectory(input)) {
            const { browseManagedWorkspaceDirectory } = await import('./browseManagedWorkspaceDirectory');
            const result = await browseManagedWorkspaceDirectory({
              raw: input,
              context,
              openTarget: params.deps?.openManagedProjectWorkspace,
              limits: { maxEntries, statConcurrency },
            });
            return result.ok ? { ok: true, result } : result;
          }
          const roots = await resolveRoots({ platform, workingDirectory, accessPolicy });
          await assertFilesystemEffectCurrent(context);
          const result = await listMachineBrowseDirectory({ raw: input, roots, platform, maxEntries, statConcurrency });
          await assertFilesystemEffectCurrent(context);
          return {
            ok: true,
            result,
          };
        }
        return {
          ok: false,
          errorCode: 'unsupported_action',
          error: `unsupported_action:${actionId}`,
        };
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'filesystem_identity_custody_unavailable')) throw error;
        return { ok: false, errorCode: error.code, error: error.message };
      }
    },
  };
}
