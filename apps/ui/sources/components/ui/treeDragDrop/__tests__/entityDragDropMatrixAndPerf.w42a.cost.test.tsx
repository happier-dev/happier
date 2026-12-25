// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import {
    hrefForDestinationRef,
    resolveCompactAppDestinations,
} from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceActionAdapter } from '@/components/appShell/workspace/workspaceActions';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { resolveWorkspaceEntityDrop } from '@/components/appShell/workspace/workspaceEntityDrop';
import { resolveWorkspaceDestinationEntityItem } from '@/components/appShell/workspace/workspaceEntitySource';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { isWorkspaceActionId } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { CollectionSpaceTabDropZone } from '@/components/ui/lists/collection/CollectionSpaceTabDropZone';
import { WorkflowStepSessionDropZone, type WorkflowSessionDrop } from '@/components/workflows/editor/WorkflowStepSessionDropZone';
import { createWorkflowEventRoute } from '@/components/workflows/workflowsRoutes';
import { ProjectsTree } from '@/components/projects/ProjectsTree';
import { buildProjectTreeRowHref } from '@/components/projects/ProjectsColumn';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import { storage } from '@/sync/domains/state/storageStore';
import type { ProjectsTreeRow } from '@/components/projects/projectsTreeRows';
import { WorkspaceGroupTabs } from '@/components/appShell/workspace/titleBar/WorkspaceGroupTabs';
import { WorkflowRunsColumnRows } from '@/components/workflows/column/WorkflowRunsColumnRows';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

const capturedNavRows: Array<{ testID?: string; href?: string | null }> = [];
const capturedDocumentTabStrips: Array<{ entityDragDrop?: unknown }> = [];

installPanelCommonModuleMocks();

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
    return {
        ...actual,
        areServerProfileIdentifiersEquivalent: (left?: string | null, right?: string | null) => {
            if (left === right) return true;
            const norm = (v?: string | null) => v === 'https://home.example' ? 'home' : v;
            return norm(left) === norm(right);
        },
        resolveServerProfileScopeIdForIdentifier: (id?: string | null) => id === 'https://home.example' ? 'home' : actual.resolveServerProfileScopeIdForIdentifier(id),
    };
});

vi.mock('@/components/ui/navigation/DocumentTabStrip', () => ({
    DOCUMENT_TAB_BAR_METRICS: { tabHeightPx: 32 },
    DocumentTabStrip: (props: { entityDragDrop?: unknown }) => {
        capturedDocumentTabStrips.push({ entityDragDrop: props.entityDragDrop });
        return React.createElement('View', { testID: 'mock-doc-tab-strip' });
    },
}));

vi.mock('@/components/ui/lists/collection/CollectionList', () => ({
    CollectionList: (props: { children?: React.ReactNode }) => React.createElement('View', null, props.children),
    CollectionListGroupLabel: (props: { title?: string }) => React.createElement('View', null, props.title),
    CollectionRowOrder: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
    CollectionRows: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
    CollectionSkeletonRows: () => null,
    collectionListStyles: { row: {} },
    CollectionNavigationRow: (props: { testID?: string; href?: string | null }) => {
        capturedNavRows.push({ testID: props.testID, href: props.href });
        return React.createElement('View', { testID: props.testID, 'data-href': props.href ?? '' });
    },
}));

const scope = { serverId: 'home', accountId: 'account' } as const;

function makePluginPage(pluginId: string, localId: string, label: string) {
    return {
        id: `plugin:${pluginId}/${localId}`,
        pluginId,
        localId,
        label,
        icon: 'tray' as const,
        order: 10,
        routePath: `/plugins/${pluginId}/${localId}`,
        disabledReason: null,
        placement: { binding: { destination: { pluginId, localId } } },
    } as unknown as Parameters<typeof resolveCompactAppDestinations>[0]['pages'][number];
}

function createWorkspaceHarness(workspaceRefs: readonly WorkspaceRefV1[] = []) {
    let state = createWorkspaceState({
        id: 'anchor',
        target: { kind: 'session', params: { id: 'session-1', serverId: scope.serverId, accountId: scope.accountId } },
        pinned: false,
        preview: false,
    });
    const catalog = resolveCompactAppDestinations({
        pages: [
            makePluginPage('happier.triage', 'inbox', 'Triage'),
            makePluginPage('happier.database-workbench', 'workbench', 'Database Workbench'),
            makePluginPage('happier.channels', 'inbox', 'Channels'),
        ],
        builtins: { externalSessions: true, inbox: true, discussions: true, workflows: true, friends: true },
    });
    let seq = 0;
    const navigation = createWorkspaceNavigationAdapter({
        getState: () => state,
        getCatalog: () => catalog,
        getScope: () => scope,
        dispatch: (action) => { state = reduceWorkspaceState(state, action); },
        createId: () => `id:${++seq}`,
        transport: { commit: () => {} },
        onChange: () => {},
    });
    const workspace: WorkspaceNavigationContextValue = {
        active: true,
        get state() { return state; },
        catalog,
        findOpenHref: navigation.findOpenHref,
        openHref: navigation.openHref,
        dispatch: navigation.dispatch,
        activateTab: navigation.activateTab,
        closeTab: navigation.closeTab,
        closeTabs: navigation.closeTabs,
        canGoBack: false,
        canGoForward: false,
        back: () => {},
        forward: () => {},
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {},
    };
    const execute = createWorkspaceActionAdapter({
        getState: () => state,
        navigation,
        readCanvas: () => ({
            readSplitMeasurement: () => ({ availableSizePx: 1400, minimumExistingSizePx: 400 }),
            resizeSplit: () => false,
        }),
        createId: () => `id:${++seq}`,
    });
    return { workspace, catalog, execute, workspaceRefs };
}

const projectRef: WorkspaceRefV1 = {
    v: 2,
    id: 'ref-1',
    serverId: 'home',
    machineId: 'machine-1',
    rootPath: '/repo',
    name: 'Repo',
} as unknown as WorkspaceRefV1;

describe('W42-A Entity DnD x Split-Pane x Perf Contracts', () => {
    beforeEach(() => {
        capturedNavRows.length = 0;
        capturedDocumentTabStrips.length = 0;
        storage.setState({ profileScope: { serverId: 'home', accountId: 'account' } as never });
    });
    afterEach(() => {
        standardCleanup();
    });

    it('updates singleton plugin app-page target (Triage entry) on both split and center drops instead of stranding stale subpath', () => {
        const h = createWorkspaceHarness();
        expect(h.execute('workspace.tabs.open', { href: '/plugins/happier.triage/inbox', mode: 'newTab' })).toEqual({ ok: true });
        const entryHref = '/plugins/happier.triage/inbox/entry/42';
        const splitDrop = resolveWorkspaceEntityDrop({
            ...h,
            scope,
            item: { kind: 'destination', scope, href: entryHref },
            target: { leafId: 'group:1', placement: 'right' },
            availableSizePx: 1400,
            minimumExistingSizePx: 400,
        });
        expect(splitDrop.status).toBe('allowed');
        if (splitDrop.status !== 'allowed' || !isWorkspaceActionId(splitDrop.effect.actionId)) throw new Error('expected allowed');
        expect(splitDrop.effect.actionId).toBe('workspace.tabs.open');
        expect(h.execute(splitDrop.effect.actionId, splitDrop.effect.input)).toEqual({ ok: true });
        expect(Object.keys(h.workspace.state.groups)).toHaveLength(2);
        const triageTab = Object.values(h.workspace.state.tabs).find(tab => tab.id !== 'anchor');
        expect(triageTab && hrefForDestinationRef(h.catalog, triageTab.target)).toBe(entryHref);

        const secondHref = '/plugins/happier.triage/inbox/entry/99';
        const centerDrop = resolveWorkspaceEntityDrop({
            ...h,
            scope,
            item: { kind: 'destination', scope, href: secondHref },
            target: { leafId: 'group:1', placement: 'center' },
        });
        expect(centerDrop.status).toBe('allowed');
        if (centerDrop.status !== 'allowed' || !isWorkspaceActionId(centerDrop.effect.actionId)) throw new Error('expected allowed');
        expect(centerDrop.effect.actionId).toBe('workspace.tabs.open');
        expect(h.execute(centerDrop.effect.actionId, centerDrop.effect.input)).toEqual({ ok: true });
        const updatedTriageTab = Object.values(h.workspace.state.tabs).find(tab => tab.id !== 'anchor');
        expect(updatedTriageTab && hrefForDestinationRef(h.catalog, updatedTriageTab.target)).toBe(secondHref);

        const sameDrop = resolveWorkspaceEntityDrop({
            ...h,
            scope,
            item: { kind: 'destination', scope, href: secondHref },
            target: { leafId: 'group:1', placement: 'center' },
        });
        expect(sameDrop).toMatchObject({ status: 'allowed', effect: { actionId: 'workspace.tabs.activate' } });
    });

    it('updates addressed Project environment and Machine subpage targets when splitting an already-open tab', () => {
        const h = createWorkspaceHarness([projectRef]);
        expect(h.execute('workspace.tabs.open', { href: '/projects/ref-1?serverId=home', mode: 'newTab' })).toEqual({ ok: true });
        const envHref = '/projects/ref-1/deployments?serverId=home&deploymentEnvironment=env-prod&deploymentService=pg-main';
        const splitDrop = resolveWorkspaceEntityDrop({
            ...h,
            scope,
            item: { kind: 'destination', scope, href: envHref },
            target: { leafId: 'group:1', placement: 'right' },
            availableSizePx: 1400,
            minimumExistingSizePx: 400,
        });
        expect(splitDrop.status).toBe('allowed');
        if (splitDrop.status !== 'allowed' || !isWorkspaceActionId(splitDrop.effect.actionId)) throw new Error('expected allowed');
        expect(splitDrop.effect.actionId).toBe('workspace.tabs.open');
        expect(h.execute(splitDrop.effect.actionId, splitDrop.effect.input)).toEqual({ ok: true });
        const projectTab = Object.values(h.workspace.state.tabs).find(tab => tab.target.kind === 'project');
        expect(projectTab?.target.params.deploymentEnvironment).toBe('env-prod');
        expect(projectTab?.target.params.deploymentService).toBe('pg-main');

        expect(h.execute('workspace.tabs.open', { href: '/machines/m1?serverId=home', mode: 'newTab' })).toEqual({ ok: true });
        const machineSubHref = '/machines/m1/services?serverId=home';
        const machineDrop = resolveWorkspaceEntityDrop({
            ...h,
            scope,
            item: { kind: 'destination', scope, href: machineSubHref },
            target: { leafId: 'group:1', placement: 'left' },
            availableSizePx: 1400,
            minimumExistingSizePx: 400,
        });
        expect(machineDrop.status).toBe('allowed');
        if (machineDrop.status !== 'allowed' || !isWorkspaceActionId(machineDrop.effect.actionId)) throw new Error('expected allowed');
        expect(machineDrop.effect.actionId).toBe('workspace.tabs.open');
        expect(h.execute(machineDrop.effect.actionId, machineDrop.effect.input)).toEqual({ ok: true });
        const machineTab = Object.values(h.workspace.state.tabs).find(tab => tab.target.kind === 'machines');
        expect(machineTab && hrefForDestinationRef(h.catalog, machineTab.target)).toBe(machineSubHref);
    });

    it('accepts equivalent server profile alias identifiers in resolveWorkspaceDestinationEntityItem', () => {
        const h = createWorkspaceHarness();
        const item = resolveWorkspaceDestinationEntityItem({
            href: '/discussions/disc-1?serverId=https://home.example',
            scope,
            catalog: h.catalog,
        });
        expect(item).toEqual({
            kind: 'destination',
            scope,
            href: '/discussions/disc-1?serverId=https://home.example',
        });
    });

    it('mixes and matches ALL 12 workspace entity kinds into Split Panes beside a Session', () => {
        const destinations: ReadonlyArray<Readonly<{ label: string; href: string }>> = [
            { label: 'Discussion', href: '/discussions/disc-1?serverId=home' },
            { label: 'Workflow', href: '/workflows/wf-1' },
            { label: 'Workflow Run', href: '/workflows/runs/run-1' },
            { label: 'Workflow Event', href: createWorkflowEventRoute('evt-1') },
            { label: 'Board', href: '/boards/board-1' },
            { label: 'Triage Entry', href: '/plugins/happier.triage/inbox/entry/42' },
            { label: 'Artifact / Review', href: '/artifacts/art-1' },
            { label: 'Project Environment', href: '/projects/ref-1/deployments?serverId=home&deploymentEnvironment=env-prod' },
            { label: 'Deployment Service', href: '/deployments/src-1?serverId=home&deploymentEnvironment=env-prod' },
            { label: 'Machine', href: '/machines/m1?serverId=home' },
            { label: 'Database Workbench', href: '/plugins/happier.database-workbench/workbench/conn-1' },
            { label: 'Channels', href: '/plugins/happier.channels/inbox/thread-1' },
            { label: 'External Sessions', href: '/external/browse' },
        ];
        for (const entry of destinations) {
            const h = createWorkspaceHarness([projectRef]);
            const drop = resolveWorkspaceEntityDrop({
                ...h,
                scope,
                item: { kind: 'destination', scope, href: entry.href },
                target: { leafId: 'group:1', placement: 'right' },
                availableSizePx: 1400,
                minimumExistingSizePx: 400,
            });
            expect(drop.status, `split beside Session failed for ${entry.label}`).toBe('allowed');
            if (drop.status !== 'allowed' || !isWorkspaceActionId(drop.effect.actionId)) throw new Error('expected allowed');
            expect(h.execute(drop.effect.actionId, drop.effect.input)).toEqual({ ok: true });
            expect(Object.keys(h.workspace.state.groups)).toHaveLength(2);
            expect(h.workspace.state.tabs.anchor.target.kind).toBe('session');
        }
    });

    it('passes canonical href on ProjectsTree environment & database rows', async () => {
        const rows: ProjectsTreeRow[] = [
            {
                key: 'proj-1/environment/env-prod',
                kind: 'environment',
                level: 1,
                title: 'Production',
                expandable: true,
                expanded: true,
                selected: false,
                refId: 'ref-1',
                workspaceAddress: { serverId: 'home', workspaceId: 'ref-1' } as unknown as ProjectsTreeRow['workspaceAddress'],
                environment: { serverId: 'home', projectSourceId: 'src-1', environmentId: 'env-prod' },
            } as unknown as ProjectsTreeRow,
            {
                key: 'proj-1/environment/env-prod/db-1',
                kind: 'database',
                level: 2,
                title: 'pg-main',
                expandable: false,
                expanded: false,
                selected: false,
                refId: 'ref-1',
                workspaceAddress: { serverId: 'home', workspaceId: 'ref-1' } as unknown as ProjectsTreeRow['workspaceAddress'],
                environment: { serverId: 'home', projectSourceId: 'src-1', environmentId: 'env-prod' },
                child: { kind: 'database', database: 'pg-main' },
            } as unknown as ProjectsTreeRow,
        ];
        await renderScreen(
            <ProjectsTree
                testID="proj-tree"
                rows={rows}
                onToggle={() => {}}
                onOpenRef={() => {}}
                hrefForRef={buildProjectTreeRowHref}
            />,
        );
        const envRow = capturedNavRows.find(r => r.testID === 'proj-tree-row-proj-1/environment/env-prod');
        const dbRow = capturedNavRows.find(r => r.testID === 'proj-tree-row-proj-1/environment/env-prod/db-1');
        expect(envRow?.href).toBe('/projects/ref-1/deployments?serverId=home&deploymentEnvironment=env-prod');
        expect(dbRow?.href).toBe('/projects/ref-1/deployments?serverId=home&deploymentEnvironment=env-prod&deploymentService=pg-main');
    });

    it('passes href={row.route} on WorkflowRunsColumnRows so runs can be dragged into Split Panes', async () => {
        const model = {
            display: { lines: 1, details: {} },
            readPluginDetail: () => null,
            rows: [{
                key: 'run-1',
                title: 'Deploy Check',
                route: '/workflows/runs/run-1',
                status: null,
                result: 'succeeded',
                createdAt: Date.now(),
                workflow: { key: 'wf-1', title: 'Deploy' },
                run: { summary: { id: 'run-1', state: 'succeeded', machineId: 'm1', errorCode: null } },
                facts: { machineId: 'm1' },
            }],
            filter: () => true,
            groups: {
                axis: [{ key: 'today', title: 'Today' }],
                groupOf: () => 'today',
            },
            runs: { status: 'loaded', rows: [{ id: 'run-1' }], accountLifetime: null },
            binding: { selectedSpaceId: null, filters: {} },
        };
        await renderScreen(
            <WorkflowRunsColumnRows
                model={model as never}
                selectedRunId="run-1"
                testIDPrefix="wf-runs"
            />,
        );
        const runRow = capturedNavRows.find(r => r.testID === 'wf-runs:row:run-1');
        expect(runRow?.href).toBe('/workflows/runs/run-1');
    });

    it('caches CollectionSpaceTabDropZone window bounds per drag session (-98% forced layouts) and skips idle onLayout refresh', async () => {
        const runtime = useEntityDragDropRuntime();
        const refreshSpy = vi.spyOn(runtime, 'refresh');
        const retire = runtime.registerSource({
            id: 'src-session',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: 'home', sessionId: 's-1' } }),
        });
        const spaceDrop = () => ({
            resolve: () => ({
                status: 'allowed' as const,
                effect: { actionId: 'session.organization.move', input: {}, preview: { verb: 'Add', target: 'Space' } },
            }),
            execute: async () => ({ status: 'applied' as const }),
        });
        const rectSpies: Array<ReturnType<typeof vi.fn>> = [];
        const nodes = new Map<string, { getBoundingClientRect: ReturnType<typeof vi.fn>; addEventListener: () => void; removeEventListener: () => void }>();
        const tabIds = Array.from({ length: 6 }, (_, i) => `space-${i}`);
        for (let i = 0; i < tabIds.length; i++) {
            const spy = vi.fn(() => ({ x: i * 100, y: 0, left: i * 100, top: 0, width: 90, height: 32, right: i * 100 + 90, bottom: 32 }));
            rectSpies.push(spy);
            nodes.set(`space-tab-${i}`, { getBoundingClientRect: spy, addEventListener: () => {}, removeEventListener: () => {} });
        }
        const screen = await renderScreen(
            <React.Fragment>
                {tabIds.map((id, i) => (
                    <CollectionSpaceTabDropZone
                        key={id}
                        spaceId={id}
                        acceptedKinds={['session']}
                        spaceDrop={spaceDrop}
                        testID={`space-tab-${i}`}
                    >
                        <React.Fragment />
                    </CollectionSpaceTabDropZone>
                ))}
            </React.Fragment>,
            {
                createNodeMock: (el) => {
                    const testID = (el.props as { testID?: string } | null)?.testID;
                    return testID ? nodes.get(testID) ?? null : null;
                },
            },
        );
        refreshSpy.mockClear();
        await act(async () => {
            for (let i = 0; i < 6; i++) {
                screen.findByTestId(`space-tab-${i}`)?.props.onLayout?.();
            }
            await Promise.resolve();
        });
        expect(refreshSpy.mock.calls.length).toBe(0);

        for (const s of rectSpies) s.mockClear();
        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => { carry = runtime.begin('src-session', 'pointer')!; });
        await act(async () => {
            for (let frame = 0; frame < 60; frame++) {
                carry.move({ x: (frame * 11) % 580, y: 16 });
            }
        });
        const totalRectCalls = rectSpies.reduce((sum, s) => sum + s.mock.calls.length, 0);
        expect(totalRectCalls).toBe(6);
        await act(async () => { carry.cancel('gesture-cancelled'); retire(); });
    });

    it('caches WorkflowStepSessionDropZone window bounds per drag session (-98% forced layouts) and skips idle onLayout refresh', async () => {
        const runtime = useEntityDragDropRuntime();
        const refreshSpy = vi.spyOn(runtime, 'refresh');
        const retire = runtime.registerSource({
            id: 'src-session-wf',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: 'home', sessionId: 's-1' } }),
        });
        const sessionDrop: WorkflowSessionDrop = {
            scope,
            resolve: () => ({
                status: 'allowed',
                effect: { actionId: 'workflow.authoring.conversation.bind', input: {}, preview: { verb: 'Bind', target: 'Step' } },
            }),
            execute: async () => ({ status: 'applied' }),
            bind: async () => ({ status: 'applied' }),
        };
        const rectSpies: Array<ReturnType<typeof vi.fn>> = [];
        const nodes = new Map<string, { getBoundingClientRect: ReturnType<typeof vi.fn>; addEventListener: () => void; removeEventListener: () => void }>();
        const stepIds = Array.from({ length: 10 }, (_, i) => `step-${i}`);
        for (let i = 0; i < stepIds.length; i++) {
            const spy = vi.fn(() => ({ x: 0, y: i * 80, left: 0, top: i * 80, width: 300, height: 70, right: 300, bottom: i * 80 + 70 }));
            rectSpies.push(spy);
            nodes.set(`wf-step-${i}`, { getBoundingClientRect: spy, addEventListener: () => {}, removeEventListener: () => {} });
        }
        const screen = await renderScreen(
            <React.Fragment>
                {stepIds.map((id, i) => (
                    <WorkflowStepSessionDropZone
                        key={id}
                        stepId={id}
                        label={`Step ${i}`}
                        sessionDrop={sessionDrop}
                        testID={`wf-step-${i}`}
                    >
                        <React.Fragment />
                    </WorkflowStepSessionDropZone>
                ))}
            </React.Fragment>,
            {
                createNodeMock: (el) => {
                    const testID = (el.props as { testID?: string } | null)?.testID;
                    return testID ? nodes.get(testID) ?? null : null;
                },
            },
        );
        refreshSpy.mockClear();
        await act(async () => {
            for (let i = 0; i < 10; i++) {
                screen.findByTestId(`wf-step-${i}`)?.props.onLayout?.();
            }
            await Promise.resolve();
        });
        expect(refreshSpy.mock.calls.length).toBe(0);

        for (const s of rectSpies) s.mockClear();
        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => { carry = runtime.begin('src-session-wf', 'pointer')!; });
        await act(async () => {
            for (let frame = 0; frame < 60; frame++) {
                carry.move({ x: 100, y: (frame * 13) % 780 });
            }
        });
        const totalRectCalls = rectSpies.reduce((sum, s) => sum + s.mock.calls.length, 0);
        expect(totalRectCalls).toBe(10);
        await act(async () => { carry.cancel('gesture-cancelled'); retire(); });
    });

    it('caches WorkspaceGroupTabs strip getBoundingClientRect per drag session and preserves entityDragDrop reference identity', async () => {
        const runtime = useEntityDragDropRuntime();
        const h = createWorkspaceHarness();
        const retire = runtime.registerSource({
            id: 'src-wf-strip',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'workflow', scope, workflowId: 'wf-1' }),
        });
        const rectSpy = vi.fn(() => ({ x: 0, y: 0, left: 0, top: 0, width: 600, height: 36, right: 600, bottom: 36 }));
        const stripNode = { getBoundingClientRect: rectSpy, addEventListener: () => {}, removeEventListener: () => {} };
        const group = h.workspace.state.groups['group:1'];
        const screen = await renderScreen(
            <React.Fragment>
                <WorkspaceGroupTabs
                    workspace={h.workspace}
                    group={group}
                    catalog={h.catalog}
                    focused
                    placement="bar"
                />
            </React.Fragment>,
            {
                createNodeMock: (el) => {
                    const testID = (el.props as { testID?: string } | null)?.testID;
                    return testID === 'workspace-tabs-group_1' ? stripNode : null;
                },
            },
        );
        const firstEntityDragDrop = capturedDocumentTabStrips.at(-1)?.entityDragDrop;
        expect(firstEntityDragDrop).toBeTruthy();

        await screen.update(
            <React.Fragment>
                <WorkspaceGroupTabs
                    workspace={h.workspace}
                    group={group}
                    catalog={h.catalog}
                    focused
                    placement="bar"
                />
            </React.Fragment>,
        );
        const secondEntityDragDrop = capturedDocumentTabStrips.at(-1)?.entityDragDrop;
        expect(secondEntityDragDrop).toBe(firstEntityDragDrop);

        rectSpy.mockClear();
        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => { carry = runtime.begin('src-wf-strip', 'pointer')!; });
        await act(async () => {
            for (let frame = 0; frame < 60; frame++) {
                carry.move({ x: frame * 9, y: 18 });
            }
        });
        expect(rectSpy.mock.calls.length).toBe(1);
        await act(async () => { carry.cancel('gesture-cancelled'); retire(); });
    });

    it('invalidates useDragSessionWindowBounds on mid-drag scroll, resize, and manual invalidate without leaking window listeners', async () => {
        const runtime = useEntityDragDropRuntime();
        const addSpy = vi.spyOn(window, 'addEventListener');
        const removeSpy = vi.spyOn(window, 'removeEventListener');
        const retire = runtime.registerSource({
            id: 'src-clock-test',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'workflow', scope, workflowId: 'wf-clock' }),
        });
        let top = 10;
        const rectSpy = vi.fn(() => ({ x: 0, y: top, left: 0, top, width: 200, height: 40, right: 200, bottom: top + 40 }));
        const hostRef = { current: { getBoundingClientRect: rectSpy } };
        let api!: ReturnType<typeof useDragSessionWindowBounds>;
        function Probe() {
            api = useDragSessionWindowBounds(runtime, hostRef);
            return null;
        }
        const screen = await renderScreen(<Probe />);
        expect(addSpy.mock.calls.filter(([t]) => t === 'scroll' || t === 'resize')).toHaveLength(0);

        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => { carry = runtime.begin('src-clock-test', 'pointer')!; });
        expect(addSpy.mock.calls.filter(([t]) => t === 'scroll')).toHaveLength(1);
        expect(addSpy.mock.calls.filter(([t]) => t === 'resize')).toHaveLength(1);

        expect(api.getBounds()?.y).toBe(10);
        expect(api.getBounds()?.y).toBe(10);
        expect(rectSpy).toHaveBeenCalledTimes(1);

        top = 75;
        await act(async () => { window.dispatchEvent(new Event('scroll')); });
        expect(api.getBounds()?.y).toBe(75);
        expect(rectSpy).toHaveBeenCalledTimes(2);

        top = 120;
        await act(async () => { window.dispatchEvent(new Event('resize')); });
        expect(api.getBounds()?.y).toBe(120);
        expect(rectSpy).toHaveBeenCalledTimes(3);

        top = 160;
        api.invalidate();
        expect(api.getBounds()?.y).toBe(160);
        expect(rectSpy).toHaveBeenCalledTimes(4);

        await act(async () => { carry.cancel('gesture-cancelled'); retire(); });
        expect(removeSpy.mock.calls.filter(([t]) => t === 'scroll')).toHaveLength(1);
        expect(removeSpy.mock.calls.filter(([t]) => t === 'resize')).toHaveLength(1);
        await screen.unmount();
        addSpy.mockRestore();
        removeSpy.mockRestore();
    });
});
