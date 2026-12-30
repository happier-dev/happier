import { HomeAccountDeleteResultV1Schema, HomeAccountDetailV1Schema, HomeAccountGetInputV1Schema, HomeAccountListInputV1Schema, HomeAccountListResultV1Schema, HomeAccountRoleSetInputV1Schema, HomeAccountRowV1Schema, HomeAccountSearchInputV1Schema, HomeAccountSearchResultV1Schema, HomeAccountTargetInputV1Schema, HomeGovernanceErrorV1Schema, HomeGovernancePolicySetInputV1Schema, homeGovernanceErrorHttpStatusV1, type AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import { HomeGovernanceClaimInputV1Schema, HomeGovernanceClaimResultV1Schema } from '@happier-dev/protocol/home/governance/claim';
import { HomeGovernanceEligibilityGetInputV1Schema, HomeGovernanceGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeGovernanceEligibilityV1Schema, HomeGovernancePolicyProjectionV1Schema, HomeGovernanceReadResultV1Schema, type HomeGovernancePolicyProjectionV1, type HomeGovernanceProjectionV1, type HomeSessionDefaultsProjectionV1 } from '@happier-dev/protocol/home/governance/projection';
import { HomeAccountDeleteInputV1Schema } from '@happier-dev/protocol/home/governance';
import { HomeEmptinessGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeEmptinessV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1, projectLegacyManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams';

import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { appendHttpVaryHeader } from "@/app/api/utils/httpEntityTagOnSend";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { setHomeGovernancePolicy } from "@/app/home/governance/governancePolicy";
import { redeemHomeClaimCode } from "@/app/home/governance/homeClaimCode";
import {
    listHomeAccountsInTx,
    projectHomeGovernancePolicyV1,
    readHomeAccountDetailInTx,
    readHomeAccountRowInTx,
    readHomeGovernanceEligibilityInTx,
    readHomeEmptinessInTx,
    readHomeGovernanceProjectionInTx,
    searchHomeAccountsInTx,
    setHomeRoleInTx,
} from "@/app/home/governance/homeGovernanceService";
import { signOutHomeAccountEverywhereInTx } from "@/app/home/governance/homeAccountSignOutEverywhere";
import { accountErasureFailureResponse, deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { inReadSnapshot, inTx } from "@/storage/inTx";

import type { Fastify } from "../../types";
import { registerHomeManagedIdentityProviderRoutes } from "./homeManagedIdentityProviderRoutes";
import { registerHomeBillingRoutes } from "./homeBillingRoutes";
import { registerHomeBillingResetTokenRoutes } from "./homeBillingResetTokenRoutes";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { isAuthEmailDeliveryReady } from "@/app/auth/email/resolveAuthEmailDelivery";

const ERROR_RESPONSES = {
    400: HomeGovernanceErrorV1Schema,
    403: HomeGovernanceErrorV1Schema,
    404: HomeGovernanceErrorV1Schema,
    409: HomeGovernanceErrorV1Schema,
    503: HomeGovernanceErrorV1Schema,
} as const;

function projectPredecessorHomeGovernancePolicy(value: HomeGovernancePolicyProjectionV1): HomeGovernancePolicyProjectionV1 {
    if (!value.sessionDefaults) return value;
    const sessionDefaults = projectLegacyManagedSessionDefaultsV1(value.sessionDefaults);
    return sessionDefaults === value.sessionDefaults ? value : { ...value, sessionDefaults };
}

function projectPredecessorHomeGovernanceRead(
    value: HomeGovernanceProjectionV1 | HomeSessionDefaultsProjectionV1,
): HomeGovernanceProjectionV1 | HomeSessionDefaultsProjectionV1 {
    if ("policy" in value) {
        const policy = projectPredecessorHomeGovernancePolicy(value.policy);
        return policy === value.policy ? value : { ...value, policy };
    }
    return value.homeDefaults === null ? value : { homeDefaults: projectLegacyManagedSessionDefaultsV1(value.homeDefaults) };
}

/**
 * The Home Administration transport.
 *
 * Every route authenticates the actual principal and then delegates to the
 * governance owners, which reread actor and target inside the deciding
 * transaction. No route carries its own role ladder, and none rejects approved
 * automation with a blanket present-user prehandler: authority comes from
 * current `Account.homeRole` and lifecycle state, not from how the request was
 * produced.
 */
export function homeGovernanceRoutes(app: Fastify): void {
    const GOVERNANCE_RATE_LIMIT = { rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings") };
    const CLAIM_RATE_LIMIT = { rateLimit: resolveApiHotEndpointRateLimit(process.env, "home.governance.claim") };
    registerHomeManagedIdentityProviderRoutes(app);
    registerHomeBillingRoutes(app);
    registerHomeBillingResetTokenRoutes(app);
    // Keep the governance projection on the same resolved feature decision as
    // the Team route gate. Reading the raw env here would bypass build-policy
    // denies and dependency closure, allowing Home Administration to advertise
    // Team capability while every Team endpoint correctly returns 404.
    const teamsEnabled = (requestHomeEnv: NodeJS.ProcessEnv): boolean => isServerFeatureEnabledForRequest("teams", requestHomeEnv);

    app.post(
        homeDomainActionPathForMethod('home.emptiness.get', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeEmptinessGetInputV1Schema,
                response: { 200: HomeEmptinessV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const result = await inReadSnapshot(async (tx) => await readHomeEmptinessInTx(tx, { actorAccountId: request.userId }));
            if (result.status === "forbidden") {
                return await reply.code(403).send({ error: "home_governance_forbidden" as const });
            }
            return await reply.send({ isEmpty: result.isEmpty });
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.governance.get', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeGovernanceGetInputV1Schema,
                response: { 200: HomeGovernanceReadResultV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const viewerAccountId = request.userId;
            const requestedProjection = request.body.projection;
            const projection = await (async () => {
                if (requestedProjection === 'session_defaults') {
                    return inReadSnapshot(tx => readHomeGovernanceProjectionInTx(tx, { viewerAccountId, projection: requestedProjection }));
                }
                const env = await readRequestHomeEnv(request);
                const emailDeliveryReady = await isAuthEmailDeliveryReady({ env });
                return inReadSnapshot(tx => readHomeGovernanceProjectionInTx(tx, {
                    viewerAccountId, projection: requestedProjection, teamsEnabled: teamsEnabled(env), env, emailDeliveryReady,
                }));
            })();
            if (projection.status === "rejected") {
                const status = projection.code === "home_governance_forbidden"
                    ? 403
                    : projection.code === "home_account_not_found"
                        ? 404
                        : 409;
                return await reply.code(status).send({ error: projection.code });
            }
            appendHttpVaryHeader(reply, "Accept");
            const response = request.headers.accept === LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1
                ? projection.result : projectPredecessorHomeGovernanceRead(projection.result);
            return await reply.send(response);
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.governance.eligibility.get', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeGovernanceEligibilityGetInputV1Schema,
                response: { 200: HomeGovernanceEligibilityV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const eligibility = await inReadSnapshot(async (tx) => await readHomeGovernanceEligibilityInTx(tx, {
                viewerAccountId: request.userId,
                teamsEnabled: teamsEnabled(requestHomeEnv),
            }));
            if (!eligibility) return await reply
                .code(404)
                .send({ error: "home_account_not_found" as const });
            return await reply.send(eligibility);
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.accounts.list', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountListInputV1Schema,
                response: { 200: HomeAccountListResultV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const emailDeliveryReady = await isAuthEmailDeliveryReady({ env: requestHomeEnv });
            const listing = await inReadSnapshot(async (tx) => await listHomeAccountsInTx(tx, {
                actorAccountId: request.userId,
                env: requestHomeEnv,
                emailDeliveryReady,
                ...(request.body.cursor !== undefined ? { cursor: request.body.cursor } : {}),
                ...(request.body.limit !== undefined ? { limit: request.body.limit } : {}),
            }));
            if (listing.status === "rejected") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(listing.code)).send({ error: listing.code });
            }
            return await reply.send(listing.result);
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.accounts.search', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountSearchInputV1Schema,
                response: { 200: HomeAccountSearchResultV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const search = await inReadSnapshot(async (tx) => await searchHomeAccountsInTx(tx, {
                actorAccountId: request.userId,
                query: request.body.query,
                scope: request.body.scope,
                teamsEnabled: teamsEnabled(requestHomeEnv),
                env: requestHomeEnv,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            }));
            if (search.status === "rejected") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(search.code)).send({ error: search.code });
            }
            return await reply.send({ accounts: [...search.result] });
        },
    );

    /** One person for the People detail, in one read (plan §3.12). */
    app.post(
        homeDomainActionPathForMethod('home.accounts.get', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountGetInputV1Schema,
                response: { 200: HomeAccountDetailV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const emailDeliveryReady = await isAuthEmailDeliveryReady({ env: requestHomeEnv });
            const outcome = await inReadSnapshot(async (tx) => await readHomeAccountDetailInTx(tx, {
                actorAccountId: request.userId,
                accountId: request.body.accountId,
                includeDisableImpact: request.body.includeDisableImpact,
                env: requestHomeEnv,
                emailDeliveryReady,
            }));
            if (outcome.status === "rejected") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
            }
            return await reply.send(outcome.result);
        },
    );

    /** An administrator ends every signed-in session of one person (D-9); API tokens stay valid. */
    app.post(
        homeDomainActionPathForMethod('home.accounts.signOutEverywhere', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountTargetInputV1Schema,
                response: { 200: HomeAccountRowV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const emailDeliveryReady = await isAuthEmailDeliveryReady({ env: requestHomeEnv });
            const outcome = await inTx(async (tx) => await signOutHomeAccountEverywhereInTx(tx, {
                actorAccountId: request.userId,
                targetAccountId: request.body.accountId,
                env: requestHomeEnv,
                emailDeliveryReady,
            }), { isolationLevel: "Serializable" });
            if (outcome.status === "rejected") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
            }
            return await reply.send(outcome.result);
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.accounts.role.set', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountRoleSetInputV1Schema,
                response: { 200: HomeAccountRowV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            const emailDeliveryReady = await isAuthEmailDeliveryReady({ env: requestHomeEnv });
            const outcome = await inTx(async (tx) => await setHomeRoleInTx(tx, {
                actorAccountId: request.userId,
                targetAccountId: request.body.accountId,
                homeRole: request.body.homeRole,
                env: requestHomeEnv,
                emailDeliveryReady,
            }), { isolationLevel: "ReadCommitted" });
            if (outcome.status === "rejected") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
            }
            return await reply.send(outcome.result.account);
        },
    );

    /**
     * Disable and Re-enable are the same reversible lifecycle transition seen
     * from both directions, so they share one composition: the lifecycle owner
     * decides, and this route publishes the governance invalidation its
     * administrators need.
     */
    const registerLifecycleRoute = (path: string, status: AccountStatusV1): void => {
        app.post(
            path,
            {
                preHandler: [app.authenticate],
                attachValidation: true,
                schema: {
                    body: HomeAccountTargetInputV1Schema,
                    response: { 200: HomeAccountRowV1Schema, ...ERROR_RESPONSES },
                },
                config: GOVERNANCE_RATE_LIMIT,
            },
            async (request, reply) => {
                if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
                const requestHomeEnv = await readRequestHomeEnv(request);
                const emailDeliveryReady = await isAuthEmailDeliveryReady({ env: requestHomeEnv });
                const outcome = await inTx(async (tx) => {
                    const transition = await setAccountStatusInTx(tx, {
                        actorAccountId: request.userId,
                        targetAccountId: request.body.accountId,
                        status,
                        authority: "home_administration",
                    });
                    if (transition.status === "rejected") return transition;
                    return {
                        status: "ok" as const,
                        account: await readHomeAccountRowInTx(tx, {
                            actorAccountId: request.userId,
                            accountId: request.body.accountId,
                            env: requestHomeEnv,
                            emailDeliveryReady,
                        }),
                    };
                }, { isolationLevel: "ReadCommitted" });
                if (outcome.status === "rejected") {
                    return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
                }
                if (!outcome.account) {
                    return await reply
                        .code(homeGovernanceErrorHttpStatusV1("home_account_not_found"))
                        .send({ error: "home_account_not_found" as const });
                }
                return await reply.send(outcome.account);
            },
        );
    };
    registerLifecycleRoute(homeDomainActionPathForMethod('home.accounts.disable', 'POST'), "suspended");
    registerLifecycleRoute(homeDomainActionPathForMethod('home.accounts.enable', 'POST'), "active");

    app.post(
        homeDomainActionPathForMethod('home.accounts.delete', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeAccountDeleteInputV1Schema,
                response: { 200: HomeAccountDeleteResultV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            // The same physical erasure owner as present-user self-erasure. Its
            // retirement transaction decides this actor's `eraseAccounts`
            // authority; cleanup then finishes that admitted invocation.
            const result = await deleteAccountForErasure({
                accountId: request.body.accountId,
                managedResourceDispositions: request.body.managedResourceDispositions,
                reviewedTeamArtifactIds: request.body.reviewedTeamArtifactIds,
                actor: { kind: "home_administration", actorAccountId: request.userId },
            });
            if (result.status === "disabled_pending_completion") return await reply.send(result);
            if (result.status === "deleted" || result.status === "already-deleted") {
                // A retry that finds the Account gone finished the job; the
                // authorized owner asked for exactly that outcome. Socket
                // disconnection already happened after the erasure's own
                // terminal-disable commit, so this route adds no second wake.
                return await reply.send(result.status === "deleted" ? result : { status: "deleted", unconfirmedExternalSteps: [] });
            }
            const error = accountErasureFailureResponse(result, request.body.accountId === request.userId);
            return await reply.code(homeGovernanceErrorHttpStatusV1(result.code)).send(error);
        },
    );

    app.post(
        homeDomainActionPathForMethod('home.policy.set', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeGovernancePolicySetInputV1Schema,
                response: { 200: HomeGovernancePolicyProjectionV1Schema, ...ERROR_RESPONSES },
            },
            config: GOVERNANCE_RATE_LIMIT,
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            if (request.validationError) return await reply.code(400).send({ error: "invalid_home_input" as const });
            // Letting anyone create an account needs the present person's confirmation (§3.4 bound 5). An Agent,
            // plugin or other automation caller cannot author it; an Agent request a person approved
            // replays as that person, so its confirmation arrives with present-user authority.
            const { confirmWidening: _callerConfirmation, ...unconfirmedPatch } = request.body;
            const outcome = await setHomeGovernancePolicy({
                actorAccountId: request.userId,
                patch: request.authAuthority === "present_user" ? request.body : unconfirmedPatch,
                env: requestHomeEnv,
            });
            if (outcome.status === "forbidden") {
                return await reply
                    .code(homeGovernanceErrorHttpStatusV1("home_governance_forbidden"))
                    .send({ error: "home_governance_forbidden" as const });
            }
            if (outcome.status === "revision_conflict") {
                // The draft is preserved by the client; it reloads the current
                // policy and reapplies rather than overwriting another editor.
                return await reply
                    .code(homeGovernanceErrorHttpStatusV1("home_policy_revision_conflict"))
                    .send({ error: "home_policy_revision_conflict" as const });
            }
            if (outcome.status === "refused") {
                return await reply.code(homeGovernanceErrorHttpStatusV1(outcome.code)).send({ error: outcome.code });
            }
            if (outcome.status === "invalid_policy") {
                return await reply
                    .code(homeGovernanceErrorHttpStatusV1("home_policy_invalid"))
                    .send({ error: "home_policy_invalid" as const });
            }
            if (outcome.status === "widening_unconfirmed") {
                return await reply
                    .code(homeGovernanceErrorHttpStatusV1("home_policy_widening_unconfirmed"))
                    .send({ error: "home_policy_widening_unconfirmed" as const });
            }
            appendHttpVaryHeader(reply, "Accept");
            const response = projectHomeGovernancePolicyV1(outcome.policy);
            return await reply.send(request.headers.accept === LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1
                ? response : projectPredecessorHomeGovernancePolicy(response));
        },
    );

    /**
     * Claiming an ownerless Home with the one-time code a deployment-local command printed
     * (§3.5, AM-1). Any signed-in Account may try — there is no owner to authorize it — so the
     * answer to every refusal is the same status and body, the input is never logged, and the
     * route has its own per-address budget.
     */
    app.post(
        homeDomainActionPathForMethod('home.governance.claim', 'POST'),
        {
            preHandler: [app.authenticate],
            attachValidation: true,
            schema: {
                body: HomeGovernanceClaimInputV1Schema,
                response: { 200: HomeGovernanceClaimResultV1Schema, ...ERROR_RESPONSES },
            },
            config: CLAIM_RATE_LIMIT,
        },
        async (request, reply) => {
            const refused = async () => await reply
                .code(homeGovernanceErrorHttpStatusV1("home_claim_refused"))
                .send({ error: "home_claim_refused" as const });
            if (request.validationError) return await refused();
            const outcome = await redeemHomeClaimCode({ accountId: request.userId, code: request.body.code });
            if (outcome.status !== "claimed") return await refused();
            return await reply.send({ status: "claimed" as const });
        },
    );
}
