import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

function normalizePathLike(pathLike: string): string {
    return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

export function projectPathFromModuleUrl(moduleUrl: string): string {
    const modulePath = fileURLToPath(moduleUrl);
    const normalized = normalizePathLike(modulePath);
    for (const snapshotMarker of ['/.runner-snapshots/', '/dist/.runner-snapshots/']) {
        const snapshotIndex = normalized.lastIndexOf(snapshotMarker);
        if (snapshotIndex < 0) continue;
        const afterMarker = normalized.slice(snapshotIndex + snapshotMarker.length);
        const snapshotName = afterMarker.split('/')[0]?.trim();
        if (snapshotName) {
            return normalized.slice(0, snapshotIndex + snapshotMarker.length + snapshotName.length);
        }
    }

    return resolveCliProjectTree(modulePath)?.root ?? resolve(dirname(modulePath), '..');
}

const CLI_PROJECT_TREES = ['src', 'dist', 'package-dist', '.dist.hstack-backup'] as const;
type CliProjectTree = (typeof CLI_PROJECT_TREES)[number];

export function resolveCliProjectTree(modulePath: string): Readonly<{ root: string; tree: CliProjectTree }> | null {
    const normalized = normalizePathLike(modulePath);
    let nearest: { index: number; tree: CliProjectTree } | undefined;
    // `/.dist.hstack-backup/` is the stack PM's supported rename-aside layout
    // for `dist` during a rebuild; modules booting from it still resolve to
    // the owning package root.
    for (const tree of CLI_PROJECT_TREES) {
        const index = normalized.lastIndexOf('/' + tree + '/');
        if (index >= 0 && (!nearest || index > nearest.index)) nearest = { index, tree };
    }
    return nearest ? { root: normalized.slice(0, nearest.index), tree: nearest.tree } : null;
}

export function projectPath() {
    return projectPathFromModuleUrl(import.meta.url);
}
