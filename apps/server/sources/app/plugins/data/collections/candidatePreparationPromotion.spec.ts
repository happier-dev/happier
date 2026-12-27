import { describe, expect, it, vi } from "vitest";

import type { Tx } from "@/storage/inTx";

import { applyCandidatePromotionRowUpdatesSetwiseInTx } from "./candidatePreparationPromotion";

describe("candidate preparation promotion row adapter", () => {
    it("applies the exact SQLite candidate through one statement", async () => {
        const executeRawUnsafe = vi.fn(async () => 2);
        const tx = { $executeRawUnsafe: executeRawUnsafe } as unknown as Pick<Tx, "$executeRawUnsafe">;

        await expect(applyCandidatePromotionRowUpdatesSetwiseInTx({
            tx,
            provider: "sqlite",
            accountId: "account-1",
            source: {
                contractId: "source-contract",
                schemaVersion: 1,
                contractDigest: "source-digest",
            },
            target: {
                contractId: "target-contract",
                schemaVersion: 2,
                contractDigest: "target-digest",
            },
            candidateIdentity: "candidate",
            rowCount: 2,
            sqlitePromotionTime: 1798387200000n,
        })).resolves.toBe(true);

        expect(executeRawUnsafe).toHaveBeenCalledTimes(1);
        expect(executeRawUnsafe).toHaveBeenCalledWith(
            expect.stringContaining('FROM "PluginCollectionCandidatePreparationStage"'),
            1798387200000n,
            "account-1",
            "candidate",
            "target-contract",
            2,
            "target-digest",
            "source-contract",
            1,
            "source-digest",
        );
    });

    it("reports a partial exact-CAS batch instead of accepting a subset promotion", async () => {
        const executeRawUnsafe = vi.fn(async () => 1);
        const tx = { $executeRawUnsafe: executeRawUnsafe } as unknown as Pick<Tx, "$executeRawUnsafe">;

        await expect(applyCandidatePromotionRowUpdatesSetwiseInTx({
            tx,
            provider: "sqlite",
            accountId: "account-1",
            source: {
                contractId: "source-contract",
                schemaVersion: 1,
                contractDigest: "source-digest",
            },
            target: {
                contractId: "target-contract",
                schemaVersion: 2,
                contractDigest: "target-digest",
            },
            candidateIdentity: "candidate",
            rowCount: 2,
        })).resolves.toBe(false);
    });
});
