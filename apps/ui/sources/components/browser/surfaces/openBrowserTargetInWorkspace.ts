import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { BrowserRequestRulesSetOutputV1Schema, type BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { randomUUID } from '@/platform/randomUUID';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { rememberOpenedBrowserTarget } from '@/sync/domains/state/browserRecentsUiState';
import type {
    BrowserPlatformV1} from '@happier-dev/protocol/browser/view/v1';
import type {
    BrowserProfileV1} from '@happier-dev/protocol/browser/profile/v1';
import type {
    BrowserViewTargetV1} from '@happier-dev/protocol/browser/target/v1';
import type {
    FeatureDecision} from '@happier-dev/protocol/features/decision';
import type {
    LocalServiceLaunchTargetV1} from '@happier-dev/protocol/local/services/launcher/v1';
import type {
    ActionExecuteResult} from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
    ActionExecutorContext} from '@happier-dev/protocol/actions/executor/types';
import type {
    ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { bindBrowserSurfaceSessionIdToAccountV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import { BrowserCommandDispatchResultV1AnswerSchema, BrowserWorkspaceOpenResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { browserViewDispatchFailure, browserViewUnavailable, settleBrowserViewOpen } from './settleBrowserViewOpen';
import { ActionExecuteFailureSchema, type ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createBrowserRuntimeActionExecutor, type BrowserRuntimeWorkspaceOpeningAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import {
    claimBrowserRuntimeWorkspaceOpenPresentation,
    readRegisteredBrowserRuntimeControlAdapter,
    readRegisteredBrowserRuntimeAutomationAdapter,
    type BrowserWorkspaceOpenerRegion,
    type BrowserWorkspaceOpenedView,
} from '@/sync/domains/browser/actions/runtimeControlRegistry';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { BrowserLaunchpadOpenTargetOptions } from '@/components/browser/launchpad/BrowserLaunchpad';
import type { DetailsTab } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import type { DesktopWebViewNativeAvailability } from '@/sync/domains/browser/adapters/desktopWebView';
import {
    openBrowserExternalTabSelection,
    selectBrowserTargetAdapter,
    type BrowserOpenEngineOverride,
} from '@/sync/domains/browser/adapters/selection';
import { evaluateBrowserTargetPolicy } from '@/sync/domains/browser/policy/evaluate';
import { resolveLocalBrowserProfile } from '@/sync/domains/browser/profiles/localBrowserProfile';
import {
    createBrowserViewState,
    openBrowserTarget,
    resolveBrowserViewIdForTarget,
    resolveBrowserDaemonStreamTarget,
} from '@/sync/domains/browser/store';
import { isDaemonAuthoritativeBrowserView } from '@/sync/domains/browser/control/commands';
import { captureBrowserPagePictureViaMachineRpc, listBrowserDaemonViewsViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import type { BrowserViewState } from '@/sync/domains/browser/types';
import { resolveLocalServiceBrowserTarget, type LocalServiceBrowserOpenTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import type { BrowserAddressFacts } from '@/sync/domains/browser/actions/address';

import {
    createBrowserViewDetailsTab,
    resolveBrowserTargetSurfaceSessionId,
} from './browserSurfaceDetailsTabModel';

/**
 * Where an "open target as a browser view" originates. Desktop scopes own a side-by-side
 * details workspace (a real tab); the mobile full-screen surface is a single host. The scope
 * also selects the surface-session-id namespace so the seeded content record and the tab the
 * host later mounts agree on identity.
 */
export type OpenBrowserTargetScope = 'sessionDetails' | 'workspaceDetails' | 'sessionMobile';

type OpenDetailsTab = (
    tab: DetailsTab,
    options?: Readonly<{ intent?: 'default' | 'pinned' | 'preview'; origin?: BrowserWorkspaceOpenerRegion }>,
) => void;

/**
 * Pure inputs shared by the tab builder and the content-record seed so the two cannot diverge.
 * The same shape feeds {@link resolveBrowserViewTargetOpen} (pure) and the side-effecting
 * {@link createOpenBrowserTargetInWorkspace}.
 */
export type ResolveBrowserViewTargetOpenInput = Readonly<{
    scope: OpenBrowserTargetScope;
    /** The person opening it: a Browser outside any Session is theirs alone. */
    accountId?: string;
    platform: BrowserPlatformV1;
    browserFeatureDecision?: FeatureDecision | null;
    browserProfile?: BrowserProfileV1 | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
}> & BrowserAddressFacts;

export type CreateOpenBrowserTargetInWorkspaceDeps = ResolveBrowserViewTargetOpenInput & Readonly<{
    scopeId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    /** Originating workspace cancellation, including an approval wait. */
    readonly signal?: AbortSignal;
    /** Latest owning workspace facts, read only after Action admission. */
    readOpenFacts?: () => ResolveBrowserViewTargetOpenInput;
    isCurrent?: () => boolean;
    actionExecute?: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
    openDetailsTab: OpenDetailsTab;
    /** Session-addressed Agent opens present the existing Browser destination. */
    openSessionBrowserTab?: OpenDetailsTab;
    sessionAddress?: BrowserRuntimeWorkspaceOpeningAdapter['sessionAddress'];
    /** The pane column this caller sits in, read at open time; lent to the scope's opener. */
    readOpenerRegion?: () => BrowserWorkspaceOpenerRegion | null;
}>;

/**
 * The deterministic open INPUTS for a target: the `browser-view` tab (carrying ONLY `target` +
 * identity) plus the resolved current-url seam. This is what the side-effecting opener needs — it
 * does NOT carry a materialized `BrowserViewState` (DV-OPEN-SEAM: the live record is derived ONCE,
 * at the renderer's `createInitialBrowserState`, from the resource's `target` via the same
 * `openBrowserTarget` resolver — never stashed as a mutable blob on the resource).
 */
export type ResolvedBrowserViewTargetOpenTab = Readonly<{
    tab: DetailsTab;
    browserSessionId: string;
    viewId: string;
    currentUrl?: string;
    currentUrlExpiresAt?: number;
}>;

export type ResolvedBrowserViewTargetOpen = ResolvedBrowserViewTargetOpenTab & Readonly<{
    /**
     * The live browser content/view record the SAME resolver derives from the deterministic inputs.
     * Returned here only as the byte-for-byte proof that the renderer can materialize the record on
     * mount (the mount-and-render closure). The opener never persists it; a denied external-URL
     * policy yields a state WITHOUT a `viewsById[viewId]` entry (fail-closed: a tab, but no
     * navigation).
     */
    seededState: BrowserViewState;
}>;

export type BrowserViewTargetReplacementInput = Readonly<{
    target: BrowserViewTargetV1;
    machineId?: string;
    browserSessionId: string;
    viewId: string;
    currentUrl?: string | null;
    engineOverride?: BrowserOpenEngineOverride;
}>;

/**
 * Matches the launchpad `onOpenTarget` seam so renderers pass it straight through. The optional
 * per-open `options` are presentation hints. The admitted opener re-resolves current owning
 * workspace policy and URL facts so UI and Agent callers cannot override navigation authority.
 */
export type OpenBrowserViewTarget = (
    target: BrowserViewTargetV1,
    options?: BrowserLaunchpadOpenTargetOptions,
) => void | Promise<ActionExecuteResult>;

export type BrowserWorkspaceTargetOpener = ((
    target: BrowserViewTargetV1,
    options?: BrowserLaunchpadOpenTargetOptions & Readonly<{ machineId?: string; onOpened?: (view: BrowserWorkspaceOpenedView) => void }>,
) => Promise<ActionExecuteResult>) & Readonly<{
    runtimeAdapter: BrowserRuntimeWorkspaceOpeningAdapter;
}>;

/**
 * Canonical resource builder for an in-place browser-view retarget. Unlike a new open, a retarget
 * must preserve the mounted browser session/view identity so the workspace replaces the current
 * durable tab instead of creating a second view. Keeping this beside the new-tab opener makes this
 * module the only production owner allowed to construct `browser-view` tab resources.
 */
export function resolveBrowserViewTargetReplacementTab(
    input: BrowserViewTargetReplacementInput,
): DetailsTab {
    return createBrowserViewDetailsTab(input);
}

const SCOPE_SESSION_ID_PART: Readonly<Record<OpenBrowserTargetScope, string>> = {
    sessionDetails: 'details',
    workspaceDetails: 'details',
    sessionMobile: 'mobile',
};

/**
 * The pure open-options resolver shared by the details renderer's mount-seed and this opener's
 * tab pre-seed. External-URL targets are routed through `evaluateBrowserTargetPolicy`; a denied
 * decision flows into the store as a non-navigating record (the adapter is unavailable), never a
 * blind navigation. The mounted Service viewer acquires its own access.
 */
export function resolveBrowserTargetOpenOptions(params: Readonly<{
    browserSessionId: string;
    viewId?: string;
    target: BrowserViewTargetV1;
    browserFeatureDecision?: FeatureDecision | null;
    browserProfile?: BrowserProfileV1 | null;
    desktopWebViewAvailability?: DesktopWebViewNativeAvailability | null;
    allowExternalUrlBrowsing?: boolean;
    platform: BrowserPlatformV1;
    currentUrl?: string;
    currentUrlExpiresAt?: number;
    engineOverride?: BrowserOpenEngineOverride;
}>): Parameters<typeof openBrowserTarget>[2] {
    const targetPolicy = params.target.kind === 'externalUrl' ? {
        targetPolicyDecision: evaluateBrowserTargetPolicy({
            target: params.target,
            // The in-app browser engines carry no daemon-issued profile; fall back to the host-local
            // default so an opened external URL is evaluated against a usable profile instead of
            // failing closed with `profile_missing` (which would strand the tab on the launchpad).
            profile: resolveLocalBrowserProfile(params.browserProfile),
            browserFeatureDecision: params.browserFeatureDecision,
            allowExternalUrlBrowsing: params.allowExternalUrlBrowsing ?? true,
        }),
    } : {};
    return {
        browserSessionId: params.browserSessionId,
        ...(params.viewId ? { viewId: params.viewId } : {}),
        platform: params.platform,
        ...(params.engineOverride ? { engineOverride: params.engineOverride } : {}),
        ...targetPolicy,
        desktopWebViewAvailability: params.desktopWebViewAvailability,
        ...(params.currentUrl ? { currentUrl: params.currentUrl } : {}),
        ...(params.currentUrlExpiresAt !== undefined ? { currentUrlExpiresAt: params.currentUrlExpiresAt } : {}),
    };
}

function readResolvedCurrentUrl(target: BrowserViewTargetV1, options: Parameters<typeof openBrowserTarget>[2]): {
    currentUrl?: string;
    currentUrlExpiresAt?: number;
} {
    const resolved: { currentUrl?: string; currentUrlExpiresAt?: number } = {};
    if (options.currentUrl) {
        resolved.currentUrl = options.currentUrl;
    } else if (target.kind === 'externalUrl') {
        resolved.currentUrl = target.url;
    }
    if (options.currentUrlExpiresAt !== undefined) {
        resolved.currentUrlExpiresAt = options.currentUrlExpiresAt;
    }
    return resolved;
}

/**
 * Pure resolution of an "open target" into BOTH a details-workspace tab and a live content
 * record under one identity. No side effects — the side-effecting opener composes this with
 * `openDetailsTab` + recent tracking.
 *
 * When the caller already resolved the open (the launchpad row resolves its own policy/url with
 * the profile in hand and passes them via `options`), the opener honors that resolution instead
 * of re-evaluating: `options.targetPolicyDecision` short-circuits policy, and the resolved
 * url/expiry/availability/platform are preferred. Otherwise it falls back to the shared
 * `deps`-based resolver so a context-less caller (e.g. the Services binding) still resolves
 * external URL policy correctly.
 */
function resolveOpenOptions(
    input: ResolveBrowserViewTargetOpenInput,
    target: BrowserViewTargetV1,
    options: BrowserLaunchpadOpenTargetOptions | undefined,
    browserSessionId: string,
): Parameters<typeof openBrowserTarget>[2] {
    const platform = options?.platform ?? input.platform;
    const desktopWebViewAvailability = options?.desktopWebViewAvailability ?? input.desktopWebViewAvailability;
    return options?.targetPolicyDecision !== undefined
        ? {
            browserSessionId,
            platform,
            targetPolicyDecision: options.targetPolicyDecision,
            desktopWebViewAvailability,
            ...(options.engineOverride ? { engineOverride: options.engineOverride } : {}),
            ...(options.currentUrl ? { currentUrl: options.currentUrl } : {}),
            ...(options.currentUrlExpiresAt !== undefined ? { currentUrlExpiresAt: options.currentUrlExpiresAt } : {}),
        }
        : resolveBrowserTargetOpenOptions({
            browserSessionId,
            target,
            browserFeatureDecision: input.browserFeatureDecision,
            browserProfile: input.browserProfile,
            desktopWebViewAvailability,
            allowExternalUrlBrowsing: input.allowExternalUrlBrowsing,
            platform,
            ...(options?.engineOverride ? { engineOverride: options.engineOverride } : {}),
            ...(options?.currentUrl ? { currentUrl: options.currentUrl } : {}),
            ...(options?.currentUrlExpiresAt !== undefined ? { currentUrlExpiresAt: options.currentUrlExpiresAt } : {}),
        });
}

/**
 * Resolve the deterministic open INPUTS — the `browser-view` tab (target + identity) and the
 * resolved current-url seam — WITHOUT materializing a `BrowserViewState`. This is what the
 * side-effecting opener uses, so it does NO throwaway seed compute (B-RC2); the live record is
 * derived once at the renderer from the resource's `target` via the SAME `openBrowserTarget`
 * resolver (DV-OPEN-SEAM).
 */
export function resolveBrowserViewTargetOpenTab(
    input: ResolveBrowserViewTargetOpenInput,
    target: BrowserViewTargetV1,
    options?: BrowserLaunchpadOpenTargetOptions,
    serviceAddressLocation?: string,
): ResolvedBrowserViewTargetOpenTab {
    const surfaceSessionId = resolveBrowserTargetSurfaceSessionId(SCOPE_SESSION_ID_PART[input.scope], target);
    const browserSessionId = bindBrowserSurfaceSessionIdToAccountV1(surfaceSessionId, input.accountId);
    const viewId = resolveBrowserViewIdForTarget(target);
    const openOptions = resolveOpenOptions(input, target, options, browserSessionId);
    const resolvedUrl = readResolvedCurrentUrl(target, openOptions);
    // The canonical `browser-view` workspace tab — a CONSUMER of the one details-workspace engine.
    // Its `browserSessionId` names no Account; the renderer and this opener both add the person looking,
    // so the tab the host later mounts and the live record agree on identity. A typed Service
    // location survives the mount as a relative path, query and fragment.
    const tab = createBrowserViewDetailsTab({ target, browserSessionId: surfaceSessionId, viewId,
        currentUrl: serviceAddressLocation,
        ...(options?.engineOverride ? { engineOverride: options.engineOverride } : {}) });
    return {
        tab,
        browserSessionId,
        viewId,
        ...resolvedUrl,
    };
}

export function resolveBrowserViewTargetOpen(
    input: ResolveBrowserViewTargetOpenInput,
    target: BrowserViewTargetV1,
    options?: BrowserLaunchpadOpenTargetOptions,
): ResolvedBrowserViewTargetOpen {
    const resolvedTab = resolveBrowserViewTargetOpenTab(input, target, options);
    const openOptions = resolveOpenOptions(input, target, options, resolvedTab.browserSessionId);
    // The byte-for-byte proof of materializability: the SAME resolver the renderer uses, derived
    // from the deterministic inputs. The opener does NOT call this — only the renderer materializes
    // the record on mount (DV-OPEN-SEAM).
    const seededState = openBrowserTarget(createBrowserViewState(), target, openOptions);
    return {
        ...resolvedTab,
        seededState,
    };
}

let workspaceOpenSequence = 0;

/**
 * Canonical admitted workspace opener. A new tab materializes at its renderer;
 * a retained tab consumes navigation through its existing mounted runtime owner.
 */
export function createOpenBrowserTargetInWorkspace(
    deps: CreateOpenBrowserTargetInWorkspaceDeps,
): BrowserWorkspaceTargetOpener {
    const unavailable = browserViewUnavailable;
    const runtimeAdapter: BrowserRuntimeWorkspaceOpeningAdapter = {
        scopeId: deps.scopeId,
        accountLifetime: deps.accountLifetime,
        sessionAddress: deps.sessionAddress,
        readAddressFacts: () => deps.readOpenFacts?.() ?? deps,
        open: async (request, context, presentation) => {
            const current = () => deps.accountLifetime?.isCurrent() === true
                && deps.isCurrent?.() !== false && !context.signal?.aborted;
            if (!current()) return unavailable();
            const target = request.target;
            const facts = deps.readOpenFacts?.() ?? deps;
            const serviceAddressLocation = presentation?.localServiceCurrentUrl;
            const resolved = resolveBrowserViewTargetOpenTab({ ...facts, accountId: deps.accountLifetime?.scope.accountId }, target, {
                engineOverride: request.engineOverride, platform: facts.platform, currentUrl: serviceAddressLocation,
            }, serviceAddressLocation);
            // Launchpad policy/URL options are presentation hints, not authority. UI and Agent
            // resolve the same current workspace facts after approval, at this one selector.
            const openOptions = resolveOpenOptions(facts, target, undefined, resolved.browserSessionId);
            const route = presentation?.localServiceAddressScope;
            const selection = selectBrowserTargetAdapter({
                target,
                engineOverride: request.engineOverride,
                platform: openOptions.platform,
                targetPolicyDecision: openOptions.targetPolicyDecision,
                desktopWebViewAvailability: openOptions.desktopWebViewAvailability,
                managedBrowserAvailable: presentation?.managedBrowserAvailable === true && Boolean(route?.machineId),
            });
            if (!selection.ok) return { ok: false, errorCode: 'runtime_action_disabled',
                error: 'runtime_action_disabled:browser:browser_adapter_unavailable' };
            if (!current()) return unavailable();
            const openTab = presentation?.sessionAddressed && deps.openSessionBrowserTab
                ? deps.openSessionBrowserTab : deps.openDetailsTab;
            if (selection.outcome === 'openExternalTab') {
                if (!await openBrowserExternalTabSelection(selection)) return { ok: false,
                    errorCode: 'runtime_action_disabled', error: 'runtime_action_disabled:browser:browser_adapter_unavailable' };
            } else if (selection.outcome === 'managedBrowser') {
                if (!route?.machineId || !presentation?.executeControl) return unavailable();
                const sessionId = presentation.liveRequestRules ? undefined : route.sessionId;
                const browserSessionId = sessionId ?? resolved.browserSessionId;
                const managedContext = { ...context,
                    ...(presentation.liveRequestRules ? { defaultSessionId: undefined }
                        : route.sessionId ? { defaultSessionId: route.sessionId } : {}),
                    externalActionTarget: { kind: 'machine' as const, machineId: route.machineId } };
                const setLiveRequestRules = (rules: BrowserRequestRulesV1, signal?: AbortSignal) =>
                    presentation.executeControl({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
                        input: { browserSessionId, liveAnswers: true, rules }, context: { ...managedContext, signal } });
                if (presentation.liveRequestRules) {
                    const prepared = await setLiveRequestRules(presentation.liveRequestRules, context.signal);
                    if (!BrowserRequestRulesSetOutputV1Schema.safeParse(prepared).success) return prepared;
                    if (!current()) return unavailable();
                }
                let opened = await presentation.executeControl({ actionId: 'browser.view.open', input: {
                    kind: 'openView', commandId: request.commandId, browserSessionId,
                    viewId: resolved.viewId, target, platform: openOptions.platform, currentUrl: selection.url,
                    ...(request.engineOverride ? { engineOverride: request.engineOverride } : {}), focus: true,
                }, context: managedContext });
                opened = await settleBrowserViewOpen(opened, {
                    scope: deps.accountLifetime!.scope, machineId: route.machineId, signal: context.signal, isCurrent: current,
                });
                const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(opened);
                if (!dispatched.success) return opened;
                if (dispatched.data.status === 'failed') return browserViewDispatchFailure(dispatched.data.error);
                if (!current()) return unavailable();
                const discovery = await listBrowserDaemonViewsViaMachineRpc({ machineId: route.machineId,
                    serverId: deps.accountLifetime!.scope.serverId, accountId: deps.accountLifetime!.scope.accountId,
                    browserSessionId, signal: context.signal });
                if (!current()) return unavailable();
                if (!discovery.ok) {
                    const { ok, reason, errorCode = reason, error = reason, ...diagnostics } = discovery;
                    return { ...diagnostics, ok, errorCode, error };
                }
                const daemonView = discovery.views.find(view => view.viewId === resolved.viewId);
                if (!daemonView) return unavailable();
                const streamTarget = resolveBrowserDaemonStreamTarget(daemonView);
                if (!streamTarget) return unavailable();
                const streamTab = createBrowserViewDetailsTab({ target: streamTarget, machineId: route.machineId, engineOverride: request.engineOverride });
                // The pane still owns the same logical page; daemon discovery owns its content identity.
                openTab({ ...streamTab, key: resolved.tab.key }, { intent: 'default',
                    ...(presentation.openerRegion ? { origin: presentation.openerRegion } : {}) });
                const pictureMachineId = route.machineId;
                presentation.onOpened?.({ browserSessionId, viewId: daemonView.viewId,
                    ...(presentation.liveRequestRules ? {
                        capturePagePicture: async (url, signal) => {
                            const lifetime = deps.accountLifetime;
                            if (!lifetime?.isCurrent()) return null;
                            const retired = new AbortController();
                            const subscription = lifetime.onRetire(() => retired.abort());
                            try {
                                const result = await captureBrowserPagePictureViaMachineRpc({
                                    ...lifetime.scope, url, machineId: pictureMachineId, signal: AbortSignal.any([signal, retired.signal]),
                                });
                                return lifetime.isCurrent() && !signal.aborted && result.ok ? `data:image/png;base64,${result.pngBase64}` : null;
                            } finally {
                                subscription.dispose();
                            }
                        },
                        setLiveRequestRules: rules => deps.accountLifetime?.isCurrent() ? setLiveRequestRules(rules) : Promise.resolve(unavailable()),
                        reload: () => deps.accountLifetime?.isCurrent() ? presentation.executeControl({
                            actionId: 'browser.reload', input: { kind: 'reload', commandId: randomUUID(),
                                browserSessionId, viewId: daemonView.viewId },
                            context: { ...managedContext, signal: undefined },
                        }) : Promise.resolve(unavailable()),
                    } : {}),
                });
                rememberOpenedBrowserTarget(deps.accountLifetime!.scope, target);
            } else {
                const control = readRegisteredBrowserRuntimeControlAdapter(resolved.browserSessionId, resolved.viewId, deps.accountLifetime?.scope);
                const view = control?.readState()?.viewsById[resolved.viewId];
                // Reopening an existing tab is an explicit navigation intent. Its mounted
                // engine owns the current document, so updating the tab alone cannot return
                // a page that has navigated away to the Service's freshly resolved address.
                const retryPreview = target.kind === 'localServicePreview' && view?.loadingState === 'failed';
                const switchToEmbedded = request.engineOverride === 'embedded' && isDaemonAuthoritativeBrowserView(view);
                const returnToTarget = view && (switchToEmbedded || retryPreview || view.target.kind !== target.kind || view.target.targetId !== target.targetId
                    || (resolved.currentUrl
                        ? view.currentUrl !== resolved.currentUrl || view.pendingUrl !== null
                        : target.kind === 'localServicePreview' && (view.currentUrl !== null || view.pendingUrl !== null)));
                if (control && view && returnToTarget) {
                    const dispatch = createBrowserRuntimeActionExecutor({ control,
                        automation: readRegisteredBrowserRuntimeAutomationAdapter(resolved.browserSessionId, resolved.viewId, deps.accountLifetime?.scope) ?? undefined });
                    const reopen = { actionId: 'browser.view.open', input: {
                        kind: 'openView', commandId: request.commandId, browserSessionId: resolved.browserSessionId,
                        viewId: resolved.viewId, target, platform: openOptions.platform,
                        ...(request.engineOverride ? { engineOverride: request.engineOverride } : {}),
                        currentUrl: resolved.currentUrl, currentUrlExpiresAt: resolved.currentUrlExpiresAt, focus: true,
                    } } as const;
                    // A failed retained preview also owns a latched access refusal. Reuse
                    // Reload's existing admission reset; healthy opens do not reacquire it.
                    const reload = { actionId: 'browser.reload', input: { kind: 'reload',
                        commandId: `${request.commandId}:reload`, browserSessionId: resolved.browserSessionId,
                        viewId: resolved.viewId } } as const;
                    for (const command of retryPreview ? [reopen, reload] : [reopen]) {
                        const result = await dispatch({ ...command, context });
                        const failure = ActionExecuteFailureSchema.safeParse(result);
                        if (failure.success) return failure.data;
                        const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result);
                        if (!dispatched.success) return unavailable();
                        if (dispatched.data.status === 'failed') return { ok: false,
                            errorCode: dispatched.data.error.code, error: dispatched.data.error.message,
                            details: { retryable: dispatched.data.error.retryable } };
                        if (!current()) return unavailable();
                    }
                }
                openTab(resolved.tab, { intent: 'default',
                    ...(presentation?.openerRegion ? { origin: presentation.openerRegion } : {}) });
                presentation?.onOpened?.({ browserSessionId: resolved.browserSessionId, viewId: resolved.viewId });
                rememberOpenedBrowserTarget(deps.accountLifetime!.scope, target);
            }
            return BrowserWorkspaceOpenResultV1Schema.parse({ v: 1, commandId: request.commandId,
                status: 'dispatched', adapterKind: selection.adapterKind, events: [],
                outcome: selection.outcome === 'openExternalTab' ? 'externalTab' : 'workspaceTab' });
        },
    };
    const open: (target: BrowserViewTargetV1, options?: Parameters<BrowserWorkspaceTargetOpener>[1]) => Promise<ActionExecuteResult> = async (target, options) => {
        if (!deps.accountLifetime?.isCurrent() || deps.isCurrent?.() === false || deps.signal?.aborted) return unavailable();
        return await requestWorkspaceBrowserOpen({
            scopeId: deps.scopeId, accountLifetime: deps.accountLifetime, target, engineOverride: options?.engineOverride,
            machineId: options?.machineId, region: deps.readOpenerRegion?.(), signal: deps.signal, actionExecute: deps.actionExecute,
            onOpened: options?.onOpened,
        });
    };
    return Object.assign(open, { runtimeAdapter });
}

/** Submit an open to the mounted workspace owner, preserving the caller's pane and Machine. */
export async function requestWorkspaceBrowserOpen(input: Readonly<{
    scopeId: string;
    accountLifetime: ServerAccountScopeLifetime;
    target: BrowserViewTargetV1;
    engineOverride?: BrowserOpenEngineOverride;
    machineId?: string;
    region?: BrowserWorkspaceOpenerRegion | null;
    onOpened?: (view: BrowserWorkspaceOpenedView) => void;
    liveRequestRules?: BrowserRequestRulesV1;
    signal?: AbortSignal;
    actionExecute?: CreateOpenBrowserTargetInWorkspaceDeps['actionExecute'];
}>): Promise<ActionExecuteResult> {
    const execute = input.actionExecute ?? (await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')).createFrontDoorActionExecute();
    const commandId = `workspace-open:${Date.now()}:${++workspaceOpenSequence}`;
    const { scope } = input.accountLifetime;
    const releaseClaim = input.region || input.onOpened || input.liveRequestRules ? claimBrowserRuntimeWorkspaceOpenPresentation({
        scope, scopeId: input.scopeId, commandId, region: input.region, onOpened: input.onOpened, liveRequestRules: input.liveRequestRules,
    }) : () => {};
    try {
        return await execute('browser.workspace.open', { scopeId: input.scopeId, commandId, target: input.target,
            ...(input.engineOverride ? { engineOverride: input.engineOverride } : {}) },
            { surface: 'ui', authority: 'present_user', serverId: scope.serverId,
                expectedAccountId: scope.accountId, signal: input.signal,
                ...(input.machineId ? { externalActionTarget: { kind: 'machine', machineId: input.machineId } } : {}) });
    } finally {
        releaseClaim();
    }
}

/**
 * Read the launcher's existing browser projection without inventing preview identity.
 * Open and Share resolve registration through `resolveLocalServiceBrowserTarget`.
 */
export function mapLocalServiceLaunchTargetToBrowserTarget(
    target: LocalServiceLaunchTargetV1,
): BrowserViewTargetV1 | null {
    return target.browserTarget ?? null;
}

/**
 * The exact value a mount site passes as FP-LSV-HOST-1's `onOpenServiceInBrowser` prop: maps the
 * Services launch target to a browser target, then admits it through the canonical opener.
 * Returns the action outcome; admission does not claim the preview page has loaded.
 */
export type ServicesOpenInBrowserResult =
    | Readonly<{ status: 'succeeded' }>
    | Readonly<{ status: 'denied'; reasonCode: string }>
    | Extract<ActionExecuteResult, { ok: false }>
    | ActionApprovalRequestCreatedResult;

type ServicesOpenInBrowserDeps = Readonly<{
    onOpenTarget: OpenBrowserViewTarget;
    platform: BrowserPlatformV1;
    actionExecute?: CreateOpenBrowserTargetInWorkspaceDeps['actionExecute'];
}> & Readonly<{
    serverId?: string | null;
    sessionId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    credentialKey?: string;
}>;

export function bindServicesOpenInBrowser(
    deps: ServicesOpenInBrowserDeps,
): (target: LocalServiceBrowserOpenTarget) => Promise<ServicesOpenInBrowserResult> {
    const openBrowserViewTarget = deps.onOpenTarget;
    return async (target: LocalServiceBrowserOpenTarget): Promise<ServicesOpenInBrowserResult> => {
        const resolved = await resolveLocalServiceBrowserTarget(target, {
            serverId: deps.serverId, sessionId: deps.sessionId, accountLifetime: deps.accountLifetime,
            ...(deps.actionExecute ? { execute: async (request, context) => {
                const result = await deps.actionExecute!('localServices.preview.openOrCreate', request, context);
                return result.ok ? result.result : result;
            } } : {}),
        });
        if (!('status' in resolved) || resolved.status !== 'succeeded') return resolved;
        const opened = await openBrowserViewTarget(resolved.target, resolved.target.kind === 'localServicePreview'
            ? { platform: deps.platform }
            : undefined);
        if (opened && !opened.ok) return opened;
        const approval = opened && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(opened.result);
        if (approval && approval.success) return approval.data;
        return { status: 'succeeded' };
    };
}
