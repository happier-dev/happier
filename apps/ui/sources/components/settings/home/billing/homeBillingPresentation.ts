import type {
  HomeBillingPeopleListResultV1,
  HomeBillingQueueListResultV1,
} from '@happier-dev/protocol/home/governance';
import { normalizePlanBillingSource } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { planShortName } from '@/components/plans/planSurfaceCopy';
import type { IconName } from '@/components/ui/icons/Icon';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

export { homeBillingIssueResyncs } from '@happier-dev/protocol/home/governance';
export { PLAN_BILLING_SOURCES as HOME_BILLING_SOURCES } from '@happier-dev/protocol/plans/accountPlanV1';

export type HomeBillingPerson = HomeBillingPeopleListResultV1['items'][number];
export type HomeBillingQueueRow = HomeBillingQueueListResultV1['items'][number];
export type HomeBillingQueueIssue = HomeBillingQueueRow['issueReasons'][number];

/**
 * The People filters the billing read evaluates (`home.billing.people.list`): one plan, one billing source, and
 * whether a person is near a limit. Grace, cancelling and past due live in the Billing queue's reasons instead.
 */
export type HomeBillingPeopleFilter = Readonly<{
  planId?: string;
  source?: string;
  nearLimit?: true;
}>;
export const NO_HOME_BILLING_PEOPLE_FILTER: HomeBillingPeopleFilter =
  Object.freeze({});

export function isHomeBillingPeopleFilterActive(
  filter: HomeBillingPeopleFilter,
): boolean {
  return (
    filter.planId !== undefined ||
    filter.source !== undefined ||
    filter.nearLimit === true
  );
}

const NO_PLAN_IDS: readonly string[] = Object.freeze([]);

/** The base plan and the plans this Home sells, once the Home catalog has loaded. */
export function homeBillingPlanIds(plans: HomePlans | null): readonly string[] {
  if (!plans) return NO_PLAN_IDS;
  const ids = plans.plans.map((plan) => plan.id);
  const freeId = HAPPIER_CLOUD_PLANS_CATALOG_V1.free.id;
  return ids.includes(freeId) ? ids : [freeId, ...ids];
}

export function homeBillingCatalogPlanId(planId: string | null): string | null {
  return planId === HAPPIER_CLOUD_PLANS_CATALOG_V1.free.id ? null : planId;
}

/**
 * A plan's full name as this Home configured it ("Pro · Always-On"), for a heading; the Cloud's free plan when there
 * is none. `plans` is the Home's own answer (`homePlansRead`): a plan it no longer sells (someone still on it, an old
 * Activity line), or any plan before that answer, keeps its catalog name, and an id nobody names reads as the id.
 */
export function homeBillingPlanTitle(
  planId: string | null,
  plans: HomePlans | null,
): string {
  const catalogPlanId = homeBillingCatalogPlanId(planId);
  if (catalogPlanId === null)
    return HAPPIER_CLOUD_PLANS_CATALOG_V1.free.name;
  const plan =
    plans?.plans.find((entry) => entry.id === catalogPlanId) ??
    HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.find(
      (entry) => entry.id === catalogPlanId,
    );
  return plan?.name ?? catalogPlanId;
}

/** The same name, short ("Pro"), for lists and lines. */
export function homeBillingPlanName(
  planId: string | null,
  plans: HomePlans | null,
): string {
  return planShortName(homeBillingPlanTitle(planId, plans));
}

/** Who bills a plan, in the console's words ("Polar", "App Store", "Granted", "Team seat"); none for no plan. */
export function homeBillingSourceLabel(source: string | null): string | null {
  switch (normalizePlanBillingSource(source)) {
    case 'polar':
      return t('homeGovernance.billing.person.sourcePolar');
    case 'app_store':
      return t('homeGovernance.billing.person.sourceAppStore');
    case 'play':
      return t('homeGovernance.billing.person.sourcePlay');
    case 'manual':
      return t('homeGovernance.billing.person.sourceGranted');
    case 'team':
      return t('homeGovernance.billing.person.sourceTeam');
    default:
      return null;
  }
}

/** App Store and Google Play bill through the store. Only the person can cancel there. */
export function isStoreBillingSource(source: string | null): source is string {
  const normalized = normalizePlanBillingSource(source);
  return normalized === 'app_store' || normalized === 'play';
}

/** The mark beside the billing source label. */
export function homeBillingSourceIcon(source: string | null): IconName | null {
  switch (normalizePlanBillingSource(source)) {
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

export function formatHomeBillingDay(epochMs: number, locale?: string): string {
  return formatWithCachedDateTimeFormatter(epochMs, locale, {
    day: 'numeric',
    month: 'short',
  });
}

function formatHomeBillingTime(epochMs: number, locale?: string): string {
  return formatWithCachedDateTimeFormatter(epochMs, locale, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * The Billing column: the one fact about how the plan is paid that the People read carries. A Home grant runs to
 * its end or has none; a paid plan is paid through its period end, or that end has passed. Near a limit speaks
 * (amber) only where the read established it, under the Near a limit filter.
 */
export function homeBillingPersonState(
  person: Pick<HomeBillingPerson, 'planId' | 'source' | 'planEndsAt'>,
  input: Readonly<{ nearLimit: boolean; nowMs: number; locale?: string }>,
): Readonly<{ text: string; tone: 'quiet' | 'warning' }> | null {
  if (input.nearLimit)
    return {
      text: t('homeGovernance.billing.people.nearLimit'),
      tone: 'warning',
    };
  if (person.planId === null || person.source === 'team') return null;
  const end = person.planEndsAt;
  if (person.source === 'manual') {
    return end === null
      ? { text: t('homeGovernance.billing.person.noEndDate'), tone: 'quiet' }
      : {
          text: t('homeGovernance.billing.people.until', {
            date: formatHomeBillingDay(end, input.locale),
          }),
          tone: 'quiet',
        };
  }
  if (end === null) return null;
  const date = formatHomeBillingDay(end, input.locale);
  return end < input.nowMs
    ? {
        text: t('homeGovernance.billing.people.ended', { date }),
        tone: 'quiet',
      }
    : {
        text: t('homeGovernance.billing.people.paidThrough', { date }),
        tone: 'quiet',
      };
}

/** The Billing queue's sections, most urgent first (lab `abQueue-Q`); a row sits in its most urgent one. */
export const HOME_BILLING_QUEUE_ORDER: readonly HomeBillingQueueIssue[] = [
  'duplicate_subscriptions',
  'provider_recovery',
  'past_due',
  'vault_lapsed',
  'cancelling',
  'grace',
  'near_limit',
  'quota_unavailable',
];

/**
 * Rose only for money taken twice; amber for what needs the owner; the rest stays quiet. A provider that didn't answer
 * is said once, by the page's banner: its rows stay quiet.
 */
export function homeBillingIssueTone(
  issue: HomeBillingQueueIssue,
): 'danger' | 'warning' | 'quiet' {
  switch (issue) {
    case 'duplicate_subscriptions':
      return 'danger';
    case 'past_due':
    case 'vault_lapsed':
    case 'near_limit':
      return 'warning';
    default:
      return 'quiet';
  }
}

export function homeBillingIssueTitle(issue: HomeBillingQueueIssue): string {
  switch (issue) {
    case 'duplicate_subscriptions':
      return t('homeGovernance.billing.queue.duplicate');
    case 'provider_recovery':
      return t('homeGovernance.billing.queue.providerRecovery');
    case 'past_due':
      return t('homeGovernance.billing.queue.pastDue');
    case 'vault_lapsed':
      return t('homeGovernance.billing.queue.vaultLapsed');
    case 'cancelling':
      return t('homeGovernance.billing.queue.cancelling');
    case 'grace':
      return t('homeGovernance.billing.queue.grace');
    case 'near_limit':
      return t('homeGovernance.billing.queue.nearLimit');
    case 'quota_unavailable':
      return t('homeGovernance.billing.queue.quotaUnavailable');
  }
}

export type HomeBillingQueueSection = Readonly<{
  issue: HomeBillingQueueIssue;
  rows: readonly HomeBillingQueueRow[];
}>;

/** Groups the loaded queue rows into sections in priority order; empty sections are left out. */
export function buildHomeBillingQueueSections(
  rows: readonly HomeBillingQueueRow[],
  selectedIssue?: HomeBillingQueueIssue,
): readonly HomeBillingQueueSection[] {
  const byIssue = new Map<HomeBillingQueueIssue, HomeBillingQueueRow[]>();
  for (const row of rows) {
    const issue = selectedIssue ?? HOME_BILLING_QUEUE_ORDER.find((candidate) =>
      row.issueReasons.includes(candidate),
    );
    if (!issue) continue;
    const section = byIssue.get(issue);
    if (section) section.push(row);
    else byIssue.set(issue, [row]);
  }
  return HOME_BILLING_QUEUE_ORDER.flatMap((issue) => {
    const sectionRows = byIssue.get(issue);
    return sectionRows ? [{ issue, rows: sectionRows }] : [];
  });
}

function providerHealths(row: HomeBillingQueueRow) {
  return [row.provider.polar, row.provider.revenueCat].filter(
    (health) => health !== null,
  );
}

/** When the provider last answered for a row whose provider read needs recovery; null while it is current. */
export function homeBillingStaleSince(row: HomeBillingQueueRow): number | null {
  if (row.provider.state !== 'recovery_needed') return null;
  let latest: number | null = null;
  for (const health of providerHealths(row)) {
    const at = Date.parse(health.lastVerifiedAt);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/**
 * The row's state word on the right, in the section's tone: what is wrong, and until when where the read says.
 * Null where the section's title already says all the row knows.
 */
export function homeBillingIssueState(
  row: HomeBillingQueueRow,
  issue: HomeBillingQueueIssue,
  locale?: string,
): string | null {
  const day = (value: number | string | null) => {
    const ms = typeof value === 'string' ? Date.parse(value) : value;
    return ms === null || !Number.isFinite(ms)
      ? null
      : formatHomeBillingDay(ms, locale);
  };
  switch (issue) {
    case 'duplicate_subscriptions': {
      const count = Math.max(
        ...providerHealths(row).map(
          (health) => health.livePlanSubscriptionCount ?? 0,
        ),
        2,
      );
      return t('homeGovernance.billing.queue.liveSubscriptions', { count });
    }
    case 'provider_recovery': {
      // The banner and the section name the cause; the row says when the provider last answered for it, where it
      // ever did.
      const stale = homeBillingStaleSince(row);
      return stale === null
        ? null
        : t('homeGovernance.billing.queue.asOf', {
            time: formatHomeBillingTime(stale, locale),
          });
    }
    case 'past_due':
      return t('homeGovernance.billing.queue.pastDueState');
    case 'vault_lapsed': {
      const date = day(row.vault.lapsedAt);
      return date
        ? t('homeGovernance.billing.queue.lapsedOn', { date })
        : t('homeGovernance.billing.queue.vaultLapsed');
    }
    case 'cancelling': {
      const cancelAt =
        providerHealths(row)
          .map((health) => health.cancelAt)
          .find((value) => value !== null) ?? null;
      const date = day(cancelAt);
      return date
        ? t('homeGovernance.billing.queue.endsOn', { date })
        : t('homeGovernance.billing.queue.cancellingState');
    }
    case 'grace': {
      const date = day(row.graceEndsAt);
      return date
        ? t('homeGovernance.billing.queue.graceUntil', { date })
        : t('homeGovernance.billing.queue.grace');
    }
    case 'near_limit':
      return t('homeGovernance.billing.queue.nearLimitState');
    case 'quota_unavailable':
      return t('homeGovernance.billing.queue.quotaUnavailableState');
  }
}

/**
 * "Pro · Polar", and "as of 06:00" when the provider has not answered since; a row in the provider's own section
 * says the time once, as its state.
 */
export function homeBillingQueueSubtitle(
  row: HomeBillingQueueRow,
  plans: HomePlans | null,
  locale?: string,
  issue?: HomeBillingQueueIssue,
): string {
  const stale =
    issue === 'provider_recovery' ? null : homeBillingStaleSince(row);
  return [
    homeBillingPlanName(row.planId, plans),
    homeBillingSourceLabel(row.source),
    stale === null
      ? null
      : t('homeGovernance.billing.queue.asOf', {
          time: formatHomeBillingTime(stale, locale),
        }),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

export { formatHomeBillingTime };
