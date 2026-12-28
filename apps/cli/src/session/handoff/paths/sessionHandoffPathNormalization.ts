import { realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

import { normalizeSessionHandoffPathForComparison } from '@happier-dev/protocol/sessions/control/handoff/workspaceTransferSourcePathSafety';

export { getPathRemainderWithinBase, resolveSessionHandoffWorkspaceSessionPath } from '@happier-dev/protocol/sessions/control/handoff/workspaceTransferSourcePathSafety';

export function expandHomeRelativePath(params: Readonly<{
    path: string;
    homeDir: string;
}>): string {
    return expandHomeDirPath(readWorkspacePathSpellingV1(params.path) ?? '', { HOME: params.homeDir, USERPROFILE: params.homeDir });
}

export async function resolveSessionHandoffLocalDirectory(params: Readonly<{
    path: string;
    homeDir: string;
}>): Promise<string | null> {
    const expanded = expandHomeRelativePath(params);
    if (!expanded || expanded.includes('\0') || !isAbsolute(expanded)) return null;
    const absolute = resolve(expanded);
    const canonical = await realpath(absolute).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return absolute;
        throw error;
    });
    return normalizeSessionHandoffPathForComparison(canonical);
}
