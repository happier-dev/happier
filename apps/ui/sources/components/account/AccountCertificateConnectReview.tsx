import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { CertificateCard } from '@/components/homes/certificate/CertificateCard';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useProfile } from '@/sync/store/hooks';
import type { AccountCertificateIdentityReview } from '@/sync/ops/actions/accountCertificateIdentityPort';
import { t } from '@/text';

const TESTID = 'settings-account-certificate-review';
const ACCOUNT_NAME_KEYS = ['name', 'username'] as const;
const selectAccountName = (profile: Parameters<typeof formatAccountDisplayName>[0]) => formatAccountDisplayName(profile);

type ReviewProps = Readonly<{
    review: AccountCertificateIdentityReview;
    serverId: string | null;
    onAnswer: (confirmed: boolean) => void;
}>;

/**
 * Connect or Replace a certificate, reviewed before it is linked (Plan 2 AS1–AS2, lab certificate-sign-in-1217 `as1`
 * "Who it says you are"): a titled sheet with the certificate the device offered and what it connects to. It draws only
 * what the Action's review carries; the Action presenter decides when it is asked and what the answer does.
 */
export function confirmAccountCertificateConnection(input: Readonly<{
    review: AccountCertificateIdentityReview;
    serverId: string | null;
    signal?: AbortSignal;
}>): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const settle = (confirmed: boolean) => {
            if (settled) return;
            settled = true;
            input.signal?.removeEventListener('abort', onAbort);
            resolve(confirmed);
        };
        const onAbort = () => {
            Modal.hide(id);
            settle(false);
        };
        const replace = input.review.intent === 'replace';
        const id = Modal.show({
            component: AccountCertificateConnectReview,
            props: { review: input.review, serverId: input.serverId, onAnswer: settle } satisfies ReviewProps,
            onRequestClose: () => settle(false),
            onHostUnmount: () => settle(false),
            // A stray click outside never answers a consent; Close, Escape and the decisions do.
            closeOnBackdrop: false,
            chrome: {
                kind: 'card',
                header: 'question',
                title: t(replace ? 'settingsAccount.certificateReviewReplaceTitle' : 'settingsAccount.certificateReviewConnectTitle'),
                // The Action confirmation card's own id: hosts and tests answer every Action review the same way.
                testID: 'actions.confirmation-review.modal',
                phonePresentation: 'sheet',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, maxHeightRatio: 0.9, size: 'dialog' },
            },
        });
        if (input.signal?.aborted) onAbort();
        else input.signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function AccountCertificateConnectReview(props: ReviewProps & CustomModalInjectedProps) {
    const { review, onAnswer, onClose, setChrome } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    useServerProfilesGeneration();
    const homeName = useHomeDisplayLabel(props.serverId ? getServerProfileById(props.serverId) : null);
    const replace = review.intent === 'replace';
    const name = review.displayName?.trim() || null;

    const answer = React.useCallback((confirmed: boolean) => {
        onAnswer(confirmed);
        onClose();
    }, [onAnswer, onClose]);

    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            subtitle: t(replace ? 'settingsAccount.certificateReviewReplaceSubtitle' : 'settingsAccount.certificateReviewConnectSubtitle', { home: homeName }),
            footer: (
                <ModalCardFooterActions cancel={{ onPress: () => answer(false), testID: `${TESTID}.cancel` }}>
                    <RoundButton
                        testID={`${TESTID}.confirm`}
                        size="normal"
                        title={replace ? t('settingsAccount.replaceCertificate') : t('settingsAccount.connect')}
                        onPress={() => answer(true)}
                    />
                </ModalCardFooterActions>
            ),
        });
    }, [answer, homeName, replace, setChrome]);

    const accountName = useProfile(selectAccountName, ACCOUNT_NAME_KEYS);
    // The card is who the certificate says you are; the fact beside it is where it connects.
    const facts = React.useMemo(() => [{
        label: t('settingsAccount.certificateReviewConnectsTo'),
        value: accountName
            ? t('settingsAccount.certificateReviewYourAccountNamed', { name: accountName })
            : t('settingsAccount.certificateReviewYourAccount'),
    }], [accountName]);

    return (
        <View style={styles.body} testID={TESTID}>
            <CertificateCard label={name ?? t('homesJourneys.certificate.unnamed')} testID={`${TESTID}.card`} />
            <HappierMetadata entries={facts} theme={pluginTheme} testID={`${TESTID}.facts`} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Card chrome pads only its header and footer; the body stands on the title's edge.
    body: {
        paddingHorizontal: theme.space.s16,
        gap: theme.space.s16,
    },
}));
