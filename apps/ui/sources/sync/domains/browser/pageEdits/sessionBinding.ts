import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';

import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';

import { readPageEditorSessionTurn } from './sessionTurn';
import type { PageEditorAgentTurn, PageEditorPart } from './types';

export type PageEditorSessionBinding = Readonly<{
    getSnapshot: () => PageEditorAgentTurn | null;
    subscribe: (listener: () => void) => () => void;
    say: (text: string, part: PageEditorPart | null) => Promise<Readonly<{ sessionId: string }>>;
}>;

export class PageEditorSessionError extends Error {
    constructor(readonly code: string, readonly failure?: ActionExecuteFailure) {
        super(code);
    }
}

export type PageEditorSessionSubmission = Readonly<{ kind: 'sent'; sessionId: string }>
    | Readonly<{ kind: 'blocked'; errorCode: string; sessionId?: string;
        /** The sender's own refusal, where it says more than "not sent". */
        failure?: ActionExecuteFailure }>;

/** Hold the editor's exact Session across sends and read its pushed state on the same Home and Account. */
export function createPageEditorSessionBinding(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    readPageAddress: () => string | null;
    readNavigationKey?: () => string | null;
    /** The ordinary composer owns selection, attachments, delivery, and the actual created Session receipt. */
    submit: (request: Readonly<{
        sessionId: string | null;
        pageAddress: string;
        text: string;
        part: PageEditorPart | null;
        signal: AbortSignal;
    }>) => Promise<PageEditorSessionSubmission>;
}>): PageEditorSessionBinding & Readonly<{ getSessionId: () => string | null }> {
    const { lifetime } = input;
    const { scope } = lifetime;
    let sessionId: string | null = null;
    let tail: Promise<unknown> = Promise.resolve();
    let snapshot: PageEditorAgentTurn | null = null;
    let previousSession: ReturnType<typeof selectHomeQualifiedSession> = null;
    let previousTranscript: unknown;
    const listeners = new Set<() => void>();
    let stopObserving: (() => void) | undefined;

    function getSnapshot() {
        if (!sessionId || !lifetime.isCurrent() || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)) return null;
        const state = storage.getState();
        const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, scope.serverId);
        const address = { sessionId, serverId: scope.serverId };
        const transcript = session?.latestTurnStatus === 'completed'
            ? readStoredSessionTranscriptForAddress(state, address, { activeServerId: scope.serverId }) : null;
        if (session === previousSession && transcript === previousTranscript) return snapshot;
        previousSession = session;
        previousTranscript = transcript;
        const next = readPageEditorSessionTurn(session, transcript ? readStoredSessionMessagesFromStateLike(transcript) : undefined);
        if (next?.turnId !== snapshot?.turnId || next?.state !== snapshot?.state
            || next?.agentId !== snapshot?.agentId || next?.answer !== snapshot?.answer) snapshot = next;
        return snapshot;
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
        getSessionId: () => sessionId,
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
        say(text, part) {
            if (!lifetime.isCurrent()) return Promise.reject(new PageEditorSessionError('action_account_scope_changed'));
            const pageAddress = input.readPageAddress();
            const navigationKey = input.readNavigationKey?.();
            if (!pageAddress) return Promise.reject(new PageEditorSessionError('page_unavailable'));
            const submission = tail.then(async () => {
                if (!lifetime.isCurrent()) throw new PageEditorSessionError('action_account_scope_changed');
                if (navigationKey !== input.readNavigationKey?.()) throw new PageEditorSessionError('browser_context_navigation_stale');
                const abort = new AbortController();
                const retirement = lifetime.onRetire(() => abort.abort());
                let result: PageEditorSessionSubmission;
                try {
                    result = await input.submit({ sessionId, pageAddress, text, part, signal: abort.signal });
                } finally {
                    retirement.dispose();
                }
                if (!lifetime.isCurrent()) throw new PageEditorSessionError('action_account_scope_changed');
                if (result.sessionId && sessionId && result.sessionId !== sessionId) throw new PageEditorSessionError('session_binding_changed');
                if (!sessionId && result.sessionId) {
                    sessionId = result.sessionId;
                    observeSession();
                    notify();
                }
                if (result.kind === 'blocked') throw new PageEditorSessionError(result.errorCode, result.failure);
                return { sessionId: result.sessionId };
            });
            tail = submission.catch(() => {});
            return submission;
        },
    };
}
