import { getActiveServerSnapshot, listServerProfiles, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';

export function buildActivityPersonalQueryHomeServerIds(
    profileServerIds: readonly string[],
    activeServerId: string | null | undefined,
): string[] {
    return Array.from(new Set([activeServerId ?? '', ...profileServerIds].map((id) => id.trim()).filter(Boolean)));
}

export function readActivityPersonalQueryHomeServerIds(activeServerId = getActiveServerSnapshot().serverId): string[] {
    return buildActivityPersonalQueryHomeServerIds(listServerProfiles().map(resolveServerProfileScopeId), activeServerId);
}
