import { randomUUID } from "node:crypto";
import type { Socket } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";

import { eventRouter } from "@/app/events/connectionEventRouter";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedFakeSocket, getSocketHandler } from "../testkit/socketHarness";
import { artifactUpdateHandler } from "./artifactUpdateHandler";

const header = (title: string) => encodePlainArtifactStoredContent({ title });
const body = encodePlainArtifactStoredContent({ body: "plain document" });

function openSocket(account: { id: string; tokenEpoch: number }) {
    // Replace the Socket.IO connection only. Admission, storage and publication use their real owners.
    const transport = createAuthenticatedFakeSocket({
        data: { userId: account.id, authTokenKind: "account", tokenEpoch: account.tokenEpoch },
    });
    artifactUpdateHandler(account.id, transport as unknown as Socket);
    return async (op: string, payload: unknown) => {
        const callback = vi.fn();
        await getSocketHandler(transport, op)(payload, callback);
        expect(callback).toHaveBeenCalledOnce();
        return callback.mock.calls[0]?.[0];
    };
}

async function seedMarkedArtifact(accountId: string) {
    return await db.artifact.create({ data: {
        id: randomUUID(), accountId,
        header: Buffer.from(header("original"), "base64"),
        headerVersion: 1,
        body: Buffer.from(body, "base64"),
        bodyVersion: 1,
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
    } });
}

describe("artifactUpdateHandler (AccountChange integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-artifact-socket-changes-",
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none" },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountPluginUiArtifact.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => { await harness?.close(); });

    it("reads a plaintext-marked Artifact on a socket without a component-version declaration", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifact = await seedMarkedArtifact(account.id);
        const emit = openSocket(account);
        await expect(emit("artifact-read", { artifactId: artifact.id })).resolves.toMatchObject({
            result: "success",
            artifact: { id: artifact.id, header: header("original"), body },
        });
    });

    it.each(["artifact-read", "artifact-delete"])("refuses %s when persisted plaintext disagrees with E2EE Account mode", async op => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const artifact = await seedMarkedArtifact(account.id);
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        const emit = openSocket(account);
        await expect(emit(op, { artifactId: artifact.id })).resolves.toEqual({
            result: "error", message: "Internal error",
        });
        expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toMatchObject({
            id: artifact.id, deletedAt: null, headerVersion: 1, bodyVersion: 1,
        });
        expect(await db.accountChange.count({ where: { accountId: account.id, entityId: artifact.id } })).toBe(0);
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it("publishes the canonical AccountChange cursor for each legacy socket write", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const emit = openSocket(account);
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        const artifactId = randomUUID();
        async function expectPublished(type: string, affected: Record<string, unknown> = {}) {
            const row = await db.accountChange.findFirstOrThrow({
                where: { accountId: account.id, kind: "artifact", entityId: artifactId },
            });
            expect(emitUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({ seq: row.cursor, body: expect.objectContaining({
                    t: type, artifactId, ...affected,
                }) }),
            }));
            return row.cursor;
        }

        const headerV1 = header("first");
        await expect(emit("artifact-create", {
            id: artifactId, header: headerV1, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        })).resolves.toMatchObject({ result: "success", artifact: { id: artifactId, headerVersion: 1, bodyVersion: 1 } });
        const createCursor = await expectPublished("new-artifact");

        const headerV2 = header("second");
        const bodyV2 = encodePlainArtifactStoredContent({ body: "changed document" });
        await expect(emit("artifact-update", {
            artifactId, header: { data: headerV2, expectedVersion: 1 }, body: { data: bodyV2, expectedVersion: 1 },
        })).resolves.toMatchObject({ result: "success", header: { version: 2, data: headerV2 }, body: { version: 2, data: bodyV2 } });
        const updateCursor = await expectPublished("update-artifact", {
            header: { version: 2, value: headerV2 }, body: { version: 2, value: bodyV2 },
        });
        expect(updateCursor).toBeGreaterThan(createCursor);

        const headerV3 = header("renamed");
        await expect(emit("artifact-update", {
            artifactId, header: { data: headerV3, expectedVersion: 2 },
        })).resolves.toEqual({ result: "success", header: { version: 3, data: headerV3 } });
        const renameCursor = await expectPublished("update-artifact", { header: { version: 3, value: headerV3 } });
        expect(renameCursor).toBeGreaterThan(updateCursor);

        await expect(emit("artifact-delete", { artifactId })).resolves.toEqual({ result: "success" });
        expect(await expectPublished("delete-artifact")).toBeGreaterThan(renameCursor);
    });

    it("withholds classified plugin UI and package-asset archives from the generic socket read", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ui = await seedMarkedArtifact(account.id);
        const assets = await seedMarkedArtifact(account.id);
        const release = await db.accountPluginRelease.create({ data: {
            accountId: account.id, pluginId: "fixture.plugin", version: "1.0.0",
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: {}, collectionContracts: [], uiSlots: [], packageAssetArtifactId: assets.id,
        } });
        await db.accountPluginUiArtifact.create({ data: {
            releaseId: release.id, contributionId: "main", tier: "hostedWeb", platform: "web",
            artifactId: ui.id, artifactDigest: `sha256:${"b".repeat(64)}`, compatibility: {},
        } });
        const emit = openSocket(account);
        for (const artifactId of [ui.id, assets.id]) {
            await expect(emit("artifact-read", { artifactId })).resolves.toEqual({
                result: "error", message: "Artifact not found",
            });
        }
    });
});
