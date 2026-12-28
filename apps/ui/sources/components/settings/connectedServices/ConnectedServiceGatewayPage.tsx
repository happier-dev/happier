import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { QualifiedConnectedAccountPurposeBindingGroupTargetV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';

import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ProviderConnectionAuthoringScreen } from '@/components/settings/providers/ProviderConnectionAuthoringScreen';
import { ProviderConnectionDetailScreen } from '@/components/settings/providers/ProviderConnectionDetailScreen';
import { presentProviderGatewayFamilyFacts } from '@/providers/connection/gatewayConfiguration';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ProviderGatewaySections } from '@/components/settings/providers/gateway/ProviderGatewaySections';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { presentConnectSheet } from './setup/ConnectedServiceSetupModal';
import { buildConnectedServicesGatewayRoute } from './collection/connectedServicesCollectionRoutes';

type GatewaySlot = Readonly<{ purpose: string; target: QualifiedConnectedAccountPurposeBindingGroupTargetV1 }>;
type GatewayPageProps = Readonly<{
    contributionKey?: string;
    connectionId?: string;
    slot?: GatewaySlot;
    displayName?: string;
    onCreated?: (connectionId: string) => void;
    onDiscard?: () => void;
}>;

/** Navigation adapter only: Providers and Connected services consume the same live bodies/writers. */
export function ConnectedServiceGatewayPage(props: GatewayPageProps = {}) {
    const router = useRouter();
    const localize = useProjectedPluginLocalizedTextResolver();
    const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    const first = (name: string) => {
        const value = params[name];
        return (Array.isArray(value) ? value[0] : value)?.trim();
    };
    const rawConnectionId = props.connectionId ?? first('connectionId');
    const connectionId = ProviderConnectionIdSchema.safeParse(rawConnectionId);
    if (rawConnectionId) return connectionId.success ? <ProviderConnectionDetailScreen
        key={connectionId.data} connectionId={connectionId.data}
        onDeleted={() => router.replace('/(app)/settings/connected-services')}
        onDuplicated={(id, serverId) => router.replace(buildConnectedServicesGatewayRoute({ connectionId: id, serverId: serverId ?? undefined }) as never)}
    /> : <SurfaceStateCard replacesContent testID="connected-service-gateway-unavailable" kind="unavailable" title={t('common.unavailable')} />;
    const contributionKey = props.contributionKey ?? first('contributionKey');
    const contributionIdentity = parseQualifiedPluginContributionKey(contributionKey);
    if (!contributionKey || !contributionIdentity) {
        return <SurfaceStateCard replacesContent testID="connected-service-gateway-unavailable" kind="unavailable" title={t('common.unavailable')} />;
    }
    const { slot } = props;
    return <ProviderConnectionAuthoringScreen
        key={JSON.stringify([contributionKey, slot])}
        contributionKey={contributionKey}
        displayName={props.displayName ?? t('settingsProvidersCollection.gateway.mainGatewayName')}
        managedDeployment={{ kind: 'managedLocal', purposeBindingDefaults: slot ? { [slot.purpose]: slot.target } : {} }}
        onCreated={(id, serverId) => {
            if (props.onCreated) props.onCreated(id);
            else router.replace(buildConnectedServicesGatewayRoute({ connectionId: id, serverId: serverId ?? undefined }) as never);
        }}
        onDiscard={props.onDiscard ?? (() => router.replace(slot
            ? buildConnectedAccountSettingsRoute(slot.target.service, { kind: 'group', groupId: slot.target.groupId }) ?? '/(app)/settings/connected-services'
            : '/(app)/settings/connected-services'))}
        renderManagedDeployment={({ binding, deployment, families, modelRoles, machines, onChange, onPreselect, disabled }) => <ProviderGatewaySections
            accountBinding={binding}
            localizedTextPluginId={contributionIdentity.pluginId}
            declarations={families} slots={deployment.purposeBindingDefaults}
            familyFacts={presentProviderGatewayFamilyFacts({ contributionKey, purposes: families, localize })}
            onChangeSlot={(slotPurpose, target) => {
                const slots = { ...deployment.purposeBindingDefaults };
                if (target) slots[slotPurpose] = target; else delete slots[slotPurpose];
                onChange({ ...deployment, purposeBindingDefaults: slots });
            }}
            onPreselectSlot={(slotPurpose, target) => {
                if (target) onPreselect({ ...deployment, purposeBindingDefaults: { ...deployment.purposeBindingDefaults, [slotPurpose]: target } });
            }}
            onConnectService={(serviceKey) => {
                const service = parseQualifiedPluginContributionKey(serviceKey) ?? undefined;
                fireAndForget(presentConnectSheet({ scope: binding?.scope ?? null, service, intent: 'link' }), { tag: 'ConnectedServiceGatewayPage.connect' });
            }}
            placement={deployment.gatewayPlacement ?? undefined}
            machines={machines.map(row => ({ machineId: row.target.machineId, displayName: row.displayName, online: row.online }))}
            reachability="not_checked"
            onChangePlacement={gatewayPlacement => onChange({ ...deployment, gatewayPlacement })}
            helperModels={deployment.roleModels ?? undefined} modelRoles={modelRoles} models={null}
            onChangeHelperModels={roleModels => onChange({ ...deployment, roleModels })}
            disabled={disabled} nameRow={null} pickerRows={null}
        />}
    />;
}
