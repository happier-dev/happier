import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import type { Fastify } from "@/app/api/types";

import { projectTeamCredentialResourceSummaryInTx, readTeamCredentialResourcePageInTx } from "./resourceRead";
import { projectTeamCredentialBrokerAdministrationReadiness } from "./registerTeamCredentialResourceRoutes";

function createTestFastifyApp(): Fastify {
    return {
        machineDaemonPresence: undefined,
        forwardRpcForUser: vi.fn(async () => ({ ok: false as const, error: "offline" })),
    } as unknown as Fastify;
}

describe("Team credential broker administration readiness SQL cost contract (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35b-cred-readiness-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        await db.teamCredentialResource.deleteMany();
        await db.machinePool.deleteMany();
        await db.machine.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    async function seedNonCustodianResources(count: number) {
        const custodian = await db.account.create({
            data: { publicKey: `pk-cust-${randomUUID()}`, encryptionMode: "plain", name: "Custodian" },
        });
        const manager = await db.account.create({
            data: { publicKey: `pk-mgr-${randomUUID()}`, encryptionMode: "plain", name: "Manager" },
        });
        const team = await db.team.create({ data: { name: `Cred Perf ${randomUUID().slice(0, 6)}` } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodian.id, role: "owner" },
                { teamId: team.id, accountId: manager.id, role: "admin" },
            ],
        });
        const machine = await db.machine.create({
            data: {
                id: `mach-${randomUUID().slice(0, 8)}`,
                accountId: custodian.id,
                metadata: "{}",
            },
        });
        const sourceBindingJson = JSON.stringify({
            v: 1,
            kind: "connected_account",
            target: {
                account: {
                    service: { pluginId: "builtin:openai", localId: "openai" },
                    accountId: "conn-1",
                },
            },
        });
        const disclosureCeiling = JSON.stringify({
            v: 1,
            policy: { preferredAllowedModes: ["brokered"] },
        });
        const resourceIds: string[] = [];
        for (let i = 0; i < count; i += 1) {
            const resource = await db.teamCredentialResource.create({
                data: {
                    teamId: team.id,
                    custodianAccountId: custodian.id,
                    displayName: storedPlainPrivateLabel(`Resource ${i + 1}`),
                    enabled: true,
                    disclosureCeiling,
                    sessionUsePolicy: "personal_allowed",
                    sourceBindingJson,
                    brokerMachineId: machine.id,
                },
                select: { id: true },
            });
            resourceIds.push(resource.id);
        }
        const page = await inReadSnapshot((tx) =>
            readTeamCredentialResourcePageInTx(tx, {
                teamId: team.id,
                limit: 50,
                actorAccountId: manager.id,
                authentication: { authenticationAuthority: "present_user" },
            }),
        );
        if (!page.ok) throw new Error(`Failed to read fixture page: ${page.error}`);
        return { custodian, manager, team, resourceIds, visibleResources: page.page.resources,
            readinessResources: new Map(page.readinessResources.map(resource => [resource.id, resource])) };
    }

    it("projects readiness with O(1) SQL across N=10 and N=30 non-custodian resources without leaking owner-private fields", async () => {
        const app = createTestFastifyApp();
        const small = await seedNonCustodianResources(10);
        const smallCaptured = await captureSqlTelemetry(() =>
            projectTeamCredentialBrokerAdministrationReadiness(app, small.manager.id, small.visibleResources, small.readinessResources),
        );

        const large = await seedNonCustodianResources(30);
        const largeCaptured = await captureSqlTelemetry(() =>
            projectTeamCredentialBrokerAdministrationReadiness(app, large.manager.id, large.visibleResources, large.readinessResources),
        );

        expect(smallCaptured.result).toHaveLength(10);
        expect(largeCaptured.result).toHaveLength(30);

        // Non-custodian viewer must NEVER receive owner-private source, placement, or broker targets/pools.
        for (const item of largeCaptured.result) {
            expect(item.source).toBeNull();
            expect(item.brokerPlacement).toBeNull();
            expect(item.brokerPresentation.eligibleTargets).toEqual([]);
            expect(item.brokerPresentation.eligiblePools).toEqual([]);
            expect(item.brokerPresentation.selectedTarget).toBeNull();
            expect(item.brokerPresentation.selectedPool).toBeNull();
        }

        // Parity check against single-row reference projection on first resource.
        const reference = await inReadSnapshot((tx) =>
            projectTeamCredentialResourceSummaryInTx(
                tx,
                large.visibleResources[0]!.id,
                large.custodian.id,
                large.visibleResources[0]!.sourceOwnerDisplayName,
            ),
        );
        expect(reference.ok).toBe(true);
        if (reference.ok) {
            expect(largeCaptured.result[0]!.readiness).toEqual(reference.resource.readiness);
            expect(largeCaptured.result[0]!.recoveryAction).toEqual(reference.resource.recoveryAction);
        }

        // O(1) cost contract: N=30 must use <= 15 SQL (down from 309 SQL) and scale flat vs N=10.
        expect(largeCaptured.summary!.sqlCount).toBeLessThanOrEqual(15);
        expect(largeCaptured.summary!.sqlCount - smallCaptured.summary!.sqlCount).toBeLessThanOrEqual(2);
        expect(largeCaptured.summary!.n1).toEqual([]);
    });
});
