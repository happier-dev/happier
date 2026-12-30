import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { VersionBadge } from './VersionBadge';
import { VersionPicture } from './VersionPicture';
import { versionName } from './versionWords';

export type VersionReason = 'off' | 'team' | 'person' | 'group' | 'share' | 'everyone' | 'test' | 'noRule';
export type VersionExplanation = Readonly<{ versionId: string; reason: VersionReason; groupName: string | null; ranAtMs: number }>;
/** Whom the question is about. */
export type VersionVisitor = Readonly<{ personId: string | null; path: string }>;

function reasonWords({ reason, groupName }: VersionExplanation, version: DeploymentVersionView): string {
    switch (reason) {
        case 'off': return t('visitorVersions.whyOff');
        case 'team': return t('visitorVersions.whyTeam');
        case 'person': return t('visitorVersions.whyPerson');
        case 'group': return t('visitorVersions.whyGroup', { group: groupName ?? '' });
        case 'share': return t('visitorVersions.whyShare', { count: version.audience.share });
        case 'everyone': return t('visitorVersions.whyEverybody');
        case 'test': return t('visitorVersions.whyTest');
        case 'noRule': return t('visitorVersions.whyNoRule');
    }
}

/** Asks for one visitor and shows the version this one gets, with the rule that decided. */
export const FlagWhy = React.memo(function FlagWhy({ version, visitor, onVisitorChange, answer, status, nowMs, onRetry }: Readonly<{
    version: DeploymentVersionView;
    visitor: VersionVisitor;
    onVisitorChange: (visitor: VersionVisitor) => void;
    answer: VersionExplanation | null;
    status: 'loading' | 'ready' | 'unavailable';
    nowMs: number;
    onRetry: () => void;
}>) {
    const known = visitor.personId !== null;
    const index = answer ? version.choices.findIndex((choice) => choice.id === answer.versionId) : -1;
    const choice = version.choices[index];
    return (
        <View style={styles.root}>
            <SegmentedTabBar<'known' | 'anybody'> testIDPrefix="visitor-why.who" activeTabId={known ? 'known' : 'anybody'} accessibilityLabel={t('visitorVersions.lineWho')}
                tabs={[{ id: 'anybody', label: t('visitorVersions.whyAnybody') }, { id: 'known', label: t('visitorVersions.whySomebody') }]}
                onSelectTab={(id) => onVisitorChange({ ...visitor, personId: id === 'known' ? '' : null })} />
            {known ? <FieldTextInput testID="visitor-why.person" value={visitor.personId!} autoCapitalize="none" autoFocus
                placeholder={t('visitorVersions.whyPersonId')} accessibilityLabel={t('visitorVersions.whyPersonId')} onChangeText={(personId) => onVisitorChange({ ...visitor, personId })} /> : null}
            <FieldTextInput testID="visitor-why.path" value={visitor.path} autoCapitalize="none" placeholder="/" accessibilityLabel={t('visitorVersions.whyPage')} onChangeText={(path) => onVisitorChange({ ...visitor, path })} />
            {status === 'unavailable' ? <SurfaceStateCard kind="unavailable" size="line" title={t('visitorVersions.unavailable')} action={{ label: t('common.retry'), onPress: onRetry }} /> : null}
            {choice && answer ? (
                <View testID="visitor-why.answer" accessibilityLiveRegion="polite" style={[styles.answer, status === 'loading' ? styles.old : null]}>
                    <VersionPicture version={choice} heightPx={choice.picture ? 132 : 76} />
                    <View style={styles.name}><VersionBadge original={choice.original} index={index} /><Text variant="label" emphasis="semiBold" style={styles.title}>{versionName(choice)}</Text></View>
                    <Text variant="reading" style={styles.title}>{reasonWords(answer, version)}</Text>
                    <Text variant="meta" style={styles.quiet}>{t('visitorVersions.whyRan', { when: formatMoment(answer.ranAtMs, nowMs) })}</Text>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s14 },
    answer: { gap: theme.space.s8, padding: theme.space.s16, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    old: { opacity: 0.6 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
