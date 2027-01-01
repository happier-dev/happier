import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { hostedVoiceBalanceSchema, hostedVoicePackOfferSchema, voicePackExpirySchema } from '../voice/hostedVoice.js';
import { HostedTermsAcceptanceSchema } from '../auth/hostedTermsAcceptance.js';
import { ContributorPassV1Schema, SupporterCodeStatusV1Schema } from './supporterV1.js';

/** Account change entity for the plan and supporter read model. */
export const ACCOUNT_PLAN_CHANGE_ENTITY_ID = 'plan';

export const PLAN_BILLING_SOURCES = ['polar', 'app_store', 'play', 'manual', 'team'] as const;
const SANDBOX_BILLING_SOURCE_BY_STORE = { app_store: 'app_store_sandbox', play: 'play_sandbox' } as const;
export const SANDBOX_PLAN_SOURCES = Object.values(SANDBOX_BILLING_SOURCE_BY_STORE);
export type AccountPlanSource = (typeof PLAN_BILLING_SOURCES)[number] | (typeof SANDBOX_PLAN_SOURCES)[number];

export function normalizePlanBillingSource(source: string | null): string | null {
  if (source === SANDBOX_BILLING_SOURCE_BY_STORE.app_store) return 'app_store';
  if (source === SANDBOX_BILLING_SOURCE_BY_STORE.play) return 'play';
  return source;
}

/** A public store filter includes its sandbox rows, which still expire without paid grace. */
export function planBillingSourceFilterValues(source: string): readonly string[] {
  if (source === 'app_store' || source === 'play') return [source, SANDBOX_BILLING_SOURCE_BY_STORE[source]];
  return [source];
}

export const ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH = '/v1/billing/plan-switch/estimate';
export const AccountPlanSwitchEstimateV1Schema = lazyZodSchema(() => z.object({
  estimate: z.nullable(z.object({
    amountMinor: z.int().check(z.minimum(0)),
    currency: z.string().check(z.regex(/^[a-z]{3}$/)),
    creditMinor: z.optional(z.int().check(z.positive())),
    startsAt: z.optional(z.iso.datetime()),
  })),
  checkout: z.optional(z.nullable(z.union([
    z.object({
      amountMinor: z.int().check(z.minimum(0)),
      currency: z.string().check(z.regex(/^[a-z]{3}$/)),
    }),
    z.object({ friendDiscountAtCheckout: z.literal(true) }),
  ]))),
}));
export type AccountPlanSwitchEstimateV1 = z.infer<typeof AccountPlanSwitchEstimateV1Schema>;

export const PLAN_INTERVALS_V1 = ['month', 'year'] as const;
export const PlanIntervalV1Schema = lazyZodSchema(() => z.enum(PLAN_INTERVALS_V1));
export type PlanIntervalV1 = z.infer<typeof PlanIntervalV1Schema>;

export const AccountPlanRenewalTargetV1Schema = lazyZodSchema(() => z.object({
  planId: z.string(),
  interval: PlanIntervalV1Schema,
}));
export type AccountPlanRenewalTargetV1 = z.infer<typeof AccountPlanRenewalTargetV1Schema>;

export const BILLING_PLAN_CHANGE_PATH_V1 = '/v1/billing/plan-switch';

/** The payer and paid term presented when a plan change was confirmed. */
export const BillingPlanChangeSourceV1Schema = lazyZodSchema(() => z.strictObject({
  subscriptionId: z.string().check(z.trim(), z.minLength(1)),
  planId: z.string().check(z.trim(), z.minLength(1)),
  interval: PlanIntervalV1Schema,
  endsAt: z.nullable(z.int()),
  renews: z.boolean(),
  /** The pending tier and billing interval shown when opting back into renewal. */
  nextPlan: z.optional(AccountPlanRenewalTargetV1Schema),
}));
export type BillingPlanChangeSourceV1 = z.infer<typeof BillingPlanChangeSourceV1Schema>;

export function billingPlanChangeSourceV1(
  source: Omit<BillingPlanChangeSourceV1, 'subscriptionId' | 'interval'> & Readonly<{
    subscriptionId?: string;
    interval?: PlanIntervalV1;
  }>,
): BillingPlanChangeSourceV1 | undefined {
  const { subscriptionId, planId, interval = 'month', endsAt, renews } = source;
  return subscriptionId ? { subscriptionId, planId, interval, endsAt, renews } : undefined;
}

export const BillingPlanChangeInputV1Schema = lazyZodSchema(() => z.strictObject({
  offerId: z.string().check(z.trim(), z.minLength(1)),
  interval: z.optional(PlanIntervalV1Schema),
  /** Keep clears a pending change to the billing period or Vault size. Reviewed confirms the price of changing periods. */
  intervalChange: z.optional(z.enum(['keep', 'reviewed'])),
  reviewedSource: z.optional(BillingPlanChangeSourceV1Schema),
  vaultSubscriptionId: z.optional(z.string().check(z.minLength(1))),
  /** The confirmation explicitly said the ending plan would renew again. */
  renewalShown: z.optional(z.boolean()),
}));
export type BillingPlanChangeInputV1 = z.infer<typeof BillingPlanChangeInputV1Schema>;

export const BillingPlanChangeResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.enum(['changed', 'unchanged']),
  vaultChange: z.optional(z.enum(['resumed', 'scheduled'])),
})));

export const SupporterGitHubCompletionV1Schema = lazyZodSchema(() => z.object({
  linked: z.enum(['sponsor', 'supporter', 'contributor', 'none']),
}));

/** Ends the signed-in Account's own web plan at the end of its paid period. */
export const BILLING_PLAN_CANCEL_PATH_V1 = '/v1/billing/plan-cancel';

/** Names the subscription the person was shown, so a confirmation never ends a different one. */
export const BillingPlanCancelInputV1Schema = lazyZodSchema(() => z.strictObject({
  subscriptionId: z.string().check(z.trim(), z.minLength(1)),
}));
export type BillingPlanCancelInputV1 = z.infer<typeof BillingPlanCancelInputV1Schema>;

export const BillingPlanCancelResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.literal('scheduled'),
})));

export const CUSTOMER_REFERRAL_LINK_PATH = '/v1/account/referral-link';
export const CUSTOMER_REFERRAL_CLAIM_PATH = '/v1/account/referral-code';
export const CUSTOMER_REFERRAL_LINK_PARAM = 'via';
export const NATIVE_REFERRAL_OFFER_PATH = '/v1/billing/referral-offer';
export const NATIVE_PLAN_STORES_V1 = ['app_store', 'play_store'] as const;
export type NativePlanStoreV1 = (typeof NATIVE_PLAN_STORES_V1)[number];

export const NativeReferralOfferInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ planId: z.string().check(z.minLength(1)), store: z.enum(NATIVE_PLAN_STORES_V1) }),
  z.strictObject({ purpose: z.literal('reward'), store: z.literal('app_store') }),
]));
export type NativeReferralOfferInputV1 = z.infer<typeof NativeReferralOfferInputV1Schema>;
export const NativeReferralOfferV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('web_discount') }),
  z.strictObject({ kind: z.literal('apple_offer_code'), appId: z.string().check(z.regex(/^\d+$/)), code: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('play_offer'), productId: z.string(), basePlanId: z.string(), offerId: z.string() }),
])));
export type NativeReferralOfferV1 = z.infer<typeof NativeReferralOfferV1Schema>;

export const CustomerReferralCodeV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(191)));
export const CustomerReferralLinkV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.uuid(),
  url: z.url({ protocol: /^https$/ }),
}));
export const CustomerReferralClaimInputV1Schema = lazyZodSchema(() => z.strictObject({
  referralCode: CustomerReferralCodeV1Schema,
}));
export const CustomerReferralClaimResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export const CustomerReferralUnavailableV1Schema = lazyZodSchema(() => z.strictObject({ error: z.literal('referral_unavailable') }));
export const CustomerReferralAlreadyAttributedV1Schema = lazyZodSchema(() => z.strictObject({ error: z.literal('referral_already_attributed') }));
export const CustomerReferralProviderUnavailableV1Schema = lazyZodSchema(() => z.strictObject({ error: z.literal('provider_unavailable') }));
export const CustomerReferralFailureV1Schema = lazyZodSchema(() => z.union([
  CustomerReferralUnavailableV1Schema,
  CustomerReferralAlreadyAttributedV1Schema,
  CustomerReferralProviderUnavailableV1Schema,
]));

export const BACKUP_VAULT_CHECKOUT_EMAIL_PATH = '/v1/billing/backup-vault/checkout/:checkoutId';
export const BACKUP_VAULT_CHECKOUT_RETURN_PARAM = 'vaultCheckoutId';
export const BillingCheckoutIdV1Schema = lazyZodSchema(() => z.uuid());
export const BackupVaultCheckoutIdV1Schema = BillingCheckoutIdV1Schema;
export const BackupVaultCheckoutEmailV1Schema = lazyZodSchema(() => z.object({ email: z.string() }));

export const BillingCheckoutSessionV1Schema = lazyZodSchema(() => z.object({
  url: z.url({ protocol: /^https$/ }),
  checkoutId: z.optional(BillingCheckoutIdV1Schema),
}));
export const BillingCheckoutReceiptV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('refused'), reason: z.enum(['checkout_unavailable', 'checkout_failed']) }),
  z.strictObject({ status: z.literal('settled'), purchasedMinutes: z.optional(z.int().check(z.positive())) }),
]));
export type BillingCheckoutReceiptV1 = z.infer<typeof BillingCheckoutReceiptV1Schema>;

/** What opening a checkout or a store purchase answered. */
export const BillingCheckoutOpenResultV1Schema = lazyZodSchema(() => z.strictObject({
  opened: z.literal(true),
  checkoutId: z.optional(BillingCheckoutIdV1Schema),
  storePurchaseCompleted: z.optional(z.literal(true)),
  storeRedemptionPending: z.optional(z.literal(true)),
}));

export const BillingRestoreResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('restored', [
  z.strictObject({ restored: z.literal(true) }),
  z.strictObject({
    restored: z.literal(false),
    supporterCodeStatus: z.optional(lazyZodSchema(() => z.enum(
      SupporterCodeStatusV1Schema.options.filter(status => status !== 'applied'),
    ))),
  }),
]));

export const BillingRefreshInputV1Schema = lazyZodSchema(() => z.strictObject({
  checkoutId: z.optional(BillingCheckoutIdV1Schema),
  teamId: z.optional(z.string().check(z.minLength(1))),
}));
export type BillingRefreshInputV1 = z.infer<typeof BillingRefreshInputV1Schema>;
export const BillingRefreshResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.object({
  ok: z.literal(true),
  checkoutReceipt: z.optional(BillingCheckoutReceiptV1Schema),
  /** Full refund of the named Team checkout. Team subscription status is read separately. */
  checkoutRefunded: z.optional(z.literal(true)),
  /** The subscription purchased by the named paid Backup Vault checkout has ended. */
  backupVaultCheckoutEnded: z.optional(z.literal(true)),
})));
/** What the refresh Action answers: the Home's refresh, with what the app then learned. */
export const BillingRefreshActionResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...BillingRefreshResultV1Schema.shape,
  supporterCodeStatus: z.optional(SupporterCodeStatusV1Schema),
  voiceBalance: z.optional(hostedVoiceBalanceSchema),
}));

/**
 * Per-Account limits. `null` means no limit (or keep forever).
 *
 * Open object: an older reader drops limit fields it does not know.
 */
export const AccountLimitsV1Schema = lazyZodSchema(() => z.object({
  sessionRetentionDays: z.nullable(z.int().check(z.minimum(1))),
  subagentRetentionDays: z.nullable(z.int().check(z.minimum(1))),
  /** 0.3 only; always null on 0.2, whose server cannot separate tool outputs from E2EE rows. */
  toolOutputRetentionDays: z.nullable(z.int().check(z.minimum(1))),
  pinnedSessions: z.nullable(z.int().check(z.minimum(0))),
  /** 0.3 only; always null on 0.2. */
  artifactStorageBytes: z.nullable(z.int().check(z.minimum(0))),
  /**
   * Optional spend-bearing hosted-service monthly/concurrent/capacity allowances.
   * Raw config contract: `undefined` = inherit base tier, `0` = disabled, positive integer = finite
   * allowance, `null` = unlimited ONLY on non-spend-bearing limits (hosted `PlansConfigV1Schema`
   * rejects `null` on spend-bearing hosted services so misconfiguration cannot cause unbounded spend).
   */
  /** Retained for older catalogs. Current Homes allow unlimited coding Machine registrations. */
  registeredPersistentMachinesMax: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** Admitted top-level `in_progress` `SessionTurn`s (`workDepth = 0`; excludes idle sessions & subagents). */
  concurrentInteractiveRuns: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  voiceMinutesPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  voiceConcurrentSessions: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** Standard hours (4 vCPU, 8 GiB) of cloud computers the Home pays for. */
  cloudComputerHoursPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  includedManagedServers: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  includedServerMonitors: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** Effective Always-On quotas after verified monthly purchases. */
  managedServers: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  serverMonitors: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  serverMonitorProbesPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  automationConcurrentRuns: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** General Always-On ingress events/mo (webhooks, Telegram/Slack/Discord/email, 0-machine API deploys). */
  hostedIngressEventsPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** Legacy alias kept optional for backwards-compatible operator configs; prefer `hostedIngressEventsPerMonth`. */
  webhookDeliveriesPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  hostedHomesMax: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  hostedAnalyticsEventsPerMonth: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  /** Older plans omit Growth allowances, which defaults each hosted meter to disabled. */
  growthCrawlPagesPerMonth: z.optional(z._default(z.int().check(z.minimum(0)), 0)),
  growthGscSyncsPerMonth: z.optional(z._default(z.int().check(z.minimum(0)), 0)),
  growthSocialJobsPerMonth: z.optional(z._default(z.int().check(z.minimum(0)), 0)),
}));
export type AccountLimitsV1 = z.infer<typeof AccountLimitsV1Schema>;

/**
 * Spend-bearing hosted-service limit fields that MUST NOT be configured as `null` ("unlimited")
 * in a hosted `HAPPIER_PLANS__CONFIG`. Self-hosted servers (unset config) stay unlimited.
 */
export const SPEND_BEARING_HOSTED_LIMIT_KEYS_V1 = [
  'concurrentInteractiveRuns',
  'voiceMinutesPerMonth',
  'voiceConcurrentSessions',
  'cloudComputerHoursPerMonth',
  'includedManagedServers',
  'includedServerMonitors',
  'serverMonitorProbesPerMonth',
  'automationConcurrentRuns',
  'hostedIngressEventsPerMonth',
  'webhookDeliveriesPerMonth',
  'hostedHomesMax',
  'hostedAnalyticsEventsPerMonth',
  'growthCrawlPagesPerMonth',
  'growthGscSyncsPerMonth',
  'growthSocialJobsPerMonth',
] as const satisfies readonly (keyof AccountLimitsV1)[];
export type SpendBearingHostedLimitKeyV1 = (typeof SPEND_BEARING_HOSTED_LIMIT_KEYS_V1)[number];

/**
 * Shapes shared by the operator config (closed, so typos surface) and the read response (open, so
 * an older client drops fields it does not know).
 */
const storeProductId = () => z.string().check(z.trim(), z.minLength(1));
export const StorePlanProductIdsV1Schema = lazyZodSchema(() => z.strictObject({
  appStore: storeProductId(),
  playStore: storeProductId(),
}));

const planPriceShape = () => ({
  interval: PlanIntervalV1Schema,
  amountMinor: z.int().check(z.minimum(0)),
  currency: z.string().check(z.minLength(1)),
  /** Hosted checkout link (web, desktop). Public value. */
  checkoutUrl: z.optional(z.url()),
  /** Legacy one-product configuration and older Home responses. */
  storeProductId: z.optional(z.string().check(z.minLength(1))),
  storeProductIds: z.optional(StorePlanProductIdsV1Schema),
  storeOfferingId: z.optional(z.string().check(z.minLength(1))),
});
const supporterOfferShape = () => ({
  suggestedMonthlyMinor: z.int().check(z.minimum(0)),
  minimumMinor: z.int().check(z.minimum(0)),
  currency: z.string().check(z.minLength(1)),
  /** RevenueCat offering used by the iOS and Android purchase sheet. */
  storeOfferingId: z.optional(z.string().check(z.minLength(1))),
  /**
   * Hosted pay-what-you-want checkout links (public values). The app appends the supporter
   * `reference_id` and the chosen amount. Null where no link is configured.
   */
  checkoutUrls: z.optional(z.object({
    monthly: z.nullable(z.url()),
    once: z.nullable(z.url()),
  })),
});
const supporterPresetsShape = () => ({
  monthly: z.array(z.int().check(z.minimum(0))),
  once: z.array(z.int().check(z.minimum(0))),
});

/** One price point. Provider fields are public values (plan 03 seam). */
export const PlanPriceV1Schema = lazyZodSchema(() => z.object(planPriceShape()));
export type PlanPriceV1 = z.infer<typeof PlanPriceV1Schema>;

export function readPlanStoreProductId(price: PlanPriceV1, store: NativePlanStoreV1): string | undefined {
  return price.storeProductIds?.[store === 'app_store' ? 'appStore' : 'playStore'] ?? price.storeProductId;
}

export const PlanDefinitionV1Schema = lazyZodSchema(() => z.object({
  id: z.string().check(z.minLength(1)),
  name: z.string().check(z.minLength(1)),
  limits: AccountLimitsV1Schema,
  prices: z.array(PlanPriceV1Schema),
  full: z.optional(z.boolean()),
}));
/** Shared 409 refusal for paid Account and Team checkout. */
export const PlanCapacityReachedV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('plan_capacity_reached'),
}));

export type PlanDefinitionV1 = z.infer<typeof PlanDefinitionV1Schema>;

export const SupporterOfferV1Schema = lazyZodSchema(() => z.object({
  ...supporterOfferShape(),
  presets: z.object(supporterPresetsShape()),
  /** Availability of a signed-in Account web checkout for each interval. */
  accountCheckoutAvailable: z.optional(z.object({ monthly: z.boolean(), once: z.boolean() })),
}));
export type SupporterOfferV1 = z.infer<typeof SupporterOfferV1Schema>;

const StrictPlanPriceV1Schema = lazyZodSchema(() => z.strictObject(planPriceShape()));
const MonthlyAddOnConfigV1Schema = lazyZodSchema(() => z.strictObject({
  polarProductId: z.uuid(),
  amountMinor: z.int().check(z.minimum(1)),
}));

export const SERVER_MONITOR_ADD_ON_PACK_SIZE = 25;

export const AlwaysOnAddOnV1Schema = z.enum(['managedServers', 'serverMonitors']);
export type AlwaysOnAddOnV1 = z.infer<typeof AlwaysOnAddOnV1Schema>;

export const AlwaysOnLimitFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  error: z.enum(['managed_server_limit', 'server_monitor_limit']),
  included: z.int().check(z.minimum(0)),
  current: z.int().check(z.minimum(0)),
  pricePreview: z.nullable(z.strictObject({
    amountMinor: z.int().check(z.positive()),
    currency: z.string().check(z.minLength(1)),
    interval: z.literal('month'),
    unitsPerPack: z.int().check(z.positive()),
  })),
}));
export type AlwaysOnLimitFailureV1 = z.infer<typeof AlwaysOnLimitFailureV1Schema>;

const alwaysOnMachineId = () => z.string().check(z.trim(), z.minLength(1), z.maxLength(256));
export const AlwaysOnServerEnrollmentSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: alwaysOnMachineId(),
  enabled: z.boolean(),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}));
export const AlwaysOnServerEnrollmentSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  machineId: alwaysOnMachineId(),
  enabled: z.boolean(),
  canControlPower: z.boolean(),
}));
export const AlwaysOnServerEnrollmentSetFailureV1Schema = lazyZodSchema(() => z.union([
  AlwaysOnLimitFailureV1Schema,
  z.strictObject({ ok: z.literal(false), error: z.enum(['machine_unavailable', 'plan_config_unavailable', 'terms_acceptance_required']) }),
]));

export const AlwaysOnAddOnSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  addOn: AlwaysOnAddOnV1Schema,
  units: z.int().check(z.minimum(0)),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}));

export const AlwaysOnAddOnSetResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), kind: z.literal('updated'), units: z.int().check(z.minimum(0)) }),
  z.strictObject({ ok: z.literal(true), kind: z.literal('checkout'), url: z.url({ protocol: /^https$/ }) }),
]));

export const AlwaysOnAddOnSetFailureV1Schema = lazyZodSchema(() => z.union([
  AlwaysOnLimitFailureV1Schema,
  z.strictObject({ ok: z.literal(false), error: z.enum(['always_on_unavailable', 'provider_unavailable', 'terms_acceptance_required', 'add_on_change_pending']) }),
]));

export const AlwaysOnOfferV1Schema = lazyZodSchema(() => {
  const count = z.int().check(z.minimum(0));
  const allowance = { active: count, included: z.nullable(count), addOnUnits: count };
  return z.object({
    homeKind: z.enum(['cloud', 'self_hosted']),
    homeName: z.nullable(z.string()),
    alwaysOn: z.object({
      status: z.enum(['available', 'active', 'included']),
      /** The priced catalog entry. Older Homes omit this. */
      planId: z.optional(PlanDefinitionV1Schema.shape.id),
      monthlyPriceCents: z.nullable(count),
      currency: z.nullable(z.string().check(z.minLength(1))),
    }),
    managedServers: z.object({
      ...allowance,
      unitPriceCents: z.nullable(count),
      /** Absent on older Homes. An empty list means no Machines are enrolled. */
      enrolledMachines: z.optional(z.readonly(z.array(z.strictObject({
        machineId: alwaysOnMachineId(),
        canControlPower: z.boolean(),
      })))),
    }),
    serverMonitors: z.object({ ...allowance, addOnPackSize: z.literal(SERVER_MONITOR_ADD_ON_PACK_SIZE), packPriceCents: z.nullable(count) }),
  });
});
export type AlwaysOnOfferV1 = z.infer<typeof AlwaysOnOfferV1Schema>;

/** A finite intake ceiling for a paid plan. Null clears an inherited cap. */
export const PlanSubscriberCapV1Schema = lazyZodSchema(() => z.nullable(z.int().check(z.minimum(0))));

export function hasPaidPlanPrices(prices: readonly Readonly<{ amountMinor: number }>[]): boolean {
  return prices.some(price => price.amountMinor > 0);
}

/**
 * The value of `HAPPIER_PLANS__CONFIG`. Closed: an operator's typo must surface.
 *
 * `plans` is ordered from the lowest to the highest plan; billing reconciliation reads that order
 * when two live sources disagree ("highest live plan wins").
 */
export const PlansConfigV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  graceDays: z.int().check(z.minimum(0)),
  plans: z.array(z.strictObject({
    id: z.string().check(z.minLength(1)),
    name: z.string().check(z.minLength(1)),
    limits: z.strictObject(z.omit(AccountLimitsV1Schema, { managedServers: true, serverMonitors: true }).shape),
    prices: z.array(z.strictObject({ ...planPriceShape(), polarProductId: z.optional(z.uuid()) })),
    maxActiveSubscribers: z.optional(PlanSubscriberCapV1Schema),
  })),
  teams: z.nullable(z.strictObject({
    freeSeats: z.int().check(z.minimum(0)),
    limitsFromPlanId: z.string().check(z.minLength(1)),
    hostedAnalyticsEventsPerMonthPooled: z.optional(z.int().check(z.minimum(0))),
    seatPrices: z.array(StrictPlanPriceV1Schema),
    maxActiveSubscribers: z.optional(PlanSubscriberCapV1Schema),
    polarProductId: z.optional(z.uuid()),
  })),
  supporter: z.nullable(z.strictObject({
    ...supporterOfferShape(),
    polarProductIds: z.optional(z.strictObject({ monthly: z.optional(z.uuid()), once: z.optional(z.uuid()) })),
    presets: z.strictObject(supporterPresetsShape()),
  })),
  /** Monthly products in the configured Always-On plan's currency. */
  alwaysOn: z.optional(z.strictObject({
    planId: z.string().check(z.minLength(1)),
    managedServers: MonthlyAddOnConfigV1Schema,
    serverMonitors: MonthlyAddOnConfigV1Schema,
  })),
  /** Public URL for Polar’s email-code customer portal. */
  portalUrl: z.optional(z.url()),
}).check(z.superRefine((config, ctx) => {
  const seen = new Set<string>();
  config.plans.forEach((plan, index) => {
    if (seen.has(plan.id)) {
      ctx.addIssue({ code: 'custom', path: ['plans', index, 'id'], message: `duplicate plan id "${plan.id}"` });
    }
    seen.add(plan.id);
    if (plan.maxActiveSubscribers !== undefined && !hasPaidPlanPrices(plan.prices)) {
      ctx.addIssue({ code: 'custom', path: ['plans', index, 'maxActiveSubscribers'], message: 'subscriber caps require a paid offer' });
    }
    for (const key of SPEND_BEARING_HOSTED_LIMIT_KEYS_V1) {
      if (plan.limits[key] === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['plans', index, 'limits', key],
          message: `spend-bearing hosted limit "${key}" cannot be null (unlimited); use 0 to disable or a positive integer`,
        });
      }
    }
  });
  if (config.teams?.maxActiveSubscribers !== undefined && !hasPaidPlanPrices(config.teams.seatPrices)) {
    ctx.addIssue({ code: 'custom', path: ['teams', 'maxActiveSubscribers'], message: 'subscriber caps require a paid offer' });
  }
  if (config.teams && !seen.has(config.teams.limitsFromPlanId)) {
    ctx.addIssue({ code: 'custom', path: ['teams', 'limitsFromPlanId'], message: 'must name a configured plan' });
  }
  if (config.alwaysOn) {
    const plan = config.plans.find(({ id }) => id === config.alwaysOn?.planId);
    if (!plan?.prices.some(({ interval }) => interval === 'month')) {
      ctx.addIssue({ code: 'custom', path: ['alwaysOn', 'planId'], message: 'must name a plan with a monthly price' });
    }
    const otherProducts = new Set([
      ...config.plans.flatMap(({ prices }) => prices.map(({ polarProductId }) => polarProductId)),
      config.teams?.polarProductId,
      config.supporter?.polarProductIds?.monthly,
      config.supporter?.polarProductIds?.once,
    ]);
    const { managedServers, serverMonitors } = config.alwaysOn;
    if (managedServers.polarProductId === serverMonitors.polarProductId || otherProducts.has(managedServers.polarProductId) || otherProducts.has(serverMonitors.polarProductId)) {
      ctx.addIssue({ code: 'custom', path: ['alwaysOn'], message: 'add-ons must use distinct Polar products' });
    }
  }
})));
export type PlansConfigV1 = z.infer<typeof PlansConfigV1Schema>;

export const AccountPlanViaV1Schema = lazyZodSchema(() => z.enum(['account', 'team']));

/** Demand-loaded UTC-month hosted allowances. A null limit is unmetered. */
export const AccountPlanQuotaV1Schema = lazyZodSchema(() => z.object({
  period: z.string(),
  expiresAt: z.iso.datetime(),
  /** Personal reset tokens claimable by this Account; no bearer secret leaves the server. */
  resets: z.optional(z.array(z.object({
    grantId: z.string(),
    meter: z.string(),
    amount: z.int().check(z.minimum(1)),
    claimExpiresAt: z.iso.datetime(),
  }))),
  /** Current server-owned counts, read only for an explicit quota request. */
  live: z.optional(z.object({
    connectedMachines: z.int().check(z.minimum(0)),
    concurrentAgents: z.int().check(z.minimum(0)),
    workflowRuns: z.int().check(z.minimum(0)),
    activeVoiceSessions: z.int().check(z.minimum(0)),
    extraAlwaysOnServers: z.optional(z.int().check(z.minimum(0))),
    /** Time left for cloud computers the Home pays for; null where it isn't metered. */
    sandboxAvailableMillicredits: z.nullable(z.int().check(z.minimum(0))),
    /** Of that, what the month still includes, without what running computers hold; null where it isn't metered. */
    sandboxIncludedMillicredits: z.optional(z.nullable(z.int().check(z.minimum(0)))),
    /** Bought or credited on top: the billing balance, which a running computer lowers once it is settled. */
    sandboxPurchasedMillicredits: z.optional(z.int().check(z.minimum(0))),
    /** Last measured B2 snapshot; display as an estimate, never as a live balance. */
    backupVaultBytesEstimate: z.optional(z.int().check(z.minimum(0))),
    backupVaultMeasuredDay: z.optional(z.string()),
  })),
  meters: z.array(z.object({
    metric: z.enum(['hosted_ingress_events', 'growth_crawl_pages', 'growth_gsc_syncs', 'growth_social_jobs', 'analytics_events', 'voice_seconds']),
    used: z.int().check(z.minimum(0)),
    baseLimit: z.nullable(z.int().check(z.minimum(0))),
    granted: z.int().check(z.minimum(0)),
    limit: z.nullable(z.int().check(z.minimum(0))),
    remaining: z.nullable(z.int().check(z.minimum(0))),
    packNextExpiry: z.optional(voicePackExpirySchema),
    /** Whose allowance this meter draws from. Older Homes omit it. */
    ownerKind: z.optional(AccountPlanViaV1Schema),
  })),
}));
export type AccountPlanQuotaV1 = z.infer<typeof AccountPlanQuotaV1Schema>;

/** Plan limits that fund each monthly meter, with legacy config names last. */
export const ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS = {
  hosted_ingress_events: ['hostedIngressEventsPerMonth', 'webhookDeliveriesPerMonth'],
  growth_crawl_pages: ['growthCrawlPagesPerMonth'],
  growth_gsc_syncs: ['growthGscSyncsPerMonth'],
  growth_social_jobs: ['growthSocialJobsPerMonth'],
  analytics_events: ['hostedAnalyticsEventsPerMonth'],
  voice_seconds: ['voiceMinutesPerMonth'],
} as const satisfies Record<AccountPlanQuotaV1['meters'][number]['metric'], readonly (keyof AccountLimitsV1)[]>;

export function readAccountPlanMonthlyQuotaLimit(
  limits: AccountLimitsV1, metric: keyof typeof ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS,
): number | null | undefined {
  for (const key of ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS[metric]) {
    const value = limits[key];
    if (value !== undefined) return value;
  }
}

/** The sandbox ledger's unit: one standard sandbox hour is this many integer millicredits. */
export const SANDBOX_MILLICREDITS_PER_STANDARD_HOUR = 1000;

export const PlanResetRedeemByGrantInputV1Schema = z.strictObject({
  grantId: z.string().check(z.minLength(1)),
});
/** The redemption route's typed refusals. An unavailable quota owner leaves the reset unclaimed. */
export const PlanResetRedeemFailureV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['reset_token_not_found', 'reset_token_expired', 'reset_meter_team_paid', 'plan_config_unavailable']),
}));
export const PlanResetRedeemResultV1Schema = z.object({
  amount: z.int().check(z.minimum(1)),
  meter: z.string(),
  period: z.string(),
  expiresAt: z.iso.datetime(),
  quota: z.optional(AccountPlanQuotaV1Schema),
});

export const TeamUsageResponseV1Schema = lazyZodSchema(() => z.object({
  quota: AccountPlanQuotaV1Schema,
  members: z.array(z.object({
    accountId: z.string(),
    teamProviderStandardHoursThisMonth: z.optional(z.number().check(z.minimum(0))),
    /** Estimate from the Team's configured USD rates. Absent when a rate is unavailable for any of the member's Team provider hours. */
    teamProviderEstimatedCostUsdThisMonth: z.optional(z.number().check(z.minimum(0))),
    meters: z.array(z.object({
      metric: z.string(),
      reserved: z.int().check(z.minimum(0)),
      settled: z.int().check(z.minimum(0)),
    })),
  })),
}));
export type TeamUsageResponseV1 = z.infer<typeof TeamUsageResponseV1Schema>;

export const DeploymentCredentialCustodyV1Schema = lazyZodSchema(() => z.enum(['home', 'broker']));
export type DeploymentCredentialCustodyV1 = z.infer<typeof DeploymentCredentialCustodyV1Schema>;

export const AccountPlanUnavailableV1Schema = lazyZodSchema(() => z.object({
  error: z.literal('not_found'),
  offers: z.optional(z.object({
    deploymentCredentialCustody: DeploymentCredentialCustodyV1Schema,
    privateBrokerConfigured: z.optional(z.boolean()),
  })),
}));

/** `GET /v1/account/plan`. Open objects: an old client drops what it does not know. */
export const AccountPlanResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.object({
  plan: z.nullable(z.object({
    id: z.string(),
    name: z.string(),
    via: AccountPlanViaV1Schema,
    source: z.nullable(z.string()),
    interval: z.optional(PlanIntervalV1Schema),
    nextInterval: z.optional(PlanIntervalV1Schema),
    /** A different plan that takes effect at this subscription's next renewal. */
    nextPlan: z.optional(AccountPlanRenewalTargetV1Schema),
    /** Epoch ms of the paid period end; null = no end (manual grant). */
    endsAt: z.nullable(z.int()),
    renews: z.boolean(),
    /** Set only once `endsAt` has passed: history limits stay on this plan until this date. See `resolveAccountPlanStandingV1`. */
    graceEndsAt: z.nullable(z.int()),
    /** The plan renews but its last payment failed (`endsAt` ahead) or is unconfirmed (`endsAt` passed, as after a lost webhook). */
    overdue: z.boolean(),
    /** The Account's own web subscription behind this plan. */
    subscriptionId: z.optional(z.string()),
  })),
  /** Personal Store subscriptions and web subscriptions outside the effective plan. */
  personalSubscriptions: z.optional(z.array(z.object({
    id: z.string(),
    name: z.string(),
    source: z.enum(['app_store', 'play', 'polar']),
    interval: z.optional(PlanIntervalV1Schema),
    nextInterval: z.optional(PlanIntervalV1Schema),
    nextPlan: z.optional(AccountPlanRenewalTargetV1Schema),
    endsAt: z.nullable(z.int()),
    renews: z.boolean(),
    overdue: z.boolean(),
    /** Set for web subscriptions. */
    subscriptionId: z.optional(z.string()),
  }))),
  limits: AccountLimitsV1Schema,
  usage: z.object({
    pinnedSessions: z.int().check(z.minimum(0)),
    artifactStorageBytes: z.nullable(z.int().check(z.minimum(0))),
    managedServers: z.optional(z.int().check(z.minimum(0))),
    serverMonitors: z.optional(z.int().check(z.minimum(0))),
  }),
  /** Present only for an explicit quota request, never on launch reads. */
  quota: z.optional(AccountPlanQuotaV1Schema),
  customerReferralsAvailable: z.optional(z.literal(true)),
  /** A future reduction on this Account's current plan, for an inline Plans notice. */
  upcomingChange: z.optional(z.object({
    effectiveAt: z.iso.datetime(),
    changes: z.array(z.object({
      path: z.string(), from: z.nullable(z.int()), to: z.nullable(z.int()),
    })),
  })),
  /**
   * Read from the Account's `SupporterRecord`. False and null once revoked by a refund.
   * Never carries the supporter code: this response reaches agents.
   */
  supporter: z.object({
    active: z.boolean(),
    since: z.nullable(z.int()),
    number: z.nullable(z.int()),
    recurringSince: z.nullable(z.int()),
  }),
  /** Billing-server preview of the next Supporter number when no active number is shown. */
  nextSupporterNumber: z.optional(z.int().check(z.positive())),
  supporterRing: z.boolean(),
  /** An independently numbered merged-PR grant. Older responses can omit it. */
  contributor: z.optional(z.nullable(ContributorPassV1Schema)),
  /** Missing on servers that do not report their Discord OAuth configuration. */
  discordAvailable: z.optional(z.boolean()),
  /** Configuration of each Wallet issuer on this server. */
  walletAvailable: z.optional(z.object({ apple: z.boolean(), google: z.boolean() })),
  /** The Account's verified Polar Backup Vault subscription, independent of its effective plan and available offers. */
  backupVaultSubscription: z.optional(z.object({
    subscriptionId: z.optional(z.string().check(z.minLength(1))),
    storageBytes: z.int().check(z.positive()),
    /** The provider-confirmed size scheduled for the end of the current period. */
    nextStorageLimitBytes: z.optional(z.int().check(z.positive())),
    renews: z.optional(z.boolean()),
    endsAt: z.optional(z.nullable(z.int())),
  })),
  /** A previous repository was retired at the start of irreversible Vault deletion. */
  backupVaultReplacement: z.optional(z.object({
    previousDeletedAt: z.iso.datetime(),
    renewed: z.boolean(),
  })),
  /** Absent parts follow the `plans` and `supporter` bits. */
  offers: z.optional(z.object({
    /** The base tier (no plan), so a plan ladder can show it to people on a plan. Null with `plans` off. */
    baseLimits: z.nullable(AccountLimitsV1Schema),
    /** Days history limits stay on a plan after its paid period ends. 0 when no plans are configured. */
    graceDays: z.int().check(z.minimum(0)),
    plans: z.array(PlanDefinitionV1Schema),
    teams: z.nullable(z.object({
      freeSeats: z.int().check(z.minimum(0)),
      seatPrices: z.array(PlanPriceV1Schema),
      full: z.optional(z.boolean()),
      /** Paid Team allowances, with analytics pooled across the Team. Older Homes omit this. */
      paidSeatLimits: z.optional(AccountLimitsV1Schema),
      /** Legacy offer fields retained for older clients. */
      limitsFromPlanId: z.optional(z.string()),
      hostedAnalyticsEventsPerMonthPooled: z.optional(z.int().check(z.minimum(0))),
    })),
    supporter: z.nullable(SupporterOfferV1Schema),
    portalUrl: z.nullable(z.string()),
    alwaysOn: z.optional(AlwaysOnOfferV1Schema),
    /** Deployment credential custody on this Home. Older Homes omit this offer fact. */
    deploymentCredentialCustody: z.optional(DeploymentCredentialCustodyV1Schema),
    /** Private Broker configuration on this Home. Older Homes omit this offer fact. */
    privateBrokerConfigured: z.optional(z.boolean()),
    /** Purchasable Packs for this Account. An empty list means no offer; older Homes omit it. */
    voicePacks: z.optional(z.array(hostedVoicePackOfferSchema)),
    backupVault: z.optional(z.array(z.object({
      offerId: z.string().check(z.minLength(1)),
      storageBytes: z.int().check(z.positive()),
      amountMinor: z.int().check(z.positive()),
      currency: z.string().check(z.regex(/^[a-z]{3}$/)),
      /** Where the backups are stored, in the storage provider's own words. */
      region: z.optional(z.string()),
    }))),
    /** Which reference this server can settle. Missing on older servers. */
    billingReference: z.optional(z.enum(['account', 'supporter_code'])),
  })),
})));
export type AccountPlanResponseV1 = z.infer<typeof AccountPlanResponseV1Schema>;

type AccountPlanV1 = NonNullable<AccountPlanResponseV1['plan']>;

/**
 * Where an Account stands with its Plan. `ended` is a refunded or lapsed Plan inside its history grace: its status and
 * perks are over and only its history limits stay, until `historyLimitsUntil`.
 */
export type AccountPlanStandingV1<Plan extends AccountPlanV1 = AccountPlanV1> =
  | Readonly<{ state: 'free' }>
  | Readonly<{ state: 'current'; plan: Plan }>
  | Readonly<{ state: 'ended'; plan: Plan; historyLimitsUntil: number }>;

/**
 * The one reading of whether an Account holds a Plan now. A present `plan` is not enough: the Home keeps sending it
 * through the grace. A Plan that still renews (`overdue`) has not ended; its last payment is only unconfirmed.
 */
export function resolveAccountPlanStandingV1<Plan extends AccountPlanV1>(plan: Plan | null): AccountPlanStandingV1<Plan> {
  if (plan === null) return { state: 'free' };
  return !plan.renews && plan.graceEndsAt !== null
    ? { state: 'ended', plan, historyLimitsUntil: plan.graceEndsAt }
    : { state: 'current', plan };
}

/** Keep measured Voice usage and purchased grants when the hosted allowance is disabled. */
export function withoutHostedVoiceQuotaAllowance(quota: AccountPlanQuotaV1): AccountPlanQuotaV1 {
  return {
    ...quota,
    meters: quota.meters.map((meter) => meter.metric === 'voice_seconds'
      ? { ...meter, baseLimit: 0, limit: meter.granted, remaining: Math.max(0, meter.granted - meter.used) }
      : meter),
  };
}

/** Remove the hosted Voice allowance while retaining measured usage and purchased grants. */
export function withoutHostedVoiceAllowance(plan: AccountPlanResponseV1): AccountPlanResponseV1 {
  const withoutVoice = (limits: AccountLimitsV1): AccountLimitsV1 => {
    const { voiceMinutesPerMonth, voiceConcurrentSessions } = limits;
    if (voiceMinutesPerMonth === undefined && voiceConcurrentSessions === undefined) return limits;
    return {
      ...limits,
      ...(voiceMinutesPerMonth !== undefined && { voiceMinutesPerMonth: 0 }),
      ...(voiceConcurrentSessions !== undefined && { voiceConcurrentSessions: 0 }),
    };
  };
  return {
    ...plan,
    limits: withoutVoice(plan.limits),
    ...(plan.quota && { quota: withoutHostedVoiceQuotaAllowance(plan.quota) }),
    ...(plan.offers ? {
      offers: {
        ...plan.offers,
        ...(plan.offers.voicePacks !== undefined && { voicePacks: [] }),
        baseLimits: plan.offers.baseLimits ? withoutVoice(plan.offers.baseLimits) : null,
        plans: plan.offers.plans.map((offer) => ({ ...offer, limits: withoutVoice(offer.limits) })),
        teams: plan.offers.teams?.paidSeatLimits
          ? { ...plan.offers.teams, paidSeatLimits: withoutVoice(plan.offers.teams.paidSeatLimits) }
          : plan.offers.teams,
      },
    } : {}),
  };
}
