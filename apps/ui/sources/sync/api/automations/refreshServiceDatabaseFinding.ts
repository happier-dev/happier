import { LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { databaseFindingEventSourceInstanceId, type ServiceDatabaseFindingSourceChange } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { randomUUID } from '@/platform/randomUUID';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeOriginalAccountMachineAction, readOriginalAccountActionMachine } from '../externalActionAccountTransport';
import { createUiProjectAccountRowsClient } from '../projects/projectAccountRowsClient';
import { readRunningServiceDatabaseFinding } from './readRunningServiceDatabaseFinding';
import { readServiceDatabaseFindingStart, serviceDatabaseFindingSourceIds } from './readServiceDatabaseFindingStart';

export async function refreshServiceDatabaseFinding(
    account: LazyActionAccountContext,
    sources: readonly ServiceDatabaseFindingSourceChange[],
    signal?: AbortSignal,
): Promise<boolean> {
    const machines = new Map<string, ServiceDatabaseFindingSourceChange[]>();
    let delivered = true;
    for (const change of sources) {
        const { serverId, machineId } = change.source.sourceScope;
        if (serverId !== account.serverIdentityId) {
            if (change.warnOnFailure) delivered = false;
            continue;
        }
        const matching = machines.get(machineId) ?? [];
        matching.push(change);
        machines.set(machineId, matching);
    }
    if (!machines.size) return delivered;
    const projectRows = await createUiProjectAccountRowsClient(account).read(signal);
    const results = await Promise.all([...machines].map(async ([machineId, matching]) => {
        const warnOnFailure = matching.some(change => change.warnOnFailure);
        const workspaces = projectRows.workspaceRefs.filter(ref =>
            !isManagedWorkspaceRefV2(ref) && ref.machineId === machineId && ref.serverId === account.serverIdentityId);
        if (!workspaces.length) return true;
        const machine = await readOriginalAccountActionMachine(account, machineId, signal).catch(() => null);
        if (machine?.kind !== 'persistent' || machine.access?.accessState !== 'ready' || !machine.installationId) return !warnOnFailure;
        if (machine.access.custodian.accountId === account.accountId) return true;
        const installationId = machine.installationId;
        const selected = new Map(matching.map(change => [databaseFindingEventSourceInstanceId(change.source), change]));
        const snapshots = await Promise.all(workspaces.map(ref =>
            readRunningServiceDatabaseFinding(account, ref, installationId, signal).catch(() => undefined)));
        const results = await Promise.all(snapshots.map(async running => {
            if (!running) return !warnOnFailure;
            const updates = await Promise.all(running.map(async ({ managedServiceId, members }) => {
                const hits = members.flatMap(member => {
                    const { exact, wildcard } = serviceDatabaseFindingSourceIds(member, machineId);
                    return [selected.get(exact), selected.get(wildcard)].filter(hit => hit !== undefined);
                });
                if (!hits.length) return true;
                const warnOnFailure = hits.some(hit => hit.warnOnFailure);
                const serviceDatabaseFinding = await readServiceDatabaseFindingStart(account, members, signal).catch(() => undefined);
                if (!serviceDatabaseFinding) return !warnOnFailure;
                const result = await executeOriginalAccountMachineAction({
                    account, actionId: LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1, requestId: randomUUID(),
                    machineId, input: { machineId, managedServiceId }, foreignTargetOnly: true, serviceDatabaseFinding, signal,
                }).catch(() => undefined);
                return result?.ok === true || !warnOnFailure;
            }));
            return updates.every(Boolean);
        }));
        return results.every(Boolean);
    }));
    return delivered && results.every(Boolean);
}
