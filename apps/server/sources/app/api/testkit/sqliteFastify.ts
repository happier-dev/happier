import Fastify, { type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";
import type { ServerOptions as HttpsServerOptions } from 'node:https';
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { captureAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { enableErrorHandlers } from "../utils/enableErrorHandlers";
import { enableSchemaValidation } from "../utils/enableSchemaValidation";
import { enableAuthentication } from "../utils/enableAuthentication";
import {
    isRestrictedAuthTokenDeniedForRoute,
    PRESENT_USER_REQUIRED_ERROR,
} from "../utils/apiTokenRouteAdmission";

export function createAuthenticatedTestApp(
    options: Readonly<{ bodyLimit?: number; authentication?: 'fixture' | 'real'; loggerInstance?: FastifyServerOptions['loggerInstance']; trustProxy?: FastifyServerOptions['trustProxy']; https?: HttpsServerOptions }> = {},
) {
    // Fastify's own 1 MiB default would answer 413 for a route that relies on
    // the application transport limit, so a body-limit test must be able to
    // reproduce the production application limit explicitly.
    const app = Fastify({
        ...(options.https === undefined ? {} : { https: options.https }),
        ...(options.bodyLimit === undefined ? {} : { bodyLimit: options.bodyLimit }),
        ...(options.loggerInstance === undefined ? {} : { loggerInstance: options.loggerInstance }),
        ...(options.trustProxy === undefined ? {} : { trustProxy: options.trustProxy }),
    });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>();
    // Route validation failures use the same public error contract as startApi.
    enableErrorHandlers(typed);

    if (options.authentication === 'real') {
        enableAuthentication(typed);
        return typed;
    }

    typed.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
        const userId = request.headers["x-test-user-id"];
        if (typeof userId !== "string" || !userId) {
            return reply.code(401).send({ error: "Unauthorized" });
        }
        request.userId = userId;
        request.authTokenKind = request.headers["x-test-auth-token-kind"] === "terminal"
            ? "terminal"
            : request.headers["x-test-auth-token-kind"] === "account_directory"
                ? "account_directory"
            : request.headers["x-test-auth-token-kind"] === "api_token"
                ? "api_token"
                : "account";
        request.authAuthority = request.authTokenKind === "account" || request.authTokenKind === "account_directory"
            ? "present_user"
            : "account_automation";
        const authMachineId = request.headers["x-test-auth-machine-id"];
        request.authMachineId = typeof authMachineId === "string" ? authMachineId : null;
        request.authTokenLegacy = request.headers["x-test-auth-token-legacy"] === "true";
        const authenticationEvidence = request.headers["x-test-authentication-evidence"];
        if (typeof authenticationEvidence === "string") {
            request.authTokenAuthenticationEvidence = JSON.parse(authenticationEvidence);
        }
        if (request.authTokenKind === "api_token") {
            const accountId = request.headers["x-test-api-token-account-id"];
            const principalId = request.headers["x-test-api-token-principal-id"];
            const credentialId = request.headers["x-test-api-token-credential-id"];
            if (
                typeof accountId === "string"
                && typeof principalId === "string"
                && typeof credentialId === "string"
                && accountId.length > 0
                && principalId.length > 0
                && credentialId.length > 0
            ) {
                request.apiTokenPrincipal = {
                    accountId,
                    principalId,
                    credentialId,
                    authority: "account_automation",
                    expiresAt: null,
                    grant: API_TOKEN_FULL_GRANT_V1,
                    parentTokenId: null,
                    embedConfig: null,
                };
            }
        }
        if (isRestrictedAuthTokenDeniedForRoute(request)) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        captureAccountStoredContentCompatibilityForHttpRequest(request);
    });

    return typed;
}

export async function withAuthenticatedTestApp(
    registerRoutes: (app: ReturnType<typeof createAuthenticatedTestApp>) => void | Promise<void>,
    run: (app: ReturnType<typeof createAuthenticatedTestApp>) => Promise<void>,
    options: Parameters<typeof createAuthenticatedTestApp>[0] = {},
): Promise<void> {
    const app = createAuthenticatedTestApp(options);
    try {
        await registerRoutes(app);
        await app.ready();
        await run(app);
    } finally {
        await app.close();
    }
}
