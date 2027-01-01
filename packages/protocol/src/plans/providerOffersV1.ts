import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';

/** `GET /v1/provider-offers`: the offers this Account may see, absent (404) where Cloud plans are off. */
export const PROVIDER_OFFERS_PATH = '/v1/provider-offers';

/**
 * `affiliate`: Happier may get a fee. `referral_credit`: the person and Happier both benefit. `promo`: only the
 * person benefits, so it shows whatever the person's referral-link preference says.
 */
export const PROVIDER_OFFER_KINDS_V1 = Object.freeze([
  'affiliate',
  'referral_credit',
  'promo',
] as const);
export const PROVIDER_OFFER_PLATFORM_MODES_V1 = Object.freeze([
  'web',
  'ios',
  'android',
  'desktop',
] as const);
export type ProviderOfferKindV1 = (typeof PROVIDER_OFFER_KINDS_V1)[number];
export type ProviderOfferPlatformModeV1 =
  (typeof PROVIDER_OFFER_PLATFORM_MODES_V1)[number];

/** What a client receives: never the internal note or the deal terms. */
export const PublicProviderOfferV1Schema = lazyZodSchema(() =>
  z.strictObject({
    pluginId: z.string(),
    /** The connected-account descriptor's local id. */
    descriptorId: z.string(),
    kind: z.enum(PROVIDER_OFFER_KINDS_V1),
    url: z.string(),
    userBenefit: z.optional(z.string()),
    validUntil: z.string(),
  }),
);
export type PublicProviderOfferV1 = z.infer<typeof PublicProviderOfferV1Schema>;

export const ProviderOffersQueryV1Schema = lazyZodSchema(() =>
  z.strictObject({
    /** ISO 3166-1 alpha-2; `ZZ` when the client cannot tell, which matches only offers without regions. */
    region: z.string().check(z.regex(/^[A-Z]{2}$/)),
    platformMode: z.enum(PROVIDER_OFFER_PLATFORM_MODES_V1),
  }),
);
export type ProviderOffersQueryV1 = z.infer<typeof ProviderOffersQueryV1Schema>;

export const ProviderOffersResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({
    offers: z.array(PublicProviderOfferV1Schema),
  }),
));
export type ProviderOffersResponseV1 = z.infer<
  typeof ProviderOffersResponseV1Schema
>;
