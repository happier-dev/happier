import React from 'react';
import { Platform } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { SecretKeyLoginForm } from '@/components/account/restore/SecretKeyLoginForm';
import { admitOpaqueInternalReturnPath } from '@/utils/path/routeUtils';
import { resolveLinkOnlyHomeDisplayAddress } from '@/components/settings/server/homeDisplayName';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getServerProfileById, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { Text } from '@/components/ui/text/Text';
import { useAuth } from '@/auth/context/AuthContext';
import { useFirstRunRouteMove } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    buildApiTokenCreateResumePath,
    isApiTokenCreateResumeReturnPath,
    readApiTokenCreateResume,
} from '@/components/settings/apiTokens/apiTokenCreateResume';


export default function Restore() {
    const router = useRouter();
    const auth = useAuth();
    const moveToRoute = useFirstRunRouteMove();
    const activeServerId = useActiveServerSnapshot().serverId;
    const params = useLocalSearchParams<{
        returnTo?: string | string[];
        resumeCreate?: string | string[];
        draft?: string | string[];
        targetServerId?: string | string[];
        targetServerUrl?: string | string[];
        expectedAccountId?: string | string[];
    }>();
    const rawReturnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
    const returnTo = admitOpaqueInternalReturnPath(rawReturnTo);
    // A token or embed create interrupted to restore encryption access resumes with its whole draft.
    const createResume = readApiTokenCreateResume(params);
    const targetServerId = String(Array.isArray(params.targetServerId)
        ? params.targetServerId[0] ?? ''
        : params.targetServerId ?? '').trim();
    const expectedAccountId = String(Array.isArray(params.expectedAccountId)
        ? params.expectedAccountId[0] ?? ''
        : params.expectedAccountId ?? '').trim();
    const targetServerUrl = String(Array.isArray(params.targetServerUrl)
        ? params.targetServerUrl[0] ?? ''
        : params.targetServerUrl ?? '').trim();
    const hasExactTargetRequest = targetServerId.length > 0
        || targetServerUrl.length > 0
        || expectedAccountId.length > 0;
    // A QR can name the Home before this device knows its Account. Account-bound
    // token repair still requires the captured Account as well as the Home.
    const requiresAccountTarget = isApiTokenCreateResumeReturnPath(returnTo);
    const resolvedTarget = targetServerId && targetServerUrl && (!requiresAccountTarget || expectedAccountId)
        ? resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: targetServerId })
        : null;
    const exactTarget = resolvedTarget
        && createServerUrlComparableKey(resolvedTarget.canonicalServerUrl) === createServerUrlComparableKey(targetServerUrl)
        ? resolvedTarget
        : null;
    const home = getServerProfileById(hasExactTargetRequest ? exactTarget?.serverId ?? '' : activeServerId);
    const linkedAddress = home ? resolveLinkOnlyHomeDisplayAddress(home) : null;
    const completedReturnTo = isApiTokenCreateResumeReturnPath(returnTo) && createResume && exactTarget
        ? buildApiTokenCreateResumePath(returnTo, createResume.draft, createResume.target)
        : returnTo;
    const landAfterRestore = () => resolvePostAuthLanding({
        replace: completedReturnTo ? router.replaceAdmitted : router.dismissTo,
        returnTo: completedReturnTo,
    });

    // Signed out, the key step offers its way on when the key is gone (lab "Your recovery key"). That way leads to the focused Home.
    const lostKeyAction = auth.isAuthenticated || expectedAccountId || (exactTarget && home && resolveServerProfileScopeId(home) !== activeServerId)
        ? undefined
        : {
            label: t('connect.lostYourKey'),
            testID: 'restore-open-lost-access',
            onPress: () => moveToRoute(() => router.push('/restore/lost-access')),
        };

    return (
        <AuthRouteStepFrame
            routeBack
            testID="restore-manual-wizard"
            planet="deeper"
            title={t('setupOnboarding.authSecretKeyTitle')}
            subtitle={t('setupOnboarding.authSecretKeySubtitle')}
            context={linkedAddress ? <Text testID="restore-manual-home">{linkedAddress}</Text> : undefined}
            onBack={() => safeRouterBack({ router, fallbackHref: '/restore' })}
        >
            <>
                {hasExactTargetRequest ? exactTarget ? (
                    <SecretKeyLoginForm
                        returnTo={completedReturnTo ?? '/'}
                        target={{ ...exactTarget, ...(expectedAccountId ? { expectedAccountId } : {}) }}
                        secondaryAction={lostKeyAction}
                        onAuthenticated={async () => {
                            const switched = await setActiveServerAndSwitch({
                                serverId: exactTarget.serverId,
                                scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                                refreshAuth: auth.refreshFromActiveServer,
                            });
                            if (switched !== 'blocked') landAfterRestore();
                        }}
                    />
                ) : (
                    <Text testID="restore-manual-target-unavailable" accessibilityRole="alert">
                        {t('settingsAccount.nativePassword.serverUnavailable')}
                    </Text>
                ) : (
                    <SecretKeyLoginForm returnTo={completedReturnTo ?? '/'} onSuccess={landAfterRestore}
                        secondaryAction={lostKeyAction} />
                )}
            </>
        </AuthRouteStepFrame>
    );
}
