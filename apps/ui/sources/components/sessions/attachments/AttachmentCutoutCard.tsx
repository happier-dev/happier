import * as React from 'react';
import { Platform, Pressable, View, type ViewProps } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE, useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

import { Icon } from '@/components/ui/icons/Icon';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

const HEADER_HEIGHT = 28;
const REMOVE_SIZE = 20;
// The remove mark is small; its press area reaches past the card's corner to the size a finger needs.
const REMOVE_REACH = { top: 14, right: 14, bottom: 14, left: 4 } as const;

export type AttachmentCutoutCardProps = Readonly<{
    label: string;
    /** The file the place was cut from; its kind's mark leads the header. */
    filePath?: string;
    accessibilityLabel?: string;
    onPress?: () => void;
    previewRef?: (target: HappierFocusable | null) => void;
    previewTestID?: string;
    onRemove?: () => void;
    removeRef?: (target: HappierFocusable | null) => void;
    removeAccessibilityLabel?: string;
    removeTestID?: string;
    onLayout?: ViewProps['onLayout'];
    testID?: string;
    children?: React.ReactNode;
}>;

/**
 * A piece cut out of a file: one line that names the place, then the piece itself. The composer, a waiting message
 * and a sent message all show it, so it does not change when the message is sent. It is as wide as what it holds.
 */
export const AttachmentCutoutCard = React.memo((props: AttachmentCutoutCardProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const touch = useHappierTouchPrimaryPointer(Platform.OS);
    const name = (
        <>
            {props.filePath ? <FileIcon fileName={props.filePath} size={14} appearance="line" /> : null}
            <Text numberOfLines={1} style={styles.label}>{props.label}</Text>
        </>
    );
    const accessibilityLabel = props.accessibilityLabel ?? props.label;
    // In the composer the name is the button, beside the remove control; in a message the whole card is.
    if (props.onPress && !props.previewRef) {
        return (
            <Pressable
                testID={props.testID}
                onLayout={props.onLayout}
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                accessibilityHint={t('common.open')}
                onPress={props.onPress}
                style={styles.card}
            >
                <View style={styles.header}>{name}</View>
                <View style={styles.body}>{props.children}</View>
            </Pressable>
        );
    }
    return (
        <View testID={props.testID} onLayout={props.onLayout} style={styles.card}>
            <View style={styles.header}>
                {props.onPress ? (
                    <HappierPressable
                        controlRef={props.previewRef}
                        testID={props.previewTestID}
                        accessibilityRole="button"
                        accessibilityLabel={accessibilityLabel}
                        accessibilityHint={t('common.open')}
                        onPress={props.onPress}
                        style={styles.name}
                    >
                        {name}
                    </HappierPressable>
                ) : <View style={styles.name}>{name}</View>}
                {props.onRemove ? (
                    <HappierPressable
                        controlRef={props.removeRef}
                        testID={props.removeTestID}
                        accessibilityRole="button"
                        accessibilityLabel={props.removeAccessibilityLabel ?? t('common.remove')}
                        onPress={props.onRemove}
                        hitTarget={HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE}
                        hitReach={touch ? REMOVE_REACH : undefined}
                        style={styles.remove}
                    >
                        <Icon name="x" size={12} color={theme.colors.text.secondary} />
                    </HappierPressable>
                ) : null}
            </View>
            <View style={styles.body}>{props.children}</View>
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    card: {
        alignSelf: 'flex-start',
        maxWidth: '100%',
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    header: {
        height: HEADER_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingLeft: 9,
        paddingRight: 4,
    },
    name: {
        height: HEADER_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        gap: theme.space.s6,
    },
    label: {
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.primary,
        flexShrink: 1,
        paddingRight: theme.space.s6,
    },
    remove: {
        width: REMOVE_SIZE,
        height: REMOVE_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
    },
    // The header never clips, so its controls reach past the card's edge; the piece keeps to the lower corners.
    body: {
        borderBottomLeftRadius: 9,
        borderBottomRightRadius: 9,
        overflow: 'hidden',
    },
}));
