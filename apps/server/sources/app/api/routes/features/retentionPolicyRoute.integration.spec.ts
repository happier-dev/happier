import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServerRetentionPolicyV2Schema } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createRouteTestBuilder } from '../../testkit/routeTestBuilder';
import { featuresRoutes } from './featuresRoutes';

// The route reads the Home's effective rules (deployment env over the Home settings row), so it
// runs against a real database.
let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-retention-policy-route-',
        initAuth: false,
        initEncrypt: true,
        initFiles: false,
    });
}, 120_000);
afterAll(async () => await harness?.close());

describe('GET /v2/retention-policy', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('discloses the Cloud Free tool-output period on the public policy', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', 'cloud');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE', undefined);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS', undefined);
        const route = createRouteTestBuilder({
            method: 'GET',
            path: '/v2/retention-policy',
            registerRoutes(app) {
                featuresRoutes(app as any);
            },
        });

        const { response } = await route.invoke();

        expect(ServerRetentionPolicyV2Schema.parse(response).domains).toContainEqual({
            id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 },
        });
    });

    it('advertises indefinite Usage detail until the operator enables a finite policy', async () => {
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__USAGE_EVENTS__MODE', undefined);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__USAGE_EVENTS__DAYS', undefined);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__MODE', undefined);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__DAYS', undefined);
        const route = createRouteTestBuilder({
            method: 'GET',
            path: '/v2/retention-policy',
            registerRoutes(app) {
                featuresRoutes(app as any);
            },
        });
        const readPolicy = async () => ServerRetentionPolicyV2Schema.parse((await route.invoke()).response);
        const keepUsageDetail = [
            { id: 'usageEvents', policy: { mode: 'keep_forever' } },
            { id: 'providerAccountUsageHistory', policy: { mode: 'keep_forever' } },
        ];
        expect((await readPolicy()).domains).toEqual(expect.arrayContaining(keepUsageDetail));

        vi.stubEnv('HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__MODE', 'delete_older_than');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__DAYS', '180');
        expect((await readPolicy()).domains).toContainEqual({
            id: 'providerAccountUsageHistory', policy: { mode: 'delete_older_than', days: 180 },
        });

        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', '0');
        expect((await readPolicy()).domains).toEqual(expect.arrayContaining(keepUsageDetail));
    });

    it('reports dev-only and predecessor retention domains through a complete extensible payload', async () => {
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE', 'delete_older_than');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS', '7');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__USAGE_EVENTS__MODE', 'delete_older_than');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__USAGE_EVENTS__DAYS', '180');

        const route = createRouteTestBuilder({
            method: 'GET',
            path: '/v2/retention-policy',
            registerRoutes(app) {
                featuresRoutes(app as any);
            },
        });
        const { response } = await route.invoke();

        expect(response).toMatchObject({ version: 2, enabled: true, complete: true });
        expect((response as any).domains).toEqual(expect.arrayContaining([
            { id: 'sessionSidechainMessages', policy: { mode: 'delete_older_than', days: 7 } },
            { id: 'usageEvents', policy: { mode: 'delete_older_than', days: 180 } },
        ]));
    });
});
