import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { acquireAccountEncryptionTransitionCoordinatorFenceInTx } from "./accountEncryptionTransitionCoordinator";

describe("W36-E Account encryption transition audience SQL cost contract (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w36e-enc-audience-",
            initAuth: false,
        });
    }, 180_000);

    afterEach(async () => {
        await db.taskGrant.deleteMany();
        await db.userKVStore.deleteMany();
        await db.discussionGrant.deleteMany();
        await db.discussion.deleteMany();
        await db.artifactGrant.deleteMany();
        await db.artifact.deleteMany();
        await db.machineGrant.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedResources(count: number) {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const recipients = await Promise.all(
            Array.from({ length: 4 }, (_, i) =>
                db.account.create({
                    data: { publicKey: `pk-rec-${i}-${randomUUID()}`, encryptionMode: "plain" },
                    select: { id: true },
                }),
            ),
        );
        const now = new Date();
        for (let i = 0; i < count; i += 1) {
            const machineId = `m-${i}-${randomUUID().slice(0, 8)}`;
            await db.machine.create({
                data: { id: machineId, accountId: owner.id, metadata: "{}" },
            });
            await db.machineGrant.create({
                data: {
                    machineId,
                    principalKind: "account",
                    accountId: recipients[0]!.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            });

            const artifactId = `a-${i}-${randomUUID().slice(0, 8)}`;
            await db.artifact.create({
                data: {
                    id: artifactId,
                    accountId: owner.id,
                    header: new Uint8Array([1]),
                    body: new Uint8Array([2]),
                    dataEncryptionKey: new Uint8Array([3]),
                },
            });
            await db.artifactGrant.create({
                data: {
                    artifactId,
                    principalKind: "account",
                    accountId: recipients[1]!.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            });

            const discussionId = `d-${i}-${randomUUID().slice(0, 8)}`;
            await db.discussion.create({
                data: {
                    id: discussionId,
                    ownerAccountId: owner.id,
                    encryptionMode: "plain",
                    dataEncryptionKey: new Uint8Array([4]),
                    creationLocalId: `loc-${i}-${randomUUID().slice(0, 8)}`,
                    creationEqualityEvidenceV1: {},
                    titleContent: { t: "plain", v: `Disc ${i}` },
                    lastMessageAt: now,
                },
            });
            await db.discussionGrant.create({
                data: {
                    discussionId,
                    principalKind: "account",
                    accountId: recipients[2]!.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            });

            const task = await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: `todo.item-${i}-${randomUUID().slice(0, 8)}`,
                    value: new TextEncoder().encode(JSON.stringify({ title: `Task ${i}` })),
                },
                select: { id: true },
            });
            await db.taskGrant.create({
                data: {
                    taskId: task.id,
                    principalKind: "account",
                    accountId: recipients[3]!.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            });
        }
        return { ownerId: owner.id, recipientIds: recipients.map((r) => r.id) };
    }

    it("resolves encryption transition coordinator fence audience in O(1) batched SQL queries across N=20 machines, artifacts, discussions, and tasks", async () => {
        const { ownerId, recipientIds } = await seedResources(20);
        const captured = await captureSqlTelemetry(async () =>
            inTx((tx) => acquireAccountEncryptionTransitionCoordinatorFenceInTx(tx, ownerId)),
        );
        expect(captured.result.status).toBe("ready");

        const totalQueries = captured.summary?.sqlCount ?? Number.POSITIVE_INFINITY;
        // On HEAD, 4 separate N+1 loops (called twice: initial capture + post-fence validateAudience)
        // emit >200 SQL statements for N=20. Batched canonical owners stay bounded (< 80 queries).
        expect(totalQueries, `Expected O(1) batched SQL queries, observed ${totalQueries}`).toBeLessThan(80);
    });
});
