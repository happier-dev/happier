import { normalizeUsageQuery, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { UsageWorkContribution, UsageWorkEvidence } from '@happier-dev/protocol/usage/usageOutcomeAllocation';

type State = NonNullable<UsageWorkEvidence['pullRequest']>['state'];

/** Development harness only (`/dev/usage-charts`): made-up priced Turns as [Agent, Project, pull request state, dollars]. */
const TURNS: readonly (readonly [string | null, string | null, State | null, number | null])[] = [
  ['claude', 'relay', 'merged', 182.4], ['claude', 'relay', 'open', 41.2], ['claude', 'relay', null, 38.5],
  ['codex', 'relay', 'merged', 66.1], ['codex', 'relay', 'closed', 12.6], ['claude', 'mobile', 'merged', 71.9],
  ['codex', 'mobile', 'draft', 24.7], ['gemini', 'mobile', null, 17.3], ['claude', 'happier-stack-workspace-website', 'merged', 44.8],
  ['opencode', 'happier-stack-workspace-website', null, 21.6], ['codex', 'billing', 'merged', 39.4], ['claude', 'billing', null, 18.2],
  ['gemini', 'docs', 'open', 14.9], ['claude', 'infra', 'merged', 13.1], ['codex', 'research', null, 9.4],
  ['opencode', 'icons', 'merged', 6.2], ['claude', 'sandbox', null, 4.1], ['claude', null, null, 33.7], ['codex', null, null, 11.2], [null, null, null, 5.3],
  ['codex', 'happier-stack-workspace-website', null, null],
];

export function createUsageWorkFlowHarnessSlice(): Readonly<{ slice: UsageQueryResultSlice; query: UsageQuery }> {
  const query = normalizeUsageQuery({ period: { relative: '30days' }, metric: 'cost', costBasis: 'estimated', timeZoneOffsetMinutes: 0,
    includeWorkEvidence: true, workProjection: 'detail' });
  const nowMs = Date.now();
  const observedAtMs = nowMs - 86_400_000;
  const contributions = TURNS.map(([agentId, name, , usd], index): UsageWorkContribution => ({
    id: `flow-${index}`, sessionId: `session-${index}`, turnId: `turn-${index}`, observedAtMs, agentId, modelId: 'model', machineId: 'machine',
    projectKey: name === null ? null : `project-${name}`, workspaceId: null, source: 'runtime',
    tokens: { input: 1000, output: 400, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1400 },
    cost: { reportedUsd: null, estimatedUsd: usd, currency: 'USD' },
  }));
  const evidence = TURNS.flatMap(([, , state], index): UsageWorkEvidence[] => state === null ? [] : [{
    sessionId: `session-${index}`, turnId: `turn-${index}`, repositoryKey: 'repo', checkpointRef: `checkpoint/${index}`,
    checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed',
    pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'example/repo',
      urlSafety: { allowedSchemes: ['https:'] } }, number: 100 + index, title: `Change ${index}`, url: `https://github.com/example/repo/pull/${100 + index}`,
      baseBranch: 'main', headBranch: `change-${index}`, state },
  }]);
  const sum = (turns: typeof TURNS) => ({ eventCount: turns.length,
    tokens: { input: 1000 * turns.length, output: 400 * turns.length, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1400 * turns.length },
    cost: { reportedUsd: null, estimatedUsd: turns.reduce((all, [, , , usd]) => all + (usd ?? 0), 0), currency: 'USD' } });
  const project = [...new Set(TURNS.flatMap(([, name]) => name === null ? [] : [name]))]
    .map(name => ({ key: `project-${name}`, label: name, ...sum(TURNS.filter(turn => turn[1] === name)) }));
  const slice = resolveUsagePageAggregation({ queries: [query], nowMs,
    accounting: [{ query, status: 'available', value: { v: 1, totals: sum(TURNS), contributions, breakdowns: { project },
      coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], range: { complete: true }, ranked: [] } } }],
    work: [{ query, status: 'available', asOfMs: nowMs, evidence, pullRequestReadSessions: contributions.map(row => row.sessionId!) }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  return { slice, query };
}
