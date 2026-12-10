import { HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HostedDataViewRemoveInputV1Schema, HostedDataViewRemoveFailureV1Schema,
    HostedDataViewRemoveSuccessV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { requireRouteActionAuthority } from '@/app/api/utils/requireRouteActionAuthority';
import { removeHostedDataView } from './hostedDataViewRemovalService';

export function registerHostedDataViewRemovalRoute(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requireRouteActionAuthority(HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1, 'account')],
        schema: { body: HostedDataViewRemoveInputV1Schema, response: {
            200: HostedDataViewRemoveSuccessV1Schema,
            403: PresentUserRequiredResponseSchema,
            404: HostedDataViewRemoveFailureV1Schema,
        } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const result = await removeHostedDataView({ ...request.body, requesterAccountId: request.userId });
        return reply.code(result.ok ? 200 : 404).send(result);
    });
}
