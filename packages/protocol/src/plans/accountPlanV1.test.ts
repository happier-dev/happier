import { describe, expect, it } from 'vitest';

import { AccountPlanResponseV1Schema, PlanPriceV1Schema, PlansConfigV1Schema, SupporterOfferV1Schema } from './accountPlanV1.js';
import { SupporterRecordFactsV1Schema } from './supporterV1.js';

const legacyResponse = {
  plan: null,
  limits: {
    sessionRetentionDays: null,
    subagentRetentionDays: null,
    toolOutputRetentionDays: null,
    pinnedSessions: null,
    artifactStorageBytes: null,
  },
  usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
};

describe('AccountPlanResponseV1Schema', () => {
  it('preserves Discord availability while accepting legacy responses without it', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual(legacyResponse);
    for (const discordAvailable of [false, true]) {
      const response = { ...legacyResponse, discordAvailable };
      expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    }
  });

  it('preserves the Contributor edition and the backward-compatible detached-code facts', () => {
    const response = { ...legacyResponse, supporterKind: 'contributor' };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    const facts = { number: 42, kind: null, grantedAt: 1, recurringActive: false, revokedAt: null };
    expect(SupporterRecordFactsV1Schema.parse(facts)).toEqual(facts);
    expect(SupporterRecordFactsV1Schema.parse({ ...facts, contributor: true })).toEqual({ ...facts, contributor: true });
  });
});

describe('Polar checkout product configuration', () => {
  it('accepts product IDs in server config and strips them from client offers', () => {
    const polarProductId = '897b5f06-d925-45a8-8de7-af2815372d02';
    const price = { interval: 'month', amountMinor: 500, currency: 'usd' };
    const supporter = {
      suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd',
      presets: { monthly: [500], once: [500] },
    };
    const config = PlansConfigV1Schema.parse({
      v: 1, graceDays: 0, teams: null,
      plans: [{ id: 'lite', name: 'Lite', limits: legacyResponse.limits, prices: [{ ...price, polarProductId }] }],
      supporter: { ...supporter, polarProductIds: { once: polarProductId } },
    });
    expect(config.plans[0]?.prices[0]?.polarProductId).toBe(polarProductId);
    expect(config.supporter?.polarProductIds?.once).toBe(polarProductId);
    expect(PlanPriceV1Schema.parse(config.plans[0]?.prices[0])).toEqual(price);
    expect(SupporterOfferV1Schema.parse(config.supporter)).toEqual(supporter);
  });
});
