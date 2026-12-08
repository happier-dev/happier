import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FeatureGatesSchema } from '@happier-dev/protocol/features/payload/featureGatesSchema';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { resolveServerFeaturePayload } from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { featuresRoutes } from './featuresRoutes';

describe('GET /v1/features read and parse cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-features-read-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);
    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('reads HomeGovernancePolicy at most once per GET /v1/features and avoids double FeatureGatesSchema parsing', async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_RELAY_ACCESS_INFER_PUBLIC_URL: '0',
            HAPPIER_TAILSCALE_INFER_PUBLIC_URL: '0',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        });

        const gateSpy = vi.spyOn(FeatureGatesSchema, 'safeParse');
        try {
            // Standalone resolver must not parse FeatureGatesSchema separately from featuresSchema on the happy path.
            const direct = resolveServerFeaturePayload({}, serverFeatureRegistry);
            expect(direct.features).toBeDefined();
            const directGateCalls = gateSpy.mock.calls.length;

            await withAuthenticatedTestApp(featuresRoutes, async (app) => {
                // Warm up
                expect((await app.inject({ method: 'GET', url: '/v1/features' })).statusCode).toBe(200);
                gateSpy.mockClear();

                const { result: response, summary } = await captureSqlTelemetry(() =>
                    app.inject({ method: 'GET', url: '/v1/features' }),
                );
                expect(response.statusCode, response.body).toBe(200);
                expect(summary).toBeDefined();

                const governanceSelects = (summary!.sqlFingerprints ?? [])
                    .filter(fp => fp.verb === 'SELECT' && fp.table === 'HomeGovernancePolicy')
                    .reduce((total, fp) => total + fp.count, 0);
                const diag = `directGateCalls=${directGateCalls} routeGateCalls=${gateSpy.mock.calls.length} sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
                // HomeGovernancePolicy is already loaded by the request Home config snapshot;
                // resolveEffectiveHomeAuthMethods must reuse it instead of querying a second time.
                expect(governanceSelects, diag).toBe(1);
                // Without HAPPIER_PUBLIC_SERVER_URL or deployment provider collisions, no second DB
                // transaction is needed at all (only 1 read snapshot: HomeSettings + HomeGovernancePolicy).
                expect(summary!.txCount, diag).toBe(1);
                expect(summary!.sqlCount, diag).toBeLessThanOrEqual(5);
                expect(summary!.ormCount, diag).toBeLessThanOrEqual(2);
                expect(directGateCalls, diag).toBe(0);
                expect(gateSpy, diag).toHaveBeenCalledTimes(0);
            });
        } finally {
            gateSpy.mockRestore();
        }
    });
});
