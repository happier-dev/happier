import type { UsageWorkFlowCell, UsageWorkFlowEntry, UsageWorkFlowModel } from '@happier-dev/plugin-ui/presentation';
import { leadingUsageRows } from './usageBodyKit';
import type { UsageWorkPullRequestState, UsageWorkSummary } from './usageWorkPresentation';

/** How the page already names and colours an Agent, a Project and an outcome; null is what the records do not say. */
export type UsageWorkFlowNames = Readonly<{
  agent: (agentId: string | null) => Omit<UsageWorkFlowEntry, 'id'>;
  otherAgents: Omit<UsageWorkFlowEntry, 'id'>;
  project: (projectKey: string | null) => Omit<UsageWorkFlowEntry, 'id'>;
  otherProjects: Omit<UsageWorkFlowEntry, 'id'>;
  outcome: (state: UsageWorkPullRequestState | null) => Omit<UsageWorkFlowEntry, 'id'>;
}>;

const OUTCOMES: readonly (UsageWorkPullRequestState | null)[] = ['merged', 'open', 'draft', 'closed', 'unknown', null];
const OTHER = 'other';
const NONE = 'none';
const named = (id: string) => `id:${id}`;

/**
 * The ledger's sums as a flow: the Agents and Projects its lists lead with, everything behind them as Other, and what
 * has no Agent, no Project or no linked PR as an entry of its own. Nothing is dropped, so the parts stay the total.
 */
export function projectUsageWorkFlowModel(summary: Pick<UsageWorkSummary, 'flow' | 'agents' | 'projects'>, names: UsageWorkFlowNames): UsageWorkFlowModel {
  const agents = leadingUsageRows(summary.agents, false).rows.map(row => row.agentId);
  const projects = leadingUsageRows(summary.projects.flatMap(row => row.projectKey === null ? [] : [row.projectKey]), false).rows;
  const leadAgents = new Set(agents);
  const leadProjects = new Set(projects);
  const place = (lead: ReadonlySet<string>, id: string | null) => id === null ? NONE : lead.has(id) ? named(id) : OTHER;
  const cells = new Map<string, { agent: string; project: string; outcome: string; value: number | null; partial: boolean }>();
  for (const row of summary.flow) {
    const agent = place(leadAgents, row.agentId), project = place(leadProjects, row.projectKey), outcome = row.state ?? NONE;
    const key = JSON.stringify([agent, project, outcome]);
    const known = cells.get(key);
    cells.set(key, { agent, project, outcome,
      value: row.amount === null ? known?.value ?? null : (known?.value ?? 0) + row.amount,
      partial: known?.partial === true || row.amount === null || row.missingCount > 0 });
  }
  const used = (part: 'agent' | 'project' | 'outcome') => new Set([...cells.values()].map(cell => cell[part]));
  const usedAgents = used('agent'), usedProjects = used('project'), usedOutcomes = used('outcome');
  return {
    agents: [...agents.map(id => ({ id: named(id), ...names.agent(id) })), { id: OTHER, ...names.otherAgents }, { id: NONE, ...names.agent(null) }]
      .filter(entry => usedAgents.has(entry.id)),
    projects: [...projects.map(key => ({ id: named(key), ...names.project(key) })), { id: OTHER, ...names.otherProjects }, { id: NONE, ...names.project(null) }]
      .filter(entry => usedProjects.has(entry.id)),
    outcomes: OUTCOMES.map(state => ({ id: state ?? NONE, ...names.outcome(state) })).filter(entry => usedOutcomes.has(entry.id)),
    cells: [...cells.values()].sort((a, b) => (b.value ?? -1) - (a.value ?? -1)) satisfies UsageWorkFlowCell[],
  };
}
