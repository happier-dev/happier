import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * One thing that happened to the work and stands above the message field until it is dealt with: a computer that went
 * off, an account that was changed, a start that was refused. `attention` only while it waits for the person.
 */
export const WorkMoment = React.memo(function WorkMoment(props: Readonly<{
    testID: string;
    icon: IconName;
    title: string;
    body: string;
    attention?: boolean;
    /** The quiet way to put it away once it is over. */
    accessory?: React.ReactNode;
    children?: React.ReactNode;
    footer?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    return <View testID={props.testID} accessibilityLabel={props.title} style={styles.card}>
        <View style={styles.header}>
            <View style={styles.icon}><Icon name={props.icon} size={18}
                color={props.attention ? theme.colors.state.warning.foreground : theme.colors.text.secondary} /></View>
            <View style={styles.words}>
                <Text accessibilityRole="header" style={styles.title}>{props.title}</Text>
                <Text style={styles.body}>{props.body}</Text>
            </View>
            {props.accessory}
        </View>
        {props.children}
        {props.footer ? <View style={styles.footer}>{props.footer}</View> : null}
    </View>;
});

const styles = StyleSheet.create(theme => ({
    card: {
        gap: theme.space.s12, padding: theme.space.s16, borderRadius: theme.parts.composer.radius,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.background.canvas,
    },
    header: { flexDirection: 'row', gap: theme.space.s10 },
    icon: { paddingTop: 2 },
    words: { flex: 1, minWidth: 0 },
    title: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    body: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
