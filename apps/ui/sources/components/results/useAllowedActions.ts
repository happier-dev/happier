import * as React from 'react';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionForkVisualOriginV1Schema } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import { SessionMessagePageRowV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isSessionAllowedActionEventLocalId, TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { SessionReadBatchResponseV1Schema, type AllowedActionCursorV1, type AllowedActionReadRowV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { isRawTranscriptEventRecord, readRawTranscriptEventPayload } from '@happier-dev/session-core/raw';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { admitExactSessionMode } from '@/sync/domains/session/admitExactSessionMode';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime, useSessionTranscriptLoaded } from '@/sync/domains/state/storage';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';
import { createSessionDataKeyHydrationPlan, hydrateSessionDataKeys, readSessionDataKeyCredentialKind } from '@/sync/encryption/sessionDataKeyHydration';
import { serverFetch } from '@/sync/http/client';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { openNamedSessionMessages } from '@/sync/runtime/readStoredSessionContent';

const sessionReadBatchAnswer = answerReader(SessionReadBatchResponseV1Schema);

export type AllowedActionsScope =
    | Readonly<{ kind: 'session'; serverId: string; sessionId: string }>
    | Readonly<{ kind: 'project'; serverId: string; sessionIds: readonly string[] }>;

export type AllowedActionEntry = Readonly<{
    sessionId: string;
    rowId: string;
    title: string;
    settledAtMs: number;
    outcome: 'done' | 'partly' | 'unknown';
    chatTarget: Readonly<{ serverId: string; sessionId: string; jumpToSeq: number }>;
}>;

type PageDemand = Readonly<{ before?: AllowedActionCursorV1 }>;
type Refresh = 'replace' | 'prepend';
type ReadDemand = Readonly<{ kind: Refresh }> | Readonly<{ kind: 'more'; before: AllowedActionCursorV1 }>;
type View = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    idsKey: string;
    entries: readonly AllowedActionEntry[];
    nextCursor: AllowedActionCursorV1 | null;
    loading: boolean;
    failed: boolean;
}>;

const EMPTY_ENTRIES: readonly AllowedActionEntry[] = [];

function readAllowedActionEntry(raw: unknown, row: AllowedActionReadRowV1, serverId: string): AllowedActionEntry | null {
    if (!isRawTranscriptEventRecord(raw)) return null;
    const meta = 'meta' in raw ? raw.meta : undefined;
    if (meta && typeof meta === 'object' && 'forkVisualOriginV1' in meta
        && SessionForkVisualOriginV1Schema.safeParse(meta.forkVisualOriginV1).success) return null;
    const event = TranscriptRawAgentEventV1Schema.safeParse(readRawTranscriptEventPayload(raw));
    if (!event.success || event.data.type !== 'allowed-action') return null;
    const { title, settledAtMs, outcome } = event.data;
    const { sessionId, id: rowId, seq: jumpToSeq } = row;
    return { sessionId, rowId, title, settledAtMs, outcome, chatTarget: { serverId, sessionId, jumpToSeq } };
}

async function readPage(lifetime: ServerAccountScopeLifetime, sessionIds: readonly string[], demand: PageDemand, signal: AbortSignal) {
    const { scope } = lifetime;
    return runWithServerAccountScopeRequestGuard({
        scope, accountLifetime: lifetime, signal,
        staleError: () => new DOMException('Allowed Action reader retired', 'AbortError'),
    }, guard => runWithServerRequestAuthorityForServerAccountScope({
        scope, signal: guard.signal, activeRequest: serverFetch,
    }, async authority => {
        const encryption = authority.context.encryption;
        const generation = captureEncryptionGenerationCurrentness(encryption, scope);
        const check = () => {
            guard.check();
            if (!generation.isCurrent()) throw new DOMException('Allowed Action reader retired', 'AbortError');
        };
        check();
        const response = await authority.request('/v2/sessions/read-batch', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: guard.signal,
            body: JSON.stringify({ sessionIds, includeSnapshot: false, allowedActions: demand }),
        }, { retry: 'none' });
        if (!response.ok) throw new Error('Allowed Action read unavailable');
        const { allowedActions: page } = sessionReadBatchAnswer.parse(await response.json());
        if (!page) throw new Error('Missing Allowed Action page');
        check();

        const requestedIds = new Set(sessionIds);
        const bySession = new Map<string, AllowedActionReadRowV1[]>();
        for (const row of page.rows) {
            if (!requestedIds.has(row.sessionId) || !isSessionAllowedActionEventLocalId(row.localId)) continue;
            const rows = bySession.get(row.sessionId);
            if (rows) rows.push(row);
            else bySession.set(row.sessionId, [row]);
        }
        // A Project may name Sessions whose transcript has never been opened on
        // this device. Open their already-admitted viewer envelopes in this page.
        const unopened = [...bySession].flatMap(([id, rows]) => {
            const row = rows[0]!;
            return row.encryptionMode === 'e2ee' && row.opening && !encryption?.getSessionEncryption(id)
                ? [{ id, encryptionMode: row.encryptionMode, ...row.opening }] : [];
        });
        if (encryption && authority.context.credentials && unopened.length > 0) {
            const sessionDataKeys = new Map<string, Uint8Array>();
            const plan = createSessionDataKeyHydrationPlan({ sessions: unopened, sessionDataKeys,
                credentialKind: readSessionDataKeyCredentialKind(authority.context.credentials) });
            const mayInstall = (id: string) => !encryption.getSessionEncryption(id);
            const shouldContinue = () => guard.isCurrent() && generation.isCurrent();
            const hydrated = await hydrateSessionDataKeys({ plan, encryption, sessionDataKeys, scope,
                capturedScope: generation.capturedScope, shouldContinue, isInteractiveSession: () => true });
            check();
            if (hydrated.sessionKeys.size > 0) await encryption.initializeSessions(hydrated.sessionKeys, {
                ...scope, shouldContinue, signal: guard.signal, isSessionCurrent: mayInstall,
            });
            check();
        }
        const entries = new Map<string, AllowedActionEntry>();
        await Promise.all([...bySession].map(async ([sessionId, rows]) => {
            const first = rows[0]!;
            const sessionEncryption = encryption?.getSessionEncryption(sessionId) ?? null;
            let mode: 'plain' | 'e2ee';
            try {
                mode = admitExactSessionMode({
                    reported: first.encryptionMode, sessionId, serverId: scope.serverId,
                    dataEncryptionKey: first.opening?.dataEncryptionKey ?? null,
                    admittedE2ee: Boolean(sessionEncryption),
                    openedOwnerRecord: null,
                });
            } catch (error) {
                if (isAccountModeDowngradeUnverifiedError(error)) return;
                throw error;
            }
            const context = mode === 'plain' ? { mode } : { mode, encryption: sessionEncryption };
            const messages = rows.flatMap(row => {
                if (row.encryptionMode !== first.encryptionMode) return [];
                const message = SessionMessagePageRowV1Schema.safeParse({ ...row, messageRole: 'event' });
                return message.success ? [{ row, message: message.data }] : [];
            });
            const opened = await openNamedSessionMessages(context, messages.map(({ message }) => message), guard.signal);
            for (const [index, result] of opened.entries()) {
                const row = messages[index]!.row;
                const entry = result.status === 'ready' ? readAllowedActionEntry(result.value, row, scope.serverId) : null;
                if (entry) entries.set(row.id, entry);
            }
        }));
        check();
        return { entries: page.rows.flatMap(row => entries.get(row.id) ?? []), nextCursor: page.nextCursor };
    }));
}

export function useAllowedActions(scope: AllowedActionsScope, { enabled }: Readonly<{ enabled: boolean }>): Readonly<{
    entries: readonly AllowedActionEntry[];
    loading: boolean;
    failed: boolean;
    retry: () => void;
    hasMore: boolean;
    loadMore: () => void;
}> {
    const transcriptLoaded = useSessionTranscriptLoaded(scope.kind === 'session' ? scope.sessionId : '');
    const active = useActiveServerAccountScopeLifetime(enabled && (scope.kind === 'project' || transcriptLoaded));
    const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, scope.serverId) ? active : null;
    const idsKey = JSON.stringify(scope.kind === 'session' ? [scope.sessionId] : [...new Set(scope.sessionIds)].sort());
    const [view, setView] = React.useState<View | null>(null);
    const actions = React.useRef<{ retry(): void; loadMore(): void } | null>(null);
    const retry = React.useCallback(() => actions.current?.retry(), []);
    const loadMore = React.useCallback(() => actions.current?.loadMore(), []);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const sessionIds: string[] = JSON.parse(idsKey);
        if (!sessionIds.length) return;
        const signal = new AbortController();
        const retire = lifetime.onRetire(() => signal.abort());
        const members = new Set(sessionIds);
        const isCurrent = () => !signal.signal.aborted && lifetime.isCurrent();
        let current: View = { lifetime, idsKey, entries: EMPTY_ENTRIES, nextCursor: null, loading: false, failed: false };
        let failedDemand: ReadDemand | null = null;
        let refreshPending: Refresh | null = null;
        let reading = false;
        const publish = (next: View) => {
            current = next;
            setView(next);
        };
        const read = async (demand: ReadDemand) => {
            if (reading || !isCurrent()) return;
            reading = true;
            failedDemand = null;
            publish({ ...current, loading: true, failed: false });
            try {
                let page = await readPage(lifetime, sessionIds, demand.kind === 'more' ? { before: demand.before } : {}, signal.signal);
                while (page.entries.length === 0 && page.nextCursor && isCurrent()) {
                    page = await readPage(lifetime, sessionIds, { before: page.nextCursor }, signal.signal);
                }
                if (!isCurrent() || refreshPending === 'replace') return;
                let { entries, nextCursor } = page;
                if (demand.kind === 'more') {
                    const heldIds = new Set(current.entries.map(entry => entry.rowId));
                    entries = [...current.entries, ...entries.filter(entry => !heldIds.has(entry.rowId))];
                } else if (demand.kind === 'prepend') {
                    const headIds = new Set(entries.map(entry => entry.rowId));
                    const tail = current.entries.filter(entry => !headIds.has(entry.rowId));
                    if (tail.length < current.entries.length) {
                        entries = [...entries, ...tail];
                        nextCursor = current.nextCursor;
                    }
                }
                publish({ ...current, entries, nextCursor, loading: false, failed: false });
            } catch {
                if (!isCurrent()) return;
                failedDemand = demand;
                publish({ ...current, loading: false, failed: true });
            } finally {
                reading = false;
                if (refreshPending && isCurrent()) {
                    const kind = refreshPending;
                    refreshPending = null;
                    void read({ kind });
                }
            }
        };
        const refresh = (kind: Refresh) => {
            if (!reading) void read({ kind });
            else if (refreshPending !== 'replace') refreshPending = kind;
        };
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.source === 'snapshot' || (event.source === 'connected' && !event.firstConnect)) {
                refresh('replace');
            } else {
                const change = event.sessionAllowedActionChange;
                if (change?.accountId === lifetime.scope.accountId && members.has(change.sessionId)) {
                    refresh(change.kind === 'access' ? 'replace' : 'prepend');
                }
            }
        }, { serverIds: [lifetime.scope.serverId], reconnect: 'refresh', sessionAllowedActionChange: true });
        actions.current = {
            retry: () => { if (failedDemand) void read(failedDemand); },
            loadMore: () => { if (current.nextCursor && !failedDemand) void read({ kind: 'more', before: current.nextCursor }); },
        };
        refresh('replace');
        return () => {
            actions.current = null;
            unsubscribe();
            retire.dispose();
            signal.abort();
        };
    }, [lifetime, idsKey]);
    const visible = view?.lifetime === lifetime && view.idsKey === idsKey && lifetime?.isCurrent() ? view : null;
    return { entries: visible?.entries ?? EMPTY_ENTRIES, loading: visible?.loading ?? Boolean(lifetime && idsKey !== '[]'),
        failed: visible?.failed ?? false, retry, hasMore: visible?.nextCursor != null, loadMore };
}
