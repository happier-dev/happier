import { createHash, timingSafeEqual } from "node:crypto";

import { z } from "zod/mini";

import { isLoopbackHostname } from "@happier-dev/protocol/server/urls/loopbackHostname";

import { isGloballyRoutableAddress, parseIpAddress } from "@/app/net/addressPolicy";
import { createOutboundIdentityFetch } from "@/app/net/outboundIdentityFetch";
import {
    evaluateOutboundUrl,
    IDENTITY_ENDPOINT_MAX_HEADER_BYTES,
    normalizeOutboundHostname,
    OutboundIdentityEndpointError,
    type OutboundIdentityNetworkPolicy,
} from "@/app/net/outboundIdentityNetworkPolicy";
import { debug } from "@/utils/logging/log";

/** A client metadata document, fetched (CIMD) or posted (dynamic registration). */
export const CIMD_MAX_RESPONSE_BYTES = 64 * 1024;
const CIMD_FETCH_TIMEOUT_MS = 5_000;

export const CIMD_OUTBOUND_NETWORK_POLICY: OutboundIdentityNetworkPolicy = Object.freeze({
    address: Object.freeze({ kind: "publicOnly" as const }),
    allowedPorts: Object.freeze([443]),
    allowLoopbackHttp: false,
    maxResponseBytes: CIMD_MAX_RESPONSE_BYTES,
    maxHeaderBytes: IDENTITY_ENDPOINT_MAX_HEADER_BYTES,
    timeoutMs: CIMD_FETCH_TIMEOUT_MS,
});

export const PKCE_CODE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
export const PKCE_CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9\-_]{43,128}$/;

export const McpOAuthClientMetadataDocumentSchema = z.object({
    client_id: z.string().check(z.minLength(1)),
    client_name: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
    redirect_uris: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.maxLength(32)),
    grant_types: z.optional(z.array(z.string())),
    response_types: z.optional(z.array(z.string())),
    token_endpoint_auth_method: z.optional(z.string()),
    token_endpoint_auth_methods_supported: z.optional(z.array(z.string())),
});

export type McpOAuthClientMetadataDocument = z.infer<typeof McpOAuthClientMetadataDocumentSchema>;

export type FetchMcpOAuthClientMetadata = (clientIdUrl: string) => Promise<unknown>;

export type CimdValidationResult =
    | Readonly<{ ok: true; metadata: McpOAuthClientMetadataDocument }>
    | Readonly<{ ok: false; error: "invalid_client"; description: string; reason?: "client_metadata_timeout" }>;

/**
 * Validates an MCP OAuth 2.1 CIMD `client_id` URL per draft-parecki-oauth-client-id-metadata-document
 * and Happier's canonical `publicOnly` outbound network policy.
 */
export function validateCimdClientIdUrl(
    rawClientId: string,
): Readonly<{ ok: true; url: URL }> | Readonly<{ ok: false; description: string }> {
    const trimmed = rawClientId.trim();
    if (!trimmed || trimmed !== rawClientId) {
        return { ok: false, description: "client_id must be a canonical HTTPS metadata URL" };
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { ok: false, description: "client_id must be a valid HTTPS URL" };
    }

    if (parsed.protocol !== "https:") {
        return { ok: false, description: "client_id must use the https scheme" };
    }

    const urlDecision = evaluateOutboundUrl(CIMD_OUTBOUND_NETWORK_POLICY, parsed);
    if (!urlDecision.allowed) {
        return { ok: false, description: urlDecision.reason };
    }

    // Require a non-empty, non-root path without dot-segments (CIMD §4).
    const rawPathname = parsed.pathname;
    if (!rawPathname || rawPathname === "/") {
        return { ok: false, description: "client_id URL must contain a non-root path" };
    }
    const segments = rawPathname.split("/");
    if (segments.some((segment) => segment === "." || segment === "..")) {
        return { ok: false, description: "client_id URL path must not contain dot-segments" };
    }

    // Reject loopback hostnames and non-globally-routable IP literals before any outbound fetch.
    const normalizedHost = normalizeOutboundHostname(parsed.hostname);
    if (isLoopbackHostname(normalizedHost)) {
        return { ok: false, description: "client_id must not target a loopback host" };
    }
    const literalIp = parseIpAddress(normalizedHost);
    if (literalIp !== null && !isGloballyRoutableAddress(literalIp)) {
        return { ok: false, description: "client_id must not target a private or non-routable IP" };
    }

    return { ok: true, url: parsed };
}

async function defaultFetchCimdDocument(clientIdUrl: string): Promise<unknown> {
    const outbound = createOutboundIdentityFetch({
        policy: CIMD_OUTBOUND_NETWORK_POLICY,
    });
    try {
        const response = await outbound.fetch(clientIdUrl, {
            method: "GET",
            headers: {
                accept: "application/json",
            },
        });
        if (!response.ok) {
            throw new Error(`CIMD metadata fetch returned HTTP ${response.status}`);
        }
        return await response.json();
    } finally {
        await outbound.close();
    }
}

/** Home issues authorization codes only. A client may list other grants and response types beside them. */
export function readUnsupportedMcpOAuthFlow(
    metadata: Readonly<{ grant_types?: readonly string[]; response_types?: readonly string[] }>,
): string | null {
    if (metadata.grant_types && !metadata.grant_types.includes("authorization_code")) {
        return "Client metadata does not allow authorization_code grant";
    }
    if (metadata.response_types && !metadata.response_types.includes("code")) {
        return "Client metadata does not allow code response_type";
    }
    return null;
}

export async function fetchAndValidateMcpOAuthCimd(
    clientId: string,
    fetchClientMetadata?: FetchMcpOAuthClientMetadata,
): Promise<CimdValidationResult> {
    const urlCheck = validateCimdClientIdUrl(clientId);
    if (!urlCheck.ok) {
        return { ok: false, error: "invalid_client", description: urlCheck.description };
    }

    let rawDoc: unknown;
    try {
        rawDoc = fetchClientMetadata
            ? await fetchClientMetadata(clientId)
            : await defaultFetchCimdDocument(clientId);
    } catch (error) {
        const denial = error instanceof OutboundIdentityEndpointError ? error : null;
        if (denial) {
            debug({ code: denial.code, reason: denial.reason }, "CIMD metadata fetch refused");
        }
        return {
            ok: false,
            error: "invalid_client",
            description: "Unable to fetch client metadata document",
            ...(denial?.code === "outbound_timeout" ? { reason: "client_metadata_timeout" } : {}),
        };
    }

    const parsedDoc = McpOAuthClientMetadataDocumentSchema.safeParse(rawDoc);
    if (!parsedDoc.success) {
        return {
            ok: false,
            error: "invalid_client",
            description: "Client metadata document is malformed",
        };
    }

    const metadata = parsedDoc.data;
    if (metadata.client_id !== clientId) {
        return {
            ok: false,
            error: "invalid_client",
            description: "Client metadata client_id does not match requested client_id",
        };
    }
    const unsupportedFlow = readUnsupportedMcpOAuthFlow(metadata);
    if (unsupportedFlow) {
        return { ok: false, error: "invalid_client", description: unsupportedFlow };
    }
    const allowsPublicClient = metadata.token_endpoint_auth_methods_supported !== undefined
        ? metadata.token_endpoint_auth_methods_supported.includes("none")
        : (metadata.token_endpoint_auth_method ?? "none") === "none";
    if (!allowsPublicClient) {
        return {
            ok: false,
            error: "invalid_client",
            description: "Client metadata must allow the public token endpoint authentication method (none)",
        };
    }

    return { ok: true, metadata };
}

/**
 * Verifies PKCE S256 per RFC 7636 §4.6 using constant-time comparison.
 */
export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
    if (!PKCE_CODE_VERIFIER_PATTERN.test(codeVerifier)) {
        return false;
    }
    if (!PKCE_CODE_CHALLENGE_PATTERN.test(codeChallenge)) {
        return false;
    }
    const computed = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
    const a = Buffer.from(computed, "ascii");
    const b = Buffer.from(codeChallenge, "ascii");
    if (a.length !== b.length) {
        return false;
    }
    return timingSafeEqual(a, b);
}
