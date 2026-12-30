import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { GoalTarget } from './GoalTarget';
import { useSessionGoalControlEntry } from './openSessionGoalControl';
import { useSessionGoalStanding } from './useSessionGoalStanding';
import { useSessionGoalStart } from './useSessionGoalStart';

/**
 * A conversation whose goal is saved and in which nothing has run yet: the goal itself, and Start now.
 * Changing it opens the composer's one Goal control.
 */
export function SessionGoalNotStarted(props: Readonly<{
    sessionId: string;
    serverId: string | null;
    goal: SessionWorkStateItem;
}>) {
    const entry = useSessionGoalControlEntry({ sessionId: props.sessionId, serverId: props.serverId });
    const { standing, start } = useSessionGoalStanding({
        sessionId: props.sessionId,
        serverId: props.serverId,
        goal: props.goal,
        enabled: entry.available,
    });
    return (
        <SessionGoalNotStartedView
            goal={props.goal}
            {...useSessionGoalStart({ standing, start })}
            onChange={entry.available ? () => entry.open() : null}
        />
    );
}

export function SessionGoalNotStartedView(props: Readonly<{
    goal: Pick<SessionWorkStateItem, 'title' | 'status'>;
    run: () => void;
    starting: boolean;
    error: string | null;
    /** Null for somebody who may only read this Session: they see the goal, not its controls. */
    onChange: (() => void) | null;
}>) {
    const phone = useDeviceType() === 'phone';
    const paused = props.goal.status === 'paused';
    return (
        <View style={[styles.root, phone ? styles.rootPhone : null]}>
            <GoalTarget paused={paused} />
            <Text testID="session-goal-not-started.title" accessibilityRole="header" style={[styles.title, phone ? styles.titlePhone : null]}>
                {props.goal.title}
            </Text>
            <Text testID="session-goal-not-started.line" {...(props.error ? { accessibilityRole: 'alert' as const } : {})} style={[styles.line, props.error ? styles.error : null]}>
                {props.error ?? t(paused ? 'goalControl.standing.thisIsTheGoalPaused' : 'goalControl.standing.thisIsTheGoal')}
            </Text>
            {props.onChange ? (
                <View style={styles.ways}>
                    <RoundButton
                        testID="session-goal-not-started.change"
                        size="normal"
                        display="ghost"
                        title={t('goalControl.standing.change')}
                        onPress={props.onChange}
                    />
                    <RoundButton
                        testID="session-goal-not-started.start"
                        size="normal"
                        title={t('goalControl.standing.start')}
                        loading={props.starting}
                        onPress={props.run}
                    />
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { alignItems: 'center', alignSelf: 'center', maxWidth: 500, paddingHorizontal: theme.space.s16, paddingVertical: 40 },
    rootPhone: { paddingHorizontal: theme.space.s8 },
    title: { ...Typography.variant('display'), color: theme.colors.text.primary, textAlign: 'center', marginTop: 26, ...Platform.select({ web: { textWrap: 'balance' } as object, default: {} }) },
    titlePhone: { fontSize: 25, lineHeight: 31 },
    line: { ...Typography.variant('reading'), color: theme.colors.text.secondary, textAlign: 'center', marginTop: 10 },
    error: { color: theme.colors.state.danger.textForeground },
    ways: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: theme.space.s8, marginTop: 22 },
}));
