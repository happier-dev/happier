import { randomUUID } from 'node:crypto';
import { BROWSER_HOVERED_LINK_BINDING, buildBrowserHoveredLinkScript } from '@happier-dev/peer-mediation/browser/collector/build';
import type { BrowserDaemonViewV1, BrowserNavigationFailureV1 } from '@happier-dev/protocol/browser/control/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { BrowserEventV1Schema, BrowserTitleChangedEventV1Schema } from '@happier-dev/protocol/browser/events/v1';
import { BrowserHttpUrlV1Schema, readBrowserOutsideServiceOrigin } from '@happier-dev/protocol/browser/url';
import type { BrowserEventV1, BrowserCommandDispatchResultV1, BrowserCommandErrorCodeV1, BrowserCommandV1, BrowserSidecarErrorCodeV1, BrowserProfileV1, BrowserViewTargetV1, BrowserPlatformV1 } from '@happier-dev/protocol';
import type { SurfaceInputControl } from '../../surfaces/inputControl';
import { BrowserSidecarCdpTransportError, isBrowserSidecarCdpCommandNotDispatched, isBrowserSidecarCdpUnavailable, readBrowserSidecarNavigationFailure } from './cdpTransport';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import type { HappierProcessRootSource } from '@/daemon/processes/roots/listHappierProcessRoots';
import type { MachineGuardActivityEntryV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import type { BrowserSidecarInteractions } from './interactions';
import type { LocalBrowserWindowSurface } from './localWindow';
import type { BrowserExtensionRecordV1 } from '@happier-dev/protocol/browser/profile/v1';
import { createBrowserViewportOwner, type BrowserViewportOwner } from './viewport';
import { SIDECAR_CDP_DIAGNOSTICS_FIDELITY } from './diagnostics/cdpEventSource';
import { readSidecarFrameAddress, readSidecarFrameUnreachableUrl } from './frame';
import { projectBrowserNavigationEvent } from './navigationEvent';
import { waitForChangeOrDeadline } from '../../lifecycle/waitForChangeOrDeadline';

import {
    BROWSER_ADAPTER_UNAVAILABLE_MESSAGE,
    browserCommandDispatchFailure,
    type BrowserCommandScope,
    type BrowserDaemonControlAdapter,
    type BrowserDaemonViewLifecycleEvent,
} from '../control/types';

export type BrowserSidecarCdpPageHandle = Readonly<{
    targetId: string;
    sessionId?: string;
}>;

export type BrowserSidecarCdpOpenedPage = BrowserSidecarCdpPageHandle & Readonly<{
    initialNavigationAborted?: true;
    navigationFailure?: BrowserNavigationFailureV1;
}>;

export type BrowserSidecarCdpCommandScope = BrowserCommandScope;
export type BrowserCdpInputPoint = Readonly<{ x: number; y: number }>;

export type BrowserSidecarCdpOpenPageInput = BrowserSidecarCdpCommandScope & Readonly<{
    url: string;
    focus: boolean;
    browserContextId?: string;
    beforeNavigate?(handle: BrowserSidecarCdpPageHandle, scope: BrowserSidecarCdpCommandScope): Promise<void>;
}>;
type BeforeNavigation = (
    view: Readonly<{ browserSessionId: string; viewId: string }>,
    handle: BrowserSidecarCdpPageHandle,
    scope: BrowserSidecarCdpCommandScope,
) => Promise<void>;

export type BrowserSidecarCdpControlTransport = Readonly<{
    attachPage?(targetId: string, scope?: BrowserSidecarCdpCommandScope): Promise<BrowserSidecarCdpPageHandle>;
    openPage(input: BrowserSidecarCdpOpenPageInput): Promise<BrowserSidecarCdpOpenedPage>;
    dispatchPageCommand(input: BrowserSidecarCdpCommandScope & BrowserSidecarCdpPageHandle & Readonly<{
        method: string;
        params?: Record<string, unknown>;
        agentPointer?: BrowserCdpInputPoint;
        confidential?: true;
    }>): Promise<unknown>;
    dispatchBrowserCommand(input: BrowserSidecarCdpCommandScope & Readonly<{
        method: string;
        params?: Record<string, unknown>;
    }>): Promise<unknown>;
}>;

/**
 * A raw CDP protocol notification (a message without an `id` — i.e. a Network/Runtime/Page event
 * rather than a command response). `params`/`sessionId` are passed verbatim from the wire; redaction
 * happens downstream in the diagnostics mapper, never here.
 */
export type BrowserSidecarCdpEventNotification = Readonly<{
    method: string;
    params?: Record<string, unknown>;
    sessionId?: string;
}>;

export type BrowserSidecarCdpEventSubscriber = (notification: BrowserSidecarCdpEventNotification) => void;

/**
 * The live CDP transport optionally also surfaces the protocol event stream (not just command
 * responses) so the daemon can feed the offline diagnostics ring from the SAME connection. Absent ⇒
 * no live diagnostics source (fail-closed); the control transport itself stays request/response.
 */
export type BrowserSidecarCdpEventCapableTransport = BrowserSidecarCdpControlTransport & Readonly<{
    installPreparedRequests?(policy: import('./preparedRequests').PreparedBrowserRequests, scope: BrowserSidecarCdpCommandScope): Promise<void>;
    closed?: Promise<BrowserSidecarCdpTransportError>;
    subscribeCdpEvents?(listener: BrowserSidecarCdpEventSubscriber): () => void;
}>;

/**
 * A view-binding transition emitted by the control adapter — the single owner of the
 * view ⇄ CDP page-handle mapping. The diagnostics runtime subscribes to learn exactly which view a
 * live CDP page session belongs to (CDP itself has no notion of a daemon `viewId`).
 */
export type BrowserSidecarViewLifecycleEvent = BrowserDaemonViewLifecycleEvent;

export type BrowserSidecarViewLifecycleSubscriber = (event: BrowserSidecarViewLifecycleEvent) => void;

export type BrowserSidecarControlAdapterFactoryInput = Readonly<{
    machineId: string;
    resolveInputControl?: (view: Readonly<{ browserSessionId: string; viewId: string }>) => SurfaceInputControl | undefined;
    readSessionIdle?: (browserSessionId: string) => Readonly<{ idle: boolean; settledAt?: number }>;
    requestRules?: import('./requestRulesOwner').BrowserRequestRulesOwner;
}>;

export type BrowserSidecarResourceTarget = Readonly<{
    root: HappierProcessRoot;
    /** Explicit Process stop also clears this browser's workspace; automatic stop retains it. */
    stopAndPurge?: () => Promise<void>;
    ownerRef: string;
    idle: boolean | null;
    settledAt?: number;
    label: string;
    wayBack?: MachineGuardActivityEntryV1['wayBack'];
}>;

/**
 * Optional BRW-11 context-capture surface a sidecar control adapter result may carry. When present,
 * the daemon can build a real CDP context producer (page/screenshot/summary/selectedElement) over
 * the SAME live transport and view bindings used for control. Absent ⇒ no producer ⇒ context stays
 * fail-closed (the unavailable source).
 */
export type BrowserSidecarContextCaptureSurface = Readonly<{
    awaitInitialDocument?: AwaitInitialDocument;
    resolveViewportOwner?(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserViewportOwner | undefined;
    interactions?: BrowserSidecarInteractions;
    /** Private actual-launch fact for the exact live owned view, never caller metadata. */
    resolveNativeObservation?(view: Readonly<{ browserSessionId: string; viewId: string }>): 'not_observable' | undefined;
    transport: Pick<BrowserSidecarCdpEventCapableTransport, 'dispatchPageCommand' | 'closed'>
        & Partial<Pick<BrowserSidecarCdpControlTransport, 'dispatchBrowserCommand' | 'openPage'>>;
    resolvePageHandle(
        view: Readonly<{ browserSessionId: string; viewId: string }>,
    ): BrowserSidecarCdpPageHandle | null;
    /** Profile of the same owned view; callers cannot supply a different profile policy. */
    resolveProfile?(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserProfileV1 | null;
    /**
     * Optional live CDP event stream over the SAME transport, used by the offline-diagnostics lane
     * to feed the daemon diagnostics ring. Present only for the real CDP sidecar; absent for
     * in-memory/QA adapters ⇒ no live diagnostics source (fail-closed, ring stays empty).
     */
    subscribeCdpEvents?(listener: BrowserSidecarCdpEventSubscriber): () => void;
    /**
     * Optional view-binding lifecycle from the control adapter so the diagnostics runtime can attach
     * a per-view event source the moment a view's CDP page handle exists (and detach on close).
     */
    subscribeBeforeNavigation?(listener: BeforeNavigation): () => void;
    subscribeViewLifecycle?(listener: BrowserSidecarViewLifecycleSubscriber): () => void;
    getNavigationEvent?(view: Readonly<{ browserSessionId: string; viewId: string }>): Extract<BrowserEventV1, { kind: 'navigationStateChanged' }> | null;
    getNavigationState?(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserSidecarNavigationState | null;
    /** Private native document identity. It stays stable through same-document navigation. */
    getDocumentLoaderId?(view: Readonly<{ browserSessionId: string; viewId: string }>): string | undefined;
    subscribeBrowserEvents?(listener: (event: BrowserEventV1) => void): () => void;
}>;

export type BrowserSidecarControlAdapterFactoryResult =
    | Readonly<{
        ok: true;
        adapter: BrowserDaemonControlAdapter;
        extensions?: BrowserSidecarExtensionSurface;
        localWindow?: LocalBrowserWindowSurface;
        requestRules?: import('./requestRulesOwner').BrowserRequestRulesOwner;
        requestRulesLifecycle?: import('./requestRulesOwner').BrowserRequestRulesLifecycle;
        /** Session end retires its engine, retaining persistent profile storage. */
        stopSession?: (browserSessionId: string) => Promise<void>;
        dispose?: () => void | Promise<void>;
        contextCapture?: BrowserSidecarContextCaptureSurface;
        har?: import('./diagnostics/har').BrowserSidecarHarSurface;
        capturePagePicture?: import('./pagePicture').CapturePagePicture;
        renderFiniteBatch?: (frames: readonly import('./finiteRender').FiniteRenderFrame[], scope?: BrowserSidecarCdpCommandScope) =>
            Promise<import('./finiteRender').FiniteRenderResult>;
        readProcessRoots?: () => readonly HappierProcessRootSource[];
        readResourceTargets?: () => readonly BrowserSidecarResourceTarget[];
        /** Actual child liveness, independent of whether native start identity was readable. */
        isProcessAlive?: () => boolean;
        waitForProcessExit?: () => Promise<void>;
    }>
    | Readonly<{
        ok: false;
        errorCode: BrowserSidecarErrorCodeV1;
        disabledReason: string;
    }>;

export type BrowserSidecarControlAdapterFactory = (
    input: BrowserSidecarControlAdapterFactoryInput
) => BrowserSidecarControlAdapterFactoryResult | Promise<BrowserSidecarControlAdapterFactoryResult>;

/** Private installed-manifest input; public URL navigation keeps its HTTP-only contract. */
export type BrowserSidecarExtensionViewInput = Readonly<{
    commandId: string;
    browserSessionId: string;
    viewId: string;
    profileId: string;
    extension: BrowserExtensionRecordV1;
    kind: 'actionPopup' | 'optionsPage';
    focus?: boolean;
    platform?: BrowserPlatformV1;
}>;

export type BrowserSidecarExtensionSurface = Readonly<{
    openView(input: BrowserSidecarExtensionViewInput, scope?: BrowserSidecarCdpCommandScope): Promise<BrowserCommandDispatchResultV1>;
    restartProfile?(profileId: string): Promise<void>;
    getProfileRuntime?(profileId: string): Readonly<{ active: boolean; extensionDirectories: readonly string[] }>;
}>;

type BrowserSidecarCdpControlAdapterInput = Readonly<{
    browserSessionId: string;
    sidecarId: string;
    transport: BrowserSidecarCdpEventCapableTransport;
    resolveInputControl?: BrowserSidecarControlAdapterFactoryInput['resolveInputControl'];
}>;

/**
 * The control adapter is the single owner of the view → CDP page-handle binding. The BRW-11 context
 * producer needs the same mapping to capture page/screenshot/summary/selectedElement for a view, so
 * the adapter exposes a read-only resolver instead of the producer duplicating (and drifting from)
 * the binding state. Returns `null` for an unbound view so the producer stays fail-closed.
 */
export type BrowserSidecarCdpControlAdapter = BrowserDaemonControlAdapter & Readonly<{
    awaitInitialDocument: AwaitInitialDocument;
    viewportOwner: BrowserViewportOwner;
    extensions: Pick<BrowserSidecarExtensionSurface, 'openView'>;
    getNavigationEvent(view: Readonly<{ browserSessionId: string; viewId: string }>): Extract<BrowserEventV1, { kind: 'navigationStateChanged' }> | null;
    getNavigationState(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserSidecarNavigationState | null;
    getDocumentLoaderId(view: Readonly<{ browserSessionId: string; viewId: string }>): string | undefined;
    subscribeBrowserEvents(listener: (event: BrowserEventV1) => void): () => void;
    resolvePageHandle(
        view: Readonly<{ browserSessionId: string; viewId: string }>,
    ): BrowserSidecarCdpPageHandle | null;
    /**
     * Subscribe to view-binding transitions (bind on openView, unbind on closeView). Returns an
     * unsubscribe handle. Listener errors never break control dispatch.
     */
    subscribeBeforeNavigation(listener: BeforeNavigation): () => void;
    subscribeViewLifecycle(listener: BrowserSidecarViewLifecycleSubscriber): () => void;
    /** Invalidates all bindings before the owning connection/process is torn down. */
    dispose(): void;
}>;

export type BrowserSidecarNavigationState = Readonly<{
    navigationGeneration: number;
    currentUrl?: string;
    title?: string;
    loadingState: 'idle' | 'loading' | 'ready' | 'failed';
    canGoBack: boolean;
    canGoForward: boolean;
}>;

type SidecarViewTarget = Extract<BrowserViewTargetV1, { kind: 'externalUrl' | 'streamedBrowser' }>;

type BoundView = BrowserSidecarCdpPageHandle & {
    browserSessionId: string;
    viewId: string;
    target: SidecarViewTarget;
    platform: BrowserPlatformV1;
    openerViewId?: string;
    state: BrowserSidecarNavigationState;
    navigationEvent?: Extract<BrowserEventV1, { kind: 'navigationStateChanged' }>;
    loaderId?: string;
    pendingDocument?: PendingDocument;
    frameId?: string;
    captureScoped?: true;
    detachLifetime?: () => void;
    detachOutsideServices?: () => void;
};

type InitialDocumentResult = 'committed' | 'browser_adapter_unavailable' | 'navigation_failed' | 'runtime_unavailable' | 'view_closed' | 'stale_navigation';
type DocumentResult = InitialDocumentResult | 'beforeunload' | 'download';
type DocumentWaitResult = DocumentResult | 'deadline' | 'user_canceled';
type PendingDocument = {
    kind: 'open' | 'navigate' | 'reload' | 'history';
    startedLoaderId?: string;
    readers: Set<(result: DocumentResult) => void>;
};
type AwaitInitialDocument = (view: Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
}> & BrowserSidecarCdpCommandScope) => Promise<InitialDocumentResult | 'user_canceled' | 'timed_out'>;

function dispatched(command: Readonly<{ commandId: string }>): Extract<BrowserCommandDispatchResultV1, { status: 'dispatched' }> {
    return {
        v: 1,
        commandId: command.commandId,
        status: 'dispatched',
        adapterKind: 'chromiumSidecar',
        events: [],
    };
}

function failed(
    command: Readonly<{ commandId: string }>,
    code: BrowserCommandErrorCodeV1,
    message: string,
    retryable?: boolean,
    completion?: 'known' | 'unknown',
    navigationFailure?: BrowserNavigationFailureV1,
): BrowserCommandDispatchResultV1 {
    return browserCommandDispatchFailure({
        commandId: command.commandId,
        adapterKind: 'chromiumSidecar',
        code,
        message,
        ...(typeof retryable === 'boolean' ? { retryable } : {}),
        ...(completion ? { completion } : {}),
        ...(navigationFailure ? { navigationFailure } : {}),
    });
}

function cdpFailure(
    command: Readonly<{ commandId: string }>,
    completion: 'known' | 'unknown' = 'unknown',
    error?: unknown,
    navigationFailure?: BrowserNavigationFailureV1,
): BrowserCommandDispatchResultV1 {
    if (error instanceof DOMException && error.name === 'AbortError') return browserRequestAborted(command, completion);
    if (isBrowserSidecarCdpUnavailable(error)) return browserUnavailable(command, completion);
    return failed(command, 'adapter_unavailable', 'The browser couldn’t complete this command.', true, completion, navigationFailure);
}

function browserRequestAborted(
    command: Readonly<{ commandId: string }>,
    completion: 'known' | 'unknown' = 'unknown',
): BrowserCommandDispatchResultV1 {
    return failed(command, 'request_aborted', 'The browser command was canceled.', false, completion);
}

function browserUnavailable(
    command: Readonly<{ commandId: string }>,
    completion: 'known' | 'unknown' = 'unknown',
): BrowserCommandDispatchResultV1 {
    return failed(command, 'browser_adapter_unavailable', BROWSER_ADAPTER_UNAVAILABLE_MESSAGE, true, completion);
}

function navigationTimeout(error: unknown): BrowserNavigationFailureV1 | undefined {
    return error instanceof BrowserSidecarCdpTransportError && error.code === 'cdp_request_timeout' ? { kind: 'timeout' } : undefined;
}

function recordValue(input: unknown): Record<string, unknown> | null {
    return input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : null;
}

function readHistoryEntryId(result: unknown, offset: -1 | 1): number | null {
    const history = recordValue(result);
    if (!history) return null;
    const currentIndex = history.currentIndex;
    const entries = history.entries;
    if (typeof currentIndex !== 'number' || !Number.isInteger(currentIndex) || !Array.isArray(entries)) {
        return null;
    }
    const entry = recordValue(entries[currentIndex + offset]);
    const id = entry?.id;
    return typeof id === 'number' && Number.isInteger(id) ? id : null;
}

function isOwnedSession(input: Readonly<{ browserSessionId: string }>, browserSessionId: string): boolean {
    return input.browserSessionId === browserSessionId;
}

function supportsOpenViewCommand(
    command: Extract<BrowserCommandV1, { kind: 'openView' }>,
    browserSessionId: string,
): boolean {
    return command.browserSessionId === browserSessionId
        && command.target.kind === 'externalUrl'
        && command.engineOverride !== 'userBrowser';
}

export function createBrowserSidecarCdpControlAdapter(
    input: BrowserSidecarCdpControlAdapterInput,
): BrowserSidecarCdpControlAdapter {
    const boundViews = new Map<string, BoundView>();
    // One final projection per logical view, retained for this Session adapter's lifetime.
    // Rebinding replaces it; it contains no CDP handles, navigation history or capture source.
    const terminalViews = new Map<string, BrowserDaemonViewV1>();
    const lifecycleListeners = new Set<BrowserSidecarViewLifecycleSubscriber>();
    const beforeNavigation = new Set<BeforeNavigation>();
    const eventListeners = new Set<(event: BrowserEventV1) => void>();
    // Track native targets during setup so CDP can update them before they are visible as views.
    const attachingTargets = new Map<string, BoundView | null>();
    let unsubscribeCdp: (() => void) | undefined;
    let eventSequence = 0;
    let disposed = false;
    const viewportOwner = createBrowserViewportOwner({ transport: input.transport,
        resolvePageHandle: view => boundViews.get(browserViewKey(view)) ?? null,
        subscribeViewLifecycle: listener => { lifecycleListeners.add(listener); return () => { lifecycleListeners.delete(listener); }; },
    });

    function publishEvent(event: BrowserEventV1): void {
        for (const listener of [...eventListeners]) { try { listener(event); } catch { /* Observers cannot break control. */ } }
    }

    function releaseCdpListener(): void {
        if (boundViews.size !== 0 || attachingTargets.size !== 0) return;
        unsubscribeCdp?.();
        unsubscribeCdp = undefined;
    }

    function settleDocument(view: BoundView, result: DocumentResult): void {
        const pending = view.pendingDocument;
        if (!pending) return;
        delete view.pendingDocument;
        for (const resolve of pending.readers) resolve(result);
    }

    const awaitInitialDocument: AwaitInitialDocument = async request => {
        const view = boundViews.get(browserViewKey(request));
        if (!view) return 'view_closed';
        if (view.state.navigationGeneration !== request.navigationGeneration) return 'stale_navigation';
        if (request.signal?.aborted) return 'user_canceled';
        if (!view.pendingDocument) return 'committed';
        const result = await waitForDocument(view.pendingDocument, request);
        if (result === 'committed' && view.state.navigationGeneration !== request.navigationGeneration) return 'stale_navigation';
        if (result === 'deadline') return 'timed_out';
        return result === 'beforeunload' || result === 'download' ? 'runtime_unavailable' : result;
    };

    async function waitForDocument({ readers }: PendingDocument, request: BrowserSidecarCdpCommandScope):
        Promise<DocumentWaitResult> {
        let result: DocumentResult = 'runtime_unavailable';
        const outcome = await waitForChangeOrDeadline({
            signal: request.signal,
            remainingMs: request.deadlineMs === undefined ? undefined : request.deadlineMs - Date.now(),
            waitForChange: signal => new Promise<void>(resolve => {
                const onSettled = (settled: DocumentResult) => {
                    result = settled;
                    resolve();
                };
                readers.add(onSettled);
                signal.addEventListener('abort', () => readers.delete(onSettled), { once: true });
            }),
        });
        if (outcome === 'aborted') return 'user_canceled';
        if (outcome === 'deadline') return 'deadline';
        return result;
    }

    function unbindView(view: BoundView, sourceDestroyed = false, unavailable?: BrowserSidecarCdpTransportError): BrowserEventV1 {
        view.detachLifetime?.();
        view.detachOutsideServices?.();
        settleDocument(view, isBrowserSidecarCdpUnavailable(unavailable) ? 'browser_adapter_unavailable' : 'view_closed');
        const event: BrowserEventV1 = { eventId: `cdp:${++eventSequence}`, occurredAt: Date.now(),
            browserSessionId: view.browserSessionId, viewId: view.viewId, navigationGeneration: view.state.navigationGeneration,
            ...(unavailable ? { kind: 'adapterUnavailable', adapterKind: 'chromiumSidecar', reasonCode: unavailable.code }
                : { kind: 'viewClosed' }) };
        boundViews.delete(browserViewKey(view));
        if (!view.captureScoped) terminalViews.set(browserViewKey(view), { browserSessionId: view.browserSessionId, viewId: view.viewId,
            sourceId: browserViewKey(view), target: view.target, platform: view.platform,
            adapterKind: 'chromiumSidecar', events: [event] });
        // Deliver closure while capture's metadata subscription still exists.
        publishEvent(event);
        emitLifecycle({ type: 'unbound', browserSessionId: view.browserSessionId, viewId: view.viewId,
            ...(view.captureScoped ? { captureScoped: true } : {}),
            ...(sourceDestroyed ? { sourceDestroyed: true } : {}) });
        releaseCdpListener();
        return event;
    }

    function dispose(unavailable?: BrowserSidecarCdpTransportError): void {
        if (disposed) return;
        disposed = true;
        viewportOwner.dispose();
        unsubscribeCdp?.();
        unsubscribeCdp = undefined;
        attachingTargets.clear();
        for (const view of [...boundViews.values()]) unbindView(view, false, unavailable);
        eventListeners.clear();
        beforeNavigation.clear();
        lifecycleListeners.clear();
    }
    void input.transport.closed?.then(dispose);

    function stateEvent(view: BoundView): Extract<BrowserEventV1, { kind: 'navigationStateChanged' }> {
        return view.navigationEvent = projectBrowserNavigationEvent({ view, state: view.state,
            observationHeld: input.resolveInputControl?.(view)?.isObservationHeld() === true,
            previous: view.navigationEvent, nextEventId: () => `cdp:${++eventSequence}` });
    }
    function observesPage(view: BoundView): boolean {
        return !disposed && (boundViews.get(browserViewKey(view)) === view || attachingTargets.get(view.targetId) === view);
    }

    function publishState(view: BoundView): void {
        if (boundViews.get(browserViewKey(view)) !== view) return;
        const previous = view.navigationEvent;
        const event = stateEvent(view);
        if (event !== previous) publishEvent(event);
    }
    function openedViewEvent(view: BoundView): BrowserEventV1 {
        const state = stateEvent(view);
        return BrowserEventV1Schema.parse({ kind: 'viewOpened', eventId: `opened:${state.eventId}`, occurredAt: state.occurredAt,
            browserSessionId: view.browserSessionId, viewId: view.viewId, target: view.target, platform: view.platform,
            ...(view.openerViewId ? { openerViewId: view.openerViewId } : {}),
            ...('currentUrl' in state && state.currentUrl ? { currentUrl: state.currentUrl } : {}),
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: {
                adapterKind: 'chromiumSidecar', supportedTargetKinds: [view.target.kind], supportedRenderEngines: ['streamedSurface'],
                navigation: { canNavigate: true, canGoBack: true, canGoForward: true, canReload: true, canStop: true },
                diagnosticsFidelityByFamily: SIDECAR_CDP_DIAGNOSTICS_FIDELITY,
                // Discovery consumers retain these owner facts instead of reconstructing
                // capture support from the streamed presentation target.
                contextKinds: ['browserPageReference', 'browserScreenshot', 'browserAnnotation'],
                inputRouting: 'pmsControlSideband', supportsStreamingDisplay: true, supportsPopups: true,
            } });
    }
    async function refreshHistory(view: BoundView, scope: BrowserSidecarCdpCommandScope = {}): Promise<void> {
        const generation = view.state.navigationGeneration;
        try {
            const history = recordValue(await input.transport.dispatchPageCommand({ ...scope, targetId: view.targetId, ...(view.sessionId ? { sessionId: view.sessionId } : {}), method: 'Page.getNavigationHistory' }));
            if (!observesPage(view) || view.state.navigationGeneration !== generation) return;
            const entries = history?.entries;
            const index = history?.currentIndex;
            if (!Array.isArray(entries) || typeof index !== 'number') return;
            const entry = recordValue(entries[index]);
            const title = BrowserTitleChangedEventV1Schema.shape.title.safeParse(entry?.title);
            view.state = { ...view.state, canGoBack: index > 0, canGoForward: index < entries.length - 1, ...(title.success ? { title: title.data } : {}) };
            publishState(view);
        } catch { /* Preserve the last engine state when the transport is unavailable. */ }
    }
    function updateFrame(view: BoundView, frame: Record<string, unknown>, navigationType: 'bootstrap' | 'Navigation' | 'BackForwardCacheRestore' = 'Navigation'): void {
        const bootstrap = navigationType === 'bootstrap';
        if (!observesPage(view) || frame.parentId) return;
        // A live main-frame commit outranks the earlier bootstrap query's eventual reply.
        if (bootstrap && view.loaderId !== undefined) return;
        const address = readSidecarFrameAddress(frame);
        const url = BrowserHttpUrlV1Schema.safeParse(address);
        const unreachable = readSidecarFrameUnreachableUrl(frame) !== undefined;
        const failedNavigation = view.captureScoped && unreachable;
        if (view.captureScoped && !url.success && !failedNavigation) return;
        // Track the main frame for frameStoppedLoading even if the request never commits.
        // The temporary blank loader cannot prove that the requested page is ready.
        view.frameId = typeof frame.id === 'string' ? frame.id : view.frameId;
        if ((address === '' || address === 'about:blank') && view.loaderId === undefined && !view.openerViewId && view.state.currentUrl) return;
        const loaderId = typeof frame.loaderId === 'string' ? frame.loaderId : undefined;
        // Opening reserves a generation for the requested document, even if it commits after bootstrap.
        const changedDocument = !bootstrap && (view.pendingDocument?.kind !== 'open' || unreachable)
            && loaderId !== undefined && loaderId !== view.loaderId;
        view.loaderId = loaderId ?? view.loaderId;
        view.state = { ...view.state, navigationGeneration: view.state.navigationGeneration + (changedDocument ? 1 : 0),
            ...(url.success ? { currentUrl: url.data } : {}),
            loadingState: failedNavigation ? 'failed'
                : bootstrap ? view.state.loadingState : navigationType === 'BackForwardCacheRestore' ? 'ready' : 'loading' };
        if (changedDocument || view.pendingDocument?.kind === 'open' && loaderId !== undefined) {
            settleDocument(view, unreachable ? 'navigation_failed' : 'committed');
        }
        publishState(view);
        // A restored document is complete without another frameStoppedLoading notification.
        if (navigationType === 'BackForwardCacheRestore' && boundViews.get(browserViewKey(view)) === view) void refreshHistory(view);
    }
    async function refreshReadiness(view: BoundView, scope: BrowserSidecarCdpCommandScope = {}): Promise<void> {
        if (view.loaderId === undefined || view.state.loadingState !== 'loading') return;
        const generation = view.state.navigationGeneration;
        const readiness = recordValue(await input.transport.dispatchPageCommand({ ...scope, targetId: view.targetId,
            ...(view.sessionId ? { sessionId: view.sessionId } : {}), method: 'Runtime.evaluate',
            params: { expression: 'document.readyState', returnByValue: true, awaitPromise: false } }));
        if (observesPage(view) && view.state.navigationGeneration === generation
            && view.state.loadingState === 'loading' && recordValue(readiness?.result)?.value === 'complete') {
            view.state = { ...view.state, loadingState: 'ready' };
            publishState(view);
        }
    }
    async function bootstrapPage(view: BoundView, scope: BrowserSidecarCdpCommandScope = {}): Promise<void> {
        const page = { targetId: view.targetId, ...(view.sessionId ? { sessionId: view.sessionId } : {}) };
        await input.transport.dispatchPageCommand({ ...scope, ...page, method: 'Page.enable' });
        const tree = recordValue(await input.transport.dispatchPageCommand({ ...scope, ...page, method: 'Page.getFrameTree' }));
        const frame = recordValue(recordValue(tree?.frameTree)?.frame);
        if (frame) updateFrame(view, frame, 'bootstrap');
        if (page.sessionId) {
            const worldName = 'HappierBrowserHover';
            const source = buildBrowserHoveredLinkScript(
                `destination => globalThis[${JSON.stringify(BROWSER_HOVERED_LINK_BINDING)}]?.(JSON.stringify(destination))`,
            );
            // Chromium only installs a named binding in future contexts while Runtime is enabled.
            void input.transport.dispatchPageCommand({ ...scope, ...page, method: 'Runtime.enable' })
                .then(() => input.transport.dispatchPageCommand({ ...scope, ...page, method: 'Runtime.addBinding',
                    params: { name: BROWSER_HOVERED_LINK_BINDING, executionContextName: worldName } }))
                .then(() => input.transport.dispatchPageCommand({ ...scope, ...page,
                    method: 'Page.addScriptToEvaluateOnNewDocument', params: { source, worldName, runImmediately: true } }))
                .catch(() => undefined); // A page can still open without pointer metadata.
        }
    }

    async function adoptPopup(opener: BoundView, targetId: string, url: unknown): Promise<void> {
        attachingTargets.set(targetId, null);
        let sessionId: string | undefined;
        let view: BoundView | undefined;
        try {
            const attached = input.transport.attachPage
                ? await input.transport.attachPage(targetId)
                : recordValue(await input.transport.dispatchBrowserCommand({ method: 'Target.attachToTarget', params: { targetId, flatten: true } }));
            if (typeof attached?.sessionId !== 'string' || !attached.sessionId) throw new Error('Missing CDP page session');
            sessionId = attached.sessionId;
            if (disposed || boundViews.get(browserViewKey(opener)) !== opener || !attachingTargets.has(targetId)) return;
            const viewId = randomUUID();
            const currentUrl = BrowserHttpUrlV1Schema.safeParse(url);
            const held = input.resolveInputControl?.(opener)?.isObservationHeld() === true;
            // about:blank has no HTTP target yet: retain the opener's intent until its first commit.
            const target: SidecarViewTarget = opener.target.kind === 'streamedBrowser'
                ? { ...opener.target, targetId: viewId, streamId: browserViewKey({ browserSessionId: opener.browserSessionId, viewId }),
                    daemonView: { browserSessionId: opener.browserSessionId, viewId } }
                : { ...opener.target, targetId: viewId, ...(currentUrl.success && !held ? { url: currentUrl.data } : {}) };
            view = { browserSessionId: opener.browserSessionId, viewId, openerViewId: opener.viewId, target, platform: opener.platform, targetId, sessionId,
                state: { navigationGeneration: 0, ...(currentUrl.success ? { currentUrl: currentUrl.data } : {}),
                    loadingState: 'loading', canGoBack: false, canGoForward: false } };
            if (held) await input.resolveInputControl?.(view)?.beginConfidentialityHold();
            if (disposed || boundViews.get(browserViewKey(opener)) !== opener || !attachingTargets.has(targetId)) return;
            boundViews.set(browserViewKey(view), view);
            terminalViews.delete(browserViewKey(view));
            emitLifecycle({ type: 'bound', browserSessionId: view.browserSessionId, viewId });
            publishEvent(openedViewEvent(view));
            publishState(view);
            await bootstrapPage(view);
            await Promise.all([refreshReadiness(view), refreshHistory(view)]);
        } catch {
            if (view && boundViews.get(browserViewKey(view)) === view) unbindView(view);
            if (!disposed && boundViews.get(browserViewKey(opener)) === opener) publishEvent({ kind: 'adapterUnavailable',
                eventId: `cdp:${++eventSequence}`, occurredAt: Date.now(), browserSessionId: opener.browserSessionId,
                viewId: opener.viewId, adapterKind: 'chromiumSidecar', reasonCode: 'popup_adoption_failed' });
        } finally {
            attachingTargets.delete(targetId);
            releaseCdpListener();
            if (sessionId && (!view || boundViews.get(browserViewKey(view)) !== view)) {
                try { await input.transport.dispatchBrowserCommand({ method: 'Target.detachFromTarget', params: { sessionId } }); }
                catch { /* Connection teardown also releases Chromium attachments. */ }
            }
        }
    }

    function handleCdpEvent(notification: BrowserSidecarCdpEventNotification): void {
        if (disposed) return;
        const params = notification.params ?? {};
        if (notification.method.startsWith('Network.')) {
            if (notification.method !== 'Network.responseReceived' || params.type !== 'Document') return;
            const response = recordValue(params.response);
            if (response?.status !== 204 && response?.status !== 205) return;
        }
        const target = recordValue(params.targetInfo);
        if (notification.method === 'Target.targetCreated') {
            if (target?.type !== 'page' || typeof target.targetId !== 'string' || typeof target.openerId !== 'string'
                || attachingTargets.has(target.targetId)) return;
            let opener: BoundView | undefined;
            for (const candidate of boundViews.values()) {
                if (candidate.targetId === target.targetId) return;
                if (candidate.targetId === target.openerId) opener = candidate;
            }
            if (opener) void adoptPopup(opener, target.targetId, target.url);
            return;
        }
        if (notification.method === 'Target.targetDestroyed') attachingTargets.delete(String(params.targetId));
        const matchesTarget = (candidate: BoundView) => notification.method === 'Browser.downloadWillBegin'
            ? candidate.frameId !== undefined && candidate.frameId === params.frameId
            : notification.method === 'Target.targetInfoChanged'
            ? candidate.targetId === target?.targetId : notification.method === 'Target.targetDestroyed'
                ? candidate.targetId === params.targetId : candidate.sessionId !== undefined && candidate.sessionId === notification.sessionId;
        let view = [...boundViews.values()].find(matchesTarget);
        if (!view && notification.method !== 'Target.targetDestroyed') {
            for (const candidate of attachingTargets.values()) {
                if (candidate && matchesTarget(candidate)) {
                    view = candidate;
                    break;
                }
            }
        }
        if (!view) return;
        const bound = boundViews.get(browserViewKey(view)) === view;
        if (notification.method === 'Target.targetDestroyed') {
            unbindView(view, true);
        } else if (notification.method === 'Page.javascriptDialogOpening' && params.type === 'beforeunload') {
            settleDocument(view, 'beforeunload');
        } else if ((notification.method === 'Browser.downloadWillBegin' || notification.method === 'Page.downloadWillBegin')
            && params.frameId === view.frameId) {
            settleDocument(view, 'download');
        } else if (notification.method === 'Page.frameStartedNavigating' && params.frameId === view.frameId) {
            const pending = view.pendingDocument;
            if ((pending?.kind === 'reload' || pending?.kind === 'history') && typeof params.loaderId === 'string') {
                pending.startedLoaderId = params.loaderId;
            }
        } else if (notification.method === 'Network.responseReceived' && params.frameId === view.frameId
            && view.pendingDocument?.kind === 'history' && view.pendingDocument.startedLoaderId !== undefined
            && view.pendingDocument.startedLoaderId === params.loaderId) {
            settleDocument(view, 'runtime_unavailable');
        } else if (notification.method === 'Page.frameNavigated') {
            const frame = recordValue(params.frame);
            if (frame) updateFrame(view, frame, params.type === 'BackForwardCacheRestore' ? params.type : 'Navigation');
        } else if (notification.method === 'Page.navigatedWithinDocument' && params.frameId === view.frameId) {
            const url = BrowserHttpUrlV1Schema.safeParse(params.url);
            view.state = { ...view.state, navigationGeneration: view.state.navigationGeneration + 1, ...(url.success ? { currentUrl: url.data } : {}) };
            if (view.pendingDocument?.kind === 'navigate' || view.pendingDocument?.kind === 'history') settleDocument(view, 'committed');
            publishState(view);
            if (bound) {
                void refreshHistory(view);
                // History API changes can occur before the document finishes loading.
                void refreshReadiness(view).catch(() => { /* Keep the last engine state if CDP is unavailable. */ });
            }
        } else if ((notification.method === 'Page.loadEventFired' && view.loaderId !== undefined)
            || ((notification.method === 'Page.frameStartedLoading' || notification.method === 'Page.frameStoppedLoading') && params.frameId === view.frameId)) {
            if (!view.frameId || (view.captureScoped && view.state.loadingState === 'failed')) return;
            view.state = { ...view.state, loadingState: notification.method === 'Page.frameStartedLoading' ? 'loading' : 'ready' }; publishState(view);
            if (notification.method === 'Page.frameStoppedLoading'
                && (view.pendingDocument?.kind === 'open' || view.pendingDocument?.kind === 'reload' && view.pendingDocument.startedLoaderId !== undefined)) {
                // A history restore can stop loading before Chromium reports its commit.
                settleDocument(view, 'runtime_unavailable');
            }
            if (bound && notification.method !== 'Page.frameStartedLoading') void refreshHistory(view);
        } else if (notification.method === 'Target.targetInfoChanged') {
            const title = BrowserTitleChangedEventV1Schema.shape.title.safeParse(target?.title);
            view.state = { ...view.state, ...(title.success ? { title: title.data } : {}) };
            publishState(view);
        }
    }

    function listenToCdp(): void {
        unsubscribeCdp ??= input.transport.subscribeCdpEvents?.(handleCdpEvent);
    }
    function dispatchState(command: Readonly<{ commandId: string; browserSessionId: string; viewId: string }>): BrowserCommandDispatchResultV1 {
        const view = 'viewId' in command ? boundViews.get(browserViewKey(command)) : undefined;
        return { ...dispatched(command), events: view ? [stateEvent(view)] : [] };
    }

    function emitLifecycle(event: BrowserSidecarViewLifecycleEvent): void {
        for (const listener of [...lifecycleListeners]) {
            try {
                listener(event);
            } catch {
                // A diagnostics subscriber must never be able to break browser control dispatch.
            }
        }
    }

    function readBoundView(command: Extract<BrowserCommandV1, { browserSessionId: string; viewId: string }>): BoundView | null {
        if (!isOwnedSession(command, input.browserSessionId)) return null;
        return boundViews.get(browserViewKey(command)) ?? null;
    }

    async function dispatchPage(
        command: Extract<BrowserCommandV1, { browserSessionId: string; viewId: string }>,
        method: string,
        params?: Record<string, unknown>,
        scope: BrowserSidecarCdpCommandScope = {},
    ): Promise<BrowserCommandDispatchResultV1> {
        const boundView = readBoundView(command);
        if (!boundView) {
            return failed(command, 'view_not_found', 'Browser sidecar does not own this view.');
        }

        const navigationGeneration = boundView.state.navigationGeneration;
        let issued = false;
        let stopLoading: Promise<boolean> | undefined;
        const interruptNavigation = () => {
            // Page.navigate can await response headers indefinitely. Interrupt the engine
            // before draining that acknowledgement so human Stop/Reload/Back can proceed.
            stopLoading = input.transport.dispatchPageCommand({
                ...(scope.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
                targetId: boundView.targetId,
                ...(boundView.sessionId ? { sessionId: boundView.sessionId } : {}),
                method: 'Page.stopLoading',
            }).then(() => true, () => false);
        };
        const navigation = method === 'Page.navigate' ? 'navigate'
            : method === 'Page.reload' ? 'reload'
                : method === 'Page.navigateToHistoryEntry' ? 'history' : undefined;
        const reportNavigationFailure = scope.workflowAction && navigation === 'navigate';
        let pending: PendingDocument | undefined;
        try {
            scope.signal?.throwIfAborted();
            if (navigation && input.transport.subscribeCdpEvents) {
                settleDocument(boundView, 'stale_navigation');
                pending = { kind: navigation, readers: new Set() };
                boundView.pendingDocument = pending;
            }
            if (navigation) scope.signal?.addEventListener('abort', interruptNavigation, { once: true });
            const document = pending && waitForDocument(pending, scope);
            issued = true;
            const acknowledgement = input.transport.dispatchPageCommand({
                // Once issued, abort must not discard the CDP acknowledgement before drain.
                ...(scope.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
                targetId: boundView.targetId,
                ...(boundView.sessionId ? { sessionId: boundView.sessionId } : {}),
                method,
                ...(params ? { params } : {}),
            }).then(reply => ({ reply }));
            // A beforeunload dialog can suspend the acknowledgement. Closure or a known
            // non-commit can also finish the wait before Chromium replies to the command.
            const outcome = await (document ? Promise.race([acknowledgement, document.then(async result =>
                result === 'committed' || result === 'user_canceled' ? acknowledgement : { result })]) : acknowledgement);
            if (stopLoading && !(await stopLoading)) return cdpFailure(command, 'unknown');
            if (method === 'Page.navigate' && 'reply' in outcome) {
                const response = recordValue(outcome.reply);
                if (typeof response?.errorText === 'string' || response?.isDownload === true) {
                    return failed(command, 'navigation_failed', 'Chromium could not load the requested website.', false, 'known',
                        reportNavigationFailure ? readBrowserSidecarNavigationFailure(response) : undefined);
                }
            }
            if (document) {
                const result = 'result' in outcome ? outcome.result : await document;
                if (result === 'browser_adapter_unavailable') return browserUnavailable(command);
                if (result === 'user_canceled') return browserRequestAborted(command, 'known');
                if (result === 'view_closed') return failed(command, 'view_not_found', 'Browser sidecar does not own this view.', false, 'known');
                // Chromium's reply settles the command itself. A page that never arrives, because the person
                // pressed the next button or the time ran out, must not hold back later commands.
                if (result === 'navigation_failed') {
                    return failed(command, 'navigation_failed', 'Chromium could not load the requested website.', false, 'known');
                }
                if (result !== 'committed') return cdpFailure(command, 'reply' in outcome
                    || result === 'runtime_unavailable' || result === 'stale_navigation' || result === 'download' ? 'known' : 'unknown',
                    undefined, reportNavigationFailure && result === 'deadline' ? { kind: 'timeout' }
                        : reportNavigationFailure && result === 'download' ? { kind: 'download' } : undefined);
                if (method === 'Page.navigate' && boundView.captureScoped && scope.signal) {
                    return await waitForCapturePage(command, boundView, scope.signal, { previousGeneration: navigationGeneration });
                }
            }
            // Page.stopLoading acknowledges that navigations and resource fetches stopped.
            // Publish that engine fact before the response can trail its terminal CDP event.
            if (command.kind === 'stop' && readBoundView(command) === boundView
                && boundView.state.navigationGeneration === navigationGeneration) {
                settleDocument(boundView, 'runtime_unavailable');
                boundView.state = { ...boundView.state, loadingState: 'ready' };
                publishState(boundView);
            }
            return dispatchState(command);
        } catch (error) {
            return cdpFailure(command, !issued || isBrowserSidecarCdpCommandNotDispatched(error) ? 'known' : 'unknown', error,
                reportNavigationFailure ? navigationTimeout(error) : undefined);
        } finally {
            if (pending && boundView.pendingDocument === pending) settleDocument(boundView, 'runtime_unavailable');
            if (navigation) scope.signal?.removeEventListener('abort', interruptNavigation);
            // Even a failed navigation must retain admission until its cancellation settles.
            await stopLoading;
        }
    }

    async function dispatchHistoryNavigation(
        command: Extract<BrowserCommandV1, { kind: 'goBack' | 'goForward' }>,
        offset: -1 | 1,
        scope: BrowserSidecarCdpCommandScope = {},
    ): Promise<BrowserCommandDispatchResultV1> {
        const boundView = readBoundView(command);
        if (!boundView) {
            return failed(command, 'view_not_found', 'Browser sidecar does not own this view.');
        }

        try {
            scope.signal?.throwIfAborted();
            if (input.transport.subscribeCdpEvents) {
                // A history restore can stop loading before commit. Listen for a matching
                // no-content document response, and let Chromium finish any renderer swap
                // before the browser-side history lookup.
                await input.transport.dispatchPageCommand({ ...scope, targetId: boundView.targetId,
                    ...(boundView.sessionId ? { sessionId: boundView.sessionId } : {}), method: 'Network.enable' });
            }
            const history = await input.transport.dispatchPageCommand({
                ...(scope.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
                targetId: boundView.targetId,
                ...(boundView.sessionId ? { sessionId: boundView.sessionId } : {}),
                method: 'Page.getNavigationHistory',
            });
            const entryId = readHistoryEntryId(history, offset);
            if (entryId === null) {
                return failed(command, 'unsupported_command', 'Browser sidecar history entry is unavailable.');
            }
            return await dispatchPage(command, 'Page.navigateToHistoryEntry', { entryId }, scope);
        } catch (error) {
            return cdpFailure(command, 'known', error);
        }
    }

    async function dispatchBrowserTargetCommand(
        command: Extract<BrowserCommandV1, { browserSessionId: string; viewId: string }>,
        method: 'Target.activateTarget' | 'Target.closeTarget',
        scope: BrowserSidecarCdpCommandScope = {},
    ): Promise<BrowserCommandDispatchResultV1> {
        const boundView = readBoundView(command);
        if (!boundView) {
            return failed(command, 'view_not_found', 'Browser sidecar does not own this view.');
        }

        let issued = false;
        try {
            scope.signal?.throwIfAborted();
            issued = true;
            const response = await input.transport.dispatchBrowserCommand({
                ...scope,
                method,
                params: { targetId: boundView.targetId },
            });
            if (command.kind === 'closeView') {
                if (recordValue(response)?.success !== true) return cdpFailure(command);
                const current = boundViews.get(browserViewKey(command));
                // Chromium may publish targetDestroyed before acknowledging closeTarget.
                if (!current) return dispatched(command);
                if (current !== boundView) return cdpFailure(command);
                const event = unbindView(boundView, true);
                return { ...dispatched(command), events: [event] };
            }
            return dispatchState(command);
        } catch (error) {
            return cdpFailure(command, !issued || isBrowserSidecarCdpCommandNotDispatched(error) ? 'known' : 'unknown', error);
        }
    }

    function openObservationFailure(
        command: Readonly<{ commandId: string; browserSessionId: string; viewId: string }>,
        completion: 'known' | 'unknown',
    ): BrowserCommandDispatchResultV1 | undefined {
        const failure = input.resolveInputControl?.(command)?.getObservationFailure('agent');
        if (!failure) return undefined;
        return failure === 'observation_held'
            ? failed(command, 'permission_denied', 'This Browser page is confidential. Close it before replacing it with another page.', false, completion)
            : cdpFailure(command, completion);
    }

    async function closeUnboundPage(targetId: string): Promise<void> {
        try {
            await input.transport.dispatchBrowserCommand({ method: 'Target.closeTarget', params: { targetId } });
        } catch {
            // A lost transport cannot acknowledge cleanup. Keep the original open result.
        }
    }

    function waitForCapturePage(
        command: Readonly<{ commandId: string }>,
        view: BoundView,
        lifetime: AbortSignal,
        capture: Readonly<{ opened: BrowserEventV1 } | { previousGeneration: number }>,
    ): Promise<BrowserCommandDispatchResultV1> {
        const key = browserViewKey(view);
        return new Promise(resolve => {
            const finish = (result: BrowserCommandDispatchResultV1) => {
                eventListeners.delete(onEvent);
                lifecycleListeners.delete(onBinding);
                lifetime.removeEventListener('abort', onAbort);
                resolve(result);
            };
            const onAbort = () => finish(failed(command, 'adapter_unavailable', 'Browser capture was cancelled.',
                false, 'opened' in capture ? 'known' : 'unknown'));
            const onClosed = () => finish(failed(command, 'view_not_found',
                'The Browser page closed or was replaced before it loaded.', false, 'known'));
            const onBinding = (event: BrowserSidecarViewLifecycleEvent) => {
                if (event.viewId === view.viewId && boundViews.get(key) !== view) onClosed();
            };
            const onEvent = (event: BrowserEventV1) => {
                if (!('viewId' in event) || event.viewId !== view.viewId) return;
                if (event.kind === 'adapterUnavailable' && boundViews.get(key) !== view) {
                    finish(failed(command, 'adapter_unavailable', `Browser disconnected before the page loaded (${event.reasonCode}).`, true, 'known'));
                } else if (event.kind === 'navigationStateChanged') {
                    if ('previousGeneration' in capture && (event.navigationGeneration ?? 0) <= capture.previousGeneration) return;
                    if (event.loadingState === 'failed') {
                        finish(failed(command, 'adapter_unavailable', 'Chromium could not load the requested website.', true, 'known'));
                    } else if (event.loadingState === 'ready') {
                        finish({ ...dispatched(command), events: 'opened' in capture ? [capture.opened, event] : [event] });
                    }
                }
            };
            if (lifetime.aborted) {
                onAbort();
            } else {
                eventListeners.add(onEvent);
                lifecycleListeners.add(onBinding);
                lifetime.addEventListener('abort', onAbort, { once: true });
                if (boundViews.get(key) === view) onEvent(stateEvent(view));
                else onClosed();
            }
        });
    }

    async function openView(
        command: Readonly<{ commandId: string; browserSessionId: string; viewId: string; target: SidecarViewTarget;
            platform: BrowserPlatformV1; focus?: boolean; retireOnAbort?: true;
            emulation?: Extract<BrowserCommandV1, { kind: 'openView' }>['emulation'] }>,
        url: string,
        scope: BrowserSidecarCdpCommandScope = {},
    ): Promise<BrowserCommandDispatchResultV1> {
        if (disposed) return browserUnavailable(command, 'known');
        const lifetime = command.retireOnAbort ? scope.signal : undefined;
        if (command.retireOnAbort && !lifetime) {
            return failed(command, 'unsupported_command', 'A capture view requires a cancellable Browser operation.');
        }
        if (lifetime && !input.transport.subscribeCdpEvents) {
            return failed(command, 'adapter_unavailable', 'Browser capture requires navigation events.', false, 'known');
        }
        if (command.browserSessionId !== input.browserSessionId) {
            return failed(command, 'unsupported_command', 'Browser sidecar does not own this browser session.');
        }
        const currentUrl = BrowserHttpUrlV1Schema.safeParse(url);
        const observationFailure = openObservationFailure(command, 'known');
        if (observationFailure) return observationFailure;
        const key = browserViewKey(command);
        const previous = boundViews.get(key);
        let targetToClose: string | undefined;
        let detachOutsideServices: (() => void) | undefined;
        const observeOrigin = scope.observeOutsideServiceOrigin;
        const appOrigin = observeOrigin ? URL.parse(url)?.origin : undefined;
        const emulation = command.emulation;
        let commitEmulation: Awaited<ReturnType<BrowserViewportOwner['prepareOpenEmulation']>> | undefined;
        try {
            const page = await input.transport.openPage({
                ...scope,
                url,
                focus: command.focus ?? true,
                ...(emulation || (!lifetime && (beforeNavigation.size || observeOrigin)) ? { beforeNavigate: async (handle, navigationScope) => {
                    if (emulation) commitEmulation = await viewportOwner.prepareOpenEmulation(handle, emulation, navigationScope);
                    if (lifetime) return;
                    if (observeOrigin && handle.sessionId) {
                        detachOutsideServices = input.transport.subscribeCdpEvents?.(event => {
                            if (event.sessionId !== handle.sessionId || event.method !== 'Network.requestWillBeSent'
                                || input.resolveInputControl?.(command)?.isObservationHeld()) return;
                            const origin = readBrowserOutsideServiceOrigin(recordValue(event.params?.request)?.url);
                            if (origin && origin !== appOrigin && origin !== readBrowserOutsideServiceOrigin(event.params?.documentURL)) {
                                observeOrigin(origin);
                            }
                        });
                        if (detachOutsideServices) {
                            try {
                                await input.transport.dispatchPageCommand({ ...navigationScope, ...handle, method: 'Network.enable' });
                            } catch {
                                detachOutsideServices();
                                detachOutsideServices = undefined;
                            }
                        }
                    }
                    await Promise.all([...beforeNavigation].map(listener => listener(command, handle, navigationScope)));
                } } : {}),
            });
            if (page.targetId !== previous?.targetId) targetToClose = page.targetId;
            if (scope.signal?.aborted) return browserRequestAborted(command);
            if (disposed) return browserUnavailable(command);
            if (boundViews.get(key) !== previous) return cdpFailure(command);
            if (page.navigationFailure) {
                return failed(command, 'navigation_failed', 'Chromium could not load the requested website.', false, 'known',
                    page.navigationFailure);
            }
            const openedView: BoundView = {
                browserSessionId: command.browserSessionId,
                viewId: command.viewId,
                target: command.target,
                platform: command.platform,
                state: { navigationGeneration: 0, ...(currentUrl.success ? { currentUrl: currentUrl.data } : {}),
                    loadingState: page.initialNavigationAborted && !lifetime ? 'ready' : 'loading',
                    canGoBack: false, canGoForward: false },
                targetId: page.targetId,
                ...(page.sessionId ? { sessionId: page.sessionId } : {}),
                ...(lifetime ? { captureScoped: true } : {}),
                ...(currentUrl.success && !lifetime && !page.initialNavigationAborted && input.transport.subscribeCdpEvents
                    ? { pendingDocument: { kind: 'open', readers: new Set() } } : {}),
            };
            attachingTargets.set(page.targetId, openedView);
            try {
                listenToCdp();
                if (input.transport.subscribeCdpEvents) {
                    await input.transport.dispatchBrowserCommand({ ...scope, method: 'Target.setDiscoverTargets', params: { discover: true } });
                    await bootstrapPage(openedView, scope);
                }
                if (scope.signal?.aborted) return browserRequestAborted(command);
                if (disposed || !attachingTargets.has(page.targetId)) return browserUnavailable(command);
                if (boundViews.get(key) !== previous) return cdpFailure(command);
            } finally {
                // A target destroyed during setup no longer needs a close command.
                if (!attachingTargets.delete(page.targetId) && !disposed) targetToClose = undefined;
            }
            const lateFailure = openObservationFailure(command, 'unknown');
            if (lateFailure) return lateFailure;

            // Readers keep the original binding until setup succeeds. Base the new
            // page's ordering on the original's latest published generation.
            if (previous) openedView.state = { ...openedView.state,
                navigationGeneration: previous.state.navigationGeneration + 1 + openedView.state.navigationGeneration };
            previous?.detachLifetime?.();
            previous?.detachOutsideServices?.();
            openedView.detachOutsideServices = detachOutsideServices;
            detachOutsideServices = undefined;
            if (previous) settleDocument(previous, 'stale_navigation');
            boundViews.set(key, openedView);
            terminalViews.delete(key);
            targetToClose = previous?.targetId !== page.targetId ? previous?.targetId : undefined;
            if (lifetime) {
                const retire = () => {
                    if (boundViews.get(key) !== openedView) return;
                    void dispatchBrowserTargetCommand({ kind: 'closeView', commandId: command.commandId,
                        browserSessionId: command.browserSessionId, viewId: command.viewId }, 'Target.closeTarget');
                };
                openedView.detachLifetime = () => lifetime.removeEventListener('abort', retire);
                lifetime.addEventListener('abort', retire, { once: true });
            }
            emitLifecycle({ type: 'bound', browserSessionId: command.browserSessionId, viewId: command.viewId });
            commitEmulation?.(openedView);
            const opened = openedViewEvent(openedView);
            publishEvent(opened);
            publishEvent(stateEvent(openedView));
            const captureResult = lifetime && waitForCapturePage(command, openedView, lifetime, { opened });
            if (targetToClose) {
                const replacedTarget = targetToClose;
                targetToClose = undefined;
                const cleanup = closeUnboundPage(replacedTarget);
                if (!captureResult) await cleanup;
            }
            // A loading dialog can block the renderer until the person answers it through the bound view.
            const probes = input.transport.subscribeCdpEvents && boundViews.get(key) === openedView && !scope.signal?.aborted
                ? Promise.all([
                    refreshReadiness(openedView, scope).catch(() => { /* Keep the committed page and its last known readiness. */ }),
                    refreshHistory(openedView, scope),
                ]) : undefined;
            // Captures also settle when the binding ends, even if a probe is still in flight.
            if (captureResult) return await captureResult;
            if (probes) await probes;
            if (disposed) return browserUnavailable(command);
            if (boundViews.get(key) !== openedView) return cdpFailure(command);
            return { ...dispatched(command), events: [opened, stateEvent(openedView)] };
        } catch (error) {
            return cdpFailure(command, 'unknown', error, scope.workflowAction ? navigationTimeout(error) : undefined);
        } finally {
            detachOutsideServices?.();
            releaseCdpListener();
            if (targetToClose) await closeUnboundPage(targetToClose);
        }
    }

    return {
        adapterKind: 'chromiumSidecar',
        extensions: {
            async openView(command, scope = {}) {
                const path = command.extension[command.kind];
                if (!path) return failed(command, 'unsupported_command', 'The installed extension does not declare this page.');
                // Acquisition owns manifest path validation. Only its installed record reaches this private surface.
                const target: SidecarViewTarget = { kind: 'streamedBrowser', targetId: command.viewId,
                    streamId: browserViewKey(command), daemonView: { browserSessionId: command.browserSessionId, viewId: command.viewId } };
                // Chromium's active content tab remains the popup's tabs.query target.
                // The streamed view can still be selected in Happier independently.
                return openView({ ...command, target, platform: command.platform ?? 'web',
                    focus: command.focus ?? command.kind !== 'actionPopup' },
                    `chrome-extension://${command.extension.id}/${path}`, scope);
            },
        },
        viewportOwner,
        awaitInitialDocument,
        dispose,
        subscribeBeforeNavigation(listener) {
            beforeNavigation.add(listener);
            return () => { beforeNavigation.delete(listener); };
        },
        subscribeViewLifecycle(listener) {
            lifecycleListeners.add(listener);
            return () => {
                lifecycleListeners.delete(listener);
            };
        },
        subscribeBrowserEvents(listener) { eventListeners.add(listener); return () => { eventListeners.delete(listener); }; },
        async releaseView(identity) {
            if (identity.browserSessionId !== input.browserSessionId) return;
            const key = browserViewKey(identity);
            terminalViews.delete(key);
            const view = boundViews.get(key);
            if (!view) return;
            view.detachLifetime?.();
            view.detachOutsideServices?.();
            settleDocument(view, 'view_closed');
            boundViews.delete(key);
            emitLifecycle({ type: 'unbound', browserSessionId: view.browserSessionId, viewId: view.viewId, transferred: true });
            releaseCdpListener();
            await closeUnboundPage(view.targetId);
        },
        listTerminalViews(browserSessionId) {
            return browserSessionId === input.browserSessionId ? [...terminalViews.values()] : [];
        },
        isCaptureView(view) {
            return boundViews.get(browserViewKey(view))?.captureScoped === true;
        },
        listViews(browserSessionId) {
            if (disposed || browserSessionId !== input.browserSessionId) return [];
            return [...boundViews.values()].map(view => ({ browserSessionId: view.browserSessionId, viewId: view.viewId,
                sourceId: browserViewKey(view), target: view.target, platform: view.platform,
                adapterKind: 'chromiumSidecar' as const,
                events: [openedViewEvent(view), stateEvent(view)] }));
        },
        getNavigationEvent(view) {
            const bound = boundViews.get(browserViewKey(view));
            return bound ? stateEvent(bound) : null;
        },
        getNavigationState(view) { return boundViews.get(browserViewKey(view))?.state ?? null; },
        getDocumentLoaderId(view) { return boundViews.get(browserViewKey(view))?.loaderId; },
        resolvePageHandle(view) {
            if (view.browserSessionId !== input.browserSessionId) return null;
            const bound = boundViews.get(browserViewKey(view));
            if (!bound) return null;
            return {
                targetId: bound.targetId,
                ...(bound.sessionId ? { sessionId: bound.sessionId } : {}),
            };
        },
        ownsView(ownerInput) {
            return ownerInput.browserSessionId === input.browserSessionId && boundViews.has(browserViewKey(ownerInput));
        },
        supportsOpenView(command) {
            return !disposed && supportsOpenViewCommand(command, input.browserSessionId);
        },
        async dispatchCommand(command, scope = {}) {
            if (disposed) return browserUnavailable(command, 'known');
            switch (command.kind) {
                case 'openView': {
                    if (command.target.kind !== 'externalUrl') {
                        return failed(command, 'unsupported_command', 'Browser sidecar supports only external URL views.');
                    }
                    return openView({ ...command, target: command.target }, command.target.url, scope);
                }
                case 'closeView':
                    return dispatchBrowserTargetCommand(command, 'Target.closeTarget', scope);
                case 'focusView':
                    return dispatchBrowserTargetCommand(command, 'Target.activateTarget', scope);
                case 'navigate':
                    return dispatchPage(command, 'Page.navigate', { url: command.url }, scope);
                case 'goBack':
                    return dispatchHistoryNavigation(command, -1, scope);
                case 'goForward':
                    return dispatchHistoryNavigation(command, 1, scope);
                case 'reload':
                    return dispatchPage(command, 'Page.reload', undefined, scope);
                case 'stop':
                    return dispatchPage(command, 'Page.stopLoading', undefined, scope);
                case 'setTarget': {
                    if (command.target.kind !== 'externalUrl') {
                        return failed(command, 'unsupported_command', 'Browser sidecar supports only external URL targets.');
                    }
                    const view = readBoundView(command);
                    if (!view) return failed(command, 'view_not_found', 'Browser sidecar does not own this view.');
                    const result = await dispatchPage(command, 'Page.navigate', { url: command.target.url }, scope);
                    if (result.status !== 'dispatched') return result;
                    view.target = command.target;
                    const event = BrowserEventV1Schema.parse({ kind: 'targetChanged', eventId: `cdp:${++eventSequence}`,
                        occurredAt: Date.now(), browserSessionId: view.browserSessionId, viewId: view.viewId,
                        navigationGeneration: view.state.navigationGeneration, target: view.target });
                    publishEvent(event);
                    return { ...result, events: [...result.events, event] };
                }
                case 'setViewport':
                    try {
                        await viewportOwner.setEmulation(command, command.emulation, scope);
                        return { v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
                    } catch (error) {
                        return cdpFailure(command, isBrowserSidecarCdpCommandNotDispatched(error) ? 'known' : 'unknown', error);
                    }
                case 'takeControl':
                case 'handBack':
                    return failed(command, 'unsupported_command', 'Controller commands belong to the automation owner.');
            }
        },
    };
}
