import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { LinkFilePickerPopoverContent } from './LinkFilePickerPopoverContent';
import { Icon } from '@/components/ui/icons/Icon';

export type ProjectFileLinkPickerModalProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    onPickPath: (path: string) => void;
    onClose: () => void;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
        maxWidth: 720,
        alignSelf: 'center',
        width: '100%',
    },
    header: {
        paddingHorizontal: theme.space.s16,
        paddingTop: 14,
        paddingBottom: theme.space.s12,
        borderBottomWidth: Platform.select({ ios: 0.33, default: 1 }),
        borderBottomColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    title: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
        flex: 1,
    },
    closeButton: {
        width: 36,
        height: 36,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    body: { flex: 1 },
}));

export const ProjectFileLinkPickerModal = React.memo((props: ProjectFileLinkPickerModalProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.title} numberOfLines={1}>
                    {t('files.projectLinkPicker.title')}
                </Text>
                <Pressable onPress={props.onClose} style={styles.closeButton} accessibilityRole="button" accessibilityLabel={t('common.close')}>
                    <Icon name="x" size={16} color={theme.colors.text.secondary} />
                </Pressable>
            </View>
            <View style={styles.body}>
                <LinkFilePickerPopoverContent
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    onPickPath={props.onPickPath}
                    onRequestClose={props.onClose}
                />
            </View>
        </View>
    );
});
