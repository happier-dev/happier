import * as React from 'react';

import { describeConnectedAccountAuthenticationService } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readConnectedServiceSettingsErrorCode } from '../connectedServiceSettingsErrors';

type DescriptionInput = Parameters<typeof describeConnectedAccountAuthenticationService>[0];
type DescriptionResult = Awaited<ReturnType<typeof describeConnectedAccountAuthenticationService>>;
type DescriptionState = Readonly<{
    current: Readonly<{ result: DescriptionResult; machineId: string | undefined }> | null;
    loadError?: Readonly<{ cause: unknown }>;
}>;

function isEndpointOfflineDescriptionRead(state: DescriptionState): boolean {
    if (state.loadError) {
        return readConnectedServiceSettingsErrorCode(state.loadError.cause) === 'endpoint_offline';
    }
    const result = state.current?.result;
    return result?.description?.status === 'unavailable' && result.description.code === 'endpoint_offline'
        || result?.accountAuthenticationModes.status === 'unavailable'
            && result.accountAuthenticationModes.code === 'endpoint_offline';
}

/** Retains the Account declaration facts independently of a native Machine selection. */
export function useConnectedAccountServiceDescription(input: Readonly<{
    serverId: string;
    expectedAccountId: string | null;
    service: DescriptionInput['service'] | null;
    selectedMachineId?: string;
    expectedActiveServer?: DescriptionInput['expectedActiveServer'];
    getSignal: () => AbortSignal;
    assertCurrent: () => void;
    isCurrent: () => boolean;
    enabled: boolean;
}>) {
    const { serverId, expectedAccountId, service, selectedMachineId, expectedActiveServer, getSignal,
        assertCurrent, isCurrent, enabled } = input;
    const [description, setDescription] = React.useState<DescriptionState>({ current: null });
    const { current, loadError } = description;
    const descriptionRef = React.useRef(description);
    descriptionRef.current = description;
    const refresh = React.useCallback(async () => {
        if (!enabled || !service || !serverId || !expectedAccountId || !isCurrent()) return;
        const machineId = selectedMachineId;
        const signal = getSignal();
        try {
            const result = await describeConnectedAccountAuthenticationService({
                serverId, expectedAccountId, service, ...(machineId ? { machineId } : {}),
                ...(expectedActiveServer ? { expectedActiveServer } : {}), signal, assertCurrent,
            });
            if (!isCurrent() || signal.aborted) return;
            setDescription({ current: { result, machineId } });
            return result.accountAuthenticationModes.status === 'available' && result.description?.status === 'described'
                ? result.description : undefined;
        } catch (cause) {
            if (isCurrent() && !signal.aborted) {
                setDescription(previous => ({ ...previous, loadError: { cause } }));
            }
            throw cause;
        }
    }, [assertCurrent, enabled, expectedAccountId, expectedActiveServer, isCurrent, selectedMachineId, serverId, service, getSignal]);
    React.useEffect(() => {
        void refresh().catch(() => {});
    }, [refresh]);
    const retriesAfterReconnect = React.useCallback(() => (
        isEndpointOfflineDescriptionRead(descriptionRef.current)
    ), []);
    React.useEffect(() => {
        if (!enabled || !serverId || !service || !expectedAccountId) return;
        return subscribeHomeAccountChange(event => {
            if (event.source !== 'connected' || !retriesAfterReconnect()) return;
            void refresh().catch(() => {});
        }, {
            serverIds: [serverId],
            reconnect: { readNotCurrent: retriesAfterReconnect },
        });
    }, [enabled, expectedAccountId, refresh, retriesAfterReconnect, serverId, service]);
    return { current, loadError, refresh };
}
