import type {
    BrowserEventV1} from '@happier-dev/protocol/browser/events/v1';
import type {
    BrowserViewTargetV1,
} from '@happier-dev/protocol/browser/target/v1';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { withoutPreviewAdmission } from '@/sync/domains/local/services/preview/url';
import { retainDeep, retainShallow } from '@/sync/domains/state/structuralSharing';

import { isClientRenderedBrowserEngine, type BrowserPreviewAdmittedEvent } from './lifecycle';
import { buildBrowserAdapterCapabilities } from '../adapters/capabilities';
import type { DesktopWebViewNativeAvailability } from '../adapters/desktopWebView';
import type {
    BrowserControlState,
    BrowserControlViewState,
} from './state';

/**
 * The control state no longer holds an ordering/focus map (the workspace owns tab order/active).
 * `currentTarget` is a derived convenience pointer to the most recently materialized view's
 * target; with a single view per content record it is simply that view's target.
 */
function deriveCurrentTarget(
    viewsById: Readonly<Record<string, BrowserControlViewState>>,
    preferredViewId?: string,
): BrowserViewTargetV1 | null {
    if (preferredViewId && viewsById[preferredViewId]) {
        return viewsById[preferredViewId].target;
    }
    const views = Object.values(viewsById);
    return views.length > 0 ? views[views.length - 1].target : null;
}

export function createBrowserControlState(): BrowserControlState {
    return {
        sessionsById: {},
        viewsById: {},
        currentTarget: null,
    };
}

export function beginBrowserAdapterRefresh(state: BrowserControlState, viewId: string): BrowserControlState {
    const view = state.viewsById[viewId];
    if (!view) {
        return state;
    }
    return {
        ...state,
        viewsById: {
            ...state.viewsById,
            [viewId]: {
                ...view,
                adapterRefreshStatus: 'refreshing',
                adapterRefreshError: null,
            },
        },
    };
}

/** Refresh capture readiness without replacing navigation or engine-owned capabilities. */
export function refreshBrowserNativeViewCaptureCapabilities(state: BrowserControlState, input: Readonly<{
    desktopWebViewAvailability: DesktopWebViewNativeAvailability | null;
    nativeViewCaptureHandlerRegistered: boolean;
}>): BrowserControlState {
    let viewsById = state.viewsById;
    for (const view of Object.values(state.viewsById)) {
        if (view.engineKind !== 'desktopWebView') continue;
        const automationActions = buildBrowserAdapterCapabilities({
            adapterKind: view.adapterKind, supportedTargetKinds: [view.target.kind],
            supportedRenderEngines: [view.engineKind], desktopWebViewSupport: input.desktopWebViewAvailability?.supports,
            nativeViewCaptureHandlerRegistered: input.nativeViewCaptureHandlerRegistered,
        }).automationActions;
        if (!automationActions) continue;
        const recording = automationActions.recording;
        const previousRecording = view.adapterCapabilities.automationActions?.recording;
        if (recording === previousRecording || sameStrictJsonValue(recording, previousRecording, { omitUndefinedObjectMembers: true })) continue;
        viewsById = { ...viewsById, [view.viewId]: { ...view, adapterCapabilities: {
            ...view.adapterCapabilities, automationActions: { ...(view.adapterCapabilities.automationActions ?? automationActions), recording },
        } } };
    }
    return viewsById === state.viewsById ? state : { ...state, viewsById };
}

function createViewFromOpenedEvent(event: Extract<BrowserEventV1, { kind: 'viewOpened' }>): BrowserControlViewState {
    // A URL-bearing open on a CLIENT-RENDERED engine (iframe / RN WebView / Wry-desktop child view)
    // is NOT already-loaded: the engine still has to fetch+paint the page. Seed it as `loading` so
    // the spinner shows, and rely on the engine's load-end (onLoad/onLoadEnd/publishPageInfo) feeding
    // `navigationFinished` back through `applyBrowserControlEvent` to reach `ready` (B-2 cause-1 — the
    // old `'ready'`/progress-1 seed marked the page already-loaded so no spinner ever showed). A
    // daemon-authoritative engine (`streamedSurface`) emits real navigation events, so a URL-bearing
    // open there is genuinely already-rendered.
    const hasUrl = Boolean(event.currentUrl);
    const clientRendered = isClientRenderedBrowserEngine(event.engineKind);
    return {
        browserSessionId: event.browserSessionId,
        viewId: event.viewId,
        target: event.target,
        platform: event.platform,
        adapterKind: event.adapterKind,
        engineKind: event.engineKind,
        adapterCapabilities: event.adapterCapabilities,
        currentUrl: event.currentUrl ?? null,
        currentUrlExpiresAt: event.currentUrlExpiresAt ?? null,
        pendingUrl: null,
        title: event.target.display?.title ?? null,
        faviconUrl: null,
        loadingState: hasUrl ? (clientRendered ? 'loading' : 'ready') : 'idle',
        loadingProgress: hasUrl ? (clientRendered ? 0 : 1) : null,
        navigationGeneration: event.navigationGeneration ?? 0,
        canGoBack: false,
        canGoForward: false,
        securityOrigin: null,
        lastError: null,
        openerViewId: event.openerViewId ?? null,
        adapterRefreshStatus: 'idle',
        adapterRefreshError: null,
    };
}

function markViewUnavailable(state: BrowserControlState, view: BrowserControlViewState, reasonCode: string): BrowserControlState {
    return {
        ...state,
        viewsById: {
            ...state.viewsById,
            [view.viewId]: {
                ...view,
                loadingState: 'failed',
                lastError: reasonCode,
                adapterRefreshStatus: 'error',
                adapterRefreshError: reasonCode,
            },
        },
    };
}

function resolveNextNavigationGeneration(
    view: BrowserControlViewState,
    nextUrl: string | null | undefined,
    options: Readonly<{ documentReplacement?: boolean }> = {},
): number {
    if (nextUrl == null) {
        return view.navigationGeneration;
    }
    if (options.documentReplacement || nextUrl !== view.currentUrl) {
        return view.navigationGeneration + 1;
    }
    return view.navigationGeneration;
}

function removeViewsForSession(
    viewsById: Readonly<Record<string, BrowserControlViewState>>,
    browserSessionId: string,
): Readonly<Record<string, BrowserControlViewState>> {
    const next = { ...viewsById };
    for (const [viewId, view] of Object.entries(next)) {
        if (view.browserSessionId === browserSessionId) {
            delete next[viewId];
        }
    }
    return next;
}

/**
 * Strip the frame's one-use admission from reported and requested locations. The view and its
 * consumers use the document address without the credential.
 */
function withoutViewAdmission(state: BrowserControlState, event: BrowserEventV1): BrowserEventV1 {
    const target = event.kind === 'viewOpened' ? event.target
        : 'viewId' in event ? state.viewsById[event.viewId]?.target : undefined;
    if (target?.kind !== 'localServicePreview') return event;
    let next = event;
    for (const key of ['currentUrl', 'pendingUrl', 'failedUrl'] as const) {
        const value: unknown = (next as Record<string, unknown>)[key];
        if (typeof value !== 'string') continue;
        const clean = withoutPreviewAdmission(value);
        if (clean !== value) next = { ...next, [key]: clean } as BrowserEventV1;
    }
    return next;
}

export function applyBrowserControlEvent(state: BrowserControlState, input: BrowserEventV1 | BrowserPreviewAdmittedEvent): BrowserControlState {
    if (input.kind === 'previewAdmitted') {
        const view = state.viewsById[input.viewId];
        if (view?.browserSessionId !== input.browserSessionId || view.previewOrigin === input.origin) return state;
        return { ...state, viewsById: { ...state.viewsById, [input.viewId]: { ...view, previewOrigin: input.origin } } };
    }
    const event = withoutViewAdmission(state, input);
    if ('viewId' in event && event.kind !== 'viewOpened') {
        const view = state.viewsById[event.viewId];
        if (view && (view.browserSessionId !== event.browserSessionId
            || event.navigationGeneration !== undefined && event.navigationGeneration < view.navigationGeneration)) return state;
    }
    switch (event.kind) {
        case 'sessionCreated':
            return {
                sessionsById: {
                    ...state.sessionsById,
                    [event.browserSessionId]: {
                        browserSessionId: event.browserSessionId,
                        profileId: event.profileId,
                        state: 'active',
                        createdAt: event.occurredAt,
                    },
                },
                viewsById: state.viewsById,
                currentTarget: deriveCurrentTarget(state.viewsById),
            };
        case 'sessionClosed': {
            const viewsById = removeViewsForSession(state.viewsById, event.browserSessionId);
            return {
                sessionsById: {
                    ...state.sessionsById,
                    [event.browserSessionId]: {
                        ...(state.sessionsById[event.browserSessionId] ?? {
                            browserSessionId: event.browserSessionId,
                            profileId: 'unknown',
                            createdAt: event.occurredAt,
                        }),
                        state: 'closed',
                        closedAt: event.occurredAt,
                    },
                },
                viewsById,
                currentTarget: deriveCurrentTarget(viewsById),
            };
        }
        case 'viewOpened': {
            const view = state.viewsById[event.viewId];
            // Re-admitting the same captured daemon view hydrates its binding facts;
            // navigation and controller continuity already belong to the live record.
            const nativeRebind = view?.adapterKind === 'chromiumSidecar' && event.adapterKind === 'chromiumSidecar'
                && event.target.kind !== 'streamedBrowser'
                && (view.target.kind === 'streamedBrowser' || view.target.targetId === event.target.targetId);
            const sameStream = view?.browserSessionId === event.browserSessionId
                && view.adapterRefreshError !== 'daemon_restarted'
                && view.engineKind === 'streamedSurface' && event.engineKind === 'streamedSurface'
                && (nativeRebind || (view.target.kind === 'streamedBrowser' && event.target.kind === 'streamedBrowser'
                    && view.target.targetId === event.target.targetId));
            const nextView = sameStream ? retainDeep(view, { ...view,
                // Native events carry the semantic URL; discovery owns the renderer source.
                target: nativeRebind && view.target.kind === 'streamedBrowser' ? view.target : event.target,
                platform: event.platform, adapterKind: event.adapterKind,
                engineKind: event.engineKind, adapterCapabilities: event.adapterCapabilities,
                openerViewId: event.openerViewId ?? null,
                // The same stream opening again is the owner saying it is back (Chrome reconnected, the tab
                // was handed back): the end it reported no longer holds.
                ...(view.adapterRefreshStatus === 'error' ? { loadingState: 'ready' as const, lastError: null,
                    adapterRefreshStatus: 'idle' as const, adapterRefreshError: null } : {}),
            }) : createViewFromOpenedEvent(event);
            if (nextView === view) return state;
            const viewsById = {
                ...state.viewsById,
                [event.viewId]: nextView,
            };
            return {
                sessionsById: state.sessionsById,
                viewsById,
                currentTarget: deriveCurrentTarget(viewsById, event.viewId),
            };
        }
        case 'viewClosed': {
            const view = state.viewsById[event.viewId];
            if (event.reasonCode === 'daemon_restarted' && view) {
                return markViewUnavailable(state, view, event.reasonCode);
            }
            const viewsById = { ...state.viewsById };
            delete viewsById[event.viewId];
            return {
                sessionsById: state.sessionsById,
                viewsById,
                currentTarget: deriveCurrentTarget(viewsById),
            };
        }
        case 'viewFocused':
            // Focus is owned by the workspace engine; this remains only a derived-target hint so a
            // daemon-emitted focus event keeps `currentTarget` pointing at the focused view.
            return {
                ...state,
                currentTarget: deriveCurrentTarget(state.viewsById, event.viewId),
            };
        case 'targetChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            const viewsById = {
                ...state.viewsById,
                [event.viewId]: {
                    ...view,
                    target: event.target,
                    currentUrl: event.currentUrl ?? view.currentUrl,
                    currentUrlExpiresAt: event.currentUrl && event.currentUrl !== view.currentUrl
                        ? null
                        : view.currentUrlExpiresAt,
                    navigationGeneration: event.navigationGeneration ?? resolveNextNavigationGeneration(view, event.currentUrl),
                    pendingUrl: null,
                    title: event.target.display?.title ?? view.title,
                    lastError: null,
                },
            };
            return {
                sessionsById: state.sessionsById,
                viewsById,
                currentTarget: deriveCurrentTarget(viewsById, event.viewId),
            };
        }
        case 'navigationStarted': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: {
                        ...view,
                        pendingUrl: event.pendingUrl,
                        loadingState: 'loading',
                        loadingProgress: 0,
                        lastError: null,
                    },
                },
            };
        }
        case 'navigationCommitted': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: {
                        ...view,
                        currentUrl: event.currentUrl,
                        currentUrlExpiresAt: event.currentUrl !== view.currentUrl ? null : view.currentUrlExpiresAt,
                        navigationGeneration: event.navigationGeneration ?? resolveNextNavigationGeneration(view, event.currentUrl, {
                            documentReplacement: true,
                        }),
                        pendingUrl: null,
                        securityOrigin: event.securityOrigin ?? view.securityOrigin,
                        loadingState: 'loading',
                    },
                },
            };
        }
        case 'navigationFinished': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: {
                        ...view,
                        currentUrl: event.currentUrl ?? view.currentUrl,
                        currentUrlExpiresAt: event.currentUrl && event.currentUrl !== view.currentUrl
                            ? null
                            : view.currentUrlExpiresAt,
                        navigationGeneration: event.navigationGeneration ?? resolveNextNavigationGeneration(view, event.currentUrl),
                        pendingUrl: null,
                        loadingState: 'ready',
                        loadingProgress: 1,
                        lastError: null,
                    },
                },
            };
        }
        case 'navigationFailed': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            const failedUrl = event.failedUrl ?? view.pendingUrl ?? view.currentUrl;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: {
                        ...view,
                        currentUrl: failedUrl,
                        currentUrlExpiresAt: failedUrl !== view.currentUrl ? null : view.currentUrlExpiresAt,
                        pendingUrl: null,
                        loadingState: 'failed',
                        lastError: event.errorCode,
                    },
                },
            };
        }
        case 'navigationStateChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            const nextView = retainShallow(view, {
                ...view,
                currentUrl: event.currentUrl ?? view.currentUrl,
                pendingUrl: event.pendingUrl ?? null,
                navigationGeneration: event.navigationGeneration ?? resolveNextNavigationGeneration(view, event.currentUrl),
                title: event.title ?? view.title,
                faviconUrl: event.faviconUrl ?? view.faviconUrl,
                loadingState: event.loadingState,
                loadingProgress: event.loadingProgress ?? view.loadingProgress,
                canGoBack: event.canGoBack,
                canGoForward: event.canGoForward,
                securityOrigin: event.securityOrigin ?? view.securityOrigin,
                lastError: event.lastError ?? null,
            });
            if (nextView === view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: nextView,
                },
            };
        }
        case 'titleChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: { ...view, title: event.title },
                },
            };
        }
        case 'controllerChanged': {
            const view = state.viewsById[event.viewId];
            if (!view || view.automationController && event.state.controlEpoch < view.automationController.controlEpoch) return state;
            // The action's target can arrive and settle between two renders, so the latest one is kept as
            // its own fact for the cursor to present once (`BrowserAgentPoint`).
            const { activeTarget, activeAutomationRequestId, controlEpoch } = event.state;
            const agentPoint = activeTarget && activeAutomationRequestId
                ? { id: activeAutomationRequestId, controlEpoch, target: activeTarget }
                : view.agentPoint;
            return { ...state, viewsById: { ...state.viewsById, [event.viewId]: { ...view, automationController: event.state, agentPoint } } };
        }
        case 'recordingChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            const recordingFailure = event.failure ?? view.recordingFailure;
            if (sameStrictJsonValue(view.activeRecording ?? null, event.activeRecording)
                && recordingFailure?.recordingId === view.recordingFailure?.recordingId) return state;
            return { ...state, viewsById: { ...state.viewsById, [event.viewId]: {
                ...view, activeRecording: event.activeRecording, recordingFailure,
            } } };
        }
        case 'faviconChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: { ...view, faviconUrl: event.faviconUrl ?? null },
                },
            };
        }
        case 'loadingProgressChanged': {
            const view = state.viewsById[event.viewId];
            if (!view) return state;
            return {
                ...state,
                viewsById: {
                    ...state.viewsById,
                    [event.viewId]: { ...view, loadingProgress: event.loadingProgress },
                },
            };
        }
        case 'viewCrashed':
        case 'adapterUnavailable': {
            const view = state.viewsById[event.viewId];
            return view ? markViewUnavailable(state, view, event.reasonCode) : state;
        }
        case 'permissionRequested':
        case 'downloadRequested':
        case 'popupRequested':
        case 'externalOpenRequested':
            return state;
    }
}
