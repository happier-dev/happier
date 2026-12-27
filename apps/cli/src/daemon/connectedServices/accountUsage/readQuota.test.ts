import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { buildProviderAccountUsageDaySummaryV1, sealProviderAccountUsageDaySummaryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { buildProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { sealProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjectionCrypto';
import { createDeferred } from '@/testkit/async/deferred';
import { readQualifiedProviderAccountUsageHeadsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { readProviderAccountUsageQuotaV4 } from './readQuota';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

function fixture() {
  const source = { ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'account' }, bindingKind: 'account' as const };
  const recordKey = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
  const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'subject' }, observedAtMs: 250, fetchedAtMs: 250, staleAfterMs: 1000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [{ meterId: 'weekly', label: 'Weekly', used: 50, limit: 100, utilizationPct: 50, unit: 'requests', resetsAt: 1000, windowDurationMs: 1000, status: 'ok', details: {} }] });
  return { source, snapshot };
}

describe('qualified quota read', () => {
  it('reads day aggregates alongside empty detail while exact witnesses stay absent', async () => {
    const { source, snapshot } = fixture();
    const summary = buildProviderAccountUsageDaySummaryV1({ recordId: snapshot.recordId, dayStartAtMs: 0, snapshots: [snapshot] });
    const enteredRecord = createDeferred();
    const releaseRecord = createDeferred();
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = String(url);
      if (path.includes('/sources/resolve')) return { status: 200, data: {
        source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000,
      } };
      if (path.includes('/day-summaries')) return { status: 200, data: { summaries: [
        { dayStartAtMs: 0, payload: { v: 1, coverage: { observationCount: 0, frontier: null }, content: { t: 'plain', v: summary } } },
      ], missingDays: [] } };
      if (path.includes('/history')) return { status: 200, data: { entries: [], nextCursor: null } };
      enteredRecord.resolve();
      await releaseRecord.promise;
      return { status: 200, data: { content: { t: 'plain', v: snapshot },
        metadata: { fetchedAt: 250, staleAfterMs: 1000, status: 'ok' }, sources: [source] } };
    });
    try {
      const reading = readProviderAccountUsageQuotaV4({ source, history: { range: { startAtMs: 0, endAtMs: 1000 }, pageSize: 10 } },
        { credentials: { token: 'token', encryption: null }, accountMode: 'plain', nowMs: 500, includePendingWork: false });
      await enteredRecord.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      const concurrentReads = http.mock.calls.filter(([url]) => /\/(history|day-summaries)/.test(String(url))).length;
      releaseRecord.resolve();
      const result = await reading;
      expect(result.history?.entries).toEqual([]);
      expect(result.pageFacts?.resetWitness).toBeNull();
      expect(result.pageFacts?.dayQuotaHistory).toEqual([summary]);
      expect(concurrentReads).toBe(2);
    } finally { releaseRecord.resolve(); http.mockRestore(); }
  });
  it.each([
    { accountMode: 'plain', delivery: 'scalar' },
    { accountMode: 'e2ee', delivery: 'scalar' },
    { accountMode: 'plain', delivery: 'batch' },
  ] as const)('projects the requested $accountMode range through its last accepted $delivery page', async ({ accountMode, delivery }) => {
    const { snapshot } = fixture();
    const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'account' } };
    const range = { startAtMs: 0, endAtMs: 86_400_000 };
    const first = { ...snapshot, fetchedAtMs: 125, observedAtMs: 125 };
    const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
    const randomBytes = (size: number) => new Uint8Array(size).fill(3);
    const record = (value: typeof snapshot) => {
      const sealed = accountMode === 'e2ee' ? sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, material, snapshot: value, randomBytes }) : null;
      return { content: sealed ? { t: 'encrypted', c: sealed.ciphertext, subscription: sealed.subscription,
        recoveryCreditDetails: sealed.recoveryCreditDetails } : { t: 'plain', v: value },
        metadata: { fetchedAt: value.fetchedAtMs, staleAfterMs: value.staleAfterMs, status: 'ok' }, sources: [source] };
    };
    const summary = buildProviderAccountUsageDaySummaryV1({ recordId: snapshot.recordId, dayStartAtMs: 0, snapshots: [first, snapshot] });
    const firstCursor = { id: 'first', observedAtMs: 125 };
    const accepted = { id: 'accepted', observedAtMs: 250 };
    const later = { id: 'outside-demand', observedAtMs: range.endAtMs };
    const publishedRange = { ...range, endAtMs: range.endAtMs + 1 };
    const projection = buildProviderAccountUsagePageProjectionV1({ recordId: snapshot.recordId, range: publishedRange, history: { nextCursor: null, entries: [
      { ...firstCursor, snapshot: first }, { ...accepted, snapshot },
      { ...later, snapshot: { ...snapshot, fetchedAtMs: later.observedAtMs, observedAtMs: later.observedAtMs } },
    ] } });
    const published = { recordId: snapshot.recordId, demand: { range: publishedRange, resolution: 'accepted_observations' },
      frontier: later, observationCount: projection.history.entries.length,
      content: sealProviderAccountUsagePageProjectionV1({ projection, ...((accountMode) === 'plain'
                        ? { accountMode: 'plain' as const }
                        : { accountMode: 'e2ee' as const, material, writePolicy: predecessorUsageWritePolicy, randomBytes }) }) };
    let projectionAvailable = false;
    let projectionComplete = true;
    let projectionContent = published.content;
    let exactPageRequests = 0;
    let tailAvailable = true;
    let summaryPending = false;
    const resolution = { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 };
    const readDaySummaries = (includeCoverage: boolean) => ({
      summaries: [{ dayStartAtMs: 0, payload: {
        v: 1, coverage: { observationCount: 0, frontier: null }, content: accountMode === 'plain' ? { t: 'plain', v: summary }
          : sealProviderAccountUsageDaySummaryV1({ writePolicy: predecessorUsageWritePolicy, summary, material, randomBytes }),
      } }],
      missingDays: summaryPending && includeCoverage
        ? [{ dayStartAtMs: 0, coverage: { observationCount: 2, frontier: accepted } }] : [],
    });
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith('/sources/resolve')) return { status: 200, data: resolution };
      if (pathname.endsWith('/day-summaries')) {
        return { status: 200, data: readDaySummaries(JSON.parse(searchParams.get('query')!).includeCoverage) };
      }
      if (pathname.endsWith('/history')) {
        const { history, projection } = JSON.parse(searchParams.get('query')!);
        if (projection) return { status: 200, data: {
          projection: projectionAvailable ? { ...published, content: projectionContent } : null,
          complete: projectionAvailable && projectionComplete,
        } };
        exactPageRequests++;
        if (!history.cursor) return { status: 200, data: { entries: [{ ...firstCursor, record: record(first) }], nextCursor: firstCursor } };
        return tailAvailable ? { status: 200, data: {
          entries: [{ ...accepted, record: record(snapshot) }], nextCursor: null,
        } } : { status: 404, data: {} };
      }
      return { status: 200, data: record(snapshot) };
    });
    try {
      const request = { source, projection: { range, resolution: 'accepted_observations' as const } };
      const options = { credentials: { token: 'token', encryption: accountMode === 'plain' ? null : material },
        accountMode, material, nowMs: 500, includePendingWork: false };
      const readWithCoverage = async () => {
        if (delivery === 'scalar') return readProviderAccountUsageQuotaV4(request, options);
        const heads = await readQualifiedProviderAccountUsageHeadsV4({
          token: 'token', refs: [source.ref], range,
          dispatch: async (_path, body) => {
            const { summaries, missingDays } = readDaySummaries('includeCoverage' in body.queries[0]! && body.queries[0].includeCoverage === true);
            return { status: 200, data: [
              { index: 0, kind: 'source', value: resolution },
              { index: 0, kind: 'record', value: { status: 'resolved', body: record(snapshot) } },
              { index: 0, kind: 'summary', value: {
                status: 'resolved', summaries: summaries.map(({ dayStartAtMs, payload: { content, coverage } }) => ({ dayStartAtMs, content, coverage })),
                missingDays,
              } },
            ].map(frame => JSON.stringify(frame)).join('\n') };
          },
        });
        expect(heads?.[0]?.status).toBe('fulfilled');
        const head = heads?.[0];
        if (head?.status !== 'fulfilled') throw new Error('Expected the usage head');
        return readProviderAccountUsageQuotaV4(request, { ...options, head: head.value });
      };
      summaryPending = true;
      const partial = await readWithCoverage();
      expect(partial.pageFacts?.historyStatus).toBe('partial');
      summaryPending = false;
      const result = await readWithCoverage();
      expect(result.history).toBeUndefined();
      expect(result.pageFacts).toMatchObject({ historyStatus: 'complete', resetWitness: { id: 'accepted' } });
      expect(result.pageFacts?.dayQuotaHistory).toEqual([summary]);
      if (accountMode === 'e2ee') {
        await expect(readProviderAccountUsageQuotaV4(request, {
          ...options,
          material: undefined,
          credentials: { token: 'token', encryption: {
            type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(5), recoveryLocator: new Uint8Array(32).fill(6),
          } },
        })).rejects.toMatchObject({ code: 'encryption_material_unavailable' });
      }
      tailAvailable = false;
      await expect(readProviderAccountUsageQuotaV4(request, options)).rejects.toMatchObject({ code: 'provider_account_usage_content_unavailable' });
      projectionAvailable = true;
      exactPageRequests = 0;
      // The exact tail is still unavailable. The covering B projection is sufficient.
      await expect(readProviderAccountUsageQuotaV4(request, options)).resolves.toEqual(result);
      expect(exactPageRequests).toBe(0);
      if (accountMode === 'e2ee') {
        projectionContent = sealProviderAccountUsagePageProjectionV1({ writePolicy: predecessorUsageWritePolicy, projection, accountMode,
          material: { ...material, secret: new Uint8Array(32).fill(8) }, randomBytes });
        projectionComplete = false;
        tailAvailable = true;
        await expect(readProviderAccountUsageQuotaV4(request, options)).resolves.toEqual(result);
        expect(exactPageRequests).toBe(2);

        tailAvailable = false;
        await expect(readProviderAccountUsageQuotaV4(request, options)).rejects.toMatchObject({ code: 'provider_account_usage_content_unavailable' });
      }
    } finally { http.mockRestore(); }
  });

  it('reads reset admission facts without unrelated Account-wide Pending work', async () => {
    const { source, snapshot } = fixture();
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: String(url).includes('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 }
        : { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 250, staleAfterMs: 1000, status: 'ok' }, sources: [source] } }));
    const pendingHttp = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { entries: [] } });
    try {
      const result = await readProviderAccountUsageQuotaV4({ source }, { credentials: { token: 'token', encryption: null }, accountMode: 'plain', nowMs: 500,
        ...{ includePendingWork: false } });
      expect(result.current).toEqual(snapshot);
      expect(pendingHttp).not.toHaveBeenCalled();
      expect(http.mock.calls.some(([url]) => String(url).includes('/day-summaries'))).toBe(false);
    } finally { http.mockRestore(); pendingHttp.mockRestore(); }
  });
  it.each(['pending', 'witness'] as const)('samples completion time after held %s HTTP without changing explicit as-of reads', async held => {
    const { source, snapshot: base } = fixture();
    const witness = { ...base, observedAtMs: 500, fetchedAtMs: 500 };
    const current = { ...base, observedAtMs: 1250, fetchedAtMs: 1250, staleAfterMs: 500, meters: [{ ...base.meters[0]!, resetsAt: 2000 }] };
    const record = (snapshot: typeof base) => ({ content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' }, sources: [source] });
    let nowMs = 1250;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    let release!: () => void;
    const heldResponse = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const responseEntered = new Promise<void>(resolve => { entered = resolve; });
    const waitAtBoundary = async () => { entered(); await heldResponse; };
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/history')) {
        if (held === 'witness') await waitAtBoundary();
        return { status: 200, data: { entries: [{ id: 'accepted', observedAtMs: 500, record: record(witness) }], nextCursor: null } };
      }
      return { status: 200, data: String(url).includes('/sources/resolve') ? { source, recordId: current.recordId, providerAccountId: 'subject', fetchedAt: 1250, staleAfterMs: 500 } : record(current) };
    });
    const pendingHttp = vi.spyOn(axios, 'post').mockImplementation(async () => {
      if (held === 'pending') await waitAtBoundary();
      return { status: 200, data: { entries: ['held', 'same-witness'].map(localId => ({
        sessionId: 'session', localId, reset: { source, recordId: witness.recordId, meterId: 'weekly', witness: { id: 'accepted', observedAtMs: 500 } }, authorityCurrent: true,
      })) } };
    });
    const options = { credentials: { token: 'token', encryption: null }, accountMode: 'plain' as const };
    try {
      const reading = readProviderAccountUsageQuotaV4({ source }, options);
      await responseEntered;
      nowMs = 2251; // Both the actual observation freshness and its next window have expired.
      release();
      const result = await reading;
      expect(result.current).toEqual(current);
      expect(result.pace).toMatchObject([{ value: { status: 'unavailable', reason: 'stale' } }]);
      expect(result.waitingWork).toMatchObject({ status: 'available', entries: [
        { localId: 'held', readiness: { status: 'waiting', reason: 'quota_stale' } },
        { localId: 'same-witness', readiness: { status: 'waiting', reason: 'quota_stale' } },
      ] });
      const deterministic = await readProviderAccountUsageQuotaV4({ source }, { ...options, nowMs: 1250 });
      expect(deterministic.pace).toMatchObject([{ value: { status: 'available', pace: 2 } }]);
      expect(deterministic.waitingWork).toMatchObject({ status: 'available', entries: [
        { localId: 'held', readiness: { status: 'ready' } },
        { localId: 'same-witness', readiness: { status: 'ready' } },
      ] });
      expect(http.mock.calls.filter(([url]) => String(url).includes('/history'))).toHaveLength(2);
    } finally { release(); http.mockRestore(); pendingHttp.mockRestore(); clock.mockRestore(); }
  });
  it.each([false, true])('preserves current quota when the waiting-work witness cannot be read (cancelled: %s)', async cancelled => {
    const { source, snapshot } = fixture();
    const controller = new AbortController();
    const transportFailure = Object.assign(new axios.AxiosError('Witness temporarily unavailable', 'ERR_BAD_RESPONSE'), { response: { status: 503 } });
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/history')) {
        if (cancelled) controller.abort();
        throw transportFailure;
      }
      return { status: 200, data: String(url).includes('/sources/resolve')
        ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 }
        : { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 250, staleAfterMs: 1000, status: 'ok' }, sources: [source] } };
    });
    const pending = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { entries: [{
      sessionId: 'session', localId: 'held', authorityCurrent: true,
      reset: { source, recordId: snapshot.recordId, meterId: 'weekly', witness: { id: 'accepted', observedAtMs: 250 } },
    }] } });
    try {
      const reading = readProviderAccountUsageQuotaV4({ source }, {
        credentials: { token: 'token', encryption: null }, accountMode: 'plain', nowMs: 500, signal: controller.signal,
      });
      if (cancelled) await expect(reading).rejects.toBe(transportFailure);
      else await expect(reading).resolves.toMatchObject({ current: snapshot, waitingWork: { status: 'unavailable', reason: 'read_failed' } });
    } finally { http.mockRestore(); pending.mockRestore(); }
  });

  it('distinguishes an unavailable requested history route from a successfully read empty history', async () => {
    const { source, snapshot } = fixture();
    let historyAvailable = false;
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).includes('/day-summaries')) return { status: 404, data: {} };
      if (String(url).includes('/history')) {
        // This transport's validateStatus explicitly admits HTTP 404.
        if (!historyAvailable) return { status: 404, data: {} };
        return { status: 200, data: { entries: [], nextCursor: null } };
      }
      return { status: 200, data: String(url).includes('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 } : { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 250, staleAfterMs: 1000, status: 'ok' }, sources: [source] } };
    });
    const pendingHttp = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { entries: [] } });
    const input = { source, history: { range: { startAtMs: 0, endAtMs: 500 }, pageSize: 1 } };
    const options = { credentials: { token: 'token', encryption: null }, accountMode: 'plain' as const, nowMs: 500 };
    try {
      await expect(readProviderAccountUsageQuotaV4(input, options)).rejects.toMatchObject({ code: 'provider_account_usage_content_unavailable' });
      historyAvailable = true;
      expect((await readProviderAccountUsageQuotaV4(input, options)).history).toEqual({ entries: [], nextCursor: null });
    } finally { http.mockRestore(); pendingHttp.mockRestore(); }
  });
  it('opens the canonical keyless plain record, derives its observed pace and retains targets without refreshing a vendor', async () => {
    const { source, snapshot } = fixture();
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).includes('/sources/resolve') ? { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 250, staleAfterMs: 1000 } : { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 250, staleAfterMs: 1000, status: 'ok' }, sources: [source] } }));
    const unboundEntries = [
      { sessionId: 'session', localId: 'queued', authorityCurrent: true },
      { sessionId: 'offline-session', localId: 'queued', authorityCurrent: false },
    ];
    const pendingHttp = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { entries: [], unboundEntries } });
    try {
      const targets = [{ id: 'personal', scope: { kind: 'personal' as const }, utilizationFraction: 1.2 }];
      const result = await readProviderAccountUsageQuotaV4({ source }, { credentials: { token: 'token', encryption: null }, accountMode: 'plain', nowMs: 500, targets });
      expect(result.current).toEqual(snapshot);
      expect(result.pace).toMatchObject([{ meterId: 'weekly', value: { status: 'available', pace: 2 } }]);
      expect(result.targets).toEqual(targets);
      expect(result.waitingWork).toEqual({ status: 'available', entries: [], unboundEntries });
      expect(http.mock.calls.every(([url]) => !String(url).includes('/refresh'))).toBe(true);
    } finally { http.mockRestore(); pendingHttp.mockRestore(); }
  });
});
