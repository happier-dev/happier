import type {
  AccountPlanResponseV1,
  PlanDefinitionV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

/** A price as the price line draws it: the amount ("$15") and its quiet unit, which the presenter adds. */
export type AlwaysOnPrice = Readonly<{
  amount: string;
  amountMinor: number;
  currency: string;
}>;

/**
 * The one Always-On offer every surface reads (Channels, Monitoring, the managed-server billing block, the wake
 * view). It is derived from the active Home's `GET /v1/account/plan` and nothing else, so no surface names a Home,
 * a price or a plan of its own.
 *
 * - `selfHosted`: the Home configures no plans (`offers.plans` empty or absent). Always-On runs on the person's own
 *   server with no price and no perks list.
 * - `hosted`: the Home sells a plan that includes Always-On allowances (managed servers or server-polled checks).
 *   `active` when the Account's current limits already carry them.
 * - `unavailable`: the plan is not read yet, or the Home sells no plan with Always-On. Surfaces offer only
 *   "On a machine".
 */
export type AlwaysOnOffer =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{
      kind: 'hosted';
      homeName: string;
      status: 'available' | 'active';
      /** The monthly price of the lowest plan that includes Always-On; null when it lists no monthly price. */
      price: AlwaysOnPrice | null;
      includedManagedServers: number;
      includedServerMonitors: number;
    }>
  | Readonly<{ kind: 'selfHosted'; homeName: string }>;

export const ALWAYS_ON_OFFER_UNAVAILABLE: AlwaysOnOffer = Object.freeze({
  kind: 'unavailable',
});

type Limits = AccountPlanResponseV1['limits'];

function allowance(value: number | null | undefined): number {
  return typeof value === 'number' && value > 0 ? value : 0;
}

/**
 * On a Home that sells plans, spend-bearing allowances never fail open: `null` or absent means not included
 * (`AccountLimitsV1Schema`). The self-hosted reading of `null` (unlimited) is decided above by the empty plan list.
 */
function includesAlwaysOn(limits: Limits): boolean {
  return (
    allowance(limits.includedManagedServers) > 0 ||
    allowance(limits.includedServerMonitors) > 0
  );
}

function monthlyPrice(
  plan: PlanDefinitionV1,
  locale: string | undefined,
): AlwaysOnPrice | null {
  const price = plan.prices.find((entry) => entry.interval === 'month');
  if (!price) return null;
  return {
    amount: formatMinorAmount(price.amountMinor, price.currency, locale),
    amountMinor: price.amountMinor,
    currency: price.currency,
  };
}

/** Whole amounts drop their cents ("$15"); others keep them ("$4.50"). */
export function formatMinorAmount(
  amountMinor: number,
  currency: string,
  locale?: string,
): string {
  const whole = amountMinor % 100 === 0;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(amountMinor / 100);
  } catch {
    return `${(amountMinor / 100).toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

export function resolveAlwaysOnOffer(
  input: Readonly<{
    plan: AccountPlanResponseV1 | null;
    /** The active Home's display name, as the Home chooser names it. */
    homeName: string;
    locale?: string;
  }>,
): AlwaysOnOffer {
  const { plan } = input;
  if (plan === null) return ALWAYS_ON_OFFER_UNAVAILABLE;
  const plans = plan.offers?.plans ?? [];
  if (plans.length === 0)
    return { kind: 'selfHosted', homeName: input.homeName };
  // `plans` is ordered lowest to highest: the first plan with Always-On allowances is the one to offer.
  const offered = plans.find((definition) =>
    includesAlwaysOn(definition.limits),
  );
  const active = includesAlwaysOn(plan.limits);
  if (!offered && !active) return ALWAYS_ON_OFFER_UNAVAILABLE;
  const allowances = active ? plan.limits : offered!.limits;
  return {
    kind: 'hosted',
    homeName: input.homeName,
    status: active ? 'active' : 'available',
    price: offered ? monthlyPrice(offered, input.locale) : null,
    includedManagedServers: allowance(allowances.includedManagedServers),
    includedServerMonitors: allowance(allowances.includedServerMonitors),
  };
}

/** What a managed-server deploy needs before it can run on this Home. */
export type ManagedServerBillingState =
  | Readonly<{ kind: 'none' }>
  | Readonly<{
      kind: 'requiresAlwaysOn';
      price: AlwaysOnPrice | null;
      includedManagedServers: number;
      includedServerMonitors: number;
    }>
  | Readonly<{
      kind: 'extraServer';
      included: number;
      nextOrdinal: number;
      addOnPrice: AlwaysOnPrice | null;
    }>;

/**
 * Coding machines and sandboxes are always free; only a Machine hosting a deployment environment counts. Self-hosted
 * Homes and Accounts under their allowance need nothing.
 */
export function resolveManagedServerBilling(
  input: Readonly<{
    offer: AlwaysOnOffer;
    activeManagedServers: number;
    /** The monthly price of one extra managed server, from the billing owner; null until the Home lists it. */
    extraServerPrice?: AlwaysOnPrice | null;
  }>,
): ManagedServerBillingState {
  const { offer } = input;
  if (offer.kind !== 'hosted') return { kind: 'none' };
  if (offer.status === 'available') {
    return {
      kind: 'requiresAlwaysOn',
      price: offer.price,
      includedManagedServers: offer.includedManagedServers,
      includedServerMonitors: offer.includedServerMonitors,
    };
  }
  if (input.activeManagedServers < offer.includedManagedServers)
    return { kind: 'none' };
  return {
    kind: 'extraServer',
    included: offer.includedManagedServers,
    nextOrdinal: input.activeManagedServers + 1,
    addOnPrice: input.extraServerPrice ?? null,
  };
}
