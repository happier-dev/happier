import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

/** One thing the start already decided, with its present value; a press opens it in place. */
export const StartLine = React.memo(function StartLine({ testID, title, value, open, onOpenChange, last = false, children }: Readonly<{
    testID: string;
    title: string;
    value: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    last?: boolean;
    children: React.ReactNode;
}>) {
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    return (
        <View style={last ? null : styles.line}>
            <ExpandableItem testID={testID} expanded={open} onExpandedChange={onOpenChange} showDivider={false}
                header={({ headerProps }) => (
                    <Pressable {...headerProps} testID={`${testID}.open`} style={[styles.head, phone ? styles.headPhone : null]}>
                        <Text variant="body" emphasis="medium" style={[styles.title, phone ? null : styles.titleColumn]}>{title}</Text>
                        <Text variant="body" style={[styles.value, phone ? styles.valuePhone : null]} numberOfLines={phone ? 2 : 1}>{open ? '' : value}</Text>
                        <Icon name={open ? 'caret-up' : 'caret-down'} size={12} color={theme.colors.text.secondary} />
                    </Pressable>
                )}>
                <View style={styles.body}>{children}</View>
            </ExpandableItem>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    line: { borderBottomWidth: 1, borderBottomColor: theme.colors.border.divider },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, minHeight: 44 },
    headPhone: { minHeight: 52, paddingVertical: theme.space.s8 },
    title: { color: theme.colors.text.primary, flexShrink: 0 },
    titleColumn: { width: 150 },
    value: { color: theme.colors.text.secondary, flex: 1 },
    valuePhone: { textAlign: 'right' },
    body: { paddingTop: theme.space.s2, paddingBottom: theme.space.s16, gap: theme.space.s10 },
}));
