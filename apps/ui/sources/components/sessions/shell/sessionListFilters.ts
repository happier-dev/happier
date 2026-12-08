import type { SessionListViewItem } from '@/sync/domains/state/storage';

import { sessionTagKey } from './sessionTagUtils';
import { isSessionListPrimaryHeaderKind } from './sessionListPrimaryHeader';

export type SessionListHeaderFilterInput = Readonly<{
    searchQuery: string;
    selectedTags: ReadonlyArray<string>;
    searchableTextBySessionKey: Readonly<Record<string, string>>;
    memoryMatchedSessionKeys?: ReadonlySet<string>;
}>;

export type SessionListHeaderFilterState = SessionListHeaderFilterInput & Readonly<{
    sessionTags: Readonly<Record<string, readonly string[]>>;
}>;

function normalizeSearchTokens(query: string): string[] {
    return query
        .trim()
        .toLocaleLowerCase()
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean);
}

function buildSessionKey(item: Extract<SessionListViewItem, { type: 'session' }>): string | null {
    const serverId = String(item.serverId ?? '').trim();
    const sessionId = String(item.session?.id ?? '').trim();
    if (!serverId || !sessionId) return null;
    return sessionTagKey(serverId, sessionId);
}

function sessionMatchesSelectedTags(
    sessionKey: string | null,
    selectedTags: ReadonlySet<string>,
    sessionTags: Readonly<Record<string, readonly string[]>>,
): boolean {
    if (selectedTags.size === 0) return true;
    if (!sessionKey) return false;
    const tags = sessionTags[sessionKey] ?? [];
    return tags.some((tag) => selectedTags.has(tag));
}

function appendSearchText(parts: string[], value: string | null | undefined): void {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed.length > 0) parts.push(trimmed);
}

function buildSessionSearchText(
    item: Extract<SessionListViewItem, { type: 'session' }>,
    sessionKey: string | null,
    searchableTextBySessionKey: Readonly<Record<string, string>>,
): string {
    const metadata = item.session.metadata;
    const parts: string[] = [];
    appendSearchText(parts, item.session.id);
    appendSearchText(parts, metadata?.name);
    appendSearchText(parts, metadata?.summaryText);
    appendSearchText(parts, metadata?.path);
    appendSearchText(parts, metadata?.host);
    appendSearchText(parts, metadata?.machineId);
    appendSearchText(parts, sessionKey ? searchableTextBySessionKey[sessionKey] : undefined);
    return parts.join('\n').toLocaleLowerCase();
}

function textMatchesSearchTokens(searchText: string, searchTokens: ReadonlyArray<string>): boolean {
    if (searchTokens.length === 0) return true;
    if (!searchText) return false;
    const haystack = searchText.toLocaleLowerCase();
    return searchTokens.every((token) => haystack.includes(token));
}

/** The session list's one query match: every whitespace-separated term appears, ignoring case. */
export function matchesSessionListSearchQuery(searchText: string, query: string): boolean {
    return textMatchesSearchTokens(searchText, normalizeSearchTokens(query));
}

function sessionMatchesSearch(
    item: Extract<SessionListViewItem, { type: 'session' }>,
    sessionKey: string | null,
    searchTokens: ReadonlyArray<string>,
    searchableTextBySessionKey: Readonly<Record<string, string>>,
    memoryMatchedSessionKeys: ReadonlySet<string> | null | undefined,
): boolean {
    if (searchTokens.length === 0) return true;
    if (sessionKey && memoryMatchedSessionKeys?.has(sessionKey)) return true;
    return textMatchesSearchTokens(buildSessionSearchText(item, sessionKey, searchableTextBySessionKey), searchTokens);
}

export function hasActiveSessionListHeaderFilters(input: Pick<SessionListHeaderFilterInput, 'searchQuery' | 'selectedTags'> | null | undefined): boolean {
    if (!input) return false;
    return input.searchQuery.trim().length > 0 || input.selectedTags.length > 0;
}

function isPrimarySessionListHeader(item: Extract<SessionListViewItem, { type: 'header' }>): boolean {
    return isSessionListPrimaryHeaderKind(item.headerKind);
}

function ensureHeaderIncludedInOriginalOrder(
    items: ReadonlyArray<SessionListViewItem>,
    result: ReadonlyArray<SessionListViewItem>,
    header: Extract<SessionListViewItem, { type: 'header' }>,
): SessionListViewItem[] {
    const resultSet = new Set(result);
    return items.filter((item) => item === header || resultSet.has(item));
}

export function filterSessionListItemsForHeaderControls(
    items: ReadonlyArray<SessionListViewItem>,
    input: SessionListHeaderFilterState,
): SessionListViewItem[] {
    if (!hasActiveSessionListHeaderFilters(input)) return items as SessionListViewItem[];

    const searchTokens = normalizeSearchTokens(input.searchQuery);
    const selectedTags = new Set(input.selectedTags);
    const result: SessionListViewItem[] = [];
    type Header = Extract<SessionListViewItem, { type: 'header' }>;
    const openHeaders: Array<{ header: Header; level: number; shown: boolean }> = [];
    const closeHeadersFrom = (level: number) => {
        while (openHeaders.length > 0 && openHeaders[openHeaders.length - 1]!.level >= level) {
            openHeaders.pop();
        }
    };
    let fallbackHeader: Extract<SessionListViewItem, { type: 'header' }> | null = null;
    let resultHasPrimaryHeader = false;

    for (const item of items) {
        if (item.type === 'header') {
            if (isPrimarySessionListHeader(item)) {
                fallbackHeader ??= item;
                openHeaders.length = 0;
                openHeaders.push({ header: item, level: -1, shown: false });
            } else {
                const level = item.headerKind === 'folder' ? 1 + (item.depth ?? 0) : 0;
                closeHeadersFrom(level);
                openHeaders.push({ header: item, level, shown: false });
            }
            continue;
        }

        // Child folders are emitted before their parent's own sessions.
        closeHeadersFrom((item.groupKind === 'pinned' ? 0 : item.folderDepth ?? 0) + 1);
        const key = buildSessionKey(item);
        if (
            !sessionMatchesSelectedTags(key, selectedTags, input.sessionTags)
            || !sessionMatchesSearch(item, key, searchTokens, input.searchableTextBySessionKey, input.memoryMatchedSessionKeys)
        ) {
            continue;
        }

        for (const open of openHeaders) {
            if (open.shown) continue;
            open.shown = true;
            if (isPrimarySessionListHeader(open.header)) resultHasPrimaryHeader = true;
            result.push(open.header);
        }
        result.push(item);
    }

    // Every primary header carries the list controls (tags, view options, search). Keep the first one
    // when no result does, so a filter that matches nothing can still be changed.
    if (resultHasPrimaryHeader || !fallbackHeader) return result;
    if (result.length === 0) return [fallbackHeader];
    return ensureHeaderIncludedInOriginalOrder(items, result, fallbackHeader);
}
