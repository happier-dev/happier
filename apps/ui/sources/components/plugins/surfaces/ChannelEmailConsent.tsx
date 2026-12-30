import * as React from 'react';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';

import { HomeCloudConsentControl } from '@/components/settings/connectedServices/account/HomeCloudConsentControl';
import { useHomeCloudConsent } from '@/components/settings/connectedServices/account/useHomeCloudConsent';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

type Connection = Parameters<NonNullable<PluginUiPresentationHost['renderChannelWake']>>[0];

export function ChannelEmailConsent({ scope, endpoint, registerEmailSave }: Readonly<{
    scope: ServerAccountScope;
    endpoint: NonNullable<Connection['email']>;
    registerEmailSave: Connection['registerEmailSave'];
}>) {
    const { accountId, service: { pluginId, localId } } = endpoint.credentialRef;
    const credentialRef = React.useMemo(() => ({ accountId, service: { pluginId, localId } }), [accountId, localId, pluginId]);
    const cloud = useHomeCloudConsent(scope, credentialRef, 'settings', undefined, endpoint);
    const renew = cloud.renewEmailEndpoint;
    React.useLayoutEffect(() => registerEmailSave?.(async saved => {
        if (sameQualifiedConnectedAccountRef(credentialRef, saved.credentialRef)) {
            const { endpointId, mailbox, receivingAddress } = saved;
            await renew({ endpointId, mailbox, receivingAddress });
        }
    }), [credentialRef, registerEmailSave, renew]);
    const waiting = t('connectedServicesSettings.homeCloudEmailConsentWaiting');
    if (cloud.snapshot?.cloudEmail?.kind === 'unsupported' || (!cloud.snapshot?.cloudEmail
        && cloud.snapshot?.pins !== null && cloud.mode.status !== 'unavailable')) {
        return <Item testID="channels:email-cloud-consent:waiting" title={waiting} mode="info" showChevron={false} />;
    }
    return <HomeCloudConsentControl cloud={cloud} testID="channels:email-cloud-consent"
        approvalTestID="channels:email-cloud-approval"
        subtitle={t('connectedServicesSettings.homeCloudEmailConsentDisclosure', {
            mailbox: endpoint.mailbox, receivingAddress: endpoint.receivingAddress,
        })}
        waiting={cloud.emailAllowed ? undefined : waiting} />;
}
