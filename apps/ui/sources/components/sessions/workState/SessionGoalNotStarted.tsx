import * as React from 'react';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { t } from '@/text';

import { useSessionGoalControlEntry } from './openSessionGoalControl';
import { useSessionGoalStanding } from './useSessionGoalStanding';
import { useSessionGoalStart } from './useSessionGoalStart';

/**
 * A conversation whose goal is saved and in which nothing has run yet: the goal itself, and Start now.
 * Changing it opens the composer's one Goal control.
 */
export function SessionGoalNotStarted(props: Readonly<{
    sessionId: string;
    serverId: string | null;
    goal: SessionWorkStateItem;
}>) {
    const entry = useSessionGoalControlEntry({ sessionId: props.sessionId, serverId: props.serverId });
    const { standing, start } = useSessionGoalStanding({
        sessionId: props.sessionId,
        serverId: props.serverId,
        goal: props.goal,
        enabled: entry.available,
    });
    return (
        <SessionGoalNotStartedView
            goal={props.goal}
            {...useSessionGoalStart({ standing, start })}
            onChange={entry.available ? () => entry.open() : null}
        />
    );
}

export function SessionGoalNotStartedView(props: Readonly<{
    goal: Pick<SessionWorkStateItem, 'title'>;
    run: () => void;
    starting: boolean;
    error: string | null;
    /** Null for somebody who may only read this Session: they see the goal, not its controls. */
    onChange: (() => void) | null;
}>) {
    return (
        <EmptyState
            layout="centered"
            scene="sessionStarting"
            title={props.goal.title}
            subtitle={props.error ?? t('goalControl.standing.thisIsTheGoal')}
            titleTestID="session-goal-not-started.title"
            subtitleTestID="session-goal-not-started.line"
            {...(props.onChange ? {
                primaryAction: {
                    label: t('goalControl.standing.start'),
                    onPress: props.run,
                    busy: props.starting,
                    testID: 'session-goal-not-started.start',
                },
                secondaryAction: {
                    label: t('goalControl.standing.change'),
                    onPress: props.onChange,
                    testID: 'session-goal-not-started.change',
                },
            } : {})}
        />
    );
}
