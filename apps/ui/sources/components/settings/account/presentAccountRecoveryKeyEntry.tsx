import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretKeyEntryForm } from '@/components/account/restore/SecretKeyEntryForm';
import { Modal, type CustomModalInjectedProps, type IModal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

type EnteredAccountRecoveryKey = Readonly<{ secret: Uint8Array; locator?: Uint8Array }>;

type AccountRecoveryKeyEntryHost = Pick<IModal, 'show' | 'hide'>;

type AccountRecoveryKeyEntryModalProps = CustomModalInjectedProps & Readonly<{
    description: string;
    onEntered: (key: EnteredAccountRecoveryKey) => void;
}>;

function AccountRecoveryKeyEntryModal(props: AccountRecoveryKeyEntryModalProps) {
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        title: t('settingsAccount.secretKey'),
        testID: 'account-recovery-key-entry-modal',
        bodyScroll: 'auto' as const,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.9, size: 'dialog' as const },
    }), []));

    return (
        <View style={styles.body}>
            <SecretKeyEntryForm
                description={props.description}
                submitTitle={t('settingsAccount.nativePassword.continue')}
                onSubmit={async ({ secret, locator }) => {
                    // The entry owner zeroes its buffer once this resolves, so the
                    // caller receives its own copy and owns the wipe from here on.
                    props.onEntered({ secret, ...(locator ? { locator } : {}) });
                    return { kind: 'completed' };
                }}
            />
        </View>
    );
}

/**
 * Ask for the existing recovery key on a device that holds no recovery secret:
 * to change an E2EE Account's password, or to turn its encryption back on.
 * Resolves to `null` when the person closes the card without entering one.
 *
 * The key never leaves this process: the caller uses it only through the
 * existing purpose-bound Key Challenge proof and envelope writers.
 */
export function presentAccountRecoveryKeyEntry(
    description: string,
    host: AccountRecoveryKeyEntryHost = Modal,
): Promise<EnteredAccountRecoveryKey | null> {
    return new Promise((resolve) => {
        let settled = false;
        let modalId: string | null = null;
        const settle = (key: EnteredAccountRecoveryKey | null) => {
            if (settled) return;
            settled = true;
            resolve(key);
        };
        modalId = host.show({
            component: AccountRecoveryKeyEntryModal,
            props: {
                description,
                onEntered: ({ secret, locator }: EnteredAccountRecoveryKey) => {
                    settle({ secret: secret.slice(), ...(locator ? { locator: locator.slice() } : {}) });
                    if (modalId !== null) host.hide(modalId);
                },
            },
            closeOnBackdrop: true,
            // Closing the card is an answer too: the person gave no key, and the caller goes on without one.
            onRequestClose: () => settle(null),
            onHostUnmount: () => settle(null),
        });
    });
}

const styles = StyleSheet.create(() => ({
    body: { padding: 16, gap: 12 },
}));
