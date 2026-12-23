import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    AutomationDefinitionListRequestSchema,
    HomeMonitorStoredAutomationDefinitionV1Schema,
} from "@happier-dev/protocol/automations/automationApiV3";
import {
    HEALTH_CHECK_EVENT_REFS_V1,
    HOME_MONITOR_EVENT_REFS_V1,
} from "@happier-dev/protocol/deployments/healthCheckV1";

import { listAutomationDefinitionsPage } from "@/app/automations/automationCrudService";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

async function countSqliteQueries<T>(run: () => Promise<T>): Promise<{ result: T; count: number }> {
    let count = 0;
    const stop = observeSqliteRequests({
        before: () => {
            count += 1;
        },
    });
    try {
        const result = await run();
        return { result, count };
    } finally {
        stop();
    }
}

describe("W20-F1 saved-check server selector (includeHomeMonitors) at N=2 and N=20 (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w20-f1-saved-checks-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: "srv_w20_f1_saved_checks",
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedUnrelatedAutomations(accountId: string, count: number) {
        for (let i = 0; i < count; i += 1) {
            await db.automation.create({
                data: {
                    accountId,
                    name: `Nightly Automation ${i}`,
                    enabled: true,
                    templateCiphertext: "{}",
                },
            });
        }
    }

    async function seedPluginEventCheck(
        accountId: string,
        name: string,
        eventRef: Readonly<{ pluginId: string; localId: string }>,
    ) {
        return db.automation.create({
            data: {
                accountId,
                name,
                enabled: true,
                templateCiphertext: "{}",
                triggers: {
                    create: {
                        kind: "pluginEvent",
                        enabled: true,
                        eventPluginId: eventRef.pluginId,
                        eventLocalId: eventRef.localId,
                        sourceSelectorId: randomUUID(),
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        definitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({
                            v: 1,
                            definition: {
                                kind: "http",
                                target: { endpoint: "https://example.test/health", expectStatus: 200 },
                                intervalSeconds: 300,
                                timeoutMs: 1000,
                                consecutiveFailuresBeforeAlerting: 1,
                            },
                        })),
                    },
                },
            },
        });
    }

    it("selects Home Monitors only when includeHomeMonitors is true, returns 0 rows on 0-check Accounts at N=2 and N=20 in O(1) SQL, and preserves omission semantics", async () => {
        // Wire schema accepts additive includeHomeMonitors: true and keeps omission valid.
        const withHomeMonitors = AutomationDefinitionListRequestSchema.parse({
            limit: 1,
            healthCheckSources: { includeHomeMonitors: true },
        });
        const machineOnly = AutomationDefinitionListRequestSchema.parse({
            limit: 1,
            healthCheckSources: {},
        });

        const zeroCounts: number[] = [];
        for (const n of [2, 20]) {
            const noneAccount = await db.account.create({
                data: { publicKey: `pk-none-${n}-${randomUUID()}`, encryptionMode: "plain" },
            });
            await seedUnrelatedAutomations(noneAccount.id, n);

            const noneRead = await countSqliteQueries(() => listAutomationDefinitionsPage({
                accountId: noneAccount.id,
                limit: withHomeMonitors.limit,
                healthCheckSources: withHomeMonitors.healthCheckSources,
                details: true,
            }));
            expect(noneRead.result.automations).toEqual([]);
            expect(noneRead.result.nextCursor).toBeNull();
            zeroCounts.push(noneRead.count);

            const homeMonitorAccount = await db.account.create({
                data: { publicKey: `pk-home-${n}-${randomUUID()}`, encryptionMode: "plain" },
            });
            await seedUnrelatedAutomations(homeMonitorAccount.id, n);
            const homeMonitor = await seedPluginEventCheck(
                homeMonitorAccount.id,
                `Home Monitor ${n}`,
                HOME_MONITOR_EVENT_REFS_V1.monitor,
            );

            // With includeHomeMonitors: true -> discovers Home Monitor in 1 row.
            const homeWithFlag = await listAutomationDefinitionsPage({
                accountId: homeMonitorAccount.id,
                limit: 1,
                healthCheckSources: withHomeMonitors.healthCheckSources,
                details: true,
            });
            expect(homeWithFlag.automations.map((a) => a.id)).toEqual([homeMonitor.id]);

            // With includeHomeMonitors omitted -> unchanged Machine-Check-only behavior (0 rows).
            const homeWithoutFlag = await listAutomationDefinitionsPage({
                accountId: homeMonitorAccount.id,
                limit: 1,
                healthCheckSources: machineOnly.healthCheckSources,
                details: true,
            });
            expect(homeWithoutFlag.automations).toEqual([]);

            const machineAccount = await db.account.create({
                data: { publicKey: `pk-mach-${n}-${randomUUID()}`, encryptionMode: "plain" },
            });
            await seedUnrelatedAutomations(machineAccount.id, n);
            const machineCheck = await seedPluginEventCheck(
                machineAccount.id,
                `Machine Check ${n}`,
                HEALTH_CHECK_EVENT_REFS_V1.status,
            );

            const machineWithFlag = await listAutomationDefinitionsPage({
                accountId: machineAccount.id,
                limit: 1,
                healthCheckSources: withHomeMonitors.healthCheckSources,
                details: true,
            });
            expect(machineWithFlag.automations.map((a) => a.id)).toEqual([machineCheck.id]);

            const machineWithoutFlag = await listAutomationDefinitionsPage({
                accountId: machineAccount.id,
                limit: 1,
                healthCheckSources: machineOnly.healthCheckSources,
                details: true,
            });
            expect(machineWithoutFlag.automations.map((a) => a.id)).toEqual([machineCheck.id]);
        }

        // O(1) SQL across N=2 and N=20 unrelated Automations.
        expect(zeroCounts[1]! - zeroCounts[0]!).toBe(0);
    });
});
