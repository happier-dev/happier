import * as React from 'react';
import { isConnectedServiceAccountUsageReadsEnabled, resolveConnectedServiceAccountUsageReads } from '@happier-dev/agents';
import type { ConnectedServiceId } from '@happier-dev/protocol';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSetting, useSettingMutable } from '@/sync/store/hooks';
import { t } from '@/text';

import { presentConnectedServiceAccountStatusConsent } from './presentConnectedServiceAccountStatusConsent';

/**
 * The one "Read account usage" switch of a connected service whose quota/usage Happier reads,
 * rendered from the service's declaration: its default when unset, and whether turning it on asks
 * in the confirm dialog first. Renders nothing for a service without a declaration.
 */
export const ConnectedServiceAccountStatusSettings = React.memo(function ConnectedServiceAccountStatusSettings(props: Readonly<{
    serviceId: ConnectedServiceId;
}>) {
    const declaration = resolveConnectedServiceAccountUsageReads(props.serviceId);
    const [byServiceId, setByServiceId] = useSettingMutable('connectedServicesAccountUsageReadsByServiceIdV1');
    const legacyByAgentId = useSetting('connectedServicesAccountStatusByAgentIdV1');
    const enabled = isConnectedServiceAccountUsageReadsEnabled({
        serviceId: props.serviceId,
        settings: { byServiceId, legacyByAgentId },
    });
    const onValueChange = React.useCallback(async (value: boolean) => {
        if (value && declaration?.confirmBeforeEnabling && !(await presentConnectedServiceAccountStatusConsent([props.serviceId]))) return;
        setByServiceId({ ...byServiceId, [props.serviceId]: value });
    }, [byServiceId, declaration?.confirmBeforeEnabling, props.serviceId, setByServiceId]);

    if (!declaration) return null;
    const testID = `settings-connected-service-usage-reads:${props.serviceId}`;
    return (
        <ItemGroup title={t('connectedServices.accountStatusConsent.sectionTitle')}>
            <Item
                testID={testID}
                title={t('connectedServices.accountStatusConsent.toggleTitle')}
                subtitle={declaration.confirmBeforeEnabling && declaration.consentNoticeKind !== 'native_cli_token'
                    ? t('connectedServices.accountStatusConsent.toggleSubtitle')
                    : t('connectedServices.accountStatusConsent.toggleSubtitleDefaultOn')}
                subtitleLines={0}
                showChevron={false}
                onPress={() => void onValueChange(!enabled)}
                rightElement={<Switch testID={`${testID}:switch`} value={enabled} onValueChange={onValueChange} />}
            />
        </ItemGroup>
    );
});
