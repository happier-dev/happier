import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useDeviceType } from '@/utils/platform/responsive';

/** Shared card geometry across Loading, Preparing, and Tree so the folder chooser never resizes (lab NOTES scene 2). */
export const PATH_BROWSER_MODAL_WIDTH_PX = 640;
export const PATH_BROWSER_MODAL_MIN_BODY_HEIGHT_PX = 420;

const styles = StyleSheet.create((theme) => ({
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s10,
    },
    footerStacked: {
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: theme.space.s8,
    },
    selectionText: {
        flex: 1,
        // A path: the mono face at the meta step (the page header's path convention).
        ...Typography.mono(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.secondary,
    },
    selectionTextStacked: {
        ...Typography.mono(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.secondary,
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexShrink: 0,
    },
    actionsStacked: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
}));

/** The folder chooser's footer: the chosen path at the start (or on its own row above on phone), then its buttons. */
export function PathBrowserModalFooter(props: Readonly<{ label: string | null; children: React.ReactNode }>) {
    const isPhone = useDeviceType() === 'phone';
    if (isPhone) {
        return (
            <View testID="path-browser-footer-stacked" style={styles.footerStacked}>
                {props.label ? (
                    <Text
                        testID="path-browser-footer-path"
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        style={styles.selectionTextStacked}
                    >
                        {props.label}
                    </Text>
                ) : null}
                <View testID="path-browser-footer-actions" style={styles.actionsStacked}>
                    {props.children}
                </View>
            </View>
        );
    }
    return (
        <View testID="path-browser-footer-inline" style={styles.footer}>
            <Text
                testID="path-browser-footer-path"
                numberOfLines={1}
                ellipsizeMode="middle"
                style={styles.selectionText}
            >
                {props.label ?? ''}
            </Text>
            <View testID="path-browser-footer-actions" style={styles.actions}>
                {props.children}
            </View>
        </View>
    );
}
