import { eventRouter } from '@/app/events/eventRouter';
import { publishTeamCredentialUsageChangedInTx } from '@/app/usage/teamCredentialUsageInvalidation';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    TeamCredentialUsageLimitListOutputV1Schema,
    TeamCredentialUsageQueryResultV1Schema,
} from '@happier-dev/protocol/teams';
import { registerTeamCredentialResourceRoutes } from './registerTeamCredentialResourceRoutes';
import { evaluateTeamCredentialUsageAdmissionLimitsInTx } from './teamCredentialUsageLimits';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { recordTeamCredentialDirectDeliveryActivityInTx } from './resourceActivity';

describe('Team and Home subjects through the credential usage HTTP query', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'usage-subjects-', initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        app = createAuthenticatedTestApp();
        registerTeamCredentialResourceRoutes(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    async function fixture(includeUnpricedTeamUsage = true) {
        const admin = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'admin' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const teams = await Promise.all([0, 1].map(() => db.team.create({ data: { name: randomUUID() } })));
        await db.teamMembership.createMany({ data: teams.flatMap(team => [
            { teamId: team.id, accountId: member.id, role: 'admin' },
            { teamId: team.id, accountId: admin.id, role: 'member' },
        ]) });
        const resources = [];
        const startMs = Date.now();
        for (const [index, team] of [teams[0]!, teams[0]!, teams[1]!].entries()) {
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: member.id, displayName: randomUUID(),
                disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}',
                allMembersDeliveryMode: 'brokered',
            } });
            resources.push(resource);
            if (includeUnpricedTeamUsage) await db.usageEvent.create({ data: { accountId: member.id, agentId: 'codex',
                observedAt: new Date(startMs), source: 'codex_app_server', scope: 'turn_delta',
                totalTokens: index + 1, teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: member.id, credentialDeliveryMode: 'brokered' } });
        }
        // Personal usage must never enter Team-credential aggregates.
        await db.usageEvent.create({ data: { accountId: member.id, agentId: 'codex', observedAt: new Date(startMs),
            source: 'codex_app_server', scope: 'turn_delta', totalTokens: 100 } });
        return { admin, member, outsider, teams, resources, startMs, endMs: startMs };
    }

    async function query(accountId: string, payload: object) {
        return await app.inject({ method: 'POST', url: '/v1/teams/credential-resources/usage/query',
            headers: { 'x-test-user-id': accountId }, payload });
    }

    it('aggregates exactly the selected Team while preserving the existing resource query', async () => {
        const f = await fixture();
        const range = { startMs: f.startMs, endMs: f.endMs };
        const schemaRuns = vi.spyOn(TeamCredentialUsageQueryResultV1Schema._zod, 'run');
        const response = await (async () => {
            try {
                const result = await query(f.member.id, { subject: { kind: 'team', teamId: f.teams[0]!.id }, ...range });
                expect(schemaRuns).toHaveBeenCalledTimes(1);
                return result;
            } finally { schemaRuns.mockRestore(); }
        })();
        expect(response.statusCode).toBe(200);
        const result = TeamCredentialUsageQueryResultV1Schema.parse(response.json());
        expect(result.totals.tokens.total).toBe(3);
        expect(result.limits).toEqual([]);
        const resource = await query(f.member.id, { resourceId: f.resources[0]!.id, ...range });
        expect(resource.statusCode).toBe(200);
        expect(TeamCredentialUsageQueryResultV1Schema.parse(resource.json()).totals.tokens.total).toBe(1);
        expect((await query(f.outsider.id, { subject: { kind: 'team', teamId: f.teams[0]!.id }, ...range })).statusCode).toBe(404);
        // Home administration does not confer the Team's credential-management capability.
        expect((await query(f.admin.id, { subject: { kind: 'team', teamId: f.teams[0]!.id }, ...range })).statusCode).toBe(404);
    });

    it.each([
        { name: 'a billed BigQuery amount', costs: [0.18310546875], display: '0.18310546' },
        { name: 'a total just below the maximum', costs: [0.1, 0.19999999999999998], display: '0.29999999' },
    ])('projects $name through the public Team limit and Usage readers', async ({ costs, display }) => {
        const f = await fixture(false);
        const resource = f.resources[0]!;
        const periodStart = new Date(f.startMs);
        periodStart.setUTCDate(1);
        periodStart.setUTCHours(0, 0, 0, 0);
        const limit = await db.teamCredentialUsageLimit.create({ data: {
            resourceId: resource.id, subjectKind: 'each_member', subjectId: '', period: 'month',
            metric: 'cost_usd', maximum: '0.3', createdAt: periodStart,
        } });
        await db.usageEvent.createMany({ data: costs.map(reportedCostUsd => ({
            accountId: f.member.id, agentId: 'codex', observedAt: new Date(f.startMs),
            source: 'runtime', scope: 'turn_delta', reportedCostUsd, currency: 'USD',
            teamCredentialResourceId: resource.id, teamCredentialActorAccountId: f.member.id,
            credentialDeliveryMode: 'brokered',
        })) });

        const expectPublicWindow = async (path: 'fallback' | 'cached') => {
            const listed = await app.inject({
                method: 'POST', url: '/v1/teams/credential-resources/limits/list',
                headers: { 'x-test-user-id': f.member.id }, payload: { resourceId: resource.id },
            });
            expect.soft(listed.statusCode, path + ' list ' + listed.body).toBe(200);
            if (listed.statusCode === 200) {
                const parsed = TeamCredentialUsageLimitListOutputV1Schema.parse(listed.json());
                expect.soft(parsed.limits.find(row => row.id === limit.id)?.currentWindow.recorded, path + ' list').toBe(display);
            }
            const usage = await query(f.member.id, { resourceId: resource.id, startMs: f.startMs, endMs: f.endMs });
            expect.soft(usage.statusCode, path + ' Usage ' + (usage.statusCode === 200 ? '' : usage.body)).toBe(200);
            if (usage.statusCode === 200) {
                const parsed = TeamCredentialUsageQueryResultV1Schema.parse(usage.json());
                expect.soft(parsed.limits.find(row => row.id === limit.id)?.currentWindow.recorded, path + ' Usage').toBe(display);
            }
        };
        await expectPublicWindow('fallback');
        await expect(inTx(tx => evaluateTeamCredentialUsageAdmissionLimitsInTx(tx, {
            resourceId: resource.id, actorAccountId: f.member.id, now: new Date(f.startMs),
        }))).resolves.toMatchObject({ ok: true, applied: [expect.objectContaining({ limitId: limit.id })] });
        await expectPublicWindow('cached');
    });

    it("stops showing limits and usage to a provider who left the Team, and still lets them withdraw", async () => {
        const f = await fixture();
        const [resource] = f.resources;
        const membership = { teamId_accountId: { teamId: f.teams[0]!.id, accountId: f.member.id } };
        await db.teamMembership.update({ where: membership, data: { role: 'member' } });
        const read = async () => {
            const responses = [
                await query(f.member.id, { resourceId: resource!.id, startMs: f.startMs, endMs: f.endMs }),
                await app.inject({ method: 'POST', url: '/v1/teams/credential-resources/limits/list',
                    headers: { 'x-test-user-id': f.member.id }, payload: { resourceId: resource!.id } }),
            ];
            return responses.map(response => ({ status: response.statusCode, error: response.json().error }));
        };
        expect(await read()).toEqual([{ status: 200 }, { status: 200 }]);
        await db.teamMembership.delete({ where: membership });
        const hidden = { status: 404, error: 'not_found_or_not_visible' };
        expect(await read()).toEqual([hidden, hidden]);
        const withdrawn = await app.inject({ method: 'POST', url: '/v1/teams/credential-resources/delete',
            headers: { 'x-test-user-id': f.member.id }, payload: { resourceId: resource!.id, expectedRevision: resource!.revision } });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    });

    it('returns a seated-role refusal for a paid guest with an explicit credential grant', async () => {
        const f = await fixture();
        const membership = await db.teamMembership.findFirstOrThrow({ where: { teamId: f.teams[0]!.id, accountId: f.member.id } });
        await db.teamCredentialMemberGrant.create({ data: { resourceId: f.resources[0]!.id,
            teamMembershipId: membership.id, deliveryMode: 'brokered' } });
        await db.teamMembership.update({ where: { id: membership.id }, data: { role: 'guest' } });
        const payload = { resourceId: f.resources[0]!.id, startMs: f.startMs, endMs: f.endMs };
        expect((await query(f.member.id, payload)).statusCode).toBe(200);
        await db.team.update({ where: { id: f.teams[0]!.id }, data: { paidSeats: 1 } });
        const refused = await query(f.member.id, payload);
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: 'team_seat_required' });
    });

    it('admits Home administrators, forbids visible Home members, and hides Home usage from inactive or absent Accounts', async () => {
        const f = await fixture();
        const payload = { subject: { kind: 'home' }, startMs: f.startMs, endMs: f.endMs };
        const response = await query(f.admin.id, payload);
        expect(response.statusCode).toBe(200);
        // Include every Home credential row at this instant, even if fixtures share a timestamp.
        const total = await db.usageEvent.aggregate({ where: { teamCredentialResourceId: { not: null },
            observedAt: new Date(f.startMs) }, _sum: { totalTokens: true } });
        expect(TeamCredentialUsageQueryResultV1Schema.parse(response.json()).totals.tokens.total).toBe(total._sum.totalTokens);
        const denied = await query(f.member.id, payload);
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ error: 'forbidden' });
        await db.account.update({ where: { id: f.admin.id }, data: { status: 'suspended' } });
        for (const accountId of [f.admin.id, randomUUID()]) {
            const hidden = await query(accountId, payload);
            expect(hidden.statusCode).toBe(404);
            expect(hidden.json()).toEqual({ error: 'not_found_or_not_visible' });
        }
    });

    it('wakes only the personal share audience', async () => {
        const f = await fixture(false);
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: null, custodianAccountId: f.member.id, displayName: 'Personal offer',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}',
            accountGrants: { create: [{ accountId: f.outsider.id, deliveryMode: 'brokered' }] },
        } });
        const emit = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            await inTx(tx => publishTeamCredentialUsageChangedInTx(tx, { resourceId: resource.id, actorAccountId: f.outsider.id }));
            expect(emit.mock.calls.map(([event]) => event.userId).sort()).toEqual([f.member.id, f.outsider.id].sort());
        } finally { emit.mockRestore(); }
    });

    it('counts personal credential usage in Home totals and shows identifying rows only to the share audience', async () => {
        const f = await fixture(false);
        const recipient = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'admin' } });
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: null, custodianAccountId: f.member.id, displayName: 'Personal offer',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}',
            accountGrants: { create: [{ accountId: recipient.id, deliveryMode: 'brokered' }] },
        } });
        await db.usageEvent.createMany({ data: [
            { accountId: f.member.id, teamCredentialActorAccountId: f.member.id,
                teamCredentialResourceId: f.resources[0]!.id, totalTokens: 7 },
            { accountId: f.member.id, teamCredentialActorAccountId: recipient.id,
                teamCredentialResourceId: resource.id, totalTokens: 13 },
        ].map(row => ({ ...row, agentId: 'codex', observedAt: new Date(f.startMs),
            source: 'codex_app_server', scope: 'turn_delta', credentialDeliveryMode: 'brokered' })) });
        const payload = { subject: { kind: 'home' }, startMs: f.startMs, endMs: f.endMs, breakdown: 'member' };
        const response = await query(f.admin.id, payload);
        expect(response.statusCode, response.body).toBe(200);
        const redacted = TeamCredentialUsageQueryResultV1Schema.parse(response.json());
        expect(redacted.totals.tokens.total).toBeGreaterThanOrEqual(20);
        expect(redacted.breakdown?.map(row => row.key)).toContain(f.member.id);
        expect(redacted.breakdown?.map(row => row.key)).not.toContain(recipient.id);
        const shared = await query(recipient.id, payload);
        expect(shared.statusCode, shared.body).toBe(200);
        expect(TeamCredentialUsageQueryResultV1Schema.parse(shared.json()).breakdown?.map(row => row.key)).toContain(recipient.id);
    });

    it('preserves measured token totals for Home usage with unreported raw totals', async () => {
        const f = await fixture();
        await db.account.update({ where: { id: f.admin.id }, data: { homeRole: 'owner' } });
        await db.usageEvent.create({ data: {
            accountId: f.member.id, agentId: 'codex', observedAt: new Date(1),
            source: 'codex_app_server', scope: 'turn_delta', inputTokens: 7, outputTokens: 3,
            teamCredentialResourceId: f.resources[0]!.id, teamCredentialActorAccountId: f.member.id,
            credentialDeliveryMode: 'brokered',
        } });
        const response = await query(f.admin.id, {
            subject: { kind: 'home' }, startMs: 1, endMs: 1, breakdown: 'member',
        });
        expect(response.statusCode).toBe(200);
        const result = TeamCredentialUsageQueryResultV1Schema.parse(response.json());
        const tokens = { total: null, measured: { total: 10, fromParts: true } };
        expect(result.totals.tokens).toMatchObject(tokens);
        expect(result.series[0]?.totals.tokens).toMatchObject(tokens);
        expect(result.breakdown?.[0]?.totals.tokens).toMatchObject(tokens);
    });

    it('keeps coverage complete for disabled Direct grants until a delivery has been recorded', async () => {
        const f = await fixture(false);
        const resource = f.resources[0]!;
        const teamId = resource.teamId;
        if (teamId === null) throw new Error('Expected a Team credential fixture');
        const membership = await db.teamMembership.findFirstOrThrow({ where: { teamId, accountId: f.member.id } });
        const group = await db.teamGroup.create({ data: { teamId, name: 'Direct recipients' } });
        const direct = await db.teamCredentialResource.create({ data: {
            teamId, custodianAccountId: f.member.id, displayName: 'Disabled Direct credential',
            enabled: false, disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: '{}', allMembersDeliveryMode: 'direct',
            groupGrants: { create: { teamGroupId: group.id, deliveryMode: 'direct' } },
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: 'direct' } },
        } });
        await db.usageEvent.createMany({ data: [resource, direct].map(({ id }) => ({
            accountId: f.member.id, agentId: 'codex', observedAt: new Date(f.startMs),
            source: 'codex_app_server', scope: 'turn_delta', totalTokens: 10, reportedCostUsd: 0.25,
            teamCredentialResourceId: id, teamCredentialActorAccountId: f.member.id, credentialDeliveryMode: 'brokered',
        })) });

        const expectCoverage = async (afterDelivery: boolean) => {
            for (const [accountId, subject] of [
                [f.admin.id, { subject: { kind: 'home' } }],
                [f.member.id, { subject: { kind: 'team', teamId } }],
                [f.member.id, { resourceId: direct.id }],
            ] as const) {
                const response = await query(accountId, { ...subject, startMs: f.startMs, endMs: f.endMs });
                expect(response.statusCode, response.body).toBe(200);
                const result = TeamCredentialUsageQueryResultV1Schema.parse(response.json());
                expect.soft(result.coverage, JSON.stringify(subject)).toMatchObject({
                    directRecordedUseOnly: afterDelivery,
                    requestCountCoverage: afterDelivery ? 'brokered_only' : 'complete',
                    tokenCoverage: afterDelivery ? 'partial' : 'complete',
                    costCoverage: afterDelivery ? 'partial' : 'complete',
                });
            }
        };
        await expectCoverage(false);
        await inTx(tx => recordTeamCredentialDirectDeliveryActivityInTx(tx, {
            teamId, resourceId: direct.id, recipientAccountId: f.member.id, subjectDisplayName: plainPrivateLabel('Recipient'),
        }));
        await expectCoverage(true);
    });

    it('qualifies a restricted Team once before disclosing its aggregate', async () => {
        const f = await fixture();
        await db.team.update({ where: { id: f.teams[0]!.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        const result = await query(f.member.id, { subject: { kind: 'team', teamId: f.teams[0]!.id },
            startMs: f.startMs, endMs: f.endMs });
        expect(result.statusCode).toBe(403);
        expect(result.json()).toMatchObject({ error: 'team_authentication_required' });
    });

    it('keeps deleted Team usage in Home breakdowns and deleted personal usage in totals only', async () => {
        const f = await fixture();
        const teamResource = f.resources[0]!;
        const personal = await db.teamCredentialResource.create({ data: {
            teamId: null, custodianAccountId: f.member.id, displayName: 'Personal offer',
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', sourceBindingJson: '{}',
            accountGrants: { create: [{ accountId: f.admin.id, deliveryMode: 'brokered' }] },
        } });
        await db.usageEvent.create({ data: {
            accountId: f.admin.id, teamCredentialActorAccountId: f.admin.id,
            teamCredentialResourceId: personal.id, totalTokens: 13, agentId: 'codex',
            observedAt: new Date(f.startMs), source: 'codex_app_server', scope: 'turn_delta',
            credentialDeliveryMode: 'brokered',
        } });
        const range = { startMs: f.startMs, endMs: f.endMs };
        const home = async () => {
            const response = await query(f.admin.id, { ...range, subject: { kind: 'home' }, breakdown: 'member' });
            expect(response.statusCode, response.body).toBe(200);
            return TeamCredentialUsageQueryResultV1Schema.parse(response.json());
        };
        const before = await home();
        expect(before.breakdown).toContainEqual(expect.objectContaining({ key: f.admin.id }));
        for (const resource of [teamResource, personal]) {
            const deleted = await app.inject({ method: 'POST', url: '/v1/teams/credential-resources/delete',
                headers: { 'x-test-user-id': f.member.id },
                payload: { resourceId: resource.id, expectedRevision: resource.revision } });
            expect(deleted.statusCode, deleted.body).toBe(200);
        }
        const team = await query(f.member.id, { ...range, subject: { kind: 'team', teamId: teamResource.teamId } });
        expect(team.statusCode).toBe(200);
        expect(TeamCredentialUsageQueryResultV1Schema.parse(team.json()).totals.tokens.total).toBe(3);
        const after = await home();
        expect(after.totals).toEqual(before.totals);
        expect(after.breakdown).toContainEqual(before.breakdown?.find(row => row.key === f.member.id));
        expect(after.breakdown).not.toContainEqual(expect.objectContaining({ key: f.admin.id }));
    });

    it('rejects ambiguous subjects instead of widening a resource query', async () => {
        const f = await fixture();
        expect((await query(f.admin.id, { resourceId: f.resources[0]!.id, subject: { kind: 'home' },
            startMs: f.startMs, endMs: f.endMs })).statusCode).toBe(400);
    });

    it('binds a breakdown cursor to its aggregate subject', async () => {
        const f = await fixture();
        await db.usageEvent.createMany({ data: Array.from({ length: 51 }, (_, index) => ({
            accountId: f.member.id, agentId: 'codex', modelId: `subject-model-${index}`,
            observedAt: new Date(f.startMs), source: 'codex_app_server', scope: 'turn_delta',
            totalTokens: 1, teamCredentialResourceId: f.resources[0]!.id,
            teamCredentialActorAccountId: f.member.id, credentialDeliveryMode: 'brokered',
        })) });
        const range = { startMs: f.startMs, endMs: f.endMs, breakdown: 'model' };
        const first = await query(f.member.id, { subject: { kind: 'team', teamId: f.teams[0]!.id }, ...range });
        expect(first.statusCode).toBe(200);
        const { nextCursor } = TeamCredentialUsageQueryResultV1Schema.parse(first.json());
        expect(nextCursor).not.toBeNull();
        const replay = await query(f.admin.id, { subject: { kind: 'home' }, cursor: nextCursor, ...range });
        expect(replay.statusCode).toBe(400);
        expect(replay.json()).toMatchObject({ error: 'invalid_resource_input' });
    });
});
