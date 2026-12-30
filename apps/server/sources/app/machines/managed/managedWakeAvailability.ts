import type { Prisma } from '@prisma/client';
import { resolveManagedWakeAvailabilityV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { readMachineAudienceAccountIdsForMachinesInTx } from '@/app/machines/machineRecipientWork';
import { isMachineHeartbeatFresh } from '@/app/presence/timeout';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { canHomeStartManagedMachine, readManagedController } from './managedMachineProjection';

const CONTROLLER_PRESENCE_SELECT = {
    id: true, installationId: true, active: true, revokedAt: true, replacedByMachineId: true, replacedAt: true,
} as const;
type ControllerPresence = Prisma.MachineGetPayload<{ select: typeof CONTROLLER_PRESENCE_SELECT }>;
type ManagedWakeResource = Readonly<{ id: string; homeId: string; controllerMachineId?: string | null; controllerInstallationId?: string | null }>
    | Parameters<typeof canHomeStartManagedMachine>[0] & Readonly<{ id: string; homeId: string; controllerInstallationId?: string | null }>;

function projectControllerAvailability(assigned: ReturnType<typeof readManagedController>, controller?: ControllerPresence | null,
    online = controller?.active ?? false) {
    return resolveManagedWakeAvailabilityV1(assigned, controller ? {
        id: controller.id, installationId: controller.installationId, online,
        revokedAt: controller.revokedAt?.getTime() ?? null, replacedByMachineId: controller.replacedByMachineId,
        replacedAt: controller.replacedAt,
    } : undefined);
}

/** Admitted starts use the heartbeat deadline even when their controller's transport disconnects. */
export async function readManagedStartControllerInTx(tx: Tx, assigned: NonNullable<ReturnType<typeof readManagedController>>) {
    const controller = await tx.machine.findUnique({ where: { id: assigned.machineId },
        select: { ...CONTROLLER_PRESENCE_SELECT, accountId: true, lastActiveAt: true } });
    return {
        availability: projectControllerAvailability(assigned, controller, controller !== null && isMachineHeartbeatFresh(controller, Date.now())),
        controller,
    };
}

/** Exact projection demand shares one installed-controller read, never its private identity with recipients. */
export async function withManagedWakeAvailabilityInTx<T extends Readonly<{ managedResource: ManagedWakeResource | null }>>(
    tx: Tx, rows: readonly T[], loadedMachines: readonly ControllerPresence[] = [],
) {
    const controllerIds = [...new Set(rows.flatMap(row => row.managedResource?.controllerMachineId
        ? [row.managedResource.controllerMachineId] : []))];
    const controllers = new Map(loadedMachines.map(machine => [machine.id, machine]));
    const missingControllerIds = controllerIds.filter(id => !controllers.has(id));
    for (const ids of portableQueryChunks({ values: missingControllerIds, bindingsPerValue: 1 })) {
        for (const controller of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: CONTROLLER_PRESENCE_SELECT })) {
            controllers.set(controller.id, controller);
        }
    }
    return rows.map(row => {
        const resource = row.managedResource;
        const assigned = resource ? readManagedController({ controllerMachineId: resource.controllerMachineId ?? null,
            controllerInstallationId: resource.controllerInstallationId ?? null }) : undefined;
        const controller = assigned ? controllers.get(assigned.machineId) : undefined;
        // The Home starts a computer it runs itself; no device has to be on.
        if (resource && 'launch' in resource && canHomeStartManagedMachine(resource)) return { ...row, managedWakeAvailability: { kind: 'available' as const } };
        return { ...row, managedWakeAvailability: projectControllerAvailability(assigned, controller) };
    });
}

/** The structural guest audience shared by admission and semantic controller publication. */
async function readManagedWakeControllerAudiencesInTx(tx: Tx, controllerMachineIds: readonly string[]) {
    const enrolledMachineIds: string[] = [];
    for (const ids of portableQueryChunks({ values: [...new Set(controllerMachineIds)], bindingsPerValue: 1 })) {
        const resources = await tx.managedMachine.findMany({
            where: { controllerMachineId: { in: [...ids] }, enrolledMachineId: { not: null } },
            select: { enrolledMachineId: true },
        });
        for (const resource of resources) {
            if (resource.enrolledMachineId) enrolledMachineIds.push(resource.enrolledMachineId);
        }
    }
    return readMachineAudienceAccountIdsForMachinesInTx(tx, enrolledMachineIds);
}

export async function readManagedWakeControllerPublicationAccountIdsInTx(tx: Tx, controllerMachineIds: readonly string[]): Promise<string[]> {
    const audiences = await readManagedWakeControllerAudiencesInTx(tx, controllerMachineIds);
    return [...new Set([...audiences.values()].flat())];
}

/** Semantic controller transitions wake existing exact guest readers, never ordinary heartbeat renewal. */
export async function invalidateManagedWakeControllerInTx(tx: Tx, controllerMachineId: string): Promise<void> {
    const audiences = await readManagedWakeControllerAudiencesInTx(tx, [controllerMachineId]);
    if (audiences.size === 0) return;
    await markAccountProjectionChanges(tx, 'machine', audiences);
}
