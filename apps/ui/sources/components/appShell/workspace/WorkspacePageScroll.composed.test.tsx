/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// This page fixture doesn't render Markdown; importing the vendor's web DOM integration stays cold.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown in the page scroll journey'); },
}));

installDisconnectedServerSocketBoundary();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { resolveCompactAppDestinations, hrefForDestinationRef } = await import('../destinations/compactAppDestinationCatalog');
const { DestinationInstanceHost } = await import('./DestinationInstanceHost');
const { createWorkspaceNavigationAdapter } = await import('./workspaceNavigationAdapter');
const { createWorkspaceState, reduceWorkspaceState } = await import('./workspaceState');
const { PaneHeaderScrollScope } = await import('../panes/paneHeaderScroll');
const { ItemList } = await import('@/components/ui/lists/ItemList');

const pageA = '/settings';
const pageB = '/settings/account';
const scrollId = 'workspace-page-scroller';
const viewport = { x: 0, y: 0, width: 800, height: 400 };
const catalog = resolveCompactAppDestinations({
    pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
});
let workspaceNumber = 0;
afterEach(standardCleanup);

async function renderWorkspace(retainPageOnRetarget = false) {
    const workspaceId = `workspace-${++workspaceNumber}`;
    let nextTab = 0;
    let state = createWorkspaceState({
        id: workspaceId, target: { kind: 'newTab', params: {} }, pinned: false, preview: true,
    });
    const adapter = createWorkspaceNavigationAdapter({
        getState: () => state,
        getCatalog: () => catalog,
        dispatch: action => { state = reduceWorkspaceState(state, action); },
        transport: { commit: () => {} },
        createId: () => `${workspaceId}-tab-${++nextTab}`,
        onChange: () => {},
    });
    const commits = vi.fn<React.ProfilerOnRenderCallback>();
    const mounts: HTMLDivElement[] = [];
    let contentHeight = 0;
    const tabId = () => state.groups[state.focusedGroupId].activeTabId;

    function renderDestination() {
        const id = tabId();
        const { target } = state.tabs[id];
        const pathname = hrefForDestinationRef(catalog, target)?.split(/[?#]/, 1)[0] ?? '';
        return <DestinationInstanceHost key={id} tabId={id} ref={target} pathname={pathname} focused visible>
            {pathname === pageA || pathname === pageB ? <PaneHeaderScrollScope key={retainPageOnRetarget ? undefined : pathname}>
                <React.Profiler id={pathname} onRender={commits}>
                    <ItemList testID={scrollId}>{pathname}</ItemList>
                </React.Profiler>
            </PaneHeaderScrollScope> : null}
        </DestinationInstanceHost>;
    }

    expect(adapter.openHref(pageA)).toBe(true);
    const screen = await renderScreen(renderDestination(), {
        createNodeMock(element) {
            if (element.type !== 'ScrollView' || element.props.testID !== scrollId) return null;
            // RNW owns the actual scroll offset and reports layout and scroll events to ItemList.
            const node = document.createElement('div');
            mounts.push(node);
            return {
                getScrollableNode: () => node,
                scrollTo: ({ y }: { y: number }) => {
                    node.scrollTop = Math.min(y, Math.max(0, contentHeight - viewport.height));
                },
            };
        },
    });
    const node = () => mounts[mounts.length - 1];
    const props = () => screen.findByTestId(scrollId)!.props;
    const content = async (height: number) => {
        contentHeight = height;
        await act(async () => props().onContentSizeChange(viewport.width, height));
    };
    const layout = async () => {
        await act(async () => props().onLayout({ nativeEvent: { layout: viewport } }));
    };
    const measure = async (height = 1600) => {
        await layout();
        await content(height);
    };
    const scroll = async (offset = node().scrollTop) => {
        node().scrollTop = offset;
        await act(async () => props().onScroll({ nativeEvent: {
            contentOffset: { x: 0, y: offset },
            contentSize: { width: viewport.width, height: contentHeight },
            layoutMeasurement: { width: viewport.width, height: viewport.height },
        } }));
    };
    const open = async (href: string) => {
        expect(adapter.openHref(href, { tabId: tabId() })).toBe(true);
        await screen.update(renderDestination());
    };
    const traverse = async (direction: -1 | 1) => {
        expect(direction === -1 ? adapter.canGoBack : adapter.canGoForward).toBe(true);
        adapter.step(direction);
        await screen.update(renderDestination());
    };
    const setParams = async (values: Readonly<Record<string, unknown>>) => {
        adapter.setParams(tabId(), values);
        await screen.update(renderDestination());
    };
    const close = async () => {
        adapter.closeTab(state.focusedGroupId, tabId());
        await screen.update(renderDestination());
    };
    return { node, commits, mounts, tabId, measure, content, layout, scroll, open, setParams,
        back: () => traverse(-1), forward: () => traverse(1), close };
}

describe('workspace page scroll continuity', () => {
    it('restores a page on Back and starts a fresh visit at the top without extra commits', async () => {
        const workspace = await renderWorkspace();
        const tab = workspace.tabId();
        await workspace.measure();
        expect(workspace.mounts).toHaveLength(1);
        expect(workspace.commits).toHaveBeenCalledTimes(1);
        expect(workspace.node().scrollTop).toBe(0);

        for (const offset of [40, 260, 600]) await workspace.scroll(offset);
        expect(workspace.commits).toHaveBeenCalledTimes(1);
        await workspace.open(pageB);
        expect(workspace.tabId()).toBe(tab);
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(0);
        await workspace.scroll(150);

        await workspace.back();
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(600);

        await workspace.open(pageB);
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(0);
    });

    it('updates the offset for retarget and Back when the page keeps the same scroll view', async () => {
        const workspace = await renderWorkspace(true);
        await workspace.measure();
        await workspace.scroll(600);
        await workspace.setParams({ section: 'general' });
        expect(workspace.node().scrollTop).toBe(600);

        await workspace.open(pageB);
        expect(workspace.mounts).toHaveLength(1);
        expect(workspace.node().scrollTop).toBe(0);
        await workspace.scroll(150);

        await workspace.back();
        expect(workspace.mounts).toHaveLength(1);
        expect(workspace.node().scrollTop).toBe(600);
    });

    it.each(['content grows', 'the person scrolls'] as const)('seeks after Back when %s', async (scenario) => {
        const workspace = await renderWorkspace();
        await workspace.measure();
        await workspace.scroll(600);
        await workspace.open(pageB);
        await workspace.back();

        await workspace.content(650);
        await workspace.layout();
        expect(workspace.node().scrollTop).toBe(250);
        // The scroll command itself produces a platform scroll event.
        await workspace.scroll();
        if (scenario === 'the person scrolls') {
            await act(async () => {
                workspace.node().dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
            });
            await workspace.scroll(130);
        }
        await workspace.content(1600);
        expect(workspace.node().scrollTop).toBe(scenario === 'content grows' ? 600 : 130);
    });

    it('forgets the closed tab even when Back brings back its original id', async () => {
        const workspace = await renderWorkspace();
        const tab = workspace.tabId();
        await workspace.measure();
        await workspace.scroll(600);
        await workspace.open(pageB);
        await workspace.measure();
        await workspace.scroll(150);
        await workspace.back();
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(600);
        await workspace.scroll();
        await workspace.forward();
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(150);
        await workspace.scroll();

        await workspace.close();
        expect(workspace.tabId()).not.toBe(tab);
        await workspace.back();
        expect(workspace.tabId()).toBe(tab);
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(0);

        await workspace.back();
        expect(workspace.tabId()).toBe(tab);
        await workspace.measure();
        expect(workspace.node().scrollTop).toBe(0);
    });
});
