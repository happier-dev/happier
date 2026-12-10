import { randomBytes } from "node:crypto";

import { sealBoxBundle, isValidBoxBundlePublicKey } from '@happier-dev/protocol/crypto/boxBundle';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { BOX_BUNDLE_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/boxBundleFormat';
import { type ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { CONNECTED_SERVICE_ERROR_CODES } from '@happier-dev/protocol/connect/connectedServiceErrors';
import { projectConnectedAccountOauthProfileMetadata } from '@happier-dev/protocol/providers/claude/oauth-profile';
import { parseIntEnv } from "@/config/env";
import { assertNonEmptyString } from "./connectValueParsers";
import {
    extractOpenAiCodexAccountId,
    extractOpenAiCodexEmail,
} from "./openaiCodex/openaiCodexIdTokenClaims";
import {
    fetchConnectedServiceOauthEndpoint,
    resolveClaudeSubscriptionOauthClientId,
    resolveClaudeSubscriptionOauthProfileMetadata,
    resolveClaudeSubscriptionOauthTokenUrl,
    resolveOpenAiCodexOauthClientId,
    resolveOpenAiCodexOauthTokenUrl,
} from "./oauthConfig";

const UTF8_ENCODER = new TextEncoder();

export class ConnectedServiceOauthTimeoutError extends Error {
    constructor() {
        super("Token exchange timed out");
        this.name = "ConnectedServiceOauthTimeoutError";
    }
}

export class ConnectedServiceOauthStateMismatchError extends Error {
    constructor() {
        super("OAuth state mismatch");
        this.name = "ConnectedServiceOauthStateMismatchError";
    }
}

export type ConnectedServiceOauthExchangeErrorCode =
    | typeof CONNECTED_SERVICE_ERROR_CODES.oauthExchangeFailed
    | typeof CONNECTED_SERVICE_ERROR_CODES.oauthInvalidGrant
    | typeof CONNECTED_SERVICE_ERROR_CODES.oauthInvalidClient
    | typeof CONNECTED_SERVICE_ERROR_CODES.oauthMissingRefreshToken;

export class ConnectedServiceOauthExchangeError extends Error {
    constructor(
        public readonly errorCode: ConnectedServiceOauthExchangeErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "ConnectedServiceOauthExchangeError";
    }
}

type OauthExchangeInput = Readonly<{
    serviceId: ConnectedServiceId;
    publicKeyB64Url: string;
    code: string;
    verifier: string;
    redirectUri: string;
    state?: string | null;
    now: number;
    fetcher?: typeof fetch;
}>;

type OauthExchangePayload = Readonly<{
    serviceId: ConnectedServiceId;
    accessToken: string;
    refreshToken: string;
    idToken: string | null;
    scope: string | null;
    tokenType: string | null;
    providerEmail: string | null;
    providerAccountId: string | null;
    expiresAt: number | null;
    raw: unknown;
}>;

type SupportedConnectedServiceOauthExchangeId = "openai-codex" | "claude-subscription";

type ConnectedServiceOauthExchangeHandler = (params: Readonly<{
    code: string;
    verifier: string;
    redirectUri: string;
    state?: string | null;
    now: number;
    fetcher: typeof fetch;
}>) => Promise<OauthExchangePayload>;

function parseRecipientPublicKey(publicKeyB64Url: string): Uint8Array {
    const bytes = decodeBase64(publicKeyB64Url, "base64url");
    if (bytes.length !== BOX_BUNDLE_PUBLIC_KEY_BYTES || !isValidBoxBundlePublicKey(bytes)) {
        throw new Error("Invalid publicKey");
    }
    return bytes;
}

function resolveOauthExchangeTimeoutMs(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(env.HAPPIER_CONNECTED_SERVICES_OAUTH_EXCHANGE_TIMEOUT_MS, 10_000, { min: 1_000, max: 60_000 });
}

function createFetchWithTimeout(fetcher: typeof fetch, timeoutMs: number): typeof fetch {
    return async (input: any, init?: any) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetcher(input, { ...(init ?? {}), signal: controller.signal });
        } catch (error) {
            const name = error && typeof error === "object" && "name" in (error as any) ? String((error as any).name) : "";
            if (name === "AbortError") {
                throw new ConnectedServiceOauthTimeoutError();
            }
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    };
}

const CONNECTED_SERVICE_OAUTH_EXCHANGE_BLOCKED_REASON_BY_SERVICE_ID = {
    anthropic: "Anthropic OAuth exchange is not supported. Use an API key instead.",
    gemini: "Gemini OAuth exchange is not supported. Use an API key or Vertex credentials instead.",
    openai: "OpenAI API key service does not support OAuth exchange.",
} as const satisfies Readonly<Record<"anthropic" | "gemini" | "openai", string>>;

export function resolveConnectedServiceOauthExchangeBlockedReason(serviceId: ConnectedServiceId): string | null {
    return serviceId in CONNECTED_SERVICE_OAUTH_EXCHANGE_BLOCKED_REASON_BY_SERVICE_ID
        ? CONNECTED_SERVICE_OAUTH_EXCHANGE_BLOCKED_REASON_BY_SERVICE_ID[serviceId as keyof typeof CONNECTED_SERVICE_OAUTH_EXCHANGE_BLOCKED_REASON_BY_SERVICE_ID]
        : null;
}

async function exchangeOpenAiCodex(params: Readonly<{
    code: string;
    verifier: string;
    redirectUri: string;
    now: number;
    fetcher: typeof fetch;
}>): Promise<OauthExchangePayload> {
    const clientId = resolveOpenAiCodexOauthClientId(process.env);
    const tokenUrl = resolveOpenAiCodexOauthTokenUrl(process.env);

    const response = await params.fetcher(tokenUrl, {
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            code: params.code,
            code_verifier: params.verifier,
            redirect_uri: params.redirectUri,
        }),
    });
    if (!response.ok) {
        throw new Error(`Token exchange failed: ${response.status}`);
    }

    const json = (await response.json()) as any;
    const idToken = typeof json?.id_token === "string" ? json.id_token : null;
    const accessToken = typeof json?.access_token === "string" ? json.access_token : idToken;
    const refreshToken = assertNonEmptyString(json?.refresh_token, "refresh_token");
    const providerAccountId = extractOpenAiCodexAccountId(idToken);
    const providerEmail = extractOpenAiCodexEmail(idToken);

    const expiresIn = Number.isFinite(json?.expires_in) ? Number(json.expires_in) : NaN;
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? params.now + Math.trunc(expiresIn) * 1000 : null;

    return {
        serviceId: "openai-codex",
        accessToken: assertNonEmptyString(accessToken, "access_token"),
        refreshToken,
        idToken,
        scope: null,
        tokenType: null,
        providerEmail,
        providerAccountId,
        expiresAt,
        raw: json,
    };
}

async function exchangeClaudeSubscription(params: Readonly<{
    code: string;
    verifier: string;
    redirectUri: string;
    state: string;
    now: number;
    fetcher: typeof fetch;
}>): Promise<OauthExchangePayload> {
    const clientId = resolveClaudeSubscriptionOauthClientId(process.env);
    const tokenUrl = resolveClaudeSubscriptionOauthTokenUrl(process.env);

    const response = await params.fetcher(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            grant_type: "authorization_code",
            code: params.code,
            redirect_uri: params.redirectUri,
            client_id: clientId,
            code_verifier: params.verifier,
            state: params.state,
        }),
    });
    if (!response.ok) {
        throw new Error(`Token exchange failed: ${response.status}`);
    }

    const json = (await response.json()) as any;
    const accessToken = assertNonEmptyString(json?.access_token, "access_token");
    const refreshToken = assertNonEmptyString(json?.refresh_token, "refresh_token");
    const expiresIn = Number.isFinite(json?.expires_in) ? Number(json.expires_in) : NaN;
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? params.now + Math.trunc(expiresIn) * 1000 : null;

    const providerEmail = typeof json?.account?.email_address === "string" ? json.account.email_address : null;
    const providerAccountId = typeof json?.account?.uuid === "string" ? json.account.uuid : null;
    const raw = await (async () => {
        const profileMetadata =
            resolveClaudeSubscriptionOauthProfileMetadata();
        let profileResponse: Response;
        try {
            profileResponse = await params.fetcher(profileMetadata.endpointUrl, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    ...profileMetadata.headers,
                },
            });
        } catch {
            return null;
        }
        if (profileResponse.status === 401) {
            throw new Error("Claude OAuth access-token verification failed (401)");
        }
        if (!profileResponse.ok) return null;
        try {
            return projectConnectedAccountOauthProfileMetadata({
                projection: profileMetadata.projection,
                value: await profileResponse.json(),
            });
        } catch {
            return null;
        }
    })();

    return {
        serviceId: "claude-subscription",
        accessToken,
        refreshToken,
        idToken: null,
        scope: typeof json?.scope === "string" ? json.scope : null,
        tokenType: typeof json?.token_type === "string" ? json.token_type : null,
        providerEmail,
        providerAccountId,
        expiresAt,
        raw,
    };
}

const CONNECTED_SERVICE_OAUTH_EXCHANGE_HANDLERS = {
    "openai-codex": exchangeOpenAiCodex,
    "claude-subscription": async (params) => {
        const state = typeof params.state === "string" ? params.state.trim() : "";
        if (!state) throw new ConnectedServiceOauthStateMismatchError();
        return await exchangeClaudeSubscription({
            code: params.code,
            verifier: params.verifier,
            redirectUri: params.redirectUri,
            state,
            now: params.now,
            fetcher: params.fetcher,
        });
    },
} as const satisfies Readonly<Record<SupportedConnectedServiceOauthExchangeId, ConnectedServiceOauthExchangeHandler>>;

function resolveConnectedServiceOauthExchangeHandler(serviceId: ConnectedServiceId): ConnectedServiceOauthExchangeHandler | null {
    return (CONNECTED_SERVICE_OAUTH_EXCHANGE_HANDLERS as Partial<Record<ConnectedServiceId, ConnectedServiceOauthExchangeHandler>>)[serviceId] ?? null;
}

export async function exchangeConnectedServiceOauthTokens(params: OauthExchangeInput): Promise<Readonly<{
    bundleB64Url: string;
}>> {
    const baseFetcher = params.fetcher ?? fetchConnectedServiceOauthEndpoint;
    const timeoutMs = resolveOauthExchangeTimeoutMs(process.env);
    const fetcher = createFetchWithTimeout(baseFetcher, timeoutMs);
    const recipientPublicKey = parseRecipientPublicKey(params.publicKeyB64Url);

    const payload = await (async () => {
        const handler = resolveConnectedServiceOauthExchangeHandler(params.serviceId);
        if (handler) {
            return await handler({
                code: params.code,
                verifier: params.verifier,
                redirectUri: params.redirectUri,
                state: params.state ?? null,
                now: params.now,
                fetcher,
            });
        }

        const blockedReason = resolveConnectedServiceOauthExchangeBlockedReason(params.serviceId);
        if (blockedReason) {
            throw new Error(blockedReason);
        }

        throw new Error("Unsupported connected service");
    })();

    const plaintext = UTF8_ENCODER.encode(JSON.stringify(payload));
    const bundle = sealBoxBundle({
        plaintext,
        recipientPublicKey,
        randomBytes: (length) => randomBytes(length),
    });

    return { bundleB64Url: encodeBase64(bundle, "base64url") };
}
