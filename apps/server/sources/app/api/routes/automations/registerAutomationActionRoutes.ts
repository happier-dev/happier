import { AutomationActionAdmitRequestV1Schema, AutomationActionAdmitResultV1Schema,
    AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { AUTOMATION_SESSION_SEND_SELECTION_HTTP_PATH_V1, AutomationSessionSendSelectionV1Schema }
    from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { admitAutomationActionOccurrencesV1, selectProtectedSessionSendAutomations } from '@/app/automations/automationActionAdmissionService';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import type { Fastify } from '../../types';

export function registerAutomationSessionSendSelectionRoute(app: Fastify): void {
    app.get(AUTOMATION_SESSION_SEND_SELECTION_HTTP_PATH_V1, { preHandler: app.authenticate,
        schema: { response: { 200: AutomationSessionSendSelectionV1Schema, 403: AccountRouteAuthenticationForbiddenResponseSchema } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const binding = request.externalActionExecutionAuthorizationBinding;
        if (binding?.target.kind !== 'session') return reply.code(403).send({ error: 'credential_scope_denied' });
        if (!await isServerFeatureEnabledForHome('workflows', { request })) return reply.send({ status: 'ready' });
        return reply.send(await selectProtectedSessionSendAutomations({
            accountId: binding.accountId, authentication: readSessionAccessAuthenticationFromRequest(request), actionId: binding.actionId, serverIdentityId: binding.serverIdentityId,
            sessionId: binding.target.sessionId,
        }));
    });
}

export function registerAutomationActionRoutes(app: Fastify): void {
    app.post(AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, { preHandler: app.authenticate,
        schema: { body: AutomationActionAdmitRequestV1Schema, response: { 200: AutomationActionAdmitResultV1Schema } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!await isServerFeatureEnabledForHome('workflows', { request })) {
            return reply.send({
                results: request.body.triggers.map(({ automationId, triggerId }) => ({
                    automationId,
                    triggerId,
                    kind: 'skipped' as const,
                    reason: 'feature_disabled',
                })),
            });
        }
        return reply.send(await admitAutomationActionOccurrencesV1({ accountId: request.userId, input: request.body,
            io: app.machineDaemonPresence }));
    });
}
