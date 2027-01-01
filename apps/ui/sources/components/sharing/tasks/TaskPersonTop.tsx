import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';

import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { createOwnSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { LazySessionChooserModal } from '@/components/sessions/selection/LazySessionChooserModal';
import { editOwnTask } from '@/components/sessions/work/editOwnTask';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { showSessionShareSheet } from '@/components/sessions/collaboration/showSessionShareSheet';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { resolveAccountActorAvatar, resolveAccountActorName, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { presentSharePrincipal } from '../sharePrincipalPresentation';
import { shareRecipientReadinessLabels } from '../shareRecipientReadinessLabels';
import { FormerTaskSession } from './FormerTaskSession';
import { TaskAgentWork } from './TaskAgentWork';
import type { TaskFollower } from './TaskFollowing';
import { TaskPersonView, type TaskPersonAnswer } from './TaskPersonView';
import { useFormerTaskSessions } from './useFormerTaskSessions';
import { useTaskPersonTop } from './useTaskPersonTop';
import type { VisibleTaskRecipient, VisibleTaskRecipientLeftOut } from './useVisibleTaskJoin';

const openSharing = (target: SessionAddress) => { showSessionShareSheet({ target, focusTarget: 'access' }); };

type Props = TaskPersonTopProps & Readonly<{ accountLifetime: ServerAccountScopeLifetime }>;

/** The work itself, as a Task's first thing: what a person was asked to do, or an agent's Session while it works. */
export function TaskPersonTop(props: Props) {
    if (props.ask !== undefined) return <AskedTaskTop {...props} />;
    return props.claim === undefined ? props.otherwise : <TaskAgentWork scope={props.taskRef.scope} claim={props.claim} />;
}

/** A Task given to a person. */
function AskedTaskTop(props: Props) {
    const { accountLifetime, ...task } = props;
    const { scope } = task.taskRef;
    const { person, agents, agentId, take, decline, write, openWork, worker, audience, audienceFailed, sharing, leave, stopSharing, shareAgain } = useTaskPersonTop(task);
    const { theme } = useUnistyles();
    const navigateToSession = useNavigateToSession();
    // Kept here, because the Task was read before they stopped working on it.
    const [leftSessionId, setLeftSessionId] = React.useState<string>();
    const other = person?.accountId;
    const accountIds = React.useMemo(() => other ? [other, scope.accountId] : [], [other, scope.accountId]);
    const { accounts } = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: other !== undefined, accountLifetime });
    const [choosing, setChoosing] = React.useState(false);
    const chooseLead = () => {
        if (choosing || !accountLifetime.isCurrent()) return;
        Modal.show({ component: LazySessionChooserModal, closeOnBackdrop: true, props: {
            title: t('stayInCharge.chooseLead'), subtitle: t('stayInCharge.chooseLeadWhy'), testID: 'task-accepted-lead-chooser',
            searchPlaceholder: t('sessionWork.putUnder.search'), emptyStateLabel: t('transcript.selection.sendTo.noResults'),
            readPage: createOwnSessionPageReader(scope.serverId, () => true),
            onSelectSession: async ({ sessionId }: Readonly<{ sessionId: string }>) => {
                if (!accountLifetime.isCurrent()) return;
                setChoosing(true);
                try {
                    const { error } = await editOwnTask(scope, task.taskRef, { expectedVersion: task.version, expectedLeadSessionId: null,
                        fields: { assignee: { kind: 'session', sessionId } } });
                    if (!accountLifetime.isCurrent()) return;
                    if (error) Modal.alert(t('common.error'), error);
                    else await props.onLeadChanged?.();
                } finally {
                    setChoosing(false);
                }
            },
            onDismiss: () => undefined,
        } });
    };
    const lead = props.canChooseSavedLead ? <RoundButton testID="task-accepted-choose-lead" size="small" display="secondary"
        title={t('stayInCharge.chooseLead')} disabled={choosing} onPress={chooseLead} /> : null;
    const formerWorkers = useFormerTaskSessions({ taskRef: task.taskRef, linkedSessionIds: props.linkedSessionIds, claimSessionId: props.claim?.sessionId });
    const formerIds = [...new Set([props.releasedClaim?.sessionId, leftSessionId, ...formerWorkers])].flatMap(id => id === undefined || id === props.claim?.sessionId ? [] : [id]);
    const former = formerIds.length === 0 ? null : formerIds.map(sessionId => <FormerTaskSession key={sessionId} {...sharing} sessionId={sessionId}
        onSharing={() => openSharing({ serverId: scope.serverId, sessionId })} />);
    // Whoever can only view the Task by now can't answer: for them it is an ordinary page.
    if (!person || (person.kind === 'asked' && !props.canEdit)) return <>
        {props.otherwise}
        {lead}
        {former}
    </>;
    const face = (accountId: string, size: number) =>
        <Avatar {...resolveAccountActorAvatar({ serverId: scope.serverId, accountId }, accounts.get(accountId) ?? null, scope)} size={size} />;
    const answer = async (input: TaskPersonAnswer) => {
        const result = await (input.kind === 'take' ? take(input) : decline(input));
        return 'status' in result && result.status === 'applied';
    };
    const follower = ({ principal, name }: Pick<VisibleTaskRecipient, 'principal' | 'name'>, shared: boolean, cannot?: string): TaskFollower => {
        const { key, displayName } = presentSharePrincipal({ ref: principal, name });
        return principal.kind === 'account' ? { key, name: displayName, face: face(principal.accountId, 28), shared, cannot }
            : { key, name: displayName, face: <Icon name="users" size={28} color={theme.colors.text.secondary} />, shared, cannot, collective: true };
    };
    const cannotFollow = ({ reason, principal }: VisibleTaskRecipientLeftOut) => reason === 'not_shared' ? t('sessionWork.cameBack.person.notShared')
        : t(principal.kind === 'account' ? 'sessionWork.cameBack.person.notShareable' : 'sessionWork.cameBack.person.teamNeedsMore');
    const followersOf = ({ recipients, leftOut }: Readonly<{ recipients: readonly VisibleTaskRecipient[]; leftOut: readonly VisibleTaskRecipientLeftOut[] }>) => [
        ...recipients.map(recipient => follower(recipient, true, shareRecipientReadinessLabels(recipient.readiness, false).join(' · ') || undefined)),
        ...leftOut.map(row => follower(row, false, cannotFollow(row))),
    ];
    // Only an answered read says that somebody left; until then, or when it failed, their name isn't known.
    const actor = accounts.get(person.accountId);
    return <><TaskPersonView person={person} name={actor === undefined ? resolveUnknownAccountActorName('value') : resolveAccountActorName(actor, false)}
        serverId={scope.serverId} owningTask={{ ownerAccountId: task.taskRef.ownerAccountId, taskId: task.taskRef.taskId }} face={size => face(person.accountId, size)} viewerFace={size => face(scope.accountId, size)}
        agents={agents} agentId={agentId} onAnswer={answer} onWrite={write} onFoot={props.onFoot}
        title={props.title} open={openWork} followersOf={followersOf}
        work={{
            worker, followers: audience && followersOf(audience), followersUnread: audienceFailed, sharedWithOthers: audience?.sharedWithOthers === true, losesView: audience?.losesView ?? [], onSharing: openSharing,
            onStopSharing: async named => (await stopSharing(named)).kind === 'stopped',
            onShareAgain: async () => (await shareAgain()).kind === 'shared',
            onOpen: session => void navigateToSession(session.sessionId, { serverId: session.serverId }),
            onLeave: async () => {
                const left = (await leave()).kind === 'left';
                if (left) setLeftSessionId(props.claim?.sessionId);
                return left;
            },
        }}
        completion={props.completion} otherwise={props.otherwise} former={former} />{lead}</>;
}
