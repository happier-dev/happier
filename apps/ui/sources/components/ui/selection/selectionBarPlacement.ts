import type { HappierSelectionActionBarAction } from '@happier-dev/plugin-ui/presentation';
import { resolveNavigationPlacements, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';

type SelectionBarPlacementItem = HappierSelectionActionBarAction & Readonly<{
    title: string;
    glyph: ReturnType<HappierSelectionActionBarAction['renderIcon']> | undefined;
    placementNote: string | undefined;
    defaultPlacement: 'overflow' | 'pinned';
    allowedPlacements: readonly ['pinned', 'overflow'];
}>;

export function selectionBarPlacementItems(actions: readonly HappierSelectionActionBarAction[], presentation?: Readonly<{
    shortcutLabels: Readonly<Record<string, string | undefined>>;
    iconColor: string;
    iconSize: number;
}>): SelectionBarPlacementItem[] {
    return actions.map(action => ({ ...action, title: action.label,
        glyph: presentation ? action.renderIcon(presentation.iconColor, presentation.iconSize) : undefined,
        placementNote: presentation ? [
            action.shortcutCommandId ? presentation.shortcutLabels[action.shortcutCommandId] : undefined,
        ].filter(Boolean).join(' · ') || undefined : undefined,
        defaultPlacement: action.placement === 'menu' ? 'overflow' as const : 'pinned' as const,
        allowedPlacements: ['pinned', 'overflow'] as const,
    }));
}

/** Saved intent is resolved once; the shared renderer still owns fitting to the available width. */
export function resolveSelectionBarActions(actions: readonly HappierSelectionActionBarAction[], preferences?: NavigationPlacementPreferences): readonly HappierSelectionActionBarAction[] {
    const resolved = resolveNavigationPlacements(selectionBarPlacementItems(actions), preferences);
    return resolved.ordered.map(action => ({ ...action,
        placement: resolved.effectivePlacements[action.id] === 'overflow' ? 'menu' : 'inline',
    }));
}
