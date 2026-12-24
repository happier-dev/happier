import { listAppRegistrySources } from '@/registries/appRegistrySources';
import {
  registrySourceSupportsKindV1,
  type RegistryKindV1,
  type RegistryRemoteSourceDescriptorV1,
  type RegistrySourceDescriptorV1,
  type RegistrySourcesRecordV1,
} from '@happier-dev/protocol/registries';

const EMPTY_REGISTRY_SOURCES_RECORD: RegistrySourcesRecordV1 = {
  v: 2,
  sources: [],
  disabledSourceIds: [],
};

/**
 * The registry selection's one rule: built-in, plugin and user sources, enabled only, of `kind` and among
 * `selectedIds` when given. A known explicit selection can settle even when those sources are disabled.
 * An unresolved Machine can still supply an unknown source.
 */
export function selectRegistrySources(
  input: Readonly<{
    record: RegistrySourcesRecordV1 | null;
    recordLoading: boolean;
    pluginSources: readonly RegistrySourceDescriptorV1[];
    pluginsResolving: boolean;
    /** Named by the caller that follows the Home; without it the selection holds every other source. */
    homeCommunitySource?: RegistryRemoteSourceDescriptorV1 | null;
    kind?: RegistryKindV1;
    selectedIds?: readonly string[];
  }>,
): Readonly<{
  sources: readonly RegistrySourceDescriptorV1[];
  matching: readonly RegistrySourceDescriptorV1[];
  resolving: boolean;
}> {
  const { kind, selectedIds } = input;
  const sources = listAppRegistrySources({
    record: input.record ?? EMPTY_REGISTRY_SOURCES_RECORD,
    pluginSources: input.pluginSources,
    homeCommunitySource: input.homeCommunitySource,
  });
  const matching = sources.filter(
    (source) =>
      source.enabled &&
      (kind === undefined || registrySourceSupportsKindV1(source, kind)) &&
      (selectedIds === undefined || selectedIds.includes(source.id)),
  );
  const selectionKnown = matching.length > 0 || selectedIds?.every(id => sources.some(source => source.id === id)) === true;
  return {
    sources,
    matching,
    resolving:
      input.recordLoading || (input.pluginsResolving && !selectionKnown),
  };
}
