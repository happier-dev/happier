import type { LazyDirectoryTreeEntry } from './lazyDirectoryTreeTypes';

export function collectLazyDirectoryTreeMutationPaths(input: Readonly<{
    paths: readonly string[];
    pendingPaths: ReadonlySet<string>;
    paused: boolean;
}>): Readonly<{ paths: readonly string[]; pendingPaths: Set<string> }> {
    const paths = new Set([...input.pendingPaths, ...input.paths]);
    return input.paused ? { paths: [], pendingPaths: paths } : { paths: [...paths], pendingPaths: new Set() };
}

function isAtOrUnderAnyDirectory(path: string, roots: ReadonlySet<string>): boolean {
    if (roots.has(path)) return true;
    let slash = path.lastIndexOf('/');
    while (slash >= 0) {
        const prefix = path.slice(0, slash);
        if (roots.has(prefix)) return true;
        slash = prefix.lastIndexOf('/');
    }
    return false;
}

export function resolveLazyDirectoryTreeMutationDirectories(input: Readonly<{
    paths: readonly string[];
    directoryEntriesByPath: ReadonlyMap<string, readonly LazyDirectoryTreeEntry[]>;
    expandedDirectories: ReadonlySet<string>;
    loadingDirectories: ReadonlySet<string>;
    rootDirectoryPath: string;
}>): Readonly<{ reload: readonly string[]; stale: readonly string[] }> {
    const directories = new Set<string>();
    const root = input.rootDirectoryPath;
    const rootKnown = input.directoryEntriesByPath.has(root) || input.loadingDirectories.has(root);
    const hasEmptyRoot = input.directoryEntriesByPath.has('');
    for (const path of input.paths) {
        if (root && path !== root && !path.startsWith(`${root}/`)) continue;
        let nearest: string | null = rootKnown ? root : null;
        let slash = path.lastIndexOf('/');
        while (slash >= 0) {
            const candidate = path.slice(0, slash);
            if (nearest !== null && candidate.length <= nearest.length) break;
            if (input.directoryEntriesByPath.has(candidate) || input.loadingDirectories.has(candidate)) {
                nearest = candidate;
                break;
            }
            slash = candidate.lastIndexOf('/');
        }
        if (nearest === null && hasEmptyRoot) nearest = '';
        if (nearest !== null) directories.add(nearest);
    }
    const reload = [...directories].filter(directory => {
        // A listing that is still being read may miss the write, so it is read once more, open or closed.
        if (directory === root || input.loadingDirectories.has(directory)) return true;
        if (!input.expandedDirectories.has(directory)) return false;
        let slash = directory.lastIndexOf('/');
        while (slash >= 0) {
            const ancestor = directory.slice(0, slash);
            if (ancestor !== root && input.directoryEntriesByPath.has(ancestor) && !input.expandedDirectories.has(ancestor)) {
                return false;
            }
            slash = ancestor.lastIndexOf('/');
        }
        return true;
    });
    return { reload, stale: [...directories] };
}

export function replaceLazyDirectoryTreeDirectory(input: Readonly<{
    directoryEntriesByPath: ReadonlyMap<string, LazyDirectoryTreeEntry[]>;
    directoryPath: string;
    entries: LazyDirectoryTreeEntry[];
}>): Readonly<{
    directoryEntriesByPath: Map<string, LazyDirectoryTreeEntry[]>;
    prunedDirectoryRoots: readonly string[];
    arrivedPaths: ReadonlySet<string>;
}> {
    const next = new Map(input.directoryEntriesByPath);
    const previousEntries = next.get(input.directoryPath);
    const nextDirectories = new Set(input.entries.filter(entry => entry.type === 'directory').map(entry => entry.path));
    const prunedDirectoryRoots = (previousEntries ?? []).filter(entry => entry.type === 'directory' && !nextDirectories.has(entry.path)).map(entry => entry.path);
    if (prunedDirectoryRoots.length > 0) {
        const prunedRootSet = new Set(prunedDirectoryRoots);
        for (const path of next.keys()) {
            if (isAtOrUnderAnyDirectory(path, prunedRootSet)) next.delete(path);
        }
    }
    next.set(input.directoryPath, input.entries);
    const previousPaths = new Set(previousEntries?.map(entry => entry.path));
    const arrivedPaths = new Set(previousEntries ? input.entries.filter(entry => !previousPaths.has(entry.path)).map(entry => entry.path) : []);
    return { directoryEntriesByPath: next, prunedDirectoryRoots, arrivedPaths };
}
