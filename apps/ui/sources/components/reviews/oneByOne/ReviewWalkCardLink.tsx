import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

/** One way from a finding's card to more about it, its mark and words in the columns of how the finding is known. */
export function ReviewWalkCardLink(props: Readonly<{ testID: string; icon: IconName | React.ReactElement; label: string; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <HappierPressable testID={props.testID} accessibilityRole="button" onPress={props.onPress}
        style={({ hovered }: { hovered?: boolean }) => [styles.link, hovered ? styles.hovered : null]}>
        <View style={styles.mark}>{typeof props.icon === 'string' ? <Icon name={props.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : props.icon}</View>
        <Text variant="body" emphasis="medium" style={styles.words}>{props.label}</Text>
    </HappierPressable>;
}

const styles = StyleSheet.create((theme) => ({
    link: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: theme.space.s10, minHeight: 40, marginLeft: -theme.space.s8, paddingHorizontal: theme.space.s8, borderRadius: 10 },
    hovered: { backgroundColor: theme.colors.surface.hover },
    mark: { width: ICON_SIZE.md, alignItems: 'center' },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
