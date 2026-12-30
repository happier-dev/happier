import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { readPluginCollectionIndexEntriesByRawOrdinalKey } from "./rawOrdinalIndex";

describe("SQLite collection ordinal range selection", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "collection-ordinal-range-" });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("seeks disjoint binary intervals with open ends in native byte order", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const identity = { pluginId: "example.ordinal-range", collectionId: "items", contractDigest: "A".repeat(43) };
        const contract = await db.pluginCollectionContract.create({ data: {
            ...identity, schemaVersion: 1, normalizedSchema: {}, indexes: [], relations: [], privacyProjection: {},
        } });
        const state = await db.pluginCollectionIndexState.create({ data: {
            ...identity, accountId: account.id, contractId: contract.id, indexId: "by-value", buildState: "ready",
        } });
        const entries = [
            ["ff", [0xff]], ["80", [0x80]], ["7f", [0x7f]], ["0080", [0, 0x80]], ["00", [0]],
        ] as const;
        await db.pluginCollectionIndexEntry.createMany({ data: entries.map(([rowId, key]) => ({
            indexStateId: state.id, rowId, encodedSortKey: Uint8Array.from(key), rowRevision: 1,
        })) });

        const read = (intervals: readonly { lower?: Uint8Array; upper?: Uint8Array }[]) =>
            readPluginCollectionIndexEntriesByRawOrdinalKey({
                tx: db, indexStateId: state.id, bounds: {}, intervals, order: "asc", take: 10,
            });
        const selected = await read([{ upper: Uint8Array.of(0x7f) }, { lower: Uint8Array.of(0x80) }]);
        expect(selected?.map(entry => entry.rowId)).toEqual(["00", "0080", "80", "ff"]);
        expect(await read([])).toEqual([]);
    });
});
