import { randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { readEffectiveAccountPlanPageInTx } from '@/app/plans/accountEntitlementSql';
import { admitHostedIngressEventInTx } from '@/app/plans/accountPlanEntitlement';
import { readAccountQuotaSnapshotInTx } from '@/app/plans/planQuotaSnapshot';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { checkArtifactStorageBudgetInTx, readArtifactStorageUsageInTx, readStorageInventoryInTx } from './artifactStorageService';
import { createArtifact } from './artifactWriteService';

describe('paid Team Artifact storage', () => {
    let close: () => Promise<void>;
    beforeAll(async () => {
        const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (postgresUrl) {
            if (postgresUrl !== process.env.DATABASE_URL) throw new Error('Use the disposable PostgreSQL database URL');
            initDbPostgres();
            await db.$connect();
            close = shutdownDbClient;
        } else {
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'team-artifact-budget-', initAuth: false, initFiles: false });
            close = () => harness.close();
        }
    });
    afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });

    it('shares billed bytes across Team members and leaves an individual on their per-Account budget', async () => {
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
            v: 1, graceDays: 90,
            plans: [{ id: 'plus', name: 'Plus', prices: [], limits: {
                sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: 90,
                pinnedSessions: null, artifactStorageBytes: 10,
            } }],
            teams: { freeSeats: 0, limitsFromPlanId: 'plus', seatPrices: [] },
            supporter: null,
        }));
        const [owner, member, individual, guest, otherPayer] = await Promise.all([null, null, 'plus', null, null].map(plan =>
            db.account.create({ data: { publicKey: randomUUID(), plan } })));
        const team = await db.team.create({ data: { name: randomUUID(), paidSeats: 2 } });
        const otherTeam = await db.team.create({ data: { name: randomUUID(), paidSeats: 3 } });
        await db.teamMembership.createMany({ data: [
            { accountId: owner!.id, teamId: team.id, role: 'owner' },
            { accountId: member!.id, teamId: team.id, role: 'member' },
            { accountId: guest!.id, teamId: team.id, role: 'guest' },
            { accountId: otherPayer!.id, teamId: team.id, role: 'member' },
            { accountId: otherPayer!.id, teamId: otherTeam.id, role: 'owner' },
        ] });
        await db.artifact.createMany({ data: [owner!, guest!, otherPayer!].map(({ id: accountId }) => ({
            id: randomUUID(), accountId, header: new Uint8Array(4), body: new Uint8Array(8),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: new Uint8Array(1),
        })) });
        for (const publisher of [member!, guest!, otherPayer!]) await db.communityIndexListing.create({ data: {
            slug: randomUUID(), kind: 'skill', publisherAccountId: publisher.id, publisherByline: 'Member',
            title: 'Published skill', summary: '', markdownDescription: '', galleryKeys: [], tags: [], license: 'MIT',
            versions: { create: { version: '1.0.0', payloadBytes: new Uint8Array(3), byteSize: 3n } },
        } });
        const { usage, inventory } = await inTx(async tx => ({
            usage: await readArtifactStorageUsageInTx(tx, member!.id),
            inventory: await readStorageInventoryInTx(tx, member!.id, {}),
        }));
        expect(usage).toMatchObject({ limitBytes: 20, usedBytes: 15 });
        expect(inventory).toMatchObject({ artifactLimitBytes: usage.limitBytes, artifactBilledBytes: usage.usedBytes,
            totalBytes: 0, page: { items: [] } });
        expect(await inTx(tx => readArtifactStorageUsageInTx(tx, individual!.id)))
            .toMatchObject({ limitBytes: 10, usedBytes: 0 });
        expect(await inTx(tx => readArtifactStorageUsageInTx(tx, otherPayer!.id)))
            .toMatchObject({ limitBytes: 30, usedBytes: 15 });
        const project = (nextBodyBytes: number) => inTx(tx => checkArtifactStorageBudgetInTx(tx, {
            accountId: member!.id, freshCreate: true, nextKind: null, nextHeaderBytes: 0, nextBodyBytes,
        }));
        expect(await project(5)).toBeNull();
        expect(await project(6)).toMatchObject({ error: 'quota_exceeded', budget: 'account', limitBytes: 20, usedBytes: 21 });
    });

    it('uses the same personal and Team budgets in grace as after grace, without moving the paid usage', async () => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
        vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1000');
        vi.stubEnv('HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX', '2');
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
            v: 1, graceDays: 90,
            plans: [{ id: 'plus', name: 'Plus', prices: [], limits: {
                sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: 90,
                pinnedSessions: null, artifactStorageBytes: 1000, hostedIngressEventsPerMonth: 5,
            } }],
            teams: { freeSeats: 0, limitsFromPlanId: 'plus', seatPrices: [] },
            supporter: null,
        }));
        const [owner, member] = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const team = await db.team.create({ data: { name: randomUUID(), paidSeats: 2 } });
        const teamOwner = { kind: 'team', teamId: team.id } as const;
        await db.teamMembership.createMany({ data: [
            { accountId: owner!.id, teamId: team.id, role: 'owner' },
            { accountId: member!.id, teamId: team.id, role: 'member' },
        ] });
        const authentication = createPresentUserSessionAccessAuthentication();
        const bytes = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
        const doc = (length: number) => ({
            header: bytes({ title: 'Document' }), body: bytes({ body: 'a'.repeat(length) }),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        const seed = async (length: number, teamDocument = false) => {
            const content = doc(length);
            const artifact = await db.artifact.create({ data: { id: randomUUID(), ...content,
                ...(teamDocument ? { ownerTeamId: team.id, teamEncryptionMode: 'plain' } : { accountId: owner!.id }),
            } });
            return { id: artifact.id, bytes: content.header.byteLength + content.body.byteLength };
        };
        const individualDocument = await seed(1250);
        const teamDocument = await seed(80, true);
        const env = process.env;
        const now = new Date();
        const admit = (accountId: string, requestedEvents: number) =>
            inTx(tx => admitHostedIngressEventInTx(tx, { accountId, requestedEvents, env, now }));
        const meter = (accountId: string) => inTx(async tx => {
            const view = await readAccountQuotaSnapshotInTx(tx, { accountId, env, now });
            return view?.meters.find(row => row.metric === 'hosted_ingress_events');
        });
        const near = () => inTx(async tx => {
            const view = await readEffectiveAccountPlanPageInTx(tx, {
                env, now, accountIds: [owner!.id, member!.id], nearLimit: true, take: 2,
            });
            return view.ok ? view.rows.map(row => row.accountId) : view;
        });
        const write = (teamDocument = false) => createArtifact({
            actorUserId: teamDocument ? owner!.id : member!.id,
            artifactId: randomUUID(), ...doc(730), authentication,
            ...(teamDocument && { owner: teamOwner }),
        });
        const memberStorage = () => inTx(tx => readStorageInventoryInTx(tx, member!.id, {}));
        const teamStorage = () => inTx(tx => readArtifactStorageUsageInTx(tx, teamOwner));

        expect(await admit(owner!.id, 4)).toMatchObject({ ok: true });
        expect(await admit(member!.id, 6)).toMatchObject({ ok: true });
        expect(await meter(member!.id)).toMatchObject({ limit: 10, used: 10 });
        expect(await near()).toEqual([owner!.id, member!.id].sort());
        expect(await memberStorage()).toMatchObject({
            artifactLimitBytes: 2000, artifactBilledBytes: individualDocument.bytes + teamDocument.bytes,
        });
        expect(await write()).toMatchObject({ ok: false, error: 'quota_exceeded', limitBytes: 2000 });

        const setPlanEnd = (daysAgo: number) => db.team.update({
            where: { id: team.id }, data: { planEndsAt: new Date(now.getTime() - daysAgo * 86_400_000) },
        });
        await setPlanEnd(1);
        expect.soft(await memberStorage()).toMatchObject({ artifactLimitBytes: 1000, artifactBilledBytes: 0 });
        expect.soft(await teamStorage()).toMatchObject({ limitBytes: 1000, usedBytes: teamDocument.bytes });
        expect.soft(await write()).toMatchObject({ ok: true });
        expect.soft(await write(true)).toMatchObject({ ok: true });
        expect.soft(await admit(owner!.id, 2)).toMatchObject({ ok: true });
        expect.soft(await admit(member!.id, 1)).toMatchObject({ ok: true });
        expect.soft(await admit(owner!.id, 1)).toMatchObject({ ok: false, limit: 2, current: 2 });
        expect.soft(await meter(owner!.id)).toMatchObject({ limit: 2, used: 2 });
        expect.soft(await meter(member!.id)).toMatchObject({ limit: 2, used: 1 });
        expect.soft(await near()).toEqual([owner!.id]);
        const graceMemberStorage = await memberStorage();
        const graceTeamStorage = await teamStorage();

        await setPlanEnd(91);
        expect(await memberStorage()).toMatchObject({
            artifactLimitBytes: graceMemberStorage.artifactLimitBytes, artifactBilledBytes: graceMemberStorage.artifactBilledBytes,
        });
        expect(await teamStorage()).toMatchObject({ limitBytes: graceTeamStorage.limitBytes, usedBytes: graceTeamStorage.usedBytes });
        expect(await write()).toMatchObject({ ok: false, error: 'quota_exceeded', limitBytes: 1000 });
        expect(await write(true)).toMatchObject({ ok: false, error: 'quota_exceeded', limitBytes: 1000 });
        expect(await meter(member!.id)).toMatchObject({ limit: 2, used: 1 });
        expect(await admit(member!.id, 1)).toMatchObject({ ok: true });
        expect(await near()).toEqual([owner!.id, member!.id].sort());
        expect(await db.artifact.count({ where: { id: { in: [individualDocument.id, teamDocument.id] } } })).toBe(2);
        expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: team.id } })).toMatchObject({ settled: 10 });
    });
});
