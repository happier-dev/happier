import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AskSomebodyForm, type AskCard, type AskPick, type AskSomebodyValue } from '@/components/questions/askSomebody/AskSomebodyForm';
import { consultationFailureWithSharing } from '@/components/questions/askSomebody/consultationFailureLabel';
import { openAskSomebody } from '@/components/questions/askSomebody/openAskSomebody';
import { showLeftOutQuestions } from '@/components/questions/askSomebody/showLeftOutQuestions';
import { QuestionHelpLine, type QuestionHelp } from '@/components/questions/askSomebody/QuestionHelpLine';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';

const noop = () => {};
const QUESTIONS = ['Which one goes on the cover?', 'Do we send parcels to Norway now?', 'Which day should the April letter go out?', 'How much for Google Ads in April?'];
const SOURCES = ['Cover', 'Norway parcels', 'April letter', 'Google Ads'];
const SAID = 'Tuesday 7 April. Easter Monday is a day off, and the last three letters were opened most on a Tuesday.';
const HELP: readonly QuestionHelp[] = [
    { id: '1', name: 'Codex', person: false, state: 'asking' },
    { id: '2', name: 'Codex', person: false, state: 'working' },
    { id: '3', name: 'Customer help', person: false, state: 'waitingForComputer' },
    { id: '4', name: 'Codex', person: false, state: 'working', mayAnswer: true },
    { id: '5', name: 'Sam', person: true, state: 'sent' },
    { id: '6', name: 'Sam', person: true, state: 'sent', mayAnswer: true },
    { id: '7', name: 'Sam', person: true, state: 'sent', mayAnswer: true, takingBack: true },
    { id: '7b', name: 'Sam', person: true, state: 'sent', mayAnswer: true, untold: true },
    { id: '8', name: 'Codex', person: false, state: 'advised', said: { text: SAID, draft: 'filled' } },
    { id: '9', name: 'Codex', person: false, state: 'advised', said: { text: SAID, draft: 'offered' } },
    { id: '10', name: 'Sam', person: true, state: 'advised', said: { text: 'Ask Lena first, she knows the printer.', draft: 'none' } },
    { id: '11', name: 'Codex', person: false, state: 'advised', said: null },
    { id: '12', name: 'Codex', person: false, state: 'stopped' },
    { id: '13', name: 'Customer help', person: false, state: 'failed', failure: 'You’re offline.' },
    { id: '13b', name: 'Sam', person: true, state: 'failed', failure: 'You’re offline.', sourceSharing: { shared: 1, total: 1 } },
    { id: '13c', name: 'Sam', person: true, state: 'failed', failure: 'You’re offline.', sourceSharing: { shared: 1, total: 3 } },
    { id: '14', name: 'Sam', person: true, state: 'notConfirmed' },
];

type Scene = Readonly<{ count: number; pick: string; /** With what comes after the first step: giving it away. */ later?: boolean; /** Sam can’t open the Session. */ closed?: boolean; /** Sessions shared before asking failed. */ shared?: number; mayAnswer?: boolean; picked?: readonly string[] }>;

function SpecimenWindow({ scene, setChrome, onClose }: Readonly<{ scene: Scene }> & CustomModalInjectedProps) {
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const { count } = scene;
    const [value, setValue] = React.useState<AskSomebodyValue>({ pick: scene.pick, mayAnswer: scene.mayAnswer === true, line: '', picked: scene.picked ?? [], share: false });
    const mark = (name: 'sparkle' | 'user-circle' | 'robot') => <Icon name={name} size={ICON_SIZE.md} color={theme.colors.text.secondary} />;
    const picks: AskPick[] = [
        { id: 'codex', name: 'Codex', kind: 'agent', tag: t('askSomebody.kinds.agent'), mark: mark('sparkle'),
            line: t('askSomebody.reads.agent', { count, folder: 'shop' }) },
        ...(count === 1 ? [{ id: 'asker', name: 'Claude', kind: 'asker', tag: t('askSomebody.kinds.asker'), mark: mark('sparkle'),
            line: t('askSomebody.reads.asker', { count }) }] satisfies AskPick[] : []),
        { id: 'feb', name: 'February numbers', kind: 'session', tag: t('askSomebody.kinds.yourSession'), mark: mark('sparkle'),
            line: t('askSomebody.reads.session', { count }) },
        { id: 'bot', name: 'Customer help', kind: 'bot', tag: t('askSomebody.kinds.yourBot'), mark: mark('robot'),
            line: t('askSomebody.reads.bot', { count }) },
        { id: 'sam', name: 'Sam', kind: 'person', tag: '@sam', mark: mark('user-circle'), line: t('askSomebody.reads.person', { count }) },
    ];
    const pick = picks.find(entry => entry.id === value.pick)!;
    const sources = SOURCES.slice(0, count);
    const shareFirst = scene.later && scene.closed && pick.kind === 'person'
        ? { count: sources.length, line: t('askSomebody.shareFirstLine', { name: pick.name }), onShare: noop }
        : null;
    const failure = scene.shared === undefined ? null
        : consultationFailureWithSharing('You’re offline.', pick.name, { shared: scene.shared, total: count }, true);
    const cards: AskCard[] = QUESTIONS.slice(0, count).map((question, index) => ({ key: String(index), question, ...(index === 3 ? { stays: 'Money stays with you' } : {}) }));
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'ask', title: t('askSomebody.title', { count }), subtitle: count === 1 ? QUESTIONS[0] : undefined,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} status={failure} statusTestID="ask-somebody.failure" note={pick.kind === 'person' ? t('askSomebody.notePerson', { name: pick.name }) : t('askSomebody.noteTurn')}>
                <RoundButton title={t('askSomebody.ask', { name: pick.name })} onPress={onClose} />
            </ModalCardFooterActions> });
    }, [count, failure, onClose, pick.kind, pick.name, setChrome]);
    return <View style={{ paddingHorizontal: gutter }}>
        <AskSomebodyForm picks={picks} loading={false} cards={cards} sources={sources} value={value}
            give={scene.later ? { closed: null } : null} shareFirst={shareFirst} access={scene.closed ? 'offer' : null}
            onAddPassage={noop} onChange={change => setValue(current => ({ ...current, ...change }))} onSomebodyElse={noop} />
    </View>;
}

const SCENES: Readonly<Record<string, Scene>> = {
    one: { count: 1, pick: 'codex' },
    four: { count: 4, pick: 'codex' },
    sam: { count: 4, pick: 'sam', mayAnswer: true, later: true, closed: true },
    samClosed: { count: 1, pick: 'sam', closed: true },
    samFailed: { count: 1, pick: 'sam', closed: true, shared: 1 },
    samFailedFour: { count: 4, pick: 'sam', closed: true, shared: 1 },
    samClosedFour: { count: 4, pick: 'sam', closed: true },
    samOne: { count: 1, pick: 'sam', picked: ['The letter goes out to 1,240 people. The last one was opened by 38 %, most of them on a Tuesday morning.'] },
};

/** Dev-only: Ask somebody, its window with each choice, and what a question says while somebody looks at it. */
export function AskSomebodySpecimen({ scene }: Readonly<{ scene?: string }>) {
    const scope = useActiveServerAccountScope();
    const open = React.useCallback((next: Scene) => Modal.show({ component: SpecimenWindow, webPlacement: 'top', props: { scene: next },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'ask-somebody' } }), []);
    const live = React.useCallback(() => { if (scope) openAskSomebody({ scope, items: [{ occurrence: { sessionId: 'dev-ask-somebody', requestId: 'dev-question' },
        questions: [{ canonical: false, answerKey: 'q', question: QUESTIONS[2]!, options: [], multiSelect: false, required: true, selection: 'text' }] }] }); }, [scope]);
    React.useEffect(() => {
        if (scene === 'live') live();
        else if (scene && SCENES[scene]) open(SCENES[scene]);
    }, [live, open, scene]);
    return <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.row}>
            {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry)} />)}
            <RoundButton size="small" display="secondary" title="live" onPress={live} />
            <RoundButton size="small" display="secondary" title="leftOut" onPress={() => showLeftOutQuestions([QUESTIONS[1]!, QUESTIONS[3]!], 'Sam')} />
        </View>
        <Text variant="heading">{QUESTIONS[2]}</Text>
        {HELP.map(help => <QuestionHelpLine key={help.id} help={help} onStop={noop} onTryAgain={noop} onAskAgain={noop} onUse={noop} onOpen={noop} />)}
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, gap: theme.space.s12, maxWidth: 720, width: '100%', alignSelf: 'center' },
    row: { flexDirection: 'row', gap: theme.space.s8 },
}));
