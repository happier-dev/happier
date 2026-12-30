import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// GitHub is faked through the global fetch stub.
vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

import { db } from "@/storage/db";
import { encryptString } from "@/modules/encrypt";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import { enforceGitHubLoginEligibility } from "./loginEligibility";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

describe("GitHub login eligibility upstream failures (integration)", () => {
    const originalFetch = globalThis.fetch;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-gh-elig-",
            initEncrypt: true,
            initAuth: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
        globalThis.fetch = originalFetch;
    });

    beforeEach(async () => {
        harness.resetEnv();
        vi.unstubAllGlobals();
        harness.resetEnv({
            AUTH_GITHUB_ALLOWED_USERS: undefined,
            AUTH_GITHUB_ALLOWED_ORGS: undefined,
            AUTH_GITHUB_ORG_MATCH: undefined,
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: undefined,
            AUTH_OFFBOARDING_ENABLED: undefined,
            AUTH_OFFBOARDING_INTERVAL_SECONDS: undefined,
            AUTH_OFFBOARDING_STRICT: undefined,
        });

        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });

    async function createEligibleAccount(params: { now: Date }) {
        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-eligible` },
            select: { id: true },
        });

        const tokenBytes = encryptString(["user", account.id, "github", "token"], "access-token") as any;

        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "alice",
                token: tokenBytes,
                eligibilityStatus: "eligible",
                eligibilityCheckedAt: new Date(params.now.getTime() - 24 * 60 * 60 * 1000),
                eligibilityNextCheckAt: new Date(params.now.getTime() - 1000),
            },
            select: { id: true },
        });

        return account.id;
    }

    const appPrivateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    /** GitHub as the App sees it: the answer to each membership question, by organization. */
    function answerApp(memberships: Readonly<Record<string, number>>) {
        vi.stubGlobal("fetch", async (input: string | URL | Request) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes("/access_tokens")) return Response.json({ token: "installation-token" }, { status: 201 });
            const org = /\/orgs\/([^/]+)\/members\/alice$/.exec(url)?.[1];
            if (!org || memberships[org] === undefined) throw new Error(`Unexpected request: ${url}`);
            return memberships[org] === 204 ? new Response(null, { status: 204 }) : Response.json({ message: "answer" }, { status: memberships[org] });
        });
    }

    const appEnv = (match: "any" | "all", installations: string | undefined) => harness.resetEnv({
        AUTH_GITHUB_ALLOWED_ORGS: "acme,globex", AUTH_GITHUB_ORG_MATCH: match, AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "github_app",
        AUTH_GITHUB_APP_ID: "42", AUTH_GITHUB_APP_PRIVATE_KEY: appPrivateKey, AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG: installations,
        AUTH_OFFBOARDING_ENABLED: "true", AUTH_OFFBOARDING_INTERVAL_SECONDS: "600",
    });

    async function check(accountId: string, now: Date) {
        const result = await enforceGitHubLoginEligibility({ accountId, env: process.env, policy: resolveAuthPolicyFromEnv(process.env), now });
        const stored = await db.accountIdentity.findFirstOrThrow({ where: { accountId, provider: "github" } });
        return { allowed: result.ok, stored: stored.eligibilityStatus, owesCheck: stored.eligibilityCheckedAt === null && stored.eligibilityNextCheckAt === null };
    }

    it.each([
        { match: "any", acme: 204, first: { allowed: true, stored: "eligible", owesCheck: false } },
        { match: "any", acme: 404, first: { allowed: false, stored: "ineligible", owesCheck: true } },
        { match: "all", acme: 204, first: { allowed: false, stored: "ineligible", owesCheck: true } },
        { match: "all", acme: 404, first: { allowed: false, stored: "ineligible", owesCheck: false } },
    ] as const)("decides $match of two organizations while the App has no installation for one (GitHub answers $acme for the other)", async ({ match, acme, first }) => {
        const now = new Date();
        const accountId = await createEligibleAccount({ now });
        appEnv(match, "acme=1");
        answerApp({ acme });
        expect(await check(accountId, now)).toEqual(first);

        // The installation is known now, and GitHub confirms that organization.
        appEnv(match, "acme=1,globex=2");
        answerApp({ acme, globex: 204 });
        const allowed = !(match === "all" && acme === 404);
        expect(await check(accountId, now)).toEqual({ allowed, stored: allowed ? "eligible" : "ineligible", owesCheck: false });
    });

    it("still owes the check when GitHub fails at the first question after the restart", async () => {
        const now = new Date();
        const accountId = await createEligibleAccount({ now });
        const owed = { allowed: false, stored: "ineligible", owesCheck: true };
        appEnv("any", undefined);
        answerApp({});
        expect(await check(accountId, now)).toEqual(owed);

        appEnv("any", "acme=1,globex=2");
        answerApp({ acme: 403, globex: 403 });
        expect(await check(accountId, now)).toEqual(owed);
        answerApp({ acme: 204, globex: 404 });
        expect(await check(accountId, now)).toEqual({ allowed: true, stored: "eligible", owesCheck: false });
    });

    it("refuses a due Cloud membership check that requires a legacy user token", async () => {
        harness.resetEnv({
            HAPPIER_CANONICAL_SERVER_URL: "https://api.happier.dev",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "true",
        });
        const membershipCheck = vi.fn(async () => new Response(null, { status: 204 }));
        vi.stubGlobal("fetch", membershipCheck);

        const now = new Date();
        const accountId = await createEligibleAccount({ now });
        await expect(enforceGitHubLoginEligibility({
            accountId, env: process.env, policy: resolveAuthPolicyFromEnv(process.env), now,
        })).resolves.toEqual({ ok: false, statusCode: 403, error: "not-eligible" });
        expect(membershipCheck).not.toHaveBeenCalled();
    });

    it("fails open in non-strict mode when upstream is down and the user was previously eligible", async () => {
        harness.resetEnv({
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "true",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "600",
        });

        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new Error("network down");
        }) as any);

        const now = new Date();
        const accountId = await createEligibleAccount({ now });

        const policy = resolveAuthPolicyFromEnv(process.env);
        const res = await enforceGitHubLoginEligibility({ accountId, env: process.env, policy, now });
        expect(res).toEqual({ ok: true });

        const identity = await db.accountIdentity.findFirst({
            where: { accountId, provider: "github" },
            select: { eligibilityStatus: true, eligibilityNextCheckAt: true, eligibilityCheckedAt: true },
        });
        expect(identity?.eligibilityStatus).toBe("eligible");
        expect(identity?.eligibilityCheckedAt?.getTime()).toBe(now.getTime());
        expect(identity?.eligibilityNextCheckAt).toBeTruthy();
        expect((identity?.eligibilityNextCheckAt?.getTime() ?? 0) > now.getTime()).toBe(true);
    });

    it("fails closed in strict mode when upstream is down (even if the user was previously eligible)", async () => {
        harness.resetEnv({
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "true",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "600",
            AUTH_OFFBOARDING_STRICT: "true",
        });

        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new Error("network down");
        }) as any);

        const now = new Date();
        const accountId = await createEligibleAccount({ now });

        const policy = resolveAuthPolicyFromEnv(process.env);
        const res = await enforceGitHubLoginEligibility({ accountId, env: process.env, policy, now });
        expect(res).toEqual({ ok: false, statusCode: 403, error: "not-eligible" });
    });

    it("does not allow bypassing org restrictions when upstream is down and eligibility is unknown", async () => {
        harness.resetEnv({
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            AUTH_OFFBOARDING_ENABLED: "true",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "600",
        });

        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new Error("network down");
        }) as any);

        const account = await db.account.create({
            data: { publicKey: `pk-${Date.now()}-unknown` },
            select: { id: true },
        });

        const tokenBytes = encryptString(["user", account.id, "github", "token"], "access-token") as any;
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "999",
                providerLogin: "alice",
                token: tokenBytes,
                eligibilityStatus: "unknown",
                eligibilityCheckedAt: null,
                eligibilityNextCheckAt: new Date(0),
            },
            select: { id: true },
        });

        const now = new Date();
        const policy = resolveAuthPolicyFromEnv(process.env);
        const res = await enforceGitHubLoginEligibility({ accountId: account.id, env: process.env, policy, now });
        expect(res).toEqual({ ok: false, statusCode: 503, error: "upstream_error" });
    });
});
