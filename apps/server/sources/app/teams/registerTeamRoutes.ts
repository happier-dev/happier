import { registerTeamComputeRoutes } from '@/app/sandboxes/registerHomeComputeRoutes';
import { TEAM_LOGO_REQUEST_MAX_BODY_BYTES_V1, TeamLogoSetInputV1Schema } from '@happier-dev/protocol/teams/logo';
import { TeamCreateInputV1Schema, TeamErrorV1Schema, TeamGetInputV1Schema, TeamPolicySetInputV1Schema, TeamRefInputV1Schema, TeamUpdateInputV1Schema, teamErrorHttpStatusV1, type TeamErrorCodeV1, type TeamErrorV1 } from '@happier-dev/protocol/teams';
import { TEAM_SUMMARIES_READ_BATCH_PATH_V1, TeamCreationResultV1Schema, TeamSummariesReadBatchInputV1Schema, TeamSummariesReadBatchResultV1Schema, TeamSummaryV1Schema, TeamsListInputV1Schema, TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamSharedResourcesSummaryInputV1Schema, TeamSharedResourcesSummaryV1Schema } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, TEAM_SHARED_USAGE_GET_ACTION_ID_V1, TEAM_UPDATE_ACTION_ID_V1, TEAM_USAGE_GET_ACTION_ID_V1,
    TEAM_USAGE_SHARING_GET_ACTION_ID_V1, TEAM_USAGE_SHARING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TEAM_SHARED_USAGE_NAMES_PATH_V1, TEAM_USAGE_NAMES_PATH_V1, TeamSharedUsageNamesV1Schema, TeamUsageNamesV1Schema,
    TeamUsageNamesWriteV1Schema } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { TeamSharedUsageInputV1Schema, TeamSharedUsageResponseV1Schema, TeamUsageSharingSetInputV1Schema, TeamOwnUsageSharingV1Schema, TeamUsageSharingV1Schema } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { TeamUsageResponseV1Schema, readServerEnabledBit } from '@happier-dev/protocol';

import type { Fastify } from "@/app/api/types";
import { z } from 'zod/mini';
import { isMachineCliSignIn } from '@/app/auth/accountSignIns';
import { requirePresentUser, PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';

import {
    archiveTeamInTx,
    createTeamInTx,
    readTeamSummariesForActorInTx,
    readTeamSummaryForActorInTx,
    restoreTeamInTx,
    updateTeamInTx,
} from "./lifecycle";
import { removeTeamLogo, setTeamLogo } from "./logo";
import { setTeamPolicyInTx } from "./policy";
import { projectTeamSummaryForWireV1 } from "./projections";
import { listTeamsForActorInTx } from "./queries";
import {
    registerTeamIdentityRoutes,
    type TeamIdentityRouteDependencies,
} from "./identity/registerTeamIdentityRoutes";
import { registerTeamCredentialResourceRoutes } from "./credentials/registerTeamCredentialResourceRoutes";
import { readTeamOperationAuthenticationFromRequest } from "./actorContext";
import { createTeamRouteApp } from "./teamRouteApp";
import { readTeamSharedResourcesSummaryInTx } from './sharedResources';
import { readOwnTeamUsageNames, readSharedTeamUsageNamesInTx, writeOwnTeamUsageNamesInTx } from './usageNames';
import { admitSharedUsageReaderInTx, readOwnTeamUsageSharingInTx, readSharedTeamUsage, setOwnTeamUsageSharingInTx } from './usageSharing';
import { readTeamQuotaSnapshotInTx } from '@/app/plans/planQuotaSnapshot';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { resolveServerFeaturesForGating } from '@/app/features/catalog/serverFeatureGate';
import { acceptHostedTermsOptInInTx, HostedTermsOptInRequiredError, requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';

/**
 * The Team lifecycle transports.
 *
 * They authenticate, parse the strict protocol input, call one canonical
 * service, and map its typed result to HTTP. No role comparison, archive rule,
 * membership transition, or downstream resource decision lives here.
 *
 * Every path is POST and is declared on its Action row by the shared Actions
 * catalog owner; this module owns the domain route itself, including the feature
 * gate, validation, authorization, and the transaction.
 */

/**
 * The reply capability every failure path needs: set one of the four declared
 * Team error statuses and send the one shared error envelope. Naming it keeps
 * the helper independent of Fastify's overload shapes, and `send` returns `void`
 * because that is what the route handler's own contract returns — a helper typed
 * to return a value would make every `return sendTeamError(...)` a handler-return
 * mismatch.
 */
type TeamErrorReply = Readonly<{
    code: (status: 400 | 403 | 404 | 409 | 503) => {
        send: (payload: TeamErrorV1) => void;
    };
}>;

/**
 * The four error statuses every Team route publishes. They are spread into each
 * route's response map rather than passed as one shared object: a shared object
 * breaks the Zod type provider's inference, which silently degrades
 * `request.body` to `unknown` and takes the strict input contract with it.
 */
const TEAM_ERROR_RESPONSES = {
    400: TeamErrorV1Schema,
    403: TeamErrorV1Schema,
    404: TeamErrorV1Schema,
    409: TeamErrorV1Schema,
    503: TeamErrorV1Schema,
} as const;

/**
 * The single domain-result → HTTP mapping, so one Team result cannot become two
 * wire contracts.
 */
function sendTeamError(reply: TeamErrorReply, error: TeamErrorCodeV1, details?: TeamErrorV1["details"]): void {
    reply.code(teamErrorHttpStatusV1(error)).send(details === undefined ? { error } : { error, details });
}

export function registerTeamRoutes(
    app: Fastify,
    env: NodeJS.ProcessEnv = process.env,
    dependencies: TeamIdentityRouteDependencies = {},
) {
    const teamsApp = createTeamRouteApp(app, { env });
    registerTeamIdentityRoutes(teamsApp, dependencies);
    registerTeamComputeRoutes(teamsApp);
    // Credential resources publish their own strict error vocabulary and own
    // feature gate. Register them on the base app so the Team-domain denial
    // projection cannot overwrite that distinct transport contract.
    registerTeamCredentialResourceRoutes(app, env);

    // Each member's share of the pooled plan is something only the Team's
    // admins see; members are told that much, never shown each other's use.
    teamsApp.post(homeDomainActionPathForMethod(TEAM_USAGE_GET_ACTION_ID_V1, 'POST'), {
        preHandler: app.authenticate, attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: true },
        schema: { body: TeamRefInputV1Schema,
            response: { 200: TeamUsageResponseV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const requestEnv = await readRequestHomeEnv(request);
        if (readServerEnabledBit(resolveServerFeaturesForGating(requestEnv), 'plans') !== true) {
            return sendTeamError(reply, 'team_not_found');
        }
        const { teamId } = request.body;
        const result = await inReadSnapshot(async tx => {
            const access = await admitSharedUsageReaderInTx(tx, {
                teamId, actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request, requestEnv),
            });
            if (!access.ok) return access;
            const usage = await readTeamQuotaSnapshotInTx(tx, { teamId, env: requestEnv });
            return usage ? { ok: true as const, usage } : { ok: false as const, error: 'team_not_found' as const };
        });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(result.usage);
    });

    // The two sharing routes address the caller's own membership; neither input can name somebody else's.
    teamsApp.post(homeDomainActionPathForMethod(TEAM_USAGE_SHARING_GET_ACTION_ID_V1, 'POST'), {
        preHandler: app.authenticate, attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: TEAM_USAGE_SHARING_GET_ACTION_ID_V1 },
        schema: { body: TeamRefInputV1Schema, response: { 200: TeamOwnUsageSharingV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const result = await inReadSnapshot(tx => readOwnTeamUsageSharingInTx(tx, {
            teamId: request.body.teamId, actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }));
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(result.sharing);
    });

    teamsApp.post(homeDomainActionPathForMethod(TEAM_USAGE_SHARING_SET_ACTION_ID_V1, 'POST'), {
        preHandler: app.authenticate, attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: TEAM_USAGE_SHARING_SET_ACTION_ID_V1 },
        schema: { body: TeamUsageSharingSetInputV1Schema, response: { 200: TeamUsageSharingV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const { teamId, level, includeOutside } = request.body;
        const result = await inTx(tx => setOwnTeamUsageSharingInTx(tx, {
            teamId, level, includeOutside, actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }), { isolationLevel: 'ReadCommitted' /* Ordered Account admission and the Team lock precede the membership read and the audience recheck. */ });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(result.sharing);
    });

    teamsApp.post(homeDomainActionPathForMethod(TEAM_SHARED_USAGE_GET_ACTION_ID_V1, 'POST'), {
        preHandler: app.authenticate, attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: TEAM_SHARED_USAGE_GET_ACTION_ID_V1 },
        schema: { body: TeamSharedUsageInputV1Schema, response: { 200: TeamSharedUsageResponseV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const { teamId, firstDay, lastDay, accountId } = request.body;
        try {
            const result = await readSharedTeamUsage({
                teamId, firstDay, lastDay, accountId, actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request, env),
                isReaderClosed: () => reply.raw.destroyed,
            });
            if (!result.ok) return sendTeamError(reply, result.error);
            return reply.send(result.usage);
        } catch (error) {
            // The reader left; the fold stops by throwing.
            if (reply.raw.destroyed) { reply.hijack(); return; }
            throw error;
        }
    });

    // The names behind shared usage are private labels, so they are no Action: only an App can write or open them.
    teamsApp.get(TEAM_USAGE_NAMES_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { querystring: z.object({ teamId: TeamRefInputV1Schema.shape.teamId }),
            response: { 200: TeamUsageNamesV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        try {
            const result = await readOwnTeamUsageNames({
                teamId: request.query.teamId, actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request, env),
                isReaderClosed: () => reply.raw.destroyed,
            });
            if (!result.ok) return sendTeamError(reply, result.error);
            return reply.send(result.names);
        } catch (error) {
            // The reader left; the fold stops by throwing.
            if (reply.raw.destroyed) { reply.hijack(); return; }
            throw error;
        }
    });

    teamsApp.put(TEAM_USAGE_NAMES_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamUsageNamesWriteV1Schema, response: { 200: z.strictObject({ ok: z.literal(true) }), ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const { teamId, sharing, projects, sessions } = request.body;
        const result = await inTx(tx => writeOwnTeamUsageNamesInTx(tx, {
            teamId, sharing, projects, sessions, actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }), { isolationLevel: 'ReadCommitted' /* As for the choice: the locks precede the membership and audience reads. */ });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send({ ok: true as const });
    });

    teamsApp.get(TEAM_SHARED_USAGE_NAMES_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { querystring: z.object({ teamId: TeamRefInputV1Schema.shape.teamId, accountId: z.optional(z.string().check(z.minLength(1))) }),
            response: { 200: TeamSharedUsageNamesV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const result = await inReadSnapshot(tx => readSharedTeamUsageNamesInTx(tx, {
            ...request.query, actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }));
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(result.names);
    });

    teamsApp.post(homeDomainActionPathForMethod(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, 'POST'), {
        preHandler: app.authenticate, attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 },
        schema: { body: TeamSharedResourcesSummaryInputV1Schema,
            response: { 200: TeamSharedResourcesSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, 'invalid_team_input');
        const result = await inReadSnapshot(tx => readTeamSharedResourcesSummaryInTx(tx, {
            actorAccountId: request.userId, teamId: request.body.teamId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
            sessionAuthentication: readSessionAccessAuthenticationFromRequest(request),
        }));
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(result.summary);
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.list", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: true },
        schema: {
            body: TeamsListInputV1Schema,
            response: { 200: TeamsPageV1Schema, ...TEAM_ERROR_RESPONSES },
        },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inReadSnapshot(tx => listTeamsForActorInTx(tx, {
            actorAccountId: request.userId,
            ...request.body,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }));
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send({
            ...result.page,
            items: result.page.items.map(team => projectTeamSummaryForWireV1(team, request.headers.accept)),
        });
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.get", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: true },
        schema: { body: TeamGetInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inReadSnapshot(tx => readTeamSummaryForActorInTx(tx, {
            teamId: request.body.teamId,
            includeManagedDefaultsRevision: request.body.includeManagedDefaultsRevision,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }));
        // An unreadable Team and an absent one are the same answer, so Team
        // existence cannot be probed.
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(TEAM_SUMMARIES_READ_BATCH_PATH_V1, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamSummariesReadBatchInputV1Schema, response: {
            200: TeamSummariesReadBatchResultV1Schema, ...TEAM_ERROR_RESPONSES,
        } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");
        if (request.authTokenKind !== "account" || request.authAuthority !== "present_user" || isMachineCliSignIn(request)) {
            return sendTeamError(reply, "team_forbidden");
        }
        const authentication = readTeamOperationAuthenticationFromRequest(request, env);
        const entries = await inReadSnapshot(tx => readTeamSummariesForActorInTx(tx, {
            teamIds: request.body.teamIds,
            actorAccountId: request.userId,
            authentication,
        }));
        return reply.send({ v: 1, results: [...entries].map(([teamId, result]) =>
            result.ok ? projectTeamSummaryForWireV1(result.team, request.headers.accept) : { teamId, error: result.error }) });
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.create", "POST"), {
        preHandler: requiresHappierCloudTerms(env) ? [app.authenticate, requirePresentUser] : app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "account.settings") },
        attachValidation: true,
        schema: { body: TeamCreateInputV1Schema, response: { 200: TeamCreationResultV1Schema, ...TEAM_ERROR_RESPONSES,
            403: z.union([TeamErrorV1Schema, PresentUserRequiredResponseSchema]) } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        let result: Awaited<ReturnType<typeof createTeamInTx>>;
        try {
            result = await inTx(async (tx) => {
                const created = await createTeamInTx(tx, {
                    actorAccountId: request.userId,
                    name: request.body.name,
                    description: request.body.description,
                    ...(request.body.initialOwnerAccountId === undefined
                        ? {}
                        : { initialOwnerAccountId: request.body.initialOwnerAccountId }),
                    requestKey: request.body.requestKey,
                    env,
                    authentication: readTeamOperationAuthenticationFromRequest(request, env),
                });
                if (created.ok) await acceptHostedTermsOptInInTx(tx, {
                    accountId: request.userId, context: 'team_creation', acceptance: request.body.termsAcceptance, env,
                });
                return created;
            }, { isolationLevel: "ReadCommitted" /* Exclusive ordered creation audience precedes Home policy, owner eligibility and dedupe reads. */ });
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) return sendTeamError(reply, 'terms_acceptance_required');
            throw error;
        }
        if (!result.ok) return sendTeamError(reply, result.error, result.details);
        return reply.send({
            ...projectTeamSummaryForWireV1(result.team, request.headers.accept),
            ...(result.createdByRequest ? { createdByRequest: result.createdByRequest } : {}),
        });
    });

    teamsApp.post(homeDomainActionPathForMethod(TEAM_UPDATE_ACTION_ID_V1, "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        config: { allowAdmittedRemoteMcpAction: TEAM_UPDATE_ACTION_ID_V1 },
        schema: { body: TeamUpdateInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inTx(async (tx) => updateTeamInTx(tx, {
            actorAccountId: request.userId,
            teamId: request.body.teamId,
            ...(request.body.name === undefined ? {} : { name: request.body.name }),
            ...(request.body.description === undefined ? {} : { description: request.body.description }),
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }), { isolationLevel: "ReadCommitted" /* Ordered Account admission and the Team lock precede fresh authority reads and the audience recheck. */ });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.policy.set", "POST"), {
        preHandler: app.authenticate,
        config: { allowApiToken: true },
        attachValidation: true,
        schema: { body: TeamPolicySetInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inTx(async (tx) => setTeamPolicyInTx(tx, {
            actorAccountId: request.userId,
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
            ...request.body,
        }), { isolationLevel: "ReadCommitted" /* Team lock and admitted Account cohort cover current policy, provider viability and actor authority. */ });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.archive", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamRefInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inTx(async (tx) => archiveTeamInTx(tx, {
            actorAccountId: request.userId,
            teamId: request.body.teamId,
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }), { transactionClass: "teams.archive", isolationLevel: "ReadCommitted" /* Exclusive complete Account admission and the Team lock precede authority/access reads; audience rechecks cover discovery races. */ });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.restore", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamRefInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await inTx(async (tx) => restoreTeamInTx(tx, {
            actorAccountId: request.userId,
            teamId: request.body.teamId,
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        }), { transactionClass: "teams.restore", isolationLevel: "ReadCommitted" /* Restore uses the same exclusive Account admission, Team lock and audience rechecks as archive. */ });
        if (!result.ok) return sendTeamError(reply, result.error, result.details);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.logo.set", "POST"), {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "account.profile") },
        attachValidation: true,
        // Narrows the shared transport ceiling to what one maximal logo payload
        // needs, so an oversized upload is refused before it is buffered.
        bodyLimit: TEAM_LOGO_REQUEST_MAX_BODY_BYTES_V1,
        schema: { body: TeamLogoSetInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await setTeamLogo({
            actorAccountId: request.userId,
            teamId: request.body.teamId,
            image: request.body.image,
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });

    teamsApp.post(homeDomainActionPathForMethod("teams.logo.remove", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: { body: TeamRefInputV1Schema, response: { 200: TeamSummaryV1Schema, ...TEAM_ERROR_RESPONSES } },
    }, async (request, reply) => {
        if (request.validationError) return sendTeamError(reply, "invalid_team_input");

        const result = await removeTeamLogo({
            actorAccountId: request.userId,
            teamId: request.body.teamId,
            env,
            authentication: readTeamOperationAuthenticationFromRequest(request, env),
        });
        if (!result.ok) return sendTeamError(reply, result.error);
        return reply.send(projectTeamSummaryForWireV1(result.team, request.headers.accept));
    });
}
