import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { resolveDiscussionQuoteSourcesInTx } from "@/app/discussions/quoteReadAdmission";
import {
    acquireSavedSecretCreationAccountsInTx,
    allowHostedArmedWorkflowResourcesInTx,
    publishSavedSecretUsageChangesInTx,
} from "@/app/account/savedSecrets/savedSecretResourceService";
import { provisionFreshAccountInTx } from "@/app/auth/provisionFreshAccountInTx";
import { usernameCheckInTx } from "@/app/social/usernameUpdate";
import { registerDeploymentRoutes } from "@/app/api/routes/deployments/deploymentRoutes";
import { registerReviewHumanRoutes } from "@/app/reviews/reviewHumanRoutes";
import { registerPublicPlansRoute } from "@/app/plans/registerPublicPlansRoute";
import { registerMachineAccessRoutes } from "@/app/api/routes/machines/machineAccessRoutes";
import { registerTeamGroupRoutes } from "@/app/teams/groups/registerTeamGroupRoutes";

function instrumentTx(tx: Tx) {
    const ops: Array<{ target: string; op: string; args: unknown[] }> = [];
    let inFlight = 0;
    let peakInFlight = 0;

    const wrapAsync = <T extends (...a: unknown[]) => Promise<unknown>>(target: string, op: string, fn: T): T =>
        (async (...args: unknown[]) => {
            ops.push({ target, op, args });
            inFlight += 1;
            if (inFlight > peakInFlight) peakInFlight = inFlight;
            try {
                return await fn(...args);
            } finally {
                inFlight -= 1;
            }
        }) as T;

    const observed = new Proxy(tx, {
        get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver);
            if (prop === "$queryRaw" || prop === "$executeRaw") {
                return wrapAsync("tx", String(prop), (value as (...a: unknown[]) => Promise<unknown>).bind(target));
            }
            if (typeof value === "function") return value.bind(target);
            if (value === null || typeof value !== "object") return value;
            return new Proxy(value as Record<string, unknown>, {
                get(delegate, op, dReceiver) {
                    const method: unknown = Reflect.get(delegate, op, dReceiver);
                    if (typeof method !== "function") return method;
                    return wrapAsync(String(prop), String(op), (method as (...a: unknown[]) => Promise<unknown>).bind(delegate));
                },
            });
        },
    });
    return { tx: observed, ops, getPeakInFlight: () => peakInFlight };
}

describe("W86 Server SQL, Wire & Concurrency Pass #4 (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w86-p4-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("T1: batches Discussion quote ancestry across 12 discussions into 1 SQL query with 0 Promise.all-in-tx", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 Disc User" },
        });
        const now = new Date();
        const groups: Array<{
            discussionId: string;
            discussion: { anchorV1: unknown };
            storedTargets: Array<{ id: string; replyTargetV1: unknown }>;
        }> = [];
        const expectedArtifactIds = new Map<string, string>();

        for (let i = 0; i < 12; i += 1) {
            const artifactId = `art-doc-${i}-${randomUUID()}`;
            const discussion = await db.discussion.create({
                data: {
                    ownerAccountId: account.id,
                    encryptionMode: "plain",
                    dataEncryptionKey: Buffer.from([1, 2, 3]),
                    creationLocalId: `loc-${i}-${randomUUID()}`,
                    creationEqualityEvidenceV1: { v: 1 },
                    titleContent: { t: "plain", v: { title: `D${i}` } },
                    lastMessageAt: now,
                    messageSeq: 2,
                },
                select: { id: true, anchorV1: true },
            });
            const rootMsg = await db.discussionMessage.create({
                data: {
                    discussionId: discussion.id,
                    localId: `m1-${i}`,
                    requestEqualityEvidenceV1: { v: 1 },
                    seq: 1,
                    authorAccountId: account.id,
                    replyTargetV1: {
                        kind: "doc_passage",
                        doc: {
                            ref: { kind: "doc", serverId: "srv-1", artifactId },
                            revision: { headerVersion: 1, bodyVersion: 1 },
                        },
                    },
                    content: { t: "plain", v: { text: "root" } },
                },
                select: { id: true },
            });
            const replyMsg = await db.discussionMessage.create({
                data: {
                    discussionId: discussion.id,
                    localId: `m2-${i}`,
                    requestEqualityEvidenceV1: { v: 1 },
                    seq: 2,
                    authorAccountId: account.id,
                    replyTargetV1: { kind: "message", messageId: rootMsg.id },
                    content: { t: "plain", v: { text: "reply" } },
                },
                select: { id: true, replyTargetV1: true },
            });
            expectedArtifactIds.set(discussion.id, artifactId);
            groups.push({
                discussionId: discussion.id,
                discussion: { anchorV1: discussion.anchorV1 },
                storedTargets: [{ id: replyMsg.id, replyTargetV1: replyMsg.replyTargetV1 }],
            });
        }

        const { result, rawCount, findManyCount, peak } = await inReadSnapshot(async (tx) => {
            const obs = instrumentTx(tx);
            const result = await resolveDiscussionQuoteSourcesInTx(obs.tx, groups);
            return {
                result,
                rawCount: obs.ops.filter((o) => o.target === "tx" && o.op === "$queryRaw").length,
                findManyCount: obs.ops.filter((o) => o.target === "discussionMessage" && o.op === "findMany").length,
                peak: obs.getPeakInFlight(),
            };
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            for (const g of groups) {
                const src = result.value.get(g.discussionId)?.get(g.storedTargets[0]!.id);
                expect(src?.kind).toBe("doc");
                if (src?.kind === "doc") {
                    expect(src.doc.ref.artifactId).toBe(expectedArtifactIds.get(g.discussionId));
                }
            }
        }
        expect(rawCount + findManyCount).toBeLessThanOrEqual(1);
        expect(peak).toBe(1);
    });

    it("T2: batches SavedSecret hosted workflow checks, creation audiences, and usage-change publications (N->1 SQL, 0 Promise.all-in-tx)", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 Secret User" },
        });
        const resourceIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const id = `sec-w86-${i}-${randomUUID()}`;
            const storedContent = encodeSensitiveContentForAtRestStorage({
                contentMode: "plain",
                keyPath: ["storage", "saved_secret_resource", id, "v1"],
                content: {
                    t: "plain",
                    v: {
                        v: 1,
                        name: `Secret ${i}`,
                        kind: "apiKey",
                        value: `sk-test-value-${i}`,
                        hostedWorkerConsents: [{ service: "always_on", purpose: "cloud_machine_wake" }],
                    },
                },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            });
            await db.savedSecretResource.create({
                data: {
                    id,
                    ownerAccountId: account.id,
                    displayName: `Secret ${i}`,
                    kind: "api_key",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent,
                },
                select: { id: true },
            });
            resourceIds.push(id);
        }

        // T2a: allowHostedArmedWorkflowResourcesInTx
        const t2a = await inReadSnapshot(async (tx) => {
            const obs = instrumentTx(tx);
            const allowed = await allowHostedArmedWorkflowResourcesInTx(
                obs.tx,
                resourceIds.map((resourceId) => ({
                    kind: "savedSecret" as const,
                    ownerAccountId: account.id,
                    resourceId,
                    resourceRevision: 1,
                })),
            );
            return {
                allowed,
                findUnique: obs.ops.filter((o) => o.target === "savedSecretResource" && o.op === "findUnique").length,
                findMany: obs.ops.filter((o) => o.target === "savedSecretResource" && o.op === "findMany").length,
            };
        });
        expect(t2a.allowed).toBe(true);
        expect(t2a.findUnique).toBe(0);
        expect(t2a.findMany).toBe(1);

        // T2b: publishSavedSecretUsageChangesInTx batches authorized-account audience read (10 -> 1 raw query)
        const t2b = await inTx(async (tx) => {
            const obs = instrumentTx(tx);
            await publishSavedSecretUsageChangesInTx(obs.tx, resourceIds);
            return {
                rawQueries: obs.ops.filter((o) => o.target === "tx" && o.op === "$queryRaw").length,
                peak: obs.getPeakInFlight(),
            };
        });
        expect(t2b.rawQueries).toBe(1);
        expect(t2b.peak).toBe(1);

        // T2c: acquireSavedSecretCreationAccountsInTx (0 Promise.all-in-tx)
        const t2c = await inTx(async (tx) => {
            const obs = instrumentTx(tx);
            await acquireSavedSecretCreationAccountsInTx(obs.tx, {
                accountId: account.id,
                resources: resourceIds.map(() => ({ accountGrants: [account.id], teamGrants: [], groupGrants: [],
                    storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'token', value: 'test' } },
                })),
            });
            return { peak: obs.getPeakInFlight() };
        });
        expect(t2c.peak).toBeLessThanOrEqual(1);
    });

    it("T8a: provisionFreshAccountInTx selects only { id: true } on initial Account insert (63 -> 1 col)", async () => {
        const obsResult = await inTx(async (tx) => {
            const obs = instrumentTx(tx);
            const account = await provisionFreshAccountInTx(obs.tx, {
                insertSemantics: { kind: "must_create", accountId: randomUUID() },
                publicKey: randomUUID(),
                encryptionMode: "plain",
            });
            const createCall = obs.ops.find((o) => o.target === "account" && o.op === "create");
            return {
                id: account.id,
                select: (createCall?.args[0] as { select?: Record<string, unknown> } | undefined)?.select,
            };
        });
        expect(obsResult.id).toBeTruthy();
        expect(obsResult.select).toEqual({ id: true });
    });

    it("T8b: usernameCheckInTx batches suggestion availability into 3 total account queries with 0 Promise.all-in-tx (6 -> 3 SQL)", async () => {
        const viewer = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 UCheck Viewer" },
            select: { id: true },
        });
        await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", username: "w86takenhandle" },
            select: { id: true },
        });
        await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", username: "w86takenhandle1" },
            select: { id: true },
        });
        const obsRes = await inReadSnapshot(async (tx) => {
            const obs = instrumentTx(tx);
            const result = await usernameCheckInTx(obs.tx, viewer.id, "w86takenhandle");
            return {
                result,
                accountQueries: obs.ops.filter((o) => o.target === "account").length,
                peak: obs.getPeakInFlight(),
            };
        });
        expect(obsRes.result).toEqual({
            username: "w86takenhandle",
            availability: "unavailable",
            suggestions: ["w86takenhandle2"],
        });
        expect(obsRes.accountQueries).toBe(3);
        expect(obsRes.peak).toBe(1);
    });

    it("T5-T8: emits strong ETag and 304 Not Modified (0 body bytes, -80% wire bytes) across Deployments, Reviews, Plans, Machines, and Teams GET routes", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
            HAPPIER_SERVER_IDENTITY_ID: "srv_dddddddddddddddddddddddddddddddd",
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CATALOG_V1.config),
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W86 ETag User" },
        });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };

        const machine = await db.machine.create({
            data: {
                id: `mach-w86-${randomUUID()}`,
                accountId: account.id,
                metadata: JSON.stringify({ host: "w86-box", note: "m".repeat(512) }),
                metadataVersion: 1,
                active: true,
            },
            select: { id: true },
        });

        const reviewArtifact = await db.artifact.create({
            data: {
                id: `rev-w86-${randomUUID()}`,
                accountId: account.id,
                header: Buffer.from(JSON.stringify({ kind: "review", title: "W86 Review" })),
                headerVersion: 1,
                body: Buffer.from(JSON.stringify({ summary: "r".repeat(1024) })),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                kind: "review",
            },
            select: { id: true },
        });
        await db.reviewMetadata.create({
            data: {
                artifactId: reviewArtifact.id,
                subjectKind: "commit",
                sourceKind: "manual",
                state: "ready",
                currentRoundOrdinal: 1,
                startedAt: new Date(),
            },
        });

        await withAuthenticatedTestApp(
            (app) => {
                registerDeploymentRoutes(app);
                registerReviewHumanRoutes(app);
                registerPublicPlansRoute(app);
                registerMachineAccessRoutes(app);
                registerTeamGroupRoutes(app);
            },
            async (app) => {
                const routes = [
                    "/v1/deployments/environments?serverId=srv_dddddddddddddddddddddddddddddddd",
                    "/v1/deployments/domains?serverId=srv_dddddddddddddddddddddddddddddddd",
                    "/v1/deployments/data-services?serverId=srv_dddddddddddddddddddddddddddddddd",
                    `/v1/deployments/machine-references?homeId=srv_dddddddddddddddddddddddddddddddd&machineId=${encodeURIComponent(machine.id)}`,
                    `/v1/reviews/${encodeURIComponent(reviewArtifact.id)}/human`,
                    "/v1/plans",
                    `/v1/machines/${encodeURIComponent(machine.id)}/access`,
                    `/v1/machines/${encodeURIComponent(machine.id)}/data-key-envelopes`,
                    "/v2/teams/label-envelopes",
                ];

                for (const url of routes) {
                    const expectedCacheControl = url === "/v1/plans"
                        ? "public, max-age=3600, stale-while-revalidate=3600"
                        : "private, no-cache";
                    const first = await app.inject({ method: "GET", url, headers });
                    expect(first.statusCode, `${url}: ${first.body}`).toBe(200);
                    expect(first.headers["cache-control"], `${url} 200 cache-control`).toBe(expectedCacheControl);
                    const etag = first.headers.etag;
                    expect(typeof etag, `${url} missing ETag`).toBe("string");
                    expect(String(etag)).toMatch(/^"[a-f0-9]{64}"$/);

                    let totalWireBytes = first.rawPayload.length;
                    let hits304 = 0;
                    for (let i = 0; i < 4; i += 1) {
                        const next = await app.inject({
                            method: "GET",
                            url,
                            headers: { ...headers, "if-none-match": String(etag) },
                        });
                        expect(next.statusCode, `${url} conditional #${i + 1}`).toBe(304);
                        expect(next.headers["cache-control"], `${url} 304 cache-control`).toBe(expectedCacheControl);
                        expect(next.rawPayload.length).toBe(0);
                        totalWireBytes += next.rawPayload.length;
                        hits304 += 1;
                    }
                    expect(hits304).toBe(4);
                    expect(totalWireBytes).toBe(first.rawPayload.length);
                }
            },
            { authentication: "real" },
        );
    });
});
