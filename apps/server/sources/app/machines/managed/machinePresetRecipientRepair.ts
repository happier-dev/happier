import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import {
    readMachinePoolCustodyInTx,
    readManagedPresetPoolCustodian,
    readManagedPresetPoolCustodianInTx,
} from '@/app/machines/pools/machinePoolService';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { ManagedMachineError, requireManagedHomeInTx } from './managedRows';
import type { PresetContext } from './machinePresetSave';

type PresetCustodyTarget = Pick<ManagedMachinePresetV1, 'controller' | 'controllerPoolId'>;

async function readControllerCustodyInTx(tx: Tx, controllerIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const custody = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: [...new Set(controllerIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        const controllers = await tx.machine.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, accountId: true },
        });
        for (const controller of controllers) custody.set(controller.id, controller.accountId);
    }
    return custody;
}

/** Structural custody within the owed census's already admitted Home and Teams. */
export async function readOwedPresetCustodyInTx(tx: Tx, targets: readonly PresetCustodyTarget[]) {
    const controllers = await readControllerCustodyInTx(tx, targets.flatMap(target =>
        !target.controllerPoolId && target.controller ? [target.controller.machineId] : []));
    const pools = await readMachinePoolCustodyInTx(tx, targets.flatMap(target =>
        target.controllerPoolId ? [target.controllerPoolId] : []));
    return (target: PresetCustodyTarget, scope: { actorAccountId: string; teamId: string }): string | null | undefined => {
        if (target.controllerPoolId) return readManagedPresetPoolCustodian(pools.get(target.controllerPoolId), scope);
        return target.controller ? controllers.get(target.controller.machineId) : null;
    };
}

/** Current controller custody is an envelope audience fact, never a private-launch read. */
export async function readPresetRecipientCustodianAccountIdInTx(tx: Tx, context: PresetContext,
    preset: PresetCustodyTarget & Pick<ManagedMachinePresetV1, 'homeId' | 'owner'>): Promise<string | null> {
    if (preset.controllerPoolId) {
        const custodian = await readManagedPresetPoolCustodianInTx(tx, {
            actorAccountId: context.accountId,
            ...(preset.owner.kind === 'team' ? { teamId: preset.owner.teamId } : {}),
            poolId: preset.controllerPoolId,
            authentication: context.authentication,
        });
        if (custodian === undefined) throw new ManagedMachineError('controller_unavailable');
        return custodian;
    }
    if (!preset.controller) return null;
    // Envelope audience is a persistence-time structural fact. It deliberately
    // does not reuse fresh acquire's availability/installation admission.
    await requireManagedHomeInTx(tx, preset.homeId);
    const controllers = await readControllerCustodyInTx(tx, [preset.controller.machineId]);
    const custodian = controllers.get(preset.controller.machineId);
    if (custodian === undefined) throw new ManagedMachineError('permission_denied');
    return custodian;
}
