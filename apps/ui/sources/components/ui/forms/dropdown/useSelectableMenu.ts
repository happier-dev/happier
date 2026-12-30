import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TextInput } from 'react-native';
import type { SelectableMenuCategory, SelectableMenuItem, SelectableMenuItemSource } from './selectableMenuTypes';
import { t } from '@/text';
import {
    matchesHappierMenuQuery,
    useHappierMenuInteraction,
} from '@happier-dev/plugin-ui/presentation';

/**
 * Items that name no category form one untitled group: a menu never invents a heading ("General",
 * "Results") the caller did not write.
 */
function groupByCategory(
    items: ReadonlyArray<SelectableMenuItem>,
    /** When given, only the groups named here are titled; every other key still keeps its own section. */
    titles?: Readonly<Record<string, string>>,
): SelectableMenuCategory[] {
    const grouped = new Map<string, SelectableMenuItem[]>();
    for (const item of items) {
        const category = item.category || '';
        const group = grouped.get(category);
        if (group) group.push(item);
        else grouped.set(category, [item]);
    }

    return Array.from(grouped, ([title, groupedItems]) => ({
        // The title is the grouping key above, so it is also the section's identity: no two sections can share a React key.
        id: title || '__uncategorized__',
        title: titles ? (Object.hasOwn(titles, title) ? titles[title] ?? '' : '') : title,
        items: groupedItems,
    }));
}

export const CREATE_ITEM_ID = '__create__';

export function useSelectableMenu(params: {
    items: ReadonlyArray<SelectableMenuItem>;
    itemSource?: SelectableMenuItemSource;
    onRequestClose: () => void;
    initialSelectedId?: string | null;
    onCreateItem?: ((query: string) => void) | null;
    shouldShowCreateItem?: (query: string) => boolean;
    createItemFactory?: ((query: string) => Omit<SelectableMenuItem, 'id'>) | null;
    /**
     * When true, the menu can start with no highlighted item (`selectedIndex = -1`).
     * This is useful for touch-first context menus on native where an initial highlight
     * reads as a "selected" row even before the user interacts.
     */
    allowEmptySelection?: boolean;
    /** Use shared prefix navigation when no search input owns typed text. */
    enableTypeahead?: boolean;
    onKeyboardSelectionChange?: (index: number) => void;
    /** Clears transient prefix navigation state while the controlled menu is closed. */
    open?: boolean;
    /** Titles for the named category keys; other categories stay untitled sections. */
    categoryTitles?: Readonly<Record<string, string>>;
    /** The caller owns the query when searching a directory beyond the loaded rows. */
    searchControl?: Readonly<{ value: string; onValueChange(value: string): void; filter?: false }>;
}) {
    const [localSearchQuery, setLocalSearchQuery] = useState('');
    const [highlightOrigin, setHighlightOrigin] = useState<'opening' | 'keyboard' | 'pointer'>('opening');
    const searchQuery = params.searchControl?.value ?? localSearchQuery;
    const onSearchChange = params.searchControl?.onValueChange;
    const filter = params.searchControl?.filter !== false;
    // A closed menu forgets its own query, so it reopens on the whole list (a caller-owned query stays the caller's).
    useEffect(() => {
        if (params.open === false) {
            setLocalSearchQuery('');
            setHighlightOrigin('opening');
        }
    }, [params.open]);
    const inputRef = useRef<TextInput>(null);

    const allItemsRaw = useMemo(() => params.items, [params.items]);

    const filteredCategories = useMemo((): SelectableMenuCategory[] => {
        const query = searchQuery.trim().toLowerCase();

        if (!filter || !query) {
            return groupByCategory(allItemsRaw, params.categoryTitles);
        }

        // Rows whose title matches lead; rows found only by their description follow, each in source order.
        const titleMatches: SelectableMenuItem[] = [];
        const descriptionMatches: SelectableMenuItem[] = [];
        const exits: SelectableMenuItem[] = [];
        for (const item of allItemsRaw) {
            if (item.keepWhileSearching) exits.push(item);
            else if (matchesHappierMenuQuery({ label: item.title, query })) titleMatches.push(item);
            else if (matchesHappierMenuQuery({ label: '', description: item.subtitle, query })
                || (item.searchText !== undefined && matchesHappierMenuQuery({ label: item.searchText, query }))) descriptionMatches.push(item);
        }
        const filtered = [...titleMatches, ...descriptionMatches, ...exits];

        const categories = groupByCategory(filtered, params.categoryTitles);
        const queryText = searchQuery.trim();
        if (params.onCreateItem && (params.shouldShowCreateItem?.(queryText) ?? filtered.length === 0)) {
            const createItem = params.createItemFactory
                ? params.createItemFactory(queryText)
                : { title: `${t('dropdown.createItem.prefix')} "${queryText}"` };
            categories.push({
                id: '__create_category__',
                title: '',
                items: [{ id: CREATE_ITEM_ID, ...createItem }],
            });
        }
        return categories;
    }, [allItemsRaw, filter, params.categoryTitles, params.createItemFactory, params.onCreateItem, params.shouldShowCreateItem, searchQuery]);

    const { allItems, itemIndexById } = useMemo(() => {
        const allItems = filteredCategories.flatMap((c) => c.items);
        // A source's unfiltered order is already indexed. A query owns only its matching rows.
        const itemIndexById = params.itemSource
            ? new Map(allItems.map((item, index) => [item.id, index]))
            : undefined;
        return { allItems, itemIndexById };
    }, [filteredCategories, params.itemSource?.indexById, searchQuery]);
    const getItemLabel = useCallback((item: SelectableMenuItem) => item.title, []);
    // A run of swatches is one keyboard row: Left/Right move along it, Up/Down step past it.
    const getItemRowGroup = useCallback((item: SelectableMenuItem) => (item.swatch ? `swatch:${item.swatch.group ?? ''}` : null), []);
    const onKeyboardSelectionChange = params.onKeyboardSelectionChange;
    const selectFromKeyboard = useCallback((index: number) => {
        setHighlightOrigin('keyboard');
        onKeyboardSelectionChange?.(index);
    }, [onKeyboardSelectionChange]);
    const {
        selectedIndex,
        setSelectedIndex,
        handleKeyPress,
    } = useHappierMenuInteraction({
        items: allItems,
        itemIndexById,
        open: params.open,
        initialSelectedId: params.initialSelectedId,
        allowEmptySelection: params.allowEmptySelection,
        enableTypeahead: params.enableTypeahead,
        onKeyboardSelectionChange: selectFromKeyboard,
        // Filtering is this adapter's concern; the portable owner performs the reset. Only a new query resets the
        // highlight: rows that arrive or change while the menu is open (discovered models, a spinner) keep the
        // highlighted row, so the list never jumps back to the selection under the pointer.
        resetKey: searchQuery,
        onRequestClose: params.onRequestClose,
        getItemLabel,
        getItemRowGroup,
    });

    const handleSearchChange = useCallback((text: string) => {
        if (onSearchChange) onSearchChange(text);
        else setLocalSearchQuery(text);
    }, [onSearchChange]);

    const selectFromPointer = useCallback((index: number) => {
        setHighlightOrigin('pointer');
        setSelectedIndex(index);
    }, [setSelectedIndex]);
    // Opening reveals the current choice. Keyboard navigation follows the highlight,
    // while pointer hover can highlight a passing row without moving the viewport.
    const highlightedId = allItems[selectedIndex]?.id ?? null;
    const scrollTargetId = params.open !== false && (highlightOrigin === 'keyboard'
        || (highlightOrigin === 'opening' && highlightedId === params.initialSelectedId))
        ? highlightedId : null;

    return {
        searchQuery,
        selectedIndex,
        scrollTargetId,
        filteredCategories,
        allItems,
        inputRef,
        handleSearchChange,
        handleKeyPress,
        setSelectedIndex: selectFromPointer,
        itemSource: params.itemSource,
    };
}
