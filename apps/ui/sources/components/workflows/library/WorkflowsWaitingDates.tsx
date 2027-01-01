import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { WorkflowRunItemBody } from '@/components/sessions/shell/row/WorkflowRunItemBody';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { describeRepeatEdition } from '@/components/workflows/repeat/repeatDates';
import type { RepeatResultSchedule } from '@/components/workflows/repeat/repeatResult';
import { DATE_LEAF_WIDTH_PX, DateLeaf } from '@/components/workflows/run/DateLeaf';
import { useScheduleDateName } from '@/components/workflows/run/useScheduleDateName';
import { useWaitingDates } from '@/components/workflows/run/useWaitingDates';
import { isDateWithoutItsProject } from '@/components/workflows/run/waitingOccurrence';
import type { useAccountWorkflowEditor } from '@/components/workflows/triggers/useAccountWorkflowEditor';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { useWorkflowRunRows } from '@/sync/store/hooks';
import { t } from '@/text';

import { describeAccountWorkflowLibraryRecord } from './workflowLibraryCollection';

type Editor = Pick<ReturnType<typeof useAccountWorkflowEditor>, 'open' | 'toggle' | 'pending'>;

/** Chat Repeats and schedules with a waiting occurrence. An occurrence that was taken up stays in sight until it is done. */
export const WorkflowsWaitingDates = React.memo(function WorkflowsWaitingDates(props: Readonly<{
    demanded: boolean; editor: Editor; repeatSchedules: readonly RepeatResultSchedule[];
}>) {
    const { demanded, editor, repeatSchedules } = props;
    const { dates, serverId, accountLifetime } = useWaitingDates({ demanded });
    const seen = React.useRef<Readonly<{ lifetime: ServerAccountScopeLifetime | null; ids: readonly string[] }>>({ lifetime: null, ids: [] });
    const ids = React.useMemo(() => {
        const before = seen.current.lifetime === accountLifetime ? seen.current.ids : [];
        const added = dates.map(({ row }) => row.id).filter(id => !before.includes(id));
        const next = added.length === 0 ? before : [...before, ...added];
        seen.current = { lifetime: accountLifetime, ids: next };
        return next;
    }, [accountLifetime, dates]);
    const rows = useWorkflowRunRows(ids, accountLifetime?.scope ?? null);
    const groups = React.useMemo(() => {
        const waiting = new Set(dates.map(({ row }) => row.id));
        const bySchedule = new Map<string, { repeat?: RepeatResultSchedule; occurrences: WorkflowRunRow[] }>();
        // Each inline Repeat add owns its own automation. Its held occurrences belong to the same parent row.
        for (const repeat of repeatSchedules) bySchedule.set(repeat.set.automationId, { repeat, occurrences: [] });
        for (const row of rows) {
            const summary = row.summary;
            if (summary?.origin.kind !== 'automation') continue;
            if (!waiting.has(row.id) && summary.state !== 'queued' && summary.state !== 'claimed' && summary.state !== 'running' && !isDateWithoutItsProject(summary)) continue;
            const { automationId } = summary.origin;
            const saved = bySchedule.get(automationId);
            if (saved) saved.occurrences.push(row);
            else bySchedule.set(automationId, { occurrences: [row] });
        }
        return [...bySchedule];
    }, [dates, repeatSchedules, rows]);
    const scheduleIds = React.useMemo(() => groups.flatMap(([automationId, group]) => group.repeat ? [] : [automationId]), [groups]);
    const sets = useHeldWorkflowTriggerSets(scheduleIds, accountLifetime, demanded);
    if (groups.length === 0 || serverId === null) return null;
    return <View style={styles.section}><ItemGroup testID="workflows-home:waiting-dates"
        title={t(repeatSchedules.length > 0 ? 'workflows.triggers.section.title' : 'workflows.waiting.sectionTitle')} surface="none">
        {groups.flatMap(([automationId, { repeat, occurrences }]) => [
            repeat
                ? <ScheduleRow key={automationId} automationId={automationId} name={describeAccountWorkflowLibraryRecord(repeat.set).name}
                    set={repeat.set} schedule={repeat.trigger} triggerId={repeat.trigger.id} editor={editor} />
                : <WaitingScheduleRow key={automationId} automationId={automationId} row={occurrences[0]!} set={sets.get(automationId)}
                    accountLifetime={accountLifetime} editor={editor} />,
            ...occurrences.map(row => <WorkflowRunItemBody key={row.id} kind="workflow_run" runId={row.id} serverId={serverId}
                accountLifetime={accountLifetime} offersWaitingChoices />),
        ])}
    </ItemGroup></View>;
});

/** The schedule itself: its next date, and its switch. */
export function WaitingScheduleRow(props: Readonly<{ automationId: string; row: WorkflowRunRow; set: WorkflowTriggerSetV1 | undefined;
    accountLifetime: ServerAccountScopeLifetime | null; editor: Editor }>) {
    const name = useScheduleDateName(props.row, true, props.accountLifetime);
    const origin = props.row.summary?.origin;
    const triggerId = origin?.kind === 'automation' && origin.cause?.kind === 'trigger' ? origin.cause.triggerId : null;
    const trigger = props.set?.triggers.find(candidate => candidate.id === triggerId);
    return <ScheduleRow automationId={props.automationId} name={name} set={props.set}
        schedule={trigger?.kind === 'schedule' ? trigger : null} triggerId={triggerId} editor={props.editor} />;
}

function ScheduleRow(props: Readonly<{ automationId: string; name: string; set: WorkflowTriggerSetV1 | undefined;
    schedule: RepeatResultSchedule['trigger'] | null; triggerId: RepeatResultSchedule['trigger']['id'] | null; editor: Editor }>) {
    const { automationId, name, set, schedule, triggerId, editor } = props;
    const anchor = React.useRef<View>(null);
    const enabled = set?.enabled === true && schedule?.enabled === true;
    const nextRunAt = enabled ? schedule?.nextRunAt ?? null : null;
    const zone = schedule && schedule.schedule.kind !== 'once' ? schedule.schedule.timezone ?? undefined : undefined;
    // The time that has come is the date that waits beneath; the scheduler names the one after it.
    const next = nextRunAt !== null && nextRunAt > Date.now()
        ? describeRepeatEdition(nextRunAt, zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, false) : null;
    const target = { automationId, triggerId };
    const testID = `workflows-home:schedule:${automationId}`;
    return <View ref={anchor} collapsable={false}>
        <Item testID={testID} title={name} titleLines={0} dimmed={schedule !== null && !enabled}
            leftElement={<DateLeaf atMs={next?.at ?? null} timeZone={next?.timeZone} inRow />} iconBoxSize={DATE_LEAF_WIDTH_PX}
            subtitle={schedule && !enabled ? t('workflows.triggers.row.off')
                : next ? t('repeatResult.nextLine', { date: `${next.fullDate}, ${next.time}`, month: null }) : undefined} subtitleLines={0}
            rightElement={schedule ? <View style={styles.controls}>
                <Switch testID={`${testID}:switch`} value={enabled} disabled={editor.pending.has(automationId)}
                    accessibilityLabel={t(enabled ? 'workflows.triggers.row.turnOff' : 'workflows.triggers.row.turnOn', { name })}
                    onValueChange={value => { void editor.toggle(target, value); }} />
                <ItemRowActions title={name} overflowOnly overflowTriggerTestID={`${testID}:more`} actions={[
                    { id: 'change', title: t('common.change'), icon: 'sliders-horizontal', onPress: () => { void editor.open(target, anchor); } },
                    { id: 'toggle', title: t(enabled ? 'workflows.triggers.popover.turnOff' : 'workflows.triggers.popover.turnOn'), icon: enabled ? 'stop' : 'play',
                        disabled: editor.pending.has(automationId), onPress: () => { void editor.toggle(target, !enabled); } },
                ]} />
            </View> : undefined}
            mode="info" />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    // The library's table follows as the next section; on its own it only leaves the pause after a toolbar.
    section: { paddingBottom: HAPPIER_PAGE_METRICS.sectionGapPx - HAPPIER_PAGE_METRICS.collectionLineSheetGapPx },
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
