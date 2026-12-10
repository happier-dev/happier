import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { DataView } from '@prisma/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { encryptString, initEncrypt } from '@/modules/encrypt';
import { startDatabaseWorkbenchPostgres } from '../../../../../packages/tests/src/testkit/process/databaseWorkbenchPostgres';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { runHostedDatabaseViewSource } from './hostedDatabaseViewSource';
import { openHostedDataViewRunProjection } from './hostedDataViewRunProjection';

const execute = promisify(execFile);
const owner = 'hosted-native-owner';

function view(engine: 'postgresql' | 'mysql', sql: string): DataView {
    const id = randomUUID();
    return { id, accountId: owner, viewArtifactId: 'native-artifact', visibleTeamId: null,
        sourceKind: 'database_query', sourceRef: { kind: 'saved_database_query', ownerAccountId: owner,
            rowId: 'native-query', revision: 1 }, sourceContentDigest: 'native-digest', revision: 1,
        hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner, id], JSON.stringify({
            statement: { sql, parameters: [] },
            connectionRef: { ownerAccountId: owner, connectionId: 'native-connection' },
        })), rowLimit: 1000, outputBytesLimit: 65536, engine, credentialResourceId: 'native-secret',
        credentialRevision: 1, consentedAt: new Date(), invalidatedAt: null,
        invalidatedForViewRevision: null, createdAt: new Date() };
}

function privatePolicy(port: number) {
    return { address: { kind: 'privateAllowlist' as const, hostnames: ['127.0.0.1'], cidrs: ['127.0.0.0/8'] },
        allowedPorts: [port], allowLoopbackHttp: false };
}

describe('hosted Data View native database transports', () => {
    beforeAll(async () => {
        process.env.HANDY_MASTER_SECRET ??= 'hosted-native-source-test-key';
        await initEncrypt();
    });

    it('runs PostgreSQL through a pinned socket and returns an encrypted 1000-row projection', async () => {
        const cert = await createEphemeralTlsServerFixture();
        const db = await startDatabaseWorkbenchPostgres({ tls: cert });
        try {
            const url = new URL(db.homeDatabaseUrl);
            const port = Number(url.port);
            const source = view('postgresql', 'SELECT n FROM generate_series(1, 1002) AS n');
            const result = await runHostedDatabaseViewSource({ view: source, expectedRevision: 1,
                secretValue: url.toString(), signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'verified', ca: await readFile(cert.caCertificatePath, 'utf8') } });
            expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: 1000 } });
            if (!result.body.ok) throw new Error(result.body.code);
            const stored = openHostedDataViewRunProjection({ accountId: owner, viewId: source.id }, new Uint8Array(result.body.projectionCiphertext));
            expect(stored?.sourceKind).toBe('database_query');
            expect(DatabaseStatementResultV1Schema.parse(stored?.projection).rows).toHaveLength(1000);
            expect(result.body.projectionCiphertext.byteLength).toBeLessThanOrEqual(65536);
            const guardView = view('postgresql', 'SHOW statement_timeout');
            const guard = await runHostedDatabaseViewSource({ view: guardView, expectedRevision: 1,
                secretValue: url.toString(), signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'verified', ca: await readFile(cert.caCertificatePath, 'utf8') } });
            expect(guard.body.ok).toBe(true);
            if (!guard.body.ok) throw new Error(guard.body.code);
            expect(openHostedDataViewRunProjection({ accountId: owner, viewId: guardView.id }, new Uint8Array(guard.body.projectionCiphertext)))
                .toMatchObject({ sourceKind: 'database_query', projection: { rows: [{ cells: [{ value: '20s' }] }] } });
        } finally { await db.stop(); await cert.cleanup(); }
    }, 120_000);

    it('runs MySQL through a pinned socket and returns an encrypted bounded projection', async () => {
        const name = `hosted-data-view-${randomUUID()}`;
        const { stdout } = await execute('docker', ['run', '--detach', '--rm', '--name', name,
            '--publish', '127.0.0.1::3306', '--env', 'MYSQL_ROOT_PASSWORD=happier',
            '--env', 'MYSQL_DATABASE=happier', 'mysql:8.0']);
        const id = stdout.trim();
        try {
            let ready = false;
            for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
                ready = await execute('docker', ['exec', id, 'mysqladmin', 'ping', '-h', '127.0.0.1',
                    '-u', 'root', '-phappier']).then(() => true, () => false);
                if (!ready) await new Promise(resolve => setTimeout(resolve, 1000));
            }
            if (!ready) throw new Error('test MySQL did not become ready');
            const portLine = await execute('docker', ['port', id, '3306/tcp']);
            const port = Number(portLine.stdout.trim().match(/:(\d+)$/u)?.[1]);
            const source = view('mysql', 'SELECT 1 AS value');
            const result = await runHostedDatabaseViewSource({ view: source, expectedRevision: 1,
                secretValue: `mysql://root:happier@127.0.0.1:${port}/happier`, signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'encrypted_unverified' } });
            expect(result).toMatchObject({ status: 200, body: { ok: true, rowCount: 1 } });
            if (!result.body.ok) throw new Error(result.body.code);
            const stored = openHostedDataViewRunProjection({ accountId: owner, viewId: source.id }, new Uint8Array(result.body.projectionCiphertext));
            expect(stored?.sourceKind).toBe('database_query');
            expect(DatabaseStatementResultV1Schema.parse(stored?.projection).rows).toHaveLength(1);
            expect(result.body.projectionCiphertext.byteLength).toBeLessThanOrEqual(65536);
            const guardView = view('mysql', 'SELECT @@SESSION.max_execution_time AS limit_ms');
            const guard = await runHostedDatabaseViewSource({ view: guardView, expectedRevision: 1,
                secretValue: `mysql://root:happier@127.0.0.1:${port}/happier`, signal: new AbortController().signal,
                leaseExpiresAt: new Date(Date.now() + 30_000), networkPolicy: privatePolicy(port),
                tls: { trust: 'encrypted_unverified' } });
            expect(guard.body.ok).toBe(true);
            if (!guard.body.ok) throw new Error(guard.body.code);
            expect(openHostedDataViewRunProjection({ accountId: owner, viewId: guardView.id }, new Uint8Array(guard.body.projectionCiphertext)))
                .toMatchObject({ sourceKind: 'database_query', projection: { rows: [{ cells: [{ value: '20000' }] }] } });
        } finally { await execute('docker', ['stop', id]).catch(() => {}); }
    }, 120_000);
});
