import { z } from "zod/mini";

import { decodeMembershipSessionDataKeyEnvelopeCursorV1, MembershipSessionDataKeyEnvelopePageQueryV1Schema, MembershipSessionDataKeyEnvelopePageV1Schema, PatchMembershipSessionDataKeyEnvelopesResultV1Schema, PatchMembershipSessionDataKeyEnvelopesV1Schema } from '@happier-dev/protocol/sessions/encryption/membershipSessionDataKeyEnvelopes';
import {
    TeamErrorV1Schema,
    TeamMemberAddInputV1Schema,
    TeamMemberMutationResultV1Schema,
    TeamMemberReactivateInputV1Schema,
    TeamMemberGroupsListInputV1Schema,
    TeamMemberManagementSetInputV1Schema,
    TeamMemberGetInputV1Schema,
    TeamMemberRefInputV1Schema,
    TeamMemberRemoveResultV1Schema,
    TeamMemberRoleSetInputV1Schema,
    TeamMembersListInputV1Schema,
    TeamMembersPageV1Schema,
    TeamGroupsPageV1Schema,
    TeamMembershipV1Schema,
    TeamRefInputV1Schema,
    TeamSeatPaymentFailedV1Schema,
    teamErrorHttpStatusV1,
    type TeamErrorCodeV1,
    type TeamErrorV1,
    type TeamMemberMutationResultV1,
} from "@happier-dev/protocol/teams";

import type { Fastify } from "@/app/api/types";
import { createPolarClient, readPolarConfig } from "@/app/billing/polarClient";
import { confirmPendingTeamSeatRequest, readTeamSeatConfirmationRefusal } from "@/app/billing/reconcileTeamBilling";
import { isServerFeatureEnabledForHome, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import {
    applyMembershipSessionDataKeyEnvelopes,
    membershipSessionDataKeyEnvelopeHttpStatus,
    readMembershipSessionDataKeyEnvelopePage,
    MEMBERSHIP_SESSION_DATA_KEY_ENVELOPE_ERROR_RESPONSES,
} from "@/app/session/encryption/membershipSessionDataKeyEnvelopeService";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";

import {
    addTeamMemberForActorInTx,
    getTeamMemberForActorInTx,
    listTeamMembersForActorInTx,
    reactivateTeamMemberForActorInTx,
    removeTeamMemberForActorInTx,
    setTeamMemberManagementForActorInTx,
    setTeamMemberRoleForActorInTx,
    suspendTeamMemberForActorInTx,
} from "./memberAdministration";
import { listTeamMemberGroupsForActorInTx } from "../groups/groupService";
import { readTeamOperationAuthenticationFromRequest } from "../actorContext";
import { createTeamRouteApp } from "../teamRouteApp";

/**
 * The Team membership transports.
 *
 * They authenticate, parse the strict protocol input, call one canonical
 * service, and map its typed result to HTTP. There is no role comparison, no
 * last-owner rule, no management-source branch, and no history decision here —
 * every one of those belongs to the membership owner, and duplicating any of
 * them at the transport would create a second authority for it.
 */

/**
 * The reply capability every failure path needs: set one of the four declared
 * Team error statuses and send the one shared error envelope. Naming it keeps
 * the helper independent of Fastify's overload shapes, and it only type-checks
 * for a route that actually declares all four — which is the point, since a
 * route may not answer with a status its schema does not publish.
 */
type TeamErrorReply = Readonly<{
    code: (status: 400 | 403 | 404 | 409 | 503) => {
        send: (payload: TeamErrorV1) => void;
    };
}>;

type TeamMemberMutationReply = TeamErrorReply & Readonly<{
    code: ((status: 402) => { send: (payload: { error: "payment_failed" }) => void })
        & ((status: 502) => { send: (payload: { error: "provider_unavailable" }) => void });
    send: (payload: TeamMemberMutationResultV1) => void;
}>;

/**
 * The four error statuses every Team route publishes. They are spread into each
 * route's response map rather than passed as one object: a shared object breaks
 * the Zod type provider's inference, which silently degrades `request.body` to
 * `unknown` and takes the strict input contract with it.
 */
const TEAM_ERROR_RESPONSES = {
    400: TeamErrorV1Schema,
    403: TeamErrorV1Schema,
    404: TeamErrorV1Schema,
    409: TeamErrorV1Schema,
    503: TeamErrorV1Schema,
} as const;

/**
 * The nested membership-history envelope address. `data-key` stays singular
 * under `sessions` even though one page spans many Sessions: the resource is
 * "this membership's Session data-key preparation", not a Team key store.
 */
const MEMBERSHIP_SESSION_DATA_KEY_ENVELOPES_PATH =
    "/v2/teams/:teamId/members/:teamMembershipId/sessions/data-key/envelopes";

const MembershipEnvelopeParamsSchema = z.strictObject({
    teamId: z.string().check(z.minLength(1)),
    teamMembershipId: z.string().check(z.minLength(1)),
});

export function registerTeamMemberRoutes(app: Fastify) {
    const teamsApp = createTeamRouteApp(app);

    function fail(reply: TeamErrorReply, error: TeamErrorCodeV1, details?: TeamErrorV1["details"]): void {
        reply.code(teamErrorHttpStatusV1(error)).send({ error, ...(details === undefined ? {} : { details }) });
    }

    async function settleMemberMutation(
        request: object,
        reply: TeamMemberMutationReply,
        { teamId, renewalShown, purchaseShown }: Readonly<{ teamId: string; renewalShown?: boolean; purchaseShown?: string }>,
        run: () => ReturnType<typeof addTeamMemberForActorInTx>,
    ) {
        let result = await run();
        if (result.ok && "outcome" in result && result.seatApproved) {
            const env = await readHomeEffectiveEnv({ request });
            const config = readPolarConfig(env);
            const confirmed = config && await confirmPendingTeamSeatRequest({
                teamId, requestId: result.requestId, env, polar: createPolarClient(config), mayRenew: renewalShown, approval: { purchaseShown },
            });
            const refusal = confirmed && readTeamSeatConfirmationRefusal(confirmed);
            if (refusal?.status === 402) return reply.code(402).send({ error: refusal.error });
            if (refusal?.status === 502 && !refusal.purchaseMayContinue) return reply.code(502).send({ error: refusal.error });
            // An answer lost during the seat change can still finish in the background.
            if (refusal && refusal.status !== 502) return fail(reply, refusal.error, "details" in refusal ? refusal.details : undefined);
            // The person is in now, so asking again answers with their membership.
            if (confirmed?.ok) result = await run();
        }
        if (!result.ok) return fail(reply, result.error, "details" in result ? result.details : undefined);
        if ("outcome" in result && result.outcome === "seat_pending") {
            return reply.send({ outcome: result.outcome, requestId: result.requestId });
        }
        if ("value" in result) return reply.send(result.value);
        throw new Error("team_member_result_unexpected");
    }

    teamsApp.post(homeDomainActionPathForMethod("teams.members.list", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: true },
        schema: {
            body: TeamMembersListInputV1Schema,
            response: { 200: TeamMembersPageV1Schema, ...TEAM_ERROR_RESPONSES },
        },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        const result = await inReadSnapshot(async (tx) => listTeamMembersForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            filter: request.body.filter,
            ...(request.body.query === undefined ? {} : { query: request.body.query }),
            ...(request.body.cursor === undefined ? {} : { cursor: request.body.cursor }),
            ...(request.body.limit === undefined ? {} : { limit: request.body.limit }),
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.get", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamMemberGetInputV1Schema, response: { 200: TeamMembershipV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        const result = await inReadSnapshot(async (tx) => getTeamMemberForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            membershipId: request.body.membershipId,
            includeOffboardingImpact: request.body.includeOffboardingImpact,
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.groups.list", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamMemberGroupsListInputV1Schema,
            response: { 200: TeamGroupsPageV1Schema, ...TEAM_ERROR_RESPONSES },
        },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_team_input");
        const result = await inReadSnapshot((tx) => listTeamMemberGroupsForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            membershipId: request.body.membershipId,
            ...(request.body.cursor === undefined ? {} : { cursor: request.body.cursor }),
            ...(request.body.limit === undefined ? {} : { limit: request.body.limit }),
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.add", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamMemberAddInputV1Schema,
            response: {
                200: TeamMemberMutationResultV1Schema, ...TEAM_ERROR_RESPONSES,
                402: TeamSeatPaymentFailedV1Schema, 502: z.strictObject({ error: z.literal("provider_unavailable") }),
            },
        },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        const { teamId, accountId } = request.body;
        return settleMemberMutation(request, reply, request.body, () => inTx(async (tx) => addTeamMemberForActorInTx(tx, {
            teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            accountId,
            role: request.body.role,
            historyAccess: request.body.historyAccess,
            approveSeat: request.body.approveSeat,
        }), { isolationLevel: "ReadCommitted" /* Exclusive complete Team/Session/Machine audience precedes authority and eligibility reads. */ }));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.role.set", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamMemberRoleSetInputV1Schema, response: {
            200: TeamMemberMutationResultV1Schema, ...TEAM_ERROR_RESPONSES, 402: TeamSeatPaymentFailedV1Schema,
            502: z.strictObject({ error: z.literal("provider_unavailable") }),
        } },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        return settleMemberMutation(request, reply, request.body, () => inTx(async (tx) => setTeamMemberRoleForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            membershipId: request.body.membershipId,
            role: request.body.role,
            approveSeat: request.body.approveSeat,
        }), { isolationLevel: "ReadCommitted" /* The canonical Team row lock precedes fresh authority and surviving-owner census reads. */ }));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.suspend", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamMemberRefInputV1Schema, response: { 200: TeamMembershipV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        const result = await inTx(async (tx) => suspendTeamMemberForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            membershipId: request.body.membershipId,
        }), { isolationLevel: "ReadCommitted" /* Team admission precedes fresh authority and surviving-owner reads under the canonical Team guard. */ });
        if (!result.ok) return fail(reply, result.error, "details" in result ? result.details : undefined);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.reactivate", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamMemberReactivateInputV1Schema, response: {
            200: TeamMemberMutationResultV1Schema, ...TEAM_ERROR_RESPONSES, 402: TeamSeatPaymentFailedV1Schema,
            502: z.strictObject({ error: z.literal("provider_unavailable") }),
        } },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        return settleMemberMutation(request, reply, request.body, () => inTx(async (tx) => reactivateTeamMemberForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            membershipId: request.body.membershipId,
            approveSeat: request.body.approveSeat,
        }), { isolationLevel: "Serializable" /* Member reactivation participates in Team eligibility and directory contribution admission. */ }));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.remove", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamMemberRefInputV1Schema,
            response: { 200: TeamMemberRemoveResultV1Schema, ...TEAM_ERROR_RESPONSES },
        },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const result = await inTx(async (tx) => removeTeamMemberForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            membershipId: request.body.membershipId,
        }), { isolationLevel: "ReadCommitted" /* The canonical Team guard precedes fresh surviving-owner and membership-lifetime credential withdrawal. */ });
        if (!result.ok) return fail(reply, result.error, "details" in result ? result.details : undefined);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.leave", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamRefInputV1Schema, response: { 200: TeamMemberRemoveResultV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_team_input");
        const result = await inTx((tx) => removeTeamMemberForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "ReadCommitted" /* The canonical Team guard precedes fresh leave authority and membership-lifetime credential withdrawal. */ });
        if (!result.ok) return fail(reply, result.error, "details" in result ? result.details : undefined);
        return reply.send(result.value);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.members.management.set", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamMemberManagementSetInputV1Schema, response: { 200: TeamMembershipV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        // A malformed body is answered in the one shared Team error envelope. Without
        // this the framework's own validation body would be serialized against the
        // declared 400 schema, fail, and surface as a 500 for a plain client mistake.
        if (request.validationError) return fail(reply, "invalid_team_input");
        const supporterEnabled = await isServerFeatureEnabledForHome("supporter", { request });
        const result = await inTx(async (tx) => setTeamMemberManagementForActorInTx(tx, {
            teamId: request.body.teamId,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            supporterEnabled,
            membershipId: request.body.membershipId,
            management: request.body.management,
        }), { isolationLevel: "ReadCommitted" /* The canonical Team guard precedes fresh management authority, identity bindings and contribution effects. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(result.value);
    });

    /**
     * Membership-history Session-key preparation, in the Team membership context.
     *
     * The transport is a context adapter: it names the subject and hands it to
     * the one membership envelope service, which composes the Team read owner,
     * Lane 04's eligible-Session predicate, the Account readiness owner and the
     * Protocol codec. No history, access or crypto decision is repeated here.
     */
    teamsApp.get(MEMBERSHIP_SESSION_DATA_KEY_ENVELOPES_PATH, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: MembershipEnvelopeParamsSchema,
            querystring: MembershipSessionDataKeyEnvelopePageQueryV1Schema,
            response: {
                200: MembershipSessionDataKeyEnvelopePageV1Schema,
                ...MEMBERSHIP_SESSION_DATA_KEY_ENVELOPE_ERROR_RESPONSES,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) {
            return reply.code(400).send({
                error: typeof request.query.cursor === "string"
                    && decodeMembershipSessionDataKeyEnvelopeCursorV1(request.query.cursor) === null
                    ? "invalid_cursor"
                    : "invalid_request",
            });
        }
        const result = await readMembershipSessionDataKeyEnvelopePage({
            actorAccountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            subject: {
                kind: "team",
                teamId: request.params.teamId,
                teamMembershipId: request.params.teamMembershipId,
            },
            query: request.query,
        });
        if (!result.ok) {
            return reply
                .code(membershipSessionDataKeyEnvelopeHttpStatus(result.error))
                .send({ error: result.error });
        }
        return reply.send(result.page);
    });

    teamsApp.patch(MEMBERSHIP_SESSION_DATA_KEY_ENVELOPES_PATH, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: MembershipEnvelopeParamsSchema,
            body: PatchMembershipSessionDataKeyEnvelopesV1Schema,
            response: {
                200: PatchMembershipSessionDataKeyEnvelopesResultV1Schema,
                ...MEMBERSHIP_SESSION_DATA_KEY_ENVELOPE_ERROR_RESPONSES,
            },
        },
    }, async (request, reply) => {
        // A malformed body is answered in this resource's own error envelope;
        // the framework's validation body would fail the declared 400 schema
        // and surface a plain client mistake as a 500.
        if (request.validationError) return reply.code(400).send({ error: "invalid_request" });
        const result = await applyMembershipSessionDataKeyEnvelopes({
            actorAccountId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            subject: {
                kind: "team",
                teamId: request.params.teamId,
                teamMembershipId: request.params.teamMembershipId,
            },
            request: request.body,
        });
        if (!result.ok) {
            return reply
                .code(membershipSessionDataKeyEnvelopeHttpStatus(result.error))
                .send({ error: result.error });
        }
        return reply.send({ appliedCount: result.appliedCount });
    });
}
