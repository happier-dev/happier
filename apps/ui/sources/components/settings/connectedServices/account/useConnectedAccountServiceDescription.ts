import * as React from 'react';

import { describeConnectedAccountAuthenticationService } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';

type DescriptionInput = Parameters<typeof describeConnectedAccountAuthenticationService>[0];
type DescriptionResult = Awaited<ReturnType<typeof describeConnectedAccountAuthenticationService>>;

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
    onError?: (error: unknown) => void;
    enabled: boolean;
}>) {
    const { serverId, expectedAccountId, service, selectedMachineId, expectedActiveServer, getSignal,
        assertCurrent, isCurrent, onError, enabled } = input;
    const [{ current, loadError }, setDescription] = React.useState<Readonly<{
        current: Readonly<{ result: DescriptionResult; machineId: string | undefined }> | null;
        loadError?: Readonly<{ cause: unknown }>;
    }>>({ current: null });
    const refresh = React.useCallback(async () => {
        if (!enabled || !service || !serverId || !expectedAccountId || !isCurrent()) return;
        const machineId = selectedMachineId;
        const signal = getSignal();
        const result = await describeConnectedAccountAuthenticationService({
            serverId, expectedAccountId, service, ...(machineId ? { machineId } : {}),
            ...(expectedActiveServer ? { expectedActiveServer } : {}), signal, assertCurrent,
        });
        if (!isCurrent() || signal.aborted) return;
        setDescription({ current: { result, machineId } });
        return result.accountAuthenticationModes.status === 'available' && result.description?.status === 'described'
            ? result.description : undefined;
    }, [assertCurrent, enabled, expectedAccountId, expectedActiveServer, isCurrent, selectedMachineId, serverId, service, getSignal]);
    React.useEffect(() => {
        const signal = getSignal();
        void refresh().catch(cause => {
            if (!isCurrent() || signal.aborted) return;
            if (onError) onError(cause);
            else setDescription(previous => ({ ...previous, loadError: { cause } }));
        });
    }, [getSignal, isCurrent, onError, refresh]);
    return { current, loadError, refresh };
}
