import { describe, expect, it, vi } from 'vitest';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { createTriageSourceSessionRelations } from './sourceSessionRelations.js';
import { linkEntryToSession } from './entrySessionLinks.js';
import { testkitConfiguredInstance, testkitReadOnlySourceSnapshot, TESTKIT_LINK_DISPLAY } from './testkit/entrySessionTestkit.test-support.js';

async function measureFilterCalls(linkCount: number): Promise<{ links: number; filterCalls: number }> {
  const { collections, control } = createTestkitCorpusCollections();
  const baseEntry = testkitEntryRef();
  const sourceQualifiedId = `${baseEntry.source.pluginId}/${baseEntry.source.localId}`;
  for (let i = 0; i < 20; i++) {
    const configured = testkitConfiguredInstance({
      instance: { ...testkitConfiguredInstance().instance, sourceInstanceId: `inst-${i}` },
    });
    control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: `${String(i).padStart(2, '0')}${"a".repeat(41)}`,
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: i + 1,
      sourceQualifiedId,
      configured,
    }));
  }
  for (let i = 0; i < linkCount; i++) {
    await linkEntryToSession({
      collections,
      entryRef: { ...baseEntry, entryId: `entry-${i}` },
      sessionId: `session-${i}`,
      display: TESTKIT_LINK_DISPLAY,
      nowMs: 1000 + i,
    });
  }

  const relations = createTriageSourceSessionRelations({
    signal: new AbortController().signal,
    services: {
      actions: {},
      targetedContributions: {
        observeForSelf: () => ({
          readCurrent: async () => testkitReadOnlySourceSnapshot(),
          dispose() {},
        }),
      },
    },
  } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections);

  const filterSpy = vi.spyOn(Array.prototype, 'filter');
  try {
    const result = await relations.readSessions(Array.from({ length: linkCount }, (_, i) => `session-${i}`));
    return { links: result.links.length, filterCalls: filterSpy.mock.calls.length };
  } finally {
    filterSpy.mockRestore();
  }
}

describe('W57-B Triage sourceSessionRelations corpus projection cost contract', () => {
  it('eliminates O(N*L) per-link corpusLanes.filter & repeated selectConfiguredInstance scans (0 marginal filter calls per link)', async () => {
    const small = await measureFilterCalls(40);
    const large = await measureFilterCalls(120);
    expect(small.links).toBe(40);
    expect(large.links).toBe(120);
    // BEFORE (HEAD): 40 links -> ~191 filter calls, 120 links -> ~431 filter calls (+240 marginal calls = 3 filters per link).
    // AFTER (W57-B): O(L) setup only -> 0 marginal Array.prototype.filter calls as links scale from 40 -> 120!
    expect(large.filterCalls - small.filterCalls).toBe(0);
    expect(large.filterCalls).toBeLessThan(100);
  });
});
