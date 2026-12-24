import type { Metadata } from '../state/index.js';

export function resolveToolPath(path: string, metadata: Metadata | null): string {
    // People a Session is shared with don't receive its folder.
    if (!metadata?.path) {
        return path;
    }
    if (path.toLowerCase().startsWith(metadata.path.toLowerCase())) {
        // Check that the path is actually within the metadata path by ensuring
        // there's either an exact match or a path separator after the metadata path
        const remainder = path.slice(metadata.path.length);
        if (remainder === '' || remainder.startsWith('/')) {
            let out = remainder;
            if (out.startsWith('/')) {
                out = out.slice(1);
            }
            if (out === '') {
                return '<root>';
            }
            return out;
        }
    }
    return path;
}

/** A title is cut at its end. Without the Session's folder to shorten the path, it names the file instead. */
export function resolveToolTitlePath(path: string, metadata: Metadata | null): string {
    if (metadata?.path) return resolveToolPath(path, metadata);
    return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
