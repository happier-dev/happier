import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Svg, { Defs, Pattern, Rect } from 'react-native-svg';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentChangeView, DeploymentVersionActions, DeploymentVersionView } from './deploymentVersionViews';
import { evenShares, fewShares, ShareBoard } from './ShareBoard';
import { planTestAnew } from './testAnew';
import { testDayWords, testPaused } from './testNow';
import type { DeploymentTestReading } from './testReading';
import { privateTestDraft } from './testStartComparison';
import { useVersionEffect } from './useVersionEffect';
import { VersionEffectLine } from './VersionNotes';

type Props = Readonly<{
    change: Pick<DeploymentChangeView, 'title' | 'sentence'>;
    version: DeploymentVersionView;
    /** The newest reading; null while it isn't known who came in. */
    reading: DeploymentTestReading | null;
    actions: Pick<DeploymentVersionActions, 'start'>;
    onOpenApproval: (approvalId: string) => void;
}>;

/** Other shares for new visitors of a running test. What was counted so far stays apart, and the dates move. */
export function openChangeShares(props: Props): void {
    Modal.show({
        component: ChangeSharesSheet, props, closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'visitor-shares', title: t('visitorVersions.changeShares'), subtitle: t('visitorVersions.changeSharesBody') },
    });
}

function ChangeSharesSheet({ change, version, reading, actions, onOpenApproval, setChrome, onClose }: Props & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const { environmentId, environmentName, key, revision, test, serving } = version;
    const [nowMs] = React.useState(() => Date.now());
    const before = React.useMemo(() => new Map(test?.shares.map(({ versionId, percent }) => [versionId, percent])), [test]);
    const choices = React.useMemo(() => version.choices.filter((choice) => (before.get(choice.id) ?? 0) > 0), [before, version.choices]);
    const [shares, setShares] = React.useState<readonly number[]>(() => choices.map((choice) => before.get(choice.id)!));
    const same = choices.every((choice, index) => shares[index] === before.get(choice.id));
    const plan = React.useMemo(() => planTestAnew(version, reading?.comparison ?? null,
        choices.map((choice, index) => ({ versionId: choice.id, percent: shares[index]! })), nowMs), [choices, nowMs, reading, shares, version]);
    // Null while the reading isn't there: then nobody is promised to be the first.
    const people = reading ? reading.comparison.versions.reduce((sum, entry) => sum + entry.assigned, 0) : null;
    const fresh = people === 0 || plan.dates === null;
    const { busy, note, run } = useVersionEffect(environmentName);
    const save = async () => {
        const { ruleId, participation, groupIds, visitors } = serving.test ?? {};
        const result = await run('shares', () => actions.start({ environmentId, key, expectedRevision: revision,
            shares: choices.map((choice, index) => ({ versionId: choice.id, percent: shares[index]! })),
            newVisitorsUntilMs: plan.dates?.newVisitorsUntilMs ?? null, resultOnMs: plan.dates?.resultOnMs ?? null, ...(ruleId ? { ruleId } : {}),
            ...(participation === undefined ? {} : { participation }), ...(groupIds === undefined ? {} : { groupIds }),
            ...(visitors === undefined ? {} : { visitors }),
            ...(plan.counted ? { counted: { kind: 'hosted', plan: plan.counted, privateDraft: privateTestDraft(change, version, version.pageAddress) } } : {}) }));
        if (result?.status !== 'done') return;
        publishPresentationNotice({ key: 'visitorVersions.shares', severity: 'info', message: t(fresh ? 'visitorVersions.sharesSaved' : 'visitorVersions.changeSharesHint') });
        onClose();
    };
    const saveRef = React.useRef(save);
    saveRef.current = save;
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'shares', title: t('visitorVersions.changeShares'), subtitle: t('visitorVersions.changeSharesBody'),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'visitor-shares.cancel' }} note={null}>
                <RoundButton testID="visitor-shares.save" title={t(same || (fresh && !plan.tooLate) ? 'common.save' : 'visitorVersions.startAnew')} loading={busy !== null} disabled={same || plan.tooLate} onPress={() => void saveRef.current()} />
            </ModalCardFooterActions> });
    }, [busy, fresh, onClose, plan.tooLate, same, setChrome]);
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <View style={styles.board}>
                <ShareBoard choices={choices} shares={shares} indexOf={(choice) => version.choices.indexOf(choice)} onChange={setShares} disabled={busy !== null} />
                <View style={styles.presets}>
                    {([['even', 'visitorVersions.evenly', evenShares(choices.length)], ['few', 'visitorVersions.fewNew', fewShares(choices.map((choice) => choice.original))]] as const).map(([id, label, next]) => {
                        const on = next.every((share, index) => share === shares[index]);
                        return <RoundButton key={id} testID={`visitor-shares.${id}`} size="small" display="secondary" selected={on} title={t(label)} disabled={busy !== null}
                            leading={on ? <Icon name="check" size={13} /> : undefined} onPress={() => setShares(next)} />;
                    })}
                </View>
            </View>
            {plan.dates && test?.startedAtMs != null && test.newVisitorsUntilMs !== null && test.resultOnMs !== null ? (
                <View testID="visitor-shares.dates" style={styles.dates}>
                    <DatesBar startedAtMs={test.startedAtMs} nowMs={nowMs} before={{ untilMs: test.newVisitorsUntilMs, resultMs: test.resultOnMs }}
                        next={same ? null : { untilMs: plan.dates.newVisitorsUntilMs, resultMs: plan.dates.resultOnMs }} />
                    <View accessibilityLiveRegion="polite" style={styles.words}>
                        <Text variant="heading" emphasis="semiBold" style={styles.title}>{same ? datesNow(test.newVisitorsUntilMs, test.resultOnMs) : t(fresh ? 'visitorVersions.anewFresh' : 'visitorVersions.anewTitle')}</Text>
                        <Text variant="body" style={styles.text}>{same ? t('visitorVersions.sharesHint') : [
                            t('visitorVersions.anewDates', { end: testDayWords(plan.dates.newVisitorsUntilMs), result: testDayWords(plan.dates.resultOnMs), before: testDayWords(test.resultOnMs) }),
                            people === null ? t('visitorVersions.anewBody') : people > 0 ? t('visitorVersions.anewPeople', { people: formatWithCachedNumberFormatter(people) }) : null,
                            testPaused(test) ? t('visitorVersions.anewPauseEnds') : null,
                        ].filter(Boolean).join(' ')}</Text>
                        {test.endsAtMs === undefined ? null : <Text variant="body" style={styles.text}>{t('visitorVersions.wholeEnds', { end: testDayWords(test.endsAtMs) })}</Text>}
                    </View>
                </View>
            ) : plan.tooLate && test?.endsAtMs !== undefined ? (
                <Text testID="visitor-shares.tooLate" variant="body" style={styles.text}>{t('visitorVersions.noTimeAnew', { end: testDayWords(test.endsAtMs) })}</Text>
            ) : null}
            <VersionEffectLine note={note} onOpenApproval={(approvalId) => { onClose(); onOpenApproval(approvalId); }} />
        </View>
    );
}

function datesNow(untilMs: number, resultMs: number): string {
    const last = testDayWords(untilMs), result = testDayWords(resultMs);
    return last === result ? t('visitorVersions.untilWithResult', { last }) : t('visitorVersions.runningUntil', { last, result });
}

type Ends = Readonly<{ untilMs: number; resultMs: number }>;

/** The days so far, today, and how far the test reaches: striped once they no longer count. */
const DatesBar = React.memo(function DatesBar({ startedAtMs, nowMs, before, next }: Readonly<{ startedAtMs: number; nowMs: number; before: Ends; next: Ends | null }>) {
    const { theme } = useUnistyles();
    const stripes = React.useId();
    const moves = useReducedMotionPreference() ? null : MOVES;
    const all = Math.max(before.resultMs, next?.resultMs ?? 0) - startedAtMs;
    const at = (whenMs: number) => `${Math.min(100, Math.max(0, (whenMs - startedAtMs) / all * 100))}%` as const;
    const ink = theme.colors.text.primary;
    return (
        <View aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.bar}>
            {next ? null : <View style={[styles.track, styles.ahead, { width: at(before.untilMs) }]} />}
            <View style={[styles.track, { width: at(nowMs) }]}>
                <Svg width="100%" height={8}>
                    <Defs><Pattern id={stripes} width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><Rect width={1.5} height={5} fill={theme.colors.text.tertiary} /></Pattern></Defs>
                    <Rect width="100%" height={8} fill={next ? `url(#${stripes})` : ink} />
                </Svg>
            </View>
            {next ? <View style={[styles.track, styles.coming, moves, { left: at(nowMs), right: `${100 - Number.parseFloat(at(next.untilMs))}%` }]} /> : null}
            <View style={[styles.today, { left: at(nowMs) }]} />
            <View style={[styles.result, moves, { left: at((next ?? before).resultMs) }]} />
        </View>
    );
});

const MOVES = Platform.OS === 'web' ? { transitionProperty: 'left, right', transitionDuration: `${motionTokens.durationMs.base}ms`, transitionTimingFunction: motionTokens.easingCss.standard } as object : null;

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
    board: { gap: theme.space.s10 },
    presets: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    /** As high with two lines as with one, so the window stays where it is while a border is pulled. */
    dates: { minHeight: 118, gap: theme.space.s10, paddingVertical: theme.space.s16, paddingHorizontal: theme.space.s16, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    words: { gap: theme.space.s2 },
    title: { color: theme.colors.text.primary },
    text: { color: theme.colors.text.secondary },
    bar: { height: 22 },
    track: { position: 'absolute', left: 0, top: 7, height: 8, borderRadius: 4, overflow: 'hidden' },
    ahead: { backgroundColor: theme.colors.border.default },
    coming: { backgroundColor: theme.colors.text.primary },
    today: { position: 'absolute', top: 1, width: 2, height: 20, marginLeft: -1, backgroundColor: theme.colors.text.primary },
    result: { position: 'absolute', top: 5, width: 12, height: 12, marginLeft: -12, borderRadius: 6, borderWidth: 2.5, borderColor: theme.colors.text.primary, backgroundColor: theme.colors.surface.inset },
}));
