import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProjectExecutionChoiceV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { machinePoolComputersV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { MachinePoolViewV1Schema, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

export function isMachineEligibleInPoolView(view: MachinePoolViewV1, poolId: string, machineId: string): boolean {
    return view.pool.id === poolId && machinePoolComputersV1(view.pool.members).some(member =>
        member.machineId === machineId && member.enabled && member.state === 'connected');
}

export async function isReceivingMachineEligibleInPool(input: Readonly<{
    poolId: string;
    receivingMachineId: string;
    readPool?: (poolId: string) => Promise<ActionExecuteResult>;
}>): Promise<boolean> {
    if (!input.readPool) return false;
    const result = await input.readPool(input.poolId);
    if (!result.ok) return false;
    const view = MachinePoolViewV1Schema.safeParse(result.result);
    return view.success && isMachineEligibleInPoolView(view.data, input.poolId, input.receivingMachineId);
}

/** Receiving admission validates the already addressed Machine; it never selects or reranks. */
export async function assertProjectReceivingPlacement(input: Readonly<{
    choice: ProjectExecutionChoiceV1;
    sourceMachineId: string;
    receivingMachineId: string;
    readPool?: (poolId: string) => Promise<ActionExecuteResult>;
}>): Promise<void> {
    const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
    if (input.choice.kind === 'primary') {
        if (input.sourceMachineId !== input.receivingMachineId) fail('target_not_local');
        return;
    }
    const destination = input.choice.destination;
    if (destination.kind === 'machine') {
        if (destination.machineId !== input.receivingMachineId) fail('target_not_local');
        return;
    }
    if (destination.selection === 'ask') fail('choice_required');
    if (!input.readPool) return fail('preferences_unavailable');
    const result = await input.readPool(destination.poolId);
    if (!result.ok) return fail(result.errorCode);
    // The canonical Action has already opened the Home's recipient-scoped labels.
    // Receiving admission consumes its rendered result and only decides membership.
    const view = MachinePoolViewV1Schema.safeParse(result.result);
    if (!view.success) return fail('preferences_unavailable');
    if (!isMachineEligibleInPoolView(view.data, destination.poolId, input.receivingMachineId)) fail('target_not_local');
}
