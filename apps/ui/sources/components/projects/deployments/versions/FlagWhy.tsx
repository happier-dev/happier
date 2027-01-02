import { deploymentVersionVisitorSelectionEntryV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { joinList } from '@/utils/text/joinList';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { VersionBadge } from './VersionBadge';
import { VersionPicture } from './VersionPicture';
import { hasPicturePlace } from './versionPictureBinding';
import { ruleWords, testTakingPartWords, versionName, versionTestRuns, visitorsWords } from './versionWords';

export type VersionReason = 'off' | 'team' | 'person' | 'group' | 'visitors' | 'share' | 'everyone' | 'test' | 'noRule';
export type VersionExplanation = Readonly<{ versionId: string; reason: VersionReason; groupName: string | null; ruleId?: string; ranAtMs: number }>;
/** Whom the question is about. */
export type VersionVisitor = Readonly<{ personId: string | null; groupIds: readonly string[]; path: string }>;
type AppGroup = Readonly<{ id: string; name: string }>;

function reasonWords({ reason, groupName, ruleId }: VersionExplanation, version: DeploymentVersionView): string {
    const rule = ruleId === undefined ? undefined : version.serving.rules.find(candidate => candidate.id === ruleId);
    if (rule?.within && reason !== 'off' && reason !== 'test') return t('visitorVersions.whyVisitors', { who: ruleWords(rule, version) });
    switch (reason) {
        case 'off':
            // The running test still decides for those who take part in it.
            if (versionTestRuns(version) && version.serving.rules.some((rule) => rule.off && rule.id === version.serving.test?.ruleId)) {
                return [t('visitorVersions.whyOffOutsideTest'), testTakingPartWords(version)].filter(Boolean).join(' ');
            }
            return version.off || version.offFor ? t('visitorVersions.whyOff') : t('visitorVersions.whyNoRule');
        case 'team': return t('visitorVersions.whyTeam');
        case 'person': return t('visitorVersions.whyPerson');
        case 'visitors': {
            const who = version.serving.rules.flatMap((rule) => rule.kind === 'visitors' && deploymentVersionVisitorSelectionEntryV1(rule.visitors)[1] === groupName ? [visitorsWords(rule.visitors)] : []);
            return who.length > 0 ? t('visitorVersions.whyVisitors', { who: joinList(who) }) : t('visitorVersions.whyNoRule');
        }
        case 'group': return t('visitorVersions.whyGroup', { group: groupName ?? '' });
        case 'share': return t('visitorVersions.whyShare', { count: version.audience.share });
        case 'everyone': return t('visitorVersions.whyEverybody');
        case 'test': return t('visitorVersions.whyTest');
        case 'noRule': return t('visitorVersions.whyNoRule');
    }
}

/** Asks for one visitor and shows the version this one gets, with the rule that decided. */
export const FlagWhy = React.memo(function FlagWhy({ version, groups, visitor, onVisitorChange, answer, status, nowMs, onRetry }: Readonly<{
    version: DeploymentVersionView;
    /** The groups the app has named so far; only the app knows who belongs to them. */
    groups: readonly AppGroup[];
    visitor: VersionVisitor;
    onVisitorChange: (visitor: VersionVisitor) => void;
    answer: VersionExplanation | null;
    status: 'loading' | 'ready' | 'unavailable';
    nowMs: number;
    onRetry: () => void;
}>) {
    const known = visitor.personId !== null;
    // Nobody is named yet, so there is nobody to answer for.
    const asked = !known || visitor.personId !== '' || visitor.groupIds.length > 0;
    const index = answer && asked ? version.choices.findIndex((choice) => choice.id === answer.versionId) : -1;
    const choice = version.choices[index];
    return (
        <View style={styles.root}>
            <SegmentedTabBar<'known' | 'anybody'> testIDPrefix="visitor-why.who" activeTabId={known ? 'known' : 'anybody'} accessibilityLabel={t('visitorVersions.lineWho')}
                tabs={[{ id: 'anybody', label: t('visitorVersions.whyAnybody') }, { id: 'known', label: t('visitorVersions.whySomebody') }]}
                onSelectTab={(id) => onVisitorChange({ ...visitor, personId: id === 'known' ? '' : null, groupIds: [] })} />
            {known ? <View style={styles.field}><Text variant="label" style={styles.quiet}>{t('visitorVersions.whyPersonId')}</Text><FieldTextInput testID="visitor-why.person" value={visitor.personId!} autoCapitalize="none" autoFocus
                accessibilityLabel={t('visitorVersions.whyPersonId')} onChangeText={(personId) => onVisitorChange({ ...visitor, personId })} /></View> : null}
            {known && groups.length > 0 ? <View style={styles.field}><Text variant="label" style={styles.quiet}>{t('visitorVersions.whyGroups')}</Text><ValueFieldSelect testID="visitor-why.groups" fill label={t('visitorVersions.whyGroups')}
                items={groups.map((group) => ({ id: group.id, title: group.name, checked: visitor.groupIds.includes(group.id) }))} selectedId={null}
                placeholder={t('common.none')} {...(visitor.groupIds.length > 0 ? { selectedLabel: groups.filter((group) => visitor.groupIds.includes(group.id)).map((group) => group.name).join(', ') } : {})} keepsOpen={() => true}
                onSelect={(id) => onVisitorChange({ ...visitor, groupIds: visitor.groupIds.includes(id) ? visitor.groupIds.filter((other) => other !== id) : [...visitor.groupIds, id] })} /></View> : null}
            <View style={styles.field}><Text variant="label" style={styles.quiet}>{t('visitorVersions.whyPage')}</Text><FieldTextInput testID="visitor-why.path" value={visitor.path} autoCapitalize="none" placeholder="/" accessibilityLabel={t('visitorVersions.whyPage')} onChangeText={(path) => onVisitorChange({ ...visitor, path })} /></View>
            {status === 'unavailable' ? <SurfaceStateCard kind="unavailable" size="line" title={t('visitorVersions.unavailable')} action={{ label: t('common.retry'), onPress: onRetry }} /> : null}
            {choice && answer ? (
                <View testID="visitor-why.answer" accessibilityLiveRegion="polite" style={[styles.answer, status === 'loading' ? styles.old : null]}>
                    <VersionPicture version={choice} heightPx={hasPicturePlace(choice) ? 132 : 76} />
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
    field: { gap: theme.space.s6 },
    answer: { gap: theme.space.s8, padding: theme.space.s16, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    old: { opacity: 0.6 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
