import { MachineCliUpdateRemoteInputV1Schema } from '@happier-dev/protocol/actions/specs/machineConnection';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { runRemoteCliUpdateTask } from '@happier-dev/protocol/system/tasks/spec';
import type { RpcHandlerRegistrar } from '../rpc/types';
import type { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';

export function registerMachineCliUpdateRpcHandler(
    registrar: RpcHandlerRegistrar,
    invoke: ReturnType<typeof registerCapabilitiesHandlers>['invokeRpc'],
): void {
    registrar.registerHandler(RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE, async (raw, context) => {
        const input = MachineCliUpdateRemoteInputV1Schema.safeParse(raw);
        if (!input.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        if (context?.machineAdmission?.role !== 'manage') {
            return { ok: false, errorCode: 'machine_access_denied', error: 'machine_access_denied' };
        }
        if (context.machineAdmission.machineId !== input.data.machineId) {
            return { ok: false, errorCode: 'machine_target_mismatch', error: 'machine_target_mismatch' };
        }
        const outcome = await runRemoteCliUpdateTask(async request => {
            context.signal.throwIfAborted();
            return { supported: true, response: await invoke(request, context) };
        });
        if (outcome.kind === 'started') return { status: 'accepted' };
        return outcome.kind === 'failed'
            ? { ok: false, errorCode: outcome.code ?? 'cli_update_start_failed', error: outcome.message }
            : { ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, error: 'CLI update admission could not be confirmed' };
    });
}
