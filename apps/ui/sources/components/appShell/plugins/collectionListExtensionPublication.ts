import type { PluginCollectionListExtensionV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { shallow } from 'zustand/shallow';

import { readPluginUiTranslationResourceIds } from '@/sync/domains/plugins/ui/i18n';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

type Entity = PluginCollectionListExtensionV1['entity'];
type ListExtensionSources = Pick<PluginUiProjectionModel,
    'listExtensionsById' | 'installedPackagesById' | 'translationsByPluginId' | 'resourcesById'>;

function selectEntityProjection(
    projection: ListExtensionSources,
    listExtensionsById: ListExtensionSources['listExtensionsById'],
): ListExtensionSources {
    const installedPackagesById: Record<string, ListExtensionSources['installedPackagesById'][string]> = {};
    const translationsByPluginId: Record<string, ListExtensionSources['translationsByPluginId'][string]> = {};
    const resourcesById: Record<string, ListExtensionSources['resourcesById'][string]> = {};
    const pluginIds = new Set(Object.values(listExtensionsById).map(extension => extension.pluginId));
    for (const pluginId of pluginIds) {
        const installed = projection.installedPackagesById[pluginId];
        if (installed) installedPackagesById[pluginId] = installed;
        const translations = projection.translationsByPluginId[pluginId];
        if (translations) translationsByPluginId[pluginId] = translations;
        for (const localId of readPluginUiTranslationResourceIds(translations)) {
            if (typeof localId !== 'string') continue;
            const key = buildQualifiedPluginContributionKey({ pluginId, localId });
            const resource = projection.resourcesById[key];
            if (resource) resourcesById[key] = resource;
        }
    }
    return { listExtensionsById, installedPackagesById, translationsByPluginId, resourcesById };
}

export function createCollectionListExtensionPublication() {
    const snapshots = new Map<Entity, PluginUiProjectionModel>();
    const listeners = new Map<Entity, Set<() => void>>();
    let previous: PluginUiProjectionModel | null | undefined;
    return {
        getSnapshot(entity: Entity) { return snapshots.get(entity) ?? null; },
        subscribe(entity: Entity, listener: () => void) {
            let subscribers = listeners.get(entity);
            if (!subscribers) {
                subscribers = new Set();
                listeners.set(entity, subscribers);
            }
            subscribers.add(listener);
            return () => { subscribers.delete(listener); };
        },
        publish(projection: PluginUiProjectionModel | null) {
            if (previous?.listExtensionsById === projection?.listExtensionsById
                && previous?.installedPackagesById === projection?.installedPackagesById
                && previous?.translationsByPluginId === projection?.translationsByPluginId
                && previous?.resourcesById === projection?.resourcesById) return;
            previous = projection;

            const byEntity = new Map<Entity, Record<string, ListExtensionSources['listExtensionsById'][string]>>();
            for (const [id, extension] of Object.entries(projection?.listExtensionsById ?? {})) {
                const entity = extension.listExtension.entity;
                let extensions = byEntity.get(entity);
                if (!extensions) {
                    extensions = {};
                    byEntity.set(entity, extensions);
                }
                extensions[id] = extension;
            }
            const changed = new Set<Entity>();
            for (const entity of snapshots.keys()) {
                if (byEntity.has(entity)) continue;
                snapshots.delete(entity);
                changed.add(entity);
            }
            if (projection) for (const [entity, extensions] of byEntity) {
                const next = selectEntityProjection(projection, extensions);
                const current = snapshots.get(entity);
                if (current && shallow(Object.keys(current.listExtensionsById), Object.keys(next.listExtensionsById))
                    && shallow(current.listExtensionsById, next.listExtensionsById)
                    && shallow(current.installedPackagesById, next.installedPackagesById)
                    && shallow(current.translationsByPluginId, next.translationsByPluginId)
                    && shallow(current.resourcesById, next.resourcesById)) continue;
                snapshots.set(entity, { ...EMPTY_PLUGIN_UI_PROJECTION, ...next });
                changed.add(entity);
            }
            for (const entity of changed) {
                for (const listener of listeners.get(entity) ?? []) listener();
            }
        },
    };
}
