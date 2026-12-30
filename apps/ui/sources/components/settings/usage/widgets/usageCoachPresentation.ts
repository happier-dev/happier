import { isUsageCoachUndoActionIdV1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { readEffectiveUsageCoachSnooze, type UsageCoachFinding } from '@happier-dev/protocol/usage/coach/coachFinding';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/executor/types';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import type { UsageCoachController, UsageCoachSnapshot } from './usageCoachController';
import { USAGE_COACH_PREFERENCES_READ_SOURCE, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { isUsageAccountingUnread, isUsageReadFailed, readUsageCoverageGaps } from './usageBodyKit';

export function readUsageCoachFailureMessage(error: NonNullable<UsageCoachSnapshot['error']>): 'usage.board.coach.undoConflict' | 'usage.board.coach.actionFailed' {
  return isUsageCoachUndoActionIdV1(error.actionId) && error.failure.errorCode.endsWith('conflict')
    ? 'usage.board.coach.undoConflict' : 'usage.board.coach.actionFailed';
}

/** Scheduling the digest is a Workflow write, so its refusal keeps the Workflow owner's own reason. */
export function readUsageCoachDigestFailureOptions(result: ActionExecuteFailure): Readonly<{ fallbackMessage: string; targetUnavailableMessage: string }> {
  const failure = WorkflowActionFailureV1Schema.safeParse(result).data;
  return { fallbackMessage: t('usage.board.coach.actionFailed'), targetUnavailableMessage: formatWorkflowProblemMessage(new WorkflowActionError({
    message: result.error, rawCode: result.errorCode, rawDetails: result.details, actionFailure: result, ...(failure ? { failure } : {}) })) };
}

export const USAGE_COACH_COVERAGE_SOURCES = ['accounting', 'how_you_work', USAGE_COACH_PREFERENCES_READ_SOURCE] as const;

/** Evidence activity is independent of whether a previous evaluation is retained as stale. */
export function readUsageCoachState(slice: UsageQueryResultSlice): 'reading' | 'failed' | 'ready' | 'unavailable' {
  const settlement = slice.sources.find(source => source.source === USAGE_COACH_PREFERENCES_READ_SOURCE);
  const sources = slice.shownQuery.includeSessionEvidence ? USAGE_COACH_COVERAGE_SOURCES : ['accounting'];
  // Some hosts can show an initial Activity projection before the first
  // Resource publication. Its base coverage still describes that first frame.
  const reading = settlement ? settlement.status === 'pending'
    : readUsageCoverageGaps(slice, sources).some(source => source.status === 'pending' || source.status === 'not_loaded');
  // Preferences settle on their own read; they cannot make checks out of usage that was not read.
  if (reading && !isUsageAccountingUnread(slice)) return 'reading';
  // The aggregation owner retains authorized findings through a transient read failure.
  if (slice.accounting && slice.coach?.currentness === 'stale' && slice.coach.findings.length > 0) return 'ready';
  // Checks evaluated over a failed evidence read have nothing to say about the work: they were not read.
  if (isUsageReadFailed(slice, sources)) return 'failed';
  return slice.coach ? 'ready' : 'unavailable';
}

type HiddenUsageCoachFinding = Readonly<{ finding: UsageCoachFinding; snoozedUntilMs: number | null }>;

export function restoreUsageCoachFinding(
  controller: UsageCoachController, query: UsageQuery, { finding, snoozedUntilMs }: HiddenUsageCoachFinding,
) {
  return snoozedUntilMs !== null
    ? controller.snooze(query, finding.evidenceKey, null)
    : controller.dismiss(query, finding.evidenceKey, false);
}

/** Project the mounted rows from finding state and acknowledged Action receipts. */
export function projectUsageCoachFindings(findings: readonly UsageCoachFinding[], snapshot: UsageCoachSnapshot, nowMs: number) {
  const visible: UsageCoachFinding[] = [];
  const suppressed: HiddenUsageCoachFinding[] = [];
  for (const finding of findings) {
    const snoozedUntilMs = readEffectiveUsageCoachSnooze(finding.state.snoozedUntilMs, nowMs);
    if (finding.state.dismissed || snoozedUntilMs !== null) suppressed.push({ finding, snoozedUntilMs });
    else visible.push(finding);
  }
  return { visible, suppressed,
    appliedOnly: snapshot.applied.filter(entry => !visible.some(finding => finding.evidenceKey === entry.evidenceKey)) };
}

/** What a finding is about, in the order the filter names them (lab `d2coach` A). */
export const USAGE_COACH_CATEGORIES = ['waste', 'modelFit', 'caching', 'instructions', 'waiting'] as const;
export type UsageCoachCategory = typeof USAGE_COACH_CATEGORIES[number];
const DETECTOR_CATEGORY = {
  anomalous_looping_usage: 'waste', repeated_file_reads: 'waste', mcp_overhead: 'waste', outside_usage: 'waste',
  subagent_fanout: 'waste', unused_allowance: 'waste',
  model_misfit: 'modelFit', effort_audit: 'modelFit',
  idle_recaching: 'caching', cache_busting_prompt_changes: 'caching', cache_economics: 'caching',
  duplicated_instructions: 'instructions', context_bloat: 'instructions', compaction_storms: 'instructions',
  approval_friction: 'waiting',
} as const satisfies Record<UsageCoachFinding['detectorId'], UsageCoachCategory>;
export const readUsageCoachCategory = (finding: Pick<UsageCoachFinding, 'detectorId'>): UsageCoachCategory => DETECTOR_CATEGORY[finding.detectorId];

export type UsageCoachOrder = 'urgent' | 'saving';
/**
 * Urgent findings first, then the larger estimated saving; or the saving alone. Only money in one currency compares:
 * a finding without such an estimate keeps its evaluated place after those that have one.
 */
export function orderUsageCoachFindings(findings: readonly UsageCoachFinding[], order: UsageCoachOrder): readonly UsageCoachFinding[] {
  const currency = findings.find(finding => finding.estimate?.unit === 'currency')?.estimate?.currency;
  const saving = ({ estimate }: UsageCoachFinding) => estimate?.unit === 'currency' && estimate.currency === currency ? estimate.value : -1;
  const urgent = (finding: UsageCoachFinding) => order === 'urgent' && finding.severity === 'warning' ? 1 : 0;
  return [...findings].sort((left, right) => urgent(right) - urgent(left) || saving(right) - saving(left));
}

type UsageCoachEvidenceSeries = NonNullable<UsageCoachFinding['evidenceSeries']>[number];

/**
 * A finding's measured samples as a sparkline a narrow column can carry: the samples fold into at most `buckets`
 * equal spans of time, each keeping its largest sample, so a dense series reads as its envelope and no peak is
 * lost. The one figure under the line is the series' largest sample (the latest can be a meaningless zero).
 * A single sample, or samples at one instant, are an observation, not a trend.
 */
export function projectUsageCoachTrend(series: Pick<UsageCoachEvidenceSeries, 'metric' | 'unit' | 'points'>, buckets: number) {
  const { points } = series;
  const first = points[0]?.observedAtMs;
  const last = points[points.length - 1]?.observedAtMs;
  if (points.length < 2 || first === undefined || last === undefined || last <= first) return null;
  const span = (last - first) / buckets;
  const kept = new Map<number, UsageCoachEvidenceSeries['points'][number]>();
  let peak = points[0]!;
  for (const point of points) {
    const bucket = Math.min(buckets - 1, Math.floor((point.observedAtMs - first) / span));
    const held = kept.get(bucket);
    if (!held || point.value > held.value) kept.set(bucket, point);
    if (point.value > peak.value) peak = point;
  }
  const folded = [...kept.entries()].sort(([left], [right]) => left - right)
    .map(([, point]) => ({ id: point.evidenceId, x: point.observedAtMs, y: point.value }));
  return { points: folded, peak: { value: peak.value, observedAtMs: peak.observedAtMs } };
}
