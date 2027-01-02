import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { BoardTaskItems } from '@/components/boards/model/boardTaskItems';
import { useBoardTaskItems } from '@/components/boards/model/useBoardTaskItems';
import { useOptionalSessionSurfacePresenceSignal } from '@/components/sessions/shell/sessionSurfacePresence';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkTheme } from '@/components/work/workTheme';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { PlanSavedJob, PlanSavedJobIssueRead, PlanSavedPart, PlanTrackerIssue } from './planCardModel';
import { PlanTrackerNotice, PlanWorkingMark } from './PlanTrackerCopy';

const MARK_PX = 16;

/** The Tasks that came out of a started plan, and their issues where the job goes to a tracker. */
export function PlanSavedJobCard({ job, testID }: Readonly<{ job: PlanSavedJob; testID: string }>) {
    return job.issueRead ? <PlanSavedJobWithIssues read={job.issueRead} job={job} testID={testID} />
        : <SavedJobRows job={job} testID={testID} />;
}

const noPresenceSubscription = () => () => {};

function PlanSavedJobWithIssues({ read, job, testID }: Readonly<{ read: PlanSavedJobIssueRead; job: PlanSavedJob; testID: string }>) {
    const presence = useOptionalSessionSurfacePresenceSignal();
    const isPresented = () => presence?.get().presented === true;
    const presented = React.useSyncExternalStore(presence?.subscribe ?? noPresenceSubscription, isPresented, isPresented);
    const layoutActive = useLayoutPresentationActive();
    const enabled = presented && layoutActive && read.refs.length > 0 && read.account.isCurrent();
    const owner = readServerAccountScopeOwnerLifetime(read.account);
    const scope = React.useMemo(() => ({}), [owner, read.jobTaskId]);
    const [state, setState] = React.useState<{
        scope: object; batch: readonly BoardItemRefV1[]; answers: BoardTaskItems['items'];
    }>(() => ({ scope, batch: [], answers: new Map() }));
    if (state.scope !== scope) setState({ scope, batch: [], answers: new Map() });
    const batch = state.scope === scope ? state.batch : [];
    const items = useBoardTaskItems(owner.scope.serverId, batch, undefined, enabled, true, read.sessionId, owner);
    React.useEffect(() => {
        if (state.scope !== scope) return;
        if (!enabled) {
            if (batch.length > 0) setState({ ...state, batch: [] });
            return;
        }
        if (batch.length > 0) {
            if (items.settled) {
                const answers = new Map(state.answers);
                for (const ref of batch) {
                    const key = buildWorkBoardItemKeyV1(ref);
                    answers.set(key, items.items.get(key) ?? null);
                }
                setState({ scope, batch: [], answers });
            }
            return;
        }
        // Finish the in-flight batch before adding newly drawn addresses.
        const missing = new Map<string, BoardItemRefV1>();
        for (const ref of read.refs) {
            const key = buildWorkBoardItemKeyV1(ref);
            if (!state.answers.has(key)) missing.set(key, ref);
        }
        if (missing.size > 0) setState({ ...state, batch: [...missing.values()] });
    }, [batch, enabled, items, read.refs, scope, state]);
    const currentJob = state.scope === scope && owner.isCurrent() && state.answers.size > 0
        ? read.project(state.answers) : job;
    return <SavedJobRows job={currentJob} testID={testID} />;
}

function SavedJobRows({ job, testID }: Readonly<{ job: PlanSavedJob; testID: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { parts, tracker, onOpen } = job;
    const making = job.issue?.kind === 'making';
    return (
        <SurfaceCard padding="none" testID={testID} style={styles.card}>
            <View style={styles.head}>
                <View style={styles.mark}>{making ? <PlanWorkingMark />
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
        {part.state === 'working' ? <PlanWorkingMark /> : part.state ? <PieceMark state={part.state} size={MARK_PX} theme={workTheme} /> : null}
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
