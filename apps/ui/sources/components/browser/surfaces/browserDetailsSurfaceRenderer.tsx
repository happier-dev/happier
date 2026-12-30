import type { BrowserProfileV1 } from '@happier-dev/protocol/browser/profile/v1';
import { bindBrowserSurfaceSessionIdToAccountV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import { BrowserViewTargetV1Schema, type BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import type { BrowserPlatformV1 } from '@happier-dev/protocol/browser/view/v1';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserOpenEngineOverride } from '@/sync/domains/browser/adapters/selection';
import type { FeatureDecision } from '@happier-dev/protocol/features/decision';
import * as React from 'react';

import { resolveBrowserSurfacePlatform, useBrowserSurfaceHostFeed } from './useBrowserSurfaceHostProps';

import type {
    DetailsSurfaceRendererV1,
    DetailsSurfaceRenderInputV1,
} from '@/components/appShell/panes/details/surfaces';
import {
    createBrowserViewState,
    openBrowserTarget,
} from '@/sync/domains/browser/store';
import {
    resolveBrowserTargetOpenOptions,
    resolveBrowserViewTargetReplacementTab,
    type OpenBrowserViewTarget,
} from './openBrowserTargetInWorkspace';
import type { BrowserLaunchpadRow } from '@/sync/domains/browser/targets';
import type { BrowserPreviewProxyDiagnosticsProjection } from '@/sync/domains/browser/diagnostics';
import type { BrowserControlState } from '@/sync/domains/browser/control';
import { useBrowserDaemonControlTransport } from '@/sync/domains/browser/control';
import type { DesktopWebViewNativeAvailability } from '@/sync/domains/browser/adapters/desktopWebView';
import { useDesktopWebViewNativeAvailability } from '@/sync/domains/browser/adapters/useDesktopWebViewNativeAvailability';
import { resolveLocalBrowserProfile } from '@/sync/domains/browser/profiles/localBrowserProfile';
import type { LocalServiceLauncherState } from '@/sync/domains/local/services/launch';
import type { LocalServicePreviewState } from '@/sync/domains/local/services/preview/store';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { PluginBrowserProjectionModel } from '@/sync/domains/plugins/browser/actions';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';

import { browserSurfaceFeatureScope } from './browserSurfaceAvailability';

import {
    BrowserSurfaceHost,
    mergeBrowserSurfaceProductModels,
} from './BrowserSurfaceHost';
import type { BrowserSurfaceProductModels, BrowserSurfaceViewStateChange } from './BrowserSurfaceHost';
import type { BrowserTargetSwitcherProps } from './BrowserTargetSwitcher';
import { useBrowserTargetSwitcherProps } from './useBrowserTargetSwitcherProps';
import {
    createBrowserSurfaceSessionId,
    readBrowserViewDetailsResource,
    readBrowserViewLaunchpadResource,
} from './browserSurfaceDetailsTabModel';

/**
 * The internal resource contract of the {@link BrowserDetailsSurface} HOST component. This is NOT a
 * workspace tab resource kind (the only workspace browser tab kind is `browser-view`); it is the
 * shape the renderer maps a `browser-view` tab resource onto, and which `SessionBrowserSurfaceTab`
 * passes directly when it embeds the host outside the details workspace.
 */
export type BrowserDetailsSurfaceResource = Readonly<{
    kind: 'browserSurface';
    mode?: unknown;
    target?: unknown;
    browserTarget?: unknown;
    browserSessionId?: unknown;
    viewId?: unknown;
    platform?: unknown;
    currentUrl?: unknown;
    currentUrlExpiresAt?: unknown;
    engineOverride?: unknown;
}>;

type BrowserDetailsSurfaceViewTargetChange = Readonly<{
    browserSessionId: string;
    viewId: string;
    target: BrowserViewTargetV1;
}>;

export type BrowserDetailsSurfaceRendererOptions = Readonly<{
    visible?: boolean;
    presentationSlotId?: string;
    keepAliveAboveRouter?: boolean;
    localServicePreviewState?: LocalServicePreviewState | null;
    localServicePreviewServerId?: string | null;
    localServiceLauncherState?: LocalServiceLauncherState | null;
    /** Session launcher scope; project augmentation does not turn a workspace feed into a Session feed. */
    sessionId?: string | null;
    // W2-A-1 / A3: the machine/server scope used to build the UI→daemon control transport so a
    // daemon-authoritative (chromiumSidecar/streamedBrowserSurface) view in this workspace tab
    // dispatches reload/stop/navigate through the daemon control broker.
    machineId?: string | null;
    serverId?: string | null;
    pluginUiProjection?: PluginUiProjectionModel | null;
    pluginAccountLifetime?: ServerAccountScopeLifetime | null;
    pluginUiInteractionEnabled?: boolean;
    pluginBrowserProjection?: PluginBrowserProjectionModel | null;
    pluginBrowserActionSessionId?: string | null;
    platform?: BrowserPlatformV1;
    launchpadRows?: readonly BrowserLaunchpadRow[];
    localServiceTargets?: readonly import('@/sync/domains/local/services/launch').LocalServiceLaunchTarget[];
    launchpadRefreshStatus?: 'idle' | 'refreshing' | 'error';
    launchpadRefreshError?: string | null;
    onRefreshLaunchpad?: () => void;
    onOpenTarget?: OpenBrowserViewTarget;
    /**
     * A phone page with no tab strip (lab Qp): the strip's + moves into the page's ⋯, with its ×
     * (the page's Close tab).
     */
    onOpenNewTab?: () => void;
    productModels?: BrowserSurfaceProductModels;
    browserFeatureDecision?: FeatureDecision | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
    supplementalDiagnostics?: BrowserPreviewProxyDiagnosticsProjection | null;
    browserRecording?: React.ComponentProps<typeof BrowserSurfaceHost>['browserRecording'];
    targetSwitcher?: BrowserTargetSwitcherProps | null;
    nowMs?: () => number;
}>;

function readBrowserTarget(value: unknown): BrowserViewTargetV1 | null {
    const parsed = BrowserViewTargetV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0
        ? value.trim()
        : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value)
        ? value
        : undefined;
}

function readBrowserPlatform(value: unknown): BrowserPlatformV1 | undefined {
    return value === 'web' || value === 'desktop' || value === 'ios' || value === 'android'
        ? value
        : undefined;
}

function createInitialBrowserState(params: Readonly<{
    browserSessionId: string;
    viewId?: string;
    target: BrowserViewTargetV1 | null;
    browserFeatureDecision?: FeatureDecision | null;
    browserProfile?: BrowserProfileV1 | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
    platform: BrowserPlatformV1;
    currentUrl?: string;
    currentUrlExpiresAt?: number;
    engineOverride?: BrowserOpenEngineOverride;
}>): BrowserControlState {
    const target = params.target;
    if (!target) {
        return createBrowserViewState();
    }
    // Share the open-options/seed resolver with the open-routing owner so the record this host
    // mounts is byte-for-byte the record the opener seeded for the same target identity.
    return openBrowserTarget(createBrowserViewState(), target, resolveBrowserTargetOpenOptions({
        browserSessionId: params.browserSessionId,
        ...(params.viewId ? { viewId: params.viewId } : {}),
        target,
        browserFeatureDecision: params.browserFeatureDecision,
        browserProfile: params.browserProfile,
        desktopWebViewAvailability: params.desktopWebViewAvailability,
        allowExternalUrlBrowsing: params.allowExternalUrlBrowsing,
        platform: params.platform,
        currentUrl: params.currentUrl,
        currentUrlExpiresAt: params.currentUrlExpiresAt,
        engineOverride: params.engineOverride,
    }));
}

export function BrowserDetailsSurface(props: Readonly<{
    resource: BrowserDetailsSurfaceResource;
    presentationSlotId: string;
    keepAliveAboveRouter?: boolean;
    active?: boolean;
    visible?: boolean;
    localServicePreviewState?: LocalServicePreviewState | null;
    localServicePreviewServerId?: string | null;
    localServicePreviewAdmission?: Readonly<{ targetId: string; previewId: string }>;
    localServiceLauncherState?: LocalServiceLauncherState | null;
    /** Session launcher scope; project augmentation does not turn a workspace feed into a Session feed. */
    sessionId?: string | null;
    workspaceRefId?: string | null;
    workspaceRoot?: string | null;
    machineId?: string | null;
    serverId?: string | null;
    pluginUiProjection?: PluginUiProjectionModel | null;
    pluginAccountLifetime?: ServerAccountScopeLifetime | null;
    pluginUiInteractionEnabled?: boolean;
    pluginBrowserProjection?: PluginBrowserProjectionModel | null;
    pluginBrowserActionSessionId?: string | null;
    platform?: BrowserPlatformV1;
    launchpadRows?: readonly BrowserLaunchpadRow[];
    localServiceTargets?: readonly import('@/sync/domains/local/services/launch').LocalServiceLaunchTarget[];
    launchpadRefreshStatus?: 'idle' | 'refreshing' | 'error';
    launchpadRefreshError?: string | null;
    onRefreshLaunchpad?: () => void;
    onOpenTarget?: OpenBrowserViewTarget;
    /**
     * A phone page with no tab strip (lab Qp): the strip's + and × move into the page's ⋯, and the
     * page's own Close tab closes this tab rather than only its view.
     */
    onOpenNewTab?: () => void;
    onCloseTab?: () => void;
    onFocusTab?: React.ComponentProps<typeof BrowserSurfaceHost>['onFocusTab'];
    productModels?: BrowserSurfaceProductModels;
    browserFeatureDecision?: FeatureDecision | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
    supplementalDiagnostics?: BrowserPreviewProxyDiagnosticsProjection | null;
    browserRecording?: React.ComponentProps<typeof BrowserSurfaceHost>['browserRecording'];
    targetSwitcher?: BrowserTargetSwitcherProps | null;
    onViewTargetChange?: (input: BrowserDetailsSurfaceViewTargetChange) => void;
    onViewStateChange?: (input: BrowserSurfaceViewStateChange) => void;
    nowMs?: () => number;
    testID?: string;
}>): React.ReactElement | null {
    const target = readBrowserTarget(props.resource.target) ?? readBrowserTarget(props.resource.browserTarget);
    if (!target && props.resource.mode !== 'launchpad') {
        return null;
    }

    const platform = resolveBrowserSurfacePlatform(
        readBrowserPlatform(props.resource.platform) ?? props.platform,
    );
    const launchpad = props.resource.mode === 'launchpad';
    const localServicePreview = target?.kind === 'localServicePreview';
    const followsLocalServicePreview = localServicePreview && props.localServicePreviewState === undefined;
    const liveFeed = useBrowserSurfaceHostFeed({
        accountLifetime: props.pluginAccountLifetime,
        machineId: props.machineId,
        serverId: props.serverId,
        sessionId: props.sessionId,
        workspaceRefId: props.workspaceRefId,
        workspaceRoot: props.workspaceRoot,
        platform,
        enabled: (props.launchpadRows === undefined && (launchpad || localServicePreview)) || followsLocalServicePreview,
        // A visible preview needs the same Machine watch to learn when its Service ends.
        launcherEnabled: (launchpad || followsLocalServicePreview) && props.visible !== false && props.active !== false,
        launcherState: props.localServiceLauncherState,
        localServicePreviewState: props.localServicePreviewState,
        // This leaf is already cold-gated by the workspace. A visited Browser keeps its
        // existing native-preview lease custody; inventory/launcher demand still follows visibility.
        previewPresentationPolicy: 'retained',
        pluginBrowserProjection: props.pluginBrowserProjection,
        pluginUiProjection: props.pluginUiProjection,
        nowMs: props.nowMs,
    });
    const addressedBrowserSessionId = readOptionalString(props.resource.browserSessionId);
    const surfaceSessionId = addressedBrowserSessionId ?? createBrowserSurfaceSessionId(['slot', props.presentationSlotId]);
    const borrowedAccountLifetime = useSessionViewerSourceAccountLifetime();
    const accountId = (props.pluginAccountLifetime ?? borrowedAccountLifetime ?? captureActiveServerAccountScopeLifetime())?.scope.accountId;
    const browserSessionId = bindBrowserSurfaceSessionIdToAccountV1(surfaceSessionId, accountId);
    const { onViewStateChange: reportViewState, onViewTargetChange: reportViewTarget } = props;
    // The tab keeps the id it was opened with.
    const onViewStateChange = React.useMemo(() => reportViewState && ((change: BrowserSurfaceViewStateChange) => reportViewState(
        change.browserSessionId === browserSessionId ? { ...change, browserSessionId: surfaceSessionId } : change)),
    [reportViewState, browserSessionId, surfaceSessionId]);
    const onViewTargetChange = React.useMemo(() => reportViewTarget && ((change: BrowserDetailsSurfaceViewTargetChange) => reportViewTarget(
        change.browserSessionId === browserSessionId ? { ...change, browserSessionId: surfaceSessionId } : change)),
    [reportViewTarget, browserSessionId, surfaceSessionId]);
    const viewId = readOptionalString(props.resource.viewId);
    const currentUrl = readOptionalString(props.resource.currentUrl);
    const currentUrlExpiresAt = readOptionalNumber(props.resource.currentUrlExpiresAt);
    const parsedEngineOverride = BrowserOpenViewCommandV1Schema.shape.engineOverride.safeParse(props.resource.engineOverride);
    const engineOverride = parsedEngineOverride.success ? parsedEngineOverride.data : undefined;
    const targetIdentity = React.useMemo(
        () => (target ? JSON.stringify(target) : 'launchpad'),
        [target],
    );
    const addressedBrowserFeatureDecision = useFeatureDecision(props.browserFeatureDecision ? null : 'browser',
        browserSurfaceFeatureScope(props.serverId ?? props.pluginAccountLifetime?.scope.serverId
            ?? borrowedAccountLifetime?.scope.serverId ?? props.localServicePreviewServerId ?? liveFeed.localServicePreviewServerId));
    const browserFeatureDecision = props.browserFeatureDecision ?? addressedBrowserFeatureDecision;
    const desktopWebViewAvailability = useDesktopWebViewNativeAvailability({
        platform,
        availability: props.desktopWebViewAvailability,
    });
    const sendDaemonCommand = useBrowserDaemonControlTransport({
        machineId: props.machineId,
        serverId: props.serverId,
        sessionId: props.pluginBrowserActionSessionId,
    });
    const liveTargetSwitcher = useBrowserTargetSwitcherProps({
        enabled: props.targetSwitcher === undefined && props.visible !== false && props.active !== false && Boolean(props.machineId),
        machineId: props.machineId,
        serverId: props.serverId,
        sessionId: props.sessionId ?? props.pluginBrowserActionSessionId,
        browserSessionId: addressedBrowserSessionId ? browserSessionId : undefined,
        initialTarget: engineOverride === 'userBrowser' ? 'userBrowser' : 'managed',
    });
    const resolvedTargetSwitcher = props.targetSwitcher !== undefined ? props.targetSwitcher : liveTargetSwitcher;
    const productModels = React.useMemo(() => mergeBrowserSurfaceProductModels(props.productModels, {
        browserRecording: props.browserRecording,
        supplementalDiagnostics: props.supplementalDiagnostics,
    }), [props.browserRecording, props.productModels, props.supplementalDiagnostics]);
    // The in-app browser engines (desktop WebKit child view, web iframe, native WebView) are not
    // daemon-backed and so carry no daemon-issued profile; fall back to the host-local default so
    // the target policy never fails closed with `profile_missing` (which would leave an opened
    // external URL stuck on the launchpad empty-state). An explicitly supplied profile still wins.
    const browserProfile = resolveLocalBrowserProfile(productModels?.browserProfile?.profile ?? null);
    const selectionContextKey = [
        browserFeatureDecision?.state ?? 'unknown',
        browserFeatureDecision?.blockerCode ?? 'none',
        browserProfile?.profileId ?? 'no-profile',
        desktopWebViewAvailability?.available === true ? 'desktop-webview-available' : 'desktop-webview-unavailable',
        desktopWebViewAvailability?.disabledReasons.join(',') ?? 'no-native-reason',
        props.allowExternalUrlBrowsing === false ? 'external-disabled' : 'external-enabled',
        engineOverride ?? 'default-engine',
    ].join(':');
    const initialBrowserState = React.useMemo(
        () => createInitialBrowserState({
            browserSessionId,
            ...(viewId ? { viewId } : {}),
            target,
            browserFeatureDecision,
            browserProfile,
            desktopWebViewAvailability,
            allowExternalUrlBrowsing: props.allowExternalUrlBrowsing,
            platform,
            currentUrl,
            currentUrlExpiresAt,
            engineOverride,
        }),
        [
            browserSessionId,
            currentUrl,
            currentUrlExpiresAt,
            engineOverride,
            browserFeatureDecision,
            browserProfile,
            desktopWebViewAvailability,
            platform,
            props.allowExternalUrlBrowsing,
            target,
            viewId,
        ],
    );

    return (
        <BrowserSurfaceHost
            browserSessionId={browserSessionId}
            platform={platform}
            initialBrowserState={initialBrowserState}
            surfaceKey={`${browserSessionId}:${viewId ?? ''}:${targetIdentity}:${platform}:${selectionContextKey}`}
            presentationSlotId={props.presentationSlotId}
            keepAliveAboveRouter={props.keepAliveAboveRouter ?? true}
            visible={props.visible ?? props.active ?? true}
            active={props.active ?? true}
            localServicePreviewState={props.localServicePreviewState}
            localServicePreviewAdmission={props.localServicePreviewAdmission}
            localServicePreviewServerId={props.localServicePreviewServerId === undefined ? liveFeed.localServicePreviewServerId : props.localServicePreviewServerId}
            pluginUiProjection={props.pluginUiProjection}
            pluginAccountLifetime={props.pluginAccountLifetime}
            pluginUiInteractionEnabled={props.pluginUiInteractionEnabled}
            pluginBrowserProjection={props.pluginBrowserProjection}
            pluginBrowserActionContext={{
                machineId: props.machineId,
                serverId: props.serverId,
                sessionId: props.pluginBrowserActionSessionId,
            }}
            productModels={productModels}
            launchpadRows={props.launchpadRows ?? liveFeed.feed.rows}
            localServiceTargets={props.localServiceTargets ?? liveFeed.feed.localServiceTargets}
            localServiceAddressScope={props.machineId ? { machineId: props.machineId,
                ...(props.sessionId ? { sessionId: props.sessionId } : {}),
                ...(props.workspaceRoot ? { scope: 'workspace', workspaceRoot: props.workspaceRoot } : {}) } : undefined}
            launchpadRefreshStatus={props.launchpadRefreshStatus ?? liveFeed.feed.refreshStatus}
            launchpadRefreshError={props.launchpadRefreshError === undefined ? liveFeed.feed.refreshError : props.launchpadRefreshError}
            onRefreshLaunchpad={props.onRefreshLaunchpad ?? liveFeed.onRefreshLaunchpad}
            onOpenTarget={props.onOpenTarget}
            onOpenNewTab={props.onOpenNewTab}
            onCloseTab={props.onCloseTab}
            onFocusTab={props.onFocusTab}
            browserFeatureDecision={browserFeatureDecision}
            desktopWebViewAvailability={desktopWebViewAvailability}
            allowExternalUrlBrowsing={props.allowExternalUrlBrowsing}
            sendDaemonCommand={sendDaemonCommand}
            targetSwitcher={resolvedTargetSwitcher}
            applyTargetSwitcherToView={props.targetSwitcher === undefined}
            subscribeBrowserEvents={productModels?.browserContext?.daemonControl?.subscribeBrowserEvents}
            onViewTargetChange={onViewTargetChange}
            onViewStateChange={onViewStateChange}
            reportsShownView={props.resource.mode === 'launchpad'}
            nowMs={props.nowMs}
            testID={props.testID ?? 'browser-details-surface'}
        />
    );
}

/**
 * Renderer for the canonical `browser-view` workspace tab kind (D2-revised). The browser is a
 * CONSUMER of the kind-agnostic details-workspace engine: each `browser-view` tab hosts exactly
 * one view's CONTENT for the tab `resource.viewId`. The workspace owns tab order/active/open/
 * close/split/keep-mounted (one tab system); this renderer mounts the single-view content via the
 * shared {@link BrowserDetailsSurface}, mapping the typed `browser-view` resource onto the
 * surface's `browserSurface` resource (target + browserSessionId) so the seeded record matches
 * the opener's identity.
 */
export function createBrowserViewDetailsSurfaceRenderer(
    options: BrowserDetailsSurfaceRendererOptions = {},
): DetailsSurfaceRendererV1 {
    return {
        id: 'browser-view-details-surface',
        owner: 'browser',
        order: 5,
        canRender: (input: DetailsSurfaceRenderInputV1) => (
            readBrowserViewDetailsResource(input.tab.resource) !== null
            || readBrowserViewLaunchpadResource(input.tab.resource) !== null
        ),
        render: (input: DetailsSurfaceRenderInputV1) => {
            const workspace = input.scope.kind === 'workspace' || input.scope.kind === 'project' ? input.scope : null;
            const viewResource = readBrowserViewDetailsResource(input.tab.resource);
            const launchpadResource = viewResource
                ? null
                : readBrowserViewLaunchpadResource(input.tab.resource);
            if (!viewResource && !launchpadResource) return null;
            const productModels = mergeBrowserSurfaceProductModels(options.productModels, {
                browserRecording: options.browserRecording,
                supplementalDiagnostics: options.supplementalDiagnostics,
            });
            // Map the canonical `browser-view` tab resource onto the host component's internal
            // `browserSurface` resource shape. The launchpad carries no target (the new-tab page);
            // a single-view tab carries the target + identity the opener seeded.
            const surfaceResource: BrowserDetailsSurfaceResource = launchpadResource
                ? {
                    kind: 'browserSurface',
                    mode: 'launchpad',
                    browserSessionId: launchpadResource.browserSessionId,
                }
                : {
                    kind: 'browserSurface',
                    target: viewResource!.target,
                    browserSessionId: viewResource!.browserSessionId,
                    viewId: viewResource!.viewId,
                    currentUrl: viewResource!.currentUrl,
                    engineOverride: viewResource!.engineOverride,
                };
            const { focusTab } = input.callbacks;
            const handleViewTargetChange = (viewResource || launchpadResource) && input.callbacks.replaceTab
                ? (change: BrowserDetailsSurfaceViewTargetChange) => {
                    input.callbacks.replaceTab?.(
                        input.tab.key,
                        resolveBrowserViewTargetReplacementTab({
                            target: change.target,
                            browserSessionId: change.browserSessionId,
                            viewId: change.viewId,
                            machineId: viewResource?.machineId,
                        }),
                        {
                            intent: input.tab.isPinned
                                ? 'pinned'
                                : input.tab.isPreview
                                    ? 'preview'
                                    : 'default',
                        },
                    );
                }
                : undefined;
            const handleViewStateChange = viewResource && input.callbacks.replaceTab
                ? (change: BrowserSurfaceViewStateChange) => {
                    if (change.browserSessionId !== viewResource.browserSessionId || change.viewId !== viewResource.viewId) return;
                    const nextTab = resolveBrowserViewTargetReplacementTab({ ...viewResource, currentUrl: change.currentUrl });
                    const title = change.title?.trim() || input.tab.title;
                    const nextResource = readBrowserViewDetailsResource(nextTab.resource);
                    if (title === input.tab.title && nextResource?.currentUrl === viewResource.currentUrl) return;
                    input.callbacks.replaceTab?.(input.tab.key, { ...input.tab, title, resource: nextTab.resource }, {
                        intent: input.tab.isPinned ? 'pinned' : input.tab.isPreview ? 'preview' : 'default',
                    });
                }
                : launchpadResource && input.callbacks.replaceTab
                    // The launchpad opens a page in its own tab (in place): the tab is then named by that page.
                    ? (change: BrowserSurfaceViewStateChange) => {
                        const nextTab = resolveBrowserViewTargetReplacementTab(change);
                        const title = change.title?.trim() || nextTab.title;
                        input.callbacks.replaceTab?.(input.tab.key, { ...nextTab, title }, {
                            intent: input.tab.isPinned ? 'pinned' : input.tab.isPreview ? 'preview' : 'default',
                        });
                    }
                    : undefined;
            return (
                <BrowserDetailsSurface
                    resource={surfaceResource}
                    presentationSlotId={options.presentationSlotId ?? input.descriptor.surfaceId}
                    keepAliveAboveRouter={options.keepAliveAboveRouter}
                    active={input.active}
                    visible={options.visible !== false && input.active}
                    localServicePreviewState={options.localServicePreviewState}
                    localServicePreviewServerId={options.localServicePreviewServerId}
                    localServiceLauncherState={options.localServiceLauncherState}
                    sessionId={options.sessionId}
                    workspaceRefId={workspace?.workspaceRefId}
                    workspaceRoot={workspace?.kind === 'project' ? workspace.activeRootPath ?? workspace.rootPath : workspace?.rootPath}
                    machineId={viewResource?.machineId ?? options.machineId}
                    serverId={options.serverId}
                    pluginUiProjection={options.pluginUiProjection}
                    pluginAccountLifetime={options.pluginAccountLifetime}
                    pluginUiInteractionEnabled={options.pluginUiInteractionEnabled}
                    pluginBrowserProjection={options.pluginBrowserProjection}
                    pluginBrowserActionSessionId={options.pluginBrowserActionSessionId}
                    platform={options.platform}
                    productModels={productModels}
                    browserFeatureDecision={options.browserFeatureDecision}
                    desktopWebViewAvailability={options.desktopWebViewAvailability}
                    allowExternalUrlBrowsing={options.allowExternalUrlBrowsing}
                    launchpadRows={options.launchpadRows}
                    localServiceTargets={options.localServiceTargets}
                    launchpadRefreshStatus={options.launchpadRefreshStatus}
                    launchpadRefreshError={options.launchpadRefreshError}
                    onRefreshLaunchpad={options.onRefreshLaunchpad}
                    onOpenTarget={options.onOpenTarget}
                    onOpenNewTab={options.onOpenNewTab}
                    // A view-closed receipt removes the Details tab through its workspace owner.
                    onCloseTab={input.callbacks.closeTab ? () => input.callbacks.closeTab?.(input.tab.key) : undefined}
                    onFocusTab={focusTab && (() => focusTab(input.tab.key))}
                    onViewTargetChange={handleViewTargetChange}
                    onViewStateChange={handleViewStateChange}
                    targetSwitcher={options.targetSwitcher}
                    nowMs={options.nowMs}
                    testID="browser-view-details-surface"
                />
            );
        },
    };
}
