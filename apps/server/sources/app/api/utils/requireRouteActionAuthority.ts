import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { resolveCredentialActionAdmissionV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import type { FastifyReply, FastifyRequest } from "fastify";

import { PRESENT_USER_REQUIRED_ERROR, requirePresentUser } from "./requirePresentUser";

type RouteActionAuthorityRequest = Pick<FastifyRequest,
    | "authAuthority"
    | "authTokenKind"
    | "apiTokenPrincipal"
    | "externalActionExecutionAuthorized"
    | "externalActionEffectActionId"
    | "externalActionExecutionTarget"
    | "params"
> & Readonly<{ body?: unknown }>;

/**
 * Binds a verified external Action effect to its Account or Session route. The
 * authentication owner verifies the credential, current grant and signed
 * HTTP purpose; the ActionSpec remains the authority owner for the domain effect.
 * Raw PATs never acquire a direct mutation path through this guard.
 */
export function requireRouteActionAuthority(actionId: ActionId, scope: "account" | "session" = "session") {
    const spec = getActionSpec(actionId);
    return async (request: RouteActionAuthorityRequest, reply: FastifyReply): Promise<unknown> => {
        // Person-class credentials pass; the host Action executor's approval
        // policy gates agent-attributed (ceiling-lowered) calls.
        if (request.authTokenKind === "account" || request.authTokenKind === "terminal") {
            return requirePresentUser(request, reply);
        }
        if (
            request.authTokenKind !== "api_token"
            || request.authAuthority !== "account_automation"
            || request.externalActionExecutionAuthorized !== true
            || request.externalActionEffectActionId !== actionId
            || !resolveCredentialActionAdmissionV1({
                spec,
                authority: request.authAuthority,
                grant: request.apiTokenPrincipal?.grant ?? null,
                hasExternalCredential: true,
            }).ok
        ) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        if (scope === "account" && spec.executionPlacement === "account") return undefined;
        const sessionId = typeof request.params === "object" && request.params !== null
            ? Reflect.get(request.params, "sessionId")
            : undefined;
        const target = request.externalActionExecutionTarget;
        if (
            scope === "session"
            && target?.kind === "session"
            && typeof sessionId === "string"
            && target.sessionId === sessionId
        ) {
            return undefined;
        }
        return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
    };
}
