import * as React from 'react';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { PluginUiHostPresentationScope, PluginUiProvider, PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { createPluginSurfaceMountLifetimeFixture } from '@/dev/testkit/fixtures/pluginSurfaceMountLifetimeFixture';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import '@/sync/ops/actions/defaultActionExecutor';
// Compile the real lazy guest payload before assertions about native lifecycle settlement.
import './guestBootstrap.generated';

import { createHostApiStub } from '../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';
import { createPricingWork } from '../../../../../../packages/plugins/design/src/testkit/pricingWork';
import { designWorkCover } from '../../../../../../packages/plugins/design/src/ui/native/designCatalog';
import { useDesignCover, useDesignCovers } from '../../../../../../packages/plugins/design/src/ui/native/DesignSpecimenCards';
import { renderSurface as renderDesignHome } from '../../../../../../packages/plugins/design/src/ui/native/DesignHomeSurface';
import { PhoneDesignHomeCover } from '../../../../../../packages/plugins/design/src/ui/native/PhoneDesignHomeCover';

type NativeViewTestProps = Readonly<{
    artifactHandleToken?: string;
    inlineDocumentHandleToken?: string;
    initialPathAndQuery: string;
    allowedNavigationOrigins: readonly string[];
    onMessage?: (event: unknown) => unknown;
    onLoadEnd?: (event: unknown) => void;
    onLoadError?: (event: unknown) => unknown;
    onExternalNavigation?: (event: unknown) => unknown;
    onBlockedNavigation?: (event: unknown) => unknown;
    onHistoryStateChange?: (event: unknown) => unknown;
    testID: string;
}>;

const nativeModuleMock = vi.hoisted(() => ({
    goBack: vi.fn(),
    postHostMessage: vi.fn(),
    registerInlineDocument: vi.fn(),
    unregisterInlineDocument: vi.fn(),
}));
const nativeViewMock = vi.hoisted(() => vi.fn((_props: NativeViewTestProps) => null));
const requireNativeModuleMock = vi.hoisted(() => vi.fn());
const requireNativeViewManagerMock = vi.hoisted(() => vi.fn());
const openExternalUrlMock = vi.hoisted(() => vi.fn());
const randomIds = vi.hoisted(() => ({
    values: [
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
        '33333333-3333-4333-8333-333333333333',
        '44444444-4444-4444-8444-444444444444',
    ],
}));

vi.mock('@/components/plugins/hostedWeb/NativeArtifactCoverList', () => import('./NativeArtifactCoverList.native'));

vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', () => import('./PluginHostedWebFrame.native'));

vi.mock('expo-modules-core', () => ({
    // Optional platform modules are absent in this renderer boundary.
    requireOptionalNativeModule: () => null,
    requireNativeModule: requireNativeModuleMock,
    requireNativeViewManager: requireNativeViewManagerMock,
}));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeNativeMock({ platformOS: 'ios' });
    return {
        ...native,
        PixelRatio: { getPixelSizeForLayoutSize: (size: number) => size * 2 },
        AccessibilityInfo: {
            ...native.AccessibilityInfo,
            isReduceMotionEnabled: async () => true,
            addEventListener: () => ({ remove() {} }),
        },
        Linking: { ...native.Linking, openURL: openExternalUrlMock },
    };
});
vi.mock('@/platform/randomUUID', () => ({
    randomUUID: () => {
        const next = randomIds.values.shift();
        if (!next) throw new Error('No test UUID remains.');
        return next;
    },
}));

vi.mock('expo-image', async () => ({
    Image: (props: Record<string, unknown>) => React.createElement('NativeCoverImage', props),
}));

vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoCoverFileSystem')).createExpoCoverFileSystemBoundary());

describe('HostedArtifactFrame native adapter', () => {
    let restoreAuth: () => void;
    beforeEach(async () => {
        await (await import('@/sync/domains/state/warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
        restoreAuth = installSignedOutAuthForTest();
        nativeModuleMock.goBack.mockReset();
        nativeModuleMock.goBack.mockResolvedValue(true);
        nativeModuleMock.postHostMessage.mockReset();
        nativeModuleMock.postHostMessage.mockResolvedValue(true);
        nativeModuleMock.registerInlineDocument.mockReset();
        nativeModuleMock.registerInlineDocument.mockResolvedValue({ kind: 'registered' });
        nativeModuleMock.unregisterInlineDocument.mockReset();
        nativeModuleMock.unregisterInlineDocument.mockReturnValue(true);
        randomIds.values = [
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
            '33333333-3333-4333-8333-333333333333',
            '44444444-4444-4444-8444-444444444444',
            '55555555-5555-4555-8555-555555555555',
            '66666666-6666-4666-8666-666666666666',
        ];
        openExternalUrlMock.mockReset();
        openExternalUrlMock.mockResolvedValue(true);
        nativeViewMock.mockClear();
        requireNativeModuleMock.mockReset();
        requireNativeModuleMock.mockReturnValue(nativeModuleMock);
        requireNativeViewManagerMock.mockReset();
        requireNativeViewManagerMock.mockReturnValue(nativeViewMock);
    });
    afterEach(() => restoreAuth());

    it('puts a private PNG over a visible Design card and tears down the empty worker', async () => {
        const { createNativeArtifactCoverPresenter } = await import('./NativeArtifactCoverList.native');
        const { createMountedPluginUiPresentationHost } = await import('../surfaces/mountedPluginUiPresentationHost');
        const lifetime = {
            scope: { serverId: 'home', accountId: 'person' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const artifactCovers = createNativeArtifactCoverPresenter(lifetime);
        const context = createSurfaceContextFixture({ platform: 'ios', colorScheme: 'dark', reducedMotion: true });
        const work = createPricingWork();
        const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' };
        const artifact = {
            artifactId: 'pricing', header, body: JSON.stringify(work), ownerAccountId: 'person', access: 'owner',
            seq: 1, createdAt: 1, updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 },
        };
        const executeAction = vi.fn(async () => ({ artifact }));
        // These are the transport calls actually consumed by the mounted, real plugin card.
        const hostApi = {
            executeAction,
            context: async () => context,
            watchContext: async () => ({ dispose() {} }),
            readResource: async () => { throw new Error('The card should use the existing Artifact Action.'); },
        } as unknown as PluginUiHostApi;
        const row = {
            id: 'pricing', title: 'Pricing', kind: 'work', seq: 1, updatedAt: 1, team: false,
            ownership: { teamId: null, yours: true }, cover: { kind: 'work', cover: designWorkCover(work) },
        } as const;
        const rows = [row];
        const tracker = {
            onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
            getLayoutRevision: () => 0,
            subscribe: () => () => {},
            getWindow: () => ({ top: 0, bottom: 800 }),
            getVisibleWindow: () => ({ top: 0, bottom: 800 }),
            measureSpan: async () => ({ top: 120, height: 100 }),
        };
        function Card() {
            const covers = useDesignCovers(hostApi, rows);
            return <PhoneDesignHomeCover row={row} covers={covers} aspect={1.6} />;
        }

        const screen = await renderScreen(
            <PluginUiProvider hostApi={hostApi} context={context}>
                <PluginUiHostPresentationScope
                    environment={projectHappierUiEnvironment(context)}
                    presentationHost={{ ...createMountedPluginUiPresentationHost({ displayName: 'Design' }), artifactCovers }}
                >
                    <PluginUiScrollActivityProvider tracker={tracker}>
                        {artifactCovers.renderList({ active: true, children: <Card /> })}
                    </PluginUiScrollActivityProvider>
                </PluginUiHostPresentationScope>
            </PluginUiProvider>,
        );

        expect(screen.findByTestId('design.home.cover.pricing')).toBeTruthy();
        expect(screen.findByTestId('native-artifact-cover-picture')).toBeNull();
        await act(async () => screen.findByTestId('native-artifact-cover-slot')?.props.onLayout({
            nativeEvent: { layout: { x: 0, y: 120, width: 160, height: 100 } },
        }));
        await vi.waitFor(() => expect(nativeViewMock.mock.calls.at(-1)?.[0].onLoadEnd).toBeTypeOf('function'));
        const frame = nativeViewMock.mock.calls.at(-1)?.[0];
        await act(async () => frame?.onLoadEnd?.({ nativeEvent: {} }));
        const request = JSON.parse(nativeModuleMock.postHostMessage.mock.lastCall?.[1] ?? '{}');
        expect(request).toMatchObject({ width: 320, height: 200, frames: expect.arrayContaining([expect.objectContaining({ svg: expect.stringContaining('<svg') })]) });
        await act(async () => void frame?.onMessage?.({
            nativeEvent: { data: JSON.stringify({ id: request.id, png: 'iVBORw0KGgo=' }) },
        }));

        await vi.waitFor(() => expect(screen.findByTestId('native-artifact-cover-picture')?.props.source.uri)
            .toBe('data:image/png;base64,iVBORw0KGgo='));
        const image = screen.findByTestId('native-artifact-cover-picture');
        expect(image?.props.transition).toBe(0);
        expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledOnce();
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledOnce();

        // A later revision reaches the App before the list is read again; the picture stands until then.
        const { getStorage } = await import('@/sync/domains/state/storage');
        const stored = (seq: number) => ({ id: 'pricing', seq, updatedAt: seq }) as never;
        const applyRows = (artifacts: Record<string, never>) => act(async () =>
            getStorage().setState({ profileScope: lifetime.scope, artifacts }));
        await applyRows({ pricing: stored(1) });
        await applyRows({ pricing: stored(2) });
        expect(screen.findByTestId('native-artifact-cover-picture')).toBeTruthy();
        await applyRows({});
        expect(screen.findByTestId('native-artifact-cover-picture')).toBeNull();
    });

    it.each(['tiles before the held draw and on scroll back', 'next picture after a failed page'] as const)(
        'handles three visible Work cards: %s', async scenario => {
            const scope = { serverId: 'home', accountId: 'three-cards' };
            const { createNativeArtifactCoverPresenter } = await import('./NativeArtifactCoverList.native');
            const { createMountedPluginUiPresentationHost } = await import('../surfaces/mountedPluginUiPresentationHost');
            const artifactCovers = createNativeArtifactCoverPresenter({
                scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
            });
            const context = createSurfaceContextFixture({ platform: 'ios', colorScheme: 'light' });
            const work = createPricingWork();
            const rows = ['one', 'two', 'three'].map(id => ({
                id, title: id, kind: 'work' as const, seq: 1, updatedAt: 1, team: false,
                ownership: { teamId: null, yours: true },
            }));
            const executeAction = vi.fn(async (_id: string, input: { artifactId: string }) => ({ artifact: {
                artifactId: input.artifactId, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: input.artifactId },
                body: JSON.stringify(work), ownerAccountId: scope.accountId, access: 'owner',
                seq: 1, createdAt: 1, updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 },
            } }));
            const hostApi = {
                executeAction, context: async () => context, watchContext: async () => ({ dispose() {} }),
                readResource: async () => { throw new Error('Design Home reads through Artifact Actions.'); },
            } as unknown as PluginUiHostApi;
            const tracker = {
                onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
                getLayoutRevision: () => 0, subscribe: () => () => {},
                getWindow: () => ({ top: 0, bottom: 800 }), getVisibleWindow: () => ({ top: 0, bottom: 800 }),
                measureSpan: async () => ({ top: 120, height: 100 }),
            };
            let setFirstVisible!: React.Dispatch<React.SetStateAction<boolean>>;
            function Cards() {
                const [firstVisible, setVisible] = React.useState(true);
                setFirstVisible = setVisible;
                const covers = useDesignCovers(hostApi, rows);
                return rows.filter((_, position) => position !== 0 || firstVisible).map(row =>
                    <Card key={row.id} row={row} covers={covers} />);
            }
            function Card({ row, covers }: { row: typeof rows[number]; covers: ReturnType<typeof useDesignCovers> }) {
                const cover = useDesignCover(covers, row);
                return <PhoneDesignHomeCover row={{ ...row, cover }} covers={covers} aspect={1.6} />;
            }
            const screen = await renderScreen(
                <PluginUiProvider hostApi={hostApi} context={context}>
                    <PluginUiHostPresentationScope
                        environment={projectHappierUiEnvironment(context)}
                        presentationHost={{ ...createMountedPluginUiPresentationHost({ displayName: 'Design' }), artifactCovers }}
                    >
                        <PluginUiScrollActivityProvider tracker={tracker}>
                            {artifactCovers.renderList({ active: true, children: <Cards /> })}
                        </PluginUiScrollActivityProvider>
                    </PluginUiHostPresentationScope>
                </PluginUiProvider>,
            );
            const layout = async () => act(async () => {
                for (const slot of screen.tree.root.findAll(node => node.props.testID === 'native-artifact-cover-slot'
                    && typeof node.type === 'string')) {
                    slot.props.onLayout({ nativeEvent: { layout: { x: 0, y: 120, width: 160, height: 100 } } });
                }
            });
            await layout();
            await vi.waitFor(() => expect(nativeViewMock.mock.calls.at(-1)?.[0].onLoadEnd).toBeTypeOf('function'));
            const initial = nativeViewMock.mock.calls.at(-1)?.[0];
            await act(async () => initial?.onLoadEnd?.({ nativeEvent: {} }));
            expect(nativeModuleMock.postHostMessage).toHaveBeenCalledOnce();
            if (scenario === 'next picture after a failed page') {
                await act(async () => void initial?.onLoadError?.({ nativeEvent: { code: 'navigation_failed' } }));
                await vi.waitFor(() => expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledTimes(2));
                const replacement = nativeViewMock.mock.calls.at(-1)?.[0];
                expect(replacement?.inlineDocumentHandleToken).not.toBe(initial?.inlineDocumentHandleToken);
                await act(async () => replacement?.onLoadEnd?.({ nativeEvent: {} }));
                expect(nativeModuleMock.postHostMessage).toHaveBeenCalledTimes(2);
                const request = JSON.parse(nativeModuleMock.postHostMessage.mock.lastCall?.[1] ?? '{}');
                await act(async () => void replacement?.onMessage?.({
                    nativeEvent: { data: JSON.stringify({ id: request.id, png: 'iVBORw0KGgo=' }) },
                }));
                await vi.waitFor(() => expect(screen.findByTestId('native-artifact-cover-picture')).toBeTruthy());
            } else {
                await vi.waitFor(() => {
                    for (const { id } of rows) expect(screen.findByTestId(`design.home.cover.${id}.frame`)).toBeTruthy();
                });
                await act(async () => setFirstVisible(false));
                await act(async () => setFirstVisible(true));
                await layout();
                for (const { id } of rows) expect(screen.findByTestId(`design.home.cover.${id}.frame`)).toBeTruthy();
            }
        },
    );

    it('preserves the mounted Design Home search across view and presentation host changes without drawing the cover twice', async () => {
        const { createMountedPluginUiPresentationHost } = await import('../surfaces/mountedPluginUiPresentationHost');
        const lifetime = {
            scope: { serverId: 'home', accountId: 'person' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const context = createSurfaceContextFixture({ platform: 'ios', colorScheme: 'dark', reducedMotion: true });
        const artifact = {
            artifactId: 'home-pricing', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' },
            body: JSON.stringify(createPricingWork()), ownerAccountId: 'person', access: 'owner',
            seq: 1, createdAt: 1, updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 },
        };
        const hostApi: PluginUiHostApi = {
            ...createHostApiStub(context),
            executeAction: (async (action: string, input?: { kind?: string }) => {
                if (action === 'artifact.list') return { items: input?.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? [artifact] : [] };
                if (action === 'artifact.get') return { artifact };
                if (action === 'artifact.folders.list') {
                    return { status: 'ready', items: [], revision: 1, coverage: 'complete', nextCursor: null, placements: [] };
                }
                return { items: [], preferences: {} };
            }) as PluginUiHostApi['executeAction'],
            readResource: async () => { throw new Error('Design Home reads through Artifact Actions.'); },
        };
        const tracker = {
            onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
            getLayoutRevision: () => 0,
            subscribe: () => () => {},
            getWindow: () => ({ top: 0, bottom: 800 }),
            getVisibleWindow: () => ({ top: 0, bottom: 800 }),
            measureSpan: async () => ({ top: 120, height: 100 }),
        };
        const environment = projectHappierUiEnvironment(context);
        const makeHost = () => ({
            ...createMountedPluginUiPresentationHost({ displayName: 'Design' }, {
                automations: { accountLifetime: lifetime, target: { kind: 'app' }, isCurrent: lifetime.isCurrent },
            }),
            createScrollActivityTracker: () => tracker,
        });
        let remake = () => {};
        function Home() {
            const [presentationHost, setPresentationHost] = React.useState(makeHost);
            remake = () => setPresentationHost(makeHost());
            return (
                <PluginUiProvider hostApi={hostApi} context={context}>
                    <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost}>
                        <PluginUiScrollActivityProvider tracker={tracker}>
                            {renderDesignHome({
                                plugin: { id: 'happier.design', version: '0.0.0' },
                                surface: context, hostApi, signal: new AbortController().signal, activity: { active: true },
                            }) as React.ReactNode}
                        </PluginUiScrollActivityProvider>
                    </PluginUiHostPresentationScope>
                </PluginUiProvider>
            );
        }

        const screen = await renderScreen(<Home />, { createNodeMock: () => ({ scrollTo() {}, scrollToOffset() {} }) });
        const layout = (width: number, height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
        const home = () => screen.findByTestId('design.home.layout');
        const search = () => screen.findByTestId('design.home.search');
        await act(async () => home()?.props.onLayout(layout(390, 800)));
        const stage = screen.root.findAll(node => typeof node.props.testID === 'string' &&
            node.props.testID.endsWith(':stage') && typeof node.props.onLayout === 'function').at(-1);
        await act(async () => stage?.props.onLayout(layout(390, 800)));
        expect(search()).toBeTruthy();
        await act(async () => screen.changeTextByTestId('design.home.search', 'pricing'));
        const originalHome = home();
        expect(originalHome).toBeTruthy();
        expect(search()?.props.value).toBe('pricing');

        const slot = screen.findByTestId('native-artifact-cover-slot');
        expect(slot).toBeTruthy();
        expect(screen.findByTestId('design.home.cover.home-pricing')).toBeTruthy();
        await act(async () => slot?.props.onLayout(layout(160, 100)));
        await vi.waitFor(() => expect(nativeViewMock.mock.calls.at(-1)?.[0].onLoadEnd).toBeTypeOf('function'));
        const frame = nativeViewMock.mock.calls.at(-1)?.[0];
        await act(async () => frame?.onLoadEnd?.({ nativeEvent: {} }));
        const request = JSON.parse(nativeModuleMock.postHostMessage.mock.lastCall?.[1] ?? '{}');
        await act(async () => void frame?.onMessage?.({
            nativeEvent: { data: JSON.stringify({ id: request.id, png: 'iVBORw0KGgo=' }) },
        }));
        await vi.waitFor(() => expect(screen.findByTestId('native-artifact-cover-picture')).toBeTruthy());

        const switchTo = (view: 'Grid' | 'List') => act(async () => {
            const choice = screen.root.findAll(node => node.props.accessibilityRole === 'radio'
                && node.props.accessibilityLabel === view && typeof node.props.onPress === 'function').at(-1);
            if (!choice) throw new Error(`Design Home offers no ${view} view`);
            choice.props.onPress();
        });
        await switchTo('List');
        expect.soft(home() === originalHome, 'switching to list must keep Home mounted').toBe(true);
        expect.soft(search()?.props.value).toBe('pricing');

        await switchTo('Grid');
        const beforeHostChange = home();
        await act(async () => remake());
        expect.soft(home() === beforeHostChange, 'a new presentation host must keep Home mounted').toBe(true);
        expect(search()?.props.value).toBe('pricing');
        const visibleSlot = screen.findByTestId('native-artifact-cover-slot');
        await act(async () => visibleSlot?.props.onLayout(layout(160, 100)));
        await vi.waitFor(() => expect(screen.findByTestId('native-artifact-cover-picture')).toBeTruthy());
        expect(nativeModuleMock.postHostMessage).toHaveBeenCalledOnce();
    });

    it('renders only an opaque registered token and lends the native delivery primitive while mounted', async () => {
        const attachHostMessages = vi.fn<(send: (message: unknown) => void) => () => void>();
        let send: ((message: unknown) => void) | undefined;
        const detach = vi.fn();
        attachHostMessages.mockImplementation((nextSend) => {
            send = nextSend;
            return detach;
        });
        const onMessage = vi.fn();
        const onBlockedNavigation = vi.fn();
        const onLoadError = vi.fn();

        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');
        let root: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            root = renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/?happierBridgeNonce=nonce_1"
                    allowedNavigationOrigins={['https://callback.example.test']}
                    attachHostMessages={attachHostMessages}
                    onMessage={onMessage}
                    onBlockedNavigation={onBlockedNavigation}
                    onLoadError={onLoadError}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        expect(nativeViewMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Preview',
            artifactHandleToken: 'hpat_frame_token',
            initialPathAndQuery: '/?happierBridgeNonce=nonce_1',
            allowedNavigationOrigins: ['https://callback.example.test'],
            testID: 'hosted-artifact-frame',
        }), undefined);
        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toBeDefined();
        if (!nativeProps) throw new Error('Native Artifact view did not receive props.');
        expect(nativeProps).toMatchObject({ style: { flex: 1 } });
        expect(nativeProps).not.toHaveProperty('url');
        expect(attachHostMessages).toHaveBeenCalledTimes(1);

        await act(async () => {
            root?.update(
                <HostedArtifactFrame
                    title="Updated preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/?happierBridgeNonce=nonce_1"
                    allowedNavigationOrigins={['https://callback.example.test']}
                    attachHostMessages={attachHostMessages}
                    onMessage={onMessage}
                    onBlockedNavigation={onBlockedNavigation}
                    onLoadError={onLoadError}
                    testID="hosted-artifact-frame"
                />,
            );
        });
        expect(nativeViewMock.mock.calls.at(-1)?.[0]).toMatchObject({ title: 'Updated preview' });

        await act(async () => {
            send?.({ kind: 'bootstrap', payload: { value: 'from-host' } });
            await Promise.resolve();
        });
        expect(nativeModuleMock.postHostMessage).toHaveBeenCalledWith(
            expect.anything(),
            JSON.stringify({ kind: 'bootstrap', payload: { value: 'from-host' } }),
        );

        nativeProps.onMessage?.({ nativeEvent: { data: '{"kind":"ready"}', url: 'https://opaque.plugins.happier.dev' } });
        expect(onMessage).toHaveBeenCalledWith(
            {
                nativeEvent: { data: '{"kind":"ready"}', url: 'https://opaque.plugins.happier.dev' },
            },
            expect.objectContaining({ consumeTransientActivation: expect.any(Function) }),
        );

        // Native cancels the WebView navigation. The host, not the guest
        // WebView, owns the one permitted external handoff.
        nativeProps.onExternalNavigation?.({
            nativeEvent: { url: 'https://callback.example.test/complete' },
        });
        await act(async () => {
            await Promise.resolve();
        });
        await vi.waitFor(() => expect(openExternalUrlMock).toHaveBeenCalledWith('https://callback.example.test/complete'));
        expect(onBlockedNavigation).not.toHaveBeenCalled();
        expect(onLoadError).not.toHaveBeenCalled();
        expect(detach).not.toHaveBeenCalled();

        await act(async () => {
            root?.unmount();
        });
        expect(detach).toHaveBeenCalledTimes(1);
    });

    it('returns a valid asynchronous bridge response to the incumbent native Artifact frame', async () => {
        const response = {
            version: 1,
            identity: { instanceId: 'preview-instance', mountNonce: 'nonce-1' },
            sequence: 2,
            requestSequence: 1,
            kind: 'ack' as const,
            payload: { accepted: true },
        };
        const malformedResponse = {
            version: 1,
            kind: 'ack',
            payload: { accepted: false },
        };
        const onMessage = vi.fn()
            .mockResolvedValueOnce(response)
            .mockResolvedValueOnce(malformedResponse);
        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/?happierBridgeNonce=nonce_1"
                    allowedNavigationOrigins={[]}
                    onMessage={onMessage}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toBeDefined();
        if (!nativeProps) throw new Error('Native Artifact view did not receive props.');
        const event = {
            nativeEvent: {
                data: JSON.stringify({ kind: 'hostApi' }),
                url: 'https://opaque.plugins.happier.dev',
            },
        };
        await act(async () => {
            nativeProps.onMessage?.(event);
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(onMessage).toHaveBeenCalledExactlyOnceWith(
            event,
            expect.objectContaining({ consumeTransientActivation: expect.any(Function) }),
        );
        expect(nativeModuleMock.postHostMessage).toHaveBeenCalledWith(
            expect.anything(),
            JSON.stringify(response),
        );

        await act(async () => {
            nativeProps.onMessage?.(event);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(onMessage).toHaveBeenCalledTimes(2);
        expect(nativeModuleMock.postHostMessage).toHaveBeenCalledTimes(1);
    });

    it('drops a bridge response that resolves after its native Artifact frame unmounts', async () => {
        let resolveResponse: ((response: unknown) => void) | undefined;
        const onMessage = vi.fn(() => new Promise<unknown>((resolve) => {
            resolveResponse = resolve;
        }));
        const response = {
            version: 1,
            pluginId: 'acme.preview',
            contributionId: 'preview-web',
            surfaceId: 'preview-surface',
            nonce: 'nonce-1',
            sequence: 2,
            requestSequence: 1,
            kind: 'ack' as const,
            payload: { accepted: true },
        };
        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');
        let root: renderer.ReactTestRenderer | null = null;

        await act(async () => {
            root = renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/?happierBridgeNonce=nonce_1"
                    allowedNavigationOrigins={[]}
                    onMessage={onMessage}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toBeDefined();
        if (!nativeProps) throw new Error('Native Artifact view did not receive props.');
        nativeProps.onMessage?.({ nativeEvent: { data: JSON.stringify({ kind: 'hostApi' }) } });
        expect(onMessage).toHaveBeenCalledTimes(1);

        await act(async () => {
            root?.unmount();
        });
        await act(async () => {
            resolveResponse?.(response);
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(nativeModuleMock.postHostMessage).not.toHaveBeenCalled();
    });

    it('keeps the native Artifact delivery primitive live through teardown', async () => {
        const viewPostHostMessage = vi.fn();
        const NativeView = React.forwardRef((props: Record<string, unknown>, ref: React.ForwardedRef<unknown>) => {
            React.useImperativeHandle(ref, () => ({ postHostMessage: viewPostHostMessage }), []);
            return React.createElement('NativeHostedArtifactFrame', props);
        });
        requireNativeModuleMock.mockReturnValue({});
        requireNativeViewManagerMock.mockReturnValue(NativeView);
        const attachHostMessages = vi.fn<(send: (message: unknown) => void) => () => void>();
        attachHostMessages.mockImplementation((send) => () => {
            send({ kind: 'hostApi', payload: { kind: 'disconnected' } });
        });

        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');
        let root: renderer.ReactTestRenderer | null = null;
        await act(async () => {
            root = renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/?happierBridgeNonce=nonce_1"
                    allowedNavigationOrigins={[]}
                    attachHostMessages={attachHostMessages}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        await act(async () => {
            root?.unmount();
        });

        expect(attachHostMessages).toHaveBeenCalledTimes(1);
        expect(viewPostHostMessage).toHaveBeenCalledWith(JSON.stringify({
            kind: 'hostApi',
            payload: { kind: 'disconnected' },
        }));
    });

    it('fails closed when either half of the compiled native adapter is absent', async () => {
        requireNativeModuleMock.mockImplementation(() => {
            throw new Error('native module absent');
        });
        requireNativeViewManagerMock.mockImplementation(() => {
            throw new Error('native view absent');
        });
        const onUnavailable = vi.fn();
        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/"
                    allowedNavigationOrigins={[]}
                    onUnavailable={onUnavailable}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        expect(onUnavailable).toHaveBeenCalledWith('native_frame_adapter_unavailable');
        expect(nativeViewMock).not.toHaveBeenCalled();
    });

    it('routes an unavailable AndroidX profile capability through the existing native-frame fallback', async () => {
        const onLoadError = vi.fn();
        const onUnavailable = vi.fn();
        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');
        await act(async () => {
            renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/"
                    allowedNavigationOrigins={[]}
                    onLoadError={onLoadError}
                    onUnavailable={onUnavailable}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toBeDefined();
        if (!nativeProps) throw new Error('Native Artifact view did not receive props.');
        const unavailable = {
            nativeEvent: {
                code: 'hosted_web_profile_isolation_unavailable',
                capability: 'MULTI_PROFILE',
            },
        };
        nativeProps.onLoadError?.(unavailable);

        expect(onLoadError).toHaveBeenCalledExactlyOnceWith(unavailable);
        expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('native_frame_adapter_unavailable');
    });

    it('reports the compiled native adapter only when its existing resolver finds both bridge halves', async () => {
        const {
            isHostedArtifactFrameNativeAdapterAvailable,
            isHostedInlineDocumentFrameNativeAdapterAvailable,
        } = await import('./HostedArtifactFrame.native');

        expect(isHostedArtifactFrameNativeAdapterAvailable()).toBe(true);
        expect(isHostedInlineDocumentFrameNativeAdapterAvailable()).toBe(true);

        requireNativeModuleMock.mockReturnValue({
            goBack: nativeModuleMock.goBack,
            postHostMessage: nativeModuleMock.postHostMessage,
            unregisterInlineDocument: nativeModuleMock.unregisterInlineDocument,
        });
        expect(isHostedArtifactFrameNativeAdapterAvailable()).toBe(true);
        expect(isHostedInlineDocumentFrameNativeAdapterAvailable()).toBe(false);

        requireNativeViewManagerMock.mockImplementation(() => {
            throw new Error('native view absent');
        });
        expect(isHostedArtifactFrameNativeAdapterAvailable()).toBe(false);
        expect(isHostedInlineDocumentFrameNativeAdapterAvailable()).toBe(false);
    });

    it('registers the exact built inline document and renders only its opaque current token', async () => {
        const onMessage = vi.fn();
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');
        await act(async () => {
            renderer.create(
                <HostedInlineDocumentFrame
                    title="Caller view"
                    bundle={artifactHtmlBundleFromBodyV1('<main>private</main>')}
                    networkOrigins={['https://api.example.test']}
                    bootstrapConfig={{
                        identity: { instanceId: 'inline-1', mountNonce: 'nonce-1' },
                        frameOrigin: 'null',
                        hostOrigin: 'https://app.happier.dev',
                    }}
                    allowedNavigationOrigins={[]}
                    bridge={{
                        expectedOrigin: 'null',
                        identity: { instanceId: 'inline-1', mountNonce: 'nonce-1' },
                        allowedMessageKinds: new Set(['ready']),
                        onMessage,
                    }}
                    testID="hosted-inline-document-frame"
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken).toBeTruthy();
        });
        const token = `hpa_${'11111111111141118111111111111111'}${'22222222222242228222222222222222'}`;
        expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledExactlyOnceWith({
            token,
            html: expect.stringContaining('<main>private</main>'),
            contentSecurityPolicy: 'sandbox allow-scripts',
        });
        const registeredDocument = nativeModuleMock.registerInlineDocument.mock.calls[0]?.[0]?.html as string;
        expect(registeredDocument).toContain('connect-src data: https://api.example.test');
        expect(registeredDocument).toContain('"frameOrigin":"null"');
        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toMatchObject({
            inlineDocumentHandleToken: token,
            initialPathAndQuery: '/',
            testID: 'hosted-inline-document-frame',
        });
        expect(nativeProps).not.toHaveProperty('artifactHandleToken');
        expect(nativeProps).not.toHaveProperty('html');
        expect(nativeProps).not.toHaveProperty('url');

        nativeProps?.onMessage?.({
            nativeEvent: {
                url: `happier-hosted-artifact://${token}/`,
                data: JSON.stringify({
                    version: 1,
                    identity: { instanceId: 'inline-1', mountNonce: 'nonce-1' },
                    sequence: 1,
                    kind: 'ready',
                    payload: null,
                }),
            },
        });
        expect(onMessage).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ kind: 'ready' }),
            expect.objectContaining({ consumeTransientActivation: expect.any(Function) }),
        );
        const receipt = onMessage.mock.calls[0]?.[1];
        expect(receipt?.consumeTransientActivation()).toBe(false);
    });

    it('delivers raw MCP messages only from the registered document and stops after retirement', async () => {
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');
        const { resolvePluginHostedWebNativeArtifactFrameOriginV1 } = await import('@happier-dev/protocol/plugins/ui');
        const receive = vi.fn();
        const detach = vi.fn();
        const attach = vi.fn(() => detach);
        const onUnavailable = vi.fn();
        let root: renderer.ReactTestRenderer | null = null;
        try {
            await act(async () => {
                root = renderer.create(
                    <HostedInlineDocumentFrame title="MCP App"
                        mcpApp={{ html: '<b>Results</b>', csp: {}, channel: { receive, attach } }}
                        onUnavailable={onUnavailable} allowedNavigationOrigins={[]} testID="mcp-app" />,
                );
            });
            // React.lazy starts this load on mount. Flush that specific import inside act.
            await act(async () => { await import('./mcpAppSandbox.native'); });
            const token = nativeModuleMock.registerInlineDocument.mock.calls[0]?.[0]?.token;
            expect(token).toBeTypeOf('string');
            const origin = resolvePluginHostedWebNativeArtifactFrameOriginV1({ platform: 'ios', storagePartitionId: token });
            const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
            const data = { jsonrpc: '2.0', method: 'ui/initialize', id: 1 };
            const event = (url: string) => ({ nativeEvent: { data: JSON.stringify(data), url } });
            await act(async () => {
                nativeProps?.onMessage?.(event('https://elsewhere.test/'));
                nativeProps?.onMessage?.(event(origin + '/'));
                nativeProps?.onBlockedNavigation?.({});
                nativeProps?.onMessage?.(event(origin + '/'));
            });
            expect(receive).toHaveBeenCalledExactlyOnceWith(data);
            expect(detach).toHaveBeenCalledOnce();
            expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('native_inline_document_load_failed');
        } finally {
            await act(async () => root?.unmount());
        }
    });

    it.runIf(process.env.HAPPIER_UI_TEST_NATIVE_PLATFORM === 'ios')('keeps the placed native MCP App and its pending call while toggling fullscreen', async () => {
        const { HostedHtmlMcpAppSurface } = await import('@/components/ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface');
        const { RetainedPresentationSlotsProvider, RetainedPresentationViewportContext } = await import('@/components/ui/presentation/retainedPresentationSlots');
        const resolveOrigin = (await import('@happier-dev/protocol/plugins/ui')).resolvePluginHostedWebNativeArtifactFrameOriginV1;
        let settleTool: ((outcome: Readonly<{ ok: true; result: { content: [] } }>) => void) | undefined;
        const callTool = vi.fn((_name: string, _args: unknown, signal: AbortSignal) =>
            new Promise<Readonly<{ ok: true; result: { content: [] } }>>((resolve, reject) => {
                const abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
                settleTool = (outcome) => {
                    signal.removeEventListener('abort', abort);
                    resolve(outcome);
                };
            }));
        let root: renderer.ReactTestRenderer | null = null;
        const getRoot = () => root?.root;
        const isPlaceholder = (testID: unknown) => typeof testID === 'string'
            && testID.startsWith('browser-keepalive-placeholder-');
        function nativeMessage(token: string, message: object) {
            nativeViewMock.mock.calls.at(-1)?.[0].onMessage?.({ nativeEvent: {
                url: resolveOrigin({ platform: 'ios', storagePartitionId: token }) + '/', data: JSON.stringify(message),
            } });
        }
        async function initialize(token: string) {
            await act(async () => {
                nativeMessage(token, { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {
                    protocolVersion: '2026-01-26', appInfo: { name: 'Report', version: '1' },
                    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
                } });
                nativeMessage(token, { jsonrpc: '2.0', method: 'ui/notifications/initialized' });
            });
        }
        const fullscreenButton = () => getRoot()?.findAllByProps({ testID: 'native-mcp-fullscreen' })
            .find((node) => typeof node.type === 'string' && typeof node.props.onPress === 'function');
        const pressFullscreen = async () => {
            const button = fullscreenButton();
            if (!button) throw new Error('The active native presentation did not offer fullscreen');
            await act(() => { button.props.onPress(); });
        };
        const viewport = { measure: (publish: (rect: { x: number; y: number; width: number; height: number }) => void) =>
            publish({ x: 0, y: 30, width: 375, height: 600 }) };
        try {
            await act(async () => {
                root = renderer.create(<RetainedPresentationSlotsProvider>
                    <RetainedPresentationViewportContext.Provider value={viewport}>
                        <HostedHtmlMcpAppSurface title="Report" testID="native-mcp" fallback={null}
                            mcpApp={{ mountKey: 'example', html: '<b>Report</b>', csp: {}, input: { filter: 'mine' },
                                result: { content: [{ type: 'text', text: 'Ready' }] }, callTool }} />
                    </RetainedPresentationViewportContext.Provider>
                </RetainedPresentationSlotsProvider>, {
                    createNodeMock: (element) => element.props && typeof element.props === 'object'
                        && isPlaceholder(Reflect.get(element.props, 'testID'))
                        ? { measureInWindow: (publish: (x: number, y: number, width: number, height: number) => void) =>
                            publish(20, 120, 335, 280) }
                        : null,
                });
            });
            const placeholder = getRoot()?.findAll((node) => typeof node.type === 'string' && isPlaceholder(node.props.testID))[0];
            if (!placeholder) throw new Error('Expected the native retained frame placeholder');
            await act(() => { placeholder.props.onLayout({ nativeEvent: { layout: { x: 20, y: 120, width: 335, height: 280 } } }); });
            expect(fullscreenButton()).toBeUndefined();
            // The frame and its sandbox are two lazy modules; the document is registered after both.
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalled();
                expect(nativeViewMock).toHaveBeenCalled();
            });
            const inlineToken = nativeModuleMock.registerInlineDocument.mock.calls.at(-1)?.[0]?.token;
            expect(inlineToken).toBeTypeOf('string');
            expect(nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken).toBe(inlineToken);
            await initialize(inlineToken);
            await act(async () => nativeMessage(inlineToken, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'filter' } }));
            await pressFullscreen();
            await pressFullscreen();
            await act(async () => settleTool?.({ ok: true, result: { content: [] } }));
            const delivered = nativeModuleMock.postHostMessage.mock.calls.map((call) => JSON.parse(call[1]));
            expect(delivered.filter((message) => message.method === 'ui/notifications/host-context-changed')
                .map((message) => message.params.displayMode)).toEqual(['fullscreen', 'inline']);
            expect(delivered.filter((message) => message.method === 'ui/notifications/tool-result')).toHaveLength(1);
            expect(delivered).toContainEqual({ jsonrpc: '2.0', id: 2, result: { content: [] } });
            expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledOnce();
            expect(nativeModuleMock.unregisterInlineDocument).not.toHaveBeenCalled();
            expect(callTool).toHaveBeenCalledTimes(1);
            await act(async () => nativeMessage(inlineToken, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'filter' } }));
        } finally {
            await act(async () => root?.unmount());
        }
        expect(callTool.mock.calls[1]?.[2].aborted).toBe(true);
        await expect(callTool.mock.results[1]?.value).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('fails closed with the registrar capability result and retires the denied token', async () => {
        nativeModuleMock.registerInlineDocument.mockResolvedValueOnce({
            kind: 'unavailable',
            code: 'hosted_web_profile_isolation_unavailable',
            capability: 'MULTI_PROFILE',
        });
        const onUnavailable = vi.fn();
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedInlineDocumentFrame
                    title="Caller view"
                    bundle={artifactHtmlBundleFromBodyV1('<main>private</main>')}
                    allowedNavigationOrigins={[]}
                    onUnavailable={onUnavailable}
                    testID="hosted-inline-document-frame"
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        const token = nativeModuleMock.registerInlineDocument.mock.calls[0]?.[0]?.token;
        expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('hosted_web_profile_isolation_unavailable');
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledExactlyOnceWith(token);
        expect(nativeViewMock).not.toHaveBeenCalled();
    });

    it.each([
        { code: 'hosted_web_renderer_crashed', retryDocument: true },
        { code: 'hosted_web_profile_isolation_unavailable', retryDocument: false },
    ])('handles Retry after native inline HTML reports $code', async ({ code, retryDocument }) => {
        randomIds.values.push(
            '55555555-5555-4555-8555-555555555555',
            '66666666-6666-4666-8666-666666666666',
            '77777777-7777-4777-8777-777777777777',
            '88888888-8888-4888-8888-888888888888',
        );
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { loadPluginUiHostSupport } = await import('@/components/plugins/hostApi/loadPluginUiHostSupport');
        await loadPluginUiHostSupport();
        const mountLifetime = createPluginSurfaceMountLifetimeFixture();
        const onUnavailableRetry = vi.fn();
        const pane = <PluginHostedWebPane
            mountLifetime={mountLifetime}
            contributionId="hostedWeb:acme.preview:preview-web"
            projectedContribution={null}
            inlineDocument={artifactHtmlBundleFromBodyV1('<main>Installed plugin</main>')}
            surfaceContext={{
                pluginId: 'acme.preview',
                contributionId: 'preview-web',
                surfaceId: 'sessionSurface:acme.preview:preview-pane',
                placement: 'sessionPane',
                platform: 'ios',
                channel: 'internal',
                resourceScope: [],
                diagnostics: [],
            }}
            pluginUiProjection={EMPTY_PLUGIN_UI_PROJECTION}
            platform="ios"
            interactionEnabled
            onUnavailableRetry={onUnavailableRetry}
        />;
        const screen = await renderScreen(pane);
        try {
            const currentToken = () => nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken ?? '';
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(currentToken()).toMatch(/^hpa_[0-9a-f]{64}$/);
            });
            const failedFrame = nativeViewMock.mock.calls.at(-1)![0];
            const failedToken = failedFrame.inlineDocumentHandleToken;
            await act(async () => {
                failedFrame.onLoadError?.({ nativeEvent: { code } });
            });
            expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(failedToken);
            expect(Boolean(screen.findByTestId('plugin-hosted-web-unavailable'))).toBe(true);
            await screen.pressByTestIdAsync('plugin-hosted-web-unavailable-action');

            if (retryDocument) {
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(currentToken()).toMatch(/^hpa_[0-9a-f]{64}$/);
                    expect(currentToken()).not.toBe(failedToken);
                });
                expect(nativeModuleMock.registerInlineDocument.mock.calls.at(-1)?.[0].html).toContain('Installed plugin');
                expect(onUnavailableRetry).not.toHaveBeenCalled();
            } else {
                expect(onUnavailableRetry).toHaveBeenCalledOnce();
                expect(Boolean(screen.findByTestId('plugin-hosted-web-unavailable'))).toBe(true);
                expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledOnce();
            }
        } finally {
            await screen.unmount();
            mountLifetime.dispose();
        }
    });

    it('starts a page anew, without an error, when its process was lost while its tab was hidden', async () => {
        randomIds.values.push(
            '77777777-7777-4777-8777-777777777777',
            '88888888-8888-4888-8888-888888888888',
            '99999999-9999-4999-8999-999999999999',
            'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        );
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { loadPluginUiHostSupport } = await import('@/components/plugins/hostApi/loadPluginUiHostSupport');
        await loadPluginUiHostSupport();
        const mountLifetime = createPluginSurfaceMountLifetimeFixture();
        const inlineDocument = artifactHtmlBundleFromBodyV1('<main>Installed plugin</main>');
        const tab = (shown: boolean) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>
            <PluginHostedWebPane
                mountLifetime={mountLifetime}
                contributionId="hostedWeb:acme.preview:preview-web"
                projectedContribution={null}
                inlineDocument={inlineDocument}
                surfaceContext={{
                    pluginId: 'acme.preview',
                    contributionId: 'preview-web',
                    surfaceId: 'sessionSurface:acme.preview:preview-pane',
                    placement: 'sessionPane',
                    platform: 'ios',
                    channel: 'internal',
                    resourceScope: [],
                    diagnostics: [],
                }}
                pluginUiProjection={EMPTY_PLUGIN_UI_PROJECTION}
                platform="ios"
                interactionEnabled
            />
        </RetainedPanelSurface>;
        const screen = await renderScreen(tab(true));
        try {
            const currentFrame = () => nativeViewMock.mock.calls.at(-1)?.[0];
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(currentFrame()?.inlineDocumentHandleToken).toMatch(/^hpa_/);
            });
            const lost = currentFrame()!;
            await screen.update(tab(false));
            await act(async () => { lost.onLoadError?.({ nativeEvent: { code: 'hosted_web_renderer_crashed' } }); });
            expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(lost.inlineDocumentHandleToken);
            await screen.update(tab(true));
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledTimes(2);
                expect(currentFrame()?.inlineDocumentHandleToken).not.toBe(lost.inlineDocumentHandleToken);
            });
            expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
            expect(screen.findByTestId('plugin-hosted-web-frame-error')).toBeNull();
        } finally {
            await screen.unmount();
            mountLifetime.dispose();
        }
    });

    it('opens a fresh passive document frame when the person retries a failed preview', async () => {
        const { PluginPassiveDocumentFrame } = await import('../surfaces/PluginPassiveDocumentFrame');
        const screen = await renderScreen(<PluginPassiveDocumentFrame
            title="Preview"
            bundle={artifactHtmlBundleFromBodyV1('<main>Private preview</main>')}
        />);
        const currentFrame = () => nativeViewMock.mock.calls.at(-1)?.[0];
        try {
            await vi.waitFor(() => expect(currentFrame()?.testID).toBe('plugin-passive-document-frame'));
            const failed = currentFrame();
            const token = failed?.inlineDocumentHandleToken;
            expect(token).toMatch(/^hpa_/);
            await act(async () => {
                failed?.onLoadError?.({ nativeEvent: { code: 'hosted_web_artifact_load_failed' } });
            });
            expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(token);
            await screen.pressByTestIdAsync('plugin-passive-document-unavailable-action');
            await vi.waitFor(() => {
                expect(currentFrame()?.inlineDocumentHandleToken).toMatch(/^hpa_/);
                expect(currentFrame()?.inlineDocumentHandleToken).not.toBe(token);
            });
        } finally {
            await screen.unmount();
        }
    });

    it('synchronously retires the old inline token on replacement and the current token on unmount', async () => {
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');
        let root: renderer.ReactTestRenderer | null = null;
        const renderInline = (html: string) => (
            <HostedInlineDocumentFrame
                title="Caller view"
                bundle={artifactHtmlBundleFromBodyV1(html)}
                allowedNavigationOrigins={[]}
                testID="hosted-inline-document-frame"
            />
        );
        await act(async () => {
            root = renderer.create(renderInline('<main>G</main>'));
            await Promise.resolve();
            await Promise.resolve();
        });
        const tokenG = nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken;
        expect(tokenG).toBeTruthy();

        await act(async () => {
            root?.update(renderInline('<main>H</main>'));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(tokenG);
        const tokenH = nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken;
        expect(tokenH).toBeTruthy();
        expect(tokenH).not.toBe(tokenG);

        await act(() => {
            root?.unmount();
        });
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(tokenH);
    });

    it('retires the current inline token when its native frame reports a terminal error', async () => {
        const onUnavailable = vi.fn();
        const onLoadError = vi.fn();
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedInlineDocumentFrame
                    title="Caller view"
                    bundle={artifactHtmlBundleFromBodyV1('<main>private</main>')}
                    allowedNavigationOrigins={[]}
                    onLoadError={onLoadError}
                    onUnavailable={onUnavailable}
                    testID="hosted-inline-document-frame"
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        const token = nativeProps?.inlineDocumentHandleToken;
        expect(token).toMatch(/^hpa_[0-9a-f]{64}$/);
        const error = { nativeEvent: { code: 'hosted_web_renderer_crashed' } };

        await act(async () => {
            nativeProps?.onLoadError?.(error);
        });

        expect(onLoadError).toHaveBeenCalledExactlyOnceWith(error);
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledExactlyOnceWith(token);
        expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('native_inline_document_load_failed');
    });

    it('retires the current inline token when native blocks an unexpected main-frame navigation', async () => {
        const onUnavailable = vi.fn();
        const onBlockedNavigation = vi.fn();
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedInlineDocumentFrame
                    title="Caller view"
                    bundle={artifactHtmlBundleFromBodyV1('<main>private</main>')}
                    allowedNavigationOrigins={[]}
                    onBlockedNavigation={onBlockedNavigation}
                    onUnavailable={onUnavailable}
                    testID="hosted-inline-document-frame"
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        const token = nativeProps?.inlineDocumentHandleToken;
        expect(token).toMatch(/^hpa_[0-9a-f]{64}$/);
        const blocked = { nativeEvent: { url: 'https://undeclared.example.test/' } };

        await act(async () => {
            nativeProps?.onBlockedNavigation?.(blocked);
        });

        expect(onBlockedNavigation).toHaveBeenCalledExactlyOnceWith(blocked);
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledExactlyOnceWith(token);
        expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('native_inline_document_load_failed');
    });

    it('never mounts a stale inline registration that resolves after its generation was replaced', async () => {
        let resolveG: ((value: unknown) => void) | undefined;
        nativeModuleMock.registerInlineDocument
            .mockImplementationOnce(() => new Promise((resolve) => { resolveG = resolve; }))
            .mockResolvedValueOnce({ kind: 'registered' });
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');
        let root: renderer.ReactTestRenderer | null = null;
        const renderInline = (html: string) => (
            <HostedInlineDocumentFrame title="Caller view" bundle={artifactHtmlBundleFromBodyV1(html)} allowedNavigationOrigins={[]} testID="inline" />
        );
        await act(async () => {
            root = renderer.create(renderInline('<main>G</main>'));
        });
        const tokenG = nativeModuleMock.registerInlineDocument.mock.calls[0]?.[0]?.token as string;
        expect(tokenG).toMatch(/^hpa_[0-9a-f]{64}$/);
        await act(async () => {
            root?.update(renderInline('<main>H</main>'));
            await Promise.resolve();
            await Promise.resolve();
        });
        const tokenH = nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken;
        expect(tokenH).not.toBe(tokenG);

        await act(async () => {
            resolveG?.({ kind: 'registered' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(tokenG);
        expect(nativeViewMock.mock.calls.some(([props]) => (
            typeof props.inlineDocumentHandleToken === 'string'
            && props.inlineDocumentHandleToken === tokenG
        ))).toBe(false);
    });

    it('keeps a document page registered while its tab is hidden and withdraws it when the tab closes', async () => {
        const { HostedInlineDocumentFrame } = await import('./HostedArtifactFrame.native');
        const bundle = artifactHtmlBundleFromBodyV1('<main>Letter</main>');
        const tab = (shown: boolean) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>
            <HostedInlineDocumentFrame title="Letter" bundle={bundle} allowedNavigationOrigins={[]} testID="inline" />
        </RetainedPanelSurface>;
        const screen = await renderScreen(tab(true));
        const shownToken = () => nativeViewMock.mock.calls.at(-1)?.[0]?.inlineDocumentHandleToken;
        await vi.waitFor(() => expect(shownToken()).toMatch(/^hpa_/));
        const token = shownToken();
        await screen.update(tab(false));
        await screen.update(tab(true));
        expect(nativeModuleMock.unregisterInlineDocument).not.toHaveBeenCalled();
        expect(nativeModuleMock.registerInlineDocument).toHaveBeenCalledOnce();
        expect(shownToken()).toBe(token);
        await screen.unmount();
        expect(nativeModuleMock.unregisterInlineDocument).toHaveBeenCalledWith(token);
    });

    it('observes current native history and dispatches a go-back command through the Artifact module', async () => {
        const onHistoryStateChange = vi.fn();
        const { HostedArtifactFrame } = await import('./HostedArtifactFrame.native');

        await act(async () => {
            renderer.create(
                <HostedArtifactFrame
                    title="Preview"
                    artifactHandleToken="hpat_frame_token"
                    initialPathAndQuery="/"
                    allowedNavigationOrigins={[]}
                    {...({
                        navigationCommand: { commandId: 'guest-history-back-1', kind: 'goBack' },
                        onHistoryStateChange,
                    } as const)}
                    testID="hosted-artifact-frame"
                />,
            );
        });

        const nativeProps = nativeViewMock.mock.calls.at(-1)?.[0];
        expect(nativeProps).toBeDefined();
        if (!nativeProps) throw new Error('Native Artifact view did not receive props.');
        nativeProps.onHistoryStateChange?.({ nativeEvent: { canGoBack: true } });

        expect(onHistoryStateChange).toHaveBeenCalledExactlyOnceWith(true);
        expect(nativeModuleMock.goBack).toHaveBeenCalledExactlyOnceWith(expect.anything());
    });
});
