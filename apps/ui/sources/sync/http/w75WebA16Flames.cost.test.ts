import { afterEach, describe, expect, it, vi } from 'vitest';
import { withServerReadLifetime } from './client';
import { subscribeStoragePaths, publishStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import {
  applyAcknowledgedAcpCatalog,
  getAcpCatalogSnapshot,
  resetAcpCatalogSnapshotsForTests,
  subscribeAcpCatalogSnapshots,
} from '@/sync/store/settings/acpCatalogSnapshot';
import * as acpCatalogSnapshotMod from '@/sync/store/settings/acpCatalogSnapshot';
import * as localeBundlesSync from '@/text/localeBundlesSync';
import { t, preloadTranslations, setPreferredLanguageFromSettings } from '@/text/i18n';
import { createInstalledPluginUiProjectionPublication } from '@/sync/domains/plugins/ui/projectionUnion';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { prepareProjectionPluginIndex, publishProjectionPluginIndex } from '@/sync/domains/plugins/ui/projectionUnionIndex';

describe('W75-WEB-A16 Flames (#1, #4, #5, #8-store, #9) — Cost Contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetAcpCatalogSnapshotsForTests();
    setPreferredLanguageFromSettings('en');
  });

  it('F1: buffered withServerReadLifetime creates 0 ReadableStreams and streaming consumeResponse creates 1 ReadableStream', async () => {
    const RealReadableStream = globalThis.ReadableStream;
    const RealHeaders = globalThis.Headers;
    let streamConstructs = 0;
    let headerConstructs = 0;

    const payloadBytes = new TextEncoder().encode(JSON.stringify({ ok: true, count: 42 }));
    const makeSourceResponse = () => {
      const stream = new RealReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payloadBytes.slice());
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const raw1 = makeSourceResponse();
    const raw2 = makeSourceResponse();

    vi.stubGlobal('ReadableStream', function (this: unknown, ...args: ConstructorParameters<typeof ReadableStream>) {
      streamConstructs += 1;
      return new RealReadableStream(...args);
    } as unknown as typeof ReadableStream);
    vi.stubGlobal('Headers', function (this: unknown, ...args: ConstructorParameters<typeof Headers>) {
      headerConstructs += 1;
      return new RealHeaders(...args);
    } as unknown as typeof Headers);

    // 1) Raw Response borrower (!consumeResponse): 0 ReadableStreams, <= 1 Headers copy!
    const buffered = await withServerReadLifetime(undefined, async (_init, consume) => consume(raw1));
    expect(buffered.bodyUsed).toBe(false);
    const cloned = buffered.clone();
    expect(await buffered.json()).toEqual({ ok: true, count: 42 });
    expect(buffered.bodyUsed).toBe(true);
    expect(() => buffered.clone()).toThrow(TypeError);
    expect(await cloned.json()).toEqual({ ok: true, count: 42 });
    expect(streamConstructs).toBe(0);
    expect(headerConstructs).toBeLessThanOrEqual(2); // 1 for buffered + 1 for clone

    // 2) Streaming consumer (consumeResponse provided): only 1 ReadableStream (no trackBody double-wrap)!
    streamConstructs = 0;
    const streamed = await withServerReadLifetime(
      undefined,
      async (_init, consume) => consume(raw2),
      async (response) => response.json(),
    );
    expect(streamed).toEqual({ ok: true, count: 42 });
    expect(streamConstructs).toBe(1);
  });

  it('F4: publishInstalledPluginChanges short-circuits 0-change / no-op publishes with 0 Object.freeze calls and freezes once on real change', () => {
    const buildInstalled = (count: number, overrideVersion = 1): PluginUiProjectionModel => {
      const surfacePlacementsById: Record<string, unknown> = {};
      for (let i = 0; i < count; i += 1) {
        const pluginId = `acme.plugin-${i}`;
        surfacePlacementsById[`${pluginId}:run`] = Object.freeze({
          id: `${pluginId}:run`,
          pluginId,
          localId: 'run',
          container: "appPage", title: `Run ${i} v${i === 0 ? overrideVersion : 1}`,
        });
      }
      return Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        surfacePlacementsById: Object.freeze(surfacePlacementsById),
      }) as PluginUiProjectionModel;
    };

    const installedA = buildInstalled(40, 1);
    const installedB = Object.freeze({
      ...installedA,
      surfacePlacementsById: Object.freeze({
        ...installedA.surfacePlacementsById,
        'acme.plugin-0:run': Object.freeze({
          id: 'acme.plugin-0:run',
          pluginId: 'acme.plugin-0',
          localId: 'run',
          container: 'appPage',
          title: 'Run 0 v2',
        }),
      }),
    }) as unknown as PluginUiProjectionModel;
    const emptyIndex = Object.freeze({ slices: Object.freeze(Object.create(null)) });
    const runtime1 = publishProjectionPluginIndex(Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1 }) as PluginUiProjectionModel, emptyIndex);
    const runtime2 = publishProjectionPluginIndex(Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 2 }) as PluginUiProjectionModel, emptyIndex);

    const pub = createInstalledPluginUiProjectionPublication();
    const initial = pub.publish([installedA], runtime1);
    expect(initial).not.toBeNull();

    const freezeSpy = vi.spyOn(Object, 'freeze');

    // Changing only runtime.generation (both non-null, 0 changed plugin slices): must return exact previous snapshot with 0 Object.freeze calls!
    const sameAfterGen = pub.publish([installedA], runtime2);
    expect(sameAfterGen).toBe(initial);
    expect(freezeSpy).toHaveBeenCalledTimes(0);

    // Changing 1 plugin out of 40: root model must be frozen once (not cloned and re-frozen by publishProjectionPluginIndex).
    freezeSpy.mockClear();
    const updated = pub.publish([installedB], runtime2);
    expect(updated).not.toBe(initial);
    expect((updated!.surfacePlacementsById['acme.plugin-0:run'] as unknown as { title: string }).title).toBe('Run 0 v2');
    expect(updated!.surfacePlacementsById['acme.plugin-1:run']).toBe(initial!.surfacePlacementsById['acme.plugin-1:run']);
    // Count how many frozen objects have `surfacePlacementsById` + `generation` (root models, not per-plugin slices):
    const rootModelFreezes = freezeSpy.mock.calls.filter(([arg]) =>
      arg && typeof arg === 'object' && 'generation' in arg && 'surfacePlacementsById' in arg && (arg as { generation: unknown }).generation === 2,
    ).length;
    expect(rootModelFreezes).toBe(1);

    // Verify prepareProjectionPluginIndex stays clean and retains identical index.
    const idx1 = prepareProjectionPluginIndex(installedA);
    const idx2 = prepareProjectionPluginIndex(installedB, idx1, installedA);
    expect(idx2.slices['acme.plugin-1']).toBe(idx1.slices['acme.plugin-1']);
    expect(idx2.slices['acme.plugin-0']).not.toBe(idx1.slices['acme.plugin-0']);
  });

  it('F5: single-path subscribeStoragePaths avoids Array.prototype.map allocations while preserving exact notification & unsubscribe', () => {
    const mapSpy = vi.spyOn(Array.prototype, 'map');
    const hits: number[] = [];
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < 50; i += 1) {
      unsubs.push(subscribeStoragePaths([['state', 'sessions', `s-${i}`]], () => hits.push(i)));
    }
    expect(mapSpy).toHaveBeenCalledTimes(0);

    const sharedS1 = { v: 1 };
    const prev = { sessions: { 's-0': { v: 1 }, 's-1': sharedS1 } } as never;
    const next = { sessions: { 's-0': { v: 2 }, 's-1': sharedS1 } } as never;
    publishStoragePaths(['state'], next, prev, { kind: 'state', state: next, previous: prev });
    expect(hits).toEqual([0]);

    for (const u of unsubs) u();
    hits.length = 0;
    publishStoragePaths(['state'], prev, next, { kind: 'state', state: prev, previous: next });
    expect(hits).toEqual([]);
  });

  it('F8a-store: scope-keyed ACP catalog subscription wakes 0 times for unrelated scopes', () => {
    const subscribeForKey = (acpCatalogSnapshotMod as Record<string, unknown>).subscribeAcpCatalogSnapshotForKey as
      | ((scope: { serverId: string; accountId: string }, listener: () => void) => () => void)
      | undefined;
    expect(typeof subscribeForKey).toBe('function');

    const scopeA = { serverId: 'srv-a', accountId: 'acct-1' };
    const scopeB = { serverId: 'srv-b', accountId: 'acct-1' };
    let wakesA = 0;
    let wakesAll = 0;
    const stopA = subscribeForKey!(scopeA, () => { wakesA += 1; });
    const stopAll = subscribeAcpCatalogSnapshots(() => { wakesAll += 1; });
    try {
      for (let rev = 1; rev <= 10; rev += 1) {
        applyAcknowledgedAcpCatalog(scopeB, { v: 1, definitions: [] }, rev, true);
      }
      expect(wakesA).toBe(0);
      expect(wakesAll).toBe(10);

      applyAcknowledgedAcpCatalog(scopeA, { v: 1, definitions: [] }, 1, true);
      expect(wakesA).toBe(1);
      expect(getAcpCatalogSnapshot(scopeA)?.revision).toBe(1);
    } finally {
      stopA();
      stopAll();
    }
  });

  it('F9: warm i18n t() skips readLocaleBundle lookups on steady-state locale while reacting to language changes', async () => {
    setPreferredLanguageFromSettings('en');
    expect(t('common.cancel')).toBeTruthy();

    const readSpy = vi.spyOn(localeBundlesSync, 'readLocaleBundle');
    for (let i = 0; i < 500; i += 1) {
      expect(t('common.cancel')).toBe('Cancel');
    }
    expect(readSpy).toHaveBeenCalledTimes(0);

    // Switching language invalidates immediately and serves the new locale.
    await preloadTranslations('es');
    setPreferredLanguageFromSettings('es');
    expect(t('common.cancel')).not.toBe('Cancel');
  });
});
