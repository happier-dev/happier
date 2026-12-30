import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type {
  AccountSettings,
  CustomProviderTemplateV1,
  PluginContributionIdentityV1,
  ProviderDiscoveryCandidateV1,
  ProviderErrorV1,
  ProviderRuntimeStateFileV1,
  QualifiedConnectedAccountPurposeBindingsV1,
  SavedSecret,
  ProviderSettingsV1,
} from '@happier-dev/protocol';
import type { ManagedProviderStartRequest } from '@happier-dev/plugin-sdk/providers';
import type {
  DaemonProviderConnectionMutationRequestV1,
  DaemonProviderAgentCompatibilitySummaryV1,
  DaemonProviderConnectionsDescribeResponseV1,
  DaemonProviderConnectionViewV1,
  DaemonProviderModelSettingsMutationRequestV1,
} from '@happier-dev/protocol/rpc';

import type {
  ProviderConnectionResolution,
  ProviderContributionRegistryView,
  ProviderEndpointDnsEvidence,
} from '@/providers/registry';
import type { collectProviderConnectionsDnsEvidence } from '@/providers/registry/dnsEvidence';
import type { readProviderModelNameCatalog } from '@/providers/registry/contributions';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ProviderOperationLifetime } from '@/providers/operationLifetime';
import type { ProviderLocalInstallationReadResult } from '@/providers/discovery/installations';
import type { ResolveManagedProviderPurposeBindingIntent } from '@/providers/managed/resolvePurposeBindingSnapshot';
import type {
  SavedSecretCatalogResourceInputV1,
  SavedSecretCatalogState,
  SavedSecretMaterializerV1,
} from '@/settings/secrets/savedSecretCatalog';

type DescribeSuccess = Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'success' }>;

export type ProviderConnectionView = DaemonProviderConnectionViewV1;
export type ProviderConnectionRuntimeSummary = ProviderConnectionView['runtime'];
export type ProviderConnectionRuntimeProjection = Readonly<{
  summary: ProviderConnectionRuntimeSummary;
  probeObservationIdentity: ProviderConnectionView['probeObservationIdentity'];
}>;

export type ProviderConnectionServiceResult<T extends object> =
  | Readonly<{ status: 'success' } & T>
  | Readonly<{ status: 'error'; error: ProviderErrorV1 }>;

export type ProviderConnectionCreateInput =
  | Readonly<{
      action: 'createContribution'; machineId: string; connectionId: string;
      contributionKey: string; displayName: string | null; savedSecretId: string | null; enable: boolean;
      authoringReview?: Extract<DaemonProviderConnectionMutationRequestV1, { action: 'createContribution' }>['authoringReview'];
      preparedSavedSecret?: Readonly<{ id: string; record: SavedSecret }>;
    }>
  | Readonly<{
      action: 'createCustom'; machineId: string; connectionId: string;
      template: CustomProviderTemplateV1; savedSecretId: string | null; enable: boolean;
      manualModels?: readonly Readonly<{ id: string; name?: string }>[];
      preparedSavedSecret?: Readonly<{ id: string; record: SavedSecret }>;
    }>;

export type ProviderDetectedEnableInput = Readonly<{
  action: 'enableDetected';
  machineId: string;
  connectionId?: string;
  candidateId: string;
  displayName: string | null;
  savedSecretId: string | null;
}>;

type ProviderManualAddRequest = Extract<
  DaemonProviderModelSettingsMutationRequestV1,
  { action: 'manualAdd' }
>;

export type ProviderModelSettingsMutationIntent =
  | Readonly<ProviderManualAddRequest & {
      expectedManualSource:
        | Readonly<{ kind: 'custom' }>
        | Readonly<{ kind: 'contribution'; contributionKey: string }>;
    }>
  | Exclude<DaemonProviderModelSettingsMutationRequestV1, ProviderManualAddRequest>;

export type ProviderConnectionServiceSnapshot = Readonly<{
  accountSettingsScopeKey?: string;
  accountSettings: AccountSettings;
  /** Genuine Account preference/material bytes; never a Provider catalog overlay. */
  rawAccountSettings: Readonly<Record<string, unknown>>;
  savedSecretMaterializer: SavedSecretMaterializerV1;
  providerSettings: ProviderSettingsV1;
  providerSettingsDiagnostics?: readonly Readonly<{ path: string; reason: string }>[];
  /**
   * Immutable Provider projection captured from one authoritative runtime
   * generation. A mutation may reload Account Settings, but must not replace
   * this registry decision before it completes.
   */
  registry: ProviderContributionRegistryView;
  registryGeneration?: string;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: SavedSecretCatalogState;
}>;

export type ProviderConnectionRegistryProjection = Readonly<{
  registry: ProviderContributionRegistryView;
  /** Present for production lease projections; fixture seams may omit it. */
  generation?: string;
}>;

/**
 * A Provider description projects runtime facts from the same resolved
 * captured Provider domain view as its connection facts.
 */
export type ProviderConnectionRuntimeSummaryInput = Readonly<{
  connectionId: string;
  machineId: string;
  accountSettingsScopeKey?: string;
  accountSettings: ProviderConnectionServiceSnapshot['accountSettings'];
  providerSettings: ProviderSettingsV1;
  savedSecretResources?: ProviderConnectionServiceSnapshot['savedSecretResources'];
  savedSecretMaterializer: ProviderConnectionServiceSnapshot['savedSecretMaterializer'];
  registry: ProviderConnectionServiceSnapshot['registry'];
  dnsEvidence: ProviderEndpointDnsEvidence;
  resolution: Extract<ProviderConnectionResolution, { status: 'resolved' }>;
  /** Share one runtime-state observation across the connections in this description. */
  readRuntimeState?(read: () => Promise<ProviderRuntimeStateFileV1>): Promise<ProviderRuntimeStateFileV1>;
  /** Display facts from the exact registry projection held by this description. */
  modelNameCatalog?: ReturnType<typeof readProviderModelNameCatalog>;
  refreshOnDetailOpen?: boolean;
  /** The public description/mutation budget that admitted this runtime read. */
  lifetime: ProviderOperationLifetime;
}>;

/** Admitted saved-connection Describe carries the read's own rows and no runtime credential material. */
export type LoadProviderConnectionDescribeProjection = () => Promise<
  Pick<ProviderConnectionServiceSnapshot, 'providerSettings' | 'providerSettingsDiagnostics' | 'registry'>
  & Readonly<{ additionalEndpointTemplateIdsByConnectionId: ReadonlyMap<string, readonly string[]> }>
>;

export type ProviderConnectionServiceDeps = Readonly<{
  /** Account compatibility dispatch delegates the shared Protocol writer; never a legacy fallback. */
  accountProviderActionExecute?(
    request: import('@happier-dev/protocol/providers/providerActionsV1').ProviderActionRequestV1,
    preparedSavedSecret?: ProviderConnectionCreateInput['preparedSavedSecret'],
  ): Promise<import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteResult>;
  machineId: string;
  featureGate: Readonly<{ isEnabled(featureId: 'providers' | 'providers.localDiscovery'): boolean }>;
  loadSnapshot(
    registryProjection?: ProviderConnectionRegistryProjection,
    secretSelection?: Readonly<{ connectionId?: string }>,
    signal?: AbortSignal,
    catalogObservation?: 'settled',
  ): Promise<ProviderConnectionServiceSnapshot>;
  updateProviderSettings(
    mutate: (
      settings: ProviderSettingsV1,
    ) => ProviderSettingsV1,
    options?: Readonly<{
      preparedSavedSecret?: ProviderConnectionCreateInput['preparedSavedSecret'];
      selectedSavedSecretId?: string | null;
    }>,
  ): Promise<ProviderSettingsV1>;
  collectDnsEvidence(input: Readonly<{
    providerSettings: ProviderSettingsV1;
    connectionId: string;
    machineId: string;
    registry: ProviderContributionRegistryView;
    /** The public mutation/description budget that admitted this DNS work. */
    lifetime: ProviderOperationLifetime;
  }>): Promise<ProviderEndpointDnsEvidence>;
  collectDnsEvidenceForConnections(input: Readonly<{
    providerSettings: ProviderSettingsV1;
    connectionIds: readonly string[];
    machineId: string;
    registry: ProviderContributionRegistryView;
    lifetime: ProviderOperationLifetime;
    onConnectionResolved: NonNullable<Parameters<typeof collectProviderConnectionsDnsEvidence>[0]['onConnectionResolved']>;
  }>): Promise<ReadonlyMap<string, ProviderEndpointDnsEvidence>>;
  resolveConnection(input: Readonly<{
    providerSettings: ProviderSettingsV1;
    connectionId: string;
    machineId: string;
    registry: ProviderContributionRegistryView;
    dnsEvidence: ProviderEndpointDnsEvidence;
    requiresMachineGrant?: ActiveAccountSettingsSnapshot['requiresMachineGrant'];
    additionalEndpointTemplateIds?: readonly string[];
  }>): ProviderConnectionResolution;
  runtimeSummary(input: ProviderConnectionRuntimeSummaryInput): Promise<ProviderConnectionRuntimeProjection>;
  /** Captured Machine/Account observation of the incumbent shared process owner. */
  readSharedGatewayRuntime?(input: Readonly<{ connectionId: string; machineId: string }>): Promise<NonNullable<ProviderConnectionRuntimeSummary['gateway']>>;
  acquireCompatibilityProjection?(): Readonly<{
    project(connection: Extract<ProviderConnectionResolution, { status: 'resolved' }>['record'],
      providerSettings: ProviderSettingsV1): readonly DaemonProviderAgentCompatibilitySummaryV1[];
    release(): Promise<void>;
  }> | null;
  discoveryCandidates?(input: Readonly<{
    machineId: string;
    registry: ProviderContributionRegistryView;
    connections: readonly ProviderConnectionView[];
    signal?: AbortSignal;
  }>): Promise<readonly ProviderDiscoveryCandidateV1[]>;
  localInstallations?(input: Readonly<{
    machineId: string;
    registry: ProviderContributionRegistryView;
    candidates: readonly ProviderDiscoveryCandidateV1[];
    signal?: AbortSignal;
  }>): Promise<ProviderLocalInstallationReadResult>;
  /**
   * The one authoritative lease for an executable explicit-start operation.
   * Production composes this from the plugin runtime; fixtures may omit it.
   */
  acquireManagedProviderRuntimeRegistryLease?(): Promise<PluginRuntimeRegistryLease>;
  startManagedProviderRuntime?(input: Readonly<{
    connectionId?: string;
    sharedGateway?: import('@/plugins/runtime/invocation/services/managedServicesAdapter').SharedManagedProviderGatewayBinding;
    contributionKey: string;
    identity: PluginContributionIdentityV1;
    request: Extract<ManagedProviderStartRequest, { reason: 'explicitStartLocal' }>;
    purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
    isAuthorizationCurrent(): boolean;
    revalidateAuthorization(signal?: AbortSignal): Promise<boolean>;
    /** Borrowed from the enclosing start operation; the caller releases it. */
    runtimeRegistryLease?: PluginRuntimeRegistryLease;
  }>): Promise<Readonly<{ status: 'detecting' | 'running' }>>;
  resolveManagedPurposeBindingIntent?: ResolveManagedProviderPurposeBindingIntent;
  refreshOnEnable?(input: Readonly<{
    connectionId: string;
    machineId: string;
  }>, trigger: 'enable'): Promise<unknown>;
  now(): number;
}>;

export type ProviderConnectionDescription = Omit<DescribeSuccess, 'status'>;
