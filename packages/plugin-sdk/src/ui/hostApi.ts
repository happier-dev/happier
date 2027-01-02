import type { PluginUiOpenSideChatRequestV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiDeviceStateRequestV1, PluginUiDeviceStateResultV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiPresenceLocationV1, PluginUiPresenceSnapshotV1 } from '@happier-dev/protocol/plugins/ui/client';
export type { PluginUiDeviceStateRequestV1, PluginUiDeviceStateResultV1 } from '@happier-dev/protocol/plugins/ui/client';
export type { PluginUiPresenceLocationV1, PluginUiPresenceSnapshotV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { EntityDragItemV1 } from '../entityDragDrop.js';
export type {
    PluginUiDownloadFileRequestV1,
    PluginUiOpenManagedMachineConfigurationRequestV1,
    PluginUiRevealSessionInputRequestV1,
    PluginUiReadMachineDisplayNameRequestV1,
    PluginUiReadMachineDisplayNameResultV1,
    PluginUiReadAuthorityReferenceV1,
} from '@happier-dev/protocol/plugins/ui/client';
import type { ActionExecutionOptions } from '../actions/service.js';
import type { ActionContract } from '../actions/contracts.js';
import type { FileDownloadResultV1 } from '../protocol/fileDownload.js';
export type HostedFileHead = Omit<import('@happier-dev/protocol/plugins/ui/client').PluginUiHostedFileHeadV1, 'selection'>
    & Readonly<{ selection?: NonNullable<import('./publicContract.js').PluginUiNewSessionSeedV1['attachments']>[number] }>;
export type HostedFileHeadPress = import('@happier-dev/protocol/plugins/ui/client').PluginUiHostedFileHeadPressV1;
/** Contributed Action and input only; the host holds the receiving destination. */
export type DownloadFileRequest = import('@happier-dev/protocol/plugins/ui/client').PluginUiDownloadFileRequestV1;
/** A source-neutral seed for the incumbent Automation Event editor. */
import type { PluginUiOpenAutomationEventRequestV1 } from './publicContract.js';
export type OpenAutomationEventRequest = PluginUiOpenAutomationEventRequestV1;
export type OpenManagedMachineConfigurationRequest = Readonly<import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenManagedMachineConfigurationRequestV1>;
/** Navigation only: a deployment Environment, optionally one receipt, tab or Settings section. */
export type OpenDeploymentRequest = Readonly<import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenDeploymentRequestV1>;
export type RevealSessionInputRequest = Readonly<import('@happier-dev/protocol/plugins/ui/client').PluginUiRevealSessionInputRequestV1>;
export type ReadMachineDisplayNameRequest = Readonly<import('@happier-dev/protocol/plugins/ui/client').PluginUiReadMachineDisplayNameRequestV1>;
export type ReadMachineDisplayNameResult = Readonly<import('@happier-dev/protocol/plugins/ui/client').PluginUiReadMachineDisplayNameResultV1>;
import { PluginUiLaunchInputV1Schema as canonicalPluginUiLaunchInputV1Schema } from '@happier-dev/protocol/plugins/ui/semanticCommands';
import type { PluginUiJsonValueV1 } from './publicContract.js';
import type { WidgetSizeV1 as ProtocolWidgetSizeV1, WidgetSizeFootprintV1 as ProtocolWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
/** Declaration-only projections; Protocol owns supported sizes and footprint policy. */
export type WidgetSizeV1 = ProtocolWidgetSizeV1;
export type WidgetSizeFootprintV1 = ProtocolWidgetSizeFootprintV1;
import type { PluginUiWidgetAreaRequestV1, PluginUiWidgetAreaResultV1 } from '@happier-dev/protocol/plugins/ui/client';
export type { PluginUiWidgetAreaRequestV1, PluginUiWidgetAreaResultV1, PluginUiWidgetAreaOperationV1 } from '@happier-dev/protocol/plugins/ui/client';
import type {
    PluginUiReadEntityDragItemRequestV1,
    PluginUiUpdateEntityDragDropRequestV1,
    PluginUiUpdateEntityDragDropResultV1,
    PluginUiWatchEntityDragDropRequestV1, PluginUiEntityDragDropStateV1,
} from '../entityDragDrop.js';
export type {
    PluginUiWatchEntityDragDropRequestV1, PluginUiEntityDragDropStateV1,
    PluginUiEntityDropDestinationV1,
    PluginUiReadEntityDragItemRequestV1,
    PluginUiUpdateEntityDragDropRequestV1,
    PluginUiUpdateEntityDragDropResultV1,
} from '../entityDragDrop.js';
import type {
    PluginActionInputById,
    PluginActionResultById,
    PluginInvocableActionId,
} from '../actions/actionTypeMap.generated.js';
import { CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1 as canonicalCurrentUiContextBoundedIncompletenessV1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import type { PluginUiCurrentUiActionResultV1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 as canonicalPluginUiSubPathMaxUtf8BytesV1, normalizePluginUiSubPathV1 as canonicalNormalizePluginUiSubPathV1, pluginUiTargetedContributionOperationKey as canonicalPluginUiTargetedContributionOperationKey, selectPluginUiTargetedContributionOperationV1 as canonicalSelectPluginUiTargetedContributionOperationV1, selectPluginUiTargetedContributionSurfaceV1 as canonicalSelectPluginUiTargetedContributionSurfaceV1, selectPluginUiTargetedContributionV1 as canonicalSelectPluginUiTargetedContributionV1, PluginUiPreparedReviewWorkspaceResultV1Schema as canonicalPluginUiPreparedReviewWorkspaceResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { COMPOSER_MEDIA_CONTENT_CAPABILITY_V1 as canonicalComposerMediaContentCapabilityV1, MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1 as canonicalMaxComposerContentInspectBytesV1, ComposerContentHandleV1Schema as canonicalComposerContentHandleV1Schema, ComposerContentInspectRequestV1Schema as canonicalComposerContentInspectRequestV1Schema, ComposerContentInspectWireResultV1Schema as canonicalComposerContentInspectWireResultV1Schema, ComposerContentPickMediaRequestV1Schema as canonicalComposerContentPickMediaRequestV1Schema } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1 as canonicalComposerControlStateContentTypeV1, MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1 as canonicalMaxComposerControlStateResourceBytesV1, ComposerControlStateContentTypeV1Schema as canonicalComposerControlStateContentTypeV1Schema, ComposerControlStateV1Schema as canonicalComposerControlStateV1Schema, ComposerDecorationResultV1Schema as canonicalComposerDecorationResultV1Schema, ComposerDecorationSetV1Schema as canonicalComposerDecorationSetV1Schema, ComposerFocusResultV1Schema as canonicalComposerFocusResultV1Schema, ComposerInputLockRequestV1Schema as canonicalComposerInputLockRequestV1Schema, ComposerOperationV1Schema as canonicalComposerOperationV1Schema, ComposerReadResultV1Schema as canonicalComposerReadResultV1Schema, ComposerSurfaceInputV1Schema as canonicalComposerSurfaceInputV1Schema, ComposerSnapshotV1Schema as canonicalComposerSnapshotV1Schema, ComposerTransactionResultV1Schema as canonicalComposerTransactionResultV1Schema, ComposerTransactionV1Schema as canonicalComposerTransactionV1Schema } from '@happier-dev/protocol/plugins/ui/composer';
import { MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1 as canonicalMaxComposerAttachmentDescriptionCodePointsV1, MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 as canonicalMaxComposerAttachmentLabelCodePointsV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ComposerRefV1Schema as canonicalComposerRefV1Schema } from '@happier-dev/protocol/plugins/ui/composerRef';
export const MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1: number =
    canonicalMaxComposerAttachmentDescriptionCodePointsV1;
export const MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1: number =
    canonicalMaxComposerAttachmentLabelCodePointsV1;
export const COMPOSER_MEDIA_CONTENT_CAPABILITY_V1: ComposerMediaContentCapabilityV1 =
    canonicalComposerMediaContentCapabilityV1;
export const MAX_COMPOSER_CONTENT_INSPECT_BYTES_V1: number = canonicalMaxComposerContentInspectBytesV1;
export const COMPOSER_CONTROL_STATE_CONTENT_TYPE_V1: ComposerControlStateContentTypeV1 =
    canonicalComposerControlStateContentTypeV1;
export const MAX_COMPOSER_CONTROL_STATE_RESOURCE_BYTES_V1: number =
    canonicalMaxComposerControlStateResourceBytesV1;
/** Canonical current-UI context incomplete-data marker. */
export const CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1: CurrentUiContextBoundedIncompletenessV1 =
    canonicalCurrentUiContextBoundedIncompletenessV1;
/**
 * The bound a full-page surface's own plugin-local location is measured
 * against, and the canonicalizer that applies it.
 *
 * {@link PluginUiHostApi.replacePageLocation} already fails closed on an
 * over-long or illegal location, but a rejected write is the wrong moment for
 * a page to find out: by then its own state has already moved, and the reader
 * is looking at a lens the URL no longer carries. Publishing the exact
 * incumbent owner lets a page preflight the complete location it is about to
 * ask for and refuse the edit while the prior lens is still current, instead
 * of copying the number and becoming a second bound that can drift from this
 * one.
 */
export const PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1: number =
    canonicalPluginUiSubPathMaxUtf8BytesV1;
export const normalizePluginUiSubPathV1: (value: string) => string | null =
    canonicalNormalizePluginUiSubPathV1;

import type { PluginCancellationOptions, Disposable } from '../lifecycle.js';
import type {
    PluginUiActionControl,
    PluginUiActionControlController,
    PluginUiActionControlExecution,
    PluginUiActionControlPreparation,
    PluginUiActionControlPresentation,
    ResourceContent,
} from '@happier-dev/cli-common/plugins/ui';
export type {
    PluginUiActionControl,
    PluginUiActionControlController,
    PluginUiActionControlExecution,
    PluginUiActionControlPreparation,
    PluginUiActionControlPresentation,
    ResourceContent,
} from '@happier-dev/cli-common/plugins/ui';
import type { StoredImageRefV1, PluginUiReadStoredImageResultV1 } from './publicContract.js';
import type { PluginLiveStreamReferenceV1 } from './publicContract.js';
export type { PluginLiveStreamReferenceV1 } from './publicContract.js';
export type { StoredImageRefV1, PluginUiReadStoredImageResultV1 } from './publicContract.js';
import type { PluginDiagnosticData } from '../diagnostics.js';
import type { JsonValue, PluginReference } from '../identity.js';
import type { PluginUiHostReadReferenceV1 as ProtocolPluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
/** Host reads share Resource lifecycle while retaining the Action's caller policy. */
export type PluginUiHostReadReference = ProtocolPluginUiHostReadReferenceV1;
export type PluginUiResourceReference = PluginReference | PluginUiHostReadReference;
/** Exact Action operands and purpose; observing grants no selection or execution authority. */
export type PluginUiReadAuthorityReference = import('@happier-dev/protocol/plugins/ui/client').PluginUiReadAuthorityReferenceV1;
export type PluginUiResourceWatchReference = PluginUiResourceReference | PluginUiReadAuthorityReference;
import type { InteractionSeverity } from '../interactionContracts.js';
import type {
    ComposerAttachmentAuthorValueV1,
    ComposerAttachmentUpdateV1,
    ComposerAttachmentViewV1,
    ComposerCapabilitiesV1,
    ComposerContentHandleV1,
    ComposerContentInspectRequestV1,
    ComposerContentInspectResultV1,
    ComposerContentInspectWireResultV1,
    ComposerContentPickMediaRequestV1,
    ComposerControlStateContentTypeV1,
    ComposerControlStateV1,
    ComposerDecorationResultV1,
    ComposerDecorationSetV1,
    ComposerFocusResultV1,
    ComposerInputLockRequestV1,
    ComposerOperationV1,
    ComposerReadResultV1,
    ComposerReferenceSelectorV1,
    ComposerRefV1,
    ComposerSurfaceInputV1,
    ComposerSnapshotV1,
    ComposerTextPositionV1,
    ComposerTextRangeV1,
    ComposerTransactionResultV1,
    ComposerTransactionV1,
    ComposerUnavailableReasonV1,
    ComposerMentionRefV1,
    ComposerMediaContentCapabilityV1,
    CurrentUiContextBoundedIncompletenessV1,
    AttachOpenableContentToSessionRequestV1,
    AttachOpenableContentToSessionResultV1,
    OpenableContentBodyV1,
    OpenableContentReadRequestInputV1,
    OpenableContentReadResultV1,
    OpenableContentRefV1,
    OpenableContentSaveRequestV1,
    OpenableContentSaveResultV1,
    OpenableContentStatResultV1,
    PluginUiContextEnrichmentV1,
    PluginUiContributionIdentityV1,
    PluginUiHostMethodV1,
    PluginUiHostApiSurfaceContextV1,
    PluginUiHostApiSurfaceTargetV1,
    PluginUiHostApiSurfaceThemeV1,
    PluginUiOpenNewSessionRequestV1,
    PluginUiPreparedReviewWorkspaceResultV1,
    PluginUiResourceSubscriptionEventV1,
    PluginUiSchema,
    PluginUiSelectedActionInputCarrierV1,
    PluginUiSelectActionInputRequestV1,
    PluginUiSelectActionInputResultV1,
    PluginUiEphemeralInputSettlementV1,
    PluginUiTargetedContributionSurfaceV1,
    PluginUiTargetedContributionV1,
    PluginUiTargetedContributionOperationV1,
    PluginUiTargetedContributionPointSnapshotV1,
    PluginUiTargetedContributionSelectorV1,
    PluginUiTargetedContributionTargetV1,
    PluginUiTargetedContributionsV1,
    SessionPendingPermissionV1,
    SessionPermissionAnswerV1,
    SessionPermissionResponseRequestV1,
    SessionPermissionResponseV1,
    SessionStateV1,
} from './publicContract.js';


export type {
    SessionPendingPermissionV1,
    SessionPermissionAnswerV1,
    SessionPermissionResponseRequestV1,
    SessionPermissionResponseV1,
    SessionStateV1,
    ComposerAttachmentAuthorPresentationV1,
    ComposerAttachmentAuthorValueV1,
    ComposerAttachmentPresentationV1,
    ComposerAttachmentUpdateV1,
    ComposerAttachmentViewV1,
    ComposerCapabilitiesV1,
    ComposerContentHandleV1,
    ComposerContentInspectRequestV1,
    ComposerContentInspectResultV1,
    ComposerContentInspectWireResultV1,
    ComposerContentMediaKindV1,
    ComposerContentMimeTypeV1,
    ComposerContentPickMediaRequestV1,
    ComposerControlStateContentTypeV1,
    ComposerControlStateV1,
    ComposerDecorationResultV1,
    ComposerDecorationSetV1,
    ComposerFocusResultV1,
    ComposerInputLockRequestV1,
    ComposerOperationV1,
    ComposerReadResultV1,
    ComposerReferenceSelectorV1,
    ComposerRefV1,
    ComposerSurfaceInputV1,
    ComposerSnapshotV1,
    ComposerTextPositionV1,
    ComposerTextRangeV1,
    ComposerTransactionResultV1,
    ComposerTransactionV1,
    ComposerUnavailableReasonV1,
    ComposerSessionMediaContentV1,
    ComposerStagedMediaContentV1,
    ComposerMentionRefV1,
    ComposerMediaContentCapabilityV1,
    PluginUiContainerV1,
    PluginUiDestinationContainerV1,
    PluginUiContributionIdentityV1,
    CurrentUiCommandDeclarationV1,
    CurrentUiCommandDescriptorV1,
    CurrentUiContextBoundedIncompletenessV1,
    CurrentUiContextEntityV1,
    CurrentUiContextSnapshotV1,
    PluginUiContextEnrichmentV1,
    PluginUiSemanticCommandV1,
    PluginUiSemanticExecuteActionCommandV1,
    PluginUiSemanticOpenSurfaceCommandV1,
    PluginUiHostMethodV1,
    PluginUiMountContextV1,
    PluginUiSelectedActionInputCarrierV1,
    PluginUiSelectActionInputTargetedSubmittedV1,
    PluginUiTargetedContributionContributorV1,
    PluginUiTargetedContributionOperationV1,
    PluginUiTargetedContributionPointRefV1,
    PluginUiTargetedContributionPointSnapshotV1,
    PluginUiTargetedContributionProtocolSnapshotV1,
    PluginUiTargetedContributionProtocolV1,
    PluginUiTargetedContributionSelectionV1,
    PluginUiTargetedContributionSelectorV1,
    PluginUiTargetedContributionSurfaceV1,
    PluginUiTargetedContributionTargetV1,
    PluginUiTargetedContributionV1,
    PluginUiTargetedContributionsV1,
} from './publicContract.js';

/** The host's exact launch admission, including its encoded-byte boundary. */
export const PluginUiLaunchInputV1Schema: PluginUiSchema<PluginUiJsonValueV1> =
    canonicalPluginUiLaunchInputV1Schema;

/** Canonical parsers for the Composer values accepted and returned by this Host API. */
export const ComposerRefV1Schema: PluginUiSchema<ComposerRefV1> =
    canonicalComposerRefV1Schema;
export const ComposerDecorationResultV1Schema: PluginUiSchema<ComposerDecorationResultV1> =
    canonicalComposerDecorationResultV1Schema;
export const ComposerDecorationSetV1Schema: PluginUiSchema<ComposerDecorationSetV1> =
    canonicalComposerDecorationSetV1Schema;
export const ComposerFocusResultV1Schema: PluginUiSchema<ComposerFocusResultV1> =
    canonicalComposerFocusResultV1Schema;
export const ComposerInputLockRequestV1Schema: PluginUiSchema<ComposerInputLockRequestV1> =
    canonicalComposerInputLockRequestV1Schema;
export const ComposerOperationV1Schema: PluginUiSchema<ComposerOperationV1> =
    canonicalComposerOperationV1Schema;
export const ComposerReadResultV1Schema: PluginUiSchema<ComposerReadResultV1> =
    canonicalComposerReadResultV1Schema;
export const ComposerSurfaceInputV1Schema: PluginUiSchema<ComposerSurfaceInputV1> =
    canonicalComposerSurfaceInputV1Schema;
export const ComposerSnapshotV1Schema: PluginUiSchema<ComposerSnapshotV1> = canonicalComposerSnapshotV1Schema;
export const ComposerTransactionResultV1Schema: PluginUiSchema<ComposerTransactionResultV1> =
    canonicalComposerTransactionResultV1Schema;
export const ComposerTransactionV1Schema: PluginUiSchema<ComposerTransactionV1> =
    canonicalComposerTransactionV1Schema;
export const ComposerContentHandleV1Schema: PluginUiSchema<ComposerContentHandleV1> =
    canonicalComposerContentHandleV1Schema;
export const ComposerContentInspectRequestV1Schema: PluginUiSchema<ComposerContentInspectRequestV1> =
    canonicalComposerContentInspectRequestV1Schema;
export const ComposerContentInspectWireResultV1Schema: PluginUiSchema<ComposerContentInspectWireResultV1> =
    canonicalComposerContentInspectWireResultV1Schema;
export const ComposerContentPickMediaRequestV1Schema: PluginUiSchema<ComposerContentPickMediaRequestV1> =
    canonicalComposerContentPickMediaRequestV1Schema;
export const ComposerControlStateContentTypeV1Schema: PluginUiSchema<ComposerControlStateContentTypeV1> =
    canonicalComposerControlStateContentTypeV1Schema;
export const ComposerControlStateV1Schema: PluginUiSchema<ComposerControlStateV1> =
    canonicalComposerControlStateV1Schema;

/**
 * Rereadable Resources invalidate their current bytes. A non-replayable producer
 * may instead deliver finite Resource pages on this same subscription lifetime.
 */
export type ResourceSubscriptionEvent = PluginUiResourceSubscriptionEventV1;

/**
 * Public browser-safe projection of the canonical admitted-operation identity.
 * Its parameter is derived from the SDK-owned public snapshot instead of
 * exposing the Protocol declaration that implements the key. The value remains
 * the exact canonical function object; callers must not treat its result as an
 * authority token.
 */
export const pluginUiTargetedContributionOperationKey: (
    operation: PluginUiTargetedContributionOperationV1,
) => string = canonicalPluginUiTargetedContributionOperationKey;

/**
 * Pure target-local lookups over the host-stamped `SurfaceContext`
 * snapshot. They return the exact admitted objects, perform no IO, own no
 * currentness, and create no service: without them every target repeats the
 * protocol-owned point/epoch/contributor/role walk and they drift apart.
 */
export const selectTargetedContribution: (
    targetedContributions: PluginUiTargetedContributionsV1,
    selector: PluginUiTargetedContributionSelectorV1,
) => PluginUiTargetedContributionV1 | undefined =
    canonicalSelectPluginUiTargetedContributionV1;

export const selectTargetedContributionSurface: (
    targetedContributions: PluginUiTargetedContributionsV1,
    selector: PluginUiTargetedContributionSelectorV1 & Readonly<{ role: string }>,
) => PluginUiTargetedContributionSurfaceV1 | undefined =
    canonicalSelectPluginUiTargetedContributionSurfaceV1;

export const selectTargetedContributionOperation: (
    targetedContributions: PluginUiTargetedContributionsV1,
    selector: PluginUiTargetedContributionSelectorV1 & Readonly<{ role: string }>,
) => PluginUiTargetedContributionOperationV1 | undefined =
    canonicalSelectPluginUiTargetedContributionOperationV1;

/**
 * UI transport always carries JSON. A producer Action whose runtime result is
 * `void` therefore resolves as the honest transport value `null`.
 */
export type PluginUiActionTransportResult<TResult extends JsonValue | void> =
    TResult extends void ? null : TResult;

/** An action reference accepted by the one mounted UI host dispatcher. */
export type PluginUiActionReference = PluginReference;

/** The producer-derived input for one UI action reference. */
export type PluginUiActionInputFor<TAction extends PluginUiActionReference> =
    TAction extends PluginInvocableActionId
        ? PluginActionInputById[TAction]
        : TAction extends ActionContract<infer TInput>
            ? TInput
            : JsonValue;

/** The JSON result observable through the mounted UI action transport. */
export type PluginUiActionResultFor<TAction extends PluginUiActionReference> =
    TAction extends PluginInvocableActionId
        ? PluginActionResultById[TAction]
        : TAction extends ActionContract<JsonValue, infer TResult>
            ? PluginUiActionTransportResult<TResult>
            : JsonValue;

/**
 * The one exact thing a mounted surface is about (§3.2).
 *
 * An exact target carries no ambiguous optional identity, and exactness fails
 * closed: `{ kind: 'app' }` means the surface is genuinely mounted on an app
 * target. A placement that cannot supply the id its arm requires does not
 * degrade to another arm — the host withholds the surface and reports it
 * unavailable, so a broken session/project/browser mount can never be
 * read as an app mount. `agentId` and `origin` stay optional because each is a
 * genuinely absent fact in reachable cases, not a missing identity.
 *
 * Host-private account, machine, server and generation authority is never
 * exposed here; the host stamps it at effect boundaries.
 */
export type PluginSurfaceTarget = PluginUiHostApiSurfaceTargetV1;

/**
 * The semantic theme snapshot (§3.3) — versioned data, not a style-system
 * object or a component ABI.
 *
 * Every colour projects one canonical Happier theme token resolved through the
 * user's ACTIVE theme profile, so switching profile changes these values. No
 * `elevation` token is exported: a bare number cannot carry Happier's composite
 * shadow definition and no CSS custom property can carry a number as a shadow,
 * so depth stays owned by the components that need it.
 */
export type PluginUiThemeV1 = PluginUiHostApiSurfaceThemeV1;

/**
 * The host-stamped surface snapshot, including the current Account disclosure,
 * presentation facts, and one admitted targeted-contribution projection.
 *
 * The strict payload grammar is Protocol-owned so `context()` and
 * `watchContext()` cannot diverge from the browser transport decoder.
 */
export type SurfaceContext = PluginUiHostApiSurfaceContextV1;


/**
 * A host-created, mount-bound reference to a workspace file or one kept version of an Artifact. It is opaque to
 * plugins: it is never a path, `PluginPath`, artifact id, editor buffer, or
 * storage key.
 */
export type OpenableContentRef = OpenableContentRefV1;

/** Maximum body bytes accepted by the openable-content read host. */
export { HARD_OPENABLE_CONTENT_MAX_BYTES_V1, OpenableContentRefV1Schema } from '@happier-dev/protocol/plugins/openableContent';

/** JSON-safe content returned by {@link PluginUiHostApi.readOpenableContent}. */
export type OpenableContentBody = OpenableContentBodyV1;

/**
 * A bounded snapshot request. Omitting `maxBytes` deliberately leaves the
 * canonical host owner to apply its current default ceiling.
 */
export type OpenableContentReadRequest = OpenableContentReadRequestInputV1;

/** Typed host-derived metadata for one exact openable-content reference. */
export type OpenableContentStatResult = OpenableContentStatResultV1;

/** Typed bounded snapshot result; it never carries a byte array or a path. */
export type OpenableContentReadResult = OpenableContentReadResultV1;
export type OpenableContentSaveRequest = OpenableContentSaveRequestV1;
export type OpenableContentSaveResult = OpenableContentSaveResultV1;

/** Exact closed Protocol request: targeted selection or the one no-invoke Session literal. */
export type SelectActionInputRequest = PluginUiSelectActionInputRequestV1;

/** Exact closed Protocol settlement: targeted submission, Session draft, or cancellation. */
export type SelectActionInputResult = PluginUiSelectActionInputResultV1;
export type OpenNewSessionRequest = PluginUiOpenNewSessionRequestV1;
/** A Side Chat can open an exact Session or present the ordinary seeded composer in place. */
export type OpenSideChatRequest = Readonly<PluginUiOpenSideChatRequestV1>;
export type PreparedReviewWorkspaceResult = PluginUiPreparedReviewWorkspaceResultV1;
export const PreparedReviewWorkspaceResultSchema: PluginUiSchema<PreparedReviewWorkspaceResult> =
    canonicalPluginUiPreparedReviewWorkspaceResultV1Schema;
export type EphemeralInputSettlement = PluginUiEphemeralInputSettlementV1;

/** A mounted Action admitted for the exact input shown in an Undo notice. */
export type PluginUiHeldAction = Readonly<{
    send(): void;
    drop(): void;
    decision: Promise<'sent' | 'dropped'>;
    /** Read the App's presentation of the settled failure after the surface has gone. */
    presentActionFailure: NonNullable<PluginUiHostApi['presentActionFailure']>;
    /** Report a settled failure after this surface has gone, while its Account is still current. */
    notify(message: string): void;
}>;

/**
 * The exact target-scoped settlement an outer contributed Action may consume.
 * It is transient host-selection data, never part of the Action input payload.
 */
export type PluginUiActionExecutionOptions = Omit<ActionExecutionOptions, 'machineId'> & Readonly<{
    /** Observe the issued host request identity without changing the Action result. */
    onIssued?: (requestId: string) => void;
    /** Same-realm job page only. Called after admission, before the exact Action is sent. */
    onHeld?: (held: PluginUiHeldAction) => void;
    /** Browser-selected file for the input's source descriptor. The mounted host owns finite delivery. */
    file?: Blob;
    /** Exact invocation identity for observing or stopping this Action operation. */
    requestId?: string;
    selectedActionInput?: PluginUiSelectedActionInputCarrierV1;
}>;

/**
 * Options for {@link PluginUiHostApi.openNewSession}.
 *
 * A prepared review workspace is selected through the same admitted targeted
 * operation form as every other cross-plugin operation. The carrier is not an
 * authority token: the mounted host retains the exact active selection and
 * consumes it before invoking the source operation. A successful operation
 * must return `{ kind: 'prepared', repositoryPath: string }`; the operation's
 * own contribution protocol remains the full result-schema owner.
 */
export type OpenNewSessionOptions = PluginCancellationOptions & Readonly<{
    /** Correlates any admitted preparation with this exact host request. */
    requestId?: string;
    preparedReviewWorkspace?: PluginUiSelectedActionInputCarrierV1;
}>;

/**
 * Options for {@link PluginUiHostApi.openSurface}.
 *
 * `subPath` is how a plugin navigates INSIDE a full-page destination
 * (`appPage`). The host owns the route prefix and generates the path, so a
 * plugin names only the location under its own page root — never a host path,
 * and never another plugin's namespace. Opening a page with a new `subPath`
 * pushes a real host history entry, so the user's back/forward walks the
 * page's own navigation, and re-entering the page restores that location.
 *
 * Non-page destinations reject it: a right-sidebar tab has no location under
 * it. `''` and an absent value both mean the page root; `.`/`..`
 * segments and an over-long value are rejected as a typed error rather than
 * normalized into some other location.
 */
export type OpenSurfaceOptions = PluginCancellationOptions & Readonly<{
    /** Open a desktop window, or a temporary App Page whose Back completes it and returns to its opener. */
    presentation?: import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenSurfaceRequestV1['presentation'];
    subPath?: string;
    /**
     * A full-page destination's location that Back returns to before leaving the page, when `subPath` opens a place
     * under it (a database's Console under the database's root). The host pushes it first; equal to `subPath`, or
     * absent, it adds nothing. Non-page destinations reject it, as they reject `subPath`.
     */
    backLocation?: string;
    /**
     * Optional opaque instance identity for a same-plugin destination. The
     * Protocol request schema owns validation and the host owns any reuse or
     * presentation policy; callers never turn it into a route or namespace.
     */
    instanceKey?: string;
}>;

/**
 * A semantic destination inside Happier's canonical Connected Accounts flow.
 * Omitting the request opens the Connected Accounts overview. An account id is
 * accepted only beside the exact service contribution that qualifies it.
 */
export type OpenConnectedAccountsRequest =
    | Readonly<{ service?: never; accountId?: never; purpose?: never }>
    /** Connect an account for one declared consumer purpose; its declaration names the services. */
    | Readonly<{ service?: never; accountId?: never; purpose: Readonly<{ consumer: PluginUiContributionIdentityV1; purpose: string }> }>
    | Readonly<{
        service: PluginUiContributionIdentityV1;
        accountId?: string;
        /** Open host-owned selection for one declared consumer purpose. */
        purpose?: Readonly<{ consumer: PluginUiContributionIdentityV1; purpose: string }>;
    }>;

/** The selected account reference, dismissal, or no result from an older host. */
export type PickWorkspaceFileResult =
    import('@happier-dev/protocol/plugins/ui/client').PluginUiPickWorkspaceFileResultV1;

export type OpenConnectedAccountsResult = import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenConnectedAccountsResultV1;

export type { PluginUiActionFailureV1, PluginUiActionFailurePresentationV1 } from '@happier-dev/protocol/plugins/ui/client';

export interface PluginUiHostApi {
    /** Host-localized Action failure. Check version().methods before calling an older host. */
    presentActionFailure?(failure: import('@happier-dev/protocol/plugins/ui/client').PluginUiActionFailureV1, options?: PluginCancellationOptions): Promise<import('@happier-dev/protocol/plugins/ui/client').PluginUiActionFailurePresentationV1>;
    /** Register a host-rendered control. Only its physical host gesture prepares an invocation. */
    actionControl(
        control: Readonly<{ action: PluginReference; presentation: PluginUiActionControlPresentation }>,
        controller: PluginUiActionControlController,
        options?: PluginCancellationOptions & Readonly<{
            /** Withdraw the control without cancelling an already-admitted execution. */
            withdrawalSignal?: AbortSignal;
        }>,
    ): Promise<PluginUiActionControl>;
    /**
     * Native/declarative page areas use this shared host binding; the host stamps identity and
     * delegates to canonical widget Actions. Hosted HTML cannot embed host areas: this method is
     * unsupported there, and hosted plugins manage widgets through ordinary `widgets.*` Actions.
     */
    widgetArea(request: PluginUiWidgetAreaRequestV1, options?: PluginCancellationOptions): Promise<PluginUiWidgetAreaResultV1>;
    /** Host-built identity for the exact Session this physical mount answers for. */
    readEntityDragItem(request: PluginUiReadEntityDragItemRequestV1, options?: PluginCancellationOptions): Promise<EntityDragItemV1 | null>;
    /** Hosted source/target events join the mounted host's shared drag owner. */
    updateEntityDragDrop(request: PluginUiUpdateEntityDragDropRequestV1, options?: PluginCancellationOptions): Promise<PluginUiUpdateEntityDragDropResultV1>;
    watchEntityDragDrop(request: PluginUiWatchEntityDragDropRequestV1, listener: (state: PluginUiEntityDragDropStateV1) => void, options?: PluginCancellationOptions): Promise<Disposable>;
    /** Reads a file-backed native Session image under the current Account's actual access to that Session. */
    readStoredImage(image: StoredImageRefV1, options?: PluginCancellationOptions): Promise<PluginUiReadStoredImageResultV1>;
    version(): Readonly<{
        apiVersion: string;
        wireVersion: number;
        methods: readonly SurfaceHostMethod[];
        actionFileUploads?: true;
    }>;
    /**
     * Atomically replace this exact mounted surface's semantic enrichment, or
     * clear it with `null`. The host owns mount currentness, local-reference
     * qualification, opaque command IDs, and synchronous retirement; authors
     * supply data only and receive no callback or routing authority.
     */
    publishCurrentUiContext(enrichment: PluginUiContextEnrichmentV1 | null): void;
    /** Observe successful parameterized Actions invoked through this exact published record. */
    watchCurrentUiAction?(
        listener: (event: PluginUiCurrentUiActionResultV1) => void,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /** Publish outer page Tabs for this mount; null withdraws it. Controlled Tabs remains the selection owner. */
    setPageNavigation(navigation: import('./publicContract.js').PluginUiPageNavigationV1 | null, options?: PluginCancellationOptions): Promise<void>;
    context(options?: PluginCancellationOptions): Promise<SurfaceContext>;
    /**
     * Observe surface-context changes (§3.6).
     *
     * Establishment is **acknowledged-async**: the promise resolves only after
     * the host admits the subscription. An unsupported, denied, stale or
     * malformed establishment rejects with a typed error and never yields a
     * disposable, so a caller can never hold a handle to a subscription the host
     * did not accept. Disposal is idempotent and retires the host resource
     * exactly once, including when it lands after a late admission.
     */
    watchContext(
        listener: (context: SurfaceContext) => void,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /**
     * Execute a host ActionSpec surfaced to plugins, or one of this plugin's own
     * contributed actions.
     *
     * Host ActionSpecs retain their generated types; contributed references use
     * the structural JSON transport contract. `NoInfer` makes the action
     * reference, never a broad input object, decide which branch applies.
     *
     * Like ActionsService.execute, host admission failures reject with
     * PluginError. For session.spawn_new, target_unavailable refuses creation;
     * other exceptions do not imply that no Session was created.
     * @throws PluginError when the host refuses or cannot settle the invocation.
     */
    executeAction<TAction extends PluginUiActionReference>(
        action: TAction,
        input?: NoInfer<PluginUiActionInputFor<TAction>>,
        options?: PluginUiActionExecutionOptions,
    ): Promise<PluginUiActionResultFor<TAction>>;
    /** Execute the ordinary contributed Action and receive its admitted bytes on this device. */
    downloadFile(request: DownloadFileRequest, options?: PluginCancellationOptions): Promise<FileDownloadResultV1>;
    selectActionInput(
        request: SelectActionInputRequest,
        options?: PluginCancellationOptions,
    ): Promise<SelectActionInputResult>;
    /** Open the incumbent New Session authoring screen with a one-shot seed. */
    openNewSession(
        request: OpenNewSessionRequest,
        options?: OpenNewSessionOptions,
    ): Promise<void>;
    /** Present a Side Chat in the current Window. A seed settles when its draft opens. */
    openSideChat(request: OpenSideChatRequest, options?: PluginCancellationOptions): Promise<void>;
    /** Opens the Account's installed expression picker and returns the selected portable reference or emoji. */
    openExpressionPicker?(options?: PluginCancellationOptions & Partial<import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenExpressionPickerRequestV1>):
        Promise<import('@happier-dev/protocol/plugins/ui/client').PluginUiExpressionPickV1>;
    /** Changes a reaction as the person using the mounted first-party discussion surface. */
    mutateDiscussionReaction?(
        request: import('@happier-dev/protocol/discussions/actions').DiscussionReactionMutationInputV1,
        options?: PluginCancellationOptions,
    ): Promise<import('@happier-dev/protocol/discussions/actions').DiscussionReactionMutationResultV1>;
    /** Reads the mounted Account's quick choices or records a pick in its device-local expression history. */
    quickReactions?(
        request: import('@happier-dev/protocol/plugins/ui/client').PluginUiQuickReactionsRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<import('@happier-dev/protocol/plugins/ui/client').PluginUiQuickReactionsResultV1>;
    /** Searches shortcodes at the caret using this mount's installed expressions. */
    suggestExpressions?(
        request: import('@happier-dev/protocol/plugins/ui/client').PluginUiSuggestExpressionsRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<import('@happier-dev/protocol/plugins/ui/client').PluginUiSuggestExpressionsResultV1>;
    /** Resolves a previously selected expression within this mount's Account and the viewer's consent policy. */
    resolveExpression?(
        request: import('@happier-dev/protocol/plugins/ui/client').PluginUiResolveExpressionRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<import('@happier-dev/protocol/plugins/ui/client').PluginUiResolveExpressionResultV1>;
    /**
     * Browse the mounted Account's admitted media sources inside this page: list them, search one, and acquire an item.
     * Installed asset packs are listed beside contributed sources.
     */
    browseMedia?<TRequest extends import('@happier-dev/protocol/plugins/contributions/media-source').PluginUiBrowseMediaRequestV1>(
        request: TRequest,
        options?: PluginCancellationOptions,
    ): Promise<import('@happier-dev/protocol/plugins/contributions/media-source').PluginUiBrowseMediaResultV1<TRequest['op']>>;
    /**
     * A `canvas` page opens the host's Machine picker from the Machine chip it draws from `context().page.machine`.
     * `anchor` is the chip's rectangle in the page's viewport. Advertised only while the host has a chip to offer.
     */
    openPageMachinePicker?(
        request: import('@happier-dev/protocol/plugins/ui/client').PluginUiOpenPageMachinePickerRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<void>;
    /** Take the host's Back step. On a temporary App Page, retire the page and return to its admitted opener. */
    pageBack?(options?: PluginCancellationOptions): Promise<void>;
    /** Open Event authoring or the requested source setup form. The person still submits any change. */
    openAutomationEvent(request: OpenAutomationEventRequest, options?: PluginCancellationOptions): Promise<void>;
    /** Open the Account's assignment switch. Opening does not create or start anything. */
    openAssignmentStart?(options?: PluginCancellationOptions): Promise<void>;
    /** Settle this exact ephemeral mount once with strict input or cancellation. */
    settleEphemeralInput(
        settlement: PluginUiEphemeralInputSettlementV1,
        options?: PluginCancellationOptions,
    ): Promise<void>;
    /**
     * Host-read references borrow the Account Resource owner after normal Action caller admission.
     * A daemon-backed surface Resource may select an input operand; watch and read must use the same input.
     * Omission uses the mount's launch input. Host identity and target remain host-owned.
     * An explicit refresh can request a new acquisition of a daemon-backed dynamic Resource.
     */
    readResource(resource: PluginUiResourceReference, options?: PluginCancellationOptions & Readonly<{ input?: JsonValue; fresh?: true }>): Promise<ResourceContent>;
    /**
     * Read host-derived metadata for the exact opaque workspace-file reference
     * bound to this selected viewer mount. No path-resolution or directory API
     * is available through this surface.
     */
    statOpenableContent(
        ref: OpenableContentRef,
        options?: PluginCancellationOptions,
    ): Promise<OpenableContentStatResult>;
    /**
     * Read one revision-bound, bounded snapshot for the exact opaque reference.
     * The host owns currentness, cancellation, revision checks, and byte limits.
     */
    readOpenableContent(
        request: OpenableContentReadRequest,
        options?: PluginCancellationOptions,
    ): Promise<OpenableContentReadResult>;

    /** Save through the mounted file owner. Installed for writable bindings only. */
    saveOpenableContent?(
        request: OpenableContentSaveRequest,
        options?: PluginCancellationOptions,
    ): Promise<OpenableContentSaveResult>;

    /** Prepare the opened Artifact edition as an ordinary attachment in the selected Session. */
    attachOpenableContentToSession?(
        request: AttachOpenableContentToSessionRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<AttachOpenableContentToSessionResultV1>;

    /**
     * Select an exactly qualified destination, optionally with a bounded launch
     * argument and, for a full-page destination, a location under its page root.
     * A bare local id binds to the caller. A structured reference may name any
     * plugin; the host's Surface Registry owns destination admission, scope
     * compatibility, cancellation, and the resulting navigation. The caller is
     * attributed to that host decision but cannot supply a local router or a
     * fallback target.
     */
    openSurface(view: PluginReference, input?: JsonValue, options?: OpenSurfaceOptions): Promise<void>;
    /**
     * Open the existing managed-Machine draft/review for an exact provisioner.
     * Available only on a current admitted Machine mount. The host derives
     * Home/controller from its target; opening performs no native acquisition.
     */
    openManagedMachineConfiguration(
        request: OpenManagedMachineConfigurationRequest,
        options?: PluginCancellationOptions,
    ): Promise<void>;
    /**
     * Open a deployment Environment in Happier's Deployments page: its Overview, one of its receipts
     * (`receiptId`), a tab or a Settings section. Navigation only: it grants nothing, and the page reads
     * the Environment with the viewer's own access. Available on mounts with an active Account; the Home
     * defaults to the mount's. Older hosts do not advertise it.
     */
    openDeployment(request: OpenDeploymentRequest, options?: PluginCancellationOptions): Promise<void>;
    /**
     * Open Happier's canonical Connected Accounts UI, optionally focused on an
     * exact service or qualified account. The host owns routing and admission;
     * plugins never receive credentials or an internal route.
     * Resolves with the chosen account or dismissal. Older hosts return
     * undefined; callers can re-read their existing account options.
     */
    openConnectedAccounts(
        request?: OpenConnectedAccountsRequest,
        options?: PluginCancellationOptions,
    ): Promise<OpenConnectedAccountsResult>;
    /**
     * Open Happier's file picker for the checkout admitted by this surface.
     * With `content` the answer carries the file's bytes, and a surface without
     * a checkout picks on the computer that runs its Actions.
     */
    pickWorkspaceFile(options?: PluginCancellationOptions & Readonly<{ content?: true }>): Promise<PickWorkspaceFileResult>;
    /**
     * Set THIS full-page surface's plugin-local location. Filters and ordering
     * replace the current history entry. Opening a detail from the current `backLocation`
     * pushes one entry; further selections within that detail replace it.
     * Ordinary Back returns to its source and Forward restores the detail.
     * A `backLocation` equal to `subPath` declares no detail step.
     *
     * Resolves with the location the host settled on, which the caller renders.
     * It is not necessarily the requested one. Only a full-page destination has
     * a location; elsewhere the host does not advertise this method.
     */
    replacePageLocation(
        subPath: string,
        options?: PluginCancellationOptions & Readonly<{
            backLocation?: string;
            /** Same-editor native/RNW layout change, including its Back step; retains dirty protection. Hosted document replacement cannot preserve it. */
            preserveUnsavedChanges?: boolean;
            /**
             * Another of this plugin's declared pages that this location presents, when one page shows several of
             * its declared views a lens apart. The host titles its chrome with that view; absent means this page.
             */
            view?: string;
        }>,
    ): Promise<Readonly<{ subPath: string }>>;
    /** Device-local deliberate drafts, scoped by the mounted Home/Account/plugin occurrence. Negotiated in Host API 1.2. */
    deviceState(request: PluginUiDeviceStateRequestV1, options?: PluginCancellationOptions): Promise<PluginUiDeviceStateResultV1>;
    /**
     * Declare this mounted appPage's unsaved edits. The host asks Keep editing / Discard
     * before Back, close or a changed page location. Publish false after saving.
     * Consume replacePageLocation's settled location before retiring a selected editor.
     * This stores no draft and grants no navigation callback. Account/credential
     * retirement clears private state immediately. Unsupported outside a page.
     */
    setUnsavedChanges(isDirty: boolean, options?: PluginCancellationOptions): Promise<void>;
    /**
     * Publish or clear this mounted file's header. Without onHeadPress the App draws no header
     * for the file and reads only `selection`, and from `mode` whether words still wait in it.
     */
    setHead?(head: HostedFileHead | null, options?: PluginCancellationOptions): Promise<void>;
    /** Observe user presses on this mounted file's own header. */
    onHeadPress?(listener: (press: HostedFileHeadPress) => void, options?: PluginCancellationOptions): Promise<Disposable>;
    /**
     * Ordinary plugin-local feedback, delegated to Happier's own presentation
     * owner (§3.4). It is not an approval bypass and does not change ActionSpec
     * present-user policy; an action's intrinsic confirmation stays with the
     * Action executor.
     */
    notify(
        message: string,
        options?: Readonly<{ severity?: InteractionSeverity; signal?: AbortSignal }>,
    ): Promise<void>;
    /**
     * Admit a contributed Action before a caller-owned Account mutation. The host
     * applies enablement and approval through its Action dispatcher, without
     * requiring a daemon. False is a user decline; other refusals reject.
     * Invoke the existing domain writer only after true, with the same signal.
     * Unvalidated input retains the conservative conditional default.
     * The admission is not a reusable grant or a stored token.
     */
    admitAction(action: PluginReference, input?: JsonValue, options?: PluginCancellationOptions): Promise<boolean>;
    /**
     * Ordinary plugin-local confirmation, delegated to Happier's own interaction
     * owner (§3.4). Declining resolves `false`; it never throws to express the
     * user's answer.
     * With `action`, presentation uses that contributed Action's enabled state,
     * manifest default and invoking-surface approval setting. A waiver resolves
     * true without a dialog; unavailable or disabled policy rejects. Use
     * `admitAction` before a caller-owned Account mutation.
     *
     * Withdrawing the question through `signal` is not an answer: the dialog is
     * dismissed, a late answer to it is inert, and the call rejects with a typed
     * host error rather than resolving `false` — a decline the user never made.
     */
    confirm(
        message: string,
        options?: Readonly<{ title?: string; signal?: AbortSignal; action?: PluginReference }>,
    ): Promise<boolean>;
    /**
     * Observe a resource for invalidation (§3.6). Same acknowledged-async
     * establishment contract as {@link PluginUiHostApi.watchContext}.
     *
     * The event is a bounded invalidation SIGNAL, never a payload channel:
     * `readResource` remains the single snapshot authority, so an observer
     * re-reads after an `invalidated` event rather than receiving bytes here.
     *
     * A **packaged** resource is immutable within its generation and does not
     * produce invalidations. A **dynamic** resource is backed by the plugin's
     * registered producer. Hosts can also advertise this method for observable
     * host reads or admitted read authority without a Resource declaration.
     *
     * A `readAuthority` target admits that exact read Action/input and observes
     * only its declared Connected Account purpose. It runs no read handler and
     * returns no digest. `expired_resource` withdraws authority; dispose retained
     * bytes and reacquire cold, including after a transport gap. Older hosts
     * reject this target rather than qualifying it from display metadata.
     *
     * An explicit input selects the same surface Resource operand as readResource.
     */
    watchResource(
        resource: PluginUiResourceWatchReference,
        listener: (event: ResourceSubscriptionEvent) => void,
        options?: PluginCancellationOptions & Readonly<{
            input?: JsonValue;
            /** Retains the exact host-selected operation without terminal consumption. */
            selectedActionInput?: PluginUiSelectedActionInputCarrierV1;
        }>,
    ): Promise<Disposable & Readonly<{
        subscriptionId: string;
        /** Digest admitted by this watch, when the producer supplies one. */
        admittedDigest?: string;
        /** Complete bytes admitted by this watch, when included by the host. */
        initialSnapshot?: ResourceContent;
        /** Result of the selected Action executed to establish this watch. */
        initialActionResult?: JsonValue;
    }>>;
    /** Observe invalidation of the exact openable-content ref bound to this mount. */
    watchOpenableContent(ref: OpenableContentRef, listener: () => void, options?: PluginCancellationOptions): Promise<Disposable>;
    /**
     * A Composer surface resolves its host-bound opener while that mounted
     * document remains current, even when focus moves into the surface. Other
     * mounts resolve the currently focused Composer. Ordinary absence is `null`.
     */
    activeComposer(options?: PluginCancellationOptions): Promise<ComposerRefV1 | null>;
    /** Read one exact Composer scope through the canonical document owner. */
    readComposer(
        ref: ComposerRefV1,
        options?: PluginCancellationOptions,
    ): Promise<ComposerReadResultV1>;
    /** Optional callable support for Discussion scopes; all other scope operations require its advertisement. */
    readDiscussionComposer(
        ref: Extract<ComposerRefV1, { kind: 'discussion' }>,
        options?: PluginCancellationOptions,
    ): Promise<ComposerReadResultV1>;
    /**
     * Observe one exact Composer scope. Establishment and disposal use the
     * same acknowledged-async host resource lifecycle as other subscriptions.
     */
    watchComposer(
        ref: ComposerRefV1,
        listener: (snapshot: ComposerSnapshotV1) => void,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /** Apply one revision-checked Composer transaction atomically. */
    applyComposer(
        ref: ComposerRefV1,
        transaction: ComposerTransactionV1,
        options?: PluginCancellationOptions,
    ): Promise<ComposerTransactionResultV1>;
    /** Request focus for one exact Composer scope. */
    focusComposer(
        ref: ComposerRefV1,
        options?: PluginCancellationOptions,
    ): Promise<ComposerFocusResultV1>;
    /** Set or clear this caller's keyed revision-bound decoration set. */
    setComposerDecorations(
        ref: ComposerRefV1,
        key: string,
        decorations: ComposerDecorationSetV1 | null,
        options?: PluginCancellationOptions,
    ): Promise<ComposerDecorationResultV1>;
    /**
     * Acquire one scoped input-lock lease. The returned disposable is the sole
     * release capability; locks never become a second mutation authority.
     */
    acquireComposerInputLock(
        ref: ComposerRefV1,
        request: ComposerInputLockRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /** Pick and stage media under the host-bound target; caller-supplied paths and bytes are never accepted. */
    pickComposerMedia(
        ref: ComposerRefV1,
        request: ComposerContentPickMediaRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<ComposerContentHandleV1>;
    /** Read one bounded inspection result; stage and transfer identities stay host-private. */
    inspectComposerContent(
        handle: ComposerContentHandleV1,
        request: ComposerContentInspectRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<ComposerContentInspectResultV1>;
    /** Explicitly release an unattached staged-media claim. */
    releaseComposerContent(
        handle: ComposerContentHandleV1,
        options?: PluginCancellationOptions,
    ): Promise<void>;
    /**
     * Read the live state of one Session this Account's client can open:
     * lifecycle, runtime and operational state (the canonical Session
     * awareness projection), where it runs, and its pending permission
     * requests. Resolves `null` for a Session this Account cannot reach.
     *
     * A plugin typically reads the Sessions linked to its own entries; the
     * scope is the Account's own Session visibility, not a plugin ACL.
     */
    readSession(sessionId: string, options?: PluginCancellationOptions & Readonly<{
        /** False omits latestActivity and avoids acquiring transcript-tail activity. Defaults to true. */
        includeActivity?: boolean;
        /** Adds `modelSelection`: the model and connection this Session runs on, when the viewer owns that choice. */
        includeModelSelection?: boolean;
        /** Include the stop word for an archived Session that ended by stopping. */
        includeArchivedStop?: true;
        taskClaimRunIds?: readonly string[];
        /** Include waiting answers on pending permissions when the Home still holds them. */
        includeWaitingAnswer?: true;
    }>): Promise<SessionStateV1 | null>;
    /** Read a visible Machine's display name in this mounted Account; another Home or unknown id is unavailable. */
    readMachineDisplayName(request: ReadMachineDisplayNameRequest, options?: PluginCancellationOptions): Promise<ReadMachineDisplayNameResult>;
    /**
     * Open this mounted Account's exact committed user input in the Session transcript.
     * The existing transcript route owns loading, scrolling and highlighting; resolution
     * means navigation was requested, not that a row has already rendered. Missing inputs,
     * another active Account, retirement and cancellation fail without navigation.
     */
    revealSessionInput(request: RevealSessionInputRequest, options?: PluginCancellationOptions): Promise<void>;
    /**
     * Observe one Session's state. Same acknowledged-async establishment and
     * bounded invalidation signal as {@link PluginUiHostApi.watchResource}:
     * `readSession` stays the one snapshot authority, so an observer re-reads
     * after an `invalidated` event. A Session that becomes unreachable ends
     * the subscription with an `error` event.
     */
    watchSession(
        sessionId: string,
        listener: (event: ResourceSubscriptionEvent) => void,
        options?: PluginCancellationOptions & Readonly<{
            /** Match the read's activity demand; false ignores transcript-only changes. Defaults to true. */
            includeActivity?: boolean;
            /** Match the read's demand for archived stop evidence. */
            includeArchivedStop?: true;
            taskClaimRunIds?: readonly string[];
            /** Match the read's demand for waiting-answer changes. */
            includeWaitingAnswer?: true;
        }>,
    ): Promise<Disposable>;
    /** View one source for this mounted occurrence. Host sources require Action approval. */
    watchLiveStream(
        reference: PluginLiveStreamReferenceV1,
        listener: (event: ResourceSubscriptionEvent) => void,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /** Observe server-authorized presence for an Artifact on the mounted Home. */
    watchPresence(
        location: PluginUiPresenceLocationV1,
        listener: (snapshot: PluginUiPresenceSnapshotV1) => void,
        options?: PluginCancellationOptions,
    ): Promise<Disposable>;
    /**
     * Answer one pending permission request on the user's behalf, from a user
     * action in this plugin UI. The host applies the answer through the same
     * decision owner the Session's own permission prompt uses; it is not a
     * second permission authority, and the answer is the viewer's.
     *
     * Only an answer listed in the request's `answers` is accepted. A request
     * that is no longer pending, a Session this Account cannot reach, or an
     * answer this viewer may not give resolves `refused`; a delivery failure
     * rejects with a typed host error.
     */
    respondToSessionPermission(
        request: SessionPermissionResponseRequestV1,
        options?: PluginCancellationOptions,
    ): Promise<SessionPermissionResponseV1>;
    diagnostic(data: PluginDiagnosticData): void;
    readClipboard(options?: PluginCancellationOptions): Promise<string>;
    writeClipboard(value: string, options?: PluginCancellationOptions): Promise<void>;
    /**
     * Copy one picture (PNG, base64 without a data-URI prefix). Installed only where the person's App can put a
     * picture on its clipboard; rejects when the App or browser refuses. Call it from the press that asks for it.
     */
    writeClipboardImage?(pngBase64: string, options?: PluginCancellationOptions): Promise<void>;
    openExternalLink(url: string, options?: PluginCancellationOptions): Promise<void>;
    /**
     * Open an exact integration resource using the Account's preferred destination. A Share presentation hangs from
     * `options.anchor` on wide layouts when the host can place it; without one it opens centred, and a phone always
     * uses a bottom sheet.
     */
    openResource(resource: import('@happier-dev/protocol/plugins/contributions/ui/resourceLinks').PluginUiHostOpenResourceIntentV1
        | import('@happier-dev/protocol/plugins/contributions/ui/resourceLinks').PluginUiSessionWorkRowTargetV1,
    options?: PluginOpenResourceOptions): Promise<void>;
}

export type PluginOpenResourceOptions = PluginCancellationOptions & Readonly<{
    /**
     * The control that opened it, as `{ rect, viewport }` in this frame's client coordinates, for example
     * `{ rect: button.getBoundingClientRect(), viewport: { width: innerWidth, height: innerHeight } }`.
     */
    anchor?: import('../protocol/resourceIntent.js').PluginUiOpenResourceAnchorV1;
}>;

export type PluginUiHostApiVersion = ReturnType<PluginUiHostApi['version']>;
/**
 * The advertisable method vocabulary is the intersection of the published
 * interface and Protocol's one initial tuple. The exact SDK-interface ↔
 * Protocol closure remains load-bearing in `clientTransport.ts`.
 */
export type SurfaceHostMethod = Extract<
    Exclude<keyof PluginUiHostApi, 'version'>,
    PluginUiHostMethodV1
>;

export interface RenderContext {
    readonly plugin: Readonly<{ id: string; version: string }>;
    readonly surface: SurfaceContext;
    readonly hostApi: PluginUiHostApi;
    readonly signal: AbortSignal;
    /** Host-owned mount activity; updates rerender the retained surface without redefining its lifecycle. */
    readonly activity?: Readonly<{ active: boolean }>;
    /** Resolved host presentation only; geometry never chooses inputs, authority or execution placement. */
    readonly widgetPresentation?: Readonly<{
        /** Named intent when the native rectangle has one; custom native width×height remains unnamed. */
        size?: WidgetSizeV1;
        footprint: WidgetSizeFootprintV1;
        geometry?: Readonly<{ width: number; height: number }>;
        /** Declared fitting room for bounded bodies, including before the viewport is measured. */
        bodyAllowance?: number;
    }>;
    /**
     * The bounded, immutable input the opener passed to
     * `hostApi.openSurface(view, input)` when this surface was selected.
     *
     * It is `undefined` when the surface was opened without input — the host
     * never substitutes a default — and it is replaced, not merged, when an
     * already-selected surface is reopened with new input.
     */
    readonly launchInput?: JsonValue;
    /** One staged explicit open for this mount, even without input; absent on layout restore or reload. */
    readonly launch?: Readonly<{ kind: 'explicit'; input?: JsonValue }>;
    /**
     * The plugin-local location inside a full-page destination (`appPage`) —
     * the remainder of the host-generated route after the page root, `''` at the
     * root itself.
     *
     * The host routes a page at `/plugins/<pluginId>/<localId>/*` and hands the
     * surface only this remainder, so a deep link to
     * `/plugins/notes/notes/work/ideas.md` renders with
     * `subPath: 'work/ideas.md'`. It is canonical: no leading, trailing or
     * repeated separators, so the same location is always the same string.
     *
     * `undefined` on every placement that is not a page — a right-sidebar tab
     * has no location under it, and the host never fabricates one.
     */
    readonly subPath?: string;
}

export type RenderSurface = (
    context: RenderContext,
) => Readonly<{ type: unknown; props: unknown; key: string | null }> | null;
