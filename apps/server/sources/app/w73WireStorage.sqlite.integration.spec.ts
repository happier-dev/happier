import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol/storage/artifactStoredContent";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { moveArtifactToSharedFolderInTx } from "@/app/artifacts/artifactSharedFolderService";
import { initializeDiscussionRoundOutcomeInTx, updateDiscussionRoundOutcomeInTx } from "@/app/discussions/roundOutcome";
import { setDiscussionSettings } from "@/app/discussions/settings";
import {
    cleanupRejectedDiscussionAttachmentUploads,
    discussionAttachmentRejectedUploadReuseKey,
} from "@/app/discussions/attachmentService";
import { storeRunnerActivationPhase } from "@/app/ephemeralRunner/activationProgress";

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

function extractSelectClause(sql: string): string {
    const match = sql.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
    return match ? match[1]! : "";
}

describe("W73-NETWORK-WIRE-STORAGE-P2: Server fat-model DB wire & storage projection cost contracts", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w73-wire-storage-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.ephemeralRunnerActivation.deleteMany(),
            () => db.discussionAttachment.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.artifactGrant.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.artifactSharedFolder.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("omits Artifact multi-KB header/body/dataEncryptionKey Bytes from RETURNING during moveArtifactToSharedFolderInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const folder = await db.artifactSharedFolder.create({
            data: { accountId: owner.id, name: "Docs" },
        });
        const plain = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: deriveArtifactStoredKindV1({ kind: "markdown" }),
                header: plain({ title: "Large Doc", kind: "markdown" }),
                body: plain({ body: "A".repeat(64 * 1024) }),
                dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")),
                headerVersion: 1,
                bodyVersion: 1,
            },
        });

        observedStatements.length = 0;
        const result = await inTx((tx) => moveArtifactToSharedFolderInTx(tx, {
            actorAccountId: owner.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            artifactId: artifact.id,
            folderId: folder.id,
        }));
        expect(result.ok).toBe(true);

        const artifactUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Artifact["`]/i.test(sql) && /sharedFolderId/i.test(sql),
        );
        expect(artifactUpdates.length).toBeGreaterThanOrEqual(1);
        for (const sql of artifactUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bbody\b/i);
            expect(ret).not.toMatch(/\bheader\b/i);
            expect(ret).not.toMatch(/\bdataEncryptionKey\b/i);
            expect(ret).not.toMatch(/\bprovenance\b/i);
        }
    });

    it("omits Discussion Bytes/Json blobs from RETURNING on roundOutcome & settings updates and narrows UploadedFile cleanup SELECT", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                lastMessageAt: new Date(),
                encryptionMode: "plain",
                dataEncryptionKey: new Uint8Array(32).fill(7),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: { v: 1, digest: "d".repeat(64) },
                titleContent: { t: "plain", v: { v: 1, title: "Design review" } },
                            },
        });

        observedStatements.length = 0;
        await inTx((tx) => initializeDiscussionRoundOutcomeInTx(tx, {
            discussionId: discussion.id,
            runId: "run-1",
            pattern: "fresh_opinions",
        }));
        await inTx((tx) => updateDiscussionRoundOutcomeInTx(tx, {
            discussionId: discussion.id,
            runId: "run-1",
            answerCount: 2,
            synthesized: true,
            settled: true,
        }));
        const settingsRes = await setDiscussionSettings({
            actorAccountId: owner.id,
            discussionId: discussion.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            settings: { coordination: { autonomousCheckIn: { afterTurns: 5 } } },
        });
        expect(settingsRes.ok || settingsRes.error === "discussion_not_found").toBe(true);

        const discussionUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Discussion["`]/i.test(sql),
        );
        expect(discussionUpdates.length).toBeGreaterThanOrEqual(2);
        for (const sql of discussionUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bdataEncryptionKey\b/i);
            expect(ret).not.toMatch(/\btitleContent\b/i);
            expect(ret).not.toMatch(/\bcreationEqualityEvidenceV1\b/i);
        }

        // UploadedFile cleanup SELECT projection
        const blobId = randomUUID();
        await db.uploadedFile.create({
            data: {
                accountId: owner.id,
                path: `private/${owner.id}/discussions/${blobId}/u1`,
                reuseKey: discussionAttachmentRejectedUploadReuseKey(blobId),
                storedSizeBytes: BigInt(12345),
                width: 800,
                height: 600,
                thumbhash: "thumb",
            },
        });
        observedStatements.length = 0;
        await cleanupRejectedDiscussionAttachmentUploads(owner.id);
        const uploadedSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM\b[\s\S]*?["`]UploadedFile["`]/i.test(sql),
        );
        expect(uploadedSelects.length).toBeGreaterThanOrEqual(1);
        for (const sql of uploadedSelects) {
            const sel = extractSelectClause(sql);
            expect(sel).not.toMatch(/\bstoredSizeBytes\b/i);
            expect(sel).not.toMatch(/\bthumbhash\b/i);
            expect(sel).not.toMatch(/\bwidth\b/i);
            expect(sel).not.toMatch(/\bheight\b/i);
            expect(sel).not.toMatch(/\bcreatedAt\b/i);
        }
    });

    it("narrows EphemeralRunnerActivation preflight SELECT to exclude unused large JSON blobs", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const activationId = randomUUID();
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                homeServerIdentityId: "home-1",
                creatorAccountId: owner.id,
                sessionId: `sess-${randomUUID()}`,
                machineId: `mach-${randomUUID()}`,
                creatorTokenEpoch: 1,
                draftId: randomUUID(),
                workspacePolicy: "fresh",
                state: "claimed",
                activationSigningPublicKey: "pk",
                authoringCommitment: "commit",
                artifact: { largePayload: "x".repeat(16 * 1024) },
                endpointFactsRecipient: { mode: "plain" },
                endpointFacts: { facts: "y".repeat(16 * 1024) },
                sealedBootstrap: { sealed: "z".repeat(16 * 1024) },
                activationExpiresAt: new Date(Date.now() + 60_000),
            },
        });

        observedStatements.length = 0;
        const res = await storeRunnerActivationPhase({ activationId, update: { invalid: true } });
        expect(res.status).toBe("unavailable");

        const preflightSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM\b[\s\S]*?["`]EphemeralRunnerActivation["`]/i.test(sql),
        );
        expect(preflightSelects.length).toBeGreaterThanOrEqual(1);
        const sel = extractSelectClause(preflightSelects[0]!);
        expect(sel).not.toMatch(/\bartifact\b/i);
        expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
        expect(sel).not.toMatch(/\bendpointFacts\b/i);
        expect(sel).not.toMatch(/\breview\b/i);
        expect(sel).not.toMatch(/\bconsent\b/i);
        expect(sel).not.toMatch(/\breadiness\b/i);
    });
});
