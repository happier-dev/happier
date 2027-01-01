import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme } from '@/components/work/workTheme';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { PlanSavedJob, PlanSavedPart, PlanTrackerIssue } from './planCardModel';
import { PlanTrackerNotice } from './PlanTrackerCopy';

const MARK_PX = 16;

/** The Tasks that came out of a started plan, and their issues where the job goes to a tracker. */
export function PlanSavedJobCard({ job, testID }: Readonly<{ job: PlanSavedJob; testID: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const workTheme = useWorkTheme();
    const { parts, tracker, onOpen } = job;
    const making = job.issue?.kind === 'making';
    return (
        <SurfaceCard padding="none" testID={testID} style={styles.card}>
            <View style={styles.head}>
                <View style={styles.mark}>{making ? <PieceMark state="working" size={MARK_PX} theme={workTheme} />
                    : tracker?.mark ?? <Icon name="check-square" size={MARK_PX} color={theme.colors.text.primary} />}</View>
                <Issue issue={job.issue} job />
                <Text accessibilityRole="header" style={styles.job} numberOfLines={1}>{job.title}</Text>
                <View accessibilityLiveRegion="polite" style={styles.place}>
                    {!tracker ? null : making ? <Text style={[styles.quiet, styles.making]} numberOfLines={1}>{t('session.planOutput.trackerMakingIn', { place: tracker.place })}</Text>
                        : job.issue?.kind === 'made' ? <><View style={styles.placeEdge} /><Text style={[styles.quiet, styles.placeName]} numberOfLines={1}>{t('session.planOutput.trackerIn', { place: tracker.place })}</Text></> : null}
                </View>
                {onOpen ? <RoundButton testID={`${testID}-open`} size="small" display="secondary" title={t('session.planOutput.openSavedTasks')} onPress={onOpen} /> : null}
            </View>
            <View accessibilityRole="list">
                {parts.map((part, index) => <PartRow key={part.taskId} part={part} branch={!tracker ? null : index === parts.length - 1 ? 'end' : 'on'} testID={`${testID}-part-${part.taskId}`} />)}
            </View>
            {tracker?.news?.length ? <View style={styles.news}>
                {tracker.news.map((news, index) => <PlanTrackerNotice key={`${news.kind}:${index}`} copy={tracker} news={news} testID={`${testID}-${news.kind}`} />)}
            </View> : null}
        </SurfaceCard>
    );
}

function PartRow({ part, branch, testID }: Readonly<{ part: PlanSavedPart; branch: 'on' | 'end' | null; testID: string }>) {
    const styles = stylesheet;
    const workTheme = useWorkTheme();
    const row = <>
        {branch ? <View style={[styles.branch, branch === 'end' ? styles.branchEnd : null]} /> : null}
        {part.state ? <PieceMark state={part.state} size={MARK_PX} theme={workTheme} /> : null}
        <Issue issue={part.issue} />
        <Text style={styles.part} numberOfLines={1}>{part.title}</Text>
        <Text style={[styles.quiet, styles.line]} numberOfLines={1}>{part.line}</Text>
    </>;
    return part.onOpen
        ? <HappierPressable testID={testID} accessibilityRole="link" onPress={part.onOpen} style={[styles.row, branch ? styles.rowOnBranch : null]}>{row}</HappierPressable>
        : <View testID={testID} style={[styles.row, branch ? styles.rowOnBranch : null]}>{row}</View>;
}

/** The issue's own number, or what stands in its place until there is one. */
function Issue({ issue, job }: Readonly<{ issue: PlanTrackerIssue | undefined; job?: true }>) {
    const styles = stylesheet;
    switch (issue?.kind) {
        case 'made': return <Text style={[styles.number, job ? styles.numberOfJob : null]} numberOfLines={1}>{issue.number}</Text>;
        case 'making': return <View accessible={false} style={styles.bar} />;
        case 'missing': return <Text style={styles.missing} numberOfLines={1}>{t('session.planOutput.trackerNoIssue')}</Text>;
        case 'unknown': return <Text style={styles.unknown} numberOfLines={1}>{t('session.planOutput.trackerNoAnswer')}</Text>;
        case undefined: return null;
    }
}

const stylesheet = StyleSheet.create((theme) => ({
    card: { paddingBottom: theme.space.s6, overflow: 'hidden' },
    head: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 46, paddingTop: theme.space.s6, paddingBottom: theme.space.s4, paddingLeft: theme.space.s14, paddingRight: theme.space.s12 },
    mark: { width: MARK_PX, alignItems: 'center' },
    job: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    // The words beside a name take what it leaves. Where the place doesn't fit whole, it wraps past the edge and is left out.
    place: { flexDirection: 'row', flexWrap: 'wrap', flexGrow: 1, flexShrink: 1, flexBasis: 0, height: Typography.variant('body').lineHeight, overflow: 'hidden' },
    placeEdge: { width: 1, height: '100%' },
    placeName: { flexShrink: 0 },
    making: { flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 34, paddingVertical: theme.space.s4, paddingHorizontal: theme.space.s14 },
    rowOnBranch: { paddingLeft: 30 },
    // The parts hang from the job by one line, which ends at the last of them.
    branch: { position: 'absolute', left: 21, top: 0, bottom: 0, width: 1.5, backgroundColor: theme.colors.border.default },
    branchEnd: { bottom: '50%' },
    part: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('body', 'medium') },
    line: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 60, textAlign: 'right' },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    number: { flexShrink: 0, minWidth: 42, color: theme.colors.text.secondary, ...Typography.variant('meta'), ...Typography.mono() },
    numberOfJob: { minWidth: 0, color: theme.colors.text.primary },
    bar: { flexShrink: 0, width: 42, height: 8, borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.surface.selected },
    missing: { flexShrink: 0, minWidth: 42, color: theme.colors.state.danger.textForeground, ...Typography.variant('meta', 'medium') },
    unknown: { flexShrink: 0, minWidth: 42, color: theme.colors.text.secondary, ...Typography.variant('meta', 'medium') },
    news: { gap: theme.space.s8, paddingTop: theme.space.s8, paddingBottom: theme.space.s6, paddingHorizontal: theme.space.s16 },
}));
