import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { applySupporterCode } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';

import { supporterCodeApplyError } from './supporterCodeApplyCopy';

/**
 * Paste a supporter code bought elsewhere (self-hosted web and desktop): one field, Cancel and
 * Apply. Applying stores the code on this server and re-reads the plan, so the page behind it turns
 * into the person's pass; it never opens the purchase sheet.
 */
export function PasteSupporterCodeModal(props: CustomModalInjectedProps) {
    const { onClose } = props;
    const [code, setCode] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    const apply = React.useCallback(async () => {
        setBusy(true);
        setError(null);
        const result = await applySupporterCode(code);
        setBusy(false);
        const message = supporterCodeApplyError(result);
        if (message) setError(message);
        else onClose();
    }, [code, onClose]);

    const chrome = React.useMemo(() => ({
        kind: 'card' as const,
        title: t('planSurface.pasteCode'),
        testID: 'paste-supporter-code-modal',
        dimensions: { width: 440, size: 'dialog' as const },
        footer: (
            <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'paste-supporter-code-cancel', disabled: busy }}>
                <RoundButton
                    testID="paste-supporter-code-apply"
                    size="normal"
                    title={t('planSurface.applyCode')}
                    loading={busy}
                    disabled={!code.trim() || busy}
                    onPress={() => void apply()}
                />
            </ModalCardFooterActions>
        ),
    }), [apply, busy, code, onClose]);
    useModalCardChrome(props.setChrome, chrome);

    return (
        <View style={styles.body}>
            <FieldTextInput
                testID="paste-supporter-code-input"
                value={code}
                onChangeText={(value) => { setCode(value); setError(null); }}
                onSubmitEditing={code.trim() && !busy ? () => void apply() : undefined}
                accessibilityLabel={t('planSurface.pasteCode')}
                error={error}
                autoCapitalize="none"
                autoFocus
                monospace
                editable={!busy}
                returnKeyType="done"
            />
        </View>
    );
}

export function showPasteSupporterCodeModal(): void {
    Modal.show({ component: PasteSupporterCodeModal, chrome: { kind: 'card', title: t('planSurface.pasteCode') } });
}

const styles = StyleSheet.create((theme) => ({
    body: {
        paddingVertical: theme.space.s8,
    },
}));
