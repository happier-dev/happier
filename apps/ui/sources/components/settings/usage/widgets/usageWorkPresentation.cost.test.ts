import { describe, expect, it } from 'vitest';
import {
  allocateUsageOutcomes,
  type UsageWorkContribution,
  type UsageWorkEvidence,
  type UsageWorkProjection,
} from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import { summarizeUsageWork, summarizeUsageWorkSession } from './usageWorkPresentation';

const baseTokens = {
  input: 100,
  output: 40,
  reasoning: 0,
  cacheRead: 20,
  cacheWrite: 0,
  total: 160,
};

function makePullRequest(number: number) {
  return {
    provider: {
      id: 'forge',
      kind: 'github' as const,
      displayName: 'GitHub',
      baseUrl: 'https://github.com',
      nameWithOwner: 'owner/repo',
      urlSafety: { allowedSchemes: ['https:'] },
    },
    number,
    title: `PR ${number}`,
    url: `https://github.com/owner/repo/pull/${number}`,
    baseBranch: 'main',
    headBranch: `feat-${number}`,
    state: 'merged' as const,
  };
}

describe('usageWorkPresentation O(N) cost contracts & parity', () => {
  it('leaves unallocated branch detail and nonselected price facts unread by the Work overview', () => {
    let priceFactReads = 0;
    let branchDetailReads = 0;
    const contributions: UsageWorkContribution[] = Array.from({ length: 20 }, (_, index) => ({
      id: `c-${index}`, sessionId: 'session', turnId: `turn-${index}`, observedAtMs: index,
      agentId: 'claude', modelId: 'model', machineId: 'machine', projectKey: 'project', workspaceId: null,
      source: 'runtime', tokens: baseTokens, cost: { reportedUsd: 0.1, estimatedUsd: null, currency: 'USD',
        get pricingSource() { priceFactReads++; return 'effective_model_prices' as const; } },
    }));
    const graph = allocateUsageOutcomes({ contributions, evidence: [] });
    const summary = summarizeUsageWork({ ...graph, branchAllocations: graph.branchAllocations.map(allocation => ({
      ...allocation,
      get evidence() { branchDetailReads++; return allocation.evidence; },
    })) }, contributions, { metric: 'cost', costBasis: 'reported' });

    expect([summary.total, summary.unallocated, summary.projects[0]?.sessions[0]?.amount]).toEqual([2, 2, 2]);
    expect(summary.branches).toEqual([]);
    expect({ priceFactReads, branchDetailReads }).toEqual({ priceFactReads: 0, branchDetailReads: 0 });
  });

  it('avoids O(N^2) groupUsageWorkTurns spread copies and redundant breakdown folding in summarizeUsageWorkSession', () => {
    const count = 300;
    let breakdownEntryReads = 0;
    const contributions: UsageWorkContribution[] = Array.from({ length: count }, (_, i) => {
      const trackedBreakdown = new Proxy({ input: 0.005, output: 0.005 }, {
        get(target, prop, receiver) {
          if (prop === 'input' || prop === 'output') breakdownEntryReads++;
          return Reflect.get(target, prop, receiver);
        },
      });
      const cost = {
        reportedUsd: 0.01,
        estimatedUsd: 0.02,
        currency: 'USD',
        costSource: 'provider_reported' as const,
        breakdown: trackedBreakdown,
      };
      return {
        id: `c-${i}`,
        sessionId: 'sess-1',
        turnId: 'turn-single',
        observedAtMs: 1_000 + i,
        agentId: 'claude',
        modelId: 'claude-sonnet',
        machineId: 'm1',
        projectKey: 'proj-1',
        workspaceId: null,
        source: 'runtime',
        tokens: baseTokens,
        cost,
      };
    });

    const graph = allocateUsageOutcomes({ contributions, evidence: [] });

    let iteratorSteps = 0;
    const nativeIterator = Array.prototype[Symbol.iterator];
    // Vitest's spy dispatch iterates arrays itself. Instrument only the synchronous production call.
    Array.prototype[Symbol.iterator] = function (this: unknown[]) {
      const iterator = nativeIterator.call(this);
      const next = iterator.next.bind(iterator);
      iterator.next = () => {
        const step = next();
        if (!step.done) iteratorSteps++;
        return step;
      };
      return iterator;
    };

    let autopsy: ReturnType<typeof summarizeUsageWorkSession>;
    try {
      autopsy = summarizeUsageWorkSession(graph, contributions, { metric: 'cost', costBasis: 'auto' }, 'sess-1');
    } finally {
      Array.prototype[Symbol.iterator] = nativeIterator;
    }

    expect(autopsy.turns).toHaveLength(1);
    expect(autopsy.turns[0]!.contributionIds).toHaveLength(count);
    expect(autopsy.turns[0]!.amount).toBeCloseTo(3.0, 6);
    expect(autopsy.costTimeline).toHaveLength(count);
    expect(autopsy.costTimeline.at(-1)!.amount).toBeCloseTo(3.0, 6);
    expect(autopsy.costTimelineBasis).toEqual({ kind: 'reported', currency: 'USD' });

    // Old code: groupUsageWorkTurns spread copies alone perform N*(N-1)/2 = 44,850 array iterator steps,
    // and addUsageCostForMode + aggregateUsageContributionCosts fold breakdown entries on every step.
    expect(iteratorSteps).toBeLessThan(10_000);
    expect(breakdownEntryReads).toBe(0);
  });

  it('indexes branch evidence in O(E) instead of O(E_o * E_b) nested .some() and skips breakdown reads in summarizeUsageWork', () => {
    const evidenceCount = 200;
    let branchDetailReads = 0;
    let branchCommitShaReads = 0;
    let breakdownEntryReads = 0;

    const trackedBreakdown = new Proxy({ input: 1.0, output: 0.5 }, {
      get(target, prop, receiver) {
        if (prop === 'input' || prop === 'output') breakdownEntryReads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const trackedCost = {
      reportedUsd: 1.5,
      estimatedUsd: 2.0,
      currency: 'USD',
      costSource: 'provider_reported' as const,
      breakdown: trackedBreakdown,
    };

    const contribution: UsageWorkContribution = {
      id: 'c-branch',
      sessionId: 'sess-b',
      turnId: 'turn-b',
      observedAtMs: 2_000,
      agentId: 'claude',
      modelId: 'claude-sonnet',
      machineId: 'm1',
      projectKey: 'proj-b',
      workspaceId: null,
      source: 'runtime',
      tokens: baseTokens,
      cost: trackedCost,
    };

    const branchObj = {
      repositoryKey: 'repo-1',
      ref: 'refs/heads/feat',
      headSha: 'h'.repeat(40),
    };
    const branchKey = JSON.stringify(['branch', branchObj.repositoryKey, branchObj.ref, branchObj.headSha]);

    const branchEvidence = Array.from({ length: evidenceCount }, (_, i) => {
      const hex = i.toString(16).padStart(40, '0');
      const item = {
        sessionId: 'sess-b',
        turnId: 'turn-b',
        repositoryKey: 'repo-1',
        checkpointRef: `cp/${i}`,
        checkpointCommitSha: hex,
        commitSha: hex,
        attributionScope: 'no_happier_checkpoint_overlap_observed' as const,
        branch: branchObj,
      };
      return new Proxy(item, {
        get(target, prop, receiver) {
          if (prop === 'commitSha') branchCommitShaReads++;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const outcomeEvidence = Array.from({ length: evidenceCount }, (_, i) => {
      // Only the very last item matches branchEvidence[evidenceCount - 1], forcing worst-case scan in old code.
      const hex = i === evidenceCount - 1
        ? (evidenceCount - 1).toString(16).padStart(40, '0')
        : (10_000 + i).toString(16).padStart(40, '0');
      return {
        sessionId: 'sess-b',
        turnId: 'turn-b',
        repositoryKey: 'repo-1',
        branchRepositoryKey: 'repo-1',
        checkpointRef: `cp/${i}`,
        checkpointCommitSha: hex,
        commitSha: hex,
        attributionScope: 'no_happier_checkpoint_overlap_observed' as const,
        branches: [branchObj],
        pullRequest: makePullRequest(i + 1),
      };
    });

    const outcome = {
      key: 'pr:owner/repo#200',
      repositoryKey: 'repo-1',
      pullRequest: makePullRequest(200),
    };

    const graph: UsageWorkProjection = {
      allocations: [{
        contributionId: contribution.id,
        reason: 'allocated',
        outcome,
        evidence: outcomeEvidence,
      }],
      branchAllocations: [{
        contributionId: contribution.id,
        reason: 'allocated',
        branch: { key: branchKey, repositoryKey: 'repo-1', branch: branchObj },
        get evidence() { branchDetailReads++; return branchEvidence; },
      }],
      outcomes: [{ ...outcome, contributionIds: [contribution.id] }],
      branches: [{ key: branchKey, repositoryKey: 'repo-1', branch: branchObj, contributionIds: [contribution.id] }],
    };

    const summary = summarizeUsageWork(graph, [contribution], { metric: 'cost', costBasis: 'auto' }, new Set(['proj-b']));
    expect(summary.total).toBeCloseTo(1.5, 6);
    expect(summary.allocated).toBeCloseTo(1.5, 6);
    expect(summary.branches).toHaveLength(1);
    expect(summary.branches[0]!.linkedPullRequests).toHaveLength(1);
    expect(summary.branches[0]!.linkedPullRequests[0]!.number).toBe(200);
    expect(summary.projects[0]!.branches[0]!.linkedPullRequests).toHaveLength(1);

    // Old nested `.some()` runs 200 * 200 = 40,000 commitSha reads per groupBranches call (80,000 total).
    // Indexed Set reads each branch evidence item once per groupBranches call (~800 total including commits set).
    expect(branchCommitShaReads).toBeLessThan(2_000);
    expect(branchDetailReads).toBe(1);
    // Streaming partition accumulator with empty observedCost skips breakdown entry folding entirely.
    expect(breakdownEntryReads).toBe(0);
  });

  it('preserves exact reportedTotalContributionIds scope semantics in both summarizeUsageWork and summarizeUsageWorkSession', () => {
    const contributions: UsageWorkContribution[] = [
      {
        id: 'part-1',
        sessionId: 's1',
        turnId: 't1',
        observedAtMs: 100,
        agentId: 'claude',
        modelId: 'm',
        machineId: 'm1',
        projectKey: 'p1',
        workspaceId: null,
        source: 'runtime',
        tokens: baseTokens,
        cost: { reportedUsd: 2, estimatedUsd: 2, currency: 'USD', costSource: 'provider_reported', reportedTotalId: 'total-1' },
      },
      {
        id: 'part-2',
        sessionId: 's1',
        turnId: 't1',
        observedAtMs: 200,
        agentId: 'claude',
        modelId: 'm',
        machineId: 'm1',
        projectKey: 'p1',
        workspaceId: null,
        source: 'runtime',
        tokens: baseTokens,
        cost: { reportedUsd: 3, estimatedUsd: 3, currency: 'USD', costSource: 'provider_reported', reportedTotalId: 'total-1' },
      },
      {
        id: 'total-1',
        sessionId: 's1',
        turnId: 't1',
        observedAtMs: 300,
        agentId: 'claude',
        modelId: 'm',
        machineId: 'm1',
        projectKey: 'p1',
        workspaceId: null,
        source: 'runtime',
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: {
          reportedUsd: 4.5,
          estimatedUsd: 0,
          currency: 'USD',
          costSource: 'provider_reported',
          reportedTotalContributionIds: ['part-1', 'part-2'],
        },
      },
      {
        id: 'after-1',
        sessionId: 's1',
        turnId: 't2',
        observedAtMs: 400,
        agentId: 'claude',
        modelId: 'm',
        machineId: 'm1',
        projectKey: 'p1',
        workspaceId: null,
        source: 'runtime',
        tokens: baseTokens,
        cost: { reportedUsd: 1.5, estimatedUsd: 1.5, currency: 'USD', costSource: 'provider_reported' },
      },
    ];
    const ev: UsageWorkEvidence[] = [{
      sessionId: 's1',
      turnId: 't1',
      repositoryKey: 'repo',
      checkpointRef: 'cp/1',
      checkpointCommitSha: 'a'.repeat(40),
      commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed',
      pullRequest: makePullRequest(1),
    }];
    const graph = allocateUsageOutcomes({ contributions, evidence: ev });

    const summary = summarizeUsageWork(graph, contributions, { metric: 'cost', costBasis: 'auto' }, new Set(['p1']));
    // Complete total (4.5) covers part-1 + part-2, plus after-1 (1.5) = 6.0.
    expect(summary.total).toBeCloseTo(6.0, 6);
    expect(summary.allocated).toBeCloseTo(4.5, 6);
    expect(summary.unallocated).toBeCloseTo(1.5, 6);

    const tokenSummary = summarizeUsageWork(graph, contributions, { metric: 'tokens', costBasis: 'auto' }, new Set(['p1']));
    expect(tokenSummary.total).toBe(160 * 3);

    const session = summarizeUsageWorkSession(graph, contributions, { metric: 'cost', costBasis: 'auto' }, 's1');
    // Unresolved reportedTotalId members stay null until the owning total-1 row completes the scope.
    expect(session.costTimeline.map(row => row.amount)).toEqual([null, null, 4.5, 6]);
    expect(session.turns.find(t => t.turnId === 't1')?.amount).toBeCloseTo(4.5, 6);
    expect(session.turns.find(t => t.turnId === 't2')?.amount).toBeCloseTo(1.5, 6);
  });
});
