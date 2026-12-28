import type { InboxItem } from './inboxItems';
import { createInboxItemRoute, type InboxItemFocus } from './inboxItemFocus';

/** The one identity a selection is matched by: the address the Inbox route carries (`?item=`). */
export function readInboxItemSelectionKey(focus: InboxItemFocus | null): string | null {
    return focus ? createInboxItemRoute(focus).params.item : null;
}

type SelectionItem = Pick<InboxItem, 'focus'> & { source: Pick<InboxItem['source'], 'kind'> };

function preferInboxSelectionItem(candidate: SelectionItem, previous: SelectionItem): boolean {
    return candidate.focus.kind === 'session' && candidate.source.kind === 'session' && previous.source.kind !== 'session';
}

/** Prefer the actual Session when a Workflow row mirrors its focus during a wait. */
export function findInboxItemForFocus<T extends SelectionItem>(
    items: readonly T[], focus: InboxItemFocus | null,
): T | undefined {
    const target = readInboxItemSelectionKey(focus);
    if (target === null || !focus) return undefined;
    let selected: T | undefined;
    for (const item of items) {
        if (item.focus.id !== focus.id || item.focus.kind !== focus.kind || readInboxItemSelectionKey(item.focus) !== target) continue;
        if (!selected || preferInboxSelectionItem(item, selected)) selected = item;
        if (focus.kind !== 'session' || selected.source.kind === 'session') break;
    }
    return selected;
}

/** Preserve the visible order of each destination, including when a later row is its actionable Session. */
export function selectDistinctInboxItems<T extends SelectionItem>(items: readonly T[], excluding?: InboxItemFocus | null): T[] {
    const excludedKey = readInboxItemSelectionKey(excluding ?? null);
    const destinations = new Map<string, T>();
    for (const item of items) {
        const key = readInboxItemSelectionKey(item.focus)!;
        if (key === excludedKey) continue;
        const previous = destinations.get(key);
        if (!previous || preferInboxSelectionItem(item, previous)) destinations.set(key, item);
    }
    return [...destinations.values()];
}

export function moveInboxItem<T extends SelectionItem>(
    items: readonly T[], focus: InboxItemFocus | null, direction: -1 | 1,
): T | null {
    if (items.length === 0) return null;
    const destinations = selectDistinctInboxItems(items);
    const selected = findInboxItemForFocus(destinations, focus);
    const index = selected ? destinations.indexOf(selected) : -1;
    if (index < 0) return direction === 1 ? destinations[0]! : destinations[destinations.length - 1]!;
    return destinations[Math.max(0, Math.min(destinations.length - 1, index + direction))]!;
}
