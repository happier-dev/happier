import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1 } from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { setArtifactAccessGrantInTx } from "@/app/artifacts/artifactAccessService";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import * as databaseTransactions from "@/storage/inTx";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKEN_CHILDREN_REVOKE_HTTP_PATH_V1,
    ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
} from "@happier-dev/protocol/auth/accountApiTokens";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ACCOUNT_PLAN_GET_ACTION_ID } from "@happier-dev/protocol/actions/actionIds";
import * as actionInputJsonSchema from "@happier-dev/protocol/actions/actionInputJsonSchema";
import { listActionSpecMcpToolBindings } from "@happier-dev/protocol/actions/actionSpecs";
import { prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { McpOAuthWebConsentRefusalV1Schema } from "@happier-dev/protocol/mcp/mcpOAuthWebConsentV1";

import { auth } from "@/app/auth/auth";
import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { resolveRateLimitEnvKeysForId } from "@/app/api/utils/apiRateLimitDefaults";
import { enableApiRateLimits } from "@/app/api/utils/apiRateLimitPolicy";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { db } from "@/storage/db";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { databaseLatch } from "@/testkit/postgresAccountCursorContention";

import {
    registerRemoteMcpRoutes,
    type RegisterRemoteMcpRoutesDependencies,
} from "./registerRemoteMcpRoutes";

function createPkcePair(): Readonly<{ codeVerifier: string; codeChallenge: string }> {
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    return { codeVerifier, codeChallenge };
}

function nativeClientAuthorizePath(clientId: string, callback: string): string {
    const { codeChallenge } = createPkcePair();
    return `/oauth/mcp/authorize?${new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: callback,
        code_challenge: codeChallenge, code_challenge_method: "S256",
        resource: "https://home.happier.example/mcp",
    })}`;
}

function createTestApp(dependencies: RegisterRemoteMcpRoutesDependencies = {}, rateLimits = false): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    if (rateLimits) {
        typed.register(async (scope) => {
            await enableApiRateLimits(scope, process.env);
            registerRemoteMcpRoutes(scope, dependencies);
        });
    } else {
        registerRemoteMcpRoutes(typed, dependencies);
    }
    return typed;
}

function findMcpToolNameForActionId(actionId: string): string {
    const entry = listActionSpecMcpToolBindings().find(([, id]) => id === actionId);
    if (!entry) {
        throw new Error(`No MCP tool binding found for actionId: ${actionId}`);
    }
    return entry[0];
}

const REGISTRATION_HOME = "https://home.happier.example";
const REGISTERED_LOOPBACK = "http://127.0.0.1:4827/callback?source=native";

function publicClientOAuthParams(
    clientId: string,
    callback: string,
    codeChallenge = createPkcePair().codeChallenge,
    state = "native-flow",
): URLSearchParams {
    return new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: callback,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        state,
        resource: `${REGISTRATION_HOME}/mcp`,
    });
}

async function registerNativeClient(app: AppFastify): Promise<string> {
    const response = await app.inject({
        method: "POST",
        url: "/oauth/mcp/register",
        payload: { client_name: "Local assistant", redirect_uris: [REGISTERED_LOOPBACK] },
    });
    expect(response.statusCode).toBe(201);
    const { client_id: clientId } = response.json<{ client_id: string }>();
    expect(clientId).toEqual(expect.any(String));
    return clientId;
}

const VALID_CLIENT_ID = "https://claude.ai/oauth/mcp/client-metadata.json";
const VALID_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

const VALID_CIMD_DOCUMENT = {
    client_id: VALID_CLIENT_ID,
    client_name: "Claude.ai",
    redirect_uris: [VALID_REDIRECT_URI],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
};

it("returns the same public CIMD refusal for distinct resolution failures", async () => {
    const { OutboundIdentityEndpointError } = await import("@/app/net/outboundIdentityNetworkPolicy");
    const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
    const app = createTestApp({ oauth: { fetchClientMetadata, resolvePublicBaseUrl: () => REGISTRATION_HOME } });
    await app.ready();
    try {
        const { codeChallenge } = createPkcePair();
        const request = {
            method: "GET" as const,
            headers: { accept: "application/json" },
            url: `/oauth/mcp/authorize?${new URLSearchParams({
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge: codeChallenge,
                code_challenge_method: "S256",
            })}`,
        };
        expect((await app.inject(request)).statusCode).toBe(200);

        fetchClientMetadata.mockRejectedValueOnce(
            new OutboundIdentityEndpointError("outbound_address_forbidden", VALID_CLIENT_ID, "resolved address is not public unicast"),
        ).mockRejectedValueOnce(
            new OutboundIdentityEndpointError("outbound_dns_unresolved", VALID_CLIENT_ID, "hostname could not be resolved"),
        );
        const forbidden = await app.inject(request);
        const unresolved = await app.inject(request);

        expect(forbidden.statusCode).toBe(400);
        expect(unresolved.statusCode).toBe(400);
        expect(forbidden.json()).toMatchObject({ error: "invalid_client" });
        expect(unresolved.json()).toEqual(forbidden.json());
        expect(forbidden.json()).toEqual({
            error: "invalid_client",
            error_description: "Unable to fetch client metadata document",
        });
    } finally {
        await app.close();
    }
});

describe("Remote Home MCP OAuth 2.1 + PKCE + CIMD (integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-remote-mcp-oauth-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example",
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.repeatKey.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            // Home writes the Inbox notice of a new sign-in after the sign-in itself, so one can still arrive here.
            () => vi.waitFor(async () => { await db.artifact.deleteMany(); await db.account.deleteMany(); }),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    // First in this file: the prepared list lasts as long as the process.
    it("prepares the tool list once a signed-in person opens the consent page", async () => {
        const project = vi.spyOn(actionInputJsonSchema, "zodSchemaToJsonSchemaObject");
        const account = await db.account.create({ data: { publicKey: `pk-tool-list-${randomUUID()}` } });
        const person = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        try {
            const url = `/oauth/mcp/authorize?${publicClientOAuthParams(VALID_CLIENT_ID, VALID_REDIRECT_URI)}&resume=1`;
            expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
            expect(project).not.toHaveBeenCalled();
            const opened = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${person}` } });
            expect(opened.statusCode, opened.body).toBe(200);
            // The page answers without waiting for the list.
            await vi.waitFor(() => expect(project).toHaveBeenCalled(), { timeout: 10_000 });
        } finally {
            await app.close();
        }
    });

    it.each([
        ["Codex 0.177.3", "codex-0.177.3-cimd.json", "http://127.0.0.1"],
        ["Claude Code 2.1.346", "claude-code-2.1.346-cimd.json", "http://localhost"],
    ])("accepts the native port omitted by the published %s client document", async (_, file, origin) => {
        // Public metadata responses captured from the addresses embedded in these builds.
        const document = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8")) as {
            client_id: string;
            redirect_uris: readonly string[];
        };
        const fetchClientMetadata = vi.fn(async () => document);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        try {
            const authorize = (uri: string) => app.inject({
                method: "GET", url: nativeClientAuthorizePath(document.client_id, uri),
                headers: { accept: "application/json" },
            });
            const registeredCallback = `${origin}/callback`;
            expect(document.redirect_uris).toContain(registeredCallback);
            expect((await authorize(registeredCallback)).statusCode).toBe(200);
            const presentedCallback = `${origin}:4828/callback`;
            const response = await authorize(presentedCallback);
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ redirectUri: presentedCallback });
            expect(fetchClientMetadata).toHaveBeenLastCalledWith(document.client_id);
        } finally {
            await app.close();
        }
    });

    it.each(["localhost", "127.0.0.1", "[::1]"])("permits only the port to change on a %s native HTTP callback", async (host) => {
        const httpsCallback = `https://${host}:4827/callback%2Freturn?source=native`;
        const app = createTestApp({ oauth: {
            fetchClientMetadata: async () => ({ ...VALID_CIMD_DOCUMENT,
                redirect_uris: [`http://${host}:4827/callback%2Freturn?source=native`, httpsCallback],
            }),
        } });
        try {
            const authorize = (callback: string) => app.inject({
                method: "GET", url: nativeClientAuthorizePath(VALID_CLIENT_ID, callback),
                headers: { accept: "application/json" },
            });
            const presented = `http://${host}:4828/callback%2Freturn?source=native`;
            const admitted = await authorize(presented);
            expect(admitted.statusCode).toBe(200);
            expect(admitted.json()).toMatchObject({ redirectUri: presented });
            expect((await authorize(httpsCallback)).statusCode).toBe(200);
            for (const otherCallback of [
                `https://${host}:4828/callback%2Freturn?source=native`,
                `http://${host === "localhost" ? "127.0.0.1" : "localhost"}:4828/callback%2Freturn?source=native`,
                `http://${host}:4828/callback%2freturn?source=native`,
                `http://${host}:4828/callback%2Freturn?source=other`,
            ]) {
                const refused = await authorize(otherCallback);
                expect(refused.statusCode).toBe(400);
                expect(refused.headers.location).toBeUndefined();
            }
        } finally {
            await app.close();
        }
    });

    it("refuses malformed callback text even when the CIMD lists it verbatim", async () => {
        const callbacks = [
            "http://127.1/callback",
            "http://2130706433/callback",
            "http://%6cocalhost/callback",
            "http://localhost:65536/callback",
            "http://localhost\\callback",
            "http://local\thost/callback",
            " https://assistant.example/callback",
            "https://identity@assistant.example/callback",
            "https://assistant.example/callback#",
        ];
        const app = createTestApp({ oauth: {
            fetchClientMetadata: async () => ({ ...VALID_CIMD_DOCUMENT, redirect_uris: callbacks }),
        } });
        try {
            for (const callback of callbacks) {
                const response = await app.inject({
                    method: "GET", url: nativeClientAuthorizePath(VALID_CLIENT_ID, callback),
                    headers: { accept: "application/json" },
                });
                expect(response.statusCode).toBe(400);
                expect(response.json()).toMatchObject({ error: "invalid_request" });
                expect(response.headers.location).toBeUndefined();
            }
        } finally {
            await app.close();
        }
    });

    it("serves RFC 9728 and RFC 8414 metadata, the public Server Card, and 401 WWW-Authenticate on POST /mcp", async () => {
        const app = createTestApp();
        await app.ready();
        try {
            const prm = await app.inject({
                method: "GET",
                url: "/.well-known/oauth-protected-resource",
            });
            expect(prm.statusCode).toBe(200);
            expect(prm.headers["content-type"]).toContain("application/json");
            expect(prm.json()).toMatchObject({
                resource: "https://home.happier.example/mcp",
                authorization_servers: ["https://home.happier.example"],
                bearer_methods_supported: ["header"],
                scopes_supported: expect.arrayContaining(["mcp:tools"]),
            });

            const prmSubpath = await app.inject({
                method: "GET",
                url: "/.well-known/oauth-protected-resource/mcp",
            });
            expect(prmSubpath.statusCode).toBe(200);
            expect(prmSubpath.json()).toEqual(prm.json());

            const asMeta = await app.inject({
                method: "GET",
                url: "/.well-known/oauth-authorization-server",
            });
            expect(asMeta.statusCode).toBe(200);
            expect(asMeta.headers["content-type"]).toContain("application/json");
            expect(asMeta.json()).toMatchObject({
                issuer: "https://home.happier.example",
                authorization_endpoint: "https://home.happier.example/oauth/mcp/authorize",
                token_endpoint: "https://home.happier.example/oauth/mcp/token",
                response_types_supported: ["code"],
                grant_types_supported: ["authorization_code", "refresh_token"],
                code_challenge_methods_supported: ["S256"],
                token_endpoint_auth_methods_supported: ["none"],
                client_id_metadata_document_supported: true,
            });

            const serverCard = await app.inject({
                method: "GET",
                url: "/.well-known/mcp/server-card.json",
            });
            expect(serverCard.statusCode).toBe(200);
            expect(serverCard.json()).toMatchObject({
                remotes: [{ type: "streamable-http", url: "https://home.happier.example/mcp" }],
            });

            const unauthMcp = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                payload: { jsonrpc: "2.0", id: 1, method: "server/discover" },
            }));
            expect(unauthMcp.statusCode).toBe(401);
            expect(unauthMcp.headers["www-authenticate"]).toBe(
                'Bearer resource_metadata="https://home.happier.example/.well-known/oauth-protected-resource"',
            );
        } finally {
            await app.close();
        }
    });

    it("advertises and creates a public authorization-code registration without granting Account access", async () => {
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const discovery = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
            expect(discovery.statusCode).toBe(200);
            expect(discovery.json()).toMatchObject({ registration_endpoint: `${REGISTRATION_HOME}/oauth/mcp/register` });
            const registrationEndpoint = new URL(discovery.json().registration_endpoint);
            const response = await app.inject({
                method: "POST",
                url: registrationEndpoint.pathname,
                headers: { "content-type": "application/json" },
                // rmcp register_client at 088185a77dec42396f1cce65265042307b4a6ae0
                // serializes these fields for the native public client with requested scopes.
                payload: JSON.stringify({
                    client_name: "Local assistant",
                    redirect_uris: [REGISTERED_LOOPBACK],
                    grant_types: ["authorization_code", "refresh_token"],
                    token_endpoint_auth_method: "none",
                    response_types: ["code"],
                    scope: "mcp:tools",
                    application_type: "native",
                }),
            });
            expect(response.statusCode).toBe(201);
            expect(response.json()).toMatchObject({
                client_id: expect.any(String),
                client_name: "Local assistant",
                redirect_uris: [REGISTERED_LOOPBACK],
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
            });
            expect(response.json()).not.toHaveProperty("client_secret");
            expect(response.json()).not.toHaveProperty("registration_access_token");
            expect(fetchClientMetadata).not.toHaveBeenCalled();
            expect(await db.accountApiToken.count()).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("selects the grants it supports when registration lists additional grant and response types", async () => {
        const app = createTestApp();
        try {
            const response = await app.inject({
                method: "POST",
                url: "/oauth/mcp/register",
                payload: {
                    redirect_uris: [REGISTERED_LOOPBACK],
                    grant_types: ["urn:example:grant", "authorization_code"],
                    response_types: ["token", "code"],
                },
            });
            expect(response.statusCode).toBe(201);
            expect(response.json()).toMatchObject({ grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] });
        } finally {
            await app.close();
        }
    });

    it.each([
        { metadata: { redirect_uris: [] }, error: "invalid_redirect_uri" },
        { metadata: { redirect_uris: ["http://assistant.example/callback"] }, error: "invalid_redirect_uri" },
        { metadata: { redirect_uris: ["http://localhost/callback#fragment"] }, error: "invalid_redirect_uri" },
        { metadata: { token_endpoint_auth_method: "client_secret_basic" }, error: "invalid_client_metadata" },
        { metadata: { grant_types: ["refresh_token"] }, error: "invalid_client_metadata" },
        { metadata: { response_types: ["token"] }, error: "invalid_client_metadata" },
    ])("refuses unsupported public registration input with $error", async ({ metadata, error }) => {
        const app = createTestApp();
        await app.ready();
        try {
            const response = await app.inject({
                method: "POST",
                url: "/oauth/mcp/register",
                payload: { redirect_uris: [REGISTERED_LOOPBACK], ...metadata },
            });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toMatchObject({ error });
        } finally {
            await app.close();
        }
    });

    it("reuses a registered client for a second consent with a different native port and state", async () => {
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const clientId = await registerNativeClient(app);
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const token = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
            for (const [port, state, exchangePort] of [
                [4828, "first-consent", 4828],
                [4829, "reconnect-consent", 4829],
                [4830, "different-exchange-port", 4827],
            ] as const) {
                const callback = `http://127.0.0.1:${port}/callback?source=native`;
                const { codeVerifier, codeChallenge } = createPkcePair();
                const params = publicClientOAuthParams(clientId, callback, codeChallenge, state);
                const authorize = await app.inject({
                    method: "GET",
                    url: `/oauth/mcp/authorize?${params}`,
                    headers: { accept: "text/html" },
                });
                expect(authorize.statusCode).toBe(302);
                const signIn = new URL(authorize.headers.location!);
                const resume = new URL(signIn.searchParams.get("returnTo")!);
                resume.searchParams.set("resume", "1");
                const admitted = await app.inject({
                    method: "GET",
                    url: resume.pathname + resume.search,
                    headers: { accept: "application/json", authorization: `Bearer ${token}` },
                });
                expect(admitted.statusCode).toBe(200);
                expect(admitted.json()).toMatchObject({
                    clientName: "Local assistant", nameOrigin: "app", returnsTo: { host: `127.0.0.1:${port}`, loopback: true },
                });
                const approved = await app.inject({
                    method: "POST",
                    url: "/oauth/mcp/authorize",
                    headers: { authorization: `Bearer ${token}` },
                    payload: { decision: "approve", consent_token: admitted.json().consentToken, grant: API_TOKEN_FULL_GRANT_V1 },
                });
                expect(approved.statusCode).toBe(200);
                const returnUrl = new URL(approved.json().redirectUrl);
                expect(returnUrl.origin + returnUrl.pathname).toBe(`http://127.0.0.1:${port}/callback`);
                expect(returnUrl.searchParams.get("source")).toBe("native");
                expect(returnUrl.searchParams.get("state")).toBe(state);
                const code = returnUrl.searchParams.get("code");
                expect(code).toEqual(expect.any(String));
                const exchange = await app.inject({
                    method: "POST",
                    url: "/oauth/mcp/token",
                    headers: { "content-type": "application/x-www-form-urlencoded" },
                    payload: new URLSearchParams({
                        grant_type: "authorization_code", client_id: clientId, code: code!,
                        redirect_uri: `http://127.0.0.1:${exchangePort}/callback?source=native`,
                        code_verifier: codeVerifier, resource: `${REGISTRATION_HOME}/mcp`,
                    }).toString(),
                });
                if (port === exchangePort) {
                    expect(exchange.statusCode).toBe(200);
                    expect(exchange.json()).toMatchObject({ access_token: expect.any(String), token_type: "Bearer" });
                } else {
                    expect(exchange.statusCode).toBe(400);
                    expect(exchange.json()).toMatchObject({ error: "invalid_grant" });
                }
            }
            expect(fetchClientMetadata).not.toHaveBeenCalled();
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(2);
        } finally {
            await app.close();
        }
    });

    it("keeps registrations usable after a restart with retained keys and refuses foreign, changed, or retired IDs", async () => {
        const oldKey = { id: "first", secret: randomBytes(32).toString("hex") };
        const nextKey = { id: "second", secret: randomBytes(32).toString("hex") };
        const setKeyring = (active: typeof oldKey, previous: typeof oldKey[] = []) => {
            harness.resetEnv({ HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active, previous }) });
        };
        const registerOnFreshHome = async () => {
            const home = createTestApp();
            try {
                return await registerNativeClient(home);
            } finally {
                await home.close();
            }
        };
        harness.resetEnv({ HAPPIER_SERVER_AUTH_KEYRING: undefined });
        const legacyId = await registerOnFreshHome();
        setKeyring(oldKey);
        const originalId = await registerOnFreshHome();
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const authorize = (app: AppFastify, clientId: string, home = REGISTRATION_HOME, callback = REGISTERED_LOOPBACK) => {
            const params = publicClientOAuthParams(clientId, callback);
            params.set("resource", `${home}/mcp`);
            return app.inject({
                method: "GET", url: `/oauth/mcp/authorize?${params}`,
                headers: { accept: "application/json" },
            });
        };
        const expectInvalid = async (result: ReturnType<typeof authorize>) => {
            const response = await result;
            expect(response.statusCode).toBe(400);
            expect(response.json()).toMatchObject({ error: "invalid_client" });
            expect(response.headers.location).toBeUndefined();
        };

        setKeyring(nextKey, [oldKey]);
        const retainedHome = createTestApp({ oauth: { fetchClientMetadata } });
        const foreignHomeUrl = "https://different-home.example";
        const foreignHome = createTestApp({ oauth: { fetchClientMetadata, resolvePublicBaseUrl: () => foreignHomeUrl } });
        let currentId: string;
        try {
            expect((await authorize(retainedHome, legacyId)).statusCode).toBe(200);
            expect((await authorize(retainedHome, originalId)).statusCode).toBe(200);
            await expectInvalid(authorize(foreignHome, originalId, foreignHomeUrl));
            const index = originalId.length - 12;
            const changedId = originalId.slice(0, index) + (originalId[index] === "A" ? "B" : "A") + originalId.slice(index + 1);
            await expectInvalid(authorize(retainedHome, changedId));
            // The original MAC must not carry a payload whose callback was replaced.
            const [prefix, payload, mac] = originalId.split(".");
            const registration = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { redirect_uris: string[] };
            expect(registration.redirect_uris).toEqual([REGISTERED_LOOPBACK]);
            const replacedCallback = "https://other.example/callback";
            const replacedPayload = Buffer.from(JSON.stringify({ ...registration, redirect_uris: [replacedCallback] }), "utf8").toString("base64url");
            await expectInvalid(authorize(retainedHome, [prefix, replacedPayload, mac].join("."), REGISTRATION_HOME, replacedCallback));
            currentId = await registerNativeClient(retainedHome);
        } finally {
            await Promise.all([retainedHome.close(), foreignHome.close()]);
        }

        setKeyring(nextKey);
        const retiredHome = createTestApp({ oauth: { fetchClientMetadata } });
        try {
            await expectInvalid(authorize(retiredHome, originalId));
            expect((await authorize(retiredHome, currentId)).statusCode).toBe(200);
            expect(fetchClientMetadata).not.toHaveBeenCalled();
            expect(await db.accountApiToken.count()).toBe(0);
        } finally {
            await retiredHome.close();
        }
    });

    it("admits only raw HTTPS or literal loopback callbacks and cleans the registered name", async () => {
        const app = createTestApp();
        try {
            const register = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/oauth/mcp/register", payload });
            for (const callback of [
                "http://127.1/cb", "http://2130706433/cb", "http://0x7f.1/cb", "http://%6cocalhost/cb", "http:localhost/cb",
                "http:\\\\localhost\\cb", "http://local\thost/cb", " http://localhost/cb", "http://localhost./cb", "http://app.localhost/cb",
                "http://127.0.0.2/cb", "http://localhost:65536/cb", "http://user@localhost/cb", "https://assistant.example/cb#", "https://assistant.example/\ud800", "cursor://callback",
            ]) {
                const refused = await register({ redirect_uris: [REGISTERED_LOOPBACK, callback] });
                expect([callback, refused.statusCode, refused.json().error]).toEqual([callback, 400, "invalid_redirect_uri"]);
            }
            for (const [client_name, shown] of [["Codex\u202e\u0007 ", "Codex"], [undefined, "127.0.0.1:4827"]] as const) {
                const registered = await register({ client_name, redirect_uris: [REGISTERED_LOOPBACK, "https://assistant.example/cb"] });
                expect(registered.statusCode).toBe(201);
                expect(registered.json().redirect_uris).toEqual([REGISTERED_LOOPBACK, "https://assistant.example/cb"]);
                const admitted = await app.inject({
                    method: "GET", url: `/oauth/mcp/authorize?${publicClientOAuthParams(registered.json().client_id, REGISTERED_LOOPBACK)}`,
                    headers: { accept: "application/json" },
                });
                expect(admitted.json()).toMatchObject({ clientName: shown });
            }
        } finally {
            await app.close();
        }
    });

    it("refuses requests the web app's server could not load, at registration and again with the real state", async () => {
        const app = createTestApp();
        try {
            const register = (payload: string) => app.inject({
                method: "POST", url: "/oauth/mcp/register", headers: { "content-type": "application/json" }, payload,
            });
            const unreadable = await register("{");
            expect([unreadable.statusCode, unreadable.json().error]).toEqual([400, "invalid_client_metadata"]);
            // Fields Home ignores don't count against the landing address: a small registration with a signed statement is admitted.
            const withStatement = await register(JSON.stringify({ redirect_uris: [REGISTERED_LOOPBACK], software_statement: "a".repeat(9000) }));
            expect(withStatement.statusCode).toBe(201);
            const tooLargeBody = await register(JSON.stringify({ redirect_uris: [REGISTERED_LOOPBACK], software_statement: "a".repeat(64 * 1024) }));
            expect([tooLargeBody.statusCode, tooLargeBody.json().error]).toEqual([413, "invalid_client_metadata"]);
            // Fits the body limit, but every percent sign grows when the callback is nested in the landing address.
            const tooLong = await register(JSON.stringify({ redirect_uris: [`https://assistant.example/${"%2F".repeat(1200)}`] }));
            expect([tooLong.statusCode, tooLong.json().error]).toEqual([400, "invalid_client_metadata"]);

            const clientId = await registerNativeClient(app);
            const landing = (state: string) => app.inject({
                method: "GET", headers: { accept: "text/html" },
                url: `/oauth/mcp/authorize?${publicClientOAuthParams(clientId, REGISTERED_LOOPBACK, undefined, state)}`,
            });
            const requestLine = (location: string) => `GET ${new URL(location).pathname}${new URL(location).search} HTTP/1.1\r\n`;
            const spare = 8192 - requestLine((await landing("")).headers.location!).length;
            const longest = await landing("s".repeat(spare));
            expect(longest.statusCode).toBe(302);
            expect(requestLine(longest.headers.location!)).toHaveLength(8192);
            const refused = await landing("s".repeat(spare + 1));
            expect([refused.statusCode, refused.json().error]).toEqual([400, "invalid_request"]);
            expect(refused.headers.location).toBeUndefined();
        } finally {
            await app.close();
        }
    });

    it("admits only registrations whose longest native authorization still reaches the web app", async () => {
        const app = createTestApp();
        try {
            const callbackOf = (length: number, port = "") => `http://127.0.0.1${port}/callback/${"c".repeat(length)}`;
            const register = (length: number) => app.inject({
                method: "POST", url: "/oauth/mcp/register", payload: { redirect_uris: [callbackOf(length)] },
            });
            // The longest native callback path a registration still accepts.
            let accepted = 1;
            let refused = 8192;
            while (refused - accepted > 1) {
                const middle = (accepted + refused) >> 1;
                if ((await register(middle)).statusCode === 201) accepted = middle; else refused = middle;
            }
            const registration = await register(accepted);
            expect(registration.statusCode).toBe(201);
            // The client adds a five-digit port, the real resource and scope, and the longest PKCE challenge.
            const authorize = await app.inject({
                method: "GET", headers: { accept: "text/html" },
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code", client_id: registration.json().client_id, redirect_uri: callbackOf(accepted, ":65535"),
                    code_challenge: "A".repeat(128), code_challenge_method: "S256",
                    scope: "mcp:tools", resource: `${REGISTRATION_HOME}/mcp`,
                })}`,
            });
            expect(authorize.statusCode).toBe(302);
            expect((await register(accepted + 1)).json()).toMatchObject({ error: "invalid_client_metadata" });
        } finally {
            await app.close();
        }
    });

    it("measures each callback once when a registration carries many callbacks near the body limit", async () => {
        const app = createTestApp();
        const encode = vi.spyOn(globalThis, "encodeURIComponent");
        try {
            // A long callback first, then many short ones: re-measuring the longest at every step costs
            // the body size times the callback count on this anonymous route.
            const callbacks = [`https://assistant.example/${"%2F".repeat(7000)}`,
                ...Array.from({ length: 1600 }, (_, index) => `http://127.0.0.1/cb/${index}`)];
            const payload = JSON.stringify({ redirect_uris: callbacks });
            expect(payload.length).toBeGreaterThan(60 * 1024);
            expect(payload.length).toBeLessThan(64 * 1024);
            encode.mockClear();
            const response = await app.inject({
                method: "POST", url: "/oauth/mcp/register", headers: { "content-type": "application/json" }, payload,
            });
            expect([response.statusCode, response.json().error]).toEqual([400, "invalid_client_metadata"]);
            // Twice per callback for the nested landing address, plus the landing builder's own few.
            expect(encode.mock.calls.length).toBeLessThanOrEqual(2 * callbacks.length + 16);
        } finally {
            encode.mockRestore();
            await app.close();
        }
    });

    it("rate limits an assistant's registration and code exchange by address, apart from a person's token budget", async () => {
        const { maxEnvKey } = resolveRateLimitEnvKeysForId("mcpOAuth.client");
        harness.resetEnv({
            HAPPIER_API_RATE_LIMITS_ENABLED: "true",
            HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: "0",
            [maxEnvKey]: "1",
            [resolveRateLimitEnvKeysForId("auth.apiTokens.mutate").maxEnvKey]: "0",
        });
        const app = createTestApp({}, true);
        try {
            const register = (remoteAddress: string) => app.inject({
                method: "POST", url: "/oauth/mcp/register", remoteAddress,
                payload: { redirect_uris: [REGISTERED_LOOPBACK] },
            });
            expect((await register("192.0.2.1")).statusCode).toBe(201);
            const refusal = await register("192.0.2.1");
            expect(refusal.statusCode).toBe(429);
            expect(Number(refusal.headers["retry-after"])).toBeGreaterThan(0);
            expect((await register("192.0.2.2")).statusCode).toBe(201);
            const exchange = (remoteAddress: string) => app.inject({
                method: "POST", url: "/oauth/mcp/token", remoteAddress, payload: { grant_type: "authorization_code" },
            });
            expect((await exchange("192.0.2.1")).statusCode).toBe(400);
            expect((await exchange("192.0.2.1")).statusCode).toBe(429);
            expect((await exchange("192.0.2.2")).statusCode).toBe(400);
            expect(await db.accountApiToken.count()).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("completes full OAuth 2.1 + PKCE (S256) + CIMD consent flow, enforces scopes on POST /mcp, and rejects revoked tokens with 401 WWW-Authenticate", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const userSessionToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const machineToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "terminal",
            authority: "account_automation",
        });
        const machineSignInId = (await auth.verifyToken(machineToken))?.signIn?.id;
        if (!machineSignInId) throw new Error("Machine fixture requires a recorded sign-in");
        await db.machine.create({ data: {
            id: "mcp-oauth-machine", accountId: account.id, signInId: machineSignInId, metadata: "{}",
        } });

        const fetchClientMetadata = vi.fn(async (clientIdUrl: string) => {
            expect(clientIdUrl).toBe(VALID_CLIENT_ID);
            return VALID_CIMD_DOCUMENT;
        });

        const dispatchedCalls: Array<{ actionId: string; accountId: string }> = [];
        const dispatch: ExternalActionDaemonDispatcher = async (req) => {
            dispatchedCalls.push({ actionId: req.actionId, accountId: req.principal.accountId });
            return {
                kind: "response",
                prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1,
                    actionId: req.actionId,
                    requestId: req.envelope.requestId,
                    execution: {
                        ok: true,
                        result: { projects: [{ id: "proj-oauth-1", name: "Happier OAuth" }] },
                    },
                }),
            };
        };

        const app = createTestApp({
            dispatch,
            oauth: { fetchClientMetadata },
        });
        await app.ready();
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();

            // The grant must cover at least one capability exposed by this resource.
            const authorizationQuery = new URLSearchParams({
                response_type: "code", client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI,
                code_challenge: codeChallenge, code_challenge_method: "S256",
                resource: "https://home.happier.example/mcp",
            });
            const discovery = () => app.inject({
                method: "GET", url: `/oauth/mcp/authorize?${authorizationQuery}`, headers: { accept: "application/json" },
            });
            authorizationQuery.set("scope", "calendar:read contacts:read");
            const unsupported = await discovery();
            expect.soft(unsupported.statusCode).toBe(400);
            expect.soft(unsupported.json()).toMatchObject({ error: "invalid_scope" });
            authorizationQuery.delete("scope");
            expect((await discovery()).json()).toMatchObject({ scope: "mcp:tools" });

            // 1. Authorization request discovery (GET /oauth/mcp/authorize) validates CIMD + PKCE
            const authorizeGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "state-xyz",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString()}`,
                headers: { accept: "application/json" },
            });
            expect(authorizeGet.statusCode).toBe(200);
            expect(authorizeGet.json()).toMatchObject({
                clientId: VALID_CLIENT_ID,
                clientName: "Claude.ai",
                redirectUri: VALID_REDIRECT_URI,
                state: "state-xyz",
                codeChallengeMethod: "S256",
                consentEndpoint: "/oauth/mcp/authorize",
            });

            // 2. Explicit Account consent approval (POST /oauth/mcp/authorize) requires present_user
            const consentGrant = ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["projects.list"] },
                targets: null,
            });
            const approveConsent = (token: string) => app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    decision: "approve",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "state-xyz",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                    grant: consentGrant,
                },
            });
            const machineConsent = await approveConsent(machineToken);
            expect(machineConsent.statusCode).toBe(403);
            expect(machineConsent.json()).toEqual({ error: "present_user_required" });
            const consentPost = await approveConsent(userSessionToken);
            expect(consentPost.statusCode).toBe(200);
            const consentBody = consentPost.json();
            expect(typeof consentBody.code).toBe("string");
            expect(consentBody.code.length).toBeGreaterThanOrEqual(20);
            expect(consentBody.state).toBe("state-xyz");
            const redirectUrl = new URL(consentBody.redirectUrl);
            expect(`${redirectUrl.origin}${redirectUrl.pathname}`).toBe(VALID_REDIRECT_URI);
            expect(redirectUrl.searchParams.get("code")).toBe(consentBody.code);
            expect(redirectUrl.searchParams.get("state")).toBe("state-xyz");

            // 3. OAuth 2.1 Token exchange (application/x-www-form-urlencoded + PKCE S256)
            const tokenResponse = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: consentBody.code,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(tokenResponse.statusCode).toBe(200);
            expect(tokenResponse.headers["cache-control"]).toBe("no-store");
            const tokenBody = tokenResponse.json();
            expect(tokenBody.token_type).toBe("Bearer");
            expect(typeof tokenBody.access_token).toBe("string");
            expect(typeof tokenBody.token_id).toBe("string");
            expect(tokenBody.expires_in).toBeGreaterThan(0);

            // Replaying the same authorization code must fail (single-use)
            const replayToken = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: consentBody.code,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                }).toString(),
            });
            expect(replayToken.statusCode).toBe(400);
            expect(replayToken.json()).toMatchObject({ error: "invalid_grant" });

            // 4. Issued scoped token works on POST /mcp for granted action
            const projectsListTool = findMcpToolNameForActionId("projects.list");
            const sessionListTool = findMcpToolNameForActionId("session.list");

            const mcpOk = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${tokenBody.access_token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 100,
                    method: "tools/call",
                    params: { name: projectsListTool, arguments: {} },
                },
            }));
            expect(mcpOk.statusCode).toBe(200);
            const mcpOkBody = mcpOk.json();
            expect(mcpOkBody.result.isError).not.toBe(true);
            expect(JSON.parse(mcpOkBody.result.content[0].text)).toEqual({
                projects: [{ id: "proj-oauth-1", name: "Happier OAuth" }],
            });
            expect(dispatchedCalls).toEqual([{ actionId: "projects.list", accountId: account.id }]);

            // Ungranted action is denied by the scoped token grant
            const mcpDenied = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${tokenBody.access_token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 101,
                    method: "tools/call",
                    params: { name: sessionListTool, arguments: {} },
                },
            }));
            expect(mcpDenied.statusCode).toBe(200);
            expect(mcpDenied.json().result.isError).toBe(true);
            expect(JSON.parse(mcpDenied.json().result.content[0].text)).toMatchObject({
                errorCode: "credential_scope_denied",
            });

            // 5. Revoking the OAuth-issued token immediately rejects the next POST /mcp with 401 + WWW-Authenticate
            const revoked = await auth.revokeApiToken({
                accountId: account.id,
                tokenId: tokenBody.token_id,
            });
            expect(revoked.revoked).toBe(true);

            const mcpAfterRevoke = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${tokenBody.access_token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 102,
                    method: "server/discover",
                },
            }));
            expect(mcpAfterRevoke.statusCode).toBe(401);
            expect(mcpAfterRevoke.headers["www-authenticate"]).toBe(
                'Bearer resource_metadata="https://home.happier.example/.well-known/oauth-protected-resource"',
            );
        } finally {
            await app.close();
        }
    });

    it("issues the consent sheet's Limited choice unchanged and lets the OAuth root mint only narrower children", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const person = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>();
        const app = createTestApp({ dispatch, oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        registerAccountApiTokenManagementRoutes(app);
        await app.ready();
        try {
            // The grant McpOAuthConsentSheet posts for Limited with two Actions picked, one set to Ask first, and one machine.
            const chosen = ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["artifact.list", "session.list"] },
                actionPolicy: { "session.list": { approvalRequiredSurfaces: ["api", "mcp"] } },
                targets: { sessions: [], machines: ["mcp-oauth-machine"] },
            });
            const resource = "https://home.happier.example/mcp";
            const issueRoot = async (state: string) => {
                const { codeVerifier, codeChallenge } = createPkcePair();
                const request = { response_type: "code", client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge, code_challenge_method: "S256", state, scope: "mcp:tools", resource };
                const approved = await app.inject({ method: "POST", url: "/oauth/mcp/authorize", headers: { authorization: `Bearer ${person}` },
                    payload: { decision: "approve", ...request, grant: chosen } });
                expect(approved.statusCode, approved.statusCode === 200 ? undefined : approved.body).toBe(200);
                const issued = await app.inject({ method: "POST", url: "/oauth/mcp/token",
                    headers: { "content-type": "application/x-www-form-urlencoded" },
                    payload: new URLSearchParams({ grant_type: "authorization_code", code: approved.json().code, redirect_uri: VALID_REDIRECT_URI,
                        client_id: VALID_CLIENT_ID, code_verifier: codeVerifier, resource }).toString() });
                expect(issued.statusCode, issued.statusCode === 200 ? undefined : issued.body).toBe(200);
                return issued.json<{ token_id: string; access_token: string }>();
            };
            const issued = await issueRoot("limited");
            const stored = ApiTokenGrantV1Schema.parse((await db.accountApiToken.findUniqueOrThrow({
                where: { id: issued.token_id }, select: { accessGrant: true } })).accessGrant);
            const { oauth, ...rest } = stored;
            expect(oauth).toMatchObject({ resource });
            expect(rest).toEqual(chosen);

            const bearer = issued.access_token;
            const mint = async (grant: object) => app.inject({ method: "POST", url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${bearer}` },
                payload: { tokenId: crypto.randomUUID(), grant, label: await preparePlainAccountApiTokenLabel(account.id, "Child"),
                    expiresAt: new Date(Date.now() + 60_000).toISOString() } });
            const child = await mint(stored);
            expect(child.statusCode, child.statusCode === 200 ? undefined : child.body).toBe(200);
            expect(child.json().apiToken).toMatchObject({ parentTokenId: issued.token_id, grant: stored, embedConfig: null });

            const self = await app.inject({ method: "GET", url: ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${bearer}` } });
            expect(self.statusCode).toBe(200);
            expect(self.json()).toMatchObject({ accountEncryptionMode: "plain", credentialId: issued.token_id, grant: stored });

            for (const grant of [rest, { ...stored, actionPolicy: {} }, { ...stored, targets: null }]) {
                const refused = await mint(grant);
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toEqual({ error: "api_token_child_invalid" });
            }

            const sendCall = (actionId: string, credential: string) =>
                app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${credential}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "action_execute", arguments: { actionId, input: {} } } } }));
            const call = async (actionId: string, credential = bearer) => {
                const response = await sendCall(actionId, credential);
                expect(response.statusCode, response.body).toBe(200);
                const { result, error } = response.json();
                expect(error, response.body).toBeUndefined();
                return { isError: result.isError === true, payload: JSON.parse(result.content[0].text) };
            };
            expect(await call("artifact.list")).toMatchObject({
                isError: true, payload: { errorCode: "credential_scope_denied", reason: "target_required" },
            });
            expect(await call(ACCOUNT_PLAN_GET_ACTION_ID)).toMatchObject({
                isError: true, payload: { errorCode: "credential_scope_denied", reason: "action_not_granted" },
            });
            const { token: childBearer, apiToken: { tokenId: childTokenId } } =
                child.json<{ token: string; apiToken: { tokenId: string } }>();
            const revokeChild = (credential: string) => app.inject({ method: "POST", url: ACCOUNT_API_TOKEN_CHILDREN_REVOKE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${credential}` }, payload: { tokenId: childTokenId } });
            const stillScoped = { isError: true, payload: { errorCode: "credential_scope_denied", reason: "action_not_granted" } };
            expect(await call(ACCOUNT_PLAN_GET_ACTION_ID, childBearer)).toMatchObject(stillScoped);

            const otherRoot = await issueRoot("other-limited-root");
            expect(otherRoot.token_id).not.toBe(issued.token_id);
            const unrelated = await revokeChild(otherRoot.access_token);
            expect(unrelated.statusCode, unrelated.body).toBe(200);
            expect(unrelated.json()).toEqual({ revoked: false });
            expect(await call(ACCOUNT_PLAN_GET_ACTION_ID, childBearer)).toMatchObject(stillScoped);

            const childRevoke = await revokeChild(childBearer);
            expect(childRevoke.statusCode, childRevoke.body).toBe(403);
            expect(childRevoke.json()).toEqual({ error: "api_token_child_forbidden" });
            expect(await call(ACCOUNT_PLAN_GET_ACTION_ID, childBearer)).toMatchObject(stillScoped);

            const revoked = await revokeChild(bearer);
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect(revoked.json()).toEqual({ revoked: true });
            expect((await sendCall(ACCOUNT_PLAN_GET_ACTION_ID, childBearer)).statusCode).toBe(401);
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("stores an assistant connection proof with and without encrypted-content consent", async () => {
        const { createRotatedE2eeAccount } = await import("@/testkit/rotatedAccount");
        const { rotatedRoot: accountContentRoot, accountId } = await createRotatedE2eeAccount({ seed: 91 });
        const { getOrCreateServerIdentityId } = await import("@/app/serverIdentity/serverIdentity");
        const { createRemoteAssistantConsentProofV2, verifyRemoteAssistantConsentProofV2 } =
            await import("@happier-dev/protocol/crypto/remoteAssistantConsentProof");
        const serverIdentityId = await getOrCreateServerIdentityId();
        const account = { id: accountId };
        const signIn = (accountId: string) => auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const person = await signIn(account.id);
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        registerAccountApiTokenManagementRoutes(app);
        const resource = "https://home.happier.example/mcp";
        const binding = { resource, scope: "mcp:tools" };
        // Home stores the person's proof without being able to check it; the daemon checks it (CLI composed tests).
        const proof = "p".repeat(43);
        const consent = { ...binding, encryptedContent: "via_home", encryptedContentProof: proof };
        const sign = (tokenId: string, grant: ReturnType<typeof ApiTokenGrantV1Schema.parse>) =>
            createRemoteAssistantConsentProofV2({ accountContentRoot, serverIdentityId, accountId, tokenId, grant });
        const initialGrant = { ...API_TOKEN_FULL_GRANT_V1, oauth: binding };
        const withContent = (grant: typeof initialGrant) => ({
            ...grant, oauth: { ...binding, encryptedContent: "via_home" as const },
        });
        const give = { oauthEncryptedContent: "via_home", oauthEncryptedContentProof: proof };
        const begin = () => {
            const { codeVerifier, codeChallenge } = createPkcePair();
            return { codeVerifier, parameters: { response_type: "code", client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI, code_challenge: codeChallenge, code_challenge_method: "S256",
                scope: "mcp:tools", resource } };
        };
        const decide = (payload: object, bearer = person) => app.inject({ method: "POST", url: "/oauth/mcp/authorize",
            headers: { authorization: `Bearer ${bearer}` },
            payload: { decision: "approve", grant: API_TOKEN_FULL_GRANT_V1, ...payload },
        });
        const exchange = async (extra: object, bearer = person, viaSession = false) => {
            const { codeVerifier, parameters } = begin();
            let input: object = parameters;
            if (viaSession) {
                const query = new URLSearchParams({ ...parameters, resume: "1" });
                const resumed = await app.inject({ method: "GET", url: `/oauth/mcp/authorize?${query}`,
                    headers: { authorization: `Bearer ${bearer}` } });
                expect(resumed.statusCode, resumed.body).toBe(200);
                input = { consent_token: resumed.json().consentToken };
                const incomplete = await decide({ ...input, encrypted_content: "via_home" }, bearer);
                expect(incomplete.statusCode).toBe(400);
                expect(incomplete.json()).toMatchObject({ reason: "invalid_access_selection" });
            }
            const approved = await decide({ ...input, ...extra }, bearer);
            expect(approved.statusCode, approved.body).toBe(200);
            return app.inject({ method: "POST", url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({
                    grant_type: "authorization_code", code: approved.json().code, redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID, code_verifier: codeVerifier, resource }).toString() });
        };
        const connect = async (extra: object, viaSession = false) => {
            const issued = await exchange(extra, person, viaSession);
            expect(issued.statusCode, issued.body).toBe(200);
            return { token: issued.json().access_token as string, tokenId: issued.json().token_id as string };
        };
        const readGrant = async (tokenId: string) => ApiTokenGrantV1Schema.parse(
            (await db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId }, select: { accessGrant: true } })).accessGrant);
        const post = (url: string, bearer: string, payload: object) => app.inject({ method: "POST", url,
            headers: { authorization: `Bearer ${bearer}` }, payload });
        const update = (tokenId: string, change: object, bearer = person) =>
            post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, bearer, { tokenId, ...change });
        const child = async (bearer: string, grant: object, tokenId: string = crypto.randomUUID()) =>
            post(ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, bearer, { tokenId, grant,
                label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Child"),
                expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        try {
            // A complete transport tuple is valid on a denial and must issue no authorization code.
            const deniedTokenId = crypto.randomUUID();
            const denied = await decide({ ...begin().parameters, decision: "deny", grant: undefined,
                encrypted_content: "via_home", encrypted_content_proof: proof, token_id: deniedTokenId });
            expect(denied.statusCode, denied.body).toBe(200);
            const deniedCallback = new URL(denied.json().redirectUrl);
            expect(deniedCallback.searchParams.get("error")).toBe("access_denied");
            expect(deniedCallback.searchParams.has("code")).toBe(false);
            expect(await db.accountApiToken.count({ where: { id: deniedTokenId } })).toBe(0);

            // Connect: the separate approval field gives it, and a grant alone can't smuggle it in.
            const connectedId = crypto.randomUUID();
            const connectedProof = sign(connectedId, withContent(initialGrant));
            const connected = await connect(
                { encrypted_content: "via_home", encrypted_content_proof: connectedProof, token_id: connectedId },
                true,
            );
            expect(connected.tokenId).toBe(connectedId);
            expect((await readGrant(connected.tokenId)).oauth).toEqual({ ...consent, labelSource: "app", encryptedContentProof: connectedProof });
            // The consent comes with its proof and the token id the proof names, or not at all.
            for (const partial of [{ encrypted_content: "via_home" }, { encrypted_content: "via_home", token_id: crypto.randomUUID() },
                { encrypted_content_proof: proof }, { token_id: crypto.randomUUID() }]) {
                const refusedConnect = await decide({ ...begin().parameters, ...partial });
                expect(refusedConnect.statusCode, JSON.stringify(partial)).toBe(400);
            }
            const grantConsent = await decide({ ...begin().parameters, grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: consent } });
            expect(grantConsent.statusCode).toBe(400);
            expect(grantConsent.json()).toMatchObject({ reason: "invalid_access_selection" });
            const withoutConsentId = crypto.randomUUID();
            const withoutContentProof = sign(withoutConsentId, initialGrant);
            const withoutConsent = await connect({ encrypted_content_proof: withoutContentProof, token_id: withoutConsentId });
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual({ ...binding, labelSource: "app", encryptedContentProof: withoutContentProof });

            // Manage: only the separate operand changes it, and only on a connected assistant.
            for (const grant of [{ ...API_TOKEN_FULL_GRANT_V1, oauth: consent },
                { ...API_TOKEN_FULL_GRANT_V1, oauth: { ...binding, resource: "https://elsewhere.example/mcp" } }]) {
                expect((await update(withoutConsent.tokenId, { grant })).statusCode).toBe(403);
            }
            expect((await update(withoutConsent.tokenId, give, connected.token)).statusCode).toBe(403);
            expect((await update(withoutConsent.tokenId, { oauthEncryptedContent: "via_home" })).statusCode).toBe(400);
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual({ ...binding, labelSource: "app", encryptedContentProof: withoutContentProof });
            const allowedProof = sign(withoutConsent.tokenId, withContent(initialGrant));
            expect((await update(withoutConsent.tokenId, { ...give, oauthEncryptedContentProof: allowedProof })).statusCode).toBe(200);
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual({ ...consent, labelSource: "app", encryptedContentProof: allowedProof });

            // A permissions edit keeps the connection's limit and consent; withdrawing keeps the edited permissions.
            const actions = { families: [], ids: ["projects.list"] };
            const changeRules = { grant: { ...API_TOKEN_FULL_GRANT_V1, actions } };
            expect((await update(connected.tokenId, changeRules)).statusCode).toBe(403);
            const editedGrant = { ...initialGrant, actions };
            const editedProof = sign(connected.tokenId, withContent(editedGrant));
            expect((await update(connected.tokenId, { ...changeRules, oauthEncryptedContentProof: connectedProof })).statusCode).toBe(403);
            expect((await update(connected.tokenId, { ...changeRules, oauthEncryptedContentProof: editedProof })).statusCode).toBe(200);
            expect(await readGrant(connected.tokenId)).toMatchObject({ actions, oauth: { ...consent, encryptedContentProof: editedProof } });

            // The child route accepts an OAuth parent, but a child cannot carry the person's consent.
            const embed = await child(connected.token, await readGrant(connected.tokenId));
            expect(embed.statusCode).toBe(403);
            expect(embed.json()).toEqual({ error: "credential_scope_denied" });
            const withdrawnProof = sign(connected.tokenId, editedGrant);
            const withdraw = { oauthEncryptedContent: null, oauthEncryptedContentProof: withdrawnProof };
            for (const change of [withdraw, { ...give, oauthEncryptedContentProof: editedProof }, withdraw]) {
                const changed = await update(connected.tokenId, change);
                expect(changed.statusCode, `${JSON.stringify(change)} ${changed.body}`).toBe(200);
            }
            const withdrawn = await readGrant(connected.tokenId);
            expect(withdrawn).toMatchObject({ actions });
            expect(withdrawn.oauth).toEqual({ ...binding, labelSource: "app", encryptedContentProof: withdrawnProof });
            for (const tokenId of [connected.tokenId, withoutConsent.tokenId]) {
                const grant = await readGrant(tokenId);
                expect(verifyRemoteAssistantConsentProofV2({ accountContentRoot, serverIdentityId, accountId, tokenId,
                    grant, proof: grant.oauth?.encryptedContentProof })).toBe(true);
            }

            // Ordinary tokens, embed parents and children never gain it, whatever their parent holds.
            const createOrdinary = async (grant: object) => {
                const tokenId = crypto.randomUUID();
                const created = await post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, person, { tokenId, grant,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Ordinary") });
                return { created, tokenId };
            };
            for (const unauthorizedConsent of [
                { ...binding, encryptedContent: "via_home" as const }, consent,
            ]) {
                const refused = await createOrdinary({ ...API_TOKEN_FULL_GRANT_V1, oauth: unauthorizedConsent });
                expect(refused.created.statusCode, refused.created.body).toBe(403);
                expect(refused.created.json()).toEqual({ error: "credential_scope_denied" });
                expect(await db.accountApiToken.findUnique({ where: { id: refused.tokenId } })).toBeNull();
            }
            const ordinary = await createOrdinary(API_TOKEN_FULL_GRANT_V1);
            expect(ordinary.created.statusCode, ordinary.created.body).toBe(200);
            expect((await update(ordinary.tokenId, give)).statusCode).toBe(403);
            expect((await child(ordinary.created.json().token, API_TOKEN_FULL_GRANT_V1)).statusCode).toBe(200);
            for (const parent of [ordinary.created.json().token as string, withoutConsent.token]) {
                const attempted = await child(parent, { ...API_TOKEN_FULL_GRANT_V1, oauth: consent });
                expect(attempted.statusCode, attempted.body).toBe(403);
            }
            const stored = await db.accountApiToken.findMany({ where: { accountId: account.id }, select: { id: true, accessGrant: true } });
            expect(stored.filter(row => JSON.stringify(row.accessGrant).includes("via_home")).map(row => row.id)).toEqual([withoutConsent.tokenId]);

            // An Account that isn't encrypted has nothing to allow: Connect and Manage refuse the consent, typed.
            const plainAccount = await db.account.create({ data: { encryptionMode: "plain" } });
            const plainPerson = await signIn(plainAccount.id);
            const plainConnect = await exchange({ encrypted_content: "via_home", encrypted_content_proof: proof,
                token_id: crypto.randomUUID() }, plainPerson);
            expect(plainConnect.statusCode).toBe(400);
            expect(plainConnect.json()).toMatchObject({ error: "invalid_grant", error_description: "api_token_encryption_unavailable" });
            const plainIssued = await exchange({}, plainPerson);
            expect(plainIssued.statusCode, plainIssued.body).toBe(200);
            const plainManage = await update(plainIssued.json().token_id, give, plainPerson);
            expect(plainManage.statusCode).toBe(409);
            expect(plainManage.json()).toEqual({ error: "api_token_encryption_unavailable" });
            expect((await update(plainIssued.json().token_id, { oauthEncryptedContent: null }, plainPerson)).statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });

    it("rejects wrong PKCE verifier, mismatched redirect_uri, plain PKCE, and non-present-user consent", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const userSessionToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Non-present PAT"),
        });

        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();

            // Plain PKCE method rejected (S256 mandatory)
            const plainPkce = await app.inject({
                method: "GET",
                headers: { accept: "application/json" },
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "plain",
                }).toString()}`,
            });
            expect(plainPkce.statusCode).toBe(400);
            expect(plainPkce.json()).toMatchObject({ error: "invalid_request" });

            // Mismatched redirect_uri at authorize rejected
            const badRedirect = await app.inject({
                method: "GET",
                headers: { accept: "application/json" },
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: "https://evil.example/callback",
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                }).toString()}`,
            });
            expect(badRedirect.statusCode).toBe(400);
            expect(badRedirect.json()).toMatchObject({ error: "invalid_request" });

            // API token cannot grant OAuth consent (must be authenticated present_user)
            const patConsent = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: {
                    decision: "approve",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                },
            });
            expect(patConsent.statusCode).toBe(403);

            // Consent denial returns access_denied redirect and no code
            const denyConsent = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: {
                    decision: "deny",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "deny-state",
                },
            });
            expect(denyConsent.statusCode).toBe(200);
            const denyUrl = new URL(denyConsent.json().redirectUrl);
            expect(denyUrl.searchParams.get("error")).toBe("access_denied");
            expect(denyUrl.searchParams.get("state")).toBe("deny-state");
            expect(denyConsent.json().code).toBeUndefined();

            // Issue valid code, then fail with wrong PKCE verifier (must burn code)
            const approve = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: {
                    decision: "approve",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    grant: API_TOKEN_FULL_GRANT_V1,
                },
            });
            expect(approve.statusCode).toBe(200);
            const code = approve.json().code as string;

            const wrongVerifier = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: randomBytes(32).toString("base64url"),
                }).toString(),
            });
            expect(wrongVerifier.statusCode).toBe(400);
            expect(wrongVerifier.json()).toMatchObject({ error: "invalid_grant" });

            // Even the right verifier now fails because the failed attempt burned the single-use code
            const afterBurn = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                }).toString(),
            });
            expect(afterBurn.statusCode).toBe(400);
            expect(afterBurn.json()).toMatchObject({ error: "invalid_grant" });
        } finally {
            await app.close();
        }
    });

    it("preserves the client metadata timeout for consent recovery", async () => {
        const { OutboundIdentityEndpointError } = await import("@/app/net/outboundIdentityNetworkPolicy");
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT).mockRejectedValueOnce(
            new OutboundIdentityEndpointError("outbound_timeout", VALID_CLIENT_ID),
        );
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        const resumePath = `${nativeClientAuthorizePath(VALID_CLIENT_ID, VALID_REDIRECT_URI)}&resume=1`;
        const resume = () => app.inject({
            method: "GET",
            url: resumePath,
            headers: { accept: "application/json", authorization: `Bearer ${bearer}` },
        });
        try {
            const response = await resume();
            expect(response.statusCode).toBe(400);
            expect(McpOAuthWebConsentRefusalV1Schema.parse(response.json()))
                .toEqual({ error: "invalid_client", reason: "client_metadata_timeout" });
            const recovered = await resume();
            expect(recovered.statusCode, recovered.body).toBe(200);
            expect(recovered.json()).toMatchObject({ clientName: VALID_CIMD_DOCUMENT.client_name });
        } finally {
            await app.close();
        }
    });

    it("rejects non-HTTPS, loopback, private-IP/SSRF, and mismatched CIMD client_id values before any outbound fetch", async () => {
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const { codeChallenge } = createPkcePair();
            const unsafeClientIds = [
                "http://claude.ai/oauth/mcp/client-metadata.json",
                "https://127.0.0.1/client-metadata.json",
                "https://localhost/client-metadata.json",
                "https://169.254.169.254/latest/meta-data/",
                "https://10.0.0.5/client-metadata.json",
                "https://[::1]/client-metadata.json",
                "https://claude.ai/",
                "https://user:pass@claude.ai/client-metadata.json",
                "https://claude.ai/client-metadata.json#frag",
            ];

            for (const unsafeClientId of unsafeClientIds) {
                const res = await app.inject({
                    method: "GET",
                    headers: { accept: "application/json" },
                    url: `/oauth/mcp/authorize?${new URLSearchParams({
                        response_type: "code",
                        client_id: unsafeClientId,
                        redirect_uri: VALID_REDIRECT_URI,
                        code_challenge: codeChallenge,
                        code_challenge_method: "S256",
                    }).toString()}`,
                });
                expect(res.statusCode, `expected 400 for ${unsafeClientId}`).toBe(400);
                expect(res.json(), `expected invalid_client for ${unsafeClientId}`).toMatchObject({
                    error: "invalid_client",
                });
            }
            expect(fetchClientMetadata).not.toHaveBeenCalled();

            // Fetched CIMD document whose client_id does not match requested client_id is rejected
            const mismatchedDocRes = await app.inject({
                method: "GET",
                headers: { accept: "application/json" },
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: "https://other.example/oauth/client-metadata.json",
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                }).toString()}`,
            });
            expect(mismatchedDocRes.statusCode).toBe(400);
            expect(mismatchedDocRes.json()).toMatchObject({ error: "invalid_client" });
        } finally {
            await app.close();
        }
    });

    it.each([
        { methods: ["none", "private_key_jwt"], preference: "private_key_jwt", status: 200 },
        { methods: ["private_key_jwt"], preference: "private_key_jwt", status: 400 },
        { methods: ["private_key_jwt"], preference: "none", status: 400 },
        { methods: [], preference: "none", status: 400 },
        { methods: "none", preference: "none", status: 400 },
    ])("validates the public-client method against CIMD methods $methods", async ({ methods, preference, status }) => {
        const clientId = "https://chatgpt.com/oauth/client.json";
        const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => ({
            ...VALID_CIMD_DOCUMENT,
            client_id: clientId,
            client_name: "ChatGPT",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
            token_endpoint_auth_method: preference,
            token_endpoint_auth_methods_supported: methods,
        }) } });
        try {
            const { codeChallenge } = createPkcePair();
            const response = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: redirectUri,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    resource: "https://home.happier.example/mcp",
                })}`,
                headers: { accept: "application/json" },
            });
            expect(response.statusCode).toBe(status);
            if (status === 400) expect(response.json()).toMatchObject({ error: "invalid_client" });
            else expect(response.json()).toMatchObject({ clientId, redirectUri });
        } finally {
            await app.close();
        }
    });

    it("rejects an invalid resource URL before issuing an outbound CIMD fetch", async () => {
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const { codeChallenge } = createPkcePair();
            const res = await app.inject({
                method: "GET",
                headers: { accept: "application/json" },
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    resource: "not-a-valid-url",
                }).toString()}`,
            });
            expect(res.statusCode).toBe(400);
            expect(res.json()).toMatchObject({ error: "invalid_target" });
            expect(fetchClientMetadata).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("R3: preserves consented OAuth resource/scope on the issued credential, refuses non-MCP routes and mismatched resource/scope, while keeping manual PATs working", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const userSessionToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const manualPat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Manual PAT"),
        });

        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        // Register a representative non-MCP PAT-enabled route (even one opting into scoped PATs)
        app.get(
            "/v1/test-non-mcp-pat-surface",
            {
                preHandler: app.authenticate,
                config: { allowApiToken: true, allowScopedApiToken: true },
            },
            async (request) => ({ ok: true, userId: request.userId }),
        );
        await app.ready();
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();

            // 1. Mint OAuth token via consent flow (without explicit custom grant -> defaults to full grant + OAuth binding)
            const approveRes = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: {
                    decision: "approve",
                    grant: API_TOKEN_FULL_GRANT_V1,
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                },
            });
            expect(approveRes.statusCode).toBe(200);
            const code = approveRes.json().code as string;

            const tokenRes = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(tokenRes.statusCode).toBe(200);
            const oauthAccessToken = tokenRes.json().access_token as string;

            // Verified credential principal must retain the consented OAuth resource and scope
            const verifiedOAuth = await auth.verifyPat(oauthAccessToken);
            expect(verifiedOAuth.ok).toBe(true);
            if (verifiedOAuth.ok) {
                expect(verifiedOAuth.grant.oauth).toEqual({
                    resource: "https://home.happier.example/mcp",
                    scope: "mcp:tools",
                    labelSource: "app",
                });
            }

            // 2. OAuth-bound token succeeds on POST /mcp for its consented resource & scope
            const mcpDiscover = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${oauthAccessToken}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 1, method: "server/discover" },
            }));
            expect(mcpDiscover.statusCode).toBe(200);

            // 3. OAuth-bound token is REFUSED on non-MCP PAT routes
            const oauthOnNonMcp = await app.inject({
                method: "GET",
                url: "/v1/test-non-mcp-pat-surface",
                headers: { authorization: `Bearer ${oauthAccessToken}` },
            });
            expect(oauthOnNonMcp.statusCode).toBe(403);

            // 4. Manually created PAT still works on BOTH non-MCP PAT routes and POST /mcp
            const manualOnNonMcp = await app.inject({
                method: "GET",
                url: "/v1/test-non-mcp-pat-surface",
                headers: { authorization: `Bearer ${manualPat.token}` },
            });
            expect(manualOnNonMcp.statusCode).toBe(200);

            const manualOnMcp = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${manualPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 2, method: "server/discover" },
            }));
            expect(manualOnMcp.statusCode).toBe(200);

            // 5. OAuth token bound to a different resource or insufficient scope is refused on POST /mcp
            const wrongResourceToken = await auth.createApiToken({
                accountId: account.id,
                tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Wrong resource OAuth"),
                grant: ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    oauth: {
                        resource: "https://other-home.happier.example/mcp",
                        scope: "mcp:tools",
                    },
                }),
            });
            const wrongResourceRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${wrongResourceToken.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 3, method: "server/discover" },
            }));
            expect(wrongResourceRes.statusCode).toBe(403);
            expect(wrongResourceRes.json()).toMatchObject({ error: "credential_scope_denied" });

            const wrongScopeToken = await auth.createApiToken({
                accountId: account.id,
                tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Wrong scope OAuth"),
                grant: ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    oauth: {
                        resource: "https://home.happier.example/mcp",
                        scope: "mcp:other",
                    },
                }),
            });
            const wrongScopeRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${wrongScopeToken.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 4, method: "server/discover" },
            }));
            expect(wrongScopeRes.statusCode).toBe(403);
            expect(wrongScopeRes.json()).toMatchObject({ error: "credential_scope_denied" });
        } finally {
            await app.close();
        }
    });

    it("dispatches a Home-domain Action from a browser OAuth credential and refuses that bearer on external HTTP routes", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const userSessionToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });

        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        registerAccountPlanRoute(app);
        app.get(
            "/v1/test-external-non-mcp",
            {
                preHandler: app.authenticate,
                config: { allowApiToken: true, allowScopedApiToken: true },
            },
            async (request) => ({ ok: true, userId: request.userId }),
        );
        await app.ready();
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();

            const authorizeQuery = new URLSearchParams({ response_type: "code", client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI, code_challenge: codeChallenge, code_challenge_method: "S256",
                scope: "mcp:tools", resource: "https://home.happier.example/mcp", state: "browser-state", resume: "1" });
            const resume = await app.inject({
                method: "GET", url: `/oauth/mcp/authorize?${authorizeQuery}`,
                headers: { accept: "application/json", authorization: `Bearer ${userSessionToken}` },
            });
            expect(resume.statusCode).toBe(200);
            const decision = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: { decision: "approve", consent_token: resume.json().consentToken, grant: API_TOKEN_FULL_GRANT_V1 } });
            expect(decision.statusCode).toBe(200);
            const redirectLoc = new URL(decision.json().redirectUrl);
            const code = redirectLoc.searchParams.get("code");
            expect(code).toBeTruthy();
            expect(redirectLoc.searchParams.get("state")).toBe("browser-state");

            // 5. Exchange code for OAuth-bound MCP access token
            const tokenRes = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: code!,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(tokenRes.statusCode).toBe(200);
            const oauthAccessToken = tokenRes.json().access_token as string;

            // 6. Internal Home-domain Action dispatch via POST /mcp succeeds with the OAuth-bound MCP token
            const accountPlanToolName = listActionSpecMcpToolBindings().find(
                ([, id]) => id === ACCOUNT_PLAN_GET_ACTION_ID,
            )![0];
            const mcpToolCall = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${oauthAccessToken}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 10,
                    method: "tools/call",
                    params: {
                        name: accountPlanToolName,
                        arguments: {},
                    },
                },
            }));
            expect(mcpToolCall.statusCode).toBe(200);
            const toolPayload = mcpToolCall.json();
            expect(toolPayload.error).toBeUndefined();
            expect(toolPayload.result?.isError).not.toBe(true);
            const parsedResult = JSON.parse(toolPayload.result.content[0].text);
            expect(typeof parsedResult.supporterRing).toBe("boolean");

            // 7. R3 PRESERVED: External non-MCP HTTP routes STILL return 403 for the exact same OAuth-bound MCP token!
            const externalDirectPlan = await app.inject({
                method: "GET",
                url: "/v1/account/plan",
                headers: { authorization: `Bearer ${oauthAccessToken}` },
            });
            expect(externalDirectPlan.statusCode).toBe(403);

            const externalNonMcp = await app.inject({
                method: "GET",
                url: "/v1/test-external-non-mcp",
                headers: { authorization: `Bearer ${oauthAccessToken}` },
            });
            expect(externalNonMcp.statusCode).toBe(403);
        } finally {
            await app.close();
        }
    });

    it("seals the admitted app name for an E2EE Account", async () => {
        const { signAccountContentKeyBindingV1 } = await import("@happier-dev/protocol/crypto/accountContentKeyBindingV1");
        const tweetnacl = (await import("tweetnacl")).default;
        const { PrivateLabelStoredV1Schema, openPrivateLabelV1 } = await import("@happier-dev/protocol/crypto/privateLabelV1");
        const rotated = await (await import("@/testkit/rotatedAccount")).createRotatedE2eeAccount({ seed: 86 });
        const signingKeyPair = tweetnacl.sign.keyPair();
        const contentKeyPair = tweetnacl.box.keyPair();
        const accountId = rotated?.accountId ?? (await db.account.create({
            data: {
                publicKey: Buffer.from(signingKeyPair.publicKey).toString("hex"),
                encryptionMode: "e2ee",
                contentPublicKey: Buffer.from(contentKeyPair.publicKey),
                contentPublicKeySig: signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signingKeyPair.secretKey,
                    contentPublicKey: contentKeyPair.publicKey,
                }),
            },
            select: { id: true },
        })).id;
        const userSessionToken = await auth.createToken(accountId, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();
            const authorizeQuery = new URLSearchParams({
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge: codeChallenge,
                code_challenge_method: "S256",
                state: "e2ee-consent-state",
                scope: "mcp:tools",
                resource: "https://home.happier.example/mcp",
            }).toString();

            const resume = await app.inject({
                method: "GET", url: `/oauth/mcp/authorize?${authorizeQuery}&resume=1`,
                headers: { accept: "application/json", authorization: `Bearer ${userSessionToken}` },
            });
            expect(resume.statusCode).toBe(200);
            expect(resume.headers["set-cookie"]).toBeUndefined();
            const approved = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: { decision: "approve", consent_token: resume.json().consentToken, grant: API_TOKEN_FULL_GRANT_V1 } });
            expect(approved.statusCode).toBe(200);
            const code = new URL(approved.json().redirectUrl).searchParams.get("code");
            expect(code).toBeTruthy();

            // 4. Token exchange succeeds on E2EE account and seals the default label
            const { result: tokenRes, summary } = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: code!,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: codeVerifier,
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            }));
            expect(tokenRes.statusCode, tokenRes.statusCode === 200
                ? undefined : tokenRes.json<{ error_description?: string }>().error_description).toBe(200);
            const accountReads = summary?.sqlFingerprints
                ?.filter(entry => entry.verb === "SELECT" && entry.table === "Account")
                .reduce((total, entry) => total + entry.count, 0);
            const cost = { accountReads, transactionScopes: summary?.txCount };
            console.log("[mcp oauth] token exchange cost", cost);
            // Taking the code commits on its own, so it stays used up when creating the token fails.
            // SQLite locks the Account with a write, PostgreSQL and MySQL with one more read.
            expect(cost).toEqual({ accountReads: process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID ? 4 : 3, transactionScopes: 2 });
            const tokenBody = tokenRes.json<{ token_id: string; access_token: string }>();
            expect(tokenBody.access_token).toBeTruthy();

            const storedRow = await db.accountApiToken.findUniqueOrThrow({
                where: { id: tokenBody.token_id },
                select: { label: true },
            });
            const storedLabel = PrivateLabelStoredV1Schema.parse(JSON.parse(storedRow.label));
            expect(storedLabel.content.t).toBe("encrypted");
            expect(storedLabel.recipients).toHaveLength(1);
            expect(storedLabel.recipients[0]!.accountId).toBe(accountId);
            if (rotated) {
                const { decodeBase64 } = await import("@happier-dev/protocol/crypto/base64");
                const { openEncryptedDataKeyEnvelopeV1 } = await import("@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1");
                const { loadXWingDraft11 } = await import("@happier-dev/protocol/crypto/xWingDraft11");
                const dataKey = openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(storedLabel.recipients[0]!.envelope.encryptedDataKey),
                    purpose: "private-label", recipient: rotated.currentRecipient, kem: await loadXWingDraft11(),
                });
                expect(dataKey).toBeInstanceOf(Uint8Array);
                expect(openPrivateLabelV1({
                    binding: { entity: "account_api_token", field: "label", id: tokenBody.token_id },
                    label: storedLabel, readPolicy: { kind: "account-owned", contentEncryptionMode: "e2ee" }, dataKey: dataKey ?? undefined,
                })).toBe(VALID_CIMD_DOCUMENT.client_name);
            }
        } finally {
            await app.close();
        }
    });

    it("continues a fresh Web sign-in into Home consent without a cross-site session cookie", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-oauth-w8b-w5-${Date.now()}` },
        });
        const userSessionToken = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        await app.ready();
        try {
            const { codeChallenge } = createPkcePair();
            const authorizeParams = new URLSearchParams({
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge: codeChallenge,
                code_challenge_method: "S256",
                state: "w8b-signin-bridge-state",
                scope: "mcp:tools",
                resource: "https://home.happier.example/mcp",
            });

            const unauthGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${authorizeParams.toString()}`,
                headers: { accept: "text/html,application/xhtml+xml" },
            });
            expect(unauthGet.statusCode).toBe(302);
            expect(unauthGet.headers["set-cookie"]).toBeUndefined();
            expect(fetchClientMetadata).not.toHaveBeenCalled();
            const signInUrl = new URL(unauthGet.headers.location!);
            expect(signInUrl.searchParams.get("server")).toBe("https://home.happier.example");
            const returnToRaw = signInUrl.searchParams.get("returnTo");
            expect(returnToRaw).toBeTruthy();
            const returnToUrl = new URL(returnToRaw!);
            expect(returnToUrl.origin).toBe("https://home.happier.example");
            expect(returnToUrl.pathname).toBe("/oauth/mcp/authorize");
            expect(returnToUrl.searchParams.get("response_type")).toBe("code");
            expect(returnToUrl.searchParams.get("client_id")).toBe(VALID_CLIENT_ID);
            expect(returnToUrl.searchParams.get("redirect_uri")).toBe(VALID_REDIRECT_URI);
            expect(returnToUrl.searchParams.get("code_challenge")).toBe(codeChallenge);
            expect(returnToUrl.searchParams.get("code_challenge_method")).toBe("S256");
            expect(returnToUrl.searchParams.get("state")).toBe("w8b-signin-bridge-state");
            expect(returnToUrl.searchParams.get("scope")).toBe("mcp:tools");
            expect(returnToUrl.searchParams.get("resource")).toBe("https://home.happier.example/mcp");

            returnToUrl.searchParams.set("resume", "1");
            const resumeUrl = returnToUrl.pathname + returnToUrl.search;
            const signedOutResume = await app.inject({ method: "GET", url: resumeUrl, headers: { accept: "application/json" } });
            expect(signedOutResume.statusCode).toBe(401);
            const resume = await app.inject({
                method: "GET",
                url: resumeUrl,
                headers: {
                    accept: "application/json",
                    authorization: `Bearer ${userSessionToken}`,
                },
            });
            expect(resume.statusCode).toBe(200);
            expect(resume.headers['set-cookie']).toBeUndefined();
            const { consentToken } = resume.json();
            expect(consentToken).toMatch(/^[a-zA-Z0-9_-]+$/u);
            const denied = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${userSessionToken}` },
                payload: { decision: "deny", consent_token: consentToken } });
            expect(denied.statusCode).toBe(200);
            expect(new URL(denied.json().redirectUrl).searchParams.get("error")).toBe("access_denied");

        } finally {
            await app.close();
        }
    });
    it.each(["json", "web"] as const)("refuses omitted %s approval and accepts grant-free denial", async (entry) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        try {
            const submit = async (decision: "approve" | "deny", grant?: unknown) => {
                const { codeChallenge } = createPkcePair();
                const request = {
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: `selection-${decision}`,
                };
                const headers = { authorization: `Bearer ${bearer}`, accept: "application/json" };
                const resume = entry === "web" ? await app.inject({
                    method: "GET",
                    url: `/oauth/mcp/authorize?${new URLSearchParams({ ...request, resume: "1" })}`,
                    headers,
                }) : null;
                if (resume) expect(resume.statusCode).toBe(200);
                const consentToken = resume?.json<{ consentToken: string }>().consentToken;
                if (resume) expect(consentToken).toBeTruthy();
                return app.inject({
                    method: "POST",
                    url: "/oauth/mcp/authorize",
                    headers,
                    payload: { ...(resume ? { consent_token: consentToken } : request), decision,
                        ...(grant === undefined ? {} : { grant }) },
                });
            };
            const denied = await submit("deny");
            expect(denied.statusCode).toBe(200);
            const deniedBody = denied.json<{ redirectUrl: string }>();
            const callback = new URL(deniedBody.redirectUrl);
            expect(callback.searchParams.get("error")).toBe("access_denied");
            expect(callback.searchParams.get("state")).toBe("selection-deny");
            expect(callback.searchParams.has("code")).toBe(false);

            const omitted = await submit("approve");
            expect(omitted.statusCode).toBe(400);
            expect(omitted.json()).toMatchObject({ error: "invalid_request" });
            expect(omitted.json()).not.toHaveProperty("code");
            expect(omitted.headers.location).toBeUndefined();
            const malformed = await submit("approve", { actions: { ids: 42 } });
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toMatchObject({ error: "invalid_request", reason: "invalid_access_selection" });
            expect(malformed.json()).not.toHaveProperty("code");
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("refuses omitted approval from an older form and accepts a fresh explicit connection", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        try {
            const request = {
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge: createPkcePair().codeChallenge,
                code_challenge_method: "S256",
                state: "restart",
            };
            const headers = { authorization: `Bearer ${bearer}`, accept: "application/json" };
            const resume = () => app.inject({
                method: "GET", headers,
                url: `/oauth/mcp/authorize?${new URLSearchParams({ ...request, resume: "1" })}`,
            });
            const old = await resume();
            expect(old.statusCode).toBe(200);
            const legacyToken = old.json<{ consentToken: string }>().consentToken;
            expect(legacyToken).toBeTruthy();
            const stale = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    ...request, consent_token: legacyToken, decision: "approve",
                }).toString(),
            });
            expect(stale.statusCode).toBe(415);
            expect(stale.headers.location).toBeUndefined();
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);

            const fresh = await resume();
            expect(fresh.statusCode).toBe(200);
            const restarted = await app.inject({
                method: "POST", url: "/oauth/mcp/authorize", headers,
                payload: { decision: "approve", grant: API_TOKEN_FULL_GRANT_V1,
                    consent_token: fresh.json<{ consentToken: string }>().consentToken },
            });
            expect(restarted.statusCode).toBe(200);
            expect(new URL(restarted.json<{ redirectUrl: string }>().redirectUrl).searchParams.has("code")).toBe(true);
        } finally {
            await app.close();
        }
    });

    it.each(["web", "direct"] as const)("does not grant encrypted content from a bare %s consent choice", async (entry) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const fetchClientMetadata = vi.fn(async () => VALID_CIMD_DOCUMENT);
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();
            const request = {
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge: codeChallenge,
                code_challenge_method: "S256",
            };
            const headers = { authorization: `Bearer ${bearer}`, accept: "application/json" };
            let authorization: Record<string, string> = request;
            if (entry === "web") {
                const resume = await app.inject({
                    method: "GET",
                    url: `/oauth/mcp/authorize?${new URLSearchParams({ ...request, resume: "1" })}`,
                    headers,
                });
                expect(resume.statusCode).toBe(200);
                const { consentToken } = resume.json<{ consentToken: string }>();
                expect(consentToken).toBeTruthy();
                authorization = { consent_token: consentToken };
                fetchClientMetadata.mockRejectedValue(new Error("Client metadata unavailable after resume"));
            }
            const approve = (choice = {}) => app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers,
                payload: { ...authorization, decision: "approve", grant: API_TOKEN_FULL_GRANT_V1, ...choice },
            });
            const refused = await approve({ encrypted_content: "via_home" });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toMatchObject({ error: "invalid_request", reason: "invalid_access_selection" });
            expect(refused.json()).not.toHaveProperty("redirectUrl");

            const approved = await approve();
            expect(approved.statusCode, approved.body).toBe(200);
            const code = new URL(approved.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("code");
            expect(code).toBeTruthy();
            const exchanged = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code", code: code!,
                    redirect_uri: VALID_REDIRECT_URI, client_id: VALID_CLIENT_ID, code_verifier: codeVerifier,
                }).toString(),
            });
            expect(exchanged.statusCode).toBe(200);
            const { token_id } = exchanged.json<{ token_id: string }>();
            const row = await db.accountApiToken.findUniqueOrThrow({ where: { id: token_id } });
            const grant = ApiTokenGrantV1Schema.parse(row.accessGrant);
            expect(grant.oauth).toEqual({ resource: "https://home.happier.example/mcp", scope: "mcp:tools", labelSource: "app" });
        } finally {
            await app.close();
        }
    });

    it("carries the web consent facts and returns OAuth refusals from resume", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const callback = "http://127.0.0.1:48231/mcp/callback";
        const fetchClientMetadata = vi.fn(async () => ({
            ...VALID_CIMD_DOCUMENT, redirect_uris: ["http://127.0.0.1/mcp/callback"],
        }));
        const app = createTestApp({ oauth: { fetchClientMetadata } });
        try {
            const resource = "https://home.happier.example/mcp";
            const query = {
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: callback,
                code_challenge_method: "S256",
                code_challenge: createPkcePair().codeChallenge,
                resource,
            };
            const path = "/oauth/mcp/authorize";
            const browser = await app.inject({
                method: "GET", headers: { accept: "text/html" },
                url: `${path}?${new URLSearchParams(query)}`,
            });
            expect(browser.statusCode).toBe(302);
            const webUrl = new URL(String(browser.headers.location));
            const returnUrl = new URL(webUrl.searchParams.get("returnTo")!);
            expect(returnUrl.origin).toBe("https://home.happier.example");
            expect(returnUrl.pathname).toBe(path);
            expect(returnUrl.searchParams.get("redirect_uri")).toBe(callback);
            expect(fetchClientMetadata).not.toHaveBeenCalled();

            const resume = (overrides: Partial<typeof query> = {}) => app.inject({
                method: "GET", headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
                url: `${path}?${new URLSearchParams({ ...query, ...overrides, resume: "1" })}`,
            });
            const resumed = await resume();
            expect(resumed.statusCode).toBe(200);
            const facts = resumed.json<{ expiresAt?: string }>();
            expect(facts).toMatchObject({
                consentToken: expect.any(String),
                clientName: VALID_CIMD_DOCUMENT.client_name,
                nameOrigin: "app",
                returnsTo: { host: "127.0.0.1:48231", loopback: true },
                resource,
            });
            expect(Date.parse(facts.expiresAt ?? "")).toBeGreaterThan(Date.now());
            expect(facts).not.toHaveProperty("codeChallenge");

            for (const [overrides, error] of [
                [{ client_id: "not-an-https-client" }, "invalid_client"],
                [{ redirect_uri: "http://127.0.0.1:48231/mcp/other-callback" }, "invalid_request"],
                [{ resource: "https://another-home.example/mcp" }, "invalid_target"],
            ] as const) {
                const refused = await resume(overrides);
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toMatchObject({ error });
                expect(refused.headers.location).toBeUndefined();
            }
        } finally {
            await app.close();
        }
    });

    it("carries the web consent across refused choices and settles it exactly once", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const signIn = { signIn: "new", kind: "account", authority: "present_user" } as const;
        const ownerBearer = await auth.createToken(owner.id, undefined, signIn);
        const otherBearer = await auth.createToken(other.id, undefined, signIn);
        const profileId = randomUUID();
        const profileContent = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: "One decision", unlistedDefault: "off", actions: { "session.list": {} } },
        } as const;
        const born = await createArtifact({
            actorUserId: owner.id,
            artifactId: profileId,
            header: Buffer.from(encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profileContent)), "base64"),
            body: Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify(profileContent) }), "base64"),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
        });
        expect(born.ok).toBe(true);
        const storedProfile = await db.artifact.findUniqueOrThrow({ where: { id: profileId } });
        const profileRevision = { headerVersion: storedProfile.headerVersion, bodyVersion: storedProfile.bodyVersion };
        const choice = { ...API_TOKEN_FULL_GRANT_V1,
            approvalProfile: { profileId, profileRevision }, actions: { families: [], ids: ["session.list"] } };
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        try {
            const tuple = {
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge_method: "S256",
                code_challenge: createPkcePair().codeChallenge,
                state: "one-real-decision",
            };
            const path = "/oauth/mcp/authorize";
            const headers = (bearer: string) => ({ authorization: `Bearer ${bearer}`, accept: "application/json" });
            const resume = async () => {
                const response = await app.inject({
                    method: "GET", headers: headers(ownerBearer),
                    url: `${path}?${new URLSearchParams({ ...tuple, resume: "1" })}`,
                });
                expect(response.statusCode).toBe(200);
                return response.json<{ consentToken: string; expiresAt: string }>();
            };
            const submit = (bearer: string, consentToken: string, decision: "approve" | "deny", grant?: unknown) => app.inject({
                method: "POST", url: path, headers: headers(bearer),
                payload: { consent_token: consentToken, decision, ...(grant === undefined ? {} : { grant }) },
            });
            const assertExpired = (response: Awaited<ReturnType<typeof submit>>) => {
                expect(response.statusCode).toBe(400);
                expect(response.json()).toMatchObject({ error: "invalid_request", reason: "consent_expired" });
                expect(response.headers.location).toBeUndefined();
                expect(response.json()).not.toHaveProperty("redirectUrl");
            };

            const { consentToken } = await resume();
            assertExpired(await submit(otherBearer, consentToken, "approve", API_TOKEN_FULL_GRANT_V1));
            assertExpired(await submit(otherBearer, consentToken, "deny"));
            assertExpired(await submit(ownerBearer, randomBytes(32).toString("base64url"), "deny"));
            const empty = await submit(ownerBearer, consentToken, "approve");
            expect(empty.statusCode).toBe(400);
            expect(empty.json()).toMatchObject({ error: "invalid_request", reason: "access_selection_required" });
            expect(empty.json()).not.toHaveProperty("redirectUrl");

            const malformed = await submit(ownerBearer, consentToken, "approve", { actions: { ids: 42 } });
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toMatchObject({ error: "invalid_request", reason: "invalid_access_selection" });
            expect(malformed.json()).not.toHaveProperty("code");

            const withBothPaths = (value: string | null, authorization?: string) => app.inject({
                method: "POST", url: path, headers: authorization ? headers(authorization) : {},
                payload: { ...tuple, consent_token: value, decision: "approve", grant: API_TOKEN_FULL_GRANT_V1 },
            });
            assertExpired(await withBothPaths(null, ownerBearer));
            assertExpired(await withBothPaths(consentToken, otherBearer));
            expect((await withBothPaths(consentToken)).statusCode).toBe(401);

            const wrongRevision = await submit(ownerBearer, consentToken, "approve", {
                ...choice, approvalProfile: { profileId, profileRevision: { ...profileRevision, bodyVersion: profileRevision.bodyVersion + 1 } },
            });
            expect(wrongRevision.statusCode).toBe(400);
            expect(McpOAuthWebConsentRefusalV1Schema.parse(wrongRevision.json()))
                .toMatchObject({ error: "invalid_request", reason: "approval_profile_changed" });
            expect(wrongRevision.json()).not.toHaveProperty("code");

            const readBoth = databaseLatch();
            const resumeReads = databaseLatch();
            const readSnapshot = databaseTransactions.inReadSnapshot;
            let reads = 0;
            // Delay the real DB snapshot's delivery, after it has released its connection.
            const snapshot = vi.spyOn(databaseTransactions, "inReadSnapshot").mockImplementation(async (read, options) => {
                let selectedProfile = false;
                const value = await readSnapshot(tx => read(new Proxy(tx, {
                    get(inner, key, innerReceiver) {
                        if (key !== "artifact") return Reflect.get(inner, key, innerReceiver);
                        return new Proxy(inner.artifact, { get(model, method, modelReceiver) {
                            if (method !== "findFirst") return Reflect.get(model, method, modelReceiver);
                            return async (...query: Parameters<typeof model.findFirst>) => {
                                const row = await model.findFirst(...query);
                                if (query[0]?.where?.id === profileId) selectedProfile = true;
                                return row;
                            };
                        } });
                    },
                })), options);
                if (selectedProfile) {
                    if (++reads === 2) readBoth.release();
                    await resumeReads.promise;
                }
                return value;
            });
            const approvals = [submit(ownerBearer, consentToken, "approve", choice), submit(ownerBearer, consentToken, "approve", choice)];
            const both = Promise.all(approvals);
            try {
                const first = await Promise.race([
                    readBoth.promise.then(() => ({ stage: "held" })),
                    ...approvals.map(approval => approval.then(response => ({ stage: "settled", status: response.statusCode }))),
                ]);
                expect(first).toEqual({ stage: "held" });
            } finally {
                resumeReads.release();
                snapshot.mockRestore();
                await both;
            }
            const results = await both;
            expect(results.map(response => response.statusCode).sort()).toEqual([200, 400]);
            assertExpired(results.find(response => response.statusCode === 400)!);
            const callback = new URL(results.find(response => response.statusCode === 200)!.json<{ redirectUrl: string }>().redirectUrl);
            expect(callback.searchParams.get("state")).toBe(tuple.state);
            expect(callback.searchParams.has("code")).toBe(true);
            assertExpired(await submit(ownerBearer, consentToken, "approve", API_TOKEN_FULL_GRANT_V1));

            const denial = await resume();
            const denied = await submit(ownerBearer, denial.consentToken, "deny");
            expect(denied.statusCode).toBe(200);
            expect(new URL(denied.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("error")).toBe("access_denied");
            assertExpired(await submit(ownerBearer, denial.consentToken, "approve", API_TOKEN_FULL_GRANT_V1));

            const expiring = await resume();
            const expiry = Date.parse(expiring.expiresAt);
            const clock = vi.spyOn(Date, "now").mockReturnValue(expiry - 1);
            try {
                const refused = await submit(ownerBearer, expiring.consentToken, "approve");
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toMatchObject({ reason: "access_selection_required" });
                clock.mockReturnValue(expiry + 1);
                assertExpired(await submit(ownerBearer, expiring.consentToken, "deny"));
                assertExpired(await submit(ownerBearer, expiring.consentToken, "approve", API_TOKEN_FULL_GRANT_V1));
            } finally {
                clock.mockRestore();
            }
        } finally {
            await app.close();
        }
    });

    it("completes a sign-in whose steps reach different servers, and uses each code once", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${bearer}`, accept: "application/json" };
        const dependencies = { oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } };
        // Two API replicas share only the database.
        const first = createTestApp(dependencies);
        const second = createTestApp(dependencies);
        const path = "/oauth/mcp/authorize";
        const open = async (codeChallenge: string) => {
            const response = await first.inject({ method: "GET", headers, url: `${path}?${new URLSearchParams({
                response_type: "code", client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI,
                code_challenge_method: "S256", code_challenge: codeChallenge, state: "replica-state", resume: "1",
            })}` });
            expect(response.statusCode).toBe(200);
            return response.json<{ consentToken: string }>().consentToken;
        };
        const decide = (consentToken: string, decision: "approve" | "deny") => second.inject({
            method: "POST", url: path, headers,
            payload: { consent_token: consentToken, decision, ...(decision === "approve" ? { grant: API_TOKEN_FULL_GRANT_V1 } : {}) },
        });
        const approve = async () => {
            const { codeVerifier, codeChallenge } = createPkcePair();
            const response = await decide(await open(codeChallenge), "approve");
            expect(response.json()).toMatchObject({ state: "replica-state" });
            return { code: response.json<{ code: string }>().code, codeVerifier };
        };
        const exchange = (app: AppFastify, issued: Awaited<ReturnType<typeof approve>>) => app.inject({
            method: "POST", url: "/oauth/mcp/token", payload: {
                grant_type: "authorization_code", code: issued.code, code_verifier: issued.codeVerifier,
                client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI,
            },
        });
        const tokens = () => db.accountApiToken.count({ where: { accountId: account.id } });
        try {
            const issued = await approve();
            const stored = JSON.stringify(await db.repeatKey.findMany());
            for (const secret of [issued.code, account.id, "Claude.ai", "replica-state"]) expect(stored).not.toContain(secret);
            const exchanged = await exchange(first, issued);
            expect(exchanged.statusCode).toBe(200);
            const { access_token: accessToken } = exchanged.json<{ access_token: string }>();
            await expect(auth.verifyPat(accessToken)).resolves.toMatchObject({ ok: true });
            for (const app of [first, second]) {
                const again = await exchange(app, issued);
                expect([again.statusCode, again.json()]).toEqual([400, expect.objectContaining({ error: "invalid_grant" })]);
            }

            const raced = await approve();
            const results = await Promise.all([exchange(first, raced), exchange(second, raced)]);
            expect(results.map(response => response.statusCode).sort()).toEqual([200, 400]);
            expect(await tokens()).toBe(2);

            const late = await approve();
            const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60 * 1000 + 1);
            try {
                expect((await exchange(first, late)).json()).toMatchObject({ error: "invalid_grant" });
            } finally {
                clock.mockRestore();
            }
            expect(await tokens()).toBe(2);

            await db.repeatKey.deleteMany();
            const denied = await decide(await open(createPkcePair().codeChallenge), "deny");
            expect(new URL(denied.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("error")).toBe("access_denied");
            expect(await db.repeatKey.count()).toBe(0);
            expect(await tokens()).toBe(2);
        } finally {
            await first.close();
            await second.close();
        }
    });

    it("projects the owning Account's profile eligibility and reassesses it when deciding", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const signIn = { signIn: "new", kind: "account", authority: "present_user" } as const;
        await makeShareEligibleForTest(owner.id, recipient.id);
        const ownerBearer = await auth.createToken(owner.id, undefined, signIn);
        const recipientBearer = await auth.createToken(recipient.id, undefined, signIn);
        const profileId = randomUUID();
        const body = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: "Profile with a changing audience", unlistedDefault: "off", actions: {} },
        } as const;
        const createProfile = async (id: string) => {
            const created = await createArtifact({
                actorUserId: owner.id, artifactId: id,
                header: Buffer.from(encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(body)), "base64"),
                body: Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify(body) }), "base64"),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
            });
            expect(created.ok).toBe(true);
        };
        await createProfile(profileId);
        const { headerVersion, bodyVersion } = await db.artifact.findUniqueOrThrow({ where: { id: profileId } });
        const share = (accessLevel: "view" | "edit") => databaseTransactions.inTx(tx => setArtifactAccessGrantInTx(tx, {
            actorAccountId: owner.id, artifactId: profileId,
            principal: { kind: "account", accountId: recipient.id }, accessLevel,
        }));
        expect(await share("view")).toMatchObject({ ok: true });
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        try {
            const path = "/oauth/mcp/authorize";
            const query = new URLSearchParams({ response_type: "code", client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI, code_challenge_method: "S256", code_challenge: createPkcePair().codeChallenge, resume: "1" });
            const headers = (bearer: string) => ({ authorization: `Bearer ${bearer}`, accept: "application/json" });
            const opened = await app.inject({ method: "GET", url: `${path}?${query}`, headers: headers(ownerBearer) });
            expect(opened.statusCode).toBe(200);
            const issued = opened.json<{ consentToken: string }>();
            const eligibility = async (bearer: string) => {
                const response = await app.inject({ method: "GET", url: "/oauth/mcp/approval-profile-eligibility", headers: headers(bearer) });
                expect(response.statusCode).toBe(200);
                return response.json();
            };
            expect(await eligibility(ownerBearer)).toMatchObject({
                profiles: [{ profileId, ownerExclusive: true }], unlistedReason: "profile_unavailable",
            });
            expect(await eligibility(recipientBearer)).toMatchObject({ profiles: [] });
            expect(await share("edit")).toMatchObject({ ok: true });
            const copiedId = randomUUID();
            await createProfile(copiedId);
            expect(await eligibility(ownerBearer)).toMatchObject({ profiles: expect.arrayContaining([
                { profileId, ownerExclusive: false, reason: "not_owner_exclusive" },
                { profileId: copiedId, ownerExclusive: true },
            ]) });
            const decide = (grant: unknown) => app.inject({ method: "POST", url: path, headers: headers(ownerBearer),
                payload: { decision: "approve", consent_token: issued.consentToken, grant } });
            const refused = await decide({ ...API_TOKEN_FULL_GRANT_V1,
                approvalProfile: { profileId, profileRevision: { headerVersion, bodyVersion } } });
            expect(refused.statusCode).toBe(400);
            expect(refused.json()).toMatchObject({ reason: "approval_profile_not_owner_exclusive" });
            const copied = await db.artifact.findUniqueOrThrow({ where: { id: copiedId }, select: { headerVersion: true, bodyVersion: true } });
            expect((await decide({ ...API_TOKEN_FULL_GRANT_V1,
                approvalProfile: { profileId: copiedId, profileRevision: copied } })).statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });

    it("carries the web consent label provenance into the Account token list and changes it on rename", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const bearer = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const longName = "A".repeat(140);
        const allowedName = `Assistant ${longName}`.slice(0, 120);
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => ({ ...VALID_CIMD_DOCUMENT,
            client_name: `  Assistant\u202e \u0000${longName}  `,
        }) } });
        const {
            ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
            AccountApiTokensListActionOutputV1Schema, AccountApiTokensUpdateActionOutputV1Schema,
        } = await import("@happier-dev/protocol/auth/accountApiTokens");
        const { registerAccountApiTokenManagementRoutes } = await import("@/app/api/routes/auth/registerAccountApiTokenManagementRoutes");
        registerAccountApiTokenManagementRoutes(app);
        try {
            const { codeVerifier, codeChallenge } = createPkcePair();
            const tuple = {
                response_type: "code",
                client_id: VALID_CLIENT_ID,
                redirect_uri: VALID_REDIRECT_URI,
                code_challenge_method: "S256",
                code_challenge: codeChallenge,
            };
            const path = "/oauth/mcp/authorize";
            const resume = await app.inject({
                method: "GET", headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
                url: `${path}?${new URLSearchParams({ ...tuple, resume: "1" })}`,
            });
            expect(resume.statusCode).toBe(200);
            const { consentToken, clientName, tokenLifetimeDays } =
                resume.json<{ consentToken: string; clientName: string; tokenLifetimeDays: number }>();
            expect(clientName).toBe(allowedName);
            await auth.signOutEverywhere(account.id);
            const decidingBearer = await auth.createToken(account.id, undefined, {
                signIn: "new", kind: "account", authority: "present_user",
            });
            const headers = { authorization: `Bearer ${decidingBearer}`, accept: "application/json" };
            const approved = await app.inject({
                method: "POST", url: path, headers,
                payload: { decision: "approve", consent_token: consentToken, grant: API_TOKEN_FULL_GRANT_V1 },
            });
            expect(approved.statusCode).toBe(200);
            const code = new URL(approved.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("code");
            expect(code).toBeTruthy();
            const exchanged = await app.inject({
                method: "POST", url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code", code: code!, client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI, code_verifier: codeVerifier,
                }).toString(),
            });
            expect(exchanged.statusCode).toBe(200);
            const { token_id: tokenId, expires_in: expiresIn, access_token: access, refresh_token: refresh } =
                exchanged.json<{ token_id: string; expires_in: number; access_token: string; refresh_token: string }>();
            expect(tokenLifetimeDays).toBeGreaterThan(0);
            expect(tokenLifetimeDays * 86400).toBe(expiresIn);

            // Using the connection renews it; one nobody used for its whole lifetime has ended.
            const lifetimeMs = expiresIn * 1000;
            const almostOver = new Date(Date.now() + 60_000);
            const setExpiry = (at: Date) => db.accountApiToken.update({ where: { id: tokenId }, data: { expiresAt: at, lastUsedAt: null } });
            const readExpiry = async () => (await db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId } })).expiresAt!.getTime();
            const renew = (body: Record<string, string>) => app.inject({
                method: "POST", url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({ grant_type: "refresh_token", client_id: VALID_CLIENT_ID, ...body }).toString(),
            });
            await setExpiry(almostOver);
            expect(await auth.verifyPat(access)).toMatchObject({ ok: true });
            expect(await readExpiry()).toBeGreaterThan(Date.now() + lifetimeMs - 60_000);
            await setExpiry(almostOver);
            const renewed = await renew({ refresh_token: refresh });
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect(renewed.headers["cache-control"]).toBe("no-store");
            const again = renewed.json<{ access_token: string; expires_in: number; token_id: string }>();
            expect(again).toMatchObject({ expires_in: expiresIn, token_id: tokenId, token_type: "Bearer", scope: "mcp:tools" });
            expect(await auth.verifyPat(again.access_token)).toMatchObject({ ok: true, credentialId: tokenId });
            expect(await readExpiry()).toBeGreaterThan(Date.now() + lifetimeMs - 60_000);
            expect((await renew({ refresh_token: refresh, resource: "https://other.example/mcp" })).json()).toMatchObject({ error: "invalid_target" });
            expect((await renew({})).json()).toMatchObject({ error: "invalid_request" });
            await setExpiry(new Date(Date.now() - 1000));
            const ended = await renew({ refresh_token: refresh });
            expect([ended.statusCode, ended.json()]).toMatchObject([400, { error: "invalid_grant" }]);
            await setExpiry(new Date(Date.now() + lifetimeMs));
            // A key made by hand has the end its owner chose and is no assistant's connection.
            const handMadeId = randomUUID();
            const chosenEnd = new Date(Date.now() + 60_000);
            const handMade = await auth.createApiToken({ accountId: account.id, tokenId: handMadeId, expiresAt: chosenEnd,
                label: await preparePlainAccountApiTokenLabel(account.id, "By hand") });
            expect((await renew({ refresh_token: handMade.token })).json()).toMatchObject({ error: "invalid_grant" });
            expect((await db.accountApiToken.findUniqueOrThrow({ where: { id: handMadeId } })).expiresAt).toEqual(chosenEnd);
            const list = async () => {
                const response = await app.inject({
                    method: "POST", url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, headers, payload: { tokenId },
                });
                expect(response.statusCode).toBe(200);
                return AccountApiTokensListActionOutputV1Schema.parse(response.json()).tokens[0];
            };
            expect(await list()).toMatchObject({
                tokenId, label: { content: { t: "plain", v: allowedName } }, labelSource: "app",
            });
            const label = await preparePlainAccountApiTokenLabel(account.id, "My assistant");
            const renamed = await app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, headers, payload: { tokenId, label },
            });
            expect(renamed.statusCode).toBe(200);
            expect(AccountApiTokensUpdateActionOutputV1Schema.parse(renamed.json()).apiToken).toMatchObject({
                tokenId, labelSource: "person",
            });
            expect(await list()).toMatchObject({
                label: { content: { t: "plain", v: "My assistant" } }, labelSource: "person",
                grant: { oauth: { resource: "https://home.happier.example/mcp", scope: "mcp:tools" } },
            });
        } finally {
            await app.close();
        }
    });

});
