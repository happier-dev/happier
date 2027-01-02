import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { shallow } from 'zustand/shallow';

import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { alertSessionSubagentCommandFailure } from '../actions/useSessionSubagentActions';
import { SessionAgentNeedsYouItem } from './SessionAgentNeedsYouItem';
import { SessionSubagentRow, type ReadParentRunPress } from './SessionSubagentRow';
import type { WorkItem } from '@/components/sessions/work/workProjection';

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        gap: 0,
    },
    // A quiet line above its members, not a card and not a second section title.
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minHeight: 24,
        marginTop: theme.space.s6,
        marginBottom: theme.space.s2,
        paddingLeft: theme.space.s12,
    },
    label: {
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.tertiary,
        ...Typography.variant('micro'),
    },
    members: {
        paddingLeft: theme.space.s12,
    },
}));

type TeamCommand = 'add-teammate' | 'delete-team';

type SessionSubagentGroupProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    session?: Session | null;
    sessionAgentId?: string | null;
    label: string | null;
    rows: readonly SessionAgentActivityRow[];
    activityPreviewById: ReadonlyMap<string, string>;
    /** Where each row came from ("from Relay retry plan"), keyed by subagent id. */
    originLabelById?: ReadonlyMap<string, string>;
    onOpenPreview: (subagent: SessionSubagent) => void;
    readParentRunPress?: ReadParentRunPress;
    readFullPress: (subagent: SessionSubagent) => (() => void) | null;
    onLaunchTeammate?: ((teamId: string) => void) | null;
    /** Each row's place in Work, keyed by its activity entry. */
    workItemByEntryId?: ReadonlyMap<string, WorkItem>;
    /** Rows here wait on a person and open in place instead of opening the work (Needs you). */
    expandable?: boolean;
    expandedId?: string | null;
    onToggleExpanded?: (subagentId: string) => void;
}>;

/** Bind actions at the row, so updating a sibling never replaces this row's callbacks. */
const BoundSubagentRow = React.memo(function BoundSubagentRow(props: Pick<SessionSubagentGroupProps,
    'sessionId' | 'serverId' | 'session' | 'sessionAgentId' | 'onOpenPreview' | 'readFullPress' | 'onToggleExpanded' | 'readParentRunPress'> & Readonly<{
        row: SessionAgentActivityRow; activityPreview: string | null; originLabel: string | null; workItem?: WorkItem; underTeamHeading: boolean; expandable: boolean; expanded: boolean;
    }>) {
    const { subagent } = props.row;
    const { onOpenPreview, readFullPress } = props;
    const openPreview = React.useCallback(() => onOpenPreview(subagent), [onOpenPreview, subagent]);
    const openFull = React.useMemo(() => readFullPress(subagent), [readFullPress, subagent]);
    const shared = { sessionId: props.sessionId, serverId: props.serverId, row: props.row, activityPreview: props.activityPreview,
        originLabel: props.originLabel, sessionAgentId: props.sessionAgentId, underTeamHeading: props.underTeamHeading,
        onOpenFull: openFull };
    return props.expandable && props.onToggleExpanded && props.row.entry.detailState !== 'unloaded'
        ? <SessionAgentNeedsYouItem {...shared} session={props.session ?? null} expanded={props.expanded} onToggle={props.onToggleExpanded} onOpen={onOpenPreview} />
        : <SessionSubagentRow {...shared} workItem={props.workItem} onPress={openPreview} readParentRunPress={props.readParentRunPress} />;
}, (a, b) => {
    const { row: rowA, ...restA } = a;
    const { row: rowB, ...restB } = b;
    return rowA.entry === rowB.entry && rowA.subagent === rowB.subagent && shallow(restA, restB);
});

export const SessionSubagentGroup = React.memo((props: SessionSubagentGroupProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const [menuOpen, setMenuOpen] = React.useState(false);
    const exactServerId = props.serverId?.trim() || null;
    const actionExecution = useMountedActionExecution(exactServerId);
    const pendingRef = React.useRef(false);
    const router = useRouter();
    const liveTeamId = React.useMemo(() => {
        for (const { subagent } of props.rows) {
            if (subagent.kind !== 'agent_team_member' || subagent.status !== 'running') continue;
            const teamId = subagent.display.groupKey?.trim();
            if (teamId) return teamId;
        }
        return null;
    }, [props.rows]);
    const canLaunchTeammate = liveTeamId !== null && typeof props.onLaunchTeammate === 'function';

    const teamItems = React.useMemo((): readonly DropdownMenuItem[] => {
        if (!liveTeamId) return [];
        const items: DropdownMenuItem[] = [];
        if (canLaunchTeammate) {
            items.push({ id: 'add-teammate', testID: `session-subagent-team-add:${liveTeamId}`, title: t('session.subagents.panel.launchTeammateAction') });
        }
        if (exactServerId) {
            items.push({ id: 'delete-team', testID: `session-subagent-team-delete:${liveTeamId}`, title: t('session.subagents.messages.command.deleteTeamTitle'), destructive: true });
        }
        return items;
    }, [canLaunchTeammate, exactServerId, liveTeamId]);

    const { onLaunchTeammate, sessionId } = props;
    const runTeamCommand = React.useCallback((command: TeamCommand) => {
        if (!liveTeamId) return;
        if (command === 'add-teammate') {
            onLaunchTeammate?.(liveTeamId);
            return;
        }
        if (!exactServerId || pendingRef.current) return;
        pendingRef.current = true;
        fireAndForget((async () => {
            try {
                const result = await actionExecution.execute('session.message.send', {
                    sessionId, kind: 'sessionSubagentCommand', command: { kind: 'agent_team_delete', teamId: liveTeamId },
                });
                if (actionExecution.isCurrent()) alertSessionSubagentCommandFailure(result);
            } catch (error) {
                if (actionExecution.isCurrent()) {
                    Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
                }
            } finally {
                pendingRef.current = false;
            }
        })(), { tag: 'SessionSubagentGroup.deleteTeam' });
    }, [exactServerId, liveTeamId, onLaunchTeammate, sessionId, actionExecution.execute, actionExecution.isCurrent]);

    const renderRow = (row: SessionAgentActivityRow) => {
        const { subagent } = row;
        return <BoundSubagentRow key={subagent.id}
            sessionId={props.sessionId} serverId={props.serverId} session={props.session}
            row={row} activityPreview={props.activityPreviewById.get(subagent.id) ?? null}
            originLabel={props.originLabelById?.get(subagent.id) ?? null} sessionAgentId={props.sessionAgentId ?? null}
            readParentRunPress={row.entry.detailState === 'unloaded' ? props.readParentRunPress : undefined}
            workItem={props.workItemByEntryId?.get(row.entry.id)} underTeamHeading={props.label !== null}
            onOpenPreview={props.onOpenPreview} readFullPress={props.readFullPress}
            expandable={props.expandable === true} expanded={props.expandedId === subagent.id} onToggleExpanded={props.onToggleExpanded}
        />;
    };

    if (!props.label) {
        return <View style={styles.container}>{props.rows.map(renderRow)}</View>;
    }

    return (
        <View style={styles.container}>
            <View testID={`session-subagent-group:${props.label}`} style={styles.header}>
                <Icon name="users" size={12} color={theme.colors.text.tertiary} />
                <Text numberOfLines={1} style={styles.label}>
                    {t('sessionAgentActivity.roster.teamLabel', { team: props.label, count: props.rows.length })}
                </Text>
                {teamItems.length > 0 ? (
                    <DropdownMenu
                        testID={`session-subagent-team-actions:${props.label}`}
                        open={menuOpen}
                        onOpenChange={setMenuOpen}
                        items={teamItems}
                        matchTriggerWidth={false}
                        onSelect={(itemId) => {
                            setMenuOpen(false);
                            runTeamCommand(itemId as TeamCommand);
                        }}
                        trigger={({ toggle }) => (
                            <IconButton
                                testID={`session-subagent-team-menu:${props.label}`}
                                iconName="dots-three"
                                iconSize={14}
                                size={24}
                                variant="plain"
                                accessibilityLabel={t('sessionAgentActivity.roster.teamActionsA11y')}
                                tooltip={t('sessionAgentActivity.roster.teamActionsA11y')}
                                onPress={toggle}
                            />
                        )}
                    />
                ) : null}
            </View>
            {actionExecution.approval.approvalPending && actionExecution.approval.approvalId && exactServerId ? (
                <ActionApprovalPendingNotice testID={`session-subagent-team-approval:${props.label}`}
                    message={t('approvals.status.open')}
                    onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(actionExecution.approval.approvalId!)}?serverId=${encodeURIComponent(exactServerId)}`)} />
            ) : null}
            <View style={styles.members}>{props.rows.map(renderRow)}</View>
        </View>
    );
});
