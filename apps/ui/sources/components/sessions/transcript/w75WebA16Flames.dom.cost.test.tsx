// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  invalidateScopedWebTranscriptScrollMetrics,
  resolveWebTranscriptScrollMetrics,
  withWebTranscriptScrollMetricsScope,
} from './webTranscriptScrollMetrics';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { applyAcknowledgedAcpCatalog, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('W75-WEB-A16 Flames (#3, #8a) — DOM & React Cost Contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    resetAcpCatalogSnapshotsForTests();
  });

  it('F3: withWebTranscriptScrollMetricsScope coalesces N reads to 1 DOM layout read, 0 reads if unused, and invalidates on write', () => {
    const scroller = document.createElement('div');
    document.body.appendChild(scroller);
    let currentScrollTop = 120;
    let getterReads = 0;
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => { getterReads += 1; return currentScrollTop; } });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => { getterReads += 1; return 4000; } });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => { getterReads += 1; return 600; } });

    // Unused scope performs 0 DOM reads.
    withWebTranscriptScrollMetricsScope(() => {});
    expect(getterReads).toBe(0);

    // 10 reads inside one dispatch trigger only 1 physical DOM read (3 getters).
    withWebTranscriptScrollMetricsScope(() => {
      for (let i = 0; i < 10; i += 1) {
        const m = resolveWebTranscriptScrollMetrics({ root: scroller, scrollElement: scroller, win: window });
        expect(m?.scrollTop).toBe(120);
      }
      expect(getterReads).toBe(3);

      // Programmatic scrollTop mutation + invalidation immediately observes live scrollTop.
      currentScrollTop = 540;
      invalidateScopedWebTranscriptScrollMetrics(scroller);
      const afterWrite = resolveWebTranscriptScrollMetrics({ root: scroller, scrollElement: scroller, win: window });
      expect(afterWrite?.scrollTop).toBe(540);
      expect(getterReads).toBe(6);
    });
  });

  it('F8a: useAcpCatalog does not re-render Scope A consumers when Scope B publishes updates and keeps write identity stable', async () => {
    const scopeA = { serverId: 'srv-a', accountId: 'acct-1' };
    const scopeB = { serverId: 'srv-b', accountId: 'acct-1' };
    let rendersA = 0;
    const writes: Array<unknown> = [];

    function ConsumerA() {
      rendersA += 1;
      const { write } = useAcpCatalog(scopeA);
      writes.push(write);
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<ConsumerA />);
      });
      const initialRenders = rendersA;

      // 15 updates on unrelated Scope B must trigger 0 re-renders on ConsumerA.
      await act(async () => {
        for (let rev = 1; rev <= 15; rev += 1) {
          applyAcknowledgedAcpCatalog(scopeB, { v: 1, definitions: [] }, rev, true);
        }
      });
      expect(rendersA).toBe(initialRenders);

      // Updating Scope A re-renders ConsumerA, while write keeps its referential identity.
      await act(async () => {
        applyAcknowledgedAcpCatalog(scopeA, { v: 1, definitions: [] }, 1, true);
      });
      expect(rendersA).toBe(initialRenders + 1);
      expect(writes[writes.length - 1]).toBe(writes[0]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
