import { isBrokerSavedSecretWithdrawalV1 } from '@happier-dev/protocol/broker/brokerSavedSecretWithdrawalV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isDurableBrokerDeploymentAction } from '@/app/deployments/hostedDeploymentOperationContract';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BROKER_ENTRIES_PATH_V1,
    BROKER_JOBS_PATH_V1,
    BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerEntrySuccessV1Schema,
    BrokerJobSuccessV1Schema,
    HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1,
    HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerEntrySubmissionV1Schema,
    SignedBrokerWithdrawalV1Schema,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, BrokerJobRequestWithScheduleV1Schema,
    BrokerPermissionEnrollmentV1Schema, BrokerPermissionEnrollmentSuccessV1Schema,
    BrokerPermissionWithdrawalReceiptV1Schema, SignedBrokerPermissionWithdrawalV1Schema,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerOAuthPendingAnswerV1Schema, BrokerOAuthSealedStartAnswerV1Schema, BrokerOAuthSealedCompletionAnswerV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { z } from 'zod/mini';

import type { Fastify } from '@/app/api/types';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import { admitHomeChannelAppInstallation, completeHomeChannelAppInstallation } from '@/app/plugins/webhooks/completeHomeChannelAppInstallation';

function registerHomeBrokerRoute<TBody extends z.ZodMiniType, TAnswer extends z.ZodMiniType>(
    app: Fastify,
    route: {
        homePath: string;
        privatePath: Parameters<typeof submitPrivateBrokerRequestWithStatus>[0];
        body: TBody;
        answer: TAnswer;
        accountId: (body: z.output<TBody>) => string;
        project?: (body: z.output<TBody>, response: { status: number; body: unknown }) => Promise<{ status: number; body: unknown }>;
        admit?: (body: z.output<TBody>) => Promise<ReturnType<typeof brokerFailure> | undefined>;
    },
) {
    app.post<{ Body: z.output<TBody>; Reply: unknown }>(route.homePath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: route.body,
            response: {
                '2xx': route.answer,
                403: ActionExecuteFailureSchema,
                409: ActionExecuteFailureSchema,
                503: ActionExecuteFailureSchema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) return reply.code(403).send(brokerUnavailable());
        const body = request.body as z.output<TBody>;
        if (route.accountId(body) !== request.userId) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const failure = await route.admit?.(body);
        if (failure) return reply.code(403).send(failure);
        const response = await submitPrivateBrokerRequestWithStatus(
            route.privatePath, body, route.answer, createRequestAbortSignal(reply),
        );
        if (response.cacheControl) reply.header('Cache-Control', response.cacheControl);
        const projected = route.project ? await route.project(body, response) : response;
        return reply.code(projected.status).send(projected.body);
    });
}

/** Bind the signed request to the authenticated Account before forwarding it to its private owner. */
export function registerHomeBrokerRoutes(app: Fastify): void {
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_ENTRIES_PATH_V1,
        privatePath: BROKER_ENTRIES_PATH_V1,
        body: BrokerEntrySubmissionV1Schema,
        answer: z.union([BrokerEntrySuccessV1Schema, BrokerOAuthPendingAnswerV1Schema, BrokerOAuthSealedStartAnswerV1Schema, BrokerOAuthSealedCompletionAnswerV1Schema]),
        accountId: body => body.entry.accountId,
        admit: admitHomeChannelAppInstallation,
        project: completeHomeChannelAppInstallation,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_JOBS_PATH_V1,
        privatePath: BROKER_JOBS_PATH_V1,
        body: BrokerJobRequestWithScheduleV1Schema,
        answer: BrokerJobSuccessV1Schema,
        accountId: body => 'press' in body ? body.press.request.requester.accountId : body.occurrence.ownerAccountId,
        admit: async body => {
            if (!('press' in body)) return;
            const { actionId } = body.press.request;
            if (isDurableBrokerDeploymentAction(actionId) || actionId === DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1
                || actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1
                || isBrokerSavedSecretWithdrawalV1(body)) return brokerUnavailable();
        },
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_PERMISSIONS_PATH_V1,
        privatePath: BROKER_PERMISSIONS_PATH_V1,
        body: BrokerPermissionEnrollmentV1Schema,
        answer: BrokerPermissionEnrollmentSuccessV1Schema,
        accountId: body => body.permission.ownerAccountId,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
        privatePath: BROKER_WITHDRAW_PERMISSION_PATH_V1,
        body: SignedBrokerPermissionWithdrawalV1Schema,
        answer: BrokerPermissionWithdrawalReceiptV1Schema,
        accountId: body => body.request.ownerAccountId,
    });
    registerHomeBrokerRoute(app, {
        homePath: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
        privatePath: BROKER_WITHDRAW_ENTRY_PATH_V1,
        body: SignedBrokerWithdrawalV1Schema,
        answer: BrokerEntrySuccessV1Schema,
        accountId: body => body.request.accountId,
    });
}
