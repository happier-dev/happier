import { readClaudeTextBlockRun } from '@happier-dev/protocol/agents/claude';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { TranscriptPeerSenderV1 } from '@happier-dev/protocol/sessions/messages/transcriptPeerSenderV1';
import { readUnsupportedContentMeta } from '@happier-dev/session-core/messages';
import type { NormalizedMessage, RawRecord } from '@happier-dev/session-core/raw';

import { isAbortError } from '@/sync/http/abortError';
import { readHomeTransportFailure, serverFetch } from '@/sync/http/client';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readExternalSessionLink, type ExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { ensureSessionMetadataInventoryForServerAccountScope } from '@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { runSessionMessagesPagePipeline, SessionMessagePageResponseError } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { machineExternalSessionTranscriptPage } from '@/sync/ops/machineExternalSessions';
import { isExplicitlyRetryableError, isServerFetchReadSupersededError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { normalizeExternalSessionTranscriptMessages } from '@/sync/runtime/external/normalizeExternalSessionTranscriptMessages';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

/**
 * A "Direct" Session brought from 0.2: its conversation belongs to the Agent on a computer, and 0.2 stored
 * messages of it on the Home as well. 0.3 never makes this pair: a conversation that stays with the Agent is
 * `machine_only` on the Home, and keeping one on the Home removes its link. One that was only opened has no rows.
 */
export function isDirectHomeCopy(row: SessionListRenderableSession): boolean {
    return row.currentStorageState === 'hosted' && row.seq > 0
        && row.metadata?.externalSessionV1 != null
        && isSessionAccessOwner(row.access, row.accessLevel);
}

/** Every such Session of this Account, archived ones included, newest first. */
export async function readDirectHomeCopies(account: ServerAccountScopeLifetime, signal: AbortSignal): Promise<readonly SessionListRenderableSession[]> {
    await ensureSessionMetadataInventoryForServerAccountScope({ scope: account.scope, accountLifetime: account, signal });
    const rows = readSessionListRowsForServerId(storage.getState().sessionListRowsByServerId, account.scope.serverId) ?? {};
    return Object.values(rows).filter(isDirectHomeCopy).sort((left, right) => right.updatedAt - left.updatedAt);
}

/**
 * `missing`: the computer didn't show the whole of what the Home holds, so the copy may be the only place for some of
 * it. `unreachable`: it couldn't be asked.
 */
export type DirectOriginal = 'found' | 'missing' | 'unreachable';

const sameLineEnds = (text: string) => text.replace(/\r\n?/g, '\n').trim();
const sameReplyText = (text: string) => text.replace(/\r\n?/g, '\n').replace(/^(?:\n)+|(?:\n)+$/g, '');

/** How far a computer's clock may run behind the Home's. */
const CLOCK_DIFFERENCE_MS = 5 * 60_000;

type ReadableSession = Pick<Session, 'id' | 'encryptionMode' | 'createdAt'>;
type Reply = Readonly<{ text: string; peer?: TranscriptPeerSenderV1 }>;
type HomeTurn = Readonly<{ text: string; answers: readonly Reply[] }>;
type ComputerMessage = Readonly<{ role: 'user'; text: string }> | (Readonly<{ role: 'agent' }> & Reply);

/** Agent replies and delivered peer reports, in their presentation order. */
function readReplies(message: NormalizedMessage): Reply[] {
    if (message.role !== 'agent') return [];
    return message.content.flatMap(part => {
        if (part.type !== 'text' || (!part.peer && message.meta?.phase === 'commentary')) return [];
        const text = sameReplyText(part.text);
        return text ? [{ text, ...(part.peer ? { peer: part.peer } : {}) }] : [];
    });
}

/** The legacy Claude writer saved one native row before the reader turns each text run into a reply. */
function readHomeReplies(message: NormalizedMessage, source: RawRecord): Reply[] {
    const replies = readReplies(message);
    if (replies.length < 2 || replies.some(reply => reply.peer) || source.role !== 'agent' || source.content.type !== 'output') {
        return replies;
    }
    const row = source.content.data;
    if (row.type !== 'assistant' || !('message' in row)) return replies;
    const body = row.message;
    if (!body || typeof body !== 'object' || !('content' in body) || !Array.isArray(body.content)) {
        return replies;
    }
    const blocks: readonly unknown[] = body.content;
    const grouped: Reply[] = [];
    for (let index = 0; index < blocks.length;) {
        const run = readClaudeTextBlockRun(blocks, index);
        if (!run) {
            index++;
            continue;
        }
        grouped.push({ text: sameReplyText(run.text) });
        index = run.next;
    }
    return grouped;
}

/** `null` when the Home's prompts or answers can't be determined. */
async function readHomeConversation(authority: ServerAccountRequestAuthority, session: ReadableSession, agentId: string,
    isCurrent: () => boolean): Promise<readonly HomeTurn[] | null> {
    const conversation: HomeTurn[] = [];
    let answers: Reply[] = [];
    let beforeSeq: number | undefined;
    for (;;) {
        const openedRows = new Map<string, { message: NormalizedMessage; replies: readonly Reply[] }>();
        const result = await runSessionMessagesPagePipeline({
            sessionId: session.id,
            agentId,
            sessionEncryptionMode: session.encryptionMode === 'plain' ? 'plain' : 'e2ee',
            page: { direction: 'older', scope: 'all', beforeSeq,
                requestPath: buildSessionMessagesPath({ sessionId: session.id, scope: 'all', beforeSeq }) },
            purpose: 'older',
            lifecyclePolicy: 'suppress',
            getSessionEncryption: id => authority.context.encryption?.getSessionEncryption(id) ?? null,
            sessionReceivedMessages: new Map(),
            request: path => authority.request(path),
            shouldContinue: isCurrent,
            applyMessages: () => {},
            onNormalizedRow: (message, source) => {
                openedRows.set(message.id, { message, replies: readHomeReplies(message, source) });
            },
            // The words of a conversation never reach a log.
            log: { log: () => {} },
        });
        if (result.skippedSuperseded || result.skippedMissingSession || result.unopenedMessageIds?.size) return null;
        for (const row of result.page.messages) {
            const opened = openedRows.get(row.id);
            if (!opened) continue; // An opened row can have no transcript presentation.
            const { message, replies } = opened;
            if (readUnsupportedContentMeta(message.meta)) return null;
            if (message.isSidechain) {
                // A regular Computer page does not supply the child conversation for comparison.
                if (message.role === 'user' || replies.length > 0) return null;
                continue;
            }
            if (message.role === 'user') {
                const text = sameLineEnds(message.content.text);
                if (!text) return null;
                conversation.push({ text, answers: answers.reverse() });
                answers = [];
                continue;
            }
            const isToolResultOrPeer = message.role === 'agent' && message.content.length > 0
                && message.content.every(part => part.type === 'tool-result' || (part.type === 'text' && part.peer));
            // 0.2 also stored some prompts, such as ones with pictures, in the Agent's output shape.
            if (row.messageRole === 'user' && !isToolResultOrPeer && message.meta?.phase !== 'commentary') return null;
            for (let index = replies.length - 1; index >= 0; index--) answers.push(replies[index]!);
        }
        if (!result.page.hasMore) break;
        const next = result.page.nextBeforeSeq;
        if (typeof next !== 'number' || (beforeSeq !== undefined && next >= beforeSeq)) return null;
        beforeSeq = next;
    }
    // A visible answer with no prompt cannot be assigned to a turn.
    return answers.length ? null : conversation.reverse();
}

/**
 * The Agent's own conversation, oldest first. Returns `null` when it can't be read to its end.
 * Prompts without a time in this Session can end a turn but can't match a Home prompt.
 */
async function readComputerConversation(account: ServerAccountScopeLifetime, session: ReadableSession, link: ExternalSessionLink,
    signal: AbortSignal): Promise<readonly ComputerMessage[] | null> {
    const { serverId, accountId } = account.scope;
    const began = session.createdAt - CLOCK_DIFFERENCE_MS;
    let direction: 'newer' | 'older' = 'newer';
    let cursor: string | undefined;
    const pages: ComputerMessage[][] = [];
    for (;;) {
        const page = await machineExternalSessionTranscriptPage({
            machineId: link.machineId, agentId: link.agentId, remoteSessionId: link.remoteSessionId, source: link.source,
            direction, ...(cursor === undefined ? {} : { cursor }),
        }, { serverId, accountId, signal });
        if (!page.ok) {
            // Some Agents can only be read backwards from the end.
            if (direction === 'older' || cursor !== undefined) return null;
            direction = 'older';
            continue;
        }
        // The reader leaves out what it can't read and says so. A cut with more pages behind it is an ordinary page.
        if (page.diagnostics?.some(({ severity }) => severity === 'required') || (page.truncated && !page.hasMore)) return null;
        // An opened message shows a neighbour's time when it has none of its own.
        const ownTime = new Map(page.items.map(item => [item.id, item.createdAtMs]));
        const messages: ComputerMessage[] = [];
        for (const message of normalizeExternalSessionTranscriptMessages(page.items)) {
            // Required diagnostics above protect missing content. A display placeholder can't match text.
            if (message.isSidechain || readUnsupportedContentMeta(message.meta)) continue;
            if (message.role === 'user') {
                const text = (ownTime.get(message.id) ?? -Infinity) >= began ? sameLineEnds(message.content.text) : '';
                messages.push({ role: 'user', text });
            } else {
                for (const reply of readReplies(message)) messages.push({ role: 'agent', ...reply });
            }
        }
        if (direction === 'newer') pages.push(messages);
        else pages.unshift(messages);
        if (!page.hasMore) return pages.flat();
        if (!page.nextCursor || page.nextCursor === cursor) return null;
        cursor = page.nextCursor;
    }
}

/** The newline ending this match can start the next match. */
function wholeLineEnd(written: string, text: string, from: number): number {
    const start = written.indexOf(`\n${text}\n`, from);
    return start === -1 ? -1 : start + text.length + 1;
}

/** Waiting prompts can share a Computer prompt. Each reply consumes one whole Computer reply. */
function holdsConversation(computer: readonly ComputerMessage[], home: readonly HomeTurn[]): boolean {
    let turn = 0;
    let answers: readonly Reply[] = [];
    let answer = 0;
    for (const message of computer) {
        if (message.role === 'user') {
            if (answer < answers.length) return false;
            answers = [];
            answer = 0;
            const written = `\n${message.text}\n`;
            let from = 0;
            while (turn < home.length) {
                const expected = home[turn]!;
                from = wholeLineEnd(written, expected.text, from);
                if (from === -1) break;
                turn++;
                if (expected.answers.length > 0) {
                    answers = expected.answers;
                    break;
                }
            }
        } else {
            const expected = answers[answer];
            if (expected?.text === message.text
                && expected.peer?.name === message.peer?.name
                && expected.peer?.handback === message.peer?.handback) answer++;
        }
        if (turn === home.length && answer === answers.length) return true;
    }
    return false;
}

/** The Home couldn't answer just now, so the same question can succeed later. */
function isTemporaryHomeFailure(error: unknown): boolean {
    const status = error instanceof SessionSnapshotReadError ? error.httpStatus
        : error instanceof SessionMessagePageResponseError && error.code === 'http_error' ? error.status : undefined;
    if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status < 600);
    // Reading the body can fail after Home has sent the headers.
    const requestError = error instanceof SessionMessagePageResponseError && error.stage === 'response_json' ? error.cause : error;
    return isAbortError(requestError) || isServerFetchReadSupersededError(requestError)
        || Boolean(readHomeTransportFailure(requestError)) || isExplicitlyRetryableError(requestError);
}

/**
 * `found` only when the linked conversation contains the Home's prompts and their answer text. In 0.2,
 * `/clear` and `/resume` pointed a Session at another conversation while the Home kept what came before.
 */
async function readOriginal(account: ServerAccountScopeLifetime, authority: ServerAccountRequestAuthority, session: ReadableSession,
    link: ExternalSessionLink, signal: AbortSignal): Promise<DirectOriginal> {
    const machine = resolveServerScopedMachine(storage.getState(), account.scope.serverId, link.machineId);
    if (machine && resolveMachineReachability(account.scope, machine) === 'unreachable') return 'unreachable';
    const home = await readHomeConversation(authority, session, link.agentId, () => !signal.aborted && account.isCurrent()).catch((error: unknown) => {
        if (isTemporaryHomeFailure(error)) throw error;
        // An unopened copy (including one whose key no longer works) stays protected.
        return null;
    });
    if (!home?.length) return 'missing';
    try {
        const computer = await readComputerConversation(account, session, link, signal);
        return computer && holdsConversation(computer, home) ? 'found' : 'missing';
    } catch {
        return 'unreachable';
    }
}

/**
 * Asks each computer for the Agent's own conversation, through the reader that opens a linked one. One question at
 * a time per computer; computers answer side by side.
 */
export async function findDirectOriginals(input: Readonly<{
    account: ServerAccountScopeLifetime;
    sessionIds: readonly string[];
    signal: AbortSignal;
    onResult: (sessionId: string, original: DirectOriginal) => void;
}>): Promise<void> {
    const { account, signal, onResult } = input;
    const links = new Map<string, [ReadableSession, ExternalSessionLink][]>();
    await runWithServerRequestAuthorityForServerAccountScope({
        scope: account.scope, signal, activeRequest: (path, init) => serverFetch(path, init),
    }, async authority => {
        // A list row names the link without its folder; the owner's own record holds it.
        const snapshots = await readSessionSnapshotsForAuthority({
            authority, sessionIds: input.sessionIds, includeTurns: false, ownerMetadataOnly: true, signal, isCurrent: account.isCurrent,
        });
        for (const sessionId of input.sessionIds) {
            const result = snapshots.get(sessionId);
            if (result && !result.ok && isTemporaryHomeFailure(result.error)) throw result.error;
            const session = result?.ok ? result.snapshot.session : null;
            const link = session ? readExternalSessionLink(readSessionOwnerMetadataView(session)) : null;
            if (!session || !link) onResult(sessionId, 'missing');
            else links.set(link.machineId, [...links.get(link.machineId) ?? [], [session, link]]);
        }
        await Promise.all([...links.values()].map(async sessions => {
            for (const [session, link] of sessions) {
                const original = await readOriginal(account, authority, session, link, signal);
                if (signal.aborted || !account.isCurrent()) return;
                onResult(session.id, original);
            }
        }));
    });
}
