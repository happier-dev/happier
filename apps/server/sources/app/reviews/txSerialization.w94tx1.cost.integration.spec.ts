import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    signAccountContentKeyBindingV1,
} from "@happier-dev/protocol";
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { backgroundDeliveryAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { resolveTeamActorContextInTx } from "@/app/teams/actorContext";
import { admitTeamMemberInTx } from "@/app/teams/memberships/membershipService";
import {
    acquireDiscussionMutationAccountsInTx,
    filterDiscussionsWithCurrentReadAccessInTx,
    readDiscussionsRequiringRecipientKeyPreparationInTx,
    readDiscussionTeamScopedIdsInTx,
} from "@/app/discussions/access";
import {
    listDiscussionGrantsInTx,
    readDiscussionGrantAudienceForTeamsInTx,
    readDiscussionRecipientCensusInTx,
} from "@/app/discussions/accessService";
import { readDiscussionAccessGrantsForAccountErasureInTx } from "@/app/discussions/accountErasureGrants";
import { DISCUSSION_SELECT } from "@/app/discussions/discussionRow";
import { loadDiscussionViewerFactsInTx } from "@/app/discussions/projection";
import { readAdmittedReviewGetInTx } from "@/app/reviews/readRoutes";
import { resolveReviewAccessInTx } from "@/app/reviews/reviewAccess";
import {
    readAdmittedReviewHumanStateInTx,
    readAdmittedReviewNeedsYouInTx,
    setAdmittedReviewersInTx,
} from "@/app/reviews/reviewHumanService";
import { deleteTaskResource, listTaskResources } from "@/app/todos/taskResourceService";
import { listWorkflowRuns } from "@/app/workflows/workflowRunService";

type TxConcurrencyMeasurement<T> = Readonly<{
    result: T;
    totalTxOps: number;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
}>;

/**
 * Observes every real SQLite interactive transaction (`inTx` / `inReadSnapshot`)
 * and tracks the peak number of simultaneously in-flight Prisma queries on any
 * single `transactionId`. Because an interactive transaction shares one DB
 * connection, legal code must satisfy `maxConcurrentTxOps <= 1`.
 */
async function measureTxConcurrency<T>(label: string, fn: () => Promise<T>): Promise<TxConcurrencyMeasurement<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let totalTxOps = 0;
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            totalTxOps += 1;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(", ")}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });
    try {
        const result = await fn();
        return { result, totalTxOps, maxConcurrentTxOps, overlaps };
    } finally {
        stop();
    }
}

describe("W94-TX1: interactive transaction serialization across discussions, reviews, tasks, and workflows", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w94-tx1-serial-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function createE2eeAccount() {
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const fingerprint = computeContentPublicKeyFingerprint(content.publicKey);
        const account = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: new Uint8Array(content.publicKey),
                contentPublicKeySig: signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                }),
            },
        });
        return { id: account.id, contentPublicKey: content.publicKey, fingerprint };
    }

    async function admitToTeam(teamId: string, accountId: string, role: "owner" | "member") {
        await inTx(async (tx) => {
            const admitted = await admitTeamMemberInTx(tx, {
                teamId,
                accountId,
                role,
                historyAccess: "all_existing",
            });
            if (!admitted.ok) throw new Error("Team fixture admission failed");
        });
    }

    it("Discussions: executes all interactive tx reads serially (maxConcurrentTxOps === 1)", async () => {
        const owner = await createE2eeAccount();
        const peer = await createE2eeAccount();
        const team = await db.team.create({ data: { name: `W94-TX1 Disc Team ${randomUUID()}` } });
        await admitToTeam(team.id, owner.id, "owner");
        await admitToTeam(team.id, peer.id, "member");
        const group = await db.teamGroup.create({
            data: {
                id: randomUUID(),
                teamId: team.id,
                name: JSON.stringify({ t: "plain", v: "Reviewers" }),
            },
        });

        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: "discussion",
            suite: "legacy",
            dataKey,
            recipientPublicKey: owner.contentPublicKey,
            randomBytes: tweetnacl.randomBytes,
        });

        const discussion = await db.discussion.create({
            data: {
                id: randomUUID(),
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: {},
                lastMessageAt: new Date(),
                ownerAccountId: owner.id,
                encryptionMode: "e2ee",
                titleContent: new Uint8Array([1, 2, 3]),
                dataEncryptionKey: ownerEnvelope,
                messageSeq: 1,
            },
            select: DISCUSSION_SELECT,
        });
        await db.discussionMessage.create({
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
        await db.discussionGrant.createMany({
            data: [
                {
                    principalKind: "account",
                    discussionId: discussion.id,
                    accountId: peer.id,
                    accessLevel: "edit",
                    createdByAccountId: owner.id,
                },
                {
                    principalKind: "team",
                    discussionId: discussion.id,
                    teamId: team.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
                {
                    principalKind: "group",
                    discussionId: discussion.id,
                    teamGroupId: group.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            ],
        });

        const auth = backgroundDeliveryAuthentication();

        // 1. access.ts: readDiscussionParticipantSessionIdsInTx (via acquireDiscussionMutationAccountsInTx)
        const mAudience = await measureTxConcurrency("discussions.mutationAudience", () =>
            inTx((tx) =>
                acquireDiscussionMutationAccountsInTx(tx, {
                    discussionId: discussion.id,
                    actorAccountId: owner.id,
                    includeParticipantSessions: true,
                }),
            ),
        );
        expect(mAudience.totalTxOps).toBeGreaterThanOrEqual(2);
        expect(mAudience.maxConcurrentTxOps, mAudience.overlaps.join("\n")).toBe(1);

        // 2. access.ts: readDiscussionTeamScopedIdsInTx (pass pre-resolved actor to isolate discussions/ from teams/)
        const admittedTeamActor = await inReadSnapshot((tx) =>
            resolveTeamActorContextInTx(tx, { actorAccountId: owner.id, teamId: team.id }),
        );
        if (!admittedTeamActor) throw new Error("Expected team actor context");
        const mTeamScope = await measureTxConcurrency("discussions.teamScopedIds", () =>
            inReadSnapshot((tx) =>
                readDiscussionTeamScopedIdsInTx(tx, {
                    actorAccountId: owner.id,
                    sharedWithTeamId: team.id,
                    authentication: auth,
                    admittedTeamActor,
                }),
            ),
        );
        expect(mTeamScope.result.ok).toBe(true);
        expect(mTeamScope.totalTxOps).toBeGreaterThanOrEqual(2);
        expect(mTeamScope.maxConcurrentTxOps, mTeamScope.overlaps.join("\n")).toBe(1);

        // 3. access.ts: readDiscussionsRequiringRecipientKeyPreparationInTx
        const mKeyPrep = await measureTxConcurrency("discussions.keyPrepRequired", () =>
            inReadSnapshot((tx) =>
                readDiscussionsRequiringRecipientKeyPreparationInTx(tx, new Map([[discussion.id, {
                        discussionId: discussion.id,
                        ownerAccountId: owner.id,
                        viewerAccountMode: "e2ee",
                        storageMode: "e2ee",
                        access: { ownerAccountId: owner.id, level: "owner", encryptionMode: "e2ee" },
                        keyReadiness: true,
                        dataEncryptionKey: privacyKit.encodeBase64(ownerEnvelope),
                        audienceAccountIds: [owner.id, peer.id],
                        explicitGrantFacts: { ownerAccountId: owner.id, encryptionMode: "e2ee", teamGrants: [], groupGrants: [],
                            accountGrants: [{ accountId: peer.id, accessLevel: "edit", account: { status: "active" } }] },
                    }]])),
            ),
        );
        expect(mKeyPrep.result).toBeInstanceOf(Set);
        expect(mKeyPrep.totalTxOps).toBeGreaterThanOrEqual(3);
        expect(mKeyPrep.maxConcurrentTxOps, mKeyPrep.overlaps.join("\n")).toBe(1);

        // 4. access.ts: filterDiscussionsWithCurrentReadAccessInTx
        const mFilter = await measureTxConcurrency("discussions.filterReadAccess", () =>
            inReadSnapshot((tx) =>
                filterDiscussionsWithCurrentReadAccessInTx(tx, {
                    discussionIds: [discussion.id],
                    accountIds: [owner.id, peer.id],
                    authentication: auth,
                }),
            ),
        );
        expect(mFilter.result.get(owner.id)?.has(discussion.id)).toBe(true);
        expect(mFilter.totalTxOps).toBeGreaterThanOrEqual(2);
        expect(mFilter.maxConcurrentTxOps, mFilter.overlaps.join("\n")).toBe(1);

        // 5. accessService.ts: listDiscussionGrantsInTx (also calls projection.ts: loadDiscussionKnownAccountActorFactsInTx)
        const mListGrants = await measureTxConcurrency("discussions.listGrants", () =>
            inReadSnapshot((tx) =>
                listDiscussionGrantsInTx(tx, {
                    discussionId: discussion.id,
                    actorAccountId: owner.id,
                    authentication: auth,
                }),
            ),
        );
        expect(mListGrants.result.ok).toBe(true);
        expect(mListGrants.totalTxOps).toBeGreaterThanOrEqual(3);
        expect(mListGrants.maxConcurrentTxOps, mListGrants.overlaps.join("\n")).toBe(1);

        // 6. accessService.ts: readDiscussionRecipientCensusInTx
        const mCensus = await measureTxConcurrency("discussions.recipientCensus", () =>
            inReadSnapshot((tx) =>
                readDiscussionRecipientCensusInTx(tx, {
                    discussionId: discussion.id,
                    actorAccountId: owner.id,
                    authentication: auth,
                }),
            ),
        );
        expect(mCensus.result.ok).toBe(true);
        expect(mCensus.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mCensus.maxConcurrentTxOps, mCensus.overlaps.join("\n")).toBe(1);

        // 7. accessService.ts: readDiscussionGrantAudienceForTeamsInTx
        const mTeamAudience = await measureTxConcurrency("discussions.teamAudience", () =>
            inReadSnapshot((tx) =>
                readDiscussionGrantAudienceForTeamsInTx(tx, {
                    teamIds: [team.id],
                }),
            ),
        );
        expect(mTeamAudience.result).toContain(owner.id);
        expect(mTeamAudience.totalTxOps).toBeGreaterThanOrEqual(2);
        expect(mTeamAudience.maxConcurrentTxOps, mTeamAudience.overlaps.join("\n")).toBe(1);

        // 8. accountErasureGrants.ts: readDiscussionAccessGrantsForAccountErasureInTx
        const mErasure = await measureTxConcurrency("discussions.accountErasureGrants", () =>
            inReadSnapshot((tx) => readDiscussionAccessGrantsForAccountErasureInTx(tx, owner.id)),
        );
        expect(mErasure.result.some((row) => row.id === discussion.id)).toBe(true);
        expect(mErasure.totalTxOps).toBeGreaterThanOrEqual(3);
        expect(mErasure.maxConcurrentTxOps, mErasure.overlaps.join("\n")).toBe(1);

        // 9. projection.ts: loadDiscussionViewerFactsInTx (+ loadDiscussionKnownAccountActorFactsInTx)
        const mViewerFacts = await measureTxConcurrency("discussions.viewerFacts", () =>
            inReadSnapshot((tx) =>
                loadDiscussionViewerFactsInTx(tx, {
                    viewerAccountId: owner.id,
                    discussions: [discussion],
                    tracked: true,
                }),
            ),
        );
        expect(mViewerFacts.result.has(discussion.id)).toBe(true);
        expect(mViewerFacts.totalTxOps).toBeGreaterThanOrEqual(5);
        expect(mViewerFacts.maxConcurrentTxOps, mViewerFacts.overlaps.join("\n")).toBe(1);
    });

    it("Reviews: executes readRoutes, reviewHumanService, and reviewReviewerAdmission serially (maxConcurrentTxOps === 1)", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const reviewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `W94-TX1 Review Team ${randomUUID()}` } });
        await admitToTeam(team.id, owner.id, "owner");
        await admitToTeam(team.id, reviewer.id, "member");
        const memberMembership = await db.teamMembership.findFirstOrThrow({
            where: { teamId: team.id, accountId: reviewer.id },
            select: { id: true },
        });
        const group = await db.teamGroup.create({
            data: {
                id: randomUUID(),
                teamId: team.id,
                name: JSON.stringify({ t: "plain", v: "Approvers" }),
                memberships: {
                    create: { teamMembershipId: memberMembership.id },
                },
            },
        });

        const reviewId = randomUUID();
        await db.artifact.create({
            data: {
                id: reviewId,
                accountId: owner.id,
                header: new Uint8Array(),
                body: new Uint8Array(),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                reviewMetadata: {
                    create: {
                        projectSourceId: null,
                        subjectKind: "comparison",
                        sourceKind: "direct",
                        state: "completed",
                        currentRoundOrdinal: 1,
                        startedAt: new Date(1000),
                    },
                },
            },
        });

        // 1. readRoutes.ts: readAdmittedReviewGetInTx
        const mGet = await measureTxConcurrency("reviews.get", () =>
            inReadSnapshot((tx) =>
                readAdmittedReviewGetInTx(tx, {
                    actorAccountId: owner.id,
                    reviewId,
                    includeContentArtifact: false,
                }),
            ),
        );
        expect(mGet.result.review.reviewId).toBe(reviewId);
        expect(mGet.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mGet.maxConcurrentTxOps, mGet.overlaps.join("\n")).toBe(1);

        // 2. reviewHumanService.ts: readAdmittedReviewHumanStateInTx (without pre-populated facts)
        const mHuman = await measureTxConcurrency("reviews.humanState", () =>
            inReadSnapshot(async (tx) => {
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId });
                if (!access) throw new Error("Expected review access");
                return readAdmittedReviewHumanStateInTx(tx, { actorAccountId: owner.id, access });
            }),
        );
        expect(mHuman.result.reviewId).toBe(reviewId);
        expect(mHuman.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mHuman.maxConcurrentTxOps, mHuman.overlaps.join("\n")).toBe(1);

        // 3. reviewHumanService.ts: readAdmittedReviewNeedsYouInTx (without pre-populated facts)
        const mNeedsYou = await measureTxConcurrency("reviews.needsYou", () =>
            inReadSnapshot(async (tx) => {
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId });
                if (!access) throw new Error("Expected review access");
                return readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: owner.id, reviews: [access] });
            }),
        );
        expect(mNeedsYou.result.has(reviewId)).toBe(true);
        expect(mNeedsYou.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mNeedsYou.maxConcurrentTxOps, mNeedsYou.overlaps.join("\n")).toBe(1);

        // 4. reviewHumanService.ts: setAdmittedReviewersInTx + reviewReviewerAdmission.ts: admitReviewRequestedReviewersInTx (team + group)
        const mSetReviewers = await measureTxConcurrency("reviews.setReviewers", () =>
            inTx(async (tx) => {
                const access = await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId });
                if (!access) throw new Error("Expected review access");
                return setAdmittedReviewersInTx(tx, {
                    actorAccountId: owner.id,
                    access,
                    request: {
                        reviewId,
                        roundOrdinal: 1,
                        reviewers: [
                            { principal: { kind: "team", teamId: team.id }, required: true },
                            { principal: { kind: "group", teamId: team.id, groupId: group.id }, required: false },
                        ],
                    },
                });
            }),
        );
        expect(mSetReviewers.result.requests).toHaveLength(2);
        expect(mSetReviewers.totalTxOps).toBeGreaterThanOrEqual(6);
        expect(mSetReviewers.maxConcurrentTxOps, mSetReviewers.overlaps.join("\n")).toBe(1);
    });

    it("Tasks: executes listTaskResources and deleteTaskResource serially (maxConcurrentTxOps === 1)", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const peer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const taskId = `w94-tx1-${randomUUID()}`;
        const row = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${taskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: "plain", v: { id: taskId, title: "Serial tx task", done: false } })),
            },
        });
        await db.taskGrant.create({
            data: {
                taskId: row.id,
                principalKind: "account",
                accountId: peer.id,
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });

        // 1. taskResourceService.ts: listTaskResourcesInTx (4 resource grant arms)
        const mList = await measureTxConcurrency("tasks.list", () => listTaskResources(owner.id));
        expect(mList.result.ok).toBe(true);
        if (mList.result.ok) {
            expect(mList.result.value.tasks.some((task) => task.taskId === taskId)).toBe(true);
        }
        expect(mList.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mList.maxConcurrentTxOps, mList.overlaps.join("\n")).toBe(1);

        // 2. taskResourceService.ts: deleteTaskResource (grant + keyEnvelope deleteMany)
        const mDelete = await measureTxConcurrency("tasks.delete", () =>
            deleteTaskResource({
                actorAccountId: owner.id,
                ownerAccountId: owner.id,
                taskId,
                request: { expectedVersion: row.version, changes: [] },
            }),
        );
        expect(mDelete.result).toEqual({ ok: true, value: { deleted: true } });
        expect(mDelete.totalTxOps).toBeGreaterThanOrEqual(4);
        expect(mDelete.maxConcurrentTxOps, mDelete.overlaps.join("\n")).toBe(1);
    });

    it("Workflows: executes listWorkflowRuns captureBatch and triggerDispositions serially (maxConcurrentTxOps === 1)", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machineId = `machine-${randomUUID()}`;
        const session = await db.session.create({
            data: { id: randomUUID(), accountId: owner.id, tag: `origin-${randomUUID()}`, metadata: "{}", active: true },
        });
        const runId = randomUUID();
        const triggerId = `trigger-${randomUUID()}`;
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } },
                blocks: [{ kind: "wait", id: "human", document: { text: "Approve", references: [], attachments: [] } }],
            },
            context: {
                source: { kind: "inline" },
                inputs: {},
                machineId,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct", originSessionId: session.id },
                authorization: { principal: { kind: "host" } },
            },
        });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.id, runId },
                acceptedSnapshot,
            }),
        );

        const now = new Date();
        const automation = await db.automation.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                name: `W94-TX1 Workflow ${randomUUID()}`,
                templateCiphertext: "{}",
            },
        });
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: owner.id,
                originKind: "automation",
                automationId: automation.id,
                triggerId,
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                causeOccurredAt: now,
                causeScheduledFor: now,
                occurrenceKey: createHash("sha256").update(runId).digest("base64url"),
                state: "running",
                revision: 1,
                attempt: 1,
                scheduledAt: now,
                dueAt: now,
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
                workflowCustodyState: "pending",
                assignments: { create: { machineId } },
            },
        });

        // Exercises BOTH workflowRunService.ts:2007 (captureBatch 4-way Promise.all)
        // AND workflowRunService.ts:2034 (captureBatch + triggerDispositions 2-way Promise.all).
        const mList = await measureTxConcurrency("workflows.list", () =>
            listWorkflowRuns({
                accountId: owner.id,
                triggerId,
                includeTriggerDispositions: true,
                pageByteLimit: 64_000,
                limit: 10,
            }),
        );
        expect(mList.result.runs.some((run) => run.id === runId)).toBe(true);
        expect(mList.totalTxOps).toBeGreaterThanOrEqual(5);
        expect(mList.maxConcurrentTxOps, mList.overlaps.join("\n")).toBe(1);
    });
});
