// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { createCommittedFiberRenderCounter } from '@/dev/testkit/performance/committedFiberCounts';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';

installDisconnectedServerSocketBoundary();

// The browser list runtime is the boundary under test, so react-native resolves to react-native-web.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { SessionsListViewWithFilterController } = await import('./SessionsList');
const { useSessionListViewFilterController } = await import('./search/useSessionListViewFilterController');
const { SESSION_LIST_SURFACE_OWNER_SIDEBAR } = await import('./surface/sessionListSurfaceOwnership');
const { SessionListHeaderItemWithFacts, SessionListSessionRowWithFacts } = await import('./sessionListRowFacts');
const { SessionRowLayoutBody } = await import('./row/SessionRowLayoutBody');
const { CollectionShellColumnScope } = await import('@/components/ui/lists/collection/CollectionList');
const { RetainedActivity } = await import('@/components/ui/presentation/RetainedActivity');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');

type ListFiber = {
    memoizedProps: Record<string, unknown> | null; child: ListFiber | null; sibling: ListFiber | null;
};

/** The virtualized list's published row inputs, read from the committed tree (an untyped instrumentation boundary). */
function readPublishedListInputs(container: Element) {
    const key = Object.keys(container).find(name => name.startsWith('__reactContainer$'));
    const root = (container as unknown as Record<string, { stateNode: { current: ListFiber } }>)[key!]!.stateNode.current;
    const stack: (ListFiber | null)[] = [root];
    while (stack.length) {
        const fiber = stack.pop();
        if (!fiber) continue;
        const props = fiber.memoizedProps;
        if (props && 'extraData' in props && 'renderItem' in props && Array.isArray(props.data)) {
            return { nodes: props.data as readonly unknown[], extraData: props.extraData as Record<string, unknown> };
        }
        stack.push(fiber.sibling, fiber.child);
    }
    throw new Error('Expected the mounted Session list');
}

/**
 * jsdom has no layout. Give the list a viewport and each row a height so the real virtualized
 * list mounts its window, and report each observed box once, as a browser's first layout does.
 */
function installBoxModel(): () => void {
    const heightOf = (element: Element) => {
        const { overflowY } = window.getComputedStyle(element);
        return overflowY === 'auto' || overflowY === 'scroll' ? 540 : 24;
    };
    const rectOf = (element: Element) => ({ x: 0, y: 0, top: 0, left: 0, width: 368, right: 368, height: heightOf(element), bottom: heightOf(element), toJSON: () => ({}) });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rectOf(this); });
    const geometry = { offsetHeight: heightOf, clientHeight: heightOf, offsetWidth: () => 368, clientWidth: () => 368 };
    for (const [name, read] of Object.entries(geometry)) {
        Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return read(this); } });
    }
    class FirstLayoutResizeObserver {
        private readonly callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) { this.callback = callback; }
        observe(target: Element) {
            queueMicrotask(() => {
                if (!target.isConnected) return;
                this.callback([{ target, contentRect: rectOf(target) } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
            });
        }
        unobserve() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FirstLayoutResizeObserver);
    return () => {
        for (const name of Object.keys(geometry)) Reflect.deleteProperty(HTMLElement.prototype, name);
    };
}

function Column() {
    const filterController = useSessionListViewFilterController('active');
    return <SessionsListViewWithFilterController corpusStorage="active" filterController={filterController}
        pathname="/" surfaceOwnership={{ ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR, interactive: true }} />;
}

it('reveals the retained Sessions column without redrawing a Session row when no Session changed', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    const restoreBoxModel = installBoxModel();
    vi.stubGlobal('__DEV__', true);
    vi.stubGlobal('self', globalThis);
    await initializeRealAppRuntimeForTests();
    await prepareSessionDraftPersistenceStorage();
    const accountId = 'u1';
    const serverUrl = 'https://column-reveal.test';
    const features = createRootLayoutFeaturesResponse({ features: {
        sessions: { enabled: true, filteredListing: { enabled: true } },
        workflows: { enabled: false }, automations: { enabled: false },
        social: { friends: { enabled: false } },
        encryption: { plaintextStorage: { enabled: true } },
    } });
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: 'viewer-template' }));
    const now = Date.now();
    const records = Array.from({ length: 13 }, (_, index) => ({
        ...createPlainSessionCurrentProjectionRecordFixture({ id: `column-${index}`, createdAt: now - index * 1000,
            updatedAt: now - index * 1000, activeAt: now - index * 1000, archivedAt: null,
            metadata: { path: `/repo/project-${index % 3}`, host: 'host', name: `Session ${index}` } }),
        viewer,
    }));
    const page = { sessions: records, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false };
    const listReads: string[] = [];
    const account = await restoreServerAccountForTest({
        serverUrl, accountId, configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === '/v2/sessions/read-batch') return null;
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({
                ...features, features: { ...features.features, sessions: { ...features.features.sessions,
                    filteredListing: { enabled: true, membershipSelectorVersion: 1 } } },
            });
            if (pathname === '/v1/account/profile') return Response.json({ id: accountId });
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (pathname === '/v2/sessions/query') { listReads.push('query'); return Response.json(page); }
            if (pathname === '/v2/sessions') { listReads.push('ordinary'); return Response.json({ ...page, observationCursor: 1 }); }
            // My work's other kinds are known and empty, so neither draws a line of its own.
            if (pathname === '/v1/reviews/list') return Response.json({ items: [], cursor: null });
            if (pathname === '/v1/discussions') return Response.json({ discussions: [], nextCursor: null });
            return createEmptyAccountBootstrapHttpResponse(pathname, init);
        },
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const counter = createCommittedFiberRenderCounter();
    const render = (shown: boolean) => act(async () => root.render(
        <React.Profiler id="sessions-column" onRender={() => counter.onCommit(container)}>
            <div style={{ display: 'flex', width: 368, height: 540, flexDirection: 'column' }}>
                <InjectedAuthProvider credentials={account.credentials}>
                    <InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
                        {/* As the shell does while another destination's column shows. */}
                        <RetainedActivity visible={shown}>
                            <CollectionShellColumnScope><Column /></CollectionShellColumnScope>
                        </RetainedActivity>
                    </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider>
                </InjectedAuthProvider>
            </div>
        </React.Profiler>,
    ));
    const settle = async () => {
        for (let turn = 0; turn < 30; turn += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    };
    try {
        await render(true);
        await settle();
        // The loaded query corpus is drawn: every Session row of the window is mounted.
        expect(container.querySelectorAll('[data-testid^="session-list-item-session:"]')).toHaveLength(records.length);
        expect(listReads).toContain('query');
        const before = readPublishedListInputs(container);
        const readsBeforeHide = [...listReads];

        await render(false);
        await settle();
        counter.start();
        await render(true);
        await settle();
        counter.stop();

        const after = readPublishedListInputs(container);
        const counts = counter.read();
        expect({
            changedRowFacts: Object.keys(after.extraData).filter(name => after.extraData[name] !== before.extraData[name]),
            changedNodes: after.nodes.filter((node, index) => node !== before.nodes[index]).length,
            nodeCount: after.nodes.length,
            rowRenders: counts.rendersFor(SessionListSessionRowWithFacts),
            rowBodyRenders: counts.rendersFor(SessionRowLayoutBody),
            headerRenders: counts.rendersFor(SessionListHeaderItemWithFacts),
        }).toEqual({ changedRowFacts: [], changedNodes: 0, nodeCount: before.nodes.length, rowRenders: 0, rowBodyRenders: 0, headerRenders: 0 });
        expect(container.querySelectorAll('[data-testid^="session-list-item-session:"]')).toHaveLength(records.length);
        // The settled corpus is adopted again; an unchanged Home is not read a second time.
        expect(listReads).toEqual(readsBeforeHide);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await account.dispose();
        storage.setState(storage.getInitialState(), true);
        restoreBoxModel();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
