import * as React from 'react';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import { readSettingWithPreview } from '@/sync/store/settingsPreview';
import type { Settings } from '@/sync/domains/settings/settings';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { EMPTY_NAVIGATION_PLACEMENT_PREFERENCES, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import { CollectionColumnPreferencesSchema } from '@happier-dev/protocol/actions/settings/collectionColumnSettingBinding';
import { resolveCollectionColumns } from './collectionColumns';

function parseColumnPreferences(raw: unknown): NavigationPlacementPreferences {
    const parsed = CollectionColumnPreferencesSchema.safeParse(raw);
    return parsed.success ? parsed.data : EMPTY_NAVIGATION_PLACEMENT_PREFERENCES;
}

/** Base a new edit on the current Account value, including any pending Settings write. */
export function readCollectionColumnPreferences(collectionId: string): NavigationPlacementPreferences {
    return parseColumnPreferences(readSettingWithPreview('collectionColumnPreferencesV1')[collectionId]);
}

/** One key-scoped preference projection, independent of row count and free of JSON round-trips. */
export function useCollectionColumnPreferences(collectionId: string): NavigationPlacementPreferences | null {
    const select = React.useMemo(() => {
        let previousRaw: unknown = undefined;
        let previousParsed: NavigationPlacementPreferences | null = null;
        return (settings: Settings): NavigationPlacementPreferences | null => {
            const raw = settings.collectionColumnPreferencesV1[collectionId];
            if (raw === undefined || raw === null) {
                previousRaw = undefined;
                previousParsed = null;
                return null;
            }
            if (Object.is(raw, previousRaw)) {
                return previousParsed;
            }
            if (previousRaw !== undefined && retainDeep(previousRaw, raw) === previousRaw) {
                return previousParsed;
            }
            previousRaw = raw;
            previousParsed = parseColumnPreferences(raw);
            return previousParsed;
        };
    }, [collectionId]);
    return useSettingsSelector(select, ['collectionColumnPreferencesV1'], `collection.columns:${collectionId}`);
}

/** Host port consumed once by Collection entry; built-in keys retain their declared default. */
export function useCollectionShownFieldKeys(input: Readonly<{ collectionId: string; fields: readonly Readonly<{ key: string; defaultHidden: boolean }>[] }>) {
    const preferences = useCollectionColumnPreferences(input.collectionId) ?? EMPTY_NAVIGATION_PLACEMENT_PREFERENCES;
    return React.useMemo(() => ({
        shownKeys: resolveCollectionColumns(input.fields.map(field => ({ id: field.key, title: field.key, defaultHidden: field.defaultHidden })), preferences).visibleIds,
        pinnedKeys: input.fields.filter(field => preferences.placements[field.key] === 'pinned').map(field => field.key),
        hiddenKeys: input.fields.filter(field => preferences.placements[field.key] === 'hidden').map(field => field.key),
    }), [input.fields, preferences]);
}
