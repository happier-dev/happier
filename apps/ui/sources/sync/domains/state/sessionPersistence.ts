import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { isModelMode, isPermissionMode, type ModelMode, type PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { ReviewCommentDraftSchema } from '@/sync/domains/input/reviewComments/reviewCommentMeta';
import { SessionActionDraftSchema } from '@/sync/domains/sessionActions/sessionActionDraftMeta';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    legacySessionDraftMigrationCompleteKey,
    scopedSessionLocalStateKey,
    sessionDraftValuesStorageKey,
} from './sessionLocalStateKeys';
import { getPersistenceStorage, trimPersistenceStorage } from './persistenceStorage';
import { clearPersistedSessionMessagePins } from './sessionMessagePinsPersistence';
import { deletePersistedSessionViewport, readPersistedSessionViewport } from './sessionViewportPersistence';

function sessionDraftsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-drafts', scope);
}

function sessionPermissionModesKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-permission-modes', scope);
}

function sessionPermissionModeUpdatedAtsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-permission-mode-updated-ats', scope);
}

function sessionLastViewedKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-last-viewed', scope);
}

function sessionModelModesKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-model-modes', scope);
}

function sessionModelModeUpdatedAtsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-model-mode-updated-ats-v1', scope);
}

function sessionReviewCommentsDraftsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-review-comments-draft-v1', scope);
}

function workspaceReviewCommentsDraftsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('workspace-review-comments-draft-v1', scope);
}

function sessionActionDraftsKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-action-drafts-v1', scope);
}

export function hasRetainedSessionDraftBuckets(scope: ServerAccountScope): boolean {
    const mmkv = getPersistenceStorage();
    return [sessionDraftsKey(scope), sessionActionDraftsKey(scope)].some(key => {
        const raw = mmkv.getString(key);
        return raw !== undefined && raw !== '{}';
    });
}

export function loadSessionDrafts(scope?: ServerAccountScope | null): Record<string, string> {
    const mmkv = getPersistenceStorage();
    const drafts = mmkv.getString(sessionDraftsKey(scope));
    if (drafts) {
        try {
            return JSON.parse(drafts);
        } catch (e) {
            console.error('Failed to parse session drafts', e);
            return {};
        }
    }
    return {};
}

function writeStringIfChanged(key: string, serialized: string): void {
    const mmkv = getPersistenceStorage();
    if (mmkv.getString(key) === serialized) return;
    mmkv.set(key, serialized);
}

function deleteIfPresent(key: string): void {
    const mmkv = getPersistenceStorage();
    if (mmkv.getString(key) === undefined) return;
    mmkv.delete(key);
}

export function saveSessionDrafts(drafts: Record<string, string>, scope?: ServerAccountScope | null) {
    if (scope && Object.keys(drafts).length > 0) deleteIfPresent(legacySessionDraftMigrationCompleteKey(scope));
    writeStringIfChanged(sessionDraftsKey(scope), JSON.stringify(drafts));
}

export type SessionReviewCommentDraftsBySessionId = Record<string, z.infer<typeof ReviewCommentDraftSchema>[]>;

export type WorkspaceReviewCommentDraftsByWorkspaceCacheKey = Record<string, z.infer<typeof ReviewCommentDraftSchema>[]>;
const StoredReviewCommentDraftSchema = createStoredReadSchema(ReviewCommentDraftSchema);
const StoredSessionActionDraftSchema = createStoredReadSchema(SessionActionDraftSchema);

export function loadSessionReviewCommentsDrafts(scope?: ServerAccountScope | null): SessionReviewCommentDraftsBySessionId {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionReviewCommentsDraftsKey(scope));
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

        const out: SessionReviewCommentDraftsBySessionId = {};
        for (const [rawSessionId, rawDrafts] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof rawSessionId !== 'string' || !rawSessionId.trim()) continue;
            if (!Array.isArray(rawDrafts)) continue;

            const drafts: z.infer<typeof ReviewCommentDraftSchema>[] = [];
            for (const entry of rawDrafts) {
                const entryParsed = StoredReviewCommentDraftSchema.safeParse(entry);
                if (entryParsed.success) drafts.push(entryParsed.data);
            }
            if (drafts.length > 0) out[rawSessionId] = drafts;
        }
        return out;
    } catch (e) {
        console.error('Failed to parse session review comment drafts', e);
        return {};
    }
}

export function saveSessionReviewCommentsDrafts(
    drafts: SessionReviewCommentDraftsBySessionId,
    scope?: ServerAccountScope | null,
): void {
    const key = sessionReviewCommentsDraftsKey(scope);
    if (!drafts || typeof drafts !== 'object' || Object.keys(drafts).length === 0) {
        deleteIfPresent(key);
        return;
    }
    writeStringIfChanged(key, JSON.stringify(drafts));
}

export function loadWorkspaceReviewCommentsDrafts(scope?: ServerAccountScope | null): WorkspaceReviewCommentDraftsByWorkspaceCacheKey {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(workspaceReviewCommentsDraftsKey(scope));
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

        const out: WorkspaceReviewCommentDraftsByWorkspaceCacheKey = {};
        for (const [rawWorkspaceCacheKey, rawDrafts] of Object.entries(parsed as Record<string, unknown>)) {
            const workspaceCacheKey = typeof rawWorkspaceCacheKey === 'string' ? rawWorkspaceCacheKey.trim() : '';
            if (!workspaceCacheKey) continue;
            if (!Array.isArray(rawDrafts)) continue;

            const drafts: z.infer<typeof ReviewCommentDraftSchema>[] = [];
            for (const entry of rawDrafts) {
                const entryParsed = StoredReviewCommentDraftSchema.safeParse(entry);
                if (entryParsed.success) drafts.push(entryParsed.data);
            }
            if (drafts.length > 0) out[workspaceCacheKey] = drafts;
        }
        return out;
    } catch (e) {
        console.error('Failed to parse workspace review comment drafts', e);
        return {};
    }
}

export function saveWorkspaceReviewCommentsDrafts(
    drafts: WorkspaceReviewCommentDraftsByWorkspaceCacheKey,
    scope?: ServerAccountScope | null,
): void {
    const key = workspaceReviewCommentsDraftsKey(scope);
    if (!drafts || typeof drafts !== 'object' || Object.keys(drafts).length === 0) {
        deleteIfPresent(key);
        return;
    }
    writeStringIfChanged(key, JSON.stringify(drafts));
}

export type SessionActionDraftsByAddressKey = Record<string, z.infer<typeof SessionActionDraftSchema>[]>;

const LegacySessionActionDraftSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(SessionActionDraftSchema, { address: true, accountId: true }), {
    sessionId: z.string().check(z.minLength(1)),
}));
const StoredLegacySessionActionDraftSchema = createStoredReadSchema(LegacySessionActionDraftSchema);

export function loadSessionActionDrafts(scope?: ServerAccountScope | null): SessionActionDraftsByAddressKey {
    // A bare legacy Session id cannot prove its Home. Only a scoped partition supplies that fact.
    if (!scope) return {};
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionActionDraftsKey(scope));
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

        const out: SessionActionDraftsByAddressKey = {};
        for (const [rawKey, rawDrafts] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof rawKey !== 'string' || !rawKey.trim()) continue;
            if (!Array.isArray(rawDrafts)) continue;

            const drafts: z.infer<typeof SessionActionDraftSchema>[] = [];
            for (const entry of rawDrafts) {
                const entryParsed = StoredSessionActionDraftSchema.safeParse(entry);
                if (entryParsed.success) {
                    if (entryParsed.data.address.serverId === scope.serverId && entryParsed.data.accountId === scope.accountId) {
                        drafts.push(entryParsed.data);
                    }
                    continue;
                }
                // A malformed addressed draft must never acquire authority from the legacy arm.
                if (entry && typeof entry === 'object' && ('address' in entry || 'accountId' in entry)) continue;
                const legacyParsed = StoredLegacySessionActionDraftSchema.safeParse(entry);
                if (!legacyParsed.success || legacyParsed.data.sessionId !== rawKey.trim()) continue;
                const { sessionId, ...legacyDraft } = legacyParsed.data;
                drafts.push({
                    ...legacyDraft,
                    address: { serverId: scope.serverId, sessionId },
                    accountId: scope.accountId,
                });
            }
            for (const draft of drafts) {
                const key = sessionAddressKey(draft.address);
                out[key] = [...(out[key] ?? []), draft];
            }
        }
        return out;
    } catch (e) {
        console.error('Failed to parse session action drafts', e);
        return {};
    }
}

/** Only the one-way importer retires source entries; this is never an active draft writer. */
export function removeImportedSessionActionDrafts(
    imported: readonly z.infer<typeof SessionActionDraftSchema>[],
    scope: ServerAccountScope,
): void {
    const mmkv = getPersistenceStorage();
    const key = sessionActionDraftsKey(scope);
    const raw = mmkv.getString(key);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const remaining: Record<string, unknown> = {};
    for (const [sourceKey, entries] of Object.entries(parsed)) {
        if (!Array.isArray(entries)) { remaining[sourceKey] = entries; continue; }
        const retained = entries.filter((entry: unknown) => {
            const addressed = StoredSessionActionDraftSchema.safeParse(entry);
            if (addressed.success) return !imported.some((draft) => draft.id === addressed.data.id
                && draft.address.sessionId === addressed.data.address.sessionId
                && draft.address.serverId === addressed.data.address.serverId && draft.accountId === addressed.data.accountId);
            if (entry && typeof entry === 'object' && ('address' in entry || 'accountId' in entry)) return true;
            const legacy = StoredLegacySessionActionDraftSchema.safeParse(entry);
            return !legacy.success || !imported.some((draft) => draft.id === legacy.data.id
                && draft.address.sessionId === legacy.data.sessionId && legacy.data.sessionId === sourceKey.trim());
        });
        if (retained.length) remaining[sourceKey] = retained;
    }
    if (Object.keys(remaining).length) mmkv.set(key, JSON.stringify(remaining));
    else mmkv.delete(key);
}

export function loadSessionPermissionModes(scope?: ServerAccountScope | null): Record<string, PermissionMode> {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionPermissionModesKey(scope));
    if (raw) {
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {};
            }

            const result: Record<string, PermissionMode> = {};
            for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
                if (isPermissionMode(value)) {
                    result[sessionId] = value;
                }
            }
            return result;
        } catch (e) {
            console.error('Failed to parse session permission modes', e);
            return {};
        }
    }
    return {};
}

export function saveSessionPermissionModes(modes: Record<string, PermissionMode>, scope?: ServerAccountScope | null) {
    writeStringIfChanged(sessionPermissionModesKey(scope), JSON.stringify(modes));
}

export function loadSessionPermissionModeUpdatedAts(scope?: ServerAccountScope | null): Record<string, number> {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionPermissionModeUpdatedAtsKey(scope));
    if (raw) {
        try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {};
            }

            const result: Record<string, number> = {};
            for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
                if (typeof value === 'number' && Number.isFinite(value)) {
                    result[sessionId] = value;
                }
            }
            return result;
        } catch (e) {
            console.error('Failed to parse session permission mode updated timestamps', e);
            return {};
        }
    }
    return {};
}

export function saveSessionPermissionModeUpdatedAts(
    updatedAts: Record<string, number>,
    scope?: ServerAccountScope | null,
) {
    writeStringIfChanged(sessionPermissionModeUpdatedAtsKey(scope), JSON.stringify(updatedAts));
}

export function loadSessionLastViewed(scope?: ServerAccountScope | null): Record<string, number> {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionLastViewedKey(scope));
    if (raw) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {};
            }

            const result: Record<string, number> = {};
            for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
                if (typeof value === 'number' && Number.isFinite(value)) {
                    result[sessionId] = value;
                }
            }
            return result;
        } catch (e) {
            console.error('Failed to parse session last viewed timestamps', e);
            return {};
        }
    }
    return {};
}

export function saveSessionLastViewed(data: Record<string, number>, scope?: ServerAccountScope | null) {
    writeStringIfChanged(sessionLastViewedKey(scope), JSON.stringify(data));
}

export function loadSessionModelModes(scope?: ServerAccountScope | null): Record<string, ModelMode> {
    const mmkv = getPersistenceStorage();
    const modes = mmkv.getString(sessionModelModesKey(scope));
    if (modes) {
        try {
            const parsed: unknown = JSON.parse(modes);
            if (!parsed || typeof parsed !== 'object') {
                return {};
            }

            const result: Record<string, ModelMode> = {};
            Object.entries(parsed as Record<string, unknown>).forEach(([sessionId, mode]) => {
                if (!isModelMode(mode)) return;
                const normalized = String(mode).trim();
                if (!normalized) return;
                result[sessionId] = normalized;
            });
            return result;
        } catch (e) {
            console.error('Failed to parse session model modes', e);
            return {};
        }
    }
    return {};
}

export function saveSessionModelModes(modes: Record<string, ModelMode>, scope?: ServerAccountScope | null) {
    writeStringIfChanged(sessionModelModesKey(scope), JSON.stringify(modes));
}

export function loadSessionModelModeUpdatedAts(scope?: ServerAccountScope | null): Record<string, number> {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(sessionModelModeUpdatedAtsKey(scope));
    if (raw) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return {};
            }

            const result: Record<string, number> = {};
            for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
                if (typeof value === 'number' && Number.isFinite(value)) {
                    result[sessionId] = value;
                }
            }
            return result;
        } catch (e) {
            console.error('Failed to parse session model mode updatedAts', e);
            return {};
        }
    }
    return {};
}

export function saveSessionModelModeUpdatedAts(data: Record<string, number>, scope?: ServerAccountScope | null) {
    writeStringIfChanged(sessionModelModeUpdatedAtsKey(scope), JSON.stringify(data));
}

function sessionMaterializedMaxSeqStorageKey(scope?: ServerAccountScope | null): string {
    return scopedSessionLocalStateKey('session-materialized-max-seq-v1', scope);
}

const EXTERNAL_SESSION_TAIL_CURSOR_PREFIX = 'direct-session-tail-cursor-v1:';

function evictIdsFromJsonRecordKey(key: string, idSet: ReadonlySet<string>): number {
    const mmkv = getPersistenceStorage();
    const raw = mmkv.getString(key);
    if (!raw) return 0;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
        const record = parsed as Record<string, unknown>;
        let removed = 0;
        for (const id of idSet) {
            if (Object.prototype.hasOwnProperty.call(record, id)) {
                delete record[id];
                removed += 1;
            }
        }
        if (removed === 0) return 0;
        if (Object.keys(record).length === 0) {
            deleteIfPresent(key);
        } else {
            writeStringIfChanged(key, JSON.stringify(record));
        }
        return removed;
    } catch {
        return 0;
    }
}

function evictExternalSessionTailCursors(idSet: ReadonlySet<string>, scope?: ServerAccountScope | null): number {
    const mmkv = getPersistenceStorage();
    const getAllKeys = (mmkv as unknown as { getAllKeys?: () => string[] }).getAllKeys;
    if (typeof getAllKeys !== 'function') return 0;
    const scopePrefix = scope
        ? `${EXTERNAL_SESSION_TAIL_CURSOR_PREFIX}${encodeURIComponent(scope.serverId.trim().toLowerCase())}:${encodeURIComponent(scope.accountId.trim())}:`
        : EXTERNAL_SESSION_TAIL_CURSOR_PREFIX;
    const encodedTargets = new Set([...idSet].map((id) => `:${encodeURIComponent(id)}:`));
    let removed = 0;
    for (const key of getAllKeys.call(mmkv)) {
        if (!key.startsWith(scopePrefix)) continue;
        for (const needle of encodedTargets) {
            if (key.includes(needle)) {
                mmkv.delete(key);
                removed += 1;
                break;
            }
        }
    }
    return removed;
}

/**
 * Canonical owner for evicting all per-session persisted MMKV state when
 * sessions are authoritatively deleted, followed by `mmkv.trim()` when any
 * persisted entry was actually removed.
 */
export function evictDeletedSessionPersistence(
    sessionIds: readonly string[],
    scope?: ServerAccountScope | null,
): Readonly<{ evictedEntries: number; trimmed: boolean }> {
    const idSet = new Set(sessionIds.map((id) => id.trim()).filter(Boolean));
    if (idSet.size === 0) return { evictedEntries: 0, trimmed: false };

    let evictedEntries = 0;
    const mapKeys = [
        sessionDraftsKey(scope),
        sessionReviewCommentsDraftsKey(scope),
        sessionPermissionModesKey(scope),
        sessionPermissionModeUpdatedAtsKey(scope),
        sessionModelModesKey(scope),
        sessionModelModeUpdatedAtsKey(scope),
        sessionLastViewedKey(scope),
        sessionMaterializedMaxSeqStorageKey(scope),
        sessionDraftValuesStorageKey(scope),
    ];
    for (const key of mapKeys) {
        evictedEntries += evictIdsFromJsonRecordKey(key, idSet);
    }

    for (const sessionId of idSet) {
        if (readPersistedSessionViewport(sessionId, scope) !== null) {
            deletePersistedSessionViewport(sessionId, scope);
            evictedEntries += 1;
        }
        const mmkv = getPersistenceStorage();
        const pinsKey = scopedSessionLocalStateKey('session-message-pins-v1', scope);
        const pinsBefore = mmkv.getString(pinsKey);
        if (pinsBefore !== undefined) {
            clearPersistedSessionMessagePins(sessionId, scope);
            if (mmkv.getString(pinsKey) !== pinsBefore) {
                evictedEntries += 1;
            }
        }
    }

    evictedEntries += evictExternalSessionTailCursors(idSet, scope);

    if (evictedEntries > 0) {
        trimPersistenceStorage();
        return { evictedEntries, trimmed: true };
    }
    return { evictedEntries: 0, trimmed: false };
}

export function prepareSessionPersistenceScopeForActivation(scope: ServerAccountScope): void {
    const mmkv = getPersistenceStorage();

    if (typeof mmkv.getString(sessionDraftsKey(scope)) !== 'string') {
        const legacyDrafts = loadSessionDrafts();
        if (Object.keys(legacyDrafts).length > 0) {
            saveSessionDrafts(legacyDrafts, scope);
        }
    }

    if (typeof mmkv.getString(sessionReviewCommentsDraftsKey(scope)) !== 'string') {
        const legacyReviewDrafts = loadSessionReviewCommentsDrafts();
        if (Object.keys(legacyReviewDrafts).length > 0) {
            saveSessionReviewCommentsDrafts(legacyReviewDrafts, scope);
        }
    }

    if (typeof mmkv.getString(workspaceReviewCommentsDraftsKey(scope)) !== 'string') {
        const legacyWorkspaceReviewDrafts = loadWorkspaceReviewCommentsDrafts();
        if (Object.keys(legacyWorkspaceReviewDrafts).length > 0) {
            saveWorkspaceReviewCommentsDrafts(legacyWorkspaceReviewDrafts, scope);
        }
    }

    // The released unscoped action-draft map has only bare Session ids. Preserve it in place:
    // choosing the first activated Home would silently retarget recoverable user intent.

    mmkv.delete(sessionDraftsKey());
    mmkv.delete(sessionReviewCommentsDraftsKey());
    mmkv.delete(workspaceReviewCommentsDraftsKey());
    mmkv.delete(sessionPermissionModesKey());
    mmkv.delete(sessionPermissionModeUpdatedAtsKey());
    mmkv.delete(sessionModelModesKey());
    mmkv.delete(sessionModelModeUpdatedAtsKey());
    mmkv.delete(sessionLastViewedKey());
}
