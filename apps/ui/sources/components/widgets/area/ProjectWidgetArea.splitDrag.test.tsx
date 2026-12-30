// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
    buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, flattenWidgetLayoutWidgetsV1,
    WidgetAreaLayoutV1Schema, type WidgetAreaLayoutV1, type WidgetLayoutGroupV1, type WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';

await vi.hoisted(async () => {
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary();
});

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { installEntityDragCancellation } from '@/components/ui/treeDragDrop/entityDragCancellation';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
afterEach(standardCleanup);

await import('@/sync/syncEngine');
await import('@/sync/ops/actions/defaultActionExecutor');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop');
const { ProjectWidgetArea, useProjectWidgetAreaBinding } = await import('./ProjectWidgetArea');
const { ProjectOverviewDocument } = await import('@/components/projects/detail/ProjectOverviewWidgets');
const { WidgetArea } = await import('./WidgetArea');

it.each([
    { scenario: 'missing Machine', machine: 'missing', drop: true, overview: null },
    { scenario: 'matching Machine', machine: 'matching', drop: true, overview: null },
    { scenario: 'cancelled native drag over a matching Machine', machine: 'matching', drop: false, overview: null },
    { scenario: 'two Overview areas', machine: 'matching', drop: false, overview: { width: 900, areas: 2 } },
    { scenario: 'three Overview areas', machine: 'matching', drop: false, overview: { width: 690, areas: 3 } },
] as const)('settles a split Project drag while checking the group ($scenario)', async ({ machine, drop, overview }) => {
    const accountId = 'viewer';
    const fallback = createHomeHubArtifactHttpBoundary(accountId);
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const admissionRead = createDeferred<void>();
    const homeResponse = createDeferred<void>();
    let holdAdmission = false;
    let targetPath: string | null = null;
    let targetReads = 0;
    const connection = await restoreServerAccountForTest({
        accountId, serverUrl: `https://split-widget-${machine}.test`,
        request: (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === targetPath && (init?.method ?? 'GET') === 'GET') targetReads++;
            const response = artifacts.handle(path, init) ?? fallback.request(input, init);
            if (holdAdmission && path.startsWith('/v1/artifacts/')
                && ((init?.method ?? 'GET') === 'GET' || path === '/v1/artifacts/read')) {
                admissionRead.resolve();
                return homeResponse.promise.then(() => response);
            }
            return response;
        },
    });
    const restoreLoader = await installRealActionExecutorModuleLoader();
    const nodes = new Map<string, HTMLElement>();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    let stopCancellation: (() => void) | undefined;
    try {
        await settleInitialHomeReadsForTest();
        const serverId = connection.home.id;
        const machineId = 'shared-machine';
        const machineContext = { machine: { kind: 'value' as const, value: { serverId, machineId } } };
        const surface = (projectId: string): WidgetSurfaceRefV1 => ({ serverId, accountId, owner: { kind: 'project', projectId } });
        targetPath = `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(surface('target'))}`;
        const itemsAt = (projectId: string, items: WidgetAreaLayoutV1['items']) => {
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface: surface(projectId), items });
            const id = buildWidgetSurfaceArtifactIdV1(layout.surface);
            artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: projectId, header: buildWidgetSurfaceArtifactHeaderV1(layout),
                body: JSON.stringify(layout), isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, accountId));
            return () => WidgetAreaLayoutV1Schema.parse(JSON.parse(artifacts.readPlainBody(id)!)).items;
        };
        const vitals = { kind: 'widget' as const, instance: { v: 1 as const, id: 'vitals', definition: { kind: 'builtin' as const, id: 'machine_vitals' as const },
            bindings: { machine: { kind: 'context' as const, slot: 'machine' } } } };
        const about = { kind: 'widget' as const, instance: { v: 1 as const, id: 'about', definition: { kind: 'builtin' as const, id: 'project_about' as const }, bindings: {} } };
        const groupPresentation = { width: 'full', frameStyle: 'card', dividers: 'hairline' } satisfies Pick<WidgetLayoutGroupV1, 'width' | 'frameStyle' | 'dividers'>;
        const sourceItems = itemsAt('source', [{ kind: 'group', id: 'from', ...groupPresentation, context: machineContext, children: [vitals, about] }]);
        const targetItems = itemsAt('target', [{ kind: 'group', id: 'into', ...groupPresentation, children: [about],
            ...(machine === 'matching' ? { context: machineContext } : {}) }]);
        const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
        const refs = {
            source: { id: 'source', serverId, machineId, rootPath: '/source', projectKey: 'source', createdAtMs: 1 },
            target: { id: 'target', serverId, machineId, rootPath: '/target', projectKey: 'target', createdAtMs: 1 },
        };
        let destinationReads = 0;
        function Board({ id, focused, visible = true }: Readonly<{ id: keyof typeof refs; focused: boolean; visible?: boolean }>) {
            const binding = useProjectWidgetAreaBinding({ serverId, projectName: id, projectRef: refs[id] });
            const port = React.useMemo(() => {
                if (id !== 'target' || !overview || !binding.port?.movement) return binding.port;
                const movement = binding.port.movement;
                return { ...binding.port, movement: {
                    ...movement,
                    readAdmission: (...args: Parameters<typeof movement.readAdmission>) => {
                        destinationReads++;
                        return movement.readAdmission(...args);
                    },
                } };
            }, [binding.port, id]);
            return <DestinationInstanceContext.Provider value={{ tabId: id, ref: { kind: 'project', params: { id } },
                pathname: `/projects/${id}`, visible, focused, isFocused: () => focused, navigation }}>
                {id === 'target' && overview && port
                    ? <ProjectOverviewDocument port={port} context={binding.context} projectName={id} />
                    : <ProjectWidgetArea {...binding} projectName={id} testID={id} />}
            </DestinationInstanceContext.Provider>;
        }
        let runtime: ReturnType<typeof useEntityDragDropRuntime> | undefined;
        let focusTarget: () => void;
        let showTarget: () => void;
        function Split() {
            runtime = useEntityDragDropRuntime();
            const [targetFocused, setTargetFocused] = React.useState(false);
            focusTarget = () => setTargetFocused(true);
            const [targetVisible, setTargetVisible] = React.useState(false);
            showTarget = () => setTargetVisible(true);
            return <><Board id="source" focused={!targetFocused} /><Board id="target" focused={targetFocused} visible={targetVisible} /></>;
        }
        const sourceId = 'source.widget.vitals';
        const targetId = overview ? 'project-overview-main' : 'target';
        const groupId = `${targetId}.group.into.group`;
        screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection: null, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
            machineId: null, serverId, platform: 'web', accountLifetime: captureActiveServerAccountScopeLifetime(),
            clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
        }}><Split /></AppShellPluginUiProjectionValueProvider>, {
            createNodeMock: ({ props }) => {
                const id = props.testID;
                if (id !== sourceId && id !== groupId) return null;
                const existing = nodes.get(id);
                if (existing) return existing;
                const node = document.createElement('div');
                node.getBoundingClientRect = () => id === sourceId ? new DOMRect(0, 0, 100, 100) : new DOMRect(400, 0, 100, 100);
                document.body.append(node);
                nodes.set(id, node);
                return node;
            },
        });
        await vi.waitFor(() => expect(nodes.get(sourceId)?.draggable).toBe(true));
        expect(targetReads).toBe(0);
        expect(nodes.has(groupId)).toBe(false);
        await act(async () => showTarget());
        await vi.waitFor(() => {
            expect(nodes.has(groupId)).toBe(true);
            if (!overview) expect(screen!.findHostByTestId('target.widget.about.bodyHeight')).not.toBeNull();
        });
        if (overview) {
            await act(async () => screen!.findHostByTestId('project-overview')!.props.onLayout({ nativeEvent: { layout: { width: overview.width } } }));
            await vi.waitFor(() => expect(screen!.findAllByType(WidgetArea).filter(area => area.props.testID?.startsWith('project-overview-'))).toHaveLength(overview.areas));
        }
        await screen.pressByTestIdAsync('source.organize');
        expect(screen.findByTestId(`${sourceId}.move`)).not.toBeNull();
        stopCancellation = installEntityDragCancellation(runtime!, window);
        const drag = (id: string, type: string, x: number) => nodes.get(id)!.dispatchEvent(
            Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: 50 }),
        );
        holdAdmission = true;
        await act(async () => { drag(sourceId, 'dragstart', 50); });
        await admissionRead.promise;
        if (overview) expect(destinationReads).toBe(1);
        expect(runtime?.getSnapshot()).toMatchObject({ phase: 'carrying', item: { ref: { instanceId: 'vitals' } } });
        await act(async () => {
            // Chromium delivers drop only when the target accepts native drag delivery.
            const accepted = !drag(groupId, 'dragover', 450);
            expect(runtime?.getSnapshot().admission).toMatchObject({ status: 'refused', reason: { code: 'widget_admission_pending' } });
            expect(accepted).toBe(true);
            if (drop) drag(groupId, 'drop', 450);
            drag(sourceId, 'dragend', 450);
        });
        expect(flattenWidgetLayoutWidgetsV1(sourceItems()).map(entry => entry.instance.id)).toContain('vitals');
        expect(flattenWidgetLayoutWidgetsV1(targetItems()).map(entry => entry.instance.id)).not.toContain('vitals');
        holdAdmission = false;
        homeResponse.resolve();
        if (!drop) {
            await act(async () => {});
            expect(runtime?.getSnapshot().phase).toBe('idle');
            expect(flattenWidgetLayoutWidgetsV1(sourceItems()).map(entry => entry.instance.id)).toContain('vitals');
            expect(flattenWidgetLayoutWidgetsV1(targetItems()).map(entry => entry.instance.id)).not.toContain('vitals');
        } else if (machine === 'missing') {
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen?.getTextContent()).toContain('entityDragDrop.surface.widgetNeedsInputs');
            });
            expect(flattenWidgetLayoutWidgetsV1(sourceItems()).map(entry => entry.instance.id)).toContain('vitals');
            expect(flattenWidgetLayoutWidgetsV1(targetItems()).map(entry => entry.instance.id)).not.toContain('vitals');
            await act(async () => focusTarget());
            expect(screen.findByTestId(`${sourceId}.move`)).not.toBeNull();
            expect(screen.findByTestId('source.group.from.move')).not.toBeNull();
        } else {
            await vi.waitFor(() => {
                expect(targetItems()[0]).toMatchObject({ id: 'into', children: [{ instance: { id: 'about' } }, { instance: { id: 'vitals' } }] });
                expect(flattenWidgetLayoutWidgetsV1(sourceItems()).map(entry => entry.instance.id)).not.toContain('vitals');
            });
        }
    } finally {
        homeResponse.resolve();
        stopCancellation?.();
        await screen?.unmount();
        for (const node of nodes.values()) node.remove();
        restoreLoader();
        await connection.dispose();
    }
});
