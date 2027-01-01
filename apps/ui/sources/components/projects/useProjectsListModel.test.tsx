import * as React from 'react';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { t } from '@/text';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { IModal } from '@/modal';
import { createAnsweredMachineFixture, createMachineFixture, createSessionListRenderableSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { buildProjectAccountRowPhysicalKeyV1, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema, ProjectAccountWorkspaceRefV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeWorkspaceSyncPolicyDigest, WorkspaceSyncRelationshipV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { readNewSessionDraftProjectionFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { SessionAuthoringOpenResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { forgetProjectWorkspace } = await import('@/sync/ops/actions/projectWorkspaceActions');
const confirmation = vi.hoisted(() => ({ name: 'Renamed' }));
const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ pathname: '/projects' }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { prompt: async () => confirmation.name } }).module;
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => route.pathname, router: { push: routerPush, replace: routerReplace } }).module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({});
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});
// Counting probe only: the real projection runs; the test counts how often the tree is rebuilt.
const treeBuilds = vi.hoisted(() => ({ count: 0 }));
vi.mock('./projectsTreeRows', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./projectsTreeRows')>();
    return { ...actual, buildProjectsTreeProjects: (...args: Parameters<typeof actual.buildProjectsTreeProjects>) => {
        treeBuilds.count += 1;
        return actual.buildProjectsTreeProjects(...args);
    } };
});
const { useProjectsListModel } = await import('./useProjectsListModel');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { ProjectsTree } = await import('./ProjectsTree');
const { buildProjectsTreeRows } = await import('./projectsTreeRows');
const { useProjectsTreeCheckoutFactsSource } = await import('./useProjectsTreeCheckoutFacts');
const { useProjectRowCreationActions } = await import('./ProjectSaveAsSourceSheet');
const { storage } = await import('@/sync/domains/state/storage');
const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
let serverId: string;
let rows: ProjectAccountRowV1[];
const mutationPath = '/v1/account/project-rows/mutate';
const repository = { provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'owner/repo', visibility: 'private' as const }, protocol: 'https' as const };

beforeEach(async () => {
    await homes.reset(); await loadSyncSingletonForTests();
    serverId = await homes.addHome({ name: 'Projects Home', serverUrl: 'https://projects-menu.test', accountId: 'account-a' });
    rows = [{ key: { kind: 'workspace-ref', serverId, id: 'ref' }, revision: 0, content: { t: 'plain', v: {
        key: { kind: 'workspace-ref', serverId, id: 'ref' }, value: { id: 'ref', serverId, machineId: 'machine', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 },
    } } }, {
        // The person added this Project (owner 11-08: the list holds Projects the person added).
        key: { kind: 'project-organization', serverId, projectKey: 'anchor' }, revision: 0, content: { t: 'plain', v: {
            key: { kind: 'project-organization', serverId, projectKey: 'anchor' }, value: { hidden: false } } },
    }];
    homes.answer(serverId, 'POST /v1/account/project-rows/list', { select: () => ({ body: { status: 'listed', coverage: 'complete', rows } }) });
    homes.answer(serverId, 'POST /v1/account/project-rows/read', { select: input => {
        const { key } = ProjectAccountRowReadRequestV1Schema.parse(input);
        const row = rows.find(candidate => JSON.stringify(candidate.key) === JSON.stringify(key));
        return { body: row ? { status: 'present', row } : { status: 'absent' } };
    } });
    homes.answer(serverId, mutationPath, { select: input => {
        const request = ProjectAccountRowMutationRequestV1Schema.parse(input);
        // The Home writes only against the revisions the writer read.
        for (const item of [...request.mutations, ...request.expectedRefs]) {
            const stored = rows.find(row => JSON.stringify(row.key) === JSON.stringify(item.key))?.revision;
            if ((stored ?? 'absent') !== item.expectedRevision) return { body: { status: 'conflict', key: item.key, revision: stored ?? -1 } };
        }
        const changed = request.mutations.map(item => ({ key: item.key, revision: (rows.find(row => JSON.stringify(row.key) === JSON.stringify(item.key))?.revision ?? -1) + 1, content: item.content }));
        rows = [...rows.filter(row => !changed.some(item => JSON.stringify(item.key) === JSON.stringify(row.key))), ...changed];
        return { body: { status: 'updated', rows: changed, cursor: 1 } };
    } });
    homes.answer(serverId, `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}&query=`, { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
    // An empty Account answers its bootstrap reads, so no failed read retries
    // in the background while a test counts requests.
    for (const path of ['/v2/cursor', '/v2/sessions', '/v2/sessions/active', '/v2/sessions/metadata-upgrades', '/v2/session-organization']) {
        const response = createEmptyAccountBootstrapHttpResponse(path);
        if (!response) throw new Error(`Missing canonical Account bootstrap fixture: ${path}`);
        homes.answer(serverId, path, { body: await response.json() });
    }
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token: homes.findByServerUrl('https://projects-menu.test')!.token! });
    // Background bootstrap must settle before request counting starts.
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    storage.getState().activateProjectAccountRowsScope({ serverId, accountId: 'account-a' });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    expect(await createDefaultActionExecutor().execute('projects.list', { serverId }))
        .toMatchObject({ ok: true });
    homes.requests.length = 0; routerPush.mockClear();
});
afterEach(async () => {
    await standardCleanup();
    clearMachineRequestReachabilityForTest();
    vi.useRealTimers();
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection(); await homes.reset();
});

function expectRemovalFailureDetails(alerts: MockInstance<IModal['alert']>, outcome: unknown) {
    const failure = ActionExecuteFailureSchema.parse(outcome);
    expect(failure).toMatchObject({ errorCode: 'action_disabled', requestId: expect.any(String) });
    const details = alerts.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
    expect(details?.onPress).toBeTypeOf('function');
    details?.onPress?.();
    expect(readActionFailureDetails(alerts.mock.calls.at(-1)?.[1])).toMatchObject({
        code: failure.errorCode, requestId: failure.requestId,
    });
}

describe('separating a checkout after its Home learns its identity', () => {
    it('keeps the separated checkout listed when its stored server id is a profile alias', async () => {
        const { setServerProfileIdentityForUrl, areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        await act(async () => {
            await setServerProfileIdentityForUrl('https://projects-menu.test', 'srv_projects-home-identity');
        });
        expect(areServerProfileIdentifiersEquivalent(serverId, 'srv_projects-home-identity')).toBe(true);
        const hook = await renderHook(() => useProjectsListModel());
        try {
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        expect(ref.serverId).toBe(serverId);
        homes.requests.length = 0;
        await act(async () => { await hook.getCurrent().groupCheckouts([ref], 'self'); });
        expect(homes.requests.filter(request => request.path === mutationPath)).toHaveLength(2);
        expect(rows.filter(row => row.key.kind === 'project-organization')).toContainEqual(expect.objectContaining({ key: { kind: 'project-organization', serverId, projectKey: 'ref' } }));
        expect(hook.getCurrent().groups.projectGroups.flatMap(group => group.items).map(item => item.id)).toContain('ref');
        } finally { await hook.unmount(); }
    });
});

it.each(['ref', 'second'])('keeps %s listed as its own Project after separating and reopening the list', async (id) => {
    const rowsForGroup = ['ref', 'second'].map((id, index) => {
        const key = { kind: 'workspace-ref' as const, serverId, id };
        return { key, revision: 1, content: { t: 'plain' as const, v: {
            key, value: { id, serverId, machineId: 'machine', rootPath: '/repo-' + id, projectKey: 'ref', createdAtMs: index + 1 },
        } } };
    });
    const key = { kind: 'project-organization' as const, serverId, projectKey: 'ref' };
    rows = [...rowsForGroup, { key, revision: 0, content: { t: 'plain', v: { key, value: { hidden: true } } } }];
    const { sync } = await import('@/sync/sync');
    expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' });
    const hook = await renderHook(() => useProjectsListModel());
    try {
        const group = hook.getCurrent().groups.hiddenProjectGroups.find(group => group.projectKey.projectKey === 'ref');
        expect(group?.items.map(ref => ref.id).sort()).toEqual(['ref', 'second']);
        const outgoing = group!.items.find(ref => ref.id === id)!;
        await act(async () => { await hook.getCurrent().groupCheckouts([outgoing], 'self'); });
    } finally { await hook.unmount(); }
    expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' });
    const reopened = await renderHook(() => useProjectsListModel());
    try {
        expect(reopened.getCurrent().groups.projectGroups.map(group => group.items.map(ref => ref.id))).toEqual([[id]]);
        expect(reopened.getCurrent().groups.hiddenProjectGroups.map(group => group.items.map(ref => ref.id)))
            .toEqual([[id === 'ref' ? 'second' : 'ref']]);
    } finally { await reopened.unmount(); }
});

describe('"From your sessions" (TL-A 11-08)', () => {
    it('offers every folder a Session ran in that no checkout covers, on any Machine, and adds one through Project Open', async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'machine', activeAt: Date.now() })], true, { sourceServerId: serverId });
        const ran = (id: string, machineId: string, path: string, updatedAt: number,
            overrides: Parameters<typeof createSessionListRenderableSessionFixture>[0] = {}) =>
            createSessionListRenderableSessionFixture({ id, updatedAt, metadata: { machineId, path }, ...overrides });
        await act(async () => {
            storage.setState({ sessionListRowsByServerId: { [serverId]: {
                // Inside the person's checkout /repo: already their Project.
                inside: ran('inside', 'machine', '/repo/packages/app', 30, { metadataLayoutVersion: 1 }),
                // No SCM, so no automatic checkout: the folder alone.
                scratch: ran('scratch', 'machine', '/tmp/forge-qa-scratch', 20, { metadataLayoutVersion: 1 }),
                unavailable: ran('unavailable', 'machine', '/tmp/withdrawn', 25, { metadataLayoutVersion: 1, metadataUnavailable: true }),
                recipient: ran('recipient', 'machine', '/tmp/shared', 24, { metadataLayoutVersion: 1, accessLevel: 'view' }),
                // A Machine this Home no longer lists still names its folder.
                elsewhere: ran('elsewhere', 'gone-machine', '/srv/notes', 10),
            } } });
        });
        const hook = await renderHook(() => useProjectsListModel());
        const offered = hook.getCurrent().fromSessions!.read();
        expect(offered.map(project => [project.name, project.checkouts[0]!.machineId])).toEqual([
            ['forge-qa-scratch', 'machine'],
            ['notes', 'gone-machine'],
        ]);
        await act(async () => { hook.getCurrent().fromSessions!.onAdd(offered[0]!.key); });
        // Desktop opens Project Open as a dialog over the list, with the folder's draft.
        const { Modal } = await import('@/modal');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
        expect(vi.mocked(Modal.show).mock.calls.at(-1)![0]).toMatchObject({ props: { routeParams: { serverId } } });
        await hook.unmount();
    });
});

it.each(['folder picker', 'From your sessions'] as const)('lists and opens a Project only a Session brought when the person picks it under Add project, and leaves plain opening alone (%s)', async entry => {
    storage.getState().applyMachines([createMachineFixture({ id: 'machine', activeAt: Date.now() })], true, { sourceServerId: serverId });
    const key = { kind: 'workspace-ref' as const, serverId, id: 'from-session' };
    rows = [...rows, { key, revision: 0, content: { t: 'plain', v: {
        key, value: { id: 'from-session', serverId, machineId: 'machine', rootPath: '/from-session', projectKey: 'from-session', createdAtMs: 2 },
    } } }];
    const { sync } = await import('@/sync/sync');
    expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' });
    const { Modal } = await import('@/modal');
    const hook = await renderHook(() => useProjectsListModel());
    const listed = () => hook.getCurrent().groups.projectGroups.flatMap(group => group.items).map(item => item.id).sort();
    try {
        const [ref] = hook.getCurrent().groups.unlistedProjectGroups.flatMap(group => group.items);
        expect(ref?.id).toBe('from-session');
        await act(async () => { await hook.getCurrent().openWorkspace(ref!); });
        expect(listed()).toEqual(['ref']);

        routerPush.mockClear();
        if (entry === 'From your sessions') {
            const offered = hook.getCurrent().fromSessions!.read();
            expect(offered).toHaveLength(1);
            await act(async () => { hook.getCurrent().fromSessions!.onAdd(offered[0]!.key); });
        } else {
            vi.mocked(Modal.show).mockClear();
            await act(async () => { void hook.getCurrent().addProjectToMachine('machine'); });
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
            const picker = vi.mocked(Modal.show).mock.calls.at(-1)![0] as unknown as { props: { onOpenExistingProject(ref: unknown): void } };
            await act(async () => { picker.props.onOpenExistingProject(ref); });
        }
        await vi.waitFor(() => expect(listed()).toEqual(['from-session', 'ref']));
        await vi.waitFor(() => expect(JSON.stringify(routerPush.mock.calls)).toContain('from-session'));
    } finally { await hook.unmount(); }
});

describe('PF3 real Projects model → tree cost', () => {
    async function mountTree() {
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const workspaceRefs = Array.from({ length: 150 }, (_, index) => ({
            id: index === 0 ? 'ref' : `ref-${index}`, serverId, machineId: machine.id,
            rootPath: index === 0 ? '/repo' : `/repo-${index}`,
            // Projects the person opened: the list holds Projects the person added (owner 11-08).
            projectKey: index === 0 ? 'anchor' : `project-${index}`, createdAtMs: 1, lastOpenedAtMs: 1,
        }));
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        const counts = { modelRenders: 0, treeCommits: 0, rowBodies: new Map<string, number>() };
        const expandedKeys = new Set<string>();
        const renderRowMenu = (row: { key: string }) => {
            counts.rowBodies.set(row.key, (counts.rowBodies.get(row.key) ?? 0) + 1);
            return null;
        };
        const onToggle = () => {};
        let latestModel: ReturnType<typeof useProjectsListModel> | undefined;
        function ModelTree() {
            const model = useProjectsListModel();
            latestModel = model;
            counts.modelRenders += 1;
            const source = useProjectsTreeCheckoutFactsSource(model.checkoutRefs);
            const projects = model.treeProjects;
            // Same consumed model/source/row composition as ProjectsColumn; no internal mocks.
            const treeRows = React.useMemo(() => buildProjectsTreeRows({ projects, openRefId: null, expandedKeys }), [projects]);
            const live = React.useMemo(() => ({ source, projects, openRefId: null, expandedKeys }), [source, projects]);
            return <React.Profiler id="projects-tree" onRender={() => { counts.treeCommits += 1; }}>
                <ProjectsTree rows={treeRows} live={live} onToggle={onToggle}
                    onOpenRef={model.openTreeRef} renderRowMenu={renderRowMenu} />
            </React.Profiler>;
        }
        await renderScreen(<ModelTree />);
        expect(counts.rowBodies.size).toBe(150);
        counts.modelRenders = 0;
        counts.treeCommits = 0;
        counts.rowBodies.clear();
        return { counts, workspaceRefs, getModel: () => latestModel! };
    }

    it.each(['unrelated-session', 'other-home-reachability', 'unlisted-machine-success', 'reachable-machine-success'] as const)(
        'keeps 150 Projects quiet for five %s arrivals', async kind => {
            const { counts } = await mountTree();
            const { recordMachineRequestSucceeded, recordMachineRequestFailed } =
                await import('@/sync/domains/machines/reachability/machineReachability');
            for (let index = 0; index < 5; index += 1) {
                await act(async () => {
                    if (kind === 'unrelated-session') {
                        const row = createSessionListRenderableSessionFixture({ id: 'unrelated',
                            active: true, activeAt: Date.now(), thinking: Boolean(index % 2),
                            metadata: { machineId: 'machine', path: '/outside-the-tree' } });
                        storage.setState({ sessionListRowsByServerId: { [serverId]: { unrelated: row } },
                            sessionListRenderableDelta: { revision: index + 1, changedSessionIds: ['unrelated'], removedSessionIds: [], rebuiltSessionListIndex: false } });
                    } else if (kind === 'other-home-reachability') {
                        const input = { serverId: 'unrelated-home', accountId: 'unrelated-account', machineId: 'foreign', observedAtMs: Date.now() + index };
                        if (index % 2) recordMachineRequestSucceeded(input);
                        else recordMachineRequestFailed(input);
                    } else {
                        recordMachineRequestSucceeded({ serverId, accountId: 'account-a',
                            machineId: kind === 'reachable-machine-success' ? 'machine' : `unlisted-${index}` });
                    }
                });
            }
            expect({ modelRenders: counts.modelRenders, treeCommits: counts.treeCommits,
                rowBodyRenders: [...counts.rowBodies.values()].reduce((sum, value) => sum + value, 0) })
                .toEqual({ modelRenders: 0, treeCommits: 0, rowBodyRenders: 0 });
        },
    );

    // Rename, add and remove are rare, user-initiated events: they re-render the tree's sections
    // rather than isolating the unaffected ones. Pins that the change itself still reaches the rows.
    it.each(['rename', 'add', 'remove'] as const)('renders a structural %s of one Project', async kind => {
        const { counts, workspaceRefs, getModel } = await mountTree();
        const target = workspaceRefs[0]!;
        const nextRefs = kind === 'rename' ? [{ ...target, label: 'Renamed Project' }, ...workspaceRefs.slice(1)]
            : kind === 'remove' ? workspaceRefs.slice(1)
                : [...workspaceRefs, { ...target, id: 'added', projectKey: 'added-project', rootPath: '/added' }];
        const changedRef = kind === 'add' ? nextRefs[nextRefs.length - 1]! : target;
        const changedKey = buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId, id: changedRef.id });
        const previousRevisions = storage.getState().projectAccountRows!.revisionsByPhysicalKey;
        await act(async () => { applyProjectAccountRowsFixture(storage, { workspaceRefs: nextRefs,
            // Removal requires an explicit newer tombstone at the real admission owner;
            // omission from a census must not erase a previously admitted row.
            revisionsByPhysicalKey: { ...previousRevisions, [changedKey]: (previousRevisions[changedKey] ?? -1) + 1 },
        }); });
        const projects = getModel().treeProjects;
        expect(projects).toHaveLength(kind === 'add' ? 151 : kind === 'remove' ? 149 : 150);
        if (kind === 'rename') expect(projects.find(project => project.key === 'anchor')?.name).toBe('Renamed Project');
        if (kind === 'remove') expect(projects.some(project => project.key === 'anchor')).toBe(false);
        expect(counts.treeCommits).toBeGreaterThan(0);
        const affectedKey = kind === 'add' ? 'added-project' : 'anchor';
        if (kind !== 'remove') expect(counts.rowBodies.get(affectedKey)).toBe(1);
        else expect(counts.rowBodies.has(affectedKey)).toBe(false);
    });
});

describe('Projects model Action admission', () => {
    // Owner 11-15 (MOBILE-FIX-1115 H6): rows read "Loading… · /path". A Machine whose name is still loading has no
    // name yet: the row leaves it out rather than printing the placeholder, or calling it unlisted.
    it('gives a Machine whose name is still loading no name, never the loading placeholder', async () => {
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([{ ...machine, metadata: null, availability: undefined }], true, { sourceServerId: serverId });
        const hook = await renderHook(() => useProjectsListModel());
        const { t } = await import('@/text');
        const name = hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName;
        expect(name).not.toBe(t('common.loading'));
        expect(name).not.toBe(t('machine.unlistedMachine'));
        expect(name).toBeNull();
        await hook.unmount();
    });

    // QA-WAVE-1115 (H6): the phone list named ~38 listed Machines "Removed machine" for ~20 s on first load, while the
    // Home's Machine list was still arriving. Missing from a list that is still loading is resolving, not removed.
    it('keeps a Machine missing from a Machine list still loading unnamed, and calls it removed only once the list settles', async () => {
        const other = createMachineFixture({ id: 'other', activeAt: Date.now() });
        storage.setState({ machines: { other }, machineListByServerId: { [serverId]: [other] },
            machineListStatusByServerId: { [serverId]: 'loading' } });
        const hook = await renderHook(() => useProjectsListModel());
        const { t } = await import('@/text');
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName ?? null).toBeNull();
        await act(async () => { storage.setState({ machineListStatusByServerId: { [serverId]: 'idle' } }); });
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName).toBe(t('machine.unlistedMachine'));
        await hook.unmount();
    });

    it('uses canonical display names while Machine content is hydrating and follows name updates without fetching', async () => {
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        const hydrating = { ...machine, metadata: null, availability: undefined };
        storage.getState().applyMachines([hydrating], true, { sourceServerId: serverId });
        storage.getState().replaceMachineDisplays([{
            ...machine, metadata: { ...machine.metadata!, displayName: 'Build machine' },
        }], { sourceServerId: serverId });
        const hook = await renderHook(() => useProjectsListModel());
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName).toBe('Build machine');
        homes.requests.length = 0;
        await act(async () => {
            storage.getState().replaceMachineDisplays([{
                ...machine, metadata: { ...machine.metadata!, displayName: 'Renamed build machine' },
            }], { sourceServerId: serverId });
        });
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName).toBe('Renamed build machine');
        expect(homes.requests).toEqual([]);
        await act(async () => {
            storage.getState().applyMachines([{ ...hydrating,
                availability: { kind: 'locked', reason: 'decryption_failed' },
            }], true, { sourceServerId: serverId });
        });
        const { t } = await import('@/text');
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName).toBe(t('machine.lockedMachine'));
        await act(async () => {
            storage.getState().replaceMachineDisplays([machine], { sourceServerId: serverId });
        });
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.machineName).toBe(t('machine.lockedMachine'));
        await hook.unmount();
    });

    it('does not render 150 unchanged Projects on five admitted Machine heartbeats', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        // Include the admitted Home fixture's existing anchor: this cost case
        // adds rows and does not test withdrawal of a previously admitted row.
        const workspaceRefs = Array.from({ length: 150 }, (_, index) => ({
            id: index === 0 ? 'ref' : `ref-${index}`, serverId, machineId: machine.id,
            rootPath: index === 0 ? '/repo' : `/repo-${index}`,
            // Projects the person opened: the list holds Projects the person added (owner 11-08).
            projectKey: index === 0 ? 'anchor' : `project-${index}`, createdAtMs: 1, lastOpenedAtMs: 1,
        }));
        rows = workspaceRefs.map((ref): ProjectAccountRowV1 => {
            const key = { kind: 'workspace-ref' as const, serverId, id: ref.id };
            return { key, revision: 0, content: { t: 'plain', v: { key, value: ref } } };
        });
        applyProjectAccountRowsFixture(storage, { workspaceRefs });
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useProjectsListModel(); });
        expect(hook.getCurrent().treeProjects).toHaveLength(150);
        const before = renders;
        for (let index = 1; index <= 5; index += 1) {
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: machine.activeAt + index }], false, { sourceServerId: serverId });
            });
        }
        expect(renders - before).toBe(0);
        await hook.unmount();
    });

    it('does not rebuild the Projects tree for Machine daemon publications that change no fact the tree shows', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const hook = await renderHook(() => useProjectsListModel());
        expect(hook.getCurrent().treeProjects).toHaveLength(1);
        const before = treeBuilds.count;
        for (let index = 1; index <= 5; index += 1) {
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: machine.activeAt + index,
                    daemonStateVersion: (machine.daemonStateVersion ?? 0) + index,
                    daemonState: { status: 'running', resources: { publication: index } } }], false, { sourceServerId: serverId });
            });
        }
        expect(treeBuilds.count - before).toBe(0);
        // A fact the tree shows (the Machine's home directory) still rebuilds it.
        await act(async () => {
            storage.getState().applyMachines([{ ...machine, metadata: { ...machine.metadata!, homeDir: '/Users/moved' },
                metadataVersion: (machine.metadataVersion ?? 0) + 1 }], false, { sourceServerId: serverId });
        });
        expect(treeBuilds.count - before).toBeGreaterThan(0);
        await hook.unmount();
    });

    it('never dims a retained checkout as offline while its Machine presence is withdrawn', async () => {
        const machine = createAnsweredMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] } });
        const hook = await renderHook(() => useProjectsListModel());
        const scope = { serverId, accountId: 'account-a' };
        // Losing the connection is no news about the Machine: its last answer stands.
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.offline).toBe(false);
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.offline).toBe(false);
        const { recordMachineRequestFailed, recordMachineRequestSucceeded } =
            await import('@/sync/domains/machines/reachability/machineReachability');
        await act(async () => recordMachineRequestFailed({ ...scope, machineId: machine.id }));
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.offline).toBe(true);
        expect(hook.getCurrent().addFirstMachines).toEqual([]);
        await act(async () => recordMachineRequestSucceeded({ ...scope, machineId: machine.id }));
        expect(hook.getCurrent().treeProjects[0]?.checkouts[0]?.offline).toBe(false);
        expect(hook.getCurrent().addFirstMachines.map(machine => machine.id)).toEqual(['machine']);
        await hook.unmount();
    });

    it('disabled authoring cannot open New session here through the Projects model', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'session.authoring.open': { disabledSurfaces: ['ui'] } },
        }) };
        storage.getState().applySettingsForScope(scope, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const before = listNewSessionDraftProjections(scope);
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        expect(await hook.getCurrent().newSessionHere(ref)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
        expect(listNewSessionDraftProjections(scope)).toEqual(before);
        expect(routerPush).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('says why a Project could not be hidden instead of only that saving failed', async () => {
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        alerts.mockClear();
        const hook = await renderHook(useProjectsListModel);
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        // Another device changed the Project after this one read it.
        rows = rows.map(row => row.key.kind === 'project-organization' ? { ...row, revision: 7 } : row);
        let hidden: boolean | undefined;
        await act(async () => { hidden = await hook.getCurrent().setProjectHidden(ref, true); });
        expect(hidden).toBe(false);
        const details = alerts.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details?.onPress).toBeTypeOf('function');
        details?.onPress?.();
        expect(readActionFailureDetails(alerts.mock.calls.at(-1)?.[1])).toMatchObject({ code: 'project_visibility_conflict' });
        await hook.unmount();
    });

    it('New session here obeys the authoring Action policy and keeps its Project draft local until the person writes', async () => {
        await homes.requireUiApproval(serverId, 'session.authoring.open');
        const { listNewSessionDraftProjections } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId, accountId: 'account-a' };
        const before = listNewSessionDraftProjections(scope);
        const sessionsBefore = storage.getState().sessions;
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const hook = await renderHook(() => {
            const model = useProjectsListModel();
            return { ...model, rowCreation: useProjectRowCreationActions(model) };
        });
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        // The person's own Ask is answered in place and leaves nothing in the Inbox.
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const refused = holdNativeConfirmation();
        await act(async () => {
            const opening = hook.getCurrent().rowCreation.newSession(ref);
            await vi.waitFor(() => expect(refused.presented).toHaveLength(1), { timeout: 10_000 });
            expect(routerPush).not.toHaveBeenCalled();
            refused.settle(false);
            await opening;
        });
        expect(listNewSessionDraftProjections(scope)).toEqual(before);
        expect(routerPush).not.toHaveBeenCalled();
        expect(storage.getState().sessions).toBe(sessionsBefore);
        expect(hook.getCurrent().projectActionApproval).toBeNull();
        expect(alerts).not.toHaveBeenCalled();
        const agreed = holdNativeConfirmation();
        await act(async () => {
            const opening = hook.getCurrent().rowCreation.newSession(ref);
            await vi.waitFor(() => expect(agreed.presented).toHaveLength(1), { timeout: 10_000 });
            agreed.settle(true);
            await opening;
        });
        // Project placement is opener context: the composer opens on it, but no Account draft exists until the person writes.
        expect(routerPush).toHaveBeenCalledTimes(1);
        const draftId = String(routerPush.mock.calls[0]?.[0]?.params?.draftId);
        // The remote no-write count is proven at the seed owner (`newSessionSeedComposer.test.ts`); here: no kept draft.
        expect(listNewSessionDraftProjections(scope)).toHaveLength(before.length);
        expect(readNewSessionDraftProjectionFromRepository({ scope, draftId })?.draft)
            .toMatchObject({ selectedMachineId: 'machine', selectedPath: '/repo', targetServerId: serverId });
        const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
        const { flushSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const owner = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } });
        await act(async () => {
            owner.replaceDocument({ ...owner.read().document, text: 'Start in this Project' });
            await flushSessionDraft({ scope, address: { kind: 'newSession', draftId } });
        });
        expect(listNewSessionDraftProjections(scope)).toHaveLength(before.length + 1);
        expect(readNewSessionDraftProjectionFromRepository({ scope, draftId })?.draft)
            .toMatchObject({ selectedMachineId: 'machine', selectedPath: '/repo', input: 'Start in this Project' });
        expect(storage.getState().sessions).toBe(sessionsBefore);
        await hook.unmount();
    });

    it('expires a checkout online state without another Machine notification and recovers on heartbeat', async () => {
        // An older daemon reports no presence of its own, so the app ages its last heartbeat.
        const machine = createAnsweredMachineFixture({ id: 'machine', activeAt: Date.now(), presenceProtocolVersion: undefined });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] } });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const hook = await renderHook(() => useProjectsListModel());
        const online = () => hook.getCurrent().treeProjects[0]?.checkouts[0]?.offline === false;
        expect(online()).toBe(true);
        await act(async () => { vi.advanceTimersByTime(60_001); });
        expect(online()).toBe(false);
        const heartbeat = createAnsweredMachineFixture({ ...machine, activeAt: Date.now() });
        await act(async () => { storage.setState({ machines: { machine: heartbeat }, machineListByServerId: { [serverId]: [heartbeat] } }); });
        expect(online()).toBe(true);
        await hook.unmount();
    });

    it('presents the typed Forget refusal instead of a generic removal failure', async () => {
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'projects.workspace.forget': { disabledSurfaces: ['ui'] },
        } }) };
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        let outcome: unknown;
        await act(async () => { outcome = await hook.getCurrent().removeProject(ref); });
        expectRemovalFailureDetails(alerts, outcome);
        expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).not.toBeNull();
        await hook.unmount();
    });

    it('denied unlinked Forget leaves the accepted ref intact; granted Forget retires it', async () => {
        await homes.requireUiApproval(serverId, 'projects.workspace.forget');
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const denied = holdNativeConfirmation();
        await act(async () => {
            const removal = hook.getCurrent().removeProject(ref);
            await vi.waitFor(() => expect(denied.presented).toHaveLength(1), { timeout: 10_000 });
            expect(homes.requestsFor(mutationPath)).toEqual([]);
            denied.settle(false);
            expect(await removal).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        });
        expect(homes.requestsFor(mutationPath)).toEqual([]);
        expect(alerts).not.toHaveBeenCalled();
        expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).not.toBeNull();
        expect(hook.getCurrent().projectActionApproval).toBeNull();
        const granted = holdNativeConfirmation();
        await act(async () => {
            const removal = hook.getCurrent().removeProject(ref);
            await vi.waitFor(() => expect(granted.presented).toHaveLength(1), { timeout: 10_000 });
            granted.settle(true);
            expect(await removal).toMatchObject({ ok: true });
        });
        expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).toBeNull();
        await hook.unmount();
    });

    it('goes back to Projects after removing the Project that is open', async () => {
        await homes.setActionPolicy(serverId, 'projects.workspace.forget', 'ui', 'allowed');
        const { ProjectsColumn } = await import('./ProjectsColumn');
        route.pathname = '/projects/ref/overview';
        try {
            const screen = await renderScreen(<ProjectsColumn />);
            const menu = screen.root.findAll(node => node.props.workspaceRef?.id === 'ref' && 'onRemove' in node.props)[0]!;
            await act(async () => {
                menu.props.onRemove();
                await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/projects'), { timeout: 10_000 });
            });
            expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).toBeNull();
            await screen.unmount();
        } finally { route.pathname = '/projects'; }
    });

    it('opens New session here with exact placement and offers the same Clone/Manage data', async () => {
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        const result = await hook.getCurrent().newSessionHere(ref);
        expect(result).toMatchObject({ ok: true, result: { kind: 'opened' } });
        if (!result.ok) throw new Error('Expected an admitted authoring Action');
        const opened = SessionAuthoringOpenResultV1Schema.parse(result.result);
        if (opened.kind !== 'opened') throw new Error('Expected a seeded New Session draft');
        expect(routerPush).toHaveBeenCalledWith({ pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }) });
        expect(readNewSessionDraftProjectionFromRepository({ scope: { serverId, accountId: 'account-a' }, draftId: opened.draftId })?.draft)
            .toMatchObject({ selectedMachineId: 'machine', selectedPath: '/repo', targetServerId: serverId });
        expect(hook.getCurrent().addSources).toMatchObject({ yours: [], teams: [], onManage: expect.any(Function) });
        expect(hook.getCurrent().cloneRepository).toBeTypeOf('function');
        await hook.unmount();
    });

    it('opens a managed row in place through the shared row creation action instead of starting on its controller', async () => {
        const ref = ProjectAccountWorkspaceRefV1Schema.parse({ v: 2, kind: 'managed', id: 'guest-checkout',
            serverId, projectKey: 'anchor', managedId: 'guest', controller: { machineId: 'machine', installationId: 'install' },
            rootPath: '/repo', createdAtMs: 1 });
        const key = { kind: 'workspace-ref' as const, serverId, id: ref.id };
        rows.push({ key, revision: 0, content: { t: 'plain', v: { key, value: ref } } });
        const prior = rows[0]?.content;
        if (prior?.t !== 'plain') throw new Error('Expected the same-path controller checkout');
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [ProjectAccountWorkspaceRefV1Schema.parse(prior.v.value), ref] });
        const hook = await renderHook(() => useProjectRowCreationActions(useProjectsListModel()));
        await act(async () => { await hook.getCurrent().newSession(ref); });
        expect(routerPush).toHaveBeenCalledWith({ pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }) });
        const draftId = String(routerPush.mock.calls[0]?.[0]?.params?.draftId);
        expect(readNewSessionDraftProjectionFromRepository({ scope: { serverId, accountId: 'account-a' }, draftId })?.draft)
            .toMatchObject({ sessionPlacement: { kind: 'in_place', workspace: { kind: 'managed', workspaceId: ref.id, managedId: 'guest' } } });
        await hook.unmount();
    });

    it('renames, clears the label and pins the existing anchor through the admitted metadata Action', async () => {
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        await act(async () => { await hook.getCurrent().renameProject(ref); });
        expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).toMatchObject({ t: 'plain', v: { value: { label: 'Renamed', projectKey: 'anchor' } } });
        await act(async () => { await hook.getCurrent().resetProjectName(ref); await hook.getCurrent().togglePinned(ref.id); });
        expect(rows.find(row => row.key.kind === 'workspace-ref')?.content).toMatchObject({ t: 'plain', v: { value: { label: null, projectKey: 'anchor' } } });
        expect(rows.find(row => row.key.kind === 'project-organization')?.content).toMatchObject({ t: 'plain', v: { value: { pinned: true } } });
        await hook.unmount();
    });

    it('shows no error when the person says No to their own Project change', async () => {
        await homes.requireUiApproval(serverId, 'projects.workspace.update');
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        const question = holdNativeConfirmation();
        await act(async () => {
            const pinning = hook.getCurrent().togglePinned(ref.id);
            await vi.waitFor(() => expect(question.presented).toHaveLength(1), { timeout: 10_000 });
            question.settle(false);
            await pinning;
        });
        expect(homes.requestsFor(mutationPath)).toEqual([]);
        expect(alerts).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it.each([false, true])('keeps linked Forget intact on Stop approval or refusal (disabled=%s)', async disabled => {
        // Forget itself is already allowed here; the question under test is the one that stops the sync.
        await homes.setActionPolicy(serverId, 'projects.workspace.forget', 'ui', 'allowed');
        if (disabled) await homes.setActionPolicy(serverId, ['workspace.sync.relationship.terminate'], 'ui', 'off');
        else await homes.requireUiApproval(serverId, 'workspace.sync.relationship.terminate');
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const target = { id: 'target', serverId, machineId: 'other', rootPath: '/target', projectKey: 'anchor', createdAtMs: 1 };
        const targetKey = { kind: 'workspace-ref' as const, serverId, id: 'target' };
        const policy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationship = WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'link', controllerMachineId: 'machine',
            alphaWorkspaceRefId: 'ref', betaWorkspaceRefId: 'target', mode: 'keep_synced', enabled: false,
            contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 });
        const graphKey = { kind: 'relationship-graph' as const };
        rows.push({ key: targetKey, revision: 0, content: { t: 'plain', v: { key: targetKey, value: target } } },
            { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships: [relationship] } } } });
        const sourceContent = rows[0]?.content;
        if (sourceContent?.t !== 'plain' || sourceContent.v.key.kind !== 'workspace-ref') throw new Error('Expected a plain source workspace fixture');
        applyProjectAccountRowsFixture(storage, {
            workspaceRefs: [ProjectAccountWorkspaceRefV1Schema.parse(sourceContent.v.value), target],
            relationships: [relationship],
        });
        const before = [...rows];
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const stop = disabled ? null : holdNativeConfirmation();
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups.flatMap(group => group.items).find(item => item.id === 'ref');
        if (!ref) throw new Error('Expected the source workspace fixture');
        expect(storage.getState().projectAccountRows?.relationships).toHaveLength(1);
        let outcome: unknown;
        await act(async () => {
            const removal = hook.getCurrent().removeProject(ref);
            if (stop) {
                await vi.waitFor(() => expect(stop.presented).toHaveLength(1), { timeout: 10_000 });
                expect(rows).toEqual(before);
                stop.settle(false);
            }
            outcome = await removal;
        });
        if (disabled) {
            expectRemovalFailureDetails(alerts, outcome);
            expect(rows).toEqual(before);
            await hook.unmount();
            return;
        }
        // The person said No to stopping the sync: the checkout and its link both stay, without an error.
        expect(outcome).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(alerts).not.toHaveBeenCalled();
        expect(rows).toEqual(before);
        expect(homes.requestsFor(mutationPath)).toEqual([]);
        await hook.unmount();
    });

    it.each([
        { controller: 'deleted', linked: true, revokedAt: 5, removed: true },
        { controller: 'deleted', linked: false, revokedAt: 5, removed: true },
        { controller: 'only off', linked: true, revokedAt: null, removed: false },
    ])('removes a Project whose computer is $controller (synced copy=$linked): $removed', async ({ linked, revokedAt, removed }) => {
        await homes.setActionPolicy(serverId, ['projects.workspace.forget', 'workspace.sync.relationship.terminate'], 'ui', 'allowed');
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const machine = createMachineFixture({ id: 'machine', active: false, activeAt: 1, revokedAt });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
        const target = { id: 'target', serverId, machineId: 'other', rootPath: '/target', projectKey: 'anchor', createdAtMs: 1 };
        const targetKey = { kind: 'workspace-ref' as const, serverId, id: 'target' };
        const policy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationships = linked ? [WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'link', controllerMachineId: 'machine',
            alphaWorkspaceRefId: 'ref', betaWorkspaceRefId: 'target', mode: 'keep_synced', enabled: true,
            contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 })] : [];
        const graphKey = { kind: 'relationship-graph' as const };
        rows.push({ key: targetKey, revision: 0, content: { t: 'plain', v: { key: targetKey, value: target } } },
            { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships } } } });
        const source = rows[0]?.content;
        if (source?.t !== 'plain') throw new Error('Expected a plain source workspace fixture');
        applyProjectAccountRowsFixture(storage, {
            workspaceRefs: [ProjectAccountWorkspaceRefV1Schema.parse(source.v.value), target], relationships });
        const before = [...rows];
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups.flatMap(group => group.items).find(item => item.id === 'ref');
        if (!ref) throw new Error('Expected the source workspace fixture');
        let outcome: unknown;
        await act(async () => { outcome = await hook.getCurrent().removeProject(ref); });
        const content = (key: ProjectAccountRowV1['key']) => rows.find(row => JSON.stringify(row.key) === JSON.stringify(key))?.content;
        if (removed) {
            expect(outcome).toMatchObject({ ok: true });
            expect(alerts).not.toHaveBeenCalled();
            expect(content({ kind: 'workspace-ref', serverId, id: 'ref' })).toBeNull();
            expect(content(graphKey)).toMatchObject({ v: { value: { relationships: [] } } });
        } else {
            // A computer that is off still keeps the copy: the person hears that, and nothing leaves the list.
            expect(outcome).toMatchObject({ ok: false });
            expect(alerts).toHaveBeenCalled();
            expect(rows).toEqual(before);
        }
        // The copy on the other computer is a Project of its own and stays listed.
        expect(content(targetKey)).toMatchObject({ v: { value: { id: 'target' } } });
        await hook.unmount();
    });

    it('includes group and direct Account grants in the shared admitted Add composition', async () => {
        const shared = [
            { id: 'group-source', revision: 1, name: 'Group source', repository, createdByAccountId: 'owner', owner: { kind: 'account' as const, accountId: 'owner' },
                audience: [{ principal: { kind: 'group', teamId: 'team', groupId: 'group' }, level: 'view' }] },
            { id: 'account-source', revision: 1, name: 'Direct source', repository, createdByAccountId: 'owner', owner: { kind: 'account' as const, accountId: 'owner' },
                audience: [{ principal: { kind: 'account', accountId: 'account-a' }, level: 'view' }] },
        ];
        homes.answer(serverId, `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}&query=`, {
            body: { ok: true, sources: shared, coverage: { complete: true, nextCursor: null } },
        });
        const hook = await renderHook(() => useProjectsListModel());
        await act(async () => { await hook.getCurrent().sourceCreation.controller.load(); });
        expect(hook.getCurrent().addSources?.teams.flatMap(group => group.sources.map(source => source.id)))
            .toEqual(['group-source', 'account-source']);
        await hook.unmount();
    });

    it('lists a Project that only deploys once, with its Environments, never again as saved and not open (R6-LIVE D-8)', async () => {
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] } });
        const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
        const deployed = { id: detail.environment.projectSourceId, revision: 1, name: 'Tide tables', owner: { kind: 'account' as const, accountId: 'account-a' }, createdByAccountId: 'account-a', audience: [] };
        const account = await captureLazyActionAccountContext(serverId);
        await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
            header: { kind: 'deployment-environment.v1', title: 'Production' }, body: JSON.stringify(detail.content) });
        // The Home names each Environment's Project beside the list, as it does for a Project with no checkout here.
        homes.answer(serverId, '/v1/deployments/environments', { body: DeploymentEnvironmentListResultV1Schema.parse({ ok: true,
            items: [detail.environment], currentDeployments: [], runtimeTargetLinks: [], nextCursor: null,
            projectSources: [{ id: deployed.id, name: deployed.name }] }) });
        homes.answer(serverId, `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}&query=`, { body: { ok: true,
            sources: [deployed, { ...deployed, id: 'saved-only', name: 'Seed library' }], coverage: { complete: true, nextCursor: null } } });
        homes.answer(serverId, `/v1/projects/sources/${deployed.id}`, { body: { ok: true, canManage: true, source: deployed } });
        const hook = await renderHook(() => useProjectsListModel());
        try {
            await act(async () => { await hook.getCurrent().sourceCreation.controller.load(); });
            await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().treeProjects.map(project => project.name)).toContain('Tide tables'), { timeout: 10_000 }); });
            expect(hook.getCurrent().deployOnlyCount).toBe(1);
            expect(hook.getCurrent().saved?.items.map(item => item.title)).toEqual(['Seed library']);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it.each(['deployed', 'route-only'])('keeps a hidden %s Project out of the list and count while its route stays open', async scenario => {
        const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] } });
        const deployed = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
        const standalone = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
            serverId, id: 'standalone-env', contentArtifactId: 'standalone-doc', projectSourceId: 'standalone-source',
        }) });
        const source = { id: deployed.environment.projectSourceId, revision: 1, name: 'Deployed checkout',
            owner: { kind: 'account' as const, accountId: 'account-a' }, createdByAccountId: 'account-a', audience: [] };
        const checkoutKey = { kind: 'workspace-ref' as const, serverId, id: 'ref' };
        rows[0] = { key: checkoutKey, revision: 1, content: { t: 'plain', v: { key: checkoutKey, value: {
            id: 'ref', serverId, machineId: 'machine', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1,
            source: { sourceId: source.id, revision: source.revision },
        } } } };
        const visibleKey = { kind: 'workspace-ref' as const, serverId, id: 'visible' };
        rows.push({ key: visibleKey, revision: 1, content: { t: 'plain', v: { key: visibleKey, value: {
            id: 'visible', serverId, machineId: 'machine', rootPath: '/visible', projectKey: 'visible', createdAtMs: 2,
        } } } });
        const visibleOrganization = { kind: 'project-organization' as const, serverId, projectKey: 'visible' };
        rows.push({ key: visibleOrganization, revision: 1, content: { t: 'plain', v: {
            key: visibleOrganization, value: { hidden: false },
        } } });
        homes.answer(serverId, `/v1/projects/sources/${source.id}`, { body: { ok: true, source, canManage: true } });
        homes.answer(serverId, `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}&query=`, {
            body: { ok: true, sources: [source], coverage: { complete: true, nextCursor: null } },
        });
        const account = await captureLazyActionAccountContext(serverId);
        for (const deployment of [deployed, standalone]) await account.createArtifactDocument({
            artifactId: deployment.environment.contentArtifactId,
            header: { kind: 'deployment-environment.v1', title: 'Production' }, body: JSON.stringify(deployment.content),
        });
        homes.answer(serverId, '/v1/deployments/environments', { body: DeploymentEnvironmentListResultV1Schema.parse({ ok: true,
            items: scenario === 'deployed' ? [deployed.environment, standalone.environment] : [standalone.environment],
            currentDeployments: [], runtimeTargetLinks: [], nextCursor: null,
            projectSources: [{ id: source.id, name: source.name }, { id: standalone.environment.projectSourceId, name: 'Deploys only' }],
        }) });
        const { sync } = await import('@/sync/sync');
        expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' });
        const hook = await renderHook(() => useProjectsListModel(), { wrapper: ({ children }) => (
            <CurrentRouteLocationProvider value={{ pathname: '/projects/source', params: { serverId, projectSourceId: source.id } }}>
                {children}
            </CurrentRouteLocationProvider>
        ) });
        try {
            await act(async () => { await hook.getCurrent().sourceCreation.controller.load(); });
            await vi.waitFor(() => {
                expect(hook.getCurrent().projectCount).toBe(3);
                expect(hook.getCurrent().treeProjects.find(project => project.key === 'anchor')?.environments ?? [])
                    .toHaveLength(scenario === 'deployed' ? 1 : 0);
            });
            const ref = hook.getCurrent().groups.projectGroups.find(group => group.projectKey.projectKey === 'anchor')!.items[0]!;
            await act(async () => { await hook.getCurrent().setProjectHidden(ref, true); });
            expect(hook.getCurrent().treeProjects.map(project => project.name)).toContain('Deploys only');
            expect(hook.getCurrent().treeProjects.some(project => project.key === 'visible')).toBe(true);
            expect(hook.getCurrent().projectCount).toBe(2);
            expect(hook.getCurrent().deployOnlyCount).toBe(1);
            await act(async () => { await hook.getCurrent().setProjectHidden(ref, false); });
            expect(hook.getCurrent().projectCount).toBe(3);
            expect(hook.getCurrent().treeProjects.find(project => project.key === 'anchor')?.environments ?? [])
                .toHaveLength(scenario === 'deployed' ? 1 : 0);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('opens Save as a source on the checkout\'s own repository address', async () => {
        const { useProjectsSourcesComposition } = await import('./useProjectsSourcesComposition');
        const hook = await renderHook(() => useProjectsSourcesComposition());
        const listed = await renderHook(() => useProjectsListModel());
        const ref = listed.getCurrent().groups.projectGroups[0]!.items[0]!;
        // The SCM owner recorded the cloned checkout's repository on its accepted ref.
        const cloned = { ...ref, repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/repo' } };
        await act(async () => { expect(await hook.getCurrent().saveAsSource(cloned)).toMatchObject({ kind: 'editing' }); });
        expect(hook.getCurrent().sourceCreation.controller.getSnapshot().creationDraft).toMatchObject({ address: 'github.com/owner/repo' });
        hook.getCurrent().dismissSourceCreation();
        await listed.unmount();
        await hook.unmount();
    });

    it('creates a Source through admission and records provenance on the accepted ref without changing its anchor', async () => {
        homes.answer(serverId, '/v1/projects/sources', { body: {
            ok: true, canManage: true, source: { id: 'source-a', revision: 1,
                name: 'Repository', repository, audience: [], owner: { kind: 'account', accountId: 'account-a' }, createdByAccountId: 'account-a' },
        } });
        const hook = await renderHook(() => useProjectsListModel());
        const ref = hook.getCurrent().groups.projectGroups[0]!.items[0]!;
        await act(async () => { expect(await hook.getCurrent().saveAsSource(ref, { name: 'Repository', repository, audience: [] }))
            .toMatchObject({ kind: 'saved', source: { id: 'source-a' } }); });
        const content = rows.find(row => row.key.kind === 'workspace-ref')?.content;
        expect(content).toMatchObject({ t: 'plain', v: { value: { projectKey: 'anchor', source: { sourceId: 'source-a', revision: 1 } } } });
        expect(homes.requestsFor('/v1/projects/sources')).toHaveLength(1);
        await hook.unmount();
    });
});

describe('Projects model failed census refresh', () => {
    it('keeps a complete cached census and names the failed refresh until a successful read clears it', async () => {
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.setState({ machines: { machine }, machineListByServerId: { [serverId]: [machine] } });
        const hook = await renderHook(() => useProjectsListModel());
        expect(hook.getCurrent().treeProjects).toHaveLength(1);
        expect(hook.getCurrent().staleRows).toBeNull();
        const scope = { serverId, accountId: 'account-a' };

        await act(async () => storage.getState().setProjectAccountRowsStatusForScope(scope, 'error'));
        // The cached rows stay, authorized by nothing new, and the model says they may be stale since the last success.
        expect(hook.getCurrent().treeProjects).toHaveLength(1);
        expect(hook.getCurrent().rowsUnconfirmed).toBeNull();
        expect(hook.getCurrent().staleRows).toEqual({ asOf: expect.any(Number) });

        const { sync } = await import('@/sync/sync');
        await act(async () => { expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' }); });
        expect(hook.getCurrent().staleRows).toBeNull();
        expect(hook.getCurrent().treeProjects).toHaveLength(1);
        await hook.unmount();
    });
});

it('shows the Forget refusal when the Home reports a link newer than the Project list', async () => {
    await homes.setActionPolicy(serverId, 'projects.workspace.forget', 'ui', 'allowed');
    const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
    const hook = await renderHook(() => useProjectsListModel());
    try {
        const model = hook.getCurrent();
        const ref = model.groups.projectGroups[0]!.items[0]!;
        expect(storage.getState().projectAccountRows?.relationships).toHaveLength(0);

        // The Home observes a link created on the other client before this button handler renders it.
        const targetKey = { kind: 'workspace-ref' as const, serverId, id: 'late-target' };
        const graphKey = { kind: 'relationship-graph' as const };
        const contentPolicy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationship = WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'late-link', controllerMachineId: 'machine',
            alphaWorkspaceRefId: ref.id, betaWorkspaceRefId: targetKey.id, mode: 'keep_synced', enabled: true,
            contentPolicy: { ...contentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicy) }, createdAtMs: 1, updatedAtMs: 1 });
        rows.push({ key: targetKey, revision: 0, content: { t: 'plain', v: { key: targetKey, value: {
            id: targetKey.id, serverId, machineId: 'other', rootPath: '/late-target', projectKey: ref.projectKey, createdAtMs: 1,
        } } } }, { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships: [relationship] } } } });
        const before = [...rows];

        let outcome: unknown;
        await act(async () => { outcome = await model.removeProject(ref); });
        expect(storage.getState().projectAccountRows?.relationships).toEqual([relationship]);
        expect(rows).toEqual(before);
        expect(homes.requestsFor(mutationPath)).toEqual([]);
        const details = alerts.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details?.onPress).toBeTypeOf('function');
        const failure = ActionExecuteFailureSchema.parse(outcome);
        expect(failure).toMatchObject({ errorCode: 'workspace_ref_in_use', details: { relationshipIds: ['late-link'] },
            requestId: expect.any(String) });
        details?.onPress?.();
        expect(readActionFailureDetails(alerts.mock.calls.at(-1)?.[1])).toMatchObject({
            code: failure.errorCode, requestId: failure.requestId,
        });
    } finally {
        await hook.unmount();
    }
});
