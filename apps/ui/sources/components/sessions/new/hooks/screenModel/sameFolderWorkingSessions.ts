import type { Session } from '@/sync/domains/state/storageTypes';
import { getSessionStatus } from '@/utils/sessions/sessionUtils';
import { readSessionFolder } from '@/utils/sessions/recentPaths';
import { pathsAreSameWorktree } from '@/components/sessions/new/modules/worktreePathComparison';

/** The Session status and path owners decide whether the selected local checkout is busy. */
export function hasWorkingSessionInSameFolder(input: Readonly<{
    sessions: readonly Session[];
    serverId?: string | null;
    machineId: string;
    path: string;
    machineHomeDir: string | null;
    machinePlatform: string | null;
}>): boolean {
    return input.sessions.some(session => {
        if (input.serverId && session.serverId && session.serverId !== input.serverId) return false;
        if (getSessionStatus(session).bucket !== 'working') return false;
        const folder = readSessionFolder(session, true);
        return folder?.machineId === input.machineId
            && pathsAreSameWorktree(folder.path, input.path, input.machineHomeDir, input.machinePlatform);
    });
}
