import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { ConnectedAccountActionFormSelectionV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { TeamCredentialResourceCatalogEntryV1Schema } from '../teams/credentials/resourceV1.js';
import * as zMini from '../zodRuntimePolicy.js';
export { buildPluginBrowserProjectionEntryId, normalizePluginBrowserProjection, EMPTY_PLUGIN_BROWSER_PROJECTION,
  type PluginBrowserProjectionEntry, type PluginBrowserTargetProjection, type PluginBrowserActionProjectionEntry,
  type PluginBrowserActionProjection, type PluginBrowserProjectionModel } from './browserProjection.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginUiResourceContentV1Schema } from '../plugins/ui/resourceContent.js';
import { PluginUiDeclaredResourceBindingV1Schema } from '../plugins/ui/resourceBinding.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { PluginActionFailureResponseV1Schema } from '../plugins/actions/failureResponse.js';
import { PluginMediaSourceContributionV1Schema, pluginMediaSourcePresentationId } from '../plugins/contributions/mediaSource.js';
import { PluginUiResourceLinkV1Schema } from '../plugins/contributions/ui/resourceLinks.js';
import { PluginUiAppPageRouteAliasesV1Schema } from '../plugins/contributions/ui/routeAliases.js';
import { PluginUiFailureActionsBindingV1Schema } from '../plugins/contributions/ui/failureActions.js';
import { z } from '../zodRuntimePolicy.js';
import { PluginProjectionSourceV2Schema, PluginProjectionBrandAssetV2Schema } from './pluginCatalogPresentation.js';
export { PluginProjectionSourceV2Schema, PluginProjectionBrandAssetV2Schema,
  type PluginProjectionSourceV2, type PluginProjectionBrandAssetV2 } from './pluginCatalogPresentation.js';
import { InputPathSchema, LocalizedInputHintsSchema } from '../inputs/inputFields.js';
import { InputPredicateSchema } from '../inputs/inputPredicates.js';
import { WidgetConnectedAccountPurposeBindingV1Schema } from '../widgets/widgetConnectedAccountPurposeBindingV1.js';
import { WidgetSizeDeclarationV1Schema } from '../widgets/widgetPresentationV1.js';
import { WidgetPublicSnapshotPresentationV1Schema } from '../widgets/widgetPublicSnapshotV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { PluginHostedHtmlSourceV1Schema } from '../plugins/contributions/ui/hostedHtmlSourceV1.js';
import { PluginUiHostedHtmlRequestedCapabilitiesV1Schema } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import { PluginUiWidgetAreaDeclarationsV1Schema } from '../plugins/contributions/ui/widgetAreas.js';
import { PluginUiMachineServiceReadReferenceV1Schema, DaemonMachineServiceLogsResourceReadRequestSchema, DaemonMachineServiceLogsResourceWatchOpenRequestSchema,
  DaemonMachineServiceLogsResourceWatchNextRequestSchema, DaemonMachineServiceLogsResourceWatchCloseRequestSchema,
  DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS, DAEMON_PLUGIN_UI_RESOURCE_WATCH_MAX_WAIT_MS } from './machineServiceLogsResource.js';
export { DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS, DAEMON_PLUGIN_UI_RESOURCE_WATCH_MAX_WAIT_MS,
  DAEMON_PLUGIN_UI_RESOURCE_WATCH_DEFAULT_WAIT_MS } from './machineServiceLogsResource.js';
import {
  PluginSourceCustodyV1Schema,
  pluginSourceCustodyV1Equal,
  type PluginSourceCustodyV1,
} from '../plugins/runtime/sourceCustody.js';
import {
  PluginMachineExecutionOriginV1Schema,
  PluginMachineMaterializationExecutionOriginV1Schema,
  getPluginMachineExecutionOriginRef,
  type PluginMachineExecutionOriginV1,
} from '../machines/administration/pluginMachineExecutionOriginV1.js';
import { PluginExecutionTargetV2Schema } from '../plugins/manifest/v2.js';
import { PluginSkillLibraryContentV1Schema } from '../prompts/library/skills/skillReadV1.js';
import { PluginWorkItemsContributionV1Schema } from '../plugins/contributions/workItems.js';
import { PluginNotificationCategoryContributionV2Schema } from '../plugins/contributions/notifications.js';
import { PluginSessionInboxResourceBindingV1Schema } from '../plugins/contributions/ui/sessionInbox.js';
import { PluginCollectionListExtensionV1Schema, readPluginWidgetHeaderInputV2 } from '../plugins/contributions/ui/v2.js';
import { DeploymentTargetContributionV1Schema } from '../plugins/contributions/deploymentTargets.js';
import { PluginSubjectKindContributionV1Schema } from '../plugins/contributions/subjectKinds.js';
import { HealthCheckKindContributionV1Schema } from '../plugins/contributions/healthCheckKinds.js';
import { PluginStoreKindContributionV1Schema } from '../plugins/contributions/storeKinds.js';
import { PluginBotTemplateContributionV1Schema } from '../plugins/contributions/botTemplates.js';
import { PluginCrewContributionV1Schema } from '../plugins/contributions/crews.js';

import {
  DaemonPluginStructuredMessageActionExecuteRequestSchema,
} from '../plugins/actions/daemonInvocationV1.js';
export {
  DaemonPluginHostPresentedComposerCurrentIntentV1Schema,
  DaemonPluginStructuredMessageActionExecuteRequestSchema,
  DaemonPluginStructuredMessageActionInvocationV1Schema,
  DaemonPluginStructuredMessageActionMountedBindingSchema,
  type DaemonPluginHostPresentedComposerCurrentIntentV1,
  type DaemonPluginStructuredMessageActionExecuteRequest,
  type DaemonPluginStructuredMessageActionInvocationV1,
  type DaemonPluginStructuredMessageActionMountedBinding,
} from '../plugins/actions/daemonInvocationV1.js';

import {
  ActionInputHintsSchema,
  ActionInputPathSchema,
} from '../actions/actionInputHints.js';
import { ActionOperationDeclarationV1Schema } from '../actions/operations/v1.js';
import { ActionReturnsContentV1Schema, ActionToolExposureSchema } from '../actions/metadata.js';
import { ActionSessionTargetDeclarationV1Schema } from '../actions/sessionTargetV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountRefSchema as CanonicalQualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../connect/connectedAccountPurposeIdentity.js';
import { ConnectedServiceIdSchema } from '../connect/connectedServiceBindings.js';
import { ConnectedAccountPurposeDeclarationV1Schema } from '../connect/connectedAccountPurposes.js';
import {
  PluginActionConfirmationV2Schema,
  PluginActionConfirmationWhenV2Schema,
  PluginActionDangerLevelV2Schema,
  PluginActionExecutionV2Schema,
  PluginActionIconV2Schema,
  PluginActionPlacementBindingsV2Schema,
  PluginActionScopeV2Schema,
  PluginActionSlashV2Schema,
  PluginActionSurfaceV2Schema,
  PluginActionContributionV2Schema,
  type PluginActionContributionV2,
  pluginActionRequiresConfirmationPresentation,
  hasValidPluginConnectedAccountPurposeBindingsV2,
} from '../plugins/actions/v2.js';
import { PluginActionPresentUserAuthorizationFactsSchema } from '../plugins/actions/invocation.js';
import { PluginUiArtifactDigestV1Schema } from '../plugins/ui/artifactIntegrity.js';
import { PluginUiHostMethodV1Schema } from '../plugins/ui/hostApiDefinition.js';
import {
  PluginUiQualifiedActionReferenceV1Schema as CanonicalPluginUiQualifiedActionReferenceV1Schema,
} from '../plugins/ui/hostApiRequests.js';
import { PluginUiReadAuthorityReferenceV1Schema, PluginUiResourceSubscriptionEventV1Schema } from '../plugins/ui/subscriptions.js';
import { PluginUiResolvedSemanticCommandV1Schema } from '../plugins/ui/semanticCommands.js';
import {
  ComposerSurfaceRoleV1Schema,
} from '../plugins/ui/composer.js';
import {
  PluginAgentCapabilitiesV2Schema,
  AgentSessionModeDescriptorSchema,
  AgentStateRequestCoverageOptionsSchema,
  PluginAgentCatalogV2Schema,
  AgentUiProjectedDeclarationV1Schema,
  PluginResourceContextV1Schema,
  PluginDynamicResourceScopeV1Schema,
  PluginDynamicResourceExecutionV1Schema,
  PluginResourceKindV2Schema,
  PluginWorkflowContributionV1Schema,
  PluginSystemToolContributionV1Schema,
  PluginInputTypeContributionV1Schema,
  PluginAtmospherePictureContributionV1Schema,
  PluginSoundContributionV1Schema,
  PluginThemeContributionV1Schema,
  PluginRegistrySourceContributionV1Schema,
  PluginLanguageServerContributionV1Schema,
  PluginSkillContributionV1Schema,
  PluginDragSourceContributionV1Schema,
  PluginDropTargetContributionV1Schema,
} from '../plugins/contributions/v2.js';
import {
  PluginDescriptorClearWhenEmptyV1Schema,
  PluginDescriptorRedactionV1Schema,
} from '../plugins/contributions/_descriptors.js';
import {
  PluginAvailabilityDescriptorV2Schema,
  PluginJsonSchemaV2Schema,
  PluginJsonValueV2Schema,
  PluginLocalizedStringV2Schema,
} from '../plugins/contributions/publicTypes.js';
import { AutomationEligibleEventCatalogEntryV1Schema } from './automationEligibleEvents.js';
export {
  DaemonContributionRegistryProjectionAutomationEligibleEventActionV1Schema,
  type DaemonContributionRegistryProjectionAutomationEligibleEventActionV1,
  projectAutomationEligibleEventsCatalogV1,
} from './automationEligibleEvents.js';
import {
  readPluginSettingManagedServiceOrigin,
  readPluginSettingSecretCustody,
  PluginSettingAnalyticsV2Schema,
  PluginSettingFieldIdV2Schema,
  PluginSettingLevelsV1Schema,
  PluginSettingFieldPresentationV2Schema,
  PluginSettingFieldSchemaV2Schema,
  PluginSettingManagedServiceOriginV1Schema,
  PluginSecretCustodyV1Schema,
  PluginSettingsScopeRefV1Schema,
  PluginSettingsPresentationV2Schema,
  type PluginSettingFieldSchemaV2,
  type PluginSettingFieldV2,
  type PluginSettingsContributionV2,
} from '../plugins/contributions/settings.js';
import { PLUGIN_ACCOUNT_SETTINGS_LIMITS_V1 } from '../plugins/settings/accountSettingsLimits.js';
import { PluginUiHeaderActionPresentationV1Schema } from '../plugins/contributions/ui/sessionHeaderActions.js';
import {
  PluginDeclarativeDocumentSourceV1Schema,
  PluginUiRendererV2Schema,
  type PluginUiRendererV2,
} from '../plugins/contributions/ui/v2.js';
import { PluginContributionPointV1Schema, PluginTargetedContributionV1Schema, type PluginContributionPointV1, type PluginTargetedContributionV1 } from '../plugins/contributions/targetedContributions.js';
import {
  PluginDeclarativeProjectedModelV1Schema,
} from '../plugins/contributions/ui/declarativeProjectedModelV1.js';
import {
  PluginUiContainerV1Schema,
  PluginUiDestinationBindingV1Schema,
  PluginUiInlineSurfaceRoleV1Schema,
  PluginUiSurfaceBindingV1Schema,
} from '../plugins/contributions/ui/surfaceRegistry.js';
import { PluginAgentCliMetadataSchema } from '../plugins/contributions/agentCliMetadata.js';
import { PluginOptionalStringSchema } from '../plugins/_shared.js';
import {
  PluginBackendExternalSessionSourceDeclarationV1Schema,
} from '../plugins/backendDefinitionV1.js';
import {
  PluginContributionIdentityV1Schema as CanonicalPluginContributionIdentityV1Schema,
  PluginContributionLocalIdSchema as CanonicalPluginContributionLocalIdSchema,
  qualifyPluginContributionReferenceV1,
} from '../plugins/contributionIdentity.js';
import {
  ComposerReferenceCandidatePageV1Schema,
  ComposerReferenceTriggerV1Schema,
  normalizeComposerReferenceQueryV1,
} from '../plugins/contributions/composerReferenceProviders.js';
import { PluginComposerAttachmentContributionV1Schema } from '../plugins/contributions/composerAttachments.js';
import { MachineProvisionerContributionV1Schema } from '../plugins/contributions/machineProvisioners.js';
import { AccessProviderContributionV1Schema } from '../plugins/contributions/accessProviders.js';
import { BackupDestinationContributionV1Schema } from '../plugins/contributions/backupDestinations.js';
import { MachineRecipeReferenceV1Schema } from '../machines/setup/machineRecipeV1.js';
import { MachinePublishedMetadataV1Schema } from '../machines/machinePublishedContentV1.js';
import { validateProjectedExecutionOrigin } from './projectedExecutionOrigin.js';
import { PluginProjectedMachineRecipeEntryV1Schema, PluginProjectedMachineSetupPresetEntryV1Schema } from './machineSetupProjection.js';
export { PluginProjectedMachineRecipeEntryV1Schema, PluginProjectedMachineSetupPresetEntryV1Schema,
  type PluginProjectedMachineRecipeEntryV1, type PluginProjectedMachineSetupPresetEntryV1 } from './machineSetupProjection.js';
import { PluginComposerControlContributionV1Schema } from '../plugins/contributions/composerControls.js';
import { PluginComposerRegionContributionV1Schema } from '../plugins/contributions/composerRegions.js';
import { OpenableContentViewerSelectorV1Schema } from '../plugins/openableContent.js';
import { PluginIdSchema as CanonicalPluginIdSchema } from '../plugins/pluginId.js';
import {
  PluginUiRuntimeOccurrenceIdV1Schema as CanonicalPluginUiRuntimeOccurrenceIdV1Schema,
  PluginUiTargetedContributionContributorV1Schema,
  PluginUiTargetedContributionProtocolV1Schema,
  PluginUiTargetedContributionSurfaceV1Schema,
  PluginUiTargetedContributionSurfacePresentationV1Schema,
  PluginUiTargetedContributionTargetV1Schema,
  PluginUiTargetedContributionsV1Schema,
  type PluginUiTargetedContributionsV1,
} from '../plugins/ui/targetedContributions.js';
import {
  NormalizedPluginCollectionUiQueryDescriptorV1Schema,
  PluginCollectionContractDigestV1Schema,
  PluginCollectionSchemaVersionV1Schema,
} from '../plugins/data/collectionsV1.js';
import {
  assertPluginProjectionFamilyIdsV2,
} from '../plugins/contributions/catalog.js';
import { ConnectedAccountUiProjectionEntryV1Schema } from '../connect/connectedAccountUiProjectionV1.js';
import { AgentProviderRequirementsV1Schema } from '../providers/compatibility/v1.js';
import { ProviderContributionV1Schema } from '../providers/contributions/v1.js';
import { buildQualifiedPluginContributionKey, createPluginContributionIdentity, parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import {
  PluginContributionIntrospectionProjectionV1Schema,
  PluginDiagnosticRecordV1Schema,
  mapPluginSourceToDiagnosticSource,
} from './pluginContributionIntrospection.js';

const QualifiedConnectedAccountRefSchema = lazyZodSchema(() => asProtocolZod(CanonicalQualifiedConnectedAccountRefSchema));
const PluginContributionIdentityV1Schema = lazyZodSchema(() => asProtocolZod(CanonicalPluginContributionIdentityV1Schema));
const PluginContributionLocalIdSchema = lazyZodSchema(() => asProtocolZod(CanonicalPluginContributionLocalIdSchema));
const PluginIdSchema = lazyZodSchema(() => asProtocolZod(CanonicalPluginIdSchema));
const PluginUiQualifiedActionReferenceV1Schema = lazyZodSchema(() => asProtocolZod(
  CanonicalPluginUiQualifiedActionReferenceV1Schema,
));
const PluginUiRuntimeOccurrenceIdV1Schema = lazyZodSchema(() => asProtocolZod(
  CanonicalPluginUiRuntimeOccurrenceIdV1Schema,
));

const DaemonReactNativeHostRuntimeIdentityStringV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const DaemonReactNativeHostRuntimeIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  platform: z.enum(['android', 'ios']),
  channel: z.enum(['development', 'internal', 'store']),
  rawUpdateChannel: z.optional(DaemonReactNativeHostRuntimeIdentityStringV1Schema),
  appVersion: z.optional(DaemonReactNativeHostRuntimeIdentityStringV1Schema),
  nativeApplicationVersion: z.optional(DaemonReactNativeHostRuntimeIdentityStringV1Schema),
  nativeBuildVersion: z.optional(DaemonReactNativeHostRuntimeIdentityStringV1Schema),
  applicationId: z.optional(DaemonReactNativeHostRuntimeIdentityStringV1Schema),
}));
export type DaemonReactNativeHostRuntimeIdentityV1 = z.infer<
  typeof DaemonReactNativeHostRuntimeIdentityV1Schema
>;

/**
 * One exact physical hosted-frame adapter observed by the UI host. This is a
 * transport fact only: it does not attest to Artifact hosting, Account
 * eligibility, an endpoint, or any other server-owned admission condition.
 *
 * Keep the platform and adapter coupled. A renderer must never infer a native
 * adapter from a generic "web host" claim or substitute a browser iframe for
 * a packaged physical frame.
 */
export const DaemonHostedWebFrameCapabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('platform', [
  z.strictObject({
    platform: z.literal('web'),
    adapter: z.literal('domIframe'),
  }),
  z.strictObject({
    platform: z.literal('desktop'),
    adapter: z.literal('wry'),
  }),
  z.strictObject({
    platform: z.literal('ios'),
    adapter: z.literal('WKWebView'),
  }),
  z.strictObject({
    platform: z.literal('android'),
    adapter: z.literal('WebViewAssetLoader'),
  }),
]));
export type DaemonHostedWebFrameCapabilityV1 = z.infer<
  typeof DaemonHostedWebFrameCapabilityV1Schema
>;

/**
 * A mounted plugin target as the client knows it: the plugin and the runtime
 * occurrence its current catalog row named. A targeted read returns the
 * daemon's *current* snapshot tagged with its own occurrence; the client
 * remounts when that tag differs. Only effects are occurrence-fenced.
 */
export const DaemonContributionRegistryProjectionMountedTargetV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: PluginIdSchema,
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
}));
export type DaemonContributionRegistryProjectionMountedTargetV1 = z.infer<
  typeof DaemonContributionRegistryProjectionMountedTargetV1Schema
>;

/**
 * The client facts that select what the daemon projects for this caller:
 * translation locale and the renderers this client can actually host.
 */
const DaemonContributionRegistryProjectionClientContextV1Shape = {
  machineId: z.string().check(z.trim(), z.minLength(1)),
  /**
   * The caller's display locale. The UI selects Resource locales on demand;
   * transitional inline bundles retain preferred-plus-English narrowing until
   * I18NRES step 4 removes the final inline producer.
   */
  locale: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(64))),
  reactNativeHostRuntimeIdentity: z.optional(DaemonReactNativeHostRuntimeIdentityV1Schema),
  hostedWebFrameCapability: z.optional(DaemonHostedWebFrameCapabilityV1Schema),
};

function rejectMismatchedClientPlatforms(
  value: Readonly<{
    reactNativeHostRuntimeIdentity?: DaemonReactNativeHostRuntimeIdentityV1;
    hostedWebFrameCapability?: DaemonHostedWebFrameCapabilityV1;
  }>,
  context: z.core.$RefinementCtx,
): void {
  if (
    value.reactNativeHostRuntimeIdentity
    && value.hostedWebFrameCapability
    && value.reactNativeHostRuntimeIdentity.platform !== value.hostedWebFrameCapability.platform
  ) {
    context.addIssue({
      code: "custom",
      message: 'native runtime identity and hosted frame capability must report the same physical platform',
    });
  }
}

/** Full discovery and named exact reads share the current registry authority. */
export const DaemonContributionRegistryProjectionDescribeRequestSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    ...DaemonContributionRegistryProjectionClientContextV1Shape,
    selection: z.literal('mountedActions'),
    /** Current callers for the mounted target and its prepared children. */
    callers: z.array(asProtocolZod(PluginUiTargetedContributionTargetV1Schema)).check(z.minLength(1)),
    /** Qualified callees; their current execution placement and form hints are projected in place. */
    actions: z.array(PluginContributionIdentityV1Schema),
    /** As below. This request is closed, so a daemon from before the field refuses it and the reader asks again without. */
    actionSecretInputPaths: z.optional(z.literal(true)),
  }).check(z.superRefine(rejectMismatchedClientPlatforms)),
  z.strictObject({
    ...DaemonContributionRegistryProjectionClientContextV1Shape,
    selection: z.literal('skills'),
    skillIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  }).check(z.superRefine(rejectMismatchedClientPlatforms)),
  z.strictObject({
    ...DaemonContributionRegistryProjectionClientContextV1Shape,
    selection: z.literal('mcpServer'),
    mcpServer: PluginContributionIdentityV1Schema,
  }).check(z.superRefine(rejectMismatchedClientPlatforms)),
  z.strictObject({
    ...DaemonContributionRegistryProjectionClientContextV1Shape,
    selection: z.literal('workflowSource'),
    workflowSource: PluginContributionIdentityV1Schema,
  }).check(z.superRefine(rejectMismatchedClientPlatforms)),
  z.looseObject({
    ...DaemonContributionRegistryProjectionClientContextV1Shape,
    /** Explicit offer: old Event readers must never receive an unknown authority-bearing binding. */
    supportedEventObservationBindingVersions: z.optional(z.array(z.literal(1))),
    /** Old strict Agent readers receive the released source declaration shape. */
    externalSessionNativeImport: z.optional(z.literal(true)),
    /** Only a reader that asks receives `secretInputPaths` on an Action; an older strict reader would refuse the reply. */
    actionSecretInputPaths: z.optional(z.literal(true)),
    /** Older daemons ignore this hint and return the full projection with the same Event bindings. */
    automationEventsOnly: z.optional(z.literal(true)),
    /** Safely ignorable by older daemons: an unmatched witness returns the full response. */
    knownProjectionDigest: z.optional(z.string()),
    /** Opt-in digest-only manifest; older daemons safely return the full reply. */
    deferredSections: z.optional(z.literal(true)),
    /** Offer a reader that can reattach the selected Machine's binding values. */
    sectionBindingOverlay: z.optional(z.literal(true)),
    /** Demand for whole bodies that can fit beside the first digest manifest. */
    sectionDemand: z.optional(z.array(z.string())),
    /** Only used after a matching daemon advertised its digest manifest. */
    sectionRead: z.optional(z.strictObject({ digest: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
      offset: z.number().check(z.int(), z.minimum(0)),
      includeDigests: z.optional(z.array(z.string().check(z.regex(/^[a-f0-9]{64}$/u)))) })),
    /** Named reads project only the catalog slice required by their caller. */
    selection: z.optional(z.enum(['agents', 'settings', 'connectedAccountAdmission', 'workflowMaterialization', 'machineRecipes'])),
    /** Omitted selects the family; an explicit empty selection reads no recipe bodies. */
    recipeRefs: z.optional(z.readonly(z.array(MachineRecipeReferenceV1Schema))),
    /** Safely ignorable hint for workflowMaterialization: narrow actionsById to these plugins; older daemons ignore it and return all Actions. */
    actionPluginIds: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
  }).check(z.superRefine((value, context) => {
    rejectMismatchedClientPlatforms(value, context);
    if (value.recipeRefs !== undefined && value.selection !== 'machineRecipes') {
      context.addIssue({ code: 'custom', path: ['recipeRefs'], message: 'Recipe refs require the machineRecipes selection' });
    }
    if (value.actionPluginIds !== undefined && value.selection !== 'workflowMaterialization') {
      context.addIssue({ code: 'custom', path: ['actionPluginIds'], message: 'Action plugin ids require the workflowMaterialization selection' });
    }
    if ('skillIds' in value) context.addIssue({ code: 'custom', path: ['skillIds'], message: 'Skill ids require the skills selection' });
    if (value.automationEventsOnly && (value.selection !== undefined || value.knownProjectionDigest !== undefined
      || value.deferredSections !== undefined)) {
      context.addIssue({ code: 'custom', path: ['automationEventsOnly'], message: 'Event catalog reads have no other projection demand' });
    }
    if (value.selection !== undefined && value.knownProjectionDigest !== undefined) {
      context.addIssue({ code: 'custom', path: ['knownProjectionDigest'], message: 'A projection digest requires full discovery' });
    }
    if ((value.selection !== undefined && value.deferredSections !== undefined)
      || ((value.sectionRead !== undefined || value.sectionDemand !== undefined) && value.deferredSections !== true)) {
      context.addIssue({ code: 'custom', message: 'Section reads require negotiated full discovery' });
    }
    if (value.sectionDemand !== undefined && value.sectionRead !== undefined) {
      context.addIssue({ code: 'custom', message: 'Section demand belongs to the initial Describe' });
    }
  })),
]));
export type DaemonContributionRegistryProjectionDescribeRequest = z.infer<
  typeof DaemonContributionRegistryProjectionDescribeRequestSchema
>;

/**
 * A cold, current Event Automation composer entry. This is deliberately a
 * response sibling rather than a field in the generic PluginProjectionV2:
 * Event authoring consumes it, while the generic projection remains a broad
 * display catalog with no Event-store or setup-binding ownership.
 */
export const DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema: zMini.ZodMiniObject<(ReturnType<typeof zMini.safeExtend<typeof AutomationEligibleEventCatalogEntryV1Schema, {
    setupSurface: z.ZodMiniOptional<z.ZodMiniLazy<typeof DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema>>;
}>>)['shape'], zMini.core.$strict> = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.safeExtend(AutomationEligibleEventCatalogEntryV1Schema, {
  setupSurface: z.optional(z.lazy(
    () => DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema,
  )),
})).check(zMini.superRefine((entry, context) => {
  const eventIdentity = entry.event.identity;
  if (!entry.setupSurface) return;
  if (
    entry.setupSurface.contribution.pluginId !== eventIdentity.pluginId
    || entry.setupSurface.occurrenceId !== entry.event.occurrenceId
    || entry.setupSurface.contributorTargetedContributions.target.pluginId !== eventIdentity.pluginId
    || entry.setupSurface.contributorTargetedContributions.target.occurrenceId
      !== entry.event.occurrenceId
    || !entry.setupSurface.contributorTargetedContributions.target.sourceCustody
    || !entry.event.sourceCustody
    || !pluginSourceCustodyV1Equal(
      entry.setupSurface.contributorTargetedContributions.target.sourceCustody,
      entry.event.sourceCustody,
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ['setupSurface'],
      message: 'Automation setup Surface must carry the exact admitted Event plugin authority.',
    });
  }
})));
export type DaemonContributionRegistryProjectionAutomationEligibleEventV1 = z.infer<
  typeof DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema
>;

export const DaemonContributionRegistryProjectionAutomationEligibleEventsV1Schema: z.ZodMiniArray<typeof DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema> = lazyZodSchema(() => z.array(
  DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
));
export type DaemonContributionRegistryProjectionAutomationEligibleEventsV1 = z.infer<
  typeof DaemonContributionRegistryProjectionAutomationEligibleEventsV1Schema
>;


/**
 * The per-mount read: only the current contributions to one target plugin's
 * declared points and complete Resource declarations for its selected plugins.
 * It never carries or requires the machine-wide projection.
 */
export const DaemonPluginUiTargetedContributionsReadRequestSchema = lazyZodSchema(() => z.strictObject({
  ...DaemonContributionRegistryProjectionClientContextV1Shape,
  pluginId: PluginIdSchema,
  /** Account targets request the Machine's actual source declarations without a Machine target occurrence. */
  readMode: z.optional(z.literal('sourceDeclarations')),
  /** Select one source at the Machine query owner. Omit for targeted discovery. */
  sourcePluginId: z.optional(PluginIdSchema),
  knownSourceRevision: z.optional(z.string().check(z.minLength(1))),
}).check(z.superRefine(rejectMismatchedClientPlatforms)));
export type DaemonPluginUiTargetedContributionsReadRequest = z.infer<
  typeof DaemonPluginUiTargetedContributionsReadRequestSchema
>;

/** A current Machine source slice; each declaration retains its actual occurrence and custody. */
export type DaemonPluginTargetedSourceDeclarationV1 = {
  manifest: {
    id: string;
    contributes: {
      actions: PluginActionContributionV2[];
      pluginContributionPoints: PluginContributionPointV1[];
      targetedPluginContributions: PluginTargetedContributionV1[];
      ui: { renderers: PluginUiRendererV2[] };
    };
  };
  occurrenceId: string;
  sourceCustody: PluginSourceCustodyV1;
  /** Actions on this occurrence whose authored result contract the Machine holds. */
  actionResultContractIds?: string[];
};
export const DaemonPluginTargetedSourceDeclarationV1Schema: z.ZodMiniType<DaemonPluginTargetedSourceDeclarationV1> = lazyZodSchema(() => z.strictObject({
  manifest: z.strictObject({
    id: PluginIdSchema,
    contributes: z.strictObject({
      actions: z.array(PluginActionContributionV2Schema),
      pluginContributionPoints: z.array(PluginContributionPointV1Schema),
      targetedPluginContributions: z.array(PluginTargetedContributionV1Schema),
      ui: z.strictObject({ renderers: z.array(PluginUiRendererV2Schema) }),
    }),
  }),
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  sourceCustody: PluginSourceCustodyV1Schema,
  actionResultContractIds: z.optional(z.array(PluginContributionLocalIdSchema)),
}).check(z.superRefine((row, context) => {
  if (!row.actionResultContractIds) return;
  const actionIds = new Set(row.manifest.contributes.actions.map(action => action.id));
  if (row.actionResultContractIds.some(id => !actionIds.delete(id))) {
    context.addIssue({ code: 'custom', path: ['actionResultContractIds'], message: 'Result contracts must uniquely name Actions from this declaration.' });
  }
})));

export type DaemonPluginUiTargetedContributionsReadResponse =
  | { status: 'sourceDeclarationsUnchanged'; pluginId: string; sourceRevision: string }
  | { status: 'sourceDeclarations'; pluginId: string; sourceRevision?: string; sourceDeclarations: DaemonPluginTargetedSourceDeclarationV1[];
      unavailablePlugins?: readonly PluginUnavailableSourceDiagnostic[] }
  | { status: 'current'; targetedContributions: PluginUiTargetedContributionsV1; targetedSurfaceMounts: DaemonPluginUiTargetedSurfaceMountV1[];
      resourceDeclarationsByPluginId?: DaemonPluginUiResourceDeclarationsByPluginIdV1 }
  | { status: 'unavailable'; code: string };

const DaemonPluginUiTargetedContributionsInlineReadResponseSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('current'),
  targetedContributions: PluginUiTargetedContributionsV1Schema,
  targetedSurfaceMounts: z.lazy(() => DaemonPluginUiTargetedSurfaceMountsV1Schema),
  resourceDeclarationsByPluginId: z.optional(z.lazy(() => DaemonPluginUiResourceDeclarationsByPluginIdV1Schema)),
}));

export const DaemonPluginUiTargetedContributionsReadResponseSchema: z.ZodMiniType<DaemonPluginUiTargetedContributionsReadResponse> = lazyZodSchema(() => z.union([
  z.strictObject({
    status: z.literal('sourceDeclarations'),
    pluginId: PluginIdSchema,
    sourceRevision: z.optional(z.string().check(z.minLength(1))),
    sourceDeclarations: z.array(DaemonPluginTargetedSourceDeclarationV1Schema),
    unavailablePlugins: z.optional(z.readonly(z.array(z.strictObject({
      pluginId: PluginIdSchema,
      code: z.string().check(z.minLength(1)),
    })))),
  }).check(z.superRefine((response, context) => {
    const plugins = new Set<string>();
    response.sourceDeclarations.forEach((row, index) => {
      if (plugins.has(row.manifest.id)
        || (row.manifest.id !== response.pluginId && row.manifest.contributes.targetedPluginContributions.length === 0)
        || row.manifest.contributes.targetedPluginContributions.some((entry) => entry.target.pluginId !== response.pluginId)) {
        context.addIssue({ code: 'custom', path: ['sourceDeclarations', index], message: 'Source declarations must uniquely address the requested target.' });
      }
      plugins.add(row.manifest.id);
    });
  })),
  z.strictObject({ status: z.literal('sourceDeclarationsUnchanged'), pluginId: PluginIdSchema,
    sourceRevision: z.string().check(z.minLength(1)) }),
  z.lazy(() => DaemonPluginUiTargetedContributionsSharedReadResponseSchema),
  DaemonPluginUiTargetedContributionsInlineReadResponseSchema,
  z.strictObject({
    status: z.literal('unavailable'),
    code: z.string().check(z.trim(), z.minLength(1)),
  }),
]));

/** The one natural Settings record selected by this projection entry. */
export const PluginProjectedSettingsScopeV2Schema = PluginSettingsScopeRefV1Schema;
export type PluginProjectedSettingsScopeV2 = z.infer<
  typeof PluginProjectedSettingsScopeV2Schema
>;

/**
 * Every daemon Settings/Secrets request repeats the selected portable server
 * identity at the receiver boundary. A machine id alone is not an authority:
 * it can be stale or collide across configured servers.
 */
const DaemonPluginSettingsExactTargetSchema = lazyZodSchema(() => z.strictObject({
  serverIdentityId: PluginMachineMaterializationExecutionOriginV1Schema.shape.serverIdentityId,
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));

export const DaemonPluginSettingsGetRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSettingsExactTargetSchema, {
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  scope: PluginSettingsScopeRefV1Schema,
})));
export type DaemonPluginSettingsGetRequest = z.infer<
  typeof DaemonPluginSettingsGetRequestSchema
>;

/**
 * Secret removal is a distinct mutation. In particular, `''` is valid setting
 * data and must never acquire deletion semantics from its value alone.
 */
export const DaemonPluginSettingsMutationSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('set'),
    // `z.unknown()` alone treats an object key as optional in Zod. A set
    // mutation must carry JSON data explicitly; omission is not deletion.
    value: z.unknown().check(z.refine((value) => value !== undefined, {
      message: 'A settings set mutation requires a value.',
    })),
  }),
  z.strictObject({
    kind: z.literal('delete'),
  }),
]));
export type DaemonPluginSettingsMutation = z.infer<
  typeof DaemonPluginSettingsMutationSchema
>;

export const DaemonPluginSettingsSetRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSettingsExactTargetSchema, {
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  scope: PluginSettingsScopeRefV1Schema,
  fieldId: z.string().check(z.trim(), z.minLength(1)),
  mutation: DaemonPluginSettingsMutationSchema,
  expectedRevision: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));
export type DaemonPluginSettingsSetRequest = z.infer<
  typeof DaemonPluginSettingsSetRequestSchema
>;

export const DaemonPluginSettingsSnapshotSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(1),
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  scope: exactAnswerPart(PluginSettingsScopeRefV1Schema),
  revision: z.string().check(z.trim(), z.minLength(1)),
  values: z._default(z.record(z.string(), z.unknown()), {}),
  redactedKeys: z._default(z.array(z.string().check(z.trim(), z.minLength(1))), []),
}));
export type DaemonPluginSettingsSnapshot = z.infer<
  typeof DaemonPluginSettingsSnapshotSchema
>;

export const DaemonPluginSettingsGetResponseSchema = createAnswerReadSchema(DaemonPluginSettingsSnapshotSchema);
export type DaemonPluginSettingsGetResponse = DaemonPluginSettingsSnapshot;

export const DaemonPluginSettingsSetResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('applied'),
    snapshot: DaemonPluginSettingsSnapshotSchema,
  }),
  z.strictObject({
    status: z.literal('conflict'),
    snapshot: DaemonPluginSettingsSnapshotSchema,
  }),
])));
export type DaemonPluginSettingsSetResponse = z.infer<
  typeof DaemonPluginSettingsSetResponseSchema
>;

/**
 * A Settings watch is a content-free, exact-daemon invalidation handshake.
 * The client retains only the last revision it observed so this transport can
 * tell it whether its record projection needs one canonical reread; neither
 * Settings values nor field identities ride this watch boundary.
 */
export const DaemonPluginSettingsWatchRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSettingsExactTargetSchema, {
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  scope: z.strictObject({ kind: z.literal('daemon') }),
  knownRevision: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));
export type DaemonPluginSettingsWatchRequest = z.infer<
  typeof DaemonPluginSettingsWatchRequestSchema
>;

export const DaemonPluginSettingsWatchResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), revision: z.string().check(z.trim(), z.minLength(1)) }),
  z.strictObject({ status: z.literal('changed'), revision: z.string().check(z.trim(), z.minLength(1)) }),
  z.strictObject({ status: z.literal('idle'), revision: z.string().check(z.trim(), z.minLength(1)) }),
])));
export type DaemonPluginSettingsWatchResponse = z.infer<
  typeof DaemonPluginSettingsWatchResponseSchema
>;

/**
 * Safe exact-machine projection over the current declared Secrets service.
 * The transport deliberately has no Settings scope and no secret-value field:
 * declarations route custody independently of Settings presentation scope.
 */
export const DaemonPluginSecretStatusRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSettingsExactTargetSchema, {
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  secretId: PluginSettingFieldIdV2Schema,
  /** Exact credential partition when the declaration is origin-bound. */
  canonicalOrigin: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));
export type DaemonPluginSecretStatusRequest = z.infer<
  typeof DaemonPluginSecretStatusRequestSchema
>;

export const DaemonPluginSecretStatusResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(1),
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  secretId: PluginSettingFieldIdV2Schema,
  state: z.enum(['configured', 'missing', 'denied', 'unavailable']),
  revision: z.string().check(z.trim(), z.minLength(1)),
})));
export type DaemonPluginSecretStatusResponse = z.infer<
  typeof DaemonPluginSecretStatusResponseSchema
>;

/** Explicit user-mediated creation/replacement never returns secret material. */
export const DaemonPluginSecretSetRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSecretStatusRequestSchema, {
  value: z.string(),
  expectedRevision: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));
export type DaemonPluginSecretSetRequest = z.infer<
  typeof DaemonPluginSecretSetRequestSchema
>;

export const DaemonPluginSecretSetResponseSchema = DaemonPluginSecretStatusResponseSchema;
export type DaemonPluginSecretSetResponse = DaemonPluginSecretStatusResponse;

/** Deletion is an explicit safe mutation and never returns secret material. */
export const DaemonPluginSecretDeleteRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginSecretStatusRequestSchema, {
  expectedRevision: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));
export type DaemonPluginSecretDeleteRequest = z.infer<
  typeof DaemonPluginSecretDeleteRequestSchema
>;

export const DaemonPluginSecretDeleteResponseSchema = DaemonPluginSecretStatusResponseSchema;
export type DaemonPluginSecretDeleteResponse = DaemonPluginSecretStatusResponse;

function isCanonicalBase64(value: string): boolean {
  return readCanonicalPaddedBase64DecodedLength(value) !== null;
}

export const DaemonPluginStructuredMessageActionExecuteResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), result: PluginJsonValueV2Schema }),
  PluginActionFailureResponseV1Schema,
])));
export type DaemonPluginStructuredMessageActionExecuteResponse = z.infer<
  typeof DaemonPluginStructuredMessageActionExecuteResponseSchema
>;

/**
 * One host-owned form option request. The caller names only a current target
 * Action field; the daemon derives any Connected Account purpose and service
 * scope from that Action's manifest and HostAccess declaration.
 */
export const DaemonPluginActionFormConnectedAccountOptionsResolveRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  expectedOccurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  qualifiedActionId: z.string().check(z.trim(), z.minLength(1)),
  fieldPath: ActionInputPathSchema,
}));
export type DaemonPluginActionFormConnectedAccountOptionsResolveRequest = z.infer<
  typeof DaemonPluginActionFormConnectedAccountOptionsResolveRequestSchema
>;

/** Native choices carry the exact declared sibling path; no credential material leaves the daemon. */
export const DaemonPluginActionFormConnectedAccountOptionSchema = lazyZodSchema(() => z.union([z.strictObject({
  value: ConnectedAccountActionFormSelectionV1Schema,
  label: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  sourceOwnerDisplayName: z.optional(TeamCredentialResourceCatalogEntryV1Schema.shape.sourceOwnerDisplayName.def.innerType),
}), z.strictObject({
  value: PluginContributionIdentityV1Schema,
  label: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  nativeServicePath: ActionInputPathSchema,
})]));
export type DaemonPluginActionFormConnectedAccountOption = z.infer<
  typeof DaemonPluginActionFormConnectedAccountOptionSchema
>;

export const DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true),
    options: z.array(DaemonPluginActionFormConnectedAccountOptionSchema).check(z.maxLength(256)),
    /**
     * The one Connected Account service the Action's HostAccess declaration scopes this field to. The daemon
     * derives it; a caller that offers connecting an account uses it instead of re-deriving the scope.
     */
    service: z.optional(PluginContributionIdentityV1Schema),
    /** The admitted field's purpose for offering setup methods that the Action can use. */
    purpose: z.optional(QualifiedConnectedAccountPurposeV1Schema),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().check(z.trim(), z.minLength(1)),
  }),
])));
export type DaemonPluginActionFormConnectedAccountOptionsResolveResponse = z.infer<
  typeof DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema
>;

/**
 * Reads one current Action's declared input/output schemas. The bulk projection
 * omits them; a reader asks for the one Action it is about to validate or
 * describe, pinned to the occurrence it projected. A reloaded plugin answers
 * `plugin_occurrence_stale` for the retired occurrence.
 */
export const DaemonPluginActionSchemasReadRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  expectedOccurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  qualifiedActionId: z.string().check(z.trim(), z.minLength(1)),
}));
export type DaemonPluginActionSchemasReadRequest = z.infer<
  typeof DaemonPluginActionSchemasReadRequestSchema
>;

export const DaemonPluginActionSchemasReadResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true),
    inputSchema: zMini.optional(PluginJsonSchemaV2Schema),
    outputSchema: zMini.optional(PluginJsonSchemaV2Schema),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().check(z.trim(), z.minLength(1)),
  }),
])));
export type DaemonPluginActionSchemasReadResponse = z.infer<
  typeof DaemonPluginActionSchemasReadResponseSchema
>;

/**
 * A picker search targets one projection-discovered composer-reference identity. It does
 * not carry a candidate or resolved context: candidate identity alone remains
 * the durable composer input, while resolution happens at reference dispatch.
 */
const DaemonPluginComposerReferenceSearchQueryV1Schema = lazyZodSchema(() => z.pipe(z.string().check(z.superRefine((value, context) => {
    try {
      normalizeComposerReferenceQueryV1(value);
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : 'Composer reference query is invalid.',
      });
    }
  })), z.transform((value) => normalizeComposerReferenceQueryV1(value))));

export const DaemonPluginComposerReferenceSearchRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  expectedOccurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  reference: PluginContributionIdentityV1Schema,
  // Older UI builds could only discover `@` references. Expand their missing
  // trigger at this seam rather than teaching a target runtime to guess.
  trigger: zMini._default(ComposerReferenceTriggerV1Schema, '@'),
  query: DaemonPluginComposerReferenceSearchQueryV1Schema,
}));
export type DaemonPluginComposerReferenceSearchRequest = z.infer<
  typeof DaemonPluginComposerReferenceSearchRequestSchema
>;

export const DaemonPluginComposerReferenceSearchResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true),
    reference: PluginContributionIdentityV1Schema,
    page: ComposerReferenceCandidatePageV1Schema,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().check(z.trim(), z.minLength(1)),
    reason: z.enum(['invalid_payload', 'stale_occurrence', 'unavailable', 'not_current']),
  }),
])));
export type DaemonPluginComposerReferenceSearchResponse = z.infer<
  typeof DaemonPluginComposerReferenceSearchResponseSchema
>;

export const DaemonPluginUiArtifactByteIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  artifactDigest: PluginUiArtifactDigestV1Schema,
}));
export type DaemonPluginUiArtifactByteIdentityV1 = z.infer<
  typeof DaemonPluginUiArtifactByteIdentityV1Schema
>;

/** Compatibility name for the one digest-only executable byte identity. */
export const DaemonPluginReactNativeBundleCacheIdentityV1Schema = DaemonPluginUiArtifactByteIdentityV1Schema;
export type DaemonPluginReactNativeBundleCacheIdentityV1 = z.infer<
  typeof DaemonPluginReactNativeBundleCacheIdentityV1Schema
>;

/** Stable process-local key for immutable executable bytes. */
export function deriveDaemonPluginReactNativeBundleCacheIdentityKeyV1(
  identity: DaemonPluginReactNativeBundleCacheIdentityV1,
): string {
  return DaemonPluginReactNativeBundleCacheIdentityV1Schema.parse(identity).artifactDigest;
}

/**
 * Hosted-Web executable byte identity. Semantic selection stays in the slot
 * envelope; persistent bytes add Account scope outside this digest identity.
 */
export const DaemonPluginHostedWebArtifactCacheIdentityV1Schema = DaemonPluginUiArtifactByteIdentityV1Schema;
export type DaemonPluginHostedWebArtifactCacheIdentityV1 = z.infer<
  typeof DaemonPluginHostedWebArtifactCacheIdentityV1Schema
>;

/** Canonical cache identity equality shared by daemon, RN, and hosted clients. */
export function isSameDaemonPluginReactNativeBundleCacheIdentityV1(
  left: unknown,
  right: unknown,
): boolean {
  const parsedLeft = DaemonPluginReactNativeBundleCacheIdentityV1Schema.safeParse(left);
  const parsedRight = DaemonPluginReactNativeBundleCacheIdentityV1Schema.safeParse(right);
  return parsedLeft.success
    && parsedRight.success
    && createCanonicalJsonSigningInput(parsedLeft.data) === createCanonicalJsonSigningInput(parsedRight.data);
}

export function deriveDaemonPluginHostedWebArtifactCacheIdentityKeyV1(
  identity: DaemonPluginHostedWebArtifactCacheIdentityV1,
): string {
  return DaemonPluginHostedWebArtifactCacheIdentityV1Schema.parse(identity).artifactDigest;
}

export function isSameDaemonPluginHostedWebArtifactCacheIdentityV1(
  left: unknown,
  right: unknown,
): boolean {
  const parsedLeft = DaemonPluginHostedWebArtifactCacheIdentityV1Schema.safeParse(left);
  const parsedRight = DaemonPluginHostedWebArtifactCacheIdentityV1Schema.safeParse(right);
  return parsedLeft.success
    && parsedRight.success
    && createCanonicalJsonSigningInput(parsedLeft.data) === createCanonicalJsonSigningInput(parsedRight.data);
}

export const DaemonPluginUiArtifactBytesCacheIdentityV1Schema = DaemonPluginUiArtifactByteIdentityV1Schema;
export type DaemonPluginUiArtifactBytesCacheIdentityV1 = z.infer<
  typeof DaemonPluginUiArtifactBytesCacheIdentityV1Schema
>;

export const DaemonPluginUiArtifactBytesFamilyV1Schema = lazyZodSchema(() => z.enum([
  'reactNative',
  'hostedWeb',
]));
export type DaemonPluginUiArtifactBytesFamilyV1 = z.infer<
  typeof DaemonPluginUiArtifactBytesFamilyV1Schema
>;

/**
 * The generated contribution family that canonically owns a React Native
 * Artifact read. Renderer, Voice provider, and host-private candidate
 * Collection migration reads have distinct lifecycle contracts, so this
 * discriminator is part of the byte-read ABI rather than an optional client
 * hint.
 */
/**
 * The exact daemon-owned identity of one admitted embedded Surface mount.
 * The public targeted-contribution handle intentionally omits this mount's
 * input schema, renderer facts, execution origin, and Resource capability.
 */
export const DaemonPluginUiTargetedSurfaceMountIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  target: asProtocolZod(PluginUiTargetedContributionTargetV1Schema),
  point: z.strictObject({
    pointId: PluginContributionLocalIdSchema,
    protocol: asProtocolZod(PluginUiTargetedContributionProtocolV1Schema),
  }),
  contributor: asProtocolZod(PluginUiTargetedContributionContributorV1Schema),
  kind: z.literal('targetedSurface'),
  role: PluginContributionLocalIdSchema,
  presentation: PluginUiTargetedContributionSurfacePresentationV1Schema,
}));
export type DaemonPluginUiTargetedSurfaceMountIdentityV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceMountIdentityV1Schema
>;

export const DaemonPluginUiArtifactFileBytesV1Schema = lazyZodSchema(() => z.strictObject({
  relativePath: z.string().check(z.trim(), z.minLength(1)),
  digest: PluginUiArtifactDigestV1Schema,
  byteSize: z.number().check(z.int(), z.nonnegative()),
  bytesBase64: z.string().check(z.trim(), z.minLength(1)),
}));
export type DaemonPluginUiArtifactFileBytesV1 = z.infer<
  typeof DaemonPluginUiArtifactFileBytesV1Schema
>;

const DaemonPluginReactNativeArtifactBytesReadRequestBaseShape = {
  artifactFamily: z.literal('reactNative'),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  cacheIdentity: DaemonPluginUiArtifactByteIdentityV1Schema,
};

const DaemonPluginReactNativeArtifactBytesReadRequestSchema = lazyZodSchema(() => z.strictObject({
  ...DaemonPluginReactNativeArtifactBytesReadRequestBaseShape,
}));

const DaemonPluginHostedWebArtifactBytesReadRequestSchema = lazyZodSchema(() => z.strictObject({
  artifactFamily: z.literal('hostedWeb'),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  cacheIdentity: DaemonPluginUiArtifactByteIdentityV1Schema,
}));

/**
 * One exact daemon byte-read route. Logical byte identity is the verified
 * digest alone; contribution and runtime metadata remain admission facts at
 * their own owners and cannot invalidate an identical byte request.
 */
export const DaemonPluginUiArtifactBytesReadRequestSchema = lazyZodSchema(() => z.union([
  DaemonPluginReactNativeArtifactBytesReadRequestSchema,
  DaemonPluginHostedWebArtifactBytesReadRequestSchema,
]));
export type DaemonPluginUiArtifactBytesReadRequest = z.infer<
  typeof DaemonPluginUiArtifactBytesReadRequestSchema
>;

export const PLUGIN_UI_ARTIFACT_ZIP_TRANSFER_NAME = 'plugin-ui-artifact.zip';
export const PLUGIN_UI_ARTIFACT_JSON_TRANSFER_NAME = 'plugin-ui-artifact.json';

export const DaemonPluginUiArtifactDownloadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('plugin_ui_artifact_download_v1'),
  request: DaemonPluginUiArtifactBytesReadRequestSchema,
  /** Omitted by App versions that expect the JSON file-set envelope. */
  format: z.optional(z.literal('zip')),
}));
export type DaemonPluginUiArtifactDownloadRequestV1 = z.infer<typeof DaemonPluginUiArtifactDownloadRequestV1Schema>;

const DaemonPluginReactNativeArtifactBytesReadSuccessBaseShape = {
  ok: z.literal(true),
  artifactFamily: z.literal('reactNative'),
  cacheIdentity: DaemonPluginUiArtifactByteIdentityV1Schema,
  artifact: z.strictObject({
    artifactKind: z.literal('reactNativeBundle'),
    digest: PluginUiArtifactDigestV1Schema,
    format: z.literal('plainJs'),
    byteSize: z.number().check(z.int(), z.nonnegative()),
  }),
  files: z.array(DaemonPluginUiArtifactFileBytesV1Schema).check(z.minLength(1)),
};

const DaemonPluginReactNativeArtifactBytesReadSuccessSchema = lazyZodSchema(() => z.strictObject({
  ...DaemonPluginReactNativeArtifactBytesReadSuccessBaseShape,
}));

const DaemonPluginHostedWebArtifactBytesReadSuccessSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  artifactFamily: z.literal('hostedWeb'),
  cacheIdentity: DaemonPluginUiArtifactByteIdentityV1Schema,
  artifact: z.strictObject({
    artifactKind: z.literal('hostedWebAsset'),
    digest: PluginUiArtifactDigestV1Schema,
    byteSize: z.number().check(z.int(), z.nonnegative()),
  }),
  files: z.array(DaemonPluginUiArtifactFileBytesV1Schema).check(z.minLength(1)),
}));

export const DaemonPluginUiArtifactBytesReadResponseSchema = lazyZodSchema(() => z.union([
  DaemonPluginReactNativeArtifactBytesReadSuccessSchema,
  DaemonPluginHostedWebArtifactBytesReadSuccessSchema,
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'invalid_request',
      'artifact_not_found',
      'artifact_unavailable',
      'artifact_read_failed',
      'artifact_integrity_failed',
      'unsupported_artifact_format',
    ]),
    diagnostics: z._default(z.array(z.string().check(z.trim(), z.minLength(1))), []),
  }),
]));
export type DaemonPluginUiArtifactBytesReadResponse = z.infer<
  typeof DaemonPluginUiArtifactBytesReadResponseSchema
>;

/**
 * Read one declared plugin resource for a mounted plugin UI surface (§3.6).
 *
 * `readResource` returns the admitted generation's verified initial or refreshed
 * bytes. Non-replayable producers can continue with finite pages on their existing
 * subscription. A **packaged** resource is immutable within its generation, so
 * this request has no watch counterpart.
 *
 * The reference is caller-scoped. `callerPluginId` is host-stamped from the
 * mounted surface, never author-supplied, and the daemon binds the resource
 * service to it, so a structured reference naming another plugin is rejected
 * through the existing `plugin_resource_not_found` taxonomy rather than being
 * policed only on the UI side.
 */
export const DaemonPluginUiDeclaredResourceReadRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  ...PluginUiDeclaredResourceBindingV1Schema.shape,
  fresh: z.optional(z.literal(true)),
}));
export const DaemonPluginUiResourceReadRequestSchema = lazyZodSchema(() => z.union([
  DaemonPluginUiDeclaredResourceReadRequestSchema,
  DaemonMachineServiceLogsResourceReadRequestSchema,
]));
export type DaemonPluginUiResourceReadRequest = z.infer<
  typeof DaemonPluginUiResourceReadRequestSchema
>;

export const DaemonPluginUiResourceReadResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true), resource: PluginUiMachineServiceReadReferenceV1Schema,
    ...PluginUiResourceContentV1Schema.shape, contentType: z.literal('application/json'),
    bytesBase64: z.string().check(z.refine(isCanonicalBase64)),
  }),
  z.strictObject({
    ok: z.literal(true),
    resource: z.strictObject({
      pluginId: z.string().check(z.trim(), z.minLength(1)),
      localId: z.string().check(z.trim(), z.minLength(1)),
    }),
    kind: PluginResourceKindV2Schema,
    ...PluginUiResourceContentV1Schema.shape,
    contentType: z.string().check(z.trim(), z.minLength(1)),
    bytesBase64: z.string().check(z.refine(isCanonicalBase64)),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().check(z.trim(), z.minLength(1)),
    reason: z.enum(['invalid_payload', 'stale_occurrence', 'not_found', 'unavailable']),
  }),
])));
export type DaemonPluginUiResourceReadResponse = z.infer<
  typeof DaemonPluginUiResourceReadResponseSchema
>;

/**
 * Live Resource subscription transport for a mounted plugin UI surface
 * (§3.6, EU-4b).
 *
 * The app owns the connection: it opens one subscription, long-polls `next`,
 * and closes. There is no daemon-initiated push, no second socket and no
 * `apps/server` change — the forward machine RPC channel the snapshot read
 * already uses carries all three calls, exactly as the managed-service endpoint
 * read triple does for its stream.
 *
 * Rereadable Resources emit `invalidated`, then the observer obtains their
 * current bytes through `daemon.plugins.ui.resources.read`. A non-replayable
 * producer delivers finite Resource content through the generic `pages` arm
 * on this same subscription. Its exact subscriber and disposal remain owned
 * by the existing watch, without a replay registry or history cursor.
 *
 * An `open` digest lets rereadable Resources converge after reconnect through
 * their canonical read. Reopened live pages remain an incomplete observation.
 */
export const DaemonPluginUiDeclaredResourceWatchOpenRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  ...PluginUiDeclaredResourceBindingV1Schema.shape,
  subscriptionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  resource: z.union([PluginUiDeclaredResourceBindingV1Schema.shape.resource, PluginUiReadAuthorityReferenceV1Schema, z.strictObject({
    /** Private observation of the same admitted Action ingress; never a second read. */
    actionRead: DaemonPluginStructuredMessageActionExecuteRequestSchema,
  })]),
}));
export const DaemonPluginUiResourceWatchOpenRequestSchema: z.ZodMiniUnion<readonly [
    typeof DaemonPluginUiDeclaredResourceWatchOpenRequestSchema,
    typeof DaemonMachineServiceLogsResourceWatchOpenRequestSchema,
]> = lazyZodSchema(() => z.union([
  DaemonPluginUiDeclaredResourceWatchOpenRequestSchema,
  DaemonMachineServiceLogsResourceWatchOpenRequestSchema,
]));
export type DaemonPluginUiResourceWatchOpenRequest = z.infer<
  typeof DaemonPluginUiResourceWatchOpenRequestSchema
>;

const DaemonPluginUiResourceWatchFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  code: z.string().check(z.trim(), z.minLength(1)),
  reason: z.enum([
    'invalid_payload',
    'stale_occurrence',
    'not_found',
    'unknown_subscription',
    'unavailable',
  ]),
}));

export const DaemonPluginUiResourceWatchOpenResponseSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true),
    subscriptionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    digest: z.optional(PluginUiArtifactDigestV1Schema),
    initialActionResult: z.optional(PluginJsonValueV2Schema),
  }),
  DaemonPluginUiResourceWatchFailureSchema,
]));
export type DaemonPluginUiResourceWatchOpenResponse = z.infer<
  typeof DaemonPluginUiResourceWatchOpenResponseSchema
>;

/**
 * The long-poll budget the caller asks the daemon to park for. It is bounded on
 * both ends so a client cannot pin a daemon handler open indefinitely and a
 * degenerate value cannot turn the poll into a busy loop.
 */

export const DaemonPluginUiDeclaredResourceWatchNextRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  expectedCallerOccurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  callerPluginId: z.string().check(z.trim(), z.minLength(1)),
  subscriptionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  waitMs: z.optional(z.number().check(z.int(), z.minimum(DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS), z.maximum(DAEMON_PLUGIN_UI_RESOURCE_WATCH_MAX_WAIT_MS))),
}));
export const DaemonPluginUiResourceWatchNextRequestSchema = lazyZodSchema(() => z.union([
  DaemonPluginUiDeclaredResourceWatchNextRequestSchema,
  DaemonMachineServiceLogsResourceWatchNextRequestSchema,
]));
export type DaemonPluginUiResourceWatchNextRequest = z.infer<
  typeof DaemonPluginUiResourceWatchNextRequestSchema
>;

export const DaemonPluginUiResourceWatchNextResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true),
    status: z.literal('event'),
    event: z.union([PluginUiResourceSubscriptionEventV1Schema, z.strictObject({
      version: z.literal(1),
      subscriptionId: z.string().check(z.trim(), z.minLength(1)),
      kind: z.literal('readInvalidated'),
    })]),
  }),
  z.strictObject({
    ok: z.literal(true),
    status: z.literal('idle'),
  }),
  DaemonPluginUiResourceWatchFailureSchema,
])));
export type DaemonPluginUiResourceWatchNextResponse = z.infer<
  typeof DaemonPluginUiResourceWatchNextResponseSchema
>;

export const DaemonPluginUiDeclaredResourceWatchCloseRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.trim(), z.minLength(1)),
  callerPluginId: z.string().check(z.trim(), z.minLength(1)),
  subscriptionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
}));
export const DaemonPluginUiResourceWatchCloseRequestSchema = lazyZodSchema(() => z.union([
  DaemonPluginUiDeclaredResourceWatchCloseRequestSchema,
  DaemonMachineServiceLogsResourceWatchCloseRequestSchema,
]));
export type DaemonPluginUiResourceWatchCloseRequest = z.infer<
  typeof DaemonPluginUiResourceWatchCloseRequestSchema
>;

export const DaemonPluginUiResourceWatchCloseResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  closed: z.boolean(),
})));
export type DaemonPluginUiResourceWatchCloseResponse = z.infer<
  typeof DaemonPluginUiResourceWatchCloseResponseSchema
>;

export const PluginProjectionInstalledPackageV2Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  displayName: z.string().check(z.trim(), z.minLength(1)),
  version: PluginOptionalStringSchema,
  enabled: z.boolean(),
  source: PluginProjectionSourceV2Schema,
  // Present only for a projection built from the committed runtime registry.
  // Metadata-only package rows legitimately have no current immutable generation.
  immutableGenerationId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  /**
   * The current occurrence's source custody and whether it declares
   * contribution points or daemon-targeted actions, so lightweight and
   * warm-cached projections can determine Machine demand without full registries.
   */
  sourceCustody: zMini.optional(PluginSourceCustodyV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  declaresContributionPoints: z.optional(z.boolean()),
  declaresDaemonActions: z.optional(z.boolean()),
  executionTarget: zMini.optional(PluginExecutionTargetV2Schema),
  brand: z.optional(PluginProjectionBrandAssetV2Schema),
}).check(z.superRefine((entry, context) => {
  validateProjectedExecutionOrigin(entry.executionOrigin, { pluginId: entry.id, sourceCustody: entry.sourceCustody }, context);
})));
export type PluginProjectionInstalledPackageV2 = z.infer<typeof PluginProjectionInstalledPackageV2Schema>;

export const PluginProjectedContributionBaseV2Schema = lazyZodSchema(() => z.object({
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  title: z.string().check(z.trim(), z.minLength(1)),
  description: PluginOptionalStringSchema,
}));
export type PluginProjectedContributionBaseV2 = z.infer<typeof PluginProjectedContributionBaseV2Schema>;

const PluginProjectedProviderOwnedEnvironmentKeysV2Schema = lazyZodSchema(() => z.array(
  z.string().check(z.minLength(1), z.maxLength(256), z.regex(/^[A-Z_][A-Z0-9_]*$/u)),
).check(z.maxLength(64), z.superRefine((keys, ctx) => {
  if (new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: 'custom', message: 'Provider-owned environment keys must be unique' });
  }
})));

export const PluginProjectedAgentExternalSessionsOperationsV2Schema = lazyZodSchema(() => z.strictObject({
  listCandidates: z.boolean(),
  resolveLinkIdentity: z.boolean(),
  pageTranscript: z.boolean(),
  readAfterTranscript: z.boolean(),
}));
export type PluginProjectedAgentExternalSessionsOperationsV2 = z.infer<
  typeof PluginProjectedAgentExternalSessionsOperationsV2Schema
>;

export const PluginProjectedAgentExternalSessionsV2Schema = lazyZodSchema(() => z.strictObject({
  agent: PluginContributionIdentityV1Schema,
  generation: z.number().check(z.int(), z.nonnegative()),
  operations: PluginProjectedAgentExternalSessionsOperationsV2Schema,
  sources: z.array(PluginBackendExternalSessionSourceDeclarationV1Schema).check(z.minLength(1)),
}));
export type PluginProjectedAgentExternalSessionsV2 = z.infer<
  typeof PluginProjectedAgentExternalSessionsV2Schema
>;

const PluginProjectedAgentConnectedServiceIdsV2Schema = lazyZodSchema(() => z.array(
  ConnectedServiceIdSchema,
).check(z.maxLength(ConnectedServiceIdSchema.options.length), z.superRefine((serviceIds, ctx) => {
  if (new Set(serviceIds).size !== serviceIds.length) {
    ctx.addIssue({
      code: 'custom',
      message: 'Projected Agent Connected Service ids must be unique',
    });
  }
})));

/**
 * One Agent-owned Connected Account purpose with its package-relative service
 * reference resolved to an exact contribution identity. The host and clients
 * can therefore present external and bundled Agents through the same account
 * chooser without consulting a bundled Agent catalog.
 */
export const PluginProjectedAgentConnectedAccountPurposeV2Schema =
  lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(ConnectedAccountPurposeDeclarationV1Schema, {
    service: PluginContributionIdentityV1Schema,
  })));
export type PluginProjectedAgentConnectedAccountPurposeV2 = z.infer<
  typeof PluginProjectedAgentConnectedAccountPurposeV2Schema
>;

const PluginProjectedAgentConnectedAccountsV2Schema = lazyZodSchema(() => z.array(
  PluginProjectedAgentConnectedAccountPurposeV2Schema,
).check(z.maxLength(32)));

export const PluginProjectedAgentV2Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  identity: zMini.optional(PluginContributionIdentityV1Schema),
  title: PluginOptionalStringSchema,
  subtitle: PluginOptionalStringSchema,
  channel: z.optional(z.union([z.enum(['stable', 'experimental', 'plugin']), z.string()])),
  isBuiltIn: z.optional(z.boolean()),
  settingsBackendId: PluginOptionalStringSchema,
  catalogAgentId: PluginOptionalStringSchema,
  iconAgentId: PluginOptionalStringSchema,
  acpRegistryIds: PluginAgentCatalogV2Schema.shape.acpRegistryIds,
  connectedServiceIds: z.optional(PluginProjectedAgentConnectedServiceIdsV2Schema),
  connectedAccounts: z.optional(PluginProjectedAgentConnectedAccountsV2Schema),
  providerRequirements: z.optional(AgentProviderRequirementsV1Schema),
  sessionModeDescriptor: z.optional(AgentSessionModeDescriptorSchema),
  requestCoverage: z.optional(AgentStateRequestCoverageOptionsSchema),
  cloudSession: z.optional(z.literal(true)),
  providerOwnedEnvironmentKeys: z._default(PluginProjectedProviderOwnedEnvironmentKeysV2Schema, []),
  capabilities: zMini.optional(PluginAgentCapabilitiesV2Schema),
  cli: zMini.optional(PluginAgentCliMetadataSchema),
  externalSessions: z.optional(PluginProjectedAgentExternalSessionsV2Schema),
  /**
   * The Agent's own client UI-behavior declaration, carried verbatim. This is
   * the runtime channel an installed Agent uses to reach the client's single
   * fail-closed descriptor interpreter; absent it, the client has only its
   * build-time bundled projection and degrades the Agent to neutral behavior.
   *
   * Carried structurally, not re-validated: the strict public grammar is the
   * authoring contract, and re-applying it here would let one unreadable field
   * remove the whole Agent from the catalog instead of refusing that one
   * declaration.
   */
  ui: zMini.optional(AgentUiProjectedDeclarationV1Schema),
}));
export type PluginProjectedAgentV2 = z.infer<typeof PluginProjectedAgentV2Schema>;

/**
 * Action presentation is the one projected contribution surface that retains
 * plugin localization descriptors. Existing string projections remain valid,
 * while UI presentation resolves these values through the projected plugin
 * translation bundle rather than the daemon's execution normalization.
 */
export const PluginProjectedActionInputHintsV2Schema = LocalizedInputHintsSchema;
export type PluginProjectedActionInputHintsV2 = z.infer<
  typeof PluginProjectedActionInputHintsV2Schema
>;

export const PluginProjectedActionV2Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PluginProjectedContributionBaseV2Schema, {
  /** Exact process-local occurrence of the plugin slot that supplied this Action. */
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  title: PluginLocalizedStringV2Schema,
  confirmVerb: zMini.optional(PluginLocalizedStringV2Schema),
  irreversible: zMini.optional(z.literal(true)),
  personOnly: PluginActionContributionV2Schema.shape.personOnly,
  // Older projection writers emitted `null` for an omitted description.
  description: zMini.optional(zMini.nullable(PluginLocalizedStringV2Schema)),
  icon: zMini.optional(PluginActionIconV2Schema),
  scopes: z.array(PluginActionScopeV2Schema).check(z.minLength(1)),
  approvalScope: PluginActionContributionV2Schema.shape.approvalScope,
  surfaces: z.array(PluginActionSurfaceV2Schema).check(z.minLength(1)),
  toolExposure: zMini.optional(ActionToolExposureSchema),
  execution: PluginActionExecutionV2Schema,
  operation: zMini.optional(ActionOperationDeclarationV1Schema),
  // The Action projection retains the producer-owned exact origin used by
  // client projection admission. Consumers must not derive this from a
  // package/member identity or replace it with a coarser machine fact.
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  placementBindings: zMini.optional(PluginActionPlacementBindingsV2Schema),
  slash: zMini.optional(PluginActionSlashV2Schema),
  // Input/output schemas are not projected: they are most of the describe
  // body, so a reader fetches one Action's schemas on demand through
  // `DaemonPluginActionSchemasReadRequestSchema`.
  inputHints: zMini.optional(PluginProjectedActionInputHintsV2Schema),
  // A daemon sends this only to a reader that asks (`actionSecretInputPaths`): an App from before this field refuses
  // the whole projection.
  secretInputPaths: PluginActionContributionV2Schema.shape.secretInputPaths,
  sessionTarget: zMini.optional(ActionSessionTargetDeclarationV1Schema),
  widgetMetric: PluginActionContributionV2Schema.shape.widgetMetric,
  workflowReading: PluginActionContributionV2Schema.shape.workflowReading,
  /** Current declared purpose scope, shared by host setup and Action admission. */
  connectedAccountPurposes: z.optional(z.array(PluginProjectedConnectedAccountPurposeDeclarationV1Schema)),
  priority: z.optional(z.number().check(z.int())),
  dangerLevel: PluginActionDangerLevelV2Schema,
  confirmation: zMini.optional(PluginActionConfirmationV2Schema),
  confirmationWhen: zMini.optional(PluginActionConfirmationWhenV2Schema),
  readOnly: zMini.optional(zMini.union([zMini.boolean(), InputPredicateSchema])),
  returnsContent: zMini.optional(ActionReturnsContentV1Schema),
  available: z.optional(z.boolean()),
  /**
   * Read-only canonical Action policy facts. This additive field is absent
   * when the daemon cannot resolve a current final-policy authority.
   */
  authorization: zMini.optional(PluginActionPresentUserAuthorizationFactsSchema),
})).check(z.superRefine((value, context) => {
  validateProjectedExecutionOrigin(value.executionOrigin, value, context);
  if (value.operation && value.execution.target !== 'daemon') {
    context.addIssue({
      code: "custom",
      path: ['operation'],
      message: 'Tracked operations require daemon Action execution.',
    });
  }
  if (value.slash && !value.surfaces.includes('ui')) {
    context.addIssue({
      code: "custom",
      path: ['slash'],
      message: 'Projected composer slash metadata requires the UI Action surface.',
    });
  }
  if (!pluginActionRequiresConfirmationPresentation(value.surfaces, value.dangerLevel) || value.confirmation) return;
  context.addIssue({
    code: "custom",
    path: ['confirmation'],
    message: 'Non-safe projected actions must carry host confirmation presentation metadata.',
  });
})));
export type PluginProjectedActionV2 = z.infer<typeof PluginProjectedActionV2Schema>;

export const PluginProjectedConnectedAccountPurposeDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.string().check(z.trim(), z.minLength(1)), serviceRefs: z.array(PluginContributionIdentityV1Schema).check(z.minLength(1)),
}));

export const PluginProjectedResourceV2Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  /** Actual serving runtime slot; absent on earlier projection writers. */
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  /** Producer-owned origin, consumed by the same Administration selection as Views. */
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  resourceKind: PluginResourceKindV2Schema,
  /** Dynamic Resources have no packaged file path. */
  path: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Current declaration fact; absent older rows cannot serve contextual refresh. */
  scope: zMini.optional(PluginDynamicResourceScopeV1Schema),
  /** Explicit producer placement; omitted historical projections remain Machine-owned. */
  execution: zMini.optional(PluginDynamicResourceExecutionV1Schema),
  /** Declared by this receiver's adopted compiled Account graph; not proof of activation/registration. */
  accountRuntimeDeclared: zMini.optional(z.boolean()),
  sessionInbox: zMini.optional(PluginSessionInboxResourceBindingV1Schema),
  /** Exact admitted Resource HostAccess, never a widget-owned credential choice. */
  connectedAccountPurposes: z.optional(z.array(PluginProjectedConnectedAccountPurposeDeclarationV1Schema)),
  digest: PluginOptionalStringSchema,
  contentType: PluginOptionalStringSchema,
}).check(z.superRefine((resource, context) => {
  if (resource.path === undefined && resource.scope === undefined) {
    context.addIssue({ code: "custom", message: 'A pathless Resource must carry its declared scope.' });
  }
  if (resource.executionOrigin && resource.occurrenceId === undefined) {
    context.addIssue({ code: "custom", path: ['occurrenceId'], message: 'Projected Resource origin requires its serving occurrence.' });
  }
  validateProjectedExecutionOrigin(resource.executionOrigin, resource, context);
})));
export type PluginProjectedResourceV2 = z.infer<typeof PluginProjectedResourceV2Schema>;

/** Descriptive declaration census, not permission to invoke a Resource. */
export const DaemonPluginUiResourceDeclarationsByPluginIdV1Schema = lazyZodSchema(() => z.record(
  PluginIdSchema,
  z.record(z.string(), PluginProjectedResourceV2Schema),
).check(z.superRefine((declarations, context) => {
  for (const [pluginId, resources] of Object.entries(declarations)) {
    for (const [key, resource] of Object.entries(resources)) {
      const identity = parseQualifiedPluginContributionKey(key);
      if (!identity || identity.pluginId !== pluginId
        || resource.pluginId !== pluginId || identity.localId !== resource.id) {
        context.addIssue({ code: 'custom', path: [pluginId, key], message: 'Resource key and declaration must match their producer plugin.' });
      }
    }
  }
})));
export type DaemonPluginUiResourceDeclarationsByPluginIdV1 = z.infer<typeof DaemonPluginUiResourceDeclarationsByPluginIdV1Schema>;

/**
 * The only Resource fact a selected plugin UI surface may receive from the
 * daemon projection. It intentionally excludes resource identities, counts,
 * origin, and generation; those remain owned by the selected binding and the
 * canonical Resource service.
 */
export const PluginUiResourceBindingCapabilityV1Schema = lazyZodSchema(() => z.strictObject({
  readable: z.boolean(),
  dynamic: z.boolean(),
}));
export type PluginUiResourceBindingCapabilityV1 =
  z.infer<typeof PluginUiResourceBindingCapabilityV1Schema>;

export const PluginProjectedSettingsFieldV2Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  kind: z.literal('settings.field'),
  version: z.string().check(z.trim(), z.minLength(1)),
  valueSchema: PluginSettingFieldSchemaV2Schema,
  levels: zMini.optional(PluginSettingLevelsV1Schema),
  valueType: z.enum(['string', 'boolean', 'number', 'integer', 'object', 'array', 'null']),
  control: z.enum([
    'auto',
    'text',
    'password',
    'textarea',
    'switch',
    'select',
    'multiSelect',
    'number',
    'json',
  ]),
  required: z.optional(z.literal(true)),
  /** The declared secret owner; independent from the enclosing Settings scope. */
  secretCustody: zMini.nullable(PluginSecretCustodyV1Schema),
  /** Origin relation metadata; it is not a secret value or a second owner. */
  managedServiceOrigin: zMini.optional(PluginSettingManagedServiceOriginV1Schema),
  displayKey: PluginLocalizedStringV2Schema,
  descriptionKey: zMini.optional(PluginLocalizedStringV2Schema),
  presentation: zMini.optional(PluginSettingFieldPresentationV2Schema),
  availability: zMini.optional(PluginAvailabilityDescriptorV2Schema),
  analytics: zMini.optional(PluginSettingAnalyticsV2Schema),
  groupId: zMini.optional(zMini.nullable(PluginOptionalStringSchema)),
  order: z.optional(z.number().check(z.int())),
  capabilityGates: z._default(z.array(z.string().check(z.trim(), z.minLength(1))), []),
  permissionGates: z._default(z.array(z.string().check(z.trim(), z.minLength(1))), []),
  redaction: zMini._default(PluginDescriptorRedactionV1Schema, 'none'),
  clearWhenEmpty: zMini._default(PluginDescriptorClearWhenEmptyV1Schema, 'persist'),
  defaultBooleanValue: z.optional(z.boolean()),
  defaultValue: zMini.optional(PluginJsonValueV2Schema),
}));
export type PluginProjectedSettingsFieldV2 = z.infer<typeof PluginProjectedSettingsFieldV2Schema>;

export const PluginProjectedSettingsV2Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  version: z.literal(1),
  title: PluginLocalizedStringV2Schema,
  description: zMini.optional(PluginLocalizedStringV2Schema),
  scope: PluginProjectedSettingsScopeV2Schema,
  presentation: PluginSettingsPresentationV2Schema,
  target: z.union([
    z.strictObject({ kind: z.literal('plugin') }),
    z.strictObject({
      kind: z.literal('agent'),
      agent: z.strictObject({
        pluginId: z.string().check(z.trim(), z.minLength(1)),
        localId: z.string().check(z.trim(), z.minLength(1)),
      }),
    }),
  ]),
  fields: z._default(z.array(PluginProjectedSettingsFieldV2Schema), []),
}));
export type PluginProjectedSettingsV2 = z.infer<typeof PluginProjectedSettingsV2Schema>;

type ProjectedSettingsValueType = NonNullable<PluginProjectedSettingsFieldV2['valueSchema']['type']>;

const ALL_PROJECTED_SETTINGS_VALUE_TYPES: readonly ProjectedSettingsValueType[] = [
  'null',
  'boolean',
  'number',
  'integer',
  'string',
  'array',
  'object',
];

/**
 * A normalized Settings declaration is still declarative input. This pure
 * projection gives every runtime/host consumer the same editable Settings
 * semantics without electing a persistence or execution owner.
 */
export class PluginSettingsProjectionError extends Error {
  readonly code = 'PLUGIN_SETTINGS_PROJECTION_INVALID' as const;

  constructor(
    message: string,
    readonly pluginId: string,
    readonly contributionId: string,
    readonly fieldId: string | null,
  ) {
    super(message);
    this.name = 'PluginSettingsProjectionError';
  }
}

function invalidSettingsProjection(params: Readonly<{
  pluginId: string;
  contributionId: string;
  fieldId?: string | null;
  reason: string;
}>): PluginSettingsProjectionError {
  const fieldContext = params.fieldId ? ` field '${params.fieldId}'` : '';
  return new PluginSettingsProjectionError(
    `Cannot project settings contribution '${params.pluginId}/${params.contributionId}'${fieldContext}: ${params.reason}`,
    params.pluginId,
    params.contributionId,
    params.fieldId ?? null,
  );
}

function readProjectedSettingsText(
  value: unknown,
): z.infer<typeof PluginLocalizedStringV2Schema> | undefined {
  const parsed = PluginLocalizedStringV2Schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function intersectSettingsValueTypes(
  left: ReadonlySet<ProjectedSettingsValueType>,
  right: ReadonlySet<ProjectedSettingsValueType>,
): Set<ProjectedSettingsValueType> {
  return new Set([...left].filter((type) => right.has(type)));
}

function resolvePossibleSettingsValueTypes(
  schema: PluginSettingFieldSchemaV2,
): Set<ProjectedSettingsValueType> {
  let possibleTypes = new Set<ProjectedSettingsValueType>(
    schema.type ? [schema.type] : ALL_PROJECTED_SETTINGS_VALUE_TYPES,
  );

  if (schema.anyOf) {
    const alternativeTypes = new Set<ProjectedSettingsValueType>();
    for (const alternative of schema.anyOf) {
      for (const type of resolvePossibleSettingsValueTypes(alternative)) {
        alternativeTypes.add(type);
      }
    }
    possibleTypes = intersectSettingsValueTypes(possibleTypes, alternativeTypes);
  }

  if (schema.oneOf) {
    const alternativeTypeCounts = new Map<ProjectedSettingsValueType, number>();
    for (const alternative of schema.oneOf) {
      for (const type of resolvePossibleSettingsValueTypes(alternative)) {
        alternativeTypeCounts.set(type, (alternativeTypeCounts.get(type) ?? 0) + 1);
      }
    }
    const exclusiveAlternativeTypes = new Set<ProjectedSettingsValueType>(
      [...alternativeTypeCounts]
        .filter(([, count]) => count === 1)
        .map(([type]) => type),
    );
    possibleTypes = intersectSettingsValueTypes(possibleTypes, exclusiveAlternativeTypes);
  }

  for (const constraint of schema.allOf ?? []) {
    possibleTypes = intersectSettingsValueTypes(
      possibleTypes,
      resolvePossibleSettingsValueTypes(constraint),
    );
  }

  return possibleTypes;
}

function resolveProjectedSettingsValueType(params: Readonly<{
  pluginId: string;
  contributionId: string;
  fieldId: string;
  schema: PluginSettingFieldSchemaV2;
  control?: 'auto' | 'text' | 'textarea' | 'switch' | 'select' | 'multiSelect' | 'number' | 'json';
}>): ProjectedSettingsValueType {
  const valueTypes = [...resolvePossibleSettingsValueTypes(params.schema)];
  if (valueTypes.length === 1) {
    return valueTypes[0]!;
  }
  if (
    params.control === 'number'
    && valueTypes.every((type) => type === 'number' || type === 'integer' || type === 'null')
  ) {
    return valueTypes.includes('integer') ? 'integer' : 'number';
  }
  if (params.control === 'json') {
    return 'object';
  }

  throw invalidSettingsProjection({
    pluginId: params.pluginId,
    contributionId: params.contributionId,
    fieldId: params.fieldId,
    reason: valueTypes.length === 0
      ? 'schema accepts no declared value types'
      : `schema can accept multiple value types (${valueTypes.sort().join(', ')})`,
  });
}

function projectPluginSettingsFieldV2(params: Readonly<{
  pluginId: string;
  contributionId: string;
  field: PluginSettingFieldV2;
}>): PluginProjectedSettingsFieldV2 {
  const secretCustody = readPluginSettingSecretCustody(params.field.secret);
  const managedServiceOrigin = readPluginSettingManagedServiceOrigin(params.field.secret);
  const isSecret = secretCustody !== null;
  const valueType = resolveProjectedSettingsValueType({
    pluginId: params.pluginId,
    contributionId: params.contributionId,
    fieldId: params.field.id,
    schema: params.field.schema,
    control: params.field.presentation?.control,
  });
  if (isSecret && valueType !== 'string') {
    throw invalidSettingsProjection({
      pluginId: params.pluginId,
      contributionId: params.contributionId,
      fieldId: params.field.id,
      reason: `secret fields must resolve to string, received '${valueType}'`,
    });
  }
  const requestedControl = params.field.presentation?.control;
  const control: PluginProjectedSettingsFieldV2['control'] = isSecret
    ? 'password'
    : requestedControl && requestedControl !== 'auto'
      ? requestedControl
      : valueType === 'boolean'
        ? 'switch'
        : valueType === 'string'
          ? 'text'
          : valueType === 'number' || valueType === 'integer'
            ? 'number'
            : 'json';
  const displayKey = readProjectedSettingsText(params.field.title);
  if (!displayKey) {
    throw invalidSettingsProjection({
      pluginId: params.pluginId,
      contributionId: params.contributionId,
      fieldId: params.field.id,
      reason: 'title has no displayable text',
    });
  }
  const descriptionKey = readProjectedSettingsText(params.field.description);

  return {
    id: params.field.id,
    kind: 'settings.field',
    version: '1.0.0',
    valueSchema: params.field.schema,
    ...(params.field.levels ? { levels: params.field.levels } : {}),
    valueType,
    control,
    ...(params.field.required === true ? { required: true } : {}),
    secretCustody,
    ...(managedServiceOrigin ? { managedServiceOrigin } : {}),
    displayKey,
    ...(descriptionKey ? { descriptionKey } : {}),
    ...(params.field.presentation ? { presentation: params.field.presentation } : {}),
    ...(params.field.availability ? { availability: params.field.availability } : {}),
    ...(params.field.analytics ? { analytics: params.field.analytics } : {}),
    ...(params.field.presentation?.order !== undefined
      ? { order: params.field.presentation.order }
      : {}),
    capabilityGates: [],
    permissionGates: [],
    redaction: isSecret ? 'secret' : 'none',
    clearWhenEmpty: isSecret ? 'omit' : 'persist',
    ...(valueType === 'boolean' && typeof params.field.default === 'boolean'
      ? { defaultBooleanValue: params.field.default }
      : {}),
    ...(!isSecret && params.field.default !== undefined
      ? { defaultValue: params.field.default }
      : {}),
  };
}

/**
 * Pure normalization from a parsed Settings contribution to the one editable
 * projection shape shared by daemon projection and Account recovery UI.
 */
export function projectPluginSettingsContributionV2(params: Readonly<{
  pluginId: string;
  definition: PluginSettingsContributionV2;
}>): PluginProjectedSettingsV2 {
  const title = readProjectedSettingsText(params.definition.title);
  if (!title) {
    throw invalidSettingsProjection({
      pluginId: params.pluginId,
      contributionId: params.definition.id,
      reason: 'title has no displayable text',
    });
  }
  const description = readProjectedSettingsText(params.definition.description);
  return {
    id: params.definition.id,
    pluginId: params.pluginId,
    version: params.definition.version,
    title,
    ...(description ? { description } : {}),
    scope: { kind: params.definition.scope },
    presentation: params.definition.presentation,
    target: params.definition.target.kind === 'plugin'
      ? { kind: 'plugin' }
      : {
        kind: 'agent',
        agent: typeof params.definition.target.agent === 'string'
          ? { pluginId: params.pluginId, localId: params.definition.target.agent }
          : params.definition.target.agent,
      },
    fields: params.definition.fields.map((field) => {
      const projected = projectPluginSettingsFieldV2({
        pluginId: params.pluginId,
        contributionId: params.definition.id,
        field,
      });
      const groupId = params.definition.presentation.sections.find((section) => (
        section.fields.includes(field.id)
      ))?.id;
      return groupId ? { ...projected, groupId } : projected;
    }),
  };
}

const PluginProjectedFamilyEntryBaseV2Shape = {
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginOptionalStringSchema,
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
} as const;

function strictProjectedFamilyEntrySchema<const Keys extends readonly string[]>(keys: Keys) {
  const optionalFields = Object.fromEntries(
    keys.map((key) => [key, z.optional(z.unknown())]),
  ) as { [Key in Keys[number]]: z.ZodMiniOptional<z.ZodMiniUnknown> };
  return z.strictObject({
    ...PluginProjectedFamilyEntryBaseV2Shape,
    ...optionalFields,
  });
}

const PluginProjectedDefinitionEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'generation',
  'contributionKey',
  'definition',
] as const));
const PluginProjectedProviderEntryV2Schema = lazyZodSchema(() => z.strictObject({
  ...PluginProjectedFamilyEntryBaseV2Shape,
  pluginId: PluginIdSchema,
  definition: z.optional(ProviderContributionV1Schema),
  provenance: z.optional(z.enum(['first_party', 'external'])),
  sourceKind: z.optional(z.enum(['bundled', 'path', 'archive', 'marketplace', 'package'])),
}).check(z.superRefine((entry, context) => {
  const identity = parseQualifiedPluginContributionKey(entry.id);
  if (!identity || identity.pluginId !== entry.pluginId
    || (entry.definition && identity.localId !== entry.definition.id)) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'Provider identity must match its declaration and producer' });
  }
})));
const PluginProjectedWorkflowEntryV1Schema = lazyZodSchema(() => z.strictObject({
  ...PluginProjectedFamilyEntryBaseV2Shape,
  pluginVersion: z.string().check(z.trim(), z.minLength(1)),
  definition: PluginWorkflowContributionV1Schema,
}));
const PluginProjectedVoiceProviderEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'generation',
  'contributionKey',
  'definition',
  'recipientContract',
  'recipientContractDigest',
] as const));

const PluginProjectedComposerEntryBaseV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginIdSchema,
  identity: PluginContributionIdentityV1Schema,
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
}));

function validateProjectedComposerEntry(
  value: Readonly<{
    id: string;
    pluginId: string;
    identity: Readonly<{ pluginId: string; localId: string }>;
    definition: Readonly<{ id: string }>;
  }>,
  context: z.core.$RefinementCtx,
): void {
  const expectedId = `${value.identity.pluginId}/${value.identity.localId}`;
  if (value.id !== expectedId) {
    context.addIssue({
      code: "custom",
      path: ['id'],
      message: 'Projected Composer entry id must match its qualified identity.',
    });
  }
  if (value.pluginId !== value.identity.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['pluginId'],
      message: 'Projected Composer entry pluginId must match its identity.',
    });
  }
  if (value.definition.id !== value.identity.localId) {
    context.addIssue({
      code: "custom",
      path: ['definition', 'id'],
      message: 'Projected Composer definition id must match its identity.',
    });
  }
}

/** Exact current-generation static Composer attachment descriptor for UI projection. */
export const PluginProjectedComposerAttachmentEntryV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PluginProjectedComposerEntryBaseV1Schema, {
  definition: PluginComposerAttachmentContributionV1Schema,
})).check(z.superRefine(validateProjectedComposerEntry)));
export type PluginProjectedComposerAttachmentEntryV1 = z.infer<
  typeof PluginProjectedComposerAttachmentEntryV1Schema
>;

/** Exact current-generation static Composer control descriptor for UI projection. */
export const PluginProjectedComposerControlEntryV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PluginProjectedComposerEntryBaseV1Schema, {
  definition: PluginComposerControlContributionV1Schema,
})).check(z.superRefine(validateProjectedComposerEntry)));
export type PluginProjectedComposerControlEntryV1 = z.infer<
  typeof PluginProjectedComposerControlEntryV1Schema
>;

/** Exact current-generation static Composer region descriptor for UI projection. */
export const PluginProjectedComposerRegionEntryV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PluginProjectedComposerEntryBaseV1Schema, {
  definition: PluginComposerRegionContributionV1Schema,
})).check(z.superRefine(validateProjectedComposerEntry)));
export type PluginProjectedComposerRegionEntryV1 = z.infer<
  typeof PluginProjectedComposerRegionEntryV1Schema
>;
const PluginProjectedScmHostingProviderEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'localId',
  'kind',
  'displayName',
  'description',
  'baseUrl',
  'urlSafety',
  'capabilities',
  'operations',
  'authService',
  'metadata',
] as const));
const PluginProjectedScmBackendEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'localId',
  'title',
  'displayName',
  'description',
  'kind',
  'capabilities',
  'operations',
  'metadata',
] as const));
const PluginProjectedManagedDependencyEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'key',
  'kind',
  'title',
  'version',
  'capabilityId',
  'sourceKind',
  'display',
  'description',
  'source',
  'sources',
  'binary',
  'defaultPolicy',
  'consent',
  'ui',
  'stability',
  'experimental',
  'displayKey',
  'descriptionKey',
  'groupId',
  'order',
  'capabilityGates',
  'permissionGates',
  'redaction',
  'hidden',
  'defaultValue',
  'clearWhenEmpty',
  'platforms',
  'architectures',
  'executable',
  'health',
  'metadata',
] as const));
const PluginProjectedMcpEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'localId',
  'contributionKind',
  'title',
  'description',
  'kind',
  'transport',
  'sessionScope',
  'resultSchema',
  'loadedInHappierSessions',
  'availability',
] as const));
/**
 * Static Account Collection facts available to UI consumers. The full
 * collection schema, index implementation, relation graph, and runtime state
 * remain Data-owned; only normalized, immutable UI-query descriptors cross
 * this projection boundary.
 */
export const PluginProjectedAccountCollectionEntryV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: PluginIdSchema,
  /** Exact live slot stamped on plugin-owned projection-family entries. */
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  collectionId: PluginContributionLocalIdSchema,
  schemaVersion: PluginCollectionSchemaVersionV1Schema,
  contractDigest: PluginCollectionContractDigestV1Schema,
  uiQueries: z.array(NormalizedPluginCollectionUiQueryDescriptorV1Schema).check(z.maxLength(16)),
}).check(z.superRefine((value, context) => {
  const queryIds = new Set<string>();
  value.uiQueries.forEach((query, index) => {
    if (query.collection.pluginId !== value.pluginId || query.collection.collectionId !== value.collectionId) {
      context.addIssue({
        code: "custom",
        path: ['uiQueries', index, 'collection'],
        message: 'Projected UI query collection identity must match its projected collection.',
      });
    }
    if (queryIds.has(query.id)) {
      context.addIssue({
        code: "custom",
        path: ['uiQueries', index, 'id'],
        message: 'Projected UI query ids must be unique.',
      });
    }
    queryIds.add(query.id);
  });
})));
export type PluginProjectedAccountCollectionEntryV1 = z.infer<
  typeof PluginProjectedAccountCollectionEntryV1Schema
>;
const PluginProjectedBrowserEntryV2Schema = lazyZodSchema(() => strictProjectedFamilyEntrySchema([
  'contributionKind',
  'contributionId',
  'target',
  'display',
  'currentUrl',
  'launchMode',
  'profileMode',
  'description',
  'availability',
  'metadata',
  'qualifiedActionId',
  'targetId',
  'placement',
  'order',
] as const));
const PluginProjectedUiHeaderActionV2Schema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(PluginUiHeaderActionPresentationV1Schema, {
  command: PluginUiResolvedSemanticCommandV1Schema,
})));

const PROJECTED_OPENABLE_CONTENT_VIEWER_FIELDS = new Set([
  'id',
  'pluginId',
  'occurrenceId',
  'contributionKind',
  'pluginVersion',
  'descriptorId',
  'identity',
  'viewer',
  'destination',
  'executionOrigin',
]);

const PluginMediaSourceEntryShapeV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string(),
  pluginId: PluginIdSchema,
  contributionKind: z.literal('mediaSource'),
  mediaSource: PluginMediaSourceContributionV1Schema,
}));

function refineMediaSourceEntry(
  value: z.infer<typeof PluginMediaSourceEntryShapeV1Schema>,
  context: z.core.$RefinementCtx,
): void {
  if (value.id !== pluginMediaSourcePresentationId(value.pluginId, value.mediaSource.id)) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'Projected media-source id must match its declaration' });
  }
}

const PluginDeclaredMediaSourceEntryV1Schema = lazyZodSchema(() =>
  PluginMediaSourceEntryShapeV1Schema.check(z.superRefine(refineMediaSourceEntry)));
const PluginProjectedMediaSourceEntryV1Schema = lazyZodSchema(() =>
  z.extend(PluginMediaSourceEntryShapeV1Schema, { occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema })
    .check(z.superRefine(refineMediaSourceEntry)));

const PluginSearchProviderEntryShapeV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  pluginId: PluginIdSchema,
  contributionKind: z.literal('searchProvider'),
  descriptorId: PluginContributionLocalIdSchema,
  identity: PluginContributionIdentityV1Schema,
  action: PluginContributionIdentityV1Schema,
}));

function refineSearchProviderEntry(
  value: z.infer<typeof PluginSearchProviderEntryShapeV1Schema>,
  context: z.core.$RefinementCtx,
): void {
  if (value.id !== `searchProvider:${value.pluginId}:${value.descriptorId}`) {
    context.addIssue({
      code: "custom",
      path: ['id'],
      message: 'Projected search-provider id must match its qualified contribution identity.',
    });
  }
  if (
    value.identity.pluginId !== value.pluginId
    || value.identity.localId !== value.descriptorId
  ) {
    context.addIssue({
      code: "custom",
      path: ['identity'],
      message: 'Projected search-provider identity must match its pluginId and descriptorId.',
    });
  }
  if (value.action.pluginId !== value.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['action', 'pluginId'],
      message: 'Projected search-provider Action must belong to the declaring plugin.',
    });
  }
}

const PluginDeclaredSearchProviderEntryV1Schema = lazyZodSchema(() =>
  PluginSearchProviderEntryShapeV1Schema.check(z.superRefine(refineSearchProviderEntry)));
const PluginProjectedSearchProviderEntryV1Schema = lazyZodSchema(() =>
  z.extend(PluginSearchProviderEntryShapeV1Schema, { occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema })
    .check(z.superRefine(refineSearchProviderEntry)));

const PluginProjectedUiGenericEntryShapeV2Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(strictProjectedFamilyEntrySchema([
  'contributionKind',
  'pluginVersion',
  'descriptorId',
  'identity',
  'viewer',
  'destination',
  'contributionId',
  'contributionFamily',
  'artifactId',
  'artifactKind',
  'generatedV2',
  'generatedOwnerKind',
  'defaultLocale',
  'locales',
  'resourceIdsByLocale',
  // I18NRES step 4 removes inline bundles with the last inline producer.
  'bundles',
  'digest',
  'families',
  'title',
  'description',
  'icon',
  'action',
  'kind',
  'order',
  'availability',
  'metadata',
  'fallback',
  'source',
  'resource',
  'service',
  'runtimeMode',
  'runtimeDiagnostics',
  'runtime',
  'entry',
  'bridge',
  'sandbox',
  'security',
  'display',
  'compatibility',
  'artifactGraph',
  'artifactSelectionOwner',
  'bundle',
  'hostApi',
  'nativeCapabilities',
  'availablePlatforms',
  'policy',
  'requiredHostMethods',
  'placement',
  'column',
  'container',
  'target',
  'binding',
  'renderer',
  'visibility',
  'enabled',
  'featureGate',
  'badge',
  'home',
  'sizeDeclaration',
  'publicPresentation',
  'inputs',
  'inputSchema',
  'sessionInputPath',
  'headerInputPath',
  'connectedAccountPurposeBindings',
  'actions',
  'headerActions',
  'rightSidebar',
  'group',
  'page',
  'platform',
  'channel',
  'integrity',
  'byteSize',
  'contentType',
  'assetPath',
  'url',
  'cacheKey',
  'diagnostics',
] as const), {
  /** Exact process-local occurrence of the plugin slot that supplied this UI contribution. */
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  /** Semantic selector for this exact generated Artifact; byte sources remain non-authoritative. */
  artifactSelectionOwner: z.optional(z.enum(['accountRelease', 'daemonProjection'])),
  command: zMini.optional(PluginUiResolvedSemanticCommandV1Schema),
  headerActions: z.optional(z.array(PluginProjectedUiHeaderActionV2Schema)),
  resourceLinks: z.optional(z.array(PluginUiResourceLinkV1Schema)),
  binding: zMini.optional(PluginUiSurfaceBindingV1Schema),
  widgetAreas: zMini.optional(PluginUiWidgetAreaDeclarationsV1Schema),
  routeAliases: zMini.optional(PluginUiAppPageRouteAliasesV1Schema),
  failureActions: zMini.optional(PluginUiFailureActionsBindingV1Schema),
  inputs: zMini.optional(LocalizedInputHintsSchema),
  inputSchema: zMini.optional(PluginJsonSchemaV2Schema),
  sessionInputPath: zMini.optional(InputPathSchema),
  headerInputPath: zMini.optional(InputPathSchema),
  connectedAccountPurposeBindings: z.optional(z.array(WidgetConnectedAccountPurposeBindingV1Schema)),
  resources: z.optional(z.array(PluginContributionIdentityV1Schema)),
  sizeDeclaration: zMini.optional(WidgetSizeDeclarationV1Schema),
  publicPresentation: z.optional(WidgetPublicSnapshotPresentationV1Schema),
  container: zMini.optional(PluginUiContainerV1Schema),
  identity: zMini.optional(PluginContributionIdentityV1Schema),
  listExtension: z.optional(PluginCollectionListExtensionV1Schema),
  viewer: zMini.optional(OpenableContentViewerSelectorV1Schema),
  destination: zMini.optional(PluginContributionIdentityV1Schema),
  // The canonical normalized renderer reference, reusing the targeted-Surface
  // renderer schema verbatim (lazy: it is declared later in this module) so the
  // static projected UI entries and the mounted targeted Surface mounts admit
  // the declarative model through one strict Protocol-owned contract instead
  // of opaque records.
  renderer: z.optional(z.lazy(() => DaemonPluginUiTargetedSurfaceRendererRefV1Schema)),
  // A producer stamps the exact source or installed materialization which
  // supplied this entry. An absent origin grants no execution authority.
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
})));

function refineProjectedUiEntry(
  value: Omit<z.infer<typeof PluginProjectedUiGenericEntryShapeV2Schema>, 'occurrenceId'>,
  context: z.core.$RefinementCtx,
): void {
  if (value.contributionKind === 'listExtension') {
    const declaration = value.listExtension;
    if (!declaration || !value.pluginId || value.identity?.pluginId !== value.pluginId
      || value.identity.localId !== declaration.id || value.id !== `listExtension:${value.pluginId}:${declaration.id}`) {
      context.addIssue({ code: 'custom', path: ['listExtension'], message: 'List extension identity must match its declaration.' });
    }
  } else if (value.listExtension !== undefined) {
    context.addIssue({ code: 'custom', path: ['listExtension'], message: 'Only list-extension entries carry a list declaration.' });
  }
  if (value.widgetAreas !== undefined && (value.contributionKind !== 'surfacePlacement'
    || value.binding?.kind !== 'destination' || value.binding.container !== 'appPage')) {
    context.addIssue({ code: 'custom', path: ['widgetAreas'], message: 'Widget areas require an app-page destination placement.' });
  }
  if (value.failureActions !== undefined && (value.contributionKind !== 'surfacePlacement'
    || value.binding?.kind !== 'destination' || value.binding.container !== 'appPage' || value.binding.targetKind !== 'app')) {
    context.addIssue({ code: 'custom', path: ['failureActions'], message: 'Failure Actions require an app-targeted app page.' });
  }
  if (value.routeAliases !== undefined && (value.contributionKind !== 'surfacePlacement'
    || value.binding?.kind !== 'destination' || value.binding.container !== 'appPage' || value.binding.targetKind !== 'app')) {
    context.addIssue({ code: 'custom', path: ['routeAliases'], message: 'Route aliases require an app-targeted app page.' });
  }
  const isWidget = value.contributionKind === 'surfacePlacement' && value.binding?.kind === 'inline' && value.binding.role === 'widget';
  if (value.publicPresentation !== undefined && !isWidget) {
    context.addIssue({ code: 'custom', path: ['publicPresentation'], message: 'Public snapshot presentations require a widget View.' });
  }
  if (isWidget !== (value.sizeDeclaration !== undefined)) {
    context.addIssue({ code: "custom", path: ['sizeDeclaration'], message: 'Only widget Views require a useful size declaration.' });
  }
  if (value.resources !== undefined && (value.contributionKind !== 'surfacePlacement'
    || value.binding?.kind !== 'inline' || value.binding.role !== 'widget'
    || value.resources.some(resource => resource.pluginId !== value.pluginId))) {
    context.addIssue({ code: "custom", path: ['resources'], message: 'Widget Resources must name the same declaring plugin.' });
  }
  if (value.inputs !== undefined || value.inputSchema !== undefined || value.sessionInputPath !== undefined || value.headerInputPath !== undefined || value.connectedAccountPurposeBindings !== undefined) {
    const binding = value.binding;
    if (value.contributionKind !== 'surfacePlacement' || binding?.kind !== 'inline' || binding.role !== 'widget'
      || (value.sessionInputPath !== undefined && binding.targetKind !== 'session')) {
      context.addIssue({ code: "custom", path: ['inputs'], message: 'Widget input descriptors require an inline widget binding.' });
    }
    if (value.inputs !== undefined && value.inputSchema === undefined) {
      context.addIssue({ code: "custom", path: ['inputSchema'], message: 'Widget inputs require their value-admission schema.' });
    }
    if (value.sessionInputPath !== undefined && !value.inputs?.fields.some((field) => field.path === value.sessionInputPath)) {
      context.addIssue({ code: "custom", path: ['sessionInputPath'], message: 'The exact Session path must name a declared widget input.' });
    }
    if (value.headerInputPath !== undefined && !readPluginWidgetHeaderInputV2(value.inputs, value.headerInputPath)) {
      context.addIssue({ code: "custom", path: ['headerInputPath'], message: 'The header path must name a declared own select input.' });
    }
  }
  if (!hasValidPluginConnectedAccountPurposeBindingsV2(value.inputSchema, value.connectedAccountPurposeBindings ?? [])
    || value.connectedAccountPurposeBindings?.some((binding) => !value.inputs?.fields.some((field) => field.path === binding.path)
      || !value.resources?.some(resource => resource.pluginId === binding.consumer.pluginId && resource.localId === binding.consumer.localId))) {
    context.addIssue({ code: "custom", path: ['connectedAccountPurposeBindings'], message: 'Widget viewer purposes must bind exact declared Connected Account input fields.' });
  }
  if (value.binding?.kind === 'inline' && value.binding.role === 'widget' && value.binding.targetKind === 'session'
    && (value.inputs === undefined || value.inputSchema === undefined || value.sessionInputPath === undefined)) {
    context.addIssue({ code: "custom", path: ['sessionInputPath'], message: 'Session widgets require an exact typed Session input.' });
  }
  if (value.contributionKind === 'searchProvider' || value.contributionKind === 'mediaSource') {
    context.addIssue({
      code: "custom",
      path: ['contributionKind'],
      message: 'Projected Action-backed providers must use their closed typed arm.',
    });
    return;
  }
  const pluginId = typeof value.pluginId === 'string' ? value.pluginId : '';
  validateProjectedExecutionOrigin(value.executionOrigin, { pluginId }, context);
  const contributionKind = value.contributionKind;
  const hasViewerFields = value.identity !== undefined
    || value.viewer !== undefined
    || value.destination !== undefined;
  if (contributionKind !== 'openableContentViewer') {
    if (hasViewerFields && contributionKind !== 'listExtension') {
      context.addIssue({
        code: "custom",
        path: ['contributionKind'],
        message: 'Openable-content viewer fields are only valid for openableContentViewer entries.',
      });
    }
    return;
  }

  for (const field of Object.keys(value)) {
    if (PROJECTED_OPENABLE_CONTENT_VIEWER_FIELDS.has(field)) continue;
    context.addIssue({
      code: "custom",
      path: [field],
      message: `Projected openable-content viewer must not carry unrelated plugin UI field '${field}'.`,
    });
  }

  const descriptorId = typeof value.descriptorId === 'string' ? value.descriptorId : '';
  const expectedId = pluginId && descriptorId
    ? `openableContentViewer:${pluginId}:${descriptorId}`
    : '';
  if (!expectedId || value.id !== expectedId) {
    context.addIssue({
      code: "custom",
      path: ['id'],
      message: 'Projected openable-content viewer id must match its qualified identity.',
    });
  }
  if (
    value.identity === undefined
    || value.identity.pluginId !== pluginId
    || value.identity.localId !== descriptorId
  ) {
    context.addIssue({
      code: "custom",
      path: ['identity'],
      message: 'Projected openable-content viewer identity must match its pluginId and descriptorId.',
    });
  }
  if (value.viewer === undefined) {
    context.addIssue({
      code: "custom",
      path: ['viewer'],
      message: 'Projected openable-content viewer requires a normalized viewer selector.',
    });
  }
  if (value.destination === undefined || value.destination.pluginId !== pluginId) {
    context.addIssue({
      code: "custom",
      path: ['destination'],
      message: 'Projected openable-content viewer destination must be a same-plugin qualified UI view.',
    });
  }
}

const PluginProjectedUiGenericEntryV2Schema = lazyZodSchema(() => PluginProjectedUiGenericEntryShapeV2Schema.check(zMini.superRefine(refineProjectedUiEntry)));

/** Installed presentation declarations carry no process or execution authority. */
const PluginDeclaredUiGenericEntryV1Schema: ReturnType<typeof zMini.omit<typeof PluginProjectedUiGenericEntryShapeV2Schema, { occurrenceId: true; executionOrigin: true }>> = lazyZodSchema(() => zMini.omit(PluginProjectedUiGenericEntryShapeV2Schema, {
  occurrenceId: true,
  executionOrigin: true,
}).check(zMini.superRefine(refineProjectedUiEntry)));
export type PluginDeclaredUiEntryV1 = z.infer<typeof PluginDeclaredUiGenericEntryV1Schema>;
// Preserve the descriptive record API; each family still parses through its closed arm.
export const PluginDeclaredUiEntryV1Schema: z.ZodMiniType<PluginDeclaredUiEntryV1> = lazyZodSchema(() => z.union([
  PluginDeclaredSearchProviderEntryV1Schema,
  PluginDeclaredMediaSourceEntryV1Schema,
  PluginDeclaredUiGenericEntryV1Schema,
]));
export const PluginDeclaredUiEntriesV1Schema = lazyZodSchema(() => z.record(z.string(), PluginDeclaredUiEntryV1Schema));
export type PluginDeclaredUiEntriesV1 = z.infer<typeof PluginDeclaredUiEntriesV1Schema>;

const PluginProjectedUiEntryV2Schema: z.ZodMiniUnion<readonly [
    typeof PluginProjectedSearchProviderEntryV1Schema,
    typeof PluginProjectedMediaSourceEntryV1Schema,
    typeof PluginProjectedUiGenericEntryV2Schema,
]> = lazyZodSchema(() => z.union([
  PluginProjectedSearchProviderEntryV1Schema,
  PluginProjectedMediaSourceEntryV1Schema,
  PluginProjectedUiGenericEntryV2Schema,
]));

/**
 * A normalized renderer reference already prepared by the canonical plugin-UI
 * projection. Declarative models use the strict Protocol-owned projected
 * schema here and at the physical UI host; relational mount/currentness checks
 * remain with the consumers that own those lifetimes.
 */
export const DaemonPluginUiTargetedSurfaceRendererRefV1Schema: z.ZodMiniDiscriminatedUnion<[
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"hostedHtml">;
        contributionId: typeof PluginContributionLocalIdSchema;
        source: typeof PluginHostedHtmlSourceV1Schema;
        requiredHostMethods: z.ZodMiniArray<typeof PluginUiHostMethodV1Schema>;
        requestedCapabilities: zMini.ZodMiniOptional<typeof PluginUiHostedHtmlRequestedCapabilitiesV1Schema>;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"reactNative">;
        contributionId: typeof PluginContributionLocalIdSchema;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"hostedWeb">;
        contributionId: typeof PluginContributionLocalIdSchema;
        source: z.ZodMiniObject<{
            kind: z.ZodMiniLiteral<"artifact">;
            artifact: typeof PluginContributionLocalIdSchema;
        }, z.core.$strict>;
        requiredHostMethods: z.ZodMiniArray<typeof PluginUiHostMethodV1Schema>;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"declarative">;
        contributionId: typeof PluginContributionLocalIdSchema;
        model: zMini.ZodMiniOptional<typeof PluginDeclarativeProjectedModelV1Schema>;
        documentSource: zMini.ZodMiniOptional<typeof PluginDeclarativeDocumentSourceV1Schema>;
    }, z.core.$strict>,
], "kind"> = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hostedHtml'),
    contributionId: PluginContributionLocalIdSchema,
    source: PluginHostedHtmlSourceV1Schema,
    requiredHostMethods: z.array(PluginUiHostMethodV1Schema),
    // The declared request travels with the by-value document it describes; the
    // mounting host resolves and enforces it against current authority.
    requestedCapabilities: zMini.optional(PluginUiHostedHtmlRequestedCapabilitiesV1Schema),
  }),
  z.strictObject({
    kind: z.literal('reactNative'),
    contributionId: PluginContributionLocalIdSchema,
  }),
  z.strictObject({
    kind: z.literal('hostedWeb'),
    contributionId: PluginContributionLocalIdSchema,
    source: z.strictObject({
      kind: z.literal('artifact'),
      artifact: PluginContributionLocalIdSchema,
    }),
    requiredHostMethods: z.array(PluginUiHostMethodV1Schema),
  }),
  z.strictObject({
    kind: z.literal('declarative'),
    contributionId: PluginContributionLocalIdSchema,
    // The one strict Protocol-owned final projected declarative model. The
    // daemon has already normalized and currentness-stamped it; the physical
    // UI host remains its only consumer and re-parses this same schema.
    model: zMini.optional(PluginDeclarativeProjectedModelV1Schema),
    documentSource: zMini.optional(PluginDeclarativeDocumentSourceV1Schema),
  }),
]));
export type DaemonPluginUiTargetedSurfaceRendererRefV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceRendererRefV1Schema
>;

export const DaemonPluginUiTargetedSurfaceRendererAvailabilityV1Schema = lazyZodSchema(() => z.strictObject({
  state: z.enum(['available', 'fallback', 'blocked', 'disabled']),
  reason: z.string().check(z.trim(), z.minLength(1)),
  diagnostics: z.array(z.string().check(z.trim(), z.minLength(1))),
}));
export type DaemonPluginUiTargetedSurfaceRendererAvailabilityV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceRendererAvailabilityV1Schema
>;

/**
 * The one renderer selected by the declaration-owned chain selector. The
 * physical target consumer receives this prepared candidate and never reruns
 * fallback selection from the provenance chain.
 */
export const DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema: z.ZodMiniObject<{
    identity: typeof PluginContributionIdentityV1Schema;
    renderer: typeof DaemonPluginUiTargetedSurfaceRendererRefV1Schema;
    availability: typeof DaemonPluginUiTargetedSurfaceRendererAvailabilityV1Schema;
    artifactProjection: zMini.ZodMiniOptional<typeof PluginProjectedUiGenericEntryV2Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  identity: PluginContributionIdentityV1Schema,
  renderer: DaemonPluginUiTargetedSurfaceRendererRefV1Schema,
  availability: DaemonPluginUiTargetedSurfaceRendererAvailabilityV1Schema,
  /** Reuses the existing normalized broad UI artifact projection verbatim. */
  artifactProjection: zMini.optional(PluginProjectedUiGenericEntryV2Schema),
}));
export type DaemonPluginUiTargetedSurfaceSelectedRendererV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema
>;

/**
 * One exact current physical renderer selection for optional Event source
 * setup. It is carried beside the setup Action and is neither a destination
 * nor targeted-contribution membership.
 */
export const DaemonPluginUiEmbeddedSurfaceV1Schema: z.ZodMiniObject<{
    contribution: typeof PluginContributionIdentityV1Schema;
    occurrenceId: typeof PluginUiRuntimeOccurrenceIdV1Schema;
    projectionGeneration: z.ZodMiniNumber<number>;
    rendererChain: z.ZodMiniArray<typeof PluginContributionIdentityV1Schema>;
    selectedRenderer: typeof DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema;
    executionOrigin: typeof PluginMachineExecutionOriginV1Schema;
    resourceCapability: typeof PluginUiResourceBindingCapabilityV1Schema;
    contributorTargetedContributions: typeof PluginUiTargetedContributionsV1Schema;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  contribution: PluginContributionIdentityV1Schema,
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  projectionGeneration: z.number().check(z.int(), z.nonnegative()),
  rendererChain: z.array(PluginContributionIdentityV1Schema).check(z.minLength(1), z.maxLength(8)),
  selectedRenderer: DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema,
  executionOrigin: PluginMachineExecutionOriginV1Schema,
  resourceCapability: PluginUiResourceBindingCapabilityV1Schema,
  contributorTargetedContributions: PluginUiTargetedContributionsV1Schema,
}).check(z.superRefine((entry, context) => {
  validateProjectedExecutionOrigin(entry.executionOrigin, {
    pluginId: entry.contribution.pluginId,
    sourceCustody: entry.contributorTargetedContributions.target.sourceCustody,
  }, context);
})));
export const DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema: typeof DaemonPluginUiEmbeddedSurfaceV1Schema = DaemonPluginUiEmbeddedSurfaceV1Schema;
export type DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1 = z.infer<
  typeof DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema
>;

/**
 * The daemon-selected static half of a Composer surface mount. The UI owns the
 * exact live Composer/input/instance facts and pairs them with this catalog row
 * only after revalidating every current-generation fence; it never selects a
 * renderer itself.
 */
export const DaemonPluginUiComposerSurfaceCatalogEntryV1Schema: z.ZodMiniObject<{
    contribution: typeof PluginContributionIdentityV1Schema;
    occurrenceId: typeof PluginUiRuntimeOccurrenceIdV1Schema;
    projectionGeneration: z.ZodMiniNumber<number>;
    role: typeof ComposerSurfaceRoleV1Schema;
    rendererChain: z.ZodMiniArray<typeof PluginContributionIdentityV1Schema>;
    selectedRenderer: typeof DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema;
    executionOrigin: typeof PluginMachineExecutionOriginV1Schema;
    resourceCapability: typeof PluginUiResourceBindingCapabilityV1Schema;
    contributorTargetedContributions: typeof PluginUiTargetedContributionsV1Schema;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  contribution: PluginContributionIdentityV1Schema,
  occurrenceId: PluginUiRuntimeOccurrenceIdV1Schema,
  projectionGeneration: z.number().check(z.int(), z.nonnegative()),
  role: ComposerSurfaceRoleV1Schema,
  rendererChain: z.array(PluginContributionIdentityV1Schema).check(z.minLength(1), z.maxLength(8)),
  selectedRenderer: DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema,
  executionOrigin: PluginMachineExecutionOriginV1Schema,
  resourceCapability: PluginUiResourceBindingCapabilityV1Schema,
  /** The contributor's own current cold snapshot, never a target-owned substitute. */
  contributorTargetedContributions: PluginUiTargetedContributionsV1Schema,
}).check(z.superRefine((entry, context) => {
  validateProjectedExecutionOrigin(entry.executionOrigin, {
    pluginId: entry.contribution.pluginId,
    sourceCustody: entry.contributorTargetedContributions.target.sourceCustody,
  }, context);
  if (
    entry.contributorTargetedContributions.target.pluginId !== entry.contribution.pluginId
    || entry.contributorTargetedContributions.target.occurrenceId !== entry.occurrenceId
  ) {
    context.addIssue({
      code: "custom",
      path: ['contributorTargetedContributions', 'target'],
      message: 'Composer catalog child projection must use the exact admitted contributor generation.',
    });
  }
  if (entry.rendererChain.some((renderer) => renderer.pluginId !== entry.contribution.pluginId)) {
    context.addIssue({
      code: "custom",
      path: ['rendererChain'],
      message: 'Composer catalog renderer chains must contain only admitted contributor renderers.',
    });
  }
  const selected = entry.selectedRenderer;
  if (
    selected.identity.pluginId !== entry.contribution.pluginId
    || selected.renderer.contributionId !== selected.identity.localId
    || !entry.rendererChain.some((renderer) => (
      renderer.pluginId === selected.identity.pluginId
      && renderer.localId === selected.identity.localId
    ))
  ) {
    context.addIssue({
      code: "custom",
      path: ['selectedRenderer'],
      message: 'Composer catalog selected renderer must be one same-contributor admitted chain member.',
    });
  }
})));
export type DaemonPluginUiComposerSurfaceCatalogEntryV1 = z.infer<
  typeof DaemonPluginUiComposerSurfaceCatalogEntryV1Schema
>;

/**
 * Host-private target-filtered mount projection. It is emitted only from the
 * current admitted snapshot and is not an SDK authoring or Host API surface.
 */
export const PluginUiTargetedSurfaceMountCoreV1Schema: z.ZodMiniObject<(ReturnType<typeof z.extend<typeof DaemonPluginUiTargetedSurfaceMountIdentityV1Schema, {
    inputSchema: typeof PluginJsonSchemaV2Schema;
    rendererChain: z.ZodMiniArray<typeof PluginContributionIdentityV1Schema>;
    selectedRenderer: typeof DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema;
    resourceCapability: typeof PluginUiResourceBindingCapabilityV1Schema;
    contributorTargetedContributions: typeof PluginUiTargetedContributionsV1Schema;
}>>)['shape'], z.core.$strict> =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(DaemonPluginUiTargetedSurfaceMountIdentityV1Schema, {
    inputSchema: PluginJsonSchemaV2Schema,
    /** Declaration-order provenance; consumers use selectedRenderer only. */
    rendererChain: z.array(PluginContributionIdentityV1Schema).check(z.minLength(1), z.maxLength(8)),
    selectedRenderer: DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema,
    resourceCapability: PluginUiResourceBindingCapabilityV1Schema,
    /** The contributor's own current cold snapshot, never inherited from its target. */
    contributorTargetedContributions: PluginUiTargetedContributionsV1Schema,
  })).check(z.superRefine((mount, context) => {
    if (
      mount.contributorTargetedContributions.target.pluginId !== mount.contributor.pluginId
      || mount.contributorTargetedContributions.target.occurrenceId
        !== mount.contributor.occurrenceId
      || !mount.contributorTargetedContributions.target.sourceCustody
      || !mount.contributor.sourceCustody
      || !pluginSourceCustodyV1Equal(
        mount.contributorTargetedContributions.target.sourceCustody,
        mount.contributor.sourceCustody,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ['contributorTargetedContributions', 'target'],
        message: 'Targeted Surface child projection must use the exact admitted contributor generation.',
      });
    }
    if (mount.rendererChain.some((renderer) => renderer.pluginId !== mount.contributor.pluginId)) {
      context.addIssue({
        code: "custom",
        path: ['rendererChain'],
        message: 'Targeted Surface renderer chains must contain only admitted contributor renderers.',
      });
    }
    const selected = mount.selectedRenderer;
    if (
      selected.identity.pluginId !== mount.contributor.pluginId
      || selected.renderer.contributionId !== selected.identity.localId
      || !mount.rendererChain.some((renderer) => (
        renderer.pluginId === selected.identity.pluginId
        && renderer.localId === selected.identity.localId
      ))
    ) {
      context.addIssue({
        code: "custom",
        path: ['selectedRenderer'],
        message: 'Targeted Surface selected renderer must be one same-contributor admitted chain member.',
      });
    }
    const expectedArtifactContributionKind = selected.renderer.kind === 'reactNative'
      ? 'reactNativeBundle'
      : selected.renderer.kind === 'hostedWeb'
        ? 'hostedWeb'
        : undefined;
    if (
      expectedArtifactContributionKind !== undefined
      && (
        selected.artifactProjection === undefined
        || selected.artifactProjection.pluginId !== mount.contributor.pluginId
        || selected.artifactProjection.contributionId !== selected.identity.localId
        || selected.artifactProjection.contributionKind !== expectedArtifactContributionKind
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ['selectedRenderer', 'artifactProjection'],
        message: 'Executable targeted Surface renderers require their exact contributor artifact projection.',
      });
    }
  })));
export type PluginUiTargetedSurfaceMountCoreV1 = z.infer<
  typeof PluginUiTargetedSurfaceMountCoreV1Schema
>;

/** Machine transport adds its origin to the same strict admitted mount facts. */
export const DaemonPluginUiTargetedSurfaceMountV1Schema: ReturnType<typeof z.safeExtend<typeof PluginUiTargetedSurfaceMountCoreV1Schema, {
    executionOrigin: typeof PluginMachineExecutionOriginV1Schema;
}>> = lazyZodSchema(() => z.safeExtend(
  PluginUiTargetedSurfaceMountCoreV1Schema,
  { executionOrigin: PluginMachineExecutionOriginV1Schema },
).check(z.superRefine((mount, context) => {
  validateProjectedExecutionOrigin(mount.executionOrigin, mount.contributor, context);
})));
export type DaemonPluginUiTargetedSurfaceMountV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceMountV1Schema
>;

export const DaemonPluginUiTargetedSurfaceMountsV1Schema: z.ZodMiniArray<typeof DaemonPluginUiTargetedSurfaceMountV1Schema> = lazyZodSchema(() => z.array(
  DaemonPluginUiTargetedSurfaceMountV1Schema,
));
export type DaemonPluginUiTargetedSurfaceMountsV1 = z.infer<
  typeof DaemonPluginUiTargetedSurfaceMountsV1Schema
>;

/** Bodies shared by exact domain identity within this one current reply. */
type TargetedSurfaceInputContract = Pick<DaemonPluginUiTargetedSurfaceMountV1, 'point' | 'role' | 'inputSchema'>;
type TargetedSurfaceSharedMount = Omit<DaemonPluginUiTargetedSurfaceMountV1, 'target' | 'inputSchema' | 'contributorTargetedContributions'>;
export type DaemonPluginUiTargetedContributionsSharedReadResponse = {
  status: 'current';
  targetedContributions: PluginUiTargetedContributionsV1;
  targetedSurfaceMounts: TargetedSurfaceSharedMount[];
  targetedSurfaceMountBodies: {
    inputContracts: TargetedSurfaceInputContract[];
    contributorSnapshots: PluginUiTargetedContributionsV1[];
  };
  resourceDeclarationsByPluginId?: DaemonPluginUiResourceDeclarationsByPluginIdV1;
};

function targetedSurfaceInputContractKey(contract: Pick<TargetedSurfaceInputContract, 'point' | 'role'>): string {
  return JSON.stringify([contract.point.pointId, contract.point.protocol.id, contract.point.protocol.version, contract.role]);
}

function targetedSurfaceSnapshotKey(target: PluginUiTargetedContributionsV1['target']): string {
  return JSON.stringify([target.pluginId, target.occurrenceId]);
}

/** Serializes only unique demanded bodies; selection and admission remain with the producer. */
export function shareDaemonPluginUiTargetedContributionsReadResponse(
  response: Extract<DaemonPluginUiTargetedContributionsReadResponse, { status: 'current' }>,
): DaemonPluginUiTargetedContributionsSharedReadResponse {
  const inputContracts = new Map<string, TargetedSurfaceInputContract>();
  const contributorSnapshots = new Map<string, PluginUiTargetedContributionsV1>();
  const targetKey = targetedSurfaceSnapshotKey(response.targetedContributions.target);
  const mounts = response.targetedSurfaceMounts.map(({ target: _target, inputSchema, contributorTargetedContributions, ...mount }) => {
    const inputKey = targetedSurfaceInputContractKey(mount);
    if (!inputContracts.has(inputKey)) inputContracts.set(inputKey, { point: mount.point, role: mount.role, inputSchema });
    const contributorKey = targetedSurfaceSnapshotKey(contributorTargetedContributions.target);
    if (contributorKey !== targetKey && !contributorSnapshots.has(contributorKey)) {
      contributorSnapshots.set(contributorKey, contributorTargetedContributions);
    }
    return mount;
  });
  return { ...response, targetedSurfaceMounts: mounts, targetedSurfaceMountBodies: {
    inputContracts: [...inputContracts.values()], contributorSnapshots: [...contributorSnapshots.values()],
  } };
}

const DaemonPluginUiTargetedContributionsSharedReadResponseSchema: z.ZodMiniType<Extract<DaemonPluginUiTargetedContributionsReadResponse, { status: 'current' }>> = lazyZodSchema(() => {
  const wireSchema = z.strictObject({
  status: z.literal('current'),
  targetedContributions: PluginUiTargetedContributionsV1Schema,
  targetedSurfaceMounts: z.array(z.strictObject({
    ...DaemonPluginUiTargetedSurfaceMountIdentityV1Schema.shape,
    // The shared target is the outer snapshot's identity.
    target: z.optional(z.never()),
    rendererChain: DaemonPluginUiTargetedSurfaceMountV1Schema.shape.rendererChain,
    selectedRenderer: DaemonPluginUiTargetedSurfaceSelectedRendererV1Schema,
    executionOrigin: PluginMachineExecutionOriginV1Schema,
    resourceCapability: PluginUiResourceBindingCapabilityV1Schema,
  })),
  targetedSurfaceMountBodies: z.strictObject({
    inputContracts: z.array(z.strictObject({
      point: DaemonPluginUiTargetedSurfaceMountIdentityV1Schema.shape.point,
      role: PluginContributionLocalIdSchema,
      inputSchema: PluginJsonSchemaV2Schema,
    })),
    contributorSnapshots: z.array(PluginUiTargetedContributionsV1Schema),
  }),
  resourceDeclarationsByPluginId: z.optional(z.lazy(() => DaemonPluginUiResourceDeclarationsByPluginIdV1Schema)),
  });
  // Reconstructed fields remain untrusted until the complete inline schema admits them.
  return z.pipe(z.pipe(wireSchema, z.transform((response: z.output<typeof wireSchema>, context): unknown => {
  const { targetedSurfaceMountBodies: bodies, ...inline } = response;
  const contracts = new Map(bodies.inputContracts.map(contract => [targetedSurfaceInputContractKey(contract), contract]));
  const snapshots = new Map([response.targetedContributions, ...bodies.contributorSnapshots]
    .map(snapshot => [targetedSurfaceSnapshotKey(snapshot.target), snapshot]));
  if (contracts.size !== bodies.inputContracts.length || snapshots.size !== bodies.contributorSnapshots.length + 1) {
    context.issues.push({ code: 'custom', input: response, message: 'Shared targeted Surface bodies must have unique exact identities.' });
    return z.NEVER;
  }
  const usedContracts = new Set<string>();
  const usedSnapshots = new Set<string>([targetedSurfaceSnapshotKey(response.targetedContributions.target)]);
  const mounts = response.targetedSurfaceMounts.map(mount => {
    const contractKey = targetedSurfaceInputContractKey(mount);
    const snapshotKey = targetedSurfaceSnapshotKey(mount.contributor);
    usedContracts.add(contractKey);
    usedSnapshots.add(snapshotKey);
    return { ...mount, target: response.targetedContributions.target,
      inputSchema: contracts.get(contractKey)?.inputSchema,
      contributorTargetedContributions: snapshots.get(snapshotKey) };
  });
  if (usedContracts.size !== contracts.size || usedSnapshots.size !== snapshots.size) {
    context.issues.push({ code: 'custom', input: response, message: 'Shared targeted Surface bodies must match the demanded mounts.' });
    return z.NEVER;
  }
  return { ...inline, targetedSurfaceMounts: mounts };
})), DaemonPluginUiTargetedContributionsInlineReadResponseSchema);
});

function sameTargetedSurfaceProtocolV1(
  left: Readonly<{ id: string; version: number }>,
  right: Readonly<{ id: string; version: number }>,
): boolean {
  return left.id === right.id && left.version === right.version;
}

function sameTargetedSurfaceContributorV1(
  left: Readonly<{
    pluginId: string;
    contributionId: string;
    occurrenceId: string;
    sourceCustody: z.infer<typeof PluginSourceCustodyV1Schema>;
  }>,
  right: Readonly<{
    pluginId: string;
    contributionId: string;
    occurrenceId: string;
    sourceCustody: z.infer<typeof PluginSourceCustodyV1Schema>;
  }>,
): boolean {
  return left.pluginId === right.pluginId
    && left.contributionId === right.contributionId
    && left.occurrenceId === right.occurrenceId
    && pluginSourceCustodyV1Equal(left.sourceCustody, right.sourceCustody);
}

/**
 * Read one exact daemon-admitted targeted Surface mount for a current target.
 *
 * The Registry remains the admission/selection owner. This helper only owns
 * the shared target+surface correlation used by physical and semantic hosts;
 * a missing, stale, or ambiguous current candidate fails closed.
 */
export function readDaemonPluginUiTargetedSurfaceMountV1<
  TMount extends PluginUiTargetedSurfaceMountCoreV1,
>(input: Readonly<{
  mounts: readonly TMount[];
  target: TMount['target'];
  surface: z.infer<typeof PluginUiTargetedContributionSurfaceV1Schema>;
}>): TMount | null {
  const matching = input.mounts.filter((mount) => (
    mount.point.pointId === input.surface.point.pointId
    && sameTargetedSurfaceProtocolV1(mount.point.protocol, input.surface.point.protocol)
    && sameTargetedSurfaceContributorV1(mount.contributor, input.surface.contributor)
    && mount.role === input.surface.role
    && mount.presentation === input.surface.presentation
  ));
  if (matching.length !== 1) return null;
  const mount = matching[0]!;
  return mount.target.pluginId === input.target.pluginId
    && mount.target.occurrenceId === input.target.occurrenceId
    && pluginSourceCustodyV1Equal(
      mount.target.sourceCustody,
      input.target.sourceCustody,
    )
    ? mount
    : null;
}

export const PluginProjectedRegistrySourceEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginRegistrySourceContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Registry source identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Registry source origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedRegistrySourceEntryV1 = z.infer<typeof PluginProjectedRegistrySourceEntryV1Schema>;

export const PluginProjectedLanguageServerEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginLanguageServerContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Language server identity must match its declaration' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Language server origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedLanguageServerEntryV1 = z.infer<typeof PluginProjectedLanguageServerEntryV1Schema>;

export const PluginProjectedSkillEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema,
  pluginName: z.optional(z.string()), pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginSkillContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Skill identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Skill origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedSkillEntryV1 = z.infer<typeof PluginProjectedSkillEntryV1Schema>;

export const PluginProjectedBotTemplateEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema,
  pluginVersion: z.string().check(z.minLength(1)),
  definition: PluginBotTemplateContributionV1Schema,
}));
export type PluginProjectedBotTemplateEntryV1 = z.infer<typeof PluginProjectedBotTemplateEntryV1Schema>;

export const PluginProjectedCrewEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema,
  pluginVersion: z.string().check(z.minLength(1)),
  definition: PluginCrewContributionV1Schema,
}));
export type PluginProjectedCrewEntryV1 = z.infer<typeof PluginProjectedCrewEntryV1Schema>;

const PluginProjectedAtmospherePictureEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginAtmospherePictureContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Picture identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Picture origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));

const PluginProjectedSoundEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginSoundContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Sound identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Sound origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));

const PluginProjectedThemeEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  pluginName: z.optional(z.string()),
  definition: PluginThemeContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Theme identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Theme origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));

const PluginProjectedInputTypeEntryV1Schema: z.ZodMiniObject<{
    id: z.ZodMiniString<string>;
    pluginId: typeof PluginIdSchema;
    pluginVersion: z.ZodMiniString<string>;
    occurrenceId: zMini.ZodMiniOptional<typeof PluginUiRuntimeOccurrenceIdV1Schema>;
    executionOrigin: zMini.ZodMiniOptional<typeof PluginMachineExecutionOriginV1Schema>;
    definition: typeof PluginInputTypeContributionV1Schema;
    pickerSurface: z.ZodMiniOptional<typeof DaemonPluginUiEmbeddedSurfaceV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginInputTypeContributionV1Schema,
  pickerSurface: z.optional(DaemonPluginUiEmbeddedSurfaceV1Schema),
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'Input type identity must match its descriptor' });
  }
  if (entry.executionOrigin && !entry.occurrenceId) {
    context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Projected input type origin requires its serving occurrence' });
  }
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
  const mount = entry.pickerSurface;
  const declaredPicker = entry.definition.picker
    ? qualifyPluginContributionReferenceV1(entry.definition.picker, entry.pluginId)
    : null;
  if (mount && (!entry.definition.picker || !entry.occurrenceId
    || mount.contribution.pluginId !== entry.pluginId || mount.contribution.localId !== entry.definition.id
    || mount.occurrenceId !== entry.occurrenceId
    || mount.contributorTargetedContributions.target.pluginId !== entry.pluginId
    || mount.contributorTargetedContributions.target.occurrenceId !== entry.occurrenceId
    || !mount.contributorTargetedContributions.target.sourceCustody
    || getPluginMachineExecutionOriginRef(mount.executionOrigin).pluginId !== entry.pluginId
    || mount.rendererChain[0]?.pluginId !== declaredPicker?.pluginId
    || mount.rendererChain[0]?.localId !== declaredPicker?.localId
    || mount.rendererChain.some(renderer => renderer.pluginId !== entry.pluginId)
    || !mount.rendererChain.some(renderer => renderer.pluginId === mount.selectedRenderer.identity.pluginId
      && renderer.localId === mount.selectedRenderer.identity.localId))) {
    context.addIssue({ code: 'custom', path: ['pickerSurface'], message: 'Picker surface must carry the exact admitted input type authority' });
  }
})));

export const PluginProjectedDeploymentTargetEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: z.optional(PluginMachineExecutionOriginV1Schema),
  definition: DeploymentTargetContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Deployment target identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Deployment target origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedDeploymentTargetEntryV1 = z.infer<typeof PluginProjectedDeploymentTargetEntryV1Schema>;

export const PluginProjectedSubjectKindEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: z.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginSubjectKindContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== buildQualifiedPluginContributionKey(createPluginContributionIdentity({ pluginId: entry.pluginId, localId: entry.definition.id }))) context.addIssue({ code: 'custom', path: ['id'], message: 'Subject kind identity must match its descriptor.' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Subject kind origin requires its serving occurrence.' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedSubjectKindEntryV1 = z.infer<typeof PluginProjectedSubjectKindEntryV1Schema>;
export const PluginProjectedHealthCheckKindEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: z.optional(PluginMachineExecutionOriginV1Schema),
  definition: HealthCheckKindContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Health check kind identity must match its descriptor.' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Health check kind origin requires its serving occurrence.' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedHealthCheckKindEntryV1 = z.infer<typeof PluginProjectedHealthCheckKindEntryV1Schema>;

export const PluginProjectedStoreKindEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: z.optional(PluginMachineExecutionOriginV1Schema),
  definition: PluginStoreKindContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Store kind identity must match its descriptor.' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Store kind origin requires its serving occurrence.' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedStoreKindEntryV1 = z.infer<typeof PluginProjectedStoreKindEntryV1Schema>;

const PluginProjectedBackupDestinationEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: z.optional(PluginMachineExecutionOriginV1Schema),
  definition: BackupDestinationContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Destination identity must match its descriptor' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Destination origin requires its serving occurrence' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));

export const PluginProjectedMachineProvisionerEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  pluginId: PluginIdSchema,
  pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema),
  definition: MachineProvisionerContributionV1Schema,
  /** Credential-use declarations of the acquire Action, qualified to this consumer. */
  connectedAccountPurposes: z.optional(z.array(PluginProjectedConnectedAccountPurposeDeclarationV1Schema)),
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) {
    context.addIssue({ code: 'custom', path: ['id'], message: 'Machine provisioner identity must match its descriptor' });
  }
  if (entry.executionOrigin && !entry.occurrenceId) {
    context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Projected machine provisioner origin requires its serving occurrence' });
  }
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedMachineProvisionerEntryV1 = z.infer<typeof PluginProjectedMachineProvisionerEntryV1Schema>;

export const PluginProjectedAccessProviderEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  executionOrigin: zMini.optional(PluginMachineExecutionOriginV1Schema), definition: AccessProviderContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Access provider identity must match its descriptor.' });
  if (entry.executionOrigin && !entry.occurrenceId) context.addIssue({ code: 'custom', path: ['occurrenceId'], message: 'Access provider origin requires its serving occurrence.' });
  validateProjectedExecutionOrigin(entry.executionOrigin, entry, context);
})));
export type PluginProjectedAccessProviderEntryV1 = z.infer<typeof PluginProjectedAccessProviderEntryV1Schema>;

export const PluginProjectedWorkItemsEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  definition: PluginWorkItemsContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Work items identity must match its descriptor' });
})));
export type PluginProjectedWorkItemsEntryV1 = z.infer<typeof PluginProjectedWorkItemsEntryV1Schema>;

export const PluginProjectedDragSourceEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  definition: PluginDragSourceContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Drag source identity must match its descriptor' });
})));
export type PluginProjectedDragSourceEntryV1 = z.infer<typeof PluginProjectedDragSourceEntryV1Schema>;
export const PluginProjectedDropTargetEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)), occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  definition: PluginDropTargetContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Drop target identity must match its descriptor' });
})));
export type PluginProjectedDropTargetEntryV1 = z.infer<typeof PluginProjectedDropTargetEntryV1Schema>;

export const PluginProjectedNotificationCategoryEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), pluginId: PluginIdSchema, pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: zMini.optional(PluginUiRuntimeOccurrenceIdV1Schema),
  definition: PluginNotificationCategoryContributionV2Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'Notification category identity must match its descriptor' });
})));
export type PluginProjectedNotificationCategoryEntryV1 = z.infer<typeof PluginProjectedNotificationCategoryEntryV1Schema>;

export const PluginProjectedSystemToolEntryV1Schema = lazyZodSchema(() => z.strictObject({
  ...PluginProjectedFamilyEntryBaseV2Shape,
  pluginId: PluginIdSchema,
  pluginVersion: z.optional(z.string().check(z.minLength(1))),
  definition: PluginSystemToolContributionV1Schema,
}).check(z.superRefine((entry, context) => {
  if (entry.id !== `${entry.pluginId}/${entry.definition.id}`) context.addIssue({ code: 'custom', path: ['id'], message: 'System tool identity must match its declaration and producer' });
})));
export type PluginProjectedSystemToolEntryV1 = z.infer<typeof PluginProjectedSystemToolEntryV1Schema>;

export const PluginProjectedFamilyEntryV2Schema: z.ZodMiniUnion<readonly [
  typeof PluginProjectedSubjectKindEntryV1Schema,
  typeof PluginProjectedSystemToolEntryV1Schema,
  typeof PluginProjectedHealthCheckKindEntryV1Schema,
  typeof PluginProjectedStoreKindEntryV1Schema,
  typeof PluginProjectedMachineRecipeEntryV1Schema,
  typeof PluginProjectedMachineSetupPresetEntryV1Schema,
  typeof PluginProjectedNotificationCategoryEntryV1Schema,
  typeof PluginProjectedWorkItemsEntryV1Schema,
  typeof PluginProjectedMachineProvisionerEntryV1Schema,
  typeof PluginProjectedAccessProviderEntryV1Schema,
  typeof PluginProjectedDragSourceEntryV1Schema,
  typeof PluginProjectedDropTargetEntryV1Schema,
  typeof PluginProjectedInputTypeEntryV1Schema,
  typeof PluginProjectedAtmospherePictureEntryV1Schema,
  typeof PluginProjectedSoundEntryV1Schema,
  typeof PluginProjectedThemeEntryV1Schema,
  typeof PluginProjectedRegistrySourceEntryV1Schema,
  typeof PluginProjectedLanguageServerEntryV1Schema,
  typeof PluginProjectedSkillEntryV1Schema,
  typeof PluginProjectedBotTemplateEntryV1Schema,
  typeof PluginProjectedProviderEntryV2Schema,
  typeof PluginProjectedDefinitionEntryV2Schema,
  typeof PluginProjectedWorkflowEntryV1Schema,
  typeof PluginProjectedVoiceProviderEntryV2Schema,
  typeof PluginProjectedComposerAttachmentEntryV1Schema,
  typeof PluginProjectedComposerControlEntryV1Schema,
  typeof PluginProjectedComposerRegionEntryV1Schema,
  typeof ConnectedAccountUiProjectionEntryV1Schema,
  typeof PluginProjectedScmHostingProviderEntryV2Schema,
  typeof PluginProjectedScmBackendEntryV2Schema,
  typeof PluginProjectedManagedDependencyEntryV2Schema,
  typeof PluginProjectedMcpEntryV2Schema,
  typeof PluginProjectedAccountCollectionEntryV1Schema,
  typeof PluginProjectedBrowserEntryV2Schema,
  typeof PluginProjectedUiEntryV2Schema,
]> = lazyZodSchema(() => z.union([
  PluginProjectedSubjectKindEntryV1Schema,
  PluginProjectedSystemToolEntryV1Schema,
  PluginProjectedHealthCheckKindEntryV1Schema,
  PluginProjectedStoreKindEntryV1Schema,
  PluginProjectedMachineRecipeEntryV1Schema,
  PluginProjectedMachineSetupPresetEntryV1Schema,
  PluginProjectedNotificationCategoryEntryV1Schema,
  PluginProjectedWorkItemsEntryV1Schema,
  PluginProjectedMachineProvisionerEntryV1Schema,
  PluginProjectedAccessProviderEntryV1Schema,
  PluginProjectedDragSourceEntryV1Schema,
  PluginProjectedDropTargetEntryV1Schema,
  PluginProjectedInputTypeEntryV1Schema,
  PluginProjectedAtmospherePictureEntryV1Schema,
  PluginProjectedSoundEntryV1Schema,
  PluginProjectedThemeEntryV1Schema,
  PluginProjectedRegistrySourceEntryV1Schema,
  PluginProjectedLanguageServerEntryV1Schema,
  PluginProjectedSkillEntryV1Schema,
  PluginProjectedBotTemplateEntryV1Schema,
  PluginProjectedProviderEntryV2Schema,
  PluginProjectedDefinitionEntryV2Schema,
  PluginProjectedWorkflowEntryV1Schema,
  PluginProjectedVoiceProviderEntryV2Schema,
  PluginProjectedComposerAttachmentEntryV1Schema,
  PluginProjectedComposerControlEntryV1Schema,
  PluginProjectedComposerRegionEntryV1Schema,
  ConnectedAccountUiProjectionEntryV1Schema,
  PluginProjectedScmHostingProviderEntryV2Schema,
  PluginProjectedScmBackendEntryV2Schema,
  PluginProjectedManagedDependencyEntryV2Schema,
  PluginProjectedMcpEntryV2Schema,
  PluginProjectedAccountCollectionEntryV1Schema,
  PluginProjectedBrowserEntryV2Schema,
  PluginProjectedUiEntryV2Schema,
]));
export type PluginProjectedFamilyEntryV2 = z.infer<typeof PluginProjectedFamilyEntryV2Schema>;

function projectedFamilySchema<
  const Family extends string,
  EntrySchema extends z.ZodMiniType,
>(
  family: Family,
  entrySchema: EntrySchema,
) {
  return z.strictObject({
    family: z.literal(family),
    entriesById: z._default(z.record(z.string(), entrySchema), {}),
  });
}

const PluginProjectedSystemToolsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('systemTools', PluginProjectedSystemToolEntryV1Schema));
const PluginProjectedProvidersFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('providers', PluginProjectedProviderEntryV2Schema));
const PluginProjectedConnectedAccountsFamilyV2Schema: ReturnType<typeof projectedFamilySchema<"connectedAccounts", typeof ConnectedAccountUiProjectionEntryV1Schema>> = lazyZodSchema(() => projectedFamilySchema('connectedAccounts', ConnectedAccountUiProjectionEntryV1Schema));
const PluginProjectedScmHostingProvidersFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('scmHostingProviders', PluginProjectedScmHostingProviderEntryV2Schema));
const PluginProjectedScmBackendsFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('scmBackends', PluginProjectedScmBackendEntryV2Schema));
const PluginProjectedManagedDependenciesFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('managedDependencies', PluginProjectedManagedDependencyEntryV2Schema));
const PluginProjectedMcpFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('mcp', PluginProjectedMcpEntryV2Schema));
const PluginProjectedAccountCollectionsFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('accountCollections', PluginProjectedAccountCollectionEntryV1Schema));
const PluginProjectedUiFamilyV2Schema: ReturnType<typeof projectedFamilySchema<"pluginUi", typeof PluginProjectedUiEntryV2Schema>> = lazyZodSchema(() => projectedFamilySchema('pluginUi', PluginProjectedUiEntryV2Schema));
const PluginProjectedBrowserFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('pluginBrowser', PluginProjectedBrowserEntryV2Schema));
const PluginProjectedRolesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('roles', PluginProjectedDefinitionEntryV2Schema));
const PluginProjectedWorkflowsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('workflows', PluginProjectedWorkflowEntryV1Schema));
const PluginProjectedInputTypesFamilyV1Schema: ReturnType<typeof projectedFamilySchema<"inputTypes", typeof PluginProjectedInputTypeEntryV1Schema>> = lazyZodSchema(() => projectedFamilySchema('inputTypes', PluginProjectedInputTypeEntryV1Schema));
const PluginProjectedAtmospherePicturesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('atmospherePictures', PluginProjectedAtmospherePictureEntryV1Schema));
const PluginProjectedSoundsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('sounds', PluginProjectedSoundEntryV1Schema));
const PluginProjectedThemesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('themes', PluginProjectedThemeEntryV1Schema));
const PluginProjectedRegistrySourcesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('registrySources', PluginProjectedRegistrySourceEntryV1Schema));
const PluginProjectedBackupDestinationsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('backupDestinations', PluginProjectedBackupDestinationEntryV1Schema));
const PluginProjectedDeploymentTargetsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('deploymentTargets', PluginProjectedDeploymentTargetEntryV1Schema));
const PluginProjectedSubjectKindsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('subjectKinds', PluginProjectedSubjectKindEntryV1Schema));
const PluginProjectedHealthCheckKindsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('healthCheckKinds', PluginProjectedHealthCheckKindEntryV1Schema));
const PluginProjectedStoreKindsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('storeKinds', PluginProjectedStoreKindEntryV1Schema));
const PluginProjectedMachineRecipesFamilyV1Schema: ReturnType<typeof projectedFamilySchema<"machineRecipes", typeof PluginProjectedMachineRecipeEntryV1Schema>> = lazyZodSchema(() => projectedFamilySchema('machineRecipes', PluginProjectedMachineRecipeEntryV1Schema));
const PluginProjectedMachineSetupPresetsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('machineSetupPresets', PluginProjectedMachineSetupPresetEntryV1Schema));
const PluginProjectedLanguageServersFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('languageServers', PluginProjectedLanguageServerEntryV1Schema));
const PluginProjectedSkillsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('skills', PluginProjectedSkillEntryV1Schema));
const PluginProjectedBotTemplatesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('botTemplates', PluginProjectedBotTemplateEntryV1Schema));
const PluginProjectedCrewsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('crews', PluginProjectedCrewEntryV1Schema));
const PluginProjectedMachineProvisionersFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('machineProvisioners', PluginProjectedMachineProvisionerEntryV1Schema));
const PluginProjectedAccessProvidersFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('accessProviders', PluginProjectedAccessProviderEntryV1Schema));
const PluginProjectedDragSourcesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('dragSources', PluginProjectedDragSourceEntryV1Schema));
const PluginProjectedWorkItemsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('workItems', PluginProjectedWorkItemsEntryV1Schema));
const PluginProjectedNotificationCategoriesFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('notificationCategories', PluginProjectedNotificationCategoryEntryV1Schema));
const PluginProjectedDropTargetsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('dropTargets', PluginProjectedDropTargetEntryV1Schema));
const PluginProjectedVoiceProvidersFamilyV2Schema = lazyZodSchema(() => projectedFamilySchema('voiceProviders', PluginProjectedVoiceProviderEntryV2Schema));
const PluginProjectedComposerAttachmentsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('composerAttachments', PluginProjectedComposerAttachmentEntryV1Schema));
const PluginProjectedComposerControlsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('composerControls', PluginProjectedComposerControlEntryV1Schema));
const PluginProjectedComposerRegionsFamilyV1Schema = lazyZodSchema(() => projectedFamilySchema('composerRegions', PluginProjectedComposerRegionEntryV1Schema));

type PluginProjectedFamiliesByIdV2Shape = {
  systemTools: z.ZodMiniOptional<typeof PluginProjectedSystemToolsFamilyV1Schema>;
  machineRecipes: z.ZodMiniOptional<typeof PluginProjectedMachineRecipesFamilyV1Schema>;
  machineSetupPresets: z.ZodMiniOptional<typeof PluginProjectedMachineSetupPresetsFamilyV1Schema>;
  notificationCategories: z.ZodMiniOptional<typeof PluginProjectedNotificationCategoriesFamilyV1Schema>;
  providers: z.ZodMiniOptional<typeof PluginProjectedProvidersFamilyV2Schema>;
  connectedAccounts: z.ZodMiniOptional<typeof PluginProjectedConnectedAccountsFamilyV2Schema>;
  scmHostingProviders: z.ZodMiniOptional<typeof PluginProjectedScmHostingProvidersFamilyV2Schema>;
  scmBackends: z.ZodMiniOptional<typeof PluginProjectedScmBackendsFamilyV2Schema>;
  managedDependencies: z.ZodMiniOptional<typeof PluginProjectedManagedDependenciesFamilyV2Schema>;
  mcp: z.ZodMiniOptional<typeof PluginProjectedMcpFamilyV2Schema>;
  accountCollections: z.ZodMiniOptional<typeof PluginProjectedAccountCollectionsFamilyV2Schema>;
  pluginUi: z.ZodMiniOptional<typeof PluginProjectedUiFamilyV2Schema>;
  pluginBrowser: z.ZodMiniOptional<typeof PluginProjectedBrowserFamilyV2Schema>;
  roles: z.ZodMiniOptional<typeof PluginProjectedRolesFamilyV1Schema>;
  workflows: z.ZodMiniOptional<typeof PluginProjectedWorkflowsFamilyV1Schema>;
  inputTypes: z.ZodMiniOptional<typeof PluginProjectedInputTypesFamilyV1Schema>;
  atmospherePictures: z.ZodMiniOptional<typeof PluginProjectedAtmospherePicturesFamilyV1Schema>;
  sounds: z.ZodMiniOptional<typeof PluginProjectedSoundsFamilyV1Schema>;
  themes: z.ZodMiniOptional<typeof PluginProjectedThemesFamilyV1Schema>;
  registrySources: z.ZodMiniOptional<typeof PluginProjectedRegistrySourcesFamilyV1Schema>;
  backupDestinations: z.ZodMiniOptional<typeof PluginProjectedBackupDestinationsFamilyV1Schema>;
  deploymentTargets: z.ZodMiniOptional<typeof PluginProjectedDeploymentTargetsFamilyV1Schema>;
  subjectKinds: z.ZodMiniOptional<typeof PluginProjectedSubjectKindsFamilyV1Schema>;
  healthCheckKinds: z.ZodMiniOptional<typeof PluginProjectedHealthCheckKindsFamilyV1Schema>;
  storeKinds: z.ZodMiniOptional<typeof PluginProjectedStoreKindsFamilyV1Schema>;
  languageServers: z.ZodMiniOptional<typeof PluginProjectedLanguageServersFamilyV1Schema>;
  skills: z.ZodMiniOptional<typeof PluginProjectedSkillsFamilyV1Schema>;
  botTemplates: z.ZodMiniOptional<typeof PluginProjectedBotTemplatesFamilyV1Schema>;
  crews: z.ZodMiniOptional<typeof PluginProjectedCrewsFamilyV1Schema>;
  machineProvisioners: z.ZodMiniOptional<typeof PluginProjectedMachineProvisionersFamilyV1Schema>;
  accessProviders: z.ZodMiniOptional<typeof PluginProjectedAccessProvidersFamilyV1Schema>;
  dragSources: z.ZodMiniOptional<typeof PluginProjectedDragSourcesFamilyV1Schema>;
  workItems: z.ZodMiniOptional<typeof PluginProjectedWorkItemsFamilyV1Schema>;
  dropTargets: z.ZodMiniOptional<typeof PluginProjectedDropTargetsFamilyV1Schema>;
  voiceProviders: z.ZodMiniOptional<typeof PluginProjectedVoiceProvidersFamilyV2Schema>;
  composerAttachments: z.ZodMiniOptional<typeof PluginProjectedComposerAttachmentsFamilyV1Schema>;
  composerControls: z.ZodMiniOptional<typeof PluginProjectedComposerControlsFamilyV1Schema>;
  composerRegions: z.ZodMiniOptional<typeof PluginProjectedComposerRegionsFamilyV1Schema>;
};

const PluginProjectedFamiliesByIdV2Schema: z.ZodMiniDefault<
  z.ZodMiniObject<PluginProjectedFamiliesByIdV2Shape, z.core.$strict>
> = lazyZodSchema(() => z._default(z.strictObject({
  systemTools: z.optional(PluginProjectedSystemToolsFamilyV1Schema),
  machineRecipes: z.optional(PluginProjectedMachineRecipesFamilyV1Schema),
  machineSetupPresets: z.optional(PluginProjectedMachineSetupPresetsFamilyV1Schema),
  notificationCategories: z.optional(PluginProjectedNotificationCategoriesFamilyV1Schema),
  providers: z.optional(PluginProjectedProvidersFamilyV2Schema),
  connectedAccounts: z.optional(PluginProjectedConnectedAccountsFamilyV2Schema),
  scmHostingProviders: z.optional(PluginProjectedScmHostingProvidersFamilyV2Schema),
  scmBackends: z.optional(PluginProjectedScmBackendsFamilyV2Schema),
  managedDependencies: z.optional(PluginProjectedManagedDependenciesFamilyV2Schema),
  mcp: z.optional(PluginProjectedMcpFamilyV2Schema),
  accountCollections: z.optional(PluginProjectedAccountCollectionsFamilyV2Schema),
  pluginUi: z.optional(PluginProjectedUiFamilyV2Schema),
  pluginBrowser: z.optional(PluginProjectedBrowserFamilyV2Schema),
  roles: z.optional(PluginProjectedRolesFamilyV1Schema),
  workflows: z.optional(PluginProjectedWorkflowsFamilyV1Schema),
  inputTypes: z.optional(PluginProjectedInputTypesFamilyV1Schema),
  atmospherePictures: z.optional(PluginProjectedAtmospherePicturesFamilyV1Schema),
  sounds: z.optional(PluginProjectedSoundsFamilyV1Schema),
  themes: z.optional(PluginProjectedThemesFamilyV1Schema),
  registrySources: z.optional(PluginProjectedRegistrySourcesFamilyV1Schema),
  backupDestinations: z.optional(PluginProjectedBackupDestinationsFamilyV1Schema),
  deploymentTargets: z.optional(PluginProjectedDeploymentTargetsFamilyV1Schema),
  subjectKinds: z.optional(PluginProjectedSubjectKindsFamilyV1Schema),
  healthCheckKinds: z.optional(PluginProjectedHealthCheckKindsFamilyV1Schema),
  storeKinds: z.optional(PluginProjectedStoreKindsFamilyV1Schema),
  languageServers: z.optional(PluginProjectedLanguageServersFamilyV1Schema),
  skills: z.optional(PluginProjectedSkillsFamilyV1Schema),
  botTemplates: z.optional(PluginProjectedBotTemplatesFamilyV1Schema),
  crews: z.optional(PluginProjectedCrewsFamilyV1Schema),
  machineProvisioners: z.optional(PluginProjectedMachineProvisionersFamilyV1Schema),
  accessProviders: z.optional(PluginProjectedAccessProvidersFamilyV1Schema),
  dragSources: z.optional(PluginProjectedDragSourcesFamilyV1Schema),
  workItems: z.optional(PluginProjectedWorkItemsFamilyV1Schema),
  dropTargets: z.optional(PluginProjectedDropTargetsFamilyV1Schema),
  voiceProviders: z.optional(PluginProjectedVoiceProvidersFamilyV2Schema),
  composerAttachments: z.optional(PluginProjectedComposerAttachmentsFamilyV1Schema),
  composerControls: z.optional(PluginProjectedComposerControlsFamilyV1Schema),
  composerRegions: z.optional(PluginProjectedComposerRegionsFamilyV1Schema),
}), {}));
assertPluginProjectionFamilyIdsV2(Object.keys(PluginProjectedFamiliesByIdV2Schema._zod.def.innerType.shape));

export const PluginProjectedFamilyV2Schema: z.ZodMiniUnion<readonly [
  typeof PluginProjectedSystemToolsFamilyV1Schema,
  typeof PluginProjectedMachineRecipesFamilyV1Schema,
  typeof PluginProjectedMachineSetupPresetsFamilyV1Schema,
  typeof PluginProjectedNotificationCategoriesFamilyV1Schema,
  typeof PluginProjectedWorkItemsFamilyV1Schema,
  typeof PluginProjectedProvidersFamilyV2Schema,
  typeof PluginProjectedConnectedAccountsFamilyV2Schema,
  typeof PluginProjectedScmHostingProvidersFamilyV2Schema,
  typeof PluginProjectedScmBackendsFamilyV2Schema,
  typeof PluginProjectedManagedDependenciesFamilyV2Schema,
  typeof PluginProjectedMcpFamilyV2Schema,
  typeof PluginProjectedAccountCollectionsFamilyV2Schema,
  typeof PluginProjectedUiFamilyV2Schema,
  typeof PluginProjectedBrowserFamilyV2Schema,
  typeof PluginProjectedRolesFamilyV1Schema,
  typeof PluginProjectedWorkflowsFamilyV1Schema,
  typeof PluginProjectedInputTypesFamilyV1Schema,
  typeof PluginProjectedAtmospherePicturesFamilyV1Schema,
  typeof PluginProjectedSoundsFamilyV1Schema,
  typeof PluginProjectedThemesFamilyV1Schema,
  typeof PluginProjectedRegistrySourcesFamilyV1Schema,
  typeof PluginProjectedBackupDestinationsFamilyV1Schema,
  typeof PluginProjectedDeploymentTargetsFamilyV1Schema,
  typeof PluginProjectedSubjectKindsFamilyV1Schema,
  typeof PluginProjectedHealthCheckKindsFamilyV1Schema,
  typeof PluginProjectedStoreKindsFamilyV1Schema,
  typeof PluginProjectedLanguageServersFamilyV1Schema,
  typeof PluginProjectedSkillsFamilyV1Schema,
  typeof PluginProjectedBotTemplatesFamilyV1Schema,
  typeof PluginProjectedCrewsFamilyV1Schema,
  typeof PluginProjectedMachineProvisionersFamilyV1Schema,
  typeof PluginProjectedAccessProvidersFamilyV1Schema,
  typeof PluginProjectedDragSourcesFamilyV1Schema,
  typeof PluginProjectedDropTargetsFamilyV1Schema,
  typeof PluginProjectedVoiceProvidersFamilyV2Schema,
  typeof PluginProjectedComposerAttachmentsFamilyV1Schema,
  typeof PluginProjectedComposerControlsFamilyV1Schema,
  typeof PluginProjectedComposerRegionsFamilyV1Schema,
]> = lazyZodSchema(() => z.union([
  PluginProjectedSystemToolsFamilyV1Schema,
  PluginProjectedMachineRecipesFamilyV1Schema,
  PluginProjectedMachineSetupPresetsFamilyV1Schema,
  PluginProjectedNotificationCategoriesFamilyV1Schema,
  PluginProjectedWorkItemsFamilyV1Schema,
  PluginProjectedProvidersFamilyV2Schema,
  PluginProjectedConnectedAccountsFamilyV2Schema,
  PluginProjectedScmHostingProvidersFamilyV2Schema,
  PluginProjectedScmBackendsFamilyV2Schema,
  PluginProjectedManagedDependenciesFamilyV2Schema,
  PluginProjectedMcpFamilyV2Schema,
  PluginProjectedAccountCollectionsFamilyV2Schema,
  PluginProjectedUiFamilyV2Schema,
  PluginProjectedBrowserFamilyV2Schema,
  PluginProjectedRolesFamilyV1Schema,
  PluginProjectedWorkflowsFamilyV1Schema,
  PluginProjectedInputTypesFamilyV1Schema,
  PluginProjectedAtmospherePicturesFamilyV1Schema,
  PluginProjectedSoundsFamilyV1Schema,
  PluginProjectedThemesFamilyV1Schema,
  PluginProjectedRegistrySourcesFamilyV1Schema,
  PluginProjectedBackupDestinationsFamilyV1Schema,
  PluginProjectedDeploymentTargetsFamilyV1Schema,
  PluginProjectedSubjectKindsFamilyV1Schema,
  PluginProjectedHealthCheckKindsFamilyV1Schema,
  PluginProjectedStoreKindsFamilyV1Schema,
  PluginProjectedLanguageServersFamilyV1Schema,
  PluginProjectedSkillsFamilyV1Schema,
  PluginProjectedBotTemplatesFamilyV1Schema,
  PluginProjectedCrewsFamilyV1Schema,
  PluginProjectedMachineProvisionersFamilyV1Schema,
  PluginProjectedAccessProvidersFamilyV1Schema,
  PluginProjectedDragSourcesFamilyV1Schema,
  PluginProjectedDropTargetsFamilyV1Schema,
  PluginProjectedVoiceProvidersFamilyV2Schema,
  PluginProjectedComposerAttachmentsFamilyV1Schema,
  PluginProjectedComposerControlsFamilyV1Schema,
  PluginProjectedComposerRegionsFamilyV1Schema,
]));
export type PluginProjectedFamilyV2 = z.infer<typeof PluginProjectedFamilyV2Schema>;

export const PluginProjectionV2Schema: z.ZodMiniObject<{
  v: z.ZodMiniLiteral<2>;
  generation: z.ZodMiniNumber<number>;
  installedPackagesById: z.ZodMiniDefault<z.ZodMiniRecord<z.ZodMiniString<string>, typeof PluginProjectionInstalledPackageV2Schema>>;
  agentsById: z.ZodMiniDefault<z.ZodMiniRecord<z.ZodMiniString<string>, typeof PluginProjectedAgentV2Schema>>;
  actionsById: z.ZodMiniDefault<z.ZodMiniRecord<z.ZodMiniString<string>, typeof PluginProjectedActionV2Schema>>;
  resourcesById: z.ZodMiniDefault<z.ZodMiniRecord<z.ZodMiniString<string>, typeof PluginProjectedResourceV2Schema>>;
  settingsById: z.ZodMiniDefault<z.ZodMiniRecord<z.ZodMiniString<string>, typeof PluginProjectedSettingsV2Schema>>;
  familiesById: typeof PluginProjectedFamiliesByIdV2Schema;
  contributionIntrospection: z.ZodMiniOptional<typeof PluginContributionIntrospectionProjectionV1Schema>;
  diagnostics: z.ZodMiniDefault<z.ZodMiniArray<typeof PluginDiagnosticRecordV1Schema>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  generation: z.number().check(z.int(), z.nonnegative()),
  installedPackagesById: z._default(z.record(z.string(), PluginProjectionInstalledPackageV2Schema), {}),
  agentsById: z._default(z.record(z.string(), PluginProjectedAgentV2Schema), {}),
  actionsById: z._default(z.record(z.string(), PluginProjectedActionV2Schema), {}),
  resourcesById: z._default(z.record(z.string(), PluginProjectedResourceV2Schema), {}),
  settingsById: z._default(z.record(z.string(), PluginProjectedSettingsV2Schema), {}),
  familiesById: PluginProjectedFamiliesByIdV2Schema,
  /**
   * Lifecycle rows for the families a client reads here (composer references)
   * only. The complete per-contribution table is the CLI inspector's.
   */
  contributionIntrospection: zMini.optional(PluginContributionIntrospectionProjectionV1Schema),
  diagnostics: z._default(z.array(PluginDiagnosticRecordV1Schema), []),
}));
export type PluginProjectionV2 = z.infer<typeof PluginProjectionV2Schema>;

/**
 * Refuse invalid optional family entries, as the daemon family publisher does,
 * without withdrawing unrelated contributions. Envelope and execution facts
 * remain closed. Diagnostics describe the producing daemon's rejected entry;
 * no field is coerced and an omitted entry grants no execution authority.
 */
const admittedFrozenPluginProjectionV2Cache = new WeakMap<
  object,
  ReturnType<typeof PluginProjectionV2Schema.safeParse>
>();

function isImmutableProjectionEnvelope(projection: Record<string, unknown> | null): projection is Record<string, unknown> {
  return projection !== null
    && Object.isFrozen(projection)
    && (projection.agentsById === undefined || Object.isFrozen(projection.agentsById))
    && (projection.actionsById === undefined || Object.isFrozen(projection.actionsById))
    && (projection.familiesById === undefined || Object.isFrozen(projection.familiesById))
    && (projection.installedPackagesById === undefined || Object.isFrozen(projection.installedPackagesById))
    && (projection.resourcesById === undefined || Object.isFrozen(projection.resourcesById))
    && (projection.settingsById === undefined || Object.isFrozen(projection.settingsById))
    && (projection.diagnostics === undefined || Object.isFrozen(projection.diagnostics));
}

function admitPluginProjectionV2(raw: unknown): ReturnType<typeof PluginProjectionV2Schema.safeParse> {
  const record = (value: unknown): Record<string, unknown> | null => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : null
  );
  let projection = record(raw);
  const immutable = isImmutableProjectionEnvelope(projection);
  if (projection && immutable) {
    const cached = admittedFrozenPluginProjectionV2Cache.get(projection);
    if (cached) return cached;
  }
  let families = record(projection?.familiesById);
  // Older daemons can include Voice packs in general describe. Pack inventory
  // has its own read now, so discard that predecessor family at this boundary.
  if (projection && families && Object.hasOwn(families, 'voiceModelPacks')) {
    const { voiceModelPacks: _legacyModelPacks, ...current } = families;
    families = current;
    projection = { ...projection, familiesById: families };
  }
  const parsed = PluginProjectionV2Schema.safeParse(projection ?? raw);
  if (parsed.success) {
    if (immutable && raw !== null && typeof raw === 'object') admittedFrozenPluginProjectionV2Cache.set(raw, parsed);
    return parsed;
  }
  const packages = record(projection?.installedPackagesById);
  if (!projection || !families || !packages) return parsed;
  const failures = new Map<string, Map<string, string[][]>>();
  for (const issue of parsed.error.issues) {
    const [root, family, entriesKey, entryId, ...path] = issue.path;
    // A malformed family envelope, package/custody row, or top-level authority
    // cannot be interpreted as an isolated optional contribution failure.
    if (root !== 'familiesById' || typeof family !== 'string'
      || entriesKey !== 'entriesById' || typeof entryId !== 'string') return parsed;
    const entries = failures.get(family) ?? new Map<string, string[][]>();
    const paths = entries.get(entryId) ?? [];
    paths.push(path.map(String));
    entries.set(entryId, paths);
    failures.set(family, entries);
  }
  const admittedFamilies = { ...families };
  const diagnostics: PluginProjectionV2['diagnostics'] = [];
  for (const [family, failuresById] of failures) {
    const familyRecord = record(admittedFamilies[family]);
    const entries = record(familyRecord?.entriesById);
    if (!familyRecord || !entries) return parsed;
    const admittedEntries = { ...entries };
    for (const [entryId, paths] of failuresById) {
      const entry = record(entries[entryId]);
      const plugin = typeof entry?.pluginId === 'string' ? record(packages[entry.pluginId]) : null;
      const source = record(plugin?.source);
      if (!entry || !plugin || typeof source?.kind !== 'string') return parsed;
      const diagnostic = PluginDiagnosticRecordV1Schema.safeParse({
        version: 1,
        id: `projection:${projection.generation}:${family}:${entryId}`,
        plugin: { id: plugin.id, version: plugin.version ?? 'unknown',
          source: mapPluginSourceToDiagnosticSource({ kind: source.kind }) },
        data: { code: 'plugin_compatibility_projection_invalid', severity: 'error',
          message: `Invalid contribution projection omitted: ${entryId}`, details: { family, entryId, paths } },
        stage: 'normalization', host: 'daemon', platform: 'unknown',
        ...(typeof entry.occurrenceId === 'string' ? { occurrenceId: entry.occurrenceId } : {}),
        occurredAtMs: Date.now(), resolution: { state: 'current' },
      });
      if (!diagnostic.success) return parsed;
      diagnostics.push(diagnostic.data);
      delete admittedEntries[entryId];
    }
    admittedFamilies[family] = { ...familyRecord, entriesById: admittedEntries };
  }
  return PluginProjectionV2Schema.safeParse({ ...projection, familiesById: admittedFamilies,
    diagnostics: [...(Array.isArray(projection.diagnostics) ? projection.diagnostics : []), ...diagnostics] });
}

const PluginProjectionV2ReadSchema: z.ZodMiniType<PluginProjectionV2> = lazyZodSchema(() => z.pipe(z.unknown(), z.transform((value, context) => {
  const parsed = admitPluginProjectionV2(value);
  if (parsed.success) return parsed.data;
  parsed.error.issues.forEach((issue) => void context.issues.push({
    ...issue, path: [...issue.path], input: context.value,
  } as z.core.$ZodRawIssue));
  return z.NEVER;
})));

/**
 * The machine-wide describe response. Declared after the projection schemas it
 * carries so the parsed projection is exactly `PluginProjectionV2`.
 */
/** Published target identity only; never a native support or installed-state observation. */
export const MachineRecipeReadTargetV1Schema = lazyZodSchema(() => z.pick(MachinePublishedMetadataV1Schema, { platform: true, arch: true }));
export type MachineRecipeReadTargetV1 = z.infer<typeof MachineRecipeReadTargetV1Schema>;

export const DaemonContributionRegistryProjectionDescribeResponseSchema: z.ZodMiniObject<{
  protocolVersion: z.ZodMiniLiteral<1>;
  projectionDigest: z.ZodMiniOptional<z.ZodMiniString>;
  projection: typeof PluginProjectionV2ReadSchema;
  composerSurfaceCatalog: z.ZodMiniOptional<z.ZodMiniArray<typeof DaemonPluginUiComposerSurfaceCatalogEntryV1Schema>>;
  automationEligibleEvents: z.ZodMiniOptional<typeof DaemonContributionRegistryProjectionAutomationEligibleEventsV1Schema>;
  pluginSkills: z.ZodMiniOptional<typeof PluginSkillLibraryContentV1Schema>;
  machineRecipeTarget: z.ZodMiniOptional<typeof MachineRecipeReadTargetV1Schema>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  protocolVersion: z.literal(1),
  /** Digest of the complete full response, excluding this field; absent on older daemons. */
  projectionDigest: z.optional(z.string()),
  projection: PluginProjectionV2ReadSchema,
  /**
   * Daemon-selected static Composer renderer facts. The UI joins each row to
   * its current live Composer/input/instance facts before producing a mount.
   */
  composerSurfaceCatalog: z.optional(z.array(DaemonPluginUiComposerSurfaceCatalogEntryV1Schema)),
  /** Current cold Event-automation composer facts, independent of mounted targets. */
  automationEligibleEvents: z.optional(DaemonContributionRegistryProjectionAutomationEligibleEventsV1Schema),
  /** Addressed read-only content; executable placement and installation remain unchanged. */
  pluginSkills: z.optional(PluginSkillLibraryContentV1Schema),
  machineRecipeTarget: z.optional(MachineRecipeReadTargetV1Schema),
}));
export type DaemonContributionRegistryProjectionDescribeResponse = z.infer<
  typeof DaemonContributionRegistryProjectionDescribeResponseSchema
>;

/** Returned only for an explicitly supplied matching full-discovery witness. */
export const DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema = lazyZodSchema(() => z.strictObject({
  protocolVersion: z.literal(1),
  unchanged: z.literal(true),
  projectionDigest: z.string(),
}));
export const DaemonContributionRegistryProjectionDescribeUnchangedResponseAnswerSchema: typeof DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema =
  createAnswerReadSchema(DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema);
export type DaemonContributionRegistryProjectionDescribeUnchangedResponse = z.infer<
  typeof DaemonContributionRegistryProjectionDescribeUnchangedResponseSchema
>;

export type DaemonContributionRegistryProjection = PluginProjectionV2;
export { DaemonContributionRegistryProjectionSectionsResponseSchema,
  DAEMON_PROJECTION_SECTION_FRAME_BYTES, DAEMON_PROJECTION_SECTION_STALE_CODE, DaemonProjectionDeferredSectionsResponseSchema,
  DaemonProjectionSectionBodyResponseSchema, buildDeferredDaemonProjectionSections, demandedDaemonProjectionSections, daemonProjectionSectionsCover, readDaemonProjectionSectionIndexDigest,
  DAEMON_PROJECTION_LIST_EXTENSIONS, DAEMON_PROJECTION_SESSION_ACTIONS, DAEMON_PROJECTION_SESSION_PLUGIN_UI, DAEMON_PROJECTION_SESSION_INBOX_RESOURCES,
  DAEMON_PROJECTION_PLUGIN_SELECTABLE_SECTIONS, DAEMON_PROJECTION_SESSION_PLUGINS, daemonProjectionPluginSectionId,
  readDaemonProjectionSectionPlugins, readDaemonProjectionSectionDemand, readDaemonProjectionSectionPartPlugin,
  groupDaemonProjectionSectionDemand, isDaemonProjectionSectionPartDemanded,
  type DaemonProjectionDeferredSectionsResponse,
  computeDaemonProjectionSectionDigest, computeDaemonProjectionSectionDigestAsync, reassembleDaemonProjectionSections,
  applyDaemonProjectionSectionBindings,
  type DaemonProjectionSectionSha256, type DaemonProjectionSectionSha256Async,
  type DaemonContributionRegistryProjectionSectionsResponse,
} from './contributionRegistryProjectionSections.js';
import type { PluginUnavailableSourceDiagnostic } from '../plugins/manifest/ingest.js';
