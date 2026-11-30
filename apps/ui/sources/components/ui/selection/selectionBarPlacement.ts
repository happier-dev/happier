import type { HappierSelectionActionBarAction } from '@happier-dev/plugin-ui/presentation';
import { resolveNavigationPlacements, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';

export function selectionBarPlacementItems(actions: readonly HappierSelectionActionBarAction[], presentation?: Readonly<{
    widthFoldedIds: readonly string[];
    narrowLabel: string;
    shortcutLabels: Readonly<Record<string, string | undefined>>;
    iconColor: string;
    iconSize: number;
}>) {
    return actions.map(action => ({ ...action, title: action.label,
        glyph: presentation ? action.renderIcon(presentation.iconColor, presentation.iconSize) : undefined,
        placementNote: presentation ? [
            presentation.widthFoldedIds.includes(action.id) ? presentation.narrowLabel : undefined,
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
