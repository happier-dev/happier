import { z } from 'zod/mini';
import { HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    HomeMonitorPlacementSetFailureV1Schema, HomeMonitorPlacementSetInputV1Schema, HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { NotFoundSchema } from '@/app/api/schemas/notFoundSchema';
import type { Fastify } from '@/app/api/types';
import { PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';

export function registerHomeMonitorRoutes(app: Fastify): void {
    app.post(homeDomainActionPathForMethod(HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, 'POST'), {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: HomeMonitorPlacementSetInputV1Schema,
            response: {
                200: HomeMonitorPlacementSetResultV1Schema, 403: PresentUserRequiredResponseSchema,
                404: z.union([HomeMonitorPlacementSetFailureV1Schema, NotFoundSchema]),
                409: HomeMonitorPlacementSetFailureV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await setHomeMonitor({ accountId: request.userId, input: request.body,
            authentication: readTeamOperationAuthenticationFromRequest(request) });
        return reply.code(result.ok ? 200 : result.error === 'not_found' ? 404 : 409).send(result);
    });
}
