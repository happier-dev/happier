// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import {
    TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListEntriesResultV1Schema,
} from '../actions/listEntriesProtocol.js';
import { TriageMountedUiInputV1Schema } from '../actions/mountedUiProtocol.js';
import { createTriageMountedUiActionHandler } from '../actions/mountedUi.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
} from '../actions/userMarksProtocol.js';
import {
    readTriageListWindowSnapshot,
    subscribeToTriageListWindow,
} from '../ui/window/mountedWindow.js';
import {
    TESTKIT_SOURCE_INSTANCE_ID,
    testkitEntryRef,
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import * as location from '../ui/navigation/location.js';
import * as sections from '../ui/list/sections.js';
import { TriageListRowEnvironmentContext, useTriageListRowActions, type TriageRowPinHandlersV1 } from '../ui/list/rows.js';
import { useTriagePinnedEntries, type TriageMountedPinsV1 } from '../ui/marks/useTriagePinnedEntries.js';
import type { TriageListDisplayRowV1 } from '../ui/marks/pinnedRows.js';
import { TriageListShell } from '../ui/shell/root.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });

function sourceFacts(): PluginUiTargetedContributionsV1 {
    const protocol = {
        id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
        version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    };
    const contributor = {
        pluginId: SOURCE.pluginId,
        contributionId: SOURCE.localId,
        occurrenceId: 'gen-1',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
    };
    return {
        target: {
            pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            occurrenceId: 'target-gen-1',
            sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
        },
        points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
                protocol,
                contributions: [{
                    contributor,
                    protocol,
                    descriptor: {
                        v: 1,
                        purpose: 'triage-source',
                        displayName: 'Example Forge',
                        kinds: [{ id: 'pull-request', displayName: 'Pull request', workflowSubject: 'pullRequest' }],
                    } as never,
                    operations: [],
                    surfaces: [{
                        point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
                        contributor,
                        role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
                        presentation: 'content',
                    }],
                }],
            }],
        }],
    };
}

function makeDisplayRow(index: number): TriageListDisplayRowV1 {
    const entryRef: TriageEntryRefV1 = {
        ...testkitEntryRef(),
        source: SOURCE,
        kindId: 'pull-request',
        entryId: `pr-${index}`,
    };
    return {
        key: triageEntryRowKey(entryRef),
        entryRef,
        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
        title: `Fix issue #${index}`,
        scopeLabel: 'org/repo',
        scopeDisplayName: 'repo',
        identifierLabel: `#${index}`,
        designation: `#${index}`,
        authorLabel: 'alice',
        lifecyclePresentation: 'active',
        lifecycleLabel: 'Open',
        detail: null,
        detailKind: null,
        tone: 'neutral',
        activityAtMs: 1_760_000_000_000 + index * 1000,
        pinned: false,
        materialized: true,
        stale: false,
    };
}

describe('W16-C Triage UI render & pin cost contracts', () => {
    it('readTriageSharedGroupReasonsV1 retains Map identity when group reasons are unchanged across row updates', () => {
        const itemsA = Array.from({ length: 20 }, (_, i) => ({
            key: `k-${i}`,
            row: makeDisplayRow(i),
            group: 'everythingElse' as const,
            statusGroup: 'everythingElse' as const,
            summary: null,
            signal: null,
            agent: null,
        }));
        const itemsB = [...itemsA.slice(0, 19), { ...itemsA[19]!, summary: 'updated' }];

        const first = sections.readTriageSharedGroupReasonsV1(itemsA);
        const second = sections.readTriageSharedGroupReasonsV1(itemsB, first);
        // Same empty/unchanged map must preserve exact reference so anatomy & WeakMap caches survive!
        expect(second).toBe(first);
    });

    it('bulk checkbox toggles 2..K do not re-render TriageListShell or re-run preflightTriageRouteLensV1 across all N rows', async () => {
        const N = 30;
        const entryRefs: TriageEntryRefV1[] = Array.from({ length: N }, (_, i) => ({
            ...testkitEntryRef(),
            source: SOURCE,
            kindId: 'pull-request',
            entryId: `pr-${i}`,
        }));
        const scope = createTriageEphemeralSharedScopeFixture();
        let fixture!: PluginUiTestkit;
        const shellSurface = defineUiSurface(() => <TriageListShell subPath="/" />);

        const listResult = TriageListEntriesResultV1Schema.parse({
            v: 1,
            configuredSources: [{
                sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                configurationRowId: TESTKIT_SOURCE_INSTANCE_ID,
                source: SOURCE,
                available: true,
            }],
            configuredSourcesStatus: 'complete',
            window: {
                v: 1,
                coverage: 'complete',
                assembledAtMs: 1_000,
                rows: entryRefs.map((entryRef, idx) => ({
                    entryRef,
                    lane: '1-open' as const,
                    sortAtMs: 1_000 - idx,
                    presence: { kind: 'present' as const, observedAtMs: 1_000 },
                    selected: {
                        kind: 'selected' as const,
                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                        reason: 'onlyPresent' as const,
                    },
                    observation: {
                        sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                        observedAtMs: 1_000,
                        outcome: {
                            kind: 'present' as const,
                            locator: testkitLocator(),
                            snapshot: testkitSnapshot({ title: `PR #${idx}` }),
                            viewer: testkitViewer({ involvement: ['author'] }),
                        },
                    },
                    otherObservations: [],
                    observedByCount: 1,
                })),
                lanes: [{
                    sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                    source: SOURCE,
                    health: { kind: 'walkFinished' as const },
                    exhausted: true,
                }],
            },
        });

        const publishedContexts: Array<{ commands?: ReadonlyArray<{ command: { kind: string; input?: unknown } }> }> = [];
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'w16c-bulk-checkbox', mountNonce: 'w16c-bulk-checkbox-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: shellSurface,
                surfaceContext: createSurfaceContextFixture(),
                targetedContributions: sourceFacts(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope }),
                handlers: {
                    publishCurrentUiContext: ({ enrichment }) => {
                        publishedContexts.push(enrichment as never);
                    },
                    executeAction: async ({ action, input }) => {
                        if (action === 'ui/mounted-v1') {
                            return await createTriageMountedUiActionHandler()(TriageMountedUiInputV1Schema.parse(input), {
                                plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                                contribution: { id: 'ui/mounted-v1', qualifiedId: `${PLUGIN_MANIFEST.id}/actions/ui/mounted-v1` },
                                invocationSurface: 'ui',
                                signal: new AbortController().signal,
                                ui: fixture.context.hostApi,
                                ephemeralSharedScope: scope,
                            });
                        }
                        if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) return listResult;
                        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) return { v: 1, pins: [] };
                        if (action === 'views/read-v1') return { v: 1, views: [] };
                        if (action === 'actions/read-v1') return { v: 1, actions: [] };
                        if (action === 'sources/read-configured-v1') return { v: 1, sources: [] };
                        return { v: 1, kind: 'entries', entries: [] };
                    },
                },
            });
            mounted.push(fixture);
        });
        await act(async () => {
            const ready = () => {
                const snap = readTriageListWindowSnapshot(fixture.context.hostApi, scope);
                return snap.pending === 'idle' && snap.window !== undefined && snap.window.rows.length > 0;
            };
            if (!ready()) {
                await new Promise<void>((resolve) => {
                    let unsubscribe = () => {};
                    const settle = () => {
                        if (!ready()) return;
                        unsubscribe();
                        resolve();
                    };
                    unsubscribe = subscribeToTriageListWindow(fixture.context.hostApi, settle, scope);
                    settle();
                });
            }
        });
        await act(async () => { await Promise.resolve(); });
        await expect(fixture.getByText('PR #0')).resolves.toBeDefined();

        const mountedCmd = publishedContexts
            .flatMap((ctx) => ctx.commands ?? [])
            .find((entry) => entry.command.kind === 'executeAction'
                && TriageMountedUiInputV1Schema.safeParse(entry.command.input).success);
        if (mountedCmd?.command.kind !== 'executeAction') throw new Error('Missing mounted ui command');
        const { mountId } = TriageMountedUiInputV1Schema.parse(mountedCmd.command.input);

        // Select 1st row (enters bulk selection mode: 0 -> 1).
        await act(async () => {
            expect(await fixture.context.hostApi.executeAction('ui/mounted-v1', {
                mountId,
                operation: { kind: 'setSelection', entryRefs: entryRefs.slice(0, 1) },
            })).toEqual({ status: 'applied' });
        });

        const preflightSpy = vi.spyOn(location, 'preflightTriageRouteLensV1');
        try {
            // Add rows 2..7 (same workflowSubject): should NOT re-render TriageListShell
            // and should NOT re-run N x preflightTriageRouteLensV1!
            for (let k = 2; k <= 7; k += 1) {
                await act(async () => {
                    expect(await fixture.context.hostApi.executeAction('ui/mounted-v1', {
                        mountId,
                        operation: { kind: 'setSelection', entryRefs: entryRefs.slice(0, k) },
                    })).toEqual({ status: 'applied' });
                });
            }
            // Before: 6 toggles * 30+ preflights = 180+ calls!
            // After: 0 preflightTriageRouteLensV1 calls on same-subject selection updates 2..7!
            expect(preflightSpy.mock.calls.length).toBe(0);
        } finally {
            preflightSpy.mockRestore();
        }
    });

    it('useTriagePinnedEntries runs bulk writes concurrently, suppresses watch re-read storms, and appends loadMorePins in O(1) page', async () => {
        const K = 12;
        const rows = Array.from({ length: K }, (_, i) => makeDisplayRow(i));

        let readCalls = 0;
        let writeInFlight = 0;
        let maxConcurrentWrites = 0;
        const watchListeners: Array<() => void> = [];
        let latestPins!: TriageMountedPinsV1;

        const Harness = defineUiSurface(() => {
            latestPins = useTriagePinnedEntries();
            return null;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'w16c-pins-cost', mountNonce: 'w16c-pins-cost-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Harness,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    dataClient: {
                        watchAccountData: async (_sel, listener) => {
                            watchListeners.push(listener as () => void);
                            return { dispose() {} };
                        },
                    } as never,
                }),
                handlers: {
                    executeAction: async ({ action, input: rawInput }) => {
                        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                            readCalls += 1;
                            const input = rawInput as { cursor?: string };
                            const pageNum = input?.cursor ? Number(input.cursor.replace('cursor-', '')) : 0;
                            return {
                                v: 1,
                                pins: [{
                                    entryRef: rows[pageNum]!.entryRef,
                                    markedAtMs: 1_760_000_000_000 + pageNum,
                                    displayAtMark: { title: rows[pageNum]!.title, scopeLabel: rows[pageNum]!.scopeLabel },
                                }],
                                ...(pageNum < 4 ? { nextCursor: `cursor-${pageNum + 1}` } : {}),
                            };
                        }
                        if (action === TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1) {
                            writeInFlight += 1;
                            maxConcurrentWrites = Math.max(maxConcurrentWrites, writeInFlight);
                            await new Promise((resolve) => setTimeout(resolve, 10));
                            writeInFlight -= 1;
                            // Simulate collection watch firing on every write!
                            for (const listener of watchListeners) listener();
                            return { v: 1, status: 'pinned' };
                        }
                        return {};
                    },
                },
            });
            mounted.push(fixture);
        });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(readCalls).toBe(1);

        // 1. Load 3 more pages (total 4 pages).
        // Before: 1 + 2 + 3 + 4 = 10 total reads (re-walking from page 0 on every loadMore).
        // After: 1 + 1 + 1 + 1 = 4 total reads (each loadMore fetches only the 1 new page!).
        for (let p = 0; p < 3; p += 1) {
            await act(async () => {
                latestPins.loadMorePins();
                await Promise.resolve();
                await Promise.resolve();
            });
        }
        expect(readCalls).toBe(4);
        expect(latestPins.pins).toHaveLength(4);

        // 2. Bulk pin K=12 rows while watch fires on every write:
        // Before: maxConcurrentWrites === 1, and watch triggers up to 12 full 4-page re-walks (~48 reads).
        // After: maxConcurrentWrites >= 4, and watch events during writeRows are coalesced so only 1 post-write read (<=4 pages) runs.
        const readsBeforeBulk = readCalls;
        await act(async () => {
            const applied = await latestPins.setSelectedPinned(rows, true);
            expect(applied).toHaveLength(K);
        });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        const readsDuringBulk = readCalls - readsBeforeBulk;
        expect(maxConcurrentWrites).toBeGreaterThanOrEqual(4);
        expect(readsDuringBulk).toBeLessThanOrEqual(4);
    });

    it('pinning 1 row re-renders only that row via per-key busy subscription instead of all N rows', async () => {
        const N = 20;
        const rows = Array.from({ length: N }, (_, i) => makeDisplayRow(i));
        const renderCounts = new Map<string, number>();

        let currentBusyKey: string | null = null;
        const listeners = new Set<() => void>();
        const setBusy = (next: string | null) => {
            currentBusyKey = next;
            for (const listener of listeners) listener();
        };
        const handlers: TriageRowPinHandlersV1 = {
            busyKey: null,
            subscribeBusyKey: (listener: () => void) => {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
            getBusyKey: () => currentBusyKey,
            unavailableReason: null,
            onSetPinned: () => undefined,
        };

        const RowProbe = React.memo(function RowProbe({ row }: Readonly<{ row: TriageListDisplayRowV1 }>) {
            renderCounts.set(row.key, (renderCounts.get(row.key) ?? 0) + 1);
            useTriageListRowActions({
                key: row.key,
                row,
                group: 'everythingElse',
                statusGroup: 'everythingElse',
                summary: null,
                signal: null,
                agent: null,
            });
            return null;
        });

        const env = { handlers, onOpen: () => undefined };
        const Surface = defineUiSurface(() => (
            <TriageListRowEnvironmentContext.Provider value={env}>
                {rows.map((row) => <RowProbe key={row.key} row={row} />)}
            </TriageListRowEnvironmentContext.Provider>
        ));

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'w16c-pin-busy-row', mountNonce: 'w16c-pin-busy-row-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: Surface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            });
            mounted.push(fixture);
        });

        renderCounts.clear();
        const targetKey = rows[5]!.key;
        await act(async () => { setBusy(targetKey); });
        await act(async () => { setBusy(null); });

        expect(renderCounts.get(targetKey)).toBe(2);
        let unaffectedRenders = 0;
        for (const row of rows) {
            if (row.key !== targetKey) unaffectedRenders += renderCounts.get(row.key) ?? 0;
        }
        expect(unaffectedRenders).toBe(0);
    });
});
