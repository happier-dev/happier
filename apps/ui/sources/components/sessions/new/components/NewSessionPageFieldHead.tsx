import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { PluginUiPageFieldV1 } from '@happier-dev/protocol/plugins/ui/client';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { NewSessionComposerCloseButton } from './NewSessionComposerCloseButton';

/**
 * The head of a page's own message field (lab agents-at-work story 10): the item's source mark, what the message is for
 * and what sending it means, a line under it, and the field's one way out at its end.
 */
export const NewSessionPageFieldHead = React.memo(function NewSessionPageFieldHead(props: Readonly<{
    head: Exclude<PluginUiPageFieldV1, true>;
    onClose?: () => void;
}>) {
    const { head, onClose } = props;
    return (
        <View testID="new-session-page-field-head" style={styles.head}>
            {head.brand ? <InstalledPluginMarkById pluginId={head.brand.pluginId} size={ICON_SIZE.sm} /> : null}
            <View style={styles.words}>
                <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.title}>{head.title}</Text>
                {head.detail ? <Text variant="body" numberOfLines={1} style={styles.detail}>{head.detail}</Text> : null}
            </View>
            {onClose ? <NewSessionComposerCloseButton inComposerRail onPress={onClose} /> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s8,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.default,
    },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    detail: { color: theme.colors.text.secondary },
}));
