import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import * as privateFiles from "@/storage/blob/files";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import * as artifactAccessService from "@/app/artifacts/artifactAccessService";
import { discussionAttachmentRejectedUploadPrefix } from "@/storage/privateFiles/accountPrivateFileCustody";
import {
    admitDiscussionAttachmentsInTx,
    bindDiscussionAttachmentsInTx,
    cleanupRejectedDiscussionAttachmentUploads,
    prepareDiscussionAttachmentWrite,
} from "./attachmentService";
import { applyInitialDiscussionGrantsInTx, validateInitialDiscussionGrantsInTx } from "./accessService";
import { acquireDiscussionMutationAccountsInTx } from "./access";

const authentication = createPresentUserSessionAccessAuthentication();

function countStatements(statements: readonly string[], verb: "SELECT" | "INSERT" | "DELETE", table: string): number {
    const pattern = verb === "SELECT"
        ? new RegExp(`^SELECT\\b[\\s\\S]*\\bFROM\\s+(?:["\`]?main["\`]?\\.)?["\`]?${table}["\`]?\\b`, "i")
        : new RegExp(`^${verb}\\b[\\s\\S]*?["\`]?${table}["\`]?\\b`, "i");
    return statements.filter(query => pattern.test(query)).length;
}

describe("Discussion Wave 5 performance cost contracts (W5-LOCAL-2, W5-LOCAL-5, real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-discussion-perf-w5-",
            initAuth: false,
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

    async function measureTx<T>(fn: () => Promise<T>): Promise<{ result: T; statements: string[] }> {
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
            const result = await fn();
            return { result, statements };
        } finally {
            db.$transaction = original;
            await client.$disconnect();
        }
    }

    it("W5-LOCAL-2: batches A=5 attachment admission and bind writes into 4 queries (20 -> 4)", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const discussion = await db.discussion.create({
            data: {
                id: randomUUID(),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: owner.id,
                encryptionMode: "plain",
                titleContent: new Uint8Array([1, 2, 3]),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                messageSeq: 1,
            },
        });
        const message = await db.discussionMessage.create({
            data: {
                id: randomUUID(),
                discussionId: discussion.id,
                seq: 1,
                localId: randomUUID(),
                requestEqualityEvidenceV1: {},
                authorAccountId: owner.id,
                content: new Uint8Array([1, 2, 3]),
            },
        });

        const attachmentCount = 5;
        const prepared = [];
        for (let i = 0; i < attachmentCount; i += 1) {
            const bytes = new Uint8Array([10 + i, 20 + i, 30 + i]);
            prepared.push(await prepareDiscussionAttachmentWrite({
                accountId: owner.id,
                blobId: randomUUID(),
                content: { t: "plain", v: privacyKit.encodeBase64(bytes) },
            }));
        }

        const request = {
            localId: randomUUID(),
            content: {
                t: "plain" as const,
                v: {
                    v: 1 as const,
                    parts: prepared.map(item => ({
                        t: "image" as const,
                        blobId: item.row.blobId,
                        mimeType: "image/png",
                        sizeBytes: item.sizeBytes,
                        sha256: item.contentSha256,
                    })),
                },
            },
            mentionedAccountIds: [],
            attachments: prepared.map(item => ({
                t: "plain" as const,
                blobId: item.row.blobId,
                content: { t: "plain" as const, v: "" },
            })),
        };
        const plainReferences = prepared.map(item => ({
            blobId: item.row.blobId,
            sizeBytes: item.sizeBytes,
            sha256: item.contentSha256,
        }));

        const { result, statements } = await measureTx(() =>
            inTx(async tx => {
                const admitted = await admitDiscussionAttachmentsInTx(tx, {
                    ownerAccountId: owner.id,
                    mode: "plain",
                    request,
                    plainReferences,
                    prepared,
                });
                if (!admitted) return false;
                await bindDiscussionAttachmentsInTx(tx, message.id, prepared);
                return true;
            }),
        );

        expect(result).toBe(true);
        expect(countStatements(statements, "SELECT", "DiscussionAttachment")).toBe(1);
        expect(countStatements(statements, "SELECT", "UploadedFile")).toBe(1);
        expect(countStatements(statements, "INSERT", "DiscussionAttachment")).toBe(1);
        expect(countStatements(statements, "DELETE", "UploadedFile")).toBe(1);

        expect(await db.discussionAttachment.count({ where: { messageId: message.id } })).toBe(attachmentCount);
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it("W5-LOCAL-2: parallelizes cleanupRejectedDiscussionAttachmentUploads in a bounded wave", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const payload = new Uint8Array([7, 8, 9]);
        const uploadCount = 8;
        for (let i = 0; i < uploadCount; i += 1) {
            const blobId = randomUUID();
            const path = `private/discussions/${blobId}/rejected-${i}`;
            await privateFiles.writePrivateFile(path, payload);
            await db.uploadedFile.create({
                data: {
                    accountId: owner.id,
                    path,
                    reuseKey: `${discussionAttachmentRejectedUploadPrefix}${blobId}`,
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

        await cleanupRejectedDiscussionAttachmentUploads(owner.id);
        expect(peak).toBeGreaterThan(1);
        expect(peak).toBeLessThanOrEqual(8);
        expect(await db.uploadedFile.count({
            where: { accountId: owner.id, reuseKey: { startsWith: discussionAttachmentRejectedUploadPrefix } },
        })).toBe(0);
    });

    it("W5-LOCAL-5: batches P=5 initial participant validations and R=5 E2EE envelope inserts", async () => {
        const ownerKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({
            data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(ownerKeys.publicKey) },
        });
        const participantCount = 5;
        const dataKey = tweetnacl.randomBytes(32);
        const participants: Array<{ id: string; publicKey: Uint8Array }> = [];
        for (let i = 0; i < participantCount; i += 1) {
            const keys = tweetnacl.box.keyPair();
            const account = await db.account.create({
                data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(keys.publicKey) },
            });
            participants.push({ id: account.id, publicKey: keys.publicKey });
        }
        await makeShareEligibleForTest(owner.id, participants.map(p => p.id));

        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'discussion',
            suite: 'legacy',
            dataKey,
            recipientPublicKey: ownerKeys.publicKey,
            randomBytes: tweetnacl.randomBytes,
        });
        const recipientKeyEnvelopes = participants.map(p => ({
            recipientAccountId: p.id,
            encryptedDataKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'discussion',
                suite: 'legacy',
                dataKey,
                recipientPublicKey: p.publicKey,
                randomBytes: tweetnacl.randomBytes,
            })),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(p.publicKey),
        }));

        const discussionId = randomUUID();
        const { result, statements } = await measureTx(() =>
            inTx(async tx => {
                const validated = await validateInitialDiscussionGrantsInTx(tx, {
                    actorAccountId: owner.id,
                    authentication,
                    request: {
                        participants: participants.map(p => ({ kind: "account" as const, accountId: p.id })),
                        dataEncryptionKey: privacyKit.encodeBase64(ownerEnvelope),
                        expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(ownerKeys.publicKey),
                        recipientKeyEnvelopes,
                    },
                });
                if (!validated.ok) return validated;
                await tx.discussion.create({
                    data: {
                        id: discussionId,
                        creationLocalId: randomUUID(),
                        creationEqualityEvidenceV1: {},
                        lastMessageAt: new Date(),
                        ownerAccountId: owner.id,
                        encryptionMode: "e2ee",
                        titleContent: new Uint8Array([1]),
                        dataEncryptionKey: validated.value.dataEncryptionKey,
                    },
                });
                await applyInitialDiscussionGrantsInTx(tx, {
                    actorAccountId: owner.id,
                    discussionId,
                    initial: validated.value,
                });
                return validated;
            }),
        );

        expect(result.ok).toBe(true);
        expect(countStatements(statements, "INSERT", "DiscussionKeyEnvelope")).toBe(1);
        expect(countStatements(statements, "SELECT", "UserRelationship")).toBeLessThanOrEqual(2);
        expect(await db.discussionGrant.count({ where: { discussionId } })).toBe(participantCount);
        expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(participantCount);
    });

    it("W5-LOCAL-5: readDiscussionMutationAudienceInTx uses batched resolveArtifactAudiencesInTx instead of serial resolveArtifactAudienceInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Quoted doc" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Hello doc" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created.ok).toBe(true);

        const doc = {
            ref: { kind: "doc" as const, artifactId, serverId: "home" },
            revision: { headerVersion: 1, bodyVersion: 1 },
        };
        const discussionId = randomUUID();
        await db.discussion.create({
            data: {
                id: discussionId,
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: owner.id,
                encryptionMode: "plain",
                titleContent: new Uint8Array([1]),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                anchorV1: { kind: "doc", doc },
            },
        });

        const singleSpy = vi.spyOn(artifactAccessService, "resolveArtifactAudienceInTx");
        const batchSpy = vi.spyOn(artifactAccessService, "resolveArtifactAudiencesInTx");

        await inTx(tx => acquireDiscussionMutationAccountsInTx(tx, {
            discussionId,
            actorAccountId: owner.id,
            append: { replyTarget: { kind: "doc_passage", doc } },
        }));

        expect(singleSpy).toHaveBeenCalledTimes(0);
        expect(batchSpy).toHaveBeenCalledTimes(2);
    });
});
