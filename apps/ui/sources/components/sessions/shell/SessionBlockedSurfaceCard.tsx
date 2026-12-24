import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readCurrentRouteAddress } from '@/components/appShell/workspace/currentRouteLocation';
import { teamSignInOrigin, teamSignInReturnPath } from '@/components/teams/entry/teamSignInHome';
import { useAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';

import {
    projectSessionBlockedSurfacePresentation,
    type SessionBlockedSurfaceActionIntent,
    type SessionBlockedSurfaceState,
} from './sessionBlockedSurfaceState';

/**
 * The settled body of a Session whose transcript must not render: denied access, details the owner
 * could not read, a Team that needs another sign-in, or encrypted content this viewer cannot open yet. It states the exact condition and the one next step, and it
 * never shows progress for work nobody is running.
 */
export const SessionBlockedSurfaceCard = React.memo(function SessionBlockedSurfaceCard(props: Readonly<{
    state: Exclude<SessionBlockedSurfaceState, { kind: 'account_recovery' }>;
    collaborationAvailable: boolean;
    /** The Session's Home, whose Account setup this device may be finishing. */
    serverId: string | null;
    /** Performs what only the Session's own view can; the Team sign-in needs nothing from it. */
    onAction?: (intent: SessionBlockedSurfaceActionIntent) => void | Promise<unknown>;
}>) {
    const { theme } = useUnistyles();
    const selfEnrollment = useAccountPqSelfEnrollment(props.serverId);
    const presentation = projectSessionBlockedSurfacePresentation(props.state, {
        collaborationAvailable: props.collaborationAvailable,
        selfEnrollment,
    });
    const { onAction, serverId } = props;
    const router = useRouter();
    const signInTeamId = props.state.kind === 'team_sign_in_required' ? props.state.signInTeamId : null;
    const runPrimary = React.useCallback(() => {
        if (presentation.action?.intent === 'sign_in_to_team') {
            if (signInTeamId) {
                router.push(teamSignInReturnPath({ teamId: signInTeamId, serverId, returnTo: teamSignInOrigin(readCurrentRouteAddress()) }));
            }
            return undefined;
        }
        return presentation.action ? onAction?.(presentation.action.intent) : undefined;
    }, [onAction, presentation.action, router, serverId, signInTeamId]);
    const runSecondary = React.useCallback(() => {
        return presentation.secondaryAction ? onAction?.(presentation.secondaryAction.intent) : undefined;
    }, [onAction, presentation.secondaryAction]);

    return (
        <SurfaceStateCard
            testID={presentation.testID}
            kind={presentation.kind}
            title={presentation.title}
            reason={presentation.reason}
            diagnosticCode={presentation.diagnosticCode}
            accessibilitySemantics="status"
            icon={(
                <Icon
                    name={presentation.iconName}
                    size={32}
                    color={presentation.kind === 'warning'
                        ? theme.colors.state.warning.foreground
                        : theme.colors.text.secondary}
                />
            )}
            {...(presentation.action
                ? { action: { label: presentation.action.label, onPress: runPrimary } }
                : {})}
            {...(presentation.secondaryAction
                ? { secondaryAction: { label: presentation.secondaryAction.label, onPress: runSecondary } }
                : {})}
        />
    );
});
