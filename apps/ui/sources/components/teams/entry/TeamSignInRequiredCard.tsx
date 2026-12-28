import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useCurrentRouteHref } from '@/components/appShell/workspace/currentRouteLocation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { presentTeamEntryUnavailableReason } from './teamAuthenticationFailure';
import { teamSignInOrigin, teamSignInReturnPath } from './teamSignInHome';

/**
 * A page its Team opens only to another sign-in than this one: the words of the Team's own page for the same
 * refusal, and the one step, the Team's sign-in, which comes back to this page.
 */
export function TeamSignInRequiredCard(props: Readonly<{
    testID: string;
    /** `null` when the Home did not say which Team; then there is no step to offer. */
    teamId: string | null;
    serverId: string | null;
    returnTo?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const router = useRouter();
    const routeHref = useCurrentRouteHref();
    const { teamId, serverId } = props;
    const presentation = presentTeamEntryUnavailableReason('sso_required');
    return <SurfaceStateCard
        testID={props.testID}
        kind="warning"
        title={presentation?.title ?? t('session.access.authenticationRequired')}
        reason={presentation?.body ?? ''}
        diagnosticCode="team_authentication_required"
        accessibilitySemantics="status"
        icon={<Icon name={presentation?.glyph ?? 'key'} size={32} color={theme.colors.state.warning.foreground} />}
        action={teamId ? { label: t('teams.entry.signInToTeam'), onPress: () => {
            const route = new URL(routeHref, 'https://route.invalid');
            const returnTo = props.returnTo ?? teamSignInOrigin(route.pathname === '/' ? null : route);
            router.push(teamSignInReturnPath({ teamId, serverId, returnTo }));
        } } : undefined}
    />;
}
