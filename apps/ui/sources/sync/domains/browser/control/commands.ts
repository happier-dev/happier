import type {
    BrowserCommandV1,
    BrowserEventV1,
    BrowserTargetPolicyDecisionV1,
} from '@happier-dev/protocol';

import type { DesktopWebViewNativeAvailability } from '../adapters/desktopWebView';
import type { BrowserAutomationControlService } from '../automation/controlService';
import { selectBrowserTargetAdapter, type BrowserAdapterSelection, type BrowserOpenEngineOverride } from '../adapters/selection';
import {
    resolveBrowserNavigationVerbAvailability,
    type BrowserNavigationUnavailableReasonCode,
    type BrowserNavigationVerbAvailability,
} from '../adapters/capabilities';
import { LOCAL_BROWSER_PROFILE_ID } from '../profiles/localBrowserProfile';
import { isClientRenderedBrowserEngine } from './lifecycle';
import { applyBrowserControlEvent } from './reducer';
import { resolveExternalUrlTargetFromInput } from '../shell/address';
import type { BrowserControlState, BrowserControlViewState } from './state';

type BrowserNavigationCommand = Extract<
    BrowserCommandV1,
    { kind: 'navigate' | 'goBack' | 'goForward' | 'reload' | 'stop' }
>;

type BrowserFocusViewCommand = Extract<BrowserCommandV1, { kind: 'focusView' }>;
type BrowserViewLifecycleCommand = Extract<BrowserCommandV1, { kind: 'openView' | 'closeView' | 'setTarget' }>;

export type BrowserControlCommandEffect =
    | Readonly<{
        kind: 'openExternalTab';
        selection: Extract<BrowserAdapterSelection, { outcome: 'openExternalTab' }>;
        command: Extract<BrowserCommandV1, { kind: 'openView' }>;
      }>
    | Readonly<{
        // The selector chose the managed Browser: the open goes to the Machine, and its daemon events
        // materialize the view here. Nothing is opened locally.
        kind: 'managedBrowserOpen';
        command: Extract<BrowserCommandV1, { kind: 'openView' }>;
      }>
    | Readonly<{
        kind: 'clientLocalNavigation';
        viewId: string;
        command: BrowserNavigationCommand;
      }>
    | Readonly<{
        kind: 'clientLocalFocus';
        viewId: string;
        command: BrowserFocusViewCommand;
      }>
    | Readonly<{
        kind: 'clientLocalView';
        viewId: string;
        command: BrowserViewLifecycleCommand;
      }>
    | Readonly<{
        kind: 'daemonCommand';
        command: BrowserCommandV1;
      }>
    | Readonly<{
        kind: 'commandRejected';
        command: BrowserCommandV1;
        reasonCode: BrowserNavigationUnavailableReasonCode | 'view_not_found' | 'automation_busy' | 'unsupported_command';
      }>;

export type BrowserControlCommandDispatchResult = Readonly<{
    state: BrowserControlState;
    effects: readonly BrowserControlCommandEffect[];
}>;

export type BrowserControlCommandDispatchOptions = Readonly<{
    engineOverride?: BrowserOpenEngineOverride;
    clientControlService?: Pick<BrowserAutomationControlService, 'recordHumanInput' | 'releaseHumanControl'>;
    sendDaemonCommand?: (command: BrowserCommandV1) => void;
    targetPolicyDecision?: BrowserTargetPolicyDecisionV1 | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    nativeViewCaptureHandlerRegistered?: boolean;
    /**
     * The Browser session on the target Machine, whether standalone or owned by a coding Session.
     */
    managedBrowserSessionId?: string;
}>;

function isFocusViewCommand(command: BrowserCommandV1): command is BrowserFocusViewCommand {
    return command.kind === 'focusView';
}

/** These views run on the Machine and publish Browser frames and presence through the daemon. */
export function isDaemonAuthoritativeBrowserView(view: Pick<BrowserControlViewState, 'adapterKind'> | null | undefined): boolean {
    return isManagedBrowserView(view) || view?.adapterKind === 'userBrowserExtension';
}

/** Machine-managed views can select or import into a Happier Browser profile. */
export function isManagedBrowserView(view: Pick<BrowserControlViewState, 'adapterKind'> | null | undefined): boolean {
    return view?.adapterKind === 'chromiumSidecar' || view?.adapterKind === 'streamedBrowserSurface';
}

function isDaemonAuthoritativeView(state: BrowserControlState, viewId: string): boolean {
    return isDaemonAuthoritativeBrowserView(state.viewsById[viewId]);
}

function resolveNavigationCommandAvailability(
    state: BrowserControlState,
    command: BrowserNavigationCommand,
): BrowserNavigationVerbAvailability {
    return resolveBrowserNavigationVerbAvailability(state.viewsById[command.viewId]?.adapterCapabilities, command.kind);
}

function applyLocalNavigationIntent(
    state: BrowserControlState,
    command: BrowserNavigationCommand,
): BrowserControlState {
    const view = state.viewsById[command.viewId];
    if (!view) {
        return state;
    }
    if (command.kind !== 'navigate') {
        if (command.kind !== 'reload') {
            return state;
        }
        return {
            ...state,
            viewsById: {
                ...state.viewsById,
                [command.viewId]: {
                    ...view,
                    navigationGeneration: view.navigationGeneration + 1,
                    pendingUrl: null,
                    loadingState: 'loading',
                    loadingProgress: 0,
                    lastError: null,
                },
            },
        };
    }
    return {
        ...state,
        viewsById: {
            ...state.viewsById,
            [command.viewId]: {
                ...view,
                pendingUrl: command.url,
                loadingState: 'loading',
                loadingProgress: 0,
                lastError: null,
            },
        },
    };
}

function applyLocalFocusIntent(
    state: BrowserControlState,
    command: BrowserFocusViewCommand,
): BrowserControlState {
    const view = state.viewsById[command.viewId];
    if (!view || view.browserSessionId !== command.browserSessionId) {
        return state;
    }
    // Tab focus/order is owned by the workspace engine; a focus command only updates the derived
    // current-target convenience pointer here (no parallel focus map).
    return {
        ...state,
        currentTarget: view.target,
    };
}

function ensureSessionForOpenView(
    state: BrowserControlState,
    command: Extract<BrowserViewLifecycleCommand, { kind: 'openView' }>,
): BrowserControlState {
    if (state.sessionsById[command.browserSessionId]) {
        return state;
    }
    return applyBrowserControlEvent(state, {
        kind: 'sessionCreated',
        eventId: `${command.commandId}:sessionCreated`,
        browserSessionId: command.browserSessionId,
        profileId: LOCAL_BROWSER_PROFILE_ID,
        occurredAt: 0,
    } satisfies BrowserEventV1);
}

function dispatchOpenViewCommand(
    state: BrowserControlState,
    command: Extract<BrowserViewLifecycleCommand, { kind: 'openView' }>,
    options: BrowserControlCommandDispatchOptions,
): BrowserControlCommandDispatchResult {
    const selectedAdapter = selectBrowserTargetAdapter({
        engineOverride: command.engineOverride ?? options.engineOverride,
        target: command.target,
        platform: command.platform,
        targetPolicyDecision: options.targetPolicyDecision,
        desktopWebViewAvailability: options.desktopWebViewAvailability,
        nativeViewCaptureHandlerRegistered: options.nativeViewCaptureHandlerRegistered,
        managedBrowserAvailable: options.managedBrowserSessionId !== undefined,
    });
    if (!selectedAdapter.ok) {
        return {
            state,
            effects: [{ kind: 'commandRejected', command, reasonCode: 'adapter_unavailable' }],
        };
    }
    if (command.emulation && selectedAdapter.outcome !== 'managedBrowser') {
        return { state, effects: [{ kind: 'commandRejected', command, reasonCode: 'unsupported_command' }] };
    }
    // Fulfill the selector's OS handoff below Action admission; it never materializes a view.
    if (selectedAdapter.outcome === 'openExternalTab') {
        return { state, effects: [{ kind: 'openExternalTab', selection: selectedAdapter, command }] };
    }
    if (selectedAdapter.outcome === 'managedBrowser') {
        // The selector picks the managed Browser only when a Machine route is available.
        return options.managedBrowserSessionId
            ? { state, effects: [{ kind: 'managedBrowserOpen',
                command: { ...command, browserSessionId: options.managedBrowserSessionId } }] }
            : { state, effects: [{ kind: 'commandRejected', command, reasonCode: 'adapter_unavailable' }] };
    }

    const stateWithSession = ensureSessionForOpenView(state, command);
    const openedState = applyBrowserControlEvent(stateWithSession, {
        kind: 'viewOpened',
        eventId: `${command.commandId}:viewOpened`,
        browserSessionId: command.browserSessionId,
        viewId: command.viewId,
        target: command.target,
        platform: command.platform,
        currentUrl: command.currentUrl,
        currentUrlExpiresAt: command.currentUrlExpiresAt,
        adapterKind: selectedAdapter.adapterKind,
        engineKind: selectedAdapter.engineKind,
        adapterCapabilities: selectedAdapter.capabilities,
        openerViewId: command.openerViewId,
        occurredAt: 0,
    } satisfies BrowserEventV1);
    const nextState = command.focus === false
        ? openedState
        : applyBrowserControlEvent(openedState, {
            kind: 'viewFocused',
            eventId: `${command.commandId}:viewFocused`,
            browserSessionId: command.browserSessionId,
            viewId: command.viewId,
            occurredAt: 0,
        } satisfies BrowserEventV1);

    return {
        state: nextState,
        effects: [{
            kind: 'clientLocalView',
            viewId: command.viewId,
            command,
        }],
    };
}

function applyLocalSetTargetIntent(
    state: BrowserControlState,
    command: Extract<BrowserViewLifecycleCommand, { kind: 'setTarget' }>,
    options: BrowserControlCommandDispatchOptions,
): BrowserControlCommandDispatchResult {
    const view = state.viewsById[command.viewId];
    if (!view) {
        return {
            state,
            effects: [{ kind: 'commandRejected', command, reasonCode: 'view_not_found' }],
        };
    }
    const selectedAdapter = selectBrowserTargetAdapter({
        target: command.target,
        platform: view.platform,
        engineOverride: command.engineOverride ?? options.engineOverride,
        targetPolicyDecision: options.targetPolicyDecision,
        desktopWebViewAvailability: options.desktopWebViewAvailability,
        nativeViewCaptureHandlerRegistered: options.nativeViewCaptureHandlerRegistered,
        managedBrowserAvailable: options.managedBrowserSessionId !== undefined,
    });
    // A new external address typed into an embedded page reopens this view in the managed Browser.
    if (selectedAdapter.ok && selectedAdapter.outcome === 'managedBrowser' && options.managedBrowserSessionId) {
        if (isDaemonAuthoritativeBrowserView(view)) {
            options.sendDaemonCommand?.(command);
            return { state, effects: [{ kind: 'daemonCommand', command }] };
        }
        return { state, effects: [{ kind: 'managedBrowserOpen', command: {
            kind: 'openView', commandId: command.commandId, browserSessionId: options.managedBrowserSessionId,
            viewId: command.viewId, target: command.target, platform: view.platform,
            engineOverride: command.engineOverride,
            currentUrl: command.currentUrl ?? selectedAdapter.url, focus: true,
        } }] };
    }
    // `openExternalTab` is an OS-tab handoff, not an in-app render target — reject retargeting to it.
    if (!selectedAdapter.ok || selectedAdapter.outcome !== 'renderEngine') {
        return {
            state,
            effects: [{ kind: 'commandRejected', command, reasonCode: 'adapter_unavailable' }],
        };
    }
    const nextCurrentUrl = command.currentUrl
        ?? (command.target.kind === 'externalUrl' ? command.target.url : view.currentUrl);
    const currentUrlChanged = Boolean(nextCurrentUrl && nextCurrentUrl !== view.currentUrl);
    const clientRendered = isClientRenderedBrowserEngine(selectedAdapter.engineKind);
    const nextView = {
        ...view,
        target: command.target,
        currentUrl: nextCurrentUrl,
        currentUrlExpiresAt: currentUrlChanged ? null : view.currentUrlExpiresAt,
        pendingUrl: null,
        title: command.target.display?.title ?? view.title,
        navigationGeneration: currentUrlChanged
            ? view.navigationGeneration + 1
            : view.navigationGeneration,
        lastError: null,
        adapterKind: selectedAdapter.adapterKind,
        engineKind: selectedAdapter.engineKind,
        adapterCapabilities: selectedAdapter.capabilities,
        adapterRefreshStatus: 'idle' as const,
        adapterRefreshError: null,
        loadingState: currentUrlChanged && clientRendered ? 'loading' as const : view.loadingState,
        loadingProgress: currentUrlChanged && clientRendered ? 0 : view.loadingProgress,
    };
    return {
        state: {
            ...state,
            viewsById: {
                ...state.viewsById,
                [command.viewId]: nextView,
            },
            currentTarget: command.target,
        },
        effects: [{
            kind: 'clientLocalView',
            viewId: command.viewId,
            command,
        }],
    };
}

export function dispatchBrowserControlCommand(
    state: BrowserControlState,
    command: BrowserCommandV1,
    options: BrowserControlCommandDispatchOptions = {},
): BrowserControlCommandDispatchResult {
    if (command.kind === 'openView') {
        return dispatchOpenViewCommand(state, command, options);
    }

    const view = state.viewsById[command.viewId];
    if (!view || view.browserSessionId !== command.browserSessionId) {
        return {
            state,
            effects: [{ kind: 'commandRejected', command, reasonCode: 'view_not_found' }],
        };
    }

    if (command.kind === 'closeView') {
        if (isDaemonAuthoritativeView(state, command.viewId)) {
            options.sendDaemonCommand?.(command);
            return {
                state,
                effects: [{ kind: 'daemonCommand', command }],
            };
        }
        return {
            state: applyBrowserControlEvent(state, {
                kind: 'viewClosed',
                eventId: `${command.commandId}:viewClosed`,
                browserSessionId: command.browserSessionId,
                viewId: command.viewId,
                occurredAt: 0,
            } satisfies BrowserEventV1),
            effects: [{
                kind: 'clientLocalView',
                viewId: command.viewId,
                command,
            }],
        };
    }

    if (command.kind === 'setTarget') {
        return applyLocalSetTargetIntent(state, command, options);
    }

    if (isFocusViewCommand(command)) {
        return {
            state: applyLocalFocusIntent(state, command),
            effects: [{
                kind: 'clientLocalFocus',
                viewId: command.viewId,
                command,
            }],
        };
    }

    if (command.kind === 'takeControl' || command.kind === 'handBack') {
        if (!isDaemonAuthoritativeView(state, command.viewId)) {
            const controller = options.clientControlService;
            if (!controller) return { state, effects: [{ kind: 'commandRejected', command, reasonCode: 'adapter_unavailable' }] };
            if (command.kind === 'takeControl') {
                controller.recordHumanInput({ ...command, inputKind: 'takeControl', occurredAtMs: Date.now() });
            } else if (!controller.releaseHumanControl(command)) {
                return { state, effects: [{ kind: 'commandRejected', command, reasonCode: 'automation_busy' }] };
            }
            return { state, effects: [] };
        }
        options.sendDaemonCommand?.(command);
        return { state, effects: [{ kind: 'daemonCommand', command }] };
    }

    if (command.kind === 'setViewport') {
        if (!isDaemonAuthoritativeView(state, command.viewId)) {
            return { state, effects: [{ kind: 'commandRejected', command, reasonCode: 'unsupported_command' }] };
        }
        options.sendDaemonCommand?.(command);
        return { state, effects: [{ kind: 'daemonCommand', command }] };
    }

    // A new external address entered for an embedded page reopens this view in the managed Browser,
    // the same open the selector decides for a fresh view (web, owner ruling 2026-11-07).
    if (command.kind === 'navigate' && command.navigationIntent !== 'target'
        && options.managedBrowserSessionId && isClientRenderedBrowserEngine(view.engineKind)) {
        const target = resolveExternalUrlTargetFromInput(command.url);
        const selection = target ? selectBrowserTargetAdapter({ target, platform: view.platform,
            targetPolicyDecision: options.targetPolicyDecision, managedBrowserAvailable: true }) : null;
        if (target && selection?.ok && selection.outcome === 'managedBrowser') {
            return { state, effects: [{ kind: 'managedBrowserOpen', command: {
                kind: 'openView', commandId: command.commandId, browserSessionId: options.managedBrowserSessionId,
                viewId: command.viewId, target, platform: view.platform, currentUrl: selection.url, focus: true,
            } }] };
        }
    }

    const navigationAvailability = resolveNavigationCommandAvailability(state, command);
    if (!navigationAvailability.available) {
        return {
            state,
            effects: [{ kind: 'commandRejected', command, reasonCode: navigationAvailability.reasonCode }],
        };
    }

    if (isDaemonAuthoritativeView(state, command.viewId)) {
        options.sendDaemonCommand?.(command);
        return {
            state,
            effects: [{ kind: 'daemonCommand', command }],
        };
    }

    return {
        state: applyLocalNavigationIntent(state, command),
        effects: [{
            kind: 'clientLocalNavigation',
            viewId: command.viewId,
            command,
        }],
    };
}
