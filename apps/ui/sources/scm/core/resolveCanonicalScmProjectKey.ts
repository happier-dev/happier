import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

function readSnapshotRootPath(snapshot: unknown): string | null {
    if (!snapshot || typeof snapshot !== 'object') {
        return null;
    }

    const repo = (snapshot as { repo?: unknown }).repo;
    if (!repo || typeof repo !== 'object') {
        return null;
    }

    return normalizeWorkspaceRootPathV1((repo as { rootPath?: unknown }).rootPath);
}

export function resolveCanonicalScmProjectKey(params: Readonly<{
    fallbackProjectKey: string;
    machineId?: string | null;
    snapshot: unknown;
}>): string {
    const machineId = typeof params.machineId === 'string' ? params.machineId.trim() : '';
    const rootPath = readSnapshotRootPath(params.snapshot);
    if (!machineId || !rootPath) {
        return params.fallbackProjectKey;
    }
    return `${machineId}:${rootPath}`;
}
