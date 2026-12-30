import { z } from 'zod/mini';
import { decryptSecretStringV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { AuthoredExecutableParticipantSelectionV1Schema } from '@happier-dev/protocol/discussions/executableParticipants';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceKey, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { resolveDeviceLocalSettingsSecretsKey } from '@/auth/storage/deviceLocalSecretKey';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readPublishedQuestionOccurrences, subscribePublishedQuestionOccurrences } from '@/sync/domains/session/pending/publishedQuestionOccurrences';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';

import type { Consultation, ConsultationAdviser } from './askSomebodyTypes';

const string = z.string();
const scopeSchema = z.object({ serverId: string, accountId: string });
const occurrenceFields = {
    serverId: z.optional(z.nullable(string)), accountId: z.optional(z.nullable(string)),
    requestId: string, turnId: z.optional(string), requestCreatedAt: z.optional(z.nullable(z.number())),
};
const occurrenceSchema = z.union([
    z.object({ ...occurrenceFields, sessionId: string }),
    z.object({ ...occurrenceFields, runId: string }),
]);
const adviserSchema = z.union([
    z.object({ kind: z.enum(['session', 'bot']), name: string, selection: AuthoredExecutableParticipantSelectionV1Schema }),
    z.object({ kind: z.literal('agent'), name: string, selection: AuthoredExecutableParticipantSelectionV1Schema }),
    z.object({ kind: z.literal('person'), name: string, accountId: string }),
    z.object({ kind: z.literal('asker'), name: string, sessionId: string }),
]).check(z.refine(adviser => adviser.kind === 'session' || adviser.kind === 'bot' ? adviser.selection.kind === 'session'
    : adviser.kind !== 'agent' || adviser.selection.kind !== 'session'));
const routeSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('discussion'), serverId: string, discussionId: string, messageId: string, adviserSessionId: z.optional(string) }),
    z.object({ kind: z.literal('run'), serverId: string, sessionId: string, runId: string, sidechainId: string, machineId: z.optional(string) }),
]);
const sealedSchema = z.object({ t: z.literal('enc-v1'), c: string });
const draftSchema = z.object({
    id: string, title: string, line: string, picked: z.array(string),
    questions: z.array(z.object({ key: string, lines: z.array(string),
        /** The same questions in pieces, for a person's form; a draft of an older App has only the lines. */
        asked: z.optional(z.array(z.object({ question: string, description: z.optional(string),
            options: z.array(z.object({ label: string, description: z.optional(string) })) }))) })),
    sources: z.optional(z.array(z.object({ sessionId: string, title: string }))),
});
const recordSchema = z.object({
    id: string, scope: scopeSchema, askedAt: z.number(), occurrences: z.array(occurrenceSchema),
    positions: z.record(string, z.number()), questionCount: z.number(), adviser: adviserSchema, route: z.nullable(routeSchema),
    share: z.boolean(), state: z.enum(['asking', 'sent', 'stopped', 'failed', 'notConfirmed']),
    sourceSessionCount: z.optional(z.number()),
    // Older boolean acknowledgments still suppress a retry, but did not record whether the grant was new.
    completedSourceGrants: z.optional(z.record(string, z.union([z.enum(['shared', 'unchanged']), z.boolean()]))),
    errorCode: z.optional(string), sealed: sealedSchema,
});
type ParsedRecord = z.infer<typeof recordSchema>;
export type ConsultationDraft = z.infer<typeof draftSchema>;
export type ConsultationRecord = Omit<ParsedRecord, 'adviser'> & { adviser: ConsultationAdviser };

function parseRecords(value: unknown): readonly ConsultationRecord[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap(record => {
        const parsed = recordSchema.safeParse(record);
        // The adviser refinement ties the selection arm to its presentation kind.
        return parsed.success && (parsed.data.adviser.kind === 'person' || !parsed.data.share) ? [{
            ...parsed.data,
            adviser: parsed.data.adviser as ConsultationAdviser,
        }] : [];
    });
}
const namespace = 'question-consultations-v1';
const state = createPersistentUiState(namespace, parseRecords, { syncWebKeys: 'subscribed' });
const empty: readonly ConsultationRecord[] = [];
const scopeKey = serverAccountScopeKeySuffix;
const occurrenceIndex = new WeakMap<readonly ConsultationRecord[], ReadonlyMap<string, readonly ConsultationRecord[]>>();
const sealing = new Map<{ retired: boolean }, string>();
const liveQuestionObservers = new Map<string, () => void>();

export function trackNewConsultationDraft(scope: ServerAccountScope): { isCurrent(): boolean; dispose(): void } {
    const admission = { retired: false };
    sealing.set(admission, scopeKey(scope));
    return { isCurrent: () => !admission.retired, dispose: () => { sealing.delete(admission); } };
}

export function forgetStoredQuestionConsultations(matches: (key: string) => boolean): void {
    for (const [admission, key] of sealing) if (matches(key)) admission.retired = true;
    for (const [key, stop] of liveQuestionObservers) if (matches(key)) stop();
    const prefix = `ui-state:${namespace}:`;
    const storedKeys = getPersistenceStorage().getAllKeys().filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
    const keys = new Set([...Object.keys(state.readAll()), ...storedKeys]);
    const failures: unknown[] = [];
    for (const key of keys) {
        if (!matches(key)) continue;
        try { state.removeStrict(key); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'consultation_storage_removal_failed');
}

export function trackConsultationOccurrences(lifetime: ServerAccountScopeLifetime): void {
    const { scope } = lifetime;
    const key = scopeKey(scope);
    if (!lifetime.isCurrent() || liveQuestionObservers.has(key) || !state.read(key)?.length) return;
    const sources = new Map<string, () => void>();
    const reconcile = (sessionId: string, waiting: readonly PendingRequestOccurrence[]) =>
        removeOccurrences(scope, occurrence => 'sessionId' in occurrence && occurrence.sessionId === sessionId
            && !waiting.some(actual => matchesPendingRequestOccurrence(occurrence, actual)));
    const refresh = () => {
        const ids = new Set((state.read(key) ?? empty).flatMap(record => record.occurrences.flatMap(
            occurrence => 'sessionId' in occurrence ? [occurrence.sessionId] : [])));
        for (const [id, stop] of sources) {
            if (ids.has(id)) continue;
            sources.delete(id);
            stop();
        }
        if (!ids.size) {
            dispose();
            return;
        }
        for (const id of ids) {
            if (sources.has(id)) continue;
            sources.set(id, subscribePublishedQuestionOccurrences(scope, id, waiting => reconcile(id, waiting)));
        }
    };
    const unsubscribe = state.subscribeKey(key, refresh);
    const retirement = lifetime.onRetire(dispose);
    function dispose(): void {
        liveQuestionObservers.delete(key);
        unsubscribe();
        retirement.dispose();
        for (const stop of sources.values()) stop();
        sources.clear();
    }
    liveQuestionObservers.set(key, dispose);
    refresh();
}

export function consultationOccurrenceKey(scope: ServerAccountScope, occurrence: PendingRequestOccurrence): string {
    return pendingRequestOccurrenceKey({ ...occurrence, ...scope });
}

export function recordsForQuestion(scope: ServerAccountScope, key: string): readonly ConsultationRecord[] {
    const records = state.read(scopeKey(scope)) ?? empty;
    let index = occurrenceIndex.get(records);
    if (!index) {
        const next = new Map<string, ConsultationRecord[]>();
        for (const record of records) for (const occurrence of record.occurrences) {
            const occurrenceKey = consultationOccurrenceKey(scope, occurrence);
            const matching = next.get(occurrenceKey);
            if (matching) matching.push(record);
            else next.set(occurrenceKey, [record]);
        }
        occurrenceIndex.set(records, index = next);
    }
    return index.get(key) ?? empty;
}

export function subscribeToConsultations(scope: ServerAccountScope, listener: () => void): () => void {
    const stop = state.subscribeKey(scopeKey(scope), listener);
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    if (lifetime?.scope.accountId === scope.accountId) {
        trackConsultationOccurrences(lifetime);
        const ids = new Set((state.read(scopeKey(scope)) ?? empty).flatMap(record => record.occurrences.flatMap(
            occurrence => 'sessionId' in occurrence ? [occurrence.sessionId] : [])));
        for (const id of ids) {
            const waiting = readPublishedQuestionOccurrences(scope, id);
            if (waiting) removeOccurrences(scope, occurrence => 'sessionId' in occurrence && occurrence.sessionId === id
                && !waiting.some(actual => matchesPendingRequestOccurrence(occurrence, actual)));
        }
    }
    return stop;
}

export function readConsultationRecord(scope: ServerAccountScope, id: string): ConsultationRecord | undefined {
    return state.read(scopeKey(scope))?.find(record => record.id === id);
}

/** An asynchronous continuation must respect deletions made in another browser tab. */
export function readPersistedConsultationRecord(scope: ServerAccountScope, id: string): ConsultationRecord | null | undefined {
    try { return state.readStrict(scopeKey(scope), parseRecords)?.find(record => record.id === id); }
    catch { return null; }
}

export function saveConsultationRecord(record: ConsultationRecord, storageReadable = true): boolean {
    const key = scopeKey(record.scope);
    const previous = state.read(key) ?? empty;
    const records = [record, ...previous.filter(item => item.id !== record.id)];
    if (!storageReadable) {
        state.retainWhileStorageUnavailable(key, records);
        return false;
    }
    return state.setWithPersistenceResult(key, records);
}

/** Only an authoritative occurrence retirement calls this. Closing its presentation leaves history available. */
export function forgetQuestionConsultationOccurrence(scope: ServerAccountScope, occurrence: PendingRequestOccurrence): void {
    const retired = consultationOccurrenceKey(scope, occurrence);
    removeOccurrences(scope, item => consultationOccurrenceKey(scope, item) === retired);
}

/** A committed pending occurrence supersedes earlier uses of its request ID from the same asker. */
export function forgetReplacedQuestionConsultationOccurrences(scope: ServerAccountScope, occurrence: PendingRequestOccurrence): void {
    const { turnId: _turnId, requestCreatedAt: _createdAt, ...request } = occurrence;
    const current = consultationOccurrenceKey(scope, occurrence);
    removeOccurrences(scope, item => matchesPendingRequestOccurrence(request, item)
        && consultationOccurrenceKey(scope, item) !== current);
}

function removeOccurrences(scope: ServerAccountScope, retire: (occurrence: PendingRequestOccurrence) => boolean): void {
    const key = scopeKey(scope);
    const previous = state.read(key);
    if (!previous) return;
    let changed = false;
    const remaining = previous.flatMap(record => {
        const occurrences = record.occurrences.filter(item => !retire(item));
        if (occurrences.length === record.occurrences.length) return [record];
        changed = true;
        if (!occurrences.length) return [];
        return [{ ...record, occurrences }];
    });
    if (!changed) return;
    if (remaining.length) state.set(key, remaining);
    else state.remove(key);
}

export async function prepareConsultationDraftSeal(scope: ServerAccountScope) {
    const key = await resolveDeviceLocalSettingsSecretsKey(scope);
    return key ? (draft: ConsultationDraft) => encryptSecretStringV1(JSON.stringify(draft), key, getRandomBytes) : null;
}

export async function openConsultationDraft(record: ConsultationRecord): Promise<ConsultationDraft | null> {
    try {
        const key = await resolveDeviceLocalSettingsSecretsKey(record.scope);
        const text = key && decryptSecretStringV1(record.sealed, key);
        if (!text) return null;
        const parsed = draftSchema.safeParse(JSON.parse(text));
        return parsed.success && parsed.data.id === record.id ? parsed.data : null;
    } catch {
        return null;
    }
}

export function consultationSourceSessionIds(occurrences: readonly PendingRequestOccurrence[]): ReadonlySet<string> {
    return new Set(occurrences.flatMap(occurrence => 'sessionId' in occurrence ? [occurrence.sessionId] : []));
}

export function projectConsultation(record: ConsultationRecord, draft?: ConsultationDraft | null, asking = false): Consultation {
    const { id, scope, askedAt, occurrences, adviser, route, share } = record;
    const shared = Object.values(record.completedSourceGrants ?? {}).filter(outcome => outcome === 'shared').length;
    const sourceSharing = shared > 0
        ? { shared, total: record.sourceSessionCount ?? consultationSourceSessionIds(occurrences).size }
        : undefined;
    const status = record.state === 'asking' && !asking ? 'notConfirmed' : record.state;
    const errorCode = record.errorCode ?? (status === 'notConfirmed' ? 'outcome_unknown' : undefined);
    return { id, scope, askedAt, occurrences, adviser, route, share, sourceSharing, state: status, line: draft?.line ?? '', picked: draft?.picked ?? [],
        ...(errorCode ? { failure: { kind: 'failed', errorCode } } : {}) };
}
