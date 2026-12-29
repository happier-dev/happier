import { expect, it, vi } from 'vitest';
import * as engine from '../../../../../../../packages/plugins/database-bigquery/src/index';
import { withReopenedWorkbenchEngineQuery } from './installedWorkbenchEngine.test-support';

it('takes a priced pinned range through the registered Workbench Action and bounds only the quoted run', async () => {
    const sql = 'SELECT ? + ? AS value';
    const estimated = '17179869184';
    const range = { from: 1000, to: 2000 };
    const queries: { dryRun: boolean; query: Record<string, unknown> }[] = [];
    let jobId: string | undefined;
    let refuseQuery = false;
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        if (url.origin === 'https://bigqueryreservation.googleapis.com') {
            expect(url.pathname).toBe('/v1/projects/-/locations/EU:searchAllAssignments');
            return Response.json({});
        }
        expect(url.origin).toBe('https://bigquery.googleapis.com');
        if (url.pathname.endsWith('/jobs') && init.method === 'POST') {
            const job: { configuration: { dryRun?: boolean; query: Record<string, unknown> };
                jobReference: { jobId: string; location: string } } = JSON.parse(String(init.body));
            expect(job.jobReference.location).toBe('EU');
            const { dryRun, query } = job.configuration;
            if (refuseQuery) return Response.json({ error: { errors: [{
                reason: 'invalidQuery', message: 'Unrecognized name: nam at [1:8]',
            }] } }, { status: 400 });
            queries.push({ dryRun: dryRun === true, query });
            if (dryRun) return Response.json({ statistics: { query: {
                statementType: 'SELECT', totalBytesProcessed: estimated, totalBytesProcessedAccuracy: 'PRECISE',
            } } });
            jobId = job.jobReference.jobId;
            return Response.json({ jobReference: job.jobReference });
        }
        expect(url.searchParams.get('location')).toBe('EU');
        if (url.pathname.endsWith('/queries/' + jobId)) {
            return Response.json({ jobComplete: true, schema: { fields: [{ name: 'value', type: 'INT64' }] },
                rows: [{ f: [{ v: '3000' }] }] });
        }
        expect(url.pathname.endsWith('/jobs/' + jobId)).toBe(true);
        return Response.json({ statistics: { query: { totalBytesBilled: estimated } } });
    });
    try {
        await withReopenedWorkbenchEngineQuery(engine, {
            connectionString: 'bigquery://fixture@fixture-project?location=EU', sql, definition: {
                parameters: [{ name: 'from', defaultValue: { type: 'integer', value: '1' } },
                    { name: 'to', defaultValue: { type: 'integer', value: '2' } }],
            },
        }, async query => {
            expect.soft(query.descriptor.access).toMatchObject({ canWrite: false });
            const quote = await query.invokeStatement({ range, pricing: { kind: 'estimate', maximumUsd: 0.18310546875 } });
            expect(quote).toMatchObject({ ok: true, cost: { estimatedBytes: estimated, estimatedUsd: 0.09765625,
                maximumBytesBilled: '32212254720' }, results: [], provenance: { savedQuery: { ownerAccountId: 'owner' } } });
            expect(queries.filter(request => !request.dryRun)).toHaveLength(0);
            if (!quote.ok || quote.operation !== 'statement.run' || !quote.cost?.preview || !quote.cost.maximumBytesBilled) {
                throw new Error('Expected the registered Action to return the provider quote');
            }
            const pricing = { kind: 'execute', preview: quote.cost.preview, maximumBytesBilled: quote.cost.maximumBytesBilled } as const;
            await expect(query.invokeStatement({ range: { ...range, to: 4000 }, pricing })).resolves
                .toMatchObject({ ok: false, code: 'invalid_action_input' });
            expect(queries.filter(request => !request.dryRun)).toHaveLength(0);
            await expect(query.invokeStatement({ range, pricing })).resolves.toMatchObject({
                ok: true, cost: { maximumBytesBilled: '32212254720', billedUsd: 0.09765625 },
                results: [{ rows: [{ cells: [{ type: 'integer', value: '3000' }] }] }],
            });
            await expect(query.invokeStatement({ range })).resolves.toMatchObject({ ok: true });
            refuseQuery = true;
            await expect.soft(query.invokeStatement({ range, pricing: { kind: 'estimate' } })).resolves
                .toMatchObject({ ok: false, cause: { code: 'invalidQuery', message: 'Unrecognized name: nam at [1:8]' } });
        });
        expect(queries[0]?.query).toMatchObject({ query: 'SELECT 1' });
        const boundQuery = { query: sql, useLegacySql: false, parameterMode: 'POSITIONAL',
            queryParameters: [range.from, range.to].map(value => ({
                parameterType: { type: 'INT64' }, parameterValue: { value: String(value) },
            })),
        };
        expect(queries.filter(query => query.dryRun).map(request => request.query)).toEqual([
            expect.objectContaining({ query: 'SELECT 1' }), boundQuery, boundQuery,
        ]);
        expect(queries.filter(query => !query.dryRun).map(request => request.query)).toEqual([
            { ...boundQuery, maximumBytesBilled: '32212254720' }, boundQuery,
        ]);
    } finally { vi.unstubAllGlobals(); }
});
