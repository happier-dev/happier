import {
    DaemonLocalServicePreviewSnapshotRequestV1Schema,
    DaemonLocalServicePreviewSnapshotResponseV1Schema,
    type LocalServicePreviewSnapshotV1,
} from '@happier-dev/protocol/local/services/preview/v1';
import { isRpcMethodNotFoundResult, RPC_METHODS } from '@happier-dev/protocol/rpc';

import { readLocalServiceRpcFailure } from '../rpcFailure';

import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

import {
    normalizeLocalServicePreviewSnapshotPayload,
    type LocalServicePreviewSnapshotClientInput,
    type LocalServicePreviewSnapshotClientResult,
} from './api';
import type { LocalServicePreviewSnapshot } from './store';

/** One admitted read supplies the Action DTO and the existing pane projection. */
export type LocalServicePreviewSnapshotRpcResult =
    | Readonly<{ ok: true; protocolSnapshot: LocalServicePreviewSnapshotV1; snapshot: LocalServicePreviewSnapshot }>
    | Extract<LocalServicePreviewSnapshotClientResult, { ok: false }>;

export async function fetchLocalServicePreviewSnapshotViaMachineRpc(
    input: LocalServicePreviewSnapshotClientInput,
): Promise<LocalServicePreviewSnapshotRpcResult> {
    if (input.signal?.aborted) {
        return { ok: false, reason: 'request_failed' };
    }
    try {
        const payload = DaemonLocalServicePreviewSnapshotRequestV1Schema.parse({
            machineId: input.machineId,
        });
        const raw = await machineRpcWithServerScope<unknown, typeof payload>({
            machineId: input.machineId,
            serverId: input.serverId,
            method: RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT,
            accountId: input.accountId,
            payload,
            signal: input.signal,
            readAdmission: createMachineRpcReadAdmission([
                RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT,
                input.machineId,
                input.serverId ?? null,
                input.accountId ?? null,
            ]),
        });
        if (isRpcMethodNotFoundResult(raw)) {
            return { ok: false, reason: 'unavailable', ...readLocalServiceRpcFailure(raw) };
        }
        const failure = readLocalServiceRpcFailure(raw);
        if (failure) return { ok: false, reason: 'request_failed', ...failure };
        const parsed = DaemonLocalServicePreviewSnapshotResponseV1Schema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, reason: 'invalid_response' };
        }
        const snapshot = normalizeLocalServicePreviewSnapshotPayload(parsed.data.snapshot, input.machineId);
        return snapshot ? { ok: true, snapshot, protocolSnapshot: parsed.data.snapshot } : { ok: false, reason: 'invalid_response' };
    } catch (error) {
        return { ok: false, reason: 'request_failed', ...readLocalServiceRpcFailure(error) };
    }
}
