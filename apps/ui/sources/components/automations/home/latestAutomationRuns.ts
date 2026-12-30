import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowRunStateV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';
import { describeAccountWorkflowName } from '@/components/workflows/library/workflowLibraryCollection';
import { t } from '@/text';
import { startOfLocalDayMs, startOfNextLocalDayMs } from '@/utils/time/localDay';
import { isTerminalWorkflowRunState, resolveWorkStatusTone, type WorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';

/**
 * How a Run reads at a glance, which picks its glyph: done well, under way, went wrong, one the person
 * should look at (its outcome is uncertain, or it expired or was missed), or nothing to act on.
 */
export type LatestAutomationRunTone = 'succeeded' | 'active' | 'failed' | 'attention' | 'neutral';

/**
 * The glance follows the shared work status vocabulary (`resolveWorkStatusTone`, which owns how a Run
 * state reads); only the glyph split — a success apart from the other quiet ends — is this list's own.
 */
export function automationRunTone(state: WorkflowRunStateV1): LatestAutomationRunTone {
    const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: { state, word: state } });
    if (status.tone === 'danger') return 'failed';
    if (status.tone === 'attention') return 'attention';
    if (status.bucket === 'working') return 'active';
    return state === 'succeeded' ? 'succeeded' : 'neutral';
}

/** The status tone a glance is drawn in: only failure and what the person should look at carry colour. */
export function automationRunStatusTone(tone: LatestAutomationRunTone): WorkStatusTone {
    if (tone === 'failed') return 'danger';
    if (tone === 'attention') return 'attention';
    return 'neutral';
}

export type LatestAutomationRunRow = Readonly<{
    run: AutomationDefinitionRun;
    automationName: string | null;
    targetType: AutomationDefinition['targetType'] | null;
    /** Creation time, which also orders the server's Run page. */
    at: number;
    startedAt: number | null;
    /** Elapsed time between the Run owner's observed start and finish. */
    durationMs: number | null;
    tone: LatestAutomationRunTone;
}>;

export function projectLatestAutomationRuns(input: Readonly<{
    automations: readonly Pick<AutomationDefinition, 'id' | 'name' | 'targetType'>[];
    runs: readonly AutomationDefinitionRun[];
    /** Opened trigger sets already held, which name a Workflow as the Library does. */
    triggerSets?: ReadonlyMap<string, WorkflowTriggerSetV1>;
    count: number;
}>): LatestAutomationRunRow[] {
    const byId = new Map(input.automations.map((automation) => [automation.id, automation]));
    const rows: LatestAutomationRunRow[] = [];
    for (const run of input.runs) {
        const automation = byId.get(run.automationId);
        const { startedAt, finishedAt } = run;
        rows.push({
            run,
            // A loaded definition always has a name: a Workflow whose name isn't held yet reads as one.
            automationName: automation ? describeAccountWorkflowName(automation.name, input.triggerSets?.get(automation.id))
                ?? t('workflows.destination.display.workflow') : null,
            targetType: automation?.targetType ?? null,
            at: run.createdAt,
            startedAt,
            durationMs: startedAt !== null && finishedAt !== null && finishedAt >= startedAt ? finishedAt - startedAt : null,
            tone: automationRunTone(run.workflowRunState ?? run.state),
        });
    }
    return rows.slice(0, Math.max(0, input.count));
}

/**
 * A creation-ordered page with a continuation can omit an earlier-created Run that started today.
 * Use the Run owner's coverage before labeling the count "today". Only terminal Runs count toward outcomes.
 */
export function summarizeLatestAutomationRuns(
    rows: readonly LatestAutomationRunRow[],
    nowMs: number,
    historyComplete: boolean,
): Readonly<{
    period: 'today' | 'recent';
    succeededCount: number;
    runCount: number;
    longestDurationMs: number | null;
    sinceMs: number | null;
    untilMs: number | null;
}> {
    const dayStartMs = startOfLocalDayMs(nowMs);
    const nextDayStartMs = startOfNextLocalDayMs(nowMs);
    const startedToday = rows.filter(({ startedAt }) => startedAt !== null && startedAt >= dayStartMs && startedAt < nextDayStartMs);
    const today = historyComplete && startedToday.length > 0 && rows.every(row => row.startedAt !== null);
    const shown = today ? startedToday : rows;
    let succeededCount = 0;
    let runCount = 0;
    let longestDurationMs: number | null = null;
    let earliest: number | null = null;
    for (const row of shown) {
        if (row.startedAt !== null && (earliest === null || row.startedAt < earliest)) earliest = row.startedAt;
        const state = row.run.workflowRunState ?? row.run.state;
        if (!isTerminalWorkflowRunState(state)) continue;
        runCount++;
        if (state === 'succeeded') succeededCount++;
        if (row.durationMs !== null && (longestDurationMs === null || row.durationMs > longestDurationMs)) {
            longestDurationMs = row.durationMs;
        }
    }
    return {
        period: today ? 'today' : 'recent',
        succeededCount,
        runCount,
        longestDurationMs,
        sinceMs: today ? dayStartMs : earliest,
        untilMs: today ? nextDayStartMs : null,
    };
}

type ScheduledDefinition = Pick<AutomationDefinition, 'enabled'> & Readonly<{
    triggers: readonly Readonly<{ kind: string; enabled?: boolean; nextRunAt?: number | null }>[];
}>;

/** The next time a schedule that is on starts a Run, while that is still today; the day's time line ends there. */
export function resolveNextRunToday(definitions: Iterable<ScheduledDefinition>, nowMs: number): number | null {
    const nextDayStartMs = startOfNextLocalDayMs(nowMs);
    let next: number | null = null;
    for (const definition of definitions) {
        if (!definition.enabled) continue;
        for (const trigger of definition.triggers) {
            if (trigger.kind !== 'schedule' || !trigger.enabled || trigger.nextRunAt == null) continue;
            if (trigger.nextRunAt > nowMs && trigger.nextRunAt < nextDayStartMs && (next === null || trigger.nextRunAt < next)) next = trigger.nextRunAt;
        }
    }
    return next;
}
