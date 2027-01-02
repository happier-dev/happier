import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { projectSessionPendingRequestContentV1 } from "@happier-dev/session-core/pending";
import { evaluateApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { SessionStatusActionResultV1Schema, SessionStatusPendingRequestSelectorV1Schema, type SessionStatusActionResultV1 } from "@happier-dev/protocol/sessions/control/contract";
import type { FastifyRequest } from "fastify";
import { z } from "zod/mini";

import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { classifyMachineAvailabilityState, readMachineOnlineAvailabilityDiagnostic } from "@/app/machines/machineStateGuards";
import { readAccessibleMachineOpeningsInTx } from "@/app/machines/machineAccess";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveWebappBaseUrlForHome } from "@/app/serverUrls/effectiveServerUrls";
import { db } from "@/storage/db";
import type { McpServer } from "@modelcontextprotocol/server";

import { renderSessionRequestCardPage } from "./sessionRequestCard/sessionRequestCardPage";

export const SESSION_REQUEST_SHOW_TOOL_NAME = "session_request_show";
export const SESSION_REQUEST_CARD_URI = "ui://happier/session-request-card.html";
const CARD_MIME = "text/html;profile=mcp-app";
export const SessionRequestCardInputSchema = z.strictObject({
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    pendingRequest: z.optional(SessionStatusPendingRequestSelectorV1Schema),
});

export function registerSessionRequestCardResource(server: McpServer): void {
    server.registerResource("Happier Session request", SESSION_REQUEST_CARD_URI, { mimeType: CARD_MIME },
        async () => ({ contents: [{
            uri: SESSION_REQUEST_CARD_URI,
            mimeType: CARD_MIME,
            text: await renderSessionRequestCardPage(),
        }] }));
}

type Status = Extract<SessionStatusActionResultV1, { session: unknown }>;
type Pending = NonNullable<Status["pendingRequests"]>[number];

async function requestCardUrl(request: FastifyRequest, sessionId?: string): Promise<string> {
    const url = new URL(resolveWebappBaseUrlForHome(await readRequestHomeEnv(request)));
    if (sessionId) {
        const sessionPath = `/session/${encodeURIComponent(sessionId)}`;
        url.pathname = url.pathname.replace(/\/$/, "") + sessionPath;
        url.searchParams.set("serverId", await getOrCreateServerIdentityId());
    }
    return url.toString();
}

export async function unreadableSessionRequestCard(request: FastifyRequest, offline = false) {
    return {
        session: null,
        computer: { name: null, online: offline ? false : null },
        kind: null,
        state: "unreadable",
        canAnswer: false,
        url: await requestCardUrl(request),
    };
}

/** Older computers only project the opened status content, without exact answer identity. */
function readRequestContent(pending: Pending): NonNullable<Pending["presentation"]>["content"] {
    return pending.presentation?.content ?? projectSessionPendingRequestContentV1({
        kind: pending.kind, tool: pending.tool, arguments: pending.arguments,
    });
}

function withoutPresentation({ presentation: _presentation, ...pending }: Pending) {
    return pending;
}

/** Present the result of the already-admitted status read. The answer Action admits its own calls. */
export async function presentSessionRequestCard(
    request: FastifyRequest,
    outcome: unknown,
    selectedOccurrence: boolean,
    answerActionAvailable: boolean,
) {
    const parsed = SessionStatusActionResultV1Schema.safeParse(outcome);
    if (!parsed.success) return { textResult: outcome };
    if (!("session" in parsed.data)) {
        return {
            textResult: outcome,
            ...(parsed.data.code === "encryption_material_unavailable"
                ? { structuredContent: await unreadableSessionRequestCard(request) } : {}),
        };
    }

    const {
        session, pendingRequests, triggeringPendingRequest, requestPresentationEmpty, requestAnswerActionAvailable, ...status
    } = parsed.data;
    const textResult = {
        ...status,
        session,
        pendingRequests: pendingRequests?.map(withoutPresentation) ?? pendingRequests,
        ...(triggeringPendingRequest ? { triggeringPendingRequest: withoutPresentation(triggeringPendingRequest) } : {}),
    };
    const displayed = selectedOccurrence ? triggeringPendingRequest ? [triggeringPendingRequest] : [] : pendingRequests;
    const pending = displayed?.length === 1 ? displayed[0] : undefined;
    const machineId = session.machineId;
    const grant = request.apiTokenPrincipal?.grant;
    const machine = machineId ? (await readAccessibleMachineOpeningsInTx(db, {
        actorAccountId: request.userId, machineIds: [machineId], contentProjection: "accessOnly", includeManagedWakeAvailability: false,
    })).get(machineId)?.machine : undefined;
    const online = machine ? classifyMachineAvailabilityState(machine) === "available"
        && !readMachineOnlineAvailabilityDiagnostic(machine, true) : null;
    const common = {
        session: { id: session.id, title: session.title ?? null },
        computer: { name: session.host ?? null, online },
        canAnswer: false,
        url: await requestCardUrl(request, session.id),
    };
    if (pendingRequests == null || !displayed?.length) {
        const state = pendingRequests == null && !requestPresentationEmpty ? "unreadable" : selectedOccurrence ? "closed" : "nothing_waiting";
        return { textResult, structuredContent: { ...common, kind: null, state } };
    }
    if (!pending) {
        const items = displayed.map(item => {
            const content = readRequestContent(item);
            return content.kind === "permission"
                ? { kind: content.kind, title: content.title, ...(content.plan ? { plan: true } : {}) }
                : { kind: content.kind, title: content.questions[0]?.text ?? item.tool };
        });
        return { textResult, structuredContent: { ...common, kind: "several", items } };
    }

    const content = readRequestContent(pending);
    const selector = SessionStatusPendingRequestSelectorV1Schema.safeParse({
        requestId: pending.requestId, turnId: pending.turnId,
        requestCreatedAt: pending.presentation?.requestCreatedAt,
    });
    const refresh = selector.success && selector.data.requestCreatedAt !== undefined ? { refresh: selector.data } : {};
    if (content.kind === "permission") {
        const { kind, ...permission } = content;
        return { textResult, structuredContent: { ...common, ...refresh, kind, permission } };
    }
    const inputAllowed = session.effectiveAccess?.capabilities.submitAgentInput === true;
    const targetGranted = !grant || evaluateApiTokenGrantV1({
        grant, actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, surface: "mcp",
        target: { kind: "session", sessionId: session.id }, targetMachineId: machineId,
    }).ok;
    const answer = content.singleChoiceAnswer;
    if (answerActionAvailable && requestAnswerActionAvailable === true && inputAllowed && targetGranted
        && online === true && refresh.refresh && answer) {
        const questions = content.questions.map(question => ({
            ...question,
            key: answer.key,
            choices: question.choices.map((choice, index) => ({ ...choice, value: answer.values[index] })),
        }));
        return { textResult, structuredContent: {
            ...common, ...refresh, kind: "question", questions, request: refresh.refresh, canAnswer: true,
        } };
    }
    return { textResult, structuredContent: { ...common, ...refresh, kind: "question", questions: content.questions } };
}
