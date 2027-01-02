import { getActionSpec } from '@happier-dev/protocol/actions';
import { createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { demoUnavailableError, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import type {
    PluginSessionHookInstallInputV1,
    PluginSessionHookInstallResponseV1,
    PluginSessionHookInstallationMutationInputV1,
    PluginSessionHookStatusInputV1,
    PluginSessionHookStatusResponseV1,
    PluginSessionHookToggleResponseV1,
    PluginSessionHookUninstallResponseV1,
} from '@happier-dev/protocol/sessions/external/hookManagementV1';

import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

type PluginSessionHookActionId =
    | 'plugins.sessionHooks.status.get'
    | 'plugins.sessionHooks.install'
    | 'plugins.sessionHooks.disable'
    | 'plugins.sessionHooks.enable'
    | 'plugins.sessionHooks.uninstall';

type MachinePluginSessionHookActionInput<TInput> = Readonly<
    TInput & {
        serverId?: string | null;
        accountId?: string;
        signal?: AbortSignal;
    }
>;

function readParsedMachineId(payload: unknown): string {
    if (typeof payload !== 'object' || payload === null) {
        throw new Error('plugin_session_hook_action_payload_invalid');
    }
    const machineId = Reflect.get(payload, 'machineId');
    if (typeof machineId !== 'string' || machineId.length === 0) {
        throw new Error('plugin_session_hook_action_machine_id_invalid');
    }
    return machineId;
}

async function executeMachinePluginSessionHookAction<
    TInput extends Readonly<{ machineId: string }>,
    TOutput,
>(
    actionId: PluginSessionHookActionId,
    input: MachinePluginSessionHookActionInput<TInput>,
): Promise<TOutput> {
    const spec = getActionSpec(actionId);
    const method = spec.bindings?.rpcMethod;
    if (!method || !spec.outputSchema) {
        throw new Error(`plugin_session_hook_action_spec_incomplete:${actionId}`);
    }
    const { serverId, accountId, machineId, signal, ...rawActionInput } = input;
    const actionInput = spec.inputSchema.parse(rawActionInput);
    if (!actionInput || typeof actionInput !== 'object') {
        throw new Error(`plugin_session_hook_action_input_invalid:${actionId}`);
    }
    const payload = {
        machineId: readParsedMachineId({ machineId }),
        ...actionInput,
    };
    const response = await machineRpcWithServerScope<unknown, typeof payload>({
        machineId: payload.machineId,
        serverId,
        ...(accountId ? { accountId } : {}),
        method,
        payload,
        ...(actionId === 'plugins.sessionHooks.status.get'
            ? {
                readAdmission: createMachineRpcReadAdmission([
                    method,
                    payload.machineId,
                    serverId ?? null,
                    accountId ?? null,
                    stableJsonStringify(payload),
                ]),
            }
            : {}),
        ...(signal ? { signal } : {}),
    });
    // The Demo's refusal is no hook-status result: it reaches the caller as the typed cause.
    if (isDemoUnavailable(response)) throw demoUnavailableError(actionId);
    const schema = spec.sideEffectClass === 'read'
        ? createAnswerReadSchema(spec.outputSchema)
        : spec.outputSchema;
    return schema.parse(response) as TOutput;
}

export function machinePluginSessionHookStatusGet(
    input: MachinePluginSessionHookActionInput<PluginSessionHookStatusInputV1>,
): Promise<PluginSessionHookStatusResponseV1> {
    return executeMachinePluginSessionHookAction('plugins.sessionHooks.status.get', input);
}

export function machinePluginSessionHookInstall(
    input: MachinePluginSessionHookActionInput<PluginSessionHookInstallInputV1>,
): Promise<PluginSessionHookInstallResponseV1> {
    return executeMachinePluginSessionHookAction('plugins.sessionHooks.install', input);
}

export function machinePluginSessionHookDisable(
    input: MachinePluginSessionHookActionInput<PluginSessionHookInstallationMutationInputV1>,
): Promise<PluginSessionHookToggleResponseV1> {
    return executeMachinePluginSessionHookAction('plugins.sessionHooks.disable', input);
}

export function machinePluginSessionHookEnable(
    input: MachinePluginSessionHookActionInput<PluginSessionHookInstallationMutationInputV1>,
): Promise<PluginSessionHookToggleResponseV1> {
    return executeMachinePluginSessionHookAction('plugins.sessionHooks.enable', input);
}

export function machinePluginSessionHookUninstall(
    input: MachinePluginSessionHookActionInput<PluginSessionHookInstallationMutationInputV1>,
): Promise<PluginSessionHookUninstallResponseV1> {
    return executeMachinePluginSessionHookAction('plugins.sessionHooks.uninstall', input);
}
