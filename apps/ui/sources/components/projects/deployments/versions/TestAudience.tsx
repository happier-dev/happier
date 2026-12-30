import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { hasChosen } from './flagPlaces';
import { ShareBar } from './ShareBar';
import { shareDuringTest } from './testAudienceShare';
import { audienceWords, ruleWords } from './versionWords';

/** For a flag that becomes a test: who sees the new one now, who will, and that the other Environments stay. */
export const TestAudience = React.memo(function TestAudience({ version, ruleId, newShare, others }: Readonly<{
    version: DeploymentVersionView;
    /** The rule the test runs on. */
    ruleId: string | null;
    /** Of 100 people it runs on, those who get a new version. */
    newShare: number;
    others: readonly DeploymentVersionView[];
}>) {
    const { off, audience } = version;
    const now = off ? 0 : audience.share;
    const chosen = !off && hasChosen(audience);
    const then = shareDuringTest(version.serving, ruleId, newShare);
    const tested = version.serving.rules.find((rule) => rule.id === ruleId);
    const row = (id: string, name: string, share: number | 'chosen' | null, words: string, beside?: string) => (
        <View key={id} style={[styles.row, id === 'now' ? null : styles.divided]}>
            <Text variant="body" style={[styles.name, styles.quiet]} numberOfLines={1}>{name}</Text>
            {share === null ? null : <ShareBar share={share} />}
            <Text variant="body" style={styles.words}>{words}</Text>
            {beside ? <Text variant="body" style={styles.quiet}>{beside}</Text> : null}
        </View>
    );
    return (
        <View testID="visitor-start.audience" style={styles.root}>
            {row('now', t('visitorVersions.audienceNow'), chosen && now === 0 ? 'chosen' : now, off ? t('visitorVersions.startOffNow') : audienceWords(version))}
            {then !== null || !tested ? row('then', t('visitorVersions.audienceThen'), then ?? newShare, t('visitorVersions.ofHundred', { count: then ?? newShare }), off ? t('visitorVersions.startOffRest') : chosen ? t('visitorVersions.chosenKeep') : undefined)
                : row('then', t('visitorVersions.audienceThen'), 'chosen', `${ruleWords(tested, version)}: ${t('visitorVersions.ofHundred', { count: newShare })}`, off ? t('visitorVersions.startOffRest') : undefined)}
            {others.map((other) => row(other.environmentId, other.environmentName, null, t('visitorVersions.staysAsIs')))}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset, paddingHorizontal: theme.space.s16 },
    row: { minHeight: 40, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s14, paddingVertical: theme.space.s8 },
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    name: { width: 110 },
    words: { flexGrow: 1, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary },
}));
