import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { runHostedDatabaseViewEffect } from './hostedDatabaseViewEffect';

const owner = 'account-public-test';
const view = { rowLimit: 1000, outputBytesLimit: 65536, engine: 'postgresql' as const };
const source = { statement: { sql: 'SELECT 1', parameters: [] },
    connectionRef: { ownerAccountId: owner, connectionId: 'connection-1' }, parameters: [] };

describe('hosted database Data View source boundary', () => {
    it('uses one deadline during the SQL handshake and distinguishes query timeout from Run lease expiry', async () => {
        let accepted = 0;
        const peer = createServer(socket => {
            accepted += 1;
            socket.resume();
        });
        const peerReady = once(peer, 'listening');
        peer.listen(0, '127.0.0.1');
        await peerReady;
        const address = peer.address();
        if (!address || typeof address === 'string') throw new Error('Expected the SQL fixture port');
        const deadline = vi.spyOn(AbortSignal, 'timeout');
        try {
            const read = async (leaseMs: number, queryMs: number) => {
                const deadlineSignal = new AbortController();
                deadline.mockReturnValueOnce(deadlineSignal.signal);
                const connected = once(peer, 'connection');
                const now = Date.now();
                const input = {
                    view, source, signal: new AbortController().signal,
                    leaseExpiresAt: new Date(now + leaseMs),
                    queryExpiresAt: new Date(now + queryMs),
                    secretValue: `postgresql://reader:password@127.0.0.1:${address.port}/example`,
                    networkPolicy: { address: { kind: 'privateAllowlist' as const, hostnames: ['127.0.0.1'], cidrs: ['127.0.0.0/8'] },
                        allowedPorts: [address.port], allowLoopbackHttp: false },
                };
                const pending = runHostedDatabaseViewEffect(input);
                await connected;
                deadlineSignal.abort(new DOMException('Deadline reached', 'TimeoutError'));
                return pending;
            };
            const bound = await read(30_000, 20_000);
            const expired = await read(12_000, 20_000);
            expect.soft(bound).toMatchObject({ status: 504, body: { ok: false, code: 'data_view_query_timeout' } });
            expect.soft(expired).toMatchObject({ status: 409, body: { ok: false, code: 'data_view_lease_expired' } });
            expect.soft(deadline).toHaveBeenCalledTimes(2);
            const budgets = deadline.mock.calls.map(([ms]) => ms);
            expect.soft(budgets[0]).toBeGreaterThan(19_000);
            expect.soft(budgets[0]).toBeLessThanOrEqual(20_000);
            expect.soft(budgets[1]).toBeGreaterThan(11_000);
            expect.soft(budgets[1]).toBeLessThanOrEqual(12_000);
            expect(accepted).toBe(2);
        } finally {
            deadline.mockRestore();
            await new Promise<void>((resolve, reject) => peer.close(error => error ? reject(error) : resolve()));
        }
    });

    it('refuses an alert series without the View’s authored read mapping before dialing', async () => {
        expect(await runHostedDatabaseViewEffect({
            view, source, signal: new AbortController().signal,
            leaseExpiresAt: new Date(Date.now() + 30_000), secretValue: 'postgresql://reader:password@127.0.0.1:5432/example',
            queryExpiresAt: new Date(Date.now() + 20_000),
            alertSeries: { scheduledFor: Date.now(), seasonality: 'none' },
        })).toMatchObject({ status: 409, body: { ok: false, code: 'period_measure_mapping_required' } });
    });

    it('runs an alert query that declares no from and to as it is saved', async () => {
        expect(await runHostedDatabaseViewEffect({
            view, source: { ...source, series: { periodColumn: 'day', measureColumn: 'amount', granularity: 'day' } },
            signal: new AbortController().signal,
            queryRef: { ownerAccountId: owner, rowId: 'query-1', revision: 1 },
            leaseExpiresAt: new Date(Date.now() + 30_000), secretValue: 'postgresql://reader:password@127.0.0.1:5432/example',
            queryExpiresAt: new Date(Date.now() + 20_000),
            alertSeries: { scheduledFor: Date.UTC(2026, 11, 12), seasonality: 'none' },
        })).toMatchObject({ status: 403, body: { ok: false, code: 'outbound_address_forbidden' } });
    });

    it('refuses private destinations, mismatched engines and caps outside the Data View limits before querying', async () => {
        const signal = new AbortController().signal;
        const base = { view, source, signal, leaseExpiresAt: new Date(Date.now() + 30_000),
            queryExpiresAt: new Date(Date.now() + 20_000),
            secretValue: 'postgresql://reader:password@127.0.0.1:5432/example' };
        expect(await runHostedDatabaseViewEffect(base))
            .toMatchObject({ status: 403, body: { ok: false, code: 'outbound_address_forbidden' } });
        expect(await runHostedDatabaseViewEffect({ ...base, secretValue: 'mysql://reader:password@127.0.0.1:3306/example' }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_engine_mismatch' } });
        expect(await runHostedDatabaseViewEffect({ ...base, view: { ...view, rowLimit: 1001 } }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_invalid_limits' } });
        expect(await runHostedDatabaseViewEffect({ ...base, view: { ...view, outputBytesLimit: 65537 } }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_invalid_limits' } });
        const stopped = new AbortController();
        stopped.abort();
        expect(await runHostedDatabaseViewEffect({ ...base, signal: stopped.signal }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'database_cancelled' } });
    });
});
