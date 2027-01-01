import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView, DeploymentVersionView } from './deploymentVersionViews';
import { hasNames } from './flagPlaces';
import { servedChoice } from './servedChange';
import { TestAudience } from './TestAudience';
import { rulesBesideTest, shareDuringTest } from './testAudienceShare';
import { weeksWords } from './TestLength';
import { TEST_DAY_MS, type TestDates, type TestPlan, type TestStartNumbers } from './testPlan';
import { VersionPicture } from './VersionPicture';
import { countWord, ruleWords, sentenceStart, takingPartWords } from './versionWords';

export const HALF = 50;

export type TriedFlag = Readonly<{
    original: DeploymentVersionChoiceView;
    changed: DeploymentVersionChoiceView;
    /** Of 100 who take part, those who get the new version. */
    share: number;
    /** Only people chosen by name have it: too few for an answer. */
    few: boolean;
}>;

/** What a flag brings into its test: the two versions it switches between, and how many get the new one now. */
export function triedFlag({ choices, serving, off, audience, production }: DeploymentVersionView): TriedFlag | null {
    const original = choices.find((choice) => choice.original), changed = servedChoice({ choices, serving });
    if (!original || !changed || original === changed) return null;
    const share = off ? 0 : audience.share;
    return { original, changed, share: share > 0 && share < 100 ? share : HALF, few: production && !off && share === 0 && hasNames(audience) };
}

/** Nobody gave the event words of its own. */
const isRaw = ({ title, event }: TestPlan['goal']) => title === event;

export function tryTitle(plan: TestPlan | null): string {
    return plan && !isRaw(plan.goal) ? t('visitorVersions.tryTitle', { goal: plan.goal.title }) : t('visitorVersions.tryTitlePlain');
}

const timeWords = (weeks: number) => weeks === 2 ? t('visitorVersions.twoWeeks') : weeksWords(weeks).replace(String(weeks), countWord(weeks));

/** From a flag: the two versions, who gets the new one while it runs, and when there is an answer. */
export const TryWithVisitors = React.memo(function TryWithVisitors({ version, tried, few, share, ruleId, continuedShareRuleId, participation, groupWords, others, plan, groups, dates, weeksWithHalf, disabled, onHalf }: Readonly<{
    version: DeploymentVersionView;
    tried: TriedFlag;
    few: boolean;
    share: number;
    ruleId: string | null;
    continuedShareRuleId: string | undefined;
    participation: number;
    groupWords: string | null;
    others: readonly DeploymentVersionView[];
    plan: TestPlan | null;
    /** The groups the app has named. */
    groups?: TestStartNumbers['groups'];
    dates: TestDates | null;
    /** How long it takes with half of them; null where that saves nothing. */
    weeksWithHalf: number | null;
    disabled: boolean;
    onHalf: () => void;
}>) {
    const { environmentName, production, serving } = version;
    const then = shareDuringTest(serving, ruleId, share, continuedShareRuleId, participation) ?? share;
    const anyway = rulesBesideTest(serving, ruleId, continuedShareRuleId);
    const weeks = dates ? Math.round((dates.newVisitorsUntilMs - dates.startsAtMs) / (7 * TEST_DAY_MS)) : null;
    // Another round keeps who took part in the last one.
    const takingPart = plan ? takingPartWords(plan, groups) : null;
    const sentence = few ? [t('visitorVersions.tryFew')] : !production ? [t('visitorVersions.tryTestOnly', { environment: environmentName })] : [
        t('visitorVersions.tryKeeps'),
        ...(anyway.length === 0 ? [] : [anyway.every((rule) => rule.kind === 'team') ? t('visitorVersions.tryUsToo') : t('visitorVersions.tryTheyToo', { who: anyway.map((rule) => ruleWords(rule, version)).join(', ') })]),
        ...(weeks !== null && plan ? [t('visitorVersions.tryAnswer', { time: timeWords(weeks), goal: isRaw(plan.goal) ? `“${plan.goal.title}”` : plan.goal.title })] : []),
    ];
    const side = (choice: DeploymentVersionChoiceView, fallback: string, who: string) => (
        <View key={choice.id} style={styles.side}>
            <VersionPicture version={choice} />
            <View style={styles.caption}>
                <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={1}>{choice.name || fallback}</Text>
                <Text variant="body" style={styles.quiet} numberOfLines={1}>{who}</Text>
            </View>
        </View>
    );
    const words = <Text testID="visitor-start.say" variant="body" style={styles.say}>{(few || !takingPart ? sentence : [takingPart, ...sentence]).join(' ')}</Text>;
    return (
        <View testID="visitor-start.try" style={styles.root}>
            <View style={styles.sides}>
                {side(tried.original, t('visitorVersions.today'), few ? sentenceStart(t('visitorVersions.everybodyElse')) : t('visitorVersions.ofHundred', { count: 100 - then }))}
                {side(tried.changed, t('visitorVersions.newOne'), few ? t('visitorVersions.byName') : t('visitorVersions.ofHundred', { count: then }))}
            </View>
            {few ? <>{words}<View style={styles.middle}><RoundButton testID="visitor-start.half" size="small" display="secondary" title={t('visitorVersions.tryLetIn', { count: HALF })} disabled={disabled} onPress={onHalf} /></View></> : null}
            <TestAudience version={version} ruleId={ruleId} continuedShareRuleId={continuedShareRuleId} newShare={few ? null : share} participation={participation} groupWords={groupWords} others={others} compared />
            {few ? null : <View style={styles.answer}>
                {words}
                {production && weeksWithHalf !== null ? <View><TextLinkButton testID="visitor-start.half" size="body" tone="strong" label={t('visitorVersions.tryHalf', { time: timeWords(weeksWithHalf) })} disabled={disabled} onPress={onHalf} /></View> : null}
            </View>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s20 },
    sides: { flexDirection: 'row', gap: theme.space.s14 },
    side: { flex: 1, minWidth: 0, gap: theme.space.s8 },
    caption: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    name: { flexGrow: 1, flexShrink: 1, color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    middle: { alignItems: 'center' },
    answer: { alignItems: 'center', gap: theme.space.s4 },
    say: { alignSelf: 'center', maxWidth: 460, textAlign: 'center', color: theme.colors.text.secondary },
}));
