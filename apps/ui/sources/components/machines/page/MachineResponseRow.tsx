import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * One response to a Machine going down: what it does, where it stands, and the one place to change it, which takes its
 * own line on a phone. A response with controls of its own puts them beneath (`children`) and its rare ones in `menu`.
 */
export function MachineResponseRow(props: Readonly<{
    testID: string;
    title: string;
    line: string;
    /** Where it stands ("On"); null until that is known. */
    state: string | null;
    tone?: 'on' | 'quiet' | 'attention';
    open?: Readonly<{ label: string; onPress: () => void }> | null;
    menu?: React.ReactNode;
    children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { open, state } = props;
    const openLine = open ? (
        <View style={styles.open}>
            <Text variant="meta" style={styles.quiet}>{open.label}</Text>
            <Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        </View>
    ) : null;
    const below = phone && openLine && props.children ? <View style={styles.below}>{openLine}{props.children}</View>
        : (phone ? openLine : null) ?? props.children;
    return (
        <Item testID={props.testID} title={props.title} subtitle={props.line} subtitleLines={props.children ? 0 : undefined}
            onPress={open?.onPress} showChevron={false}
            accessibilityLabel={[props.title, state, open?.label].filter(Boolean).join(', ')}
            bottomElement={below ?? undefined} bottomElementInset="text"
            rightElement={(
                <View style={styles.response}>
                    {state ? <Text variant="meta" style={styles[props.tone ?? 'quiet']}>{state}</Text> : null}
                    {phone ? null : openLine}
                    {props.menu}
                </View>
            )} />
    );
}

const styles = StyleSheet.create(theme => ({
    response: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    open: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    below: { gap: theme.space.s8 },
    on: { color: theme.colors.text.primary, fontWeight: '500' },
    quiet: { color: theme.colors.text.secondary },
    attention: { color: theme.colors.state.attention.textForeground, fontWeight: '500' },
}));
