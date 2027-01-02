import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { hasChosen } from './flagPlaces';
import { ShareBar } from './ShareBar';
import { rulesBesideTest, shareDuringTest } from './testAudienceShare';
import { useNarrowPage } from './useNarrowPage';
import { audienceWords, ruleWords, sentenceStart } from './versionWords';

const NAME_NARROW_PX = 96;

/** For a flag that becomes a test: who sees the new one now, who will, and that the other Environments stay. */
export const TestAudience = React.memo(function TestAudience({ version, ruleId, continuedShareRuleId, newShare, participation, groupWords, others, compared = false }: Readonly<{
    version: DeploymentVersionView;
    /** The rule the test runs on. */
    ruleId: string | null;
    continuedShareRuleId: string | undefined;
    /** Of 100 people it runs on, those who get a new version. */
    /** Null while nobody takes part beside those who have it now. */
    newShare: number | null;
    participation: number;
    /** The groups the test is for, by name. How many of all visitors they are, nobody knows here. */
    groupWords: string | null;
    others: readonly DeploymentVersionView[];
    /** Says how many more or fewer get it than now. */
    compared?: boolean;
}>) {
    const narrow = useNarrowPage();
    const { off, audience } = version;
    const now = off ? 0 : audience.share;
    const chosen = !off && hasChosen(audience);
    // An edited page replaces what they have, and then they are visitors like everybody else.
    const chosenKeep = chosen && rulesBesideTest(version.serving, ruleId, continuedShareRuleId).some((rule) => rule.within || (rule.kind !== 'share' && rule.kind !== 'everyone'));
    /** Who isn't part of the test: with the version off they have the original, otherwise the chosen keep theirs. */
    const beside = off ? t('visitorVersions.startOffRest') : chosenKeep ? t('visitorVersions.chosenKeep') : undefined;
    const then = newShare === null ? now : shareDuringTest(version.serving, ruleId, newShare, continuedShareRuleId, participation);
    const more = (then ?? now) - now;
    const difference = t(more > 0 ? 'visitorVersions.moreThanNow' : more < 0 ? 'visitorVersions.fewerThanNow' : 'visitorVersions.sameAsNow', { count: Math.abs(more) });
    const changes = compared && more !== 0 ? difference : null;
    const tested = version.serving.rules.find((rule) => rule.id === ruleId);
    const row = (id: string, name: string, share: number | 'chosen' | null, words: string, beside?: string) => (
        <View key={id} style={[styles.row, id === 'now' ? null : styles.divided]}>
            <Text variant="body" style={[styles.name, narrow ? styles.nameNarrow : null, styles.quiet]} numberOfLines={1}>{name}</Text>
            {share === null ? null : <ShareBar share={share} />}
            <Text variant="body" style={styles.words}>{words}</Text>
            {beside ? <Text variant="body" emphasis={beside === changes ? 'semiBold' : undefined} style={[beside === changes ? styles.changes : styles.quiet, narrow ? styles.under : null]}>{beside}</Text> : null}
        </View>
    );
    return (
        <View testID="visitor-start.audience" style={styles.root}>
            {row('now', t('visitorVersions.audienceNow'), off && narrow ? null : chosen && now === 0 ? 'chosen' : now, off ? t('visitorVersions.startOffNow') : audienceWords(version))}
            {newShare === null ? row('then', t('visitorVersions.audienceThen'), 'chosen', audienceWords(version), t('visitorVersions.sameAsNow'))
                : groupWords ? row('then', t('visitorVersions.audienceThen'), 'chosen', `${sentenceStart(groupWords)}: ${t('visitorVersions.ofHundred', { count: then ?? newShare })}`, beside)
                : then !== null || !tested ? row('then', t('visitorVersions.audienceThen'), then ?? newShare, t('visitorVersions.ofHundred', { count: then ?? newShare }), compared ? difference : off ? participation < 100 ? t('visitorVersions.startOffRest') : undefined : chosenKeep ? t('visitorVersions.chosenKeep') : undefined)
                : row('then', t('visitorVersions.audienceThen'), 'chosen', `${sentenceStart(ruleWords(tested, version))}: ${t('visitorVersions.ofHundred', { count: newShare })}`, beside)}
            {others.map((other) => row(other.environmentId, other.environmentName, null, t('visitorVersions.staysAsIs')))}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s4 },
    row: { minHeight: 32, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s14, paddingVertical: theme.space.s6 },
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    name: { width: 134 },
    nameNarrow: { width: NAME_NARROW_PX },
    words: { flexGrow: 1, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    /** Below the bar it belongs to. */
    under: { width: '100%', paddingLeft: NAME_NARROW_PX + theme.space.s14 },
    quiet: { color: theme.colors.text.secondary },
    changes: { color: theme.colors.text.primary },
}));
