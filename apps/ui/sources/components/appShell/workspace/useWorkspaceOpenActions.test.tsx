import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPluginPagePlacementFixture } from '@/dev/testkit/fixtures/pluginPageProjectionFixture';
import { resolvePluginPages } from '@/components/plugins/pages/pluginPages';
import { createWorkspaceNavigationAdapter } from './workspaceNavigationAdapter';
import { createWorkspaceState } from './workspaceState';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { resolveCompactAppDestinations, resolveDestinationRefFromHref } from '../destinations/compactAppDestinationCatalog';

const frontDoorExecute = vi.hoisted(() => vi.fn(async () => ({ ok: true as const, result: {} })));

// Native host acquisition is the real external boundary; role selection and the menu stay real.
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => ({
    activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' },
}) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
// The front-door executor crosses into the native Action effect; the row/menu and request construction stay real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => frontDoorExecute,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

import { readBrowserAppWindowRecord } from '@/desktop/window/appWindowBoot';
import { resolveWorkspaceOpenModeFromPointer, useWorkspaceOpenActions } from './useWorkspaceOpenActions';

afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); frontDoorExecute.mockClear(); });

describe('workspace Session window menu', () => {
    it('offers the native Session presentation through the shared row builder and keeps phone tabs ordinary', async () => {
        vi.stubGlobal('isTauri', true);
        const state = createWorkspaceState({ id: 'session', target: { kind: 'session', params: { id: 's1' } }, pinned: false, preview: false });
        const value = {
            active: true, state, canGoBack: false, canGoForward: false, desktopPresentation: { serverId: 'home', accountId: 'account' },
            catalog: resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } }),
            openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        function Probe(props: { href: string; present?: () => void }) {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions(props.href, undefined,
                props.present ? { presentationAction: { item: { id: 'surface.presentation', title: 'Presentation', icon: <></> },
                    onSelect: props.present } } : undefined) });
        }
        const screen = await renderScreen(<WorkspaceNavigationProvider value={value}><Probe href="/session/s1?serverId=home" /></WorkspaceNavigationProvider>);
        await vi.waitFor(() => { expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id)).toContain('workspace.open.window'); });
        await screen.update(<WorkspaceNavigationProvider value={{ ...value, phone: {
            catalog: [], onTab: true, openHref: () => false, activateTab: () => {}, closeTab: () => {},
        } }}><Probe href="/session/s1?serverId=home" /></WorkspaceNavigationProvider>);
        expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id)).toEqual(['workspace.open.newTab']);
        await screen.update(<WorkspaceNavigationProvider value={value}><Probe href="/settings" /></WorkspaceNavigationProvider>);
        expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id)).toContain('workspace.open.window');
        let presentations = 0;
        await screen.update(<WorkspaceNavigationProvider value={value}><Probe href="/session/s1?serverId=home" present={() => { presentations += 1; }} /></WorkspaceNavigationProvider>);
        const actions = screen.root.findByType('menu-probe').props.actions;
        expect(actions.items.map((item: { id: string }) => item.id)).toContain('surface.presentation');
        expect(actions.select('surface.presentation')).toBe(true);
        expect(presentations).toBe(1);
    });

    it('offers the shared window action for an addressed pane without recreating its route', async () => {
        vi.stubGlobal('isTauri', true);
        function Probe() {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions(null, undefined, {
                windowTarget: { kind: 'paneTab', serverId: 'home', accountId: 'account', layoutId: 'main', scopeId: 'scope', tabKey: 'file:app.ts' },
            }) });
        }
        const screen = await renderScreen(<Probe />);
        await vi.waitFor(() => {
            expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id))
                .toEqual(['workspace.open.window']);
        });
    });

    it('keeps the Session window presentation available in the legacy shell', async () => {
        vi.stubGlobal('isTauri', true);
        function Probe() {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions('/session/s1?serverId=home') });
        }
        const screen = await renderScreen(<Probe />);
        await vi.waitFor(() => {
            expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id))
                .toEqual(['workspace.open.window']);
        });
    });

    it('can move an existing workspace tab whose destination currently has no href', async () => {
        vi.stubGlobal('isTauri', true);
        const state = createWorkspaceState({ id: 'retained', target: { kind: 'session', params: { id: 's1' } }, pinned: false, preview: false });
        const workspace = {
            active: true, state, canGoBack: false, canGoForward: false,
            desktopPresentation: { serverId: 'home', accountId: 'account', layoutId: 'main' },
            openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        function Probe() {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions(null, undefined, { sourceTabId: 'retained' }) });
        }
        const screen = await renderScreen(<WorkspaceNavigationProvider value={workspace}><Probe /></WorkspaceNavigationProvider>);
        await vi.waitFor(() => {
            expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id))
                .toEqual(['workspace.open.window']);
        });
    });

    it('keeps ordinary existing-tab moves while sending an addressed Back route through the native window Action', async () => {
        vi.stubGlobal('isTauri', true);
        const state = createWorkspaceState({ id: 'retained', target: { kind: 'settings', params: { pageId: 'usage' } }, pinned: false, preview: false });
        const workspace = {
            active: true, state, canGoBack: false, canGoForward: false,
            desktopPresentation: { serverId: 'home', accountId: 'account', layoutId: 'main' },
            catalog: resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } }),
            openHref: () => false, findOpenHref: () => ({ tabId: 'retained', groupId: 'group:1' }),
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        function Probe(props: { backHref?: string }) {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions('/settings/usage', undefined,
                props.backHref === undefined ? undefined : { backHref: props.backHref }) });
        }
        const render = (backHref?: string) => <WorkspaceNavigationProvider value={workspace}><Probe {...(backHref === undefined ? {} : { backHref })} /></WorkspaceNavigationProvider>;
        const screen = await renderScreen(render());
        await vi.waitFor(() => expect(screen.root.findByType('menu-probe').props.actions.items.map((item: { id: string }) => item.id))
            .toContain('workspace.open.window'));
        expect(screen.root.findByType('menu-probe').props.actions.select('workspace.open.window')).toBe(true);
        await vi.waitFor(() => expect(frontDoorExecute).toHaveBeenCalledOnce());
        expect(frontDoorExecute).toHaveBeenLastCalledWith('desktop.windows.open', { target: {
            kind: 'workspaceTab', serverId: 'home', accountId: 'account', layoutId: 'main', tabId: 'retained',
        } }, expect.objectContaining({ surface: 'ui' }));
        frontDoorExecute.mockClear();

        await screen.update(render('/settings'));
        expect(screen.root.findByType('menu-probe').props.actions.select('workspace.open.window')).toBe(true);
        await vi.waitFor(() => expect(frontDoorExecute).toHaveBeenCalledOnce());
        expect(frontDoorExecute).toHaveBeenLastCalledWith('desktop.windows.open', { target: {
            kind: 'destination', serverId: 'home', accountId: 'account', layoutId: 'main', href: '/settings/usage', backHref: '/settings',
        } }, expect.objectContaining({ surface: 'ui' }));
    });

    it('opens the addressed Workbench table in a browser window while its database root is already open', async () => {
        const openPopup = vi.fn<(href: string) => void>();
        const popupWindow = { open: openPopup, location: { href: '' } };
        vi.stubGlobal('window', popupWindow);
        const catalog = resolveCompactAppDestinations({
            builtins: { externalSessions: false, inbox: true, workflows: false, friends: false },
            pages: resolvePluginPages({ target: { kind: 'app' }, placements: [createPluginPagePlacementFixture({
                pluginId: 'happier.database', localId: 'database-workbench', title: 'Database Workbench', targetKind: 'app',
            })] }),
        });
        const rootSubPath = '~run-on/home/machine/install/target/selector';
        const tableSubPath = `${rootSubPath}/data/public/orders`;
        const rootHref = `/plugins/happier.database/database-workbench/${rootSubPath}`;
        const tableHref = `/plugins/happier.database/database-workbench/${tableSubPath}`;
        const rootTarget = resolveDestinationRefFromHref(catalog, rootHref)!;
        const state = createWorkspaceState({ id: 'database-root', target: rootTarget, pinned: false, preview: false });
        const adapter = createWorkspaceNavigationAdapter({
            getState: () => state, getCatalog: () => catalog, dispatch: () => {}, transport: { commit: () => {} },
            createId: () => 'new-tab', onChange: () => {},
        });
        expect(adapter.findOpenHref(tableHref)?.tabId).toBe('database-root');
        const workspace = {
            active: true, state, catalog, canGoBack: false, canGoForward: false,
            desktopPresentation: { serverId: 'home', accountId: 'account', layoutId: 'main' },
            openHref: adapter.openHref, findOpenHref: adapter.findOpenHref,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        function Probe({ addressed }: { addressed: boolean }) {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions(tableHref, undefined,
                addressed ? { backHref: rootHref } : undefined) });
        }
        const render = (addressed: boolean) => <WorkspaceNavigationProvider value={workspace}><Probe addressed={addressed} /></WorkspaceNavigationProvider>;
        const screen = await renderScreen(render(false));
        const openAndReadPopup = () => {
            openPopup.mockClear();
            expect(screen.root.findByType('menu-probe').props.actions.select('workspace.open.window')).toBe(true);
            expect(openPopup).toHaveBeenCalledOnce();
            popupWindow.location.href = new URL(openPopup.mock.calls[0]![0], 'https://happier.example').href;
            return readBrowserAppWindowRecord();
        };
        expect(openAndReadPopup()?.selectedAddress).toEqual({ kind: 'destination', target: rootTarget });

        await screen.update(render(true));
        expect(openAndReadPopup()).toMatchObject({
            homeId: 'home', accountId: 'account',
            selectedAddress: { kind: 'destination', target: { kind: rootTarget.kind, params: { subPath: tableSubPath } } },
        });
    });

    it('opens a browser Details tab synchronously without changing the source workspace', async () => {
        const openPopup = vi.fn();
        vi.stubGlobal('window', { open: openPopup });
        const onOpened = vi.fn();
        function Probe() {
            return React.createElement('menu-probe', { actions: useWorkspaceOpenActions(null, onOpened, {
                windowTarget: { kind: 'paneTab', serverId: 'home', accountId: 'account', layoutId: 'main',
                    scopeId: 'scope', tabKey: 'file: src/hello + world.ts ' },
            }) });
        }
        const screen = await renderScreen(<Probe />);
        const actions = screen.root.findByType('menu-probe').props.actions;
        expect(actions.items.map((item: { id: string }) => item.id)).toContain('workspace.open.window');
        expect(actions.select('workspace.open.window')).toBe(true);
        expect(openPopup).toHaveBeenCalledOnce();
        expect(onOpened).not.toHaveBeenCalled();
        const [href, target, features] = openPopup.mock.calls[0]!;
        const popup = new URL(href, 'https://happier.example');
        expect(popup.origin).toBe('https://happier.example');
        expect(popup.pathname).toBe('/desktop/window');
        expect(popup.searchParams.get('serverId')).toBe('home');
        expect(popup.searchParams.get('accountId')).toBe('account');
        vi.stubGlobal('window', { location: { href: popup.href } });
        expect(readBrowserAppWindowRecord()?.selectedAddress).toMatchObject({
            kind: 'paneTab', layoutId: 'main', scopeId: 'scope', tabKey: 'file: src/hello + world.ts ',
        });
        expect(target).toBe('_blank');
        expect(features.split(',')).toEqual(expect.arrayContaining(['popup', 'noopener']));
    });
});

describe('workspace row pointer intent', () => {
    it('keeps Alt, middle, and platform command clicks as intentional tabs', () => {
        vi.stubGlobal('navigator', { platform: 'MacIntel' });
        expect(resolveWorkspaceOpenModeFromPointer({ altKey: true })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ nativeEvent: { altKey: true } })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ button: 1 })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ metaKey: true })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ nativeEvent: { metaKey: true } })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ ctrlKey: true })).toBeNull();
        vi.stubGlobal('navigator', { platform: 'Win32' });
        expect(resolveWorkspaceOpenModeFromPointer({ ctrlKey: true })).toBe('newTab');
        expect(resolveWorkspaceOpenModeFromPointer({ metaKey: true })).toBeNull();
        expect(resolveWorkspaceOpenModeFromPointer({ button: 2, ctrlKey: true })).toBeNull();
        expect(resolveWorkspaceOpenModeFromPointer({ button: 0 })).toBeNull();
        vi.unstubAllGlobals();
    });
});
