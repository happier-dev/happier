import type { PluginWorkItemsContributionV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { PluginSubjectKindContributionV1 } from '@happier-dev/protocol/plugins/contributions/subjectKinds';
import type { PluginDynamicResourceContributionV2, PluginSoundContributionV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import type { ParsedPluginEventContributionV1 } from '@happier-dev/protocol/plugins/contributions/events';
import type { PluginWebhookEndpointAuthoringSetupV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { PluginBotTemplateContributionV1 } from '@happier-dev/protocol/plugins/contributions/botTemplates';
import type { PluginCrewContributionV1 } from '@happier-dev/protocol/plugins/contributions/crews';
import type { PluginLanguageServerContributionV1 } from '@happier-dev/protocol/plugins/contributions/languageServers';
import type { ResolvedProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import type {
    BackendCatalogDefinition,
    BackendDefinitionContractV1,
    AgentDefinitionContractV1,
} from '@happier-dev/agents';
import type {
  ActionDefinitionV1,
  HookCategoryV1,
  HookExecutionKindV1,
  HookScopeV1,
  AgentDefinitionV1,
  ParsedPluginAgentContributionV2,
  PluginActionContributionV2,
  PluginActionConnectedAccountPurposeBindingV2,
  PluginBackendDefinitionV1,
  BackendSurfaceDeclarationV1,
  PluginBackendCapabilitiesV1,
  PluginBrowserActionContributionV1,
  PluginBrowserTargetContributionV1,
  PluginNotificationCategoryContributionV2,
  PluginNotificationChannelContributionV2,
  PluginOpenableContentViewerContributionV1,
  PluginPromptAssetContributionV1,
  PluginExecutionRunProfileContributionV2,
  PluginRoleDeclarationV1,
  PluginWorkflowContributionV1,
  PluginInputTypeContributionV1,
  PluginAtmospherePictureContributionV1,
  PluginThemeContributionV1,
  PluginDragSourceContributionV1,
  PluginDropTargetContributionV1,
  PluginSessionHeaderActionDescriptorV1,
  PluginTranscriptActivityContributionV1,
  PluginSessionInfoSectionContributionV1,
  PluginMcpDiscoverySourceContributionV1,
  PluginMcpServerContributionV1,
  PluginRequestInterceptorContributionV1,
  InstallableDependencyDescriptor,
  PluginManagedDependencyContributionV2,
  ScmBackendContribution,
  PluginSettingsContributionV2,
  PluginSystemToolContributionV1,
  ScmHostingProviderContribution,
  PluginConnectedAccountDescriptorContributionV2,
  PluginSourceKindV1,
  PluginSourceSpecV1,
  PluginContributionIdentityV1,
  ProviderContributionV1,
  PluginAgentCliMetadata,
  PluginUiRendererV2,
  PluginUiSettingsGroupV1,
  PluginUiSettingsPageV1,
  PluginCollectionListExtensionV1,
  PluginUiViewV2,
  PluginUiTranslationBundleV2,
  VoiceProviderContribution,
  NormalizedPluginAccountCollectionContractV1,
  PluginCollectionMigrationArtifactReferenceV1,
  PluginContributionPointV1,
  PluginComposerAttachmentContributionV1,
  PluginComposerReferenceProviderContributionV1,
  PluginSearchProviderContributionV1,
  PluginComposerControlContributionV1,
  PluginComposerRegionContributionV1,
  PluginTargetedContributionV1,
} from '@happier-dev/protocol';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginMediaSourceContributionV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { AccessProviderContributionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { HostStructuredMessageDescriptorV1 } from '@/plugins/runtime/invocation/services/structuredMessageDescriptor';
import type { PluginUiArtifactsManifestV2 } from '@happier-dev/protocol/plugins/ui';
import type { PluginRuntimeRegistration } from '@/plugins/runtime/api/registrationScope';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import type { ResolvedPluginManifestHostAccessRequestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginContributionIntrospectionCandidate } from '@/plugins/projection/introspection/types';

export type ResolvedContributionProvenance = 'first_party' | 'external';

export type ResolvedContributionSourceKind = PluginSourceKindV1;

export type ResolvedContributionSource = Readonly<{
    kind: ResolvedContributionSourceKind;
}>;

export type PluginLocaleScopedIdentity = Readonly<{
    pluginId: string;
    locale: string;
}>;

export type ResolvedTargetUiContribution<T> = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId: string;
    pluginVersion?: string;
    identity: PluginContributionIdentityV1;
    manifestPath: string;
    definition: T;
}>;
export type ResolvedUiViewV2Contribution = ResolvedTargetUiContribution<PluginUiViewV2>;
export type ResolvedOpenableContentViewerContribution = ResolvedTargetUiContribution<PluginOpenableContentViewerContributionV1>;
export type ResolvedUiSettingsGroupV2Contribution = ResolvedTargetUiContribution<PluginUiSettingsGroupV1>;
export type ResolvedUiSettingsPageV2Contribution = ResolvedTargetUiContribution<PluginUiSettingsPageV1>;
export type ResolvedUiListExtensionV1Contribution = ResolvedTargetUiContribution<PluginCollectionListExtensionV1>;
export type ResolvedUiRendererV2Contribution = ResolvedTargetUiContribution<PluginUiRendererV2> & Readonly<{
    pluginRootPath?: string;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;
export type ResolvedUiTranslationBundleV2Contribution = Readonly<
    Omit<ResolvedTargetUiContribution<PluginUiTranslationBundleV2>, 'identity'> & {
        localeIdentity: PluginLocaleScopedIdentity;
    }
>;
export type ResolvedComposerAttachmentContribution = ResolvedTargetUiContribution<
    PluginComposerAttachmentContributionV1
>;
export type ResolvedComposerReferenceContribution = ResolvedTargetUiContribution<
    PluginComposerReferenceProviderContributionV1
>;
export type ResolvedRoleContribution = ResolvedTargetUiContribution<PluginRoleDeclarationV1> & Readonly<{ displayName?: string }>;
export type ResolvedWorkflowContribution = ResolvedTargetUiContribution<PluginWorkflowContributionV1>;
export type ResolvedBotTemplateContribution = ResolvedTargetUiContribution<PluginBotTemplateContributionV1>;
export type ResolvedCrewContribution = ResolvedTargetUiContribution<PluginCrewContributionV1>;
export type ResolvedInputTypeContribution = ResolvedTargetUiContribution<PluginInputTypeContributionV1>;
export type ResolvedAtmospherePictureContribution = ResolvedTargetUiContribution<PluginAtmospherePictureContributionV1>;
export type ResolvedSoundContribution = ResolvedTargetUiContribution<PluginSoundContributionV1>;
export type ResolvedThemeContribution = ResolvedTargetUiContribution<PluginThemeContributionV1> & Readonly<{ pluginName?: string }>;
export type ResolvedRegistrySourceContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').PluginRegistrySourceContributionV1> & Readonly<{
    pluginRootPath: string;
}>;
export type ResolvedBackupDestinationContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').BackupDestinationContributionV1>;
/** Machine roles a plugin adds or (`partOf`) joins; the daemon roles runtime resolves them with core roles. */
export type ResolvedMachineRoleContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol/machines/roles/machineRolesV1').MachineRoleDeclarationV1>;
export type ResolvedDeploymentTargetContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').DeploymentTargetContributionV1>;
export type ResolvedSubjectKindContribution = ResolvedTargetUiContribution<PluginSubjectKindContributionV1>;
export type ResolvedHealthCheckKindContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').HealthCheckKindContributionV1>;
export type ResolvedStoreKindContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').PluginStoreKindContributionV1>;
export type ResolvedMachineRecipeContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').MachineRecipeV1>;
export type ResolvedMachineSetupPresetContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').MachineSetupPresetContributionV1>;
export type ResolvedLanguageServerContribution = ResolvedTargetUiContribution<PluginLanguageServerContributionV1>;
export type ResolvedSkillContribution = ResolvedTargetUiContribution<import('@happier-dev/protocol').PluginSkillContributionV1> & Readonly<{
    pluginRootPath: string;
    pluginName?: string;
}>;
export type ResolvedMachineProvisionerContribution = ResolvedTargetUiContribution<MachineProvisionerContributionV1>;
export type ResolvedAccessProviderContribution = ResolvedTargetUiContribution<AccessProviderContributionV1>;
export type ResolvedClientExecutableContribution<T> = ResolvedTargetUiContribution<T> & Readonly<{
    pluginRootPath: string;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;
export type ResolvedDragSourceContribution = ResolvedClientExecutableContribution<PluginDragSourceContributionV1>;
export type ResolvedWorkItemsContribution = ResolvedClientExecutableContribution<PluginWorkItemsContributionV1>;
export type ResolvedDropTargetContribution = ResolvedClientExecutableContribution<PluginDropTargetContributionV1>;
export type ResolvedSearchProviderContribution = ResolvedTargetUiContribution<
    PluginSearchProviderContributionV1
>;
export type ResolvedMediaSourceContribution = ResolvedTargetUiContribution<PluginMediaSourceContributionV1>;
export type ResolvedComposerControlContribution = ResolvedTargetUiContribution<
    PluginComposerControlContributionV1
>;
export type ResolvedComposerRegionContribution = ResolvedTargetUiContribution<
    PluginComposerRegionContributionV1
>;
export type ResolvedVoiceProviderContribution = ResolvedTargetUiContribution<VoiceProviderContribution> & Readonly<{
    pluginRootPath?: string;
    sourceSpec?: PluginSourceSpecV1;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;
export type ResolvedAccountCollectionContribution = ResolvedTargetUiContribution<NormalizedPluginAccountCollectionContractV1> & Readonly<{
    pluginRootPath?: string;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
    migrationArtifact?: PluginCollectionMigrationArtifactReferenceV1;
}>;
/** Cold target-owned declarations; admission remains below this registry boundary. */
export type ResolvedPluginContributionPointDeclaration = ResolvedTargetUiContribution<PluginContributionPointV1>;
/** Cold contributor declarations; they have no execution authority until admitted. */
export type ResolvedTargetedPluginContributionDeclaration = ResolvedTargetUiContribution<PluginTargetedContributionV1>;

export type AdmittedTargetedContributionContributor = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContributionOperation<PluginRuntimeOccurrenceId>['contributor'];
export type AdmittedTargetedContributionActionInputSelection = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContributionOperation['selectedActionInput'];
export type AdmittedTargetedContributionOperation = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContributionOperation<PluginRuntimeOccurrenceId>;
export type AdmittedTargetedContributionSurface = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContributionSurface<ResolvedUiRendererV2Contribution, PluginRuntimeOccurrenceId>;
export type AdmittedTargetedContribution = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContribution<ResolvedUiRendererV2Contribution, PluginRuntimeOccurrenceId>;
export type AdmittedTargetedContributionSnapshot = import('@happier-dev/cli-common/plugins/registration').AdmittedTargetedContributionSnapshot<ResolvedUiRendererV2Contribution, PluginRuntimeOccurrenceId>;

export type ResolvedAgentDefinitionContract = AgentDefinitionContractV1 & Readonly<
    Partial<Omit<AgentDefinitionV1, keyof AgentDefinitionContractV1>>
>;

export type ResolvedAgentRuntimeDefinitionContract = BackendDefinitionContractV1;

/**
 * Internal host projection shape.
 *
 * `catalogEntry` in merged contributes is intentionally internal-only in this
 * wave. It must not be treated as a stable external plugin ABI contract until
 * a narrower versioned contract replaces it.
 */
export type ResolvedCatalogEntry = Readonly<
    Omit<AgentCatalogEntry, 'id' | 'cliSubcommand'> & {
        id: string;
        cliSubcommand: string;
    }
>;

export type ResolvedAgentRichDefinition = Readonly<
    | {
        provenance: 'first_party';
        definition: ParsedPluginAgentContributionV2;
    }
    | {
        provenance: 'external';
        definition: ParsedPluginAgentContributionV2;
    }
>;

export type ResolvedAgentRuntimeRichDefinition = Readonly<
    | {
        provenance: 'first_party';
        definition: BackendCatalogDefinition;
    }
    | {
        provenance: 'external';
        definition: Omit<PluginBackendDefinitionV1, 'capabilities' | 'surfaceHandlers'> & Readonly<{
            capabilities: PluginBackendCapabilitiesV1;
            surfaceHandlers: readonly BackendSurfaceDeclarationV1[];
        }>;
    }
>;

export type ResolvedAgentContribution = Readonly<{
    id: string;
    /** Stable manifest-qualified identity. This is intentionally independent of runtime generation. */
    identity?: PluginContributionIdentityV1;
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    definition: ResolvedAgentDefinitionContract;
    richDefinition?: ResolvedAgentRichDefinition;
    runtimeSpec?: AgentCliRuntimeDescriptor | null;
    /** Strict native manifest metadata retained for host-owned auth/login projections. */
    cliMetadata?: PluginAgentCliMetadata | null;
    catalogEntry?: ResolvedCatalogEntry | null;
    sourceSpec?: PluginSourceSpecV1;
    pluginId?: string;
    /** Cold-manifest package access declarations used by Agent operation services.
     * This remains independent of executable activation-target projection. */
    hostAccess?: CanonicalPluginManifest['hostAccess'];
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
}>;

export type ResolvedAgentRuntimeContribution = Readonly<{
    id: string;
    agentId: string;
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    definition: ResolvedAgentRuntimeDefinitionContract;
    richDefinition?: ResolvedAgentRuntimeRichDefinition;
    runtimeKind?: string | null;
    capabilities?: PluginBackendCapabilitiesV1;
    surfaceHandlers?: readonly BackendSurfaceDeclarationV1[];
    sourceSpec?: PluginSourceSpecV1;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
}>;

type ResolvedProviderContributionBase = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId: string;
    identity: PluginContributionIdentityV1;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: ProviderContributionV1;
    /** Provider-owned purpose declarations with contribution-local service identities resolved. */
    connectedAccountDeclarations?: ResolvedProviderConnectedAccountDeclarationsV1;
    /** Exact activation-owned public managed Provider runtime for this projected generation. */
    managedRuntime?: ResolvedManagedProviderRuntime;
    /**
     * Exact activation-owned public catalog wire formats this Provider
     * contributes, keyed by the `parser` id its declared probes name.
     */
    catalogParsers?: ResolvedProviderCatalogParsers;
    usageParsers?: ResolvedProviderUsageParsers;
    requestCostParser?: ResolvedProviderRequestCostParser;
    batch?: ResolvedProviderBatch;
}>;

type ProviderRuntimeRegistrationValue = Extract<
    PluginRuntimeRegistration,
    { family: 'providers' }
>['value'];

export type ResolvedManagedProviderRuntime = Readonly<{
    runtime: NonNullable<ProviderRuntimeRegistrationValue['managedRuntime']>;
    activationOccurrenceId: string;
    sourceCustody: import('@/plugins/runtime/sourceAuthority').PluginSourceCustody;
    isCurrent(): boolean;
}>;

export type ResolvedProviderCatalogParsers = Readonly<{
    parsersByFormat: NonNullable<ProviderRuntimeRegistrationValue['catalogParsers']>;
    activationOccurrenceId: string;
    sourceCustody: import('@/plugins/runtime/sourceAuthority').PluginSourceCustody;
    isCurrent(): boolean;
}>;
export type ResolvedProviderUsageParsers = Readonly<{
    parsersByFormat: NonNullable<ProviderRuntimeRegistrationValue['usageParsers']>;
    activationOccurrenceId: string;
    sourceCustody: import('@/plugins/runtime/sourceAuthority').PluginSourceCustody;
    isCurrent(): boolean;
}>;
export type ResolvedProviderRequestCostParser = Readonly<{
    parse: NonNullable<ProviderRuntimeRegistrationValue['requestCostParser']>;
    endpointTemplateIds: readonly string[];
    activationOccurrenceId: string;
    sourceCustody: import('@/plugins/runtime/sourceAuthority').PluginSourceCustody;
    isCurrent(): boolean;
}>;

export type ResolvedProviderBatch = Readonly<{
    run: NonNullable<ProviderRuntimeRegistrationValue['batch']>;
    endpointTemplateId: string;
    isCurrent(): boolean;
}>;

export type ResolvedProviderContribution = ResolvedProviderContributionBase;

/**
 * The author-facing presentation retained beside the executable Action shell.
 * Execution consumers keep the normalized string definition; the daemon
 * projection is the only consumer that carries these localization descriptors
 * onward to the UI presentation owner.
 */
export type ResolvedActionLocalizedPresentation = Readonly<{
    title: PluginActionContributionV2['title'];
    description?: PluginActionContributionV2['description'];
    inputHints?: PluginActionContributionV2['inputHints'];
}>;

/** Host-private admitted declaration facts; never wire projection or live authority. */
/** Producer-indexed runtime role facts; these do not grant execution authority. */
export type ResolvedDeploymentTargetActionRole = Readonly<{
    targetLocalId: string;
    targetKind: string;
    role: string;
}>;

export type ResolvedActionAdmittedTarget = Readonly<{
    declaration: PluginActionContributionV2;
    hostAccessRequests: readonly ResolvedPluginManifestHostAccessRequestV2[];
    historyGapSources: readonly Readonly<{
        eventLocalId: string;
        purposeBindings: readonly PluginActionConnectedAccountPurposeBindingV2[];
    }>[];
    /** Host invocation surfaces, including the host-owned API surface. */
    surfaces: readonly string[];
    deploymentTargetRoles?: readonly ResolvedDeploymentTargetActionRole[];
}>;

export type ResolvedActionContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    pluginVersion?: string;
    identity?: PluginContributionIdentityV1;
    pluginRootPath?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    /** Signed generated UI graph retained only for the Action's exact client executable. */
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
    localizedPresentation?: ResolvedActionLocalizedPresentation;
    /** Present for manifest-owned V2 contributions, absent for the distinct legacy Action domain. */
    admittedTarget?: ResolvedActionAdmittedTarget;
    definition: ResolvedActionDefinition;
}>;

/**
 * The legacy Action schema is passthrough-shaped, so `Omit<ActionDefinitionV1,
 * 'execution'>` would erase every known field through its string index. Pick
 * its declared fields explicitly; contributed Actions below retain their
 * optional author input contract and closed execution target.
 */
type ActionDefinitionV1NonExecutionFields = Pick<ActionDefinitionV1,
    | 'kindVersion'
    | 'id'
    | 'title'
    | 'confirmVerb'
    | 'irreversible'
    | 'description'
    | 'safety'
    | 'approval'
    | 'placements'
    | 'slash'
    | 'bindings'
    | 'examples'
    | 'surfaces'
    | 'toolExposure'
    | 'contextualDefaults'
    | 'sessionTarget'
    | 'inputHints'
    | 'outputSchema'
    | 'operation'
    | 'sideEffectClass'
    | 'compatibility'
>;
type ResolvedActionDefinitionBase = Readonly<
    ActionDefinitionV1NonExecutionFields & Readonly<Record<string, unknown>>
>;

type ResolvedActionPresentation = Readonly<{
    personOnly?: PluginActionContributionV2['personOnly'];
    availability?: PluginActionContributionV2['availability'];
    /** Authored contribution surfaces retained by the canonical Action projection. */
    contributionSurfaces?: PluginActionContributionV2['surfaces'];
    confirmationWhen?: PluginActionContributionV2['confirmationWhen'];
    approvalScope?: PluginActionContributionV2['approvalScope'];
    approvalInputCustody?: PluginActionContributionV2['approvalInputCustody'];
    secretInputPaths?: PluginActionContributionV2['secretInputPaths'];
    readOnly?: PluginActionContributionV2['readOnly'];
    changesAccount?: PluginActionContributionV2['changesAccount'];
    readsAccountContent?: PluginActionContributionV2['readsAccountContent'];
    returnsContent?: PluginActionContributionV2['returnsContent'];
    /** Manifest Action icon retained for host-rendered catalog consumers. */
    icon?: PluginActionContributionV2['icon'];
    /** Canonical V2 semantic bindings retained through the legacy passthrough shell. */
    placementBindings?: PluginActionContributionV2['placementBindings'];
    /** Canonical Action presentation order retained through the legacy passthrough shell. */
    priority?: PluginActionContributionV2['priority'];
    widgetMetric?: PluginActionContributionV2['widgetMetric'];
    workflowReading?: PluginActionContributionV2['workflowReading'];
}>;
type ResolvedActionSafety =
    | Readonly<{
        dangerLevel: 'safe';
        confirmation?: never;
    }>
    | Readonly<{
        dangerLevel: Exclude<PluginActionContributionV2['dangerLevel'], 'safe'>;
        /** Plugin-only Actions have no present-user confirmation presentation. */
        confirmation?: NonNullable<PluginActionContributionV2['confirmation']>;
    }>;

/**
 * Legacy ActionSpec callers retain their incumbent execution descriptor. They
 * are a distinct internal action domain, not a fallback for contributed
 * Actions, whose branch below always carries the closed realm target.
 */
type LegacyResolvedActionDefinition = Readonly<
    ActionDefinitionV1 & ResolvedActionPresentation & ResolvedActionSafety
>;

/** Canonical V2 contribution truth retained alongside the legacy ActionSpec shell. */
type ResolvedContributedActionDefinition = Readonly<
    ResolvedActionDefinitionBase & ResolvedActionPresentation & ResolvedActionSafety & Readonly<{
        /** Preserve an absent author contract; an explicit empty schema is distinct. */
        inputSchema?: PluginActionContributionV2['inputSchema'];
        /** The one explicit contributed-Action execution owner, retained without fallback. */
        execution: PluginActionContributionV2['execution'];
    }>
>;

export type ResolvedActionDefinition =
    (LegacyResolvedActionDefinition | ResolvedContributedActionDefinition)
    & Readonly<Pick<PluginActionContributionV2, 'connectedAccountPurposeBindings'>>;

export type ResolvedResourceDefinition = Readonly<{
    kindVersion: 1;
    id: string;
    /** Content category (`PluginResourceKindV2Schema`). */
    type: string;
    /**
     * Sourcing discriminant (`PluginResourceSourceV2Schema`, §3.6.1). Absent
     * means packaged, matching every manifest that predates the discrimination.
     */
    source?: string | null;
    /** Dynamic arm only: immutable producer scope, defaulted by Protocol. */
    scope?: string | null;
    valueContract?: PluginDynamicResourceContributionV2['valueContract'];
    execution?: import('@happier-dev/protocol/plugins/contributions/v2').PluginDynamicResourceExecutionV1;
    sessionInbox?: import('@happier-dev/protocol/plugins/contributions/ui/sessionInbox').PluginSessionInboxResourceBindingV1;
    /** Dynamic arm only: exact manifest HostAccess request ids. */
    hostAccess?: readonly string[];
    title?: string | null;
    path?: string | null;
    digest?: string | null;
    contentType?: string | null;
    /** Dynamic arm only: declared per-read byte ceiling. */
    maxBytes?: number | null;
}>;

export type ResolvedResourceContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    pluginVersion?: string;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
    pluginRootPath?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: ResolvedResourceDefinition;
}>;

export type ResolvedPromptAssetContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId: string;
    identity: PluginContributionIdentityV1;
    manifestPath: string;
    daemonEntryPath: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec: PluginSourceSpecV1;
    definition: PluginPromptAssetContributionV1;
}>;

export type ResolvedStructuredMessageContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: HostStructuredMessageDescriptorV1;
}>;

export type ResolvedSessionHeaderActionContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginSessionHeaderActionDescriptorV1;
}>;
export type ResolvedTranscriptActivityContribution = ResolvedTargetUiContribution<PluginTranscriptActivityContributionV1>;
export type ResolvedSessionInfoSectionContribution = ResolvedTargetUiContribution<PluginSessionInfoSectionContributionV1>;

export type ResolvedBrowserTargetContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginBrowserTargetContributionV1;
}>;

export type ResolvedBrowserActionContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginBrowserActionContributionV1;
}>;

export type ResolvedNotificationCategoryContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    pluginVersion?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginNotificationCategoryContributionV2;
}>;

export type ResolvedNotificationChannelContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginNotificationChannelContributionV2;
}>;

export type ResolvedEventDefinition = Readonly<ParsedPluginEventContributionV1 & {
    id: string;
    localId: string;
}>;

type ResolvedEventDeclaration = Extract<ResolvedEventDefinition, Readonly<{ kind: 'event' }>>;

export type ResolvedEventContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: ResolvedEventDefinition;
}>;

/**
 * Cold, current Event-automation composer facts derived by the resolved
 * contribution registry. This is deliberately not an Event registry: it is a
 * bounded view over one exact Event declaration and its same-plugin bound
 * Actions, each fenced to the current process-local plugin occurrence.
 */
export type ResolvedAutomationEligibleEventAction = Readonly<{
    /** Canonical plugin-qualified Action identity. */
    id: string;
    identity: PluginContributionIdentityV1;
    occurrenceId: PluginRuntimeOccurrenceId;
    title: string;
    description: string | null;
    inputSchema: ResolvedActionDefinition['inputSchema'];
    inputHints: ResolvedActionDefinition['inputHints'];
}>;

export type ResolvedAutomationEligibleEvent = Readonly<{
    event: Readonly<{
        /** Canonical plugin-qualified Event identity. */
        id: string;
        identity: PluginContributionIdentityV1;
        occurrenceId: PluginRuntimeOccurrenceId;
        title: string;
        description: string | null;
        localizedPresentation?: Readonly<{
            title: ResolvedEventDeclaration['title'];
            description?: ResolvedEventDeclaration['description'];
        }>;
        payloadSchema?: ResolvedEventDeclaration['payloadSchema'];
        automation: NonNullable<ResolvedEventDeclaration['automation']>;
    }>;
    setupAction: ResolvedAutomationEligibleEventAction;
    /** Optional current recovery binding; absent is not a second owner or fallback. */
    historyGapResetAction?: ResolvedAutomationEligibleEventAction;
    webhookEndpointSetup?: PluginWebhookEndpointAuthoringSetupV1;
}>;

export type ResolvedSettingsContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
  definition: PluginSettingsContributionV2;
}>;

export type ResolvedExecutionRunProfileContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginExecutionRunProfileContributionV2;
}>;

export type ResolvedMcpServerContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginMcpServerContributionV1;
}>;

export type ResolvedMcpDiscoverySourceContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginMcpDiscoverySourceContributionV1;
}>;

export type ResolvedInstallableContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: InstallableDependencyDescriptor | PluginManagedDependencyContributionV2;
}>;

export type ResolvedSystemToolContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    pluginVersion?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginSystemToolContributionV1;
}>;

export type ResolvedRequestInterceptorContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginRequestInterceptorContributionV1;
}>;

export type ResolvedScmHostingProviderContribution = Readonly<{
    id: string;
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    identity?: PluginContributionIdentityV1;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: ScmHostingProviderContribution;
}>;

export type ResolvedScmBackendContribution = Readonly<{
    id: string;
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    identity?: PluginContributionIdentityV1;
    pluginId?: string;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: ScmBackendContribution;
}>;

export type ResolvedConnectedAccountDescriptorContribution = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId?: string;
    pluginVersion?: string;
    pluginRootPath?: string;
    generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
    manifestPath?: string;
    daemonEntryPath?: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec?: PluginSourceSpecV1;
    definition: PluginConnectedAccountDescriptorContributionV2;
}>;

export type ResolvedActivatedHookRegistration = Readonly<{
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId: string;
    manifestPath: string;
    daemonEntryPath: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec: PluginSourceSpecV1;
    definition: Readonly<{
        id: string;
        eventId?: string;
        category: HookCategoryV1;
        scope: HookScopeV1;
        filters?: Readonly<{
            agentId?: string;
            runtimeTargetId?: string;
            sessionId?: string;
            workspaceId?: string;
            cwdPrefix?: string;
            machineId?: string;
            eventNames?: readonly string[];
            actionIds?: readonly string[];
            [key: string]: unknown;
        }>;
        executionKind: HookExecutionKindV1;
        aggregation?: string;
        failureMode?: string;
        priority?: number;
    }>;
}>;

export type ResolvedActivationTarget = Readonly<{
    /** Invoking-process Account artifact; absence retains daemon placement. */
    account?: Readonly<{ artifactId: string; exportName: string }>;
    /** Canonical bundled declaration root when activation has no daemon entry. */
    pluginRootPath?: string;
    provenance: ResolvedContributionProvenance;
    source: ResolvedContributionSource;
    pluginId: string;
    manifestPath: string;
    daemonEntryPath: string | null;
    devDaemonEntryPath?: string | null;
    sourceSpec: PluginSourceSpecV1;
    activationEvents?: readonly string[];
    manifest: CanonicalPluginManifest;
}>;

export type ResolvedPluginEnablement = Readonly<{
    accountEnabled?: boolean;
    projectScope?: import('@happier-dev/protocol/plugins/availability/v1').PluginProjectScopeV1;
    machineEnabled: boolean;
    enabled: boolean;
    unavailableCode?: 'plugin_account_execution_unavailable' | 'plugin_account_census_failed' | 'organization_policy_plugin_blocked'
        | import('@happier-dev/protocol/plugins/availability/v1').PluginProjectAdmissionRefusalV1;
    unavailableCause?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionFailureCauseV1;
    unavailableRequestId?: string;
    /**
     * The plugin's qualified `machineRoles` ids that are off on this Machine. The plugin
     * stays admitted and serves demanded work (Actions, notifications); the activation
     * owner never starts those roles' background services and does not activate the
     * plugin automatically (startup or configuration) for them.
     */
    inactiveMachineRoleIds?: readonly string[];
}>;

export type UnavailableAgentPlugin = ResolvedPluginEnablement & Readonly<{
    pluginId: string;
    code: 'plugin_disabled' | NonNullable<ResolvedPluginEnablement['unavailableCode']>;
}>;

export type ResolvedContributionInputs = Readonly<{
    /** Host-private identity diagnostics; never projected as declarations. */
    disabledActionIdentitiesByPluginId?: Readonly<Record<string, readonly PluginContributionIdentityV1[]>>;
    unavailablePlugins?: readonly import('@happier-dev/protocol/plugins/manifest/ingest').PluginUnavailableSourceDiagnostic[];
    /** One bundled admission result shared by runtime, catalog and recovery. */
    pluginEnablementById?: Readonly<Record<string, ResolvedPluginEnablement>>;
    unavailableAgentPluginsByBackendId?: Readonly<Record<string, UnavailableAgentPlugin>>;
    /** Complete admitted source declarations, including sources with no executable entry. */
    pluginDeclarations?: readonly import('@/plugins/discovery/load/installed').LoadedPlugin[];
    introspectionContributions?: readonly PluginContributionIntrospectionCandidate[];
    uiViewsV2?: readonly ResolvedUiViewV2Contribution[];
    openableContentViewers?: readonly ResolvedOpenableContentViewerContribution[];
    uiSettingsGroupsV2?: readonly ResolvedUiSettingsGroupV2Contribution[];
    uiSettingsPagesV2?: readonly ResolvedUiSettingsPageV2Contribution[];
    uiListExtensionsV1?: readonly ResolvedUiListExtensionV1Contribution[];
    uiRenderersV2?: readonly ResolvedUiRendererV2Contribution[];
    uiTranslationsV2?: readonly ResolvedUiTranslationBundleV2Contribution[];
    composerReferences?: readonly ResolvedComposerReferenceContribution[];
    searchProviders?: readonly ResolvedSearchProviderContribution[];
    mediaSource?: readonly ResolvedMediaSourceContribution[];
    composerAttachments?: readonly ResolvedComposerAttachmentContribution[];
    composerControls?: readonly ResolvedComposerControlContribution[];
    composerRegions?: readonly ResolvedComposerRegionContribution[];
    agents?: readonly ResolvedAgentContribution[];
    providers?: readonly ResolvedProviderContribution[];
    catalogEntries?: readonly ResolvedCatalogEntry[];
    actions?: readonly ResolvedActionContribution[];
    resources?: readonly ResolvedResourceContribution[];
    promptAssets?: readonly ResolvedPromptAssetContribution[];
    structuredMessages?: readonly ResolvedStructuredMessageContribution[];
    sessionHeaderActions?: readonly ResolvedSessionHeaderActionContribution[];
    transcriptActivities?: readonly ResolvedTranscriptActivityContribution[];
    sessionInfoSections?: readonly ResolvedSessionInfoSectionContribution[];
    browserTargets?: readonly ResolvedBrowserTargetContribution[];
    browserActions?: readonly ResolvedBrowserActionContribution[];
    settings?: readonly ResolvedSettingsContribution[];
    notifications?: readonly ResolvedNotificationCategoryContribution[];
    notificationChannels?: readonly ResolvedNotificationChannelContribution[];
    events?: readonly ResolvedEventContribution[];
    executionRunProfiles?: readonly ResolvedExecutionRunProfileContribution[];
    roles?: readonly ResolvedRoleContribution[];
    workflows?: readonly ResolvedWorkflowContribution[];
    botTemplates?: readonly ResolvedBotTemplateContribution[];
    crews?: readonly ResolvedCrewContribution[];
    inputTypes?: readonly ResolvedInputTypeContribution[];
    atmospherePictures?: readonly ResolvedAtmospherePictureContribution[];
    sounds?: readonly ResolvedSoundContribution[];
    themes?: readonly ResolvedThemeContribution[];
    registrySources?: readonly ResolvedRegistrySourceContribution[];
    backupDestinations?: readonly ResolvedBackupDestinationContribution[];
    machineRoles?: readonly ResolvedMachineRoleContribution[];
    deploymentTargets?: readonly ResolvedDeploymentTargetContribution[];
    subjectKinds?: readonly ResolvedSubjectKindContribution[];
    healthCheckKinds?: readonly ResolvedHealthCheckKindContribution[];
    storeKinds?: readonly ResolvedStoreKindContribution[];
    machineRecipes?: readonly ResolvedMachineRecipeContribution[];
    machineSetupPresets?: readonly ResolvedMachineSetupPresetContribution[];
    languageServers?: readonly ResolvedLanguageServerContribution[];
    skills?: readonly ResolvedSkillContribution[];
    machineProvisioners?: readonly ResolvedMachineProvisionerContribution[];
    accessProviders?: readonly ResolvedAccessProviderContribution[];
    dragSources?: readonly ResolvedDragSourceContribution[];
    workItems?: readonly ResolvedWorkItemsContribution[];
    dropTargets?: readonly ResolvedDropTargetContribution[];
    mcpServers?: readonly ResolvedMcpServerContribution[];
    mcpDiscoverySources?: readonly ResolvedMcpDiscoverySourceContribution[];
    managedDependencies?: readonly ResolvedInstallableContribution[];
    systemTools?: readonly ResolvedSystemToolContribution[];
    requestInterceptors?: readonly ResolvedRequestInterceptorContribution[];
    scmHostingProviders?: readonly ResolvedScmHostingProviderContribution[];
    scmBackends?: readonly ResolvedScmBackendContribution[];
    connectedAccountDescriptors?: readonly ResolvedConnectedAccountDescriptorContribution[];
    voiceProviders?: readonly ResolvedVoiceProviderContribution[];
    accountCollections?: readonly ResolvedAccountCollectionContribution[];
    pluginContributionPoints?: readonly ResolvedPluginContributionPointDeclaration[];
    targetedPluginContributions?: readonly ResolvedTargetedPluginContributionDeclaration[];
    activationTargets?: readonly ResolvedActivationTarget[];
    /** Exact current materialization IDs captured with this contribution input. */
    materializationIdsByPluginId?: Readonly<Record<string, string>>;
    /** Canonical committed generations used by cold targeted-contribution admission. */
    immutableGenerationIdsByPluginId?: Readonly<Record<string, string>>;
    /** Candidate-local activation occurrences; never persisted or published before adoption. */
    occurrenceIdsByPluginId?: Readonly<Record<string, PluginRuntimeOccurrenceId>>;
    pluginDiagnosticsByPluginId?: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
}>;

export type ResolvedContributionRegistry = Readonly<{
    /** Host-private identity diagnostics; never projected as declarations. */
    disabledActionIdentitiesByPluginId?: Readonly<Record<string, readonly PluginContributionIdentityV1[]>>;
    resolveActionContribution?: (identity: PluginContributionIdentityV1) =>
        | Readonly<{ status: 'available'; action: ResolvedActionContribution }>
        | Readonly<{ status: 'unavailable'; errorCode: 'plugin_disabled' }>
        | Readonly<{ status: 'unknown' }>;
    unavailablePlugins?: readonly import('@happier-dev/protocol/plugins/manifest/ingest').PluginUnavailableSourceDiagnostic[];
    pluginEnablementById?: Readonly<Record<string, ResolvedPluginEnablement>>;
    unavailableAgentPluginsByBackendId?: Readonly<Record<string, UnavailableAgentPlugin>>;
    introspectionContributions?: readonly PluginContributionIntrospectionCandidate[];
    uiViewsV2?: readonly ResolvedUiViewV2Contribution[];
    openableContentViewers?: readonly ResolvedOpenableContentViewerContribution[];
    uiSettingsGroupsV2?: readonly ResolvedUiSettingsGroupV2Contribution[];
    uiSettingsPagesV2?: readonly ResolvedUiSettingsPageV2Contribution[];
    uiListExtensionsV1?: readonly ResolvedUiListExtensionV1Contribution[];
    uiRenderersV2?: readonly ResolvedUiRendererV2Contribution[];
    uiTranslationsV2?: readonly ResolvedUiTranslationBundleV2Contribution[];
    composerReferences?: readonly ResolvedComposerReferenceContribution[];
    searchProviders?: readonly ResolvedSearchProviderContribution[];
    mediaSource?: readonly ResolvedMediaSourceContribution[];
    composerAttachments?: readonly ResolvedComposerAttachmentContribution[];
    composerControls?: readonly ResolvedComposerControlContribution[];
    composerRegions?: readonly ResolvedComposerRegionContribution[];
    agents: readonly ResolvedAgentContribution[];
    providers?: readonly ResolvedProviderContribution[];
    actions: readonly ResolvedActionContribution[];
    resources: readonly ResolvedResourceContribution[];
    promptAssets?: readonly ResolvedPromptAssetContribution[];
    structuredMessages?: readonly ResolvedStructuredMessageContribution[];
    sessionHeaderActions?: readonly ResolvedSessionHeaderActionContribution[];
    transcriptActivities?: readonly ResolvedTranscriptActivityContribution[];
    sessionInfoSections?: readonly ResolvedSessionInfoSectionContribution[];
    browserTargets?: readonly ResolvedBrowserTargetContribution[];
    browserActions?: readonly ResolvedBrowserActionContribution[];
    settings?: readonly ResolvedSettingsContribution[];
    notifications?: readonly ResolvedNotificationCategoryContribution[];
    notificationChannels?: readonly ResolvedNotificationChannelContribution[];
    events?: readonly ResolvedEventContribution[];
    /** Current cold Event-automation composer projection; never an Event store or activation registry. */
    automationEligibleEvents?: readonly ResolvedAutomationEligibleEvent[];
    executionRunProfiles?: readonly ResolvedExecutionRunProfileContribution[];
    roles?: readonly ResolvedRoleContribution[];
    workflows?: readonly ResolvedWorkflowContribution[];
    botTemplates?: readonly ResolvedBotTemplateContribution[];
    crews?: readonly ResolvedCrewContribution[];
    inputTypes?: readonly ResolvedInputTypeContribution[];
    atmospherePictures?: readonly ResolvedAtmospherePictureContribution[];
    sounds?: readonly ResolvedSoundContribution[];
    themes?: readonly ResolvedThemeContribution[];
    registrySources?: readonly ResolvedRegistrySourceContribution[];
    backupDestinations: readonly ResolvedBackupDestinationContribution[];
    machineRoles?: readonly ResolvedMachineRoleContribution[];
    deploymentTargets?: readonly ResolvedDeploymentTargetContribution[];
    subjectKinds?: readonly ResolvedSubjectKindContribution[];
    healthCheckKinds?: readonly ResolvedHealthCheckKindContribution[];
    storeKinds?: readonly ResolvedStoreKindContribution[];
    machineRecipes?: readonly ResolvedMachineRecipeContribution[];
    machineSetupPresets?: readonly ResolvedMachineSetupPresetContribution[];
    languageServers?: readonly ResolvedLanguageServerContribution[];
    skills?: readonly ResolvedSkillContribution[];
    machineProvisioners?: readonly ResolvedMachineProvisionerContribution[];
    accessProviders?: readonly ResolvedAccessProviderContribution[];
    dragSources?: readonly ResolvedDragSourceContribution[];
    workItems?: readonly ResolvedWorkItemsContribution[];
    dropTargets?: readonly ResolvedDropTargetContribution[];
    mcpServers?: readonly ResolvedMcpServerContribution[];
    mcpDiscoverySources?: readonly ResolvedMcpDiscoverySourceContribution[];
    managedDependencies?: readonly ResolvedInstallableContribution[];
    systemTools?: readonly ResolvedSystemToolContribution[];
    requestInterceptors?: readonly ResolvedRequestInterceptorContribution[];
    scmHostingProviders?: readonly ResolvedScmHostingProviderContribution[];
    scmBackends?: readonly ResolvedScmBackendContribution[];
    connectedAccountDescriptors?: readonly ResolvedConnectedAccountDescriptorContribution[];
    voiceProviders: readonly ResolvedVoiceProviderContribution[];
    accountCollections?: readonly ResolvedAccountCollectionContribution[];
    pluginContributionPoints?: readonly ResolvedPluginContributionPointDeclaration[];
    targetedPluginContributions?: readonly ResolvedTargetedPluginContributionDeclaration[];
    readAdmittedTargetedContributions?(request: Readonly<{
        targetPluginId: string;
        pointId: string;
        protocol: Readonly<{
            id: string;
            version: number;
        }>;
    }>): AdmittedTargetedContributionSnapshot | null;
    activationTargets: readonly ResolvedActivationTarget[];
    pluginDeclarations?: readonly import('@/plugins/discovery/load/installed').LoadedPlugin[];
    /** Exact current materialization IDs captured with this registry lease. */
    materializationIdsByPluginId?: Readonly<Record<string, string>>;
    immutableGenerationIdsByPluginId?: Readonly<Record<string, string>>;
    occurrenceIdsByPluginId?: Readonly<Record<string, PluginRuntimeOccurrenceId>>;
    actionsById?: ReadonlyMap<string, ResolvedActionContribution>;
    resourcesById?: ReadonlyMap<string, ResolvedResourceContribution>;
    promptAssetsById?: ReadonlyMap<string, ResolvedPromptAssetContribution>;
    structuredMessagesById?: ReadonlyMap<string, ResolvedStructuredMessageContribution>;
    sessionHeaderActionsById?: ReadonlyMap<string, ResolvedSessionHeaderActionContribution>;
    transcriptActivitiesById?: ReadonlyMap<string, ResolvedTranscriptActivityContribution>;
    sessionInfoSectionsById?: ReadonlyMap<string, ResolvedSessionInfoSectionContribution>;
    browserTargetsById?: ReadonlyMap<string, ResolvedBrowserTargetContribution>;
    browserActionsById?: ReadonlyMap<string, ResolvedBrowserActionContribution>;
    settingsById?: ReadonlyMap<string, ResolvedSettingsContribution>;
    notificationsById?: ReadonlyMap<string, ResolvedNotificationCategoryContribution>;
    notificationChannelsById?: ReadonlyMap<string, ResolvedNotificationChannelContribution>;
    eventsById?: ReadonlyMap<string, ResolvedEventContribution>;
    executionRunProfilesById?: ReadonlyMap<string, ResolvedExecutionRunProfileContribution>;
    managedDependenciesByKey?: ReadonlyMap<string, ResolvedInstallableContribution>;
    systemToolsById?: ReadonlyMap<string, ResolvedSystemToolContribution>;
    scmHostingProvidersById?: ReadonlyMap<string, ResolvedScmHostingProviderContribution>;
    scmBackendsById?: ReadonlyMap<string, ResolvedScmBackendContribution>;
    connectedAccountDescriptorsById: ReadonlyMap<string, ResolvedConnectedAccountDescriptorContribution>;
    catalogEntriesById: Readonly<Record<string, ResolvedCatalogEntry>>;
    agentDefinitionsById: ReadonlyMap<string, ResolvedAgentContribution>;
    providersByContributionKey: ReadonlyMap<string, ResolvedProviderContribution>;
    machineProvisionersByContributionKey?: ReadonlyMap<string, ResolvedMachineProvisionerContribution>;
    accessProvidersByContributionKey?: ReadonlyMap<string, ResolvedAccessProviderContribution>;
    pluginDiagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
}>;
