import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily';

export type LazyDirectoryTreeEntry = Readonly<{
    name: string;
    path: string;
    type: FilesystemDirectoryContinuation['type'];
    sizeBytes?: number;
    modifiedMs?: number;
    source?: 'preview' | 'remote';
    gitIgnored?: boolean;
}>;

export type LazyDirectoryTreeMetadata = Readonly<{
    truncated?: boolean;
    nextContinuation?: FilesystemDirectoryContinuation;
    loadedThrough?: FilesystemDirectoryContinuation;
    continuationError?: string;
    gitIgnoreAvailable?: boolean;
}>;

export type LazyDirectoryTreeLoadResult =
    | ({ ok: true; entries: LazyDirectoryTreeEntry[] } & LazyDirectoryTreeMetadata)
    | { ok: false; error: string; errorCode?: string; directoryMissing?: true; refreshPageFailed?: true };

export type LazyDirectoryTreeNode = Readonly<{
    path: string;
    name: string;
    type: LazyDirectoryTreeEntry['type'] | 'error' | 'info';
    depth: number;
    isExpanded: boolean;
    isLoadingChildren: boolean;
    sizeBytes?: number;
    modifiedMs?: number;
    source?: 'preview' | 'remote';
    parentDirectoryPath?: string;
    errorMessage?: string;
    infoKind?: 'truncated' | 'more';
    continuation?: FilesystemDirectoryContinuation;
    entryCount?: number;
}>;
