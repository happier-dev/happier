import * as React from 'react';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { Text } from '@/components/ui/text/Text';
import type { PluginUiReviewContextV1 } from '@happier-dev/protocol/plugins/ui';
import { useAppShellPluginUiPageProjection, useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { DetailsPaneSlotHost } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { resolvePluginPageForRoute, selectPluginPagePlacements, usePluginPages, type PluginPage } from '@/components/plugins/pages/pluginPages';
import { buildPluginPageRoutePath, type PluginPageTarget, type PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';
import { PluginPageLaunchInputScope, usePluginPageCatalogActivationHandler, usePluginPageDestinationHandler } from '@/components/plugins/pages/pluginPageNavigation';
import { PluginSurfaceDestinationNavigationBindingProvider, usePluginSurfaceDestinationNavigationBinding, usePluginSurfaceDestinationNavigationBindingForScope, useRegisterPluginSurfaceDestinationNavigationOwner } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { t } from '@/text';
import { PluginInlineSurfaceHost } from '@/components/plugins/surfaces/PluginSurfaceHost';
import { selectRenderablePluginInlineSurfacePlacementsForRole } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { PluginUiProjectionMachineObservers } from '@/components/appShell/plugins/PluginUiProjectionMachineObservers';
import { ScopedPluginUiOriginPublicationContext, useScopedPluginAccountUiProjection, useScopedPluginUiPublicationProjection } from '@/components/plugins/projection/useScopedPluginUiProjection';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

const PluginPageContent = React.lazy(() => import('@/components/plugins/pages/PluginPageContent')
  .then(module => ({ default: module.PluginPageContent })));

type FindingContext = Extract<PluginUiReviewContextV1, { kind: 'finding' }>;
type OptionsContext = Extract<PluginUiReviewContextV1, { kind: 'engineOptions' }>;

/** Called only inside the opened, readable finding; extension fallback preserves data without its plugin. */
export function ReviewFindingPluginContent(props: Readonly<{
  reviewId: string; commentId: string; extensions: Readonly<Record<string, FindingContext['extension']>>; serverId: string;
}>) {
  const contexts = React.useMemo(() => Object.entries(props.extensions).map(([namespace, extension]): FindingContext =>
    ({ kind: 'finding', reviewId: props.reviewId, commentId: props.commentId, namespace, extension })),
  [props.extensions, props.reviewId, props.commentId]);
  return contexts.length === 0 ? null : <ReviewHomePlugins serverId={props.serverId}>
    {runtime => contexts.map(review => <ReviewPluginSurfaceBinding
      key={review.namespace} runtime={runtime} serverId={props.serverId} review={review} />)}
  </ReviewHomePlugins>;
}

export function ReviewEngineOptionsPluginContent(props: Readonly<{
  pluginId: string; engineId: string; profileId: string; options: OptionsContext['options']; serverId: string;
}>) {
  const review = React.useMemo((): OptionsContext => ({ kind: 'engineOptions', engineId: props.engineId,
    profileId: props.profileId, options: props.options }), [props.engineId, props.profileId, props.options]);
  return <ReviewHomePlugins serverId={props.serverId}>
    {runtime => <ReviewPluginSurfaceBinding runtime={runtime} serverId={props.serverId} pluginId={props.pluginId}
      review={review} />}
  </ReviewHomePlugins>;
}

type HomePluginsContent = (projection: ReturnType<typeof useAppShellPluginUiPageProjection>) => React.ReactNode;

/** The plugins of the Home a Review belongs to: the shell's while that Home has focus, else those its page already reads. */
function ReviewHomePlugins(props: Readonly<{ serverId: string; children: HomePluginsContent }>) {
  const shellLifetime = useAppShellPluginUiProjection(value => value.accountLifetime);
  const page = React.useContext(ScopedPluginUiOriginPublicationContext);
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  if (!binding?.isCurrent() || areServerAccountScopesEqual(binding.scope, shellLifetime?.scope ?? null)) {
    return <FocusedHomePlugins>{props.children}</FocusedHomePlugins>;
  }
  return page && areServerAccountScopesEqual(page.accountLifetime.scope, binding.scope)
    ? <AddressedPagePlugins page={page}>{props.children}</AddressedPagePlugins>
    : <AddressedHomePlugins accountLifetime={binding}>{props.children}</AddressedHomePlugins>;
}

function FocusedHomePlugins(props: Readonly<{ children: HomePluginsContent }>) {
  return <>{props.children(useAppShellPluginUiPageProjection())}</>;
}

function AddressedPagePlugins(props: Readonly<{
  page: Parameters<typeof useScopedPluginUiPublicationProjection>[0]; children: HomePluginsContent;
}>) {
  return <>{props.children(useScopedPluginUiPublicationProjection(props.page).projection)}</>;
}

function AddressedHomePlugins(props: Readonly<{ accountLifetime: ServerAccountScopeLifetime; children: HomePluginsContent }>) {
  const { binding, projection, targets } = useScopedPluginAccountUiProjection(props.accountLifetime);
  return <ScopedPluginUiOriginPublicationContext.Provider value={binding}>
    <PluginUiProjectionMachineObservers addressed accountLifetime={binding.accountLifetime}
      serverId={binding.accountLifetime.scope.serverId} targets={targets} publication={binding.publication} />
    {props.children(projection)}
  </ScopedPluginUiOriginPublicationContext.Provider>;
}

type ReviewPageProps = Readonly<{
  reviewId: string; serverId: string | null; accountLifetime?: ServerAccountScopeLifetime | null; selection?: PluginReviewPageSelection | null;
  children: (menu: readonly PageHeaderMenuAction[]) => React.ReactNode;
}>;

/** The opened Artifact lends its identity; the ordinary page owner retains navigation and companions. */
export function ReviewPagePluginContent(props: ReviewPageProps) {
  const shellLifetime = useAppShellPluginUiProjection(value => value.accountLifetime);
  const lifetime = props.accountLifetime;
  if (lifetime?.isCurrent() && !areServerAccountScopesEqual(lifetime.scope, shellLifetime?.scope ?? null)) {
    return <AddressedHomePlugins accountLifetime={lifetime}>
      {projection => <ReviewPageCatalog {...props} projection={projection} />}
    </AddressedHomePlugins>;
  }
  return <FocusedReviewPageCatalog {...props} />;
}

function FocusedReviewPageCatalog(props: ReviewPageProps) {
  const projection = useAppShellPluginUiPageProjection();
  const matches = projection.accountLifetime?.isCurrent() && props.serverId
    && (props.accountLifetime === undefined
      ? areServerProfileIdentifiersEquivalent(projection.accountLifetime.scope.serverId, props.serverId)
      : areServerAccountScopesEqual(projection.accountLifetime.scope, props.accountLifetime?.scope ?? null));
  return <ReviewPageCatalog {...props} projection={matches ? projection : { ...projection, pluginUiProjection: null, accountLifetime: null }} />;
}

function ReviewPageCatalog(props: ReviewPageProps & Readonly<{
  projection: ReturnType<typeof useAppShellPluginUiPageProjection>;
}>) {
  const { projection, ...reviewPageProps } = props;
  const locale = usePreferredLanguage();
  const localize = usePluginLocalizedTextResolver({ projection: projection.pluginUiProjection, locale });
  const target = React.useMemo(() => ({ kind: 'app' as const,
    context: { kind: 'review' as const, reviewId: props.reviewId, serverId: props.serverId } }), [props.reviewId, props.serverId]);
  const placements = React.useMemo(() => selectPluginPagePlacements(projection.pluginUiProjection,
    { container: 'appPage', targetKind: 'app' }, 'review'), [projection.pluginUiProjection]);
  const pages = usePluginPages({ target, placements, localize, accountLifetime: projection.accountLifetime });
  return <PluginPageLaunchInputScope pluginUiProjection={projection.pluginUiProjection} target={target} pages={pages}>
    <ReviewPageNavigation {...reviewPageProps} projection={projection} target={target} pages={pages} />
  </PluginPageLaunchInputScope>;
}

function ReviewPageNavigation(props: ReviewPageProps & Readonly<{
  target: PluginPageTarget; pages: readonly PluginPage[]; projection: ReturnType<typeof useAppShellPluginUiPageProjection>;
}>) {
  const enclosing = usePluginSurfaceDestinationNavigationBinding();
  const placements = React.useMemo(() => props.pages.map(page => page.placement), [props.pages]);
  const binding = usePluginSurfaceDestinationNavigationBindingForScope({ placements,
    projection: props.projection.pluginUiProjection, targetKind: 'app',
    accountLifetime: props.projection.accountLifetime, enclosingOpenSurface: enclosing?.openSurface });
  const handler = usePluginPageDestinationHandler({ pages: props.pages });
  const owner = React.useMemo(() => ({ container: 'appPage' as const, handler }), [handler]);
  useRegisterPluginSurfaceDestinationNavigationOwner(owner, binding);
  const activate = usePluginPageCatalogActivationHandler();
  const menu = React.useMemo(() => props.pages.map((page): PageHeaderMenuAction => ({ id: page.id,
    title: page.label, disabled: Boolean(page.disabledReason), onSelect: () => activate(page) })), [props.pages, activate]);
  const selection = props.selection;
  const page = selection ? resolvePluginPageForRoute({ pages: props.pages, ...selection }) : null;
  const review = React.useMemo(() => ({ kind: 'page' as const, reviewId: props.reviewId }), [props.reviewId]);
  const routePathFor = React.useCallback((subPath: string, view: string | null) => buildPluginPageRoutePath({
    ...props.target, pluginId: selection?.pluginId ?? '', localId: selection?.localId ?? '', subPath, view,
  }), [props.target, selection?.pluginId, selection?.localId]);
  const title = page?.label ?? t('pluginSurfaces.appPage.title');
  const renderContent = React.useCallback((content: React.ReactElement) => <DetailsPaneSlotHost
    testID="review-plugin-page-details" mainColumn={{ hideLabel: t('panes.mainColumn.hidePage', { title }),
      showLabel: t('panes.mainColumn.showPage', { title }), identity: { name: title } }}>{content}</DetailsPaneSlotHost>, [title]);
  return <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
    {selection ? <React.Suspense fallback={<Text>{t('common.loading')}</Text>}><PluginPageContent {...selection} page={page} views={props.pages} projection={props.projection}
      initialView={selection.view} routePathFor={routePathFor} reviewContext={review} renderContent={renderContent} appChrome /></React.Suspense>
      : props.children(menu)}
  </PluginSurfaceDestinationNavigationBindingProvider>;
}

/** Physical insertion consumes the same admitted projection/currentness as other contextual plugin slots. */
function ReviewPluginSurfaceBinding(props: Readonly<{
  runtime: PluginUiProjectionCurrentness; review: FindingContext | OptionsContext; serverId: string; pluginId?: string;
}>) {
  const { runtime, review } = props;
  const isHostCurrent = React.useCallback(() => runtime.interactionEnabled
    && runtime.accountLifetime?.isCurrent() === true, [runtime.accountLifetime, runtime.interactionEnabled]);
  const serverId = runtime.accountLifetime?.scope.serverId;
  if (!runtime.pluginUiProjection || !serverId
    || !areServerProfileIdentifiersEquivalent(serverId, props.serverId)) {
    return review.kind === 'finding' ? <ReviewFindingExtensionFallback review={review} /> : null;
  }
  const host = { serverId, machineId: runtime.machineId, platform: runtime.platform,
    pluginUiProjection: runtime.pluginUiProjection, projectionInteractionEnabled: runtime.interactionEnabled,
    isHostCurrent, reviewContext: review };
  const role = review.kind === 'finding' ? 'reviewFinding' : 'reviewEngineOptions';
  const pluginId = review.kind === 'finding' ? review.namespace : props.pluginId;
  const placements = selectRenderablePluginInlineSurfacePlacementsForRole(runtime.pluginUiProjection, role)
    .filter(placement => placement.binding.surface.pluginId === pluginId);
  if (placements.length === 0 && review.kind === 'finding') return <ReviewFindingExtensionFallback review={review} />;
  return <>{placements.map(placement =>
      <PluginInlineSurfaceHost key={placement.id} placement={placement} inlineMount={{ role, presentation: 'content' }} {...host} />)}</>;
}

/** What the tool noted for itself: kept for whoever looks for it, never part of the finding a person reads. */
function ReviewFindingExtensionFallback({ review }: Readonly<{ review: FindingContext }>) {
  const lines = React.useMemo(() => [{ key: review.namespace, label: review.namespace, value: JSON.stringify(review.extension, null, 2) }],
    [review.extension, review.namespace]);
  return <TechnicalDetailsDisclosure testID={`review-finding-extension-fallback:${review.namespace}`}
    title={t('approvals.technicalDetails')} lines={lines} />;
}
