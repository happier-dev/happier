import * as React from 'react';
import { Platform } from 'react-native';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { TeamAuthEntrySurface } from '@/components/teams/entry/TeamAuthEntrySurface';
import type { TeamAuthEntrySelection } from '@/components/teams/entry/TeamAuthEntrySurface';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';
import { teamSessionsPath } from '@/components/settings/teams/teamsRoutes';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import { HomeAuthenticationFlow } from '@/components/account/auth/HomeAuthenticationFlow';
import { TeamAuthenticationStep } from '@/components/teams/entry/TeamAuthenticationStep';
import { projectTeamAuthSelection } from '@/components/teams/entry/teamAuthAction';
import { resolveTeamSignInDestination, teamSignInReturnPath, useTeamSignInHome, type TeamSignInHome } from '@/components/teams/entry/teamSignInHome';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { useExactHomeDestination } from '@/components/account/auth/useExactHomeDestination';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { AccountCredentialJourney } from '@/components/account/auth/AccountCredentialJourney';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { HomeCredentialUnreadableCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { t } from '@/text';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { TeamInvitationPostAuthContinuationV1 } from '@happier-dev/protocol/teams';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { TeamJoinScreen } from '@/components/teams/join/TeamJoinScreen';
import { UnauthenticatedRouteShell } from '@/components/onboarding/unauthShell';
import { UnauthenticatedRouteStep, type AuthRouteStepAction } from '@/components/onboarding/ui/AuthRouteStepFrame';
import type { IconName } from '@/components/ui/icons/Icon';
import { StepMark } from '@/components/onboarding/unauthShell/StepMark';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { openAddHome } from '@/components/homes/add/openAddHome';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';

function TeamSignInStateShell(props: Readonly<{
    children: React.ReactNode;
    stepId: string;
    onBack: () => void;
}>) {
    return <UnauthenticatedRouteShell testID="team-sign-in-shell" planet="team" stepId={props.stepId} onBack={props.onBack}>{props.children}</UnauthenticatedRouteShell>;
}

/** A terminal answer about this Team link or its Home, read as one step like Team join's. */
function TeamSignInStateStep(props: Readonly<{
    stepId: string;
    testID: string;
    title: string;
    subtitle: string;
    onBack: () => void;
    primary?: AuthRouteStepAction;
    secondary?: AuthRouteStepAction;
    /** Which dead end it is, as the mark over the heading (the same glyphs as the join route's dead ends). */
    glyph: IconName;
}>) {
    return (
        <UnauthenticatedRouteStep
            shellTestID="team-sign-in-shell"
            planet="team"
            stepId={props.stepId}
            testID={props.testID}
            title={props.title}
            subtitle={props.subtitle}
            onBack={props.onBack}
            primary={props.primary}
            secondary={props.secondary}
            mark={<StepMark iconName={props.glyph} />}
            status
        />
    );
}

/**
 * Public Team authentication entry; the Home remains explicitly addressed.
 *
 * Every hook runs before the first branch so the state/loading/ready sequence
 * this page moves through cannot reorder them, and no branch renders `null`:
 * a link that cannot be routed still explains itself and offers a way forward.
 */
export default function TeamSignInRoute() {
    const params = useLocalSearchParams<{
        teamId?: string | string[];
        serverId?: string | string[];
        target?: string | string[];
        postAuthInvitation?: string | string[];
        returnTo?: string | string[];
    }>();
    const teamId = firstRouteParam(params.teamId);
    const serverId = firstRouteParam(params.serverId);
    const carrier = firstRouteParam(params.target);
    const expectsPostAuthInvitation = firstRouteParam(params.postAuthInvitation) === '1';
    const origin = firstRouteParam(params.returnTo);
    const home = useTeamSignInHome({ carrier, serverId });
    // Expo Router updates a mounted dynamic route's params in place, so a second Team
    // link arrives without a remount. Every state below is bound to ONE Team + Home
    // authority — the claimed post-auth continuation most of all — so the body is keyed
    // by that authority instead of being reset field by field.
    return (
        <AccountCredentialJourney request={home.kind === 'resolved' && home.savedProfileId && !expectsPostAuthInvitation
            ? { kind: 'team', teamId, profileRef: home.savedProfileId }
            : null}>
        <TeamSignInRouteBody
            key={`${teamId}\u0000${carrier || serverId}`}
            teamId={teamId}
            serverId={serverId}
            carrier={carrier}
            expectsPostAuthInvitation={expectsPostAuthInvitation}
            origin={origin}
            home={home}
        />
        </AccountCredentialJourney>
    );
}

function TeamSignInRouteBody({ teamId, serverId, carrier, expectsPostAuthInvitation, origin, home }: Readonly<{
    teamId: string;
    serverId: string;
    carrier: string;
    expectsPostAuthInvitation: boolean;
    /** The in-app page that asked this member to meet the Team's sign-in rule; empty when opened any other way. */
    origin: string;
    home: TeamSignInHome;
}>) {
    const router = useRouter();
    const navigation = useNavigation();
    const goBackHome = React.useCallback(() => {
        safeRouterBack({ router, navigation, fallbackHref: '/' });
    }, [navigation, router]);
    // Selecting a Home can replace the workspace this page opens into, so the arrival uses the router of that moment.
    const routerRef = React.useRef(router);
    React.useLayoutEffect(() => { routerRef.current = router; }, [router]);
    const arrival = useExactHomeDestination({
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
        refreshAuth: async () => { await getCurrentAuth()?.refreshFromActiveServer(); },
    });
    const [arrived, setArrived] = React.useState(false);
    // One owner for which Home this link addresses: it acquires a descriptor
    // carrier in place through the same Homes acquisition flow the join screen
    // consumes, and re-resolves when somebody adopts the Home from the recovery
    // action below, so neither case leaves this page stranded.
    const savedProfileId = home.kind === 'resolved' ? home.savedProfileId : null;
    const { resolution: scopeResolution, displayBinding } = useServerCredentialAccountScopeDisplayBinding(savedProfileId);
    const [selection, setSelection] = React.useState<TeamAuthEntrySelection | null>(null);
    /**
     * Choosing another Account re-opens this same Home's authentication without
     * signing anything out or moving the focused Home. It is the same
     * pre-admission recovery the join screen offers, so the Team page keeps its
     * one remedy for "signed in as the wrong Account" rather than inventing a
     * second one.
     */
    const [recoveringIdentity, setRecoveringIdentity] = React.useState(false);
    // The only accepted method opened in place on the Team page (`renderChosenMethod`). Like a chosen step, it keeps
    // its page while the credential it just saved re-resolves the scope, so the sign-in can return where it began.
    const methodInPlaceRef = React.useRef(false);
    const lastBoundScopeRef = React.useRef<ServerAccountScope | null>(null);
    if (scopeResolution.kind === 'bound') lastBoundScopeRef.current = scopeResolution.scope;
    const heldScope = scopeResolution.kind === 'bound'
        ? scopeResolution.scope
        : scopeResolution.kind === 'resolving' && methodInPlaceRef.current ? lastBoundScopeRef.current : null;
    const selected = selection ? projectTeamAuthSelection(selection) : null;
    const [postAuthState, setPostAuthState] = React.useState<
        | Readonly<{ kind: 'loading' }>
        | Readonly<{ kind: 'ready'; continuation: TeamInvitationPostAuthContinuationV1; release: () => void }>
        | Readonly<{ kind: 'unavailable' }>
    >({ kind: 'loading' });
    const postAuthReadRef = React.useRef<Promise<typeof postAuthState> | null>(null);

    React.useEffect(() => {
        if (postAuthState.kind !== 'loading' || !expectsPostAuthInvitation || !teamId || home.kind !== 'resolved'
            || scopeResolution.kind !== 'bound') return;
        let active = true;
        postAuthReadRef.current ??= (async () => {
            const state = await TokenStorage.readPendingExternalAuthContinuationState();
            const pending = state.value;
            const continuation = pending?.postAuthInvitation;
            const serverUrl = pending?.serverUrl;
            const matches = !state.serverMismatch && continuation
                && serverUrl
                && continuation.teamId === teamId
                && pending?.teamContinuation?.teamId === teamId
                && pending.teamContinuation.homeServerIdentityId === carrier;
            if (!matches) {
                return { kind: 'unavailable' } as const;
            }
            // A reload while the seat is waiting needs the opaque reference, never the
            // sign-in secret. The Home owns invitation consumption and the reference's expiry.
            const target = { serverUrl, serverId: pending.serverId };
            const { secret, ...held } = pending;
            if (secret !== undefined && !await TokenStorage.setPendingExternalAuth(held, target)
                && !await TokenStorage.clearPendingExternalAuth({ ...target, removeExact: pending })) {
                return { kind: 'unavailable' } as const;
            }
            return {
                kind: 'ready', continuation,
                release: () => fireAndForget(TokenStorage.clearPendingExternalAuth({ ...target, removeExact: held }),
                    { tag: 'TeamSignInRoute.releaseHeldInvitation' }),
            } as const;
        })();
        void postAuthReadRef.current.then((next) => {
            if (active) setPostAuthState(next);
        });
        return () => { active = false; };
    }, [expectsPostAuthInvitation, home, postAuthState.kind, scopeResolution, teamId, carrier]);

    // Two unusable-target states with two different remedies, matching the join
    // surface: a carrier this build cannot route is terminal for this device,
    // while a Home it simply has not adopted is the ordinary first-device case.
    if (!teamId || home.kind === 'unresolved' || home.kind === 'ambiguous') {
        return (
            <TeamSignInStateStep
                stepId="unknown-target"
                testID={home.kind === 'ambiguous'
                    ? 'team-sign-in-ambiguous-home'
                    : 'team-sign-in-unknown-target'}
                title={t('teams.entry.unknownTargetTitle')}
                subtitle={t('teams.entry.unknownTargetBody')}
                glyph="link-break"
                onBack={goBackHome}
            />
        );
    }
    // Nothing is asked of any endpoint until the acquisition owner has proven
    // the descriptor's stable identity, so this is the same wait the join
    // screen shows rather than a Team request in flight.
    if (home.kind === 'acquiring') {
        return (
            <TeamSignInStateShell stepId="acquiring-home" onBack={goBackHome}>
                <SurfaceStateCard
                    testID="team-sign-in-acquiring-home"
                    kind="loading"
                    title={t('common.loading')}
                    accessibilitySemantics="status"
                />
            </TeamSignInStateShell>
        );
    }
    if (home.kind === 'acquisition_failed') {
        const repair = home.certificateRepair;
        const problem = repair ? describeHomeCertificateFailure(repair.failure.code) : null;
        const repairAction = createHomeCertificateRepairAction(repair, 'team-sign-in-use-client-certificate');
        if (home.reason === 'relays_missing') {
            return (
                <TeamSignInStateStep
                    stepId="unreachable-home"
                    testID="team-sign-in-unreachable-home"
                    title={t('welcome.serverUnavailableTitle')}
                    subtitle={t('connect.browserHomeUnreachable')}
                    glyph="house"
                    onBack={goBackHome}
                    primary={{ testID: 'team-sign-in-unreachable-home-action', label: t('common.retry'), onPress: home.retry }}
                />
            );
        }
        return (
            <TeamSignInStateStep
                stepId="unreachable-home"
                testID="team-sign-in-unreachable-home"
                title={problem?.title ?? t('teams.join.unknownHomeTitle')}
                subtitle={repair ? `${repair.address}\n${problem?.body ?? t('teams.join.unknownHomeBody')}` : t('teams.join.unknownHomeBody')}
                glyph="house"
                onBack={goBackHome}
                primary={repairAction ?? { testID: 'team-sign-in-unreachable-home-action', label: t('common.retry'), onPress: home.retry }}
                // Only the certificate's problem names an address on this page; otherwise the person types it.
                secondary={{ testID: 'team-sign-in-unreachable-home-secondary-action', label: t('server.addServerTitle'), onPress: () => openAddHome(router, { address: repair?.address }) }}
            />
        );
    }
    if (home.kind === 'unknown_home') {
        return (
            <TeamSignInStateStep
                stepId="unknown-home"
                testID="team-sign-in-add-home"
                title={t('teams.join.unknownHomeTitle')}
                glyph="house"
                subtitle={t('teams.join.unknownHomeBody')}
                onBack={goBackHome}
                primary={{ testID: 'team-sign-in-add-home-action', label: t('server.addServerTitle'), onPress: () => openAddHome(router) }}
            />
        );
    }
    // Keep the accepted result on this exact Home and Account while its credential
    // refreshes. The join screen still waits for live authority before any request.
    const displayedInvitationScope = displayBinding?.scope;
    if (expectsPostAuthInvitation && postAuthState.kind === 'ready' && displayedInvitationScope) {
        return (
            <TeamJoinScreen
                key={serverAccountScopeKeySuffix(displayedInvitationScope)}
                postAuthContinuation={postAuthState.continuation}
                onInvitationSettled={postAuthState.release}
                homeTarget={carrier ?? serverId}
            />
        );
    }

    // Only a Home with a local credential has a scope to wait for. A Home this
    // device addresses but has not signed in to is simply an anonymous visit.
    // A sign-in in progress keeps its step: the credential it just saved re-resolves this scope, and
    // replacing the step with a wait would end the sign-in before it can return to where it was opened from.
    if (savedProfileId !== null && scopeResolution.kind === 'resolving' && !selection && !heldScope) {
        return (
            <TeamSignInStateShell stepId="resolving-account" onBack={goBackHome}>
                <SurfaceStateCard
                    testID="team-sign-in-resolving"
                    kind="loading"
                    title={t('common.loading')}
                    accessibilitySemantics="status"
                />
            </TeamSignInStateShell>
        );
    }

    // This device could not read its saved credential for the Home. Whether an
    // Account is saved here is unknown, so offering sign-in could replace a
    // credential that still exists: the same remedy as Team join (re-read or
    // go back), and post-auth invitation custody stays unclaimed.
    if (savedProfileId !== null && scopeResolution.kind === 'unavailable') {
        return (
            <TeamSignInStateShell stepId="credential-unavailable" onBack={goBackHome}>
                <HomeCredentialUnreadableCard
                    serverId={savedProfileId}
                    testID="team-sign-in-home-unavailable"
                    secondaryAction={{ label: t('common.back'), onPress: goBackHome }}
                />
            </TeamSignInStateShell>
        );
    }

    // A post-auth marker does not prove a usable Account credential. Only the
    // bound state may claim the opaque continuation; a signed-out credential
    // state keeps custody intact and uses the ordinary exact-Home
    // authentication surface below.
    if (expectsPostAuthInvitation && scopeResolution.kind === 'bound') {
        if (postAuthState.kind === 'loading') return (
            <TeamSignInStateShell stepId="post-auth-loading" onBack={goBackHome}>
                <SurfaceStateCard testID="team-sign-in-post-auth-loading" kind="loading" title={t('common.loading')} accessibilitySemantics="status" />
            </TeamSignInStateShell>
        );
        return (
            <TeamSignInStateStep
                stepId="post-auth-unavailable"
                testID="team-sign-in-post-auth-unavailable"
                title={t('teams.join.inactiveTitle')}
                subtitle={t('teams.join.askForNew')}
                glyph="link"
                onBack={goBackHome}
            />
        );
    }

    // The sign-in is done; only reaching its Home is left. A Home that can't be reached keeps its retry here.
    if (arrived || arrival.state.kind !== 'idle') {
        return (
            <TeamSignInStateShell stepId="arriving-home" onBack={goBackHome}>
                {arrival.state.kind !== 'blocked' ? (
                    <SurfaceStateCard testID="team-sign-in-arriving-home" kind="loading" title={t('common.loading')} accessibilitySemantics="status" />
                ) : (
                    <SurfaceStateCard replacesContent
                        testID="team-sign-in-arriving-home"
                        kind="unavailable"
                        title={t('teams.join.offlineTitle')}
                        reason={t('settingsAccount.nativePassword.serverUnavailable')}
                        action={{ label: t('common.retry'), onPress: arrival.state.retry }}
                        secondaryAction={{ label: t('common.back'), onPress: goBackHome }}
                        accessibilitySemantics="alert"
                    />
                )}
            </TeamSignInStateShell>
        );
    }

    const returnTo = teamSignInReturnPath({
        teamId,
        carrier,
        serverId,
        postAuthInvitation: expectsPostAuthInvitation,
        returnTo: origin,
    });
    // Opened from a refusal in the app: success goes back to that page (admitted as an in-app path only, else the
    // Team's page), where the same Share or Start now succeeds. Any other entry keeps this page's own continuation.
    const homeServerId = savedProfileId ?? serverId;
    const destination = origin && homeServerId
        ? resolveTeamSignInDestination({ teamId, serverId: homeServerId, returnTo: origin })
        : null;
    const leaveMethod = () => runStepMove({ layer: 'workflow', kind: 'back', commit: () => setSelection(null) });
    const selectMethod = (next: TeamAuthEntrySelection) =>
        runStepMove({ layer: 'workflow', kind: 'step', commit: () => setSelection(next) });
    const recoverIdentity = (recovering: boolean) => runStepMove({
        layer: 'workflow', kind: recovering ? 'step' : 'back', commit: () => setRecoveringIdentity(recovering),
    });
    // One method's own step, whether chosen from the list or opened in place when it is the only accepted one.
    const renderMethodFlow = (chosen: TeamAuthEntrySelection, onBack: () => void) => {
        const chosenAction = projectTeamAuthSelection(chosen);
        if (!chosenAction) return null;
        // A Home-origin mTLS action still needs the exact Team-bound native
        // continuation. Unlike ordinary Home mTLS, the native callback must
        // return to this Team without inferring it from the focused Home or
        // manufacturing membership authority.
        const requiresTeamContinuation = chosen.action.origin === 'team'
            || chosenAction.execution.kind === 'mtls';
        return (
            <HomeAuthenticationFlow
                target={home.target}
                actions={[chosenAction]}
                openChosenAction
                returnTo={returnTo}
                teamAdmission={requiresTeamContinuation ? {
                    teamId: chosen.teamId,
                    accountSelection: recoveringIdentity ? 'another' : 'current',
                } : undefined}
                onAuthenticated={() => resolvePostAuthLanding({
                    replace: router.replaceAdmitted, teamContinuation: destination ?? returnTo, revealHome: router.replace,
                })}
                onBack={onBack}
            />
        );
    };
    if (selection && selected) {
        return (
            <TeamAuthenticationStep selection={selection} onBack={leaveMethod}>
                {renderMethodFlow(selection, leaveMethod)}
            </TeamAuthenticationStep>
        );
    }
    if (heldScope && !recoveringIdentity) return (
        <TeamAuthEntrySurface
            teamId={teamId}
            target={home.target}
            onBack={goBackHome}
            accountScope={heldScope}
            accountServiceReturnTo={returnTo}
            {...(destination ? { purpose: 'sign_in_rule' as const } : {})}
            renderChosenMethod={(chosen) => {
                methodInPlaceRef.current = true;
                return renderMethodFlow(chosen, goBackHome);
            }}
            onContinue={() => {
                const open = () => routerRef.current.replaceAdmitted(admitInternalRouteHref(destination ?? teamSessionsPath({
                    serverId: heldScope.serverId,
                    teamId,
                })));
                // While the selected Home is signed out, every private page gives way to that Home's welcome page, where
                // a newcomer would start at the wrong Home. So this Home is selected first.
                if (getCurrentAuth()?.isAuthenticated) open();
                else void arrival.continueToHome(heldScope.serverId, () => {
                    // The page stays on its arrival until the Team replaces it; the entry would continue a second time.
                    setArrived(true);
                    open();
                });
            }}
            onRecoverIdentity={() => recoverIdentity(true)}
            onSelectAction={selectMethod}
        />
    );
    return (
        <TeamAuthEntrySurface
            teamId={teamId}
            target={home.target}
            onBack={goBackHome}
            accountServiceReturnTo={returnTo}
            onUseCurrentAccount={recoveringIdentity ? () => recoverIdentity(false) : undefined}
            onSelectAction={selectMethod}
        />
    );
}
