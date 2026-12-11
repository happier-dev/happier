import { describe, expect, it } from 'vitest';
import { runHostedDatabaseViewEffect } from './hostedDatabaseViewEffect';

const owner = 'account-public-test';
const view = { rowLimit: 1000, outputBytesLimit: 65536, engine: 'postgresql' as const };
const source = { statement: { sql: 'SELECT 1', parameters: [] },
    connectionRef: { ownerAccountId: owner, connectionId: 'connection-1' }, parameters: [] };

describe('hosted database Data View source boundary', () => {
    it('refuses an alert series without the View’s authored read mapping before dialing', async () => {
        expect(await runHostedDatabaseViewEffect({
            view, source, signal: new AbortController().signal,
            leaseExpiresAt: new Date(Date.now() + 30_000), secretValue: 'postgresql://reader:password@127.0.0.1:5432/example',
            alertSeries: { scheduledFor: Date.now(), seasonality: 'none' },
        })).toMatchObject({ status: 409, body: { ok: false, code: 'period_measure_mapping_required' } });
    });

    it('refuses private destinations, mismatched engines and caps outside the Data View limits before querying', async () => {
        const signal = new AbortController().signal;
        const base = { view, source, signal, leaseExpiresAt: new Date(Date.now() + 30_000),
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
