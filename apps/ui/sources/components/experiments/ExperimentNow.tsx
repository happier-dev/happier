import * as React from 'react';
import { View } from 'react-native';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Link, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import { formatAgentNameListParts } from '@/components/capabilities/identity/agentNameList';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { capitalizeExperimentWords, describeExperimentConfirmation, describeExperimentEnd, describeExperimentPause, describeExperimentSideBySide, describeExperimentStage } from './experimentCopy';
import { ExperimentNowLine } from './ExperimentNowLine';
import { ExperimentQuestion } from './ExperimentQuestion';
import type { ExperimentVisitorAnswering } from './ExperimentVisitorQuestion';
import { ExperimentGoBackControl, ExperimentVisitorsNow } from './ExperimentVisitorsNow';
import type { ExperimentGoBack } from './experimentVisitorView';
import { hasUnkeptBetterVersion, isExperimentStartUnmeasured, type ExperimentCurrentTry, type ExperimentView } from './experimentView';
import type { ExperimentAnswering } from './useExperimentAnswer';

/** Opens the chat in which a version is made; nothing where this person can't open it. */
export type ExperimentOpenChat = (builder: NonNullable<ExperimentCurrentTry['builder']>) => (() => void) | undefined;

/** What happens now: the running try, the question after one, the pause, or why it ended. */
export function ExperimentNow(props: Readonly<{ view: ExperimentView; beside?: boolean; dock?: boolean; question?: ExperimentAnswering; visitorQuestion?: ExperimentVisitorAnswering; goBack?: ExperimentGoBack; onTryAgain?: () => void; openChat?: ExperimentOpenChat;
    /** What the Run waits for the person to approve, with the way there. */
    approval?: React.ReactNode }>) {
    const { view } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const { end, visitors } = view;
    // For whoever may bring the visitors back; the chat's card offers neither.
    const site = props.onTryAgain && visitors?.site;
    if (end === null && view.hold !== undefined) return <ExperimentNowLine testID="experiment-hold" icon={<Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} title={view.hold} beside={props.beside} />;
    // Its step is only on its way once the person said yes.
    if (end === null && props.approval) return <HappierBodyEdgeContext.Provider value={true}><View style={styles.approval}>{props.approval}</View></HappierBodyEdgeContext.Provider>;
    if (visitors) {
        const best = view.tries.find((item) => item.id === view.bestId);
        const online = visitors.now ? <ExperimentVisitorsNow now={visitors.now} stopped={end === 'stopped'} goBack={props.goBack} best={best && best.value !== null ? view.measure.format(best.value) : undefined} beside={props.beside} dock={props.dock} answering={props.visitorQuestion} onTryAgain={props.onTryAgain} onLook={site && (() => router.push(buildDeploymentEnvironmentHref(site)))} /> : null;
        if (end === 'failed') {
            const build = visitors.failedBuild;
            const kept = visitors.now?.kind === 'kept' && visitors.now.state === 'confirmed';
            const still = build?.online && !kept ? describeStill(build.online.name) : undefined;
            return (
                <ExperimentNowLine icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />}
                    title={describeExperimentEnd(end, view.measure)} line={[view.endReason, still].filter(Boolean).join(' ') || undefined}>
                    {build ? <View style={styles.link}>
                        <Link href={buildDeploymentEnvironmentHref({ ...build, tab: 'history' })}>
                            <Text variant="body" style={{ color: theme.colors.text.link }}>{t('deploymentRecovery.action.native_build_failed')}</Text>
                        </Link>
                    </View> : null}
                    {online ? <View style={styles.online}>{online}</View> : null}
                </ExperimentNowLine>
            );
        }
        if (end === 'stopped' && (!online || visitors.now?.kind === 'kept')) {
            const kept = visitors.now?.kind === 'kept' && visitors.now.state === 'confirmed' && (!props.goBack || props.goBack.state === 'offered') ? visitors.now : undefined;
            return <ExperimentNowLine icon={<Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />}
                title={describeExperimentEnd(end, view.measure)}
                line={kept ? [describeStill(kept.name), kept.line].filter(Boolean).join(' ') : undefined}>
                {kept ? props.goBack ? <ExperimentGoBackControl goBack={props.goBack} /> : null : online ? <View style={styles.online}>{online}</View> : null}
            </ExperimentNowLine>;
        }
        if (online || end === null) return online;
    }
    if (end !== null) {
        if (view.before.problem !== undefined) {
            return <ExperimentNowLine icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />} title={view.before.problem} line={t('experiments.endStays')} />;
        }
        const best = view.tries.find((item) => item.id === view.bestId);
        const fell = view.confirmed === 'did_not_hold' ? view.tries.find((item) => item.outcome === 'not_confirmed') : undefined;
        if (fell) {
            const broke = fell.mustStay?.find((entry) => entry.state === 'broke');
            const first = fell.readings.find((entry) => entry.label === 'with');
            const again = fell.readings.find((entry) => entry.label === 'again');
            return (
                <ExperimentNowLine icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />} title={t('experiments.fellTitle')}
                    line={[broke ? `${t('experiments.brokeName', { name: broke.name })}.` : first && again ? t('experiments.fellLine', { name: fell.name, value: view.measure.format(again.value), first: view.measure.format(first.value) }) : describeExperimentConfirmation('did_not_hold', view.confirmedByOwnCheck === true),
                        // The person chose it: it stays, whatever measuring it again said.
                        best === fell ? t('experiments.chosenTally', { name: fell.name }) : best && best.value !== null ? t('experiments.fellBest', { name: best.name, value: view.measure.format(best.value) }) : t('experiments.endStays')].filter(Boolean).join(' ')} />
            );
        }
        const endMark = (sign: 'good' | 'over' | 'stopped' | 'open') => sign === 'stopped' ? <Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
            : <Icon name={sign === 'open' ? 'minus-circle' : 'check-circle'} size={ICON_SIZE.sm} color={sign === 'good' ? theme.colors.state.success.foreground : sign === 'over' ? theme.colors.text.primary : theme.colors.text.secondary} />;
        const again = view.confirmed === null ? null : describeExperimentConfirmation(view.confirmed, view.confirmedByOwnCheck === true);
        if (view.compared && end !== 'stopped' && end !== 'failed') {
            return <ExperimentNowLine icon={endMark(best ? view.confirmed !== 'not_known' ? 'good' : 'open' : hasUnkeptBetterVersion(view) ? 'open' : 'over')}
                title={best ? view.chosen ? t('experiments.chosenTally', { name: best.name }) : t('experiments.compareEnd', { name: best.name }) : t(hasUnkeptBetterVersion(view) ? 'experiments.compareEndNotKept' : 'experiments.compareEndNone')} line={best ? again ?? undefined : t('experiments.endStays')} />;
        }
        const sure = end === 'reached' && view.confirmed !== 'not_known';
        return (
            // What ended it at a limit is over; what failed, or has no answer, isn't settled.
            <ExperimentNowLine icon={endMark(sure ? 'good' : end === 'stopped' ? 'stopped' : end === 'failed' || end === 'reached' ? 'open' : 'over')}
                title={sure && view.measure.target !== null ? capitalizeExperimentWords(view.measure.formatTarget(view.measure.target)) : view.endReason !== undefined && isExperimentStartUnmeasured(view) ? t('experiments.moved.unmeasured') : describeExperimentEnd(end, view.measure)}
                line={best && best.value !== null ? view.confirmed === 'held' && view.confirmedByOwnCheck !== true ? t('experiments.endHeldTwice', { value: view.measure.format(best.value), name: best.name }) : [...(view.endReason === undefined ? [] : [view.endReason]), t('experiments.endBest', { value: view.measure.format(best.value), name: best.name }), ...(again === null ? [] : [again])].join(' ') : view.endReason ?? t('experiments.endStays')} />
        );
    }
    const asked = view.tries.find((item) => item.id === view.asksAfterId);
    if (asked) return <ExperimentQuestion answering={null} problem={null} {...props.question} view={view} item={asked} />;
    const together = describeExperimentSideBySide(view);
    const current = view.current ?? readConfirming(view) ?? (view.lastTry || view.collectsIdeas ? null : readNext(view));
    const pause = describeExperimentPause(view);
    const still = view.resuming ? null : pause ? 'pause' : current?.stage === 'queued' ? 'clock' : current?.stage === 'needs_you' ? 'warning-circle' : null;
    const mark = still ? <Icon name={still} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    if (!current && together) return <ExperimentNowLine icon={mark} title={pause ?? together.title} line={pause ? undefined : together.line} />;
    if (!current) return <ExperimentNowLine icon={mark} title={pause ?? t('experiments.headlineMeasuring')} />;
    // How often it is measured stands there from the start, also while it is made or stands still; only the try after this one has no count yet.
    const counted = !view.waitsFor && (view.current !== null || current.stage !== 'queued');
    return (
        <ExperimentNowLine icon={mark} title={view.waitsFor ? <ExperimentVersionNames versions={view.waitsFor} openChat={props.openChat} /> : together?.title ?? current.name} line={pause ?? (view.lastTry && view.current ? `${view.waitsFor && together ? together.line : describeExperimentStage(current)} · ${t('experiments.lastTry')}` : together?.line ?? describeExperimentStage(current))} beside={props.beside}>
            {counted ? (
                <View testID="experiment-readings" style={[styles.pips, props.beside ? styles.pipsBeside : null]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    {Array.from({ length: current.readingsTotal }, (_, index) => <View key={index} style={[styles.pip, index < current.readingsDone ? styles.pipDone : null]} />)}
                </View>
            ) : null}
        </ExperimentNowLine>
    );
}

/** "A and B", each name leading to the chat in which that version is made. */
function ExperimentVersionNames(props: Readonly<{ versions: readonly ExperimentCurrentTry[]; openChat?: ExperimentOpenChat }>) {
    return formatAgentNameListParts(props.versions.map(({ name }) => name)).map((part, index) => {
        if (part.kind === 'literal') return <React.Fragment key={index}>{part.text}</React.Fragment>;
        const { id, name, builder } = props.versions[part.index]!;
        const open = builder && props.openChat?.(builder);
        return open ? <TextLinkButton key={id} testID={`experiment-chat-${id}`} presentation="prose" size="label" emphasis="semiBold" tone="strong" label={name} onPress={open} />
            : <React.Fragment key={id}>{name}</React.Fragment>;
    });
}

/** What visitors get although it ended early: the version that was kept, or today’s. */
function describeStill(name: string | undefined) {
    return name === undefined ? t('experimentVisitors.now.stillToday') : t('experimentVisitors.now.still', { name });
}

/** Between the last try and the end, the best one is measured again; versions side by side go there at once. */
function readConfirming(view: ExperimentView) {
    const best = view.tries.find((item) => item.id === view.bestId);
    if (!best || (view.confirmed === null && !view.compared && view.triesOver !== true)) return null;
    const count = (label: 'with' | 'again') => best.readings.find((entry) => entry.label === label)?.values.length ?? 0;
    return { name: best.name, order: best.order, stage: view.chosen ? 'measuring' as const : 'measuring_again' as const, readingsDone: count('again'), readingsTotal: Math.max(count('with'), count('again'), 1) };
}

/** One try is settled and the next one isn't there yet. */
function readNext(view: ExperimentView) {
    const last = view.tries.at(-1);
    return last && !view.compared ? { name: t('experiments.tryNumber', { count: last.order + 1 }), order: last.order + 1, stage: 'queued' as const, readingsDone: 0, readingsTotal: 1 } : null;
}

const styles = StyleSheet.create((theme) => ({
    online: { marginTop: theme.space.s12 },
    link: { alignSelf: 'flex-start', marginTop: theme.space.s4 },
    approval: { width: '100%' },
    pips: { flexDirection: 'row', gap: theme.space.s4, marginTop: theme.space.s8 },
    pipsBeside: { width: 120, marginTop: 0, alignSelf: 'center' },
    pip: { flex: 1, height: 4, borderRadius: 2, backgroundColor: theme.colors.border.default },
    pipDone: { backgroundColor: theme.colors.text.primary },
}));
