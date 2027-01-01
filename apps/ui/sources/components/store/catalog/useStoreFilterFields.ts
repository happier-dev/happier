import * as React from 'react';
import type { SettingsColumnFilterField } from '@/components/settings/shell/useSettingsColumnFilter';
import { useRegistrySources } from '@/registries/useRegistrySources';
import type { RegistryCuration } from '@/registries/useRegistrySuggestions';
import { t } from '@/text';
import { storeEditorialGroupKey, type StoreColumnField } from './storeColumnAdapter';
import { storeKinds, type StoreKind } from './storeKinds';
import { kindCopy, storeListingCategoryLabel } from './storeKindCopy';
import { useAppShellPluginUiProjection, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePluginThemeSources } from '@/theme/profiles/usePluginThemeList';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Labels for the shared condition owner, from the admitted sources and editorial facts. */
export function useStoreFilterFields(curation: RegistryCuration['curation'], presented: boolean, scope?: ServerAccountScope): Readonly<Record<StoreColumnField, SettingsColumnFilterField>> {
    const sources = useRegistrySources(undefined, presented, scope).sources;
    const pluginSources = usePluginThemeSources(presented && scope === undefined);
    return useStoreFilterFieldsForSources(curation, sources, pluginSources);
}

export function useStoreFilterFieldsForSources(
    curation: RegistryCuration['curation'],
    sources: readonly Readonly<{ id: string; title: string }>[],
    pluginSources?: ReadonlyMap<string, string>,
): Readonly<Record<StoreColumnField, SettingsColumnFilterField>> {
    const contributedKinds = useAppShellPluginUiProjection(value => value.pluginUiProjection?.storeKindsById);
    const localize = useProjectedPluginLocalizedTextResolver();
    const sourceLabel = t('capabilities.store.catalogLabel');
    const source = React.useMemo<SettingsColumnFilterField>(() => ({
        label: sourceLabel, icon: 'list', valueLabel: value => sources.find(candidate => candidate.id === value)?.title
            ?? pluginSources?.get(value) ?? value,
    }), [sourceLabel, sources, pluginSources]);
    return React.useMemo(() => {
        const categories = new Map<string, string>();
        const jobs = new Map<string, string>();
        for (const page of curation) {
            for (const category of page.discovery.categories) categories.set(storeEditorialGroupKey(page.sourceId, category.id), category.title);
            for (const job of page.discovery.jobs) jobs.set(storeEditorialGroupKey(page.sourceId, job.id), job.title);
        }
        return {
            kind: { label: t('capabilities.store.search.kind'), icon: 'board' as const, valueLabel: value => {
                if (Object.hasOwn(storeKinds, value)) return kindCopy(value as StoreKind).title;
                const contribution = contributedKinds?.[value];
                return contribution ? localize(contribution.pluginId, contribution.definition.title) : value;
            } },
            source,
            verified: { label: t('capabilities.store.community.listing.verified'), icon: 'shield' as const, valueLabel: () => t('capabilities.store.community.listing.verified') },
            category: { label: t('capabilities.store.search.category'), icon: 'tag' as const, valueLabel: value => categories.get(value) ?? storeListingCategoryLabel(value) },
            job: { label: t('capabilities.store.discover.jobsTitle'), icon: 'task' as const, valueLabel: value => jobs.get(value) ?? value },
        };
    }, [curation, source, contributedKinds, localize]);
}
