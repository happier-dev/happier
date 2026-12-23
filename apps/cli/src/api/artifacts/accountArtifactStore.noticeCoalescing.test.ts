import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { artifactListResponse } from '@/testkit/http/artifactHome';

import { createAccountArtifactStore } from './accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from './accountArtifactStore.testkit';

afterEach(() => vi.restoreAllMocks());

describe('accountArtifactStore concurrent writeNotice retained-notice discovery', () => {
  it('lists retained notices once for all notices an Account writes in one mode, and again after its mode changes', async () => {
    const boundary = createPlainAccountArtifactHttpBoundary();
    const seedStore = createAccountArtifactStore({
      credentials: boundary.credentials,
      getAccountEncryptionMode: async () => 'plain',
    });
    await seedStore.create({
      header: { kind: 'document', title: 'Legacy doc' },
      body: 'hello',
    });

    let listGets = 0;
    let releaseFirstList!: () => void;
    let firstListEntered!: () => void;
    const firstListGate = new Promise<void>((resolve) => { releaseFirstList = resolve; });
    const firstListStarted = new Promise<void>((resolve) => { firstListEntered = resolve; });

    vi.spyOn(axios, 'get').mockImplementation((async (url: string, config?: { signal?: AbortSignal }) => {
      config?.signal?.throwIfAborted();
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (pathname === '/v1/artifacts') {
        listGets += 1;
        if (listGets === 1) {
          firstListEntered();
          await firstListGate;
        }
        config?.signal?.throwIfAborted();
        return { status: 200, data: artifactListResponse(url, [...boundary.rows.values()]) };
      }
      const row = boundary.rows.get(pathname.split('/')[3]!);
      return { status: row ? 200 : 404, data: row ?? {} };
    }) as typeof axios.get);

    // Fire 8 concurrent resolved-notice writes from separate store instances.
    const concurrent = Array.from({ length: 8 }, (_, index) => {
      const store = createAccountArtifactStore({
        credentials: boundary.credentials,
        getAccountEncryptionMode: async () => 'plain',
      });
      return store.writeNotice({
        accountId: 'owner',
        source: { kind: 'plugin', pluginId: 'happier.triage', itemId: `item-${index}` },
        title: `Service ${index} recovered`,
        type: 'decision',
        resolved: true,
      });
    });

    await firstListStarted;
    await new Promise((r) => setTimeout(r, 25));
    releaseFirstList();

    const results = await Promise.all(concurrent);
    expect(results.every((r) => r.changed === false)).toBe(true);
    expect(listGets).toBe(1);

    const write = (mode: 'plain' | 'e2ee', itemId: string, resolved: boolean) => createAccountArtifactStore({
      credentials: mode === 'plain' ? boundary.credentials : { ...boundary.credentials,
        encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } },
      getAccountEncryptionMode: async () => mode,
    }).writeNotice({ accountId: 'owner', source: { kind: 'plugin', pluginId: 'happier.triage', itemId },
      title: 'Later', type: 'decision', resolved });
    // A new notice after the first list needs no second one, and neither does its next version.
    const opened = await write('plain', 'item-after', false);
    expect(opened).toMatchObject({ changed: true, opened: true });
    expect(await write('plain', 'item-after', true)).toMatchObject({ artifactId: opened.artifactId, changed: true });
    expect(await write('plain', 'item-absent', true)).toMatchObject({ changed: false });
    expect(listGets).toBe(1);

    boundary.rows.clear(); // The conversion re-encodes rows; this checks only that both modes list for themselves.
    await write('e2ee', 'item-absent', true);
    expect(listGets).toBe(2);
    await write('plain', 'item-absent', true);
    expect(listGets).toBe(3);
  });

  it('never shares an in-flight retained-notice scan across different tokens and isolates waiter cancellation', async () => {
    const boundary = createPlainAccountArtifactHttpBoundary('second-owner');
    let listGets = 0;
    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    const firstStarted = new Promise<void>((r) => { firstEntered = r; });

    vi.spyOn(axios, 'get').mockImplementation((async (url: string, config?: { signal?: AbortSignal }) => {
      config?.signal?.throwIfAborted();
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (pathname === '/v1/artifacts') {
        listGets += 1;
        if (listGets === 1) {
          firstEntered();
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => reject(config?.signal?.reason ?? new Error('aborted'));
            if (config?.signal?.aborted) return onAbort();
            config?.signal?.addEventListener('abort', onAbort, { once: true });
            void firstGate.then(() => {
              config?.signal?.removeEventListener('abort', onAbort);
              resolve();
            });
          });
        }
        config?.signal?.throwIfAborted();
        return { status: 200, data: artifactListResponse(url, [...boundary.rows.values()]) };
      }
      const row = boundary.rows.get(pathname.split('/')[3]!);
      return { status: row ? 200 : 404, data: row ?? {} };
    }) as typeof axios.get);

    const ac1 = new AbortController();
    const store1 = createAccountArtifactStore({
      credentials: boundary.credentials,
      getAccountEncryptionMode: async () => 'plain',
    });
    const store2 = createAccountArtifactStore({
      credentials: boundary.credentials,
      getAccountEncryptionMode: async () => 'plain',
    });
    const otherTokenCreds = { ...boundary.credentials, token: `${boundary.credentials.token}-rotated` };
    const storeOther = createAccountArtifactStore({
      credentials: otherTokenCreds,
      getAccountEncryptionMode: async () => 'plain',
    });

    const p1 = store1.writeNotice({
      accountId: 'second-owner',
      source: { kind: 'plugin', pluginId: 'p', itemId: 'item-1' },
      title: 't1',
      type: 'decision',
      resolved: true,
      signal: ac1.signal,
    });
    const p2 = store2.writeNotice({
      accountId: 'second-owner',
      source: { kind: 'plugin', pluginId: 'p', itemId: 'item-2' },
      title: 't2',
      type: 'decision',
      resolved: true,
    });

    await firstStarted;
    await new Promise((r) => setTimeout(r, 20));
    ac1.abort(new Error('waiter-1-cancelled'));
    await expect(p1).rejects.toThrow('waiter-1-cancelled');

    const pOther = storeOther.writeNotice({
      accountId: 'second-owner',
      source: { kind: 'plugin', pluginId: 'p', itemId: 'item-other' },
      title: 'other',
      type: 'decision',
      resolved: true,
    });

    releaseFirst();
    const [r2, rOther] = await Promise.all([p2, pOther]);
    expect(r2.changed).toBe(false);
    expect(rOther.changed).toBe(false);
    expect(listGets).toBe(2);
  });
});
