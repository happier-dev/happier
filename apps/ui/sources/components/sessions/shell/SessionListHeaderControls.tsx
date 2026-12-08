import React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import type { SessionListSearchOrigin } from './search/SessionListSearchBar';

const TAG_FILTER_ITEM_PREFIX = 'session-list-tag-filter:';
const stylesheet = StyleSheet.create({
    controls: {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 8,
    },
    iconButton: {
        width: 20,
        height: 24,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
    },
});

function stopPressEventPropagation(event: unknown): void {
    if (!event || typeof event !== 'object' || !('stopPropagation' in event)) return;
    const stopPropagation = (event as { stopPropagation?: () => void }).stopPropagation;
    if (typeof stopPropagation === 'function') {
        (event as { stopPropagation: () => void }).stopPropagation();
    }
}

function resolveTagFromItemId(itemId: string): string | null {
    if (!itemId.startsWith(TAG_FILTER_ITEM_PREFIX)) return null;
    const tag = itemId.slice(TAG_FILTER_ITEM_PREFIX.length);
    return tag.length > 0 ? tag : null;
}

/**
 * The primary section header's list controls. Search opens as the pinned bar above the list
 * (`SessionListSearchBar`), never as an input inside this recyclable row.
 */
export const SessionListHeaderControls = React.memo(function SessionListHeaderControls(props: Readonly<{
    allKnownTags: ReadonlyArray<string>;
    selectedTags: ReadonlyArray<string>;
    searchOpen: boolean;
    onSelectedTagsChange: (tags: string[]) => void;
    /** `origin` is the control search opened from, so the search bar can rise from it. */
    onSearchOpenChange: (open: boolean, origin?: SessionListSearchOrigin) => void;
    viewMenu: React.ReactNode;
}>) {
    const {
        allKnownTags,
        onSelectedTagsChange,
        searchOpen,
        selectedTags,
        onSearchOpenChange,
        viewMenu,
    } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const searchTriggerRef = React.useRef<React.ElementRef<typeof Pressable> | null>(null);
    const returnFocusOnCloseRef = React.useRef(false);
    const [tagMenuOpen, setTagMenuOpen] = React.useState(false);
    const iconColor = theme.colors.text.secondary;
    const activeIconColor = theme.colors.accent.blue;
    const selectedTagSet = React.useMemo(() => new Set(selectedTags), [selectedTags]);

    React.useEffect(() => {
        if (searchOpen || !returnFocusOnCloseRef.current) return;
        // The field that held focus is gone: hand focus back to the control that opened it.
        returnFocusOnCloseRef.current = false;
        searchTriggerRef.current?.focus?.();
    }, [searchOpen]);

    const handleToggleSearch = React.useCallback((event?: unknown) => {
        stopPressEventPropagation(event);
        returnFocusOnCloseRef.current = !searchOpen;
        if (searchOpen) onSearchOpenChange(false);
        else onSearchOpenChange(true, searchTriggerRef.current as SessionListSearchOrigin);
    }, [onSearchOpenChange, searchOpen]);

    const tagItems = React.useMemo((): DropdownMenuItem[] => allKnownTags.map((tag) => {
        const selected = selectedTagSet.has(tag);
        return {
            id: `${TAG_FILTER_ITEM_PREFIX}${tag}`,
            title: tag,
            icon: <Icon name="tag" size={14} color={selected ? activeIconColor : iconColor} />,
            rightElement: selected
                ? <Icon name="check" size={14} color={activeIconColor} />
                : null,
        };
    }), [activeIconColor, allKnownTags, iconColor, selectedTagSet]);

    const handleTagSelect = React.useCallback((itemId: string) => {
        const tag = resolveTagFromItemId(itemId);
        if (!tag) return;
        const nextTags = selectedTagSet.has(tag)
            ? selectedTags.filter((item) => item !== tag)
            : [...selectedTags, tag];
        onSelectedTagsChange(nextTags);
    }, [onSelectedTagsChange, selectedTagSet, selectedTags]);

    return (
        <View style={styles.controls}>
            <Pressable
                ref={searchTriggerRef}
                testID="session-list-search-trigger"
                accessibilityRole="button"
                accessibilityLabel={searchOpen ? t('common.close') : t('sessionsList.searchSessions')}
                accessibilityState={{ selected: searchOpen }}
                onPress={handleToggleSearch}
                hitSlop={8}
                style={styles.iconButton}
            >
                <Icon
                    name="magnifying-glass"
                    size={16}
                    color={searchOpen ? activeIconColor : iconColor}
                />
            </Pressable>
            {allKnownTags.length > 0 ? (
                <DropdownMenu
                    open={tagMenuOpen}
                    onOpenChange={setTagMenuOpen}
                    items={tagItems}
                    onSelect={handleTagSelect}
                    selectedId={selectedTags[0] ?? null}
                    placement="left"
                    variant="slim"
                    search={allKnownTags.length > 8}
                    searchPlaceholder={t('sessionTags.searchOrAddPlaceholder')}
                    closeOnSelect={false}
                    matchTriggerWidth={false}
                    maxWidthCap={220}
                    showCategoryTitles={false}
                    popoverPortalWebTarget="body"
                    trigger={({ toggle }) => (
                        <Pressable
                            testID="session-list-tag-filter-trigger"
                            accessibilityRole="button"
                            accessibilityLabel={t('sessionsList.filterByTags')}
                            onPress={(event) => {
                                stopPressEventPropagation(event);
                                toggle();
                            }}
                            hitSlop={8}
                            style={styles.iconButton}
                        >
                            <Icon
                                name="tag"
                                size={16}
                                color={selectedTags.length > 0 ? activeIconColor : iconColor}
                            />
                        </Pressable>
                    )}
                />
            ) : null}
            {viewMenu}
        </View>
    );
});
