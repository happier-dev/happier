import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { deriveCurrentTranscriptAnchor, type TranscriptNavigationAnchorCandidate } from '@/components/sessions/transcript/viewport/visibility/deriveCurrentTranscriptAnchor';
import { resolveNativeViewabilityTelemetry, type NativeViewableTranscriptItem } from '@/components/sessions/transcript/viewport/telemetryHost/nativeViewability';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { Modal, ModalProvider } = await import('@/modal');
const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope, useOptionalDetailsRegionTabOpener } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { PanePresentationProvider } = await import('@/components/appShell/panes/panePresentation');
const { createSessionBoardDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
const { useSideChatRecordHistory } = await import('@/components/sessions/sideChat/useSideChatRecordHistory');

const loadRecordHistoryMock = vi.hoisted(() => ({ fn: null as null | ReturnType<typeof vi.fn> }));
const homeAccountListeners = vi.hoisted(() => new Set<(event: unknown) => void>());

vi.mock('@/sync/domains/session/listing/recordHistory', () => ({
    loadRecordSessionHistory: (...args: unknown[]) => loadRecordHistoryMock.fn?.(...args),
}));
vi.mock('@/sync/runtime/orchestration/homeAccountChange', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/runtime/orchestration/homeAccountChange')>()),
    subscribeHomeAccountChange: (listener: (event: unknown) => void) => {
        homeAccountListeners.add(listener);
        return () => { homeAccountListeners.delete(listener); };
    },
}));

afterEach(async () => {
    homeAccountListeners.clear();
    await act(async () => Modal.hideAll());
    await standardCleanup();
});

describe('W87-P5 Side-Chat & Mobile RN hot-path cost contracts', () => {
    it('W8b: useSideChatRecordHistory retains state identity across identical reconnect/snapshot refreshes', async () => {
        const rows = [
            { sessionId: 's2', createdAt: 200, serverId: 'home-a' },
            { sessionId: 's1', createdAt: 100, serverId: 'home-a' },
        ];
        const nextCursor = { sessionId: 's1', createdAt: 100 };
        loadRecordHistoryMock.fn = vi.fn(async () => ({
            sessions: rows.map(r => ({ ...r })),
            nextCursor: { ...nextCursor },
        }));

        let renders = 0;
        const snapshots: unknown[] = [];
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const record = { kind: 'workflow' as const, id: 'wf-1' };
        function Probe() {
            renders += 1;
            const res = useSideChatRecordHistory(scope, record);
            snapshots.push(res);
            return null;
        }

        const screen = await renderScreen(<Probe />);
        await act(async () => { await Promise.resolve(); });
        const rendersAfterInitialLoad = renders;
        const settledSnapshot = snapshots[snapshots.length - 1];

        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                for (const listener of homeAccountListeners) listener({ source: 'snapshot' });
                await Promise.resolve();
                await Promise.resolve();
            });
        }

        expect(snapshots[snapshots.length - 1]).toBe(settledSnapshot);
        expect(renders - rendersAfterInitialLoad).toBe(0);
        await screen.unmount();
    });

    it('W9b: PhoneDetailsStartSheet DetailsStartBody does not re-render on unrelated AppPaneContext mutations', async () => {
        const scopeId = 'session:phone-start-perf';
        const otherScopeId = 'session:other-scope';
        let otherPane!: ReturnType<typeof useAppPaneScope>;
        let open!: NonNullable<ReturnType<typeof useOptionalDetailsRegionTabOpener>>;
        let register!: ReturnType<typeof useAppPaneContext>['registerDriver'];
        let adapterRenderCalls = 0;

        function Scope() {
            useAppPaneScope(scopeId);
            otherPane = useAppPaneScope(otherScopeId);
            open = useOptionalDetailsRegionTabOpener()!;
            register = useAppPaneContext(value => value.registerDriver);
            return null;
        }

        const screen = await renderScreen(
            <AppPaneProvider>
                <PanePresentationProvider value={intent => intent.pane === 'details' && intent.start ? 'startSheet' : undefined}>
                    <Scope />
                </PanePresentationProvider>
                <ModalProvider>{null}</ModalProvider>
            </AppPaneProvider>,
        );

        let retire: (() => void) | undefined;
        try {
            await act(async () => {
                retire = register({
                    scopeId,
                    detailsPaneBuiltinAdapter: {
                        destinationIds: ['details'],
                        render: () => {
                            adapterRenderCalls += 1;
                            return <>{'Start body'}</>;
                        },
                    },
                });
            });
            await act(async () => {
                expect(open(scopeId, createSessionBoardDetailsTab(), { start: true }, 'heldScopeOnly')).toBe(true);
            });
            const rendersAfterOpen = adapterRenderCalls;
            expect(rendersAfterOpen).toBeGreaterThanOrEqual(1);

            for (let i = 0; i < 8; i += 1) {
                let retireOther: (() => void) | undefined;
                await act(async () => {
                    otherPane.openRight({ tabId: i % 2 === 0 ? 'git' : 'files' });
                    retireOther = register({
                        scopeId: `${otherScopeId}-${i}`,
                        detailsPaneBuiltinAdapter: { destinationIds: ['details'], render: () => null },
                    });
                });
                await act(async () => { retireOther?.(); });
            }

            expect(adapterRenderCalls - rendersAfterOpen).toBe(0);
        } finally {
            await act(async () => retire?.());
            await screen.unmount();
        }
    });

    it('W10a: deriveCurrentTranscriptAnchor produces exact parity across unsorted/large anchors and skips re-sorting on repeat scroll frames', () => {
        const anchors: TranscriptNavigationAnchorCandidate[] = [];
        for (let i = 0; i < 600; i += 1) {
            anchors.push({
                id: `anchor-${String(i).padStart(4, '0')}`,
                kind: i % 3 === 0 ? 'user-turn' : i % 3 === 1 ? 'pinned-assistant' : 'pinned-tool',
                sourceIndex: i * 4,
            });
        }
        const unsorted: TranscriptNavigationAnchorCandidate[] = [
            { id: 'b', kind: 'pinned-tool', sourceIndex: 10 },
            { id: 'a', kind: 'user-turn', sourceIndex: 10 },
            { id: 'u0', kind: 'user-turn', sourceIndex: 2 },
            { id: 'u2', kind: 'user-turn', sourceIndex: 20 },
        ];
        expect(deriveCurrentTranscriptAnchor({
            anchors: unsorted,
            preferUserTurnAnchor: true,
            visibleSourceRange: { firstSourceIndex: 10, lastSourceIndex: 20 },
        })).toEqual({
            currentAnchorId: 'a',
            visibleAnchorIds: ['a', 'b', 'u2'],
        });
        expect(deriveCurrentTranscriptAnchor({
            anchors: unsorted,
            preferUserTurnAnchor: false,
            visibleSourceRange: { firstSourceIndex: 10, lastSourceIndex: 20 },
        })).toEqual({
            currentAnchorId: 'b',
            visibleAnchorIds: ['a', 'b', 'u2'],
        });
        expect(deriveCurrentTranscriptAnchor({
            anchors: unsorted,
            landedAnchorId: 'u2',
            preferUserTurnAnchor: true,
            visibleSourceRange: { firstSourceIndex: 2, lastSourceIndex: 10 },
        })).toEqual({
            currentAnchorId: 'u2',
            visibleAnchorIds: ['u0', 'a', 'b'],
        });

        deriveCurrentTranscriptAnchor({
            anchors,
            preferUserTurnAnchor: true,
            visibleSourceRange: { firstSourceIndex: 100, lastSourceIndex: 140 },
        });
        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        try {
            for (let s = 0; s < 50; s += 1) {
                const start = s * 20;
                const res = deriveCurrentTranscriptAnchor({
                    anchors,
                    preferUserTurnAnchor: true,
                    visibleSourceRange: { firstSourceIndex: start, lastSourceIndex: start + 40 },
                });
                expect(res.currentAnchorId).toBeTruthy();
                expect(res.visibleAnchorIds.length).toBeGreaterThan(0);
            }
            expect(sortSpy).not.toHaveBeenCalled();
        } finally {
            sortSpy.mockRestore();
        }
    });

    it('W10b: resolveNativeViewabilityTelemetry computes exact min/max visible items without allocating/sorting', () => {
        const items: NativeViewableTranscriptItem[] = [
            { index: 12, isViewable: true, item: { id: 'm12' } },
            { index: 5, isViewable: false, item: { id: 'm5-hidden' } },
            { index: 7, isViewable: true, item: { id: 'm7' } },
            { index: 25, isViewable: true, item: { id: 'm25' } },
            { index: 9, isViewable: true, item: { id: 'm9' } },
            { index: null, isViewable: true, item: { id: 'm-null' } },
        ];
        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        try {
            const res = resolveNativeViewabilityTelemetry({
                info: { viewableItems: items },
                itemCount: 100,
                layoutHeight: 800,
                syncTuning: {},
            });
            expect(res).toEqual({
                observeBlankRecovery: false,
                snapshot: {
                    blankAreaPx: 0,
                    blankAreaSource: 'none',
                    firstVisibleItemId: 'm7',
                    hasVisibleRows: true,
                    lastVisibleItemId: 'm-null',
                    visibleWindowSource: 'viewability-callback',
                },
            });
            expect(sortSpy).not.toHaveBeenCalled();
        } finally {
            sortSpy.mockRestore();
        }
    });
});
