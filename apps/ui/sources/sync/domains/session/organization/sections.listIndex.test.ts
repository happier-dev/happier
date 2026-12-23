import { renderSessionFolderTreeFixture } from '@/dev/testkit/fixtures/sessionFolderTree';
import { describe, expect, it } from 'vitest';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import * as folderPlacement from '@/sync/domains/session/folders/sessionListFolders';
import { nestSessionListReports } from '@/sync/domains/session/listing/nestSessionListReports';
import { buildSessionOrganizationServerKey, buildSessionOrganizationSessionKey } from './keys';
import { buildSessionSectionGroupKey, projectSessionFolderSubtreeMembership, readLegacySessionFolderGroupScope,
    readLegacySessionSectionGroupAddress, readSessionSectionGroupAddress, type SessionSection } from './sections';

describe('Session folder list projection', () => {
    it('requires proved exclusion before describing an unrendered Section member as outside the view', () => {
        const section = (serverId: string, sectionId: string, parentId?: string): SessionSection => ({
            address: { serverId, sectionId }, sortKey: null, parentId,
            display: { status: 'available', value: { name: sectionId, icon: null } },
        });
        const parent = section('home-a', 'parent');
        const child = section('home-a', 'legacy', 'parent');
        const archived = section('home-a', 'archive');
        const unresolvedHome = section('home-b', 'archive');
        const memberKey = buildSessionOrganizationSessionKey('home-a', 'no-display');
        const archivedKey = buildSessionOrganizationSessionKey('home-a', 'archived');
        const memberKeys = {
            [buildSessionOrganizationServerKey('home-a', 'legacy')]: [memberKey],
            [buildSessionOrganizationServerKey('home-a', 'archive')]: [archivedKey],
            [buildSessionOrganizationServerKey('home-b', 'archive')]: [buildSessionOrganizationSessionKey('home-b', 'archived')],
        };
        const sections = [parent, child, archived, unresolvedHome];
        const completeMembershipByServerId = { 'home-a': true, 'home-b': true };
        const groupKey = (folder: SessionSection) => buildSessionSectionGroupKey(folder.address);
        const result = projectSessionFolderSubtreeMembership(sections, memberKeys, {
            groupsWithVisibleMembers: new Set(),
            groupsWithVisibleRuns: new Set(),
            completeMembershipByServerId,
            completeQueryHomeIds: new Set(['home-a']),
            queryMemberKeys: new Set([memberKey]),
        });
        expect(result.get(groupKey(child))?.outsideViewCount).toBeNull();
        expect(result.get(groupKey(parent))?.outsideViewCount).toBeNull();
        expect(result.get(groupKey(archived))?.outsideViewCount).toBe(1);
        expect(result.get(groupKey(unresolvedHome))?.outsideViewCount).toBeNull();

        const incompleteRoster = projectSessionFolderSubtreeMembership(sections, memberKeys, {
            groupsWithVisibleMembers: new Set(),
            groupsWithVisibleRuns: new Set(),
            completeMembershipByServerId: { ...completeMembershipByServerId, 'home-a': false },
            completeQueryHomeIds: new Set(['home-a']),
            queryMemberKeys: new Set([memberKey]),
        });
        expect(incompleteRoster.get(groupKey(archived))?.outsideViewCount).toBeNull();
    });

    it('reads the lead’s effective path while preserving the report’s own qualified folder assignment', () => {
        const accountFolder = (serverId: string, sectionId: string, name: string, parentId: string | null = null): SessionSection =>
            ({ address: { serverId, sectionId }, sortKey: null, parentId,
                display: { status: 'available', value: { name, icon: null } } });
        const sections = [
            accountFolder('home-a', 'release', 'Release'),
            accountFolder('home-a', 'hotfixes', 'Hotfixes', 'release'),
            accountFolder('home-a', 'inbox', 'Inbox'),
            accountFolder('home-b', 'hotfixes', 'Different Home'),
        ];
        const source = [
            { type: 'session', serverId: 'home-a', sessionId: 'lead' },
            { type: 'session', serverId: 'home-a', sessionId: 'report' },
        ] satisfies SessionListIndexItem[];
        const result = renderSessionFolderTreeFixture({ source, sections, assignmentsBySessionKey: {
            [buildSessionOrganizationSessionKey('home-a', 'lead')]: 'hotfixes',
            [buildSessionOrganizationSessionKey('home-a', 'report')]: 'inbox',
        } });
        const nested = nestSessionListReports([...result.items], (_serverId, sessionId) => sessionId === 'report'
            ? { manager: { sessionId: 'lead' } } : {});
        const report = nested.find(item => item.type === 'session' && item.sessionId === 'report');
        expect(report).toMatchObject({ type: 'session', folderId: 'inbox',
            groupKey: buildSessionSectionGroupKey(sections[1]!.address) });
        if (report?.type !== 'session') throw new Error('Expected the projected report');
        expect(folderPlacement.readSessionListFolderPlacement(result, report)).toEqual({
            assignedFolder: { serverId: 'home-a', folderId: 'inbox' },
            effectiveGroup: { kind: 'section', serverId: 'home-a', key: buildSessionSectionGroupKey(sections[0]!.address) },
            path: [
                { address: { serverId: 'home-a', folderId: 'release' }, title: 'Release' },
                { address: { serverId: 'home-a', folderId: 'hotfixes' }, title: 'Hotfixes' },
            ],
            withLead: true,
        });
        expect(folderPlacement.readSessionFolderPath(result, { serverId: 'home-b', folderId: 'hotfixes' })).toEqual([
            { address: { serverId: 'home-b', folderId: 'hotfixes' }, title: 'Different Home' },
        ]);
    });

    it('keeps the path of a retained Project folder whose parent is missing', () => {
        const project = { t: 'workspaceRef', serverId: 'home-a', workspaceRefId: 'project' } as const;
        const result = renderSessionFolderTreeFixture({
            sections: [{ address: { serverId: 'home-a', sectionId: 'spikes' }, sortKey: null, project,
                parentId: 'missing', display: { status: 'available', value: { name: 'Spikes', icon: null } } }],
            source: [
                { type: 'header', headerKind: 'project', serverId: 'home-a', title: 'Project', workspace: project },
                { type: 'session', serverId: 'home-a', sessionId: 'investigation', groupKind: 'project' },
            ],
            assignmentsBySessionKey: {
                [buildSessionOrganizationSessionKey('home-a', 'investigation')]: 'spikes',
            },
        });
        const session = result.items.find(item => item.type === 'session');
        if (session?.type !== 'session') throw new Error('Expected the projected Session');
        expect(folderPlacement.readSessionListFolderPlacement(result, session)).toEqual({
            assignedFolder: { serverId: 'home-a', folderId: 'spikes' },
            effectiveGroup: { kind: 'project', serverId: 'home-a', key: folderPlacement.buildSessionFolderGroupKey({
                workspace: project, serverId: 'home-a', folderId: null,
            }) },
            path: [{ address: { serverId: 'home-a', folderId: 'spikes' }, title: 'Spikes' }],
            withLead: false,
        });
    });

    it('reads only known qualified section scopes and keeps predecessor root wrappers read-only', () => {
        const address = { serverId: 'home-a', sectionId: 'section-a' };
        expect(readSessionSectionGroupAddress(buildSessionSectionGroupKey(address))).toEqual(address);
        const legacy = JSON.stringify(['folder-group', 'home-a', 'workspaceScope:home-a:machine:/path:with:colons', 'section-a']);
        expect(readLegacySessionSectionGroupAddress(legacy)).toEqual(address);
        expect(readSessionSectionGroupAddress(legacy)).toBeNull();
        const root = JSON.stringify(['folder-group', 'home-a', 'opaque workspace', null]);
        expect(readLegacySessionFolderGroupScope(root)).toEqual({ serverId: 'home-a', sectionId: null });
        expect(readLegacySessionSectionGroupAddress(root)).toBeNull();
        expect(readLegacySessionFolderGroupScope(JSON.stringify(['unknown', 'home-a', 'workspace', 'section-a']))).toBeNull();
    });

    it('files across Projects into a nested Section, while retaining same-id folders on different Homes', () => {
        const sections: SessionSection[] = [
            { address: { serverId: 'home-a', sectionId: 'nested' }, sortKey: 'a0', parentId: 'parent',
                display: { status: 'available', value: { name: 'Queue', icon: null } } },
            { address: { serverId: 'home-a', sectionId: 'parent' }, sortKey: 'a0',
                display: { status: 'available', value: { name: 'Legacy parent', icon: null } } },
            { address: { serverId: 'home-b', sectionId: 'nested' }, sortKey: 'a0',
                display: { status: 'available', value: { name: 'Other Account', icon: null } } },
            { address: { serverId: 'home-a', sectionId: 'locked' }, sortKey: 'a1',
                display: { status: 'locked', reason: 'account_key_unavailable' } },
        ];
        const firstProject: SessionListIndexItem = { type: 'header', headerKind: 'project', title: 'First',
            serverId: 'home-a', groupKey: 'canonical-project-first' };
        const secondProject: SessionListIndexItem = { type: 'header', headerKind: 'project', title: 'Second',
            serverId: 'home-a', groupKey: 'canonical-project-second' };
        const workspace = { t: 'workspaceScope', serverId: 'home-a', machineId: 'owner-machine', rootPath: '/actual/checkout' } as const;
        const source: SessionListIndexItem[] = [firstProject,
            { type: 'session', serverId: 'home-a', sessionId: 'first', groupKind: 'project', groupKey: firstProject.groupKey, workspace },
            { type: 'session', serverId: 'home-a', sessionId: 'unfiled', groupKind: 'project', groupKey: firstProject.groupKey },
            secondProject,
            { type: 'session', serverId: 'home-a', sessionId: 'second', groupKind: 'project', groupKey: secondProject.groupKey },
            { type: 'session', serverId: 'home-b', sessionId: 'first', groupKind: 'project', groupKey: 'other-home-project' },
        ];
        const result = renderSessionFolderTreeFixture({ source, sections, assignmentsBySessionKey: {
            [buildSessionOrganizationSessionKey('home-a', 'first')]: 'nested',
            [buildSessionOrganizationSessionKey('home-a', 'second')]: 'nested',
            [buildSessionOrganizationSessionKey('home-b', 'first')]: 'nested',
            [buildSessionOrganizationSessionKey('home-a', 'off-window')]: 'locked',
        } });
        const headers = result.items.filter((item): item is Extract<SessionListIndexItem, { type: 'header' }> => item.type === 'header' && item.headerKind === 'folder');
        expect(headers.map(item => [item.serverId, item.folderId, item.folderDepth])).toEqual([
            ['home-a', 'parent', 0], ['home-a', 'nested', 1], ['home-a', 'locked', 0], ['home-b', 'nested', 0],
        ]);
        expect(headers.every(item => item.workspace === undefined && item.workspaceScopeHint == null)).toBe(true);
        expect(headers[2]?.displayState).toEqual({ status: 'locked', reason: 'account_key_unavailable' });
        expect(headers[2]?.title).toBe('');
        expect(headers[2]?.eligibleCount).toBeUndefined(); // No loaded rows is not proof of zero members.
        const first = result.items.find(item => item.type === 'session' && item.serverId === 'home-a' && item.sessionId === 'first');
        expect(first).toMatchObject({ groupKind: 'folder', folderId: 'nested', folderDepth: 2,
            groupKey: buildSessionSectionGroupKey(sections[0]!.address), workspace });
        expect(result.items.flatMap(item => item.type === 'session' && item.groupKey === buildSessionSectionGroupKey(sections[0]!.address)
            ? [item.sessionId] : [])).toEqual(['first', 'second']);
        expect(result.items).toContain(firstProject);
        expect(result.items).toContain(secondProject);
        expect(result.items.find(item => item.type === 'session' && item.sessionId === 'unfiled')).toBe(source[2]);
        expect(headers.every(item => !item.groupKey?.includes('/actual/checkout'))).toBe(true);
    });

    it('keeps unfiled corpus references and does not invent unavailable definition membership', () => {
        const source: SessionListIndexItem[] = [
            { type: 'header', headerKind: 'date', title: 'Today', groupKey: 'today' },
            { type: 'session', serverId: 'home-a', sessionId: 'unfiled', groupKind: 'date', groupKey: 'today' },
        ];
        expect(renderSessionFolderTreeFixture({ source, sections: [], assignmentsBySessionKey: {} }).items).toEqual(source);
        const result = renderSessionFolderTreeFixture({ source, sections: [], assignmentsBySessionKey: {
            [buildSessionOrganizationSessionKey('home-a', 'unfiled')]: 'not-loaded',
        } });
        expect(result.items).toEqual([source[0], { ...source[1], folderId: 'not-loaded' }]);
        expect(result.items[1]).toMatchObject({ groupKind: 'date', groupKey: 'today' });
    });
});
