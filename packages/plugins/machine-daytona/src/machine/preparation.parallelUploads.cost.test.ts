import { describe, expect, it } from 'vitest';
import { createDaytonaContextFile } from './buildContext.js';
import { createDaytonaPreparationClient } from './preparation.js';

const abortableDelay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const makeFiles = () =>
  Array.from({ length: 6 }, (_, index) => ({
    path: `bin/chunk-${index}.bin`,
    contentsBase64: Buffer.from(`payload-file-${index}`).toString('base64'),
  }));

function createApiBoundary() {
  let postSnapshotCalls = 0;
  let postedContextHashes: string[] | undefined;
  const apiFetch: typeof fetch = async (input, init) => {
    init?.signal?.throwIfAborted();
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (url.pathname === '/api/api-keys/current') {
      return Response.json({ organizationId: 'org-one' });
    }
    if (url.pathname === '/api/snapshots/selected-base') {
      return Response.json({
        id: 'base-id',
        name: 'selected-base',
        state: 'active',
        sandboxClass: 'container',
        ref: 'registry.daytona.io/base@sha256:abc',
        imageName: 'debian:bookworm-slim',
      });
    }
    if (url.pathname === '/api/object-storage/push-access') {
      return Response.json({
        accessKey: 'temporary-key',
        secret: 'temporary-secret',
        sessionToken: 'temporary-session',
        storageUrl: 'https://storage.example',
        organizationId: 'org-one',
        bucket: 'builds',
        region: 'us-east-1',
      });
    }
    if (url.pathname === '/api/snapshots' && method === 'POST') {
      postSnapshotCalls += 1;
      const body = JSON.parse(String(init?.body)) as { buildInfo?: { contextHashes?: string[] } };
      postedContextHashes = body.buildInfo?.contextHashes;
      return Response.json({
        id: 'snapshot-one',
        name: 'happier-prepared-op-parallel',
        organizationId: 'org-one',
        state: 'active',
      });
    }
    return Response.json({ message: 'not found' }, { status: 404 });
  };
  return {
    apiFetch,
    get postSnapshotCalls() { return postSnapshotCalls; },
    get postedContextHashes() { return postedContextHashes; },
  };
}

const makeBuildInput = (operationId: string, files: ReturnType<typeof makeFiles>) => ({
  operationId,
  input: {
    launch: {
      provider: { pluginId: 'happier.machine.daytona', localId: 'daytona' },
      schemaVersion: 1,
      choices: { snapshot: 'selected-base' },
    },
    cli: {
      identity: 'public-release:0.3.0',
      versionId: '0.3.0',
      binaryPath: '/opt/happier/cli/happier',
      installScript: 'set -eu\nprintf "%s\\n" "ok"\n',
      files,
    },
  },
});

describe('Daytona sandbox preparation parallel payload upload contract', () => {
  it('overlaps all declared CLI context PUTs with matched call counts and preserved contextHashes order under reverse completion', async () => {
    const files = makeFiles();
    const expectedHashes = files.map(file => createDaytonaContextFile(file).hash);
    const indexByHash = new Map(expectedHashes.map((hash, index) => [hash, index]));
    const api = createApiBoundary();

    let activePuts = 0;
    let peakPuts = 0;
    let totalPuts = 0;
    const uniqueHashes = new Set<string>();
    const completionOrder: string[] = [];

    const storageFetch: typeof fetch = async (input, init) => {
      init?.signal?.throwIfAborted();
      const url = new URL(String(input));
      const hash = url.pathname.split('/').at(-2) ?? '';
      const index = indexByHash.get(hash) ?? 0;
      totalPuts += 1;
      uniqueHashes.add(hash);
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      try {
        // Earlier declared files finish later to prove output manifest preserves declaration order.
        await abortableDelay(38 - index * 5, init?.signal ?? undefined);
        completionOrder.push(hash);
        return new Response(null, { status: 200 });
      } finally {
        activePuts -= 1;
      }
    };

    const client = createDaytonaPreparationClient(api.apiFetch, undefined, { storageFetch });
    const result = await client.build(makeBuildInput('op-parallel', files));

    expect(result.kind).toBe('ready');
    expect(totalPuts).toBe(files.length);
    expect(uniqueHashes.size).toBe(files.length);
    expect(api.postSnapshotCalls).toBe(1);
    expect(api.postedContextHashes).toEqual(expectedHashes);
    expect(completionOrder).not.toEqual(expectedHashes);
    expect(peakPuts).toBe(files.length);
    expect(activePuts).toBe(0);
  });

  it('preserves declaration-order refusal on out-of-order partial upload failures with zero snapshot allocation', async () => {
    const files = makeFiles();
    const expectedHashes = files.map(file => createDaytonaContextFile(file).hash);
    const indexByHash = new Map(expectedHashes.map((hash, index) => [hash, index]));
    const api = createApiBoundary();

    let activePuts = 0;
    let peakPuts = 0;
    let totalPuts = 0;

    const storageFetch: typeof fetch = async (input, init) => {
      init?.signal?.throwIfAborted();
      const url = new URL(String(input));
      const hash = url.pathname.split('/').at(-2) ?? '';
      const index = indexByHash.get(hash) ?? 0;
      totalPuts += 1;
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      try {
        // File #0 fails with 403 (refused) at 30ms; File #3 fails with 503 (unknown) at 5ms.
        // Declaration-order 403 refusal must win after all in-flight PUTs settle.
        if (index === 0) {
          await abortableDelay(30, init?.signal ?? undefined);
          return new Response('private-denied', { status: 403 });
        }
        if (index === 3) {
          await abortableDelay(5, init?.signal ?? undefined);
          return new Response('private-unavailable', { status: 503 });
        }
        await abortableDelay(12, init?.signal ?? undefined);
        return new Response(null, { status: 200 });
      } finally {
        activePuts -= 1;
      }
    };

    const client = createDaytonaPreparationClient(api.apiFetch, undefined, { storageFetch });
    const result = await client.build(makeBuildInput('op-partial', files));

    expect(result).toEqual({ kind: 'refused', code: 'daytona_snapshot_context_upload_unavailable' });
    expect(peakPuts).toBe(files.length);
    expect(totalPuts).toBe(files.length);
    expect(activePuts).toBe(0);
    expect(api.postSnapshotCalls).toBe(0);
  });

  it('aborts in-flight uploads cleanly on AbortSignal cancellation without allocating a snapshot', async () => {
    const files = makeFiles();
    const expectedHashes = files.map(file => createDaytonaContextFile(file).hash);
    const indexByHash = new Map(expectedHashes.map((hash, index) => [hash, index]));

    // Pre-aborted signal makes zero PUTs and zero snapshot POSTs.
    const preApi = createApiBoundary();
    let prePuts = 0;
    const preController = new AbortController();
    preController.abort(new Error('pre_cancelled'));
    const preResult = await createDaytonaPreparationClient(preApi.apiFetch, preController.signal, {
      storageFetch: async () => { prePuts += 1; return new Response(null, { status: 200 }); },
    }).build(makeBuildInput('op-pre-abort', files));
    expect(preResult.kind).toBe('unknown');
    expect(prePuts).toBe(0);
    expect(preApi.postSnapshotCalls).toBe(0);

    // Mid-flight abort cancels all overlapping PUTs cleanly with zero snapshot POSTs.
    const midApi = createApiBoundary();
    const midController = new AbortController();
    let activePuts = 0;
    let peakPuts = 0;
    let abortedObservers = 0;

    const storageFetch: typeof fetch = async (input, init) => {
      init?.signal?.throwIfAborted();
      const url = new URL(String(input));
      const hash = url.pathname.split('/').at(-2) ?? '';
      const index = indexByHash.get(hash) ?? 0;
      activePuts += 1;
      peakPuts = Math.max(peakPuts, activePuts);
      try {
        if (index === 1) {
          await abortableDelay(6, init?.signal ?? undefined);
          midController.abort(new Error('mid_cancelled'));
          init?.signal?.throwIfAborted();
        }
        try {
          await abortableDelay(40, init?.signal ?? undefined);
        } catch (error) {
          if (init?.signal?.aborted) abortedObservers += 1;
          throw error;
        }
        return new Response(null, { status: 200 });
      } finally {
        activePuts -= 1;
      }
    };

    const midResult = await createDaytonaPreparationClient(midApi.apiFetch, midController.signal, { storageFetch })
      .build(makeBuildInput('op-mid-abort', files));

    expect(midResult).toMatchObject({
      kind: 'unknown',
      code: 'daytona_snapshot_build_unconfirmed',
      nativeOperationRef: { value: { name: 'happier-prepared-op-mid-abort', organizationId: 'org-one' } },
    });
    expect(peakPuts).toBe(files.length);
    expect(activePuts).toBe(0);
    expect(abortedObservers).toBeGreaterThanOrEqual(files.length - 1);
    expect(midApi.postSnapshotCalls).toBe(0);
  });
});
