import * as React from 'react';

import { confirmAccountCertificateConnection } from '@/components/account/AccountCertificateConnectReview';
import { confirmAccountSignOutEverywhere } from '@/components/settings/account/AccountSessionSecuritySection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { t } from '@/text';

/**
 * Shows the Account security dialogs with the real controls and no credential changes: Sign out everywhere (with the
 * certificate sentence an Account that signs in with a certificate reads) and the certificate Connect / Replace review.
 */
export default function AccountSignOutEverywhereDevScreen() {
    const serverId = useActiveServerSnapshot().serverId;
    const review = (intent: 'connect' | 'replace') => {
        void confirmAccountCertificateConnection({
            review: { kind: 'account_certificate_identity', intent, displayName: 'Maya Chen' },
            serverId,
        });
    };
    return (
        <ItemList>
            <SectionButtonRow>
                <RoundButton
                    testID="dev-open-account-sign-out-everywhere"
                    title={t('settingsApiTokens.signOutEverywhere.title')}
                    onPress={() => { void confirmAccountSignOutEverywhere(); }}
                />
                <RoundButton
                    testID="dev-open-account-sign-out-everywhere-certificate"
                    display="secondary"
                    title={`${t('settingsApiTokens.signOutEverywhere.title')} · ${t('settingsAccount.deviceSignIns.methods.certificate')}`}
                    onPress={() => { void confirmAccountSignOutEverywhere(undefined, { certificateLinked: true }); }}
                />
                <RoundButton testID="dev-open-certificate-connect" display="secondary" title={t('settingsAccount.connect')} onPress={() => review('connect')} />
                <RoundButton testID="dev-open-certificate-replace" display="secondary" title={t('settingsAccount.replaceCertificate')} onPress={() => review('replace')} />
            </SectionButtonRow>
        </ItemList>
    );
}
