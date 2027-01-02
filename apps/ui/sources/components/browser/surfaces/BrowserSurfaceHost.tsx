import type {
    BrowserCommandV1} from '@happier-dev/protocol/browser/control/v1';
import { BrowserCommandDispatchResultV1AnswerSchema } from '@happier-dev/protocol/browser/control/v1';
import { rememberOpenedBrowserTarget } from '@/sync/domains/state/browserRecentsUiState';
import { CheckoutReachabilityScope, useAnnouncedCheckoutMachine } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import type {
    BrowserEventV1} from '@happier-dev/protocol/browser/events/v1';
import type { BrowserProfileV1 } from '@happier-dev/protocol/browser/profile/v1';
import type {
    BrowserPlatformV1} from '@happier-dev/protocol/browser/view/v1';
import type {
    BrowserViewTargetV1} from '@happier-dev/protocol/browser/target/v1';
import type {
    ActionExecutorContext} from '@happier-dev/protocol/actions/executor/types';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type {
    FeatureDecision,
} from '@happier-dev/protocol/features/decision';
import * as React from 'react';
import { randomUUID } from '@/platform/randomUUID';

import { BrowserShell } from '@/components/browser/BrowserShell';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { BrowserAutomationTimelineV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { ReadBrowserAutomationTimeline } from '@/components/browser/diagnostics/BrowserAutomationTimelinePanel';
import { alertPluginActionFailure } from '@/components/plugins/actions/openPluginContributedAction';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { BrowserDaemonControlCommandSender } from '@/sync/domains/browser/control/machineRpc';
import { useBrowserAutomationRuntime } from '@/components/browser/automation/useBrowserAutomationRuntime';
import { BrowserStreamedSurfaceRuntimeHost } from '@/components/browser/streamed/useBrowserStreamedSurfaceRuntime';
import { useBrowserDiagnosticsRuntime } from '@/components/browser/diagnostics/useBrowserDiagnosticsRuntime';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { BrowserLaunchpadOpenTargetOptions } from '@/components/browser/launchpad/BrowserLaunchpad';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { applyBrowserControlEvent, refreshBrowserNativeViewCaptureCapabilities } from '@/sync/domains/browser/control/reducer';
import { browserViewLifecycleEvent } from '@/sync/domains/browser/control/lifecycle';
import { isManagedBrowserView } from '@/sync/domains/browser/control/commands';
import type { BrowserControlCommandEffect, BrowserControlState, BrowserControlViewState, BrowserViewLifecycleSignal, BrowserViewLifecycleTarget } from '@/sync/domains/browser/control';
import { publishRegisteredBrowserViews, registerBrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { closeBrowserAnnotationView } from '@/sync/domains/browser/context/annotationDraft';
import type { BrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import type { BrowserAddressFacts } from '@/sync/domains/browser/actions/address';
import { browserControlActionId } from '@/sync/domains/browser/actions/controlActionId';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { SessionViewerSourceAccountScopeProvider, useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { SessionViewerControllerScope, useOptionalSessionViewerController } from '@/components/sessions/viewer/SessionViewerController';
import { BrowserDiagnosticsElementPickerResultV1AnswerSchema, type BrowserDiagnosticsElementPickerResultV1 } from '@happier-dev/protocol/browser/diagnostics/v1';
import type { ImagePointV1 } from '@happier-dev/protocol';
import { evaluateBrowserTargetPolicy } from '@/sync/domains/browser/policy/evaluate';
import { resolveLocalBrowserProfile, resolveManagedBrowserProfile } from '@/sync/domains/browser/profiles/localBrowserProfile';
import { resolveBrowserViewPageTarget, resolveExternalUrlTargetFromInput, selectActiveBrowserView } from '@/sync/domains/browser/shell';
import { resolveBrowserViewIdentityForTarget } from '@/sync/domains/browser/store';
import { useShallow } from 'zustand/react/shallow';
import { useSessionSelector, useStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { allowBrowserSandbox } from '@/sync/domains/browser/firstUse/browserFirstUse';
import { BrowserFirstUseFailurePresentationContext, useBrowserOpenFirstUse } from '@/components/browser/streamed/useBrowserOpenFirstUse';
import { recoverBrowserSandbox } from '@/components/browser/streamed/useBrowserSandboxAllowance';
import type { DesktopWebViewNativeAvailability } from '@/sync/domains/browser/adapters/desktopWebView';
import type { BrowserOpenEngineOverride } from '@/sync/domains/browser/adapters/selection';
import { useDesktopWebViewNativeAvailability } from '@/sync/domains/browser/adapters/useDesktopWebViewNativeAvailability';
import { useDesktopBrowserRecordingReverseCaptureHandler } from '@/sync/domains/browser/recording/reverseCaptureAvailability';
import type { LocalServicePreviewState } from '@/sync/domains/local/services/preview/store';
import { useLocalServicePreviewStateController } from '@/sync/domains/local/services/preview/useLocalServicePreviewState';
import { resolveBrowserOpenExternalUrl, selectBrowserOpenExternalAvailability } from '@/sync/domains/browser/actions/openExternal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    createPluginUiProjectedActionResolver,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import {
    executePluginBrowserAction,
    type PluginBrowserProjectionModel,
} from '@/sync/domains/plugins/browser/actions';
import {
    createPluginUiPolicyEvaluationContext,
    type PluginUiPolicyEvaluationContext,
} from '@/sync/domains/plugins/ui/policy';
import type { BrowserLaunchpadRow } from '@/sync/domains/browser/targets';
import type { SimulatorPreviewSurfaceRuntime } from '@/sync/domains/devices/simulator/useSimulatorPreviewRuntime';
import type {
    BrowserPresentationSlotState,
    BrowserSurfaceLifecycleSnapshot,
    BrowserSurfaceRect,
} from './browserSurfaceLifecycle';
import {
    reconcileBrowserPresentationSlots,
} from './browserSurfaceLifecycle';
import { BrowserPluginSurfacePlacements, type BrowserPluginPanelToggle } from './BrowserPluginSurfacePlacements';
import { BrowserSurfaceFallback } from './BrowserSurfaceFallback';
import { browserSurfaceFeatureScope, resolveBrowserSurfaceUnavailableReason } from './browserSurfaceAvailability';
import { BrowserTargetSwitcher, type BrowserTargetChoice, type BrowserTargetSwitcherProps } from './BrowserTargetSwitcher';
import { RetainedPresentationSlotBinder, useRetainedPresentationSlotVisible } from '@/components/ui/presentation/retainedPresentationSlots';
import { ProjectPageBackProvider, useProjectPageBackHost } from '@/components/projects/detail/projectPageBack';
import { HeaderActionsScope, useEnclosingHeaderActionsScope } from '@/components/navigation/stackHeaderActions';
import {
    NavigationTitleChromeProvider,
    useNavigationChromeShowsBack,
    useNavigationTitleChromePublisher,
    useNavigationTitleChromeShowsTitle,
} from '@/components/ui/layout/navigationTitleChrome';
import { useRetainedPresentationSlotGeometry } from '@/components/ui/presentation/retainedPresentationSlotGeometry';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { t } from '@/text';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isBrowserCloseUnanswered } from '@/sync/domains/browser/control/closeOutcome';
import { readSharedSessionMachineId } from '@/sync/ops/sessionMachineTarget';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { Modal } from '@/modal';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';
import { isActionEnabledInState } from '@/sync/domains/settings/actionsSettings';

const selectReviewStartAvailable = (state: Parameters<typeof isActionEnabledInState>[0]) =>
    isActionEnabledInState(state, REVIEW_START_ACTION_ID_V1, { surface: 'ui', placement: 'session_action_menu' });

type BrowserSurfaceState = Readonly<{
    browserState: BrowserControlState;
    navigationEffect: BrowserControlCommandEffect | null;
    /** Metadata from selection's receipt; sessionsById remains the active-profile authority. */
    profileMetadata?: BrowserProfileV1;
}>;

export type BrowserSurfacePolicyDecisionV1 = Readonly<{
    browserEnabled: boolean;
    viewTargetsEnabled: boolean;
    diagnosticsEnabled: boolean;
    contextEnabled: boolean;
    automationEnabled?: boolean;
    recordingEnabled?: boolean;
}>;

export type BrowserSurfaceProductModels = Readonly<{
    browserContext?: React.ComponentProps<typeof BrowserShell>['browserContext'];
    browserDiagnostics?: React.ComponentProps<typeof BrowserShell>['browserDiagnostics'];
    browserAutomation?: React.ComponentProps<typeof BrowserShell>['browserAutomation'];
    browserRecording?: React.ComponentProps<typeof BrowserShell>['browserRecording'];
    browserProfile?: React.ComponentProps<typeof BrowserShell>['browserProfile'];
    supplementalDiagnostics?: React.ComponentProps<typeof BrowserShell>['supplementalDiagnostics'];
}>;

export type BrowserSurfaceViewTargetChange = Readonly<{
    browserSessionId: string;
    viewId: string;
    target: BrowserViewTargetV1;
}>;

export type BrowserSurfaceViewStateChange = Readonly<{
    browserSessionId: string;
    viewId: string;
    target: BrowserViewTargetV1;
    title: string | null;
    currentUrl: string | null;
}>;

function hasBrowserSurfaceProductModelValues(model: BrowserSurfaceProductModels): boolean {
    return model.browserContext !== undefined
        || model.browserDiagnostics !== undefined
        || model.browserAutomation !== undefined
        || model.browserRecording !== undefined
        || model.browserProfile !== undefined
        || model.supplementalDiagnostics !== undefined;
}

export function mergeBrowserSurfaceProductModels(
    primary: BrowserSurfaceProductModels | null | undefined,
    fallback: BrowserSurfaceProductModels | null | undefined,
): BrowserSurfaceProductModels | undefined {
    if (!primary) {
        return fallback && hasBrowserSurfaceProductModelValues(fallback) ? fallback : undefined;
    }
    if (!fallback || !hasBrowserSurfaceProductModelValues(fallback)) {
        return primary;
    }
    const changed = (primary.browserContext === undefined && fallback.browserContext !== undefined)
        || (primary.browserDiagnostics === undefined && fallback.browserDiagnostics !== undefined)
        || (primary.browserAutomation === undefined && fallback.browserAutomation !== undefined)
        || (primary.browserRecording === undefined && fallback.browserRecording !== undefined)
        || (primary.browserProfile === undefined && fallback.browserProfile !== undefined)
        || (primary.supplementalDiagnostics === undefined && fallback.supplementalDiagnostics !== undefined);
    if (!changed) {
        return primary;
    }
    return {
        browserContext: primary.browserContext !== undefined ? primary.browserContext : fallback.browserContext,
        browserDiagnostics: primary.browserDiagnostics !== undefined ? primary.browserDiagnostics : fallback.browserDiagnostics,
        browserAutomation: primary.browserAutomation !== undefined ? primary.browserAutomation : fallback.browserAutomation,
        browserRecording: primary.browserRecording !== undefined ? primary.browserRecording : fallback.browserRecording,
        browserProfile: primary.browserProfile !== undefined ? primary.browserProfile : fallback.browserProfile,
        supplementalDiagnostics: primary.supplementalDiagnostics !== undefined
            ? primary.supplementalDiagnostics
            : fallback.supplementalDiagnostics,
    };
}

function selectNavigationEffect(effects: readonly BrowserControlCommandEffect[]): BrowserControlCommandEffect | null {
    return effects.find((effect) => effect.kind === 'clientLocalNavigation') ?? null;
}

function resolveInitialCurrentUrl(target: BrowserViewTargetV1): string | undefined {
    return target.kind === 'externalUrl' ? target.url : undefined;
}

function resolveUrlOrigin(value: string | null | undefined): string | null {
    if (!value) return null;
    try {
        return new URL(value).origin;
    } catch {
        return null;
    }
}

function createPresentationSlot(props: Readonly<{
    presentationSlotId?: string;
    visible?: boolean;
    active?: boolean;
    measuredRect?: BrowserSurfaceRect | null;
}>): BrowserPresentationSlotState | null {
    if (!props.presentationSlotId) {
        return null;
    }
    return {
        presentationSlotId: props.presentationSlotId,
        visible: props.visible === true,
        active: props.active === true,
        measuredRect: props.measuredRect ?? null,
    };
}

type BrowserSurfaceHostProps = Readonly<{
    browserSessionId: string;
    platform: BrowserPlatformV1;
    initialBrowserState: BrowserControlState;
    surfaceKey?: string;
    presentationSlotId?: string;
    visible?: boolean;
    active?: boolean;
    measuredRect?: BrowserSurfaceRect | null;
    policy?: BrowserSurfacePolicyDecisionV1;
    launchpadRows?: readonly BrowserLaunchpadRow[];
    localServiceTargets?: React.ComponentProps<typeof BrowserShell>['localServiceTargets'];
    localServiceAddressScope?: BrowserAddressFacts['localServiceAddressScope'];
    launchpadRefreshStatus?: 'idle' | 'refreshing' | 'error';
    launchpadRefreshError?: string | null;
    onRefreshLaunchpad?: () => void;
    onOpenTarget?: React.ComponentProps<typeof BrowserShell>['onOpenTarget'];
    /**
     * A phone page with no tab strip (lab Qp): the strip's + and × move into the page's ⋯, and the
     * page's own Close tab closes this tab rather than only its view.
     */
    onOpenNewTab?: () => void;
    onCloseTab?: () => void;
    onFocusTab?: () => ReturnType<AppPaneScopeApi['setActiveDetailsTab']>;
    browserFeatureDecision?: FeatureDecision | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
    localServicePreviewState?: LocalServicePreviewState | null;
    localServicePreviewServerId?: string | null;
    localServicePreviewAdmission?: Readonly<{ targetId: string; previewId: string }>;
    pluginUiProjection?: PluginUiProjectionModel | null;
    pluginAccountLifetime?: ServerAccountScopeLifetime | null;
    pluginUiInteractionEnabled?: boolean;
    pluginBrowserProjection?: PluginBrowserProjectionModel | null;
    pluginBrowserPolicyContext?: PluginUiPolicyEvaluationContext;
    pluginBrowserActionContext?: Readonly<{
        machineId?: string | null;
        serverId?: string | null;
        sessionId?: string | null;
    }>;
    simulatorPreviewRuntime?: SimulatorPreviewSurfaceRuntime | null;
    targetSwitcher?: BrowserTargetSwitcherProps | null;
    applyTargetSwitcherToView?: boolean;
    /**
     * A3 (PATCH-01/MC-6): the daemon-command sink for daemon-authoritative views (chromiumSidecar /
     * streamedBrowserSurface). When a navigate/close/setTarget command targets such a view the
     * control reducer emits a `daemonCommand` effect; this routes it to the daemon control owner so
     * the command is actually executed instead of failing closed with `browser_control_route_unavailable`.
     * Supplied by the daemon-backed call site; when absent the daemon-authoritative path stays
     * fail-closed (honest) and only client-local engines (iframe / Wry / RN WebView) operate.
     */
    sendDaemonCommand?: BrowserDaemonControlCommandSender;
    /** Stream/native transport events use the same reducer as command response events. */
    subscribeBrowserEvents?: (listener: (event: BrowserEventV1) => void) => () => void;
    productModels?: BrowserSurfaceProductModels;
    browserContext?: React.ComponentProps<typeof BrowserShell>['browserContext'];
    browserDiagnostics?: React.ComponentProps<typeof BrowserShell>['browserDiagnostics'];
    browserAutomation?: React.ComponentProps<typeof BrowserShell>['browserAutomation'];
    browserRecording?: React.ComponentProps<typeof BrowserShell>['browserRecording'];
    browserProfile?: React.ComponentProps<typeof BrowserShell>['browserProfile'];
    supplementalDiagnostics?: React.ComponentProps<typeof BrowserShell>['supplementalDiagnostics'];
    nowMs?: React.ComponentProps<typeof BrowserShell>['nowMs'];
    testID?: string;
    onLifecycleChange?: (snapshot: BrowserSurfaceLifecycleSnapshot) => void;
    onViewTargetChange?: (input: BrowserSurfaceViewTargetChange) => void;
    onViewStateChange?: (input: BrowserSurfaceViewStateChange) => void;
    /**
     * A launchpad also reports the page it already holds when it mounts (one kept from an earlier open, or opened
     * from another device), so its tab exists and is named by that page: a page is never shown without a tab, and
     * so never without its pin and close.
     */
    reportsShownView?: boolean;
    /**
     * UX-6 opt-in. When `true` (and a `BrowserPresentationRetentionProvider` is mounted above the
     * router) the surface is hosted by the route-stable webview portal keyed by `presentationSlotId`,
     * so a sidebar toggle / route change repositions the webview instead of remounting (reloading) it.
     * Default `false` keeps the surface rendered inline (current behavior) until a surface — e.g. the
     * desktop / streamed-webview path — flips it on. Inert without a `presentationSlotId`.
     */
    keepAliveAboveRouter?: boolean;
}>;

export function BrowserSurfaceHost(props: BrowserSurfaceHostProps): React.ReactElement {
    const accountLifetime = useSessionViewerSourceAccountLifetime();
    const viewerController = useOptionalSessionViewerController();
    // A page that already says its Machine is out of reach (a Project pane's line) keeps saying it once.
    const announcedMachine = useAnnouncedCheckoutMachine();
    // The Details group this page stands in lends its strip's controls through this scope; the page's chrome above
    // the router claims them (one tab bar on a phone), so the scope travels with the retained body.
    const headerActionsScope = useEnclosingHeaderActionsScope();
    // While a page is changed on a phone the editor's bar is the only one, so the Project bar's port travels too.
    const projectBar = useProjectPageBackHost();
    // The Details tab names itself by the page it shows (its presented-title projection), so the retained body
    // carries the tab's title publisher across the portal too.
    const titlePublisher = useNavigationTitleChromePublisher();
    const titleShown = useNavigationTitleChromeShowsTitle();
    const backShown = useNavigationChromeShowsBack();
    const scoped = headerActionsScope === undefined ? <BrowserSurfaceRuntime {...props} />
        : <HeaderActionsScope scopeKey={headerActionsScope}><BrowserSurfaceRuntime {...props} /></HeaderActionsScope>;
    const titled = titlePublisher === null ? scoped
        : <NavigationTitleChromeProvider showsTitle={titleShown} showsBack={backShown} publisher={titlePublisher}>{scoped}</NavigationTitleChromeProvider>;
    const runtime = projectBar === null ? titled : <ProjectPageBackProvider value={projectBar}>{titled}</ProjectPageBackProvider>;
    // Retain the runtime owner with its page, not only the picture. These scopes borrow the
    // incumbent ports across portal reparenting; they create no new Account or viewer authority.
    return (
        <RetainedPresentationSlotBinder
            slotId={props.presentationSlotId ?? props.browserSessionId}
            visible={props.visible ?? true}
            enabled={props.keepAliveAboveRouter === true && typeof props.presentationSlotId === 'string'}
            accessibilityLabel={t('computerUse.presentation.sourceBrowser')}
        >
            <SessionViewerSourceAccountScopeProvider accountLifetime={accountLifetime}>
                <SessionViewerControllerScope controller={viewerController}>
                    {announcedMachine
                        ? <CheckoutReachabilityScope scope={announcedMachine}>{runtime}</CheckoutReachabilityScope>
                        : runtime}
                </SessionViewerControllerScope>
            </SessionViewerSourceAccountScopeProvider>
        </RetainedPresentationSlotBinder>
    );
}

function selectBrowserSurfaceSessionFacts(session: Session | null): Readonly<{
    present: boolean;
    interactionEnabled: boolean;
    title: string | null;
    sharedMachineId: string | null;
}> {
    return {
        present: session !== null,
        interactionEnabled: session?.access?.capabilities.submitAgentInput ?? true,
        title: session ? getSessionName(session) : null,
        sharedMachineId: readSharedSessionMachineId(session),
    };
}

function BrowserSurfaceRuntime(props: BrowserSurfaceHostProps): React.ReactElement {
    const presentationVisible = useRetainedPresentationSlotVisible();
    const retainedRect = useRetainedPresentationSlotGeometry(props.presentationSlotId);
    const measuredRect = props.measuredRect === undefined ? retainedRect : props.measuredRect;
    const visible = props.visible !== false && presentationVisible;
    const currentUiContextReader = useOptionalCurrentUiContextReader();
    const borrowedAccountLifetime = useSessionViewerSourceAccountLifetime();
    const featureScope = browserSurfaceFeatureScope(props.pluginBrowserActionContext?.serverId
        ?? props.pluginAccountLifetime?.scope.serverId ?? borrowedAccountLifetime?.scope.serverId
        ?? props.localServicePreviewServerId);
    const browserDecision = useFeatureDecision(props.browserFeatureDecision === undefined ? 'browser' : null, featureScope);
    const viewTargetsDecision = useFeatureDecision('browser.viewTargets', featureScope);
    const diagnosticsDecision = useFeatureDecision('browser.diagnostics', featureScope);
    const contextDecision = useFeatureDecision('browser.context', featureScope);
    const automationDecision = useFeatureDecision('browser.automation', featureScope);
    const recordingDecision = useFeatureDecision('browser.recording', featureScope);
    const browserFeatureDecision = props.browserFeatureDecision === undefined ? browserDecision : props.browserFeatureDecision;
    const policy = props.policy ?? {
        browserEnabled: browserFeatureDecision?.state === 'enabled',
        viewTargetsEnabled: viewTargetsDecision?.state === 'enabled',
        diagnosticsEnabled: diagnosticsDecision?.state === 'enabled',
        contextEnabled: contextDecision?.state === 'enabled',
        automationEnabled: automationDecision?.state === 'enabled',
        recordingEnabled: recordingDecision?.state === 'enabled',
    };
    const desktopWebViewAvailability = useDesktopWebViewNativeAvailability({
        platform: props.platform,
        availability: props.desktopWebViewAvailability,
    });
    const unavailableReason = resolveBrowserSurfaceUnavailableReason(policy);
    const nativeViewCaptureHandlerRegistered = useDesktopBrowserRecordingReverseCaptureHandler(props.pluginBrowserActionContext?.machineId);
    const [surfaceState, setSurfaceState] = React.useState<BrowserSurfaceState>(() => ({
        browserState: props.initialBrowserState,
        navigationEffect: null,
    }));
    const surfaceStateRef = React.useRef<BrowserSurfaceState>(surfaceState);
    React.useEffect(() => {
        setSurfaceState(current => {
            const browserState = refreshBrowserNativeViewCaptureCapabilities(current.browserState, {
                desktopWebViewAvailability, nativeViewCaptureHandlerRegistered,
            });
            if (browserState === current.browserState) return current;
            const next = { ...current, browserState };
            surfaceStateRef.current = next;
            return next;
        });
    }, [desktopWebViewAvailability, nativeViewCaptureHandlerRegistered, surfaceState.browserState]);
    const resetKey = props.surfaceKey ?? props.initialBrowserState;
    const previousResetKeyRef = React.useRef(resetKey);
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const previousLifecycleSnapshotRef = React.useRef<BrowserSurfaceLifecycleSnapshot | null>(null);
    const browserActionAccountLifetime = React.useMemo(() => props.pluginAccountLifetime
        ?? borrowedAccountLifetime ?? captureActiveServerAccountScopeLifetime(),
    [borrowedAccountLifetime, props.pluginAccountLifetime, resetKey]);
    const presenceSessionId = props.pluginBrowserActionContext?.sessionId ?? null;
    const presenceServerId = props.pluginBrowserActionContext?.serverId ?? null;
    const sessionFacts = useSessionSelector(
        presenceSessionId ?? '',
        presenceServerId,
        useShallow(selectBrowserSurfaceSessionFacts),
    );
    const browserMachineId = props.pluginBrowserActionContext?.machineId?.trim() ?? null;
    const sessionRpcSessionId = !browserMachineId ? presenceSessionId : null;
    const interactionEnabled = sessionFacts.interactionEnabled;
    const browserMachineScope = React.useMemo(() => (browserMachineId && presenceServerId
        ? { serverId: presenceServerId, machineId: browserMachineId } : null), [browserMachineId, presenceServerId]);
    const browserOperationScope = browserActionAccountLifetime?.isCurrent()
        && (!presenceServerId || areServerProfileIdentifiersEquivalent(presenceServerId, browserActionAccountLifetime.scope.serverId))
        ? browserActionAccountLifetime.scope : null;
    const reviewStartAvailable = useStorage(selectReviewStartAvailable);
    const openExecutionRunDraft = useOpenExecutionRunLauncherDraft();
    const onTryApp = React.useCallback((address: string) => {
        if (!browserOperationScope || !browserActionAccountLifetime?.isCurrent()) return;
        void openExecutionRunDraft(reviewQaStartSeed({ scope: browserOperationScope, sessionId: presenceSessionId, address }));
    }, [browserActionAccountLifetime, browserOperationScope, openExecutionRunDraft, presenceSessionId]);
    const firstUseScope = React.useMemo(() => (browserOperationScope && browserMachineId && presenceSessionId && sessionFacts.present
        ? { serverId: browserOperationScope.serverId, accountId: browserOperationScope.accountId, machineId: browserMachineId, sessionId: presenceSessionId }
        : null), [browserMachineId, browserOperationScope, presenceSessionId, sessionFacts.present]);
    const firstUse = useBrowserOpenFirstUse(firstUseScope);
    const machineIds = React.useMemo(() => (browserMachineId ? [browserMachineId] : []), [browserMachineId]);
    const browserMachineName = useMachineDisplayNamesById(machineIds)[browserMachineId ?? ''] ?? null;
    const focusedView = selectActiveBrowserView(surfaceState.browserState, props.browserSessionId)
        ?? (presenceSessionId ? selectActiveBrowserView(surfaceState.browserState, presenceSessionId) : null);
    // A retained runtime outlives its route feed; subscribe here unless the
    // caller explicitly supplies a preview snapshot.
    const previewController = useLocalServicePreviewStateController({
        machineId: focusedView?.target.kind === 'localServicePreview' ? focusedView.target.machineId : null,
        serverId: props.localServicePreviewServerId,
        enabled: props.localServicePreviewState === undefined,
        presentationPolicy: props.keepAliveAboveRouter === true && typeof props.presentationSlotId === 'string'
            ? 'retained' : 'presented',
    });
    const localServicePreviewState = props.localServicePreviewState === undefined ? previewController.state : props.localServicePreviewState;
    const openExternalFacts = { localServiceTargets: props.localServiceTargets, launchpadRows: props.launchpadRows,
        previewState: localServicePreviewState, serverId: props.localServicePreviewServerId,
        localServiceAddressScope: props.localServiceAddressScope ?? (browserMachineId && presenceSessionId
            ? { machineId: browserMachineId, sessionId: presenceSessionId } : undefined) };
    const openExternalFactsRef = React.useRef(openExternalFacts);
    openExternalFactsRef.current = openExternalFacts;
    const openExternalAvailability = selectBrowserOpenExternalAvailability({ ...openExternalFacts, view: focusedView });
    // A Details tab is named by the page it shows: a launchpad tab reopened over its kept page, or a page opened in
    // place, reads the page's title, not "Browser". Presentation only; the tab's stored title stays as it is.
    const publishDetailTitle = useNavigationTitleChromePublisher()?.setDetailTitle;
    const shownTitle = focusedView?.title?.trim() || null;
    React.useEffect(() => {
        if (!publishDetailTitle) return undefined;
        publishDetailTitle(shownTitle);
        return () => publishDetailTitle(null);
    }, [publishDetailTitle, shownTitle]);
    const reportedViewRef = React.useRef<Readonly<{ resetKey: typeof resetKey; view: BrowserSurfaceViewStateChange }> | null>(null);
    React.useEffect(() => {
        if (!focusedView) return;
        const view = { browserSessionId: focusedView.browserSessionId, viewId: focusedView.viewId, target: focusedView.target,
            title: focusedView.title, currentUrl: focusedView.currentUrl };
        const previous = reportedViewRef.current;
        reportedViewRef.current = { resetKey, view };
        // Mount/reset only hydrates. Persist actual engine changes, not the seed or callback churn; a launchpad
        // reports the page it holds once, so a kept page gets its tab.
        if (!previous || previous.resetKey !== resetKey) {
            if (props.reportsShownView === true) props.onViewStateChange?.(view);
            return;
        }
        if (previous.view.browserSessionId === view.browserSessionId && previous.view.viewId === view.viewId
            && previous.view.title === view.title && previous.view.currentUrl === view.currentUrl) return;
        props.onViewStateChange?.(view);
    }, [focusedView?.browserSessionId, focusedView?.viewId, focusedView?.title, focusedView?.currentUrl, props.onViewStateChange, resetKey]);
    const annotationContextRef = React.useRef(props.browserContext ?? props.productModels?.browserContext);
    annotationContextRef.current = props.browserContext ?? props.productModels?.browserContext;
    const releaseClosedView = React.useCallback((view: Readonly<{ browserSessionId: string; viewId: string }>, closeTab = true) => {
        const context = annotationContextRef.current;
        if (context) {
            const state = context.readState?.() ?? context.state;
            const next = closeBrowserAnnotationView(state, view);
            if (next !== state) context.onStateChange(next);
        }
        // The workspace owns tab selection and restores its previous tab when this one closes.
        if (closeTab && view.viewId === focusedView?.viewId && view.browserSessionId === focusedView.browserSessionId) props.onCloseTab?.();
    }, [focusedView?.browserSessionId, focusedView?.viewId, props.onCloseTab]);
    const applyDaemonEvents = React.useCallback((events: readonly BrowserEventV1[], profileMetadata?: BrowserProfileV1) => {
        const current = surfaceStateRef.current;
        const closedViews: Array<Readonly<{ view: Readonly<{ browserSessionId: string; viewId: string }>; closeTab: boolean }>> = [];
        const browserState = events.reduce((state, event) => {
            const next = applyBrowserControlEvent(state, event);
            if (event.kind === 'viewClosed' && state.viewsById[event.viewId]) {
                const restarted = event.reasonCode === 'daemon_restarted';
                if (restarted || !next.viewsById[event.viewId]) {
                    closedViews.push({ view: state.viewsById[event.viewId]!, closeTab: !restarted });
                }
            }
            return next;
        }, current.browserState);
        // Profile selection replaces the engine behind the same logical view in one receipt.
        // Release its old annotation source, while the final projection owns workspace closure.
        // A daemon restart retires the picture but leaves the region for the owner's Reopen state.
        for (const { view, closeTab } of closedViews) releaseClosedView(view, closeTab && !browserState.viewsById[view.viewId]);
        if (browserState === current.browserState && !profileMetadata) return;
        const next = { ...current, browserState, ...(profileMetadata ? { profileMetadata } : {}) };
        surfaceStateRef.current = next;
        setSurfaceState(next);
    }, [releaseClosedView]);
    const receiveBrowserEvent = React.useCallback((event: BrowserEventV1) => {
        const adopted = event.kind === 'viewOpened' && event.openerViewId !== undefined
            && event.openerViewId === focusedView?.viewId
            && !surfaceStateRef.current.browserState.viewsById[event.viewId];
        applyDaemonEvents([event]);
        // Use the existing workspace opener (and its createBrowserViewDetailsTab owner). The
        // stream runtime supplies the daemon-discovered target, including its complete identity.
        if (adopted && event.kind === 'viewOpened') props.onOpenTarget?.(event.target,
            { platform: event.platform, ...(event.currentUrl ? { currentUrl: event.currentUrl } : {}) });
    }, [applyDaemonEvents, focusedView?.viewId, props.onOpenTarget]);
    const logicalViewId = focusedView?.viewId ?? props.browserSessionId;
    // The Browser view owns profile requests through Privacy's confirmation, even when the panel closes.
    const { execute: executeMountedAction, executeForPresentation, executeValue: executeProfileAction, ready: profileActionsReady } =
        useMountedActionExecution(browserActionAccountLifetime?.scope);
    // B-RC7 (dark-model wiring, §3.8): construct the already-built live-engine diagnostics runtime
    // for the active view. It is view-bound (it needs `focusedView`), so the host is its natural
    // owner. The diagnostics runtime exposes an injected collector or the daemon's
    // on-demand snapshot source, including an authoritative view with empty history.
    const executeDiagnosticsAction = React.useCallback((actionId: Parameters<typeof executeMountedAction>[0],
        input: unknown, operation?: Parameters<typeof executeMountedAction>[2]) =>
        executeMountedAction(actionId, input, { ...operation, retainInvocation: true }), [executeMountedAction]);
    // Interactive diagnostics selections use the existing selected-element context owner. Frozen
    // annotation hover/picks settle their finite waiter and never enter this callback.
    const onBrowserContextAttachUnavailable = (props.browserContext ?? props.productModels?.browserContext)?.onAttachUnavailable;
    const handleElementPickerAnnotationBridge = React.useCallback(async (result: BrowserDiagnosticsElementPickerResultV1) => {
        if (result.status !== 'selected') return;
        const outcome = await executeForPresentation('browser.context.captureSelectedElement', {
            browserSessionId: props.browserSessionId,
            viewId: result.viewId,
            navigationGeneration: result.navigationGeneration,
            pickerResult: result,
        }, { defaultSessionId: props.pluginBrowserActionContext?.sessionId });
        if (outcome && !outcome.ok && Object.is(previousResetKeyRef.current, resetKey)) {
            onBrowserContextAttachUnavailable?.(outcome);
        }
    }, [executeForPresentation, onBrowserContextAttachUnavailable, props.browserSessionId, props.pluginBrowserActionContext?.sessionId, resetKey]);

    const browserActionTarget = React.useMemo<ActionExecutorContext['externalActionTarget']>(() => {
        return browserMachineId ? { kind: 'machine', machineId: browserMachineId } : undefined;
    }, [browserMachineId]);
    const liveBrowserDiagnostics = useBrowserDiagnosticsRuntime({
        view: focusedView ?? null,
        enabled: policy.diagnosticsEnabled === true,
        automationEnabled: policy.automationEnabled === true,
        daemonSnapshotMachineId: browserMachineId,
        daemonSnapshotServerId: focusedView?.target.kind === 'localServicePreview'
            ? props.localServicePreviewServerId ?? presenceServerId : presenceServerId,
        onElementPickerResult: handleElementPickerAnnotationBridge,
        actionExecute: executeDiagnosticsAction,
        actionContext: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            defaultSessionId: props.pluginBrowserActionContext?.sessionId ?? undefined,
            externalActionTarget: browserActionTarget,
            serverId: browserActionAccountLifetime?.scope.serverId,
            expectedAccountId: browserActionAccountLifetime?.scope.accountId },
        isCurrent: () => mountedRef.current && !unavailableReason && Object.is(previousResetKeyRef.current, resetKey)
            && browserActionAccountLifetime?.isCurrent() === true
            && (!presenceServerId || areServerProfileIdentifiersEquivalent(presenceServerId, browserActionAccountLifetime.scope.serverId)),
    });
    // B-RC7 (dark-model wiring): construct the in-app automation control service for this host and
    // thread it as the `browserAutomation` product model — the single owner the in-iframe automation
    // owner (`WebIframeEngine`) registers against and the runtime action path resolves through.
    // Uses the existing product decision independently of diagnostics presentation. An explicitly
    // injected automation model still wins (the merge below prefers props.browserAutomation).
    const liveBrowserAutomation = useBrowserAutomationRuntime({
        enabled: policy.automationEnabled === true,
        engineBridge: liveBrowserDiagnostics?.bridge,
    });
    const hostActivelyViewed = useHostActivelyViewed();
    const baseBrowserAutomation = props.browserAutomation ?? liveBrowserAutomation;
    // The session whose agent drives this surface's browser: named by the presence capsule for every
    // view, whether or not in-app automation is enabled.
    const browserAgent = React.useMemo(() => (presenceSessionId
        ? { sessionId: presenceSessionId, serverId: presenceServerId }
        : null), [presenceServerId, presenceSessionId]);
    const mergedProductModels = mergeBrowserSurfaceProductModels(props.productModels, {
        browserContext: props.browserContext,
        browserDiagnostics: props.browserDiagnostics ?? liveBrowserDiagnostics,
        browserAutomation: baseBrowserAutomation,
        browserRecording: props.browserRecording,
        browserProfile: props.browserProfile,
        supplementalDiagnostics: props.supplementalDiagnostics,
    });
    // The in-app browser engines carry no daemon-issued profile; back the surface with the
    // host-local default so the launchpad's external-URL rows resolve as allowed (rather than
    // disabled on `profile_missing`) and a typed/opened URL seeds a navigating view. An explicitly
    // supplied profile (e.g. a daemon/session one) still wins.
    const profileMetadata = surfaceState.profileMetadata;
    const activeProfileId = focusedView ? surfaceState.browserState.sessionsById[focusedView.browserSessionId]?.profileId : undefined;
    const hasManagedView = isManagedBrowserView(focusedView);
    const managedProfile = React.useMemo(() => hasManagedView
        ? resolveManagedBrowserProfile(activeProfileId, presenceSessionId) : null, [activeProfileId, hasManagedView, presenceSessionId]);
    const browserProfile = resolveLocalBrowserProfile(profileMetadata && profileMetadata.profileId === activeProfileId
        ? profileMetadata : mergedProductModels?.browserProfile?.profile ?? managedProfile);
    const profileManagement = React.useMemo(() => browserOperationScope && browserMachineId ? {
        actions: { executeValue: executeProfileAction, ready: profileActionsReady },
        source: {
            scope: browserOperationScope, machineId: browserMachineId,
            ...(focusedView && (hasManagedView || presenceSessionId) ? { selection: {
                actionId: hasManagedView ? 'browser.profile.select' as const : 'browser.view.open' as const,
                command: { kind: 'openView' as const,
                    browserSessionId: hasManagedView ? focusedView.browserSessionId : presenceSessionId!, viewId: focusedView.viewId,
                    platform: focusedView.platform,
                    target: !hasManagedView && focusedView.target.kind === 'externalUrl' && focusedView.currentUrl
                        ? resolveExternalUrlTargetFromInput(focusedView.currentUrl) ?? focusedView.target : focusedView.target,
                    ...(!hasManagedView ? { engineOverride: 'managed' as const } : {}),
                    ...(focusedView.currentUrl ? { currentUrl: focusedView.currentUrl } : {}), focus: true },
                onSelected: (profile: BrowserProfileV1, events: readonly BrowserEventV1[]) => applyDaemonEvents(events, profile),
            } } : {}),
        },
    } : undefined, [applyDaemonEvents, browserMachineId, browserOperationScope,
        executeProfileAction, focusedView, hasManagedView, presenceSessionId, profileActionsReady]);
    const productModels = {
            ...(mergedProductModels ?? {}),
            browserProfile: {
                ...(mergedProductModels?.browserProfile ?? {}),
                profile: browserProfile,
                management: mergedProductModels?.browserProfile?.management ?? profileManagement,
            },
        };
    const pluginBrowserPolicyContext = React.useMemo(
        () => createPluginUiPolicyEvaluationContext(
            {
                platform: props.platform,
                profileMode: browserProfile.storageMode === 'plugin'
                    ? undefined
                    : browserProfile.storageMode,
                data: {
                    plugin: { enabled: true },
                    session: { exists: props.browserSessionId.trim().length > 0 },
                    browser: {
                        exists: focusedView !== null,
                        origin: resolveUrlOrigin(focusedView?.pendingUrl ?? focusedView?.currentUrl),
                    },
                },
            },
            props.pluginBrowserPolicyContext,
        ),
        [
            browserProfile.storageMode,
            focusedView?.currentUrl,
            focusedView?.pendingUrl,
            props.browserSessionId,
            props.platform,
            props.pluginBrowserPolicyContext,
        ],
    );
    const browserDiagnosticsForShell = policy.diagnosticsEnabled
        ? productModels?.browserDiagnostics ?? null
        : null;
    const queryAnnotationElementAtPoint = React.useCallback(async (point: ImagePointV1, navigationGeneration?: number, preview?: boolean) => {
        if (!focusedView) return null;
        const response = await executeDiagnosticsAction('browser.diagnostics.elementPicker.start', {
            v: 1, pickerRequestId: randomUUID(), browserSessionId: focusedView.browserSessionId,
            viewId: focusedView.viewId, navigationGeneration: navigationGeneration ?? focusedView.navigationGeneration,
            tier: focusedView.adapterKind === 'chromiumSidecar' ? 'cdp' : 'injectedPage',
            action: 'start', point, ...(preview ? { preview } : {}), diagnosticsInteractionEnabled: true,
        }, { defaultSessionId: props.pluginBrowserActionContext?.sessionId, externalActionTarget: browserActionTarget });
        if (!response.ok) return null;
        const result = BrowserDiagnosticsElementPickerResultV1AnswerSchema.safeParse(response.result);
        return result.success ? result.data : null;
    }, [focusedView, executeDiagnosticsAction, props.pluginBrowserActionContext?.sessionId, browserActionTarget]);
    const browserContextForShell = React.useMemo(() => {
        if (!policy.contextEnabled || !productModels?.browserContext) {
            return null;
        }
        return {
            ...productModels.browserContext,
            queryElementAtPoint: productModels.browserContext.queryElementAtPoint ?? queryAnnotationElementAtPoint,
        };
    }, [
        policy.contextEnabled,
        productModels?.browserContext,
        queryAnnotationElementAtPoint,
    ]);
    const lifecycleSlot = React.useMemo(
        () => createPresentationSlot({ ...props, measuredRect, visible }),
        [props.active, measuredRect, props.presentationSlotId, visible],
    );
    const lifecycleSnapshot = React.useMemo(() => reconcileBrowserPresentationSlots({
        logicalViewId,
        previous: previousLifecycleSnapshotRef.current,
        nextSlots: lifecycleSlot ? [lifecycleSlot] : [],
        hostAvailability: 'available',
    }), [lifecycleSlot, logicalViewId]);
    const runtimeAutomationAdapter = React.useMemo(() => {
        const controlService = policy.automationEnabled === true
            ? productModels?.browserAutomation?.controlService
            : null;
        return controlService ? { controlService } : undefined;
    }, [policy.automationEnabled, productModels?.browserAutomation?.controlService]);
    const browserActionServerId = props.pluginBrowserActionContext?.serverId;
    // Approval can yield while the mounted policy/platform facts change. Read the current facts
    // at semantic dispatch, rather than letting the awaiting callback keep an old permission.
    const browserActionFactsRef = React.useRef({ unavailableReason, desktopWebViewAvailability,
        nativeViewCaptureHandlerRegistered, browserProfile, browserFeatureDecision,
        allowExternalUrlBrowsing: props.allowExternalUrlBrowsing ?? true });
    browserActionFactsRef.current = { unavailableReason, desktopWebViewAvailability,
        nativeViewCaptureHandlerRegistered, browserProfile, browserFeatureDecision,
        allowExternalUrlBrowsing: props.allowExternalUrlBrowsing ?? true };
    const isBrowserActionCurrent = React.useCallback(() => Boolean(mountedRef.current
        && Object.is(previousResetKeyRef.current, resetKey)
        && browserActionAccountLifetime?.isCurrent()
        && (!browserActionServerId || areServerProfileIdentifiersEquivalent(browserActionServerId, browserActionAccountLifetime.scope.serverId))),
    [browserActionAccountLifetime, browserActionServerId, resetKey]);
    const applyRuntimeDispatchResult = React.useCallback<BrowserRuntimeControlAdapter['applyDispatchResult']>((result) => {
        if (!isBrowserActionCurrent()) return;
        if (props.onFocusTab && result.effects.some(effect => effect.kind === 'clientLocalFocus')) {
            const focus = props.onFocusTab();
            if (!focus.ok) return { ok: false, errorCode: focus.code, error: focus.code };
        }
        const next = {
            ...surfaceStateRef.current,
            browserState: result.state,
            navigationEffect: selectNavigationEffect(result.effects),
        };
        surfaceStateRef.current = next;
        setSurfaceState(next);
        for (const effect of result.effects) {
            if (effect.kind === 'clientLocalView' && effect.command.kind === 'closeView') {
                releaseClosedView(effect.command);
            }
            if (effect.kind === 'clientLocalView' && (effect.command.kind === 'openView' || effect.command.kind === 'setTarget')) {
                props.onViewTargetChange?.({ browserSessionId: effect.command.browserSessionId,
                    viewId: effect.command.viewId, target: effect.command.target });
            }
        }
    }, [isBrowserActionCurrent, props.onFocusTab, props.onViewTargetChange, releaseClosedView]);

    const daemonCommandSender = props.sendDaemonCommand ?? productModels?.browserContext?.daemonControl?.sendCommand;
    const receiveDaemonEvents = React.useCallback((events: readonly BrowserEventV1[]) => {
        if (isBrowserActionCurrent()) applyDaemonEvents(events);
    }, [applyDaemonEvents, isBrowserActionCurrent]);
    const sendDaemonCommand = React.useMemo(() => daemonCommandSender
        ? (command: BrowserCommandV1) => daemonCommandSender(command, receiveDaemonEvents)
        : undefined, [daemonCommandSender, receiveDaemonEvents]);
    const downloadOwnerRef = React.useRef<BrowserRuntimeControlAdapter['saveDownload'] | null>(null);
    const onDownloadOwnerChange = React.useCallback((owner: BrowserRuntimeControlAdapter['saveDownload'] | null) => {
        downloadOwnerRef.current = owner;
    }, []);
    const runtimeControlAdapter = React.useMemo<BrowserRuntimeControlAdapter>(() => ({
        accountLifetime: browserActionAccountLifetime,
        readState: () => isBrowserActionCurrent() && !browserActionFactsRef.current.unavailableReason ? surfaceStateRef.current.browserState : null,
        readAddressFacts: () => openExternalFactsRef.current,
        get saveDownload() { return downloadOwnerRef.current ?? undefined; },
        resolveOpenExternalUrl: async (view, signal) => {
            if (!isBrowserActionCurrent() || !browserActionAccountLifetime) return { ok: false, reasonCode: 'browser_view_unavailable' };
            return resolveBrowserOpenExternalUrl({ ...openExternalFactsRef.current, view,
                scope: browserActionAccountLifetime.scope, signal });
        },
        applyDispatchResult: applyRuntimeDispatchResult,
        applyDaemonEvents: receiveDaemonEvents,
        readDispatchOptions: (command) => {
            const facts = browserActionFactsRef.current;
            return { desktopWebViewAvailability: facts.desktopWebViewAvailability,
                nativeViewCaptureHandlerRegistered: facts.nativeViewCaptureHandlerRegistered,
                ...(('kind' in command && (command.kind === 'openView' || command.kind === 'setTarget')) ? {
                    targetPolicyDecision: evaluateBrowserTargetPolicy({ target: command.target, profile: facts.browserProfile,
                        browserFeatureDecision: facts.browserFeatureDecision, allowExternalUrlBrowsing: facts.allowExternalUrlBrowsing }),
                } : {}),
            };
        },
        ...(sendDaemonCommand ? { sendDaemonCommand } : {}),
    }), [browserActionAccountLifetime, isBrowserActionCurrent, applyRuntimeDispatchResult, receiveDaemonEvents, sendDaemonCommand]);
    const createBrowserActionExecute = React.useCallback(() => createFrontDoorActionExecute(undefined, {
        runtimeActions: { browserControl: runtimeControlAdapter, browserAutomation: runtimeAutomationAdapter },
        isActionEnabled: () => isBrowserActionCurrent() && !browserActionFactsRef.current.unavailableReason,
    }), [runtimeControlAdapter, runtimeAutomationAdapter, isBrowserActionCurrent]);
    const executeBrowserAction = React.useMemo(() => createBrowserActionExecute(), [createBrowserActionExecute]);
    const subscribeBrowserEvents = props.subscribeBrowserEvents
        ?? (props.browserContext ?? props.productModels?.browserContext)?.daemonControl?.subscribeBrowserEvents;
    React.useEffect(() => subscribeBrowserEvents?.(event => applyDaemonEvents([event])), [subscribeBrowserEvents, applyDaemonEvents]);

    React.useEffect(() => {
        if (Object.is(previousResetKeyRef.current, resetKey)) {
            return;
        }
        previousResetKeyRef.current = resetKey;
        const next = {
            browserState: props.initialBrowserState,
            navigationEffect: null,
        };
        surfaceStateRef.current = next;
        setSurfaceState(next);
    }, [props.initialBrowserState, resetKey]);

    React.useEffect(() => {
        previousLifecycleSnapshotRef.current = lifecycleSnapshot;
        props.onLifecycleChange?.(lifecycleSnapshot);
    }, [lifecycleSnapshot, props.onLifecycleChange]);

    React.useEffect(() => {
        if (unavailableReason) {
            return undefined;
        }
        const unregister = [...new Set([props.browserSessionId, focusedView?.browserSessionId].filter((id): id is string => Boolean(id)))].map(browserSessionId =>
            registerBrowserRuntimeControlAdapter({ browserSessionId, control: runtimeControlAdapter,
                ...(browserMachineId && policy.automationEnabled ? { managedAutomationMachineId: browserMachineId } : {}),
                ...(liveBrowserDiagnostics?.runtimeAdapter ? { diagnostics: liveBrowserDiagnostics.runtimeAdapter } : {}),
                ...(runtimeAutomationAdapter ? { automation: runtimeAutomationAdapter } : {}) }));
        return () => unregister.forEach(dispose => dispose());
    }, [runtimeControlAdapter, props.browserSessionId, focusedView?.browserSessionId, runtimeAutomationAdapter, liveBrowserDiagnostics?.runtimeAdapter,
        unavailableReason, browserMachineId, policy.automationEnabled]);
    React.useEffect(publishRegisteredBrowserViews, [surfaceState.browserState]);

    React.useEffect(() => {
        const machineId = props.pluginBrowserActionContext?.machineId?.trim();
        const sessionId = props.pluginBrowserActionContext?.sessionId?.trim();
        if (!machineId || !sessionId || !focusedView || unavailableReason
            || (focusedView.engineKind !== 'webIframe' && focusedView.engineKind !== 'nativeWebView'
                && focusedView.engineKind !== 'desktopWebView')) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        const serverId = props.pluginBrowserActionContext?.serverId;
        // An explicitly Home-bound pane must never advertise its room on another Home's socket.
        if (serverId && (!lifetime || !areServerProfileIdentifiersEquivalent(serverId, lifetime.scope.serverId))) return;
        const view = { browserSessionId: focusedView.browserSessionId, viewId: focusedView.viewId, sessionId,
            accountScope: lifetime?.scope };
        let disposed = false;
        let unregister: (() => void) | undefined;
        const retirement = lifetime?.onRetire(() => {
            disposed = true;
            unregister?.();
        });
        // Keep the socket graph out of the synchronous surface render path.
        void import('@/sync/api/session/apiSocket').then(({ apiSocket }) => {
            if (disposed || lifetime?.isCurrent() === false) return;
            unregister = apiSocket.installBrowserAutomationReverseDispatch(machineId, view);
        });
        return () => {
            disposed = true;
            retirement?.dispose();
            unregister?.();
        };
    }, [focusedView?.browserSessionId, focusedView?.viewId, focusedView?.engineKind,
        props.pluginBrowserActionContext?.machineId,
        props.pluginBrowserActionContext?.serverId, props.pluginBrowserActionContext?.sessionId,
        unavailableReason]);

    const onCommand = React.useCallback(async (command: BrowserCommandV1, engineOverride?: BrowserOpenEngineOverride) => {
        const result = await executeBrowserAction(browserControlActionId(command),
            engineOverride && (command.kind === 'openView' || command.kind === 'setTarget') ? { ...command, engineOverride } : command, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: browserActionAccountLifetime?.scope.serverId,
        expectedAccountId: browserActionAccountLifetime?.scope.accountId,
        defaultSessionId: props.pluginBrowserActionContext?.sessionId ?? undefined,
        externalActionTarget: browserActionTarget,
        });
        const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result.ok ? result.result : result.details);
        if (browserActionAccountLifetime
            && (command.kind === 'openView' || command.kind === 'setTarget' || command.kind === 'navigate')) {
            const openedTarget = surfaceStateRef.current.browserState.viewsById[command.viewId]?.target;
            // Address resolution owns Service identity; managed streams reopen the requested page.
            const requestedTarget = command.kind === 'navigate' ? resolveExternalUrlTargetFromInput(command.url) : command.target;
            const recentTarget = openedTarget?.kind === 'localServicePreview' ? openedTarget : requestedTarget;
            if (dispatched?.success && dispatched.data.status === 'dispatched' && openedTarget && recentTarget) {
                rememberOpenedBrowserTarget(browserActionAccountLifetime.scope, recentTarget);
            }
        }
        // The person's close holds while the Machine is away. Its page can outlive this tab: the Session's Browser shows
        // a kept page again through discovery, and ending the Session closes it.
        if (command.kind === 'closeView' && isBrowserCloseUnanswered(result)
            && surfaceStateRef.current.browserState.viewsById[command.viewId]) {
            applyDaemonEvents([{ kind: 'viewClosed', eventId: `${command.commandId}:viewClosed`,
                browserSessionId: command.browserSessionId, viewId: command.viewId, occurredAt: 0 }]);
            publishPresentationNotice({ key: `browser-close-unanswered:${command.viewId}`, severity: 'info',
                message: t('browserPresence.closedUnanswered') });
        }
        // The person's own browser can keep a tab (a page asking "Leave site?", a drag): say so, the page stays usable.
        if (command.kind === 'closeView') {
            const key = `browser-close-refused:${command.viewId}`;
            if (!result.ok && result.errorCode === 'tab_still_open') {
                publishPresentationNotice({ key, severity: 'info', message: t('browserPresence.closeRefused') });
            } else retirePresentationNotice(key);
        }
        if (dispatched?.success && dispatched.data.cleanupFailure) {
            const { status, cleanupFailure } = dispatched.data;
            const key = status === 'failed' ? 'browser-close-refused' : 'browser-replaced-tab-kept';
            publishPresentationNotice({ key: `${key}:${cleanupFailure.viewId}`, severity: 'info',
                message: t(status === 'failed' ? 'browserPresence.closeRefused' : 'browserPresence.replacedTabKept') });
        }
        return result;
    }, [executeBrowserAction, applyDaemonEvents, browserActionAccountLifetime, props.pluginBrowserActionContext?.sessionId, browserActionTarget]);

    // The Machine that runs this browser receives the sign-ins; the sheet reads its sources only while open.
    const onImportLogins = React.useMemo(() => (browserOperationScope && browserMachineId
        ? (view: Readonly<{ browserSessionId: string; viewId: string; profileId: string; profileName: string | null }>) => {
            // Loaded on demand: a browser that never opens the import keeps none of its code.
            void import('@/components/browser/profile/BrowserLoginImportSheet').then(module => module.presentBrowserLoginImportSheet({
                serverId: browserOperationScope.serverId, accountId: browserOperationScope.accountId, machineId: browserMachineId, ...view }));
        }
        : undefined), [browserMachineId, browserOperationScope]);
    const onOpenInSystemBrowser = React.useCallback((view: Readonly<{ browserSessionId: string; viewId: string }>) => executeBrowserAction(
        'browser.view.openExternal', { ...view, commandId: `browser_command:${view.viewId}:openExternal:${Date.now()}` }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: browserActionAccountLifetime?.scope.serverId,
            expectedAccountId: browserActionAccountLifetime?.scope.accountId,
            defaultSessionId: props.pluginBrowserActionContext?.sessionId ?? undefined,
            externalActionTarget: browserActionTarget,
        }), [executeBrowserAction, browserActionAccountLifetime, props.pluginBrowserActionContext?.sessionId, browserActionTarget]);

    const onOpenDevtools = React.useCallback((view: Readonly<{ browserSessionId: string; viewId: string }>) => executeBrowserAction(
        'browser.view.openDevtools', { ...view, commandId: `browser_command:${view.viewId}:openDevtools:${Date.now()}` }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: browserActionAccountLifetime?.scope.serverId,
            expectedAccountId: browserActionAccountLifetime?.scope.accountId,
            defaultSessionId: props.pluginBrowserActionContext?.sessionId ?? undefined,
            externalActionTarget: browserActionTarget,
        }), [executeBrowserAction, browserActionAccountLifetime, props.pluginBrowserActionContext?.sessionId, browserActionTarget]);

    // The sandbox belongs to the Machine: a Project's or a loose Browser needs no Session to allow it.
    const onAllowBrowserSandbox = React.useMemo(() => (browserOperationScope && browserMachineId
        ? () => allowBrowserSandbox(executeBrowserAction, {
            serverId: browserOperationScope.serverId, accountId: browserOperationScope.accountId,
            machineId: browserMachineId, sessionId: presenceSessionId ?? undefined,
        }) : undefined), [executeBrowserAction, browserOperationScope, browserMachineId, presenceSessionId]);

    const readViewAutomation = React.useCallback(async (
        target: Readonly<{ browserSessionId: string; viewId: string }>,
        operation: 'snapshot' | 'timeline',
    ) => {
        const view = runtimeControlAdapter.readState()?.viewsById[target.viewId];
        if (!view || view.browserSessionId !== target.browserSessionId) {
            return { ok: false as const, errorCode: 'runtime_action_disabled', error: 'browser_view_unavailable' };
        }
        const sessionId = props.pluginBrowserActionContext?.sessionId;
        return await executeBrowserAction(operation === 'snapshot' ? 'browser.automation.snapshot' : 'browser.automation.timeline.get', {
            v: 1, ...target, automationRequestId: randomUUID(),
            navigationGeneration: view.navigationGeneration, requestedBy: 'user',
            requesterRef: sessionId ? { kind: 'session', id: sessionId } : { kind: 'browserView', id: view.viewId },
            actionKind: operation === 'snapshot' ? 'snapshot' : 'getActionTimeline',
        }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: browserActionAccountLifetime?.scope.serverId,
            expectedAccountId: browserActionAccountLifetime?.scope.accountId,
            defaultSessionId: sessionId ?? undefined,
            externalActionTarget: browserActionTarget,
        });
    }, [executeBrowserAction, runtimeControlAdapter, browserActionAccountLifetime,
        props.pluginBrowserActionContext?.sessionId, browserActionTarget]);

    const onCheckAgain = React.useCallback((target: Readonly<{ browserSessionId: string; viewId: string }>) =>
        readViewAutomation(target, 'snapshot'), [readViewAutomation]);
    const readAutomationTimeline = React.useCallback<ReadBrowserAutomationTimeline>(async target => {
        const result = await readViewAutomation(target, 'timeline');
        if (!result.ok) return result;
        const timeline = BrowserAutomationTimelineV1Schema.safeParse(result.result);
        if (!timeline.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        // Present only the action and its outcome. Neither request details nor result details reach the drawer.
        return { ok: true, entries: timeline.data.entries.map(({ timelineEntryId, actionKind, status, queuedAtMs }) =>
            ({ timelineEntryId, actionKind, status, queuedAtMs })) };
    }, [readViewAutomation]);

    // B-2 cause-2: in-app render engines (iframe / RN WebView / Wry-desktop child view) own their
    // own page-load lifecycle. They feed it back here through the SAME canonical
    // `applyBrowserControlEvent` path the daemon engines use, so a URL-bearing open (seeded as
    // `loading` per B-2 cause-1) transitions to `ready`/`failed` instead of spinning forever. The
    // engine never reaches into the reducer directly — it only emits a normalized lifecycle signal.
    const applyViewLifecycleSignal = React.useCallback((
        target: BrowserViewLifecycleTarget,
        signal: BrowserViewLifecycleSignal,
    ) => {
        const event = browserViewLifecycleEvent(target, signal);
        if (!event) {
            return;
        }
        setSurfaceState((current) => {
            const browserState = applyBrowserControlEvent(current.browserState, event);
            if (browserState === current.browserState) {
                return current;
            }
            const next = {
                ...current,
                browserState,
                navigationEffect: current.navigationEffect,
            };
            surfaceStateRef.current = next;
            return next;
        });
    }, []);

    // OWNER-NAV (DV-NAV): navigate the CURRENT browser tab in place — an in-place `openView` that
    // materializes / retargets the view in THIS host. This is the canonical current-tab seam the
    // launchpad/new-tab URL entry uses; it NEVER spawns a sibling workspace tab. Only EXTERNAL
    // surfaces (Services rows, session-header button) create a new tab via `props.onOpenTarget`.
    const [targetChoice, setTargetChoice] = React.useState<BrowserTargetChoice>();
    const navigateCurrentTabInPlace = React.useCallback(async (target: BrowserViewTargetV1, options?: Partial<BrowserLaunchpadOpenTargetOptions>) => {
        const engineOverride = options?.engineOverride ?? (target.kind === 'externalUrl' ? targetChoice : undefined);
        // Changing the engine keeps the tab: the same view, in the Browser session that owns it.
        const identity = resolveBrowserViewIdentityForTarget(target, options?.engineOverride && focusedView
            ? { browserSessionId: focusedView.browserSessionId, viewId: focusedView.viewId }
            : { browserSessionId: props.browserSessionId });
        // Allowing the sandbox is the last step of opening the page, so the page the person asked for opens next.
        const open = async (): Promise<Awaited<ReturnType<typeof onCommand>>> => {
            const result = await onCommand({
                kind: 'openView',
                commandId: `browser_command:${identity.viewId}:open:${Date.now()}`,
                ...identity,
                target,
                platform: options?.platform ?? props.platform,
                currentUrl: options?.currentUrl ?? resolveInitialCurrentUrl(target),
                currentUrlExpiresAt: options?.currentUrlExpiresAt,
                focus: true,
                ...(engineOverride ? { engineOverride } : {}),
            });
            const dispatch = result.ok ? BrowserCommandDispatchResultV1AnswerSchema.safeParse(result.result) : null;
            const failure = !result.ok ? result : dispatch?.success && dispatch.data.status === 'failed'
                ? { ok: false as const, errorCode: dispatch.data.error.code, error: dispatch.data.error.message } : null;
            const switchingShownPage = options?.engineOverride && identity.viewId === focusedView?.viewId;
            const openingFirstChromePage = !focusedView?.viewId && engineOverride === 'userBrowser';
            if (failure && (switchingShownPage || openingFirstChromePage || (!focusedView?.viewId && failure.errorCode === 'sandbox_unavailable'))
                && isBrowserActionCurrent()) {
                alertActionExecutionFailure(failure, {
                    fallbackMessage: t('browserPresence.chromeEnd.openFailed'), closedCodesOnly: true,
                    ...(failure.errorCode === 'sandbox_unavailable' && onAllowBrowserSandbox ? {
                        title: t('browserPresence.stream.sandboxNeededTitle'),
                        recovery: { label: t('browserPresence.stream.sandboxAllow'), onPress: async () => { if (await recoverBrowserSandbox(onAllowBrowserSandbox, isBrowserActionCurrent)) await open(); } },
                    } : {}),
                });
            }
            return result;
        };
        return await open();
    }, [
        onCommand,
        isBrowserActionCurrent,
        onAllowBrowserSandbox,
        props.browserSessionId,
        props.platform,
        focusedView?.browserSessionId,
        focusedView?.viewId,
        targetChoice,
    ]);

    const viewTarget: BrowserTargetChoice | undefined = focusedView?.adapterKind === 'userBrowserExtension'
        ? 'userBrowser' : hasManagedView ? 'managed' : undefined;
    const selectBrowserTarget = React.useCallback(async (choice: BrowserTargetChoice) => {
        if (focusedView) {
            if (choice === viewTarget && focusedView.adapterRefreshStatus !== 'error') return;
            // A Machine's preview belongs to its Service; only a page with its own address can move.
            const page = focusedView.target.kind === 'localServicePreview' ? null : resolveBrowserViewPageTarget(focusedView);
            if (!page) return;
            const result = await navigateCurrentTabInPlace(page, { engineOverride: choice });
            const dispatch = result.ok ? BrowserCommandDispatchResultV1AnswerSchema.safeParse(result.result) : null;
            if (!dispatch?.success || dispatch.data.status !== 'dispatched') return;
        }
        setTargetChoice(choice);
    }, [focusedView, navigateCurrentTabInPlace, viewTarget]);
    // The page in view says which browser it is in; the last choice speaks only before a page is open.
    const shownTarget = viewTarget ?? targetChoice;
    // A service's preview outside the managed Browser is shown by the person's own device: it is in neither.
    const previewOnThisDevice = focusedView?.target.kind === 'localServicePreview' && !hasManagedView;
    const targetSwitcher = props.targetSwitcher && !previewOnThisDevice ? { ...props.targetSwitcher,
        machineName: props.targetSwitcher.machineName ?? browserMachineName,
        ...(hasManagedView ? { managedProfile: browserProfile } : {}),
        ...(props.targetSwitcher.session && sessionFacts.present && sessionFacts.title !== null
            ? { session: { ...props.targetSwitcher.session, title: sessionFacts.title } }
            : {}),
        ...(props.applyTargetSwitcherToView ? { selectedTarget: shownTarget ?? props.targetSwitcher.selectedTarget,
            onSelectTarget: selectBrowserTarget } : {}) } : null;

    const onOpenTarget = props.onOpenTarget ?? navigateCurrentTabInPlace;
    const resolveContributedAction = React.useMemo(
        () => createPluginUiProjectedActionResolver(props.pluginUiProjection?.actionsById),
        [props.pluginUiProjection?.actionsById],
    );
    const pluginBrowserActionAccountLifetime = props.pluginAccountLifetime ?? null;
    const pluginBrowserActionGeneration = props.pluginBrowserProjection?.generation;
    const pluginBrowserActionCurrentRef = React.useRef({
        accountLifetime: pluginBrowserActionAccountLifetime,
        generation: pluginBrowserActionGeneration,
        interactionEnabled: props.pluginUiInteractionEnabled === true,
    });
    pluginBrowserActionCurrentRef.current = {
        accountLifetime: pluginBrowserActionAccountLifetime,
        generation: pluginBrowserActionGeneration,
        interactionEnabled: props.pluginUiInteractionEnabled === true,
    };
    const onPluginBrowserAction = React.useCallback<NonNullable<React.ComponentProps<typeof BrowserShell>['onPluginBrowserAction']>>(
        (action, input) => {
            const isCurrent = () => (
                mountedRef.current && Object.is(previousResetKeyRef.current, resetKey)
                && pluginBrowserActionCurrentRef.current.accountLifetime === pluginBrowserActionAccountLifetime
                && pluginBrowserActionCurrentRef.current.generation === pluginBrowserActionGeneration
                && pluginBrowserActionAccountLifetime?.isCurrent() === true
                && pluginBrowserActionCurrentRef.current.interactionEnabled
            );
            fireAndForget(executePluginBrowserAction({
                action,
                machineId: props.pluginBrowserActionContext?.machineId,
                serverId: props.pluginBrowserActionContext?.serverId,
                sessionId: props.pluginBrowserActionContext?.sessionId,
                input,
                policyContext: pluginBrowserPolicyContext,
                resolveContributedAction,
                pluginUiProjection: props.pluginUiProjection,
                accountLifetime: pluginBrowserActionAccountLifetime,
                ...(currentUiContextReader
                    ? { readCurrentUiContext: currentUiContextReader.readCurrentUiContext }
                    : {}),
                isCurrent,
            }).then(outcome => {
                if (!outcome.ok && !outcome.operationOwnsPresentation && isCurrent()
                    && outcome.code !== 'stale_surface' && outcome.reason !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) {
                    alertPluginActionFailure(outcome, undefined, action.pluginId);
                }
            }), { tag: 'BrowserSurfaceHost.pluginAction' });
        },
        [
            props.pluginBrowserActionContext?.machineId,
            props.pluginBrowserActionContext?.serverId,
            props.pluginBrowserActionContext?.sessionId,
            resetKey,
            pluginBrowserActionGeneration,
            pluginBrowserPolicyContext,
            pluginBrowserActionAccountLifetime,
            resolveContributedAction,
            currentUiContextReader,
        ],
    );

    if (unavailableReason) {
        return (
            <BrowserSurfaceFallback
                reason={unavailableReason}
                testID={`${props.testID ?? 'browser-surface'}-unavailable-${unavailableReason}`}
            />
        );
    }

    function renderShell(panels: React.ReactNode, pluginPanelToggles: readonly BrowserPluginPanelToggle[]) {
        return (
            <BrowserShell
                accountLifetime={browserActionAccountLifetime}
                agent={browserAgent}
                browserSessionId={focusedView?.browserSessionId ?? props.browserSessionId}
                viewId={focusedView?.viewId ?? null}
                platform={props.platform}
                state={surfaceState.browserState}
                accountScope={browserOperationScope}
                interactionEnabled={interactionEnabled}
                onCommand={onCommand}
                onCheckAgain={onCheckAgain}
                readAutomationTimeline={visible && hostActivelyViewed && policy.automationEnabled ? readAutomationTimeline : undefined}
                onAllowBrowserSandbox={onAllowBrowserSandbox}
                onOpenInSystemBrowser={onOpenInSystemBrowser}
                onTryApp={browserOperationScope && reviewStartAvailable ? onTryApp : undefined}
                onImportLogins={onImportLogins}
                openExternalAvailability={openExternalAvailability}
                onOpenDevtools={onOpenDevtools}
                daemonControlAvailable={sendDaemonCommand !== undefined}
                managedBrowserAvailable={Boolean(browserMachineId)}
                machine={browserMachineScope}
                onViewLifecycle={applyViewLifecycleSignal}
                lifecycleState={lifecycleSlot ? lifecycleSnapshot.lifecycleState : undefined}
                launchpadRows={props.launchpadRows}
                localServiceTargets={props.localServiceTargets}
                launchpadRefreshStatus={props.launchpadRefreshStatus}
                launchpadRefreshError={props.launchpadRefreshError}
                onRefreshLaunchpad={props.onRefreshLaunchpad}
                onOpenTarget={onOpenTarget}
                onOpenNewTab={props.onOpenNewTab}
                onCloseTab={props.onCloseTab}
                onNavigateInPlace={navigateCurrentTabInPlace}
                browserFeatureDecision={browserFeatureDecision}
                desktopWebViewAvailability={desktopWebViewAvailability}
                allowExternalUrlBrowsing={props.allowExternalUrlBrowsing}
                localServicePreviewState={localServicePreviewState}
                localServicePreviewServerId={props.localServicePreviewServerId}
                localServicePreviewAdmission={props.localServicePreviewAdmission}
                pluginUiProjection={props.pluginUiProjection}
                pluginUiInteractionEnabled={props.pluginUiInteractionEnabled}
                pluginBrowserProjection={props.pluginBrowserProjection}
                pluginBrowserPolicyContext={pluginBrowserPolicyContext}
                onPluginBrowserAction={props.pluginUiInteractionEnabled === true ? onPluginBrowserAction : undefined}
                simulatorPreviewRuntime={props.simulatorPreviewRuntime}
                browserContext={browserContextForShell}
                browserDiagnostics={browserDiagnosticsForShell}
                navigationBridge={liveBrowserDiagnostics?.bridge}
                browserAutomation={policy.automationEnabled === true ? productModels?.browserAutomation : null}
                browserRecording={policy.recordingEnabled === true ? productModels?.browserRecording : null}
                browserProfile={productModels?.browserProfile}
                navigationEffect={surfaceState.navigationEffect}
                supplementalDiagnostics={policy.diagnosticsEnabled ? productModels?.supplementalDiagnostics : null}
                onOpenPageInBrowser={selectBrowserTarget}
                headerAccessory={targetSwitcher ? <BrowserTargetSwitcher {...targetSwitcher} /> : null}
                panels={panels}
                pluginPanelToggles={pluginPanelToggles}
                nowMs={props.nowMs}
                testID={props.testID}
            />
        );
    }

    // A tab with its own view keeps watching that Browser session after the view closes.
    // An empty Session launchpad follows the coding Session for agent-opened views.
    const discoveryBrowserSessionId = presenceSessionId && !selectActiveBrowserView(props.initialBrowserState, props.browserSessionId)
        ? presenceSessionId
        : props.browserSessionId;

    return (
        // Discovery's delivered snapshot belongs to this surface projection. A reset must
        // rehydrate from the daemon rather than keep a baseline for the discarded state.
        <BrowserStreamedSurfaceRuntimeHost key={props.surfaceKey} input={{
            view: focusedView ?? null,
            profileId: activeProfileId,
            browserSessionId: discoveryBrowserSessionId,
            enabled: policy.browserEnabled && policy.viewTargetsEnabled && visible && hostActivelyViewed,
            machineId: props.pluginBrowserActionContext?.machineId,
            serverId: props.pluginBrowserActionContext?.serverId,
            sessionRpcSessionId,
            sessionMachineId: sessionFacts.sharedMachineId,
            interactionEnabled,
            machineName: browserMachineName,
            firstUse,
            onBrowserEvent: receiveBrowserEvent,
            onDownloadOwnerChange,
        }}>
            <BrowserFirstUseFailurePresentationContext.Provider value={firstUse?.acknowledgeFailure ?? null}>
                <BrowserPluginSurfacePlacements
                    browserSessionId={props.browserSessionId}
                    focusedTarget={focusedView?.target}
                    platform={props.platform}
                    pluginUiProjection={props.pluginUiProjection}
                    projectionInteractionEnabled={props.pluginUiInteractionEnabled}
                    localServicePreviewState={localServicePreviewState}
                    executionMachineId={props.pluginBrowserActionContext?.machineId}
                    executionServerId={props.pluginBrowserActionContext?.serverId}
                    executionSessionId={props.pluginBrowserActionContext?.sessionId}
                    nowMs={props.nowMs}
                    testID={props.testID}
                    render={renderShell}
                />
            </BrowserFirstUseFailurePresentationContext.Provider>
        </BrowserStreamedSurfaceRuntimeHost>
    );
}
