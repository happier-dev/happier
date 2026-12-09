import type { Server } from 'socket.io';
import {
    MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
    MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
    MachineMaintenanceFailureV1Schema,
    MachineMaintenanceGetInputV1Schema,
    MachineMaintenanceGetResultV1Schema,
    MachineMaintenanceSetInputV1Schema,
    MachineMaintenanceSetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { z } from 'zod/mini';

import {
    readMachineMaintenancePolicyInTx,
    setMachineMaintenancePolicyInTx,
} from '@/app/machines/machineMaintenancePolicy';
import {
    dispatchManagedServerRepairReboot,
    type ManagedServerRepairDispatchInput,
    type ManagedServerRepairDispatchResult,
} from '@/app/machines/managedServerRepairDispatch';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '../../utils/requirePresentUser';

function repairRebootHttpStatus(result: ManagedServerRepairDispatchResult): number {
    if (result.ok) return 200;
    if (result.error === 'machine_unavailable') return 404;
    if (result.error === 'repair_not_enrolled') return 403;
    if (
        result.error === 'maintenance_not_admitted'
        || result.error === 'power_control_unavailable'
        || result.error === 'repair_credential_not_ready'
    ) {
        return 409;
    }
    return 502;
}

export function registerMachineMaintenanceRoutes(
    app: Fastify,
    options?: Readonly<{
        runRepairSshReboot?: ManagedServerRepairDispatchInput['runRepairSshReboot'];
    }>,
): void {
    app.post(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_GET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate],
        schema: {
            body: MachineMaintenanceGetInputV1Schema,
            response: {
                200: MachineMaintenanceGetResultV1Schema,
                403: MachineMaintenanceFailureV1Schema,
                404: MachineMaintenanceFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await inReadSnapshot(tx => readMachineMaintenancePolicyInTx(tx, {
            actorAccountId: request.userId,
            machineId: request.body.machineId,
        }));
        return reply.code(result.ok ? 200 : result.error === 'machine_unavailable' ? 404 : 403).send(result);
    });

    app.post(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: MachineMaintenanceSetInputV1Schema,
            response: {
                200: MachineMaintenanceSetResultV1Schema,
                403: z.union([PresentUserRequiredResponseSchema, MachineMaintenanceFailureV1Schema]),
                404: MachineMaintenanceFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const { machineId, window, grants } = request.body;
        const result = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: request.userId,
            machineId,
            window,
            grants,
        }));
        return reply.code(result.ok ? 200 : result.error === 'machine_unavailable' ? 404 : 403).send(result);
    });

    app.post('/v1/machines/:id/repair/reboot', {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            body: z.optional(z.strictObject({
                requirePowerControl: z.optional(z.boolean()),
            })),
        },
    }, async (request, reply) => {
        const result = await dispatchManagedServerRepairReboot({
            accountId: request.userId,
            machineId: request.params.id,
            ...(request.body?.requirePowerControl !== undefined
                ? { requirePowerControl: request.body.requirePowerControl }
                : {}),
            io: app.machineDaemonPresence as Server | undefined,
            dispatchLiveDaemonReboot: async ({ accountId, machineId }) => {
                if (!app.forwardRpcForUser) {
                    return { ok: false, error: 'rpc_forwarder_unavailable' };
                }
                const forwarded = await app.forwardRpcForUser({
                    userId: accountId,
                    method: `${machineId}:${RPC_METHODS.MACHINES_REBOOT}`,
                    params: { machineId },
                });
                return forwarded.ok
                    ? { ok: true }
                    : { ok: false, error: forwarded.errorCode ?? forwarded.error };
            },
            ...(options?.runRepairSshReboot ? { runRepairSshReboot: options.runRepairSshReboot } : {}),
        });
        return reply.code(repairRebootHttpStatus(result)).send(result);
    });
}
