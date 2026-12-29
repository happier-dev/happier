import { randomUUID } from 'node:crypto';

import {
    projectSessionActionOriginContextV1,
    type ActionExecutorContext,
} from '@happier-dev/protocol/actions';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionMessageProvenanceV2 } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import type { FastifyRequest } from 'fastify';
import type { SessionActionRpcOriginV1 } from '@happier-dev/protocol/rpc/socketWorkspaceSyncRoutingV1';

import type { PrivateBrokerSendAdmission } from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';

/** The admitted actor. The retained target and the credential owner are separate. */
export type HomeCloudRequester = Readonly<{
    accountId: string;
    requestId: string;
    authentication: SessionAccessAuthentication;
    sessionActionOrigin?: SessionActionRpcOriginV1;
    workflowInvocation?: SessionMessageProvenanceV2;
    brokerJob?: BrokerJobV1;
    brokerSendAdmission?: PrivateBrokerSendAdmission;
}>;

/** Capture the already verified Action caller for Session admission and subsequent effects. */
export function captureHomeCloudActionRequester(
    request: FastifyRequest,
    principal?: ExternalActionServerPrincipalV1,
    requestId?: string,
): HomeCloudRequester {
    const sessionActionOrigin = principal
        ? ('sessionActionOrigin' in principal ? principal.sessionActionOrigin : undefined)
        : request.externalActionExecutionAuthorized === true
            ? request.externalActionExecutionAuthorizationBinding?.sessionActionOrigin : undefined;
    return {
        accountId: principal?.accountId ?? request.userId,
        requestId: requestId ?? randomUUID(),
        authentication: readSessionAccessAuthenticationFromRequest(request, principal),
        ...(sessionActionOrigin ? { sessionActionOrigin } : {}),
    };
}

/** Carry the admitted requester into shared Action decisions. */
export function projectHomeCloudActionContext(
    requester: HomeCloudRequester,
    context: ActionExecutorContext,
): ActionExecutorContext {
    const origin = requester.sessionActionOrigin;
    return {
        ...context,
        runtimeAccountId: requester.accountId,
        authority: requester.authentication.authority,
        ...(origin
            ? { surface: 'agent', actionCaller: origin.caller, ...projectSessionActionOriginContextV1(origin) }
            : { actionCaller: { kind: 'host' } }),
    };
}
