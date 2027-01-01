import { CORPUS_SOURCE_INSTANCES_COLLECTION } from '../../corpus/collections/definitions.js';
import { CORPUS_SOURCE_INSTANCES_INDEX_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../../corpus/collections/rows.js';
import { createAccountDataSourceRecordV1 } from '../../corpus/configuration/accountDataSources.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { PluginUiDataClient, PluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  TriageListEntriesInputV1Schema,
  TriageListEntriesResultV1Schema,
  type TriageListEntriesInputV1,
  type TriageListEntriesResultV1,
} from '../../actions/listEntriesProtocol.js';
import { createTriageListEntriesActionHandler } from '../../actions/listEntries.js';
import { createTriageReobserveEntryActionHandler } from '../../actions/reobserveEntry.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema } from '../../actions/reobserveEntryProtocol.js';
import type { TriageDataActionContext } from '../../actions/dataContext.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { getInternalTask, type TaskList } from '../../internalTasks/source.js';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { fixture as taskFixture, scope as inheritedTaskScope } from '../../internalTasks/taskGraph.test-support.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { normalizeTriageSourceSessionLinksCoverageV1, REVIEW_TRIAGE_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1 } from '../../reviews/source.js';
import { testkitLocator, testkitSnapshot, testkitViewer } from '../../corpus/testkit/observations.test-support.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1, MAX_TRIAGE_LIST_WINDOW_ROWS_V1 } from '../../projection/listWindow.js';
import { createTriageListWindowStore, type TriageListWindowStoreV1 } from '../../projection/listWindowStore.js';
import {
  acquireTriageListWindow,
  hasConfiguredSourceRosterChanged,
  loadMoreTriageListWindow,
  projectTriageListWindow,
  readTriageListWindowSnapshot,
  readTriageMountedWindowReadState,
  setTriageListWindowReadiness,
  refreshTriageListWindow,
  setTriageListWindowLens,
  subscribeToTriageListWindow,
  type TriageListWindowHostV1,
  type TriageListWindowLeaseV1,
} from './mountedWindow.js';
import {
  createTriageEphemeralSharedScopeFixture,
  createTriageEphemeralSharedScopeOriginFixture,
} from './ephemeralSharedScope.test-support.js';

/**
 * The scope of the mounted PRs & Issues window.
 *
 * The host-owned ephemeral scope, not a module realm or Host API identity,
 * names one Account + plugin + immutable generation. Separate artifacts share
 * the sole store through that scope. Distinct scopes remain isolated without
 * exposing Account identity to plugin code.
 */

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE_A = '11111111-1111-4111-8111-111111111111';
const INSTANCE_B = '22222222-2222-4222-8222-222222222222';

/**
 * The Host API is a genuine system boundary — a JSON transport into the host's
 * Action dispatcher — so it is the one thing replaced here. Each stub carries a
 * distinct configured source instance, which is what makes "whose rows are
 * these?" observable in the published snapshot.
 */
function createHostStub(
  sourceInstanceId: string,
  options: Readonly<{ paged?: boolean; configuredPaged?: boolean }> = {},
) {
  const calls: string[] = [];
  const inputs: TriageListEntriesInputV1[] = [];
  let gate: Promise<void> | null = null;
  let gateKind: 'all' | 'providerContinuation' | 'configuredContinuation' = 'all';
  let openGate: (() => void) | null = null;
  let rejectGate: ((error: Error) => void) | null = null;
  const result = (continued: boolean): TriageListEntriesResultV1 => ({
    v: 1,
    configuredSources: [{ sourceInstanceId, configurationRowId: sourceInstanceId, source: SOURCE, available: options.paged === true }],
    configuredSourcesStatus: 'complete',
    window: {
      v: 1,
      rows: [],
      // The configured source has no admitted contribution, so its lane is
      // named and unfinished rather than missing: coverage counts what the
      // window set out to ask.
      lanes: [{
        sourceInstanceId,
        source: SOURCE,
        health: options.paged === true
          ? continued
            ? { kind: 'walkFinished' }
            : { kind: 'partial', reason: 'test-page' }
          : { kind: 'unavailable' },
        exhausted: options.paged === true && continued,
      }],
      coverage: 'partial',
      ...(options.paged === true && !continued
        ? { continuations: [{ sourceInstanceId, pageLimit: 56, continuation: { v: 1, token: 'page-2' } }] }
        : {}),
      assembledAtMs: 1,
    },
  });
  const host: TriageListWindowHostV1 = Object.freeze({
    async executeAction(
      action: string,
      input: JsonValue,
      _options?: PluginCancellationOptions,
    ): Promise<unknown> {
      calls.push(action);
      const parsedInput = TriageListEntriesInputV1Schema.parse(input);
      inputs.push(parsedInput);
      const continued = (parsedInput.resume?.length ?? 0) > 0;
      const configuredContinuation = parsedInput.sources.kind === 'allConfigured'
        && parsedInput.sources.cursor !== undefined;
      if (gate && (
        gateKind === 'all'
        || (gateKind === 'providerContinuation' && continued)
        || (gateKind === 'configuredContinuation' && configuredContinuation)
      )) await gate;
      const response = result(continued);
      return (
        options.configuredPaged === true
        && parsedInput.sources.kind === 'allConfigured'
        && parsedInput.sources.cursor === undefined
          ? {
              ...response,
              configuredSourcesStatus: 'truncated',
              configuredSourcesNextCursor: 'configured-page-2',
            }
          : response
      ) as unknown as JsonValue;
    },
  });
  return {
    host,
    calls,
    inputs,
    /** Hold this stub's next passes open so a retirement can overtake them. */
    hold(): void {
      gateKind = 'all';
      gate = new Promise<void>((resolve, reject) => {
        openGate = resolve;
        rejectGate = reject;
      });
    },
    /** Hold only the next continuation-bearing provider read, not enumeration. */
    holdContinuation(): void {
      gateKind = 'providerContinuation';
      gate = new Promise<void>((resolve, reject) => {
        openGate = resolve;
        rejectGate = reject;
      });
    },
    /** Hold only a continued configured-source enumeration page. */
    holdConfiguredContinuation(): void {
      gateKind = 'configuredContinuation';
      gate = new Promise<void>((resolve, reject) => {
        openGate = resolve;
        rejectGate = reject;
      });
    },
    release(): void {
      openGate?.();
      gate = null;
      gateKind = 'all';
      openGate = null;
      rejectGate = null;
    },
    fail(): void {
      rejectGate?.(new Error('mounted client retired'));
      gate = null;
      gateKind = 'all';
      openGate = null;
      rejectGate = null;
    },
  };
}

const createSharedScope = createTriageEphemeralSharedScopeFixture;

it('binds the initial Tasks lens without producing work before the page view demands its one pass', async () => {
  const scope = createSharedScope();
  const h = createHostStub(INSTANCE_A, { paged: true });
  const lease = acquireTriageListWindow(h.host, scope);
  try {
    setTriageListWindowLens({ ...TRIAGE_LIST_DEFAULT_LENS_V1,
      filters: { ...TRIAGE_LIST_DEFAULT_LENS_V1.filters, tasks: 'mine' },
      tasks: { completedSinceMs: 100 },
    }, h.host, scope);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.inputs).toHaveLength(0);
    await refreshTriageListWindow('view', h.host, scope);
    expect(h.inputs.filter(input => input.limit > 0)).toHaveLength(1);
    expect(h.inputs).toHaveLength(2);
    expect(h.inputs.every(input => input.tasks?.completedSinceMs === 100)).toBe(true);
  } finally { lease.release(); }
});

/**
 * A surface that joined another scope's window also inherits that scope's
 * single-flight pass, so its own refresh never settles while the other is held
 * open. Bound the wait so that shows up as a statement about scope rather than
 * as a suite timeout.
 */
async function settles(work: Promise<void>, budgetMs = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('The refresh never settled; it is waiting on another scope pass.')),
      budgetMs,
    );
  });
  try {
    await Promise.race([work, budget]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function configuredInstanceIds(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope,
): readonly string[] {
  return readTriageListWindowSnapshot(host, scope).configuredSources.map(
    (summary) => summary.sourceInstanceId,
  );
}

const leases: TriageListWindowLeaseV1[] = [];

function acquire(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope,
): TriageListWindowLeaseV1 {
  const lease = acquireTriageListWindow(host, scope);
  leases.push(lease);
  return lease;
}

afterEach(() => {
  while (leases.length > 0) leases.pop()?.release();
});

it('uses the same mounted owner for a task completion window and restarts paging when its boundary changes', async () => {
  const scope = createSharedScope();
  const h = createHostStub(INSTANCE_A, { paged: true });
  acquire(h.host, scope);
  const lens = { ...TRIAGE_LIST_DEFAULT_LENS_V1, tasks: { completedSinceMs: 100 } };
  setTriageListWindowLens(lens, h.host, scope);
  await refreshTriageListWindow('manual', h.host, scope);
  expect(h.calls).toContain('tasks/list-v1');
  expect(h.inputs.filter(input => input.limit > 0).at(-1)).toMatchObject({ tasks: { completedSinceMs: 100 } });
  await loadMoreTriageListWindow(h.host, scope);
  expect(h.inputs.filter(input => input.limit > 0).at(-1)).toMatchObject({ tasks: { completedSinceMs: 100 }, resume: expect.any(Array) });
  setTriageListWindowLens({ ...lens, tasks: { completedSinceMs: 200 } }, h.host, scope);
  await refreshTriageListWindow('manual', h.host, scope);
  const restarted = h.inputs.filter(input => input.limit > 0).at(-1);
  expect(restarted).toMatchObject({ tasks: { completedSinceMs: 200 } });
  expect(restarted).not.toHaveProperty('resume');
  setTriageListWindowLens(TRIAGE_LIST_DEFAULT_LENS_V1, h.host, scope);
  await refreshTriageListWindow('manual', h.host, scope);
  expect(h.calls.at(-1)).toBe('entries/list-v1');
  expect(h.inputs.at(-1)).not.toHaveProperty('tasks');
});

describe('the mounted PRs & Issues window is scoped by its host-owned lifetime', () => {
  it('reads and subscribes to a window produced by an artifact with the original v1 shared shape', async () => {
    const lifetime = createTriageEphemeralSharedScopeOriginFixture();
    const scope = lifetime.forExecutionOrigin('mixed-artifacts');
    const first = createHostStub(INSTANCE_A, { paged: true });
    const second = createHostStub(INSTANCE_B);
    // Primary basis: 5953e70e60cb31d3f7ca40c57b078df58f2007ce
    // (aa8da0daee^), mountedWindow.ts:66. Its v1 value exposed only
    // store/registerClient; readiness was never shared by that producer.
    const clients = new Map<TriageListWindowHostV1, number>();
    const store = createTriageListWindowStore({
      readEntries: async (input, options) => {
        const client = clients.keys().next().value;
        if (!client) throw new Error('No live legacy client');
        return TriageListEntriesResultV1Schema.parse(await client.executeAction('entries/list-v1', input, options));
      },
      nowMs: () => Date.now(),
    });
    const original = scope.acquire('triage.list-window.v1', () => ({
      value: { store, registerClient(client: TriageListWindowHostV1) {
        clients.set(client, (clients.get(client) ?? 0) + 1);
        let registered = true;
        return () => {
          if (!registered) return;
          registered = false;
          const remaining = (clients.get(client) ?? 1) - 1;
          if (remaining > 0) clients.set(client, remaining);
          else clients.delete(client);
        };
      } },
      retainWhenIdle: true,
      dispose: () => { clients.clear(); store.dispose(); },
    }));
    if (!original) throw new Error('Expected the original shared producer');
    const unregisterFirst = original.value.registerClient(first.host);
    vi.resetModules();
    const reader = await import('./mountedWindow.js');
    const lease = reader.acquireTriageListWindow(second.host, scope, { pending: true, revision: 0 });
    const notified = vi.fn();
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = reader.subscribeToTriageListWindow(second.host, notified, scope);
      reader.setTriageListWindowReadiness(second.host, scope, { pending: false, ready: true, revision: 1 });
      const before = reader.readTriageMountedWindowReadState(second.host, scope);
      expect(before.readiness).toBeNull();
      expect(reader.readTriageMountedWindowReadState(second.host, scope)).toBe(before);
      await Promise.all([store.refresh('view'), reader.refreshTriageListWindow('view', second.host, scope)]);
      expect(first.inputs.filter(input => input.limit > 0)).toHaveLength(1);
      expect(second.calls).toHaveLength(0);
      expect(notified).toHaveBeenCalled();
      const after = reader.readTriageMountedWindowReadState(second.host, scope);
      expect(after.snapshot).toBe(store.getSnapshot());
      expect(after.snapshot.configuredSources.map(source => source.sourceInstanceId)).toEqual([INSTANCE_A]);
      expect(after).not.toBe(before);
      expect(reader.readTriageMountedWindowReadState(second.host, scope)).toBe(after);
      lease.release();
      expect(store.getSnapshot()).toBe(after.snapshot);
    } finally {
      unsubscribe?.(); lease.release(); unregisterFirst(); original.release(); lifetime.retire();
    }
  }, 60_000);

  it('keeps the original reader contract when a newer artifact produced the shared window', async () => {
    const lifetime = createTriageEphemeralSharedScopeOriginFixture();
    const scope = lifetime.forExecutionOrigin('mixed-artifacts');
    const first = createHostStub(INSTANCE_A);
    const originalReader = createHostStub(INSTANCE_B, { paged: true });
    const firstLease = acquireTriageListWindow(first.host, scope, { pending: true, revision: 0 });
    const original = scope.acquire<Readonly<{
      store: TriageListWindowStoreV1;
      registerClient(host: TriageListWindowHostV1): () => void;
    }>>('triage.list-window.v1', () => { throw new Error('The newer producer owns this slot'); });
    if (!original) throw new Error('Expected the shared window');
    const unregister = original.value.registerClient(originalReader.host);
    const notified = vi.fn();
    const unsubscribe = original.value.store.subscribe(notified);
    let readerLease: TriageListWindowLeaseV1 | undefined;
    try {
      firstLease.release();
      readerLease = acquireTriageListWindow(first.host, scope, { pending: false, ready: true, revision: 1 });
      expect(readTriageMountedWindowReadState(first.host, scope).readiness).toBeNull();
      await Promise.all([original.value.store.refresh('view'), refreshTriageListWindow('view', first.host, scope)]);
      expect(originalReader.inputs.filter(input => input.limit > 0)).toHaveLength(1);
      expect(first.calls).toHaveLength(0);
      expect(notified).toHaveBeenCalled();
      expect(readTriageListWindowSnapshot(first.host, scope)).toBe(original.value.store.getSnapshot());
    } finally {
      unsubscribe(); readerLease?.release(); firstLease.release(); unregister(); original.release(); lifetime.retire();
    }
  });

  it('forwards readiness from the actual read client and ignores another artifact without acquiring data', () => {
    const first = createHostStub(INSTANCE_A);
    const second = createHostStub(INSTANCE_B);
    const scope = createSharedScope();
    const pending = Object.freeze({ pending: true, revision: 0 });
    const ready = Object.freeze({ pending: false, revision: 1 });
    const firstLease = acquireTriageListWindow(first.host, scope, pending);
    leases.push(firstLease, acquireTriageListWindow(second.host, scope, ready));
    expect(readTriageMountedWindowReadState(second.host, scope).readiness).toBe(pending);
    setTriageListWindowReadiness(second.host, scope, Object.freeze({ pending: false, revision: 2 }));
    expect(readTriageMountedWindowReadState(second.host, scope).readiness).toBe(pending);
    setTriageListWindowReadiness(first.host, scope, ready);
    expect(readTriageMountedWindowReadState(second.host, scope).readiness).toBe(ready);
    firstLease.release();
    expect(readTriageMountedWindowReadState(second.host, scope).readiness).toEqual({ pending: false, revision: 2 });
    expect(first.calls).toHaveLength(0);
    expect(second.calls).toHaveLength(0);
  });

  it('retains the last observation when the final client retires instead of manufacturing re-admission', () => {
    const first = createHostStub(INSTANCE_A);
    const scope = createSharedScope();
    const pending = Object.freeze({ pending: true, revision: 0 });
    const lease = acquireTriageListWindow(first.host, scope, pending);
    const observer = scope.acquire<Readonly<{ readState(): Readonly<{ readiness: typeof pending }> }>>('triage.list-window.v1', () => {
      throw new Error('The mounted window already owns the slot');
    });
    if (!observer) throw new Error('Expected the current shared slot');
    try {
      lease.release();
      expect(observer.value.readState().readiness).toBe(pending);
      expect(first.calls).toHaveLength(0);
    } finally { observer.release(); }
  });


  it('does not let a second Account join the first Account window', async () => {
    const accountA = createHostStub(INSTANCE_A);
    const accountB = createHostStub(INSTANCE_B);
    const scopeA = createSharedScope();
    const scopeB = createSharedScope();

    acquire(accountA.host, scopeA);
    await refreshTriageListWindow('view', accountA.host, scopeA);
    expect(configuredInstanceIds(accountA.host, scopeA)).toEqual([INSTANCE_A]);

    acquire(accountB.host, scopeB);
    await refreshTriageListWindow('view', accountB.host, scopeB);

    // The second surface reached its own host, not the first acquisition's.
    expect(accountB.calls.length).toBeGreaterThan(0);
    expect(configuredInstanceIds(accountB.host, scopeB)).toEqual([INSTANCE_B]);
    // ...and neither window observed the other's configured sources.
    expect(configuredInstanceIds(accountA.host, scopeA)).toEqual([INSTANCE_A]);
  });

  it('keeps a retired Account scope late pass out of another Account scope', async () => {
    const accountA = createHostStub(INSTANCE_A);
    const accountB = createHostStub(INSTANCE_B);
    const scopeA = createSharedScope();
    const scopeB = createSharedScope();

    accountA.hold();
    const retiring = acquire(accountA.host, scopeA);
    const latePass = refreshTriageListWindow('view', accountA.host, scopeA);

    acquire(accountB.host, scopeB);
    retiring.release();

    await settles(refreshTriageListWindow('view', accountB.host, scopeB));
    expect(configuredInstanceIds(accountB.host, scopeB)).toEqual([INSTANCE_B]);

    accountA.release();
    await latePass;
    await Promise.resolve();

    expect(configuredInstanceIds(accountB.host, scopeB)).toEqual([INSTANCE_B]);
    // The retired Account scope is gone rather than left readable.
    expect(readTriageListWindowSnapshot(accountA.host, scopeA).configuredSources).toEqual([]);
  });

  it('shares the exact store across shell and picker artifact realms', async () => {
    // This file's static import is already one loaded artifact realm. Resetting
    // once and importing again creates the independent picker realm the
    // contract needs to prove; resetting and importing twice paid for two full
    // graph resolutions without making the realms any more independent.
    const shellRealm = {
      acquireTriageListWindow,
      loadMoreTriageListWindow,
      readTriageListWindowSnapshot,
      refreshTriageListWindow,
      setTriageListWindowLens,
    };
    vi.resetModules();
    const pickerRealm = await import('./mountedWindow.js');
    expect(shellRealm.acquireTriageListWindow).not.toBe(pickerRealm.acquireTriageListWindow);

    const scope = createSharedScope();
    const shellHost = createHostStub(INSTANCE_A, { paged: true });
    const pickerHost = createHostStub(INSTANCE_A);
    const shellLease = shellRealm.acquireTriageListWindow(shellHost.host, scope);
    const pickerLease = pickerRealm.acquireTriageListWindow(pickerHost.host, scope);
    await shellRealm.refreshTriageListWindow('view', shellHost.host, scope);

    const shellSnapshot = shellRealm.readTriageListWindowSnapshot(shellHost.host, scope);
    expect(shellSnapshot.configuredSources).toHaveLength(1);
    expect(shellSnapshot.loadMore).toEqual({ kind: 'available' });
    expect(pickerRealm.readTriageListWindowSnapshot(pickerHost.host, scope)).toBe(shellSnapshot);
    expect(shellHost.calls.length).toBeGreaterThan(0);
    expect(pickerHost.calls).toEqual([]);

    await pickerRealm.loadMoreTriageListWindow(pickerHost.host, scope);
    const afterPaging = shellRealm.readTriageListWindowSnapshot(shellHost.host, scope);
    expect(afterPaging).toBe(pickerRealm.readTriageListWindowSnapshot(pickerHost.host, scope));
    expect(afterPaging.loadMore).toEqual({ kind: 'exhausted' });

    const readsBeforeLens = shellHost.calls.length;
    pickerRealm.setTriageListWindowLens({
      ...TRIAGE_LIST_DEFAULT_LENS_V1,
      query: 'only-in-picker',
    }, pickerHost.host, scope);
    const afterLens = shellRealm.readTriageListWindowSnapshot(shellHost.host, scope);
    // This empty retained window has the same local result under the new
    // text; changing it neither invalidates coverage nor starts acquisition.
    expect(afterLens).toBe(afterPaging);
    expect(afterLens.loadMore).toEqual({ kind: 'exhausted' });
    expect(shellHost.calls).toHaveLength(readsBeforeLens);
    expect(afterLens).toBe(pickerRealm.readTriageListWindowSnapshot(pickerHost.host, scope));

    shellLease.release();
    expect(pickerRealm.readTriageListWindowSnapshot(pickerHost.host, scope)).toBe(afterLens);
    pickerLease.release();
    expect(pickerRealm.readTriageListWindowSnapshot(pickerHost.host, scope)).toMatchObject({
      freshness: 'unknown',
      configuredSources: [],
    });
  }, 60_000);

  it('shares one window across execution origins and restarts paging after its active origin retires', async () => {
    const shellRealm = {
      acquireTriageListWindow,
      loadMoreTriageListWindow,
      readTriageListWindowSnapshot,
      refreshTriageListWindow,
    };
    vi.resetModules();
    const pickerRealm = await import('./mountedWindow.js');
    const originScopes = createTriageEphemeralSharedScopeOriginFixture();
    const shellScope = originScopes.forExecutionOrigin('daemon-a');
    const pickerScope = originScopes.forExecutionOrigin('daemon-b');
    const shell = createHostStub(INSTANCE_A, { paged: true });
    const picker = createHostStub(INSTANCE_A, { paged: true });
    const shellLease = shellRealm.acquireTriageListWindow(shell.host, shellScope);
    const pickerLease = pickerRealm.acquireTriageListWindow(picker.host, pickerScope);

    await shellRealm.refreshTriageListWindow('view', shell.host, shellScope);

    const sharedSnapshot = shellRealm.readTriageListWindowSnapshot(shell.host, shellScope);
    expect(sharedSnapshot.loadMore).toEqual({ kind: 'available' });
    expect(pickerRealm.readTriageListWindowSnapshot(picker.host, pickerScope)).toBe(sharedSnapshot);
    expect(picker.inputs).toEqual([]);

    shell.holdContinuation();
    const interruptedAppend = shellRealm.loadMoreTriageListWindow(shell.host, shellScope);
    await vi.waitFor(() => {
      expect(shell.inputs.some((input) => (input.resume?.length ?? 0) > 0)).toBe(true);
    }, { timeout: 5_000, interval: 10 });
    shellLease.release();
    shell.fail();
    await settles(interruptedAppend);

    const replacementScans = picker.inputs.filter((input) => input.limit > 0);
    expect(replacementScans.length).toBeGreaterThan(0);
    expect(replacementScans.every((input) => input.resume === undefined)).toBe(true);
    expect(pickerRealm.readTriageListWindowSnapshot(picker.host, pickerScope).loadMore).toEqual({
      kind: 'available',
    });

    await pickerRealm.loadMoreTriageListWindow(picker.host, pickerScope);
    const resumed = picker.inputs.filter((input) => input.limit > 0).at(-1);
    expect(resumed?.resume).toHaveLength(1);
    pickerLease.release();
  }, 60_000);

  it('does not send a configured-source cursor through a replacement execution origin', async () => {
    const originScopes = createTriageEphemeralSharedScopeOriginFixture();
    const originAScope = originScopes.forExecutionOrigin('daemon-a');
    const originBScope = originScopes.forExecutionOrigin('daemon-b');
    const originA = createHostStub(INSTANCE_A, { configuredPaged: true });
    const originB = createHostStub(INSTANCE_A);
    originA.holdConfiguredContinuation();
    const originALease = acquire(originA.host, originAScope);
    acquire(originB.host, originBScope);

    const interruptedEnumeration = refreshTriageListWindow('view', originA.host, originAScope);
    await vi.waitFor(() => {
      expect(originA.inputs.some((input) => (
        input.sources.kind === 'allConfigured' && input.sources.cursor !== undefined
      ))).toBe(true);
    }, { timeout: 5_000, interval: 10 });
    originALease.release();
    originA.fail();
    await settles(interruptedEnumeration);

    const replacementEnumeration = originB.inputs.filter(
      (input) => input.sources.kind === 'allConfigured',
    );
    expect(replacementEnumeration.length).toBeGreaterThan(0);
    expect(replacementEnumeration.every((input) => (
      input.sources.kind === 'allConfigured' && input.sources.cursor === undefined
    ))).toBe(true);
  });

  it('does not manufacture an artifact-local store when the renderer lacks the host scope', async () => {
    const host = createHostStub(INSTANCE_A);
    const lease = acquireTriageListWindow(host.host, null);
    await refreshTriageListWindow('view', host.host, null);

    expect(host.calls).toEqual([]);
    expect(readTriageListWindowSnapshot(host.host, null)).toMatchObject({
      freshness: 'unknown',
      configuredSources: [],
    });
    lease.release();
  });

  it('does not read the old scope while the same host object joins a replacement scope', async () => {
    const host = createHostStub(INSTANCE_A);
    const scopeA = createSharedScope();
    const scopeB = createSharedScope();
    const leaseA = acquireTriageListWindow(host.host, scopeA);
    await refreshTriageListWindow('view', host.host, scopeA);
    expect(readTriageListWindowSnapshot(host.host, scopeA).configuredSources).toHaveLength(1);

    const leaseB = acquireTriageListWindow(host.host, scopeB);
    expect(readTriageListWindowSnapshot(host.host, scopeB)).toMatchObject({
      freshness: 'unknown',
      configuredSources: [],
    });
    leaseA.release();
    leaseB.release();
  });

  it('finishes a safe shared read through a live artifact when its first client retires', async () => {
    const scope = createSharedScope();
    const shell = createHostStub(INSTANCE_A);
    const picker = createHostStub(INSTANCE_A);
    shell.hold();
    const shellLease = acquireTriageListWindow(shell.host, scope);
    const pickerLease = acquireTriageListWindow(picker.host, scope);

    const pass = refreshTriageListWindow('view', shell.host, scope);
    shellLease.release();
    shell.fail();
    await settles(pass);

    expect(picker.calls.length).toBeGreaterThan(0);
    expect(configuredInstanceIds(picker.host, scope)).toEqual([INSTANCE_A]);
    pickerLease.release();
  });
});


it('pushes into both Task projections and defers idle changes until the next live lease', async () => {
  const lifetime = createTriageEphemeralSharedScopeOriginFixture();
  const scope = lifetime.forExecutionOrigin('fixture');
  let state: 'started' | 'canceled' = 'started';
  let reads = 0;
  let listener: (() => void) | undefined;
  const watchAccountData: PluginUiDataClient['watchAccountData'] = async (selection, next) => {
    if (selection.kind !== 'internalTasks') return { dispose() {} };
    listener = next;
    return { dispose() { listener = undefined; } };
  };
  const data = { watchAccountData };
  const host: TriageListWindowHostV1 = { async executeAction() {
    reads++;
    return TriageListEntriesResultV1Schema.parse({ v: 1,
      configuredSources: [{ sourceInstanceId: INSTANCE_A, configurationRowId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, available: true }],
      configuredSourcesStatus: 'complete', window: { v: 1, coverage: 'complete', assembledAtMs: reads,
        rows: [{ entryRef: { source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal', entryId: 'task-a' },
          lane: '1-open', sortAtMs: 1, presence: { kind: 'present', observedAtMs: reads },
          selected: { kind: 'selected', sourceInstanceId: INSTANCE_A, reason: 'onlyPresent' },
          observation: { sourceInstanceId: INSTANCE_A, observedAtMs: reads, outcome: { kind: 'present',
            locator: testkitLocator(), snapshot: testkitSnapshot({ title: 'Externally changed task',
              state: state === 'started' ? { presentation: 'active', stage: 'started', nativeLabel: 'In progress' }
                : { presentation: 'closed', completionReason: 'canceled', nativeLabel: 'Canceled' } }), viewer: testkitViewer() } },
          otherObservations: [], observedByCount: 1 }],
        lanes: [{ sourceInstanceId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, health: { kind: 'walkFinished' }, exhausted: true }],
      } });
  } };
  const otherHost: TriageListWindowHostV1 = { executeAction: host.executeAction };
  const first = acquireTriageListWindow(host, scope, undefined, data);
  const second = acquireTriageListWindow(otherHost, scope, undefined, data);
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(readTriageListWindowSnapshot(host, scope).window?.rows[0]?.observations[0]?.outcome).toMatchObject({ snapshot: { state: { stage: 'started' } } });
    const before = reads;
    state = 'canceled'; // another writer changed the genuine Action boundary's next answer
    listener?.();
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).window?.rows[0]?.observations[0]?.outcome)
      .toMatchObject({ snapshot: { state: { completionReason: 'canceled' } } }));
    expect(readTriageListWindowSnapshot(otherHost, scope)).toBe(readTriageListWindowSnapshot(host, scope));
    expect(reads - before).toBe(1);
    first.release();
    second.release();
    state = 'started';
    listener?.();
    expect(reads - before).toBe(1);

    const reopened = acquireTriageListWindow(host, scope, undefined, data);
    try {
      await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).window?.rows[0]?.observations[0]?.outcome)
        .toMatchObject({ snapshot: { state: { stage: 'started' } } }));
      expect(reads - before).toBe(2);
    } finally { reopened.release(); }
  } finally { first.release(); second.release(); lifetime.retire(); }
  expect(listener).toBeUndefined();
});


const inheritedTask = (id: string, fields: Partial<Parameters<typeof createTodoItemV1>[0]> = {}) =>
  createTodoItemV1({ id, title: id, ...fields }, 1);

/** The real Tasks window over real stored Tasks; `push` is another device's single change. */
async function openTaskWindow(records: readonly ReturnType<typeof createTodoItemV1>[]) {
  const scope = createSharedScope();
  const tasks = await taskFixture(undefined, new Map(records.map(value => [`todo.${value.id}`, { value, version: 1 }])));
  const { collections } = createTestkitCorpusCollections();
  let listener: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
  const data: Pick<PluginUiDataClient, 'watchAccountData'> = { async watchAccountData(selection, next) {
    if (selection.kind === 'internalTasks') listener = next;
    return { dispose() {} };
  } };
  const reads: string[] = [];
  const home = { unreachable: false };
  const host: TriageListWindowHostV1 = { async executeAction(action, input) {
    const context = {
      signal: new AbortController().signal,
      accountScope: inheritedTaskScope,
      services: {
        storage: { account: { collection: () => collections.sourceInstances } },
        targetedContributions: { observeForSelf: () => ({ dispose() {}, readCurrent: async () => ({
          contributions: [{
            contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
            descriptor: PLUGIN_MANIFEST.contributes.targetedPluginContributions
              .find(candidate => candidate.id === INTERNAL_TASK_SOURCE_V1.localId)?.descriptor,
            operations: { get: { role: 'get' }, scan: { role: 'scan' } },
          }],
        }) }) },
        actions: {
          executeAdmittedTargetedOperation: async (_operation: unknown, getInput: Parameters<typeof getInternalTask>[0]) =>
            getInternalTask(getInput, context),
          execute: async (id: string, address: { parent?: unknown }) => {
            if (id === 'tasks.internal.read') reads.push('exact');
            if (id === 'tasks.internal.list') reads.push(address.parent === undefined ? 'whole' : 'children');
            if (home.unreachable) return { status: 'failed', reason: 'server_unreachable' };
            return tasks.execute(id, address);
          },
        },
      },
    } as unknown as TriageDataActionContext;
    return action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1
      ? createTriageReobserveEntryActionHandler()(TriageReobserveEntryInputV1Schema.parse(input), context)
      : createTriageListEntriesActionHandler({ taskOnly: true })(TriageListEntriesInputV1Schema.parse(input), context);
  } };
  const lease = acquireTriageListWindow(host, scope, undefined, data);
  setTriageListWindowLens({ ...TRIAGE_LIST_DEFAULT_LENS_V1, tasks: { completedSinceMs: 0 } }, host, scope);
  const row = (id: string) => readTriageListWindowSnapshot(host, scope).window?.rows.find(value => value.entryRef.entryId === id);
  const push = (taskId: string) => listener?.({ kind: 'internalTasks', accountId: inheritedTaskScope.accountId,
    tasks: [{ ownerAccountId: inheritedTaskScope.accountId, taskId }] });
  return { scope, host, lease, tasks, reads, home, row, push };
}

it('finds a job part past the loaded Tasks page without a new read for each search edit', async () => {
  const partCount = MAX_TRIAGE_LIST_WINDOW_ROWS_V1 * 2;
  const records = [
    inheritedTask('job', { group: true, createdBy: inheritedTaskScope.accountId }),
    ...Array.from({ length: partCount }, (_, index) => inheritedTask(`part-${index}`, { parentId: 'job' })),
    inheritedTask('card-payments', { parentId: 'job', title: 'Card payments reconciliation' }),
  ];
  const { scope, host, lease, tasks, reads, row } = await openTaskWindow(records);
  const lens = { ...TRIAGE_LIST_DEFAULT_LENS_V1, tasks: { completedSinceMs: 0 } };
  const search = (query: string) => setTriageListWindowLens({ ...lens, query }, host, scope);
  const snapshot = () => readTriageListWindowSnapshot(host, scope);
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(snapshot().window?.lanes[0]?.health).toMatchObject({ kind: 'partial', reason: 'internalTasksFoldedSuffix' });
    expect(row('card-payments')).toBeUndefined();
    expect(reads).toEqual(['whole']);

    search('card');
    search('card pay');
    await vi.waitFor(() => {
      expect(row('card-payments')?.content?.outcome.snapshot).toMatchObject({
        title: 'Card payments reconciliation', relations: { parent: { entryId: 'job' } },
      });
      expect(snapshot().window?.coverage).toBe('complete');
    });
    expect(reads).toEqual(['whole', 'whole', 'whole']);

    search('no such part');
    expect(snapshot().window?.rows).toEqual([]);
    expect(snapshot().loadMore?.kind).toBe('exhausted');
    search('reconciliation');
    expect(row('card-payments')).toBeDefined();
    expect(reads).toEqual(['whole', 'whole', 'whole']);
  } finally { lease.release(); await tasks.kit.dispose(); }
});

it('keeps a listed Task as it was read when the read after a push fails, and takes the next answer', async () => {
  const { scope, host, lease, tasks, reads, home, row, push } = await openTaskWindow([inheritedTask('jam')]);
  const outcome = () => row('jam')?.observations[0]?.outcome;
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(outcome()).toMatchObject({ kind: 'present', snapshot: { title: 'jam' } });
    expect(await tasks.execute('tasks.internal.edit', { taskId: 'jam', fields: { title: 'Tall jars' } })).toMatchObject({ status: 'applied' });
    reads.length = 0;
    home.unreachable = true;
    push('jam');
    await vi.waitFor(() => expect(reads).toEqual(['exact', 'children']));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(outcome()).toMatchObject({ kind: 'present', snapshot: { title: 'jam' } });
    home.unreachable = false;
    push('jam');
    await vi.waitFor(() => expect(outcome()).toMatchObject({ kind: 'present', snapshot: { title: 'Tall jars' } }));
  } finally { lease.release(); await tasks.kit.dispose(); }
});

it('reconciles inherited Task readiness and relations on single remote pushes', async () => {
  const records = [
    inheritedTask('job', { group: true }), inheritedTask('phase', { group: true, parentId: 'job' }),
    inheritedTask('leaf', { parentId: 'phase' }), inheritedTask('destination', { group: true }),
    inheritedTask('blocker'), inheritedTask('dependent', { blockedBy: ['blocker'] }), inheritedTask('unrelated'),
  ];
  const { scope, host, lease, tasks, reads, row, push } = await openTaskWindow(records);
  const snapshot = (id: string) => row(id)?.content?.outcome.snapshot;
  const change = async (id: string, action: string, input: object, check: () => void, expectedReads: string[]) => {
    expect(await tasks.execute(action, { taskId: id, ...input })).toMatchObject({ status: 'applied' });
    reads.length = 0;
    push(id);
    await vi.waitFor(() => {
      try { check(); } catch (error) {
        throw new Error(`Observed reads: ${reads.join(', ')}`, { cause: error });
      }
    });
    expect(reads).toEqual(expectedReads);
  };
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(reads).toEqual(['whole']);
    expect(snapshot('dependent')?.taskReadiness).toMatchObject({ ready: false });
    expect(snapshot('leaf')?.relations?.parent?.entryId).toBe('phase');
    const unaffected = row('unrelated');
    const edit = 'tasks.internal.edit';
    await change('job', edit, { fields: { hold: { reason: 'Pause remote work' } } }, () => {
      for (const id of ['job', 'phase', 'leaf']) expect(snapshot(id)?.taskReadiness).toMatchObject({ ready: false, reason: 'on_hold', taskId: 'job' });
    }, ['whole']);
    await change('job', edit, { fields: { hold: null } }, () => {
      for (const id of ['job', 'phase']) expect(snapshot(id)?.taskReadiness).toEqual({ ready: false, reason: 'task_group' });
      expect(snapshot('leaf')?.taskReadiness).toEqual({ ready: true });
    }, ['whole']);
    await change('blocker', 'tasks.internal.transition', { state: 'completed' }, () => {
      expect(snapshot('dependent')?.taskReadiness).toMatchObject({ ready: true });
    }, ['whole']);
    await change('leaf', edit, { fields: { parentId: 'destination' } }, () => {
      expect(snapshot('leaf')?.relations?.parent?.entryId).toBe('destination');
      expect(snapshot('phase')?.relations?.children?.total).toBe(0);
      expect(snapshot('destination')?.relations?.children?.entries.map(child => child.entryId)).toEqual(['leaf']);
    }, ['exact', 'children', 'whole']);
    // The remote device deleted the now-empty phase at the persistence boundary.
    tasks.rows.delete('todo.phase');
    reads.length = 0;
    push('phase');
    await vi.waitFor(() => {
      expect(row('phase')).toBeUndefined();
      expect(snapshot('job')?.relations?.children?.total).toBe(0);
    });
    expect(reads).toEqual(['exact', 'children', 'whole']);
    expect(row('unrelated')).toBe(unaffected);
    await change('unrelated', edit, { fields: { title: 'Renamed' } }, () => {
      expect(snapshot('unrelated')?.title).toBe('Renamed');
    }, ['exact', 'children']);
  } finally { lease.release(); await tasks.kit.dispose(); }
});

it('keeps every job in the list when a Task inside one of them changes that the list had not loaded', async () => {
  const pieces = Array.from({ length: 120 }, (_, at) => ({ ...inheritedTask(`piece-${at}`, { parentId: 'job' }), updatedAt: 100 }));
  const { lease, tasks, reads, scope, host, row, push } = await openTaskWindow([
    inheritedTask('job', { group: true }), inheritedTask('own'), ...pieces]);
  const listed = () => readTriageListWindowSnapshot(host, scope).window?.rows.map(value => value.entryRef.entryId).sort();
  try {
    await refreshTriageListWindow('view', host, scope);
    const before = listed();
    const unloaded = pieces.find(piece => !before?.includes(piece.id))!.id;
    expect(before).toEqual(expect.arrayContaining(['job', 'own']));
    expect(await tasks.execute('tasks.internal.transition', { taskId: unloaded, state: 'completed' })).toMatchObject({ status: 'applied' });
    reads.length = 0;
    push(unloaded);
    await vi.waitFor(() => expect(reads).toEqual(['exact', 'children', 'whole']));
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).pending).toBe('idle'));
    expect(row(unloaded)).toBeUndefined();
    expect(listed()).toEqual(before);
  } finally { lease.release(); await tasks.kit.dispose(); }
});

it('updates the Tasks of a Session on exact Task link, unlink, claim and removal pushes', async () => {
  const scope = createSharedScope();
  const taskScope = { accountId: 'account-a', serverId: 'home-a' };
  const selectedSession = { ...taskScope, sessionId: 'session-a' };
  const link = { title: 'Session', linkedAt: 12, session: selectedSession };
  const task = { id: 'task-a', ownerAccountId: taskScope.accountId, title: 'First Task',
    state: 'unstarted', done: false, createdAt: 1, updatedAt: 10, version: 1 } as const;
  const unrelated = { ...task, id: 'task-b', title: 'Second Task', linkedSessions: { 'session-a': link } };
  let current: TaskList['todos'][number] | null = task;
  const { collections } = createTestkitCorpusCollections();
  let listener: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
  let inventories = 0;
  let exactReads = 0;
  const data: Pick<PluginUiDataClient, 'watchAccountData'> = { async watchAccountData(selection, next) {
    if (selection.kind === 'internalTasks') listener = next;
    return { dispose() {} };
  } };
  const host: TriageListWindowHostV1 = { async executeAction(action, input) {
    const context = {
      signal: new AbortController().signal,
      accountScope: taskScope,
      services: {
        storage: { account: { collection: () => collections.sourceInstances } },
        targetedContributions: { observeForSelf: () => ({ dispose() {}, readCurrent: async () => ({
          contributions: [{
            contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
            descriptor: PLUGIN_MANIFEST.contributes.targetedPluginContributions
              .find(candidate => candidate.id === INTERNAL_TASK_SOURCE_V1.localId)?.descriptor,
            operations: { get: { role: 'get' }, scan: { role: 'scan' } },
          }],
        }) }) },
        actions: {
          executeAdmittedTargetedOperation: async (_operation: unknown, getInput: Parameters<typeof getInternalTask>[0]) =>
            getInternalTask(getInput, context),
          execute: async (id: string, address: { parent?: unknown; taskId?: string }) => {
            if (id === 'tasks.internal.read') {
              expect(address.taskId).toBe(task.id);
              exactReads++;
              return current === null ? { status: 'refused', reason: 'task_not_found' } : { status: 'applied', scope: taskScope, todo: current };
            }
            if (id !== 'tasks.internal.list') throw new Error(`Unexpected Task Action ${id}`);
            if (address.parent === undefined) inventories++;
            return { status: 'ok', scope: taskScope, undoneOrder: [], completedOrder: [],
              todos: address.parent !== undefined ? [] : current === null ? [unrelated] : [current, unrelated] };
          },
        },
      },
    } as unknown as TriageDataActionContext;
    return action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1
      ? createTriageReobserveEntryActionHandler()(TriageReobserveEntryInputV1Schema.parse(input), context)
      : createTriageListEntriesActionHandler()(TriageListEntriesInputV1Schema.parse(input), context);
  } };
  const lease = acquireTriageListWindow(host, scope, undefined, data);
  const snapshot = () => readTriageListWindowSnapshot(host, scope);
  const workIds = () => (snapshot().taskProjection?.entries ?? []).filter(({ claim, result }) =>
    claim?.attemptBinding.sessionId === selectedSession.sessionId
      || (result.kind !== 'failed' && result.links.some(entry => entry.sessionId === selectedSession.sessionId)))
    .map(entry => entry.entryRef.entryId).sort();
  const push = (value: typeof current) => {
    current = value;
    listener?.({ kind: 'internalTasks', accountId: taskScope.accountId,
      tasks: [{ ownerAccountId: taskScope.accountId, taskId: task.id }] });
  };
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(workIds()).toEqual([unrelated.id]);
    push({ ...task, version: 2, updatedAt: 11, linkedSessions: { 'session-a': link } });
    await vi.waitFor(() => expect(workIds()).toEqual([task.id, unrelated.id]));
    push({ ...task, version: 3, updatedAt: 12 });
    await vi.waitFor(() => expect(workIds()).toEqual([unrelated.id]));
    // The row's activity clears only on a reading that covers the Task: "no links", not "links unread".
    const reread = snapshot().taskProjection?.entries.find(entry => entry.entryRef.entryId === task.id);
    expect(reread && normalizeTriageSourceSessionLinksCoverageV1(reread.result)).toMatchObject({ kind: 'complete', links: [] });
    const attemptBinding = { sessionId: selectedSession.sessionId, runId: 'run-a' };
    push({ ...task, version: 4, updatedAt: 13, attemptBinding, claimedAt: 13 });
    await vi.waitFor(() => expect(workIds()).toEqual([task.id, unrelated.id]));
    expect(snapshot().taskProjection?.entries.find(entry => entry.entryRef.entryId === task.id)?.claim)
      .toEqual({ attemptBinding, claimedAt: 13, version: 4 });
    push(null);
    await vi.waitFor(() => expect(snapshot().taskProjection?.entries.map(entry => entry.entryRef.entryId)).toEqual([unrelated.id]));
    expect(workIds()).toEqual([unrelated.id]);
    expect(inventories).toBe(1);
    expect(exactReads).toBe(4);
  } finally { lease.release(); }
});

it.each([
  { ownerAccountId: 'viewer', retireCreator: false },
  { ownerAccountId: 'owner', retireCreator: false },
  { ownerAccountId: 'viewer', retireCreator: true },
  { ownerAccountId: 'owner', retireCreator: true },
])('reconciles qualified $ownerAccountId Task pushes without list-page reads (creator retired: $retireCreator)', async ({ ownerAccountId, retireCreator }) => {
  const generation = createTriageEphemeralSharedScopeOriginFixture();
  let creatorCurrent = true;
  const creatorScope = generation.forExecutionOrigin('account', () => creatorCurrent);
  const scope = generation.forExecutionOrigin('account');
  let listener: ((change?: { kind: 'internalTasks'; accountId: string; tasks: { ownerAccountId: string; taskId: string }[] }) => void) | undefined;
  let pageReads = 0;
  const exactReads: string[] = [];
  let absent = false;
  let changed = false;
  let completed = true;
  const retainedIds = Array.from({ length: 200 }, (_, index) => index === 199 ? 'task-a' : `retained-${index}`);
  const ref = (id: string) => ({ source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: ownerAccountId === 'viewer' ? 'personal' : `account:${ownerAccountId}`, entryId: id });
  const outcome = (completed: boolean, title = 'Matching task') => ({ kind: 'present' as const, locator: testkitLocator(),
    snapshot: testkitSnapshot({ title, state: completed
      ? { presentation: 'resolved', completionReason: 'completed', nativeLabel: 'Done' }
      : { presentation: 'active', stage: 'unstarted', nativeLabel: 'To do' } }), viewer: testkitViewer() });
  const host: TriageListWindowHostV1 = { async executeAction(action, input) {
    if (action === 'entries/reobserve-v1') {
      const id = (input as { entryRef: { entryId: string } }).entryRef.entryId;
      exactReads.push(id);
      return { kind: 'observed', entryRef: ref(id), observation: { sourceInstanceId: INSTANCE_A,
        observedAtMs: 2, outcome: absent ? { kind: 'absent' } : outcome(completed) } };
    }
    pageReads++;
    const requested = TriageListEntriesInputV1Schema.parse(input);
    const offset = Number(requested.resume?.[0]?.continuation.token ?? 0);
    const ids = changed ? retainedIds.filter(id => id !== 'task-a') : retainedIds;
    const exhausted = offset + MAX_TRIAGE_LIST_WINDOW_ROWS_V1 >= ids.length;
    return TriageListEntriesResultV1Schema.parse({ v: 1,
      configuredSources: [{ sourceInstanceId: INSTANCE_A, configurationRowId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, available: true }],
      configuredSourcesStatus: 'complete', window: { v: 1, coverage: 'partial', assembledAtMs: 1,
        rows: ids.slice(offset, offset + MAX_TRIAGE_LIST_WINDOW_ROWS_V1).map(id => ({ entryRef: ref(id), lane: '1-open', sortAtMs: 1,
          presence: { kind: 'present', observedAtMs: 1 }, selected: { kind: 'selected', sourceInstanceId: INSTANCE_A, reason: 'onlyPresent' },
          observation: { sourceInstanceId: INSTANCE_A, observedAtMs: 1, outcome: outcome(false, id === 'task-a' ? 'Matching task' : `Other ${id}`) }, otherObservations: [], observedByCount: 1 })),
        lanes: [{ sourceInstanceId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1,
          health: exhausted ? { kind: 'walkFinished' } : { kind: 'partial', reason: 'pageLimit' }, exhausted }],
        ...(exhausted ? {} : { continuations: [{ sourceInstanceId: INSTANCE_A, pageLimit: MAX_TRIAGE_LIST_WINDOW_ROWS_V1,
          continuation: { v: 1, token: String(offset + MAX_TRIAGE_LIST_WINDOW_ROWS_V1) } }] }),
      } });
  } };
  const otherHost = { executeAction: host.executeAction };
  const data: Pick<PluginUiDataClient, 'watchAccountData'> = { async watchAccountData(selection, next) {
    if (selection.kind === 'internalTasks') listener = next;
    return { dispose() { if (selection.kind === 'internalTasks') listener = undefined; } };
  } };
  // An earlier artifact can acquire transport before it has a Data observer.
  const first = acquireTriageListWindow(host, creatorScope, undefined, null);
  const second = acquireTriageListWindow(otherHost, scope, undefined, data);
  const rows = () => readTriageListWindowSnapshot(otherHost, scope).window?.rows ?? [];
  const push = (taskId: string) => { changed = true; listener?.({ kind: 'internalTasks', accountId: 'viewer', tasks: [{ ownerAccountId, taskId }] }); };
  try {
    await refreshTriageListWindow('view', otherHost, scope);
    while (rows().length < 200) await loadMoreTriageListWindow(otherHost, scope);
    setTriageListWindowLens({ ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'Matching task' }, otherHost, scope);
    expect(rows()[0]?.content?.outcome.snapshot.state).toMatchObject({ stage: 'unstarted' });
    if (retireCreator) {
      first.release();
      creatorCurrent = false;
    }
    const before = pageReads;
    // A create must be admitted even after the retained walk is exhausted.
    push('task-created');
    await vi.waitFor(() => expect(rows().some(row => row.entryRef.entryId === 'task-created')).toBe(true));
    expect(exactReads).toEqual(['task-created']);
    expect(pageReads).toBe(before);
    absent = true;
    push('task-created');
    await vi.waitFor(() => expect(rows().some(row => row.entryRef.entryId === 'task-created')).toBe(false));
    absent = false;
    push('task-a');
    await vi.waitFor(() => expect(rows()[0]?.content?.outcome.snapshot.state).toMatchObject({ completionReason: 'completed' }));
    expect(exactReads).toEqual(['task-created', 'task-created', 'task-a']);
    expect(projectTriageListWindow({ ...TRIAGE_LIST_DEFAULT_LENS_V1, limit: 200 }, otherHost, scope)?.rows.find(row => row.entryRef.entryId === 'task-a')?.content?.outcome.snapshot.state)
      .toMatchObject({ completionReason: 'completed' });
    expect(projectTriageListWindow({ ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'No match' }, otherHost, scope)?.rows).toEqual([]);
    expect(pageReads).toBe(before);
    if (!retireCreator) expect(readTriageListWindowSnapshot(otherHost, scope)).toBe(readTriageListWindowSnapshot(host, creatorScope));
    completed = false;
    push('task-a');
    await vi.waitFor(() => expect(rows()[0]?.content?.outcome.snapshot.state).toMatchObject({ stage: 'unstarted' }));
    setTriageListWindowLens(TRIAGE_LIST_DEFAULT_LENS_V1, otherHost, scope);
    expect(rows()).toHaveLength(200);
    expect(pageReads).toBe(before);
    setTriageListWindowLens({ ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'Matching task' }, otherHost, scope);
    push('task-b'); // not in the retained page; exact admission discovers a new matching row
    await vi.waitFor(() => expect(rows().map(row => row.entryRef.entryId).sort()).toEqual(['task-a', 'task-b']));
    expect(exactReads).toEqual(['task-created', 'task-created', 'task-a', 'task-a', 'task-b']);
    absent = true;
    push('task-a');
    await vi.waitFor(() => expect(rows().map(row => row.entryRef.entryId)).toEqual(['task-b']));
    expect(exactReads).toEqual(['task-created', 'task-created', 'task-a', 'task-a', 'task-b', 'task-a']);
    expect(projectTriageListWindow({ ...TRIAGE_LIST_DEFAULT_LENS_V1, query: 'Matching task' }, otherHost, scope)?.rows.map(row => row.entryRef.entryId))
      .toEqual(['task-b']);
    expect(pageReads).toBe(before);
  } finally { first.release(); second.release(); }
});


it('removes a deleted source from both mounted windows on the existing collection change', async () => {
  const scope = createTriageEphemeralSharedScopeFixture();
  let deleted = false;
  let reads = 0;
  let listener: (() => void) | undefined;
  const data: Pick<PluginUiDataClient, 'watchAccountData'> = { async watchAccountData(selection, next) {
    if (selection.kind !== 'collection' || selection.collectionId !== CORPUS_SOURCE_INSTANCES_COLLECTION.id) return { dispose() {} };
    listener = next;
    return { dispose() { listener = undefined; } };
  } };
  const host: TriageListWindowHostV1 = { async executeAction() {
    reads++;
    return TriageListEntriesResultV1Schema.parse({ v: 1, configuredSources: deleted ? [] : [
      { sourceInstanceId: INSTANCE_A, configurationRowId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, available: true }],
      configuredSourcesStatus: 'complete', window: { v: 1, coverage: 'complete', assembledAtMs: reads, rows: [], lanes: [] } });
  } };
  const secondHost = { executeAction: host.executeAction };
  const first = acquireTriageListWindow(host, scope, undefined, data);
  const second = acquireTriageListWindow(secondHost, scope, undefined, data);
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(1);
    const before = reads;
    deleted = true;
    listener?.();
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(0));
    expect(readTriageListWindowSnapshot(secondHost, scope)).toBe(readTriageListWindowSnapshot(host, scope));
    expect(reads - before).toBe(1);
  } finally { first.release(); second.release(); }
  expect(listener).toBeUndefined();
});

it('coalesces multi-task internalTasks batch pushes into one source refresh instead of N exact reobserve calls', async () => {
  const scope = createTriageEphemeralSharedScopeFixture();
  let listener: ((change?: { kind: 'internalTasks'; accountId: string; tasks: { ownerAccountId: string; taskId: string }[] }) => void) | undefined;
  let listReads = 0;
  let exactReads = 0;
  let batchUpdated = false;
  const taskIds = Array.from({ length: 20 }, (_, i) => `batch-task-${i}`);
  const ref = (id: string) => ({ source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal', entryId: id });
  const outcome = (title: string) => ({
    kind: 'present' as const,
    locator: testkitLocator(),
    snapshot: testkitSnapshot({
      title,
      state: { presentation: 'active', stage: 'unstarted', nativeLabel: 'To do' },
    }),
    viewer: testkitViewer(),
  });
  const host: TriageListWindowHostV1 = {
    async executeAction(action, input) {
      if (action === 'entries/reobserve-v1') {
        exactReads++;
        const id = (input as { entryRef: { entryId: string } }).entryRef.entryId;
        return {
          kind: 'observed',
          entryRef: ref(id),
          observation: { sourceInstanceId: INSTANCE_A, observedAtMs: 2, outcome: outcome(`Updated ${id}`) },
        };
      }
      listReads++;
      return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [{ sourceInstanceId: INSTANCE_A, configurationRowId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, available: true }],
        configuredSourcesStatus: 'complete',
        window: {
          v: 1,
          coverage: 'complete',
          assembledAtMs: listReads,
          rows: taskIds.map(id => ({
            entryRef: ref(id),
            lane: '1-open',
            sortAtMs: 1,
            presence: { kind: 'present', observedAtMs: 1 },
            selected: { kind: 'selected', sourceInstanceId: INSTANCE_A, reason: 'onlyPresent' },
            observation: {
              sourceInstanceId: INSTANCE_A,
              observedAtMs: listReads,
              outcome: outcome(batchUpdated ? `Updated ${id}` : `Initial ${id}`),
            },
            otherObservations: [],
            observedByCount: 1,
          })),
          lanes: [{ sourceInstanceId: INSTANCE_A, source: INTERNAL_TASK_SOURCE_V1, health: { kind: 'walkFinished' }, exhausted: true }],
        },
      });
    },
  };
  const data: Pick<PluginUiDataClient, 'watchAccountData'> = {
    async watchAccountData(selection, next) {
      if (selection.kind === 'internalTasks') listener = next;
      return { dispose() { if (selection.kind === 'internalTasks') listener = undefined; } };
    },
  };
  const lease = acquireTriageListWindow(host, scope, undefined, data);
  let publications = 0;
  const unsubscribe = subscribeToTriageListWindow(host, () => { publications++; }, scope);
  try {
    await refreshTriageListWindow('view', host, scope);
    const listReadsBefore = listReads;
    const publicationsBefore = publications;
    batchUpdated = true;
    listener?.({
      kind: 'internalTasks',
      accountId: 'viewer',
      tasks: taskIds.map(taskId => ({ ownerAccountId: 'viewer', taskId })),
    });
    await vi.waitFor(() => {
      const rows = readTriageListWindowSnapshot(host, scope).window?.rows ?? [];
      expect(rows).toHaveLength(20);
      expect(rows.every(row => row.content?.outcome.snapshot.title.startsWith('Updated '))).toBe(true);
    });
    expect(exactReads).toBe(0);
    expect(listReads - listReadsBefore).toBe(1);
    // One coalesced source refresh publishes O(1) lifecycle transitions (<= 3), never N=20 per-task publications.
    expect(publications - publicationsBefore).toBeLessThanOrEqual(3);
  } finally {
    unsubscribe();
    lease.release();
  }
});

it('ignores unchanged source-instances collection catch-up notifications on a warm window, and refreshes when a source row is added, revised, or removed', async () => {
  const scope = createTriageEphemeralSharedScopeFixture();
  const { collections, control } = createTestkitCorpusCollections();
  const makeRow = (
    sourceInstanceId: string,
    instanceTag: string,
    configuredAtMs: number,
  ): CorpusSourceInstanceRowV1 => ({
    instanceTag,
    sourceQualifiedId: `${SOURCE.pluginId}:${SOURCE.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
    configuredAtMs,
    configured: {
      v: 1,
      instance: { source: SOURCE, sourceInstanceId },
      binding: {
        purpose: 'triage-source',
        account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'acct-1' },
      },
      localInstanceKey: instanceTag,
      configuration: { v: 1, tag: instanceTag },
    },
  });
  const tagA = 'a'.repeat(32);
  const tagB = 'b'.repeat(32);
  control.sourceInstances.seed(toCorpusStoredValue(makeRow(INSTANCE_A, tagA, 1)));

  let listener: (() => void) | undefined;
  let reads = 0;
  const host: TriageListWindowHostV1 = {
    async executeAction() {
      reads++;
      const page = await collections.sourceInstances.query({
        index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
        prefix: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active],
        order: 'asc',
      });
      return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [
          ...page.rows.map(row => {
            const value = row.value as unknown as CorpusSourceInstanceRowV1;
            return {
              sourceInstanceId: value.configured.instance.sourceInstanceId,
              configurationRowId: row.rowId,
              configurationRevision: row.revision,
              source: value.configured.instance.source,
              available: true,
            };
          }),
          {
            sourceInstanceId: '00000000-0000-4000-8000-000000000001',
            configurationRowId: 'internal-tasks',
            configurationRevision: 1,
            source: INTERNAL_TASK_SOURCE_V1,
            available: true,
          },
        ],
        configuredSourcesStatus: 'complete',
        window: { v: 1, coverage: 'complete', assembledAtMs: reads, rows: [], lanes: [] },
      });
    },
  };
  const data = {
    async watchAccountData(selection: Parameters<PluginUiDataClient['watchAccountData']>[0], next: () => void) {
      if (selection.kind === 'collection' && selection.collectionId === CORPUS_SOURCE_INSTANCES_COLLECTION.id) {
        listener = next;
      }
      return { dispose() { if (selection.kind === 'collection') listener = undefined; } };
    },
    collection: (() => collections.sourceInstances) as unknown as PluginUiDataClient['collection'],
  };
  const lease = acquireTriageListWindow(host, scope, undefined, data);
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(2);
    const readsAfterInitial = reads;

    // 1. Reconnect catch-up notification with ZERO changes in source-instances -> must NOT refresh!
    listener?.();
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(reads).toBe(readsAfterInitial);

    // 2. Revising an existing source row (revision bumps 1 -> 2) -> MUST refresh!
    const existing = await collections.sourceInstances.get(tagA);
    await collections.sourceInstances.put(
      toCorpusStoredValue(makeRow(INSTANCE_A, tagA, 2)),
      { expectedRevision: existing!.revision },
    );
    listener?.();
    await vi.waitFor(() => expect(
      readTriageListWindowSnapshot(host, scope).configuredSources.find(s => s.sourceInstanceId === INSTANCE_A)?.configurationRevision,
    ).toBe(2));
    const readsAfterRevision = reads;
    expect(readsAfterRevision).toBeGreaterThan(readsAfterInitial);

    // 3. Adding a new source row -> MUST refresh!
    control.sourceInstances.seed(toCorpusStoredValue(makeRow(INSTANCE_B, tagB, 3)));
    listener?.();
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(3));
    const readsAfterAdd = reads;
    expect(readsAfterAdd).toBeGreaterThan(readsAfterRevision);

    // 4. Removing a source row -> MUST refresh!
    const rowB = await collections.sourceInstances.get(tagB);
    await collections.sourceInstances.delete(tagB, { expectedRevision: rowB!.revision });
    listener?.();
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(2));
    expect(reads).toBeGreaterThan(readsAfterAdd);
  } finally {
    lease.release();
  }
});

it('ignores unchanged source-instances catch-up when snapshot includes a setup-free accountDataInstance source, and still refreshes on stored row revision or deletion', async () => {
  const scope = createTriageEphemeralSharedScopeFixture();
  const { collections, control } = createTestkitCorpusCollections();
  const ERRORS_SOURCE = Object.freeze({ pluginId: 'happier.errors', localId: 'exception-issues' });
  const ERRORS_INSTANCE_ID = '33333333-3333-4333-8333-333333333333';
  const errorsAccountDataSource = createAccountDataSourceRecordV1(
    { pluginId: ERRORS_SOURCE.pluginId, contributionId: ERRORS_SOURCE.localId },
    {
      sourceInstanceId: ERRORS_INSTANCE_ID,
      configurationRowId: 'errors-account-data',
      draft: {
        v: 1,
        binding: { purpose: 'triage-source', source: 'accountData' },
        localInstanceKey: 'account-errors',
        configuration: { v: 1 },
      },
    },
  );
  const makeRow = (
    sourceInstanceId: string,
    instanceTag: string,
    configuredAtMs: number,
  ): CorpusSourceInstanceRowV1 => ({
    instanceTag,
    sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
    configuredAtMs,
    configured: {
      v: 1,
      instance: { source: SOURCE, sourceInstanceId },
      binding: {
        purpose: 'triage-source',
        account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'acct-1' },
      },
      localInstanceKey: instanceTag,
      configuration: { v: 1, tag: instanceTag },
    },
  });
  const tagA = 'a'.repeat(32);
  control.sourceInstances.seed(toCorpusStoredValue(makeRow(INSTANCE_A, tagA, 1)));

  let listener: (() => void) | undefined;
  let reads = 0;
  const host: TriageListWindowHostV1 = {
    async executeAction() {
      reads++;
      const page = await collections.sourceInstances.query({
        index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
        prefix: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active],
        order: 'asc',
      });
      return TriageListEntriesResultV1Schema.parse({
        v: 1,
        configuredSources: [
          ...page.rows.map(row => {
            const value = row.value as unknown as CorpusSourceInstanceRowV1;
            return {
              sourceInstanceId: value.configured.instance.sourceInstanceId,
              configurationRowId: row.rowId,
              configurationRevision: row.revision,
              source: value.configured.instance.source,
              available: true,
            };
          }),
          {
            sourceInstanceId: ERRORS_INSTANCE_ID,
            configurationRowId: errorsAccountDataSource.rowId,
            configurationRevision: errorsAccountDataSource.revision,
            source: ERRORS_SOURCE,
            available: true,
          },
        ],
        configuredSourcesStatus: 'complete',
        window: { v: 1, coverage: 'complete', assembledAtMs: reads, rows: [], lanes: [] },
      });
    },
  };
  const data = {
    async watchAccountData(selection: Parameters<PluginUiDataClient['watchAccountData']>[0], next: () => void) {
      if (selection.kind === 'collection' && selection.collectionId === CORPUS_SOURCE_INSTANCES_COLLECTION.id) {
        listener = next;
      }
      return { dispose() { if (selection.kind === 'collection') listener = undefined; } };
    },
    collection: (() => collections.sourceInstances) as unknown as PluginUiDataClient['collection'],
  };
  const lease = acquireTriageListWindow(host, scope, undefined, data, true, [errorsAccountDataSource]);
  try {
    await refreshTriageListWindow('view', host, scope);
    expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(2);
    const readsAfterInitial = reads;

    // 1. Reconnect catch-up with unchanged stored row and setup-free accountDataInstance source -> 0 refreshes!
    listener?.();
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(reads).toBe(readsAfterInitial);

    // 2. Revising stored row (revision 1 -> 2) -> MUST refresh!
    const existing = await collections.sourceInstances.get(tagA);
    await collections.sourceInstances.put(
      toCorpusStoredValue(makeRow(INSTANCE_A, tagA, 2)),
      { expectedRevision: existing!.revision },
    );
    listener?.();
    await vi.waitFor(() => expect(
      readTriageListWindowSnapshot(host, scope).configuredSources.find(s => s.sourceInstanceId === INSTANCE_A)?.configurationRevision,
    ).toBe(2));
    const readsAfterRevision = reads;
    expect(readsAfterRevision).toBeGreaterThan(readsAfterInitial);

    // 3. Deleting stored row -> MUST refresh!
    const revised = await collections.sourceInstances.get(tagA);
    await collections.sourceInstances.delete(tagA, { expectedRevision: revised!.revision });
    listener?.();
    await vi.waitFor(() => expect(readTriageListWindowSnapshot(host, scope).configuredSources).toHaveLength(1));
    expect(reads).toBeGreaterThan(readsAfterRevision);
  } finally {
    lease.release();
  }
});

it('does not treat built-in Reviews as a removed source before targetedContributions hydrates, while still detecting stored source changes', async () => {
  const taskInstanceId = '469228ab-360b-45c2-8b89-9b7ce0505797';
  const snapshotSources: TriageListEntriesResultV1['configuredSources'] = [
    {
      sourceInstanceId: taskInstanceId,
      configurationRowId: 'happier-personal-tasks',
      configurationRevision: 1,
      source: INTERNAL_TASK_SOURCE_V1,
      available: true,
    },
    {
      sourceInstanceId: REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId,
      configurationRowId: REVIEW_ACCOUNT_DATA_INSTANCE_V1.configurationRowId,
      configurationRevision: 1,
      source: REVIEW_TRIAGE_SOURCE_V1,
      available: true,
    },
  ];
  const durableBeforeTargetedContributions = [
    {
      sourceInstanceId: taskInstanceId,
      configurationRowId: 'happier-personal-tasks',
      configurationRevision: 1,
      source: INTERNAL_TASK_SOURCE_V1,
      removable: false,
    },
  ];

  // Cold-1st triage: Pass 1 already scanned built-in Reviews on the Account host,
  // while UI targetedContributions has not hydrated yet. Must NOT trigger Pass 2.
  expect(hasConfiguredSourceRosterChanged(snapshotSources, durableBeforeTargetedContributions)).toBe(false);

  // Adding a stored source row MUST still trigger a refresh.
  expect(hasConfiguredSourceRosterChanged(snapshotSources, [
    ...durableBeforeTargetedContributions,
    {
      sourceInstanceId: INSTANCE_A,
      configurationRowId: 'stored-row-a',
      configurationRevision: 1,
      source: SOURCE,
      removable: true,
    },
  ])).toBe(true);

  // Removing a stored source row MUST still trigger a refresh.
  expect(hasConfiguredSourceRosterChanged([
    ...snapshotSources,
    {
      sourceInstanceId: INSTANCE_A,
      configurationRowId: 'stored-row-a',
      configurationRevision: 1,
      source: SOURCE,
      available: true,
    },
  ], durableBeforeTargetedContributions)).toBe(true);
});
