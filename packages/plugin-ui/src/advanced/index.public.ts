/**
 * Explicit composition hooks for trusted authors and host-owned test fixtures.
 *
 * Ordinary artifact entries use `defineUiSurface` from the package root. These
 * APIs are intentionally separate because their callers own provider lifetime
 * or Resource-store construction and therefore also own the corresponding
 * host/context boundary.
 */
/** Core host geometry, not ordinary plugin author presentation choices. */
export { HAPPIER_COLLECTION_RAIL_WIDTH_PX } from '../presentation/layout/pageMetrics.js';
/** Core and hosted guest frames use the same pinned question-header geometry. */
export { HappierPinnedQuestionHeaderControls } from '../presentation/layout/ModalHeader.js';
/** Host-owned sectioned page rails use Timeline's heading and row presentation. */
export { TimelineHeading, TimelineRow } from '../components/Timeline.js';
/** A host selection bar drawn outside `List.SelectionActionBar` declares itself, so the list draws no second one. */
export { useListSelectionBarPresence } from '../components/ListMultiSelection.js';
/** Native host controls retain focus when a semantic role change replaces their DOM element. */
export { useHappierFocusableRef } from '../presentation/interaction/focusRef.js';
/** Host overlays carry the originating surface values to their native render root. */
export { usePluginUiSurfaceBridge } from '../components/surfaceBridge.js';
/** The host place that takes bridged content (the details pane) says whether that place is on screen. */
export { HappierUiAnimationActivityProviderInternal as PluginUiPresentationActivityProvider } from '../environment/context.js';
export { resolveHappierRowTitleMetaPlacement } from '../presentation/layout/pageMetrics.js';
export {
  PluginUiHostPresentationScope,
  PluginUiProvider,
  type PluginUiProviderProps,
} from '../components/PluginUiProvider.js';
/** What a same-realm host supplies to public components it mounts (a surface, or its own page). */
export type {
  PluginUiDetailsPaneHost,
  PluginUiDetailsPanePresentation,
  PluginUiPresentationHost,
  PluginUiSessionPartPresentation,
  PluginUiHomeChannelAppPlace,
  PluginUiHomeChannelApps,
  PluginUiMachineRoleOff,
  PluginUiMachineTarget,
  PluginUiWaitingMachine,
  PluginUiWidgetAreaPresentation,
} from '../presentationHost/context.js';
export { useChannelWakeRenderer, useHomeChannelApps, useMachineRoleOff, usePageFieldOpen, usePluginSettingsLink, useProjectFolderAudienceGroupNames, useWaitingMachine } from '../presentationHost/context.js';
/** The same claim owner backs author-side suppression and host-side Session arrangements. */
export {
  createSessionPartClaims,
  useSessionPartClaim,
  type SessionPartClaims,
  type SessionPartKind,
} from '../presentationHost/sessionPartClaims.js';
/** The host's one sentence about a part that cannot run now, said by the failure state that claims it. */
export {
  PluginUiSurfaceNoticeContext,
  SurfaceStateContentContext,
  useReportSurfaceStateContent,
  type SurfaceStateContentReport,
  useClaimedPluginUiSurfaceNotice,
  type PluginUiSurfaceNotice,
} from '../presentationHost/surfaceNotice.js';
/** Private host composition: physical scrollers pass the incumbent activity owner to widgets. */
export {
  PluginUiScrollActivityProvider,
  useOptionalPluginUiScrollActivityTracker,
  type PluginUiScrollActivityTracker,
} from '../presentationHost/scrollActivity.js';
/** Renders its children only while its row-sized layer is in view: the clipped web viewport, or the page's tracked viewport. */
export { CollectionRowVisibility } from '../components/collectionRowVisibility.js';
export {
  PluginHostApiProvider,
  type PluginHostApiProviderProps,
} from '../hostApi/context.js';
export { useFindSurfaceRegistrationWithHost, type FindSurfaceRegistrationHost } from '../presentation/find/useFindSurfaceRegistration.js';
/**
 * Byte admission for a renderable packaged image.
 *
 * A host adapter that acquires image bytes outside the Resource store admits
 * them here, off the render path, exactly as the store does when a read
 * resolves. Presentation can only read what an owner admitted, so an
 * unadmitted or over-ceiling mark presents the neutral text fallback instead of
 * making a render pay to find out.
 */
export {
  HAPPIER_MAX_RENDERABLE_IMAGE_BYTES,
  HAPPIER_MAX_RENDERABLE_IMAGE_PIXELS,
  HAPPIER_RENDERABLE_IMAGE_CONTENT_TYPE,
  materializeHappierRenderableImage,
  type HappierRenderableImageAdmission,
  type HappierRenderableImageRefusal,
  type HappierRenderableImageSource,
} from '../presentation/content/renderableImage.js';
export {
  createPluginUiHostApiResourceClient,
  createPluginUiResourceStore,
  pluginUiResourceReferenceKey,
  pluginUiResourceReferenceLabel,
  isPluginUiResourceReadAuthorityLost,
  type PluginUiResourceAccountLifetime,
  type PluginUiResourceClient,
  type PluginUiResourceEntry,
  type PluginUiResourceStore,
} from '../hostApi/resourceStore.js';

export {
  createPluginUiActionBindingPresentation,
  type PluginUiActionBindingCommit,
} from '../presentationHost/actionBindingPresentation.js';

/** Host-owned rows that share a physical page with authored Collections. */
export { PageCollectionVirtualizer, type PageCollectionGeometry } from '../presentation/collection/pageCollectionVirtualizer.js';
export type { CollectionVirtualizerRequest } from '../presentation/collection/collectionVirtualizer.js';

export { useOptionalArtifactCoverPresenter } from '../presentationHost/context.js';
export type { ArtifactCoverAddress, ArtifactCoverFrame, ArtifactCoverPresenter, ArtifactCoverRequest } from '../presentationHost/artifactCoverPresentation.js';
