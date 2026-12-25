import { MANAGED_EXEC_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { prepareManagedMachineWakeChildren, prepareManagedStartForMessage, type ManagedWakePreparationReads } from '@happier-dev/cli-common/machines/managed';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readCliManagedProvisioners } from '@/machines/managed/provisionerAdmission';
import { openManagedMachineRead } from '@/machines/managed/readManagedMachine';
import { executeCliManagedMachineRuntimeDemand, readCliManagedMachineTarget, type CliManagedMachineRuntimeAccount } from './managedMachineRuntime';

/** Existing captured Session and Account transports supply facts; the shared owner alone selects wake work. */
export async function prepareCliManagedMachineWake(
    request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
    params: Readonly<{
        localMachineId?: string;
        reviewManagedExecForRemoteDispatch?: true;
        provisionerAccount: CliManagedMachineRuntimeAccount;
        readSessionMachineId: ManagedWakePreparationReads['readSessionMachineId'];
        managedMachineAction: ActionExecutorDeps['managedMachineAction'];
    }>,
) {
    const reads: ManagedWakePreparationReads = {
        localMachineId: params.localMachineId,
        readSelectedProvisioners: pluginId => readCliManagedProvisioners(pluginId, params.provisionerAccount, request.context.signal),
        readSessionMachineId: params.readSessionMachineId,
        readMachineTarget: (machineId, context) => readCliManagedMachineTarget(machineId, context, params.provisionerAccount,
            request.actionId === 'session.handoff' ? request : undefined),
        readManagedMachine: async (input, context, runtime) => {
            if (!params.managedMachineAction) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
            const result = await params.managedMachineAction({ actionId: 'machines.managed.get', input, context, signal: context.signal });
            const failure = ActionExecuteFailureSchema.safeParse(result);
            if (failure.success) return failure.data;
            const parsed = ManagedMachineActionOutputSchemasV1['machines.managed.get'].safeParse(result);
            if (!parsed.success) return { ok: false, errorCode: 'managed_response_invalid', error: 'managed_response_invalid' };
            if (runtime === 'native') return unwrapManagedMachineReadV1(parsed.data);
            if (!params.provisionerAccount.credentials) {
                return { ok: false, errorCode: 'credential_unavailable', error: 'credential_unavailable' };
            }
            try {
                return await openManagedMachineRead({ credentials: params.provisionerAccount.credentials,
                    serverHttpBaseUrl: params.provisionerAccount.serverUrl, read: parsed.data,
                    ...(context.signal ? { signal: context.signal } : {}) });
            } catch {
                context.signal?.throwIfAborted();
                return { ok: false, errorCode: 'credential_unavailable', error: 'credential_unavailable' };
            }
        },
    };
    // A Team's Preset lets this Account start through somebody else's computer. That computer's own state isn't theirs to read.
    const presetController = request.context.sessionCreationDefaults?.managedPresetControllerAccess;
    if (presetController && presetController.custodian.accountId !== readAccountIdFromToken(params.provisionerAccount.token)) return null;
    const demand = request.machineRuntimeDemand;
    if (demand?.activation === 'accepted-input' && demand.target.kind === 'session') {
        // The Home places a message, and starts the computers it can. What can't be read here stays with the Home.
        const machineId = await params.readSessionMachineId(demand.target, request.context).catch(() => null);
        request.context.signal?.throwIfAborted();
        if (typeof machineId !== 'string' || machineId === params.localMachineId) return null;
        const target = await readCliManagedMachineTarget(machineId, request.context, params.provisionerAccount);
        return !('ok' in target) && target.startedOnlyByOwnDevices && !target.reachable
            ? prepareManagedStartForMessage(request, machineId, reads,
                execution => executeCliManagedMachineRuntimeDemand(execution, params.provisionerAccount, reads))
            : null;
    }
    const reviewOnly = request.actionId === MANAGED_EXEC_ACTION_ID_V1 && params.reviewManagedExecForRemoteDispatch;
    return prepareManagedMachineWakeChildren(request, reads, reviewOnly ? undefined
        : execution => executeCliManagedMachineRuntimeDemand(execution, params.provisionerAccount, reads));
}
