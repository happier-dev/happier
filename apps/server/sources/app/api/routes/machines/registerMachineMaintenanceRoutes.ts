import {
    MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
    MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
    MachineMaintenanceFailureV1Schema,
    MachineMaintenanceGetInputV1Schema,
    MachineMaintenanceGetResultV1Schema,
    MachineMaintenanceSetInputV1Schema,
    MachineMaintenanceSetResultV1Schema,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { z } from 'zod/mini';

import {
    projectMachineMaintenancePolicyForClient,
    readMachineMaintenancePolicyInTx,
    setMachineMaintenancePolicyInTx,
} from '@/app/machines/machineMaintenancePolicy';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requireOwnSignIn } from '../../utils/requirePresentUser';

export function registerMachineMaintenanceRoutes(app: Fastify): void {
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
        if (!result.ok) return reply.code(result.error === 'machine_unavailable' ? 404 : 403).send(result);
        return reply.code(200).send({ ...result, policy: projectMachineMaintenancePolicyForClient(result.policy,
            request.body.includeServiceRestart === true) });
    });

    app.post(homeDomainActionPathForMethod(MACHINE_MAINTENANCE_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requireOwnSignIn],
        schema: {
            body: MachineMaintenanceSetInputV1Schema,
            response: {
                200: MachineMaintenanceSetResultV1Schema,
                403: z.union([PresentUserRequiredResponseSchema, MachineMaintenanceFailureV1Schema]),
                404: MachineMaintenanceFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            ...request.body,
            actorAccountId: request.userId,
        }), { isolationLevel: 'Serializable' });
        if (!result.ok) return reply.code(result.error === 'machine_unavailable' ? 404 : 403).send(result);
        return reply.code(200).send({ ...result, policy: projectMachineMaintenancePolicyForClient(result.policy,
            request.body.includeServiceRestart === true) });
    });
}
