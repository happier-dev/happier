import { describe, expect, it } from 'vitest';
import { recoverTriageSessionLinksForSessionsV1 } from './readEntrySessionLinks.js';
import { reconcileMergedSuccessor } from './reconcileMergedSuccessor.js';
import { linkEntryToSession } from './entrySessionLinks.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { TESTKIT_LINK_DISPLAY, createTestkitSourceSessionRelations, testkitReadOnlySourceSnapshot } from './testkit/entrySessionTestkit.test-support.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('W71 Triage session link recovery and conflict-fallback concurrency cost contracts', () => {
  it('overlaps per-session recovery queries when bulk multi-prefix read fails', async () => {
    const fixture = createTestkitCorpusCollections();
    const entry = testkitEntryRef({ entryId: '101' });
    for (const sessionId of ['s-1', 's-2', 's-3', 's-4']) {
      await linkEntryToSession({
        collections: fixture.collections,
        entryRef: entry,
        display: TESTKIT_LINK_DISPLAY,
        sessionId,
        nowMs: 1_760_000_000_000,
      });
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const overlapped = createDeferred();
    const base = fixture.collections.sessionLinks;

    const boundary = {
      ...base,
      async query(input: Parameters<typeof base.query>[0], options?: Parameters<typeof base.query>[1]) {
        if ('prefixes' in input && input.prefixes && input.prefixes.length > 1) {
          throw new Error('bulk_session_read_failed');
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight >= 3) overlapped.resolve();
        await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
        inFlight -= 1;
        if ('prefix' in input && input.prefix?.[0] === 's-bad') {
          throw new Error('unreadable_session');
        }
        return base.query(input, options);
      },
    };

    const result = await recoverTriageSessionLinksForSessionsV1(boundary, ['s-1', 's-bad', 's-2', 's-3', 's-4']);
    expect(result.incomplete).toBe(true);
    expect(result.links.map((l) => l.sessionId)).toEqual(['s-1', 's-2', 's-3', 's-4']);
    expect(maxInFlight).toBeGreaterThanOrEqual(3);
  });

  it('overlaps per-session conflict-fallback batch writes in reconcileMergedSuccessor', async () => {
    const fixture = createTestkitCorpusCollections();
    const predecessor = testkitEntryRef({ entryId: '201' });
    const successor = testkitEntryRef({ entryId: '202' });
    for (const sessionId of ['sess-a', 'sess-b', 'sess-c', 'sess-d']) {
      await linkEntryToSession({
        collections: fixture.collections,
        entryRef: predecessor,
        display: TESTKIT_LINK_DISPLAY,
        sessionId,
        nowMs: 1_760_000_000_000,
      });
    }

    let firstBatchForcedConflict = false;
    let inFlight = 0;
    let maxInFlight = 0;
    const overlapped = createDeferred();
    const base = fixture.collections.sessionLinks;

    const boundary = {
      ...base,
      async batch(ops: Parameters<typeof base.batch>[0], options?: Parameters<typeof base.batch>[1]) {
        if (!firstBatchForcedConflict && ops.length > 1) {
          firstBatchForcedConflict = true;
          return { status: 'conflict' as const, conflicts: [] };
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight >= 3) overlapped.resolve();
        await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
        inFlight -= 1;
        return base.batch(ops, options);
      },
    };

    const sourceRelations = createTestkitSourceSessionRelations(fixture.collections, testkitReadOnlySourceSnapshot());
    const outcome = await reconcileMergedSuccessor({
      collections: { sessionLinks: boundary },
      sourceRelations,
      entryRef: predecessor,
      successorEntryRef: successor,
    });

    expect(outcome.status).toBe('reconciled');
    expect(maxInFlight).toBeGreaterThanOrEqual(3);
  });
});
