import { z } from 'zod/mini';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HostedDataViewInvalidateInputV1Schema,
    HostedDataViewInvalidateFailureV1Schema, HostedDataViewInvalidateSuccessV1Schema,
} from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { invalidateHostedDataView } from './hostedDataViewInvalidationService';

export function registerHostedDataViewInvalidationRoute(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { body: HostedDataViewInvalidateInputV1Schema, response: {
            200: HostedDataViewInvalidateSuccessV1Schema,
            403: z.union([HostedDataViewInvalidateFailureV1Schema, PresentUserRequiredResponseSchema]),
            404: HostedDataViewInvalidateFailureV1Schema,
            409: HostedDataViewInvalidateFailureV1Schema,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const result = await invalidateHostedDataView({
            ...request.body,
            requesterAccountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (result.ok) return reply.code(200).send(result);
        const status = result.code === 'data_view_not_found' ? 404
            : result.code === 'data_view_revision_conflict' ? 409 : 403;
        return reply.code(status).send(result);
    });
}
