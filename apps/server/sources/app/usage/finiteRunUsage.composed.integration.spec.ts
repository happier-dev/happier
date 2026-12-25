import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryRequestSchema, UsageEventHttpIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withCodexEngine } from '../../../../cli/src/testkit/engines/codex';
import { startRun } from '../../../../cli/src/testkit/engines/host';
import type { WithSimulatedEngine } from '../../../../cli/src/testkit/engines/types';
import { ingestUsageEvent } from './ingestUsageEvent';
import { queryUsageAnalytics } from './usageQueryService';

vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: actual.tmpdir() }) };
});

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-finite-run-usage-', initAuth: false });
}, 120_000);
afterAll(async () => { await harness.close(); });

async function proveStoredUsage(label: string, withEngine: WithSimulatedEngine, sessionTitle?: true) {
    const account = await db.account.create({ data: { publicKey: label } });
    const readTotal = async () => (await queryUsageAnalytics(account.id, UsageAnalyticsQueryRequestSchema.parse({}))).totals.tokens.total ?? 0;
    const writes: Promise<void>[] = [];
    // The local HTTP listener stands in for transport authentication and routing.
    // The Run's real publisher sends to the real Home write owner and database.
    const server = createServer((request, response) => {
        if (request.url !== '/v2/usage-events') {
            response.writeHead(404).end();
            return;
        }
        writes.push((async () => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const parsed = UsageEventHttpIngestRequestSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
            if (parsed.subject?.kind !== 'account_runtime') throw new Error('Expected account runtime usage');
            const { subject: _accountRuntime, ...event } = parsed;
            const result = await ingestUsageEvent(account.id, event);
            response.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.body));
            expect(result.status).toBe(200);
        })().catch(error => {
            response.writeHead(500).end();
            throw error;
        }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        await withEngine(async engine => {
            const run = await startRun(engine, 'Do the work', { bounded: true, sessionTitle,
                homeUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
            try {
                await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
                await engine.vendor.say('Done', { input: 8, output: 4 });
                await engine.vendor.finishTurn();
                await vi.waitFor(() => expect(run.readRun()?.status).toBe('succeeded'), { timeout: 5_000 });
                await expect.poll(readTotal, { timeout: 2_000 }).toBe(12);
            } finally {
                await run.dispose();
            }
        });
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await Promise.all(writes);
    }
}

it('counts the Codex background Session title with history disabled', async () => {
    const threadStarts: Record<string, unknown>[] = [];
    try {
        await proveStoredUsage('codex-session-title', run => withCodexEngine(run, request => threadStarts.push(request)), true);
    } finally {
        expect(threadStarts).toMatchObject([{ ephemeral: true }]);
    }
});
