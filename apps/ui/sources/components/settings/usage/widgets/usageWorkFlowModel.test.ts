import { describe, expect, it } from 'vitest';
import type { UsageWorkFlowSum, UsageWorkSummary } from './usageWorkPresentation';
import { projectUsageWorkFlowModel, type UsageWorkFlowNames } from './usageWorkFlowModel';

const entry = (label: string) => ({ label, color: '#000000' });
const names: UsageWorkFlowNames = { agent: id => entry(id ?? 'no agent'), otherAgents: entry('Other agents'),
  project: key => entry(key ?? 'no project'), otherProjects: entry('Other'), outcome: state => entry(state ?? 'not linked') };
const sum = (agentId: string | null, projectKey: string | null, state: UsageWorkFlowSum['state'], amount: number | null, missingCount = 0): UsageWorkFlowSum =>
  ({ agentId, projectKey, state, amount, missingCount, moneyBasis: null });
const summary = (flow: readonly UsageWorkFlowSum[], projectKeys: readonly (string | null)[]) => ({ flow,
  agents: [...new Set(flow.flatMap(row => row.agentId === null ? [] : [row.agentId]))].map(agentId => ({ agentId, amount: 1, moneyBasis: null })),
  projects: projectKeys.map(projectKey => ({ projectKey })) as unknown as UsageWorkSummary['projects'] });

describe('Agent → project → outcome', () => {
  it('leads with the ledger’s first projects, folds the rest into Other and keeps every unnamed part as its own entry', () => {
    const keys = Array.from({ length: 12 }, (_, index) => `p${index}`);
    const flow = [...keys.map((key, index) => sum('claude', key, 'merged', 100 - index)), sum(null, null, null, 7), sum('codex', 'p0', null, 3)];
    const model = projectUsageWorkFlowModel(summary(flow, [...keys.slice(0, 3), null, ...keys.slice(3)]), names);
    expect(model.projects.map(row => row.label)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'Other', 'no project']);
    expect(model.agents.map(row => row.label)).toEqual(['claude', 'codex', 'no agent']);
    expect(model.outcomes.map(row => row.label)).toEqual(['merged', 'not linked']);
    const total = (cells: typeof model.cells) => cells.reduce((all, cell) => all + (cell.value ?? 0), 0);
    expect(total(model.cells)).toBe(flow.reduce((all, row) => all + row.amount!, 0));
    const other = model.projects.find(row => row.label === 'Other')!;
    expect(total(model.cells.filter(cell => cell.project === other.id))).toBe(94 + 93 + 92 + 91 + 90 + 89);
  });

  it('keeps usage linked to a pull request whose state its host does not say', () => {
    const model = projectUsageWorkFlowModel(summary([sum('claude', 'p', 'merged', 5), sum('claude', 'p', 'unknown', 4)], ['p']), names);
    expect(model.outcomes.map(row => row.id)).toEqual(['merged', 'unknown']);
  });

  it('keeps a folded amount a least when one of its parts is not known, and unknown when none is', () => {
    const model = projectUsageWorkFlowModel(summary([sum('claude', 'p', 'open', 5), sum('claude', 'p', null, 4, 2), sum('codex', null, null, null, 1)], ['p', null]), names);
    expect(model.cells.map(({ value, partial }) => [value, partial])).toEqual([[5, false], [4, true], [null, true]]);
  });
});
