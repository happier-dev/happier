import { describe, expect, it, vi } from 'vitest';
import type { HomeEconomicsOverviewV1 } from '@happier-dev/protocol/home/economics';
import type { HomeBillingPersonGetResultV1 } from '@happier-dev/protocol/home/governance';
import {
  allocateUsageOutcomes,
  type UsageWorkContribution,
  type UsageWorkEvidence,
} from '@happier-dev/protocol/usage/usageOutcomeAllocation';

import {
  buildHomePlansFields,
  resolveHomePlansCell,
  type HomePlansDraft,
} from '@/components/settings/home/plans/homePlansEditorModel';
import {
  formatHomeBillingCreditAmount,
  formatHomeBillingCreditChange,
  formatHomeBillingResetAmount,
  homeBillingFacts,
} from '@/components/settings/home/governance/billing/homeBillingPresentation';
import { buildHomeEconomicsStatement } from '@/components/settings/home/economics/homeEconomicsStatement';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import {
  summarizeUsageWork,
  summarizeUsageWorkSession,
} from './widgets/usageWorkPresentation';

describe('W31-U UI Usage, Plans & Billing Read-View Cost Contracts', () => {
  it('caches Intl.NumberFormat and locale separators across Home Plans editor cells and edits', () => {
    const planIds = ['free', 'pro', 'team'];
    const baseLimits = {
      sessionRetentionDays: 90,
      subagentRetentionDays: 30,
      toolOutputRetentionDays: 30,
      pinnedSessions: 10,
      artifactStorageBytes: 5 * 1024 * 1024 * 1024,
      includedManagedServers: 1,
      includedServerMonitors: 2,
    };
    const catalog = {
      v: 1 as const,
      graceDays: 7,
      plans: planIds.map((id) => ({
        id,
        name: id.toUpperCase(),
        limits: baseLimits,
        prices: [],
      })),
      teams: null,
      supporter: null,
    };
    const fields = buildHomePlansFields({
      revision: 1,
      catalog,
      effective: catalog,
      fields: [
        ...planIds.flatMap((id) => [
          { path: `plans.${id}.limits.sessionRetentionDays`, protocolDefault: 90, effectiveValue: 90, isOverridden: false },
          { path: `plans.${id}.limits.pinnedSessions`, protocolDefault: 10, effectiveValue: 10, isOverridden: false },
          { path: `plans.${id}.limits.artifactStorageBytes`, protocolDefault: 5_368_709_120, effectiveValue: 5_368_709_120, isOverridden: false },
          { path: `plans.${id}.limits.includedManagedServers`, protocolDefault: 1, effectiveValue: 1, isOverridden: false },
        ]),
        { path: 'graceDays', protocolDefault: 7, effectiveValue: 7, isOverridden: false },
      ],
      scheduled: null,
    });

    const draft: HomePlansDraft = {
      resetAll: false,
      entries: Object.fromEntries(
        fields.ordered.map((field) => [
          field.path,
          { kind: 'text' as const, text: field.kind === 'storage' ? '12.5' : '1,250' },
        ]),
      ),
    };

    const OriginalNumberFormat = Intl.NumberFormat;
    let nfConstructions = 0;
    const nfSpy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      nfConstructions++;
      return new OriginalNumberFormat(...args);
    } as unknown as typeof Intl.NumberFormat);

    try {
      for (let pass = 0; pass < 10; pass++) {
        for (const field of fields.ordered) {
          const cell = resolveHomePlansCell(fields, field, draft, 'en-US');
          expect(cell.state).toBe('edited');
        }
      }
    } finally {
      nfSpy.mockRestore();
    }

    // Old code constructs new Intl.NumberFormat on every groupSeparator/decimalSeparator/formatFieldNumber call (~400+ times).
    // Fixed code reuses cached formatters + cached separators (<= 4 constructions).
    expect(nfConstructions).toBeLessThanOrEqual(4);
  });

  it('caches Intl.NumberFormat across Home Billing timeline rows and avoids formatting unrelated plans in homeBillingFacts', () => {
    const emptyLimits = {
      sessionRetentionDays: null,
      subagentRetentionDays: null,
      toolOutputRetentionDays: null,
      pinnedSessions: null,
      artifactStorageBytes: null,
    };
    const plans: HomePlans = {
      baseLimits: emptyLimits,
      graceDays: 7,
      plans: Array.from({ length: 8 }, (_, i) => ({
        id: `plan-${i}`,
        name: `Plan ${i}`,
        limits: emptyLimits,
        prices: [{ interval: 'month', amountMinor: (i + 1) * 500, currency: 'usd', polarProductId: `prod-${i}` }],
      })),
    };
    const person: HomeBillingPersonGetResultV1 = {
      v: 1,
      accountId: 'acc-1',
      effective: { planId: 'plan-3', source: 'polar', endsAt: Date.UTC(2026, 11, 1) },
      providerFactsVerified: true,
      providerPlans: [{ planId: 'plan-3', source: 'polar', renews: true, endsAt: Date.UTC(2026, 11, 1) }],
      resets: [],
      credits: [],
    } as unknown as HomeBillingPersonGetResultV1;

    const OriginalNumberFormat = Intl.NumberFormat;
    let nfConstructions = 0;
    const nfSpy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      nfConstructions++;
      return new OriginalNumberFormat(...args);
    } as unknown as typeof Intl.NumberFormat);

    try {
      for (let i = 0; i < 60; i++) {
        expect(formatHomeBillingResetAmount('voice_seconds', 3600 + i * 60, 'en')).toContain('+');
        expect(formatHomeBillingCreditAmount('sandbox_credits', 10 + i, 'en')).toBeTruthy();
        expect(formatHomeBillingCreditChange('voice_seconds', -600 - i * 60, 'en')).toContain('−');
      }
      const facts = homeBillingFacts(person, plans, {}, 'en');
      expect(facts.length).toBeGreaterThan(0);
    } finally {
      nfSpy.mockRestore();
    }

    // Old code: 180+ Intl.NumberFormat constructions across the 60*3 calls alone.
    expect(nfConstructions).toBeLessThanOrEqual(4);
  });

  it('caches percent Intl.NumberFormat instances across repeated Home Economics statement builds', () => {
    const period: HomeEconomicsOverviewV1 = {
      v: 1,
      fromDay: '2026-10-01',
      toDay: '2026-11-01',
      revenue: [{ currency: 'usd', grossCents: 100_000, feeCents: 3_500, netCents: 96_500, feeEstimated: false }],
      fixedCosts: [{ currency: 'usd', category: 'infra', amountCents: 10_000 }],
      costs: {
        totalCents: 25_000,
        measuredMask: 1,
        voiceCents: 10_000,
        storageCents: 5_000,
        analyticsCents: 2_000,
        growthCents: 1_000,
        alwaysOnCents: 3_000,
        sandboxCents: 2_000,
        relayCents: 1_000,
        resetsEstimatedCents: 1_000,
      },
    } as unknown as HomeEconomicsOverviewV1;

    const OriginalNumberFormat = Intl.NumberFormat;
    let percentConstructions = 0;
    const nfSpy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (
      locales?: Intl.LocalesArgument,
      options?: Intl.NumberFormatOptions,
    ) {
      if (options?.style === 'percent') percentConstructions++;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat);

    try {
      for (let i = 0; i < 20; i++) {
        const stmt = buildHomeEconomicsStatement(period, 'en');
        expect(stmt.empty).toBe(false);
        expect(stmt.lines.length).toBeGreaterThan(0);
      }
    } finally {
      nfSpy.mockRestore();
    }

    // Old code: 20 * 2 = 40 percent Intl.NumberFormat constructions. Fixed: <= 2.
    expect(percentConstructions).toBeLessThanOrEqual(2);
  });

  it('eliminates per-contribution JSON.stringify churn in summarizeUsageWork and skips unrelated sessions in summarizeUsageWorkSession', () => {
    const totalCount = 400;
    const sessionCount = 40;
    const contributions: UsageWorkContribution[] = Array.from({ length: totalCount }, (_, i) => ({
      id: `c-${i}`,
      sessionId: `sess-${i % sessionCount}`,
      turnId: `turn-${i % 10}`,
      observedAtMs: 10_000 + i * 100,
      agentId: 'claude',
      modelId: 'claude-sonnet',
      machineId: `m-${i % 3}`,
      providerId: `prov-${i % 2}`,
      projectKey: `proj-${i % 4}`,
      workspaceId: null,
      source: 'runtime',
      tokens: { input: 50, output: 25, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 75 },
      cost: { reportedUsd: 0.05, estimatedUsd: 0.05, currency: 'USD', costSource: 'provider_reported' as const },
    }));
    const evidence: UsageWorkEvidence[] = [];
    const graph = allocateUsageOutcomes({ contributions, evidence });

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    let stringifyCalls = 0;
    let summary: ReturnType<typeof summarizeUsageWork>;
    try {
      summary = summarizeUsageWork(graph, contributions, { metric: 'cost', costBasis: 'auto' });
      stringifyCalls = stringifySpy.mock.calls.length;
    } finally {
      stringifySpy.mockRestore();
    }

    expect(summary.total).toBeCloseTo(totalCount * 0.05, 5);
    expect(summary.sessions).toHaveLength(sessionCount);
    // Old code: 2-3 JSON.stringify calls per contribution for provider keys (800+ calls).
    expect(stringifyCalls).toBe(0);

    // summarizeUsageWorkSession for ONE session out of 40 must NOT read unrelated branchAllocations/allocations into full maps.
    let unrelatedContributionIdReads = 0;
    const trackedGraph = {
      ...graph,
      branchAllocations: graph.branchAllocations.map((row, index) => new Proxy(row, {
        get(target, prop, receiver) {
          if (prop === 'contributionId' && contributions[index]!.sessionId !== 'sess-0') {
            unrelatedContributionIdReads++;
          }
          return Reflect.get(target, prop, receiver);
        },
      })),
    };
    const autopsy = summarizeUsageWorkSession(trackedGraph, contributions, { metric: 'cost', costBasis: 'auto' }, 'sess-0');
    expect(autopsy.costTimeline).toHaveLength(totalCount / sessionCount);
    expect(unrelatedContributionIdReads).toBe(0);
  });
});
