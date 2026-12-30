import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readUnsupportedContentMeta } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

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

/** How far a computer's clock may run behind the Home's. */
const CLOCK_DIFFERENCE_MS = 5 * 60_000;

type ReadableSession = Pick<Session, 'id' | 'encryptionMode' | 'createdAt'>;
/** What the person wrote, oldest first, each with whether the Agent wrote anything before the next of it. */
type HomeConversation = readonly Readonly<{ text: string; answered: boolean }>[];
type ComputerMessage = Readonly<{ role: 'user' | 'agent'; text: string }>;

/** Words of the Agent's own; its thinking and tool work aren't an answer. */
const isAnswer = (message: NormalizedMessage) => message.role === 'agent'
    && message.meta?.phase !== 'commentary'
    && message.content.some(part => part.type === 'text' && part.text.trim() !== '');

/** `null` when the Home's prompts or answers can't be determined. */
async function readHomeConversation(authority: ServerAccountRequestAuthority, session: ReadableSession, agentId: string, isCurrent: () => boolean): Promise<HomeConversation | null> {
    const readRows = async (role: 'user' | 'agent', beforeSeq?: number) => {
        const result = await runSessionMessagesPagePipeline({
            sessionId: session.id,
            agentId,
            sessionEncryptionMode: session.encryptionMode === 'plain' ? 'plain' : 'e2ee',
            page: { direction: 'older', scope: 'main', beforeSeq,
                requestPath: buildSessionMessagesPath({ sessionId: session.id, scope: 'main', roles: [role], beforeSeq }) },
            purpose: 'older',
            lifecyclePolicy: 'suppress',
            getSessionEncryption: id => authority.context.encryption?.getSessionEncryption(id) ?? null,
            sessionReceivedMessages: new Map(),
            request: path => authority.request(path),
            shouldContinue: isCurrent,
            applyMessages: () => {},
            // The words of a conversation never reach a log.
            log: { log: () => {} },
        });
        if (result.skippedSuperseded || result.skippedMissingSession) return null;
        const presented = new Map(result.normalizedMessages.map(message => [message.id, message]));
        // Null means unreadable. An opened row can have no transcript presentation.
        const readMessage = (id: string) => {
            const message = presented.get(id);
            if (result.unopenedMessageIds?.has(id) || (message && readUnsupportedContentMeta(message.meta))) return null;
            return message;
        };
        return { page: result.page, readMessage };
    };
    const pages: { text: string; seq: number }[][] = [];
    const answers: number[] = [];
    let beforeSeq: number | undefined;
    for (;;) {
        const rows = await readRows('user', beforeSeq);
        if (!rows) return null;
        const texts: { text: string; seq: number }[] = [];
        for (const row of [...rows.page.messages].sort((left, right) => left.seq - right.seq)) {
            const message = rows.readMessage(row.id);
            if (message === null) return null;
            if (message === undefined) continue;
            if (message.role !== 'user') {
                const isToolResultOrPeer = message.role === 'agent' && message.content.length > 0
                    && message.content.every(part => part.type === 'tool-result' || (part.type === 'text' && part.peer));
                // 0.2 also stored some prompts, such as ones with pictures, in the Agent's output shape.
                if (row.messageRole === 'user' && !isToolResultOrPeer && message.meta?.phase !== 'commentary') return null;
                if (isAnswer(message)) answers.push(row.seq);
                continue;
            }
            const text = sameLineEnds(message.content.text);
            if (!text) return null;
            texts.push({ text, seq: row.seq });
        }
        pages.unshift(texts);
        if (!rows.page.hasMore) break;
        const next = rows.page.nextBeforeSeq;
        if (typeof next !== 'number' || next === beforeSeq) return null;
        beforeSeq = next;
    }
    const questions = pages.flat();
    const conversation: { text: string; answered: boolean }[] = [];
    let next: number | undefined;
    for (const { text, seq } of questions.reverse()) {
        const isAnswered = () => answers.some(answer => answer > seq && (next === undefined || answer < next));
        // Keep paging behind tool work until we find an answer or reach this question.
        let cursor = next;
        while (!isAnswered() && (cursor === undefined || cursor - seq > 1)) {
            const rows = await readRows('agent', cursor);
            if (!rows) return null;
            for (const row of rows.page.messages) {
                const message = rows.readMessage(row.id);
                if (message === null && row.seq > seq) return null;
                // A page can also settle an earlier question.
                if (message && isAnswer(message)) answers.push(row.seq);
            }
            if (isAnswered() || !rows.page.hasMore) break;
            const older = rows.page.nextBeforeSeq;
            if (typeof older !== 'number' || (cursor !== undefined && older >= cursor)) return null;
            cursor = older;
        }
        conversation.unshift({ text, answered: isAnswered() });
        next = seq;
    }
    return conversation;
}

/**
 * The Agent's own conversation, oldest first; `null` when it can't be read to its end. What the person wrote before
 * the Session began isn't what the Home stored of it, even when the words are the same, so it is left out.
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
        const messages = normalizeExternalSessionTranscriptMessages(page.items).flatMap((message): ComputerMessage[] => {
            if (message.isSidechain) return [];
            if (isAnswer(message)) return [{ role: 'agent', text: '' }];
            return message.role === 'user' && (ownTime.get(message.id) ?? -Infinity) >= began
                ? [{ role: 'user', text: sameLineEnds(message.content.text) }] : [];
        });
        if (direction === 'newer') pages.push(messages);
        else pages.unshift(messages);
        if (!page.hasMore) return pages.flat();
        if (!page.nextCursor || page.nextCursor === cursor) return null;
        cursor = page.nextCursor;
    }
}

/**
 * Whether each text the Home holds stands in the computer's conversation, in the same order, and an answer wherever
 * the Home has one before the next text. Happier or the Agent may have put lines around a text, or sent two waiting
 * messages as one, which then share an answer; but it must fill whole lines, so that "ok" isn't found inside another
 * word. Every text needs its own place: the same text twice is looked for twice.
 */
function holdsConversation(computer: readonly ComputerMessage[], home: HomeConversation): boolean {
    let message = 0;
    let from = 0;
    let owesAnswer = false;
    const holdsTexts = home.every(({ text, answered }) => {
        for (; message < computer.length; message++, from = 0) {
            const { role, text: written } = computer[message]!;
            if (role === 'agent') owesAnswer = false;
            const at = role === 'user' ? `\n${written}\n`.indexOf(`\n${text}\n`, from) : -1;
            if (at < 0) continue;
            // `from` is past the start only while this message also holds the text before. The same words once more
            // further on don't make up for the answer missing here.
            if (owesAnswer && from === 0) return false;
            // The line break after this text can begin the next one.
            from = at + text.length + 1;
            owesAnswer ||= answered;
            return true;
        }
        return false;
    });
    return holdsTexts && (!owesAnswer || computer.slice(message).some(({ role }) => role === 'agent'));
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
 * `found` only when everything the person wrote on the Home's side, and an answer wherever the Home has one, is in the
 * linked conversation. In 0.2, `/clear` and `/resume` pointed a Session at another conversation while the Home kept
 * what came before.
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
