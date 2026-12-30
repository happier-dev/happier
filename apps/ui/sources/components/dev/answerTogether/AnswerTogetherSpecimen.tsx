import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AnswerTogetherSheet, type AnswerTogetherView } from '@/components/inbox/questions/answerTogether/AnswerTogetherSheet';
import { SayInOneGo } from '@/components/inbox/questions/answerTogether/SayInOneGo';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { describeQuestionDraft } from '@/components/tools/renderers/workflow/questionAnswers';
import { QuestionFields } from '@/components/tools/renderers/workflow/QuestionFields';
import type { QuestionSetEntry, QuestionSetMember, QuestionSetState } from '@/components/tools/renderers/workflow/questionSet';
import type { QuestionFormState } from '@/components/tools/renderers/workflow/useQuestionForm';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { Session } from '@/sync/domains/state/storageTypes';

const noop = () => {};
const ASKED: readonly (readonly [string, string, readonly string[], string])[] = [
    ['Photos for the spring catalogue', 'Which one goes on the cover?', ['The breakfast mug', 'The tall vase'], 'claude'],
    ['Delivery prices 2026', 'Do we send parcels to Norway now?', ['Yes, for €24', 'Not yet'], 'claude'],
    ['April newsletter', 'Which day should the April letter go out?', ['Tuesday 7 April', 'Friday 10 April'], 'claude'],
    ['February numbers', 'How much for Google Ads in April?', ['€200, as in March', '€350, for the spring catalogue'], 'codex'],
    ['February numbers', 'What should the note to the accountant say?', [], 'codex'],
    ['Website changes', 'Keep the old opening hours in the footer?', ['Keep them', 'Take them out'], 'claude'],
];
const MEMBERS: readonly QuestionSetMember[] = ASKED.map(([sessionTitle, question, options, flavor], index) => ({
    key: `dev-${index}`, address: { serverId: 'dev', sessionId: `dev-session-${index}` }, sessionTitle,
    // Specimen fixture: only the asking agent is read from it.
    session: { metadata: { flavor } } as unknown as Session,
    request: { id: `dev-request-${index}`, tool: 'AskUserQuestion', kind: 'user_action', createdAt: index,
        arguments: { questions: [{ question, header: '', multiSelect: false, options: options.map(label => ({ label, description: '' })) }] } },
} as QuestionSetMember));
const FORM: QuestionFormState = { selections: new Map(), freeformAnswers: new Map(), notes: new Map(), busy: false, outcome: null };
const pick = (option: number): QuestionFormState => ({ ...FORM, selections: new Map([[0, new Set([option])]]) });
const typed = (text: string): QuestionFormState => ({ ...FORM, freeformAnswers: new Map([[0, text]]) });
const READY = [pick(1), pick(1), pick(0), pick(0), typed('February is complete. The two hotel receipts are in the folder.'), FORM];

type Scene = Readonly<{ view: AnswerTogetherView; at?: number; forms?: readonly QuestionFormState[]; skipped?: number; arrivals?: number;
    outcomes?: readonly QuestionSetEntry['outcome'][]; sending?: boolean }>;
const SCENES: Readonly<Record<string, Scene>> = {
    one: { view: 'one' },
    arrived: { view: 'one', at: 2, forms: READY, arrivals: 2 },
    typed: { view: 'one', at: 4, forms: READY },
    open: { view: 'check' },
    check: { view: 'check', forms: READY, skipped: 3 },
    sending: { view: 'check', forms: READY, skipped: 3, sending: true },
    outcomes: { view: 'check', forms: READY, outcomes: ['sent', 'waiting', { failure: 'This session was archived.' }, 'unconfirmed', 'replaced', null] },
    done: { view: 'check', forms: [...READY.slice(0, 5), pick(1)], outcomes: ['sent', 'sent', 'sent', 'sent', 'sent', 'sent'] },
};

function SpecimenWindow({ scene, ...chrome }: Readonly<{ scene: Scene }> & CustomModalInjectedProps) {
    const [forms, setForms] = React.useState(() => MEMBERS.map((_, index) => scene.forms?.[index] ?? FORM));
    const [words, setWords] = React.useState('');
    const [at, setAt] = React.useState(scene.at ?? 0);
    const [skipped, setSkipped] = React.useState<ReadonlySet<number>>(() => new Set(scene.skipped === undefined ? [] : [scene.skipped]));
    const [outcomes, setOutcomes] = React.useState<readonly QuestionSetEntry['outcome'][]>(scene.outcomes ?? []);
    const [arrivals, setArrivals] = React.useState(() => MEMBERS.slice(0, scene.arrivals ?? 0));
    const questions = React.useMemo(() => MEMBERS.map(member => normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? []), []);
    const entries = MEMBERS.map((member, index): QuestionSetEntry => {
        const draft = describeQuestionDraft(questions[index]!, forms[index]!);
        const outcome = outcomes[index] ?? null;
        const complete = draft.answered === draft.total;
        return { key: member.key, member, ...draft, skipped: skipped.has(index), outcome, sending: scene.sending === true && complete && !skipped.has(index),
            ready: complete && (outcome === null || typeof outcome === 'object'), heldText: outcome === 'replaced' ? [forms[index]!.freeformAnswers.get(0) ?? ''] : [] };
    });
    const state: QuestionSetState = { entries, arrivals, currentKey: MEMBERS[at]!.key, sending: scene.sending === true };
    const index = (key: string) => MEMBERS.findIndex(member => member.key === key);
    const step = (to: number) => setAt(Math.max(0, Math.min(MEMBERS.length - 1, to)));
    const without = (gone: number) => (current: ReadonlySet<number>) => new Set([...current].filter(entry => entry !== gone));
    return <AnswerTogetherSheet {...chrome} initialView={scene.view} onOpenAsker={noop}
        renderSay={() => <SayInOneGo words={words} onWords={setWords} example="the vase, not yet and Tuesday" />}
        set={{ ...state, includeArrivals: () => setArrivals([]), go: key => step(index(key)), next: () => step(at + 1),
            previous: () => { setSkipped(without(at - 1)); step(at - 1); }, skip: key => setSkipped(current => new Set([...current, index(key)])),
            include: key => setSkipped(without(index(key))), checkAgain: async () => {},
            send: async keys => setOutcomes(entries.map(entry => !keys || keys.includes(entry.key) ? 'sent' : entry.outcome)) }}
        renderQuestion={entry => <QuestionFields questions={questions[index(entry.key)]!} form={forms[index(entry.key)]!} canInteract listed
            onChange={produce => setForms(current => current.map((form, position) => position === index(entry.key) ? produce(form) : form))} />} />;
}

/** Dev-only: several questions answered in one go, in each of its states. */
export function AnswerTogetherSpecimen({ scene }: Readonly<{ scene?: string }>) {
    const open = React.useCallback((next: Scene) => Modal.show({ component: SpecimenWindow, props: { scene: next },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md', width: 620 }, testID: 'answer-together' } }), []);
    React.useEffect(() => { if (scene && SCENES[scene]) open(SCENES[scene]); }, [open, scene]);
    return <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.row}>
            {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry)} />)}
        </View>
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, gap: theme.space.s16 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
