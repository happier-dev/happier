import * as React from 'react';
import type { HomeAdmissionModeV1, HomeGovernanceProjectionV1 } from '@happier-dev/protocol/home/governance';

import { Item } from '@/components/ui/lists/Item';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { Text } from '@/components/ui/text/Text';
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
    autoProvision: boolean;
    projection: HomeGovernanceProjectionV1;
    admission: HomeAdmissionModeV1 | null;
}>) {
    const { autoProvision, projection, admission, serverId } = props;
    if (!readHomeCertificateMethod(projection).known) return null;
    const value = admission === 'closed'
        ? t('homeGovernance.certificate.policiesCreateAccountNobody')
        : autoProvision
            ? t('homeGovernance.certificate.policiesCreateAccountOn')
            : t('homeGovernance.certificate.policiesCreateAccountOff');
    return (
        <Item
            testID="home-policy-certificate-create-account"
            title={t('homeGovernance.certificate.createAccount')}
            subtitle={(
                <SubtitleText>
                    {`${value} `}
                    <HomeCertificateLink
                        testID="home-policy-certificate-create-account.link"
                        label={t('homeGovernance.certificate.changeInCertificateSettings')}
                        href={homeAdministrationCertificateSectionPath(serverId, 'newAccounts')}
                    />
                </SubtitleText>
            )}
            subtitleLines={0}
            showChevron={false}
            showDivider={false}
        />
    );
});

/** The row's own description style, for a description that ends in a link. */
function SubtitleText(props: Readonly<{ children: React.ReactNode }>) {
    return <Text style={useItemSubtitleTextStyle()}>{props.children}</Text>;
}
