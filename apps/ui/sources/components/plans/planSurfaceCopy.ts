import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import type { AccountLimitsV1, AccountPlanResponseV1, PlanDefinitionV1, PlanPriceV1 } from '@happier-dev/protocol';
import { countSupporterMonths } from '@happier-dev/protocol/plans/supporterV1';

import { showsHostedPrices, type CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/**
 * The one copy and formatting owner for the Plans & Supporter surfaces (plan 04).
 *
 * Every number shown on these surfaces comes from `GET /v1/account/plan`: this module formats what
 * the server sent and never supplies a price, a period or a limit of its own.
 */

const FREE_COLUMN_ID = 'free';

export function formatPlanCheckoutError(result: Exclude<CheckoutOpenResult, 'opened'>): string {
    switch (result) {
        case 'store_subscription_active': return t('planSurface.storeSubscriptionActive');
        case 'polar_subscription_active': return t('planSurface.webSubscriptionActive');
        case 'unavailable': return t('planSurface.checkoutUnavailable');
        case 'failed': return t('planSurface.checkoutOpenFailed');
        case 'plan_capacity_reached': return t('planSurface.planFullRefusal');
    }
}

export function planCheckoutActionFailure(errorCode: string | undefined): Exclude<CheckoutOpenResult, 'opened'> {
    if (errorCode === 'store_subscription_active' || errorCode === 'polar_subscription_active' || errorCode === 'plan_capacity_reached') return errorCode;
    return errorCode === 'checkout_unavailable' ? 'unavailable' : 'failed';
}

export function formatPlanCheckoutActionError(errorCode: string | undefined): string {
    return formatPlanCheckoutError(planCheckoutActionFailure(errorCode));
}

/** What the Restore purchases control says for a `billing.restore` refusal: the store's own outcome, else a check failure. */
export function formatPlanRestoreActionError(errorCode: string | undefined): string {
    return errorCode === 'billing_restore_unavailable' ? t('planSurface.restoreUnavailable') : t('planSurface.checkFailed');
}

export type PlanLadderColumn = Readonly<{
    id: string;
    name: string;
    /** Null for the base tier, which costs nothing. */
    price: PlanPriceV1 | null;
    limits: AccountLimitsV1;
    current: boolean;
    /** The Home takes no new subscriptions on this plan ("Beta full"); its subscribers keep it. */
    full: boolean;
}>;

export function monthlyPrice(plan: Pick<PlanDefinitionV1, 'prices'>): PlanPriceV1 | null {
    return plan.prices.find((price) => price.interval === 'month') ?? null;
}


/**
 * The comparison drawn in "Keep more": Free (only when the server publishes base limits) followed by
 * the offered plans in the server's order, low to high. An offer the server did not send is absent.
 */
export function buildPlanLadder(params: Readonly<{
    baseLimits: AccountLimitsV1 | null;
    plans: readonly PlanDefinitionV1[];
    currentPlanId: string | null;
}>): PlanLadderColumn[] {
    const columns: PlanLadderColumn[] = [];
    if (params.baseLimits) {
        columns.push({
            id: FREE_COLUMN_ID,
            name: t('planSurface.free'),
            price: null,
            limits: params.baseLimits,
            current: params.currentPlanId === null,
            full: false,
        });
    }
    for (const plan of params.plans) {
        columns.push({
            id: plan.id,
            name: plan.name,
            price: monthlyPrice(plan),
            limits: plan.limits,
            current: plan.id === params.currentPlanId,
            full: plan.full === true,
        });
    }
    return columns;
}

export type PlanFactId =
    | 'history'
    | 'subagents'
    | 'toolOutputs'
    | 'pins'
    | 'files'
    | 'machines'
    | 'agents'
    | 'servers'
    | 'monitors'
    | 'voice'
    | 'voiceSessions'
    | 'automationRuns'
    | 'alwaysOnEvents'
    | 'analytics'
    | 'crawl'
    | 'searchConsole'
    | 'social';

/**
 * One plan fact, read from a column's limits: `key` is the leader's short key, `title` the comparison row's name and
 * `limit` the one limit it reads, so a surface that edits limits (the Home's Plans page) finds the fact's field.
 */
export type PlanFact = Readonly<{
    id: PlanFactId;
    limit: keyof AccountLimitsV1;
    key: string;
    title: string;
    value: (limits: AccountLimitsV1) => string;
}>;

/** A spend-bearing allowance: a positive number is what Happier runs for you; none means you run it yourself. */
function allowance(value: number | null | undefined): number {
    return typeof value === 'number' && value > 0 ? value : 0;
}

function formatAllowance(value: number | null | undefined, locale?: string): string {
    const count = allowance(value);
    return count > 0 ? formatWithCachedNumberFormatter(count, locale) : t('planSurface.selfHost');
}

/** A monthly hosted allowance: "25,000/mo", or self-host where the plan runs none of it. */
function formatMonthlyAllowance(value: number | null | undefined, locale?: string): string {
    const count = allowance(value);
    return count > 0 ? t('planSurface.perMonthCount', { count: formatWithCachedNumberFormatter(count, locale) }) : t('planSurface.selfHost');
}

/** A capacity that is not a spend-bearing service: a number, or no limit where the server sets none. */
function formatCapacity(value: number | null | undefined, locale?: string): string {
    return typeof value === 'number' ? formatWithCachedNumberFormatter(value, locale) : t('planSurface.noLimit');
}

/** Built per call, so a language change reaches the keys and titles. One list for the ladder, "What changes" and the Home's Plans page. */
export function planFacts(): Readonly<Record<PlanFactId, PlanFact>> {
    return {
    history: { id: 'history', limit: 'sessionRetentionDays', key: t('planSurface.factHistory'), title: t('planSurface.ladderSessions'), value: (limits) => formatRetentionPeriod(limits.sessionRetentionDays) },
    subagents: { id: 'subagents', limit: 'subagentRetentionDays', key: t('planSurface.factSubagents'), title: t('planSurface.ladderSubagents'), value: (limits) => formatRetentionPeriod(limits.subagentRetentionDays) },
    toolOutputs: { id: 'toolOutputs', limit: 'toolOutputRetentionDays', key: t('planSurface.factToolOutputs'), title: t('planSurface.ladderToolOutputs'), value: (limits) => formatRetentionPeriod(limits.toolOutputRetentionDays) },
    pins: { id: 'pins', limit: 'pinnedSessions', key: t('planSurface.factPins'), title: t('planSurface.ladderPins'), value: (limits) => formatPinLimit(limits.pinnedSessions) },
    files: { id: 'files', limit: 'artifactStorageBytes', key: t('planSurface.factFiles'), title: t('planSurface.ladderFiles'), value: (limits) => formatStorageLimit(limits.artifactStorageBytes) },
    machines: { id: 'machines', limit: 'registeredPersistentMachinesMax', key: t('planSurface.factMachines'), title: t('planSurface.ladderMachines'), value: (limits) => formatCapacity(limits.registeredPersistentMachinesMax) },
    agents: { id: 'agents', limit: 'concurrentInteractiveRuns', key: t('planSurface.factAgents'), title: t('planSurface.ladderAgentsAtOnce'), value: (limits) => formatCapacity(limits.concurrentInteractiveRuns) },
    alwaysOnEvents: { id: 'alwaysOnEvents', limit: 'hostedIngressEventsPerMonth', key: t('planSurface.factAlwaysOnEvents'), title: t('planSurface.ladderAlwaysOnEvents'), value: (limits) => formatMonthlyAllowance(limits.hostedIngressEventsPerMonth) },
    analytics: { id: 'analytics', limit: 'hostedAnalyticsEventsPerMonth', key: t('planSurface.factAnalytics'), title: t('planSurface.ladderAnalytics'), value: (limits) => formatMonthlyAllowance(limits.hostedAnalyticsEventsPerMonth) },
    servers: { id: 'servers', limit: 'includedManagedServers', key: t('planSurface.factServers'), title: t('planSurface.ladderServers'), value: (limits) => formatAllowance(limits.includedManagedServers) },
    monitors: { id: 'monitors', limit: 'includedServerMonitors', key: t('planSurface.factMonitors'), title: t('planSurface.ladderMonitors'), value: (limits) => formatAllowance(limits.includedServerMonitors) },
    voice: {
        id: 'voice',
        limit: 'voiceMinutesPerMonth',
        key: t('planSurface.factVoice'),
        title: t('planSurface.ladderVoice'),
        value: (limits) => {
            const minutes = allowance(limits.voiceMinutesPerMonth);
            return minutes > 0 ? t('planSurface.voiceMinutesPerMonth', { count: minutes }) : t('planSurface.voiceOwnKey');
        },
    },
    voiceSessions: { id: 'voiceSessions', limit: 'voiceConcurrentSessions', key: t('planSurface.factVoiceSessions'), title: t('planSurface.ladderVoiceSessions'), value: (limits) => formatAllowance(limits.voiceConcurrentSessions) },
    automationRuns: { id: 'automationRuns', limit: 'automationConcurrentRuns', key: t('planSurface.factAutomationRuns'), title: t('planSurface.ladderAutomationRuns'), value: (limits) => formatAllowance(limits.automationConcurrentRuns) },
    // Growth's monthly allowances, named as the quota rows name them.
    crawl: { id: 'crawl', limit: 'growthCrawlPagesPerMonth', key: t('planSurface.factCrawl'), title: t('planSurface.quota.crawl'), value: (limits) => formatMonthlyAllowance(limits.growthCrawlPagesPerMonth) },
    searchConsole: { id: 'searchConsole', limit: 'growthGscSyncsPerMonth', key: t('planSurface.factSearchConsole'), title: t('planSurface.quota.searchConsole'), value: (limits) => formatMonthlyAllowance(limits.growthGscSyncsPerMonth) },
    social: { id: 'social', limit: 'growthSocialJobsPerMonth', key: t('planSurface.factSocial'), title: t('planSurface.quota.social'), value: (limits) => formatMonthlyAllowance(limits.growthSocialJobsPerMonth) },
    };
}

/**
 * Who a Happier Cloud plan is for, the line under its price (plans-system r2), so a ladder whose base tier reads
 * "No limit" never looks like paying for less. Keyed by the Cloud catalog's plan ids (`happierCloudPlansCatalog.ts`;
 * a test fails when the catalog gains a plan without a line); a server's own plan has none rather than a guess.
 */
export function planAudienceLine(column: Pick<PlanLadderColumn, 'id'>): string | null {
    switch (column.id) {
        case FREE_COLUMN_ID: return t('planSurface.audienceFree');
        case 'lite': return t('planSurface.audienceLite');
        case 'plus': return t('planSurface.audiencePlus');
        case 'pro': return t('planSurface.audiencePro');
        default: return null;
    }
}

/** Whether any column carries the fact: a server that runs none of it for anyone has no row for it. */
function anyColumn(columns: readonly PlanLadderColumn[], carries: (limits: AccountLimitsV1) => boolean): boolean {
    return columns.some((column) => carries(column.limits));
}

/**
 * The few facts every plan prints the same way, so the eye runs across the plans: history, files (where the server
 * has a file budget), pins, managed servers and Happier Voice (where a plan includes them). A plan that runs none of
 * a hosted allowance reads "self-host" or "own key", never blank.
 */
export function planPrintFacts(columns: readonly PlanLadderColumn[]): PlanFact[] {
    const PLAN_FACTS = planFacts();
    const facts: PlanFact[] = [PLAN_FACTS.history];
    if (anyColumn(columns, (limits) => limits.artifactStorageBytes !== null)) facts.push(PLAN_FACTS.files);
    facts.push(PLAN_FACTS.pins);
    if (anyColumn(columns, (limits) => allowance(limits.includedManagedServers) > 0)) facts.push(PLAN_FACTS.servers);
    if (anyColumn(columns, (limits) => allowance(limits.voiceMinutesPerMonth) > 0)) facts.push(PLAN_FACTS.voice);
    return facts;
}

/** Every limit the server sends for these plans, for "Compare all features" and the rows "What changes" picks from. */
export function planCompareRows(columns: readonly PlanLadderColumn[]): PlanFact[] {
    const PLAN_FACTS = planFacts();
    const rows: PlanFact[] = [PLAN_FACTS.history, PLAN_FACTS.subagents];
    // Tool outputs are kept apart from their session only where the server separates them (0.3).
    if (anyColumn(columns, (limits) => limits.toolOutputRetentionDays !== null)) rows.push(PLAN_FACTS.toolOutputs);
    rows.push(PLAN_FACTS.pins);
    if (anyColumn(columns, (limits) => limits.artifactStorageBytes !== null)) rows.push(PLAN_FACTS.files);
    // Capacity rows appear where the server sends a number for some plan (Happier Cloud does; a self-hosted ladder may not).
    if (anyColumn(columns, (limits) => typeof limits.registeredPersistentMachinesMax === 'number')) rows.push(PLAN_FACTS.machines);
    if (anyColumn(columns, (limits) => typeof limits.concurrentInteractiveRuns === 'number')) rows.push(PLAN_FACTS.agents);
    const hosted: readonly [PlanFactId, (limits: AccountLimitsV1) => number | null | undefined][] = [
        ['servers', (limits) => limits.includedManagedServers],
        ['monitors', (limits) => limits.includedServerMonitors],
        ['alwaysOnEvents', (limits) => limits.hostedIngressEventsPerMonth],
        ['voice', (limits) => limits.voiceMinutesPerMonth],
        ['voiceSessions', (limits) => limits.voiceConcurrentSessions],
        ['automationRuns', (limits) => limits.automationConcurrentRuns],
        ['analytics', (limits) => limits.hostedAnalyticsEventsPerMonth],
        ['crawl', (limits) => limits.growthCrawlPagesPerMonth],
        ['searchConsole', (limits) => limits.growthGscSyncsPerMonth],
        ['social', (limits) => limits.growthSocialJobsPerMonth],
    ];
    for (const [id, read] of hosted) {
        if (anyColumn(columns, (limits) => allowance(read(limits)) > 0)) rows.push(PLAN_FACTS[id]);
    }
    return rows;
}

/**
 * "What changes" between two plans: only the limits whose two values differ, so a row under that title is always a
 * change. `atRest` is the short list a sheet draws: the facts every plan prints (history, files, pins, servers,
 * voice) that move. `more` is every other limit that moves, opened by "Compare all features". Where none of the
 * printed facts moves, the changes themselves are the list; a single further change joins it instead of hiding
 * behind a disclosure.
 */
export function planChangeRows(from: PlanLadderColumn, to: PlanLadderColumn): Readonly<{ atRest: PlanFact[]; more: PlanFact[] }> {
    const columns = [from, to];
    const moves = (fact: PlanFact) => fact.value(from.limits) !== fact.value(to.limits);
    const printed = planPrintFacts(columns).filter(moves);
    const printedIds = new Set(printed.map((fact) => fact.id));
    const others = planCompareRows(columns).filter((row) => moves(row) && !printedIds.has(row.id));
    return printed.length === 0 || others.length <= 1
        ? { atRest: [...printed, ...others], more: [] }
        : { atRest: printed, more: others };
}

/** Whether a plan includes hosted Voice or Always-On, the two services that process what the person opts into. */
export function includesHostedCustody(limits: AccountLimitsV1): boolean {
    return allowance(limits.voiceMinutesPerMonth) > 0 || allowance(limits.includedManagedServers) > 0;
}

/** A plan's name without its qualifier after " · " ("Pro · Always-On" → "Pro"), for buttons and sheet titles. */
export function planShortName(name: string): string {
    const split = name.indexOf(' · ');
    return split > 0 ? name.slice(0, split) : name;
}

export function nextPlanUp(ladder: readonly PlanLadderColumn[]): PlanLadderColumn | null {
    const currentIndex = ladder.findIndex((column) => column.current);
    const next = ladder[currentIndex + 1];
    return next && next.price ? next : null;
}

/**
 * A price or amount in its currency. A whole price drops its cents ("$12"); `exact` keeps them on every figure
 * ("$765.00") so a statement's amounts line up in their column.
 */
export function formatMinorAmount(amountMinor: number, currency: string, locale?: string, options: Readonly<{ exact?: boolean }> = {}): string {
    const whole = !options.exact && amountMinor % 100 === 0;
    return formatWithCachedNumberFormatter(amountMinor / 100, locale, {
        style: 'currency',
        currency: currency.toUpperCase(),
        minimumFractionDigits: whole ? 0 : 2,
        maximumFractionDigits: 2,
    });
}

export function formatPrice(price: PlanPriceV1 | null, locale?: string): string {
    return price ? formatMinorAmount(price.amountMinor, price.currency, locale) : formatMinorAmount(0, 'usd', locale);
}

/**
 * A plan or seat price as the plan surfaces print it, with `recurring` where it bills monthly, or null where this app
 * may not show what a plan costs on the web (`showsHostedPrices`: native apps name plans, seats and limits without
 * those prices, and their store sheet shows its own). Every plan, seat and renewal price on these surfaces asks here.
 */
export function shownPlanPrice(price: PlanPriceV1 | null, locale?: string): Readonly<{ amount: string; recurring: boolean }> | null {
    if (!showsHostedPrices()) return null;
    return { amount: formatPrice(price, locale), recurring: price !== null && price.amountMinor > 0 };
}

/**
 * A server-priced amount that is not a plan (the Supporter minimum), formatted, or null under the same rule as
 * {@link shownPlanPrice}: native apps offer the Supporter Pack through their store sheet, which prices it itself.
 */
export function shownHostedAmount(amountMinor: number, currency: string, locale?: string): string | null {
    return showsHostedPrices() ? formatMinorAmount(amountMinor, currency, locale) : null;
}

/** "Renews 12 Jan 2027 · $6.99 a month", or the date alone where the price is not shown ({@link shownPlanPrice}). */
function formatPlanRenewal(endsAt: number, price: PlanPriceV1 | null): string {
    const date = formatPlanDate(endsAt);
    const shown = shownPlanPrice(price);
    return shown ? t('planSurface.planRenewsLine', { date, price: shown.amount }) : t('planSurface.planRenewsOn', { date });
}

export function formatPlanPeriod(
    plan: NonNullable<AccountPlanResponseV1['plan']>,
    price: PlanPriceV1 | null,
): string | null {
    if (!plan.renews && plan.graceEndsAt !== null) {
        return t('planSurface.planGraceEndsLine', { date: formatPlanDate(plan.graceEndsAt) });
    }
    if (plan.endsAt === null) return null;
    return plan.renews ? formatPlanRenewal(plan.endsAt, price)
        : t('planSurface.planEndsLine', { date: formatPlanDate(plan.endsAt) });
}

/** Storage in the app's one byte convention (decimal units, as every storage figure in Happier). */
export function formatStorageBytes(bytes: number, locale?: string): string {
    return formatHappierDataBytes(bytes, { kind: 'storage', ...(locale ? { locale } : {}) });
}

/** "60 days", "1 year", or "No limit" for an unlimited period. */
export function formatRetentionPeriod(days: number | null): string {
    if (days === null) return t('planSurface.noLimit');
    if (days % 365 === 0) return t('planSurface.years', { count: days / 365 });
    return t('planSurface.days', { count: days });
}

/**
 * A period beside the longer one it replaces: "60 days" down from "90" where both read in one unit, and from
 * "1 year" where they do not. No limit before has no figure to come down from.
 */
export function formatRetentionChange(from: number | null, to: number, locale?: string): Readonly<{ to: string; from: string | null }> {
    const inYears = (days: number) => days % 365 === 0;
    if (from === null) return { to: formatRetentionPeriod(to), from: null };
    if (inYears(from) !== inYears(to)) return { to: formatRetentionPeriod(to), from: formatRetentionPeriod(from) };
    return { to: formatRetentionPeriod(to), from: formatWithCachedNumberFormatter(inYears(from) ? from / 365 : from, locale) };
}

export function formatPinLimit(pins: number | null, locale?: string): string {
    return pins === null ? t('planSurface.noLimit') : formatWithCachedNumberFormatter(pins, locale);
}

export function formatStorageLimit(bytes: number | null, locale?: string): string {
    return bytes === null ? t('planSurface.noLimit') : formatStorageBytes(bytes, locale);
}

export function formatPlanDate(epochMs: number, locale?: string): string {
    return formatWithCachedDateTimeFormatter(epochMs, locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatMonthYear(epochMs: number, locale?: string): string {
    return formatWithCachedDateTimeFormatter(epochMs, locale, { month: 'short', year: 'numeric' });
}

export function formatSupporterTenure(supporter: AccountPlanResponseV1['supporter'], nowMs = Date.now()): string | null {
    if (!supporter.active) return null;
    if (supporter.recurringSince !== null) {
        return t('publicIdentity.page.supportingForMonths', {
            count: countSupporterMonths(supporter.recurringSince, nowMs),
            since: formatWithCachedDateTimeFormatter(supporter.recurringSince, getPreferredLanguage(), {
                month: 'long', year: 'numeric', timeZone: 'UTC',
            }),
        });
    }
    return supporter.since === null ? null : t('publicIdentity.page.supporterSinceYear', { year: new Date(supporter.since).getUTCFullYear() });
}

/** Pads a supporter number the way the pass prints it: 42 → "0042". */
export function formatSupporterNumber(value: number): string {
    return String(value).padStart(4, '0');
}

/** Who bills a plan, from the plan's `source` (plan 03 writes polar, app_store, play, manual, team). */
export function billedByLabel(source: string | null): string | null {
    switch (source) {
        case 'polar': return t('planSurface.billedByWeb');
        case 'app_store': return t('planSurface.billedByAppStore');
        case 'play': return t('planSurface.billedByPlay');
        case 'manual': return t('planSurface.billedByHappier');
        default: return null;
    }
}
