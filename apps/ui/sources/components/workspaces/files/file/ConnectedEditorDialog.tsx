import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { OfficeFilePicture, type OfficeFile } from './OfficeFilePicture';
import { connectedEditorHost } from './connectedEditor/connectedEditorView';

export type ConnectedEditorDialogProps = CustomModalInjectedProps & Readonly<{
    /** The version that leaves, exactly as this page shows it. */
    file: OfficeFile;
    /** The approved server, without a token or credential. */
    server: string;
    onOpen: () => void;
}>;

/** Shows where a readable copy of the file goes before it leaves: the file itself, an arrow, the server. */
export function ConnectedEditorDialog({ file, server, onOpen, onClose, setChrome }: ConnectedEditorDialogProps) {
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    React.useEffect(() => {
        setChrome?.({
            kind: 'card', header: 'question', testID: 'connected-editor-dialog',
            title: t('files.pane.page.connectedEditorQuestion'),
            footer: <ConnectedEditorDialogFooter onClose={onClose} onOpen={onOpen} />,
        });
    }, [onClose, onOpen, setChrome]);
    return (
        <View style={[styles.route, { paddingHorizontal: gutter }]}>
            <OfficeFilePicture file={file} />
            <Icon name="arrow-right" size={20} color={theme.colors.text.tertiary} />
            <View style={styles.server}>
                <Icon name="hard-drives" size={30} color={theme.colors.text.secondary} />
                <Text testID="connected-editor-server" style={styles.address}>{connectedEditorHost(server)}</Text>
            </View>
        </View>
    );
}

function ConnectedEditorDialogFooter(props: Readonly<{ onClose: () => void; onOpen: () => void }>) {
    const { theme } = useUnistyles();
    const sheet = useIsBottomSheet();
    const promise = (
        <View style={styles.promise}>
            <Icon name="shield-check" size={16} color={theme.colors.text.secondary} />
            <Text style={styles.promiseText}>{t('files.pane.page.connectedEditorGoesThere')}</Text>
        </View>
    );
    const notNow = <RoundButton testID="connected-editor-cancel" display="secondary" title={t('connectedServicesSettings.notNow')} onPress={props.onClose} />;
    const send = <RoundButton testID="connected-editor-open" title={t('files.pane.page.connectedEditorSend')}
        onPress={() => { props.onClose(); props.onOpen(); }} />;
    // The shared footer has no sentence beside two actions, and stacks a pair on a phone; here both answers weigh the same.
    if (!sheet) return <View style={styles.footer}>{promise}{notNow}{send}</View>;
    return (
        <View style={styles.sheetFooter}>
            {promise}
            <View style={styles.answers}>
                <View style={styles.answer}>{notNow}</View>
                <View style={styles.answer}>{send}</View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    route: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s14,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s16,
    },
    server: {
        flexShrink: 1,
        minWidth: 0,
        minHeight: 100,
        alignItems: 'center',
        justifyContent: 'center',
        gap: theme.space.s10,
        paddingHorizontal: theme.space.s14,
        paddingVertical: theme.space.s12,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    address: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
        textAlign: 'center',
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    promise: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
    },
    promiseText: {
        ...Typography.variant('meta'),
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
    sheetFooter: {
        gap: theme.space.s12,
    },
    answers: {
        flexDirection: 'row',
        gap: theme.space.s8,
    },
    answer: {
        flex: 1,
        minWidth: 0,
    },
}));
