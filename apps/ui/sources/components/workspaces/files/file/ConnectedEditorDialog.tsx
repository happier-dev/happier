import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

export type ConnectedEditorDialogProps = CustomModalInjectedProps & Readonly<{
    fileName: string;
    /** The version that leaves, in one quiet line ("Changed just now · 24 KB"). */
    fileFacts: string;
    /** The name the person gave the connection. */
    editor: string;
    /** The approved server, without a token or credential. */
    server: string;
    onOpen: () => void;
}>;

/** Says where a readable copy of the file goes before it leaves: the file, then the server under it. */
export function ConnectedEditorDialog(props: ConnectedEditorDialogProps) {
    const { theme } = useUnistyles();
    return (
        <ModalCardFrame
            testID="connected-editor-dialog"
            title={t('files.pane.page.connectedEditorOpenIn', { editor: props.editor })}
            subtitle={t('files.pane.page.connectedEditorDescription')}
            onClose={props.onClose}
            dimensions={{ width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, size: 'dialog' }}
            footer={(
                <View style={styles.footer}>
                    <RoundButton testID="connected-editor-cancel" display="inverted" title={t('common.cancel')} onPress={props.onClose} />
                    <RoundButton testID="connected-editor-open" title={t('files.pane.page.connectedEditorOpen')}
                        onPress={() => { props.onClose(); props.onOpen(); }} />
                </View>
            )}
        >
            <View style={styles.body}>
                <View style={[styles.route, { backgroundColor: theme.colors.surface.inset }]}>
                    <View style={styles.stop}>
                        <View style={styles.glyph}><FileIcon fileName={props.fileName} size={20} appearance="line" /></View>
                        <View style={styles.stopText}>
                            <Text style={styles.name} numberOfLines={1}>{props.fileName}</Text>
                            <Text style={styles.facts} numberOfLines={1}>{props.fileFacts}</Text>
                        </View>
                    </View>
                    <View style={[styles.line, { backgroundColor: theme.colors.border.default }]} />
                    <View style={styles.stop}>
                        <View style={styles.glyph}><Icon name="globe" size={20} color={theme.colors.text.secondary} /></View>
                        <View style={styles.stopText}>
                            <Text style={styles.name} numberOfLines={1}>{props.editor}</Text>
                            <Text testID="connected-editor-server" style={styles.facts}>{props.server}</Text>
                        </View>
                    </View>
                </View>
                <Text style={styles.reads}>{t('files.pane.page.connectedEditorReads', { editor: props.editor })}</Text>
            </View>
        </ModalCardFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s4,
        gap: theme.space.s12,
    },
    route: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
        borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
    },
    stop: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    glyph: {
        width: theme.space.s20,
        alignItems: 'center',
    },
    stopText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    /** Joins the file to the server: the copy goes down this line. */
    line: {
        width: 1,
        height: theme.space.s16,
        marginLeft: theme.space.s10,
        marginVertical: theme.space.s4,
    },
    name: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    facts: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    reads: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
}));
