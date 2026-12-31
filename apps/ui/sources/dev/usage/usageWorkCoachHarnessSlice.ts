import { normalizeUsageQuery, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { evaluateUsageCoach } from '@happier-dev/protocol/usage/coach/evaluateUsageCoach';
import type { UsageCoachDetailFacts } from '@happier-dev/protocol/usage/coach/coachFinding';
import { resolveUsagePageAggregation, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { UsageWorkContribution, UsageWorkEvidence } from '@happier-dev/protocol/usage/usageOutcomeAllocation';

/** Development harness only (`/dev/usage-states`): made-up work and findings through the real Work and Coach owners. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The lab's branches (d2work A): [project, branch, title, pull request, state, agents, sessions, dollars, days from the first Session to the merge, lines kept]. */
const BRANCHES: readonly (readonly [string, string, string, number | null, 'merged' | 'open' | 'closed' | null, readonly string[], number, number, number, number])[] = [
  ['happier', 'glass', 'Refactor glass material pipeline', 2471, 'merged', ['claude', 'codex', 'gemini'], 14, 38, 6, 2310],
  ['happier', 'relay-retry', 'Retry relay handshake on 503', 2493, 'open', ['claude', 'codex'], 6, 32, 0, 640],
  ['happier', 'settings-remount', 'Key settings modals by route', 2502, 'open', ['claude'], 4, 12, 0, 210],
  ['happier', 'docs-search', 'Docs search index', 2465, 'merged', ['codex'], 2, 4.8, 0.4, 480],
  ['happier', 'fixtures-migrate', 'Overnight: migrate fixtures', 2480, 'closed', ['claude'], 3, 31, 0, 0],
  ['infra', 'tf-state', 'Terraform state cleanup', 318, 'merged', ['codex'], 2, 15, 1.6, 90],
  ['voice-lab', 'bench-models', 'Benchmark voice models', 44, 'merged', ['opencode', 'pi'], 5, 9.4, 4, 720],
  ['website', 'pricing-copy', 'Pricing page copy', null, null, ['claude', 'pi'], 2, 6.1, 0, 35],
];

/** This pull request's first Session isn't known, so the time to merge counts fewer than were merged. */
const START_UNKNOWN = 'bench-models';
/** Changes in this branch's checkout that nobody has committed. */
const NOT_COMMITTED = 'pricing-copy';

/** `only` keeps one branch of the list: a card for a single short pull request. */
export function createUsageWorkHarnessSlice(only?: string): Readonly<{ slice: UsageQueryResultSlice; query: UsageQuery }> {
  const rows = only === undefined ? BRANCHES : BRANCHES.filter(row => row[1] === only);
  const query = normalizeUsageQuery({ period: { relative: '30days' }, metric: 'cost', costBasis: 'estimated', timeZoneOffsetMinutes: 0,
    includeWorkEvidence: true, workProjection: 'detail' });
  const nowMs = Date.now();
  const turns = rows.flatMap((row, branch) => Array.from({ length: row[6] }, (_, session) => ({ row, branch, session })));
  const sha = (branch: number, session: number) => `${(branch + 1).toString(16)}${session.toString(16)}`.padEnd(40, 'c');
  const mergedAtMs = nowMs - DAY;
  // A merged branch's Sessions fill the days up to its merge; the others lie where they fell.
  const span = ({ row: { 4: state, 6: sessions, 8: days }, branch, session }: (typeof turns)[number]) => {
    if (state !== 'merged') {
      const startMs = nowMs - (branch * 2 + 1) * DAY - session * HOUR;
      return { startMs, endMs: startMs + HOUR / 2 };
    }
    const startMs = Math.round(mergedAtMs - days * DAY * (1 - 0.9 * session / sessions));
    return { startMs, endMs: Math.round(startMs + 0.8 * days * DAY / sessions) };
  };
  // The last Session of the two unfinished branches committed nothing; the migration's changed no file either.
  const committed = turns.filter(({ row: { 4: state, 6: sessions }, session }) => state === 'merged' || state === 'open' || session < sessions - 1);
  const contributions = turns.flatMap(turn => [span(turn).startMs, span(turn).endMs].map((observedAtMs, reading) => ({ ...turn, observedAtMs, reading })))
    .map(({ row: [project, , , , , agents, sessions, usd], branch, session, observedAtMs, reading }): UsageWorkContribution => ({
    id: `work-${branch}-${session}-${reading}`, sessionId: `session-${branch}-${session}`, turnId: `turn-${branch}-${session}`, observedAtMs,
    agentId: agents[session % agents.length]!, modelId: 'model', machineId: null, projectKey: `project-${project}`, workspaceId: null, source: 'runtime',
    tokens: { input: 500, output: 200, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 700 },
    cost: { reportedUsd: null, estimatedUsd: Math.round(usd * 100 * (session + 1) / (sessions * (sessions + 1) / 2)) / 200, currency: 'USD' } }));
  // A branch's kept lines lie unevenly over its Sessions and run against their cost, so both ends of the comparison show;
  // the migration that was thrown away was compared for nothing.
  const kept = (branch: number, session: number) => {
    const { 6: sessions, 9: lines } = rows[branch]!;
    return lines === 0 ? {} : { retainedChange: { targetSha: sha(branch, 0), method: 'changed_file_tree_comparison' as const, status: 'retained' as const,
      addedLines: Math.max(1, Math.round(lines * 2 * (sessions - session) / (sessions * (sessions + 1)))), removedLines: 0 } };
  };
  const checkpoint = (branch: number, session: number) => ({ sessionId: `session-${branch}-${session}`, turnId: `turn-${branch}-${session}`,
    checkpointRef: `checkpoint/${branch}/${session}`, checkpointCommitSha: sha(branch, session), commitSha: sha(branch, session),
    attributionScope: 'no_happier_checkpoint_overlap_observed' as const });
  const evidence = committed.flatMap((turn): UsageWorkEvidence[] => {
    const { row: [project, head, title, number, state, , , , days], branch, session } = turn;
    return number === null ? [] : [{
    ...checkpoint(branch, session), ...kept(branch, session), firstOwnCommitAtMs: span(turn).endMs, repositoryKey: `repo-${project}`, branchRepositoryKey: `repo-${project}`,
    branches: [{ ref: `refs/heads/${head}`, headSha: sha(branch, 0) }], pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'GitHub',
      baseUrl: 'https://github.com', nameWithOwner: `example/${project}`, urlSafety: { allowedSchemes: ['https:'] } }, number, title, state: state!,
      url: `https://github.com/example/${project}/pull/${number}`, baseBranch: 'main', headBranch: head, createdAtMs: Math.round(mergedAtMs - 0.4 * days * DAY),
      ...(state === 'merged' ? { mergedAtMs } : {}) } }];
  });
  const branchEvidence = committed.map(({ row: [project, head], branch, session }) => ({ ...checkpoint(branch, session), ...kept(branch, session), repositoryKey: `repo-${project}`,
    branch: { ref: `refs/heads/${head}` as const, headSha: sha(branch, 0) } }));
  const sum = (rows: readonly UsageWorkContribution[]) => ({ eventCount: rows.length,
    tokens: { input: 500 * rows.length, output: 200 * rows.length, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 700 * rows.length },
    cost: { reportedUsd: null, estimatedUsd: rows.reduce((all, row) => all + (row.cost.estimatedUsd ?? 0), 0), currency: 'USD' } });
  const project = [...new Set(rows.map(([name]) => name))]
    .map(name => ({ key: `project-${name}`, label: name, ...sum(contributions.filter(row => row.projectKey === `project-${name}`)) }));
  const checkoutFacts = turns.filter(turn => turn.row[4] !== 'closed' || committed.includes(turn)).map(({ row: [name, head], branch, session }) => ({
    sessionId: `session-${branch}-${session}`, changed: true,
    ...(head === NOT_COMMITTED ? { pendingBranch: { repositoryKey: `repo-${name}`, branch: { ref: `refs/heads/${head}` as const, headSha: sha(branch, 0) } } } : {}) }));
  const sessionStarts = turns.filter(({ row }) => row[1] !== START_UNKNOWN)
    .map(turn => ({ sessionId: `session-${turn.branch}-${turn.session}`, startedAtMs: span(turn).startMs }));
  const slice = resolveUsagePageAggregation({ queries: [query], nowMs,
    accounting: [{ query, status: 'available', value: { v: 1, totals: sum(contributions), contributions, breakdowns: { project },
      coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], range: { complete: true }, ranked: [] } } }],
    work: [{ query, status: 'available', asOfMs: nowMs, evidence, branchEvidence, checkoutFacts, sessionStarts,
      pullRequestReadSessions: turns.map(({ branch, session }) => `session-${branch}-${session}`) }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  return { slice, query };
}

/** One finding of each kind the Coach can witness, with samples across the week so its mini charts have a shape. */
export function createUsageCoachHarnessSlice(empty: UsageQueryResultSlice): UsageQueryResultSlice {
  const nowMs = Date.now();
  const at = (index: number) => nowMs - (12 - index) * 14 * HOUR;
  const cache = (id: string, index: number, missCause: 'ttl_expired' | 'prefix_change', tokens: number) => ({ evidenceId: id, observedAtMs: at(index),
    inputId: `input-${id}`, boundary: 'agent_native_request' as const, cacheOutcome: 'miss' as const, missCause, cacheWriteTokens: tokens,
    idleMs: 11 * 60_000, ttlMs: 5 * 60_000, prefixDigest: `next-${id}`, previousPrefixDigest: `before-${id}`, sessionId: 'session-1', turnId: `turn-${id}` });
  const samples = Array.from({ length: 11 }, (_, index) => index);
  const detail: UsageCoachDetailFacts = {
    coverage: 'complete',
    permissions: samples.map(index => ({ workId: 'work', requestId: `ask-${index}`, requestedAtMs: at(index),
      decidedAtMs: at(index) + [9, 14, 4, 22, 31, 12, 6, 18, 8, 5, 11][index]! * 60_000, toolId: 'shell', answeringClientCategory: null })),
    compactions: samples.slice(0, 5).map(index => ({ evidenceId: `compact-${index}`, observedAtMs: at(index), sessionId: 'session-2', turnId: `turn-${index}`, immediateRefillToLimit: true })),
    loops: samples.slice(0, 6).map(index => ({ evidenceId: `loop-${index}`, observedAtMs: at(index), turnId: 'turn-loop', operationKey: 'migrate-fixtures',
      errorDigest: 'same', outcome: 'failed', progress: 'none' })),
    fileReads: samples.map(index => ({ evidenceId: `read-${index}`, observedAtMs: at(index), turnId: 'turn-read', fileKey: 'SettingsModal.tsx',
      versionDigest: 'same', selectionKey: 'all', reason: index === 0 ? 'required' : 'redundant' })),
    nativeCache: [...samples.map(index => cache(`idle-${index}`, index, 'ttl_expired', 40_000 + 9_000 * (index % 4))),
      ...samples.slice(0, 6).map(index => cache(`prefix-${index}`, index, 'prefix_change', 90_000 + 20_000 * (index % 3)))],
    mcpUsage: [{ v: 1, evidenceId: 'mcp', sessionId: 'session-3', turnId: 'turn-mcp', observedAtMs: at(11), window: { startMs: at(0), endMs: at(11) }, coverage: 'complete',
      bindings: ['figma', 'linear', 'sentry-old'].map(id => ({ serverId: id, bindingId: id, bindingRevision: 1, serverRevision: 1, catalogRevision: 1, toolCallCount: 0, schemaBytes: null })) }],
    effortAudits: samples.slice(0, 4).map(index => ({ evidenceId: `effort-${index}`, observedAtMs: at(index), effort: 'high', outputTokens: 2_000 + index * 300, thinkingTokens: 21_000 + index * 4_000 })),
    subagentUsage: samples.slice(0, 4).map(index => ({ evidenceId: `fanout-${index}`, observedAtMs: at(index), parentTokens: 40_000, subagentTokens: 180_000 + index * 60_000 })),
  };
  const component = { sourceId: '1'.repeat(64), kind: 'instructions' as const, digest: 'a'.repeat(64), location: 'system' as const, byteLength: 25_600,
    tokenCount: null, tokenizerId: null, cacheClass: 'unknown' as const, overlap: 'none' as const };
  const coach = evaluateUsageCoach({ queryKey: empty.key, period: { startMs: nowMs - 7 * DAY, endMs: nowMs }, asOfMs: nowMs, currentness: 'current', detail,
    composition: samples.map(index => ({ v: 1, evidenceId: `prompt-${index}`, sessionId: 'session-1', turnId: `turn-${index}`, inputId: `input-${index}`, observedAtMs: at(index),
      boundary: 'host_pre_dispatch', deliveryKind: 'newTurn', coverage: 'host_only', components: [component, { ...component, sourceId: '2'.repeat(64) }],
      nativePrefix: null, contextWindowTokens: null })), compositionCoverage: 'complete',
    admittedRemedies: [] }, bundledUsageModelPriceCatalog);
  return { ...empty, coach };
}
