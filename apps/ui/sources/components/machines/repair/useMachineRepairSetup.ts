import * as React from 'react';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { buildMachineRepairSetupApplyInputV1, ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { beginBrokerMachineRepairSetup, readBrokerMachineRepairPermission, restartBrokerMachine, withdrawBrokerMachineRepairPermission } from '@/sync/api/machines/brokerMachineRepairSetup';
import type { BrokerMachineRepairTargetV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import type { MachineRepairAccessV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { useScopedActionRun } from '@/components/machines/security/useScopedActionRun';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { executeMachineRepairAction, readMachineRepairFailureCode, type MachineRepairEffect } from './useMachineRepair';

const execute = createFrontDoorActionExecute();

export type MachineRepairSetupPhase =
    | Readonly<{ kind: 'form'; refusal: string | null }>
    | Readonly<{ kind: 'running'; approvalPending: boolean; operation: QualifiedActionOperation | null }>
    | Readonly<{ kind: 'broker-command'; command: string; publicKey: string; refusal: string | null; pending: boolean; effect?: MachineRepairEffect }>
    /** The Home's key is gone, but what was set up on the server is still there. */
    | Readonly<{ kind: 'leftover'; refusal: string | null }>;

/**
 * Setting repair up on the server, or taking it off again: the Machine Setup Action the administrator approves there,
 * followed until it ends. Turning off erases the Home's key first, so it holds also when the server can't be reached.
 */
export function useMachineRepairSetup(input: Readonly<{ serverId: string; machineId: string; online: boolean; brokerInstallationId?: string; onChanged: () => void; onDone: () => void }>) {
    const { serverId, machineId, online, brokerInstallationId, onChanged, onDone } = input;
    const { lifetime, run, runBatch, inFlight, abort } = useScopedActionRun(serverId);
    React.useEffect(() => abort, [abort]);
    const [phase, setPhase] = React.useState<Readonly<{ kind: 'form' | 'leftover'; refusal: string | null }>
        | Readonly<{ kind: 'running'; approvalPending: boolean }>
        | Extract<MachineRepairSetupPhase, { kind: 'broker-command' }>>({ kind: 'form', refusal: null });
    const [accepted, setAccepted] = React.useState<Readonly<{ operationId: string; removing: boolean }> | null>(null);
    const operation = useActionOperation(accepted ? { serverId, operationId: accepted.operationId } : null,
        { machineId, actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, lifetime });

    const stop = React.useCallback((removing: boolean, refusal: string) => {
        setAccepted(null);
        setPhase({ kind: removing ? 'leftover' : 'form', refusal });
        onChanged();
    }, [onChanged]);

    const settled = accepted && operation && isActionOperationTerminal(operation.snapshot.state) ? operation.snapshot : null;
    React.useEffect(() => {
        if (!accepted || !settled) return;
        if (settled.state !== 'succeeded') return stop(accepted.removing,
            settled.state === 'cancelled' ? 'cancelled' : settled.error?.errorCode ?? 'repair_access_apply_failed');
        onChanged();
        onDone();
    }, [accepted, onChanged, onDone, settled, stop]);

    const apply = React.useCallback(async (repair: MachineRepairAccessV1) => {
        const removing = repair.kind === 'remove';
        const homeId = getServerProfileById(serverId)?.serverIdentityId;
        if (!homeId) return stop(removing, 'machine_unavailable');
        const actionInput = buildMachineRepairSetupApplyInputV1(homeId, machineId, repair);
        const result = await run(MACHINE_SETUP_APPLY_ACTION_ID_V1, actionInput,
            // The sheet itself said what this does before its button was pressed.
            (signal, bound) => execute.confirmed(MACHINE_SETUP_APPLY_ACTION_ID_V1, actionInput, { surface: 'ui', authority: 'present_user',
                serverId, expectedAccountId: bound.scope.accountId, signal }),
            () => setPhase({ kind: 'running', approvalPending: true }));
        if (!result) return;
        if (!result.ok) return stop(removing, readMachineRepairFailureCode(result));
        const output = ManagedMachineActionOutputSchemasV1[MACHINE_SETUP_APPLY_ACTION_ID_V1].safeParse(result.result);
        if (!output.success) return stop(removing, 'outcome_unknown');
        setPhase({ kind: 'running', approvalPending: false });
        setAccepted({ operationId: output.data.operationId, removing });
    }, [machineId, run, serverId, stop]);

    const install = React.useCallback(async (address: string, port: number) => {
        if (inFlight()) return;
        setPhase({ kind: 'running', approvalPending: false });
        if (!brokerInstallationId) return await apply({ kind: 'install', address, port });
        try {
            const result = await runBatch((controller, bound) => beginBrokerMachineRepairSetup(bound.scope, machineId, controller.signal));
            if (!result?.ok) return stop(false, result?.error ?? 'broker_unavailable');
            setPhase({ ...result, kind: 'broker-command', pending: false, refusal: null });
        } catch (error) {
            stop(false, normalizeActionExecutorThrownError(error, MACHINE_REPAIR_ACTION_IDS_V1.get).errorCode);
        }
    }, [apply, brokerInstallationId, inFlight, machineId, runBatch, stop]);

    const activate = React.useCallback(async (target: BrokerMachineRepairTargetV1) => {
        if (!brokerInstallationId || phase.kind !== 'broker-command' || inFlight()) return;
        const retry = { ...phase, effect: undefined };
        setPhase({ ...retry, pending: true, refusal: null });
        try {
            const result = await runBatch((controller, bound) => restartBrokerMachine(bound.scope,
                { machineId, installationId: brokerInstallationId, target }, controller.signal));
            if (!result) {
                setPhase({ ...retry, pending: false, refusal: 'broker_unavailable' });
                return;
            }
            onChanged();
            if (result.outcome === 'service_active' && !result.cleanupWarning) onDone();
            else setPhase({ ...retry, pending: false, refusal: null, effect: result });
        } catch (error) {
            setPhase({ ...retry, pending: false, refusal: normalizeActionExecutorThrownError(error, MACHINE_REPAIR_ACTION_IDS_V1.restart).errorCode });
        }
    }, [brokerInstallationId, inFlight, machineId, onChanged, onDone, phase, runBatch]);

    const remove = React.useCallback(async () => {
        if (inFlight()) return;
        setPhase({ kind: 'running', approvalPending: false });
        const result = await run(MACHINE_REPAIR_ACTION_IDS_V1.disable, { machineId },
            async (signal, bound) => {
                const pin = brokerInstallationId
                    ? await readBrokerMachineRepairPermission(bound.scope, machineId, signal).catch(() => undefined) : undefined;
                const disabled = await executeMachineRepairAction(bound.scope, MACHINE_REPAIR_ACTION_IDS_V1.disable, machineId, { signal, confirmed: true });
                // Turning off also holds on a device that can't sign, or while the private service is away.
                if (disabled.ok && pin) await withdrawBrokerMachineRepairPermission(bound.scope, pin, signal).catch(() => {});
                return disabled;
            },
            () => setPhase({ kind: 'running', approvalPending: true }));
        if (!result) return;
        if (!result.ok) return stop(false, readMachineRepairFailureCode(result));
        onChanged();
        if (online && !brokerInstallationId) return await apply({ kind: 'remove' });
        setPhase({ kind: 'leftover', refusal: null });
    }, [apply, brokerInstallationId, inFlight, machineId, onChanged, online, run, stop]);

    const visible: MachineRepairSetupPhase = phase.kind === 'running' ? { ...phase, operation } : phase;
    return { phase: visible, install, activate, remove };
}
