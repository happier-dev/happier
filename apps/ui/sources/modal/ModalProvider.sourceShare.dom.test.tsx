// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ShareSheetActions, ShareSheetModel } from '@/components/sharing/shareSheetTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const expo = vi.hoisted(() => ({ push: (_href: string) => {} }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/', router: { push: href => expo.push(String(href)) },
}).module);
installModalComponentCommonModuleMocks({ reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
} });
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const { Dimensions } = await import('react-native');
const { ModalProvider, useVisibleModalKind } = await import('./ModalProvider');
const { bindWorkspaceBrowserHistory, createWorkspaceBrowserTransport } = await import('@/components/appShell/workspace/workspaceBrowserTransport');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { CurrentRouteLocationProvider, readCurrentRouteLocation } = await import('@/components/appShell/workspace/currentRouteLocation');
const { resolvePressTriggerAnchor } = await import('@/components/ui/popover/resolvePointerMenuAnchor');
const { projectSourceRoute } = await import('@/components/projects/sources/projectSourceNavigation');
const { SHARE_SHEET_HOST } = await import('@/components/sharing/shareSheetHost');
const { presentShareSheet } = await import('@/components/sharing/presentShareSheet');
const { createProjectSourceShareAdapter } = await import('@/components/sharing/projects/projectSourceShareAdapter');
const { ShareSheet } = await import('@happier-dev/plugin-ui/components');

const noop = () => {};
const model: ShareSheetModel = {
    revision: 0, editable: true, stale: false, owner: null, grants: [],
    directory: { query: '', sections: [{ kind: 'account', title: 'People', status: 'idle',
        candidates: [], cursor: null, hasMore: false, loadingMore: false, resolveCandidates: async () => [] }] },
};
const actions: ShareSheetActions = {
    setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop,
    setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop,
};
const adapter = createProjectSourceShareAdapter();
const alpha = { id: 'alpha', name: 'Source Alpha' };
const beta = { id: 'beta', name: 'Source Beta' };

function SourceShare({ onClose }: CustomModalInjectedProps) {
    return <ShareSheet host={SHARE_SHEET_HOST} model={model} actions={actions} adapter={adapter}
        presentation="full" onRequestClose={onClose} testID="project-source-share-editor" />;
}

afterEach(() => { vi.restoreAllMocks(); });

it('restores the same Share for two Sources after opening Friends and focusing its search', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, fontScale: 1, scale: 1 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const size = { x: 20, y: 80, width: this.isConnected ? 80 : 0, height: this.isConnected ? 32 : 0 };
        return { ...size, top: size.y, left: size.x, right: size.x + size.width, bottom: size.y + size.height, toJSON: () => ({}) };
    });

    const originalHref = window.location.href;
    const originalState: unknown = window.history.state;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    let renderAddress = (_href: string) => {};
    let publishMirror = (_href: string) => {};
    let holdFriendsMirror = false;
    let holdBetaMirror = false;
    let traversed: (() => void) | undefined;
    let key = 0;
    let withdrawBeforeFriends = false;
    let setScenePresented = (_presented: boolean) => {};
    const browser = createWorkspaceBrowserTransport({
        history: window.history,
        getHref: () => window.location.pathname + window.location.search,
        createId: () => String(++key),
        accept: () => true,
        mirror: href => {
            renderAddress(href);
            if (!(holdFriendsMirror && href === '/friends') && !(holdBetaMirror && href === projectSourceRoute(beta.id))) publishMirror(href);
            if (href !== '/friends') setScenePresented(true);
            traversed?.();
        },
    });
    const unbind = bindWorkspaceBrowserHistory({ acceptPopState: browser.acceptPopState });
    const commitFriends = (href: string) => browser.commit(href, {
        tabId: 'friends', groupId: 'main', target: { kind: 'friends', params: {} },
    }, false, 1);
    expo.push = href => {
        if (withdrawBeforeFriends) setScenePresented(false);
        else commitFriends(href);
    };

    function HostedScreen() {
        const [presented, setPresented] = React.useState(true);
        setScenePresented = setPresented;
        return <PluginSurfaceFocusEligibilityProvider active={presented}>
            <ModalProvider><Screen /></ModalProvider>
        </PluginSurfaceFocusEligibilityProvider>;
    }

    function Screen() {
        const [href, setHref] = React.useState<string>(projectSourceRoute(alpha.id));
        const [mirror, setMirror] = React.useState(href);
        renderAddress = setHref;
        publishMirror = setMirror;
        const [search, setSearch] = React.useState(false);
        const source = href === projectSourceRoute(alpha.id) ? alpha : beta;
        const visible = useVisibleModalKind();
        return <CurrentRouteLocationProvider value={readCurrentRouteLocation(mirror, {})}>
            <output data-testid="visible-modal">{visible}</output>
            {href === '/friends' ? <>
                <button data-testid="search-people" onClick={() => {
                    setSearch(true);
                    setMirror(href);
                }}>Search people</button>
                {search ? <input aria-label="Friends search" autoFocus /> : null}
                <button data-testid="previous" onClick={() => browser.traverse!(-1)}>Previous</button>
            </> : <>
                <button data-testid="share-source" onClick={event => presentShareSheet({
                    component: SourceShare, props: {}, title: source.name, testID: 'project-source-share-modal',
                    anchor: resolvePressTriggerAnchor(event),
                })}>Share {source.name}</button>
                <button data-testid="select-beta" onClick={() => {
                    setSearch(false);
                    browser.enterHref(projectSourceRoute(beta.id), true, true);
                }}>Open {beta.name}</button>
            </>}
        </CurrentRouteLocationProvider>;
    }
    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const click = async (id: string) => {
        const control = await vi.waitFor(() => {
            const node = byId(id);
            expect(node).toBeInstanceOf(HTMLElement);
            return node!;
        });
        await act(async () => control.click());
    };
    const sourceName = () => byId('share-source')?.textContent;
    async function expectClosedAfterWithdrawal() {
        expect(byId('visible-modal')?.textContent).toBe('custom');
        expect(byId('project-source-share-modal')).toBeInstanceOf(HTMLElement);
        await act(async () => setScenePresented(false));
        expect(byId('visible-modal')?.textContent, 'closed without a departure').toBe('');
        await vi.waitFor(() => expect(byId('project-source-share-modal')).toBeNull());
        await act(async () => setScenePresented(true));
        expect(byId('visible-modal')?.textContent).toBe('');
        expect(byId('project-source-share-modal')).toBeNull();
    }
    async function openFriends(name: string) {
        await click('share-source');
        expect(byId('project-source-share-modal')?.textContent).toContain(name);
        await click('project-source-share-browse:account');
        await click('project-source-share-directory-empty-find-friends');
    }
    async function searchThenReturn(name: string) {
        await click('search-people');
        const search = document.querySelector<HTMLInputElement>('input[aria-label="Friends search"]')!;
        expect(document.activeElement).toBe(search);
        search.value = 'qa-no-recipient';
        expect(byId('visible-modal')?.textContent).toBe('');
        await act(async () => {
            const arrived = new Promise<void>(resolve => { traversed = resolve; });
            byId('previous')!.click();
            await arrived;
            traversed = undefined;
        });
        expect(sourceName()).toBe(`Share ${name}`);
        expect(byId('visible-modal')?.textContent, `restored Share for ${name}`).toBe('custom');
        expect(byId('project-source-share-modal')?.textContent).toContain(name);
        expect(byId('project-source-share-directory-empty-find-friends')).toBeInstanceOf(HTMLElement);
    }

    try {
        browser.enterHref(projectSourceRoute(alpha.id), true);
        await act(async () => root.render(<HostedScreen />));
        await click('share-source');
        await expectClosedAfterWithdrawal();
        await openFriends(alpha.name);
        expect(window.location.pathname).toBe('/friends');
        await searchThenReturn(alpha.name);
        await click('project-source-share-done');
        await vi.waitFor(() => expect(byId('project-source-share-modal')).toBeNull());
        // Both admitted destinations can render before the router projects their address.
        holdBetaMirror = true;
        await click('select-beta');
        expect(sourceName()).toBe(`Share ${beta.name}`);
        holdFriendsMirror = true;
        withdrawBeforeFriends = true;
        await openFriends(beta.name);
        // The layout can hide before the workspace publishes the destination.
        expect(window.location.pathname + window.location.search).toBe(projectSourceRoute(beta.id));
        await vi.waitFor(() => expect(byId('project-source-share-modal')).toBeNull());
        expect(byId('visible-modal')?.textContent, 'retained while Friends is opening').toBe('custom');
        await act(async () => { commitFriends('/friends'); });
        expect(window.location.pathname).toBe('/friends');
        holdBetaMirror = false;
        expect(byId('visible-modal')?.textContent).toBe('');
        await searchThenReturn(beta.name);
        await expectClosedAfterWithdrawal();
    } finally {
        await act(async () => root.unmount());
        unbind();
        window.history.replaceState(originalState, '', originalHref);
        container.remove();
    }
});
