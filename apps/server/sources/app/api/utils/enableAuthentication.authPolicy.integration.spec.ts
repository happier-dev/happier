import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createReleasedTokenGenerator } from "../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";

import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "./enableAuthentication";
import { encryptString } from "@/modules/encrypt";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { registerHomeRetentionRoutes } from "@/app/api/routes/home/homeRetentionRoutes";

vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

describe("enableAuthentication (auth policy) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-decorator-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    const createAuthenticatedApp = async () => {
        const app = Fastify({ logger: false }) as any;
        enableAuthentication(app);
        app.get("/private", { preHandler: app.authenticate }, async () => ({ ok: true }));
        await app.ready();
        return app;
    };

    const withAuthenticatedApp = async (run: (app: any) => Promise<void>) => {
        const app = await createAuthenticatedApp();
        try {
            await run(app);
        } finally {
            await app.close().catch(() => {});
        }
    };

    const withStubbedFetch = async (fetchImpl: typeof fetch, run: () => Promise<void>) => {
        const originalFetch = globalThis.fetch;
        vi.stubGlobal("fetch", fetchImpl as any);
        try {
            await run();
        } finally {
            globalThis.fetch = originalFetch;
        }
    };

    afterEach(async () => {
        harness.resetEnv();
        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("blocks authenticated requests when GitHub is required but the account is not linked", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withAuthenticatedApp(async (app) => {
            const res = await app.inject({
                method: "GET",
                url: "/private",
                headers: { authorization: `Bearer ${token}` },
            });

            expect(res.statusCode).toBe(403);
            expect(res.json()).toEqual({ error: "provider-required", provider: "github" });
        });
    });

    it("allows authenticated requests when GitHub is required and the account is linked", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withAuthenticatedApp(async (app) => {
            const res = await app.inject({
                method: "GET",
                url: "/private",
                headers: { authorization: `Bearer ${token}` },
            });

            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ ok: true });
        });
    });

    it("projects kind, authority, and explicit legacy provenance onto the request", async () => {
        const account = await db.account.create({ data: { publicKey: "pk_terminal_kind" } });
        const accountToken = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
            kind: "account",
            authority: "present_user",
        });
        const terminalToken = await auth.createToken(account.id, { session: "terminal-auth-request" }, { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" });
        const legacyGenerator = await createReleasedTokenGenerator({
            service: "handy",
            seed: process.env.HANDY_MASTER_SECRET!,
        });
        const legacyToken = await legacyGenerator.new({
            user: account.id,
            extras: { tokenEpoch: 0 },
        });

        const app = Fastify({ logger: false }) as any;
        enableAuthentication(app);
        app.get("/credential-kind", { preHandler: app.authenticate }, async (request: any) => ({
            credentialKind: request.authTokenKind,
            authority: request.authAuthority,
            legacy: request.authTokenLegacy,
        }));
        await app.ready();
        try {
            const accountResponse = await app.inject({
                method: "GET",
                url: "/credential-kind",
                headers: { authorization: `Bearer ${accountToken}` },
            });
            expect(accountResponse.statusCode).toBe(200);
            expect(accountResponse.json()).toEqual({
                credentialKind: "account",
                authority: "present_user",
                legacy: false,
            });

            const terminalResponse = await app.inject({
                method: "GET",
                url: "/credential-kind",
                headers: { authorization: `Bearer ${terminalToken}` },
            });
            expect(terminalResponse.statusCode).toBe(200);
            expect(terminalResponse.json()).toEqual({
                credentialKind: "terminal",
                authority: "present_user",
                legacy: false,
            });

            const legacyResponse = await app.inject({
                method: "GET",
                url: "/credential-kind",
                headers: { authorization: `Bearer ${legacyToken}` },
            });
            expect(legacyResponse.statusCode).toBe(200);
            expect(legacyResponse.json()).toEqual({
                credentialKind: "account",
                authority: "present_user",
                legacy: true,
            });
        } finally {
            await app.close();
        }
    });

    it("retains verified PAT expiry in request-local authentication provenance", async () => {
        const account = await db.account.create({ data: { publicKey: "pk_pat_provenance_expiry" } });
        const expiresAt = new Date("2030-08-22T12:01:00.000Z");
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Request-local expiry provenance"),
            expiresAt,
        });

        const app = Fastify({ logger: false }) as any;
        enableAuthentication(app);
        app.get("/pat-provenance", {
            config: { allowApiToken: true },
            preHandler: app.authenticate,
        }, async (request: any) => ({
            credentialKind: request.authTokenKind,
            authority: request.authAuthority,
            principal: request.apiTokenPrincipal
                ? {
                    accountId: request.apiTokenPrincipal.accountId,
                    principalId: request.apiTokenPrincipal.principalId,
                    credentialId: request.apiTokenPrincipal.credentialId,
                    authority: request.apiTokenPrincipal.authority,
                    expiresAt: request.apiTokenPrincipal.expiresAt?.toISOString() ?? null,
                }
                : null,
        }));
        await app.ready();
        try {
            const response = await app.inject({
                method: "GET",
                url: "/pat-provenance",
                headers: { authorization: `Bearer ${pat.token}` },
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({
                credentialKind: "api_token",
                authority: "account_automation",
                principal: {
                    accountId: account.id,
                    principalId: account.id,
                    credentialId: pat.tokenId,
                    authority: "account_automation",
                    expiresAt: expiresAt.toISOString(),
                },
            });
        } finally {
            await app.close();
        }
    });

    it("blocks authenticated requests when GitHub allowlist does not include the linked user", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_USERS: "bob",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withAuthenticatedApp(async (app) => {
            const res = await app.inject({
                method: "GET",
                url: "/private",
                headers: { authorization: `Bearer ${token}` },
            });

            expect(res.statusCode).toBe(403);
            expect(res.json()).toEqual({ error: "not-eligible" });
        });
    });

    it("keeps a sign-in refusal typed on a route whose 403 schema describes only its own errors", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_USERS: "someone-else",
        });
        const account = await db.account.create({ data: { publicKey: "pk_typed_refusal" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerHomeRetentionRoutes(app);
        await app.ready();
        try {
            const res = await app.inject({
                method: "POST",
                url: homeDomainActionPathForMethod("home.retention.dryRun", "POST"),
                payload: {},
                headers: { authorization: `Bearer ${token}` },
            });
            expect([res.statusCode, res.json()]).toEqual([403, { error: "not-eligible" }]);
        } finally {
            await app.close();
        }
    });

    it("allows authenticated requests when GitHub allowlist matches the linked user case-insensitively", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_USERS: "OctoCat",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withAuthenticatedApp(async (app) => {
            const res = await app.inject({
                method: "GET",
                url: "/private",
                headers: { authorization: `Bearer ${token}` },
            });

            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ ok: true });
        });
    });

    it("blocks authenticated requests when GitHub org allowlist is configured and the user is not a member (github_app)", async () => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_OFFBOARDING_ENABLED: "1",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "60",
            AUTH_GITHUB_APP_ID: "1",
            AUTH_GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }).toString(),
            AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG: "acme=123",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
                eligibilityNextCheckAt: new Date(0),
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withStubbedFetch(
            (async (url: any, init?: any) => {
                const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
                if (href.includes("/app/installations/123/access_tokens")) {
                    return new Response(JSON.stringify({ token: "inst_tok", expires_at: new Date(Date.now() + 60_000).toISOString() }), {
                        status: 201,
                        headers: { "content-type": "application/json" },
                    });
                }
                if (href.includes("/orgs/acme/members/octocat")) {
                    return new Response(JSON.stringify({ message: "Not Found" }), {
                        status: 404,
                        headers: { "content-type": "application/json" },
                    });
                }
                throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
            }) as any,
            async () => {
                await withAuthenticatedApp(async (app) => {
                    const res = await app.inject({
                        method: "GET",
                        url: "/private",
                        headers: { authorization: `Bearer ${token}` },
                    });

                    expect(res.statusCode).toBe(403);
                    expect(res.json()).toEqual({ error: "not-eligible" });
                });
            },
        );
    });

    it("allows authenticated requests when GitHub org allowlist is configured and the user is a member (oauth_user_token)", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "1",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "60",
            GITHUB_STORE_ACCESS_TOKEN: "1",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
                token: encryptString(["user", account.id, "github", "token"], "user_tok") as any,
                eligibilityNextCheckAt: new Date(0),
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withStubbedFetch(
            (async (url: any, init?: any) => {
                const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
                if (href.includes("/orgs/acme/members/octocat")) {
                    const authHeader = (init as any)?.headers?.Authorization ?? (init as any)?.headers?.authorization ?? "";
                    if (!String(authHeader).includes("Bearer user_tok")) {
                        return new Response(JSON.stringify({ message: "Unauthorized" }), {
                            status: 401,
                            headers: { "content-type": "application/json" },
                        });
                    }
                    return new Response(null, { status: 204 });
                }
                throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
            }) as any,
            async () => {
                await withAuthenticatedApp(async (app) => {
                    const res = await app.inject({
                        method: "GET",
                        url: "/private",
                        headers: { authorization: `Bearer ${token}` },
                    });

                    expect(res.statusCode).toBe(200);
                    expect(res.json()).toEqual({ ok: true });
                });
            },
        );
    });

    it("allows authenticated requests when GitHub org allowlist is configured and the user is a member (oauth_user_token via AccountIdentity.token)", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "1",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "60",
            GITHUB_STORE_ACCESS_TOKEN: "1",
        });

        const account = await db.account.create({ data: { publicKey: "pk_1_id_tok" } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat", avatar_url: "x", name: null } as any,
                token: encryptString(["user", account.id, "github", "token"], "user_tok") as any,
                eligibilityNextCheckAt: new Date(0),
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

        await withStubbedFetch(
            (async (url: any, init?: any) => {
                const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
                if (href.includes("/orgs/acme/members/octocat")) {
                    const authHeader = (init as any)?.headers?.Authorization ?? (init as any)?.headers?.authorization ?? "";
                    if (!String(authHeader).includes("Bearer user_tok")) {
                        return new Response(JSON.stringify({ message: "Unauthorized" }), {
                            status: 401,
                            headers: { "content-type": "application/json" },
                        });
                    }
                    return new Response(null, { status: 204 });
                }
                throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
            }) as any,
            async () => {
                await withAuthenticatedApp(async (app) => {
                    const res = await app.inject({
                        method: "GET",
                        url: "/private",
                        headers: { authorization: `Bearer ${token}` },
                    });

                    expect(res.statusCode).toBe(200);
                    expect(res.json()).toEqual({ ok: true });
                });
            },
        );
    });

    it.each([
        { name: "never checked before", stored: "unknown", offboarding: "1", strict: "0", outage: [503, "upstream_error"], announced: 0 },
        { name: "never checked before, regular re-checks switched off", stored: "unknown", offboarding: "0", strict: "0", outage: [503, "upstream_error"], announced: 0 },
        { name: "checked before, Home refuses while GitHub is unreachable", stored: "eligible", offboarding: "1", strict: "1", outage: [403, "not-eligible"], announced: 1 },
        { name: "checked before, Home allows while GitHub is unreachable", stored: "eligible", offboarding: "1", strict: "0", outage: [200, undefined], announced: 0 },
    ] as const)("keeps one answer about GitHub organization membership until GitHub answers ($name)", async ({ stored, offboarding, strict, outage, announced }) => {
        harness.resetEnv({
            AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: offboarding,
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "86400",
            AUTH_OFFBOARDING_STRICT: strict,
        });
        const account = await db.account.create({ data: { publicKey: `pk_outage_${stored}_${offboarding}_${strict}` } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
                token: encryptString(["user", account.id, "github", "token"], "user_tok"),
                eligibilityStatus: stored,
                eligibilityNextCheckAt: new Date(0),
            },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        let reachable = false;

        await withStubbedFetch(
            async () => {
                if (!reachable) throw new Error("network down");
                return new Response(null, { status: 204 });
            },
            async () => {
                await withAuthenticatedApp(async (app) => {
                    const request = async () => {
                        const response = await app.inject({
                            method: "GET",
                            url: "/private",
                            headers: { authorization: `Bearer ${token}` },
                        });
                        return [response.statusCode, response.json().error];
                    };
                    const { seq } = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                    expect([await request(), await request()]).toEqual([outage, outage]);
                    // Open Apps read again after an announced change, so the same answer isn't announced again.
                    expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).seq - seq).toBe(announced);
                    reachable = true;
                    expect(await request()).toEqual([200, undefined]);
                });
            },
        );
    });
});
