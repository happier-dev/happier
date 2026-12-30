import { describe, expect, it, vi } from 'vitest';

import { createHttpStatusError } from '@/api/client/httpStatusError';
import type { FileBackedTranscriptSessionStore } from './fileBackedTranscripts/store';
import {
  createSessionTranscriptFollowLeaseRegistry,
  followSessionTranscript,
  importSessionTranscript,
  pageSessionTranscript,
  readSessionTranscriptAfter,
  searchSessionTranscript,
} from './transcriptQueries';

type TestItem = Readonly<{ id: string; text?: string }>;

function createDeferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function createStore(overrides?: Partial<FileBackedTranscriptSessionStore<TestItem>>): FileBackedTranscriptSessionStore<TestItem> {
  return {
    warm: async () => undefined,
    dispose: async () => undefined,
    setLifecycleState: async () => undefined,
    pageOlder: async () => ({ items: [], nextCursor: null, hasMore: false, tailCursor: null, truncated: false }),
    readAfter: async () => ({ items: [], nextCursor: null, truncated: false }),
    getTailCursor: () => null,
    subscribe: () => () => undefined,
    getTitle: async () => null,
    getWorkingDirectory: async () => null,
    getActivity: async () => null,
    getPreview: async () => null,
    ...overrides,
  };
}

describe('session transcript action query helpers', () => {
  it('pages transcript rows through the bounded store cursor API', async () => {
    const pageOlder = vi.fn(async () => ({
      items: [{ id: 'row-1' }],
      nextCursor: 'older-1',
      hasMore: true,
      tailCursor: 'tail-1',
      truncated: false,
    }));
    const store = createStore({ pageOlder });

    await expect(pageSessionTranscript({
      store,
      input: { cursor: 'cursor-1', maxBytes: 4096, maxItems: 25 },
    })).resolves.toEqual({
      ok: true,
      items: [{ id: 'row-1' }],
      nextCursor: 'older-1',
      hasMore: true,
      tailCursor: 'tail-1',
      truncated: false,
    });

    expect(pageOlder).toHaveBeenCalledWith({ cursor: 'cursor-1', maxBytes: 4096, maxItems: 25 }, undefined);
  });

  it('reads transcript deltas only after a cursor', async () => {
    const readAfter = vi.fn(async () => ({
      items: [{ id: 'row-2' }],
      nextCursor: 'tail-2',
      truncated: false,
    }));
    const store = createStore({ readAfter });

    await expect(readSessionTranscriptAfter({
      store,
      input: { cursor: 'tail-1', maxBytes: 4096, maxItems: 25 },
    })).resolves.toEqual({
      ok: true,
      items: [{ id: 'row-2' }],
      nextCursor: 'tail-2',
      truncated: false,
    });

    expect(readAfter).toHaveBeenCalledWith({ cursor: 'tail-1', maxBytes: 4096, maxItems: 25 }, undefined);
  });

  it('resumes transcript search after the last examined row', async () => {
    const rows = [
      { id: 'row-1', text: 'first needle' },
      { id: 'row-2', text: 'skip' },
      { id: 'row-3', text: 'third needle' },
      { id: 'row-4', text: 'fourth needle' },
    ];
    const readAfter = vi.fn(async (input: unknown) => {
      const { cursor, maxItems } = input as { cursor: string; maxItems: number };
      const offset = Number(cursor);
      const items = rows.slice(offset, offset + maxItems);
      const next = offset + items.length;
      return { items, nextCursor: String(next), truncated: next < rows.length };
    });
    const store = createStore({ readAfter });
    const input = { query: 'needle', maxItems: 2, maxReads: 4 };

    const result = await searchSessionTranscript({ store, input });
    expect(result).toEqual({ ok: true, items: [rows[0], rows[2]], nextCursor: '3', truncated: true });
    if (!result.ok) throw new Error('Expected transcript search results');
    expect(readAfter.mock.calls.map(([request]) => request)).toEqual([
      { cursor: '0', maxBytes: 64 * 1024, maxItems: 2 },
      { cursor: '2', maxBytes: 64 * 1024, maxItems: 1 },
    ]);
    await expect(searchSessionTranscript({
      store,
      input: { ...input, cursor: result.nextCursor },
    })).resolves.toEqual({ ok: true, items: [rows[3]], nextCursor: '4', truncated: false });
  });

  it('imports transcript rows through a caller-provided bounded writer', async () => {
    const writeItems = vi.fn(async () => ({ imported: 1, cursor: 'tail-1' }));

    await expect(importSessionTranscript({
      input: { items: [{ id: 'row-1' }, { id: 'row-2' }], maxItems: 1 },
      writeItems,
    })).resolves.toEqual({ ok: true, imported: 1, cursor: 'tail-1' });

    expect(writeItems).toHaveBeenCalledWith([{ id: 'row-1' }]);
  });

  it('returns the existing upgrade_required action result when the historical import route is unavailable', async () => {
    const writeItems = vi.fn(async () => {
      throw createHttpStatusError(404, 'Server upgrade required before transcript import.', 'upgrade_required');
    });

    await expect(importSessionTranscript({
      input: { items: [{ id: 'row-1' }] },
      writeItems,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'upgrade_required',
      message: 'Server upgrade required before transcript import.',
    });

    expect(writeItems).toHaveBeenCalledOnce();
  });
});

describe('session transcript follow leases', () => {
  it('isolates identical lease ids by canonical session identity', async () => {
    const sessionOneUnsubscribe = vi.fn();
    const sessionTwoUnsubscribe = vi.fn();
    const storeOne = createStore({
      readAfter: async () => ({ items: [], nextCursor: 'tail-1', truncated: false }),
      subscribe: () => sessionOneUnsubscribe,
    });
    const storeTwo = createStore({
      readAfter: async () => ({ items: [], nextCursor: 'tail-2', truncated: false }),
      subscribe: () => sessionTwoUnsubscribe,
    });
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });

    await expect(followSessionTranscript({
      store: storeOne,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'shared-lease', cursor: 'tail' },
    })).resolves.toMatchObject({ ok: true, leaseId: 'shared-lease' });
    await expect(followSessionTranscript({
      store: storeTwo,
      registry,
      sessionId: 'session-2',
      input: { leaseId: 'shared-lease', cursor: 'tail' },
    })).resolves.toMatchObject({ ok: true, leaseId: 'shared-lease' });

    await expect(registry.release({ sessionId: 'session-1', leaseId: 'shared-lease' })).resolves.toBe(true);
    expect(sessionOneUnsubscribe).toHaveBeenCalledOnce();
    expect(sessionTwoUnsubscribe).not.toHaveBeenCalled();
    expect(registry.activeCount()).toBe(1);

    await expect(registry.release({ sessionId: 'session-2', leaseId: 'shared-lease' })).resolves.toBe(true);
    expect(sessionTwoUnsubscribe).toHaveBeenCalledOnce();
    expect(registry.activeCount()).toBe(0);
  });

  it('deletes a lease before awaiting disposal so a second release is idempotent', async () => {
    const disposal = createDeferred<void>();
    const release = vi.fn(() => disposal.promise);
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });

    expect(registry.retain({
      sessionId: 'session-1',
      leaseId: 'lease-1',
      idleTtlMs: 1000,
      release,
    })).toBe(true);

    const firstRelease = registry.release({ sessionId: 'session-1', leaseId: 'lease-1' });
    expect(registry.activeCount()).toBe(0);
    await expect(registry.release({ sessionId: 'session-1', leaseId: 'lease-1' })).resolves.toBe(false);
    expect(release).toHaveBeenCalledOnce();

    disposal.resolve();
    await expect(firstRelease).resolves.toBe(true);
  });

  it('retains live observers without a guessed capacity and releases them idempotently', async () => {
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });
    const released = new Set<string>();
    try {
      for (let index = 0; index < 17; index++) {
        const leaseId = `lease-${index}`;
        expect(registry.retain({ sessionId: 'session-1', leaseId, idleTtlMs: 1000,
          release: async () => { released.add(leaseId); },
        })).toBe(true);
      }
      expect(registry.activeCount()).toBe(17);
      await registry.release({ sessionId: 'session-1', leaseId: 'lease-0' });
      await registry.release({ sessionId: 'session-1', leaseId: 'lease-0' });
      expect(registry.activeCount()).toBe(16);
      expect([...released]).toEqual(['lease-0']);
    } finally {
      await registry.dispose();
    }
    expect(registry.activeCount()).toBe(0);
    expect(released.size).toBe(17);
  });

  it('releases the retained lease when the initial transcript read fails', async () => {
    const initialReadError = new Error('initial transcript read failed');
    const unsubscribe = vi.fn();
    const readAfter = vi.fn()
      .mockRejectedValueOnce(initialReadError)
      .mockResolvedValueOnce({ items: [], nextCursor: 'tail-2', truncated: false });
    const store = createStore({
      readAfter,
      subscribe: () => unsubscribe,
    });
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });

    await expect(followSessionTranscript({
      store,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'failed-lease', cursor: 'tail' },
    })).rejects.toBe(initialReadError);

    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(registry.activeCount()).toBe(0);
    await expect(followSessionTranscript({
      store,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'replacement-capacity', cursor: 'tail' },
    })).resolves.toMatchObject({ ok: true, leaseId: 'replacement-capacity' });
    expect(registry.activeCount()).toBe(1);
  });

  it('does not release a newer same-id replacement when an older initial read fails', async () => {
    const staleReadError = new Error('stale initial transcript read failed');
    const staleRead = createDeferred<never>();
    const readAfter = vi.fn()
      .mockImplementationOnce(async () => await staleRead.promise)
      .mockResolvedValueOnce({ items: [], nextCursor: 'tail-current', truncated: false });
    const staleUnsubscribe = vi.fn();
    const currentUnsubscribe = vi.fn();
    const store = createStore({
      readAfter,
      subscribe: vi.fn()
        .mockReturnValueOnce(staleUnsubscribe)
        .mockReturnValueOnce(currentUnsubscribe),
    });
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });

    const staleFollow = followSessionTranscript({
      store,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'shared-lease', cursor: 'tail-stale' },
    });
    await expect(followSessionTranscript({
      store,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'shared-lease', cursor: 'tail-current' },
    })).resolves.toMatchObject({ ok: true, leaseId: 'shared-lease' });

    staleRead.reject(staleReadError);
    await expect(staleFollow).rejects.toBe(staleReadError);

    expect(staleUnsubscribe).toHaveBeenCalledOnce();
    expect(currentUnsubscribe).not.toHaveBeenCalled();
    expect(registry.activeCount()).toBe(1);
  });

  it('expires idle follow leases with a host policy override', async () => {
    vi.useFakeTimers();
    try {
      const unsubscribe = vi.fn();
      const store = createStore({
        readAfter: async () => ({ items: [], nextCursor: 'tail', truncated: false }),
        subscribe: () => unsubscribe,
      });
      const registry = createSessionTranscriptFollowLeaseRegistry({
        idleTtlMs: 60_000,
        hostPolicy: { idleTtlMs: 10 },
      });

      await followSessionTranscript({
        store,
        registry,
        sessionId: 'session-1',
        input: { leaseId: 'lease-1', cursor: 'tail' },
      });
      await vi.advanceTimersByTimeAsync(11);

      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(registry.activeCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces active follow updates and delivers the latest queued update', async () => {
    let listener: Parameters<FileBackedTranscriptSessionStore<TestItem>['subscribe']>[0] | null = null;
    let releaseFirstUpdate: (() => void) | null = null;
    const firstUpdateReleased = new Promise<void>((resolve) => {
      releaseFirstUpdate = resolve;
    });
    const store = createStore({
      readAfter: async () => ({ items: [], nextCursor: 'tail', truncated: false }),
      subscribe: (nextListener) => {
        listener = nextListener;
        return () => undefined;
      },
    });
    const delivered: string[] = [];
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });
    const emitUpdate = (update: Parameters<NonNullable<typeof listener>>[0]) => {
      if (!listener) {
        throw new Error('Expected transcript follow listener to be registered');
      }
      listener(update);
    };
    const releaseQueuedUpdate = () => {
      if (!releaseFirstUpdate) {
        throw new Error('Expected first transcript update release callback to be registered');
      }
      releaseFirstUpdate();
    };

    await followSessionTranscript({
      store,
      registry,
      sessionId: 'session-1',
      input: { leaseId: 'lease-1', cursor: 'tail' },
      onUpdate: async (update) => {
        const firstItem = update.items[0];
        if (firstItem) {
          delivered.push(firstItem.id);
        }
        if (firstItem?.id === 'first') {
          await firstUpdateReleased;
        }
      },
    });

    emitUpdate({ items: [{ id: 'first' }], nextCursor: 'tail-1', truncated: false });
    await Promise.resolve();
    emitUpdate({ items: [{ id: 'second' }], nextCursor: 'tail-2', truncated: false });
    await Promise.resolve();

    expect(delivered).toEqual(['first']);
    releaseQueuedUpdate();
    await Promise.resolve();
    await Promise.resolve();

    expect(delivered).toEqual(['first', 'second']);
  });
});
