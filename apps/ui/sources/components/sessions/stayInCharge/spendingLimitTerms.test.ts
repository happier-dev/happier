import { describe, expect, it } from 'vitest';
import { createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';
import type { UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { StandaloneScheduleSpendingLimitV1Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { WorkSpendingLimitV1Schema, type WorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { t } from '@/text';

import { describeMonthlySpendingLimit, describeMonthlySpendingUsed, describeUndecidedWorkLimit, describeUsedOfLimit, describeWorkSpendingLimit, firstMonthlySpendingLimit, firstWorkSpendingLimit, moveWorkSpendingLimit } from './spendingLimitTerms';

const row = (billingContext: UsageAnalyticsContribution['cost']['billingContext']): UsageAnalyticsContribution => ({
    id: 'row', observedAtMs: 1, sessionId: 'lead', turnId: null, agentId: 'claude', modelId: null, providerSource: 'native', providerAttribution: 'known',
    connectedAccount: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens: createEmptyUsageTokens(),
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none', billingContext },
});
const tokens = (amount: string): WorkSpendingLimitV1 => ({ basis: 'tokens', unit: 'total_tokens', amount, period: { kind: 'job' }, response: 'ask' });

describe('the terms of a spending limit', () => {
    it('begins above what was used, and counts money only where all of it is paid per use', () => {
        const used = { tokens: 8_140_000, money: 2.4 };
        expect(firstWorkSpendingLimit({ ...used, money: null, rows: [row('subscription_included')] })).toEqual(tokens('12000000'));
        expect(firstWorkSpendingLimit({ ...used, rows: [row('api_usage'), row('subscription_included')] })).toEqual(tokens('12000000'));
        expect(firstWorkSpendingLimit({ ...used, rows: [row('api_usage')] })).toMatchObject({ basis: 'money_billed', unit: 'cost_usd', amount: '4' });
        // Nothing used yet still gives a limit the Task accepts.
        expect(WorkSpendingLimitV1Schema.safeParse(firstWorkSpendingLimit({ rows: [], tokens: null, money: null })).success).toBe(true);
    });

    it('moves by round numbers, also from one an agent wrote, and never below one step', () => {
        const move = (limit: WorkSpendingLimitV1, direction: -1 | 1) => moveWorkSpendingLimit(limit, direction)?.amount ?? null;
        expect([move(tokens('12000000'), 1), move(tokens('12000000'), -1)]).toEqual(['13000000', '11000000']);
        expect([move(tokens('12345678'), 1), move(tokens('12345678'), -1)]).toEqual(['13000000', '12000000']);
        expect([move(tokens('900000'), 1), move(tokens('1000000'), -1)]).toEqual(['1000000', '900000']);
        expect(move(tokens('100000'), -1)).toBeNull();
        const value: WorkSpendingLimitV1 = { ...tokens('0'), basis: 'value_at_api_prices', unit: 'cost_usd', amount: '12.5' };
        expect(moveWorkSpendingLimit(value, 1)).toEqual({ ...value, amount: '13' });
        expect(describeWorkSpendingLimit(value)).toBe(t('stayInCharge.limitAtPrices', { amount: '$12.50' }));
    });

    it('begins a schedule with a monthly limit its Home takes, and says it by the month', () => {
        for (const basis of ['tokens', 'money_billed', 'value_at_api_prices'] as const) {
            const limit = firstMonthlySpendingLimit(basis, 60);
            expect(StandaloneScheduleSpendingLimitV1Schema.parse(limit)).toEqual({ ...limit, basis, period: { kind: 'month', timeZoneOffsetMinutes: 60 }, response: 'pause' });
        }
        expect(describeMonthlySpendingLimit(firstMonthlySpendingLimit('money_billed', 0))).toBe(t('stayInCharge.limitMonthlyBilled', { amount: '$5.00' }));
    });

    it('says what a schedule used this month, and never a zero for what is not known', () => {
        const money = firstMonthlySpendingLimit('money_billed', 0);
        const of = (used: string) => t('stayInCharge.usedOf', { used, limit: '$5.00' });
        expect(describeMonthlySpendingUsed(3.2, 'exact', money)).toBe(t('stayInCharge.limitUsed', { amount: of('$3.20') }));
        expect(describeMonthlySpendingUsed(4.999, 'exact', money)).toBe(t('stayInCharge.limitUsed', { amount: of('$4.99') }));
        expect(describeMonthlySpendingUsed(0, 'exact', money)).toBe(t('stayInCharge.limitUsed', { amount: of('$0.00') }));
        expect(describeMonthlySpendingUsed(3.2, 'at_least', money)).toBe(t('stayInCharge.limitUsedAtLeast', { amount: of('$3.20') }));
        for (const bound of ['partial', 'unknown'] as const) {
            expect(describeMonthlySpendingUsed(3.2, bound, money)).toBe(t('stayInCharge.limitUsedPartial', { amount: of('$3.20') }));
        }
        for (const [used, bound] of [[null, 'exact'], [null, 'unknown'], [0, 'at_least'], [0, 'partial'], [0, 'unknown']] as const) {
            expect(describeMonthlySpendingUsed(used, bound, money)).toBe(t('stayInCharge.limitUsedUnknown'));
        }
        const million = firstMonthlySpendingLimit('tokens', 0);
        expect(describeMonthlySpendingUsed(4_999_999, 'exact', million)).toBe(t('stayInCharge.limitUsed', {
            amount: t('stayInCharge.limitUsedTokens', { amount: t('stayInCharge.usedOf', { used: '4.99 million', limit: '5 million' }) }) }));
    });

    it('says what is recorded and what the limit then does not do, and never a zero for what is not known', () => {
        const amount = t('stayInCharge.limitUsedTokens', { amount: t('stayInCharge.usedOf', { used: '14.9 million', limit: '10 million' }) });
        const said = { tell: t('stayInCharge.limitUndecidedTell', { amount }), ask: t('stayInCharge.limitUndecidedAsk', { amount }), pause: t('stayInCharge.limitUndecidedPause', { amount }) };
        for (const response of ['tell', 'ask', 'pause'] as const) {
            const limit: WorkSpendingLimitV1 = { ...tokens('10000000'), response };
            expect(describeUndecidedWorkLimit(14_995_277, limit)).toBe(said[response]);
            for (const used of [null, 0]) expect(describeUndecidedWorkLimit(used, limit)).toBe(t('stayInCharge.limitUndecidedUnknown'));
        }
    });

    it('never says that a job under its limit has reached it', () => {
        expect(describeUsedOfLimit(8_140_000, tokens('12000000'))).toBe(t('stayInCharge.usedOf', { used: '8.1', limit: '12 million' }));
        expect(describeUsedOfLimit(11_990_000, tokens('12000000'))).toBe(t('stayInCharge.usedOf', { used: '11.9', limit: '12 million' }));
    });
});
