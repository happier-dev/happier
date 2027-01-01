import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { capital, goesOnByItself, guardReadingWords, guardSideWords, guardTitle, guardWords, sameGuards, stepLooksOn, type FlagGuardChoice, type FlagGuards } from './flagGuards';
import { SentenceLine, SentenceMenu } from './SentenceMenu';
import { TEST_DAY_MS } from './testPlan';
import { useNarrowPage } from './useNarrowPage';

type Steps = NonNullable<DeploymentVersionView['steps']>;

/** "Goes on when I say so. If errors get worse, everybody gets the old one.", with both choices in the sentence. */
export const FlagGuardSentence = React.memo(function FlagGuardSentence({ version, choices, titles, old, onChange }: Readonly<{
    version: DeploymentVersionView;
    choices: readonly FlagGuardChoice[];
    titles: ReadonlyMap<string, string>;
    /** What people had before, as it stands in a sentence. */
    old: string;
    onChange: (next: Readonly<{ guards: FlagGuards; automatic: boolean }>) => void;
}>) {
    const automatic = goesOnByItself(version);
    const guards = stepLooksOn(version) ? version.steps?.guards ?? [] : [];
    const words = guardWords(guards, titles);
    const restore = version.steps?.restore;
    const then = restore?.kind === 'share' ? t('visitorVersions.guardThenShare', { count: restore.percent ?? 0 }) : t('visitorVersions.guardThenAll', { old });
    const when = (byItself: boolean) => t(byItself ? 'visitorVersions.whenDay' : 'visitorVersions.whenMe');
    return (
        <View testID="visitor-flag.sentence" style={styles.sentence}>
            <SentenceLine size="lead" text={(marks) => `${t('visitorVersions.goesOnWhen', { when: marks.when! })} ${guards.length > 0 ? t('visitorVersions.guardIf', { what: marks.what!, then }) : t('visitorVersions.guardNone', { what: marks.what! })}`} slots={{
                when: <SentenceMenu raised size="lead" testID="visitor-flag.when" label={t('visitorVersions.whenLabel')} value={when(automatic)} selectedId={automatic ? 'day' : 'me'}
                    items={[{ id: 'me', title: capital(when(false)) }, { id: 'day', title: capital(when(true)), subtitle: t('visitorVersions.whenDayHint') }]}
                    onSelect={(id) => { if ((id === 'day') !== automatic) onChange({ guards, automatic: id === 'day' }); }} />,
                what: <SentenceMenu raised size="lead" testID="visitor-flag.guard" label={t('visitorVersions.guardLabel')} value={words} selectedId={choices.find((choice) => sameGuards(choice.guards, guards))?.id ?? ''} search={choices.length > 9} searchPlaceholder={t('visitorVersions.searchEvents')}
                    items={choices.map(({ id, title, subtitle }) => ({ id, title, ...(subtitle ? { subtitle } : {}) }))}
                    onSelect={(id) => {
                        const next = choices.find((choice) => choice.id === id);
                        if (next && !sameGuards(next.guards, guards)) onChange({ guards: next.guards, automatic });
                    }} />,
            }} />
        </View>
    );
});

const WAITS = { no_reading: 'visitorVersions.guardNotSeen', uncertain: 'visitorVersions.guardTooFew', evidence_gap: 'visitorVersions.guardGap', evidence_unavailable: 'visitorVersions.guardAway' } as const;
/** The tick says that nothing got worse so far; that people are still too few stands in the sentence below. */
const JUDGED = { within: 'check-circle', worse: 'warning-circle', uncertain: 'check-circle' } as const satisfies Record<string, IconName>;

function Fact({ icon, title, words }: Readonly<{ icon: IconName; title: string; words: string }>) {
    const { theme } = useUnistyles();
    const color = icon === 'check-circle' ? theme.colors.state.success.foreground : icon === 'warning-circle' ? theme.colors.state.warning.foreground : theme.colors.text.secondary;
    return (
        <View style={styles.fact}>
            <View style={styles.icon}><Icon name={icon} size={16} color={color} /></View>
            <View style={styles.words}>
                <Text variant="body" emphasis="medium" style={styles.strong}>{title}</Text>
                <Text variant="meta" style={styles.quiet}>{words}</Text>
            </View>
        </View>
    );
}

/** What came of this step so far, only from the people who got their version in it, or why it went back. */
export const FlagGuardReport = React.memo(function FlagGuardReport({ version, nowMs, titles, onLookInto, onTryWithVisitors }: Readonly<{
    version: DeploymentVersionView;
    nowMs: number;
    titles: ReadonlyMap<string, string>;
    onLookInto?: () => void;
    onTryWithVisitors?: () => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useNarrowPage();
    const steps = version.steps;
    if (!steps) return null;
    if (steps.hold === 'restored') {
        const last = worseReading(steps);
        return last ? (
            <View testID="visitor-flag.happened" style={styles.root}>
                <Text variant="heading" emphasis="semiBold" style={styles.head} accessibilityRole="header">{t('visitorVersions.guardHappened')}</Text>
                <View style={styles.facts}>
                    <Fact icon="warning-circle" title={t('visitorVersions.guardNew')} words={guardSideWords(last.measure, last.challenger, titles)} />
                    <Fact icon="check-circle" title={t('visitorVersions.guardOldSide')} words={guardSideWords(last.measure, last.original, titles)} />
                </View>
                <Text variant="body" style={styles.quiet}>{t('visitorVersions.guardWhy')}</Text>
            </View>
        ) : null;
    }
    const { nextLookAtMs, lookedAtMs, hold } = steps;
    if (nextLookAtMs == null) return null;
    const days = Math.round(((lookedAtMs ?? nowMs) - (version.publishedAtMs ?? version.changedAtMs)) / TEST_DAY_MS);
    const waits = hold && hold in WAITS ? t(WAITS[hold as keyof typeof WAITS]) : null;
    const missing = hold === 'evidence_gap' || hold === 'evidence_unavailable';
    const stays = waits && steps.advance === 'automatic' && (missing || (steps.dueAtMs ?? nowMs) <= nowMs) ? t('visitorVersions.guardStays', { count: version.audience.share }) : null;
    return (
        <View testID="visitor-flag.guarded" style={styles.root}>
            <View>
                <Text variant="heading" emphasis="semiBold" style={styles.head} accessibilityRole="header">{days < 1 ? t('visitorVersions.guardSince', { when: formatMoment(version.publishedAtMs ?? version.changedAtMs, nowMs) }) : t('visitorVersions.guardDays', { count: days })}</Text>
                <Text variant="meta" style={styles.quiet}>{t('visitorVersions.guardOnly')}</Text>
            </View>
            {steps.guards?.length ? <View style={styles.facts}>
                {steps.guards.map(({ measure, last }) => {
                    const words = last && !missing ? guardReadingWords(last) : null;
                    return <Fact key={measure.id} icon={words && last ? JUDGED[last.judgment] : 'hourglass'} title={guardTitle(measure, titles)} words={words ? capital(words) : t('visitorVersions.guardNoNumber')} />;
                })}
            </View> : null}
            {waits ? <View style={missing ? [styles.missing, phone ? styles.missingPhone : null] : styles.waits}>
                {missing ? <View style={styles.missingWords}>
                    <View style={styles.dotLine}><View style={[styles.dot, { backgroundColor: theme.colors.state.warning.foreground }]} /></View>
                    <Text testID="visitor-flag.waits" variant="body" style={[styles.strong, styles.words]}>{[stays, waits].filter(Boolean).join(' ')}</Text>
                </View> : <Text testID="visitor-flag.waits" variant="body" style={styles.quiet}>{[stays, waits].filter(Boolean).join(' ')}</Text>}
                {hold === 'uncertain' && onTryWithVisitors ? <TextLinkButton testID="visitor-flag.guard.try" icon="flask" label={t('visitorVersions.tryWithVisitors')} onPress={onTryWithVisitors} /> : null}
                {hold === 'evidence_gap' && onLookInto ? <RoundButton testID="visitor-flag.guard.look" size="small" display="secondary" title={t('visitorVersions.guardLookInto')} onPress={onLookInto} /> : null}
            </View> : null}
            <Text testID="visitor-flag.looks" variant="meta" style={styles.quiet}>{lookedAtMs == null ? t('visitorVersions.guardFirstLook', { next: formatMoment(nextLookAtMs, nowMs) })
                : t('visitorVersions.guardLooks', { last: formatMoment(lookedAtMs, nowMs), next: formatMoment(nextLookAtMs, nowMs) })}</Text>
        </View>
    );
});

const worseReading = (steps: Steps) => steps.guards?.find(({ last }) => last?.judgment === 'worse')?.last ?? null;

/** It went back by itself: what got worse, what people have now, and the way to find out why. */
export const FlagGuardBand = React.memo(function FlagGuardBand({ version, nowMs, titles, old, onLookInto }: Readonly<{
    version: DeploymentVersionView;
    nowMs: number;
    titles: ReadonlyMap<string, string>;
    old: string;
    onLookInto?: () => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useNarrowPage();
    const steps = version.steps;
    if (steps?.hold !== 'restored') return null;
    const last = worseReading(steps), when = formatMoment(steps.lookedAtMs ?? version.changedAtMs, nowMs);
    const share = version.off ? 0 : version.audience.share;
    const reading = last && guardReadingWords(last);
    return (
        <View testID="visitor-flag.went-back" accessibilityLiveRegion="polite" style={[styles.band, phone ? styles.bandPhone : null]}>
            <View style={styles.bandWords}>
                <View style={styles.dotLine}><View style={[styles.dot, { backgroundColor: theme.colors.state.warning.foreground }]} /></View>
                <View style={styles.words}>
                    <Text variant="body" emphasis="semiBold" style={styles.strong}>{[last ? last.measure.direction === 'lower' ? t('visitorVersions.guardErrorsRose') : t('visitorVersions.guardGotWorse', { what: guardTitle(last.measure, titles) }) : null,
                        share > 0 ? t('visitorVersions.guardBackShare', { count: share, when }) : t('visitorVersions.guardBackAll', { old, when })].filter(Boolean).join(' ')}</Text>
                    {reading ? <Text variant="meta" style={styles.quiet}>{capital(reading)}</Text> : null}
                </View>
            </View>
            {onLookInto ? <RoundButton testID="visitor-flag.went-back.look" size={phone ? 'normal' : 'small'} title={t('visitorVersions.guardLookInto')} onPress={onLookInto} /> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    sentence: { flex: 1 },
    root: { gap: theme.space.s12 },
    head: { color: theme.colors.text.primary, fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    strong: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s32, rowGap: theme.space.s12 },
    fact: { flexDirection: 'row', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 280 },
    icon: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    waits: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s16, rowGap: theme.space.s6 },
    missing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    missingPhone: { flexDirection: 'column', alignItems: 'flex-start', gap: theme.space.s10 },
    missingWords: { flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', gap: theme.space.s10 },
    dotLine: { height: 20, justifyContent: 'center' },
    dot: { width: 6, height: 6, borderRadius: 3 },
    band: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    bandPhone: { flexDirection: 'column', alignItems: 'stretch' },
    bandWords: { flex: 1, minWidth: 0, flexDirection: 'row', gap: theme.space.s10 },
}));
