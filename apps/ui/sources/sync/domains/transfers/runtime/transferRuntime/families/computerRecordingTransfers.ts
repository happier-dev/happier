import type { ComputerRecordingCapturePreparedV1 } from '@happier-dev/protocol/computer/recording';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { userRequestLeaseOwner } from '@/sync/runtime/connectivity/userRequestLease';

import { createBufferedTransferDestination } from '../carriers/createBufferedTransferDestination';
import { downloadBulkPayloadViaDirectExportToDestination } from '../plumbing/directTransferExportDownload';
import { resolveMachineCarrierRoute } from '../plumbing/machineCarrierHttpLease';

export async function downloadComputerRecording(params: Readonly<{
    machineId: string;
    accountLifetime: ServerAccountScopeLifetime;
    capture: ComputerRecordingCapturePreparedV1;
    maxBytes: number;
    signal: AbortSignal;
}>) {
    const { accountLifetime, capture, machineId, signal } = params;
    const { serverId, accountId } = accountLifetime.scope;
    const release = userRequestLeaseOwner.acquire();
    try {
        if (capture.prepared.sizeBytes > params.maxBytes) {
            return { ok: false, errorCode: 'attachment_too_large', error: 'attachment_too_large' } as const;
        }
        const route = await resolveMachineCarrierRoute(machineId, serverId);
        if (route.kind === 'unavailable') return { ok: false, errorCode: route.errorCode, error: route.error } as const;
        const bytes = createBufferedTransferDestination(params.maxBytes);
        const received = await downloadBulkPayloadViaDirectExportToDestination({
            machineId, serverId, accountId, signal, destination: bytes.destination,
            preparedExport: capture.prepared, releasePreparedExport: true,
            acquirePreparedCarrier: ({ operationId }) => route.acquire({ operationId, signal, accountLifetime }),
        });
        if (!received.ok) return received;
        signal.throwIfAborted();
        return { ok: true, source: {
            kind: 'memory', bytes: bytes.toBytes(), name: received.name, mimeType: capture.mimeType,
        } } as const;
    } finally { release(); }
}
