import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from "@happier-dev/protocol/approvals/approvalArtifactKindV1";
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from "@happier-dev/protocol/artifacts/artifactListSelectionV1";
import * as privateFiles from "@/storage/blob/files";
import * as inTxModule from "@/storage/inTx";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { readArtifactStoredSizesInTx } from "./artifactStorageService";
import { createArtifact } from "./artifactWriteService";
import { artifactBlobRejectedUploadPrefix } from "@/storage/privateFiles/accountPrivateFileCustody";
import {
    cleanupArtifactOrphanBlobs,
    cleanupRejectedArtifactBlobUploads,
} from "./artifactBlobService";
import { deleteSessionApprovalConsentsInTx } from "./sessionApprovalConsentWriteAdmission";

function countStatements(statements: readonly string[], verb: "DELETE" | "INSERT", table: string): number {
    const pattern = new RegExp(`^${verb}\\b[\\s\\S]*?["\`]?${table}["\`]?\\b`, "i");
    return statements.filter(query => pattern.test(query)).length;
}

describe("Artifact & Approval Consent Wave 5 performance cost contracts (W5-LOCAL-1, W5-LOCAL-4, real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-artifact-perf-w5-",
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

    it("projects stored sizes for a full Artifact page within the existing SQL budget", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Listed" }));
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Private" }));
        const dataEncryptionKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const admitted = Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, () => randomUUID());
        const unlisted = randomUUID();
        await db.artifact.createMany({
            data: [...admitted, unlisted].map(id => ({
                id, accountId: owner.id, kind: "document", header, body, dataEncryptionKey,
            })),
        });

        const aggregationQueries: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => {
            if (/\bAS\s+"storedSizeBytes"/i.test(event.query)) aggregationQueries.push(event.query);
        });
        try {
            const sizes = await client.$transaction(tx => readArtifactStoredSizesInTx(tx, admitted));
            expect(sizes).toEqual(new Map(admitted.map(id => [id, header.length + body.length])));
            expect(aggregationQueries.length).toBeGreaterThan(0);
            expect(aggregationQueries.length).toBeLessThanOrEqual(2);
        } finally {
            await client.$disconnect();
        }
    });

    it("W5-LOCAL-1: cleans B=20 orphan blobs via inReadSnapshot + 1 bounded-parallel DELETE wave (C<=8) + 1 single inTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "20 orphans" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "content" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created.ok).toBe(true);

        // Keep 1 referenced head blob plus 20 unreferenced orphan blobs.
        const payload = new Uint8Array([1, 2, 3, 4]);
        const headBlobId = randomUUID();
        const headStorageKey = `private/artifacts/${artifactId}/${headBlobId}`;
        await privateFiles.writePrivateFile(headStorageKey, payload);
        await db.artifactBlob.create({
            data: {
                id: headBlobId,
                artifactId,
                storageKey: headStorageKey,
                storedSizeBytes: BigInt(payload.length),
                encryptionMode: "plain",
            },
        });
        await db.artifact.update({ where: { id: artifactId }, data: { currentBlobId: headBlobId } });

        const orphanCount = 20;
        for (let i = 0; i < orphanCount; i += 1) {
            const blobId = randomUUID();
            const storageKey = `private/artifacts/${artifactId}/orphan-${i}-${blobId}`;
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

        const inReadSnapshotSpy = vi.spyOn(inTxModule, "inReadSnapshot");
        const inTxSpy = vi.spyOn(inTxModule, "inTx");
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

        const freedBytes = await cleanupArtifactOrphanBlobs(artifactId);

        expect(freedBytes).toBe(BigInt(orphanCount * payload.length));
        expect(inReadSnapshotSpy).toHaveBeenCalledTimes(1);
        expect(inTxSpy).toHaveBeenCalledTimes(1);
        expect(deleteSpy).toHaveBeenCalledTimes(orphanCount);
        expect(peak).toBeGreaterThan(1);
        expect(peak).toBeLessThanOrEqual(8);

        const remaining = await db.artifactBlob.findMany({ where: { artifactId }, select: { id: true } });
        expect(remaining).toEqual([{ id: headBlobId }]);
    });

    it("W5-LOCAL-1: removes succeeded orphan blob rows in 1 inTx and retains failed blob row on partial storage failure", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "partial orphan fail" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "content" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created.ok).toBe(true);

        const payload = new Uint8Array([9, 8, 7]);
        const keys: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const blobId = randomUUID();
            const storageKey = `private/artifacts/${artifactId}/partial-${i}-${blobId}`;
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
        const inTxSpy = vi.spyOn(inTxModule, "inTx");
        const realDelete = privateFiles.deletePrivateFile;
        vi.spyOn(privateFiles, "deletePrivateFile").mockImplementation(async (key: string) => {
            if (key === failingKey) throw new Error("simulated storage outage");
            await realDelete(key);
        });

        await expect(cleanupArtifactOrphanBlobs(artifactId)).rejects.toThrow("simulated storage outage");
        expect(inTxSpy).toHaveBeenCalledTimes(1);
        const remaining = await db.artifactBlob.findMany({ where: { artifactId }, select: { storageKey: true } });
        expect(remaining).toEqual([{ storageKey: failingKey }]);
    });

    it("W5-LOCAL-1: parallelizes cleanupRejectedArtifactBlobUploads in a bounded wave", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const payload = new Uint8Array([4, 5, 6]);
        const uploadCount = 8;
        for (let i = 0; i < uploadCount; i += 1) {
            const path = `private/artifacts/${artifactId}/rejected-${i}-${randomUUID()}`;
            await privateFiles.writePrivateFile(path, payload);
            await db.uploadedFile.create({
                data: {
                    accountId: owner.id,
                    path,
                    reuseKey: `${artifactBlobRejectedUploadPrefix}${artifactId}`,
                },
            });
        }

        const realDelete = privateFiles.deletePrivateFile;
        let inFlight = 0;
        let peak = 0;
        vi.spyOn(privateFiles, "deletePrivateFile").mockImplementation(async (key: string) => {
            peak = Math.max(peak, ++inFlight);
            await new Promise(resolve => setTimeout(resolve, 2));
            try {
                await realDelete(key);
            } finally {
                inFlight -= 1;
            }
        });

        await cleanupRejectedArtifactBlobUploads(owner.id);
        expect(peak).toBeGreaterThan(1);
        expect(peak).toBeLessThanOrEqual(8);
        expect(await db.uploadedFile.count({
            where: { accountId: owner.id, reuseKey: { startsWith: artifactBlobRejectedUploadPrefix } },
        })).toBe(0);
    });

    it("W5-LOCAL-4: batches C=6 consent artifact deletes and AccountChange publication into 1 DELETE + 1 INSERT", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" },
        });
        const consentKind = `v1:other:${SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1}`;
        const consentIds: string[] = [];
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "consent" }));
        const body = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "{}" }));
        const dek = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);

        const consentCount = 6;
        for (let i = 0; i < consentCount; i += 1) {
            const id = randomUUID();
            consentIds.push(id);
            await db.artifact.create({
                data: {
                    id,
                    accountId: owner.id,
                    approvalSessionId: session.id,
                    kind: consentKind,
                    header,
                    body,
                    dataEncryptionKey: dek,
                },
            });
        }
        const unrelatedId = randomUUID();
        await db.artifact.create({
            data: {
                id: unrelatedId,
                accountId: owner.id,
                kind: "v1:doc",
                header,
                body,
                dataEncryptionKey: dek,
            },
        });

        const statements: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, event => statements.push(event.query));
        await client.$connect();
        const original = db.$transaction;
        db.$transaction = new Proxy(original, {
            apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            },
        });
        try {
            await inTxModule.inTx(tx => deleteSessionApprovalConsentsInTx(tx, { sessionId: session.id }));
        } finally {
            db.$transaction = original;
            await client.$disconnect();
        }

        expect(countStatements(statements, "DELETE", "Artifact")).toBe(1);
        expect(countStatements(statements, "INSERT", "AccountChange")).toBe(1);

        const remainingConsent = await db.artifact.count({ where: { id: { in: consentIds } } });
        expect(remainingConsent).toBe(0);
        expect(await db.artifact.findUnique({ where: { id: unrelatedId }, select: { id: true } })).toEqual({ id: unrelatedId });

        const changes = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: "artifact", entityId: { in: consentIds } },
            select: { entityId: true, cursor: true },
        });
        expect(changes).toHaveLength(consentCount);
        expect(new Set(changes.map(row => row.cursor)).size).toBe(consentCount);
    });
});
