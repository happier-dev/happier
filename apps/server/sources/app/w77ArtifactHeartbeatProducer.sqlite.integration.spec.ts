import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol/storage/artifactStoredContent";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { updateArtifactTx } from "@/app/artifacts/artifactWriteService";
import { retainArtifactBodyRevisionInTx } from "@/app/artifacts/artifactStorageService";
import { createSessionPublisherPresence, expireSessionPublisherCandidates } from "@/app/presence/sessionPublisherPresence";
import { recordMachineAlive, recordMachineAliveInTx } from "@/app/presence/presenceRecorder";
import { stopLocalMachinePresenceTimeout } from "@/app/presence/timeout";
import { fenceExactCurrentPublisherAuthorityInTx } from "@/app/session/pending/hasExactCurrentPublisherAuthorityInTx";
import { updateSessionMetadataEnvelopeTupleInTx } from "@/app/session/sessionWriteService";
import { settleCloudGrowthOccurrenceUsageInTx } from "@/app/automations/automationCloudGrowthUsage";

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

function extractSetClause(sql: string): string {
    const match = sql.match(/\bSET\b([\s\S]*?)\bWHERE\b/i);
    return match ? match[1]! : "";
}

describe("W77-ARTIFACT-HEARTBEAT-PRODUCER-P1: ArtifactRevision & heartbeat/tick producer cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w77-producer-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none",
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        vi.restoreAllMocks();
        await stopLocalMachinePresenceTimeout();
        await harness?.resetDbTables([
            () => db.hostedUsageBucket.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.artifactRevision.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await stopLocalMachinePresenceTimeout();
        if (harness) await harness.close();
    });

    it("1. enforces expectedBodyVersion CAS on header-only HTTP Artifact updates without writing a redundant ArtifactRevision row", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const plainBytes = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
        const initialBodyEncoded = encodePlainArtifactStoredContent({ body: "B".repeat(32 * 1024) });
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: deriveArtifactStoredKindV1({ kind: "markdown" }),
                header: plainBytes({ title: "Initial Title", kind: "markdown" }),
                body: new Uint8Array(Buffer.from(initialBodyEncoded, "base64")),
                dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")),
                headerVersion: 1,
                bodyVersion: 1,
            },
        });

        const decodePlain = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));

        // Header-only metadata update carrying full (headerVersion, bodyVersion) CAS without resending body.
        observedStatements.length = 0;
        const metaOnlyRes = await inTx((tx) => updateArtifactTx(tx, {
            actorUserId: owner.id,
            artifactId: artifact.id,
            header: { bytes: decodePlain({ title: "Renamed Title", kind: "markdown" }), expectedVersion: 1 },
            expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            authentication: createPresentUserSessionAccessAuthentication(),
        }));
        expect(metaOnlyRes.ok).toBe(true);
        if (metaOnlyRes.ok) {
            expect(metaOnlyRes.header?.version).toBe(2);
            expect(metaOnlyRes.body).toBeUndefined();
        }
        expect(await db.artifactRevision.count({ where: { artifactId: artifact.id } })).toBe(0);
        expect(observedStatements.filter((sql) => /INSERT\s+INTO[\s\S]*?["`]ArtifactRevision["`]/i.test(sql))).toHaveLength(0);
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id }, select: { headerVersion: true, bodyVersion: true } }))
            .toEqual({ headerVersion: 2, bodyVersion: 1 });

        // Genuine body update DOES record a body revision and advances bodyVersion 1 -> 2.
        const bodyRes = await inTx((tx) => updateArtifactTx(tx, {
            actorUserId: owner.id,
            artifactId: artifact.id,
            body: { bytes: decodePlain({ body: "Updated Body v2" }), expectedVersion: 1 },
            authentication: createPresentUserSessionAccessAuthentication(),
        }));
        expect(bodyRes.ok).toBe(true);
        if (bodyRes.ok) {
            expect(bodyRes.body?.version).toBe(2);
        }
        expect(await db.artifactRevision.count({ where: { artifactId: artifact.id } })).toBe(1);

        // Stale expectedRevision.bodyVersion on a header-only update fails with version-mismatch and writes 0 revisions.
        const staleMetaRes = await inTx((tx) => updateArtifactTx(tx, {
            actorUserId: owner.id,
            artifactId: artifact.id,
            header: { bytes: decodePlain({ title: "Stale Rename", kind: "markdown" }), expectedVersion: 2 },
            expectedRevision: { headerVersion: 2, bodyVersion: 1 },
            authentication: createPresentUserSessionAccessAuthentication(),
        }));
        expect(staleMetaRes).toMatchObject({
            ok: false,
            error: "version-mismatch",
            current: {
                headerVersion: 2,
                bodyVersion: 2,
            },
        });
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifact.id }, select: { headerVersion: true, bodyVersion: true } }))
            .toEqual({ headerVersion: 2, bodyVersion: 2 });
    });

    it("2. skips no-op DELETE FROM ArtifactRevision in retainArtifactBodyRevisionInTx when total revisions are within retention count", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const plainBytes = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
        const bodyBytes = plainBytes({ body: "rev-body" });
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: deriveArtifactStoredKindV1({ kind: "markdown" }),
                header: plainBytes({ title: "Doc", kind: "markdown" }),
                body: bodyBytes,
                dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")),
                headerVersion: 1,
                bodyVersion: 2,
            },
        });

        observedStatements.length = 0;
        await inTx((tx) => retainArtifactBodyRevisionInTx(tx, {
            artifactId: artifact.id,
            bodyVersion: 1,
            body: bodyBytes,
            createdAt: new Date(),
            pinnedBodyVersions: [],
        }));

        const revDeletes = observedStatements.filter((sql) =>
            /DELETE\s+FROM[\s\S]*?["`]ArtifactRevision["`]/i.test(sql),
        );
        expect(revDeletes).toHaveLength(0);
        expect(await db.artifactRevision.count({ where: { artifactId: artifact.id } })).toBe(1);
    });

    it("3. executes active->active Session touchPublisher heartbeat as 1 atomic UPDATE without SELECTs or rewriting active/updatedAt", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: `mach-${randomUUID()}`, accountId: owner.id, metadata: "{}" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `tag-${randomUUID()}`, metadata: "{}", encryptionMode: "plain", active: false },
        });
        const binding = { accountId: owner.id, machineId: machine.id, sessionId: session.id };
        await db.accessKey.create({ data: { ...binding, data: "opaque" } });

        let clockMs = Date.now();
        const presence = createSessionPublisherPresence({ now: () => new Date(clockMs) });
        const socket = {};
        const reg = await presence.registerPublisher({
            socket,
            binding,
            completeActivitySnapshot: { state: "active", activeCount: 1 },
        });
        expect(reg.status).toBe("registered");
        if (reg.status !== "registered") throw new Error("expected registered");

        const contentAt = new Date("2025-01-01T00:00:00.000Z");
        await db.session.update({ where: { id: session.id }, data: { updatedAt: contentAt } });
        const accountBefore = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } });

        observedStatements.length = 0;
        let fence = reg.committedFence;
        for (let i = 0; i < 5; i += 1) {
            clockMs = fence.getTime() + 60_000;
            const touched = await presence.touchPublisher({ socket });
            expect(touched.status).toBe("touched");
            if (touched.status !== "touched") throw new Error("expected touched");
            expect(touched.recipientCursors).toHaveLength(0);
            expect(touched.committedFence.getTime()).toBeGreaterThan(fence.getTime());
            fence = touched.committedFence;
        }

        const sessionSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM[\s\S]*?["`]Session["`]/i.test(sql),
        );
        const sessionUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Session["`]/i.test(sql),
        );
        expect(sessionSelects).toHaveLength(0);
        expect(sessionUpdates).toHaveLength(5);
        for (const sql of sessionUpdates) {
            const setClause = extractSetClause(sql);
            expect(setClause).not.toMatch(/\bactive\b/i);
            expect(setClause).not.toMatch(/\bupdatedAt\b/i);
        }

        const afterRow = await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { active: true, updatedAt: true, lastActiveAt: true, publisherGenerationLastActiveAt: true },
        });
        expect(afterRow.active).toBe(true);
        expect(afterRow.updatedAt.getTime()).toBe(contentAt.getTime());
        expect(afterRow.lastActiveAt.getTime()).toBe(fence.getTime());
        expect(afterRow.publisherGenerationLastActiveAt?.getTime()).toBe(fence.getTime());
        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual(accountBefore);

        // Verify offline->online recovery still works through the locked slow path.
        const [expired] = await expireSessionPublisherCandidates({ candidates: [{ sessionId: session.id, observedFence: fence }] });
        expect(expired?.status).toBe("expired");
        clockMs = fence.getTime() + 60_000;
        const recovered = await presence.touchPublisher({ socket });
        expect(recovered.status).toBe("touched");
        if (recovered.status !== "touched") throw new Error("expected recovery");
        expect(recovered.recipientCursors).toHaveLength(1);
    });

    it("4. omits unchanged active column on continuing Machine heartbeat and skips same-timestamp no-op UPDATE in recordMachineAliveInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const installationId = `inst-${randomUUID()}`;
        const t0 = Date.now();
        const machine = await db.machine.create({
            data: {
                id: `mach-${randomUUID()}`,
                accountId: owner.id,
                installationId,
                metadata: "{}",
                active: true,
                lastActiveAt: new Date(t0),
            },
        });

        observedStatements.length = 0;
        const continuing = await recordMachineAlive(
            { accountId: owner.id, machineId: machine.id, timestamp: t0 + 1_000 },
            async (_, row) => ({ recipientAccountIds: [owner.id], wasOffline: !row.active, lastActiveAt: row.lastActiveAt }),
            { installationId },
        );
        expect(continuing).not.toBeNull();
        const machUpdates = observedStatements.filter((sql) => /UPDATE\b[\s\S]*?["`]Machine["`]/i.test(sql));
        expect(machUpdates).toHaveLength(1);
        expect(extractSetClause(machUpdates[0]!)).not.toMatch(/\bactive\b/i);

        // Same-timestamp continuing observation in recordMachineAliveInTx with no managedActivity change must write 0 UPDATEs.
        observedStatements.length = 0;
        const sameTs = await inTx((tx) => recordMachineAliveInTx(
            tx,
            { accountId: owner.id, machineId: machine.id, timestamp: t0 + 1_000 },
            async (_, row) => ({ recipientAccountIds: [], wasOffline: !row.active, lastActiveAt: row.lastActiveAt }),
        ));
        expect(sameTs).not.toBeNull();
        expect(observedStatements.filter((sql) => /UPDATE\b[\s\S]*?["`]Machine["`]/i.test(sql))).toHaveLength(0);
    });

    it("5. eliminates pure no-op UPDATE Session in fenceExactCurrentPublisherAuthorityInTx on SQLite write transactions", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: `mach-${randomUUID()}`, accountId: owner.id, metadata: "{}" } });
        const fence = new Date();
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `tag-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
                active: true,
                lastActiveAt: fence,
                publisherGeneration: 1n,
                publisherGenerationLastActiveAt: fence,
            },
        });

        observedStatements.length = 0;
        for (let i = 0; i < 5; i += 1) {
            const ok = await inTx((tx) => fenceExactCurrentPublisherAuthorityInTx(
                tx,
                { accountId: owner.id, machineId: machine.id, sessionId: session.id, committedFence: fence, publisherGeneration: 1n },
                owner.id,
                session.id,
                { admittedWork: true },
            ));
            expect(ok).toBe(true);
        }

        const sessionUpdates = observedStatements.filter((sql) => /UPDATE\b[\s\S]*?["`]Session["`]/i.test(sql));
        expect(sessionUpdates).toHaveLength(0);

        // Superseded generation still returns false.
        const stale = await inTx((tx) => fenceExactCurrentPublisherAuthorityInTx(
            tx,
            { accountId: owner.id, machineId: machine.id, sessionId: session.id, committedFence: fence, publisherGeneration: 2n },
            owner.id,
            session.id,
            { admittedWork: true },
        ));
        expect(stale).toBe(false);
    });

    it("6. omits unchanged ownerMetadata, agentState, displayProjectionV1, and metadataLayoutVersion in layout-1 Session tuple UPDATE", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const ownerEnvelope = createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
        const ownerMetadataRaw = JSON.stringify(ownerEnvelope);
        const sharedV1 = JSON.stringify(projectSessionSharedMetadataV1({ metadata: { name: "Session One" } }));
        const sharedV2 = JSON.stringify(projectSessionSharedMetadataV1({ metadata: { name: "Session Renamed" } }));
        const agentStateRaw = JSON.stringify({ requests: {}, pad: "A".repeat(4096) });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `tag-${randomUUID()}`,
                encryptionMode: "plain",
                metadataLayoutVersion: 1,
                metadataVersion: 1,
                metadata: sharedV1,
                ownerMetadata: ownerMetadataRaw,
                agentStateVersion: 1,
                agentState: agentStateRaw,
                displayProjectionV1: null,
            },
        });

        observedStatements.length = 0;
        const result = await inTx((tx) => updateSessionMetadataEnvelopeTupleInTx(tx, {
            mode: "owner",
            actorUserId: owner.id,
            sessionId: session.id,
            metadataLayoutVersion: 1,
            expectedOwnerMetadata: ownerEnvelope,
            ownerMetadata: ownerEnvelope,
            sharedMetadata: { ciphertext: sharedV2, expectedVersion: 1 },
            agentState: { ciphertext: agentStateRaw, expectedVersion: 1 },
        }));
        expect(result.ok).toBe(true);

        const sessionUpdates = observedStatements.filter((sql) => /UPDATE\b[\s\S]*?["`]Session["`]/i.test(sql));
        expect(sessionUpdates).toHaveLength(1);
        const setClause = extractSetClause(sessionUpdates[0]!);
        expect(setClause).not.toMatch(/\bownerMetadata\b/i);
        expect(setClause).not.toMatch(/\bagentState\b/i);
        expect(setClause).not.toMatch(/\bagentStateVersion\b/i);
        expect(setClause).not.toMatch(/\bmetadataLayoutVersion\b/i);
        expect(setClause).not.toMatch(/\bdisplayProjectionV1\b/i);

        const persisted = await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { metadata: true, metadataVersion: true, ownerMetadata: true, agentState: true, agentStateVersion: true },
        });
        expect(persisted).toEqual({
            metadata: sharedV2,
            metadataVersion: 2,
            ownerMetadata: ownerMetadataRaw,
            agentState: agentStateRaw,
            agentStateVersion: 1,
        });
    });

    it("7. narrows AutomationRun UPDATE RETURNING in settleCloudGrowthOccurrenceUsageInTx to omit fat blobs", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({
            data: { accountId: owner.id, name: "Social", enabled: true, templateCiphertext: "{}" },
        });
        await db.hostedUsageBucket.create({
            data: {
                ownerKind: "account",
                ownerId: owner.id,
                period: "2026-12",
                metric: "growth_social_publishes",
                reserved: 1,
                settled: 0,
            },
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId: owner.id, linkedAccountId: owner.id,
                state: "succeeded",
                originKind: "automation",
                causeKind: "conversation",
                triggerId: null,
                legacyManualIdempotencyKey: null,
                occurrenceEvidenceEqualityTag: null,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                causeOccurredAt: new Date(),
                occurrenceKey: `occ-${randomUUID()}`,
                scheduledAt: new Date(),
                dueAt: new Date(),
                cloudJobKind: "social_publish",
                cloudGrowthUsageReservation: { ownerKind: "account", ownerId: owner.id, period: "2026-12" },
                workflowCheckpointEnvelopeBytes: Buffer.alloc(16 * 1024, 1),
                resultEnvelopeBytes: Buffer.alloc(16 * 1024, 2),
                cloudMediaHandoffs: { items: ["x".repeat(8 * 1024)] },
            },
        });

        observedStatements.length = 0;
        await inTx((tx) => settleCloudGrowthOccurrenceUsageInTx(tx, run.id, owner.id, true));

        const runUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]AutomationRun["`]/i.test(sql) && /cloudGrowthUsageReservation/i.test(sql),
        );
        expect(runUpdates).toHaveLength(1);
        const ret = extractReturningClause(runUpdates[0]!);
        expect(ret).not.toMatch(/\bworkflowCheckpointEnvelopeBytes\b/i);
        expect(ret).not.toMatch(/\bresultEnvelopeBytes\b/i);
        expect(ret).not.toMatch(/\bcloudMediaHandoffs\b/i);
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { cloudGrowthUsageReservation: true } })).cloudGrowthUsageReservation).toBeNull();
    });
});
