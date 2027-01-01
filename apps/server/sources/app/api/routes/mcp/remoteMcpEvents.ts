import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import type { FastifyRequest } from "fastify";
import { z } from "zod/mini";

import { zodSchemaToJsonSchemaObject } from "@happier-dev/protocol/actions/actionInputJsonSchema";
import { SESSION_STATUS_GET_ACTION_ID_V1, type ActionId } from "@happier-dev/protocol/actions/actionIds";
import type { ExternalActionRequestEnvelopeV1, ExternalActionTargetV1 } from "@happier-dev/protocol/actions/externalActionApi";
import {
    evaluateApiTokenGrantV1,
    isApiTokenActionEffectWithinTargetV1,
    isApiTokenGrantActionAllowedV1,
    readApiTokenGrantAvailabilityV1,
} from "@happier-dev/protocol/auth/apiTokenGrant";
import { createCanonicalJsonSigningInput } from "@happier-dev/protocol/crypto/canonicalJson";
import {
    McpEventsPollRequestSchema,
    McpEventsStreamRequestSchema,
    McpEventsSubscribeRequestSchema,
    McpEventsUnsubscribeRequestSchema,
    MCP_SUBSCRIPTION_ID_META_KEY,
    type McpEventEnvelopeV1,
    type McpEventsListResult,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { auth, type VerifiedApiTokenPrincipal } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/eventRouter";
import { MCP_EVENT_CALLBACK_ENDPOINT_ERROR, RUN_FINISHED_OUTCOMES, type McpEventNotice, type McpEventOccurrence } from "@/app/events/mcpEventNotice";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { findOwnOnlineExternalActionMachineId } from "@/app/machines/machineStateGuards";
import { createOutboundIdentityFetch, type OutboundIdentityFetch } from "@/app/net/outboundIdentityFetch";
import { IDENTITY_ENDPOINT_MAX_RESPONSE_BYTES, OutboundIdentityEndpointError, type OutboundIdentityNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { decodeStandardWebhookSigningKeyV1, signStandardWebhookV1 } from "@/app/plugins/webhooks/verifiers/catalog";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveEffectiveWebappBaseUrl } from "@/app/serverUrls/effectiveServerUrls";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { resolveApiTokenSessionTargetsWhereInTx } from "@/app/session/access/sessionAccessWhere";
import { readCurrentSessionIdsInTx } from "@/app/session/access/sessionReadAdmission";
import { parseStoredSessionTurnTranscriptAnchors } from "@/app/session/turns/parseSessionTurnState";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { log, warn } from "@/utils/logging/log";
import { delay } from "@/utils/runtime/delay";

import { admitHeadlessAction } from "../actions/headlessActionAdmission";
import { CIMD_OUTBOUND_NETWORK_POLICY } from "./mcpOAuthCimd";
import { readRemoteMcpExecution } from "./remoteMcpExecution";

/** SEP-3415 error codes beside JSON-RPC's own. */
const EVENT_NOT_FOUND = -32023;
const EVENT_FORBIDDEN = -32024;
const EVENT_UNSUPPORTED = -32026;

/** The specification's recommended interval; it stays below common idle timeouts of proxies. */
const HEARTBEAT_MS = 30_000;
/**
 * A webhook subscription lives in this process and ends with it. Clients renew it before it expires,
 * so this is also the longest time without events after a Home restarts.
 */
const WEBHOOK_TTL_MS = 30 * 60_000;
const WEBHOOK_MIN_TTL_MS = 60_000;
/** The specification asks for 3 to 5 attempts within 10 to 15 minutes. */
const WEBHOOK_RETRY_DELAYS_MS = [10_000, 60_000, 240_000, 480_000] as const;
/** The specification’s bound for one signed webhook delivery. */
const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
/** The transcript Action's own bound for one message; its `truncated` flag says when there is more. */
const ANSWER_MAX_CHARS = 50_000;

const WEBHOOK_NETWORK_POLICY: OutboundIdentityNetworkPolicy = Object.freeze({
    ...CIMD_OUTBOUND_NETWORK_POLICY, allowedPorts: "any", maxResponseBytes: IDENTITY_ENDPOINT_MAX_RESPONSE_BYTES,
});

const text = z.string().check(z.minLength(1));
const SessionArgumentsSchema = z.strictObject({
    sessionId: z.optional(text.check(z.describe("Only this Session. Leave it out for every Session the person owns."))),
});
const RunArgumentsSchema = z.strictObject({
    runId: z.optional(text.check(z.describe("Only this Run. Leave it out for every Run the person started or scheduled."))),
});
const contentTruncated = z.optional(z.literal(true).check(z.describe("Some content exceeded the signed webhook size limit. Follow the URL to see it.")));
const sessionPayload = {
    contentTruncated,
    sessionId: text,
    turnId: text,
    url: text.check(z.describe("Opens the Session in Happier.")),
    status: z.optional(z.unknown().check(z.describe("What session_status_get returns: title, state and, in pendingRequests, each question or approval that waits. Absent when no computer that can open the Session was reachable."))),
    answer: z.optional(z.unknown().check(z.describe("The Agent's last message. When truncated is true, read the rest with session_transcript_get and its id as messageId."))),
};

const EVENTS = {
    "session.needs_you": {
        title: "Session needs you",
        description: "A Session stopped to ask the person a question or for an approval. Tell the person what it asks; answer only what they decide.",
        argumentsSchema: SessionArgumentsSchema,
        payloadSchema: z.object({
            ...sessionPayload,
            requestId: text,
            requestCreatedAt: z.optional(z.number().check(z.describe("Pass it to session_user_action_answer with requestId, so the answer can't reach a later question. Absent for approvals."))),
        }),
    },
    "session.finished": {
        title: "Session finished",
        description: "The Agent in a Session finished its work, failed or was stopped.",
        argumentsSchema: SessionArgumentsSchema,
        payloadSchema: z.object({
            ...sessionPayload,
            answer: z.optional(z.unknown().check(z.describe("The Agent's final message for the finished turn, when available. When truncated is true, use its id as messageId with session_transcript_get."))),
            outcome: z.enum(["completed", "failed", "stopped"]),
        }),
    },
    "run.finished": {
        title: "Run finished",
        description: "A Workflow Run ended and had something to report. A Run that found nothing new or nothing to do sends no event.",
        argumentsSchema: RunArgumentsSchema,
        payloadSchema: z.object({
            runId: text,
            url: text.check(z.describe("Opens the Run in Happier.")),
            outcome: z.enum(RUN_FINISHED_OUTCOMES),
            contentTruncated,
            run: z.optional(z.unknown().check(z.describe("The Run as workflow_run_get returns it. Absent when no computer that can open it was reachable."))),
            result: z.optional(z.unknown().check(z.describe("The Run's final result, when it has one."))),
        }),
    },
} as const satisfies Record<McpEventOccurrence["name"], unknown>;
type EventName = keyof typeof EVENTS;

let listedEvents: McpEventsListResult["events"] | undefined;
function listEvents(): McpEventsListResult["events"] {
    listedEvents ??= Object.entries(EVENTS).map(([name, event]) => ({
        name,
        title: event.title,
        description: event.description,
        delivery: ["push", "webhook"],
        inputSchema: zodSchemaToJsonSchemaObject(event.argumentsSchema, { target: "draft-7" }),
        payloadSchema: zodSchemaToJsonSchemaObject(event.payloadSchema, { target: "draft-7", unrepresentable: "any" }),
    }));
    return listedEvents;
}

type ContentEvent = McpEventEnvelopeV1 & { data: Record<string, unknown> };

type Subject = Readonly<{ sessionId: string }> | Readonly<{ runId: string }>;
type Subscription = {
    readonly id: string;
    readonly name: EventName;
    readonly subject: Subject | undefined;
    readonly accountId: string;
    readonly credentialId: string;
    readonly appUrl: string;
    /** Home can reach the same verdict for one Turn twice. */
    readonly sent: Set<string>;
    readonly ended: AbortController;
    lastStreamDelivery?: Promise<void>;
    webhook?: { url: string; secret: string; expiresAt: number };
    readonly parentTokenId: string | null;
    send: (event: ContentEvent, facts: Record<string, unknown>) => Promise<void>;
    terminate: (error: Readonly<{ code: number; message: string }>) => Promise<void>;
};

export type RemoteMcpEventsDependencies = Readonly<{
    dispatch: ExternalActionDaemonDispatcher | undefined;
    /** The public Internet, for webhook deliveries. */
    fetch?: OutboundIdentityFetch["fetch"];
}>;

async function fetchPublicWebhook(url: string | URL, init?: RequestInit): Promise<Response> {
    const outbound = createOutboundIdentityFetch({ policy: WEBHOOK_NETWORK_POLICY });
    try {
        return await outbound.fetch(url, init);
    } finally {
        await outbound.close();
    }
}

function readEventId(occurrence: McpEventOccurrence): string {
    switch (occurrence.name) {
        case "session.needs_you": return `${occurrence.sessionId}:${occurrence.turnId}:${occurrence.requestId}${occurrence.askedAt === undefined ? "" : `:${occurrence.askedAt}`}`;
        case "session.finished": return `${occurrence.sessionId}:${occurrence.turnId}:finished`;
        case "run.finished": return `${occurrence.runId}:${occurrence.occurredAt}`;
    }
}

function forbidden(message: string): ProtocolError {
    return new ProtocolError(EVENT_FORBIDDEN, message);
}

async function canReceive(principal: VerifiedApiTokenPrincipal, subject: Subject): Promise<boolean> {
    if ("runId" in subject) {
        return evaluateApiTokenGrantV1({ grant: principal.grant, actionId: "workflow.run.get", surface: "mcp" }).ok
            && await db.automationRun.count({ where: { id: subject.runId, accountId: principal.accountId } }) > 0;
    }
    const { accountId, grant } = principal;
    const target = { kind: "session", sessionId: subject.sessionId } as const;
    if (readApiTokenGrantAvailabilityV1(grant)
        || !isApiTokenGrantActionAllowedV1(grant, SESSION_STATUS_GET_ACTION_ID_V1, undefined, undefined, "mcp")
        || (grant.targets !== null && !isApiTokenActionEffectWithinTargetV1(grant, SESSION_STATUS_GET_ACTION_ID_V1, target))) return false;
    const authentication = readSessionAccessAuthenticationFromRequest({
        authAuthority: principal.authority,
        authTokenKind: "api_token",
        authTokenLegacy: false,
        authTokenAuthenticationEvidence: principal.authenticationEvidence,
        apiTokenPrincipal: principal,
    });
    const readable = await inReadSnapshot(async tx => {
        // The Session query intersects Account access with the same grant scope as List Sessions.
        const withinWhere = await resolveApiTokenSessionTargetsWhereInTx(tx, { accountId, authentication });
        return readCurrentSessionIdsInTx(tx, { accountId, sessionIds: [subject.sessionId], authentication, withinWhere });
    });
    return readable.has(subject.sessionId);
}

/**
 * The events a connected assistant can subscribe to (SEP-3415). Subscribing is the switch: a connection that
 * never subscribes gets nothing, and one that is removed or loses access to a Session stops getting its events.
 * Content is read the way the assistant itself would read it, so its access and encryption rules apply unchanged.
 */
export function createRemoteMcpEvents({ dispatch, fetch = fetchPublicWebhook }: RemoteMcpEventsDependencies) {
    const holderId = randomUUID();
    const subscriptions = new Map<string, Subscription>();

    const release = (subscription: Subscription) => {
        if (subscriptions.get(subscription.id) === subscription) subscriptions.delete(subscription.id);
        subscription.ended.abort();
    };

    function readLiveSubscription(id: string): Subscription | undefined {
        const subscription = subscriptions.get(id);
        if (subscription?.webhook && subscription.webhook.expiresAt <= Date.now()) {
            release(subscription);
            return undefined;
        }
        return subscription;
    }

    async function terminate(subscription: Subscription, message = "This connection was removed"): Promise<void> {
        if (readLiveSubscription(subscription.id) !== subscription) return;
        subscriptions.delete(subscription.id);
        try {
            await subscription.terminate({ code: EVENT_FORBIDDEN, message });
        } finally {
            release(subscription);
        }
    }

    async function read(
        principal: VerifiedApiTokenPrincipal, actionId: ActionId, input: ExternalActionRequestEnvelopeV1["input"], target: ExternalActionTargetV1,
    ): Promise<Readonly<Record<string, unknown>> | undefined> {
        if (!dispatch) return undefined;
        const admission = await admitHeadlessAction({ actionId, actionInput: input, principal, surface: "mcp" });
        if (!admission.ok) return undefined;
        const { accountId, principalId, credentialId, grant, authority } = principal;
        const answered = await dispatch({
            actionId, principal: { accountId, principalId, credentialId, grant, authority }, homeMcp: true, envelope: { v: 1, requestId: randomUUID(), target, input },
        });
        // On an encrypted Account the computer applies the person's Ask itself and answers with the open request.
        const execution = answered.kind === "response" ? readRemoteMcpExecution(answered).execution : undefined;
        if (execution?.ok !== true || execution.result === null || typeof execution.result !== "object"
            || "kind" in execution.result && execution.result.kind === "approval_request_created") {
            log({ module: "mcp-events", actionId, kind: answered.kind, errorCode: (execution?.ok === false ? execution.errorCode : undefined)
                ?? ("code" in answered ? answered.code : "errorCode" in answered ? answered.errorCode : undefined) }, "Sending an event without its content");
            return undefined;
        }
        return execution.result as Readonly<Record<string, unknown>>;
    }

    async function readFinishedTurnTranscript(
        principal: VerifiedApiTokenPrincipal, target: Readonly<{ kind: "session"; sessionId: string }>, turnId: string,
    ) {
        const { sessionId } = target;
        const turn = await db.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId, turnId } },
            select: { transcriptAnchorsJson: true },
        });
        const seq = parseStoredSessionTurnTranscriptAnchors(turn?.transcriptAnchorsJson)?.finalAssistantMessageSeq;
        if (seq == null) return undefined;
        const message = await db.sessionMessage.findFirst({
            where: { sessionId, seq, sidechainId: null },
            select: { id: true },
        });
        if (!message) return undefined;
        return await read(principal, "session.transcript.get", {
            sessionId, messageId: message.id, roles: ["assistant"], maxCharsPerMessage: ANSWER_MAX_CHARS,
        }, target);
    }

    async function readContent(principal: VerifiedApiTokenPrincipal, occurrence: McpEventOccurrence): Promise<Record<string, unknown>> {
        if (occurrence.name === "run.finished") {
            const machineIds = principal.grant.targets?.machines;
            const machineId = await findOwnOnlineExternalActionMachineId({
                accountId: principal.accountId, ...(machineIds ? { withinMachineIds: machineIds } : {}),
            });
            const found = machineId === null ? undefined
                : await read(principal, "workflow.run.get", { runId: occurrence.runId, includeUsage: false }, { kind: "machine", machineId });
            return found ? { run: found.run, ...(found.result === undefined ? {} : { result: found.result }) } : {};
        }
        const { sessionId } = occurrence;
        const target = { kind: "session", sessionId } as const;
        const requestCreatedAt = occurrence.name === "session.needs_you"
            ? occurrence.requestCreatedAt ?? occurrence.askedAt
            : undefined;
        const pendingRequest = occurrence.name === "session.needs_you" ? {
            requestId: occurrence.requestId, turnId: occurrence.turnId,
            ...(requestCreatedAt === undefined ? {} : { requestCreatedAt }),
        } : undefined;
        const [status, transcript] = await Promise.all([
            read(principal, "session.status.get", { sessionId, ...(pendingRequest ? { pendingRequest } : {}) }, target),
            occurrence.name === "session.finished"
                ? readFinishedTurnTranscript(principal, target, occurrence.turnId)
                : read(principal, "session.transcript.get", {
                    sessionId, limit: 1, roles: ["assistant"], maxCharsPerMessage: ANSWER_MAX_CHARS,
                }, target),
        ]);
        const answer = Array.isArray(transcript?.items) ? transcript.items.at(-1) as unknown : undefined;
        // Clients shorten long events: what the person needs comes first.
        const { pendingRequests, triggeringPendingRequest, ...sessionState } = status ?? {};
        const triggeringRequests = pendingRequest && pendingRequests !== null
            ? triggeringPendingRequest === undefined ? [] : [triggeringPendingRequest]
            : pendingRequests;
        const waiting = status ? { status: { pendingRequests: triggeringRequests, ...sessionState } } : {};
        const said = answer === undefined ? {} : { answer };
        return occurrence.name === "session.needs_you" ? { ...waiting, ...said } : { ...said, ...waiting };
    }

    function readCurrentPrincipal(subscription: Subscription) {
        return auth.verifyCurrentApiTokenPrincipal({
            accountId: subscription.accountId, principalId: subscription.accountId, credentialId: subscription.credentialId,
        });
    }

    async function deliver(subscription: Subscription, occurrence: McpEventOccurrence): Promise<void> {
        if (readLiveSubscription(subscription.id) !== subscription) return;
        const principal = await readCurrentPrincipal(subscription);
        if (!principal) {
            await terminate(subscription);
            return;
        }
        if (!await canReceive(principal, occurrence)) return;
        const { name, accountId: _accountId, occurredAt, askedAt: _askedAt, ...facts } = { askedAt: undefined, ...occurrence };
        const url = new URL(subscription.appUrl);
        url.pathname = `${url.pathname.replace(/\/+$/u, "")}/${"runId" in occurrence
            ? `workflows/runs/${encodeURIComponent(occurrence.runId)}` : `session/${encodeURIComponent(occurrence.sessionId)}`}`;
        url.searchParams.set("serverId", await getOrCreateServerIdentityId());
        const content = await readContent(principal, occurrence).catch((error: unknown) => {
            warn({ module: "mcp-events", error }, "Reading an event's content failed");
            return {};
        });
        const linkedFacts = { ...facts, url: url.href };
        const event: ContentEvent = {
            eventId: readEventId(occurrence), name, timestamp: new Date(occurredAt).toISOString(),
            data: { ...linkedFacts, ...content }, cursor: null,
        };
        if (subscriptions.get(subscription.id) === subscription) {
            await subscription.send(event, linkedFacts);
        }
    }

    const receive = (notice: McpEventNotice) => {
        if (notice.name === "connections.removed" || notice.name === "session.deleted") {
            const message = notice.name === "session.deleted" ? "This Session was deleted" : undefined;
            for (const subscription of subscriptions.values()) {
                const { subject, credentialId, parentTokenId } = subscription;
                const affected = notice.name === "session.deleted"
                    ? subject !== undefined && "sessionId" in subject && subject.sessionId === notice.sessionId
                    : notice.tokenIds.includes(credentialId) || (parentTokenId !== null && notice.tokenIds.includes(parentTokenId));
                if (!affected) continue;
                void terminate(subscription, message).catch((error: unknown) => {
                    warn({ module: "mcp-events", error }, "Ending an event subscription failed");
                });
            }
            return;
        }
        if (notice.name === "subscription.held") {
            const held = notice.holderId === holderId ? undefined : subscriptions.get(notice.subscriptionId);
            if (held) release(held);
            return;
        }
        const eventId = readEventId(notice);
        for (const subscription of [...subscriptions.values()]) {
            if (readLiveSubscription(subscription.id) !== subscription) continue;
            const { subject } = subscription;
            const matches = subscription.name === notice.name && !subscription.sent.has(eventId) && (subject === undefined
                ? subscription.accountId === notice.accountId
                : "runId" in subject ? "runId" in notice && subject.runId === notice.runId
                    : "sessionId" in notice && subject.sessionId === notice.sessionId);
            if (!matches) continue;
            subscription.sent.add(eventId);
            const send = () => deliver(subscription, notice).catch((error: unknown) => {
                warn({ module: "mcp-events", error }, "Delivering an event failed");
            });
            if (subscription.webhook) {
                void send();
            } else {
                subscription.lastStreamDelivery = subscription.lastStreamDelivery
                    ? subscription.lastStreamDelivery.then(send)
                    : send();
            }
        }
    };
    const stopListening = eventRouter.onMcpEventNotice(receive);

    async function post(subscriptionId: string, webhook: Readonly<{ url: string; secret: string }>, messageId: string, body: string): Promise<Response> {
        const timestamp = String(Math.floor(Date.now() / 1000));
        return await fetch(webhook.url, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "webhook-id": messageId,
                "webhook-timestamp": timestamp,
                "webhook-signature": signStandardWebhookV1({ secret: webhook.secret, id: messageId, timestamp, body }),
                "x-mcp-subscription-id": subscriptionId,
            },
            body,
        });
    }

    /** Lost with this process: the assistant still sees the state when it looks. */
    async function postEvent(subscription: Subscription, event: ContentEvent, facts: Record<string, unknown>): Promise<void> {
        let body = JSON.stringify(event);
        if (Buffer.byteLength(body) > WEBHOOK_MAX_BODY_BYTES) {
            const { result: _result, answer: _answer, ...summary } = event.data;
            body = JSON.stringify({ ...event, data: { ...summary, contentTruncated: true } });
            if (Buffer.byteLength(body) > WEBHOOK_MAX_BODY_BYTES) {
                body = JSON.stringify({ ...event, data: { ...facts, contentTruncated: true } });
            }
        }
        const messageId = `msg_${randomBytes(18).toString("base64url")}`;
        for (const wait of [0, ...WEBHOOK_RETRY_DELAYS_MS]) {
            if (wait > 0) await delay(wait, subscription.ended.signal).catch(() => undefined);
            if (readLiveSubscription(subscription.id) !== subscription || !subscription.webhook) return;
            const response = await post(subscription.id, subscription.webhook, messageId, body).catch(() => null);
            if (response && (response.ok || response.status === 410 || response.status === 413)) return;
        }
        warn({ module: "mcp-events" }, "A webhook endpoint didn't accept an event");
    }

    async function verifyEndpoint(subscriptionId: string, webhook: Readonly<{ url: string; secret: string }>): Promise<void> {
        const fail = (reason: string) => new ProtocolError(MCP_EVENT_CALLBACK_ENDPOINT_ERROR, "The webhook address didn't confirm that it wants these events", { reason });
        const challenge = randomBytes(24).toString("base64url");
        let response: Response;
        try {
            response = await post(subscriptionId, webhook, `msg_verification_${randomBytes(18).toString("base64url")}`,
                JSON.stringify({ type: "verification", challenge }));
        } catch (error) {
            const code = error instanceof OutboundIdentityEndpointError ? error.code : undefined;
            if (code?.endsWith("_forbidden")) {
                throw new ProtocolError(ProtocolErrorCode.InvalidParams, "The webhook address must be a public https address");
            }
            throw fail(code === "outbound_timeout" ? "timeout" : "connection_refused");
        }
        if (!response.ok) throw fail(response.status >= 500 ? "http_5xx" : "http_4xx");
        const echoed = z.object({ challenge: z.string() }).safeParse(await response.json().catch(() => null));
        const expected = Buffer.from(challenge);
        const actual = Buffer.from(echoed.success ? echoed.data.challenge : "");
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw fail("challenge_failed");
    }

    function parseEventRequest(name: string | undefined, args: unknown) {
        if (name === undefined || !Object.hasOwn(EVENTS, name)) {
            throw new ProtocolError(EVENT_NOT_FOUND, `Event "${name ?? ""}" not found`, { kind: "event" });
        }
        const eventName = name as EventName;
        const parsed = EVENTS[eventName].argumentsSchema.safeParse(args ?? {});
        if (!parsed.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, z.prettifyError(parsed.error));
        return { name: eventName, args: parsed.data };
    }

    async function admit(request: FastifyRequest | undefined, name: string | undefined, args: unknown) {
        const event = parseEventRequest(name, args);
        const principal = request?.apiTokenPrincipal;
        if (!request || !principal) throw forbidden("Events need a connection or an API token");
        const { sessionId, runId } = event.args as { sessionId?: string; runId?: string };
        const subject: Subject | undefined = sessionId !== undefined ? { sessionId } : runId !== undefined ? { runId } : undefined;
        if (subject && !await canReceive(principal, subject)) throw forbidden("This connection can't read what it asked for");
        return { ...event, principal, subject,
            appUrl: resolveEffectiveWebappBaseUrl(await readRequestHomeEnv(request)) };
    }

    const webhookSubscriptionId = (credentialId: string, url: string, name: string, args: unknown) => `sub_${createHash("sha256")
        .update(createCanonicalJsonSigningInput({ credentialId, url, name, args })).digest("hex").slice(0, 32)}`;

    function attach(mcpServer: McpServer, request: FastifyRequest | undefined): void {
        const { server } = mcpServer;
        server.setRequestHandler("events/list", { params: z.looseObject({}) }, () => ({ events: listEvents() }));

        server.setRequestHandler("events/poll", { params: McpEventsPollRequestSchema.shape.params }, (params) => {
            parseEventRequest(params.name, params.arguments);
            throw new ProtocolError(EVENT_UNSUPPORTED, "Poll delivery is unavailable", { feature: "deliveryMode", value: "poll" });
        });

        server.setRequestHandler("events/stream", { params: McpEventsStreamRequestSchema.shape.params }, async (params, { mcpReq }) => {
            const { principal, subject, name, appUrl } = await admit(request, params.name, params.arguments);
            const _meta = { [MCP_SUBSCRIPTION_ID_META_KEY]: mcpReq.id };
            const notify = (kind: string, notification: Record<string, unknown>) =>
                mcpReq.notify({ method: `notifications/events/${kind}`, params: { ...notification, _meta } });
            const subscription: Subscription = {
                id: randomUUID(), name, subject, appUrl, accountId: principal.accountId, credentialId: principal.credentialId,
                sent: new Set(), ended: new AbortController(),
                parentTokenId: principal.parentTokenId,
                send: event => notify("event", event),
                terminate: error => notify("terminated", { error }),
            };
            const active = notify("active", { cursor: null, truncated: false, heartbeatMs: HEARTBEAT_MS });
            subscriptions.set(subscription.id, subscription);
            const end = () => release(subscription);
            const heartbeat = setInterval(() => { notify("heartbeat", { cursor: null }).catch(end); }, HEARTBEAT_MS);
            mcpReq.signal.addEventListener("abort", end, { once: true });
            try {
                await active;
                if (mcpReq.signal.aborted) end();
                if (!subscription.ended.signal.aborted) await new Promise<void>(resolve => {
                    subscription.ended.signal.addEventListener("abort", () => resolve(), { once: true });
                });
            } finally {
                end();
                clearInterval(heartbeat);
                mcpReq.signal.removeEventListener("abort", end);
            }
            return { _meta };
        });

        server.setRequestHandler("events/subscribe", { params: McpEventsSubscribeRequestSchema.shape.params }, async (params) => {
            const { principal, subject, name, args, appUrl } = await admit(request, params.name, params.arguments);
            const { mode = "webhook", url, secret } = params.delivery ?? {};
            if (mode !== "webhook") throw new ProtocolError(EVENT_UNSUPPORTED, "Only webhook delivery is available", { feature: "deliveryMode", value: mode });
            const keyBytes = secret === undefined ? 0 : decodeStandardWebhookSigningKeyV1(secret)?.length ?? 0;
            if (url === undefined || !url.startsWith("https://") || secret === undefined || keyBytes < 24 || keyBytes > 64) {
                throw new ProtocolError(ProtocolErrorCode.InvalidParams, "delivery needs an https url and a whsec_ secret of 24 to 64 bytes");
            }
            const id = webhookSubscriptionId(principal.credentialId, url, name, args);
            const expiresAt = Date.now() + Math.max(WEBHOOK_MIN_TTL_MS, Math.min(params.ttlMs ?? WEBHOOK_TTL_MS, WEBHOOK_TTL_MS));
            const verified = [...subscriptions.values()].some(other => other.credentialId === principal.credentialId
                && other.webhook?.url === url && readLiveSubscription(other.id) === other);
            if (!verified) await verifyEndpoint(id, { url, secret });
            const held = readLiveSubscription(id);
            if (held) {
                held.webhook = { url, secret, expiresAt };
            } else {
                const subscription: Subscription = {
                    id, name, subject, appUrl, accountId: principal.accountId, credentialId: principal.credentialId,
                    sent: new Set(), ended: new AbortController(), webhook: { url, secret, expiresAt },
                    send: (event, facts) => postEvent(subscription, event, facts),
                    parentTokenId: principal.parentTokenId,
                    terminate: async (error) => {
                        if (subscription.webhook) await post(id, subscription.webhook, `msg_terminated_${randomBytes(18).toString("base64url")}`,
                            JSON.stringify({ type: "terminated", error })).catch(() => undefined);
                    },
                };
                subscriptions.set(id, subscription);
            }
            eventRouter.announceMcpEventNotice({ name: "subscription.held", subscriptionId: id, holderId });
            return { id, refreshBefore: new Date(expiresAt).toISOString(), cursor: null, truncated: false };
        });

        server.setRequestHandler("events/unsubscribe", { params: McpEventsUnsubscribeRequestSchema.shape.params }, (params) => {
            if (params.name === undefined || !params.delivery) {
                throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Name the event and its webhook address to end a subscription");
            }
            const credentialId = request?.apiTokenPrincipal?.credentialId;
            if (credentialId) {
                eventRouter.announceMcpEventNotice({ name: "subscription.held", holderId: null,
                    subscriptionId: webhookSubscriptionId(credentialId, params.delivery.url, params.name, params.arguments ?? {}) });
            }
            return {};
        });
    }

    function retireSessionStreamAccess(sessionId: string): void {
        for (const subscription of subscriptions.values()) {
            const { subject, webhook } = subscription;
            if (webhook || !subject || !("sessionId" in subject) || subject.sessionId !== sessionId) continue;
            void readCurrentPrincipal(subscription).then(async principal => {
                if (!principal) {
                    await terminate(subscription);
                } else if (!await canReceive(principal, subject)) {
                    await terminate(subscription, "This connection can no longer read this Session");
                }
            }).catch((error: unknown) => {
                warn({ module: "mcp-events", error }, "Retiring Session event access failed");
            });
        }
    }

    return {
        attach,
        retireSessionStreamAccess,
        close: () => {
            stopListening();
            for (const subscription of [...subscriptions.values()]) release(subscription);
        },
    };
}
