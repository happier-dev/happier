import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerOAuthCallbackRoute } from "@/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute";
import { auth } from "@/app/auth/auth";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { applySupporterPurchaseFactsInTx } from "@/app/billing/supporterRecords";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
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
const realAuth = { authentication: "real" } as const;

async function createSupporterAccount() {
    const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
    const token = await auth.createToken(id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
    return { id, headers: { authorization: `Bearer ${token}` } };
}

function registerCloudRoutes(app: Parameters<typeof billingRoutes>[0]) {
    billingRoutes(app);
    registerOAuthCallbackRoute(app);
}

const appReturnUrl = "https://cloud.happier.dev/settings/plan";
type TestApp = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];

/** Starts a claim, completes GitHub in "a browser", and returns the one-use completion that browser received. */
async function completeGitHubConsent(app: TestApp, start: Readonly<{ headers?: Record<string, string>; payload: object }>) {
    const started = await app.inject({
        method: "POST", url: "/v1/supporter/github/start", headers: start.headers,
        payload: start.payload,
    });
    expect(started.statusCode).toBe(200);
    const state = new URL(started.json().url).searchParams.get("state") ?? "";
    const callback = await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state)}` });
    const location = new URL(callback.headers.location as string);
    const pending = location.searchParams.get("github");
    return { location, pending };
}

function confirmGitHubClaim(app: TestApp, pending: string | null, proof: Readonly<{ headers?: Record<string, string>; code?: string }>) {
    return app.inject({
        method: "POST", url: "/v1/supporter/github/complete", headers: proof.headers,
        payload: { pending, ...(proof.code ? { code: proof.code } : {}) },
    });
}

type GitHubNode = Readonly<{ isActive: boolean; isOneTimePayment: boolean; sponsorable: { login: string } }>;
function mockGitHub(readPage: (after: string | null) => Readonly<{ nodes: GitHubNode[]; next?: string }> | null) {
    githubHttp.mockImplementation(async (input: URL, init?: RequestInit) => {
        if (input.origin === "https://github.com" && input.pathname === "/login/oauth/access_token") {
            return Response.json({ access_token: "github-user-token" });
        }
        if (input.origin !== "https://api.github.com") throw new Error(`Unexpected GitHub origin: ${input.origin}`);
        if (input.pathname === "/search/issues") return Response.json({ total_count: 0 });
        if (input.pathname === "/user") return Response.json({ id: 41, login: "SponsorOne" });
        if (input.pathname !== "/graphql") throw new Error(`Unexpected GitHub request: ${input.pathname}`);
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer github-user-token");
        const { query, variables } = JSON.parse(String(init?.body));
        expect(query).toMatch(/sponsorshipsAsSponsor\([^)]*activeOnly:\s*false/);
        expect(variables.maintainers).toEqual(["happier-dev", "leeroybrun"]);
        const page = readPage(variables.after);
        if (!page) return new Response(null, { status: 502 });
        return Response.json({ data: {
            viewer: { login: "SponsorOne", sponsorshipsAsSponsor: {
                nodes: page.nodes,
                pageInfo: { hasNextPage: page.next !== undefined, endCursor: page.next ?? null },
            } },
        } });
    });
}

describe("Cloud supporter perks on SQLite", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-perks-",
            initAuth: true,
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    beforeEach(async () => {
        harness.resetEnv(cloudEnv);
        githubHttp.mockReset();
        await db.supporterRecord.deleteMany();
    });

    it("claims a completed one-time sponsorship and publishes only consented public facts", async () => {
        mockGitHub((after) => after === null
            ? { nodes: [], next: "next-page" }
            : { nodes: [{ isActive: false, isOneTimePayment: true, sponsorable: { login: "leeroybrun" } }] });
        const { id, headers } = await createSupporterAccount();
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            const start = await app.inject({
                method: "POST", url: "/v1/supporter/github/start", headers,
                payload: { publishGitHubLogin: true, returnUrl: appReturnUrl },
            });
            expect(start.statusCode).toBe(200);
            const authorize = new URL(start.json().url);
            expect(authorize.searchParams.get("scope")?.split(" ")).toContain("read:user");
            const state = authorize.searchParams.get("state");
            expect(state).toBeTruthy();
            const callbackUrl = `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state ?? "")}`;
            const callback = await app.inject({ url: callbackUrl });
            // GitHub's answer waits for the starter: the completing browser goes back to the app with a one-use completion.
            const returned = new URL(callback.headers.location as string);
            expect(returned.origin + returned.pathname).toBe(appReturnUrl);
            expect(await db.supporterRecord.findUnique({ where: { accountId: id } })).toBeNull();
            const pending = returned.searchParams.get("github");
            const confirmed = await confirmGitHubClaim(app, pending, { headers });
            expect(confirmed.statusCode).toBe(200);
            expect(confirmed.json()).toEqual({ linked: "sponsor" });

            const record = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: id } });
            expect(record.kind).toBe("github_sponsor");
            expect(record.number).toBeGreaterThan(0);
            const profile = { publicName: "Sponsor\u0007 One", publicLink: "https://example.test" };
            const patch = await app.inject({ method: "PATCH", url: "/v1/supporter/profile", headers, payload: profile });
            expect(patch.statusCode).toBe(200);
            expect(patch.json()).toEqual({ ok: true });
            const ownProfile = await app.inject({ url: "/v1/account/supporter", headers });
            expect(ownProfile.statusCode).toBe(200);
            expect(ownProfile.json().record).toMatchObject({ publicName: "Sponsor One", publicLink: profile.publicLink });

            const readWall = async () => {
                const response = await app.inject({ url: "/v1/supporters/public" });
                expect(response.statusCode).toBe(200);
                return response.json();
            };
            expect(await readWall()).toEqual({
                total: 1,
                entries: [{ number: record.number, name: "Sponsor One", since: record.grantedAt?.getUTCFullYear() }],
                githubLabels: ["sponsorone"],
            });
            const withdraw = await app.inject({
                method: "PATCH", url: "/v1/supporter/profile", headers, payload: { githubLogin: null },
            });
            expect(withdraw.statusCode).toBe(200);
            expect(new URL(String((await app.inject({ url: callbackUrl })).headers.location)).searchParams.get("error")).toBe("invalid_state");
            // A replayed completion is spent: it neither republishes the withdrawn login nor touches the grant.
            const beforeReplay = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: id } });
            expect((await confirmGitHubClaim(app, pending, { headers })).statusCode).toBe(404);
            expect(await db.supporterRecord.findUniqueOrThrow({ where: { accountId: id } })).toEqual(beforeReplay);
            expect(await readWall()).toEqual({
                total: 1,
                entries: [{ number: record.number, name: "Sponsor One", since: record.grantedAt?.getUTCFullYear() }],
                githubLabels: [],
            });
            expect((await app.inject({ url: "/v1/account/supporter", headers })).json().record).toMatchObject({
                number: record.number, kind: "github_sponsor", publicName: "Sponsor One", publicLink: profile.publicLink, githubLogin: null,
            });

            const purchaseAt = new Date();
            const reconcilePurchase = (refunded: boolean) => inTx(tx => applySupporterPurchaseFactsInTx(tx, {
                accountId: id, code: null, now: purchaseAt,
                facts: { earned: !refunded, revoked: refunded, recurringActive: false,
                    kind: "supporter_once", firstPurchaseAt: purchaseAt },
            }));
            await reconcilePurchase(false);
            await reconcilePurchase(true);
            expect(await db.supporterRecord.findUniqueOrThrow({ where: { accountId: id } })).toMatchObject({
                kind: "github_sponsor", number: record.number, revokedAt: null,
            });
            expect((await readWall()).total).toBe(1);

            await db.supporterRecord.update({ where: { id: record.id }, data: { revokedAt: new Date() } });
            expect(await readWall()).toEqual({ total: 0, entries: [], githubLabels: [] });
            expect((await app.inject({ method: "PATCH", url: "/v1/supporter/profile", headers, payload: profile })).statusCode).toBe(404);
            // A sponsorship cannot bring a refunded record back.
            const again = await completeGitHubConsent(app, { headers, payload: { returnUrl: appReturnUrl } });
            expect((await confirmGitHubClaim(app, again.pending, { headers })).json()).toEqual({ linked: "none" });
            expect((await readWall()).total).toBe(0);
        }, realAuth);
    });

    it("keeps recurring sponsorship claims idempotent and leaves the GitHub login private without consent", async () => {
        const sponsor = await createSupporterAccount();
        const other = await createSupporterAccount();
        mockGitHub(() => ({ nodes: [{ isActive: true, isOneTimePayment: false, sponsorable: { login: "happier-dev" } }] }));
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            const claim = async (headers: Record<string, string>) => {
                const { location, pending } = await completeGitHubConsent(app, { headers, payload: { returnUrl: appReturnUrl } });
                if (!pending) return location.searchParams.get("linked");
                const confirmed = await confirmGitHubClaim(app, pending, { headers });
                expect(confirmed.statusCode).toBe(200);
                return confirmed.json().linked;
            };
            expect(await claim(sponsor.headers)).toBe("sponsor");
            const first = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: sponsor.id } });
            expect(first.githubLogin).toBeNull();
            expect(await claim(sponsor.headers)).toBe("sponsor");
            expect(await db.supporterRecord.findUniqueOrThrow({ where: { accountId: sponsor.id } })).toEqual(first);

            mockGitHub(() => ({ nodes: [
                { isActive: false, isOneTimePayment: false, sponsorable: { login: "happier-dev" } },
                { isActive: false, isOneTimePayment: true, sponsorable: { login: "other-maintainer" } },
            ] }));
            expect(await claim(other.headers)).toBe("none");
            mockGitHub(() => null);
            expect(await claim(other.headers)).toBe("error");
            expect(await db.supporterRecord.findUnique({ where: { accountId: other.id } })).toBeNull();
        }, realAuth);
    });

    it("applies nothing for the starter when another person completes their GitHub consent", async () => {
        const starter = await createSupporterAccount();
        const sponsor = await createSupporterAccount();
        mockGitHub(() => ({ nodes: [{ isActive: true, isOneTimePayment: false, sponsorable: { login: "happier-dev" } }] }));
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            // The sponsor opens the starter's forwarded authorize link and completes GitHub in their own browser.
            const { pending } = await completeGitHubConsent(app, { headers: starter.headers, payload: { publishGitHubLogin: true } });
            expect(await db.supporterRecord.findUnique({ where: { accountId: starter.id } })).toBeNull();
            expect(pending).toBeTruthy();
            // That browser holds the sponsor's session, never the starter's proof.
            expect((await confirmGitHubClaim(app, pending, { headers: sponsor.headers })).statusCode).toBe(404);
            expect(await db.supporterRecord.findMany()).toEqual([]);

            // An attacker cannot have the completion delivered to an address they read.
            const redirected = await app.inject({
                method: "POST", url: "/v1/supporter/github/start", headers: starter.headers,
                payload: { returnUrl: "https://attacker.example/settings/plan" },
            });
            expect(redirected.statusCode).toBe(400);
        }, realAuth);
    });

    it("lets only the detached record's code complete a code-started GitHub claim", async () => {
        const code = "d".repeat(32);
        const someone = await createSupporterAccount();
        const { id } = await db.supporterRecord.create({ data: { code, number: 4, grantedAt: new Date(), kind: "supporter_once" } });
        mockGitHub(() => ({ nodes: [{ isActive: true, isOneTimePayment: false, sponsorable: { login: "happier-dev" } }] }));
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            const { pending } = await completeGitHubConsent(app, { payload: { code, publishGitHubLogin: true } });
            expect((await db.supporterRecord.findUniqueOrThrow({ where: { id } })).githubLogin).toBeNull();
            expect(pending).toBeTruthy();
            expect((await confirmGitHubClaim(app, pending, {})).statusCode).not.toBe(200);
            expect((await confirmGitHubClaim(app, pending, { code: "e".repeat(32) })).statusCode).toBe(404);
            expect((await confirmGitHubClaim(app, pending, { headers: someone.headers })).statusCode).toBe(404);
            expect((await db.supporterRecord.findUniqueOrThrow({ where: { id } })).githubLogin).toBeNull();

            const confirmed = await confirmGitHubClaim(app, pending, { code });
            expect(confirmed.statusCode).toBe(200);
            expect(confirmed.json()).toEqual({ linked: "sponsor" });
            expect(await db.supporterRecord.findUniqueOrThrow({ where: { id } })).toMatchObject({
                githubLogin: "sponsorone", kind: "supporter_once", accountId: null,
            });
        }, realAuth);
    });

    it("uses the owning session for attached records and the body code for detached records", async () => {
        const owner = await createSupporterAccount();
        const other = await createSupporterAccount();
        const attachedCode = "a".repeat(32);
        const detachedCode = "b".repeat(32);
        await db.supporterRecord.createMany({ data: [
            { accountId: owner.id, code: attachedCode, number: 1, grantedAt: new Date(), kind: "supporter_once" },
            { code: detachedCode, number: 2, grantedAt: new Date(), kind: "supporter_once" },
        ] });
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            const edit = (payload: object, headers?: Record<string, string>) =>
                app.inject({ method: "PATCH", url: "/v1/supporter/profile", headers, payload });
            expect((await edit({ accountId: owner.id, publicName: "Other" }, other.headers)).statusCode).toBe(400);
            expect((await edit({ code: attachedCode, publicName: "Other" }, other.headers)).statusCode).toBe(404);
            expect((await edit({ publicName: "Other" }, other.headers)).statusCode).toBe(404);
            expect((await edit({ publicName: "Own account" }, owner.headers)).statusCode).toBe(200);
            expect((await edit({ code: detachedCode, publicName: "Own code" })).statusCode).toBe(200);
            const lookup = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code: detachedCode } });
            expect(lookup.statusCode).toBe(200);
            expect(lookup.json()).toMatchObject({ number: 2, publicName: "Own code", publicLink: null, githubLogin: null });
            expect(lookup.json()).not.toHaveProperty("code");
            // The holder carries an attached record's own code to another server: facts only, never the Account.
            const attachedLookup = await app.inject({
                method: "POST", url: "/v1/supporter/lookup", payload: { code: attachedCode },
            });
            expect(attachedLookup.statusCode).toBe(200);
            expect(attachedLookup.json()).toMatchObject({ number: 1, kind: "supporter_once", publicName: "Own account" });
            expect(attachedLookup.json()).not.toHaveProperty("code");
            expect(attachedLookup.body).not.toContain(owner.id);
            // Another Account presenting that code still writes nothing.
            expect((await edit({ code: attachedCode, publicName: "Other" }, other.headers)).statusCode).toBe(404);
            await expect(db.supporterRecord.findUnique({ where: { code: attachedCode }, select: { accountId: true, publicName: true } }))
                .resolves.toEqual({ accountId: owner.id, publicName: "Own account" });
            const own = await app.inject({ url: "/v1/account/supporter", headers: owner.headers });
            expect(own.statusCode).toBe(200);
            expect(own.json().record).toMatchObject({ number: 1, publicName: "Own account" });
        }, realAuth);
    });

    it("withdraws the wall profile on Account erasure and retains the issued number", async () => {
        const { deleteAccountForErasure } = await import("@/app/plugins/data/accountDataErase");
        const supporter = await createSupporterAccount();
        const { id } = await db.supporterRecord.create({ data: {
            accountId: supporter.id, code: "c".repeat(32), number: 7, grantedAt: new Date(),
            kind: "supporter_once", publicName: "Supporter Seven", publicLink: "https://example.test", githubLogin: "supporter-seven",
            discordUserId: "123456789012345678",
        } });
        const polar = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = new URL(String(input));
            expect(url.pathname).toBe("/v1/subscriptions/");
            expect(url.searchParams.get("metadata[reference_id]")).toBe(supporter.id);
            return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
        });
        try {
            await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
                expect((await app.inject({ url: "/v1/supporters/public" })).json()).toMatchObject({
                    total: 1, entries: [{ number: 7, name: "Supporter Seven" }], githubLabels: ["supporter-seven"],
                });
                await expect(deleteAccountForErasure({ accountId: supporter.id })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
                expect(await db.supporterRecord.findUniqueOrThrow({ where: { id } })).toMatchObject({
                    accountId: null, number: 7, publicName: null, publicLink: null, githubLogin: null, discordUserId: null,
                });
                expect((await app.inject({ url: "/v1/supporters/public" })).json()).toEqual({
                    total: 1, entries: [{ number: 7, name: null }], githubLabels: [],
                });
            }, realAuth);
        } finally {
            polar.mockRestore();
        }
    });

    it("keeps perk routes absent on a self-hosted server using GitHub sign-in", async () => {
        harness.resetEnv({ ...cloudEnv, POLAR_ACCESS_TOKEN: undefined });
        await withAuthenticatedTestApp(registerCloudRoutes, async (app) => {
            expect((await app.inject({ url: "/v1/supporters/public" })).statusCode).toBe(404);
            expect((await app.inject({ method: "PATCH", url: "/v1/supporter/profile", payload: {} })).statusCode).toBe(404);
            expect((await app.inject({ method: "POST", url: "/v1/supporter/github/start", payload: {} })).statusCode).toBe(404);
        }, realAuth);
    });
});
