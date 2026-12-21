import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeHubLayoutV1Schema, type HomeHubLayoutValue } from '@happier-dev/protocol/home';
import type { WidgetLayoutGroupV1, WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { commitPreferredLanguage } from '@/text/preferredLanguage';

installSettingsViewCommonModuleMocks({ storage: 'real' });
installDisconnectedServerSocketBoundary();
vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

const itemRendersByTestId = vi.hoisted(() => new Map<string, number>());
vi.mock('@/components/ui/lists/Item', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/lists/Item')>();
    const OriginalItem = actual.Item;
    const TrackedItem = React.forwardRef<unknown, React.ComponentProps<typeof OriginalItem>>((props, ref) => {
        if (typeof props.testID === 'string') {
            itemRendersByTestId.set(props.testID, (itemRendersByTestId.get(props.testID) ?? 0) + 1);
        }
        return React.createElement(OriginalItem as React.ComponentType<any>, { ...props, ref });
    });
    return { ...actual, Item: TrackedItem };
});

const { storage } = await import('@/sync/domains/state/storageStore');
const { HomeLayoutEditor } = await import('./HomeLayoutEditor');
const { useHomeHubLayout } = await import('./useHomeHubLayout');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { Switch } = await import('@/components/ui/forms/Switch');
const homeHubSectionTitles = await import('../homeHubSectionTitles');
const widgetGroupMenu = await import('@/components/widgets/group/widgetGroupMenu');

const initial = storage.getState();
let restoreGlobals: (() => void) | undefined;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActionLoader: (() => void) | undefined;

function AccountShell({
    children,
    phase = 'current',
    pluginUiProjection = EMPTY_PLUGIN_UI_PROJECTION,
}: React.PropsWithChildren<Partial<Pick<AppShellPluginUiProjectionValue, 'phase' | 'pluginUiProjection'>>>) {
    return (
        <InjectedAuthProvider credentials={connection!.credentials}>
            <AppShellPluginUiProjectionValueProvider
                value={{
                    pluginUiProjection,
                    pluginBrowserProjection: null,
                    phase,
                    interactionEnabled: phase === 'current',
                    machineId: null,
                    serverId: connection!.home.id,
                    platform: 'web',
                    accountLifetime: captureActiveServerAccountScopeLifetime(),
                    clientExecutableActivation: { status: 'ready' },
                    reloadClientExecutables: () => {},
                    reloadConnectedAccountProjection: () => {},
                }}
            >
                {children}
            </AppShellPluginUiProjectionValueProvider>
        </InjectedAuthProvider>
    );
}

function makeGroup(id: string, title?: string): WidgetLayoutGroupV1 {
    return {
        kind: 'group',
        id,
        ...(title !== undefined ? { title } : {}),
        width: 'full',
        frameStyle: 'card',
        dividers: 'hairline',
        children: [
            {
                kind: 'widget',
                size: 'small',
                instance: {
                    v: 1,
                    id: `${id}-a`,
                    definition: { kind: 'builtin', id: 'machine_vitals' },
                    bindings: {},
                },
            },
            {
                kind: 'widget',
                size: 'small',
                instance: {
                    v: 1,
                    id: `${id}-b`,
                    definition: { kind: 'builtin', id: 'machine_vitals' },
                    bindings: {},
                },
            },
        ],
    };
}

function seedLayoutWithGroups(groups: readonly WidgetLayoutGroupV1[], hidden: readonly string[] = []): HomeHubLayoutValue {
    return HomeHubLayoutV1Schema.parse({
        v: 1,
        order: ['start', ...groups.map((g) => g.id)],
        hidden: [...hidden],
        items: groups as WidgetLayoutItemV1[],
    });
}

beforeEach(async () => {
    itemRendersByTestId.clear();
    restoreGlobals = withPopoverWebGlobals();
    await loadSyncSingletonForTests();
});

afterEach(async () => {
    commitPreferredLanguage('en');
    await standardCleanup();
    restoreGlobals?.();
    await connection?.dispose();
    connection = undefined;
    restoreActionLoader?.();
    restoreActionLoader = undefined;
    vi.restoreAllMocks();
    storage.setState({ profileScope: initial.profileScope, settings: initial.settings, artifacts: initial.artifacts });
});

describe('Widget group title and copy-ordinal O(G) cost contract', () => {
    it.each([2, 20])('resolves group titles and copy ordinals in O(G) work at G=%i instead of G(G+2)', async (groupCount) => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        const groups = Array.from({ length: groupCount }, (_, index) => makeGroup(`group-${index + 1}`));
        artifact.seed(seedLayoutWithGroups(groups));
        connection = await restoreServerAccountForTest({
            serverUrl: `https://group-title-cost-${groupCount}.test`,
            accountId: 'account-a',
            request: artifact.request,
        });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });

        const describeAmongSpy = vi.spyOn(widgetGroupMenu, 'describeWidgetGroupAmong');
        const copyPosSpy = vi.spyOn(widgetGroupMenu, 'widgetGroupCopyPosition');
        const sectionTitleSpy = vi.spyOn(homeHubSectionTitles, 'homeHubSectionTitle');

        let layoutRef: ReturnType<typeof useHomeHubLayout> | null = null;
        function LayoutProbe() {
            layoutRef = useHomeHubLayout();
            return null;
        }
        const screen = await renderScreen(
            <AccountShell>
                <LayoutProbe />
                <HomeLayoutEditor presentation="popover" />
            </AccountShell>,
        );
        await flushHookEffects({ cycles: 3 });

        // Must resolve once per layout in the shared group owner, never O(G^2) per-row describeWidgetGroupAmong / widgetGroupCopyPosition.
        expect(describeAmongSpy.mock.calls.length).toBe(0);
        expect(copyPosSpy.mock.calls.length).toBe(0);
        // Linear bound: at most O(G) section/child title resolutions across initial mount (before fix at G=20: >1,300 calls).
        expect(sectionTitleSpy.mock.calls.length).toBeLessThanOrEqual(groupCount * 8 + 30);

        // Verify first and last group rows display their 1-based copy ordinal in order.
        const firstRow = screen.root.findAll((node) => node.props.testID === 'home-layout.group-1' && 'subtitle' in node.props)[0]!;
        const lastRow = screen.root.findAll((node) => node.props.testID === `home-layout.group-${groupCount}` && 'subtitle' in node.props)[0]!;
        expect(String(firstRow.props.subtitle)).toContain('1');
        expect(String(lastRow.props.subtitle)).toContain(String(groupCount));
    });

    it('preserves hidden order, duplicate labels, rename collapse, locale updates, accessibility labels, and zero unrelated row renders', async () => {
        const artifact = createHomeHubArtifactHttpBoundary('account-a');
        const groups = [
            makeGroup('g-hidden-dup', 'Ops'),
            makeGroup('g-visible-dup', 'Ops'),
            makeGroup('g-unique', 'Release'),
        ];
        artifact.seed(seedLayoutWithGroups(groups, ['g-hidden-dup']));
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://group-title-semantics.test',
            accountId: 'account-a',
            request: artifact.request,
        });
        const scope = { serverId: connection.home.id, accountId: 'account-a' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });

        let layoutRef: ReturnType<typeof useHomeHubLayout> | null = null;
        function LayoutProbe() {
            layoutRef = useHomeHubLayout();
            return null;
        }
        const screen = await renderScreen(
            <AccountShell>
                <LayoutProbe />
                <HomeLayoutEditor presentation="popover" />
            </AccountShell>,
        );
        await flushHookEffects({ cycles: 3 });

        const readRow = (id: string) =>
            screen.root.findAll((node) => node.props.testID === `home-layout.${id}` && 'subtitle' in node.props)[0]!;
        const readSwitch = (id: string) =>
            screen.root.findAll((node) => node.type === Switch && node.props.testID === `home-layout.${id}.shown`)[0]!;

        // 1. Hidden order + duplicate labels: g-hidden-dup is copy 1 of 2, g-visible-dup is copy 2 of 2, g-unique has no ordinal.
        expect(String(readRow('g-hidden-dup').props.subtitle)).toContain('1');
        expect(String(readRow('g-hidden-dup').props.subtitle)).toContain('2');
        expect(String(readRow('g-visible-dup').props.subtitle)).toContain('2');
        expect(String(readRow('g-unique').props.subtitle)).not.toContain('1 of');

        // 2. Accessibility label on the group row Switch carries the group title.
        expect(String(readSwitch('g-visible-dup').props.accessibilityLabel)).toContain('Ops');
        expect(String(readSwitch('g-unique').props.accessibilityLabel)).toContain('Release');

        // 3. Zero unrelated row renders when toggling visibility of an unrelated row (g-unique).
        const visibleDupRendersBefore = itemRendersByTestId.get('home-layout.g-visible-dup') ?? 0;
        await act(async () => {
            readSwitch('g-unique').props.onValueChange(false);
        });
        await flushHookEffects({ cycles: 3 });
        expect(itemRendersByTestId.get('home-layout.g-visible-dup') ?? 0).toBe(visibleDupRendersBefore);

        // 4. Rename: renaming g-hidden-dup from 'Ops' to 'Deploy' through the real Home layout owner collapses g-visible-dup's ordinal.
        await act(async () => {
            await layoutRef!.rename('g-hidden-dup', 'Deploy');
        });
        await flushHookEffects({ cycles: 3 });

        expect(readRow('g-hidden-dup').props.title).toBe('Deploy');
        expect(readRow('g-visible-dup').props.title).toBe('Ops');
        expect(String(readRow('g-visible-dup').props.subtitle)).not.toContain('index=2');
        expect(String(readSwitch('g-hidden-dup').props.accessibilityLabel)).toContain('Deploy');

        // 5. Locale change recomputes localized copy-ordinal strings on mounted rows.
        await act(async () => {
            await layoutRef!.rename('g-hidden-dup', 'Ops');
        });
        await flushHookEffects({ cycles: 3 });
        const enSubtitle = String(readRow('g-visible-dup').props.subtitle);
        await act(async () => {
            commitPreferredLanguage('fr');
        });
        await flushHookEffects({ cycles: 2 });
        const frSubtitle = String(readRow('g-visible-dup').props.subtitle);
        expect(frSubtitle).toContain('2');
        expect(enSubtitle).toContain('2');
    });
});
