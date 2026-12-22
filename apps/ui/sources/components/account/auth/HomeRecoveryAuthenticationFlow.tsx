import * as React from 'react';
import { AccountCredentialJourney } from './AccountCredentialJourney';
import { useRouteLaunchCurtainHold } from '@/components/appShell/workspace/useRouteLaunchCurtainHold';

import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { HomeAuthenticationFlow } from './HomeAuthenticationFlow';
import { describeHomeAuthEntryRefusal } from './homeAuthenticationActionPresentation';
import { useExactSavedHomeAuthenticationCatalog } from './useExactSavedHomeAuthenticationCatalog';
import { resolveHomeDisplayLabel, resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { HomeContextLine } from '@/components/onboarding/ui/ActiveRelaySummary';

/**
 * Recovery is an exact saved-Home authentication entry, not a second auth
 * workflow. The saved Home's own entry catalog is the authority for every
 * advertised method, whichever Home is currently focused.
 */
type HomeRecoveryAuthenticationFlowProps = Readonly<{
    profileRef: string;
    returnTo: string;
    retryOAuth?: Readonly<{ providerId: string }>;
    onAuthenticated: () => void | Promise<void>;
    onBack: () => void;
}>;

export function HomeRecoveryAuthenticationFlow(props: HomeRecoveryAuthenticationFlowProps): React.ReactElement {
    return <AccountCredentialJourney request={{ kind: 'home', profileRef: props.profileRef, returnTo: props.returnTo }}>
        <HomeRecoveryAuthenticationFlowBody {...props} />
    </AccountCredentialJourney>;
}

function HomeRecoveryAuthenticationFlowBody(props: HomeRecoveryAuthenticationFlowProps): React.ReactElement {
    const profile = getServerProfileById(props.profileRef);
    const catalog = useExactSavedHomeAuthenticationCatalog(profile);
    useRouteLaunchCurtainHold(catalog.state === 'loading', profile?.id);
    const homeLabel = profile ? resolveHomeDisplayLabel(profile, profile.id) : null;
    // The heading names it inside a sentence ("Sign in again to use this Home"); the context line above keeps the label.
    const homeInSentence = profile ? resolveHomeSentenceLabel(profile, profile.id) : null;
    // One signed-out step (lab direction A "Sign in to … again"): the Home it recovers above the heading, then its
    // ways in; a Home that cannot answer says so in the same frame.
    const step = (content: Readonly<{
        testID: string;
        title: string;
        subtitle?: string;
        status?: boolean;
        primary?: React.ComponentProps<typeof AuthRouteStepFrame>['primary'];
        body?: React.ReactNode;
    }>) => (
        <AuthRouteStepFrame
            testID={content.testID}
            title={content.title}
            subtitle={content.subtitle}
            context={homeLabel ? <HomeContextLine testID="home-recovery-home" label={homeLabel} /> : undefined}
            onBack={props.onBack}
            status={content.status}
            primary={content.primary}
        >
            {content.body ?? null}
        </AuthRouteStepFrame>
    );

    const heading = t('server.homes.signInAgainTitle', { name: homeInSentence ?? props.profileRef });
    if (!profile || !profile.serverIdentityId?.trim()) {
        return step({
            testID: 'home-recovery-authentication-target-step',
            title: heading,
            body: <SurfaceStateCard
                testID="home-recovery-authentication-target-unavailable"
                size="line"
                lineLayout="notice"
                kind="unavailable"
                title={t(profile ? 'welcome.serverUnavailableTitle' : 'teams.join.unknownHomeTitle')}
                reason={profile
                    ? t('welcome.serverUnavailableBody', { serverUrl: profile.serverUrl })
                    : t('server.notificationAddServerHint')}
                action={{ label: t('common.back'), onPress: props.onBack }}
                actionGlyph="forward"
                accessibilitySemantics="status"
            />,
        });
    }

    if (catalog.state === 'loading') {
        return step({
            testID: 'home-recovery-authentication-loading',
            title: heading,
            body: <SurfaceStateCard testID="home-recovery-authentication-loading-line" size="line" lineLayout="notice"
                kind="loading" title={t('common.loading')} accessibilitySemantics="status" />,
        });
    }

    const loginActions = catalog.actions.filter(({ action }) => action.id === 'login');
    const retry = props.retryOAuth && loginActions.find(({ execution }) => execution.kind === 'oauth'
        && execution.providerId === props.retryOAuth?.providerId);
    const label = homeLabel ?? profile.id;
    if (catalog.state === 'ready' && loginActions.length > 0) {
        return step({
            testID: 'home-recovery-authentication',
            title: heading,
            subtitle: t('server.homes.signInAgainDescription'),
            body: <HomeAuthenticationFlow
                target={{ kind: 'saved_profile', profileRef: profile.id }}
                actions={retry ? [retry] : loginActions}
                openChosenAction={retry !== undefined}
                transport={catalog.transport ?? undefined}
                keyChallengeV2Available={catalog.keyChallengeV2Available}
                returnTo={props.returnTo}
                homeLabel={label}
                onAuthenticated={() => props.onAuthenticated()}
                onBack={props.onBack}
                showBackAction={false}
                methodsLayout="doorAndWays"
            />,
        });
    }

    const refusal = catalog.refusal ? describeHomeAuthEntryRefusal(catalog.refusal) : undefined;
    return step({
        testID: 'home-recovery-authentication-unavailable-step',
        title: heading,
        body: <SurfaceStateCard testID="home-recovery-authentication-unavailable" size="line" lineLayout="notice"
            kind="warning"
            title={refusal?.title ?? (catalog.state === 'ready'
                ? t('welcome.signInServiceMethodlessTitle')
                : catalog.differentHome
                ? t('connectionStatus.summary.unavailable')
                : catalog.incompatible
                ? t('welcome.serverIncompatibleTitle')
                : t('welcome.serverUnavailableTitle'))}
            reason={refusal ? refusal.reason : catalog.differentHome
                ? t('errors.homeIdentityMismatch', { home: label })
                : catalog.state === 'ready'
                ? label
                // "We can't connect to this Home" names it mid-sentence; the incompatible body opens with it.
                : catalog.incompatible
                ? t('welcome.serverIncompatibleBody', { serverUrl: label })
                : t('welcome.serverUnavailableBody', { serverUrl: homeInSentence ?? label })}
            actionGlyph="retry"
            action={refusal || catalog.differentHome ? undefined : { label: t('common.retry'), onPress: catalog.retry }}
            accessibilitySemantics="status" />,
    });
}
