import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { SessionOrganizationSnapshotResponse } from '@happier-dev/protocol/sessions/organization/snapshot';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

export function createSectionSnapshotResponseFixture(input: Readonly<{
    folderId: string;
    name: string;
    folderAssignments?: SessionOrganizationSnapshotResponse['snapshot']['folderAssignments'];
}>): SessionOrganizationSnapshotResponse {
    return { snapshot: {
        schemaVersion: 1, version: 1, pins: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
        folders: [{ folderId: input.folderId, folderKey: input.folderId, parentFolderId: null, parentFolderKey: null,
            sortKey: 'a0', archivedAt: null, createdAt: 1, updatedAt: 1,
            display: { t: 'plain', v: { name: input.name, icon: null } } }],
        folderAssignments: input.folderAssignments ?? [],
    } };
}

export function renderSessionFolderTreeFixture(params: Readonly<{
    source: readonly SessionListIndexItem[];
    sections: readonly SessionSection[];
    assignmentsBySessionKey: Readonly<Record<string, string | null>>;
    workspaceRefs?: readonly WorkspaceRefV1[];
}>) {
    return applySessionFolderTreeToSessionListIndex({
        source: params.source,
        workspaceRefs: params.workspaceRefs,
        assignmentsBySessionKey: params.assignmentsBySessionKey,
        collapsedGroupKeys: {},
        folders: { v: 1, folders: params.sections.map(section => ({
            id: section.address.sectionId, serverId: section.address.serverId,
            parentId: section.parentId ?? null, workspace: section.project ?? null,
            sortKey: section.sortKey ?? undefined, createdAt: 1, updatedAt: 1,
            name: section.display.status === 'available' ? section.display.value.name : '',
            displayState: section.display.status === 'available'
                ? { status: 'available', value: section.display.value.name } : section.display,
        })) },
    });
}
