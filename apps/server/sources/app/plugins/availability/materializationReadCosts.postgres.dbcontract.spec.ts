import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createPluginAvailabilityOperations } from "./operations";

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== "postgres")("Availability materialization read costs", () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run with a disposable PostgreSQL DB-contract database");
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await shutdownDbClient(); });

    it("binds the admitted Account once per fleet read and transfers only named plugin rows", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineIds = Array.from({ length: 328 }, () => randomUUID());
        const serverIdentityId = "srv_availability_read_costs";
        const observedAt = new Date();
        const pluginId = (row: number) => `com.acme.plugin-${String(row).padStart(3, "0")}`;
        const queryClient = await createDbMaintenanceClient("postgres", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: Prisma.QueryEvent[] = [];
        onDbClientQuery(queryClient, event => {
            if (/^\s*SELECT\b.*\bFROM\s+"public"\."PluginMachineMaterialization"/is.test(event.query)) statements.push(event);
        });
        const transaction = db.$transaction;
        try {
            await db.machine.createMany({ data: machineIds.map(id => ({
                id, accountId: account.id, metadata: "{}", installationId: id, pluginMaterializationRevision: 1n,
            })) });
            for (let first = 0; first < 28_741; first += 1_000) {
                await db.pluginMachineMaterialization.createMany({
                    data: Array.from({ length: Math.min(1_000, 28_741 - first) }, (_, index) => {
                        const ordinal = first + index;
                        const plugin = pluginId(Math.floor(ordinal / machineIds.length));
                        return {
                            accountId: account.id, machineId: machineIds[ordinal % machineIds.length]!,
                            serverIdentityId, materializationId: plugin, pluginId: plugin, version: "1.0.0",
                            sourceClass: "bundledFirstParty", portableRelease: false, enabled: true, trustState: "trusted",
                            observedAt, uiArtifacts: [{ artifactId: plugin, hostUiApiRange: "^1.0.0", fixturePayload: "fixture".repeat(36) }],
                        };
                    }),
                });
            }
            await queryClient.$connect();
            db.$transaction = new Proxy(transaction, { apply(_target, _receiver, args: unknown[]) {
                return Reflect.apply(queryClient.$transaction, queryClient, args);
            } });
            const operations = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => serverIdentityId });
            const accountBindings: number[] = [];
            for (const [input, expected] of [
                [{}, 28_741],
                [{ pluginIds: [pluginId(0)] }, 328],
            ] as const) {
                statements.length = 0;
                const result = await operations.readMaterializations({ accountId: account.id, input });
                expect(result.inventoryComplete).toBe(true);
                expect(result.snapshots).toHaveLength(machineIds.length);
                expect(result.snapshots.reduce((count, row) => count + row.materializations.length, 0)).toBe(expected);
                expect(statements).toHaveLength(1);
                const event = statements[0]!;
                accountBindings.push(JSON.parse(event.params).filter((value: unknown) => value === account.id).length);
            }
            expect(accountBindings).toEqual([1, 1]);
        } finally {
            db.$transaction = transaction;
            await queryClient.$disconnect();
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    }, 120_000);
});
