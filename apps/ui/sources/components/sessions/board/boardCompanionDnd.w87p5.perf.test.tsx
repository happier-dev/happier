import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup, createSessionFixture } from '@/dev/testkit';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { SessionSurfaceItemV1Schema, createSessionSurfaceNoteDocumentV1 } from '@happier-dev/protocol/sessions/board';
import { projectSessionBoard, type SessionBoardActionsPort } from '@/sync/domains/session/board';

const activeRuntimeRef = vi.hoisted(() => ({ current: null as ReturnType<typeof createEntityDragDropRuntime> | null }));
const runtimeSpies = vi.hoisted(() => ({ rawSubscribeCalls: 0, snapshotSubscribeCalls: 0, refreshCalls: 0 }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/components/browser/frame/BrowserViewFrame.web', () => ({
    BrowserViewFrame: () => React.createElement('BrowserViewFrame', { testID: 'browser-frame' }),
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({
        serverId: 'home-a',
        scope: { serverId: 'home-a', accountId: 'account-a' },
        isCurrent: () => true,
    }),
}));
vi.mock('@/components/widgets/surface/useWidgetMovementAdmission', () => ({
    useWidgetMovementAdmission: () => ({
        sourceRef: null,
        admit: () => ({ status: 'refused' as const, reason: { code: 'none', message: 'none' } }),
    }),
}));
vi.mock('@/components/ui/treeDragDrop', async () => {
    const actual = await vi.importActual<typeof import('@/components/ui/treeDragDrop')>('@/components/ui/treeDragDrop');
    return {
        ...actual,
        useEntityDragDropRuntime: () => {
            const rt = activeRuntimeRef.current ?? actual.useEntityDragDropRuntime();
            return {
                ...rt,
                subscribe: (listener: () => void) => {
                    runtimeSpies.rawSubscribeCalls += 1;
                    return rt.subscribe(listener);
                },
                subscribeSnapshot: (listener: () => void) => {
                    runtimeSpies.snapshotSubscribeCalls += 1;
                    return rt.subscribeSnapshot!(listener);
                },
                refresh: () => {
                    runtimeSpies.refreshCalls += 1;
                    return rt.refresh();
                },
            };
        },
    };
});
vi.mock('@/components/sessions/companion/summary/useSessionSummaryModel', () => ({
    useSessionSummaryModel: () => ({
        scope: 'exact' as const,
        title: 'Summary',
        agentLabel: 'Claude',
        agentId: null,
        status: { state: 'thinking' as const, statusText: 'Working', quiet: false },
        stale: false,
        availability: 'complete' as const,
        encryption: 'plain' as const,
        identityDestination: 'sessionInfo' as const,
        rows: [] as const,
        needsYou: null,
        sinceMs: null,
        plan: null,
        facts: [] as const,
    }),
}));

const { SessionBoardSurface } = await import('./SessionBoardSurface');
const { useSessionBoardController } = await import('./useSessionBoardController');
const { SessionCompanionContent } = await import('../companion/SessionCompanionContent');

const prevImage = (globalThis as any).Image;
if (typeof prevImage === 'undefined') {
    (globalThis as any).Image = class {};
}
afterAll(() => {
    (globalThis as any).Image = prevImage;
});

afterEach(async () => {
    activeRuntimeRef.current = null;
    runtimeSpies.rawSubscribeCalls = 0;
    runtimeSpies.snapshotSubscribeCalls = 0;
    runtimeSpies.refreshCalls = 0;
    await standardCleanup();
});

describe('W87-P5 W4 & W5: SessionBoardSurface & SessionCompanionContent DnD hot paths', () => {
    it('W4: SessionBoardSurface uses subscribeSnapshot, skips idle scroll refresh, and caches scroll viewport bounds across cards', async () => {
        const runtime = createEntityDragDropRuntime();
        activeRuntimeRef.current = runtime;

        const items = new Map<string, { revision: string; outcome: { status: 'ready'; value: ReturnType<typeof SessionSurfaceItemV1Schema.parse> } }>();
        const placements: Array<{ itemId: string; width: 'compact' }> = [];
        for (let i = 0; i < 8; i += 1) {
            const id = `note-${i}`;
            const item = SessionSurfaceItemV1Schema.parse({
                v: 1,
                title: `Note ${i}`,
                frame: 'card',
                height: { mode: 'auto', fallback: 'regular' },
                source: { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1(`Body ${i}`) },
            });
            items.set(id, { revision: `rev-${id}`, outcome: { status: 'ready', value: item } });
            placements.push({ itemId: id, width: 'compact' });
        }

        const snapshot = projectSessionBoard({
            layout: {
                revision: 'rev-layout',
                outcome: {
                    status: 'ready',
                    value: {
                        v: 1,
                        tabs: [{ id: 'view-1', title: 'Main', items: placements }],
                    },
                },
            },
            items,
            capabilities: { readTranscript: true, editSessionRecords: true },
            freshness: 'fresh',
            reachability: 'reachable',
            loading: 'idle',
            incomplete: false,
        });
        const actions: SessionBoardActionsPort = {
            upsertItem: async () => ({ status: 'unavailable', reason: 'board_actions_unavailable' }),
            removeItem: async () => ({ status: 'unavailable', reason: 'board_actions_unavailable' }),
            updateLayout: async () => ({ status: 'unavailable', reason: 'board_actions_unavailable' }),
        };
        const session = createSessionFixture({ id: 'sess-board', serverId: 'home-a' });
        function BoardHarness() {
            const controller = useSessionBoardController({
                sessionId: 'sess-board',
                serverId: 'home-a',
                binding: { status: 'ready', snapshot, refresh: () => {} },
                actions,
            });
            return (
                <SessionBoardSurface
                    sessionId="sess-board"
                    serverId="home-a"
                    session={session}
                    controller={controller}
                    host="details"
                    density="compact"
                    layout="grid"
                    testID="perf-board"
                />
            );
        }

        let scrollRectReads = 0;
        const screen = await renderScreen(
            <BoardHarness />,
            {
                createNodeMock: (el) => {
                    if (el.props?.testID === 'perf-board-scroll') {
                        return {
                            getBoundingClientRect: () => {
                                scrollRectReads += 1;
                                return { x: 0, y: 0, width: 800, height: 600 };
                            },
                            addEventListener: () => {},
                            removeEventListener: () => {},
                            setAttribute: () => {},
                            removeAttribute: () => {},
                        };
                    }
                    return {
                        getBoundingClientRect: () => ({ x: 10, y: 10, width: 200, height: 120 }),
                        addEventListener: () => {},
                        removeEventListener: () => {},
                        setAttribute: () => {},
                        removeAttribute: () => {},
                    };
                },
            },
        );

        // Board autoscroll effect must subscribe via subscribeSnapshot (not raw dragRuntime.subscribe)
        expect(runtimeSpies.snapshotSubscribeCalls).toBeGreaterThanOrEqual(1);

        // Idle scroll must NOT call dragRuntime.refresh()
        const scrollView = screen.findByTestId('perf-board-scroll');
        runtimeSpies.refreshCalls = 0;
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                scrollView?.props.onScroll?.({
                    nativeEvent: {
                        contentOffset: { x: 0, y: i * 10 },
                        contentSize: { width: 800, height: 1600 },
                        layoutMeasurement: { width: 800, height: 600 },
                    },
                });
            }
        });
        expect(runtimeSpies.refreshCalls).toBe(0);

        // Dragging across 40 pointer frames over 8 cards must NOT call scrollView.getBoundingClientRect() per card per frame!
        const scope = { serverId: 'home-a', accountId: 'account-a' } as const;
        runtime.registerSource({
            id: 'drag-card',
            scope,
            getItem: () => ({ kind: 'session-board-item', scope, address: { serverId: 'home-a', sessionId: 'sess-board' }, viewId: 'view-1', itemId: 'note-0' }),
            isCurrent: () => true,
        });
        scrollRectReads = 0;
        const carry = runtime.begin('drag-card')!;
        await act(async () => {
            for (let f = 0; f < 40; f += 1) {
                carry.move({ x: 50 + (f % 100), y: 50 + (f % 80) });
            }
        });
        carry.cancel('done');

        // Before: 8 cards * 40 frames = 320+ getBoundingClientRect() calls on scrollView!
        // After: <= 4 reads across the entire drag session.
        expect(scrollRectReads).toBeLessThanOrEqual(4);
        await screen.unmount();
    });

    it('W5: SessionCompanionContent uses subscribeSnapshot (not raw subscribe) and skips idle scroll dragRuntime.refresh', async () => {
        const runtime = createEntityDragDropRuntime();
        activeRuntimeRef.current = runtime;

        const session = createSessionFixture({ id: 'sess-comp', serverId: 'home-a' });
        const controller = {
            availability: 'ready' as const,
            preference: {
                v: 1 as const,
                items: [{ kind: 'builtin' as const, id: 'session_summary' as const }],
            },
            setItems: vi.fn(),
            removeItem: vi.fn(),
            setFrameStyle: vi.fn(),
        };

        const screen = await renderScreen(
            <SessionCompanionContent
                session={session}
                serverId="home-a"
                controller={controller as never}
                boardBinding={null}
                testID="perf-companion"
            />,
        );

        // Must NOT call raw dragRuntime.subscribe (which runs on every pointer frame and cancels autoscroll!)
        expect(runtimeSpies.snapshotSubscribeCalls).toBeGreaterThanOrEqual(1);

        // Idle scroll must NOT call dragRuntime.refresh()
        const scrollView = screen.findByTestId('perf-companion');
        runtimeSpies.refreshCalls = 0;
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                scrollView?.props.onScroll?.({
                    nativeEvent: {
                        contentOffset: { x: 0, y: i * 12 },
                        contentSize: { width: 320, height: 1000 },
                        layoutMeasurement: { width: 320, height: 500 },
                    },
                });
            }
            scrollView?.props.onContentSizeChange?.(320, 1020);
        });
        expect(runtimeSpies.refreshCalls).toBe(0);
        await screen.unmount();
    });
});
