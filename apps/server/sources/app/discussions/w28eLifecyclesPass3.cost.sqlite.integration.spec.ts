import { createHash, randomUUID } from "node:crypto";
import { decodeBase64 } from "privacy-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    createPlainSessionOwnerMetadataEnvelopeV1,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { publishDeploymentTelemetryMachinesInTx } from "@/app/deployments/deploymentPublication";
import { readAdmittedProjectReadinessScopeInTx } from "@/app/deployments/deploymentReadAuthorization";
import { resolveShareAccountSubjectsInTx } from "@/app/teams/shareEligibility";
import { loadFirstClassDiscussionAttentionForAccountsInTx } from "./attentionFacts";
import { createDiscussion, postDiscussionMessage } from "./mutations";
import { setDiscussionReadCursor } from "./readState";
import { previewDiscussionSecondOpinion } from "./secondOpinion";
import { createSecondOpinionSourceFixture } from "./secondOpinionSecurity.testkit";

const authentication = createPresentUserSessionAccessAuthentication();
const plainTitle = (title: string) => ({ t: "plain" as const, v: { v: 1, title } });
const plainBody = (text: string) => ({ t: "plain" as const, v: { v: 1, parts: [{ t: "text" as const, text }] } });

function countTableVerb(
    fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number }>[] | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe("W28-E Pass 3 dialect-neutral lifecycle SQL cost & correctness contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w28e-pass3-sqlcost-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: "1",
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("eliminates duplicate Session/access/eligibility queries and N+1s in session-source second-opinion preview (DISC-08)", async () => {
        const { owner, reader, source, answer } = await createSecondOpinionSourceFixture();
        const reviewers = await Promise.all(
            Array.from({ length: 3 }, () => db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    encryptionMode: "plain",
                    metadata: '{"v":1}',
                    metadataLayoutVersion: 1,
                    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })),
                },
            })),
        );

        // Warm reader pool before telemetry capture.
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: owner.id }, select: { id: true } }));

        const preview = await captureSqlTelemetry(() => previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: {
                    kind: "session",
                    message: { kind: "session", session: { serverId: "home-a", sessionId: source.id }, messageId: answer.id },
                },
                participants: [{ kind: "account", accountId: reader.id }],
                reviewers: [
                    { selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[0]!.id } }, sourceAccess: "read" },
                    { selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[1]!.id } }, sourceAccess: "read" },
                    { selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[2]!.id } }, sourceAccess: "quote_only" },
                ],
            },
        }));

        expect(preview.result).toMatchObject({
            ok: true,
            value: {
                sourceContentReady: true,
                canGrantSource: true,
                missingDiscussionSourceAccountIds: [reader.id],
                discussionDisclosure: { ok: false, reason: "destination_audience_broader" },
                reviewers: [
                    { missingSourceAccountIds: [reader.id], canGrantSource: true, disclosure: { ok: false, reason: "destination_audience_broader" } },
                    { missingSourceAccountIds: [reader.id], canGrantSource: true, disclosure: { ok: false, reason: "destination_audience_broader" } },
                    { missingSourceAccountIds: [reader.id], canGrantSource: true, sourceAccess: "quote_only", disclosure: { ok: false, reason: "destination_audience_broader" } },
                ],
            },
        });
        console.info("W28E_DISC08_SESSION_PREVIEW_SQL", JSON.stringify(preview.summary));

        // Cost contracts (RED before W28-E: was 55 SQL / 31 ORM / 4 N+1 shapes).
        expect(preview.summary?.n1 ?? []).toEqual([]);
        expect(preview.summary?.ormCount ?? 999).toBeLessThanOrEqual(16);
        expect(preview.summary?.sqlCount ?? 999).toBeLessThanOrEqual(28);
        expect(countTableVerb(preview.summary?.sqlFingerprints, "SELECT", "Session")).toBeLessThanOrEqual(6);

        // Security control: public reviewer still fails closed with destination_public.
        await db.publicSessionShare.create({
            data: {
                sessionId: reviewers[0]!.id,
                createdByUserId: owner.id,
                tokenHash: createHash("sha256").update(randomUUID()).digest(),
                keyDerivation: "fragment_v1",
            },
        });

        const publicPreview = await previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: {
                    kind: "session",
                    message: { kind: "session", session: { serverId: "home-a", sessionId: source.id }, messageId: answer.id },
                },
                participants: [{ kind: "account", accountId: reader.id }],
                reviewers: [
                    { selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[0]!.id } } },
                ],
            },
        });
        expect(publicPreview).toMatchObject({
            ok: true,
            value: {
                reviewers: [{ disclosure: { ok: false, reason: "destination_public" } }],
            },
        });
    });

    it("eliminates the O(N) per-reviewer disclosure loop for doc_passage second-opinion preview (R=1 vs R=5)", async () => {
        const { owner, reader } = await createSecondOpinionSourceFixture();
        const artifact = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ kind: "markdown", title: "W28-E Architecture Doc" })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: "Private doc body" })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);

        const reviewers = await Promise.all(
            Array.from({ length: 5 }, () => db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}" },
            })),
        );

        const docSource = {
            kind: "doc_passage" as const,
            doc: {
                ref: { kind: "doc" as const, serverId: "home-a", artifactId: artifact.artifact.id },
                revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion },
            },
        };

        const previewOne = await captureSqlTelemetry(() => previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: docSource,
                participants: [{ kind: "account", accountId: reader.id }],
                reviewers: [{ selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[0]!.id } } }],
            },
        }));
        expect(previewOne.result).toMatchObject({
            ok: true,
            value: {
                sourceContentReady: true,
                canGrantSource: true,
                missingDiscussionSourceAccountIds: [reader.id],
                reviewers: [{ missingSourceAccountIds: [reader.id], canGrantSource: true }],
            },
        });

        const previewFive = await captureSqlTelemetry(() => previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: docSource,
                participants: [{ kind: "account", accountId: reader.id }],
                reviewers: reviewers.map((s) => ({
                    selection: { kind: "session" as const, session: { serverId: "home-a", sessionId: s.id } },
                })),
            },
        }));
        expect(previewFive.result).toMatchObject({
            ok: true,
            value: {
                sourceContentReady: true,
                canGrantSource: true,
                reviewers: expect.arrayContaining([
                    expect.objectContaining({ missingSourceAccountIds: [reader.id], canGrantSource: true }),
                ]),
            },
        });
        console.info("W28E_DOC_PREVIEW_1_SQL", JSON.stringify(previewOne.summary));
        console.info("W28E_DOC_PREVIEW_5_SQL", JSON.stringify(previewFive.summary));

        // Cost contract (RED before W28-E: looped mayInjectResourceContextInTx per reviewer -> +24+ SQL and 10+ Artifact SELECTs).
        expect(countTableVerb(previewFive.summary?.sqlFingerprints, "SELECT", "Artifact")).toBeLessThanOrEqual(2);
        expect((previewFive.summary?.sqlCount ?? 999) - (previewOne.summary?.sqlCount ?? 0)).toBeLessThanOrEqual(2);
        expect(previewFive.summary?.n1 ?? []).toEqual([]);
    });

    it("skips pre-UPDATE SELECT on advancing setDiscussionReadCursor (DISC-10) while preserving no-op and untracked contracts", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await makeShareEligibleForTest(owner.id, [member.id]);

        const created = await createDiscussion({
            actorAccountId: owner.id,
            authentication,
            request: {
                creationLocalId: randomUUID(),
                titleContent: plainTitle("Read cursor diet"),
                participants: [{ kind: "account", accountId: member.id }],
                firstMessage: { localId: randomUUID(), content: plainBody("Hello"), mentionedAccountIds: [] },
            },
        });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;

        for (let i = 0; i < 4; i += 1) {
            const posted = await postDiscussionMessage({
                actorAccountId: member.id,
                authentication,
                discussionId,
                request: { localId: randomUUID(), content: plainBody(`Msg ${i}`), mentionedAccountIds: [] },
            });
            if (!posted.ok) throw new Error(posted.error);
        }

        // Advancing cursor: 1 UPDATE, 0 SELECT DiscussionReadState.
        const advancing = await captureSqlTelemetry(() => setDiscussionReadCursor({
            actorAccountId: owner.id,
            authentication,
            discussionId,
            lastReadSeq: 5,
        }));
        expect(advancing.result).toEqual({ ok: true, value: { discussionId, lastReadSeq: 5, didChange: true } });
        console.info("W28E_DISC10_ADVANCE_SQL", JSON.stringify(advancing.summary));

        // Cost contract (RED before W28-E: ran findUnique SELECT before updateMany).
        expect(countTableVerb(advancing.summary?.sqlFingerprints, "SELECT", "DiscussionReadState")).toBe(0);
        expect(countTableVerb(advancing.summary?.sqlFingerprints, "UPDATE", "DiscussionReadState")).toBe(1);

        // Idempotent repeat (already at 5): returns didChange: false with current cursor.
        const repeated = await setDiscussionReadCursor({
            actorAccountId: owner.id,
            authentication,
            discussionId,
            lastReadSeq: 3,
        });
        expect(repeated).toEqual({ ok: true, value: { discussionId, lastReadSeq: 5, didChange: false } });

        // Zero cursor no-op: returns didChange: false without UPDATE.
        const zeroRead = await captureSqlTelemetry(() => setDiscussionReadCursor({
            actorAccountId: owner.id,
            authentication,
            discussionId,
            lastReadSeq: 0,
        }));
        expect(zeroRead.result).toEqual({ ok: true, value: { discussionId, lastReadSeq: 5, didChange: false } });
        expect(countTableVerb(zeroRead.summary?.sqlFingerprints, "UPDATE", "DiscussionReadState")).toBe(0);

        // Untracked discussion: still returns discussion_not_tracked.
        await db.discussionReadState.deleteMany({ where: { discussionId, accountId: owner.id } });
        const untracked = await setDiscussionReadCursor({
            actorAccountId: owner.id,
            authentication,
            discussionId,
            lastReadSeq: 5,
        });
        expect(untracked).toEqual({ ok: false, error: "discussion_not_tracked" });
    });

    it("skips DiscussionReadState query in loadFirstClassDiscussionAttentionForAccountsInTx when no discussions are readable", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const created = await createDiscussion({
            actorAccountId: owner.id,
            authentication,
            request: {
                creationLocalId: randomUUID(),
                titleContent: plainTitle("Private discussion"),
                firstMessage: { localId: randomUUID(), content: plainBody("Private"), mentionedAccountIds: [] },
            },
        });
        if (!created.ok) throw new Error(created.error);

        const attention = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            loadFirstClassDiscussionAttentionForAccountsInTx(tx, {
                accountIds: [outsider.id],
                discussions: [{ id: created.value.discussion.id, anchorSessionId: null, lastMessageAt: new Date(),
                    messageSeq: created.value.discussion.messageSeq }],
                authentication,
            }),
        ));
        expect(attention.result.get(outsider.id)?.size ?? 0).toBe(0);
        // Cost contract (RED before W28-E: queried DiscussionReadState even when readable set was empty).
        expect(countTableVerb(attention.summary?.sqlFingerprints, "SELECT", "DiscussionReadState")).toBe(0);
    });

    it("batches publishDeploymentTelemetryMachinesInTx into a single Account seq bump for multiple collector machines", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const seqBefore = (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
        const machineIds = [randomUUID(), randomUUID(), randomUUID()];
        const knownAudiences = new Map(machineIds.map((id) => [id, [owner.id] as readonly string[]]));

        const published = await captureSqlTelemetry(() => inTx(async (tx) => {
            await publishDeploymentTelemetryMachinesInTx(tx, machineIds, knownAudiences);
        }));
        const seqAfter = (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
        expect(seqAfter - seqBefore).toBe(3);

        const changes = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: "machine", entityId: { in: machineIds } },
            select: { entityId: true },
        });
        expect(changes.map((c) => c.entityId).sort()).toEqual([...machineIds].sort());

        // Cost contract (RED before W28-E: looped markAccountsChanged per machine -> 3 UPDATE Account statements).
        expect(countTableVerb(published.summary?.sqlFingerprints, "UPDATE", "Account")).toBe(1);
    });

    it("skips secondary relationship/team eligibility scan in resolveShareAccountSubjectsInTx when no candidates are active", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const disabled = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain", status: "disabled" } });
        const missingId = randomUUID();

        const resolved = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            resolveShareAccountSubjectsInTx(tx, {
                actorAccountId: owner.id,
                resourceOwnerAccountId: owner.id,
                subjectAccountIds: [disabled.id, missingId],
                hasExistingGrant: false,
            }),
        ));
        expect(resolved.result).toEqual([
            { ok: false, error: "subject_ineligible" },
            { ok: false, error: "subject_not_found" },
        ]);

        // Cost contract (RED before W28-E: ran 2 SELECT Account queries even with 0 active candidates).
        expect(countTableVerb(resolved.summary?.sqlFingerprints, "SELECT", "Account")).toBe(1);
    });

    it("skips DeploymentTargetLink query in readAdmittedProjectReadinessScopeInTx when no environments match", async () => {
        const result = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            readAdmittedProjectReadinessScopeInTx(tx, {
                actionId: "projects.readiness.read" as never,
                projectId: `missing-project-${randomUUID()}`,
                machineId: `mach-${randomUUID()}`,
                environments: [{ environmentId: `missing-env-${randomUUID()}`, expectedRevision: 1 }],
            }),
        ));
        expect(result.result).toMatchObject({ artifactContents: [] });
        expect(countTableVerb(result.summary?.sqlFingerprints, "SELECT", "DeploymentTargetLink")).toBe(0);
    });
});
