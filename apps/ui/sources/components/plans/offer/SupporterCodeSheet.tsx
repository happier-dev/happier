import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { applySupporterCode, type SupporterCodeApplyResult } from '@/sync/domains/purchases/purchaseFlow';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { showSupporterThanks } from './SupporterThanks';

/** What a code that did not settle means, in words the person can act on. Shared with the offer sheet. */
export function supporterCodeErrorMessage(result: Exclude<SupporterCodeApplyResult, 'applied'>): string {
    switch (result) {
        case 'invalid': return t('planSurface.codeInvalid');
        case 'not_found': return t('planSurface.codeNotFound');
        case 'conflict': return t('planSurface.codeConflict');
        case 'failed': return t('planSurface.checkFailed');
    }
}

/**
 * Paste a supporter code (Already a supporter, web and desktop): one field, Cancel and Apply. Its
 * own small dialog and never the purchase sheet, so someone who already paid is not shown prices.
 * A code that settles closes into the thank-you with the pass it earned.
 */
export function SupporterCodeSheet(props: Pick<CustomModalInjectedProps, 'onClose'> & Partial<Pick<CustomModalInjectedProps, 'setChrome'>> & Readonly<{ profileName: string | null }>) {
    const { theme } = useUnistyles();
    const [code, setCode] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const,
        title: t('planSurface.pasteCode'),
        testID: 'supporter-code-sheet',
        dimensions: { width: 460, maxHeightRatio: 0.9, size: 'dialog' as const },
    }), []);
    useModalCardChrome(props.setChrome, chrome);
    const { onClose, profileName } = props;

    const apply = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        const result = await applySupporterCode(code);
        setBusy(false);
        if (result !== 'applied') {
            setError(supporterCodeErrorMessage(result));
            return;
        }
        onClose();
        showSupporterThanks({ editionLabel: t('planSurface.passSupporterEdition'), profileName });
    }, [code, onClose, profileName]);

    return (
        <View style={styles.body}>
            <TextInput
                testID="supporter-code-input"
                value={code}
                onChangeText={setCode}
                placeholder={t('planSurface.pasteCode')}
                accessibilityLabel={t('planSurface.pasteCode')}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                onSubmitEditing={() => void apply()}
                style={[styles.input, { borderColor: error ? theme.colors.state.danger.foreground : theme.colors.border.default }]}
            />
            {error ? <Text style={styles.error} accessibilityRole="alert" testID="supporter-code-error">{error}</Text> : null}
            <View style={styles.actions}>
                <RoundButton size="normal" display="outline" title={t('common.cancel')} onPress={onClose} testID="supporter-code-cancel" />
                <RoundButton size="normal" title={t('planSurface.applyCode')} loading={busy} disabled={!code.trim()} onPress={() => void apply()} testID="supporter-code-apply" />
            </View>
        </View>
    );
}

export function showSupporterCodeSheet(): void {
    Modal.show({ component: SupporterCodeSheet, props: { profileName: storage.getState().profile.firstName ?? null } });
}

const styles = StyleSheet.create((theme) => ({
    body: {
        gap: 14,
        paddingHorizontal: 16,
        paddingVertical: 16,
    },
    input: {
        ...Typography.mono(),
        fontSize: 14,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        color: theme.colors.text.primary,
    },
    error: {
        ...Typography.default(),
        fontSize: 13,
        color: theme.colors.state.danger.foreground,
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        gap: 10,
    },
}));
