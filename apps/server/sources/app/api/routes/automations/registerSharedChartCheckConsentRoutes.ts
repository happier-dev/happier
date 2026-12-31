import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    SHARED_CHART_CHECK_CONSENT_HTTP_PATH_V1,
    SharedChartCheckConsentMutationV1Schema,
    SharedChartCheckConsentRefusalV1Schema,
    SharedChartCheckConsentSuccessV1Schema,
    type SharedChartCheckConsentResultV1,
} from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';

import type { Fastify } from '@/app/api/types';
import { isVerifiedPresentPersonRequest, PRESENT_USER_REQUIRED_ERROR,
    PresentUserRequiredResponseSchema, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { mutateSharedChartCheckConsent, readSharedChartCheckConsent } from '@/app/automations/sharedChartCheckConsent';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { sessionAccessAuthenticationFromTeamOperation } from '@/app/session/access/sessionAccessAuthentication';

function responseStatus(outcome: SharedChartCheckConsentResultV1) {
    if (outcome.ok) return 200;
    return outcome.error === 'notice_not_delivered' ? 409 : 404;
}

export function registerSharedChartCheckConsentRoutes(app: Fastify): void {
    const path = SHARED_CHART_CHECK_CONSENT_HTTP_PATH_V1;
    const preHandler = [app.authenticate, requirePresentUser];
    app.get(path, { preHandler, schema: {
        params: AutomationTriggerReferenceV1Schema,
        response: { 200: SharedChartCheckConsentSuccessV1Schema, 403: PresentUserRequiredResponseSchema, 404: SharedChartCheckConsentRefusalV1Schema },
    } }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const outcome = await readSharedChartCheckConsent({
            checkRef: request.params, accountId: request.userId, authentication: sessionAccessAuthenticationFromTeamOperation(readTeamOperationAuthenticationFromRequest(request)),
        });
        return outcome.ok ? reply.code(200).send(outcome) : reply.code(404).send(outcome);
    });
    app.post(path, { preHandler, schema: {
        params: AutomationTriggerReferenceV1Schema, body: SharedChartCheckConsentMutationV1Schema,
        response: {
            200: SharedChartCheckConsentSuccessV1Schema, 403: PresentUserRequiredResponseSchema,
            404: SharedChartCheckConsentRefusalV1Schema, 409: SharedChartCheckConsentRefusalV1Schema,
        },
    } }, async (request, reply) => {
        if (request.body.kind === 'answer' && (!isVerifiedPresentPersonRequest(request) || request.authOtherComputer)) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        const outcome = await mutateSharedChartCheckConsent({
            checkRef: request.params, accountId: request.userId, mutation: request.body,
            authentication: sessionAccessAuthenticationFromTeamOperation(readTeamOperationAuthenticationFromRequest(request)),
        });
        return reply.code(responseStatus(outcome)).send(outcome);
    });
}
