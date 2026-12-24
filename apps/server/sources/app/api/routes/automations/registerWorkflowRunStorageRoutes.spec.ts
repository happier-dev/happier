import { describe, expect, it, vi } from "vitest";

import { createRouteTestBuilder } from "../../testkit/routeTestBuilder";
import { getRouteEntry } from "../../testkit/routeHarness";
import { registerWorkflowRunStorageRoutes } from "./registerWorkflowRunStorageRoutes";
import { db } from "@/storage/db";
import { TransactionDeadlineExceededError } from "@/storage/transactionErrors";

// The database transport below has no connected client. Use the real SDK's
// error constructors without initializing a database or replacing transaction logic.
vi.mock("@/storage/prisma", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

// These refusal cases need the persisted custodian only. The composed Setup
// spec exercises the same route with real storage and publisher signatures.
vi.mock("@/storage/db", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/db")>();
    const { createDbMocks } = await import("../../testkit/dbMocks");
    const { db } = createDbMocks({ machine: ["findUnique"] });
    db.machine.findUnique.mockResolvedValue({ accountId: "account-1" });
    return { ...actual, db: { ...db, $transaction: vi.fn() } };
});

describe("registerWorkflowRunStorageRoutes", () => {
    it("preserves the transaction owner's deadline cause in the storage refusal", async () => {
        vi.mocked(db.$transaction).mockRejectedValueOnce(new TransactionDeadlineExceededError(new Error("private database detail")));
        const route = createRouteTestBuilder({ method: "POST", path: "/v3/automations/runs/workflow-storage",
            defaultRequest: { userId: "account-1" },
            registerRoutes(app) { registerWorkflowRunStorageRoutes(app as never); } });
        const { reply, response } = await route.invoke({ body: { operation: "get", runId: "run-1" } });
        expect(reply.statusCode).toBe(503);
        expect(response).toEqual({ error: "database_transaction_timeout" });
    });
    it("accepts content-free Discussion round facts only on protected worker writes", () => {
        const route = createRouteTestBuilder({ method: "POST", path: "/v3/automations/runs/workflow-storage",
            registerRoutes(app) { registerWorkflowRunStorageRoutes(app as never); } });
        const schema = (getRouteEntry(route.app, "POST", "/v3/automations/runs/workflow-storage").opts.schema as {
            body: { safeParse(value: unknown): { success: boolean } } }).body;
        const operation = { operation: "invocations.fact", publisherMachineId: "machine-1", runId: "run-1",
            parentAttempt: 0, accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
            invocationId: "root", invocationAttempt: "0", expectedContentRevision: "0", expectedLifecycle: "running",
            lifecycle: "running", contentEnvelope: "opaque", discussionRound: { discussionId: "discussion-1", answerCount: 2, synthesized: false } };
        expect(schema.safeParse(operation).success).toBe(true);
        for (const extra of [{ title: "private" }, { pattern: "fresh_opinions" }, { settled: true }, { runId: "other" }]) {
            expect(schema.safeParse({ ...operation, discussionRound: { ...operation.discussionRound, ...extra } }).success).toBe(false);
        }
        expect(schema.safeParse({ ...operation, discussionRound: { ...operation.discussionRound, answerCount: -1 } }).success).toBe(false);
        expect(schema.safeParse({ operation: "get", runId: "run-1", discussionRound: operation.discussionRound }).success).toBe(false);
    });
    it("accepts a cleanup allocation from the current worker after Cancel", () => {
        const path = "/v3/automations/runs/workflow-storage";
        const route = createRouteTestBuilder({ method: "POST", path,
            registerRoutes(app) { registerWorkflowRunStorageRoutes(app as never); } });
        const schema = (getRouteEntry(route.app, "POST", path).opts.schema as {
            body: { safeParse(value: unknown): { success: boolean } } }).body;
        const allocation = {
            operation: "invocations.admit", publisherMachineId: "machine-1", runId: "run-1",
            parentAttempt: 1, expectedRevision: 4, cancelCleanup: true,
            accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
            checkpointEnvelope: "opaque",
            invocations: [{ id: "793a359f-2457-49ca-b68f-39439903304d", sequence: "2", parentRecordId: "group",
                memberOrdinal: "1", lifecycle: "pending", contentEnvelope: "opaque" }],
        };
        expect(schema.safeParse(allocation).success).toBe(true);
        expect(schema.safeParse({ ...allocation, publisherMachineId: undefined }).success).toBe(false);
    });
    it("rejects a workflow persistence request without an exact machine publisher proof", async () => {
        const verifyPublisher = vi.fn(async () => null);
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            defaultRequest: { userId: "account-1" },
            registerRoutes(app) {
                registerWorkflowRunStorageRoutes(app as never, { verifyPublisher });
            },
        });

        const { reply } = await route.invoke({
            body: { operation: "recovery.list", publisherMachineId: "machine-1", pageByteLimit: 4096 },
        });

        // The proof names its own computer; the route compares that computer's Account with the caller.
        expect(verifyPublisher).toHaveBeenCalledWith(expect.objectContaining({
            accountId: null, expectedMachineId: "machine-1",
            path: "/v3/automations/runs/workflow-storage",
            required: true,
        }));
        expect(reply.statusCode).toBe(401);
    });

    it.each(["api_token", "account_directory", "ephemeral_session_runner", undefined, "unknown"])("denies Account storage to restricted or missing credential provenance %s", async (authTokenKind) => {
        const verifyPublisher = vi.fn(async () => null);
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            defaultRequest: { userId: "account-1", authTokenKind },
            registerRoutes(app) {
                // This case tests absent stamped provenance; the default auth fixture supplies Account provenance.
                app.authenticate.mockImplementation(() => undefined);
                registerWorkflowRunStorageRoutes(app as never, { verifyPublisher });
            },
        });
        const { reply } = await route.invoke({ body: { operation: "get", runId: "run-1" } });
        expect(reply.statusCode).toBe(401);
        expect(verifyPublisher).not.toHaveBeenCalled();
        const spoofedPublisher = await route.invoke({ body: { operation: "get", runId: "run-1", publisherMachineId: "machine-1" } });
        expect(spoofedPublisher.reply.statusCode).toBe(401);
        expect(verifyPublisher).not.toHaveBeenCalled();
    });

    it("consumes verified external Action read admission without a second publisher proof", async () => {
        const verifyPublisher = vi.fn(async () => null);
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            defaultRequest: { userId: "account-1", authTokenKind: "api_token", externalActionExecutionAuthorized: true,
                externalActionInputConstraints: { models: null, permissionModes: null } },
            registerRoutes(app) { registerWorkflowRunStorageRoutes(app as never, { verifyPublisher }); },
        });
        // Home already verified the signed request at ingress (docs/actions.md).
        // A storage failure must remain a storage refusal, not new publisher admission.
        for (const publisher of [{}, { publisherMachineId: "machine-1" }]) {
            vi.mocked(db.$transaction).mockRejectedValueOnce(new TransactionDeadlineExceededError(new Error("private database detail")));
            const { reply, response } = await route.invoke({ body: { operation: "get", runId: "run-1", ...publisher } });
            expect(reply.statusCode).toBe(503);
            expect(response).toEqual({ error: "database_transaction_timeout" });
            expect(verifyPublisher).not.toHaveBeenCalled();
        }
    });

    it("accepts strict Account read and control shapes without a Machine while retaining worker shapes", () => {
        const route = createRouteTestBuilder({
            method: "POST", path: "/v3/automations/runs/workflow-storage",
            registerRoutes(app) { registerWorkflowRunStorageRoutes(app as never); },
        });
        const schema = (getRouteEntry(route.app, "POST", "/v3/automations/runs/workflow-storage").opts.schema as { body: { safeParse(value: unknown): { success: boolean } } }).body;
        const operations = [
            { operation: "get", runId: "run-1" },
            { operation: "wait", runId: "run-1" },
            { operation: "wait", runId: "run-1", conditions: ["terminal", "attention"], timeoutSeconds: 0 },
            { operation: "list", request: {}, pageByteLimit: 4096 },
            { operation: "invocations.list", runId: "run-1", pageByteLimit: 4096 },
            { operation: "invocations.get", runId: "run-1", invocationId: "row-1" },
            { operation: "invocations.current", runId: "run-1", parentRecordId: "root", memberOrdinal: "0" },
            ...["pause", "resume", "cancel", "delete"].map((operation) => ({ operation, runId: "run-1", expectedRevision: 0 })),
        ];
        for (const operation of operations) {
            expect(schema.safeParse(operation).success).toBe(true);
            expect(schema.safeParse({ ...operation, publisherMachineId: "machine-1" }).success).toBe(true);
            expect(schema.safeParse({ ...operation, authorized: true }).success).toBe(false);
        }
        for (const conditions of [[], ["terminal", "terminal"], ["needs_attention"]]) {
            expect(schema.safeParse({ operation: "wait", runId: "run-1", conditions }).success).toBe(false);
        }
        // Only the host owns the authored deadline; the storage read accepts
        // its deadline-expired marker, never a server-side waiting budget.
        expect(schema.safeParse({ operation: "wait", runId: "run-1", timeoutSeconds: 1 }).success).toBe(false);
        expect(schema.safeParse({ operation: "recovery.list", pageByteLimit: 4096 }).success).toBe(false);
        expect(schema.safeParse({ operation: "recovery.list", publisherMachineId: "machine-1", runId: "run-1", pageByteLimit: 4096 }).success).toBe(true);
        expect(schema.safeParse({ operation: "recovery.list", publisherMachineId: "machine-1", runId: "", pageByteLimit: 4096 }).success).toBe(false);
    });

    it("admits only direct Workflow origins at the internal storage boundary", () => {
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            registerRoutes(app) {
                registerWorkflowRunStorageRoutes(app as never);
            },
        });
        const bodySchema = getRouteEntry(
            route.app,
            "POST",
            "/v3/automations/runs/workflow-storage",
        ).opts.schema as { body: { safeParse(value: unknown): { success: boolean } } };
        const common = {
            operation: "admit",
            publisherMachineId: "machine-1",
            runId: "7be4d65c-d3b7-4868-a416-b18d9ee29c1c",
            machineId: "machine-1",
            accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
            acceptedEnvelope: "sealed",
        };

        expect(bodySchema.body.safeParse({
            ...common,
            origin: { kind: "direct" },
        }).success).toBe(true);
        expect(bodySchema.body.safeParse({
            ...common,
            origin: { kind: "automation", automationId: "automation-1" },
        }).success).toBe(false);
    });

    it("accepts only an exact nonnegative direct-member slot lookup", () => {
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            registerRoutes(app) {
                registerWorkflowRunStorageRoutes(app as never);
            },
        });
        const bodySchema = getRouteEntry(
            route.app,
            "POST",
            "/v3/automations/runs/workflow-storage",
        ).opts.schema as { body: { safeParse(value: unknown): { success: boolean } } };
        const exact = {
            operation: "invocations.current",
            publisherMachineId: "machine-1",
            runId: "run-1",
            parentRecordId: "parent-1",
            memberOrdinal: "499",
        };

        expect(bodySchema.body.safeParse(exact).success).toBe(true);
        expect(bodySchema.body.safeParse({ ...exact, memberOrdinal: "-1" }).success).toBe(false);
        expect(bodySchema.body.safeParse({ ...exact, cursor: "page-scan" }).success).toBe(false);
        expect(bodySchema.body.safeParse({ operation: "invocations.list", runId: "run-1", parentRecordId: null,
            memberOrdinal: "0", progressEnvelopes: true, pageByteLimit: 4096 }).success).toBe(true);
    });

    it("admits the internal progress-envelope sidecar request only as a literal opt-in", () => {
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            registerRoutes(app) {
                registerWorkflowRunStorageRoutes(app as never);
            },
        });
        const bodySchema = getRouteEntry(
            route.app,
            "POST",
            "/v3/automations/runs/workflow-storage",
        ).opts.schema as { body: { safeParse(value: unknown): { success: boolean } } };
        const history = { operation: "invocations.list", publisherMachineId: "machine-1", runId: "run-1", pageByteLimit: 4096 };

        expect(bodySchema.body.safeParse(history).success).toBe(true);
        expect(bodySchema.body.safeParse({ ...history, progressEnvelopes: true }).success).toBe(true);
        expect(bodySchema.body.safeParse({ ...history, progressEnvelopes: false }).success).toBe(false);
        expect(bodySchema.body.safeParse({ operation: "get", runId: "run-1", includeUsage: true }).success).toBe(true);
        expect(bodySchema.body.safeParse({ operation: "get", runId: "run-1", includeUsage: false }).success).toBe(false);
    });

    it("rejects direct admission when the authenticated publisher is not the target Machine", async () => {
        const verifyPublisher = vi.fn(async () => ({
            machineId: "publisher-machine",
            installationId: "installation-1",
            requestNonce: "nonce-1",
            proofExpiresAt: new Date("2026-09-19T12:00:00.000Z"),
        }));
        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v3/automations/runs/workflow-storage",
            defaultRequest: { userId: "account-1" },
            registerRoutes(app) {
                registerWorkflowRunStorageRoutes(app as never, { verifyPublisher });
            },
        });

        const { reply, response } = await route.invoke({
            body: {
                operation: "admit",
                publisherMachineId: "publisher-machine",
                runId: "7be4d65c-d3b7-4868-a416-b18d9ee29c1c",
                origin: { kind: "direct" },
                machineId: "target-machine",
                accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                acceptedEnvelope: "sealed",
            },
        });

        expect(reply.statusCode).toBe(422);
        expect(response).toEqual({ error: "target_unavailable" });
    });
});
