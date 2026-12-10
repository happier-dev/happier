import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionMessageV1, SessionMessagesPageV1 } from '@happier-dev/protocol';
import { drainSessionMessagesAfter } from './drainSessionMessagesAfter.js';
import { repairSessionMessagesTargets } from './repairSessionMessagesTargets.js';

function makeMsg(seq: number): SessionMessageV1 {
  return {
    id: `m-${seq}`,
    seq,
    localId: null,
    sidechainId: null,
    messageRole: 'user',
    createdAt: seq,
    updatedAt: seq,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `msg-${seq}` } } },
  } as unknown as SessionMessageV1;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W75 sync-client drain/repair hot-loop cost contracts', () => {
  it('drainSessionMessagesAfter avoids Array.prototype.sort and filter on already-ordered strictly ascending pages', async () => {
    const pages: SessionMessagesPageV1[] = [];
    for (let p = 0; p < 5; p += 1) {
      const start = p * 200 + 1;
      const messages = Array.from({ length: 200 }, (_, i) => makeMsg(start + i));
      pages.push({
        messages,
        hasMore: p < 4,
        nextAfterSeq: p < 4 ? start + 199 : null,
      } as unknown as SessionMessagesPageV1);
    }

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const filterSpy = vi.spyOn(Array.prototype, 'filter');

    let pageIdx = 0;
    let totalDelivered = 0;
    const controller = new AbortController();
    const res = await drainSessionMessagesAfter({
      afterSeq: 0,
      signal: controller.signal,
      fetchPage: async () => pages[pageIdx++]!,
      onPage: (msgs) => {
        totalDelivered += msgs.length;
      },
    });

    expect(res.lastSeq).toBe(1000);
    expect(totalDelivered).toBe(1000);
    expect(sortSpy).toHaveBeenCalledTimes(0);
    expect(filterSpy).toHaveBeenCalledTimes(0);
  });

  it('repairSessionMessagesTargets avoids redundant sort and per-batch slice/filter/map allocations on ordered targets', async () => {
    const targets = Array.from({ length: 60 }, (_, i) => ({ messageId: `m-${i * 2 + 1}`, seq: i * 2 + 1 }));
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    const sliceSpy = vi.spyOn(Array.prototype, 'slice');

    const controller = new AbortController();
    const resolved = await repairSessionMessagesTargets({
      targets,
      pageSize: 10,
      signal: controller.signal,
      fetchPage: async (afterSeq) => {
        const messages = Array.from({ length: 10 }, (_, i) => makeMsg(afterSeq + 1 + i));
        return { messages, hasMore: false, nextAfterSeq: null } as unknown as SessionMessagesPageV1;
      },
    });

    expect(resolved.size).toBe(60);
    expect(sortSpy).toHaveBeenCalledTimes(0);
    expect(filterSpy).toHaveBeenCalledTimes(0);
    expect(sliceSpy).toHaveBeenCalledTimes(0);
  });
});
