import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { ExperimentAnswerFields, ExperimentVisitorOptions } from '@/components/experiments/ExperimentVisitorFields';
import { EMPTY_EXPERIMENT_START_DRAFT, type ExperimentAnswerSource, ExperimentVisitorsAway } from '@/components/experiments/experimentStartDraft';
import { ExperimentVisitorHow, ExperimentVisitorRoundPictures } from '@/components/experiments/ExperimentVisitorRoundDetails';
import { describeExperimentMessagePlaceholder, EXPERIMENT_VISITOR_WORDS } from '@/components/experiments/experimentCopy';
import { ExperimentVisitorsNow } from '@/components/experiments/ExperimentVisitorsNow';
import { ExperimentMessageBox } from '@/components/experiments/ExperimentMessageField';
import { ExperimentPage } from '@/components/experiments/ExperimentPage';
import { ExperimentStartWindow, type ExperimentStartWindowInput } from '@/components/experiments/ExperimentStartWindow';
import { readExperimentVisitorView } from '@/components/experiments/experimentVisitorRun';
import type { ExperimentView } from '@/components/experiments/experimentView';
import { initialExperimentVisitorDraft } from '@/components/experiments/experimentVisitorDraft';
import type { ExperimentGoBack, ExperimentVisitorAnswer, ExperimentVisitorNow, ExperimentVisitorRound, ExperimentVisitorVersion } from '@/components/experiments/experimentVisitorView';
import { VersionEffectLine } from '@/components/projects/deployments/versions/VersionNotes';
import { describeWorkflowStepStop } from '@/components/workflows/presentation/workflowProblemPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { CustomModal } from '@/modal/components/CustomModal';
import type { ExperimentVisitorRecord } from '@/sync/domains/workflows/experimentVisitorRecord';
import { t } from '@/text';

const DAY_MS = 86_400_000;
const at = (month: number, day: number) => new Date(2026, month - 1, day, 9).getTime();
const TODAY = at(3, 26);
const END = at(5, 20);

/** A page of the shop of the lab, drawn small. */
const page = (title: string, side: string | null) => ({ uri: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 236"><rect width="320" height="236" fill="#fbf6ec"/><text x="18" y="24" font-family="Georgia" font-size="11" font-weight="700" fill="#3a2a22">Little Kiln</text>${side
    ? `<rect x="180" width="140" height="236" fill="${side}"/><circle cx="250" cy="120" r="34" fill="#fffaf2"/><path d="M280 108q26-4 22 22" stroke="#fffaf2" stroke-width="9" fill="none"/><text x="18" y="92" font-family="Georgia" font-size="17" font-weight="700" fill="#3a2a22">${title}</text><rect x="18" y="112" width="130" height="18" rx="3" fill="#fff" stroke="#d9cfc0"/><rect x="18" y="138" width="54" height="18" rx="4" fill="#3a2a22"/>`
    : `<text x="160" y="58" text-anchor="middle" font-family="Georgia" font-size="16" font-weight="700" fill="#3a2a22">${title}</text>${[76, 98, 120, 142, 164].map((y) => `<rect x="70" y="${y}" width="180" height="16" rx="3" fill="#fff" stroke="#d9cfc0"/>`).join('')}<rect x="70" y="192" width="54" height="18" rx="4" fill="#3a2a22"/>`}</svg>`)}` });
const version = (id: string, name: string, title: string, side: string | null): ExperimentVisitorVersion => ({ id, name, value: { kind: 'branch', name: id }, picture: page(title, side) });
const TODAYS = version('now', 'Sign up for our newsletter', 'Sign up for our newsletter', null);
const PIECES = version('what', 'New pieces, a week early', 'See new pieces', '#e3b08a');
const ADDRESS = version('field', 'Only the address', 'News from the kiln', null);
const FOUR = version('shelf', 'Four new pieces', 'Four new pieces', '#b7c6a3');
const SAY = version('others', 'What customers say', 'What customers say', '#cdd8bd');

const IDEAS: ExperimentVisitorRound['ideas'] = ([['broken', FOUR], ['shown', PIECES], ['broken', SAY], ['lost', FOUR], ['shown', ADDRESS], ['lost', PIECES], ['broken', PIECES], ['lost', SAY], ['lost', FOUR], ['broken', ADDRESS], ['lost', SAY], ['lost', PIECES]] as const).map(([fate, idea], index) => ({ ...idea, id: `${index}`, fate }));
const RUNNING: ExperimentVisitorRound = { order: 1, best: { ...TODAYS, percent: 50, reading: { value: '3 of 100' } }, shown: [{ ...PIECES, percent: 25 }, { ...ADDRESS, percent: 25 }], made: 12, working: 8, ideas: IDEAS, dropped: ['didn’t fit on a phone', 'loaded too slowly', 'two said the same'] };
const READ: ExperimentVisitorRound = { ...RUNNING, best: { ...TODAYS, percent: 50, reading: { value: '3 of 100', visitors: 3712 } }, shown: [{ ...PIECES, percent: 25, reading: { value: '5 of 100', visitors: 1851 } }, { ...ADDRESS, percent: 25, reading: { value: '4 of 100', visitors: 1844 } }] };
const waiting = { kind: 'waiting', startedAtMs: at(3, 23), newVisitorsUntilMs: at(3, 30), resultOnMs: at(3, 30) } as const;
const question = { kind: 'question', asks: ['winner', 'next_round'], favoured: { ...PIECES, numbers: '5 instead of 3 of 100, with 1,851 visitors.' }, next: [FOUR, SAY], nextPercent: 50, nextResultOnMs: at(4, 6), answerUntilMs: END } as const;
const kept = { kind: 'kept', by: 'person', name: 'What comes on Friday', line: '10 of 100 sign up instead of 3.', state: 'confirmed', code: 'in_code' } as const;
const PLACE = 'Shop, live';

export const EXPERIMENT_VISITOR_STATES: Readonly<Record<string, ExperimentVisitorNow>> = {
    making: { kind: 'making', round: 1 },
    making_next: { kind: 'making', round: 2, keptUntilMs: END },
    comparing: { kind: 'comparing', round: 1 },
    publishing: { kind: 'publishing', round: 1 },
    waiting,
    closed: { ...waiting, startedAtMs: at(3, 12), newVisitorsUntilMs: at(3, 23) },
    late: { kind: 'reading', problem: 'Analytics doesn’t answer.' },
    question,
    next_only: { ...question, asks: ['next_round'], favoured: null, nothingBetter: true },
    last: { ...question, asks: ['winner'], next: [], nextResultOnMs: null },
    too_late: { kind: 'too_late' },
    stopping: { kind: 'back', state: 'asked', place: PLACE },
    unconfirmed: { kind: 'back', state: 'unconfirmed', place: PLACE },
    unconfirmed_why: { kind: 'back', state: 'unconfirmed', place: PLACE, code: 'deployment_unavailable' },
    back: { kind: 'back', state: 'confirmed', place: PLACE },
    released: { kind: 'back', state: 'superseded', place: PLACE },
    kept,
    results: { ...kept, by: 'results', code: undefined },
};

const VIEW: ExperimentView = {
    title: '10 of 100 visitors sign up', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: 30, format: (value) => `${value} of 100`, formatBare: String, formatSpelled: (value) => `${value} of 100 visitors`,
        formatChange: (from, to) => `${to < from ? '−' : '+'}${Math.abs(to - from)}`, formatTarget: (value) => `at least ${value} of 100` },
    before: { value: 3, readings: [] }, tries: [], current: null, bestId: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null, spending: '€3.60 of €30',
};
/** What a Run would record, read by the same function as a real one. */
const STEPS = ['waiting', 'question', 'open', 'choose', 'choose_next', 'nobody', 'kept', 'left_out', 'ended', 'unfinished', 'refused', 'approval', 'plain', 'plain_asked', 'undecided', 'broke', 'broke_next', 'stopped',
    'going', 'gone', 'waits', 'stopped_kept', 'stopped_back', 'restored', 'build', 'build_next', 'earlier', 'uneven', 'wide', 'wide_unit'] as const;
const offered = { state: 'offered', onPress: () => {} } as const;
const GO_BACK: Partial<Record<(typeof STEPS)[number], ExperimentGoBack>> = {
    kept: offered, stopped_kept: offered, build_next: offered, going: { state: 'going', place: PLACE }, gone: { state: 'gone' },
    waits: { state: 'offered', get note() { return <VersionEffectLine note={{ tone: 'waits', text: t('visitorVersions.asksFirst'), approvalId: 'approval' }} onOpenApproval={() => {}} />; } },
};
const record = (step: (typeof STEPS)[number]): ExperimentVisitorRecord => {
    const start = Date.now() - 3 * DAY_MS;
    const days = { enrollmentStartsAtMs: start, newVisitorsUntilMs: start + 7 * DAY_MS, resultOnMs: start + 7 * DAY_MS };
    const ideas = IDEAS!.map((idea) => ({ versionId: idea.id, picture: idea.picture!, fate: idea.fate }));
    const first = { round: 1, bestVersionId: 'now', shown: ['what', 'field'], shares: [50, 25, 25], made: 12, dropped: ['didn’t fit on a phone', 'loaded too slowly', 'two said the same', 'two said the same'].map((reason, index) => ({ name: `${index}`, reason })), ideas, ...days };
    const read = { ...first, ...(step === 'left_out' ? {} : { favouredVersionId: 'what' }), results: [{ versionId: 'what', ...(step === 'kept' || step === 'left_out' ? { outcome: step } : step === 'ended' ? { outcome: 'kept' as const } : {}), value: 5, baseValue: 3, assigned: 1851, baseAssigned: 3712 }, { versionId: 'field', outcome: 'too_close' as const, value: 4, baseValue: 3, assigned: 1844, baseAssigned: 3712 }] };
    const versions = [TODAYS, { ...PIECES, change: 'The page asked for things. Now it promises one.' }, ADDRESS, FOUR, SAY].map((item) => ({ ...item, picture: item.picture! }));
    // Nobody has judged every idea, one has no picture, and the numbers favour none of the two.
    if (step === 'open') return { versions: [...versions, { id: 'plain', name: 'Sold out', value: { kind: 'text', text: 'Almost sold out' } }], rounds: [{ ...first, ideas: ideas.slice(0, 6).map(({ versionId, picture, fate }, index) => index === 2 ? { versionId: 'plain' } : fate === 'shown' ? { versionId, picture, fate } : { versionId, picture }),
        results: [{ versionId: 'what', outcome: 'too_close', value: 4, baseValue: 3, assigned: 1851, limits: [{ id: 'speed', name: 'As fast as today', judgment: 'within' }, { id: 'errors', name: 'No more errors', judgment: 'uncertain' }] }, { versionId: 'field', outcome: 'too_few', value: 5, baseValue: 3, assigned: 84 }] }, { round: 2, bestVersionId: 'now', ideas: ideas.slice(6, 9).map(({ versionId, picture }) => ({ versionId, picture })) }],
        question: { asks: ['next_round'], nextVersionIds: ['shelf', 'others'], nextResultOnMs: Date.now() + 7 * DAY_MS, answerUntilMs: Date.now() + 40 * DAY_MS } };
    if (step === 'choose' || step === 'choose_next') return { versions, rounds: [{ ...first, results: [{ versionId: 'what', outcome: 'too_close', value: 4, baseValue: 3, assigned: 1851, baseAssigned: 3712 }, { versionId: 'field', outcome: 'too_close', value: 4, baseValue: 3, assigned: 1844, baseAssigned: 3712 }] }],
        question: { asks: step === 'choose' ? ['winner'] : ['winner', 'next_round'], nextVersionIds: step === 'choose' ? [] : ['shelf', 'others'], nextResultOnMs: Date.now() + 7 * DAY_MS, answerUntilMs: Date.now() + 40 * DAY_MS } };
    const counted = (outcome: 'kept' | 'left_out') => ({ ...first, favouredVersionId: 'what', results: [{ versionId: 'what', outcome, value: 5, baseValue: 3, assigned: 1851, baseAssigned: 3712 }, { versionId: 'field', outcome: 'too_close' as const, value: 4, baseValue: 3, assigned: 1844, baseAssigned: 3712 }] });
    const keep = { by: 'person', versionId: 'what', state: 'confirmed' } as const;
    if (step === 'going' || step === 'gone' || step === 'waits') return { versions, rounds: [counted('kept')], keep: { ...keep, by: 'results' }, place: PLACE };
    if (step === 'stopped_kept') return { versions, rounds: [counted('kept'), { round: 2, bestVersionId: 'what', made: 8 }], keep };
    if (step === 'stopped_back') return { versions, rounds: [counted('kept'), { ...first, round: 2, bestVersionId: 'what', shown: ['shelf'] }], restore: { state: 'confirmed' } };
    if (step === 'restored') return { versions, rounds: [counted('left_out')], restore: { state: 'confirmed' } };
    const build = { serverId: 'home', projectSourceId: 'shop', environmentId: 'site', deploymentId: 'failed' };
    if (step === 'build') return { versions, rounds: [{ round: 1, bestVersionId: 'now', made: 12, dropped: first.dropped, ideas }], failedBuild: { ...build, baselineVersionId: 'now' } };
    if (step === 'build_next') return { versions, rounds: [counted('kept'), { round: 2, bestVersionId: 'what', made: 8, ideas: ideas.slice(0, 8) }], keep, failedBuild: { ...build, baselineVersionId: 'what' } };
    if (step === 'earlier') return { versions, rounds: [{ round: 1, made: 12, dropped: first.dropped, ideas }], startRefusal: 'fallback_unverified' };
    if (step === 'uneven') return { versions, rounds: [{ ...first, readingCase: 'uneven', results: [{ versionId: 'what', outcome: 'too_close', value: 4, baseValue: 3, assigned: 1851, baseAssigned: 3712 }, { versionId: 'field', outcome: 'too_close', value: 4, baseValue: 3, assigned: 844, baseAssigned: 3712 }] }], question: { asks: ['winner'], nextVersionIds: [], answerUntilMs: Date.now() + 40 * DAY_MS } };
    if (step === 'wide' || step === 'wide_unit') return { versions, keep, rounds: [{ ...first, favouredVersionId: 'what', results: [{ versionId: 'what', outcome: 'kept', value: 65.45, baseValue: 6.67, assigned: 55, baseAssigned: 60 }, { versionId: 'field', outcome: 'too_close', value: 8.12, baseValue: 6.67, assigned: 57, baseAssigned: 60 }] },
        ...(step === 'wide_unit' ? [2, 3, 4].map((round) => ({ ...first, round, bestVersionId: 'what', shown: ['shelf', 'others'], results: ['shelf', 'others'].map((versionId) => ({ versionId, outcome: 'too_close' as const, value: 66, baseValue: 65.45, assigned: 55, baseAssigned: 60 })) })) : [])] };
    if (step === 'approval') return { versions, rounds: [{ round: 1, made: 12, dropped: first.dropped, ideas }], stage: 'publishing' };
    // The first round never got online; or a later one didn't, and what was kept stays there.
    if (step === 'broke') return { versions, rounds: [{ round: 1, made: 12, dropped: first.dropped, ideas }] };
    if (step === 'broke_next') return { versions, rounds: [{ ...read, results: read.results.map((result) => result.versionId === 'what' ? { ...result, outcome: 'kept' as const } : result) }, { round: 2, bestVersionId: 'what', made: 8, ideas: ideas.slice(0, 8) }], keep: { by: 'person', versionId: 'what', state: 'confirmed' } };
    // Versions an agent made without a picture: the code knows them by their ID, and nobody has a number yet.
    if (step === 'plain' || step === 'plain_asked') {
        const made = (id: string, name = id) => ({ id, name, value: { kind: 'branch' as const, name: id } });
        const round = { round: 1, bestVersionId: 'original', shown: ['73af4b01-1-1', '73af4b01-1-2'], shares: [50, 25, 25], ...days };
        const plain = [made('original'), made('73af4b01-1-1', 'Get the first look at new paper'), made('73af4b01-1-2', 'A letter with new paper, once a month'), made('73af4b01-2-1', 'New paper before it is in the shop')];
        return step === 'plain' ? { versions: plain, rounds: [round], stage: 'visitors' } : { versions: plain, rounds: [{ ...round, results: [{ versionId: '73af4b01-1-1', outcome: 'too_few' }, { versionId: '73af4b01-1-2', outcome: 'too_few' }] }],
            question: { asks: ['winner', 'next_round'], nextVersionIds: ['73af4b01-2-1'], nextResultOnMs: Date.now() + 7 * DAY_MS, answerUntilMs: Date.now() + 40 * DAY_MS } };
    }
    // Both did better, and the site says of neither that it won.
    if (step === 'undecided') return { versions, rounds: [{ ...first, results: [{ versionId: 'what', value: 75, baseValue: 25, assigned: 4, baseAssigned: 8 }, { versionId: 'field', value: 60, baseValue: 25, assigned: 5, baseAssigned: 8 }] }],
        question: { asks: ['winner'], nextVersionIds: [], answerUntilMs: Date.now() + 40 * DAY_MS } };
    // Nobody has opened a page yet, so no version has a number, today's neither.
    if (step === 'nobody') return { versions, rounds: [{ ...first, results: [{ versionId: 'what', outcome: 'too_few' }, { versionId: 'field', outcome: 'too_few' }] }, { round: 2, bestVersionId: 'now', made: 8, ideas: ideas.slice(0, 8) }],
        question: { asks: ['winner', 'next_round'], nextVersionIds: ['shelf'], nextResultOnMs: Date.now() + 7 * DAY_MS, answerUntilMs: Date.now() + 40 * DAY_MS } };
    if (step === 'unfinished' || step === 'refused' || step === 'stopped') return { versions, rounds: [first] };
    if (step === 'waiting') return { versions, rounds: [first], stage: 'visitors' };
    if (step === 'kept') return { versions, rounds: [read], keep: { by: 'person', versionId: 'what', state: 'confirmed' } };
    if (step === 'left_out') return { versions, rounds: [read] };
    if (step === 'ended') return { versions, rounds: [read, { ...first, round: 2, bestVersionId: 'what', shown: ['shelf', 'others'], results: [{ versionId: 'shelf', outcome: 'too_close', value: 6, baseValue: 5, assigned: 1838, baseAssigned: 3690 }, { versionId: 'others', outcome: 'too_few', value: 8, baseValue: 5, assigned: 84, baseAssigned: 3690 }] }] };
    return { versions, rounds: [read, { round: 2, bestVersionId: 'what', made: 8, dropped: [{ name: '1', reason: 'didn’t fit on a phone' }, { name: '2', reason: 'loaded too slowly' }], ideas: ideas.slice(0, 8) }], question: { asks: ['winner', 'next_round'], favouredVersionId: 'what', nextVersionIds: ['shelf', 'others'], nextResultOnMs: Date.now() + 7 * DAY_MS, answerUntilMs: Date.now() + 40 * DAY_MS } };
};

/** Dev-only: the whole page. `?visitors=page&options=waiting|question|open|choose|choose_next|nobody|kept|left_out|ended|unfinished|refused|approval|plain|plain_asked|undecided|broke|broke_next|stopped|going|gone|waits|stopped_kept|stopped_back|restored|build|build_next|earlier|uneven|wide|wide_unit`. */
function VisitorsPage(props: Readonly<{ option?: string }>) {
    const step = STEPS.find((name) => name === props.option) ?? 'question';
    const [answer, setAnswer] = React.useState<ExperimentVisitorAnswer | null>(null);
    const [chosenId, onChoose] = React.useState<string | null>(null);
    const [words, setWords] = React.useState('');
    const view = React.useMemo(() => readExperimentVisitorView(step === 'left_out' || step === 'ended' || step === 'stopped' || step.startsWith('stopped_') ? { ...VIEW, end: 'stopped' }
        : step === 'kept' || step === 'going' || step === 'gone' || step === 'waits' || step === 'restored' || step.startsWith('wide') ? { ...VIEW, end: 'reached', ...(step === 'wide_unit' ? { measure: { ...VIEW.measure, target: null, format: (value: number) => `${value} sign-ups`, formatChange: (from: number, to: number) => `+${(to - from).toFixed(2)} sign-ups a week` } } : step === 'wide' ? { measure: { ...VIEW.measure, target: null, formatChange: (from: number, to: number) => `+${(to - from).toFixed(2)}` } } : {}) }
        : step === 'nobody' || step.startsWith('plain') ? { ...VIEW, before: { value: null, readings: [] } }
        : step === 'broke' || step === 'broke_next' || step === 'build' || step === 'build_next' ? { ...VIEW, ...(step === 'broke' ? { before: { value: null, readings: [] } } : {}), end: 'failed', endReason: describeWorkflowStepStop({ code: step !== 'broke_next' ? 'native_build_failed' : 'effect_in_progress' }, null) }
        : step === 'unfinished' || step === 'refused' || step === 'earlier' ? { ...VIEW, end: 'failed', endReason: describeWorkflowStepStop({ code: step === 'refused' ? 'deployment_invalid' : 'invalid_condition' }, 'Open the pull request') } : VIEW, record(step), EXPERIMENT_VISITOR_WORDS), [step]);
    return (
        <ExperimentPage view={view} steps={(lead) => <View>{lead}</View>} onOpenExperiments={() => {}} onBack={() => {}} onOpenSession={() => {}} initialOpenId={useWindowDimensions().width >= 820 ? view.current?.id : undefined}
            goBack={GO_BACK[step]} visitorQuestion={{ onAnswer: setAnswer, answering: answer, problem: null, chosenId, onChoose }}
            approval={step === 'approval' ? <ActionApprovalPendingNotice testID="experiment-approval" message={t('approvals.waitingForYou')} summary={`Start a test at ${PLACE}`} openLabel={t('inbox.work.detail.openApproval')} onOpenApproval={() => {}} /> : undefined}
            messageField={<ExperimentMessageBox value={words} onChangeText={setWords} placeholder={describeExperimentMessagePlaceholder(view, 'claude')} agentId="claude" onSend={() => setWords('')} />}
            {...(view.end === null ? { onPause: () => {}, onResume: () => {}, onStop: () => {} } : { onRunAgain: () => {} })} />
    );
}

/** Dev-only: the window whose answer comes from visitors. `?visitors=window&options=open|away`. */
function VisitorsWindow(props: Readonly<{ option?: string }>) {
    const [open, setOpen] = React.useState(true);
    return (
        <CustomModal visible={open} onClose={() => setOpen(false)} config={{
            id: 'experiment-start', type: 'custom', component: ExperimentStartWindow, webPlacement: 'top',
            props: { subject: { heading: 'How many visitors sign up', now: 3, most: 100, versions: [], visitors: { place: PLACE, ...(props.option === 'away' ? { away: 'not_online' as const } : {}) } },
                draft: { ...EMPTY_EXPERIMENT_START_DRAFT, objective: 'Get at least 10 of 100 visitors to sign up', comparator: 'gte', unit: 'of 100', goodEnough: '10', measurement: '', mustStay: ['It works on a phone'],
                    ...(props.option === 'away' ? {} : { answerFrom: 'visitors' as const, visitors: initialExperimentVisitorDraft(Date.now()) }) },
                initialOptionsOpen: props.option === 'open', canSchedule: true, onStart: () => true } satisfies ExperimentStartWindowInput,
            chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'experiment-start-window' },
        }} />
    );
}

/** Dev-only: everything an experiment with visitors adds. `?visitors=states|start|round|page|window|<state>`, `?options=away|results`. */
export function ExperimentVisitorsSpecimen(props: Readonly<{ part: string; option?: string }>) {
    const beside = useWindowDimensions().width >= 820;
    const [answer, setAnswer] = React.useState<ExperimentVisitorAnswer | null>(null);
    const [chosenId, onChoose] = React.useState<string | null>(null);
    const [source, setSource] = React.useState<ExperimentAnswerSource>(props.option === 'away' ? 'measurement' : 'visitors');
    const [draft, setDraft] = React.useState(() => ({ ...initialExperimentVisitorDraft(at(3, 23)), endsAtMs: at(3, 23) + 8 * 7 * DAY_MS, ...(props.option === 'results' ? { winner: 'results' as const } : {}) }));
    const names = props.part === 'states' ? Object.keys(EXPERIMENT_VISITOR_STATES) : EXPERIMENT_VISITOR_STATES[props.part] ? [props.part] : [];
    if (props.part === 'page') return <VisitorsPage option={props.option} />;
    if (props.part === 'window') return <VisitorsWindow option={props.option} />;
    const fields = { draft, nowMs: at(3, 23), onChange: (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch })) };
    return (
        <ScrollView testID="experiment-page" style={styles.root} contentContainerStyle={beside ? styles.wide : styles.near}>
            {names.map((name) => (
                <View key={name} testID={`experiment-visitors-${name}`} style={beside ? styles.dock : styles.card}>
                    <ExperimentVisitorsNow now={EXPERIMENT_VISITOR_STATES[name]!} beside={beside} nowMs={TODAY} answering={{ onAnswer: setAnswer, answering: answer, problem: null, chosenId, onChoose }}
                        onTryAgain={() => {}} onLook={() => {}} goBack={{ state: 'offered', onPress: () => {} }} codeAction={<RoundButton size="small" display="secondary" title="Merge" onPress={() => {}} />} />
                </View>
            ))}
            {props.part === 'start' ? (
                <View style={styles.window}>
                    <ExperimentAnswerFields {...fields} source={source} onSource={setSource} away={props.option === 'away' ? 'not_online' satisfies ExperimentVisitorsAway : null} />
                    {source === 'visitors' ? <ExperimentVisitorOptions {...fields} place={PLACE} /> : null}
                </View>
            ) : null}
            {props.part === 'round' ? [RUNNING, READ].map((round, index) => (
                <View key={index} style={styles.pane}>
                    <Text variant="body">The page asked for things. Now it promises one.</Text>
                    <ExperimentVisitorRoundPictures round={round} />
                    <ExperimentVisitorHow round={round} />
                </View>
            )) : null}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    wide: { flexDirection: 'row', flexWrap: 'wrap', padding: theme.space.s24, gap: theme.space.s16 },
    near: { padding: theme.space.s16, gap: theme.space.s16 },
    /** The dock of an experiment's page beside its open try. */
    dock: { width: 960, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s32, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    card: { padding: theme.space.s12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default },
    window: { width: '100%', maxWidth: 528, gap: theme.space.s24 },
    pane: { width: 368, maxWidth: '100%', gap: theme.space.s16 },
}));
