import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod/mini";

import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from "@/modules/serverKeyring";

import { matchMcpOAuthCallback, parseMcpOAuthCallback, type McpOAuthCallback } from "./mcpOAuthCallback";
import {
    fetchAndValidateMcpOAuthCimd,
    readUnsupportedMcpOAuthFlow,
    type FetchMcpOAuthClientMetadata,
} from "./mcpOAuthCimd";

/**
 * A registered client ID carries its own registration: `<prefix><payload>.<mac>`.
 * The Home stores nothing. The prefix can never be an HTTPS metadata address, so an
 * ID with it is either one this Home issued or `invalid_client`, and is never fetched.
 * The MAC covers the purpose and version, the issuer and the exact payload text.
 */
const REGISTERED_CLIENT_ID_PREFIX = "happier-mcp-v1.";
const REGISTRATION_PURPOSE = "mcp-oauth-dcr.v1";
const readPurposeKeys = createServerAuthPurposeKeyReader(REGISTRATION_PURPOSE);

const RegistrationPayloadSchema = z.object({
    name: z.optional(z.string()),
    redirect_uris: z.array(z.string()),
});

const RegistrationRequestSchema = z.object({
    redirect_uris: z.array(z.string()).check(z.minLength(1)),
    client_name: z.optional(z.string()),
    grant_types: z.optional(z.array(z.string())),
    response_types: z.optional(z.array(z.string())),
    token_endpoint_auth_method: z.optional(z.string()),
});

type RegistrationError = Readonly<{ ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string }>;

function computeRegistrationMac(key: Buffer | string, issuer: string, payload: string): Buffer {
    return createHmac("sha256", key).update(JSON.stringify([REGISTRATION_PURPOSE, issuer, payload]), "utf8").digest();
}

function cleanMcpOAuthClientName(raw: string | undefined): string {
    return (raw ?? "").replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim()
        .slice(0, 120).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
}

/** Registers a public authorization-code client (RFC 7591). Other requested metadata is ignored. */
export function registerMcpOAuthClient(body: unknown, issuer: string) {
    const parsed = RegistrationRequestSchema.safeParse(body);
    if (!parsed.success) {
        const callbacks = parsed.error.issues.some((issue) => issue.path[0] === "redirect_uris");
        return { ok: false, error: callbacks ? "invalid_redirect_uri" : "invalid_client_metadata",
            description: "Malformed client registration" } satisfies RegistrationError;
    }
    const metadata = parsed.data;
    if (metadata.redirect_uris.some((uri) => parseMcpOAuthCallback(uri) === null)) {
        return { ok: false, error: "invalid_redirect_uri",
            description: "redirect_uris must be HTTPS or HTTP loopback callbacks" } satisfies RegistrationError;
    }
    const unsupported = readUnsupportedMcpOAuthFlow(metadata)
        ?? ((metadata.token_endpoint_auth_method ?? "none") === "none" ? null : "Only public clients (none) are supported");
    if (unsupported) return { ok: false, error: "invalid_client_metadata", description: unsupported } satisfies RegistrationError;

    const name = cleanMcpOAuthClientName(metadata.client_name) || undefined;
    const key = readPurposeKeys()?.active ?? readLegacyServerMasterSecret(process.env);
    if (!key) throw new Error("Home has no signing key for MCP client registration");
    const payload = Buffer.from(JSON.stringify({ name, redirect_uris: metadata.redirect_uris }), "utf8").toString("base64url");
    return {
        ok: true as const,
        client: {
            client_id: `${REGISTERED_CLIENT_ID_PREFIX}${payload}.${computeRegistrationMac(key, issuer, payload).toString("base64url")}`,
            ...(name ? { client_name: name } : {}),
            redirect_uris: metadata.redirect_uris,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        },
    };
}

function readRegisteredClient(clientId: string, issuer: string): z.infer<typeof RegistrationPayloadSchema> | null {
    const [payload, mac, ...rest] = clientId.slice(REGISTERED_CLIENT_ID_PREFIX.length).split(".");
    if (!payload || !mac || rest.length > 0) return null;
    const presented = Buffer.from(mac, "utf8");
    const matches = (key: Buffer | string) => {
        const expected = Buffer.from(computeRegistrationMac(key, issuer, payload).toString("base64url"), "utf8");
        return expected.length === presented.length && timingSafeEqual(expected, presented);
    };
    const keys = readPurposeKeys();
    const legacy = readLegacyServerMasterSecret(process.env);
    if (![...(keys ? [keys.active, ...keys.previous] : []), ...(legacy ? [legacy] : [])].some(matches)) return null;
    // Only text this Home signed is decoded.
    return RegistrationPayloadSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
}

export type McpOAuthClientResolution =
    | Readonly<{ ok: true; clientName: string; callback: McpOAuthCallback }>
    | Readonly<{ ok: false; error: "invalid_client" | "invalid_request"; description: string; reason?: "client_metadata_timeout" }>;

/** The one resolver for registered and Client ID Metadata Document clients. */
export async function resolveMcpOAuthClient(params: Readonly<{
    clientId: string;
    redirectUri: string;
    issuer: string;
    fetchClientMetadata?: FetchMcpOAuthClientMetadata;
}>): Promise<McpOAuthClientResolution> {
    let redirectUris: readonly string[];
    let name: string | undefined;
    let nameFallback: string | undefined;
    if (params.clientId.startsWith(REGISTERED_CLIENT_ID_PREFIX)) {
        const registered = readRegisteredClient(params.clientId, params.issuer);
        if (!registered) {
            return { ok: false, error: "invalid_client",
                description: "This Home does not recognize the app's registration. Remove this connection in the app and add it again." };
        }
        ({ name, redirect_uris: redirectUris } = registered);
    } else {
        const cimd = await fetchAndValidateMcpOAuthCimd(params.clientId, params.fetchClientMetadata);
        if (!cimd.ok) return cimd;
        ({ client_name: name, redirect_uris: redirectUris } = cimd.metadata);
        nameFallback = new URL(params.clientId).hostname;
    }
    const callback = matchMcpOAuthCallback(redirectUris, params.redirectUri);
    if (!callback) return { ok: false, error: "invalid_request", description: "redirect_uri is not registered in client metadata" };
    return { ok: true, callback, clientName: cleanMcpOAuthClientName(name) || cleanMcpOAuthClientName(nameFallback ?? callback.host) };
}
