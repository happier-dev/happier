import { describe, expect, it } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { computeVisibleSessionListIndex as computeSessionListIndex, computeVisibleSessionListProjection } from './computeVisibleSessionListIndex';
import type { SessionListRenderableSession } from './sessionListRenderable';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionListProjectHeaderViewModels } from '@/components/sessions/shell/sessionListProjectHeaderViewModels';
import { resolveSessionListHeaderActionHandlers } from '@/components/sessions/shell/resolveSessionListHeaderActionHandlers';
import { resolveSessionListHeaderViewState } from '@/components/sessions/shell/resolveSessionListHeaderViewState';
import { readProjectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionProjectGroupingIdentity, resolveSessionProjectGroupingKeyParts, sessionProjectGroupingIdentityKey } from './sessionListProjectGroupingKeys';
import { parseDecryptedSessionMetadata } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { buildSessionListRowFilterFacts, buildWorkflowRunFilterFacts, matchSessionListRowLocalFilter, resolveWorkflowRunHomeCoverage } from './sessionListWorkFilter';
import { matchSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { buildSessionSectionGroupKey } from '../organization/sections';
import { applySessionFolderTreeToSessionListIndex } from '../folders/sessionListFolders';
import { filterCollapsedSessionListItems } from '@/components/sessions/shell/filterCollapsedSessionListItems';

const fixtureViewers = new Map([['home', 'account-1']]);
function computeVisibleSessionListIndex(input: Parameters<typeof computeSessionListIndex>[0]) {
    // The real collection runs under captured viewer custody; standalone projections supply that same fixture fact.
    return computeSessionListIndex({ viewerAccountIdByServerId: fixtureViewers, ...input });
}

const workspace = { t: 'workspaceScope', serverId: 'home', machineId: 'machine-1', rootPath: '/repo' } as const;
const projectGroupKey = sessionProjectGroupingIdentityKey(buildSessionProjectGroupingIdentity('home',
    resolveSessionProjectGroupingKeyParts({ machineId: 'machine-1', path: '/repo' })));
const source: SessionListIndexItem[] = [
    { type: 'header', headerKind: 'project', title: 'repo', groupKey: projectGroupKey, serverId: 'home', workspace,
        workspaceScopeHint: { serverId: 'home', machineId: 'machine-1', rootPath: '/repo' } },
    { type: 'session', sessionId: 'lead', serverId: 'home', groupKey: projectGroupKey, groupKind: 'project', workspace },
    { type: 'session', sessionId: 'step', serverId: 'home', groupKey: projectGroupKey, groupKind: 'project', workspace },
];
const resolveSessionRow = (_serverId: string | null | undefined, sessionId: string): SessionListRenderableSession => ({
    id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
    metadataVersion: 0, agentStateVersion: 0, thinking: false, thinkingAt: 0,
    encryptionMode: 'plain',
    metadata: { machineId: 'machine-1', path: '/repo' },
    ...(sessionId === 'step' ? { origin: { kind: 'run_step', runId: 'manual' } } : {}),
});

function summary(id: string, startedBy: 'user' | 'trigger' | 'agent', attentionRequired = false) {
    return { ...createWorkflowRunSummaryFixture({ id, attentionRequired, ownerAccountId: 'account-1' }), startedBy,
        where: { machineId: 'machine-1', directory: '/repo' },
        stepProgress: { completed: 1, total: 3 },
    };
}

function compute(show: readonly ('sessions' | 'runs')[] = ['sessions', 'runs'], startedBy: ('you' | 'triggers' | 'agents')[] = ['you']) {
    return computeVisibleSessionListIndex({
        source, resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
        presentation: { enabled: false, presentation: 'grouped' },
        workFilter: normalizeSessionListFilterV1({ show, startedBy, homeServerIds: ['home'] }),
        workflowRuns: [summary('manual', 'user'), summary('quiet-trigger', 'trigger'), summary('needs-you', 'agent', true)]
            .map((run) => ({ serverId: 'home', summary: run })),
    })!;
}

describe('computeVisibleSessionListIndex workflow Runs', () => {
    const section = (folderId: string, folderDepth = 0, serverId = 'home') => ({
        type: 'header', headerKind: 'folder', serverId, title: folderId, folderId, folderDepth,
        groupKey: buildSessionSectionGroupKey({ serverId, sectionId: folderId }),
    } as const);

    it('keeps filed Sessions and Runs in collapsible Sections above unfiled recent activity', () => {
        const folder = section('Delivery');
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const project = (workflowRuns: NonNullable<Parameters<typeof computeVisibleSessionListIndex>[0]['workflowRuns']>) =>
            computeVisibleSessionListIndex({
                source: [
                    folder,
                    { type: 'session', sessionId: 'filed', serverId: 'home', groupKey: folder.groupKey,
                        groupKind: 'folder', folderId: folder.folderId, folderDepth: 1 },
                    ...source.slice(0, 2),
                ],
                resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                sessionListLayoutChoice: 'recent_activity',
                presentation: { enabled: true, presentation: 'grouped', selectedServerIds: ['home'] },
                workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home'] }),
                workflowRuns,
                workflowFolderAssignments: { serverId: 'home', assignments: { [definitionId]: folder.folderId } },
            })!;
        const timeline = [
            expect.objectContaining({ type: 'header', headerKind: 'date' }),
            expect.objectContaining({ type: 'session', sessionId: 'lead', groupKind: 'date' }),
        ];
        const filedRows = [
            expect.objectContaining({ type: 'header', headerKind: 'folder', groupKey: folder.groupKey }),
            expect.objectContaining({ type: 'session', sessionId: 'filed', groupKey: folder.groupKey }),
        ];
        expect(project([])).toEqual([...filedRows, ...timeline]);

        const mixed = project([{ serverId: 'home', summary: { ...summary('manual', 'user'), sourceArtifactId: definitionId } }]);
        expect(mixed).toHaveLength(5);
        expect(mixed.slice(0, 3)).toEqual(expect.arrayContaining([
            ...filedRows,
            expect.objectContaining({ type: 'workflow_run', runId: 'manual', groupKey: folder.groupKey }),
        ]));
        expect(mixed.slice(3)).toEqual(timeline);
        expect(filterCollapsedSessionListItems(mixed, { [folder.groupKey]: true })).toEqual([filedRows[0], ...timeline]);
    });

    it('hides an empty folder for a saved Sessions-only kind and restores it with All', () => {
        const empty = section('empty');
        const project = (show: readonly ('sessions' | 'runs')[]) => {
            const filter = normalizeSessionListFilterV1({ show, scope: 'all_accessible', homeServerIds: ['home'] });
            return computeVisibleSessionListIndex({
                source: [empty, ...source.slice(0, 2)], resolveSessionRow,
                hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                presentation: { enabled: false, presentation: 'grouped' }, workFilter: filter,
                spaceMembership: { filter, membership: { mode: 'filter_or_manual', tags: [] } },
            });
        };
        expect(project(['sessions'])).not.toContainEqual(expect.objectContaining(empty));
        expect(project(['sessions', 'runs'])).toContainEqual(expect.objectContaining(empty));
    });

    it('places a Run in its saved workflow’s qualified folder and retains its ancestry under Runs only', () => {
        const root = section('Delivery');
        const filed = section('Deploy', 1);
        const emptySibling = section('Empty', 1);
        const foreign = section('Deploy', 0, 'another-home');
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const fixture = { ...summary('manual', 'user'), sourceArtifactId: definitionId };
        const project = (folderId: string | null, serverId = 'home') => computeVisibleSessionListIndex({
            source: [foreign, root, filed, emptySibling, ...source.slice(0, 2)], resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home', 'another-home'] }),
            workflowRuns: [{ serverId: 'home', summary: fixture }],
            workflowFolderAssignments: { serverId, assignments: { [definitionId]: folderId } },
        });
        expect(project('Deploy')).toEqual([
            expect.objectContaining({ groupKey: root.groupKey }),
            expect.objectContaining({ groupKey: filed.groupKey }),
            expect.objectContaining({ type: 'workflow_run', groupKey: filed.groupKey, folderId: 'Deploy', folderDepth: 2 }),
        ]);
        for (const result of [project(null), project('Deploy', 'another-home')]) {
            expect(result?.filter(item => item.type === 'workflow_run')).toEqual([
                expect.objectContaining({ groupKey: projectGroupKey, groupKind: 'project' }),
            ]);
        }
    });

    it('shows a filed Project folder even when that Project has no Session in the window', () => {
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const delivery = { id: 'release', serverId: 'home', workspace: { ...workspace, rootPath: '/delivery' },
            parentId: null, name: 'Release', createdAt: 1, updatedAt: 1 } as const;
        const { foldersByHome, items } = applySessionFolderTreeToSessionListIndex({
            source: source.slice(0, 2), folders: { v: 1, folders: [delivery] }, assignmentsBySessionKey: {}, collapsedGroupKeys: {},
        });
        const result = computeVisibleSessionListIndex({
            source: items, foldersByHome, resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: { ...summary('manual', 'user'), sourceArtifactId: definitionId } }],
            workflowFolderAssignments: { serverId: 'home', assignments: { [definitionId]: delivery.id } },
        });
        expect(result).toEqual([
            expect.objectContaining({ type: 'header', headerKind: 'project', title: '/delivery' }),
            expect.objectContaining({ type: 'header', headerKind: 'folder', folderId: delivery.id }),
            expect.objectContaining({ type: 'workflow_run', folderId: delivery.id, groupKind: 'folder', workspace }),
        ]);
    });

    it('keeps one Project tree for Runs filed in imported and Project-scoped sibling folders', () => {
        const workspaceRefs = [{ id: 'checkout', serverId: 'home', machineId: workspace.machineId,
            rootPath: workspace.rootPath, projectKey: 'release-project', label: 'Release project', createdAtMs: 1 }];
        const folders = [
            { id: 'imported', serverId: 'home', workspace, parentId: null, name: 'Imported', createdAt: 1, updatedAt: 1 },
            { id: 'new-folder', serverId: 'home', workspace: { t: 'workspaceRef', serverId: 'home', workspaceRefId: 'release-project' },
                parentId: null, name: 'New folder', createdAt: 1, updatedAt: 1 },
        ] as const;
        const { foldersByHome, items } = applySessionFolderTreeToSessionListIndex({
            source: [], workspaceRefs, folders: { v: 1, folders }, assignmentsBySessionKey: {}, collapsedGroupKeys: {},
        });
        const workflowRuns = folders.map((folder, index) => ({ serverId: 'home', summary: {
            ...summary(`run-${folder.id}`, 'user'), sourceArtifactId: `10000000-0000-4000-8000-00000000000${index + 1}`,
        } }));
        const result = computeVisibleSessionListIndex({
            source: items, foldersByHome, resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workspaceRefsServerId: 'home', workspaceRefs,
            workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home'] }),
            workflowRuns,
            workflowFolderAssignments: { serverId: 'home', assignments: Object.fromEntries(workflowRuns.map(
                ({ summary }, index) => [summary.sourceArtifactId, folders[index]!.id],
            )) },
        })!;
        expect(result.filter(item => item.type === 'header' && item.headerKind === 'project')).toEqual([
            expect.objectContaining({ title: 'Release project', projectKey: { serverId: 'home', projectKey: 'release-project' } }),
        ]);
        expect(result.flatMap(item => item.type === 'header' && item.headerKind === 'folder' ? [item.folderId] : []).sort())
            .toEqual(['imported', 'new-folder']);
        expect(result.flatMap(item => item.type === 'workflow_run' ? [[item.runId, item.folderId]] : []).sort())
            .toEqual([['run-imported', 'imported'], ['run-new-folder', 'new-folder']]);

        const header = result.find((item): item is Extract<SessionListIndexItem, { type: 'header' }> =>
            item.type === 'header' && item.headerKind === 'project')!;
        const { projectHeaderViewModelByGroupKey } = buildSessionListProjectHeaderViewModels({ listItems: result, workspaceRefs });
        const headerViewState = resolveSessionListHeaderViewState({
            item: header, projectHeaderViewModelByGroupKey, collapsedKeys: {}, translateServerHeader: title => title,
        });
        const targets: Array<readonly [string, ReturnType<typeof readProjectGroupIdentityKey>]> = [];
        const actions = resolveSessionListHeaderActionHandlers({
            headerViewState,
            onOpenProject: () => {},
            onCreateSessionFromWorkspaceScope: () => {},
            onRenameWorkspace: ({ legacyWorkspaceKey }) => targets.push(['rename', readProjectGroupIdentityKey(legacyWorkspaceKey)]),
            onResetWorkspaceName: ({ legacyWorkspaceKey }) => targets.push(['reset', readProjectGroupIdentityKey(legacyWorkspaceKey)]),
            onToggleCollapse: () => {},
        });
        actions?.onRename();
        actions?.onReset();
        expect(targets).toEqual([
            ['rename', { serverId: 'home', projectKey: 'release-project' }],
            ['reset', { serverId: 'home', projectKey: 'release-project' }],
        ]);
    });

    it('keeps held kind availability before kind selection and applies the selected Space membership', () => {
        const project = (spaceMembership?: Parameters<typeof computeVisibleSessionListProjection>[0]['spaceMembership']) =>
            computeVisibleSessionListProjection({
                source: source.slice(0, 2), resolveSessionRow, discoverAvailableKinds: true,
                hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                presentation: { enabled: false, presentation: 'grouped' },
                viewerAccountIdByServerId: fixtureViewers,
                workFilter: normalizeSessionListFilterV1({ show: ['sessions'], scope: 'all_accessible', homeServerIds: ['home'] }),
                workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
                spaceMembership,
            });
        expect(project()).toMatchObject({ availableKinds: ['sessions', 'runs'] });
        expect(project().items?.filter(item => item.type === 'workflow_run')).toEqual([]);
        expect(project({ filter: normalizeSessionListFilterV1({ show: ['runs'], scope: 'all_accessible', homeServerIds: ['home'] }),
            membership: { mode: 'manual_only', tags: [] } })).toMatchObject({ availableKinds: [] });
    });

    it('discovers both held Kinds before a saved Space draft kind choice', () => {
        const filter = normalizeSessionListFilterV1({ show: ['runs'], scope: 'all_accessible', homeServerIds: ['home'] });
        const projection = computeVisibleSessionListProjection({
            source: source.slice(0, 2), resolveSessionRow, viewerAccountIdByServerId: fixtureViewers, discoverAvailableKinds: true,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' }, workFilter: filter,
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
            spaceMembership: { filter, membership: { mode: 'filter_or_manual', tags: [] } },
        });
        expect(projection.availableKinds).toEqual(['sessions', 'runs']);
        expect(projection.items?.filter(item => item.type === 'session')).toEqual([]);
        expect(projection.items?.filter(item => item.type === 'workflow_run')).toEqual([
            expect.objectContaining({ runId: 'manual' }),
        ]);
    });

    it.each(['user', 'agent'] as const)('keeps an authoritative %s Run in Needs you from permission through review, then removes the settled hold', (startedBy) => {
        const project = (state: 'running' | 'waiting_for_review' | 'succeeded', attentionRequired: boolean) => computeVisibleSessionListIndex({
            source: source.slice(0, 2), resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'top', attentionPlacement: { mode: 'global' },
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], startedBy: ['you', 'agents'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: createWorkflowRunSummaryFixture({ id: 'review-run',
                ownerAccountId: 'account-1', startedBy, origin: { kind: 'direct', originSessionId: 'lead' }, state, attentionRequired,
                invocationAttentionRequired: attentionRequired }) }],
        })!;
        for (const state of ['running', 'waiting_for_review'] as const) {
            const result = project(state, true);
            expect(result).toEqual(expect.arrayContaining([
                expect.objectContaining({ type: 'header', headerKind: 'attention' }),
                expect.objectContaining({ type: 'workflow_run', runId: 'review-run', groupKind: 'attention' }),
            ]));
            expect(result.filter(row => row.type === 'workflow_run')).toEqual([
                expect.objectContaining({ runId: 'review-run', groupKind: 'attention' }),
            ]);
            expect(result.find(row => row.type === 'workflow_run')).not.toHaveProperty('reportsDepth');
        }
        expect(project('succeeded', false).some(row => row.type === 'header' && row.headerKind === 'attention')).toBe(false);
    });
    // LABPARITY-ACCEPT-F-1118 fix 5 (ruling 11-19): a step needing you got its own Needs-you row AND nested under its
    // promoted Run, so it was listed twice in Needs you.
    it.each(['both', 'top'] as const)('Run promoted to Needs you; its step needing you is listed once, under the Run (%s)', (placement) => {
        const needsYou = createSessionViewerFixture({ attention: {
            needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } });
        const rows = computeVisibleSessionListIndex({
            source, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            resolveSessionRow: (serverId, sessionId) => ({ ...resolveSessionRow(serverId, sessionId), ...(sessionId === 'step' ? { viewer: needsYou } : {}) }),
            sessionListAttentionPlacementV1: placement, attentionPlacement: { mode: 'global' },
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], startedBy: ['you'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: { ...summary('manual', 'user', true), invocationAttentionRequired: true } }],
        })!;
        const step = rows.filter(row => row.type === 'session' && row.sessionId === 'step');
        expect(step).toEqual([expect.objectContaining({ groupKind: 'attention', reportsDepth: 1 })]);
        const headerIndex = rows.findIndex(row => row.type === 'header' && row.headerKind === 'attention');
        const nextHeader = rows.findIndex((row, index) => index > headerIndex && row.type === 'header');
        const band = rows.slice(headerIndex + 1, nextHeader < 0 ? undefined : nextHeader);
        expect(band.map(row => row.type === 'workflow_run' ? `run:${row.runId}` : row.type === 'session' ? `session:${row.sessionId}` : 'h'))
            .toEqual(['run:manual', 'session:step']);
        const folded = filterCollapsedSessionListItems(band, {});
        expect(folded).toEqual([
            expect.objectContaining({ type: 'workflow_run', runId: 'manual', reportsCollapsed: true, reportsCount: 1 }),
        ]);
        expect(folded[0]).not.toMatchObject({ reportsNeedYou: expect.any(Number) });
        expect(rows[headerIndex]).toMatchObject({ eligibleCount: band.length });
    });

    it.each(['user_action_required', 'permission_required'] as const)('carries a folded step request on its Run (%s)', reason => {
        const viewer = createSessionViewerFixture({ attention: {
            needsAttention: true, reasons: [reason], primary: reason, presentation: 'full',
        } });
        const rows = computeVisibleSessionListIndex({
            source: [source[0], source[2]], hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            nowMs: 100,
            resolveSessionRow: (serverId, sessionId) => ({
                ...resolveSessionRow(serverId, sessionId), viewer,
                hasPendingUserActionRequests: reason === 'user_action_required',
                hasPendingPermissionRequests: reason === 'permission_required',
                pendingRequestObservedAt: 100,
                currentRequestRef: { kind: reason === 'permission_required' ? 'permission' : 'question', requestId: 'request', turnId: 'turn' },
            }),
            sessionListAttentionPlacementV1: 'inPlace', attentionPlacement: { mode: 'global' },
            presentation: { enabled: false, presentation: 'grouped' },
            workflowRuns: [{ serverId: 'home', summary: { ...summary('manual', 'user'), state: 'running' } }],
        })!;
        expect(filterCollapsedSessionListItems(rows, {}).filter(row => row.type !== 'header')).toEqual([
            expect.objectContaining({ type: 'workflow_run', runId: 'manual', reportsCollapsed: true, reportsNeedYou: 1 }),
        ]);
    });

    it('keeps existing project order and appends new Run groups in first-seen order', () => {
        const group = (path: string) => sessionProjectGroupingIdentityKey(buildSessionProjectGroupingIdentity('home',
            resolveSessionProjectGroupingKeyParts({ machineId: 'machine-1', path })));
        const input: SessionListIndexItem[] = ['/a', '/b'].flatMap(path => [
            { type: 'header', headerKind: 'project', title: path, serverId: 'home', groupKey: group(path) },
            { type: 'session', sessionId: path, serverId: 'home', groupKey: group(path), groupKind: 'project' },
        ]);
        const result = computeVisibleSessionListIndex({ source: input,
            resolveSessionRow: (_server, id) => ({ ...resolveSessionRow('home', id),
                metadata: { machineId: 'machine-1', path: id } }),
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'inPlace',
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
            workflowRuns: ['/b', '/c', '/a', '/c', '/d', '/b'].map((directory, index) => ({
                serverId: 'home', summary: { ...summary(`run-${index}`, 'user'),
                    where: { machineId: 'machine-1', directory } },
            })),
        })!;
        expect(result.map(item => item.type === 'header' ? `header:${item.title}`
            : item.type === 'session' ? item.sessionId : item.runId)).toEqual([
            'header:/a', '/a', 'run-2',
            'header:/b', '/b', 'run-0', 'run-5',
            'header:/c', 'run-1', 'run-3',
            'header:/d', 'run-4',
        ]);
    });

    it('Runs-only seeds group order from the Runs (newest first), not from the Sessions corpus it does not show', () => {
        // P03-RUNS-LIST-GAP live shape: the newest Run's folder holds no Session; two older folders do.
        const groupFor = (machineId: string, path: string) => sessionProjectGroupingIdentityKey(
            buildSessionProjectGroupingIdentity('home', resolveSessionProjectGroupingKeyParts({ machineId, path })));
        const seeded = [['machine-1', '/home/happier'], ['machine-2', '/home/happier/cli']] as const;
        const sessionSource: SessionListIndexItem[] = seeded.flatMap(([machineId, path]) => [
            { type: 'header', headerKind: 'project', title: path, serverId: 'home', groupKey: groupFor(machineId, path),
                workspaceKey: groupFor(machineId, path) },
            { type: 'session', sessionId: `s:${path}`, serverId: 'home', groupKey: groupFor(machineId, path), groupKind: 'project' },
        ] satisfies SessionListIndexItem[]);
        const runAt = (id: string, machineId: string, directory: string) => ({ serverId: 'home',
            summary: { ...summary(id, 'user'), where: { machineId, directory } } });
        // Server window order: createdAt desc.
        const workflowRuns = [
            runAt('newest', 'machine-f759', '/tmp/J-SESSION-4-code-review-1107'),
            runAt('older-cli', 'machine-2', '/home/happier/cli'),
            runAt('oldest-happier', 'machine-1', '/home/happier'),
        ];
        const rows = computeVisibleSessionListIndex({ source: sessionSource,
            resolveSessionRow: (_server, id) => ({ ...resolveSessionRow('home', id), metadata: id === 's:/home/happier'
                ? { machineId: 'machine-1', path: '/home/happier' } : { machineId: 'machine-2', path: '/home/happier/cli' } }),
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects', sessionListAttentionPlacementV1: 'inPlace',
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns,
        })!;
        const runIds = rows.flatMap(item => item.type === 'workflow_run' ? [item.runId] : []);
        // Every stored Run is listed, and the newest one is not buried under older Session-seeded folders.
        expect(runIds).toEqual(['newest', 'older-cli', 'oldest-happier']);
        expect(rows.filter(item => item.type === 'header').map(item => item.type === 'header' ? item.title : null))
            .toEqual(['/tmp/J-SESSION-4-code-review-1107', '/home/happier/cli', '/home/happier']);
    });

    it('merges Runs with one pass over Session groups and preserves every row in input order', () => {
        // F24's audit reproduced this at 1,000 Sessions and 1,000 Runs.
        const sessionCount = 1_000;
        const runCount = 1_000;
        let groupVisits = 0;
        const sessions: SessionListIndexItem[] = Array.from({ length: sessionCount }, (_, index) => ({
            type: 'session', sessionId: `session-${index}`, serverId: 'home', groupKind: 'project',
            get groupKey() { groupVisits += 1; return projectGroupKey; },
        }));
        const params = {
            source: [source[0]!, ...sessions], resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'inPlace' as const,
            presentation: { enabled: false, presentation: 'grouped' as const },
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
        };
        computeVisibleSessionListIndex({ ...params, workflowRuns: [] });
        const sessionProjectionVisits = groupVisits;
        groupVisits = 0;
        const result = computeVisibleSessionListIndex({ ...params,
            workflowRuns: Array.from({ length: runCount }, (_, index) => ({
                serverId: 'home', summary: summary(`run-${index}`, 'user'),
            })),
        })!;
        expect(result.filter(item => item.type !== 'header').map(item =>
            item.type === 'session' ? item.sessionId : item.runId)).toEqual([
            ...Array.from({ length: sessionCount }, (_, index) => `session-${index}`),
            ...Array.from({ length: runCount }, (_, index) => `run-${index}`),
        ]);
        // Observe actual row accesses, independently of the insertion implementation.
        console.info('F24 workflow Run group visits', {
            sessionCount, runCount, sessionProjectionVisits, withRuns: groupVisits,
            addedByRuns: groupVisits - sessionProjectionVisits,
        });
        expect(groupVisits - sessionProjectionVisits).toBeLessThanOrEqual(2 * sessionCount);
    });

    it('does not turn another Account\'s readable Team Run into your start or participation', () => {
        const run = { ...summary('shared', 'user'), ownerAccountId: 'other', visibleTeamId: 'team' };
        const own = buildWorkflowRunFilterFacts({ ...run, ownerAccountId: 'me' }, 'home', 'me');
        const foreign = buildWorkflowRunFilterFacts(run, 'home', 'me');
        const unknownViewer = buildWorkflowRunFilterFacts(run, 'home');
        expect(foreign.startedBy).toBe('other_account');
        expect(own).toMatchObject({ startedBy: 'you', scopeMatches: { my_work: true, involving_me: true } });
        expect(unknownViewer.startedBy).toBeUndefined();
        expect(foreign.scopeMatches?.my_work).toBe(false);
        expect(foreign.scopeMatches?.involving_me).toBeUndefined();
        const filter = normalizeSessionListFilterV1({ homeServerIds: ['home'], scope: 'all_accessible', startedBy: ['you'] });
        expect(matchSessionListFilterV1(filter, foreign)).toBe('miss');
        expect(matchSessionListFilterV1(normalizeSessionListFilterV1({ homeServerIds: ['home'] }), foreign)).toBe('miss');
        expect(matchSessionListFilterV1(filter, unknownViewer)).toBe('unavailable');
        expect(matchSessionListFilterV1({ ...filter, scope: 'involving_me', startedBy: ['you', 'other_account', 'triggers', 'agents'] }, foreign)).toBe('unavailable');
        const visible = computeVisibleSessionListIndex({ source: [], resolveSessionRow: () => null,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' }, workFilter: { ...filter, show: ['runs'] },
            viewerAccountIdByServerId: new Map([['home', 'me']]),
            workflowRuns: [{ serverId: 'home', summary: run },
                { serverId: 'home', summary: { ...run, id: 'own', ownerAccountId: 'me' } }],
        });
        expect(visible?.filter(item => item.type === 'workflow_run').map(item => item.runId)).toEqual(['own']);
    });
    it('distinguishes unknown Run facts from an unreachable Home and an answered source', () => {
        const input = {
            selectedHomeServerIds: ['home'], mountedHomeServerIds: ['home'],
            answersByServerId: new Map([['home', 'ready']] as const),
        };
        expect(resolveWorkflowRunHomeCoverage({ ...input, runFactsUnavailable: true }))
            .toEqual({ coversSelection: false, loading: false, unavailableHomes: [] });
        expect(resolveWorkflowRunHomeCoverage({
            ...input, answersByServerId: new Map([['home', 'offline']]),
        })).toEqual({ coversSelection: false, loading: false, unavailableHomes: [{ serverId: 'home', reason: 'offline' }] });
        expect(resolveWorkflowRunHomeCoverage(input))
            .toEqual({ coversSelection: true, loading: false, unavailableHomes: [] });
    });
    it('uses an Under-filtered Run page as server-proved membership in the list projection', () => {
        const run = summary('descendant-origin', 'user');
        const filter = normalizeSessionListFilterV1({ homeServerIds: ['home'], show: ['runs'], underSessionId: 'manager' });
        const base = { source: [], resolveSessionRow: () => null, hideInactiveSessions: false,
            pinnedSessionKeysV1: [], sessionListGroupOrderV1: {}, presentation: { enabled: false, presentation: 'grouped' as const },
            workFilter: filter, workflowRuns: [{ serverId: 'home', summary: run }] };
        expect(computeVisibleSessionListIndex(base)?.filter(item => item.type === 'workflow_run')).toEqual([]);
        expect(computeVisibleSessionListIndex({ ...base, workflowRunUnderSessionId: 'manager' })
            ?.filter(item => item.type === 'workflow_run').map(item => item.runId)).toEqual([run.id]);
    });
    it('uses protected starter identity for current rows without treating legacy list admission as rule proof', () => {
        const filter = normalizeSessionListFilterV1({ homeServerIds: ['home'], scope: 'all_accessible', startedBy: ['you'] });
        const options = { nowMs: 1000, viewerAccountId: 'me' };
        const row = { ...resolveSessionRow('home', 'lead'), origin: { kind: 'none' as const }, ownerAccountId: 'me',
            metadata: { path: '/repo', bot: { kind: 'bot' as const } } };
        expect(matchSessionListRowLocalFilter(row, 'home', filter, options)).toBe('match');
        expect(matchSessionListRowLocalFilter({ ...row, ownerAccountId: 'other' }, 'home', filter, options)).toBe('miss');
        // My work keeps what the Home says belongs there: a Session another person shared by name.
        expect(matchSessionListRowLocalFilter({ ...row, ownerAccountId: 'other' }, 'home', normalizeSessionListFilterV1({ homeServerIds: ['home'] }), options)).toBe('match');
        const legacy = { ...row, ownerAccountId: undefined };
        expect(matchSessionListRowLocalFilter(legacy, 'home', filter, options)).toBe('match');
        expect(matchSessionListFilterV1(filter, buildSessionListRowFilterFacts(legacy, 'home', options))).toBe('unavailable');
        expect(matchSessionListFilterV1(filter, buildSessionListRowFilterFacts(null, 'home', options))).toBe('unavailable');
    });
    it('uses the opened owner view for hydrated rule facts as well as compact list rows', () => {
        const session = createSessionFixture({ metadataLayoutVersion: 1, metadata: parseDecryptedSessionMetadata({ v: 1 }, 1),
            ownerMetadataView: { path: '/private', host: 'host', projectId: 'payments', bot: { kind: 'bot' } } });
        const facts = buildSessionListRowFilterFacts(session, 'home', { nowMs: 1000 });
        expect(facts.projectMetadata).toMatchObject({ projectId: 'payments' });
        expect(facts.metadata).toEqual({ bot: { kind: 'bot' } });
    });
    it('keeps cold loading placeholders unless a selected local facet requires their unavailable facts', () => {
        const params = {
            source: [{ type: 'session' as const, sessionId: 'loading', serverId: 'home', groupKind: 'loading' as const }],
            resolveSessionRow: () => null, sessionListLayoutChoice: 'recent_activity' as const,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' as const },
        };
        const filter = normalizeSessionListFilterV1({ homeServerIds: ['home'] });
        expect(computeVisibleSessionListIndex({ ...params, workFilter: filter })?.some(item => item.type === 'session' && item.sessionId === 'loading')).toBe(true);
        expect(computeVisibleSessionListIndex({ ...params, workFilter: { ...filter,
            projects: { include: [{ serverId: 'home', projectKey: 'payments' }], exclude: [] },
        } })?.some(item => item.type === 'session')).toBe(false);
    });
    it('retains producer-proved direct storage when a compact row has no opened source material', () => {
        const result = computeVisibleSessionListIndex({
            source: [{ ...source[1]!, type: 'session', sessionId: 'lead', storageKind: 'direct' }],
            resolveSessionRow: () => ({ ...resolveSessionRow('home', 'lead'), metadata: null }),
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ source: 'direct', homeServerIds: ['home'] }),
        })!;
        expect(result.filter(item => item.type === 'session').map(item => item.sessionId)).toEqual(['lead']);
    });
    it('applies the canonical project exclusion and status to list rows without admitting locked facts', () => {
        const row = { ...resolveSessionRow('home', 'lead'), encryptionMode: 'plain' as const, encryptedContentAvailability: 'ready' as const,
            presence: 'online' as const, latestTurnStatus: 'failed' as const, latestTurnStatusObservedAt: 1000, origin: { kind: 'none' as const },
            viewer: createSessionViewerFixture({ attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }) };
        const rows = { lead: { ...row, projectKey: 'payments' }, step: { ...row, id: 'step', projectKey: 'other' } };
        const result = computeVisibleSessionListIndex({ source, resolveSessionRow: (_server, id) => rows[id as keyof typeof rows] ?? null,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {}, nowMs: 1000,
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'], statuses: { include: ['failed'], exclude: [] }, projects: { include: [], exclude: [{ serverId: 'home', projectKey: 'payments' }] } }),
        })!;
        expect(result.filter(item => item.type === 'session').map(item => item.sessionId)).toEqual(['step']);
    });
    it('keeps distinct Run project groups without Session-only Machine decoration', () => {
        const machines = ['machine-1111', 'machine-2222'].map(id => createMachineFixture({
            id, metadata: { ...createMachineFixture().metadata!, displayName: 'Dev box', host: 'dev.local', homeDir: '/home' },
        }));
        const rows = computeVisibleSessionListIndex({ source: [], resolveSessionRow: () => null,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects', presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns: machines.map(machine => ({ serverId: 'home', summary: {
                ...summary(machine.id, 'user'), where: { machineId: machine.id, directory: '/home/happier' },
            } })),
        })!;
        const input = { listItems: rows, workspaceLabels: undefined, workspaceRefs: [],
            machinesById: new Map(machines.map(machine => [machine.id, machine])) };
        const projected = buildSessionListProjectHeaderViewModels(input);
        const models = projected.projectHeaderViewModelByGroupKey;
        const headers = rows.filter(item => item.type === 'header');
        expect(new Set(headers.map(header => header.groupKey)).size).toBe(2);
        expect([...models.values()].every(model => model.machineDetail === undefined)).toBe(true);
        expect(buildSessionListProjectHeaderViewModels({ ...input,
            machinesById: new Map(machines.map(machine => [machine.id, { ...machine, activeAt: 200 }])),
        })).toBe(projected);
        const renamed = { ...machines[0]!, metadata: { ...machines[0]!.metadata!, displayName: 'Laptop' } };
        const refreshed = buildSessionListProjectHeaderViewModels({ ...input,
            machinesById: new Map([[renamed.id, renamed], [machines[1]!.id, machines[1]!]]),
        });
        // A rename relabels only the Machine subtitles (the shared name is no longer ambiguous); the groups
        // and their Run-side detail stay as projected.
        expect(Object.fromEntries([...refreshed.projectHeaderViewModelByGroupKey.values()]
            .map(model => [model.scopeHint?.machineId, model.machineSubtitle]))).toEqual({ 'machine-1111': 'Laptop', 'machine-2222': 'Dev box' });
        expect([...refreshed.projectHeaderViewModelByGroupKey.keys()]).toEqual([...models.keys()]);
        expect([...refreshed.projectHeaderViewModelByGroupKey.values()].every(model => model.machineDetail === undefined)).toBe(true);
    });
    it('groups Runs without a Session corpus by their accepted project and uses its canonical workspace name', () => {
        const workspaceRefs = [{
            id: 'project-happier', serverId: 'home', machineId: 'machine-1', rootPath: '/repo/happier',
            label: 'Happier workspace', createdAtMs: 1, lastOpenedAtMs: null,
        }];
        const runs = [
            { ...summary('release', 'user'), where: { machineId: 'machine-1', directory: '/repo/happier', workspaceRefId: 'project-happier' } },
            { ...summary('payments-review', 'user'), where: { machineId: 'machine-1', directory: '/repo/payments' } },
        ];
        const rows = computeVisibleSessionListIndex({ source: [], resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects', presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            // P5's canonical Project resolver consumes only this Home's admitted census.
            workspaceRefsServerId: 'home', workspaceRefs,
            workflowRuns: runs.map(run => ({ serverId: 'home', summary: run })),
        })!;
        const headers = rows.filter(item => item.type === 'header' && item.headerKind === 'project');
        expect(headers).toHaveLength(2);
        const models = buildSessionListProjectHeaderViewModels({ listItems: rows, workspaceLabels: undefined, workspaceRefs,
            workspaceRefsServerId: 'home' }).projectHeaderViewModelByGroupKey;
        expect(Object.fromEntries(rows.filter(item => item.type === 'workflow_run').map(item =>
            [item.runId, models.get(item.groupKey!)?.displayTitle]))).toEqual({
            release: 'Happier workspace', 'payments-review': 'payments',
        });
        expect(rows.filter(item => item.type === 'workflow_run').map(item => item.groupKey))
            .toEqual(headers.map(header => header.groupKey));
    });
    it('keeps the Run Project association without publishing a Machine scope for a managed baseline', () => {
        const workspaceRefs = [
            { v: 2, kind: 'managed', id: 'guest-checkout', serverId: 'home', managedId: 'guest',
                controller: { machineId: 'controller', installationId: 'install-1' },
                projectKey: 'shared-project', rootPath: '/guest/repo', createdAtMs: 1 },
            { id: 'machine-checkout', serverId: 'home', machineId: 'machine-1',
                projectKey: 'shared-project', rootPath: '/repo', createdAtMs: 2 },
        ] satisfies NonNullable<Parameters<typeof computeVisibleSessionListIndex>[0]['workspaceRefs']>;
        const run = { ...summary('release', 'user'), where: { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'machine-checkout' } };
        const items = computeVisibleSessionListIndex({ source: [], resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects', presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workspaceRefsServerId: 'home', workspaceRefs, workflowRuns: [{ serverId: 'home', summary: run }],
        })!;
        expect(items.find(item => item.type === 'header' && item.headerKind === 'project')).toMatchObject({
            projectKey: { serverId: 'home', projectKey: 'shared-project' },
            workspaceScopeHint: null,
        });
    });
    it('projects Bots from authorized metadata independently of pin, title, Run and locked neighbors', () => {
        const rows: Record<string, SessionListRenderableSession> = {
            lead: { ...resolveSessionRow('home', 'lead'), metadata: { path: '/repo', bot: { kind: 'bot' } } },
            step: { ...resolveSessionRow('home', 'step'), origin: undefined,
                metadata: { path: '/repo', summaryText: 'Bot' } },
            locked: { ...resolveSessionRow('home', 'locked'), metadata: null },
        };
        const params = {
            source: [...source, { ...source[1], sessionId: 'locked' } as SessionListIndexItem],
            resolveSessionRow: (_home: string | null | undefined, id: string) => rows[id] ?? null,
            hideInactiveSessions: false, pinnedSessionKeysV1: ['home:step'], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' as const },
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        };
        for (const [bot, expected] of [['bot', ['lead']], ['ordinary', ['step']]] as const) {
            const visible = computeVisibleSessionListIndex({ ...params,
                workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'], bot }),
            })!;
            expect(visible.filter((item) => item.type !== 'header').map((item) =>
                item.type === 'session' ? item.sessionId : item.runId)).toEqual(expected);
        }
    });
    it.each(['projects', 'recent_activity'] as const)('preserves incumbent attention placement in the mixed %s projection', (sessionListLayoutChoice) => {
        const params = {
            source: source.slice(0, 2),
            resolveSessionRow: (serverId: string | null | undefined, sessionId: string) => ({
                ...resolveSessionRow(serverId, sessionId),
                presence: 'online' as const,
                latestTurnStatus: 'in_progress' as const,
                latestTurnStatusObservedAt: 1_000,
                hasPendingPermissionRequests: true,
                pendingRequestObservedAt: 1_000,
            }),
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice,
            sessionListAttentionPlacementV1: 'top' as const,
            attentionPlacement: { mode: 'global' as const },
            presentation: { enabled: false, presentation: 'grouped' as const },
            nowMs: 1_000,
        };
        const incumbent = computeVisibleSessionListIndex(params);
        expect(incumbent).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'session', groupKind: 'attention', attentionPlacementReason: 'permission_required' }),
        ]));
        expect(computeVisibleSessionListIndex({ ...params, workflowRuns: [],
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
        })).toEqual(incumbent);
        const withRun = computeVisibleSessionListIndex({ ...params,
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
        })!;
        expect(withRun.slice(0, incumbent!.length)).toEqual(incumbent);
        expect(withRun).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'workflow_run', runId: 'manual' })]));
    });

    it.each(['projects', 'recent_activity'] as const)('keeps working and pinned bands ahead of ordinary Runs in %s', (sessionListLayoutChoice) => {
        const params = {
            source: [...source.slice(0, 2), { ...source[1], sessionId: 'pinned' } as SessionListIndexItem],
            resolveSessionRow: (serverId: string | null | undefined, sessionId: string) => ({
                ...resolveSessionRow(serverId, sessionId),
                presence: 'online' as const,
                thinking: sessionId === 'lead', thinkingAt: 1_000, activeAt: 1_000,
                latestTurnStatus: sessionId === 'lead' ? 'in_progress' as const : 'completed' as const,
                latestTurnStatusObservedAt: 1_000,
            }),
            hideInactiveSessions: false, pinnedSessionKeysV1: ['home:pinned'], sessionListGroupOrderV1: {},
            sessionListLayoutChoice, sessionListAttentionPlacementV1: 'top' as const, workingPlacement: { mode: 'global' as const },
            presentation: { enabled: false, presentation: 'grouped' as const }, nowMs: 1_000,
        };
        const incumbent = computeVisibleSessionListIndex(params)!;
        expect(incumbent.filter((item) => item.type === 'header').map((item) => item.headerKind)).toEqual(['working', 'pinned']);
        const mixed = computeVisibleSessionListIndex({ ...params,
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
        })!;
        expect(mixed.slice(0, incumbent.length)).toEqual(incumbent);
    });

    it('defaults to your Runs plus every attention Run, with step Sessions only under their Run', () => {
        const rows = compute().filter((item) => item.type !== 'header');
        expect(rows.map((item) => item.type === 'session' ? item.sessionId : item.runId)).toEqual(['lead', 'manual', 'step', 'needs-you']);
        expect(rows.find((item) => item.type === 'session' && item.sessionId === 'step')?.reportsDepth).toBe(1);
        expect(rows.filter((item) => item.type === 'workflow_run').every((item) => item.groupKey === projectGroupKey)).toBe(true);
    });

    it('retains an unresolved Session in the canonical Recent loading tail when Runs arrive', () => {
        const rows = computeVisibleSessionListIndex({
            source: source.slice(0, 2), resolveSessionRow: () => null,
            hideInactiveSessions: true, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'recent_activity',
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        })!;
        expect(rows.slice(-2)).toEqual([
            expect.objectContaining({ type: 'header', headerKind: 'loading', groupKey: 'recent:loading' }),
            expect.objectContaining({ type: 'session', sessionId: 'lead', groupKind: 'loading', groupKey: 'recent:loading' }),
        ]);
    });

    it('keeps nested step Sessions in Runs-only and includes all starters when the selection is empty', () => {
        const rows = compute(['runs']).filter((item) => item.type !== 'header');
        expect(rows.map((item) => item.type === 'session' ? item.sessionId : item.runId)).toEqual(['manual', 'step', 'needs-you']);
        expect(filterCollapsedSessionListItems(rows, {}).map(item => item.type === 'workflow_run' ? item.runId : null))
            .toEqual(['manual', 'needs-you']);
        const unfiltered = compute(['runs'], []).filter((item) => item.type !== 'header');
        expect(unfiltered.map((item) => item.type === 'session' ? item.sessionId : item.runId))
            .toEqual(['manual', 'step', 'quiet-trigger', 'needs-you']);
    });

    it('Runs-only drops Session folders and projects that hold no Run (Workflows › Runs is not the Sessions tree)', () => {
        const rows = computeVisibleSessionListIndex({
            source: [
                ...source,
                { type: 'header', headerKind: 'project', title: 'scratch', groupKey: 'scratch', serverId: 'home' },
                { type: 'header', headerKind: 'folder', title: 'Notes', groupKey: 'scratch', folderId: 'notes', serverId: 'home' },
                { type: 'header', headerKind: 'folder', title: 'No folder', groupKey: 'scratch', folderId: 'none', serverId: 'home' },
            ],
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        })!;
        expect(rows.filter((item) => item.type === 'header').map((item) => item.type === 'header' ? item.title : null)).toEqual(['repo']);
    });

    it('Runs-only drops a project that holds no Run even when a project with Runs follows it', () => {
        const rows = computeVisibleSessionListIndex({
            source: [
                { type: 'header', headerKind: 'project', title: 'scratch', groupKey: 'scratch', serverId: 'home' },
                { type: 'header', headerKind: 'project', title: 'notes', groupKey: 'notes', serverId: 'home' },
                ...source,
            ],
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        })!;
        expect(rows.filter((item) => item.type === 'header').map((item) => item.type === 'header' ? item.title : null)).toEqual(['repo']);
    });

    it('drops the Sessions heading when its projected band also contains a Run', () => {
        const sessionsHeader: SessionListIndexItem = { type: 'header', headerKind: 'sessions', title: 'Sessions', groupKey: 'sessions' };
        const headerKinds = (show: readonly ('sessions' | 'runs')[]) => computeVisibleSessionListIndex({
            source: [sessionsHeader, ...source],
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show, homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        })!.filter((item) => item.type === 'header').map((item) => item.type === 'header' ? item.headerKind : null);
        expect(headerKinds(['runs'])).toEqual(['project']);
        expect(headerKinds(['sessions', 'runs'])).toEqual(['project']);
        expect(headerKinds(['sessions'])).toEqual(['sessions', 'project']);
    });

    it('builds every Home the same way when only one of them holds a filed Run', () => {
        const definitionId = '10000000-0000-4000-8000-000000000001';
        const folder = section('Delivery');
        const homeRows = (serverId: string): SessionListIndexItem[] => [
            { type: 'header', headerKind: 'server', title: serverId, serverId, groupKey: serverId },
            { type: 'header', headerKind: 'sessions', title: 'Sessions', serverId, groupKey: `sessions:${serverId}` },
            { type: 'header', headerKind: 'project', title: serverId, serverId, groupKey: `project:${serverId}` },
            ...(serverId === 'home' ? [folder] : []),
            { type: 'session', sessionId: 'lead', serverId, groupKey: serverId === 'home' ? folder.groupKey : `project:${serverId}`,
                groupKind: serverId === 'home' ? 'folder' : 'project' },
        ];
        const rows = computeVisibleSessionListIndex({
            source: [...homeRows('home'), ...homeRows('other-home')],
            viewerAccountIdByServerId: new Map([['home', 'account-1'], ['other-home', 'account-2']]),
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home', 'other-home'] }),
            workflowRuns: [{ serverId: 'home', summary: { ...summary('manual', 'user'), sourceArtifactId: definitionId } }],
            workflowFolderAssignments: { serverId: 'home', assignments: { [definitionId]: folder.folderId } },
        })!;
        expect(rows).toContainEqual(expect.objectContaining({ type: 'workflow_run', folderId: folder.folderId }));
        expect(rows).toContainEqual(expect.objectContaining({ type: 'session', serverId: 'home' }));
        expect(rows).toContainEqual(expect.objectContaining({ type: 'session', serverId: 'other-home' }));
        // Each Home goes from its own header straight to its groups, whichever kinds it has loaded.
        const structure = (serverId: string) => rows.filter(item => item.type === 'header' && item.serverId === serverId)
            .map(item => item.type === 'header' ? item.headerKind : null);
        expect(structure('home')).toContain('server');
        expect(structure('other-home')).toContain('server');
        expect([...structure('home'), ...structure('other-home')]).not.toContain('sessions');
    });

    it('keeps a Run-only Project under its own Home when the following Home is folded', () => {
        const secondHome = 'other-home';
        const secondHomeKey = `server:${secondHome}`;
        const rows = computeVisibleSessionListIndex({
            source: [
                ...source.slice(0, 2),
                { type: 'header', headerKind: 'project', groupKey: 'other-project', title: 'Other project', serverId: secondHome },
                { type: 'session', sessionId: 'other-session', groupKey: 'other-project', groupKind: 'project', serverId: secondHome },
            ],
            viewerAccountIdByServerId: new Map([['home', 'account-1'], [secondHome, 'account-2']]),
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects',
            presentation: { enabled: true, presentation: 'grouped', selectedServerIds: ['home', secondHome] },
            workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home', secondHome] }),
            workflowRuns: [{ serverId: 'home', summary: {
                ...summary('manual', 'user'), where: { machineId: 'machine-1', directory: '/delivery' },
            } }],
        })!;

        expect(rows).toEqual([
            expect.objectContaining({ type: 'header', headerKind: 'server', serverId: 'home' }),
            expect.objectContaining({ type: 'header', headerKind: 'project', groupKey: projectGroupKey }),
            expect.objectContaining({ type: 'session', sessionId: 'lead' }),
            expect.objectContaining({ type: 'header', headerKind: 'project', serverId: 'home', title: '/delivery' }),
            expect.objectContaining({ type: 'workflow_run', runId: 'manual', serverId: 'home' }),
            expect.objectContaining({ type: 'header', headerKind: 'server', groupKey: secondHomeKey }),
            expect.objectContaining({ type: 'header', headerKind: 'project', groupKey: 'other-project' }),
            expect.objectContaining({ type: 'session', sessionId: 'other-session' }),
        ]);
        expect(filterCollapsedSessionListItems(rows, { [secondHomeKey]: true })).toEqual(rows.slice(0, 6));
    });

    it('keeps one structure when a Session-only Home gains its first Run', () => {
        const sessionsHeader: SessionListIndexItem = { type: 'header', headerKind: 'sessions', title: 'Sessions', groupKey: 'sessions' };
        const headerKinds = (workflowRuns: NonNullable<Parameters<typeof computeVisibleSessionListIndex>[0]['workflowRuns']>) =>
            computeVisibleSessionListIndex({
                source: [sessionsHeader, ...source],
                resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                presentation: { enabled: false, presentation: 'grouped' },
                workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home'] }),
                workflowRuns,
            })!.filter((item) => item.type === 'header').map((item) => item.type === 'header' ? item.headerKind : null);
        expect(headerKinds([])).toEqual(headerKinds([{ serverId: 'home', summary: summary('manual', 'user') }]));
    });

    it('Sessions-only removes Runs and their step Sessions rather than leaving the steps at top level', () => {
        expect(compute(['sessions']).filter((item) => item.type !== 'header').map((item) => item.type === 'session' ? item.sessionId : item.runId)).toEqual(['lead']);
    });

    it('keeps completed step Sessions beneath their Run while hiding ordinary inactive Sessions', () => {
        const rows = computeVisibleSessionListIndex({
            source, resolveSessionRow: (serverId, sessionId) => ({ ...resolveSessionRow(serverId, sessionId), active: false }),
            hideInactiveSessions: true, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: summary('manual', 'user') }],
        })!.filter((item) => item.type !== 'header');
        expect(rows.map((item) => [item.type === 'session' ? item.sessionId : item.runId, item.reportsDepth ?? 0]))
            .toEqual([['manual', 0], ['step', 1]]);
    });

    it('retains terminal Run activity facts in Projects without retired active and inactive headings', () => {
        const rows = computeVisibleSessionListIndex({
            source: [], resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListLayoutChoice: 'projects',
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ show: ['runs'], homeServerIds: ['home'] }),
            workflowRuns: [{ serverId: 'home', summary: { ...summary('running', 'user'), state: 'running' } },
                { serverId: 'home', summary: { ...summary('done', 'user'), state: 'succeeded' } }],
        })!;
        expect(rows.filter((item) => item.type === 'workflow_run').map((item) => [item.runId, item.section]))
            .toEqual([['running', 'active'], ['done', 'inactive']]);
        expect(rows.filter((item) => item.type === 'header' && ['active', 'inactive'].includes(item.headerKind ?? ''))
            .map((item) => item.type === 'header' ? item.headerKind : null)).toEqual([]);
    });

    it('moves step Sessions under their run across groups, and nests only explicitly agent-started Runs under an origin', () => {
        const runs = [
            { ...summary('manual', 'user'), origin: { kind: 'direct' as const, originSessionId: 'lead' } },
            { ...summary('agent', 'agent'), origin: { kind: 'direct' as const, originSessionId: 'lead' } },
        ];
        const rows = computeVisibleSessionListIndex({
            source: [...source.slice(0, 2), { type: 'header', title: 'other', groupKey: 'other' },
                { ...source[2], groupKey: 'other' } as SessionListIndexItem],
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            workFilter: normalizeSessionListFilterV1({ startedBy: ['you', 'agents'], homeServerIds: ['home'] }),
            workflowRuns: runs.map((run) => ({ serverId: 'home', summary: run })),
        })!.filter((item) => item.type !== 'header');
        expect(rows.map((item) => [item.type === 'session' ? item.sessionId : item.runId, item.reportsDepth ?? 0]))
            .toEqual([['lead', 0], ['agent', 1], ['manual', 0], ['step', 1]]);
        expect(rows.find((item) => item.type === 'session' && item.sessionId === 'step')?.groupKey).toBe(projectGroupKey);
    });

    it('ignores retired folder focus for manual and agent-started Runs', () => {
        const folder = { id: 'f', name: 'Focused', parentId: null, workspace, createdAt: 1, updatedAt: 1 };
        const runs = [summary('manual', 'user'),
            { ...summary('agent', 'agent'), origin: { kind: 'direct' as const, originSessionId: 'lead' } },
            { ...summary('absent-origin', 'agent'), origin: { kind: 'direct' as const, originSessionId: 'elsewhere' } }];
        const rows = computeVisibleSessionListIndex({ source: source.slice(0, 2), resolveSessionRow,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            ...{ folderFocus: { folder, folderIds: new Set(['f']), breadcrumbs: [folder] } },
            workFilter: normalizeSessionListFilterV1({ startedBy: ['you', 'agents'], homeServerIds: ['home'] }),
            workflowRuns: runs.map((run) => ({ serverId: 'home', summary: run })),
        })!.filter((item) => item.type !== 'header');
        expect(rows.map((item) => [item.type === 'session' ? item.sessionId : item.runId, item.reportsDepth ?? 0]))
            .toEqual([['lead', 0], ['agent', 1], ['manual', 0], ['absent-origin', 0]]);
    });
});
