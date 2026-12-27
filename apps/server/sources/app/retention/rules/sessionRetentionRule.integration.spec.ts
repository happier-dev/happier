import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { activityCache } from '@/app/presence/sessionCache';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const emitUpdate = vi.hoisted(() => vi.fn());
vi.mock('@/app/events/eventRouter', async () => {
    const actual = await vi.importActual<typeof import('@/app/events/eventRouter')>('@/app/events/eventRouter');
    return {
        ...actual,
        eventRouter: {
            ...actual.eventRouter,
            emitUpdate,
            announceSessionInputReplyChange: vi.fn(),
        },
    };
});

describe('sessionRetentionRule', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'retention-session-rule-',
        });
    });

    afterAll(async () => {
        activityCache.shutdown();
        await harness.close();
    });

    beforeEach(async () => {
        emitUpdate.mockReset();
        activityCache.shutdown();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.publicShareAccessLog.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.accountChange.deleteMany(),
            () => db.usageReport.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.simpleCache.deleteMany({ where: { OR: [
                { key: { startsWith: 'retention.session-notice.v1:' } },
                { key: 'retention.scan.v1:sessions' },
            ] } }),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('waits for the Account notice window, then deletes only eligible unpinned Sessions', async () => {
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
            HAPPIER_SERVER_RETENTION__STARTS_AT: '2026-07-01T00:00:00.000Z',
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '30',
        };
        const policy = readRetentionPolicyFromEnv(env);
        const activity = new Date('2026-04-01T00:00:00.000Z');
        await db.account.create({ data: { id: 'owner' } });
        for (const id of ['noticed', 'pinned']) {
            await db.session.create({ data: {
                id, tag: id, accountId: 'owner', metadata: '{}', updatedAt: activity, lastActiveAt: activity,
            } });
        }
        await db.sessionPin.create({ data: { sessionId: 'pinned', accountId: 'owner' } });
        const identity = { mode: 'delete_inactive' as const, startsAt: Date.parse(env.HAPPIER_SERVER_RETENTION__STARTS_AT),
            noticeDays: 30, retentionDays: 30 };
        await recordDeliveredSessionRetentionNotice(identity, 'owner', new Date('2026-07-15T00:00:00.000Z'));
        await runRetentionSweep({ policy, env, now: new Date('2026-08-13T23:59:59.999Z') });
        expect(await db.session.count({ where: { id: { in: ['noticed', 'pinned'] } } })).toBe(2);

        await recordDeliveredSessionRetentionNotice(identity, 'owner', new Date('2026-08-13T23:59:59.999Z'));
        await runRetentionSweep({ policy, env, now: new Date('2026-08-14T00:00:00.000Z') });
        expect(await db.session.findUnique({ where: { id: 'noticed' } })).toBeNull();
        expect(await db.session.findUnique({ where: { id: 'pinned' } })).not.toBeNull();
    });

    it('leaves a 366-day Session during plan grace despite its elapsed Plus notice', async () => {
        const day = 86_400_000;
        const now = new Date('2026-07-11T00:00:00Z');
        const planEndsAt = new Date(now.getTime() - 10 * day);
        const startsAt = now.getTime() - 60 * day;
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true', HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
            HAPPIER_SERVER_RETENTION__STARTS_AT: new Date(startsAt).toISOString(),
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '30',
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, teams: null, supporter: null,
                plans: [{
                    id: 'plus', name: 'Plus',
                    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, pinnedSessions: 500,
                        toolOutputRetentionDays: null, artifactStorageBytes: null },
                    prices: [{ interval: 'month', amountMinor: 699, currency: 'usd' }],
                }],
            }),
        };
        const sweep = (at: Date) => runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, now: at });
        const activity = new Date(now.getTime() - 366 * day);
        await db.account.create({ data: { id: 'owner', plan: 'plus', planEndsAt } });
        await db.session.create({ data: {
            id: 's1', tag: 's1', accountId: 'owner', metadata: '{}', updatedAt: activity, lastActiveAt: activity,
        } });
        const notice = { mode: 'delete_inactive' as const, startsAt, noticeDays: 30, retentionDays: 365 };
        await recordDeliveredSessionRetentionNotice(notice, 'owner', new Date(now.getTime() - 31 * day));
        expect((await sweep(now)).byRule.sessions).toBe(0);
        expect(await db.session.findUnique({ where: { id: 's1' } })).not.toBeNull();

        const graceEndsAt = planEndsAt.getTime() + 90 * day;
        await recordDeliveredSessionRetentionNotice({ ...notice, retentionDays: 60 }, 'owner', new Date(graceEndsAt - 30 * day));
        expect((await sweep(new Date(graceEndsAt + 1))).byRule.sessions).toBe(1);
        expect(await db.session.findUnique({ where: { id: 's1' } })).toBeNull();
    });

    it('checkpoints the last examined candidate when the sweep deadline expires inside a batch', async () => {
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true', HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
            HAPPIER_SERVER_RETENTION__STARTS_AT: '2026-07-01T00:00:00Z',
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '30',
        };
        const policy = readRetentionPolicyFromEnv(env);
        const now = new Date('2026-08-15T00:00:00Z');
        const activity = new Date('2026-04-01T00:00:00Z');
        await db.account.create({ data: { id: 'owner' } });
        await db.session.createMany({ data: ['s1', 's2'].map(id => ({
            id, tag: id, accountId: 'owner', metadata: '{}', updatedAt: activity, lastActiveAt: activity,
        })) });
        await recordDeliveredSessionRetentionNotice({
            mode: 'delete_inactive', startsAt: Date.parse(env.HAPPIER_SERVER_RETENTION__STARTS_AT),
            noticeDays: 30, retentionDays: 30,
        }, 'owner', new Date('2026-07-01T00:00:00Z'));

        let expired = false;
        emitUpdate.mockImplementation(({ payload }) => {
            if (payload.body.t === 'delete-session') expired = true;
        });
        expect((await runRetentionSweep({
            policy, now, readClockMs: () => expired ? policy.sweepTimeBudgetMs! : 0,
        })).details.sessions).toMatchObject({ deleted: 1, candidatesExamined: 1, stopReason: 'time_budget' });
        expect(await db.simpleCache.findUnique({ where: { key: 'retention.scan.v1:sessions' } }))
            .toMatchObject({ value: expect.stringContaining('"legacy":"s1"') });
        expect(await db.session.findUnique({ where: { id: 's2' } })).not.toBeNull();
        expect((await runRetentionSweep({ policy, now })).byRule.sessions).toBe(1);
        expect(await db.session.findUnique({ where: { id: 's2' } })).toBeNull();
    });

    it('restarts the window when the retention policy changes', async () => {
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true', HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
            HAPPIER_SERVER_RETENTION__STARTS_AT: '2026-07-01T00:00:00.000Z',
            HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '30',
        };
        await db.account.create({ data: { id: 'owner' } });
        await db.session.create({ data: {
            id: 's1', tag: 's1', accountId: 'owner', metadata: '{}',
            updatedAt: new Date('2026-04-01T00:00:00.000Z'), lastActiveAt: new Date('2026-04-01T00:00:00.000Z'),
        } });
        const oldIdentity = { mode: 'delete_inactive' as const, startsAt: Date.parse(env.HAPPIER_SERVER_RETENTION__STARTS_AT),
            noticeDays: 30, retentionDays: 60 };
        await recordDeliveredSessionRetentionNotice(oldIdentity, 'owner', new Date('2026-07-01T00:00:00.000Z'));
        const now = new Date('2026-08-14T00:00:00.000Z');
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, now });
        expect(await db.session.findUnique({ where: { id: 's1' } })).not.toBeNull();
        await recordDeliveredSessionRetentionNotice({ ...oldIdentity, retentionDays: 30 }, 'owner', now);
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, now });
        expect(await db.session.findUnique({ where: { id: 's1' } })).not.toBeNull();
    });

    it.each([
        ['unset', undefined],
        ['already reached', '2026-07-01T00:00:00.000Z'],
    ])('does not hard-delete inactive sessions without delivered notice when the start is %s', async (_label, startsAt) => {
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
            HAPPIER_SERVER_RETENTION__STARTS_AT: startsAt,
        };
        const policy = readRetentionPolicyFromEnv(env);
        const now = new Date('2026-07-01T00:00:00.000Z');
        const activity = new Date('2026-04-01T00:00:00.000Z');
        await db.account.create({ data: { id: 'owner' } });
        await db.session.create({
            data: { id: 's1', tag: 's1', accountId: 'owner', metadata: '{}', updatedAt: activity, lastActiveAt: activity },
        });
        await db.session.create({
            data: {
                id: 'retained', tag: 'retained', accountId: 'owner', metadata: '{}',
                currentStorageState: 'machine_only', cloudCopyLeftAt: activity, updatedAt: activity, lastActiveAt: activity,
            },
        });
        await db.sessionMessage.create({
            data: { sessionId: 's1', seq: 1, content: { t: 'plain', v: { role: 'user', text: 'hello' } } },
        });
        if (startsAt) {
            const beforeStart = new Date(now.getTime() - 1);
            await runRetentionSweep({ policy, env, now: beforeStart });
            expect(await db.session.findUnique({ where: { id: 's1' } })).not.toBeNull();
        }
        await runRetentionSweep({ policy, env, now });
        expect(await db.session.findUnique({ where: { id: 's1' } })).not.toBeNull();
        expect(await db.session.findUnique({ where: { id: 'retained' } })).not.toBeNull();
        expect(await db.sessionMessage.count({ where: { sessionId: 's1' } })).toBe(1);
    });

    it.each(['hosted', 'snapshot_complete'] as const)('removes stale %s cloud content and preserves the Session record', async (currentStorageState) => {
        await db.account.createMany({
            data: [
                { id: 'owner' },
                { id: 'u2' },
            ],
        });

        await db.session.create({
            data: {
                id: 's1',
                tag: 'retention-target',
                accountId: 'owner',
                metadata: '{}',
                active: false,
                currentStorageState,
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: 's1',
                seq: 1,
                content: { t: 'plain', v: { role: 'user', text: 'hello' } },
            },
        });
        await db.usageReport.create({
            data: {
                key: 'usage-1',
                accountId: 'owner',
                sessionId: 's1',
                data: {
                    tokens: { total: 3 },
                    cost: { total: 0 },
                },
            },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: 's1',
                createdByAccountId: 'owner',
                accountId: 'u2',
            },
        });
        await db.sessionTurn.create({
            data: { sessionId: 's1', turnId: 'turn', status: 'completed', startedAt: 1n, updatedAt: 2n, terminalAt: 2n },
        });
        await db.publicSessionShare.create({
            data: { sessionId: 's1', createdByUserId: 'owner', tokenHash: new Uint8Array(32), encryptedDataKey: null },
        });

        await db.session.create({ data: {
            id: 'other', tag: 'other', accountId: 'owner', metadata: '{}', currentStorageState: 'hosted', active: true,
        } });
        await db.accountApiToken.create({ data: {
            id: 'embed', accountId: 'owner', displayPrefix: 'fixture', secretDigest: 'fixture', label: 'fixture',
        } });
        for (const sessionId of ['s1', 'other']) {
            const source = {
                sessionId, accountId: 'owner', pluginId: 'test-plugin', contributionId: 'test',
                sourceCustodyKind: 'session', sourceCustodyId: sessionId, custodyKey: 'test-custody',
            };
            await db.sessionSubagentCustody.create({ data: {
                ...source, subagentId: 'subagent', subagentKey: 'subagent', status: 'completed', content: {},
            } });
            await db.sessionSubagentCustodyReceipt.create({ data: {
                ...source, operationId: 'operation', requestDigest: 'fixture', resultSubagentId: 'subagent',
                resultStatus: 'completed', resultRevision: 0, resultUpdatedAt: new Date(0), expiresAt: new Date('2027-03-01'),
            } });
            await db.sessionEmbedDataKeyEnvelope.create({ data: { sessionId, embedTokenId: 'embed', encryptedDataKey: new Uint8Array([1]) } });
        }
        await db.sessionDataKeyEnvelope.create({ data: {
            sessionId: 's1', recipientAccountId: 'owner', encryptedDataKey: new Uint8Array([2]),
        } });

        const { pruneInactiveSessionsOnce } = await import('./sessionRetentionRule');
        const now = new Date('2027-02-02');
        await recordDeliveredSessionRetentionNotice(
            { mode: 'remove_cloud_copy', startsAt: 1, noticeDays: 7, retentionDays: 30 },
            'owner', new Date('2026-01-01T00:00:00.000Z'),
        );
        const result = await pruneInactiveSessionsOnce({
            mode: 'remove_cloud_copy',
            notice: { mode: 'remove_cloud_copy', startsAt: 1, noticeDays: 7, retentionDays: 30 },
            cutoff: new Date('2027-02-01T00:00:00.000Z'),
            batchSize: 10,
            dryRun: false,
            now,
        });

        expect(result.deleted).toBe(1);
        expect(await db.session.findUnique({ where: { id: 's1' } })).toMatchObject({ currentStorageState: 'machine_only', cloudCopyLeftAt: expect.any(Date) });
        expect(await db.sessionMessage.count({ where: { sessionId: 's1' } })).toBe(0);
        expect(await db.sessionTurn.count({ where: { sessionId: 's1' } })).toBe(0);
        expect(await db.sessionGrant.count({ where: { sessionId: 's1' } })).toBe(0);
        expect(await db.publicSessionShare.count({ where: { sessionId: 's1' } })).toBe(0);
        expect(await db.usageReport.count({ where: { sessionId: 's1' } })).toBe(0);
        expect(await db.accountChange.findUnique({
            where: {
                accountId_kind_entityId: {
                    accountId: 'owner',
                    kind: 'session',
                    entityId: 's1',
                },
            },
        })).toBeTruthy();
        expect(await db.accountChange.findUnique({
            where: {
                accountId_kind_entityId: {
                    accountId: 'u2',
                    kind: 'session',
                    entityId: 's1',
                },
            },
        })).toBeTruthy();
        expect.soft(await db.sessionSubagentCustody.findMany({ select: { sessionId: true } })).toEqual([{ sessionId: 'other' }]);
        expect.soft(await db.sessionSubagentCustodyReceipt.findMany({ select: { sessionId: true } })).toEqual([{ sessionId: 'other' }]);
        expect.soft(await db.sessionEmbedDataKeyEnvelope.findMany({ select: { sessionId: true } })).toEqual([{ sessionId: 'other' }]);
        expect(await db.sessionDataKeyEnvelope.findUnique({
            where: { sessionId_recipientAccountId: { sessionId: 's1', recipientAccountId: 'owner' } },
        })).toMatchObject({ encryptedDataKey: new Uint8Array([2]) });
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'owner',
            payload: expect.objectContaining({ body: expect.objectContaining({
                t: 'update-session', id: 's1', currentStorageState: 'machine_only', cloudCopyLeftAt: now.getTime(),
            }) }),
        }));
    });

    it('skips sessions that are currently observed as active by the runtime cache', async () => {
        await db.account.create({
            data: { id: 'owner' },
        });

        await db.session.create({
            data: {
                id: 's1',
                tag: 'retention-active-cache',
                accountId: 'owner',
                metadata: '{}',
                active: false,
                lastActiveAt: new Date('2025-01-01T00:00:00.000Z'),
                updatedAt: new Date('2025-01-01T00:00:00.000Z'),
            },
        });

        activityCache.seedSessionValidity({ sessionId: 's1', userId: 'owner', active: true });

        const { pruneInactiveSessionsOnce } = await import('./sessionRetentionRule');
        const result = await pruneInactiveSessionsOnce({
            mode: 'delete_inactive',
            notice: null,
            cutoff: new Date('2027-02-01T00:00:00.000Z'),
            batchSize: 10,
            dryRun: false,
        });

        expect(result.deleted).toBe(0);
        expect(await db.session.findUnique({ where: { id: 's1' } })).toBeTruthy();
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it('skips sessions that are still marked active even when timestamps are stale', async () => {
        await db.account.create({
            data: { id: 'owner' },
        });

        await db.session.create({
            data: {
                id: 's1',
                tag: 'retention-active-flag',
                accountId: 'owner',
                metadata: '{}',
                active: true,
                lastActiveAt: new Date('2025-01-01T00:00:00.000Z'),
                updatedAt: new Date('2025-01-01T00:00:00.000Z'),
            },
        });

        const { pruneInactiveSessionsOnce } = await import('./sessionRetentionRule');
        const result = await pruneInactiveSessionsOnce({
            mode: 'remove_cloud_copy',
            notice: null,
            cutoff: new Date('2027-02-01T00:00:00.000Z'),
            batchSize: 10,
            dryRun: false,
        });

        expect(result.deleted).toBe(0);
        expect(await db.session.findUnique({ where: { id: 's1' } })).toBeTruthy();
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it('continues after the last examined session so an observed-active row cannot hide later candidates', async () => {
        await db.account.create({ data: { id: 'owner' } });
        for (const id of ['s1', 's2']) {
            await db.session.create({
                data: {
                    id,
                    tag: id,
                    accountId: 'owner',
                    metadata: '{}',
                    active: false,
                    lastActiveAt: new Date('2025-01-01T00:00:00.000Z'),
                    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
                },
            });
        }

        const { runSessionRetentionRule } = await import('./sessionRetentionRule');
        const result = await runSessionRetentionRule({
            mode: 'delete_inactive',
            notice: null,
            cutoff: new Date('2026-01-01T00:00:00.000Z'),
            batchSize: 1,
            dryRun: true,
            afterSessionId: 's1',
            maxDeletesPerRulePerRun: 1,
        });

        expect(result).toEqual({
            deleted: 1,
            candidatesExamined: 1,
            hasMore: true,
            nextSessionId: 's2',
        });
    });
});
