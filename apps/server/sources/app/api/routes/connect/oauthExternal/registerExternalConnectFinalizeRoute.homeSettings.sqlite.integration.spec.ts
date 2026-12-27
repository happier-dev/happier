import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// GitHub is faked through the global fetch stub below.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { auth } from "@/app/auth/auth";
import { resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import { readHomeConfigEnv } from "@/app/home/settings/homeSettings";
import { encryptString } from "@/modules/encrypt";
import { db } from "@/storage/db";
import { deleteAccountFixtures } from "@/testkit/deleteAccountFixtures";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { connectRoutes } from "../connectRoutes";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

describe("linking a sign-in provider with settings saved only in the Home", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-connect-home-settings-", initAuth: true, initEncrypt: true });
    }, 120_000);
    afterEach(async () => {
        await closeTrackedApps();
        vi.unstubAllGlobals();
        harness.resetEnv();
        await db.homeSettings.deleteMany();
        await db.repeatKey.deleteMany();
        await db.accountIdentity.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await deleteAccountFixtures();
    });
    afterAll(async () => await harness.close());

    async function signedInMember() {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableAuthentication(app);
        connectRoutes(app);
        app.get("/private", { preHandler: app.authenticate }, async () => ({ ok: true }));
        await trackApp(app).ready();
        return { app, account, headers: (bearer = token) => ({ authorization: `Bearer ${bearer}` }) };
    }

    it("keeps a member's access once the Home requires the GitHub organization they linked for", async () => {
        harness.resetEnv({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_WEBAPP_URL: "https://app.example.test",
            GITHUB_CLIENT_ID: "client",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://home.example.test/v1/oauth/github/callback",
            GITHUB_STORE_ACCESS_TOKEN: undefined,
            AUTH_GITHUB_ALLOWED_ORGS: undefined,
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: undefined,
            AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
        });
        const membership = { AUTH_GITHUB_ALLOWED_ORGS: ["acme"], AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token" };
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: membership } });
        vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.includes("/login/oauth/access_token")) return Response.json({ access_token: "member-token" });
            if (url === "https://api.github.com/user") return Response.json({ id: 123, login: "octocat", avatar_url: "", name: "Octo" });
            if (url.endsWith("/orgs/acme/members/octocat") && new Headers(init?.headers).get("authorization") === "Bearer member-token") {
                return new Response(null, { status: 204 });
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        const { app, headers } = await signedInMember();

        const started = await app.inject({ method: "GET", url: "/v1/connect/external/github/params", headers: headers() });
        expect(started.statusCode, started.body).toBe(200);
        const authorize = new URL(started.json().url);
        expect(authorize.searchParams.get("scope")).toBe("read:user read:org");
        const returned = await app.inject({
            method: "GET",
            url: `/v1/oauth/github/callback?code=c1&state=${encodeURIComponent(authorize.searchParams.get("state")!)}`,
        });
        const pending = new URL(returned.headers.location!).searchParams.get("pending");
        const finalized = await app.inject({
            method: "POST", url: "/v1/connect/external/github/finalize", headers: headers(), payload: { pending, username: "octocat" },
        });
        expect(finalized.statusCode, finalized.body).toBe(200);

        await db.homeSettings.update({
            where: { id: "home" }, data: { revision: 2, values: { ...membership, AUTH_REQUIRED_LOGIN_PROVIDERS: ["github"] } },
        });
        const opened = await app.inject({ method: "GET", url: "/private", headers: headers(finalized.json().token) });
        expect(opened.statusCode, opened.body).toBe(200);
    });

    it("links a managed company sign-in when the Home's address is saved in its settings", async () => {
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: undefined });
        await db.homeSettings.create({ data: { id: "home", revision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" } } });
        const provider = await db.identityProviderInstance.create({ data: {
            kind: "oidc", displayName: "Company", enabled: true, firstEnabledAt: new Date(),
            config: {
                v: 1, kind: "oidc", issuer: "https://id.example.test", clientId: "client", clientAuthenticationMethod: "client_secret_post",
                scopes: "openid", httpTimeoutSeconds: 30, claims: { login: "preferred_username", email: "email", groups: "groups" },
                allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
                fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
            },
        } });
        await db.identityProviderInstance.update({ where: { id: provider.id }, data: {
            encryptedSecrets: encryptString(
                ["storage", "identity_provider_instance", provider.id, "oidc", "secrets", "v1"],
                JSON.stringify({ v: 1, kind: "oidc", clientSecret: "secret" }),
            ),
        } });
        const runtime = await resolveOAuthRuntimeById(await readHomeConfigEnv(), provider.id);
        expect(runtime).not.toBeNull();
        const { app, account, headers } = await signedInMember();
        const pending = "oauth_pending_homeSettings1";
        const prefix = ["user", account.id, "connect", provider.id, "pending", pending];
        await db.repeatKey.create({ data: { key: pending, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({
            flow: "connect", provider: provider.id, userId: account.id,
            securityBinding: { provider: runtime!.reference, purpose: null, connection: null, admission: null },
            accessTokenEnc: privacyKit.encodeBase64(encryptString(prefix, "token")),
            profileEnc: privacyKit.encodeBase64(encryptString([...prefix, "profile"], JSON.stringify({ sub: "subject", preferred_username: "octocat" }))),
        }) } });

        const finalized = await app.inject({
            method: "POST", url: `/v1/connect/external/${provider.id}/finalize`, headers: headers(), payload: { pending, username: "octocat" },
        });
        expect(finalized.statusCode, finalized.body).toBe(200);
        expect(await db.accountIdentity.findFirst({ where: { accountId: account.id, provider: provider.id } }))
            .toMatchObject({ providerUserId: "subject" });
    });
});
