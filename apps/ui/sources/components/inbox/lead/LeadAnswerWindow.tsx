import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import type { LeadAnswerPreview, LeadAnswerRule, LeadAnswers } from '@/activity/leadAnswers/leadAnswerTypes';
import { useAutomationAnswererName, type LeadTrigger } from '@/components/inbox/history/automationAnswerer';
import { describeAnswerer, describeDecisionAnswer, describeDecisionSubject, describeReplacingAnswer, useDecisionAnswerer, wasAnsweredForPerson } from '@/components/inbox/history/decisionPresentation';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { useProfile } from '@/sync/domains/state/storage';
import { useLatestQuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrection';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import type { CustomModalChromeConfig } from '@/modal/types';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { LeadAnswerRuleSentence } from './LeadAnswerRuleSentence';
import { describeLeadAnswerFailure, describeLeadAnswerSaveFailure, leadAnswerName } from './leadAnswerPresentation';

/** The last questions the window tries the rule on. */
const PREVIEWED_QUESTIONS = 5;

export type LeadAnswerWindowProps = Readonly<{
    lead: LeadAnswers;
    /** What the person was asked before, newest first. */
    questions: readonly DecisionHistoryRow[];
    questionsLoading: boolean;
    onReadAgain: () => void;
}>;

/**
 * Let my lead answer: the title is the rule itself, and beneath it stand the last questions, sorted by what that rule
 * would have meant. Changing a word of the sentence sorts them again; nothing is asked and nothing runs.
 */
export const LeadAnswerWindow = React.memo(function LeadAnswerWindow(props: LeadAnswerWindowProps & CustomModalInjectedProps) {
    const { lead, onClose, onReadAgain, setChrome } = props;
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const phone = useDeviceType() === 'phone';
    // Untouched, the sentence follows the saved rule, also when its owner's fresh read arrives after the window opened.
    const [edited, setEdited] = React.useState<LeadAnswerRule | null>(null);
    const rule = edited ?? lead.rule ?? lead.suggested;
    const [busy, setBusy] = React.useState<Readonly<{ kind: 'save' | 'off'; wasOn: boolean }> | null>(null);
    const [failed, setFailed] = React.useState<Readonly<{ failure: ActionExecuteFailure; wasOn: boolean }> | null>(null);
    const name = leadAnswerName(lead.handler);
    const agent = lead.handler?.name;
    // The rule goes off on the way to a changed one; the actions keep their places until it is settled.
    const on = busy?.wasOn ?? lead.rule !== null;
    const unchanged = lead.rule !== null && sameRule(lead.rule, rule);
    const complete = rule.kinds.length > 0 && rule.projectIds.length > 0;
    const unavailable = lead.status === 'unavailable';
    const ready = lead.status === 'ready' && busy === null;
    const failure = failed && describeLeadAnswerSaveFailure(failed.failure, failed.wasOn && !on);
    const change = React.useCallback((next: LeadAnswerRule) => { setFailed(null); setEdited(next); }, []);
    const settle = React.useCallback(async (kind: 'save' | 'off') => {
        setBusy({ kind, wasOn: on });
        setFailed(null);
        const result = await (kind === 'off' ? lead.turnOff() : lead.save(rule));
        if (result.kind === 'saved') {
            if (kind === 'save') publishPresentationNotice({ key: 'lead-answers', severity: 'info',
                message: agent ? t('inbox.work.lead.onNow', { name: agent }) : t('inbox.work.lead.onNowUnnamed') });
            return onClose();
        }
        setEdited(rule);
        setFailed({ failure: result.failure, wasOn: on });
        // The owner shows what is saved now; the person's own choice stays in the sentence.
        setBusy(null);
    }, [agent, lead, on, onClose, rule]);

    useModalCardChrome(setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        header: 'question' as const,
        title: unavailable ? t('inbox.work.lead.title') : <LeadAnswerRuleSentence name={name} rule={rule} projects={lead.projects} disabled={busy !== null} onChange={change} />,
        footer: unavailable ? null : (
            <ModalCardFooterActions
                cancel={on ? undefined : { onPress: onClose, disabled: busy !== null, testID: 'lead-answers.cancel' }} phoneCancel
                lead={failure ? undefined : (
                    <View style={styles.note}>
                        <Icon name="file-text" size={16} color={theme.colors.text.secondary} />
                        <Text style={styles.noteText}>{t('inbox.work.lead.correctable')}</Text>
                    </View>
                )}
                status={failure} statusTone="danger" statusTestID="lead-answers.failure"
            >
                {on ? <RoundButton testID="lead-answers.off" display="ghost" title={t('inbox.work.lead.turnOff')} loading={busy?.kind === 'off'}
                    disabled={!ready} onPress={() => { void settle('off'); }} /> : null}
                <RoundButton testID="lead-answers.save" loading={busy?.kind === 'save'} busyKeepsTitle disabled={!complete || !ready}
                    title={unchanged ? t('common.done') : on ? t('inbox.work.lead.changeIt') : agent ? t('inbox.work.lead.turnOn', { name: agent }) : t('inbox.work.lead.title')}
                    onPress={() => { if (unchanged) onClose(); else void settle('save'); }} />
            </ModalCardFooterActions>
        ),
    }), [agent, busy, change, complete, failure, lead.projects, name, on, onClose, ready, rule, settle, theme, unavailable, unchanged]));

    const previews = props.questions.slice(0, PREVIEWED_QUESTIONS).map(row => lead.preview(rule, row));
    const theirs = previews.filter(preview => preview.goesTo === 'lead');
    const yours = previews.filter(preview => preview.goesTo === 'person');
    if (unavailable) return (
        <View testID="lead-answers.unavailable" style={[styles.body, { paddingHorizontal: gutter, paddingBottom: gutter }]}>
            <SurfaceStateCard kind="unavailable" layout="inline" title={describeLeadAnswerFailure(lead.failure)}
                action={{ label: t('common.retry'), onPress: onReadAgain }} />
        </View>
    );
    return (
        <View testID="lead-answers" style={[styles.body, { paddingHorizontal: gutter }]}>
            {previews.length > 0 ? (
                <>
                    <Text style={styles.caption}>{t('inbox.work.lead.lastQuestions', { count: previews.length })}</Text>
                    <View accessibilityLiveRegion="polite" style={[styles.columns, phone && styles.stacked]}>
                        <Column stacked={phone} testID="lead-answers.theirs" title={agent ? t('inbox.work.lead.theirs', { name: agent }) : t('inbox.work.lead.theirsUnnamed')} count={theirs.length} empty={t('inbox.work.lead.none')}
                            mark={<Icon name="robot" size={16} color={theme.colors.text.secondary} />}>
                            {theirs.map(preview => <Card key={preview.row.key} preview={preview} leadTrigger={lead.triggerId ?? null} />)}
                        </Column>
                        <Column stacked={phone} testID="lead-answers.yours" title={t('inbox.work.lead.yours')} count={yours.length} empty={t('inbox.work.lead.none')}
                            mark={<OwnMark />}>
                            {yours.map(preview => <Card key={preview.row.key} preview={preview} leadTrigger={lead.triggerId ?? null} />)}
                        </Column>
                    </View>
                </>
            ) : props.questionsLoading ? (
                <View style={styles.waiting}><ActivitySpinner size="small" color={theme.colors.text.tertiary} />
                    <Text style={styles.caption}>{t('inbox.work.lead.lookingBack')}</Text></View>
            ) : null}
            <Text style={styles.promise}>{agent ? t('inbox.work.lead.promise', { name: agent }) : t('inbox.work.lead.promiseUnnamed')}</Text>
        </View>
    );
});

export const LEAD_ANSWER_WINDOW_CHROME: CustomModalChromeConfig = {
    kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
    dimensions: { size: 'md', width: 640 }, testID: 'lead-answers-window',
};

function Column(props: Readonly<{ stacked: boolean; testID: string; title: string; mark: React.ReactNode; count: number; empty: string; children: React.ReactNode }>) {
    return (
        <View testID={props.testID} style={[styles.column, props.stacked ? styles.columnStacked : styles.columnTall]}>
            <View accessibilityRole="header" style={styles.columnHead}>
                {props.mark}
                <Text style={styles.columnTitle}>{props.title}</Text>
                <Text style={styles.count}>{props.count}</Text>
            </View>
            {props.count === 0 ? <Text style={[styles.none, !props.stacked && styles.noneTall]}>{props.empty}</Text> : props.children}
        </View>
    );
}

const OWN_MARK_KEYS = ['id', 'avatar', 'linkedProviders'] as const;
const selectOwnMark = (profile: ReturnType<typeof useProfile>) => ({ id: profile.id, imageUrl: getAvatarUrl(profile), thumbhash: profile.avatar?.thumbhash });

function OwnMark() {
    const { id, imageUrl, thumbhash } = useProfile(selectOwnMark, OWN_MARK_KEYS);
    return <Avatar id={id} size={18} imageUrl={imageUrl} thumbhash={thumbhash} />;
}

/** What stands as the answer, and whose it is: the person's own words, also as a correction, or an answer given for them. */
function useAnswerFact(row: DecisionHistoryRow, leadTrigger: LeadTrigger): string | null {
    const corrected = describeReplacingAnswer(row, useLatestQuestionCorrection(row));
    const answerer = useDecisionAnswerer(row, useAutomationAnswererName(row, leadTrigger));
    if (!row.answer) return row.projectName ?? null;
    return !corrected && wasAnsweredForPerson(row) ? joinHappierFacts(describeDecisionAnswer(row), describeAnswerer(answerer))
        : t('inbox.work.lead.youSaid', { answer: corrected ?? describeDecisionAnswer(row) });
}

function Card(props: Readonly<{ preview: LeadAnswerPreview; leadTrigger: LeadTrigger }>) {
    const { preview } = props;
    const answered = useAnswerFact(preview.row, props.leadTrigger);
    return (
        <View style={styles.card}>
            <Text numberOfLines={3} style={styles.question}>{describeDecisionSubject(preview.row)}</Text>
            <Text numberOfLines={2} style={styles.fact}>{preview.goesTo === 'lead'
                ? answered
                : preview.because === 'project' && preview.row.projectName ? t('inbox.work.lead.fromProject', { project: preview.row.projectName })
                    : t(`inbox.work.lead.stays.${preview.because}`)}</Text>
        </View>
    );
}

function sameRule(left: LeadAnswerRule, right: LeadAnswerRule): boolean {
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(item => b.includes(item));
    return same(left.kinds, right.kinds) && same(left.projectIds, right.projectIds);
}

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s12 },
    caption: { ...Typography.variant('body'), color: theme.colors.text.secondary, textAlign: 'center' },
    note: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    noteText: { ...Typography.variant('body'), color: theme.colors.text.secondary, flexShrink: 1 },
    waiting: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: theme.space.s8, paddingVertical: theme.space.s20 },
    columns: { flexDirection: 'row', alignItems: 'stretch', gap: theme.space.s12 },
    stacked: { flexDirection: 'column' },
    columnStacked: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
    // Tall enough for the five, so a card that moves to the other side moves nothing else (lab `.two6`).
    columnTall: { minHeight: 330, padding: theme.space.s12, gap: theme.space.s8 },
    column: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: theme.space.s6, padding: theme.space.s10,
        borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    columnHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s4, paddingVertical: theme.space.s4 },
    columnTitle: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    count: { ...Typography.variant('body'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    none: { ...Typography.variant('body'), color: theme.colors.text.secondary, textAlign: 'center', paddingVertical: theme.space.s10 },
    noneTall: { paddingVertical: 60 },
    card: { gap: theme.space.s2, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10, borderRadius: 11,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    question: { ...Typography.variant('body', 'medium'), color: theme.colors.text.primary },
    fact: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    promise: { ...Typography.variant('body'), color: theme.colors.text.secondary, textAlign: 'center', paddingTop: theme.space.s4 },
}));
