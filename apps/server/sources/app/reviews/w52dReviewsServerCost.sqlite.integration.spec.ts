import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrincipalRefV1Schema } from "@happier-dev/protocol/teams/principal";
import { StoredJsonContentEnvelopeSchema } from "@happier-dev/protocol/storage/storedJsonContentEnvelope";
import { ReviewFindingSeveritySchema } from "@happier-dev/protocol/reviews/reviewFindingClassification";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createProjectSourceInTx } from "@/app/projects/sources/projectSourceService";
import { mayAdmitReviewExternalGrantsInTx } from "./reviewCreationPolicy";
import { resolveReviewAccessInTx } from "./reviewAccess";
import { readAdmittedReviewHumanStateInTx, setAdmittedReviewersInTx, submitAdmittedReviewVerdictInTx } from "./reviewHumanService";
import { listReviewsInTx, readAdmittedReviewCountsInTx, readReviewSeenBeforeInTx } from "./reviewListService";

function countTableVerb(
    fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number; callSite: string | null }>[] | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe("W52-D Server Reviews Cost Contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w52d-reviews-cost-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("batches ProjectSource access and subject externality across 8 sources x 8 principals in mayAdmitReviewExternalGrantsInTx", async () => {
        const actor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const outsiders = await Promise.all(
            Array.from({ length: 8 }, () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })),
        );
        const teams = await Promise.all(
            Array.from({ length: 8 }, (_, index) => db.team.create({ data: { name: `W52D Team ${index}`, externalSharingPolicy: "allowed" } })),
        );
        await db.teamMembership.createMany({ data: teams.map((team) => ({ teamId: team.id, accountId: actor.id, role: "owner" })) });

        const reviewItems: Array<{ id: string; accountId: string }> = [];
        for (let i = 0; i < 8; i += 1) {
            const created = await inTx((tx) => createProjectSourceInTx(tx, actor.id, {
                serverId: "home",
                requestKey: randomUUID(),
                name: `W52D Source ${i}`,
                owner: { kind: "team", teamId: teams[i]!.id },
                audience: [],
            }));
            if (!created.ok) throw new Error(created.error);
            const reviewId = randomUUID();
            await db.artifact.create({
                data: {
                    id: reviewId,
                    accountId: actor.id,
                    header: new Uint8Array(),
                    body: new Uint8Array(),
                    dataEncryptionKey: new Uint8Array(),
                    reviewMetadata: {
                        create: {
                            projectSourceId: created.source.id,
                            subjectKind: "comparison",
                            sourceKind: "direct",
                            state: "completed",
                            currentRoundOrdinal: 1,
                            startedAt: new Date(1000 + i),
                        },
                    },
                },
            });
            reviewItems.push({ id: reviewId, accountId: actor.id });
        }

        const principals = outsiders.map((account) => ({ kind: "account" as const, accountId: account.id }));
        const telemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => mayAdmitReviewExternalGrantsInTx(tx, {
                actorAccountId: actor.id,
                items: reviewItems,
                principals,
            })),
        );
        expect(telemetry.result).toBe(true);
        const projectSourceSelects = countTableVerb(telemetry.summary?.sqlFingerprints, "SELECT", "ProjectSource");
        const teamMembershipSelects = countTableVerb(telemetry.summary?.sqlFingerprints, "SELECT", "TeamMembership");
        console.info(`[W52-D:creationPolicy] projectSourceSelects=${projectSourceSelects} teamMembershipSelects=${teamMembershipSelects}`);
        expect(projectSourceSelects).toBe(1);
        expect(teamMembershipSelects).toBeLessThanOrEqual(5);

        // Fail-closed: disabling external sharing on one source team must still deny.
        await db.team.update({ where: { id: teams[5]!.id }, data: { externalSharingPolicy: "disabled" } });
        const denied = await inReadSnapshot((tx) => mayAdmitReviewExternalGrantsInTx(tx, {
            actorAccountId: actor.id,
            items: reviewItems,
            principals,
        }));
        expect(denied).toBe(false);
    });

    it("eliminates redundant ReviewMetadata reads and per-row Zod re-parses in human state/verdict/reviewer paths", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const reviewers = await Promise.all(
            Array.from({ length: 10 }, () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })),
        );
        const reviewId = randomUUID();
        const now = new Date();
        await db.artifact.create({
            data: {
                id: reviewId,
                accountId: owner.id,
                header: new Uint8Array(),
                body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array(),
                reviewMetadata: {
                    create: {
                        projectSourceId: null,
                        subjectKind: "comparison",
                        sourceKind: "direct",
                        state: "completed",
                        currentRoundOrdinal: 4,
                        startedAt: now,
                    },
                },
            },
        });
        // Add historical requests in rounds 1..3 + 10 requests in current round 4.
        for (let round = 1; round <= 3; round += 1) {
            await db.reviewRequestedReviewer.create({
                data: {
                    id: randomUUID(),
                    reviewId,
                    roundOrdinal: round,
                    principalKey: `account:${owner.id}`,
                    principal: { kind: "account", accountId: owner.id },
                    required: true,
                    eligibleAccounts: { create: [{ accountId: owner.id }] },
                },
            });
        }
        for (const account of [owner, ...reviewers.slice(0, 9)]) {
            await db.reviewRequestedReviewer.create({
                data: {
                    id: randomUUID(),
                    reviewId,
                    roundOrdinal: 4,
                    principalKey: `account:${account.id}`,
                    principal: { kind: "account", accountId: account.id },
                    required: true,
                    eligibleAccounts: { create: [{ accountId: account.id }] },
                },
            });
        }
        // Add 6 verdicts with canonical StoredJsonContentEnvelope payloads.
        for (let i = 0; i < 6; i += 1) {
            const reviewer = reviewers[i]!;
            await db.reviewVerdict.create({
                data: {
                    reviewId,
                    roundOrdinal: 4,
                    accountId: reviewer.id,
                    verdict: "approve",
                    revision: 1,
                    content: {
                        t: "plain",
                        v: {
                            v: 1,
                            reviewId,
                            roundOrdinal: 4,
                            accountId: reviewer.id,
                            revision: 1,
                            body: `Looks good ${i}`,
                        },
                    },
                },
            });
        }

        const principalParseSpy = vi.spyOn(PrincipalRefV1Schema, "parse");
        const envelopeParseSpy = vi.spyOn(StoredJsonContentEnvelopeSchema, "parse");
        try {
            const readTelemetry = await captureSqlTelemetry(() =>
                inReadSnapshot(async (tx) => {
                    const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId }))!;
                    return readAdmittedReviewHumanStateInTx(tx, { actorAccountId: owner.id, access });
                }),
            );
            const readMetadataSelects = countTableVerb(readTelemetry.summary?.sqlFingerprints, "SELECT", "ReviewMetadata");
            const principalParses = principalParseSpy.mock.calls.length;
            const envelopeParses = envelopeParseSpy.mock.calls.length;
            console.info(`[W52-D:humanRead] reviewMetadataSelects=${readMetadataSelects} principalParses=${principalParses} envelopeParses=${envelopeParses}`);
            expect(readTelemetry.result.requests).toHaveLength(10);
            expect(readTelemetry.result.verdicts).toHaveLength(6);
            expect(readMetadataSelects).toBe(1);
            expect(principalParses).toBe(0);
            expect(envelopeParses).toBe(0);

            const verdictTelemetry = await captureSqlTelemetry(() =>
                inTx(async (tx) => {
                    const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId }))!;
                    return submitAdmittedReviewVerdictInTx(tx, {
                        actorAccountId: owner.id,
                        access,
                        request: { reviewId, roundOrdinal: 4, verdict: "approve" },
                    });
                }),
            );
            const verdictMetadataSelects = countTableVerb(verdictTelemetry.summary?.sqlFingerprints, "SELECT", "ReviewMetadata");
            console.info(`[W52-D:humanVerdict] reviewMetadataSelects=${verdictMetadataSelects}`);
            expect(verdictMetadataSelects).toBe(1);

            const reviewersTelemetry = await captureSqlTelemetry(() =>
                inTx(async (tx) => {
                    const access = (await resolveReviewAccessInTx(tx, { actorAccountId: owner.id, reviewId }))!;
                    return setAdmittedReviewersInTx(tx, {
                        actorAccountId: owner.id,
                        access,
                        request: {
                            reviewId,
                            roundOrdinal: 4,
                            reviewers: [owner, ...reviewers.slice(0, 9)].map((account) => ({
                                principal: { kind: "account" as const, accountId: account.id },
                                required: true,
                            })),
                        },
                    });
                }),
            );
            const reviewersMetadataSelects = countTableVerb(reviewersTelemetry.summary?.sqlFingerprints, "SELECT", "ReviewMetadata");
            console.info(`[W52-D:humanReviewers] reviewMetadataSelects=${reviewersMetadataSelects}`);
            // Access reads the round before the lock, the list is replaced for the round read behind it.
            expect(reviewersMetadataSelects).toBe(2);
        } finally {
            principalParseSpy.mockRestore();
            envelopeParseSpy.mockRestore();
        }
    });

    it("chunks >1,000 reviewIds (P2029 safe), avoids Zod severity re-parses in counts, and skips redundant owner checks in seen-before", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const projectSourceId = `proj-list-${randomUUID()}`;
        const reviewIds: string[] = [];
        const severities = ["blocker", "high", "medium", "low", "nit"] as const;
        for (let i = 0; i < 3; i += 1) {
            const id = randomUUID();
            const at = new Date(5000 + i * 100);
            await db.artifact.create({
                data: {
                    id,
                    accountId: owner.id,
                    header: new Uint8Array(),
                    body: new Uint8Array(),
                    dataEncryptionKey: new Uint8Array(),
                    createdAt: at,
                    updatedAt: at,
                    reviewMetadata: {
                        create: {
                            projectSourceId,
                            subjectKind: "comparison",
                            sourceKind: "direct",
                            state: "completed",
                            currentRoundOrdinal: 1,
                            startedAt: at,
                        },
                    },
                },
            });
            reviewIds.push(id);
            for (const severity of severities) {
                await db.reviewComment.create({
                    data: {
                        id: randomUUID(),
                        accountId: owner.id,
                        reviewId: id,
                        threadId: randomUUID(),
                        anchorFilePath: "src/app.ts",
                        anchorJson: JSON.stringify({ kind: "file", filePath: "src/app.ts" }),
                        flagsJson: "{}",
                        snapshotEnvelopeJson: JSON.stringify({ t: "plain", v: { kind: "none" } }),
                        bodyEnvelopeJson: JSON.stringify({ t: "plain", v: "finding" }),
                        bodyVersion: 1,
                        authorJson: JSON.stringify({ kind: "agent", agentId: "claude", sessionId: "s1" }),
                        editsJson: "[]",
                        dispositionsJson: "{}",
                        transitionsJson: "[]",
                        state: "open",
                        findingIdentity: `finding-${severity}`,
                        findingSeverity: severity,
                        serverRevision: 1,
                        createdAt: BigInt(5000 + i * 100),
                        updatedAt: BigInt(5000 + i * 100),
                    },
                });
            }
        }

        // 1. P2029 >1,000 reviewIds chunking in listReviewsInTx
        const bigIdSet = [...reviewIds, ...Array.from({ length: 1200 }, (_, i) => `missing-review-${i}`)];
        const listResult = await inReadSnapshot((tx) => listReviewsInTx(tx, {
            actorAccountId: owner.id,
            reviewIds: bigIdSet,
            limit: 50,
        }));
        expect(listResult.items.map((item) => item.reviewId).sort()).toEqual([...reviewIds].sort());

        // 2. Zero Zod safeParse calls in readAdmittedReviewCountsInTx
        const severitySpy = vi.spyOn(ReviewFindingSeveritySchema, "safeParse");
        try {
            const counts = await inReadSnapshot((tx) => readAdmittedReviewCountsInTx(tx, reviewIds));
            console.info(`[W52-D:counts] severitySafeParses=${severitySpy.mock.calls.length}`);
            expect(counts.get(reviewIds[0]!)?.total).toBe(5);
            expect(counts.get(reviewIds[0]!)?.blockingCount).toBe(1);
            expect(counts.get(reviewIds[0]!)?.findingsBySeverity).toEqual({ blocker: 1, high: 1, medium: 1, low: 1, nit: 1 });
            expect(severitySpy).toHaveBeenCalledTimes(0);
        } finally {
            severitySpy.mockRestore();
        }

        // 3. readReviewSeenBeforeInTx skips redundant readAccessibleArtifactIdsInTx for owner-owned earlier reviews
        const seenTelemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readReviewSeenBeforeInTx(tx, {
                actorAccountId: owner.id,
                reviewId: reviewIds[2]!,
                findingIdentity: "finding-blocker",
            })),
        );
        expect(seenTelemetry.result.matches).toHaveLength(2);
        const artifactGrantSelects = countTableVerb(seenTelemetry.summary?.sqlFingerprints, "SELECT", "ArtifactGrant");
        const artifactSelects = countTableVerb(seenTelemetry.summary?.sqlFingerprints, "SELECT", "Artifact");
        console.info(`[W52-D:seenBefore] artifactSelects=${artifactSelects} artifactGrantSelects=${artifactGrantSelects}`);
        expect(artifactGrantSelects).toBe(0);
        expect(artifactSelects).toBeLessThanOrEqual(6);
    });
});
