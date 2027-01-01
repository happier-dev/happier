import * as React from 'react';
import { View } from 'react-native';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { DATE_LEAF_WIDTH_PX, DateLeaf } from './DateLeaf';
import type { MovedOccurrence } from './useMovedOccurrence';
import { useCoveredMonth } from './useCoveredMonth';
import { readScheduleDate } from '@/components/work/status/workflowWorkStatusFacts';
import type { WaitingOccurrence } from './waitingOccurrence';
import { useWaitingOccurrenceChoices } from './WaitingOccurrenceChoices';

type WaitingDateRowProps = Readonly<{
    summary: Pick<WorkflowRunSummaryV1, 'id' | 'state' | 'revision' | 'machineId' | 'availability' | 'origin' | 'automationScopeSessionId'>;
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    href: string;
    onPress: () => void;
}>;

/** A schedule's date that waits for a computer that is off: its day, what holds it, and the ways on. */
export function WaitingDateRow(props: WaitingDateRowProps & Readonly<{ waiting: WaitingOccurrence }>) {
    const month = useCoveredMonth(props.summary, props.accountLifetime);
    const { controls, problem } = useWaitingOccurrenceChoices({ summary: props.summary, movable: props.waiting.movable,
        serverId: props.serverId, accountLifetime: props.accountLifetime });
    const { title, day } = props.waiting;
    return <ScheduleDateRow {...props} leaf title={title} detail={month === null ? day : t('workflows.waiting.sinceAbout', { since: day, month })}
        trailing={controls} below={problem} />;
}

/** The same date under a Bot's Automations, in the words of its row on Home. */
export function BotWaitingDateRow(props: WaitingDateRowProps & Readonly<{ waiting: WaitingOccurrence }>) {
    const { controls, problem } = useWaitingOccurrenceChoices({ summary: props.summary, movable: props.waiting.movable,
        serverId: props.serverId, accountLifetime: props.accountLifetime });
    return <ScheduleDateRow {...props} title={props.waiting.since} detail={props.waiting.detail} trailing={controls} below={problem} />;
}

/** A date that works on another computer than its schedule does. */
export function MovedDateRow(props: WaitingDateRowProps & Readonly<{ moved: MovedOccurrence; mark: React.ReactNode }>) {
    return <ScheduleDateRow {...props} leaf title={props.moved.title} detail={props.moved.detail} trailing={props.mark} trailingStays below={null} />;
}

function ScheduleDateRow(props: WaitingDateRowProps & Readonly<{ leaf?: boolean; title: string; detail: string; trailing: React.ReactNode; trailingStays?: boolean; below: React.ReactNode }>) {
    return <WorkspaceDestinationRow href={props.href}>
        <Item testID={`workflow-run-row:${props.summary.id}`}
            // Without its day it keeps the marks' column, so its words stand under the row it belongs to.
            {...(props.leaf ? { leftElement: <DateLeaf atMs={readScheduleDate(props.summary)} quiet inRow />, iconBoxSize: DATE_LEAF_WIDTH_PX } : { icon: <View /> })}
            title={props.title} titleLines={0} subtitle={props.detail} subtitleLines={0}
            rightElement={props.trailing} rightElementOutsidePressable accessoryLayout={props.trailingStays ? 'inline' : 'adaptive'}
            bottomElement={props.below} bottomElementInset="text" bottomElementOutsidePressable
            showChevron={false} onPress={props.onPress} />
    </WorkspaceDestinationRow>;
}
