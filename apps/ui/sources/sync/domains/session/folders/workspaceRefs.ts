import { normalizeWorkspaceRootPath } from '@/sync/domains/workspaces/workspaceScope';

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionFolderWorkspaceRefV1 } from './types';

function normalizeString(value: unknown): string | null {
    const normalized = String(value ?? '').trim();
    return normalized ? normalized : null;
}

export function normalizeSessionFolderWorkspaceRef(value: unknown): SessionFolderWorkspaceRefV1 | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const serverId = normalizeString(record.serverId);

    if (record.t === 'workspaceRef') {
        const workspaceRefId = normalizeString(record.workspaceRefId);
        return workspaceRefId ? { t: 'workspaceRef', serverId, workspaceRefId } : null;
    }

    if (record.t === 'managedSessions') {
        // A machine's no-folder sessions (its Chats): one folder scope, never a per-session path.
        const machineId = normalizeString(record.machineId);
        return serverId && machineId ? { t: 'managedSessions', serverId, machineId } : null;
    }

    if (record.t === 'workspaceScope') {
        const rootPath = normalizeWorkspaceRootPath(record.rootPath);
        if (!rootPath) return null;
        return {
            t: 'workspaceScope',
            serverId,
            machineId: normalizeString(record.machineId),
            rootPath,
        };
    }

    return null;
}

export function buildSessionFolderWorkspaceRefKey(workspace: SessionFolderWorkspaceRefV1): string {
    if (workspace.t === 'workspaceRef') {
        return `workspaceRef:${workspace.serverId ?? 'local'}:${workspace.workspaceRefId}`;
    }
    if (workspace.t === 'managedSessions') {
        return `managedSessions:${workspace.serverId ?? 'local'}:${workspace.machineId}`;
    }
    return `workspaceScope:${workspace.serverId ?? 'local'}:${workspace.machineId ?? 'unknown'}:${workspace.rootPath}`;
}

export function buildNormalizedSessionFolderWorkspaceRefKey(value: unknown): string | null {
    const normalized = normalizeSessionFolderWorkspaceRef(value);
    return normalized ? buildSessionFolderWorkspaceRefKey(normalized) : null;
}

export function compareSessionFolderWorkspaceRefs(a: SessionFolderWorkspaceRefV1, b: SessionFolderWorkspaceRefV1): boolean {
    if (!a || !b || a.t !== b.t) return false;
    const keyA = buildNormalizedSessionFolderWorkspaceRefKey(a);
    if (keyA === null) return false;
    return keyA === buildNormalizedSessionFolderWorkspaceRefKey(b);
}

export function resolveDurableWorkspaceRefForSessionListHeader(
    header: Extract<SessionListIndexItem, { type: 'header' }>,
): SessionFolderWorkspaceRefV1 | null {
    // The Chats group carries its machine's no-folder scope directly.
    if (header.workspace) return header.workspace;
    const scope = header.workspaceScopeHint;
    const checkout = scope && normalizeSessionFolderWorkspaceRef({
        t: 'workspaceScope',
        serverId: scope.serverId || header.serverId || null,
        machineId: scope.machineId,
        rootPath: scope.rootPath,
    });
    return checkout ?? readSessionListHeaderProjectRef(header);
}

export function readSessionListHeaderProjectRef(
    header: Extract<SessionListIndexItem, { type: 'header' }>,
): Extract<SessionFolderWorkspaceRefV1, { t: 'workspaceRef' }> | null {
    const project = header.projectKey;
    return project ? { t: 'workspaceRef', serverId: project.serverId, workspaceRefId: project.projectKey } : null;
}
