import { API_TOKEN_FULL_GRANT_V1, decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { ExternalActionServerPrincipalV1Schema } from "@happier-dev/protocol/actions/externalActionApi";
import type { ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import type { SessionStatusResult } from "@happier-dev/protocol/sessions/control/contract";
import { ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountApiTokens";
import { randomBytes, randomUUID } from "node:crypto";

import { prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import { MCP_EVENTS_EXTENSION_ID, MCP_SUBSCRIPTION_ID_META_KEY } from "@happier-dev/protocol/mcp/protocol2026V1";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startSocket } from "@/app/api/socket";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/eventRouter";
import { createStandardWebhooksHmacVerifierV1 } from "@/app/plugins/webhooks/verifiers/catalog";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { deleteSessionAccessGrantInTx, putSessionAccessGrantInTx } from "@/app/session/access/sessionAccessGrantService";
import { applySessionTurnMutation, updateSessionAgentState } from "@/app/session/sessionWriteService";
import { cancelWorkflowRun } from "@/app/workflows/workflowRunService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

import { registerAccountApiTokenManagementRoutes } from "../auth/registerAccountApiTokenManagementRoutes";
import { registerSessionDeleteRoute } from "../session/registerSessionDeleteRoute";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from "./remoteMcpTestWire";

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-remote-mcp-events-", initAuth: true, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

const authentication = createPresentUserSessionAccessAuthentication();
const WEBHOOK_URL = "https://receiver.example/hook";
const secret = `whsec_${randomBytes(32).toString("base64")}`;

type Delivery = Readonly<{ headers: Record<string, string>; body: string; json: Record<string, any> }>;

/** The computer that can open the content, and the assistant's public address: the two network boundaries. */
let computerOnline: boolean;
let pendingRequests: NonNullable<SessionStatusResult["pendingRequests"]>;
let readTriggeringPendingRequest: ((input: unknown) => (typeof pendingRequests)[number] | undefined) | undefined;
let beforeMachineRead: ((sessionId: string) => Promise<void>) | undefined;
let readMachineTranscript: ((sessionId: string, input: unknown) =>
    Promise<Array<{ id: string; text: string; truncated: boolean }>>) | undefined;
let deliveries: Delivery[];
let answers: number[];
let echo: boolean;
let verifications: number;
let runResult: string;
const dispatch: ExternalActionDaemonDispatcher = async ({ actionId, envelope, principal }) => {
    // The real dispatcher signs exactly these facts and refuses any other field.
    ExternalActionServerPrincipalV1Schema.parse(principal);
    if (!computerOnline) return { kind: "unavailable" } as never;
    if (actionId === "session.status.get" && envelope.target?.kind === "session") {
        await beforeMachineRead?.(envelope.target.sessionId);
    }
    const triggeringPendingRequest = actionId === "session.status.get" && "input" in envelope
        ? readTriggeringPendingRequest?.(envelope.input)
        : undefined;
    const result = actionId === "session.status.get" ? { session: { title: "Release plan" }, pendingRequests,
        ...(triggeringPendingRequest ? { triggeringPendingRequest } : {}) }
        : actionId === "session.transcript.get" ? {
            items: readMachineTranscript && envelope.target?.kind === "session" && "input" in envelope
                ? await readMachineTranscript(envelope.target.sessionId, envelope.input)
                : [{ id: "m1", text: "All tests pass.", truncated: false }],
        }
            : { run: { state: "cancelled" }, result: runResult };
    return { kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({
        v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result },
    }) };
};
const receiver: typeof fetch = async (_url, init) => {
    const body = String(init?.body);
    const json = JSON.parse(body);
    if (json.type === "verification") {
        verifications += 1;
        return Response.json({ challenge: echo ? json.challenge : "other" });
    }
    deliveries.push({ headers: init?.headers as Record<string, string>, body, json });
    return new Response(null, { status: answers.shift() ?? 200 });
};

function createApp() {
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app as never);
    Object.assign(app, { disconnectApiTokenSockets: (ids: readonly string[]) => eventRouter.disconnectApiTokenSockets(ids) });
    registerAccountApiTokenManagementRoutes(app as never);
    registerSessionDeleteRoute(app as never);
    registerRemoteMcpRoutes(app as never, { dispatch, events: { fetch: receiver } });
    return app;
}

let app: ReturnType<typeof createApp>;
let owner: Awaited<ReturnType<typeof connect>>;
beforeEach(async () => {
    computerOnline = true;
    runResult = "Stopped early";
    beforeMachineRead = undefined;
    readMachineTranscript = undefined;
    readTriggeringPendingRequest = input => {
        if (typeof input !== "object" || input === null || !("pendingRequest" in input)) return undefined;
        const selector = input.pendingRequest;
        return typeof selector === "object" && selector !== null && "requestId" in selector && "turnId" in selector
            ? pendingRequests.find(request => request.requestId === selector.requestId && request.turnId === selector.turnId)
            : undefined;
    };
    pendingRequests = [{ requestId: "ask", turnId: "t1", kind: "user_action", tool: "question", arguments: { question: "Ship it?" } }];
    deliveries = [];
    answers = [];
    echo = true;
    verifications = 0;
    app = createApp();
    owner = await connect();
});
afterEach(async () => {
    vi.useRealTimers();
    await app.close();
});

async function connect(input?: Readonly<{ accountId: string; grant: ApiTokenGrantV1; parentTokenId?: string }>) {
    const accountId = input?.accountId ?? (await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })).id;
    const pat = await auth.createApiToken({ accountId, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(accountId, "Assistant"), grant: input?.grant,
        ...(input?.parentTokenId ? { parentTokenId: input.parentTokenId, expiresAt: new Date(Date.now() + 60_000) } : {}),
    });
    const call = async (method: string, params: Record<string, unknown> = {}, home = app) => {
        const response = await home.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
            headers: { authorization: `Bearer ${pat.token}` }, payload: { jsonrpc: "2.0", id: 1, method, params } }));
        return readRemoteMcpTestResponse(response) as { result?: any; error?: any };
    };
    return { accountId, ...pat, call,
        subscribe: (name: string, args?: Record<string, unknown>, delivery: object = { mode: "webhook", url: WEBHOOK_URL, secret }) =>
            call("events/subscribe", { name, ...(args ? { arguments: args } : {}), delivery }) };
}

async function revoke(target: typeof owner) {
    const signIn = await auth.createToken(target.accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
    const response = await app.inject({
        method: "POST", url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
        headers: { authorization: `Bearer ${signIn}` },
        payload: { tokenId: target.tokenId },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ revoked: true });
}

async function createSession(accountId: string) {
    const { id } = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", active: true } });
    let observedAt = Date.now();
    const turn = async (action: string, turnId: string, finalAssistantMessageSeq?: number | null) => expect(await applySessionTurnMutation({
        actorUserId: accountId, authentication, mutation: {
            v: 1, sessionId: id, turnId, action, mutationId: randomUUID(), observedAt: observedAt++,
            ...(finalAssistantMessageSeq === undefined ? {} : {
                transcriptAnchors: {
                    finalAssistantMessageSeq,
                    ...(finalAssistantMessageSeq === null ? {} : {
                        startSeqInclusive: finalAssistantMessageSeq, endSeqInclusive: finalAssistantMessageSeq,
                    }),
                },
            }),
        },
    })).toMatchObject({ ok: true });
    const answer = async (seq: number, text: string) => {
        const { id: messageId } = await db.sessionMessage.create({
            data: { sessionId: id, seq, messageRole: "agent", content: { t: "plain", v: { role: "agent", content: text } } },
        });
        return { id: messageId, text, truncated: false };
    };
    let agentStateVersion = 0;
    const ask = async (turnId: string, occurrence: Record<string, unknown> = {}) => {
        const isPermission = occurrence.requestKind === "permission";
        expect(await updateSessionAgentState({ actorUserId: accountId, sessionId: id,
            expectedVersion: agentStateVersion, agentStateCiphertext: JSON.stringify({ write: agentStateVersion++ }),
            pendingPermissionRequestCount: isPermission ? 1 : 0, pendingUserActionRequestCount: isPermission ? 0 : 1,
            userActionRequiredOccurrences: [{ requestId: "ask", sourceTurnId: turnId, requestKind: "user_action", occurredAt: Date.now(), ...occurrence }],
        })).toMatchObject({ ok: true });
    };
    const clearRequests = async () => {
        expect(await updateSessionAgentState({
            actorUserId: accountId, sessionId: id,
            expectedVersion: agentStateVersion, agentStateCiphertext: JSON.stringify({ write: agentStateVersion++ }),
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
        })).toMatchObject({ ok: true });
    };
    return { id, turn, answer, ask, clearRequests };
}

async function openStream(address: string, sessionId?: string, name = "session.finished", token = owner.token) {
    const { headers, payload } = remoteMcpTestRequest({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 7, method: "events/stream", params: { name, ...(sessionId ? { arguments: { sessionId } } : {}) } } });
    const closing = new AbortController();
    const response = await fetch(`${address}/mcp`, { method: "POST", signal: closing.signal,
        headers: { ...headers as Record<string, string>, "content-type": "application/json" }, body: JSON.stringify(payload) });
    const messages: Record<string, any>[] = [];
    let ended = false;
    const reading = (async () => {
        if (response.headers.get("content-type")?.includes("application/json")) {
            messages.push(await response.json() as Record<string, unknown>);
            ended = true;
            return;
        }
        let pending = "";
        for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
            pending += chunk;
            const lines = pending.split("\n");
            pending = lines.pop()!;
            messages.push(...lines.filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))));
        }
        ended = true;
    })().catch(() => undefined);
    return {
        messages,
        get ended() { return ended; },
        async close() {
            closing.abort();
            await reading;
        },
    };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 200));

describe("events a connected assistant subscribes to", () => {
    it("tells an assistant what a Session asks and what its Agent answered", async () => {
        const discovered = await owner.call("server/discover");
        expect(discovered.result.capabilities.extensions).toEqual({ [MCP_EVENTS_EXTENSION_ID]: {}, ...discovered.result.capabilities.extensions });
        const listed = await owner.call("events/list");
        expect(listed.result.events).toHaveLength(3);
        for (const event of listed.result.events) {
            expect(event).toMatchObject({ delivery: ["push", "webhook"], inputSchema: { type: "object" }, payloadSchema: { type: "object" } });
        }

        const session = await createSession(owner.accountId);
        const stranger = await createSession((await connect()).accountId);
        for (const name of ["session.needs_you", "session.finished"]) {
            const { result } = await owner.subscribe(name);
            expect(result).toMatchObject({ resultType: "complete", id: expect.any(String), cursor: null, truncated: false });
            expect(Date.parse(result.refreshBefore)).toBeGreaterThan(Date.now());
        }
        for (const { turn, ask } of [stranger, session]) {
            await turn("begin", "t1");
            await ask("t1");
        }
        await vi.waitFor(() => expect(deliveries).toHaveLength(1));
        const { headers, body, json } = deliveries[0]!;
        expect(json).toMatchObject({ name: "session.needs_you", eventId: expect.any(String), cursor: null, data: {
            sessionId: session.id, turnId: "t1", requestId: "ask",
            status: { session: { title: "Release plan" }, pendingRequests: [{ arguments: { question: "Ship it?" } }] },
            answer: { id: "m1", text: "All tests pass." },
        } });
        // Clients shorten long events, so what the person needs comes first.
        expect(Object.keys(json.data).slice(-2)).toEqual(["status", "answer"]);
        expect(Object.keys(json.data.status)[0]).toBe("pendingRequests");
        expect(new URL(json.data.url)).toMatchObject({ pathname: expect.stringMatching(new RegExp(`/session/${session.id}$`, "u")) });
        const verifier = createStandardWebhooksHmacVerifierV1({ secret, request: { headers, now: new Date() },
            idHeader: "webhook-id", timestampHeader: "webhook-timestamp" });
        verifier.update(Buffer.from(body));
        expect(verifier.verify(headers["webhook-signature"])).toBe(true);

        await session.answer(1, "All tests pass.");
        await session.clearRequests();
        pendingRequests = [];
        await session.turn("complete", "t1", 1);
        await session.turn("begin", "t2");
        await session.turn("cancel", "t2");
        await vi.waitFor(() => expect(deliveries).toHaveLength(3));
        expect(Object.keys(deliveries[1]!.json.data).slice(-2)).toEqual(["answer", "status"]);
        expect(deliveries.slice(1).map(({ json }) => [json.name, json.data.turnId, json.data.outcome]))
            .toEqual([["session.finished", "t1", "completed"], ["session.finished", "t2", "stopped"]]);
    });

    it.each(["answered", "unanswered"] as const)("sends only the %s finished turn's answer after a later turn answers", async (earlier) => {
        const session = await createSession(owner.accountId);
        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const stream = await openStream(address, session.id);
        const laterAnswerReady = Promise.withResolvers<void>();
        const transcript: Array<{ id: string; text: string; truncated: boolean }> = [];
        readMachineTranscript = async (_sessionId, input) => {
            await laterAnswerReady.promise;
            if (typeof input === "object" && input !== null && "messageId" in input) {
                return transcript.filter(message => message.id === input.messageId);
            }
            return transcript.slice(-1);
        };
        try {
            expect((await owner.subscribe("session.finished", { sessionId: session.id })).error).toBeUndefined();
            await session.turn("begin", "earlier");
            const earlierAnswer = earlier === "answered" ? await session.answer(1, "Answer from the earlier turn") : undefined;
            if (earlierAnswer) transcript.push(earlierAnswer);
            await session.turn("complete", "earlier", earlierAnswer ? 1 : null);
            await session.turn("begin", "later");
            const laterAnswer = await session.answer(2, "Answer from the later turn");
            transcript.push(laterAnswer);
            laterAnswerReady.resolve();
            await session.turn("complete", "later", 2);

            await vi.waitFor(() => {
                expect(deliveries).toHaveLength(2);
                expect(stream.messages).toHaveLength(3);
            });
            for (const events of [deliveries.map(({ json }) => json), stream.messages.slice(1).map(message => message.params)]) {
                const earlierEvent = events.find(event => event.data.turnId === "earlier");
                const laterEvent = events.find(event => event.data.turnId === "later");
                expect(earlierEvent).toBeDefined();
                if (earlierAnswer) expect(earlierEvent.data.answer).toEqual(earlierAnswer);
                else expect(earlierEvent.data).not.toHaveProperty("answer");
                expect(laterEvent?.data.answer).toEqual(laterAnswer);
            }
        } finally {
            laterAnswerReady.resolve();
            await stream.close();
        }
    });

    it("tells of the next question under a reused request ID once, and which question an answer belongs to", async () => {
        const session = await createSession(owner.accountId);
        await owner.subscribe("session.needs_you");
        const stream = await openStream(await app.listen({ port: 0, host: "127.0.0.1" }), session.id, "session.needs_you");
        const question = { followEvent: { kind: "needs_you", type: "decision", mode: "wait", handling: "person" } };
        try {
            await session.turn("begin", "t1");
            await session.ask("t1", { ...question, occurredAt: 100 });
            await vi.waitFor(() => expect(deliveries).toHaveLength(1));
            await session.ask("t1", { ...question, occurredAt: 200 });
            // Both reach Home once more, the first one late.
            await session.ask("t1", { ...question, occurredAt: 200 });
            await session.ask("t1", { ...question, occurredAt: 100 });
            await session.ask("t1", { requestId: "plan", planProposed: true, occurredAt: 300, followEvent: { kind: "needs_you", type: "decision" } });
            const pushed = () => stream.messages.filter(({ method }) => method === "notifications/events/event").map(({ params }) => params);
            await vi.waitFor(() => { expect(deliveries.length).toBeGreaterThanOrEqual(3); expect(pushed().length).toBeGreaterThanOrEqual(3); });
            await settle();
            for (const events of [deliveries.map(({ json }) => json), pushed()]) {
                expect(events.map(({ data }) => [data.requestId, data.requestCreatedAt]).sort())
                    .toEqual([["ask", 100], ["ask", 200], ["plan", undefined]]);
                expect(new Set(events.map(({ eventId }) => eventId)).size).toBe(3);
                expect(events.some(({ data }) => "askedAt" in data)).toBe(false);
            }
        } finally {
            await stream.close();
        }
    });

    it("delivers each permission once when the same turn reuses a request ID", async () => {
        const session = await createSession(owner.accountId);
        await owner.subscribe("session.needs_you", { sessionId: session.id });
        const stream = await openStream(await app.listen({ port: 0, host: "127.0.0.1" }), session.id, "session.needs_you");
        const notice = { requestId: "approve", requestKind: "permission", followEvent: { kind: "needs_you", type: "approval" } };
        const first = { requestId: notice.requestId, turnId: "t1", kind: "permission" as const, tool: "Bash", arguments: { command: "pwd" } };
        const second = { ...first, arguments: { command: "ls" } };
        const showOpenPermission = (request: typeof first, occurredAt: number) => {
            pendingRequests = [request];
            readTriggeringPendingRequest = input => {
                expect(input).toMatchObject({
                    sessionId: session.id,
                    pendingRequest: { requestId: request.requestId, turnId: request.turnId },
                });
                const selector = (input as { pendingRequest: { requestCreatedAt?: number } }).pendingRequest;
                return selector.requestCreatedAt === occurredAt ? request : undefined;
            };
        };
        const pushed = () => stream.messages.filter(({ method }) => method === "notifications/events/event").map(({ params }) => params);
        try {
            await session.turn("begin", "t1");
            showOpenPermission(first, 100);
            await session.ask("t1", { ...notice, occurredAt: 100 });
            await vi.waitFor(() => {
                expect(deliveries).toHaveLength(1);
                expect(pushed()).toHaveLength(1);
            });
            await session.ask("t1", { ...notice, occurredAt: 100 });
            showOpenPermission(second, 200);
            await session.ask("t1", { ...notice, occurredAt: 200 });
            await session.ask("t1", { ...notice, occurredAt: 200 });
            await vi.waitFor(() => {
                expect([deliveries.length, pushed().length]).toEqual([2, 2]);
            });
            await settle();
            for (const events of [deliveries.map(({ json }) => json), pushed()]) {
                expect(events).toHaveLength(2);
                expect(new Set(events.map(({ eventId }) => eventId)).size).toBe(2);
                expect(events.flatMap(({ data }) => data.status.pendingRequests)).toEqual([first, second]);
                for (const { data } of events) {
                    expect(data).not.toHaveProperty("askedAt");
                    expect(data).not.toHaveProperty("requestCreatedAt");
                }
            }
        } finally {
            await stream.close();
        }
    });

    it.each(["wait", undefined] as const)("keeps a replacement question out of the original notice in mode %s", async (mode) => {
        const session = await createSession(owner.accountId);
        await owner.subscribe("session.needs_you", { sessionId: session.id });
        const stream = await openStream(await app.listen({ port: 0, host: "127.0.0.1" }), session.id, "session.needs_you");
        const bothStarted = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        let reads = 0;
        beforeMachineRead = async () => {
            if (++reads === 2) bothStarted.resolve();
            await release.promise;
        };
        const replacement = { ...pendingRequests[0]!, arguments: { question: "Second only?" } };
        readTriggeringPendingRequest = input => {
            // Expected status from a computer which only has the replacement open.
            return JSON.stringify(input) === JSON.stringify({
                sessionId: session.id, pendingRequest: { requestId: "ask", turnId: "t1", requestCreatedAt: 200 },
            }) ? replacement : undefined;
        };
        const notice = { followEvent: { kind: "needs_you", type: "decision", mode, handling: "person" } };
        try {
            await session.turn("begin", "t1");
            await session.ask("t1", { ...notice, occurredAt: 100 });
            await bothStarted.promise;
            pendingRequests = [replacement];
            await session.ask("t1", { ...notice, occurredAt: 200 });
            release.resolve();

            const pushed = () => stream.messages.filter(({ method }) => method === "notifications/events/event").map(({ params }) => params);
            await vi.waitFor(() => {
                expect(deliveries).toHaveLength(2);
                expect(pushed()).toHaveLength(2);
            });
            for (const events of [deliveries.map(({ json }) => json), pushed()]) {
                expect(new Set(events.map(event => event.eventId)).size).toBe(2);
                for (const [index, time] of [100, 200].entries()) {
                    const { data } = events[index]!;
                    expect.soft(data.requestCreatedAt).toBe(mode === "wait" ? time : undefined);
                    expect.soft(data).not.toHaveProperty("askedAt");
                    expect.soft(data.status.pendingRequests).toEqual(time === 100 ? [] : [replacement]);
                }
            }
        } finally {
            release.resolve();
            await stream.close();
        }
    });

    it("keeps a large Run result on an open stream and preserves the Run summary in a signed call", async () => {
        await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.accountId, installationId: randomUUID(), metadata: "opaque", active: true,
            lastActiveAt: new Date(), operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
        } });
        const createRun = () => db.automationRun.create({ data: {
            accountId: owner.accountId, originKind: "direct", causeKind: null, state: "queued",
            scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}",
        } });
        const run = await createRun();
        await owner.subscribe("run.finished");
        const stream = await openStream(await app.listen({ port: 0, host: "127.0.0.1" }), undefined, "run.finished");
        try {
            runResult = "x".repeat(262_144);
            await cancelWorkflowRun({ accountId: owner.accountId, runId: run.id, expectedRevision: 0 });
            await vi.waitFor(() => {
                expect(deliveries).toHaveLength(1);
                expect(stream.messages.find(message => message.params?.data?.runId === run.id)).toBeDefined();
            });
            const streamed = stream.messages.find(message => message.params?.data?.runId === run.id);
            expect.soft(streamed?.params?.data).toMatchObject({ runId: run.id, run: { state: "cancelled" }, result: runResult });
            expect.soft(deliveries[0]!.json.data).toMatchObject({
                runId: run.id, run: { state: "cancelled" }, contentTruncated: true, url: expect.stringContaining(run.id),
            });
            const { body, headers, json } = deliveries[0]!;
            expect(json.data).not.toHaveProperty("result");
            expect(Buffer.byteLength(body)).toBeLessThanOrEqual(262_144);
            const verifier = createStandardWebhooksHmacVerifierV1({ secret, request: { headers, now: new Date() },
                idHeader: "webhook-id", timestampHeader: "webhook-timestamp" });
            verifier.update(Buffer.from(body));
            expect(verifier.verify(headers["webhook-signature"])).toBe(true);

            runResult = "Stopped early";
            const smallRun = await createRun();
            await cancelWorkflowRun({ accountId: owner.accountId, runId: smallRun.id, expectedRevision: 0 });
            await vi.waitFor(() => {
                expect(deliveries).toHaveLength(2);
                expect(stream.messages.find(message => message.params?.data?.runId === smallRun.id)?.params?.data)
                    .toMatchObject({ result: runResult });
            });
            expect(deliveries[1]!.json.data).toMatchObject({ runId: smallRun.id, result: runResult });
            expect(deliveries[1]!.json.data).not.toHaveProperty("contentTruncated");
        } finally {
            await stream.close();
        }
    });

    it("still tells that a Run ended when no computer can open it, and again when the first attempt fails", async () => {
        await owner.subscribe("run.finished");
        const run = await db.automationRun.create({ data: { accountId: owner.accountId, originKind: "direct", causeKind: null, state: "queued",
            scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}" } });
        computerOnline = false;
        answers = [503, 200];
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        await cancelWorkflowRun({ accountId: owner.accountId, runId: run.id, expectedRevision: 0 });
        await vi.waitFor(() => expect(deliveries).toHaveLength(1));
        await vi.waitFor(async () => {
            await vi.advanceTimersByTimeAsync(10_000);
            expect(deliveries).toHaveLength(2);
        });
        expect(deliveries[1]!.body).toBe(deliveries[0]!.body);
        expect(deliveries[1]!.headers["webhook-id"]).toBe(deliveries[0]!.headers["webhook-id"]);
        expect(deliveries[0]!.json.data).toEqual({ runId: run.id, outcome: "cancelled", url: expect.stringContaining(`/workflows/runs/${run.id}`) });
    });

    it.each(["lapse", "renew", "replace"] as const)("settles a delayed webhook retry after %s", async (subscription) => {
        const session = await createSession(owner.accountId);
        const subscribe = () => owner.call("events/subscribe", {
            name: "session.finished",
            delivery: { mode: "webhook", url: WEBHOOK_URL, secret },
            ttlMs: 60_000,
        });
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const start = Date.now();
        const { result } = await subscribe();
        expect(Date.parse(result.refreshBefore)).toBe(start + 60_000);

        const occurrence = { name: "session.finished", accountId: owner.accountId, sessionId: session.id,
            turnId: "t1", occurredAt: start, outcome: "completed" } as const;
        answers = [503, 503, 200];
        eventRouter.receiveMcpEventNotice(occurrence);
        await vi.waitFor(() => expect(deliveries).toHaveLength(1));

        await vi.advanceTimersByTimeAsync(10_000);
        expect(deliveries).toHaveLength(2);
        if (subscription === "renew") {
            await vi.advanceTimersByTimeAsync(start + 50_000 - Date.now());
            expect((await subscribe()).result.id).toBe(result.id);
            expect(verifications).toBe(1);
            await vi.advanceTimersByTimeAsync(21_000);
            expect(deliveries).toHaveLength(3);
            expect(deliveries[2]!.headers["webhook-id"]).toBe(deliveries[0]!.headers["webhook-id"]);
        } else if (subscription === "replace") {
            await vi.advanceTimersByTimeAsync(start + 65_000 - Date.now());
            expect((await subscribe()).result.id).toBe(result.id);
            const firstMessageId = deliveries[0]!.headers["webhook-id"];
            eventRouter.receiveMcpEventNotice(occurrence);
            await vi.waitFor(() => expect(deliveries).toHaveLength(3));
            expect(deliveries[2]!.headers["webhook-id"]).not.toBe(firstMessageId);
            expect(verifications).toBe(2);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(deliveries).toHaveLength(3);
        } else {
            await vi.advanceTimersByTimeAsync(60_000);
            expect(deliveries).toHaveLength(2);
        }
    });

    it("asks nobody for the content of an event when the person set that read to ask first", async () => {
        const actions = { "session.status.get": { approvalRequiredSurfaces: ["mcp"] }, "session.transcript.get": { approvalRequiredSurfaces: ["mcp"] } };
        await db.account.update({ where: { id: owner.accountId }, data: { settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: { v: 1, actions } } }) } });
        const session = await createSession(owner.accountId);
        await owner.subscribe("session.finished");
        await session.turn("begin", "t1");
        await session.turn("complete", "t1");
        await vi.waitFor(() => expect(deliveries).toHaveLength(1));
        expect(deliveries[0]!.json.data).toEqual({ sessionId: session.id, turnId: "t1", outcome: "completed", url: expect.any(String) });
    });

    it("sends to an address only after it confirmed, and only what the connection may read", async () => {
        const other = await connect();
        const foreign = await createSession(other.accountId);
        expect((await owner.subscribe("session.finished", { sessionId: foreign.id })).error.code).toBe(-32024);
        expect((await owner.subscribe("session.renamed")).error.code).toBe(-32023);
        expect((await owner.subscribe("session.finished", {}, { mode: "webhook", url: "http://receiver.example/hook", secret })).error.code).toBe(-32602);
        echo = false;
        expect((await owner.subscribe("session.finished")).error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
        await foreign.turn("begin", "t1");
        await foreign.turn("complete", "t1");
        await settle();
        expect(deliveries).toEqual([]);
    });

    it.each(["named", "all"] as const)("delivers %s computer-granted events only for current Sessions of that computer", async (filter) => {
        const { accountId } = owner;
        const homeId = await getOrCreateServerIdentityId();
        const makeComputer = (host: string) => db.machine.create({ data: {
            id: randomUUID(), accountId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host, platform: "linux", happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"), metadataVersion: 1,
        } });
        const [computerA, computerB] = await Promise.all([makeComputer("A"), makeComputer("B")]);
        const [s1, s2] = await Promise.all([createSession(accountId), createSession(accountId)]);
        const place = async (sessionId: string, computer: typeof computerA) => {
            await db.accessKey.upsert({
                where: { accountId_machineId_sessionId: { accountId, machineId: computer.id, sessionId } },
                create: { accountId, machineId: computer.id, sessionId, data: "opaque" },
                update: {},
            });
            await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
                homeId, accountId, sessionId, machineId: computer.id, installationId: computer.installationId!,
            } } });
        };
        await place(s1.id, computerA);
        await place(s2.id, computerB);
        const computer = await connect({ accountId, grant: {
            ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [computerA.id] },
        } });
        const session = await connect({ accountId, grant: {
            ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [s1.id], machines: [] },
        } });
        const noStatus = await connect({ accountId, grant: {
            ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [computerA.id] },
            actions: { families: [], ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
        } });
        const eventName = "session.finished";
        const s1Args = { sessionId: s1.id };
        const s2Args = { sessionId: s2.id };
        expect((await computer.subscribe(eventName, s2Args)).error).toMatchObject({ code: -32024 });
        expect((await session.subscribe(eventName, s2Args)).error).toMatchObject({ code: -32024 });
        expect((await noStatus.subscribe(eventName, s1Args)).error).toMatchObject({ code: -32024 });
        const unfilteredWithoutStatus = await noStatus.subscribe(eventName);
        expect(unfilteredWithoutStatus.error).toBeUndefined();
        const sessionControl = await session.subscribe(eventName, s1Args);
        const fullControl = await owner.subscribe(eventName);
        expect(sessionControl.error).toBeUndefined();
        expect(fullControl.error).toBeUndefined();
        const forComputer = await computer.subscribe(eventName, filter === "named" ? s1Args : undefined);
        expect(forComputer.error).toBeUndefined();
        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const stream = await openStream(address, filter === "named" ? s1.id : undefined, eventName, computer.token);
        const fromWebhook = (id: string) => deliveries
            .filter(delivery => delivery.headers["x-mcp-subscription-id"] === id)
            .map(({ json }) => json.data.turnId);
        const fromStream = () => stream.messages
            .filter(message => message.method === "notifications/events/event")
            .map(message => message.params.data.turnId);
        const finish = async (source: typeof s1, turnId: string) => {
            await source.turn("begin", turnId);
            await source.turn("complete", turnId);
        };
        try {
            await vi.waitFor(() => expect(stream.messages).toContainEqual(expect.objectContaining({ method: "notifications/events/active" })));
            await finish(s2, "outside");
            await finish(s1, "inside");
            await vi.waitFor(() => {
                expect(fromWebhook(fullControl.result.id)).toEqual(expect.arrayContaining(["outside", "inside"]));
                expect(fromWebhook(sessionControl.result.id)).toEqual(["inside"]);
                expect(fromWebhook(forComputer.result.id)).toEqual(["inside"]);
                expect(fromStream()).toEqual(["inside"]);
            });

            // Leave A's AccessKey in place. The committed placement, not an old key, owns the decision.
            await place(s1.id, computerB);
            await finish(s1, "moved");
            await vi.waitFor(() => expect(fromWebhook(sessionControl.result.id)).toEqual(["inside", "moved"]));
            await settle();
            expect(fromWebhook(forComputer.result.id)).toEqual(["inside"]);
            expect(fromStream()).toEqual(["inside"]);
            expect(fromWebhook(unfilteredWithoutStatus.result.id)).toEqual([]);
        } finally {
            await stream.close();
        }

        const refused = await openStream(address, s2.id, eventName, computer.token);
        try {
            await vi.waitFor(() => expect(refused.ended).toBe(true));
            expect(refused.messages).toContainEqual(expect.objectContaining({ error: expect.objectContaining({ code: -32024 }) }));
        } finally {
            await refused.close();
        }
    });

    it("stops with the subscription, with the connection, and when another node takes the subscription over", async () => {
        const session = await createSession(owner.accountId);
        const finish = async (turnId: string) => { await session.turn("begin", turnId); await session.turn("complete", turnId); await settle(); };
        const { result } = await owner.subscribe("session.finished");
        await finish("t1");
        expect(deliveries).toHaveLength(1);

        eventRouter.receiveMcpEventNotice({ name: "subscription.held", subscriptionId: result.id, holderId: "another-node" });
        await finish("t2");
        expect(deliveries).toHaveLength(1);

        expect((await owner.subscribe("session.finished")).result.id).toBe(result.id);
        expect((await owner.call("events/unsubscribe", { id: result.id })).error.code).toBe(-32602);
        expect((await owner.call("events/unsubscribe", { name: "session.finished", delivery: { url: WEBHOOK_URL } })).error).toBeUndefined();
        await finish("t3");
        expect(deliveries).toHaveLength(1);

        await owner.subscribe("session.finished");
        await auth.revokeApiToken({ accountId: owner.accountId, tokenId: owner.tokenId });
        await finish("t4");
        await finish("t5");
        expect(deliveries.slice(1).map(({ json }) => json)).toEqual([{ type: "terminated", error: { code: -32024, message: expect.any(String) } }]);
    });

    it.each(["ready", "failed"] as const)("keeps push order when the first content read is slow and then %s", async (readResult) => {
        const first = await createSession(owner.accountId);
        const second = await createSession(owner.accountId);
        const entered = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        beforeMachineRead = async (sessionId) => {
            if (sessionId !== first.id) return;
            entered.resolve();
            await held.promise;
            if (readResult === "failed") throw new Error("Machine read failed");
        };
        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const all = await openStream(address);
        const independent = await openStream(address, second.id);
        const eventSessions = (stream: typeof all) => stream.messages
            .filter(message => message.method === "notifications/events/event")
            .map(message => message.params.data.sessionId);
        try {
            await first.turn("begin", "t1");
            await first.turn("complete", "t1");
            await entered.promise;
            await second.turn("begin", "t2");
            await second.turn("complete", "t2");
            await vi.waitFor(() => expect(eventSessions(independent)).toEqual([second.id]));
            held.resolve();
            await vi.waitFor(() => expect(eventSessions(all)).toHaveLength(2));
            expect(eventSessions(all)).toEqual([first.id, second.id]);
        } finally {
            held.resolve();
            await Promise.all([all.close(), independent.close()]);
        }
    });

    it("distinguishes an unsupported poll from an unknown event and malformed event arguments", async () => {
        expect((await owner.call("events/poll", { name: "session.finished" })).error).toMatchObject({
            code: -32026, data: { feature: "deliveryMode", value: "poll" },
        });
        expect((await owner.call("events/poll", { name: "session.renamed" })).error).toMatchObject({
            code: -32023, data: { kind: "event" },
        });
        expect((await owner.call("events/poll", { name: "session.finished", arguments: { sessionId: 7 } })).error.code).toBe(-32602);
    });

    it.each(["credential", "parent"] as const)("ends a quiet webhook at its current holder on %s withdrawal", async (withdrawal) => {
        const secondHolder = createApp();
        const connection = withdrawal === "parent"
            ? await connect({ accountId: owner.accountId, grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: owner.tokenId })
            : owner;
        try {
            const { result } = await connection.subscribe("session.finished");
            expect(result?.id).toEqual(expect.any(String));
            const refreshed = await connection.call("events/subscribe", {
                name: "session.finished", delivery: { mode: "webhook", url: WEBHOOK_URL, secret },
            }, secondHolder);
            expect(refreshed.result?.id).toBe(result.id);
            answers.push(503);
            if (withdrawal === "parent") {
                // A peer may report the root alone, as it does when only the root's grant changes.
                eventRouter.receiveMcpEventNotice({ name: "connections.removed", tokenIds: [owner.tokenId] });
            } else {
                await revoke(owner);
            }
            await vi.waitFor(() => expect(deliveries.map(({ json }) => json)).toEqual([
                { type: "terminated", error: { code: -32024, message: expect.any(String) } },
            ]));
            const { body, headers } = deliveries[0]!;
            expect(headers["x-mcp-subscription-id"]).toBe(result.id);
            const verifier = createStandardWebhooksHmacVerifierV1({ secret, request: { headers, now: new Date() },
                idHeader: "webhook-id", timestampHeader: "webhook-timestamp" });
            verifier.update(Buffer.from(body));
            expect(verifier.verify(headers["webhook-signature"])).toBe(true);

            eventRouter.receiveMcpEventNotice({ name: "connections.removed", tokenIds: [owner.tokenId] });
            await settle();
            expect(deliveries).toHaveLength(1);
        } finally {
            await secondHolder.close();
        }
    });

    it("ends a named stream when a quiet Session is unshared and keeps the all-Session stream open", async () => {
        app.addHook("preClose", startSocket(app as never));
        const collaborator = await connect();
        const shared = await createSession(owner.accountId);
        await db.session.update({ where: { id: shared.id }, data: { currentStorageState: "hosted" } });
        await db.userRelationship.create({
            data: { fromUserId: owner.accountId, toUserId: collaborator.accountId, status: "friend" },
        });
        const other = await createSession(collaborator.accountId);
        const grant = {
            actorAccountId: owner.accountId,
            authentication,
            sessionId: shared.id,
            subject: { kind: "account" as const, accountId: collaborator.accountId },
        };
        const sharedAccess = await inTx(tx => putSessionAccessGrantInTx(tx, {
            ...grant, grant: { accessLevel: "view", canApprovePermissions: false },
        }));
        expect(sharedAccess, JSON.stringify(sharedAccess)).toMatchObject({ ok: true, changed: true });
        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const stream = await openStream(address, shared.id, "session.finished", collaborator.token);
        const all = await openStream(address, undefined, "session.finished", collaborator.token);
        try {
            for (const opened of [stream, all]) {
                await vi.waitFor(() => expect(opened.messages[0]?.method).toBe("notifications/events/active"));
            }

            expect(await inTx(tx => deleteSessionAccessGrantInTx(tx, grant))).toMatchObject({ ok: true, changed: true });
            await other.turn("begin", "t1");
            await other.turn("complete", "t1");
            await vi.waitFor(() => expect(all.messages[1]).toMatchObject({
                method: "notifications/events/event", params: { data: { sessionId: other.id } },
            }));
            expect(all.ended).toBe(false);

            await vi.waitFor(() => expect(stream.ended).toBe(true));
            expect(stream.messages.slice(1)).toMatchObject([
                { method: "notifications/events/terminated", params: {
                    error: { code: -32024 }, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 7 },
                } },
                { id: 7, result: { resultType: "complete" } },
            ]);
        } finally {
            await Promise.all([stream.close(), all.close()]);
        }
    });

    it("ends a named webhook with a pending retry when the Session is unshared", async () => {
        app.addHook("preClose", startSocket(app as never));
        const collaborator = await connect();
        const shared = await createSession(owner.accountId);
        await db.session.update({ where: { id: shared.id }, data: { currentStorageState: "hosted" } });
        await db.userRelationship.create({
            data: { fromUserId: owner.accountId, toUserId: collaborator.accountId, status: "friend" },
        });
        const grant = {
            actorAccountId: owner.accountId,
            authentication,
            sessionId: shared.id,
            subject: { kind: "account" as const, accountId: collaborator.accountId },
        };
        expect(await inTx(tx => putSessionAccessGrantInTx(tx, {
            ...grant, grant: { accessLevel: "view", canApprovePermissions: false },
        }))).toMatchObject({ ok: true, changed: true });
        await app.listen({ port: 0, host: "127.0.0.1" });
        const { result } = await collaborator.subscribe("session.finished", { sessionId: shared.id });
        expect(result?.id).toEqual(expect.any(String));

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        answers.push(503);
        eventRouter.receiveMcpEventNotice({ name: "session.finished", accountId: owner.accountId, sessionId: shared.id,
            turnId: "t1", occurredAt: Date.now(), outcome: "completed" });
        await vi.waitFor(() => expect(deliveries.map(({ json }) => json)).toMatchObject([
            { data: { sessionId: shared.id } },
        ]));

        expect(await inTx(tx => deleteSessionAccessGrantInTx(tx, grant))).toMatchObject({ ok: true, changed: true });
        await vi.waitFor(() => {
            expect(deliveries[1]?.json).toMatchObject({ type: "terminated", error: { code: -32024 } });
        });
        await vi.advanceTimersByTimeAsync(10_000);
        const { body, headers } = deliveries[1]!;
        expect(headers["x-mcp-subscription-id"]).toBe(result.id);
        const verifier = createStandardWebhooksHmacVerifierV1({ secret, request: { headers, now: new Date() },
            idHeader: "webhook-id", timestampHeader: "webhook-timestamp" });
        verifier.update(Buffer.from(body));
        expect(verifier.verify(headers["webhook-signature"])).toBe(true);
        expect(deliveries).toHaveLength(2);
    });

    it("ends subscriptions for a deleted Session and keeps all-Session subscriptions open", async () => {
        const deleted = await createSession(owner.accountId);
        const other = await createSession(owner.accountId);
        const signIn = await auth.createToken(owner.accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const remove = () => app.inject({ method: "DELETE", url: `/v1/sessions/${deleted.id}`,
            headers: { authorization: `Bearer ${signIn}` } });
        const targeted = await owner.subscribe("session.finished", { sessionId: deleted.id });
        const broad = await owner.subscribe("session.finished");
        expect(targeted.result?.id).toEqual(expect.any(String));
        expect(broad.result?.id).toEqual(expect.any(String));

        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const stream = await openStream(address, deleted.id);
        const all = await openStream(address);
        try {
            for (const opened of [stream, all]) {
                await vi.waitFor(() => expect(opened.messages[0]?.method).toBe("notifications/events/active"));
            }
            expect((await remove()).statusCode).toBe(409);
            expect(stream.ended).toBe(false);
            expect(deliveries).toEqual([]);

            await db.session.update({ where: { id: deleted.id }, data: { active: false } });
            const removed = await remove();
            expect(removed.statusCode, removed.body).toBe(200);
            await vi.waitFor(() => expect({ ended: stream.ended, callbacks: deliveries.map(({ json }) => json) }).toMatchObject({
                ended: true, callbacks: [{ type: "terminated", error: { code: -32024 } }],
            }));
            expect(stream.messages.slice(1)).toMatchObject([
                { method: "notifications/events/terminated", params: {
                    error: { code: -32024 }, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 7 },
                } },
                { id: 7, result: { resultType: "complete" } },
            ]);
            expect(deliveries[0]!.headers["x-mcp-subscription-id"]).toBe(targeted.result.id);

            await other.turn("begin", "t1");
            await other.turn("complete", "t1");
            await vi.waitFor(() => {
                expect(all.messages[1]).toMatchObject({
                    method: "notifications/events/event", params: { data: { sessionId: other.id } },
                });
                expect(deliveries[1]).toMatchObject({
                    headers: { "x-mcp-subscription-id": broad.result.id }, json: { data: { sessionId: other.id } },
                });
            });
            expect(all.ended).toBe(false);
            expect(deliveries).toHaveLength(2);
        } finally {
            await Promise.all([stream.close(), all.close()]);
        }
    });

    it("pushes events while open and ends an idle stream when its connection is removed", async () => {
        const other = await connect();
        const session = await createSession(owner.accountId);
        const address = await app.listen({ port: 0, host: "127.0.0.1" });
        const stream = await openStream(address, session.id);
        const { messages } = stream;
        try {
            await vi.waitFor(() => expect(messages).toHaveLength(1));
            await revoke(other);
            await session.turn("begin", "t1");
            await session.answer(1, "All tests pass.");
            await session.turn("complete", "t1", 1);
            await vi.waitFor(() => expect(messages).toHaveLength(2));
            const _meta = { [MCP_SUBSCRIPTION_ID_META_KEY]: 7 };
            expect(messages).toMatchObject([
                { method: "notifications/events/active", params: { cursor: null, truncated: false, _meta } },
                { method: "notifications/events/event", params: { name: "session.finished", _meta, data: { sessionId: session.id, answer: { text: "All tests pass." } } } },
            ]);
            await revoke(owner);
            await vi.waitFor(() => expect(stream.ended).toBe(true));
            expect(messages.slice(2)).toMatchObject([
                { method: "notifications/events/terminated", params: { error: { code: -32024 }, _meta } },
                { id: 7, result: { resultType: "complete", _meta } },
            ]);
        } finally {
            await stream.close();
        }
    });
});
