import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import { deriveMachineInstallationMlDsa65PublicKey, signMachineInstallationMessage, signMachineInstallationStatement } from "@happier-dev/protocol/machines/identity/installationSignature";
import { createReviewCommentPrincipalSigningInputV1, REVIEW_COMMENT_PRINCIPAL_HEADER_V1, type ReviewCommentPrincipalHeaderV1 } from "@happier-dev/protocol/reviews/comments/actions";
import { executeReviewCommentTransportV1 } from "@happier-dev/protocol/reviews/comments/transport";
import * as serverEncryption from "@/modules/encrypt";

import type { ReviewCommentActorRefV1 } from "@happier-dev/protocol";
import { buildReviewCommentEventSensitivePayloadV1 } from "@happier-dev/protocol/reviews/comments/content";
import {
    ReviewCommentCommitMutationBatchResponseV1Schema,
    ReviewCommentCommitMutationRequestV1Schema,
    ReviewCommentCommitMutationResponseV1Schema,
    ReviewCommentCreateResponseV1Schema,
    ReviewCommentEventV1Schema,
    ReviewCommentPrepareMutationBatchResponseV1Schema,
    ReviewCommentPrepareMutationRequestV1Schema,
    ReviewCommentPrepareMutationResponseV1Schema,
    ReviewCommentStructuralV1Schema,
    buildReviewCommentEventRequestBindingV1,
    projectReviewCommentStructuralMutationV1,
    sealReviewCommentEventSensitiveEnvelopeV1,
    sealReviewCommentSensitiveEnvelopeV1,
    applyReviewCommentPreparedSensitiveMutationV1,
} from "@happier-dev/protocol";

import { createFakeRouteApp, createReplyStub, getRouteHandler } from "@/app/api/testkit/routeHarness";
import { buildReviewCommentTextSnapshotHashes } from "./snapshots";
import { createInMemoryReviewCommentStore } from "./store";
import { createReviewCommentOperations } from "./operations";
import { registerReviewCommentRoutes } from "./routes";

// Prisma is the persistent database boundary; authorization and receipt crypto stay real.
const database = vi.hoisted(() => ({
    account: { findUnique: vi.fn() },
    artifact: { findUnique: vi.fn() },
    reviewMetadata: { findUnique: vi.fn() },
    automationRun: { findFirst: vi.fn() },
    machine: { findFirst: vi.fn() },
    workflowRunInvocation: { findFirst: vi.fn() },
    session: { findUnique: vi.fn() },
    teamMembership: { findFirst: vi.fn() },
}));
vi.mock("@/storage/db", () => ({ db: database }));
// Shared folder lookups build their SQL with the provider's real values.
vi.mock("@/storage/prisma", async importOriginal => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllEnvs(); });

function createDefaultPrincipalHarness() {
    database.account.findUnique.mockResolvedValue({ publicKey: null, seq: 1, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null });
    database.artifact.findUnique.mockResolvedValue({ id: "review-1", kind: "v1:other:review.v1", accountId: "user-1", ownerTeamId: null, sharedFolderId: null, account: { encryptionMode: "plain" }, grants: [] });
    database.reviewMetadata.findUnique.mockResolvedValue({ artifactId: "review-1" });
    const operations = createReviewCommentOperations(createInMemoryReviewCommentStore(), { now: Date.now, createId: prefix => `${prefix}-${randomBytes(8).toString("hex")}` });
    const app = createFakeRouteApp();
    registerReviewCommentRoutes(app as any, { operations });
    return { app };
}

function signedWorkflowRead(workflowScope: NonNullable<ReviewCommentPrincipalHeaderV1["workflowScope"]>) {
    const keyPair = tweetnacl.sign.keyPair();
    database.automationRun.findFirst.mockResolvedValue({ originSessionId: null, claimedByMachineId: "machine-1", workflowCustodyState: "pending", state: "running", assignments: [{ machineId: "machine-1", admittedMachineInstallationId: "installation-1" }] });
    database.machine.findFirst.mockResolvedValue({ installationId: "installation-1", installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(keyPair.secretKey), revokedAt: null, replacedByMachineId: null });
    database.workflowRunInvocation.findFirst.mockResolvedValue({ parentRecordId: null, memberOrdinal: 0, attempt: 0, lifecycle: "active" });
    const actor = { kind: "workflow" as const, runId: "run-1" };
    const proof = { v: 1 as const, alg: "ml-dsa-65-machine-installation-v1" as const, machineId: "machine-1", installationId: "installation-1", issuedAt: Date.now(), nonce: "nonce-1", method: "GET" as const, path: "/v1/reviews/comments", bodySha256Base64Url: createHash("sha256").update("null").digest("base64url") };
    const header: ReviewCommentPrincipalHeaderV1 = { actor, workflowScope, proof: { ...proof, signatureBase64Url: signMachineInstallationStatement(createReviewCommentPrincipalSigningInputV1({ actor, workflowScope, proof }), keyPair.secretKey, signMachineInstallationMessage) } };
    return { userId: "user-1", authAuthority: "present_user" as const, headers: { [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: Buffer.from(JSON.stringify(header)).toString("base64url") } };
}

function createHarness() {
    let now = 1000;
    let id = 0;
    const store = createInMemoryReviewCommentStore();
    const operations = createReviewCommentOperations(store, {
        now: () => now++,
        createId: (prefix) => `${prefix}-${++id}`,
    });
    const actor: ReviewCommentActorRefV1 = { kind: "user", userId: "user-1" };
    const app = createFakeRouteApp();
    registerReviewCommentRoutes(app as any, {
        operations,
        resolvePrincipal: async () => ({
            accountId: "account-1",
            actor,

        }),
    });
    return { app };
}

function textSnapshot() {
    const lines = {
        selectedLines: ["return value.name;"],
        beforeContext: [],
        afterContext: [],
    };
    const hashes = buildReviewCommentTextSnapshotHashes(lines);
    return {
        kind: "text" as const,
        ...lines,
        ...hashes,
        capturedAt: 1,
        fileLength: 1,
        source: "workingTree" as const,
        isUncommitted: true,
        isUntracked: false,
        truncated: false,
        hasBidiControls: false,
        likelyMinified: false,
    };
}

describe("review comment routes", () => {
    it("starts signed principal, Review and invocation reads while the independent Account read is pending", async () => {
        const { app } = createDefaultPrincipalHarness();
        let releaseAccount!: () => void;
        const accountPending = new Promise<void>(resolve => { releaseAccount = resolve; });
        database.account.findUnique.mockImplementation(async () => {
            await accountPending;
            return { publicKey: null, seq: 1, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null };
        });
        const request = { ...signedWorkflowRead({ actionRequestId: "run-1/logical-1/0", invocationId: "invocation-1", sessions: [] }), query: { reviewId: "review-1" } };
        const pending = getRouteHandler(app, "GET", "/v1/reviews/comments")(request, createReplyStub());
        try {
            await vi.waitFor(() => {
                expect(database.automationRun.findFirst).toHaveBeenCalledTimes(1);
                expect(database.artifact.findUnique).toHaveBeenCalledTimes(1);
                expect(database.workflowRunInvocation.findFirst).toHaveBeenCalledTimes(2);
            }, { timeout: 200 });
        } finally {
            releaseAccount();
            expect(await pending).toMatchObject({ items: [], cursor: null });
        }
        database.workflowRunInvocation.findFirst.mockResolvedValueOnce(null);
        const denied = await getRouteHandler(app, "GET", "/v1/reviews/comments")(request, createReplyStub());
        expect(denied).toMatchObject({ error: "review_comment_permission_denied" });
    });

    it("reads a named Review on its active Workflow installation owned by another Account", async () => {
        const { app } = createDefaultPrincipalHarness();
        const request = signedWorkflowRead({ actionRequestId: "run-1/logical-1/0", invocationId: "invocation-1", sessions: [] });
        const installedMachine = await database.machine.findFirst();
        database.machine.findFirst.mockImplementation(async ({ where }: { where: { accountId?: string; id: string } }) =>
            where.accountId === undefined && where.id === "machine-1" ? installedMachine : null);
        const list = getRouteHandler(app, "GET", "/v1/reviews/comments");
        const scopedRequest = { ...request, query: { reviewId: "review-1" } };

        expect(await list(scopedRequest, createReplyStub())).toMatchObject({ items: [], cursor: null });
        expect(await list({ ...request, query: {} }, createReplyStub()))
            .toMatchObject({ error: "review_comment_permission_denied" });
        database.artifact.findUnique.mockResolvedValueOnce(null);
        expect(await list(scopedRequest, createReplyStub())).toMatchObject({ error: "review_comment_not_found" });
        const workflow = await database.automationRun.findFirst();
        database.automationRun.findFirst.mockResolvedValueOnce({ ...workflow, state: "failed" });
        expect(await list(scopedRequest, createReplyStub())).toMatchObject({ error: "review_comment_permission_denied" });
    });

    it("reads independent invocation Sessions together and refuses the whole scope if one is unavailable", async () => {
        const { app } = createDefaultPrincipalHarness();
        const request = { ...signedWorkflowRead({ actionRequestId: "run-1/logical-1/0", invocationId: "invocation-1", sessions: [
            { serverId: "home", sessionId: "session-1" }, { serverId: "home", sessionId: "session-2" },
        ] }), query: { sessionId: "session-1" } };
        let releaseSession!: () => void;
        const sessionPending = new Promise<void>(resolve => { releaseSession = resolve; });
        database.teamMembership.findFirst.mockResolvedValue(null);
        database.session.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
            if (where.id === "session-1") await sessionPending;
            return { id: where.id, accountId: "user-1", account: { status: "active" }, grants: [], primaryTeamId: null };
        });
        const pending = getRouteHandler(app, "GET", "/v1/reviews/comments")(request, createReplyStub());
        try {
            await vi.waitFor(() => expect(database.session.findUnique).toHaveBeenCalledTimes(2), { timeout: 200 });
        } finally {
            releaseSession();
            expect(await pending).toMatchObject({ items: [], cursor: null });
        }
        database.session.findUnique.mockResolvedValueOnce(null);
        expect(await getRouteHandler(app, "GET", "/v1/reviews/comments")(request, createReplyStub()))
            .toMatchObject({ error: "review_comment_permission_denied" });
    });

    it("opens each preparation receipt once through real prepare and commit routes", async () => {
        const { app } = createDefaultPrincipalHarness();
        vi.stubEnv("HANDY_MASTER_SECRET", "review-comment-receipt-test");
        await serverEncryption.initEncrypt();
        const opened = vi.spyOn(serverEncryption, "decryptString");
        const result = await executeReviewCommentTransportV1({ actionId: "reviews.comments.create", input: {
            reviewId: "review-1", roundOrdinal: 1, anchor: { kind: "file", filePath: "src/a.ts" }, snapshot: { kind: "none", capturedAt: 1 }, body: "Keep the receipt admission", authorIntent: "open", clientMutationId: "receipt-1",
        }, context: { accountId: "user-1", mode: "plain", material: null, resource: {
            reviewId: "review-1", mode: "plain",
            seal: async value => ({ t: "plain", v: value }),
            open: async envelope => { if (envelope.t !== "plain") throw new Error("unexpected encrypted test content"); return envelope.v; },
            commitment: (purpose, input) => createHash("sha256").update(JSON.stringify([purpose, input])).digest("base64url"),
        } }, actor: { kind: "user", userId: "user-1" }, randomBytes,
            request: async request => getRouteHandler(app, "POST", request.path)({ userId: "user-1", body: request.body }, createReplyStub()),
        });
        expect(result).toMatchObject({ comment: { body: "Keep the receipt admission", state: "open" }, replayed: false });
        expect(opened).toHaveBeenCalledTimes(1);
        const reply = createReplyStub();
        const rejected = await getRouteHandler(app, "POST", "/v1/reviews/comments/mutations/commit")({ userId: "user-1", body: { v: 1, receipt: "AA==", records: [] } }, reply);
        expect(reply.statusCode).toBe(400);
        expect(rejected).toMatchObject({ error: "review_comment_invalid_request" });
    });

    it('returns a typed per-item failure for malformed batch creates', async () => {
        const { app } = createHarness();
        const prepare = getRouteHandler(app, 'POST', '/v1/reviews/comments/mutations/prepareBatch');
        const response = await prepare({ userId: 'user-1', body: { items: [{ input: {} }] } }, createReplyStub());
        expect(response).toMatchObject({ items: [{ ok: false, errorCode: 'review_comment_invalid_request' }] });
    });
    it('decodes selected finding sets without treating an empty selection as all findings', async () => {
        const { app } = createHarness();
        const create = getRouteHandler(app, 'POST', '/v1/reviews/comments');
        const created = await create({ userId: 'user-1', body: { projectId: 'project-1',
            anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
            body: 'Selected finding', authorIntent: 'open', clientMutationId: 'selected-route' } }, createReplyStub());
        const id = ReviewCommentCreateResponseV1Schema.parse(created).comment.id;
        const list = getRouteHandler(app, 'GET', '/v1/reviews/comments');
        expect(await list({ userId: 'user-1', query: { projectId: 'project-1', commentIds: JSON.stringify([id]) } }, createReplyStub()))
            .toMatchObject({ items: [{ id }] });
        expect(await list({ userId: 'user-1', query: { projectId: 'project-1', commentIds: '[]' } }, createReplyStub()))
            .toMatchObject({ items: [], cursor: null });
    });
    it("registers list/get/create/edit/transition/bulkTransition/redact routes with authenticated prehandlers", () => {
        const { app } = createHarness();

        for (const route of [
            "GET /v1/reviews/comments",
            "GET /v1/reviews/comments/:commentId",
            "POST /v1/reviews/comments",
            "PATCH /v1/reviews/comments/:commentId",
            "POST /v1/reviews/comments/:commentId/transition",
            "POST /v1/reviews/comments/bulkTransition",
            "POST /v1/reviews/comments/:commentId/redact",
        ]) {
            expect(app.routes.get(route)?.opts.preHandler).toBe(app.authenticate);
        }
    });

    it("creates and lists durable comments with canonical protocol response shapes", async () => {
        const { app } = createHarness();
        const create = getRouteHandler(app, "POST", "/v1/reviews/comments");
        const createReply = createReplyStub();

        const created = ReviewCommentCreateResponseV1Schema.parse(await create({
            userId: "user-1",
            body: {
                projectId: "project-1",
                anchor: { kind: "line", filePath: "src/example.ts", line: 3 },
                snapshot: textSnapshot(),
                body: "Null-check this value.",
                authorIntent: "open",
                clientMutationId: "mutation-1",
            },
        }, createReply));

        expect(createReply.statusCode).toBe(200);
        expect(created).toMatchObject({ comment: { state: "open", projectId: "project-1" } });

        const list = getRouteHandler(app, "GET", "/v1/reviews/comments");
        const listed = await list({
            userId: "user-1",
            query: { projectId: "project-1" },
        }, createReplyStub());
        expect(listed).toMatchObject({ items: [{ id: created.comment.id }], cursor: null });
    });

    it("returns stable review-comment errors for malformed route inputs", async () => {
        const { app } = createHarness();
        const list = getRouteHandler(app, "GET", "/v1/reviews/comments");
        const create = getRouteHandler(app, "POST", "/v1/reviews/comments");

        const listReply = createReplyStub();
        const listed = await list({
            userId: "user-1",
            query: { limit: 1000 },
        }, listReply);
        expect(listReply.statusCode).toBe(400);
        expect(listed).toMatchObject({ error: "review_comment_invalid_filter" });

        const createReply = createReplyStub();
        const created = await create({
            userId: "user-1",
            body: {},
        }, createReply);
        expect(createReply.statusCode).toBe(400);
        expect(created).toMatchObject({ error: "review_comment_invalid_request" });
    });

    it("decodes HTTP query scalar and array values while retaining strict workspace scope", async () => {
        const { app } = createHarness();
        const workspace = { machineId: "machine-1", path: "/repo" };
        const created = ReviewCommentCreateResponseV1Schema.parse(await getRouteHandler(app, "POST", "/v1/reviews/comments")({
            userId: "user-1", body: { workspace, anchor: { kind: "file", filePath: "src/example.ts" },
                snapshot: textSnapshot(), body: "Guard this value", authorIntent: "open", clientMutationId: "query-create" },
        }, createReplyStub()));
        await getRouteHandler(app, "POST", "/v1/reviews/comments/:commentId/transition")({ userId: "user-1", params: { commentId: created.comment.id },
            body: { workspace, expectedServerRevision: 1, expectedState: "open", toState: "dismissed", reason: "Already guarded", clientMutationId: "query-dismiss" },
        }, createReplyStub());
        const listed = await getRouteHandler(app, "GET", "/v1/reviews/comments")({ userId: "user-1",
            query: { workspace: JSON.stringify(workspace), "states[]": "dismissed", includeHistory: "true", limit: "1" },
        }, createReplyStub());
        expect(listed).toMatchObject({ items: [{ id: created.comment.id, state: "dismissed" }] });
        const fetched = await getRouteHandler(app, "GET", "/v1/reviews/comments/:commentId")({ userId: "user-1",
            params: { commentId: created.comment.id }, query: { includeHistory: "true" },
        }, createReplyStub());
        expect(fetched).toMatchObject({ comment: { id: created.comment.id } });
        const reply = createReplyStub();
        await getRouteHandler(app, "GET", "/v1/reviews/comments")({ userId: "user-1", query: { workspace: "[object Object]" } }, reply);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ error: "review_comment_invalid_filter" }));
    });

    it("parses each prepareBatch and commitBatch item once at ingress with zero internal or egress re-parses", async () => {
        const { app } = createDefaultPrincipalHarness();
        vi.stubEnv("HANDY_MASTER_SECRET", "review-comment-batch-parse-cost-test");
        await serverEncryption.initEncrypt();
        const batchSize = 5;
        const prepareItems = Array.from({ length: batchSize }, (_, index) => {
            const rawInput = {
                reviewId: "review-1",
                roundOrdinal: 1,
                anchor: { kind: "file" as const, filePath: `src/f-${index}.ts` },
                snapshot: { kind: "none" as const, capturedAt: 1 },
                body: `Finding ${index}`,
                authorIntent: "open" as const,
                clientMutationId: `batch-cost-${index}`,
            };
            const mutation = projectReviewCommentStructuralMutationV1("reviews.comments.create", rawInput);
            return {
                rawInput,
                input: {
                    v: 1 as const,
                    mutation,
                    contentCommitment: createHash("sha256").update(JSON.stringify(rawInput)).digest("base64url"),
                    createRequestFingerprint: createHash("sha256").update(`fp-${index}`).digest("base64url"),
                },
            };
        });

        const prepareReqSafeParse = vi.spyOn(ReviewCommentPrepareMutationRequestV1Schema, "safeParse");
        const prepareReqParse = vi.spyOn(ReviewCommentPrepareMutationRequestV1Schema, "parse");
        const prepareResParse = vi.spyOn(ReviewCommentPrepareMutationResponseV1Schema, "parse");
        const prepareBatchResParse = vi.spyOn(ReviewCommentPrepareMutationBatchResponseV1Schema, "parse");
        const commitReqSafeParse = vi.spyOn(ReviewCommentCommitMutationRequestV1Schema, "safeParse");
        const commitReqParse = vi.spyOn(ReviewCommentCommitMutationRequestV1Schema, "parse");
        const commitResParse = vi.spyOn(ReviewCommentCommitMutationResponseV1Schema, "parse");
        const commitBatchResParse = vi.spyOn(ReviewCommentCommitMutationBatchResponseV1Schema, "parse");
        const structuralParse = vi.spyOn(ReviewCommentStructuralV1Schema, "parse");
        const eventParse = vi.spyOn(ReviewCommentEventV1Schema, "parse");

        const preparedBatch = await getRouteHandler(app, "POST", "/v1/reviews/comments/mutations/prepareBatch")(
            { userId: "user-1", body: { items: prepareItems.map(item => ({ input: item.input })) } },
            createReplyStub(),
        ) as { items: Array<{ ok: true; value: { receipt: string; records: Array<{ structural: any; event: any }> } }> };
        expect(preparedBatch.items).toHaveLength(batchSize);
        expect(preparedBatch.items.every(item => item.ok)).toBe(true);

        const commitItems = preparedBatch.items.map((item, index) => {
            const record = item.value.records[0]!;
            const rawInput = prepareItems[index]!.rawInput;
            const mutation = prepareItems[index]!.input.mutation;
            const sensitive = applyReviewCommentPreparedSensitiveMutationV1({ mutation, input: rawInput, prepared: record });
            const sensitiveEnvelope = sealReviewCommentSensitiveEnvelopeV1({ structural: record.structural, sensitive, mode: "plain" });
            const requestBinding = buildReviewCommentEventRequestBindingV1({
                accountId: "user-1",
                reviewId: record.structural.reviewId,
                projectId: record.structural.projectId,
                workspace: record.structural.workspace,
                actor: { kind: "user", userId: "user-1" },
                actionId: "reviews.comments.create",
                input: mutation.input,
            });
            const eventEnvelope = sealReviewCommentEventSensitiveEnvelopeV1({
                mode: "plain",
                payload: buildReviewCommentEventSensitivePayloadV1({
                    event: record.event,
                    requestBinding,
                    details: rawInput,
                }),
            });
            return {
                input: {
                    v: 1 as const,
                    receipt: item.value.receipt,
                    records: [{
                        commentId: record.structural.id,
                        sensitiveEnvelope,
                        eventEnvelope,
                    }],
                },
            };
        });

        // Reset spies that client test setup may have touched before measuring server commitBatch.
        structuralParse.mockClear();
        eventParse.mockClear();

        const committedBatch = await getRouteHandler(app, "POST", "/v1/reviews/comments/mutations/commitBatch")(
            { userId: "user-1", body: { items: commitItems } },
            createReplyStub(),
        ) as { items: Array<{ ok: boolean }> };
        expect(committedBatch.items).toHaveLength(batchSize);
        expect(committedBatch.items.every(item => item.ok)).toBe(true);

        // Strict ingress validation: exactly 1 safeParse per item, 0 internal/egress re-parses.
        expect(prepareReqSafeParse).toHaveBeenCalledTimes(batchSize);
        expect(prepareReqParse).toHaveBeenCalledTimes(0);
        expect(prepareResParse).toHaveBeenCalledTimes(0);
        expect(prepareBatchResParse).toHaveBeenCalledTimes(0);
        expect(commitReqSafeParse).toHaveBeenCalledTimes(batchSize);
        expect(commitReqParse).toHaveBeenCalledTimes(0);
        expect(commitResParse).toHaveBeenCalledTimes(0);
        expect(commitBatchResParse).toHaveBeenCalledTimes(0);
        expect(structuralParse).toHaveBeenCalledTimes(0);
        expect(eventParse).toHaveBeenCalledTimes(0);
    });
});
