/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

import { RightSidebarActionRail, RightSidebarActionRailView, type RightSidebarRailAction } from './RightSidebarActionRail';
import { PaneActionRailContext } from '@/components/appShell/panes/PaneActionRailContext';
import { focusNamedPaneRegion, paneRegionFocus } from '@/components/appShell/panes/paneRegionFocus';
import { RightSidebarIconTabBar } from './RightSidebarIconTabBar';
import { getRightSidebarBuiltinTab } from './rightSidebarTabRegistry';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

describe('right rail keyboard traversal', () => {
    it('focuses the real tab rail with its body collapsed, restores a visited control and reaches portalled More', async () => {
        const container = document.createElement('div');
        const title = document.createElement('div');
        document.body.append(container, title);
        const root = createRoot(container);
        const releaseBody = paneRegionFocus.register('right', () => ({ visible: false, containsFocus: false, focus: () => false }));
        const action = (id: string, active = false): RightSidebarRailAction => ({
            id, label: id, icon: 'folder', active, defaultPlacement: 'pinned', onPress: () => {},
        });
        const render = (selected: boolean, overflow = false, presented = true) => act(async () => root.render(
            <PluginSurfaceFocusEligibilityProvider active={presented}>
            <PaneActionRailContext.Provider value={{ visible: true, contentWidthPx: 1000, vacantMoreHost: title }}>
                <RightSidebarActionRail surfaceId="sessionRail" testIDPrefix="live" actions={[
                    action('first'), action('selected', selected),
                ].map(item => overflow ? { ...item, active: false, defaultPlacement: 'overflow' } : item)} />
                <RightSidebarActionRailView surfaceId="sessionRail" testIDPrefix="preview" actions={[action('preview', true)]}
                    preferences={{ orderedIds: [], placements: {} }} onCustomize={() => {}} />
                <button data-testid="outside">Outside</button>
            </PaneActionRailContext.Provider>
            </PluginSurfaceFocusEligibilityProvider>,
        ));
        const control = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        try {
            await render(false);
            expect(focusNamedPaneRegion('right')).toBe(false);
            expect(focusNamedPaneRegion('rightTabs')).toBe(true);
            expect(document.activeElement).toBe(control('live:first'));
            await render(true);
            await act(async () => {
                control('live:first').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
                control('outside').focus();
            });
            expect(focusNamedPaneRegion('rightTabs')).toBe(true);
            expect(document.activeElement).toBe(control('live:selected'));
            await render(false, true);
            expect(focusNamedPaneRegion('rightTabs')).toBe(true);
            expect(document.activeElement).toBe(title.querySelector('[data-testid="live:more"]'));
            await render(false, true, false);
            expect(focusNamedPaneRegion('rightTabs')).toBe(false);
        } finally {
            await act(async () => root.unmount());
            releaseBody();
            container.remove();
            title.remove();
        }
    });

    it('focuses the selected horizontal panel tab when the desktop has no action rail', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        function HorizontalTabs() {
            const [activeTabId, setActiveTabId] = React.useState('git');
            return <PaneActionRailContext.Provider value={{ visible: false, contentWidthPx: 1000 }}>
                <RightSidebarIconTabBar tabs={[getRightSidebarBuiltinTab('files'), getRightSidebarBuiltinTab('git')]}
                    activeTabId={activeTabId} onSelectTab={setActiveTabId} />
                <button data-testid="outside">Outside</button>
            </PaneActionRailContext.Provider>;
        }
        try {
            await act(async () => root.render(<HorizontalTabs />));
            expect(focusNamedPaneRegion('rightTabs')).toBe(true);
            expect(document.activeElement).toBe(container.querySelector('[data-testid="right-sidebar-tab:git"]'));
            await act(async () => {
                document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
                container.querySelector<HTMLElement>('[data-testid="outside"]')!.focus();
            });
            expect(focusNamedPaneRegion('rightTabs')).toBe(true);
            expect(document.activeElement).toBe(container.querySelector('[data-testid="right-sidebar-tab:files"]'));
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('restores the ordinary Tab stop when More moves to the title strip without remounting', async () => {
        const container = document.createElement('div');
        const title = document.createElement('div');
        document.body.append(container, title);
        const root = createRoot(container);
        const render = async (pinned: boolean) => act(async () => root.render(
            <PaneActionRailContext.Provider value={{ visible: true, contentWidthPx: 1000, vacantMoreHost: title }}>
                <RightSidebarActionRailView surfaceId="sessionRail" actions={[
                    { id: 'first', label: 'First', icon: 'folder', active: false, defaultPlacement: 'pinned', onPress: () => {} },
                    { id: 'second', label: 'Second', icon: 'folder', active: false, defaultPlacement: 'overflow', onPress: () => {} },
                ]} preferences={{ orderedIds: [], placements: { first: pinned ? 'pinned' : 'hidden' } }} onCustomize={() => {}} />
            </PaneActionRailContext.Provider>,
        ));
        try {
            await render(true);
            const more = container.querySelector<HTMLElement>('[data-testid="right-sidebar-action-rail:more"]')!;
            expect(more.tabIndex).toBe(-1);
            await render(false);
            expect(title.querySelector('[data-testid="right-sidebar-action-rail:more"]')).toBe(more);
            expect(more.tabIndex).toBe(0);
            await render(true);
            expect(container.querySelector('[data-testid="right-sidebar-action-rail:more"]')).toBe(more);
            expect(more.tabIndex).toBe(-1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            title.remove();
        }
    });
    it('skips disabled controls, reaches More, retains visited focus across updates and recovers withdrawn controls', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const onPress = vi.fn();
        const action = (id: string, rest: Partial<RightSidebarRailAction> = {}): RightSidebarRailAction => ({
            id, label: id, icon: 'folder', active: false, defaultPlacement: 'pinned', onPress, ...rest,
        });
        const initial = [action('first'), action('disabled', { disabled: true, disabledReason: 'Unavailable' }),
            action('selected', { active: true }), action('overflow', { defaultPlacement: 'overflow' })];
        const render = async (actions: readonly RightSidebarRailAction[]) => act(async () => root.render(
            <RightSidebarActionRailView surfaceId="sessionRail" actions={actions}
                preferences={{ orderedIds: [], placements: {} }} onCustomize={() => {}} />,
        ));
        const get = (id: string) => container.querySelector<HTMLElement>(`[data-testid="right-sidebar-action-rail:${id}"]`)!;
        const stops = () => Array.from(container.querySelectorAll<HTMLElement>('button,[role="button"]')).filter(node => node.tabIndex === 0);
        const key = async (value: string) => act(async () => {
            document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
        });
        try {
            await render(initial);
            expect(stops()).toEqual([get('selected')]);
            await act(async () => get('selected').focus());
            await key('ArrowUp');
            expect(document.activeElement).toBe(get('first'));
            await key('ArrowDown');
            expect(document.activeElement).toBe(get('selected'));
            await key('End');
            expect(document.activeElement).toBe(get('more'));
            expect(onPress).not.toHaveBeenCalled();
            await render(initial.map(item => ({ ...item, label: `${item.label} updated` })));
            expect(document.activeElement).toBe(get('more'));
            expect(stops()).toEqual([get('more')]);
            await key('Home');
            expect(document.activeElement).toBe(get('first'));
            await render(initial.filter(item => item.id !== 'first'));
            expect(stops()).toEqual([get('selected')]);
            await act(async () => get('selected').focus());
            await key(' ');
            await act(async () => {
                get('selected').dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
                if (get('selected').tagName === 'BUTTON') get('selected').click();
            });
            expect(onPress).toHaveBeenCalledOnce();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
