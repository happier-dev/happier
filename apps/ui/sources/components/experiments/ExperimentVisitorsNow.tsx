import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { testDayWords } from '@/components/projects/deployments/versions/testNow';
import { describeVersionFailure } from '@/components/projects/deployments/versions/useVersionEffect';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { ExperimentNowLine } from './ExperimentNowLine';
import { ExperimentVisitorDays } from './ExperimentVisitorDays';
import { ExperimentVisitorDots } from './ExperimentVisitorDots';
import { ExperimentVisitorFacts } from './ExperimentVisitorFacts';
import { ExperimentVisitorQuestion, type ExperimentVisitorAnswering } from './ExperimentVisitorQuestion';
import type { ExperimentVisitorNow } from './experimentVisitorView';

const DAY_MS = 86_400_000;

/** What happens now in an experiment whose answer comes from visitors. While they decide nothing works, so nothing turns. */
export function ExperimentVisitorsNow(props: Readonly<{
    now: ExperimentVisitorNow;
    beside?: boolean;
    /** In a page's dock, whose question keeps its pictures beside its words however narrow it is. */
    dock?: boolean;
    /** Only for a picture of a known day. */
    nowMs?: number;
    answering?: ExperimentVisitorAnswering;
    /** Bring the visitors back once more, and nothing else. */
    onTryAgain?: () => void;
    onLook?: () => void;
    onBringBack?: () => void;
    codeAction?: React.ReactNode;
}>) {
    const { now } = props;
    const beside = props.beside === true;
    const nowMs = props.nowMs ?? Date.now();
    const { theme } = useUnistyles();
    const works = <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    const mark = (name: 'moon' | 'clock') => <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
    switch (now.kind) {
        case 'making': case 'checking': case 'comparing': case 'publishing':
            return <ExperimentNowLine icon={works} title={t('experimentVisitors.now.round', { count: now.round })} line={now.keptUntilMs === undefined ? t(`experimentVisitors.now.${now.kind}`) : `${t(`experimentVisitors.now.${now.kind}`)}. ${t('experimentVisitors.now.keeps', { date: testDayWords(now.keptUntilMs) })}`} />;
        case 'waiting': {
            const date = testDayWords(now.resultOnMs);
            // The last ones came in on a day before; nobody new does now.
            const closed = nowMs >= now.newVisitorsUntilMs && now.newVisitorsUntilMs + DAY_MS <= now.resultOnMs;
            return (
                <ExperimentNowLine testID="experiment-visitor-waiting" icon={mark('moon')} beside={beside} title={t('experimentVisitors.now.untilTitle', { date })}
                    line={closed ? t('experimentVisitors.now.closedLine', { last: testDayWords(now.newVisitorsUntilMs), date }) : t('experimentVisitors.now.untilLine', { date })}>
                    <ExperimentVisitorDays startedAtMs={now.startedAtMs} resultOnMs={now.resultOnMs} nowMs={nowMs} beside={beside} />
                </ExperimentNowLine>
            );
        }
        case 'reading':
            return now.problem === undefined ? <ExperimentNowLine icon={works} title={t('experimentVisitors.now.reading')} />
                : <ExperimentNowLine icon={mark('clock')} title={t('experimentVisitors.now.late')} line={`${now.problem} ${t('experimentVisitors.now.lateLine')}`.trim()} />;
        case 'question':
            return <ExperimentVisitorQuestion onAnswer={null} answering={null} problem={null} chosenId={null} onChoose={() => {}} {...props.answering} question={now} beside={beside || props.dock === true} />;
        case 'too_late':
            return <ExperimentNowLine icon={mark('clock')} title={t('experimentVisitors.question.late')} line={t('experimentVisitors.question.lateLine')} />;
        case 'back': return <BackLine {...props} now={now} />;
        case 'kept':
            return (
                <View style={styles.kept}>
                    <ExperimentVisitorFacts kept={now} codeAction={props.codeAction} />
                    {now.state === 'confirmed' && props.onBringBack ? <View style={styles.buttons}><RoundButton testID="experiment-visitor-bring-back" size="small" display="secondary" title={t('experimentVisitors.kept.bringBack')} onPress={props.onBringBack} /></View> : null}
                </View>
            );
    }
}

/** Stopping is one thing, bringing the visitors back another: it says so only once that is confirmed. */
function BackLine(props: Readonly<{ now: Extract<ExperimentVisitorNow, { kind: 'back' }>; onTryAgain?: () => void; onLook?: () => void }>) {
    const { now } = props;
    const { theme } = useUnistyles();
    const stopped = <Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />;
    switch (now.state) {
        case 'asked': return <ExperimentNowLine icon={<ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} title={t(now.again ? 'experimentVisitors.back.again' : 'experimentVisitors.back.stopping')} line={now.place === undefined ? undefined : t('experimentVisitors.back.waits', { place: now.place })}><ExperimentVisitorDots state={now.again ? 'unknown' : 'going'} /></ExperimentNowLine>;
        case 'confirmed': return <ExperimentNowLine icon={stopped} title={t('experiments.endStopped')} line={t('experimentVisitors.back.done')}><ExperimentVisitorDots state="back" /></ExperimentNowLine>;
        case 'not_needed': return <ExperimentNowLine icon={stopped} title={t('experiments.endStopped')} line={t('experimentVisitors.back.nobody')} />;
        case 'superseded': return <ExperimentNowLine icon={<Icon name="minus-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} title={t('experimentVisitors.back.released')} line={t('experimentVisitors.back.releasedLine')} />;
        case 'unconfirmed': return (
            <ExperimentNowLine testID="experiment-visitor-unconfirmed" icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />} title={t('experimentVisitors.back.unknown')} line={[
                ...(now.place === undefined ? [] : [t('experimentVisitors.back.unknownLine', { place: now.place })]),
                ...(now.code === undefined ? [] : [describeVersionFailure(now.code, now.place)]),
            ].join(' ') || undefined}>
                <ExperimentVisitorDots state="unknown" />
                <View style={styles.buttons}>
                    {props.onTryAgain ? <RoundButton testID="experiment-visitor-try-again" size="small" title={t('experimentVisitors.back.tryAgain')} onPress={props.onTryAgain} /> : null}
                    {props.onLook ? <RoundButton testID="experiment-visitor-look" size="small" display="secondary" title={t('experimentVisitors.back.look')} onPress={props.onLook} /> : null}
                </View>
            </ExperimentNowLine>
        );
    }
}

const styles = StyleSheet.create((theme) => ({
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, marginTop: theme.space.s12 },
    kept: { width: '100%' },
}));
