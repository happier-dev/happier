import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';
import { describe, expect, it, vi } from 'vitest';

import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';

import { omitUsagePlanDependentPlacements, readUsageOutcomesPlacementAbsence, readUsagePagePlansFold, readUsageWorkFlowPlacementAbsence, usagePagePlacementAbsenceReason } from './usagePlansPagePlacements';

const query = normalizeUsageQuery({});
const readFold = (slices: Parameters<typeof readUsagePagePlansFold>[0], nowMs = Date.now()) => readUsagePagePlansFold(slices, nowMs);
const sliceWithQuota = (quota: Parameters<typeof resolveUsagePageAggregation>[0]['quota']) =>
  resolveUsagePageAggregation({ queries: [query], nowMs: Date.now(), quota }, bundledUsageModelPriceCatalog).results[0]!;
const widget = (id: string, definitionId: string): Extract<WidgetLayoutItemV1, { kind: 'widget' }> =>
  ({ kind: 'widget', instance: { id, definition: { kind: 'builtin', id: definitionId }, bindings: {} } } as unknown as Extract<WidgetLayoutItemV1, { kind: 'widget' }>);

describe('Plans placements on the Usage page (82 follow-up: one connect scene, no title-only dependents)', () => {
  it('reads the settled no-plans fact from the plans owner, never from an unread or loading quota', () => {
    expect(readFold([sliceWithQuota({ status: 'available', value: [] })])).toBe('noPlans');
    expect(readFold([sliceWithQuota({ status: 'pending' })])).toBe('unknown');
    expect(readFold([])).toBe('unknown');
  });

  it('reuses the Plans projection across non-quota progress and consumes a real quota change', () => {
    const slice = sliceWithQuota({ status: 'pending' });
    const quotaSource = { source: 'quota:' + JSON.stringify({
      ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' },
      bindingKind: 'account',
    }), status: 'pending' } as const;
    const now = Date.now();
    const pending = { ...slice, sources: [...slice.sources, quotaSource] };
    const decode = vi.spyOn(QualifiedConnectedServiceUsageSourceV4Schema, 'safeParse');
    try {
      expect(readFold([pending], now)).toBe('unknown');
      expect(decode).toHaveBeenCalledTimes(1);
      decode.mockClear();
      for (const status of ['pending', 'available'] as const) {
        expect(readFold([{ ...pending, sources: [...pending.sources, { source: 'work', status }] }], now)).toBe('unknown');
      }
      expect(decode, 'two non-quota progress events rebuild zero Plans projections').toHaveBeenCalledTimes(0);
      expect(readFold([{ ...slice, sources: [{ source: 'quota', status: 'error' },
        { ...quotaSource, status: 'error' }] }], now)).toBe('noProjection');
      expect(decode).toHaveBeenCalledTimes(1);
    } finally { decode.mockRestore(); }
  });

  it('folds Projections into Limits when plans are read but no window has a pace, and keeps it once one does (82B B3)', () => {
    const now = Date.now();
    const read = (pace: 'stale' | 'available', resetAtMs = now + 86_400_000) => {
      const recordKey = { providerId: 'anthropic', accountSubjectId: 'work', subjectKind: 'account', quotaScope: 'account' } as const;
      const recordId = buildProviderAccountUsageRecordId(recordKey);
      return ConnectedServiceQuotaGetResultV1Schema.parse({
        source: { ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' }, bindingKind: 'account' },
        current: { v: 1, recordId, recordKey, providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'work' },
          observedAtMs: now, fetchedAtMs: now, staleAfterMs: 3_600_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
          meters: [{ meterId: 'weekly', label: 'Weekly', used: null, limit: null, utilizationPct: 30, unit: 'count', status: 'ok',
            resetsAt: resetAtMs, windowDurationMs: 7 * 86_400_000 }] },
        pace: [{ meterId: 'weekly', value: pace === 'stale' ? { status: 'unavailable', reason: 'stale' } : { status: 'available',
          window: { recordId, meterId: 'weekly', resetAtMs, windowStartAtMs: resetAtMs - 7 * 86_400_000, windowDurationMs: 7 * 86_400_000 },
          usedFraction: 0.3, elapsedFraction: 0.5, evenPaceFraction: 0.5, pace: 0.6, projectedResetUtilizationFraction: 0.6,
          qualification: 'confirmed', sampleCount: 7, observedCurve: [{ observedAtMs: now, usedFraction: 0.3 }] } }],
        targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
      });
    };
    expect(readFold([sliceWithQuota({ status: 'available', value: [read('stale')] })])).toBe('noProjection');
    expect(readFold([sliceWithQuota({ status: 'available', value: [read('available')] })])).toBe('keep');
    // A cached read can still carry a pace after the window itself has ended.
    expect(readFold([sliceWithQuota({ status: 'available', value: [read('available', now - 1)] })]))
      .toBe('noProjection');
    const items: WidgetLayoutItemV1[] = [widget('limits', 'usage_capacity'), widget('projections', 'usage_projections'), widget('fit', 'usage_plan_fit')];
    expect(omitUsagePlanDependentPlacements(items, 'noProjection').map((item) => item.kind === 'widget' ? item.instance.id : item.id))
      .toEqual(['limits', 'fit']);
  });

  it('drops a dependency-only Outcomes placement and leaves other placements in its group', () => {
    const group: WidgetLayoutItemV1 = { kind: 'group', id: 'group', width: 'full', frameStyle: 'card', dividers: 'hairline',
      children: [widget('ledger', 'usage_project_ledger'), widget('outcomes', 'usage_outcomes')] };
    const kept = omitUsagePlanDependentPlacements([group], 'keep', [{ card: group.children[1]!.instance, reason: 'workUnavailable' }]);
    expect(kept).toMatchObject([{ kind: 'group', children: [{ instance: { id: 'ledger' } }] }]);
  });

  it('keeps Agents Outcomes folded when a refresh publishes pending, unloaded or empty Work evidence', () => {
    const slice = sliceWithQuota({ status: 'pending' });
    const withoutEvidence = { ...slice, sources: slice.sources.filter(source => source.source !== 'work') };
    expect(readUsageOutcomesPlacementAbsence({ ...withoutEvidence, sources: [
      ...withoutEvidence.sources, { source: 'work', status: 'error', errorCode: 'machine_offline' },
    ] }, 'shipped')).toEqual({ kind: 'unreachable', count: null });
    for (const style of [undefined, 'shipped', 'sessionToMerge']) {
      expect.soft(readUsageOutcomesPlacementAbsence({ ...withoutEvidence, sources: [
        ...withoutEvidence.sources, { source: 'work', status: 'pending', unreadSessions: { machine_unavailable: 1747 } },
      ] }, style)).toEqual({ kind: 'unreachable', count: 1747 });
    }
    for (const status of ['pending', 'not_loaded', 'available'] as const) {
      expect.soft(readUsageOutcomesPlacementAbsence({ ...withoutEvidence, sources: [
        ...withoutEvidence.sources, { source: 'work', status },
      ] }, 'shipped')).toBe('workAwaitingEvidence');
    }
    expect.soft(readUsageOutcomesPlacementAbsence(withoutEvidence, 'shipped')).toBe('workAwaitingEvidence');
    expect.soft(readUsageOutcomesPlacementAbsence(undefined, 'shipped')).toBe('workAwaitingEvidence');
    const empty = { period: { startMs: 0, endMs: 1_000 }, timeZoneOffsetMinutes: 0, attributionBasis: 'contribution_count' as const,
      linkedMergedCount: 0, mergedInPeriodCount: 0, outsidePeriodMergedCount: 0, undatedMergedCount: 0, mergeWeeks: [], outcomes: [] };
    expect(readUsageOutcomesPlacementAbsence({ ...withoutEvidence, mergedOutcomes: empty }, 'shipped')).toBe('workAwaitingEvidence');
    expect(readUsageOutcomesPlacementAbsence({ ...withoutEvidence, mergedOutcomes: {
      ...empty, linkedMergedCount: 1, mergedInPeriodCount: 1,
      mergeWeeks: [{ bucketStartMs: 0, bucketEndMs: 1_000, count: 1 }],
      outcomes: [{ key: 'repo#1', mergedAtMs: 500, attribution: 'unknown', agentContributions: [], leadingAgentIds: [] }],
    } }, 'shipped')).toBeNull();
  });

  it('leaves the Work flow off a phone, and off any page before there is work to draw, without a reason to explain', () => {
    const slice = sliceWithQuota({ status: 'pending' });
    const read = { ...slice, work: {}, accounting: { contributions: [{}] } } as unknown as typeof slice;
    expect(readUsageWorkFlowPlacementAbsence(read, false)).toBeNull();
    for (const absence of [readUsageWorkFlowPlacementAbsence(read, true), readUsageWorkFlowPlacementAbsence(slice, false)]) {
      expect(absence).not.toBeNull();
      expect(usagePagePlacementAbsenceReason(absence!)).toBeNull();
    }
  });

  it('leaves Projections, Plan fit and Resets out of the placements and keeps Limits and every other card', () => {
    const items: WidgetLayoutItemV1[] = [
      widget('limits', 'usage_capacity'),
      { kind: 'group', id: 'g', width: 'full', frameStyle: 'card', dividers: 'hairline',
        children: [widget('projections', 'usage_projections'), widget('fit', 'usage_plan_fit')] } as unknown as WidgetLayoutItemV1,
      { kind: 'group', id: 'h', width: 'full', frameStyle: 'card', dividers: 'hairline',
        children: [widget('resets', 'usage_resets'), widget('daily', 'usage_daily')] } as unknown as WidgetLayoutItemV1,
    ];
    const kept = omitUsagePlanDependentPlacements(items);
    expect(kept.map((item) => item.kind === 'widget' ? item.instance.id : `${item.id}:${item.children.map((child) => child.instance.id).join(',')}`))
      .toEqual(['limits', 'h:daily']);
  });
});
