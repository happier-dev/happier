import * as React from 'react';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { CLOSED_SESSION_VIEWER, type SessionViewerPresentationState } from './sessionViewerPresentation';
import { SessionBoardControllerProvider } from '@/components/sessions/board/SessionBoardControllerProvider';
import { UnboundSessionHomeScopeCard, type UnboundServerCredentialAccountScopeResolution } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { useDestinationFocus, useDestinationInstance } from '@/components/appShell/workspace/destinationInstanceContext';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';

function createPresentationState(isCurrent: () => boolean = () => true) {
    let state = CLOSED_SESSION_VIEWER;
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => isCurrent() ? state : CLOSED_SESSION_VIEWER,
        setState(next: SessionViewerPresentationState) {
            if (!isCurrent() || next === state) return;
            state = next;
            for (const listener of listeners) listener();
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

type DestinationViewerScope = Readonly<{
    sessionId: string;
    accountLifetime: ServerCredentialAccountScopeBinding;
    presentation: ReturnType<typeof createPresentationState>;
}>;

type DestinationSessionOwner = Readonly<{
    sessionId: string;
    serverId: string | null;
    scope: DestinationViewerScope | null;
}>;

const DestinationViewerContext = React.createContext<DestinationSessionOwner | null>(null);

/**
 * Session Account authority, Board execution and viewer presentation outlive route/shell replacement.
 * The destination owns their lifetime; the shell still owns pane callbacks, and the retained
 * source owns its stream.
 *
 * It also answers for every page of the Session when its Home, other than the current one, has no usable sign-in here.
 */
export function SessionViewerDestinationScope(props: React.PropsWithChildren<Readonly<{
    sessionId: string;
    serverId: string | null;
}>>): React.ReactElement {
    const credentialScope = useServerCredentialAccountScopeBinding(props.serverId);
    const { binding, resolution } = credentialScope;
    const { serverId: activeServerId } = useActiveServerSnapshot();
    const scope = React.useMemo<DestinationViewerScope | null>(() => binding ? {
        sessionId: props.sessionId,
        accountLifetime: binding,
        presentation: createPresentationState(binding.isCurrent),
    } : null, [binding, props.sessionId]);
    const owner = React.useMemo<DestinationSessionOwner>(() => ({ sessionId: props.sessionId, serverId: props.serverId, scope }),
        [props.serverId, props.sessionId, scope]);
    // While the saved sign-in is still being read the page shows its own loading, and an open one stays open.
    if (props.serverId && resolution.kind !== 'bound' && resolution.kind !== 'resolving'
        && !areServerProfileIdentifiersEquivalent(props.serverId, activeServerId)) {
        return <UnboundSessionHome serverId={props.serverId} resolution={resolution} />;
    }
    // Keep the Home binding on a retarget. The Board and its children own state for one exact Session.
    return <DestinationViewerContext.Provider value={owner}>
        <ServerCredentialAccountScopeBindingProvider serverId={props.serverId} state={credentialScope}>
            <DestinationBoardOwner key={props.sessionId} sessionId={props.sessionId} serverId={props.serverId}>
                {props.children}
            </DestinationBoardOwner>
        </ServerCredentialAccountScopeBindingProvider>
    </DestinationViewerContext.Provider>;
}

function UnboundSessionHome(props: Readonly<{ serverId: string; resolution: UnboundServerCredentialAccountScopeResolution }>) {
    // It stands in for the page, so a cold link's start screen leaves for it.
    useMarkLaunchDestinationBodyMounted(useDestinationFocus(), useDestinationInstance(instance => instance?.pathname));
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    return <UnboundSessionHomeScopeCard {...props} testIDPrefix="session-route" size="page"
        secondaryAction={{ label: t(phone ? 'session.backToMyWork' : 'common.back'), onPress: () => router.replace('/'), testID: 'session-route.back' }} />;
}

/**
 * A page opened before its Home was known already runs the Board its own shell mounted. That shell keeps it:
 * taking the Board over once the Home is known would build the drawn page a second time.
 */
function DestinationBoardOwner(props: React.PropsWithChildren<Readonly<{ sessionId: string; serverId: string | null }>>) {
    const [shellOwnsBoard] = React.useState(props.serverId === null);
    const serverId = shellOwnsBoard ? null : props.serverId;
    return <SessionBoardControllerProvider key={serverId ? sessionAddressKey({ sessionId: props.sessionId, serverId }) : props.sessionId}
        sessionId={props.sessionId} serverId={serverId}>
        {props.children}
    </SessionBoardControllerProvider>;
}

function useMatchingSessionDestinationOwner(sessionId: string, serverId: string | null): DestinationSessionOwner | null {
    const owner = React.useContext(DestinationViewerContext);
    return owner?.sessionId === sessionId && owner.serverId !== null && serverId !== null
        && areServerProfileIdentifiersEquivalent(owner.serverId, serverId) ? owner : null;
}

/** Undefined means standalone; null means the matching destination has no current authority yet. */
export function useSessionDestinationAccountBinding(sessionId: string, serverId: string | null): ServerCredentialAccountScopeBinding | null | undefined {
    const owner = useMatchingSessionDestinationOwner(sessionId, serverId);
    if (!owner) return undefined;
    const binding = owner.scope?.accountLifetime;
    return binding?.isCurrent() ? binding : null;
}

export function useSessionViewerDestinationScope(sessionId: string, serverId: string | null): DestinationViewerScope | null {
    const scope = useMatchingSessionDestinationOwner(sessionId, serverId)?.scope;
    return scope?.accountLifetime.isCurrent() ? scope : null;
}

/** A standalone/embedded Session keeps its existing local owner; a destination supplies the same one across shells. */
export function useSessionViewerPresentationState(sessionId: string, serverId: string | null) {
    const destination = useSessionViewerDestinationScope(sessionId, serverId);
    const local = React.useMemo(() => createPresentationState(), [serverId, sessionId]);
    const owner = destination?.presentation ?? local;
    const state = React.useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
    return { state, setState: owner.setState, readState: owner.getSnapshot };
}

/**
 * Whether the Session's viewer is presented now, read on demand by a caller that must not follow
 * presentation changes (a cockpit deciding where to land as it mounts). Standalone and embedded
 * Sessions have no destination owner and read as not presenting.
 */
export function useSessionViewerPresentingReader(sessionId: string, serverId: string | null): () => boolean {
    const destination = useSessionViewerDestinationScope(sessionId, serverId);
    return React.useCallback(
        () => destination !== null && destination.presentation.getSnapshot().mode !== 'closed',
        [destination],
    );
}
