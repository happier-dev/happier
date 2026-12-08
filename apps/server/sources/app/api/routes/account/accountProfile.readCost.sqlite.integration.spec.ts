import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { registerAccountProfileRoute } from './registerAccountProfileRoute';

describe('GET /v1/account/profile read cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-account-profile-cost-',
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);
    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('reads Account and AccountIdentity once on ordinary profile load', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Profile Cost User' },
        });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            // Warm up auth caches.
            expect((await app.inject({ method: 'GET', url: '/v1/account/profile', headers })).statusCode).toBe(200);

            const { result: response, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/account/profile', headers }),
            );
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                id: account.id,
                name: 'Profile Cost User',
                linkedProviders: [],
                linkedIdentityManagementV1: [],
            });

            expect(summary).toBeDefined();
            const accountSelects = (summary!.sqlFingerprints ?? [])
                .filter(fp => fp.verb === 'SELECT' && fp.table === 'Account')
                .reduce((total, fp) => total + fp.count, 0);
            const identitySelects = (summary!.sqlFingerprints ?? [])
                .filter(fp => fp.verb === 'SELECT' && fp.table === 'AccountIdentity')
                .reduce((total, fp) => total + fp.count, 0);

            // Auth reads Account once; the profile snapshot must read Account once (not twice)
            // and AccountIdentity once (not twice), with zero AccountPasswordCredential read when 0 identities.
            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            expect(accountSelects, diag).toBeLessThanOrEqual(2);
            expect(identitySelects, diag).toBe(1);
            expect(summary!.sqlCount, diag).toBeLessThanOrEqual(13);
            expect(summary!.ormCount, diag).toBeLessThanOrEqual(7);
        }, { authentication: 'real' });
    });

    it('captures restricted team policies once per team instead of O(identities x teams)', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Multi Team User' },
        });
        const providers = ['github', 'oidc-a', 'oidc-b'];
        for (const provider of providers) {
            await db.accountIdentity.create({
                data: {
                    accountId: account.id,
                    provider,
                    providerUserId: `sub-${provider}-${randomUUID()}`,
                    providerLogin: `user-${provider}`,
                    profile: {},
                },
            });
        }
        // Create 3 active teams with restricted authenticationPolicy referencing home methods.
        for (let index = 0; index < 3; index++) {
            const team = await db.team.create({
                data: {
                    name: `Restricted Team ${index}`,
                    authenticationPolicy: {
                        v: 1,
                        mode: 'restricted',
                        accepted: [
                            { kind: 'home_method', methodId: 'key_challenge' },
                            { kind: 'home_method', methodId: 'github' },
                        ],
                    },
                },
            });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: account.id, role: 'member', status: 'active' },
            });
        }

        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            expect((await app.inject({ method: 'GET', url: '/v1/account/profile', headers })).statusCode).toBe(200);

            const { result: response, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/account/profile', headers }),
            );
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().linkedIdentityManagementV1).toHaveLength(3);

            expect(summary).toBeDefined();
            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            // With I=3 identities and M=3 teams, O(I*M) ran (I+1)*M = 12 team policy resolutions
            // (36+ extra TeamIdentityConnection / IdentityProviderInstance queries).
            // Capturing each team's policy facts once keeps TeamIdentityConnection queries bounded by M + 1.
            const connectionSelects = (summary!.sqlFingerprints ?? [])
                .filter(fp => fp.verb === 'SELECT' && fp.table === 'TeamIdentityConnection')
                .reduce((total, fp) => total + fp.count, 0);
            const providerSelects = (summary!.sqlFingerprints ?? [])
                .filter(fp => fp.verb === 'SELECT' && fp.table === 'IdentityProviderInstance')
                .reduce((total, fp) => total + fp.count, 0);
            const governanceSelects = (summary!.sqlFingerprints ?? [])
                .filter(fp => fp.verb === 'SELECT' && fp.table === 'HomeGovernancePolicy')
                .reduce((total, fp) => total + fp.count, 0);
            expect(connectionSelects, diag).toBeLessThanOrEqual(4);
            expect(providerSelects, diag).toBeLessThanOrEqual(8);
            expect(governanceSelects, diag).toBeLessThanOrEqual(2);
            expect(summary!.sqlCount, diag).toBeLessThanOrEqual(28);
            expect(summary!.ormCount, diag).toBeLessThanOrEqual(24);
        }, { authentication: 'real' });
    });
});
