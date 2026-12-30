import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SESSION_GOAL_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/sameStrictJsonValue';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionWorkStateSource, readSessionWorkStateSourceForDisplay } from '@/sync/domains/session/workState/readSessionWorkState';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readGoalOperationResult } from '@/sync/ops/sessionGoalOperationResult';
import { useActiveServerAccountScopeLifetime, useSessionSelector } from '@/sync/store/hooks';

import { GoalReadingDots } from './GoalReadingDots';
import { useSessionGoalControlEntry } from './openSessionGoalControl';
import { SessionGoalConditions } from './SessionGoalConditions';
import type { SessionWorkStateGoalSetRequest } from './sessionGoalMutationModel';
import { resolveEditableGoalItem } from './sessionGoalSelectors';
import { useSessionGoalConditionLines, useSessionGoalLineChanges } from './useSessionGoalConditionLines';

type Address = Readonly<{ sessionId: string; serverId: string | null }>;

const execute = createFrontDoorActionExecute();

/** The Session's Goal as the Goal control has it; the same object until the Goal itself changes. */
function useSessionGoal({ sessionId, serverId }: Address): SessionWorkStateItem | null {
    const source = useSessionSelector(sessionId, serverId,
        session => session ? readSessionWorkStateSource(readSessionOwnerMetadataView(session)) : undefined);
    const kept = React.useRef<SessionWorkStateItem | null>(null);
    return React.useMemo(() => {
        const next = resolveEditableGoalItem(readSessionWorkStateSourceForDisplay(source));
        if (!sameStrictJsonValue(kept.current, next)) kept.current = next;
        return kept.current;
    }, [source]);
}

/** The first thing in a conversation that has a Goal: what it works towards, as it reads now. */
export const SessionGoalOpeningLine = React.memo(function SessionGoalOpeningLine(props: Address) {
    const { theme } = useUnistyles();
    const title = useSessionGoal(props)?.title;
    if (!title) return null;
    return (
        <View testID="transcript-session-goal" style={styles.opening}>
            <Icon name="target" size={ICON_SIZE.sm} color={theme.colors.text.secondary} style={styles.openingIcon} />
            <Text style={styles.openingWords}>{title}</Text>
        </View>
    );
});

/** The end of a conversation whose Goal has conditions: what is true, and what isn't known. */
export const SessionGoalCard = React.memo(function SessionGoalCard(props: Address) {
    const goal = useSessionGoal(props);
    return goal?.conditions?.length ? <SessionGoalCardContent {...props} goal={goal} /> : null;
});

const SessionGoalCardContent = React.memo(function SessionGoalCardContent({ goal, serverId, sessionId }: Address & Readonly<{ goal: SessionWorkStateItem }>) {
    const lifetime = useActiveServerAccountScopeLifetime(true);
    const scope = serverId ? selectActiveServerAccountScopeForServer(lifetime?.scope ?? null, serverId) : lifetime?.scope ?? null;
    const accountId = scope?.accountId;
    const running = useSessionSelector(sessionId, serverId, session => hasProjectedActiveTurnV1(session?.latestTurnStatus));
    // Whoever may change this Goal in the control at the message field may do it here.
    const canChange = useSessionGoalControlEntry({ sessionId, serverId }).available;
    const setGoal = React.useCallback(async (request: SessionWorkStateGoalSetRequest, signal?: AbortSignal) => {
        const result = await execute(SESSION_GOAL_ACTION_IDS_V1.set, { sessionId, ...request }, {
            surface: 'ui', defaultSessionId: sessionId, ...(serverId ? { serverId } : {}),
            ...(accountId ? { expectedAccountId: accountId } : {}), ...(signal ? { signal } : {}),
        });
        return readGoalOperationResult(result.ok ? result.result : result);
    }, [accountId, serverId, sessionId]);
    const lines = useSessionGoalConditionLines({ goal, serverId, viewerAccountId: accountId });
    const changes = useSessionGoalLineChanges({ goal, active: true, onSetGoal: setGoal });
    const open = canChange && goal.status !== 'complete';
    return (
        <SessionGoalCardView
            goal={goal}
            lines={lines}
            working={running && goal.status === 'active'}
            busy={changes.busy}
            onAnswer={open ? changes.answer : null}
            onLeaveOut={open ? changes.leaveOut : null}
        />
    );
});

export function SessionGoalCardView(props: Readonly<{
    goal: SessionWorkStateItem;
    lines: ReturnType<typeof useSessionGoalConditionLines>;
    working: boolean;
    busy: boolean;
    onAnswer: React.ComponentProps<typeof SessionGoalConditions>['onAnswer'];
    onLeaveOut: React.ComponentProps<typeof SessionGoalConditions>['onLeaveOut'];
}>) {
    const { goal } = props;
    // The transcript's own column, so the card stands on the message text's edge.
    const columnStyle = useLayoutMaxWidthStyle();
    const coverage = goal.conditionAnswers?.find(answer => answer.revision === goal.revision && answer.coverage)?.coverage;
    return (
        <View style={styles.frame}>
            <View style={[styles.column, columnStyle]}>
                <View testID="transcript-session-goal-card" style={styles.card}>
                    {coverage ? <View style={styles.dots}><GoalReadingDots {...coverage} working={props.working} /></View> : null}
                    <SessionGoalConditions
                        card={{ working: props.working }}
                        conditions={props.lines.items}
                        past={props.lines.past}
                        onAnswer={props.onAnswer}
                        onLeaveOut={props.onLeaveOut}
                        disabled={props.busy}
                    />
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    opening: { flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-start', alignSelf: 'center', gap: 9, maxWidth: 520 + 2 * theme.space.s16, marginTop: theme.space.s4, marginBottom: 22, paddingHorizontal: theme.space.s16 },
    openingIcon: { marginTop: 2 },
    openingWords: { ...Typography.variant('body', 'medium'), color: theme.colors.text.primary, flexShrink: 1 },
    frame: { flexDirection: 'row', justifyContent: 'center', paddingTop: 12, paddingBottom: 22 },
    column: { flexGrow: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: theme.space.s16 },
    card: { borderRadius: 14, padding: 18, paddingBottom: theme.space.s8, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
    dots: { paddingBottom: theme.space.s16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
}));
