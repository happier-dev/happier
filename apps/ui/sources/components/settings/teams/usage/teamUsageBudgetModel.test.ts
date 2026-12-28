import { changeTeamUsageBudgetsV1, type TeamUsageBudgetSubjectV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';
import { describe, expect, it } from 'vitest';

import { teamSharedUsageMemberFixture as member } from '@/dev/testkit/fixtures/teamSharedUsageFixtures';
import type { TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';

import { readTeamUsageBudgetUse, resolveTeamUsageBudgetMonth, teamUsageBudgetChanges, teamUsageBudgetEditLines } from './teamUsageBudgetModel';

const on = (day: number) => resolveTeamUsageBudgetMonth(Date.UTC(2026, 9, day, 10));
const TEAM: TeamUsageBudgetSubjectV1 = { kind: 'team' };
const project = (accountId: string, key: string): TeamUsageBudgetSubjectV1 => ({ kind: 'project', keys: [{ accountId, key }] });
const use = (subject: TeamUsageBudgetSubjectV1, monthlyUsd: number, members: readonly ReturnType<typeof member>[], day = 11, names: TeamSharedUsageNames = {}) =>
  readTeamUsageBudgetUse({
    subject: subject.kind === 'project'
      ? teamUsageBudgetEditLines([{ subject, monthlyUsd }], members, names).find((line) => line.cents !== null)!.subject
      : subject,
    monthlyUsd,
  }, members, on(day));

describe('a month’s budget', () => {
  it('says whether the amount will last, from the month’s finished days', () => {
    // Ten finished days of October's 31.
    const members = [member({ accountId: 'ada', days: [60, 30] }), member({ accountId: 'bo', days: [10] }), member({ accountId: 'cy' })];
    expect(use(TEAM, 400, members)).toMatchObject({ kind: 'used', value: 100, bound: 'exact', outlook: { kind: 'on_pace', usd: 310 } });
    expect(use(TEAM, 205, members)).toMatchObject({ outlook: { kind: 'runs_out', dayMs: Date.UTC(2026, 9, 21) } });
    expect(use(TEAM, 80, members)).toMatchObject({ outlook: { kind: 'over', usd: 20 } });
    expect(use({ kind: 'member', accountId: 'bo' }, 80, members)).toMatchObject({ value: 10, outlook: { kind: 'on_pace', usd: 31 } });
  });

  it('gives no outlook before three days are over, and nothing used on the first', () => {
    const members = [member({ accountId: 'ada', days: [10] })];
    expect(on(3)).toMatchObject({ days: 31, finishedDays: 2 });
    expect(use(TEAM, 100, members, 3)).toEqual({ kind: 'used', value: 10, bound: 'exact', outlook: null });
    expect(use(TEAM, 200, members, 4)).toMatchObject({ outlook: { kind: 'on_pace' } });
    // An amount that is already gone needs no guess.
    expect(use(TEAM, 4, members, 2)).toMatchObject({ outlook: { kind: 'over', usd: 6 } });
    expect(use(TEAM, 100, members, 1)).toEqual({ kind: 'not_started' });
  });

  it('never calls an unknown or withheld amount zero', () => {
    const unpriced = member({ accountId: 'ada', days: [5], unpricedAgents: ['codex'] });
    expect(use(TEAM, 100, [unpriced])).toMatchObject({ kind: 'used', value: null, unpriced: 'unpriced', outlook: null });
    // Part of the use has a price: the amount counts only that part, and the line says so.
    const priced = member({ accountId: 'bo', days: [5] });
    expect(use(TEAM, 100, [unpriced, priced])).toMatchObject({ value: 5, bound: 'at_least', unpriced: 'part_unpriced' });
    expect(use(TEAM, 100, [priced])).not.toHaveProperty('unpriced');
    const partial = member({ accountId: 'ada', days: [5], coverage: { status: 'partial', reasons: ['incomplete_history'] } });
    expect(use(TEAM, 100, [partial])).toMatchObject({ value: 5, bound: 'at_least', outlook: { kind: 'on_pace' } });
    expect(use(TEAM, 4, [partial])).toMatchObject({ outlook: { kind: 'over', usd: 1 } });
    expect(use({ kind: 'member', accountId: 'cy' }, 100, [member({ accountId: 'cy' })])).toEqual({ kind: 'not_shared' });
    expect(use(TEAM, 100, [member({ accountId: 'cy' })])).toEqual({ kind: 'not_shared' });
  });

  it('counts a Project for everybody who works in its repository, and says when nobody shares it any more', () => {
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'invented/harbor' } as const;
    const names: TeamSharedUsageNames = {
      ada: { projects: { a1: { name: 'Harbor', anchor: 'a1', repository }, a2: { name: 'Harbor', anchor: 'a1', repository } } },
      bo: { projects: { b1: { name: 'harbor-app', anchor: 'b1', repository }, b2: { name: 'Harbor', anchor: 'b2' } } },
    };
    const ada = member({ accountId: 'ada', days: [10], projects: { a2: 0.5, unknown: 0.5 } });
    const bo = member({ accountId: 'bo', days: [20], projects: { b1: 0.25, b2: 0.75 } });
    expect(use(project('ada', 'a1'), 100, [ada, bo], 11, names)).toMatchObject({ value: 10 });
    // Without names the saved key alone still finds its own amount.
    expect(use(project('bo', 'b1'), 100, [ada, bo])).toMatchObject({ value: 5 });
    // Shared, and not used yet this month.
    expect(use(project('ada', 'a1'), 100, [member({ accountId: 'ada', days: [3], projects: { a9: 1 } })], 11, names)).toMatchObject({ value: 0 });
    expect(use(project('ada', 'a1'), 100, [member({ accountId: 'ada', days: [3] }), bo], 11, names)).toEqual({ kind: 'not_shared' });
  });

  it('edits and measures separate Projects in one repository without losing their aliases', () => {
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'invented/harbor' } as const;
    const names: TeamSharedUsageNames = {
      ada: { projects: {
        harbor: { name: 'Harbor', anchor: 'harbor', repository },
        harborOld: { name: 'Harbor', anchor: 'harbor', repository },
        lantern: { name: 'Lantern', anchor: 'lantern', repository },
      } },
      bo: { projects: { dock: { name: 'Dock', anchor: 'dock', repository } } },
    };
    const members = [
      member({ accountId: 'ada', days: [20], projects: { harbor: 0.6, harborOld: 0.2, lantern: 0.2 } }),
      member({ accountId: 'bo', days: [10], projects: { dock: 1 } }),
    ];
    const harbor = { subject: project('ada', 'harbor'), monthlyUsd: 80 };
    const lantern = { subject: project('ada', 'lantern'), monthlyUsd: 20 };
    const budgets = [lantern, harbor];
    const lines = teamUsageBudgetEditLines(budgets, members, names);
    const smaller = lines.find(({ cents }) => cents === 2000)!;
    const changes = teamUsageBudgetChanges(lines, { [smaller.id]: '30' })!;
    const reloaded = changeTeamUsageBudgetsV1(budgets, changes);
    expect(reloaded).toEqual([harbor, { ...lantern, monthlyUsd: 30 }]);
    expect(use(harbor.subject, 80, members, 11, names)).toMatchObject({ value: 26 });
    expect(use(lantern.subject, 30, members, 11, names)).toMatchObject({ value: 4 });
  });

  it('keeps both amounts of two people’s budgets once their Projects turn out to share a repository', () => {
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'invented/harbor' } as const;
    const names: TeamSharedUsageNames = {
      ada: { projects: { harbor: { name: 'Harbor', anchor: 'harbor', repository } } },
      bo: { projects: { dock: { name: 'Dock', anchor: 'dock', repository } } },
    };
    const members = [
      member({ accountId: 'ada', days: [20], projects: { harbor: 1 } }),
      member({ accountId: 'bo', days: [10], projects: { dock: 1 } }),
    ];
    const harbor = { subject: project('ada', 'harbor'), monthlyUsd: 80 };
    const dock = { subject: project('bo', 'dock'), monthlyUsd: 20 };
    const lines = teamUsageBudgetEditLines([harbor, dock], members, names);
    const changes = teamUsageBudgetChanges(lines, { [lines.find(({ cents }) => cents === 2000)!.id]: '30' })!;
    expect(changeTeamUsageBudgetsV1([harbor, dock], changes)).toEqual([harbor, { ...dock, monthlyUsd: 30 }]);
  });

  it('distinguishes an unread Project budget from a lower bound and from discontinuous readings', () => {
    const subject: TeamUsageBudgetSubjectV1 = { kind: 'project', keys: [{ accountId: 'ada', key: 'a1' }, { accountId: 'bo', key: 'b1' }] };
    const unread = member({ accountId: 'ada', days: [], agents: {}, level: 'projects', coverage: { status: 'unknown', range: { complete: false } } });
    const read = member({ accountId: 'bo', days: [5], projects: { b1: 1 } });
    expect(use(subject, 100, [unread])).toMatchObject({ kind: 'used', value: null, outlook: null });
    expect(use(subject, 100, [unread, read])).toMatchObject({ value: 5, bound: 'at_least', outlook: { kind: 'on_pace' } });
    const fromHistory = (reason: 'incomplete_history' | 'counter_discontinuity') =>
      member({ accountId: 'bo', days: [5], projects: { b1: 1 }, coverage: { status: 'partial', reasons: [reason] } });
    expect(use(subject, 100, [fromHistory('incomplete_history')])).toMatchObject({ value: 5, bound: 'at_least', outlook: { kind: 'on_pace' } });
    expect(use(subject, 100, [fromHistory('counter_discontinuity')])).toMatchObject({ value: 5, bound: 'partial', outlook: { kind: 'on_pace' } });
    // A member's total does not identify any of their Projects.
    const totals = member({ accountId: 'ada', days: [90] });
    expect(use(subject, 100, [totals, read])).toMatchObject({ value: 5, bound: 'exact' });
  });
});

describe('changing budgets', () => {
  const members = [member({ accountId: 'ada', days: [10], projects: { a1: 0.5, a2: 0.5 } }), member({ accountId: 'cy' })];
  const names: TeamSharedUsageNames = { ada: { projects: { a1: { name: 'Harbor', anchor: 'a1' }, a2: { name: 'Lantern', anchor: 'a2' } } } };

  it('offers the Team, every member and every named Project once, with the amounts already set', () => {
    const gone = { subject: project('dee', 'd1'), monthlyUsd: 5 };
    const lines = teamUsageBudgetEditLines([{ subject: project('ada', 'a2'), monthlyUsd: 40 }, gone], members, names);
    expect(lines.map((line) => [line.subject.kind, line.name, line.cents])).toEqual([
      ['team', null, null], ['member', null, null], ['member', null, null], ['project', 'Lantern', 4000], ['project', null, 500], ['project', 'Harbor', null]]);
  });

  it('offers a Project without a name by its repository', () => {
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'invented/beacon' } as const;
    const unnamed: TeamSharedUsageNames = { ada: { projects: { a1: { name: null, anchor: 'a1', repository }, a2: { name: null, anchor: 'a2' } } } };
    const projectsOf = (budgets: Parameters<typeof teamUsageBudgetEditLines>[0]) => teamUsageBudgetEditLines(budgets, members, unnamed)
      .filter(({ subject }) => subject.kind === 'project').map(({ name, repository: shown, cents }) => ({ name, repository: shown, cents }));
    expect(projectsOf([])).toEqual([{ name: null, repository: 'invented/beacon', cents: null }]);
    expect(projectsOf([{ subject: project('ada', 'a1'), monthlyUsd: 5 }])).toEqual([{ name: null, repository: 'invented/beacon', cents: 500 }]);
  });

  it('sends only what changed, and removes an emptied amount', () => {
    const lines = teamUsageBudgetEditLines([{ subject: TEAM, monthlyUsd: 40 }, { subject: { kind: 'member', accountId: 'cy' }, monthlyUsd: 7 }], members, names);
    const [team, ada, cy] = lines;
    expect(teamUsageBudgetChanges(lines, { [team!.id]: '40.00', [ada!.id]: ' 12,5 ', [cy!.id]: '' })).toEqual([
      { subject: { kind: 'member', accountId: 'ada' }, monthlyUsd: 12.5 }, { subject: { kind: 'member', accountId: 'cy' }, monthlyUsd: null }]);
    for (const text of ['1,000', '0', 'ten', '-5']) expect(teamUsageBudgetChanges(lines, { [team!.id]: text })).toBeNull();
  });
});
