import { createPersistentToken } from "privacy-kit";
import { createReleasedTokenGenerator } from "../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { enableAuthentication } from "./enableAuthentication";
import { requirePresentUser } from "./requirePresentUser";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

function createApp() {
    const app = Fastify({ logger: false }) as any;
    enableAuthentication(app);
    const requireDirectoryAuthority = async (request: any, reply: any) => {
        if (request.authTokenKind === "account_directory") return;
        return reply.code(403).send({ error: "account_directory_authority_required" });
    };
    app.get("/ordinary", { preHandler: app.authenticate }, async (request: any) => ({
        tokenKind: request.authTokenKind,
    }));
    app.get("/ordinary-present", { preHandler: [app.authenticate, requirePresentUser] }, async () => ({ ok: true }));
    app.get("/pat-present", { config: { allowApiToken: true }, preHandler: [app.authenticate, requirePresentUser] }, async () => ({ ok: true }));
    app.get(
        "/directory",
        {
            config: { allowAccountDirectoryToken: true },
            preHandler: [app.authenticate, requireDirectoryAuthority],
        },
        async (request: any) => ({ tokenKind: request.authTokenKind }),
    );
    app.get(
        "/present-only",
        {
            config: { allowAccountDirectoryToken: true },
            preHandler: [app.authenticate, requirePresentUser],
        },
        async (request: any) => ({ tokenKind: request.authTokenKind }),
    );
    app.get(
        "/pat",
        {
            config: { allowApiToken: true },
            preHandler: app.authenticate,
        },
        async (request: any) => ({ tokenKind: request.authTokenKind }),
    );
    // The policy the Team route families compose (createTeamRouteApp).
    app.get(
        "/legacy-opt-out",
        {
            config: { allowLegacyHomeToken: false, restrictedAuthFailureError: "team_forbidden" },
            preHandler: app.authenticate,
        },
        async (request: any) => ({ tokenKind: request.authTokenKind }),
    );
    return app;
}

describe("authentication token admission (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-admission-",
            initAuth: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                AUTH_TOKEN_CACHE_MAX_ENTRIES: "32",
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("refuses a warm Account token opaquely at the next request after Disable", async () => {
        // Token verification reads Account lifecycle once per request and
        // eligibility reuses that admitted fact, so Disable applies at the next
        // request. Warm both caches first: neither may hide the transition, and
        // the refusal must not reveal the lifecycle state.
        harness.resetEnv({ AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "60000" });
        const account = await db.account.create({ data: {} });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createApp();
        try {
            const request = () => app.inject({ method: "GET", url: "/ordinary", headers: { authorization: `Bearer ${token}` } });
            const admitted = await request();
            expect({ status: admitted.statusCode, body: admitted.json() })
                .toEqual({ status: 200, body: { tokenKind: "account" } });

            await inTx((tx) => setAccountStatusInTx(tx, {
                actorAccountId: account.id, targetAccountId: account.id,
                status: "disabled", authority: "account_erasure",
            }));

            const refused = await request();
            expect({ status: refused.statusCode, body: refused.json() })
                .toEqual({ status: 401, body: { error: "invalid_token" } });
        } finally {
            await app.close();
        }
    });

    it("keeps published pre-marker account and terminal tokens on ordinary routes but never admits either to Directory routes", async () => {
        const account = await db.account.create({ data: { publicKey: "auth-admission-legacy" }, select: { id: true } });
        const generator = await createReleasedTokenGenerator({ service: "handy", seed: process.env.HANDY_MASTER_SECRET! });
        const legacyTokens = [
            {
                token: await generator.new({ user: account.id, extras: { tokenEpoch: 0 } }),
                expectedKind: "account",
            },
            {
                token: await generator.new({
                    user: account.id,
                    extras: { tokenEpoch: 0, session: "released-terminal-request" },
                }),
                expectedKind: "terminal",
            },
        ] as const;
        const app = createApp();
        try {
            for (const legacy of legacyTokens) {
                const ordinaryResponse = await app.inject({
                    method: "GET",
                    url: "/ordinary",
                    headers: { authorization: `Bearer ${legacy.token}` },
                });
                const directoryResponse = await app.inject({
                    method: "GET",
                    url: "/directory",
                    headers: { authorization: `Bearer ${legacy.token}` },
                });

                expect(ordinaryResponse.statusCode).toBe(200);
                expect(ordinaryResponse.json()).toEqual({ tokenKind: legacy.expectedKind });
                expect(directoryResponse.statusCode).toBe(401);
                expect(directoryResponse.json()).toEqual({ error: "invalid_token" });

                // A route family that opts out of pre-marker authority refuses
                // the still-valid Home credential as a permission answer. A 401
                // would make the client discard it and sign the person out.
                const optedOutResponse = await app.inject({
                    method: "GET",
                    url: "/legacy-opt-out",
                    headers: { authorization: `Bearer ${legacy.token}` },
                });
                expect({ status: optedOutResponse.statusCode, body: optedOutResponse.json() })
                    .toEqual({ status: 403, body: { error: "team_forbidden", details: { reason: "legacy_home_credential" } } });
            }

            const current = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
            const currentOptedOut = await app.inject({
                method: "GET",
                url: "/legacy-opt-out",
                headers: { authorization: `Bearer ${current}` },
            });
            expect({ status: currentOptedOut.statusCode, body: currentOptedOut.json() })
                .toEqual({ status: 200, body: { tokenKind: "account" } });
            const forged = await app.inject({
                method: "GET",
                url: "/legacy-opt-out",
                headers: { authorization: "Bearer not-a-credential" },
            });
            expect({ status: forged.statusCode, body: forged.json() })
                .toEqual({ status: 401, body: { error: "invalid_token" } });
        } finally {
            await app.close();
        }
    });

    it("admits Directory credentials only on an explicit Directory route", async () => {
        const account = await db.account.create({
            data: { publicKey: "auth-admission-directory" },
            select: { id: true },
        });
        const [accountToken, terminalToken, directoryToken, pat] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account",
                authority: "present_user",
            }),
            auth.createToken(account.id, { session: "admission-terminal" }, { signIn: { none: "readiness" },
                kind: "terminal",
                authority: "account_automation",
            }),
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" },
                kind: "account_directory",
                authority: "present_user",
            }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "admission PAT") }),
        ]);
        const app = createApp();
        await app.ready();

        try {
            const response = async (path: string, token: string) => app.inject({
                method: "GET",
                url: path,
                headers: { authorization: `Bearer ${token}` },
            });
            const [accountOrdinary, accountDirectory, terminalOrdinary, directoryOrdinary,
                directoryDirectory, directoryPresentOnly, patOrdinary, patRoute] = await Promise.all([
                response("/ordinary", accountToken),
                response("/directory", accountToken),
                response("/ordinary", terminalToken),
                response("/ordinary", directoryToken),
                response("/directory", directoryToken),
                response("/present-only", directoryToken),
                response("/ordinary", pat.token),
                response("/pat", pat.token),
            ]);

            expect(accountOrdinary.statusCode).toBe(200);
            expect(accountDirectory.statusCode).toBe(403);
            expect(accountDirectory.json()).toEqual({ error: "invalid_request" });
            expect(terminalOrdinary.statusCode).toBe(200);
            expect(directoryOrdinary.statusCode).toBe(403);
            expect(directoryDirectory.statusCode).toBe(200);
            expect(directoryPresentOnly.statusCode).toBe(403);
            expect(patOrdinary.statusCode).toBe(403);
            expect(patRoute.statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });

    it("admits a terminal credential to person routes by credential class, with or without a caller-attribution ceiling", async () => {
        const account = await db.account.create({ data: { publicKey: "terminal-http-person" } });
        const [token, pat] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "person-route PAT") }),
        ]);
        const app = createApp();
        try {
            const response = (bearer: string, url: string, ceiling?: string) => app.inject({ method: "GET", url, headers: {
                authorization: `Bearer ${bearer}`,
                ...(ceiling ? { [AUTHORITY_CEILING_HEADER_V1]: ceiling } : {}),
            } });
            // A terminal is the person's own tool: no Account policy is consulted.
            expect((await response(token, "/ordinary-present")).statusCode).toBe(200);
            // The per-invocation ceiling attributes an agent-originated call; the
            // host Action executor's approval policy gates it, not this route.
            expect((await response(token, "/ordinary-present", "account_automation")).statusCode).toBe(200);
            // Scoped credentials are never a person, whatever header they send.
            for (const ceiling of [undefined, "present_user", "account_automation"]) {
                const refused = await response(pat.token, "/pat-present", ceiling);
                expect(refused.statusCode).toBe(403);
                expect(refused.json()).toEqual({ error: "present_user_required" });
            }
        } finally {
            await app.close();
        }
    });

    it("rejects missing and malformed provenance before route handlers", async () => {
        const account = await db.account.create({
            data: { publicKey: "auth-admission-malformed" },
            select: { id: true },
        });
        const generator = await createPersistentToken({
            service: "handy",
            seed: String(process.env.HANDY_MASTER_SECRET),
        });
        const token = await generator.new({
            user: account.id,
            extras: { tokenEpoch: 0, provenance: { v: 2, kind: "account", authority: "present_user" } },
        });
        const app = createApp();
        await app.ready();
        try {
            const response = await app.inject({
                method: "GET",
                url: "/ordinary",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

});
