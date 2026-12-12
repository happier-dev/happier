import { normalizeLiteralFileSystemPath } from '@happier-dev/protocol';

import { normalizeFileSystemPath } from '@/sync/domains/fileSystem/normalizeFileSystemPath';

function collapseRepeatedSlashesPreservingUncPrefix(path: string): string {
    if (path.startsWith('//')) {
        return `//${path.slice(2).replace(/\/{2,}/g, '/')}`;
    }
    return path.replace(/^([a-z]:)\/{2,}/i, (_match, drive: string) => `${drive}/`).replace(/\/{2,}/g, '/');
}

export function normalizeLocalPathForComparison(value: string, preserveLiteralCharacters = false): string | null {
    const withForwardSlashes = preserveLiteralCharacters ? normalizeLiteralFileSystemPath(value) : value.trim().replace(/\\/g, '/');
    const withoutBrowserExpandedDriveSlash = withForwardSlashes.replace(/^\/+([A-Za-z]:\/)/, '$1');
    const normalized = normalizeFileSystemPath(withoutBrowserExpandedDriveSlash, { preserveLiteralCharacters });
    if (preserveLiteralCharacters && normalized && /^[a-z]:$/i.test(normalized) && /^[a-z]:\/$/i.test(withoutBrowserExpandedDriveSlash)) {
        return `${normalized}/`;
    }
    return normalized ? collapseRepeatedSlashesPreservingUncPrefix(normalized) : null;
}

export function isAbsoluteLocalPath(path: string): boolean {
    return path.startsWith('/') || /^[A-Za-z]:\//.test(path) || path.startsWith('//');
}

export function resolvePathRelativeToRoot(params: Readonly<{
    path: string;
    root: string;
    preservePathSpelling?: boolean;
}>): string | null {
    const path = normalizeLocalPathForComparison(params.path, params.preservePathSpelling);
    const root = normalizeLocalPathForComparison(params.root, params.preservePathSpelling);
    if (!path || !root || !isAbsoluteLocalPath(path) || !isAbsoluteLocalPath(root)) return null;

    const windowsPath = /^[A-Za-z]:\//.test(path) || path.startsWith('//');
    const windowsRoot = /^[A-Za-z]:\//.test(root) || root.startsWith('//');
    const comparablePath = windowsPath && windowsRoot ? path.toLowerCase() : path;
    const comparableRoot = windowsPath && windowsRoot ? root.toLowerCase() : root;
    if (comparablePath === comparableRoot) return '.';

    const prefix = comparableRoot.endsWith('/') ? comparableRoot : `${comparableRoot}/`;
    if (!comparablePath.startsWith(prefix)) return null;
    const relative = path.slice(prefix.length);
    if (!params.preservePathSpelling) return relative;
    const literalPath = collapseRepeatedSlashesPreservingUncPrefix(normalizeLiteralFileSystemPath(params.path));
    return literalPath.split('/').slice(-relative.split('/').length).join('/');
}
