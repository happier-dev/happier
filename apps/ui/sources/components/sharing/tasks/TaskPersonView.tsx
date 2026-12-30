import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ReturnedEdition } from '@/components/results/ReturnedEdition';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { ClosedScreen } from './ClosedScreen';
import type { PersonOnTask } from './personOnTask';
import type { DeclineTaskInput, TakeTaskInput } from './useTaskPersonTop';

const HAND = 'hand';

export type TaskPersonAnswer = Readonly<{ kind: 'take' } & TakeTaskInput> | Readonly<{ kind: 'decline' } & DeclineTaskInput>;
export type TaskPersonViewProps = Readonly<{
    person: PersonOnTask;
    name: string;
    serverId: string;
    face: (size: number) => React.ReactNode;
    viewerFace: (size: number) => React.ReactNode;
    agents: readonly Readonly<{ agentId: string; name: string }>[];
    agentId: string | null;
    /** Whether the answer was saved. */
    onAnswer: (answer: TaskPersonAnswer) => Promise<boolean>;
    onWrite: () => void;
    /** The answer to a question stands at the page's foot, so it stays in view on a long Task. `null`: no foot. */
    onFoot: (foot: React.ReactNode | null) => void;
    completion?: React.ReactNode;
    otherwise?: React.ReactNode;
}>;

/**
 * The top of a Task given to a person (lab agents-at-work, story 11): the question to whoever is asked, that nobody
 * answered yet, the closed screen while they work on their own, and what they brought back. `completion`, the Task's own
 * Mark as done, belongs to their result; `otherwise` stands under everything else.
 */
export function TaskPersonView(props: TaskPersonViewProps) {
    const { person, name } = props;
    if (person.kind === 'returned') {
        return <ReturnedCard person={person} name={name} face={props.face(20)} serverId={props.serverId} completion={props.completion} />;
    }
    return <View style={styles.stack}>
        {person.kind === 'asked' ? <Asked {...props} />
            : person.kind === 'onIt' || person.kind === 'mine' ? <OnIt person={person} name={name} />
                : <NotTaken person={person} name={name} face={props.face(40)} onWrite={person.kind === 'waiting' ? props.onWrite : undefined} />}
        {props.otherwise}
    </View>;
}

/** A sentence with the person's name standing out in it, wherever the language puts it. */
function Named({ sentence, name }: Readonly<{ sentence: string; name: string }>) {
    const at = sentence.indexOf(name);
    if (at < 0) return <Text variant="body">{sentence}</Text>;
    return <Text variant="body">{sentence.slice(0, at)}<Text variant="body" emphasis="semiBold">{name}</Text>{sentence.slice(at + name.length)}</Text>;
}

function Asked(props: TaskPersonViewProps) {
    const { name } = props;
    const [line, setLine] = React.useState('');
    const [pressed, setPressed] = React.useState<'take' | 'decline' | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [chosen, setChosen] = React.useState<string | null>(null);
    const who = chosen ?? props.agentId ?? HAND;
    const words = line.trim() || undefined;
    const settle = React.useRef<(kind: 'take' | 'decline') => void>(() => {});
    settle.current = kind => {
        setPressed(kind); setFailed(false);
        void props.onAnswer(kind === 'decline' ? { kind, line: words }
            : { kind, line: words, ...(who === HAND ? { by: 'hand' as const } : { by: 'agent' as const, agentId: who }) })
            .then(saved => setFailed(!saved), () => setFailed(true)).finally(() => setPressed(null));
    };
    const byline = <View style={styles.byline}>{props.face(28)}<Named sentence={t('sessionWork.cameBack.person.asksYou', { name })} name={name} /></View>;
    const { onFoot } = props;
    React.useLayoutEffect(() => {
        onFoot(<AnswerFoot pressed={pressed} failed={failed} onPress={kind => settle.current(kind)} />);
    }, [failed, onFoot, pressed]);
    React.useLayoutEffect(() => () => onFoot(null), [onFoot]);
    return <View testID="task-person:asked" style={styles.asked}>
        {byline}
        <View style={styles.window}><ClosedScreen height={206}>
            <View style={styles.line}>
                <View style={styles.lineFor}>{props.viewerFace(20)}<Text variant="label" emphasis="regular" style={styles.quiet}>{t('sessionWork.cameBack.person.lineFor', { name })}</Text></View>
                <FieldTextInput testID="task-person:line" value={line} onChangeText={setLine} multiline minLines={2} presentation="document" onCard autoCapitalize="sentences"
                    editable={pressed === null} accessibilityLabel={t('sessionWork.cameBack.person.lineFor', { name })} placeholder={t('sessionWork.cameBack.person.ifYouLike')} />
            </View>
        </ClosedScreen></View>
        <Text variant="body" style={styles.caption}>{words ? t('sessionWork.cameBack.person.seesLine', { name }) : t('sessionWork.cameBack.person.seesNoLine', { name })}</Text>
        <WhoDoesIt agents={props.agents} viewerFace={props.viewerFace} who={who} onChoose={setChosen} disabled={pressed !== null} />
    </View>;
}

function AnswerFoot({ pressed, failed, onPress }: Readonly<{ pressed: 'take' | 'decline' | null; failed: boolean; onPress: (kind: 'take' | 'decline') => void }>) {
    return <View style={styles.foot}>
        {failed ? <Text testID="task-person:failure" accessibilityRole="alert" variant="body" style={styles.failure}>{t('sessionWork.cameBack.person.notSaved')}</Text> : null}
        <RoundButtonSizeScope size="large" presentation="uniform"><View style={styles.answer}>
            <RoundButton testID="task-person:not-now" display="secondary" title={t('sessionWork.cameBack.person.notNow')}
                loading={pressed === 'decline'} disabled={pressed !== null} onPress={() => onPress('decline')} />
            <RoundButton testID="task-person:take" title={t('sessionWork.cameBack.person.takeIt')} style={styles.take}
                loading={pressed === 'take'} disabled={pressed !== null} onPress={() => onPress('take')} />
        </View></RoundButtonSizeScope>
    </View>;
}

/** Who does it for the person: one of their Agents, or they themselves. Only they see this. */
function WhoDoesIt(props: Readonly<{ agents: TaskPersonViewProps['agents']; viewerFace: TaskPersonViewProps['viewerFace']; who: string; disabled: boolean; onChoose: (who: string) => void }>) {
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
                <Text variant="meta" style={styles.quiet}>{hand ? t('sessionWork.cameBack.person.nobodyElse') : t('sessionWork.cameBack.person.where')}</Text>
            </View>
            <Icon name="caret-down" size={14} color={theme.colors.text.secondary} />
        </HappierPressable>} />;
}

/** They work on it, and how stays with them: the blinds are down, with what they said on them. */
function OnIt({ person, name }: Readonly<{ person: Extract<PersonOnTask, { kind: 'waiting' | 'onIt' | 'mine' | 'givenBack' }>; name: string }>) {
    const { theme } = useUnistyles();
    const mine = person.kind === 'mine';
    return <View testID="task-person:on-it" style={styles.stack}>
        <ClosedScreen height={252}>
            <View style={styles.said}>
                <Text variant="body" emphasis="semiBold" style={styles.centered}>{mine ? t('sessionWork.cameBack.person.youOnIt') : t('sessionWork.cameBack.person.onIt', { name })}</Text>
                {person.line ? <Text variant="lead" style={styles.centered}>{t('sessionWork.cameBack.person.said', { line: person.line })}</Text> : null}
            </View>
        </ClosedScreen>
        <View style={styles.byline}>
            <Icon name="lock" size={14} color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.quiet}>{mine ? t('sessionWork.cameBack.person.onlyYouSee') : t('sessionWork.cameBack.person.onlyResult')}</Text>
        </View>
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
function ReturnedCard(props: Readonly<{ person: Extract<PersonOnTask, { kind: 'returned' }>; name: string; face: React.ReactNode; serverId: string; completion?: React.ReactNode }>) {
    const { person, name } = props;
    return <View testID="task-person:returned" style={styles.returned}>
        <View style={styles.from}>{props.face}
            <Text variant="body" emphasis="semiBold">{t('sessionWork.cameBack.person.cameBack')}</Text>
            <Text variant="body" style={styles.quiet}>{t('sessionWork.cameBack.person.from', { name })}</Text>
        </View>
        {person.words ? <Text variant="title" selectable>{person.words}</Text> : null}
        <ReturnedEdition testID="task-person:edition" serverId={props.serverId} artifactId={person.edition.artifactId}
            bodyVersion={person.edition.bodyVersion} title={person.edition.title} />
        {props.completion ? <View style={styles.completion}>{props.completion}</View> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    stack: { gap: 16 },
    window: { width: '100%', maxWidth: 400, alignSelf: 'center' },
    asked: { width: '100%', maxWidth: 460, alignSelf: 'center', gap: 16, paddingVertical: 8 },
    byline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    line: { padding: 10, gap: 8 },
    lineFor: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
    quiet: { color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    caption: { color: theme.colors.text.secondary, textAlign: 'center', marginBottom: 8 },
    failure: { color: theme.colors.text.destructive, textAlign: 'center' },
    who: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 14,
        borderWidth: 1, borderColor: theme.colors.border.default },
    whoMark: { width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: theme.colors.border.default, alignItems: 'center', justifyContent: 'center' },
    whoWords: { flex: 1, minWidth: 0, gap: 2 },
    foot: { gap: 8 },
    answer: { flexDirection: 'row', gap: 8, width: '100%', maxWidth: 400, alignSelf: 'center' },
    take: { flexGrow: 1, flexShrink: 1 },
    said: { paddingVertical: 14, paddingHorizontal: 18, gap: 5 },
    empty: { minHeight: 216, padding: 20, gap: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 16, borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    returned: { gap: 10, padding: 18, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    from: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    completion: { alignItems: 'flex-start' },
}));
