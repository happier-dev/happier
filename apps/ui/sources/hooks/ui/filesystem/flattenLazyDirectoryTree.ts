import type { LazyDirectoryTreeEntry, LazyDirectoryTreeMetadata, LazyDirectoryTreeNode } from './lazyDirectoryTreeTypes';
import { isLoadedDirectory } from './lazyDirectoryTreeEntries';

export function flattenLazyDirectoryTree(input: {
    directoryPath: string;
    depth: number;
    directoryEntriesByPath: Map<string, LazyDirectoryTreeEntry[]>;
    directoryMetadataByPath: Map<string, LazyDirectoryTreeMetadata>;
    expandedDirectories: Set<string>;
    loadingDirectories: Set<string>;
    directoryErrors: Map<string, string>;
    /** While the root's own listing has failed, that one error speaks for the tree: a folder that failed for the same cause adds no second row. */
    rootFailed?: boolean;
    visited: Set<string>;
}): LazyDirectoryTreeNode[] {
    if (input.visited.has(input.directoryPath)) return [];
    input.visited.add(input.directoryPath);

    const entries = input.directoryEntriesByPath.get(input.directoryPath) ?? [];
    const out: LazyDirectoryTreeNode[] = [];

    // A capped listing signals incompleteness before its children fill the viewport.
    const metadata = input.directoryMetadataByPath.get(input.directoryPath);
    if (metadata?.truncated && !metadata.nextContinuation && !metadata.continuationError) {
        out.push({
            path: `${input.directoryPath}#truncated`,
            name: '',
            type: 'info',
            depth: input.depth,
            isExpanded: false,
            isLoadingChildren: false,
            parentDirectoryPath: input.directoryPath,
            infoKind: 'truncated',
            entryCount: entries.length,
        });
    }

    for (const entry of entries) {
        const isExpanded = entry.type === 'directory' && input.expandedDirectories.has(entry.path);
        const hasChildrenLoaded = entry.type === 'directory' && isLoadedDirectory(input.directoryEntriesByPath.get(entry.path));
        const dirErrorMessage = entry.type === 'directory' ? input.directoryErrors.get(entry.path) : undefined;
        const isLoadingChildren = entry.type === 'directory'
            && (input.loadingDirectories.has(entry.path) || (isExpanded && !hasChildrenLoaded && !dirErrorMessage));

        out.push({
            path: entry.path,
            name: entry.name,
            type: entry.type,
            depth: input.depth,
            parentDirectoryPath: input.directoryPath,
            isExpanded,
            isLoadingChildren,
            sizeBytes: entry.sizeBytes,
            modifiedMs: entry.modifiedMs,
            source: entry.source,
        });

        if (entry.type === 'directory' && isExpanded) {
            if (dirErrorMessage) {
                if (input.rootFailed) continue;
                out.push({
                    path: entry.path,
                    name: '',
                    type: 'error',
                    depth: input.depth + 1,
                    isExpanded: false,
                    isLoadingChildren: false,
                    parentDirectoryPath: entry.path,
                    errorMessage: dirErrorMessage,
                });
                continue;
            }

            out.push(
                ...flattenLazyDirectoryTree({
                    directoryPath: entry.path,
                    depth: input.depth + 1,
                    directoryEntriesByPath: input.directoryEntriesByPath,
                    directoryMetadataByPath: input.directoryMetadataByPath,
                    expandedDirectories: input.expandedDirectories,
                    loadingDirectories: input.loadingDirectories,
                    directoryErrors: input.directoryErrors,
                    rootFailed: input.rootFailed,
                    visited: input.visited,
                })
            );
        }
    }

    if (metadata?.nextContinuation || metadata?.continuationError) {
        out.push({
            path: `${input.directoryPath}\u0000more`,
            name: '',
            type: 'info',
            depth: input.depth,
            isExpanded: false,
            isLoadingChildren: input.loadingDirectories.has(input.directoryPath),
            parentDirectoryPath: input.directoryPath,
            infoKind: 'more',
            continuation: metadata.nextContinuation,
            errorMessage: metadata.continuationError,
        });
    }

    return out;
}
