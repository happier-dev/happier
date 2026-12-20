import * as React from 'react';
import type { HomeAdmissionModeV1, HomeGovernanceProjectionV1 } from '@happier-dev/protocol/home/governance';
import { HOME_CERTIFICATE_SETTING_KEYS } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';

import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import type { HomeSettingsRead } from '@/hooks/home/useHomeSettings';
import { t } from '@/text';

import { homeAdministrationCertificateSectionPath } from '../../governance/homeAdministrationRoutes';
import { readHomeCertificateMethod } from './homeCertificateSettings';
import { HomeCertificateLink } from './HomeCertificateSections';

/**
 * "Create an account at first sign-in" as Policies shows it (Plan 2 U1 HC4, lab `hc1` Policies): its value beside Who
 * can join, and the way to Certificate → New accounts, the only place that edits it. `admission` is the Who can join
 * Policies is showing now, so a staged "Nobody" already reads as off. Nothing shows for a Home without certificates.
 */
export const HomeCertificateAccountCreationRow = React.memo(function HomeCertificateAccountCreationRow(props: Readonly<{
    serverId: string;
    home: HomeSettingsRead;
    projection: HomeGovernanceProjectionV1;
    admission: HomeAdmissionModeV1 | null;
}>) {
    const { home, projection, admission, serverId } = props;
    const autoProvision = home.settings?.entries.find((entry) => entry.key === HOME_CERTIFICATE_SETTING_KEYS.autoProvision);
    if (!autoProvision || !readHomeCertificateMethod(projection).known) return null;
    const value = admission === 'closed'
        ? t('homeGovernance.certificate.policiesCreateAccountNobody')
        : autoProvision.value === true
            ? t('homeGovernance.certificate.policiesCreateAccountOn')
            : t('homeGovernance.certificate.policiesCreateAccountOff');
    return (
        <Item
            testID="home-policy-certificate-create-account"
            title={t('homeGovernance.certificate.createAccount')}
            subtitle={(
                <Text>
                    {`${value} `}
                    <HomeCertificateLink
                        testID="home-policy-certificate-create-account.link"
                        label={t('homeGovernance.certificate.changeInCertificateSettings')}
                        href={homeAdministrationCertificateSectionPath(serverId, 'newAccounts')}
                    />
                </Text>
            )}
            subtitleLines={0}
            showChevron={false}
            showDivider={false}
        />
    );
});
