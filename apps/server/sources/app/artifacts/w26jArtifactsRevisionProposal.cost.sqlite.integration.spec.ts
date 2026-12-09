import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema } from "@happier-dev/protocol/discussions/api";
import { createDiscussionMessageRefV1 } from "@happier-dev/protocol/discussions/messageRefs";
import * as inTxModule from "@/storage/inTx";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createArtifact, updateArtifact } from "./artifactWriteService";
import { listArtifactBodyRevisionsInTx, trimArtifactRevisions } from "./artifactRevisionService";
import { createDiscussion, postDiscussionMessage } from "@/app/discussions/mutations";
import { readDocEditProposalInTx } from "@/app/discussions/docEditProposals";

const authentication = createPresentUserSessionAccessAuthentication();
const text = (value: string) => ({ v: 1, parts: [{ t: "text" as const, text: value }] });

async function captureSqlInTx<T>(fn: (tx: inTxModule.Tx) => Promise<T>): Promise<{ value: inTxModule.ResolvedTransactionResult<T>; statements: string[] }> {
    const statements: string[] = [];
    const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
    onDbClientQuery(client, (event) => statements.push(event.query));
    await client.$connect();
    const original = db.$transaction;
    db.$transaction = new Proxy(original, {
        apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        },
    });
    try {
        const value = await inTxModule.inTx(fn);
        return { value, statements };
    } finally {
        db.$transaction = original;
        await client.$disconnect();
    }
}

describe("W26-J Server Artifact Revision & Doc Edit Proposal cost contracts (real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w26j-server-cost-",
            initEncrypt: true,
            initFiles: true,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: "1",
            },
        });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("trims text/doc artifact revisions with 0 orphan blobs in 1 inTx and 0 post-commit inReadSnapshot TXs", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1, kind: "doc", title: "Spec" }));
        const dek = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);

        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header,
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "v1 body" })),
            dataEncryptionKey: dek,
        });
        expect(created.ok).toBe(true);

        for (let version = 1; version <= 3; version += 1) {
            const updated = await updateArtifact({
                actorUserId: owner.id,
                artifactId,
                header: { bytes: header, expectedVersion: version },
                body: {
                    bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: `v${version + 1} body` })),
                    expectedVersion: version,
                },
            });
            expect(updated.ok).toBe(true);
        }

        const inTxSpy = vi.spyOn(inTxModule, "inTx");
        const inReadSnapshotSpy = vi.spyOn(inTxModule, "inReadSnapshot");

        const trimmed = await trimArtifactRevisions({ actorAccountId: owner.id, artifactId });
        expect(trimmed).not.toBeNull();
        expect(trimmed!.freedBytes).toBeGreaterThan(0);
        expect(trimmed!.storageUsage.usedBytes).toBeGreaterThan(0);

        // Old code: 1 inTx + 1 inReadSnapshot (cleanupArtifactOrphanBlobs) + 1 inReadSnapshot (readArtifactStorageUsageInTx) = 3 TXs.
        // Optimized: 1 inTx, 0 post-commit inReadSnapshot TXs when there are no orphan blobs.
        expect(inTxSpy).toHaveBeenCalledTimes(1);
        expect(inReadSnapshotSpy).toHaveBeenCalledTimes(0);
    });

    it("lists artifact body revisions using header-only admission without selecting head Artifact.body", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = randomUUID();
        const header = privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1, kind: "doc", title: "Big Doc" }));
        const dek = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);

        await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header,
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "v1" })),
            dataEncryptionKey: dek,
        });
        await updateArtifact({
            actorUserId: owner.id,
            artifactId,
            header: { bytes: header, expectedVersion: 1 },
            body: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "v2" })), expectedVersion: 1 },
        });

        const { value: listed, statements } = await captureSqlInTx((tx) =>
            listArtifactBodyRevisionsInTx(tx, { actorAccountId: owner.id, artifactId }),
        );
        expect(listed.ok).toBe(true);
        if (!listed.ok) return;
        expect(listed.revisions).toHaveLength(1);

        const artifactHeadBodyReads = statements.filter((sql) =>
            /SELECT[\s\S]*["`]Artifact["`]\.["`]body["`][\s\S]*FROM\s+(?:["`]\w+["`]\.)?["`]Artifact["`]/i.test(sql),
        );
        expect(artifactHeadBodyReads).toHaveLength(0);
    });

    it("reads a reply doc edit proposal without running a duplicate recursive ancestry CTE", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const created = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Proposal Doc", kind: "markdown" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Hello world!" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);

        const doc = {
            ref: { kind: "doc" as const, artifactId: created.artifact.id, serverId: "test-home" },
            revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion },
        };
        const passage = { ...doc, range: { start: 0, end: 5 }, quote: "Hello", prefix: "", suffix: " world!" };
        const disc = await createDiscussion({
            authentication,
            actorAccountId: owner.id,
            request: DiscussionCreateRequestV1Schema.parse({
                creationLocalId: randomUUID(),
                titleContent: { t: "plain", v: { v: 1, title: "Doc thread" } },
                anchor: { kind: "doc", doc },
                firstMessage: {
                    localId: randomUUID(),
                    content: { t: "plain", v: { kind: "doc_passage_comment", passage, content: text("Root comment") } },
                    mentionedAccountIds: [],
                    replyTarget: { kind: "doc_passage", doc },
                },
            }),
        });
        if (!disc.ok) throw new Error(disc.error);

        const midReply = await postDiscussionMessage({
            authentication,
            actorAccountId: owner.id,
            discussionId: disc.value.discussion.id,
            request: DiscussionPostRequestV1Schema.parse({
                localId: randomUUID(),
                content: { t: "plain", v: text("Follow-up note") },
                mentionedAccountIds: [],
                replyTarget: { kind: "message", messageId: disc.value.firstMessage.id },
            }),
        });
        if (!midReply.ok) throw new Error(midReply.error);

        const posted = await postDiscussionMessage({
            authentication,
            actorAccountId: owner.id,
            discussionId: disc.value.discussion.id,
            request: DiscussionPostRequestV1Schema.parse({
                localId: randomUUID(),
                content: {
                    t: "plain",
                    v: {
                        kind: "doc_edit_proposal",
                        proposal: {
                            target: passage,
                            baseRevision: passage.revision,
                            before: passage.quote,
                            after: "Hi",
                            reason: "Clarify",
                        },
                    },
                },
                mentionedAccountIds: [],
                replyTarget: { kind: "message", messageId: midReply.value.message.id },
            }),
        });
        if (!posted.ok) throw new Error(posted.error);

        const proposalRef = createDiscussionMessageRefV1(
            { serverId: "test-home", discussionId: disc.value.discussion.id },
            posted.value.message,
        );

        const { value: read, statements } = await captureSqlInTx((tx) =>
            readDocEditProposalInTx(tx, {
                actorAccountId: owner.id,
                authentication,
                proposalRef,
            }),
        );
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.value.source.ref.artifactId).toBe(created.artifact.id);

        const recursiveAncestryQueries = statements.filter((sql) => /WITH\s+RECURSIVE\s+ancestors/i.test(sql));
        // Old code ran WITH RECURSIVE ancestors twice (once in projectReadableMessagesInTx, again in resolveDiscussionDocTargetInTx).
        expect(recursiveAncestryQueries).toHaveLength(1);
    });
});
