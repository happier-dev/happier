import { removeSubmittedAttachmentDrafts, type AttachmentDraft } from './attachmentDraftModel';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';

const EMPTY_DRAFTS: readonly AttachmentDraft[] = Object.freeze([]);
type Entry = { drafts: readonly AttachmentDraft[]; scope?: ServerAccountScope; loaded: boolean;
    loading?: Promise<void>; saving?: Promise<void>; loadError?: unknown; cleared?: boolean;
    consumers: number; releaseWhenIdle?: boolean;
    parked?: Map<string, Omit<AttachmentDraft, 'id' | 'source'>>;
    releaseRecordProjection?: () => void; retirement?: Readonly<{ dispose(): void }> };
const attachmentDraftMemoryStore = new Map<string, Entry>();
type DraftChange = 'changed' | 'cleared';
// Moved from New Session: all mounted attachment consumers follow this one memory owner.
const listeners = new Set<Readonly<{ key: string; changed: (event: DraftChange) => void }>>();

function notify(key: string, event: DraftChange): void {
    for (const listener of [...listeners]) if (listener.key === key) listener.changed(event);
}

function entryFor(key: string): Entry {
    let entry = attachmentDraftMemoryStore.get(key);
    if (!entry) { entry = { drafts: EMPTY_DRAFTS, loaded: true, consumers: 0 }; attachmentDraftMemoryStore.set(key, entry); }
    return entry;
}

/** The typed address owner supplies Account identity; opaque occurrence keys are never parsed. */
export function bindAttachmentDraftPersistence(key: string, scope: ServerAccountScope): void {
    const entry = entryFor(key);
    if (entry.scope) return;
    entry.scope = scope;
    entry.loaded = false;
}

function releaseIdleProjection(key: string, entry: Entry, retired = false): void {
    if (entry.consumers > 0 || entry.loading || entry.saving || entry.loadError) return;
    if (!entry.scope) {
        if (entry.drafts.length === 0) {
            entry.retirement?.dispose();
            entry.retirement = undefined;
            if (attachmentDraftMemoryStore.get(key) === entry) {
                attachmentDraftMemoryStore.delete(key);
            }
        }
        return;
    }
    if (!entry.releaseWhenIdle || !entry.loaded) return;
    const hasDrafts = entry.drafts.length > 0;
    // Keep receipt and editor state that the durable source record does not own.
    // The edit's original is still needed for Revert and may have no durable copy.
    entry.parked = !retired && hasDrafts
        ? new Map(entry.drafts.map(({ id, source: _source, ...state }) => [id, state]))
        : undefined;
    entry.drafts = EMPTY_DRAFTS;
    entry.loaded = false;
    entry.cleared = false;
    entry.releaseWhenIdle = false;
    entry.releaseRecordProjection?.();
    entry.releaseRecordProjection = undefined;
    entry.retirement?.dispose();
    entry.retirement = undefined;
    if ((retired || !hasDrafts) && attachmentDraftMemoryStore.get(key) === entry) {
        attachmentDraftMemoryStore.delete(key);
    }
}

function load(key: string, entry: Entry): Promise<void> {
    if (entry.loaded || entry.loadError || !entry.scope) return Promise.resolve();
    if (entry.loading) return entry.loading;
    const scope = entry.scope;
    if (!entry.retirement) {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (lifetime && areServerAccountScopesEqual(lifetime.scope, scope)) {
            entry.retirement = lifetime.onRetire(() => {
                entry.retirement = undefined;
                entry.releaseWhenIdle = true;
                releaseIdleProjection(key, entry, true);
            });
        }
    }
    entry.loading = import('./attachmentDraftPersistence').then(persistence => {
        entry.releaseRecordProjection = () => persistence.releaseAttachmentDraftRecordProjection(key, scope);
        return persistence.readAttachmentDraftRecord(key, scope);
    }).then(saved => {
        // An append can arrive while storage is opening. Preserve both the saved
        // occurrences and synchronous new intake; only an explicit clear retires them.
        const newer = new Map(entry.drafts.map(draft => [draft.id, draft]));
        const restored = entry.cleared ? [] : saved.filter(draft => !newer.has(draft.id)).map(draft =>
            draft.errorCode === 'attachment_source_missing' ? draft : { ...draft, ...entry.parked?.get(draft.id) });
        entry.parked = undefined;
        entry.loaded = true;
        if (restored.length > 0) {
            entry.drafts = [...restored, ...entry.drafts];
        }
        // Also with nothing restored: consumers may now say that a file isn't attached.
        notify(key, 'changed');
    }).catch(async (error: unknown) => {
        const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
        const failure = new HappyError(t('attachments.alerts.recoveryFailedBody'), true, {
            code: 'attachment_persistence_failed', effectAttempted: false,
            failureCause: projectActionFailureCauseV1(error, 'attachment.draft.restore'), cause: error,
        });
        entry.loadError = failure;
        Modal.alert(t('common.error'), failure.message);
    }).finally(() => {
        entry.loading = undefined;
        releaseIdleProjection(key, entry);
    });
    return entry.loading;
}

async function persist(key: string, entry: Entry, append: readonly AttachmentDraft[] = EMPTY_DRAFTS): Promise<void> {
    if (!entry.scope) return;
    const scope = entry.scope;
    await load(key, entry);
    if (entry.loadError) throw entry.loadError;
    try {
        const { writeAttachmentDraftRecord } = await import('./attachmentDraftPersistence');
        await writeAttachmentDraftRecord(key, scope, append.length === 0 ? entry.drafts : [...entry.drafts, ...append]);
    } catch (error) {
        const { t } = await import('@/text');
        const failureCause = projectActionFailureCauseV1(error, 'attachment.draft.persist');
        // IndexedDB reports this public failure through DOMException.name.
        const quotaExceeded = readActionErrorCodeV1(error) === 'QuotaExceededError'
            || (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'QuotaExceededError');
        throw new HappyError(t('common.saveError'), true, {
            code: 'attachment_persistence_failed', effectAttempted: false,
            failureCause: quotaExceeded ? { ...failureCause, errorCode: 'QuotaExceededError' } : failureCause,
            cause: error,
        });
    }
}

function observeSave(key: string, entry: Entry, saving: Promise<void>): void {
    entry.saving = saving;
    void saving.then(() => {
        if (entry.saving !== saving) return;
        entry.saving = undefined;
        entry.releaseWhenIdle = true;
        releaseIdleProjection(key, entry);
    }, (error: unknown) => {
        if (entry.saving !== saving) return;
        entry.drafts = entry.drafts.map(draft => draft.errorCode === 'attachment_source_missing' ? draft : {
            ...draft, status: 'error', errorCode: 'attachment_persistence_failed',
            error: error instanceof HappyError ? error.message : draft.error,
        });
        notify(key, 'changed');
    });
}

function save(key: string, entry: Entry): void {
    if (!entry.scope) return;
    const previous = entry.saving;
    observeSave(key, entry, (async () => {
        await previous?.catch(() => {});
        await persist(key, entry);
    })());
}

/** Save admitted sources before the composer publishes references to them. */
export function appendDurableAttachmentDraftsForKey(key: string, drafts: readonly AttachmentDraft[]): Promise<void> {
    const entry = entryFor(key);
    const previous = entry.saving;
    const saving = (async () => {
        await previous?.catch(() => {});
        await persist(key, entry, drafts);
        entry.drafts = [...entry.drafts, ...drafts];
        notify(key, 'changed');
    })();
    // A refused append had no in-memory effect. The delivery receives the
    // refusal directly. Only a previous ordinary save can still need recovery.
    observeSave(key, entry, saving.catch(() => previous));
    return saving;
}

export async function loadAttachmentDraftsForKey(key: string): Promise<void> {
    const entry = entryFor(key);
    await load(key, entry);
    if (entry.loadError) throw entry.loadError;
}

/** Delivery receipts wait for the same write that preserves ordinary paste/pick intake. */
export async function flushAttachmentDraftsForKey(key: string, retryFailedSave = false): Promise<void> {
    await loadAttachmentDraftsForKey(key);
    const entry = entryFor(key);
    const saving = entry.saving;
    try {
        await saving;
    } catch (error) {
        if (!retryFailedSave) throw error;
        if (entry.saving === saving) save(key, entry);
        await entry.saving;
        if (entry.drafts.some(draft => draft.errorCode === 'attachment_persistence_failed')) {
            entry.drafts = entry.drafts.map(draft => draft.errorCode === 'attachment_persistence_failed' ? {
                ...draft, status: 'pending', errorCode: undefined, error: undefined,
            } : draft);
            notify(key, 'changed');
        }
    }
}

/** Same-owner occurrence rollover preserves hydrated sources and newer destination intake. */
export function moveAttachmentDraftsForKey(fromKey: string, toKey: string, project?: (draft: AttachmentDraft) => AttachmentDraft): Promise<void> {
    if (fromKey === toKey) return flushAttachmentDraftsForKey(toKey);
    const releaseSource = retainAttachmentDraftsForKey(fromKey);
    const source = entryFor(fromKey);
    const carried = flushAttachmentDraftsForKey(fromKey).then(() => source.drafts);
    return preserveAttachmentDraftsForKey(toKey, project ? carried.then(drafts => drafts.map(project)) : carried).then(async () => {
        // Retire only sources accepted by the durable destination.
        settleAttachmentDraftsForKey(fromKey, await carried);
    }).finally(releaseSource);
}

/** Preserve a submitted occurrence alongside any newer destination intake. */
export function preserveAttachmentDraftsForKey(
    toKey: string,
    drafts: readonly AttachmentDraft[] | Promise<readonly AttachmentDraft[]>,
): Promise<void> {
    const releaseDestination = retainAttachmentDraftsForKey(toKey);
    const destination = entryFor(toKey);
    const previousSave = destination.saving;
    const moving = (async () => {
        // Persist the full merged snapshot even if an earlier destination write failed.
        const [carried] = await Promise.all([drafts, load(toKey, destination), previousSave?.catch(() => {})]);
        if (destination.loadError) throw destination.loadError;
        const destinationIds = new Set(destination.drafts.map(draft => draft.id));
        destination.drafts = [...carried.filter(draft => !destinationIds.has(draft.id)), ...destination.drafts];
        notify(toKey, 'changed');
        await persist(toKey, destination);
    })();
    observeSave(toKey, destination, moving);
    return moving.finally(releaseDestination);
}

/** A delivery owns the exact sources from preparation through receipt settlement. */
export function retainAttachmentDraftsForKey(key: string): () => void {
    const entry = entryFor(key);
    entry.consumers += 1;
    let active = true;
    return () => {
        if (!active) return;
        active = false;
        entry.consumers -= 1;
        entry.releaseWhenIdle = true;
        releaseIdleProjection(key, entry);
    };
}

export function subscribeAttachmentDraftsForKey(key: string, changed: (event: DraftChange) => void): () => void {
    const release = retainAttachmentDraftsForKey(key);
    const listener = { key, changed };
    listeners.add(listener);
    void load(key, entryFor(key));
    return () => { listeners.delete(listener); release(); };
}

/** Until this device's stored files are read, a missing one is not known to be gone. */
export function areAttachmentDraftsLoadedForKey(key: string): boolean {
    return attachmentDraftMemoryStore.get(key)?.loaded ?? true;
}

/** True only when storage is settled with zero drafts and no pending load, save, or load failure. */
export function isAttachmentDraftKeySettledEmpty(key: string): boolean {
    const entry = attachmentDraftMemoryStore.get(key);
    if (!entry) return true;
    return entry.loaded && !entry.loading && !entry.saving && !entry.loadError && entry.drafts.length === 0;
}

/** Stable readonly snapshot for the mounted manager; public copy readers retain their API. */
export function getAttachmentDraftsSnapshotForKey(key: string): readonly AttachmentDraft[] {
    return attachmentDraftMemoryStore.get(key)?.drafts ?? EMPTY_DRAFTS;
}

function copyAttachmentDrafts(drafts: readonly AttachmentDraft[]): AttachmentDraft[] {
    return drafts.map((draft) => ({
        ...draft,
        source: draft.source,
        uploadProgress: draft.uploadProgress ? { ...draft.uploadProgress } : undefined,
    }));
}

export function readAttachmentDraftsForKey(key: string): AttachmentDraft[] {
    return copyAttachmentDrafts(getAttachmentDraftsSnapshotForKey(key));
}

export function writeAttachmentDraftsForKey(key: string, drafts: readonly AttachmentDraft[]): void {
    const previous = getAttachmentDraftsSnapshotForKey(key);
    if (previous.length === drafts.length && previous.every((draft, index) => draft === drafts[index])) return;
    const entry = entryFor(key);
    entry.drafts = [...drafts];
    if (drafts.length === 0) entry.cleared = true;
    if (previous.length !== drafts.length || drafts.some((draft, index) => draft.id !== previous[index]?.id || draft.source !== previous[index]?.source)) save(key, entry);
    notify(key, 'changed');
    if (drafts.length === 0) releaseIdleProjection(key, entry);
}

export function settleAttachmentDraftsForKey(key: string, submitted: readonly AttachmentDraft[]): readonly AttachmentDraft[] {
    const remaining = removeSubmittedAttachmentDrafts(getAttachmentDraftsSnapshotForKey(key), submitted);
    writeAttachmentDraftsForKey(key, remaining);
    return remaining;
}

export function patchAttachmentDraftForKey(key: string, id: string, patch: Partial<Omit<AttachmentDraft, 'id' | 'source'>>, expectedSource?: AttachmentDraft['source']): void {
    const drafts = getAttachmentDraftsSnapshotForKey(key);
    if (!drafts.some(draft => draft.id === id && (!expectedSource || draft.source === expectedSource))) return;
    writeAttachmentDraftsForKey(key, drafts.map(draft => draft.id === id ? { ...draft, ...patch } : draft));
}

export function clearAttachmentDraftsForKey(key: string): void {
    const entry = attachmentDraftMemoryStore.get(key);
    if (!entry) {
        notify(key, 'cleared');
        return;
    }
    entry.drafts = EMPTY_DRAFTS;
    entry.cleared = true;
    save(key, entry);
    notify(key, 'cleared');
    releaseIdleProjection(key, entry);
}

export function clearAttachmentDraftsForKeyPrefix(prefix: string): void {
    const keys = new Set([...attachmentDraftMemoryStore.keys(), ...[...listeners].map(listener => listener.key)]);
    for (const key of keys) {
        if (key.startsWith(prefix)) {
            clearAttachmentDraftsForKey(key);
        }
    }
}
