vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const legendListHolder = vi.hoisted(() => ({
    current: null as import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState | null,
}));
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return await createLegendListModuleMock({ renderItems: true, renderItemLimit: 20, memoizeItems: true }, (state) => {
        legendListHolder.current = state;
    });
});

const featureRuntimeOptionsSpy = vi.hoisted(() => vi.fn());
const featureRuntimeSnapshotState = vi.hoisted(() => ({
    runtime: { status: 'ready', features: { capabilities: { homeSearch: { enabled: true } } } } as unknown,
    scoped: { status: 'ready', features: { capabilities: { homeSearch: { enabled: true } } } } as unknown,
}));
vi.mock('@/sync/domains/features/featureDecisionRuntime', () => ({
    useServerFeaturesRuntimeSnapshot: (options?: unknown) => {
        featureRuntimeOptionsSpy(options);
        return featureRuntimeSnapshotState.runtime;
    },
    useServerFeaturesSnapshotForServerId: () => featureRuntimeSnapshotState.scoped,
}));
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: 'srv_ambient', serverUrl: '', generation: 1 }),
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => true,
}));
vi.mock('@/sync/domains/memory/resolveDaemonMemorySearchTarget', () => ({
    useDaemonMemorySearchTargetSelection: () => ({
        resolveExecutionTarget: () => null,
        selectedTarget: null,
        state: { kind: 'offline' },
    }),
    resolveDaemonMemorySearchTarget: () => null,
}));
const demandCalls = vi.hoisted(() => [] as Array<readonly unknown[]>);
vi.mock('@/sync/domains/session/useSessionContentDemand', () => ({
    useSessionContentDemand: (addresses: readonly unknown[]) => {
        demandCalls.push(addresses);
    },
}));
vi.mock('@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope', () => ({
    ensureSessionMetadataInventoryForServerAccountScope: async () => {},
}));

import * as React from 'react';
import { HomeSearchCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/homeSearchCapabilities';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { SelectionListOption, SelectionListSection } from '@/components/ui/selectionList/_types';
import { SelectionListVirtualizedSection } from '@/components/ui/selectionList/SelectionListVirtualizedSection';
import { useSelectionListKeyboardNav, useSelectionListRovingFocus } from '@/components/ui/selectionList/useSelectionListKeyboardNav';
import { mergeConversationSearchHits } from '@/sync/domains/search/mergeConversationSearchHits';
import type { ConversationSearchHit } from '@/sync/domains/search/searchConversations';
import { resolveHomeMemorySearchReadiness, useMemorySearchProvider } from '@/sync/domains/memory/useMemorySearchProvider';
import { useSessionSearchInventory } from './useSessionSearchInventory';

afterEach(() => {
    featureRuntimeOptionsSpy.mockReset();
    demandCalls.length = 0;
    storage.setState({ sessionListRowsByServerId: {} });
    standardCleanup();
});

describe('W31-M Global Search, Command Palette & Memory UI Pass 4 cost contracts', () => {
    it('SelectionListVirtualizedSection uses O(1) index/Map lookups with 0 options.findIndex scans across row renders and focus moves', async () => {
        legendListHolder.current?.reset();
        const options: SelectionListOption[] = Array.from({ length: 500 }, (_, i) => ({
            id: `row-${i}`,
            label: `Search Result ${i}`,
        }));
        const section: SelectionListSection = { id: 'results', title: 'Results', options };
        const selectedOptionIds = new Set<string>();
        const noop = () => {};

        const findIndexSpy = vi.spyOn(Array.prototype, 'findIndex');
        try {
            const screen = await renderScreen(
                <SelectionListVirtualizedSection
                    section={section}
                    stepId="root"
                    rootTestID="sl"
                    selectedOptionIds={selectedOptionIds}
                    scrollTargetOptionId="row-0"
                    onSelect={noop}
                    onPushStep={noop}
                />,
            );
            for (let i = 1; i <= 15; i += 1) {
                await screen.update(
                    <SelectionListVirtualizedSection
                        section={section}
                        stepId="root"
                        rootTestID="sl"
                        selectedOptionIds={selectedOptionIds}
                        scrollTargetOptionId={`row-${i}`}
                        onSelect={noop}
                        onPushStep={noop}
                    />,
                );
            }
            const scansOnOptions = findIndexSpy.mock.instances.filter((inst) => inst === options).length;
            // Previously ran options.findIndex per rendered row (20x) + per focus move (16x) = 36+ O(N) scans.
            expect(scansOnOptions).toBe(0);
            expect(screen.findByTestId('sl:root:option:row-0')).not.toBeNull();
        } finally {
            findIndexSpy.mockRestore();
        }
    });

    it('useSelectionListKeyboardNav avoids O(N) Array.from per Arrow keystroke and skips flatVisibleOptionIds.join while typing in value mode', async () => {
        const flatVisibleOptionIds = Array.from({ length: 1_000 }, (_, i) => `opt-${i}`);
        const hook = await renderHook(
            (props: { inputValue: string; inputMode: 'search' | 'value' }) => {
                const focus = useSelectionListRovingFocus({
                    flatVisibleOptionIds,
                    inputValue: props.inputValue,
                    inputMode: props.inputMode,
                });
                const nav = useSelectionListKeyboardNav({
                    flatVisibleOptionIds,
                    inputValue: props.inputValue,
                    inputMode: props.inputMode,
                    focus,
                    onActivate: () => {},
                    canPopStep: false,
                    onPopStep: () => {},
                    onClearInput: () => {},
                });
                return nav;
            },
            { initialProps: { inputValue: '', inputMode: 'search' as 'search' | 'value' } },
        );

        const arrayFromSpy = vi.spyOn(Array, 'from');
        try {
            for (let i = 0; i < 30; i += 1) {
                await act(async () => {
                    hook.getCurrent().handleKey({ key: 'ArrowDown' });
                });
            }
            expect(hook.getCurrent().focusedIndex).toBe(30);
            await act(async () => {
                hook.getCurrent().handleKey({ key: 'End' });
            });
            expect(hook.getCurrent().focusedIndex).toBe(999);
            await act(async () => {
                hook.getCurrent().handleKey({ key: 'ArrowDown' });
            });
            expect(hook.getCurrent().focusedIndex).toBe(0);
            await act(async () => {
                hook.getCurrent().handleKey({ key: 'ArrowUp' });
            });
            expect(hook.getCurrent().focusedIndex).toBe(999);
            // Previously allocated a 1,000-element Array.from on every ArrowDown/ArrowUp/Home/End keystroke.
            expect(arrayFromSpy).toHaveBeenCalledTimes(0);
        } finally {
            arrayFromSpy.mockRestore();
        }

        // Value-mode typing must not re-join flatVisibleOptionIds on every keystroke.
        await hook.rerender({ inputValue: '/a', inputMode: 'value' });
        const joinSpy = vi.spyOn(Array.prototype, 'join');
        try {
            for (let i = 0; i < 15; i += 1) {
                await hook.rerender({ inputValue: `/a/${'x'.repeat(i + 1)}`, inputMode: 'value' });
            }
            const joinsOnIds = joinSpy.mock.instances.filter((inst) => inst === flatVisibleOptionIds).length;
            expect(joinsOnIds).toBe(0);
        } finally {
            joinSpy.mockRestore();
            await hook.unmount();
        }
    });

    it('mergeConversationSearchHits deduplicates and orders 300 mixed hits with 0 JSON.stringify allocations', () => {
        const sources = [
            { machineId: 'm-1', agentId: 'claude', sourceKey: 'primary', label: 'Primary' },
            { machineId: 'm-1', agentId: 'claude', sourceKey: 'secondary', label: 'Secondary' },
        ];
        const rows: ConversationSearchHit[] = [];
        for (let i = 0; i < 150; i += 1) {
            rows.push({
                mode: 'standard',
                machineId: 'm-1',
                agentId: 'claude',
                sourceKey: i % 2 === 0 ? 'primary' : 'secondary',
                candidate: {
                    remoteSessionId: `remote-${i % 100}`,
                    updatedAtMs: 10_000 + i,
                    match: { snippet: `match ${i}`, sourceItemId: `item-${i}`, messageIndex: 0 },
                },
            } as unknown as ConversationSearchHit);
            rows.push({
                mode: 'indexed',
                machineId: 'm-1',
                hit: {
                    type: 'external_transcript',
                    source: { type: 'external_transcript', agentId: 'claude', sourceKey: 'primary', nativeSessionId: `remote-${i % 100}` },
                    sourceItemId: `item-${i}`,
                    createdAtFromMs: 20_000 + i,
                    createdAtToMs: 20_000 + i,
                    summary: `indexed ${i}`,
                    score: 1,
                },
            } as unknown as ConversationSearchHit);
        }

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const merged = mergeConversationSearchHits(rows, sources as never);
            expect(merged.length).toBeGreaterThan(0);
            expect(merged[0]!.mode).toBe('indexed');
            // Previously called JSON.stringify 4-5 times per hit (~1,200+ calls).
            expect(stringifySpy).toHaveBeenCalledTimes(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('useMemorySearchProvider disables ambient runtime snapshot for exact targets and fast-paths missing capability without Zod safeParse', async () => {
        const zodSpy = vi.spyOn(HomeSearchCapabilitiesSchema, 'safeParse');
        try {
            expect(resolveHomeMemorySearchReadiness(undefined)).toBe('unknown');
            expect(resolveHomeMemorySearchReadiness(null)).toBe('unknown');
            expect(zodSpy).toHaveBeenCalledTimes(0);
        } finally {
            zodSpy.mockRestore();
        }

        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_exact' }));
        expect(featureRuntimeOptionsSpy).toHaveBeenCalledWith({ enabled: false });
        const firstDecision = hook.getCurrent();
        // Unrelated ambient runtime snapshot change must not invalidate exact-target provider decision.
        featureRuntimeSnapshotState.runtime = {
            status: 'ready',
            features: { capabilities: { homeSearch: { enabled: false, reason: 'indexing' } } },
        };
        await hook.rerender();
        expect(hook.getCurrent()).toBe(firstDecision);
        await hook.unmount();
    });

    it('useSessionSearchInventory uses O(1) key lookup when sourceScoped and keeps stable empty demand identity across settled store updates', async () => {
        const serverRows: Record<string, ReturnType<typeof createSessionListRenderableSessionFixture>> = {};
        for (let i = 0; i < 500; i += 1) {
            serverRows[`sess-${i}`] = createSessionListRenderableSessionFixture({
                id: `sess-${i}`,
                serverId: 'home-a',
                metadata: { name: `Session ${i}`, path: `/repo/${i}` },
            });
        }
        storage.setState({ sessionListRowsByServerId: { 'home-a': serverRows } });
        const binding = {
            serverId: 'home-a',
            accountId: 'acc-a',
            scope: { serverId: 'home-a', accountId: 'acc-a' },
            revision: 1,
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as unknown as ServerCredentialAccountScopeBinding;

        const valuesSpy = vi.spyOn(Object, 'values');
        try {
            const hook = await renderHook(
                (props: { sessionId: string }) => useSessionSearchInventory({
                    bindings: [binding],
                    discover: false,
                    sourceScoped: true,
                    sessionId: props.sessionId,
                }),
                { initialProps: { sessionId: 'sess-42' } },
            );
            const firstDemandRef = demandCalls.at(-1);
            expect(firstDemandRef).toEqual([]);

            // Update an unrelated session in the store — must not scan Object.values(serverRows) or allocate a new [] demand array.
            await act(async () => {
                storage.setState({
                    sessionListRowsByServerId: {
                        'home-a': {
                            ...serverRows,
                            'sess-99': createSessionListRenderableSessionFixture({
                                id: 'sess-99',
                                serverId: 'home-a',
                                metadata: { name: 'Session 99 updated', path: '/repo/99' },
                            }),
                        },
                    },
                });
            });
            const scansOfServerRows = valuesSpy.mock.calls.filter(([arg]) => arg === serverRows || (arg && typeof arg === 'object' && 'sess-42' in arg)).length;
            expect(scansOfServerRows).toBe(0);
            expect(demandCalls.at(-1)).toBe(firstDemandRef);
            await hook.unmount();
        } finally {
            valuesSpy.mockRestore();
        }
    });

    it('useConversationSearch skips stableJsonStringify on renders while disabled (closed search)', async () => {
        const stableJsonModule = await import('@/utils/json/stableJsonStringify');
        const { useConversationSearch } = await import('@/sync/domains/search/useConversationSearch');
        const spy = vi.spyOn(stableJsonModule, 'stableJsonStringify');
        try {
            const hook = await renderHook(
                (props: { enabled: boolean; queryText: string }) => useConversationSearch({
                    query: { v: 1, query: props.queryText, scope: { type: 'global' }, mode: 'auto' },
                    mode: 'auto',
                    accountLifetime: null,
                    providers: { homeSessions: true, daemonEnabled: true },
                    enabled: props.enabled,
                }),
                { initialProps: { enabled: false, queryText: 'closed query' } },
            );
            for (let i = 0; i < 10; i += 1) {
                await hook.rerender({ enabled: false, queryText: `closed query ${i}` });
            }
            expect(spy).toHaveBeenCalledTimes(0);
            await hook.unmount();
        } finally {
            spy.mockRestore();
        }
    });
});
