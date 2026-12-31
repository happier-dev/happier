import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { ScopedTheme, StyleSheet } from 'react-native-unistyles';

import { AnswerLettersRow } from '@/components/sessions/channelAnswers/AnswerLettersRow';
import { AnswerConsentCard, AnswerConsentSettled } from '@/components/sessions/channelAnswers/AnswerConsentProposal';
import { BotAnswersContent } from '@/components/sessions/channelAnswers/BotAnswersSection';
import { SentByItselfLetter } from '@/components/sessions/channelAnswers/ChannelAnswerActionResultReference';
import { useAnswersAskFirstState } from '@/components/sessions/channelAnswers/useAnswersAskFirst';
import { useHeldChannelAnswer } from '@/components/sessions/channelAnswers/useHeldChannelAnswer';
import { SessionInstructionsBody } from '@/components/sessions/work/instructions/SessionInstructionsSection';
import { WorkSectionPlacementProvider, WorkSectionSetupDisclosureProvider } from '@/components/sessions/work/WorkSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { t } from '@/text';

import { CHANNEL_ANSWER_REQUESTS, SENT_AT } from './channelAnswerRequests';

const SENTENCE = 'Answers about delivery can go out without asking.';
const DELIVERY = 'Hello Lena,\nyes, we deliver to Austria. It costs €9.90 and takes 3 to 4 days.\n\nNora and Sam';
const FAILURE = { ok: false, errorCode: 'forbidden', error: 'forbidden' } as const;
const PROPOSAL = { sentence: SENTENCE, accountName: '@littlekiln', ownerName: 'Nora', people: 'Lena Berger' };
const LONG = { sentence: 'Answers about delivery, opening hours and prices in the catalogue can go out without asking, as long as the page they come from was changed this year and nobody asks for their money back.',
    accountName: 'Little Kiln customer help and orders', ownerName: 'Nora Lindqvist-Bergstrand', people: 'Lena Berger, Paul Amsel, Mira Okonkwo and 14 others' };
const UNNAMED = { sentence: SENTENCE, accountName: null, ownerName: null, people: null };
const OPEN = { isExpanded: () => true, setExpanded: () => {} };
const REQUEST = { id: 'dev-proposal', createdAt: 1 };

const LETTERS = Object.values(CHANNEL_ANSWER_REQUESTS).flat();

const bot = (allowed: boolean) => createSessionFixture({ id: 'dev-channel-answers', metadata: {
    path: '/Users/nora/shop', host: 'studio', summary: { text: 'Customer help', updatedAt: 1 },
    bot: { v: 1, kind: 'bot' }, ...(allowed ? { work: { answerConsentSentence: SENTENCE } } : null),
} });

function Letter(props: Readonly<{ request: (typeof LETTERS)[number] }>) {
    return useHeldChannelAnswer(props.request, false)?.letter({ head: true }) ?? null;
}

function useAskFirst(allowed: boolean, testID: string) {
    const [stays, setStays] = React.useState(allowed);
    return useAnswersAskFirstState({ testID, ready: true, allowed: stays,
        press: async () => { setStays(false); return { ok: true, mode: 'ask_first', sentence: null }; } });
}

/** As the lab shows them: one went out by itself, the other waits. */
function Pair() {
    const waiting = useHeldChannelAnswer(CHANNEL_ANSWER_REQUESTS.waiting[0], false);
    const send = { busy: false, onSend: () => {}, onKeep: () => {} };
    return <AnswerLettersRow messageIds={['lena', 'paul']} renderLetter={id => <View style={styles.cell}>{id === 'lena'
        ? <ByItself /> : waiting?.letter({ head: true, foot: waiting.foot({ decision: send }) })}</View>} />;
}

function ByItself() {
    return <SentByItselfLetter head={{ title: 'Lena', question: 'Do you deliver to Austria?', channel: 'telegram', detail: t('channelAnswer.from', { account: '@littlekiln · Nora' }) }}
        allowedBy={SENTENCE} text={DELIVERY} sent={{ at: SENT_AT }} {...useAskFirst(true, 'channel-answer.ask-first')} />;
}

function Proposal(props: Readonly<{ owned: boolean; unnamed?: boolean; long?: boolean; fails?: 'instructions' | 'answer' }>) {
    const [answer, setAnswer] = React.useState<boolean | null>(null);
    return answer === null ? (
        <AnswerConsentCard proposal={props.unnamed ? UNNAMED : props.long ? LONG : PROPOSAL} request={REQUEST} owned={props.owned} disabled={false} ready
            press={async choice => props.fails ? { ok: false, stage: props.fails, mode: choice.mode, failure: FAILURE }
                : { ok: true, mode: choice.mode, sentence: SENTENCE }}
            onAnswered={outcome => setAnswer(outcome === 'allowed')} />
    ) : <AnswerConsentSettled allowed={answer} sentence={SENTENCE} />;
}

function Info(props: Readonly<{ allowed: boolean }>) {
    const askFirst = useAskFirst(props.allowed, 'session-work-how-it-works.ask-first');
    return (
        <ItemGroup title={t('sessionPages.info.setupTitle')} description={t('sessionPages.info.setupDescription')}>
            <WorkSectionPlacementProvider value="setup"><WorkSectionSetupDisclosureProvider value={OPEN}>
                <SessionInstructionsBody session={bot(askFirst.allowed)} serverId="dev-home"
                    source={{ status: 'none', ref: null, document: null, stale: false, retry: async () => {} }} />
                <BotAnswersContent {...askFirst} name="Customer help" />
            </WorkSectionSetupDisclosureProvider></WorkSectionPlacementProvider>
        </ItemGroup>
    );
}

/**
 * Dev-only: an agent's answers to people outside, drawn by their real owners (`?scene=letters|proposal|info`,
 * `?theme=dark`): held, sent, not sent and kept; the question whether they may go out by themselves; a Bot's info.
 */
export function ChannelAnswersSpecimen() {
    const params = useLocalSearchParams<{ scene?: string; theme?: string }>();
    return (
        <ScopedTheme name={params.theme === 'dark' ? 'dark' : 'light'}>
            <View style={styles.stage} testID="channel-answers-specimen">
                <ItemList>
                    <View style={styles.column}>
                        {params.scene === 'proposal' ? <><Proposal owned /><Proposal owned long /><Proposal owned unnamed /><Proposal owned fails="instructions" /><Proposal owned={false} />
                            <AnswerConsentSettled allowed sentence={SENTENCE} /><AnswerConsentSettled allowed={false} sentence={SENTENCE} /></>
                            : params.scene === 'info' ? <><Info allowed /><Info allowed={false} /></>
                            : <><Pair />{LETTERS.map((request, index) => <Letter key={index} request={request} />)}</>}
                    </View>
                </ItemList>
            </View>
        </ScopedTheme>
    );
}

const styles = StyleSheet.create(theme => ({
    stage: { flex: 1, backgroundColor: theme.colors.surface.base },
    cell: { paddingHorizontal: theme.space.s16 },
    column: { width: '100%', maxWidth: 720, alignSelf: 'center', gap: theme.space.s32, padding: theme.space.s16 },
}));
