// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TriageSourceInstanceDraftV1Schema,
    type TriageScanInputV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';

import { createNoPersistenceTriageFixture } from '../../projection/noPersistence.test-support.js';
import { TriageListEntriesInputV1Schema } from '../../actions/listEntriesProtocol.js';
import { administerConfiguredSourceInstance, type CorpusSourceInstanceAdministrationV1 } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { TESTKIT_SOURCE_INSTANCE_ID, TRIAGE_TESTKIT_SOURCE, testkitLocator, testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import type { TriageRefreshTriggerV1 } from '../../refresh/refreshEligibility.js';
import { createTriageEphemeralSharedScopeOriginFixture } from './ephemeralSharedScope.test-support.js';
import { acquireTriageListWindow, loadMoreTriageListWindow, readTriageListWindowReadOwner, refreshTriageListWindow, type TriageListWindowHostV1 } from './mountedWindow.js';
import { useTriageListWindowViewDemand } from './useTriageListWindowViewDemand.js';
import { useTriageListSessionActivityV1 } from '../list/useListSessionActivity.js';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '../../actions/sessionLinksProtocol.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.restoreAllMocks(); });

function present(entryId: string) {
    return { kind: 'present' as const,
        localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId },
        locator: testkitLocator(), snapshot: testkitSnapshot({ title: entryId }), viewer: testkitViewer() };
}

async function configuredMount() {
    const clock = { nowMs: 1_760_000_000_000 };
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => clock.nowMs);
    const fixture = createNoPersistenceTriageFixture({ seedSourceInstances: false, externalOnly: true });
    const { collections } = fixture;
    const state = { scan: async (_input: TriageScanInputV1): Promise<TriageScanResultV1> => ({
        kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [present('retained')],
    }) };
    const pages: TriageScanInputV1['page'][] = [];
    const actions: unknown[] = [];
    const host: TriageListWindowHostV1 = {
        async executeAction(action, rawInput, options) {
            actions.push(action);
            fixture.setScan(async (_operation, input) => { pages.push(input.page); return state.scan(input); });
            return fixture.readEntries(TriageListEntriesInputV1Schema.parse(rawInput), options);
        },
    };
    const administer = (request: CorpusSourceInstanceAdministrationV1) => administerConfiguredSourceInstance({
        collections, source: TRIAGE_TESTKIT_SOURCE, declaredPurpose: 'triage-source',
        request, nowMs: clock.nowMs, mintSourceInstanceId: () => TESTKIT_SOURCE_INSTANCE_ID,
    });
    const draft = TriageSourceInstanceDraftV1Schema.parse({
        v: 1, binding: { purpose: 'triage-source', account: {
            service: { pluginId: TRIAGE_TESTKIT_SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1',
        } }, localInstanceKey: 'example/repository', keyStability: 'stable',
        configuration: { v: 1, token: 'routing-token' }, locator: { v: 1, displayLabel: 'example/repository' },
    });
    const configured = await administer({ kind: 'create', draft });
    expect(configured).toEqual({ kind: 'active', sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID });
    expect(pages).toEqual([]);
    const lifetime = createTriageEphemeralSharedScopeOriginFixture();
    const scope = lifetime.forExecutionOrigin('daemon-a');
    const lease = acquireTriageListWindow(host, scope);
    const store = readTriageListWindowReadOwner(host, scope)!;
    return { actions, administer, clock, draft, pages, state, store,
        refresh: (trigger: TriageRefreshTriggerV1) => refreshTriageListWindow(trigger, host, scope),
        loadMore: () => loadMoreTriageListWindow(host, scope),
        dispose() { lease.release(); lifetime.retire(); dateNow.mockRestore(); },
    };
}

it('routes the exact reactivated source tuple through the first manual demand', async () => {
    const fixture = await configuredMount();
    const sourceInstanceId = TESTKIT_SOURCE_INSTANCE_ID;
    const draft = { ...fixture.draft, configuration: { v: 1 as const, token: 'reactivated-routing-token' } };
    const observed: TriageScanInputV1['instance'][] = [];
    fixture.state.scan = async input => {
        observed.push(input.instance);
        return { kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [present('reactivated')] };
    };
    try {
        expect(await fixture.administer({ kind: 'remove', sourceInstanceId })).toEqual({ kind: 'removed', sourceInstanceId });
        expect(await fixture.administer({ kind: 'reactivate', sourceInstanceId, draft })).toEqual({ kind: 'reactivated', sourceInstanceId });
        expect(observed).toEqual([]);
        await fixture.refresh('manual');
        expect(observed).toEqual([{
            v: 1, instance: { source: TRIAGE_TESTKIT_SOURCE, sourceInstanceId },
            binding: draft.binding, localInstanceKey: draft.localInstanceKey,
            configuration: draft.configuration, locator: draft.locator,
        }]);
        expect(fixture.store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['reactivated']);
    } finally {
        fixture.dispose();
    }
});

it('coalesces populated mount and host reactivation demands with one queued manual follow-up', async () => {
    const fixture = await configuredMount();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const demands: Promise<void>[] = [];
    const refresh = (trigger: TriageRefreshTriggerV1) => {
        const pending = fixture.refresh(trigger);
        demands.push(pending);
        return pending;
    };
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    function Consumer({ active }: { active: boolean }) {
        useTriageListWindowViewDemand(active, refresh, readiness, fixture.store);
        return null;
    }
    async function render(active: boolean) {
        await act(async () => { root.render(React.createElement(React.Fragment, null,
            React.createElement(Consumer, { active }), React.createElement(Consumer, { active }))); });
    }
    let release = () => {};
    try {
        expect(fixture.pages).toEqual([]);
        await render(true);
        await Promise.all(demands);
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial']);
        const retained = fixture.store.getSnapshot().window;
        expect(retained?.rows.map(row => row.entryRef.entryId)).toEqual(['retained']);
        await act(async () => {
            window.dispatchEvent(new FocusEvent('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        });
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial']);
        // A warm, fresh window stays quiet across inactive -> active transitions.
        await render(false);
        await render(true);
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial']);
        // Once a failed pass leaves the retained window stale, host reactivation
        // reacquires and coalesces with concurrent reactivation + manual demands.
        fixture.state.scan = async () => ({ kind: 'failed', failure: { class: 'transient', code: 'temporary' } });
        await fixture.refresh('manual');
        expect(fixture.store.getSnapshot().freshness).toBe('stale');
        expect(fixture.pages).toHaveLength(2);
        await render(false);
        const held = new Promise<void>(resolve => { release = resolve; });
        fixture.state.scan = async () => {
            await held;
            return { kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [present('refreshed')] };
        };
        await render(true);
        await vi.waitFor(() => expect(fixture.pages).toHaveLength(3));
        expect(fixture.store.getSnapshot().window?.rows).toBe(retained?.rows);
        await render(false);
        await render(true);
        const manual = [fixture.refresh('manual'), fixture.refresh('manual')];
        expect(fixture.pages).toHaveLength(3);
        release();
        await Promise.all([...demands, ...manual]);
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial', 'initial', 'initial', 'initial']);
        expect(fixture.store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['refreshed']);
        expect(fixture.store.getSnapshot().pending).toBe('idle');
    } finally {
        release();
        await act(async () => { root.unmount(); });
        container.remove();
        fixture.dispose();
    }
});

it('does not reread a settled mounted list when the host republishes Machine readiness', async () => {
    const fixture = await configuredMount();
    const demands: Promise<void>[] = [];
    const refresh = (trigger: TriageRefreshTriggerV1) => {
        const pending = fixture.refresh(trigger);
        demands.push(pending);
        return pending;
    };
    const ready = createSurfaceContextFixture({ machineExecutionReady: true, requesterExecutionReady: true });
    let mount: PluginUiTestkit | undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
        await act(async () => {
            mount = await createPluginUiTestkit({
                identity: { instanceId: 'triage-idle', mountNonce: 'initial' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surfaceContext: ready,
                surface: defineUiSurface(() => {
                    useTriageListWindowViewDemand(true, refresh, undefined, fixture.store);
                    return null;
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            });
        });
        await Promise.all(demands);
        expect(fixture.store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['retained']);
        const actionsBeforeIdle = fixture.actions.length;
        expect(actionsBeforeIdle).toBeGreaterThan(0);
        expect(vi.getTimerCount()).toBe(0);
        const timeouts = vi.spyOn(globalThis, 'setTimeout');
        const intervals = vi.spyOn(globalThis, 'setInterval');
        await act(async () => {
            await mount!.updateSurface({ ...ready, machineConnectionPending: true, machineExecutionReady: false });
        });
        await act(async () => {
            await mount!.updateSurface(ready);
            fixture.clock.nowMs += 90_000;
            await vi.advanceTimersByTimeAsync(90_000);
        });
        await Promise.all(demands);
        expect({ scheduledTimers: timeouts.mock.calls.length + intervals.mock.calls.length,
            actions: fixture.actions.length - actionsBeforeIdle }).toEqual({ scheduledTimers: 0, actions: 0 });
    } finally {
        await act(async () => { await mount?.dispose(); });
        fixture.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
    }
});

it('publishes provider waiting health without a timer and restarts initial on the next eligible mounted demand', async () => {
    const fixture = await configuredMount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
        const deadlineMs = fixture.clock.nowMs + 1_000;
        fixture.state.scan = async input => input.page.kind === 'initial'
            ? { kind: 'page', evidence: { kind: 'partial', reason: 'more-pages' }, observations: [present('retained')], continuation: { v: 1, token: 'only-this-walk' } }
            : { kind: 'failed', failure: { class: 'rateLimit', code: 'provider-wait', retryNotBeforeMs: deadlineMs } };
        await fixture.refresh('view');
        await fixture.loadMore();
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial', 'continuation']);
        expect(fixture.store.getSnapshot().refreshBlocked).toEqual({ reason: 'sourceRetryDeadline', nextEligibleAtMs: deadlineMs });
        expect(fixture.store.getSnapshot().window?.lanes[0]?.health).toEqual({ kind: 'failed', failure: { class: 'rateLimit', code: 'provider-wait', retryNotBeforeMs: deadlineMs } });
        await Promise.all([fixture.refresh('view'), fixture.refresh('manual')]);
        expect(fixture.pages).toHaveLength(2);
        expect(vi.getTimerCount()).toBe(0);
        fixture.clock.nowMs = deadlineMs;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(fixture.pages).toHaveLength(2);
        fixture.state.scan = async () => ({ kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [present('recovered')] });
        await fixture.refresh('view');
        expect(fixture.pages.map(page => page.kind)).toEqual(['initial', 'continuation', 'initial']);
        expect(fixture.store.getSnapshot().refreshBlocked).toBeUndefined();
        expect(fixture.store.getSnapshot().window?.rows.map(row => row.entryRef.entryId)).toEqual(['recovered']);
    } finally { fixture.dispose(); vi.useRealTimers(); }
});

it('emits 0 redundant list scans on 7a/7b and 0 redundant session-link reads on 9a across cold beside -> warm back -> click #54 -> back to list (Cut 72b)', async () => {
    const fixture = await configuredMount();
    const demands: Promise<void>[] = [];
    const refresh = (trigger: TriageRefreshTriggerV1) => {
        const pending = fixture.refresh(trigger);
        demands.push(pending);
        return pending;
    };
    let linkReadCalls = 0;
    type StageState = Readonly<{
        active: boolean;
        pauseLinkReads: boolean;
        readiness: Readonly<{ pending: boolean; ready?: boolean; revision: number }>;
    }>;
    let setStage!: React.Dispatch<React.SetStateAction<StageState>>;
    const surface = defineUiSurface(() => {
        const [stage, updateStage] = React.useState<StageState>({
            active: false,
            pauseLinkReads: true,
            readiness: { pending: false, ready: true, revision: 0 },
        });
        setStage = updateStage;
        const snapshot = React.useSyncExternalStore(
            listener => fixture.store.subscribe(() => listener()),
            () => fixture.store.getSnapshot(),
            () => fixture.store.getSnapshot(),
        );
        const rows = snapshot.window?.rows ?? [];
        const entryRefs = React.useMemo(() => rows.map(row => row.entryRef), [rows]);
        const sourceInstanceIds = React.useMemo(
            () => new Map(rows.map(row => [triageEntryRowKey(row.entryRef), TESTKIT_SOURCE_INSTANCE_ID] as const)),
            [rows],
        );
        useTriageListWindowViewDemand(stage.active, refresh, stage.readiness, fixture.store);
        useTriageListSessionActivityV1({
            entryRefs,
            sourceInstanceIds,
            acquisition: snapshot.passes,
            sourceAcquisitions: snapshot.sourcePasses,
            active: stage.active,
            pauseLinkReads: stage.pauseLinkReads,
        });
        return null;
    });
    let mount: PluginUiTestkit | undefined;
    try {
        await act(async () => {
            mount = await createPluginUiTestkit({
                identity: { instanceId: 'triage-cut72b-7a-7b-9a', mountNonce: 'initial' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surfaceContext: createSurfaceContextFixture({ machineExecutionReady: true, requesterExecutionReady: true }),
                surface,
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction: async ({ action, input }) => {
                        if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
                            linkReadCalls += 1;
                            const entries = (input as { entries: Array<{ entryRef: ReturnType<typeof present>['localRef'] & { source: typeof TRIAGE_TESTKIT_SOURCE } }> }).entries;
                            return {
                                kind: 'entries',
                                entries: entries.map(({ entryRef }) => ({
                                    entryRef,
                                    result: {
                                        kind: 'complete',
                                        links: [],
                                        lanes: [{
                                            source: entryRef.source,
                                            sourceInstanceId: TESTKIT_SOURCE_INSTANCE_ID,
                                            displayLabel: 'Example forge',
                                            kindIds: [entryRef.kindId],
                                            health: { kind: 'complete' as const },
                                        }],
                                    },
                                })),
                            };
                        }
                        throw new Error(`Unexpected action: ${action}`);
                    },
                },
            });
        });
        // Stage 4: cold direct detail (#140) starts with list demand deferred (active=false),
        // then populates desktop `beside` side list once detail settles (active -> true, pauseLinkReads=true).
        expect(fixture.pages).toHaveLength(0);
        await act(async () => { setStage(prev => ({ ...prev, active: true })); });
        await Promise.all(demands);
        expect(fixture.pages).toHaveLength(1);
        expect(fixture.store.getSnapshot().freshness).toBe('fresh');
        expect(fixture.store.getSnapshot().sourcePasses?.[TESTKIT_SOURCE_INSTANCE_ID]).toBe(1);
        expect(linkReadCalls).toBe(0);

        // Initial List view reads session links once for pass 1.
        await act(async () => { setStage(prev => ({ ...prev, pauseLinkReads: false })); });
        await vi.waitFor(() => expect(linkReadCalls).toBe(1));

        // Stage 7a: warm back to list / BFCache restore (active: true -> false -> true,
        // requester readiness drops while inactive and settles on restore).
        await act(async () => { setStage(prev => ({ ...prev, active: false, readiness: { pending: false, ready: false, revision: 0 } })); });
        await act(async () => { setStage(prev => ({ ...prev, active: true, readiness: { pending: false, ready: true, revision: 1 } })); });
        await Promise.all(demands);
        expect(fixture.pages).toHaveLength(1);
        expect(fixture.store.getSnapshot().sourcePasses?.[TESTKIT_SOURCE_INSTANCE_ID]).toBe(1);
        expect(linkReadCalls).toBe(1);

        // Stage 7b: warm click PR #54 (pauseLinkReads -> true). Zero scans fire.
        await act(async () => { setStage(prev => ({ ...prev, pauseLinkReads: true })); });
        await Promise.all(demands);
        expect(fixture.pages).toHaveLength(1);

        // Stage 9a: warm back from #54 to List (pauseLinkReads -> false).
        // Because 7a/7b did not bump sourcePasses, 0 redundant session-link reads fire.
        await act(async () => { setStage(prev => ({ ...prev, pauseLinkReads: false })); });
        await act(async () => { await Promise.resolve(); });
        expect(fixture.pages).toHaveLength(1);
        expect(linkReadCalls).toBe(1);
    } finally {
        await act(async () => { await mount?.dispose(); });
        fixture.dispose();
    }
});
