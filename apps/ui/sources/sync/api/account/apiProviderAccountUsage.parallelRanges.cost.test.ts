import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    ProviderAccountUsageSnapshotV1Schema,
    buildProviderAccountUsageRecordId,
    type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol/connect/account-usage-primitives';
import {
    buildProviderAccountUsageDaySummaryV1,
    ProviderAccountUsageDaySummaryReadV1Schema,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
    QualifiedProviderAccountUsageHistoryRequestV4Schema,
} from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import {
    parseQualifiedConnectedAccountV4StructuredQueryValue,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

beforeAll(async () => {
    await import('./apiProviderAccountUsage');
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

const credentials: AuthCredentials = { token: 't', secret: 's' };

function makeBaseSnapshot(): ProviderAccountUsageSnapshotV1 {
    const recordKey = {
        providerId: 'codex',
        accountSubjectId: 'acct_parallel_ranges',
        subjectKind: 'account',
        quotaScope: 'account',
    } satisfies ProviderAccountUsageSnapshotV1['recordKey'];
    return ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey),
        recordKey,
        providerId: 'codex',
        accountSubject: {
            kind: 'providerSubject',
            id: 'acct_parallel_ranges',
        },
        observedAtMs: 1,
        fetchedAtMs: 1,
        staleAfterMs: 2,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: null,
        accountLabel: null,
        meters: [],
    });
}

describe('apiProviderAccountUsage parallel uncovered history ranges cost contract', () => {
    it('fetches every disjoint uncovered daily history range in one wave', async () => {
        const { getProviderAccountUsageQuota } = await import('./apiProviderAccountUsage');
        const day = 86_400_000;
        const base = makeBaseSnapshot();
        const currentWindowStart = 20 * day;
        const currentAt = currentWindowStart + 3_600_000;
        const makeSample = (fetchedAtMs: number, observedAtMs: number, used: number) =>
            ProviderAccountUsageSnapshotV1Schema.parse({
                ...base,
                observedAtMs,
                fetchedAtMs,
                staleAfterMs: day,
                meters: [
                    {
                        meterId: 'daily',
                        label: 'Daily',
                        used,
                        limit: 100,
                        utilizationPct: used,
                        resetsAt: currentWindowStart + day,
                        windowDurationMs: day,
                        unit: 'count',
                        status: 'ok',
                        details: {},
                    },
                ],
            });

        // Six non-adjacent earlier days whose observations fall within the current window,
        // plus the current day => 7 disjoint uncovered ranges from resolveProviderAccountUsageRecentHistoryRangesV1.
        const earlierDays = [0, 2 * day, 4 * day, 6 * day, 8 * day, 10 * day];
        // Each summary retains the last observation. The preceding, steadily rising
        // witness for each day can reach the pace curve only through its history page.
        const earlierSamples = earlierDays.flatMap((dayStart, idx) => [
            makeSample(dayStart + 1_000, currentWindowStart + 1_000 + idx * 100, 5 + idx * 5),
            makeSample(dayStart + 1_050, currentWindowStart + 1_050 + idx * 100, 6 + idx * 5),
        ]);
        const current = makeSample(currentAt, currentAt, 50);
        const allSamples = [...earlierSamples, makeSample(currentAt - 100, currentAt - 100, 45), current];
        const source = {
            bindingKind: 'account' as const,
            ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'account' },
        };
        const entries = allSamples.map((snapshot, idx) => ({
            id: `obs-${idx}`,
            observedAtMs: snapshot.fetchedAtMs,
            snapshot,
        }));
        const summaryDays = [...earlierDays, currentWindowStart];
        const summaries = summaryDays.map((dayStartAtMs) =>
            buildProviderAccountUsageDaySummaryV1({
                recordId: current.recordId,
                dayStartAtMs,
                snapshots: allSamples.filter((s) => s.fetchedAtMs >= dayStartAtMs && s.fetchedAtMs < dayStartAtMs + day),
            }),
        );
        const historyRecord = (snapshot: ProviderAccountUsageSnapshotV1) => ({
            content: { t: 'plain' as const, v: snapshot },
            metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs },
        });

        let inFlightHistory = 0;
        let maxConcurrentHistory = 0;
        let totalHistoryRequests = 0;

        const request = vi.fn(async (url: string, init?: RequestInit) => {
            const parsed = new URL(url, 'https://test.invalid');
            if (parsed.pathname.endsWith('/sources/resolve')) {
                return Response.json({
                    source,
                    recordId: current.recordId,
                    providerAccountId: current.recordKey.accountSubjectId,
                    fetchedAt: current.fetchedAtMs,
                    staleAfterMs: day,
                });
            }
            if (parsed.pathname.endsWith('/record')) {
                const { content, metadata } = historyRecord(current);
                return Response.json({ content, metadata: { ...metadata, status: 'ok' }, sources: [source] });
            }
            if (parsed.pathname.endsWith('/day-summaries')) {
                parseQualifiedConnectedAccountV4StructuredQueryValue(
                    ProviderAccountUsageDaySummaryReadV1Schema,
                    parsed.searchParams.get('query'),
                );
                return Response.json({
                    summaries: summaries.map((summary) => {
                        const dayEntries = entries.filter(
                            (entry) => Math.floor(entry.observedAtMs / day) * day === summary.dayStartAtMs,
                        );
                        const last = dayEntries.at(-1)!;
                        return {
                            dayStartAtMs: summary.dayStartAtMs,
                            payload: {
                                v: 1,
                                coverage: {
                                    observationCount: dayEntries.length,
                                    frontier: { id: last.id, observedAtMs: last.observedAtMs },
                                },
                                content: { t: 'plain' as const, v: summary },
                            },
                        };
                    }),
                    missingDays: [],
                });
            }
            if (parsed.pathname.endsWith('/history')) {
                if (init?.method === 'PUT') return Response.json({ success: true });
                const query = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedProviderAccountUsageHistoryRequestV4Schema,
                    parsed.searchParams.get('query'),
                );
                if ('projection' in query) {
                    return Response.json({ projection: null, complete: false });
                }
                if (!('history' in query)) {
                    throw new Error('Unexpected history query');
                }
                totalHistoryRequests += 1;
                inFlightHistory += 1;
                maxConcurrentHistory = Math.max(maxConcurrentHistory, inFlightHistory);
                // Keep the HTTP responses outstanding until the current dispatch wave has issued.
                await new Promise<void>(resolve => setImmediate(resolve));
                inFlightHistory -= 1;
                const selected = entries.filter(
                    (entry) =>
                        entry.observedAtMs >= query.history.range.startAtMs
                        && entry.observedAtMs < query.history.range.endAtMs
                        && entry.observedAtMs > (query.history.cursor?.observedAtMs ?? -1),
                );
                const page = {
                    entries: selected.map((entry) => ({
                        id: entry.id,
                        observedAtMs: entry.observedAtMs,
                        record: historyRecord(entry.snapshot),
                    })),
                    nextCursor: null,
                };
                return new Response(`${JSON.stringify(page)}
`, {
                    headers: { 'Content-Type': 'application/x-ndjson' },
                });
            }
            throw new Error(`Unexpected path: ${parsed.pathname}`);
        });

        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const result = await getProviderAccountUsageQuota(
            credentials,
            { source, projection: { range: { startAtMs: 0, endAtMs: currentWindowStart + day }, resolution: 'accepted_observations' } },
            {
                accountMode: 'plain',
                material,
                writePolicy: predecessorUsageWritePolicy,
                request,
                historyView: 'daily',
                includePendingWork: false,
                nowMs: current.observedAtMs,
                readAllHistory: { onProgress: () => {} },
            },
        );

        expect(result.pageFacts?.historyStatus).toBe('complete');
        expect(totalHistoryRequests).toBe(7);
        expect(result.pace).toMatchObject([{ meterId: 'daily', value: {
            status: 'available',
            sampleCount: allSamples.length,
            observedCurve: allSamples.map(sample => ({
                observedAtMs: sample.observedAtMs, usedFraction: sample.meters[0]!.used! / 100,
            })),
        } }]);
        expect(maxConcurrentHistory, 'uncovered ranges started before the first response').toBe(7);
    });
});
