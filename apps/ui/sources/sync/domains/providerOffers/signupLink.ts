import type { PluginConnectedAccountAuthenticationV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type {
  ProviderOfferPlatformModeV1,
  PublicProviderOfferV1,
} from '@happier-dev/protocol/plans/providerOffersV1';

/**
 * What a service's "Create an account" link is, decided once for the Connect sheet and Plans › How
 * Happier is funded (C3, lab arConnect / arFunding).
 *
 * - `referral`: an affiliate or referral-credit link, only while the person shows referral links. It
 *   carries the disclosure, and the plain sign-up page as "Open without referral" when the plugin has one.
 * - `promo`: helps only the person, so it shows whatever the referral preference says.
 * - `plain`: the plugin's own sign-up page.
 *
 * iOS shows no amounts (App Review): a referral credit keeps its link and disclosure without the
 * benefit line, and a promo, which is only its benefit, does not show.
 */
export type SignupLink =
  | Readonly<{
      kind: 'referral';
      url: string;
      plainUrl: string | null;
      benefit: string | null;
    }>
  | Readonly<{ kind: 'promo'; url: string; benefit: string | null }>
  | Readonly<{ kind: 'plain'; url: string }>;

export function resolveSignupLink(
  input: Readonly<{
    offer: PublicProviderOfferV1 | null;
    signupUrl: string | null;
    showReferralLinks: boolean;
    platformMode: ProviderOfferPlatformModeV1;
  }>,
): SignupLink | null {
  const { offer } = input;
  const amounts = input.platformMode !== 'ios';
  if (offer?.kind === 'promo' && amounts)
    return {
      kind: 'promo',
      url: offer.url,
      benefit: offer.userBenefit ?? null,
    };
  if (offer && offer.kind !== 'promo' && input.showReferralLinks) {
    return {
      kind: 'referral',
      url: offer.url,
      plainUrl: input.signupUrl,
      benefit:
        offer.kind === 'referral_credit' && amounts
          ? (offer.userBenefit ?? null)
          : null,
    };
  }
  return input.signupUrl ? { kind: 'plain', url: input.signupUrl } : null;
}

/** The plugin's own sign-up page: the first method that declares one. */
export function readServiceSignupUrl(authentication: Pick<PluginConnectedAccountAuthenticationV2, 'modes'> | null): string | null {
    for (const mode of authentication?.modes ?? []) {
        const signupUrl = 'setup' in mode ? mode.setup?.signupUrl : undefined;
        if (signupUrl) return signupUrl;
    }
    return null;
}

/** The offer for one service descriptor, if this Account has one. */
export function findServiceOffer(
  offers: readonly PublicProviderOfferV1[],
  service: Readonly<{ pluginId: string; localId: string }>,
): PublicProviderOfferV1 | null {
  return (
    offers.find(
      (offer) =>
        offer.pluginId === service.pluginId &&
        offer.descriptorId === service.localId,
    ) ?? null
  );
}

/** Plans › How Happier is funded: services with a referral link, and the offers that only help the person. */
export function partitionFundingOffers(
  offers: readonly PublicProviderOfferV1[],
  platformMode: ProviderOfferPlatformModeV1,
): Readonly<{
  referral: readonly PublicProviderOfferV1[];
  promos: readonly PublicProviderOfferV1[];
}> {
  return {
    referral: offers.filter((offer) => offer.kind !== 'promo'),
    promos:
      platformMode === 'ios'
        ? []
        : offers.filter((offer) => offer.kind === 'promo'),
  };
}
