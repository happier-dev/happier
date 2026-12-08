import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createDiscussion, postDiscussionMessage } from "./mutations";
import { getDiscussion, listDiscussions, readDiscussionMessages } from "./queries";
import { readDiscussionAttention } from "./attentionFacts";
import { setDiscussionReadCursor } from "./readState";
import { getDiscussionSettings, setDiscussionSettings } from "./settings";
import { previewDiscussionSecondOpinion } from "./secondOpinion";
import { inviteDiscussionParticipant } from "./accessService";
import { createSecondOpinionSourceFixture } from "./secondOpinionSecurity.testkit";

const authentication = createPresentUserSessionAccessAuthentication();
const plainTitle = (title: string) => ({ t: "plain" as const, v: { v: 1, title } });
const plainBody = (text: string) => ({ t: "plain" as const, v: { v: 1, parts: [{ t: "text" as const, text }] } });

function countTableVerb(
    fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number; callSite: string | null }>[] | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe("Discussions full lifecycle SQL cost breakdown & optimization contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-discussions-lifecycle-sqlcost-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("profiles Discussions list, attention, detail, messages, read-cursor, settings, and post SQL counts and enforces clean-file SQL bounds", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await makeShareEligibleForTest(owner.id, [member.id]);
        const anchorSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}" },
        });

        const discussionIds: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            const created = await createDiscussion({
                actorAccountId: owner.id,
                authentication,
                request: {
                    creationLocalId: randomUUID(),
                    titleContent: plainTitle(`Discussion ${i}`),
                    ...(i < 3 ? { anchor: { kind: "session" as const, sessionId: anchorSession.id } } : {}),
                    participants: [{ kind: "account" as const, accountId: member.id }],
                    firstMessage: { localId: randomUUID(), content: plainBody(`Opening ${i}`), mentionedAccountIds: [] },
                },
            });
            if (!created.ok) throw new Error(created.error);
            discussionIds.push(created.value.discussion.id);
        }
        const targetId = discussionIds[0]!;
        for (let m = 0; m < 10; m += 1) {
            const posted = await postDiscussionMessage({
                actorAccountId: member.id,
                authentication,
                discussionId: targetId,
                request: { localId: randomUUID(), content: plainBody(`Reply ${m}`), mentionedAccountIds: [] },
            });
            if (!posted.ok) throw new Error(posted.error);
        }

        // Warm reader pool before telemetry capture.
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: owner.id }, select: { id: true } }));

        const listAll = await captureSqlTelemetry(() => listDiscussions({ actorAccountId: owner.id, authentication }));
        expect(listAll.result.ok).toBe(true);
        console.info("DISCUSSIONS_LIST_ALL_SQL", JSON.stringify(listAll.summary));

        const listAnchored = await captureSqlTelemetry(() => listDiscussions({
            actorAccountId: owner.id,
            authentication,
            anchorSessionId: anchorSession.id,
        }));
        expect(listAnchored.result.ok).toBe(true);
        console.info("DISCUSSIONS_LIST_ANCHORED_SQL", JSON.stringify(listAnchored.summary));

        const attention = await captureSqlTelemetry(() => readDiscussionAttention({ actorAccountId: owner.id, authentication }));
        expect(attention.result.ok).toBe(true);
        console.info("DISCUSSIONS_ATTENTION_SQL", JSON.stringify(attention.summary));

        const detail = await captureSqlTelemetry(() => getDiscussion({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
        }));
        expect(detail.result.ok).toBe(true);
        console.info("DISCUSSIONS_GET_DETAIL_SQL", JSON.stringify(detail.summary));

        const messages = await captureSqlTelemetry(() => readDiscussionMessages({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
            limit: 50,
        }));
        expect(messages.result.ok).toBe(true);
        console.info("DISCUSSIONS_MESSAGES_SQL", JSON.stringify(messages.summary));

        const setRead = await captureSqlTelemetry(() => setDiscussionReadCursor({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
            lastReadSeq: 5,
        }));
        expect(setRead.result).toMatchObject({ ok: true, value: { didChange: true, lastReadSeq: 5 } });
        console.info("DISCUSSIONS_SET_READ_SQL", JSON.stringify(setRead.summary));

        const getSettings = await captureSqlTelemetry(() => getDiscussionSettings({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
        }));
        expect(getSettings.result.ok).toBe(true);
        console.info("DISCUSSIONS_GET_SETTINGS_SQL", JSON.stringify(getSettings.summary));

        const setSettings = await captureSqlTelemetry(() => setDiscussionSettings({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
            settings: { coordination: { autonomousCheckIn: { afterTurns: 3 } } },
        }));
        expect(setSettings.result.ok).toBe(true);
        console.info("DISCUSSIONS_SET_SETTINGS_SQL", JSON.stringify(setSettings.summary));

        const postMsg = await captureSqlTelemetry(() => postDiscussionMessage({
            actorAccountId: owner.id,
            authentication,
            discussionId: targetId,
            request: { localId: randomUUID(), content: plainBody("Fresh reply"), mentionedAccountIds: [] },
        }));
        expect(postMsg.result.ok).toBe(true);
        console.info("DISCUSSIONS_POST_MESSAGE_SQL", JSON.stringify(postMsg.summary));

        // Clean-file cost contracts (RED before optimization):
        // 1. setDiscussionReadCursor (readState.ts) must not re-select Discussion after resolveDiscussionContextInTx.
        expect(countTableVerb(setRead.summary?.sqlFingerprints, "SELECT", "Discussion")).toBeLessThanOrEqual(2);
        // 2. listDiscussions(anchorSessionId) (queries.ts) must not load full DISCUSSION_SELECT twice.
        expect(countTableVerb(listAnchored.summary?.sqlFingerprints, "SELECT", "Discussion")).toBeLessThanOrEqual(2);
    });

    it("batches second-opinion preview participant & reviewer Session queries to O(1) across P=5 participants and R=5 reviewers", async () => {
        const { owner, source, answer } = await createSecondOpinionSourceFixture();
        const participants = await Promise.all(
            Array.from({ length: 5 }, () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })),
        );
        await makeShareEligibleForTest(owner.id, participants.map((p) => p.id));
        const reviewers = await Promise.all(
            Array.from({ length: 5 }, () => db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}" },
            })),
        );
        // Invite one session participant to keep realistic data.
        const dummy = await createDiscussion({
            actorAccountId: owner.id,
            authentication,
            request: {
                creationLocalId: randomUUID(),
                titleContent: plainTitle("Warm"),
                firstMessage: { localId: randomUUID(), content: plainBody("Hi"), mentionedAccountIds: [] },
            },
        });
        if (dummy.ok) {
            await inviteDiscussionParticipant({
                actorAccountId: owner.id,
                authentication,
                discussionId: dummy.value.discussion.id,
                request: { participant: { kind: "session", sessionId: reviewers[0]!.id } },
            });
        }

        const previewOne = await captureSqlTelemetry(() => previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: { kind: "session", message: { kind: "session", session: { serverId: "home-a", sessionId: source.id }, messageId: answer.id } },
                participants: [{ kind: "account", accountId: participants[0]!.id }],
                reviewers: [{ selection: { kind: "session", session: { serverId: "home-a", sessionId: reviewers[0]!.id } } }],
            },
        }));
        expect(previewOne.result.ok).toBe(true);

        const previewFive = await captureSqlTelemetry(() => previewDiscussionSecondOpinion({
            actorAccountId: owner.id,
            authentication,
            request: {
                source: { kind: "session", message: { kind: "session", session: { serverId: "home-a", sessionId: source.id }, messageId: answer.id } },
                participants: participants.map((p) => ({ kind: "account" as const, accountId: p.id })),
                reviewers: reviewers.map((s) => ({ selection: { kind: "session" as const, session: { serverId: "home-a", sessionId: s.id } } })),
            },
        }));
        expect(previewFive.result.ok).toBe(true);
        console.info("DISCUSSIONS_SECOND_OPINION_1_SQL", JSON.stringify(previewOne.summary));
        console.info("DISCUSSIONS_SECOND_OPINION_5_SQL", JSON.stringify(previewFive.summary));

        // Scaling 1 -> 5 participants and 1 -> 5 reviewers must stay O(1) in UserRelationship and Session reads.
        expect(countTableVerb(previewFive.summary?.sqlFingerprints, "SELECT", "UserRelationship"))
            .toBeLessThanOrEqual(countTableVerb(previewOne.summary?.sqlFingerprints, "SELECT", "UserRelationship") + 1);
        expect(countTableVerb(previewFive.summary?.sqlFingerprints, "SELECT", "Session"))
            .toBeLessThanOrEqual(countTableVerb(previewOne.summary?.sqlFingerprints, "SELECT", "Session") + 4);
    });
});
