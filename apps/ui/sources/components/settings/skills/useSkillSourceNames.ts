import { listAppRegistrySources } from '@/registries/appRegistrySources';
import { useHomeCommunitySource } from '@/registries/homeCommunitySource';
import * as React from 'react';
import { type RegistrySourcesRecordV1 } from '@happier-dev/protocol/registries';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { projectPluginRegistrySources } from '@/registries/pluginRegistrySources';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { getPromptLibraryCatalogValue, subscribePromptLibraryCatalogSnapshots } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { createSkillSourceNameResolver } from './skillSource';

const NO_CONFIGURED_SOURCES: RegistrySourcesRecordV1 = { v: 2, sources: [], disabledSourceIds: [] };

/** Presentation subscribes to held catalog facts; it never starts a registry/catalog read. */
export function useSkillSourceNames() {
  const scope = useAccountSettingsScope();
  const read = React.useCallback(() => getPromptLibraryCatalogValue(scope, 'registry-sources'), [scope]);
  const snapshot = React.useSyncExternalStore(subscribePromptLibraryCatalogSnapshots, read, read);
  const registrySourcesById = useAppShellPluginUiProjection(value => value.pluginUiProjection?.registrySourcesById);
  const homeCommunitySource = useHomeCommunitySource(scope);
  return React.useMemo(() => createSkillSourceNameResolver(listAppRegistrySources({
    record: snapshot.value ?? NO_CONFIGURED_SOURCES,
    homeCommunitySource,
    pluginSources: projectPluginRegistrySources(registrySourcesById ? { registrySourcesById } : null),
  })), [homeCommunitySource, registrySourcesById, snapshot.value]);
}
