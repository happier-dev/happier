import { isWindowsAbsoluteWorkspacePathV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';

import type { Metadata } from '../state/index.js';

export function resolveToolPath(path: string, metadata: Metadata | null): string {
    // People a Session is shared with don't receive its folder.
    if (!metadata?.path) {
        return path;
    }
    const windows = isWindowsAbsoluteWorkspacePathV1(metadata.path);
    const root = windows ? metadata.path.replace(/[\\/]+$/u, '') : metadata.path;
    const comparable = (value: string) => (windows ? value.replaceAll('\\', '/') : value).toLowerCase();
    if (comparable(path).startsWith(comparable(root))) {
        // The folder itself or something in it, not a neighbour whose name starts the same.
        const remainder = path.slice(root.length);
        if (remainder === '' || comparable(remainder).startsWith('/')) return remainder.slice(1) || '<root>';
    }
    return path;
}

/** A title is cut at its end. Without the Session's folder to shorten the path, it names the file instead. */
export function resolveToolTitlePath(path: string, metadata: Metadata | null): string {
    if (metadata?.path) return resolveToolPath(path, metadata);
    return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
