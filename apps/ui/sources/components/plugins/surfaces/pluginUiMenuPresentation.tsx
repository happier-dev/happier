import type { PluginSurfaceActionControls } from './pluginSurfaceActionControls';
import * as React from 'react';
import { View } from 'react-native';
import type { MenuItem } from '@happier-dev/plugin-ui/components';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import { resolveHappierMenuContent, resolveHappierMenuRadioGroups, resolveHappierMarkColor } from '@happier-dev/plugin-ui/presentation';
import { useHappierUiTheme } from '@happier-dev/plugin-ui/environment';
import { DropdownMenu, type DropdownMenuItem, type DropdownMenuSubmenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { MenuRowValue } from '@/components/ui/lists/SelectableRow';
import { Avatar, Icon, TaskStatusGlyph, HappierStatusDot, Text } from '@happier-dev/plugin-ui/components';

type PopoverInput = Parameters<PluginUiPresentationHost['renderPopover']>[0];
type MenuInput = PopoverInput & Readonly<{ menu: NonNullable<PopoverInput['menu']> }>;
type MenuProjectionInput = Pick<MenuInput['menu'], 'items' | 'groups' | 'radioGroups' | 'showGroupLabels'>;

function projectMenu(menu: MenuProjectionInput, canCommitActions: boolean, theme: ReturnType<typeof useHappierUiTheme>) {
    const source = resolveHappierMenuContent(menu);
    const allItems: MenuItem[] = [];
    const collect = (items: readonly MenuItem[]) => {
        for (const item of items) {
            allItems.push(item);
            if (item.submenu) collect(item.submenu.items);
        }
    };
    collect(source.items);
    // IDs address leaf callbacks across the whole tree, and radio state stays public-menu controlled.
    const radioGroups = resolveHappierMenuRadioGroups({ items: resolveHappierMenuContent({ items: allItems }).items, radioGroups: menu.radioGroups ?? [] });
    const project = (item: MenuItem, category?: string): DropdownMenuItem => ({
        id: item.id,
        title: item.label,
        ...(item.identifier ? { identifier: true } : {}),
        subtitle: item.subtitle,
        disabledReason: item.disabledReason,
        disabled: item.disabled || Boolean(item.action && !canCommitActions),
        destructive: item.destructive,
        treeDepth: item.treeDepth,
        category,
        ...(item.taskStatus !== undefined ? { icon: <TaskStatusGlyph category={item.taskStatus} /> }
            : item.person !== undefined ? { icon: <View aria-hidden importantForAccessibility="no-hide-descendants">
                <Avatar name={item.person} accountId={item.personAccountId} size="small" testID="menu-item-face" />
            </View> }
            : item.swatch !== undefined ? { icon: <HappierStatusDot color={resolveHappierMarkColor(theme, item.swatch)} /> }
                : item.icon ? { icon: <Icon name={item.icon} size="small" tone={item.destructive ? 'danger' : 'secondary'} /> } : {}),
        ...(item.kind === 'checkbox' ? { checked: item.checked, multiSelect: true }
            : item.kind === 'radio' ? { checked: radioGroups.get(item.radioGroupId)?.selectedId === item.id } : {}),
        ...(item.keepMenuOpen ? { keepMenuOpen: true } : {}),
        ...(item.action?.accessibilityLabel === undefined ? {} : { accessibilityLabel: item.action.accessibilityLabel }),
        ...(item.price !== undefined ? {
            accessibilityLabel: item.action?.accessibilityLabel ?? [item.label, item.subtitle, item.price].filter(Boolean).join(' · '),
            rightElement: <Text variant="label" tone="neutral" value={item.price} numberOfLines={1} />,
        } : item.meta === undefined ? {} : {
            accessibilityLabel: item.action?.accessibilityLabel ?? [item.label, item.subtitle, item.meta].filter(Boolean).join(' · '),
            // A plugin row's value reads the way every menu row's does (variant B): right-aligned and muted.
            rightElement: <MenuRowValue value={item.meta} />,
        }),
        ...(item.submenu ? { submenu: projectSubmenu(item.submenu) } : {}),
    });
    const projectSubmenu = (submenu: NonNullable<MenuItem['submenu']>): DropdownMenuSubmenu => {
        const { content, readChoices } = submenu;
        return {
            items: submenu.items.map(child => project(child)),
            ...(readChoices ? {
                readChoices: () => {
                    const choices = readChoices();
                    resolveHappierMenuContent({ items: [...allItems, ...choices] });
                    return choices.map(child => project(child));
                },
            } : {}),
            title: submenu.title,
            ...(submenu.inPlace ? { inPlace: true as const } : {}),
            ...(submenu.search ? { search: true, searchPlaceholder: submenu.search.placeholder } : {}),
            ...(submenu.emptyLabel === undefined ? {} : { emptyLabel: submenu.emptyLabel }),
            ...(submenu.onOpen ? { onOpen: submenu.onOpen } : {}),
            ...(content ? { renderContent: (layout) => content({ close: () => layout.requestClose('selection'), maxHeight: layout.maxHeight }) } : {}),
        };
    };
    const items = [
        ...source.ungroupedEntries.map(entry => project(entry.item)),
        ...source.groups.flatMap(group => group.entries.map(entry => project(entry.item, group.accessibilityLabel))),
    ];
    // Each group heads its own section when it asks to (or when the menu titles every group); the others stay untitled.
    const titled = source.groups.filter(group => group.showLabel ?? menu.showGroupLabels === true);
    const categoryTitles = Object.fromEntries(titled.map(group => [group.accessibilityLabel, group.accessibilityLabel]));
    return { items, allItems, separateCategories: source.groups.length > 0, categoryTitles: titled.length > 0 ? categoryTitles : undefined };
}

/** Data projection only: DropdownMenu retains search, dismissal and submenu interaction. */
export function PluginUiMenuPresentation({ input, controls }: Readonly<{ input: MenuInput; controls?: PluginSurfaceActionControls }>): React.ReactElement {
    const theme = useHappierUiTheme();
    const menu = input.menu;
    const { items: menuItems, groups, radioGroups, showGroupLabels } = menu;
    const canCommitActions = controls !== undefined;
    const { items, allItems, separateCategories, categoryTitles } = React.useMemo(
        () => projectMenu({ items: menuItems, groups, radioGroups, showGroupLabels }, canCommitActions, theme),
        [menuItems, groups, radioGroups, showGroupLabels, canCommitActions, theme],
    );
    return <DropdownMenu open={input.open} onOpenChange={open => { if (!open) input.onRequestClose(); }}
        trigger={null} items={items} search={menu.search !== undefined} searchControl={menu.search}
        {...(menu.search?.placeholder === undefined ? {} : { searchPlaceholder: menu.search.placeholder })} matchTriggerWidth={input.width === 'anchor'}
        // A menu hangs from the edge facing the room it has, so a trailing trigger's menu (a Collection's funnel at the end
        // of its search field) stays over its own surface instead of running past it (R4-5); a leading one still hangs from
        // its start.
        placement={input.placement} popoverAnchorAlign="auto" popoverAnchorRef={input.anchorRef} popoverFocusReturnRef={input.focusReturnRef}
        popoverFollowScrollRef={input.followScrollRef} popoverAccessibilityLabel={input.sheet?.title ?? menu.accessibilityLabel}
        popoverSheetHeader={input.sheet?.header} popoverSheetFooter={input.sheet?.footer}
        {...(input.sheet ? { popoverPhonePresentation: 'sheet' as const } : {})}
        showCategoryTitles={categoryTitles !== undefined}
        {...(categoryTitles === undefined ? {} : { categoryTitles })}
        // A named group is its own section, parted from the rows above it as the package's Menu draws it (R16-D6).
        separateCategories={separateCategories}
        onSelect={id => {
            const item = allItems.find(item => item.id === id);
            if (item?.action) {
                if (controls) {
                    const signal = menu.getPreparationSignal?.();
                    void controls.commit(item.action, id, signal === undefined ? undefined : { signal });
                }
                return;
            }
            menu.onSelect(id, { anchorRef: input.anchorRef });
        }} />;
}
