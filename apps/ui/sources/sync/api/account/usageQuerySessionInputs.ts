import type { Session } from '@/sync/domains/state/storageTypes';
import type { UsageSessionMessageEvidence, projectSessionUsageWorkEvidence } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { getUsageSessionFactKinds, isUsageSessionFactRecordAddress, type UsageSessionFactKindV1 } from '@happier-dev/protocol/usage/usageSessionFactKinds';
import type { UsageSessionInput } from '@/sync/domains/usage/usageWorkEvidence';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { SESSION_LIST_DOCUMENT_ADMISSION, type SessionListDocumentAdmission } from '@/sync/domains/session/sessionDocumentAdmission';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { captureAccountEncryptionCurrentness } from './apiAccountEncryptionMode';
import { SessionPartsHttpError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { readUsageHistoryFailure } from './usageHistoryReadState';
import type { UsageAccountingSliceRefusal } from './usageAccountingReader';
import { getUsageSessionEvidenceDemandKey, type UsageWorkFactRevisions } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { hasSameUsageQueryWorkEvidenceMembership } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { projectUsageQueryWorkEvidence, selectUsageQueryWorkEvidenceSessionIds } from '@/sync/domains/usage/usageWorkEvidence';

export type SessionInputEvidence = Readonly<{
    session: UsageSessionInput;
    callerDataKeyEnvelope: string | null;
    detail: ReturnType<typeof projectSessionUsageWorkEvidence>;
    messageEvidence?: UsageSessionMessageEvidence;
    completeMessageCoverage: boolean;
    transcriptReadFailure?: ReturnType<typeof readUsageHistoryFailure>;
    workFactRevisions?: UsageWorkFactRevisions;
    /** The compact read witnessed these facts missing or stale. */
    workFactWriteKinds?: readonly UsageSessionFactKindV1[];
    /** Compact identities without a current fact still need their private Session context. */
    sessionContextComplete?: boolean;
    /** Completed reads retain opened facts while their encrypted write is retried. */
    workFactsPersisted?: boolean;
    workFactsWriteErrorCode?: string;
}>;
export type SessionInputDemand = Readonly<{
    key: string;
    factKinds: readonly UsageSessionFactKindV1[];
    saveHistory?: true;
}>;

/** Membership is shared; private payload admission still follows the demanded kinds. */
export function getUsageQuerySessionInputDemand(query: Parameters<typeof getUsageSessionEvidenceDemandKey>[0], nowMs: number): SessionInputDemand {
    return { key: getUsageSessionEvidenceDemandKey({ ...query, includeCoach: false, includeTranscriptEvidence: false }, nowMs),
        factKinds: getUsageSessionFactKinds(query) };
}

export function usageSessionInputDemandCovers(admitted: SessionInputDemand, requested: SessionInputDemand,
    value?: SessionInputEvidence): boolean {
    return admitted.key === requested.key && (!requested.saveHistory || admitted.saveHistory === true)
        && (value?.workFactsPersisted === true || requested.factKinds.every(kind => admitted.factKinds.includes(kind)));
}

export type SessionInputReader = (sessionId: string, readTranscript: boolean,
    load: (assertCurrent: () => void, signal: AbortSignal, retained: SessionInputEvidence | undefined,
        onProgress: (value: SessionInputEvidence) => void) => Promise<SessionInputEvidence | null>,
    onProgress?: (value: SessionInputEvidence) => void,
    admitted?: SessionInputEvidence, demandKey?: SessionInputDemand, sourceReferenceKey?: string,
    /** The caller's demand. A shared read ends once every signalled borrower has left. */
    signal?: AbortSignal) => SessionInputEvidence | null | Promise<SessionInputEvidence | null>;
/** Selected ids, plus the rows a selection read opened for the borrowers of that same read. */
export type SessionInputSelection = Readonly<{ ids: readonly string[]; rows?: unknown }>;
type IsSelectedInputCurrent = (sessionId: string, value?: SessionInputEvidence) => boolean;
export type SessionInputSelectionReader = (demandKey: string,
    /** Without candidates, discover the whole window; with them, answer only which of them belong to it. */
    load: (isInputCurrent: IsSelectedInputCurrent, signal: AbortSignal,
        candidateSessionIds?: readonly string[]) => Promise<SessionInputSelection>,
    signal?: AbortSignal) => Promise<SessionInputSelection>;

type SelectionProjectionInput = Pick<Parameters<typeof projectUsageQueryWorkEvidence>[0],
    'query' | 'scope' | 'currentScope' | 'isCurrent' | 'contributions' | 'admittedTurns' | 'sessionMembership'> & Readonly<{
    nowMs: number; admitted: boolean; selected: ReadonlyMap<string, SessionInputEvidence | null>; selectedIds: readonly string[];
}>;
export type OpenedUsageSessionSelection = Readonly<Pick<SelectionProjectionInput, 'nowMs' | 'selected'>>;
export type SessionInputSelectionProjector = (input: SelectionProjectionInput) => Readonly<{
    opened: OpenedUsageSessionSelection;
    sessions: readonly UsageSessionInput[]; detail: ReturnType<typeof projectUsageQueryWorkEvidence>;
}>;

export type UsageSessionEvidenceKind = 'detail' | 'work';
type UsageSessionDetailRefusal = SessionPartsHttpError | UsageAccountingSliceRefusal;

type SharedRead = { abort: AbortController; waiters: number; settled: boolean };

/** Demand follows its borrowers: a borrower without a signal holds the read until it settles. */
function borrowSharedRead(read: SharedRead, settlement: Promise<unknown>, signal: AbortSignal | undefined, withdraw: () => void) {
    // A completed read has no remaining physical work to cancel. Re-entering
    // its range must not attach one AbortSignal listener per admitted Session.
    if (read.settled) return;
    read.waiters += 1;
    if (!signal) return;
    const leave = () => {
        read.waiters -= 1;
        if (read.waiters === 0 && !read.settled) withdraw();
    };
    if (signal.aborted) { leave(); return; }
    signal.addEventListener('abort', leave, { once: true });
    void settlement.then(() => signal.removeEventListener('abort', leave), () => signal.removeEventListener('abort', leave));
}

/** Starts synchronously: batched callers collect their requests in the same turn. */
function startSharedRead<T>(ownerSignal: AbortSignal, start: (signal: AbortSignal) => Promise<T>) {
    const shared: SharedRead = { abort: new AbortController(), waiters: 0, settled: false };
    const cancellation = mergeAbortSignals([ownerSignal, shared.abort.signal]);
    let started: Promise<T>;
    try { started = start(cancellation.signal); } catch (error) { started = Promise.reject(error); }
    const read = started.finally(() => {
        shared.settled = true;
        cancellation.dispose();
    });
    return { shared, read };
}

/** The Account Resource's existing private evidence and admission lifetime. */
export function createUsageQuerySessionInputs(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
    assertCurrent(): void;
    onRefusal?(sessionId: string, kind: UsageSessionEvidenceKind, origin?: string): void;
    onRetentionChanged?(): void;
}>): Readonly<{
    hasRetainedInputs(): boolean;
    read: SessionInputReader;
    beginDetailAdmission(origin?: string): (sessionId: string, outcome: true | UsageSessionDetailRefusal) => void;
    beginWorkAdmission(origin?: string): Readonly<{
        observe(sessionId: string, outcome: boolean): void;
        detailRefusedDuringRead(sessionId: string): boolean;
    }>;
    detailRefusal(sessionId: string): UsageSessionDetailRefusal | undefined;
    workRefused(sessionId: string): boolean;
    readSelection: SessionInputSelectionReader;
    projectSelection: SessionInputSelectionProjector;
    retryFailures(sourceReferenceKeys: ReadonlySet<string>): void;
    invalidateForHomeChange(event: HomeAccountChangeEvent): boolean;
    reconcile(sessionIds?: Iterable<string>, publication?: Readonly<{
        scopeChanged: boolean; membershipChangedSessionIds: readonly string[];
    }>, sourceReferenceKeys?: ReadonlySet<string>): boolean;
    dispose(): void;
}> {
    type InputEntry = { sessionId: string; readTranscript: boolean; demandKey?: SessionInputDemand; sourceReferenceKeys: Set<string>;
        basis: Readonly<{ storage: ReturnType<typeof readBasis>; admitted?: readonly unknown[] }>; needsAdmission: boolean;
        value?: SessionInputEvidence; failure?: unknown; read: ReturnType<SessionInputReader>;
        listeners: Set<(value: SessionInputEvidence) => void>; shared?: SharedRead; lastGood?: SessionInputEvidence };
    const entries = new Map<string, Map<string, InputEntry>>();
    function* allEntries() { for (const group of entries.values()) yield* group.values(); }
    // Complete selection is part of the same admission as its private inputs.
    // Retaining IDs lets Retry acquire only failed inputs, including an empty cohort.
    // A member's own change re-admits that member's input. A changed Session
    // outside the cohort is asked about by itself (row-level); only a removal,
    // scope, currentness or unnamed change re-discovers the whole window.
    type Selection = { needsAdmission: boolean; sessionIds?: readonly string[]; sessionIdSet?: ReadonlySet<string>;
        changedDuringRead: Set<string>; candidates: Set<string>; read: Promise<SessionInputSelection>; shared?: SharedRead };
    const selections = new Map<string, Selection>();
    const hasRetainedInputs = () => entries.size > 0 || selections.size > 0;
    function removeInput(sessionId: string, group: Map<string, InputEntry>, key: string) {
        group.delete(key);
        if (group.size > 0 || entries.get(sessionId) !== group) return;
        entries.delete(sessionId);
        if (!hasRetainedInputs()) input.onRetentionChanged?.();
    }
    function withdrawSelection(demandKey: string, selection: Selection) {
        if (selections.get(demandKey) !== selection) return;
        selections.delete(demandKey);
        if (!hasRetainedInputs()) input.onRetentionChanged?.();
    }
    // The opened selection owns its aggregate too. Widget output flags do not
    // change its facts; rebuilding those arrays defeats the interval owner's
    // existing reuse even when no Session was read or opened again.
    const projections = new Map<string, Readonly<{ input: SelectionProjectionInput;
        value: ReturnType<SessionInputSelectionProjector> }>>();
    const projectSelection: SessionInputSelectionProjector = value => {
        // A first refusal publishes the admitted subset before selection ends.
        // Keep that phase from replacing the complete selection's aggregate
        // while sibling widget queries consume the same opened inputs.
        const key = JSON.stringify([getUsageQuerySessionInputDemand(value.query, value.nowMs).key, value.admitted]);
        const previous = projections.get(key);
        if (value.isCurrent && areServerAccountScopesEqual(value.scope, value.currentScope)
            && previous
            && previous.input.selectedIds.length === value.selectedIds.length
            && previous.input.selectedIds.every((id, index) => {
                const retained = previous.input.selected.get(id);
                const current = value.selected.get(id);
                // A batch phase also carries sibling queries and read progress.
                // This query consumes only its selected Session and private facts.
                return id === value.selectedIds[index] && retained?.session === current?.session
                    && retained?.detail === current?.detail;
            })
            && (value.contributions === previous.input.contributions
                && value.admittedTurns === previous.input.admittedTurns
                && value.sessionMembership === previous.input.sessionMembership || hasSameUsageQueryWorkEvidenceMembership({
                query: value.query, normalizeAgentRoutingId: normalizeBundledAgentRoutingId,
                contributions: value.contributions, previousContributions: previous.input.contributions,
                admittedTurns: value.admittedTurns, previousAdmittedTurns: previous.input.admittedTurns,
                sessionMembership: value.sessionMembership, previousSessionMembership: previous.input.sessionMembership,
            }))) return previous.value;
        const candidates = value.selectedIds.flatMap(id => value.selected.get(id)?.session ? [value.selected.get(id)!.session] : []);
        const eligible = new Set(selectUsageQueryWorkEvidenceSessionIds({ ...value, sessions: candidates,
            selectedSessionIds: candidates.map(session => session.id) }));
        const sessions = candidates.filter(session => eligible.has(session.id));
        const selected = new Map(value.selectedIds.map(id => [id, value.selected.get(id) ?? null] as const));
        const sessionEvidence = new Map([...selected].flatMap(([id, entry]) => entry ? [[id, entry.detail] as const] : []));
        const result = { sessions, opened: { nowMs: value.nowMs, selected },
            detail: projectUsageQueryWorkEvidence({ ...value, sessions, sessionEvidence }) };
        if (value.isCurrent && areServerAccountScopesEqual(value.scope, value.currentScope)) {
            projections.set(key, { input: { ...value, selected }, value: result });
        }
        return result;
    };
    const invalidateSelections = () => { for (const selection of selections.values()) selection.needsAdmission = true; };
    const invalidateSelectionsFor = (sessionIds: readonly string[], left = false) => {
        if (!sessionIds.length) return;
        for (const selection of selections.values()) {
            // Removal is rare; an in-flight read cannot know whether its result already excludes it.
            if (!selection.sessionIds) {
                if (left) selection.needsAdmission = true;
                else for (const id of sessionIds) selection.changedDuringRead.add(id);
                continue;
            }
            const admitted = selection.sessionIdSet ?? (selection.sessionIdSet = new Set(selection.sessionIds));
            if (left) { if (sessionIds.some(id => admitted.has(id))) selection.needsAdmission = true; }
            else for (const id of sessionIds) if (!admitted.has(id)) selection.candidates.add(id);
        }
    };
    // These are separate admissions. A Machine Work refusal has no bearing
    // on Home's admission of the Session's Activity.
    type Refusal = Readonly<{ error: UsageSessionDetailRefusal | false; at: number }>;
    const admission = { detail: new Map<string, true | Refusal>(), work: new Map<string, true | Refusal>() };
    let refusalRevision = 0;
    function beginAdmission(kind: UsageSessionEvidenceKind, origin?: string) {
        const started = refusalRevision;
        const subjects = admission[kind];
        return (sessionId: string, outcome: true | UsageSessionDetailRefusal | false) => {
            const previous = subjects.get(sessionId);
            if (outcome === true) {
                // Old admitted work can publish its value, but only a successful
                // request admitted after the refusal can establish recovery.
                if (previous === undefined || previous === true || previous.at <= started) subjects.set(sessionId, true);
                return;
            }
            if (previous && previous !== true) return;
            subjects.set(sessionId, { error: outcome, at: ++refusalRevision });
            if (previous !== true) return;
            if (kind === 'detail') {
                // Demand after a refusal asks Home. Borrowers of old reads may
                // still complete through their existing admitted promises.
                for (const entry of entriesForSessions([sessionId])) entry.needsAdmission = true;
                invalidateSelectionsFor([sessionId], true);
            }
            input.onRefusal?.(sessionId, kind, origin);
        };
    }

    function* entriesForSessions(sessionIds: Iterable<string>) {
        for (const id of new Set(sessionIds)) yield* entries.get(id)?.values() ?? [];
    }
    let currentness = captureAccountEncryptionCurrentness(input.lifetime.scope.serverId);
    const renewCurrentness = () => {
        if (currentness.isCurrent()) return false;
        currentness.dispose();
        currentness = captureAccountEncryptionCurrentness(input.lifetime.scope.serverId);
        // Fresh admission decides whether retained derived facts remain valid.
        // An observation withdrawal alone does not change Session content.
        for (const entry of allEntries()) entry.needsAdmission = true;
        invalidateSelections();
        return true;
    };
    const readSessionState = (id: string, state = readRegisteredStorageState()) => {
        const session = state && areServerAccountScopesEqual(state.profileScope, input.lifetime.scope) ? state.sessions[id] : undefined;
        return session && (!session.serverId || areServerProfileIdentifiersEquivalent(session.serverId, input.lifetime.scope.serverId)) ? session : undefined;
    };
    const readSessionRow = (id: string, state = readRegisteredStorageState()) => {
        return state && areServerAccountScopesEqual(state.profileScope, input.lifetime.scope)
            ? readSessionListRowForServerId(state.sessionListRowsByServerId, input.lifetime.scope.serverId, id) : null;
    };
    const version = (session: Pick<Session, 'seq' | 'updatedAt' | 'metadataVersion' | 'agentStateVersion'
        | 'metadataLayoutVersion' | 'encryptionMode' | 'encryptedContentAvailability' | 'access' | 'active'> | null | undefined,
        listAdmission?: SessionListDocumentAdmission, openedAvailability?: Session['encryptedContentAvailability']) => [
        session?.seq ?? null, session?.updatedAt ?? null,
        listAdmission?.observedMetadataVersion ?? session?.metadataVersion ?? null,
        listAdmission?.observedAgentStateVersion ?? session?.agentStateVersion ?? null,
        listAdmission?.observedMetadataLayoutVersion ?? listAdmission?.metadataLayoutVersion ?? session?.metadataLayoutVersion ?? null,
        session?.encryptionMode ?? null,
        session?.encryptedContentAvailability ?? (listAdmission ? openedAvailability : null) ?? null,
        session?.access ?? null, session?.active ?? null,
    ] as const;
    const readBasis = (id: string, state = readRegisteredStorageState()) => {
        const session = readSessionState(id, state);
        const row = readSessionRow(id, state);
        const listAdmission = row?.[SESSION_LIST_DOCUMENT_ADMISSION];
        // List markers survive detail eviction. Transport withdrawal is not a
        // content version; the canonical finite witness fences identity changes.
        return [version(session), session?.sessionTurns?.updatedAt ?? null, version(row, listAdmission),
            listAdmission?.dataEncryptionKey] as const;
    };
    const matchesOpenedInput = (id: string, value: SessionInputEvidence, state = readRegisteredStorageState()) => {
        const session = readSessionState(id, state);
        const row = readSessionRow(id, state);
        if (!session && !row) return false;
        const listAdmission = row?.[SESSION_LIST_DOCUMENT_ADMISSION];
        const openedVersion = version(value.session);
        // Compact list delivery observes revisions without opening the documents.
        // Its absent availability adds no information about already-opened evidence.
        return (!session || areSnapshotProjectionsEquivalent(version(session), openedVersion))
            && (!row || ((!listAdmission || listAdmission.dataEncryptionKey === value.callerDataKeyEnvelope)
                && areSnapshotProjectionsEquivalent(version(row, listAdmission, value.session.encryptedContentAvailability), openedVersion)))
            && (!session?.sessionTurns || session.sessionTurns.updatedAt === value.session.sessionTurns?.updatedAt);
    };
    const read: SessionInputReader = (sessionId, readTranscript, load, onProgress, admitted, demandKey, sourceReferenceKey, signal) => {
        input.assertCurrent();
        renewCurrentness();
        const witness = currentness;
        // A transcript belongs to its admitted summary. A streaming marker may
        // advance between phases without changing that finite read's summary.
        const basis = { storage: readBasis(sessionId), ...(admitted ? { admitted: [
            version(admitted.session), admitted.session.sessionTurns?.updatedAt ?? null, admitted.callerDataKeyEnvelope,
        ] as const } : {}) };
        // Summary admission cannot satisfy later private transcript demand,
        // and a held transcript must not hold an interval-only consumer.
        const key = JSON.stringify([sessionId, readTranscript, demandKey ?? null]);
        const existing = entries.get(sessionId);
        const group = existing ?? new Map<string, InputEntry>();
        if (!existing) {
            const first = !hasRetainedInputs();
            entries.set(sessionId, group);
            if (first) input.onRetentionChanged?.();
        }
        const retained = group.get(key);
        const observe = (entry: InputEntry) => {
            if (sourceReferenceKey) entry.sourceReferenceKeys.add(sourceReferenceKey);
            const read = entry.read;
            if (!(read instanceof Promise)) {
                if (onProgress && read) onProgress(read);
                return read;
            }
            if (entry.shared) borrowSharedRead(entry.shared, read, signal, () => {
                // Every consumer left before this read settled. End its physical
                // read and keep the last admitted value for the next demand.
                entry.shared!.abort.abort();
                if (group.get(key) !== entry) return;
                const lastGood = entry.lastGood;
                if (lastGood) group.set(key, { sessionId, readTranscript, demandKey, sourceReferenceKeys: entry.sourceReferenceKeys, basis: entry.basis,
                    needsAdmission: true, value: lastGood, read: lastGood, listeners: new Set() });
                else removeInput(sessionId, group, key);
            });
            if (!onProgress) return read;
            entry.listeners.add(onProgress);
            if (entry.value) onProgress(entry.value);
            return read.finally(() => entry.listeners.delete(onProgress));
        };
        if (retained && areSnapshotProjectionsEquivalent(retained.basis.storage, basis.storage)
            && areSnapshotProjectionsEquivalent(retained.basis.admitted, basis.admitted)
            && !retained.needsAdmission) return observe(retained);
        if (demandKey) {
            for (const candidate of group.values()) {
                const candidateDemand = candidate.demandKey;
                const settledRefusal = candidate.shared?.settled && candidate.failure instanceof SessionPartsHttpError
                    && !readUsageHistoryFailure(candidate.failure).retryable;
                // Reuse only settled admission from the same population and phase.
                // A completed transcript conversion owns both saved fact kinds.
                if (candidate.readTranscript !== readTranscript || !candidateDemand
                    || candidate.needsAdmission
                    || (!settledRefusal && (candidate.failure || !candidate.value || candidate.read instanceof Promise))
                    || !areSnapshotProjectionsEquivalent(candidate.basis.storage, basis.storage)
                    || !areSnapshotProjectionsEquivalent(candidate.basis.admitted, basis.admitted)
                    || !usageSessionInputDemandCovers(candidateDemand, demandKey, candidate.value)) continue;
                return observe(candidate);
            }
        }
        const entry: InputEntry = { sessionId, readTranscript, demandKey,
            sourceReferenceKeys: new Set(sourceReferenceKey ? [sourceReferenceKey] : []), basis, needsAdmission: false,
            read: null, listeners: new Set(),
            ...(retained?.value && !retained.failure ? { lastGood: retained.value } : {}) };
        group.set(key, entry);
        const admitCompleted = (value: SessionInputEvidence | null) => {
            // Local hydration during a read can deliver the very revision
            // that Home opened. Reuse that admission across the queued wake.
            const state = readRegisteredStorageState();
            const storage = readBasis(sessionId, state);
            if (!areSnapshotProjectionsEquivalent(storage, basis.storage)) {
                if (value && matchesOpenedInput(sessionId, value, state)) entry.basis = { ...entry.basis, storage };
                else entry.needsAdmission = true;
            }
            // Ineligible live Sessions remain unchecked, but their complete
            // in-memory transcript needs no readmission. Failed writes do.
            entry.needsAdmission ||= value?.workFactsPersisted === false && value.workFactsWriteErrorCode !== undefined;
            entry.needsAdmission ||= readTranscript && value?.completeMessageCoverage === false;
            if (value) entry.value = value;
            if (value?.completeMessageCoverage && (readTranscript || value.workFactsPersisted) && !entry.needsAdmission) {
                // Opened evidence can complete a summary admitted for the same window and population.
                // Its projected intervals and inputs cannot replace a different selection's facts.
                const openedVersion = version(value.session);
                for (const sibling of group.values()) {
                    if (sibling.readTranscript || sibling.needsAdmission || sibling.failure || !sibling.value
                        || sibling.demandKey?.key !== demandKey?.key
                        || sibling.shared && !sibling.shared.settled || !areSnapshotProjectionsEquivalent(sibling.basis.storage, basis.storage)
                        || sibling.value.callerDataKeyEnvelope !== value.callerDataKeyEnvelope
                        || !areSnapshotProjectionsEquivalent(version(sibling.value.session), openedVersion)) continue;
                    sibling.value = value;
                    sibling.read = value;
                    if (sibling.demandKey && demandKey) sibling.demandKey = { ...sibling.demandKey, factKinds: demandKey.factKinds };
                    for (const listener of sibling.listeners) listener(value);
                }
            }
        };
        // Streaming markers change the next admission, not this finite read.
        const started = startSharedRead(input.signal, loadSignal => load(input.assertCurrent, loadSignal, retained?.value, value => {
            input.assertCurrent();
            // A saved conversion survives cancellation of the remaining stream.
            if (readTranscript && value.workFactsPersisted) admitCompleted(value);
            else entry.value = value;
            for (const listener of entry.listeners) listener(value);
        }));
        entry.shared = started.shared;
        entry.read = started.read.then(value => {
            input.assertCurrent();
            if (!readTranscript || !value?.workFactsPersisted || value !== entry.value) admitCompleted(value);
            // Partial evidence remains visible, but its next transcript demand
            // needs fresh admission even at the same Session version.
            if ((!value || readTranscript && !value.messageEvidence && !value.completeMessageCoverage)
                && group.get(key) === entry) removeInput(sessionId, group, key);
            // Only the completed admission becomes synchronous. Physical I/O
            // settling alone does not admit a value to later borrowers.
            entry.read = value;
            return value;
        }).catch(error => {
            if (group.get(key) === entry) {
                const failure = readUsageHistoryFailure(error);
                if (retained?.value && failure.retryable
                    && (isTransientConnectivityError(error) || failure.httpStatus !== undefined && failure.httpStatus >= 500)
                    && witness.isCurrent() && input.lifetime.isCurrent() && areSnapshotProjectionsEquivalent(readBasis(sessionId), basis.storage)) {
                    entry.value = retained.value;
                    entry.needsAdmission = true;
                    // Keep this input available for its next admission. Whether
                    // a whole query can retain prior facts belongs to that query.
                } else if (error instanceof SessionPartsHttpError || !failure.retryable) {
                    // A typed refusal settles this admission, including any
                    // summary published before a private page was refused.
                    entry.failure = error;
                    entry.value = undefined;
                    if (error instanceof SessionPartsHttpError && (error.httpStatus === 403 || error.httpStatus === 404)
                        && areSnapshotProjectionsEquivalent(readBasis(sessionId), basis.storage)) {
                        // A direct denial already settles this admission. Only
                        // prior readable inputs need the replacement.
                        entry.needsAdmission = false;
                    }
                } else removeInput(sessionId, group, key);
            }
            throw error;
        });
        return observe(entry);
    };
    const readSelection: SessionInputSelectionReader = (demandKey, load, signal) => {
        input.assertCurrent();
        renewCurrentness();
        const retained = selections.get(demandKey);
        // Borrowers of an in-flight read receive the rows it opened; a later hit
        // of the settled selection receives only its ids (its rows may be stale).
        const borrow = (selection: Selection, withdraw: () => void) => {
            if (selection.shared) borrowSharedRead(selection.shared, selection.read, signal, () => {
                selection.shared!.abort.abort();
                withdraw();
            });
            return selection.read;
        };
        const start = (selection: Selection, candidateSessionIds?: readonly string[]) => {
            const admittedState = readRegisteredStorageState();
            const started = startSharedRead(input.signal, loadSignal => Promise.resolve()
                .then(() => load((id, value) => {
                    const state = readRegisteredStorageState();
                    // Session hydration can race the window stream. An exact local
                    // match witnesses the already-opened input just as on reconcile.
                    return areSnapshotProjectionsEquivalent(readBasis(id, admittedState), readBasis(id, state))
                        || value !== undefined && matchesOpenedInput(id, value, state);
                }, loadSignal, candidateSessionIds)));
            selection.shared = started.shared;
            return started.read;
        };
        const settle = (selection: Selection, ids: readonly string[]) => {
            input.assertCurrent();
            const admitted = new Set(ids);
            for (const id of selection.changedDuringRead) if (!admitted.has(id)) selection.candidates.add(id);
            selection.changedDuringRead.clear();
            selection.sessionIds = ids;
            selection.sessionIdSet = admitted;
            // Borrowers already hold the answer; the retained selection keeps ids only.
            selection.read = Promise.resolve({ ids });
        };
        if (retained && !retained.needsAdmission && retained.sessionIds && retained.candidates.size) {
            const asked = [...retained.candidates].sort();
            const members = retained.sessionIds;
            const selection: Selection = { needsAdmission: false, changedDuringRead: new Set(), candidates: new Set(),
                read: Promise.resolve({ ids: [] }) };
            selections.set(demandKey, selection);
            const restore = () => {
                // An unanswered question stays open; the admitted cohort is still last-good.
                if (selections.get(demandKey) !== selection) return;
                for (const id of [...asked, ...selection.changedDuringRead]) retained.candidates.add(id);
                selections.set(demandKey, retained);
            };
            const memberSet = retained.sessionIdSet ?? new Set(members);
            selection.read = start(selection, asked).then(answer => {
                // An answer that adds nobody keeps the admitted cohort's identity.
                const ids = answer.ids.every(id => memberSet.has(id)) ? members : [...new Set([...members, ...answer.ids])].sort();
                settle(selection, ids);
                return { ...answer, ids };
            }).catch(error => { restore(); throw error; });
            return borrow(selection, restore);
        }
        if (retained && !retained.needsAdmission) {
            if (retained.sessionIds) return Promise.resolve({ ids: retained.sessionIds });
            // Joining an in-flight read is joining its admission. A demand that arrives
            // after a Session outside the read's result changed asks about that Session
            // next; a change after joining invalidates the owner, which reads again itself.
            const changedBeforeJoin = [...retained.changedDuringRead];
            return borrow(retained, () => withdrawSelection(demandKey, retained))
                .then(answer => {
                    if (changedBeforeJoin.length === 0) return answer;
                    const answerIds = new Set(answer.ids);
                    return changedBeforeJoin.some(id => !answerIds.has(id)) ? readSelection(demandKey, load, signal) : answer;
                });
        }
        const selection: Selection = {
            needsAdmission: false, changedDuringRead: new Set(), candidates: new Set(), read: Promise.resolve({ ids: [] }),
        };
        const first = !hasRetainedInputs();
        selections.set(demandKey, selection);
        if (first) input.onRetentionChanged?.();
        selection.read = start(selection).then(answer => {
            settle(selection, answer.ids);
            return answer;
        }).catch(error => {
            withdrawSelection(demandKey, selection);
            throw error;
        });
        return borrow(selection, () => withdrawSelection(demandKey, selection));
    };
    return {
        hasRetainedInputs,
        read,
        readSelection,
        projectSelection,
        beginDetailAdmission(origin) { return beginAdmission('detail', origin); },
        beginWorkAdmission(origin) {
            const started = refusalRevision;
            return { observe: beginAdmission('work', origin), detailRefusedDuringRead(sessionId) {
                const refusal = admission.detail.get(sessionId);
                return refusal !== undefined && refusal !== true && refusal.at > started;
            } };
        },
        detailRefusal(sessionId) {
            const value = admission.detail.get(sessionId);
            return value && value !== true && value.error !== false ? value.error : undefined;
        },
        workRefused(sessionId) {
            const value = admission.work.get(sessionId);
            return value !== undefined && value !== true;
        },
        retryFailures(sourceReferenceKeys) {
            for (const [sessionId, group] of entries) for (const [key, entry] of group) {
                if (entry.failure && readUsageHistoryFailure(entry.failure).retryable
                    && [...entry.sourceReferenceKeys].some(reference => sourceReferenceKeys.has(reference))) removeInput(sessionId, group, key);
            }
        },
        invalidateForHomeChange(event) {
            const workFactSessionIds = event.sessionSystemRecords?.filter(record => record.address === undefined
                || isUsageSessionFactRecordAddress(record.address))
                .map(record => record.sessionId) ?? [];
            // A record write changes private evidence, not Session membership.
            // Unconsumed Sessions need no read; retained inputs re-admit by id.
            let changed = false;
            for (const entry of entriesForSessions(workFactSessionIds)) {
                entry.needsAdmission = true;
                changed = true;
            }
            if (event.source !== 'connected' && event.changeKinds !== undefined && !event.changeKinds.includes('session')) {
                // Other Home facts keep their own Usage wake. Only complete
                // record routing can prove that no consumed fact changed.
                const recordsOnly = event.changeKinds.length === 1 && event.changeKinds[0] === 'account'
                    && (event.sessionSystemRecords?.length ?? 0) > 0;
                // A selection still discovering its members cannot exclude this record yet.
                return !recordsOnly || changed
                    || workFactSessionIds.length > 0 && [...selections.values()].some(selection => !selection.sessionIds);
            }
            const entityIds = event.entityIds === undefined ? undefined : [...new Set(event.entityIds)];
            if (event.source === 'connected' || entityIds === undefined) invalidateSelections();
            else invalidateSelectionsFor(entityIds);
            const selected = event.source === 'connected' || entityIds === undefined
                ? allEntries() : entriesForSessions(entityIds);
            for (const entry of selected) {
                if (event.source === 'connected' || (entityIds === undefined
                    ? !readSessionState(entry.sessionId) && !readSessionRow(entry.sessionId)
                    : true)) entry.needsAdmission = true;
            }
            return true;
        },
        reconcile(sessionIds, publication, sourceReferenceKeys) {
            let changed = renewCurrentness() || publication?.scopeChanged === true;
            if (publication?.scopeChanged) invalidateSelections();
            const contentChangedIds: string[] = [];
            const selected = sessionIds === undefined ? allEntries() : entriesForSessions(sessionIds);
            for (const entry of selected) {
                if (sourceReferenceKeys && ![...entry.sourceReferenceKeys].some(key => sourceReferenceKeys.has(key))) continue;
                const storage = readBasis(entry.sessionId);
                if (areSnapshotProjectionsEquivalent(storage, entry.basis.storage)) continue;
                // Cold list/detail hydration can arrive after Usage opened
                // this exact revision. It adds a local marker, not new facts.
                if (!entry.needsAdmission && entry.value && matchesOpenedInput(entry.sessionId, entry.value)) {
                    entry.basis = { ...entry.basis, storage };
                    continue;
                }
                // A pending admission compares its answer with the new local
                // basis at settlement. A settled admission is already stale.
                if (!(entry.read instanceof Promise)) {
                    entry.basis = { ...entry.basis, storage };
                    entry.needsAdmission = true;
                }
                changed = true;
                contentChangedIds.push(entry.sessionId);
            }
            invalidateSelectionsFor(contentChangedIds);
            const membershipChanges = publication?.membershipChangedSessionIds;
            if (membershipChanges?.length) {
                const left: string[] = [];
                const arrived: string[] = [];
                for (const id of membershipChanges) {
                    if (!readSessionState(id) && !readSessionRow(id)) left.push(id);
                    else arrived.push(id);
                }
                // A sibling's opened input does not establish membership in
                // another demand's complete (possibly empty) selection.
                changed ||= selections.size === 0 || [...selections.values()].some(selection => {
                    if (selection.needsAdmission || !selection.sessionIds) return true;
                    const admittedIds = selection.sessionIdSet ?? (selection.sessionIdSet = new Set(selection.sessionIds));
                    return arrived.some(id => !admittedIds.has(id)) || left.some(id => admittedIds.has(id));
                });
                invalidateSelectionsFor(arrived);
                invalidateSelectionsFor(left, true);
            }
            return changed;
        },
        dispose() {
            entries.clear(); selections.clear(); projections.clear();
            admission.detail.clear(); admission.work.clear();
            currentness.dispose();
        },
    };
}
