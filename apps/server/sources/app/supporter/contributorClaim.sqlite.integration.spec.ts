import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { registerOAuthCallbackRoute } from "@/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const { githubHttp } = vi.hoisted(() => ({ githubHttp: vi.fn() }));
// Keep the production GitHub endpoint policy and OAuth exchange. Stub only DNS and HTTP I/O.
vi.mock("node:dns/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:dns/promises")>();
    return { ...actual, lookup: (host: string, options: never) =>
        host === "github.com" || host === "api.github.com"
            ? Promise.resolve([{ address: "140.82.112.4", family: 4 }])
            : actual.lookup(host, options) };
});
vi.mock("undici/index.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("undici/index.js")>(), fetch: githubHttp,
}));

const cloudEnv = {
    POLAR_ACCESS_TOKEN: "polar-test",
    GITHUB_CLIENT_ID: "github-test",
    GITHUB_CLIENT_SECRET: "github-test-secret",
    GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
    HAPPIER_FEATURE_SUPPORTER__ENABLED: "true",
};
const homeEnv = { HAPPIER_FEATURE_SUPPORTER__ENABLED: "true" };
const realAuth = { authentication: "real" } as const;
const cloudReturn = "https://cloud.happier.dev/settings/plan";
const homeReturn = "https://my-home.example.test:8443/settings/plan";

/** GitHub answers for whoever completes the consent; `mergedPullRequests: null` is a failed search. */
let github: { login: string; mergedPullRequests: number | null; sponsoring: boolean };
let harness: LightSqliteHarness | undefined;

beforeEach(() => {
    github = { login: "OctoContributor", mergedPullRequests: 2, sponsoring: false };
    githubHttp.mockReset().mockImplementation(async (input: URL) => {
        if (input.origin === "https://github.com" && input.pathname === "/login/oauth/access_token") {
            return Response.json({ access_token: "github-user-token" });
        }
        if (input.origin === "https://api.github.com" && input.pathname === "/graphql") {
            return Response.json({ data: { viewer: { login: github.login, sponsorshipsAsSponsor: {
                nodes: github.sponsoring ? [{ isActive: true, isOneTimePayment: false, sponsorable: { login: "happier-dev" } }] : [],
                pageInfo: { hasNextPage: false, endCursor: null },
            } } } });
        }
        if (input.origin === "https://api.github.com" && input.pathname === "/search/issues") {
            expect(input.searchParams.get("q")).toBe(`repo:happier-dev/happier is:pr is:merged author:${github.login.toLowerCase()}`);
            return github.mergedPullRequests === null
                ? new Response(null, { status: 403 })
                : Response.json({ total_count: github.mergedPullRequests });
        }
        throw new Error(`Unexpected GitHub request: ${input}`);
    });
});
afterEach(async () => {
    await harness?.close();
    harness = undefined;
});

async function openServer(name: string, env: Record<string, string>) {
    harness = await createLightSqliteHarness({ tempDirPrefix: `happier-contributor-${name}-`, initAuth: true, env });
}

async function createAccount() {
    const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const token = await auth.createToken(id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
    return { id, headers: { authorization: `Bearer ${token}` } };
}

type TestApp = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];
type Proof = Readonly<{ headers?: Record<string, string>; code?: string }>;
const registerRoutes = (app: Parameters<typeof billingRoutes>[0]) => {
    billingRoutes(app);
    registerAccountPlanRoute(app);
    registerOAuthCallbackRoute(app);
};
const mintCode = () => randomUUID().replaceAll("-", "");

async function consent(app: TestApp, proof: Proof, returnUrl: string, publishGitHubLogin?: boolean) {
    const start = await app.inject({
        method: "POST", url: "/v1/supporter/github/start", headers: proof.headers, payload: { code: proof.code, returnUrl, publishGitHubLogin },
    });
    expect(start.statusCode).toBe(200);
    const state = new URL(start.json().url).searchParams.get("state") ?? "";
    return await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state)}` });
}

const complete = (app: TestApp, proof: Proof, pending: string | null) => app.inject({
    method: "POST", url: "/v1/supporter/github/complete", headers: proof.headers, payload: { code: proof.code, pending },
});

async function claim(app: TestApp, proof: Proof) {
    const callback = await consent(app, proof, cloudReturn);
    const completed = await complete(app, proof, new URL(String(callback.headers.location)).searchParams.get("github"));
    expect(completed.statusCode).toBe(200);
    return completed.json().linked;
}

const lookup = (app: TestApp, code: string) => app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
const readPlan = async (app: TestApp, headers: Record<string, string>) =>
    (await app.inject({ url: "/v1/account/plan", headers })).json();

it("claims a Contributor pass from a self-hosted web Home and imports the same number there", async () => {
    const code = mintCode();
    await openServer("cloud", cloudEnv);
    let facts: unknown;
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        // The issued number differs from the first number the Home would assign by itself.
        await db.contributorRecord.create({ data: { githubLogin: "someone-earlier" } });
        const callback = await consent(app, { code }, homeReturn);
        // Another web address gets the completion only after the person agrees to go there.
        expect(callback.statusCode).toBe(200);
        expect(callback.headers.location).toBeUndefined();
        expect(callback.headers["content-type"]).toMatch(/^text\/html\b/);
        expect(callback.headers["cache-control"]).toBe("no-store");
        expect(callback.headers["referrer-policy"]).toBe("no-referrer");
        expect(callback.body).toContain("my-home.example.test:8443");
        const back = new URL(callback.body.match(/href="([^"]+)"/)?.[1] ?? "");
        expect(back.origin + back.pathname).toBe(homeReturn);
        expect(await db.contributorRecord.count()).toBe(1);

        const pending = back.searchParams.get("github");
        expect((await complete(app, { code: mintCode() }, pending)).statusCode).toBe(404);
        const completed = await complete(app, { code }, pending);
        expect(completed.json()).toEqual({ linked: "contributor" });
        expect((await complete(app, { code }, pending)).statusCode).toBe(404);

        const found = await lookup(app, code);
        expect(found.statusCode).toBe(200);
        facts = found.json();
        expect(facts).toMatchObject({ number: null, kind: null, contributor: { number: 2, since: expect.any(String) } });
        expect(found.body.toLowerCase()).not.toContain("octocontributor");
        expect(await db.supporterRecord.count()).toBe(0);
        expect((await lookup(app, mintCode())).statusCode).toBe(404);
    }, realAuth);
    await harness?.close();

    await openServer("home", homeEnv);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const { headers } = await createAccount();
        const put = (body: object) => app.inject({ method: "PUT", url: "/v1/account/supporter", headers, payload: { code, ...body } });
        expect((await put({})).statusCode).toBe(200);
        expect((await readPlan(app, headers)).contributor).toBeNull();
        expect((await put({ facts })).statusCode).toBe(200);
        const { contributor } = facts as { contributor: { number: number; since: string } };
        expect(await readPlan(app, headers)).toMatchObject({ contributor, supporter: { active: false, number: null } });
        // The pass is permanent: a later answer without it withdraws nothing.
        expect((await put({ facts: { ...(facts as object), contributor: undefined } })).statusCode).toBe(200);
        expect((await readPlan(app, headers)).contributor).toEqual(contributor);
    }, realAuth);
}, 120_000);

it("never publishes a GitHub name for a claim that returns to another web address", async () => {
    await openServer("cloud", cloudEnv);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        github = { login: "ForwardedSponsor", mergedPullRequests: 0, sponsoring: true };
        const code = mintCode();
        // The starter chose to publish; the person who finished GitHub was never asked.
        const callback = await consent(app, { code }, homeReturn, true);
        expect(callback.body).toMatch(/sponsorship/i);
        const pending = new URL(callback.body.match(/href="([^"]+)"/)?.[1] ?? "").searchParams.get("github");
        expect((await complete(app, { code }, pending)).json()).toEqual({ linked: "sponsor" });
        expect((await lookup(app, code)).json()).toMatchObject({ kind: "github_sponsor", githubLogin: null });
        expect(await db.supporterRecord.count({ where: { githubLogin: { not: null } } })).toBe(0);
    }, realAuth);
}, 120_000);

it("imports paid support beside a pass another Account of the Home holds, and no number without a kind", async () => {
    await openServer("home", homeEnv);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const put = async (headers: Record<string, string>, facts: object) => (await app.inject({
            method: "PUT", url: "/v1/account/supporter", headers, payload: { code: mintCode(), facts },
        })).statusCode;
        const contributor = { number: 5, since: "2026-12-01T00:00:00.000Z" };
        const paid = { number: 55, kind: "supporter_once", grantedAt: 1, recurringActive: false, revokedAt: null };
        const [first, second, legacy, legacyPaid, reclaimed] = [
            await createAccount(), await createAccount(), await createAccount(), await createAccount(), await createAccount(),
        ];
        expect(await put(first.headers, { ...paid, number: null, kind: null, grantedAt: null, contributor })).toBe(200);
        expect(await put(second.headers, { ...paid, contributor })).toBe(200);
        expect((await readPlan(app, first.headers)).contributor).toEqual(contributor);
        expect(await readPlan(app, second.headers)).toMatchObject({ contributor: null, supporter: { active: true, number: 55 } });

        // A 0.2 Cloud sends the Supporter number of its first Contributor grants without a kind: marked `true`,
        // or beside the pass once that person claimed again.
        const ownPass = { number: 6, since: contributor.since };
        expect(await put(reclaimed.headers, { ...paid, number: 41, kind: null, contributor: ownPass })).toBe(200);
        expect(await readPlan(app, reclaimed.headers)).toMatchObject({ contributor: ownPass, supporter: { active: false, number: null } });
        expect(await put(legacy.headers, { ...paid, number: 41, kind: null, contributor: true })).toBe(200);
        expect(await readPlan(app, legacy.headers)).toMatchObject({ supporter: { active: false, number: null } });
        expect(await put(legacyPaid.headers, { ...paid, number: 42, contributor: true })).toBe(200);
        expect(await readPlan(app, legacyPaid.headers)).toMatchObject({ supporter: { active: true, number: 42 } });
    }, realAuth);
}, 120_000);

it("claims the pass for a signed-in Cloud Account beside a sponsorship, and says so when GitHub cannot be read", async () => {
    await openServer("cloud", cloudEnv);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const contributor = await createAccount();
        github.mergedPullRequests = 0;
        expect(await claim(app, contributor)).toBe("none");
        github.mergedPullRequests = null;
        const failed = await consent(app, contributor, cloudReturn);
        expect(new URL(String(failed.headers.location)).searchParams.get("linked")).toBe("error");
        expect(await db.contributorRecord.count()).toBe(0);

        // GitHub confirmed this sponsorship; only the search for merged pull requests failed.
        const sponsor = await createAccount();
        github = { login: "SponsorOnly", mergedPullRequests: null, sponsoring: true };
        expect(await claim(app, sponsor)).toBe("sponsor");
        expect(await readPlan(app, sponsor.headers)).toMatchObject({ contributor: null, supporter: { active: true } });
        expect(await db.contributorRecord.count()).toBe(0);

        github = { login: "OctoContributor", mergedPullRequests: 1, sponsoring: false };
        expect(await claim(app, contributor)).toBe("contributor");
        const first = (await readPlan(app, contributor.headers)).contributor;
        expect(first).toMatchObject({ number: expect.any(Number) });
        github.sponsoring = true;
        expect(await claim(app, contributor)).toBe("sponsor");
        expect(await readPlan(app, contributor.headers)).toMatchObject({ contributor: first, supporter: { active: true } });

        // A refunded purchase does not take away what a merged pull request earned.
        const refunded = await createAccount();
        await db.supporterRecord.create({ data: { accountId: refunded.id, code: mintCode(), number: 90, kind: "supporter_once", revokedAt: new Date() } });
        github = { login: "RefundedContributor", mergedPullRequests: 1, sponsoring: true };
        expect(await claim(app, refunded)).toBe("contributor");
        expect(await readPlan(app, refunded.headers)).toMatchObject({ contributor: { number: expect.any(Number) }, supporter: { active: false } });
    }, realAuth);
}, 120_000);

it("keeps one pass per GitHub person: it follows their newest claim with its number and date", async () => {
    await openServer("cloud", cloudEnv);
    await withAuthenticatedTestApp(registerRoutes, async (app) => {
        const first = await createAccount();
        const second = await createAccount();
        expect(await claim(app, first)).toBe("contributor");
        const issued = (await readPlan(app, first.headers)).contributor;
        const ring = await app.inject({ method: "PUT", url: "/v1/account/supporter/ring", headers: first.headers, payload: { visible: true } });
        expect(ring.statusCode).toBe(200);

        // The same person's self-hosted Home shares the pass; a second Home takes over from the first.
        const codes = [mintCode(), mintCode()] as const;
        for (const code of codes) expect(await claim(app, { code })).toBe("contributor");
        expect((await lookup(app, codes[0])).statusCode).toBe(404);
        expect((await lookup(app, codes[1])).json().contributor).toEqual(issued);
        expect((await readPlan(app, first.headers)).contributor).toEqual(issued);

        expect(await claim(app, second)).toBe("contributor");
        expect((await readPlan(app, second.headers)).contributor).toEqual(issued);
        expect(await readPlan(app, first.headers)).toMatchObject({ contributor: null, supporterRing: false });
        expect(await db.contributorRecord.count()).toBe(1);

        // Another contributor cannot replace the pass this Account already has, nor spend their own on it.
        github.login = "OtherContributor";
        expect(await claim(app, second)).toBe("contributor");
        expect((await readPlan(app, second.headers)).contributor).toEqual(issued);
        expect(await claim(app, first)).toBe("contributor");
        expect((await readPlan(app, first.headers)).contributor.number).not.toBe(issued.number);
        expect(await db.contributorRecord.count()).toBe(2);
    }, realAuth);
}, 120_000);
