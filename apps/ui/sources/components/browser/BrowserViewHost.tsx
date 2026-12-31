import type {
    BrowserProfileV1} from '@happier-dev/protocol/browser/profile/v1';
import type {
    BrowserRenderEngineKindV1,
} from '@happier-dev/protocol/browser/adapters/kinds';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import * as React from 'react';
import { useBrowserStreamedPicture } from '@/components/browser/streamed/BrowserStreamedSurfaceScope';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { BrowserFrameUnavailable } from '@/components/browser/frame/BrowserFrameUnavailable';
import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { BrowserLocalPreviewElsewhere, BrowserLocalPreviewPublicLinkControls } from '@/components/browser/frame/BrowserLocalPreviewElsewhere';
import { resolveBrowserAdapterUnavailableReason } from '@/sync/domains/browser/adapters/availability';
import type { BrowserAutomationControlService } from '@/sync/domains/browser/automation';
import { INJECTED_PAGE_AUTOMATION_ACTIONS } from '@happier-dev/peer-mediation/browser/collector/actions';
import { resolveBrowserTargetProfileUnavailableReason } from '@/sync/domains/browser/policy/evaluate';
import type {
    BrowserControlCommandEffect,
    BrowserControlViewState,
    BrowserViewLifecycleEmitter,
    BrowserViewLifecycleSignal,
    BrowserViewLifecycleTarget,
} from '@/sync/domains/browser/control';
import { selectSimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/selectors';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';
import type { SimulatorPreviewActions } from '@/sync/domains/devices/simulator/useSimulatorPreview';
import type { SimulatorPreviewSurfaceRuntime } from '@/sync/domains/devices/simulator/useSimulatorPreviewRuntime';
import { projectRegisteredLocalServicePreviewTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import {
    selectLocalServicePreviewByBrowserTarget,
    type LocalServicePreviewState,
    type LocalServicePreviewRow,
} from '@/sync/domains/local/services/preview/store';
import { useNativeDirectPreview } from '@/sync/domains/local/services/preview/useNativeDirectPreview';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

import { BrowserStreamedTarget, type BrowserStreamedPageRect, type BrowserStreamedSurfaceRuntime } from './adapters/BrowserStreamedTarget';
import { ExternalUrlTarget } from './adapters/ExternalUrlTarget';
import { useBrowserSessionAgentIdentity, type BrowserShellAgentPresence } from './copresence/BrowserShellPresence';
import { LocalPreviewTarget } from './adapters/LocalPreviewTarget';
import { SimulatorPreviewTarget } from './adapters/SimulatorPreviewTarget';
import type {
    BrowserAutomationEngineBridgeConfig,
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameRecovery,
    BrowserFrameNavigationCommand,
} from './frame/types';
import type { BrowserSurfaceLifecycleState } from './surfaces/browserSurfaceLifecycle';

const stylesheet = StyleSheet.create(() => ({
    root: {
        flex: 1,
        minHeight: 0,
    },
}));

const EMPTY_SIMULATOR_PREVIEW_ACTIONS: Partial<SimulatorPreviewActions> = Object.freeze({});

type BrowserViewRenderKind =
    | 'localPreview'
    | 'hostedPlugin'
    | 'externalUrl'
    | 'simulatorPreview'
    | 'streamedBrowser'
    | 'unavailable';

type BrowserClientLocalNavigationEffect = Extract<BrowserControlCommandEffect, { kind: 'clientLocalNavigation' }>;

function resolveBrowserViewRenderKind(view: BrowserControlViewState): BrowserViewRenderKind {
    switch (view.adapterKind) {
        case 'localPreview':
            return view.target.kind === 'localServicePreview' ? 'localPreview' : 'unavailable';
        case 'hostedPlugin':
            return view.target.kind === 'hostedPluginWeb' ? 'hostedPlugin' : 'unavailable';
        case 'externalUrl':
            return view.target.kind === 'externalUrl' ? 'externalUrl' : 'unavailable';
        case 'simulatorPreview':
            return view.target.kind === 'simulatorPreview' ? 'simulatorPreview' : 'unavailable';
        case 'chromiumSidecar':
        case 'streamedBrowserSurface':
        case 'userBrowserExtension':
            // A browser that runs on a machine (the agent's managed Chromium or user's bridged
            // browser): shown as its live stream, never as an embedded page.
            return 'streamedBrowser';
    }
}

function resolveBrowserViewUnavailableReasonCode(view: BrowserControlViewState): string {
    return resolveBrowserAdapterUnavailableReason({
        adapterKind: view.adapterKind,
        targetKind: view.target.kind,
    }).reasonCode;
}

function resolveViewDiagnosticsBridge(input: Readonly<{
    view: BrowserControlViewState;
    bridge?: BrowserDiagnosticsEngineBridgeConfig | null;
}>): BrowserDiagnosticsEngineBridgeConfig | undefined {
    const bridge = input.bridge;
    if (!bridge) {
        return undefined;
    }
    if (
        bridge.browserSessionId !== input.view.browserSessionId
        || bridge.viewId !== input.view.viewId
        || bridge.navigationGeneration !== input.view.navigationGeneration
    ) {
        return undefined;
    }
    return bridge;
}

function isAutomationActionAvailable(value: unknown): boolean {
    return Boolean(
        value
        && typeof value === 'object'
        && !Array.isArray(value)
        && (value as Readonly<Record<string, unknown>>).available === true,
    );
}

function resolveInjectedPageSupportedActions(view: BrowserControlViewState): readonly string[] {
    const actions = view.adapterCapabilities.automationActions;
    if (!actions) return [];
    return INJECTED_PAGE_AUTOMATION_ACTIONS
        .filter((entry) => isAutomationActionAvailable(actions[entry.capability]))
        .map((entry) => entry.action);
}

function resolveViewAutomationBridge(input: Readonly<{
    view: BrowserControlViewState;
    bridge?: BrowserDiagnosticsEngineBridgeConfig | null;
    automation?: Readonly<{
        controlService: BrowserAutomationControlService;
        enabled?: boolean;
        supportedActions?: readonly string[];
        nowMs?: () => number;
        onRegistrationRejected?: (reasonCode: string) => void;
        onRejectedMessage?: (reasonCode: string) => void;
    }> | null;
}>): BrowserAutomationEngineBridgeConfig | undefined {
    const automation = input.automation;
    if (!automation || automation.enabled === false) {
        return undefined;
    }
    if (input.view.engineKind !== 'webIframe' && input.view.engineKind !== 'nativeWebView'
        && input.view.engineKind !== 'desktopWebView') {
        return undefined;
    }
    const bridge = resolveViewDiagnosticsBridge({
        view: input.view,
        bridge: input.bridge,
    });
    if (!bridge) {
        return undefined;
    }
    const supportedActions = automation.supportedActions ?? resolveInjectedPageSupportedActions(input.view);
    if (supportedActions.length === 0) {
        return undefined;
    }
    return {
        browserSessionId: input.view.browserSessionId,
        viewId: input.view.viewId,
        navigationGeneration: input.view.navigationGeneration,
        collectorId: bridge.collectorId,
        nonce: bridge.nonce,
        capabilityVersion: bridge.collectorVersion,
        adapterKind: input.view.adapterKind,
        sourceOrigin: bridge.sourceOrigin,
        supportedActions,
        controlService: automation.controlService,
        nowMs: automation.nowMs,
        onRegistrationRejected: automation.onRegistrationRejected,
        onRejectedMessage: automation.onRejectedMessage,
    };
}

function resolveSimulatorPreviewViewModel(input: Readonly<{
    view: BrowserControlViewState;
    runtime?: SimulatorPreviewSurfaceRuntime | null;
    nowMs?: () => number;
}>): SimulatorPreviewViewModel {
    const targetDeviceId = input.view.target.kind === 'simulatorPreview'
        ? input.view.target.deviceId
        : null;
    const targetSourceId = input.view.target.kind === 'simulatorPreview'
        ? input.view.target.sourceId
        : null;
    const selectedSimulatorId = input.runtime?.resources?.find((resource) => (
        (targetSourceId && resource.capture.sourceId === targetSourceId)
        || resource.simulatorId === targetDeviceId
        || resource.deviceId === targetDeviceId
    ))?.simulatorId ?? input.runtime?.selectedSimulatorId ?? null;
    if (
        input.runtime?.viewModel
        && (!selectedSimulatorId || input.runtime.viewModel.selectedSimulatorId === selectedSimulatorId)
    ) {
        return input.runtime.viewModel;
    }
    return selectSimulatorPreviewViewModel({
        resources: input.runtime?.resources ?? [],
        selectedSimulatorId,
        viewerId: input.runtime?.viewerId ?? input.view.viewId,
        previewStatesBySimulatorId: input.runtime?.previewStatesBySimulatorId,
        playerStatesBySimulatorId: input.runtime?.playerStatesBySimulatorId,
        snapshotDiagnostics: input.runtime?.diagnostics,
        nowMs: input.nowMs?.(),
    });
}

function resolveClientLocalNavigationEffect(input: Readonly<{
    view: BrowserControlViewState;
    navigationEffect?: BrowserControlCommandEffect | null;
}>): BrowserClientLocalNavigationEffect | null {
    const effect = input.navigationEffect;
    if (!effect || effect.kind !== 'clientLocalNavigation' || effect.viewId !== input.view.viewId) {
        return null;
    }
    if (effect.command.browserSessionId !== input.view.browserSessionId) {
        return null;
    }
    return effect;
}

/**
 * `reload` is fulfilled differently per engine, and this is the one place that decides which.
 *
 * The sandboxed `webIframe` engine reloads by REMOUNTING on a fresh `navigationKey`: a cross-origin
 * frame rejects `contentWindow.location.reload()`, so the key is the only reliable route. Every
 * command-driven engine (the RN `WebView`, the Wry desktop child view) reloads through its own
 * navigation command and has no `navigationKey` at all — routing their reload to the key was why
 * the toolbar Reload button dispatched nothing on iOS, Android and desktop.
 */
function resolveFrameNavigationKey(
    effect: BrowserClientLocalNavigationEffect | null,
    engineKind: BrowserRenderEngineKindV1,
): string | undefined {
    if (!effect || effect.command.kind !== 'reload' || engineKind !== 'webIframe') {
        return undefined;
    }
    return effect.command.commandId;
}

function resolveFrameNavigationCommand(
    effect: BrowserClientLocalNavigationEffect | null,
    engineKind: BrowserRenderEngineKindV1,
) {
    if (!effect || effect.command.kind === 'navigate') {
        return undefined;
    }
    if (effect.command.kind === 'reload' && engineKind === 'webIframe') {
        // Already fulfilled by the remount key above; dispatching it as well would fire
        // `location.reload()` at the freshly mounted frame.
        return undefined;
    }
    return {
        commandId: effect.command.commandId,
        kind: effect.command.kind,
    } as const;
}

/** The page's host as a browser names it in its own dialogs ("localhost:5173 says"); null for no web origin. */
function readBrowserPageHost(url: string | null): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host : null;
    } catch {
        return null;
    }
}

/** The agent's streamed browser, named for its agent (the identity leaf reads the session). */
function StreamedBrowserView(props: Readonly<{
    runtime: BrowserStreamedSurfaceRuntime | null;
    agent: BrowserShellAgentPresence | null;
    onPageRectChange?: (rect: BrowserStreamedPageRect | null) => void;
    onPagePress?: React.ComponentProps<typeof BrowserStreamedTarget>['onPagePress'];
    retryEditorPage?: (refresh: () => void) => void | Promise<void>;
    takesPage?: boolean;
    onOpenPageHere?: () => void;
    onClosePage?: () => void;
    pageHost: string | null;
    humanInControl: boolean;
    chromeTabEnd?: React.ComponentProps<typeof BrowserStreamedTarget>['chromeTabEnd'];
    testID: string;
}>): React.ReactElement {
    const identity = useBrowserSessionAgentIdentity(props.agent);
    const runtime = useBrowserStreamedPicture(props.runtime);
    const { retryEditorPage } = props;
    const onRetry = runtime?.onRetry;
    const onReopen = runtime?.onReopen;
    const retry = React.useCallback(() => {
        if (onRetry) return retryEditorPage?.(onRetry) ?? onReopen?.() ?? onRetry();
    }, [onReopen, onRetry, retryEditorPage]);
    const editorCanReopen = onRetry && retryEditorPage && (runtime?.missingView || (runtime?.terminal && onReopen));
    return <BrowserStreamedTarget runtime={editorCanReopen && runtime ? { ...runtime, onRetry: retry, onReopen: undefined } : runtime} agentName={identity.name} agentless={identity.agentless} onPageRectChange={props.onPageRectChange}
        onPagePress={props.onPagePress} takesPage={props.takesPage} onOpenPageHere={props.onOpenPageHere} onClosePage={props.onClosePage} pageHost={props.pageHost}
        humanInControl={props.humanInControl} chromeTabEnd={props.chromeTabEnd} testID={props.testID} />;
}

function useViewLifecycleEmitter(input: Readonly<{
    view: BrowserControlViewState | null;
    onViewLifecycle?: (target: BrowserViewLifecycleTarget, signal: BrowserViewLifecycleSignal) => void;
}>): BrowserViewLifecycleEmitter | undefined {
    const browserSessionId = input.view?.browserSessionId;
    const viewId = input.view?.viewId;
    const onViewLifecycle = input.onViewLifecycle;
    return React.useMemo(() => {
        if (!onViewLifecycle || !browserSessionId || !viewId) return undefined;
        const target: BrowserViewLifecycleTarget = { browserSessionId, viewId };
        return (signal: BrowserViewLifecycleSignal) => onViewLifecycle(target, signal);
    }, [browserSessionId, onViewLifecycle, viewId]);
}

/** Target access stays mounted while its snapshot and navigation projection change. */
function LocalPreviewView(props: Readonly<{
    view: BrowserControlViewState;
    target: Extract<BrowserControlViewState['target'], { kind: 'localServicePreview' }>;
    preview: LocalServicePreviewRow | null;
    previewSnapshotComplete: boolean;
    admittedPreviewId?: string;
    serverId?: string | null;
    profileId?: string | null;
    lifecycleState?: BrowserSurfaceLifecycleState;
    occlusionProbe?: () => boolean;
    onHoveredLinkChange?: (destination: string | null) => void;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    automation?: BrowserAutomationEngineBridgeConfig;
    navigationKey?: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    onLifecycle?: BrowserViewLifecycleEmitter;
    recovery?: BrowserFrameRecovery;
    testID: string;
}>): React.ReactElement {
    const { view, preview, target, testID } = props;
    // Only an observed registration followed by authoritative absence is revocation.
    // Cold/disabled feeds and target-only Home admission do not establish absence.
    const observedRegistration = React.useRef(Boolean(preview));
    if (preview) observedRegistration.current = true;
    const ended = observedRegistration.current && props.previewSnapshotComplete && !preview;
    const noServerRoute = preview?.accessUnavailableReasonCode === 'preview_private_route_unavailable';
    const lifecycleAllowsLease = props.lifecycleState !== 'suspended'
        && props.lifecycleState !== 'closed' && props.lifecycleState !== 'orphaned';
    const nativeDirectEnabled = Boolean(preview?.nativeDirect
        && preview.nativeDirect.previewId === preview.previewId
        && preview.nativeDirect.machineId === preview.resource.machineId);
    const access = useNativeDirectPreview({
        // These are routing identities. The selected Home resolves the actual current registration.
        previewId: preview?.previewId ?? props.admittedPreviewId ?? target.targetId,
        machineId: preview?.resource.machineId ?? target.machineId,
        serverId: props.serverId,
        enabled: !ended && lifecycleAllowsLease && (view.engineKind === 'webIframe' || view.engineKind === 'nativeWebView' || view.engineKind === 'desktopWebView'),
        nativeDirectEnabled,
        fallbackUrl: noServerRoute ? null : preview?.accessUrl ?? null,
        serviceAddressLabel: target.display?.addressLabel,
        requestedUrl: noServerRoute && !preview?.nativeDirect ? null : view.pendingUrl ?? view.currentUrl,
        initialPath: preview ? preview.resource.initialPath.pathname + preview.resource.initialPath.search : undefined,
        viewFailed: view.loadingState === 'failed',
        reloadCommandId: props.navigationKey
            ?? (props.navigationCommand?.kind === 'reload' ? props.navigationCommand.commandId : undefined),
    });
    const onLifecycle = props.onLifecycle;
    const previewOrigin = access.serverOrigin;
    // Before paint, so the address never names the Home's relay host while its page is loading.
    React.useLayoutEffect(() => {
        if (previewOrigin && previewOrigin !== view.previewOrigin) onLifecycle?.({ kind: 'previewAdmitted', origin: previewOrigin });
    }, [previewOrigin, view.previewOrigin, onLifecycle]);
    const reasonCode = ended ? 'preview_ended' : access.reasonCode;
    // The Home has no private preview route: its registration said so, or its access refusal does.
    const privateRouteUnavailable = noServerRoute || access.reasonCode === 'preview_private_route_unavailable';
    // A view that settled as unreachable shows Can't reach in place of the page, even while its access
    // URL remains: a native engine paints over anything drawn beside it, and Try again reloads it.
    const transportUnavailable = view.loadingState === 'failed' && view.lastError === 'preview_transport_unavailable';
    const hasAccessRefusal = access.reasonCode === 'destination_port_not_allowed' || access.reasonCode === 'preview_ended';
    React.useEffect(() => {
        if (reasonCode) onLifecycle?.({ kind: 'loadFailed', errorCode: reasonCode });
    }, [reasonCode, onLifecycle]);
    // The Home has no route to this service, but the managed Browser on its Machine reaches it directly. Open
    // it there once; if that fails, the card names the reason and keeps the way to try it again.
    const noRouteHere = !ended && !access.acquiring && !access.url && (privateRouteUnavailable || access.reasonCode === 'destination_port_not_allowed');
    const requestManagedOpen = props.recovery?.onOpenInManagedBrowser;
    const [managedOpen, setManagedOpen] = React.useState<'idle' | 'opening' | 'settled'>('idle');
    // The first attempt and every press on the card show the same loading page until the Machine answers.
    const openInManagedBrowser = React.useMemo(() => requestManagedOpen ? async () => {
        setManagedOpen('opening');
        try { await requestManagedOpen(); } finally { setManagedOpen('settled'); }
    } : undefined, [requestManagedOpen]);
    const recovery = React.useMemo(() => props.recovery && { ...props.recovery, onOpenInManagedBrowser: openInManagedBrowser },
        [props.recovery, openInManagedBrowser]);
    React.useEffect(() => {
        if (noRouteHere && openInManagedBrowser && managedOpen === 'idle') void openInManagedBrowser();
    }, [managedOpen, noRouteHere, openInManagedBrowser]);
    const openingManaged = noRouteHere && openInManagedBrowser !== undefined && managedOpen !== 'settled';
    const title = view.title ?? target.display?.title ?? preview?.resource.display?.title
        ?? target.display?.addressLabel ?? target.targetId;
    const frameOrigin = access.url ? new URL(access.url).origin : null;
    const diagnostics = React.useMemo(() => frameOrigin && props.diagnostics
        ? { ...props.diagnostics, sourceOrigin: frameOrigin } : props.diagnostics, [frameOrigin, props.diagnostics]);
    const automation = React.useMemo(() => frameOrigin && props.automation
        ? { ...props.automation, sourceOrigin: frameOrigin } : props.automation, [frameOrigin, props.automation]);
    // Ended and Can't reach settle the view as failed; an unopened page has its card instead.
    const pageShown = !ended && !hasAccessRefusal && (privateRouteUnavailable || (Boolean(access.url) && view.loadingState !== 'failed'));
    const registeredResource = preview?.resource;
    const sharingTarget = React.useMemo(() => registeredResource ? projectRegisteredLocalServicePreviewTarget(registeredResource) : target,
        [registeredResource, target]);
    return <View testID={testID} style={stylesheet.root}>
        {ended ? <BrowserFrameUnavailable testID={testID} reasonCode="preview_ended" recovery={props.recovery} />
            : transportUnavailable ? <BrowserFrameUnavailable testID={testID} reasonCode="preview_transport_unavailable" recovery={props.recovery} />
            : access.acquiring || openingManaged ? <BrowserFrameLoading testID={testID} host={title} /> : access.url ? <LocalPreviewTarget
            title={title}
            url={access.url}
            view={view}
            profileId={props.profileId}
            lifecycleState={props.lifecycleState}
            occlusionProbe={props.occlusionProbe}
            onHoveredLinkChange={props.onHoveredLinkChange}
            testID={`${testID}-frame`}
            navigationKey={props.navigationKey}
            navigationCommand={props.navigationCommand}
            diagnostics={diagnostics}
            automation={automation}
            onLifecycle={props.onLifecycle}
            recovery={props.recovery}
        /> : privateRouteUnavailable && !hasAccessRefusal ? <BrowserLocalPreviewElsewhere testID={testID} serviceTitle={title}
            machineId={target.machineId} serverId={props.serverId} onOpenInManagedBrowser={openInManagedBrowser}
            managedBrowserUnavailableReason={recovery?.managedBrowserUnavailableReason} />
                : <BrowserFrameUnavailable testID={testID} reasonCode={access.reasonCode ?? resolveBrowserViewUnavailableReasonCode(view)} port={access.port} recovery={recovery} />}
        <BrowserLocalPreviewPublicLinkControls target={sharingTarget} pageShown={pageShown} serviceTitle={title} serverId={props.serverId} testID={`${testID}-public-link`} />
    </View>;
}

export function BrowserViewHost(props: Readonly<{
    view: BrowserControlViewState | null;
    /**
     * B-2 cause-2: forwarded from the shell to the active in-app engine so its native page-load
     * callbacks reach the control reducer as lifecycle signals (see `BrowserShell.onViewLifecycle`).
     */
    onViewLifecycle?: (target: BrowserViewLifecycleTarget, signal: BrowserViewLifecycleSignal) => void;
    lifecycleState?: BrowserSurfaceLifecycleState;
    onHoveredLinkChange?: (destination: string | null) => void;
    /** The app draws over the page: a native child view would otherwise paint above that drawing. */
    occlusionProbe?: () => boolean;
    navigationEffect?: BrowserControlCommandEffect | null;
    localServicePreviewState?: LocalServicePreviewState | null;
    localServicePreviewServerId?: string | null;
    localServicePreviewAdmission?: Readonly<{ targetId: string; previewId: string }>;
    pluginUiProjection?: PluginUiProjectionModel | null;
    projectionInteractionEnabled?: boolean;
    simulatorPreviewRuntime?: SimulatorPreviewSurfaceRuntime | null;
    onSimulatorRecordingViewAttached?: NonNullable<React.ComponentProps<typeof SimulatorPreviewTarget>['recordingView']>['onViewAttached'];
    diagnosticsBridge?: BrowserDiagnosticsEngineBridgeConfig | null;
    browserAutomation?: Readonly<{
        controlService: BrowserAutomationControlService;
        enabled?: boolean;
        supportedActions?: readonly string[];
        nowMs?: () => number;
        onRegistrationRejected?: (reasonCode: string) => void;
        onRejectedMessage?: (reasonCode: string) => void;
    }> | null;
    browserProfile?: BrowserProfileV1 | null;
    /** The live stream of a browser that runs on a machine, for `chromiumSidecar`/streamed views. */
    streamedBrowserRuntime?: BrowserStreamedSurfaceRuntime | null;
    /** The session whose agent drives the page, to name it in the streamed states. */
    agent?: BrowserShellAgentPresence | null;
    /** Where a streamed view's page is drawn inside this host, for the agent cursor. */
    onStreamedPageRectChange?: (rect: BrowserStreamedPageRect | null) => void;
    onPagePress?: React.ComponentProps<typeof BrowserStreamedTarget>['onPagePress'];
    retryEditorPage?: (refresh: () => void) => void | Promise<void>;
    takesPage?: boolean;
    onOpenStreamedPageHere?: () => void;
    /** The shown Chrome tab ended: what it says, over its last picture. */
    chromeTabEnd?: React.ComponentProps<typeof BrowserStreamedTarget>['chromeTabEnd'];
    onClosePage?: () => void;
    /** The ended relay preview's recovery, resolved by the shell (see `BrowserFrameRecovery`). */
    recovery?: BrowserFrameRecovery;
    onOpenInSystemBrowser?: () => void;
    nowMs?: () => number;
    testID?: string;
}>): React.ReactElement {
    const testID = props.testID ?? 'browser-view-host';
    const view = props.view;
    const onViewLifecycle = useViewLifecycleEmitter({ view, onViewLifecycle: props.onViewLifecycle });
    if (!view) {
        return <BrowserFrameUnavailable testID={testID} />;
    }
    const renderKind = resolveBrowserViewRenderKind(view);
    const navigationEffect = resolveClientLocalNavigationEffect({
        view,
        navigationEffect: props.navigationEffect,
    });
    const frameNavigationKey = resolveFrameNavigationKey(navigationEffect, view.engineKind);
    const frameNavigationCommand = resolveFrameNavigationCommand(navigationEffect, view.engineKind);
    const diagnosticsBridge = resolveViewDiagnosticsBridge({
        view,
        bridge: props.diagnosticsBridge,
    });
    const automationBridge = resolveViewAutomationBridge({
        view,
        bridge: diagnosticsBridge,
        automation: props.browserAutomation,
    });
    const localPreview = renderKind === 'localPreview' && view.target.kind === 'localServicePreview' && props.localServicePreviewState
        ? selectLocalServicePreviewByBrowserTarget(props.localServicePreviewState, view.target)
        : null;
    if (renderKind === 'localPreview' && view.target.kind === 'localServicePreview') {
        return <LocalPreviewView
            key={browserViewKey(view)}
            view={view}
            target={view.target}
            preview={localPreview}
            admittedPreviewId={props.localServicePreviewAdmission?.targetId === view.target.targetId
                ? props.localServicePreviewAdmission.previewId : undefined}
            previewSnapshotComplete={props.localServicePreviewState?.generatedAt != null
                && props.localServicePreviewState.refreshState === 'idle'}
            serverId={props.localServicePreviewServerId}
            profileId={props.browserProfile?.profileId}
            lifecycleState={props.lifecycleState}
            occlusionProbe={props.occlusionProbe}
            onHoveredLinkChange={props.onHoveredLinkChange}
            testID={testID}
            navigationKey={frameNavigationKey}
            navigationCommand={frameNavigationCommand}
            diagnostics={diagnosticsBridge}
            automation={automationBridge}
            onLifecycle={onViewLifecycle}
            recovery={props.recovery}
        />;
    }
    if (renderKind === 'hostedPlugin' && view.target.kind === 'hostedPluginWeb') {
        const policyUnavailableReason = resolveBrowserTargetProfileUnavailableReason({
            target: view.target,
            profile: props.browserProfile,
        });
        if (policyUnavailableReason) {
            return (
                <BrowserFrameUnavailable
                    testID={testID}
                    reasonCode={policyUnavailableReason}
                />
            );
        }
        // This target carries no selected destination binding or current surface
        // scope. Plugin browser contributions currently produce externalUrl targets.
        // Navigation URLs cannot substitute for the exact artifact admission and
        // mount context owned by PluginSurfaceHost.
        return (
            <BrowserFrameUnavailable
                testID={testID}
                reasonCode="hosted_plugin_artifact_unavailable"
            />
        );
    }
    if (renderKind === 'externalUrl') {
        return (
            <ExternalUrlTarget
                onOpenInSystemBrowser={props.onOpenInSystemBrowser}
                testID={`${testID}-frame`}
                view={view}
                profileId={props.browserProfile?.profileId ?? null}
                diagnostics={diagnosticsBridge}
                automation={automationBridge}
                navigationKey={frameNavigationKey}
                navigationCommand={frameNavigationCommand}
                onLifecycle={onViewLifecycle}
                lifecycleState={props.lifecycleState}
                onHoveredLinkChange={props.onHoveredLinkChange}
                occlusionProbe={props.occlusionProbe}
                nowMs={props.nowMs}
                reasonCode={resolveBrowserViewUnavailableReasonCode(view)}
            />
        );
    }
    if (renderKind === 'streamedBrowser') {
        return (
            <View testID={testID} style={stylesheet.root}>
                <StreamedBrowserView
                    runtime={props.streamedBrowserRuntime ?? null}
                    agent={props.agent ?? null}
                    onPageRectChange={props.onStreamedPageRectChange}
                    onPagePress={props.onPagePress}
                    retryEditorPage={props.retryEditorPage}
                    takesPage={props.takesPage}
                    onOpenPageHere={props.onOpenStreamedPageHere}
                    onClosePage={props.onClosePage}
                    pageHost={readBrowserPageHost(view?.currentUrl ?? null)}
                    humanInControl={view?.automationController?.controller === 'human'}
                    chromeTabEnd={props.chromeTabEnd}
                    testID={`${testID}-streamed`}
                />
            </View>
        );
    }
    if (renderKind === 'simulatorPreview') {
        return (
            <View testID={testID} style={stylesheet.root}>
                <SimulatorPreviewTarget
                    viewModel={resolveSimulatorPreviewViewModel({
                        view,
                        runtime: props.simulatorPreviewRuntime,
                        nowMs: props.nowMs,
                    })}
                    actions={props.simulatorPreviewRuntime?.actions ?? EMPTY_SIMULATOR_PREVIEW_ACTIONS}
                    recordingView={props.onSimulatorRecordingViewAttached ? {
                        browserSessionId: view.browserSessionId, viewId: view.viewId, onViewAttached: props.onSimulatorRecordingViewAttached,
                    } : undefined}
                    testID={`${testID}-simulator`}
                />
            </View>
        );
    }
    return (
        <BrowserFrameUnavailable
            testID={testID}
            reasonCode={resolveBrowserViewUnavailableReasonCode(view)}
        />
    );
}
