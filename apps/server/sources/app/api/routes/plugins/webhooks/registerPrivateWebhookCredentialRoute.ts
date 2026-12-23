import type { preHandlerHookHandler } from 'fastify';
import { z } from 'zod/mini';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1,
    PrivateWebhookCredentialResultV1Schema,
    SignedPrivateWebhookCredentialV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { writePrivateWebhookCredential } from '@/app/plugins/webhooks/privateWebhookCredential';

export function registerPrivateWebhookCredentialRoute(app: Fastify, preHandler: preHandlerHookHandler[]): void {
    app.post(HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, {
        preHandler,
        schema: {
            body: SignedPrivateWebhookCredentialV1Schema,
            response: {
                200: PrivateWebhookCredentialResultV1Schema,
                403: z.union([ActionExecuteFailureSchema, PresentUserRequiredResponseSchema]),
                409: ActionExecuteFailureSchema,
            },
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        if (reply.raw.destroyed) abort();
        try {
            const result = await writePrivateWebhookCredential(request.userId, request.body, controller.signal);
            return reply.code(result.ok ? 200 : result.errorCode === 'broker_signer_unavailable' ? 403 : 409).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
