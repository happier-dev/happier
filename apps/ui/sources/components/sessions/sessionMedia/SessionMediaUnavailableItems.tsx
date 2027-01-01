import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { SessionMediaUnavailableSummary } from '@/sync/domains/sessionMedia/sessionMediaMessageMeta';
import { Icon } from '@/components/ui/icons/Icon';

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        marginTop: 4,
        marginBottom: 7,
        gap: 6,
    },
    item: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.state.danger.border,
        backgroundColor: theme.colors.surface.elevated,
    },
    label: {
        flexShrink: 1,
        color: theme.colors.text.secondary,
        fontSize: 13,
    },
}));

export function SessionMediaUnavailableNotice({ testID }: Readonly<{ testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const label = t('files.sessionMedia.imageUnavailable');
    return (
        <View testID={testID} accessibilityRole="text" accessibilityLabel={label} style={stylesheet.item}>
            <Icon name="warning-circle" size={16} color={theme.colors.state.danger.foreground} />
            <Text style={stylesheet.label}>{label}</Text>
        </View>
    );
}

export const SessionMediaUnavailableItems = React.memo(function SessionMediaUnavailableItems(props: Readonly<{
    items: readonly SessionMediaUnavailableSummary[];
}>): React.ReactElement | null {
    if (props.items.length === 0) return null;

    return (
        <View testID="message-session-media-unavailable" style={stylesheet.container}>
            {props.items.map((item) => (
                <SessionMediaUnavailableNotice key={item.id} testID={`message-session-media-unavailable:${item.id}`} />
            ))}
        </View>
    );
});
