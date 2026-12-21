import { randomUUID } from 'node:crypto';

import { AccountPlanResponseV1Schema, type AccountPlanResponseV1 } from '@happier-dev/protocol';
import { expect, it } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { hostedVoiceBridgeTestEnv } from '@/app/api/routes/voice/hostedVoiceBridge.testkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';

import { formatUtcUsagePeriod } from './hostedUsageBucket';
import { registerAccountPlanRoute } from './registerAccountPlanRoute';

it('publishes the Home’s available Voice allowance and preserves recorded usage when disabled', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-account-plan-voice-', initAuth: false, initEncrypt: false, initFiles: false,
    });
    try {
        Object.assign(process.env, hostedVoiceBridgeTestEnv, {
            HAPPIER_PLANS__CONFIG: 'cloud',
            HAPPIER_FEATURE_VOICE__ENABLED: 'true',
            POLAR_ACCESS_TOKEN: 'fixture',
            POLAR_WEBHOOK_SECRET: 'fixture',
            HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [{
                minutes: HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.minutes,
                amountMinor: HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.amountMinor,
                currency: HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack.currency,
                polarProductId: randomUUID(),
            }] }),
        });
        const account = await db.account.create({ data: {
            publicKey: randomUUID(), plan: 'plus', planSource: 'manual',
        } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId,
            providerConversationId: randomUUID(), durationSeconds: 30, billedUnits: 11,
            grantedBy: 'subscription', grantPeriodKey: formatUtcUsagePeriod(new Date()),
        } });

        const readPlan = async (enabled: boolean) => {
            process.env.HAPPIER_FEATURE_VOICE__ENABLED = String(enabled);
            let plan: AccountPlanResponseV1 | undefined;
            await withAuthenticatedTestApp(registerAccountPlanRoute, async (app) => {
                const response = await app.inject({ method: 'GET', url: '/v1/account/plan?includeQuota=1',
                    headers: { 'x-test-user-id': account.id } });
                expect(response.statusCode).toBe(200);
                plan = AccountPlanResponseV1Schema.parse(response.json());
            });
            if (!plan) throw new Error('No plan response');
            return plan;
        };

        const available = await readPlan(true);
        const { minutes, amountMinor, currency } = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.voicePack;
        expect(available.offers).toMatchObject({ voicePacks: [{ minutes, amountMinor, currency: currency.toUpperCase() }] });
        const unavailable = await readPlan(false);
        expect(unavailable.offers).toMatchObject({ voicePacks: [] });
        const offer = (plan: typeof available) => plan.offers?.plans.find((item) => item.id === 'plus');
        const meter = (plan: typeof available) => plan.quota?.meters.find((item) => item.metric === 'voice_seconds');
        expect(available.limits.voiceMinutesPerMonth).toBeGreaterThan(0);
        expect(offer(available)?.limits.voiceMinutesPerMonth).toBe(available.limits.voiceMinutesPerMonth);
        expect(meter(available)?.baseLimit).toBeGreaterThan(0);
        expect(unavailable.limits).toMatchObject({ voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 });
        expect(offer(unavailable)?.limits).toMatchObject({ voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 });
        expect(unavailable.offers?.baseLimits).toMatchObject({ voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 });
        expect(meter(unavailable)).toMatchObject({ used: 11, baseLimit: 0, limit: 0, remaining: 0 });

        // Applied voice_seconds grants must be read via readBucketMetersInTx's single UsageGrant.groupBy (0 aggregate calls).
        const now = new Date();
        await db.usageGrant.create({
            data: {
                ownerKind: 'account',
                ownerId: account.id,
                accountId: account.id,
                meter: 'voice_seconds',
                period: formatUtcUsagePeriod(now),
                amount: 120,
                status: 'applied',
                expiresAt: new Date(now.getTime() + 86_400_000),
            },
        });
        let usageGrantAggregates = 0;
        let usageGrantGroupBys = 0;
        const stop = observeSqliteRequests({
            after(request) {
                if (request.model === 'UsageGrant' && request.action === 'aggregate') usageGrantAggregates += 1;
                if (request.model === 'UsageGrant' && request.action === 'groupBy') usageGrantGroupBys += 1;
            },
        });
        try {
            const withGrant = await readPlan(true);
            expect(meter(withGrant)).toMatchObject({
                used: 11,
                granted: 120,
                limit: (meter(available)?.baseLimit ?? 0) + 120,
            });
            expect(usageGrantGroupBys).toBe(1);
            expect(usageGrantAggregates).toBe(0);
        } finally {
            stop();
        }
    } finally {
        await harness.close();
    }
}, 120_000);
