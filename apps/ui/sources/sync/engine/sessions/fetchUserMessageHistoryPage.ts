import type { SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { isHostWrittenInput, isUnattributedHostInput, readHostFollowInput, readMessageDisplayText, transcriptBlockIndexFromContentIndex } from "@happier-dev/session-core/messages";

import {
    runSessionMessagesPagePipeline,
    SessionMessagePageResponseError,
    type SessionMessagesEncryption,
    type SessionMessagesEncryptionMode,
} from './sessionMessagesPagePipeline';

export const USER_MESSAGE_HISTORY_REMOTE_PAGE_SIZE = 40;

/**
 * Roles requested for session history. `role=user` is sent alongside so a server that predates
 * the multi-role filter still answers with a narrower user-only page instead of erroring; the
 * returned rows are always classified here, so a server that ignores both params cannot corrupt
 * the result either.
 */
export const SESSION_MESSAGE_HISTORY_REMOTE_ROLES: readonly SessionMessageRole[] = ['user', 'agent'];
export const SESSION_MESSAGE_HISTORY_REMOTE_ROLES_QUERY = SESSION_MESSAGE_HISTORY_REMOTE_ROLES.join(',');

/**
 * Captured agent/tool text is a navigation subtitle source, never replayed as input, so it is
 * clamped at ingestion to keep long replies out of memory. User prompts are intentionally kept
 * verbatim: composer history restores them into the input.
 */
const AGENT_HISTORY_TEXT_CAPTURE_LIMIT = 512;

export type SessionMessageHistoryRemoteRole = 'user' | 'assistant' | 'tool';

/**
 * Rows are ordered newest-first (descending seq) and successive pages are strictly older, so
 * concatenating pages in fetch order stays globally newest-first. Composer history walks that
 * array positionally from the most recent prompt; navigation re-sorts by seq and is order-agnostic.
 */
export type SessionMessageHistoryRemoteRow = Readonly<{
    messageId: string;
    routeMessageId: string;
    seq: number;
    createdAt: number;
    role: SessionMessageHistoryRemoteRole;
    transcriptBlockIndex?: number;
    text: string;
    /** Set on a followed update, whose text is written for the Agent and never shown. */
    followInput?: SessionFollowInputV1;
    /** The host wrote this for the Agent: it's no prompt of the person, so nobody gets it back to send again. */
    hostWritten?: true;
}>;

export type FetchUserMessageHistoryPageResult =
    | Readonly<{ status: 'loaded'; rows: SessionMessageHistoryRemoteRow[]; hasMore: boolean; nextBeforeSeq: number | null }>
    | Readonly<{ status: 'not_ready' | 'unsupported' | 'error' }>;

// `runSessionMessagesPagePipeline` only logs when it skips an unknown session, which this caller
// never reports; history pages have no debug-log surface of their own.
const SILENT_HISTORY_PAGE_LOG = { log: () => undefined };

function normalizeHistoryPageLimit(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return USER_MESSAGE_HISTORY_REMOTE_PAGE_SIZE;
    return Math.min(100, Math.max(1, Math.trunc(value)));
}

function normalizeBeforeSeq(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(1, Math.trunc(value));
}

function normalizeFiniteInteger(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.trunc(value);
}

function clampAgentHistoryText(value: string): string {
    return value.length <= AGENT_HISTORY_TEXT_CAPTURE_LIMIT
        ? value
        : value.slice(0, AGENT_HISTORY_TEXT_CAPTURE_LIMIT).trimEnd();
}

/**
 * Agent rows collapse to the last readable text block, falling back to the last tool call.
 * Thinking blocks are deliberately skipped: they never stand in for a reply preview.
 */
function readAgentHistoryText(
    content: Extract<NormalizedMessage, { role: 'agent' }>['content'],
): Pick<SessionMessageHistoryRemoteRow, 'role' | 'text' | 'transcriptBlockIndex'> | null {
    type AgentPreview = Pick<SessionMessageHistoryRemoteRow, 'role' | 'text' | 'transcriptBlockIndex'>;
    let agentPreview: AgentPreview | null = null;
    let toolPreview: AgentPreview | null = null;
    for (const [index, block] of content.entries()) {
        const transcriptBlockIndex = transcriptBlockIndexFromContentIndex(index);
        if (block.type === 'text') {
            const text = block.text.trim();
            if (text) agentPreview = { role: 'assistant', text: clampAgentHistoryText(text), transcriptBlockIndex };
        } else if (block.type === 'tool-call' && !block.permission) {
            const text = (block.description ?? block.name).trim();
            if (text) toolPreview = { role: 'tool', text: clampAgentHistoryText(text), transcriptBlockIndex };
        }
    }
    return agentPreview ?? toolPreview;
}

function buildHistoryRow(message: NormalizedMessage, ownerAccountId?: string): SessionMessageHistoryRemoteRow | null {
    const seq = normalizeFiniteInteger(message.seq);
    const createdAt = normalizeFiniteInteger(message.createdAt);
    if (seq === null || createdAt === null) return null;

    const identity = {
        messageId: message.id,
        routeMessageId: `server:${message.id}`,
        seq,
        createdAt,
    } as const;

    if (message.role === 'user') {
        if (isUnattributedHostInput(message, ownerAccountId)) return null;
        const text = readMessageDisplayText({ text: message.content.text, displayText: message.meta?.displayText });
        if (!text.trim()) return null;
        const followInput = readHostFollowInput(message, undefined, ownerAccountId);
        return { ...identity, role: 'user', text, ...(followInput ? { followInput } : {}),
            ...(isHostWrittenInput(message, undefined, ownerAccountId) ? { hostWritten: true as const } : {}) };
    }
    if (message.role === 'agent') {
        const agentText = readAgentHistoryText(message.content);
        return agentText ? { ...identity, ...agentText } : null;
    }
    return null;
}

/**
 * The shared page pipeline hands `older` pages back ascending because the transcript renders them
 * that way. History rows are ordered here, once, instead of at each consumer.
 */
export function compareHistoryRowsNewestFirst(a: SessionMessageHistoryRemoteRow, b: SessionMessageHistoryRemoteRow): number {
    if (a.seq !== b.seq) return b.seq - a.seq;
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return b.messageId.localeCompare(a.messageId);
}

function classifyHistoryPageFailure(error: unknown): 'unsupported' | 'error' {
    if (!(error instanceof SessionMessagePageResponseError)) return 'error';
    // Older servers can reject the role filter or return an incompatible response shape.
    // A 404 isn't one of them: the route exists here, so it means this Session isn't visible to the reader.
    if (error.code === 'invalid_response' || error.status === 400 || error.status === 405 || error.status === 501) {
        return 'unsupported';
    }
    return 'error';
}

export async function fetchUserMessageHistoryPage(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    ownerAccountId?: string;
    beforeSeq?: number | null;
    limit?: number;
    sessionEncryptionMode?: SessionMessagesEncryptionMode;
    request: (path: string) => Promise<Response>;
    getSessionEncryption: (sessionId: string) => SessionMessagesEncryption | null;
    /**
     * Ask the server for the TURN projection instead of a raw role-filtered page.
     *
     * Only pass this when `capabilities.session.messages.turns` is advertised. The rows are the
     * same shape and the same order — every prompt plus that turn's final reply — so the
     * caller's turn assembly is unchanged; what changes is that the replies this page never
     * used are no longer transferred or decrypted.
     */
    turnProjection?: boolean;
}>): Promise<FetchUserMessageHistoryPageResult> {
    const sessionId = String(params.sessionId ?? '').trim();
    if (!sessionId) return { status: 'not_ready' };

    const sessionEncryptionMode = params.sessionEncryptionMode === 'plain' ? 'plain' : 'e2ee';
    if (sessionEncryptionMode === 'e2ee' && !params.getSessionEncryption(sessionId)) {
        return { status: 'not_ready' };
    }

    const limit = normalizeHistoryPageLimit(params.limit);
    const beforeSeq = normalizeBeforeSeq(params.beforeSeq);
    const requestPath = buildSessionMessagesPath({
        sessionId,
        scope: 'main',
        role: 'user',
        roles: SESSION_MESSAGE_HISTORY_REMOTE_ROLES,
        limit,
        ...(params.turnProjection === true ? { projection: 'turns' as const } : {}),
        ...(beforeSeq !== null ? { beforeSeq } : {}),
    });

    try {
        const page = await runSessionMessagesPagePipeline({
            sessionId,
            serverId: params.serverId,
            purpose: 'older',
            page: {
                direction: 'older',
                requestPath,
                scope: 'main',
                limit,
                ...(beforeSeq !== null ? { beforeSeq } : {}),
            },
            // History pages are a read-only projection: they never touch the transcript store and
            // must not re-emit task lifecycle events already handled by the transcript pipeline.
            lifecyclePolicy: 'suppress',
            sessionEncryptionMode,
            getSessionEncryption: params.getSessionEncryption,
            request: params.request,
            sessionReceivedMessages: new Map<string, Map<string, number>>(),
            applyMessages: () => undefined,
            log: SILENT_HISTORY_PAGE_LOG,
        });

        const rows: SessionMessageHistoryRemoteRow[] = [];
        for (const message of page.normalizedMessages) {
            const row = buildHistoryRow(message, params.ownerAccountId);
            if (row) rows.push(row);
        }
        rows.sort(compareHistoryRowsNewestFirst);

        return {
            status: 'loaded',
            rows,
            hasMore: page.page.hasMore === true,
            nextBeforeSeq: typeof page.page.nextBeforeSeq === 'number' ? page.page.nextBeforeSeq : null,
        };
    } catch (error) {
        return { status: classifyHistoryPageFailure(error) };
    }
}
