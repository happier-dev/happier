import { isManagedMachineGoneForGood } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import type { Prisma } from '@prisma/client';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { AUTOMATION_RUN_TERMINAL_STATES } from './automationTypes';

/** Work that still counts on its computer: it has not ended, or its computer has not confirmed the end. */
export const automationRunNeedsMachineWhere = {
    OR: [{ state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } }, { workflowCustodyState: 'pending' }],
} satisfies Prisma.AutomationRunWhereInput;

/**
 * Such Runs of these computers, one row per Run and computer. It starts from the computers' own assignments:
 * asked from the Run side, the database reads every Run with its saved Workflow copy.
 */
export async function readAutomationRunsNeedingMachinesInTx(tx: Tx, machineIds: readonly string[]) {
    const rows = await tx.automationRunAssignment.findMany({
        where: { machineId: { in: [...machineIds] }, run: automationRunNeedsMachineWhere },
        select: { machineId: true, run: { select: { id: true, accountId: true } } },
    });
    return rows.map(({ machineId, run }) => ({ ...run, machineId }));
}

/**
 * The one decision that no computer of a Run ever comes back: every Machine of its frozen assignment snapshot was
 * removed, or the Home deleted its computer. The Run keeps its own Account custody; a Team-granted controller need not
 * belong to that same Account. Replacement is deliberately not enough: it is reversible, and undo can make that exact
 * assignment usable again. Offline or asleep is not enough either, and a missing row is no proof and fails closed.
 * This physical-loss fact grants no claim or dispatch authority.
 */
export async function readAutomationRunsWithoutMachineInTx(tx: Tx, runIds: readonly string[],
    /** The managed owner proved that this Machine's computer ended, without revoking its registration. */
    endedMachineId?: string,
): Promise<string[]> {
    const machineIdsByRun = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1 })) {
        for (const row of await tx.automationRunAssignment.findMany({
            where: { runId: { in: [...ids] } }, select: { runId: true, machineId: true },
        })) machineIdsByRun.set(row.runId, [...machineIdsByRun.get(row.runId) ?? [], row.machineId]);
    }
    const lost = new Set(endedMachineId === undefined ? [] : [endedMachineId]);
    for (const ids of portableQueryChunks({ values: [...new Set([...machineIdsByRun.values()].flat())], bindingsPerValue: 1 })) {
        for (const machine of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: {
            id: true, revokedAt: true, replacedByMachineId: true,
            managedResource: { select: { allocation: true, desired: true, creationState: true } },
        } })) {
            if (classifyMachineAvailabilityState(machine) === 'revoked'
                || machine.managedResource && isManagedMachineGoneForGood(machine.managedResource)) lost.add(machine.id);
        }
    }
    return runIds.filter(runId => machineIdsByRun.get(runId)?.every(machineId => lost.has(machineId)) === true);
}
