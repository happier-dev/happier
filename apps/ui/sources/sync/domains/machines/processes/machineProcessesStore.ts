import { MACHINE_PROCESS_HISTORY_WINDOW_MS, type MachineProcessesAnswerV1, type MachineProcessesScopedWatchResultV1, type MachineProcessesWatchResultV1, type OwnerRowV1, type ProcessRowV1, type SessionProcessSummaryV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { createSharedSubscriptionStore, type SharedSubscriptionStore } from '@/sync/runtime/subscriptions/sharedSubscriptionStore';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import type { MachineProcessesScopedKey, MachineProcessesScopedReadInput, MachineProcessesKey, MachineProcessesReadInput, MachineProcessesWatchInput, MachineProcessesRpcResult } from './machineProcessesRpc';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { classifyMachineReadAccessRefusal, type MachineDaemonRpcFailure } from '../machineDaemonRpcErrors';

export type MachineProcessesState = Readonly<{ status: 'loading' | 'ready' | 'error' | 'not_supported' | 'unavailable';
    answer: MachineProcessesAnswerV1 | null; reason?: MachineProcessesAnswerV1['reason'] | MachineDaemonRpcFailure['reason']; failure?: MachineDaemonRpcFailure }>;
export type MachineProcessesClients = Readonly<{
    snapshotClient(input: MachineProcessesReadInput): Promise<MachineProcessesRpcResult<MachineProcessesAnswerV1>>;
    watchClient(input: MachineProcessesWatchInput): Promise<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>;
}>;
export const EMPTY_MACHINE_PROCESSES_STATE: MachineProcessesState = { status: 'loading', answer: null };
type ProcessUpdate = Readonly<{ kind: 'answer'; answer: MachineProcessesAnswerV1 }> | Readonly<{ kind: 'failure'; failure: MachineDaemonRpcFailure }>;
function retainRows<T extends Pick<ProcessRowV1, 'ref'>>(old: T[], next: T[]): T[] {
    return retainKeyedRows(old, next, row => row.ref, { freeze: false }) as T[];
}
type ProcessHistory = NonNullable<MachineProcessesAnswerV1['history']>;
/** The newest sample the client holds across every series: the cursor the daemon answers a delta against. */
function newestHistorySample(history: ProcessHistory | undefined): number | undefined {
    let newest: number | undefined;
    for (const samples of Object.values(history ?? {})) {
        const last = samples.at(-1)?.capturedAtMs;
        if (last !== undefined && (newest === undefined || last > newest)) newest = last;
    }
    return newest;
}
/**
 * Joins a delta answered against the held series. Series the delta does not list are gone; series
 * with nothing new keep their array, so an idle tick neither copies nor re-renders a chart.
 */
function mergeHistory(held: ProcessHistory | undefined, delta: ProcessHistory | undefined): ProcessHistory | undefined {
    if (!delta) return undefined;
    const newest = newestHistorySample(delta);
    const cutoff = newest === undefined ? undefined : newest - MACHINE_PROCESS_HISTORY_WINDOW_MS;
    const merged: ProcessHistory = {};
    let changed = Object.keys(delta).length !== Object.keys(held ?? {}).length;
    for (const [ref, added] of Object.entries(delta)) {
        const old = held?.[ref];
        if (old && !added.length && (cutoff === undefined || !old.length || old[0].capturedAtMs >= cutoff)) { merged[ref] = old; continue; }
        const joined = old ? [...old, ...added] : added;
        const first = cutoff === undefined ? 0 : joined.findIndex(sample => sample.capturedAtMs >= cutoff);
        merged[ref] = first < 0 ? [] : first === 0 ? joined : joined.slice(first);
        changed = true;
    }
    return changed ? merged : held;
}
function reconcile(previous: MachineProcessesAnswerV1 | null, answer: MachineProcessesAnswerV1): MachineProcessesAnswerV1 {
    if (!previous) return answer;
    // History is compared by identity (mergeHistory reuses unchanged series); never serialised per arrival.
    const { history: previousHistory, ...previousBare } = previous;
    const { history, ...bare } = answer;
    const byId = new Map(previous.owners.map(owner => [owner.rowId, owner]));
    const owners = answer.owners.map(owner => {
        const old = byId.get(owner.rowId);
        return old ? retainDeep(old, { ...owner, members: retainRows(old.members, owner.members), totals: retainDeep(old.totals, owner.totals) } satisfies OwnerRowV1) : owner;
    });
    const byApp = new Map(previous.notHappier?.map(group => [group.appGroup, group]));
    const notHappier = answer.notHappier?.map(group => {
        const old = byApp.get(group.appGroup);
        return old ? retainDeep(old, { ...group, members: retainRows(old.members, group.members) }) : group;
    });
    const settled = retainDeep(previousBare, { ...bare, owners: retainDeep(previous.owners, owners), leftBehind: retainRows(previous.leftBehind, answer.leftBehind),
        totals: retainDeep(previous.totals, answer.totals),
        ...(notHappier ? { notHappier: retainDeep(previous.notHappier, notHappier) } : {}) });
    return settled === previousBare && history === previousHistory ? previous : { ...settled, ...(history ? { history } : {}) };
}
function settle(state: MachineProcessesState, next: MachineProcessesState): MachineProcessesState {
    const failure = retainDeep(state.failure, next.failure);
    return state.status === next.status && state.reason === next.reason && state.answer === next.answer && state.failure === failure
        ? state : { ...next, ...(failure ? { failure } : {}) };
}
function adopt(state: MachineProcessesState, answer: MachineProcessesAnswerV1): MachineProcessesState {
    if (state.answer && state.answer.capturedAtMs > answer.capturedAtMs) return state;
    if (answer.state === 'unavailable') return settle(state, { status: 'unavailable', reason: answer.reason,
        answer: state.answer?.state === 'live' ? state.answer : retainDeep(state.answer, answer) });
    return settle(state, { status: 'ready', answer: reconcile(state.answer, answer) });
}
function apply(state: MachineProcessesState, update: ProcessUpdate): MachineProcessesState {
    return update.kind === 'answer' ? adopt(state, update.answer)
        : settle(state, { ...state, failure: update.failure, reason: update.failure.reason,
            status: update.failure.reason === 'older_happier' ? 'not_supported' : 'error' });
}
export function createMachineProcessesStore(clients: MachineProcessesClients) {
    const storeKey = (input: MachineProcessesKey) => JSON.stringify([input.serverId ?? null, input.accountId ?? null, input.machineId, input.scope, input.view, input.detailToken ?? null]);
    const daemonVersions = new Map<string, number>();
    const store: SharedSubscriptionStore<MachineProcessesKey, MachineProcessesState, ProcessUpdate, MachineProcessesClients['snapshotClient'], MachineProcessesClients['watchClient']> = createSharedSubscriptionStore({
        emptyState: EMPTY_MACHINE_PROCESSES_STATE, createState: () => EMPTY_MACHINE_PROCESSES_STATE,
        normalizeInput: input => ({ ...input, serverId: input.serverId ?? null }),
        storeKey,
        defaultSnapshotClient: clients.snapshotClient, defaultWatchClient: clients.watchClient, retainState: true, watchAfterRefresh: true,
        subscribeRecovery: subscribeMachineRpcRecovery,
        beginRefresh: (state, input): MachineProcessesState => state.answer || !input.detailToken ? state : store.getState({ ...input, detailToken: undefined }),
        shouldWatch: state => state.status === 'ready',
        refresh: async ({ input, state, snapshotClient, signal }) => {
            const result = await snapshotClient({ ...input, signal });
            if (signal?.aborted) return state;
            const current = store.getState(input);
            return result.ok ? adopt(current, result.value) : apply(current, { kind: 'failure', failure: result });
        },
        failRefresh: state => settle(state, { ...state, status: 'error' }), applySnapshot: apply,
        watch: async ({ input, state, watchClient, signal }) => {
            const held = state.answer?.history;
            const historySince = newestHistorySample(held);
            const result = await watchClient({ ...input, ...(state.answer ? { since: state.answer.capturedAtMs } : {}),
                ...(historySince === undefined ? {} : { historySince }), signal });
            if (signal?.aborted) return { status: 'unavailable' };
            if (!result.ok) {
                store.publish(input, { kind: 'failure', failure: result });
                return { status: 'unavailable' };
            }
            if (!result.value.changed) return { status: 'idle' };
            const answer = result.value.answer;
            const history = historySince === undefined ? answer.history : mergeHistory(held, answer.history);
            return { status: 'changed', snapshot: { kind: 'answer', answer: history === answer.history ? answer : { ...answer, ...(history ? { history } : {}) } } };
        },
    });
    return { getState(input: MachineProcessesKey) {
        const state = store.getState(input);
        return state.answer || !input.detailToken ? state : store.getState({ ...input, detailToken: undefined });
    }, observe: store.observe, demand: (input: MachineProcessesKey, listener: () => void = () => {}) => store.subscribe(input, listener),
        read: store.read, retry: store.invalidate,
        /** Fresh daemon publication recovers a failed read; healthy parked watches already own freshness. */
        daemonStateChanged(input: MachineProcessesKey, version: number | null | undefined) {
            if (version == null) return;
            const key = storeKey(input);
            if (daemonVersions.get(key) === version) return;
            daemonVersions.set(key, version);
            const state = store.getState(input);
            if (state.status === 'error' || state.status === 'unavailable' || state.status === 'not_supported') store.invalidate(input);
        },
        reset() { store.reset(); daemonVersions.clear(); } };
}
type ScopedAnswer = Extract<MachineProcessesScopedWatchResultV1, { changed: true }>;
type ScopedClient = (input: MachineProcessesScopedReadInput) => Promise<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>;
export type ScopedMachineProcessesState = Readonly<{
    answer: ScopedAnswer['answer'] | null;
    cursor?: string;
    facet?: string;
    accessRefused?: true;
    failure?: MachineDaemonRpcFailure;
}>;
export const EMPTY_SCOPED_MACHINE_PROCESSES_STATE: ScopedMachineProcessesState = { answer: null };

export type SessionSummaryLiveTotal = Extract<SessionProcessSummaryV1, { state: 'live' }>['total'];
export type SessionSummaryReading = Exclude<SessionProcessSummaryV1, { state: 'live' }>
    | Readonly<{ state: 'live'; total: SessionSummaryLiveTotal }>;
type SessionSummaryObservation = Readonly<{
    reading: SessionSummaryReading;
    observedAtMs: number | undefined;
}>;

export type SessionSummaryAvailability =
    | Readonly<{ kind: 'pending' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'live'; total: SessionSummaryLiveTotal }>;

const PENDING_SESSION_SUMMARY = { kind: 'pending' } as const;
const UNAVAILABLE_SESSION_SUMMARY = { kind: 'unavailable' } as const;

/** One decision for displaying a current value and for retaining a captured sort value. */
export function readSessionSummaryAvailability(input: Readonly<{
    eligible: boolean;
    refused: boolean;
    held: boolean;
    reading: SessionSummaryReading | undefined;
}>): SessionSummaryAvailability {
    if (!input.eligible || input.refused || input.held) return UNAVAILABLE_SESSION_SUMMARY;
    if (!input.reading) return PENDING_SESSION_SUMMARY;
    return input.reading.state === 'live' ? { kind: 'live', total: input.reading.total } : UNAVAILABLE_SESSION_SUMMARY;
}

export function readSessionSummaryMetric(availability: SessionSummaryAvailability, metric: 'cpu' | 'memory'): number | null {
    if (availability.kind !== 'live') return null;
    const value = metric === 'cpu' ? availability.total.cpuPercent : availability.total.memoryBytes;
    return value.state === 'known' ? value.value : null;
}

export type ScopedMachineProcessesStoreKey = MachineProcessesScopedKey & Readonly<{ accountScopeKey?: string | number | undefined }>;

export function scopedMachineProcessesResourceKey(input: ScopedMachineProcessesStoreKey): string {
    const selector = input.selector;
    return JSON.stringify([input.serverId ?? null, input.accountId ?? null, input.machineId, input.accountScopeKey ?? null, selector.kind,
        selector.kind === 'detail' ? selector.sessionId : null]);
}

export function scopedMachineProcessesFacet(selector: MachineProcessesScopedKey['selector']): string {
    return selector.kind === 'detail' ? selector.process?.ref ?? '' : JSON.stringify(selector.sessionIds);
}

function applyScopedAnswer(state: ScopedMachineProcessesState, reply: ScopedAnswer, facet: string | undefined, delta: boolean): ScopedMachineProcessesState {
    const next = reply.answer;
    const previous = state.answer;
    if (next.kind !== 'detail' || next.state !== 'live' || previous?.kind !== 'detail' || previous.state !== 'live') {
        return { cursor: reply.cursor, facet, answer: retainDeep(previous, next) };
    }
    const { process: previousProcess, ...previousBare } = previous;
    const { process, ...bare } = next;
    const held = previousProcess?.row.ref === process?.row.ref ? previousProcess?.history : undefined;
    const ref = process?.row.ref;
    const history = delta && ref && held && process?.history
        ? mergeHistory({ [ref]: held }, { [ref]: process.history })?.[ref] : process?.history;
    const settled = retainDeep(previousBare, bare);
    const row = process && retainDeep(previousProcess?.row, process.row);
    const answer = settled === previousBare && row === previousProcess?.row && history === previousProcess?.history
        ? previous : { ...settled, ...(row ? { process: { row, ...(history ? { history } : {}) } } : {}) };
    return { cursor: reply.cursor, facet, answer };
}

function applyScopedFailure(state: ScopedMachineProcessesState, failure: MachineDaemonRpcFailure): ScopedMachineProcessesState {
    const refusal = classifyMachineReadAccessRefusal(failure);
    if (refusal === 'access-denied' || refusal === 'authentication-required') {
        return { answer: null, accessRefused: true, failure };
    }
    return { ...state, failure };
}

/** Session selectors use the same subscription and recovery owner as Machine Processes. */
export function createScopedMachineProcessesStore(client: ScopedClient) {
    const store = createSharedSubscriptionStore<ScopedMachineProcessesStoreKey, ScopedMachineProcessesState,
        ScopedAnswer | MachineDaemonRpcFailure, ScopedClient, ScopedClient>({
        emptyState: EMPTY_SCOPED_MACHINE_PROCESSES_STATE, createState: () => EMPTY_SCOPED_MACHINE_PROCESSES_STATE,
        normalizeInput: input => input,
        storeKey: scopedMachineProcessesResourceKey,
        defaultSnapshotClient: client, defaultWatchClient: client, watchAfterRefresh: true,
        subscribeRecovery: subscribeMachineRpcRecovery,
        shouldWatch: state => !state.failure,
        applySnapshot(state, update) {
            if ('changed' in update) return applyScopedAnswer(state, update, state.facet, true);
            return applyScopedFailure(state, update);
        },
        async refresh({ input, state, snapshotClient, signal }) {
            const result = await snapshotClient({ ...input, signal });
            if (signal?.aborted) return state;
            if (!result.ok) return applyScopedFailure(state, result);
            // A cursorless reply is a complete snapshot, including its selected history.
            return result.value.changed ? applyScopedAnswer(state, result.value, scopedMachineProcessesFacet(input.selector), false) : state;
        },
        failRefresh: state => ({ ...state, failure: { ok: false, reason: 'request_failed' } }),
        async watch({ input, state, watchClient, signal, publish }) {
            const selector = input.selector;
            const answer = state.answer;
            const historySince = answer?.kind === 'detail' && answer.state === 'live' ? answer.process?.history?.at(-1)?.capturedAtMs : undefined;
            const result = await watchClient({ ...input, cursor: state.cursor, signal,
                ...(historySince !== undefined && selector.kind === 'detail' && selector.process
                    ? { selector: { ...selector, process: { ...selector.process, historySince } } } : {}) });
            if (signal?.aborted) return { status: 'unavailable' };
            if (!result.ok) {
                publish(result);
                return { status: 'unavailable' };
            }
            return result.value.changed ? { status: 'changed', snapshot: result.value } : { status: 'idle' };
        },
    });
    type SummaryEntry = {
        /** Machine-wide summary observers (no session filter). */
        listeners: Set<() => void>;
        /** Per-session summary observers woken only when their Session's reading or machine-level state changes. */
        sessionListeners: Map<string, Set<() => void>>;
        /** Active summary Session ID demands; listener-free demand holders incur zero per-tick notifications. */
        demands: Map<object, readonly string[]>;
        readings: Map<string, SessionSummaryObservation>;
        off?: SessionSummaryObservation;
        accessRefused?: true;
        failure?: MachineDaemonRpcFailure;
        /** The set the open read asks for. */
        fingerprint?: string;
        /** A newer set, held while the replacement before it is in flight. */
        wanted?: ScopedMachineProcessesStoreKey;
        /** The read's answer and failure when its set was sent; a different one means that set was answered. */
        sent?: Readonly<{ cursor: string | undefined; failure: MachineDaemonRpcFailure | undefined }>;
        release?: () => void;
        scheduled: boolean;
    };
    const summaries = new Map<string, SummaryEntry>();

    function notifyAll(entry: SummaryEntry) {
        const targets = new Set<() => void>(entry.listeners);
        for (const set of entry.sessionListeners.values()) {
            for (const notify of set) targets.add(notify);
        }
        for (const notify of targets) notify();
    }

    function notifySessions(entry: SummaryEntry, changedSessionIds: ReadonlySet<string>) {
        if (entry.listeners.size === 0 && changedSessionIds.size === 0) return;
        const targets = new Set<() => void>(entry.listeners);
        for (const sessionId of changedSessionIds) {
            const set = entry.sessionListeners.get(sessionId);
            if (!set) continue;
            for (const notify of set) targets.add(notify);
        }
        for (const notify of targets) notify();
    }

    /** The sent set has its answer (a new cursor) or failed: nothing is in flight for it any more. */
    function answered(entry: SummaryEntry, state: ScopedMachineProcessesState) {
        return state.cursor !== entry.sent?.cursor || (state.failure !== undefined && state.failure !== entry.sent?.failure);
    }

    function sendSummary(entry: SummaryEntry, configured: ScopedMachineProcessesStoreKey) {
        const state = store.getState(configured);
        entry.fingerprint = scopedMachineProcessesFacet(configured.selector);
        entry.sent = { cursor: state.cursor, failure: state.failure };
        entry.wanted = undefined;
        store.reconfigure(configured);
    }

    // Commit the union once after host cleanup and acquisition, including a same-commit
    // viewport replacement. The shared store supplies the cursorless refresh and sole park.
    // One replacement in flight, newest set wins (S1 ruling, 2026-12-15): a parked read is replaced at once, a set that
    // changes while a replacement is in flight waits for its answer. A scroll costs at most one replacement per round
    // trip, never one per row, no row waits on a parked equal reading, and the last set always goes out.
    function scheduleSummary(input: ScopedMachineProcessesStoreKey, key: string, entry: SummaryEntry) {
        if (entry.scheduled) return;
        entry.scheduled = true;
        queueMicrotask(() => {
            entry.scheduled = false;
            if (summaries.get(key) !== entry) return;
            const sessionIds = [...new Set([...entry.demands.values()].flatMap(ids => ids))].sort();
            if (sessionIds.length === 0) {
                if (entry.listeners.size === 0 && entry.sessionListeners.size === 0 && entry.demands.size === 0) summaries.delete(key);
                const release = entry.release;
                release?.();
                entry.release = undefined;
                entry.fingerprint = undefined;
                entry.wanted = undefined;
                entry.sent = undefined;
                entry.readings.clear();
                entry.off = undefined;
                entry.accessRefused = undefined;
                entry.failure = undefined;
                if (release) notifyAll(entry);
                return;
            }
            const selector = { kind: 'summary' as const, sessionIds };
            const fingerprint = scopedMachineProcessesFacet(selector);
            const configured = { ...input, selector };
            if (fingerprint === entry.fingerprint) {
                entry.wanted = undefined;
                return;
            }
            if (entry.release) {
                if (answered(entry, store.getState(configured))) sendSummary(entry, configured);
                else entry.wanted = configured;
                return;
            }
            entry.fingerprint = fingerprint;
            entry.sent = { cursor: store.getState(configured).cursor, failure: store.getState(configured).failure };
            entry.release = store.subscribe(configured, () => {
                const state = store.getState(configured);
                const prevAccessRefused = entry.accessRefused;
                const prevFailure = entry.failure;
                const prevOff = entry.off;
                entry.accessRefused = state.accessRefused;
                entry.failure = state.failure;
                let broadcastAll = state.accessRefused !== prevAccessRefused || state.failure !== prevFailure;
                const changedSessionIds = new Set<string>();
                if (state.accessRefused) {
                    if (entry.readings.size > 0 || entry.off !== undefined) broadcastAll = true;
                    entry.readings.clear();
                    entry.off = undefined;
                } else if (state.answer?.kind === 'summary' && !state.failure) {
                    // The daemon's monitoring policy applies to the whole Machine, including
                    // a previously delivered row that has left the demanded set.
                    const off = state.answer.sessions.find(({ result }) =>
                        result.state === 'unavailable' && result.reason === 'monitoring_off');
                    entry.off = off ? { reading: retainDeep(entry.off?.reading, off.result), observedAtMs: undefined } : undefined;
                    if (entry.off !== prevOff) {
                        broadcastAll = true;
                        if (entry.off) entry.readings.clear();
                    } else if (entry.off && entry.readings.size > 0) {
                        entry.readings.clear();
                    }
                    for (const { sessionId, result } of state.answer.sessions) {
                        const previous = entry.readings.get(sessionId);
                        const reading: SessionSummaryReading = result.state === 'live' ? { state: 'live', total: result.total } : result;
                        // The clock is delivery metadata for held About, separate from the live reading's identity.
                        const observedAtMs = result.state === 'live' ? result.observedAtMs : undefined;
                        const retained = retainDeep(previous?.reading, reading);
                        entry.readings.set(sessionId, { reading: retained, observedAtMs });
                        if (!previous || retained !== previous.reading) changedSessionIds.add(sessionId);
                    }
                }
                const wanted = entry.wanted;
                if (wanted && answered(entry, state)) {
                    // Outside the store's own notification: the replacement aborts the read that just answered.
                    queueMicrotask(() => { if (summaries.get(key) === entry && entry.wanted === wanted) sendSummary(entry, wanted); });
                }
                if (broadcastAll) notifyAll(entry);
                else notifySessions(entry, changedSessionIds);
            });
        });
    }

    function ensureSummaryEntry(key: string): SummaryEntry {
        let entry = summaries.get(key);
        if (!entry) {
            entry = { listeners: new Set(), sessionListeners: new Map(), demands: new Map(), readings: new Map(), scheduled: false };
            summaries.set(key, entry);
        }
        return entry;
    }

    function attachSummaryListener(
        entry: SummaryEntry,
        listener: (() => void) | undefined,
        observedSessionIds?: string | readonly string[],
    ): () => void {
        if (!listener) return () => {};
        const notify = () => listener();
        const ids = typeof observedSessionIds === 'string'
            ? [observedSessionIds]
            : observedSessionIds && observedSessionIds.length > 0
                ? observedSessionIds
                : undefined;
        if (!ids) {
            entry.listeners.add(notify);
            return () => { entry.listeners.delete(notify); };
        }
        for (const id of ids) {
            let set = entry.sessionListeners.get(id);
            if (!set) {
                set = new Set();
                entry.sessionListeners.set(id, set);
            }
            set.add(notify);
        }
        return () => {
            for (const id of ids) {
                const set = entry.sessionListeners.get(id);
                if (!set) continue;
                set.delete(notify);
                if (set.size === 0) entry.sessionListeners.delete(id);
            }
        };
    }

    function listenToSummary(
        input: ScopedMachineProcessesStoreKey,
        listener?: () => void,
        demandSessionIds?: readonly string[],
        observedSessionIds?: string | readonly string[],
    ) {
        const key = scopedMachineProcessesResourceKey(input);
        const held = ensureSummaryEntry(key);
        const demandToken = demandSessionIds ? {} : undefined;
        if (demandToken && demandSessionIds) held.demands.set(demandToken, demandSessionIds);
        const detachListener = attachSummaryListener(held, listener, observedSessionIds ?? demandSessionIds);
        if (demandSessionIds) scheduleSummary(input, key, held);
        return () => {
            detachListener();
            if (demandToken) held.demands.delete(demandToken);
            if (demandSessionIds || (held.listeners.size === 0 && held.sessionListeners.size === 0 && held.demands.size === 0)) {
                scheduleSummary(input, key, held);
            }
        };
    }

    return {
        getState(input: ScopedMachineProcessesStoreKey) {
            if (input.selector.kind === 'summary' && !summaries.get(scopedMachineProcessesResourceKey(input))?.release) {
                return EMPTY_SCOPED_MACHINE_PROCESSES_STATE;
            }
            return store.getState(input);
        },
        getSessionSummary(input: ScopedMachineProcessesStoreKey, sessionId: string) {
            const entry = summaries.get(scopedMachineProcessesResourceKey(input));
            return entry?.readings.get(sessionId) ?? entry?.off;
        },
        observeSessionSummary(input: ScopedMachineProcessesStoreKey, listener: () => void, sessionIds?: string | readonly string[]) {
            return listenToSummary(input, listener, undefined, sessionIds);
        },
        subscribe(input: ScopedMachineProcessesStoreKey, listener?: () => void) {
            if (input.selector.kind === 'detail') return store.subscribe(input, listener ?? (() => {}));
            return listenToSummary(input, listener, input.selector.sessionIds);
        },
        reconfigure: store.reconfigure,
        invalidate: store.invalidate,
        reset() {
            summaries.clear();
            store.reset();
        },
    };
}

export const scopedMachineProcessesStore = createScopedMachineProcessesStore(
    async input => (await import('./machineProcessesRpc')).watchMachineProcessesViaMachineRpc(input),
);

export const machineProcessesStore = createMachineProcessesStore({
    snapshotClient: async input => (await import('./machineProcessesRpc')).fetchMachineProcessesViaMachineRpc(input),
    watchClient: async input => (await import('./machineProcessesRpc')).watchMachineProcessesViaMachineRpc(input),
});
