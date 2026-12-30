import { randomUUID, createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ACCOUNT_PLAN_CHANGE_ENTITY_ID } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { homeGovernanceRoutes } from './homeGovernanceRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'home-reset-token-',
    initAuth: false, initEncrypt: false, initFiles: false }); }, 120_000);
afterAll(async () => { await harness.close(); });

it('issues one Account-bound reset token to an owner, stores only its hash, and audits without plaintext', async () => {
    harness.resetEnv();
    process.env.HANDY_MASTER_SECRET = 'reset-token-test-secret';
    process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
    const owner = await db.account.create({ data: { publicKey: `reset-owner-${randomUUID()}`, homeRole: 'owner' } });
    const member = await db.account.create({ data: { publicKey: `reset-member-${randomUUID()}`, homeRole: 'member' } });
    const target = await db.account.create({ data: { publicKey: `reset-target-${randomUUID()}` } });
    const unrelated = await db.account.create({ data: { publicKey: `reset-other-${randomUUID()}` } });
    const readPlanChange = (accountId: string) => db.accountChange.findFirst({
        where: { accountId, kind: 'account', entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID }, select: { cursor: true },
    });
    await withAuthenticatedTestApp(app => {
        homeGovernanceRoutes(app);
        registerAccountPlanRoute(app);
    }, async app => {
        const payload = { accountId: target.id, meter: 'hosted_ingress_events', amount: 120, reason: 'One-time reset' };
        const issue = (actorId: string, key = 'initial-gift') => app.inject({ method: 'POST', url: '/v1/home/billing/reset/token/issue',
            headers: { 'x-test-user-id': actorId }, payload: { ...payload, key } });
        const empty = await app.inject({ method: 'POST', url: '/v1/home/billing/reset/token/issue',
            headers: { 'x-test-user-id': owner.id } });
        expect(empty.statusCode).toBe(400);
        expect(empty.json()).toEqual({ error: 'invalid_home_input' });
        const denied = await issue(member.id);
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ error: 'home_governance_forbidden' });
        expect(await db.usageGrant.count()).toBe(0);
        const before = Date.now();
        const response = await issue(owner.id);
        const after = Date.now();
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        const body = response.json() as { token: string; grantId: string; claimExpiresAt: number };
        expect(body.claimExpiresAt).toBeGreaterThanOrEqual(before + 90 * 86_400_000);
        expect(body.claimExpiresAt).toBeLessThanOrEqual(after + 90 * 86_400_000);
        const issuedChange = await readPlanChange(target.id);
        const replay = await issue(owner.id);
        expect(replay.statusCode).toBe(200);
        expect(replay.json()).toEqual(body);
        expect(await db.usageGrant.count({ where: { accountId: target.id } })).toBe(1);
        expect(await readPlanChange(target.id)).toEqual(issuedChange);
        expect(issuedChange).not.toBeNull();
        const grant = await db.usageGrant.findUniqueOrThrow({ where: { id: body.grantId } });
        expect(grant).toMatchObject({ accountId: target.id, ownerId: target.id, ownerKind: 'account',
            status: 'unredeemed', meter: 'hosted_ingress_events', amount: 120,
            tokenHash: createHash('sha256').update(body.token).digest('hex') });
        expect(grant.expiresAt?.getTime()).toBe(body.claimExpiresAt);
        const audit = await db.homeAdministrationEvent.findMany({ where: { action: 'billing.reset.token.issue' } });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ actorAccountId: owner.id, targetId: target.id,
            summary: { grantId: body.grantId, meter: 'hosted_ingress_events', amount: 120, reason: 'One-time reset' } });
        expect(JSON.stringify(grant) + JSON.stringify(audit)).not.toContain(body.token);
        const team = await db.team.create({ data: { name: 'Paid Team', paidSeats: 2 } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: target.id, role: 'member' } });
        const redeem = (accountId: string) => app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
            headers: { 'x-test-user-id': accountId }, payload: { grantId: body.grantId } });
        expect((await redeem(unrelated.id)).statusCode).toBe(404);
        const person = await app.inject({ method: 'POST', url: '/v1/home/billing/people/get',
            headers: { 'x-test-user-id': owner.id }, payload: { accountId: target.id } });
        expect(person.statusCode).toBe(200);
        expect.soft(person.json().quota.resets).toEqual([]);
        const refused = await redeem(target.id);
        expect.soft(refused.statusCode).toBe(409);
        expect.soft(refused.json()).toEqual({ error: 'reset_meter_team_paid' });
        expect.soft(await readPlanChange(target.id)).toEqual(issuedChange);
        expect.soft(await db.usageGrant.findUniqueOrThrow({ where: { id: body.grantId },
            select: { status: true, expiresAt: true } })).toEqual({
            status: 'unredeemed', expiresAt: new Date(body.claimExpiresAt),
        });
        expect(await db.usageGrant.count({ where: { teamId: team.id } })).toBe(0);
        await db.teamMembership.delete({ where: { id: membership.id } });
        const receipt = await redeem(target.id);
        expect(receipt.statusCode).toBe(200);
        const redeemedChange = await readPlanChange(target.id);
        expect(redeemedChange?.cursor).toBeGreaterThan(issuedChange?.cursor ?? 0);

        const redeemed = await db.usageGrant.findUniqueOrThrow({ where: { id: body.grantId },
            select: { redeemedAt: true } });
        const issueAfterRedemption = await issue(owner.id);
        expect(issueAfterRedemption.statusCode).toBe(200);
        expect(issueAfterRedemption.json()).toEqual({
            grantId: body.grantId, status: 'redeemed', redeemedAt: redeemed.redeemedAt?.getTime(),
        });
        expect(await db.usageGrant.count({ where: { accountId: target.id } })).toBe(1);
        expect(await db.homeAdministrationEvent.count({ where: { action: 'billing.reset.token.issue', targetId: target.id } })).toBe(1);
        expect(await readPlanChange(target.id)).toEqual(redeemedChange);
        await db.teamMembership.create({ data: { teamId: team.id, accountId: target.id, role: 'member' } });
        const { quota, ...settled } = receipt.json();
        expect(quota.meters).toContainEqual(expect.objectContaining({ metric: 'hosted_ingress_events', granted: 120 }));
        const { quota: currentQuota, ...replayed } = (await redeem(target.id)).json();
        expect(replayed).toEqual(settled);
        expect(currentQuota.meters).toContainEqual(expect.objectContaining({ metric: 'hosted_ingress_events', ownerKind: 'team' }));
        expect(await readPlanChange(target.id)).toEqual(redeemedChange);
        expect(await readPlanChange(unrelated.id)).toBeNull();
        expect(await db.usageGrant.findUniqueOrThrow({ where: { id: body.grantId } })).toMatchObject({
            status: 'redeemed', ownerKind: 'account', ownerId: target.id, teamId: null,
        });
        const withoutNote = await app.inject({ method: 'POST', url: '/v1/home/billing/reset/token/issue',
            headers: { 'x-test-user-id': owner.id },
            payload: { accountId: target.id, meter: 'voice_seconds', amount: 60, key: 'another-gift' },
        });
        expect(withoutNote.statusCode).toBe(200);
        expect(await db.homeAdministrationEvent.count({ where: { action: 'billing.reset.token.issue', targetId: target.id } })).toBe(2);
        const voiceGrantId = withoutNote.json().grantId;
        expect(voiceGrantId).not.toBe(body.grantId);
        const personalVoice = await app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1',
            headers: { 'x-test-user-id': target.id } });
        expect(personalVoice.json().quota.resets).toMatchObject([{ grantId: voiceGrantId, meter: 'voice_seconds' }]);
        const voice = await app.inject({ method: 'POST', url: '/v1/account/plan/resets/redeem',
            headers: { 'x-test-user-id': target.id }, payload: { grantId: voiceGrantId } });
        expect(voice.statusCode).toBe(200);
        expect(voice.json().quota.meters).toContainEqual(expect.objectContaining({ metric: 'voice_seconds', granted: 60 }));
        delete process.env.HAPPIER_PLANS__CONFIG;
        const disabled = await issue(owner.id);
        expect(disabled.statusCode).toBe(404);
        expect(disabled.json()).toEqual({ error: 'home_plans_unavailable' });
    });
});
