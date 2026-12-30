import { normalizeFileSystemPath } from '@/sync/domains/fileSystem/normalizeFileSystemPath';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';

export function resolveDirectoryFavoriteComparisonKey(
    path: string,
    homeDir: string | null | undefined,
): string {
    const resolvedPath = resolveAbsolutePath(path, homeDir || undefined);
    return normalizeFileSystemPath(resolvedPath) ?? resolvedPath;
}

function readDirectoryFavoritePaths(
    storedFavorites: ReadonlyArray<unknown> | null | undefined,
): ReadonlyArray<string> {
    return Array.isArray(storedFavorites)
        ? storedFavorites.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        : [];
}

export function normalizeDirectoryFavoritePaths(
    storedFavorites: ReadonlyArray<unknown> | null | undefined,
    homeDir: string | null | undefined,
): ReadonlyArray<string> {
    const sanitized = readDirectoryFavoritePaths(storedFavorites);
    const seenKeys = new Set<string>();
    const normalized: string[] = [];
    for (const entry of sanitized) {
        const key = resolveDirectoryFavoriteComparisonKey(entry, homeDir);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        normalized.push(entry);
    }
    return normalized;
}

export function toggleHomeAwareDirectoryFavorite(
    storedFavorites: ReadonlyArray<unknown> | null | undefined,
    target: string,
    homeDir: string | null | undefined,
): ReadonlyArray<string> {
    const targetKey = resolveDirectoryFavoriteComparisonKey(target, homeDir);
    const sanitized = readDirectoryFavoritePaths(storedFavorites);
    const remaining = sanitized.filter(
        (entry) => resolveDirectoryFavoriteComparisonKey(entry, homeDir) !== targetKey,
    );
    return remaining.length < sanitized.length ? remaining : [...sanitized, target];
}
