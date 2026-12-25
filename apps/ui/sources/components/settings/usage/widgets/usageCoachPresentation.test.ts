import { expect, it } from 'vitest';
import type { UsageCoachFinding } from '@happier-dev/protocol/usage/coach/coachFinding';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { projectUsageCoachFindings, readUsageCoachDigestFailureOptions, readUsageCoachFailureMessage } from './usageCoachPresentation';
import type { UsageCoachSnapshot } from './usageCoachController';

it('presents the mutation owner conflict carried by Coach Undo, without calling a refused Apply an undo conflict', () => {
  const failure = { ok: false, errorCode: 'conflict', error: 'conflict' } as const;
  expect(readUsageCoachFailureMessage({ evidenceKey: 'mcp', actionId: 'usage.coach.undo', failure }))
    .toBe('usage.board.coach.undoConflict');
  expect(readUsageCoachFailureMessage({ evidenceKey: 'mcp', actionId: 'usage.coach.apply', failure }))
    .toBe('usage.board.coach.actionFailed');
  expect(readUsageCoachFailureMessage({ evidenceKey: 'setting', actionId: 'usage.coach.undo',
    failure: { ok: false, errorCode: 'account_settings_mutation_conflict', error: 'account_settings_mutation_conflict' } }))
    .toBe('usage.board.coach.undoConflict');
  expect(readUsageCoachFailureMessage({ evidenceKey: 'mcp', actionId: 'usage.coach.undo',
    failure: { ...failure, errorCode: 'catalog_unavailable', error: 'catalog_unavailable' } }))
    .toBe('usage.board.coach.actionFailed');
});

// VISUAL-344 WCS D5: the preferences read settles on its own; it cannot make checks out of a failed usage read.
it('says Coach failed once accounting failed, even while its preferences are still read', async () => {
  const { readUsageCoachState } = await import('./usageCoachPresentation');
  const { normalizeUsageQuery } = await import('@happier-dev/protocol/inputs/usageQuery');
  const query = normalizeUsageQuery({ includeSessionEvidence: true });
  const slice = (accounting: 'error' | 'pending'): Parameters<typeof readUsageCoachState>[0] => ({ key: 'k', requestedQuery: query, shownQuery: query, pending: true, sources: [
    { source: 'accounting', status: accounting, ...(accounting === 'error' ? { errorCode: 'usage_query_failed' } : {}) },
    { source: 'how_you_work', status: 'pending' }, { source: 'how_you_work:coach', status: 'pending' }] });
  expect(readUsageCoachState(slice('error'))).toBe('failed');
  expect(readUsageCoachState(slice('pending'))).toBe('reading');
});

it('lets canonical snooze expiry and external restore govern mounted finding rows', () => {
  const evidenceKey = 'evidence';
  const finding: UsageCoachFinding = { detectorId: 'compaction_storms', evidenceKey, queryKey: 'query',
    period: { startMs: 0, endMs: 1000 }, asOfMs: 1000, currentness: 'current', coverage: 'partial',
    severity: 'info', classification: 'informational', summaryCode: 'compaction_thrash_observed',
    basis: { method: 'compaction_thrash_v1', kind: 'observation', citations: [{ url: 'https://example.com/compaction',
      sourceKind: 'vendor_docs', asOf: '2026-10-14' }], limitations: [], advice: [] },
    evidence: [{ kind: 'compaction', id: 'c1', observedAtMs: 10 }], measurements: [], remedy: null, action: null,
    state: { dismissed: false, snoozedUntilMs: 5000, applied: null } };
  const mounted: UsageCoachSnapshot = { pending: [], applied: [], digest: null,
    error: null, approval: null, retired: false };
  const beforeExpiry = projectUsageCoachFindings([finding], mounted, 4999);
  expect(beforeExpiry.visible).toEqual([]);
  expect.soft(beforeExpiry.suppressed).toEqual([{ finding, snoozedUntilMs: 5000 }]);
  const atExpiry = projectUsageCoachFindings([finding], mounted, 5000);
  expect(atExpiry.visible.map(row => row.evidenceKey)).toEqual([evidenceKey]);
  expect(atExpiry.suppressed).toEqual([]);
  const dismissed = { ...finding, state: { ...finding.state, dismissed: true, snoozedUntilMs: null } };
  const afterDismissal = projectUsageCoachFindings([dismissed], mounted, 10000);
  expect(afterDismissal.visible).toEqual([]);
  expect(afterDismissal.suppressed).toEqual([{ finding: dismissed, snoozedUntilMs: null }]);
  const restored = { ...dismissed, state: { ...dismissed.state, dismissed: false } };
  expect(projectUsageCoachFindings([restored], mounted, 10001).visible.map(row => row.evidenceKey)).toEqual([evidenceKey]);
});

it('folds a dense Coach trend into a readable sparkline that keeps every peak and names the largest sample', async () => {
  const { projectUsageCoachTrend } = await import('./usageCoachPresentation');
  // A context-growth sawtooth: hundreds of requests, each run climbing then resetting (acceptance 11-21 #12).
  const points = Array.from({ length: 600 }, (_, index) => ({ evidenceId: `r${index}`, observedAtMs: index * 1000,
    value: (index % 40) * 1000 + (index === 333 ? 90_000 : 0) }));
  const trend = projectUsageCoachTrend({ metric: 'context_window_tokens', unit: 'tokens', points }, 36)!;
  expect(trend.points.length).toBeLessThanOrEqual(36);
  expect(trend.points.length).toBeGreaterThan(1);
  expect(trend.points.map(point => point.x)).toEqual([...trend.points.map(point => point.x)].sort((a, b) => a - b));
  // The spike survives the fold, and it, not the last sample, is the one figure under the line.
  expect(Math.max(...trend.points.map(point => point.y))).toBe(103_000);
  expect(trend.peak).toEqual({ value: 103_000, observedAtMs: 333_000 });
  // A last sample of zero is never the caption ("Latest: 0 s waited").
  const waits = projectUsageCoachTrend({ metric: 'permission_wait', unit: 'milliseconds', points: [
    { evidenceId: 'a', observedAtMs: 0, value: 4000 }, { evidenceId: 'b', observedAtMs: 10, value: 0 }] }, 36)!;
  expect(waits.peak.value).toBe(4000);
  // One sample is an observation, not a trend.
  expect(projectUsageCoachTrend({ metric: 'permission_wait', unit: 'milliseconds', points: [points[0]!] }, 36)).toBeNull();
});

it.each([
  // What the Home and Machine answer when nobody can run the digest's step.
  [{ code: 'target_unavailable', reason: 'engine_unavailable', roleId: 'scout', blockId: 'digest' }, 'workflows.problem.preExecution.engineUnavailable'],
  [{ code: 'target_unavailable', reason: 'agent_not_installed', agentId: 'claude', blockId: 'digest' }, 'machineAgents.notInstalled'],
] as const)('says why the digest could not be scheduled (%o)', (details, copy) => {
  const failure = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', details } as const;
  const options = readUsageCoachDigestFailureOptions(failure);
  expect(presentActionExecutionFailure(failure, options.fallbackMessage, options).reason).toBe(t(copy));
});
