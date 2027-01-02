import type { PluginUiPageFieldV1 } from '@happier-dev/protocol/plugins/ui/client';
import * as React from 'react';
import { useIsFocused } from 'expo-router/build/react-navigation/native/index';
import { useLocalSearchParams, useNavigation, useRouter, type HrefObject } from 'expo-router';
import { resolveHref } from 'expo-router/build/link/href';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkspaceRouterFacts, type WorkspaceRouterFacts } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { readNewSessionPromptLinkOffer, readNewSessionRouteParams, type NewSessionRouteDto, type PromptLinkOffer } from '@/components/appShell/workspace/promptLinkParams';
import { noteOrdinaryNewSessionPickerOrigin } from './newSessionPickerReturns';
import { ModalRoutePresentationContext } from '@/modal/context/ModalRoutePresentationContext';
import { isNewSessionPickerSubflowPath, pickNewSessionRouteParams, type NewSessionRouteParams } from './setNewSessionPickerReturnParams';

import type { View } from 'react-native';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/selection/v1';
import type { DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc';
import type { ModelOption } from '@/sync/domains/models/modelOptions';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { PermissionMode } from '@/constants/PermissionModes';
import type { SessionSpawnNewActionExecutor } from '@/sync/ops/actions/sessionSpawnNewAction';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SideChatCurrentUiRouteV1 } from '@happier-dev/protocol/actions/clientDispatchV1';

/**
 * Where the one New Session surface lives.
 *
 * The `/new` route hosts it on its own route: its params are the route's params and a draft
 * change is a navigation. Home embeds the same surface (same model, same composer) inside its
 * page: there the params are the embedding host's local state, a draft change swaps that state,
 * and handing off to the created session pushes it so Home stays in history.
 *
 * Every New Session reader and writer of "route params" goes through this seam, so the model
 * never learns which host it is in beyond `embedded`.
 */
export type NewSessionHostParams = Readonly<Record<string, string | string[] | undefined>>;

export type NewSessionHostDraftEntry = Readonly<{ draftId: string; draftOrigin: 'ordinary' | null }>;

export type NewSessionEmbeddedHost = Readonly<{
    /** The persistent shell composer has its own presentation lifetime. */
    kind?: 'docked' | 'sideChat';
    /** Close retires the addressable document even when the editor is retained. */
    documentActive?: boolean;
    params: NewSessionHostParams;
    /** A seeded navigation owns the offer; picker returns only patch params. */
    promptLink?: PromptLinkOffer | null;
    /** A contextual embed's Home, independent of the Account's globally selected Home. */
    targetServerId?: string;
    /** Captured by the shell before this Side Chat's first submitted turn. */
    resolveRecordAssociationKey?: (scope: ServerAccountScope, signal: AbortSignal) => Promise<string>;
    sideChatUiRouteV1?: SideChatCurrentUiRouteV1;
    /** Reports the selection already shown by the composer when its host draws the Agent identity. */
    onComposerAgentChange?: (agentId: string | null, label: string | null, machineId: string | null, targetKey?: string | null) => void;
    /** Merges into the host's params; `undefined` clears a key, as `router.setParams` does. */
    setParams: (patch: Readonly<Record<string, unknown>>) => void;
    /** Opens another draft in place of the current one (start another, delete). */
    openDraft: (entry: NewSessionHostDraftEntry) => void;
    /** The surface handed its draft to a destination (the created session); `opened` when it went there. */
    onHandedOff: (destination: Parameters<ReturnType<typeof useRouter>['push']>[0], outcome?: Readonly<{ opened: boolean }>) => void;
    /**
     * Whether the person has shown intent to use the embedded composer (focus, hover, press).
     * Until then its closed chips and pickers issue no machine RPCs.
     */
    demanded: boolean;
    /**
     * A host that creates the Session itself (the embed's new chat): Send spawns through this
     * executor instead of the app's Action executor, with the same launch attempt, custody and
     * retry. Absent, the app spawns.
     */
    executeSpawnAction?: SessionSpawnNewActionExecutor;
    /**
     * `inPlace`: handing off to the created Session navigates nowhere — the host presents it in
     * the same place (`onHandedOff`). Default `push`: the created Session's route is pushed.
     */
    createdSessionPresentation?: 'push' | 'inPlace';
    /**
     * What the host adds to the composer's status row: its own actions, after the draft's (Docked's
     * close capsule).
     */
    statusTrailingActions?: React.ReactNode;
    pageOwned?: PluginUiPageFieldV1;
    onClosePageOwned?: () => void;
    /** Chips for what this host's start is about, after the draft's own. */
    extraActionChips?: readonly AgentInputExtraActionChip[];
    /** The page around the composer says what the draft is for and wrote its Instructions: no origin line, no note under it, no warning on them. */
    explainsDraft?: boolean;
    /** Receives the composer card's host view, where Docked seats its band (never on what is stacked above it). */
    composerPanelRef?: React.RefObject<View | null>;
    /** Opens a Session named by the composer's started line (Docked also folds its card as it goes). */
    onOpenStartedSession?: (href: string) => void;
    /** Leaves the pending launch presentation while keeping its draft open in the host. */
    onLeavePendingLaunch?: () => void;
    /**
     * A host that fixes part of the creation (the embed's new chat): the composer offers only what
     * the profile allows and hides the pickers it decides. Narrowing only; the grant enforces.
     */
    creationProfile?: NewSessionCreationProfile;
}>;

export type NewSessionCreationProfile = Readonly<{
    /** The authenticated host's document scope when it has no Account login. */
    draftScope?: ServerAccountScope;
    /** The host owns only frame-local draft custody and must not read Account drafts. */
    draftHydration?: 'local';
    /** When true, the host binds the machine: no machine, profile or resume picker. */
    hostBindsMachine: true;
    /** The injected creation executor's bound target, independent of Account machine records. */
    machineId?: string;
    /** A fixed agent (its backend target key): the agent picker is hidden. */
    agentTargetKey?: string;
    /** `null`/absent: no extra narrowing. Otherwise only these models are offered. */
    allowedModels?: readonly ProviderBoundModelRef[] | null;
    /** Admitted host catalog; a restricted child does not probe the Account's machine inventory. */
    modelCatalog?: Readonly<{
        nativeModels: readonly ModelOption[];
        providerProjection: Extract<DaemonProviderModelProjectionResponseV1, { status: 'success' }> | null;
    }>;
    /** Coerced to the first listed mode; offered as a choice only with two or more. */
    permissionModes?: readonly PermissionMode[] | null;
    /** Default `true`. */
    attachments?: boolean;
    engineControls?: 'auto' | 'none';
}>;

const NewSessionEmbeddedHostContext = React.createContext<NewSessionEmbeddedHost | null>(null);

export function NewSessionEmbeddedHostProvider(props: Readonly<{
    host: NewSessionEmbeddedHost;
    children: React.ReactNode;
}>): React.ReactElement {
    const routeParams = useLocalSearchParams();
    const host = props.host;
    const returned: NewSessionRouteParams = host.kind !== 'docked' && routeParams.newSessionHostDraftId === host.params.draftId
        && typeof routeParams.dataId === 'string' ? pickNewSessionRouteParams(routeParams) : {};
    const returnedKey = JSON.stringify(returned);
    const consumedDataId = React.useRef<unknown>(undefined);
    React.useEffect(() => {
        if (host.kind === 'docked' || returned.newSessionHostDraftId !== host.params.draftId
            || typeof returned.dataId !== 'string' || consumedDataId.current === returned.dataId) return;
        consumedDataId.current = returned.dataId;
        host.setParams(returned);
    }, [returnedKey, host.params.draftId, host.kind, host.setParams]);
    return (
        <NewSessionEmbeddedHostContext.Provider value={props.host}>
            {props.children}
        </NewSessionEmbeddedHostContext.Provider>
    );
}

export function useNewSessionEmbeddedHost(): NewSessionEmbeddedHost | null {
    return React.useContext(NewSessionEmbeddedHostContext);
}

/** Presentation belongs to the persistent host rather than the page beneath it. */
export function useNewSessionHostFocused(): boolean {
    const focused = useIsFocused();
    const host = React.useContext(NewSessionEmbeddedHostContext);
    return host?.kind === 'docked' || focused;
}

/** The New Session params: the `/new` route's own, or the embedding host's. */
export function useNewSessionHostParams<T extends object = NewSessionHostParams>(): T {
    const routeParams = useLocalSearchParams();
    const host = React.useContext(NewSessionEmbeddedHostContext);
    return (host ? host.params : routeParams) as T;
}

/** The authoring model consumes the host's parsed navigation, with a seed retained by the dock. */
export function useNewSessionHostEntry(): Readonly<{ params: NewSessionRouteDto; promptLink: PromptLinkOffer | null }> {
    const raw = useLocalSearchParams();
    const host = React.useContext(NewSessionEmbeddedHostContext);
    const carrier = host?.params ?? raw;
    const params = React.useMemo(() => readNewSessionRouteParams(carrier), [carrier]);
    const embedded = host !== null;
    const { prompt, engine, backendTarget, backendTargetKey, agentType, agent, model, project, pr } = params;
    const standaloneLink = React.useMemo(() => embedded ? null : readNewSessionPromptLinkOffer({
        prompt, engine, backendTarget, backendTargetKey, agentType, agent, model, project, pr,
    }), [embedded, prompt, engine, backendTarget, backendTargetKey, agentType, agent, model, project, pr]);
    return { params, promptLink: host ? host.promptLink ?? null : standaloneLink };
}

/** The composer's own pickers, and another draft in this same composer, are not another page. */
export function leavesNewSession(href: string): boolean {
    return !/^\/(?:\(app\)\/)?new(?:[/?]|$)/.test(href);
}

/** The embedding host's creation profile, when it fixes part of the creation. */
export function useNewSessionHostCreationProfile(): NewSessionCreationProfile | undefined {
    return React.useContext(NewSessionEmbeddedHostContext)?.creationProfile;
}

/** The embedding host's own Session-creation executor, when it has one. */
export function useNewSessionHostSpawnExecutor(): SessionSpawnNewActionExecutor | undefined {
    return React.useContext(NewSessionEmbeddedHostContext)?.executeSpawnAction;
}

/** Visible routes have intent; embedded composers additionally wait for their host's intent. */
export function useNewSessionHostDemanded(): boolean {
    const host = React.useContext(NewSessionEmbeddedHostContext);
    const presented = useLayoutPresentationActive();
    return presented && (host ? host.demanded : true);
}

type RouterLike = ReturnType<typeof useRouter>;
function useDefaultNavigation() {
    return useNavigation();
}
type NavigationLike = ReturnType<typeof useDefaultNavigation>;

type SetParamsAction = Readonly<{
    type?: unknown;
    source?: unknown;
    payload?: Readonly<{ params?: Readonly<Record<string, unknown>> }>;
}>;

function isOwnSetParamsAction(action: unknown): action is SetParamsAction {
    if (!action || typeof action !== 'object') return false;
    const candidate = action as SetParamsAction;
    return candidate.type === 'SET_PARAMS' && candidate.source === undefined;
}

/**
 * The router and navigation the New Session surface acts through. On `/new` these are the real
 * route objects, unchanged. Embedded, param writes land in the host, and `replace` — which the
 * surface uses only to hand its draft to the created session — pushes the destination instead,
 * so the embedding page stays behind it, then tells the host its draft left.
 */
/**
 * The desktop workspace pane a composer's picker opens in: its focused group's tab, which holds the page (Home's inline
 * composer, or the page the dock seats on). A phone owns no pane navigation.
 */
function readOriginPaneNavigation(workspace: WorkspaceRouterFacts | null) {
    if (!workspace || workspace.hasPhone) return null;
    const current = workspace.read();
    if (!current.active) return null;
    const tabId = current.state.groups[current.state.focusedGroupId]?.activeTabId;
    return tabId ? workspace.navigationForTab(tabId) : null;
}

export function useNewSessionHostNavigation(): Readonly<{
    embedded: boolean;
    router: RouterLike;
    navigation: NavigationLike;
    /** Changes the draft in the current surface; never stacks another New Session route. */
    openDraft: (entry: NewSessionHostDraftEntry) => void;
}> {
    const router = useRouter();
    const navigation = useDefaultNavigation();
    const workspace = useWorkspaceRouterFacts();
    const host = React.useContext(NewSessionEmbeddedHostContext);
    const setParams = host?.setParams;
    const openHostDraft = host?.openDraft;
    const onHandedOff = host?.onHandedOff;
    const willNavigate = React.useContext(ModalRoutePresentationContext)?.willNavigate;
    const presentsInPlace = host?.createdSessionPresentation === 'inPlace';
    const docked = host?.kind === 'docked';
    const ordinaryDraft = host?.params.draftOrigin === 'ordinary';
    const hostDraftId = typeof host?.params.draftId === 'string'
        ? host.params.draftId : null;
    // Imperative picker pushes read the current draft identity through a ref so settling
    // `draftId` / `draftOrigin` on mount does not invalidate downstream memo/callback identities.
    const hostDraftRef = React.useRef({ hostDraftId, ordinaryDraft });
    hostDraftRef.current = { hostDraftId, ordinaryDraft };

    return React.useMemo(() => {
        if (!setParams || !openHostDraft || !onHandedOff) {
            return {
                embedded: false,
                router,
                navigation,
                openDraft: (entry: NewSessionHostDraftEntry) => {
                    const href = {
                        pathname: '/new' as const,
                        params: { draftId: entry.draftId, ...(entry.draftOrigin ? { draftOrigin: entry.draftOrigin } : {}) },
                    };
                    router.replace(href);
                },
            };
        }
        const embeddedRouter = {
            ...router,
            setParams: (patch: Readonly<Record<string, unknown>>) => setParams(patch ?? {}),
            push: ((href: Parameters<RouterLike['push']>[0], options?: Parameters<RouterLike['push']>[1]) => {
                const { hostDraftId: currentHostDraftId, ordinaryDraft: isOrdinaryDraft } = hostDraftRef.current;
                if (docked) willNavigate?.(resolveHref(href));
                if (currentHostDraftId && (docked || !presentsInPlace)) {
                    let pickerHref: HrefObject | string = href;
                    let isPicker = false;
                    if (typeof href === 'object' && isNewSessionPickerSubflowPath(href.pathname)) {
                        isPicker = true;
                        if (!docked) router.setParams({ newSessionHostDraftId: currentHostDraftId });
                        pickerHref = { pathname: href.pathname, params: { ...href.params, newSessionHostDraftId: currentHostDraftId } };
                    }
                    // A picker opens inside the pane that holds the page whose composer opened it, docked or inline, so its
                    // return steps that pane back to that composer with the choice applied (UI refinements rulings
                    // 2026-11-13 14:10Z, 15:07Z). Without a workspace pane the route is unchanged; only this host's
                    // picker-return marker is added.
                    const pane = isPicker ? readOriginPaneNavigation(workspace) : null;
                    // Home's ordinary composer leaves with its pane; its next mount resumes this draft for the return.
                    if (pane && !docked && isOrdinaryDraft) noteOrdinaryNewSessionPickerOrigin(currentHostDraftId);
                    if (pane) pane.push(pickerHref as Parameters<RouterLike['push']>[0]);
                    else router.push(pickerHref as Parameters<RouterLike['push']>[0], options);
                    return;
                }
                // Preflight machine links must not navigate an in-place chat into the app shell.
                if (!presentsInPlace) router.push(href, options);
            }) as RouterLike['push'],
            replace: ((href: Parameters<RouterLike['push']>[0], options?: Parameters<RouterLike['push']>[1] & Readonly<{ opensDestination?: boolean }>) => {
                const opened = !presentsInPlace || options?.opensDestination === true;
                if (opened) router.push(href, options);
                onHandedOff(href, { opened });
            }) as RouterLike['replace'],
        } as RouterLike;
        const embeddedNavigation = {
            ...(navigation ?? {}),
            setParams: (patch: Readonly<Record<string, unknown>>) => setParams(patch ?? {}),
            dispatch: (action: unknown) => {
                if (isOwnSetParamsAction(action)) {
                    setParams(action.payload?.params ?? {});
                    return;
                }
                (navigation as unknown as { dispatch?: (value: unknown) => void } | null)?.dispatch?.(action);
            },
            // Nothing to go back to inside a page: the embedding page is not this surface's route.
            canGoBack: () => false,
            goBack: () => undefined,
        } as unknown as NavigationLike;
        return {
            embedded: true,
            router: embeddedRouter,
            navigation: embeddedNavigation,
            openDraft: (entry: NewSessionHostDraftEntry) => openHostDraft(entry),
        };
    }, [docked, navigation, onHandedOff, openHostDraft, presentsInPlace, router, setParams, willNavigate, workspace]);
}

/** Applies a `router.setParams`-style patch: `undefined` removes a key. */
export function mergeNewSessionHostParams(
    current: NewSessionHostParams,
    patch: Readonly<Record<string, unknown>>,
): NewSessionHostParams {
    let changed = false;
    const next: Record<string, string | string[] | undefined> = { ...current };
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === null) {
            if (key in next) {
                delete next[key];
                changed = true;
            }
            continue;
        }
        const normalized = Array.isArray(value) ? value.map(String) : String(value);
        const previous = next[key];
        const same = Array.isArray(normalized)
            ? Array.isArray(previous) && previous.length === normalized.length && previous.every((entry, index) => entry === normalized[index])
            : previous === normalized;
        if (!same) {
            next[key] = normalized;
            changed = true;
        }
    }
    return changed ? next : current;
}
