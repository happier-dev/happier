import type { RpcAdmissionPredicate, RpcHandlerContext } from '@/api/rpc/types';
import { doesMachineRpcTargetMatchAdmission } from '@/api/machine/machineRpcAuthorization';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';

export type MachineResourceRpcTarget = Readonly<{
    serverId: string;
    machineId: string;
    installationId: string;
    custodianAccountId: string;
}>;

export type MachineResourceRpcAdmission = Readonly<{
    target: MachineResourceRpcTarget;
    context: RpcHandlerContext;
    accountId: string;
    custodianAccountId: string;
    canManage: boolean;
    isCustodian: boolean;
    /** Assert the daemon is still bound to the same target (server/machine/installation/custodian). */
    assertTarget: () => Promise<void>;
    /** Assert target binding and that the request has not been cancelled. */
    assertCurrent: () => Promise<void>;
}>;

export function sameMachineResourceRpcTarget(
    left: MachineResourceRpcTarget | null,
    right: MachineResourceRpcTarget,
): boolean {
    return !!left
        && left.serverId === right.serverId
        && left.machineId === right.machineId
        && left.installationId === right.installationId
        && left.custodianAccountId === right.custodianAccountId;
}

/**
 * Single canonical admission binder for daemon machine-resource RPC handlers.
 * Dispatcher admission authorizes once at ingress; this binds the admitted identity
 * to the daemon's current target and exposes lightweight target/cancellation checks
 * for async continuation boundaries.
 */
export function bindMachineResourceRpcAdmission(input: Readonly<{
    request: Readonly<{ serverId?: string; machineId: string }>;
    context?: RpcHandlerContext;
    readTarget: () => MachineResourceRpcTarget | null;
    manageOnly?: boolean;
}>): MachineResourceRpcAdmission {
    const { request, context, readTarget, manageOnly = false } = input;
    const forbidden = () => new RpcError('Machine access denied', RPC_ERROR_CODES.FORBIDDEN);
    const deny = (predicate: RpcAdmissionPredicate): RpcError => {
        context?.reportAdmissionDenial?.(predicate);
        return forbidden();
    };
    const target = readTarget();
    const admission = context?.machineAdmission;
    if (!target) throw deny('machine_target');
    if (!context || !admission) throw deny('machine_admission');
    if (context.signal.aborted) throw deny('request_cancelled');
    if (admission.actorAccountId.trim().length === 0) throw deny('machine_actor');
    if (admission.role !== 'use' && admission.role !== 'manage') throw deny('machine_role');
    if (manageOnly && admission.role !== 'manage') throw deny('machine_role');
    if (!doesMachineRpcTargetMatchAdmission(request, admission, target, context.reportAdmissionDenial)) {
        throw forbidden();
    }

    const assertTargetSync = () => {
        const current = readTarget();
        if (!current) throw deny('machine_target');
        if (current.serverId !== target.serverId) throw deny('machine_home');
        if (current.machineId !== target.machineId) throw deny('machine_target');
        if (current.installationId !== target.installationId) throw deny('machine_installation');
        if (current.custodianAccountId !== target.custodianAccountId) throw deny('machine_custodian');
    };
    const assertTarget = async () => { assertTargetSync(); };
    const assertCurrent = async () => {
        assertTargetSync();
        if (context.signal.aborted) throw deny('request_cancelled');
    };
    return {
        target,
        context,
        accountId: admission.actorAccountId,
        custodianAccountId: target.custodianAccountId,
        canManage: admission.role === 'manage',
        isCustodian: admission.actorAccountId === target.custodianAccountId,
        assertTarget,
        assertCurrent,
    };
}
