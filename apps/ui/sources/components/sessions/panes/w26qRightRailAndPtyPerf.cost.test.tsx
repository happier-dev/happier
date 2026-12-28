import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildLocalServiceInventoryState, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import type { TranscriptNavigationEntry } from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';
import type { EmbeddedTerminalRendererHandle } from '@/components/terminal/embedded/embeddedTerminalRendererHandle';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const rowRenderCounts = vi.hoisted(() => ({
    outlineById: new Map<string, number>(),
    servicePlacementById: new Map<string, number>(),
}));

installNavigationCommonModuleMocks({
    storage: async (importOriginal) => await importOriginal(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            FlatList: ({ data, renderItem, keyExtractor, ...rest }: any) => React.createElement(
                'FlatList',
                { ...rest, data },
                (data ?? []).map((item: any, index: number) => React.createElement(
                    React.Fragment,
                    { key: keyExtractor ? keyExtractor(item, index) : String(index) },
                    renderItem?.({ item, index }),
                )),
            ),
        });
    },
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => true);
});
vi.mock('@/components/sessions/transcript/navigation/TranscriptNavigationTurnFactsStrip', () => ({
    TranscriptNavigationTurnFactsStrip: React.memo((props: { testID?: string }) => {
        const id = props.testID ?? 'unknown';
        rowRenderCounts.outlineById.set(id, (rowRenderCounts.outlineById.get(id) ?? 0) + 1);
        return React.createElement('View', { testID: props.testID });
    }),
}));

const { TranscriptNavigationEntryList } = await import('@/components/sessions/transcript/navigation/TranscriptNavigationEntryList');
const { useSessionProjectCheckout } = await import('@/components/sessions/panes/scripts/SessionRightPanelScriptsView');
const { DetectedLocalServicesPane } = await import('@/components/sessions/localServices/DetectedLocalServicesPane');
const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
const { storage } = await import('@/sync/domains/state/storage');
const { applyLocalServiceLauncherSnapshot, createLocalServiceLauncherState } = await import('@/sync/domains/local/services/launch');
const { LocalServiceLaunchTargetV1Schema } = await import('@happier-dev/protocol/local/services/launcher/v1');
const { useTerminalSurfaceState } = await import('@/components/sessions/terminal/useTerminalSurfaceState');
const {
    readTerminalSurfaceState,
    replaceTerminalSurfaceState,
    createEmptyTerminalSurfaceState,
} = await import('@/components/sessions/terminal/terminalSurfaceStateCache');

function makeOutlineEntry(index: number, createdAtMs: number): TranscriptNavigationEntry {
    return {
        id: `entry-${index}`,
        sessionId: 's1',
        seq: index + 1,
        routeMessageId: `msg-${index}`,
        transcriptBlockIndex: null,
        kind: 'user-turn',
        role: 'user',
        label: `Prompt ${index}`,
        promptPreview: `Prompt ${index}`,
        responsePreview: `Reply ${index}`,
        createdAtMs,
        pinned: false,
        pinnedAtMs: null,
        loaded: true,
        facts: { toolCount: 0, failedCount: 0, approvals: [], running: false, endedAtMs: createdAtMs + 1000, lastToolFailed: false },
    };
}

describe('W26-Q right-rail & PTY UI cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.useRealTimers();
        rowRenderCounts.outlineById.clear();
        rowRenderCounts.servicePlacementById.clear();
    });

    it('Outline tab schedules midnight wake only (0 idle 60s wakes) and isolates newestTurn toggles to the newest row', async () => {
        vi.useFakeTimers();
        const noon = new Date(2026, 5, 15, 12, 0, 0, 0).getTime();
        vi.setSystemTime(noon);

        const entries = Array.from({ length: 12 }, (_, index) => makeOutlineEntry(index, noon - (12 - index) * 10_000));
        const onEntryPress = vi.fn(() => ({ status: 'scrolled' as const }));
        const WrappedList = (props: { newestTurn: 'working' | 'waiting' | null }) => (
            <TranscriptNavigationEntryList
                entries={entries}
                activeEntryId={null}
                newestEntryId={'entry-11'}
                newestTurn={props.newestTurn}
                onEntryPress={onEntryPress}
                testIDPrefix="outline"
            />
        );

        const screen = await renderScreen(<WrappedList newestTurn={null} />);
        const baselineOlderRenders = rowRenderCounts.outlineById.get('outline-entry-facts:entry-0') ?? 0;
        const baselineNewestRenders = rowRenderCounts.outlineById.get('outline-entry-facts:entry-11') ?? 0;
        expect(baselineOlderRenders).toBeGreaterThan(0);
        expect(baselineNewestRenders).toBeGreaterThan(0);

        // 1. Advancing 10 idle minutes (midday -> 12:10) must NOT wake Outline (day boundary is midnight).
        const clockListener = vi.fn();
        const unsub = sessionListRuntimeClock.subscribe(clockListener);
        try {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(10 * 60_000);
            });
            expect(clockListener).toHaveBeenCalledTimes(0);
            expect(rowRenderCounts.outlineById.get('outline-entry-facts:entry-0')).toBe(baselineOlderRenders);

            // 2. An unrelated Session List clock wake at +5s must NOT re-render Outline rows.
            const externalToken = {};
            sessionListRuntimeClock.requestWake(externalToken, Date.now() + 5_000);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(5_000);
            });
            expect(clockListener).toHaveBeenCalledTimes(1);
            expect(rowRenderCounts.outlineById.get('outline-entry-facts:entry-0')).toBe(baselineOlderRenders);
        } finally {
            unsub();
        }

        // 3. Toggling newestTurn must NOT re-render the 11 older rows.
        await screen.update(<WrappedList newestTurn="working" />);
        await screen.update(<WrappedList newestTurn="waiting" />);
        expect(rowRenderCounts.outlineById.get('outline-entry-facts:entry-0')).toBe(baselineOlderRenders);
        expect(rowRenderCounts.outlineById.get('outline-entry-facts:entry-5')).toBe(baselineOlderRenders);
    });

    it('useSessionProjectCheckout ignores unrelated workspace-ref updates with 0 re-renders', async () => {
        const previousState = storage.getState();
        const scope = { serverId: 'server-a', accountId: 'acct-a' };
        const session = {
            id: 'sess-1',
            metadata: { machineId: 'machine-a', path: '/repo/a' },
        } as any;
        const wsA = { id: 'ws-a', serverId: 'server-a', machineId: 'machine-a', rootPath: '/repo/a', projectKey: 'proj-a', createdAt: 1, updatedAt: 1 };
        const wsB = { id: 'ws-b', serverId: 'server-a', machineId: 'machine-b', rootPath: '/repo/b', projectKey: 'proj-b', createdAt: 1, updatedAt: 1 };
        storage.setState({
            ...previousState,
            profileScope: scope,
            projectAccountRows: {
                scope,
                status: 'ready',
                coverage: 'complete',
                workspaceRefs: [wsA, wsB] as any,
                relationships: [],
                organizations: [],
                revisionsByKey: {},
            } as any,
        });
        try {
            let renders = 0;
            const hook = await renderHook(() => {
                renders += 1;
                return useSessionProjectCheckout(session, 'server-a');
            });
            const initial = hook.getCurrent();
            expect(initial).toEqual({
                serverId: 'server-a',
                workspaceId: 'ws-a',
                machineId: 'machine-a',
                rootPath: '/repo/a',
            });
            const rendersAfterMount = renders;

            await act(async () => {
                storage.setState((current) => ({
                    ...current,
                    projectAccountRows: {
                        ...(current.projectAccountRows as any),
                        workspaceRefs: [
                            wsA,
                            { ...wsB, updatedAt: 2, rootPath: '/repo/b-renamed' },
                            { id: 'ws-c', serverId: 'server-a', machineId: 'machine-c', rootPath: '/repo/c', projectKey: 'proj-c', createdAt: 2, updatedAt: 2 },
                        ],
                    },
                }));
            });

            expect(renders).toBe(rendersAfterMount);
            expect(hook.getCurrent()).toBe(initial);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('DetectedLocalServicesPane expands one row without re-rendering unaffected sibling rows', async () => {
        const targets = Array.from({ length: 8 }, (_, index) => LocalServiceLaunchTargetV1Schema.parse({
            id: `svc-${index}`,
            source: 'managed_service',
            machineId: 'machine-a',
            title: `Service ${index}`,
            cwd: '/repo/app',
            confidence: 'high',
            state: 'available',
            serviceState: 'running',
            actions: ['manage'],
        }));
        const launcherState = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
            v: 1,
            machineId: 'machine-a',
            updatedAt: 1_000,
            targets,
        });
        const placementNode = React.createElement('View', { testID: 'placement-slot' });
        const renderServicePlacement = (row: { id: string }) => {
            rowRenderCounts.servicePlacementById.set(row.id, (rowRenderCounts.servicePlacementById.get(row.id) ?? 0) + 1);
            return placementNode;
        };
        const machine = { name: 'MacBook', homeDir: '/Users/dev', reachability: 'reachable' as const };
        const inventoryState = buildLocalServiceInventoryState({ rows: [] });
        const previewState = {
            machineId: 'machine-a',
            generatedAt: 1_000,
            refreshState: 'idle' as const,
            resources: [],
            previews: [],
            diagnostics: [],
        };

        const screen = await renderScreen(
            <DetectedLocalServicesPane
                inventoryState={inventoryState}
                launcherState={launcherState}
                previewState={previewState as any}
                sourceMachineId="machine-a"
                serverId="server-a"
                machine={machine}
                scope="machine"
                renderServicePlacement={renderServicePlacement}
                testID="w26q-svc"
            />,
        );

        const rowIds = [...rowRenderCounts.servicePlacementById.keys()];
        expect(rowIds.length).toBe(8);
        const beforeCounts = new Map(rowRenderCounts.servicePlacementById);
        const targetRowId = rowIds[0]!;
        const siblingRowId = rowIds[1]!;

        const expandButton = screen.findByTestId(`w26q-svc-row:${targetRowId}-item`);
        await pressTestInstanceAsync(expandButton, `w26q-svc-row:${targetRowId}-item`);

        // Expanding row 0 must not force sibling rows 1..7 to re-evaluate TargetServiceRow/ServiceRowView.
        expect(rowRenderCounts.servicePlacementById.get(siblingRowId)).toBe(beforeCounts.get(siblingRowId));
    });

    it('terminalSurfaceStateCache appends streamed PTY chunks in O(1) without slicing 64KB strings on every chunk', async () => {
        const key = 'w26q-pty-stream-key';
        replaceTerminalSurfaceState(key, createEmptyTerminalSurfaceState());
        const terminalRef = { current: null as EmbeddedTerminalRendererHandle | null };
        const terminalIdRef = { current: 'term-1' as string | null };
        const cursorRef = { current: 0 };
        const rendererHandleRef = { current: null as EmbeddedTerminalRendererHandle | null };
        const clearNonceRef = { current: 0 };

        const hook = await renderHook(() => useTerminalSurfaceState({
            terminalKey: key,
            terminalRef,
            terminalIdRef,
            cursorRef,
            terminalRendererHandleRef: rendererHandleRef,
            clearNonceRef,
            hydrateOnRender: false,
        }));

        // Seed 64KB of initial output.
        const seed = 'A'.repeat(64_000);
        hook.getCurrent().recordTerminalPreviewOutput(seed);

        const sliceSpy = vi.spyOn(String.prototype, 'slice');
        try {
            const chunk = '0123456789abcdef'.repeat(4); // 64 bytes
            for (let i = 0; i < 300; i += 1) {
                cursorRef.current += chunk.length;
                hook.getCurrent().recordTerminalPreviewOutput(chunk);
            }
            // Streaming 300 chunks past the 64KB window must NOT slice 64KB strings on every chunk (BEFORE: 300+ slices!).
            expect(sliceSpy.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
            sliceSpy.mockRestore();
        }

        // Materializing on read still produces the exact trailing 64,000-character preview.
        const materialized = readTerminalSurfaceState(key);
        expect(materialized?.output.length).toBe(64_000);
        expect(materialized?.output.endsWith('0123456789abcdef'.repeat(4))).toBe(true);
        await hook.unmount();
    });
});
