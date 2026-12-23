import { z } from 'zod/mini';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HOSTED_GSC_BROKER_CONSENT_PATH,
    PRIVATE_BROKER_GSC_EFFECT_PATH,
    PrivateGscConsentResultSchema,
    SignedPrivateGscOAuthIntentSchema,
} from '@happier-dev/protocol/growth/privateGscOAuth';

import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

export function registerPrivateGscConsentRoute(app: Fastify): void {
    app.post(HOSTED_GSC_BROKER_CONSENT_PATH, {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: SignedPrivateGscOAuthIntentSchema,
            response: {
                200: PrivateGscConsentResultSchema,
                403: z.union([ActionExecuteFailureSchema, PresentUserRequiredResponseSchema]),
                409: ActionExecuteFailureSchema,
            },
        },
    }, async (request, reply) => {
        const { operation, accountId } = request.body.request;
        reply.header('Cache-Control', 'no-store');
        if (request.userId !== accountId || (operation !== 'gsc.arm' && operation !== 'gsc.disarm' && operation !== 'gsc.withdraw')) {
            return reply.code(403).send({ ok: false, error: 'broker_signer_unavailable', errorCode: 'broker_signer_unavailable' });
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        reply.raw.once('close', abort);
        if (reply.raw.destroyed) abort();
        try {
            const result = await submitPrivateBrokerRequest(PRIVATE_BROKER_GSC_EFFECT_PATH, request.body,
                PrivateGscConsentResultSchema, controller.signal);
            return reply.code(result.ok ? 200 : result.errorCode === 'broker_signer_unavailable' ? 403 : 409).send(result);
        } finally {
            reply.raw.off('close', abort);
        }
    });
}
