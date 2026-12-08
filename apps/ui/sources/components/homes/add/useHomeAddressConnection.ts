import * as React from 'react';

import { useLocalRuntimeActionExecution } from '@/components/approvals/useLocalRuntimeActionExecution';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import {
    connectHomeAtAddress,
    type ConnectHomeAtAddressInput,
    type ConnectHomeAtAddressResult,
} from '@/sync/ops/home/connectHomeAtAddress';

type HomeAddressConnection = Omit<ConnectHomeAtAddressInput, 'displayName'> & Readonly<{ confirmed?: true }>;

/** Address entry in both the Home journey and its prefilled route uses the same Action admission. */
export function useHomeAddressConnection() {
    const { execute, ready, requiresAction, runSignedOutDraft } = useLocalRuntimeActionExecution();
    const connect = React.useCallback(async ({ confirmed, ...input }: HomeAddressConnection): Promise<ConnectHomeAtAddressResult> => {
        if (!requiresAction) return runSignedOutDraft(() => connectHomeAtAddress(input));

        const delivery: { result?: ConnectHomeAtAddressResult } = {};
        const receipt = await execute('homes.connect', { address: input.serverUrl }, {
            confirmed,
            signal: input.signal,
            executorOptions: { homeAddressDelivery: {
                source: input.source,
                confirmInsecureHttp: input.confirmInsecureHttp,
                confirmCanonicalUrl: input.confirmCanonicalUrl,
                onResult: (result) => { delivery.result = result; },
            } },
        });
        if (!receipt.ok && receipt.errorCode === 'invalid_parameters') return { kind: 'invalid_address' };
        if (receipt.ok || receipt.errorCode !== 'home_identity_mismatch') requireActionSuccess(receipt);
        if (!delivery.result) throw new Error('Missing Home address outcome');
        return delivery.result;
    }, [execute, requiresAction, runSignedOutDraft]);
    return { connect, ready };
}
