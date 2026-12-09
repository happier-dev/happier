// Imported from the folder type owner rather than the domain barrel: this projection is loaded by
// list, search and mutation paths that must not pull the whole folder/tree runtime with them.
import {
    areSessionFolderDefinitionsEqual,
    type SessionFolderList,
    type SessionFolderV1,
    type SessionFolderWorkspaceRefV1,
    type SessionFoldersV1,
} from '@/sync/domains/session/folders/types';
import {
    buildSessionListFolderOrderItemKey,
    PINNED_GROUP_KEY_V1,
    normalizeSessionOrganizationGroupOrder,
} from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    buildSessionWorkspaceOrderItemKey,
    buildSessionWorkspaceOrderScopeKey,
    readSessionWorkspaceOrderScopeServerId,
    type SessionWorkspaceOrderV1,
} from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';
import type { ReorderSessionOrganizationRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import type { SessionAttentionStanding } from '@happier-dev/protocol/sessions/organization/standings';
import { sessionAddressKey } from '../sessionAddress';
import { readSessionAppearanceColorFromDisplay, type SessionAppearanceColor } from './appearanceColor';

import type {
    SessionOrganizationDisplayState,
    SessionOrganizationProjection,
    UiSessionOrganizationLabel,
} from './types';
import { sessionFolderAddressKey } from '../folders/assignmentKeys';
import { normalizeSessionFolderWorkspaceRef } from '../folders/workspaceRefs';
import { buildSessionOrganizationTagLabelById, readSessionOrganizationSpaceMembership } from './tagLabels';
import { projectSessionOrganizationSections, projectSessionSectionMembership, buildSessionSectionGroupKey,
    readLegacySessionFolderGroupScope, readSessionSectionGroupAddress, type SessionSection } from './sections';
import { serializeSessionListGroupOrderScope, serializeSessionWorkspaceOrderKey } from '../listing/sessionWorkspaceOrderKeys';
import { readSessionOrganizationDisplayRecord as readDisplayRecord } from './displayRecord';

type HumanDisplayState =
    | Readonly<{ status: 'available'; value: string }>
    | Extract<SessionOrganizationDisplayState, { status: 'locked' }>;

export type SessionOrganizationListTag = Readonly<{
    tagId: string;
    display: HumanDisplayState;
}>;

export function projectAvailableSessionTagLabels(
    tagsBySessionKey: Readonly<Record<string, readonly SessionOrganizationListTag[]>>,
): Record<string, string[]> {
    return Object.fromEntries(Object.entries(tagsBySessionKey).map(([key, tags]) => [
        key, tags.flatMap(tag => tag.display.status === 'available' ? [tag.display.value] : []),
    ]));
}

/**
 * Exact owning Home and Home-local identity behind one list order item key. List keys are
 * opaque composites, so every write resolves them through this projection instead of
 * parsing them: two Homes can hold the same Home-local Session or folder id, and a key
 * this projection never minted belongs to no Home at all.
 */
export type SessionOrganizationOrderItemAddress =
    | Readonly<{ itemKind: 'session'; serverId: string; sessionId: string }>
    | Readonly<{ itemKind: 'folder'; serverId: string; folderId: string }>;

export type SessionOrganizationListViewState = Readonly<{
    sections: readonly SessionSection[];
    sectionMemberSessionKeysBySectionKey: Readonly<Record<string, readonly string[]>>;
    sectionMembershipCompleteByServerId: Readonly<Record<string, boolean>>;
    pinnedSessionKeysV1: readonly string[];
    sessionFoldersV1: SessionFolderList;
    sessionFolderAssignmentsBySessionKey: Record<string, string | null>;
    sessionTagIdsBySessionKey: Readonly<Record<string, readonly string[]>>;
    sessionTagsV1: Record<string, readonly SessionOrganizationListTag[]>;
    /**
     * Per-session standing overrides, keyed the way every other session-keyed slice here is, so a
     * surface can join them with the account default without a second projection subscription.
     * A `false` entry is a real "removed from Needs attention", never an absent key.
     */
    attentionStandingOverridesBySessionKey: Record<string, SessionAttentionStanding>;
    sessionListGroupOrderV1: Record<string, readonly string[]>;
    sessionWorkspaceOrderV1: SessionWorkspaceOrderV1;
    workspaceLabelsV1: Record<string, HumanDisplayState>;
    workspaceColorsV1: Record<string, SessionAppearanceColor>;
    workspaceColorsByServerId: Record<string, Readonly<Record<string, SessionAppearanceColor>>>;
    folderDisplayStatesByFolderKey: Record<string, HumanDisplayState>;
    labelDisplayStatesByKey: Record<string, HumanDisplayState>;
    sessionTagDisplayStatesBySessionKey: Record<
        string,
        readonly Readonly<{
            tagId: string;
            display: HumanDisplayState;
        }>[]
    >;
    /**
     * Exact owner for every order item key this projection mints, whether or not the current
     * viewport renders it. The reorder write path resolves keys here so a per-Home writer can
     * never receive another Home's Session or folder id.
     */
    orderItemAddressByItemKey: Record<string, SessionOrganizationOrderItemAddress>;
}>;

function buildServerSessionKey(serverId: string, sessionId: string): string {
    return sessionAddressKey({ serverId: serverId.trim(), sessionId: String(sessionId ?? '').trim() });
}

function readLabel(
    displayState: SessionOrganizationDisplayState,
    display: unknown,
): string | null {
    const record = readDisplayRecord(displayState, display);
    const label = typeof record?.label === 'string' ? record.label.trim() : '';
    return label || null;
}

/** The list and Project migration read the same opened, non-archived workspace label. */
export function readSessionOrganizationWorkspaceLabel(label: UiSessionOrganizationLabel | undefined): string | undefined {
    if (!label || label.labelKind !== 'workspace' || label.archivedAt != null) return undefined;
    return readLabel(label.displayState, label.display) ?? undefined;
}

function readWorkspaceRef(
    displayState: SessionOrganizationDisplayState,
    display: unknown,
): SessionFolderWorkspaceRefV1 | null {
    const record = readDisplayRecord(displayState, display);
    return normalizeSessionFolderWorkspaceRef(record?.workspace);
}

function compareBySortKey(a: { sortKey?: string | null }, b: { sortKey?: string | null }): number {
    const left = typeof a.sortKey === 'string' ? a.sortKey : '';
    const right = typeof b.sortKey === 'string' ? b.sortKey : '';
    if (left && right && left !== right) return left.localeCompare(right);
    if (left) return -1;
    if (right) return 1;
    return 0;
}

function normalizeWorkspaceItemKey(itemKey: string): string | null {
    return buildSessionWorkspaceOrderItemKey(itemKey);
}

function normalizeWorkspaceScopeKey(serverId: string, scopeKey: string): string {
    const trimmed = scopeKey.trim();
    return buildSessionWorkspaceOrderScopeKey(trimmed || serverId);
}

function appendOrderedValue(
    map: Record<string, string[]>,
    seenByScope: Map<string, Set<string>>,
    scopeKey: string,
    itemKey: string,
): void {
    let seen = seenByScope.get(scopeKey);
    if (!seen) {
        seen = new Set<string>();
        seenByScope.set(scopeKey, seen);
    }
    if (seen.has(itemKey)) return;
    seen.add(itemKey);
    let bucket = Object.prototype.hasOwnProperty.call(map, scopeKey) ? map[scopeKey] : undefined;
    if (!bucket) {
        bucket = [];
        map[scopeKey] = bucket;
    }
    bucket.push(itemKey);
}

function buildSortKey(index: number): string {
    return String(index + 1).padStart(8, '0');
}

function stripServerSessionKey(serverId: string, itemKeyRaw: string, serverIdAliases?: readonly string[] | null): string | null {
    const itemKey = itemKeyRaw.trim();
    if (!itemKey) return null;
    const allowedServerIds = [serverId, ...(serverIdAliases ?? [])]
        .map((id) => id.trim())
        .filter(Boolean);
    for (const allowedServerId of allowedServerIds) {
        const prefix = `${allowedServerId}:`;
        if (itemKey.startsWith(prefix)) return itemKey.slice(prefix.length).trim() || null;
    }
    return itemKey.includes(':') ? null : itemKey;
}

function stripFolderItemKey(itemKeyRaw: string): string | null {
    const itemKey = itemKeyRaw.trim();
    if (!itemKey) return null;
    return itemKey.startsWith('folder:') ? itemKey.slice('folder:'.length).trim() || null : itemKey;
}

function stripWorkspaceItemKey(itemKeyRaw: string): string | null {
    const itemKey = itemKeyRaw.trim();
    if (!itemKey) return null;
    return itemKey.startsWith('workspace:') ? itemKey.slice('workspace:'.length).trim() || null : itemKey;
}

type ResolvedOrderItem = Readonly<{ itemKind: 'session' | 'folder'; itemKey: string }>;

function buildAllowedServerIdSet(
    serverId: string,
    serverIdAliases?: readonly string[] | null,
): ReadonlySet<string> {
    return new Set([serverId, ...(serverIdAliases ?? [])]
        .map((id) => id.trim())
        .filter(Boolean));
}

function resolveCanonicalOrderItem(
    address: SessionOrganizationOrderItemAddress | undefined,
    allowedServerIds: ReadonlySet<string>,
): ResolvedOrderItem | null {
    if (!address || !allowedServerIds.has(address.serverId.trim())) return null;
    const itemKey = address.itemKind === 'session'
        ? address.sessionId.trim()
        : address.folderId.trim();
    return itemKey ? { itemKind: address.itemKind, itemKey } : null;
}

function resolveLegacyServerScopedOrderItem(
    serverId: string,
    serverIdAliases: readonly string[] | undefined,
    itemKey: string,
): ResolvedOrderItem | null {
    if (itemKey.startsWith('folder:')) {
        const folderId = stripFolderItemKey(itemKey);
        return folderId ? { itemKind: 'folder', itemKey: folderId } : null;
    }
    const sessionId = stripServerSessionKey(serverId, itemKey, serverIdAliases);
    return sessionId ? { itemKind: 'session', itemKey: sessionId } : null;
}

export function buildSessionOrganizationReorderRequestFromGroupOrder(params: Readonly<{
    serverId: string;
    serverIdAliases?: readonly string[];
    scopeKey: string;
    itemKeys: readonly string[];
    /**
     * Exact owner and identity for every canonical list item key. Live surfaces always pass
     * it, and an item key it does not resolve — another Home's row, or a key this projection
     * never minted — is dropped instead of being sent to this Home as an opaque id.
     */
    orderItemAddressByItemKey?: Readonly<Record<string, SessionOrganizationOrderItemAddress>>;
    /**
     * Released legacy import only: item keys are `${serverId}:${sessionId}` or `folder:<id>`
     * strings already scoped to one Home by the importer.
     */
    legacyServerScopedItemKeys?: boolean;
}>): ReorderSessionOrganizationRequest | null {
    const serverId = params.serverId.trim();
    const legacyScopeKey = params.scopeKey.trim();
    if (!serverId || !legacyScopeKey) return null;
    const allowedServerIds = buildAllowedServerIdSet(serverId, params.serverIdAliases);
    const legacyFolderScope = readLegacySessionFolderGroupScope(legacyScopeKey);
    const sectionScope = readSessionSectionGroupAddress(legacyScopeKey);
    // Retired workspace-root wrappers are read-only. Never replay their private path-bearing scope.
    if (legacyFolderScope && (legacyFolderScope.sectionId === null || !allowedServerIds.has(legacyFolderScope.serverId))) return null;
    if (sectionScope && !allowedServerIds.has(sectionScope.serverId)) return null;
    const sectionId = sectionScope?.sectionId ?? legacyFolderScope?.sectionId;
    const scopeKind = legacyScopeKey === PINNED_GROUP_KEY_V1 ? 'pinned' : 'group';
    const scopeKey = scopeKind === 'pinned' ? 'pins'
        : sectionId ? buildSessionSectionGroupKey({ serverId, sectionId })
            : serializeSessionListGroupOrderScope(legacyScopeKey, serverId, params.serverIdAliases);
    if (!scopeKey) return null;
    const entries: ReorderSessionOrganizationRequest['entries'] = [];
    const seen = new Set<string>();
    for (const rawItemKey of params.itemKeys) {
        const trimmed = typeof rawItemKey === 'string' ? rawItemKey.trim() : '';
        if (!trimmed) continue;
        const resolved = params.legacyServerScopedItemKeys === true
            ? resolveLegacyServerScopedOrderItem(serverId, params.serverIdAliases, trimmed)
            : resolveCanonicalOrderItem(params.orderItemAddressByItemKey?.[trimmed], allowedServerIds);
        if (!resolved) continue;
        const dedupeKey = `${resolved.itemKind}\u0000${resolved.itemKey}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        entries.push({
            itemKind: resolved.itemKind,
            itemKey: resolved.itemKey,
            sortKey: buildSortKey(entries.length),
        });
    }
    return { scopeKind, scopeKey, entries };
}

export function buildSessionOrganizationReorderRequestFromWorkspaceOrder(params: Readonly<{
    serverId: string;
    serverIdAliases?: readonly string[];
    scopeKey: string;
    itemKeys: readonly string[];
    /**
     * Released legacy import only: the scope key is the `server:<serverId>:workspaces` shape
     * persisted in legacy Account settings, already narrowed to this Home by the importer.
     */
    legacyServerScopedScopeKey?: boolean;
}>): ReorderSessionOrganizationRequest | null {
    const serverId = params.serverId.trim();
    const legacyScopeKey = params.scopeKey.trim();
    if (!serverId || !legacyScopeKey) return null;
    const allowedServerIds = buildAllowedServerIdSet(serverId, params.serverIdAliases);
    // A canonical workspace order scope names its own Home. Another Home's scope is never
    // this Home's to rewrite, so it is refused rather than persisted under a foreign key.
    const scopeServerId = readSessionWorkspaceOrderScopeServerId(legacyScopeKey);
    if (scopeServerId && !allowedServerIds.has(scopeServerId)) return null;
    const scopeKey = scopeServerId || params.legacyServerScopedScopeKey === true
        ? serverId
        : legacyScopeKey;
    const entries: ReorderSessionOrganizationRequest['entries'] = [];
    const seen = new Set<string>();
    for (const rawItemKey of params.itemKeys) {
        const raw = typeof rawItemKey === 'string' ? rawItemKey : '';
        const candidate = params.legacyServerScopedScopeKey === true
            ? stripWorkspaceItemKey(raw)
            : buildSessionWorkspaceOrderItemKey(raw);
        const itemKey = candidate ? serializeSessionWorkspaceOrderKey(candidate, serverId, params.serverIdAliases) : null;
        if (!itemKey || seen.has(itemKey)) continue;
        seen.add(itemKey);
        entries.push({
            itemKind: 'workspace',
            itemKey,
            sortKey: buildSortKey(entries.length),
        });
    }
    return { scopeKind: 'workspace', scopeKey, entries };
}

/**
 * Splits a merged multi-Home group order into one request map per exact owning Home. An item
 * key with no published address belongs to no mounted Home and is dropped, so no Home is
 * asked to persist another Home's Session or folder id.
 */
export function partitionSessionOrganizationGroupOrderByServerId(params: Readonly<{
    next: Readonly<Record<string, readonly string[] | undefined>>;
    orderItemAddressByItemKey: Readonly<Record<string, SessionOrganizationOrderItemAddress>>;
}>): Record<string, Record<string, string[]>> {
    const byServerId: Record<string, Record<string, string[]>> = {};
    for (const [rawScopeKey, itemKeys] of Object.entries(params.next)) {
        const scopeKey = rawScopeKey.trim();
        if (!scopeKey) continue;
        for (const rawItemKey of itemKeys ?? []) {
            const itemKey = typeof rawItemKey === 'string' ? rawItemKey.trim() : '';
            if (!itemKey) continue;
            const serverId = params.orderItemAddressByItemKey[itemKey]?.serverId.trim();
            if (!serverId) continue;
            const scopes = byServerId[serverId] ?? (byServerId[serverId] = {});
            (scopes[scopeKey] ?? (scopes[scopeKey] = [])).push(itemKey);
        }
    }
    return byServerId;
}

/**
 * Splits a merged multi-Home workspace order by the Home each scope key names. A released
 * legacy scope key names no Home of its own and stays with `fallbackServerId`, preserving
 * the incumbent single-Home behavior for imported orders.
 */
export function partitionSessionWorkspaceOrderByServerId(params: Readonly<{
    next: Readonly<Record<string, readonly string[] | undefined>>;
    fallbackServerId?: string;
}>): Record<string, Record<string, string[]>> {
    const byServerId: Record<string, Record<string, string[]>> = {};
    for (const [rawScopeKey, itemKeys] of Object.entries(params.next)) {
        const scopeKey = rawScopeKey.trim();
        if (!scopeKey) continue;
        const serverId = readSessionWorkspaceOrderScopeServerId(scopeKey)
            ?? (params.fallbackServerId ?? '').trim();
        if (!serverId) continue;
        const keys = (itemKeys ?? [])
            .map((itemKey) => (typeof itemKey === 'string' ? itemKey.trim() : ''))
            .filter(Boolean);
        if (keys.length === 0) continue;
        const scopes = byServerId[serverId] ?? (byServerId[serverId] = {});
        const bucket = Object.prototype.hasOwnProperty.call(scopes, scopeKey) ? scopes[scopeKey] : undefined;
        if (bucket) {
            for (let i = 0; i < keys.length; i += 1) bucket.push(keys[i]!);
        } else {
            scopes[scopeKey] = keys;
        }
    }
    return byServerId;
}

/**
 * Completes the published order-item addresses with the Homes' canonical corpus membership.
 *
 * The organization projection can only address Sessions that already own an organization record.
 * A Session that was never pinned, tagged, foldered or manually ordered is still a member of its
 * Home's corpus and can still be dragged, so its exact owner is published here rather than being
 * recovered by parsing an opaque key. Returns the same projection when it already addresses every
 * member, so an unchanged corpus keeps the callback identities that depend on it.
 */
export function completeSessionOrganizationOrderItemAddresses(params: Readonly<{
    orderItemAddressByItemKey: Readonly<Record<string, SessionOrganizationOrderItemAddress>>;
    memberHomes: readonly Readonly<{ serverId: string; sessionIds: readonly string[] }>[];
}>): Readonly<Record<string, SessionOrganizationOrderItemAddress>> {
    let completed: Record<string, SessionOrganizationOrderItemAddress> | null = null;
    for (const home of params.memberHomes) {
        const serverId = home.serverId.trim();
        if (!serverId) continue;
        for (const rawSessionId of home.sessionIds) {
            const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
            if (!sessionId) continue;
            const itemKey = sessionAddressKey({ serverId, sessionId });
            if (params.orderItemAddressByItemKey[itemKey] || completed?.[itemKey]) continue;
            completed = completed ?? { ...params.orderItemAddressByItemKey };
            completed[itemKey] = { itemKind: 'session', serverId, sessionId };
        }
    }
    return completed ?? params.orderItemAddressByItemKey;
}

/**
 * Splits one merged multi-Home folder tree into the exact per-Home writes it represents.
 *
 * The tree a person edits contains every selected Home's folders at once. Sending that merged
 * tree to the focused Home would recreate another Home's folder there, delete a same-id folder
 * that Home happens to own, and leave the folder actually edited untouched. Each folder's own
 * workspace names its Home; the published folder addresses confirm that Home really stores it,
 * and only a folder that names no Home at all falls back to the Home the surface is acting on.
 */
export function partitionSessionFolderWritesByServerId(params: Readonly<{
    current: SessionFoldersV1;
    next: SessionFoldersV1;
    orderItemAddressByItemKey: Readonly<Record<string, SessionOrganizationOrderItemAddress>>;
    fallbackServerId: string;
}>): Record<string, Readonly<{ current: SessionFoldersV1; next: SessionFoldersV1 }>> {
    const fallbackServerId = params.fallbackServerId.trim();
    // Two Homes may publish the same Home-local folder id, so a folder id alone never identifies
    // an owner: only the exact qualified key does.
    const publishedServerIdsByFolderId = new Map<string, Set<string>>();
    for (const address of Object.values(params.orderItemAddressByItemKey)) {
        if (address.itemKind !== 'folder') continue;
        const serverIds = publishedServerIdsByFolderId.get(address.folderId) ?? new Set<string>();
        serverIds.add(address.serverId);
        publishedServerIdsByFolderId.set(address.folderId, serverIds);
    }
    const ownerForFolder = (folder: SessionFolderV1): string => {
        const workspaceServerId = (folder.workspace.serverId ?? '').trim();
        if (workspaceServerId) return workspaceServerId;
        const publishedServerIds = publishedServerIdsByFolderId.get(folder.id);
        const onlyPublishedServerId = publishedServerIds?.size === 1
            ? [...publishedServerIds][0]
            : null;
        return onlyPublishedServerId ?? fallbackServerId;
    };

    const currentByServerId = new Map<string, SessionFolderV1[]>();
    const nextByServerId = new Map<string, SessionFolderV1[]>();
    const collect = (
        target: Map<string, SessionFolderV1[]>,
        folders: readonly SessionFolderV1[],
    ): void => {
        for (const folder of folders) {
            const serverId = ownerForFolder(folder);
            if (!serverId) continue;
            const bucket = target.get(serverId) ?? [];
            bucket.push(folder);
            target.set(serverId, bucket);
        }
    };
    collect(currentByServerId, params.current.folders);
    collect(nextByServerId, params.next.folders);

    const writes: Record<string, Readonly<{ current: SessionFoldersV1; next: SessionFoldersV1 }>> = {};
    for (const serverId of new Set([...currentByServerId.keys(), ...nextByServerId.keys()])) {
        const current = currentByServerId.get(serverId) ?? [];
        const next = nextByServerId.get(serverId) ?? [];
        if (!hasSessionFolderWrite(current, next)) continue;
        writes[serverId] = {
            current: { v: 1, folders: current },
            next: { v: 1, folders: next },
        };
    }
    return writes;
}

function hasSessionFolderWrite(
    current: readonly SessionFolderV1[],
    next: readonly SessionFolderV1[],
): boolean {
    const currentById = new Map(current.map((folder) => [folder.id, folder]));
    if (next.some((folder) => {
        const previous = currentById.get(folder.id);
        return !previous || !areSessionFolderDefinitionsEqual(previous, folder);
    })) {
        return true;
    }
    const nextIds = new Set(next.map((folder) => folder.id));
    return current.some((folder) => !nextIds.has(folder.id));
}

export function buildSessionOrganizationListViewState(params: Readonly<{
    serverId: string;
    projection: SessionOrganizationProjection | null;
}>): SessionOrganizationListViewState {
    const serverId = params.serverId.trim();
    const projection = params.projection;
    if (!serverId || !projection) {
        return {
            sections: [],
            sectionMemberSessionKeysBySectionKey: {},
            sectionMembershipCompleteByServerId: {},
            pinnedSessionKeysV1: [],
            sessionFoldersV1: { v: 1, folders: [] },
            sessionFolderAssignmentsBySessionKey: {},
            sessionTagIdsBySessionKey: {},
            sessionTagsV1: {},
            attentionStandingOverridesBySessionKey: {},
            sessionListGroupOrderV1: {},
            sessionWorkspaceOrderV1: {},
            workspaceLabelsV1: {},
            workspaceColorsV1: {},
            workspaceColorsByServerId: {},
            folderDisplayStatesByFolderKey: {},
            labelDisplayStatesByKey: {},
            sessionTagDisplayStatesBySessionKey: {},
            orderItemAddressByItemKey: {},
        };
    }

    const orderItemAddressByItemKey: Record<string, SessionOrganizationOrderItemAddress> = {};
    const sessionItemKeyByRawId = new Map<string, string>();
    const mintSessionItemKey = (sessionIdRaw: string): string => {
        const cached = sessionItemKeyByRawId.get(sessionIdRaw);
        if (cached !== undefined) return cached;
        const sessionId = String(sessionIdRaw ?? '').trim();
        let itemKey = sessionItemKeyByRawId.get(sessionId);
        if (itemKey === undefined) {
            itemKey = buildServerSessionKey(serverId, sessionId);
            sessionItemKeyByRawId.set(sessionId, itemKey);
            if (sessionId) {
                orderItemAddressByItemKey[itemKey] = { itemKind: 'session', serverId, sessionId };
            }
        }
        if (sessionIdRaw !== sessionId) {
            sessionItemKeyByRawId.set(sessionIdRaw, itemKey);
        }
        return itemKey;
    };
    const mintFolderItemKey = (folderIdRaw: string): string | null => {
        const folderId = folderIdRaw.trim();
        const itemKey = buildSessionListFolderOrderItemKey({ serverId, folderId });
        if (!itemKey) return null;
        orderItemAddressByItemKey[itemKey] = { itemKind: 'folder', serverId, folderId };
        return itemKey;
    };

    for (let i = 0; i < projection.orderedPinSessionIds.length; i += 1) {
        mintSessionItemKey(projection.orderedPinSessionIds[i]!);
    }
    const pinnedSessionKeysV1 = projection.pinnedSessionIds.map((sessionId) => mintSessionItemKey(sessionId));
    const tagLabelsById = buildSessionOrganizationTagLabelById(projection.tagsById);
    const lockedUnreadable = {
        status: 'locked',
        reason: 'content_unreadable',
    } as const;
    const sessionTagIdsBySessionKey: Record<string, readonly string[]> = {};
    const sessionTagDisplayStatesBySessionKey: Record<string, readonly SessionOrganizationListTag[]> = {};
    const tagAssignments = projection.tagAssignmentsBySessionId;
    for (const sessionId in tagAssignments) {
        if (!Object.prototype.hasOwnProperty.call(tagAssignments, sessionId)) continue;
        const tagIds = tagAssignments[sessionId]!;
        const sessionKey = mintSessionItemKey(sessionId);
        sessionTagIdsBySessionKey[sessionKey] = tagIds;
        const displayTags: SessionOrganizationListTag[] = [];
        for (let i = 0; i < tagIds.length; i += 1) {
            const tagId = tagIds[i]!;
            const tag = projection.tagsById[tagId];
            if (readSessionOrganizationSpaceMembership(tag)) continue;
            const label = tagLabelsById[tagId];
            displayTags.push({
                tagId,
                display: label
                    ? { status: 'available' as const, value: label }
                    : tag?.displayState.status === 'locked'
                        ? tag.displayState
                        : lockedUnreadable,
            });
        }
        sessionTagDisplayStatesBySessionKey[sessionKey] = displayTags;
    }
    const sessionTagsV1 = sessionTagDisplayStatesBySessionKey;
    const attentionStandingOverridesBySessionKey: Record<string, SessionAttentionStanding> = {};
    const attentionStandings = projection.attentionStandingsBySessionId;
    for (const sessionId in attentionStandings) {
        if (!Object.prototype.hasOwnProperty.call(attentionStandings, sessionId)) continue;
        attentionStandingOverridesBySessionKey[mintSessionItemKey(sessionId)] = attentionStandings[sessionId]!;
    }
    const sessionFolderAssignmentsBySessionKey: Record<string, string | null> = {};
    const folderAssignments = projection.folderAssignmentsBySessionId;
    for (const sessionId in folderAssignments) {
        if (!Object.prototype.hasOwnProperty.call(folderAssignments, sessionId)) continue;
        sessionFolderAssignmentsBySessionKey[mintSessionItemKey(sessionId)] = folderAssignments[sessionId]!;
    }

    const sections = projectSessionOrganizationSections(serverId, projection);
    const sectionsById = new Map(sections.map(section => [section.address.sectionId, section]));
    const folderDisplayStatesByFolderKey: Record<string, HumanDisplayState> = {};
    const folders = Object.values(projection.foldersById)
        .filter((folder) => folder.archivedAt == null)
        .map((folder) => {
            const section = sectionsById.get(folder.folderId)!;
            const name = section.display.status === 'available' ? section.display.value.name : null;
            const workspace = readWorkspaceRef(folder.displayState, folder.display);
            mintFolderItemKey(folder.folderId);
            const folderKey = sessionFolderAddressKey({ serverId, folderId: folder.folderId });
            folderDisplayStatesByFolderKey[folderKey] = name
                ? { status: 'available', value: name }
                : section.display.status === 'locked'
                    ? section.display
                    : lockedUnreadable;
            return {
                id: folder.folderId,
                serverId,
                workspace: workspace ?? null,
                parentId: folder.parentFolderId,
                name: name ?? '',
                createdAt: folder.createdAt,
                updatedAt: folder.updatedAt,
                ...(folder.sortKey ? { sortKey: folder.sortKey } : {}),
                displayState: folderDisplayStatesByFolderKey[folderKey]!,
            };
        })
        .filter((folder): folder is NonNullable<typeof folder> => folder != null)
        .sort((a, b) => compareBySortKey(a, b)
            || a.name.localeCompare(b.name)
            || a.id.localeCompare(b.id));

    const sessionListGroupOrderV1: Record<string, string[]> = {};
    const sessionWorkspaceOrderV1: Record<string, string[]> = {};
    const seenGroupOrderByScope = new Map<string, Set<string>>();
    const seenWorkspaceOrderByScope = new Map<string, Set<string>>();
    const workspaceScopeKeyByRaw = new Map<string, string>();
    const workspaceLabelsV1: Record<string, HumanDisplayState> = {};
    const workspaceColorsV1: Record<string, SessionAppearanceColor> = {};
    const labelDisplayStatesByKey: Record<string, HumanDisplayState> = {};
    for (const entries of Object.values(projection.orderEntriesByScopeKey)) {
        const orderedEntries = [...entries].sort((a, b) => compareBySortKey(a, b) || a.itemKey.localeCompare(b.itemKey));
        for (let i = 0; i < orderedEntries.length; i += 1) {
            const entry = orderedEntries[i]!;
            if (entry.scopeKind === 'workspace') {
                const itemKey = normalizeWorkspaceItemKey(entry.itemKey);
                if (!itemKey) continue;
                let normalizedScopeKey = workspaceScopeKeyByRaw.get(entry.scopeKey);
                if (normalizedScopeKey === undefined) {
                    normalizedScopeKey = normalizeWorkspaceScopeKey(serverId, entry.scopeKey);
                    workspaceScopeKeyByRaw.set(entry.scopeKey, normalizedScopeKey);
                }
                appendOrderedValue(sessionWorkspaceOrderV1, seenWorkspaceOrderByScope, normalizedScopeKey, itemKey);
                continue;
            }
            if (entry.itemKind === 'folder') continue;
            const scopeKey = entry.scopeKind === 'pinned' ? PINNED_GROUP_KEY_V1 : entry.scopeKey.trim();
            const itemKey = entry.itemKind === 'session'
                ? mintSessionItemKey(entry.itemKey)
                : entry.itemKey.trim();
            if (scopeKey && itemKey) {
                appendOrderedValue(sessionListGroupOrderV1, seenGroupOrderByScope, scopeKey, itemKey);
            }
        }
    }
    for (const [labelKey, label] of Object.entries(projection.labelsByLabelKey)) {
        if (label.labelKind !== 'workspace' || label.archivedAt != null) continue;
        const displayLabel = readSessionOrganizationWorkspaceLabel(label);
        const color = readSessionAppearanceColorFromDisplay(label.display, label.displayState);
        labelDisplayStatesByKey[labelKey] = displayLabel || color
            ? { status: 'available', value: displayLabel ?? '' }
            : label.displayState.status === 'locked'
                ? label.displayState
                : lockedUnreadable;
        const scopeKey = label.scopeKey.trim();
        if (scopeKey) {
            if (color) workspaceColorsV1[scopeKey] = color;
            workspaceLabelsV1[scopeKey] =
                labelDisplayStatesByKey[labelKey]!;
        }
    }

    return {
        sections,
        sectionMemberSessionKeysBySectionKey: projectSessionSectionMembership(serverId, projection),
        sectionMembershipCompleteByServerId: { [serverId]: projection.folderAssignmentsComplete === true },
        pinnedSessionKeysV1,
        sessionFoldersV1: { v: 1, folders },
        sessionFolderAssignmentsBySessionKey,
        sessionTagIdsBySessionKey,
        sessionTagsV1,
        attentionStandingOverridesBySessionKey,
        sessionListGroupOrderV1: normalizeSessionOrganizationGroupOrder([], sessionListGroupOrderV1),
        sessionWorkspaceOrderV1,
        workspaceLabelsV1,
        workspaceColorsV1,
        workspaceColorsByServerId: { [serverId]: workspaceColorsV1 },
        folderDisplayStatesByFolderKey,
        labelDisplayStatesByKey,
        sessionTagDisplayStatesBySessionKey,
        orderItemAddressByItemKey,
    };
}

/**
 * Composes the canonical Home-local organization snapshots for one selected
 * multi-Home corpus. Session-owned facts are already qualified by
 * `buildSessionOrganizationListViewState`, so equal Home-local Session ids stay
 * distinct without introducing another store or merge cache.
 */
export function buildSessionOrganizationListViewStateForServers(params: Readonly<{
    serverIds: readonly string[];
    projectionsByServerId: Readonly<Record<string, SessionOrganizationProjection | null | undefined>>;
}>): SessionOrganizationListViewState {
    const states = [...new Set(params.serverIds.map((serverId) => serverId.trim()).filter(Boolean))]
        .map((serverId) => buildSessionOrganizationListViewState({
            serverId,
            projection: params.projectionsByServerId[serverId] ?? null,
        }));
    const mergeOrderedRecords = <T,>(
        records: readonly Readonly<Record<string, readonly T[] | undefined>>[],
    ): Record<string, readonly T[]> => {
        const result: Record<string, T[]> = {};
        for (const record of records) {
            for (const key in record) {
                if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
                const values = record[key];
                if (!values) continue;
                const bucket = Object.prototype.hasOwnProperty.call(result, key) ? result[key] : undefined;
                if (bucket) {
                    for (let i = 0; i < values.length; i += 1) bucket.push(values[i]!);
                } else {
                    result[key] = values.slice();
                }
            }
        }
        return result;
    };

    return {
        sections: states.flatMap(state => state.sections),
        sectionMemberSessionKeysBySectionKey: Object.assign({}, ...states.map(state => state.sectionMemberSessionKeysBySectionKey)),
        sectionMembershipCompleteByServerId: Object.assign({}, ...states.map(state => state.sectionMembershipCompleteByServerId)),
        pinnedSessionKeysV1: states.flatMap((state) => state.pinnedSessionKeysV1),
        sessionFoldersV1: {
            v: 1,
            folders: states.flatMap((state) => state.sessionFoldersV1.folders),
        },
        sessionFolderAssignmentsBySessionKey: Object.assign(
            {},
            ...states.map((state) => state.sessionFolderAssignmentsBySessionKey),
        ),
        sessionTagIdsBySessionKey: Object.assign({}, ...states.map(state => state.sessionTagIdsBySessionKey)),
        sessionTagsV1: Object.assign({}, ...states.map((state) => state.sessionTagsV1)),
        attentionStandingOverridesBySessionKey: Object.assign(
            {},
            ...states.map((state) => state.attentionStandingOverridesBySessionKey),
        ),
        sessionListGroupOrderV1: mergeOrderedRecords(states.map((state) => state.sessionListGroupOrderV1)),
        sessionWorkspaceOrderV1: mergeOrderedRecords(states.map((state) => state.sessionWorkspaceOrderV1)),
        workspaceLabelsV1: Object.assign({}, ...states.map((state) => state.workspaceLabelsV1)),
        workspaceColorsV1: Object.assign({}, ...states.map((state) => state.workspaceColorsV1)),
        workspaceColorsByServerId: Object.assign({}, ...states.map((state) => state.workspaceColorsByServerId)),
        folderDisplayStatesByFolderKey: Object.assign({}, ...states.map((state) => state.folderDisplayStatesByFolderKey)),
        labelDisplayStatesByKey: Object.assign({}, ...states.map((state) => state.labelDisplayStatesByKey)),
        sessionTagDisplayStatesBySessionKey: Object.assign(
            {},
            ...states.map((state) => state.sessionTagDisplayStatesBySessionKey),
        ),
        orderItemAddressByItemKey: Object.assign(
            {},
            ...states.map((state) => state.orderItemAddressByItemKey),
        ),
    };
}
