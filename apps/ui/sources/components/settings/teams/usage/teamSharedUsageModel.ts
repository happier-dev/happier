import { sameScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { addTeamSharedUsageCostsV1, applyTeamSharedUsageCoverageV1, hasTeamSharedUsageCostV1, hasTeamSharedUsageEvidenceV1, prepareTeamSharedUsageCoverageV1, readTeamSharedUsageFigureV1, type TeamSharedUsageAmountsV1, type TeamSharedUsageFigureV1 } from '@happier-dev/protocol/teams/teamSharedUsageCostV1';
import { TEAM_USAGE_NAME_LISTS_V1, type TeamUsageSessionTitlesV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import type { TeamSharedUsageMemberV1, TeamSharedUsageV1, TeamUsageSharingLevelV1, TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { addUsageMeasurements } from '@happier-dev/protocol/usage/usageAggregation';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { projectUsageCostBucket } from '@happier-dev/protocol/usage/usageCostFacts';
import type { HappierSeries } from '@happier-dev/plugin-ui/presentation';

import { usageComparison } from '@/components/settings/usage/usageComparisonPresentation';
import { fillUsageTrendCalendar, type UsageCalendarTrendPoint } from '@/components/settings/usage/usageSeriesPresentation';
import { rankUsageTimelineSeries, readUsageCacheHitRatePct, USAGE_MODEL_MIX_OTHER_KEY } from '@/sync/api/account/usageAnalytics';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { formatUsageCalendarDate, formatUsageWeeklyBucketLabel, type UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import type { TeamSharedUsageNameList, TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';

export type TeamSharedUsageMetric = 'tokens' | 'cost';

export type TeamSharedUsageFigure = TeamSharedUsageFigureV1;
export type TeamSharedUsageAmounts = TeamSharedUsageAmountsV1;

export const UNKNOWN_VALUE = '—';

/** Adds up recorded amounts. */
export function addTeamSharedUsageAmounts(amounts: readonly TeamSharedUsageAmounts[], metric: TeamSharedUsageMetric): TeamSharedUsageFigure {
  if (metric === 'cost') return addTeamSharedUsageCostsV1(amounts);
  const recorded = amounts.filter((entry) => entry.eventCount > 0);
  if (recorded.length === 0) return { value: 0, bound: 'exact', costKind: null, currency: 'USD' };
  const measured = recorded.map((entry) => resolveUsageMeasuredTokens(entry.tokens));
  const known = measured.flatMap((amount) => amount.total === null ? [] : [amount.total]);
  return { value: known.length === 0 ? null : known.reduce((sum, amount) => sum + amount, 0), costKind: null, currency: 'USD',
    bound: known.length < measured.length || measured.some((amount) => amount.fromParts) ? 'at_least' : 'exact' };
}

/** Adds up what these members share, and says what their records leave open. */
export function readTeamSharedUsageFigure(usages: readonly TeamSharedUsageV1[], metric: TeamSharedUsageMetric): TeamSharedUsageFigure {
  return readTeamSharedUsageFigureV1(usages, metric, (amounts) => addTeamSharedUsageAmounts(amounts, metric));
}

/** Measures the cache share of recorded input from members with all three input measurements. */
export function readTeamSharedUsageCache(usages: readonly TeamSharedUsageV1[]): number | null {
  let input = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const { totals } of usages) {
    const { tokens } = totals;
    if (totals.eventCount === 0 || tokens.input === null || tokens.cacheRead === null || tokens.cacheWrite === null) continue;
    input += tokens.input;
    cacheRead += tokens.cacheRead;
    cacheWrite += tokens.cacheWrite;
  }
  return readUsageCacheHitRatePct(input, cacheRead, cacheWrite);
}

export function formatTeamSharedUsageAmount(value: number | null, metric: TeamSharedUsageMetric, currency: string): string {
  return value === null ? UNKNOWN_VALUE : metric === 'cost' ? formatUsageCost(value, currency) : formatTokenCount(value);
}

/** What a member shares, in words. */
export function teamUsageSharingLabel(sharing: TeamUsageSharingV1): string {
  const level = teamUsageSharingLevelLabel(sharing.level);
  return sharing.level !== 'none' && sharing.includeOutside ? t('teams.usage.shared.withOutside', { level }) : level;
}

export function teamUsageSharingLevelLabel(level: TeamUsageSharingLevelV1): string {
  switch (level) {
    case 'none': return t('teams.usage.shared.notShared');
    case 'totals': return t('teams.usage.shared.totals');
    case 'projects': return t('teams.usage.shared.projects');
    case 'sessions': return t('teams.usage.shared.sessions');
  }
}

type SharingMember = TeamSharedUsageMemberV1 & Readonly<{ usage: TeamSharedUsageV1 }>;
export const isSharingMember = (member: TeamSharedUsageMemberV1): member is SharingMember => member.usage !== null;
export const sharesProjectNames = (member: TeamSharedUsageMemberV1) => TEAM_USAGE_NAME_LISTS_V1[member.sharing.level].includes('projects');

/** Compares like Agent amounts over the two finished weeks of members who share usage. */
export function readTeamSharedUsageAgentWeekChanges(members: readonly TeamSharedUsageMemberV1[], metric: TeamSharedUsageMetric): ReadonlyMap<string, string> {
  const sharing = members.filter(isSharingMember);
  const unknownCoverage: TeamSharedUsageV1['coverage'] = { status: 'unknown', reasons: [], range: { complete: false } };
  const readWeek = (period: 'current' | 'previous') => {
    const amounts = new Map<string, TeamSharedUsageAmounts[]>();
    const evidence = sharing.map(({ usage }) => {
      const week = usage.agentWeeks?.[period];
      let eventCount = 0;
      for (const agent of week?.agents ?? []) {
        const entries = amounts.get(agent.key);
        if (entries) entries.push(agent);
        else amounts.set(agent.key, [agent]);
        eventCount += agent.eventCount;
      }
      return { totals: { eventCount }, coverage: week?.coverage ?? unknownCoverage };
    });
    const qualify = prepareTeamSharedUsageCoverageV1(evidence, metric);
    return { amounts, figure: (agentId: string) => qualify(addTeamSharedUsageAmounts(amounts.get(agentId) ?? [], metric)) };
  };
  const current = readWeek('current');
  const previous = readWeek('previous');
  const changes = new Map<string, string>();
  for (const agentId of previous.amounts.keys()) {
    const before = previous.figure(agentId);
    const after = current.figure(agentId);
    if (metric === 'cost' && after.value !== 0 && (after.currency !== before.currency || after.costKind !== before.costKind)) continue;
    const comparison = usageComparison(after.value, before.value, { current: after.bound, previous: before.bound });
    if (comparison) changes.set(agentId, comparison.value);
  }
  return changes;
}

/** Who shares comes first, the largest amount leading; then the people who don't, in the Home's order. */
export function orderTeamSharedUsageMembers(members: readonly TeamSharedUsageMemberV1[], metric: TeamSharedUsageMetric): readonly TeamSharedUsageMemberV1[] {
  const amounts = new Map(members.filter(isSharingMember).map((member) => [member.accountId, readTeamSharedUsageFigure([member.usage], metric).value ?? -1]));
  return [...members].sort((left, right) => (amounts.get(right.accountId) ?? -2) - (amounts.get(left.accountId) ?? -2));
}

/** The days (or weeks) whose recorded work has no price at all. A day nobody recorded anything is not one of them. */
export function teamSharedUsageUnpricedBuckets(members: readonly TeamSharedUsageMemberV1[], range: UsageCalendarRange): readonly string[] {
  const priced = new Map<string, boolean>();
  for (const day of members.filter(isSharingMember).flatMap(({ usage }) => usage.days)) {
    if (!hasTeamSharedUsageCostV1(day)) continue;
    const id = String(resolveUsageBucketBounds(range.granularity, day.bucketStartMs, range.timeZoneOffsetMinutes).bucketStartMs);
    priced.set(id, priced.get(id) === true || projectUsageCostBucket(day.cost, 'auto').amountUsd !== null);
  }
  return [...priced].flatMap(([id, hasPrice]) => hasPrice ? [] : [id]);
}

/** One stacked series per sharing member over the period's days or weeks; the smallest fold into "Other", as in every Usage chart. */
export function teamSharedUsageSeries(input: Readonly<{
  members: readonly TeamSharedUsageMemberV1[];
  range: UsageCalendarRange;
  metric: TeamSharedUsageMetric;
  name: (accountId: string) => string;
  color: (index: number) => string;
  otherColor: string;
}>): readonly HappierSeries[] {
  const { range, metric } = input;
  let hasDailyValues = false;
  const rows = input.members.filter(isSharingMember).map(({ accountId, usage }) => {
    // The Home answers days; a long period draws them as weeks, as every Usage chart does.
    const buckets = new Map<number, UsageCalendarTrendPoint>();
    for (const day of usage.days) {
      const { bucketStartMs } = resolveUsageBucketBounds(range.granularity, day.bucketStartMs, range.timeZoneOffsetMinutes);
      const earlier = buckets.get(bucketStartMs);
      const tokens = day.eventCount > 0 ? resolveUsageMeasuredTokens(day.tokens).total : null;
      const hasCost = hasTeamSharedUsageCostV1(day);
      const cost = hasCost ? projectUsageCostBucket(day.cost, 'auto').amountUsd : null;
      hasDailyValues ||= (metric === 'cost' ? cost : tokens) !== null;
      buckets.set(bucketStartMs, {
        timestamp: bucketStartMs / 1000,
        tokens: addUsageMeasurements(earlier?.tokens ?? null, day.eventCount === 0 ? 0 : tokens),
        cost: addUsageMeasurements(earlier?.cost ?? null, hasCost ? cost : 0),
        reportCount: (earlier?.reportCount ?? 0) + day.eventCount,
      });
    }
    const points = fillUsageTrendCalendar([...buckets.values()], range, usage.coverage).map((point) => ({ startMs: point.timestamp * 1000, value: point[metric] }));
    return { key: accountId, points, total: readTeamSharedUsageFigure([usage], metric).value };
  });
  // A calendar filled from coverage can prove quiet days, but cannot supply a measured amount.
  if (!hasDailyValues) return [];
  const ranked = rankUsageTimelineSeries(rows);
  // One person alone is named, not "Other".
  const leaders = ranked.other.length === 1 ? [...ranked.leaders, ...ranked.other] : ranked.leaders;
  const folded = ranked.other.length === 1 ? [] : ranked.other;
  const label = (startMs: number) => range.granularity === 'week' ? formatUsageWeeklyBucketLabel(startMs, range)
    : formatUsageCalendarDate(startMs, range.timeZoneOffsetMinutes, { month: 'short', day: 'numeric' });
  const draw = (points: (typeof rows)[number]['points']) => points.map((point) => ({
    id: String(point.startMs), x: label(point.startMs), label: label(point.startMs), y: point.value,
  }));
  return [
    ...leaders.map((row, index): HappierSeries => ({ id: row.key, label: input.name(row.key), color: input.color(index), points: draw(row.points) })),
    ...(folded.length === 0 ? [] : [{
      id: USAGE_MODEL_MIX_OTHER_KEY, label: t('usage.modelMix.other'), color: input.otherColor,
      foldedMembers: folded.map((row) => ({ id: row.key, label: input.name(row.key),
        valueByBucket: new Map(row.points.map((point): [string, number | null] => [String(point.startMs), point.value])) })),
      points: draw(folded[0]!.points.map((point, index) => ({ startMs: point.startMs,
        value: folded.reduce<number | null>((sum, row) => addUsageMeasurements(sum, row.points[index]?.value ?? null), null) }))),
    } satisfies HappierSeries]),
  ];
}

export type TeamSharedUsageAgentPart = Readonly<{ agentId: string; label?: string; value: number }>;

/** Each Agent's part of what a member shares, largest first, and the Agents that were used for an amount nobody knows. */
export function teamSharedUsageAgentMix(usage: TeamSharedUsageV1, metric: TeamSharedUsageMetric): Readonly<{
  parts: readonly TeamSharedUsageAgentPart[];
  unknown: readonly Omit<TeamSharedUsageAgentPart, 'value'>[];
}> {
  const agents = usage.agents.map((agent) => ({ agentId: agent.key, ...(agent.label ? { label: agent.label } : {}),
    value: metric === 'tokens' ? resolveUsageMeasuredTokens(agent.tokens).total : projectUsageCostBucket(agent.cost, 'auto').amountUsd }));
  return {
    parts: agents.flatMap((agent) => agent.value !== null && agent.value > 0 ? [{ ...agent, value: agent.value }] : [])
      .sort((left, right) => right.value - left.value),
    unknown: agents.filter((agent) => agent.value === null),
  };
}

type UsageEntry = NonNullable<TeamSharedUsageV1['projects']>[number];
/** Usage that ran without a Project, as the Home keys it. */
export const WITHOUT_PROJECT = 'unknown';

/** One line of a list whose names come from the members' own Apps. */
export type TeamSharedUsageNamedRow = Readonly<{
  id: string;
  /**
   * `named`: `name` is what the member's App calls it, null when it has no name there. `waiting`: the member's App has not
   * written these names yet. `unreadable`: this reader has no key for them. The last three close a Project list, so that its
   * lines add up to the total. `usage_unknown`: nothing is recorded of these members, or it could not be read.
   */
  kind: 'named' | 'waiting' | 'unreadable' | 'without_project' | 'totals_only' | 'usage_unknown';
  name: string | null;
  repository?: ScmHostingRepositoryIdentityV1;
  accountIds: readonly string[];
  amounts: readonly TeamSharedUsageAmounts[];
  usages: readonly TeamSharedUsageV1[];
}>;

/** A Project's line with the keys its members' usage carries, by which a budget finds it again. */
export type TeamSharedUsageProjectRow = TeamSharedUsageNamedRow & Readonly<{ keys: readonly Readonly<{ accountId: string; key: string }>[] }>;

const CLOSING_KINDS = ['waiting', 'unreadable', 'without_project', 'totals_only', 'usage_unknown'] as const;

export function readTeamSharedUsageRowFigure(row: TeamSharedUsageNamedRow, metric: TeamSharedUsageMetric): TeamSharedUsageFigure {
  return applyTeamSharedUsageCoverageV1(row.usages, metric, addTeamSharedUsageAmounts(row.amounts, metric));
}

/** Largest first by the shown amount; the lines without a name of their own close the list in one fixed order. */
function orderNamedRows<TRow extends TeamSharedUsageNamedRow>(rows: readonly TRow[], metric: TeamSharedUsageMetric): readonly TRow[] {
  const amount = new Map(rows.map((row) => [row, readTeamSharedUsageRowFigure(row, metric).value ?? -1]));
  const largestFirst = (left: TRow, right: TRow) => amount.get(right)! - amount.get(left)!;
  return [rows.filter((row) => row.kind === 'named'), ...CLOSING_KINDS.map((kind) => rows.filter((row) => row.kind === kind))]
    .flatMap((group) => group.sort(largestFirst));
}

/**
 * The Projects behind what these members share. Two members' Projects are one line only when both Apps name the same
 * repository: equal names alone may be different work.
 */
export function teamSharedUsageProjectRows(
  members: readonly TeamSharedUsageMemberV1[], names: TeamSharedUsageNames, metric: TeamSharedUsageMetric,
  includeNamedProjects = false,
): readonly TeamSharedUsageProjectRow[] {
  const rows: TeamSharedUsageProjectRow[] = [];
  for (const member of members.filter(isSharingMember)) {
    const { accountId, usage } = member;
    const own = new Map<string, TeamSharedUsageProjectRow>();
    const add = (row: Omit<TeamSharedUsageNamedRow, 'accountIds' | 'amounts' | 'usages'>, key?: string, amount?: TeamSharedUsageAmounts) => {
      const previous = own.get(row.id);
      const keys = previous?.keys ?? [];
      own.set(row.id, { ...row, accountIds: [accountId], usages: [usage],
        amounts: amount ? [...(previous?.amounts ?? []), amount] : previous?.amounts ?? [],
        keys: key && !keys.some((entry) => entry.key === key) ? [...keys, { accountId, key }] : keys });
    };
    const list = names[accountId]?.projects ?? 'waiting';
    const namedRow = ({ name, anchor, repository }: Exclude<typeof list, string>[string]) =>
      ({ id: `${accountId}:${anchor}`, kind: 'named' as const, name, ...(repository ? { repository } : {}) });
    // Budgets span reporting windows, so a known Project can identify the row even without usage in this window.
    if (includeNamedProjects && sharesProjectNames(member) && typeof list === 'object') {
      for (const [key, project] of Object.entries(list)) {
        if (key !== WITHOUT_PROJECT) add(namedRow(project), key);
      }
    }
    if (!sharesProjectNames(member)) add({ id: 'totals_only', kind: 'totals_only', name: null }, undefined, usage.totals);
    else if (!hasTeamSharedUsageEvidenceV1(usage)) {
      add({ id: 'usage_unknown', kind: 'usage_unknown', name: null }, undefined, usage.totals);
    }
    else for (const entry of usage.projects ?? []) {
      const known = typeof list === 'string' ? undefined : list[entry.key];
      if (entry.key === WITHOUT_PROJECT) add({ id: 'without_project', kind: 'without_project', name: null }, entry.key, entry);
      else if (known) add(namedRow(known), entry.key, entry);
      else {
        const kind = list === 'unreadable' ? 'unreadable' : 'waiting';
        add({ id: `${kind}:${accountId}`, kind, name: null }, entry.key, entry);
      }
    }
    for (const row of own.values()) {
      const index = rows.findIndex((other) => !other.accountIds.includes(accountId)
        && (other.id === row.id || sameScmHostingRepositoryIdentity(other.repository, row.repository)));
      const shared = rows[index];
      if (!shared) rows.push(row);
      else rows[index] = { ...shared, name: shared.name ?? row.name, accountIds: [...shared.accountIds, accountId],
        amounts: [...shared.amounts, ...row.amounts], usages: [...shared.usages, usage], keys: [...shared.keys, ...row.keys] };
    }
  }
  return orderNamedRows(rows, metric);
}

/** The Sessions of the one member who was asked for. */
export function teamSharedUsageSessionRows(
  accountId: string, usage: TeamSharedUsageV1, titles: TeamSharedUsageNameList<TeamUsageSessionTitlesV1>, metric: TeamSharedUsageMetric,
): readonly TeamSharedUsageNamedRow[] {
  const accountIds = [accountId];
  const usages = [usage];
  if (!hasTeamSharedUsageEvidenceV1(usage)) {
    return [{ id: 'usage_unknown', kind: 'usage_unknown', name: null, accountIds, amounts: [], usages }];
  }
  const rows: TeamSharedUsageNamedRow[] = [];
  const unnamed: UsageEntry[] = [];
  for (const entry of usage.sessions ?? []) {
    const known = typeof titles === 'string' ? undefined : titles[entry.key];
    if (known) rows.push({ id: entry.key, kind: 'named', name: known.title, accountIds, amounts: [entry], usages });
    else unnamed.push(entry);
  }
  const kind = titles === 'unreadable' ? 'unreadable' : 'waiting';
  return orderNamedRows(unnamed.length === 0 ? rows : [...rows, { id: kind, kind, name: null, accountIds, amounts: unnamed, usages }], metric);
}
