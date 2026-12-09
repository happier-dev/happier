import type {
  AccountPlanResponseV1,
  AlwaysOnOfferV1,
  PlanDefinitionV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

/** A formatted amount and its corresponding monthly price in minor currency units. */
export type AlwaysOnPrice = Readonly<{
  amount: string;
  amountMinor: number;
  currency: string;
}>;

type ManagedServerEnrollments = Pick<AlwaysOnOfferV1['managedServers'], 'enrolledMachines' | 'repairAccessSupported'>;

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
      /** The monthly price of the Home’s configured Always-On plan; null when it lists no monthly price. */
      price: AlwaysOnPrice | null;
      includedManagedServers: number;
      includedServerMonitors: number;
      managedServerCapacity: number;
      /** The plan that carries Always-On ("Pro"), as the Home names it; null when the Home names none. */
      planName: string | null;
      /** That plan's offer id, which its checkout opens; null when the Home lists no such plan (or it is already active). */
      planId: string | null;
      /** Machines the Home looks after for this Account now; null when the Home does not report it. */
      activeManagedServers: number | null;
      /** One more managed server per month, from the Home's add-on config; null when not sold. */
      extraServerPrice: AlwaysOnPrice | null;
      /** Managed servers bought on top of the plan's included ones; an add-on change sets this total. */
      managedServerAddOnUnits: number;
      /** One pack of cloud checks per month, from the Home's add-on config; null when not sold. */
      checkPack: Readonly<{ checks: number; price: AlwaysOnPrice }> | null;
      /** Cloud checks the Home runs for this Account now; null when the Home does not report it. */
      activeServerMonitors: number | null;
      /** Cloud checks this Account may run: the plan's plus every pack bought; 0 while Always-On is for sale. */
      serverMonitorCapacity: number;
      /** Packs of cloud checks bought on top of the plan; an add-on change sets this total. */
      serverMonitorAddOnUnits: number;
      /** The plan's other advantages, from its limits; a fact the plan does not set is left out. */
      voiceMinutesPerMonth: number | null;
      machines: number | null;
      agentsAtOnce: number | null;
    }> & ManagedServerEnrollments
  | Readonly<{ kind: 'selfHosted'; homeName: string }> & ManagedServerEnrollments;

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

function positive(value: number | null | undefined): number | null {
  return typeof value === 'number' && value > 0 ? value : null;
}

function minorPrice(amountMinor: number | null | undefined, currency: string | null | undefined, locale: string | undefined): AlwaysOnPrice | null {
  if (amountMinor == null || amountMinor <= 0 || !currency) return null;
  return { amount: formatMinorAmount(amountMinor, currency, locale), amountMinor, currency };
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

const MINOR_AMOUNT_FORMATTER_CACHE_MAX = 64;
let cachedMinorAmountNumberFormatCtor: typeof Intl.NumberFormat | null = null;
const minorAmountFormatters = new Map<string, Intl.NumberFormat | null>();

function getMinorAmountFormatter(
  currency: string,
  whole: boolean,
  locale: string | undefined,
): Intl.NumberFormat | null {
  const NumberFormatCtor = typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function'
    ? Intl.NumberFormat
    : null;
  if (NumberFormatCtor === null) {
    if (cachedMinorAmountNumberFormatCtor !== null) {
      cachedMinorAmountNumberFormatCtor = null;
      minorAmountFormatters.clear();
    }
    return null;
  }
  if (cachedMinorAmountNumberFormatCtor !== NumberFormatCtor) {
    cachedMinorAmountNumberFormatCtor = NumberFormatCtor;
    minorAmountFormatters.clear();
  }
  const key = `${locale ?? ''}\u001f${currency}\u001f${whole ? '0' : '2'}`;
  if (minorAmountFormatters.has(key)) {
    return minorAmountFormatters.get(key) ?? null;
  }
  let formatter: Intl.NumberFormat | null;
  try {
    formatter = new NumberFormatCtor(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    });
  } catch {
    formatter = null;
  }
  if (minorAmountFormatters.size >= MINOR_AMOUNT_FORMATTER_CACHE_MAX) {
    const oldest = minorAmountFormatters.keys().next().value;
    if (oldest !== undefined) minorAmountFormatters.delete(oldest);
  }
  minorAmountFormatters.set(key, formatter);
  return formatter;
}

/** Whole amounts drop their cents. */
export function formatMinorAmount(
  amountMinor: number,
  currency: string,
  locale?: string,
): string {
  const whole = amountMinor % 100 === 0;
  const formatter = getMinorAmountFormatter(currency, whole, locale);
  if (formatter) {
    try {
      return formatter.format(amountMinor / 100);
    } catch {
      // Fall back to deterministic numeric formatting below.
    }
  }
  return `${(amountMinor / 100).toFixed(whole ? 0 : 2)} ${currency}`;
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
  const homeOffer = plan.offers?.alwaysOn;
  const homeName = homeOffer?.homeName ?? input.homeName;
  const enrolledMachines = homeOffer?.managedServers.enrolledMachines;
  const enrollment = {
    ...(enrolledMachines === undefined ? {} : { enrolledMachines }),
    ...(homeOffer?.managedServers.repairAccessSupported === true ? { repairAccessSupported: true as const } : {}),
  };
  if (homeOffer?.homeKind === 'self_hosted') return { kind: 'selfHosted', homeName, ...enrollment };
  const plans = plan.offers?.plans ?? [];
  if (!homeOffer && plans.length === 0) return { kind: 'selfHosted', homeName };
  // Older typed offers identify the checkout by their published monthly price only.
  const offerId = homeOffer?.alwaysOn.planId;
  const legacyMatches = offerId === undefined ? plans.filter(definition => includesAlwaysOn(definition.limits)
    && (!homeOffer || definition.prices.some(price => price.interval === 'month'
      && price.amountMinor === homeOffer.alwaysOn.monthlyPriceCents
      && price.currency === homeOffer.alwaysOn.currency))) : [];
  const offered = offerId !== undefined ? plans.find(definition => definition.id === offerId)
    : homeOffer && legacyMatches.length !== 1 ? undefined : legacyMatches[0];
  // `included` (a Team or grant carries it) reads as Active: nothing is for sale.
  const active = homeOffer ? homeOffer.alwaysOn.status !== 'available' : includesAlwaysOn(plan.limits);
  if (!homeOffer && !offered && !active) return ALWAYS_ON_OFFER_UNAVAILABLE;
  const allowances = active ? plan.limits : offered?.limits;
  const includedManagedServers = allowance(active ? homeOffer?.managedServers.included ?? allowances?.includedManagedServers : allowances?.includedManagedServers);
  const includedServerMonitors = allowance(active ? homeOffer?.serverMonitors.included ?? allowances?.includedServerMonitors : allowances?.includedServerMonitors);
  const amountMinor = homeOffer?.alwaysOn.monthlyPriceCents;
  const currency = homeOffer?.alwaysOn.currency;
  const price = homeOffer
    ? amountMinor != null && currency ? { amount: formatMinorAmount(amountMinor, currency, input.locale), amountMinor, currency } : null
    : offered ? monthlyPrice(offered, input.locale) : null;
  return {
    kind: 'hosted',
    homeName,
    ...enrollment,
    status: active ? 'active' : 'available',
    price,
    includedManagedServers,
    includedServerMonitors,
    managedServerCapacity: active
      ? plan.limits.managedServers ?? includedManagedServers + (homeOffer?.managedServers.addOnUnits ?? 0)
      : 0,
    planName: (active ? plan.plan?.name : offered?.name) ?? offered?.name ?? null,
    planId: active ? null : offered?.id ?? null,
    activeManagedServers: homeOffer ? homeOffer.managedServers.active : null,
    extraServerPrice: minorPrice(homeOffer?.managedServers.unitPriceCents, currency, input.locale),
    managedServerAddOnUnits: homeOffer?.managedServers.addOnUnits ?? 0,
    activeServerMonitors: homeOffer?.serverMonitors.active ?? null,
    serverMonitorCapacity: active
      ? plan.limits.serverMonitors ?? includedServerMonitors
        + (homeOffer?.serverMonitors.addOnUnits ?? 0) * (homeOffer?.serverMonitors.addOnPackSize ?? 0)
      : 0,
    serverMonitorAddOnUnits: homeOffer?.serverMonitors.addOnUnits ?? 0,
    checkPack: (() => {
      const packPrice = minorPrice(homeOffer?.serverMonitors.packPriceCents, currency, input.locale);
      return homeOffer && packPrice ? { checks: homeOffer.serverMonitors.addOnPackSize, price: packPrice } : null;
    })(),
    voiceMinutesPerMonth: positive(allowances?.voiceMinutesPerMonth),
    machines: positive(allowances?.registeredPersistentMachinesMax),
    agentsAtOnce: positive(allowances?.concurrentInteractiveRuns),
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
 * The Home counts Machine enrollments. Self-hosted Homes and Accounts with spare capacity need nothing.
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
  if (input.activeManagedServers < offer.managedServerCapacity)
    return { kind: 'none' };
  return {
    kind: 'extraServer',
    included: offer.includedManagedServers,
    nextOrdinal: input.activeManagedServers + 1,
    addOnPrice: input.extraServerPrice === undefined ? offer.extraServerPrice : input.extraServerPrice,
  };
}

/** How many cloud checks an Account with Always-On runs, out of how many, and whether one more needs a pack. */
export type CloudCheckUsage = Readonly<{ used: number; capacity: number; full: boolean }>;

/** Null unless Always-On is active on a hosted Home that reports its count (nothing is counted while it is for sale). */
export function resolveCloudCheckUsage(offer: AlwaysOnOffer): CloudCheckUsage | null {
  if (offer.kind !== 'hosted' || offer.status !== 'active' || offer.activeServerMonitors === null) return null;
  const used = offer.activeServerMonitors;
  return { used, capacity: offer.serverMonitorCapacity, full: used >= offer.serverMonitorCapacity };
}
