import type { DataView } from '@prisma/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { encryptString, initEncrypt } from '@/modules/encrypt';
import { runHostedDatabaseViewSource } from './hostedDatabaseViewSource';

const id = 'view-public-test';
const owner = 'account-public-test';

function view(): DataView {
    return {
        id, accountId: owner, viewArtifactId: 'artifact-1', visibleTeamId: null, sourceKind: 'database_query',
        sourceRef: { kind: 'saved_database_query', ownerAccountId: owner, rowId: 'query-1', revision: 1 },
        sourceContentDigest: 'digest', revision: 1,
        hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner, id], JSON.stringify({
            statement: { sql: 'SELECT 1', parameters: [] },
            connectionRef: { ownerAccountId: owner, connectionId: 'connection-1' },
        })),
        rowLimit: 1000, outputBytesLimit: 65536, engine: 'postgresql',
        credentialResourceId: 'secret-1', credentialRevision: 1,
        consentedAt: new Date(), invalidatedAt: null, invalidatedForViewRevision: null, createdAt: new Date(),
    };
}

describe('hosted database Data View source boundary', () => {
    beforeAll(async () => {
        process.env.HANDY_MASTER_SECRET ??= 'hosted-database-view-source-test-key';
        await initEncrypt();
    });

    it('refuses an alert series without the View’s authored read mapping before dialing', async () => {
        expect(await runHostedDatabaseViewSource({
            view: view(), expectedRevision: 1, signal: new AbortController().signal,
            leaseExpiresAt: new Date(Date.now() + 30_000), secretValue: 'postgresql://reader:password@127.0.0.1:5432/example',
            alertSeries: { scheduledFor: Date.now(), seasonality: 'none' },
        })).toMatchObject({ status: 409, body: { ok: false, code: 'period_measure_mapping_required' } });
    });

    it('refuses private destinations, mismatched engines and stale revisions before querying', async () => {
        const signal = new AbortController().signal;
        const source = view();
        const base = { view: source, expectedRevision: 1, signal, leaseExpiresAt: new Date(Date.now() + 30_000),
            secretValue: 'postgresql://reader:password@127.0.0.1:5432/example' };
        expect(await runHostedDatabaseViewSource(base))
            .toMatchObject({ status: 403, body: { ok: false, code: 'outbound_address_forbidden' } });
        expect(await runHostedDatabaseViewSource({ ...base, secretValue: 'mysql://reader:password@127.0.0.1:3306/example' }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_engine_mismatch' } });
        expect(await runHostedDatabaseViewSource({ ...base, expectedRevision: 2 }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_revision_invalidated' } });
        expect(await runHostedDatabaseViewSource({ ...base, view: { ...source, rowLimit: 1001 } }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_invalid_limits' } });
        expect(await runHostedDatabaseViewSource({ ...base, view: { ...source, outputBytesLimit: 65537 } }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'data_view_invalid_limits' } });
        const stopped = new AbortController();
        stopped.abort();
        expect(await runHostedDatabaseViewSource({ ...base, signal: stopped.signal }))
            .toMatchObject({ status: 409, body: { ok: false, code: 'database_cancelled' } });
    });
});
