import * as React from 'react';
import type { HappierSelectionActionBarAction } from '@happier-dev/plugin-ui/presentation';
import { NavigationPlacementCustomizer } from '@/components/ui/navigation/NavigationPlacementCustomizer';
import { NavigationPlacementTabMenu } from '@/components/ui/navigation/NavigationPlacementTabMenu';
import { useNavigationSurfacePlacement } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { t } from '@/text';
import { resolveSelectionBarActions, selectionBarPlacementItems } from './selectionBarPlacement';
import type { SelectionBarListType } from './selectionBarListTypes';
import { useUnistyles } from 'react-native-unistyles';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';

export function useSelectionBarPlacement(listType: SelectionBarListType, actions: readonly HappierSelectionActionBarAction[],
    renderPreview: (actions: readonly HappierSelectionActionBarAction[]) => React.ReactNode) {
    const address = React.useMemo(() => ({ selectionBar: listType }), [listType]);
    const { preferences } = useNavigationSurfacePlacement(address);
    // The held verb and its own box: the placement menu opens at that verb, not at the middle of the bar.
    const [held, setHeld] = React.useState<Readonly<{ id: string; anchor: Readonly<{ current: unknown }> }> | null>(null);
    const { theme } = useUnistyles();
    const shortcuts = React.use(KeyboardShortcutLabelsContext);
    const [overflowIds, setOverflowIds] = React.useState<readonly string[]>([]);
    const onLayoutChange = React.useCallback((layout: Readonly<{ overflow: readonly HappierSelectionActionBarAction[] }>) => {
        setOverflowIds(current => {
            const next = layout.overflow.map(action => action.id);
            return current.length === next.length && current.every((id, index) => id === next[index]) ? current : next;
        });
    }, []);
    const items = React.useMemo(() => selectionBarPlacementItems(actions, {
        overflowIds, inMenuLabel: t('navigationPlacement.inMenu'), shortcutLabels: shortcuts,
        iconColor: theme.colors.text.secondary, iconSize: ICON_SIZE.md,
    }), [actions, overflowIds, shortcuts, theme.colors.text.secondary]);
    const customize = React.useCallback(() => {
        Modal.show({ component: NavigationPlacementCustomizer, props: {
            surfaceId: `selectionBar:${listType}`, address, items,
            title: t('navigationPlacement.customizeBarTitle'), description: t('navigationPlacement.selectionBarDescription'),
            placementLabels: { pinned: t('navigationPlacement.inBar'), overflow: t('navigationPlacement.inMenu') },
            renderPreview: (value: Parameters<typeof resolveSelectionBarActions>[1]) => renderPreview(resolveSelectionBarActions(actions, value)),
        } });
    }, [address, items, listType, renderPreview, actions]);
    const resolvedActions = React.useMemo(() => [
        ...resolveSelectionBarActions(actions, preferences).map(action => ({ ...action,
            onLongPress: (anchor: Readonly<{ current: unknown }>) => setHeld({ id: action.id, anchor }),
        })),
        { id: 'customize-bar', label: t('navigationPlacement.customizeBar'), placement: 'menu' as const, separated: true,
            testID: 'selection-bar-customize', onPress: customize,
            renderIcon: (color: string, size: number) => <Icon name="sliders-horizontal" size={size} color={color} /> },
    ], [actions, preferences, customize]);
    const heldItem = held ? items.find(item => item.id === held.id) : undefined;
    const menu = held && heldItem ? <NavigationPlacementTabMenu testID="selection-bar-placement-menu" address={address}
        item={heldItem} preferences={preferences} open anchorRef={held.anchor}
        onOpenChange={open => { if (!open) setHeld(null); }} onCustomize={customize}
        // The customizer's own word for the menu (In ⋯) and the menu row that opens it.
        placementLabels={{ overflow: t('navigationPlacement.inMenu') }} customizeLabel={t('navigationPlacement.customizeBar')} /> : null;
    return { actions: resolvedActions, menu, onLayoutChange };
}
