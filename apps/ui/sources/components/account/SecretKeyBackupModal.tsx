import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { formatRecoveryKeyForDisplay, maskRecoveryKeyForDisplay } from '@/auth/recovery/secretKeyBackup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Icon } from '@/components/ui/icons/Icon';
import { downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import { shareNativeDownload } from '@/sync/runtime/files/nativeCacheFileSink';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';


const stylesheet = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s16,
        gap: theme.space.s12,
    },
    footerContent: {
        alignItems: 'stretch',
    },
    description: {
        fontSize: 14,
        color: theme.colors.text.secondary,
        lineHeight: 20,
        ...Typography.default(),
    },
    keyContainer: {
        backgroundColor: theme.colors.surface.base,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: theme.space.s12,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        marginBottom: theme.space.s12,
    },
    keyText: {
        fontSize: 13,
        letterSpacing: 0.5,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.mono(),
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: theme.space.s4,
    },
    revealToggle: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    link: {
        fontSize: 14,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
}));

type Props = CustomModalInjectedProps & Readonly<{
    secret: string | Uint8Array;
    /** Another secret saved the same way, shown exactly as given. Absent: the Account's own recovery key. */
    wording?: Readonly<{ title: string; description: string; download: string; copyFailed: string; fileName: string }>;
    description?: string;
    secondaryLabel?: string;
    onSaved?: () => void | Promise<void>;
    /** `false`: the person keeps the key after all, so it stays open. */
    onDefer?: () => void | false | Promise<void | false>;
}>;

export function SecretKeyBackupModal(props: Props) {
    const writeClipboard = useClipboardWrite();
    const { theme } = useUnistyles();
    const styles = stylesheet;

    const [revealed, setRevealed] = React.useState(false);
    const copyFeedback = useHappierCopyFeedback();

    const { wording } = props;
    const formattedSecret = React.useMemo(() => wording && typeof props.secret === 'string'
        ? props.secret : formatRecoveryKeyForDisplay(props.secret), [props.secret, wording]);
    const copyFailed = wording?.copyFailed ?? t('settingsAccount.secretKeyCopyFailed');
    const fileName = wording?.fileName ?? 'happier-recovery-key.txt';
    const maskedSecret = React.useMemo(() => maskRecoveryKeyForDisplay(formattedSecret), [formattedSecret]);

    React.useEffect(() => () => {
        if (props.secret instanceof Uint8Array) props.secret.fill(0);
    }, [props.secret]);

    const handleCopy = React.useCallback(async () => {
        const copied = await writeClipboard(formattedSecret);
        if (!copied) {
            Modal.alert(t('common.error'), copyFailed);
            return;
        }
        copyFeedback.markCopied();
    }, [copyFailed, copyFeedback, formattedSecret, writeClipboard]);

    const handleExport = React.useCallback(async () => {
        const contents = `${formattedSecret}\n`;
        try {
            if (Platform.OS === 'web') {
                downloadWebFile(new Blob([contents], { type: 'text/plain;charset=utf-8' }), fileName, async () => {});
                return;
            }
            const result = await shareNativeDownload({
                name: fileName,
                mimeType: 'text/plain',
                action: 'save',
            }, sink => sink.writeBytes(new TextEncoder().encode(contents)));
            if (result.status === 'shared' || result.status === 'canceled') return;
        } catch {
            // A native provider can reject delivery after opening the picker.
        }
        Modal.alert(t('common.error'), copyFailed);
    }, [copyFailed, fileName, formattedSecret]);

    const finish = React.useCallback(async (kind: 'saved' | 'later') => {
        if (kind === 'saved') await props.onSaved?.();
        else if (await props.onDefer?.() === false) return;
        props.onClose();
    }, [props.onClose, props.onDefer, props.onSaved]);

    const footer = React.useMemo(() => (
        <View style={[styles.footerContent, { gap: theme.space.s8 }]}>
            <RoundButton testID="recovery-key-saved" title={t('settingsApiTokens.reveal.savedIt')} onPress={() => finish('saved')} size="normal" />
            <RoundButton testID="recovery-key-later" display="inverted" title={props.secondaryLabel ?? t('settingsAccount.nativePassword.recoveryKeyLater')} onPress={() => finish('later')} size="normal" />
        </View>
    ), [finish, props.secondaryLabel]);

    const chrome = React.useMemo(() => ({
        kind: 'card' as const,
        title: wording?.title ?? t('settingsAccount.secretKey'),
        testID: 'secret-key-backup-modal',
        closeButtonTestID: 'secret-key-backup-close',
        bodyScroll: 'auto' as const,
        footer,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, maxHeightRatio: 0.85, size: 'dialog' as const },
    }), [footer, wording?.title]);

    useModalCardChrome(props.setChrome, chrome);

    return (
        <View style={styles.body}>
            <Text style={styles.description}>{props.description ?? wording?.description ?? t('settingsAccount.backupDescription')}</Text>

            <View style={styles.keyContainer}>
                <Text style={styles.keyText}>{revealed ? formattedSecret : maskedSecret}</Text>
                <View style={styles.row}>
                    <HappierPressable
                        onPress={() => setRevealed((v) => !v)}
                        accessibilityRole="button"
                        style={styles.revealToggle}
                    >
                        <Icon
                            name={revealed ? 'eye-slash' : 'eye'}
                            size={16}
                            color={theme.colors.text.secondary}
                        />
                        <Text style={styles.link}>
                            {revealed ? t('settingsAccount.tapToHide') : t('settingsAccount.tapToReveal')}
                        </Text>
                    </HappierPressable>
                    {copyFeedback.isCopied() ? (
                        <CopiedPill visible testID="secret-key-backup-copy-feedback" />
                    ) : (
                        <RoundButton testID="recovery-key-copy" display="secondary" title={t('common.copy')} onPress={handleCopy} size="normal" />
                    )}
                </View>
            </View>
            <RoundButton
                testID="recovery-key-download"
                title={Platform.OS === 'web' ? wording?.download ?? t('settingsAccount.nativePassword.recoveryKeyDownload') : t('common.share')}
                display="secondary"
                onPress={handleExport}
                size="normal"
            />
        </View>
    );
}
