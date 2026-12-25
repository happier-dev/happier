import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
const now = new Date('2026-11-27T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const tier = (id: string, toolOutputRetentionDays: number) => ({
    id, name: id, prices: [],
    limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays, pinnedSessions: null, artifactStorageBytes: null },
});
const env = {
    HAPPIER_SERVER_RETENTION__ENABLED: 'true',
    HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
    HAPPIER_SERVER_RETENTION__STARTS_AT: daysAgo(1).toISOString(),
    HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'remove_cloud_copy',
    HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: 'delete_older_than',
    HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: '7',
    HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE: 'delete_older_than',
    HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: '30',
    HAPPIER_SERVER_RETENTION__BATCH_SIZE: '2',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 90, plans: [tier('entry', 60), tier('plus', 90)],
        teams: { freeSeats: 0, limitsFromPlanId: 'plus', seatPrices: [] }, supporter: null,
    }),
};
const content = { t: 'plain' as const, v: { type: 'tool-result', callId: 'fixture' } };
const bytes = new TextEncoder().encode(JSON.stringify({ t: 'plain', v: 'fixture body' }));

describe('plan retention through the production sweep', () => {
    let close: () => Promise<void>;
    beforeAll(async () => {
        if (postgresUrl) {
            if (process.env.DATABASE_URL !== postgresUrl) throw new Error('Use the disposable PostgreSQL database URL');
            initDbPostgres();
            await db.$connect();
            close = shutdownDbClient;
        } else {
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'plans-retention-', initAuth: false, initFiles: false });
            close = () => harness.close();
        }
    }, 120_000);
    afterAll(async () => { await close?.(); });

    it('keeps an unused Cloud Free Session in its owner\'s list when no session mode is set', async () => {
        const cloudEnv = {
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_SERVER_RETENTION__STARTS_AT: env.HAPPIER_SERVER_RETENTION__STARTS_AT,
        };
        const policy = readRetentionPolicyFromEnv(cloudEnv);
        if (policy.domains.sessions.mode === 'keep_forever') throw new Error('Cloud must limit unused Sessions');
        const { mode, inactivityDays } = policy.domains.sessions;
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const metadata = JSON.stringify({ path: '/work/app', machineId: randomUUID(), claudeSessionId: 'fixture-claude' });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata, encryptionMode: 'plain', currentStorageState: 'hosted',
            lastActiveAt: daysAgo(100), updatedAt: daysAgo(100),
        } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content } });
        await recordDeliveredSessionRetentionNotice({
            mode, startsAt: policy.startsAt!, noticeDays: policy.noticeDays!, retentionDays: inactivityDays,
        }, account.id, daysAgo(31));

        await runRetentionSweep({ policy, env: cloudEnv, now });

        expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const retained = { id: session.id, currentStorageState: 'machine_only', cloudCopyLeftAt: now.getTime() };
            const list = await app.inject({ url: '/v2/sessions', headers });
            expect(list.json().sessions).toContainEqual(expect.objectContaining(retained));
            const detail = await app.inject({ url: `/v2/sessions/${session.id}`, headers });
            // The metadata names the computer and the Agent's own conversation: the App opens the Session from there.
            expect(detail.json()).toMatchObject({ session: { ...retained, metadata } });
        });
    });

    it('expires Cloud Free tool output only after the rollout start and the Account notice window', async () => {
        const cloudEnv = {
            ...env,
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: '7',
        };
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
        } });
        const [expired, kept] = await Promise.all([35, 29].map((age, index) => db.sessionMessage.create({ data: {
            sessionId: session.id, seq: index + 1, content, createdAt: daysAgo(age), toolOutputBytes: bytes,
        } })));
        const readExpiry = (id: string) => db.sessionMessage.findUniqueOrThrow({ where: { id }, select: { toolOutputExpiredAfterDays: true } });
        const policy = readRetentionPolicyFromEnv(cloudEnv);
        const sweep = (at: Date) => runRetentionSweep({ policy, env: cloudEnv, now: at });

        await sweep(daysAgo(2));
        expect(await readExpiry(expired!.id)).toEqual({ toolOutputExpiredAfterDays: null });
        await recordDeliveredSessionRetentionNotice({
            mode: 'remove_cloud_copy', startsAt: policy.startsAt!, noticeDays: 30, retentionDays: 60,
        }, account.id, daysAgo(29));
        await sweep(now);
        expect(await readExpiry(expired!.id)).toEqual({ toolOutputExpiredAfterDays: null });
        await sweep(daysAgo(-1));
        expect(await readExpiry(expired!.id)).toEqual({ toolOutputExpiredAfterDays: 30 });
        expect(await readExpiry(kept!.id)).toEqual({ toolOutputExpiredAfterDays: null });
    });

    it('prunes Cloud Free sidechains only after each Account notice window', async () => {
        const cloudEnv = { ...env, HAPPIER_PLANS__CONFIG: 'cloud' };
        const policy = readRetentionPolicyFromEnv(cloudEnv);
        const rows: string[] = [];
        for (const noticeAge of [null, 29, 30]) {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const session = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
            } });
            const message = await db.sessionMessage.create({ data: {
                sessionId: session.id, seq: 1, sidechainId: 'notice-fixture', content, createdAt: daysAgo(10),
            } });
            if (noticeAge !== null) await recordDeliveredSessionRetentionNotice({
                mode: 'remove_cloud_copy', startsAt: policy.startsAt!, noticeDays: 30, retentionDays: 60,
            }, account.id, daysAgo(noticeAge));
            rows.push(message.id);
        }
        const remaining = () => db.sessionMessage.findMany({ where: { id: { in: rows } }, select: { id: true } });
        const sweep = (at: Date) => runRetentionSweep({ policy, env: cloudEnv, now: at });

        await sweep(daysAgo(2));
        expect(await remaining()).toHaveLength(3);
        await sweep(now);
        expect((await remaining()).map(row => row.id).sort()).toEqual(rows.slice(0, 2).sort());
        await sweep(daysAgo(-1));
        expect(await remaining()).toEqual([{ id: rows[0] }]);
        await db.sessionMessage.delete({ where: { id: rows[0] } });
    });

    it('keeps pinned main history, prunes its sidechain and expires each tier independently', async () => {
        const team = await db.team.create({ data: { name: randomUUID(), paidSeats: 2 } });
        const rows = [];
        for (const [plan, period] of [[null, 30], ['entry', 60], ['plus', 90], ['team', 90]] as const) {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: plan === 'team' ? null : plan } });
            if (plan === 'team') await db.teamMembership.create({ data: { accountId: account.id, teamId: team.id, role: 'member' } });
            const session = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
                lastActiveAt: daysAgo(100), updatedAt: daysAgo(100),
            } });
            await db.sessionPin.create({ data: { accountId: account.id, sessionId: session.id } });
            const [expired, kept] = await Promise.all([period + 1, period].map((age, index) => db.sessionMessage.create({ data: {
                sessionId: session.id, seq: index + 1, content, createdAt: daysAgo(age), toolOutputBytes: bytes,
            } })));
            rows.push({ account, session, period, expired, kept });
        }
        const free = rows[0]!;
        const sidechain = await db.sessionMessage.create({ data: {
            sessionId: free.session.id, seq: 3, sidechainId: 'fixture-chain', content, createdAt: daysAgo(8),
        } });
        const unpinned = await db.session.create({ data: {
            accountId: free.account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            currentStorageState: 'hosted', lastActiveAt: daysAgo(100), updatedAt: daysAgo(100),
        } });
        await db.sessionMessage.create({ data: { sessionId: unpinned.id, seq: 1, content } });
        await recordDeliveredSessionRetentionNotice({
            mode: 'remove_cloud_copy', startsAt: new Date(env.HAPPIER_SERVER_RETENTION__STARTS_AT).getTime(),
            noticeDays: 30, retentionDays: 60,
        }, free.account.id, daysAgo(31));

        const previewEnv = { ...env, HAPPIER_SERVER_RETENTION__DRY_RUN: 'true' };
        const preview = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(previewEnv), env: previewEnv, now });
        expect(preview.byRule).toMatchObject({ sessions: 1, sessionSidechainMessages: 1, toolOutputs: 4 });
        expect(await db.session.findUniqueOrThrow({ where: { id: unpinned.id } })).toMatchObject({
            currentStorageState: 'hosted', cloudCopyLeftAt: null,
        });
        expect(await db.sessionMessage.count({ where: { sessionId: unpinned.id } })).toBe(1);
        expect(await db.sessionMessage.findUnique({ where: { id: sidechain.id } })).not.toBeNull();
        expect(await db.sessionMessage.count({ where: { id: { in: rows.map(row => row.expired.id) }, toolOutputExpiredAfterDays: null } })).toBe(4);
        const swept = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, now });
        expect(swept.byRule).toMatchObject({ sessions: 1, sessionSidechainMessages: 1, toolOutputs: 4 });
        expect(await db.session.findUniqueOrThrow({ where: { id: unpinned.id } })).toMatchObject({
            currentStorageState: 'machine_only', cloudCopyLeftAt: now,
        });
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const headers = { 'x-test-user-id': free.account.id };
            const retained = { id: unpinned.id, currentStorageState: 'machine_only', cloudCopyLeftAt: now.getTime() };
            const list = await app.inject({ url: '/v2/sessions', headers });
            expect(list.statusCode).toBe(200);
            expect(list.json().sessions).toContainEqual(expect.objectContaining(retained));
            const detail = await app.inject({ url: `/v2/sessions/${unpinned.id}`, headers });
            expect(detail.statusCode).toBe(200);
            expect(detail.json()).toMatchObject({ session: retained });
        });
        expect(await db.sessionMessage.count({ where: { sessionId: unpinned.id } })).toBe(0);
        expect(await db.sessionMessage.findUnique({ where: { id: sidechain.id } })).toBeNull();
        for (const { session, expired, kept, period } of rows) {
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ currentStorageState: 'hosted' });
            expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({
                content, toolOutputBytes: null, toolOutputExpiredAfterDays: period,
            });
            expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: kept.id } })).toMatchObject({
                toolOutputBytes: bytes, toolOutputExpiredAfterDays: null,
            });
        }
    });

    it('preserves paid Team tool output if the configured Team tier no longer exists', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: randomUUID(), paidSeats: 2 } });
        await db.teamMembership.create({ data: { accountId: account.id, teamId: team.id, role: 'member' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
        } });
        const message = await db.sessionMessage.create({ data: {
            sessionId: session.id, seq: 1, content, createdAt: daysAgo(45), toolOutputBytes: bytes,
        } });
        const invalidEnv = { ...env, HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 90, plans: [tier('entry', 60), tier('plus', 90)],
            teams: { freeSeats: 0, limitsFromPlanId: 'missing', seatPrices: [] }, supporter: null,
        }) };
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(invalidEnv), env: invalidEnv, now });
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({
            toolOutputBytes: bytes, toolOutputExpiredAfterDays: null,
        });
    });

    it('keeps Cloud Plus tool output through the 30-day cutoff', async () => {
        const cloudEnv = {
            ...env,
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: '7',
        };
        const policy = readRetentionPolicyFromEnv(cloudEnv);
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'plus' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
        } });
        const [expired, kept] = await Promise.all([31, 30].map((age, index) => db.sessionMessage.create({ data: {
            sessionId: session.id, seq: index + 1, content, createdAt: daysAgo(age), toolOutputBytes: bytes,
        } })));
        await recordDeliveredSessionRetentionNotice({
            mode: 'remove_cloud_copy', startsAt: policy.startsAt!, noticeDays: 30, retentionDays: 365,
        }, account.id, daysAgo(31));

        await runRetentionSweep({ policy, env: cloudEnv, now });

        expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: kept!.id } })).toMatchObject({
            toolOutputBytes: bytes, toolOutputExpiredAfterDays: null,
        });
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: expired!.id } })).toMatchObject({
            content, toolOutputBytes: null, toolOutputExpiredAfterDays: 30,
        });
    });
});
