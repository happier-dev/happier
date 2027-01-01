import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { Icon } from '@/components/ui/icons/Icon';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageScroller } from '@/components/ui/lists/pageScroller';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { useSessionWorkHappenedActions } from './SessionWorkHappened';
import { WIDE_WORK_MIN } from './SessionWorkMapDetailsView';
import { useSessionWorkSources } from './sessionWorkSources';
import { SessionWorkTimeline } from './SessionWorkTimeline';
import { useSessionWorkMap } from './useSessionWorkMap';
import { isWorkJobDone } from './workHappened';

const styles = StyleSheet.create(theme => ({
    scroll: { flex: 1, minHeight: 0 },
    content: { paddingBottom: theme.space.s40 },
}));

/** How the whole job went, on one page: its name, what can be done with it now, and the Timeline from the first request to the end. */
export const SessionWorkHappenedView = React.memo((props: Readonly<{ sessionId: string; serverId: string | null; scopeId: string }>) => {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const sources = useSessionWorkSources();
    const session = useSessionViewShellSession(props.sessionId, props.serverId);
    const projection = sources && sources.sessionId === props.sessionId ? sources.projection : null;
    const presented = useLayoutPresentationActive();
    const lifetime = useSessionViewerSourceAccountLifetime() ?? null;
    const scrollRef = React.useRef<ScrollView>(null);
    const page = usePageScroller({ presentation: 'page', style: styles.scroll, scrollRef });
    const { leadTitle, leadAgentId, openItem, canOpenItem, readWorkflowRunPress } = useSessionWorkMap({
        sessionId: props.sessionId, serverId: props.serverId, scopeId: props.scopeId, session, projection, active: false,
        subagents: sources?.agentActivity.subagents ?? [], agentActivity: sources?.agentActivity,
    });
    const [width, setWidth] = React.useState(0);
    const onWidth = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const startedAtMs = session?.createdAt ?? null;
    const lead = React.useMemo(() => ({ key: `session:${props.sessionId}`, title: leadTitle, agentId: leadAgentId, startedAtMs }),
        [leadAgentId, leadTitle, props.sessionId, startedAtMs]);
    const actions = useSessionWorkHappenedActions({ sessionId: props.sessionId, serverId: props.serverId, sources });
    if (!sources || !projection) return <SurfaceStateCard testID="session-work-happened-unavailable" kind="empty" title={t('sessionWork.empty.title')} />;
    const { onWheel, ...pageHandlers } = page.handlers;
    return page.provide(
        <ScrollView ref={scrollRef} testID="session-work-happened-page" style={[...page.style]} contentContainerStyle={styles.content} {...pageHandlers}
            {...(onWheel ? { onWheel } as object : {})}>
            <PageFrame column="wide">
                <PageHeader title={sessionDisplayTitle(session, props.serverId) ?? leadTitle} alwaysShowTitle actionsPlacement="page"
                    meta={isWorkJobDone(sources) ? [{ key: 'ready', text: t('stepIn.happened.ready'),
                        mark: <Icon name="check-circle" size={16} color={theme.colors.state.success.foreground} /> }] : undefined}
                    actions={actions} />
                <View onLayout={onWidth}>
                    {width > 0 ? <SessionWorkTimeline lead={lead} live={projection.summary.outstanding > 0} projection={projection} size={width >= WIDE_WORK_MIN ? 'page' : phone ? 'phone' : 'pane'}
                        sessionId={props.sessionId} serverId={props.serverId} lifetime={presented ? lifetime : null} onOpenItem={openItem} canOpenItem={canOpenItem} readWorkflowRunPress={readWorkflowRunPress} /> : null}
                </View>
            </PageFrame>
        </ScrollView>,
    );
});
