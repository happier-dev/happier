import type { ComputerRecordingCapturePreparedV1 } from '@happier-dev/protocol/computer/recording';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { userRequestLeaseOwner } from '@/sync/runtime/connectivity/userRequestLease';

import { createBufferedTransferDestination } from '../carriers/createBufferedTransferDestination';
import type { BulkTransferFileDestination } from '../plumbing/bulkTransferFileDestination';
import { downloadBulkPayloadViaDirectExportToDestination, releasePreparedDirectTransferExport } from '../plumbing/directTransferExportDownload';
import { resolveMachineCarrierRoute } from '../plumbing/machineCarrierHttpLease';

type ComputerRecordingTransfer = Readonly<{
    machineId: string;
    accountLifetime: ServerAccountScopeLifetime;
    capture: ComputerRecordingCapturePreparedV1;
    signal: AbortSignal;
}>;

function releaseRecordingExport({ machineId, accountLifetime, capture }: ComputerRecordingTransfer): Promise<void> {
    return releasePreparedDirectTransferExport({
        machineId, ...accountLifetime.scope, transferId: capture.prepared.transferId,
    });
}

export async function downloadComputerRecordingToDestination(params: ComputerRecordingTransfer & Readonly<{
    destination: BulkTransferFileDestination;
}>) {
    const { accountLifetime, capture, machineId, signal, destination } = params;
    const { serverId, accountId } = accountLifetime.scope;
    const release = userRequestLeaseOwner.acquire();
    try {
        const route = await resolveMachineCarrierRoute(machineId, serverId);
        if (route.kind === 'unavailable') {
            await releaseRecordingExport(params);
            return { ok: false, errorCode: route.errorCode, error: route.error } as const;
        }
        return await downloadBulkPayloadViaDirectExportToDestination({
            machineId, serverId, accountId, signal, destination,
            preparedExport: capture.prepared, releasePreparedExport: true,
            acquirePreparedCarrier: ({ operationId }) => route.acquire({ operationId, signal, accountLifetime }),
        });
    } finally { release(); }
}

export async function downloadComputerRecording(params: ComputerRecordingTransfer & Readonly<{ maxBytes: number }>) {
    const { capture, signal, maxBytes } = params;
    if (capture.prepared.sizeBytes > maxBytes) {
        await releaseRecordingExport(params);
        return { ok: false, errorCode: 'attachment_too_large', error: 'attachment_too_large' } as const;
    }
    const bytes = createBufferedTransferDestination(maxBytes);
    const received = await downloadComputerRecordingToDestination({ ...params, destination: bytes.destination });
    if (!received.ok) return received;
    signal.throwIfAborted();
    return { ok: true, source: {
        kind: 'memory', bytes: bytes.toBytes(), name: received.name, mimeType: capture.mimeType,
    } } as const;
}
