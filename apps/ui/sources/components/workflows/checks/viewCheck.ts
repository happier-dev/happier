import { AnalyticsViewRevisionV1Schema, type AnalyticsViewSeriesInputV1 } from '@happier-dev/database-protocol/v1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { renderWorkflowActionTextV1, type WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { workflowSeriesConditionBacktestPolicy, type WorkflowAnomalyBacktestInputV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { backtestMetricAnomaly, decideWorkflowMetricAlertObservation } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowMetricSeriesV1 } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { bindWorkflowValueToken } from '../editor/workflowPromptSuggestions';
import { buildTriggerDefinition, createDefaultWhen, readNotificationSendTo, readTriggerWhen, writeNotificationSendTo,
    type NotificationSendTo, type TriggerWhenValue } from '../triggers/sessionTriggerForm';
import { TRIGGER_INTERVAL_UNIT_MS } from '../triggers/triggerSchedule';

/**
 * A check of a saved Data View: "Tell me when the number is below 50". It is an ordinary Account trigger set, so it lists,
 * pauses and keeps its history where every other one does. This module only writes and reads that one shape.
 */
export type CheckSide = 'above' | 'below';
export type CheckSchedule = Extract<TriggerWhenValue, Readonly<{ kind: 'schedule' }>>;
export type ViewCheckSource = Readonly<{
    viewRef: AnalyticsViewSeriesInputV1['viewRef'];
    granularity: WorkflowAnomalyBacktestInputV1['granularity'];
}>;
export type ViewCheckValue = Readonly<{
    side: CheckSide;
    /** Null while nothing or no number is typed. */
    limit: number | null;
    title: string;
    message: WorkflowActionTextBindingV1;
    sendTo: readonly NotificationSendTo[];
    when: CheckSchedule;
}>;
export type ViewCheckRecord =
    | Readonly<{ kind: 'window'; set: WorkflowTriggerSetV1; triggerId: string; value: ViewCheckValue; machineId: string }>
    /** Written or changed elsewhere: it opens in the trigger's own window. */
    | Readonly<{ kind: 'other'; set: WorkflowTriggerSetV1; triggerId: string | null }>;

const SERIES_ACTION_ID = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);
const SERIES_STEP_ID = 'numbers';
const NOTICE_STEP_ID = 'notify';
const PREVIEW_DAYS = 30;
/** Tells once per breach: only a normal reading starts it again. */
const ONCE_PER_BREACH_MS = Number.MAX_SAFE_INTEGER;
const DAY_MS = 86_400_000;

const seriesResult = (path: readonly (string | number)[]) => ({ kind: 'result' as const,
    producer: { blockId: SERIES_STEP_ID, scope: { kind: 'current' as const } }, path: [...path] });

export function buildViewCheckCondition(side: CheckSide, limit: number, cooldownMs = ONCE_PER_BREACH_MS): Extract<WorkflowSeriesCondition, { kind: 'threshold' }> {
    return { kind: 'threshold', direction: side, threshold: limit, seasonality: 'none', cooldownMs, series: seriesResult([]) };
}

/** The message's words around the number the check read; `write` puts the number's token where its language wants it. */
export function buildCheckMessage(write: (value: string) => string, valueLabel: string): WorkflowActionTextBindingV1 {
    const { ref, token } = bindWorkflowValueToken([], seriesResult(['periods', 'last', 'value']), valueLabel);
    return { kind: 'text', document: { text: write(token), references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label: valueLabel, token }] },
        input: [seriesResult(['periods', 'last', 'value'])] };
}

/** The words exactly as the notice step writes them for one reading. */
export function renderCheckMessage(message: WorkflowActionTextBindingV1, value: JsonValue): string {
    const rendered = renderWorkflowActionTextV1(message.document, 'plain', () => value);
    return rendered.ok && typeof rendered.value === 'string' ? rendered.value : '';
}

/** A finished day is read once a day, an hour every hour, a week every week. */
export function defaultCheckSchedule(granularity: ViewCheckSource['granularity']): CheckSchedule {
    const daily = createDefaultWhen('schedule') as CheckSchedule;
    const hourly = granularity === 'hour' || (typeof granularity === 'number' && granularity < DAY_MS);
    return hourly ? { kind: 'schedule', schedule: null, expression: '', timezone: daily.timezone,
        everyMs: TRIGGER_INTERVAL_UNIT_MS.hours, intervalUnit: 'hours' } : daily;
}

export type ViewCheckMissing = 'limit' | 'machine' | 'schedule';

function buildCheckOpenBinding(source: ViewCheckSource) {
    const { artifactId, revision } = source.viewRef;
    return { kind: 'literal', value: { kind: 'data_view', artifactId, revision: revision.bodyVersion } } as const;
}

function buildDefinition(source: ViewCheckSource, value: ViewCheckValue, limit: number, cooldownMs?: number) {
    const parsed = normalizeWorkflowIngress({ version: 1, blocks: [
        { kind: 'action', id: SERIES_STEP_ID, actionId: SERIES_ACTION_ID, input: {
            viewRef: { kind: 'literal', value: source.viewRef },
            range: { kind: 'metric_series_range', granularity: source.granularity, seasonality: 'none', previewDays: PREVIEW_DAYS },
        } },
        { kind: 'action', id: NOTICE_STEP_ID, actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, input: {
            title: { kind: 'literal', value: value.title }, message: value.message, open: buildCheckOpenBinding(source),
            ...Object.fromEntries(Object.entries(writeNotificationSendTo(value.sendTo)).map(([key, entry]) => [key, { kind: 'literal', value: entry }])),
        }, onlyWhen: buildViewCheckCondition(value.side, limit, cooldownMs) },
    ] });
    return parsed.kind === 'parsed' ? parsed.definition : null;
}

/** The one write behind Start checking and Save, or what it still needs. */
export function buildViewCheckWrite(source: ViewCheckSource, value: ViewCheckValue, machineId: string | null, cooldownMs?: number) {
    if (value.limit === null) return { ready: false, missing: 'limit' } as const;
    if (machineId === null) return { ready: false, missing: 'machine' } as const;
    const trigger = buildTriggerDefinition({ when: value.when, enabled: true, sessionId: null });
    const definition = buildDefinition(source, value, value.limit, cooldownMs);
    if (trigger === null || definition === null) return { ready: false, missing: 'schedule' } as const;
    return { ready: true, write: {
        target: { kind: 'inline' as const, definition },
        project: { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
        trigger, executionTarget: { kind: 'session' as const }, inputs: {},
    } } as const;
}

function readSource(set: WorkflowTriggerSetV1, artifactId: string): ViewCheckSource | 'other' | null {
    if (set.target?.kind !== 'inline') return null;
    for (const block of set.target.definition.blocks) {
        if (block.kind !== 'action' || block.actionId !== SERIES_ACTION_ID) continue;
        const { viewRef, range } = block.input;
        if (viewRef?.kind !== 'literal' || range?.kind !== 'metric_series_range') continue;
        const view = viewRef.value;
        if (view !== null && typeof view === 'object' && 'artifactId' in view && view.artifactId === artifactId) {
            const revision = 'revision' in view ? AnalyticsViewRevisionV1Schema.safeParse(view.revision) : null;
            if (!revision?.success) return 'other';
            return { viewRef: { ...view, artifactId, revision: revision.data }, granularity: range.granularity };
        }
    }
    return null;
}

function readWindowRecord(set: WorkflowTriggerSetV1, source: ViewCheckSource): Extract<ViewCheckRecord, { kind: 'window' }> | null {
    const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
    const notice = set.target?.kind === 'inline' ? set.target.definition.blocks[1] : undefined;
    const machineId = set.project?.machineId;
    if (!trigger || !machineId || notice?.kind !== 'action' || notice.onlyWhen?.kind !== 'threshold') return null;
    const when = readTriggerWhen(trigger);
    const { title, message } = notice.input;
    if (when?.kind !== 'schedule' || title?.kind !== 'literal' || typeof title.value !== 'string' || message?.kind !== 'text') return null;
    const { direction, threshold, cooldownMs } = notice.onlyWhen;
    const value: ViewCheckValue = { side: direction, limit: threshold, title: title.value, message, when,
        sendTo: readNotificationSendTo(Object.fromEntries(Object.entries(notice.input)
            .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []))) };
    // Anything this window can't show would be lost by its Save, so only an exact round trip opens here.
    const rebuilt = buildViewCheckWrite(source, value, machineId, cooldownMs);
    return rebuilt.ready && set.target && sameStrictJsonValue(rebuilt.write.target, set.target)
        ? { kind: 'window', set, triggerId: trigger.id, value, machineId } : null;
}

/** Every check of this Data View among the Account's trigger sets. */
export function readViewChecks(sets: readonly WorkflowTriggerSetV1[], artifactId: string): readonly ViewCheckRecord[] {
    return sets.flatMap((set): ViewCheckRecord[] => {
        const other = { kind: 'other' as const, set, triggerId: set.triggers[0]?.id ?? null };
        if (set.hostedDataViewArtifactId === artifactId && set.observationOnly?.hostedDataViewAlert) return [other];
        const source = readSource(set, artifactId);
        return source === null ? [] : [source === 'other' ? other : readWindowRecord(set, source) ?? other];
    });
}

export type CheckPeriod = WorkflowMetricSeriesV1['periods'][number];
export type CheckPreview = Readonly<{
    periods: readonly CheckPeriod[];
    /** Periods the View has no number for: a gap in the line, never a zero. */
    missing: readonly CheckPeriod['period'][];
    previewRange: Readonly<{ from: number; to: number }>;
}>;

/** The periods it would have told you about: the evaluation and the notice decision both belong to the rule's own owner. */
export function readCheckTellings({ periods, previewRange }: Pick<CheckPreview, 'periods' | 'previewRange'>, side: CheckSide, limit: number): readonly CheckPeriod[] {
    const condition = buildViewCheckCondition(side, limit);
    const policy = workflowSeriesConditionBacktestPolicy(condition);
    let prior: Parameters<typeof decideWorkflowMetricAlertObservation>[0]['prior'] = null;
    const told: CheckPeriod[] = [];
    const byEnd = new Map(periods.map(period => [period.period.to, period]));
    for (const { period, evaluation } of backtestMetricAnomaly(periods, policy, previewRange)) {
        const decision = decideWorkflowMetricAlertObservation({ condition, evaluation, periodTo: period.to, prior, now: period.to });
        if (decision.kind === 'skip') continue;
        const delivers = decision.kind === 'deliver';
        prior = delivers ? { ...decision.state, lastDeliveredAt: period.to } : decision.state;
        const reading = delivers ? byEnd.get(period.to) : undefined;
        if (reading) told.push(reading);
    }
    return told;
}

/** A round number just past the ordinary range: a starting point to pull, never saved unseen. */
export function suggestCheckLimit(periods: readonly CheckPeriod[], side: CheckSide): number | null {
    if (periods.length === 0) return null;
    const sorted = periods.map(({ value }) => value).sort((a, b) => a - b);
    const edge = sorted[side === 'below' ? Math.floor(sorted.length * 0.1) : Math.ceil(sorted.length * 0.9) - 1]!;
    const step = checkLimitStep(sorted[0]!, sorted.at(-1)!);
    return roundToStep(side === 'below' ? Math.ceil(edge / step) * step : Math.floor(edge / step) * step, step);
}

/** One step of pulling or of an arrow key: about a fiftieth of what the chart shows, in 1, 2 or 5. */
export function checkLimitStep(low: number, high: number): number {
    const raw = (high > low ? high - low : Math.abs(high) || 1) / 50;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map(factor => factor * magnitude).find(step => step >= raw * 0.999) ?? 10 * magnitude;
}

export function roundToStep(value: number, step: number): number {
    const decimals = Math.max(0, -Math.floor(Math.log10(step)));
    return Number((Math.round(value / step) * step).toFixed(Math.min(decimals, 12)));
}

/**
 * The values the chart shows. It starts at zero unless every number stands far above it, where a zero would flatten
 * the very change a limit is about.
 */
export function checkDomain(periods: readonly CheckPeriod[], limit: number | null): Readonly<{ min: number; max: number; ticks: readonly number[] }> {
    const values = [...periods.map(({ value }) => value), ...(limit === null ? [] : [limit])];
    const low = values.length ? Math.min(...values) : 0;
    const high = values.length ? Math.max(...values) : 1;
    const from = low >= 0 && low <= high / 2 ? 0 : low;
    const to = high <= 0 && high >= low / 2 ? 0 : high;
    // About four steps of 1, 2 or 5, with the line's peak kept clear of the top.
    const step = checkLimitStep(from, from + (to - from || Math.abs(to) || 1) * 12.5);
    const min = Math.floor(from / step) * step;
    const max = Math.max(min + step, Math.ceil((to + step * 0.15) / step) * step);
    const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => roundToStep(min + index * step, step));
    return { min: ticks[0]!, max: ticks.at(-1)!, ticks };
}
