import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

/** The question is read as part of the conversation: no tool name stands above it, and it brings its own card. */
export const QuestionStandsAlone = React.createContext(false);

/** The card a question asks on (lab agents-at-work-1227 `.bc`); once it is settled only its line is left. */
export function QuestionCard(props: Readonly<{ children: React.ReactNode }>) {
    return React.useContext(QuestionStandsAlone) ? <View style={styles.card}>{props.children}</View> : props.children;
}

/** What became of a question, on one line with at most one thing to do about it (lab `.stl`). */
export function QuestionLine(props: Readonly<{
    testID: string;
    icon: IconName;
    children: React.ReactNode;
    action?: Readonly<{ testID: string; label: string; onPress: () => void }>;
    actionRef?: React.Ref<View>;
}>) {
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} style={styles.line}>
            <Icon name={props.icon} size={16} color={theme.colors.text.secondary} />
            <Text style={styles.lineText}>{props.children}</Text>
            {props.action ? (
                <View ref={props.actionRef} collapsable={false}>
                    <RoundButton testID={props.action.testID} size="small" display="ghost" title={props.action.label} onPress={props.action.onPress} />
                </View>
            ) : null}
        </View>
    );
}

/** The words of a line that lead: what was answered. */
export function QuestionLineLead(props: Readonly<{ children: React.ReactNode }>) {
    return <Text style={styles.lineLead}>{props.children}</Text>;
}

/** Only the Session's owner may put a Bot's question off. */
export function ForSessionOwner(props: Readonly<{ sessionId: string; serverId: string | null; children: React.ReactNode; otherwise: React.ReactNode }>) {
    const owned = useSessionSelector(props.sessionId, props.serverId,
        session => session !== null && isSessionAccessOwner(session.access, session.accessLevel));
    return owned ? props.children : props.otherwise;
}

const styles = StyleSheet.create((theme) => ({
    card: {
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.cardFill,
        boxShadow: theme.colors.shadowLevels[2].boxShadow,
        paddingHorizontal: { xs: theme.space.s16, md: theme.space.s20 },
        paddingTop: { xs: theme.space.s16, md: 18 },
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
        minHeight: 32,
    },
    lineText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        flex: 1,
        minWidth: 0,
    },
    lineLead: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
}));
