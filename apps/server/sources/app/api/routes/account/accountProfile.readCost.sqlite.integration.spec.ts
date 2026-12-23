import { randomUUID } from 'node:crypto';
import { TeamMembersPageV1Schema, TeamSeatsV1Schema } from '@happier-dev/protocol/teams';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerTeamBillingRoutes } from '@/app/billing/registerTeamBillingRoutes';
import { createPolarClient } from '@/app/billing/polarClient';
import { registerSupporterRoutes } from '@/app/billing/registerSupporterRoutes';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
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

    it.each(['supporter', 'contributor'] as const)('projects a consented %s ring in the profile statement', async (grant) => {
        harness.resetEnv({
            HAPPIER_FEATURE_SUPPORTER__ENABLED: '1',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Profile ring cost' },
        });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        if (grant === 'contributor') {
            await db.contributorRecord.create({ data: { accountId: account.id, number: 125 } });
        }

        await withAuthenticatedTestApp((app) => {
            registerAccountProfileRoute(app);
            registerSupporterRoutes(app, { billingConfigured: false });
        }, async (app) => {
            const url = '/v1/account/profile';
            const supporterBody = {
                code: 'ac129bc2eeb64dbba91692548b341b6e',
                facts: { number: 42, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null },
            };
            if (grant === 'supporter') {
                const apply = await app.inject({ method: 'PUT', url: '/v1/account/supporter', headers, payload: supporterBody });
                expect(apply.statusCode, apply.body).toBe(200);
            }
            const hidden = await app.inject({ method: 'GET', url, headers });
            expect(hidden.statusCode, hidden.body).toBe(200);
            expect(hidden.json()).not.toHaveProperty('supporterRingVisible');

            const consent = await app.inject({
                method: 'PUT', url: '/v1/account/supporter/ring', headers, payload: { visible: true },
            });
            expect(consent.statusCode, consent.body).toBe(200);
            const { result: visible, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url, headers }),
            );
            expect(visible.statusCode, visible.body).toBe(200);
            expect(visible.json()).toMatchObject({ supporterRingVisible: true });

            if (grant === 'contributor') {
                const code = randomUUID().replaceAll('-', '');
                const facts = { ...supporterBody.facts, number: 44 };
                for (const revokedAt of [null, 2]) {
                    const update = await app.inject({
                        method: 'PUT', url: '/v1/account/supporter', headers, payload: { code, facts: { ...facts, revokedAt } },
                    });
                    expect(update.statusCode, update.body).toBe(200);
                    expect(update.json()).toMatchObject({ record: { revokedAt } });
                }
                const stillVisible = await app.inject({ method: 'GET', url, headers });
                expect(stillVisible.statusCode, stillVisible.body).toBe(200);
                expect(stillVisible.json()).toMatchObject({ supporterRingVisible: true });
            }
            expect(summary).toBeDefined();
            const standaloneGrantSelects = (summary!.sqlFingerprints ?? []).filter(({ verb, table }) =>
                verb === 'SELECT' && (table === 'SupporterRecord' || table === 'ContributorRecord'),
            );
            expect(standaloneGrantSelects).toEqual([]);
        }, { authentication: 'real' });
    });

    it('withdraws a Supporter ring from another Account’s Team roster after signed revocation', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_SUPPORTER__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1' });
        const person = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Wearer' },
        });
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Ring collaborators' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: viewer.id, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: person.id, role: 'member', status: 'active' },
        ] });
        const personToken = await createAccountTokenForTests(person.id, { kind: 'account', authority: 'present_user' });
        const viewerToken = await createAccountTokenForTests(viewer.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${personToken}` };
        const code = 'dc129bc2eeb64dbba91692548b341b6e';
        const facts = { number: 43, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null };

        await withAuthenticatedTestApp((app) => {
            registerSupporterRoutes(app, { billingConfigured: false });
            registerTeamMemberRoutes(app);
        }, async (app) => {
            const readMember = async () => {
                const response = await app.inject({
                    method: 'POST', url: '/v1/teams/members/list', headers: { authorization: `Bearer ${viewerToken}` },
                    payload: { v: 1, teamId: team.id, filter: 'members' },
                });
                expect(response.statusCode, response.body).toBe(200);
                const member = TeamMembersPageV1Schema.parse(response.json()).items.find((row) => row.accountId === person.id);
                expect(member?.account).toMatchObject({ name: 'Wearer' });
                return member!.account;
            };
            const putSupporter = async (revokedAt: number | null) => {
                const response = await app.inject({
                    method: 'PUT', url: '/v1/account/supporter', headers, payload: { code, facts: { ...facts, revokedAt } },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ record: { revokedAt } });
            };
            await putSupporter(null);
            expect(await readMember()).not.toHaveProperty('supporter');
            const consent = await app.inject({
                method: 'PUT', url: '/v1/account/supporter/ring', headers, payload: { visible: true },
            });
            expect(consent.statusCode, consent.body).toBe(200);
            const withRing = await readMember();
            await putSupporter(2);
            expect(await readMember()).not.toHaveProperty('supporter');
            expect(withRing).toMatchObject({ supporter: true });
        }, { authentication: 'real' });
    });

    it.each([true, false])('uses the Home Supporter decision in the signed roster and Seats (enabled=%s)', async (enabled) => {
        harness.resetEnv({
            HAPPIER_FEATURE_SUPPORTER__ENABLED: enabled ? '1' : '0',
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_PLANS__ENABLED: '1',
            POLAR_ACCESS_TOKEN: 'fixture',
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, supporter: null, plans: [{
                    id: 'plus', name: 'Plus', prices: [],
                    limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                        pinnedSessions: null, artifactStorageBytes: null },
                }],
                teams: { freeSeats: 3, limitsFromPlanId: 'plus', polarProductId: '34c6bbff-168b-45a7-a383-d9a54ea1cdad', seatPrices: [] },
            }),
        });
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Pending guest', supporterRing: true } });
        await db.supporterRecord.create({ data: {
            accountId: guest.id, code: randomUUID().replaceAll('-', ''), number: enabled ? 442 : 443,
            kind: 'supporter_once', grantedAt: new Date(),
        } });
        const team = await db.team.create({ data: { name: 'Signed Seats profile' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: guest.id, role: 'guest' },
        ] });
        await db.teamSeatRequest.create({ data: {
            teamId: team.id, accountId: guest.id, requestedRole: 'member',
            historyAccess: 'from_membership', status: 'pending_approval',
        } });
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const polar = createPolarClient({ accessToken: 'fixture', baseUrl: 'https://sandbox-api.polar.sh', webhookSecret: null },
            async () => Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } }));

        await withAuthenticatedTestApp((app) => {
            registerTeamMemberRoutes(app);
            registerTeamBillingRoutes(app, { polar, canVerifyCheckout: false });
        }, async (app) => {
            const post = (url: string, extra?: { filter: 'guests' }) => app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, teamId: team.id, ...extra },
            });
            const roster = await post('/v1/teams/members/list', { filter: 'guests' });
            const seats = await post('/v1/teams/billing/seats');
            expect(roster.statusCode, roster.body).toBe(200);
            expect(seats.statusCode, seats.body).toBe(200);
            const member = TeamMembersPageV1Schema.parse(roster.json()).items.find(row => row.accountId === guest.id);
            const pending = TeamSeatsV1Schema.parse(seats.json()).pendingRequests.find(row => row.accountId === guest.id);
            expect(member?.account).toMatchObject({ name: 'Pending guest' });
            expect(pending?.profile).toMatchObject({ name: 'Pending guest' });
            expect(member?.account.supporter).toBe(enabled ? true : undefined);
            expect(pending?.profile?.supporter).toBe(enabled ? true : undefined);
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
