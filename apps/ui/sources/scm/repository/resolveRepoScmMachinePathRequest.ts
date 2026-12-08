import { normalizeLiteralFileSystemPath } from '@happier-dev/protocol';

import { storage } from '@/sync/domains/state/storage';
import { readNonBlankPath, resolveAbsolutePath } from '@/utils/path/pathUtils';
import { isAbsoluteLocalPath } from '@/utils/path/resolvePathRelativeToRoot';

export function resolveRepoScmMachinePathRequest(input: Readonly<{
    machineId: string;
    path: string;
}>): Readonly<{
    machineId: string;
    resolvedPath: string;
    repoIdentityKey: string;
}> | null {
    const machineId = input.machineId.trim();
    const rawPath = readNonBlankPath(input.path);
    if (!machineId || !rawPath) {
        return null;
    }

    const state = storage.getState();
    const homeDir = state.machines?.[machineId]?.metadata?.homeDir;
    // Native paths identify a machine directory. Keep the existing padding rules for typed shorthand.
    const path = isAbsoluteLocalPath(normalizeLiteralFileSystemPath(rawPath)) ? rawPath : rawPath.trim();
    const resolvedPath = resolveAbsolutePath(path, homeDir);
    return {
        machineId,
        resolvedPath,
        repoIdentityKey: `${machineId}:${resolvedPath}`,
    };
}
