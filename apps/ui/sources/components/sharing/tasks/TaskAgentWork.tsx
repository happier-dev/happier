import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { readSessionAgentLabel } from '@/components/sessions/companion/summary/useSessionSummaryModel';
import { useSessionMachinePresenceId } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionOwnAccountName } from '@/components/sessions/model/useSessionOwnAccountName';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine, useServerScopedMachineLabelState, useSession } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';

import { OpenScreen } from './ClosedScreen';
import { TaskLiveScreen } from './TaskFollowing';
import { ClosedWork } from './TaskPersonView';
import { useTaskWorker } from './useTaskWorker';

/**
 * An agent works on a Task that nobody was asked to take: its Session, for everybody who may open it. Anybody else sees
 * the closed screen and nothing of the Session.
 */
export function TaskAgentWork({ scope, claim }: Readonly<{ scope: ServerAccountScope; claim: TodoClaimAttemptBindingV1 }>) {
    const worker = useTaskWorker({ scope, claim });
    const navigateToSession = useNavigateToSession();
    const session = useSession(worker.kind === 'open' ? worker.session.sessionId : '', scope.serverId);
    const phone = useDeviceType() === 'phone', height = phone ? 226 : 262, room = phone ? styles.overNotes : styles.overProperties;
    if (worker.kind === 'unread') return null;
    if (worker.kind === 'closed' || worker.kind === 'locked') return <View style={room}><ClosedWork height={height} title={t('sessionWork.cameBack.person.agentOnIt')}
        quiet={t('sessionWork.cameBack.person.onlyResult')} locked={worker.kind === 'locked' ? worker.session : undefined} /></View>;
    if (worker.kind === 'reading') return <View style={room}><OpenScreen height={height}><View style={styles.reading}><ActivitySpinner accessibilityLabel={t('common.loading')} /></View></OpenScreen></View>;
    const mine = session?.ownerAccountId === scope.accountId;
    return <View testID="task-agent-work" style={room}>
        <TaskLiveScreen session={worker.session} height={height} title={session ? readSessionAgentLabel(session) ?? undefined : undefined}
            label={mine ? t('sessionWork.cameBack.person.openYourSession') : t('runs.openSession')}
            onOpen={() => void navigateToSession(worker.session.sessionId, { serverId: worker.session.serverId })} />
        {session ? <WorkPlace session={session} serverId={scope.serverId} mine={mine} /> : null}
    </View>;
}

/** Whose computer and whose account, as far as the Session's own page shows them to this reader. */
function WorkPlace({ session, serverId, mine }: Readonly<{ session: Session; serverId: string; mine: boolean }>) {
    const { theme } = useUnistyles();
    const machineId = useSessionMachinePresenceId(session.id, serverId);
    const machine = useServerScopedMachine(serverId, machineId);
    const opening = useServerScopedMachineLabelState(serverId, machineId) === undefined;
    const owner = machine?.isShared ? machine.access?.custodian.displayName?.trim() : undefined;
    const { machineId: ownMachineId, host } = readSessionOwnerMetadataView(session) ?? {};
    const computer = owner ? t('sessionWork.cameBack.person.theirComputer', { name: owner })
        : mine && machine && !machine.isShared ? t('sessionWork.cameBack.person.yourComputer')
        : !machineId ? host
        : opening && !machine ? machineId === ownMachineId ? host : null
        : getSessionMachineLabel({ machineId, machine, session: { machineId: ownMachineId, host } });
    const account = useSessionOwnAccountName(mine ? session : null);
    const line = joinHappierFacts(computer, account ? t('sessionWork.cameBack.person.yourAccount', { account }) : null);
    return line ? <View testID="task-agent-work:place" style={styles.place}>
        <Icon name="laptop" size={14} color={theme.colors.text.secondary} />
        <Text variant="meta" style={styles.words}>{line}</Text>
    </View> : null;
}

const styles = StyleSheet.create(theme => ({
    overNotes: { paddingBottom: theme.space.s20 },
    overProperties: { paddingBottom: theme.space.s8 },
    reading: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
    place: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 13 },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
