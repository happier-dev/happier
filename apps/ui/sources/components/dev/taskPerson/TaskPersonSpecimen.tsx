import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { TaskFollower } from '@/components/sharing/tasks/TaskFollowing';
import { TaskPersonView } from '@/components/sharing/tasks/TaskPersonView';
import type { PersonOnTask } from '@/components/sharing/tasks/personOnTask';
import type { OpenWorkState } from '@/components/sharing/tasks/useTaskOpenWork';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

const LINE = 'On it, before lunch.';
const RETURNED = { kind: 'returned', accountId: 'sam', words: 'Seven out of ten leave at the shipping step. The price appears too late.',
    edition: { artifactId: 'specimen', bodyVersion: 2, title: 'Checkout drop, February' } } as const;
const SCENES: Readonly<Record<string, Readonly<{ person: PersonOnTask; name: string; hand?: boolean; completes?: boolean }>>> = {
    asked: { person: { kind: 'asked', accountId: 'nora' }, name: 'Nora' },
    askedHand: { person: { kind: 'asked', accountId: 'nora' }, name: 'Nora', hand: true },
    waiting: { person: { kind: 'waiting', accountId: 'sam' }, name: 'Sam' },
    onIt: { person: { kind: 'onIt', accountId: 'sam', line: LINE }, name: 'Sam' },
    mine: { person: { kind: 'mine', accountId: 'sam', line: LINE }, name: 'Sam' },
    gaveBack: { person: { kind: 'givenBack', accountId: 'sam', line: 'I’m away until Thursday.' }, name: 'Sam' },
    returned: { person: { ...RETURNED, done: false }, name: 'Sam', completes: true },
    working: { person: { kind: 'working', accountId: 'sam', mine: true }, name: 'Sam' },
    follows: { person: { kind: 'working', accountId: 'sam', mine: false }, name: 'Sam' },
    done: { person: { ...RETURNED, done: true }, name: 'Sam' },
};
const AGENTS = [{ agentId: 'claude', name: 'Claude' }, { agentId: 'codex', name: 'Codex' }];
const FOLLOWERS: readonly TaskFollower[] = [
    { key: 'nora', name: 'Nora', face: <Avatar id="nora" size={28} />, shared: true },
    { key: 'kim', name: 'Kim', face: <Avatar id="kim" size={28} />, shared: true, cannot: 'Encryption isn’t set up yet' },
];
const START: OpenWorkState = { kind: 'ready', preview: { startInput: {}, recipients: [], leftOut: [], take: { kind: 'allowed' }, target: { kind: 'agent', identity: { pluginId: 'happier-agent-claude', localId: 'claude' } }, computer: { id: 'laptop', name: 'Sam’s laptop' } },
    start: { runsOn: { kind: 'known', computerId: 'laptop', computerName: 'Sam’s laptop' },
        account: { kind: 'ownSignIn', agentName: 'Claude', computerName: 'Sam’s laptop', agentTargetKey: 'claude', computerId: 'laptop' } } };
const noop = () => {};
const refuse = () => new Promise<boolean>(resolve => { setTimeout(() => resolve(false), 1200); });

/** Dev-only: what stands first on a Task given to a person, in each of its states. */
export function TaskPersonSpecimen({ scene = 'asked', session }: Readonly<{ scene?: string; session?: SessionAddress }>) {
    const { person, name, hand, completes } = SCENES[scene] ?? SCENES.asked!;
    const [foot, setFoot] = React.useState<React.ReactNode>(null);
    return <View style={styles.screen}><ScrollView contentContainerStyle={styles.page}>
        <View><Text variant="title">Explain the checkout drop</Text></View>
        <TaskPersonView person={person} name={name} title="Explain the checkout drop" serverId="specimen" face={size => <Avatar id={person.accountId} size={size} />}
            viewerFace={size => <Avatar id="viewer" size={size} />} agents={AGENTS} agentId={hand ? null : 'claude'} onAnswer={refuse} onWrite={noop} onFoot={setFoot}
            open={{ state: START, choose: async () => {}, take: async () => ({ kind: 'audienceChanged' }) }} followersOf={() => FOLLOWERS}
            work={{ worker: session ? { kind: 'open', session } : { kind: 'reading' }, followers: FOLLOWERS, followersUnread: false, sharedWithOthers: false, losesView: [{ principal: { kind: 'account', accountId: 'nora' }, name: 'Nora' }], onLeave: async () => false, onStopSharing: async () => false, onShareAgain: async () => false, onOpen: noop, onSharing: noop }}
            completion={completes ? <RoundButton size="normal" display="secondary" title="Mark as done" onPress={noop} /> : undefined} />
    </ScrollView>{foot ? <PagePinnedBar style={styles.foot}>{foot}</PagePinnedBar> : null}</View>;
}

const styles = StyleSheet.create(theme => ({
    screen: { flex: 1 },
    foot: { paddingTop: theme.space.s12, paddingHorizontal: theme.space.s16 },
    page: { padding: theme.space.s16, gap: theme.space.s16, maxWidth: 720, width: '100%', alignSelf: 'center' },
}));
