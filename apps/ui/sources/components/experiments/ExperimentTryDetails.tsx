import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { describeExperimentBeside, describeExperimentConfirmation, describeExperimentOutcome, describeExperimentPause, describeExperimentReason, describeExperimentUnmeasuredBefore } from './experimentCopy';
import type { ExperimentOpenChat } from './ExperimentNow';
import { ExperimentVisitorHow, ExperimentVisitorRoundPictures } from './ExperimentVisitorRoundDetails';
import { ExperimentPicturePair } from './ExperimentPicturePair';
import { ExperimentReadingsPlot } from './ExperimentReadingsPlot';
import { ExperimentReviewButton, type ExperimentReviewAction } from './ExperimentReviewButton';
import { listExperimentOpenTries, isExperimentMeasuredTwice, isExperimentTryBroken, isExperimentTryRefused, readExperimentTryBase, readExperimentTryMeasure, readExperimentNotHeld, type ExperimentMustStay, type ExperimentTry, type ExperimentView } from './experimentView';
import { useExperimentTryDetail, type ExperimentTryEvidence, type ExperimentTryEvidenceContext } from './useExperimentTryDetail';

/** What the person said about trying something again, which the next tries are told. */
export type ExperimentNotAgain = Readonly<{
    /** Who won't try it again. */
    agentName: string;
    has: (id: string) => boolean;
    /** Missing where only its starter can say so. */
    onChange?: (id: string, again: boolean) => void;
    busyId: string | null;
    problem: Readonly<{ id: string; message: string }> | null;
}>;

export function describeExperimentTryHeader(view: ExperimentView, id: string): Readonly<{ title: string; subtitle: string }> {
    if (view.visitors) {
        const { current } = view;
        if (current?.id === id) return current.stage === 'needs_you' ? { title: t('experimentVisitors.now.round', { count: current.order }), subtitle: t('experimentVisitors.round.asks') }
            : { title: current.name, subtitle: t('experimentVisitors.round.running', { count: current.order }) };
        const shown = view.tries.find((candidate) => candidate.id === id);
        if (shown) return { title: shown.name, subtitle: t('experimentVisitors.now.round', { count: shown.order }) };
    }
    if (view.current?.id === id) return { title: view.current.name, subtitle: describeExperimentPause(view, view.current) ?? t(view.compared ? 'experiments.versionRunning' : 'experiments.tryRunning', { count: view.current.order }) };
    const beside = view.beside?.find((candidate) => candidate.id === id);
    if (beside) return { title: beside.name, subtitle: describeExperimentPause(view, beside) ?? describeExperimentBeside(beside) };
    const item = view.tries.find((candidate) => candidate.id === id);
    return item ? { title: item.name, subtitle: t(view.compared ? 'experiments.versionOf' : 'experiments.tryOf', { number: item.order, count: view.tries.length + listExperimentOpenTries(view).length }) }
        : { title: view.compared ? t('experiments.today') : t('experiments.before'), subtitle: view.before.value === null ? describeExperimentUnmeasuredBefore(view) : t('experiments.beforeSubtitle') };
}

/** One try, opened: what was changed, whether it stays and why, what it taught, and every reading behind it. */
export const ExperimentTryDetails = React.memo(function ExperimentTryDetails(props: Readonly<{
    view: ExperimentView;
    openId: string;
    tryEvidence?: ExperimentTryEvidenceContext | undefined;
    /** Asks for the same idea in another way, or never to come back to it. Both reach the next try. */
    onTryDifferently?: (id: string) => void;
    onDontTryAgain?: (id: string) => void;
    /** Where the experiment itself remembers it, in place of a message about it. */
    notAgain?: ExperimentNotAgain | undefined;
    /** At the end: another version than the best one can be kept, too. */
    onKeepVersion?: (id: string) => void;
    /** One that broke something or didn't hold; what speaks against it stands beside the button. */
    onKeepAnyway?: (id: string) => void;
    /** Opens what this version changed in the code. */
    onSeeChange?: (id: string) => void;
    /** Has this version reviewed, or opens the Review it has. */
    review?: ExperimentReviewAction | undefined;
    openChat?: ExperimentOpenChat | undefined;
}>) {
    const { view, openId } = props;
    const { theme } = useUnistyles();
    const { current, item, subject, readings, evidence } = useExperimentTryDetail(view, openId, props.tryEvidence);
    // A condition checked by the Run that measured it is answered with the readings; only another Run speaks for itself.
    const readRuns = new Set(evidence.flatMap((entry) => 'reading' in entry ? [entry.address.runId] : []));
    const { notAgain } = props;
    const builder = item?.builder;
    const openChat = builder && props.openChat?.(builder);
    const offers = item !== null && view.end === null && !view.compared && ((props.onTryDifferently ?? props.onDontTryAgain ?? notAgain?.onChange) !== undefined || notAgain?.has(item.id) === true);
    const dontTryAgain = notAgain?.onChange ? (id: string) => notAgain.onChange!(id, false) : props.onDontTryAgain;
    const refused = item !== null && isExperimentTryRefused(item);
    const anyway = item !== null && refused && view.end !== null && item.revision !== undefined && item.id !== view.bestId && props.onKeepAnyway !== undefined;
    // The best one is kept from the page itself, except after the chosen one didn't hold.
    const keepable = item !== null && !refused && view.end !== null && item.value !== null && props.onKeepVersion !== undefined
        && (item.improved === true || view.compared === true) && (item.id !== view.bestId || view.confirmed === 'did_not_hold');
    const broke = item?.mustStay?.find((entry) => entry.state === 'broke');
    const round = view.visitors?.rounds.find((candidate) => candidate.tryIds.includes(openId));
    return (
        <View style={styles.root}><ScrollView testID="experiment-try-details" style={styles.fill} contentContainerStyle={styles.body}>
            {subject?.change ? <Text variant="reading">{subject.change}</Text> : null}
            {view.visitors && current?.stage === 'needs_you' ? <Text variant="reading">{t('experimentVisitors.round.many')}</Text> : null}
            {subject === null && view.before.value !== null ? <Text variant="reading">{t('experiments.beforeBody', { value: view.measure.format(view.before.value) })}</Text> : null}
            {subject?.begunDifferently ? (
                <View style={styles.line}>
                    <Icon name="arrows-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <Text variant="body" style={styles.quietFill}>{t('experiments.begunDifferently')}</Text>
                </View>
            ) : null}
            {round ? <ExperimentVisitorRoundPictures round={round} />
                : subject?.pictures && props.tryEvidence?.accountLifetime ? <ExperimentPicturePair view={view} item={subject} lifetime={props.tryEvidence.accountLifetime} /> : null}
            {item ? <Verdict item={item} view={view} /> : null}
            {current && view.beside?.includes(current) && current.stage !== 'measured' && !current.readings.some((entry) => entry.label === 'with') ? (
                <View style={styles.line}>
                    <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <View style={styles.fill}>
                        <Text variant="body">{t('experiments.noMeasurements')}</Text>
                        <Text variant="body" style={styles.quiet}>{t('experiments.sideBySide.oneMeasured')}</Text>
                    </View>
                </View>
            ) : null}
            {subject?.mustStay?.length ? <MustStay items={subject.mustStay} evidence={evidence.filter((entry) => 'conditionId' in entry && !readRuns.has(entry.address.runId))} /> : null}
            {item?.lesson ? (
                <View style={styles.lesson}>
                    <Icon name="lightbulb" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <View style={styles.fill}>
                        <Text variant="body" style={styles.quiet}>{t('experiments.lesson')}</Text>
                        <Text variant="reading">{item.lesson}</Text>
                    </View>
                </View>
            ) : null}
            {round ? <ExperimentVisitorHow round={round} /> : null}
            {readings.length > 0 ? (
                <View style={styles.section}>
                    <SectionLabel>{t('experiments.readings')}</SectionLabel>
                    <ExperimentReadingsPlot measure={readExperimentTryMeasure(view.measure, subject?.order ?? 0)} rows={readings} compared={view.compared} running={current !== null && current.stage !== 'measured'} />
                    <Sources entries={evidence.filter((entry) => 'reading' in entry)} />
                </View>
            ) : null}
            {item && ((item.revision && props.onSeeChange) || props.review) ? (
                <View style={styles.section}>
                    <SectionLabel>{t('experiments.codeTitle')}</SectionLabel>
                    <View style={styles.see}>
                        {item.revision && props.onSeeChange ? <RoundButton testID="experiment-see-change" size="small" display="secondary" title={t('experiments.seeChange')} onPress={() => props.onSeeChange!(item.id)} /> : null}
                        {props.review ? <ExperimentReviewButton action={props.review} size="small" /> : null}
                    </View>
                </View>
            ) : null}
            {item?.cost || item?.duration ? (
                <Text variant="body" style={styles.quiet}>{[item.cost, item.duration].filter(Boolean).join(' · ')}</Text>
            ) : null}
            {openChat ? (
                <View style={styles.see}>
                    <TextLinkButton testID={`experiment-chat-${openId}`} presentation="inline" size="meta" label={t(builder.kind === 'session' ? 'workflows.events.openSession' : 'workflows.events.openRun')} onPress={openChat} />
                </View>
            ) : null}
        </ScrollView>
            {keepable ? (
                <View style={[styles.foot, styles.footEnd]}>
                    <RoundButton testID="experiment-keep-version" size="normal" display="secondary" title={t('experiments.keepThis')} onPress={() => props.onKeepVersion!(item.id)} />
                </View>
            ) : null}
            {anyway ? (
                <View style={styles.foot}>
                    <Text variant="body" style={styles.quietFill}>{item.outcome === 'not_confirmed' ? describeExperimentConfirmation(view.confirmed === 'not_known' ? 'not_known' : 'did_not_hold', false) : broke ? t('experiments.brokeName', { name: broke.name }) : t('experiments.brokeBodyPlain')}</Text>
                    <RoundButton testID="experiment-keep-anyway" size="normal" display="secondary" title={t('experiments.keepAnyway')} onPress={() => props.onKeepAnyway!(item.id)} />
                </View>
            ) : null}
            {offers && notAgain?.problem?.id === item.id ? <View style={styles.problem}><FieldErrorText testID="experiment-not-again-problem">{notAgain.problem.message}</FieldErrorText></View> : null}
            {offers && notAgain?.has(item.id) ? (
                <View style={styles.foot}>
                    <Text testID="experiment-not-again" variant="body" accessibilityLiveRegion="polite" style={styles.quietFill}>{t('experiments.changes.wontTry', { name: notAgain.agentName })}</Text>
                    {notAgain.onChange ? <RoundButton testID="experiment-take-back" size="normal" display="ghost" loading={notAgain.busyId === item.id} title={t('experiments.changes.takeBack')} onPress={() => notAgain.onChange!(item.id, true)} /> : null}
                </View>
            ) : offers ? (
                <View style={styles.foot}>
                    {dontTryAgain && item.outcome !== 'kept' ? <RoundButton testID="experiment-dont-try-again" size="normal" display="ghost" style={styles.leading} loading={notAgain?.busyId === item.id} title={t('experiments.dontTryAgain')} onPress={() => dontTryAgain(item!.id)} /> : <View />}
                    {props.onTryDifferently ? <RoundButton testID="experiment-try-differently" size="normal" display="secondary" title={t('experiments.tryDifferently')} onPress={() => props.onTryDifferently!(item!.id)} /> : null}
                </View>
            ) : null}
        </View>
    );
});

/**
 * Why a measurement of another Run can't be opened, in that Run's own words, under what it measured.
 * The line is held free from the start: nothing moves when the answer comes.
 */
function Sources(props: Readonly<{ entries: readonly ExperimentTryEvidence[]; items?: readonly ExperimentMustStay[] }>) {
    const { entries, items } = props;
    if (entries.length === 0) return null;
    const problems = new Map<string, Set<string>>();
    for (const entry of entries) {
        if (entry.kind === 'pending' || entry.kind === 'opened') continue;
        const words = entry.kind === 'missing' ? t('workflows.problem.notFound') : resolveWorkflowProblemPresentation(entry.error, 'run').message;
        const name = 'conditionId' in entry ? items?.find((item) => item.id === entry.conditionId)?.name : undefined;
        problems.set(words, new Set([...problems.get(words) ?? [], ...(name ? [name] : [])]));
    }
    return (
        <View testID="experiment-sources" style={styles.sources}>
            {[...problems].map(([words, names]) => <Text key={words} variant="meta" style={styles.quiet}>{items && names.size > 0 && names.size < items.length ? `${[...names].join(', ')}: ${words}` : words}</Text>)}
        </View>
    );
}

function SectionLabel(props: Readonly<{ children: string }>) {
    return <Text variant="body" emphasis="medium" accessibilityRole="header" style={styles.quiet}>{props.children}</Text>;
}

/** What broke stands first and says how; what held follows in one quiet line each. */
function MustStay(props: Readonly<{ items: readonly ExperimentMustStay[]; evidence: readonly ExperimentTryEvidence[] }>) {
    const { theme } = useUnistyles();
    const broke = props.items.filter((entry) => entry.state === 'broke');
    const rest = props.items.filter((entry) => entry.state !== 'broke');
    return (
        <View style={styles.section} testID="experiment-must-stay">
            <SectionLabel>{t('experiments.mustStay')}</SectionLabel>
            {broke.length > 0 ? (
                <View style={styles.broken}>
                    {broke.map((entry) => (
                        <View key={entry.id} style={styles.brokenEntry}>
                            {entry.detail ? <Text variant="body">{entry.detail}</Text> : null}
                            <View style={styles.line}>
                                <Icon name="x" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />
                                <Text variant="body" style={styles.fill}>{entry.name}</Text>
                            </View>
                        </View>
                    ))}
                </View>
            ) : null}
            {rest.map((entry) => (
                <View key={entry.id} style={[styles.line, styles.held]}>
                    <Icon name={entry.state === 'held' ? 'check' : 'minus-circle'} size={ICON_SIZE.sm}
                        color={entry.state === 'held' ? theme.colors.state.success.foreground : theme.colors.text.secondary} />
                    <View style={styles.fill}>
                        <Text variant="body">{entry.name}</Text>
                        {entry.state === 'unknown' && entry.detail ? <Text variant="body" style={styles.quiet}>{`${entry.detail} ${t('experiments.lookYourself')}`}</Text> : null}
                    </View>
                    {entry.state === 'unsure' || (entry.state === 'unknown' && !entry.detail) ? <Text variant="body" style={styles.quiet}>{t(entry.state === 'unsure' ? 'visitorVersions.notRuledOut' : 'experiments.notChecked')}</Text> : null}
                </View>
            ))}
            <Sources entries={props.evidence} items={props.items} />
        </View>
    );
}

function Verdict(props: Readonly<{ item: ExperimentTry; view: ExperimentView }>) {
    const { item, view } = props;
    const { theme } = useUnistyles();
    const from = readExperimentTryBase(view, item);
    const kept = item.outcome === 'kept';
    // Better in its try, and measuring it again gave no answer.
    const sure = kept && item.reason === undefined;
    const broke = item.outcome === 'broke';
    const broken = isExperimentTryBroken(item);
    // It was judged, and only didn't count: the sign of one that is over, not of one that has no answer.
    const judged = item.verdict !== undefined || item.outcome === 'tie' || item.outcome === 'worse' || item.outcome === 'left_out' || item.outcome === 'not_confirmed' && view.confirmed !== 'not_known';
    // One the person kept all the same still counts: it only says its two numbers.
    const fell = item.id === view.bestId ? null : readExperimentNotHeld(item);
    const outcome = broke || kept ? describeExperimentReason(item, view) : describeExperimentOutcome(item, view);
    const said = item.verdict ? item.verdict.said ?? null : kept ? from !== null && item.value !== null ? t(view.compared ? 'experiments.compareBestBody' : sure && isExperimentMeasuredTwice(view, item) ? 'experiments.keptTwice' : 'experiments.keptBody', { change: view.measure.formatChange(from, item.value) }) : null
        : broke ? from !== null && item.value !== null ? t('experiments.brokeBody', { change: view.measure.formatChange(from, item.value) }) : t('experiments.brokeBodyPlain')
        : item.outcome === 'worse' && !view.compared && item.reason === undefined && from !== null && item.value !== null ? view.measure.isTime && view.measure.lowerIsBetter && item.value > from
            ? t('experiments.slowerBody', { difference: view.measure.format(item.value - from) }) : t('experiments.keptBody', { change: view.measure.formatChange(from, item.value) })
        : fell ? t('experiments.notHeldBody', { first: view.measure.format(fell.first), again: view.measure.format(fell.again) }) : describeExperimentReason(item, view) === outcome ? null : describeExperimentReason(item, view);
    // Where the target changed on the way, a try says which one it was held against.
    const { target } = readExperimentTryMeasure(view.measure, item.order);
    const body = [said, view.measure.targetBefore && target !== null ? t('experiments.changes.judgedBy', { target: view.measure.formatTarget(target) }) : null].filter(Boolean).join(' ');
    return (
        <View style={styles.line}>
            <Icon name={sure ? 'check-circle' : broken ? 'warning-circle' : item.verdict?.few ? 'cloud-slash' : judged && !kept ? 'check-circle' : 'minus-circle'} size={ICON_SIZE.sm}
                color={sure ? theme.colors.state.success.foreground : broken ? theme.colors.state.danger.textForeground : item.verdict?.few ? theme.colors.text.tertiary : judged && !kept ? theme.colors.text.primary : theme.colors.text.secondary} />
            <View style={styles.fill}>
                <Text variant="heading">{outcome}</Text>
                {body ? <Text variant="body" style={styles.quiet}>{body}</Text> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: theme.space.s8, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s20, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    see: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    leading: { marginLeft: -theme.space.s16 },
    problem: { paddingHorizontal: theme.space.s20, paddingVertical: theme.space.s8 },
    footEnd: { justifyContent: 'flex-end' },
    body: { padding: theme.space.s20, gap: theme.space.s16 },
    section: { gap: theme.space.s8, marginTop: theme.space.s8 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    fill: { flex: 1, minWidth: 0 },
    quietFill: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    broken: { gap: theme.space.s8, padding: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.state.danger.background },
    brokenEntry: { gap: theme.space.s8 },
    sources: { minHeight: 18, marginBottom: -theme.space.s8 },
    held: { paddingHorizontal: theme.space.s12 },
    lesson: { flexDirection: 'row', gap: theme.space.s8, padding: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
}));
