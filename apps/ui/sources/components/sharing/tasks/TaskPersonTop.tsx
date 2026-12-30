import * as React from 'react';
import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';

import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { resolveAccountActorAvatar, resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { TaskPersonView, type TaskPersonAnswer } from './TaskPersonView';
import { useTaskPersonTop } from './useTaskPersonTop';

/** A Task given to a person, as its page's first thing. Any other Task shows only `otherwise`. */
export function TaskPersonTop(props: TaskPersonTopProps & Readonly<{ accountLifetime: ServerAccountScopeLifetime }>) {
    const { accountLifetime, ...task } = props;
    const { scope } = task.taskRef;
    const { person, agents, agentId, take, decline, write } = useTaskPersonTop(task);
    const other = person?.accountId;
    const accountIds = React.useMemo(() => other ? [other, scope.accountId] : [], [other, scope.accountId]);
    const { accounts } = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: other !== undefined, accountLifetime });
    // Whoever can only view the Task by now can't answer: for them it is an ordinary page.
    if (!person || (person.kind === 'asked' && !props.canEdit)) return <>{props.otherwise}</>;
    const face = (accountId: string, size: number) =>
        <Avatar {...resolveAccountActorAvatar({ serverId: scope.serverId, accountId }, accounts.get(accountId) ?? null, scope)} size={size} />;
    const answer = async (input: TaskPersonAnswer) => {
        const result = await (input.kind === 'take' ? take(input) : decline(input));
        return 'status' in result && result.status === 'applied';
    };
    return <TaskPersonView person={person} name={resolveAccountActorName(accounts.get(person.accountId) ?? { profile: null }, false)}
        serverId={scope.serverId} face={size => face(person.accountId, size)} viewerFace={size => face(scope.accountId, size)}
        agents={agents} agentId={agentId} onAnswer={answer} onWrite={write} onFoot={props.onFoot} completion={props.completion} otherwise={props.otherwise} />;
}
