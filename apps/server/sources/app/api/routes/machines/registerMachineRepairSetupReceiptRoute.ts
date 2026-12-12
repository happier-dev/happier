import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    MachineRepairBrokerActivationResultV1Schema,
    MachineRepairBrokerPublicEnrollmentResultV1Schema,
    MachineRepairBrokerWithdrawalResultV1Schema,
    SignedMachineRepairBrokerCredentialMutationV1Schema,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { MachineRepairSetupReceiptV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { z } from 'zod/mini';

import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readPrivateRepairBrokerEnrollment } from '@/app/machines/privateRepairBrokerHome';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Fastify } from '../../types';
import { PresentUserRequiredResponseSchema, requireNonMachinePresentUserSignIn } from '../../utils/requirePresentUser';

export function registerMachineRepairSetupReceiptRoute(app: Fastify): void {
    const params = z.strictObject({ id: z.string().check(z.minLength(1)) });
    app.get(MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: { params, response: { 200: MachineRepairBrokerPublicEnrollmentResultV1Schema, 503: ActionExecuteFailureSchema } },
    }, async (request, reply) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            const result = await readPrivateRepairBrokerEnrollment({ homeId: await getOrCreateServerIdentityId(),
                accountId: request.userId, machineId: request.params.id }, controller.signal);
            return 'kind' in result ? reply.send(result) : reply.code(503).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });

    app.post(MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            params,
            body: SignedMachineRepairBrokerCredentialMutationV1Schema,
            response: {
                200: MachineRepairBrokerWithdrawalResultV1Schema,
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
            const result = await submitPrivateBrokerRequest(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                { operation: 'withdraw', withdrawal: request.body }, MachineRepairBrokerWithdrawalResultV1Schema, controller.signal);
            return 'kind' in result ? reply.send(result) : reply.code(503).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });

    app.post('/v1/machines/:id/repair/setup-receipt', {
        preHandler: app.authenticate,
        schema: {
            params,
            body: MachineRepairSetupReceiptV1Schema,
            response: { 200: z.strictObject({ ok: z.literal(true) }),
                403: z.strictObject({ ok: z.literal(false), error: z.literal('repair_setup_refused') }),
                503: ActionExecuteFailureSchema },
        },
    }, async (request, reply) => {
        if (request.params.id !== request.body.machineId) return reply.code(403).send({ ok: false, error: 'repair_setup_refused' });
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        try {
            const result = await submitPrivateBrokerRequest(MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, {
                operation: 'activate', homeId: await getOrCreateServerIdentityId(), accountId: request.userId, receipt: request.body,
            }, MachineRepairBrokerActivationResultV1Schema, controller.signal);
            return 'kind' in result ? reply.send({ ok: true }) : reply.code(503).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
