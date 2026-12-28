import * as React from 'react';
import {
    consumeSessionPaneHistoryTraversalForCurrentLocation,
    primeSessionPaneHistoryTraversalTracking,
    readCurrentSessionPaneHistoryState,
    scheduleCurrentSessionPaneHistoryState,
} from './sessionPaneHistoryState';
import { readStoredSessionPaneUrlState, writeStoredSessionPaneUrlState } from './sessionPaneStoredState';
import { pushSessionPaneUrlParams } from './pushSessionPaneUrlParams';

import type { SessionPaneUrlState } from './sessionPaneUrlState';
import {
    applySessionPaneUrlState,
    deriveSessionPaneUrlStateFromScopeState,
    reconcileSessionPaneScopeFromUrlState,
    serializeSessionPaneUrlState,
    SESSION_PANE_URL_PARAM_KEYS,
    type SessionPaneUrlParamKey,
} from './sessionPaneUrlState';
import { parseSessionPaneScopeId } from '../sessionPaneScopeId';

export type UseSessionPaneUrlSyncInput = Readonly<{
    enabled: boolean;
    /** Workspace navigation owns browser history and persisted layout for hosted sessions. */
    browserMirrorsEnabled?: boolean;
    routeParamSyncEnabled?: boolean;
    /** A phone cockpit consumes pane links and publishes its own surface URL. */
    routeParamWriteEnabled?: boolean;
    defaultRightTabId?: SessionPaneUrlState['rightTabId'];
    /**
     * Stable key for the pane scope being synced (e.g. `session:<id>`). When this changes,
     * the hook must treat the next effect cycle as a fresh mount so we don't reconcile the
     * *new* scope's pane state based on the *previous* scope's URL signature.
     */
    scopeKey?: string;
    pane: Readonly<{
        openRight: (options?: Readonly<{ tabId?: string }>) => void;
        closeRight: () => void;
        setRightTab: (tabId: string) => void;
        openBottom: (options?: Readonly<{ tabId?: string }>) => void;
        closeBottom: () => void;
        setBottomTab: (tabId: string) => void;
        openDetailsTab: (tab: any, options?: any) => void;
        closeDetails: () => void;
    }>;
    scopeState: unknown;
    urlState: SessionPaneUrlState | null;
    setParams: ((params: Record<string, string | undefined>, history?: 'push') => void) | null | undefined;
}>;

type SessionPaneUrlParamShape = Readonly<Partial<Record<SessionPaneUrlParamKey, string>>>;

// The original keys keep their positional signature; later keys (a review comparison) append by name.
const POSITIONAL_SIGNATURE_KEYS = ['right', 'bottom', 'details', 'path', 'sha', 'terminalInstanceId'] as const;

function signatureFromSerialized(params: SessionPaneUrlParamShape): string {
    const base = POSITIONAL_SIGNATURE_KEYS.map((key) => String(params[key] ?? '')).join('|');
    const withDiscussion = params.discussionId == null || params.discussionId === ''
        ? base
        : `${base}|${String(params.discussionId)}`;
    const named = SESSION_PANE_URL_PARAM_KEYS
        .filter((key) => key !== 'discussionId' && !(POSITIONAL_SIGNATURE_KEYS as readonly string[]).includes(key))
        .flatMap((key) => (params[key] ? [`${key}=${params[key]}`] : []));
    return named.length > 0 ? `${withDiscussion}|${named.join('|')}` : withDiscussion;
}

function serializeToParamShape(state: SessionPaneUrlState | null): SessionPaneUrlParamShape {
    const serialized: Record<string, string | undefined> = state ? serializeSessionPaneUrlState(state) : {};
    const shape: Partial<Record<SessionPaneUrlParamKey, string>> = {};
    for (const key of SESSION_PANE_URL_PARAM_KEYS) shape[key] = serialized[key];
    return shape;
}

function readSessionIdFromScopeKey(scopeKey: string): string | null {
    return parseSessionPaneScopeId(scopeKey)?.sessionId ?? null;
}

function canWriteSessionPaneParamsForCurrentBrowserUrl(scopeKey: string): boolean {
    if (typeof window === 'undefined') return true;

    const href = window.location?.href;
    if (typeof href !== 'string') return false;

    const expectedSessionId = readSessionIdFromScopeKey(scopeKey);
    if (!expectedSessionId) return false;

    try {
        const url = new URL(href);
        const match = /^\/session\/([^/]+)\/?$/.exec(url.pathname);
        if (!match) return false;
        if (decodeURIComponent(match[1] ?? '') !== expectedSessionId) return false;
        const expectedAddress = parseSessionPaneScopeId(scopeKey)?.address ?? null;
        return !expectedAddress || url.searchParams.get('serverId')?.trim() === expectedAddress.serverId;
    } catch {
        return false;
    }
}

export function useSessionPaneUrlSync(input: UseSessionPaneUrlSyncInput): void {
    const browserMirrorsEnabled = input.browserMirrorsEnabled !== false;
    React.useEffect(() => {
        if (!input.enabled || !browserMirrorsEnabled) return;
        return primeSessionPaneHistoryTraversalTracking();
    }, [browserMirrorsEnabled, input.enabled]);

    const pendingUrlWriteRef = React.useRef<null | Readonly<{ fromSig: string; toSig: string }>>(null);
    const pendingPaneReconcileRef = React.useRef<null | Readonly<{ targetUrlSig: string; additive: boolean }>>(null);
    const prevUrlSigRef = React.useRef<string | null>(null);
    const prevDerivedSigRef = React.useRef<string | null>(null);
    const prevScopeKeyRef = React.useRef<string | null>(null);
    const restoredScopeKeyRef = React.useRef<string | null>(null);
    const storedStateHydratedScopeKeyRef = React.useRef<string | null>(null);
    const pendingAutomaticWriteRef = React.useRef<Readonly<{ scopeKey: string; state: SessionPaneUrlState }> | null>(null);
    const routeParamSyncEnabled = input.routeParamSyncEnabled !== false;

    const derivedState = React.useMemo(() => deriveSessionPaneUrlStateFromScopeState((input.scopeState ?? null) as any), [input.scopeState]);
    const derivedParams = React.useMemo(() => serializeToParamShape(derivedState), [derivedState]);
    const urlParams = React.useMemo(() => serializeToParamShape(input.urlState), [input.urlState]);
    const derivedSig = React.useMemo(() => signatureFromSerialized(derivedParams), [derivedParams]);
    const urlSig = React.useMemo(() => signatureFromSerialized(urlParams), [urlParams]);
    const scopeKey = input.scopeKey ?? 'default';
    const scopeAddress = React.useMemo(() => parseSessionPaneScopeId(scopeKey)?.address ?? null, [scopeKey]);
    const currentHistoryPaneState = React.useMemo(() => browserMirrorsEnabled ? readCurrentSessionPaneHistoryState(scopeKey) : null, [browserMirrorsEnabled, scopeKey, urlSig]);
    const storedState = React.useMemo(() => {
        if (!browserMirrorsEnabled) return null;
        if (routeParamSyncEnabled && input.urlState) return null;
        return readStoredSessionPaneUrlState(scopeKey);
    }, [browserMirrorsEnabled, input.urlState, routeParamSyncEnabled, scopeKey]);

    React.useEffect(() => {
        if (!input.enabled || !browserMirrorsEnabled) return;
        if (restoredScopeKeyRef.current === scopeKey) return;
        restoredScopeKeyRef.current = scopeKey;

        if ((routeParamSyncEnabled && input.urlState) || !storedState) {
            return;
        }

        if (currentHistoryPaneState?.urlSig === urlSig) {
            return;
        }

        if (consumeSessionPaneHistoryTraversalForCurrentLocation()) {
            return;
        }

        pendingAutomaticWriteRef.current = { scopeKey, state: { ...derivedState, ...storedState } };
        applySessionPaneUrlState(input.pane, storedState, scopeAddress);
    }, [browserMirrorsEnabled, currentHistoryPaneState?.urlSig, derivedState, input.enabled, input.pane, input.urlState, routeParamSyncEnabled, scopeAddress, scopeKey, storedState, urlSig]);

    React.useEffect(() => {
        if (!input.enabled || !browserMirrorsEnabled) return;
        if (input.urlState) return;

        const firstWriteForScope = storedStateHydratedScopeKeyRef.current !== scopeKey;
        if (firstWriteForScope) {
            storedStateHydratedScopeKeyRef.current = scopeKey;
            if (storedState) {
                return;
            }
        }

        writeStoredSessionPaneUrlState(scopeKey, derivedState);
    }, [browserMirrorsEnabled, derivedSig, derivedState, input.enabled, input.urlState, scopeKey, storedState]);

    React.useEffect(() => {
        if (!input.enabled) return;
        const scopeChanged = prevScopeKeyRef.current !== scopeKey;
        prevScopeKeyRef.current = scopeKey;
        if (scopeChanged) {
            pendingUrlWriteRef.current = null;
            pendingPaneReconcileRef.current = null;
            if (pendingAutomaticWriteRef.current?.scopeKey !== scopeKey) pendingAutomaticWriteRef.current = null;
        }

        const prevUrlSig = scopeChanged ? null : prevUrlSigRef.current;
        const prevDerivedSig = scopeChanged ? null : prevDerivedSigRef.current;
        const isFirstRun = prevUrlSig === null && prevDerivedSig === null;

        prevUrlSigRef.current = urlSig;
        prevDerivedSigRef.current = derivedSig;

        const pending = pendingUrlWriteRef.current;
        if (pending) {
            // The URL has not yet reflected the params we wrote (still on the old signature).
            if (urlSig === pending.fromSig) {
                return;
            }
            // The URL now reflects the params we wrote; clear pending state and ignore.
            if (urlSig === pending.toSig) {
                if (browserMirrorsEnabled) scheduleCurrentSessionPaneHistoryState({ scopeKey, urlSig });
                pendingUrlWriteRef.current = null;
                return;
            }
            // URL moved somewhere else (e.g. user navigation); clear pending and handle normally.
            pendingUrlWriteRef.current = null;
        }

        const pendingReconcile = pendingPaneReconcileRef.current;
        let replaceAfterInitialReconcile = false;
        if (pendingReconcile) {
            // Once the URL changes away from what we were trying to reconcile, drop the pending state.
            if (urlSig !== pendingReconcile.targetUrlSig) {
                pendingPaneReconcileRef.current = null;
            } else {
                // Initial hydration leaves unrequested panes open. Wait only for the requested
                // panes before mirroring the complete layout back into the current history entry.
                const reconciledSig = pendingReconcile.additive && input.urlState
                    ? signatureFromSerialized(serializeToParamShape({
                        rightTabId: input.urlState.rightTabId ? derivedState?.rightTabId : undefined,
                        bottomTabId: input.urlState.bottomTabId ? derivedState?.bottomTabId : undefined,
                        details: input.urlState.details ? derivedState?.details : undefined,
                    }))
                    : derivedSig;
                // A StrictMode replay can run before the pane state reflects the URL.
                if (reconciledSig !== urlSig) return;
                pendingPaneReconcileRef.current = null;
                replaceAfterInitialReconcile = pendingReconcile.additive;
            }
        }

        // Initial mount: if the URL includes pane params, apply them into pane state.
        // Initial state application opens requested panes and preserves the existing layout.
        if (routeParamSyncEnabled && isFirstRun && input.urlState) {
            applySessionPaneUrlState(input.pane, input.urlState, scopeAddress);
            pendingPaneReconcileRef.current = { targetUrlSig: urlSig, additive: true };
            return;
        }

        // Browser back/forward: URL changed without us writing it.
        if (routeParamSyncEnabled && prevUrlSig !== null && urlSig !== prevUrlSig) {
            reconcileSessionPaneScopeFromUrlState(input.pane, input.urlState, scopeAddress);
            pendingPaneReconcileRef.current = { targetUrlSig: urlSig, additive: false };
            return;
        }

        if (!routeParamSyncEnabled || input.routeParamWriteEnabled === false) return;
        if (!input.setParams) return;
        if (derivedSig === urlSig) return;
        if (browserMirrorsEnabled && !canWriteSessionPaneParamsForCurrentBrowserUrl(scopeKey)) return;

        // Pane state changed (or initial empty URL): serialize state back into the URL.
        const automaticState = pendingAutomaticWriteRef.current?.state;
        const shouldReplaceHistoryEntry = isFirstRun || replaceAfterInitialReconcile
            || (automaticState && signatureFromSerialized(serializeToParamShape(automaticState)) === derivedSig);
        pendingAutomaticWriteRef.current = null;
        if (!shouldReplaceHistoryEntry && browserMirrorsEnabled) {
            pushSessionPaneUrlParams(derivedParams);
        }
        pendingUrlWriteRef.current = { fromSig: urlSig, toSig: derivedSig };
        if (!shouldReplaceHistoryEntry && !browserMirrorsEnabled) {
            input.setParams({ ...derivedParams }, 'push');
        } else {
            input.setParams({ ...derivedParams });
        }
        if (browserMirrorsEnabled) scheduleCurrentSessionPaneHistoryState({ scopeKey, urlSig: derivedSig });
    }, [
        derivedParams,
        derivedSig,
        derivedState,
        browserMirrorsEnabled,
        input.enabled,
        scopeKey,
        urlSig,
        input.pane,
        routeParamSyncEnabled,
        input.routeParamWriteEnabled,
        input.setParams,
        input.urlState,
        scopeAddress,
    ]);

    const openRight = input.pane.openRight;
    const defaultRightTabId = input.defaultRightTabId;
    React.useEffect(() => {
        if (!defaultRightTabId) return;
        const pending = pendingAutomaticWriteRef.current;
        const state = pending?.scopeKey === scopeKey ? pending.state : derivedState;
        pendingAutomaticWriteRef.current = { scopeKey, state: { ...state, rightTabId: defaultRightTabId } };
        openRight({ tabId: defaultRightTabId });
    }, [defaultRightTabId, derivedState, openRight, scopeKey]);
}
