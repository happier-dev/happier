import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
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
    const [widthFoldedIds, setWidthFoldedIds] = React.useState<readonly string[]>([]);
    const barWidth = React.useRef<number | undefined>(undefined);
    const onContainerLayout = React.useCallback((event: LayoutChangeEvent) => {
        barWidth.current = event.nativeEvent.layout.width;
    }, []);
    const onLayoutChange = React.useCallback((layout: Readonly<{ overflow: readonly HappierSelectionActionBarAction[] }>) => {
        setWidthFoldedIds(current => {
            const next = layout.overflow.filter(action => action.placement !== 'menu').map(action => action.id);
            return current.length === next.length && current.every((id, index) => id === next[index]) ? current : next;
        });
    }, []);
    const items = React.useMemo(() => selectionBarPlacementItems(actions, {
        widthFoldedIds, narrowLabel: t('navigationPlacement.selectionBarNarrow'), shortcutLabels: shortcuts,
        iconColor: theme.colors.text.secondary, iconSize: ICON_SIZE.md,
    }), [actions, widthFoldedIds, shortcuts, theme.colors.text.secondary]);
    const customize = React.useCallback(() => {
        Modal.show({ component: NavigationPlacementCustomizer, props: {
            surfaceId: `selectionBar:${listType}`, address, items,
            title: t('navigationPlacement.customizeSelectionBarTitle', { surface: t(`navigationPlacement.selectionBarSurfaces.${listType}`) }),
            description: t('navigationPlacement.selectionBarDescription'),
            placementLabels: { pinned: t('navigationPlacement.inBar'), overflow: t('navigationPlacement.inMenu') },
            renderPreview: (value: Parameters<typeof resolveSelectionBarActions>[1]) => <View style={{ width: barWidth.current, maxWidth: '100%' }}>
                {renderPreview([...resolveSelectionBarActions(actions, value), customizeBarAction(() => {})])}
            </View>,
        } });
    }, [address, items, listType, renderPreview, actions]);
    const resolvedActions = React.useMemo(() => [
        ...resolveSelectionBarActions(actions, preferences).map(action => ({ ...action,
            onLongPress: (anchor: Readonly<{ current: unknown }>) => setHeld({ id: action.id, anchor }),
            hintHidden: held?.id === action.id,
        })),
        customizeBarAction(customize),
    ], [actions, preferences, customize, held?.id]);
    const heldItem = held ? items.find(item => item.id === held.id) : undefined;
    const menu = held && heldItem ? <NavigationPlacementTabMenu testID="selection-bar-placement-menu" address={address}
        item={heldItem} preferences={preferences} open anchorRef={held.anchor}
        onOpenChange={open => { if (!open) setHeld(null); }} onCustomize={customize}
        // The customizer's own word for the menu (In ⋯) and the menu row that opens it.
        placementLabels={{ overflow: t('navigationPlacement.inMenu') }} customizeLabel={t('navigationPlacement.customizeBar')} /> : null;
    return { actions: resolvedActions, menu, onLayoutChange, onContainerLayout };
}

function customizeBarAction(onPress: () => void): HappierSelectionActionBarAction {
    return { id: 'customize-bar', label: t('navigationPlacement.customizeBar'), placement: 'menu', separated: true,
        testID: 'selection-bar-customize', onPress,
        renderIcon: (color, size) => <Icon name="sliders-horizontal" size={size} color={color} /> };
}
