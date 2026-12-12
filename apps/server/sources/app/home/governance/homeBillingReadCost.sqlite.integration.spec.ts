import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { encodeKeysetCursorV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readAccountEntitlementPageInTx } from '@/app/plans/accountPlanEntitlement';
import { formatUtcUsagePeriod } from '@/app/plans/hostedUsageBucket';
import { listHomeBillingPeopleInTx, listHomeBillingQueueInTx, previewHomeBillingBulkInTx } from './homeGovernanceService';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-home-billing-cost-', initAuth: true, initEncrypt: true, initFiles: true,
    });
});
afterAll(async () => { if (harness) await harness.close(); });

it('keeps sparse issue queue and near-limit People reads bounded by pages', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const prefix = `billing-cost-${randomUUID()}-`;
    const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, homeRole: 'owner' } });
    const rows = Array.from({ length: 130 }, (_, index) => ({
        id: `${prefix}${String(index).padStart(3, '0')}`,
        publicKey: `pk-${randomUUID()}`,
        plan: [30, 115, 129].includes(index) ? 'pro' : 'plus',
        planSource: [30, 115, 129].includes(index) ? 'polar' : 'manual',
    }));
    await db.account.createMany({ data: rows });
    const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
    const statements: string[] = [];
    onDbClientQuery(client, event => statements.push(event.query));
    await client.$connect();
    try {
        const cursor = encodeKeysetCursorV1({ queryKey: 'home-billing-queue:v1:true', parts: [prefix] });
        const queue = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
            actorAccountId: owner.id, env, now, issuesOnly: true, limit: 2, cursor,
        }));
        expect(queue.status).toBe('ok');
        if (queue.status !== 'ok') throw new Error(queue.code);
        expect(queue.result.items.map(item => item.accountId)).toEqual([rows[30]!.id, rows[115]!.id]);
        const queueStatements = statements.filter(statement => /^\s*(SELECT|WITH)\b/i.test(statement));
        expect(queueStatements.filter(statement => statement.includes('AS "providerValue"'))).toHaveLength(1);
        expect(queueStatements.filter(statement => statement.includes('"HostedUsageBucket"'))).toHaveLength(1);
        const firstRecipients = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
            env, now, afterAccountId: prefix, take: 100,
        }));
        const secondRecipients = await client.$transaction(tx => readAccountEntitlementPageInTx(tx, {
            env, now, afterAccountId: firstRecipients.at(-1)!.accountId, take: 100,
        }));
        expect([firstRecipients.length, secondRecipients.length]).toEqual([100, 31]);

        await db.hostedUsageBucket.createMany({ data: [0, 100, 120].map(index => ({
            ownerKind: 'account', ownerId: rows[index]!.id, period: formatUtcUsagePeriod(now),
            metric: 'hosted_ingress_events', reserved: 4_200, settled: 0,
        })) });

        statements.length = 0;
        const peopleFirst = await client.$transaction(tx => listHomeBillingPeopleInTx(tx, {
            actorAccountId: owner.id, env, now, filter: { planId: 'plus', source: 'manual', nearLimit: true },
            limit: 2,
        }));
        expect(peopleFirst.status).toBe('ok');
        if (peopleFirst.status !== 'ok') throw new Error(peopleFirst.code);
        expect(peopleFirst.result.items.map(item => item.accountId)).toEqual([rows[0]!.id, rows[100]!.id]);
        expect(peopleFirst.result.nextCursor).not.toBeNull();
        const peopleFirstSelects = statements.filter(statement => /^\s*SELECT\b/i.test(statement)).length;
        statements.length = 0;
        const peopleNext = await client.$transaction(tx => listHomeBillingPeopleInTx(tx, {
            actorAccountId: owner.id, env, now, filter: { planId: 'plus', source: 'manual', nearLimit: true },
            limit: 2, cursor: peopleFirst.result.nextCursor,
        }));
        expect(peopleNext.status).toBe('ok');
        if (peopleNext.status !== 'ok') throw new Error(peopleNext.code);
        expect(peopleNext.result.items.map(item => item.accountId)).toEqual([rows[120]!.id]);
        expect(peopleNext.result.nextCursor).toBeNull();
        const peopleNextSelects = statements.filter(statement => /^\s*SELECT\b/i.test(statement)).length;
        // Each People page reads authority, the filtered effective plans, and returned-row details.
        expect([peopleFirstSelects, peopleNextSelects]).toEqual([3, 3]);

        statements.length = 0;
        const preview = await client.$transaction(tx => previewHomeBillingBulkInTx(tx, {
            actorAccountId: owner.id, env, now, filter: { planId: 'plus', source: 'manual', nearLimit: true },
            meter: 'hosted_ingress_events',
        }));
        expect(preview).toEqual({ status: 'ok', result: { matchCount: 3 } });
        expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(2);
        expect(statements.filter(statement => /^\s*SELECT\s+COUNT\(\*\)/i.test(statement))).toHaveLength(1);

        const selectedNear = await client.$transaction(tx => listHomeBillingPeopleInTx(tx, {
            actorAccountId: owner.id, env, now,
            filter: { planId: 'plus', source: 'manual', nearLimit: true, accountIds: [rows[120]!.id] },
            limit: 1,
        }));
        expect(selectedNear.status).toBe('ok');
        if (selectedNear.status !== 'ok') throw new Error(selectedNear.code);
        expect(selectedNear.result.items.map(item => item.accountId)).toEqual([rows[120]!.id]);
        expect(selectedNear.result.nextCursor).toBeNull();
    } finally { await client.$disconnect(); }
});
