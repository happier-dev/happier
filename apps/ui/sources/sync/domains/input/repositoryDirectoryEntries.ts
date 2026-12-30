import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { sortDirectoryEntries } from './sortDirectoryEntries';
import type { WorkspaceListDirectoryResponse } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';

export type RepositoryDirectoryEntry = {
    name: string;
    gitIgnored?: boolean;
    type: FilesystemDirectoryContinuation['type'];
    sizeBytes?: number;
    modifiedMs?: number;
};

export type ListRepositoryDirectoryEntriesResult =
    | { ok: true; entries: RepositoryDirectoryEntry[]; gitIgnoreAvailable?: boolean; truncated?: boolean; nextContinuation?: FilesystemDirectoryContinuation; loadedThrough?: FilesystemDirectoryContinuation }
    | { ok: false; error: string; errorCode?: Extract<WorkspaceListDirectoryResponse, { success: false }>['errorCode']; directoryMissing?: true; refreshPageFailed?: true };

export function sortRepositoryDirectoryEntries(entries: RepositoryDirectoryEntry[]): RepositoryDirectoryEntry[] {
    return sortDirectoryEntries(entries);
}
