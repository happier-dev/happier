import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

import { registerOAuthCallbackRoute } from "@/app/api/routes/connect/oauthExternal/registerOAuthCallbackRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { db } from "@/storage/db";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";

it("claims both GitHub passes by code and imports them into a separate self-hosted database", async () => {
    const code = randomUUID().replaceAll("-", "");
    const cloud = await createLightSqliteHarness({
        tempDirPrefix: "happier-github-cloud-",
        initAuth: true,
        env: {
            POLAR_ACCESS_TOKEN: "polar-test",
            GITHUB_CLIENT_ID: "github-test",
            GITHUB_CLIENT_SECRET: "github-test-secret",
            GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
            HAPPIER_FEATURE_SUPPORTER__ENABLED: "true",
        },
    });
    let sponsoring = false;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        switch (new URL(String(input)).pathname) {
            case "/login/oauth/access_token": return Response.json({ access_token: "github-user-token" });
            case "/search/issues": return Response.json({ total_count: 1 });
            case "/graphql": return Response.json({ data: { viewer: {
                login: "SelfHostedContributor",
                sponsorshipsAsSponsor: {
                    nodes: sponsoring ? [{
                        isActive: true, isOneTimePayment: false, privacyLevel: "PRIVATE", sponsorable: { login: "happier-dev" },
                    }] : [],
                    pageInfo: { hasNextPage: false, endCursor: null },
                },
            } } });
            default: throw new Error(`Unexpected GitHub request: ${input}`);
        }
    });
    const snapshots: string[] = [];
    try {
        // Make the issued Contributor number distinct from the first financial and local numbers.
        const cloudAccount = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.contributorRecord.create({ data: { accountId: cloudAccount.id } });
        await withAuthenticatedTestApp((app) => {
            billingRoutes(app);
            registerOAuthCallbackRoute(app);
        }, async (app) => {
            const claim = async (returnUrl: string) => {
                const start = await app.inject({ method: "POST", url: "/v1/supporter/github/start", payload: { code, returnUrl } });
                expect(start.statusCode).toBe(200);
                const state = new URL(start.json().url).searchParams.get("state");
                expect(state).toBeTruthy();
                return await app.inject({ url: `/v1/oauth/github/callback?code=test&state=${encodeURIComponent(state ?? "")}` });
            };
            const lookup = async () => {
                const response = await app.inject({ method: "POST", url: "/v1/supporter/lookup", payload: { code } });
                expect(response.statusCode).toBe(200);
                snapshots.push(response.body);
                return response.json();
            };
            const cloudCallback = await claim("https://cloud.happier.dev/settings/plan");
            expect(cloudCallback.statusCode).toBe(302);
            expect(cloudCallback.headers.location).toBe("https://cloud.happier.dev/settings/plan?linked=contributor&github=linked");
            const contributorOnly = await lookup();
            expect(contributorOnly).toMatchObject({ number: null, kind: null, contributor: { number: 2, since: expect.any(String) } });
            expect(await db.supporterRecord.count()).toBe(0);

            const callback = await claim("https://my-server.example.test/settings/plan");
            expect(callback.statusCode).toBe(200);
            expect(callback.headers["content-type"]).toMatch(/^text\/html\b/);
            expect(callback.headers.location).toBeUndefined();
            expect(callback.body).toContain("GitHub verified — you can close this tab and return to Happier.");

            sponsoring = true;
            const localCallback = await claim("http://my-server.localhost:8081/settings/plan");
            expect(localCallback.statusCode).toBe(200);
            expect(localCallback.headers.location).toBeUndefined();
            expect(await lookup()).toMatchObject({ number: 1, kind: "github_sponsor", contributor: contributorOnly.contributor });
            const native = await claim("happier-preview://settings/plan?from=github");
            expect(native.statusCode).toBe(302);
            expect(native.headers.location).toBe("happier-preview://settings/plan?from=github&linked=sponsor&github=linked");
        });
    } finally {
        fetch.mockRestore();
        await cloud.close();
    }

    const selfHosted = await createLightSqliteHarness({
        tempDirPrefix: "happier-github-self-hosted-",
        env: { POLAR_ACCESS_TOKEN: undefined, HAPPIER_FEATURE_SUPPORTER__ENABLED: "true" },
    });
    try {
        await withAuthenticatedTestApp((app) => {
            billingRoutes(app);
            registerAccountPlanRoute(app);
        }, async (app) => {
            const account = await db.account.create({ data: { publicKey: randomUUID() } });
            const headers = { "x-test-user-id": account.id };
            const importPasses = (facts: unknown) => app.inject({
                method: "PUT", url: "/v1/account/supporter", headers, payload: { code, facts },
            });
            const plan = async () => {
                const response = await app.inject({ url: "/v1/account/plan", headers });
                expect(response.statusCode).toBe(200);
                return response.json();
            };
            expect((await importPasses(undefined)).statusCode).toBe(200);
            const contributorOnly = JSON.parse(snapshots[0]!);
            expect((await importPasses(contributorOnly)).statusCode).toBe(200);
            expect(await plan()).toMatchObject({
                supporter: { active: false, number: null }, contributor: contributorOnly.contributor,
            });
            const both = JSON.parse(snapshots[1]!);
            for (const facts of [both, both, { ...both, contributor: null }]) {
                expect((await importPasses(facts)).statusCode).toBe(200);
                expect(await plan()).toMatchObject({
                    supporter: { active: true, number: 1 }, supporterKind: "github_sponsor", contributor: both.contributor,
                });
            }
        });
    } finally {
        await selfHosted.close();
    }
}, 120_000);
