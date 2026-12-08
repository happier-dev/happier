import { describe, expect, it } from 'vitest';

import type { PublicProviderOfferV1 } from '@happier-dev/protocol/plans/providerOffersV1';

import { partitionFundingOffers, resolveSignupLink } from './signupLink';

const offer = (
  kind: PublicProviderOfferV1['kind'],
  userBenefit?: string,
): PublicProviderOfferV1 => ({
  pluginId: 'happier.machine.railway',
  descriptorId: 'railway',
  kind,
  url: `https://railway.com/?ref=${kind}`,
  ...(userBenefit ? { userBenefit } : {}),
  validUntil: '2027-11-30T00:00:00.000Z',
});
const signupUrl = 'https://railway.com/';

describe('resolveSignupLink', () => {
  it('discloses a referral credit, shows its benefit and keeps the plain page', () => {
    expect(
      resolveSignupLink({
        offer: offer('referral_credit', 'Get $20 of Railway credit'),
        signupUrl,
        showReferralLinks: true,
        platformMode: 'web',
      }),
    ).toEqual({
      kind: 'referral',
      url: 'https://railway.com/?ref=referral_credit',
      plainUrl: signupUrl,
      benefit: 'Get $20 of Railway credit',
    });
  });

  it('gives an affiliate link no benefit line', () => {
    expect(
      resolveSignupLink({
        offer: offer('affiliate', 'ignored'),
        signupUrl,
        showReferralLinks: true,
        platformMode: 'web',
      }),
    ).toMatchObject({ kind: 'referral', benefit: null });
  });

  it('opens the plugin sign-up page when referral links are off, and still shows a promo', () => {
    expect(
      resolveSignupLink({
        offer: offer('referral_credit', 'Get $20'),
        signupUrl,
        showReferralLinks: false,
        platformMode: 'web',
      }),
    ).toEqual({ kind: 'plain', url: signupUrl });
    expect(
      resolveSignupLink({
        offer: offer('promo', 'Get $250 of credit'),
        signupUrl,
        showReferralLinks: false,
        platformMode: 'web',
      }),
    ).toEqual({
      kind: 'promo',
      url: 'https://railway.com/?ref=promo',
      benefit: 'Get $250 of credit',
    });
  });

  it('shows no amount on iOS: the referral keeps its link, a promo falls back to the plain page', () => {
    expect(
      resolveSignupLink({
        offer: offer('referral_credit', 'Get $20'),
        signupUrl,
        showReferralLinks: true,
        platformMode: 'ios',
      }),
    ).toMatchObject({ kind: 'referral', benefit: null });
    expect(
      resolveSignupLink({
        offer: offer('promo', 'Get $250'),
        signupUrl,
        showReferralLinks: true,
        platformMode: 'ios',
      }),
    ).toEqual({ kind: 'plain', url: signupUrl });
  });

  it('shows nothing for a service without a sign-up page or offer', () => {
    expect(
      resolveSignupLink({
        offer: null,
        signupUrl: null,
        showReferralLinks: true,
        platformMode: 'web',
      }),
    ).toBeNull();
  });
});

describe('partitionFundingOffers', () => {
  it('lists referral links apart from promos, and no promos on iOS', () => {
    const all = [
      offer('referral_credit'),
      offer('promo', 'x'),
      offer('affiliate'),
    ];
    expect(partitionFundingOffers(all, 'web')).toEqual({
      referral: [all[0], all[2]],
      promos: [all[1]],
    });
    expect(partitionFundingOffers(all, 'ios').promos).toEqual([]);
  });
});
