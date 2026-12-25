import * as React from 'react';
import type { DaemonProviderConnectionMutationRequestV1, DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc/providers';

import { buildProviderConnectionEnableMutation, turnOnWhereLocalAddressCounts } from '@/providers/connection/enableMutation';
import type { useProviderConnectionMutation } from './useProviderConnectionMutation';

type EndpointMutation = Extract<DaemonProviderConnectionMutationRequestV1, { action: 'setEndpointOverride' }>;
export type ProviderEndpointConfigurationPatch = Pick<EndpointMutation,
    'endpointTemplateId' | 'scope' | 'baseUrl' | 'publicHeaders'>;

const EMPTY_ENDPOINTS: DaemonProviderConnectionViewV1['endpoints'] = [];

/** Address and policy edits share the detail's Action approval, refresh and Account lifetime. */
export function useProviderEndpointConfiguration(input: Readonly<{
    connection: Pick<DaemonProviderConnectionViewV1, 'connectionId' | 'revision' | 'endpoints' | 'grants'> | null;
    machineId: string | null;
    mutation: ReturnType<typeof useProviderConnectionMutation>;
    onChange: () => void;
}>) {
    const run = input.mutation.run;
    const patch = React.useCallback(async (change: ProviderEndpointConfigurationPatch): Promise<boolean> => {
        if (!input.connection || change.scope === 'machine' && !input.machineId) return false;
        input.onChange();
        // The person typed this in their own settings: that is their yes. An Ask they set themselves still asks.
        const result = await run({
            action: 'setEndpointOverride',
            connectionId: input.connection.connectionId,
            expectedRevision: input.connection.revision,
            ...(input.machineId ? { machineId: input.machineId } : {}),
            ...change,
        }, `endpoint:${change.scope}:${change.endpointTemplateId}`,
        { presentUserConfirmation: { actionId: 'providers.connections.endpoint.set' } });
        if (result?.status !== 'success') return false;
        if (result.action !== 'setEndpointOverride') return true;
        // Saving an address here is the person's yes: the connection stays on where it was on. The Account's own edit does that itself.
        if (change.scope === 'account') {
            await turnOnWhereLocalAddressCounts({ run, machineId: input.machineId, saved: result.connection,
                previousAddresses: input.connection.endpoints.map(endpoint => endpoint.baseUrl) });
        } else if (input.machineId && input.connection.grants.effectiveState === 'valid' && result.connection.grants.effectiveState !== 'valid') {
            await run(buildProviderConnectionEnableMutation({ connectionId: input.connection.connectionId, enabled: true,
                access: 'machine', machineId: input.machineId }), `machine:${input.machineId}`, { confirmed: true });
        }
        return true;
    }, [input.connection, input.machineId, input.onChange, run]);
    return { endpoints: input.connection?.endpoints ?? EMPTY_ENDPOINTS, patch };
}
