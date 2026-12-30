import { useEffect, useMemo, useState } from 'react';
import { SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { isAcceptedPendingSessionStop, readSessionStopActionResponse } from '@/components/sessions/sessionStopArchiveFlow';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { resolveSessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { hasTerminalPrimaryTurnStatus } from '@/sync/domains/session/attention/runtimePresentation';
import { resolveLastViewedSessionSeq } from '@/sync/domains/session/readCursor/resolveLastViewedSessionSeq';
import { deriveSessionReadState } from '@/sync/domains/session/readState/sessionReadState';
import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';

import type { InboxItem } from '../inboxItems';
import { forgetInboxInvestigation, useInboxInvestigationMemberships, type InboxInvestigationMembership } from './inboxInvestigationMembership';
import type { InvestigationRow } from './investigation';
import { openInvestigation, readInvestigationFirstUserMessage } from './investigationSession';

type GroupState = 'looks' | 'ready' | 'finished';
/** `title`: what they have in common, in a few words; `null` when nothing, absent while no finding was given, empty while that isn't known. */
type GroupObservation = Readonly<{ state: GroupState; title: string | null | undefined; rows: readonly InvestigationRow[] }>;
export type InboxInvestigationGroup = InboxInvestigationMembership & GroupObservation & Readonly<{
    serverId: string;
    stop(): ReturnType<FrontDoorActionExecute>;
}>;

type Review = NonNullable<ReturnType<typeof openInvestigation>>;
const noRows: readonly InvestigationRow[] = [];
const noGroups: readonly InboxInvestigationGroup[] = [];

function hasOutstandingDraft(row: InvestigationRow): boolean {
    return Boolean(row.draft?.trim()) && row.status !== 'sent' && row.status !== 'alreadyAnswered' && row.status !== 'gone' && row.status !== 'takenOut';
}

/** Why a Stop that was asked for didn't stop it; null when it stops, or when nothing of it runs any more. */
export function readRefusedStop(result: unknown) {
    const response = readSessionStopActionResponse(result) ?? { success: false };
    return response.success || isAcceptedPendingSessionStop(response) || response.code === 'session_stop_not_found' ? null : response;
}

/** Only known groups subscribe to Session state and transcript delivery. */
export function useInboxInvestigations(_items: readonly Pick<InboxItem, 'key' | 'focus'>[]): readonly InboxInvestigationGroup[] {
    const presented = useLayoutPresentationActive();
    const active = useActiveServerAccountScopeLifetime(presented);
    const scope = active?.scope ?? null;
    // Keep a finished investigation visible even after its source items leave the Inbox.
    const memberships = useInboxInvestigationMemberships(scope);
    const serverId = memberships.length > 0 ? scope?.serverId : undefined;
    const { binding: credential } = useServerCredentialAccountScopeBinding(serverId);
    const binding = credential && areServerAccountScopesEqual(scope, credential.scope) ? credential : null;
    const sharing = useFeatureDecision(serverId ? 'sharing.session' : null, { scopeKind: 'spawn', serverId });
    const availability = sharing === null ? null : resolveSessionCollaborationAvailability(sharing.state === 'enabled');
    const visibleSessionKey = JSON.stringify(memberships.map(group => group.sessionId));
    const [observed, setObserved] = useState<Readonly<{
        binding: ServerAccountScopeLifetime;
        sessions: ReadonlyMap<string, GroupObservation>;
        sessionKey: string;
    }> | null>(null);

    useEffect(() => {
        if (!binding?.isCurrent() || availability === null) return;
        const sessionIds: string[] = JSON.parse(visibleSessionKey);
        const abort = new AbortController();
        const cleanups: (() => void)[] = [];
        const close = () => {
            abort.abort();
            for (const cleanup of cleanups) cleanup();
        };
        const retirement = binding.onRetire(close);
        const { serverId } = binding.scope;
        const isCurrent = () => !abort.signal.aborted && binding.isCurrent();
        for (const sessionId of sessionIds) {
            const address = { serverId, sessionId };
            const readTranscript = (store: ReturnType<typeof readRegisteredStorageState>) => {
                const storedServerId = store?.sessions[sessionId]?.serverId;
                const storedAddress = storedServerId && areServerProfileIdentifiersEquivalent(storedServerId, serverId)
                    ? { serverId: storedServerId, sessionId } : address;
                return readStoredSessionTranscriptForAddress(store, storedAddress);
            };
            let review: Review | null = null;
            let lastSession: Session | undefined;
            let finished = false;
            let transcriptLoaded = false;
            let checkedHead = false;
            let previous: GroupObservation | undefined;
            let headRequestInFlight = false;
            let checkedVersion: number | undefined;
            let version: number | undefined;
            const publish = () => {
                if (!isCurrent()) return;
                const finding = review?.read();
                const rows = finding?.rows ?? noRows;
                const known = finding?.cause;
                // Before its words are here nobody can tell whether it said something: `''`, not "it said nothing".
                const title = known === undefined ? (finished && !(transcriptLoaded && checkedHead) ? '' : undefined) : known === null ? null : finding?.title ?? '';
                const state: GroupState = finding?.cause !== undefined
                    ? (rows.some(hasOutstandingDraft) ? 'ready' : 'finished')
                    : (finished ? 'finished' : 'looks');
                if (state === 'finished' && checkedHead && transcriptLoaded && lastSession
                    && (resolveLastViewedSessionSeq(lastSession) ?? 0) > 0 && deriveSessionReadState(lastSession) === 'read') {
                    forgetInboxInvestigation(binding.scope, sessionId);
                    return;
                }
                if (previous?.state === state && previous.title === title && previous.rows === rows) return;
                previous = { state, title, rows };
                const next = previous;
                setObserved(current => {
                    if (!isCurrent()) return current;
                    const sessions = new Map(current?.binding === binding && current.sessionKey === visibleSessionKey ? current.sessions : []);
                    sessions.set(sessionId, next);
                    return { binding, sessionKey: visibleSessionKey, sessions };
                });
            };
            const refresh = (store = readRegisteredStorageState(), forceTranscript = false) => {
                if (!isCurrent()) return;
                if (store && isSessionRetiredForServer(store.deletedSessionIds, sessionId, serverId)) {
                    forgetInboxInvestigation(binding.scope, sessionId);
                    return;
                }
                const session = store?.sessions[sessionId];
                const current = session && areServerProfileIdentifiersEquivalent(session.serverId ?? serverId, serverId) ? session : undefined;
                if (current !== lastSession) {
                    lastSession = current;
                    finished = Boolean(current && (hasTerminalPrimaryTurnStatus(current.latestTurnStatus) || isSessionStoppedOrArchived(current)));
                }
                const transcript = readTranscript(store);
                transcriptLoaded = transcript?.isLoaded === true;
                const nextVersion = transcript?.messagesVersion;
                if (review && transcript && (forceTranscript || nextVersion !== version)) {
                    review.updateTranscript(transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]));
                }
                version = nextVersion;
                publish();
                if (version !== checkedVersion) readHead();
            };
            const readHead = () => {
                if (review || headRequestInFlight || !isCurrent()) return;
                headRequestInFlight = true;
                checkedVersion = version;
                void readInvestigationFirstUserMessage({ lifetime: binding, sessionId, signal: abort.signal,
                    onMissing: () => forgetInboxInvestigation(binding.scope, sessionId) }).then(firstUserMessage => {
                    if (!isCurrent()) return;
                    // Unread, nobody knows yet whether a reply is left: the group stays.
                    if (!firstUserMessage) {
                        publish();
                        return;
                    }
                    checkedHead = true;
                    review = openInvestigation({ lifetime: binding, sessionId, firstUserMessage, availability });
                    if (review) {
                        cleanups.push(review.subscribe(publish));
                        refresh(readRegisteredStorageState(), true);
                    }
                }).catch(() => undefined).finally(() => {
                    headRequestInFlight = false;
                    if (checkedVersion !== version) readHead();
                });
            };
            cleanups.push(subscribeRegisteredStorageState(store => refresh(store), { sessions: [sessionId], sessionMessages: [sessionId] }));
            cleanups.push(registerSessionRealtimeTranscriptConsumer(sessionId, serverId));
            refresh();
            readHead();
            if (!readTranscript(readRegisteredStorageState())?.isLoaded) {
                void sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: true,
                    signal: abort.signal, scopeCurrentness: isCurrent }).catch(() => undefined);
            }
        }
        return () => {
            retirement.dispose();
            close();
        };
    }, [availability, binding, visibleSessionKey]);

    return useMemo(() => {
        if (!active?.isCurrent() || memberships.length === 0) return noGroups;
        const { serverId, accountId } = active.scope;
        const sessions = binding?.isCurrent() && observed?.binding === binding && observed.sessionKey === visibleSessionKey
            ? observed.sessions : null;
        return memberships.map((entry): InboxInvestigationGroup => ({
            ...entry, serverId,
            ...(sessions?.get(entry.sessionId) ?? { state: 'looks', title: undefined, rows: noRows }),
            async stop() {
                if (!active.isCurrent()) return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as const;
                const stopped = await createFrontDoorActionExecute()(SESSION_STOP_ACTION_ID_V1, { sessionId: entry.sessionId },
                    { surface: 'ui', serverId, expectedAccountId: accountId });
                // Nobody looks into these any more: they are ordinary rows again.
                if (stopped.ok && readRefusedStop(stopped.result) === null) forgetInboxInvestigation(active.scope, entry.sessionId);
                return stopped;
            },
        }));
    }, [active, binding, observed, memberships, visibleSessionKey]);
}
