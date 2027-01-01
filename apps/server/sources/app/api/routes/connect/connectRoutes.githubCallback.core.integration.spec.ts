import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The GitHub endpoints and avatar host are faked through the global fetch stub below.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { db } from "@/storage/db";
import { connectRoutes } from "./connectRoutes";
import { auth } from "@/app/auth/auth";
import { createAppCloseTracker } from "../../testkit/appLifecycle";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";


function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;

    typed.decorate("authenticate", async (request: any, reply: any) => {
        const userId = request.headers["x-test-user-id"];
        if (typeof userId !== "string" || !userId) {
            return reply.code(401).send({ error: "Unauthorized" });
        }
        request.userId = userId;
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });

    return trackApp(typed);
}

function applyGithubConnectCallbackEnv(
    harness: LightSqliteHarness,
    overrides: Record<string, string | undefined> = {},
): void {
    harness.resetEnv({
        GITHUB_CLIENT_ID: "gh_client",
        GITHUB_CLIENT_SECRET: "gh_secret",
        GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
        HAPPIER_WEBAPP_URL: "https://app.example.test",
        ...overrides,
    });
}

describe("connectRoutes (GitHub callback)", () => {
    const originalFetch = globalThis.fetch;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-connect-gh-callback-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);
    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        globalThis.fetch = originalFetch;
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
        globalThis.fetch = originalFetch;
    });

    it("redirects with invalid_profile when the provider /user response is missing required fields", async () => {
        applyGithubConnectCallbackEnv(harness);

        const u1 = await db.account.create({
            data: { publicKey: "pk-u1", username: "user1" },
            select: { id: true },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });
        expect(paramsRes.statusCode).toBe(200);
        const paramsUrl = new URL((paramsRes.json() as { url: string }).url);
        const state = paramsUrl.searchParams.get("state");
        expect(state).toBeTruthy();

        const fetchMock = vi.fn(async (url: any) => {
            if (typeof url === "string" && url.includes("https://github.com/login/oauth/access_token")) {
                return { ok: true, json: async () => ({ access_token: "tok_1" }) } as any;
            }
            if (typeof url === "string" && url.includes("https://api.github.com/user")) {
                return { ok: true, json: async () => ({ login: "octocat" }) } as any; // missing required fields
            }
            throw new Error(`Unexpected fetch: ${String(url)}`);
        });
        vi.stubGlobal("fetch", fetchMock as any);

        const res = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(state!)}`,
        });

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("https://app.example.test/oauth/github?flow=connect&error=invalid_profile");

        await app.close();
    });

    it("keeps external connect params available when the retired master env is off", async () => {
        applyGithubConnectCallbackEnv(harness, {
            HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: "0",
            HAPPIER_WEBAPP_URL: undefined,
        });

        const u1 = await db.account.create({
            data: { publicKey: "pk-u1-disabled", username: "user_disabled" },
            select: { id: true },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });
        expect(paramsRes.statusCode).toBe(200);
        expect(new URL((paramsRes.json() as { url: string }).url).searchParams.get("state")).toBeTruthy();

        await app.close();
    });

    it("returns an in-flight connect callback's pending finalization when the retired master env is turned off", async () => {
        applyGithubConnectCallbackEnv(harness);

        const u1 = await db.account.create({
            data: { publicKey: "pk-u1-connect-disabled", username: "user_connect_disabled" },
            select: { id: true },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });
        expect(paramsRes.statusCode).toBe(200);
        const paramsUrl = new URL((paramsRes.json() as { url: string }).url);
        const state = paramsUrl.searchParams.get("state");
        expect(state).toBeTruthy();

        applyGithubConnectCallbackEnv(harness, { HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: "0" });

        const fetchMock = vi.fn(async (url: any) => {
            if (typeof url === "string" && url.includes("https://github.com/login/oauth/access_token")) {
                return { ok: true, json: async () => ({ access_token: "tok_1" }) } as any;
            }
            if (typeof url === "string" && url.includes("https://api.github.com/user")) {
                return {
                    ok: true,
                    json: async () => ({
                        id: 1,
                        login: "octocat",
                        avatar_url: "x",
                        name: null,
                    }),
                } as any;
            }
            throw new Error(`Unexpected fetch: ${String(url)}`);
        });
        vi.stubGlobal("fetch", fetchMock as any);

        const res = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(state!)}`,
        });

        expect(res.statusCode).toBe(302);
        const redirect = new URL(res.headers.location!);
        expect(redirect.origin + redirect.pathname).toBe("https://app.example.test/oauth/github");
        expect(redirect.searchParams.get("flow")).toBe("connect");
        expect(redirect.searchParams.get("status")).toBe("connected");
        expect(redirect.searchParams.get("login")).toBe("octocat");
        expect(redirect.searchParams.has("error")).toBe(false);
        expect(redirect.searchParams.get("pending")).toMatch(/^oauth_pending_/);
        expect(await db.accountIdentity.count({ where: { accountId: u1.id } })).toBe(0);

        await app.close();
    });

    it.each([
        { scheme: undefined, returnUrl: "https://app.example.test/oauth/github" },
        { scheme: "unregistered", returnUrl: "https://app.example.test/oauth/github" },
        { scheme: "happier", returnUrl: "happier://oauth/github" },
    ])("returns a linked sign-in to $returnUrl for the requested scheme $scheme", async ({ scheme, returnUrl }) => {
        applyGithubConnectCallbackEnv(harness);
        const account = await db.account.create({ data: { publicKey: "pk-connect-return" }, select: { id: true } });
        const app = createTestApp();
        connectRoutes(app);
        await app.ready();

        const start = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params?connectFinalization=credential_adoption_v1"
                + (scheme ? `&desktopCallbackScheme=${scheme}` : ""),
            headers: { "x-test-user-id": account.id },
        });
        expect(start.statusCode, start.body).toBe(200);
        const state = new URL(start.json().url).searchParams.get("state")!;
        vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
            url.includes("github.com/login/oauth/access_token")
                ? { access_token: "tok_1" }
                : { id: 1, login: "octocat", avatar_url: "x", name: null },
        )));

        const callback = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(state)}`,
        });
        expect(callback.statusCode).toBe(302);
        const [address, query] = callback.headers.location!.split("?");
        expect(address).toBe(returnUrl);
        const result = new URLSearchParams(query);
        expect(result.get("status")).toBe("connected");
        expect(result.get("pending")).toMatch(/^oauth_pending_/);
        expect(await db.accountIdentity.count({ where: { accountId: account.id } })).toBe(0);
    });

    it("uses HAPPIER_WEBAPP_OAUTH_RETURN_URL_BASE when redirecting back to the client", async () => {
        applyGithubConnectCallbackEnv(harness, {
            HAPPIER_WEBAPP_OAUTH_RETURN_URL_BASE: "https://app.example.test/custom-oauth",
            HAPPIER_WEBAPP_URL: undefined,
        });

        const u1 = await db.account.create({
            data: { publicKey: "pk-u1", username: "user1" },
            select: { id: true },
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const paramsRes = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });
        expect(paramsRes.statusCode).toBe(200);
        const paramsUrl = new URL((paramsRes.json() as { url: string }).url);
        const state = paramsUrl.searchParams.get("state");
        expect(state).toBeTruthy();

        const fetchMock = vi.fn(async (url: any) => {
            if (typeof url === "string" && url.includes("https://github.com/login/oauth/access_token")) {
                return { ok: true, json: async () => ({ access_token: "tok_1" }) } as any;
            }
            if (typeof url === "string" && url.includes("https://api.github.com/user")) {
                return { ok: true, json: async () => ({ login: "octocat" }) } as any; // missing required fields
            }
            throw new Error(`Unexpected fetch: ${String(url)}`);
        });
        vi.stubGlobal("fetch", fetchMock as any);

        const res = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(state!)}`,
        });

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("https://app.example.test/custom-oauth/github?flow=connect&error=invalid_profile");

        await app.close();
    });

    it("GET /v1/connect/external/:provider/params returns an OAuth URL with least-privilege scope", async () => {
        applyGithubConnectCallbackEnv(harness, {
            GITHUB_CLIENT_ID: "client-id",
            GITHUB_CLIENT_SECRET: undefined,
            HAPPIER_WEBAPP_URL: undefined,
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const u1 = await db.account.create({
            data: { publicKey: "pk-oauth-u1" },
            select: { id: true },
        });

        const res = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json() as { url: string };
        const url = new URL(body.url);
        expect(url.hostname).toBe("github.com");
        expect(url.pathname).toBe("/login/oauth/authorize");
        expect(url.searchParams.get("scope")).toBe("read:user");
        expect(url.searchParams.get("client_id")).toBe("client-id");
        expect(url.searchParams.get("redirect_uri")).toBe("https://api.example.test/v1/oauth/github/callback");
        expect(url.searchParams.get("state")).toEqual(expect.any(String));
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        expect(url.searchParams.get("code_challenge")).toEqual(expect.any(String));

        const oauthState = await auth.verifyOauthStateToken(url.searchParams.get("state")!);
        expect(oauthState).toBeTruthy();
        expect(oauthState!.sid).toEqual(expect.any(String));
        const sid = oauthState!.sid;

        const stateRow = await db.repeatKey.findUnique({ where: { key: `oauth_state_${sid}` } });
        expect(stateRow).toBeTruthy();

        await app.close();
    });

    it("GET /v1/connect/external/:provider/params returns 400 when OAuth env is missing", async () => {
        applyGithubConnectCallbackEnv(harness, {
            GITHUB_CLIENT_ID: undefined,
            GITHUB_CLIENT_SECRET: undefined,
            GITHUB_REDIRECT_URL: undefined,
            GITHUB_REDIRECT_URI: undefined,
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const u1 = await db.account.create({
            data: { publicKey: "pk-oauth-missing-u1" },
            select: { id: true },
        });

        const res = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });

        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: "oauth_not_configured" });

        await app.close();
    });

    it("GET /v1/oauth/:provider/callback redirects with error=missing_access_token when code exchange returns no token", async () => {
        applyGithubConnectCallbackEnv(harness, {
            GITHUB_CLIENT_ID: "client-id",
            GITHUB_CLIENT_SECRET: "client-secret",
            HAPPIER_WEBAPP_URL: "https://webapp.example.test",
        });

        const app = createTestApp();
        connectRoutes(app as any);
        await app.ready();

        const u1 = await db.account.create({
            data: { publicKey: "pk-oauth-callback-u1" },
            select: { id: true },
        });

        const paramsRes = await app.inject({
            method: "GET",
            url: "/v1/connect/external/github/params",
            headers: { "x-test-user-id": u1.id },
        });
        expect(paramsRes.statusCode).toBe(200);
        const paramsUrl = new URL((paramsRes.json() as { url: string }).url);
        const state = paramsUrl.searchParams.get("state");
        expect(state).toBeTruthy();

        const fetchMock = vi.fn(async (url: string) => {
            if (url.includes("github.com/login/oauth/access_token")) {
                return {
                    ok: true,
                    json: async () => ({}),
                };
            }
            throw new Error(`unexpected fetch: ${url}`);
        });
        vi.stubGlobal("fetch", fetchMock as any);

        const res = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=test-code&state=${encodeURIComponent(state!)}`,
        });

        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(
            "https://webapp.example.test/oauth/github?flow=connect&error=missing_access_token",
        );

        await app.close();
    });

    it.each([
        ["account_encryption_first_key", `aemrb1_${"A".repeat(43)}`, "happier", "happier://oauth/github"],
        ["account_password_enrollment", "A".repeat(43), "happier", "happier://oauth/github"],
        ["account_password_enrollment", "A".repeat(43), "unregistered", "https://app.example.test/oauth/github"],
    ] as const)("returns %s (%s) for the requested scheme %s to %s", async (purpose, requestDigest, scheme, returnUrl) => {
        applyGithubConnectCallbackEnv(harness, {
            AUTH_SIGNUP_PROVIDERS: "github",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
                AccountIdentity: { create: { provider: "github", providerUserId: "123", profile: {} } },
            },
            select: { id: true },
        });
        const app = createTestApp();
        connectRoutes(app);
        await app.ready();

        const start = await app.inject({
            method: "GET",
            url: `/v1/auth/external/github/params?mode=keyless&proofHash=${"d".repeat(64)}`
                + `&purpose=${purpose}&requestDigest=${requestDigest}&desktopCallbackScheme=${scheme}`,
            headers: { "x-test-user-id": account.id },
        });
        expect(start.statusCode, start.body).toBe(200);
        const state = new URL(start.json().url).searchParams.get("state")!;
        const callback = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`,
        });
        expect(callback.statusCode).toBe(302);
        const [address, query] = callback.headers.location!.split("?");
        expect(address).toBe(returnUrl);
        expect(new URLSearchParams(query).get("purpose")).toBe(purpose);
    });

    it.each([
        ["account_encryption_first_key", `aemrb1_${"A".repeat(43)}`],
        ["account_password_enrollment", "A".repeat(43)],
    ] as const)("persists an existing OAuth pending proof bound to the exact Account, identity, and %s request", async (purpose, requestDigest) => {
        applyGithubConnectCallbackEnv(harness, {
            AUTH_SIGNUP_PROVIDERS: "github",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: {},
            },
        });
        const proofHash = "d".repeat(64);
        const app = createTestApp();
        connectRoutes(app);
        await app.ready();

        const paramsResponse = await app.inject({
            method: "GET",
            url:
                `/v1/auth/external/github/params?mode=keyless`
                + `&proofHash=${proofHash}`
                + `&purpose=${purpose}`
                + `&requestDigest=${encodeURIComponent(requestDigest)}`,
            headers: { "x-test-user-id": account.id },
        });
        expect(paramsResponse.statusCode, paramsResponse.body).toBe(200);
        const state = new URL(paramsResponse.json().url)
            .searchParams.get("state");
        expect(state).toBeTruthy();

        vi.stubGlobal("fetch", vi.fn(async (url: string) => {
            if (url.includes("github.com/login/oauth/access_token")) {
                return {
                    ok: true,
                    json: async () => ({ access_token: "fresh-token" }),
                };
            }
            if (url.includes("api.github.com/user")) {
                return {
                    ok: true,
                    json: async () => ({
                        id: 123,
                        login: "octocat",
                        avatar_url: "x",
                        name: "Octo Cat",
                    }),
                };
            }
            throw new Error(`unexpected fetch: ${url}`);
        }));

        const callbackResponse = await app.inject({
            method: "GET",
            url:
                `/v1/oauth/github/callback?code=fresh-code`
                + `&state=${encodeURIComponent(state!)}`,
        });
        expect(callbackResponse.statusCode).toBe(302);
        const redirect = new URL(callbackResponse.headers.location!);
        expect(redirect.searchParams.get("purpose"))
            .toBe(purpose);
        const pendingKey = redirect.searchParams.get("pending");
        expect(pendingKey).toBeTruthy();
        const pending = await db.repeatKey.findUnique({
            where: { key: pendingKey! },
        });
        expect(JSON.parse(pending!.value)).toEqual({
            v: 3,
            flow: "auth",
            purpose,
            provider: "github",
            securityBinding: {
                provider: { id: "github", source: "built_in", runtimeFingerprint: "builtin:github:v1", context: { kind: "home" } },
                connection: null,
                admission: null,
                purpose,
            },
            userId: account.id,
            providerUserId: "123",
            proofHash,
            requestDigest,
        });

        await app.close();
    });
});
