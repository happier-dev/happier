/**
 * Events per second a person's own collector stores: its HTTP receiver and its SQLite store on disk, together
 * with the sending clients in one process, so on one CPU core. The default rate limit comes from this number.
 *
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     scripts/benchmarks/analytics-store/collector.ts [--events=1000000] [--seconds=20]
 */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../packages/plugins/telemetry/src/analytics/sqliteStore.js';
import { createOtlpRequestHandler } from '../../../packages/plugins/telemetry/src/otlp/receiver.js';
import { createCaptureSqliteWalFixture } from '../../../packages/plugins/telemetry/src/testing/sqlite.js';

const { values } = parseArgs({ options: { events: { type: 'string', default: '1000000' }, seconds: { type: 'string', default: '20' } } });
const total = Number(values.events);
const seconds = Number(values.seconds);
const report = (row: object) => console.log(JSON.stringify(row));
report({ cpu: cpus()[0]?.model, cores: availableParallelism(), memoryGiB: Math.round(totalmem() / 2 ** 30) });

// The limit itself is out of the way while the store is measured.
process.env.HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND = '1000000000';
process.env.HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST = '1000000000';

const partition = 'environment:benchmark';
const visit = (index: number) => ({ id: randomUUID(), name: index % 10 ? '$pageview' : 'signup', path: `/p/${index % 200}`,
    actorId: `actor-${index % 30_000}`, referrer: 'https://search.example/', utm_source: 'newsletter', properties: { plan: 'pro', step: index % 5 } });
async function measure() {
    const fixture = await createCaptureSqliteWalFixture();
    try {
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const store = createSqliteAnalyticsStore(fixture.db, () => {});
        const start = Date.now() - 30 * 86_400_000;
        for (let made = 0; made < total; made += 1_000) {
            await store.ingest(partition, Array.from({ length: 1_000 }, (_, index) => ({ ...visit(made + index), at: start + (made + index) * 2_000 })));
            fixture.statements.length = 0;
        }
        const handle = createOtlpRequestHandler({ analytics: {
            admit: async () => ({ accepted: true, context: { partition, browser: true, publicKeyAuth: true, isAssigned: () => true } }),
            allowsOrigin: () => true, ingest: (selected, events) => store.ingest(selected, events),
        } } as unknown as Parameters<typeof createOtlpRequestHandler>[0]);
        const server = createServer((request, response) => { void handle(request, response); });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('No benchmark port');
        for (const batch of [1, 10, 100]) {
            for (const reading of [false, true]) {
                let accepted = 0;
                let refused = 0;
                const times: number[] = [];
                const began = performance.now();
                const running = () => performance.now() - began < seconds * 1_000;
                const send = async () => {
                    while (running()) {
                        const sent = performance.now();
                        const response = await fetch(`http://127.0.0.1:${address.port}/v1/analytics/events`, { method: 'POST',
                            headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/130 Safari/537.36' },
                            body: JSON.stringify({ events: Array.from({ length: batch }, (_, index) => visit(index)) }) });
                        const body = await response.json() as { accepted?: number };
                        times.push(performance.now() - sent);
                        if (response.ok) accepted += body.accepted ?? 0;
                        else refused++;
                        fixture.statements.length = 0;
                    }
                };
                const read = async () => {
                    while (running()) {
                        await store.queryTrend({ partition, since: Date.now() - 7 * 86_400_000, until: Date.now(), bucketMs: 3_600_000 });
                        await new Promise(resolve => setTimeout(resolve, 5_000));
                    }
                };
                await Promise.all([...Array.from({ length: 8 }, send), ...(reading ? [read()] : [])]);
                const elapsed = (performance.now() - began) / 1_000;
                times.sort((a, b) => a - b);
                report({ stored: total, batch, reading, eventsPerSecond: Math.round(accepted / elapsed), refused,
                    p95Ms: Math.round(times[Math.floor(times.length * 0.95)] ?? 0) });
            }
        }
        server.close();
        server.closeAllConnections();
    } finally {
        await fixture.dispose();
    }
}

measure().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
