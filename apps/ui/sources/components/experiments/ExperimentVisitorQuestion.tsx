import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { VersionPicture } from '@/components/projects/deployments/versions/VersionPicture';
import { describeTestReadingCase } from '@/components/projects/deployments/versions/testReading';
import { testDayWords } from '@/components/projects/deployments/versions/testNow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { describeExperimentVisitorQuestion } from './experimentQuestionTitles';
import type { ExperimentVisitorAnswer, ExperimentVisitorNow, ExperimentVisitorShown, ExperimentVisitorVersion } from './experimentVisitorView';

export type ExperimentVisitorAnswering = Readonly<{ /** With the version it is about, where one is kept. */ onAnswer: ((answer: ExperimentVisitorAnswer, versionId?: string) => void) | null; answering: ExperimentVisitorAnswer | null; problem: string | null;
    /** Steps changed while it waits go in with this answer. */ withSteps?: boolean;
    /** The version the person picked. It belongs to the question, so it outlives a change between the wide page and the phone. */ chosenId: string | null; onChoose: (versionId: string) => void }>;

/** After a round: one question for both, whether the better one stays and whether the next ones may be shown. */
export function ExperimentVisitorQuestion(props: ExperimentVisitorAnswering & Readonly<{ question: Extract<ExperimentVisitorNow, { kind: 'question' }>; beside: boolean }>) {
    const { question, beside, onAnswer, answering, chosenId, onChoose } = props;
    const { asks, favoured, next, choices = [] } = question;
    const asksWinner = asks.includes('winner');
    const showsNext = asks.includes('next_round') && next.length > 0;
    const choosing = favoured === null && choices.length > 0;
    const keptId = favoured?.id ?? choices.find((version) => version.id === chosenId)?.id;
    const keeps = favoured !== null || choosing;
    // With versions to choose from and next ones too, the pictures need the whole width.
    const pictured = beside && choices.length + next.length <= 3;
    const { theme } = useUnistyles();
    const title = describeExperimentVisitorQuestion(question);
    const brought = favoured ? favoured.numbers : asksWinner ? describeUnfair(question.readingCase)
        ?? (!choosing && question.nothingBetter ? t('experimentVisitors.question.nothingBetter') : undefined) : undefined;
    const then = next.length > 0 && question.nextResultOnMs !== null && question.nextPercent !== null
        ? t('experimentVisitors.question.wouldSee', { share: formatWithCachedNumberFormatter(question.nextPercent), count: next.length, date: testDayWords(question.nextResultOnMs) }) : null;
    const button = (answer: ExperimentVisitorAnswer, words: string, display: 'default' | 'secondary' | 'ghost') => (
        <RoundButton key={answer} testID={`experiment-visitor-${answer}`} size={beside ? 'small' : 'answer'} display={display} title={words} style={beside || display === 'default' ? undefined : styles.half}
            loading={answering === answer} disabled={answering !== null || (answer.startsWith('keep') && keptId === undefined)} onPress={() => answer.startsWith('keep') ? onAnswer?.(answer, keptId) : onAnswer?.(answer)} />
    );
    const out = asksWinner && !choosing ? button('leave_out', t('experimentVisitors.question.leaveOut'), 'ghost') : null;
    const other = asksWinner
        ? keeps && showsNext ? button('keep', t('experimentVisitors.question.onlyKeep'), 'secondary') : null
        : showsNext ? button('not_now', t('experimentVisitors.question.notNow'), 'secondary') : null;
    const yes = asksWinner
        ? !keeps ? null
            : showsNext ? button('keep_and_show', t('experimentVisitors.question.keepAndShow', { count: next.length }), 'default')
                : button('keep', t('experimentVisitors.question.keep'), 'default')
        : showsNext ? button('show', t('experimentVisitors.question.show', { count: next.length }), 'default') : null;
    return (
        <View testID="experiment-visitor-question" style={styles.root}>
            <View style={pictured ? styles.wide : styles.near}>
                <View style={styles.words}>
                    <View style={styles.head}>
                        <Icon name="chat-circle-dots" size={ICON_SIZE.xs} color={theme.colors.state.warning.foreground} />
                        <Text variant="body" emphasis="semiBold">{t('tools.names.question')}</Text>
                        <Text variant="body" style={styles.quiet}>{t('tools.askUserQuestion.trayWaits')}</Text>
                    </View>
                    <Text variant={beside ? 'label' : 'heading'} emphasis="semiBold" accessibilityRole="header">{title}</Text>
                    {brought || then ? <Text variant="body" style={styles.quiet}>{[brought, then].filter(Boolean).join(' ')}</Text> : null}
                    <Text variant="body" style={styles.quiet}>{t('experimentVisitors.question.keeps', { date: testDayWords(question.answerUntilMs) })}</Text>
                    {props.withSteps ? <Text testID="experiment-visitor-question-with-steps" variant="body" style={styles.quiet}>{t('workflows.run.stepsEdit.goesWithAnswer')}</Text> : null}
                    {props.problem ? <FieldErrorText testID="experiment-visitor-question-problem">{props.problem}</FieldErrorText> : null}
                </View>
                <View style={beside ? styles.pictures : styles.rows}>
                    {choosing ? (
                        <View role="radiogroup" accessibilityLabel={title} style={styles.pictures}>
                            {choices.map((version, index) => <Choice key={version.id} version={version} name={index === 0 && version.id === question.beforeId ? t('experiments.before') : version.name} beside={beside} chosen={keptId === version.id} disabled={!onAnswer || answering !== null} onChoose={() => onChoose(version.id)} />)}
                        </View>
                    ) : null}
                    {choosing && next.length === 0 ? null : <View style={styles.pictures}>
                        {favoured ? <Picture version={favoured} beside={beside} chosen /> : null}
                        {keeps && next.length > 0 ? <View style={styles.caret}><Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /></View> : null}
                        {next.map((version) => <Picture key={version.id} version={version} beside={beside} />)}
                    </View>}
                </View>
            </View>
            {!onAnswer ? null : beside
                ? <View style={styles.answers}>{out}<View style={styles.room} />{other}{yes}</View>
                : <View style={styles.answersNear}>{yes}{out || other ? <View style={styles.answers}>{out}{other}</View> : null}</View>}
        </View>
    );
}

/** Why the numbers can’t be compared. That it was too close, or too few came, the title and the versions say already. */
function describeUnfair(readingCase: Parameters<typeof describeTestReadingCase>[0]) {
    switch (readingCase) {
        case 'too-close': case 'too-few': return undefined;
        case 'display-gap': return t('experimentVisitors.question.notShown');
        default: return describeTestReadingCase(readingCase);
    }
}

function Choice(props: Readonly<{ version: ExperimentVisitorShown; name: string; beside: boolean; chosen: boolean; disabled: boolean; onChoose: () => void }>) {
    const { version, name, chosen } = props;
    const value = version.reading?.value;
    return (
        <HappierPressable testID={`experiment-visitor-choice-${version.id}`} accessibilityRole="radio" checked={chosen} accessibilityLabel={value === undefined ? name : `${name}, ${value}`}
            disabled={props.disabled} onPress={props.onChoose} style={props.beside ? styles.picture : styles.pictureNear}>
            <View style={chosen ? styles.chosen : styles.frame}><VersionPicture version={version} page /></View>
            <Text variant="meta" emphasis={chosen ? 'semiBold' : undefined} numberOfLines={2} style={chosen ? null : styles.quiet}>{name}</Text>
            {value === undefined ? null : <Text variant="meta" style={styles.quiet}>{value}</Text>}
        </HappierPressable>
    );
}

function Picture(props: Readonly<{ version: ExperimentVisitorVersion; beside: boolean; chosen?: boolean }>) {
    return (
        <View style={props.beside ? styles.picture : styles.pictureNear}>
            <View style={props.chosen ? styles.chosen : styles.frame}><VersionPicture version={props.version} page /></View>
            <Text variant="meta" emphasis={props.chosen ? 'semiBold' : undefined} numberOfLines={2} style={props.chosen ? null : styles.quiet}>{props.version.name}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', gap: theme.space.s12 },
    wide: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s24 },
    near: { gap: theme.space.s16 },
    words: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: theme.space.s4 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    pictures: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    rows: { gap: theme.space.s16 },
    picture: { width: 100, gap: theme.space.s4 },
    pictureNear: { flex: 1, minWidth: 0, maxWidth: 104, gap: theme.space.s4 },
    /** The ring stands around the picture, so a picture never changes its size when it is the one. */
    chosen: { borderRadius: theme.borderRadius.lg + 3, borderWidth: 2, borderColor: theme.colors.text.primary, padding: 1 },
    frame: { padding: 3 },
    caret: { height: 76, justifyContent: 'center' },
    answers: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    answersNear: { gap: theme.space.s8 },
    room: { flex: 1 },
    half: { flex: 1 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
