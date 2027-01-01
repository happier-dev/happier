import type { PageEditorDraftPromptContextV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';

import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';

import { readPageEditorSessionTurn } from './sessionTurn';
import type { PageEditorAgentTurn, PageEditorPart } from './types';

export type PreparePageEditorDraft = (signal: AbortSignal) => Promise<Omit<PageEditorDraftPromptContextV1, 'serverId'>>;

export type PageEditorSessionBinding = Readonly<{
    getSnapshot: () => PageEditorAgentTurn | null;
    /** What that turn said was read. It stays away when the editor opens again. */
    putAwayTurn: (turnId: string) => void;
    subscribe: (listener: () => void) => () => void;
    say: (text: string, part: PageEditorPart | null, prepareDraft?: PreparePageEditorDraft) => Promise<Readonly<{ sessionId: string }>>;
}>;

export class PageEditorSessionError extends Error {
    constructor(readonly code: string, readonly failure?: ActionExecuteFailure, readonly personTold = false) {
        super(code);
    }
}

export type PageEditorSessionSubmission = Readonly<{ kind: 'sent'; sessionId: string }>
    | Readonly<{ kind: 'blocked'; errorCode: string; sessionId?: string;
        /** The sender's own refusal, where it says more than "not sent". */
        failure?: ActionExecuteFailure;
        /** New Session has said why in a window of its own. */
        personTold?: true }>;

type EditorSessionReceipt = Readonly<{ sessionId: string; pageAddress: string; putAwayTurnId?: string }>;
const editorSessions = new WeakMap<ServerAccountScopeLifetime, Map<string, EditorSessionReceipt>>();

/** Hold the editor's exact Session across sends and read its pushed state on the same Home and Account. */
export function createPageEditorSessionBinding(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    draftKey?: string;
    readPageAddress: () => string | null;
    readNavigationKey?: () => string | null;
    /** The ordinary composer owns selection, attachments, delivery, and the actual created Session receipt. */
    submit: (request: Readonly<{
        sessionId: string | null;
        pageAddress: string;
        text: string;
        part: PageEditorPart | null;
        signal: AbortSignal;
        prepareDraft?: PreparePageEditorDraft;
    }>) => Promise<PageEditorSessionSubmission>;
}>): PageEditorSessionBinding & Readonly<{ getSessionId: () => string | null; isCheckoutInUse: () => boolean }> {
    const { lifetime, draftKey } = input;
    const { scope } = lifetime;
    const account = readServerAccountScopeOwnerLifetime(lifetime);
    const previousReceipt = draftKey ? editorSessions.get(account)?.get(draftKey) : undefined;
    let sessionId = previousReceipt?.sessionId ?? null;
    let editorPageAddress = previousReceipt?.pageAddress ?? null;
    let putAwayTurnId = previousReceipt?.putAwayTurnId ?? null;
    let tail: Promise<unknown> | undefined;
    let snapshot: PageEditorAgentTurn | null = null;
    let previousSession: ReturnType<typeof selectHomeQualifiedSession> = null;
    let previousTranscript: unknown;
    let previousPageAddress: string | null = null;
    const listeners = new Set<() => void>();
    let stopObserving: (() => void) | undefined;

    function readTurn() {
        if (!sessionId || !lifetime.isCurrent() || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) return null;
        const state = storage.getState();
        const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, scope.serverId);
        const address = { sessionId, serverId: scope.serverId };
        const transcript = session?.latestTurnStatus === 'completed'
            ? readStoredSessionTranscriptForAddress(state, address, { activeServerId: scope.serverId }) : null;
        if (session === previousSession && transcript === previousTranscript && editorPageAddress === previousPageAddress) return snapshot;
        previousPageAddress = editorPageAddress;
        previousSession = session;
        previousTranscript = transcript;
        const turn = readPageEditorSessionTurn(session, transcript ? readStoredSessionMessagesFromStateLike(transcript) : undefined);
        const next = turn?.state === 'needsCode' && editorPageAddress ? { ...turn, pageAddress: editorPageAddress } : turn;
        if (next?.turnId !== snapshot?.turnId || next?.state !== snapshot?.state
            || next?.agentId !== snapshot?.agentId || next?.answer !== snapshot?.answer
            || next?.wish !== snapshot?.wish || next?.pageAddress !== snapshot?.pageAddress) snapshot = next;
        return snapshot;
    }

    function getSnapshot() {
        const turn = readTurn();
        return turn && turn.turnId === putAwayTurnId ? null : turn;
    }

    const notify = () => listeners.forEach(listener => listener());

    function observeSession() {
        stopObserving?.();
        stopObserving = sessionId && listeners.size > 0 ? storage.subscribe(notify, {
            sessions: [sessionId], sessionMessages: [sessionId], sessionLocalStateScope: true,
        }) : undefined;
    }

    return {
        getSnapshot,
        putAwayTurn(turnId) {
            putAwayTurnId = turnId;
            const receipts = editorSessions.get(account);
            const receipt = draftKey ? receipts?.get(draftKey) : undefined;
            if (draftKey && receipt) receipts?.set(draftKey, { ...receipt, putAwayTurnId: turnId });
            notify();
        },
        getSessionId: () => sessionId,
        isCheckoutInUse: () => sessionId !== null || tail !== undefined,
        subscribe(listener) {
            listeners.add(listener);
            if (listeners.size === 1) observeSession();
            const retirement = lifetime.onRetire(listener);
            return () => {
                retirement.dispose();
                listeners.delete(listener);
                if (listeners.size === 0) observeSession();
            };
        },
        say(text, part, prepareDraft) {
            if (!lifetime.isCurrent()) return Promise.reject(new PageEditorSessionError('action_account_scope_changed'));
            const pageAddress = input.readPageAddress();
            const navigationKey = input.readNavigationKey?.();
            if (!pageAddress) return Promise.reject(new PageEditorSessionError('page_unavailable'));
            const wasIdle = !tail && !sessionId;
            const submission = (tail ?? Promise.resolve()).then(async () => {
                if (!lifetime.isCurrent()) throw new PageEditorSessionError('action_account_scope_changed');
                if (navigationKey !== input.readNavigationKey?.()) throw new PageEditorSessionError('browser_context_navigation_stale');
                const abort = new AbortController();
                const retirement = lifetime.onRetire(() => abort.abort());
                let result: PageEditorSessionSubmission;
                try {
                    result = await input.submit({ sessionId, pageAddress, text, part, signal: abort.signal, prepareDraft });
                } finally {
                    retirement.dispose();
                }
                if (!lifetime.isCurrent()) throw new PageEditorSessionError('action_account_scope_changed');
                if (result.sessionId && sessionId && result.sessionId !== sessionId) throw new PageEditorSessionError('session_binding_changed');
                const firstSession = !sessionId && result.sessionId;
                if (firstSession) {
                    sessionId = firstSession;
                    observeSession();
                }
                if (result.kind === 'sent' && !editorPageAddress) {
                    editorPageAddress = pageAddress;
                    if (draftKey) {
                        let receipts = editorSessions.get(account);
                        if (!receipts) editorSessions.set(account, receipts = new Map());
                        receipts.set(draftKey, { sessionId: result.sessionId, pageAddress });
                    }
                    notify();
                } else if (firstSession) notify();
                if (result.kind === 'blocked') throw new PageEditorSessionError(result.errorCode, result.failure, result.personTold);
                return { sessionId: result.sessionId };
            });
            const settled = submission.finally(() => {
                if (tail !== queued) return;
                tail = undefined;
                if (!sessionId) notify();
            });
            const queued = settled.catch(() => {});
            tail = queued;
            if (wasIdle) notify();
            return settled;
        },
    };
}
