import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { StrictJsonValueSchema} from '@happier-dev/protocol/json/strictJsonValue';
import { type PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { buildWidgetAreaActionInputV1, createPluginWidgetAreaHostPortV1, PluginUiWidgetAreaRequestV1Schema, PluginUiWidgetAreaResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import {
    createWidgetActionInputResolverV1, createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1, createWidgetAreaLayoutArtifactPortV1,
    buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1, WidgetAreaLayoutV1Schema, WIDGET_SURFACE_ARTIFACT_KIND_V1,
    buildWidgetDefinitionArtifactHeaderV1, WidgetDefinitionV1Schema, flattenWidgetLayoutWidgetsV1,
    type WidgetAreaLayoutV1, type WidgetAreaPresetV1, type WidgetInstanceV1, type WidgetSurfaceRefV1, type WidgetSizeDeclarationV1,
} from '@happier-dev/protocol/widgets';
import { createPluginUiResourceStore, PluginHostApiProvider, PluginUiHostPresentationScope, PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { ScrollArea, WidgetSurface } from '@happier-dev/plugin-ui';

import { flushHookEffects, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { WidgetSetupSubmitResult } from '@/components/widgets/add/widgetSetupModel';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { t } from '@/text';

import { PluginDeclarativeProjectedModelV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/declarativeProjectedModelV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import type { WidgetAreaPort } from './useWidgetAreaLayout';
import { createLayoutArtifactHttpBoundary, createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// Static area consumers reach Sync during collection; install the canonical transport
// before that graph loads, then configure its disconnected delegate below.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const routeBoundary = vi.hoisted(() => ({ resetParams: () => {} }));
vi.mock('expo-router', async () => {
    const router = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    routeBoundary.resetParams = router.resetParams;
    return router.module;
});
// The signed-in viewer is the area's Account: a widget never reads for another viewer.
const viewer = vi.hoisted(() => ({ serverId: 'home', accountId: 'viewer' }));
const widgetDemand = vi.hoisted(() => ({ active: new Set<string>(), offline: new Set<string>(), reads: [] as string[], opens: 0, releases: 0 }));
vi.mock('expo-router/build/react-navigation/native/index', async () => ({
    ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
    useIsFocused: () => true,
}));
// The plugin surface host is the plugin runtime boundary: past it the widget runs its own code. This
// stand-in shows the input the host admitted for it, so a page/pin binding is observable.
vi.mock('@/components/plugins/surfaces', () => ({
    PluginInlineSurfaceHost: (props: { placement: { binding: { surface: { localId: string } } }; launchInput?: Readonly<Record<string, unknown>> }) => {
        const identity = String(props.launchInput?.repository);
        React.useEffect(() => {
            // Plugin execution is a system boundary. Its mounted consumer uses the real Resource
            // lifecycle; only the external read/watch transport is controlled by this fixture.
            const store = createPluginUiResourceStore({ pluginId: 'acme.ci', client: {
                readResource: async () => {
                    if (widgetDemand.offline.has(identity)) throw new Error('test widget host is offline');
                    widgetDemand.reads.push(identity);
                    return { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytes: new TextEncoder().encode('{}') };
                },
                watchResource: async () => {
                    if (widgetDemand.offline.has(identity)) throw new Error('test widget host is offline');
                    widgetDemand.active.add(identity); widgetDemand.opens++;
                    return { dispose: () => { widgetDemand.active.delete(identity); widgetDemand.releases++; } };
                },
            } });
            const unsubscribe = store.getEntry('checks').subscribe(() => {}, true);
            return () => { unsubscribe(); store.dispose(); };
        }, [identity]);
        return `widget:${props.placement.binding.surface.localId} repository:${identity};`;
    },
}));
// Popover positioning/portal and modal placement are platform overlay boundaries; their content renders.
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 640, maxWidth: 800, placement: 'bottom',
    }));
vi.mock('@/components/ui/overlays/FloatingOverlay', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    FloatingOverlay: (props: { children: React.ReactNode }) => <>{props.children}</>,
}));
vi.mock('@/modal/components/BaseModal', () => ({
    BaseModal: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

// Match app startup: publish the real Sync singleton before loading its UI consumers.
await loadSyncSingletonForTests();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
const { CardGridCell } = await import('@/components/ui/cardGrid/CardGrid');
const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { SessionVisualNetworkPanel } = await import('@/components/sessions/board/SessionVisualNetworkPanel');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { WidgetSetupStep } = await import('@/components/widgets/add/WidgetSetupStep');
const { createBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
const { DeclarativePluginSurface } = await import('@/components/plugins/surfaces/DeclarativePluginSurface');
const { createDeclarativeWidgetAreaRender, DeclarativeWidgetArea } = await import('@/components/plugins/surfaces/declarativeWidgetArea');
const { PluginPageWidgetArea, pluginPageWidgetContext } = await import('./PluginPageWidgetArea');
const { WidgetArea } = await import('./WidgetArea');
const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
const { WidgetAreaLayoutBar } = await import('./WidgetAreaLayoutBar');
const { WidgetAreaPresetLine } = await import('./WidgetAreaPresetLine');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
const { ProjectAsideWidgets, ProjectWidgetArea } = await import('./ProjectWidgetArea');
const { SessionSurfaceEntityDragHandle } = await import('@/components/sessions/board/SessionSurfaceEntityDrag');
const { storage } = await import('@/sync/domains/state/storage');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { projectWidgetEntityMovementResult, readWidgetEntityMovementAdmission } = await import('@/sync/ops/actions/widgetEntityMovement');

const scope = { serverId: 'home', accountId: 'viewer' };
const surface: WidgetSurfaceRefV1 = { ...scope, owner: { kind: 'pluginArea', pluginId: 'acme.prs', pageId: 'overview', area: 'pinned' } };
const declarations = [{ name: 'pinned', contextSchema: { type: 'object', properties: { repository: { type: 'string' } }, required: ['repository'], additionalProperties: false } satisfies PluginJsonSchemaV2 }];
const checks = { pluginId: 'acme.ci', localId: 'checks' };
const fields = [{ path: 'repository', title: 'Repository', widget: 'text' as const, required: true }];
const inputSchema = { type: 'object', properties: { repository: { type: 'string' } }, required: ['repository'], additionalProperties: false } satisfies PluginJsonSchemaV2;
const sizeDeclaration: WidgetSizeDeclarationV1 = { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' };
const projection = widgetProjectionOf([{ ...checks, target: 'app', title: 'Checks', inputs: { fields }, inputSchema, sizeDeclaration }], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
const follow: WidgetInstanceV1 = { v: 1, id: 'follow', definition: { kind: 'installed', surface: checks }, bindings: { repository: { kind: 'context', slot: 'repository' } } };
const pin: WidgetInstanceV1 = { v: 1, id: 'pin', definition: { kind: 'installed', surface: checks }, bindings: { repository: { kind: 'value', value: 'website' } } };

function widgetPlacements(layout: WidgetAreaLayoutV1) {
    return flattenWidgetLayoutWidgetsV1(layout.items).map(({ kind: _kind, ...placement }) => placement);
}

/**
 * Persistence (the Account Artifact transport) and the widget's own descriptor read are the external
 * boundaries; the area Action executor, the mounted area host port with its declared context schema,
 * the Artifact reducer/CAS, the public author component and the host presentation bridge are real.
 */
function createArea(options: Readonly<{ presets?: readonly WidgetAreaPresetV1[]; pageId?: string; beforeRead?(artifactId: string): Promise<void> }> = {}) {
    const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
    const accountTransport = boundary.forAccount(scope.accountId);
    const transport = { ...accountTransport,
        read: async (...args: Parameters<typeof accountTransport.read>) => {
            await options.beforeRead?.(args[0]); return accountTransport.read(...args);
        },
        // The scoped Artifact listing serves the same owner/access/revision as its row read.
        list: async (args: Parameters<NonNullable<typeof boundary.transport.list>>[0]) => {
            const result = await boundary.transport.list!(args);
            return { ...result, items: result.items.map(row => ({ ...row, ownerAccountId: scope.accountId, access: 'owner' as const,
                bodyVersion: boundary.rows.get(row.artifactId)!.revision.bodyVersion })) };
        }, delete: boundary.transport.delete! };
    const storeFor = (ref: WidgetSurfaceRefV1) => createWidgetSurfaceArtifactPortV1(transport, { surface: ref, presets: options.presets, isCurrent: () => true });
    const store = storeFor(surface);
    const area = createWidgetAreaActionPortV1(storeFor);
    const widgetInputs = createWidgetActionInputResolverV1({
        readDescriptor: async () => ({ inputs: { fields }, inputSchema, sizeDeclaration }),
        readContext: async request => request.context.widgetAreaContext?.values ?? {}, readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
    });
    const layouts = createWidgetAreaLayoutArtifactPortV1(transport, { surface, presets: options.presets, isCurrent: () => true });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ widgetAccountScope: () => scope, widgetSurfaceActions: { pluginArea: area }, widgetInputs,
        widgetAreaLayoutSelect: (target, _context, signal) => selectMountedWidgetAreaLayout(target, signal),
        widgetAreaLayouts: {
            list: (_args, _context, signal) => layouts.list(signal),
            create: (args, _context, signal) => layouts.create(args, signal),
            rename: (args, _context, signal) => layouts.rename(args, signal),
            reorder: (args, _context, signal) => layouts.reorder(args, signal),
            delete: (args, _context, signal) => layouts.delete(args, signal),
            reset: (args, _context, signal) => storeFor(args.surface).resetPreset(args.expectedRevision, signal),
            undo: (capture, _context, signal) => storeFor(capture.surface).undoReset(capture, signal),
        },
    }));
    const hostPort = createPluginWidgetAreaHostPortV1({ scope, pluginId: 'acme.prs', pageId: options.pageId ?? 'overview', declarations, isCurrent: () => true,
        execute: (id, input, context) => executor.execute(id, input, { ...context, surface: 'ui', bypassApprovals: true }) });
    // The mounted Host API's area method: the same port the native and declarative bindings reach.
    // A narrow boundary fixture: only the method this surface calls exists.
    const hostApi = {
        widgetArea: (request: unknown, options?: { signal?: AbortSignal }) => hostPort.execute(request, options?.signal),
        readResource: async () => { throw new Error('the page reads no Resource here'); },
    } as unknown as PluginUiHostApi;
    return { store, storeFor, hostApi, executor };
}

const environment = projectHappierUiEnvironment({ theme: projectPluginUiTheme(resolveThemeProfile({ mode: 'light', profile: null })),
    locale: 'en', direction: 'ltr', translations: {}, textScale: 1, reducedMotion: false, screenReaderEnabled: false,
    contrast: 'normal', platform: 'web', colorScheme: 'light', safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } });
const presentationHost = createPluginUiPrivatePresentationHost({ displayName: 'PRs & Issues' }, {
    renderWidgetArea: input => <PluginPageWidgetArea {...input} surfaceName="PRs & Issues" />,
});

function page(hostApi: PluginUiHostApi, repository: unknown, content?: React.ReactNode) {
    return (
        <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current',
            interactionEnabled: true, machineId: 'machine-1', serverId: scope.serverId, platform: 'web',
            accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
            <PluginHostApiProvider hostApi={hostApi}>
                <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost}>
                    {content ?? <WidgetSurface area="pinned" context={{ repository: repository as string }} testID="prs.pinned" />}
                </PluginUiHostPresentationScope>
            </PluginHostApiProvider>
        </AppShellPluginUiProjectionValueProvider>
    );
}

it.each(['available', 'unavailable'] as const)('rechecks the area when the same mounted host finishes connecting (%s)', async outcome => {
    const fixture = createArea();
    let pending = true;
    let publish: ((context: SurfaceContext) => void) | undefined;
    const initial = createPluginSurfaceContextFixture({ machineConnectionPending: true, machineExecutionReady: false });
    const hostApi: PluginUiHostApi = { ...fixture.hostApi,
        context: async () => initial,
        watchContext: async listener => { publish = listener; return { dispose() {} }; },
        widgetArea: async (raw, options) => pending
            ? { ok: false, errorCode: 'plugin_surface_connection_pending', error: 'plugin_surface_connection_pending' }
            : outcome === 'unavailable'
                ? { ok: false, errorCode: 'plugin_mounted_caller_unavailable', error: 'plugin_mounted_caller_unavailable' }
                : fixture.hostApi.widgetArea(raw, options),
    };
    const screen = await renderScreen(<PluginUiProvider hostApi={hostApi} context={initial}>{page(hostApi, 'repo-a')}</PluginUiProvider>);
    await flushHookEffects({ cycles: 8 });
    // Finishing readiness must re-read even when the mounted Host API's identity stays the same.
    pending = false;
    await act(async () => { publish?.(createPluginSurfaceContextFixture({ machineConnectionPending: false, machineExecutionReady: outcome === 'available' })); });
    await flushHookEffects({ cycles: 8 });
    expect(screen.findByTestId('prs.pinned.loading') !== null).toBe(false);
    expect(screen.findByTestId(outcome === 'available' ? 'prs.pinned.empty' : 'prs.pinned.unavailable')).not.toBeNull();
});

it.each(['available', 'unavailable'] as const)('rechecks a declarative area when its host finishes connecting (%s)', async outcome => {
    const fixture = createArea();
    let pending = true;
    const dispatch = async (raw: unknown, options?: { signal?: AbortSignal }) => pending
        ? StrictJsonValueSchema.parse({ ok: false, errorCode: 'plugin_surface_connection_pending', error: 'plugin_surface_connection_pending' })
        : outcome === 'unavailable'
            ? StrictJsonValueSchema.parse({ ok: false, errorCode: 'plugin_mounted_caller_unavailable', error: 'plugin_mounted_caller_unavailable' })
            : StrictJsonValueSchema.parse(await fixture.hostApi.widgetArea(raw as never, options));
    const render = () => page(fixture.hostApi, 'repo-a', <DeclarativeWidgetArea area="pinned" context={{ repository: 'repo-a' }} testID="prs.pinned"
        binding={{ dispatch, surfaceName: 'PRs & Issues', machineConnectionPending: pending, machineExecutionReady: !pending && outcome === 'available' }} />);
    const screen = await renderScreen(render());
    await flushHookEffects({ cycles: 8 });
    pending = false;
    await screen.update(render());
    await flushHookEffects({ cycles: 8 });
    expect(screen.findByTestId('prs.pinned.loading') !== null).toBe(false);
    expect(screen.findByTestId(outcome === 'available' ? 'prs.pinned.empty' : 'prs.pinned.unavailable')).not.toBeNull();
});

it('keeps a named plugin page layout after a reload and uses the default on a different page', async () => {
    const fixture = createArea();
    const anotherPage = createArea({ pageId: 'activity' });
    const dispatchFor = (hostApi: PluginUiHostApi) =>
        async (request: Parameters<PluginUiHostApi['widgetArea']>[0], options?: { signal?: AbortSignal }) =>
            StrictJsonValueSchema.parse(await hostApi.widgetArea(request, options));
    const dispatch = dispatchFor(fixture.hostApi);
    const anotherDispatch = dispatchFor(anotherPage.hostApi);
    await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
    await fixture.executor.execute('widgets.area.layout.create', { surface, layoutId: 'empty', name: 'Empty' }, { surface: 'ui', bypassApprovals: true });
    const render = (pending: boolean, other = false) => page(fixture.hostApi, 'repo-a',
        <DeclarativeWidgetArea area="pinned" context={{ repository: 'repo-a' }} testID="prs.pinned"
            binding={{ dispatch: other ? anotherDispatch : dispatch, surfaceName: 'Test page',
                machineConnectionPending: pending, machineExecutionReady: !pending }} />);
    let screen = await renderScreen(render(false));
    const layout = () => screen.findByType(WidgetArea)?.props.layout.state;
    const owner = () => layout()?.status === 'ready' ? layout().surface.owner : null;
    try {
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.layouts).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'Empty' })])));
        const id = screen.findByType(WidgetAreaLayoutBar).props.layouts.find((entry: { name: string }) => entry.name === 'Empty').id;
        await act(async () => { screen.findByType(WidgetAreaLayoutBar).props.onSelect(id); });
        await vi.waitFor(() => expect(owner()).toMatchObject({ pageId: 'overview', layoutId: 'empty' }));
        await screen.update(render(true));
        await screen.update(render(false));
        await flushHookEffects({ cycles: 8 });
        expect(owner()).toMatchObject({ pageId: 'overview', layoutId: 'empty' });

        await screen.unmount();
        screen = await renderScreen(render(false));
        await vi.waitFor(() => expect(owner()).toMatchObject({ pageId: 'overview', layoutId: 'empty' }));

        await screen.update(render(false, true));
        await vi.waitFor(() => expect(owner()).toMatchObject({ pageId: 'activity' }));
        expect(owner()).not.toHaveProperty('layoutId');
    } finally {
        await screen.unmount();
        routeBoundary.resetParams();
    }
});

it('opens both saved cards from Home even when the followed computer has no projection or Resource connection', async () => {
    const fixture = createArea();
    await fixture.store.apply({ kind: 'add', instance: pin, size: 'small' });
    await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
    const mountedPage = {
        pluginId: 'acme.prs', contributionId: 'overview', surfaceId: 'prs.overview',
        platform: 'web' as const, channel: 'internal' as const, placement: 'appSurface' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime(), serverId: scope.serverId,
        machineId: 'computer-a', occurrenceId: null, resourceScope: [], interactionEnabled: true,
        daemonInteractionEnabled: false,
        widgetAreas: declarations,
        pluginUiProjection: null,
    };
    const controller = createBoundPluginSurfaceController({
        facts: mountedPage,
        binding: { executeHostAction: (id, input, context) =>
            fixture.executor.execute(id, input, { ...context, bypassApprovals: true }) },
    });
    const followedRepository = 'repo-offline';
    widgetDemand.offline.add(followedRepository);
    try {
        const screen = await renderScreen(page(fixture.hostApi, followedRepository,
            <DeclarativeWidgetArea area="pinned" context={{ repository: followedRepository }} testID="prs.pinned"
                binding={{ dispatch: controller.widgetArea!, surfaceName: 'PRs & Issues' }} />));
        await flushHookEffects({ cycles: 8 });
        expect(Boolean(screen.findByTestId('prs.pinned.unavailable'))).toBe(false);
        expect(screen.findByTestId('prs.pinned.widget.pin')).not.toBeNull();
        expect(screen.findByTestId('prs.pinned.widget.follow')).not.toBeNull();
        expect(widgetDemand.active.has('website')).toBe(true);
        expect(widgetDemand.active.has(followedRepository)).toBe(false);
    } finally {
        widgetDemand.offline.delete(followedRepository);
        controller.dispose();
    }
});

it('retries the same edited area after a failed layout read without resetting its saved widgets', async () => {
    let fail = false;
    const fixture = createArea({ beforeRead: async () => { if (fail) throw new Error('Artifact unavailable'); } });
    await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
    await fixture.store.apply({ kind: 'rename', instanceId: follow.id, displayName: 'My checks' });
    fail = true;
    const screen = await renderScreen(page(fixture.hostApi, 'repo-a'));
    await flushHookEffects({ cycles: 8 });
    expect(screen.findByTestId('prs.pinned.unavailable')).not.toBeNull();
    fail = false;
    await screen.pressByTestIdAsync('prs.pinned.retry');
    await vi.waitFor(() => expect(screen.findByTestId(`prs.pinned.widget.${follow.id}`)).not.toBeNull());
    expect(flattenWidgetLayoutWidgetsV1((await fixture.store.read()).items).map(row => row.instance))
        .toEqual([{ ...follow, displayName: 'My checks' }]);
    const retainedBody = screen.findByTestId(`prs.pinned.widget.${follow.id}`);
    fail = true;
    await screen.update(page(fixture.hostApi, 'repo-b'));
    await flushHookEffects({ cycles: 8 });
    expect(screen.findByTestId(`prs.pinned.widget.${follow.id}`)).toBe(retainedBody);
    expect(widgetDemand.active.has('repo-a')).toBe(true);
    expect(screen.findByTestId('prs.pinned.readFailed')).not.toBeNull();
    expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'prs.pinned.readFailed')?.props)
        .toMatchObject({ title: 'widgetAdd.areaUnavailableTitle', diagnosticCode: 'widget_area_unavailable' });
    expect(screen.findByTestId('prs.pinned.retry')).not.toBeNull();
    fail = false;
    await screen.pressByTestIdAsync('prs.pinned.retry');
    await vi.waitFor(() => expect(widgetDemand.active.has('repo-b')).toBe(true));
    expect(screen.findByTestId('prs.pinned.readFailed')).toBeNull();
    expect(screen.findByTestId('prs.pinned.retry')).toBeNull();
});

it('offers page readmission rather than Retry on an area whose Account scope was refused', async () => {
    const fixture = createArea();
    // The public Host API is the authority boundary; a retired mount cannot read through it.
    const hostApi: PluginUiHostApi = { ...fixture.hostApi, widgetArea: async () => ({
        ok: false, errorCode: 'widget_scope_unavailable', error: 'widget_scope_unavailable',
    }) };
    const screen = await renderScreen(page(hostApi, 'repo-a'));
    await flushHookEffects({ cycles: 8 });
    expect(screen.findByTestId('prs.pinned.unavailable')).not.toBeNull();
    expect(screen.findByTestId('prs.pinned.retry')).toBeNull();
    expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'prs.pinned.unavailable')?.props.reason).toBeTruthy();
});

function menuOf(screen: Awaited<ReturnType<typeof renderScreen>>, id: string) {
    return screen.findByTestId(`prs.pinned.widget.${id}.menu`)!.findByType(ItemRowActions);
}
async function runAction(screen: Awaited<ReturnType<typeof renderScreen>>, id: string, actionId: string) {
    // The menu's open entries: group destinations are built only when it opens (`openActions`).
    const menu = menuOf(screen, id).props;
    const action = (menu.openActions?.() ?? menu.actions).find((entry: { id: string }) => entry.id === actionId);
    const onPress = action?.onPress;
    if (!onPress) throw new Error(`Missing widget action handler: ${actionId}`);
    await act(async () => { onPress(); });
    await flushHookEffects({ cycles: 4 });
}

async function submitAreaAdd(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const step = screen.root.findByType(WidgetSetupStep);
    await screen.pressByTestIdAsync(`${step.props.testID}.submit`);
    await flushHookEffects({ cycles: 4 });
}

let viewerConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let viewerRequest: ReturnType<typeof createHomeHubArtifactHttpBoundary>['request'];
beforeEach(async () => {
    viewerRequest = createHomeHubArtifactHttpBoundary(scope.accountId).request;
    viewerConnection = await restoreServerAccountForTest({ serverUrl: 'https://home', accountId: scope.accountId,
        request: (url, init) => viewerRequest(url, init) });
    expect(viewerConnection.home.id).toBe(scope.serverId);
});
afterEach(async () => { standardCleanup(); await viewerConnection?.dispose(); storage.setState({ artifacts: {} }); });

/**
 * Public Project-aside fixture: explicit portable identities and the already-injected upstream
 * Artifact/Action owner, not a Workspace pretending to be the production Project Source producer.
 */
function projectMovementFixture() {
    const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
    const accountTransport = boundary.forAccount(scope.accountId);
    const publish = async (id: string) => {
        const row = await accountTransport.read(id);
        if (row) storage.getState().updateArtifact({ id, title: null, headerVersion: row.revision.headerVersion,
            bodyVersion: row.revision.bodyVersion, seq: row.revision.bodyVersion, createdAt: 0, updatedAt: row.revision.bodyVersion,
            isDecrypted: true, access: 'owner', ownerAccountId: scope.accountId });
    };
    const transport = { ...accountTransport,
        create: async (input: Parameters<typeof accountTransport.create>[0]) => { const row = await accountTransport.create(input); await publish(input.artifactId); return row; },
        update: async (input: Parameters<typeof accountTransport.update>[0]) => { const result = await accountTransport.update(input); if (result.ok) await publish(input.artifactId); return result; },
    };
    const area = createWidgetAreaActionPortV1(ref => createWidgetSurfaceArtifactPortV1(transport, { surface: ref, isCurrent: () => true }));
    const widgetInputs = createWidgetActionInputResolverV1({
        readDescriptor: async () => ({ inputs: { fields }, inputSchema, sizeDeclaration }), readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
    });
    const readInventory = vi.fn(area.read);
    const deps = createActionExecutorBoundaryFixture({ widgetAccountScope: () => scope, widgetSurfaceActions: { project: { ...area, read: readInventory } }, widgetInputs });
    const executor = createActionExecutor(deps);
    const context = { surface: 'ui' as const, bypassApprovals: true, serverId: scope.serverId, expectedAccountId: scope.accountId };
    const admissionContexts = new Map<string, Parameters<typeof readWidgetEntityMovementAdmission>[3]>();
    const readAdmission = vi.fn<NonNullable<WidgetAreaPort['movement']>['readAdmission']>((source, destination, signal) => {
        const admissionContext = { ...context, signal };
        admissionContexts.set(buildWidgetSurfaceArtifactIdV1(destination), admissionContext);
        return readWidgetEntityMovementAdmission(deps, source, destination, admissionContext);
    });
    const bind = (projectId: string) => {
        const ref: WidgetSurfaceRefV1 = { ...scope, owner: { kind: 'project', projectId } };
        // Movement scenarios start from an acknowledged empty document, not first-edit defaults.
        const artifactId = buildWidgetSurfaceArtifactIdV1(ref);
        const empty: WidgetAreaLayoutV1 = { v: 1, surface: ref, items: [] };
        boundary.rows.set(artifactId, { artifactId, header: buildWidgetSurfaceArtifactHeaderV1(empty),
            body: JSON.stringify(empty), revision: { headerVersion: 1, bodyVersion: 1 }, access: 'owner', shared: false });
        const port: WidgetAreaPort = {
            execute: async (operation, signal) => {
                return PluginUiWidgetAreaResultV1Schema.parse(await executor.execute(operation.actionId, buildWidgetAreaActionInputV1(operation, ref), { ...context, signal }));
            },
            movement: {
                readAdmission,
                execute: async effect => {
                    if (effect.actionId !== 'widgets.item.move') throw new Error('fixture movement only admits the canonical widget move Action');
                    return projectWidgetEntityMovementResult(await executor.execute(effect.actionId, effect.input, context), effect);
                },
            },
        };
        return { surface: ref, port, store: createWidgetSurfaceArtifactPortV1(transport, { surface: ref, isCurrent: () => true }) };
    };
    return { first: bind('portable-project-a'), second: bind('portable-project-b'), readInventory, readAdmission, admissionContexts };
}

describe('a plugin page widget area', () => {
    it('opens the child input editor from the group save refusal without retrying the draft', async () => {
        const fixture = createArea();
        await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
        await fixture.store.apply({ kind: 'group_create', groupId: 'inputs', instanceIds: [follow.id] });
        await fixture.store.apply({ kind: 'rename', instanceId: 'inputs', displayName: 'Checks' });
        const hostApi: PluginUiHostApi = { ...fixture.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            return request.operation.actionId === 'widgets.group.inputs.set'
                ? PluginUiWidgetAreaResultV1Schema.parse({
                    ok: false,
                    errorCode: 'widget_inputs_invalid',
                    error: 'widget_inputs_invalid',
                    details: {
                        status: 'invalid',
                        fields: [
                            { path: 'missing', status: 'selection_required', reasonCode: 'widget_context_missing' },
                            { path: 'repository', status: 'invalid', reasonCode: 'widget_input_schema_invalid' },
                        ],
                        blockingChildId: follow.id,
                        blockingFieldPath: 'repository',
                    },
                })
                : fixture.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        const groupId = 'prs.pinned.group.inputs';
        const childRow = `${groupId}.groupInputs.followers.${follow.id}.repair`;
        const fieldId = `${groupId}.groupInputs.field.repository`;
        await flushHookEffects({ cycles: 6 });
        await screen.pressByTestIdAsync(`${groupId}.menu.trigger`);
        await screen.pressByTestIdAsync('groupInputs');
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.trigger`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${fieldId}.trigger`);
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.binding.own`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${fieldId}.binding.own`);
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.input`)).not.toBeNull());
        await act(async () => screen.changeTextByTestId(`${fieldId}.input`, 'another repository'));
        await screen.pressByTestIdAsync(`${groupId}.groupInputs.submit`);
        const pageRefusal = () => screen.findAllByType(SurfaceStateCard)
            .find(node => node.props.testID === 'prs.pinned.writeFailed');
        await vi.waitFor(() => expect(pageRefusal()?.props.diagnosticCode).toBe('widget_inputs_invalid'));
        expect(pageRefusal()?.props.action).toBeUndefined();
        expect(screen.getTextContent()).toContain('widgetAdd.groupChildInputsInvalid');
        expect(screen.findByTestId(childRow)?.props.accessibilityLabel ?? '')
            .toContain('widgetAdd.inputsInvalid');
        await screen.pressByTestIdAsync(childRow);
        await flushHookEffects({ cycles: 6 });
        expect(screen.findByTestId(`${groupId}.groupInputs.submit`)).toBeNull();
        await vi.waitFor(() => expect(screen.findByType(WidgetSetupStep)?.props).toMatchObject({
            testID: 'prs.pinned.widget.follow.editInputs',
            focusPath: 'repository',
        }));
        const group = (await fixture.store.read()).items.find(item => item.kind === 'group');
        expect(group?.kind === 'group' ? group.context ?? {} : null).toEqual({});
    });

    it.each(['applied', 'approvalPending', 'refused'] as const)('retains the group input draft until its real area write is applied (%s)', async kind => {
        const fixture = createArea();
        await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
        await fixture.store.apply({ kind: 'group_create', groupId: 'inputs', instanceIds: [follow.id] });
        await fixture.store.apply({ kind: 'rename', instanceId: 'inputs', displayName: 'Checks' });
        const hostApi: PluginUiHostApi = { ...fixture.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            if (request.operation.actionId === 'widgets.group.inputs.set' && kind !== 'applied') {
                return PluginUiWidgetAreaResultV1Schema.parse(kind === 'approvalPending'
                    ? { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-group', actionId: 'widgets.group.inputs.set' } }
                    : { ok: false, errorCode: 'permission_denied' });
            }
            return fixture.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 6 });
        await screen.pressByTestIdAsync('prs.pinned.group.inputs.menu.trigger');
        await screen.pressByTestIdAsync('groupInputs');
        const fieldId = 'prs.pinned.group.inputs.groupInputs.field.repository';
        const readDraftBinding = () => screen.findAllByType(DropdownMenu).find(row => row.props.testID === fieldId)?.props.selectedId;
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.trigger`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${fieldId}.trigger`);
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.binding.own`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${fieldId}.binding.own`);
        await vi.waitFor(() => expect(readDraftBinding()).toBe('own'));
        await screen.pressByTestIdAsync(`${fieldId}.trigger`);
        await vi.waitFor(() => expect(screen.findByTestId(`${fieldId}.binding.follow`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${fieldId}.binding.follow`);
        await vi.waitFor(() => expect(readDraftBinding()).toBe('follow'));
        await screen.pressByTestIdAsync('prs.pinned.group.inputs.groupInputs.submit');
        await flushHookEffects({ cycles: 6 });
        const group = (await fixture.store.read()).items.find(item => item.kind === 'group');
        if (kind === 'applied') {
            expect(screen.findByTestId(`${fieldId}.trigger`)).toBeNull();
            expect(group?.kind === 'group' ? group.context : null).toEqual({ repository: { kind: 'context', slot: 'repository' } });
        } else {
            expect(readDraftBinding()).toBe('follow');
            expect(group?.kind === 'group' ? group.context ?? {} : null).toEqual({});
            expect(screen.getTextContent()).toContain(kind === 'approvalPending' ? 'widgetAdd.areaApprovalPending' : 'widgetAdd.refusals.areaUnavailable');
        }
    });
    it('shows named layouts through the shared tab owner and switches the displayed document through an agent Action', async () => {
        const selectedSurface: WidgetSurfaceRefV1 = { ...surface, owner: { kind: 'pluginArea', pluginId: 'acme.prs', pageId: 'overview', area: 'pinned', layoutId: 'empty' } };
        const selectedId = buildWidgetSurfaceArtifactIdV1(selectedSurface);
        let selectedReads = 0;
        const { store, hostApi, executor } = createArea({ beforeRead: async id => { if (id === selectedId) selectedReads++; } });
        await store.apply({ kind: 'add', instance: follow, size: 'small' });
        expect(await executor.execute('widgets.area.layout.create', { surface, layoutId: 'empty', name: 'Empty' }, { surface: 'ui', bypassApprovals: true })).toMatchObject({ ok: true });
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 6 });
        expect(screen.findAllByType(WidgetAreaLayoutBar)).toHaveLength(1);
        await vi.waitFor(() => {
            const displayed = screen.findByType(WidgetArea)?.props.layout?.state;
            expect(displayed, JSON.stringify(displayed)).toMatchObject({ status: 'ready' });
            expect(screen.findByType(WidgetAreaLayoutBar)?.props.layouts).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Empty' })]));
        });
        // The stored stock layout keeps the area's declared name (FA18 P4: never "Widget area" once
        // loaded), and the bar heads a section of the page, not the page (FA18 P1).
        expect(screen.findByType(WidgetAreaLayoutBar).props.layouts.find((entry: { isDefault?: boolean }) => entry.isDefault).name).toBe('widgetAdd.areaPinned');
        expect(screen.findByType(WidgetAreaLayoutBar).props.heading).toBe('section');
        // FA19 P6: the bar's accessible names follow the area (never Usage's "Usage views").
        const barLabels = screen.findByType(WidgetAreaLayoutBar).props.labels;
        expect(barLabels.list).toBe('widgetAdd.areaPinned');
        expect(barLabels.current('Empty')).toBe('Empty');
        expect(screen.findByTestId('prs.pinned.widget.follow')).not.toBeNull();
        selectedReads = 0;
        await act(async () => {
            const selected = await executor.execute('widgets.area.layout.select', { surface: { ...surface, owner: { ...surface.owner, layoutId: 'empty' } } }, { surface: 'mcp', bypassApprovals: true });
            expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(screen.findByTestId('prs.pinned.widget.follow')).toBeNull());
        expect(selectedReads).toBe(1);
        const defaultTab = screen.findByType(WidgetAreaLayoutBar).props.layouts.find((entry: { isDefault?: boolean }) => entry.isDefault);
        await act(async () => screen.findByType(WidgetAreaLayoutBar).props.onSelect(defaultTab.id));
        await vi.waitFor(() => expect(screen.findByTestId('prs.pinned.widget.follow')).not.toBeNull());
        // A person's click on the named tab shows it and tells of no failure.
        retirePresentationNotice();
        await act(async () => screen.findByType(WidgetAreaLayoutBar).props.onSelect(selectedId));
        await vi.waitFor(() => expect(screen.findByTestId('prs.pinned.widget.follow')).toBeNull());
        await flushHookEffects({ cycles: 6 });
        expect(readPresentationNotice()).toBeNull();
        await screen.unmount();
        expect(await executor.execute('widgets.area.layout.select', { surface }, { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: false, errorCode: 'widget_area_layout_owner_unavailable' });
    });
    it('resets the displayed plugin preset while another preset read is pending', async () => {
        const initial: WidgetSurfaceRefV1 = { ...surface, owner: { kind: 'pluginArea', pluginId: 'acme.prs', pageId: 'overview', area: 'pinned', layoutId: 'default' } };
        const selected: WidgetSurfaceRefV1 = { ...surface, owner: { kind: 'pluginArea', pluginId: 'acme.prs', pageId: 'overview', area: 'pinned', layoutId: 'other' } };
        let holdSelected = false;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const fixture = createArea({ presets: [{ id: 'default', name: 'Default', items: [] }, { id: 'other', name: 'Other', items: [] }],
            beforeRead: async id => { if (holdSelected && id === buildWidgetSurfaceArtifactIdV1(selected)) await gate; } });
        await fixture.storeFor(initial).apply({ kind: 'add', instance: follow });
        await fixture.storeFor(selected).apply({ kind: 'add', instance: pin });
        const screen = await renderScreen(page(fixture.hostApi, 'happier'));
        try {
            await vi.waitFor(() => expect(screen.findAllByType(WidgetAreaLayoutBar)).toHaveLength(1));
            await act(async () => { expect(await fixture.executor.execute('widgets.area.layout.select', { surface: initial }, { surface: 'mcp', bypassApprovals: true })).toMatchObject({ ok: true }); });
            await vi.waitFor(() => expect(screen.findAllByType(WidgetAreaPresetLine)).toHaveLength(1));
            const line = screen.findByType(WidgetAreaPresetLine);
            const displayed: WidgetSurfaceRefV1 = line.props.surface;
            let selection!: Promise<unknown>;
            await act(async () => {
                holdSelected = true;
                selection = fixture.executor.execute('widgets.area.layout.select', { surface: selected }, { surface: 'mcp', bypassApprovals: true });
            });
            expect(screen.findByType(WidgetAreaPresetLine).props.surface).toEqual(displayed);
            const reset = line.props.presetActions.resetPreset(displayed);
            holdSelected = false; release();
            expect(await selection).toMatchObject({ ok: true });
            const result = await reset;
            expect(result).toMatchObject({ ok: true, result: { undo: { surface: displayed } } });
            expect(widgetPlacements(await fixture.storeFor(initial).read())).toEqual([]);
            expect(widgetPlacements(await fixture.storeFor(selected).read()).map(row => row.instance.id)).toEqual(['pin']);
        } finally { holdSelected = false; release(); await screen.unmount(); }
    });
    it('reserves the dashboard body until its document arrives without offering Add on an unknown layout', async () => {
        const { hostApi } = createArea();
        const port: WidgetAreaPort = { execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) };
        const screen = await renderScreen(page(hostApi, 'happier', <WidgetArea port={port} context={{}}
            layout={{ state: { status: 'loading' }, reload: async () => {}, write: async () => ({ kind: 'applied' }) }}
            geometry="grid" title="Dashboard" surfaceName="Dashboard" testID="loading-area"
            dashboard={{ addLabel: 'Add widget', emptyTitle: 'Empty' }} />));
        expect(screen.findByTestId('loading-area.loading')).not.toBeNull();
        expect(screen.findByTestId('loading-area.add')).toBeNull();
        expect(screen.findByTestId('loading-area.empty')).toBeNull();
    });
    it('holds a page-section area at its settled empty line while it loads, never a card (FA18 P4)', async () => {
        const { hostApi } = createArea();
        const port: WidgetAreaPort = { execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) };
        const screen = await renderScreen(page(hostApi, 'happier', <WidgetArea port={port} context={{}}
            layout={{ state: { status: 'loading' }, reload: async () => {}, write: async () => ({ kind: 'applied' }) }}
            geometry="grid" title="Pinned" surfaceName="Widget areas" testID="section-area"
            dashboard={{ addLabel: 'Add widget', emptyTitle: 'Empty', holdsEmptyLineWhileLoading: true }} />));
        expect(screen.findByTestId('section-area.loading')).not.toBeNull();
        expect(screen.findAllByType(WidgetFrame)).toHaveLength(0);
        expect(screen.findByTestId('section-area.add')).toBeNull();
    });
    it.each([false, true])('reaches the full untitled group menu through Organize on desktop (dashboard=%s)', async dashboard => {
        const fixture = projectMovementFixture().first;
        await fixture.store.apply({ kind: 'add', instance: follow, size: 'small' });
        await fixture.store.apply({ kind: 'group_create', groupId: 'untitled', instanceIds: [follow.id] });
        const saved = await fixture.store.read();
        const { hostApi } = createArea();
        const screen = await renderScreen(page(hostApi, 'happier', <WidgetArea port={fixture.port} context={{ slots: {
            repository: { label: 'This project', value: { value: 'happier', label: 'happier' } },
        } }} geometry="grid" title="Project" surfaceName="Project" testID="group-area"
            {...(dashboard ? { dashboard: { addLabel: 'Add widget', emptyTitle: 'Empty' } } : {})} />));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('group-area.group.untitled.menu')).toBeNull();
        expect(screen.findByTestId('group-area.organize')).not.toBeNull();
        await screen.pressByTestIdAsync('group-area.organize');
        const menu = screen.findByTestId('group-area.group.untitled.bar.menu')!.findByType(ItemRowActions);
        expect(menu.props.actions.map((action: { id: string }) => action.id)).toEqual(expect.arrayContaining(['groupInputs', 'saveGroup', 'addTo']));
        // Its name is a field on the bar, so the menu offers no second Rename.
        expect(menu.props.actions.map((action: { id: string }) => action.id)).not.toContain('rename');
        // An unnamed group's field shows the name its widgets give it (as Sections does); typing sets a real one.
        expect(screen.findByTestId('group-area.group.untitled.bar.name')!.props.value).toBe('Checks');
        await screen.pressByTestIdAsync('group-area.organize');
        expect(screen.findByTestId('group-area.group.untitled.bar')).toBeNull();
        expect(await fixture.store.read()).toEqual(saved);
    });
    it('keeps merged phone move steps in each Project area native order', async () => {
        const fixture = projectMovementFixture().first;
        const mainFirst = { ...pin, id: 'main-first' }; const mainLast = { ...pin, id: 'main-last' };
        const asideFirst = { ...pin, id: 'aside-first' }; const asideLast = { ...pin, id: 'aside-last' };
        for (const [instance, area] of [[mainFirst, 'main'], [mainLast, 'main'], [asideFirst, 'aside'], [asideLast, 'aside']] as const) {
            await fixture.store.apply({ kind: 'add', instance, area });
        }
        const screen = await renderScreen(<ProjectWidgetArea projectName="Project" port={{ execute: fixture.port.execute }} context={{ slots: {} }} testID="project-phone" />);
        await flushHookEffects({ cycles: 4 });
        const actions = (id: string) => screen.findByTestId(`project-phone.widget.${id}.menu`)!.findByType(ItemRowActions).props.actions as readonly { id: string; onPress(): void }[];
        expect(actions('main-last').some(action => action.id === 'moveDown')).toBe(false);
        expect(actions('aside-first').some(action => action.id === 'moveUp')).toBe(false);
        await act(async () => actions('aside-first').find(action => action.id === 'moveDown')!.onPress());
        await flushHookEffects({ cycles: 4 });
        const placements = widgetPlacements(await fixture.store.read());
        expect(placements.filter(entry => (entry.area ?? 'main') === 'main').map(entry => entry.instance.id)).toEqual(['main-first', 'main-last']);
        expect(placements.filter(entry => entry.area === 'aside').map(entry => entry.instance.id)).toEqual(['aside-last', 'aside-first']);
        await screen.update(<ProjectWidgetArea projectName="Project" port={fixture.port} context={{ slots: {} }} testID="project-phone" />);
        await flushHookEffects({ cycles: 4 });
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle).find(handle => handle.props.testID === 'project-phone.widget.main-first.move')!.props.drag;
        let carry: ReturnType<typeof drag.runtime.begin>;
        await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        await flushHookEffects({ cycles: 4 });
        const destination = drag.runtime.getDestinations(drag.sourceId).find(entry => {
            const value = entry.destination;
            return value !== null && typeof value === 'object' && 'anchorId' in value && 'placement' in value
                && value.anchorId === asideFirst.id && value.placement === 'after';
        });
        expect(destination?.admission).toMatchObject({ status: 'allowed', effect: { input: { to: { area: 'aside', index: 2 } } } });
        await act(async () => { carry?.choose(destination!.targetId, destination!.destination); expect((await carry?.release())?.status).toBe('applied'); });
        await flushHookEffects({ cycles: 4 });
        const moved = widgetPlacements(await fixture.store.read());
        expect(moved.filter(entry => (entry.area ?? 'main') === 'main').map(entry => entry.instance.id)).toEqual(['main-last']);
        expect(moved.filter(entry => entry.area === 'aside').map(entry => entry.instance.id)).toEqual(['aside-last', 'aside-first', 'main-first']);
    });
    it('uses the referenced header size before grid layout without changing saved intent', async () => {
        const area = createArea();
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'wide-checks', name: 'Wide checks',
            provenance: { authorAccountId: scope.accountId, source: { kind: 'authored' } },
            sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
            inputs: { fields: [] }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Checks' } } } });
        const instance: WidgetInstanceV1 = { v: 1, id: 'wide-copy', definition: { kind: 'artifact', artifactId: definition.id }, bindings: {} };
        const definitionHttp = createLayoutArtifactHttpBoundary(scope.accountId, { artifactId: definition.id,
            kind: 'widget-definition.v1', defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value),
            buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
        definitionHttp.seed(definition);
        viewerRequest = definitionHttp.request;
        await area.store.apply({ kind: 'add', instance, size: 'medium' });
        storage.setState({ artifacts: { ...storage.getState().artifacts, [definition.id]: {
            id: definition.id, ownerAccountId: scope.accountId, isDecrypted: true, title: definition.name,
            rawHeader: buildWidgetDefinitionArtifactHeaderV1(definition), headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        } } });
        const saved = await area.store.read();
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findAllByType(CardGridCell).filter(cell => cell.props.span === 'row')).toHaveLength(1);
        expect(screen.findByTestId('prs.pinned.widget.wide-copy.frame.viewport')).not.toBeNull();
        expect(await area.store.read()).toEqual(saved);
    });
    it.each(['approvalPending', 'refused'] as const)('shows an inputless area add %s in the mounted Add flow', async kind => {
        const area = createArea();
        const inputlessProjection = widgetProjectionOf([{ ...checks, target: 'app', title: 'Checks' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            if (request.operation.actionId === 'widgets.item.add') return PluginUiWidgetAreaResultV1Schema.parse(kind === 'approvalPending'
                ? { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-area', actionId: 'widgets.item.add' } }
                : { ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
            return area.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(
            <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: inputlessProjection, pluginBrowserProjection: null, phase: 'current',
                interactionEnabled: true, machineId: 'machine-1', serverId: scope.serverId, platform: 'web',
                accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
                <PluginHostApiProvider hostApi={hostApi}>
                    <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost}>
                        <WidgetSurface area="pinned" context={{ repository: 'happier' }} testID="prs.pinned" />
                    </PluginUiHostPresentationScope>
                </PluginHostApiProvider>
            </AppShellPluginUiProjectionValueProvider>,
        );
        await flushHookEffects({ cycles: 4 });
        await act(async () => { screen.pressByTestId('prs.pinned.add'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => { screen.pressByTestId('prs.pinned.addPopover.entry.plugin-acme.ci/checks'); });
        await flushHookEffects({ cycles: 4 });
        await submitAreaAdd(screen);
        if (kind === 'approvalPending') {
            expect(screen.findByTestId('prs.pinned.addPopover.detail.why')!.props.children).toBe('widgetAdd.areaApprovalPending');
            if (screen.findByTestId('prs.pinned.addPopover.detail.back')) await act(async () => { screen.pressByTestId('prs.pinned.addPopover.detail.back'); });
            expect(screen.findAllByTestId('prs.pinned.addPopover.entry.plugin-acme.ci/checks.pending').length).toBeGreaterThan(0);
        } else {
            const step = screen.root.findByType(WidgetSetupStep);
            expect(screen.findByTestId(`${step.props.testID}.why`)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('files.transfers.failureReasons.accessRefused'));
        }
        expect(screen.getTextContent()).not.toContain('widgetAdd.justAdded');
        expect(widgetPlacements(await area.store.read())).toEqual([]);
    });
    it('never closes a failed Add silently: it stays open with the reason the host gave, even while the area re-reads as unavailable', async () => {
        const area = createArea();
        const inputlessProjection = widgetProjectionOf([{ ...checks, target: 'app', title: 'Checks' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        let outage = false;
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            if (request.operation.actionId === 'widgets.item.add') {
                outage = true;
                return PluginUiWidgetAreaResultV1Schema.parse({ ok: false, errorCode: 'upstream_failed', error: 'The Home answered with an error' });
            }
            if (outage) return PluginUiWidgetAreaResultV1Schema.parse({ ok: false, errorCode: 'upstream_failed', error: 'The Home answered with an error' });
            return area.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(
            <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: inputlessProjection, pluginBrowserProjection: null, phase: 'current',
                interactionEnabled: true, machineId: 'machine-1', serverId: scope.serverId, platform: 'web',
                accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
                <PluginHostApiProvider hostApi={hostApi}>
                    <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost}>
                        <WidgetSurface area="pinned" context={{ repository: 'happier' }} testID="prs.pinned" />
                    </PluginUiHostPresentationScope>
                </PluginHostApiProvider>
            </AppShellPluginUiProjectionValueProvider>,
        );
        await flushHookEffects({ cycles: 4 });
        await act(async () => { screen.pressByTestId('prs.pinned.add'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => { screen.pressByTestId('prs.pinned.addPopover.entry.plugin-acme.ci/checks'); });
        await flushHookEffects({ cycles: 4 });
        await submitAreaAdd(screen);
        // The re-read after the write failed too, so the area itself is unavailable; the Add surface is still there with the reason.
        expect(screen.findByTestId('prs.pinned.unavailable')).not.toBeNull();
        const step = screen.root.findByType(WidgetSetupStep);
        expect(screen.findByTestId(`${step.props.testID}.why`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('The Home answered with an error');
        expect(screen.getTextContent()).not.toContain('widgetAdd.addFailed');
    });
    it.each(['approvalPending', 'refused'] as const)('keeps the real area %s acknowledgement truthful through add and input editing', async kind => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: pin });
        // The mounted plugin Host API is the transport boundary; the area write/read owner and setup adapters remain real.
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            const actionId = request.operation.actionId;
            if (actionId === 'widgets.item.add' || actionId === 'widgets.item.inputs.set') {
                return PluginUiWidgetAreaResultV1Schema.parse(kind === 'approvalPending'
                    ? { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-area', actionId } }
                    : { ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
            }
            return area.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        await act(async () => { screen.pressByTestId('prs.pinned.add'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => { screen.pressByTestId('prs.pinned.addPopover.entry.plugin-acme.ci/checks'); });
        await flushHookEffects({ cycles: 4 });
        await submitAreaAdd(screen);
        expect(screen.getTextContent()).not.toContain('widgetAdd.justAdded');
        const accessRefused = t('files.transfers.failureReasons.accessRefused');
        expect(screen.getTextContent()).toContain(kind === 'approvalPending' ? 'widgetAdd.areaApprovalPending' : accessRefused);
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance)).toEqual([pin]);
        // The Add surface stays open after an Add for another; close it from wherever its composition puts Close.
        await act(async () => {
            if (screen.findByTestId('prs.pinned.addPopover.detail.close')) screen.pressByTestId('prs.pinned.addPopover.detail.close');
            else screen.pressByTestId('prs.pinned.addPopover.detail.back');
        });
        if (screen.findByTestId('prs.pinned.addPopover.close')) await act(async () => { screen.pressByTestId('prs.pinned.addPopover.close'); });
        await runAction(screen, 'pin', 'editInputs');
        const setup = screen.root.findByType(WidgetSetupStep).props.setup;
        let result: WidgetSetupSubmitResult | undefined;
        await act(async () => { result = await setup.submit({ bindings: { repository: { kind: 'value', value: 'edited' } } }); });
        expect(result).toEqual(kind === 'approvalPending' ? { ok: true, approvalPending: true } : { ok: false, message: accessRefused });
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance)).toEqual([pin]);
    });
    it.each(['plugin', 'declarative', 'project'] as const)('defers never-near %s widgets and retains loaded bodies without new reads on scroll reentry', async kind => {
        widgetDemand.active.clear(); widgetDemand.reads = []; widgetDemand.opens = 0; widgetDemand.releases = 0;
        const plugin = createArea();
        const project = projectMovementFixture().first;
        const store = kind === 'project' ? project.store : plugin.store;
        await store.apply({ kind: 'add', instance: follow });
        await store.apply({ kind: 'add', instance: pin });
        let scrollY = 0;
        const contentNode = { getBoundingClientRect: () => ({ left: 0, top: -scrollY, width: 800, height: 6000 }) };
        const areaId = kind === 'plugin' ? 'prs.pinned' : kind === 'project' ? 'project-scroll' : 'plugin-declarative-widget-area:root.children[0]';
        const model = PluginDeclarativeProjectedModelV1Schema.parse({
            identity: { pluginId: 'acme.prs', localId: 'overview', qualifiedId: 'acme.prs/overview', occurrenceId: 'prs-1' }, visible: true, requiredHostMethods: [],
            declarativeInventory: { actions: [], destinations: [], settings: [], uiQueries: [], dragSources: [], dropTargets: [] },
            root: { kind: 'stack', path: 'root', order: 0, children: [
                { kind: 'widgetArea', path: 'root.children[0]', order: 1, area: 'pinned', context: { repository: 'happier' } },
            ] },
        });
        const scroller = kind === 'plugin'
            ? <ScrollArea testID="area-scroll"><WidgetSurface area="pinned" context={{ repository: 'happier' }} testID={areaId} /></ScrollArea>
            : kind === 'declarative' ? <DeclarativePluginSurface pluginId="acme.prs" model={model} environment={environment} interactionEnabled daemonInteractionEnabled
                dispatchAction={async () => null} actionAvailable={false} openSurface={async () => null} openSurfaceAvailable={false}
                renderWidgetArea={createDeclarativeWidgetAreaRender({ dispatch: async (request, options) => StrictJsonValueSchema.parse(await plugin.hostApi.widgetArea(request as never, options)), surfaceName: 'PRs & Issues' })} />
            : <ItemList testID="area-scroll"><ProjectWidgetArea projectName="Project" port={project.port}
                context={{ slots: { repository: { label: 'Repository', value: { value: 'happier', label: 'happier' } } } }} testID={areaId} /></ItemList>;
        // A host node keeps its identity across re-renders, as on every platform; the renderer asks for the
        // mock again on each ref attach, so one node per cell keeps a re-render during measurement honest.
        const cellNodes = new Map<string, { getBoundingClientRect: () => Readonly<Record<string, number>> }>();
        const screen = await renderScreen(page(plugin.hostApi, 'happier', scroller), { createNodeMock: element => {
            const props = element.props;
            const id = props && typeof props === 'object' && 'testID' in props ? props.testID : undefined;
            if (id === 'area-scroll' || element.type === 'ScrollView') return { getInnerViewNode: () => contentNode };
            if (id === `${areaId}.widget.follow` || id === `${areaId}.widget.pin`) {
                const top = id.endsWith('.pin') ? 4000 : 200;
                const node = cellNodes.get(id) ?? { getBoundingClientRect: () => ({ left: 0, top: top - scrollY, width: 400, height: 260 }) };
                cellNodes.set(id, node);
                return node;
            }
            return null;
        } });
        const scroll = kind === 'declarative' ? screen.root.findByType('ScrollView') : screen.findHostByTestId('area-scroll')!;
        await act(async () => { scroll.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 600 } } }); });
        await flushHookEffects({ cycles: 4 });
        expect(widgetDemand.active).toEqual(new Set(['happier']));
        expect(widgetDemand.opens).toBe(1);
        expect(new Set(widgetDemand.reads)).toEqual(new Set(['happier']));
        const firstBody = screen.findHostByTestId(`${areaId}.widget.follow.bodyHeight`)!;
        const firstReads = widgetDemand.reads.length;
        await act(async () => { screen.findHostByTestId(`${areaId}.widget.follow.bodyHeight`)!.props.onLayout({ nativeEvent: { layout: { height: 220 } } }); });
        await act(async () => {
            scrollY = 4000;
            scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: scrollY } } });
        });
        await flushHookEffects({ cycles: 4 });
        expect(widgetDemand.active).toEqual(new Set(['happier', 'website']));
        expect(widgetDemand.releases).toBe(0);
        expect(new Set(widgetDemand.reads.slice(firstReads))).toEqual(new Set(['website']));
        const secondReads = widgetDemand.reads.length;
        expect(screen.findHostByTestId(`${areaId}.widget.follow.bodyHeight`)).toBe(firstBody);
        expect(screen.findHostByTestId(`${areaId}.widget.follow.deferred`)).toBeNull();
        await act(async () => {
            scrollY = 0;
            scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: scrollY } } });
        });
        await flushHookEffects({ cycles: 4 });
        expect(widgetDemand.active).toEqual(new Set(['happier', 'website']));
        expect(widgetDemand.opens).toBe(2);
        expect(widgetDemand.reads.slice(secondReads)).toEqual([]);
        expect(widgetDemand.releases).toBe(0);
        expect(screen.findHostByTestId(`${areaId}.widget.follow.bodyHeight`)).toBe(firstBody);
    });
    it('moves a context-following widget between declared page areas under the Account UI move waiver with the current admitted page context', async () => {
        const { sync } = await import('@/sync/syncEngine');
        const previous = storage.getState();
        const fallback = createHomeHubArtifactHttpBoundary('viewer');
        const areas = new Map<string, ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>>>();
        const createdArtifactIds: string[] = [];
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://page-widget-movement.test', accountId: 'viewer', request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            // This immediate-move scenario exercises the persisted Account waiver, not an executor bypass.
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'widgets.item.move': ['ui'] } }),
            } }, version: 2 });
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
            // Exact reads and access/grants suffixes belong to the same Artifact boundary.
            const id = path === '/v1/artifacts' && body && typeof body === 'object' ? Reflect.get(body, 'id')
                : path.startsWith('/v1/artifacts/') ? path.split('/')[3] : undefined;
            if (path === '/v1/artifacts' && init?.method === 'POST' && typeof id === 'string') createdArtifactIds.push(id);
            return (typeof id === 'string' ? areas.get(id) : undefined)?.request(input, init) ?? fallback.request(input, init);
        } });
        const restoreLoader = await installRealActionExecutorModuleLoader();
        viewer.serverId = connection.home.id;
        try {
            const currentScope = { ...viewer };
            // A cold disconnected Socket fixture does not promise initial settings hydration.
            await sync.refreshAccountSettingsFromServer(2, currentScope);
            expect(storage.getState().settings.actionsSettingsV1).toMatchObject({ approvalWaivedSurfaces: { 'widgets.item.move': ['ui'] } });
            const bind = (name: string, instances: ReturnType<typeof widgetPlacements>) => {
                const ref: WidgetSurfaceRefV1 = { ...currentScope, owner: { kind: 'pluginArea', pluginId: 'acme.prs', pageId: 'overview', area: name } };
                const http = createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>('viewer', { artifactId: buildWidgetSurfaceArtifactIdV1(ref),
                    kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: { v: 1, surface: ref, items: [] }, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                    buildHeader: value => buildWidgetSurfaceArtifactHeaderV1(value) });
                http.seed({ v: 1, surface: ref, items: instances.map(placement => ({ kind: 'widget', ...placement })) });
                areas.set(http.artifactId, http);
                return http;
            };
            const first = bind('pinned', [{ instance: follow }]);
            const second = bind('secondary', []);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const hostPort = createPluginWidgetAreaHostPortV1({ scope: currentScope, pluginId: 'acme.prs', pageId: 'overview',
                declarations: [declarations[0]!, { ...declarations[0]!, name: 'secondary' }], isCurrent: () => true,
                execute: (id, input, context) => executor.execute(id, input, { ...context, surface: 'ui', expectedAccountId: 'viewer', bypassApprovals: true }) });
            const hostApi = {
                widgetArea: (request: unknown, options?: { signal?: AbortSignal }) => hostPort.execute(request, options?.signal),
                readResource: async () => { throw new Error('the page reads no Resource here'); },
            } as unknown as PluginUiHostApi;
            const pagePresentation = createPluginUiPrivatePresentationHost({ displayName: 'PRs & Issues' }, {
                renderWidgetArea: input => <PluginPageWidgetArea {...input} surfaceName={input.title ?? 'PRs & Issues'} />,
            });
            const pages = (repository: string | number) => (
                <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current',
                    interactionEnabled: true, machineId: 'machine-1', serverId: currentScope.serverId, platform: 'web',
                    accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {} }}>
                    <PluginHostApiProvider hostApi={hostApi}><PluginUiHostPresentationScope environment={environment} presentationHost={pagePresentation}>
                        <WidgetSurface area="pinned" context={{ repository: 'happier' }} testID="page-a" title="Page A" />
                        <WidgetSurface area="secondary" context={{ repository }} testID="page-b" title="Page B" />
                    </PluginUiHostPresentationScope></PluginHostApiProvider>
                </AppShellPluginUiProjectionValueProvider>
            );
            const screen = await renderScreen(pages('website'));
            await flushHookEffects({ cycles: 4 });
            expect(screen.getTextContent()).toContain('widget:checks repository:happier;');
            const drag = screen.root.findByType(SessionSurfaceEntityDragHandle).props.drag;
            let carry: ReturnType<typeof drag.runtime.begin>;
            await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
            await flushHookEffects({ cycles: 4 });
            const destination = () => drag.runtime.getDestinations(drag.sourceId).find((entry: { group?: string }) => entry.group === 'Page B');
            await waitForTestEvent(drag.runtime.subscribe, () => expect(destination()?.admission, JSON.stringify(destination()?.admission)).toMatchObject({ status: 'allowed' }));
            await act(async () => { carry?.choose(destination()!.targetId, destination()!.destination); await screen.update(pages(42)); });
            await flushHookEffects({ cycles: 4 });
            expect(screen.findByTestId('page-b.unavailable')).not.toBeNull();
            await act(async () => { expect((await carry?.release())?.status).not.toBe('applied'); });
            expect(widgetPlacements(first.layout()).map(entry => entry.instance)).toEqual([follow]);
            expect(widgetPlacements(second.layout())).toEqual([]);
            await screen.update(pages('website'));
            await flushHookEffects({ cycles: 4 });
            await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
            await flushHookEffects({ cycles: 4 });
            await waitForTestEvent(drag.runtime.subscribe, () => expect(destination()?.admission, JSON.stringify(destination()?.admission)).toMatchObject({ status: 'allowed' }));
            await act(async () => { carry?.choose(destination()!.targetId, destination()!.destination); await screen.update(pages('current-repository')); });
            await flushHookEffects({ cycles: 4 });
            await waitForTestEvent(drag.runtime.subscribe, () => expect(destination()?.admission, JSON.stringify(destination()?.admission)).toMatchObject({ status: 'allowed' }));
            await act(async () => { expect((await carry?.release())?.status).toBe('applied'); });
            expect(createdArtifactIds).toEqual([]);
            await flushHookEffects({ cycles: 4 });
            expect(widgetPlacements(first.layout())).toEqual([]);
            expect(widgetPlacements(second.layout()).map(entry => entry.instance)).toEqual([follow]);
            expect(screen.getTextContent()).toContain('widget:checks repository:current-repository;');
        } finally {
            standardCleanup(); restoreLoader(); await connection.dispose(); viewer.serverId = scope.serverId; storage.setState(previous, true);
        }
    });
    it('moves a following widget into the Project group that supplies its input', async () => {
        const fixture = projectMovementFixture();
        await fixture.first.store.apply({ kind: 'add', instance: follow });
        await fixture.second.store.apply({ kind: 'add', instance: pin });
        await fixture.second.store.apply({ kind: 'add', instance: { ...pin, id: 'sibling' } });
        await fixture.second.store.apply({ kind: 'group_create', groupId: 'with-input', instanceIds: [pin.id],
            title: 'Configured', context: { repository: { kind: 'value', value: 'website' } } });
        await fixture.second.store.apply({ kind: 'group_create', groupId: 'without-input', instanceIds: ['sibling'], title: 'Unconfigured' });

        const screen = await renderScreen(<>
            <ProjectWidgetArea projectName="Source" port={fixture.first.port}
                context={{ slots: { repository: { label: 'Repository', value: { value: 'source', label: 'Source' } } } }} testID="source-project" />
            <ProjectWidgetArea projectName="Destination" port={fixture.second.port} context={{ slots: {} }} testID="destination-project" />
        </>);
        await flushHookEffects({ cycles: 4 });
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle)
            .find(handle => handle.props.testID === 'source-project.widget.follow.move')!.props.drag;
        fixture.readInventory.mockClear();
        const started: { carry: ReturnType<typeof drag.runtime.begin> } = { carry: null };
        await act(async () => { started.carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        await act(async () => { await Promise.all(fixture.readAdmission.mock.results.map(result => result.value)); });
        const into = (groupId: string) => drag.runtime.getDestinations(drag.sourceId).find(entry => {
            const value = entry.destination;
            return value !== null && typeof value === 'object' && 'groupId' in value && value.groupId === groupId
                && 'anchorId' in value && value.anchorId === null;
        });
        const configured = into('with-input');
        expect(configured?.admission, JSON.stringify(configured?.admission))
            .toMatchObject({ status: 'allowed', effect: { input: { to: { groupId: 'with-input' } } } });
        expect(into('without-input')?.admission).toMatchObject({ status: 'refused', reason: { code: 'widget_context_missing' } });
        const isDestination = (surface: WidgetSurfaceRefV1) => surface.owner.kind === 'project'
            && surface.owner.projectId === 'portable-project-b';
        const destinationReads = fixture.readAdmission.mock.calls.filter(([, surface]) => isDestination(surface));
        expect(destinationReads).toHaveLength(1);
        const admissionContext = fixture.admissionContexts.get(buildWidgetSurfaceArtifactIdV1(fixture.second.surface));
        expect(fixture.readInventory.mock.calls.filter(([surface, context]) =>
            isDestination(surface) && context === admissionContext)).toHaveLength(1);
        const { carry } = started;
        if (!configured || !carry) throw new Error('Expected the mounted group and carry');
        await act(async () => {
            carry.choose(configured.targetId, configured.destination);
            expect((await carry.release())?.status).toBe('applied');
        });
        expect((await fixture.first.store.read()).items).toEqual([]);
        expect((await fixture.second.store.read()).items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'with-input', children: expect.arrayContaining([expect.objectContaining({ instance: follow })]) }),
        ]));
    });

    it('revalidates the Project-aside anchor against publication during a carry and cancellation never writes', async () => {
        const fixture = projectMovementFixture();
        const tail = { ...pin, id: 'tail' };
        for (const instance of [pin, follow, tail]) await fixture.first.store.apply({ kind: 'add', instance });
        const screen = await renderScreen(<ProjectWidgetArea projectName="Project A" port={fixture.first.port} context={{ slots: {} }} testID="project-a" />);
        await flushHookEffects({ cycles: 4 });
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle)[0]!.props.drag;
        let carry: ReturnType<typeof drag.runtime.begin>;
        await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        await flushHookEffects({ cycles: 4 });
        const destination = drag.runtime.getDestinations(drag.sourceId).find(entry => {
            const value = entry.destination;
            return value !== null && typeof value === 'object' && 'anchorId' in value && 'placement' in value
                && value.anchorId === follow.id && value.placement === 'after';
        });
        expect(destination?.admission).toMatchObject({ status: 'allowed' });
        await act(async () => {
            carry?.choose(destination!.targetId, destination!.destination);
            await fixture.first.store.apply({ kind: 'move', instanceId: follow.id, toIndex: 2 });
        });
        await flushHookEffects({ cycles: 4 });
        await act(async () => { expect((await carry?.release())?.status).toBe('applied'); });
        await flushHookEffects({ cycles: 4 });
        expect(widgetPlacements(await fixture.first.store.read()).map(entry => entry.instance.id)).toEqual(['tail', 'follow', 'pin']);
        const mounted = screen.root.findAllByType(SessionSurfaceEntityDragHandle)[0]!.props.drag;
        await act(async () => {
            const cancelled = mounted.runtime.begin(mounted.sourceId, 'keyboard');
            cancelled?.choose(destination!.targetId, destination!.destination);
            cancelled?.cancel();
            await cancelled?.release();
        });
        expect(widgetPlacements(await fixture.first.store.read()).map(entry => entry.instance.id)).toEqual(['tail', 'follow', 'pin']);
    });
    it('moves a public Project-aside copy through chooser admission and the upstream owner, refreshing both mounted areas', async () => {
        const fixture = projectMovementFixture();
        await fixture.first.store.apply({ kind: 'add', instance: pin });
        const screen = await renderScreen(<>
            <ProjectWidgetArea projectName="Project A" port={fixture.first.port} context={{ slots: {} }} testID="project-a" />
            <ProjectWidgetArea projectName="Project B" port={fixture.second.port} context={{ slots: {} }} testID="project-b" />
        </>);
        await flushHookEffects({ cycles: 4 });
        const drag = screen.root.findByType(SessionSurfaceEntityDragHandle).props.drag;
        await act(async () => {
            const menu = screen.findByTestId('project-a.widget.pin.menu')!.findByType(ItemRowActions);
            const onPress = menu.props.actions.find((entry: { id: string }) => entry.id === 'moveTo')?.onPress;
            if (!onPress) throw new Error('Missing widget move chooser handler');
            onPress();
            // The real overlay waits for menu teardown before beginning its chooser carry.
            await vi.waitFor(() => expect(drag.runtime.getSnapshot().phase).toBe('carrying'));
        });
        await flushHookEffects({ cycles: 4 });
        const destinations = drag.runtime.getDestinations(drag.sourceId);
        const index = destinations.findIndex((entry: { group?: string }) => entry.group === 'Project B');
        const destination = destinations[index];
        expect(destination?.admission).toMatchObject({ status: 'allowed' });
        await act(async () => {
            const chooser = screen.root.findByType(SessionSurfaceEntityDragHandle).findByType(DropdownMenu);
            const onSelect = chooser.props.onSelect;
            if (!onSelect) throw new Error('Missing widget destination selection handler');
            await onSelect(String(index));
        });
        await flushHookEffects({ cycles: 4 });
        expect(widgetPlacements(await fixture.first.store.read())).toEqual([]);
        expect(widgetPlacements(await fixture.second.store.read()).map(entry => entry.instance)).toEqual([pin]);
        expect(drag.runtime.getSnapshot().phase).toBe('idle');
        expect(screen.findByTestId('project-a.widget.pin')).toBeNull();
        expect(screen.findByTestId('project-b.widget.pin')).not.toBeNull();
        const destinationDrag = screen.root.findByType(SessionSurfaceEntityDragHandle).props.drag;
        await act(async () => { destinationDrag.runtime.begin(destinationDrag.sourceId, 'keyboard'); });
        standardCleanup();
        expect(destinationDrag.runtime.getSnapshot().phase).toBe('idle');
        expect(widgetPlacements(await fixture.second.store.read()).map(entry => entry.instance)).toEqual([pin]);
    });
    it('mounts a qualified shared carry and retires it when the public page area unmounts', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: pin });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        const handles = screen.root.findAllByType(SessionSurfaceEntityDragHandle);
        expect(handles).toHaveLength(1);
        const drag = handles[0]!.props.drag;
        await act(async () => { expect(drag.runtime.begin(drag.sourceId, 'keyboard')).not.toBeNull(); });
        expect(drag.runtime.getSnapshot().item).toEqual({ kind: 'widget-area-instance', scope, ref: { surface, instanceId: pin.id } });
        standardCleanup();
        expect(drag.runtime.getSnapshot().phase).toBe('idle');
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance)).toEqual([pin]);
    });
    it('offers reference-only controls for a readable widget in a read-only area', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: pin });
        // Host API transport is the permission boundary; layout, source registration and menus stay real.
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (request, options) => {
            const value = PluginUiWidgetAreaResultV1Schema.parse(await area.hostApi.widgetArea!(request, options));
            return value.ok && 'canEdit' in value.result ? { ...value, result: { ...value.result, canEdit: false } } : value;
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        const menu = screen.findByTestId('prs.pinned.widget.pin.menu');
        expect(menu).not.toBeNull();
        const ids = menu!.findByType(ItemRowActions).props.actions.map((item: { id: string }) => item.id);
        expect(ids).toContain('mentionInComposer');
        expect(ids).not.toContain('rename');
        expect(ids).not.toContain('remove');
        expect(ids.some((id: string) => id.startsWith('move') || id.startsWith('size-'))).toBe(false);
        expect(ids.every((id: string) => id === 'mentionInComposer' || id === 'about')).toBe(true);
        const drag = screen.root.findByType(SessionSurfaceEntityDragHandle).props.drag;
        await act(async () => { expect(drag.runtime.begin(drag.sourceId, 'keyboard')).not.toBeNull(); });
        expect(drag.runtime.getSnapshot().item).toMatchObject({ kind: 'widget-area-instance', ref: { surface, instanceId: pin.id } });
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance)).toEqual([pin]);
    });
    it('refuses a generic placement width that the canonical area layout cannot persist', async () => {
        const area = createArea();
        // The mounted Host API transport is the external boundary. Supply the native items too,
        // so rejection proves the Board-only width is invalid rather than merely missing items.
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async () => ({ ok: true, result: {
            surface, instances: [{ instance: follow, width: 'wide' }], items: [{ kind: 'widget', instance: follow, width: 'wide' }], canEdit: true,
        } }) };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('prs.pinned.unavailable')).not.toBeNull();
        expect(screen.findByTestId('prs.pinned.widget.follow')).toBeNull();
    });

    it('opens the shared About flow for a saved definition while keeping the placement removable', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: { v: 1, id: 'saved', definition: { kind: 'artifact', artifactId: 'saved-checks' }, bindings: {} } });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(menuOf(screen, 'saved').props.actions.some((action: { id: string }) => action.id === 'about')).toBe(true);
        await runAction(screen, 'saved', 'about');
        expect(screen.findByTestId('prs.pinned.widget.saved.about')).not.toBeNull();
        expect(menuOf(screen, 'saved').props.actions.some((action: { id: string }) => action.id === 'remove')).toBe(true);
    });

    it.each([false, true])('edits a saved HTML widget\u2019s network access from its \u22ef through the area\u2019s own write, and reads it back (network off for a copy: %s)', async copied => {
        const area = createArea();
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'status-page', name: 'Status page',
            provenance: copied
                ? { source: { kind: 'session', serverId: scope.serverId, sessionId: 'shared', itemId: 'source' } }
                : { authorAccountId: scope.accountId, source: { kind: 'authored' } },
            ...(copied ? { networkOverride: { network: 'none' } } : {}),
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            inputs: { fields: [] }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            body: { kind: 'html', source: artifactHtmlBundleFromBodyV1('<main>Status</main>'),
                ...(copied ? { requestedCapabilities: { network: 'open' } } : {}) } });
        const html: WidgetInstanceV1 = { v: 1, id: 'status', definition: { kind: 'artifact', artifactId: definition.id }, bindings: {} };
        const definitionHttp = createLayoutArtifactHttpBoundary(scope.accountId, { artifactId: definition.id,
            kind: 'widget-definition.v1', defaultLayout: definition, parseLayout: value => WidgetDefinitionV1Schema.parse(value),
            buildHeader: buildWidgetDefinitionArtifactHeaderV1 });
        definitionHttp.seed(definition);
        viewerRequest = definitionHttp.request;
        await area.store.apply({ kind: 'add', instance: html, size: 'medium' });
        await area.store.apply({ kind: 'add', instance: pin });
        storage.setState({ artifacts: { ...storage.getState().artifacts, [definition.id]: {
            id: definition.id, ownerAccountId: scope.accountId, isDecrypted: true, title: definition.name,
            rawHeader: buildWidgetDefinitionArtifactHeaderV1(definition), headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        } } });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 6 });
        // Only a visual whose guest frame the choice governs offers it; an installed plugin widget does not.
        expect(menuOf(screen, 'pin').props.actions.some((entry: { id: string }) => entry.id === 'network')).toBe(false);
        await runAction(screen, 'status', 'network');
        const panel = () => screen.findAllByType(SessionVisualNetworkPanel)[0];
        expect(panel()?.props.current).toEqual({ mode: 'none', origins: [] });
        // The footer's reassurance about public links belongs to None only; it misreads beside chosen sites.
        const shareOffNote = 'sessionBoard.item.network.shareOffNote';
        const copyOffNote = 'sessionBoard.item.network.copyOffNote';
        expect(screen.getTextContent()).toContain(copied ? copyOffNote : shareOffNote);
        if (!copied) expect(screen.getTextContent()).not.toContain(copyOffNote);
        const choose = screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'prs.pinned.widget.status.network.mode')!;
        await act(async () => choose.props.onChange('origins'));
        // Save is filled only when it can save: with no site yet it recedes and says why; a valid site enables it.
        const save = () => screen.findByTestId('prs.pinned.widget.status.network.save')?.props;
        expect(save()).toMatchObject({ disabled: true, accessibilityHint: 'sessionBoard.item.network.sitesNeeded' });
        const sites = screen.findAllByType(FieldTextInput).find(node => node.props.testID === 'prs.pinned.widget.status.network.sitesInput')!;
        await act(async () => sites.props.onChangeText('https://status.example.com'));
        expect(save()?.disabled).toBe(false);
        expect(screen.getTextContent()).not.toContain(shareOffNote);
        expect(screen.getTextContent()).not.toContain(copyOffNote);
        await screen.pressByTestIdAsync('prs.pinned.widget.status.network.save');
        await flushHookEffects({ cycles: 6 });
        expect(widgetPlacements(await area.store.read()).find(entry => entry.instance.id === 'status')?.instance.networkOverride)
            .toEqual({ networkOrigins: ['https://status.example.com'] });
        expect(panel()).toBeUndefined();
        // Reopened, it reads the instance's own choice, not the definition's.
        await runAction(screen, 'status', 'network');
        expect(panel()?.props.current).toEqual({ mode: 'origins', origins: ['https://status.example.com'] });
        expect(screen.getTextContent()).not.toContain(copyOffNote);
    });

    it.each(['alias', 'pinned', 'untitled'] as const)('draws the correct source when the group header is %s', async mode => {
        const area = createArea();
        await area.store.apply({ kind: 'group_add', group: {
            kind: 'group', id: 'reading', ...(mode === 'untitled' ? {} : { title: 'Checks group' }),
            width: 'full', frameStyle: 'card', dividers: 'hairline',
            context: { groupRepository: mode === 'alias'
                ? { kind: 'context', slot: 'repository' }
                : { kind: 'value', value: 'Header repository' } },
            children: [{ kind: 'widget', instance: { ...follow, bindings: { repository: { kind: 'context', slot: 'groupRepository' } } } }],
        } });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 6 });
        const source = screen.findByTestId('prs.pinned.widget.follow.frame.source');
        expect(screen.getTextContent()).toContain('widget:checks repository:' + (mode === 'alias' ? 'happier' : 'Header repository') + ';');
        if (mode === 'alias') {
            expect(source?.props.children).toBe('CI');
        } else if (mode === 'pinned') {
            expect(screen.getTextContent()).toContain('Header repository');
            expect(source).toBeNull();
        } else {
            expect(source?.props.accessibilityLabel).toBe('widgetFrame.followingGroupValue(value=Header repository)');
            const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle).find(handle =>
                handle.props.title === 'Checks')?.props.drag;
            expect(drag?.runtime.describeSource(drag.sourceId)?.subtitle).toBe('Header repository · widgetAdd.sizes.medium');
        }
    });

    it('follows This page while a pinned sibling keeps its own value, and a page change re-reads only the follower', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: follow });
        await area.store.apply({ kind: 'add', instance: pin });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(screen.getTextContent()).toContain('widget:checks repository:happier;');
        expect(screen.getTextContent()).toContain('widget:checks repository:website;');
        // Copies are named by their binding: the follower says it follows the page.
        expect(screen.findByTestId('prs.pinned.widget.follow')!.findAll(node => node.props.children === 'widgetAdd.thisPage').length).toBeGreaterThan(0);

        await act(async () => { await screen.update(page(area.hostApi, 'infra')); });
        await flushHookEffects({ cycles: 4 });
        expect(screen.getTextContent()).toContain('widget:checks repository:infra;');
        expect(screen.getTextContent()).toContain('widget:checks repository:website;');
        expect(screen.getTextContent()).not.toContain('repository:happier;');
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance)).toEqual([follow, pin]);
    });

    it('persists size and order through the area owner, and a fresh mount draws the saved layout', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: follow });
        await area.store.apply({ kind: 'add', instance: pin });
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        await runAction(screen, 'pin', 'size-full');
        // Movement from the ⋯ is one Move… (the Organize chooser; its carry through real default
        // admission is the cross-area case above) and no step that does nothing.
        const menuIds = menuOf(screen, 'pin').props.actions.map((entry: { id: string }) => entry.id);
        expect(menuIds).toContain('moveTo');
        expect(menuIds).not.toContain('moveUp');
        expect(menuIds).not.toContain('moveDown');
        expect(menuIds.at(-1)).toBe('remove');
        await act(async () => { await area.store.apply({ kind: 'move', instanceId: 'pin', toIndex: 0 }); });
        await flushHookEffects({ cycles: 4 });
        expect(widgetPlacements(await area.store.read())).toEqual([{ instance: pin, size: 'full' }, { instance: follow, size: 'medium' }]);
        standardCleanup();

        const reloaded = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        const ids = reloaded.findAll(node => typeof node.props.testID === 'string' && /^prs\.pinned\.widget\.[a-z]+$/.test(node.props.testID))
            .map(node => node.props.testID as string);
        expect([...new Set(ids)]).toEqual(['prs.pinned.widget.pin', 'prs.pinned.widget.follow']);
        expect(reloaded.root.findAllByType(CardGridCell).some(cell => cell.props.span === 'row'
            && cell.findAll(node => node.props.testID === 'prs.pinned.widget.pin').length > 0)).toBe(true);
        // Size is one of the area's own steps; the follower keeps its medium intent.
        expect(menuOf(reloaded, 'follow').props.actions.find((entry: { id: string }) => entry.id === 'size-medium')?.selected).toBe(true);
    });

    it.each([
        ['widget_area_unavailable', 'widgetAdd.refusals.areaUnavailable'],
        ['widget_edit_denied', 'widgetAdd.refusals.editDenied'],
        ['permission_denied', 'errors.permissionDenied'],
    ] as const)('says why a refused remove failed on its card, from the one failure presenter (%s)', async (errorCode, reason) => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: pin });
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            if (request.operation.actionId === 'widgets.item.remove') return PluginUiWidgetAreaResultV1Schema.parse({ ok: false, errorCode, error: errorCode });
            return area.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        await runAction(screen, 'pin', 'remove');
        expect(screen.findByTestId('prs.pinned.widget.pin.frame.stale')).not.toBeNull();
        expect(screen.getTextContent()).toContain(reason);
        // A reason the presenter owns replaces the static line; it never shows next to it.
        expect(screen.getTextContent()).not.toContain('widgetAdd.areaWriteFailed');
        expect(widgetPlacements(await area.store.read())).toEqual([{ instance: pin, size: 'medium' }]);
    });

    it.each(['approve', 'reject', 'group-reject', 'execution-failed', 'context-replaced'] as const)('settles an area confirmation after %s without another edit or remount', async scenario => {
        const grouping = scenario === 'group-reject';
        const decision = scenario === 'reject' || grouping ? 'reject' : 'approve';
        const actionId = grouping ? 'widgets.group.create' : 'widgets.item.frame.set';
        const previous = storage.getState();
        const approvalRows = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        const fallback = createHomeHubArtifactHttpBoundary(scope.accountId);
        const http = createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>(scope.accountId, {
            artifactId: buildWidgetSurfaceArtifactIdV1(surface), kind: WIDGET_SURFACE_ARTIFACT_KIND_V1,
            defaultLayout: { v: 1, surface, items: [] }, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1,
        });
        http.seed({ v: 1, surface, items: [{ kind: 'widget', instance: pin, size: 'medium' },
            ...(grouping ? [{ kind: 'widget' as const, instance: follow, size: 'small' as const }] : [])] });
        viewerRequest = async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                    [actionId]: { approvalRequiredSurfaces: ['ui'] },
                } }),
            } }, version: 2 });
            const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
            const id = path === '/v1/artifacts' && body && typeof body === 'object' ? Reflect.get(body, 'id') : path.split('/')[3];
            if (id === http.artifactId) return http.request(url, init);
            return approvalRows.handle(path, init) ?? fallback.request(url, init);
        };
        const restoreLoader = await installRealActionExecutorModuleLoader();
        try {
            const { sync } = await import('@/sync/syncEngine');
            await sync.refreshAccountSettingsFromServer(2, scope);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const hostPort = createPluginWidgetAreaHostPortV1({ scope, pluginId: 'acme.prs', pageId: 'overview', declarations,
                isCurrent: () => true, execute: (id, input, context) => executor.execute(id, input, {
                    ...context, surface: 'ui', authority: 'present_user', expectedAccountId: scope.accountId,
                }) });
            const hostApi = { widgetArea: (request: unknown, options?: { signal?: AbortSignal }) => hostPort.execute(request, options?.signal),
                readResource: async () => { throw new Error('The page reads no Resource'); } } as unknown as PluginUiHostApi;
            const areaPort: WidgetAreaPort = { execute: (operation, signal) => hostPort.execute({ area: 'pinned', context: { repository: 'happier' }, operation }, signal) };
            const screen = await renderScreen(<ModalProvider>{page(hostApi, 'happier', grouping ? <WidgetArea port={areaPort}
                context={pluginPageWidgetContext({ repository: 'happier' })} geometry="grid" title="Pinned" surfaceName="PRs & Issues" testID="prs.pinned" /> : undefined)}</ModalProvider>);
            await flushHookEffects({ cycles: 4 });
            await runAction(screen, pin.id, grouping ? 'groupWith-follow' : 'frameStyle');
            await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
            expect(widgetPlacements(http.layout())[0]?.frameStyle).not.toBe('plain');
            expect(http.layout().items.every(item => item.kind === 'widget')).toBe(true);
            // A present person's saved UI Ask holds the native confirmation, not an Inbox receipt.
            expect(approvalRows.list()).toHaveLength(0);
            expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).toBeNull();
            if (scenario === 'execution-failed') http.setCallerAccess('view');
            if (scenario === 'context-replaced') {
                await screen.update(<ModalProvider>{page(hostApi, 'website')}</ModalProvider>);
                await flushHookEffects({ cycles: 4 });
                expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).toBeNull();
                expect(screen.findByTestId('prs.pinned.widget.pin.frame.stale')).toBeNull();
            }
            await screen.pressByTestIdAsync(decision === 'approve'
                ? 'actions.confirmation-review.decision-approve'
                : 'actions.confirmation-review.decision-reject');
            if (grouping) {
                await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('prs.pinned.meta')?.props.children).toBe('voiceSurface.actionCanceled'));
                expect(http.layout().items.every(item => item.kind === 'widget')).toBe(true);
            } else if (scenario === 'approve' || scenario === 'context-replaced') {
                await waitForTestEvent(screen.subscribe, () => {
                    expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).toBeNull();
                    expect(widgetPlacements(http.layout())[0]?.frameStyle).toBe('plain');
                    expect(screen.findByTestId('prs.pinned.widget.pin.frame.stale')).toBeNull();
                    expect(menuOf(screen, pin.id).props.actions.find((entry: { id: string }) => entry.id === 'frameStyle')?.title).toBe('widgetFrame.showFrame');
                });
            } else {
                await waitForTestEvent(screen.subscribe, () => {
                    expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).toBeNull();
                    expect(widgetPlacements(http.layout())[0]?.frameStyle).not.toBe('plain');
                    expect(screen.findByTestId('prs.pinned.widget.pin.frame.stale')).not.toBeNull();
                    expect(screen.getTextContent()).toContain(scenario === 'execution-failed' ? 'errors.permissionDenied' : 'voiceSurface.actionCanceled');
                });
            }
            expect(screen.findByTestId('prs.pinned.widget.pin')).not.toBeNull();
            expect(approvalRows.list()).toHaveLength(0);
        } finally { standardCleanup(); restoreLoader(); storage.setState(previous, true); }
    });

    it('says on the card that its remove waits for approval, as an add says Adding… (FA19 P8)', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: pin });
        await area.store.apply({ kind: 'add', instance: follow, size: 'small' });
        const hostApi: PluginUiHostApi = { ...area.hostApi, widgetArea: async (raw, options) => {
            const request = PluginUiWidgetAreaRequestV1Schema.parse(raw);
            if (request.operation.actionId === 'widgets.item.remove') return PluginUiWidgetAreaResultV1Schema.parse({
                ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-remove', actionId: 'widgets.item.remove' } });
            return area.hostApi.widgetArea(raw, options);
        } };
        const screen = await renderScreen(page(hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).toBeNull();
        await runAction(screen, 'pin', 'remove');
        // The card that is being removed says so; its neighbour does not, and the card stays until the approval executes.
        expect(screen.findByTestId('prs.pinned.widget.pin.frame.pending')).not.toBeNull();
        expect(screen.findByTestId('prs.pinned.widget.follow.frame.pending')).toBeNull();
        expect(screen.getTextContent()).toContain('widgetAdd.areaApprovalPending');
        expect(widgetPlacements(await area.store.read()).map(entry => entry.instance.id)).toContain(pin.id);
    });

    it('adds a contributed widget from the shared Add surface that follows the page from its pane', async () => {
        const area = createArea();
        const screen = await renderScreen(page(area.hostApi, 'happier'));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('prs.pinned.empty')).not.toBeNull();
        await act(async () => { screen.pressByTestId('prs.pinned.add'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => { screen.pressByTestId('prs.pinned.addPopover.entry.plugin-acme.ci/checks'); });
        await flushHookEffects({ cycles: 4 });
        await submitAreaAdd(screen);
        const saved = widgetPlacements(await area.store.read());
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({ instance: { definition: { kind: 'installed', surface: checks }, bindings: { repository: { kind: 'context', slot: 'repository' } } }, size: 'medium' });
        expect(screen.getTextContent()).toContain('widget:checks repository:happier;');
    });

    it('is refused by the area’s declared context schema rather than reading with an undeclared page value', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: follow });
        const screen = await renderScreen(page(area.hostApi, 42));
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('prs.pinned.unavailable')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('widget:checks');
    });
});

describe('a declarative page’s widget area node', () => {
    it('reaches the same area owner through the mounted facade and follows the node’s page context', async () => {
        const area = createArea();
        await area.store.apply({ kind: 'add', instance: follow });
        const model = PluginDeclarativeProjectedModelV1Schema.parse({
            identity: { pluginId: 'acme.prs', localId: 'overview', qualifiedId: 'acme.prs/overview', occurrenceId: 'prs-1' }, visible: true, requiredHostMethods: [],
            declarativeInventory: { actions: [], destinations: [], settings: [], uiQueries: [], dragSources: [], dropTargets: [] },
            root: { kind: 'stack', path: 'root', order: 0, children: [
                { kind: 'widgetArea', path: 'root.children[0]', order: 1, area: 'pinned', context: { repository: 'happier' } },
            ] },
        });
        // The controller's widgetArea facade: one envelope per request into the installed area handler.
        const dispatch = (request: unknown, options?: { signal?: AbortSignal }) => area.hostApi.widgetArea(request as never, options);
        const screen = await renderScreen(
            <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current',
                interactionEnabled: true, machineId: 'machine-1', serverId: scope.serverId, platform: 'web',
                accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
                <DeclarativePluginSurface pluginId="acme.prs" model={model} environment={environment} interactionEnabled daemonInteractionEnabled
                    dispatchAction={async () => null} actionAvailable={false} openSurface={async () => null} openSurfaceAvailable={false}
                    renderWidgetArea={createDeclarativeWidgetAreaRender({ dispatch: dispatch as never, surfaceName: 'PRs & Issues' })} />
            </AppShellPluginUiProjectionValueProvider>,
        );
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId('plugin-declarative-widget-area:root.children[0].widget.follow')).not.toBeNull();
        expect(screen.getTextContent()).toContain('widget:checks repository:happier;');
    });
});

describe('the Project aside adapter', () => {
    it('does not open a Project layout without a current matching Account lifetime', async () => {
        const screen = await renderScreen(
            <ProjectAsideWidgets serverId="other-home" projectName="happier"
                activeCheckout={{ id: 'w1', serverId: 'other-home', machineId: 'm1', rootPath: '/code/happier', createdAtMs: 1 }}
                activeCheckoutLabel="MacBook Pro · main" testID="project.widgets" />,
        );
        expect(screen.findByTestId('project.widgets.unavailable')).not.toBeNull();
        expect(screen.findByTestId('project.widgets.add')).toBeNull();
    });
});
