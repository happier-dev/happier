import * as React from 'react';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ReturnedEdition } from '@/components/results/ReturnedEdition';
import type { SessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { ClosedScreen, OpenScreen } from './ClosedScreen';
import type { PersonOnTask } from './personOnTask';
import { readFollowingSentence, readLeaveSentence, TaskFollowedLine, TaskFollowersScreen, TaskLiveScreen, TaskMannerChoice, TaskReadAlongLine, type StopSharingPress, type TaskFollower, type TaskWorkManner } from './TaskFollowing';
import type { OpenWorkResult, OpenWorkState } from './useTaskOpenWork';
import type { DeclineTaskInput, TakeTaskInput } from './useTaskPersonTop';
import type { TaskWorker } from './useTaskWorker';
import type { VisibleTaskRecipient } from './visibleTaskRoster';

const HAND = 'hand';

export type TaskPersonAnswer = Readonly<{ kind: 'take' } & TakeTaskInput> | Readonly<{ kind: 'decline' } & DeclineTaskInput>;
export type TaskPersonViewProps = Readonly<{
    person: PersonOnTask;
    name: string;
    /** The Task's own title, which the person's computer shows as what is worked on. */
    title: string;
    serverId: string;
    owningTask?: TaskResourceAddressV1;
    face: (size: number) => React.ReactNode;
    viewerFace: (size: number) => React.ReactNode;
    agents: readonly Readonly<{ agentId: string; name: string }>[];
    agentId: string | null;
    /** Whether the answer was saved. */
    onAnswer: (answer: TaskPersonAnswer) => Promise<boolean>;
    onWrite: () => void;
    /** Taking it so that the Task's people can follow the work: what would start, and the start itself. */
    open: Readonly<{ state: OpenWorkState; choose: (agentId: string | null) => void; take: () => Promise<OpenWorkResult> }>;
    followersOf: (preview: Extract<OpenWorkState, { kind: 'ready' }>['preview']) => readonly TaskFollower[];
    /** The Session that works on it in the open. */
    work: Readonly<{
        worker: TaskWorker;
        /** Everybody else on the Task and whether they can follow, for the person whose Session it is; null until known. */
        followers: readonly TaskFollower[] | null; followersUnread: boolean;
        /** Somebody outside the Task was let into the Session. */
        sharedWithOthers: boolean;
        /** Who loses View when they stop sharing. */
        losesView: readonly VisibleTaskRecipient[];
        /** Whether the change went through. */
        onLeave: () => Promise<boolean>; onStopSharing: StopSharingPress; onShareAgain: () => Promise<boolean>;
        onOpen: (session: SessionAddress) => void; onSharing: (session: SessionAddress) => void;
    }>;
    /** The answer to a question stands at the page's foot, so it stays in view on a long Task. `null`: no foot. */
    onFoot: (foot: React.ReactNode | null) => void;
    completion?: React.ReactNode;
    otherwise?: React.ReactNode;
    /** The viewer's own Sessions that no longer work on it, each said while somebody can still read it. */
    former?: React.ReactNode;
}>;

/**
 * The top of a Task given to a person (lab agents-at-work, story 11): the question to whoever is asked, that nobody
 * answered yet, the closed screen while they work on their own, and what they brought back. `completion`, the Task's own
 * Mark as done, belongs to their result; `otherwise` stands under everything else.
 */
export function TaskPersonView(props: TaskPersonViewProps) {
    const { person, name } = props;
    if (person.kind === 'returned') {
        const card = <ReturnedCard person={person} name={name} face={props.face(20)} serverId={props.serverId} owningTask={props.owningTask} completion={props.completion} />;
        return props.former ? <View style={styles.stack}>{card}{props.former}</View> : card;
    }
    // On the closed screen it stands instead of "Only you see how you do it", which may be untrue then.
    const onClosed = person.kind === 'mine' || (person.kind === 'working' && person.mine && props.work.worker.kind === 'closed');
    return <View style={styles.stack}>
        {person.kind === 'asked' ? <Asked {...props} />
            : person.kind === 'working' ? <Working {...props} person={person} />
            : person.kind === 'onIt' || person.kind === 'mine' ? <OnIt person={person} name={name} followed={onClosed ? props.former : undefined} />
                : <NotTaken person={person} name={name} face={props.face(40)} onWrite={person.kind === 'waiting' ? props.onWrite : undefined} />}
        {props.otherwise}
        {onClosed ? null : props.former}
    </View>;
}

/** A sentence with the person's name standing out in it, wherever the language puts it. */
function Named({ sentence, name }: Readonly<{ sentence: string; name: string }>) {
    const at = sentence.indexOf(name);
    if (at < 0) return <Text variant="body">{sentence}</Text>;
    return <Text variant="body">{sentence.slice(0, at)}<Text variant="body" emphasis="semiBold">{name}</Text>{sentence.slice(at + name.length)}</Text>;
}

function Asked(props: TaskPersonViewProps) {
    const { name, open } = props;
    const [line, setLine] = React.useState('');
    const [pressed, setPressed] = React.useState<'take' | 'decline' | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [chosen, setChosen] = React.useState<string | null>(null);
    const who = chosen ?? props.agentId ?? HAND;
    const words = line.trim() || undefined;
    const [manner, setManner] = React.useState<TaskWorkManner>('own');
    const [refused, setRefused] = React.useState<Exclude<OpenWorkResult, { kind: 'taken' }> | null>(null);
    // By hand nothing runs that anybody could follow.
    const openAgentId = manner === 'open' && who !== HAND ? who : null;
    const { choose, state } = open;
    React.useEffect(() => { choose(openAgentId); }, [choose, openAgentId]);
    const ready = openAgentId !== null && state.kind === 'ready' ? state : null;
    const followers = ready ? props.followersOf(ready.preview) : null;
    const canTake = openAgentId === null || ready?.preview.take.kind === 'allowed';
    const needsEdit = ready?.preview.take.kind === 'refused';
    const settle = React.useRef<(kind: 'take' | 'decline') => void>(() => {});
    settle.current = kind => {
        setPressed(kind); setFailed(false); setRefused(null);
        if (kind === 'take' && openAgentId !== null) {
            void open.take().then(result => setRefused(result.kind === 'taken' ? null : result), () => setFailed(true)).finally(() => setPressed(null));
            return;
        }
        void props.onAnswer(kind === 'decline' ? { kind, line: words }
            : { kind, line: words, ...(who === HAND ? { by: 'hand' as const } : { by: 'agent' as const, agentId: who }) })
            .then(saved => setFailed(!saved), () => setFailed(true)).finally(() => setPressed(null));
    };
    const byline = <View style={styles.byline}>{props.face(28)}<Named sentence={t('sessionWork.cameBack.person.asksYou', { name })} name={name} /></View>;
    const { onFoot } = props;
    const { onSharing } = props.work;
    React.useLayoutEffect(() => {
        const failure = failed ? t('sessionWork.cameBack.person.notSaved') : refused ? readRefusal(refused)
            : needsEdit ? t('sessionWork.cameBack.person.needsEdit') : null;
        const shared = refused && 'session' in refused ? refused.session : null;
        onFoot(<AnswerFoot pressed={pressed} failure={failure} canTake={canTake} onPress={kind => settle.current(kind)}
            onSharing={shared ? () => onSharing(shared) : undefined} />);
    }, [canTake, failed, needsEdit, onFoot, onSharing, pressed, refused]);
    React.useLayoutEffect(() => () => onFoot(null), [onFoot]);
    return <View testID="task-person:asked" style={styles.asked}>
        {byline}
        <View style={styles.window}>{openAgentId !== null ? <TaskFollowersScreen agentId={openAgentId} agentName={props.agents.find(agent => agent.agentId === openAgentId)?.name ?? openAgentId}
            title={props.title} followers={followers} onRetry={() => { choose(null); choose(openAgentId); }}
            failure={state.kind === 'failed' ? t('sessionWork.cameBack.person.cantCheck')
                : state.kind === 'noComputer' ? t('sessionWork.cameBack.person.noComputer') : undefined} /> : <ClosedScreen height={206}>
            <View style={styles.line}>
                <View style={styles.lineFor}>{props.viewerFace(20)}<Text variant="label" emphasis="regular" style={styles.quiet}>{t('sessionWork.cameBack.person.lineFor', { name })}</Text></View>
                <FieldTextInput testID="task-person:line" value={line} onChangeText={setLine} multiline minLines={2} presentation="document" onCard autoCapitalize="sentences"
                    editable={pressed === null} accessibilityLabel={t('sessionWork.cameBack.person.lineFor', { name })} placeholder={t('sessionWork.cameBack.person.ifYouLike')} />
            </View>
        </ClosedScreen>}</View>
        <TaskMannerChoice manner={openAgentId !== null ? 'open' : 'own'} disabled={pressed !== null} label={t('sessionWork.cameBack.person.whatSees', { name })}
            openRefusal={who === HAND ? t('sessionWork.cameBack.person.byHandNobodyFollows') : undefined}
            onChoose={next => { setManner(next); setRefused(null); setFailed(false); }} />
        <Text variant="body" style={styles.caption}>{openAgentId !== null ? followers ? readFollowingSentence(followers) : ' ' : `${who === HAND ? `${t('sessionWork.cameBack.person.byHandNobodyFollows')} ` : ''}${words ? t('sessionWork.cameBack.person.seesLine', { name }) : t('sessionWork.cameBack.person.seesNoLine', { name })}`}</Text>
        <WhoDoesIt agents={props.agents} viewerFace={props.viewerFace} who={who} onChoose={next => { setChosen(next); setRefused(null); }} disabled={pressed !== null}
            where={openAgentId === null ? undefined : ready ? readWhereAndWhoPays(ready.start.account) : t('sessionWork.cameBack.person.whereOnly')} />
    </View>;
}

/** What a press on Take it did instead. Where the Session already runs and is shared, it says so. */
function readRefusal(result: Exclude<OpenWorkResult, { kind: 'taken' }>): string {
    switch (result.kind) {
        case 'audienceChanged': return t('sessionWork.cameBack.person.peopleChanged');
        case 'notStarted': return t('sessionWork.cameBack.person.notStarted');
        case 'notTaken': return t('sessionWork.cameBack.person.notTakenShared');
        case 'notDelivered': return t('sessionWork.cameBack.person.notDelivered');
    }
}

function AnswerFoot({ pressed, failure, canTake, onPress, onSharing }: Readonly<{
    pressed: 'take' | 'decline' | null; failure: string | null; canTake: boolean; onPress: (kind: 'take' | 'decline') => void; onSharing?: () => void;
}>) {
    return <View style={styles.foot}>
        {failure ? <Text testID="task-person:failure" accessibilityRole="alert" variant="body" style={styles.failure}>{failure}</Text> : null}
        {onSharing ? <TextLinkButton testID="task-person:sharing" size="meta" label={t('sessionWork.cameBack.person.stopSharing')} onPress={onSharing} /> : null}
        <RoundButtonSizeScope size="large" presentation="uniform"><View style={styles.answer}>
            <RoundButton testID="task-person:not-now" display="secondary" title={t('sessionWork.cameBack.person.notNow')}
                loading={pressed === 'decline'} disabled={pressed !== null} onPress={() => onPress('decline')} />
            <RoundButton testID="task-person:take" title={t('sessionWork.cameBack.person.takeIt')} style={styles.take}
                loading={pressed === 'take'} disabled={pressed !== null || !canTake} onPress={() => onPress('take')} />
        </View></RoundButtonSizeScope>
    </View>;
}

/** The start only offers the person's own computers, so only the payer differs. A payer not known before the start isn't named. */
function readWhereAndWhoPays(account: SessionStartPreview['account']): string {
    if (account === null || account.kind === 'decidedAtStart' || account.kind === 'unavailable') return t('sessionWork.cameBack.person.whereOnly');
    if (account.kind !== 'teamKey') return t('sessionWork.cameBack.person.where');
    return account.teamName ? t('sessionWork.cameBack.person.whereTeamPays', { team: account.teamName }) : t('sessionWork.cameBack.person.whereOnly');
}

/** Who does it for the person: one of their Agents, or they themselves. Only they see this. */
function WhoDoesIt(props: Readonly<{ agents: TaskPersonViewProps['agents']; viewerFace: TaskPersonViewProps['viewerFace']; who: string; disabled: boolean; where?: string; onChoose: (who: string) => void }>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const items = React.useMemo((): readonly DropdownMenuItem[] => [
        ...props.agents.map(({ agentId, name }) => ({
            id: agentId, category: t('sessionWork.cameBack.person.agents'), title: name,
            subtitle: t('sessionWork.cameBack.person.agentWhere'), icon: <AgentIcon agentId={agentId} size={18} />,
        })),
        { id: HAND, category: t('sessionWork.cameBack.person.people'), title: t('sessionWork.cameBack.person.you'), subtitle: t('sessionWork.cameBack.person.byHand'),
            icon: props.viewerFace(20) },
    ], [props.agents, props.viewerFace]);
    const hand = props.who === HAND;
    const title = hand ? t('sessionWork.cameBack.person.byHand') : t('sessionWork.cameBack.person.agentDoes', { agent: props.agents.find(agent => agent.agentId === props.who)?.name ?? props.who });
    return <DropdownMenu testID="task-person:who-menu" open={open} onOpenChange={setOpen} items={items} selectedId={props.who} showCategoryTitles search
        onSelect={id => { props.onChoose(id); setOpen(false); }} matchTriggerWidth popoverPhonePresentation="sheet"
        popoverAccessibilityLabel={t('sessionWork.cameBack.person.who')}
        trigger={({ toggle }) => <HappierPressable testID="task-person:who" accessibilityRole="button" accessibilityLabel={title} disabled={props.disabled}
            onPress={toggle} style={styles.who}>
            {hand ? props.viewerFace(26) : <View style={styles.whoMark}><AgentIcon agentId={props.who} size={18} /></View>}
            <View style={styles.whoWords}>
                <Text variant="body" emphasis="semiBold">{title}</Text>
                <Text variant="meta" style={styles.quiet}>{hand ? t('sessionWork.cameBack.person.nobodyElse') : props.where ?? t('sessionWork.cameBack.person.where')}</Text>
            </View>
            <Icon name="caret-down" size={14} color={theme.colors.text.secondary} />
        </HappierPressable>} />;
}

/** Their Session works on it in the open. Whoever can't open that Session sees the closed screen instead. */
function Working(props: TaskPersonViewProps & Readonly<{ person: Extract<PersonOnTask, { kind: 'working' }> }>) {
    const { person, name, work } = props;
    const { worker } = work;
    const { theme } = useUnistyles();
    const [menu, setMenu] = React.useState(false);
    if (worker.kind === 'closed') return <OnIt person={{ ...person, kind: person.mine ? 'mine' : 'onIt' }} name={name} followed={person.mine ? props.former : undefined} />;
    const followed = (session: SessionAddress) => <TaskFollowedLine followers={work.followers} unread={work.followersUnread || worker.kind === 'unread'} sharedWithOthers={work.sharedWithOthers} losesView={work.losesView}
        onStop={work.onStopSharing} onShareAgain={work.onShareAgain} onSharing={() => work.onSharing(session)} />;
    if (worker.kind === 'locked' || worker.kind === 'unread') return <OnIt person={{ ...person, kind: person.mine ? 'mine' : 'onIt' }} name={name}
        locked={worker.kind === 'locked' ? worker.session : undefined} followed={person.mine ? followed(worker.session) : undefined} />;
    const session = worker.kind === 'open' ? worker.session : null;
    const leave = () => void Modal.confirm(t('sessionWork.cameBack.person.leaveAsk'), readLeaveSentence(work.followers), {
        cancelText: t('sessionWork.cameBack.person.keepWorking'), confirmText: t('sessionWork.cameBack.person.leave'),
        beforeConfirm: async () => { if (!await work.onLeave()) throw new Error('not_left'); },
        describeFailure: () => t('sessionWork.cameBack.person.notLeft'),
    });
    return <View testID="task-person:working" style={styles.stack}>
        <View style={styles.head}>
            {props.face(28)}
            <View style={styles.headWords}>{person.mine ? <Text variant="body" emphasis="semiBold">{t('sessionWork.cameBack.person.youOnIt')}</Text>
                : <Named sentence={t('sessionWork.cameBack.person.onIt', { name })} name={name} />}</View>
            {person.mine && session ? <DropdownMenu testID="task-person:more-menu" open={menu} onOpenChange={setMenu} selectedId={null}
                items={[{ id: 'leave', testID: 'task-person:leave', title: t('sessionWork.cameBack.person.leave') }]} onSelect={() => { setMenu(false); leave(); }}
                popoverAccessibilityLabel={t('common.moreActions')}
                trigger={({ toggle }) => <IconButton testID="task-person:more" accessibilityLabel={t('common.moreActions')}
                    icon={<Icon name="dots-three" size={18} color={theme.colors.text.secondary} />} onPress={toggle} />} /> : null}
        </View>
        {session ? <TaskLiveScreen session={session} onOpen={() => work.onOpen(session)}
            label={person.mine ? t('sessionWork.cameBack.person.openYourSession') : t('sessionWork.cameBack.person.openSession', { name })} />
            : <OpenScreen height={252}><View style={styles.reading}><ActivitySpinner accessibilityLabel={t('common.loading')} /></View></OpenScreen>}
        {!session ? null : person.mine ? followed(session) : <TaskReadAlongLine />}
    </View>;
}

/** They work on it, and how stays with them: the blinds are down, with what they said on them. */
function OnIt({ person, name, locked, followed }: Readonly<{ person: Extract<PersonOnTask, { kind: 'waiting' | 'onIt' | 'mine' | 'givenBack' }>; name: string; locked?: SessionAddress; followed?: React.ReactNode }>) {
    const mine = person.kind === 'mine';
    return <ClosedWork title={mine ? t('sessionWork.cameBack.person.youOnIt') : t('sessionWork.cameBack.person.onIt', { name })}
        said={person.line} quiet={mine ? t('sessionWork.cameBack.person.onlyYouSee') : t('sessionWork.cameBack.person.onlyResult')} locked={locked} followed={followed} />;
}

/** Work that this reader can't see: who is on it, and what they get to know. */
export function ClosedWork({ height = 252, title, said, quiet, locked, followed }: Readonly<{ height?: number; title: string; said?: string; quiet: string; locked?: SessionAddress; followed?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return <View testID="task-person:on-it" style={styles.stack}>
        <ClosedScreen height={height}>
            <View style={styles.said}>
                <Text variant="body" emphasis="semiBold" style={styles.centered}>{title}</Text>
                {said ? <Text variant="lead" style={styles.centered}>{t('sessionWork.cameBack.person.said', { line: said })}</Text> : null}
            </View>
        </ClosedScreen>
        {locked ? <TaskReadAlongLine locked={locked} /> : followed ? null : <View style={styles.byline}>
            <Icon name="lock" size={14} color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.quiet}>{quiet}</Text>
        </View>}
        {followed}
    </View>;
}

/** Asked and not answered yet, or given back: nobody works on it. */
function NotTaken(props: Readonly<{ person: Extract<PersonOnTask, { kind: 'waiting' | 'onIt' | 'mine' | 'givenBack' }>; name: string; face: React.ReactNode; onWrite?: () => void }>) {
    const { person, name } = props;
    const back = person.kind === 'givenBack';
    return <View testID={back ? 'task-person:given-back' : 'task-person:waiting'} style={styles.empty}>
        {props.face}
        <Text variant="lead" emphasis="medium" style={styles.centered}>{back ? t('sessionWork.cameBack.person.gaveBack', { name }) : t('sessionWork.cameBack.person.notAnswered', { name })}</Text>
        {back ? person.line ? <Text variant="body" style={[styles.quiet, styles.centered]}>{t('sessionWork.cameBack.person.said', { line: person.line })}</Text> : null
            : <Text variant="body" style={[styles.quiet, styles.centered]}>{t('sessionWork.cameBack.person.decides', { name })}</Text>}
        {props.onWrite ? <RoundButton testID="task-person:write" size="small" display="secondary" title={t('sessionWork.cameBack.person.writeTo', { name })} onPress={props.onWrite} /> : null}
    </View>;
}

/** What they brought back leads the Task: their words, the version they chose, and the one step that ends it. */
function ReturnedCard(props: Readonly<{ person: Extract<PersonOnTask, { kind: 'returned' }>; name: string; face: React.ReactNode; serverId: string; owningTask?: TaskResourceAddressV1; completion?: React.ReactNode }>) {
    const { person, name } = props;
    return <View testID="task-person:returned" style={styles.returned}>
        <View style={styles.from}>{props.face}
            <Text variant="body" emphasis="semiBold">{t('sessionWork.cameBack.person.cameBack')}</Text>
            <Text variant="body" style={styles.quiet}>{t('sessionWork.cameBack.person.from', { name })}</Text>
        </View>
        {person.words ? <Text variant="title" selectable>{person.words}</Text> : null}
        <ReturnedEdition testID="task-person:edition" serverId={props.serverId} artifactId={person.edition.artifactId}
            bodyVersion={person.edition.bodyVersion} owningTask={props.owningTask} title={person.edition.title} />
        {props.completion ? <View style={styles.completion}>{props.completion}</View> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    stack: { gap: 16 },
    window: { width: '100%', maxWidth: 400, alignSelf: 'center' },
    asked: { width: '100%', maxWidth: 460, alignSelf: 'center', gap: 16, paddingVertical: 8 },
    byline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    headWords: { flex: 1, minWidth: 0 },
    line: { padding: 10, gap: 8 },
    lineFor: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
    quiet: { color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    caption: { color: theme.colors.text.secondary, textAlign: 'center', marginBottom: 8 },
    failure: { color: theme.colors.text.destructive, textAlign: 'center' },
    who: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 14,
        borderWidth: 1, borderColor: theme.colors.border.default },
    reading: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
    whoMark: { width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: theme.colors.border.default, alignItems: 'center', justifyContent: 'center' },
    whoWords: { flex: 1, minWidth: 0, gap: 2 },
    foot: { gap: 8, alignItems: 'stretch' },
    answer: { flexDirection: 'row', gap: 8, width: '100%', maxWidth: 400, alignSelf: 'center' },
    take: { flexGrow: 1, flexShrink: 1 },
    said: { paddingVertical: 14, paddingHorizontal: 18, gap: 5 },
    empty: { minHeight: 216, padding: 20, gap: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 16, borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    returned: { gap: 10, padding: 18, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    from: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    completion: { alignItems: 'flex-start' },
}));
