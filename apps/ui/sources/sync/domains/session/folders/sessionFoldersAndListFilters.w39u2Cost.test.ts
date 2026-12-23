import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import {
    buildSessionListRowViewModel,
    buildSessionListRowViewModels,
} from '@/components/sessions/shell/sessionListRowViewModels';
import {
    buildSessionListSelectionScopeSignature,
    createSessionListViewFilterDefaults,
    removeUnavailableSessionListFilterSelections,
    type SessionListSelectionScopeEligibility,
} from '@/components/sessions/shell/search/sessionListViewFilters';

import {
    applySessionFolderTreeToSessionListIndex,
    buildSessionFolderGroupKey,
} from './sessionListFolders';
import { buildSessionFolderAssignmentKey } from './assignmentKeys';
import { normalizeSessionListKeyParts } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import type { SessionFolderList, SessionFolderListItem, SessionFolderWorkspaceRefV1 } from './types';
import * as workspaceRefs from './workspaceRefs';

function makeRenderableSession(id: string): SessionListRenderableSession {
    return {
        id,
        encryptionMode: 'plain',
        seq: 1,
        createdAt: 100,
        updatedAt: 200,
        active: false,
        activeAt: 0,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: {
            name: `Session ${id}`,
            path: `/repo/${id}`,
            homeDir: '/repo',
            host: 'test.local',
            machineId: 'machine-a',
            branch: 'main',
        },
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

function buildFolderFixture(groupCount: number, foldersPerGroup: number) {
    const source: SessionListIndexItem[] = [];
    const folders: SessionFolderListItem[] = [];
    const assignmentsBySessionKey: Record<string, string> = {};

    for (let g = 0; g < groupCount; g += 1) {
        const rootPath = `/Users/dev/project-${g}`;
        const serverId = `server-${g % 3}`;
        const workspace: SessionFolderWorkspaceRefV1 = {
            t: 'workspaceScope',
            serverId,
            machineId: 'machine-a',
            rootPath,
        };
        source.push({
            type: 'header',
            title: `Project ${g}`,
            headerKind: 'project',
            groupKey: `project:${g}`,
            serverId,
            workspaceScopeHint: { serverId, machineId: 'machine-a', rootPath },
        });
        for (let f = 0; f < foldersPerGroup; f += 1) {
            const folderId = `f-${g}-${f}`;
            const parentId = f > 0 && f % 3 === 0 ? `f-${g}-${f - 1}` : null;
            folders.push({
                id: folderId,
                serverId,
                workspace,
                renderWorkspaceKey: `wl_${g}`,
                parentId,
                name: `Folder ${f}`,
                sortKey: `k${String(f).padStart(3, '0')}`,
                createdAt: 1,
                updatedAt: 1,
            });
            const sessionId = `s-${g}-${f}`;
            const keyParts = normalizeSessionListKeyParts(serverId, sessionId);
            source.push({
                type: 'session',
                sessionId,
                serverId,
                keyParts,
                storageKind: 'persisted',
                groupKey: `project:${g}`,
                groupKind: 'project',
            });
            assignmentsBySessionKey[buildSessionFolderAssignmentKey(serverId, sessionId, keyParts)] = folderId;
        }
    }

    const folderList: SessionFolderList = { v: 1, folders };
    return { source, folderList, assignmentsBySessionKey };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W39-U2 session folders, row view models & list filter cost contracts', () => {
    it.each([[20, 5], [40, 5], [20, 10]])('indexes %i Projects with %i folders each by workspace key', (groupCount, foldersPerGroup) => {
        const fixture = buildFolderFixture(groupCount, foldersPerGroup);
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const compareSpy = vi.spyOn(workspaceRefs, 'compareSessionFolderWorkspaceRefs');

        const result = applySessionFolderTreeToSessionListIndex({
            source: fixture.source,
            folders: fixture.folderList,
            assignmentsBySessionKey: fixture.assignmentsBySessionKey,
            collapsedGroupKeys: {},
        });
        const workspaceKeyCalls = stringifySpy.mock.calls.filter(([value]) =>
            Array.isArray(value) && value.length === 4 && value[1] === 'workspaceScope').length;
        const compareCalls = compareSpy.mock.calls.length;
        stringifySpy.mockRestore();
        compareSpy.mockRestore();

        const folderCount = groupCount * foldersPerGroup;
        expect(result.items).toHaveLength(groupCount + 2 * folderCount);
        const assignedSessions = result.items.flatMap(item => {
            if (item.type !== 'session' || item.groupKind !== 'folder' || (item.folderDepth ?? 0) < 1) return [];
            return [[buildSessionFolderAssignmentKey(item.serverId, item.sessionId, item.keyParts), item.folderId] as const];
        });
        expect(assignedSessions).toHaveLength(folderCount);
        expect(Object.fromEntries(assignedSessions)).toEqual(fixture.assignmentsBySessionKey);
        // A checkout tuple is needed at most once per folder to index it and once per Project to look it up.
        expect(workspaceKeyCalls).toBeLessThanOrEqual(groupCount + folderCount);
        expect(compareCalls).toBe(0);
    });

    it('keeps canonical folder group keys for root and escaped tuples', () => {
        const normalWs: SessionFolderWorkspaceRefV1 = {
            t: 'workspaceScope',
            serverId: 'server-a',
            machineId: 'machine-a',
            rootPath: '/Users/dev/repo',
        };
        expect(buildSessionFolderGroupKey({ serverId: 'server-a', workspace: normalWs, folderId: 'f1' }))
            .toBe(JSON.stringify(['folder-group', 'server-a', workspaceRefs.buildSessionFolderWorkspaceRefKey(normalWs), 'f1']));
        expect(buildSessionFolderGroupKey({ serverId: 'server-a', workspace: normalWs, folderId: null }))
            .toBe(JSON.stringify(['folder-group', 'server-a', workspaceRefs.buildSessionFolderWorkspaceRefKey(normalWs), null]));
        const escapedWs: SessionFolderWorkspaceRefV1 = {
            t: 'workspaceScope',
            serverId: 'srv"a',
            machineId: 'm\\1',
            rootPath: 'C:\\Users\\Dev\\"repo"',
        };
        expect(buildSessionFolderGroupKey({ serverId: 'srv"a', workspace: escapedWs, folderId: 'f\n1' }))
            .toBe(JSON.stringify(['folder-group', 'srv"a', workspaceRefs.buildSessionFolderWorkspaceRefKey(escapedWs), 'f\n1']));
    });

    it('preserves locked folders, collapsed folders, and parent-chain inclusion in applySessionFolderTreeToSessionListIndex', () => {
        const ws: SessionFolderWorkspaceRefV1 = {
            t: 'workspaceScope',
            serverId: 'server-a',
            machineId: 'machine-a',
            rootPath: '/repo/a',
        };
        const source: SessionListIndexItem[] = [
            {
                type: 'header',
                title: 'Project A',
                headerKind: 'project',
                groupKey: 'project:a',
                serverId: 'server-a',
                workspaceScopeHint: { serverId: 'server-a', machineId: 'machine-a', rootPath: '/repo/a' },
            },
            {
                type: 'session',
                sessionId: 'sess-in-locked-child',
                serverId: 'server-a',
                storageKind: 'persisted',
                groupKey: 'project:a',
                groupKind: 'project',
            },
            {
                type: 'session',
                sessionId: 'sess-root',
                serverId: 'server-a',
                storageKind: 'persisted',
                groupKey: 'project:a',
                groupKind: 'project',
            },
        ];
        const folders: SessionFolderList = {
            v: 1,
            folders: [
                {
                    id: 'locked-parent',
                    serverId: 'server-a',
                    workspace: null,
                    renderWorkspaceKey: 'wl',
                    parentId: null,
                    name: '',
                    createdAt: 1,
                    updatedAt: 1,
                    displayState: { status: 'locked', reason: 'account_key_unavailable' },
                },
                {
                    id: 'locked-child',
                    serverId: 'server-a',
                    workspace: null,
                    renderWorkspaceKey: 'wl',
                    parentId: 'locked-parent',
                    name: '',
                    createdAt: 1,
                    updatedAt: 1,
                    displayState: { status: 'locked', reason: 'account_key_unavailable' },
                },
                {
                    id: 'unrendered-locked',
                    serverId: 'server-b',
                    workspace: null,
                    renderWorkspaceKey: 'wl',
                    parentId: null,
                    name: '',
                    createdAt: 1,
                    updatedAt: 1,
                    displayState: { status: 'locked', reason: 'account_key_unavailable' },
                },
                {
                    id: 'visible-folder',
                    serverId: 'server-a',
                    workspace: ws,
                    renderWorkspaceKey: 'wl',
                    parentId: null,
                    name: 'Visible',
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
        };

        const result = applySessionFolderTreeToSessionListIndex({
            source,
            folders,
            assignmentsBySessionKey: {
                [buildSessionFolderAssignmentKey('server-a', 'sess-in-locked-child')]: 'locked-child',
            },
            collapsedGroupKeys: {},
        });

        const folderHeaderIds = result.items
            .filter((item): item is Extract<SessionListIndexItem, { type: 'header' }> => item.type === 'header' && item.headerKind === 'folder')
            .map((item) => [item.folderId, item.folderDepth]);
        expect(folderHeaderIds).toEqual([
            ['locked-parent', 0],
            ['locked-child', 1],
            ['unrendered-locked', 0],
            ['visible-folder', 0],
        ]);
        const sessionItems = result.items.filter((item): item is Extract<SessionListIndexItem, { type: 'session' }> => item.type === 'session');
        expect(sessionItems.map((s) => [s.sessionId, s.folderId, s.folderDepth])).toEqual([
            ['sess-in-locked-child', 'locked-child', 2],
            ['sess-root', null, 0],
        ]);
    });

    it('builds and caches 200 session list row view models with 0 JSON.stringify calls and exact field invalidation', () => {
        const project = { serverId: 'home-a', projectKey: 'pk-1' };
        const baseline = { id: 'ref-1', serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo/one', label: 'one', createdAtMs: 1 };
        const projectDisplayByKey = new Map([[projectGroupIdentityKey(project), { project, baseline, title: 'One', hasCustomLabel: false }]]);
        const groupProjectByGroupKey = new Map([['project:one', project]]);
        const listItems: Extract<SessionListIndexItem, { type: 'session' }>[] = Array.from({ length: 200 }, (_, i) => {
            const sessionId = `w39u2-row-${i}`;
            return {
                type: 'session',
                sessionId,
                serverId: 'home-a',
                keyParts: normalizeSessionListKeyParts('home-a', sessionId),
                storageKind: 'persisted',
                groupKey: 'project:one',
                groupKind: 'project',
                projectKey: project,
            };
        });
        const rowRenderableByKey = new Map<string, SessionListRenderableSession>();
        for (const item of listItems) {
            const key = buildSessionListServerScopedRowKey(item.serverId, item.sessionId)!;
            rowRenderableByKey.set(key, makeRenderableSession(item.sessionId));
        }

        const baseInput = {
            listItems,
            reachableSessionDisplayById: new Map(),
            rowRenderableByKey,
            relativeNowMs: 1_000,
            runtimeNowMs: 1_000,
            pinnedSessionKeys: new Set<string>(),
            sessionTags: {},
            selectedSessionId: null,
            showServerBadge: false,
            showPinnedServerBadge: false,
            rowContext: {
                enabled: true,
                identityDisplay: 'auto' as const,
                projectDisplayByKey,
                groupProjectByGroupKey,
            },
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const first = buildSessionListRowViewModels(baseInput);
        const second = buildSessionListRowViewModels(baseInput);
        const rowSignatureStringifyCalls = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg) && arg.length >= 20,
        ).length;
        const projectKeyStringifyCalls = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg) && arg[0] === 'project',
        ).length;
        stringifySpy.mockRestore();

        // Warm hit preserves exact object identity for every row
        expect(second.every((row, i) => row === first[i])).toBe(true);
        // Zero 38-field row signature JSON.stringify calls (was 400 for 2x200 rows)
        expect(rowSignatureStringifyCalls).toBe(0);
        // Project identity key resolved once per unique project per batch (was 1,600 for 2x200 rows)
        expect(projectKeyStringifyCalls).toBeLessThanOrEqual(2);

        // Verify nested rowContext invalidation (e.g. pluginContext, pullRequest, changes, statusWords)
        const item = listItems[0]!;
        const singleBase = {
            item,
            unscopedSelectionIsUnique: false,
            rowRenderableByKey,
            relativeNowMs: 1_000,
            runtimeNowMs: 1_000,
            pinnedSessionKeys: new Set<string>(),
            sessionTags: {},
            selectedSessionId: null,
            showServerBadge: false,
            showPinnedServerBadge: false,
            rowContext: {
                rowContextEnabled: true,
                rowContextIdentityDisplay: 'auto' as const,
                rowContextGroupServerId: 'home-a',
                rowContextGroupProjectKey: 'pk-1',
                rowContextGroupFallbackKey: null,
                rowContextBaseline: baseline,
                rowContextProjectTitle: 'One',
                rowContextProjectFaviconServerId: 'home-a',
                rowContextProjectFaviconMachineId: 'machine-a',
                rowContextProjectFaviconWorkspacePath: '/repo/one',
                rowContextStatusWords: false,
                rowDetailCurrentWork: true,
                rowDetailProgress: true,
                rowDetailProject: true,
                rowDetailBranch: true,
                rowDetailMachine: true,
                rowDetailPullRequest: true,
                rowDetailChanges: true,
            },
            scm: {
                pullRequestNumber: 42,
                pullRequestState: 'open' as const,
                pullRequestChecks: 'passing' as const,
                changedFiles: 3,
                linesAdded: 10,
                linesRemoved: 2,
            },
            pluginContext: 'ctx-a',
            pluginMark: 'mark-a',
        };
        const vm0 = buildSessionListRowViewModel(singleBase);
        expect(buildSessionListRowViewModel(singleBase)).toBe(vm0);
        expect(buildSessionListRowViewModel({ ...singleBase, pluginContext: 'ctx-b' })).not.toBe(vm0);
        expect(buildSessionListRowViewModel({ ...singleBase, pluginMark: 'mark-b' })).not.toBe(vm0);
        expect(buildSessionListRowViewModel({
            ...singleBase,
            scm: { ...singleBase.scm, changedFiles: 4 },
        })).not.toBe(vm0);
        expect(buildSessionListRowViewModel({
            ...singleBase,
            scm: { ...singleBase.scm, pullRequestChecks: 'failing' as const },
        })).not.toBe(vm0);
    });

    it('builds selection scope signature across 20 keystrokes at N=250 with 0 JSON.stringify calls and full collision resistance', () => {
        const homeIds = ['home-a', 'home-b', 'home-c'];
        const eligibleAudiences = Array.from({ length: 250 }, (_, i) => (
            i % 3 === 0
                ? { serverId: homeIds[i % 3]!, kind: 'outside_teams' as const }
                : i % 3 === 1
                    ? { serverId: homeIds[i % 3]!, kind: 'team' as const, teamId: `team-${i}` }
                    : { serverId: homeIds[i % 3]!, kind: 'group' as const, teamId: `team-${i}`, groupId: `group-${i}` }
        ));
        const eligibleTagIds = Array.from({ length: 250 }, (_, i) => ({
            serverId: homeIds[i % 3]!,
            tagId: `tag-${i}`,
        }));
        const projects = Array.from({ length: 250 }, (_, i) => ({
            serverId: homeIds[i % 3]!,
            projectKey: `proj-${i}`,
        }));
        const eligibility: SessionListSelectionScopeEligibility = {
            eligibleHomeServerIds: homeIds,
            eligibleAudiences,
            eligibleTagIds,
        };
        const filters = createSessionListViewFilterDefaults({
            homeServerIds: homeIds,
            audiences: { include: eligibleAudiences.slice(0, 125), exclude: eligibleAudiences.slice(125) },
            tagIds: { include: eligibleTagIds.slice(0, 125), exclude: eligibleTagIds.slice(125) },
            projects: { include: projects.slice(0, 125), exclude: projects.slice(125) },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const signatures = new Set<string>();
        for (let k = 0; k < 20; k += 1) {
            signatures.add(buildSessionListSelectionScopeSignature(
                { ...filters, searchQuery: `query-${k}` },
                eligibility,
            ));
        }
        const stringifyCalls = stringifySpy.mock.calls.length;
        stringifySpy.mockRestore();

        expect(signatures.size).toBe(20);
        // Was 45,020 JSON.stringify calls before W39-U2
        expect(stringifyCalls).toBe(0);

        // Collision resistance on control-character-bearing identities
        const sigA = buildSessionListSelectionScopeSignature(
            createSessionListViewFilterDefaults({
                homeServerIds: ['home\u0000one'],
                audiences: { include: [{ serverId: 'home\u0000one', kind: 'team', teamId: 'team' }], exclude: [] },
            }),
            {
                eligibleHomeServerIds: ['home\u0000one', 'home'],
                eligibleAudiences: [
                    { serverId: 'home\u0000one', kind: 'team', teamId: 'team' },
                    { serverId: 'home', kind: 'team', teamId: 'one\u0000team' },
                ],
                eligibleTagIds: [],
            },
        );
        const sigB = buildSessionListSelectionScopeSignature(
            createSessionListViewFilterDefaults({
                homeServerIds: ['home'],
                audiences: { include: [{ serverId: 'home', kind: 'team', teamId: 'one\u0000team' }], exclude: [] },
            }),
            {
                eligibleHomeServerIds: ['home\u0000one', 'home'],
                eligibleAudiences: [
                    { serverId: 'home\u0000one', kind: 'team', teamId: 'team' },
                    { serverId: 'home', kind: 'team', teamId: 'one\u0000team' },
                ],
                eligibleTagIds: [],
            },
        );
        expect(sigA).not.toBe(sigB);

        // removeUnavailableSessionListFilterSelections uses 0 JSON.stringify when no changes occur
        const spy2 = vi.spyOn(JSON, 'stringify');
        const unchanged = removeUnavailableSessionListFilterSelections(filters, {
            deletedAudiences: [{ serverId: 'home-z', kind: 'team', teamId: 'missing' }],
            deletedTagIds: [{ serverId: 'home-z', tagId: 'missing' }],
        });
        expect(spy2.mock.calls.length).toBe(0);
        spy2.mockRestore();
        expect(unchanged).toBe(filters);
    });
});
