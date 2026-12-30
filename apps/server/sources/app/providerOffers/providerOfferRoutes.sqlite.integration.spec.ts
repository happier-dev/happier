import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vitest';

import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableMonitoring } from '@/app/api/utils/enableMonitoring';
import { db } from '@/storage/db';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readSqlTelemetrySummary } from '@/utils/sqlTelemetry';
import { registerProviderOfferRoutes } from './providerOfferRoutes';

const connected = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' };
const outsiderOnly = { pluginId: 'happier.machine.railway', localId: 'railway-account' };
const publicOffer = { pluginId: 'happier.machine.render', localId: 'render-account' };
const otherRegion = { pluginId: 'happier.machine.fly', localId: 'fly-account' };

function offer(service: typeof connected, audience: 'all' | 'no_connected_account', region = 'NL') {
    return {
        pluginId: service.pluginId, descriptorId: service.localId, audience, kind: 'affiliate',
        url: 'https://example.test/offer', platformModes: ['web'], regions: [region],
        approvedAt: '2020-01-01T00:00:00.000Z', validUntil: '2099-01-01T00:00:00.000Z',
    };
}

async function seedConnectedAccount(accountId: string, service: typeof connected, profileId: string) {
    const result = await mutateQualifiedConnectedServiceCredential({
        accountId, ref: { service, accountId: profileId }, authenticationModeId: 'api-key',
        expectedCredentialRevision: null, content: { t: 'plain', v: { token: 'fixture-only' } },
        metadata: { displayName: `Fixture ${profileId}`, scopes: ['account.read'] },
    });
    if (result.status !== 'written') throw new Error('Expected an owned fixture credential');
}

it('returns a configuration error when a catalog offer URL is invalid', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-provider-offer-config-' });
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(app => registerProviderOfferRoutes(app, {
            HAPPIER_FEATURE_PLANS__ENABLED: 'true', HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [
                { ...offer(publicOffer, 'all'), url: 'example.test/offer' },
            ] }),
        }), async app => {
            const response = await app.inject({
                url: '/v1/provider-offers?region=NL&platformMode=web',
                headers: { 'x-test-user-id': account.id },
            });
            expect(response.statusCode, response.body).toBe(503);
            expect(response.json()).toEqual({ error: 'provider_offers_config_invalid' });
        });
    } finally {
        await harness.close();
    }
});

it('reads only distinct, eligible offer service identities from a populated Account', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-provider-offer-census-', initEncrypt: true,
        env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
    });
    const credentialReads: { rows: number; columns: string[] }[] = [];
    let sqlFingerprints: NonNullable<ReturnType<typeof readSqlTelemetrySummary>>['sqlFingerprints'];
    const connect = SqliteDriverAdapterFactory.prototype.connect;
    const observe = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
        .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
            // Observe the actual driver result. SQLite still executes every SQL statement.
            const adapter = await connect.call(this);
            const queryRaw = adapter.queryRaw.bind(adapter);
            adapter.queryRaw = async query => {
                const result = await queryRaw(query);
                if (query.sql.includes('ServiceAccountToken')) {
                    credentialReads.push({ rows: result.rows.length, columns: result.columnNames });
                }
                return result;
            };
            return adapter;
        });
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (let index = 0; index < 27; index++) {
            await seedConnectedAccount(account.id, { pluginId: 'fixture.provider.inventory', localId: `service-${index % 7}` }, `profile-${index}`);
        }
        await seedConnectedAccount(account.id, connected, 'existing-primary');
        await seedConnectedAccount(account.id, connected, 'existing-secondary');
        await seedConnectedAccount(account.id, connected, 'existing-tertiary');
        await seedConnectedAccount(account.id, publicOffer, 'public-audience');
        await seedConnectedAccount(account.id, otherRegion, 'other-region');
        await seedConnectedAccount(outsider.id, outsiderOnly, 'outside-this-account');

        await withAuthenticatedTestApp(app => {
            enableMonitoring(app);
            app.addHook('onSend', async () => {
                sqlFingerprints = readSqlTelemetrySummary()?.sqlFingerprints;
            });
            registerProviderOfferRoutes(app, {
                HAPPIER_FEATURE_PLANS__ENABLED: 'true', HAPPIER_PLANS__CONFIG: 'cloud',
                HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [
                    offer(connected, 'no_connected_account'), offer(outsiderOnly, 'no_connected_account'),
                    offer(publicOffer, 'all'), offer(otherRegion, 'no_connected_account', 'US'),
                ] }),
            });
        }, async app => {
            const request = { url: '/v1/provider-offers?region=NL&platformMode=web', headers: { 'x-test-user-id': account.id } };
            expect((await app.inject(request)).statusCode).toBe(200);
            credentialReads.length = 0;
            const started = performance.now();
            const response = await app.inject(request);
            const elapsedMs = performance.now() - started;
            const sql = response.headers['x-happier-sql-stats'];
            if (process.env.HAPPIER_TEST_PROVIDER_OFFER_CENSUS === '1') {
                console.info(JSON.stringify({ route: 'GET /v1/provider-offers', fixtureCredentials: 32,
                    elapsedMs, sql, sqlFingerprints, credentialReads, responseBytes: Buffer.byteLength(response.body) }));
            }
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ offers: [
                { pluginId: outsiderOnly.pluginId, descriptorId: outsiderOnly.localId },
                { pluginId: publicOffer.pluginId, descriptorId: publicOffer.localId },
            ] });
            expect(sql).toMatch(/;sql=1;/u);
            expect(sqlFingerprints).toMatchObject([{ verb: 'SELECT', table: 'ServiceAccountToken', count: 1 }]);
            expect(credentialReads).toEqual([{ rows: 1, columns: ['qualified_service_digest'] }]);

            credentialReads.length = 0;
            const unmatched = await app.inject({ ...request, url: '/v1/provider-offers?region=CA&platformMode=web' });
            expect(unmatched.json()).toEqual({ offers: [] });
            expect(unmatched.headers['x-happier-sql-stats']).toMatch(/;sql=0;/u);
            expect(credentialReads).toEqual([]);
        });
    } finally {
        observe.mockRestore();
        await harness.close();
    }
}, 120_000);
