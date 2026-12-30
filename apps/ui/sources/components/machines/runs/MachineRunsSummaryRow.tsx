import * as React from 'react';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { formatMachineDuration } from '@/components/machines/durationWords';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { formatNextScheduledRunTime, readNextScheduledRunRefreshAtMs } from '@/components/workflows/triggers/formatTriggerSummary';
import { projectScheduledWorkflowRows, type ScheduledWorkflowRow } from '@/components/workflows/triggers/scheduledWorkflowRows';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { formatClockTime } from '@/components/workflows/triggers/triggerSchedule';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useMachineExecutionRuns } from '@/hooks/machine/useMachineExecutionRuns';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const ACCOUNT_SCHEDULE = { scope: 'account_all' } as const;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** The soonest scheduled run set up to work on this computer. A run without a computer of its own names none. */
export function selectNextMachineRun(rows: readonly ScheduledWorkflowRow[], machineId: string, nowMs: number): ScheduledWorkflowRow | null {
    return rows.find(({ set, trigger }) => trigger.nextRunAt !== null && trigger.nextRunAt > nowMs
        && (set.project?.machineId === machineId || set.placements?.some(placement => placement.machineId === machineId))) ?? null;
}

/** "Nightly e2e at 02:00" within a day, else how far away it is ("Weekly report · in 3 d"). */
function describeNextMachineRun({ set, trigger }: ScheduledWorkflowRow, nowMs: number, resolveTitle: (ref: string) => string | null): string {
    const name = workflowTriggerDisplayNameV1({ name: set.name }) ?? describeTriggerTarget(set.target, resolveTitle);
    const at = trigger.nextRunAt ?? nowMs;
    if (at - nowMs >= DAY_MS) return `${name} · ${formatNextScheduledRunTime(at, true, nowMs)}`;
    const date = new Date(at);
    return t('machineDetailPage.workHere.nextRunAt', { name, time: formatClockTime({ hour: date.getHours(), minute: date.getMinutes() }) });
}

/**
 * Work here's Runs row consumes the same reads as the full Runs page: the viewer's newest unfinished Workflow, then the
 * Machine's runs and how long the newest has been at it, then the next scheduled run that works on this computer.
 */
export const MachineRunsSummaryRow = React.memo(function MachineRunsSummaryRow(props: Readonly<{
    machineId: string;
    accountScope: ServerAccountScope | null;
    online: boolean | null;
    isServerSwitching: boolean;
    refreshKey?: unknown;
    accessRole?: string;
    onPress(): void;
}>) {
    const presented = useLayoutPresentationActive();
    const { state, runningRuns } = useMachineExecutionRuns({
        machineId: props.machineId, accountScope: props.accountScope,
        enabled: presented && props.online === true && !props.isServerSwitching,
        refreshKey: props.refreshKey, accessRole: props.accessRole,
    });
    const lifetime = useServerCredentialAccountScopeBinding(props.accountScope?.serverId).binding ?? null;
    const workflow = useWorkflowRunWindow(`machine:${props.machineId}`, { accountLifetime: lifetime, demanded: presented }).rows[0];
    const workflowSummary = workflow?.summary ? `${formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(workflow.metadata), workflow.summary.state)} · ${
        resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(workflow.summary) }).word}` : undefined;
    const active = useActiveServerAccountScopeLifetime();
    const scheduleShown = presented && active !== null && props.accountScope !== null && active.scope.accountId === props.accountScope.accountId
        && areServerProfileIdentifiersEquivalent(active.scope.serverId, props.accountScope.serverId);
    const triggers = useWorkflowTriggerSets(scheduleShown ? ACCOUNT_SCHEDULE : null);
    const schedule = React.useMemo(() => projectScheduledWorkflowRows(triggers.sets), [triggers.sets]);
    const latest = runningRuns.reduce<(typeof runningRuns)[number] | null>((latest, run) =>
        !latest || run.startedAtMs > latest.startedAtMs ? run : latest, null);
    const startedAtMs = latest?.startedAtMs ?? null;
    const deadline = React.useCallback((nowMs: number) => {
        const minute = startedAtMs === null ? null : startedAtMs + (Math.floor((nowMs - startedAtMs) / MINUTE_MS) + 1) * MINUTE_MS;
        const next = selectNextMachineRun(schedule, props.machineId, nowMs)?.trigger.nextRunAt ?? null;
        // A run more than a day away is named by its distance until its last day begins.
        const scheduled = next === null ? [] : next - nowMs < DAY_MS ? [next]
            : [next - DAY_MS + 1, readNextScheduledRunRefreshAtMs(next, nowMs) ?? next];
        const wakes = [...(minute === null ? [] : [minute]), ...scheduled];
        return wakes.length === 0 ? null : Math.min(...wakes);
    }, [startedAtMs, schedule, props.machineId]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(deadline, presented);
    const next = selectNextMachineRun(schedule, props.machineId, nowMs);
    const nextRef = next && next.set.name === null && next.set.target?.kind === 'workflow' ? next.set.target.ref : null;
    const resolveTitle = useWorkflowReferenceTitles(React.useMemo(() => nextRef ? [nextRef] : [], [nextRef]), scheduleShown);
    const runSummary = latest
        ? [...(runningRuns.length > 1 ? [t('localServices.pane.running', { count: runningRuns.length })] : []), resolveExecutionRunTitle(latest),
            t('machineDetailPage.workHere.runningFor', { duration: formatMachineDuration(nowMs - latest.startedAtMs) })].join(' · ')
        : state.status === 'loaded' && !workflowSummary && !next ? t('localServices.pane.nothingRunning') : undefined;
    const nextSummary = next ? describeNextMachineRun(next, nowMs, resolveTitle) : undefined;
    const subtitle = [workflowSummary, runSummary, nextSummary, state.status === 'error' ? state.error : undefined].filter(Boolean).join(' · ') || undefined;
    return <Item testID="machine-work-here-runs" title={t('machineDetailPage.workHere.runs')}
        subtitle={subtitle} icon={<Icon name="play" />} showChevron onPress={props.onPress} />;
});
