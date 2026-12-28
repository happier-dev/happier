import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';

import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';

import {
    projectSessionBlockedSurfacePresentation,
    type SessionBlockedSurfaceActionIntent,
    type SessionBlockedStateWithCopy,
    type SessionBlockedSurfaceState,
} from './sessionBlockedSurfaceState';

/**
 * The settled body of a Session whose transcript must not render: denied access, details the owner
 * could not read, a Team that needs another sign-in, or encrypted content this viewer cannot open yet. It states the exact condition and the one next step, and it
 * never shows progress for work nobody is running.
 */
export const SessionBlockedSurfaceCard = React.memo(function SessionBlockedSurfaceCard({ state, ...props }: SessionBlockedSurfaceCardProps
    & Readonly<{ state: Exclude<SessionBlockedSurfaceState, { kind: 'account_recovery' }> }>) {
    return state.kind === 'team_sign_in_required'
        ? <TeamSignInRequiredCard testID="session-team-sign-in-required" teamId={state.signInTeamId} serverId={props.serverId} />
        : <SessionBlockedStateCard {...props} state={state} />;
});

type SessionBlockedSurfaceCardProps = Readonly<{
    collaborationAvailable: boolean;
    serverId: string | null;
    /** The Home Account whose encryption setup this device may be finishing. */
    accountScope?: ServerAccountScope;
    /** Performs what only the Session's own view can; the Team sign-in needs nothing from it. */
    onAction?: (intent: SessionBlockedSurfaceActionIntent) => void | Promise<unknown>;
}>;

function SessionBlockedStateCard(props: SessionBlockedSurfaceCardProps & Readonly<{ state: SessionBlockedStateWithCopy }>) {
    const { theme } = useUnistyles();
    const selfEnrollment = useAccountPqSelfEnrollment(props.accountScope);
    const presentation = projectSessionBlockedSurfacePresentation(props.state, {
        collaborationAvailable: props.collaborationAvailable,
        selfEnrollment,
    });
    const { onAction } = props;
    const runPrimary = React.useCallback(() => {
        return presentation.action ? onAction?.(presentation.action.intent) : undefined;
    }, [onAction, presentation.action]);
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
}
