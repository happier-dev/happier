import { describe, expect, it } from 'vitest';

import { AccountPlanResponseV1Schema, PlanPriceV1Schema, PlansConfigV1Schema, SupporterOfferV1Schema } from './accountPlanV1.js';
import { AccountSupporterPutRequestV1Schema, SupporterLookupResponseV1Schema, SupporterRecordFactsV1Schema } from './supporterV1.js';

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
  it('accepts an optional positive integer next supporter number', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual(legacyResponse);
    const response = { ...legacyResponse, nextSupporterNumber: 3 };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    for (const nextSupporterNumber of [0, -1, 1.5]) {
      expect(AccountPlanResponseV1Schema.safeParse({ ...legacyResponse, nextSupporterNumber }).success).toBe(false);
    }
  });

  it('preserves Discord availability while accepting legacy responses without it', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual(legacyResponse);
    for (const discordAvailable of [false, true]) {
      const response = { ...legacyResponse, discordAvailable };
      expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    }
  });

  it('accepts older responses and requires a boolean for each Wallet provider when advertised', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual(legacyResponse);
    const response = { ...legacyResponse, walletAvailable: { apple: true, google: false } };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    expect(AccountPlanResponseV1Schema.safeParse({ ...response, walletAvailable: { apple: true } }).success).toBe(false);
  });

  it('preserves an independent Contributor pass and accepts legacy detached-code facts', () => {
    const response = { ...legacyResponse, supporterKind: null, contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' } };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    expect(AccountPlanResponseV1Schema.parse({ ...legacyResponse, supporterKind: 'contributor' }).supporterKind).toBeNull();
    const facts = { number: 42, kind: null, grantedAt: 1, recurringActive: false, revokedAt: null };
    expect(SupporterRecordFactsV1Schema.parse(facts)).toEqual(facts);
    expect(SupporterRecordFactsV1Schema.parse({ ...facts, contributor: true })).toEqual({ ...facts, contributor: true });
  });

  it('carries a numbered Contributor pass from lookup into the self-hosted import request', () => {
    const code = 'a'.repeat(32);
    const pending = { number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null };
    const contributor = { number: 7, since: '2026-11-29T00:00:00.000Z' };
    for (const value of [contributor, null]) {
      const facts = { ...pending, contributor: value };
      expect(SupporterLookupResponseV1Schema.parse(facts)).toEqual(facts);
      expect(AccountSupporterPutRequestV1Schema.parse({ code, facts })).toEqual({ code, facts });
    }
    expect(SupporterLookupResponseV1Schema.safeParse({ ...pending, contributor: { ...contributor, number: 0 } }).success).toBe(false);
    expect(SupporterLookupResponseV1Schema.safeParse({ ...pending, contributor: { ...contributor, since: 'yesterday' } }).success).toBe(false);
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
