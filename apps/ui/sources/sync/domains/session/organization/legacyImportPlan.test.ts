import { describe, expect, it } from 'vitest';

import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    SESSION_ORGANIZATION_MAX_ID_LENGTH,
    SESSION_ORGANIZATION_SNAPSHOT_VERSION,
} from '@happier-dev/protocol/sessions/organization/constants';

import {
    buildLegacySessionOrganizationImportPlan,
    stripImportedLegacySessionOrganizationSettingsForServer,
} from './legacyImportPlan';

describe('buildLegacySessionOrganizationImportPlan', () => {
    it('imports stored folders with extra fields and emits canonical requests and remaining settings', () => {
        const workspace = { t: 'workspaceScope', serverId: 'srv_identity', machineId: 'machine-a', rootPath: '/repo' };
        const folder = { id: 'folder-a', workspace, parentId: null, name: 'Planning', createdAt: 1, updatedAt: 2 };
        const otherFolder = { ...folder, id: 'folder-other', workspace: { ...workspace, serverId: 'other-server' } };
        const rawSettings = {
            sessionFoldersV1: {
                v: 1,
                savedBy: 'old-client',
                folders: [folder, otherFolder].map((entry) => ({
                    ...entry,
                    savedBy: 'old-client',
                    workspace: { ...entry.workspace, displayPath: '/repo' },
                })),
            },
        };
        const plan = buildLegacySessionOrganizationImportPlan({ serverId: 'srv_identity', rawSettings });
        expect(plan.request.folders).toEqual([{
            folderId: 'folder-a', folderKey: 'folder-a', parentFolderId: null, parentFolderKey: null, sortKey: null,
            display: { t: 'plain', v: { name: 'Planning', workspace } },
        }]);
        expect(stripImportedLegacySessionOrganizationSettingsForServer({ serverId: 'srv_identity', rawSettings }))
            .toEqual({ sessionFoldersV1: { v: 1, folders: [otherFolder] } });
        expect(buildLegacySessionOrganizationImportPlan({ serverId: 'srv_identity', rawSettings: {
            sessionFoldersV1: { v: 1, folders: [{ ...folder, workspace: undefined }] },
        } }).request.folders).toEqual([]);
    });
    it('marks a brought tag with the key prefix "from-0.2:", which 0.2 writes too: change it in both or not at all', () => {
        const rawSettings = { sessionTagsV1: { 'srv_identity:session-a': ['urgent', 'review'] } };
        const plan = (key?: string) => buildLegacySessionOrganizationImportPlan({ serverId: 'srv_identity', rawSettings, existingSnapshot: key === undefined ? null : {
            schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 1, pins: [], folders: [], folderAssignments: [], tagAssignments: [], orderEntries: [], labels: [],
            tags: [{ tagId: 'tag_1', tagKey: key, sortKey: null, display: { t: 'plain', v: { label: 'urgent' } },
                displayState: { status: 'available', value: { label: 'urgent' } }, archivedAt: null, createdAt: 1, updatedAt: 1 }],
        } });
        expect(plan().request.tags.map(tag => tag.tagKey)).toEqual([expect.stringMatching(/^from-0\.2:tag_/u), expect.stringMatching(/^from-0\.2:tag_/u)]);
        // Released 0.2 used the name as the key. A tag made by hand has its own id there, whatever it is called.
        expect(['from-0.2:tag_1', 'urgent', 'tag_1'].map(key => plan(key).tagsBroughtBefore)).toEqual([true, true, false]);
    });
    it('converts current-server legacy account settings into a session organization import request', () => {
        const plan = buildLegacySessionOrganizationImportPlan({
            serverId: 'srv_identity',
            rawSettings: {
                pinnedSessionKeysV1: [
                    'srv_identity:session-a',
                    'other-server:session-other',
                    'session-b',
                    'srv_identity:session-a',
                ],
                sessionFoldersV1: {
                    v: 1,
                    folders: [
                        {
                            id: 'folder-a',
                            workspace: {
                                t: 'workspaceScope',
                                serverId: 'srv_identity',
                                machineId: 'machine-a',
                                rootPath: '/repo',
                            },
                            parentId: null,
                            name: 'Planning',
                            createdAt: 1,
                            updatedAt: 2,
                            sortKey: 'folder-sort',
                        },
                        {
                            id: 'folder-other',
                            workspace: {
                                t: 'workspaceScope',
                                serverId: 'other-server',
                                machineId: 'machine-b',
                                rootPath: '/other',
                            },
                            parentId: null,
                            name: 'Other',
                            createdAt: 1,
                            updatedAt: 2,
                        },
                    ],
                },
                sessionTagsV1: {
                    'srv_identity:session-a': ['urgent', 'review', 'urgent'],
                    'session-b': ['review'],
                    'other-server:session-other': ['ignored'],
                },
                sessionListGroupOrderV1: {
                    [PINNED_GROUP_KEY_V1]: ['srv_identity:session-b', 'folder:folder-a'],
                    'server:srv_identity:active:project:p1': ['srv_identity:session-a', 'other-server:session-other'],
                    'server:other-server:active:project:p2': ['other-server:session-other'],
                },
                sessionWorkspaceOrderV1: {
                    'server:srv_identity:workspaces': ['workspace:/repo', 'workspace:/repo-b'],
                    'server:other-server:workspaces': ['workspace:/other'],
                },
                workspaceLabelsV1: {
                    'server:srv_identity:workspaces': 'Primary',
                    'server:other-server:workspaces': 'Other',
                },
            },
        });

        expect(plan.hasLegacyOrganizationSettings).toBe(true);
        expect(plan.hasImportableLegacyOrganization).toBe(true);
        expect(plan.request.pins).toEqual([
            { sessionId: 'session-a', sortKey: '00000001' },
            { sessionId: 'session-b', sortKey: '00000003' },
        ]);
        expect(plan.request.folders).toEqual([
            {
                folderId: 'folder-a',
                folderKey: 'folder-a',
                parentFolderId: null,
                parentFolderKey: null,
                sortKey: 'folder-sort',
                display: {
                    t: 'plain',
                    v: {
                        name: 'Planning',
                        workspace: {
                            t: 'workspaceScope',
                            serverId: 'srv_identity',
                            machineId: 'machine-a',
                            rootPath: '/repo',
                        },
                    },
                },
            },
        ]);
        const [urgent, review] = plan.request.tags.map(tag => tag.tagId);
        expect(plan.request.tags).toEqual([
            { tagId: urgent, tagKey: `from-0.2:${urgent}`, sortKey: '00000001', display: { t: 'plain', v: { label: 'urgent' } } },
            { tagId: review, tagKey: `from-0.2:${review}`, sortKey: '00000002', display: { t: 'plain', v: { label: 'review' } } },
        ]);
        expect([urgent, review]).toEqual([expect.stringMatching(/^tag_[0-9a-f]+$/u), expect.stringMatching(/^tag_[0-9a-f]+$/u)]);
        expect(urgent).not.toBe(review);
        expect(plan.tagAssignments).toEqual([
            { sessionId: 'session-a', tagIds: [urgent, review] },
            { sessionId: 'session-b', tagIds: [review] },
        ]);
        expect(plan.request.tagAssignments).toEqual(plan.tagAssignments);
        expect(plan.request.orderEntries).toEqual(expect.arrayContaining([
            {
                scopeKind: 'pinned',
                scopeKey: 'pins',
                itemKind: 'session',
                itemKey: 'session-b',
                sortKey: '00000001',
            },
            {
                scopeKind: 'pinned',
                scopeKey: 'pins',
                itemKind: 'folder',
                itemKey: 'folder-a',
                sortKey: '00000002',
            },
            {
                scopeKind: 'group',
                scopeKey: 'server:srv_identity:active:project:p1',
                itemKind: 'session',
                itemKey: 'session-a',
                sortKey: '00000001',
            },
            {
                scopeKind: 'workspace',
                scopeKey: 'srv_identity',
                itemKind: 'workspace',
                itemKey: '/repo',
                sortKey: '00000001',
            },
        ]));
        expect(plan.request.labels).toEqual([
            {
                labelKind: 'workspace',
                scopeKey: 'server:srv_identity:workspaces',
                display: { t: 'plain', v: { label: 'Primary' } },
            },
        ]);
    });

    it('maps oversized legacy folder ids to provider-safe ids while preserving legacy keys, and keeps a long tag name out of its id', () => {
        const longFolderId = `folder-${'f'.repeat(240)}`;
        const longChildFolderId = `child-${'c'.repeat(240)}`;
        const longTagId = `tag-${'t'.repeat(240)}`;
        const longSortKey = 's'.repeat(240);

        const plan = buildLegacySessionOrganizationImportPlan({
            serverId: 'srv_identity',
            rawSettings: {
                sessionFoldersV1: {
                    v: 1,
                    folders: [
                        {
                            id: longFolderId,
                            workspace: {
                                t: 'workspaceScope',
                                serverId: 'srv_identity',
                                machineId: 'machine-a',
                                rootPath: '/repo',
                            },
                            parentId: null,
                            name: 'Long folder',
                            createdAt: 10,
                            updatedAt: 20,
                            sortKey: longSortKey,
                        },
                        {
                            id: longChildFolderId,
                            workspace: {
                                t: 'workspaceScope',
                                serverId: 'srv_identity',
                                machineId: 'machine-a',
                                rootPath: '/repo',
                            },
                            parentId: longFolderId,
                            name: 'Long child',
                            createdAt: 11,
                            updatedAt: 21,
                        },
                    ],
                },
                sessionTagsV1: {
                    'srv_identity:session-a': [longTagId],
                },
                sessionListGroupOrderV1: {
                    [`folder:${longFolderId}`]: [`folder:${longChildFolderId}`, 'srv_identity:session-a'],
                },
            },
        });

        const [folder, childFolder] = plan.request.folders;
        if (!folder || !childFolder) {
            throw new Error('expected long legacy folders to be importable');
        }
        const folderId = folder.folderId;
        const childFolderId = childFolder.folderId;
        if (!folderId || !childFolderId) {
            throw new Error('expected long legacy folders to have provider-safe ids');
        }
        expect(folderId).not.toBe(longFolderId);
        expect(folderId.length).toBeLessThanOrEqual(SESSION_ORGANIZATION_MAX_ID_LENGTH);
        expect(folder).toEqual(expect.objectContaining({
            folderKey: longFolderId,
            parentFolderId: null,
            parentFolderKey: null,
            sortKey: '00000001',
        }));
        expect(childFolderId).not.toBe(longChildFolderId);
        expect(childFolderId.length).toBeLessThanOrEqual(SESSION_ORGANIZATION_MAX_ID_LENGTH);
        expect(childFolder).toEqual(expect.objectContaining({
            folderKey: longChildFolderId,
            parentFolderId: folderId,
            parentFolderKey: longFolderId,
        }));

        const [tag] = plan.request.tags;
        if (!tag) {
            throw new Error('expected long legacy tag to be importable');
        }
        const tagId = tag.tagId;
        if (!tagId) {
            throw new Error('expected long legacy tag to have a provider-safe id');
        }
        expect(tagId).not.toBe(longTagId);
        expect(tagId.length).toBeLessThanOrEqual(SESSION_ORGANIZATION_MAX_ID_LENGTH);
        expect(tag).toEqual(expect.objectContaining({
            tagKey: `from-0.2:${tagId}`,
            display: { t: 'plain', v: { label: longTagId } },
        }));
        expect(plan.request.tagAssignments).toEqual([{ sessionId: 'session-a', tagIds: [tagId] }]);
        expect(plan.request.orderEntries).toEqual([
            { scopeKind: 'group', scopeKey: `folder:${folderId}`, itemKind: 'folder', itemKey: childFolderId, sortKey: '00000001' },
            { scopeKind: 'group', scopeKey: `folder:${folderId}`, itemKind: 'session', itemKey: 'session-a', sortKey: '00000002' },
        ]);
    });

    it('keeps legacy settings marked as handled when an existing snapshot already owns every importable category', () => {
        const plan = buildLegacySessionOrganizationImportPlan({
            serverId: 'srv_identity',
            rawSettings: {
                pinnedSessionKeysV1: ['srv_identity:session-a'],
                sessionTagsV1: { 'srv_identity:session-a': ['urgent'] },
                sessionListGroupOrderV1: {
                    [PINNED_GROUP_KEY_V1]: ['srv_identity:session-a'],
                },
                workspaceLabelsV1: {
                    'server:srv_identity:workspaces': 'Primary',
                },
            },
            existingSnapshot: {
                schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
                version: 1,
                pins: [{
                    sessionId: 'session-a',
                    sortKey: null,
                    pinnedAt: 1,
                    listPinned: true,
                    railPinned: false,
                }],
                folders: [],
                folderAssignments: [],
                tags: [{
                    tagId: 'tag_1',
                    tagKey: 'tag_1',
                    sortKey: null,
                    display: { t: 'plain', v: { label: 'urgent' } },
                    displayState: { status: 'available', value: { label: 'urgent' } },
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
                tagAssignments: [{
                    sessionId: 'session-a',
                    tagIds: ['tag_1'],
                }],
                orderEntries: [{
                    scopeKind: 'pinned',
                    scopeKey: 'pins',
                    itemKind: 'session',
                    itemKey: 'session-a',
                    sortKey: '00000001',
                }],
                labels: [{
                    labelKind: 'workspace',
                    scopeKey: 'server:srv_identity:workspaces',
                    display: null,
                    displayState: { status: 'available', value: null },
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
            },
        });

        expect(plan.hasLegacyOrganizationSettings).toBe(true);
        expect(plan.hasImportableLegacyOrganization).toBe(false);
        expect(plan.request).toEqual({
            pins: [],
            folders: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        });
        expect(plan.tagAssignments).toEqual([]);
    });

    it('keeps tag assignments importable when a retry snapshot has tags but not assignments', () => {
        const plan = buildLegacySessionOrganizationImportPlan({
            serverId: 'srv_identity',
            rawSettings: {
                sessionTagsV1: {
                    'srv_identity:session-a': ['urgent', 'review'],
                    'srv_identity:session-b': ['urgent'],
                },
            },
            existingSnapshot: {
                schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
                version: 2,
                pins: [],
                folders: [],
                folderAssignments: [],
                tags: [
                    {
                        tagId: 'tag_1',
                        tagKey: 'tag_1',
                        sortKey: '00000001',
                        display: { t: 'plain', v: { label: 'urgent' } },
                        displayState: { status: 'available', value: { label: 'urgent' } },
                        archivedAt: null,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                    {
                        tagId: 'tag_2',
                        tagKey: 'tag_2',
                        sortKey: '00000002',
                        display: { t: 'plain', v: { label: 'review' } },
                        displayState: { status: 'available', value: { label: 'review' } },
                        archivedAt: null,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
                tagAssignments: [
                    {
                        sessionId: 'session-a',
                        tagIds: ['tag_1'],
                    },
                ],
                orderEntries: [],
                labels: [],
            },
        });

        expect(plan.hasLegacyOrganizationSettings).toBe(true);
        expect(plan.hasImportableLegacyOrganization).toBe(true);
        expect(plan.request.tags).toEqual([]);
        expect(plan.request.tagAssignments).toEqual([
            { sessionId: 'session-a', tagIds: ['tag_1', 'tag_2'] },
            { sessionId: 'session-b', tagIds: ['tag_1'] },
        ]);
        expect(plan.tagAssignments).toEqual([
            { sessionId: 'session-a', tagIds: ['tag_1', 'tag_2'] },
            { sessionId: 'session-b', tagIds: ['tag_1'] },
        ]);
    });

    it('imports missing legacy items when an existing snapshot only partially owns a category', () => {
        const plan = buildLegacySessionOrganizationImportPlan({
            serverId: 'srv_identity',
            rawSettings: {
                pinnedSessionKeysV1: ['srv_identity:already-pinned', 'srv_identity:missing-pin'],
                sessionListGroupOrderV1: {
                    [PINNED_GROUP_KEY_V1]: ['srv_identity:already-ordered', 'srv_identity:missing-ordered'],
                },
                workspaceLabelsV1: {
                    'server:srv_identity:workspaces': 'Existing',
                    'server:srv_identity:active:project:p1': 'Missing',
                },
            },
            existingSnapshot: {
                schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
                version: 3,
                pins: [{
                    sessionId: 'already-pinned',
                    sortKey: '00000001',
                    pinnedAt: 1,
                    listPinned: true,
                    railPinned: false,
                }],
                folders: [],
                folderAssignments: [],
                tags: [],
                tagAssignments: [],
                orderEntries: [{
                    scopeKind: 'pinned',
                    scopeKey: 'pins',
                    itemKind: 'session',
                    itemKey: 'already-ordered',
                    sortKey: '00000001',
                }],
                labels: [{
                    labelKind: 'workspace',
                    scopeKey: 'server:srv_identity:workspaces',
                    display: null,
                    displayState: { status: 'available', value: null },
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
            },
        });

        expect(plan.hasLegacyOrganizationSettings).toBe(true);
        expect(plan.hasImportableLegacyOrganization).toBe(true);
        expect(plan.request.pins).toEqual([
            { sessionId: 'missing-pin', sortKey: '00000002' },
        ]);
        expect(plan.request.orderEntries).toEqual([
            {
                scopeKind: 'pinned',
                scopeKey: 'pins',
                itemKind: 'session',
                itemKey: 'missing-ordered',
                sortKey: '00000002',
            },
        ]);
        expect(plan.request.labels).toEqual([
            {
                labelKind: 'workspace',
                scopeKey: 'server:srv_identity:active:project:p1',
                display: { t: 'plain', v: { label: 'Missing' } },
            },
        ]);
    });

    it('strips only imported server-scope entries from legacy account settings', () => {
        const rawSettings = {
            analyticsOptOut: false,
            pinnedSessionKeysV1: [
                'srv_identity:session-a',
                'other-server:session-b',
            ],
            sessionFoldersV1: {
                v: 1,
                folders: [
                    {
                        id: 'folder-current',
                        workspace: {
                            t: 'workspaceScope',
                            serverId: 'srv_identity',
                            machineId: 'machine-a',
                            rootPath: '/repo',
                        },
                        parentId: null,
                        name: 'Current',
                        createdAt: 1,
                        updatedAt: 1,
                    },
                    {
                        id: 'folder-other',
                        workspace: {
                            t: 'workspaceScope',
                            serverId: 'other-server',
                            machineId: 'machine-b',
                            rootPath: '/other',
                        },
                        parentId: null,
                        name: 'Other',
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
            sessionTagsV1: {
                'srv_identity:session-a': ['current'],
                'other-server:session-b': ['other'],
            },
            sessionListGroupOrderV1: {
                [PINNED_GROUP_KEY_V1]: [
                    'srv_identity:session-a',
                    'other-server:session-b',
                    'folder:folder-current',
                ],
                'server:srv_identity:active:project:p1': ['srv_identity:session-a'],
                'server:other-server:active:project:p2': ['other-server:session-b'],
            },
            sessionWorkspaceOrderV1: {
                'server:srv_identity:workspaces': ['workspace:/repo'],
                'server:other-server:workspaces': ['workspace:/other'],
            },
            workspaceLabelsV1: {
                'server:srv_identity:workspaces': 'Current',
                'server:other-server:workspaces': 'Other',
            },
        };

        expect(stripImportedLegacySessionOrganizationSettingsForServer({
            serverId: 'srv_identity',
            rawSettings,
        })).toEqual({
            analyticsOptOut: false,
            pinnedSessionKeysV1: ['other-server:session-b'],
            sessionFoldersV1: {
                v: 1,
                folders: [
                    {
                        id: 'folder-other',
                        workspace: {
                            t: 'workspaceScope',
                            serverId: 'other-server',
                            machineId: 'machine-b',
                            rootPath: '/other',
                        },
                        parentId: null,
                        name: 'Other',
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
            sessionTagsV1: {
                'other-server:session-b': ['other'],
            },
            sessionListGroupOrderV1: {
                [PINNED_GROUP_KEY_V1]: ['other-server:session-b'],
                'server:other-server:active:project:p2': ['other-server:session-b'],
            },
            sessionWorkspaceOrderV1: {
                'server:other-server:workspaces': ['workspace:/other'],
            },
            workspaceLabelsV1: {
                'server:other-server:workspaces': 'Other',
            },
        });
    });
});
