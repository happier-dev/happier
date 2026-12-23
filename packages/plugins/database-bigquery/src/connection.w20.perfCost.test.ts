import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { bigQueryEngine } from './connection.js';

const target = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'bigquery-w20' } as const;
const baseInput = {
    operation: 'statement.run',
    mode: 'read',
    target,
    statement: { sql: 'SELECT 1 AS a, 2 AS b', parameters: [] },
} as const;

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('W20-F3 BigQuery concurrent estimate & zero-clone object guard', () => {
    it('overlaps dryRunRead and hasOnDemandBilling in one concurrent wave on pricing: estimate and aborts sibling on refusal', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
            const href = String(url);
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((resolve) => setTimeout(resolve, 25));
            inFlight -= 1;
            if (href.includes('bigqueryreservation.googleapis.com')) {
                return Response.json({ assignments: [] });
            }
            if (href.endsWith('/jobs') && init?.method === 'POST') {
                return Response.json({
                    statistics: {
                        totalBytesProcessed: '17179869184',
                        query: { totalBytesProcessed: '17179869184', totalBytesProcessedAccuracy: 'PRECISE', statementType: 'SELECT' },
                    },
                });
            }
            return Response.json({}, { status: 404 });
        });

        const runtime = bigQueryEngine.runtime;
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU',
            access: 'read',
        });

        const estimate = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, {
            ...baseInput,
            pricing: { kind: 'estimate', maximumUsd: 0.25 },
        }));
        expect(estimate).toMatchObject({
            ok: true,
            cost: { estimatedBytes: '17179869184' },
        });
        // RED: serial dryRunRead -> hasOnDemandBilling ran maxInFlight === 1.
        // GREEN: both REST calls overlap in one wave (maxInFlight >= 2).
        expect(maxInFlight).toBeGreaterThanOrEqual(2);

        // Refusal parity: dry-run failure cancels in-flight billing lookup and preserves typed refusal.
        let billingAborted = false;
        vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
            const href = String(url);
            if (href.includes('bigqueryreservation.googleapis.com')) {
                return await new Promise<Response>((resolve, reject) => {
                    const timer = setTimeout(() => resolve(Response.json({ assignments: [] })), 200);
                    init?.signal?.addEventListener('abort', () => {
                        billingAborted = true;
                        clearTimeout(timer);
                        reject(new DOMException('Aborted', 'AbortError'));
                    }, { once: true });
                });
            }
            return Response.json({ error: { errors: [{ reason: 'invalidQuery', message: 'bad sql' }] } }, { status: 400 });
        });
        const refused = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, {
            ...baseInput,
            pricing: { kind: 'estimate', maximumUsd: 0.25 },
        }));
        expect(refused).toMatchObject({ ok: false });
        expect(billingAborted).toBe(true);
    });

    it('avoids Object.fromEntries per row/cell while decoding BigQuery result pages', async () => {
        const rows = Array.from({ length: 100 }, (_, i) => ({
            f: [{ v: String(i) }, { v: `val-${i}` }, { v: String(i * 10) }],
        }));
        let activeJobId = 'job-w20';
        vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
            const href = String(url);
            if (href.includes('bigqueryreservation.googleapis.com')) {
                return Response.json({});
            }
            if (href.endsWith('/jobs') && init?.method === 'POST') {
                const body = JSON.parse(String(init.body ?? '{}')) as { configuration?: { dryRun?: boolean }; jobReference?: { jobId: string; projectId: string; location: string } };
                if (body.configuration?.dryRun) {
                    return Response.json({
                        statistics: {
                            totalBytesProcessed: '1048576',
                            query: { totalBytesProcessed: '1048576', totalBytesProcessedAccuracy: 'PRECISE', statementType: 'SELECT' },
                        },
                    });
                }
                activeJobId = body.jobReference?.jobId ?? 'job-w20';
                return Response.json({
                    jobReference: body.jobReference ?? { jobId: activeJobId, projectId: 'fixture-project', location: 'EU' },
                    status: { state: 'DONE' },
                });
            }
            if (href.includes('/queries/' + activeJobId)) {
                return Response.json({
                    jobComplete: true,
                    schema: { fields: [
                        { name: 'a', type: 'INTEGER' },
                        { name: 'b', type: 'STRING' },
                        { name: 'c', type: 'INTEGER' },
                    ] },
                    rows,
                });
            }
            if (href.includes('/jobs/' + activeJobId)) {
                return Response.json({
                    statistics: { query: { totalBytesBilled: '10485760' } },
                });
            }
            return Response.json({}, { status: 404 });
        });

        const runtime = bigQueryEngine.runtime;
        const connection = await runtime.open({
            connectionString: 'bigquery://fixture@fixture-project?location=EU',
            access: 'read',
        });
        const estimate = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, {
            ...baseInput,
            pricing: { kind: 'estimate', maximumUsd: 1 },
        }));
        if (!estimate.ok || estimate.operation !== 'statement.run' || !estimate.cost?.preview || !estimate.cost.maximumBytesBilled) {
            throw new Error('Expected valid estimate preview');
        }

        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        const executed = DatabaseOperationResultV1Schema.parse(await runtime.execute(connection, {
            ...baseInput,
            demand: { rows: 100 },
            pricing: { kind: 'execute', preview: estimate.cost.preview, maximumBytesBilled: estimate.cost.maximumBytesBilled },
        }));
        const fromEntriesCalls = fromEntriesSpy.mock.calls.length;

        expect(executed.ok).toBe(true);
        if (executed.ok && executed.operation === 'statement.run') {
            expect(executed.results[0]?.rows).toHaveLength(100);
            expect(executed.results[0]?.rows[99]?.cells[1]?.value).toBe('val-99');
        }
        // RED: object() cloned every row + every cell via Object.fromEntries(Object.entries(value)) (>400 calls).
        // GREEN: zero-clone guard keeps Object.fromEntries calls O(1) (< 20).
        expect(fromEntriesCalls).toBeLessThan(20);
    });
});
