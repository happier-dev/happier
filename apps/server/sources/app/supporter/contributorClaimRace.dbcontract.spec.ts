import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { registerOAuthCallbackRoute } from "@/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

const { githubHttp } = vi.hoisted(() => ({ githubHttp: vi.fn() }));
// Stub only GitHub's DNS and HTTP I/O.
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

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-contributor-race-", initAuth: true, env: {
        POLAR_ACCESS_TOKEN: "polar-test",
        GITHUB_CLIENT_ID: "github-test",
        GITHUB_CLIENT_SECRET: "github-test-secret",
        GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
        HAPPIER_FEATURE_SUPPORTER__ENABLED: "true",
    } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("issues one number when a GitHub person finishes several claims at the same moment", async () => {
    const login = `race-${randomUUID().slice(0, 8)}`;
    githubHttp.mockImplementation(async (input: URL) => {
        if (input.pathname === "/login/oauth/access_token") return Response.json({ access_token: "github-user-token" });
        if (input.pathname === "/search/issues") return Response.json({ total_count: 1 });
        return Response.json({ data: { viewer: { login, sponsorshipsAsSponsor: {
            nodes: [], pageInfo: { hasNextPage: false, endCursor: null },
        } } } });
    });
    const app = createAuthenticatedTestApp({ authentication: "real" });
    billingRoutes(app);
    registerOAuthCallbackRoute(app);
    await app.ready();
    try {
        const claims = [];
        for (let index = 0; index < 4; index += 1) {
            const code = randomUUID().replaceAll("-", "");
            const start = await app.inject({ method: "POST", url: "/v1/supporter/github/start", payload: { code } });
            const state = new URL(start.json().url).searchParams.get("state") ?? "";
            const callback = await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state)}` });
            claims.push({ code, pending: new URL(String(callback.headers.location)).searchParams.get("github") });
        }
        const completed = await Promise.all(claims.map((payload) =>
            app.inject({ method: "POST", url: "/v1/supporter/github/complete", payload })));
        expect(completed.map((response) => [response.statusCode, response.json()])).toEqual(claims.map(() => [200, { linked: "contributor" }]));
        expect(await db.contributorRecord.count({ where: { githubLogin: login } })).toBe(1);
    } finally {
        await app.close();
    }
}, 120_000);
