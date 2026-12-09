import * as React from 'react';
import { act } from 'react';
import renderer from 'react-test-renderer';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatHappierDiffStat } from './presentation/content/DiffStat.js';
import {
  captureClockOf,
  formatCaptureShare,
  displayDatabaseStatementShape,
} from './components/capture/capturePresentation.js';
import { layoutHappierSunburst, type HappierSunburstNode } from './presentation/data/sunburstLayout.js';
import { PluginHostApiProvider } from './hostApi/context.js';
import {
  useReviewCommentProposalsForEntry,
  type ReviewCommentProposalReadV1,
} from './hostApi/reviewCommentProposals.public.js';
import { reviewDetailProjection } from './hostApi/reviewDetailProjection.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('W66-PKGS-SDK-MCP-P5 plugin-ui cost contracts', () => {
  it('caches Intl.NumberFormat in formatHappierDiffStat with Hermes constructor-identity invalidation', () => {
    const OriginalNumberFormat = Intl.NumberFormat;
    let ctorCalls = 0;
    const CountingNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      ctorCalls += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    vi.spyOn(Intl, 'NumberFormat', 'get').mockReturnValue(CountingNumberFormat);

    expect(formatHappierDiffStat(1234, 567, { locale: 'en-US' })).toEqual({
      added: '+1,234',
      removed: '−567',
    });
    for (let i = 1; i <= 100; i += 1) {
      const formatted = formatHappierDiffStat(1000 + i, 200 + i, { locale: 'en-US' });
      expect(formatted.added).toContain('+' );
      expect(formatted.removed).toContain('−');
    }
    // BEFORE: 202 Intl.NumberFormat / toLocaleString allocations (no cache).
    // AFTER: 1 cached Intl.NumberFormat per locale under the active constructor identity.
    expect(ctorCalls).toBe(1);

    // Invalid locale degrades safely instead of throwing.
    const fallback = formatHappierDiffStat(42, 7, { locale: 'not_a_real_locale_tag!!' });
    expect(fallback.added).toBe('+42');
    expect(fallback.removed).toBe('−7');
  });

  it('guards capturePresentation Intl caches against constructor replacement (Hermes safety)', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat;
    const OriginalNumberFormat = Intl.NumberFormat;
    let dtCalls = 0;
    let nfCalls = 0;
    const CountingDateTimeFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      dtCalls += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;
    const CountingNumberFormat = function (
      this: unknown,
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      nfCalls += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;

    // Warm under real Intl constructors first so stale cache entries exist on old code.
    expect(captureClockOf('en-US', 1_700_000_000_123)).toBeTruthy();
    expect(formatCaptureShare(0.42, 'en-US')).toBe('42%');

    vi.spyOn(Intl, 'DateTimeFormat', 'get').mockReturnValue(CountingDateTimeFormat);
    vi.spyOn(Intl, 'NumberFormat', 'get').mockReturnValue(CountingNumberFormat);

    for (let i = 0; i < 20; i += 1) {
      expect(captureClockOf('en-US', 1_700_000_000_000 + i)).toBeTruthy();
      expect(formatCaptureShare(0.42, 'en-US')).toBe('42%');
    }
    // BEFORE: unguarded Map keeps stale formatters from before constructor swap (dtCalls === 0, nfCalls === 0).
    // AFTER: ctor-identity guard invalidates stale entries once and reuses the new constructor (dtCalls === 1, nfCalls === 1).
    expect(dtCalls).toBe(1);
    expect(nfCalls).toBe(1);
    expect(displayDatabaseStatementShape('select count ( * ) from "users" where id >= ?')).toBe('select count(*) from "users" where id >= ?');
  });

  it('avoids O(N^2) Array.prototype.includes scanning in layoutHappierSunburst', () => {
    const nodes: HappierSunburstNode[] = Array.from({ length: 200 }, (_, i) => ({
      key: `item-${i}`,
      value: i === 100 ? 0.001 : 100,
    }));
    const includesSpy = vi.spyOn(Array.prototype, 'includes');
    const result = layoutHappierSunburst(nodes, {
      rings: [{ inner: 40, outer: 80 }],
      minArcPx: 1,
    });
    const includesCalls = includesSpy.mock.calls.length;
    includesSpy.mockRestore();
    expect(result.arcs.length).toBe(200);
    // Exact order preservation when exactly 1 small item is promoted back into kept.
    expect(result.arcs[100]!.key).toBe('item-100');
    // BEFORE: 200 Array.prototype.includes calls scanning up to 200 items each (O(N^2)).
    // AFTER: 0 Array.prototype.includes calls (O(N)).
    expect(includesCalls).toBe(0);
  });

  it('parallelizes linked-session proposal reads in useReviewCommentProposalsForEntry and reuses TextDecoder', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const executeAction = vi.fn(async (_action: unknown, input: unknown) => {
      const request = input as Readonly<{ sessionId: string }>;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlight -= 1;
      return { items: [], cursor: null, sessionId: request.sessionId };
    });
    const hostApi = {
      executeAction,
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;

    const reads: ReviewCommentProposalReadV1[] = [];
    function Probe() {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['s-1', 's-2', 's-3', 's-4'],
        entry: { kind: 'pullRequest', url: 'https://example.com/pr/1' },
      }));
      return null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>);
    });
    try {
      await vi.waitFor(() => expect(reads.at(-1)).toMatchObject({ status: 'ready', proposals: [] }));
      expect(executeAction).toHaveBeenCalledTimes(4);
      // BEFORE: maxInFlight === 1 (serial await for-of loop over linkedSessionIds).
      // AFTER: maxInFlight >= 4 (concurrent per-session reads).
      expect(maxInFlight).toBeGreaterThanOrEqual(4);
    } finally {
      act(() => tree?.unmount());
    }

    // TextDecoder reuse in reviewDetailProjection.decode
    const payloadBytes = new TextEncoder().encode(JSON.stringify({ review: { id: 'r1' }, human: { needsYou: false } }));
    const OriginalTextDecoder = globalThis.TextDecoder;
    let decoderCtors = 0;
    class CountingTextDecoder extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        decoderCtors += 1;
      }
    }
    vi.stubGlobal('TextDecoder', CountingTextDecoder);
    for (let i = 0; i < 20; i += 1) {
      reviewDetailProjection.decode({ contentType: 'application/json', digest: 'd1', bytes: payloadBytes }, undefined);
    }
    // BEFORE: 20 TextDecoder allocations. AFTER: 0.
    expect(decoderCtors).toBe(0);
  });
});
