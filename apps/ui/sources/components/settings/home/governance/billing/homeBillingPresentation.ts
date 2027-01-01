import type { HomeBillingPersonGetResultV1 } from '@happier-dev/protocol/home/governance';
import type { AccountLimitsV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import {
  formatMinorAmount,
  monthlyPrice,
} from '@/components/plans/planSurfaceCopy';
import {
  metricCopy,
  planQuotaMetricOf,
  prepaidCreditToDisplay,
  toDisplayUnits,
  type PrepaidCreditMeter,
} from '@/components/plans/planQuotaRows';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { showsHostedPrices } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  formatHomeBillingDay,
  homeBillingPlanName,
  homeBillingPlanTitle,
  homeBillingSourceLabel,
  isStoreBillingSource,
} from '../../billing/homeBillingPresentation';

/**
 * How a person's plan reads to a Home owner on Happier Cloud (lab cloud-admin-1205 `abPerson`/`abSheets`). Plan names,
 * limits and prices are the Home's own (`homePlansRead`: the plans that Home has configured); who bills and until when
 * come from its `people.get` answer. A price shows only where this app may show one (`showsHostedPrices`). Nothing
 * here decides what an owner may do: the Home answers each write with its own typed refusal.
 */

/** One plan as an owner picks it: this Home's name and limits for it. `null` id is Cloud Free. */
export type HomeBillingPlanChoice = Readonly<{
  id: string | null;
  name: string;
  /** "$6.99" for a month, where this app shows prices; `null` for Cloud Free and wherever it shows none. */
  price: string | null;
  monthlyAvailable: boolean;
  limits: AccountLimitsV1;
}>;

const NO_CHOICES: readonly HomeBillingPlanChoice[] = Object.freeze([]);

/**
 * Cloud Free on this Home's base limits, then the plans it has configured, in its order (low to high). Nothing to
 * pick from until the Home has said them.
 */
export function homeBillingPlanChoices(
  plans: HomePlans | null,
  locale?: string,
): readonly HomeBillingPlanChoice[] {
  if (!plans) return NO_CHOICES;
  const priced = showsHostedPrices();
  return [
    {
      id: null,
      name: homeBillingPlanTitle(null, plans),
      price: null,
      monthlyAvailable: false,
      limits: plans.baseLimits,
    },
    ...plans.plans.map((plan) => {
      const price = monthlyPrice(plan);
      return {
        id: plan.id,
        name: plan.name,
        monthlyAvailable: price != null,
        price: priced && price
          ? formatMinorAmount(price.amountMinor, price.currency, locale)
          : null,
        limits: plan.limits,
      };
    }),
  ];
}

/** The cloud computer hours this Home gives each month with a plan; 0 while it hasn't said, or doesn't limit them. */
export function homeBillingPlanCloudHours(
  planId: string | null,
  plans: HomePlans | null,
): number {
  const limits =
    planId === null
      ? plans?.baseLimits
      : plans?.plans.find((plan) => plan.id === planId)?.limits;
  return limits?.cloudComputerHoursPerMonth ?? 0;
}

/** This Home's order of a plan, Cloud Free lowest; a plan it does not sell sorts lowest too. */
export function homeBillingPlanRank(
  planId: string | null,
  plans: HomePlans | null,
): number {
  return planId === null || !plans
    ? 0
    : plans.plans.findIndex((plan) => plan.id === planId) + 1;
}

/** The currency this Home sells its plans in; Polar refunds an order in it. */
export function homeBillingCurrency(plans: HomePlans | null): string {
  for (const plan of plans?.plans ?? []) {
    const price = monthlyPrice(plan);
    if (price) return price.currency;
  }
  return 'usd';
}

/** What a grant costs the person ("$0" in the Home's currency), where this app shows prices. */
export function homeBillingNoCharge(
  plans: HomePlans | null,
  locale?: string,
): string | null {
  return showsHostedPrices()
    ? formatMinorAmount(0, homeBillingCurrency(plans), locale)
    : null;
}

type ProviderPlan = HomeBillingPersonGetResultV1['providerPlans'][number];

/** The payer that renews (the one that keeps billing), else the first verified one. */
export function homeBillingRenewingPayer(
  person: HomeBillingPersonGetResultV1,
): ProviderPlan | null {
  return (
    person.providerPlans.find((plan) => plan.renews) ??
    person.providerPlans[0] ??
    null
  );
}

/** What the Home lists for the payer's plan (a store's own price may differ by region). */
export function homeBillingPayerPrice(
  payer: Pick<ProviderPlan, 'planId' | 'interval'> | null,
  plans: HomePlans | null,
  locale?: string,
): string | null {
  if (!payer || !plans || !showsHostedPrices()) return null;
  const interval = payer.interval ?? 'month';
  const price = plans.plans.find((plan) => plan.id === payer.planId)
    ?.prices.find((price) => price.interval === interval);
  if (!price) return null;
  const amount = formatMinorAmount(price.amountMinor, price.currency, locale);
  return interval === 'year' ? amount + t('planInterval.perYear') : amount;
}

/** The same price with its period: "$6.99/month". */
function homeBillingPeriodPrice(
  offer: Pick<ProviderPlan, 'planId' | 'interval'> | null,
  plans: HomePlans | null,
  locale?: string,
): string | null {
  const price = homeBillingPayerPrice(offer, plans, locale);
  return price && offer?.interval !== 'year'
    ? t('homeGovernance.billing.sheets.perMonth', { price })
    : price;
}

/** What a renewing payer moves to at that renewal, or null when it stays as it is. */
function homeBillingNextOffer(
  payer: ProviderPlan,
): Pick<ProviderPlan, 'planId' | 'interval'> | null {
  if (payer.nextPlan) return payer.nextPlan;
  return payer.nextInterval
    ? { planId: payer.planId, interval: payer.nextInterval }
    : null;
}

function homeBillingPlanEnded({ effective }: HomeBillingPersonGetResultV1): boolean {
  return effective.endsAt !== null && effective.endsAt <= Date.now();
}

/**
 * Line two of the plan header: the facts `people.get` has, each kept whole. The price the Home lists for the payer's
 * plan (where this app shows prices), the effective plan's end unless it renews, then when the verified payer renews or ends (the
 * source's mark on line one names who). Unverified provider facts read as unverified, never as "no payer".
 */
export function homeBillingFacts(
  person: HomeBillingPersonGetResultV1,
  /** The plans this Home sells, for the payer's price; no price without them. */
  plans: HomePlans | null,
  /** Name the payer in the line, where no source mark stands beside it (a sheet's who line). */
  options: Readonly<{ namePayer?: boolean }> = {},
  locale?: string,
): string[] {
  const facts: string[] = [];
  const { effective } = person;
  const payer = person.providerFactsVerified
    ? homeBillingRenewingPayer(person)
    : null;
  const price = homeBillingPeriodPrice(payer, plans, locale);
  if (price) facts.push(price);
  // A renewing plan's end is its renewal, which the payer's own line below says.
  const renewsEffective = payer?.renews === true && payer.endsAt !== null
    && payer.source === effective.source && !homeBillingPlanEnded(person);
  // Without the provider's answer, its date may be a renewal; only a grant's end or a past end is certain.
  const endKnown = person.providerFactsVerified || effective.source === 'manual' || homeBillingPlanEnded(person);
  if (endKnown && effective.endsAt !== null && !renewsEffective) {
    facts.push(
      // An ended plan stays the effective one while its history limits last.
      t(homeBillingPlanEnded(person)
        ? 'homeGovernance.billing.person.ended'
        : 'homeGovernance.billing.person.ends', {
        date: formatHomeBillingDay(effective.endsAt, locale),
      }),
    );
  } else if (endKnown && effective.planId !== null && !payer?.renews) {
    facts.push(t('homeGovernance.billing.person.noEndDate'));
  }
  // A Home grant another source outranks still counts: it is what they fall back to, and the Home can end it.
  const grant = person.manualGrant;
  if (grant && effective.source !== 'manual') {
    const plan = homeBillingPlanName(grant.planId, plans);
    facts.push(
      grant.endsAt === null
        ? t('homeGovernance.billing.person.grantOpen', { plan })
        : t('homeGovernance.billing.person.grantEnds', {
            plan,
            date: formatHomeBillingDay(grant.endsAt, locale),
          }),
    );
  }
  if (!person.providerFactsVerified) {
    facts.push(t('homeGovernance.billing.person.unverified'));
    return facts;
  }
  if (!payer) {
    facts.push(t('homeGovernance.billing.person.noPayer'));
    return facts;
  }
  if (payer.endsAt === null) return facts;
  facts.push(
    payer.renews
      ? options.namePayer
        ? t('homeGovernance.billing.person.payerRenews', {
            source: homeBillingSourceLabel(payer.source) ?? payer.source,
            date: formatHomeBillingDay(payer.endsAt, locale),
          })
        : t('homeGovernance.billing.person.renews', {
            date: formatHomeBillingDay(payer.endsAt, locale),
          })
      : t('homeGovernance.billing.person.payerEnds', {
          source: homeBillingSourceLabel(payer.source) ?? payer.source,
          date: formatHomeBillingDay(payer.endsAt, locale),
        }),
  );
  const next = payer.renews ? homeBillingNextOffer(payer) : null;
  if (next) {
    facts.push(t('homeGovernance.billing.person.thenPlan', {
      plan: [
        homeBillingPlanName(next.planId, plans),
        homeBillingPeriodPrice(next, plans, locale)
          ?? t(next.interval === 'year' ? 'planInterval.yearly' : 'planInterval.monthly'),
      ].join(' · '),
    }));
  }
  return facts;
}

/** The store that bills them, when a store does (only they can cancel there). */
export function homeBillingStorePayer(
  person: HomeBillingPersonGetResultV1,
): string | null {
  const store =
    person.providerPlans.find((plan) => isStoreBillingSource(plan.source))
      ?.source ??
    (isStoreBillingSource(person.effective.source)
      ? person.effective.source
      : null);
  return store ? homeBillingSourceLabel(store) : null;
}

export type HomeBillingCancelTarget = 'polar' | 'grant';
const CANCEL_POLAR: readonly HomeBillingCancelTarget[] = Object.freeze(['polar']);
const CANCEL_GRANT: readonly HomeBillingCancelTarget[] = Object.freeze(['grant']);
const CANCEL_BOTH: readonly HomeBillingCancelTarget[] = Object.freeze(['polar', 'grant']);
const CANCEL_NONE: readonly HomeBillingCancelTarget[] = Object.freeze([]);

/** What this Home can end for them: their Polar subscription and, separately, its own active grant. */
export function homeBillingCancelTargets(
  person: HomeBillingPersonGetResultV1,
): readonly HomeBillingCancelTarget[] {
  const polar =
    (person.effective.source === 'polar' && !homeBillingPlanEnded(person)) ||
    person.providerPlans.some((plan) => plan.source === 'polar');
  const grant = person.manualGrant != null;
  if (polar) return grant ? CANCEL_BOTH : CANCEL_POLAR;
  return grant ? CANCEL_GRANT : CANCEL_NONE;
}

const BILLING_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  maximumFractionDigits: 1,
});
const NUMBER = (value: number, locale: string | undefined) =>
  formatWithCachedNumberFormatter(value, locale, BILLING_NUMBER_OPTIONS);

/** A reset's meter in words ("Inbound events"); one this client does not know reads "a limit". */
export function homeBillingMeterLabel(meter: string): string {
  const metric = planQuotaMetricOf(meter);
  return metric
    ? metricCopy(metric).label
    : t('homeGovernance.billing.timeline.aLimit');
}

/** A reset's size in the meter's display unit: "+25,000", "+60 min". */
export function formatHomeBillingResetAmount(
  meter: string,
  amount: number,
  locale?: string,
): string {
  const metric = planQuotaMetricOf(meter);
  if (metric === 'voice_seconds') {
    return `+${t('homeGovernance.billing.timeline.minutes', { count: NUMBER(toDisplayUnits(metric, amount), locale) })}`;
  }
  return `+${NUMBER(amount, locale)}`;
}

/** Voice in minutes, cloud computers in hours: "140 min", "10 h". */
function creditUnits(
  meter: PrepaidCreditMeter,
  amount: number,
  locale: string | undefined,
): string {
  const count = NUMBER(prepaidCreditToDisplay(meter, amount), locale);
  return meter === 'voice_seconds'
    ? t('homeGovernance.billing.timeline.minutes', { count })
    : t('cloudComputers.hours', { hours: count });
}

/** A prepaid balance: "140 min", "10 h". */
export function formatHomeBillingCreditAmount(
  meter: PrepaidCreditMeter,
  amount: number,
  locale?: string,
): string {
  return creditUnits(meter, amount, locale);
}

/** A credit correction as a signed figure: "+100 min", "−2 h". */
export function formatHomeBillingCreditChange(
  meter: PrepaidCreditMeter,
  amount: number,
  locale?: string,
): string {
  return `${amount < 0 ? '−' : '+'}${creditUnits(meter, Math.abs(amount), locale)}`;
}

export function isPrepaidCreditMeter(
  meter: string,
): meter is PrepaidCreditMeter {
  return meter === 'voice_seconds' || meter === 'sandbox_credits';
}
