import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

import { startServerFeaturesSnapshotRefreshLoop } from './serverFeaturesSnapshotRefreshLoop';
import { observePluginUiFeatureDecisions } from '@/features/featureDecisionService';
import { createServerFeaturesSnapshotStore, createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createLocalServicesDaemonFeatureGate } from './local/services/featureGate';

describe('startServerFeaturesSnapshotRefreshLoop', () => {
  it('invalidates once for READY decision changes and ignores a retained READY answer across a Home outage', async () => {
    let enabled = false;
    let homeAvailable = true;
    const fetchSnapshot = vi.fn(async (): Promise<CliServerFeaturesSnapshot> => {
      if (!homeAvailable) throw new Error('Home temporarily unavailable');
      return {
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({
          features: {
            plugins: {
              enabled: true,
              ui: {
                enabled: true,
                hostedWeb: { enabled },
                reactNativeBundles: { enabled },
              },
            },
          },
          capabilities: {},
        }),
      };
    });
    const invalidateProjection = vi.fn();
    const store = createServerFeaturesSnapshotStore({ fetchSnapshot });
    const unsubscribe = observePluginUiFeatureDecisions(store.subscribe, invalidateProjection);
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh: async () => { await store.refresh(); },
      hasReadySnapshot: () => store.getSnapshot()?.status === 'ready',
      isTransitionActive: store.isRefreshTransitionActive,
      transitionIntervalMs: 30_000,
    });
    try {
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledOnce();
      homeAvailable = false;
      await loop.refresh();
      expect(store.getSnapshot()?.status).toBe('ready');
      expect(invalidateProjection).toHaveBeenCalledOnce();
      homeAvailable = true;
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledOnce();
      enabled = true;
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledTimes(2);
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledTimes(2);
      enabled = false;
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledTimes(3);
      await loop.refresh();
      expect(invalidateProjection).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe();
      loop.stop();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('delivers a server feature flip to snapshot consumers at the next connection refresh', async () => {
    let enabled = true;
    // HTTP is the external boundary; the store, refresh loop and feature gate are real.
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      features: { localServices: { enabled } }, capabilities: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const store = createServerUrlServerFeaturesSnapshotStore({
      serverUrl: 'https://daemon-home.test', token: 'fixture-token',
    });
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh: async () => { await store.refresh(); },
      hasReadySnapshot: () => store.getSnapshot()?.status === 'ready',
      isTransitionActive: store.isRefreshTransitionActive,
      transitionIntervalMs: 30_000,
    });
    const gate = createLocalServicesDaemonFeatureGate({
      env: {}, resolveServerFeaturesSnapshot: store.getSnapshot,
    });
    try {
      await loop.refresh();
      await gate.refresh();
      expect(gate.isEnabled('localServices')).toBe(true);
      // The late startup consumer registers after the first Home observation has settled.
      await loop.refresh({ ifUnavailable: true });
      expect(fetch).toHaveBeenCalledOnce();
      enabled = false;
      await gate.refresh();
      expect(gate.isEnabled('localServices')).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      // startDaemon's onMachineConnectionOnline calls this existing lifecycle owner.
      await loop.refresh();
      await gate.refresh();
      expect(gate.isEnabled('localServices')).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      loop.stop();
    }
  });

  it('lets a late startup consumer retry an unavailable feature observation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ features: { localServices: { enabled: true } }, capabilities: {} }));
    vi.stubGlobal('fetch', fetch);
    const store = createServerUrlServerFeaturesSnapshotStore({
      serverUrl: 'https://daemon-home.test', token: 'fixture-token',
    });
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh: async () => { await store.refresh(); },
      hasReadySnapshot: () => store.getSnapshot()?.status === 'ready',
      isTransitionActive: store.isRefreshTransitionActive,
      transitionIntervalMs: 30_000,
    });
    try {
      await loop.refresh();
      expect(store.getSnapshot()?.status).toBe('error');
      await loop.refresh({ ifUnavailable: true });
      expect(store.getSnapshot()?.status).toBe('ready');
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      loop.stop();
    }
  });

  it('parks after Home indexing settles and refreshes on the next connection change', async () => {
    vi.useFakeTimers();
    let transitionActive = true;
    const refresh = vi.fn(async () => {
      if (refresh.mock.calls.length === 2) transitionActive = false;
    });
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh,
      hasReadySnapshot: () => true,
      isTransitionActive: () => transitionActive,
      transitionIntervalMs: 30_000,
    });

    await vi.runAllTicks();
    expect(refresh).toHaveBeenCalledTimes(1);
    await loop.refresh({ ifUnavailable: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    transitionActive = true;
    await loop.refresh();
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    transitionActive = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    loop.stop();
  });

  it('joins a connection refresh and never rearms after stopping an in-flight refresh', async () => {
    vi.useFakeTimers();
    let finishRefresh!: () => void;
    const heldRefresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
    const refresh = vi.fn(async () => { await heldRefresh; });
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh,
      isTransitionActive: () => true,
      transitionIntervalMs: 30_000,
    });
    const first = loop.refresh();
    const second = loop.refresh();
    expect(first).toBe(second);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    loop.stop();
    finishRefresh();
    await first;
    expect(vi.getTimerCount()).toBe(0);
    await loop.refresh();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('cancels the pending one-shot refresh when stopped', async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => undefined);
    const loop = startServerFeaturesSnapshotRefreshLoop({
      refresh,
      isTransitionActive: () => true,
      transitionIntervalMs: 30_000,
    });

    await vi.runAllTicks();
    expect(refresh).toHaveBeenCalledOnce();
    loop.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledOnce();
  });
});
