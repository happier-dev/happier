import * as React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Text } from '@/components/ui/text/Text';
import { createNativePressEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { DefaultBackButton } from '@/components/navigation/Header';
import { normalizePluginUiSettingsPageBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { getSettingsStackScreenDefinitions, resolveSettingsRouteParentPathname, shouldShowSettingsParentBackButton, useSettingsParentBack } from './settingsRouteRegistry';

import {
    clearActiveUnsavedChangesGuard,
    setActiveUnsavedChangesGuard,
} from '@/utils/navigation/runGuardedNavigation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pathnameState = vi.hoisted(() => ({ value: '/settings' }));
const paramsState = vi.hoisted(() => ({
    category: undefined as string | undefined,
    path: undefined as string | undefined,
    settingsReturn: undefined as string | undefined,
    draftId: undefined as string | undefined,
    presetOnly: undefined as string | undefined,
    presetId: undefined as string | undefined,
    serverId: undefined as string | undefined,
}));
const historyState = vi.hoisted(() => ({ canGoBack: true }));
const backSpy = vi.hoisted(() => vi.fn());
const navigateSpy = vi.hoisted(() => vi.fn());
const dismissToSpy = vi.hoisted(() => vi.fn());

// Minimal, self-contained mocks so the registry module imports without the shared testkit.
vi.mock('expo-router', () => ({
    usePathname: () => pathnameState.value,
    useLocalSearchParams: () => paramsState,
    useRouter: () => ({ navigate: navigateSpy, dismissTo: dismissToSpy, back: backSpy, canGoBack: () => historyState.canGoBack }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const identity = (key: string): string => key;

afterEach(() => {
    pathnameState.value = '/settings';
    paramsState.category = undefined;
    paramsState.path = undefined;
    paramsState.settingsReturn = undefined;
    Object.assign(paramsState, { draftId: undefined, presetOnly: undefined, presetId: undefined, serverId: undefined });
    historyState.canGoBack = true;
    backSpy.mockReset();
    navigateSpy.mockReset();
    dismissToSpy.mockReset();
    clearActiveUnsavedChangesGuard();
});

describe('getSettingsStackScreenDefinitions', () => {
    it('removes the navigator header entirely in modal mode', async () => {
        const defs = getSettingsStackScreenDefinitions(identity, { isModalPresentation: true });

        for (const name of ['index', 'appearance', 'appearance/themes']) {
            const def = defs.find((d) => d.name === name);
            expect(def?.options.headerShown).toBe(false);
            expect(def?.options.headerTitle).toBeUndefined();
            expect(def?.options.headerLeft).toBeUndefined();
            expect(def?.options.headerRight).toBeUndefined();
        }
    });

    it('keeps a titled header with a back button in full-screen (phone) mode', async () => {
        const defs = getSettingsStackScreenDefinitions(identity);

        const appearance = defs.find((d) => d.name === 'appearance');
        expect(appearance?.options.headerShown).not.toBe(false);
        expect(appearance?.options.headerTitle).toBe('');
        expect(appearance?.options.headerLeft).toBeTypeOf('function');
        expect(appearance?.options.headerRight).toBeUndefined();

        // The index keeps its title but has no within-settings back button.
        const index = defs.find((d) => d.name === 'index');
        expect(index?.options.headerLeft).toBeUndefined();
    });

    it('keeps the current phone settings screen when header Back encounters dirty active work', async () => {
        pathnameState.value = '/settings/providers/new';
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({
            isDirtyRef: { current: true },
            requestDecision,
            tag: 'SettingsParentBackButton.test',
        });
        const definition = getSettingsStackScreenDefinitions(identity, { navigator: 'providers' })
            .find((candidate) => candidate.name === 'new');
        const headerLeft = definition?.options.headerLeft;
        expect(headerLeft).toBeTypeOf('function');

        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(React.createElement(
                headerLeft as React.ElementType,
                { tintColor: '#111111' },
            ));
        });
        const back = tree.root.findAll((node) => (
            node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function'
        ))[0];
        expect(back).toBeTruthy();

        await act(async () => {
            back.props.onPress();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(navigateSpy).not.toHaveBeenCalled();
        expect(dismissToSpy).not.toHaveBeenCalled();
    });
});

describe('settings header Back', () => {
    it('returns from a phone Create page to the Add ways', async () => {
        pathnameState.value = '/settings/machines/add';
        paramsState.path = 'create';
        const headerLeft = getSettingsStackScreenDefinitions(identity, { navigator: 'machines' })
            .find((candidate) => candidate.name === 'add')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => { tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' })); });
        try {
            const back = tree.root.findAll((node) => node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function')[0];
            await act(async () => { back.props.onPress(); });
            expect(dismissToSpy).toHaveBeenCalledWith('/settings/machines/add');
        } finally {
            await act(async () => { tree.unmount(); });
        }
    });

    it('names Presets, not Add a machine, over a saved preset being edited on a phone and returns to that preset', async () => {
        pathnameState.value = '/settings/machines/add/acme.compute%2Fvm';
        Object.assign(paramsState, { presetOnly: 'true', presetId: 'nightly', serverId: 'home-1' });
        const headerLeft = getSettingsStackScreenDefinitions(identity, { navigator: 'machines' })
            .find((candidate) => candidate.name === 'add/[provisioner]')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => { tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' })); });
        try {
            const back = tree.root.findAll((node) => node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function')[0];
            expect(back.props.label).toBe('machinePresets.title');
            await act(async () => { back.props.onPress(); });
            expect(dismissToSpy).toHaveBeenCalledWith('/settings/machines/presets/nightly?serverId=home-1');
        } finally {
            await act(async () => { tree.unmount(); });
        }
    });

    it('returns an Add subflow to its invoking composer through history', async () => {
        pathnameState.value = '/settings/machines/add';
        paramsState.draftId = 'original-composer';
        const headerLeft = getSettingsStackScreenDefinitions(identity, { navigator: 'machines' })
            .find((candidate) => candidate.name === 'add')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => { tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' })); });
        try {
            const back = tree.root.findAll((node) => node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function')[0];
            await act(async () => { back.props.onPress(); });
            expect(backSpy).toHaveBeenCalledOnce();
            expect(dismissToSpy).not.toHaveBeenCalled();
        } finally { await act(async () => { tree.unmount(); }); }
    });
    it.each([true, false])('returns to the invoking page for a repair open when history exists (%s)', async (canGoBack) => {
        pathnameState.value = '/settings/plugins/happier.scm.github/settings';
        paramsState.settingsReturn = '1';
        historyState.canGoBack = canGoBack;
        const headerLeft = getSettingsStackScreenDefinitions(identity)
            .find((candidate) => candidate.name === 'plugins/[pluginId]/[pageId]')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' }));
        });
        const back = tree.root.findAll((node) => (
            node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function'
        ))[0];
        await act(async () => { back.props.onPress(); });
        if (canGoBack) {
            expect(backSpy).toHaveBeenCalledOnce();
            expect(dismissToSpy).not.toHaveBeenCalled();
        } else {
            expect(backSpy).not.toHaveBeenCalled();
            expect(dismissToSpy).toHaveBeenCalledWith('/settings/plugins/happier.scm.github');
        }
        await act(async () => { tree.unmount(); });
    });

    it('leaves the focused Defaults category before leaving Defaults', async () => {
        pathnameState.value = '/settings/machines/defaults';
        paramsState.category = 'local';
        const headerLeft = getSettingsStackScreenDefinitions(identity, { navigator: 'machines' })
            .find((candidate) => candidate.name === 'defaults')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' }));
        });
        const back = tree.root.findAll((node) => (
            node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function'
        ))[0];
        await act(async () => { back.props.onPress(); });
        expect(dismissToSpy).toHaveBeenCalledWith('/settings/machines/defaults');
        expect(navigateSpy).not.toHaveBeenCalled();
        await act(async () => { tree.unmount(); });
    });

    it('returns to the parent screen already in the stack rather than stacking a new one', async () => {
        // Phone: Settings (with a search query) → a search result → header Back must land on that
        // same Settings screen, query and all, as browser Back does.
        pathnameState.value = '/settings/appearance';
        const headerLeft = getSettingsStackScreenDefinitions(identity)
            .find((candidate) => candidate.name === 'appearance')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' }));
        });
        const back = tree.root.findAll((node) => (
            node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function'
        ))[0];
        await act(async () => {
            back.props.onPress();
        });

        expect(dismissToSpy).toHaveBeenCalledWith('/settings');
        expect(navigateSpy).not.toHaveBeenCalled();
    });
});

describe('a page that heads itself on a phone', () => {
    async function renderBackLabels(pathname: string, name: string): Promise<{ title: unknown; labels: string[] }> {
        pathnameState.value = pathname;
        const definition = getSettingsStackScreenDefinitions(identity).find((candidate) => candidate.name === name);
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(React.createElement(definition?.options.headerLeft as React.ElementType, { tintColor: '#111111' }));
        });
        const labels = tree.root.findAllByType(Text).flatMap((node) => node.props.children as string);
        await act(async () => { tree.unmount(); });
        return { title: definition?.options.headerTitle, labels };
    }

    it('leaves the bar untitled and names the parent beside Back, so its large title is the only title', async () => {
        const skills = await renderBackLabels('/settings/skills', 'skills');
        expect(skills.title).toBe('');
        expect(skills.labels).toEqual(['settings.title']);
    });

    it('lets the Machines index head itself, as its lab does: Back names Settings over the page title', async () => {
        const machines = await renderBackLabels('/settings/machines', 'machines');
        expect(machines.title).toBe('');
        expect(machines.labels).toEqual(['settings.title']);
    });

    // One rule for every subpage (owner 11-05): the bar names the parent, the page names itself.
    it.each([
        ['/settings/appearance', 'appearance', 'settings.title'],
        ['/settings/features', 'features', 'settings.title'],
        ['/settings/account/security', 'account/security', 'settings.account'],
    ])('names the parent in the bar and leaves %s to name itself', async (pathname, name, parent) => {
        const page = await renderBackLabels(pathname, name);
        expect(page.title).toBe('');
        expect(page.labels).toEqual([parent]);
    });

    // One Back on a phone (NATIVE-SWEEP L8): iPhone's bar stands the app's Back as its own item, without the
    // glass background UIKit otherwise shares across bar items, and it is the same Back the other bars draw.
    it('stands the same Back in the iPhone bar without a shared glass background', async () => {
        pathnameState.value = '/settings/appearance';
        const definition = getSettingsStackScreenDefinitions(identity).find((candidate) => candidate.name === 'appearance');
        const items = definition?.options.unstable_headerLeftItems?.({ tintColor: '#111111', canGoBack: true }) ?? [];
        expect(items).toHaveLength(1);
        const item = items[0]!;
        expect(item.type).toBe('custom');
        if (item.type !== 'custom') return;
        expect(item.hidesSharedBackground).toBe(true);
        let tree!: ReactTestRenderer;
        await act(async () => { tree = create(item.element); });
        try {
            expect(tree.root.findAllByType(DefaultBackButton)).toHaveLength(1);
            expect(tree.root.findAllByType(Text).flatMap((node) => node.props.children as string)).toEqual(['settings.title']);
        } finally { await act(async () => { tree.unmount(); }); }
    });

    // Owner 11-10: the hub is a main screen; its own title row heads it, and its pages' Back still names it.
    it('draws no bar above the Settings hub, which keeps its title for the pages it opens', async () => {
        const hub = getSettingsStackScreenDefinitions(identity).find((candidate) => candidate.name === 'index');
        expect(hub?.options.headerShown).toBe(false);
        expect(hub?.options.headerTitle).toBe('settings.title');
    });
});

describe('shouldShowSettingsParentBackButton', () => {
    const show = (pathname: string, hideOnTopLevel: boolean) => {
        const parentPathname = resolveSettingsRouteParentPathname(pathname);
        return shouldShowSettingsParentBackButton({ parentPathname, topLevel: parentPathname === '/settings', hideOnTopLevel });
    };

    it('never shows on the settings index (no parent)', async () => {
        expect(show('/settings', true)).toBe(false);
        expect(show('/settings', false)).toBe(false);
    });

    it('hides top-level categories in modal mode but keeps them in full-screen mode', async () => {
        expect(show('/settings/appearance', true)).toBe(false);
        expect(show('/settings/appearance', false)).toBe(true);
    });

    it('always shows on deeper sub-screens (the rail does not list them)', async () => {
        expect(show('/settings/appearance/themes', true)).toBe(true);
        expect(show('/settings/connected-services/abc', true)).toBe(true);
    });
});

describe('a plugin Settings page reached without history', () => {
    // The admitted Settings projection: one page the plugin stands among the hub's pages (Settings → Channels), one
    // under its own group below Plugins.
    function settingsPage(pluginId: string, pageId: string, group: unknown) {
        const binding = normalizePluginUiSettingsPageBindingV1({ pluginId, pageId, rendererId: `${pageId}-renderer` });
        if (!binding) throw new Error('settings page fixture needs a registry-normalized binding');
        return {
            id: `settingsPage:${pluginId}:${pageId}`, pluginId, contributionKind: 'settingsPage' as const, descriptorId: pageId,
            page: { id: { pluginId, localId: pageId }, group, title: pageId === 'channels' ? 'Channels' : 'Routing' },
            binding, renderer: { kind: 'declarative' as const },
            availability: { state: 'available' as const, reason: 'available' as const, diagnostics: [] },
        };
    }
    const projection: PluginUiProjectionModel = {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        settingsGroupsById: { 'settingsGroup:acme.channels:routing': {
            id: 'settingsGroup:acme.channels:routing', pluginId: 'acme.channels', contributionKind: 'settingsGroup',
            group: { id: { pluginId: 'acme.channels', localId: 'routing' }, title: 'Routing' },
        } },
        settingsPagesById: Object.fromEntries([
            settingsPage('acme.channels', 'channels', { kind: 'host', id: 'sessionsBehavior' }),
            settingsPage('acme.channels', 'routing', { kind: 'plugin', id: { pluginId: 'acme.channels', localId: 'routing' } }),
        ].map((entry) => [entry.id, entry])),
    };

    it('shows Back in the wide rail when Channels Settings was opened from a conversation', async () => {
        pathnameState.value = '/settings/plugins/acme.channels/channels';
        paramsState.settingsReturn = '1';
        function WideRailBack() {
            const parent = useSettingsParentBack('channels-settings-test');
            return shouldShowSettingsParentBackButton({ ...parent, hideOnTopLevel: true })
                ? <Text onPress={parent.goToParent}>Back</Text>
                : null;
        }
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(
                <AppShellPluginUiProjectionValueProvider value={{
                    pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
                    machineId: null, serverId: null, platform: 'web', accountLifetime: null,
                    reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
                }}>
                    <WideRailBack />
                </AppShellPluginUiProjectionValueProvider>,
            );
        });
        try {
            const onPress = tree.root.findAllByType(Text)[0]?.props.onPress;
            if (!onPress) throw new Error('Back did not expose a press handler');
            await act(async () => { onPress(createNativePressEvent({ locationX: 0, locationY: 0 })); });
            expect(backSpy).toHaveBeenCalledOnce();
            expect(dismissToSpy).not.toHaveBeenCalled();
        } finally { await act(async () => { tree.unmount(); }); }
    });

    async function pressBack(pathname: string): Promise<string[]> {
        pathnameState.value = pathname;
        historyState.canGoBack = false;
        const headerLeft = getSettingsStackScreenDefinitions(identity)
            .find((candidate) => candidate.name === 'plugins/[pluginId]/[pageId]')?.options.headerLeft;
        let tree!: ReactTestRenderer;
        await act(async () => {
            tree = create(
                <AppShellPluginUiProjectionValueProvider value={{
                    pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
                    machineId: null, serverId: null, platform: 'web', accountLifetime: null,
                    reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
                }}>
                    {React.createElement(headerLeft as React.ElementType, { tintColor: '#111111' })}
                </AppShellPluginUiProjectionValueProvider>,
            );
        });
        try {
            const labels = tree.root.findAllByType(Text).flatMap((node) => node.props.children as string);
            const back = tree.root.findAll((node) => node.props?.accessibilityLabel === 'common.back' && typeof node.props?.onPress === 'function')[0];
            await act(async () => { back!.props.onPress(); });
            return labels;
        } finally { await act(async () => { tree.unmount(); }); }
    }

    it('names Settings and returns there when the Settings tree stands the page among the hub pages', async () => {
        expect(await pressBack('/settings/plugins/acme.channels/channels')).toEqual(['settings.title']);
        expect(dismissToSpy).toHaveBeenCalledWith('/settings');
    });

    it('keeps the plugin details as the parent of a page under its plugin\'s own group', async () => {
        expect(await pressBack('/settings/plugins/acme.channels/routing')).toEqual(['settingsPlugins.detailTitle']);
        expect(dismissToSpy).toHaveBeenCalledWith('/settings/plugins/acme.channels');
    });
});
