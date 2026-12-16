import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { reassignDeploymentEnvironmentAutomationsInTx } from "./automationDeploymentController";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;
function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("reassignDeploymentEnvironmentAutomationsInTx O(1) SQL batching cost contract (W88-P6 W11)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w88p6-w11-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${"w".repeat(32)}`,
            },
        });
    }, 120_000);

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("batches N Environment Automations into O(1) Automation SELECT/UPDATE, AutomationTrigger UPDATE, and Account seq UPDATE", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const oldMachine = await db.machine.create({
            data: { id: `m-old-${randomUUID()}`, accountId: account.id, metadata: "{}", installationId: "inst-old" },
        });
        const newMachine = await db.machine.create({
            data: { id: `m-new-${randomUUID()}`, accountId: account.id, metadata: "{}", installationId: "inst-new" },
        });
        const projectSource = await db.projectSource.create({
            data: {
                id: `ps-${randomUUID()}`,
                createdByAccountId: account.id,
                owner: { kind: "account", accountId: account.id },
                name: "Prod Source",
                audience: { kind: "owner" },
                attachments: [],
            },
        });
        const contentArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                header: new Uint8Array(8),
                body: new Uint8Array(8),
                headerVersion: 1,
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array(),
            },
        });
        const envRow = await db.deploymentEnvironment.create({
            data: {
                id: `env-${randomUUID()}`,
                projectSourceId: projectSource.id,
                createdByAccountId: account.id,
                protection: "none",
                purpose: "production",
                deployerMode: "owner_only",
                controllerMachineId: newMachine.id,
                contentArtifactId: contentArtifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });

        const baseUpdatedAt = new Date("2026-11-15T00:00:00.000Z");
        const automationCount = 8;
        const triggerIds: string[] = [];
        for (let a = 0; a < automationCount; a += 1) {
            const automation = await db.automation.create({
                data: {
                    id: `auto-${a}-${randomUUID()}`,
                    accountId: account.id,
                    name: `Obs Auto ${a}`,
                    enabled: true,
                    deploymentEnvironmentId: envRow.id,
                    templateVersion: 1,
                    templateCiphertext: JSON.stringify({ kind: "observationOnly", templateVersion: 1 }),
                },
            });
            for (let t = 0; t < 2; t += 1) {
                const trig = await db.automationTrigger.create({
                    data: {
                        id: `trig-${a}-${t}-${randomUUID()}`,
                        automationId: automation.id,
                        kind: "pluginEvent",
                        observationTransport: "checkpointedPull",
                        eventPluginId: "happier.github",
                        eventLocalId: `event-${a}-${t}`,
                        sourceSelectorId: `sel-${a}-${t}`,
                        sourceContractVersion: 1,
                        definitionEnvelope: "{}",
                        watcherMachineId: oldMachine.id,
                        watcherMachineInstallationId: "inst-old",
                        watcherPluginId: "happier.github",
                        watcherMaterializationId: "mat-old",
                        updatedAt: baseUpdatedAt,
                    },
                });
                triggerIds.push(trig.id);
            }
        }

        const captured = await captureSqlTelemetry(async () =>
            inTx((tx) => reassignDeploymentEnvironmentAutomationsInTx(tx, account.id, envRow.id, newMachine.id)),
        );

        expect(countTableVerb(captured.summary!, "SELECT", "Automation")).toBeLessThanOrEqual(2);
        expect(countTableVerb(captured.summary!, "UPDATE", "AutomationTrigger")).toBe(1);
        expect(countTableVerb(captured.summary!, "UPDATE", "Automation")).toBe(1);
        expect(countTableVerb(captured.summary!, "UPDATE", "Account")).toBe(1);

        const reloaded = await db.automationTrigger.findMany({
            where: { id: { in: triggerIds } },
            select: { id: true, watcherMachineId: true, updatedAt: true },
        });
        expect(reloaded).toHaveLength(automationCount * 2);
        for (const row of reloaded) {
            expect(row.watcherMachineId).toBeNull();
            expect(row.updatedAt.getTime()).toBe(baseUpdatedAt.getTime());
        }
    });
});
