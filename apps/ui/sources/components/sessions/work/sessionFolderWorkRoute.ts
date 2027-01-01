export function buildSessionFolderWorkHref(serverId: string, folderId: string): `/session-folder/${string}` {
    return `/session-folder/${encodeURIComponent(folderId)}?serverId=${encodeURIComponent(serverId)}`;
}
