import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import {
    assertCurrentAutomationEventCallerMaterializationTx,
    doesCurrentAutomationEventCallerCompleteActionTx,
    resolveCurrentAutomationEventContributionTx,
} from "./automationEventCurrentness";

const operations = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });

function countIntentIdentityQueries(run: () => Promise<void>): Promise<number> {
    let intentIdentityReads = 0;
    const stop = observeSqliteRequests({
        before: (request) => {
            if (request.action !== "queryRaw") return;
            const serialized = JSON.stringify(request.args);
            if (serialized.includes("AccountPluginIntent") && !serialized.includes("AccountPluginDeclarationBody")) {
                intentIdentityReads += 1;
            }
        },
    });
    return run().then(
        () => {
            stop();
            return intentIdentityReads;
        },
        (error) => {
            stop();
            throw error;
        },
    );
}

describe("Automation Event currentness intent query deduplication (W4-05)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-event-currentness-" });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
    });

    it("reads AccountPluginIntent once across caller materialization + contribution resolution and action completion check", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installationId = "inst-w405-intent";
        const materializationId = "mat-w405-intent";
        const pluginId = "com.acme.w405-intent";
        const version = "1.0.0";
        const serverIdentityId = await getOrCreateServerIdentityId();

        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                metadata: "{}",
                pluginMaterializationRevision: 1n,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: account.id,
                serverIdentityId,
                machineId,
                materializationId,
                pluginId,
                version,
                sourceClass: "bundledFirstParty",
                portableRelease: false,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });

        const sourceConfigSchema = { type: "object", additionalProperties: true } as const;
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: pluginId,
            version,
            displayName: "W4-05 Intent Test",
            engines: { happier: "^1.0.0" },
            contributes: {
                actions: [{
                    id: "setup-deploy-source",
                    title: "Set up deploy source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                }],
                events: [{
                    kind: "event",
                    id: "deploy-finished",
                    title: "Deploy finished",
                    payloadSchema: { type: "object", additionalProperties: true },
                    automation: {
                        v: 1,
                        eligible: true,
                        completesActionIds: [`${pluginId}/actions/deploy`],
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: ["checkpointedPull"],
                            sourceConfigSchema,
                            setupActionRef: { pluginId, localId: "setup-deploy-source" },
                        },
                    },
                }],
            },
        });

        await operations.claimCollectionWriters({
            accountId: account.id,
            input: { manifest },
            publisher: { machineId, installationId },
        });

        const caller = {
            pluginId,
            machineId,
            machineInstallationId: installationId,
            materializationId,
        };

        const admissionReads = await countIntentIdentityQueries(async () => {
            await inTx(async (tx) => {
                const current = await assertCurrentAutomationEventCallerMaterializationTx({
                    tx,
                    accountId: account.id,
                    serverIdentityId,
                    caller,
                });
                const contribution = await resolveCurrentAutomationEventContributionTx({
                    tx,
                    accountId: account.id,
                    pluginId,
                    version: current.version,
                    machineId,
                    machineInstallationId: installationId,
                    eventLocalId: "deploy-finished",
                    sourceContractVersion: 1,
                    ...(current.declarationIntent
                        ? { prefetchedIntents: new Map([[pluginId, current.declarationIntent]]) }
                        : {}),
                });
                expect(contribution.automation.source.sourceContractVersion).toBe(1);
            });
        });
        expect(admissionReads).toBe(1);

        const completionReads = await countIntentIdentityQueries(async () => {
            const completes = await inTx(async (tx) =>
                await doesCurrentAutomationEventCallerCompleteActionTx({
                    tx,
                    serverIdentityId,
                    caller: { ...caller, materializationAccountId: account.id },
                    actionId: `${pluginId}/actions/deploy`,
                    eventLocalId: "deploy-finished",
                }),
            );
            expect(completes).toBe(true);
        });
        expect(completionReads).toBe(1);
    });
});
