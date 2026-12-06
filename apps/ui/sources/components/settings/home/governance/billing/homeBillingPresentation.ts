import type { HomeBillingPersonGetResultV1 } from '@happier-dev/protocol/home/governance';
import type {
  AccountLimitsV1,
  PlanPriceV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import type { IconName } from '@/components/ui/icons/Icon';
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
import { getPreferredLanguage, t } from '@/text';

import {
  formatHomeBillingDay,
  homeBillingPlanName,
  homeBillingSourceLabel,
} from '../../billing/homeBillingPresentation';

/**
 * How a person's plan reads to a Home owner on Happier Cloud (lab cloud-admin-1205 `abPerson`/`abSheets`). Plan names
 * and prices come from the plans catalog; who bills and until when come from the Home's `people.get` answer. Nothing
 * here decides what an owner may do: the Home answers each write with its own typed refusal.
 */

const CATALOG = HAPPIER_CLOUD_PLANS_CATALOG_V1;

/** One plan as an owner picks it: its catalog name, monthly price and limits. `null` id is Cloud Free. */
export type HomeBillingCatalogPlan = Readonly<{
  id: string | null;
  name: string;
  /** "$6.99" for a month; `null` for Cloud Free. */
  price: string | null;
  /** The catalog's monthly price, for a comparison column. */
  monthly: PlanPriceV1 | null;
  limits: AccountLimitsV1;
}>;

/** Cloud Free, then the catalog's plans low to high. */
export function homeBillingCatalogPlans(
  locale = getPreferredLanguage(),
): HomeBillingCatalogPlan[] {
  return [
    {
      id: null,
      name: CATALOG.free.name,
      price: null,
      monthly: null,
      limits: CATALOG.free.limits,
    },
    ...CATALOG.config.plans.map((plan) => {
      const price = monthlyPrice(plan);
      return {
        id: plan.id,
        name: plan.name,
        price: price
          ? formatMinorAmount(price.amountMinor, price.currency, locale)
          : null,
        monthly: price,
        limits: plan.limits,
      };
    }),
  ];
}

/** The catalog's order of a plan, Cloud Free lowest; an id the catalog does not know sorts lowest too. */
export function homeBillingPlanRank(planId: string | null): number {
  return planId === null
    ? 0
    : CATALOG.config.plans.findIndex((plan) => plan.id === planId) + 1;
}

/** A plan's full catalog name ("Pro · Always-On") for a heading; lists and lines use the short `homeBillingPlanName`. */
export function homeBillingPlanTitle(planId: string | null): string {
  if (planId === null) return CATALOG.free.name;
  return (
    CATALOG.config.plans.find((plan) => plan.id === planId)?.name ??
    homeBillingPlanName(planId)
  );
}

/** App Store and Google Play bill through the store: only the person can cancel there. */
export function isStoreBillingSource(source: string | null): boolean {
  return (
    source === 'app_store' ||
    source === 'app_store_sandbox' ||
    source === 'play' ||
    source === 'play_sandbox'
  );
}

/** The source's mark beside its label; no billing has none and reads quiet. */
export function homeBillingSourceIcon(source: string | null): IconName | null {
  switch (source) {
    case 'polar':
      return 'credit-card';
    case 'app_store':
    case 'play':
      return 'device-mobile';
    case 'manual':
      return 'gift';
    case 'team':
      return 'users';
    default:
      return null;
  }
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

/**
 * Line two of the plan header: the facts `people.get` has, each kept whole. The payer's catalog price, the effective
 * plan's end, then when the verified payer renews or ends (the source's mark on line one names who). Unverified
 * provider facts read as unverified, never as "no payer".
 */
export function homeBillingFacts(
  person: HomeBillingPersonGetResultV1,
  /** Name the payer in the line, where no source mark stands beside it (a sheet's who line). */
  options: Readonly<{ namePayer?: boolean }> = {},
  locale = getPreferredLanguage(),
): string[] {
  const facts: string[] = [];
  const { effective } = person;
  const payer = person.providerFactsVerified
    ? homeBillingRenewingPayer(person)
    : null;
  // What the payer is charged for their plan, from the catalog (a store's own price may differ by region).
  const price = payer
    ? homeBillingCatalogPlans(locale).find((plan) => plan.id === payer.planId)
        ?.price
    : null;
  if (price) facts.push(t('homeGovernance.billing.sheets.perMonth', { price }));
  if (effective.endsAt !== null) {
    facts.push(
      t('homeGovernance.billing.person.ends', {
        date: formatHomeBillingDay(effective.endsAt, locale),
      }),
    );
  } else if (effective.planId !== null && !payer?.renews) {
    facts.push(t('homeGovernance.billing.person.noEndDate'));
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

/** Who the cancel action reaches: Polar's subscription, a Home grant, or nobody this Home can cancel. */
export function homeBillingCancelTarget(
  person: HomeBillingPersonGetResultV1,
): 'polar' | 'grant' | null {
  if (
    person.effective.source === 'polar' ||
    person.providerPlans.some((plan) => plan.source === 'polar')
  )
    return 'polar';
  if (person.effective.source === 'manual') return 'grant';
  return null;
}

const NUMBER = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);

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
  locale = getPreferredLanguage(),
): string {
  const metric = planQuotaMetricOf(meter);
  if (metric === 'voice_seconds') {
    return `+${t('homeGovernance.billing.timeline.minutes', { count: NUMBER(toDisplayUnits(metric, amount), locale) })}`;
  }
  return `+${NUMBER(amount, locale)}`;
}

/** A prepaid balance in its display unit: "140 min", "6.5 h". */
export function formatHomeBillingCreditAmount(
  meter: PrepaidCreditMeter,
  amount: number,
  locale = getPreferredLanguage(),
): string {
  const count = NUMBER(prepaidCreditToDisplay(meter, amount), locale);
  return meter === 'voice_seconds'
    ? t('homeGovernance.billing.timeline.minutes', { count })
    : t('homeGovernance.billing.timeline.hours', { count });
}

/** A credit correction as a signed figure: "+100 min", "−2 h". */
export function formatHomeBillingCreditChange(
  meter: PrepaidCreditMeter,
  amount: number,
  locale = getPreferredLanguage(),
): string {
  const display = NUMBER(
    Math.abs(prepaidCreditToDisplay(meter, amount)),
    locale,
  );
  const value =
    meter === 'voice_seconds'
      ? t('homeGovernance.billing.timeline.minutes', { count: display })
      : t('homeGovernance.billing.timeline.hours', { count: display });
  return `${amount < 0 ? '−' : '+'}${value}`;
}

export function isPrepaidCreditMeter(
  meter: string,
): meter is PrepaidCreditMeter {
  return meter === 'voice_seconds' || meter === 'sandbox_credits';
}
