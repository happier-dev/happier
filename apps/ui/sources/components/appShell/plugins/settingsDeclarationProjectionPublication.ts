import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { selectPluginUiTranslationSources } from '@/sync/domains/plugins/ui/i18n';
import { retainShallow } from '@/sync/domains/state/structuralSharing';

/** Project the facts that can change Settings navigation or localized rows. */
export function createSettingsDeclarationProjectionPublication() {
    let source: PluginUiProjectionModel | null = null;
    let lastReadSource: PluginUiProjectionModel | null = null;
    let snapshot: PluginUiProjectionModel | null = null;
    const listeners = new Set<() => void>();

    function getSnapshot() {
        const previous = lastReadSource;
        const projection = source;
        lastReadSource = projection;
        if (previous?.settingsPagesById === projection?.settingsPagesById
            && previous?.settingsGroupsById === projection?.settingsGroupsById
            && previous?.translationsByPluginId === projection?.translationsByPluginId
            && previous?.installedPackagesById === projection?.installedPackagesById
            && previous?.resourcesById === projection?.resourcesById) return snapshot;

        const pages = Object.values(projection?.settingsPagesById ?? {});
        // Groups install no destination without a page.
        if (!projection || pages.length === 0) {
            snapshot = null;
            return snapshot;
        }
        const pluginIds = new Set([...pages, ...Object.values(projection.settingsGroupsById)].map(entry => entry.pluginId));
        const copy = selectPluginUiTranslationSources(projection, pluginIds);
        snapshot = retainShallow(snapshot ?? undefined, {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            settingsPagesById: retainShallow(snapshot?.settingsPagesById, projection.settingsPagesById),
            settingsGroupsById: retainShallow(snapshot?.settingsGroupsById, projection.settingsGroupsById),
            installedPackagesById: retainShallow(snapshot?.installedPackagesById, copy.installedPackagesById),
            translationsByPluginId: retainShallow(snapshot?.translationsByPluginId, copy.translationsByPluginId),
            resourcesById: retainShallow(snapshot?.resourcesById, copy.resourcesById),
        });
        return snapshot;
    }

    return {
        getSnapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        publish(projection: PluginUiProjectionModel | null) {
            source = projection;
            const previous = snapshot;
            if (listeners.size === 0) {
                lastReadSource = null;
                snapshot = null;
                return;
            }
            if (getSnapshot() === previous) return;
            for (const listener of listeners) listener();
        },
    };
}
