import * as React from 'react';
import { View } from 'react-native';
import { HAPPIER_WORK_PANE_METRICS, HappierWorkRowShell } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { useSessionSubagentMenu } from '@/components/sessions/agents/actions/useSessionSubagentMenu';
import { SessionAgentActivitySummary } from '@/components/sessions/agents/presentation/SessionAgentActivitySummary';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { presentExecutionRunCompletionNotice } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { canChooseWorkItem } from '@/components/sessions/work/workBoardEntries';
import { WorkRowChoice } from '@/components/sessions/work/WorkRowChoice';
import { WorkRowEnd } from '@/components/sessions/work/WorkRowEnd';
import { WorkRowPieces } from '@/components/sessions/work/WorkRowPieces';
import { describeWorkStopState, useWorkStopView, WorkStopLine } from '@/components/sessions/work/WorkStopLine';
import { readSelectedWorkStopTarget } from '@/components/sessions/work/selectedWorkStop';
import type { WorkItem } from '@/components/sessions/work/workProjection';
import { useWorkStops } from '@/components/sessions/work/workStops';
import { useWorkTheme } from '@/components/work/workTheme';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * One roster row (agents lab AG1): the Agent's mark, the title, one line that says where the work
 * stands, and — while it works — the latest activity in one muted line.
 *
 * Identity and state come from `resolveSessionAgentActivityPresentation` over the canonical merged
 * entry, so this row, the Details overview and a conversation's run reference cannot disagree. The
 * row carries no buttons: its operations are one gesture away (right-click / long-press), and the
 * row itself opens the work — or, for work waiting on a person, opens in place (the list decides).
 */

const stylesheet = StyleSheet.create((theme) => ({
    activity: {
        marginTop: 3,
        // Aligned under the title.
        marginLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx - HAPPIER_WORK_PANE_METRICS.rowInsetPx,
        color: theme.colors.text.tertiary,
        ...Typography.variant('meta'),
    },
}));

export type ReadParentRunPress = (runId: string) => (() => void) | undefined;

export const SessionSubagentRow = React.memo((props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    row: SessionAgentActivityRow;
    activityPreview?: string | null;
    level?: number;
    /** Where this work came from ("from Relay retry plan"), when the host resolved it. */
    originLabel?: string | null;
    /** The Session's own Agent, for the mark of work that does not name its own backend. */
    sessionAgentId?: string | null;
    /** The list names the row's team above it. */
    underTeamHeading?: boolean;
    /** What pressing the row does: open the work, or (needs-you rows) open it in place. */
    onPress: () => void;
    readParentRunPress?: ReadParentRunPress;
    /** Set on a row that opens in place; announced as a disclosure. */
    expanded?: boolean;
    selected?: boolean;
    onOpenFull: (() => void) | null;
    /** The row's place in Work, where it can be stopped and chosen with others. */
    workItem?: WorkItem;
}>) => {
    const styles = stylesheet;
    const workTheme = useWorkTheme();
    const { entry, subagent } = props.row;
    const originLabel = props.originLabel ?? null;
    const sessionAgentId = props.sessionAgentId ?? null;
    const presentation = React.useMemo(
        () => resolveSessionAgentActivityPresentation({ entry, subagent, originLabel, sessionAgentId, underTeamHeading: props.underTeamHeading }),
        [entry, originLabel, props.underTeamHeading, sessionAgentId, subagent],
    );
    const unloaded = entry.detailState === 'unloaded';
    const open = unloaded
        ? entry.runId === null ? undefined : props.readParentRunPress?.(entry.runId)
        : props.onPress;
    const { workItem } = props;
    const { lead, stop } = useWorkStops();
    const stopTarget = lead && workItem ? readSelectedWorkStopTarget(workItem, lead) : null;
    const stopView = useWorkStopView(workItem);
    const level = props.level ?? (entry.kind === 'subagent' && entry.runId !== null && entry.parentId !== null ? 1 : 0);
    const testID = `session-subagent-row:${subagent.id}`;
    const { anchorRef, gestures, menu, actions } = useSessionSubagentMenu({
        sessionId: props.sessionId,
        serverId: props.serverId,
        subagent,
        onOpenFull: unloaded ? open ?? null : props.onOpenFull,
        onStop: stopTarget ? () => stop([stopTarget]) : undefined,
    });

    const notice = presentExecutionRunCompletionNotice(subagent.outputLimit);
    const preview = subagent.outputLimit?.text
        ?? (notice || presentation.phase === 'live' ? props.activityPreview : null);
    // How it ended stands whole at the row's edge, as on a Session's row beside it. A state it is still in leads the line.
    const state = stopView ? describeWorkStopState(stopView)
        : (presentation.phase === 'finished' || presentation.phase === 'idle') && presentation.statusLabel !== ''
            ? { word: presentation.statusLabel, tone: presentation.statusTone } : undefined;
    const body = (checked: boolean) => (
        <>
            <SessionAgentActivitySummary
                testID={`session-subagent-summary:${subagent.id}`}
                presentation={presentation}
                mark={checked ? <View /> : undefined}
                showTime
                trailingState={state}
            />
            {preview ? (
                <Text
                    testID={`session-subagent-activity:${subagent.id}`}
                    numberOfLines={1}
                    style={styles.activity}
                >
                    {preview}
                </Text>
            ) : null}
            {notice ? (
                <Text testID={`session-subagent-notice:${subagent.id}`} style={styles.activity}>
                    {notice}
                </Text>
            ) : null}
        </>
    );

    // A summary may outlive its Run's roster entry.
    if (!open) return <Item testID={testID} title={body(false)} density="compact" treeIndentPx={level * 24} />;

    const row = (choice: Readonly<{ shown: boolean; chosen: boolean; choose: (() => void) | undefined }> | null) => (
        <HappierWorkRowShell
            // The shared pressable publishes its actual RN View through the portable focus boundary.
            controlRef={(instance) => { anchorRef.current = instance as View | null; }}
            testID={testID}
            accessibilityLabel={presentation.accessibilityLabel}
            selected={choice?.chosen ? true : unloaded ? undefined : props.selected ?? props.expanded}
            trailingAccessory={workItem ? <WorkRowEnd item={workItem} name={presentation.title} onOpen={open}
                actions={actions.items.filter(action => action.id !== 'stop').map(action => ({ ...action, onSelect: () => actions.select(action.id) }))} /> : undefined}
            expanded={unloaded ? undefined : props.expanded}
            level={level}
            onPress={choice?.choose ?? open}
            {...gestures}
            theme={workTheme}
        >
            {body(choice?.shown === true)}
        </HappierWorkRowShell>
    );
    return (<>
        {workItem ? <WorkRowChoice itemKey={workItem.key} name={presentation.title} canChoose={canChooseWorkItem(workItem)}
            inset={HAPPIER_WORK_PANE_METRICS.rowInsetPx + level * 24}>{row}</WorkRowChoice> : row(null)}
        {workItem ? <WorkRowPieces itemKey={workItem.key} /> : null}
        {workItem ? <WorkStopLine item={workItem} name={presentation.title} view={stopView} /> : null}
        {menu}
    </>);
});
