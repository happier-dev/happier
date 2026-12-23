import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { shouldEnableSupporterRingForPurchase } from './supporterPerks';

const account = (plan: AccountPlanResponseV1['plan'], supporting = false): AccountPlanResponseV1 => ({
    plan,
    limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: 30, pinnedSessions: 50, artifactStorageBytes: null },
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: supporting, since: null, number: supporting ? 7 : null, recurringSince: null },
    supporterRing: false,
});
const plus = { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: 1, renews: true, graceEndsAt: null, overdue: false } as const;

describe('shouldEnableSupporterRingForPurchase', () => {
    it('turns the ring on for a purchase that starts the perks, including after a refunded plan', () => {
        expect(shouldEnableSupporterRingForPurchase(account(null))).toBe(true);
        expect(shouldEnableSupporterRingForPurchase(account({ ...plus, renews: false, graceEndsAt: 2 }))).toBe(true);
    });

    it('keeps the person’s own ring setting while they hold a plan or the perks', () => {
        expect(shouldEnableSupporterRingForPurchase(account(plus))).toBe(false);
        expect(shouldEnableSupporterRingForPurchase(account({ ...plus, renews: false, graceEndsAt: 2 }, true))).toBe(false);
    });
});
