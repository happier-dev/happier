import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "./claimableMaterializations";

function makeValidManifest(pluginId: string, version: string) {
    return PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version,
        displayName: `Plugin ${pluginId}`,
        engines: { happier: ">=0.3.0" },
        runtime: { apiVersion: 1 },
        contributes: {},
    });
}

describe("Plugin materialization batch reads", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-claimableMaterializations-", initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it("returns all current exact machine and plugin pairs from a large batch", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const serverIdentityId = `srv_batch_${randomUUID().slice(0, 8)}`;
        const count = 500;
        const digest = `sha256:${"a".repeat(64)}`;
        const pluginId = "com.example.batch.claimable";
        const otherPluginId = "com.example.batch.excluded";
        const version = "1.0.0";
        const manifest = makeValidManifest(pluginId, version);
        const otherManifest = makeValidManifest(otherPluginId, version);

        await db.accountPluginRelease.createMany({
            data: [
                {
                    accountId: account.id,
                    pluginId,
                    version,
                    archiveDigestSha256: digest,
                    normalizedManifest: manifest,
                    collectionContracts: [],
                    uiSlots: [],
                },
                {
                    accountId: account.id,
                    pluginId: otherPluginId,
                    version,
                    archiveDigestSha256: digest,
                    normalizedManifest: otherManifest,
                    collectionContracts: [],
                    uiSlots: [],
                },
            ],
        });

        const machineRows = Array.from({ length: count + 1 }, (_, i) => ({
            id: `batch-mach-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            installationId: `inst-${String(i).padStart(4, "0")}`,
            metadata: "{}",
            pluginMaterializationRevision: 1n,
        }));
        await db.machine.createMany({ data: machineRows });

        const now = new Date();
        const matRows = [
            ...machineRows.slice(0, count).map((m, i) => ({
                accountId: account.id,
                serverIdentityId,
                machineId: m.id,
                materializationId: `mat-${i}`,
                pluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            })),
            // Extra materialization for an unrequested plugin on machine 0: must NOT leak when pluginId is scoped.
            {
                accountId: account.id,
                serverIdentityId,
                machineId: machineRows[0]!.id,
                materializationId: "mat-excluded",
                pluginId: otherPluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            },
            // Materialization on machine[count], which we will request with a stale installationId.
            {
                accountId: account.id,
                serverIdentityId,
                machineId: machineRows[count]!.id,
                materializationId: "mat-stale-inst",
                pluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            },
        ];
        await db.pluginMachineMaterialization.createMany({ data: matRows });

        const targets = [
            ...machineRows.slice(0, count).map((m) => ({
                machineId: m.id,
                machineInstallationId: m.installationId,
                pluginId,
            })),
            {
                machineId: machineRows[count]!.id,
                machineInstallationId: "inst-stale-mismatch",
                pluginId,
            },
        ];

        const result = await inReadSnapshot(tx => resolveCurrentClaimablePluginMachineMaterializationsTx({
            tx, accountId: account.id, serverIdentityId, targets,
        }));

        expect(result).toHaveLength(count);
        expect(result.every(row => row.pluginId === pluginId)).toBe(true);
        expect(new Set(result.map(row => row.machineId))).toEqual(new Set(machineRows.slice(0, count).map(row => row.id)));
    });
});
