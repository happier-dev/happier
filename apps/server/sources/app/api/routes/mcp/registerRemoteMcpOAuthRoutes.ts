import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod/mini";

import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import {
    PrivateLabelStoredV1Schema,
    sealPrivateLabelV1,
    type PrivateLabelStoredV1,
} from "@happier-dev/protocol/crypto/privateLabelV1";
import { sealSavedSecretResourceRecipientEnvelopesV1 } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { ApiTokenGrantV1Schema, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { AccountRecipientKeyUnavailableError } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { requireNonMachinePresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import { verifyRequestPrincipal } from "@/app/api/utils/verifyRequestPrincipal";
import { auth, ApiTokenOperationError } from "@/app/auth/auth";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { readPrivateLabelRecipientEnvelopeCensusInTx } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { readRequestHomeEnv, readRequestHomeLoginEligibilityEnv } from "@/app/home/settings/requestHomeEnv";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { normalizeHttpUrl, resolveConfiguredPublicServerUrl, resolveEffectiveWebappBaseUrl } from "@/app/serverUrls/effectiveServerUrls";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import {
    fetchAndValidateMcpOAuthCimd,
    isRedirectUriRegistered,
    PKCE_CODE_CHALLENGE_PATTERN,
    verifyPkceS256,
    type FetchMcpOAuthClientMetadata,
} from "./mcpOAuthCimd";

export const OAUTH_PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource" as const;
export const OAUTH_PROTECTED_RESOURCE_MCP_PATH = "/.well-known/oauth-protected-resource/mcp" as const;
export const OAUTH_AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server" as const;
export const MCP_OAUTH_AUTHORIZE_PATH = "/oauth/mcp/authorize" as const;
const MCP_OAUTH_CONTINUE_PATH = "/oauth/mcp/authorize/continue" as const;
export const MCP_OAUTH_TOKEN_PATH = "/oauth/mcp/token" as const;

export const MCP_OAUTH_DEFAULT_SCOPE = "mcp:tools" as const;
export const MCP_OAUTH_SESSION_COOKIE_NAME = "happier_mcp_oauth_session" as const;
const MCP_OAUTH_AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const MCP_OAUTH_MAX_PENDING_CODES = 1024;
const MCP_OAUTH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

interface PendingMcpOAuthConsentSession {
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

const AuthorizeConsentBodySchema = z.object({
    decision: z.union([z.literal("approve"), z.literal("deny")]),
    consent_token: z.optional(z.string().check(z.minLength(1))),
    response_type: z.optional(z.string()),
    client_id: z.string().check(z.minLength(1)),
    redirect_uri: z.string().check(z.minLength(1)),
    code_challenge: z.string().check(z.minLength(1)),
    code_challenge_method: z.string().check(z.minLength(1)),
    state: z.optional(z.string()),
    scope: z.optional(z.string()),
    resource: z.optional(z.string()),
    grant: z.optional(ApiTokenGrantV1Schema),
    /** The person's separate approval to relay their encrypted content; `grant` never carries it. */
    encrypted_content: z.optional(z.literal("via_home")),
    /** The app proves the consent for the connection id it chose; both come with `encrypted_content`. */
    encrypted_content_proof: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
    token_id: z.optional(z.string().check(z.uuid())),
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
): FastifyReply {
    return reply
        .code(statusCode)
        .header("cache-control", "no-store")
        .header("pragma", "no-cache")
        .header("content-type", "application/json; charset=utf-8")
        .send({
            error,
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
function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
        const eqIdx = part.indexOf("=");
        if (eqIdx === -1) continue;
        const key = part.slice(0, eqIdx).trim();
        if (key !== name) continue;
        const rawValue = part.slice(eqIdx + 1).trim();
        if (!rawValue) return null;
        try {
            return decodeURIComponent(rawValue);
        } catch {
            return rawValue;
        }
    }
    return null;
}

function escapeHtml(raw: string): string {
    return raw
        .replace(/&/gu, "&amp;")
        .replace(/</gu, "&lt;")
        .replace(/>/gu, "&gt;")
        .replace(/"/gu, "&quot;")
        .replace(/'/gu, "&#39;");
}

function prefersJsonResponse(request: FastifyRequest): boolean {
    const accept = typeof request.headers.accept === "string" ? request.headers.accept.toLowerCase() : "";
    if (!accept) return false;
    const htmlIndex = accept.indexOf("text/html");
    const jsonIndex = accept.indexOf("application/json");
    if (jsonIndex === -1) return false;
    if (htmlIndex === -1) return true;
    return jsonIndex < htmlIndex;
}

function renderMcpOAuthConsentHtml(params: Readonly<{
    clientId: string;
    clientName: string;
    redirectUri: string;
    scope: string;
    state?: string;
    codeChallenge: string;
    resource: string;
    consentEndpoint: string;
    consentToken?: string;
    signInUrl?: string;
}>): string {
    const hiddenField = (name: string, value: string | undefined) =>
        value === undefined ? "" : `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
    const signInBridge = params.signInUrl === undefined
        ? ""
        : `\n  <section data-auth-required="true">\n    <p>Sign in to your Happier account to authorize this connection.</p>\n    <p><a href="${escapeHtml(params.signInUrl)}" rel="noopener">Sign in to Happier</a></p>\n  </section>`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize ${escapeHtml(params.clientName)} — Happier</title>
</head>
<body>
<main>
  <h1>Authorize ${escapeHtml(params.clientName)}</h1>${signInBridge}
  <p>Client ID: <code>${escapeHtml(params.clientId)}</code></p>
  <p>Requested scope: <code>${escapeHtml(params.scope)}</code></p>
  <p>Resource: <code>${escapeHtml(params.resource)}</code></p>
  <p>Redirect URI: <code>${escapeHtml(params.redirectUri)}</code></p>
  <form method="post" action="${escapeHtml(params.consentEndpoint)}">
    ${hiddenField("consent_token", params.consentToken)}
    ${hiddenField("response_type", "code")}
    ${hiddenField("client_id", params.clientId)}
    ${hiddenField("redirect_uri", params.redirectUri)}
    ${hiddenField("code_challenge", params.codeChallenge)}
    ${hiddenField("code_challenge_method", "S256")}
    ${hiddenField("scope", params.scope)}
    ${hiddenField("resource", params.resource)}
    ${hiddenField("state", params.state)}
    <button type="submit" name="decision" value="approve">Approve</button>
    <button type="submit" name="decision" value="deny">Deny</button>
  </form>
</main>
</body>
</html>`;
}

function sendMcpOAuthConsentHtml(reply: FastifyReply, params: Parameters<typeof renderMcpOAuthConsentHtml>[0]) {
    // Browsers can apply form-action to redirects from the same-Home decision POST.
    // The consent token already binds the exact registered redirect URI.
    const formTargets = params.consentToken ? "'self' " + new URL(params.redirectUri).origin : "'self'";
    return reply
        .code(200)
        .header("cache-control", "no-store")
        .header("x-frame-options", "DENY")
        .header("content-security-policy", "default-src 'none'; form-action " + formTargets + "; frame-ancestors 'none'")
        .header("content-type", "text/html; charset=utf-8")
        .send(renderMcpOAuthConsentHtml(params));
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
    const mintConsentToken = (session: Omit<PendingMcpOAuthConsentSession, "expiresAtMs">): string => {
        const nowMs = Date.now();
        pruneExpiredEntries(pendingConsentSessions, nowMs);
        const token = randomBytes(32).toString("base64url");
        pendingConsentSessions.set(digestAuthCode(token), { ...session, expiresAtMs: nowMs + MCP_OAUTH_AUTH_CODE_TTL_MS });
        return token;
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
                response_types_supported: ["code"],
                grant_types_supported: ["authorization_code"],
                code_challenge_methods_supported: ["S256"],
                token_endpoint_auth_methods_supported: ["none"],
                client_id_metadata_document_supported: true,
                scopes_supported: [MCP_OAUTH_DEFAULT_SCOPE],
            });
    });

    app.get(
        MCP_OAUTH_AUTHORIZE_PATH,
        {
            config: {
                rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.read"),
            },
        },
        async (request, reply) => {
            const parsedQuery = AuthorizeQuerySchema.safeParse(request.query);
            if (!parsedQuery.success) {
                return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization query");
            }
            const query = parsedQuery.data;

            if (query.response_type !== "code") {
                return sendOAuthError(reply, 400, "unsupported_response_type", "Only response_type=code is supported");
            }
            if (!query.client_id) {
                return sendOAuthError(reply, 400, "invalid_client", "Missing client_id");
            }
            if (!query.redirect_uri) {
                return sendOAuthError(reply, 400, "invalid_request", "Missing redirect_uri");
            }
            if (query.code_challenge_method !== "S256") {
                return sendOAuthError(reply, 400, "invalid_request", "PKCE code_challenge_method=S256 is required");
            }
            if (!query.code_challenge || !PKCE_CODE_CHALLENGE_PATTERN.test(query.code_challenge)) {
                return sendOAuthError(reply, 400, "invalid_request", "Invalid PKCE code_challenge");
            }

            const resource = normalizeOptionalResource(query.resource);
            if (query.resource !== undefined && resource === null) {
                return sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
            }

            const [cimd, publicBaseUrl] = await Promise.all([
                fetchAndValidateMcpOAuthCimd(query.client_id, dependencies.fetchClientMetadata),
                resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl),
            ]);
            if (!cimd.ok) {
                return sendOAuthError(reply, 400, cimd.error, cimd.description);
            }
            if (!isRedirectUriRegistered(cimd.metadata, query.redirect_uri)) {
                return sendOAuthError(reply, 400, "invalid_request", "redirect_uri is not registered in client metadata");
            }
            if (query.resource !== undefined && !isMcpOAuthResourceAllowedForHome(resource, publicBaseUrl)) {
                return sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
            }

            const consent = {
                clientId: query.client_id,
                clientName: cimd.clientName,
                redirectUri: query.redirect_uri,
                scope: query.scope?.trim() || MCP_OAUTH_DEFAULT_SCOPE,
                ...(query.state !== undefined ? { state: query.state } : {}),
                codeChallenge: query.code_challenge,
                resource: resource ?? `${publicBaseUrl}/mcp`,
            };
            if (query.resume) {
                await app.authenticate(request, reply);
                if (reply.sent) return;
                await requireNonMachinePresentUserSignIn(request, reply);
                if (reply.sent) return;
                const consentToken = mintConsentToken({
                    ...consent,
                    accountId: request.userId,
                    signedCredential: {
                        tokenEpoch: request.authTokenEpoch,
                        signInId: request.authSignInId,
                        legacySignIn: request.authLegacySignIn,
                    },
                });
                return reply.code(200).header("cache-control", "no-store").send({ consentToken });
            }
            if (!prefersJsonResponse(request)) {
                let consentToken: string | undefined;
                const sessionCookieToken = readCookieValue(
                    typeof request.headers.cookie === "string" ? request.headers.cookie : undefined,
                    MCP_OAUTH_SESSION_COOKIE_NAME,
                );
                const rawAuthHeader =
                    typeof request.headers.authorization === "string" && request.headers.authorization.length > 0
                        ? request.headers.authorization
                        : undefined;
                const browserAuthHeader =
                    rawAuthHeader
                    ?? (sessionCookieToken ? `Bearer ${sessionCookieToken}` : undefined);
                let mintedSessionCookie: string | undefined;
                if (browserAuthHeader) {
                    const verification = await verifyRequestPrincipal({
                        request,
                        authorizationHeader: browserAuthHeader,
                        allowLegacyHomeToken: true,
                        readEnv: () => readRequestHomeLoginEligibilityEnv(request),
                    });
                    if (
                        verification.status === "verified"
                        && verification.principal.kind === "account"
                        && verification.principal.authority === "present_user"
                    ) {
                        consentToken = mintConsentToken({
                            ...consent,
                            accountId: verification.principal.accountId,
                            signedCredential: {
                                tokenEpoch: verification.principal.tokenEpoch,
                                signInId: verification.principal.signIn?.id,
                                legacySignIn: verification.principal.legacySignIn,
                            },
                        });
                        if (rawAuthHeader && rawAuthHeader.toLowerCase().startsWith("bearer ")) {
                            const bearerToken = rawAuthHeader.slice("bearer ".length).trim();
                            if (bearerToken.length > 0) {
                                const isHttps = publicBaseUrl.startsWith("https://");
                                const maxAgeSeconds = Math.floor(MCP_OAUTH_AUTH_CODE_TTL_MS / 1000);
                                mintedSessionCookie = `${MCP_OAUTH_SESSION_COOKIE_NAME}=${encodeURIComponent(bearerToken)}; Path=${MCP_OAUTH_AUTHORIZE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${isHttps ? "; Secure" : ""}`;
                            }
                        }
                    }
                }
                let signInUrl: string | undefined;
                if (!consentToken) {
                    const authorizeReturnUrl = appendQueryParams(`${publicBaseUrl}${MCP_OAUTH_AUTHORIZE_PATH}`, {
                        response_type: "code",
                        client_id: query.client_id,
                        redirect_uri: query.redirect_uri,
                        code_challenge: query.code_challenge,
                        code_challenge_method: "S256",
                        scope: consent.scope,
                        resource: consent.resource,
                        ...(query.state !== undefined ? { state: query.state } : {}),
                    });
                    const webappBaseUrl = resolveEffectiveWebappBaseUrl(await readRequestHomeEnv(request));
                    signInUrl = appendQueryParams(webappBaseUrl, { server: publicBaseUrl, returnTo: authorizeReturnUrl });
                }
                if (mintedSessionCookie) {
                    reply.header("set-cookie", mintedSessionCookie);
                }
                return sendMcpOAuthConsentHtml(reply, {
                    ...consent,
                    consentEndpoint: MCP_OAUTH_AUTHORIZE_PATH,
                    ...(consentToken !== undefined ? { consentToken } : {}),
                    ...(signInUrl !== undefined ? { signInUrl } : {}),
                });
            }

            return reply
                .code(200)
                .header("cache-control", "no-store")
                .header("content-type", "application/json; charset=utf-8")
                .send({
                    ...consent,
                    codeChallengeMethod: "S256",
                    consentEndpoint: MCP_OAUTH_AUTHORIZE_PATH,
                });
        },
    );

    // Scoped plugin for POST /oauth/mcp/authorize so browser form submissions
    // (`application/x-www-form-urlencoded`) and JSON API callers share one owner.
    app.register(async (consentScope) => {
        consentScope.addContentTypeParser(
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

        consentScope.post(MCP_OAUTH_CONTINUE_PATH, {
            config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.read") },
        }, async (request, reply) => {
            const body = request.body as { consent_token?: unknown } | undefined;
            const token = typeof body?.consent_token === "string" ? body.consent_token : "";
            const session = token ? pendingConsentSessions.get(digestAuthCode(token)) : undefined;
            if (!session || session.expiresAtMs <= Date.now()) {
                return reply.code(401).header("cache-control", "no-store").send({ error: "Invalid or expired consent session" });
            }
            return sendMcpOAuthConsentHtml(reply, { ...session, consentEndpoint: MCP_OAUTH_AUTHORIZE_PATH, consentToken: token });
        });

        consentScope.post(
            MCP_OAUTH_AUTHORIZE_PATH,
            {
                config: {
                    rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.apiTokens.mutate"),
                },
                preHandler: [
                    async (request, reply) => {
                        if (typeof request.headers.authorization === "string" && request.headers.authorization.length > 0) {
                            await app.authenticate(request, reply);
                            if (reply.sent) return;
                            await requireNonMachinePresentUserSignIn(request, reply);
                            return;
                        }
                        const rawBody = request.body as { consent_token?: unknown } | undefined;
                        const consentToken = typeof rawBody?.consent_token === "string" ? rawBody.consent_token : "";
                        if (!consentToken) {
                            return reply.code(401).send({ error: "Missing authorization header" });
                        }
                        const nowMs = Date.now();
                        deleteExpiredEntries(pendingConsentSessions, nowMs);
                        const tokenKey = digestAuthCode(consentToken);
                        const session = pendingConsentSessions.get(tokenKey);
                        // Single-use: consume immediately to prevent replay.
                        pendingConsentSessions.delete(tokenKey);
                        if (!session || session.expiresAtMs <= nowMs) {
                            return reply.code(401).send({ error: "Invalid or expired consent session" });
                        }
                        const parsedConsentBody = AuthorizeConsentBodySchema.safeParse(request.body);
                        if (!parsedConsentBody.success) {
                            return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization consent payload");
                        }
                        const consentBody = parsedConsentBody.data;
                        const submittedScope = consentBody.scope?.trim() || MCP_OAUTH_DEFAULT_SCOPE;
                        const submittedResource = normalizeOptionalResource(consentBody.resource) ?? session.resource;
                        if (
                            consentBody.client_id !== session.clientId
                            || consentBody.redirect_uri !== session.redirectUri
                            || consentBody.code_challenge !== session.codeChallenge
                            || submittedScope !== session.scope
                            || submittedResource !== session.resource
                            || (consentBody.state ?? undefined) !== session.state
                        ) {
                            return sendOAuthError(reply, 400, "invalid_request", "Consent session parameters do not match");
                        }
                        request.userId = session.accountId;
                        request.authTokenEpoch = session.signedCredential.tokenEpoch;
                        request.authSignInId = session.signedCredential.signInId;
                        request.authLegacySignIn = session.signedCredential.legacySignIn;
                    },
                ],
            },
            async (request, reply) => {
                const parsedBody = AuthorizeConsentBodySchema.safeParse(request.body);
                if (!parsedBody.success) {
                    return sendOAuthError(reply, 400, "invalid_request", "Malformed authorization consent payload");
                }
                const body = parsedBody.data;
                // The consent, its proof and the connection id it proves come together or not at all.
                const consentParts = [body.encrypted_content, body.encrypted_content_proof, body.token_id]
                    .filter(part => part !== undefined).length;
                if (consentParts !== 0 && consentParts !== 3) {
                    return sendOAuthError(reply, 400, "invalid_request", "encrypted_content needs encrypted_content_proof and token_id");
                }
                const isFormRedirect =
                    (typeof request.headers["content-type"] === "string"
                        && request.headers["content-type"].toLowerCase().includes("application/x-www-form-urlencoded"))
                    || (typeof request.headers.accept === "string"
                        && request.headers.accept.toLowerCase().includes("text/html")
                        && !prefersJsonResponse(request));
                if (body.response_type !== undefined && body.response_type !== "code") {
                    return sendOAuthError(reply, 400, "unsupported_response_type", "Only response_type=code is supported");
                }
                if (body.code_challenge_method !== "S256") {
                    return sendOAuthError(reply, 400, "invalid_request", "PKCE code_challenge_method=S256 is required");
                }
                if (!PKCE_CODE_CHALLENGE_PATTERN.test(body.code_challenge)) {
                    return sendOAuthError(reply, 400, "invalid_request", "Invalid PKCE code_challenge");
                }

                const resource = normalizeOptionalResource(body.resource);
                if (body.resource !== undefined && resource === null) {
                    return sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
                }

                const [cimd, publicBaseUrl] = await Promise.all([
                    fetchAndValidateMcpOAuthCimd(body.client_id, dependencies.fetchClientMetadata),
                    resolveRemoteMcpPublicBaseUrl(request, dependencies.resolvePublicBaseUrl),
                ]);
                if (!cimd.ok) {
                    return sendOAuthError(reply, 400, cimd.error, cimd.description);
                }
                if (!isRedirectUriRegistered(cimd.metadata, body.redirect_uri)) {
                    return sendOAuthError(reply, 400, "invalid_request", "redirect_uri is not registered in client metadata");
                }
                if (body.resource !== undefined && !isMcpOAuthResourceAllowedForHome(resource, publicBaseUrl)) {
                    return sendOAuthError(reply, 400, "invalid_target", "Requested resource does not match this Home MCP endpoint");
                }

                if (body.decision === "deny") {
                    const redirectUrl = appendQueryParams(body.redirect_uri, {
                        error: "access_denied",
                        ...(body.state !== undefined ? { state: body.state } : {}),
                    });
                    if (isFormRedirect) {
                        return reply
                            .code(302)
                            .header("cache-control", "no-store")
                            .header("location", redirectUrl)
                            .send();
                    }
                    return reply
                        .code(200)
                        .header("cache-control", "no-store")
                        .send({
                            ...(body.state !== undefined ? { state: body.state } : {}),
                            redirectUrl,
                        });
                }

                const nowMs = Date.now();
                pruneExpiredCodes(pendingCodes, nowMs);

                const code = randomBytes(32).toString("base64url");
                const effectiveResource = resource ?? `${publicBaseUrl}/mcp`;
                const effectiveScope = body.scope?.trim() || MCP_OAUTH_DEFAULT_SCOPE;
                pendingCodes.set(digestAuthCode(code), {
                    accountId: request.userId,
                    signedCredential: {
                        tokenEpoch: request.authTokenEpoch,
                        signInId: request.authSignInId,
                        legacySignIn: request.authLegacySignIn,
                    },
                    clientId: body.client_id,
                    clientName: cimd.clientName,
                    redirectUri: body.redirect_uri,
                    codeChallenge: body.code_challenge,
                    scope: effectiveScope,
                    resource: effectiveResource,
                    grant: body.grant ?? API_TOKEN_FULL_GRANT_V1,
                    ...(body.encrypted_content !== undefined ? { encryptedContent: body.encrypted_content,
                        encryptedContentProof: body.encrypted_content_proof, tokenId: body.token_id } : {}),
                    ...(body.label !== undefined ? { label: body.label } : {}),
                    expiresAtMs: nowMs + MCP_OAUTH_AUTH_CODE_TTL_MS,
                });

                const redirectUrl = appendQueryParams(body.redirect_uri, {
                    code,
                    ...(body.state !== undefined ? { state: body.state } : {}),
                });
                if (isFormRedirect) {
                    return reply
                        .code(302)
                        .header("cache-control", "no-store")
                        .header("location", redirectUrl)
                        .send();
                }
                return reply
                    .code(200)
                    .header("cache-control", "no-store")
                    .send({
                        code,
                        ...(body.state !== undefined ? { state: body.state } : {}),
                        redirectUrl,
                    });
            },
        );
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
                let effectiveLabel = pending.label;
                if (!effectiveLabel) {
                    const defaultLabelValue = `MCP OAuth: ${pending.clientName}`.slice(0, 120);
                    const binding = {
                        entity: "account_api_token" as const,
                        field: "label" as const,
                        id: tokenId,
                    };
                    const accountRow = await db.account.findUnique({
                        where: { id: pending.accountId },
                        select: { encryptionMode: true },
                    });
                    const encryption = accountRow ? resolveEffectiveAccountEncryptionModeFromAccountRow(accountRow) : null;
                    if (!accountRow || encryption?.status !== "ready") {
                        return sendOAuthError(reply, 400, "invalid_grant", "api_token_encryption_not_ready");
                    }
                    if (encryption.mode === "e2ee") {
                        const { recipients, homeId } = await inTx(async tx => ({
                            recipients: await readPrivateLabelRecipientEnvelopeCensusInTx(tx, { ownerAccountId: pending.accountId }),
                            homeId: await readCurrentServerIdentityId(process.env, tx),
                        }), { readOnly: true });
                        if (recipients.length === 0) {
                            return sendOAuthError(reply, 400, "invalid_grant", "api_token_encryption_not_ready");
                        }
                        const random = (length: number) => new Uint8Array(randomBytes(length));
                        const dataKey = random(32);
                        try {
                            const prepared = await sealSavedSecretResourceRecipientEnvelopesV1({
                                recipients,
                                resourceDataKey: dataKey,
                                purpose: "private-label",
                                randomBytes: random,
                                homeId,
                                actor: null,
                                freshKey: true,
                            });
                            if (prepared.length !== recipients.length) {
                                return sendOAuthError(reply, 400, "invalid_grant", "api_token_encryption_not_ready");
                            }
                            effectiveLabel = sealPrivateLabelV1({
                                mode: "e2ee",
                                binding,
                                value: defaultLabelValue,
                                dataKey,
                                recipients: prepared.map(recipient => ({
                                    accountId: recipient.recipientAccountId,
                                    envelope: {
                                        encryptedDataKey: recipient.encryptedDataKey,
                                        recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                                    },
                                })),
                                randomBytes: random,
                            });
                        } catch (error) {
                            if (error instanceof AccountRecipientKeyUnavailableError) {
                                return sendOAuthError(reply, 400, "invalid_grant", "api_token_encryption_not_ready");
                            }
                            throw error;
                        } finally {
                            dataKey.fill(0);
                        }
                    } else {
                        effectiveLabel = sealPrivateLabelV1({
                            mode: "plain",
                            binding,
                            value: defaultLabelValue,
                        });
                    }
                }
                try {
                    const created = await auth.createApiToken(
                        {
                            accountId: pending.accountId,
                            tokenId,
                            signedCredential: pending.signedCredential,
                            label: effectiveLabel,
                            expiresAt,
                            grant: {
                                ...pending.grant,
                                oauth: {
                                    resource: pending.resource,
                                    scope: pending.scope,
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
