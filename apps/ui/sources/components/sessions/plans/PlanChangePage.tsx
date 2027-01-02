import * as React from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { PlanAnswerWords } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { ExternalTranscriptLoadIssueBanner } from '@/components/sessions/shell/view/ExternalTranscriptLoadIssueBanner';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { useNavigationChromeShowsBack } from '@/components/ui/layout/navigationTitleChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { usePageScroller } from '@/components/ui/lists/pageScroller';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import type { PlanChangeSource } from './planChangeRoute';
import { planTaskChoiceProps, useOpenSavedPlanTasks } from './OfferedPlanTasks';
import { PlanSteps } from './PlanCard';
import { readPlanStepAgent } from './planStepPresentation';
import { PlanTaskSave } from './PlanTaskSave';
import { PlanTrackerLine } from './PlanTrackerCopy';
import { canCopyPlanTasks, type PlanVersionChange } from './planTaskSaveState';
import { PlanVersionChangeView } from './PlanVersionChangeView';
import { useOfferedPlan, type ReadOfferedPlan } from './useOfferedPlan';
import { usePlannedTracker } from './useOfferedPlanJob';
import { usePlanCardContext } from './usePlanCardContext';
import { planTaskStepId, usePlanStepAgentDraft } from './usePlanStepAgents';
import { usePlanTaskSave } from './usePlanTaskSave';

/** Below this window width the two answers stand in the page's foot. */
const PHONE_WIDTH_PX = 600;
const REASON_LINES = 6;

type PlanChangePageProps = Readonly<{ sessionId: string; serverId: string | null; source: PlanChangeSource }>;

/** What a plan's new version would do to the job that was saved from it, before anything is changed. */
export function PlanChangePage(props: PlanChangePageProps) {
    const read = useOfferedPlan(props.sessionId, props.serverId, props.source);
    const router = useRouter();
    return read.kind === 'read' ? <PlanChange {...props} {...read} />
        : <PlanChangeFrame>{read.kind === 'reading' ? props.source.kind === 'plan_run'
            ? <ActivitySpinner size="small" /> : <PlanChangeReading {...props} />
            : <View style={styles.unread}>
                <Text style={styles.words}>{t(read.kind === 'gone' && props.source.kind === 'native_exit_plan'
                    ? 'session.planOutput.planNoLongerInChat' : 'session.planOutput.changesUnavailable')}</Text>
                {read.kind === 'failed' ? <RoundButton testID="plan-change-transcript-retry" size="small" display="secondary" title={t('common.retry')} onPress={read.retry} />
                    : props.source.kind === 'native_exit_plan' ? <RoundButton testID="plan-change-open-session" size="small" display="secondary" title={t('runs.openSession')}
                        onPress={() => router.push(buildScopedSessionRouteHref(props) as never)} /> : null}
            </View>}</PlanChangeFrame>;
}

function PlanChangeReading({ sessionId, serverId }: PlanChangePageProps) {
    const machineId = useSessionSelector(sessionId, serverId, session => (session ? readSessionOwnerMetadataView(session)?.machineId : null) ?? null);
    const agentId = useSessionSelector(sessionId, serverId, session => session ? readSessionPresentationAgentId(session) : null);
    const cloudCopyLeftAt = useSessionSelector(sessionId, serverId, session => session?.cloudCopyLeftAt);
    return <ExternalTranscriptLoadIssueBanner sessionId={sessionId} serverId={serverId} machineId={machineId}
        agentId={agentId} cloudCopyLeftAt={cloudCopyLeftAt} fallback={<ActivitySpinner size="small" />} />;
}

function PlanChange({ sessionId, serverId, source, plan, answer }: PlanChangePageProps & ReadOfferedPlan) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const answered = answer !== undefined;
    const save = usePlanTaskSave({ sessionId, serverId, source, tasks: plan.tasks, milestones: plan.milestones,
        trackerDestination: plan.trackerDestination, visible: true, answered });
    const { state, compare, taskHref, useNewVersion: changeJob } = save;
    const { lead } = usePlanCardContext(sessionId, serverId, false);
    const stepAgents = usePlanStepAgentDraft({ tasks: plan.tasks, taskSave: save, serverId, sessionId, editable: !answered && save.ready, version: plan.version });
    const steps = stepAgents.decorate(plan.tasks.map(({ id, title }) => ({ id: planTaskStepId(id), title })));
    const byId = new Map(steps.map(step => [step.id, step]));
    const renderNewTaskAgent = (taskId: string) => {
        const step = byId.get(planTaskStepId(taskId));
        if (!step) return null;
        const { label, mark } = readPlanStepAgent(step, lead?.mark);
        return label ? stepAgents.renderPicker?.(step.id, label, mark) ?? <Text style={styles.words}>{label}</Text> : null;
    };

    // The page is the comparison, also when it is opened again from its address.
    const unread = state.kind === 'changed' && !state.change && !state.look;
    React.useEffect(() => { if (unread) void compare(); }, [compare, unread]);

    // The change stays in sight while it is used; the page then goes to the job.
    const [shown, setShown] = React.useState<PlanVersionChange | null>(null);
    const current = state.kind === 'changed' ? state.change ?? null : null;
    if (current && current !== shown) setShown(current);
    const using = state.kind === 'saving' && shown !== null;
    const choosing = state.kind === 'choosing';
    const change = current ?? (using || choosing ? shown : null);

    const leave = React.useCallback(() => safeRouterBack({ router, fallbackHref: buildScopedSessionRouteHref({ sessionId, serverId }) }), [router, serverId, sessionId]);
    const openTask = React.useCallback((taskId: string) => { const href = taskHref(taskId); if (href) router.push(href as never); }, [router, taskHref]);
    const pushJob = React.useCallback((href: string) => router.push(href as never), [router]);
    const replaceWithJob = React.useCallback((href: string) => router.replace(href as never), [router]);
    const openJob = useOpenSavedPlanTasks(save, pushJob);
    const goToJob = useOpenSavedPlanTasks(save, replaceWithJob);
    const used = !answered && state.kind === 'saved' && shown !== null;
    React.useEffect(() => { if (used) goToJob?.(); }, [goToJob, used]);

    const canCopy = canCopyPlanTasks(state);
    // What a press sends to a tracker is said before it, for each of the two presses on its own.
    const tracker = usePlannedTracker({ sessionId, serverId, destination: save.trackerDestination, tasks: plan.tasks,
        parts: change ? change.added.length : canCopy ? plan.tasks.length : 0 });

    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(plan.text)?.[1];
    const reason = firstMarkdownProse(plan.text);
    const suggests = !lead ? null : change?.job ? t('session.planOutput.versionSuggested', { agent: lead.name, job: change.job }) : t('session.planOutput.versionSuggestedAlone', { agent: lead.name });
    return (
        <PlanChangeFrame
            job={change?.job}
            onOpenJob={openJob}
            title={heading ?? t('session.planOutput.versionTitle')}
            reason={reason || suggests ? <View style={styles.reason}>
                {lead ? <View style={styles.reasonMark}>{lead.mark}</View> : null}
                <Text style={styles.reasonWords} numberOfLines={REASON_LINES}>{[reason, suggests].filter(Boolean).join(' ')}</Text>
            </View> : undefined}
            answers={change && !answered ? [
                <RoundButton key="leave" testID="plan-change-leave" size="small" display="secondary" disabled={using || choosing} title={t('session.planOutput.leaveAsIs')} onPress={leave} />,
                <RoundButton key="use" testID="plan-change-use" size="small" loading={using} disabled={using || choosing} title={t('session.planOutput.useNewPlan')} action={async () => { await changeJob(stepAgents.draftTasks, stepAgents.assignments, tracker?.destination); }} />,
            ] : undefined}
        >
            {answer ? <PlanAnswerWords permission={answer.permission} serverId={serverId ?? undefined} planAnswer={answer.words} /> : null}
            {choosing && !answered ? <PlanTaskSave flat state={state} count={plan.tasks.length} testID="plan-change-state" {...planTaskChoiceProps(save, serverId, 'plan-change-state')} /> : null}
            {tracker && !answered ? <PlanTrackerLine copy={tracker.copy} added={change ? true : undefined} testID="plan-change-tracker" /> : null}
            {change ? <PlanVersionChangeView change={change} serverId={serverId} onOpenTask={openTask} renderNewTaskAgent={renderNewTaskAgent} testID="plan-change" />
                : (state.kind === 'unsaved' && save.known) || (answered && state.kind === 'changed' && state.look === 'failed') ? <View style={styles.unread}>
                    <Text style={styles.words}>{t('session.planOutput.changesUnavailable')}</Text>
                    <RoundButton testID="plan-change-again" size="small" display="secondary" title={t('common.retry')} action={compare} />
                </View>
                : state.kind === 'unsaved' || (state.kind === 'changed' && state.look !== 'failed') || used ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                : choosing ? null : <>
                    {canCopy ? <PlanSteps steps={steps} leadMark={lead?.mark} renderAgentPicker={stepAgents.renderPicker} /> : null}
                    <PlanTaskSave flat state={state} count={plan.tasks.length} testID="plan-change-state"
                        onOpen={openJob}
                        onCheck={answered ? undefined : async () => { await save.check(); }}
                        onSaveAsNew={answered ? undefined : async () => { await save.saveAsNew(undefined, stepAgents.draftTasks, stepAgents.assignments, tracker?.destination); }}
                        onCompare={() => void compare()} />
                </>}
        </PlanChangeFrame>
    );
}

/** Where the change belongs, its two answers, and its content across the whole page, as the job's own page has it. */
function PlanChangeFrame(props: React.PropsWithChildren<Readonly<{
    job?: string; onOpenJob?: () => void; title?: string; reason?: React.ReactNode; answers?: readonly React.ReactElement[];
}>>) {
    const router = useRouter();
    const phone = useWindowDimensions().width < PHONE_WIDTH_PX;
    const chromeShowsBack = useNavigationChromeShowsBack();
    const scrollRef = React.useRef<ScrollView>(null);
    const page = usePageScroller({ presentation: 'page', style: styles.scroll, scrollRef });
    const { onWheel, ...handlers } = page.handlers;
    const { job, onOpenJob } = props;
    const path = React.useMemo(() => ({ ruled: true, items: [
        { key: 'tasks', testID: 'plan-change-tasks', label: t('session.planOutput.versionTasksPage'), onPress: () => router.push(tasksHref() as never) },
        ...(job ? [{ key: 'job', testID: 'plan-change-job', label: job, ...(onOpenJob ? { onPress: onOpenJob } : {}) }] : []),
    ] }), [job, onOpenJob, router]);
    return page.provide(
        <View style={styles.page}>
            {phone && chromeShowsBack ? null : <PaneHeader testID="plan-change-place" size="large" path={path} title={t('session.planOutput.versionPage')}
                actions={phone || !props.answers ? undefined : <View style={styles.answers}>{props.answers}</View>} />}
            <ScrollView ref={scrollRef} testID="plan-change-page" style={[...page.style]} contentContainerStyle={styles.content} {...handlers} {...(onWheel ? { onWheel } as object : {})}>
                {props.title ? <PageHeader title={props.title} titleStatement alwaysShowTitle columnWidth="pane" description={props.reason} testID="plan-change-header" /> : null}
                <View style={styles.body}>{props.children}</View>
            </ScrollView>
            {phone && props.answers ? <PagePinnedBar testID="plan-change-foot"><RoundButtonSizeScope size="sheet" presentation="uniform"><View style={styles.foot}>{props.answers.map(answer => <View key={answer.key} style={styles.half}>{answer}</View>)}</View></RoundButtonSizeScope></PagePinnedBar> : null}
        </View>,
    );
}

/** The Tasks page itself, where every Task's own page belongs. */
function tasksHref(): string {
    const { pluginId, localId } = buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('-', '-') });
    return buildPluginAppPageRoutePath({ pluginId, localId, subPath: '' });
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, minHeight: 0 },
    scroll: { flex: 1, minHeight: 0 },
    content: { paddingTop: theme.space.s12, paddingBottom: HAPPIER_PAGE_METRICS.pagePaddingBottomPx, gap: HAPPIER_PAGE_METRICS.sectionGapPx },
    body: { paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    answers: { flexDirection: 'row', gap: theme.space.s8 },
    foot: { flexDirection: 'row', gap: theme.space.s8 },
    half: { flex: 1, minWidth: 0 },
    reason: { flexDirection: 'row', gap: theme.space.s10, marginTop: theme.space.s8, maxWidth: 720 },
    reasonMark: { alignSelf: 'flex-start', height: 21, justifyContent: 'center' },
    reasonWords: { flex: 1, minWidth: 0, color: theme.colors.text.secondary, ...Typography.variant('reading') },
    unread: { alignItems: 'flex-start', gap: theme.space.s12 },
    words: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
