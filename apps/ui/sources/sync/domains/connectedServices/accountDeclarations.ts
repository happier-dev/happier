import { hostedBrokerPluginDeclarations } from '@happier-dev/protocol/broker/hostedBrokerPluginDeclarations.generated';
import type { PluginConnectedAccountDescriptorContributionV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { ConnectedAccountSourceCustodyV1 } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';

export type AccountConnectedServiceDeclaration = Readonly<{
    service: Readonly<{ pluginId: string; localId: string }>;
    descriptor: PluginConnectedAccountDescriptorContributionV2;
    occurrenceId: string;
    sourceCustody: ConnectedAccountSourceCustodyV1;
    hostedBrokerManualModeIds?: readonly string[];
}>;

const hostedPlugins: Readonly<Record<string, Readonly<{
    actions: Readonly<Record<string, Readonly<{ authenticationModeIds: Readonly<Record<string, readonly string[]>> }>>>;
    operatorApp?: string;
}>>> = hostedBrokerPluginDeclarations;

/** Metadata from the same current Account selection that admits its executable. */
export function readUiAccountConnectedServiceDeclarations(accountLifetime: ActiveServerAccountScopeLifetime): readonly AccountConnectedServiceDeclaration[] {
    if (!accountLifetime.isCurrent()) return [];
    return readPluginAccountAvailability(accountLifetime.scope).readCurrentAccountExecutionDeclarations().flatMap(selected => {
        const pluginId = selected.manifest.id;
        const hosted = selected.sourceCustody.kind === 'bundled_first_party' && Object.hasOwn(hostedPlugins, pluginId)
            ? hostedPlugins[pluginId] : undefined;
        const actions = hosted?.operatorApp === undefined ? Object.values(hosted?.actions ?? {}) : [];
        return (selected.manifest.contributes.connectedAccountDescriptors ?? []).map(descriptor => ({
            service: { pluginId, localId: descriptor.id }, descriptor,
            occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody,
            hostedBrokerManualModeIds: descriptor.authentication.modes.filter(mode => mode.kind === 'manual'
                && actions.some(({ authenticationModeIds }) => Object.hasOwn(authenticationModeIds, descriptor.id)
                    && authenticationModeIds[descriptor.id]?.includes(mode.id))).map(mode => mode.id),
        }));
    });
}
