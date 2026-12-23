// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useTriageListWindowViewDemand } from './useTriageListWindowViewDemand.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginUiHostReadiness } from '@happier-dev/plugin-ui';
import type { TriageListEntriesResultV1 } from '../../actions/listEntriesProtocol.js';
import type { TriageRefreshTriggerV1 } from '../../refresh/refreshEligibility.js';
import { acquireTriageListWindow, readTriageListWindowReadOwner, refreshTriageListWindow,
  type TriageListWindowHostV1 } from './mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
});

type Props = Readonly<{
  active: boolean;
  demand: (trigger: TriageRefreshTriggerV1) => Promise<void>;
  readiness?: PluginUiHostReadiness;
  readOwner?: object | null;
}>;

function render(initial: Props): Readonly<{
  update(next: Props): Promise<void>;
}> {
  const initialOwner = {};
  function Probe(props: Props): null {
    useTriageListWindowViewDemand(props.active, props.demand, props.readiness,
      props.readOwner === undefined ? initialOwner : props.readOwner);
    return null;
  }

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => { root?.render(<Probe {...initial} />); });

  return Object.freeze({
    async update(next) {
      await act(async () => { root?.render(<Probe {...next} />); });
    },
  });
}

describe('the mounted Triage list view-demand producer', () => {

  it('defers demand while requester admission is false and reacquires once after admission', async () => {
    const demand = vi.fn(async () => {});
    const readiness = { pending: false, ready: false, revision: 0 };
    const harness = render({ active: true, demand, readiness });
    expect(demand).not.toHaveBeenCalled();
    await harness.update({ active: true, demand, readiness: { ...readiness, ready: true, revision: 1 } });
    expect(demand).toHaveBeenCalledTimes(1);
    await harness.update({ active: true, demand, readiness });
    expect(demand).toHaveBeenCalledTimes(1);
  });

  it('does not demand while first mounted or retained inactive, including callback replacement', async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const harness = render({ active: false, demand: first });

    expect(first).not.toHaveBeenCalled();

    await harness.update({ active: false, demand: second });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    await harness.update({ active: true, demand: second });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('emits one mount demand plus each later host-active regain, leaving burst coalescing to the existing window owner', async () => {
    const demand = vi.fn(async () => {});
    const harness = render({ active: true, demand });

    expect(demand).toHaveBeenCalledTimes(1);

    // The host supplies this one public active fact. Each regain is a named
    // producer, but this adapter owns no timer, scheduler or provider call:
    // its three `view` demands are coalesced by the mounted window's existing
    // owner.
    await harness.update({ active: false, demand });
    await harness.update({ active: true, demand });
    await harness.update({ active: false, demand });
    await harness.update({ active: true, demand });

    expect(demand).toHaveBeenCalledTimes(3);
  });

  it('starts a fresh mounted window even when the host is already active', async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const harness = render({ active: true, demand: first, readOwner: {} });

    await harness.update({ active: true, demand: second, readOwner: {} });

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('does not relist a shared window when only its host facade or equal readiness wrapper changes', async () => {
    const readOwner = {};
    const first = vi.fn(async () => {});
    const replacement = vi.fn(async () => {});
    const readiness = { pending: false, ready: true, revision: 0 };
    const harness = render({ active: true, demand: first, readOwner, readiness });
    for (let arrival = 0; arrival < 20; arrival++) {
      await harness.update({ active: true, demand: replacement, readOwner, readiness: { ...readiness } });
    }
    expect(first).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledTimes(0);
    await harness.update({ active: true, demand: replacement, readOwner,
      readiness: { ...readiness, revision: 1 } });
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('uses the acquired shared owner across an unacquired Host facade (same scope: %s)', async (sameScope) => {
    const firstScope = createTriageEphemeralSharedScopeFixture();
    const nextScope = sameScope ? firstScope : createTriageEphemeralSharedScopeFixture();
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    const result: TriageListEntriesResultV1 = {
      v: 1, configuredSources: [], configuredSourcesStatus: 'complete',
      window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
    };
    // Host Action transport and time are the only replaced system boundaries.
    const firstRequests: string[] = [];
    const nextRequests: string[] = [];
    const firstHost: TriageListWindowHostV1 = {
      async executeAction(action) { firstRequests.push(action); return result; },
    };
    const nextHost: TriageListWindowHostV1 = {
      async executeAction(action) { nextRequests.push(action); return result; },
    };
    let nowMs = 1000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const firstLease = acquireTriageListWindow(firstHost, firstScope, readiness);
    let nextLease: ReturnType<typeof acquireTriageListWindow> | undefined;
    let firstRead = Promise.resolve();
    let nextRead = Promise.resolve();
    const firstDemand = (trigger: TriageRefreshTriggerV1) => firstRead = refreshTriageListWindow(trigger, firstHost, firstScope);
    const nextDemand = (trigger: TriageRefreshTriggerV1) => nextRead = refreshTriageListWindow(trigger, nextHost, nextScope);
    try {
      const firstOwner = readTriageListWindowReadOwner(firstHost, firstScope);
      const harness = render({ active: true, demand: firstDemand, readiness, readOwner: firstOwner });
      await firstRead;
      expect(firstRequests).toHaveLength(1);
      firstLease.release();
      // The new facade has no subscription yet, as during a real Host API
      // replacement. Absence is not a new shared-window authority.
      const unacquired = readTriageListWindowReadOwner(nextHost, nextScope);
      expect(unacquired).toBeNull();
      await harness.update({ active: true, demand: nextDemand, readiness, readOwner: unacquired });
      expect(nextRequests).toHaveLength(0);
      nextLease = acquireTriageListWindow(nextHost, nextScope, readiness);
      const acquired = readTriageListWindowReadOwner(nextHost, nextScope);
      expect(acquired === firstOwner).toBe(sameScope);
      // Passing time alone is not a named materialization producer.
      nowMs += 1;
      await harness.update({ active: true, demand: nextDemand, readiness, readOwner: acquired });
      await nextRead;
      expect(nextRequests).toHaveLength(sameScope ? 0 : 1);
    } finally {
      nextLease?.release();
      firstLease.release();
      clock.mockRestore();
    }
  });

  it('reads the list again when the page was rebuilt under its first read', async () => {
    const scope = createTriageEphemeralSharedScopeFixture();
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    let retireFirst!: (error: unknown) => void;
    // Host Action transport is the only replaced system boundary.
    const firstHost: TriageListWindowHostV1 = {
      executeAction: () => new Promise((_resolve, reject) => { retireFirst = reject; }),
    };
    const nextHost: TriageListWindowHostV1 = {
      async executeAction(): Promise<TriageListEntriesResultV1> {
        return { v: 1, configuredSources: [], configuredSourcesStatus: 'complete',
          window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 } };
      },
    };
    const firstLease = acquireTriageListWindow(firstHost, scope, readiness);
    let nextLease: ReturnType<typeof acquireTriageListWindow> | undefined;
    let read = Promise.resolve();
    try {
      const readOwner = readTriageListWindowReadOwner(firstHost, scope);
      const harness = render({ active: true, readiness, readOwner,
        demand: trigger => read = refreshTriageListWindow(trigger, firstHost, scope) });
      // The host retires its facade before React releases the reader that used it.
      retireFirst(new PluginError({ code: 'plugin_action_aborted' }));
      await read;
      expect(readOwner?.getSnapshot().window).toBeUndefined();
      nextLease = acquireTriageListWindow(nextHost, scope, readiness);
      firstLease.release();
      await harness.update({ active: true, readiness, readOwner,
        demand: trigger => read = refreshTriageListWindow(trigger, nextHost, scope) });
      await read;
      expect(readOwner?.getSnapshot()).toMatchObject({ pending: 'idle', window: expect.any(Object) });
      expect(readOwner?.getSnapshot().error).toBeUndefined();
    } finally {
      nextLease?.release();
      firstLease.release();
    }
  });

  it('joins an already-in-flight pass instead of queueing a second list scan when readiness.revision ticks during boot', async () => {
    const scope = createTriageEphemeralSharedScopeFixture();
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    const result: TriageListEntriesResultV1 = {
      v: 1, configuredSources: [], configuredSourcesStatus: 'complete',
      window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
    };
    const gate = Promise.withResolvers<TriageListEntriesResultV1>();
    let listCalls = 0;
    const host: TriageListWindowHostV1 = {
      async executeAction() {
        listCalls += 1;
        return listCalls === 1 ? await gate.promise : result;
      },
    };
    const lease = acquireTriageListWindow(host, scope, readiness);
    const owner = readTriageListWindowReadOwner(host, scope);
    let lastRefresh = Promise.resolve();
    const demand = (trigger: TriageRefreshTriggerV1) => {
      lastRefresh = refreshTriageListWindow(trigger, host, scope);
      return lastRefresh;
    };
    try {
      const harness = render({ active: true, demand, readiness, readOwner: owner });
      await vi.waitFor(() => expect(listCalls).toBe(1));
      // Readiness revision ticks while the initial pass is still in flight under an already-ready host.
      await harness.update({ active: true, demand, readiness: { pending: false, ready: true, revision: 1 }, readOwner: owner });
      gate.resolve(result);
      await lastRefresh;
      await act(async () => { await Promise.resolve(); });
      expect(listCalls).toBe(1);
    } finally {
      lease.release();
    }
  });

  it('does not trigger a duplicate scan when readiness settles from undefined to true after initial pass', async () => {
    const scope = createTriageEphemeralSharedScopeFixture();
    const initialReadiness = Object.freeze({ pending: false, revision: 0 });
    const result: TriageListEntriesResultV1 = {
      v: 1, configuredSources: [], configuredSourcesStatus: 'complete',
      window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
    };
    let listCalls = 0;
    const host: TriageListWindowHostV1 = {
      async executeAction() {
        listCalls += 1;
        return result;
      },
    };
    const lease = acquireTriageListWindow(host, scope, initialReadiness);
    const owner = readTriageListWindowReadOwner(host, scope);
    let lastRefresh = Promise.resolve();
    const demand = (trigger: TriageRefreshTriggerV1) => {
      lastRefresh = refreshTriageListWindow(trigger, host, scope);
      return lastRefresh;
    };
    try {
      const harness = render({ active: true, demand, readiness: initialReadiness, readOwner: owner });
      await lastRefresh;
      expect(listCalls).toBe(1);
      // Host confirms ready: true (undefined -> true) after initial pass already ran under unspecified readiness.
      await harness.update({ active: true, demand, readiness: { pending: false, ready: true, revision: 1 }, readOwner: owner });
      await lastRefresh;
      expect(listCalls).toBe(1);
    } finally {
      lease.release();
    }
  });

  it('does not trigger a redundant scan when mounting onto an already-populated fresh shared window', async () => {
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    const freshOwner = {
      getSnapshot: () => ({
        pending: 'idle',
        freshness: 'fresh',
        passes: 1,
        window: { rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
      }),
    };
    const demand = vi.fn(async () => {});
    render({ active: true, demand, readiness, readOwner: freshOwner });
    await act(async () => { await Promise.resolve(); });
    expect(demand).not.toHaveBeenCalled();
  });

  it('does not trigger a redundant scan when initial pending readiness settles onto an already-populated fresh shared window (Cut 71 7a/7b)', async () => {
    const freshOwner = {
      getSnapshot: () => ({
        pending: 'idle',
        freshness: 'fresh',
        passes: 1,
        window: { rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
      }),
    };
    const demand = vi.fn(async () => {});
    const harness = render({
      active: true,
      demand,
      readiness: { pending: true, ready: false, revision: 0 },
      readOwner: freshOwner,
    });
    expect(demand).not.toHaveBeenCalled();

    // Initial mount readiness settles pending: true -> pending: false, ready: true (revision 0 -> 1).
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 1 },
      readOwner: freshOwner,
    });
    expect(demand).not.toHaveBeenCalled();

    // Transient pending reconnect flicker on the still-fresh window must also not rescan.
    await harness.update({
      active: true,
      demand,
      readiness: { pending: true, ready: true, revision: 1 },
      readOwner: freshOwner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: freshOwner,
    });
    expect(demand).not.toHaveBeenCalled();

    // A transient ready: false -> true bounce (e.g. Chrome BFCache pageshow Socket.IO reconnect)
    // on an already-populated fresh window MUST NOT trigger a redundant rescan.
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: false, revision: 2 },
      readOwner: freshOwner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 3 },
      readOwner: freshOwner,
    });
    expect(demand).not.toHaveBeenCalled();

    // Genuine outage recovery on an empty window (window === undefined) MUST still trigger manual recovery.
    const emptyOwner = {
      getSnapshot: () => ({
        pending: 'idle',
        freshness: 'unknown',
        passes: 0,
      }),
    };
    const emptyHarness = render({
      active: true,
      demand,
      readiness: { pending: false, ready: false, revision: 0 },
      readOwner: emptyOwner,
    });
    expect(demand).not.toHaveBeenCalled();
    await emptyHarness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 1 },
      readOwner: emptyOwner,
    });
    expect(demand).toHaveBeenCalledTimes(1);
    expect(demand).toHaveBeenCalledWith('manual');
  });

  it('does not rescan a warm fresh window on initial account-requester readiness settlement or BFCache/route activity regain (Cut 72b 7a -> 7b -> 9a)', async () => {
    let snapshot: Readonly<{ pending: string; freshness: string; passes: number; window?: unknown }> = {
      pending: 'idle',
      freshness: 'fresh',
      passes: 1,
      window: { rows: [{ entryRef: { entryId: '54' } }], lanes: [], coverage: 'complete', assembledAtMs: 1 },
    };
    const owner = { getSnapshot: () => snapshot };
    const demand = vi.fn(async () => {});

    // 1. Fresh mount onto a warm fresh window where account-requester readiness starts
    // `{ pending: false, ready: false, revision: 0 }` (requester readiness hardcodes pending: false)
    // and then settles to `{ pending: false, ready: true, revision: 1 }`.
    const harness = render({
      active: true,
      demand,
      readiness: { pending: false, ready: false, revision: 0 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();

    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 1 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();

    // 2. BFCache / route hide -> restore (7a-warm-back-to-list): active flips true -> false -> true
    // while socket/origin reconnects (even if readiness briefly drops while inactive).
    await harness.update({
      active: false,
      demand,
      readiness: { pending: false, ready: false, revision: 1 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();

    // 3. Pure host activity regain (active: true -> false -> true) on a warm fresh window stays silent.
    await harness.update({
      active: false,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();

    // 4. Stale window reactivation MUST still refresh.
    snapshot = { ...snapshot, freshness: 'stale' };
    await harness.update({
      active: false,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 2 },
      readOwner: owner,
    });
    expect(demand).toHaveBeenCalledTimes(1);
    expect(demand).toHaveBeenCalledWith('view');

    // 5. Transient ready: false -> true bounce while active on a fresh warm window (e.g. BFCache
    // pageshow reconnect) stays silent, whereas recovery on a stale window MUST still trigger manual.
    snapshot = { ...snapshot, freshness: 'fresh' };
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: false, revision: 2 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 3 },
      readOwner: owner,
    });
    expect(demand).toHaveBeenCalledTimes(1);

    snapshot = { ...snapshot, freshness: 'stale' };
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: false, revision: 3 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 4 },
      readOwner: owner,
    });
    expect(demand).toHaveBeenCalledTimes(2);
    expect(demand).toHaveBeenLastCalledWith('manual');
  });

  it('refreshes only stale/failed lanes without rescanning healthy lanes or re-enumerating scope on BFCache/reconnect (Cut 76b 7a -> 9a)', async () => {
    const scope = createTriageEphemeralSharedScopeFixture();
    const readiness = Object.freeze({ pending: false, ready: true, revision: 0 });
    const HEALTHY_ID = '11111111-1111-4111-8111-111111111111';
    const FAILED_ID = '22222222-2222-4222-8222-222222222222';
    const HEALTHY_SOURCE = { pluginId: 'happier.scm.forge.github', localId: 'github-forge' };
    const FAILED_SOURCE = { pluginId: 'happier.example.broken', localId: 'broken-source' };
    const seenInputs: Array<{ limit: number; sourcesKind: string; selectedIds?: string[] }> = [];
    let failedSourceRecovers = false;

    const host: TriageListWindowHostV1 = {
      async executeAction(_action, rawInput) {
        const input = rawInput as {
          limit: number;
          sources: { kind: 'allConfigured' } | { kind: 'selected'; sourceInstances: Array<{ sourceInstanceId: string }> };
        };
        const selectedIds = input.sources.kind === 'selected'
          ? input.sources.sourceInstances.map(s => s.sourceInstanceId)
          : undefined;
        seenInputs.push({ limit: input.limit, sourcesKind: input.sources.kind, ...(selectedIds ? { selectedIds } : {}) });

        const configuredSources = [
          { sourceInstanceId: HEALTHY_ID, configurationRowId: 'row-healthy', source: HEALTHY_SOURCE, available: true },
          { sourceInstanceId: FAILED_ID, configurationRowId: 'row-failed', source: FAILED_SOURCE, available: true },
        ];
        if (input.limit === 0) {
          return {
            v: 1,
            configuredSources,
            configuredSourcesStatus: 'complete',
            window: { v: 1, rows: [], lanes: [], coverage: 'complete', assembledAtMs: 1 },
          } satisfies TriageListEntriesResultV1;
        }
        const idsToScan = selectedIds ?? [HEALTHY_ID, FAILED_ID];
        const lanes: TriageListEntriesResultV1['window']['lanes'] = idsToScan.map(id => (
          id === HEALTHY_ID
            ? { sourceInstanceId: HEALTHY_ID, source: HEALTHY_SOURCE, health: { kind: 'walkFinished' }, exhausted: true }
            : failedSourceRecovers
              ? { sourceInstanceId: FAILED_ID, source: FAILED_SOURCE, health: { kind: 'walkFinished' }, exhausted: true }
              : {
                  sourceInstanceId: FAILED_ID,
                  source: FAILED_SOURCE,
                  health: { kind: 'failed', failure: { class: 'auth', code: 'auth_required', detail: 'Token expired' } },
                  exhausted: false,
                }
        ));
        return {
          v: 1,
          configuredSources,
          configuredSourcesStatus: 'complete',
          window: {
            v: 1,
            rows: [],
            lanes,
            coverage: failedSourceRecovers || !idsToScan.includes(FAILED_ID) ? 'complete' : 'partial',
            assembledAtMs: 1,
          },
        } satisfies TriageListEntriesResultV1;
      },
    };

    const lease = acquireTriageListWindow(host, scope, readiness);
    const owner = readTriageListWindowReadOwner(host, scope)!;
    let lastRefresh = Promise.resolve();
    const demand = vi.fn((trigger: TriageRefreshTriggerV1) => {
      lastRefresh = refreshTriageListWindow(trigger, host, scope);
      return lastRefresh;
    });
    try {
      const harness = render({ active: true, demand, readiness, readOwner: owner });
      await lastRefresh;
      await vi.waitFor(() => expect(owner.getSnapshot().pending).toBe('idle'));
      expect(demand).toHaveBeenCalledTimes(1);
      expect(owner.getSnapshot().freshness).toBe('stale');
      expect(owner.getSnapshot().sourcePasses?.[HEALTHY_ID]).toBe(1);
      seenInputs.length = 0;

      // BFCache hide -> restore (7a-warm-back-to-list) while FAILED_ID is still failing:
      // must NOT trigger a full refresh (no allConfigured roster re-enumeration / listScopeUnits,
      // and no rescan of HEALTHY_ID), and must ONLY refresh FAILED_ID.
      failedSourceRecovers = true;
      await harness.update({
        active: false,
        demand,
        readiness: { pending: false, ready: false, revision: 0 },
        readOwner: owner,
      });
      await harness.update({
        active: true,
        demand,
        readiness: { pending: false, ready: true, revision: 1 },
        readOwner: owner,
      });
      await vi.waitFor(() => expect(owner.getSnapshot().freshness).toBe('fresh'));

      // Full demand callback was NOT called a second time.
      expect(demand).toHaveBeenCalledTimes(1);
      // Zero allConfigured roster re-enumerations (limit: 0) and zero HEALTHY_ID scans.
      expect(seenInputs.some(input => input.sourcesKind === 'allConfigured')).toBe(false);
      expect(seenInputs).toEqual([
        { limit: expect.any(Number), sourcesKind: 'selected', selectedIds: [FAILED_ID] },
      ]);
      // HEALTHY_ID's pass number did NOT advance, so downstream session-links stay warm on 9a.
      expect(owner.getSnapshot().sourcePasses?.[HEALTHY_ID]).toBe(1);
    } finally {
      lease.release();
    }
  });

  it('does not trigger a full rescan on BFCache reconnect when warm fresh window has sourceAdmissionPending (deferred recovery belongs to store)', async () => {
    const owner = {
      getSnapshot: () => ({
        pending: 'idle',
        freshness: 'fresh',
        sourceAdmissionPending: true as const,
        passes: 1,
        window: { rows: [], lanes: [], coverage: 'partial', assembledAtMs: 1 },
      }),
    };
    const demand = vi.fn(async () => {});
    const harness = render({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 0 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();

    await harness.update({
      active: false,
      demand,
      readiness: { pending: false, ready: false, revision: 0 },
      readOwner: owner,
    });
    await harness.update({
      active: true,
      demand,
      readiness: { pending: false, ready: true, revision: 1 },
      readOwner: owner,
    });
    expect(demand).not.toHaveBeenCalled();
  });
});
