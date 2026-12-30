import type { ProviderBoundModelRef, ProviderCatalogRuntimeStateKeyV1,
  ProviderEndpointRuntimeStateV1, ProviderRuntimeStateFileV1, ProviderSettingsV1 } from '@happier-dev/protocol';
import type { ResolvedProviderConnectionRecord } from '../registry/types';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol';
import type { ProviderCatalogCompatibilityPresentation } from '@happier-dev/protocol/providers/catalog/pickerTypesV1';
export type { ProviderCatalogCompatibilityPresentation, ProviderCatalogObservationPresentation,
  ProviderCatalogAuthorizationPresentation, ProviderCatalogRowPresentation, ProviderConnectionCatalogRow,
  ProviderConnectionCatalog, ProviderPickerCatalogRow, ProviderPickerCatalogGroup, ProviderPickerHiddenSource,
  ProviderPickerCatalogProjection } from '@happier-dev/protocol/providers/catalog/pickerTypesV1';

export type AssembleProviderConnectionCatalogInput = Readonly<{
  agentTargetKey: string;
  modelNameCatalog?: readonly ProviderModelDescriptorV1[];
  connection: ResolvedProviderConnectionRecord;
  providerSettings: ProviderSettingsV1;
  runtimeState: ProviderRuntimeStateFileV1;
  /** Exact current key, including the current authorization fingerprint. */
  catalogRuntimeKey: ProviderCatalogRuntimeStateKeyV1 | null;
  resolveCompatibility?(descriptor: ProviderModelDescriptorV1): ProviderCatalogCompatibilityPresentation | undefined;
  /** States already selected by the health owner for the current authorization fingerprint. */
  currentEndpointHealthByTemplateId?: ReadonlyMap<string, ProviderEndpointRuntimeStateV1>;
  /**
   * Persisted selection retained as a current-only stale presentation row when
   * the assembled catalog cannot represent it: authorization is unavailable, or
   * the two-sided freeform policy makes catalog membership not the authority.
   */
  currentSelectionForRecovery?: ProviderBoundModelRef;
  /**
   * Whether the target Agent accepts model ids the Provider catalog never lists.
   * Required with `currentSelectionForRecovery` for the freeform retention rule;
   * omitted it defaults to the closed side.
   */
  agentSupportsFreeformModelIds?: boolean;
  /** Omitted only for an Agent-neutral source catalog. */
  agentSupportsReasoningEffort?: boolean;
}>;
