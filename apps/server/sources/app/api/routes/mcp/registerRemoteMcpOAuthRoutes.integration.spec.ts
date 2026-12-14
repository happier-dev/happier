import { createHash, randomBytes } from "node:crypto";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
} from "@happier-dev/protocol/auth/accountApiTokens";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ACCOUNT_PLAN_GET_ACTION_ID } from "@happier-dev/protocol/actions/actionIds";
import { listActionSpecMcpToolBindings } from "@happier-dev/protocol/actions/actionSpecs";
import { prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import { auth } from "@/app/auth/auth";
import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

import {
    registerRemoteMcpRoutes,
    type RegisterRemoteMcpRoutesDependencies,
} from "./registerRemoteMcpRoutes";

function createPkcePair(): Readonly<{ codeVerifier: string; codeChallenge: string }> {
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    return { codeVerifier, codeChallenge };
}

function createTestApp(dependencies: RegisterRemoteMcpRoutesDependencies = {}): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerRemoteMcpRoutes(typed, dependencies);
    return typed;
}

function findMcpToolNameForActionId(actionId: string): string {
    const entry = listActionSpecMcpToolBindings().find(([, id]) => id === actionId);
    if (!entry) {
        throw new Error(`No MCP tool binding found for actionId: ${actionId}`);
    }
    return entry[0];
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

describe("Remote Home MCP OAuth 2.1 + PKCE + CIMD (integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-remote-mcp-oauth-",
            initAuth: true,
            initEncrypt: true,
            env: {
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
            () => db.artifact.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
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
                grant_types_supported: ["authorization_code"],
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

    it("lets only Connect and Manage give an assistant the encrypted-content consent", async () => {
        const { createRotatedE2eeAccount } = await import("@/testkit/rotatedAccount");
        const account = { id: (await createRotatedE2eeAccount({ seed: 91 })).accountId };
        const signIn = (accountId: string) => auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const person = await signIn(account.id);
        const app = createTestApp({ oauth: { fetchClientMetadata: async () => VALID_CIMD_DOCUMENT } });
        registerAccountApiTokenManagementRoutes(app);
        const resource = "https://home.happier.example/mcp";
        const binding = { resource, scope: "mcp:tools" };
        // Home stores the person's proof without being able to check it; the daemon checks it (CLI composed tests).
        const proof = "p".repeat(43);
        const consent = { ...binding, encryptedContent: "via_home", encryptedContentProof: proof };
        const give = { oauthEncryptedContent: "via_home", oauthEncryptedContentProof: proof };
        const exchange = async (extra: object, bearer = person) => {
            const { codeVerifier, codeChallenge } = createPkcePair();
            const approved = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${bearer}` }, payload: { decision: "approve", response_type: "code",
                    client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI, code_challenge: codeChallenge,
                    code_challenge_method: "S256", scope: "mcp:tools", resource, ...extra } });
            expect(approved.statusCode, approved.body).toBe(200);
            return app.inject({ method: "POST", url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({
                    grant_type: "authorization_code", code: approved.json().code, redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID, code_verifier: codeVerifier, resource }).toString() });
        };
        const connect = async (extra: object) => {
            const issued = await exchange(extra);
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
            // Connect: the separate approval field gives it, and a grant alone can't smuggle it in.
            const connectedId = crypto.randomUUID();
            const connected = await connect({ encrypted_content: "via_home", encrypted_content_proof: proof, token_id: connectedId });
            expect(connected.tokenId).toBe(connectedId);
            expect((await readGrant(connected.tokenId)).oauth).toEqual(consent);
            // The consent comes with its proof and the token id the proof names, or not at all.
            for (const partial of [{ encrypted_content: "via_home" }, { encrypted_content: "via_home", token_id: crypto.randomUUID() },
                { encrypted_content_proof: proof, token_id: crypto.randomUUID() }]) {
                const { codeChallenge } = createPkcePair();
                const refusedConnect = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                    headers: { authorization: `Bearer ${person}` }, payload: { decision: "approve", response_type: "code",
                        client_id: VALID_CLIENT_ID, redirect_uri: VALID_REDIRECT_URI, code_challenge: codeChallenge,
                        code_challenge_method: "S256", scope: "mcp:tools", resource, ...partial } });
                expect(refusedConnect.statusCode, JSON.stringify(partial)).toBe(400);
            }
            const withoutConsent = await connect({ grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: consent } });
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual(binding);

            // Manage: only the separate operand changes it, and only on a connected assistant.
            for (const grant of [{ ...API_TOKEN_FULL_GRANT_V1, oauth: consent },
                { ...API_TOKEN_FULL_GRANT_V1, oauth: { ...binding, resource: "https://elsewhere.example/mcp" } }]) {
                expect((await update(withoutConsent.tokenId, { grant })).statusCode).toBe(403);
            }
            expect((await update(withoutConsent.tokenId, give, connected.token)).statusCode).toBe(403);
            expect((await update(withoutConsent.tokenId, { oauthEncryptedContent: "via_home" })).statusCode).toBe(400);
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual(binding);
            expect((await update(withoutConsent.tokenId, give)).statusCode).toBe(200);
            expect((await readGrant(withoutConsent.tokenId)).oauth).toEqual(consent);

            // A permissions edit keeps the connection's limit and consent; withdrawing keeps the edited permissions.
            const actions = { families: [], ids: ["projects.list"] };
            expect((await update(connected.tokenId, { grant: { ...API_TOKEN_FULL_GRANT_V1, actions } })).statusCode).toBe(200);
            expect(await readGrant(connected.tokenId)).toMatchObject({ actions, oauth: consent });

            // A connection is refused outside MCP, so it can't make a child (embed) key that could hold
            // the consent; giving and withdrawing it on the connection itself works repeatedly.
            const embed = await child(connected.token, await readGrant(connected.tokenId).then(grant => ({ ...grant, oauth: binding })));
            expect(embed.statusCode, embed.body).toBe(403);
            for (const change of [{ oauthEncryptedContent: null }, give, { oauthEncryptedContent: null }]) {
                const changed = await update(connected.tokenId, change);
                expect(changed.statusCode, `${JSON.stringify(change)} ${changed.body}`).toBe(200);
            }
            const withdrawn = await readGrant(connected.tokenId);
            expect(withdrawn).toMatchObject({ actions });
            expect(withdrawn.oauth).toEqual(binding);

            // Ordinary tokens, embed parents and children never gain it, whatever their parent holds.
            const createOrdinary = async (grant: object) => {
                const tokenId = crypto.randomUUID();
                const created = await post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, person, { tokenId, grant,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Ordinary") });
                return { created, tokenId };
            };
            const refused = await createOrdinary({ ...API_TOKEN_FULL_GRANT_V1, oauth: consent });
            expect(refused.created.statusCode, refused.created.body).toBe(403);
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

    it("MCP-C3/R5: serves HTML browser consent page on GET and 302 redirects on form approve/deny while preserving PKCE and present_user binding", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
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
            const { codeVerifier, codeChallenge } = createPkcePair();

            // 1. Browser GET with Accept: text/html receives HTML consent page (not raw JSON)
            const htmlGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-state-1",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString()}`,
                headers: { accept: "text/html,application/xhtml+xml" },
            });
            expect(htmlGet.statusCode).toBe(200);
            expect(htmlGet.headers["content-type"]).toContain("text/html");
            expect(htmlGet.headers["x-frame-options"]).toBe("DENY");
            expect(htmlGet.body).toContain("Authorize Claude.ai");
            expect(htmlGet.body).toContain('action="/oauth/mcp/authorize"');

            // 2. Browser form POST deny returns 302 redirect with error=access_denied
            const denyForm = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: {
                    authorization: `Bearer ${userSessionToken}`,
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "text/html",
                },
                payload: new URLSearchParams({
                    decision: "deny",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-state-1",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(denyForm.statusCode).toBe(302);
            const denyLoc = new URL(String(denyForm.headers.location));
            expect(`${denyLoc.origin}${denyLoc.pathname}`).toBe(VALID_REDIRECT_URI);
            expect(denyLoc.searchParams.get("error")).toBe("access_denied");
            expect(denyLoc.searchParams.get("state")).toBe("browser-state-1");

            // 3. Browser form POST approve returns 302 redirect with authorization code
            const approveForm = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: {
                    authorization: `Bearer ${userSessionToken}`,
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "text/html",
                },
                payload: new URLSearchParams({
                    decision: "approve",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-state-1",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(approveForm.statusCode).toBe(302);
            const approveLoc = new URL(String(approveForm.headers.location));
            expect(`${approveLoc.origin}${approveLoc.pathname}`).toBe(VALID_REDIRECT_URI);
            const code = approveLoc.searchParams.get("code");
            expect(typeof code).toBe("string");
            expect(code!.length).toBeGreaterThanOrEqual(20);
            expect(approveLoc.searchParams.get("state")).toBe("browser-state-1");

            // 4. Exchange code with PKCE verifier -> valid Bearer token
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
            expect(typeof tokenRes.json().access_token).toBe("string");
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

    it("W4D-R7: completes native browser consent form POST without Authorization header via single-use consent_token, dispatches internal Home-domain Action with OAuth token, and preserves R3 403 on external non-MCP routes", async () => {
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

            // 1. Signed-in browser GET with session cookie receives HTML form with embedded single-use consent_token
            const htmlGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${new URLSearchParams({
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-cookie-state",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString()}`,
                headers: {
                    accept: "text/html",
                    cookie: `happier_mcp_oauth_session=${encodeURIComponent(userSessionToken)}`,
                },
            });
            expect(htmlGet.statusCode).toBe(200);
            const tokenMatch = htmlGet.body.match(/name="consent_token"\s+value="([^"]+)"/u);
            expect(tokenMatch?.[1]).toBeTruthy();
            const consentToken = tokenMatch![1]!;

            // 2. Submitting form POST without Authorization AND without consent_token fails closed with 401
            const unauthForm = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "text/html",
                },
                payload: new URLSearchParams({
                    decision: "approve",
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-cookie-state",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(unauthForm.statusCode).toBe(401);

            // 3. Submitting native browser form POST WITHOUT Authorization header succeeds using consent_token
            const approveForm = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "text/html",
                },
                payload: new URLSearchParams({
                    decision: "approve",
                    consent_token: consentToken,
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-cookie-state",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(approveForm.statusCode).toBe(302);
            const redirectLoc = new URL(String(approveForm.headers.location));
            const code = redirectLoc.searchParams.get("code");
            expect(typeof code).toBe("string");
            expect(redirectLoc.searchParams.get("state")).toBe("browser-cookie-state");

            // 4. Replaying the single-use consent_token fails with 401
            const replayForm = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    accept: "text/html",
                },
                payload: new URLSearchParams({
                    decision: "approve",
                    consent_token: consentToken,
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "browser-cookie-state",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(replayForm.statusCode).toBe(401);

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

    it("W5C-R7-CONSENT: mints happier_mcp_oauth_session cookie on authenticated GET and seals default token label for E2EE accounts", async () => {
        const { MCP_OAUTH_SESSION_COOKIE_NAME } = await import("./registerRemoteMcpOAuthRoutes");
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

            // 1. Authenticated GET mints the consent session cookie
            const authGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${authorizeQuery}`,
                headers: {
                    accept: "text/html",
                    authorization: `Bearer ${userSessionToken}`,
                },
            });
            expect(authGet.statusCode).toBe(200);
            const setCookieHeader = String(authGet.headers["set-cookie"] ?? "");
            expect(setCookieHeader).toContain(`${MCP_OAUTH_SESSION_COOKIE_NAME}=`);
            expect(setCookieHeader).toContain("HttpOnly");
            expect(setCookieHeader).toContain("SameSite=Lax");
            expect(setCookieHeader).toContain("Path=/oauth/mcp/authorize");
            const mintedCookiePair = setCookieHeader.split(";")[0]!;

            // 2. Subsequent cookie-only GET (no Authorization header) mints a fresh consent_token
            const cookieGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${authorizeQuery}`,
                headers: {
                    accept: "text/html",
                    cookie: mintedCookiePair,
                },
            });
            expect(cookieGet.statusCode).toBe(200);
            const consentTokenMatch = /name="consent_token" value="([^"]+)"/.exec(cookieGet.body);
            expect(consentTokenMatch?.[1]).toBeTruthy();

            // 3. Approve via HTML form POST with omitted label
            const formApprove = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    decision: "approve",
                    consent_token: consentTokenMatch![1]!,
                    response_type: "code",
                    client_id: VALID_CLIENT_ID,
                    redirect_uri: VALID_REDIRECT_URI,
                    code_challenge: codeChallenge,
                    code_challenge_method: "S256",
                    state: "e2ee-consent-state",
                    scope: "mcp:tools",
                    resource: "https://home.happier.example/mcp",
                }).toString(),
            });
            expect(formApprove.statusCode).toBe(302);
            const code = new URL(String(formApprove.headers.location)).searchParams.get("code");
            expect(code).toBeTruthy();

            // 4. Token exchange succeeds on E2EE account and seals the default label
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
            expect(tokenRes.statusCode, tokenRes.statusCode === 200
                ? undefined : tokenRes.json<{ error_description?: string }>().error_description).toBe(200);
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
                })).toMatch(/^MCP OAuth: /);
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

            // 1. Unauthenticated browser GET receives sign-in bridge link preserving exact authorize returnTo URL
            const unauthGet = await app.inject({
                method: "GET",
                url: `/oauth/mcp/authorize?${authorizeParams.toString()}`,
                headers: { accept: "text/html,application/xhtml+xml" },
            });
            expect(unauthGet.statusCode).toBe(200);
            expect(unauthGet.body).toContain('data-auth-required="true"');
            expect(unauthGet.body).not.toMatch(/name="consent_token"/u);
            const hrefMatch = unauthGet.body.match(/<a\s+href="([^"]+)"/u);
            expect(hrefMatch?.[1]).toBeTruthy();
            const decodedHref = hrefMatch![1]!
                .replace(/&amp;/gu, "&")
                .replace(/&quot;/gu, '"')
                .replace(/&#39;/gu, "'");
            const signInUrl = new URL(decodedHref);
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
            const homeConsent = await app.inject({
                method: "POST",
                url: "/oauth/mcp/authorize/continue",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({ consent_token: consentToken }).toString(),
            });
            expect(homeConsent.statusCode).toBe(200);
            expect(homeConsent.headers['content-security-policy']).toBe(
                "default-src 'none'; form-action 'self' https://claude.ai; frame-ancestors 'none'",
            );
            expect(unauthGet.headers['content-security-policy']).toBe(
                "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
            );
            expect(homeConsent.body).not.toContain('data-auth-required="true"');
            expect(homeConsent.body).toContain(`name="consent_token" value="${consentToken}"`);
            const explicitDenial = await app.inject({
                method: "POST", url: "/oauth/mcp/authorize",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({ ...Object.fromEntries(authorizeParams), consent_token: consentToken, decision: "deny" }).toString(),
            });
            expect(explicitDenial.statusCode).toBe(302);
            expect(new URL(explicitDenial.headers.location!).searchParams.get("error")).toBe("access_denied");
            const consumed = await app.inject({
                method: "POST", url: "/oauth/mcp/authorize/continue",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({ consent_token: consentToken }).toString(),
            });
            expect(consumed.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });
});
