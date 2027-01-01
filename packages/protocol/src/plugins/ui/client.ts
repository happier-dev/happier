export * from './actionFailurePresentation.js';
export {
    PluginUiExpressionPickV1Schema,
    PluginUiOpenExpressionPickerRequestV1Schema,
    PluginUiOpenPageMachinePickerRequestV1Schema,
    PluginUiPageBackRequestV1Schema,
    PluginUiProposeAnswerRequestV1Schema,
    PluginUiQuickReactionsRequestV1Schema,
    PluginUiQuickReactionsResultV1Schema,
    type PluginUiQuickReactionsRequestV1,
    type PluginUiQuickReactionsResultV1,
    PluginUiSuggestExpressionsRequestV1Schema,
    PluginUiSuggestExpressionsResultV1Schema,
    PluginUiResolveExpressionRequestV1Schema,
    PluginUiResolveExpressionResultV1Schema,
    type PluginUiExpressionPickV1,
    type PluginUiOpenExpressionPickerRequestV1,
    type PluginUiOpenPageMachinePickerRequestV1,
    type PluginUiPageBackRequestV1,
    type PluginUiProposeAnswerRequestV1,
    type PluginUiSuggestExpressionsRequestV1,
    type PluginUiSuggestExpressionsResultV1,
    type PluginUiResolveExpressionRequestV1,
    type PluginUiResolveExpressionResultV1,
} from './hostApiRequests.js';
export {
  PLUGIN_UI_HOST_API_BASE_VERSION_V1,
  PLUGIN_UI_HOST_API_VERSIONS_V1,
  isPluginUiHostMethodSupportedInVersionV1,
  PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
  PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
  PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1,
  PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1,
  PLUGIN_UI_HOST_API_VERSION_V1,
  PLUGIN_UI_HOST_METHODS_V1,
  PLUGIN_UI_INSTALLED_HOST_METHODS_V1,
  PLUGIN_UI_HOST_SUBSCRIPTION_METHODS_V1,
  PLUGIN_UI_HOST_TRANSPORT_OPERATIONS_V1,
  PluginUiHostApiRequestMethodV1Schema,
  PluginUiHostMethodV1Schema,
  PluginUiHostSubscriptionMethodV1Schema,
  type PluginUiHostMethodV1,
  type PluginUiHostApiRequestMethodV1,
  type PluginUiHostSubscriptionMethodV1,
  type PluginUiHostTransportOperationV1,
} from './hostApiDefinition.js';
export { isPluginUiHostApiNegotiatedVersionV1, resolvePluginUiHostApiVersionV1 } from './hostApiVersion.js';
export { projectPluginUiRenderContextForHostApiVersionV1 } from './hostApiPresentation.js';
export { PluginUiSetPageNavigationRequestV1Schema } from './pageNavigation.js';
export type { PluginUiPageNavigationV1, PluginUiPageNavigationItemV1, PluginUiPageNavigationProjectionV1 } from './pageNavigation.js';
export * from './storedImage.js';
export {
  PluginUiHostedFileHeadPressV1Schema,
  PluginUiSetHeadRequestV1Schema,
  PluginUiSetUnsavedChangesRequestV1Schema,
  type PluginUiHostedFileHeadV1,
  type PluginUiHostedFileHeadPressV1,
} from './hostApiRequests.js';
export { PluginUiOpenSideChatRequestV1Schema, type PluginUiOpenSideChatRequestV1 } from './hostApiRequests.js';
export type { PluginUiOpenSurfaceRequestV1, PluginUiNewSessionActionDefaultV1, PluginUiMountedActionReferenceV1 } from './hostApiRequests.js';
export * from './entityDragDrop.js';
export * from './entityDragDropHost.js';
export * from './actionControl.js';
export {
  PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
  PluginUiHostApiWireEnvelopeV1Schema,
  PluginUiHostApiWireIdentityV1Schema,
  PluginUiPresenceLocationV1Schema,
  PluginUiPresenceSnapshotV1Schema,
  pluginUiHostApiWireIdentitiesEqual,
  type PluginUiHostApiWireEnvelopeV1,
  type PluginUiHostApiWireIdentityV1,
  type PluginUiPresenceLocationV1,
  type PluginUiPresenceSnapshotV1,
} from './hostApiWire.js';
/**
 * The browser-safe client validates arbitrary host-wire values with the same
 * bounded JSON schema used by Protocol's contribution and transport owners.
 */
export { PluginUiJsonValueV1Schema } from '../contributions/ui/json.js';
export type { PluginUiJsonValueV1 } from '../contributions/ui/json.js';
export {
  CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
  CurrentUiCommandDeclarationV1Schema,
  CurrentUiCommandDescriptorV1Schema,
  CurrentUiContextBoundedIncompletenessV1Schema,
  CurrentUiContextEntityV1Schema,
  CurrentUiContextSnapshotV1Schema,
  PluginUiContextEnrichmentV1Schema,
} from './currentUiContext.js';
export type {
  CurrentUiCommandDeclarationV1,
  CurrentUiCommandDescriptorV1,
  CurrentUiContextBoundedIncompletenessV1,
  CurrentUiContextEntityV1,
  CurrentUiContextSnapshotV1,
  PluginUiContextEnrichmentV1,
} from './currentUiContext.js';
export { PluginUiActionAdmissionResultV1Schema } from './hostApiRequests.js';
export { PluginUiDownloadFileRequestV1Schema, type PluginUiDownloadFileRequestV1 } from './hostApiRequests.js';
export { FilesystemDownloadOutputSchema } from '../../actions/filesystemActionFamily.js';
export {
  PluginUiDisposeHostResourceRequestV1Schema,
  PluginUiResourceSubscriptionEventV1Schema,
  PluginUiResourceSubscriptionTargetV1Schema,
  PluginUiHostReadReferenceV1Schema,
  PluginUiReadAuthorityReferenceV1Schema,
  type PluginUiReadAuthorityReferenceV1,
  type PluginUiHostReadReferenceV1,
  type PluginUiDisposeHostResourceRequestV1,
  type PluginUiResourceSubscriptionEventV1,
} from './subscriptions.js';
export {
  PluginUiActionOperationHostReadResultV1Schema,
  PluginUiActionOperationHostReadResultV1ProtocolSchema,
  type PluginUiActionOperationHostReadResultV1,
} from './actionOperationHostRead.js';
/**
 * Composer values are decoded by a mounted guest at the negotiated Host API
 * boundary. They stay on this browser-safe entry for the same reason as
 * openable-content result schemas below: a guest must not import Protocol's
 * root barrel merely to validate host-produced JSON.
 */
export {
  MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1,
  MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1,
} from '../../runtime/input/composerAttachmentV1.js';
export {
  COMPOSER_MEDIA_CONTENT_CAPABILITY_V1,
  ComposerContentDisplayNameV1Schema,
  ComposerContentHandleV1Schema,
  ComposerContentInspectRequestV1Schema,
  ComposerContentInspectWireResultV1Schema,
  ComposerContentMediaKindV1Schema,
  ComposerContentMimeTypeV1Schema,
  ComposerContentPickMediaRequestV1Schema,
  ComposerMediaContentCapabilityV1Schema,
  ComposerSessionMediaContentV1Schema,
  ComposerStagedMediaContentV1Schema,
  MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1,
} from '../../runtime/input/composerContentV1.js';
export type {
  ComposerContentDisplayNameV1,
  ComposerContentHandleV1,
  ComposerContentInspectRequestV1,
  ComposerContentInspectWireResultV1,
  ComposerContentMediaKindV1,
  ComposerContentMimeTypeV1,
  ComposerMediaContentCapabilityV1,
  ComposerContentPickMediaRequestV1,
  ComposerSessionMediaContentV1,
  ComposerStagedMediaContentV1,
} from '../../runtime/input/composerContentV1.js';
/** Composer control-state Resources are decoded by mounted plugin UI. */
export {
  COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1,
  ComposerControlStateContentTypeV1Schema,
  ComposerControlStateV1Schema,
  isComposerControlStateContentTypeV1,
  MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1,
} from './composer.js';
export type {
  ComposerControlStateContentTypeV1,
  ComposerControlStateV1,
} from './composer.js';
/** Transcript activity Resources are browser-decoded host payloads. */
export {
  MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_RESOURCE_V1,
  MAX_PLUGIN_TRANSCRIPT_ACTIVITIES_PER_SESSION_TAIL_V1,
  MAX_PLUGIN_TRANSCRIPT_ACTIVITY_RESOURCE_BYTES_V1,
  PLUGIN_TRANSCRIPT_ACTIVITY_CONTENT_TYPE_V1,
  PluginTranscriptActivityContentTypeV1Schema,
  PluginTranscriptActivityResourceSnapshotV1Schema,
  PluginTranscriptActivitySnapshotV1Schema,
  isPluginTranscriptActivityContentTypeV1,
} from '../contributions/ui/transcriptActivities.js';
export type {
  PluginTranscriptActivityContentTypeV1,
  PluginTranscriptActivityResourceSnapshotV1,
  PluginTranscriptActivitySnapshotV1,
} from '../contributions/ui/transcriptActivities.js';
export {
  ComposerDecorationResultV1Schema,
  ComposerDecorationSetV1Schema,
  ComposerFocusResultV1Schema,
  ComposerInputLockRequestV1Schema,
  ComposerOperationV1Schema,
  ComposerReadResultV1Schema,
  ComposerRefV1Schema,
  ComposerSurfaceInputV1Schema,
  ComposerSnapshotV1Schema,
  ComposerTransactionResultV1Schema,
  ComposerTransactionV1Schema,
} from './composer.js';
export type {
  ComposerDecorationResultV1,
  ComposerDecorationSetV1,
  ComposerFocusResultV1,
  ComposerInputLockRequestV1,
  ComposerOperationV1,
  ComposerReadResultV1,
  ComposerRefV1,
  ComposerSurfaceInputV1,
  ComposerSnapshotV1,
  ComposerTransactionResultV1,
  ComposerTransactionV1,
} from './composer.js';
/**
 * The UI client decodes these host-returned values at runtime. Keep their
 * schemas on this browser-safe Protocol entry rather than making a mounted
 * plugin UI import the root Protocol barrel.
 */
export {
  OpenableContentReadResultV1Schema,
  OpenableContentStatRequestV1Schema,
  OpenableContentStatResultV1Schema,
  type OpenableContentStatRequestV1,
} from '../openableContent.js';
export {
  PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1,
  normalizePluginUiSubPathV1,
  PluginUiAcquireComposerInputLockRequestV1Schema,
  PluginUiActiveComposerResultV1Schema,
  PluginUiApplyComposerRequestV1Schema,
  PluginUiApplyComposerResultV1Schema,
  PluginUiExecuteActionRequestV1Schema,
  PluginUiFocusComposerRequestV1Schema,
  PluginUiFocusComposerResultV1Schema,
  PluginUiInspectComposerContentRequestV1Schema,
  PluginUiInspectComposerContentResultV1Schema,
  PluginUiJsonObjectV1Schema,
  PluginUiOpenNewSessionRequestV1Schema,
  PluginUiOpenAutomationEventRequestV1Schema,
  type PluginUiOpenAutomationEventRequestV1,
  PluginUiPickWorkspaceFileRequestV1Schema,
  PluginUiPickWorkspaceFileResultV1Schema,
  PluginUiOpenConnectedAccountsRequestV1Schema,
  PluginUiOpenConnectedAccountsResultV1Schema,
  PluginUiOpenManagedMachineConfigurationRequestV1Schema,
  type PluginUiOpenManagedMachineConfigurationRequestV1,
  PluginUiOpenDeploymentRequestV1Schema,
  type PluginUiOpenDeploymentRequestV1,
  PluginUiPreparedReviewWorkspaceResultV1Schema,
  PluginUiPickComposerMediaRequestV1Schema,
  PluginUiPickComposerMediaResultV1Schema,
  PluginUiPublishCurrentUiContextRequestV1Schema,
  PluginUiReadComposerRequestV1Schema,
  PluginUiReadComposerResultV1Schema,
  PluginUiReadSessionRequestV1Schema,
  PluginUiReadMachineDisplayNameRequestV1Schema,
  PluginUiReadMachineDisplayNameResultV1Schema,
  PluginUiRevealSessionInputRequestV1Schema,
  PluginUiReadSessionResultV1Schema,
  PluginUiReleaseComposerContentRequestV1Schema,
  PluginUiRespondToSessionPermissionRequestV1Schema,
  PluginUiRespondToSessionPermissionResultV1Schema,
  PluginUiSessionPendingPermissionV1Schema,
  PluginUiSessionPermissionAnswerV1Schema,
  PluginUiSessionStateV1Schema,
  PluginUiReplacePageLocationRequestV1Schema,
  PluginUiReplacePageLocationResultV1Schema,
  PluginUiSelectActionInputHostActionV1Schema,
  PluginUiSelectActionInputHostRequestV1Schema,
  PluginUiSelectActionInputRequestV1Schema,
  describePluginUiSelectActionInputRefusalV1,
  PluginUiSelectActionInputResultV1Schema,
  PluginUiEphemeralInputSettlementV1Schema,
  PluginUiSelectActionInputServerStartDraftV1Schema,
  PluginUiSelectActionInputTargetedRequestV1Schema,
  PluginUiSelectActionInputTargetedSubmittedV1Schema,
  PluginUiLaunchInputV1Schema,
  PluginUiSetComposerDecorationsRequestV1Schema,
  PluginUiSetComposerDecorationsResultV1Schema,
  PluginUiSubPathV1Schema,
  PluginUiWatchComposerEventV1Schema,
  PluginUiWatchComposerRequestV1Schema,
  PluginUiWatchSessionRequestV1Schema,
} from './hostApiRequests.js';
export type {
  PluginUiAcquireComposerInputLockRequestV1,
  PluginUiActiveComposerResultV1,
  PluginUiApplyComposerRequestV1,
  PluginUiApplyComposerResultV1,
  PluginUiFocusComposerRequestV1,
  PluginUiFocusComposerResultV1,
  PluginUiInspectComposerContentRequestV1,
  PluginUiInspectComposerContentResultV1,
  PluginUiJsonObjectV1,
  PluginUiOpenNewSessionRequestV1,
  PluginUiPageFieldV1,
  PluginUiPickWorkspaceFileResultV1,
  PluginUiOpenConnectedAccountsRequestV1,
  PluginUiOpenConnectedAccountsResultV1,
  PluginUiPreparedReviewWorkspaceResultV1,
  PluginUiPickComposerMediaRequestV1,
  PluginUiPickComposerMediaResultV1,
  PluginUiPublishCurrentUiContextRequestV1,
  PluginUiReadComposerRequestV1,
  PluginUiReadComposerResultV1,
  PluginUiReadSessionRequestV1,
  PluginUiReadMachineDisplayNameRequestV1,
  PluginUiReadMachineDisplayNameResultV1,
  PluginUiRevealSessionInputRequestV1,
  PluginUiReadSessionResultV1,
  PluginUiReleaseComposerContentRequestV1,
  PluginUiRespondToSessionPermissionRequestV1,
  PluginUiRespondToSessionPermissionResultV1,
  PluginUiSessionPendingPermissionV1,
  PluginUiSessionPermissionAnswerV1,
  PluginUiSessionStateV1,
  PluginUiReplacePageLocationRequestV1,
  PluginUiReplacePageLocationResultV1,
  PluginUiSelectActionInputHostActionV1,
  PluginUiSelectActionInputHostRequestV1,
  PluginUiSelectActionInputRequestV1,
  PluginUiSelectActionInputResultV1,
  PluginUiEphemeralInputSettlementV1,
  PluginUiSelectActionInputServerStartDraftV1,
  PluginUiSelectActionInputTargetedRequestV1,
  PluginUiSelectActionInputTargetedSubmittedV1,
  PluginUiSetComposerDecorationsRequestV1,
  PluginUiSetComposerDecorationsResultV1,
  PluginUiWatchComposerEventV1,
  PluginUiWatchComposerRequestV1,
  PluginUiWatchSessionRequestV1,
} from './hostApiRequests.js';
export {
  isPluginUiSelectedActionInput,
  pluginUiSelectedActionInputMatchesOperation,
  pluginUiSelectedActionInputsEqual,
  pluginUiTargetedContributionOperationKey,
  PluginUiSelectedActionInputCarrierV1Schema,
  reconstructPluginUiSelectedActionInput,
} from './selectedActionInput.js';
export type {
  PluginUiSelectedActionInputCarrierV1,
  PluginUiSelectedActionInputForReconstructionV1,
  PluginUiSelectedActionInputV1,
} from './selectedActionInput.js';
export {
  PluginTargetedContributionSelectionV1Schema,
  PluginUiTargetedContributionOperationV1Schema,
  PluginUiTargetedContributionPointRefV1Schema,
  PluginUiTargetedContributionPointSnapshotV1Schema,
  PluginUiTargetedContributionProtocolSnapshotV1Schema,
  PluginUiTargetedContributionProtocolV1Schema,
  PluginUiTargetedContributionSurfacePresentationV1Schema,
  PluginUiTargetedContributionSurfaceV1Schema,
  PluginUiTargetedContributionV1Schema,
  PluginUiTargetedContributionsV1Schema,
  selectPluginUiTargetedContributionOperationV1,
  selectPluginUiTargetedContributionSurfaceV1,
  selectPluginUiTargetedContributionV1,
} from './targetedContributions.js';
export type {
  PluginTargetedContributionSelectionV1,
  PluginUiTargetedContributionSelectorV1,
  PluginUiTargetedContributionOperationV1,
  PluginUiTargetedContributionPointRefV1,
  PluginUiTargetedContributionPointSnapshotV1,
  PluginUiTargetedContributionProtocolSnapshotV1,
  PluginUiTargetedContributionProtocolV1,
  PluginUiTargetedContributionSurfacePresentationV1,
  PluginUiTargetedContributionSurfaceV1,
  PluginUiTargetedContributionV1,
  PluginUiTargetedContributionsV1,
} from './targetedContributions.js';
export {
  PLUGIN_HOSTED_WEB_ACCOUNT_DATA_BRIDGE_KIND_V1,
  PluginHostedWebAccountDataBridgeChangeV1Schema,
  PluginHostedWebAccountDataBridgeOperationV1Schema,
  PluginHostedWebAccountDataBridgeRequestV1Schema,
  PluginHostedWebAccountDataBridgeResponseV1Schema,
  PluginHostedWebAccountDataBridgeSnapshotV1Schema,
  type PluginHostedWebAccountDataBridgeChangeV1,
  type PluginHostedWebAccountDataBridgeOperationV1,
  type PluginHostedWebAccountDataBridgeRequestV1,
  type PluginHostedWebAccountDataBridgeResponseV1,
  type PluginHostedWebAccountDataBridgeSnapshotV1,
} from '../data/hostedWebAccountDataBridgeV1.js';
export {
  PLUGIN_HOSTED_WEB_NATIVE_ARTIFACT_URL_SCHEME_V1,
  PluginHostedWebBridgeBootstrapEnvelopeV1Schema,
  PluginHostedWebBridgeBootstrapConfigV1Schema,
  PluginHostedWebBridgeAccountDataMessageEnvelopeV1Schema,
  PluginHostedWebBridgeBootstrapPayloadV1Schema,
  PluginHostedWebBridgeEnvelopeV1Schema,
  PluginHostedWebBridgeHostMessageEnvelopeV1Schema,
  PluginHostedFrameOpenExternalPayloadV1Schema,
  PluginHostedWebBridgeResponseEnvelopeV1Schema,
  isExactPluginHostedWebBridgeOriginV1,
  readPluginHostedWebBridgeFrameOriginV1,
  type PluginHostedWebBridgeBootstrapEnvelopeV1,
  type PluginHostedWebBridgeBootstrapConfigV1,
  type PluginHostedWebBridgeBootstrapPayloadV1,
  type PluginHostedWebBridgeAccountDataMessageEnvelopeV1,
  type PluginHostedWebBridgeEnvelopeV1,
  type PluginHostedWebBridgeHostMessageEnvelopeV1,
  type PluginHostedWebBridgeResponseEnvelopeV1,
} from './hostedWebBridge.js';
export type { PluginHostedWebContributionV1 } from '../contributions/ui/hostedWeb.js';
/** The normalized container vocabulary mirrored by the public SDK surface context. */
export type { PluginUiContainerV1 } from '../contributions/ui/surfaceRegistry.js';
export {
  PluginUiHostApiSurfaceContextV1Schema,
  PluginUiHostApiRenderContextSnapshotV1Schema,
  PluginUiMountContextV1Schema,
} from './surfaceContext.js';
export type {
  PluginUiHostApiSurfaceContextV1,
  PluginUiHostApiRenderContextSnapshotV1,
  PluginUiHostApiSurfaceTargetV1,
  PluginUiHostApiSurfaceThemeV1,
  PluginUiMountContextV1,
} from './surfaceContext.js';
export * from './liveStream.js';
export * from './widgetArea.js';

export { PluginUiResourceContentV1Schema, type PluginUiResourceContentV1 } from './resourceContent.js';

export * from './deviceState.js';
