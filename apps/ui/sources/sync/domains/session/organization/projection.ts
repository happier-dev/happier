import {
    buildSessionOrganizationLabelKey,
    buildSessionOrganizationOrderScopeKey,
    buildSessionOrganizationSessionKey,
    buildSessionOrganizationServerKey,
} from './keys';
import type {
    NormalizedSessionOrganizationState,
    SessionOrganizationProjection,
    UiSessionOrganizationFolder,
    UiSessionOrganizationLabel,
    UiSessionOrganizationTag,
    UiSessionOrganizationSessionAppearance,
} from './types';
import { readSessionAppearanceColorFromDisplay, type SessionAppearanceColor } from './appearanceColor';
import type {
    SessionAttentionStanding} from '@happier-dev/protocol/sessions/organization/standings';
import type {
    SessionOrganizationOrderEntry} from '@happier-dev/protocol/sessions/organization/ordering';
import type {
    SessionOrganizationPin,
} from '@happier-dev/protocol/sessions/organization/pins';

let cachedOrgCollatorCtor: typeof Intl.Collator | undefined;
let cachedOrgCollator: Intl.Collator | null = null;
function compareLocaleStrings(a: string, b: string): number {
    const CollatorCtor = typeof Intl !== 'undefined' ? Intl.Collator : undefined;
    if (typeof CollatorCtor !== 'function') {
        if (cachedOrgCollatorCtor !== undefined) {
            cachedOrgCollatorCtor = undefined;
            cachedOrgCollator = null;
        }
        return a.localeCompare(b);
    }
    if (cachedOrgCollatorCtor !== CollatorCtor) {
        cachedOrgCollatorCtor = CollatorCtor;
        cachedOrgCollator = new CollatorCtor();
    }
    return cachedOrgCollator ? cachedOrgCollator.compare(a, b) : a.localeCompare(b);
}

function compareNullableSortKey(a: string | null, b: string | null): number {
    if (a && b) return compareLocaleStrings(a, b);
    if (a) return -1;
    if (b) return 1;
    return 0;
}

export function projectSessionOrganizationFolders(
    foldersByFolderKey: Readonly<Record<string, UiSessionOrganizationFolder>>,
    serverId: string,
): Record<string, UiSessionOrganizationFolder> {
    const trimmedServerId = serverId.trim();
    const serverTuplePrefix = `[${JSON.stringify(trimmedServerId)},`;
    const folders: Array<[string, UiSessionOrganizationFolder]> = [];
    for (const key in foldersByFolderKey) {
        if (!key.startsWith(serverTuplePrefix) || !Object.hasOwn(foldersByFolderKey, key)) continue;
        const folder = foldersByFolderKey[key]!;
        if (key === buildSessionOrganizationServerKey(trimmedServerId, folder.folderId)) {
            folders.push([folder.folderId, folder]);
        }
    }
    return Object.fromEntries(folders);
}

export function buildSessionOrganizationProjection(
    state: NormalizedSessionOrganizationState,
    serverId: string,
): SessionOrganizationProjection {
    const trimmedServerId = String(serverId).trim();
    const serverTuplePrefix = `[${JSON.stringify(trimmedServerId)},`;

    const pinsBySessionId: Record<string, SessionOrganizationPin> = {};
    const foldersById = projectSessionOrganizationFolders(state.foldersByFolderKey, trimmedServerId);
    const folderAssignmentsBySessionId: Record<string, string | null> = {};
    const tagsById: Record<string, UiSessionOrganizationTag> = {};
    const tagAssignmentsBySessionId: Record<string, readonly string[]> = {};
    const attentionStandingsBySessionId: Record<string, SessionAttentionStanding> = {};
    const appearancesBySessionId: Record<string, SessionAppearanceColor> = {};
    const sessionAppearancesBySessionId: Record<string, UiSessionOrganizationSessionAppearance> = {};
    const orderEntriesByScopeKey: Record<string, readonly SessionOrganizationOrderEntry[]> = {};
    const labelsByLabelKey: Record<string, UiSessionOrganizationLabel> = {};

    const pinsRecord = state.pinsBySessionKey;
    for (const key in pinsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(pinsRecord, key)) continue;
        const pin = pinsRecord[key]!;
        if (key === buildSessionOrganizationSessionKey(trimmedServerId, pin.sessionId)) {
            pinsBySessionId[pin.sessionId] = pin;
        }
    }
    const folderAssignmentsRecord = state.folderAssignmentsBySessionKey;
    for (const key in folderAssignmentsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(folderAssignmentsRecord, key)) continue;
        const assignment = folderAssignmentsRecord[key]!;
        if (key === buildSessionOrganizationSessionKey(trimmedServerId, assignment.sessionId)) {
            folderAssignmentsBySessionId[assignment.sessionId] = assignment.folderId;
        }
    }
    const tagsRecord = state.tagsByTagKey;
    for (const key in tagsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(tagsRecord, key)) continue;
        const tag = tagsRecord[key]!;
        if (key === buildSessionOrganizationServerKey(trimmedServerId, tag.tagId)) {
            tagsById[tag.tagId] = tag;
        }
    }
    const tagAssignmentsRecord = state.tagAssignmentsBySessionKey;
    for (const key in tagAssignmentsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(tagAssignmentsRecord, key)) continue;
        const assignment = tagAssignmentsRecord[key]!;
        if (key === buildSessionOrganizationSessionKey(trimmedServerId, assignment.sessionId)) {
            tagAssignmentsBySessionId[assignment.sessionId] = assignment.tagIds;
        }
    }
    const standingsRecord = state.attentionStandingsBySessionKey;
    for (const key in standingsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(standingsRecord, key)) continue;
        const standing = standingsRecord[key]!;
        if (key === buildSessionOrganizationSessionKey(trimmedServerId, standing.sessionId)) {
            attentionStandingsBySessionId[standing.sessionId] = standing;
        }
    }
    const appearancesRecord = state.appearancesBySessionKey;
    for (const key in appearancesRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(appearancesRecord, key)) continue;
        const appearance = appearancesRecord[key]!;
        if (key !== buildSessionOrganizationSessionKey(trimmedServerId, appearance.sessionId)) continue;
        sessionAppearancesBySessionId[appearance.sessionId] = appearance;
        const color = readSessionAppearanceColorFromDisplay(appearance.display, appearance.displayState);
        if (color) appearancesBySessionId[appearance.sessionId] = color;
    }
    const orderEntriesRecord = state.orderEntriesByScopeKey;
    for (const key in orderEntriesRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(orderEntriesRecord, key)) continue;
        const entries = orderEntriesRecord[key]!;
        const firstEntry = entries[0];
        if (!firstEntry) continue;
        const exactKey = buildSessionOrganizationOrderScopeKey({
            serverId: trimmedServerId,
            scopeKind: firstEntry.scopeKind,
            scopeKey: firstEntry.scopeKey,
        });
        if (key === exactKey) {
            orderEntriesByScopeKey[exactKey] = entries;
        }
    }
    const labelsRecord = state.labelsByLabelKey;
    for (const key in labelsRecord) {
        if (!key.startsWith(serverTuplePrefix) || !Object.prototype.hasOwnProperty.call(labelsRecord, key)) continue;
        const label = labelsRecord[key]!;
        const exactKey = buildSessionOrganizationLabelKey({
            serverId: trimmedServerId,
            labelKind: label.labelKind,
            scopeKey: label.scopeKey,
        });
        if (key === exactKey) {
            labelsByLabelKey[exactKey] = label;
        }
    }

    const sortedPins = Object.values(pinsBySessionId)
        .sort((a, b) => compareNullableSortKey(a.sortKey, b.sortKey) || a.pinnedAt - b.pinnedAt || compareLocaleStrings(a.sessionId, b.sessionId))
        .map((pin) => pin.sessionId);
    const pinnedOrderKey = buildSessionOrganizationOrderScopeKey({ serverId: trimmedServerId, scopeKind: 'pinned', scopeKey: 'pins' });
    const orderedPinSessionIds = [...new Set([
        ...(orderEntriesByScopeKey[pinnedOrderKey] ?? [])
            .filter(entry => entry.itemKind === 'session' && pinsBySessionId[entry.itemKey] !== undefined)
            .sort((a, b) => compareNullableSortKey(a.sortKey, b.sortKey) || compareLocaleStrings(a.itemKey, b.itemKey))
            .map(entry => entry.itemKey),
        ...sortedPins,
    ])];

    return {
        schemaVersion: state.schemaVersionByServerId[serverId] ?? null,
        version: state.snapshotVersionByServerId[serverId] ?? null,
        folderAssignmentsComplete: state.folderAssignmentsCompleteByServerId?.[serverId] === true,
        orderedPinSessionIds,
        pinnedSessionIds: orderedPinSessionIds.filter(sessionId => pinsBySessionId[sessionId]?.listPinned === true),
        railPinnedSessionIds: orderedPinSessionIds.filter(sessionId => pinsBySessionId[sessionId]?.railPinned === true),
        pinsBySessionId,
        foldersById,
        folderAssignmentsBySessionId,
        tagsById,
        tagAssignmentsBySessionId,
        attentionStandingsBySessionId,
        appearancesBySessionId,
        sessionAppearancesBySessionId,
        sessionAppearancesSupported: state.sessionAppearancesSupportedByServerId[serverId] === true,
        orderEntriesByScopeKey,
        labelsByLabelKey,
    };
}

/**
 * Qualifies and deduplicates a mounted-Home projection set while leaving the
 * actual projection cache/selector with its canonical store owner.
 */
export function buildSessionOrganizationProjections(
    serverIds: readonly string[],
    readProjection: (serverId: string) => SessionOrganizationProjection,
): Readonly<Record<string, SessionOrganizationProjection>> {
    const result: Record<string, SessionOrganizationProjection> = {};
    for (const rawServerId of serverIds) {
        const serverId = String(rawServerId ?? '').trim();
        if (!serverId || Object.prototype.hasOwnProperty.call(result, serverId)) continue;
        result[serverId] = readProjection(serverId);
    }
    return result;
}
