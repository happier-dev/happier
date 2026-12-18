import * as React from 'react';
import { useRetainedActivityEffect } from '@/components/ui/presentation/RetainedActivity';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';

import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
    getServerProfileById,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { prepareSessionListAccountScope } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { preparePluginUiProjectionWarmCacheEntries } from '@/sync/domains/state/warmCachePersistence';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from './serverAccountScope';
import {
    readAdmittedEmbedRequesterRevision,
    readDemoServerCredentialAccountScope,
    resolveAdmittedEmbedServerCredentialAccountScope,
    resolveServerCredentialAccountScope,
    captureServerCredentialAccountScopeLifetime,
    subscribeServerCredentialAccountScopeRetry,
    type ServerCredentialAccountScopeResolution,
} from './serverCredentialAccountScope';

export type { ServerCredentialAccountScopeResolution } from './serverCredentialAccountScope';

export type ServerCredentialAccountScopeBinding = ServerAccountScopeLifetime & Readonly<{
    serverId: string;
    accountId: string;
    revision: number;
    /** Exact credential/material fingerprint for retained display data; never an authorization verdict. */
    credentialKey?: string;
    /** Already-admitted work follows this Home until the Account or selection leaves. */
    onInvocationRetire?(cancel: () => void): Readonly<{ dispose(): void }>;
}>;

type UnboundScopeResolution =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'unknown_home' }>
    | Extract<ServerCredentialAccountScopeResolution, Readonly<{ kind: 'unavailable' }>>
    | Readonly<{ kind: 'signed_out' }>;
type BoundScopeResolution = Readonly<{ kind: 'bound'; scope: ServerAccountScope }>;
type ScopeResolutionLifetime = Readonly<{ revision: number; isCurrent: () => boolean }>;

type ScopeEntry =
    | Readonly<{ resolution: UnboundScopeResolution }>
    | Readonly<{
        resolution: BoundScopeResolution;
        /** Present only while this exact credential binding remains current. */
        binding?: ServerCredentialAccountScopeBinding;
    }>;

export type ServerCredentialAccountScopeProjectionLifecycle = Readonly<{
    beforeBinding?: (binding: ServerCredentialAccountScopeBinding) => void;
    onCredentialMutation?: (serverId: string) => void;
}>;

const RESOLVING = Object.freeze({ kind: 'resolving' } as const);
const UNKNOWN_HOME = Object.freeze({ kind: 'unknown_home' } as const);
const UNAVAILABLE = Object.freeze({ kind: 'unavailable' } as const);
const SIGNED_OUT = Object.freeze({ kind: 'signed_out' } as const);
const RESOLVING_ENTRY: ScopeEntry = Object.freeze({ resolution: RESOLVING });
const UNKNOWN_HOME_ENTRY: ScopeEntry = Object.freeze({ resolution: UNKNOWN_HOME });
const UNAVAILABLE_ENTRY: ScopeEntry = Object.freeze({ resolution: UNAVAILABLE });
const SIGNED_OUT_ENTRY: ScopeEntry = Object.freeze({ resolution: SIGNED_OUT });
const EMPTY_SCOPE_BINDINGS: ReadonlyMap<string, ServerCredentialAccountScopeBinding> = new Map();

export function normalizeCredentialScopeServerId(serverId: string | null | undefined): string {
    return isEmbedWindowContext() ? serverId?.trim() ?? '' : resolveServerProfileScopeIdForIdentifier(serverId);
}

/**
 * One credential-resolution and retirement lifecycle for every exact Home.
 * Domain projections may clean up their own rows at the binding boundary;
 * credential identity and currentness always remain owned here.
 */
function useCredentialScopeEntries(
    serverIds: readonly (string | null | undefined)[],
    projectionLifecycle?: ServerCredentialAccountScopeProjectionLifecycle,
): ReadonlyMap<string, ScopeEntry> {
    const profilesGeneration = useServerProfilesGeneration(serverIds.some(serverId => Boolean(serverId?.trim())));
    // The runtime renders this frame on admission/renewal. Rebind to that exact
    // Sync lifetime without reading or subscribing to ambient Account custody.
    const embedded = isEmbedWindowContext();
    const synchronousScope = embedded || readDemoServerCredentialAccountScope('') !== null;
    const embedScopeRevision = embedded ? readAdmittedEmbedRequesterRevision() : undefined;
    const resolveScopeId = embedded
        ? (serverId: string | null | undefined) => serverId?.trim() ?? ''
        : captureServerProfileScopeResolver();
    const normalizedServerIds = [...new Set(serverIds
        .map(resolveScopeId)
        .filter(Boolean))].sort();
    const serverIdsKey = normalizedServerIds.length === 0 ? '[]' : JSON.stringify(normalizedServerIds);
    // Credential lookup consumes the exact Home's URL. Labels, last-used times
    // and unrelated Home publications do not change credential custody.
    const credentialTargets = React.useMemo(() => new Map(normalizedServerIds.map(serverId => [serverId, getServerProfileById(serverId)?.serverUrl ?? null])),
        // The sorted set and profile publication are the complete lookup inputs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [profilesGeneration, serverIdsKey]);
    const credentialTargetsKey = credentialTargets.size === 0 ? '[]' : JSON.stringify([...credentialTargets]);
    const embedEntriesRef = React.useRef<ReadonlyMap<string, ScopeEntry>>(new Map());
    const embedEntries = React.useMemo(() => {
        if (!synchronousScope) return embedEntriesRef.current;
        const next = new Map<string, ScopeEntry>();
        for (const serverId of normalizedServerIds) {
            const resolution = readDemoServerCredentialAccountScope(serverId) ?? resolveAdmittedEmbedServerCredentialAccountScope(serverId);
            if (resolution.kind === 'bound' && resolution.lifetime) {
                next.set(serverId, { resolution: { kind: 'bound', scope: resolution.scope }, binding: {
                    ...resolution.lifetime, serverId, accountId: resolution.scope.accountId,
                    credentialKey: resolution.credentialKey,
                } });
            } else {
                // The Demo's typed refusal is itself the settled answer; an embed keeps document identity
                // during renewal, not current authority.
                next.set(serverId, resolution.kind === 'unavailable' && resolution.reason
                    ? { resolution }
                    : embedEntriesRef.current.get(serverId) ?? UNAVAILABLE_ENTRY);
            }
        }
        embedEntriesRef.current = next;
        return next;
        // The exact set and Sync's existing admission revision are the binding inputs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [synchronousScope, embedScopeRevision, serverIdsKey]);
    const resolutionLifetimesRef = React.useRef(new Map<string, ScopeResolutionLifetime>());
    const retirementCallbacksRef = React.useRef(new Map<string, Map<() => void, boolean>>());
    const mountedRef = React.useRef(true);
    // The first render already reads every requested Home as resolving, so the effect's resolving
    // publication below is not a state change and costs no render.
    const [entries, setEntries] = React.useState<ReadonlyMap<string, ScopeEntry>>(
        () => new Map(synchronousScope ? [] : normalizedServerIds.map((serverId) => [serverId, RESOLVING_ENTRY] as const)),
    );
    /** Homes whose latest settled read failed on this device's secure storage. */
    const unreadableServerIdsRef = React.useRef(new Set<string>());
    const committedHomesRef = React.useRef<ReadonlyMap<string, string | null> | null>(null);
    // Projection callbacks observe credential transitions; their identity is
    // not a credential transition. Read the latest committed callbacks without
    // retiring and republishing a binding on each consumer render.
    const projectionLifecycleRef = React.useRef(projectionLifecycle);
    React.useLayoutEffect(() => {
        projectionLifecycleRef.current = projectionLifecycle;
    }, [projectionLifecycle]);
    // A retained Suspense tree disconnects layout effects without unmounting, and a retained Activity
    // disconnects passive effects too. Credential authority follows the reader's mounted lifetime,
    // not either visibility transition: a hidden reader keeps its binding and its subscription.
    useRetainedActivityEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    React.useLayoutEffect(() => {
        committedHomesRef.current = credentialTargets;
        // Only committed selections may retire Home bindings; a suspended render owns none.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [credentialTargetsKey]);

    useRetainedActivityEffect(() => {
        if (synchronousScope) return;
        const trackedServerIds = new Set(normalizedServerIds);
        if ([...entries.keys()].some((serverId) => !trackedServerIds.has(serverId))) {
            setEntries((current) => {
                if ([...current.keys()].every((serverId) => trackedServerIds.has(serverId))) return current;
                return new Map([...current].filter(([serverId]) => trackedServerIds.has(serverId)));
            });
        }

        if (trackedServerIds.size === 0) return;

        const publishEntry = (serverId: string, entry: ScopeEntry): void => {
            setEntries((current) => {
                if (current.get(serverId) === entry) return current;
                const next = new Map(current);
                next.set(serverId, entry);
                return next;
            });
        };

        const invalidate = (serverId: string, replacement: ScopeEntry | null = RESOLVING_ENTRY,
            retainAdmittedInvocations = false): ScopeResolutionLifetime => {
            const revision = (resolutionLifetimesRef.current.get(serverId)?.revision ?? 0) + 1;
            const requestedServerUrl = credentialTargets.get(serverId);
            const lifetime: ScopeResolutionLifetime = {
                revision,
                // Cleanup retires this read permanently, including effect replay on remount.
                isCurrent: replacement === null ? () => false : () => mountedRef.current
                    && resolutionLifetimesRef.current.get(serverId)?.revision === revision
                    && committedHomesRef.current?.has(serverId) === true
                    && committedHomesRef.current.get(serverId) === requestedServerUrl,
            };
            resolutionLifetimesRef.current.set(serverId, lifetime);
            const retirements = retirementCallbacksRef.current.get(serverId);
            for (const [retire, isInvocation] of retirements ?? []) {
                if (retainAdmittedInvocations && isInvocation) continue;
                retirements?.delete(retire);
                try {
                    retire();
                } catch {
                    // One consumer cannot prevent sibling scope retirement.
                }
            }
            if (retirements?.size === 0 && retirementCallbacksRef.current.get(serverId) === retirements) {
                retirementCallbacksRef.current.delete(serverId);
            }
            if (replacement) publishEntry(serverId, replacement);
            return lifetime;
        };

        const resolveBinding = async (requestedServerId: string, { revision, isCurrent }: ScopeResolutionLifetime): Promise<void> => {
            const resolution = await resolveServerCredentialAccountScope(requestedServerId);
            if (!isCurrent()) return;
            if (resolution.kind === 'unavailable') unreadableServerIdsRef.current.add(requestedServerId);
            else unreadableServerIdsRef.current.delete(requestedServerId);
            if (resolution.kind !== 'bound') {
                publishEntry(requestedServerId, resolution.kind === 'unknown_home'
                    ? UNKNOWN_HOME_ENTRY
                    : resolution.kind === 'unavailable'
                        ? UNAVAILABLE_ENTRY
                        : SIGNED_OUT_ENTRY);
                return;
            }
            const scope = resolution.scope;
            const subscribeRetirement = (cancel: () => void, isInvocation: boolean) => {
                if (!isCurrent()) {
                    cancel();
                    return Object.freeze({ dispose(): void {} });
                }
                const callbacks = retirementCallbacksRef.current.get(requestedServerId) ?? new Map<() => void, boolean>();
                callbacks.set(cancel, isInvocation);
                retirementCallbacksRef.current.set(requestedServerId, callbacks);
                return Object.freeze({
                    dispose(): void {
                        callbacks.delete(cancel);
                        if (callbacks.size === 0 && retirementCallbacksRef.current.get(requestedServerId) === callbacks) {
                            retirementCallbacksRef.current.delete(requestedServerId);
                        }
                    },
                });
            };
            const binding: ServerCredentialAccountScopeBinding = Object.freeze({
                serverId: requestedServerId,
                accountId: scope.accountId,
                scope,
                revision,
                credentialKey: resolution.credentialKey,
                accountLifetime: captureServerCredentialAccountScopeLifetime(resolution),
                isCurrent,
                onRetire: cancel => subscribeRetirement(cancel, false),
                onInvocationRetire: cancel => subscribeRetirement(cancel, true),
            });
            preparePluginUiProjectionWarmCacheEntries(scope.serverId, scope.accountId);
            projectionLifecycleRef.current?.beforeBinding?.(binding);
            setEntries((current) => {
                if (!binding.isCurrent()) return current;
                const next = new Map(current);
                next.set(requestedServerId, Object.freeze({
                    resolution: Object.freeze({ kind: 'bound' as const, scope }),
                    binding,
                }));
                return next;
            });
        };

        for (const serverId of normalizedServerIds) {
            const previous = entries.get(serverId);
            // Pending and settled reads belong to the exact lookup target, even
            // when no credential was bound. A sibling's selection cannot restart them.
            if (resolutionLifetimesRef.current.get(serverId)?.isCurrent()) continue;
            // An actual lookup-target change retires authority immediately.
            // Keep its identity while resolving the new credential; metadata-only
            // publications retain the current binding through the guard above.
            // A binding-less entry is already the retained identity; republishing a copy would only
            // render every reader of it again.
            const retainedEntry: ScopeEntry = previous
                ? 'binding' in previous ? Object.freeze({ resolution: previous.resolution }) : previous
                : RESOLVING_ENTRY;
            const lifetime = invalidate(serverId, retainedEntry);
            void resolveBinding(serverId, lifetime);
        }

        const unsubscribe = subscribeHomeCredentialChange((event, { accountLeft }) => {
            const resolveScopeId = captureServerProfileScopeResolver();
            for (const serverId of trackedServerIds) {
                if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId, resolveScopeId)) continue;
                projectionLifecycleRef.current?.onCredentialMutation?.(serverId);
                const lifetime = invalidate(serverId, RESOLVING_ENTRY, !accountLeft);
                void resolveBinding(serverId, lifetime);
            }
        });

        // Only an unreadable credential store has anything to gain from a
        // re-read; a settled binding or confirmed absence is left alone.
        const unsubscribeRetry = subscribeServerCredentialAccountScopeRetry((retryServerId) => {
            if (!trackedServerIds.has(retryServerId)) return;
            if (!unreadableServerIdsRef.current.has(retryServerId)) return;
            unreadableServerIdsRef.current.delete(retryServerId);
            // Retrying storage only replaces the exact reader. Credential and
            // Home transitions still retire the invocation they withdrew.
            const lifetime = invalidate(retryServerId, RESOLVING_ENTRY, true);
            void resolveBinding(retryServerId, lifetime);
        });

        return () => {
            unsubscribe();
            unsubscribeRetry();
            const committedHomes = committedHomesRef.current;
            for (const serverId of trackedServerIds) {
                if (!mountedRef.current || !committedHomes?.has(serverId)
                    || committedHomes.get(serverId) !== credentialTargets.get(serverId)) invalidate(serverId, null);
            }
        };
        // The exact lookup targets identify the Home set. Credentials themselves
        // still retire through their canonical mutation subscription.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [credentialTargetsKey, embedScopeRevision, synchronousScope]);

    return synchronousScope ? embedEntries : entries;
}

const SESSION_PROJECTION_LIFECYCLE: ServerCredentialAccountScopeProjectionLifecycle = {
    beforeBinding(binding) {
        prepareSessionListAccountScope(binding.scope);
    },
};

/** Cancellable bindings for the existing Session/Search projection consumers. */
export function useServerCredentialAccountScopes(
    serverIds: readonly (string | null | undefined)[],
): ReadonlyMap<string, ServerCredentialAccountScopeBinding> {
    const entries = useCredentialScopeEntries(serverIds, SESSION_PROJECTION_LIFECYCLE);
    return React.useMemo(() => boundScopeEntries(entries), [entries]);
}

function boundScopeEntries(entries: ReadonlyMap<string, ScopeEntry>): ReadonlyMap<string, ServerCredentialAccountScopeBinding> {
    const bindings = new Map<string, ServerCredentialAccountScopeBinding>();
    for (const [serverId, entry] of entries) {
        if ('binding' in entry && entry.binding) bindings.set(serverId, entry.binding);
    }
    // Resolution-only transitions do not change an empty authority projection.
    return bindings.size === 0 ? EMPTY_SCOPE_BINDINGS : bindings;
}

/** Exact Home credential lifetimes without Session-projection cleanup effects. */
export function useServerCredentialAccountScopeBindings(
    serverIds: readonly (string | null | undefined)[],
): ReadonlyMap<string, ServerCredentialAccountScopeBinding> {
    const entries = useCredentialScopeEntries(serverIds);
    return React.useMemo(() => {
        return boundScopeEntries(entries);
    }, [entries]);
}

/** Identity and current authority together, for multi-Home projections with terminal signed-out states. */
export function useServerCredentialAccountScopeStates(
    serverIds: readonly (string | null | undefined)[],
): ReadonlyMap<string, ServerCredentialAccountScopeBindingState> {
    const inherited = React.useContext(InheritedServerCredentialAccountScopeContext);
    const remaining = inherited ? serverIds.filter(id => normalizeCredentialScopeServerId(id) !== inherited.serverId) : serverIds;
    const shared = inherited && remaining.length < serverIds.length ? inherited : null;
    const entries = useCredentialScopeEntries(remaining);
    return React.useMemo(() => {
        const states = new Map<string, ServerCredentialAccountScopeBindingState>();
        for (const [serverId, entry] of entries) {
            if (shared && shared.serverId < serverId && !states.has(shared.serverId)) {
                states.set(shared.serverId, shared.state);
            }
            states.set(serverId, {
                resolution: entry.resolution,
                binding: 'binding' in entry ? entry.binding ?? null : null,
            });
        }
        if (shared && !states.has(shared.serverId)) states.set(shared.serverId, shared.state);
        return states;
    }, [entries, shared]);
}

/** Exact Home identity states without Session projection side effects. */
export function useServerCredentialAccountScopeResolutions(
    serverIds: readonly (string | null | undefined)[],
    projectionLifecycle?: ServerCredentialAccountScopeProjectionLifecycle,
): ReadonlyMap<string, ServerCredentialAccountScopeResolution> {
    const entries = useCredentialScopeEntries(serverIds, projectionLifecycle);
    return React.useMemo(() => new Map(
        [...entries].map(([serverId, entry]) => [serverId, entry.resolution] as const),
    ), [entries]);
}

export function useServerCredentialAccountScopeResolution(
    serverId: string | null | undefined,
): ServerCredentialAccountScopeResolution {
    return useServerCredentialAccountScopeBinding(serverId).resolution;
}

export type ServerCredentialAccountScopeBindingState = Readonly<{
    resolution: ServerCredentialAccountScopeResolution;
    /**
     * The exact credential lifetime while it is current; `null` before it is bound and while a
     * profile refresh re-checks it. A surface that must act only for the Account it showed (a
     * destructive confirmation) captures this and checks `isCurrent()` before acting.
     */
    binding: ServerCredentialAccountScopeBinding | null;
}>;

/** One exact Home's identity state together with its current credential lifetime, from one resolution. */
export function useServerCredentialAccountScopeBinding(
    serverId: string | null | undefined,
    projectionLifecycle?: ServerCredentialAccountScopeProjectionLifecycle,
): ServerCredentialAccountScopeBindingState {
    const normalized = normalizeCredentialScopeServerId(serverId);
    // A reader below a scope that already resolves this Home shares that resolution (and its lifetime)
    // instead of reading the credential again. A projection lifecycle keeps its own observed resolution.
    const inheritedScope = React.useContext(InheritedServerCredentialAccountScopeContext);
    const inherited = !projectionLifecycle && normalized && inheritedScope?.serverId === normalized ? inheritedScope.state : null;
    const inherits = inherited !== null;
    const requested = React.useMemo(() => (normalized && !inherits ? [normalized] : []), [inherits, normalized]);
    const entries = useCredentialScopeEntries(requested, projectionLifecycle);
    const entry = normalized ? entries.get(normalized) : undefined;
    const own = React.useMemo(() => {
        if (!normalized) return Object.freeze({ resolution: UNKNOWN_HOME, binding: null });
        if (!entry) return Object.freeze({ resolution: RESOLVING, binding: null });
        return Object.freeze({
            resolution: entry.resolution,
            binding: 'binding' in entry ? entry.binding ?? null : null,
        });
    }, [entry, normalized]);
    return inherited ?? own;
}

export type ServerCredentialAccountScopeDisplayState = ServerCredentialAccountScopeBindingState & Readonly<{
    /**
     * The lifetime a surface holding unsent state keeps showing. It is `binding` while current authority exists,
     * and the last shown lifetime only while a credential recheck is still resolving or has settled to that same
     * verified Account. It is display identity, never authority: after withdrawal `isCurrent()` is false and
     * every read, write and action refuses through it. A different-Account, signed-out, unavailable or
     * unknown-Home settlement yields `null`, so the surface retires and its state is never shown to them.
     */
    displayBinding: ServerAccountScopeLifetime | null;
}>;

/** One exact Home's identity, plus the display lifetime that carries unsent editor state through a same-Account recheck. */
export function useServerCredentialAccountScopeDisplayBinding(
    serverId: string | null | undefined,
): ServerCredentialAccountScopeDisplayState {
    const state = useServerCredentialAccountScopeBinding(serverId);
    const normalized = normalizeCredentialScopeServerId(serverId);
    const lastBinding = React.useRef<ServerAccountScopeLifetime | null>(null);
    const { binding, resolution } = state;
    const retained = lastBinding.current;
    const displayBinding = binding ?? (retained !== null && (resolution.kind === 'resolving'
        ? retained.scope.serverId === normalized
        : resolution.kind === 'bound' && areServerAccountScopesEqual(retained.scope, resolution.scope)) ? retained : null);
    lastBinding.current = displayBinding;
    return React.useMemo(() => Object.freeze({ ...state, displayBinding }), [state, displayBinding]);
}

/**
 * The display binding for a surface whose unsent state lives in a hook that outlives what it shows (an Add
 * draft or a decision sheet captured at open). It is pinned to the Account it first showed: a different
 * Account, or a settlement that withdraws that Account, ends the display for good, so the state is never shown
 * to anyone else, even when the first Account later returns. `binding` is `null` once ended.
 */
export function usePinnedServerCredentialAccountScopeDisplayBinding(
    serverId: string | null | undefined,
): ServerCredentialAccountScopeDisplayState {
    const state = useServerCredentialAccountScopeDisplayBinding(serverId);
    const normalized = normalizeCredentialScopeServerId(serverId);
    const pin = React.useRef<{ serverId: string | null; scope: ServerAccountScope | null; ended: boolean }>(
        { serverId: normalized, scope: null, ended: false });
    if (pin.current.serverId !== normalized) pin.current = { serverId: normalized, scope: null, ended: false };
    const shown = state.displayBinding;
    if (!pin.current.ended) {
        if (shown === null) pin.current.ended = pin.current.scope !== null;
        else if (pin.current.scope === null) pin.current.scope = shown.scope;
        else pin.current.ended = !areServerAccountScopesEqual(pin.current.scope, shown.scope);
    }
    const ended = pin.current.ended;
    return React.useMemo(() => ended ? Object.freeze({ ...state, binding: null, displayBinding: null }) : state, [ended, state]);
}

const InheritedServerCredentialAccountScopeContext = React.createContext<Readonly<{
    serverId: string;
    state: ServerCredentialAccountScopeBindingState;
}> | null>(null);

/**
 * Publishes one Home's already-resolved credential state to the readers below it (a Session
 * destination's Board, approvals, plugin and hosted-HTML runtimes), so they share its one resolution.
 */
export function ServerCredentialAccountScopeBindingProvider(props: React.PropsWithChildren<Readonly<{
    serverId: string | null;
    state: ServerCredentialAccountScopeBindingState;
}>>): React.ReactElement {
    const serverId = normalizeCredentialScopeServerId(props.serverId);
    const value = React.useMemo(() => serverId ? { serverId, state: props.state } : null, [props.state, serverId]);
    return React.createElement(InheritedServerCredentialAccountScopeContext.Provider, { value }, props.children);
}
