import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { isAskUserQuestionToolName } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { isRequestHeldByPerson } from '@/activity/presentation/questionSummary';
import { markSessionPendingAnswer } from '@/activity/source/pendingNavigationRuntime';
import { createAppSessionTranscriptActions } from '@/components/sessions/transcript/source/appSessionTranscriptActions';
import {
    clearPermissionAnswerUnconfirmed,
    clearPermissionAnswerUnconfirmedAfterPendingRead,
    isPermissionAnswerUnconfirmed,
} from '@/components/tools/shell/permissions/permissionActionFailure';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSessionPresentationRequestCompletion } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readRetainedSessionAnswerOutcome, readWaitingSessionAnswerMessage } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { isRecord, normalizeAskUserQuestionInput, type Question } from './askUserQuestionContent';
import { buildQuestionFormAnswers, describeQuestionDraft, readTypedQuestionDraft } from './questionAnswers';
import { readQuestionSendFailure, sendQuestionAnswer, sessionQuestionAnswerKey } from './sendQuestionAnswer';
import { retainQuestionForm } from './useQuestionForm';
import type { GroupedQuestionResult } from './QuestionSendGroup';

export type QuestionSetMember = Readonly<{
    key: string;
    address: SessionAddress;
    sessionTitle: string;
    request: PendingPermissionRequest;
    session?: Session;
}>;

export type QuestionSetEntry = Readonly<{
    key: string;
    member: QuestionSetMember;
    answered: number;
    total: number;
    ready: boolean;
    skipped: boolean;
    sending: boolean;
    outcome: GroupedQuestionResult | null;
    words: readonly string[];
    heldText: readonly string[];
}>;

export type QuestionSetState = Readonly<{
    entries: readonly QuestionSetEntry[];
    arrivals: readonly QuestionSetMember[];
    currentKey: string | null;
    sending: boolean;
}>;

export type QuestionSetExclusion = 'permission' | 'confirmation' | 'secret' | 'settings' | 'terminal' | 'run' | 'unsupported';

export interface QuestionSet {
    readState(): QuestionSetState;
    subscribe(listener: () => void): () => void;
    start(members: readonly QuestionSetMember[], currentKey?: string): void;
    syncOpen(allOpenMembers: readonly QuestionSetMember[]): void;
    includeArrivals(): void;
    go(key: string): void;
    next(): void;
    previous(): void;
    skip(key: string): void;
    include(key: string): void;
    remove(key: string): void;
    send(keys?: readonly string[]): Promise<void>;
    checkAgain(key: string): Promise<void>;
    close(): void;
}

const emptyState: QuestionSetState = { entries: [], arrivals: [], currentKey: null, sending: false };

function classifyQuestion(request: PendingPermissionRequest):
    | Readonly<{ questions: readonly Question[] }>
    | Readonly<{ exclusion: QuestionSetExclusion }> {
    if (isSessionActionConfirmationRequest(request)) return { exclusion: 'confirmation' };
    if (request.kind !== 'user_action') return { exclusion: 'permission' };
    if (readRunScopedExecutionPermissionRequestIdentity(request.id)) return { exclusion: 'run' };
    if (!isAskUserQuestionToolName(request.tool)) return { exclusion: 'unsupported' };
    const input = normalizeAskUserQuestionInput(request.arguments);
    if (!input) return { exclusion: 'unsupported' };
    if (input.projectSecret || input.questions.some(question => question.isSecret)) return { exclusion: 'secret' };
    if (isRecord(input.happierDialog)) {
        if (input.happierDialog.mode === 'notice' && input.happierDialog.notice !== 'provider') return { exclusion: 'terminal' };
        if (input.questions.some(question => question.options.some(option => option.settingMutation !== undefined))) {
            return { exclusion: 'settings' };
        }
    }
    return { questions: input.questions };
}

export function questionSetExclusion(request: PendingPermissionRequest): QuestionSetExclusion | null {
    const classified = classifyQuestion(request);
    return 'exclusion' in classified ? classified.exclusion : null;
}

type Row = {
    entry: QuestionSetEntry;
    form: ReturnType<typeof retainQuestionForm>;
    questions: readonly Question[];
    dispose(): void;
    retainedLocalId?: string;
    stopObserving?: () => void;
};

type OpenSet = {
    lifetime: ServerAccountScopeLifetime;
    rows: Map<string, Row>;
    seen: Set<string>;
    arrivals: readonly QuestionSetMember[];
    currentKey: string | null;
    hasOpenList: boolean;
    stopOnRetire: () => void;
};

const setsByHome = new Map<string, OpenSet>();
const listeners = new Set<() => void>();
let selected: OpenSet | undefined;
let state = emptyState;

function publish(set?: OpenSet): void {
    if (set !== selected) return;
    if (set) {
        const entries = Array.from(set.rows.values(), row => row.entry);
        state = { entries, arrivals: set.arrivals, currentKey: set.currentKey, sending: entries.some(row => row.sending) };
    } else {
        state = emptyState;
    }
    for (const listener of listeners) listener();
}

function occurrenceFor(set: OpenSet, member: QuestionSetMember): PendingRequestOccurrence {
    return { ...member.address, requestId: member.request.id, accountId: set.lifetime.scope.accountId,
        ...pendingRequestOccurrenceFacts(member.request) };
}

function answerKey(set: OpenSet, member: QuestionSetMember) {
    return sessionQuestionAnswerKey(member.address, set.lifetime.scope.accountId, member.request);
}

function refreshDraft(set: OpenSet, row: Row): void {
    const form = row.form.getState();
    const draft = describeQuestionDraft(row.questions, form);
    const { entry } = row;
    const outcome = form.outcome === 'answered' && entry.outcome !== 'replaced' ? 'sent' : entry.outcome;
    const ready = draft.answered === draft.total && !form.busy && !form.outcome
        && (outcome === null || typeof outcome === 'object')
        && !isPermissionAnswerUnconfirmed(answerKey(set, entry.member));
    row.entry = { ...entry, ...draft, outcome, ready };
}

function update(set: OpenSet, row: Row, fields: Partial<QuestionSetEntry>): void {
    row.entry = { ...row.entry, ...fields };
    refreshDraft(set, row);
    publish(set);
}

function closeSet(set: OpenSet): void {
    const home = set.lifetime.scope.serverId;
    if (setsByHome.get(home) !== set) return;
    setsByHome.delete(home);
    set.stopOnRetire();
    if (selected === set) selected = undefined;
    for (const row of set.rows.values()) row.dispose();
    set.rows.clear();
    if (selected === undefined) publish();
}

function recordOutcome(set: OpenSet, row: Row, outcome: GroupedQuestionResult): void {
    if (!set.lifetime.isCurrent() || set.rows.get(row.entry.key) !== row) return;
    if (row.entry.outcome === 'replaced') return;
    const heldText = outcome === 'replaced' ? readTypedQuestionDraft(row.questions, row.form.getState()) : row.entry.heldText;
    if (outcome === 'sent' || outcome === 'replaced') {
        row.stopObserving?.();
        row.stopObserving = undefined;
    }
    if (outcome !== 'waiting') row.retainedLocalId = undefined;
    update(set, row, { outcome, heldText });
    if (outcome === 'sent') markFormAnswered(row);
}

function markFormAnswered(row: Row): void {
    row.form.update(current => current.outcome === 'answered' ? current : { ...current, outcome: 'answered' });
}

/** The settled question says whether the unconfirmed answer is the one that settled it. */
function settleUnconfirmed(set: OpenSet, row: Row, snapshot: NonNullable<ReturnType<typeof readRegisteredStorageState>>): void {
    const { member } = row.entry;
    const session = selectHomeQualifiedSession(snapshot, member.address.sessionId, member.address.serverId,
        snapshot.sessionLocalStateScope?.serverId);
    const completion = session && readSessionPresentationRequestCompletion(session, occurrenceFor(set, member));
    if (!completion) return;
    clearPermissionAnswerUnconfirmed(answerKey(set, member));
    recordOutcome(set, row, completion === 'approved' ? 'sent' : 'replaced');
}

function readDelivery(set: OpenSet, row: Row, snapshot: NonNullable<ReturnType<typeof readRegisteredStorageState>>): void {
    const { address, request } = row.entry.member;
    const scope = set.lifetime.scope;
    const pending = snapshot.sessionPending[address.sessionId];
    if (row.entry.outcome === 'waiting') {
        const session = selectHomeQualifiedSession(snapshot, address.sessionId, address.serverId, snapshot.sessionLocalStateScope?.serverId);
        const completed = session && readSessionPresentationRequestCompletion(session, occurrenceFor(set, row.entry.member));
        const outcome = readRetainedSessionAnswerOutcome(pending?.discarded, row.retainedLocalId, scope, completed);
        if (outcome) recordOutcome(set, row, outcome === 'applied' ? 'sent'
            : readQuestionSendFailure({ code: outcome }, answerKey(set, row.entry.member)));
    } else if (row.entry.outcome === 'unconfirmed') {
        settleUnconfirmed(set, row, snapshot);
    } else if (row.entry.outcome === null || typeof row.entry.outcome === 'object') {
        const waiting = readWaitingSessionAnswerMessage(pending?.messages, request, scope);
        if (waiting) {
            row.retainedLocalId = waiting.localId ?? undefined;
            recordOutcome(set, row, 'waiting');
        }
    }
}

function observeDelivery(set: OpenSet, row: Row): void {
    if (row.stopObserving) return;
    const { sessionId } = row.entry.member.address;
    row.stopObserving = subscribeRegisteredStorageState(snapshot => readDelivery(set, row, snapshot),
        { sessions: [sessionId], sessionPending: [sessionId] });
    refreshDelivery(set, row);
}

/**
 * A Session reads as inactive while its computer is away, which takes its questions off every open list. That does
 * not settle them: they come back with the computer.
 */
function isHeldByAwaySession(set: OpenSet, member: QuestionSetMember): boolean {
    const snapshot = readRegisteredStorageState();
    const session = snapshot && selectHomeQualifiedSession(snapshot, member.address.sessionId, member.address.serverId,
        snapshot.sessionLocalStateScope?.serverId);
    return session?.active === false && !readSessionPresentationRequestCompletion(session, occurrenceFor(set, member));
}

function refreshDelivery(set: OpenSet, row: Row): void {
    const initial = readRegisteredStorageState();
    if (initial) readDelivery(set, row, initial);
}

function addMember(set: OpenSet, member: QuestionSetMember): void {
    const key = member.key;
    if (set.rows.has(key)) return;
    const classified = classifyQuestion(member.request);
    if ('exclusion' in classified) return;
    set.seen.add(key);
    const { questions } = classified;
    const form = retainQuestionForm(set.lifetime.scope, member.address.sessionId, member.request);
    const stop = form.subscribe(() => {
        refreshDraft(set, row);
        publish(set);
    });
    const row: Row = {
        entry: { key, member, answered: 0, total: questions.length, ready: false, skipped: false,
            sending: false, outcome: null, words: [], heldText: [] },
        form, questions, dispose() { stop(); row.stopObserving?.(); form.dispose(); },
    };
    set.rows.set(key, row);
    refreshDraft(set, row);
    observeDelivery(set, row);
}

async function sendRow(set: OpenSet, row: Row): Promise<void> {
    const { member } = row.entry;
    const form = row.form.getState();
    if (!set.lifetime.isCurrent() || !row.entry.ready || row.entry.sending || row.entry.skipped || form.busy) return;
    row.entry = { ...row.entry, sending: true };
    row.form.update(current => ({ ...current, busy: true }));
    const { accountId } = set.lifetime.scope;
    const actions = createAppSessionTranscriptActions(member.address.sessionId, member.address.serverId, {
        expectedAccountId: accountId,
        onRetainedAnswer: localId => { row.retainedLocalId = localId; },
    });
    try {
        const outcome = await sendQuestionAnswer({
            answer: actions.answerUserAction,
            request: member.request,
            payload: buildQuestionFormAnswers(row.questions, form),
            requestKey: answerKey(set, member),
            onAccepted: () => {
                if (set.lifetime.isCurrent()) markSessionPendingAnswer(member.address, member.request.id, occurrenceFor(set, member));
            },
        });
        if (outcome === 'sent' && set.lifetime.isCurrent()) markFormAnswered(row);
        recordOutcome(set, row, outcome);
        if (outcome === 'waiting' && set.rows.get(row.entry.key) === row) refreshDelivery(set, row);
    } finally {
        row.entry = { ...row.entry, sending: false };
        if (set.lifetime.isCurrent()) row.form.update(current => ({ ...current, busy: false }));
    }
}

function step(set: OpenSet, direction: -1 | 1): void {
    const rows = [...set.rows.values()];
    const current = rows.findIndex(row => row.entry.key === set.currentKey);
    const next = rows[current + direction];
    if (!next) return;
    set.currentKey = next.entry.key;
    if (direction === -1) next.entry = { ...next.entry, skipped: false };
    publish(set);
}

export const questionSet: QuestionSet = {
    readState: () => state,
    subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
    start(members, currentKey) {
        const anchor = members.find(member => member.key === currentKey && questionSetExclusion(member.request) === null)
            ?? members.find(member => questionSetExclusion(member.request) === null);
        const lifetime = anchor && readCurrentServerCredentialAccountScopeLifetime(anchor.address.serverId);
        if (!lifetime) return;
        const home = lifetime.scope.serverId;
        const previous = setsByHome.get(home);
        if (previous) closeSet(previous);
        const set: OpenSet = { lifetime, rows: new Map(), seen: new Set(), arrivals: [], currentKey: null,
            hasOpenList: false, stopOnRetire: () => {} };
        setsByHome.set(home, set);
        selected = set;
        const retirement = lifetime.onRetire(() => { closeSet(set); });
        set.stopOnRetire = () => retirement.dispose();
        for (const member of members) {
            if (areServerProfileIdentifiersEquivalent(member.address.serverId, home)) addMember(set, member);
        }
        set.currentKey = currentKey && set.rows.has(currentKey) ? currentKey : set.rows.keys().next().value ?? null;
        publish(set);
    },
    syncOpen(allOpenMembers) {
        const set = selected;
        if (!set) return;
        const open = new Map(allOpenMembers.filter(member =>
            areServerProfileIdentifiersEquivalent(member.address.serverId, set.lifetime.scope.serverId))
            .map(member => [member.key, member]));
        for (const row of set.rows.values()) {
            const { member, outcome, sending } = row.entry;
            // An answer on its way, or not confirmed yet, may be the very reason that its question is gone.
            if (sending) continue;
            const candidate = open.get(row.entry.key);
            if (!candidate && isHeldByAwaySession(set, member)) continue;
            if ((!candidate || !matchesPendingRequestOccurrence(occurrenceFor(set, member), occurrenceFor(set, candidate)))
                && (outcome === null || typeof outcome === 'object')) {
                recordOutcome(set, row, 'replaced');
            }
        }
        const isHeldByPerson = (member: QuestionSetMember) => isRequestHeldByPerson(member.request, set.lifetime.scope.accountId);
        const arrivals = set.arrivals.filter(member => {
            const current = open.get(member.key);
            if (!current) return isHeldByAwaySession(set, member);
            if (isHeldByPerson(current)) return true;
            // Given to somebody else before the person took it in: it arrives anew once it is passed on.
            set.seen.delete(member.key);
            return false;
        });
        for (const member of open.values()) {
            // One that somebody else answers now joins only once it is passed on to the person.
            if (set.seen.has(member.key) || !isHeldByPerson(member)) continue;
            set.seen.add(member.key);
            if (set.hasOpenList && questionSetExclusion(member.request) === null) arrivals.push(member);
        }
        const changed = arrivals.length !== set.arrivals.length || arrivals.some((member, index) => member !== set.arrivals[index]);
        set.hasOpenList = true;
        if (changed) {
            set.arrivals = arrivals;
            publish(set);
        }
    },
    includeArrivals() {
        const set = selected;
        if (!set) return;
        const arrivals = set.arrivals;
        set.arrivals = [];
        for (const member of arrivals) addMember(set, member);
        set.currentKey ??= set.rows.keys().next().value ?? null;
        publish(set);
    },
    go(key) {
        if (!selected?.rows.has(key) || selected.currentKey === key) return;
        selected.currentKey = key;
        publish(selected);
    },
    next() { if (selected) step(selected, 1); },
    previous() { if (selected) step(selected, -1); },
    skip(key) {
        const row = selected?.rows.get(key);
        if (selected && row && !row.entry.skipped) update(selected, row, { skipped: true });
    },
    include(key) {
        const row = selected?.rows.get(key);
        if (selected && row?.entry.skipped) update(selected, row, { skipped: false });
    },
    remove(key) {
        const set = selected;
        const row = set?.rows.get(key);
        if (!set || !row || row.entry.sending) return;
        if (set.currentKey === key) {
            const keys = [...set.rows.keys()];
            const index = keys.indexOf(key);
            set.currentKey = keys[index + 1] ?? keys[index - 1] ?? null;
        }
        set.rows.delete(key);
        row.dispose();
        publish(set);
    },
    async send(keys) {
        const set = selected;
        if (!set) return;
        const chosen = keys ? new Set(keys) : null;
        await Promise.all([...set.rows.values()].filter(row => !chosen || chosen.has(row.entry.key)).map(row => sendRow(set, row)));
    },
    async checkAgain(key) {
        const set = selected;
        const row = set?.rows.get(key);
        if (!set || !row || row.entry.sending || row.entry.outcome !== 'unconfirmed') return;
        const { member } = row.entry;
        const requestKey = answerKey(set, member);
        const read = createAppSessionTranscriptActions(member.address.sessionId, member.address.serverId, {
            expectedAccountId: set.lifetime.scope.accountId,
        }).readRequestOutcome;
        if (!read) return;
        update(set, row, { sending: true });
        try {
            const result = await read(member.request.id, pendingRequestOccurrenceFacts(member.request));
            if (!set.lifetime.isCurrent() || set.rows.get(key) !== row || row.entry.outcome !== 'unconfirmed') return;
            if (result === 'settled') {
                const state = readRegisteredStorageState();
                if (state) settleUnconfirmed(set, row, state);
            } else {
                clearPermissionAnswerUnconfirmedAfterPendingRead(requestKey);
                if (!isPermissionAnswerUnconfirmed(requestKey)) update(set, row, { outcome: null });
            }
        } catch (error) {
            if (readActionErrorCodeV1(error) === 'permission_request_not_found') recordOutcome(set, row, 'replaced');
        } finally {
            if (set.lifetime.isCurrent() && set.rows.get(key) === row) update(set, row, { sending: false });
        }
    },
    close() { if (selected) closeSet(selected); },
};

export function useQuestionSet(): QuestionSetState & QuestionSet {
    const state = React.useSyncExternalStore(questionSet.subscribe, questionSet.readState, questionSet.readState);
    return { ...state, ...questionSet };
}
