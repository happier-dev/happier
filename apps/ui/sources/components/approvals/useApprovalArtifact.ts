import { readServerUnreachableFetchCode, SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { isAccountCurrentnessEntityIdV1 } from '@happier-dev/protocol/changes';
import * as React from 'react';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ArtifactAccessGrantsListResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { useArtifact } from '@/sync/domains/state/storage';
import { useActiveServerAccountScope, useRetainArtifactBodies } from '@/sync/store/hooks';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveServerProfileForPortableIdentity,
} from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { createArtifactAccessApi } from '@/sync/api/artifacts/apiArtifacts';
import { useDestinationPresentationSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { useApprovalAutomaticChecksPresentation } from './useApprovalAutomaticChecksPresentation';

function parseApprovalArtifact(artifact: DecryptedArtifact | null) {
    // A retained encrypted Artifact is intentionally readable only as a locked
    // structural row. Its body cannot be header-validated until the canonical
    // encryption owner opens it, so preserve it for the screen's locked-state
    // presentation instead of reclassifying it as malformed/missing.
    if (!artifact || artifact.isDecrypted === false) return null;
    return typeof artifact.body === 'string'
        ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) ?? undefined
        : undefined;
}

function hasCompatibleApprovalArtifact(
    artifact: DecryptedArtifact | null,
    parsed: ReturnType<typeof parseApprovalArtifact>,
    expectedServerIdentityId: string | null,
    /** The caller addressed this Home by its portable identity, not a device-local profile id. */
    requestedByPortableIdentity: boolean,
): boolean {
    if (!artifact || parsed === null) return true;
    if (parsed === undefined) return false;
    if (parsed.family !== 'built_in' || parsed.request.v !== 2) return true;
    const headerServerIdentityId = typeof artifact.header?.serverIdentityId === 'string'
        ? artifact.header.serverIdentityId
        : '';
    const bodyServerIdentityId = parsed.request.executionOriginV1.serverIdentityId ?? '';
    if (headerServerIdentityId !== bodyServerIdentityId) return false;
    // Only a Home-signed external invocation records a portable identity. A present-user
    // approval admitted on this Home declares none, so a link that addressed the Home by
    // its portable identity fails closed while an exact local-profile read stays readable.
    if (!headerServerIdentityId) return !requestedByPortableIdentity;
    return !expectedServerIdentityId || headerServerIdentityId === expectedServerIdentityId;
}

export type ApprovalArtifactRead = Readonly<{
    artifactId: string;
    artifact: DecryptedArtifact | null;
    invalidArtifact: boolean;
}>;

const subscribeNothing = () => () => {};
const readPresented = () => true;
const EMPTY_STRING_LIST: readonly string[] = Object.freeze([]);
const NOOP_APPROVAL_REFRESH = async (): Promise<DecryptedArtifact | null | undefined> => undefined;
const IDLE_AUTOMATIC_CHECKS_INPUT = Object.freeze({
    request: null,
    serverId: null,
    artifactId: '',
    accessGrants: null,
    unavailable: false,
    scope: null,
});

/** One exact-Home approval reader for the detail screen and its originating form. */
export function useApprovalArtifact(input: Readonly<{
    artifactId: string | null;
    serverId: string | null;
    scope?: ServerAccountScope;
    /** A mounted Action still owns its result while Inbox review has focus. */
    observeWhileUnfocused?: boolean;
    /** Deliver a verified exact-Home read while the mounted origin is suspended. */
    onArtifactRead?: (read: ApprovalArtifactRead) => void;
    /** The detail page names requester/decider Accounts from this Artifact's direct-grant roster. */
    includeAccountActorRoster?: boolean;
}>) {
    const hasApproval = input.artifactId !== null;
    const requestedServerIdentifier = input.serverId?.trim() || null;
    const serverProfilesGeneration = useServerProfilesGeneration(hasApproval);
    const lastResolvedServerTargetRef = React.useRef<Readonly<{
        identifier: string;
        serverId: string | null;
        serverIdentityId: string | null;
        portable: boolean;
        unresolved: boolean;
    }> | null>(null);
    // Refresh the mapping on the first demanded render, before the subscription resumes.
    const requestedServerTarget = React.useMemo(() => {
        if (!requestedServerIdentifier) return null;
        if (!hasApproval) {
            const retained = lastResolvedServerTargetRef.current;
            if (retained && retained.identifier === requestedServerIdentifier) {
                return retained;
            }
            return null;
        }

        // Current V2 links carry the portable Home identity so another device
        // can resolve its own local profile before the encrypted body is read.
        const portable = resolveServerProfileForPortableIdentity(requestedServerIdentifier);
        if (portable.kind === 'resolved') {
            const resolved = {
                identifier: requestedServerIdentifier,
                serverId: portable.profile.id,
                serverIdentityId: portable.serverIdentityId,
                portable: true,
                unresolved: false,
            } as const;
            lastResolvedServerTargetRef.current = resolved;
            return resolved;
        }

        // Retained links may carry a pre-adoption local id. The profile owner
        // resolves its established aliases without treating unknown ids as Home identities.
        const local = getServerProfileById(requestedServerIdentifier);
        if (!local) {
            const resolved = {
                identifier: requestedServerIdentifier,
                serverId: null,
                serverIdentityId: null,
                portable: false,
                unresolved: true,
            } as const;
            lastResolvedServerTargetRef.current = resolved;
            return resolved;
        }
        const resolved = {
            identifier: requestedServerIdentifier,
            serverId: local.id,
            serverIdentityId: local.serverIdentityId?.trim() || null,
            portable: false,
            unresolved: false,
        } as const;
        lastResolvedServerTargetRef.current = resolved;
        return resolved;
    }, [requestedServerIdentifier, serverProfilesGeneration, hasApproval]);
    const requestedServerIdentityId = requestedServerTarget?.serverIdentityId ?? null;
    const unresolvedServer = requestedServerTarget?.unresolved === true;
    const activeScope = useActiveServerAccountScope(undefined, hasApproval);
    // Fetch, retained result and receipt observation share this exact Home.
    // An unresolved explicit link must never fall back to the active Home.
    const serverId = unresolvedServer
        ? null
        : requestedServerTarget?.serverId ?? (!hasApproval ? requestedServerIdentifier : null) ?? activeScope?.serverId ?? null;
    const { artifactId, onArtifactRead } = input;
    // Mounted Action writers hold this reader before requesting an approval.
    const presentation = useDestinationPresentationSignal();
    const followsPresentation = artifactId !== null && input.observeWhileUnfocused !== true;
    const presented = React.useSyncExternalStore(
        followsPresentation ? presentation.subscribe : subscribeNothing,
        followsPresentation ? presentation.get : readPresented,
        followsPresentation ? presentation.get : readPresented,
    );
    const observing = presented || input.observeWhileUnfocused === true;
    const resolution = useServerCredentialAccountScopeResolution(artifactId ? serverId : null);
    const scopeMatches = input.scope === undefined || (resolution.kind === 'bound'
        && areServerAccountScopesEqual(resolution.scope, input.scope));
    // Mounted Action writers have no approval until requested; they need no Home health projection.
    const relevantHomeIds = React.useMemo(() => artifactId && serverId ? [serverId] : EMPTY_STRING_LIST, [artifactId, serverId]);
    const homeUnreachable = useFailureExplainedByUnreachableHome(relevantHomeIds);
    const local = useArtifact(artifactId);
    // Socket updates can publish the terminal header before this reader has the
    // matching decrypted body. That newer revision must restart the exact-Home
    // fetch; otherwise `fetched` remains the earlier open request forever and
    // every mounted Action continuation waits despite observing the right id.
    const headerOnlyLocalRevision = local
        && local.isDecrypted !== false
        && typeof local.body !== 'string'
            ? JSON.stringify([local.headerVersion, local.bodyVersion, local.updatedAt])
            : null;
    const observedHeaderOnlyRevision = React.useRef<string | null>(null);
    // The local store row belongs to the active Home. An unresolvable Home is not
    // the active Home merely because it has no local profile id.
    const localMatches = scopeMatches && !unresolvedServer
        && resolution.kind === 'bound' && areServerAccountScopesEqual(activeScope, resolution.scope);
    const retainedArtifactIds = React.useMemo(
        () => artifactId && localMatches && observing ? [artifactId] : EMPTY_STRING_LIST,
        [artifactId, localMatches, observing],
    );
    useRetainArtifactBodies(retainedArtifactIds, hasApproval ? serverId : null);
    const [loaded, setLoaded] = React.useState<Readonly<{
        artifactId: string;
        serverId: string | null;
        resolution: typeof resolution;
        artifact: DecryptedArtifact | null;
        parsed: ReturnType<typeof parseApprovalArtifact>;
        accessGrants: ArtifactAccessGrantsListResponseV1 | null;
        invalidArtifact: boolean;
    }> | null>(null);
    const [loading, setLoading] = React.useState(false);
    const loadKey = `${artifactId ?? ''}:${serverId ?? ''}:${resolution.kind}:${resolution.kind === 'bound' ? `${resolution.scope.serverId}:${resolution.scope.accountId}` : ''}`;
    const [readFailure, setReadFailure] = React.useState<Readonly<{ key: string; code: string | null }> | null>(null);
    const failure = readFailure?.key === loadKey ? readFailure : null;
    const transportUnavailable = failure?.code === SERVER_UNREACHABLE_ERROR_CODE;
    const pending = React.useRef<AbortController | null>(null);
    const pendingPromise = React.useRef<Readonly<{
        key: string;
        promise: Promise<DecryptedArtifact | null | undefined>;
    }> | null>(null);
    const loadedRef = React.useRef(loaded);
    loadedRef.current = loaded;
    const currentLoad = loaded?.artifactId === artifactId && loaded.serverId === serverId && loaded.resolution === resolution
        ? loaded : null;
    const fetched = currentLoad?.artifact ?? null;
    const fetchedInvalid = currentLoad?.invalidArtifact ?? false;
    const accessGrants = currentLoad?.accessGrants ?? null;
    // Socket updates are applied to the canonical artifact store while this
    // screen is open. Prefer a newer local projection so a terminal decision
    // cannot be hidden by the initial GET response.
    const requestedByPortableIdentity = requestedServerTarget?.portable === true;
    const scopedLocal = localMatches ? local : null;
    const parsedLocal = React.useMemo(() => parseApprovalArtifact(scopedLocal), [scopedLocal]);
    const compatibleFetched = hasCompatibleApprovalArtifact(
        fetched,
        currentLoad?.parsed,
        requestedServerIdentityId,
        requestedByPortableIdentity,
    ) ? fetched : null;
    const compatibleLocal = hasCompatibleApprovalArtifact(
        scopedLocal,
        parsedLocal,
        requestedServerIdentityId,
        requestedByPortableIdentity,
    ) ? scopedLocal : null;
    // HTTP acknowledgements carry storage revisions but use the device clock
    // for updatedAt. Equal/skewed clocks must not conceal a terminal revision.
    // Header and body advance independently; never prefer a crossed/older pair.
    const localRevisionIsNewer = compatibleLocal && compatibleFetched
        && compatibleLocal.headerVersion >= compatibleFetched.headerVersion
        && typeof compatibleLocal.bodyVersion === 'number'
        && typeof compatibleFetched.bodyVersion === 'number'
        && compatibleLocal.bodyVersion >= compatibleFetched.bodyVersion
        && (compatibleLocal.headerVersion > compatibleFetched.headerVersion
            || compatibleLocal.bodyVersion > compatibleFetched.bodyVersion);
    const localTimestampIsNewer = compatibleLocal && compatibleFetched
        && compatibleLocal.headerVersion === compatibleFetched.headerVersion
        && compatibleLocal.bodyVersion === compatibleFetched.bodyVersion
        && compatibleLocal.updatedAt > compatibleFetched.updatedAt;
    const candidate = !scopeMatches ? null : compatibleFetched && localMatches && compatibleLocal && (localRevisionIsNewer || localTimestampIsNewer)
        ? compatibleLocal
        : compatibleFetched ?? (localMatches ? compatibleLocal : null);
    const matched = !candidate ? null : candidate === compatibleLocal ? parsedLocal : currentLoad?.parsed;
    // A failed exact read preserves facts only for a transport failure with a verified body.
    const artifact = failure && (!transportUnavailable || !matched) ? null : candidate;
    const automaticConsentRequest = !artifact ? null : matched?.family === 'target_action' ? matched.request
        : matched?.family === 'built_in' && matched.request.v === 2 ? matched.request : null;
    // A store row may legitimately be header-only while the encrypted body is
    // still loading. Only a completed exact-Home fetch can classify an Artifact
    // as structurally incompatible; absence and transport failure stay retryable.
    const invalidArtifact = fetchedInvalid;
    // A refused request whose header and body agree (it parsed) still says which Home asked. When this device has no
    // profile for that Home, the refusal is the Home being unavailable here, not a failed load.
    const refused = fetchedInvalid && currentLoad?.parsed?.family === 'built_in' ? currentLoad.parsed.request : null;
    const refusedHomeIdentityId = refused?.v === 2 ? refused.executionOriginV1.serverIdentityId ?? null : null;
    const askingHomeMissing = React.useMemo(() => refusedHomeIdentityId !== null
        && resolveServerProfileForPortableIdentity(refusedHomeIdentityId).kind === 'missing',
    // The saved Homes are read through their generation, so adding the asking Home clears this.
    [refusedHomeIdentityId, serverProfilesGeneration]);
    const readNotCurrent = React.useRef(false);
    readNotCurrent.current = failure !== null || artifact === null || (input.includeAccountActorRoster === true && accessGrants === null);
    const runRefresh = React.useCallback(async (options?: Readonly<{ fresh?: true; joinInFlight?: true; reuseLoadedAccessGrants?: true }>) => {
        const fresh = options?.fresh === true;
        if (!fresh && options?.joinInFlight === true && pendingPromise.current?.key === loadKey) {
            return await pendingPromise.current.promise;
        }
        if (!fresh) {
            pending.current?.abort();
            pendingPromise.current = null;
        }
        if (!artifactId || !serverId || unresolvedServer || !scopeMatches || resolution.kind !== 'bound') {
            if (!fresh) {
                pending.current = null;
                setLoading(false);
            }
            return;
        }
        // A decision receipt read must survive background projection refreshes for the same approval.
        const controller = fresh ? null : new AbortController();
        if (controller) {
            pending.current = controller;
            setLoading(true);
        }
        const existingGrants = !fresh
            && options?.reuseLoadedAccessGrants === true
            && loadedRef.current?.artifactId === artifactId
            && loadedRef.current.serverId === serverId
            && loadedRef.current.resolution === resolution
            ? loadedRef.current.accessGrants
            : null;
        const run = (async () => {
            try {
                const result = await (async () => {
                    const context = await captureLazyActionAccountContext(serverId, controller?.signal, undefined, resolution.scope);
                    try {
                        if (resolution.kind !== 'bound' || context.accountId !== resolution.scope.accountId) return null;
                        if (input.scope && context.accountId !== input.scope.accountId) return null;
                        const accessApi = createArtifactAccessApi(context.credentials, {
                            request: context.request,
                            readTransport: context.readTransport,
                            serverId: context.serverId,
                        });
                        const [full, grants] = await Promise.all([
                            context.fetchArtifact(artifactId, options),
                            input.includeAccountActorRoster
                                ? existingGrants !== null
                                    ? Promise.resolve(existingGrants)
                                    : accessApi.list({ artifactId }, controller?.signal).catch(() => null)
                                : Promise.resolve(null),
                        ]);
                        context.assertCurrent();
                        return { full, grants };
                    } finally { context.dispose(); }
                })();
                if (controller?.signal.aborted) return;
                const full = result?.full ?? null;
                const parsed = parseApprovalArtifact(full);
                const compatible = hasCompatibleApprovalArtifact(
                    full,
                    parsed,
                    requestedServerIdentityId,
                    requestedByPortableIdentity,
                );
                if (fresh) {
                    if (!full || !compatible) return null;
                    pending.current?.abort();
                    pending.current = null;
                    pendingPromise.current = null;
                    setLoading(false);
                }
                const observed = { artifactId, artifact: compatible ? full : null, invalidArtifact: Boolean(full && !compatible) };
                setLoaded({ ...observed, parsed, serverId, resolution, accessGrants: compatible ? result?.grants ?? null : null });
                setReadFailure(!full || !compatible ? {
                    key: loadKey,
                    code: result?.full === null ? 'artifact_not_found' : null,
                } : null);
                if (controller && full) onArtifactRead?.(observed);
                return observed.artifact;
            } catch (failure) {
                if (controller && !controller.signal.aborted) {
                    const code = isDemoUnavailable(failure) ? DEMO_UNAVAILABLE : readServerUnreachableFetchCode(failure);
                    setReadFailure({ key: loadKey, code });
                }
            } finally {
                // An aborted read can still be the last one: losing Home authority
                // must settle it, while an older read cannot settle its replacement.
                if (controller && pending.current === controller) {
                    pending.current = null;
                    pendingPromise.current = null;
                    setLoading(false);
                }
            }
        })();
        if (controller) {
            pendingPromise.current = { key: loadKey, promise: run };
        }
        return await run;
    }, [artifactId, input.includeAccountActorRoster, input.scope, loadKey, onArtifactRead, requestedByPortableIdentity, requestedServerIdentityId, resolution, scopeMatches, serverId, unresolvedServer]);
    const refresh = hasApproval ? runRefresh : NOOP_APPROVAL_REFRESH;
    React.useEffect(() => {
        observedHeaderOnlyRevision.current = headerOnlyLocalRevision;
        // Binding the active Home must not create new demand for retained content,
        // especially a locked row whose absent body is not a hydration request.
        if (observing && artifactId && (requestedServerIdentifier || (local?.body == null && local?.isDecrypted !== false))) void refresh();
        return () => {
            pending.current?.abort();
            pendingPromise.current = null;
        };
        // Scope/focus creates initial demand; later header observations are owned below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [artifactId, observing, refresh, requestedServerIdentifier]);
    React.useEffect(() => {
        // Completing hydration removes the header-only projection; it is not
        // another demand. A genuinely new header revision still needs its body.
        if (headerOnlyLocalRevision === null || observedHeaderOnlyRevision.current === headerOnlyLocalRevision) return;
        observedHeaderOnlyRevision.current = headerOnlyLocalRevision;
        if (observing && artifactId) void refresh({ reuseLoadedAccessGrants: true });
    }, [artifactId, headerOnlyLocalRevision, observing, refresh]);
    React.useEffect(() => {
        if (!observing || !artifactId || !serverId || resolution.kind !== 'bound') return;
        // A concurrently observed Home intentionally cannot publish its Artifact
        // into the focused Home's store. Its existing content-free wake instead
        // invalidates this mounted exact-Home reader through the same fetch owner.
        return subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
            const includesAccountCurrentness = event.entityIds?.some(isAccountCurrentnessEntityIdV1) === true;
            if (event.entityIds !== undefined && !event.entityIds.includes(artifactId) && !includesAccountCurrentness) return;
            const artifactOnlyWake = !includesAccountCurrentness
                && event.changeKinds?.length === 1
                && event.changeKinds[0] === 'artifact';
            void refresh(artifactOnlyWake ? { reuseLoadedAccessGrants: true } : undefined);
        }, { includeCatchUpPending: 'recovery', reconnect: { readNotCurrent: () => readNotCurrent.current } });
    }, [artifactId, observing, refresh, resolution, serverId]);
    // Why this Home can't serve the request, decided once: every surface that names or withholds reads it.
    const homeUnavailableReason = !artifactId ? null
        : unresolvedServer || askingHomeMissing ? 'unknown' as const
        : serverId && resolution.kind === 'signed_out' ? 'signed_out' as const
        : !scopeMatches || (serverId && resolution.kind === 'unknown_home') ? 'unknown' as const
        : transportUnavailable || homeUnreachable || (serverId && resolution.kind === 'unavailable') ? 'unreachable' as const : null;
    const homeUnavailable = homeUnavailableReason !== null;
    const automaticChecksPresentation = useApprovalAutomaticChecksPresentation(
        hasApproval
            ? {
                request: automaticConsentRequest,
                serverId: automaticConsentRequest ? serverId : null,
                artifactId: artifactId ?? '',
                accessGrants,
                unavailable: homeUnavailable,
                scope: resolution.kind === 'bound' ? resolution.scope : null,
            }
            : IDLE_AUTOMATIC_CHECKS_INPUT,
    );
    return {
        artifact,
        serverId,
        accessGrants,
        ...automaticChecksPresentation,
        isLoading: observing && !homeUnavailable && !artifact && Boolean(artifactId) && (loading || (serverId !== null && resolution.kind === 'resolving')),
        homeUnavailable,
        homeUnavailableReason,
        // Only an unreachable Home keeps showing what was already read; every other cause withholds the request.
        error: Boolean(artifactId) && ((failure !== null && !transportUnavailable)
            || (homeUnavailable && (homeUnavailableReason !== 'unreachable' || !artifact))),
        errorCode: failure?.code ?? null,
        invalidArtifact,
        refresh,
    };
}
