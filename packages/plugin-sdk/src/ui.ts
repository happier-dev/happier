export * from './ui/collectionFilters.js';
export * from './ui/widgetSizes.js';
export { FailureAgentActionV1Schema, FailureActionOutcomeV1Schema, FailureActionPlacementV1Schema, FailureActionPlacementReasonV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/failureActionPresentation';
export * from './ui/declarativeData.js';
export type { ProtocolPluginSurfaceTargetV1 } from './ui/publicContract.js';
import { PLUGIN_UI_ICON_TOKENS_V1 as canonicalPluginUiIconTokensV1 } from '@happier-dev/protocol/plugins/contributions/ui/tokens';
import { projectProtocolValue } from './protocol/projectProtocolValue.js';
import { PluginRightSidebarCountV1Schema as canonicalPluginRightSidebarCountV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import type { PluginRightSidebarCountV1, PluginUiSchema as SidebarCountSchema } from './ui/publicContract.js';
export const PluginRightSidebarCountV1Schema: SidebarCountSchema<PluginRightSidebarCountV1> = /* @__PURE__ */ projectProtocolValue(canonicalPluginRightSidebarCountV1Schema);
export { PluginUiLaunchInputV1Schema } from './ui/hostApi.js';
import type {
    PluginSessionHeaderActionDescriptor,
    PluginUiDeclarativeNodeV2,
    PluginUiDeclarativeToneV2,
    PluginUiIconTokenV1,
    PluginUiPageHeaderActionV1,
    PluginUiRendererV2,
    PluginUiSchema,
    PluginUiSettingsPageV1,
    PluginUiTranslationBundleV2,
    PluginUiViewV2Input,
    PluginUiViewTargetV2,
} from './ui/publicContract.js';

export type {
    FailureActionPlacement,
    FailureAgentAction,
    FailureActionOutcome,
    InboxItemAttentionTypeV1,
    PluginRightSidebarDefaultPlacement,
    PluginRightSidebarCountV1,
    PluginUiCountsBindingV1,
    PluginDefaultPlacement,
    PluginUiWidgetAreaDeclarationV1,
    PluginUiAppPageColumnV1,
    PluginUiDestinationPlacementV1,
    PluginUiDestinationContainerV1,
    PluginUiViewDestinationBindingInputV2,
    PluginUiViewInlineBindingInputV2,
    PluginUiViewV2,
    PluginUiViewV2Input,
    PluginUiViewTargetV2,
    PluginUiPageHeaderActionV1,
    PluginUiDeclarativeNodeV2,
    PluginUiDeclarativeToneV2,
    PluginUiSchema,
    PluginUiSettingsPageV1,
    PluginUiIconTokenV1,
    PluginUiSessionCheckoutIntentV1,
    PluginUiSessionPlacementCandidateV1,
    PluginUiToneV1,
    PluginUiAttachmentToneV1,
} from './ui/publicContract.js';

/** Canonical Protocol-owned vocabulary projected without a Protocol type edge. */
export const PLUGIN_UI_ICON_TOKENS_V1: readonly PluginUiIconTokenV1[] = /* @__PURE__ */ projectProtocolValue(canonicalPluginUiIconTokensV1);

export type {
    OpenableContentBody,
    OpenableContentReadRequest,
    OpenableContentReadResult,
    OpenableContentRef,
    OpenableContentStatResult,
    PluginUiActionInputFor,
    PluginUiActionReference,
    PluginUiActionResultFor,
    PluginUiActionTransportResult,
    PluginUiHostApi,
    PluginUiDeviceStateRequestV1,
    PluginUiDeviceStateResultV1,
    OpenManagedMachineConfigurationRequest,
    RevealSessionInputRequest,
    ReadMachineDisplayNameRequest,
    ReadMachineDisplayNameResult,
    PluginUiHostReadReference,
    PluginUiResourceReference,
    RenderContext,
    RenderSurface,
    ResourceContent,
    ResourceSubscriptionEvent,
    SurfaceContext,
    SurfaceHostMethod,
} from './ui/hostApi.js';
/** Concise author spelling for the canonical mounted UI host API. */
export type { PluginUiHostApi as UiHost } from './ui/hostApi.js';
/** Concise author spelling for one immutable Resource snapshot. */
export type { ResourceContent as UiResource } from './ui/hostApi.js';
export type {
    PluginUiChannel,
    PluginUiPlatform,
} from './ui/compatibility.js';
export type { PluginSessionHeaderActionDescriptor as SessionHeaderActionContribution } from './ui/publicContract.js';
export type {
    PluginUiRendererV2 as UiRenderer,
    PluginUiTranslationBundleV2 as UiTranslationBundle,
} from './ui/publicContract.js';
/** One cold manifest UI view declaration, preserving the canonical input grammar. */
export type UiView = PluginUiViewV2Input;
export {
    defineHostedWebBridgeMessage,
    createHostedWebArtifactBinaryClient,
    readHostedWebArtifactBinaryClient,
} from './ui/hostedWeb.js';
export type {
    PluginHostedWebBridgeEnvelopeV1 as HostedWebBridgeEnvelopeV1,
    HostedWebArtifactBinaryClient,
    PluginHostedWebArtifactBinaryOperationV1,
} from './ui/hostedWeb.js';
export {
    definePluginDeclarativeDocumentV1,
} from './ui/declarativeDocument.js';
export { PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1 } from './ui/declarativeDocumentContentType.js';
export type {
    PluginDeclarativeDocumentContentTypeV1,
    PluginDeclarativeDocumentV1,
} from './ui/declarativeDocument.js';

export { PluginSettingsAdministrationActionOutputV1Schema } from '@happier-dev/protocol/plugins/settingsAdministration';
export { PluginAgentSettingsLaunchInputV1Schema } from '@happier-dev/protocol/plugins/ui';
export type { PluginAgentSettingsLaunchInputV1 } from '@happier-dev/protocol/plugins/ui';
