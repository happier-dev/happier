import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import axios from "axios";
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import tweetnacl from "tweetnacl";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1, EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1,
    MANAGED_POLICY_PROOF_HEADER } from "@happier-dev/protocol/actions/externalActionHttpTransportV1";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { deriveMachineInstallationMlDsa65PublicKey } from "@happier-dev/protocol/machines/identity/installationSignature";
import { createReviewCommentPrincipalSigningInputV1, REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentPrincipalHeaderV1Schema,
    stringifyReviewCommentPrincipalCanonicalJsonV1, type ReviewCommentPrincipalHeaderV1 } from "@happier-dev/protocol/reviews/comments/actions";

import { createFakeRouteApp, createReplyStub, getRouteHandler } from "@/app/api/testkit/routeHarness";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { enableExternalActionHttpBody } from "@/app/api/utils/externalActionHttpBody";
import { runWithServerHttpBaseUrl } from "../../../../../cli/src/api/client/serverHttpBaseUrl";
import { createCliReviewCommentActionExecutorFromCredentials } from "../../../../../cli/src/agent/reviews/comments/executor";
import { createReviewCommentOperations } from "./operations";
import { registerReviewCommentRoutes } from "./routes";
import { createInMemoryReviewCommentStore } from "./store";

// Prisma is the persistent database boundary. The command line makes each proof and the real route checks it.
const database = vi.hoisted(() => ({
    account: { findUnique: vi.fn() },
    automationRun: { findFirst: vi.fn() },
    machine: { findFirst: vi.fn() },
    workflowRunInvocation: { findFirst: vi.fn() },
    session: { findUnique: vi.fn() },
    teamMembership: { findFirst: vi.fn() },
}));
vi.mock("@/storage/db", () => ({ db: database }));
vi.mock("@/storage/prisma", async importOriginal => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

const ownKeys = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const otherKeys = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(8));
const workflowScope = { actionRequestId: "run-1/logical-1/0", invocationId: "invocation-1",
    sessions: [{ serverId: "home", sessionId: "session-1" }] };
const previousAdapter = axios.defaults.adapter;

beforeEach(() => {
    database.account.findUnique.mockResolvedValue({ publicKey: null, seq: 1, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null });
    database.automationRun.findFirst.mockResolvedValue({ originSessionId: null, claimedByMachineId: "machine-1", workflowCustodyState: "pending",
        state: "running", assignments: [{ machineId: "machine-1", admittedMachineInstallationId: "installation-1" }] });
    database.machine.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => {
        const own = where.id === "machine-1";
        return { installationId: own ? "installation-1" : "installation-2", revokedAt: null, replacedByMachineId: null,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey((own ? ownKeys : otherKeys).secretKey) };
    });
    database.workflowRunInvocation.findFirst.mockResolvedValue({ parentRecordId: null, memberOrdinal: 0, attempt: 0, lifecycle: "active" });
    database.session.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        ({ id: where.id, accountId: "user-1", account: { status: "active" }, grants: [], primaryTeamId: null }));
    database.teamMembership.findFirst.mockResolvedValue(null);
});
afterEach(() => { axios.defaults.adapter = previousAdapter; vi.useRealTimers(); vi.resetAllMocks(); });

function createCommandLine(params: Readonly<{ keys?: tweetnacl.SignKeyPair; machineId?: string; installationId?: string }> = {}) {
    return createCliReviewCommentActionExecutorFromCredentials({
        credentials: { token: "token-1", encryption: null },
        resolveAccountId: () => "user-1",
        resolveAccountStorage: async () => ({ mode: "plain", material: null,
            admittedWritePolicy: admitAccountWritePolicy({ mode: "plain", accountScopedWriteV2At: null }) }),
        resolvePrincipalSigningContext: async () => ({ machineId: params.machineId ?? "machine-1", installationId: params.installationId ?? "installation-1",
            privateKeyBase64Url: Buffer.from((params.keys ?? ownKeys).secretKey).toString("base64url") }),
    });
}

/** Reads the comments of one Session through the command line's own executor and returns the author it sent. */
async function makeHeader(params?: Parameters<typeof createCommandLine>[0]): Promise<string> {
    let header: string | undefined;
    axios.defaults.adapter = async config => {
        header = decodeExternalActionHttpBodyV1(JSON.parse(String(config.data)))?.headers[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
        return { data: { items: [], cursor: null }, status: 200, statusText: "OK", headers: {}, config };
    };
    await createCommandLine(params)("reviews.comments.list", { sessionId: "session-1" },
        { principal: { actor: { kind: "workflow", runId: "run-1" }, workflowScope } });
    if (!header) throw new Error("The command line sent no author header");
    return header;
}

function changeHeader(header: string, change: (value: ReviewCommentPrincipalHeaderV1) => unknown): string {
    const value = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
    return Buffer.from(JSON.stringify(change(value)), "utf8").toString("base64url");
}

async function read(header: string): Promise<unknown> {
    const app = createFakeRouteApp();
    registerReviewCommentRoutes(app as any, { operations: createReviewCommentOperations(createInMemoryReviewCommentStore(), {
        now: Date.now, createId: prefix => `${prefix}-1` }) });
    return await getRouteHandler(app, "GET", "/v1/reviews/comments")({ userId: "user-1", authAuthority: "present_user" as const,
        headers: { [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: header }, query: { sessionId: "session-1" } }, createReplyStub());
}

const refused = { error: "review_comment_permission_denied" };

it("accepts the author the computer signed and refuses another author, Run or computer", async () => {
    const header = await makeHeader();
    expect(await read(header)).toMatchObject({ items: [], cursor: null });

    expect(await read(changeHeader(header, ({ workflowScope: _scope, ...value }) =>
        ({ ...value, actor: { kind: "agent", agentId: "claude", sessionId: "session-1" } })))).toMatchObject(refused);
    expect(await read(changeHeader(header, value => ({ ...value, actor: { kind: "workflow", runId: "run-2" } })))).toMatchObject(refused);
    // Another computer of the same Account speaks for this Run, under its own name and under the Run's computer's name.
    expect(await read(await makeHeader({ keys: otherKeys, machineId: "machine-2", installationId: "installation-2" }))).toMatchObject(refused);
    expect(await read(await makeHeader({ keys: otherKeys }))).toMatchObject(refused);
});

it("refuses a proof made with the computer's old key", async () => {
    const header = await makeHeader();
    const signWithOldKey = (alg: string) => changeHeader(header, value => {
        const { signatureBase64Url: _signature, ...proof } = value.proof!;
        const signed = createReviewCommentPrincipalSigningInputV1({ ...value, proof: { ...proof, alg: alg as typeof proof.alg } });
        return { ...value, proof: { ...proof, alg,
            signatureBase64Url: Buffer.from(tweetnacl.sign.detached(signed, ownKeys.secretKey)).toString("base64url") } };
    });
    expect(await read(signWithOldKey("ed25519-machine-installation-v1"))).toMatchObject(refused);
    expect(await read(signWithOldKey("ml-dsa-65-machine-installation-v1"))).toMatchObject(refused);
});

it("accepts a proof for five minutes and no longer", async () => {
    const signedAt = Date.UTC(2027, 0, 1);
    vi.useFakeTimers({ toFake: ["Date"], now: signedAt });
    const header = await makeHeader();
    vi.setSystemTime(signedAt + 5 * 60_000);
    expect(await read(header)).toMatchObject({ items: [], cursor: null });
    vi.setSystemTime(signedAt + 5 * 60_000 + 1);
    expect(await read(header)).toMatchObject(refused);
});

/** The real comment routes behind the real request restoring; only the sign-in check is a stand-in. */
async function startHome() {
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    const requests: Array<{ sent: IncomingHttpHeaders; restored: IncomingHttpHeaders; authorized: unknown }> = [];
    enableSchemaValidation(app);
    app.addHook("onRequest", async request => {
        requests.push({ sent: { ...request.headers }, restored: request.headers, authorized: undefined });
    });
    enableExternalActionHttpBody(app);
    app.decorate("authenticate", async request => {
        request.userId = "user-1";
        request.authAuthority = "present_user";
        requests.at(-1)!.authorized = request.externalActionExecutionAuthorized;
    });
    let ids = 0;
    registerReviewCommentRoutes(app, { operations: createReviewCommentOperations(createInMemoryReviewCommentStore(), {
        now: Date.now, createId: prefix => `${prefix}-${++ids}` }) });
    onTestFinished(() => app.close());
    return { app, requests, url: await app.listen({ port: 0, host: "127.0.0.1" }) };
}

const wideScope = { ...workflowScope, sessions: Array.from({ length: 40 }, (_, index) =>
    ({ serverId: "home", sessionId: `session-${index + 1}` })) };
const wideAuthor = { actor: { kind: "workflow" as const, runId: "run-1" }, workflowScope: wideScope };

it("carries an author with forty Sessions outside the request head for a list read and a single comment", async () => {
    const home = await startHome();
    const execute = createCommandLine();
    // The ordinary proof is opaque here; its own checks live with the sign-in check.
    const ordinaryProof = Object.fromEntries(EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1
        .filter(name => name !== MANAGED_POLICY_PROOF_HEADER && name !== REVIEW_COMMENT_PRINCIPAL_HEADER_V1).map(name => [name, "synthetic-proof"]));
    const workspace = { machineId: "machine-1", path: "/repo" };
    const finding = { sessionId: "session-40", workspace, runId: "review-1", engineId: "claude", findingIdentity: "a".repeat(64),
        anchor: { kind: "file", filePath: "a.ts" }, snapshot: { kind: "none", capturedAt: 1 }, body: "Check this path.", clientMutationId: "mutation-1" };
    const currentIntent = { v: 1 as const, kind: "review_findings_materialization" as const, actionId: "reviews.comments.create" as const,
        effectBodySha256Base64Url: createHash("sha256").update(stringifyReviewCommentPrincipalCanonicalJsonV1(finding)).digest("base64url"),
        sessionId: "session-40", workflowRunId: "run-1", runId: "review-1", callId: "call-1", agentId: "claude", workspace };
    await runWithServerHttpBaseUrl(home.url, async () => {
        await expect(execute("reviews.comments.create", finding, { principal: { ...wideAuthor, currentIntent } })).resolves.toMatchObject({ comment: { body: "Check this path." } });
        await expect(execute("reviews.comments.list", { sessionId: "session-40" }, { principal: wideAuthor }))
            .resolves.toMatchObject({ items: [{ body: "Check this path." }] });
        await expect(execute("reviews.comments.list", { sessionId: "session-40" },
            { principal: wideAuthor, authorizationHeaders: async () => ordinaryProof })).resolves.toMatchObject({ items: [{ body: "Check this path." }] });
    });

    expect(home.requests.map(({ sent }) => sent[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1])).toEqual(["v1", "get-v1", "get-v1"]);
    for (const { sent, restored, authorized } of home.requests) {
        for (const name of EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1) expect(sent[name]).toBeUndefined();
        expect(sent[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]).toBeUndefined();
        expect(Object.entries(sent).join().length).toBeLessThan(1024);
        // The author alone is over what a proxy commonly allows for one header line.
        expect(String(restored[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]).length).toBeGreaterThan(8 * 1024);
        expect(authorized).toBeUndefined();
    }
});

it("refuses an author sent in the head and in the body of one request", async () => {
    const home = await startHome();
    const header = await makeHeader();
    const send = (headers: Record<string, string>) => home.app.inject({ method: "POST", url: "/v1/reviews/comments?sessionId=session-1",
        headers: { [EXTERNAL_ACTION_HTTP_BODY_HEADER_V1]: "get-v1", ...headers },
        payload: { v: 1, authorization: { reviewCommentPrincipal: header } } });
    expect((await send({})).statusCode).toBe(200);
    expect((await send({ [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: header })).statusCode).toBe(400);
});
