import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import * as privateFiles from "@/storage/blob/files";
import * as inTxModule from "@/storage/inTx";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { acceptArtifactBodyRevision } from "./artifactRevisionService";
import { createArtifact, deleteArtifact } from "./artifactWriteService";

describe("Artifact delete blob cleanup (W4-LOCAL-3, real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-artifact-delete-cleanup-",
            initEncrypt: true,
            initFiles: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none" },
        });
    }, 180_000);

    beforeEach(() => {
        harness.resetEnv();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("deletes B=20 blobs in one bounded-parallel storage wave and 2 DB transactions (not 22)", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "20 blobs" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "content" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created.ok).toBe(true);

        const blobCount = 20;
        const payload = new Uint8Array([1, 2, 3, 4]);
        for (let i = 0; i < blobCount; i += 1) {
            const blobId = randomUUID();
            const storageKey = `private/artifacts/${artifactId}/${blobId}`;
            await privateFiles.writePrivateFile(storageKey, payload);
            await db.artifactBlob.create({
                data: {
                    id: blobId,
                    artifactId,
                    storageKey,
                    storedSizeBytes: BigInt(payload.length),
                    encryptionMode: "plain",
                },
            });
        }

        const txSpy = vi.spyOn(inTxModule, "inTx");
        const realDelete = privateFiles.deletePrivateFile;
        let inFlight = 0;
        let peak = 0;
        const deleteSpy = vi.spyOn(privateFiles, "deletePrivateFile").mockImplementation(async (key: string) => {
            peak = Math.max(peak, ++inFlight);
            await new Promise(resolve => setTimeout(resolve, 2));
            try {
                await realDelete(key);
            } finally {
                inFlight -= 1;
            }
        });

        const result = await deleteArtifact({ actorUserId: owner.id, artifactId });
        expect(result.ok).toBe(true);
        expect(txSpy).toHaveBeenCalledTimes(2);
        expect(deleteSpy).toHaveBeenCalledTimes(blobCount);
        expect(peak).toBeGreaterThan(1);
        expect(peak).toBeLessThanOrEqual(8);
        expect(await db.artifact.findUnique({ where: { id: artifactId } })).toBeNull();
        expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(0);
    });

    it("removes succeeded blob rows and retains the retired artifact on partial storage delete failure", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "partial fail" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "content" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created.ok).toBe(true);

        expect(await acceptArtifactBodyRevision({ actorAccountId: owner.id, artifactId, bodyVersion: 1 }))
            .toMatchObject({ ok: true });
        expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(1);

        const payload = new Uint8Array([9, 8, 7]);
        const keys: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const blobId = randomUUID();
            const storageKey = `private/artifacts/${artifactId}/blob-${i}-${blobId}`;
            keys.push(storageKey);
            await privateFiles.writePrivateFile(storageKey, payload);
            await db.artifactBlob.create({
                data: {
                    id: blobId,
                    artifactId,
                    storageKey,
                    storedSizeBytes: BigInt(payload.length),
                    encryptionMode: "plain",
                },
            });
        }

        const failingKey = keys[2]!;
        const txSpy = vi.spyOn(inTxModule, "inTx");
        const realDelete = privateFiles.deletePrivateFile;
        vi.spyOn(privateFiles, "deletePrivateFile").mockImplementation(async (key: string) => {
            if (key === failingKey) throw new Error("Storage unavailable");
            await realDelete(key);
        });

        const result = await deleteArtifact({ actorUserId: owner.id, artifactId });
        expect(result).toEqual({ ok: false, error: "internal", retired: true });
        expect(txSpy).toHaveBeenCalledTimes(2);

        const remainingBlobs = await db.artifactBlob.findMany({ where: { artifactId } });
        expect(remainingBlobs).toHaveLength(1);
        expect(remainingBlobs[0]?.storageKey).toBe(failingKey);
        const retiredArtifact = await db.artifact.findUnique({ where: { id: artifactId } });
        expect(retiredArtifact?.deletedAt).toBeInstanceOf(Date);
        expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
    });
});
