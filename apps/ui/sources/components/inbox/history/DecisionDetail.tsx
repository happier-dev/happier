import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Timeline, type TimelineItemContent } from '@happier-dev/plugin-ui';

import type { DecisionHistoryRow, DecisionOutcomeItem, DecisionOutcomesResult } from '@/activity/history/decisionHistoryTypes';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { SaveMemoryDecisionSheet } from '@/components/memory/SaveMemoryDecisionSheet';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { areAllQuestionsAnswered, buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionAnswers';
import { readQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionFormAnswers';
import { QuestionFields } from '@/components/tools/renderers/workflow/QuestionFields';
import type { QuestionFormState } from '@/components/tools/renderers/workflow/useQuestionForm';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { QuestionCorrection, QuestionCorrectionsResult, SendQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrectionTypes';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import {
    describeCorrectedAnswer, describeCorrectionFailure, describeDecisionAnswer, describeDecisionSubject, describeWholeDecision, useDecisionAnswerer, useDecisionSourceName, type DecisionAnswerer,
} from './decisionPresentation';

type Step =
    | Readonly<{ kind: 'answered'; key: string; at: number }>
    | Readonly<{ kind: 'corrected'; key: string; at: number; correction: QuestionCorrection }>
    | Readonly<{ kind: 'outcome'; key: string; at: number; item: DecisionOutcomeItem }>;

const OUTCOME_GLYPH: Readonly<Record<DecisionOutcomeItem['kind'], IconName>> = {
    ended: 'check', running: 'play', stopped: 'stop', failed: 'warning', artifact: 'file', file: 'file', message: 'chat',
};

export type DecisionDetailProps = Readonly<{
    row: DecisionHistoryRow;
    outcomes: DecisionOutcomesResult;
    corrections: QuestionCorrectionsResult;
    onSendCorrection: SendQuestionCorrection;
    onOpenSource: () => void;
    onOpenOutcome: (item: DecisionOutcomeItem) => void;
    /** An answer the lead gave: how it decided, and the rule that let it. */
    onOpenRun?: () => void;
    /** Who an automatic answer came from; absent while that is being read. */
    automationName?: string | null;
    /** That rule as it stands now. */
    rule?: string;
    onChangeRule?: () => void;
    /** Beside the list the pane closes; as its own page it leads back. */
    onClose: () => void;
    asPage: boolean;
}>;

/**
 * One earlier answer: what was asked, what was chosen, what came of it, and the way to correct it while the work
 * still uses it. The same page reads an answer somebody gave for the person.
 */
export const DecisionDetail = React.memo(function DecisionDetail(props: DecisionDetailProps) {
    const { row, outcomes, corrections, asPage } = props;
    const { theme } = useUnistyles();
    const answerer = useDecisionAnswerer(row, props.automationName);
    const sourceName = useDecisionSourceName(row, outcomes.sessionTitle);
    const questions = row.questions;
    const latest = corrections.corrections.at(-1);
    const first = React.useMemo(() => questions && row.answer
        ? readQuestionFormAnswers(questions, { answers: row.answer.values ?? {}, answerDetails: row.answer.details }) : null, [questions, row.answer]);
    const now = React.useMemo(() => questions && latest && latest.status !== 'failed'
        ? readQuestionFormAnswers(questions, latest.draft) : null, [latest, questions]);
    const [draft, setDraft] = React.useState<QuestionFormState | null>(null);
    const [sending, setSending] = React.useState(false);
    const [remembering, setRemembering] = React.useState(false);
    const [remembered, setRemembered] = React.useState(false);
    const rememberRef = React.useRef<View>(null);
    const standing = now ?? first;
    const changed = draft !== null && standing !== null && questions !== undefined
        && JSON.stringify(buildQuestionFormAnswers(questions, draft)) !== JSON.stringify(buildQuestionFormAnswers(questions, standing));
    const canSend = changed && !sending && areAllQuestionsAnswered(questions!, draft!);
    const canCorrect = questions !== undefined && standing !== null && row.status === 'approved' && corrections.eligibility.ok;
    // Without the answer there is nothing to correct, and nothing to explain; a secret one is left out on purpose.
    const refusal = row.kind === 'question' && row.status === 'approved' && !corrections.eligibility.ok
        && (standing || corrections.eligibility.reason === 'secret_answer') ? corrections.eligibility.reason : null;
    const source = !standing || row.status !== 'approved' ? null : outcomes.memorySeed?.kind === 'available' ? outcomes.memorySeed.seed
        : row.memorySeed.kind === 'available' ? row.memorySeed.seed : null;
    const seed = React.useMemo(() => {
        const text = source && describeWholeDecision(row, latest?.status === 'failed' ? null : latest?.draft);
        return text ? { sourceMessageRef: source.sourceMessageRef, text } : null;
    }, [latest, row, source]);
    const send = async () => {
        if (!canSend) return;
        setSending(true);
        try {
            await props.onSendCorrection(row, buildQuestionFormAnswers(questions!, draft!));
            setDraft(null);
        } finally {
            setSending(false);
        }
    };
    const expired = row.kind === 'question' && !questions;
    const title = row.kind === 'approval' ? t('inbox.work.history.anApproval')
        : answerer?.kind === 'you' ? t('inbox.work.history.yourAnswer')
        : answerer ? t('inbox.work.history.nameAnswer', { name: answerer.name }) : t('inbox.work.history.anAnswer');
    const facts = [sourceName, row.projectName, row.completedAt === undefined ? null : formatAsOfTime(row.completedAt)].filter((fact): fact is string => Boolean(fact));

    return (
        <View testID="decision-history.detail" style={styles.root}>
            <PaneHeader
                testID="decision-history.detail.header"
                title={title}
                line={{ segments: facts }}
                actions={expired ? null : <RoundButton testID="decision-history.open-source" size="small" display="ghost" title={t('inbox.work.history.openSource')} onPress={props.onOpenSource} />}
                {...(asPage ? { navigation: { onBack: props.onClose, includeTopInset: true, backTestID: 'decision-history.back' } } : { onClose: props.onClose })}
            />
            <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                {questions && standing ? (
                    <View style={styles.questions}>
                        <QuestionFields
                            questions={questions}
                            form={draft ?? standing}
                            canInteract={draft !== null && !sending}
                            recorded={draft === null}
                            prominent
                            replaced={draft !== null || now !== null ? first : null}
                            onChange={(produce) => setDraft(current => current && produce(current))}
                            onSubmitKey={() => { if (!canSend) return false; void send(); return true; }}
                        />
                    </View>
                ) : expired ? (
                    <SurfaceStateCard testID="decision-history.expired" kind="unavailable" layout="inline"
                        title={t('inbox.work.history.detailExpired')}
                        action={{ label: t('inbox.work.history.openSource'), onPress: props.onOpenSource }} />
                ) : (
                    <View style={styles.approval}>
                        <Text selectable style={styles.subject}>{describeDecisionSubject(row)}</Text>
                        <Text testID="decision-history.answer" style={styles.answer}>{describeDecisionAnswer(row)}</Text>
                        {row.approvalChange === 'recorded' && row.approvalChanges?.allowedTools?.length ? (
                            <Text style={styles.reason}>{t('inbox.work.history.alsoAllowed', { items: row.approvalChanges.allowedTools.join(', ') })}</Text>
                        ) : null}
                    </View>
                )}
                {row.reason && row.kind === 'question' ? <Text testID="decision-history.reason" selectable style={styles.reason}>{row.reason}</Text> : null}
                {!draft && props.rule ? <Text testID="decision-history.rule" style={styles.reason}>{props.rule}</Text> : null}
                {!draft && row.answeredBy?.kind === 'automation' && (props.onOpenRun || props.onChangeRule) ? (
                    <View style={styles.leadLinks}>
                        {props.onOpenRun ? <TextLinkButton testID="decision-history.open-run" label={t('inbox.work.lead.openRun')} onPress={props.onOpenRun} /> : null}
                        {props.onChangeRule ? <TextLinkButton testID="decision-history.change-rule" label={t('inbox.work.lead.changeRule')} onPress={props.onChangeRule} /> : null}
                    </View>
                ) : null}
                {draft ? <Text style={styles.reason}>{t('inbox.work.history.correctionGoesTo', { name: sourceName })}</Text> : (
                    <>
                        {now ? <Text accessibilityLiveRegion="polite" style={styles.reason}>{t('inbox.work.history.correctionSent')}</Text> : null}
                        <DecisionSteps row={row} answerer={answerer} outcomes={outcomes} corrections={corrections.corrections}
                            sourceName={sourceName} onOpenOutcome={props.onOpenOutcome} />
                        {refusal ? (
                            <View testID="decision-history.read-only" style={styles.note}>
                                <Icon name="lock" size={16} color={theme.colors.text.tertiary} />
                                <Text style={[styles.reason, styles.noteText]}>{t(`inbox.work.history.refusal.${refusal}`)}</Text>
                            </View>
                        ) : null}
                    </>
                )}
            </ScrollView>
            {draft ? (
                <PagePinnedBar appearance="embedded" style={styles.bar}>
                    <View style={styles.barEnd}>
                        <RoundButton testID="decision-history.cancel" size="small" display="ghost" title={t('common.cancel')} disabled={sending} onPress={() => setDraft(null)} />
                        <RoundButton testID="decision-history.send" size="small" title={t('inbox.work.history.sendCorrection')} disabled={!canSend} loading={sending} busyKeepsTitle onPress={() => { void send(); }} />
                    </View>
                </PagePinnedBar>
            ) : canCorrect || seed ? (
                <PagePinnedBar appearance="embedded" style={styles.bar}>
                    <View style={styles.barEnd}>
                        {seed ? (
                            <View ref={rememberRef} collapsable={false}>
                                <RoundButton testID="decision-history.remember" size="small" display="secondary" disabled={remembered}
                                    title={remembered ? t('tools.askUserQuestion.remembered') : t('tools.askUserQuestion.rememberThis')} onPress={() => setRemembering(true)} />
                            </View>
                        ) : null}
                        {canCorrect ? <RoundButton testID="decision-history.correct" size="small" title={t('inbox.work.history.correct')} onPress={() => setDraft(standing)} /> : null}
                    </View>
                </PagePinnedBar>
            ) : null}
            {remembering && seed ? (
                <SaveMemoryDecisionSheet seed={seed} anchorRef={rememberRef} onClose={() => setRemembering(false)}
                    onSaved={() => { setRemembering(false); setRemembered(true); }} />
            ) : null}
        </View>
    );
});

/** What came of it: the answer, the work that followed and each correction with its arrival, oldest first. */
function DecisionSteps(props: Readonly<{
    row: DecisionHistoryRow;
    answerer: DecisionAnswerer | null;
    outcomes: DecisionOutcomesResult;
    corrections: readonly QuestionCorrection[];
    sourceName: string;
    onOpenOutcome: (item: DecisionOutcomeItem) => void;
}>) {
    const { theme } = useUnistyles();
    const { row, answerer, outcomes, corrections, sourceName, onOpenOutcome } = props;
    const steps = React.useMemo(() => {
        const all: Step[] = [
            ...(row.completedAt === undefined ? [] : [{ kind: 'answered' as const, key: 'answered', at: row.completedAt }]),
            ...outcomes.items.map(item => ({ kind: 'outcome' as const, key: item.key, at: item.at, item })),
            ...corrections.map(correction => ({ kind: 'corrected' as const, key: correction.localId, at: correction.at, correction })),
        ];
        return all.sort((a, b) => a.at - b.at);
    }, [corrections, outcomes.items, row.completedAt]);
    const glyph = (name: IconName) => <Icon name={name} size={14} color={theme.colors.text.secondary} />;
    const heading = (lead: string, words?: string | null) => (
        <Text style={styles.step}><Text style={styles.stepLead}>{lead}</Text>{words ? ` · ${words}` : ''}</Text>
    );
    const renderStep = (step: Step): TimelineItemContent => {
        const time = <Text style={styles.time}>{formatAsOfTime(step.at)}</Text>;
        if (step.kind === 'answered') {
            const lead = row.kind === 'approval' ? describeDecisionAnswer(row)
                : answerer?.kind === 'you' ? t('inbox.work.history.youAnswered')
                : answerer ? t('inbox.work.history.nameAnswered', { name: answerer.name }) : t('inbox.work.history.wasAnswered');
            return { glyph: glyph(row.kind === 'approval' ? 'shield-check' : 'chat'), heading: heading(lead, row.kind === 'approval' || !row.answer?.described ? null : describeDecisionAnswer(row)), time };
        }
        if (step.kind === 'corrected') {
            return {
                glyph: glyph('pencil-simple'), time,
                heading: heading(t('inbox.work.history.youCorrected'), describeCorrectedAnswer(row, step.correction.draft)),
                body: <CorrectionArrival correction={step.correction} name={sourceName} row={row} />,
            };
        }
        const { item } = step;
        return {
            glyph: glyph(OUTCOME_GLYPH[item.kind]), time,
            heading: item.open
                ? <Text accessibilityRole="link" numberOfLines={2} onPress={() => onOpenOutcome(item)} style={[styles.stepLead, styles.link]}>{outcomeWords(item)}</Text>
                : heading(outcomeWords(item)),
        };
    };
    if (steps.length === 0 && outcomes.status !== 'loading' && outcomes.status !== 'partial') return null;
    return (
        <View testID="decision-history.outcomes" style={styles.outcomes}>
            <Text accessibilityRole="header" style={styles.section}>{t('inbox.work.history.outcomes')}</Text>
            <CorePluginUiPresentationScope>
                <Timeline<Step> inline timeAlign="end" accessibilityLabel={t('inbox.work.history.outcomes')} items={steps} keyForItem={step => step.key} renderItem={renderStep} />
            </CorePluginUiPresentationScope>
            {outcomes.status === 'loading' ? <ActivitySpinner size="small" color={theme.colors.text.tertiary} />
                : outcomes.status === 'partial' ? <Text style={styles.reason}>{t('inbox.work.history.outcomesPartial')}</Text> : null}
        </View>
    );
}

function outcomeWords(item: DecisionOutcomeItem): string {
    switch (item.kind) {
        case 'ended': return t('inbox.work.history.workEnded');
        case 'running': return t('inbox.work.history.workRunning');
        case 'stopped': return t('inbox.work.history.workStopped');
        case 'failed': return t('inbox.work.history.workFailed');
        case 'message': return item.title ?? t('inbox.work.history.aMessage');
        case 'artifact':
        case 'file': return item.title ?? t('inbox.work.history.aFile');
    }
}

function CorrectionArrival(props: Readonly<{ correction: QuestionCorrection; name: string; row: DecisionHistoryRow }>) {
    const { theme } = useUnistyles();
    const { correction, name, row } = props;
    const waiting = correction.status === 'waiting_for_computer';
    // The Home keeps a correction until the computer takes it; only an absent computer is worth waiting words.
    const away = useMachinePresenceSummary(row.source.scope.serverId, waiting ? row.askingSession.machineId : null).presenceOnline === false;
    const words = correction.status === 'sending' || (waiting && !away) ? t('inbox.work.history.onItsWay', { name })
        : waiting ? t('inbox.work.history.waitsForComputer', { name })
        : correction.status === 'arrived' ? t('inbox.work.history.hasIt', { name })
        : correction.status === 'not_confirmed' ? t('inbox.work.history.notConfirmed', { name })
        : t('inbox.work.history.correctionFailed', { reason: describeCorrectionFailure(correction.reason) });
    return (
        <View testID={`decision-history.arrival:${correction.status}`} accessibilityLiveRegion="polite" style={styles.arrival}>
            {correction.status === 'arrived' ? <Icon name="check" size={14} color={theme.colors.text.secondary} /> : null}
            <Text style={[styles.arrivalText, correction.status === 'failed' && styles.failed, correction.status === 'not_confirmed' && styles.attention]}>{words}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, minWidth: 0 },
    scroll: { flex: 1, minHeight: 0 },
    content: { paddingHorizontal: theme.space.s20, paddingTop: theme.space.s16, paddingBottom: theme.space.s32, gap: theme.space.s16 },
    questions: { gap: theme.space.s20 },
    approval: { gap: theme.space.s8 },
    subject: { ...Typography.variant('title'), color: theme.colors.text.primary },
    answer: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    reason: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    leadLinks: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, rowGap: theme.space.s4 },
    note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingTop: theme.space.s4 },
    noteText: { flex: 1 },
    outcomes: { gap: theme.space.s8, paddingTop: theme.space.s8 },
    section: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    step: { ...Typography.variant('body'), color: theme.colors.text.primary },
    stepLead: { ...Typography.variant('body', 'medium'), color: theme.colors.text.primary },
    link: { color: theme.colors.text.link },
    time: { ...Typography.variant('meta'), lineHeight: Typography.variant('body').lineHeight, color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
    arrival: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    arrivalText: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
    failed: { color: theme.colors.state.danger.textForeground },
    attention: { color: theme.colors.state.attention.textForeground },
    bar: { paddingHorizontal: theme.space.s20, paddingVertical: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    barEnd: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s8 },
}));
