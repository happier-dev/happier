import { randomUUID } from 'node:crypto';

import { HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 } from '@happier-dev/protocol/home/governance';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { encodeKeysetCursorV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { writeProviderPlanCandidatesInTx } from '@/app/billing/providerPlanCandidates';
import { readAccountEntitlementPageInTx } from '@/app/plans/accountPlanEntitlement';
import { formatUtcUsagePeriod } from '@/app/plans/hostedUsageBucket';
import { listHomeBillingPeopleInTx, listHomeBillingQueueInTx, previewHomeBillingBulkInTx } from './homeGovernanceService';
import { resyncHomeBilling } from './resyncHomeBilling';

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
        expect(statements.filter(statement => /^\s*SELECT\b/i.test(statement))).toHaveLength(3);
        expect(statements.filter(statement => /^\s*SELECT\b.*\bUsageGrantBatch\b/i.test(statement))).toHaveLength(1);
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

it('censuses billing evidence once across multiple earlier entitlement pages', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
    const prefix = `billing-lookahead-${randomUUID()}`;
    const owner = await db.account.create({ data: { publicKey: `pk-${prefix}-owner`, homeRole: 'owner' } });
    const entitlementRows = Array.from({ length: 2 * HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 + 1 }, (_, index) => {
        const id = `${prefix}-entitlement-${String(index).padStart(3, '0')}`;
        return { id, publicKey: `pk-${id}`, plan: 'plus', planSource: index === 0 ? 'polar' : 'manual' };
    });
    const pastDueId = `${prefix}-payer`;
    const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
    let evidenceReads = 0;
    onDbClientQuery(client, ({ query }) => { if (/^\s*WITH candidates AS\s*\(/i.test(query)) evidenceReads++; });
    await client.$connect();
    const list = async (includeCounts: boolean) => {
        const outcome = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
            actorAccountId: owner.id, env, now, issuesOnly: true, limit: 1, includeCounts,
        }));
        if (outcome.status !== 'ok') throw new Error(outcome.code);
        return outcome.result;
    };
    try {
        const baseline = (await list(true)).counts!;
        await db.account.createMany({ data: entitlementRows });
        await db.hostedUsageBucket.createMany({ data: entitlementRows.map(({ id }) => ({
            ownerKind: 'account', ownerId: id, period: formatUtcUsagePeriod(now),
            metric: 'hosted_ingress_events', reserved: 4_200, settled: 0,
        })) });
        await db.account.create({ data: { id: pastDueId, publicKey: `pk-${pastDueId}`, plan: 'plus', planSource: 'polar' } });
        await inTx(tx => writeProviderPlanCandidatesInTx(tx, pastDueId, [{
            planId: 'plus', source: 'polar', endsAt: null, renews: true, voiceBillingBlocked: false,
        }], true, { polar: {
            lastVerifiedAt: now.toISOString(), statuses: ['past_due'], livePlanSubscriptionCount: 1,
            pastDue: true, cancelling: false, cancelAt: null,
        }, revenueCat: null }));

        const firstPage = await list(false);
        evidenceReads = 0;
        const counted = await list(true);
        expect(counted).toEqual({ ...firstPage, counts: {
            all: baseline.all + entitlementRows.length + 1,
            resyncable: baseline.resyncable + 2,
            byIssue: {
                ...baseline.byIssue,
                near_limit: baseline.byIssue.near_limit + entitlementRows.length,
                provider_recovery: baseline.byIssue.provider_recovery + 1,
                past_due: baseline.byIssue.past_due + 1,
            },
        } });
        expect(evidenceReads).toBe(1);

        const morePayers = Array.from({ length: HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 + 1 }, (_, index) => {
            const id = `${prefix}-recovery-${String(index).padStart(3, '0')}`;
            return { id, publicKey: `pk-${id}`, plan: 'plus', planSource: 'polar' };
        });
        await db.account.createMany({ data: morePayers });
        const filled = await list(true);
        const sparse = counted.counts!;
        expect(filled).toEqual({ ...firstPage, counts: {
            all: sparse.all + morePayers.length,
            resyncable: sparse.resyncable + morePayers.length,
            byIssue: { ...sparse.byIssue, provider_recovery: sparse.byIssue.provider_recovery + morePayers.length },
        } });
    } finally {
        await client.$disconnect();
        await db.hostedUsageBucket.deleteMany({ where: { ownerKind: 'account', ownerId: { startsWith: prefix } } });
        await db.simpleCache.deleteMany({ where: { key: `billing.provider-plan-candidates.v1:${pastDueId}` } });
        await db.account.deleteMany({ where: { id: { startsWith: prefix } } });
        await db.account.delete({ where: { id: owner.id } });
    }
});

it('fuses page 1 into the single countHomeBillingQueueInTx pass on includeCounts: true with byte-identical results', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    const tag = `f0-queue-fuse-${randomUUID().slice(0, 8)}`;
    const owner = await db.account.create({ data: { publicKey: `pk-${tag}-owner`, homeRole: 'owner' } });
    const healthyPaid = Array.from({ length: 240 }, (_, index) => ({
        id: `${tag}-paid-${String(index).padStart(4, '0')}`,
        publicKey: `pk-${tag}-paid-${index}`,
        plan: 'pro',
        planSource: 'polar',
    }));
    const pastDueTail = [
        { id: 'ff000000-0000-4000-8000-000000000001', publicKey: `pk-${tag}-pd-1`, plan: 'pro', planSource: 'polar' },
        { id: 'ff000000-0000-4000-8000-000000000002', publicKey: `pk-${tag}-pd-2`, plan: 'pro', planSource: 'polar' },
    ];
    const createdAccountIds = [owner.id, ...healthyPaid.map(r => r.id), ...pastDueTail.map(r => r.id)];
    const createdCacheKeys: string[] = [];

    const healthyHealth = {
        lastVerifiedAt: now.toISOString(), statuses: ['active'], livePlanSubscriptionCount: 1,
        pastDue: false, cancelling: false, cancelAt: null,
    };
    const pastDueHealth = {
        lastVerifiedAt: now.toISOString(), statuses: ['past_due'], livePlanSubscriptionCount: 1,
        pastDue: true, cancelling: false, cancelAt: null,
    };

    try {
        for (let i = 0; i < healthyPaid.length; i += 200) {
            await db.account.createMany({ data: healthyPaid.slice(i, i + 200) });
        }
        await db.account.createMany({ data: pastDueTail });
        const cacheRows = [
            ...Array.from({ length: 600 }, (_, i) => ({ key: `unrelated.${tag}.${String(i).padStart(4, '0')}`, value: 'x' })),
            ...healthyPaid.map(row => ({
                key: `billing.provider-plan-candidates.v1:${row.id}`,
                value: JSON.stringify({
                    v: 1, verified: true,
                    candidates: [{ planId: 'pro', source: 'polar', endsAtMs: null, renews: true, voiceBillingBlocked: false }],
                    queue: { polar: healthyHealth, revenueCat: null },
                }),
            })),
        ];
        for (const entry of cacheRows) createdCacheKeys.push(entry.key);
        for (let i = 0; i < cacheRows.length; i += 200) {
            await db.simpleCache.createMany({ data: cacheRows.slice(i, i + 200) });
        }
        await inTx(async tx => {
            for (const row of pastDueTail) {
                createdCacheKeys.push(`billing.provider-plan-candidates.v1:${row.id}`);
                await writeProviderPlanCandidatesInTx(tx, row.id, [{
                    planId: 'pro', source: 'polar', endsAt: null, renews: true, voiceBillingBlocked: false,
                }], true, { polar: pastDueHealth, revenueCat: null });
            }
        });

        const env = { ...process.env, HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        const statements: string[] = [];
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        try {
            // Baseline single pass (includeCounts: false, limit: 2)
            statements.length = 0;
            const page1NoCounts = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
                actorAccountId: owner.id, env, now, issuesOnly: true, limit: 2, includeCounts: false,
            }));
            expect(page1NoCounts.status).toBe('ok');
            if (page1NoCounts.status !== 'ok') throw new Error(page1NoCounts.code);
            const noCountsSelects = statements.filter(s => /^\s*(SELECT|WITH)\b/i.test(s));
            const noCountsEvidence = noCountsSelects.filter(s => s.includes('AS "providerValue"')).length;

            // Fused single pass (includeCounts: true, limit: 2)
            statements.length = 0;
            const page1WithCounts = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
                actorAccountId: owner.id, env, now, issuesOnly: true, limit: 2, includeCounts: true,
            }));
            expect(page1WithCounts.status).toBe('ok');
            if (page1WithCounts.status !== 'ok') throw new Error(page1WithCounts.code);
            const withCountsSelects = statements.filter(s => /^\s*(SELECT|WITH)\b/i.test(s));
            const withCountsEvidence = withCountsSelects.filter(s => s.includes('AS "providerValue"')).length;

            // Byte-identical page 1 items and nextCursor
            expect(page1WithCounts.result.items).toEqual(page1NoCounts.result.items);
            expect(page1WithCounts.result.nextCursor).toBe(page1NoCounts.result.nextCursor);
            expect(page1WithCounts.result.nextCursor).not.toBeNull();

            // Walk remaining pages via cursor and verify counts match full enumeration
            const walked = [...page1WithCounts.result.items];
            let nextCursor = page1WithCounts.result.nextCursor;
            while (nextCursor) {
                const next = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
                    actorAccountId: owner.id, env, now, issuesOnly: true, limit: 2, cursor: nextCursor,
                }));
                expect(next.status).toBe('ok');
                if (next.status !== 'ok') throw new Error(next.code);
                walked.push(...next.result.items);
                nextCursor = next.result.nextCursor;
            }
            expect(page1WithCounts.result.counts?.all).toBe(walked.length);
            expect(walked.map(i => i.accountId)).toEqual(expect.arrayContaining(pastDueTail.map(r => r.id)));

            // Exact limit === totalIssues yields nextCursor: null and identical items + counts
            const exactLimit = await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
                actorAccountId: owner.id, env, now, issuesOnly: true, limit: walked.length, includeCounts: true,
            }));
            expect(exactLimit.status).toBe('ok');
            if (exactLimit.status !== 'ok') throw new Error(exactLimit.code);
            expect(exactLimit.result.items).toEqual(walked);
            expect(exactLimit.result.nextCursor).toBeNull();
            expect(exactLimit.result.counts).toEqual(page1WithCounts.result.counts);

            // Fused pass runs ONCE instead of running page 1 twice:
            // On an un-fused two-pass implementation, withCountsEvidence >= noCountsEvidence + singlePassEvidence (2x).
            // With fusion, withCountsEvidence runs a single pass covering the entire queue.
            statements.length = 0;
            await client.$transaction(tx => listHomeBillingQueueInTx(tx, {
                actorAccountId: owner.id, env, now, issuesOnly: true, limit: 100, includeCounts: false,
            }));
            const singleFullPassSelects = statements.filter(s => /^\s*(SELECT|WITH)\b/i.test(s));
            const singleFullPassEvidence = singleFullPassSelects.filter(s => s.includes('AS "providerValue"')).length;
            console.log('HOME_BILLING_QUEUE_FUSE_COUNTS', JSON.stringify({
                noCountsSelects: noCountsSelects.length,
                noCountsEvidence,
                singleFullPassSelects: singleFullPassSelects.length,
                singleFullPassEvidence,
                withCountsSelects: withCountsSelects.length,
                withCountsEvidence,
            }));
            expect(withCountsEvidence).toBe(singleFullPassEvidence);
            expect(withCountsSelects.length).toBeLessThan(noCountsSelects.length + singleFullPassSelects.length - 1);

            // Verify resyncHomeBilling({ queue: true }) still discovers every resyncable account
            const refreshed: string[] = [];
            vi.stubGlobal('fetch', async (input: string | URL | Request) => {
                const url = new URL(input instanceof Request ? input.url : input);
                const ref = url.searchParams.get('metadata[reference_id]');
                if (ref) refreshed.push(ref);
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            });
            try {
                const resynced = await resyncHomeBilling({
                    actorAccountId: owner.id,
                    env: { ...env, POLAR_ACCESS_TOKEN: 'fixture-token', POLAR_SERVER: 'sandbox' },
                    queue: true,
                });
                expect(resynced.status).toBe('ok');
                expect(refreshed).toEqual(expect.arrayContaining(pastDueTail.map(r => r.id)));
            } finally {
                vi.unstubAllGlobals();
            }
        } finally {
            await client.$disconnect();
        }
    } finally {
        await db.homeAdministrationEvent.deleteMany({ where: { actorAccountId: owner.id } });
        for (let i = 0; i < createdCacheKeys.length; i += 200) {
            await db.simpleCache.deleteMany({ where: { key: { in: createdCacheKeys.slice(i, i + 200) } } });
        }
        for (let i = 0; i < createdAccountIds.length; i += 200) {
            await db.account.deleteMany({ where: { id: { in: createdAccountIds.slice(i, i + 200) } } });
        }
    }
}, 60_000);
