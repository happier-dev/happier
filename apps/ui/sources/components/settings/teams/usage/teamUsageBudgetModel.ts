import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { addTeamSharedUsageCostsV1, applyTeamSharedUsageCoverageV1, isOverTeamUsageBudgetV1, readTeamUsageBudgetCostV1, readTeamUsageBudgetUsdV1 } from '@happier-dev/protocol/teams/teamSharedUsageCostV1';
import type { TeamUsageBudgetChangeV1, TeamUsageBudgetSubjectV1, TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';
import type { TeamSharedUsageMemberV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';

import type { TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { moneyCentsText, parseMoneyCents } from '@/utils/format/moneyInput';

import { sharesProjectNames, teamSharedUsageProjectRows,
  type TeamSharedUsageFigure } from './teamSharedUsageModel';

const DAY_MS = 86_400_000;
/** One or two days say too little about a month. */
const OUTLOOK_FROM_FINISHED_DAY = 3;

/** The running calendar month in UTC, and how many of its days are over: the shared usage holds only those. */
export type TeamUsageBudgetMonth = Readonly<{ startMs: number; days: number; finishedDays: number }>;

export function resolveTeamUsageBudgetMonth(nowMs = Date.now()): TeamUsageBudgetMonth {
  const { bucketStartMs, bucketEndMs } = resolveUsageBucketBounds('month', nowMs, 0);
  return { startMs: bucketStartMs, days: Math.round((bucketEndMs - bucketStartMs) / DAY_MS), finishedDays: Math.floor((nowMs - bucketStartMs) / DAY_MS) };
}

export type TeamUsageBudgetUse =
  /** Nobody this amount is about shares what it needs, which is not the same as nothing used. */
  | Readonly<{ kind: 'not_shared' }>
  | Readonly<{ kind: 'not_started' }>
  | Readonly<{
    kind: 'used';
    /** US dollars; null is unknown, never 0. */
    value: number | null;
    bound: TeamSharedUsageFigure['bound'];
    unpriced?: TeamSharedUsageFigure['unpriced'];
    outlook:
      | Readonly<{ kind: 'over' | 'on_pace'; usd: number }>
      | Readonly<{ kind: 'runs_out'; dayMs: number }>
      | null;
  }>;

type ProjectKey = Extract<TeamUsageBudgetSubjectV1, { kind: 'project' }>['keys'][number];

export function teamUsageProjectName(names: TeamSharedUsageNames | null, { accountId, key }: ProjectKey) {
  const list = names?.[accountId]?.projects;
  return typeof list === 'object' ? list[key] : undefined;
}

/** The facts that make two keys one line in the Projects list: one member's own Project, or the same repository. */
function sameProject(names: TeamSharedUsageNames | null, left: ProjectKey, right: ProjectKey): boolean {
  if (left.accountId === right.accountId && left.key === right.key) return true;
  const [one, other] = [teamUsageProjectName(names, left), teamUsageProjectName(names, right)];
  return (left.accountId === right.accountId && one !== undefined && one.anchor === other?.anchor)
    || sameScmHostingRepositoryIdentity(one?.repository, other?.repository);
}

function readFigure(subject: TeamUsageBudgetSubjectV1, members: readonly TeamSharedUsageMemberV1[], names: TeamSharedUsageNames | null): TeamSharedUsageFigure | null {
  if (subject.kind !== 'project') return readTeamUsageBudgetCostV1(subject, members);
  const { keys } = subject;
  if (!members.some((member) => sharesProjectNames(member) && keys.some((key) => key.accountId === member.accountId))) return null;
  const contributions = members.flatMap((member) => {
    const { accountId, usage } = member;
    if (!usage || !sharesProjectNames(member)) return [];
    const matches = (projectKey: string) => keys.some((key) => sameProject(names, key, { accountId, key: projectKey }));
    const amounts = (usage.projects ?? []).filter((entry) => matches(entry.key));
    const named = names?.[accountId]?.projects;
    const knownContributor = keys.some((key) => key.accountId === accountId)
      || (typeof named === 'object' && Object.keys(named).some(matches));
    return amounts.length > 0 || knownContributor ? [{ usage, amounts }] : [];
  });
  if (contributions.length === 0) return null;
  return applyTeamSharedUsageCoverageV1(contributions.map(({ usage }) => usage), 'cost',
    addTeamSharedUsageCostsV1(contributions.flatMap(({ amounts }) => amounts)));
}

/** What this month used of one amount, and whether it will last at the pace of the days that are over. */
export function readTeamUsageBudgetUse(
  { subject, monthlyUsd }: TeamUsageBudgetV1, members: readonly TeamSharedUsageMemberV1[], names: TeamSharedUsageNames | null, month: TeamUsageBudgetMonth,
): TeamUsageBudgetUse {
  const figure = readFigure(subject, members, names);
  if (!figure) return { kind: 'not_shared' };
  if (month.finishedDays === 0) return { kind: 'not_started' };
  const value = readTeamUsageBudgetUsdV1(figure);
  const used = { kind: 'used', value, bound: figure.bound, ...(figure.unpriced ? { unpriced: figure.unpriced } : {}) } as const;
  if (value === null) return { ...used, outlook: null };
  if (isOverTeamUsageBudgetV1({ monthlyUsd }, value)) return { ...used, outlook: { kind: 'over', usd: value - monthlyUsd } };
  if (month.finishedDays < OUTLOOK_FROM_FINISHED_DAY) return { ...used, outlook: null };
  const perDay = value / month.finishedDays;
  const usd = perDay * month.days;
  if (usd <= monthlyUsd) return { ...used, outlook: { kind: 'on_pace', usd } };
  return { ...used, outlook: { kind: 'runs_out', dayMs: month.startMs + (Math.ceil(monthlyUsd / perDay) - 1) * DAY_MS } };
}

export const teamUsageBudgetSubjectId = (subject: TeamUsageBudgetSubjectV1): string => subject.kind === 'team' ? 'team'
  : subject.kind === 'member' ? `member:${subject.accountId}` : `project:${subject.keys[0]!.accountId}:${subject.keys[0]!.key}`;

/** One amount an owner or admin can change. */
export type TeamUsageBudgetEditLine = Readonly<{
  id: string;
  subject: TeamUsageBudgetSubjectV1;
  /** A Project's name; null when no shared name is known, and for the Team and members. */
  name: string | null;
  repository?: string;
  cents: number | null;
}>;

/** The Team, each member, the Projects that have an amount, then the others with a name or a repository, largest first. */
export function teamUsageBudgetEditLines(
  budgets: readonly TeamUsageBudgetV1[], members: readonly TeamSharedUsageMemberV1[], names: TeamSharedUsageNames | null,
): readonly TeamUsageBudgetEditLine[] {
  const centsOf = (budget: TeamUsageBudgetV1 | undefined) => budget ? Math.round(budget.monthlyUsd * 100) : null;
  const people: readonly TeamUsageBudgetSubjectV1[] = [{ kind: 'team' }, ...members.map(({ accountId }) => ({ kind: 'member' as const, accountId }))];
  const others = names ? teamSharedUsageProjectRows(members, names, 'cost').filter((row) => row.kind === 'named' && (row.name !== null || row.repository)) : [];
  const saved = budgets.flatMap((budget): readonly TeamUsageBudgetEditLine[] => {
    const { subject } = budget;
    if (subject.kind !== 'project') return [];
    const row = others.find((other) => other.keys.some((key) => subject.keys.some((own) => sameProject(names, own, key))));
    if (row) others.splice(others.indexOf(row), 1);
    // The keys that were saved stay, so the amount is found again whoever still shares the Project.
    const added = row?.keys.filter((key) => !subject.keys.some((own) => own.accountId === key.accountId && own.key === key.key)) ?? [];
    const entries = subject.keys.map((key) => teamUsageProjectName(names, key));
    const known = entries.find((entry) => entry?.name) ?? entries.find((entry) => entry);
    const repository = (row ?? known)?.repository?.repository;
    return [{ id: teamUsageBudgetSubjectId(subject), subject: { kind: 'project', keys: [...subject.keys, ...added] }, name: row?.name ?? known?.name ?? null,
      ...(repository ? { repository } : {}), cents: centsOf(budget) }];
  });
  return [
    ...people.map((subject): TeamUsageBudgetEditLine => ({ id: teamUsageBudgetSubjectId(subject), subject, name: null,
      cents: centsOf(budgets.find((budget) => teamUsageBudgetSubjectId(budget.subject) === teamUsageBudgetSubjectId(subject))) })),
    ...saved,
    ...others.map((row): TeamUsageBudgetEditLine => {
      const subject: TeamUsageBudgetSubjectV1 = { kind: 'project', keys: [...row.keys] };
      return { id: teamUsageBudgetSubjectId(subject), subject, name: row.name, ...(row.repository ? { repository: row.repository.repository } : {}), cents: null };
    }),
  ];
}

export const teamUsageBudgetText = (line: TeamUsageBudgetEditLine): string => line.cents === null ? '' : moneyCentsText(line.cents);

/** What a typed amount means: `null` is no budget, `undefined` not an amount. */
export function readTeamUsageBudgetText(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  return parseMoneyCents(text) || undefined;
}

/** The amounts that differ from the saved ones; null while something typed is not an amount. */
export function teamUsageBudgetChanges(lines: readonly TeamUsageBudgetEditLine[], drafts: Readonly<Record<string, string>>): readonly TeamUsageBudgetChangeV1[] | null {
  const changes: TeamUsageBudgetChangeV1[] = [];
  for (const { id, subject, cents: saved } of lines) {
    const text = drafts[id];
    if (text === undefined) continue;
    const cents = readTeamUsageBudgetText(text);
    if (cents === undefined) return null;
    if (cents !== saved) changes.push({ subject, monthlyUsd: cents === null ? null : cents / 100 });
  }
  return changes;
}
