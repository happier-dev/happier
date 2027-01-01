export const SESSION_FOLDER_WORK_PATHNAME = '/session-folder';
export const SESSION_FOLDER_WORK_DESTINATION_ID = 'sessions.folder';

export function buildSessionFolderWorkHref(serverId: string, folderId: string): `/session-folder/${string}` {
    return `${SESSION_FOLDER_WORK_PATHNAME}/${encodeURIComponent(folderId)}?serverId=${encodeURIComponent(serverId)}`;
}
