import type { Session } from '@/sync/domains/state/storageTypes';
import { getSessionStatus } from '@/utils/sessions/sessionUtils';
import { readSessionFolder } from '@/utils/sessions/recentPaths';
import { pathsAreSameWorktree } from '@/components/sessions/new/modules/worktreePathComparison';

type SameFolderWorkingTarget = Readonly<{
    serverId?: string | null;
    machineId: string;
    path: string;
    machineHomeDir: string | null;
    machinePlatform: string | null;
}>;

function isWorkingSessionInSameFolder(session: Session | undefined, input: SameFolderWorkingTarget): boolean {
    if (!session) return false;
    if (input.serverId && session.serverId && session.serverId !== input.serverId) return false;
    const folder = readSessionFolder(session, true);
    // The folder comes first: a Session's status reads its messages, so asking it for every Session made this
    // check run again for each streamed token anywhere.
    return folder?.machineId === input.machineId
        && pathsAreSameWorktree(folder.path, input.path, input.machineHomeDir, input.machinePlatform)
        && getSessionStatus(session).bucket === 'working';
}

/** The Session status and path owners decide whether the selected local checkout is busy. */
export function hasWorkingSessionInSameFolder(input: SameFolderWorkingTarget & Readonly<{
    sessions: readonly Session[] | Readonly<Record<string, Session | undefined>>;
}>): boolean {
    if (Array.isArray(input.sessions)) {
        for (let i = 0; i < input.sessions.length; i += 1) {
            if (isWorkingSessionInSameFolder(input.sessions[i], input)) return true;
        }
        return false;
    }
    const record = input.sessions as Readonly<Record<string, Session | undefined>>;
    for (const key in record) {
        if (isWorkingSessionInSameFolder(record[key], input)) return true;
    }
    return false;
}
