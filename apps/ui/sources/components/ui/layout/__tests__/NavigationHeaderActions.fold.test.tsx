// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

const navigation = vi.hoisted(() => ({ setOptions: vi.fn() }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ navigation }).module);

const { useNavigationHeaderActions } = await import('../NavigationHeaderActions');
const { PageHeaderMenu, PageHeaderStateSwitch } = await import('../PageHeaderEntityParts');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { ToolbarButton } = await import('@/components/ui/buttons/ToolbarButton');
const { IconButton } = await import('@/components/ui/buttons/IconButton');
const { SectionActionButton } = await import('@/components/ui/lists/SectionActionButton');
const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
// The bar is a size scope around one row of controls; its children are that row's.
function barOf(header: React.ReactElement<{ children: React.ReactNode }>): React.ReactNode {
    const row = header.props.children as React.ReactElement<{ children: React.ReactNode }>;
    // The bar holds its primary, and its "⋯" with a page's trailing trigger, in fit slots: read the controls in order.
    return React.Children.toArray(row.props.children).flatMap(child => React.isValidElement(child)
        && typeof child.type === 'function' && child.type.name === 'HeaderFitSlot'
        ? React.Children.toArray((child.props as { children?: React.ReactNode }).children) : [child]);
}
const { Button: PluginButton, IconButton: PluginIconButton } = await import('../../../../../../../packages/plugin-ui/src/components/Button');
const { Action: PluginAction } = await import('../../../../../../../packages/plugin-ui/src/components/Action');
const { Row: PluginRow } = await import('../../../../../../../packages/plugin-ui/src/components/Layout');

it('folds a page\'s header operations into rows of the one phone menu, in their visible words, destructive last (DESIGN-15 R4, DESIGN-16 D7)', async () => {
    const pause = vi.fn();
    const stop = vi.fn();
    const runAgain = vi.fn();
    const remove = vi.fn();
    const actions = <View style={{ flexDirection: 'row' }}>
        <View><ToolbarButton testID="run-again" label="Run again" onPress={runAgain} /></View>
        <SectionActionButton testID="pause" title="Pause" accessibilityLabel="Pause at the next step" icon="pause-circle" onPress={pause} />
        <PluginButton testID="stop" title="Stop" variant="destructive" busy disabled onPress={stop} />
        <ToolbarButton testID="host-stop" label="Stop" destructive busy disabled onPress={vi.fn()} />
        <PluginButton testID="plugin-details" title="Plugin details" variant="secondary" onPress={vi.fn()} />
        <ItemRowActions title="More" compactThreshold={Number.POSITIVE_INFINITY} compactActionIds={[]} actions={[
            { id: 'delete', title: 'Delete history', icon: 'trash', destructive: true, onPress: remove },
            { id: 'details', title: 'Technical details', icon: 'info', selected: true, onPress: vi.fn() },
        ]} />
    </View>;
    function Publisher() {
        useNavigationHeaderActions({ enabled: true, primary: null, actions });
        return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<Publisher />));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const menu = React.Children.toArray(barOf(options.headerRight()))
            .find((child): child is React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>> => React.isValidElement(child) && child.type === PageHeaderMenu);
        expect(menu).toBeDefined();
        // No strip of buttons and no second ⋯ above the rows.
        expect(menu!.props.content).toBeUndefined();
        expect(menu!.props.actions.map(action => action.title)).toEqual([
            'Run again', 'Pause', 'Plugin details', 'Technical details', 'Stop', 'Stop', 'Delete history',
        ]);
        const stopRow = menu!.props.actions.find(action => action.title === 'Stop');
        // A neutral desktop Stop is still a destructive row in the menu.
        expect(stopRow).toMatchObject({ disabled: true, loading: true, destructive: true });
        expect(menu!.props.actions.find(action => action.id === 'host-stop')).toMatchObject({ disabled: true, loading: true, destructive: true });
        expect(menu!.props.actions.at(-1)).toMatchObject({ destructive: true });
        expect(menu!.props.actions.find(action => action.title === 'Technical details')).toMatchObject({ checked: true });
        await menu!.props.actions[1]!.onSelect();
        await menu!.props.actions[0]!.onSelect();
        expect(pause).toHaveBeenCalledTimes(1);
        expect(runAgain).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => root.unmount());
    }
});

it('stands a plugin page\'s Action controls as rows after the menu\'s own, and leaves a popover that holds one whole', async () => {
    const controller = { prepare: () => null, onSettled: () => {} };
    const Chooser = (_props: { children: React.ReactNode }) => null;
    const actions = <PluginRow gap="small">
        <>
            <PluginAction.Control action="queries/verify" variant="plain" title="Mark Verified" controller={controller} />
            <PluginButton title="New query" variant="plain" onPress={vi.fn()} />
            <PluginAction.Control action="queries/delete" variant="plain" title="Delete query" controller={controller} />
        </>
        <Chooser><PluginAction.Control action="queries/share" title="Share" controller={controller} /></Chooser>
    </PluginRow>;
    function Publisher() {
        useNavigationHeaderActions({ enabled: true, primary: null, actions });
        return null;
    }
    const titles = (node: React.ReactNode): string[] => React.Children.toArray(node).flatMap(child => {
        if (!React.isValidElement<{ title?: string; children?: React.ReactNode }>(child)) return [];
        return child.type === PluginAction.Control ? [child.props.title!] : titles(child.props.children);
    });
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(<Publisher />));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const menu = React.Children.toArray(barOf(options.headerRight()))
            .find((child): child is React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>> => React.isValidElement(child) && child.type === PageHeaderMenu)!;
        expect(menu.props.actions.map(action => action.title)).toEqual(['New query']);
        expect(titles(menu.props.rows)).toEqual(['Mark Verified', 'Delete query']);
        expect(titles(menu.props.content)).toEqual(['Share']);
    } finally {
        await act(async () => root.unmount());
    }
});

it('folds an icon-only page action into a row in the words of its accessible name (DESIGN-15 R4)', async () => {
    const add = vi.fn();
    const refresh = vi.fn();
    const actions = <View>
        <IconButton testID="add" iconName="plus" accessibilityLabel="New template" variant="plain" onPress={add} />
        <PluginIconButton testID="plugin-refresh" icon={<View />} accessibilityLabel="Refresh" onPress={refresh} />
    </View>;
    function Publisher() {
        useNavigationHeaderActions({ enabled: true, primary: null, actions });
        return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<Publisher />));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const menu = React.Children.toArray(barOf(options.headerRight()))
            .find((child): child is React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>> => React.isValidElement(child) && child.type === PageHeaderMenu);
        expect(menu!.props.content).toBeUndefined();
        expect(menu!.props.actions).toMatchObject([
            { testID: 'add', title: 'New template' },
            { testID: 'plugin-refresh', title: 'Refresh' },
        ]);
        await menu!.props.actions[1]!.onSelect();
        expect(refresh).toHaveBeenCalledOnce();
        await menu!.props.actions[0]!.onSelect();
        expect(add).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => root.unmount());
    }
});

it('keeps a page\'s own menu trigger at the bar\'s trailing edge, after the folded menu, never inside it', async () => {
    const trailing = <View testID="add-menu-trigger" />;
    const actions = <ToolbarButton testID="hide" label="Hide account emails and IDs" active={false} onPress={vi.fn()} />;
    function Publisher() {
        useNavigationHeaderActions({ enabled: true, primary: null, actions, trailing });
        return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<Publisher />));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const children = React.Children.toArray(barOf(options.headerRight())).filter(React.isValidElement);
        const menu = children.find((child): child is React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>> => child.type === PageHeaderMenu);
        expect(menu!.props.actions.map(action => action.title)).toEqual(['Hide account emails and IDs']);
        expect((children.at(-1) as React.ReactElement<{ testID?: string }>).props.testID).toBe('add-menu-trigger');
    } finally {
        await act(async () => root.unmount());
    }
});

it('keeps a page header\'s own list controls on the phone bar, and in the page where no bar shows the title', async () => {
    const { PageHeader, NavigationTitleChromeProvider } = await import('../PageHeader');
    const trailing = <View testID="add-menu-trigger" />;
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        navigation.setOptions.mockClear();
        await act(async () => root.render(<NavigationTitleChromeProvider showsTitle>
            <PageHeader title="Credentials" navigationTrailing={trailing} />
        </NavigationTitleChromeProvider>));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const children = React.Children.toArray(barOf(options.headerRight())).filter(React.isValidElement);
        // Nothing folds into a "…": the controls stay as they are at the bar's trailing edge.
        expect(children.some(child => child.type === PageHeaderMenu)).toBe(false);
        expect((children.at(-1) as React.ReactElement<{ testID?: string }>).props.testID).toBe('add-menu-trigger');
        expect(host.querySelector('[data-testid="add-menu-trigger"]')).toBeNull();

        await act(async () => root.render(<NavigationTitleChromeProvider showsTitle={false}>
            <PageHeader title="Credentials" navigationTrailing={trailing} />
        </NavigationTitleChromeProvider>));
        expect(host.querySelector('[data-testid="add-menu-trigger"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
    }
});

it('keeps an entity\'s one state switch visible on the bar and folds its labelled buttons into the one menu', async () => {
    const test = vi.fn();
    const remove = vi.fn();
    const actions = <View style={{ flexDirection: 'row' }}>
        <RoundButton testID="test" title="Test" disabled onPress={test} />
        <PageHeaderStateSwitch testID="enabled" label="Enabled" value={false} onValueChange={vi.fn()} />
        <PageHeaderMenu actions={[{ id: 'remove', title: 'Remove gateway', destructive: true, onSelect: remove }]} />
    </View>;
    function Publisher() {
        useNavigationHeaderActions({ enabled: true, primary: null, actions });
        return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<Publisher />));
        const options = navigation.setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement<{ children: React.ReactNode }> };
        const bar = React.Children.toArray(barOf(options.headerRight())).filter(React.isValidElement);
        const switchIndex = bar.findIndex(child => child.type === PageHeaderStateSwitch);
        const menuIndex = bar.findIndex(child => child.type === PageHeaderMenu);
        expect(switchIndex).toBeGreaterThanOrEqual(0);
        expect(switchIndex).toBeLessThan(menuIndex);
        const menu = bar[menuIndex] as React.ReactElement<React.ComponentProps<typeof PageHeaderMenu>>;
        expect(menu.props.content).toBeUndefined();
        expect(menu.props.actions.map(action => action.title)).toEqual(['Test', 'Remove gateway']);
        expect(menu.props.actions[0]).toMatchObject({ disabled: true });
    } finally {
        await act(async () => root.unmount());
    }
});
