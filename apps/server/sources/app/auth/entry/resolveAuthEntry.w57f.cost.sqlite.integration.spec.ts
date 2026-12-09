import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { resolveAuthEntry } from "./resolveAuthEntry";

const workosBoundary = vi.hoisted(() => ({ getOrganization: vi.fn() }));
vi.mock("@workos-inc/node", () => ({
    WorkOS: class {
        organizations = { getOrganization: workosBoundary.getOrganization };
    },
}));

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W57-F Seam C: WorkOS auth-entry fan-out cost contract", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57f-seamc-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        workosBoundary.getOrganization.mockReset();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.homeGovernancePolicy.deleteMany();
        await db.team.deleteMany();
    });

    it("deduplicates shared WorkOS org API lookups, skips empty email DB reads, and eliminates duplicate connection reads", async () => {
        const workosEnv = {
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            WORKOS_API_KEY: "sk_test",
            WORKOS_CLIENT_ID: "client_test",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
        };
        const createHomeWorkos = async (name: string, organizationId: string, connectionId: string) => {
            const provider = await db.identityProviderInstance.create({
                data: {
                    kind: "workos_sso",
                    displayName: name,
                    enabled: true,
                    firstEnabledAt: new Date(),
                    config: { v: 1, kind: "workos_sso" },
                },
            });
            await db.teamIdentityConnection.create({
                data: {
                    teamId: null,
                    providerInstanceId: provider.id,
                    enabled: true,
                    firstEnabledAt: new Date(),
                    externalReference: { v: 1, kind: "workos_sso", organizationId, connectionId },
                    settings: { v: 1, kind: "workos_sso" },
                    lastObservation: {
                        v: 1,
                        kind: "workos_sso",
                        presentation: {
                            displayName: name,
                            strategy: "SAML",
                            status: "active",
                            lastCheckedAt: "2026-10-09T00:00:00.000Z",
                        },
                        successfulTest: null,
                    },
                },
            });
            return provider;
        };

        const p1 = await createHomeWorkos("Shared Co A", "org_shared", "conn_a");
        const p2 = await createHomeWorkos("Shared Co B", "org_shared", "conn_b");
        await createHomeWorkos("Other Co", "org_other", "conn_other");

        workosBoundary.getOrganization.mockImplementation(async (id: string) => ({
            id,
            name: id,
            domains: [{
                organizationId: id,
                domain: id === "org_shared" ? "acme.example" : "other.example",
                state: "verified",
            }],
        }));

        const homeEntry = await captureSqlTelemetry(() =>
            resolveAuthEntry({ v: 1, scope: { kind: "home" } }, {
                env: workosEnv,
                principal: { accountId: "existing-account" },
                emailDeliveryReady: false,
            }),
        );
        expect(homeEntry.result.state).toBe("ready");
        const homeConnSelects = countTableVerb(homeEntry.summary!, "SELECT", "TeamIdentityConnection");
        console.log("[W57F-METRIC] SeamC homeEntry:", JSON.stringify({
            sql: homeEntry.summary!.sqlCount,
            orm: homeEntry.summary!.ormCount,
            teamIdentityConnectionSelects: homeConnSelects,
        }));

        const emailEntry = await captureSqlTelemetry(() =>
            resolveAuthEntry({ v: 1, scope: { kind: "home" }, email: "person@acme.example" }, {
                env: workosEnv,
                principal: { accountId: "existing-account" },
                emailDeliveryReady: false,
            }),
        );
        expect(emailEntry.result.state).toBe("ready");
        if (emailEntry.result.state === "ready") {
            expect(new Set(emailEntry.result.actions.map((a) => a.methodId))).toEqual(new Set([p1.id, p2.id]));
        }
        const getOrgCalls = workosBoundary.getOrganization.mock.calls.length;
        const emailConnSelects = countTableVerb(emailEntry.summary!, "SELECT", "TeamIdentityConnection");
        console.log("[W57F-METRIC] SeamC homeEmailEntry:", JSON.stringify({
            sql: emailEntry.summary!.sqlCount,
            orm: emailEntry.summary!.ormCount,
            getOrgCalls,
            teamIdentityConnectionSelects: emailConnSelects,
        }));

        const team = await db.team.create({ data: { name: "WorkOS Entry Team" } });
        const teamProvider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "Team WorkOS",
                enabled: true,
                firstEnabledAt: new Date(),
                config: { v: 1, kind: "workos_sso" },
            },
        });
        await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: teamProvider.id,
                enabled: true,
                firstEnabledAt: new Date(),
                externalReference: { v: 1, kind: "workos_sso", organizationId: "org_team", connectionId: "conn_team" },
                settings: { v: 1, kind: "workos_sso" },
                lastObservation: {
                    v: 1,
                    kind: "workos_sso",
                    presentation: {
                        displayName: "Team WorkOS",
                        strategy: "SAML",
                        status: "active",
                        lastCheckedAt: "2026-10-09T00:00:00.000Z",
                    },
                    successfulTest: null,
                },
            },
        });
        const teamEntry = await captureSqlTelemetry(() =>
            resolveAuthEntry({ v: 1, scope: { kind: "team", teamId: team.id } }, {
                env: workosEnv,
                principal: null,
                emailDeliveryReady: false,
            }),
        );
        expect(teamEntry.result.state).toBe("admission_required");
        const teamConnSelects = countTableVerb(teamEntry.summary!, "SELECT", "TeamIdentityConnection");
        const teamProvSelects = countTableVerb(teamEntry.summary!, "SELECT", "IdentityProviderInstance");
        console.log("[W57F-METRIC] SeamC teamEntry:", JSON.stringify({
            sql: teamEntry.summary!.sqlCount,
            orm: teamEntry.summary!.ormCount,
            teamIdentityConnectionSelects: teamConnSelects,
            identityProviderInstanceSelects: teamProvSelects,
        }));

        expect(homeConnSelects).toBeLessThanOrEqual(2);
        expect(getOrgCalls).toBe(2);
        expect(teamConnSelects).toBeLessThanOrEqual(4);
    });
});
