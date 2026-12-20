import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/mini";

import {
    MCP_OAUTH_APPROVAL_PROFILE_ELIGIBILITY_PATH,
    MCP_OAUTH_AUTHORIZE_PATH,
    McpOAuthWebConsentEncryptedContentV1Schema,
    type McpOAuthWebConsentInfoV1,
    type McpOAuthWebConsentRefusalReasonV1,
} from "@happier-dev/protocol/mcp/mcpOAuthWebConsentV1";
import {
    PrivateLabelStoredV1Schema,
    type PrivateLabelStoredV1,
} from "@happier-dev/protocol/crypto/privateLabelV1";
import { ApiTokenGrantV1Schema, readApiTokenGrantAvailabilityV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";

import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { requireNonMachinePresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import { auth, ApiTokenOperationError } from "@/app/auth/auth";
import { readApiTokenApprovalProfileEligibility, readApiTokenApprovalProfileRefusal } from "@/app/auth/apiTokenApprovalProfile";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { normalizeHttpUrl, resolveConfiguredPublicServerUrl, resolveEffectiveWebappBaseUrl } from "@/app/serverUrls/effectiveServerUrls";

import {
    CIMD_MAX_RESPONSE_BYTES,
    PKCE_CODE_CHALLENGE_PATTERN,
    verifyPkceS256,
    type FetchMcpOAuthClientMetadata,
} from "./mcpOAuthCimd";
import { parseMcpOAuthCallback } from "./mcpOAuthCallback";
import { registerMcpOAuthClient, resolveMcpOAuthClient } from "./mcpOAuthClient";

export const OAUTH_PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource" as const;
export const OAUTH_PROTECTED_RESOURCE_MCP_PATH = "/.well-known/oauth-protected-resource/mcp" as const;
export const OAUTH_AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server" as const;
export { MCP_OAUTH_AUTHORIZE_PATH };
export const MCP_OAUTH_TOKEN_PATH = "/oauth/mcp/token" as const;
export const MCP_OAUTH_REGISTRATION_PATH = "/oauth/mcp/register" as const;

export const MCP_OAUTH_DEFAULT_SCOPE = "mcp:tools" as const;
const MCP_OAUTH_AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const MCP_OAUTH_MAX_PENDING_CODES = 1024;
const MCP_OAUTH_TOKEN_TTL_DAYS = 30;
const MCP_OAUTH_TOKEN_TTL_SECONDS = MCP_OAUTH_TOKEN_TTL_DAYS * 24 * 60 * 60;
/**
 * The shipped web image's nginx answers a bare 414 above one 8 KiB header buffer, request line
 * included. Node's own 16 KiB header limit comes later. The consent landing address is the longest
 * request of the flow, because it carries the whole authorization request inside `returnTo`.
 */
const MCP_OAUTH_LANDING_REQUEST_LINE_MAX_BYTES = 8192;
const REQUEST_LINE_OVERHEAD_BYTES = "GET  HTTP/1.1\r\n".length;

interface PendingMcpOAuthConsentSession {
    readonly accountId: string;
    readonly clientId: string;
    readonly clientName: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly scope: string;
    readonly resource: string;
    readonly state?: string;
    readonly expiresAtMs: number;
}

export type RegisterRemoteMcpOAuthRoutesDependencies = Readonly<{
    fetchClientMetadata?: FetchMcpOAuthClientMetadata;
    resolvePublicBaseUrl?: (request: FastifyRequest) => Promise<string | undefined> | string | undefined;
}>;

interface PendingMcpOAuthAuthorizationCode {
    readonly accountId: string;
    readonly signedCredential: Readonly<{
        tokenEpoch?: number;
        signInId?: string;
        legacySignIn?: true;
    }>;
    readonly clientId: string;
    readonly clientName: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly scope: string;
    readonly resource: string;
    readonly grant: ApiTokenGrantV1;
    readonly encryptedContent?: "via_home";
    /** The person's proof for that consent, bound to `tokenId`, which the exchange then uses. */
    readonly encryptedContentProof?: string;
    readonly tokenId?: string;
    readonly label?: PrivateLabelStoredV1;
    readonly expiresAtMs: number;
}

const AuthorizeQuerySchema = z.object({
    response_type: z.optional(z.string()),
    client_id: z.optional(z.string()),
    redirect_uri: z.optional(z.string()),
    code_challenge: z.optional(z.string()),
    code_challenge_method: z.optional(z.string()),
    state: z.optional(z.string()),
    scope: z.optional(z.string()),
    resource: z.optional(z.string()),
    resume: z.optional(z.literal("1")),
});

const AuthorizeChoiceSchema = z.object({
    decision: z.enum(["approve", "deny"]),
    grant: z.optional(z.unknown()),
    ...z.partial(McpOAuthWebConsentEncryptedContentV1Schema).shape,
    label: z.optional(PrivateLabelStoredV1Schema),
});

const TokenRequestBodySchema = z.object({
    grant_type: z.optional(z.string()),
    code: z.optional(z.string()),
    redirect_uri: z.optional(z.string()),
    client_id: z.optional(z.string()),
    code_verifier: z.optional(z.string()),
    resource: z.optional(z.string()),
});

export async function resolveRemoteMcpPublicBaseUrl(
    request: FastifyRequest,
    override?: (request: FastifyRequest) => Promise<string | undefined> | string | undefined,
): Promise<string> {
    if (override) {
        const overridden = await override(request);
        const normalized = overridden ? normalizeHttpUrl(overridden) : null;
        if (normalized) return normalized;
    }
    const configured = resolveConfiguredPublicServerUrl(await readRequestHomeEnv(request));
    if (configured) {
        return configured;
    }
    const host = typeof request.headers.host === "string" ? request.headers.host.trim() : "";
    if (host.length > 0) {
        const protocol = request.protocol === "https" ? "https" : "http";
        const derived = normalizeHttpUrl(`${protocol}://${host}`);
        if (derived) return derived;
    }
    return "http://localhost";
}

export function formatRemoteMcpWwwAuthenticateHeader(publicBaseUrl: string): string {
    const metadataUrl = `${publicBaseUrl}${OAUTH_PROTECTED_RESOURCE_PATH}`;
    return `Bearer resource_metadata="${metadataUrl}"`;
}

function sendOAuthError(
    reply: FastifyReply,
    statusCode: number,
    error: string,
    errorDescription?: string,
    reason?: McpOAuthWebConsentRefusalReasonV1,
): FastifyReply {
    return reply
        .code(statusCode)
        .header("cache-control", "no-store")
        .header("pragma", "no-cache")
        .header("content-type", "application/json; charset=utf-8")
        .send({
            error,
            ...(reason ? { reason } : {}),
            ...(errorDescription ? { error_description: errorDescription } : {}),
        });
}

function digestAuthCode(code: string): string {
    return createHash("sha256").update(code, "utf8").digest("base64url");
}

function normalizeOptionalResource(raw: string | undefined): string | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    return normalizeHttpUrl(raw);
}

export function isMcpOAuthResourceAllowedForHome(resource: string | null, publicBaseUrl: string): boolean {
    if (resource === null) {
        return true;
    }
    const mcpResource = `${publicBaseUrl}/mcp`;
    return resource === mcpResource || resource === publicBaseUrl;
}

function appendQueryParams(baseUri: string, params: Record<string, string | undefined>): string {
    const url = new URL(baseUri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
            url.searchParams.set(key, value);
        }
    }
    return url.toString();
}

/** The web address that shows the consent page, or null when the web app's server would refuse it. */
async function buildConsentLandingUrl(
    request: FastifyRequest, publicBaseUrl: string, query: Record<string, string | undefined>,
): Promise<string | null> {
    const returnTo = appendQueryParams(`${publicBaseUrl}${MCP_OAUTH_AUTHORIZE_PATH}`, query);
    const webapp = new URL(resolveEffectiveWebappBaseUrl(await readRequestHomeEnv(request)));
    if (!webapp.pathname.endsWith("/")) webapp.pathname += "/";
    const landing = new URL(appendQueryParams(webapp.href, { server: publicBaseUrl, returnTo }));
    const requestLineBytes = landing.pathname.length + landing.search.length + REQUEST_LINE_OVERHEAD_BYTES;
    return requestLineBytes <= MCP_OAUTH_LANDING_REQUEST_LINE_MAX_BYTES ? landing.href : null;
}

function deleteExpiredEntries<T extends Readonly<{ expiresAtMs: number }>>(store: Map<string, T>, nowMs: number): void {
    for (const [key, entry] of store) {
        if (entry.expiresAtMs <= nowMs) {
            store.delete(key);
        }
    }
}

function pruneExpiredCodes(store: Map<string, PendingMcpOAuthAuthorizationCode>, nowMs: number): void {
    pruneExpiredEntries(store, nowMs);
}

/**
 * Remote Home MCP OAuth 2.1 + PKCE (S256) + CIMD discovery, authorization,
 * consent binding, and token exchange routes.
 *
 * Issues revocable Account API tokens via `auth.createApiToken` so all token
 * verification, scope enforcement, and next-request revocation share the exact
 * canonical Account API token owner with zero split-brain.
 */
function prefersJsonResponse(request: FastifyRequest): boolean {
    const accept = typeof request.headers.accept === "string" ? request.headers.accept.toLowerCase() : "";
    if (!accept) return false;
    const htmlIndex = accept.indexOf("text/html");
    const jsonIndex = accept.indexOf("application/json");
    if (jsonIndex === -1) return false;
    if (htmlIndex === -1) return true;
    return jsonIndex < htmlIndex;
}

function pruneExpiredEntries<T extends Readonly<{ expiresAtMs: number }>>(store: Map<string, T>, nowMs: number): void {
    deleteExpiredEntries(store, nowMs);
    while (store.size >= MCP_OAUTH_MAX_PENDING_CODES) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
    }
}

export function registerRemoteMcpOAuthRoutes(
    app: Fastify,
    dependencies: RegisterRemoteMcpOAuthRoutesDependencies = {},
): void {
    const pendingCodes = new Map<string, PendingMcpOAuthAuthorizationCode>();
    const pendingConsentSessions = new Map<string, PendingMcpOAuthConsentSession>();
    const mintConsentToken = (session: Omit<PendingMcpOAuthConsentSession, "expiresAtMs">) => {
        const nowMs = Date.now();
        pruneExpiredEntries(pendingConsentSessions, nowMs);
        const token = randomBytes(32).toString("base64url");
        const expiresAtMs = nowMs + MCP_OAUTH_AUTH_CODE_TTL_MS;
        pendingConsentSessions.set(digestAuthCode(token), { ...session, expiresAtMs });
        return { token, expiresAtMs };
    };
    app.addHook("onClose", async () => {
        pendingCodes.clear();
        pendingConsentSessions.clear();
    });

    const buildProtectedResourceMetadata = async (request: FastifyRequest) => {
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl);
        return {
            resource: `${publicBaseUrl}/mcp`,
            authorization_servers: [publicBaseUrl],
            bearer_methods_supported: ["header"],
            scopes_supported: [MCP_OAUTH_DEFAULT_SCOPE],
            resource_name: "Happier Home MCP",
        };
    };

    const handleProtectedResourceMetadata = async (request: FastifyRequest, reply: FastifyReply) => {
        const metadata = await buildProtectedResourceMetadata(request);
        return reply
            .code(200)
            .header("cache-control", "no-cache")
            .header("content-type", "application/json; charset=utf-8")
            .send(metadata);
    };

    app.get(OAUTH_PROTECTED_RESOURCE_PATH, handleProtectedResourceMetadata);
    app.get(OAUTH_PROTECTED_RESOURCE_MCP_PATH, handleProtectedResourceMetadata);

    app.get(OAUTH_AUTHORIZATION_SERVER_PATH, async (request, reply) => {
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl);
        return reply
            .code(200)
            .header("cache-control", "no-cache")
            .header("content-type", "application/json; charset=utf-8")
            .send({
                issuer: publicBaseUrl,
                authorization_endpoint: `${publicBaseUrl}${MCP_OAUTH_AUTHORIZE_PATH}`,
                token_endpoint: `${publicBaseUrl}${MCP_OAUTH_TOKEN_PATH}`,
                registration_endpoint: `${publicBaseUrl}${MCP_OAUTH_REGISTRATION_PATH}`,
                response_types_supported: ["code"],
                grant_types_supported: ["authorization_code"],
                code_challenge_methods_supported: ["S256"],
                token_endpoint_auth_methods_supported: ["none"],
                client_id_metadata_document_supported: true,
                scopes_supported: [MCP_OAUTH_DEFAULT_SCOPE],
            });
    });

    app.post(MCP_OAUTH_REGISTRATION_PATH, {
        // The same client metadata budget as a fetched Client ID Metadata Document. Ignored fields may use it.
        bodyLimit: CIMD_MAX_RESPONSE_BYTES,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.mutate") },
        errorHandler: (error, _request, reply) => {
            // Body parsing refusals (size, media type, JSON) use the registration error shape. Others keep their owner's.
            const unreadable = error.code?.startsWith("FST_ERR_CTP_") || error instanceof SyntaxError;
            if (!unreadable) throw error;
            return sendOAuthError(reply, error.statusCode ?? 400, "invalid_client_metadata", "The client registration could not be read");
        },
    }, async (request, reply) => {
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl);
        const registration = registerMcpOAuthClient(request.body, publicBaseUrl);
        if (!registration.ok) return sendOAuthError(reply, 400, registration.error, registration.description);
        const { client } = registration;
        // The longest request this client can make before choosing its state: its longest callback with a
        // five-digit native port, this Home's resource and scope, and the longest PKCE challenge. Authorize
        // checks the real request again, including the state.
        const presented = (uri: string) => parseMcpOAuthCallback(uri)?.loopbackKey === undefined
            ? uri : uri.replace(/^(http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::[0-9]+)?/u, "$1:65535");
        // Measure each callback once: the longest is compared, never re-encoded.
        const longest = client.redirect_uris.map(presented)
            .map(uri => ({ uri, length: encodeURIComponent(encodeURIComponent(uri)).length }))
            .reduce((longest, next) => next.length > longest.length ? next : longest).uri;
        const landingUrl = await buildConsentLandingUrl(request, publicBaseUrl, {
            response_type: "code", client_id: client.client_id,
            redirect_uri: longest,
            code_challenge: "A".repeat(128), code_challenge_method: "S256",
            scope: MCP_OAUTH_DEFAULT_SCOPE, resource: `${publicBaseUrl}/mcp`,
        });
        if (!landingUrl) return sendOAuthError(reply, 400, "invalid_client_metadata", "The client registration is too long");
        return reply.code(201).header("cache-control", "no-store").header("pragma", "no-cache").send(client);
    });

    const requireConsentSignIn = async (request: FastifyRequest, reply: FastifyReply) => {
        await app.authenticate(request, reply);
        if (!reply.sent) await requireNonMachinePresentUserSignIn(request, reply);
    };

    function refuseConsent(reply: FastifyReply, reason: McpOAuthWebConsentRefusalReasonV1) {
        return sendOAuthError(reply, 400, "invalid_request", undefined, reason);
    }

    async function resolveConsent(request: FastifyRequest, reply: FastifyReply, query: z.infer<typeof AuthorizeQuerySchema>) {
        if (query.response_type !== undefined && query.response_type !== "code") {
            sendOAuthError(reply, 400, "unsupported_response_type", "Only response_type=code is supported");
            return;
        }
        if (!query.client_id || !query.redirect_uri || !query.code_challenge
            || query.code_challenge_method !== "S256" || !PKCE_CODE_CHALLENGE_PATTERN.test(query.code_challenge)) {
            sendOAuthError(reply, 400, !query.client_id ? "invalid_client" : "invalid_request");
            return;
        }
        const resource = normalizeOptionalResource(query.resource);
        if (query.resource !== undefined && resource === null) {
            sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
            return;
        }
        const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl);
        const client = await resolveMcpOAuthClient({
            clientId: query.client_id, redirectUri: query.redirect_uri,
            issuer: publicBaseUrl, fetchClientMetadata: dependencies.fetchClientMetadata,
        });
        if (!client.ok) {
            sendOAuthError(reply, 400, client.error, client.description, client.reason);
            return;
        }
        if (query.resource !== undefined && !isMcpOAuthResourceAllowedForHome(resource, publicBaseUrl)) {
            sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
            return;
        }
        return {
            callback: client.callback,
            consent: {
                clientId: query.client_id,
                clientName: client.clientName,
                redirectUri: query.redirect_uri,
                codeChallenge: query.code_challenge,
                scope: query.scope?.trim() || MCP_OAUTH_DEFAULT_SCOPE,
                resource: resource ?? `${publicBaseUrl}/mcp`,
                state: query.state,
            },
        };
    }

    app.get(MCP_OAUTH_APPROVAL_PROFILE_ELIGIBILITY_PATH, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.read") },
        preHandler: requireConsentSignIn,
    }, async (request, reply) => {
        const eligibility = await readApiTokenApprovalProfileEligibility(request.userId);
        return reply.header("cache-control", "no-store").send(eligibility);
    });

    app.get(MCP_OAUTH_AUTHORIZE_PATH, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.read") },
    }, async (request, reply) => {
        const parsed = AuthorizeQuerySchema.safeParse(request.query);
        if (!parsed.success) return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization query");
        const { resume, ...query } = parsed.data;
        if (resume) {
            await requireConsentSignIn(request, reply);
            if (reply.sent) return;
        } else if (!prefersJsonResponse(request)) {
            const publicBaseUrl = await resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl);
            const landingUrl = await buildConsentLandingUrl(request, publicBaseUrl, query);
            if (!landingUrl) return sendOAuthError(reply, 400, "invalid_request", "The authorization request is too long");
            return reply.code(302).header("cache-control", "no-store").header("location", landingUrl).send();
        }
        if (query.response_type !== "code") {
            return sendOAuthError(reply, 400, "unsupported_response_type", "Only response_type=code is supported");
        }
        const admitted = await resolveConsent(request, reply, query);
        if (!admitted) return;
        const { consent, callback } = admitted;
        if (!resume) {
            return reply.code(200).header("cache-control", "no-store").send({
                ...consent, codeChallengeMethod: "S256", consentEndpoint: MCP_OAUTH_AUTHORIZE_PATH,
            });
        }
        const { token, expiresAtMs } = mintConsentToken({ ...consent, accountId: request.userId });
        const info: McpOAuthWebConsentInfoV1 = {
            clientName: consent.clientName,
            nameOrigin: "app",
            returnsTo: { host: callback.host, loopback: callback.loopback },
            resource: consent.resource,
            expiresAt: new Date(expiresAtMs).toISOString(),
            tokenLifetimeDays: MCP_OAUTH_TOKEN_TTL_DAYS,
        };
        return reply.code(200).header("cache-control", "no-store").send({ ...info, consentToken: token });
    });

    app.post(MCP_OAUTH_AUTHORIZE_PATH, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.mutate") },
        preHandler: requireConsentSignIn,
    }, async (request, reply) => {
        const rawBody = request.body;
        const usesSession = !!rawBody && typeof rawBody === "object" && Object.hasOwn(rawBody, "consent_token");
        const token = usesSession && "consent_token" in rawBody && typeof rawBody.consent_token === "string"
            ? digestAuthCode(rawBody.consent_token) : undefined;
        const session = token === undefined ? undefined : pendingConsentSessions.get(token);
        if (usesSession) {
            if (!token || !session) return refuseConsent(reply, "consent_expired");
            if (session.expiresAtMs <= Date.now()) {
                pendingConsentSessions.delete(token);
                return refuseConsent(reply, "consent_expired");
            }
            if (session.accountId !== request.userId) return refuseConsent(reply, "consent_expired");
        }

        const choice = AuthorizeChoiceSchema.safeParse(rawBody);
        if (!choice.success) return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization choice");
        const {
            decision, grant: rawGrant, label,
            encrypted_content: encryptedContent, encrypted_content_proof: encryptedContentProof, token_id: tokenId,
        } = choice.data;
        // The consent, its proof and the connection id it proves come together or not at all. A denial ignores them.
        const contentParts = [encryptedContent, encryptedContentProof, tokenId].filter(part => part !== undefined).length;
        const hasContentChoice = contentParts === 3;
        if (contentParts !== 0 && !hasContentChoice) {
            return sendOAuthError(reply, 400, "invalid_request",
                "encrypted_content needs encrypted_content_proof and token_id", "invalid_access_selection");
        }
        let grant: ApiTokenGrantV1 | undefined;
        if (decision === "approve") {
            if (rawGrant === undefined) return refuseConsent(reply, "access_selection_required");
            const parsedGrant = ApiTokenGrantV1Schema.safeParse(rawGrant);
            if (!parsedGrant.success || parsedGrant.data.oauth || readApiTokenGrantAvailabilityV1(parsedGrant.data)) return refuseConsent(reply, "invalid_access_selection");
            grant = parsedGrant.data;
        }
        const direct = usesSession ? undefined : AuthorizeQuerySchema.safeParse(rawBody);
        if (direct && !direct.success) return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization request");
        const admitted = direct?.success ? await resolveConsent(request, reply, direct.data) : undefined;
        const consent = session ?? admitted?.consent;
        if (!consent) return;
        if (grant) {
            const refusal = await readApiTokenApprovalProfileRefusal(request.userId, grant);
            if (refusal) return refuseConsent(reply, refusal);
        }

        // The fallible admission is complete. Claim a live session synchronously with settlement.
        const nowMs = Date.now();
        if (token && session) {
            if (pendingConsentSessions.get(token) !== session) return refuseConsent(reply, "consent_expired");
            pendingConsentSessions.delete(token);
            if (session.expiresAtMs <= nowMs) return refuseConsent(reply, "consent_expired");
        }
        const { state, redirectUri } = consent;
        if (!grant) {
            const redirectUrl = appendQueryParams(redirectUri, { error: "access_denied", state });
            return reply.code(200).header("cache-control", "no-store").send({ state, redirectUrl });
        }
        pruneExpiredCodes(pendingCodes, nowMs);
        const code = randomBytes(32).toString("base64url");
        pendingCodes.set(digestAuthCode(code), {
            clientId: consent.clientId,
            clientName: consent.clientName,
            redirectUri,
            codeChallenge: consent.codeChallenge,
            scope: consent.scope,
            resource: consent.resource,
            accountId: request.userId,
            signedCredential: {
                tokenEpoch: request.authTokenEpoch,
                signInId: request.authSignInId,
                legacySignIn: request.authLegacySignIn,
            },
            grant,
            ...(hasContentChoice ? { encryptedContent, encryptedContentProof, tokenId } : {}),
            label,
            expiresAtMs: nowMs + MCP_OAUTH_AUTH_CODE_TTL_MS,
        });
        const redirectUrl = appendQueryParams(redirectUri, { code, state });
        return reply.code(200).header("cache-control", "no-store").send({ code, state, redirectUrl });
    });

    // Scoped plugin so `application/x-www-form-urlencoded` parsing applies strictly
    // to the OAuth 2.1 token endpoint without altering any other server route.
    app.register(async (tokenScope) => {
        tokenScope.addContentTypeParser(
            "application/x-www-form-urlencoded",
            { parseAs: "string" },
            (_request, body, done) => {
                try {
                    const params = new URLSearchParams(body);
                    const record: Record<string, string> = {};
                    for (const [key, value] of params.entries()) {
                        record[key] = value;
                    }
                    done(null, record);
                } catch (error) {
                    done(error instanceof Error ? error : new Error("Invalid form body"), undefined);
                }
            },
        );

        tokenScope.post(
            MCP_OAUTH_TOKEN_PATH,
            {
                config: {
                    rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.mutate"),
                },
            },
            async (request, reply) => {
                const parsedBody = TokenRequestBodySchema.safeParse(request.body);
                if (!parsedBody.success) {
                    return sendOAuthError(reply, 400, "invalid_request", "Malformed token request");
                }
                const body = parsedBody.data;
                if (body.grant_type !== "authorization_code") {
                    return sendOAuthError(reply, 400, "unsupported_grant_type", "Only grant_type=authorization_code is supported");
                }
                if (!body.code || !body.redirect_uri || !body.client_id || !body.code_verifier) {
                    return sendOAuthError(reply, 400, "invalid_request", "Missing required token exchange parameters");
                }

                const nowMs = Date.now();
                deleteExpiredEntries(pendingCodes, nowMs);
                const key = digestAuthCode(body.code);
                const pending = pendingCodes.get(key);
                // Always burn the code on first lookup (single-use + brute-force resistance).
                if (pending) {
                    pendingCodes.delete(key);
                }
                if (!pending || pending.expiresAtMs <= nowMs) {
                    return sendOAuthError(reply, 400, "invalid_grant", "Authorization code is invalid or expired");
                }
                if (pending.clientId !== body.client_id) {
                    return sendOAuthError(reply, 400, "invalid_grant", "client_id mismatch");
                }
                if (pending.redirectUri !== body.redirect_uri) {
                    return sendOAuthError(reply, 400, "invalid_grant", "redirect_uri mismatch");
                }
                if (body.resource !== undefined) {
                    const normalizedRequested = normalizeOptionalResource(body.resource);
                    if (normalizedRequested === null || normalizedRequested !== pending.resource) {
                        return sendOAuthError(reply, 400, "invalid_target", "resource mismatch");
                    }
                }
                if (!verifyPkceS256(body.code_verifier, pending.codeChallenge)) {
                    return sendOAuthError(reply, 400, "invalid_grant", "PKCE code_verifier mismatch");
                }

                const now = new Date(nowMs);
                const expiresAt = new Date(nowMs + MCP_OAUTH_TOKEN_TTL_SECONDS * 1000);
                const tokenId = pending.tokenId ?? randomUUID();
                try {
                    const created = await auth.createApiToken(
                        {
                            accountId: pending.accountId,
                            tokenId,
                            signedCredential: pending.signedCredential,
                            ...(pending.label
                                ? { label: pending.label }
                                : { oauthDefaultLabel: pending.clientName }),
                            expiresAt,
                            grant: {
                                ...pending.grant,
                                oauth: {
                                    resource: pending.resource,
                                    scope: pending.scope,
                                    labelSource: pending.label ? "person" : "app",
                                },
                            },
                            ...(pending.encryptedContent ? { oauthEncryptedContent: pending.encryptedContent,
                                oauthEncryptedContentProof: pending.encryptedContentProof } : {}),
                        },
                        now,
                    );
                    return reply
                        .code(200)
                        .header("cache-control", "no-store")
                        .header("pragma", "no-cache")
                        .header("content-type", "application/json; charset=utf-8")
                        .send({
                            access_token: created.token,
                            token_type: "Bearer",
                            expires_in: MCP_OAUTH_TOKEN_TTL_SECONDS,
                            scope: pending.scope,
                            token_id: created.tokenId,
                        });
                } catch (error) {
                    if (error instanceof ApiTokenOperationError) {
                        return sendOAuthError(reply, 400, "invalid_grant", error.code);
                    }
                    throw error;
                }
            },
        );
    });
}
