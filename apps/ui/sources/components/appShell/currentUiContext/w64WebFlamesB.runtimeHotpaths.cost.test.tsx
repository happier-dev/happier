import * as React from 'react';
import { createStore } from 'zustand/vanilla';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentRouteLocationProvider } from '@/components/appShell/workspace/currentRouteLocation';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { StorageState } from '@/sync/store/types';
import { createWorkspaceRouteMatcher } from '@/components/appShell/workspace/workspaceRouteMatch';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { scopeStorageSubscriptions } from '@/sync/domains/state/scopedStorage';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import {
    buildSessionMetadataStabilitySignature,
    buildSessionMetadataStabilitySignatureValue,
    buildStableJsonSignature,
} from '@/sync/domains/session/metadata/sessionMetadataStability';
import { t } from '@/text/i18n';
import { en } from '@/text/translations/en';
import { buildSessionListActiveFilterChips } from '@/components/sessions/shell/search/SessionListFilterControl';
import { SESSION_LIST_KINDS_V1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import {
    CurrentUiContextProvider,
    useCurrentUiContextMountPublisher,
    useOptionalCurrentUiContextReader,
    type CurrentUiContextMountPublisher,
    type CurrentUiContextReader,
} from './CurrentUiContextProvider';

describe('W64-WEB-FLAMES-B runtime hotpath cost contracts', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('CurrentUiContextProvider: retires mount records with 0 AbortController allocations when no signal is read, and aborts synchronously when resolved', async () => {
        let publisher: CurrentUiContextMountPublisher | null = null;
        let reader: CurrentUiContextReader | null = null;

        function Probe() {
            publisher = useCurrentUiContextMountPublisher();
            reader = useOptionalCurrentUiContextReader();
            return null;
        }

        const screen = await renderScreen(
            React.createElement(
                CurrentRouteLocationProvider,
                { value: { pathname: '/', params: {} } },
                React.createElement(
                    AppPaneProvider,
                    null,
                    React.createElement(
                        MainAppTabStateProvider,
                        null,
                        React.createElement(
                            PluginSurfaceFocusEligibilityProvider,
                            {
                                active: true,
                                children: React.createElement(CurrentUiContextProvider, null, React.createElement(Probe)),
                            },
                        ),
                    ),
                ),
            ),
        );
        expect(publisher).not.toBeNull();
        expect(reader).not.toBeNull();

        const OriginalAbortController = globalThis.AbortController;
        let abortControllerConstructions = 0;
        let abortCalls = 0;
        const TrackedAbortController = new Proxy(OriginalAbortController, {
            construct(target, args, newTarget) {
                abortControllerConstructions += 1;
                const instance = Reflect.construct(target, args, newTarget) as AbortController;
                const origAbort = instance.abort.bind(instance);
                instance.abort = (...abortArgs: Parameters<AbortController['abort']>) => {
                    abortCalls += 1;
                    return origAbort(...abortArgs);
                };
                return instance;
            },
        });
        globalThis.AbortController = TrackedAbortController;

        try {
            // 1. 40 publish + retire cycles with 12 commands each, never resolving a command signal.
            for (let i = 0; i < 40; i += 1) {
                const mount = publisher!.createMount();
                const commands = Array.from({ length: 12 }, (_, idx) => ({
                    title: `Cmd ${i}-${idx}`,
                    command: { kind: 'openSurface' as const, destination: { pluginId: 'acme', localId: `route-${i}-${idx}` } },
                }));
                expect(mount.publish({ commands })).toBe(true);
                mount.dispose();
            }

            // Before fix: 40 * (1 + 12) = 520 AbortController allocations + 520 Blink .abort() dispatches!
            expect(abortControllerConstructions).toBe(0);
            expect(abortCalls).toBe(0);

            // 2. Correctness control: resolving a command lazily materializes a live AbortSignal that aborts synchronously on dispose.
            const liveMount = publisher!.createMount();
            expect(liveMount.publish({
                commands: [{ title: 'Live Cmd', command: { kind: 'openSurface', destination: { pluginId: 'acme', localId: 'live' } } }],
            })).toBe(true);
            const snapshot = reader!.readCurrentUiContext();
            const descriptor = snapshot?.commands.find((c) => c.title === 'Live Cmd');
            expect(descriptor).toBeDefined();

            const resolved = reader!.resolveCurrentUiCommand(descriptor!.id);
            expect(resolved).not.toBeNull();
            expect(resolved!.retirementSignal.aborted).toBe(false);
            let abortedFired = 0;
            resolved!.retirementSignal.addEventListener('abort', () => { abortedFired += 1; }, { once: true });

            liveMount.dispose();
            expect(resolved!.retirementSignal.aborted).toBe(true);
            expect(abortedFired).toBe(1);
            expect(abortControllerConstructions).toBe(1);
            expect(abortCalls).toBe(1);
        } finally {
            globalThis.AbortController = OriginalAbortController;
            await screen.unmount();
        }
    });

    it('workspaceRouteMatch: matches 500 pathnames with 0 String.prototype.split calls and full route parity', () => {
        const customMatch = createWorkspaceRouteMatcher([
            'plugins/[pluginId]/[[...path]]',
            'plugins/[pluginId]/[...path]',
            'plugins/[pluginId]/settings',
            'settings/agents/[agentId]',
            'settings/agents/custom/[backendId]',
            'settings/agents/custom/new',
        ]);

        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            for (let i = 0; i < 100; i += 1) {
                expect(matchWorkspaceDestinationRoute(`/session/s-${i}/runs/r-${i}`)).toEqual({
                    routeKey: 'session/[id]/runs/[runId]',
                    params: { id: `s-${i}`, runId: `r-${i}` },
                });
                expect(matchWorkspaceDestinationRoute('/settings/connected-services/connect')).toEqual({
                    routeKey: 'settings/connected-services/connect',
                    params: {},
                });
                expect(customMatch('/plugins/acme/a%2Fb/c#frag')).toEqual({
                    routeKey: 'plugins/[pluginId]/[...path]',
                    params: { pluginId: 'acme', path: 'a/b/c' },
                });
                expect(customMatch('/plugins/acme')).toEqual({
                    routeKey: 'plugins/[pluginId]/[[...path]]',
                    params: { pluginId: 'acme' },
                });
                expect(customMatch('/plugins/%ZZ')).toBeNull();
            }
            expect(splitSpy).toHaveBeenCalledTimes(0);
        } finally {
            splitSpy.mockRestore();
        }
    });

    it('scopedStorage: avoids WeakMap.get per hook and Object.entries on scoped mounts while preserving subscription locality', async () => {
        const initialSessions: Record<string, { id: string; seq: number }> = {};
        for (let i = 0; i < 50; i += 1) {
            initialSessions[`s-${i}`] = { id: `s-${i}`, seq: 0 };
        }
        const base = createStore<StorageState>(() => ({
            sessions: initialSessions,
            machines: { m1: { id: 'm1', active: true } },
            settings: { theme: 'dark' },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);

        const renderCounts = new Array<number>(50).fill(0);
        const observed = new Array<number>(50).fill(-1);

        function Leaf({ index }: { index: number }) {
            renderCounts[index] += 1;
            const id = `s-${index}`;
            observed[index] = scoped(
                (state) => (state.sessions[id] as unknown as { seq: number } | undefined)?.seq ?? -1,
                { sessions: [id] },
            );
            return null;
        }
        function Fleet() {
            return React.createElement(
                React.Fragment,
                null,
                Array.from({ length: 50 }, (_, index) => React.createElement(Leaf, { key: index, index })),
            );
        }

        const entriesSpy = vi.spyOn(Object, 'entries');
        const weakMapGetSpy = vi.spyOn(WeakMap.prototype, 'get');
        const screen = await renderScreen(React.createElement(Fleet));
        try {
            const entriesOnMount = entriesSpy.mock.calls.length;
            entriesSpy.mockClear();
            weakMapGetSpy.mockClear();

            // 1. Update one session: only its leaf re-renders; all others stay untouched.
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    const prev = base.getState().sessions;
                    const next = { ...prev, 's-0': { id: 's-0', seq: step } };
                    markChangedStorageKeys(next, prev, ['s-0']);
                    base.setState({ sessions: next } as unknown as Partial<StorageState>);
                });
            }

            // 2. Update all 50 sessions together once: 50 hooks read the same snapshot, WeakMap.get should run <= 1 time per snapshot!
            weakMapGetSpy.mockClear();
            await act(async () => {
                const prev = base.getState().sessions;
                const next: Record<string, { id: string; seq: number }> = {};
                const changedKeys: string[] = [];
                for (let i = 0; i < 50; i += 1) {
                    const id = `s-${i}`;
                    next[id] = { id, seq: 99 };
                    changedKeys.push(id);
                }
                markChangedStorageKeys(next, prev, changedKeys);
                base.setState({ sessions: next } as unknown as Partial<StorageState>);
            });
            const weakMapGetsFor50Hooks = weakMapGetSpy.mock.calls.length;

            // Before fix: 50 scoped mounts call Object.entries 50 times, and 50 hooks on 1 snapshot call WeakMap.get 50-100+ times.
            expect(entriesOnMount).toBe(0);
            expect(weakMapGetsFor50Hooks).toBeLessThanOrEqual(5);
            expect(observed[0]).toBe(99);
            expect(observed[49]).toBe(99);
            expect(renderCounts[1]).toBe(2); // mount + final bulk update (0 renders during 10 s-0 updates)
        } finally {
            entriesSpy.mockRestore();
            weakMapGetSpy.mockRestore();
            await screen.unmount();
        }
    });

    it('text/i18n: steady-state t() avoids WeakMap lookups and Object.values allocation while preserving common-noun capitalization', () => {
        expect(t('tabs.inbox')).toBe(en.tabs.inbox);
        expect(t('reviewWalkthrough.enginesFinished', { count: 2 })).toBe('engines finished');

        const weakMapGetSpy = vi.spyOn(WeakMap.prototype, 'get');
        const objectValuesSpy = vi.spyOn(Object, 'values');
        let lastStatic = '';
        let lastParam = '';
        let weakMapGets = 0;
        let objectValuesCalls = 0;
        try {
            for (let i = 0; i < 500; i += 1) {
                lastStatic = t('tabs.inbox');
                lastParam = t('reviewWalkthrough.enginesFinished', { count: 2 });
            }
            weakMapGets = weakMapGetSpy.mock.calls.length;
            objectValuesCalls = objectValuesSpy.mock.calls.length;
        } finally {
            weakMapGetSpy.mockRestore();
            objectValuesSpy.mockRestore();
        }
        expect(weakMapGets).toBe(0);
        expect(objectValuesCalls).toBe(0);
        expect(lastStatic).toBe(en.tabs.inbox);
        expect(lastParam).toBe('engines finished');

        // Correctness control: leading common noun still capitalizes when param matches.
        expect(t('machineAttention.phrases.memoryCritical', { machine: t('machine.thisMachineInSentence') }))
            .toBe('This machine is short on memory');
        expect(t('machineAttention.phrases.memoryCritical', { machine: 'alpha-box' }))
            .toBe('alpha-box is short on memory');
    });

    it('sessionMetadataStability: single-pass canonical JSON avoids recursive Array.prototype.map cloning and matches reference output', () => {
        const sample = {
            z: 1,
            a: [undefined, 'hello "world"\n', { d: true, b: null, c: undefined, a: [3, 2, 1] }],
            readStateV1: { updatedAt: 12345 },
            summary: { text: 'Fix bug', updatedAt: 999 },
            nested: { beta: 2, alpha: 1, gamma: Number.NaN, inf: Number.POSITIVE_INFINITY },
        };

        const mapSpy = vi.spyOn(Array.prototype, 'map');
        let signature = '';
        try {
            signature = buildStableJsonSignature(buildSessionMetadataStabilitySignatureValue(sample));
            expect(mapSpy).toHaveBeenCalledTimes(0);
        } finally {
            mapSpy.mockRestore();
        }

        expect(signature).toBe(
            '{"a":[null,"hello \\"world\\"\\n",{"a":[3,2,1],"b":null,"d":true}],"nested":{"alpha":1,"beta":2,"gamma":null,"inf":null},"summary":{"text":"Fix bug"},"z":1}',
        );
        expect(buildSessionMetadataStabilitySignature(sample)).toBe(signature);
        expect(buildStableJsonSignature(null)).toBe('null');
        expect(buildStableJsonSignature(undefined)).toBe('null');
    });

    it('SessionListFilterControl: default filter chips return a stable frozen empty array reference', () => {
        const controller = {
            filters: { scope: 'all_accessible', show: SESSION_LIST_KINDS_V1, source: 'all', tagIds: [] } as any,
            updateFilters: vi.fn(),
        };
        const first = buildSessionListActiveFilterChips(controller, null);
        const second = buildSessionListActiveFilterChips(controller, null);
        expect(first).toEqual([]);
        expect(first).toBe(second);
    });

    it('lazyActionSpec UI callers: importing transcript reference & voice redaction modules resolves 0 action specs eagerly', async () => {
        vi.resetModules();
        let specResolveCalls = 0;
        vi.doMock('@happier-dev/protocol/actions/actionSpecs', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@happier-dev/protocol/actions/actionSpecs')>();
            return {
                ...actual,
                getActionSpec: (...args: Parameters<typeof actual.getActionSpec>) => {
                    specResolveCalls += 1;
                    return actual.getActionSpec(...args);
                },
                listActionSpecs: () => {
                    specResolveCalls += 1;
                    return actual.listActionSpecs();
                },
            };
        });
        vi.doMock('@happier-dev/protocol/actions', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@happier-dev/protocol/actions')>();
            return {
                ...actual,
                getActionSpec: (...args: Parameters<typeof actual.getActionSpec>) => {
                    specResolveCalls += 1;
                    return actual.getActionSpec(...args);
                },
                listActionSpecs: () => {
                    specResolveCalls += 1;
                    return actual.listActionSpecs();
                },
            };
        });

        try {
            const browserRef = await import('@/components/sessions/transcript/references/transcriptBrowserActionReference');
            const voiceRedact = await import('@/voice/context/redactVoiceToolResult');
            const voiceFollowUp = await import('@/voice/context/buildVoiceToolResultsFollowUp');

            // Importing these modules + checking a non-browser actionId must resolve 0 ActionSpecs eagerly!
            expect(browserRef.isBrowserActionId('session.open')).toBe(false);
            expect(specResolveCalls).toBe(0);

            // Correctness control: actual browser/voice calls still resolve accurately.
            expect(browserRef.isBrowserActionId('browser.navigate')).toBe(true);
            expect(specResolveCalls).toBeGreaterThan(0);
            expect(typeof voiceRedact.redactVoiceToolResultForProvider).toBe('function');
            expect(typeof voiceFollowUp.projectVoiceToolResultsForFollowUp).toBe('function');
        } finally {
            vi.doUnmock('@happier-dev/protocol/actions/actionSpecs');
            vi.doUnmock('@happier-dev/protocol/actions');
        }
    });
});
