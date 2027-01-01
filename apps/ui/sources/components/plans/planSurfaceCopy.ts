import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import type { AccountLimitsV1, AccountPlanResponseV1, PlanDefinitionV1, PlanPriceV1 } from '@happier-dev/protocol';
import { normalizePlanBillingSource, resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { PLAN_FACT_LIMIT_KEY, planCompareFactIds, planPrintFactIds, planFactAllowance, type PlanFactId } from '@happier-dev/protocol/plans/planFactIds';
import { countSupporterMonths } from '@happier-dev/protocol/plans/supporterV1';

import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import type { StorePriceChanged } from '@/sync/domains/purchases/types';
import { showsHostedPrices, supportsHostedYearlyPlanCheckout, type CheckoutOpenResult } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/**
 * The one copy and formatting owner for the Plans & Supporter surfaces (plan 04).
 *
 * Every number shown on these surfaces comes from `GET /v1/account/plan`: this module formats what
 * the server sent and never supplies a price, a period or a limit of its own.
 */

export const FREE_COLUMN_ID = 'free';

export function formatPlanCheckoutError(result: Exclude<CheckoutOpenResult, 'opened'>): string {
    switch (result) {
        case 'store_subscription_active': return t('planSurface.storeSubscriptionActive');
        case 'polar_subscription_active': return t('planSurface.webSubscriptionActive');
        case 'store_price_changed': return t('planInterval.effectUnavailable');
        case 'unavailable': return t('planSurface.checkoutUnavailable');
        case 'failed': return t('planSurface.checkoutOpenFailed');
        case 'plan_capacity_reached': return t('planSurface.planFullRefusal');
        case 'payment_failed': return t('planSurface.paymentFailed');
        case 'plan_change_unconfirmed': return t('planSurface.planChangeUnconfirmed');
        case 'plan_ending': return t('planSurface.planEnding');
        case 'plan_changed': return t('planInterval.planChanged');
    }
}

export function planCheckoutActionFailure(errorCode: string | undefined): Exclude<CheckoutOpenResult, 'opened'> {
    if (errorCode === 'store_subscription_active' || errorCode === 'polar_subscription_active' || errorCode === 'plan_capacity_reached' || errorCode === 'store_price_changed' || errorCode === 'payment_failed'
        || errorCode === 'plan_change_unconfirmed' || errorCode === 'plan_ending' || errorCode === 'plan_changed') return errorCode;
    return errorCode === 'checkout_unavailable' || errorCode === 'provider_unavailable' ? 'unavailable' : 'failed';
}

/** A new store quote belongs in the open review, where it can be confirmed at its new amount. */
export function planCheckoutReviewFailure(errorCode: string | undefined, details: unknown): Exclude<CheckoutOpenResult, 'opened'> | StorePriceChanged {
    if (errorCode === 'store_price_changed' && details && typeof details === 'object'
        && 'price' in details && typeof details.price === 'string' && details.price) {
        return { kind: errorCode, price: details.price };
    }
    return planCheckoutActionFailure(errorCode);
}

export function formatPlanCheckoutActionError(errorCode: string | undefined): string {
    return formatPlanCheckoutError(planCheckoutActionFailure(errorCode));
}

/** What the page says for a `billing.plan.cancel` refusal: each Home refusal as its own cause. */
export function formatPlanCancelActionError(errorCode: string | undefined): string {
    switch (errorCode) {
        case 'plan_cancel_unavailable': return t('planSurface.cancelPlanUnavailable');
        case 'polar_subscription_active': return t('planSurface.cancelPlanNeedsSupport');
        default: return t('planSurface.cancelPlanFailed');
    }
}

/** What the page says when an ending plan could not be kept. The person has no billing page, so no answer may point there. */
export function formatPlanKeepActionError(errorCode: string | undefined): string {
    switch (errorCode) {
        case 'plan_changed':
        case 'plan_change_unconfirmed':
        case 'store_subscription_active': return formatPlanCheckoutError(errorCode);
        default: return t('planSurface.keepPlanFailed');
    }
}

/** What the Restore purchases control says for a `billing.restore` refusal: the store's own outcome, else a check failure. */
export function formatPlanRestoreActionError(errorCode: string | undefined): string {
    return errorCode === 'billing_restore_unavailable' ? t('planSurface.restoreUnavailable') : t('planSurface.checkFailed');
}

/** How a plan bills: by the month, or by the year where the Home offers a yearly price. */
export type PlanInterval = PlanPriceV1['interval'];

export type PlanLadderColumn = Readonly<{
    id: string;
    name: string;
    /** Null for the base tier, which costs nothing. */
    price: PlanPriceV1 | null;
    /** The same plan paid once a year, where the Home offers it and this app sells through the web checkout. */
    yearlyPrice?: PlanPriceV1 | null;
    limits: AccountLimitsV1;
    current: boolean;
    /** The Home takes no new subscriptions on this plan ("Beta full"); its subscribers keep it. */
    full: boolean;
}>;

export function monthlyPrice(plan: Pick<PlanDefinitionV1, 'prices'>): PlanPriceV1 | null {
    return plan.prices.find((price) => price.interval === 'month') ?? null;
}

/** Use the displayed period when offered, otherwise the plan's only offered period. */
export function planColumnInterval(column: PlanLadderColumn, interval: PlanInterval): PlanInterval {
    return column.yearlyPrice && (interval === 'year' || !column.price) ? 'year' : 'month';
}

export function planColumnPrice(column: PlanLadderColumn, interval: PlanInterval): PlanPriceV1 | null {
    return interval === 'year' ? column.yearlyPrice ?? null : column.price;
}

/** What one month of a yearly price comes to, rounded up so twelve of them never read less than the bill. */
export function yearlyPricePerMonth(price: PlanPriceV1): PlanPriceV1 {
    return { ...price, interval: 'month', amountMinor: Math.ceil(price.amountMinor / 12) };
}

/** What a year costs less than twelve monthly payments ("$14.88"); null where it saves nothing. */
export function yearlySaving(column: Pick<PlanLadderColumn, 'price' | 'yearlyPrice'>): string | null {
    const { price, yearlyPrice: year } = column;
    if (!price || !year || price.currency !== year.currency) return null;
    const saved = price.amountMinor * 12 - year.amountMinor;
    return saved > 0 ? formatMinorAmount(saved, year.currency) : null;
}

/**
 * The comparison drawn in "Keep more": Free (only when the server publishes base limits) followed by
 * the offered plans in the server's order, low to high. An offer the server did not send is absent.
 */
export function buildPlanLadder(params: Readonly<{
    baseLimits: AccountLimitsV1 | null;
    plans: readonly PlanDefinitionV1[];
    currentPlanId: string | null;
    canChangeSubscription?: boolean;
}>): PlanLadderColumn[] {
    const canChooseYearly = params.canChangeSubscription || supportsHostedYearlyPlanCheckout();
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
            yearlyPrice: canChooseYearly ? plan.prices.find((price) => price.interval === 'year') ?? null : null,
            limits: plan.limits,
            current: plan.id === params.currentPlanId,
            full: plan.full === true,
        });
    }
    return columns;
}

/** The Team offer as the server sends it: Team Free covers up to `freeSeats` members; a paid Team bills every member at the seat price. */
export type PlanLadderTeam = Readonly<{
    freeSeats: number;
    seatPrice: PlanPriceV1 | null;
    /** The Home takes no new paid Teams ("Beta full"); Team Free and existing Teams are unaffected. */
    full: boolean;
    /** What a paid seat brings, with the Team's pooled analytics; null from a Home that does not send it. */
    seat: PlanLadderColumn | null;
}>;

/** The Team column of the plans: its price and free tier, and the limits a paid seat brings. */
export function buildPlanLadderTeam(offers: Pick<NonNullable<AccountPlanResponseV1['offers']>, 'teams'>): PlanLadderTeam | null {
    const teams = offers.teams;
    if (!teams) return null;
    const seatPrice = monthlyPrice({ prices: teams.seatPrices });
    const limits = teams.paidSeatLimits;
    return {
        freeSeats: teams.freeSeats,
        seatPrice,
        full: teams.full === true,
        seat: seatPrice && limits ? {
            id: 'team',
            name: t('planSurface.teamTitle'),
            price: seatPrice,
            limits,
            current: false,
            full: teams.full === true,
        } : null,
    };
}

/** A monthly allowance in a plan's narrow column: "500K/mo". */
export function formatCompactMonthlyAllowance(count: number, locale?: string): string {
    return t('planSurface.perMonthCount', { count: formatWithCachedNumberFormatter(count, locale, { notation: 'compact' }) });
}

export type { PlanFactId };

/**
 * One plan fact, read from a column's limits: `key` is the leader's short key, `title` the comparison row's name and
 * `limit` the one limit it reads, so a surface that edits limits (the Home's Plans page) finds the fact's field.
 */
export type PlanFact = Readonly<{
    id: PlanFactId;
    limit: keyof AccountLimitsV1;
    key: string;
    title: string;
    /** A service Happier runs: a plan that includes none of it leaves it to the person ("self-host", "own key"). */
    hosted?: true;
    value: (limits: AccountLimitsV1) => string;
}>;

/** This plan runs none of a hosted service, so the value names what the person brings and reads quieter than an inclusion. */
export function planFactLeftToYou(fact: PlanFact, limits: AccountLimitsV1): boolean {
    return fact.hosted === true && allowance(limits[fact.limit]) === 0;
}

const allowance = planFactAllowance;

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
    history: { id: 'history', limit: PLAN_FACT_LIMIT_KEY.history, key: t('planSurface.factHistory'), title: t('planSurface.ladderSessions'), value: (limits) => formatRetentionPeriod(limits.sessionRetentionDays) },
    subagents: { id: 'subagents', limit: PLAN_FACT_LIMIT_KEY.subagents, key: t('planSurface.factSubagents'), title: t('planSurface.ladderSubagents'), value: (limits) => formatRetentionPeriod(limits.subagentRetentionDays) },
    toolOutputs: { id: 'toolOutputs', limit: PLAN_FACT_LIMIT_KEY.toolOutputs, key: t('planSurface.factToolOutputs'), title: t('planSurface.ladderToolOutputs'), value: (limits) => formatRetentionPeriod(limits.toolOutputRetentionDays) },
    pins: { id: 'pins', limit: PLAN_FACT_LIMIT_KEY.pins, key: t('planSurface.factPins'), title: t('planSurface.ladderPins'), value: (limits) => formatPinLimit(limits.pinnedSessions) },
    files: { id: 'files', limit: PLAN_FACT_LIMIT_KEY.files, key: t('planSurface.factFiles'), title: t('planSurface.ladderFiles'), value: (limits) => formatStorageLimit(limits.artifactStorageBytes) },
    machines: { id: 'machines', limit: PLAN_FACT_LIMIT_KEY.machines, key: t('planSurface.factMachines'), title: t('planSurface.ladderMachines'), value: (limits) => formatCapacity(limits.registeredPersistentMachinesMax) },
    agents: { id: 'agents', limit: PLAN_FACT_LIMIT_KEY.agents, key: t('planSurface.factAgents'), title: t('planSurface.ladderAgentsAtOnce'), value: (limits) => formatCapacity(limits.concurrentInteractiveRuns) },
    alwaysOnEvents: { id: 'alwaysOnEvents', limit: PLAN_FACT_LIMIT_KEY.alwaysOnEvents, key: t('planSurface.factAlwaysOnEvents'), title: t('planSurface.ladderAlwaysOnEvents'), hosted: true, value: (limits) => formatMonthlyAllowance(limits.hostedIngressEventsPerMonth) },
    analytics: { id: 'analytics', limit: PLAN_FACT_LIMIT_KEY.analytics, key: t('planSurface.factAnalytics'), title: t('planSurface.ladderAnalytics'), hosted: true, value: (limits) => formatMonthlyAllowance(limits.hostedAnalyticsEventsPerMonth) },
    // Its number may still change: `planFactsNote` says so wherever this fact stands.
    cloudComputers: {
        id: 'cloudComputers',
        limit: PLAN_FACT_LIMIT_KEY.cloudComputers,
        key: t('cloudComputers.factKey'),
        title: t('cloudComputers.titlePlural'),
        hosted: true,
        value: (limits) => {
            const hours = allowance(limits.cloudComputerHoursPerMonth);
            return hours > 0 ? t('cloudComputers.planHours', { hours: formatWithCachedNumberFormatter(hours) }) : t('cloudComputers.planNone');
        },
    },
    servers: { id: 'servers', limit: PLAN_FACT_LIMIT_KEY.servers, key: t('planSurface.factServers'), title: t('planSurface.ladderServers'), hosted: true, value: (limits) => formatAllowance(limits.includedManagedServers) },
    monitors: { id: 'monitors', limit: PLAN_FACT_LIMIT_KEY.monitors, key: t('planSurface.factMonitors'), title: t('planSurface.ladderMonitors'), hosted: true, value: (limits) => formatAllowance(limits.includedServerMonitors) },
    voice: {
        id: 'voice',
        limit: PLAN_FACT_LIMIT_KEY.voice,
        key: t('planSurface.factVoice'),
        title: t('planSurface.ladderVoice'),
        hosted: true,
        value: (limits) => {
            const minutes = allowance(limits.voiceMinutesPerMonth);
            return minutes > 0 ? t('planSurface.voiceMinutesPerMonth', { count: minutes }) : t('planSurface.voiceOwnKey');
        },
    },
    voiceSessions: { id: 'voiceSessions', limit: PLAN_FACT_LIMIT_KEY.voiceSessions, key: t('planSurface.factVoiceSessions'), title: t('planSurface.ladderVoiceSessions'), hosted: true, value: (limits) => formatAllowance(limits.voiceConcurrentSessions) },
    automationRuns: { id: 'automationRuns', limit: PLAN_FACT_LIMIT_KEY.automationRuns, key: t('planSurface.factAutomationRuns'), title: t('planSurface.ladderAutomationRuns'), hosted: true, value: (limits) => formatAllowance(limits.automationConcurrentRuns) },
    // Growth's monthly allowances, named as the quota rows name them.
    crawl: { id: 'crawl', limit: PLAN_FACT_LIMIT_KEY.crawl, key: t('planSurface.factCrawl'), title: t('planSurface.quota.crawl'), hosted: true, value: (limits) => formatMonthlyAllowance(limits.growthCrawlPagesPerMonth) },
    searchConsole: { id: 'searchConsole', limit: PLAN_FACT_LIMIT_KEY.searchConsole, key: t('planSurface.factSearchConsole'), title: t('planSurface.quota.searchConsole'), hosted: true, value: (limits) => formatMonthlyAllowance(limits.growthGscSyncsPerMonth) },
    social: { id: 'social', limit: PLAN_FACT_LIMIT_KEY.social, key: t('planSurface.factSocial'), title: t('planSurface.quota.social'), hosted: true, value: (limits) => formatMonthlyAllowance(limits.growthSocialJobsPerMonth) },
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
        case 'plus': return t('planSurface.audiencePlus');
        case 'pro': return t('planSurface.audiencePro');
        default: return null;
    }
}

/** What moving to a plan brings, under its upgrade sheet's title (plans-system r2 `upgrade`). */
export function planUpgradeLead(column: Pick<PlanLadderColumn, 'id'>): string {
    return column.id === 'pro' ? t('planSurface.upgradeLeadPro') : planAudienceLine(column) ?? t('planSurface.upgradeLead');
}

/**
 * The few facts every plan prints the same way, so the eye runs across the plans: history, files (where the server
 * has a file budget), pins, managed servers, uptime checks and Happier Voice (where a plan includes them). A plan that runs none of
 * a hosted allowance reads "self-host" or "own key", never blank.
 */
export function planPrintFacts(columns: readonly PlanLadderColumn[]): PlanFact[] {
    const PLAN_FACTS = planFacts();
    return planPrintFactIds(columns.map((column) => column.limits)).map((id) => PLAN_FACTS[id]);
}

/** Every limit the server sends for these plans, for "Compare all features" and the rows "What changes" picks from. */
export function planCompareRows(columns: readonly PlanLadderColumn[]): PlanFact[] {
    const PLAN_FACTS = planFacts();
    return planCompareFactIds(columns.map((column) => column.limits)).map((id) => PLAN_FACTS[id]);
}

/** What the printed facts leave open, said once under them: how cloud computer hours are counted, and that they may change. */
export function planFactsNote(facts: readonly PlanFact[], limits: readonly AccountLimitsV1[]): string | null {
    return facts.some((fact) => fact.id === 'cloudComputers') && limits.some((entry) => allowance(entry.cloudComputerHoursPerMonth) > 0)
        ? `${t('cloudComputers.titlePlural')}: ${t('cloudComputers.countedAs', { size: cloudComputerSizeText('standard') })}` : null;
}

/**
 * "What changes" between two plans: only the limits whose two values differ, so a row under that title is always a
 * change. `atRest` is the short list a sheet draws: the facts every plan prints (history, files, pins, servers,
 * uptime checks, voice) that move. `more` is every other limit that moves, opened by "Compare all features". Where none of the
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
    return next && (next.price || next.yearlyPrice) ? next : null;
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

/**
 * Where the person's plan stands: "Renews 12 Jan 2027 · $6.99 a month", or the date alone where the price they pay is
 * not shown ({@link shownPlanPrice}) or no longer offered. A change at renewal names the destination offer.
 */
export function formatPlanPeriod(
    plan: NonNullable<AccountPlanResponseV1['plan']>,
    renewalOffer?: Pick<PlanDefinitionV1, 'name' | 'prices'>,
): string | null {
    const standing = resolveAccountPlanStandingV1(plan);
    if (standing.state === 'ended') {
        return t('planSurface.planGraceEndsLine', { plan: planShortName(plan.name), date: formatPlanDate(standing.historyLimitsUntil) });
    }
    if (plan.endsAt === null) return null;
    const date = formatPlanDate(plan.endsAt);
    if (!plan.renews) return t('planSurface.planEndsLine', { date });
    const interval = plan.interval ?? 'month';
    const next = plan.nextPlan?.interval ?? plan.nextInterval ?? interval;
    // These are hosted offers. Store subscriptions and Team seats have their own billing amounts.
    const offered = plan.via === 'account' && plan.source === 'polar'
        ? renewalOffer?.prices.find((price) => price.interval === next) : undefined;
    const price = offered ? shownPlanPrice(offered)?.amount : undefined;
    if (plan.nextPlan && plan.nextPlan.planId !== plan.id) {
        const name = renewalOffer ? planShortName(renewalOffer.name) : plan.nextPlan.planId;
        const billing = price === undefined
            ? t(next === 'year' ? 'planInterval.yearly' : 'planInterval.monthly')
            : next === 'year' ? price + t('planInterval.perYear') : t('homeGovernance.billing.sheets.perMonth', { price });
        return [
            t('planSurface.planRenewsOn', { date }),
            t('homeGovernance.billing.person.thenPlan', { plan: [name, billing].join(' · ') }),
        ].join(' · ');
    }
    if (price === undefined) return t('planSurface.planRenewsOn', { date });
    if (next === 'year') return t('planInterval.renewsLine', { date, price });
    return interval === 'year' ? t('planInterval.monthlyFromLine', { date, price }) : t('planSurface.planRenewsLine', { date, price });
}

/** Storage in the app's one byte convention (decimal units, as every storage figure in Happier). */
export function formatStorageBytes(bytes: number, locale?: string): string {
    return formatAppDataBytes(bytes, { kind: 'storage', ...(locale ? { locale } : {}) });
}

/** The Vault someone has now: its size, and when it renews or ends. */
export function formatBackupVaultSubscription(subscription: NonNullable<AccountPlanResponseV1['backupVaultSubscription']>): string {
    const size = formatStorageBytes(subscription.storageBytes);
    if (subscription.endsAt == null || subscription.renews === undefined) return size;
    const period = t(subscription.renews ? 'planSurface.planRenewsOn' : 'planSurface.planEndsLine',
        { date: formatPlanDate(subscription.endsAt) });
    return `${size} · ${period}`;
}

/** The smaller size a renewing Vault changes to when this period ends; an ending Vault has none. */
export function plannedBackupVaultBytes(subscription: AccountPlanResponseV1['backupVaultSubscription']): number | undefined {
    return subscription?.renews === false ? undefined : subscription?.nextStorageLimitBytes;
}

/** Where a Vault stands, on the Plans row and at the head of its sheet: a planned size, else its size and period. */
export function formatBackupVaultStanding(subscription: NonNullable<AccountPlanResponseV1['backupVaultSubscription']>): string {
    const planned = plannedBackupVaultBytes(subscription);
    if (planned === undefined || subscription.endsAt == null) return formatBackupVaultSubscription(subscription);
    return t('planSurface.vaultSheet.plannedLine', {
        size: formatStorageBytes(planned),
        date: formatPlanDate(subscription.endsAt),
        current: formatStorageBytes(subscription.storageBytes),
    });
}

type BackupVaultOffers = NonNullable<NonNullable<AccountPlanResponseV1['offers']>['backupVault']>;

/** The Vault sizes on sale, smallest first: the Home lists them in its operator's order. */
export function backupVaultSizes(offers: BackupVaultOffers | undefined): BackupVaultOffers {
    return [...offers ?? []].sort((a, b) => a.storageBytes - b.storageBytes);
}

/** What became of an earlier Vault, for someone about to renew or who just did; null when there was none. */
export function backupVaultNotice(replacement: AccountPlanResponseV1['backupVaultReplacement']): string | null {
    if (!replacement) return null;
    return replacement.renewed ? t('planSurface.vaultRenewedNotice')
        : t('planSurface.vaultRenewalNotice', { date: formatPlanDate(Date.parse(replacement.previousDeletedAt)) });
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
            since: formatWithCachedDateTimeFormatter(supporter.recurringSince, undefined, {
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

/** Who sells and bills a purchase made in the hosted web checkout, by its own name in every language. */
export const HOSTED_CHECKOUT_SELLER = 'Polar';

/** Who bills a plan, from the plan's `source` (plan 03 writes polar, app_store, play, manual, team). */
export function billedByLabel(source: string | null): string | null {
    switch (normalizePlanBillingSource(source)) {
        case 'polar': return t('planSurface.billedByWeb');
        case 'app_store': return t('planSurface.billedByAppStore');
        case 'play': return t('planSurface.billedByPlay');
        case 'manual': return t('planSurface.billedByHappier');
        case 'team': return t('planSurface.teamTitle');
        default: return null;
    }
}
