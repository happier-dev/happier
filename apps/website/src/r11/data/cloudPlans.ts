import { PLANS_COPY } from '../../data/plansCopy';
import { substitute } from '../../i18n/rich';

/**
 * The website's one reading of the Happier Cloud plans catalog (packages/protocol/src/plans/happierCloudPlansCatalog.ts).
 * Every plan name, limit and price the site prints comes through here, so the site cannot drift from the app and server.
 *
 * Prerender only: page HTML modules (src/r11/pages/html/*.ts) import this, and client scripts read what that markup
 * carries (data attributes, text). Importing it from a client script would ship the catalog's schema validator.
 */
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as BASE_CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { AccountLimitsV1Schema, PlanPriceV1Schema, type AccountLimitsV1, type PlanDefinitionV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { planCompareFactIds, planFactAllowance, planPrintFactIds, type PlanFactId } from '@happier-dev/protocol/plans/planFactIds';
import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS } from '@happier-dev/protocol/sessions/organization/constants';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import type { FeaturesResponse } from '@happier-dev/protocol/features';

declare const __HAPPIER_PUBLIC_PLANS__: unknown;
declare const __HAPPIER_PUBLIC_PLANS_URL__: unknown;

/**
 * Where /plans reads today's availability (`?availability=true`, never cached): the Home this build published plans
 * from, or none when the build had no plans URL. Only the /plans page script reads it, from the markup.
 */
export const PLANS_AVAILABILITY_URL = (() => {
  const raw = typeof __HAPPIER_PUBLIC_PLANS_URL__ === 'string' ? __HAPPIER_PUBLIC_PLANS_URL__ : '';
  if (!raw) return null;
  try {
    const url = new URL(raw);
    url.searchParams.set('availability', 'true');
    return url.toString();
  } catch {
    return null;
  }
})();

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function publishedMonthlyPrices(raw: unknown) {
  return Array.isArray(raw) ? raw.flatMap(price => {
    const parsed = PlanPriceV1Schema.safeParse(price);
    return parsed.success && parsed.data.interval === BASE_CATALOG.billingInterval && parsed.data.currency === BASE_CATALOG.currency
      ? [parsed.data] : [];
  }) : [];
}

type PaidCloudPlanId = 'plus' | 'pro';
const paidPlans = BASE_CATALOG.config.plans.filter(
  (plan): plan is typeof plan & { id: PaidCloudPlanId } => plan.id === 'plus' || plan.id === 'pro',
);
const { free: freeAnalytics, plus: plusAnalytics, pro: proAnalytics, teamFree: teamFreeAnalytics, team: teamAnalyticsDefaults } = BASE_CATALOG.analytics;

const fallbackCatalog = {
  ...BASE_CATALOG,
  config: { ...BASE_CATALOG.config, plans: paidPlans, teams: null },
  team: null,
  teamLimits: null,
  analytics: { free: freeAnalytics, plus: plusAnalytics, pro: proAnalytics, teamFree: teamFreeAnalytics, team: null },
  hostedVoiceAvailable: false,
  publishedAddOns: { extraManagedServer: true, extraServerMonitors: true, voicePack: false },
};

/** Use live limits and prices. The offline catalog carries no public Team offer. */
export function catalogWithPublicLimits(raw: unknown) {
  if (!record(raw) || raw.v !== 1 || !Array.isArray(raw.plans)
    || !Number.isInteger(raw.graceDays) || (raw.graceDays as number) < 0) return fallbackCatalog;
  const base = AccountLimitsV1Schema.safeParse(raw.baseLimits);
  if (!base.success) return fallbackCatalog;
  const livePlans = new Map<string, Pick<PlanDefinitionV1, 'limits' | 'prices'>>();
  for (const entry of raw.plans) {
    if (!record(entry) || typeof entry.id !== 'string') return fallbackCatalog;
    if (!paidPlans.some(plan => plan.id === entry.id)) continue;
    const limits = AccountLimitsV1Schema.safeParse(entry.limits);
    if (!limits.success || livePlans.has(entry.id)) return fallbackCatalog;
    livePlans.set(entry.id, {
      limits: {
        ...limits.data,
        pinnedSessions: limits.data.pinnedSessions ?? SESSION_ORGANIZATION_MAX_PINNED_SESSIONS,
      },
      prices: publishedMonthlyPrices(entry.prices),
    });
  }
  const liveTeam = record(raw.teams) ? raw.teams : null;
  const liveAddOns = record(raw.addOns) ? raw.addOns : null;
  const hostedVoiceAvailable = record(raw.voiceFeatures)
    && readServerEnabledBit({ features: raw.voiceFeatures as FeaturesResponse['features'] }, 'voice.happierVoice') === true;
  const extraManagedServer = publishedMonthlyPrices([liveAddOns?.extraManagedServer])[0];
  const voicePack = liveAddOns?.voicePack;
  const catalogVoicePack = BASE_CATALOG.addOns.voicePack;
  const publishedAddOns = {
    extraManagedServer: extraManagedServer !== undefined,
    extraServerMonitors: publishedMonthlyPrices([liveAddOns?.extraServerMonitors]).length > 0,
    voicePack: hostedVoiceAvailable && record(voicePack)
      && voicePack.minutes === catalogVoicePack.minutes
      && voicePack.amountMinor === catalogVoicePack.amountMinor
      && voicePack.currency === catalogVoicePack.currency,
  };
  const backupVault = Array.isArray(liveAddOns?.backupVault) ? liveAddOns.backupVault.flatMap(tier => {
    if (!record(tier) || typeof tier.storageGb !== 'number' || tier.storageGb <= 0) return [];
    const price = PlanPriceV1Schema.safeParse(tier);
    return price.success && price.data.interval === 'month' && price.data.currency === BASE_CATALOG.currency
      ? [{ storageGb: tier.storageGb, amountMinor: price.data.amountMinor, interval: price.data.interval, currency: price.data.currency }]
      : [];
  }) : [];
  const freeSeats = liveTeam?.freeSeats;
  const teamPlan = paidPlans.find(plan => plan.id === liveTeam?.limitsFromPlanId);
  const publishedTeamLimits = AccountLimitsV1Schema.safeParse(liveTeam?.limits);
  const seatPrices = publishedMonthlyPrices(liveTeam?.seatPrices);
  const pooledEvents = liveTeam?.hostedAnalyticsEventsPerMonthPooled;
  const teamAnalytics = typeof pooledEvents === 'number' && Number.isInteger(pooledEvents) && pooledEvents >= 0 ? pooledEvents : 0;
  const teamOffer = typeof freeSeats === 'number' && Number.isInteger(freeSeats) && freeSeats >= 0
    && teamPlan && publishedTeamLimits.success && seatPrices[0]
    ? {
        freeSeats,
        limitsFromPlanId: teamPlan.id,
        limits: { ...publishedTeamLimits.data, pinnedSessions: publishedTeamLimits.data.pinnedSessions ?? SESSION_ORGANIZATION_MAX_PINNED_SESSIONS },
        seatPrices,
        hostedAnalyticsEventsPerMonthPooled: teamAnalytics,
      }
    : null;
  const events = (id: string, fallback: number) => livePlans.get(id)?.limits.hostedAnalyticsEventsPerMonth ?? fallback;
  return {
    ...BASE_CATALOG,
    publishedAddOns,
    hostedVoiceAvailable,
    addOns: {
      ...BASE_CATALOG.addOns,
      extraManagedServer: { ...BASE_CATALOG.addOns.extraManagedServer, amountMinor: extraManagedServer?.amountMinor ?? BASE_CATALOG.addOns.extraManagedServer.amountMinor },
      backupVault,
    },
    free: { ...BASE_CATALOG.free, limits: base.data },
    config: {
      ...BASE_CATALOG.config,
      graceDays: raw.graceDays as number,
      plans: paidPlans.flatMap(plan => {
        const published = livePlans.get(plan.id);
        return published ? [{
          ...plan,
          limits: published.limits,
          prices: published.prices,
        }] : [];
      }),
      teams: teamOffer,
    },
    team: teamOffer ? {
      billableRoles: BASE_CATALOG.team.billableRoles,
      freeMaxWorkspacesPerOwner: BASE_CATALOG.team.freeMaxWorkspacesPerOwner,
      maxFreeGuestsPerPaidSeat: BASE_CATALOG.team.maxFreeGuestsPerPaidSeat,
      freeMaxMembers: teamOffer.freeSeats,
      seatPriceMinor: teamOffer.seatPrices[0]!.amountMinor,
      includedManagedServers: teamOffer.limits.includedManagedServers ?? 0,
      voiceMinutesPerMemberPerMonth: teamOffer.limits.voiceMinutesPerMonth ?? 0,
    } : null,
    teamLimits: teamOffer?.limits ?? null,
    analytics: {
      free: { ...freeAnalytics, eventsPerMonth: base.data.hostedAnalyticsEventsPerMonth ?? freeAnalytics.eventsPerMonth },
      plus: { ...plusAnalytics, eventsPerMonth: events('plus', plusAnalytics.eventsPerMonth) },
      pro: { ...proAnalytics, eventsPerMonth: events('pro', proAnalytics.eventsPerMonth) },
      teamFree: { ...teamFreeAnalytics, eventsPerMonth: base.data.hostedAnalyticsEventsPerMonth ?? teamFreeAnalytics.eventsPerMonth },
      team: teamOffer ? { ...teamAnalyticsDefaults, eventsPerMonthPooled: teamAnalytics } : null,
    },
  };
}

export const CATALOG = catalogWithPublicLimits(
  typeof __HAPPIER_PUBLIC_PLANS__ === 'undefined' ? null : __HAPPIER_PUBLIC_PLANS__,
);
export const PUBLISHED_ADD_ONS = CATALOG.publishedAddOns;


const CURRENCY_NAME = { usd: 'US dollars' } as const;
export const CURRENCY_NAME_PLURAL = CURRENCY_NAME[CATALOG.currency];

/** 299 → "$2.99", 1900 → "$19", 100000 → "$1,000". */
export function money(minor: number, locale = 'en-US'): string {
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: CATALOG.currency.toUpperCase(),
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100);
}

/** 365 → "1 year", 60 → "60 days". */
export function retention(days: number | null, locale = 'en-US', noLimit = PLANS_COPY.noLimit): string {
  if (days === null) return noLimit;
  const years = days > 0 && days % 365 === 0;
  return new Intl.NumberFormat(locale, { style: 'unit', unit: years ? 'year' : 'day', unitDisplay: 'long' })
    .format(years ? days / 365 : days);
}

/** Decimal units, as the catalog defines them. */
export function storage(bytes: number | null, locale = 'en-US', noLimit = PLANS_COPY.noLimit): string {
  if (bytes === null) return noLimit;
  const gb = bytes >= 1_000_000_000;
  return new Intl.NumberFormat(locale, { style: 'unit', unit: gb ? 'gigabyte' : 'megabyte' })
    .format(bytes / (gb ? 1_000_000_000 : 1_000_000));
}

const count = (n: number) => new Intl.NumberFormat('en-US').format(n);

/** "Pro · Always-On" → the name and its qualifier, the way the app's plan header prints them. */
function splitName(name: string): { name: string; qualifier?: string } {
  const [head, ...rest] = name.split(' · ');
  return rest.length ? { name: head!, qualifier: rest.join(' · ') } : { name };
}

export type CloudPlanId = 'free' | PaidCloudPlanId | 'team';

export interface CloudPlanColumn {
  id: CloudPlanId;
  name: string;
  qualifier?: string;
  priceMinor: number | null;
  /** What the price is per. */
  per: string;
  limits: AccountLimitsV1;
  managedServers: number;
  /** Whether the website can advertise included voice minutes for this plan. */
  voiceIncluded: boolean;
  /** Facts that are per member on a Team. */
  perMember: boolean;
}

const plan = (id: string) => {
  const found = BASE_CATALOG.config.plans.find((p) => p.id === id);
  if (!found) throw new Error(`Happier Cloud catalog has no plan "${id}"`);
  return found;
};
const monthly = (
  prices: readonly { interval: string; amountMinor: number }[],
) => prices.find((price) => price.interval === CATALOG.billingInterval)?.amountMinor ?? null;

const teams = CATALOG.config.teams;
const team = CATALOG.team;
const teamLimits = CATALOG.teamLimits;

/** Voice is offered only while the production Home runs it. */
const includesVoice = (minutes: number | null | undefined) => CATALOG.hostedVoiceAvailable && (minutes ?? 0) > 0;

/** Free, the catalog's paid plans in order, then Team: the app's plan ladder. */
export const CLOUD_PLAN_COLUMNS: readonly CloudPlanColumn[] = [
  {
    id: 'free',
    ...splitName(CATALOG.free.name),
    priceMinor: CATALOG.free.amountMinor,
    per: 'forever',
    limits: CATALOG.free.limits,
    managedServers: CATALOG.free.limits.includedManagedServers ?? 0,
    voiceIncluded: includesVoice(CATALOG.free.limits.voiceMinutesPerMonth),
    perMember: false,
  },
  ...CATALOG.config.plans.map((p) => ({
    id: p.id,
    ...splitName(p.name),
    priceMinor: monthly(p.prices),
    per: 'a month',
    limits: p.limits,
    managedServers: p.limits.includedManagedServers ?? 0,
    voiceIncluded: includesVoice(p.limits.voiceMinutesPerMonth),
    perMember: false,
  })),
  ...(team && teamLimits ? [{
    id: 'team',
    name: 'Team',
    priceMinor: team.seatPriceMinor,
    per: 'a seat a month',
    limits: teamLimits,
    managedServers: team.includedManagedServers,
    voiceIncluded: includesVoice(team.voiceMinutesPerMemberPerMonth),
    perMember: true,
  } satisfies CloudPlanColumn] : []),
];

export const PRO_PLAN_NAME = plan('pro').name;
export const TEAM_LIMITS_PLAN_NAME = teams ? plan(teams.limitsFromPlanId).name : null;

export interface PlanFactValue {
  value: string;
  sub?: string;
}

export interface PlanFact {
  id: string;
  label: string;
  sub?: string;
  /** Shown at rest; the rest open with "Compare every limit", as in the app. */
  core: boolean;
  value: (column: CloudPlanColumn) => PlanFactValue;
}

interface AnalyticsAllowance {
  eventsPerMonth: number;
  retentionDays: number;
}

export type CloudAnalyticsAllowances = Record<Exclude<CloudPlanId, 'team'> | 'teamFree', AnalyticsAllowance> & {
  team: { eventsPerMonthPooled: number; retentionDays: number } | null;
};

const formatFacts = (analytics: CloudAnalyticsAllowances, copy: typeof PLANS_COPY, locale: string) => {
  const formatCount = new Intl.NumberFormat(locale);
  const count = (n: number) => formatCount.format(n);
  const history = (days: number | null) => retention(days, locale, copy.noLimit);
  const files = (bytes: number | null) => storage(bytes, locale, copy.noLimit);
  const selfHost = { value: copy.selfHost };
  const extraServer = money(CATALOG.addOns.extraManagedServer.amountMinor, locale);

  function analyticsFact(events: number, days: number, pooled = false): PlanFactValue {
    if (events === 0) return selfHost;
    return {
      value: substitute(pooled ? copy.analyticsPooledEvents : copy.analyticsEvents, { count: count(events) }),
      sub: substitute(copy.retentionDetail, { retention: history(days) }),
    };
  }

  /** The count a plan prints for a numeric capacity: the number, or "No limit" where the plan sets none. */
  const capacity = (value: number | null | undefined): PlanFactValue => ({ value: typeof value === 'number' ? count(value) : copy.noLimit });
  /** A hosted allowance: the number a plan runs for you, or "Self-host" where it runs none. */
  const hosted = (value: number | null | undefined): PlanFactValue => (planFactAllowance(value) > 0 ? { value: count(value!) } : selfHost);
  const perMonth = (value: number | null | undefined): PlanFactValue => (planFactAllowance(value) > 0 ? { value: substitute(copy.perMonth, { count: count(value!) }) } : selfHost);
  const perMember = (c: CloudPlanColumn, fact: PlanFactValue): PlanFactValue => (c.perMember ? { ...fact, sub: copy.perMember } : fact);

  /**
   * How each fact reads. WHICH facts a set of plans carries, and their order, is the protocol's
   * (`planFactIds.ts`, the same owner the app's ladder reads); this record only names and formats them, so a limit the
   * protocol adds is a type error here until the site words it.
   */
  return {
    history: { label: copy.sessionHistory, sub: copy.afterLastActivity, value: (c) => ({ value: history(c.limits.sessionRetentionDays) }) },
    files: { label: copy.files, value: (c) => ({ value: files(c.limits.artifactStorageBytes) }) },
    pins: { label: copy.pins, value: (c) => ({ value: c.limits.pinnedSessions === null ? copy.noLimit : count(c.limits.pinnedSessions) }) },
    servers: {
      label: copy.managedServers,
      sub: copy.managedOnProvider,
      value: (c) => (c.managedServers > 0 ? { value: substitute(copy.included, { count: count(c.managedServers) }),
        ...(PUBLISHED_ADD_ONS.extraManagedServer && { sub: substitute(copy.extraServerPrice, { price: extraServer }) }) } : selfHost),
    },
    cloudComputers: {
      label: copy.cloudComputers,
      sub: copy.cloudComputersCounted,
      value: (c) => {
        const hours = planFactAllowance(c.limits.cloudComputerHoursPerMonth);
        return hours > 0
          ? {
              value: substitute(copy.cloudComputerHours, { count: count(hours) }),
              sub: [c.perMember ? copy.perPaidMember : '', copy.previewMayChange].filter(Boolean).join(' · '),
            }
          : { value: copy.notIncluded };
      },
    },
    voice: {
      label: 'Happier Voice',
      sub: copy.dictationAnyPlan,
      value: (c) =>
        c.voiceIncluded
          ? {
              value: substitute(copy.monthlyVoiceMinutes, { count: count(c.limits.voiceMinutesPerMonth!) }),
              sub: c.perMember ? copy.perPaidMember : undefined,
            }
          : { value: copy.dictationOwn },
    },
    subagents: { label: copy.subagentTranscripts, value: (c) => ({ value: history(c.limits.subagentRetentionDays) }) },
    toolOutputs: { label: copy.toolOutputs, value: (c) => ({ value: history(c.limits.toolOutputRetentionDays ?? null) }) },
    machines: { label: copy.connectedMachines, value: (c) => perMember(c, capacity(c.limits.registeredPersistentMachinesMax)) },
    agents: { label: copy.agentsAtOnce, value: (c) => perMember(c, capacity(c.limits.concurrentInteractiveRuns)) },
    alwaysOnEvents: { label: copy.alwaysOnEvents, value: (c) => perMember(c, perMonth(c.limits.hostedIngressEventsPerMonth)) },
    monitors: { label: copy.serverMonitors, value: (c) => hosted(c.limits.includedServerMonitors) },
    voiceSessions: { label: copy.voiceAtOnce, value: (c) => c.voiceIncluded ? hosted(c.limits.voiceConcurrentSessions) : selfHost },
    automationRuns: { label: copy.automationRunsAtOnce, value: (c) => hosted(c.limits.automationConcurrentRuns) },
    analytics: {
      label: copy.hostedProductAnalytics,
      value: (c) => {
        const allowance = analytics[c.id];
        if (!allowance) return selfHost;
        if ('eventsPerMonth' in allowance) {
          return analyticsFact(allowance.eventsPerMonth, allowance.retentionDays);
        }
        const paid = analyticsFact(allowance.eventsPerMonthPooled, allowance.retentionDays, true);
        const free = analyticsFact(analytics.teamFree.eventsPerMonth, analytics.teamFree.retentionDays);
        const freeDetail = free.sub ? `${free.value}, ${free.sub}` : free.value;
        return { value: paid.value, sub: [paid.sub, free.value === selfHost.value ? '' : substitute(copy.teamFreeDetail, { detail: freeDetail })].filter(Boolean).join(' · ') };
      },
    },
    crawl: { label: copy.crawlPages, sub: copy.growthSiteAudits, value: (c) => perMonth(c.limits.growthCrawlPagesPerMonth) },
    searchConsole: { label: copy.searchConsoleSyncs, sub: copy.searchPerformanceImports, value: (c) => perMonth(c.limits.growthGscSyncsPerMonth) },
    social: { label: copy.socialJobs, sub: copy.scheduledPosts, value: (c) => perMonth(c.limits.growthSocialJobsPerMonth) },
  } satisfies Record<PlanFactId, Omit<PlanFact, 'id' | 'core'>>;
};

/**
 * The rows every column prints: the facts all plans print the same way, then, behind "Compare every limit", every
 * other limit the catalog carries. Which rows, and their order, come from the protocol's plan fact owner.
 */
export const planFacts = (
  analytics: CloudAnalyticsAllowances,
  copy: typeof PLANS_COPY = PLANS_COPY,
  locale = 'en-US',
): readonly PlanFact[] => {
  // Hosted Voice has no row while the production Home doesn't run it.
  const all = CLOUD_PLAN_COLUMNS.map((c) => (CATALOG.hostedVoiceAvailable ? c.limits : { ...c.limits, voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 }));
  const describe = formatFacts(analytics, copy, locale);
  const printed = planPrintFactIds(all);
  const rest = planCompareFactIds(all).filter((id) => !printed.includes(id));
  return [...printed.map((id) => ({ id, core: true, ...describe[id] })), ...rest.map((id) => ({ id, core: false, ...describe[id] }))];
};

/** The Supporter Pack and the Company / Self-Hosted Server pass, for /plans, /open and /supporters. */
export const SUPPORTER_FROM = money(
  CATALOG.addOns.supporterPack.minimumAmountMinor,
);
export const COMPANY_PASS = money(
  CATALOG.addOns.companySupporterPass.amountMinor,
);

/** Voice packs: "$12" for 200 minutes. */
export const VOICE_PACK = {
  price: money(CATALOG.addOns.voicePack.amountMinor),
  minutes: count(CATALOG.addOns.voicePack.minutes),
};

export const EXTRA_SERVER = money(
  CATALOG.addOns.extraManagedServer.amountMinor,
);
export const BACKUP_VAULT = CATALOG.addOns.backupVault.map((tier) => ({
  price: money(tier.amountMinor),
  storage: `${tier.storageGb} GB`,
}));

/** Monthly prices for page copy and the navigation island's props. */
export function planTeaserPrice(id: PaidCloudPlanId, locale?: string) {
  const price = CLOUD_PLAN_COLUMNS.find(column => column.id === id)?.priceMinor ?? null;
  return price === null ? null : money(price, locale);
}

export const PLUS_PRICE = planTeaserPrice('plus');

export const TEAM_SEAT_PRICE = team ? money(team.seatPriceMinor) : null;
export const TEAM_SEAT_BILLING = team ? `Every active ${new Intl.ListFormat('en', { type: 'conjunction' }).format(team.billableRoles)} has a paid seat. Guests are free, up to ${team.maxFreeGuestsPerPaidSeat} per seat.` : null;
export const TEAM_PRICING_SUMMARY = team ? `Team Free covers up to ${team.freeMaxMembers} people, including guests, in ${team.freeMaxWorkspacesPerOwner} workspace per owner. Paid Teams pay ${TEAM_SEAT_PRICE} per active owner, admin or member per month. Guests are free, up to ${team.maxFreeGuestsPerPaidSeat} per seat.` : null;
