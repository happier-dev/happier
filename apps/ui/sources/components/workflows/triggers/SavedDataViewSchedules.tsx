import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { Item } from '@/components/ui/lists/Item';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { t } from '@/text';

import { isWorkflowLibraryTriggerSetOff } from '../library/workflowLibraryCollection';
import { readRecurringDataViewDelivery } from './accountTriggerRows';
import { formatTriggerSetSummary } from './formatTriggerSummary';
import { describeHostedScheduleDelivery } from './HostedDataViewScheduleFields';

export type SavedDataViewSchedule = Readonly<{
    set: WorkflowTriggerSetV1;
    trigger: NonNullable<ReturnType<typeof readRecurringDataViewDelivery>>;
}>;

export function readSavedDataViewSchedules(sets: readonly WorkflowTriggerSetV1[], artifactId: string): readonly SavedDataViewSchedule[] {
    return sets.flatMap(set => {
        const trigger = set.hostedDataViewArtifactId === artifactId ? readRecurringDataViewDelivery(set) : undefined;
        return trigger ? [{ set, trigger }] : [];
    });
}

/** One Data View's saved reports and alerts: when each runs, what it sends where, and whether it is off. */
export function SavedDataViewSchedules(props: Readonly<{
    schedules: readonly SavedDataViewSchedule[];
    onOpen: (schedule: SavedDataViewSchedule) => void;
}>) {
    return props.schedules.map(schedule => {
        const { set, trigger } = schedule;
        const delivery = readListedHostedDataViewDelivery(set.observationOnly?.brokerDeliveryReview);
        const off = isWorkflowLibraryTriggerSetOff(set);
        return <Item key={set.automationId} testID={`data-view-schedule:${set.automationId}`}
            title={formatTriggerSetSummary([trigger], { offSaidElsewhere: true })} titleLines={0}
            subtitle={joinHappierFacts(off ? t('workflows.triggers.row.off') : null, delivery && describeHostedScheduleDelivery(delivery)) || undefined}
            subtitleLines={0} dimmed={off}
            onPress={() => props.onOpen(schedule)} />;
    });
}
