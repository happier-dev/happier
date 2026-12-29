import * as React from 'react';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { buildMachineRepairSetupApplyInputV1, ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import type { MachineRepairAccessV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { useScopedActionRun } from '@/components/machines/security/useScopedActionRun';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { executeMachineRepairAction, readMachineRepairFailureCode } from './useMachineRepair';

const execute = createFrontDoorActionExecute();

export type MachineRepairSetupPhase =
    | Readonly<{ kind: 'form'; refusal: string | null }>
    | Readonly<{ kind: 'running'; approvalPending: boolean; operation: QualifiedActionOperation | null }>
    /** The Home's key is gone, but what was set up on the server is still there. */
    | Readonly<{ kind: 'leftover'; refusal: string | null }>;

/**
 * Setting repair up on the server, or taking it off again: the Machine Setup Action the administrator approves there,
 * followed until it ends. Turning off erases the Home's key first, so it holds also when the server can't be reached.
 */
export function useMachineRepairSetup(input: Readonly<{ serverId: string; machineId: string; online: boolean; onChanged: () => void; onDone: () => void }>) {
    const { serverId, machineId, online, onChanged, onDone } = input;
    const { lifetime, run, inFlight } = useScopedActionRun(serverId);
    const [phase, setPhase] = React.useState<Readonly<{ kind: 'form' | 'leftover'; refusal: string | null }>
        | Readonly<{ kind: 'running'; approvalPending: boolean }>>({ kind: 'form', refusal: null });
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
        await apply({ kind: 'install', address, port });
    }, [apply, inFlight]);

    const remove = React.useCallback(async () => {
        if (inFlight()) return;
        setPhase({ kind: 'running', approvalPending: false });
        const result = await run(MACHINE_REPAIR_ACTION_IDS_V1.disable, { machineId },
            (signal, bound) => executeMachineRepairAction(bound.scope, MACHINE_REPAIR_ACTION_IDS_V1.disable, machineId, { signal, confirmed: true }),
            () => setPhase({ kind: 'running', approvalPending: true }));
        if (!result) return;
        if (!result.ok) return stop(false, readMachineRepairFailureCode(result));
        onChanged();
        if (online) return await apply({ kind: 'remove' });
        setPhase({ kind: 'leftover', refusal: null });
    }, [apply, inFlight, machineId, onChanged, online, run, stop]);

    const visible: MachineRepairSetupPhase = phase.kind === 'running' ? { ...phase, operation } : phase;
    return { phase: visible, install, remove };
}
