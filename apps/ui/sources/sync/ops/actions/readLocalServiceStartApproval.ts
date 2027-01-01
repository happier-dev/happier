import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import {
    DaemonLocalServiceLauncherSnapshotResponseV1Schema,
    type DaemonLocalServiceLauncherSnapshotRequestV1,
    type DaemonLocalServiceLauncherStartRequestV1,
} from '@happier-dev/protocol/local/services/launcher/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

export async function readLocalServiceStartApproval(
    account: LazyActionAccountContext,
    request: DaemonLocalServiceLauncherStartRequestV1,
    surface: NonNullable<ActionExecutorContext['surface']>,
    signal?: AbortSignal,
) {
    return (await readLauncherSnapshot(account, {
        machineId: request.machineId, startReview: { request, surface },
    }, signal))?.startReview;
}

export async function readLocalServiceDatabaseFindingMembers(
    account: LazyActionAccountContext,
    request: DaemonLocalServiceLauncherStartRequestV1,
    signal?: AbortSignal,
) {
    const { workspace } = request;
    if (!workspace) return;
    const response = await readLauncherSnapshot(account, {
        machineId: request.machineId, projection: 'database_finding_sources',
        workspaceRoot: workspace.rootPath, workspaceRef: { id: workspace.workspaceId, serverId: workspace.serverId },
    }, signal);
    const target = response?.snapshot.targets.find(target => target.id === request.targetId
        && target.machineId === request.machineId && target.workspace?.workspaceId === workspace.workspaceId);
    return target ? target.databaseFindingMembers ?? [] : undefined;
}

export async function readLauncherSnapshot(
    account: LazyActionAccountContext,
    payload: DaemonLocalServiceLauncherSnapshotRequestV1,
    signal?: AbortSignal,
) {
    account.assertCurrent();
    const raw = await withActionAccountRequestSignal(account, signal, async ownedSignal => readMachineActionRpcResult(
        await machineRpcWithServerScope({
            serverId: account.serverId, accountId: account.accountId, machineId: payload.machineId,
            method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
            payload,
            signal: ownedSignal,
        }),
    ));
    account.assertCurrent();
    const response = DaemonLocalServiceLauncherSnapshotResponseV1Schema.safeParse(raw);
    return response.success ? response.data : undefined;
}
