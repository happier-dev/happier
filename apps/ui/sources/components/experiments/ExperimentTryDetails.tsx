import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { describeExperimentOutcome, describeExperimentReason } from './experimentCopy';
import { ExperimentReadingsPlot } from './ExperimentReadingsPlot';
import { EXPERIMENT_BEFORE_ID, isExperimentTryRefused, readExperimentBaseValue, type ExperimentMustStay, type ExperimentTry, type ExperimentView } from './experimentView';

export function describeExperimentTryHeader(view: ExperimentView, id: string): Readonly<{ title: string; subtitle: string }> {
    if (view.current?.id === id) return { title: view.current.name, subtitle: view.paused ? t('experiments.paused') : t(view.compared ? 'experiments.versionRunning' : 'experiments.tryRunning', { count: view.current.order }) };
    const item = view.tries.find((candidate) => candidate.id === id);
    return item ? { title: item.name, subtitle: t(view.compared ? 'experiments.versionOf' : 'experiments.tryOf', { number: item.order, count: view.tries.length + (view.current ? 1 : 0) }) }
        : { title: view.compared ? t('experiments.today') : t('experiments.before'), subtitle: t('experiments.beforeSubtitle') };
}

/** One try, opened: what was changed, whether it stays and why, what it taught, and every reading behind it. */
export const ExperimentTryDetails = React.memo(function ExperimentTryDetails(props: Readonly<{
    view: ExperimentView;
    openId: string;
    /** Asks for the same idea in another way, or never to come back to it. Both reach the next try. */
    onTryDifferently?: (id: string) => void;
    onDontTryAgain?: (id: string) => void;
    /** At the end: another version than the best one can be kept, too. */
    onKeepVersion?: (id: string) => void;
    /** One that broke something or didn't hold; what speaks against it stands beside the button. */
    onKeepAnyway?: (id: string) => void;
    /** Opens what this version changed in the code. */
    onSeeChange?: (id: string) => void;
}>) {
    const { view, openId } = props;
    const { theme } = useUnistyles();
    const current = view.current?.id === openId ? view.current : null;
    const item = view.tries.find((candidate) => candidate.id === openId) ?? null;
    const subject = current ?? item;
    const offers = item !== null && view.end === null && !view.compared && (props.onTryDifferently ?? props.onDontTryAgain) !== undefined;
    const refused = item !== null && isExperimentTryRefused(item);
    const anyway = item !== null && refused && view.end !== null && item.revision !== undefined && item.id !== view.bestId && props.onKeepAnyway !== undefined;
    // The best one is kept from the page itself, except after the chosen one didn't hold.
    const keepable = item !== null && !refused && view.end !== null && item.value !== null && props.onKeepVersion !== undefined
        && (item.improved === true || view.compared === true) && (item.id !== view.bestId || view.confirmed === 'did_not_hold');
    const broke = item?.mustStay?.find((entry) => entry.state === 'broke');
    const readings = subject?.readings ?? (openId === EXPERIMENT_BEFORE_ID && view.before.value !== null
        ? [{ label: 'before' as const, values: view.before.readings, value: view.before.value }] : []);
    return (
        <View style={styles.root}><ScrollView testID="experiment-try-details" style={styles.fill} contentContainerStyle={styles.body}>
            {subject?.change ? <Text variant="reading">{subject.change}</Text> : null}
            {subject === null && view.before.value !== null ? <Text variant="reading">{t('experiments.beforeBody', { value: view.measure.format(view.before.value) })}</Text> : null}
            {subject?.begunDifferently ? (
                <View style={styles.line}>
                    <Icon name="arrows-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <Text variant="body" style={styles.quietFill}>{t('experiments.begunDifferently')}</Text>
                </View>
            ) : null}
            {item ? <Verdict item={item} view={view} /> : null}
            {subject?.mustStay?.length ? <MustStay items={subject.mustStay} /> : null}
            {item?.lesson ? (
                <View style={styles.lesson}>
                    <Icon name="lightbulb" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <View style={styles.fill}>
                        <Text variant="body" style={styles.quiet}>{t('experiments.lesson')}</Text>
                        <Text variant="reading">{item.lesson}</Text>
                    </View>
                </View>
            ) : null}
            {readings.length > 0 ? (
                <View style={styles.section}>
                    <SectionLabel>{t('experiments.readings')}</SectionLabel>
                    <ExperimentReadingsPlot measure={view.measure} rows={readings} compared={view.compared} running={current !== null} />
                </View>
            ) : null}
            {item?.revision && props.onSeeChange ? (
                <View style={styles.section}>
                    <SectionLabel>{t('experiments.codeTitle')}</SectionLabel>
                    <View style={styles.see}><RoundButton testID="experiment-see-change" size="small" display="secondary" title={t('experiments.seeChange')} onPress={() => props.onSeeChange!(item.id)} /></View>
                </View>
            ) : null}
            {item?.cost || item?.duration ? (
                <Text variant="body" style={styles.quiet}>{[item.cost, item.duration].filter(Boolean).join(' · ')}</Text>
            ) : null}
        </ScrollView>
            {keepable ? (
                <View style={[styles.foot, styles.footEnd]}>
                    <RoundButton testID="experiment-keep-version" size="normal" display="secondary" title={t('experiments.keepThis')} onPress={() => props.onKeepVersion!(item.id)} />
                </View>
            ) : null}
            {anyway ? (
                <View style={styles.foot}>
                    <Text variant="body" style={styles.quietFill}>{item.outcome === 'not_confirmed' ? t('experiments.endDidNotHold') : broke ? t('experiments.brokeName', { name: broke.name }) : t('experiments.brokeBodyPlain')}</Text>
                    <RoundButton testID="experiment-keep-anyway" size="normal" display="secondary" title={t('experiments.keepAnyway')} onPress={() => props.onKeepAnyway!(item.id)} />
                </View>
            ) : null}
            {offers ? (
                <View style={styles.foot}>
                    {props.onDontTryAgain && item.outcome !== 'kept' ? <RoundButton testID="experiment-dont-try-again" size="normal" display="ghost" style={styles.leading} title={t('experiments.dontTryAgain')} onPress={() => props.onDontTryAgain!(item!.id)} /> : <View />}
                    {props.onTryDifferently ? <RoundButton testID="experiment-try-differently" size="normal" display="secondary" title={t('experiments.tryDifferently')} onPress={() => props.onTryDifferently!(item!.id)} /> : null}
                </View>
            ) : null}
        </View>
    );
});

function SectionLabel(props: Readonly<{ children: string }>) {
    return <Text variant="body" emphasis="medium" accessibilityRole="header" style={styles.quiet}>{props.children}</Text>;
}

/** What broke stands first and says how; what held follows in one quiet line each. */
function MustStay(props: Readonly<{ items: readonly ExperimentMustStay[] }>) {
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
                    {entry.state === 'unknown' && !entry.detail ? <Text variant="body" style={styles.quiet}>{t('experiments.notChecked')}</Text> : null}
                </View>
            ))}
        </View>
    );
}

function Verdict(props: Readonly<{ item: ExperimentTry; view: ExperimentView }>) {
    const { item, view } = props;
    const { theme } = useUnistyles();
    const from = readExperimentBaseValue(view, item.baseId);
    const kept = item.outcome === 'kept';
    // Better in its try, and measuring it again gave no answer.
    const sure = kept && item.reason === undefined;
    const broke = item.outcome === 'broke';
    const refused = isExperimentTryRefused(item);
    const outcome = broke || kept ? describeExperimentReason(item, view) : describeExperimentOutcome(item, view);
    const body = kept ? from !== null && item.value !== null ? t(view.compared ? 'experiments.compareBestBody' : sure && item.readings.some((entry) => entry.label === 'again') ? 'experiments.keptTwice' : 'experiments.keptBody', { change: view.measure.formatChange(from, item.value) }) : null
        : broke ? from !== null && item.value !== null ? t('experiments.brokeBody', { change: view.measure.formatChange(from, item.value) }) : t('experiments.brokeBodyPlain') : describeExperimentReason(item, view) === outcome ? null : describeExperimentReason(item, view);
    return (
        <View style={styles.line}>
            <Icon name={sure ? 'check-circle' : refused ? 'warning-circle' : 'minus-circle'} size={ICON_SIZE.sm}
                color={sure ? theme.colors.state.success.foreground : refused ? theme.colors.state.danger.textForeground : theme.colors.text.secondary} />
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
    see: { flexDirection: 'row' },
    leading: { marginLeft: -theme.space.s16 },
    footEnd: { justifyContent: 'flex-end' },
    body: { padding: theme.space.s20, gap: theme.space.s16 },
    section: { gap: theme.space.s8, marginTop: theme.space.s8 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    fill: { flex: 1, minWidth: 0 },
    quietFill: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    broken: { gap: theme.space.s8, padding: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.state.danger.background },
    brokenEntry: { gap: theme.space.s8 },
    held: { paddingHorizontal: theme.space.s12 },
    lesson: { flexDirection: 'row', gap: theme.space.s8, padding: theme.space.s12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
}));
