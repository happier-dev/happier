import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { usePageScroller } from '@/components/ui/lists/pageScroller';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';
import { SessionWorkMapView } from './SessionWorkMapView';
import { SessionWorkBoard } from './SessionWorkBoard';
import { SessionWorkFlow } from './SessionWorkFlow';
import { SessionWorkOverview } from './SessionWorkOverview';
import { SessionWorkTimeline } from './SessionWorkTimeline';
import { useSessionWorkMap } from './useSessionWorkMap';
import { filterWorkProjection } from './workPieces';
import { useWorkShow } from './WorkShowFilter';
import { useWorkViewPreference } from './workViewPreference';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';

export const SESSION_WORK_MAP_DETAILS_TAB_KIND = 'sessionWorkMap';

/** Work over the whole width (⤢): the Board, Map, Flow or Timeline beside the pane's List. One tab per lead Session. */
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

const stylesheet = StyleSheet.create(() => ({
    scroll: { flex: 1, minHeight: 0 },
    content: { paddingHorizontal: 16, paddingBottom: 16, gap: 16 },
    tabs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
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
    const hasFlow = (projection?.pieceDependencyEdges.length ?? 0) > 0;
    const view = preferred === 'map' || preferred === 'timeline' || (preferred === 'flow' && hasFlow) ? preferred : 'board';
    const { show, filter: showFilter } = useWorkShow(projection, lifetime?.scope ?? null, props.sessionId);
    const shownWork = React.useMemo(() => projection && filterWorkProjection(projection, show), [projection, show]);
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
    // Beside an open chat this tab is as narrow as the pane, and its views take the pane's form.
    const [width, setWidth] = React.useState(0);
    const wide = width >= WIDE_WORK_MIN;
    const onWidth = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const startedAtMs = session?.createdAt ?? null;
    const lead = React.useMemo(() => ({ key: `session:${props.sessionId}`, title: leadTitle, agentId: leadAgentId, startedAtMs }),
        [leadAgentId, leadTitle, props.sessionId, startedAtMs]);
    if (!projection || !shownWork || (view === 'map' && !map)) {
        return (
            <View style={styles.content}>
                <SurfaceStateCard testID="session-work-map-unavailable" kind="empty" title={t('sessionWork.empty.title')} />
            </View>
        );
    }
    const { onWheel, ...pageHandlers } = page.handlers;
    return page.provide(
        <ScrollView ref={scrollRef} style={[...page.style]} contentContainerStyle={styles.content} {...pageHandlers}
            {...(onWheel ? { onWheel } as object : {})}>
            <View style={styles.tabs}>
                <SegmentedTabBar
                    testIDPrefix="session-work-wide-view"
                    accessibilityLabel={t('sessionWork.view.a11y')}
                    segmentSizing="content"
                    tabs={[
                        { id: 'board' as const, label: t('sessionWork.view.board') },
                        { id: 'map' as const, label: t('sessionWork.view.map') },
                        ...(hasFlow ? [{ id: 'flow' as const, label: t('sessionWork.view.flow') }] : []),
                        { id: 'timeline' as const, label: t('sessionWork.view.timeline') },
                    ]}
                    activeTabId={view}
                    onSelectTab={setView}
                />
                {view === 'flow' ? null : showFilter}
            </View>
            <View testID="session-work-wide-width" onLayout={onWidth} />
            {width === 0 && view !== 'map' ? null : view === 'board' ? <>
                <SessionWorkOverview projection={projection} size={wide ? 'page' : 'pane'} onOpenItem={openItem} />
                <SessionWorkBoard projection={projection} show={show} layout={wide ? 'columns' : 'stacked'} onOpenItem={openItem} />
            </>
                : view === 'flow' ? <SessionWorkFlow projection={projection} onOpenItem={openItem} />
                : view === 'timeline' ? <SessionWorkTimeline lead={lead} live={projection.summary.outstanding > 0} projection={shownWork} size={wide ? 'page' : 'pane'}
                    sessionId={props.sessionId} serverId={props.serverId ?? null} lifetime={presented ? lifetime : null} onOpenItem={openItem} canOpenItem={canOpenItem} />
                : map ? <SessionWorkMapView map={map} projection={shownWork} showFacts testIDPrefix="session-work-map-details" onOpenItem={openItem} canOpenItem={canOpenItem} />
                : null}
        </ScrollView>,
    );
});
