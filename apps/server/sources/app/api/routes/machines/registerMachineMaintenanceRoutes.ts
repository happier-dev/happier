import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    MACHINE_REPAIR_BROKER_HOME_REBOOT_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
    MachineRepairBrokerRebootResultV1Schema,
    SignedMachineRepairBrokerOperationV1Schema,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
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
    readMachineMaintenancePolicyInTx,
    setMachineMaintenancePolicyInTx,
} from '@/app/machines/machineMaintenancePolicy';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn, requirePresentUser } from '../../utils/requirePresentUser';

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

    app.post(MACHINE_REPAIR_BROKER_HOME_REBOOT_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            params: z.strictObject({ id: z.string().check(z.minLength(1)) }),
            body: SignedMachineRepairBrokerOperationV1Schema,
            response: {
                200: MachineRepairBrokerRebootResultV1Schema,
                403: z.union([PresentUserRequiredResponseSchema, ActionExecuteFailureSchema]),
                503: ActionExecuteFailureSchema,
            },
        },
    }, async (request, reply) => {
        const scope = request.body.request;
        if (scope.machineId !== request.params.id || scope.accountId !== request.userId
            || scope.homeId !== await getOrCreateServerIdentityId()) {
            return reply.code(403).send({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' });
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            const result = await submitPrivateBrokerRequest(MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
                request.body, MachineRepairBrokerRebootResultV1Schema, controller.signal);
            return 'errorCode' in result ? reply.code(503).send(result) : reply.send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
