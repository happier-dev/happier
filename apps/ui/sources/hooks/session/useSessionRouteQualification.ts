import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { useActiveRetainedSessionListQueryStates } from '@/components/sessions/shell/sessionListPaneRetention';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeResolutions } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isSessionRoutePathActive } from '@/sync/domains/session/sessionSurfaceVisibility';
import { useStorage } from '@/sync/domains/state/storage';
import { buildScopedSessionRouteHref, createSessionRouteServerScope, listSessionRouteHomeServerIds, readSessionRouteServerId } from './sessionRouteServerScope';

const NO_HOMES: readonly string[] = [];

type SessionRouteParams = Readonly<Record<string, string | string[] | undefined>>;

type SessionRouteDestination = Readonly<{ sessionId: string; suffix: string; query: SessionRouteParams }>;

export type SessionRouteQualification = Readonly<{
    sessionId: string;
    explicitServerId: string | null;
    resolvedServerId: string | null;
    /** What to ask the person when no sole Home is known: which of several candidates, or any saved Home. */
    homeQuestion: (SessionRouteDestination & (Readonly<{ candidateServerIds: readonly string[] }>
        | Readonly<{ homeChoice: 'unknown' }>)) | null;
    /**
     * Keep the page unmounted: the saved sign-ins are still being read, or they named the Home and only the
     * qualified address will tell the page about it.
     */
    awaitingHome: boolean;
    /** The Home-qualified href for this route, while it is current and a sole Home is known. */
    qualifiedHref: ReturnType<typeof buildScopedSessionRouteHref> | null;
}>;

/**
 * The one decision for a Session route's Home: an explicit `serverId`, else the sole Home known to hold
 * the Session, else the only Home the person is signed in to, else the person's choice (`homeQuestion`).
 * Focus never breaks a tie. Expo and hosted params can also include the leaf's path params.
 */
export function useSessionRouteQualification(input: Readonly<{
    params: SessionRouteParams;
    pathname: string;
    enabled: boolean;
}>): SessionRouteQualification {
    const sessionId = normalizeSessionId(input.params.id);
    const queryStates = useActiveRetainedSessionListQueryStates();
    const profilesGeneration = useServerProfilesGeneration();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the profile publication is the list's identity.
    const homeServerIds = React.useMemo(listSessionRouteHomeServerIds, [profilesGeneration]);
    const explicitServerId = readSessionRouteServerId(input.params);
    const routeStorageScope = React.useMemo(
        () => (explicitServerId !== null
            ? {}
            : {
                sessions: sessionId ? [sessionId] as const : [] as const,
                ordinarySessionListMembershipByServerId: true as const,
            }),
        [explicitServerId, sessionId],
    );
    const [knownServerId, ...candidateServerIds] = useStorage(useShallow((state) => {
        const scope = createSessionRouteServerScope(input.params, state, { queryStates, homeServerIds });
        return [scope.serverId, ...scope.candidateAddresses.map((address) => address.serverId)] as const;
    }), routeStorageScope);
    // A build saves its own Home beside the person's, so a saved Home without a sign-in is not a real choice.
    const possibleServerIds = knownServerId !== null || !sessionId ? NO_HOMES
        : candidateServerIds.length > 0 ? candidateServerIds : homeServerIds;
    // The sign-ins are kept under a Home's canonical id; a Session list can still name it by an older one.
    const possibleHomeIds = [...new Set(possibleServerIds.map(normalizeCredentialScopeServerId))];
    const signIns = useServerCredentialAccountScopeResolutions(possibleHomeIds);
    const signInKinds = possibleHomeIds.map(serverId => signIns.get(serverId)?.kind ?? 'resolving');
    const readingSignIns = signInKinds.includes('resolving');
    // A sign-in that could not be read may be a second one, so it leaves the choice to the person.
    const soleSignedInServerId = !readingSignIns && !signInKinds.includes('unavailable')
        && signInKinds.filter(kind => kind === 'bound').length === 1
        ? possibleHomeIds[signInKinds.indexOf('bound')] : null;
    const resolvedServerId = knownServerId ?? soleSignedInServerId;
    const promotedServerId = explicitServerId === null ? resolvedServerId : null;
    // A retained Session's params outlive its route. Only qualify the route that is current.
    const activePath = isSessionRoutePathActive(input.pathname, sessionId);
    const needsDestination = explicitServerId === null && !readingSignIns;
    const query = React.useMemo(() => {
        if (!needsDestination) return {};
        const pathParams = activePath ? matchWorkspaceDestinationRoute(input.pathname)?.params : undefined;
        return Object.fromEntries(Object.entries(input.params).filter(([key]) =>
            key !== 'id' && (!pathParams || !Object.hasOwn(pathParams, key))));
    }, [activePath, input.params, input.pathname, needsDestination]);
    const destination = {
        sessionId,
        suffix: activePath ? input.pathname.slice(`/session/${encodeURIComponent(sessionId)}`.length) : '',
        query,
    };
    const qualifiedHref = input.enabled && promotedServerId && activePath
        ? buildScopedSessionRouteHref({ ...destination, serverId: promotedServerId }) : null;
    const awaitingHome = readingSignIns || soleSignedInServerId !== null;
    const homeQuestion = resolvedServerId !== null || readingSignIns ? null
        : candidateServerIds.length > 1 ? { ...destination, candidateServerIds } : { ...destination, homeChoice: 'unknown' as const };
    return { sessionId, explicitServerId, resolvedServerId, homeQuestion, awaitingHome, qualifiedHref };
}
