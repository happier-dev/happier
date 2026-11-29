import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerOAuthCallbackRoute } from "@/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

describe("Cloud supporter perks on SQLite", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-perks-",
            initAuth: true,
            env: {
                POLAR_ACCESS_TOKEN: "polar-test",
                GITHUB_CLIENT_ID: "github-test",
                GITHUB_CLIENT_SECRET: "github-test-secret",
                GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
                HAPPIER_FEATURE_SUPPORTER__ENABLED: "true",
            },
        });
    }, 120_000);
    beforeEach(async () => { await db.supporterRecord.deleteMany(); });
    afterAll(async () => { await harness?.close(); });

    it("grants a permanent Contributor pass for a merged PR and keeps its number through a purchase and refund", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        let orderStatus: "paid" | "refunded" = "paid";
        let sponsoring = false;
        const github = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === "/login/oauth/access_token") return Response.json({ access_token: "github-user-token" });
            if (url.pathname === "/user") return Response.json({ id: 43, login: "ContributorOne" });
            if (url.pathname === "/graphql") return Response.json({
                data: { viewer: { login: "ContributorOne", sponsorshipsAsSponsor: {
                    nodes: sponsoring ? [{ isActive: true, isOneTimePayment: false, privacyLevel: "PRIVATE", sponsorable: { login: "happier-dev" } }] : [],
                    pageInfo: { hasNextPage: false, endCursor: null },
                } } },
            });
            if (url.pathname === "/search/issues") {
                expect(url.searchParams.get("q")).toBe("repo:happier-dev/happier is:pr is:merged author:ContributorOne");
                return Response.json({ total_count: 1 });
            }
            if (url.hostname === "api.polar.sh") {
                const items = url.pathname === "/v1/orders/" ? [{
                    id: "contributor-order", status: orderStatus, created_at: "2026-11-29T00:00:00.000Z",
                    product: { metadata: { happier_kind: "supporter" } },
                }] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            throw new Error(`Unexpected request: ${url.pathname}`);
        });
        try {
            await withAuthenticatedTestApp((app) => {
                billingRoutes(app);
                registerOAuthCallbackRoute(app);
                registerAccountPlanRoute(app);
            }, async (app) => {
                const headers = { "x-test-user-id": account.id };
                const claim = async (result = "supporter") => {
                    const start = await app.inject({ method: "POST", url: "/v1/supporter/github/start", headers, payload: {} });
                    expect(start.statusCode).toBe(200);
                    const state = new URL(start.json().url).searchParams.get("state") ?? "";
                    const callback = await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state)}` });
                    expect(new URL(callback.headers.location).searchParams.get("linked")).toBe(result);
                };
                await claim();
                const grant = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: account.id } });
                expect(grant).toMatchObject({ kind: "contributor", githubLogin: null, publicName: null });

                const readPlan = async () => {
                    const response = await app.inject({ url: "/v1/account/plan", headers });
                    expect(response.statusCode).toBe(200);
                    return response.json();
                };
                const expectPass = async (supporterKind: string) => expect(await readPlan()).toMatchObject({
                    supporterKind, plan: null, supporter: { number: grant.number, active: true },
                });
                const refresh = async () => {
                    expect((await app.inject({ method: "POST", url: "/v1/billing/refresh", headers })).statusCode).toBe(200);
                };
                await expectPass("contributor");
                await claim();
                await refresh();
                await expectPass("supporter_once");
                orderStatus = "refunded";
                await refresh();
                await expectPass("contributor");
                sponsoring = true;
                await claim("sponsor");
                await expectPass("github_sponsor");
                await refresh();
                await expectPass("github_sponsor");
            });
        } finally {
            github.mockRestore();
        }
    });

    it("claims a lapsed public sponsorship and honors a later wall opt-out", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const github = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === "/login/oauth/access_token") return Response.json({ access_token: "github-user-token" });
            if (path === "/user") return Response.json({ id: 41, login: "SponsorOne" });
            if (path === "/graphql") {
                expect(new Headers(init?.headers).get("authorization")).toBe("Bearer github-user-token");
                const { query, variables } = JSON.parse(String(init?.body));
                const includesInactive = /sponsorshipsAsSponsor\([^)]*activeOnly:\s*false/.test(query);
                const qualifyingPage = includesInactive && variables?.maintainers?.includes("leeroybrun");
                const firstPage = qualifyingPage && variables.after === null;
                return Response.json({ data: {
                    viewer: { login: "SponsorOne", sponsorshipsAsSponsor: {
                        nodes: qualifyingPage && variables.after === "next-page"
                            ? [{ isActive: false, isOneTimePayment: false, privacyLevel: "PUBLIC", sponsorable: { login: "leeroybrun" } }]
                            : [],
                        pageInfo: { hasNextPage: firstPage, endCursor: firstPage ? "next-page" : null },
                    } },
                } });
            }
            throw new Error(`Unexpected GitHub request: ${path}`);
        });
        try {
            await withAuthenticatedTestApp((app) => {
                billingRoutes(app);
                registerOAuthCallbackRoute(app);
            }, async (app) => {
                const headers = { "x-test-user-id": account.id };
                const claim = async () => {
                    const start = await app.inject({
                        method: "POST", url: "/v1/supporter/github/start", headers,
                        payload: { publishGitHubLogin: true, returnUrl: "https://app.happier.dev/settings/plan?from=github" },
                    });
                    expect(start.statusCode).toBe(200);
                    const state = new URL(start.json().url).searchParams.get("state");
                    expect(state).toBeTruthy();
                    const callback = await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state ?? "")}` });
                    const redirect = new URL(callback.headers.location);
                    expect(redirect.origin + redirect.pathname).toBe("https://app.happier.dev/settings/plan");
                    expect(redirect.searchParams.get("github")).toBe("claimed");
                    expect(redirect.searchParams.get("from")).toBe("github");
                };
                await claim();

                const record = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: account.id } });
                expect(record.kind).toBe("github_sponsor");
                expect(record.publicName).toBe("SponsorOne");
                expect(record.number).toBeGreaterThan(0);
                const patch = await app.inject({
                    method: "PATCH", url: "/v1/supporter/profile", headers,
                    payload: { publicName: "Sponsor One", publicLink: "https://example.test" },
                });
                expect(patch.statusCode).toBe(200);
                const readWall = async () => {
                    const response = await app.inject({ url: "/v1/supporters/public" });
                    expect(response.statusCode).toBe(200);
                    return response.json();
                };
                expect(await readWall()).toEqual({
                    total: 1,
                    entries: [{ number: record.number, name: "Sponsor One" }],
                    githubLabels: ["sponsorone"],
                });
                const optOut = await app.inject({
                    method: "PATCH", url: "/v1/supporter/profile", headers, payload: { publicName: null },
                });
                expect(optOut.statusCode).toBe(200);
                await claim();
                const owner = await app.inject({ url: "/v1/account/supporter", headers });
                expect(owner.json()).toMatchObject({ record: { publicName: null } });
                expect(await readWall()).toEqual({
                    total: 1, entries: [{ number: record.number, name: null }], githubLabels: [],
                });
                await db.supporterRecord.update({ where: { id: record.id }, data: { revokedAt: new Date() } });
                expect(await readWall()).toEqual({ total: 0, entries: [], githubLabels: [] });
            });
        } finally {
            github.mockRestore();
        }
    });

    it("lets a self-hoster claim a private past sponsorship by code without publishing their identity", async () => {
        const code = randomUUID().replaceAll("-", "");
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        let result: "sponsor" | "none" | "error" = "sponsor";
        const github = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === "/login/oauth/access_token") return Response.json({ access_token: "github-user-token" });
            if (path === "/user") return Response.json({ id: 42, login: "PrivateSponsor" });
            if (path === "/search/issues") return Response.json({ total_count: 0 });
            if (path !== "/graphql") throw new Error(`Unexpected GitHub request: ${path}`);
            if (result === "error") return new Response(null, { status: 502 });
            return Response.json({ data: {
                viewer: { login: "PrivateSponsor", sponsorshipsAsSponsor: {
                    nodes: result === "sponsor"
                        ? [{ isActive: false, isOneTimePayment: true, privacyLevel: "PRIVATE", sponsorable: { login: "happier-dev" } }]
                        : [
                            { isActive: false, isOneTimePayment: true, privacyLevel: "PUBLIC", sponsorable: { login: "other-maintainer" } },
                        ],
                    pageInfo: { hasNextPage: false, endCursor: null },
                } },
            } });
        });
        try {
            await withAuthenticatedTestApp((app) => {
                billingRoutes(app);
                registerOAuthCallbackRoute(app);
            }, async (app) => {
                const claim = async (accountId?: string) => {
                    const start = await app.inject({
                        method: "POST", url: "/v1/supporter/github/start",
                        headers: accountId ? { "x-test-user-id": accountId } : {},
                        payload: { code: accountId ? undefined : code, publishGitHubLogin: true },
                    });
                    expect(start.statusCode).toBe(200);
                    const state = new URL(start.json().url).searchParams.get("state");
                    const callback = await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state ?? "")}` });
                    return new URL(callback.headers.location).searchParams.get("linked");
                };
                expect(await claim()).toBe("sponsor");
                const first = await db.supporterRecord.findUniqueOrThrow({ where: { code } });
                expect(first.accountId).toBeNull();
                expect(first.githubLogin).toBeNull();
                expect(first.publicName).toBeNull();
                const lookup = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
                expect(lookup.statusCode).toBe(200);
                expect(lookup.json()).toMatchObject({ number: first.number, kind: "github_sponsor", revokedAt: null });
                expect((await app.inject({ url: "/v1/supporters/public" })).json()).toEqual({
                    total: 1, entries: [{ number: first.number, name: null }], githubLabels: [],
                });
                expect(await claim()).toBe("sponsor");
                expect(await db.supporterRecord.findUniqueOrThrow({ where: { code } })).toEqual(first);
                result = "none";
                expect(await claim(other.id)).toBe("none");
                result = "error";
                expect(await claim(other.id)).toBe("error");
                expect(await db.supporterRecord.findUnique({ where: { accountId: other.id } })).toBeNull();
            });
        } finally {
            github.mockRestore();
        }
    });
});
