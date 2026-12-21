import * as React from 'react';

import { useLocalRuntimeActionExecution } from '@/components/approvals/useLocalRuntimeActionExecution';
import { useHomeClientCertificate, type HomeClientCertificateControl } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import {
    connectHomeAtAddress,
    type ConnectHomeAtAddressInput,
    type ConnectHomeAtAddressResult,
} from '@/sync/ops/home/connectHomeAtAddress';

type HomeAddressConnection = Omit<ConnectHomeAtAddressInput, 'displayName'> & Readonly<{ confirmed?: true }>;

/** Address entry in both the Home journey and its prefilled route uses the same Action admission. */
export function useHomeAddressConnection(options?: Readonly<{ manualCertificateAddress: string }>): Readonly<{
    certificate: HomeClientCertificateControl;
    connect: (request: HomeAddressConnection) => Promise<ConnectHomeAtAddressResult>;
    ready: boolean;
}> {
    const { execute, ready: actionReady, requiresAction, runSignedOutDraft } = useLocalRuntimeActionExecution();
    const certificate = useHomeClientCertificate({
        address: options?.manualCertificateAddress ?? '',
        mode: 'connect',
        enabled: options !== undefined,
    });
    const { origin, readCertificateAttempt } = certificate;
    const connect = React.useCallback(async ({ confirmed, ...request }: HomeAddressConnection): Promise<ConnectHomeAtAddressResult> => {
        const selected = origin && origin === resolveHomeClientCertificateOrigin(request.serverUrl)
            ? readCertificateAttempt() : null;
        const input = selected && request.certificateAttempt === undefined
            ? { ...request, certificateAttempt: selected } : request;
        if (!requiresAction) return runSignedOutDraft(() => connectHomeAtAddress(input));

        const delivery: { result?: ConnectHomeAtAddressResult } = {};
        const receipt = await execute('homes.connect', { address: input.serverUrl }, {
            confirmed,
            signal: input.signal,
            executorOptions: { homeAddressDelivery: {
                source: input.source,
                ...(input.certificateAttempt ? { certificateAttempt: input.certificateAttempt } : {}),
                confirmInsecureHttp: input.confirmInsecureHttp,
                confirmCanonicalUrl: input.confirmCanonicalUrl,
                confirmCertificateReuse: input.confirmCertificateReuse,
                chooseCertificateForCanonicalAddress: input.chooseCertificateForCanonicalAddress,
                onResult: (result) => { delivery.result = result; },
            } },
        });
        if (!receipt.ok && receipt.errorCode === 'invalid_parameters') return { kind: 'invalid_address' };
        if (receipt.ok || receipt.errorCode !== 'home_identity_mismatch') requireActionSuccess(receipt);
        if (!delivery.result) throw new Error('Missing Home address outcome');
        return delivery.result;
    }, [execute, origin, readCertificateAttempt, requiresAction, runSignedOutDraft]);
    const ready = actionReady && certificate.phase === 'idle';
    return React.useMemo(() => ({ certificate, connect, ready }), [certificate, connect, ready]);
}
