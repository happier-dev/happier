import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePaneMainColumn } from '@/components/appShell/panes/mainColumn/usePaneMainColumn';
import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { usePageScroller } from '@/components/ui/lists/pageScroller';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionWorkUsedBeneath } from '@/components/sessions/stayInCharge/SessionWorkUsed';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { t } from '@/text';

import { useSaveWorkAsTasks } from './useSaveWorkAsTasks';
import { useSessionWorkSources } from './sessionWorkSources';
import { SessionWorkMapView } from './SessionWorkMapView';
import { SessionWorkBoard } from './SessionWorkBoard';
import { SessionWorkFlow } from './SessionWorkFlow';
import { hasWorkFlow } from './workFlow';
import { SessionWorkList } from './SessionWorkList';
import { SessionWorkOverview } from './SessionWorkOverview';
import { SessionWorkTimeline } from './SessionWorkTimeline';
import { readWorkSpendingJob } from './sessionWorkTaskItems';
import { useSessionArchivedReports } from './useSessionArchivedReports';
import { useSessionWorkMap } from './useSessionWorkMap';
import { filterWorkProjection, selectWorkPieces } from './workPieces';
import { useLeadAgent } from './useLeadAgent';
import { useWorkJobPause } from './useWorkJobPause';
import { useWorkShow } from './WorkShowFilter';
import { useWorkViewPreference } from './workViewPreference';
import { WORK_MESSAGE_FIELD_SPACE, WorkMessageField } from './WorkMessageField';
import { useWorkSelection } from './workSelection';
import { WorkSelectionBar } from './WorkSelectionBar';
import { useWorkStateGroups } from './useWorkStateGroups';
import { useWorkStops } from './workStops';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';

export const SESSION_WORK_MAP_DETAILS_TAB_KIND = 'sessionWorkMap';

/** Work over the whole width (⤢): the job's List, Board, Map, Flow or Timeline. One tab per lead Session. */
export function createSessionWorkMapDetailsTab(params: Readonly<{ sessionId: string }>): DetailsTab {
    return {
        key: `${SESSION_WORK_MAP_DETAILS_TAB_KIND}:${params.sessionId}`,
        kind: SESSION_WORK_MAP_DETAILS_TAB_KIND,
        title: t('sessionWork.title'),
        subtitle: null,
        resource: { kind: SESSION_WORK_MAP_DETAILS_TAB_KIND, sessionId: params.sessionId },
    };
}

export function isSessionWorkMapDetailsResource(value: unknown): value is Readonly<{ kind: typeof SESSION_WORK_MAP_DETAILS_TAB_KIND; sessionId: string }> {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as { kind?: unknown; sessionId?: unknown };
    return candidate.kind === SESSION_WORK_MAP_DETAILS_TAB_KIND && typeof candidate.sessionId === 'string';
}

/** Room for two of the Board's columns beside each other, with the start of a third. */
export const WIDE_WORK_MIN = 640;

const stylesheet = StyleSheet.create((theme) => ({
    job: { minWidth: 0, flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    frame: { flex: 1, minHeight: 0 },
    scroll: { flex: 1, minHeight: 0 },
    overField: { position: 'absolute', left: 0, right: 0, zIndex: 13 },
    // The bar brings its own space around it; here it stands as far in as the page's text.
    overEnd: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 13 },
    overWideEnd: { left: 12, right: 12, bottom: 6 },
    content: { paddingHorizontal: 16, paddingBottom: 16, gap: 16 },
    // Over the whole width the text stands further in; the Board still goes out to the page's border.
    wideContent: { paddingHorizontal: 24 },
    wideBoard: { marginHorizontal: -8 },
    tabs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', columnGap: 24, rowGap: 12, minHeight: 56, marginBottom: -16 },
    // What Show and the menu are for goes to the next line together where the tabs leave no room.
    controls: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    more: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    timelineTabs: { paddingHorizontal: 16, paddingBottom: 28 },
}));

export const SessionWorkMapDetailsView = React.memo((props: Readonly<{
    sessionId: string;
    serverId: string | null;
    scopeId: string;
}>) => {
    const styles = stylesheet;
    const sources = useSessionWorkSources();
    const session = useSessionViewShellSession(props.sessionId, props.serverId);
    const projection = sources && sources.sessionId === props.sessionId ? sources.projection : null;
    const presented = useLayoutPresentationActive();
    useWorkReportContentDemand(projection?.sessions, props.serverId, presented);
    const lifetime = useSessionViewerSourceAccountLifetime() ?? null;
    const [preferred, setView] = useWorkViewPreference(lifetime?.scope ?? null, props.sessionId, 'board');
    const hasFlow = hasWorkFlow(projection);
    const view = preferred === 'list' || preferred === 'map' || preferred === 'timeline' || (preferred === 'flow' && hasFlow) ? preferred : 'board';
    const { show, filter: showFilter } = useWorkShow(projection, lifetime?.scope ?? null, props.sessionId);
    const shownWork = React.useMemo(() => projection && filterWorkProjection(projection, show), [projection, show]);
    const pause = useWorkJobPause(presented && projection ? sources : null);
    const { action: saveWorkAction, line: savedWorkLine } = useSaveWorkAsTasks({
        sessionId: props.sessionId, serverId: props.serverId,
        own: session ? readSessionOwnerMetadataView(session) !== null : false, sources: presented && projection ? sources : null, place: 'page',
    });
    /** The page's one menu, in the order it is read. */
    const actions = [...(saveWorkAction ? [saveWorkAction] : []), ...(pause.action ? [pause.action] : [])];
    const scrollRef = React.useRef<ScrollView>(null);
    const page = usePageScroller({ presentation: 'page', style: styles.scroll, scrollRef });
    const { map, leadTitle, leadAgentId, openItem, canOpenItem } = useSessionWorkMap({
        sessionId: props.sessionId,
        serverId: props.serverId,
        scopeId: props.scopeId,
        subagents: sources?.agentActivity.subagents ?? [],
        agentActivity: sources?.agentActivity,
        session,
        projection: shownWork,
        active: view === 'map',
    });
    const archivedReports = useSessionArchivedReports({ sessionId: props.sessionId, serverId: props.serverId, enabled: presented && projection !== null });
    const spendingJob = React.useMemo(() => readWorkSpendingJob(sources?.taskItems), [sources?.taskItems]);
    const used = useSessionWorkUsedBeneath({
        job: spendingJob, sessionId: props.sessionId, agentId: leadAgentId, reportIds: projection ? sources?.reportIds : undefined,
        recordingPrivacyWithheld: sources?.recordingPrivacyWithheld === true, archivedReports,
        lifetime: session && readSessionOwnerMetadataView(session) !== null ? lifetime : null, onSaveAsTasks: saveWorkAction?.onPress ?? null,
    });
    // With the chat away, this page carries the line to whoever leads. Whoever is chosen gets the one bar in its place.
    const { theme } = useUnistyles();
    const chatAway = usePaneMainColumn()?.hidden === true;
    const { lead: messageTarget } = useWorkStops();
    const { selecting } = useWorkSelection();
    const field = chatAway && !selecting && messageTarget && lifetime && presented;
    const [fieldRise, setFieldRise] = React.useState(0);
    const [barHeight, setBarHeight] = React.useState(0);
    const onBarLayout = React.useCallback((event: LayoutChangeEvent) => setBarHeight(Math.round(event.nativeEvent.layout.height)), []);
    const groups = useWorkStateGroups(projection, props.sessionId, props.serverId);
    // Beside an open chat this tab is as narrow as the pane, and its views take the pane's form.
    const [width, setWidth] = React.useState(0);
    const wide = width >= WIDE_WORK_MIN;
    const onWidth = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const { name: leadAgentName } = useLeadAgent(props.sessionId, props.serverId);
    const startedAtMs = session?.createdAt ?? null;
    const lead = React.useMemo(() => ({ key: `session:${props.sessionId}`, title: leadTitle, agentId: leadAgentId, startedAtMs }),
        [leadAgentId, leadTitle, props.sessionId, startedAtMs]);
    /** What the page needs free at its end for what floats there. */
    const endSpace = selecting ? barHeight + 16 : field ? WORK_MESSAGE_FIELD_SPACE : undefined;
    if (!projection || !shownWork || (view === 'map' && !map)) {
        return (
            <View style={styles.content}>
                <SurfaceStateCard testID="session-work-map-unavailable" kind="empty" title={t('sessionWork.empty.title')} />
            </View>
        );
    }
    const { agentCount } = selectWorkPieces(projection, 'agents');
    const tabs = (
        <View style={styles.tabs}>
            <View style={styles.job}>
                <Text variant="label" emphasis="semiBold" accessibilityRole="header" numberOfLines={1}>{sessionDisplayTitle(session, props.serverId)}</Text>
                {agentCount === 0 ? null : <Text variant="meta" numberOfLines={1} style={styles.quiet}>{t('stepIn.show.ledBy', { count: agentCount, lead: leadAgentName })}</Text>}
            </View>
            <SegmentedTabBar
                testIDPrefix="session-work-wide-view"
                accessibilityLabel={t('sessionWork.view.a11y')}
                segmentSizing="content"
                tabs={[
                    { id: 'list' as const, label: t('sessionWork.view.list') },
                    { id: 'board' as const, label: t('sessionWork.view.board') },
                    { id: 'map' as const, label: t('sessionWork.view.map') },
                    ...(hasFlow ? [{ id: 'flow' as const, label: t('sessionWork.view.flow') }] : []),
                    { id: 'timeline' as const, label: t('sessionWork.view.timeline') },
                ]}
                activeTabId={view}
                onSelectTab={setView}
            />
            {showFilter || used || actions.length > 0 ? <View style={styles.controls}>
                {showFilter}
                {used || actions.length > 0 ? <View style={styles.more}>
                    {used}
                    {actions.length > 0 ? <ItemRowActions title={t('sessionWork.title')} actions={actions} overflowOnly overflowTriggerTestID="session-work-wide-more" /> : null}
                </View> : null}
            </View> : null}
        </View>
    );
    // One place in the tree for every view, so the line isn't mounted again (and doesn't save again) when the view changes.
    const framed = (body: React.ReactNode) => (
        <View style={styles.frame}>
            {body}
            <View style={selecting || field ? [styles.overField, { bottom: selecting ? barHeight : fieldRise }] : null}>{savedWorkLine}</View>
            {selecting ? <ScrollEdgeFades color={theme.colors.surface.base} size={WORK_MESSAGE_FIELD_SPACE} edges={{ bottom: true }} /> : null}
            {groups ? <View testID="session-work-wide-selection" pointerEvents="box-none" style={selecting ? [styles.overEnd, wide ? styles.overWideEnd : null] : null} onLayout={selecting ? onBarLayout : undefined}>
                <WorkSelectionBar groups={groups} pieces={projection.pieces} rise={field ? fieldRise : undefined} />
            </View> : null}
            {field ? <WorkMessageField sessionId={props.sessionId} lifetime={lifetime} ground={theme.colors.surface.base} onRise={setFieldRise} /> : null}
        </View>
    );
    if (view === 'timeline') return framed(
        <>
            <View style={wide ? [styles.timelineTabs, styles.wideContent] : styles.timelineTabs}>{tabs}</View>
            {pause.needsAttention ? pause.line : null}
            <View testID="session-work-wide-width" onLayout={onWidth} />
            {width === 0 ? null : <SessionWorkTimeline fills endSpace={endSpace} lead={lead} live={projection.summary.outstanding > 0} projection={shownWork} size={wide ? 'page' : 'pane'}
                sessionId={props.sessionId} serverId={props.serverId ?? null} lifetime={presented ? lifetime : null} onOpenItem={openItem} canOpenItem={canOpenItem} />}
        </>,
    );
    const { onWheel, ...pageHandlers } = page.handlers;
    return framed(page.provide(
        <ScrollView ref={scrollRef} style={[...page.style]} contentContainerStyle={[styles.content, wide ? styles.wideContent : null, endSpace === undefined ? null : { paddingBottom: endSpace }]} {...pageHandlers}
            {...(onWheel ? { onWheel } as object : {})}>
            {tabs}
            {pause.needsAttention ? pause.line : null}
            <View testID="session-work-wide-width" onLayout={onWidth} />
            {width === 0 && view !== 'map' ? null : view === 'list' && groups ? <SessionWorkList groups={groups} sessionId={props.sessionId} serverId={props.serverId} projection={projection} show={show} onOpenItem={openItem} />
                : view === 'board' ? <>
                <SessionWorkOverview projection={projection} size={wide ? 'page' : 'pane'} pauseLabel={pause.overviewLabel} onOpenItem={openItem} />
                <View style={wide ? styles.wideBoard : null}><SessionWorkBoard projection={projection} show={show} layout={wide ? 'columns' : 'stacked'} onOpenItem={openItem} /></View>
            </>
                : view === 'flow' ? <SessionWorkFlow projection={projection} show={show} lead={lead} onOpenItem={openItem} />
                : map ? <SessionWorkMapView map={map} projection={shownWork} showFacts agentsOnly={show === 'agents'} testIDPrefix="session-work-map-details" onOpenItem={openItem} canOpenItem={canOpenItem} />
                : null}
        </ScrollView>,
    ));
});
