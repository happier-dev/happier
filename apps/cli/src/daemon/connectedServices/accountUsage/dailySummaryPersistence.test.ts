import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { buildProviderAccountUsageRecordId, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import { QualifiedProviderAccountUsageWriteV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { maintainProviderAccountUsageDaySummaries } from './dailySummaryPersistence';
import { buildProviderAccountUsageDaySummaryV1, computeProviderAccountUsageDaySummaryBasisDigest, deriveProviderAccountUsageDayQuotaHistoryV1, openProviderAccountUsageDaySummaryV1,
  sealProviderAccountUsageDaySummaryV1, ProviderAccountUsageDaySummaryWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { createProviderAccountUsageDaySummaryAdmission, persistProviderAccountUsageWithDaySummaries } from './persistence';
import { logger } from '@/ui/logger';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

function openPlainWrite(value: unknown) {
  const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(value);
  return openProviderAccountUsageDaySummaryV1({ recordId: write.recordId, dayStartAtMs: write.dayStartAtMs,
    accountMode: 'plain', content: write.payload.content });
}

describe('key-holding quota summary maintenance', () => {
  describe('producer clock extrema upgrades', () => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const sample = (fetchedAtMs: number, observedAtMs: number, used = 20): ProviderAccountUsageSnapshotV1 => ({
      v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs, fetchedAtMs, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'daily', label: 'Daily', used, limit: 100, remaining: 100 - used, utilizationPct: used,
        unit: 'requests', resetsAt: 1000, windowDurationMs: 1000, status: 'ok', details: {} }],
    });
    const legacySummary = (snapshots: readonly ProviderAccountUsageSnapshotV1[]) => {
      const summary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots });
      return { v: summary.v, recordId, dayStartAtMs: 0, lastSnapshot: summary.lastSnapshot, windows: summary.windows };
    };

    it.each(['plain', 'e2ee', 'activated'] as const)('rewrites a covered %s legacy encoding without rereading exact history', async fixtureMode => {
      const accountMode = fixtureMode === 'plain' ? 'plain' : 'e2ee';
      const contentRoot = new Uint8Array(32).fill(8);
      const writePolicy = admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: fixtureMode === 'activated' ? 1 : null });
      const previous = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [sample(100, 100)] });
      const coverage = { observationCount: 1, frontier: { id: '100', observedAtMs: 100 } };
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7),
        ...(fixtureMode === 'activated' ? { contentRoot } : {}) };
      const randomBytes = (n: number) => new Uint8Array(n).fill(3);
      const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
      const content = accountMode === 'plain' ? { t: 'plain' as const, v: previous }
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'provider_account_usage_day_summary', material, payload: previous, randomBytes }) };
      const retained = { v: 1 as const, clockBoundsVersion: 1 as const, coverage, content };
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const query = JSON.parse(new URL(String(url)).searchParams.get('query')!);
        expect(query).toMatchObject({ includeMissingDays: true, requireClockBounds: true, requireCompact: true });
        if (!String(url).includes('/day-summaries')) throw new Error('covered_encoding_upgrade_must_not_read_history');
        return { status: 200, data: { summaries: [{ dayStartAtMs: 0, payload: retained }],
          missingDays: [{ dayStartAtMs: 0, coverage, rewriteOnly: true }] } };
      });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode, material, writePolicy, randomBytes, nowMs: 200 }))
          .toEqual({ status: 'written', days: 1 });
        const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(put.mock.calls[0]![1]);
        expect(write.baseSummaryDigest).toBe(computeProviderAccountUsageDaySummaryBasisDigest(retained));
        expect(write.payload.encoding).toBe('snapshot_table_v1');
        const publishedMaterial = fixtureMode === 'activated' ? { type: 'contentRoot' as const, contentRoot } : material;
        expect(openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, accountMode, material: publishedMaterial,
          content: write.payload.content })).toEqual(previous);
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it('reopens day maintenance when Home admits the current write rule after a stale write refusal', async () => {
      const summary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [sample(100, 100)] });
      const coverage = { observationCount: 1, frontier: { id: '100', observedAtMs: 100 } };
      const contentRoot = new Uint8Array(32).fill(8);
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7), contentRoot };
      const randomBytes = (length: number) => new Uint8Array(length).fill(3);
      const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
      const content = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        writePolicy: predecessorUsageWritePolicy, kind: 'provider_account_usage_day_summary', material, payload: summary, randomBytes,
      }) };
      const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
        summaries: [{ dayStartAtMs: 0, payload: { v: 1, clockBoundsVersion: 1, coverage, content } }],
        missingDays: [{ dayStartAtMs: 0, coverage, rewriteOnly: true }],
      } });
      const put = vi.spyOn(axios, 'put')
        .mockResolvedValueOnce({ status: 409, data: { error: 'provider_account_usage_storage_mode_mismatch' } })
        .mockResolvedValue({ status: 200, data: { success: true } });
      const { maintain } = createProviderAccountUsageDaySummaryAdmission();
      const input = {
        token: 'token', recordId, accountMode: 'e2ee' as const, material, randomBytes, nowMs: 200,
        target: {
          source: { ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'account' }, bindingKind: 'account' as const },
          expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', expectedConfigurationRevision: 'cfg-current',
        },
      } satisfies Parameters<typeof maintain>[0];
      try {
        const predecessor = { ...input, writePolicy: predecessorUsageWritePolicy };
        const refusal = { status: 'refused', days: 0, operation: 'put', errorCode: 'provider_account_usage_storage_mode_mismatch' };
        expect(await maintain(predecessor)).toEqual(refusal);
        expect(await maintain(predecessor)).toEqual(refusal);
        expect(put).toHaveBeenCalledTimes(1);

        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        expect(await maintain({ ...input, writePolicy })).toEqual({ status: 'written', days: 1 });
        const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(put.mock.calls.at(-1)?.[1]);
        expect(openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, accountMode: 'e2ee',
          material: { type: 'contentRoot', contentRoot }, content: write.payload.content })).toEqual(summary);
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it.each(['plain', 'e2ee'] as const)('upgrades %s legacy days from all remaining rows despite backwards provider clocks', async accountMode => {
      const observations = [sample(100, 9100, 80), sample(200, 50)];
      const previous = legacySummary(observations);
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
      const randomBytes = (n: number) => new Uint8Array(n).fill(3);
      const content = accountMode === 'plain' ? { t: 'plain' as const, v: previous }
        : sealProviderAccountUsageDaySummaryV1({ writePolicy: predecessorUsageWritePolicy, summary: previous, material, randomBytes });
      const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
      const ranges: number[] = [];
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).includes('/day-summaries')) {
          const query = JSON.parse(new URL(String(url)).searchParams.get('query')!);
          expect(query).toMatchObject({ includeMissingDays: true, requireClockBounds: true });
          return { status: 200, data: {
            summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 2, frontier: { id: '200', observedAtMs: 200 } }, content } },
              { dayStartAtMs: 86_400_000, payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content: { t: 'encrypted', c: 'unrelated-completed-body' } } }],
            missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 2, frontier: { id: '200', observedAtMs: 200 } } }],
          } };
        }
        const query = JSON.parse(new URL(String(url)).searchParams.get('query')!) as { history: { range: { startAtMs: number } } };
        ranges.push(query.history.range.startAtMs);
        return { status: 200, data: { entries: observations.filter(snapshot => snapshot.fetchedAtMs >= query.history.range.startAtMs)
          .map(snapshot => ({ id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs, record: {
            content: accountMode === 'plain' ? { t: 'plain', v: snapshot }
              : { t: 'encrypted', c: sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot, material, randomBytes }).ciphertext },
            metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [],
          } })), nextCursor: null } };
      });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode, material, writePolicy: predecessorUsageWritePolicy, randomBytes, nowMs: 86_400_200 }))
          .toEqual({ status: 'written', days: 1 });
        expect(ranges).toEqual([0]);
        const { ProviderAccountUsageDaySummaryWriteV1Schema } = await import('@happier-dev/protocol/connect/providerAccountUsageDaySummary');
        const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(put.mock.calls[0]?.[1]);
        expect(write.payload).toMatchObject({ clockBoundsVersion: 1 });
        expect(openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, accountMode, material, content: write.payload.content }))
          .toMatchObject({ observedAtRange: { startAtMs: 50, endAtMs: 9101 }, windows: [{ peakUsed: 80 }] });
        expect(get.mock.calls).toHaveLength(2);
        expect(put.mock.calls).toHaveLength(1);
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it.each([false, true])('preserves compacted chart and reset evidence when remaining detail is empty=%s', async empty => {
      const previous = legacySummary([sample(100, 100, 80), { ...sample(200, 1200), meters: [{ ...sample(200, 1200).meters[0]!, resetsAt: 2000 }] },
        { ...sample(300, 9100), meters: [] }]);
      expect(previous.windows[0]?.resets).toEqual([{ resetAtMs: 1000, usedBeforeReset: 80 }]);
      const remaining = empty ? [] : [{ ...sample(50, 10), meters: [] }];
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).includes('/day-summaries')
        ? { summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: remaining.length, frontier: empty ? null : { id: '50', observedAtMs: 50 } }, content: { t: 'plain', v: previous } } }],
          missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: remaining.length, frontier: empty ? null : { id: '50', observedAtMs: 50 } } }] }
        : { entries: remaining.map(snapshot => ({ id: '50', observedAtMs: 50, record: { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 50, staleAfterMs: 1000, status: 'ok' }, sources: [] } })), nextCursor: null } }));
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 300 })).toEqual({ status: 'written', days: 1 });
        expect(put.mock.calls[0]?.[1]).toMatchObject({ payload: { clockBoundsVersion: 1 } });
        expect(openPlainWrite(put.mock.calls[0]?.[1])).toMatchObject({
          observedAtRange: { startAtMs: empty ? 100 : 10, endAtMs: 9101 }, lastSnapshot: previous.lastSnapshot,
          windows: expect.arrayContaining(previous.windows.map(window => expect.objectContaining({ peakUsed: window.peakUsed,
            firstObservedAtMs: window.firstObservedAtMs, resets: window.resets }))),
        });
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it('includes accepted backdated rows even when the same pending day also gains a newer row', async () => {
      const first = sample(100, 100, 20);
      const previous = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [first] });
      const observations = [sample(50, 9100, 90), first, sample(200, 200, 30)];
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).includes('/day-summaries')) return { status: 200, data: {
          summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content: { t: 'plain', v: previous } } }],
          missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 3, frontier: { id: '200', observedAtMs: 200 } } }],
        } };
        const query = JSON.parse(new URL(String(url)).searchParams.get('query')!) as { history: { range: { startAtMs: number } } };
        return { status: 200, data: { entries: observations.filter(snapshot => snapshot.fetchedAtMs >= query.history.range.startAtMs)
          .map(snapshot => ({ id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs, record: { content: { t: 'plain', v: snapshot },
            metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] } })), nextCursor: null } };
      });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 300 })).toEqual({ status: 'written', days: 1 });
        expect(put.mock.calls[0]?.[1]).toMatchObject({ payload: { clockBoundsVersion: 1 } });
        expect(openPlainWrite(put.mock.calls[0]?.[1])).toMatchObject({
          observedAtRange: { startAtMs: 100, endAtMs: 9101 }, windows: [{ peakUsed: 90, firstObservedAtMs: 50 }],
        });
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it.each(['mode_mismatch', 'material_unavailable'] as const)('does not mark a legacy day proven when %s prevents opening it', async reason => {
      const previous = legacySummary([sample(100, 9100)]);
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
      const content = reason === 'mode_mismatch' ? { t: 'plain' as const, v: previous }
        : sealProviderAccountUsageDaySummaryV1({ writePolicy: predecessorUsageWritePolicy, summary: previous, material, randomBytes: n => new Uint8Array(n).fill(3) });
      const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
        summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content } }],
        missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 0, frontier: null } }],
      } });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'e2ee', nowMs: 200 }))
          .toEqual({ status: 'partial', days: 0, unavailableDays: [{ dayStartAtMs: 0, reason: 'content_unavailable' }] });
        expect(get.mock.calls).toHaveLength(1);
        expect(put).not.toHaveBeenCalled();
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it('stops before sealing or publishing clock proof when cancelled during the final detail read', async () => {
      const controller = new AbortController();
      const cancellation = new Error('cancelled');
      const snapshot = sample(100, 9100);
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).includes('/day-summaries')) return { status: 200, data: { summaries: [],
          missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 1, frontier: { id: '100', observedAtMs: 100 } } }] } };
        controller.abort(cancellation);
        return { status: 200, data: { entries: [{ id: '100', observedAtMs: 100, record: { content: { t: 'plain', v: snapshot },
          metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' }, sources: [] } }], nextCursor: null } };
      });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
      try {
        await expect(maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 200, signal: controller.signal }))
          .rejects.toBe(cancellation);
        expect(put).not.toHaveBeenCalled();
      } finally { get.mockRestore(); put.mockRestore(); }
    });

    it.each([
      { code: 'provider_account_usage_day_summary_conflict', reason: 'coverage_pending', reads: 3 },
      { code: 'provider_account_usage_day_summary_conflict', reason: 'readback_failed', reads: 3 },
      { code: 'provider_account_usage_storage_mode_mismatch', reason: undefined, reads: 2 },
    ])('reports $code ($reason) with the submitted clock proof', async ({ code, reason, reads }) => {
      const snapshot = sample(100, 9100);
      const coverage = { observationCount: 1, frontier: { id: '100', observedAtMs: 100 } };
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url));
        const query = JSON.parse(path.searchParams.get('query')!);
        if (query.includeCoverage && reason === 'readback_failed') throw { response: { status: 503 } };
        return { status: 200, data: path.pathname.endsWith('/day-summaries')
          ? { summaries: [], missingDays: [{ dayStartAtMs: 0, coverage }] }
          : { entries: [{ id: '100', observedAtMs: 100, record: { content: { t: 'plain', v: snapshot },
            metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' }, sources: [] } }], nextCursor: null } };
      });
      const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 409, data: { error: code } });
      try {
        expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 200 }))
          .toEqual(reason ? { status: 'conflict', days: 0, errorCode: code } : { status: 'refused', days: 0, operation: 'put', errorCode: code });
        expect(put.mock.calls[0]?.[1]).toMatchObject({ payload: { coverage, clockBoundsVersion: 1 } });
        expect(get).toHaveBeenCalledTimes(reads);
      } finally { get.mockRestore(); put.mockRestore(); }
    });
  });
  it.each(['written', 'covered_after_conflict'] as const)('uses the current preceding day after %s even when discovery held its stale body', async outcome => {
    const day = 86_400_000;
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const sample = (at: number, used: number, resetsAt: number): ProviderAccountUsageSnapshotV1 => ({ v: 1, recordId, recordKey, providerId: 'test',
      accountSubject: { kind: 'providerSubject', id: 'account' }, observedAtMs: at, fetchedAtMs: at, staleAfterMs: 1000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [{ meterId: 'hour', label: 'Hourly', used, limit: 100,
        remaining: 100 - used, utilizationPct: used, resetsAt, windowDurationMs: 1000, unit: 'requests', status: 'ok', details: {} }] });
    const stale = sample(day - 200, 50, day);
    const updated = sample(day - 100, 80, day);
    const current = sample(day + 100, 5, day + 1000);
    const previous = { dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null },
      content: { t: 'plain', v: buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [stale] }) } } };
    const updatedCoverage = { observationCount: 2, frontier: { id: 'updated', observedAtMs: updated.fetchedAtMs } };
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const query = JSON.parse(new URL(String(url)).searchParams.get('query')!);
      if (query.includeCoverage) {
        expect(query.range).toEqual({ startAtMs: 0, endAtMs: day });
        return { status: 200, data: { summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: updatedCoverage,
          content: { t: 'plain', v: buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [stale, updated] }) },
        } }], missingDays: [] } };
      }
      if (String(url).includes('/day-summaries')) return { status: 200, data: { summaries: [previous], missingDays: [
        { dayStartAtMs: 0, coverage: outcome === 'written' ? updatedCoverage
          : { observationCount: 1, frontier: { id: 'stale', observedAtMs: stale.fetchedAtMs } } },
        { dayStartAtMs: day, coverage: { observationCount: 1, frontier: { id: 'current', observedAtMs: current.fetchedAtMs } }, precedingSummary: previous },
      ] } };
      const snapshot = query.history.range.startAtMs < day ? updated : current;
      return { status: 200, data: { entries: [{ id: snapshot === updated ? 'updated' : 'current', observedAtMs: snapshot.fetchedAtMs,
        record: { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] } }], nextCursor: null } };
    });
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    if (outcome === 'covered_after_conflict') {
      put.mockResolvedValueOnce({ status: 409, data: { error: 'provider_account_usage_day_summary_conflict' } });
    }
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: day + 200 }))
        .toEqual({ status: 'written', days: outcome === 'written' ? 2 : 1 });
      const { ProviderAccountUsageDaySummaryWriteV1Schema } = await import('@happier-dev/protocol/connect/providerAccountUsageDaySummary');
      const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(put.mock.calls[1]?.[1]);
      expect(openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: day, accountMode: 'plain', content: write.payload.content }).windows.flatMap(window => window.resets))
        .toEqual([{ resetAtMs: day, usedBeforeReset: 80 }]);
    } finally { get.mockRestore(); put.mockRestore(); }
  });
  it('reads the full pending day through transport pages when a summarized day gains an observation', async () => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const observations: ProviderAccountUsageSnapshotV1[] = Array.from({ length: 102 }, (_, index) => ({ v: 1, recordId, recordKey, providerId: 'test',
      accountSubject: { kind: 'providerSubject', id: 'account' }, observedAtMs: 100 + index, fetchedAtMs: 100 + index, staleAfterMs: 1000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] }));
    const summary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: observations.slice(0, -1) });
    let transferred = 0;
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/day-summaries')) return { status: 200, data: { summaries: [{ dayStartAtMs: 0,
        payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content: { t: 'plain', v: summary } } }],
        missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 102, frontier: { id: '201', observedAtMs: 201 } } }] } };
      const query = JSON.parse(new URL(String(url)).searchParams.get('query')!) as { history: { range: { startAtMs: number }; pageSize: number; cursor?: { observedAtMs: number } } };
      const remaining = observations.filter(snapshot => snapshot.fetchedAtMs >= query.history.range.startAtMs
        && snapshot.fetchedAtMs > (query.history.cursor?.observedAtMs ?? -1));
      const selected = remaining.slice(0, query.history.pageSize);
      transferred += selected.length;
      return { status: 200, data: { entries: selected.map(snapshot => ({ id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs,
        record: { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] } })),
        nextCursor: remaining.length > selected.length ? { id: String(selected.at(-1)!.fetchedAtMs), observedAtMs: selected.at(-1)!.fetchedAtMs } : null } };
    });
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 300 })).toEqual({ status: 'written', days: 1 });
      expect(transferred).toBe(102);
      expect(openPlainWrite(put.mock.calls[0]?.[1])).toMatchObject({ lastSnapshot: observations.at(-1) });
    } finally { get.mockRestore(); put.mockRestore(); }
  });
  it('does no detail transfer or sealing when discovery reports no missing days', async () => {
    const recordId = buildProviderAccountUsageRecordId({ providerId: 'test', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account' });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { summaries: [], missingDays: [] } });
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    const randomBytes = vi.fn((length: number) => new Uint8Array(length));
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(7) }, randomBytes, nowMs: 200 })).toEqual({ status: 'written', days: 0 });
      expect(get.mock.calls).toHaveLength(1);
      expect(put).not.toHaveBeenCalled();
      expect(randomBytes).not.toHaveBeenCalled();
    } finally { get.mockRestore(); put.mockRestore(); }
  });
  it('parses a quota write once and keeps its acknowledged outcome when summary maintenance fails', async () => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const snapshot: ProviderAccountUsageSnapshotV1 = { v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] };
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, source: { status: 'linked' } } });
    const get = vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 403, data: { error: 'denied' } } });
    const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const parse = vi.spyOn(QualifiedProviderAccountUsageWriteV4Schema, 'parse');
    try {
      const result = await persistProviderAccountUsageWithDaySummaries({ token: 'secret-token', nowMs: 200,
        daySummaryMaintenance: createProviderAccountUsageDaySummaryAdmission().maintain, write: {
        source: { ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'account' }, bindingKind: 'account' },
        expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', expectedConfigurationRevision: 'cfg-current',
        recordId, recordKey, payloadMode: 'plain_json_v1', snapshot, fetchedAt: 100, staleAfterMs: 1000, status: 'ok',
      } });
      expect(result).toMatchObject({ success: true, dailySummary: { status: 'unavailable', reason: 'authority_unavailable' } });
      expect(post.mock.calls).toHaveLength(1);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(warning.mock.calls).toEqual([['Provider account usage daily summary maintenance unavailable',
        { phase: 'daily_summary', reason: 'authority_unavailable', writtenDays: 0 }]]);
    } finally { post.mockRestore(); get.mockRestore(); warning.mockRestore(); parse.mockRestore(); }
  });
  it('protects the first reset reading from deletion until its predecessor can be opened', async () => {
    const day = 86_400_000;
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const sample = (at: number, used: number, resetsAt: number): ProviderAccountUsageSnapshotV1 => ({
      v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: at, fetchedAtMs: at, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'hour', label: 'Hourly', used, limit: 100, remaining: 100 - used, utilizationPct: used,
        resetsAt, windowDurationMs: 1000, unit: 'requests', status: 'ok', details: {} }],
    });
    const before = sample(day - 100, 80, day);
    const first = sample(day + 100, 5, day + 1000);
    const last = { ...sample(day + 200, 5, day + 1000), state: 'error_last_known_good' as const };
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const randomBytes = (n: number) => new Uint8Array(n).fill(3);
    const crypto = { material, randomBytes, writePolicy: predecessorUsageWritePolicy };
    const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
    const beforeSummary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [before] });
    const complete = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: day, snapshots: [first, last], precedingSnapshot: before });
    const resets = (summary: typeof complete) => summary.windows.flatMap(window => window.resets);
    expect(resets(complete)).toEqual([{ resetAtMs: day, usedBeforeReset: 80 }]);
    expect(complete.windows[0]?.lastSnapshot).toEqual(last);

    let predecessorReadable = false;
    let persisted: ReturnType<typeof ProviderAccountUsageDaySummaryWriteV1Schema.parse> | undefined;
    let detail = [first, last].map(snapshot => ({ id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs,
      record: { content: { t: 'encrypted' as const, c: sealProviderAccountUsageSnapshot({ ...crypto, snapshot }).ciphertext },
        metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] } }));
    const sweep = () => {
      // Home can delete this day's detail only after accepting coverage.
      if (persisted?.payload.coverage.observationCount === detail.length) detail = [];
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => ({
      status: 200, data: String(url).includes('/day-summaries') ? {
        summaries: persisted ? [{ dayStartAtMs: day, payload: persisted.payload }] : [],
        missingDays: persisted ? [] : [{
          dayStartAtMs: day, coverage: { observationCount: detail.length,
            frontier: { id: String(last.fetchedAtMs), observedAtMs: last.fetchedAtMs } },
          precedingSummary: { dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null },
            content: predecessorReadable ? sealProviderAccountUsageDaySummaryV1({ ...crypto, summary: beforeSummary })
              : { t: 'encrypted', c: 'unavailable-predecessor' } } },
        }],
      } : { entries: detail, nextCursor: null },
    }));
    const put = vi.spyOn(axios, 'put').mockImplementation(async (_url, body) => {
      persisted = ProviderAccountUsageDaySummaryWriteV1Schema.parse(body);
      return { status: 200, data: { success: true } };
    });
    const maintain = () => maintainProviderAccountUsageDaySummaries({
      ...crypto, token: 'token', recordId, accountMode: 'e2ee', nowMs: day + 300,
    });
    try {
      const firstPass = await maintain();
      sweep();
      expect.soft(firstPass).toMatchObject({ status: 'partial', days: 0 });
      expect.soft(detail).toHaveLength(2);
      predecessorReadable = true;
      await maintain();
      sweep();
      expect(detail).toHaveLength(0);
      expect(resets(openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: day, accountMode: 'e2ee',
        material, content: persisted!.payload.content }))).toEqual(resets(complete));
    } finally { get.mockRestore(); put.mockRestore(); }
  });

  it.each([
    { scenario: 'three normal days', firstDayLostWitness: false, dayCount: 3 },
    { scenario: 'one dependent day followed by a normal day', firstDayLostWitness: true, dayCount: 2 },
  ])('condenses independent days after an unreadable predecessor: $scenario', async ({ firstDayLostWitness, dayCount }) => {
    const day = 86_400_000;
    const halfDay = day / 2;
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const sample = (at: number, used: number, resetsAt: number, state: ProviderAccountUsageSnapshotV1['state'] = 'loaded_data'): ProviderAccountUsageSnapshotV1 => ({
      v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: at, fetchedAtMs: at, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state,
      meters: [{ meterId: 'requests', label: 'Requests', used, limit: 100, remaining: 100 - used, utilizationPct: used,
        resetsAt, windowDurationMs: halfDay, unit: 'requests', status: 'ok', details: {} }],
    });
    const before = sample(day - 100, 80, day);
    const days = Array.from({ length: dayCount }, (_, index) => {
      const start = (index + 1) * day;
      return { start, snapshots: [
        sample(start + 100, 5, start + halfDay),
        sample(start + halfDay - 100, 40 + index, start + halfDay,
          index === 0 && firstDayLostWitness ? 'error_last_known_good' : 'loaded_data'),
        sample(start + halfDay + 100, 10, start + day),
        sample(start + day - 100, 60 + index, start + day),
      ] };
    });
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const randomBytes = (n: number) => new Uint8Array(n).fill(3);
    const crypto = { material, randomBytes, writePolicy: predecessorUsageWritePolicy };
    const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
    const beforeSummary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [before] });
    const resets = (history: Parameters<typeof deriveProviderAccountUsageDayQuotaHistoryV1>[0]) =>
      deriveProviderAccountUsageDayQuotaHistoryV1(history).flatMap(summary => summary.windows.flatMap(window => window.resets))
        .sort((left, right) => left.resetAtMs - right.resetAtMs);
    const complete = resets({ recordId, snapshots: [before, ...days.flatMap(day => day.snapshots)] });
    expect(complete).toEqual(days.flatMap(({ start }, index) => [
      { resetAtMs: start, usedBeforeReset: index === 0 ? 80 : 59 + index },
      ...(index === 0 && firstDayLostWitness ? [] : [{ resetAtMs: start + halfDay, usedBeforeReset: 40 + index }]),
    ]));
    if (!firstDayLostWitness) {
      // Check the chart reconstruction even when the maintenance writer withholds coverage.
      const summaries = days.map(({ start, snapshots }) => buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: start, snapshots }));
      expect(resets({ recordId, snapshots: [], summaries: [beforeSummary, ...summaries] })).toEqual(complete);
    }

    let predecessorReadable = false;
    const persisted = new Map<number, ReturnType<typeof ProviderAccountUsageDaySummaryWriteV1Schema.parse>>();
    const pending = new Map(days.map(({ start, snapshots }) => [start, snapshots.map(snapshot => ({
      id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs,
      record: { content: { t: 'encrypted' as const, c: sealProviderAccountUsageSnapshot({ ...crypto, snapshot }).ciphertext },
        metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] },
    }))]));
    const sweep = () => {
      for (const [start, detail] of pending) {
        if (persisted.get(start)?.payload.coverage.observationCount === detail.length) pending.delete(start);
      }
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/day-summaries')) return { status: 200, data: {
        summaries: [...persisted.values()].map(({ dayStartAtMs, payload }) => ({ dayStartAtMs, payload })),
        missingDays: [...pending].map(([dayStartAtMs, detail]) => ({
          dayStartAtMs, coverage: { observationCount: detail.length, frontier: {
            id: detail.at(-1)!.id, observedAtMs: detail.at(-1)!.observedAtMs,
          } },
          precedingSummary: { dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null },
            content: predecessorReadable ? sealProviderAccountUsageDaySummaryV1({ ...crypto, summary: beforeSummary })
              : { t: 'encrypted', c: 'unavailable-predecessor' } },
          },
        })),
      } };
      const query = JSON.parse(new URL(String(url)).searchParams.get('query')!) as { history: { range: { startAtMs: number } } };
      return { status: 200, data: { entries: pending.get(query.history.range.startAtMs), nextCursor: null } };
    });
    const put = vi.spyOn(axios, 'put').mockImplementation(async (_url, body) => {
      const write = ProviderAccountUsageDaySummaryWriteV1Schema.parse(body);
      persisted.set(write.dayStartAtMs, write);
      return { status: 200, data: { success: true } };
    });
    const maintain = () => maintainProviderAccountUsageDaySummaries({
      ...crypto, token: 'token', recordId, accountMode: 'e2ee', nowMs: (dayCount + 1) * day,
    });
    try {
      expect.soft(await maintain()).toEqual({ status: 'partial', days: dayCount - Number(firstDayLostWitness),
        unavailableDays: [{ dayStartAtMs: 0, reason: 'content_unavailable' }],
      });
      sweep();
      expect.soft([...pending.keys()]).toEqual(firstDayLostWitness ? [day] : []);
      predecessorReadable = true;
      expect(await maintain()).toEqual({ status: 'written', days: Number(firstDayLostWitness) });
      sweep();
      expect(pending.size).toBe(0);
      const summaries = [...persisted.values()].map(({ dayStartAtMs, payload }) => openProviderAccountUsageDaySummaryV1({
        recordId, dayStartAtMs, accountMode: 'e2ee', material, content: payload.content,
      }));
      expect(resets({ recordId, snapshots: [], summaries: [beforeSummary, ...summaries] })).toEqual(complete);
    } finally { get.mockRestore(); put.mockRestore(); }
  });

  it('retains an unreadable old day while summarizing later days that can be opened', async () => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const day = 86_400_000;
    const snapshot: ProviderAccountUsageSnapshotV1 = { v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: day + 100, fetchedAtMs: day + 100, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] };
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const randomBytes = (n: number) => new Uint8Array(n).fill(3);
    const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
    const sealed = sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot, material, randomBytes });
    let historyReads = 0;
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/day-summaries')) return { status: 200, data: { summaries: [], missingDays: [0, day].map(dayStartAtMs => ({ dayStartAtMs,
        coverage: { observationCount: 1, frontier: { id: String(dayStartAtMs), observedAtMs: dayStartAtMs + 100 } },
        ...(dayStartAtMs === day ? { precedingSummary: { dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null },
          content: { t: 'encrypted', c: 'invalid-ciphertext' } } } } : {}) })) } };
      historyReads++;
      const readable = historyReads === 2;
      return { status: 200, data: { entries: [{ id: readable ? String(day) : '0', observedAtMs: readable ? day + 100 : 100,
        record: { content: { t: 'encrypted', c: readable ? sealed.ciphertext : 'invalid-ciphertext' },
          metadata: { fetchedAt: readable ? day + 100 : 100, staleAfterMs: 1000, status: 'ok' }, sources: [] } }], nextCursor: null } };
    });
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'e2ee', material, writePolicy: predecessorUsageWritePolicy, randomBytes, nowMs: day + 200 }))
        .toEqual({ status: 'partial', days: 1, unavailableDays: [{ dayStartAtMs: 0, reason: 'content_unavailable' }] });
      expect(put.mock.calls).toHaveLength(1);
      expect(put.mock.calls[0]?.[1]).toMatchObject({ dayStartAtMs: day });
    } finally { get.mockRestore(); put.mockRestore(); }
  });
  it.each(['plain', 'e2ee'] as const)('merges %s compacted evidence with remaining detail instead of replacing its peak and first time', async accountMode => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const old: ProviderAccountUsageSnapshotV1 = { v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'daily', label: 'Daily', used: 80, limit: 100, remaining: 20, utilizationPct: 80, unit: 'requests', resetsAt: 1000, windowDurationMs: 1000, status: 'ok', details: {} }] };
    const next = { ...old, observedAtMs: 200, fetchedAtMs: 200, meters: [{ ...old.meters[0]!, used: 20, remaining: 80, utilizationPct: 20 }] };
    const summary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, snapshots: [old] });
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const randomBytes = (n: number) => new Uint8Array(n).fill(3);
    const content = accountMode === 'plain' ? { t: 'plain' as const, v: summary } : sealProviderAccountUsageDaySummaryV1({ writePolicy: predecessorUsageWritePolicy, summary, material, randomBytes });
    const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
    const sealed = sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot: next, material, randomBytes });
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).includes('/day-summaries')
      ? { summaries: [{ dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content } }], missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 1, frontier: { id: 'new', observedAtMs: 200 } } }] }
      : { entries: [{ id: 'new', observedAtMs: 200, record: { content: accountMode === 'plain' ? { t: 'plain', v: next } : { t: 'encrypted', c: sealed.ciphertext }, metadata: { fetchedAt: 200, staleAfterMs: 1000, status: 'ok' }, sources: [] } }], nextCursor: null } }));
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode, material, writePolicy: predecessorUsageWritePolicy, randomBytes, nowMs: 300 })).toEqual({ status: 'written', days: 1 });
      const written = put.mock.calls[0]?.[1];
      const { ProviderAccountUsageDaySummaryWriteV1Schema } = await import('@happier-dev/protocol/connect/providerAccountUsageDaySummary');
      const payload = ProviderAccountUsageDaySummaryWriteV1Schema.parse(written).payload;
      const opened = openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs: 0, accountMode, material, content: payload.content });
      expect(opened.windows[0]).toMatchObject({ peakUsed: 80, firstObservedAtMs: 100, lastObservedAtMs: 200, lastSnapshot: next });
    } finally { get.mockRestore(); put.mockRestore(); }
  });
  it('backfills exactly missing days and follows cursor pages without growing the transport page size', async () => {
    const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account' as const, quotaScope: 'account' as const };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const snapshot: ProviderAccountUsageSnapshotV1 = { v: 1, recordId, recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'account' },
      observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] };
    const pageSizes: number[] = [];
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/day-summaries')) return { status: 200, data: { summaries: [], missingDays: [{ dayStartAtMs: 0, coverage: { observationCount: 2, frontier: { id: 'later', observedAtMs: 200 } } }] } };
      const query = JSON.parse(new URL(String(url)).searchParams.get('query')!) as { history: { pageSize: number; cursor?: unknown } };
      pageSizes.push(query.history.pageSize);
      const cursor = query.history.cursor;
      const current = cursor ? { ...snapshot, observedAtMs: 200, fetchedAtMs: 200 } : snapshot;
      return { status: 200, data: { entries: [{ id: cursor ? 'later' : 'accepted', observedAtMs: current.fetchedAtMs,
        record: { content: { t: 'plain', v: current }, metadata: { fetchedAt: current.fetchedAtMs, staleAfterMs: 1000, status: 'ok' }, sources: [] } }],
        nextCursor: cursor ? null : { id: 'accepted', observedAtMs: 100 } } };
    });
    const put = vi.spyOn(axios, 'put').mockResolvedValue({ status: 200, data: { success: true } });
    try {
      expect(await maintainProviderAccountUsageDaySummaries({ token: 'token', recordId, accountMode: 'plain', nowMs: 200 })).toEqual({ status: 'written', days: 1 });
      expect(pageSizes).toEqual([100, 100]);
      expect(put.mock.calls[0]?.[1]).toMatchObject({ recordId, dayStartAtMs: 0, payload: { coverage: { observationCount: 2 } } });
      expect(openPlainWrite(put.mock.calls[0]?.[1])).toMatchObject({ lastSnapshot: { ...snapshot, observedAtMs: 200, fetchedAtMs: 200 } });
    } finally { get.mockRestore(); put.mockRestore(); }
  });
});
