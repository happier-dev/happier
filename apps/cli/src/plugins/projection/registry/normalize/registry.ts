import type { PluginWorkItemsContributionV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { PluginMediaSourceContributionV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import type { PluginSubjectKindContributionV1 } from '@happier-dev/protocol/plugins/contributions/subjectKinds';
import type { PluginSoundContributionV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginBotTemplateContributionV1 } from '@happier-dev/protocol/plugins/contributions/botTemplates';
import type { PluginCrewContributionV1 } from '@happier-dev/protocol/plugins/contributions/crews';
import { resolvePluginLocalizedStringV2Text as displayText } from '@happier-dev/protocol/plugins/contributions/public-types';
import { projectTargetedContributionActionDefinition } from '@happier-dev/cli-common/plugins/registration';
import { spreadPreservingDeferredFields } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import { projectPluginActionReadOnlySideEffectClass } from '@happier-dev/protocol/plugins/actions/readOnly';
import { projectPluginActionInputDefinition, projectPluginActionLocalizedPresentation } from './actionInput';
import { admitPluginContributionGraph, type AdmittedPluginContributionGraph } from './admission';
import { DAEMON_EXCLUDED_UI_ONLY_CONTRIBUTION_FAMILIES, readPluginSemanticContributions, type PluginContributionCanonicalizer, type PluginSemanticContributionSelection } from './semantic';
import { canonicalizeProviderContributionKeyV1 } from '@happier-dev/protocol/providers/contribution-identity';
import type { PluginLanguageServerContributionV1 } from '@happier-dev/protocol/plugins/contributions/languageServers';
import type {
  ActionDefinitionV1,
  ParsedPluginAgentContributionV2,
  PluginBrowserActionContributionV1,
  PluginBrowserTargetContributionV1,
  PluginActionContributionV2,
  PluginAccountCollectionContributionV1,
  PluginExecutionRunProfileContributionV2,
  PluginRoleDeclarationV1,
  PluginWorkflowContributionV1,
  PluginInputTypeContributionV1,
  PluginAtmospherePictureContributionV1,
  PluginThemeContributionV1,
  PluginRegistrySourceContributionV1,
  PluginSkillContributionV1,
  PluginDragSourceContributionV1,
  PluginDropTargetContributionV1,
  ParsedPluginEventContributionV1,
  PluginHookContributionV2,
  PluginMcpDiscoverySourceContributionV1,
  PluginMcpServerContributionV1,
  PluginNotificationCategoryContributionV2,
  PluginNotificationChannelContributionV2,
  PluginOpenableContentViewerContributionV1,
  PluginPromptAssetContributionV1,
  PluginRequestInterceptorContributionV1,
  PluginResourceContributionV2,
  PluginDynamicResourceContributionV2,
  PluginPackagedResourceContributionV2,
  PluginSessionHeaderActionDescriptorV1,
  PluginTranscriptActivityContributionV1,
  PluginSessionInfoSectionContributionV1,
  PluginSettingsContributionV2,
  PluginSystemToolContributionV1,
  ScmHostingProviderContribution,
  PluginConnectedAccountDescriptorContributionV2,
  PluginSourceSpecV1,
  PluginUiRendererV2,
  PluginUiTranslationBundleV2,
  PluginUiViewV2,
  PluginCollectionListExtensionV1,
  PluginManagedDependencyContributionV2,
  ScmBackendContribution,
  ProviderContributionV1,
  VoiceProviderContribution,
  NormalizedPluginAccountCollectionContractV1,
  PluginCollectionMigrationArtifactReferenceV1,
  PluginContributionPointV1,
  PluginTargetedContributionV1,
  PluginComposerReferenceProviderContributionV1,
  PluginSearchProviderContributionV1,
  PluginComposerAttachmentContributionV1,
  PluginComposerControlContributionV1,
  PluginComposerRegionContributionV1,
} from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { isDynamicPluginResourceContributionV2 } from '@happier-dev/protocol/plugins/contributions/v2';
import { projectDeploymentTargetContributionV1, readDeploymentTargetReferenceRolesV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { PLUGIN_CONTRIBUTION_CATALOG_V2 } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { AccessProviderContributionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { pluginActionRequiresConfirmationPresentation, normalizePluginActionSlashV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { normalizePluginAccountCollectionContractsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { qualifyPluginEventIdV1 } from '@happier-dev/protocol/plugins/events/v1';
import { resolvePluginContributionHostAccessRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';
import type {
  PluginUiArtifactsManifestV2,
  PluginUiSettingsGroupV1,
  PluginUiSettingsPageV1,
} from '@happier-dev/protocol/plugins/ui';

import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { resolvePluginResourcePath } from '../../resources/package/resolve';
import type {
  ResolvedActionDefinition,
  ResolvedActionAdmittedTarget,
  ResolvedActionLocalizedPresentation,
  ResolvedEventDefinition,
  ResolvedResourceDefinition,
  ResolvedRoleContribution,
  PluginLocaleScopedIdentity,
} from '../types';

export type PluginOwnedContribution<T> = Readonly<{
  pluginId: string;
  pluginVersion?: string;
  identity?: PluginContributionIdentityV1;
  pluginRootPath: string;
  manifestPath: string;
  daemonEntryPath: string | null;
  devDaemonEntryPath?: string | null;
  sourceSpec: PluginSourceSpecV1;
  definition: T;
}>;

export type PluginOwnedSemanticContribution = PluginOwnedContribution<unknown> & Readonly<{
  pluginVersion: string;
  family: string;
  conflictKey: string | null;
  introspection: ReturnType<(typeof PLUGIN_CONTRIBUTION_CATALOG_V2)[number]['projectIntrospection']>;
}>;

export type PluginOwnedLocaleContribution<T> = Readonly<
  Omit<PluginOwnedContribution<T>, 'identity'> & {
    localeIdentity: PluginLocaleScopedIdentity;
  }
>;

export type PluginOwnedUiRendererContribution = PluginOwnedContribution<PluginUiRendererV2> & Readonly<{
  generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;

export type PluginOwnedClientExecutableContribution<T> = PluginOwnedContribution<T> & Readonly<{
  generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;

export type PluginOwnedVoiceProviderContribution = PluginOwnedContribution<VoiceProviderContribution> & Readonly<{
  generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
}>;

export type PluginOwnedActionContribution = PluginOwnedContribution<ResolvedActionDefinition> & Readonly<{
  admittedTarget: ResolvedActionAdmittedTarget;
  /** The Action's client execution target resolves only through this signed graph. */
  generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
  /** Exact author presentation retained for the daemon/UI localization path. */
  localizedPresentation?: ResolvedActionLocalizedPresentation;
}>;

export type PluginOwnedContributionPoint = PluginOwnedContribution<PluginContributionPointV1>;

export type PluginOwnedAccountCollectionContribution = PluginOwnedContribution<NormalizedPluginAccountCollectionContractV1> & Readonly<{
  generatedUiArtifactsManifest?: PluginUiArtifactsManifestV2;
  migrationArtifact?: PluginCollectionMigrationArtifactReferenceV1;
}>;
export type PluginOwnedOpenableContentViewerContribution = PluginOwnedContribution<PluginOpenableContentViewerContributionV1>;
export type PluginOwnedComposerReferenceContribution = PluginOwnedContribution<PluginComposerReferenceProviderContributionV1>;
export type PluginOwnedComposerAttachmentContribution = PluginOwnedContribution<PluginComposerAttachmentContributionV1>;
export type PluginOwnedComposerControlContribution = PluginOwnedContribution<PluginComposerControlContributionV1>;
export type PluginOwnedComposerRegionContribution = PluginOwnedContribution<PluginComposerRegionContributionV1>;

type PluginOwnedRoleContribution = PluginOwnedContribution<PluginRoleDeclarationV1>
  & Pick<ResolvedRoleContribution, 'displayName'>;

export type PluginContributionRegistry = Readonly<{
  admittedGraph: AdmittedPluginContributionGraph;
  semanticContributionsByFamily: ReadonlyMap<string, readonly PluginOwnedSemanticContribution[]>;
  uiViewsV2: readonly PluginOwnedContribution<PluginUiViewV2>[];
  openableContentViewers: readonly PluginOwnedOpenableContentViewerContribution[];
  uiRenderersV2: readonly PluginOwnedUiRendererContribution[];
  uiSettingsGroupsV2: readonly PluginOwnedContribution<PluginUiSettingsGroupV1>[];
  uiSettingsPagesV2: readonly PluginOwnedContribution<PluginUiSettingsPageV1>[];
  uiListExtensionsV1: readonly PluginOwnedContribution<PluginCollectionListExtensionV1>[];
  uiTranslationsV2: readonly PluginOwnedLocaleContribution<PluginUiTranslationBundleV2>[];
  composerReferences: readonly PluginOwnedComposerReferenceContribution[];
  composerAttachments: readonly PluginOwnedComposerAttachmentContribution[];
  composerControls: readonly PluginOwnedComposerControlContribution[];
  composerRegions: readonly PluginOwnedComposerRegionContribution[];
  agents: readonly PluginOwnedContribution<ParsedPluginAgentContributionV2>[];
  providers: readonly PluginOwnedContribution<ProviderContributionV1>[];
  actions: readonly PluginOwnedActionContribution[];
  hooks: readonly PluginOwnedContribution<PluginHookContributionV2>[];
  resources: readonly PluginOwnedClientExecutableContribution<ResolvedResourceDefinition>[];
  promptAssets: readonly PluginOwnedContribution<PluginPromptAssetContributionV1>[];
  sessionHeaderActions: readonly PluginOwnedContribution<PluginSessionHeaderActionDescriptorV1>[];
  searchProviders: readonly PluginOwnedContribution<PluginSearchProviderContributionV1>[];
  mediaSource: readonly PluginOwnedContribution<PluginMediaSourceContributionV1>[];
  transcriptActivities: readonly PluginOwnedContribution<PluginTranscriptActivityContributionV1>[];
  sessionInfoSections: readonly PluginOwnedContribution<PluginSessionInfoSectionContributionV1>[];
  browserTargets: readonly PluginOwnedContribution<PluginBrowserTargetContributionV1>[];
  browserActions: readonly PluginOwnedContribution<PluginBrowserActionContributionV1>[];
  settings: readonly PluginOwnedContribution<PluginSettingsContributionV2>[];
  notifications: readonly PluginOwnedContribution<PluginNotificationCategoryContributionV2>[];
  notificationChannels: readonly PluginOwnedContribution<PluginNotificationChannelContributionV2>[];
  events: readonly PluginOwnedContribution<ResolvedEventDefinition>[];
  executionRunProfiles: readonly PluginOwnedContribution<PluginExecutionRunProfileContributionV2>[];
  roles: readonly PluginOwnedRoleContribution[];
  workflows: readonly PluginOwnedContribution<PluginWorkflowContributionV1>[];
  botTemplates: readonly PluginOwnedContribution<PluginBotTemplateContributionV1>[];
  crews: readonly PluginOwnedContribution<PluginCrewContributionV1>[];
  inputTypes: readonly PluginOwnedContribution<PluginInputTypeContributionV1>[];
  atmospherePictures: readonly PluginOwnedContribution<PluginAtmospherePictureContributionV1>[];
  sounds: readonly PluginOwnedContribution<PluginSoundContributionV1>[];
  themes: readonly PluginOwnedContribution<PluginThemeContributionV1>[];
  registrySources: readonly PluginOwnedContribution<PluginRegistrySourceContributionV1>[];
  backupDestinations: readonly PluginOwnedContribution<import('@happier-dev/protocol').BackupDestinationContributionV1>[];
  machineRoles: readonly PluginOwnedContribution<import('@happier-dev/protocol/machines/roles/machineRolesV1').MachineRoleDeclarationV1>[];
  deploymentTargets: readonly PluginOwnedContribution<import('@happier-dev/protocol').DeploymentTargetContributionV1>[];
  subjectKinds: readonly PluginOwnedContribution<PluginSubjectKindContributionV1>[];
  healthCheckKinds: readonly PluginOwnedContribution<import('@happier-dev/protocol').HealthCheckKindContributionV1>[];
  storeKinds: readonly PluginOwnedContribution<import('@happier-dev/protocol').PluginStoreKindContributionV1>[];
  machineRecipes: readonly PluginOwnedContribution<import('@happier-dev/protocol').MachineRecipeV1>[];
  machineSetupPresets: readonly PluginOwnedContribution<import('@happier-dev/protocol').MachineSetupPresetContributionV1>[];
  languageServers: readonly PluginOwnedContribution<PluginLanguageServerContributionV1>[];
  skills: readonly PluginOwnedContribution<PluginSkillContributionV1>[];
  accessProviders: readonly PluginOwnedContribution<AccessProviderContributionV1>[];
  machineProvisioners: readonly PluginOwnedContribution<MachineProvisionerContributionV1>[];
  dragSources: readonly PluginOwnedClientExecutableContribution<PluginDragSourceContributionV1>[];
  workItems: readonly PluginOwnedClientExecutableContribution<PluginWorkItemsContributionV1>[];
  dropTargets: readonly PluginOwnedClientExecutableContribution<PluginDropTargetContributionV1>[];
  mcpServers: readonly PluginOwnedContribution<PluginMcpServerContributionV1>[];
  mcpDiscoverySources: readonly PluginOwnedContribution<PluginMcpDiscoverySourceContributionV1>[];
  scmHostingProviders: readonly PluginOwnedContribution<ScmHostingProviderContribution>[];
  scmBackends: readonly PluginOwnedContribution<ScmBackendContribution>[];
  connectedAccountDescriptors: readonly PluginOwnedClientExecutableContribution<PluginConnectedAccountDescriptorContributionV2>[];
  managedDependencies: readonly PluginOwnedContribution<PluginManagedDependencyContributionV2>[];
  systemTools: readonly PluginOwnedContribution<PluginSystemToolContributionV1>[];
  requestInterceptors: readonly PluginOwnedContribution<PluginRequestInterceptorContributionV1>[];
  voiceProviders: readonly PluginOwnedVoiceProviderContribution[];
  accountCollections: readonly PluginOwnedAccountCollectionContribution[];
  pluginContributionPoints: readonly PluginOwnedContributionPoint[];
  targetedPluginContributions: readonly PluginOwnedContribution<PluginTargetedContributionV1>[];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeVoiceProviderDefinition(
  pluginId: string,
  definition: VoiceProviderContribution,
): VoiceProviderContribution {
  if (definition.kind !== 'conversation' || !definition.execution) return definition;
  const agent = definition.execution.agent;
  const execution = Object.freeze({
    ...definition.execution,
    agent: createPluginContributionIdentity(
      typeof agent === 'string' ? { pluginId, localId: agent } : agent,
    ),
  });
  const settings = definition.settings;
  if (!settings?.connectedServicesBinding) {
    return Object.freeze({ ...definition, execution });
  }
  const connectedServicesBinding = settings.connectedServicesBinding;
  const bindingAgent = createPluginContributionIdentity(
    typeof connectedServicesBinding.agent === 'string'
      ? { pluginId, localId: connectedServicesBinding.agent }
      : connectedServicesBinding.agent,
  );
  if (
    bindingAgent.pluginId !== execution.agent.pluginId
    || bindingAgent.localId !== execution.agent.localId
  ) {
    throw new Error(
      'Voice Connected Services binding Agent must match its Agent-session realtime execution Agent',
    );
  }
  return Object.freeze({
    ...definition,
    execution,
    settings: Object.freeze({
      ...settings,
      connectedServicesBinding: Object.freeze({
        ...connectedServicesBinding,
        agent: bindingAgent,
      }),
    }),
  });
}

export function toActionDefinition(definition: PluginActionContributionV2): ResolvedActionDefinition {
  const kindVersion: ActionDefinitionV1['kindVersion'] = 1;
  const safety: ActionDefinitionV1['safety'] = definition.dangerLevel === 'safe' ? 'safe' : 'danger';
  // Deferred bundled schemas stay deferred through this projection.
  const normalized = spreadPreservingDeferredFields<ReturnType<typeof projectTargetedContributionActionDefinition>
    & ReturnType<typeof projectPluginActionInputDefinition>>(
    projectTargetedContributionActionDefinition(definition),
    projectPluginActionInputDefinition(definition),
  );
  const presented = {
    kindVersion,
    id: definition.id,
    title: displayText(definition.title),
    ...(definition.confirmVerb === undefined ? {} : { confirmVerb: definition.confirmVerb }),
    ...(definition.irreversible === undefined ? {} : { irreversible: definition.irreversible }),
    ...(definition.icon ? { icon: definition.icon } : {}),
    description: definition.description ? displayText(definition.description) : null,
    safety,
    placements: [],
    slash: normalizePluginActionSlashV2(definition.slash),
    bindings: definition.tool ? { mcpToolName: definition.tool.name } : null,
    examples: definition.tool?.examples ?? null,
    ...(definition.toolExposure === undefined ? {} : { toolExposure: definition.toolExposure }),
    execution: definition.execution,
    surfaces: {
      ui: definition.surfaces.includes('ui'),
      voice: definition.surfaces.includes('voice'),
      agent: definition.surfaces.includes('agent'),
      mcp: definition.surfaces.includes('mcp'),
      cli: definition.surfaces.includes('cli'),
      rpc: false,
      // API invocation is a host-owned capability for dynamically installed
      // contributed Actions. It is intentionally independent from an
      // author-declared presentation surface, so manifests never grow a
      // parallel `api` declaration that can drift from the public ingress.
      // Invocation admission retains person-only authority independently of discovery.
      api: true,
      plugin: definition.surfaces.includes('plugin'),
    },
    ...(definition.personOnly ? { personOnly: true as const } : {}),
    ...(definition.contextualDefaults ? { contextualDefaults: definition.contextualDefaults } : {}),
    ...(definition.sessionTarget ? { sessionTarget: definition.sessionTarget } : {}),
    ...(definition.widgetMetric ? { widgetMetric: definition.widgetMetric } : {}),
    ...(definition.workflowReading ? { workflowReading: definition.workflowReading } : {}),
    ...(definition.confirmationWhen === undefined ? {} : { confirmationWhen: definition.confirmationWhen }),
    ...(definition.approvalScope === undefined ? {} : { approvalScope: definition.approvalScope }),
    ...(definition.approvalInputCustody === undefined ? {} : { approvalInputCustody: definition.approvalInputCustody }),
    ...(definition.secretInputPaths === undefined ? {} : { secretInputPaths: definition.secretInputPaths }),
    ...(definition.readOnly === undefined ? {} : { readOnly: definition.readOnly,
      sideEffectClass: projectPluginActionReadOnlySideEffectClass(definition.readOnly) }),
    ...(definition.changesAccount === undefined ? {} : { changesAccount: definition.changesAccount }),
    ...(definition.readsAccountContent === undefined ? {} : { readsAccountContent: definition.readsAccountContent }),
    ...(definition.returnsContent === undefined ? {} : { returnsContent: definition.returnsContent }),
    ...(definition.operation ? { operation: definition.operation } : {}),
    scopes: definition.scopes,
    ...(definition.placementBindings ? { placementBindings: [...definition.placementBindings] } : {}),
    availability: definition.availability,
    hostAccess: definition.hostAccess,
    priority: definition.priority,
  } satisfies Omit<ActionDefinitionV1, 'execution' | 'inputSchema' | 'inputHints' | 'outputSchema'> & Readonly<{
    personOnly?: PluginActionContributionV2['personOnly'];
    confirmationWhen?: PluginActionContributionV2['confirmationWhen'];
    approvalScope?: PluginActionContributionV2['approvalScope'];
    approvalInputCustody?: PluginActionContributionV2['approvalInputCustody'];
    secretInputPaths?: PluginActionContributionV2['secretInputPaths'];
    readOnly?: PluginActionContributionV2['readOnly'];
    changesAccount?: PluginActionContributionV2['changesAccount'];
    readsAccountContent?: PluginActionContributionV2['readsAccountContent'];
    inputSchema?: PluginActionContributionV2['inputSchema'];
    execution: PluginActionContributionV2['execution'];
  }>;
  if (definition.dangerLevel === 'safe') {
    return Object.freeze(spreadPreservingDeferredFields<ResolvedActionDefinition>(normalized, presented,
      { safety: 'safe', dangerLevel: 'safe' }));
  }
  if (pluginActionRequiresConfirmationPresentation(definition.surfaces, definition.dangerLevel) && !definition.confirmation) {
    throw new Error(`Non-safe plugin action '${definition.id}' has no confirmation metadata after manifest normalization`);
  }
  return Object.freeze(spreadPreservingDeferredFields<ResolvedActionDefinition>(normalized, presented, {
    safety: 'danger',
    dangerLevel: definition.dangerLevel,
    ...(definition.confirmation ? { confirmation: definition.confirmation } : {}),
  }));
}

function toResourceDefinition(definition: PluginResourceContributionV2): ResolvedResourceDefinition {
  if (isDynamicPluginResourceContributionV2(definition)) {
    const dynamic = definition as PluginDynamicResourceContributionV2;
    return Object.freeze({
      kindVersion: 1,
      id: dynamic.id,
      type: dynamic.kind,
      source: 'dynamic',
      contentType: dynamic.contentType,
      scope: dynamic.scope,
      ...(dynamic.valueContract === undefined ? {} : { valueContract: dynamic.valueContract }),
      ...(dynamic.execution === undefined ? {} : { execution: dynamic.execution }),
      ...(dynamic.sessionInbox === undefined ? {} : { sessionInbox: dynamic.sessionInbox }),
      ...(dynamic.hostAccess === undefined ? {} : { hostAccess: Object.freeze([...dynamic.hostAccess]) }),
      ...(dynamic.maxBytes === undefined ? {} : { maxBytes: dynamic.maxBytes }),
    });
  }
  const packaged = definition as PluginPackagedResourceContributionV2;
  return Object.freeze({
    kindVersion: 1,
    id: packaged.id,
    type: packaged.kind,
    source: 'packaged',
    path: packaged.path,
    ...(packaged.digest ? { digest: packaged.digest } : {}),
    ...(packaged.contentType ? { contentType: packaged.contentType } : {}),
  });
}

function toEventDefinition(pluginId: string, definition: ParsedPluginEventContributionV1): ResolvedEventDefinition {
  return Object.freeze({
    ...definition,
    id: qualifyPluginEventIdV1(pluginId, definition.id),
    localId: definition.id,
  });
}

export function projectPluginContributionRegistry(params: Readonly<{
  canonicalize: PluginContributionCanonicalizer;
  loadedPlugins: readonly LoadedPlugin[];
  referencePlugins?: readonly LoadedPlugin[];
  referenceGraph?: AdmittedPluginContributionGraph;
  admittedGraph?: AdmittedPluginContributionGraph;
  pluginEnablementById?: Parameters<typeof admitPluginContributionGraph>[0]['pluginEnablementById'];
  loadDiagnosticsByPluginId?: Parameters<typeof admitPluginContributionGraph>[0]['loadDiagnosticsByPluginId'];
  providerContributionKeys?: readonly string[];
  contributionDomain?: 'providers' | 'daemonRuntime';
  agentIdentity?: PluginContributionIdentityV1;
}>): PluginContributionRegistry {
  const admittedGraph = params.admittedGraph ?? admitPluginContributionGraph(params);
  const selectedProviderKeys = params.providerContributionKeys && new Set(params.providerContributionKeys.map(canonicalizeProviderContributionKeyV1));
  const selection: PluginSemanticContributionSelection | undefined = params.agentIdentity
    ? { family: 'agents' as const, keys: new Set([buildQualifiedPluginContributionKey(params.agentIdentity)]) }
    : selectedProviderKeys || params.contributionDomain === 'providers'
      ? { family: 'providers' as const, keys: selectedProviderKeys }
      : params.contributionDomain === 'daemonRuntime'
        ? { excludeFamilies: DAEMON_EXCLUDED_UI_ONLY_CONTRIBUTION_FAMILIES }
        : undefined;
  const semanticContributionsByFamily = new Map<string, PluginOwnedSemanticContribution[]>();
  const uiViewsV2: PluginOwnedContribution<PluginUiViewV2>[] = [];
  const openableContentViewers: PluginOwnedOpenableContentViewerContribution[] = [];
  const uiRenderersV2: PluginOwnedUiRendererContribution[] = [];
  const uiSettingsGroupsV2: PluginOwnedContribution<PluginUiSettingsGroupV1>[] = [];
  const uiSettingsPagesV2: PluginOwnedContribution<PluginUiSettingsPageV1>[] = [];
  const uiListExtensionsV1: PluginOwnedContribution<PluginCollectionListExtensionV1>[] = [];
  const uiTranslationsV2: PluginOwnedLocaleContribution<PluginUiTranslationBundleV2>[] = [];
  const agents: PluginOwnedContribution<ParsedPluginAgentContributionV2>[] = [];
  const providers: PluginOwnedContribution<ProviderContributionV1>[] = [];
  const actions: PluginOwnedActionContribution[] = [];
  const hooks: PluginOwnedContribution<PluginHookContributionV2>[] = [];
  const resources: PluginOwnedClientExecutableContribution<ResolvedResourceDefinition>[] = [];
  const promptAssets: PluginOwnedContribution<PluginPromptAssetContributionV1>[] = [];
  const sessionHeaderActions: PluginOwnedContribution<PluginSessionHeaderActionDescriptorV1>[] = [];
  const searchProviders: PluginOwnedContribution<PluginSearchProviderContributionV1>[] = [];
  const mediaSource: PluginOwnedContribution<PluginMediaSourceContributionV1>[] = [];
  const transcriptActivities: PluginOwnedContribution<PluginTranscriptActivityContributionV1>[] = [];
  const sessionInfoSections: PluginOwnedContribution<PluginSessionInfoSectionContributionV1>[] = [];
  const browserTargets: PluginOwnedContribution<PluginBrowserTargetContributionV1>[] = [];
  const browserActions: PluginOwnedContribution<PluginBrowserActionContributionV1>[] = [];
  const settings: PluginOwnedContribution<PluginSettingsContributionV2>[] = [];
  const notifications: PluginOwnedContribution<PluginNotificationCategoryContributionV2>[] = [];
  const notificationChannels: PluginOwnedContribution<PluginNotificationChannelContributionV2>[] = [];
  const events: PluginOwnedContribution<ResolvedEventDefinition>[] = [];
  const executionRunProfiles: PluginOwnedContribution<PluginExecutionRunProfileContributionV2>[] = [];
  const roles: PluginOwnedRoleContribution[] = [];
  const workflows: PluginOwnedContribution<PluginWorkflowContributionV1>[] = [];
  const botTemplates: PluginOwnedContribution<PluginBotTemplateContributionV1>[] = [];
  const crews: PluginOwnedContribution<PluginCrewContributionV1>[] = [];
  const inputTypes: PluginOwnedContribution<PluginInputTypeContributionV1>[] = [];
  const atmospherePictures: PluginOwnedContribution<PluginAtmospherePictureContributionV1>[] = [];
  const sounds: PluginOwnedContribution<PluginSoundContributionV1>[] = [];
  const themes: PluginOwnedContribution<PluginThemeContributionV1>[] = [];
  const registrySources: PluginOwnedContribution<PluginRegistrySourceContributionV1>[] = [];
  const backupDestinations: PluginOwnedContribution<import('@happier-dev/protocol').BackupDestinationContributionV1>[] = [];
  const machineRoles: PluginOwnedContribution<import('@happier-dev/protocol/machines/roles/machineRolesV1').MachineRoleDeclarationV1>[] = [];
  const deploymentTargets: PluginOwnedContribution<import('@happier-dev/protocol').DeploymentTargetContributionV1>[] = [];
  const subjectKinds: PluginOwnedContribution<PluginSubjectKindContributionV1>[] = [];
  const healthCheckKinds: PluginOwnedContribution<import('@happier-dev/protocol').HealthCheckKindContributionV1>[] = [];
  const storeKinds: PluginOwnedContribution<import('@happier-dev/protocol').PluginStoreKindContributionV1>[] = [];
  const machineRecipes: PluginOwnedContribution<import('@happier-dev/protocol').MachineRecipeV1>[] = [];
  const machineSetupPresets: PluginOwnedContribution<import('@happier-dev/protocol').MachineSetupPresetContributionV1>[] = [];
  const languageServers: PluginOwnedContribution<PluginLanguageServerContributionV1>[] = [];
  const skills: PluginOwnedContribution<PluginSkillContributionV1>[] = [];
  const accessProviders: PluginOwnedContribution<AccessProviderContributionV1>[] = [];
  const machineProvisioners: PluginOwnedContribution<MachineProvisionerContributionV1>[] = [];
  const dragSources: PluginOwnedClientExecutableContribution<PluginDragSourceContributionV1>[] = [];
  const workItems: PluginOwnedClientExecutableContribution<PluginWorkItemsContributionV1>[] = [];
  const dropTargets: PluginOwnedClientExecutableContribution<PluginDropTargetContributionV1>[] = [];
  const mcpServers: PluginOwnedContribution<PluginMcpServerContributionV1>[] = [];
  const mcpDiscoverySources: PluginOwnedContribution<PluginMcpDiscoverySourceContributionV1>[] = [];
  const scmHostingProviders: PluginOwnedContribution<ScmHostingProviderContribution>[] = [];
  const scmBackends: PluginOwnedContribution<ScmBackendContribution>[] = [];
  const connectedAccountDescriptors: PluginOwnedClientExecutableContribution<PluginConnectedAccountDescriptorContributionV2>[] = [];
  const managedDependencies: PluginOwnedContribution<PluginManagedDependencyContributionV2>[] = [];
  const systemTools: PluginOwnedContribution<PluginSystemToolContributionV1>[] = [];
  const requestInterceptors: PluginOwnedContribution<PluginRequestInterceptorContributionV1>[] = [];
  const voiceProviders: PluginOwnedVoiceProviderContribution[] = [];
  const accountCollections: PluginOwnedAccountCollectionContribution[] = [];
  const pluginContributionPoints: PluginOwnedContributionPoint[] = [];
  const targetedPluginContributions: PluginOwnedContribution<PluginTargetedContributionV1>[] = [];
  const composerReferences: PluginOwnedComposerReferenceContribution[] = [];
  const composerAttachments: PluginOwnedComposerAttachmentContribution[] = [];
  const composerControls: PluginOwnedComposerControlContribution[] = [];
  const composerRegions: PluginOwnedComposerRegionContribution[] = [];

  for (const plugin of admittedGraph.loadedPlugins) {
    const semanticContributionsForPlugin = new Map<string, PluginOwnedSemanticContribution[]>();
    for (const contribution of readPluginSemanticContributions(plugin, selection, params.canonicalize)) {
      const familyContributions = semanticContributionsByFamily.get(contribution.family) ?? [];
      familyContributions.push(contribution);
      semanticContributionsByFamily.set(contribution.family, familyContributions);
      const pluginFamilyContributions = semanticContributionsForPlugin.get(contribution.family) ?? [];
      pluginFamilyContributions.push(contribution);
      semanticContributionsForPlugin.set(contribution.family, pluginFamilyContributions);
    }
    const readSemanticDefinitions = <T>(family: string): readonly T[] => (
      semanticContributionsForPlugin.get(family)?.map((entry) => entry.definition as T) ?? []
    );
    const deploymentRolesByAction = new Map<string, import('../types').ResolvedDeploymentTargetActionRole[]>();
    for (const target of readSemanticDefinitions<import('@happier-dev/protocol').DeploymentTargetContributionV1>('deploymentTargets')) {
      for (const binding of readDeploymentTargetReferenceRolesV1(target)) {
        if (binding.targetFamily !== 'actions') continue;
        const roles = deploymentRolesByAction.get(binding.reference) ?? [];
        roles.push(Object.freeze({ targetLocalId: target.id, targetKind: target.targetKind, role: binding.role }));
        deploymentRolesByAction.set(binding.reference, roles);
      }
    }

    for (const definition of readSemanticDefinitions<PluginContributionPointV1>('pluginContributionPoints')) {
      pluginContributionPoints.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginTargetedContributionV1>('targetedPluginContributions')) {
      targetedPluginContributions.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginComposerReferenceProviderContributionV1>('composerReferences')) {
      composerReferences.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginComposerAttachmentContributionV1>('composerAttachments')) {
      composerAttachments.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginComposerControlContributionV1>('composerControls')) {
      composerControls.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginComposerRegionContributionV1>('composerRegions')) {
      composerRegions.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    const accountCollectionDeclarations = readSemanticDefinitions<PluginAccountCollectionContributionV1>('accountCollections');
    for (const definition of normalizePluginAccountCollectionContractsV1({
      pluginId: plugin.pluginId,
      contributions: accountCollectionDeclarations,
    })) {
      const declaration = accountCollectionDeclarations.find((candidate) => candidate.id === definition.collectionId);
      accountCollections.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({
          pluginId: plugin.pluginId,
          localId: definition.collectionId,
        }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest
          ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest }
          : {}),
        ...(declaration?.migrationArtifact
          ? { migrationArtifact: declaration.migrationArtifact }
          : {}),
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginUiViewV2>('ui.views')) {
      uiViewsV2.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginOpenableContentViewerContributionV1>('openableContentViewers')) {
      openableContentViewers.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginUiRendererV2>('ui.renderers')) {
      uiRenderersV2.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest
          ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest }
          : {}),
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginUiSettingsGroupV1>('ui.settingsGroups')) {
      uiSettingsGroupsV2.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginUiSettingsPageV1>('ui.settingsPages')) {
      uiSettingsPagesV2.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginCollectionListExtensionV1>('ui.listExtensions')) {
      uiListExtensionsV1.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginUiTranslationBundleV2>('ui.translations')) {
      uiTranslationsV2.push({
        pluginId: plugin.pluginId,
        localeIdentity: { pluginId: plugin.pluginId, locale: definition.locale },
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<ParsedPluginAgentContributionV2>('agents')) {
      agents.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<ProviderContributionV1>('providers')) {
      providers.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({
          pluginId: plugin.pluginId,
          localId: definition.id,
        }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginActionContributionV2>('actions')) {
      const actionDefinition = toActionDefinition(definition);
      actions.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest
          ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest }
          : {}),
        localizedPresentation: projectPluginActionLocalizedPresentation(definition, actionDefinition),
        admittedTarget: Object.freeze({
          declaration: definition,
          ...(deploymentRolesByAction.has(definition.id)
            ? { deploymentTargetRoles: Object.freeze(deploymentRolesByAction.get(definition.id)!) }
            : {}),
          hostAccessRequests: resolvePluginContributionHostAccessRequestsV2({
            manifest: plugin.manifest,
            pluginId: plugin.pluginId,
            contribution: { family: 'actions', localId: definition.id },
            requestIds: definition.hostAccess,
          }),
          historyGapSources: Object.freeze(plugin.manifest.contributes.events.flatMap((event) => {
            const source = event.kind === 'event' && event.automation?.eligible === true
              ? event.automation.source : null;
            if (source?.historyGapResetActionRef?.pluginId !== plugin.pluginId
              || source.historyGapResetActionRef.localId !== definition.id) return [];
            return [Object.freeze({
              eventLocalId: event.id,
              purposeBindings: source.connectedAccountPurposeBindings ?? Object.freeze([]),
            })];
          })),
          surfaces: Object.freeze(Object.entries(actionDefinition.surfaces).flatMap(([surface, enabled]) => enabled ? [surface] : [])),
        }),
        definition: actionDefinition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginHookContributionV2>('hooks')) {
      hooks.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginResourceContributionV2>('resources')) {
      const normalized = toResourceDefinition(definition);
      const resourcePath = normalized.path;
      if (resourcePath) {
        const resolvedPath = resolvePluginResourcePath({
          pluginRootPath: plugin.pluginRootPath,
          resourcePath,
        });
        if (!resolvedPath) {
          continue;
        }
        resources.push({
          pluginId: plugin.pluginId,
          pluginRootPath: plugin.pluginRootPath,
          manifestPath: plugin.manifestPath,
          daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
          sourceSpec: plugin.sourceSpec,
          definition: Object.freeze({
            ...normalized,
            path: resolvedPath.relativePath,
          }),
        });
        continue;
      }
      resources.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest } : {}),
        definition: normalized,
      });
    }

    for (const definition of readSemanticDefinitions<PluginSessionHeaderActionDescriptorV1>('sessionHeaderActions')) {
      sessionHeaderActions.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginSearchProviderContributionV1>('searchProviders')) {
      searchProviders.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginMediaSourceContributionV1>('mediaSource')) {
      mediaSource.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginTranscriptActivityContributionV1>('transcriptActivities')) {
      transcriptActivities.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginSessionInfoSectionContributionV1>('sessionInfoSections')) {
      sessionInfoSections.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginBrowserTargetContributionV1>('browserTargets')) {
      browserTargets.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginBrowserActionContributionV1>('browserActions')) {
      browserActions.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginSettingsContributionV2>('settings')) {
      settings.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginPromptAssetContributionV1>('promptAssets')) {
      promptAssets.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginNotificationCategoryContributionV2>('notifications')) {
      notifications.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginNotificationChannelContributionV2>('notificationChannels')) {
      notificationChannels.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<ParsedPluginEventContributionV1>('events')) {
      events.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition: toEventDefinition(plugin.pluginId, definition),
      });
    }

    for (const definition of readSemanticDefinitions<PluginExecutionRunProfileContributionV2>('executionRunProfiles')) {
      executionRunProfiles.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginMcpServerContributionV1>('mcp.servers')) {
      mcpServers.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginMcpDiscoverySourceContributionV1>('mcp.discoverySources')) {
      mcpDiscoverySources.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<ScmHostingProviderContribution>('scmHostingProviders')) {
      scmHostingProviders.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({
          pluginId: plugin.pluginId,
          localId: definition.id,
        }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<ScmBackendContribution>('scmBackends')) {
      scmBackends.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({
          pluginId: plugin.pluginId,
          localId: definition.id,
        }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginConnectedAccountDescriptorContributionV2>('connectedAccountDescriptors')) {
      connectedAccountDescriptors.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest } : {}),
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginManagedDependencyContributionV2>('managedDependencies')) {
      managedDependencies.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginSystemToolContributionV1>('systemTools')) {
      systemTools.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginRequestInterceptorContributionV1>('requestInterceptors')) {
      requestInterceptors.push({
        pluginId: plugin.pluginId,
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginRoleDeclarationV1>('roles')) {
      roles.push({
        pluginId: plugin.pluginId,
        displayName: displayText(plugin.manifest.displayName),
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginWorkflowContributionV1>('workflows')) {
      workflows.push({
        pluginId: plugin.pluginId,
        pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginBotTemplateContributionV1>('botTemplates')) {
      botTemplates.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginCrewContributionV1>('crews')) {
      crews.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginInputTypeContributionV1>('inputTypes')) {
      inputTypes.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').MachineRecipeV1>('machineRecipes')) {
      machineRecipes.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').MachineSetupPresetContributionV1>('machineSetupPresets')) {
      machineSetupPresets.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').DeploymentTargetContributionV1>('deploymentTargets')) {
      deploymentTargets.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition: projectDeploymentTargetContributionV1(definition),
      });
    }
    for (const definition of readSemanticDefinitions<PluginSubjectKindContributionV1>('subjectKinds')) {
      subjectKinds.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').HealthCheckKindContributionV1>('healthCheckKinds')) {
      healthCheckKinds.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').PluginStoreKindContributionV1>('storeKinds')) {
      storeKinds.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol').BackupDestinationContributionV1>('backupDestinations')) {
      backupDestinations.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<import('@happier-dev/protocol/machines/roles/machineRolesV1').MachineRoleDeclarationV1>('machineRoles')) {
      machineRoles.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginRegistrySourceContributionV1>('registrySources')) {
      registrySources.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginLanguageServerContributionV1>('languageServers')) {
      languageServers.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginSkillContributionV1>('skills')) {
      skills.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginAtmospherePictureContributionV1>('atmospherePictures')) {
      atmospherePictures.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginSoundContributionV1>('sounds')) {
      sounds.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }
    for (const definition of readSemanticDefinitions<PluginThemeContributionV1>('themes')) {
      themes.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }

    for (const definition of readSemanticDefinitions<AccessProviderContributionV1>('accessProviders')) {
      accessProviders.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }

    for (const definition of readSemanticDefinitions<MachineProvisionerContributionV1>('machineProvisioners')) {
      machineProvisioners.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
      });
    }

    for (const definition of readSemanticDefinitions<PluginWorkItemsContributionV1>('workItems')) {
      workItems.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
        ...(plugin.generatedUiArtifactsManifest ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest } : {}),
      });
    }
    for (const definition of readSemanticDefinitions<PluginDragSourceContributionV1>('dragSources')) {
      dragSources.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
        ...(plugin.generatedUiArtifactsManifest ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest } : {}),
      });
    }
    for (const definition of readSemanticDefinitions<PluginDropTargetContributionV1>('dropTargets')) {
      dropTargets.push({
        pluginId: plugin.pluginId, pluginVersion: plugin.manifest.version,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath, manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath, devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec, definition,
        ...(plugin.generatedUiArtifactsManifest ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest } : {}),
      });
    }

    for (const definition of readSemanticDefinitions<VoiceProviderContribution>('voiceProviders')) {
      voiceProviders.push({
        pluginId: plugin.pluginId,
        identity: createPluginContributionIdentity({ pluginId: plugin.pluginId, localId: definition.id }),
        pluginRootPath: plugin.pluginRootPath,
        manifestPath: plugin.manifestPath,
        daemonEntryPath: plugin.daemonEntryPath,
        devDaemonEntryPath: plugin.devDaemonEntryPath,
        sourceSpec: plugin.sourceSpec,
        ...(plugin.generatedUiArtifactsManifest
          ? { generatedUiArtifactsManifest: plugin.generatedUiArtifactsManifest }
          : {}),
        definition: normalizeVoiceProviderDefinition(plugin.pluginId, definition),
      });
    }


  }

  return Object.freeze({
    admittedGraph,
    semanticContributionsByFamily: Object.freeze(new Map(
      [...semanticContributionsByFamily.entries()].map(([family, contributions]) => [family, Object.freeze(contributions)]),
    )),
    uiViewsV2: Object.freeze(uiViewsV2),
    openableContentViewers: Object.freeze(openableContentViewers),
    uiRenderersV2: Object.freeze(uiRenderersV2),
    uiSettingsGroupsV2: Object.freeze(uiSettingsGroupsV2),
    uiSettingsPagesV2: Object.freeze(uiSettingsPagesV2),
    uiListExtensionsV1: Object.freeze(uiListExtensionsV1),
    uiTranslationsV2: Object.freeze(uiTranslationsV2),
    composerReferences: Object.freeze(composerReferences),
    composerAttachments: Object.freeze(composerAttachments),
    composerControls: Object.freeze(composerControls),
    composerRegions: Object.freeze(composerRegions),
    agents: Object.freeze(agents),
    providers: Object.freeze(providers),
    actions: Object.freeze(actions),
    hooks: Object.freeze(hooks),
    resources: Object.freeze(resources),
    promptAssets: Object.freeze(promptAssets),
    sessionHeaderActions: Object.freeze(sessionHeaderActions),
    searchProviders: Object.freeze(searchProviders),
    mediaSource: Object.freeze(mediaSource),
    transcriptActivities: Object.freeze(transcriptActivities),
    sessionInfoSections: Object.freeze(sessionInfoSections),
    browserTargets: Object.freeze(browserTargets),
    browserActions: Object.freeze(browserActions),
    settings: Object.freeze(settings),
    notifications: Object.freeze(notifications),
    notificationChannels: Object.freeze(notificationChannels),
    events: Object.freeze(events),
    executionRunProfiles: Object.freeze(executionRunProfiles),
    roles: Object.freeze(roles),
    workflows: Object.freeze(workflows),
    botTemplates: Object.freeze(botTemplates),
    crews: Object.freeze(crews),
    inputTypes: Object.freeze(inputTypes),
    atmospherePictures: Object.freeze(atmospherePictures),
    sounds: Object.freeze(sounds),
    themes: Object.freeze(themes),
    registrySources: Object.freeze(registrySources),
    backupDestinations: Object.freeze(backupDestinations),
    machineRoles: Object.freeze(machineRoles),
    deploymentTargets: Object.freeze(deploymentTargets),
    subjectKinds: Object.freeze(subjectKinds),
    healthCheckKinds: Object.freeze(healthCheckKinds),
    storeKinds: Object.freeze(storeKinds),
    machineRecipes: Object.freeze(machineRecipes),
    machineSetupPresets: Object.freeze(machineSetupPresets),
    languageServers: Object.freeze(languageServers),
    skills: Object.freeze(skills),
    accessProviders: Object.freeze(accessProviders),
    machineProvisioners: Object.freeze(machineProvisioners),
    dragSources: Object.freeze(dragSources),
    workItems: Object.freeze(workItems),
    dropTargets: Object.freeze(dropTargets),
    mcpServers: Object.freeze(mcpServers),
    mcpDiscoverySources: Object.freeze(mcpDiscoverySources),
    scmHostingProviders: Object.freeze(scmHostingProviders),
    scmBackends: Object.freeze(scmBackends),
    connectedAccountDescriptors: Object.freeze(connectedAccountDescriptors),
    managedDependencies: Object.freeze(managedDependencies),
    systemTools: Object.freeze(systemTools),
    requestInterceptors: Object.freeze(requestInterceptors),
    voiceProviders: Object.freeze(voiceProviders),
    accountCollections: Object.freeze(accountCollections),
    pluginContributionPoints: Object.freeze(pluginContributionPoints),
    targetedPluginContributions: Object.freeze(targetedPluginContributions),
  });
}
