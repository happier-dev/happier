import {
    buildBackendTargetRouteParams,
    resolveBackendTargetFromRouteParams,
} from '@/agents/backendCatalog/backendTargetRouteParams';
import { isBundledAgentId } from '@/agents/catalog/catalog';
import { isLegacyCompatAgentType } from '@/agents/backendCatalog/legacyCompatAgents';
import { peekTempData, storeTempData, type NewSessionData } from '@/utils/sessions/tempDataStore';
import type { SessionAuthoringExecutionTargetV2 } from '@happier-dev/protocol/sessions/authoring/fieldCatalog';
import type { ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';

type RouteLike = Readonly<{
    key?: string;
    name?: string;
    path?: string;
    params?: object | undefined;
}>;

type NavigationStateLike = Readonly<{
    index?: number;
    routes?: ReadonlyArray<RouteLike>;
}>;

export type NewSessionRouteParamValue = string | number | null | undefined | Array<string | number>;

export type NewSessionRouteParams = Record<string, NewSessionRouteParamValue>;
type RouteParams = NewSessionRouteParams;
type UnknownRouteParams = Record<string, unknown>;

// Expo Router / React Navigation expose wide generic surface areas here.
// Keep this helper boundary loose and validate only the fields we actually read/write.
type NavigationLike = Readonly<{
    dispatch: (...args: any[]) => unknown;
    getState: () => NavigationStateLike | undefined;
}>;

type RouterLike = Readonly<{
    replace: (...args: any[]) => unknown;
    /** A docked composer's picker lives in its pane's history; returning steps that pane back. */
    back?: () => unknown;
}>;

const NEW_SESSION_PARAM_KEYS = new Set([
    'agent',
    'agentType',
    'automation',
    'backendTarget',
    'backendTargetKey',
    'dataId',
    'directory',
    'directoryKind',
    'draftAfterSend',
    'draftId',
    'draftOrigin',
    'machineId',
    'machinePoolId',
    'newSessionHostDraftId',
    'path',
    'profileId',
    'previewMachineId',
    'resumeSessionId',
    'secretId',
    'secretRequirementResultId',
    'secretSessionOnlyId',
    'spawnServerId',
    'worktree',
]);

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isRouteParamArray(value: unknown): value is Array<string | number> {
    return Array.isArray(value) && value.every((entry) => typeof entry === 'string' || typeof entry === 'number');
}

function isRouteParamValue(value: unknown): value is NewSessionRouteParamValue {
    return value == null
        || typeof value === 'string'
        || typeof value === 'number'
        || isRouteParamArray(value);
}

function routeIsNestedNewSessionPicker(routeName: string, routePath: string): boolean {
    return isNewSessionPickerSubflowPath(routeName) || isNewSessionPickerSubflowPath(routePath);
}

export function isNewSessionPickerSubflowPath(pathname: string): boolean {
    const path = `/${pathname.replace(/^\/?\(app\)\//, '').replace(/^\/+/, '')}`;
    return path.startsWith('/new/pick/') || path === '/settings/machines/add' || path.startsWith('/settings/machines/add/');
}

export function hasNewSessionPickerContinuation(params: Readonly<Record<string, unknown>>): boolean {
    return isNonEmptyString(params.draftId) || isNonEmptyString(params.newSessionHostDraftId);
}

/** Subflows carry the existing draft context; their own route fields win. */
export function buildNewSessionPickerSubflowHref(href: string, currentParams: Readonly<Record<string, unknown>>, routeParams: RouteParams = {}) {
    const context: RouteParams = hasNewSessionPickerContinuation(currentParams) ? pickNewSessionRouteParams(currentParams) : {};
    // Add's `path` names a connection way, not the composer's folder alias.
    delete context.path;
    const [pathname = href, query] = href.split('?');
    return { pathname, params: { ...context, ...Object.fromEntries(new URLSearchParams(query)), ...routeParams } };
}

function routeHasExplicitDescriptor(route: RouteLike | null | undefined): boolean {
    if (!route) return false;
    if (isNonEmptyString(route.name) || isNonEmptyString(route.path)) return true;
    return Boolean(route.params && typeof route.params === 'object' && Object.keys(route.params).length > 0);
}

function routeLooksLikeNewSession(route: RouteLike | null | undefined): boolean {
    if (!route) return false;

    const name = String(route.name ?? '').trim().toLowerCase();
    const path = String(route.path ?? '').trim().toLowerCase();
    if (routeIsNestedNewSessionPicker(name, path)) return false;

    if (path === '/new' || path.startsWith('/new?')) return true;
    if (name === 'new' || name === '(app)/new' || name === '(app)/new/index' || name === 'new/index') return true;

    const params = route.params;
    if (!params || typeof params !== 'object') return false;
    if (isNonEmptyString((params as UnknownRouteParams).newSessionHostDraftId)) return true;
    if (name || path) return false;
    for (const key of Object.keys(params)) {
        if (NEW_SESSION_PARAM_KEYS.has(key)) return true;
    }
    return false;
}

export function pickNewSessionRouteParams(params: Readonly<UnknownRouteParams> | null | undefined): RouteParams {
    if (!params) {
        return {};
    }

    const nextParams = pickRawNewSessionRouteParams(params);
    return normalizeNewSessionRouteParams(nextParams);
}

export function buildNewSessionPickerFallbackHref(params: Readonly<object> | null | undefined): Readonly<{
    pathname: '/new';
    params: RouteParams;
}> {
    return {
        pathname: '/new',
        params: pickNewSessionRouteParams(params as UnknownRouteParams | null | undefined),
    };
}

function pickRawNewSessionRouteParams(params: Readonly<UnknownRouteParams>): RouteParams {
    const nextParams: RouteParams = {};
    for (const [key, value] of Object.entries(params)) {
        if (!NEW_SESSION_PARAM_KEYS.has(key)) {
            continue;
        }
        if (!isRouteParamValue(value)) {
            continue;
        }
        nextParams[key] = value;
    }

    return nextParams;
}

function normalizeNewSessionRouteParams(nextParams: RouteParams): RouteParams {
    const backendTargetRouteParams = buildBackendTargetRouteParams({
        agentType: nextParams.agentType,
        backendTarget: nextParams.backendTarget,
        backendTargetKey: nextParams.backendTargetKey,
        fallbackTarget: null,
    });

    const resolvedBackendTarget = resolveBackendTargetFromRouteParams(backendTargetRouteParams);
    if (resolvedBackendTarget?.kind === 'backend' && resolvedBackendTarget.configuredBackendId) {
        delete nextParams.agentType;
    } else if (resolvedBackendTarget?.kind === 'backend' && isBundledAgentId(resolvedBackendTarget.backendId)) {
        nextParams.agentType = resolvedBackendTarget.backendId;
    } else if (resolvedBackendTarget) {
        // Plugin backend targets must not revive legacy compat agentType carriers.
        // Keep a real built-in `agentType` only as a UI placeholder; otherwise drop it.
        if (!isBundledAgentId(nextParams.agentType) || isLegacyCompatAgentType(nextParams.agentType)) {
            delete nextParams.agentType;
        }
    }

    return {
        ...nextParams,
        ...backendTargetRouteParams,
    };
}

export function resolveNewSessionPickerReturnRouteKey(state: NavigationStateLike | null | undefined): string | null {
    if (!state || !Array.isArray(state.routes) || state.routes.length === 0) return null;
    const currentIndex = typeof state.index === 'number' ? state.index : state.routes.length - 1;
    const priorRoutes = state.routes.slice(0, Math.max(currentIndex, 0));
    for (let index = priorRoutes.length - 1; index >= 0; index -= 1) {
        const route = priorRoutes[index];
        if (!routeLooksLikeNewSession(route)) continue;
        if (isNonEmptyString(route?.key)) return route.key;
    }

    const currentRoute = state.routes[currentIndex];
    const currentName = String(currentRoute?.name ?? '').trim().toLowerCase();
    const currentPath = String(currentRoute?.path ?? '').trim().toLowerCase();
    if (!routeIsNestedNewSessionPicker(currentName, currentPath)) return null;

    const immediatePreviousRoute = currentIndex > 0 ? state.routes[currentIndex - 1] : null;
    if (!isNonEmptyString(immediatePreviousRoute?.key)) return null;
    if (routeLooksLikeNewSession(immediatePreviousRoute)) return immediatePreviousRoute.key;
    if (!routeHasExplicitDescriptor(immediatePreviousRoute)) return immediatePreviousRoute.key;

    return null;
}

export function setNewSessionPickerReturnParams(params: Readonly<{
    navigation: NavigationLike;
    router: RouterLike;
    routeParams: RouteParams;
    currentParams?: RouteParams;
    replaceParams?: RouteParams;
    /** The shell host applies results only while this exact draft is still open. */
    returnToHost?: ((draftId: string, patch: Readonly<Record<string, unknown>>) => boolean) | null;
    /**
     * Rich target selected by a nested picker. It rides the existing one-shot
     * NewSessionData channel; route params remain routing/compatibility fields.
     */
    authoringExecutionTarget?: SessionAuthoringExecutionTargetV2;
    /** Reviewed composer intent, never an acquisition. */
    managedMachineSelection?: ManagedMachineSelectionDraft | null;
    managedMachineUseOptions?: NewSessionData['managedMachineUseOptions'];
}>): 'dispatch' | 'replace' {
    const currentDataId = isNonEmptyString(params.currentParams?.dataId)
        ? params.currentParams.dataId
        : null;
    const currentTempData = currentDataId === null
        ? null
        : peekTempData<NewSessionData>(currentDataId);
    const authoringDataId = params.authoringExecutionTarget === undefined && params.managedMachineSelection === undefined
        ? null
        : storeTempData({
            ...(currentTempData ?? {}),
            machineId: undefined,
            executionTarget: params.managedMachineSelection ? null : params.authoringExecutionTarget,
            managedMachineSelection: params.managedMachineSelection ?? null,
            managedMachineUseOptions: params.managedMachineSelection ? params.managedMachineUseOptions : undefined,
            temporaryComputerActivationRef: null,
        } satisfies NewSessionData);
    const routeParams = authoringDataId === null
        ? params.routeParams
        : { ...params.routeParams, dataId: authoringDataId };
    const hostDraftId = params.currentParams?.newSessionHostDraftId;
    if (isNonEmptyString(hostDraftId) && params.returnToHost?.(hostDraftId, routeParams)) {
        return 'dispatch';
    }
    const navigationState = params.navigation.getState();
    const targetRouteKey = resolveNewSessionPickerReturnRouteKey(navigationState);
    if (targetRouteKey) {
        params.navigation.dispatch({
            type: 'SET_PARAMS',
            payload: { params: routeParams },
            source: targetRouteKey,
        });
        return 'dispatch';
    }

    const currentIndex = typeof navigationState?.index === 'number'
        ? navigationState.index
        : (navigationState?.routes?.length ?? 1) - 1;
    const currentRouteParams = Array.isArray(navigationState?.routes)
        && typeof currentIndex === 'number'
        && currentIndex >= 0
        ? navigationState.routes[currentIndex]?.params as RouteParams | undefined
        : undefined;

    // Normalize once after merge so we can reliably clear stale compat carriers like
    // `agentType=customAcp` when later params carry a real backend target.
    const mergedRawParams: RouteParams = {
        ...pickRawNewSessionRouteParams((currentRouteParams ?? {}) as UnknownRouteParams),
        ...pickRawNewSessionRouteParams((params.currentParams ?? {}) as UnknownRouteParams),
        ...pickRawNewSessionRouteParams((params.replaceParams ?? {}) as UnknownRouteParams),
        ...pickRawNewSessionRouteParams((routeParams ?? {}) as UnknownRouteParams),
    };

    params.router.replace({
        pathname: '/new',
        params: normalizeNewSessionRouteParams(mergedRawParams),
    });
    return 'replace';
}

/** Apply once, then leave every pushed step of this picker continuation. */
export function completeNewSessionPickerReturn(params: Parameters<typeof setNewSessionPickerReturnParams>[0]): 'dispatch' | 'replace' {
    const result = setNewSessionPickerReturnParams(params);
    if (result !== 'dispatch') return result;
    const state = params.navigation.getState();
    const routes = state?.routes ?? [];
    const index = state?.index ?? routes.length - 1;
    const key = resolveNewSessionPickerReturnRouteKey(state);
    let target = key ? routes.findIndex(route => route.key === key) : -1;
    if (target < 0 && isNonEmptyString(params.currentParams?.newSessionHostDraftId)) {
        const first = routes.findIndex(route => (route.params as UnknownRouteParams | undefined)?.newSessionHostDraftId === params.currentParams?.newSessionHostDraftId);
        target = first - 1;
    }
    if (target >= 0 && index > target) params.navigation.dispatch({ type: 'POP', payload: { count: index - target } });
    // Opened from a docked composer, the picker was pushed into the pane that holds the page (ruling 14:10Z), not onto
    // a navigator stack: step that pane back to the page, where the composer already holds the choice.
    else if (target < 0 && isNonEmptyString(params.currentParams?.newSessionHostDraftId)) params.router.back?.();
    return result;
}
