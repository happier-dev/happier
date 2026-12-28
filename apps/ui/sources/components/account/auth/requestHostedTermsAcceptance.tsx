import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { HostedTermsConsent } from './HostedTermsConsent';

function TermsAcceptanceModal(props: CustomModalInjectedProps & Readonly<{ onDecision: (accepted: boolean) => void; consentLabel?: string }>) {
    const [checked, setChecked] = React.useState(false);
    const [showRequired, setShowRequired] = React.useState(false);
    const finish = (accepted: boolean) => { props.onDecision(accepted); props.onClose(); };
    const footer = <View style={styles.footer}>
        <RoundButton testID="hosted-terms-continue" size="normal" title={t('common.continue')}
            onPress={() => checked ? finish(true) : setShowRequired(true)} />
        <RoundButton testID="hosted-terms-cancel" size="normal" display="inverted" title={t('common.cancel')}
            onPress={() => finish(false)} />
    </View>;
    useModalCardChrome(props.setChrome, {
        kind: 'card', title: t('settings.termsOfService'), testID: 'hosted-terms-modal',
        bodyScroll: 'auto', footer,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, maxHeightRatio: 0.85, size: 'dialog' },
    });
    return <View style={styles.body}>
        <HostedTermsConsent testID="hosted-terms-accept" checked={checked}
            onChange={(value) => { setChecked(value); setShowRequired(false); }} showRequired={showRequired}
            consentLabel={props.consentLabel} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    body: { padding: theme.space.s16 },
    footer: { gap: theme.space.s8 },
}));

/** Resolve only after a deliberate click; dismissal and aborted journeys decline. */
export function requestHostedTermsAcceptance(signal?: AbortSignal, consentLabel?: string): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        let settled = false;
        let modalId = '';
        const settle = (accepted: boolean) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            resolve(accepted);
        };
        const onAbort = () => { if (modalId) Modal.hide(modalId); settle(false); };
        signal?.addEventListener('abort', onAbort, { once: true });
        modalId = Modal.show({
            component: TermsAcceptanceModal,
            props: { onDecision: settle, consentLabel },
            onRequestClose: () => settle(false),
            onHostUnmount: () => settle(false),
        });
        if (!modalId) settle(false);
        else if (signal?.aborted) onAbort();
    });
}
