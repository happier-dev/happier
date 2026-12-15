import { describe, expect, it } from 'vitest';

import { buildSessionListProjectHeaderViewModels } from '@/components/sessions/shell/sessionListProjectHeaderViewModels';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionFolderAssignmentKey } from '@/sync/domains/session/folders/assignmentKeys';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import type { SessionFolderListItem } from '@/sync/domains/session/folders/types';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionSectionGroupKey } from '@/sync/domains/session/organization/sections';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';

import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListDisplayModelId, readSessionListEndedDurationMs } from '@/components/sessions/shell/sessionListRowViewModels';

import { projectSessionsLibraryRows } from './sessionsLibraryRows';

const NO_HEADERS = { projectHeaderViewModelByGroupKey: new Map(), projectDisplayByKey: new Map() };

describe('Sessions library Project labels', () => {
    it('shows the filed Run’s qualified folder path in the flat table and groups it under the folder heading', () => {
        const serverId = 'home';
        const root = { id: 'release', serverId, workspace: null, parentId: null,
            name: 'Release', createdAt: 1, updatedAt: 1 } satisfies SessionFolderListItem;
        const child = { ...root, id: 'deploy', parentId: root.id, name: 'Deploy' };
        const folders = applySessionFolderTreeToSessionListIndex({
            source: [], folders: { v: 1, folders: [root, child] }, assignmentsBySessionKey: {}, collapsedGroupKeys: {},
        });
        const run: SessionListIndexItem = { type: 'workflow_run', serverId, runId: 'run', section: 'active',
            folderId: child.id, folderDepth: 2, groupKind: 'folder', groupKey: buildSessionSectionGroupKey({ serverId, sectionId: child.id }) };
        const items = [...folders.items, run];
        const flat = projectSessionsLibraryRows(items, () => null, true, NO_HEADERS, folders);
        expect(flat.rows.find(row => row.item.type === 'workflow_run')?.folder?.path.map(segment => segment.title)).toEqual(['Release', 'Deploy']);
        const grouped = projectSessionsLibraryRows(items, () => null, false, NO_HEADERS, folders, true);
        const childRow = grouped.rows.find(row => row.item.type === 'header' && row.item.folderId === child.id);
        expect(childRow?.item).toMatchObject({ title: 'Deploy' });
        expect(grouped.rows.find(row => row.item.type === 'workflow_run')?.parentKey).toBe(childRow?.key);
    });

    it('keeps only the effective nested Project ancestry when the filed report is the only match', () => {
        const serverId = 'home';
        const workspace = { t: 'workspaceScope', serverId, machineId: 'machine', rootPath: '/work/storefront' } as const;
        const project = { type: 'header', headerKind: 'project', groupKey: 'storefront', serverId,
            workspaceScopeHint: workspace, title: 'Storefront' } as const;
        const report = { type: 'session', serverId, sessionId: 'report' } as const;
        const root = { id: 'release', serverId, workspace, renderWorkspaceKey: 'storefront', parentId: null,
            name: 'Release', createdAt: 1, updatedAt: 1 } satisfies SessionFolderListItem;
        const hotfix = { ...root, id: 'hotfix', parentId: root.id, name: 'Hotfix' };
        const other = { ...root, id: 'reports', name: 'Reports', workspace: null };
        const folders = applySessionFolderTreeToSessionListIndex({
            source: [project, report],
            folders: { v: 1, folders: [root, hotfix, other] },
            assignmentsBySessionKey: {
                [buildSessionFolderAssignmentKey(serverId, 'lead')]: hotfix.id,
                [buildSessionFolderAssignmentKey(serverId, 'report')]: other.id,
            },
            collapsedGroupKeys: {},
        });
        const record = createSessionListRenderableSessionFixture({ id: 'report', manager: { sessionId: 'lead' } });
        const readSession = (_serverId: string, sessionId: string) => sessionId === 'report' ? record : null;
        const { rows } = projectSessionsLibraryRows(folders.items, readSession, false, NO_HEADERS, folders, true, true);
        const release = rows.find(row => row.item.type === 'header' && row.item.folderId === root.id);
        const child = rows.find(row => row.item.type === 'header' && row.item.folderId === hotfix.id);
        const filed = rows.find(row => row.item.type === 'session');
        expect(rows).toHaveLength(3);
        expect(release?.parentKey).toBeNull();
        expect(child?.parentKey).toBe(release?.key);
        expect(filed?.parentKey).toBe(child?.key);
        expect(filed?.groupKey).toBe(project.groupKey);
        expect(filed?.folder).toMatchObject({ assignedFolder: { serverId, folderId: other.id }, withLead: true });
        expect(filed?.folder?.path.map(segment => segment.title)).toEqual(['Release', 'Hotfix']);
    });

    it('uses the same project display title for the column and the group heading', () => {
        const listItems: readonly SessionListIndexItem[] = [
            { type: 'header', headerKind: 'project', groupKey: 'project', title: '~/code/Storefront' },
            { type: 'session', sessionId: 'session', serverId: 'home' },
        ];
        const headers = buildSessionListProjectHeaderViewModels({
            listItems,
            workspaceRefs: [],
        });
        const { rows, groups } = projectSessionsLibraryRows(listItems, () => null, false, headers);

        expect(rows[0]?.projectTitle).toBe('Storefront');
        expect(groups).toEqual([{ key: 'project', title: 'Storefront' }]);
    });

    it('names the Session’s own Project when it sits under a Section, in both Group by modes', () => {
        const serverId = 'home';
        const projectKey = { serverId, projectKey: 'storefront' };
        const section = buildSessionSectionGroupKey({ serverId, sectionId: 'release' });
        const listItems: readonly SessionListIndexItem[] = [
            { type: 'header', headerKind: 'folder', groupKey: section, serverId, folderId: 'release', folderDepth: 0, title: 'Release' },
            { type: 'session', sessionId: 'cart', serverId, projectKey, groupKey: section },
            { type: 'session', sessionId: 'notes', serverId, groupKey: section,
                fallbackGroupDisplay: { groupKey: 'notes-group', title: 'field-notes' } },
        ];
        const headers = {
            projectHeaderViewModelByGroupKey: new Map(),
            projectDisplayByKey: new Map([[projectGroupIdentityKey(projectKey),
                { project: projectKey, baseline: null, title: 'storefront', hasCustomLabel: false }]]),
        };
        for (const grouped of [false, true]) {
            const { rows } = projectSessionsLibraryRows(listItems, () => null, false, headers, undefined, grouped);
            expect(rows.map(row => row.projectTitle)).toEqual(['storefront', 'field-notes']);
        }
    });
});

describe('Sessions table facts', () => {
    it('shows the admitted model selection for the row’s Agent', () => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const ref = { source: 'native', agentTargetKey, modelId: 'gpt-5.6-luna' } as const;
        const row = { agentTargetKey, [SESSION_OWNER_METADATA_PROJECTION]: {
            ownerMetadataView: { modelSelectionIntentV2: { v: 2, updatedAt: 20, ref } },
        } };
        expect(readSessionListDisplayModelId(row)).toBe('gpt-5.6-luna');
        expect(readSessionListDisplayModelId({})).toBeNull();
    });

    it('shows elapsed duration only when the owner observed an end', () => {
        const guardState = { kind: 'stopped', at: 5_000, rule: 'idle_sessions' } as const;
        expect(readSessionListEndedDurationMs({ createdAt: 1_000, active: false, guardState })).toBe(4_000);
        expect(readSessionListEndedDurationMs({ createdAt: 1_000, active: true, guardState })).toBeNull();
        expect(readSessionListEndedDurationMs({ createdAt: 1_000, active: false })).toBeNull();
    });
});
