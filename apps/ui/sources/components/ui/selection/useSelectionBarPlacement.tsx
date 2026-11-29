import * as React from 'react';
import { View } from 'react-native';
import type { HappierSelectionActionBarAction } from '@happier-dev/plugin-ui/presentation';
import { NavigationPlacementCustomizer } from '@/components/ui/navigation/NavigationPlacementCustomizer';
import { NavigationPlacementTabMenu } from '@/components/ui/navigation/NavigationPlacementTabMenu';
import { useNavigationSurfacePlacement } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { t } from '@/text';
import { resolveSelectionBarActions, selectionBarPlacementItems } from './selectionBarPlacement';
import type { SelectionBarListType } from './selectionBarListTypes';

export function useSelectionBarPlacement(listType: SelectionBarListType, actions: readonly HappierSelectionActionBarAction[]) {
    const address = React.useMemo(() => ({ selectionBar: listType }), [listType]);
    const { preferences } = useNavigationSurfacePlacement(address);
    const anchorRef = React.useRef<View>(null);
    const [heldId, setHeldId] = React.useState<string | null>(null);
    const items = React.useMemo(() => selectionBarPlacementItems(actions), [actions]);
    const customize = React.useCallback(() => {
        Modal.show({ component: NavigationPlacementCustomizer, props: {
            surfaceId: 'sessionHeader', address, items,
            title: t('navigationPlacement.customizeBarTitle'), description: t('navigationPlacement.selectionBarDescription'),
            placementLabels: { pinned: t('navigationPlacement.inBar'), overflow: t('navigationPlacement.inMenu') },
        } });
    }, [address, items]);
    const resolvedActions = React.useMemo(() => [
        ...resolveSelectionBarActions(actions, preferences).map(action => ({ ...action,
            onLongPress: () => setHeldId(action.id),
        })),
        { id: 'customize-bar', label: t('navigationPlacement.customizeBar'), placement: 'menu' as const,
            testID: 'selection-bar-customize', onPress: customize,
            renderIcon: (color: string, size: number) => <Icon name="sliders-horizontal" size={size} color={color} /> },
    ], [actions, preferences, customize]);
    const heldItem = items.find(item => item.id === heldId);
    const menu = heldItem ? <NavigationPlacementTabMenu testID="selection-bar-placement-menu" address={address}
        item={heldItem} preferences={preferences} open anchorRef={anchorRef}
        onOpenChange={open => { if (!open) setHeldId(null); }} onCustomize={customize}
        // The customizer's own word for the menu (In ⋯) and the menu row that opens it.
        placementLabels={{ overflow: t('navigationPlacement.inMenu') }} customizeLabel={t('navigationPlacement.customizeBar')} /> : null;
    return { actions: resolvedActions, anchorRef, menu };
}
