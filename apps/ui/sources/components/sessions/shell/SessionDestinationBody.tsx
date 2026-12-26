import * as React from 'react';
import { DestinationBodyLoading } from '@/components/appShell/workspace/DestinationBodyLoading';
import { useDestinationParams, useDestinationFocus, useDestinationVisibility, useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { useAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { createSessionScmReviewDetailsTab } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { SessionInvalidLinkFallback } from '@/components/sessions/shell/SessionInvalidLinkFallback';
import { TranscriptSameSessionHandoffProvider } from '@/components/sessions/transcript/viewport/lifecycle/transcriptSameSessionHandoff';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { SessionCockpitShell } from '@/components/workspaceCockpit/session/SessionCockpitShell';
import { preloadSessionView } from '@/components/sessions/shell/SessionViewHost';
import {
    isSessionDetailsWorkspacePath,
    resolveSessionMobileSurfaceIntent,
    shouldUseSessionCockpitExperience,
} from '@/components/workspaceCockpit/session/sessionCockpitState';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import { getTempData } from '@/utils/sessions/tempDataStore';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionRouteAuthRecoveryState } from '@/hooks/session/sessionRouteAuthRecovery';
import { SessionRouteHydrationPublication, useReadSessionRouteHydration } from '@/hooks/session/useHydrateSessionForRoute';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import {
    useActiveServerAccountScope,
    useEndpointConnectivity,
    useSessionLastMobileSurface,
    useSyncError,
} from '@/sync/domains/state/storage';
import { markSessionRouteEnteredForSessionUiTelemetry } from '@/sync/runtime/performance/sessionUiTelemetry';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionTerminalAvailability } from '@/components/sessions/terminal/useSessionTerminalAvailability';
import { AtmosphereSurfaceFrame } from '@/components/atmosphere/AtmosphereSurfaceFrame';
import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { selectSessionViewShellSessionForRouteState } from '@/components/sessions/shell/sessionViewStableSession';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { readPromptLinkOffer, readPromptLinkTextParam } from '@/components/appShell/workspace/promptLinkParams';
import { SessionPromptLinkOfferContext } from '@/components/sessions/composerBanners/PromptLinkComposerBanner';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';

type InitialMobileSurfaceHintCache = Readonly<{
    sessionId: string;
    routeServerId: string | null;
    activeServerId: string | null;
    activeScopeKey: string | null;
    explicitMobileSurfaceHint: string | null;
    persistedSurface: string | null;
}>;

function useInitialMobileSurfaceHint(
    sessionId: string,
    routeServerId: string | null,
    explicitMobileSurfaceHint: string | null,
    activeServerId: string | null,
    activeScope: ServerAccountScope | null,
    persistedMobileSurface: string | null,
): string | null {
    const cacheRef = React.useRef<InitialMobileSurfaceHintCache | null>(null);
    const cached = cacheRef.current;
    const activeScopeKey = activeScope ? serverAccountScopeKeySuffix(activeScope) : null;
    if (
        !cached
        || cached.sessionId !== sessionId
        || cached.routeServerId !== routeServerId
        || cached.activeServerId !== activeServerId
        || cached.activeScopeKey !== activeScopeKey
        || cached.explicitMobileSurfaceHint !== explicitMobileSurfaceHint
    ) {
        cacheRef.current = {
            sessionId,
            routeServerId,
            activeServerId,
            activeScopeKey,
            explicitMobileSurfaceHint,
            // The storage hook is the only session-selection reader/migrator.
            // Keep this route cache's incumbent snapshot behavior so a live
            // setting write cannot remount the currently focused cockpit tab.
            persistedSurface: explicitMobileSurfaceHint ?? persistedMobileSurface,
        };
    }
    return cacheRef.current?.persistedSurface ?? null;
}


const EMPTY_SESSION_CACHE_SCOPE = Object.freeze({});
const selectSessionCacheFalse = () => false;

/** The two pane facts that choose the phone surface; the rest of the pane (a side tab's state, sizes) is not read here. */
const selectSessionSurfaceFacts = (scope: PaneScopeState | null) => ({
    activeRightTabId: scope?.right?.activeTabId,
    detailsTargetPresent: scope ? buildDetailsWorkspaceStateView(scope.details).tabs.length > 0 : false,
});

/** Focus and visibility are read here, in the leaf that draws them: a tab switch does not render the body. */
function SessionLoadingAtmosphere(props: Readonly<{ address: SessionAddress }>) {
    const focused = useDestinationFocus();
    const visible = useDestinationVisibility();
    return <AtmosphereSurfaceFrame surface={{ session: props.address }} session focused={focused} visible={visible}>
        <DestinationBodyLoading routeServerId={props.address.serverId} />
    </AtmosphereSurfaceFrame>;
}

type SessionDestinationBodyProps = Readonly<{
    messageTarget?: Readonly<{ routeMessageId: string; seq: number }>;
}>;

type SessionDestinationParams = {
        id?: string | string[];
        serverId?: string | string[];
        mobileSurface?: string | string[];
        workspacePathname?: string;
        jumpSeq?: string | string[];
        right?: string | string[];
        bottom?: string | string[];
        details?: string | string[];
        path?: string | string[];
        sha?: string | string[];
        recoveryDataId?: string | string[];
        prompt?: string | string[];
};

export function SessionDestinationBody(props: SessionDestinationBodyProps = {}) {
    const params = useDestinationParams<SessionDestinationParams>();
    const routeScope = React.useMemo(() => createSessionRouteServerScope(params as Record<string, unknown>), [params]);
    const activeServerSnapshot = useActiveServerSnapshot();
    const addressedHome = normalizeSessionId(params.id) && routeScope.serverId
        && !areServerProfileIdentifiersEquivalent(routeScope.serverId, activeServerSnapshot.serverId)
        ? routeScope.serverId : null;
    const account = useServerCredentialAccountScopeResolution(addressedHome);
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    // While the saved sign-in is still being read the Session shows its own loading, and an open one stays open.
    if (addressedHome && account.kind !== 'bound' && account.kind !== 'resolving') {
        return <UnboundSessionHomeScopeCard serverId={addressedHome} resolution={account} testIDPrefix="session-route" size="page"
            secondaryAction={{ label: t(phone ? 'session.backToMyWork' : 'common.back'), onPress: () => router.replace('/'), testID: 'session-route.back' }} />;
    }
    return <SessionDestinationContent {...props} params={params} routeScope={routeScope} activeServerSnapshot={activeServerSnapshot} />;
}

function SessionDestinationContent(props: SessionDestinationBodyProps & Readonly<{
    params: SessionDestinationParams;
    routeScope: ReturnType<typeof createSessionRouteServerScope>;
    activeServerSnapshot: ReturnType<typeof useActiveServerSnapshot>;
}>) {
    const instanceKey = useDestinationInstanceKey();
    const { params, routeScope, activeServerSnapshot } = props;
    const prompt = readPromptLinkTextParam(params);
    const promptLinkOffer = React.useMemo(() => readPromptLinkOffer({ prompt }, 'session'), [prompt]);
    const {
        id: sessionIdParam,
        mobileSurface: mobileSurfaceParam,
        jumpSeq: jumpSeqParam,
        recoveryDataId: recoveryDataIdParam,
    } = params;
    const sessionId = normalizeSessionId(sessionIdParam);
    const explicitMobileSurfaceHint = typeof mobileSurfaceParam === 'string'
        ? mobileSurfaceParam
        : Array.isArray(mobileSurfaceParam)
            ? (mobileSurfaceParam[0] ?? null)
            : null;
    const jumpSeqRaw = typeof jumpSeqParam === 'string'
        ? jumpSeqParam
        : Array.isArray(jumpSeqParam)
            ? (jumpSeqParam[0] ?? null)
            : null;
    const jumpSeqTrimmed = typeof jumpSeqRaw === 'string' ? jumpSeqRaw.trim() : '';
    const jumpSeqNum = jumpSeqTrimmed.length > 0 ? Number(jumpSeqTrimmed) : NaN;
    const jumpToSeq = props.messageTarget?.seq ?? (Number.isFinite(jumpSeqNum) && jumpSeqNum >= 0 ? Math.trunc(jumpSeqNum) : null);
    const routeServerId = routeScope.serverId ?? '';
    const recoveryDataId = typeof recoveryDataIdParam === 'string'
        ? recoveryDataIdParam
        : Array.isArray(recoveryDataIdParam)
            ? (recoveryDataIdParam[0] ?? '')
            : '';
    const recoverableAttachmentDrafts = React.useMemo(() => {
        const trimmedRecoveryDataId = recoveryDataId.trim();
        if (!trimmedRecoveryDataId) {
            return null;
        }

        const data = getTempData<{ attachmentDrafts?: readonly AttachmentDraft[] | null }>(trimmedRecoveryDataId);
        return Array.isArray(data?.attachmentDrafts) ? data.attachmentDrafts : null;
    }, [recoveryDataId]);
    const { cockpitEnabled } = useMobileWorkspaceExperienceState();
    const activeServerAccountScope = useActiveServerAccountScope();
    const persistedMobileSurface = useSessionLastMobileSurface(
        sessionId || null,
        routeServerId.trim() || null,
    );
    const initialMobileSurfaceHint = useInitialMobileSurfaceHint(
        sessionId,
        routeServerId.trim() || null,
        explicitMobileSurfaceHint,
        activeServerSnapshot.serverId,
        activeServerAccountScope,
        persistedMobileSurface,
    );
    const { sidebarTabAvailable: terminalTabAvailable } = useSessionTerminalAvailability(routeScope.serverId);
    const endpointConnectivity = useEndpointConnectivity();
    const syncError = useSyncError();

    const activeServerGeneration = activeServerSnapshot.generation;

    React.useLayoutEffect(() => {
        markSessionRouteEnteredForSessionUiTelemetry({ sessionId });
        // The view's chunk loads beside the route's first read rather than after the destination mounts.
        if (sessionId) preloadSessionView();
    }, [sessionId]);

    const routeHydrationState = useReadSessionRouteHydration(
        sessionId,
        `SessionRoute.ensureSessionVisible gen=${activeServerGeneration}`,
        routeScope.hydrationOptions,
    );
    const expectedSessionServerId = routeHydrationState.serverId ?? routeScope.serverId;
    // The exact read can admit a bare Session before the hosted URL publishes its Home.
    // Reveal Details in the same Home-qualified scope the Session pane driver mounts.
    const scopeId = createSessionPaneScopeId(sessionId, expectedSessionServerId, instanceKey);
    const { scopeState: surfaceFacts } = useAppPaneScope(scopeId, selectSessionSurfaceFacts);
    const dispatchPane = useAppPaneContext(value => value.dispatch);
    const revealDetails = isSessionDetailsWorkspacePath(params.workspacePathname);
    React.useLayoutEffect(() => {
        if (revealDetails && expectedSessionServerId) {
            dispatchPane({ type: 'revealDetailsWorkspace', scopeId, defaultTab: createSessionScmReviewDetailsTab() });
        }
    }, [dispatchPane, expectedSessionServerId, revealDetails, scopeId]);
    const routeSessionAddress = React.useMemo(() => normalizeSessionAddress(
        expectedSessionServerId ?? activeServerSnapshot.serverId, sessionId,
    ), [activeServerSnapshot.serverId, expectedSessionServerId, sessionId]);
    const promptLinkContext = React.useMemo(() => promptLinkOffer && routeSessionAddress
        ? { address: routeSessionAddress, offer: promptLinkOffer } : null, [promptLinkOffer, routeSessionAddress]);
    const sessionSurfaceKey = routeSessionAddress ? sessionAddressKey(routeSessionAddress) : null;
    // Companion has no feature of its own, so a Companion route hint claims the
    // Cockpit experience as soon as the route resolves to an exact Session
    // address; the Board content it presents stays behind `sessions.board`.
    const useCockpitExperience = shouldUseSessionCockpitExperience({
        cockpitEnabled,
        explicitSurface: explicitMobileSurfaceHint,
        companionAddressQualified: routeSessionAddress !== null,
    });
    const directSessionScope = React.useMemo(
        () => ({ sessions: sessionId ? [sessionId] : [] }),
        [sessionId],
    );
    const directSessionState = useStorage(
        React.useCallback(
            (state: StorageState): 'none' | 'missing' | 'unqualified' | 'cached' | 'mismatched' => {
                if (!sessionId) return 'none';
                const session = state.sessions[sessionId] ?? null;
                if (!session) return 'missing';
                const normalizedExpected = typeof expectedSessionServerId === 'string'
                    ? expectedSessionServerId.trim()
                    : '';
                if (!normalizedExpected) {
                    return selectSessionViewShellSessionForRouteState(state, sessionId, expectedSessionServerId)
                        ? 'cached'
                        : 'mismatched';
                }
                const sessionServerId = typeof (session as { serverId?: unknown }).serverId === 'string'
                    ? ((session as { serverId?: string }).serverId ?? '').trim()
                    : '';
                if (!sessionServerId) return 'unqualified';
                return selectSessionViewShellSessionForRouteState(state, sessionId, expectedSessionServerId)
                    ? 'cached'
                    : 'mismatched';
            },
            [sessionId, expectedSessionServerId],
        ),
        directSessionScope,
    );
    const needsFallbackSessionCache =
        (directSessionState === 'missing' || directSessionState === 'unqualified')
        && Boolean(expectedSessionServerId?.trim());
    const fallbackSessionCacheScope = React.useMemo(() => {
        if (!needsFallbackSessionCache) return EMPTY_SESSION_CACHE_SCOPE;
        const homeKeys = resolveSessionListHomeSubscriptionKeys(expectedSessionServerId);
        return {
            sessions: sessionId ? [sessionId] : [],
            sessionListRowsByServerId: homeKeys,
            sessionListIndexByServerId: homeKeys,
        };
    }, [needsFallbackSessionCache, sessionId, expectedSessionServerId]);
    const selectFallbackSessionCached = React.useCallback(
        (state: StorageState) => Boolean(selectSessionViewShellSessionForRouteState(
            state,
            sessionId,
            expectedSessionServerId,
        )),
        [sessionId, expectedSessionServerId],
    );
    const fallbackSessionCached = useStorage(
        needsFallbackSessionCache ? selectFallbackSessionCached : selectSessionCacheFalse,
        fallbackSessionCacheScope,
    );
    const sessionCached = directSessionState === 'cached' || fallbackSessionCached;
    const authRecoveryState = React.useMemo(() => {
        return resolveSessionRouteAuthRecoveryState({
            routeParams: params as Record<string, string | string[] | undefined>,
            activeServerId: activeServerSnapshot.serverId,
            endpointStatus: endpointConnectivity.status,
            syncError,
        });
    }, [activeServerSnapshot.serverId, endpointConnectivity.status, params, syncError]);
    const authRecoveryActive = Boolean(authRecoveryState.authSurfaceState);

    let body: React.ReactElement;
    if (!sessionId || routeSessionAddress === null || sessionSurfaceKey === null) {
        body = <SessionInvalidLinkFallback />;
    } else if (routeHydrationState.kind === 'loading' && !sessionCached && !authRecoveryActive) {
        // The route already supplies the atmosphere's address; Session detail is not a paint prerequisite.
        body = <SessionLoadingAtmosphere address={routeSessionAddress} />;
    } else {
        body = <TranscriptSameSessionHandoffProvider
            desiredExperience={useCockpitExperience ? 'cockpit' : 'classic'}
            sessionAddressKey={sessionSurfaceKey}
        >
            {(experience) => (
                <SessionPromptLinkOfferContext.Provider value={promptLinkContext}>
                    <SessionCockpitShell
                        experience={experience}
                        sessionId={sessionId}
                        scopeId={scopeId}
                        surface={resolveSessionMobileSurfaceIntent({
                            routeKind: revealDetails ? 'details' : 'index',
                            activeRightTabId: surfaceFacts.activeRightTabId,
                            detailsTargetPresent: surfaceFacts.detailsTargetPresent,
                            persistedSurface: props.messageTarget ? 'chat' : initialMobileSurfaceHint,
                            terminalTabAvailable,
                        })}
                        jumpToSeq={jumpToSeq}
                        jumpToMessageId={props.messageTarget?.routeMessageId}
                        initialAttachmentDrafts={recoverableAttachmentDrafts}
                        terminalTabAvailable={terminalTabAvailable}
                        routeServerId={routeServerId.trim() || undefined}
                        routeHydrationState={routeHydrationState}
                    />
                </SessionPromptLinkOfferContext.Provider>
            )}
        </TranscriptSameSessionHandoffProvider>;
    }
    return <>{body}<SessionRouteHydrationPublication hydration={routeHydrationState} /></>;
}
