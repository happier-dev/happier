import type {
    SessionAttentionStanding} from '@happier-dev/protocol/sessions/organization/standings';
import type {
    SessionOrganizationDisplayState as ProtocolSessionOrganizationDisplayState} from '@happier-dev/protocol/sessions';
import type {
    SessionOrganizationOrderEntry} from '@happier-dev/protocol/sessions/organization/ordering';
import type {
    SessionOrganizationPin} from '@happier-dev/protocol/sessions/organization/pins';
import type {
    SessionOrganizationSnapshot,
} from '@happier-dev/protocol/sessions/organization/snapshot';

import {
    buildSessionOrganizationLabelKey,
    buildSessionOrganizationOrderScopeKey,
    buildSessionOrganizationSessionKey,
    buildSessionOrganizationServerKey,
    sessionOrganizationTupleKeyBelongsToServer,
} from '@/sync/domains/session/organization/keys';
import type {
    SessionOrganizationSnapshotApplyOptions,
    SessionOrganizationDisplayState,
    SessionOrganizationFolderAssignmentEntry,
    SessionOrganizationTagAssignmentEntry,
    UiSessionOrganizationFolder,
    UiSessionOrganizationLabel,
    UiSessionOrganizationSnapshot,
    UiSessionOrganizationTag,
    UiSessionOrganizationSessionAppearance,
} from '@/sync/domains/session/organization/types';

import type { StoreGet, StoreSet } from './_shared';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';

export type SessionFolderAssignment = Readonly<{
    sessionId: string;
    folderId: string | null;
}>;

export type SessionOrganizationOptimisticRecord = Readonly<{
    id: string;
    serverId: string;
    createdAt: number;
    before: Partial<Pick<
        SessionOrganizationDomain,
        | 'sessionOrganizationPinsBySessionKey'
        | 'sessionOrganizationAttentionStandingsBySessionKey'
        | 'sessionOrganizationAppearancesBySessionKey'
        | 'sessionOrganizationFoldersByFolderKey'
        | 'sessionOrganizationTagsByTagKey'
        | 'sessionOrganizationLabelsByLabelKey'
        | 'sessionOrganizationOrderEntriesByScopeKey'
        | 'sessionOrganizationTagAssignmentsBySessionKey'
        | 'sessionOrganizationFolderAssignmentsBySessionKey'
    >>;
    after: Partial<Pick<
        SessionOrganizationDomain,
        | 'sessionOrganizationPinsBySessionKey'
        | 'sessionOrganizationAttentionStandingsBySessionKey'
        | 'sessionOrganizationAppearancesBySessionKey'
        | 'sessionOrganizationFoldersByFolderKey'
        | 'sessionOrganizationTagsByTagKey'
        | 'sessionOrganizationLabelsByLabelKey'
        | 'sessionOrganizationOrderEntriesByScopeKey'
        | 'sessionOrganizationTagAssignmentsBySessionKey'
        | 'sessionOrganizationFolderAssignmentsBySessionKey'
    >>;
}>;

/**
 * The record maps a server response can confirm one key of. Confirmation is per key, so a response
 * never republishes a whole map over writes that happened while it was in flight.
 */
export type SessionOrganizationConfirmableMapName =
    | 'sessionOrganizationPinsBySessionKey'
    | 'sessionOrganizationAttentionStandingsBySessionKey'
    | 'sessionOrganizationAppearancesBySessionKey'
    | 'sessionOrganizationFolderAssignmentsBySessionKey'
    | 'sessionOrganizationTagAssignmentsBySessionKey';

export type SessionOrganizationDomain = {
    sessionOrganizationSchemaVersionByServerId: Record<string, number>;
    sessionOrganizationSnapshotVersionByServerId: Record<string, number>;
    /** A complete folder definition snapshot has been admitted for this Account. */
    sessionOrganizationFoldersCompleteByServerId: Record<string, boolean>;
    /** Admitted full-assignment coverage, reset with the owning Account. Not persisted. */
    sessionOrganizationFolderAssignmentsCompleteByServerId: Record<string, boolean>;
    /** Admitted full reminder-time coverage, reset with the owning Account. */
    sessionOrganizationReminderInventoryCompleteByServerId: Record<string, boolean>;
    sessionOrganizationPinsBySessionKey: Record<string, SessionOrganizationPin>;
    sessionOrganizationAttentionStandingsBySessionKey: Record<string, SessionAttentionStanding>;
    sessionOrganizationAppearancesBySessionKey: Record<string, UiSessionOrganizationSessionAppearance>;
    sessionOrganizationSessionAppearancesSupportedByServerId: Record<string, boolean>;
    sessionOrganizationFoldersByFolderKey: Record<string, UiSessionOrganizationFolder>;
    sessionOrganizationFolderAssignmentsBySessionKey: Record<string, SessionOrganizationFolderAssignmentEntry>;
    organizationWorkflowFolderAssignmentsByServerId: Record<string, Record<string, string>>;
    acknowledgeWorkflowFolderAssignment: (serverId: string, entityId: string, folderId: string | null) => void;
    sessionOrganizationTagsByTagKey: Record<string, UiSessionOrganizationTag>;
    sessionOrganizationTagAssignmentsBySessionKey: Record<string, SessionOrganizationTagAssignmentEntry>;
    sessionOrganizationOrderEntriesByScopeKey: Record<string, readonly SessionOrganizationOrderEntry[]>;
    sessionOrganizationLabelsByLabelKey: Record<string, UiSessionOrganizationLabel>;
    sessionOrganizationOptimisticRecords: Record<string, SessionOrganizationOptimisticRecord>;
    applySessionOrganizationSnapshot: (
        serverId: string,
        snapshot: SessionOrganizationSnapshot | UiSessionOrganizationSnapshot,
        options?: SessionOrganizationSnapshotApplyOptions,
    ) => void;
    setSessionPinOptimistic: (serverId: string, sessionId: string, pin: SessionOrganizationPin | null) => string;
    setSessionAttentionStandingOptimistic: (serverId: string, sessionId: string, standing: SessionAttentionStanding | null) => string;
    setSessionAppearanceOptimistic: (serverId: string, sessionId: string, appearance: UiSessionOrganizationSessionAppearance | null) => string;
    setSessionOrganizationFolderAssignmentOptimistic: (serverId: string, sessionId: string, folderId: string | null) => string;
    setSessionTagAssignmentsOptimistic: (serverId: string, sessionId: string, tagIds: readonly string[]) => string;
    upsertSessionOrganizationFolderOptimistic: (serverId: string, folder: UiSessionOrganizationFolder) => string;
    deleteSessionOrganizationFolderOptimistic: (serverId: string, folderId: string) => string;
    upsertSessionOrganizationTagOptimistic: (serverId: string, tag: UiSessionOrganizationTag) => string;
    deleteSessionOrganizationTagOptimistic: (serverId: string, tagId: string) => string;
    upsertSessionOrganizationLabelOptimistic: (serverId: string, label: UiSessionOrganizationLabel) => string;
    deleteSessionOrganizationLabelOptimistic: (serverId: string, labelKind: UiSessionOrganizationLabel['labelKind'], scopeKey: string) => string;
    applySessionOrganizationOrderEntriesOptimistic: (
        serverId: string,
        entries: readonly SessionOrganizationOrderEntry[],
        scope: Pick<SessionOrganizationOrderEntry, 'scopeKind' | 'scopeKey'>,
    ) => string;
    confirmSessionOrganizationFolderDelete: (serverId: string, recordId: string, deletedFolderIds: readonly string[], assignmentTargetFolderId: string | null, assignmentTargetFolderKey?: string | null) => void;
    reconcileSessionOrganizationTagDelete: (serverId: string, tagId: string) => void;
    rollbackSessionOrganizationOptimistic: (recordId: string) => void;
    commitSessionOrganizationOptimistic: (recordId: string) => void;
    confirmSessionOrganizationOptimistic: <K extends SessionOrganizationConfirmableMapName>(
        recordId: string,
        map: K,
        key: string,
        value: SessionOrganizationDomain[K][string] | null,
    ) => void;
    clearSessionOrganizationForServer: (serverId: string) => void;
    applySessionFolderAssignments: (serverId: string, assignments: readonly SessionFolderAssignment[]) => void;
    setSessionFolderAssignmentOptimistic: (serverId: string, sessionId: string, folderId: string | null) => string | null;
    rollbackSessionFolderAssignment: (serverId: string, sessionId: string, previousFolderId: string | null) => void;
    clearSessionFolderAssignmentsForServer: (serverId: string) => void;
};

let optimisticRecordCounter = 0;

function nextOptimisticRecordId(): string {
    optimisticRecordCounter += 1;
    return `session-organization-optimistic-${optimisticRecordCounter}`;
}

function deriveDisplayState(
    display: UiSessionOrganizationFolder['display'],
) {
    if (!display) return { status: 'available', value: null } as const;
    if (display.t === 'plain') {
        return { status: 'available', value: display.v } as const;
    }
    return {
        status: 'locked',
        reason: 'account_key_unavailable',
    } as const;
}

function normalizeDisplayState(
    display: UiSessionOrganizationFolder['display'],
    displayState: SessionOrganizationDisplayState | ProtocolSessionOrganizationDisplayState | undefined,
): SessionOrganizationDisplayState {
    if (!displayState) return deriveDisplayState(display);
    if (displayState.status === 'unavailable') {
        return {
            status: 'locked',
            reason: displayState.reason,
        };
    }
    return displayState;
}

function normalizeDisplayItems<T extends { display: UiSessionOrganizationFolder['display']; displayState?: SessionOrganizationDisplayState | ProtocolSessionOrganizationDisplayState }>(
    items: readonly T[],
): Array<Omit<T, 'displayState'> & { displayState: SessionOrganizationDisplayState }> {
    let copied: Array<Omit<T, 'displayState'> & { displayState: SessionOrganizationDisplayState }> | null = null;
    for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const normalized = normalizeDisplayState(item.display, item.displayState);
        if (normalized !== item.displayState) {
            if (copied === null) copied = items.slice(0, i) as unknown as Array<Omit<T, 'displayState'> & { displayState: SessionOrganizationDisplayState }>;
            copied.push({ ...item, displayState: normalized });
        } else if (copied !== null) {
            copied.push(item as unknown as Omit<T, 'displayState'> & { displayState: SessionOrganizationDisplayState });
        }
    }
    return copied ?? (items as unknown as Array<Omit<T, 'displayState'> & { displayState: SessionOrganizationDisplayState }>);
}

function normalizeUiSessionOrganizationSnapshot(
    snapshot: SessionOrganizationSnapshot | UiSessionOrganizationSnapshot,
): UiSessionOrganizationSnapshot {
    const { sessionAppearances, ...rest } = snapshot;
    return {
        ...rest,
        folders: normalizeDisplayItems<SessionOrganizationSnapshot['folders'][number] | UiSessionOrganizationFolder>(snapshot.folders) as UiSessionOrganizationFolder[],
        tags: normalizeDisplayItems<SessionOrganizationSnapshot['tags'][number] | UiSessionOrganizationTag>(snapshot.tags) as UiSessionOrganizationTag[],
        labels: normalizeDisplayItems<SessionOrganizationSnapshot['labels'][number] | UiSessionOrganizationLabel>(snapshot.labels) as UiSessionOrganizationLabel[],
        ...(sessionAppearances === undefined ? {} : {
            sessionAppearances: normalizeDisplayItems<NonNullable<SessionOrganizationSnapshot['sessionAppearances']>[number] | UiSessionOrganizationSessionAppearance>(sessionAppearances) as UiSessionOrganizationSessionAppearance[],
        }),
    };
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

function entriesEqual<T>(a: readonly T[] | undefined, b: readonly T[]): boolean {
    if (!a || a.length !== b.length) return false;
    return a.every((entry, index) => sameStrictJsonValue(entry, b[index]));
}

function finalizeReplacedRecord<T>(
    current: Record<string, T>,
    next: Record<string, T>,
): Record<string, T> {
    const changedKeys: string[] = [];
    for (const key in next) {
        if (!hasOwn(next as Record<string, unknown>, key)) continue;
        if (!hasOwn(current as Record<string, unknown>, key) || current[key] !== next[key]) {
            changedKeys.push(key);
        }
    }
    for (const key in current) {
        if (!hasOwn(current as Record<string, unknown>, key)) continue;
        if (!hasOwn(next as Record<string, unknown>, key)) {
            changedKeys.push(key);
        }
    }
    if (changedKeys.length === 0) return current;
    return markChangedStorageKeys(next, current, changedKeys);
}

function replaceLabelsForServer(
    current: Record<string, UiSessionOrganizationLabel>,
    serverId: string,
    labels: readonly UiSessionOrganizationLabel[],
): Record<string, UiSessionOrganizationLabel> {
    const incomingByKey = new Map<string, UiSessionOrganizationLabel>();
    for (let i = 0; i < labels.length; i += 1) {
        const label = labels[i]!;
        const key = buildSessionOrganizationLabelKey({ serverId, labelKind: label.labelKind, scopeKey: label.scopeKey });
        incomingByKey.set(key, label);
    }
    let next: Record<string, UiSessionOrganizationLabel> | null = null;
    const changedKeys: string[] = [];
    for (const [key, label] of incomingByKey) {
        if (hasOwn(current as Record<string, unknown>, key) && sameStrictJsonValue(current[key], label)) continue;
        next ??= { ...current };
        next[key] = label;
        changedKeys.push(key);
    }
    const currentKeys = Object.keys(current);
    for (let i = 0; i < currentKeys.length; i += 1) {
        const key = currentKeys[i]!;
        if (incomingByKey.has(key)) continue;
        if (sessionOrganizationTupleKeyBelongsToServer(key, serverId)) {
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function replaceEntityRecord<T>(
    current: Record<string, T>,
    serverId: string,
    entries: Iterable<readonly [string, T]>,
    readId: (value: T) => string,
): Record<string, T> {
    const incomingByKey = new Map<string, T>();
    for (const [id, value] of entries) {
        incomingByKey.set(buildSessionOrganizationServerKey(serverId, id), value);
    }
    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    for (const [key, value] of incomingByKey) {
        if (hasOwn(current as Record<string, unknown>, key) && sameStrictJsonValue(current[key], value)) continue;
        next ??= { ...current };
        next[key] = value;
        changedKeys.push(key);
    }
    const currentKeys = Object.keys(current);
    for (let i = 0; i < currentKeys.length; i += 1) {
        const key = currentKeys[i]!;
        if (incomingByKey.has(key)) continue;
        if (key === buildSessionOrganizationServerKey(serverId, readId(current[key]!))) {
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function replaceSessionRecord<T>(
    current: Record<string, T>,
    serverId: string,
    entries: Iterable<readonly [string, T]>,
    readSessionId: (value: T) => string,
): Record<string, T> {
    const incomingByKey = new Map<string, T>();
    for (const [sessionId, value] of entries) {
        incomingByKey.set(buildSessionOrganizationSessionKey(serverId, sessionId), value);
    }
    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    for (const [key, value] of incomingByKey) {
        if (hasOwn(current as Record<string, unknown>, key) && sameStrictJsonValue(current[key], value)) continue;
        next ??= { ...current };
        next[key] = value;
        changedKeys.push(key);
    }
    const currentKeys = Object.keys(current);
    for (let i = 0; i < currentKeys.length; i += 1) {
        const key = currentKeys[i]!;
        if (incomingByKey.has(key)) continue;
        if (key === buildSessionOrganizationSessionKey(serverId, readSessionId(current[key]!))) {
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function normalizeRequestedRecordIds(ids: readonly string[] | undefined): Set<string> {
    const set = new Set<string>();
    if (!ids) return set;
    for (let i = 0; i < ids.length; i += 1) {
        const trimmed = String(ids[i] ?? '').trim();
        if (trimmed) set.add(trimmed);
    }
    return set;
}

function replaceRequestedServerRecord<T>(
    current: Record<string, T>,
    serverId: string,
    requestedIds: readonly string[] | undefined,
    entries: Iterable<readonly [string, T]>,
    readId: (value: T) => string,
): Record<string, T> {
    const requestedIdsSet = normalizeRequestedRecordIds(requestedIds);
    if (requestedIdsSet.size === 0) {
        return replaceEntityRecord(current, serverId, entries, readId);
    }

    const incomingByKey = new Map<string, T>();
    for (const [id, value] of entries) {
        if (!requestedIdsSet.has(String(id ?? '').trim())) continue;
        incomingByKey.set(buildSessionOrganizationServerKey(serverId, id), value);
    }

    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    for (const id of requestedIdsSet) {
        const key = buildSessionOrganizationServerKey(serverId, id);
        if (incomingByKey.has(key)) {
            const value = incomingByKey.get(key)!;
            if (hasOwn(current as Record<string, unknown>, key) && sameStrictJsonValue(current[key], value)) continue;
            next ??= { ...current };
            next[key] = value;
            changedKeys.push(key);
        } else if (hasOwn(current as Record<string, unknown>, key)) {
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        }
    }
    for (const [key, value] of incomingByKey) {
        if (hasOwn(current as Record<string, unknown>, key) && sameStrictJsonValue(current[key], value)) continue;
        if (next && hasOwn(next as Record<string, unknown>, key) && next[key] === value) continue;
        next ??= { ...current };
        next[key] = value;
        changedKeys.push(key);
    }

    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function mergeRecordEntries<T>(
    current: Record<string, T>,
    entries: Iterable<readonly [string, T]>,
): Record<string, T> {
    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    for (const [key, value] of entries) {
        if (sameStrictJsonValue(current[key], value)) continue;
        next ??= { ...current };
        next[key] = value;
        changedKeys.push(key);
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function removeServerRecordEntries<T>(current: Record<string, T>, serverId: string): Record<string, T> {
    const removedKeys: string[] = [];
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(current)) {
        if (sessionOrganizationTupleKeyBelongsToServer(key, serverId)) {
            removedKeys.push(key);
            continue;
        }
        next[key] = value;
    }
    return removedKeys.length > 0 ? markChangedStorageKeys(next, current, removedKeys) : current;
}

function removeSessionRecordEntries<T>(
    current: Record<string, T>,
    serverId: string,
    readSessionId: (value: T) => string,
): Record<string, T> {
    const removedKeys: string[] = [];
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(current)) {
        if (key === buildSessionOrganizationSessionKey(serverId, readSessionId(value))) {
            removedKeys.push(key);
            continue;
        }
        next[key] = value;
    }
    return removedKeys.length > 0 ? markChangedStorageKeys(next, current, removedKeys) : current;
}

function removeEntityRecordEntries<T>(
    current: Record<string, T>,
    serverId: string,
    readId: (value: T) => string,
): Record<string, T> {
    const removedKeys: string[] = [];
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(current)) {
        if (key === buildSessionOrganizationServerKey(serverId, readId(value))) {
            removedKeys.push(key);
            continue;
        }
        next[key] = value;
    }
    return removedKeys.length > 0 ? markChangedStorageKeys(next, current, removedKeys) : current;
}

function removeRecordKeys<T>(current: Record<string, T>, keys: readonly string[]): Record<string, T> {
    let next: Record<string, T> | null = null;
    const removedKeys: string[] = [];
    for (const key of keys) {
        if (!hasOwn(current, key)) continue;
        next ??= { ...current };
        delete next[key];
        removedKeys.push(key);
    }
    return next ? markChangedStorageKeys(next, current, removedKeys) : current;
}

function setRecordValue<T>(current: Record<string, T>, key: string, value: T | undefined): Record<string, T> {
    if (value === undefined) {
        if (!hasOwn(current, key)) return current;
        const next = { ...current };
        delete next[key];
        return markChangedStorageKeys(next, current, [key]);
    }
    if (sameStrictJsonValue(current[key], value)) return current;
    return markChangedStorageKeys({ ...current, [key]: value }, current, [key]);
}

function replaceRequestedAssignments(
    current: Record<string, SessionOrganizationFolderAssignmentEntry>,
    serverId: string,
    requestedSessionIds: readonly string[] | undefined,
    requestedFolderIds: readonly string[] | undefined,
    assignments: readonly SessionFolderAssignment[],
    replaceAll: boolean | undefined,
): Record<string, SessionOrganizationFolderAssignmentEntry> {
    if (replaceAll) {
        // A full snapshot lists ASSIGNMENTS, not sessions: a session with no folder simply has
        // no row server-side. Pruning this server's other known keys would erase the negative
        // cache `filterMissingAssignmentSessionIds` reads, so every full snapshot would re-arm
        // an O(sessions) single-id refetch. Re-value the known keys instead of dropping them.
        const incomingByKey = new Map<string, SessionOrganizationFolderAssignmentEntry>();
        for (let i = 0; i < assignments.length; i += 1) {
            const assignment = assignments[i]!;
            incomingByKey.set(buildSessionOrganizationSessionKey(serverId, assignment.sessionId), assignment);
        }
        let next: Record<string, SessionOrganizationFolderAssignmentEntry> | null = null;
        const changedKeys: string[] = [];
        for (const [key, assignment] of incomingByKey) {
            const existing = current[key];
            if (existing && existing.sessionId === assignment.sessionId && existing.folderId === assignment.folderId) continue;
            next ??= { ...current };
            next[key] = assignment;
            changedKeys.push(key);
        }
        for (const key in current) {
            if (!hasOwn(current as Record<string, unknown>, key)) continue;
            if (incomingByKey.has(key)) continue;
            const assignment = current[key]!;
            if (assignment.folderId !== null && key === buildSessionOrganizationSessionKey(serverId, assignment.sessionId)) {
                next ??= { ...current };
                next[key] = { sessionId: assignment.sessionId, folderId: null };
                changedKeys.push(key);
            }
        }
        return next ? markChangedStorageKeys(next, current, changedKeys) : current;
    }
    const entries = new Map<string, SessionOrganizationFolderAssignmentEntry>();
    for (const sessionId of requestedSessionIds ?? []) {
        entries.set(buildSessionOrganizationSessionKey(serverId, sessionId), { sessionId, folderId: null });
    }
    for (const assignment of assignments) {
        entries.set(buildSessionOrganizationSessionKey(serverId, assignment.sessionId), assignment);
    }
    const requestedFolders = new Set(
        (requestedFolderIds ?? [])
            .map((folderId) => String(folderId ?? '').trim())
            .filter(Boolean),
    );
    if (requestedFolders.size > 0) {
        const returnedKeys = new Set(assignments.map((assignment) => buildSessionOrganizationSessionKey(serverId, assignment.sessionId)));
        for (const [key, assignment] of Object.entries(current)) {
            if (key !== buildSessionOrganizationSessionKey(serverId, assignment.sessionId)
                || !assignment.folderId
                || !requestedFolders.has(assignment.folderId)
                || returnedKeys.has(key)
                || entries.has(key)) continue;
            entries.set(key, { sessionId: assignment.sessionId, folderId: null });
        }
    }
    return mergeRecordEntries(current, entries.entries());
}

function replaceRequestedTagAssignments(
    current: Record<string, SessionOrganizationTagAssignmentEntry>,
    serverId: string,
    requestedSessionIds: readonly string[] | undefined,
    requestedTagIds: readonly string[] | undefined,
    assignments: readonly { sessionId: string; tagIds: readonly string[] }[],
    replaceAll: boolean | undefined,
): Record<string, SessionOrganizationTagAssignmentEntry> {
    if (replaceAll) {
        return replaceSessionRecord(
            current,
            serverId,
            assignments.map((assignment) => [assignment.sessionId, assignment] as const),
            (assignment) => assignment.sessionId,
        );
    }
    const entries = new Map<string, SessionOrganizationTagAssignmentEntry>();
    for (const sessionId of requestedSessionIds ?? []) {
        entries.set(buildSessionOrganizationSessionKey(serverId, sessionId), { sessionId, tagIds: [] });
    }
    const requestedTags = new Set(
        (requestedTagIds ?? [])
            .map((tagId) => String(tagId ?? '').trim())
            .filter(Boolean),
    );
    for (const assignment of assignments) {
        const key = buildSessionOrganizationSessionKey(serverId, assignment.sessionId);
        if (entries.has(key) || requestedTags.size === 0) {
            entries.set(key, assignment);
            continue;
        }
        // A tag-only hit contains only memberships in the requested tag set.
        // Preserve the order of existing memberships that still hold.
        const returnedTags = new Set(assignment.tagIds);
        const retainedTags = (current[key]?.tagIds ?? []).filter(tagId =>
            !requestedTags.has(tagId) || returnedTags.delete(tagId));
        entries.set(key, { sessionId: assignment.sessionId, tagIds: [...retainedTags, ...returnedTags] });
    }
    if (requestedTags.size > 0) {
        for (const [key, assignment] of Object.entries(current)) {
            if (key !== buildSessionOrganizationSessionKey(serverId, assignment.sessionId)
                || entries.has(key)) continue;
            const filtered = assignment.tagIds.filter((tagId) => !requestedTags.has(tagId));
            if (filtered.length !== assignment.tagIds.length) {
                entries.set(key, { sessionId: assignment.sessionId, tagIds: filtered });
            }
        }
    }
    return mergeRecordEntries(current, entries.entries());
}

function replaceOrderEntries(
    current: Record<string, readonly SessionOrganizationOrderEntry[]>,
    serverId: string,
    entries: readonly SessionOrganizationOrderEntry[],
    options?: SessionOrganizationSnapshotApplyOptions,
): Record<string, readonly SessionOrganizationOrderEntry[]> {
    const grouped = new Map<string, SessionOrganizationOrderEntry[]>();
    for (const entry of entries) {
        const key = buildSessionOrganizationOrderScopeKey({ serverId, scopeKind: entry.scopeKind, scopeKey: entry.scopeKey });
        const group = grouped.get(key) ?? [];
        group.push(entry);
        grouped.set(key, group);
    }
    if (options?.orderScopes && options.orderScopes.length > 0) {
        let next: Record<string, readonly SessionOrganizationOrderEntry[]> | null = null;
        const changedKeys: string[] = [];
        for (const scope of options.orderScopes) {
            const key = buildSessionOrganizationOrderScopeKey({ serverId, scopeKind: scope.scopeKind, scopeKey: scope.scopeKey });
            const value = grouped.get(key) ?? [];
            if (!entriesEqual((next ?? current)[key], value)) {
                next ??= { ...current };
                next[key] = value;
                changedKeys.push(key);
            }
        }
        return next ? markChangedStorageKeys(next, current, changedKeys) : current;
    }
    let next: Record<string, readonly SessionOrganizationOrderEntry[]> | null = null;
    const changedKeys: string[] = [];
    for (const [key, value] of grouped) {
        if (entriesEqual(current[key], value)) continue;
        next ??= { ...current };
        next[key] = value;
        changedKeys.push(key);
    }
    const currentKeys = Object.keys(current);
    for (let i = 0; i < currentKeys.length; i += 1) {
        const key = currentKeys[i]!;
        if (grouped.has(key)) continue;
        if (sessionOrganizationTupleKeyBelongsToServer(key, serverId)) {
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function createOptimisticRecord(params: Readonly<{
    serverId: string;
    before: SessionOrganizationOptimisticRecord['before'];
    after?: SessionOrganizationOptimisticRecord['after'];
}>): SessionOrganizationOptimisticRecord {
    return {
        id: nextOptimisticRecordId(),
        serverId: params.serverId,
        createdAt: Date.now(),
        before: params.before,
        after: params.after ?? {},
    };
}

function addOptimisticRecord<S extends SessionOrganizationDomain>(
    state: S,
    record: SessionOrganizationOptimisticRecord,
): Pick<S, 'sessionOrganizationOptimisticRecords'> {
    return {
        sessionOrganizationOptimisticRecords: {
            ...state.sessionOrganizationOptimisticRecords,
            [record.id]: record,
        },
    } as Pick<S, 'sessionOrganizationOptimisticRecords'>;
}

function readOptimisticRecordSequence(record: SessionOrganizationOptimisticRecord): number {
    const sequence = Number(record.id.split('-').at(-1));
    return Number.isFinite(sequence) ? sequence : 0;
}

function sortOptimisticRecords(records: Iterable<SessionOrganizationOptimisticRecord>): SessionOrganizationOptimisticRecord[] {
    return Array.from(records).sort((left, right) => (
        left.createdAt - right.createdAt
        || readOptimisticRecordSequence(left) - readOptimisticRecordSequence(right)
        || left.id.localeCompare(right.id)
    ));
}

function applyRecordDelta<T>(
    current: Record<string, T>,
    before: Record<string, T> | undefined,
    after: Record<string, T> | undefined,
): Record<string, T> {
    if (!before || !after) return current;
    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const hasAfter = hasOwn(after as Record<string, unknown>, key);
        const afterValue = after[key];
        if (hasAfter && sameStrictJsonValue(before[key], afterValue)) continue;
        const target = next ?? current;
        if (!hasAfter) {
            if (!hasOwn(target as Record<string, unknown>, key)) continue;
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        } else if (!sameStrictJsonValue(target[key], afterValue)) {
            next ??= { ...current };
            next[key] = afterValue;
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

/**
 * Undo one record's own keys, and only while it still owns them. A key a later write already
 * replaced — a newer optimistic change, or a confirmed server response — belongs to that write,
 * not to the failure being rolled back, so reverting it would erase newer local truth.
 */
function undoRecordDelta<T>(
    current: Record<string, T>,
    before: Record<string, T> | undefined,
    after: Record<string, T> | undefined,
): Record<string, T> {
    if (!before || !after) return current;
    let next: Record<string, T> | null = null;
    const changedKeys: string[] = [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const hasAfter = hasOwn(after as Record<string, unknown>, key);
        const ownedValue = hasAfter ? after[key] : undefined;
        const target = next ?? current;
        if (!sameStrictJsonValue(target[key], ownedValue)) continue;
        const hasBefore = hasOwn(before as Record<string, unknown>, key);
        if (hasBefore && sameStrictJsonValue(before[key], ownedValue)) continue;
        if (!hasBefore) {
            if (!hasOwn(target as Record<string, unknown>, key)) continue;
            next ??= { ...current };
            delete next[key];
            changedKeys.push(key);
        } else if (!sameStrictJsonValue(target[key], before[key])) {
            next ??= { ...current };
            next[key] = before[key];
            changedKeys.push(key);
        }
    }
    return next ? markChangedStorageKeys(next, current, changedKeys) : current;
}

function rebaseRemainingOptimisticRecords<S extends SessionOrganizationDomain>(
    state: S,
    rolledBackRecord: SessionOrganizationOptimisticRecord,
    remainingRecords: Record<string, SessionOrganizationOptimisticRecord>,
): Partial<S> {
    // Undo only the keys this record actually changed. Restoring its whole `before` map would
    // also erase every write that committed after it — a failed mutation on one Session would
    // roll back an unrelated Session's confirmed pin, folder, tag, order or reminder.
    const pins = undoRecordDelta(
        state.sessionOrganizationPinsBySessionKey,
        rolledBackRecord.before.sessionOrganizationPinsBySessionKey,
        rolledBackRecord.after.sessionOrganizationPinsBySessionKey,
    );
    const attentionStandings = undoRecordDelta(
        state.sessionOrganizationAttentionStandingsBySessionKey,
        rolledBackRecord.before.sessionOrganizationAttentionStandingsBySessionKey,
        rolledBackRecord.after.sessionOrganizationAttentionStandingsBySessionKey,
    );
    const appearances = undoRecordDelta(
        state.sessionOrganizationAppearancesBySessionKey,
        rolledBackRecord.before.sessionOrganizationAppearancesBySessionKey,
        rolledBackRecord.after.sessionOrganizationAppearancesBySessionKey,
    );
    const folders = undoRecordDelta(
        state.sessionOrganizationFoldersByFolderKey,
        rolledBackRecord.before.sessionOrganizationFoldersByFolderKey,
        rolledBackRecord.after.sessionOrganizationFoldersByFolderKey,
    );
    const tags = undoRecordDelta(
        state.sessionOrganizationTagsByTagKey,
        rolledBackRecord.before.sessionOrganizationTagsByTagKey,
        rolledBackRecord.after.sessionOrganizationTagsByTagKey,
    );
    const labels = undoRecordDelta(
        state.sessionOrganizationLabelsByLabelKey,
        rolledBackRecord.before.sessionOrganizationLabelsByLabelKey,
        rolledBackRecord.after.sessionOrganizationLabelsByLabelKey,
    );
    const orderEntries = undoRecordDelta(
        state.sessionOrganizationOrderEntriesByScopeKey,
        rolledBackRecord.before.sessionOrganizationOrderEntriesByScopeKey,
        rolledBackRecord.after.sessionOrganizationOrderEntriesByScopeKey,
    );
    const tagAssignments = undoRecordDelta(
        state.sessionOrganizationTagAssignmentsBySessionKey,
        rolledBackRecord.before.sessionOrganizationTagAssignmentsBySessionKey,
        rolledBackRecord.after.sessionOrganizationTagAssignmentsBySessionKey,
    );
    const organizationFolderAssignments = undoRecordDelta(
        state.sessionOrganizationFolderAssignmentsBySessionKey,
        rolledBackRecord.before.sessionOrganizationFolderAssignmentsBySessionKey,
        rolledBackRecord.after.sessionOrganizationFolderAssignmentsBySessionKey,
    );

    // Later writes already own their visible values. Replaying them here could overwrite a
    // still newer confirmed value. Only remove the failed write from their rollback baselines,
    // otherwise a later failure would resurrect this failed write.
    const records = { ...remainingRecords };
    for (const record of Object.values(records)) {
        if (readOptimisticRecordSequence(record) <= readOptimisticRecordSequence(rolledBackRecord)) continue;
        const before = { ...record.before };
        const after = { ...record.after };
        const rebaseMap = <K extends keyof SessionOrganizationOptimisticRecord['before']>(key: K) => {
            const originalBefore = record.before[key];
            const originalAfter = record.after[key];
            if (!originalBefore || !originalAfter) return;
            const rebasedBefore = undoRecordDelta<unknown>(originalBefore, rolledBackRecord.before[key], rolledBackRecord.after[key]);
            // Both maps retain the same K's values; the generic delta functions change keys only.
            before[key] = rebasedBefore as SessionOrganizationOptimisticRecord['before'][K];
            after[key] = applyRecordDelta<unknown>(rebasedBefore, originalBefore, originalAfter) as SessionOrganizationOptimisticRecord['after'][K];
        };
        rebaseMap('sessionOrganizationPinsBySessionKey');
        rebaseMap('sessionOrganizationAttentionStandingsBySessionKey');
        rebaseMap('sessionOrganizationAppearancesBySessionKey');
        rebaseMap('sessionOrganizationFoldersByFolderKey');
        rebaseMap('sessionOrganizationTagsByTagKey');
        rebaseMap('sessionOrganizationLabelsByLabelKey');
        rebaseMap('sessionOrganizationOrderEntriesByScopeKey');
        rebaseMap('sessionOrganizationTagAssignmentsBySessionKey');
        rebaseMap('sessionOrganizationFolderAssignmentsBySessionKey');
        records[record.id] = { ...record, before, after };
    }

    return {
        sessionOrganizationPinsBySessionKey: pins,
        sessionOrganizationAttentionStandingsBySessionKey: attentionStandings,
        sessionOrganizationAppearancesBySessionKey: appearances,
        sessionOrganizationFoldersByFolderKey: folders,
        sessionOrganizationTagsByTagKey: tags,
        sessionOrganizationLabelsByLabelKey: labels,
        sessionOrganizationOrderEntriesByScopeKey: orderEntries,
        sessionOrganizationTagAssignmentsBySessionKey: tagAssignments,
        sessionOrganizationFolderAssignmentsBySessionKey: organizationFolderAssignments,
        sessionOrganizationOptimisticRecords: records,
    } as Partial<S>;
}

function reconcileFolderAssignmentRead(
    state: SessionOrganizationDomain,
    serverId: string,
    read: (current: Record<string, SessionOrganizationFolderAssignmentEntry>) => Record<string, SessionOrganizationFolderAssignmentEntry>,
) {
    const map = 'sessionOrganizationFolderAssignmentsBySessionKey';
    const current = state[map];
    let optimisticRecords = state.sessionOrganizationOptimisticRecords;
    const pending = new Map<string, {
        oldest: SessionOrganizationOptimisticRecord;
        baseline: SessionOrganizationFolderAssignmentEntry | undefined;
    }>();
    // Records are inserted in write order. Follow each chain back from the visible assignment.
    // A reply already superseded by a newer confirmed value no longer owns the visible row.
    for (const record of Object.values(optimisticRecords).reverse()) {
        const optimistic = record.after[map];
        if (record.serverId !== serverId || !optimistic) continue;
        for (const [key, assignment] of Object.entries(optimistic)) {
            const later = pending.get(key);
            if (!sameStrictJsonValue(later ? later.baseline : current[key], assignment)) continue;
            pending.set(key, { oldest: record, baseline: record.before[map]?.[key] });
        }
    }
    if (!pending.size) return { folderAssignments: read(current), optimisticRecords };

    const baseline = { ...current };
    for (const [key, { baseline: assignment }] of pending) {
        if (assignment) baseline[key] = assignment;
        else delete baseline[key];
    }
    // Scoped reads determine which assignments to clear from the confirmed folders.
    const refreshed = read(baseline);
    if (refreshed === baseline) return { folderAssignments: current, optimisticRecords };

    const visible = { ...refreshed };
    for (const [key, { oldest, baseline: previous }] of pending) {
        visible[key] = current[key]!;
        if (sameStrictJsonValue(previous, refreshed[key])) continue;
        if (optimisticRecords === state.sessionOrganizationOptimisticRecords) optimisticRecords = { ...optimisticRecords };
        optimisticRecords[oldest.id] = {
            ...oldest,
            before: { ...oldest.before, [map]: setRecordValue(oldest.before[map] ?? {}, key, refreshed[key]) },
        };
    }
    return { folderAssignments: finalizeReplacedRecord(current, visible), optimisticRecords };
}

export function createSessionOrganizationDomain<S extends SessionOrganizationDomain>({
    set,
    get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): SessionOrganizationDomain {
    const applyFolderAssignments = (serverId: string, assignments: readonly SessionFolderAssignment[]) => {
        set((state) => {
            const { folderAssignments, optimisticRecords } = reconcileFolderAssignmentRead(state, serverId, current =>
                mergeRecordEntries(current, assignments.map(assignment => [
                    buildSessionOrganizationSessionKey(serverId, assignment.sessionId), assignment,
                ] as const)),
            );
            if (folderAssignments === state.sessionOrganizationFolderAssignmentsBySessionKey
                && optimisticRecords === state.sessionOrganizationOptimisticRecords) return state;
            return {
                sessionOrganizationFolderAssignmentsBySessionKey: folderAssignments,
                sessionOrganizationOptimisticRecords: optimisticRecords,
            } as Partial<S>;
        });
    };

    return {
        sessionOrganizationSnapshotVersionByServerId: {},
        sessionOrganizationFoldersCompleteByServerId: {},
        sessionOrganizationFolderAssignmentsCompleteByServerId: {},
        sessionOrganizationReminderInventoryCompleteByServerId: {},
        sessionOrganizationSchemaVersionByServerId: {},
        sessionOrganizationPinsBySessionKey: {},
        sessionOrganizationAttentionStandingsBySessionKey: {},
        sessionOrganizationAppearancesBySessionKey: {},
        sessionOrganizationSessionAppearancesSupportedByServerId: {},
        sessionOrganizationFoldersByFolderKey: {},
        sessionOrganizationFolderAssignmentsBySessionKey: {},
        organizationWorkflowFolderAssignmentsByServerId: {},
        acknowledgeWorkflowFolderAssignment: (serverId, entityId, folderId) => {
            set(state => {
                const current = state.organizationWorkflowFolderAssignmentsByServerId[serverId];
                if (current === undefined) return state;
                const next = setRecordValue(current, entityId, folderId ?? undefined);
                return next === current ? state : {
                    organizationWorkflowFolderAssignmentsByServerId: markChangedStorageKeys(
                        { ...state.organizationWorkflowFolderAssignmentsByServerId, [serverId]: next },
                        state.organizationWorkflowFolderAssignmentsByServerId,
                        [serverId],
                    ),
                } as Partial<S>;
            });
        },
        sessionOrganizationTagsByTagKey: {},
        sessionOrganizationTagAssignmentsBySessionKey: {},
        sessionOrganizationOrderEntriesByScopeKey: {},
        sessionOrganizationLabelsByLabelKey: {},
        sessionOrganizationOptimisticRecords: {},
        applySessionOrganizationSnapshot: (serverId, snapshot, options) => {
            const uiSnapshot =
                normalizeUiSessionOrganizationSnapshot(snapshot);
            set((state) => {
                const currentVersion = state.sessionOrganizationSnapshotVersionByServerId[serverId];
                const olderThanSessionSnapshot = typeof currentVersion === 'number' && uiSnapshot.version < currentVersion;
                if (options?.entityKind === 'workflow') {
                    if (uiSnapshot.entityFolderAssignments === undefined) return state;
                    const incoming = Object.fromEntries(uiSnapshot.entityFolderAssignments.map(entry => [entry.entityId, entry.folderId]));
                    const previous = state.organizationWorkflowFolderAssignmentsByServerId[serverId];
                    const assignments = options.includeAllFolderAssignments
                        ? setRecordValue(state.organizationWorkflowFolderAssignmentsByServerId, serverId, incoming)
                        : previous !== undefined && options.assignmentEntityIds
                            ? setRecordValue(state.organizationWorkflowFolderAssignmentsByServerId, serverId,
                                { ...removeRecordKeys(previous, options.assignmentEntityIds), ...incoming })
                            : state.organizationWorkflowFolderAssignmentsByServerId;
                    const folders = options.includeFolders === false || olderThanSessionSnapshot ? state.sessionOrganizationFoldersByFolderKey
                        : replaceRequestedServerRecord(state.sessionOrganizationFoldersByFolderKey, serverId,
                            options.folderIds, uiSnapshot.folders.map(folder => [folder.folderId, folder] as const),
                            folder => folder.folderId);
                    if (assignments === state.organizationWorkflowFolderAssignmentsByServerId
                        && folders === state.sessionOrganizationFoldersByFolderKey) return state;
                    return { organizationWorkflowFolderAssignmentsByServerId: assignments,
                        sessionOrganizationFoldersByFolderKey: folders } as Partial<S>;
                }
                if (olderThanSessionSnapshot) return state;
                const pins = replaceSessionRecord(
                    state.sessionOrganizationPinsBySessionKey,
                    serverId,
                    uiSnapshot.pins.map((pin) => [pin.sessionId, pin] as const),
                    (pin) => pin.sessionId,
                );
                // Standings only ride along when the request asked for them, so an absent
                // array means "not fetched" and must not clear what the store already knows.
                const attentionStandings = uiSnapshot.attentionStandings === undefined
                    ? state.sessionOrganizationAttentionStandingsBySessionKey
                    : replaceSessionRecord(
                        state.sessionOrganizationAttentionStandingsBySessionKey,
                        serverId,
                        uiSnapshot.attentionStandings.map((entry) => [entry.sessionId, entry] as const),
                        (entry) => entry.sessionId,
                    );
                const appearances = uiSnapshot.sessionAppearances === undefined
                    ? state.sessionOrganizationAppearancesBySessionKey
                    : replaceSessionRecord(
                        state.sessionOrganizationAppearancesBySessionKey,
                        serverId,
                        uiSnapshot.sessionAppearances.map((entry) => [entry.sessionId, entry] as const),
                        (entry) => entry.sessionId,
                    );
                const appearanceSupport = options?.includeSessionAppearances === true
                    ? setRecordValue(state.sessionOrganizationSessionAppearancesSupportedByServerId, serverId, uiSnapshot.sessionAppearances !== undefined)
                    : state.sessionOrganizationSessionAppearancesSupportedByServerId;
                const folders = options?.includeFolders === false
                    ? state.sessionOrganizationFoldersByFolderKey
                    : replaceRequestedServerRecord(
                        state.sessionOrganizationFoldersByFolderKey,
                        serverId,
                        options?.folderIds,
                        uiSnapshot.folders.map((folder) => [folder.folderId, folder] as const),
                        (folder) => folder.folderId,
                    );
                const { folderAssignments, optimisticRecords } = reconcileFolderAssignmentRead(state, serverId, current =>
                    replaceRequestedAssignments(current, serverId, options?.assignmentSessionIds, options?.folderIds,
                        uiSnapshot.folderAssignments, options?.includeAllFolderAssignments),
                );
                const tags = options?.includeTags === false
                    ? state.sessionOrganizationTagsByTagKey
                    : replaceRequestedServerRecord(
                        state.sessionOrganizationTagsByTagKey,
                        serverId,
                        options?.tagIds,
                        uiSnapshot.tags.map((tag) => [tag.tagId, tag] as const),
                        (tag) => tag.tagId,
                    );
                const tagAssignments = replaceRequestedTagAssignments(
                    state.sessionOrganizationTagAssignmentsBySessionKey,
                    serverId,
                    options?.assignmentSessionIds,
                    options?.tagIds,
                    uiSnapshot.tagAssignments,
                    options?.includeAllTagAssignments,
                );
                const labels = options?.includeLabels === false
                    ? state.sessionOrganizationLabelsByLabelKey
                    : replaceLabelsForServer(
                        state.sessionOrganizationLabelsByLabelKey,
                        serverId,
                        uiSnapshot.labels,
                    );
                const orderEntries = replaceOrderEntries(
                    state.sessionOrganizationOrderEntriesByScopeKey,
                    serverId,
                    uiSnapshot.orderEntries,
                    options,
                );
                const schemaVersions = setRecordValue(state.sessionOrganizationSchemaVersionByServerId, serverId, uiSnapshot.schemaVersion);
                const snapshotVersions = setRecordValue(state.sessionOrganizationSnapshotVersionByServerId, serverId, uiSnapshot.version);
                const folderCoverage = options?.includeFolders !== false && !options?.folderIds?.length
                    ? setRecordValue(state.sessionOrganizationFoldersCompleteByServerId, serverId, true)
                    : state.sessionOrganizationFoldersCompleteByServerId;
                const assignmentCoverage = options?.includeAllFolderAssignments === true
                    ? setRecordValue(state.sessionOrganizationFolderAssignmentsCompleteByServerId, serverId, true)
                    : state.sessionOrganizationFolderAssignmentsCompleteByServerId;
                const reminderCoverage = uiSnapshot.attentionStandings === undefined
                    ? state.sessionOrganizationReminderInventoryCompleteByServerId
                    : setRecordValue(state.sessionOrganizationReminderInventoryCompleteByServerId, serverId,
                        options?.includeAttentionReminderTimes === true);
                if (schemaVersions === state.sessionOrganizationSchemaVersionByServerId
                    && snapshotVersions === state.sessionOrganizationSnapshotVersionByServerId
                    && folderCoverage === state.sessionOrganizationFoldersCompleteByServerId
                    && assignmentCoverage === state.sessionOrganizationFolderAssignmentsCompleteByServerId
                    && reminderCoverage === state.sessionOrganizationReminderInventoryCompleteByServerId
                    && pins === state.sessionOrganizationPinsBySessionKey
                    && attentionStandings === state.sessionOrganizationAttentionStandingsBySessionKey
                    && appearances === state.sessionOrganizationAppearancesBySessionKey
                    && appearanceSupport === state.sessionOrganizationSessionAppearancesSupportedByServerId
                    && folders === state.sessionOrganizationFoldersByFolderKey
                    && folderAssignments === state.sessionOrganizationFolderAssignmentsBySessionKey
                    && optimisticRecords === state.sessionOrganizationOptimisticRecords
                    && tags === state.sessionOrganizationTagsByTagKey
                    && tagAssignments === state.sessionOrganizationTagAssignmentsBySessionKey
                    && labels === state.sessionOrganizationLabelsByLabelKey
                    && orderEntries === state.sessionOrganizationOrderEntriesByScopeKey) return state;
                return {
                    sessionOrganizationSchemaVersionByServerId: schemaVersions,
                    sessionOrganizationSnapshotVersionByServerId: snapshotVersions,
                    sessionOrganizationFoldersCompleteByServerId: folderCoverage,
                    sessionOrganizationFolderAssignmentsCompleteByServerId: assignmentCoverage,
                    sessionOrganizationReminderInventoryCompleteByServerId: reminderCoverage,
                    sessionOrganizationPinsBySessionKey: pins,
                    sessionOrganizationAttentionStandingsBySessionKey: attentionStandings,
                    sessionOrganizationAppearancesBySessionKey: appearances,
                    sessionOrganizationSessionAppearancesSupportedByServerId: appearanceSupport,
                    sessionOrganizationFoldersByFolderKey: folders,
                    sessionOrganizationFolderAssignmentsBySessionKey: folderAssignments,
                    sessionOrganizationOptimisticRecords: optimisticRecords,
                    sessionOrganizationTagsByTagKey: tags,
                    sessionOrganizationTagAssignmentsBySessionKey: tagAssignments,
                    sessionOrganizationOrderEntriesByScopeKey: orderEntries,
                    sessionOrganizationLabelsByLabelKey: labels,
                } as Partial<S>;
            });
        },
        setSessionPinOptimistic: (serverId, sessionId, pin) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const state = get();
            const afterPins = setRecordValue(state.sessionOrganizationPinsBySessionKey, key, pin ?? undefined);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationPinsBySessionKey: state.sessionOrganizationPinsBySessionKey },
                after: { sessionOrganizationPinsBySessionKey: afterPins },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationPinsBySessionKey: afterPins,
            }) as Partial<S>);
            return record.id;
        },
        setSessionAttentionStandingOptimistic: (serverId, sessionId, standing) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const state = get();
            const afterStandings = setRecordValue(state.sessionOrganizationAttentionStandingsBySessionKey, key, standing ?? undefined);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationAttentionStandingsBySessionKey: state.sessionOrganizationAttentionStandingsBySessionKey },
                after: { sessionOrganizationAttentionStandingsBySessionKey: afterStandings },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationAttentionStandingsBySessionKey: afterStandings,
            }) as Partial<S>);
            return record.id;
        },
        setSessionAppearanceOptimistic: (serverId, sessionId, appearance) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const state = get();
            const appearances = setRecordValue(state.sessionOrganizationAppearancesBySessionKey, key, appearance ?? undefined);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationAppearancesBySessionKey: state.sessionOrganizationAppearancesBySessionKey },
                after: { sessionOrganizationAppearancesBySessionKey: appearances },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationAppearancesBySessionKey: appearances,
            }) as Partial<S>);
            return record.id;
        },
        setSessionOrganizationFolderAssignmentOptimistic: (serverId, sessionId, folderId) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const state = get();
            const previous = state.sessionOrganizationFolderAssignmentsBySessionKey[key];
            const assignment = { sessionId, folderId };
            const afterAssignments = setRecordValue(state.sessionOrganizationFolderAssignmentsBySessionKey, key, assignment);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationFolderAssignmentsBySessionKey: previous ? { [key]: previous } : {} },
                after: { sessionOrganizationFolderAssignmentsBySessionKey: { [key]: assignment } },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationFolderAssignmentsBySessionKey: afterAssignments,
            }) as Partial<S>);
            return record.id;
        },
        setSessionTagAssignmentsOptimistic: (serverId, sessionId, tagIds) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const state = get();
            const afterTagAssignments = setRecordValue(
                state.sessionOrganizationTagAssignmentsBySessionKey,
                key,
                { sessionId, tagIds: [...tagIds] },
            );
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationTagAssignmentsBySessionKey: state.sessionOrganizationTagAssignmentsBySessionKey },
                after: { sessionOrganizationTagAssignmentsBySessionKey: afterTagAssignments },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationTagAssignmentsBySessionKey: afterTagAssignments,
            }) as Partial<S>);
            return record.id;
        },
        upsertSessionOrganizationFolderOptimistic: (serverId, folder) => {
            const key = buildSessionOrganizationServerKey(serverId, folder.folderId);
            const state = get();
            const afterFolders = setRecordValue(state.sessionOrganizationFoldersByFolderKey, key, folder);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationFoldersByFolderKey: state.sessionOrganizationFoldersByFolderKey },
                after: { sessionOrganizationFoldersByFolderKey: afterFolders },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationFoldersByFolderKey: afterFolders,
            }) as Partial<S>);
            return record.id;
        },
        deleteSessionOrganizationFolderOptimistic: (serverId, folderId) => {
            const key = buildSessionOrganizationServerKey(serverId, folderId);
            const state = get();
            const afterFolders = removeRecordKeys(state.sessionOrganizationFoldersByFolderKey, [key]);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationFoldersByFolderKey: state.sessionOrganizationFoldersByFolderKey },
                after: { sessionOrganizationFoldersByFolderKey: afterFolders },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationFoldersByFolderKey: afterFolders,
            }) as Partial<S>);
            return record.id;
        },
        upsertSessionOrganizationTagOptimistic: (serverId, tag) => {
            const key = buildSessionOrganizationServerKey(serverId, tag.tagId);
            const state = get();
            const afterTags = setRecordValue(state.sessionOrganizationTagsByTagKey, key, tag);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationTagsByTagKey: state.sessionOrganizationTagsByTagKey },
                after: { sessionOrganizationTagsByTagKey: afterTags },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationTagsByTagKey: afterTags,
            }) as Partial<S>);
            return record.id;
        },
        deleteSessionOrganizationTagOptimistic: (serverId, tagId) => {
            const key = buildSessionOrganizationServerKey(serverId, tagId);
            const state = get();
            const afterTags = removeRecordKeys(state.sessionOrganizationTagsByTagKey, [key]);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationTagsByTagKey: state.sessionOrganizationTagsByTagKey },
                after: { sessionOrganizationTagsByTagKey: afterTags },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationTagsByTagKey: afterTags,
            }) as Partial<S>);
            return record.id;
        },
        upsertSessionOrganizationLabelOptimistic: (serverId, label) => {
            const key = buildSessionOrganizationLabelKey({
                serverId,
                labelKind: label.labelKind,
                scopeKey: label.scopeKey,
            });
            const state = get();
            const afterLabels = setRecordValue(state.sessionOrganizationLabelsByLabelKey, key, label);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationLabelsByLabelKey: state.sessionOrganizationLabelsByLabelKey },
                after: { sessionOrganizationLabelsByLabelKey: afterLabels },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationLabelsByLabelKey: afterLabels,
            }) as Partial<S>);
            return record.id;
        },
        deleteSessionOrganizationLabelOptimistic: (serverId, labelKind, scopeKey) => {
            const key = buildSessionOrganizationLabelKey({ serverId, labelKind, scopeKey });
            const state = get();
            const afterLabels = removeRecordKeys(state.sessionOrganizationLabelsByLabelKey, [key]);
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationLabelsByLabelKey: state.sessionOrganizationLabelsByLabelKey },
                after: { sessionOrganizationLabelsByLabelKey: afterLabels },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationLabelsByLabelKey: afterLabels,
            }) as Partial<S>);
            return record.id;
        },
        applySessionOrganizationOrderEntriesOptimistic: (serverId, entries, scope) => {
            const state = get();
            const afterOrderEntries = replaceOrderEntries(
                state.sessionOrganizationOrderEntriesByScopeKey,
                serverId,
                entries,
                { orderScopes: [scope] },
            );
            const record = createOptimisticRecord({
                serverId,
                before: { sessionOrganizationOrderEntriesByScopeKey: state.sessionOrganizationOrderEntriesByScopeKey },
                after: { sessionOrganizationOrderEntriesByScopeKey: afterOrderEntries },
            });
            set((current) => ({
                ...addOptimisticRecord(current, record),
                sessionOrganizationOrderEntriesByScopeKey: afterOrderEntries,
            }) as Partial<S>);
            return record.id;
        },
        confirmSessionOrganizationFolderDelete: (serverId, recordId, deletedFolderIds, assignmentTargetFolderId, assignmentTargetFolderKey) => {
            const deletedFolders = new Set(
                deletedFolderIds.map((folderId) => String(folderId ?? '').trim()).filter(Boolean),
            );
            set((state) => {
                const records = removeRecordKeys(state.sessionOrganizationOptimisticRecords, [recordId]);
                if (deletedFolders.size === 0) {
                    return records === state.sessionOrganizationOptimisticRecords
                        ? state : { sessionOrganizationOptimisticRecords: records } as Partial<S>;
                }
                const folders = removeRecordKeys(state.sessionOrganizationFoldersByFolderKey,
                    [...deletedFolders].map(folderId => buildSessionOrganizationServerKey(serverId, folderId)));
                const updates: Array<readonly [string, SessionOrganizationFolderAssignmentEntry]> = [];
                const parentKey = assignmentTargetFolderId === null ? null
                    : state.sessionOrganizationFoldersByFolderKey[buildSessionOrganizationServerKey(serverId, assignmentTargetFolderId)]?.folderKey
                        ?? assignmentTargetFolderKey;
                const folderUpdates: Array<readonly [string, UiSessionOrganizationFolder]> = [];
                if (parentKey !== undefined) {
                    for (const [key, folder] of Object.entries(folders)) {
                        if (key !== buildSessionOrganizationServerKey(serverId, folder.folderId)
                            || folder.parentFolderId === null || !deletedFolders.has(folder.parentFolderId)) continue;
                        folderUpdates.push([key, { ...folder, parentFolderId: assignmentTargetFolderId, parentFolderKey: parentKey }]);
                    }
                }
                for (const [key, assignment] of Object.entries(state.sessionOrganizationFolderAssignmentsBySessionKey)) {
                    if (key !== buildSessionOrganizationSessionKey(serverId, assignment.sessionId)
                        || !assignment.folderId
                        || !deletedFolders.has(assignment.folderId)) continue;
                    updates.push([key, { sessionId: assignment.sessionId, folderId: assignmentTargetFolderId }] as const);
                }
                const assignments = mergeRecordEntries(state.sessionOrganizationFolderAssignmentsBySessionKey, updates);
                const nextFolders = mergeRecordEntries(folders, folderUpdates);
                if (records === state.sessionOrganizationOptimisticRecords
                    && assignments === state.sessionOrganizationFolderAssignmentsBySessionKey
                    && nextFolders === state.sessionOrganizationFoldersByFolderKey) return state;
                return {
                    sessionOrganizationOptimisticRecords: records,
                    sessionOrganizationFolderAssignmentsBySessionKey: assignments,
                    sessionOrganizationFoldersByFolderKey: nextFolders,
                } as Partial<S>;
            });
        },
        reconcileSessionOrganizationTagDelete: (serverId, tagId) => {
            const deletedTagId = String(tagId ?? '').trim();
            if (!deletedTagId) return;
            set((state) => {
                const updates: Array<readonly [string, SessionOrganizationTagAssignmentEntry]> = [];
                for (const [key, assignment] of Object.entries(state.sessionOrganizationTagAssignmentsBySessionKey)) {
                    if (key !== buildSessionOrganizationSessionKey(serverId, assignment.sessionId)
                        || !assignment.tagIds.includes(deletedTagId)) continue;
                    updates.push([key, {
                        sessionId: assignment.sessionId,
                        tagIds: assignment.tagIds.filter((candidate) => candidate !== deletedTagId),
                    }] as const);
                }
                if (updates.length === 0) return state;
                return {
                    sessionOrganizationTagAssignmentsBySessionKey: mergeRecordEntries(
                        state.sessionOrganizationTagAssignmentsBySessionKey,
                        updates,
                    ),
                } as Partial<S>;
            });
        },
        rollbackSessionOrganizationOptimistic: (recordId) => {
            set((state) => {
                const record = state.sessionOrganizationOptimisticRecords[recordId];
                if (!record) return state;
                const nextRecords = { ...state.sessionOrganizationOptimisticRecords };
                delete nextRecords[recordId];
                return rebaseRemainingOptimisticRecords(state, record, nextRecords);
            });
        },
        commitSessionOrganizationOptimistic: (recordId) => {
            set((state) => {
                if (!state.sessionOrganizationOptimisticRecords[recordId]) return state;
                const nextRecords = { ...state.sessionOrganizationOptimisticRecords };
                delete nextRecords[recordId];
                return { sessionOrganizationOptimisticRecords: nextRecords } as Partial<S>;
            });
        },
        confirmSessionOrganizationOptimistic: (recordId, map, key, value) => {
            set((state) => {
                const record = state.sessionOrganizationOptimisticRecords[recordId];
                if (!record) return state;
                const nextRecords = { ...state.sessionOrganizationOptimisticRecords };
                delete nextRecords[recordId];
                // A later pending write must roll back to this server-confirmed value,
                // rather than resurrecting the optimistic value it replaced.
                for (const [id, later] of Object.entries(nextRecords)) {
                    if (readOptimisticRecordSequence(later) <= readOptimisticRecordSequence(record)) continue;
                    const before = later.before[map];
                    const after = later.after[map];
                    if (!before || !sameStrictJsonValue(before[key], record.after[map]?.[key])) continue;
                    nextRecords[id] = {
                        ...later,
                        before: { ...later.before, [map]: setRecordValue<unknown>(before, key, value ?? undefined) },
                        after: after && sameStrictJsonValue(after[key], before[key])
                            ? { ...later.after, [map]: setRecordValue<unknown>(after, key, value ?? undefined) }
                            : later.after,
                    };
                }
                // A response confirms the write it belongs to and nothing else. It is applied only
                // while this record's own value is still the current one for that key: a newer
                // mutation or an authoritative snapshot that already replaced it is never
                // overwritten by an older response, whatever order the responses settle in.
                const optimistic = record?.after[map];
                const stillCurrent = optimistic !== undefined && sameStrictJsonValue(state[map][key], optimistic[key]);
                if (!stillCurrent) return { sessionOrganizationOptimisticRecords: nextRecords } as Partial<S>;
                return {
                    sessionOrganizationOptimisticRecords: nextRecords,
                    [map]: setRecordValue<SessionOrganizationDomain[SessionOrganizationConfirmableMapName][string]>(
                        state[map], key, value ?? undefined,
                    ),
                } as Partial<S>;
            });
        },
        clearSessionOrganizationForServer: (serverId) => {
            set((state) => {
                const folderAssignments = removeSessionRecordEntries(
                    state.sessionOrganizationFolderAssignmentsBySessionKey,
                    serverId,
                    (assignment) => assignment.sessionId,
                );
                const update = {
                    sessionOrganizationOptimisticRecords: removeRecordKeys(
                        state.sessionOrganizationOptimisticRecords,
                        Object.values(state.sessionOrganizationOptimisticRecords)
                            .filter(record => record.serverId === serverId)
                            .map(record => record.id),
                    ),
                    sessionOrganizationSnapshotVersionByServerId: removeRecordKeys(state.sessionOrganizationSnapshotVersionByServerId, [serverId]),
                    sessionOrganizationFoldersCompleteByServerId: removeRecordKeys(state.sessionOrganizationFoldersCompleteByServerId, [serverId]),
                    sessionOrganizationFolderAssignmentsCompleteByServerId: removeRecordKeys(state.sessionOrganizationFolderAssignmentsCompleteByServerId, [serverId]),
                    sessionOrganizationReminderInventoryCompleteByServerId: removeRecordKeys(state.sessionOrganizationReminderInventoryCompleteByServerId, [serverId]),
                    sessionOrganizationSchemaVersionByServerId: removeRecordKeys(state.sessionOrganizationSchemaVersionByServerId, [serverId]),
                    sessionOrganizationSessionAppearancesSupportedByServerId: removeRecordKeys(state.sessionOrganizationSessionAppearancesSupportedByServerId, [serverId]),
                    sessionOrganizationAppearancesBySessionKey: removeSessionRecordEntries(
                        state.sessionOrganizationAppearancesBySessionKey, serverId, appearance => appearance.sessionId,
                    ),
                    sessionOrganizationPinsBySessionKey: removeSessionRecordEntries(
                        state.sessionOrganizationPinsBySessionKey,
                        serverId,
                        (pin) => pin.sessionId,
                    ),
                    sessionOrganizationAttentionStandingsBySessionKey: removeSessionRecordEntries(
                        state.sessionOrganizationAttentionStandingsBySessionKey,
                        serverId,
                        (standing) => standing.sessionId,
                    ),
                    sessionOrganizationFoldersByFolderKey: removeEntityRecordEntries(
                        state.sessionOrganizationFoldersByFolderKey,
                        serverId,
                        (folder) => folder.folderId,
                    ),
                    sessionOrganizationFolderAssignmentsBySessionKey: folderAssignments,
                    sessionOrganizationTagsByTagKey: removeEntityRecordEntries(
                        state.sessionOrganizationTagsByTagKey,
                        serverId,
                        (tag) => tag.tagId,
                    ),
                    sessionOrganizationTagAssignmentsBySessionKey: removeSessionRecordEntries(
                        state.sessionOrganizationTagAssignmentsBySessionKey,
                        serverId,
                        (assignment) => assignment.sessionId,
                    ),
                    organizationWorkflowFolderAssignmentsByServerId: removeRecordKeys(state.organizationWorkflowFolderAssignmentsByServerId, [serverId]),
                    sessionOrganizationOrderEntriesByScopeKey: removeServerRecordEntries(state.sessionOrganizationOrderEntriesByScopeKey, serverId),
                    sessionOrganizationLabelsByLabelKey: removeServerRecordEntries(state.sessionOrganizationLabelsByLabelKey, serverId),
                };
                const keys = Object.keys(update) as Array<keyof typeof update>;
                return keys.every(key => update[key] === state[key]) ? state : update as Partial<S>;
            });
        },
        applySessionFolderAssignments: applyFolderAssignments,
        setSessionFolderAssignmentOptimistic: (serverId, sessionId, folderId) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const previous = get().sessionOrganizationFolderAssignmentsBySessionKey[key]?.folderId ?? null;
            set((state) => {
                const nextAssignments = setRecordValue(
                    state.sessionOrganizationFolderAssignmentsBySessionKey,
                    key,
                    { sessionId, folderId },
                );
                if (nextAssignments === state.sessionOrganizationFolderAssignmentsBySessionKey) return state;
                return {
                    sessionOrganizationFolderAssignmentsBySessionKey: nextAssignments,
                } as Partial<S>;
            });
            return previous;
        },
        rollbackSessionFolderAssignment: (serverId, sessionId, previousFolderId) => {
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            set((state) => {
                const nextAssignments = setRecordValue(
                    state.sessionOrganizationFolderAssignmentsBySessionKey,
                    key,
                    { sessionId, folderId: previousFolderId },
                );
                if (nextAssignments === state.sessionOrganizationFolderAssignmentsBySessionKey) return state;
                return {
                    sessionOrganizationFolderAssignmentsBySessionKey: nextAssignments,
                } as Partial<S>;
            });
        },
        clearSessionFolderAssignmentsForServer: (serverId) => {
            get().clearSessionOrganizationForServer(serverId);
        },
    };
}
