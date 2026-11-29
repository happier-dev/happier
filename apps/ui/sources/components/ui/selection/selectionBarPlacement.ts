import type { HappierSelectionActionBarAction } from '@happier-dev/plugin-ui/presentation';
import { resolveNavigationPlacements, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';

export function selectionBarPlacementItems(actions: readonly HappierSelectionActionBarAction[]) {
    return actions.map(action => ({ ...action, title: action.label,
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
