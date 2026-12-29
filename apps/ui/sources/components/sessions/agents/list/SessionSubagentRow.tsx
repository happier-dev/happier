import * as React from 'react';
import { View } from 'react-native';
import { HappierWorkRowShell } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { useSessionSubagentMenu } from '@/components/sessions/agents/actions/useSessionSubagentMenu';
import { SessionAgentActivitySummary } from '@/components/sessions/agents/presentation/SessionAgentActivitySummary';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { presentExecutionRunCompletionNotice } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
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
        // Aligned under the title: past the 30px mark and its 10px gap.
        marginLeft: theme.space.s40,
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
    /** What pressing the row does: open the work, or (needs-you rows) open it in place. */
    onPress: () => void;
    readParentRunPress?: ReadParentRunPress;
    /** Set on a row that opens in place; announced as a disclosure. */
    expanded?: boolean;
    selected?: boolean;
    onOpenFull: (() => void) | null;
    onOpenAdvanced: (() => void) | null;
}>) => {
    const styles = stylesheet;
    const workTheme = useWorkTheme();
    const { entry, subagent } = props.row;
    const originLabel = props.originLabel ?? null;
    const sessionAgentId = props.sessionAgentId ?? null;
    const presentation = React.useMemo(
        () => resolveSessionAgentActivityPresentation({ entry, subagent, originLabel, sessionAgentId }),
        [entry, originLabel, sessionAgentId, subagent],
    );
    const unloaded = entry.detailState === 'unloaded';
    const onPress = unloaded
        ? entry.runId === null ? undefined : props.readParentRunPress?.(entry.runId)
        : props.onPress;
    const level = props.level ?? (entry.kind === 'subagent' && entry.runId !== null && entry.parentId !== null ? 1 : 0);
    const testID = `session-subagent-row:${subagent.id}`;
    const { anchorRef, gestures, menu } = useSessionSubagentMenu({
        sessionId: props.sessionId,
        serverId: props.serverId,
        subagent,
        onOpenFull: unloaded ? onPress ?? null : props.onOpenFull,
        onOpenAdvanced: props.onOpenAdvanced,
    });

    const notice = presentExecutionRunCompletionNotice(subagent.outputLimit);
    const preview = subagent.outputLimit?.text
        ?? (notice || presentation.phase === 'live' ? props.activityPreview : null);
    const body = (
        <>
            <SessionAgentActivitySummary
                testID={`session-subagent-summary:${subagent.id}`}
                presentation={presentation}
                showTime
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
    if (!onPress) return <Item testID={testID} title={body} density="compact" treeIndentPx={level * 24} />;

    return (<>
        <HappierWorkRowShell
            // The shared pressable publishes its actual RN View through the portable focus boundary.
            controlRef={(instance) => { anchorRef.current = instance as View | null; }}
            testID={testID}
            accessibilityLabel={presentation.accessibilityLabel}
            selected={unloaded ? undefined : props.selected ?? props.expanded}
            expanded={unloaded ? undefined : props.expanded}
            level={level}
            onPress={onPress}
            {...gestures}
            theme={workTheme}
        >
            {body}
        </HappierWorkRowShell>
        {menu}
    </>);
});
