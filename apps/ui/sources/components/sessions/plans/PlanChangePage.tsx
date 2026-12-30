import * as React from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBreadcrumb } from '@happier-dev/plugin-ui/presentation';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { useNavigationChromeShowsBack } from '@/components/ui/layout/navigationTitleChrome';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { usePageScroller } from '@/components/ui/lists/pageScroller';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import type { PlanChangeSource } from './planChangeRoute';
import { PlanTaskSave } from './PlanTaskSave';
import type { PlanVersionChange } from './planTaskSaveState';
import { PlanVersionChangeView } from './PlanVersionChangeView';
import { useOfferedPlan, type OfferedPlanVersion } from './useOfferedPlan';
import { usePlanCardContext } from './usePlanCardContext';
import { usePlanTaskSave } from './usePlanTaskSave';

/** Below this window width the two answers stand in the page's foot. */
const PHONE_WIDTH_PX = 600;
const REASON_LINES = 6;

type PlanChangePageProps = Readonly<{ sessionId: string; serverId: string | null; source: PlanChangeSource }>;

/** What a plan's new version would do to the job that was saved from it, before anything is changed. */
export function PlanChangePage(props: PlanChangePageProps) {
    const read = useOfferedPlan(props.sessionId, props.serverId, props.source);
    return read.kind === 'read' ? <PlanChange {...props} source={read.source} plan={read.plan} />
        : <PlanChangeFrame>{read.kind === 'reading' ? <ActivitySpinner size="small" />
            : <Text style={styles.words}>{t('session.planOutput.changesUnavailable')}</Text>}</PlanChangeFrame>;
}

function PlanChange({ sessionId, serverId, source, plan }: PlanChangePageProps & Readonly<{ plan: OfferedPlanVersion }>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const save = usePlanTaskSave({ sessionId, serverId, source, tasks: plan.tasks, milestones: plan.milestones, visible: true });
    const { state, compare, openHref, taskHref, useNewVersion: changeJob } = save;
    const { lead } = usePlanCardContext(sessionId, serverId, false);

    // The page is the comparison, also when it is opened again from its address.
    const unread = state.kind === 'changed' && !state.change && !state.look;
    React.useEffect(() => { if (unread) void compare(); }, [compare, unread]);

    // The change stays in sight while it is used; the page then goes to the job.
    const [shown, setShown] = React.useState<PlanVersionChange | null>(null);
    const current = state.kind === 'changed' ? state.change ?? null : null;
    if (current && current !== shown) setShown(current);
    const using = state.kind === 'saving' && shown !== null;
    const change = current ?? (using ? shown : null);

    const leave = React.useCallback(() => safeRouterBack({ router, fallbackHref: buildScopedSessionRouteHref({ sessionId, serverId }) }), [router, serverId, sessionId]);
    const openTask = React.useCallback((taskId: string) => { const href = taskHref(taskId); if (href) router.push(href as never); }, [router, taskHref]);
    const used = state.kind === 'saved' && shown !== null;
    React.useEffect(() => { if (used && openHref) router.replace(openHref as never); }, [openHref, router, used]);

    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(plan.text)?.[1];
    const reason = firstMarkdownProse(plan.text);
    const suggests = !lead ? null : change?.job ? t('session.planOutput.versionSuggested', { agent: lead.name, job: change.job }) : t('session.planOutput.versionSuggestedAlone', { agent: lead.name });
    return (
        <PlanChangeFrame
            job={change?.job}
            onOpenJob={openHref ? () => router.push(openHref as never) : undefined}
            title={heading ?? t('session.planOutput.versionTitle')}
            reason={reason || suggests ? <View style={styles.reason}>
                {lead ? <View style={styles.reasonMark}>{lead.mark}</View> : null}
                <Text style={styles.reasonWords} numberOfLines={REASON_LINES}>{[reason, suggests].filter(Boolean).join(' ')}</Text>
            </View> : undefined}
            answers={change ? [
                <RoundButton key="leave" testID="plan-change-leave" size="small" display="secondary" disabled={using} title={t('session.planOutput.leaveAsIs')} onPress={leave} />,
                <RoundButton key="use" testID="plan-change-use" size="small" loading={using} disabled={using} title={t('session.planOutput.useNewPlan')} action={async () => { await changeJob(); }} />,
            ] : undefined}
        >
            {change ? <PlanVersionChangeView change={change} onOpenTask={openTask} testID="plan-change" />
                : state.kind === 'unsaved' && save.known ? <Text style={styles.words}>{t('session.planOutput.changesUnavailable')}</Text>
                : state.kind === 'unsaved' || (state.kind === 'changed' && state.look !== 'failed') || used ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                : <PlanTaskSave flat state={state} count={plan.tasks.length} testID="plan-change-state"
                    onOpen={openHref ? () => router.push(openHref as never) : undefined}
                    onCheck={async () => { await save.check(); }}
                    onSaveAsNew={async () => { await save.saveAsNew(); }}
                    onCompare={() => void compare()} />}
        </PlanChangeFrame>
    );
}

/** Where the change belongs, its two answers, and its content on the page's own column. */
function PlanChangeFrame(props: React.PropsWithChildren<Readonly<{
    job?: string; onOpenJob?: () => void; title?: string; reason?: React.ReactNode; answers?: readonly React.ReactElement[];
}>>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const phone = useWindowDimensions().width < PHONE_WIDTH_PX;
    const chromeShowsBack = useNavigationChromeShowsBack();
    const scrollRef = React.useRef<ScrollView>(null);
    const page = usePageScroller({ presentation: 'page', style: styles.scroll, scrollRef });
    const { onWheel, ...handlers } = page.handlers;
    const crumbs = chromeShowsBack ? null : (
        <HappierBreadcrumb accessibilityRole="toolbar" style={styles.crumbs}
            separator={<Icon name="caret-right" size={12} color={theme.colors.text.secondary} />}
            colors={{ focus: theme.colors.border.focus, hover: theme.colors.surface.hover }}
            items={[
                { key: 'tasks', label: t('session.planOutput.versionTasksPage'), onPress: () => router.push(tasksHref() as never) },
                ...(props.job ? [{ key: 'job', label: props.job, onPress: props.onOpenJob }] : []),
                { key: 'change', label: t('session.planOutput.versionPage') },
            ]}
            renderLabel={item => <Text numberOfLines={1} style={styles.crumb}>{item.label}</Text>} />
    );
    return page.provide(
        <View style={styles.page}>
            <ScrollView ref={scrollRef} testID="plan-change-page" style={[...page.style]} {...handlers} {...(onWheel ? { onWheel } as object : {})}>
                <PageFrame column="wide">
                    {crumbs || (props.answers && !phone) ? <View style={styles.top}>
                        <View style={styles.place}>{crumbs}</View>
                        {phone ? null : <View style={styles.answers}>{props.answers}</View>}
                    </View> : null}
                    {props.title ? <PageHeader title={props.title} titleStatement alwaysShowTitle description={props.reason} testID="plan-change-header" /> : null}
                    {props.children}
                </PageFrame>
            </ScrollView>
            {phone && props.answers ? <PagePinnedBar testID="plan-change-foot"><View style={styles.foot}>{props.answers.map(answer => <View key={answer.key} style={styles.half}>{answer}</View>)}</View></PagePinnedBar> : null}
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
    top: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 32 },
    place: { flex: 1, minWidth: 0 },
    crumbs: { gap: theme.space.s6 },
    crumb: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    answers: { flexDirection: 'row', gap: theme.space.s8 },
    foot: { flexDirection: 'row', gap: theme.space.s8 },
    half: { flex: 1, minWidth: 0 },
    reason: { flexDirection: 'row', gap: theme.space.s10, maxWidth: 720 },
    reasonMark: { minHeight: 22, justifyContent: 'center' },
    reasonWords: { flex: 1, minWidth: 0, color: theme.colors.text.secondary, ...Typography.variant('label') },
    words: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
