import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    buildHappierWorkTimeline,
    HappierWorkStatusWord,
    HappierWorkTimelineView,
    joinHappierFacts,
    type HappierWorkTimelineActor,
    type HappierWorkTimelineItem,
    type HappierWorkTimelineSize,
    type HappierWorkTimelineWords,
} from '@happier-dev/plugin-ui/presentation';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { isWorkStatusFailure } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { findKnownModelName } from '@/sync/domains/models/knownModelName';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { joinList } from '@/utils/text/joinList';
import type { SessionWorkTimelineLocatorV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { presentWorkItem } from './WorkItemRow';
import { projectSessionWorkTimeline } from './workTimelineProducer';
import type { WorkItem, WorkProjection } from './workProjection';
import { useSessionWorkTimelineHistory } from './useSessionWorkTimelineHistory';

type TimelineItem = HappierWorkTimelineItem<SessionWorkTimelineLocatorV1>;

const NAME_OPEN = '\u0001';
const NAME_CLOSE = '\u0002';
const marked = (name: string) => `${NAME_OPEN}${name}${NAME_CLOSE}`;
/** A translated sentence with its names set apart, wherever that language puts them. */
function readNames(sentence: string): HappierWorkTimelineWords['title'] {
    return sentence.split(NAME_OPEN).flatMap((part) => {
        const end = part.indexOf(NAME_CLOSE);
        return end < 0 ? [part] : [{ name: part.slice(0, end) }, part.slice(end + 1)];
    }).filter((part) => part !== '');
}

function describeHalt(cause: Extract<Extract<TimelineItem, { kind: 'event' }>['event'], { kind: 'interruption' }>['cause'], name: string): string {
    switch (cause) {
        case 'stopped': return t('sessionWork.timeline.wasStopped', { name });
        case 'limit': return t('sessionWork.timeline.atLimit', { name });
        case 'computer': return t('sessionWork.timeline.lostComputer', { name });
        case 'failed': return t('sessionWork.timeline.noResult', { name });
    }
}

function describeEvent(event: Extract<TimelineItem, { kind: 'event' }>['event'], nameOf: (key: string) => string): HappierWorkTimelineWords {
    switch (event.kind) {
        case 'exchange': {
            const recipient = marked(nameOf(event.recipientKey));
            const sender = nameOf(event.senderKey);
            return { title: readNames(sender === '' ? t('sessionWork.timeline.withheld', { name: recipient })
                : t('sessionWork.timeline.wrote', { sender: marked(sender), recipient })) };
        }
        case 'agent_changed': {
            const model = event.modelId === null ? null
                : findKnownModelName({ agentId: event.agentId, agentTargetKey: event.agentId, modelId: event.modelId, serverId: null }) ?? event.modelId;
            return { title: readNames(t('sessionWork.timeline.changedTo', { name: marked(nameOf(event.branchKey)), agent: model ?? resolveAgentCatalogTitle(event.agentId) })) };
        }
        case 'person_step': return { title: readNames(t('sessionWork.timeline.personWrote', { name: marked(nameOf(event.branchKey)) })) };
        case 'interruption': return { title: readNames(describeHalt(event.cause, marked(nameOf(event.branchKey)))) };
        case 'resumed': return { title: readNames(t('sessionWork.timeline.wentOn', { name: marked(nameOf(event.branchKey)) })) };
    }
}

/** How one ended, in the state's own word. That nobody has read it yet is a dot beside it, not its ending. */
function WorkTimelineEnd({ item, theme }: Readonly<{ item: WorkItem; theme: ReturnType<typeof useWorkTheme> }>) {
    const { unread } = presentWorkItem(item);
    return (
        <View style={styles.end}>
            {unread ? <WorkStatusRowMark status={item.status} testIDSuffix={`session-work-timeline:${item.key}`} /> : null}
            <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{unread ? describeWorkStatusBucket('finished') : item.status.word}</HappierWorkStatusWord>
        </View>
    );
}

/**
 * The Session's work as lines through time: who began whom, and how each ended. Read after the end it is what
 * happened of the job. Mounted only while it is the shown view, so a closed one reads nothing.
 */
export const SessionWorkTimeline = React.memo(function SessionWorkTimeline({ sessionId, lifetime, ...view }: Omit<React.ComponentProps<typeof SessionWorkTimelineContent>, 'history' | 'onRetry'> & Readonly<{
    sessionId: string;
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const { history, retry } = useSessionWorkTimelineHistory({ sessionId, lifetime, projection: view.projection });
    return <SessionWorkTimelineContent {...view} history={history} onRetry={retry} />;
});

export const SessionWorkTimelineContent = React.memo(function SessionWorkTimelineContent(props: Readonly<{
    lead: HappierWorkTimelineActor;
    history: SessionWorkTimelineHistory | null;
    onRetry: () => void;
    serverId: string | null;
    /** The lead still has work under it, so its line runs to now. */
    live: boolean;
    projection: WorkProjection;
    size: HappierWorkTimelineSize;
    onOpenItem: (item: WorkItem) => void;
    canOpenItem?: (item: WorkItem) => boolean;
}>) {
    const { canOpenItem, history, lead, onOpenItem, projection, serverId } = props;
    const router = useRouter();
    const onOpenMessage = React.useCallback((locator: SessionWorkTimelineLocatorV1) => {
        router.push(buildScopedSessionRouteHref({ sessionId: locator.sessionId, serverId, messageId: locator.messageId }) as never);
    }, [router, serverId]);
    const theme = useWorkTheme();
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const [followed, setFollowed] = React.useState<string | null>(null);
    const itemByKey = React.useMemo(() => new Map([
        ...projection.sessions, ...projection.archivedSessions, ...projection.workflows, ...projection.backgroundRuns, ...projection.agents,
    ].map((item) => [item.key, item] as const)), [projection]);
    const timeline = React.useMemo(() => {
        const input = projectSessionWorkTimeline({ active: true, lead, projection, history });
        return input ? buildHappierWorkTimeline(input) : null;
    }, [history, lead, projection]);
    const nameOf = React.useCallback((key: string) => key === '' ? ''
        : (key === lead.key ? lead.title : itemByKey.get(key)?.title) || t('session.untitled'), [itemByKey, lead]);
    const describe = React.useCallback((item: TimelineItem): HappierWorkTimelineWords => {
        switch (item.kind) {
            case 'lead_started': return { title: readNames(t('sessionWork.timeline.began', { names: marked(nameOf(lead.key)) })), strong: true };
            case 'started': {
                const names = joinList(item.lines.flatMap(({ members }) => members.map(({ key }) => marked(nameOf(key)))));
                return { title: readNames(item.starterKey === null || nameOf(item.starterKey) === ''
                    ? t('sessionWork.timeline.began', { names })
                    : t('sessionWork.timeline.beganWith', { starter: marked(nameOf(item.starterKey)), names })) };
            }
            case 'finished': {
                const { members, returnToKey } = item.line;
                const failed = members.map(({ key }) => itemByKey.get(key)).filter((work) => work !== undefined && isWorkStatusFailure(work.status));
                const ended = failed.length > 0 ? failed.map((work) => work!.title) : members.map(({ key }) => nameOf(key));
                const name = joinList(ended.map(marked));
                if (failed.length > 0) return { title: readNames(t('sessionWork.timeline.noResult', { name })), detail: joinHappierFacts(...failed[0]!.facts) || null };
                return { title: readNames(returnToKey === null ? t('sessionWork.timeline.finished', { name })
                    : t('sessionWork.timeline.cameBack', { name, recipient: marked(nameOf(returnToKey)) })) };
            }
            case 'now': {
                const members = item.line?.members ?? [];
                const work = members.length === 1 ? itemByKey.get(members[0]!.key) : undefined;
                return {
                    title: item.line === null ? [{ name: nameOf(lead.key) }] : readNames(joinList(members.map(({ key }) => marked(nameOf(key))))),
                    detail: work ? joinHappierFacts(...work.facts) || null : null,
                    trailing: work ? <WorkTimelineEnd item={work} theme={theme} /> : null,
                };
            }
            case 'event': return describeEvent(item.event, nameOf);
        }
    }, [itemByKey, lead, nameOf, theme]);
    const readPress = React.useCallback((item: TimelineItem) => {
        if (item.kind === 'event' && item.event.kind === 'exchange') {
            const locator = item.event.open;
            return locator ? () => onOpenMessage(locator) : undefined;
        }
        const line = item.kind === 'finished' || item.kind === 'now' ? item.line : item.kind === 'started' && item.lines.length === 1 ? item.lines[0]! : null;
        const work = item.kind === 'event' && (item.event.kind === 'interruption' || item.event.kind === 'resumed') ? itemByKey.get(item.event.branchKey)
            : line?.members.length === 1 ? itemByKey.get(line.members[0]!.key) : undefined;
        return work && canOpenItem?.(work) !== false ? () => onOpenItem(work) : undefined;
    }, [canOpenItem, itemByKey, onOpenItem, onOpenMessage]);
    const renderMark = React.useCallback((agentId: string | null, size: number, actor: HappierWorkTimelineActor) => {
        const work = itemByKey.get(actor.key);
        const historical = history?.kind === 'ready' && actor.key.startsWith('session:');
        return <AgentMarkGlyph agentId={agentId ?? (historical ? null : work?.agentId ?? null)}
            iconName={work && !historical ? presentWorkItem(work).iconName : undefined} size={size} />;
    }, [history, itemByKey]);
    // The day is said where it changes; the lines under it need only the clock.
    const formatTime = React.useCallback((atMs: number, previousAtMs: number | null) => formatMoment(atMs,
        previousAtMs !== null && new Date(previousAtMs).toDateString() === new Date(atMs).toDateString() ? atMs : Date.now()), []);
    if (history?.kind === 'unavailable') {
        return <SurfaceStateCard testID="session-work-timeline-error" kind="error" size="line" title={t('sessionWork.timeline.loadFailed')}
            action={{ label: t('common.retry'), onPress: props.onRetry }} />;
    }
    if (!timeline) return <SurfaceStateCard testID="session-work-timeline-loading" kind="loading" size="line" title={t('common.loading')} />;
    // Nobody to tell apart: one helper is out and back again.
    const names = timeline.lines.length > 1 ? timeline.lines : [];
    const shownFollowed = followed !== null && itemByKey.has(followed) ? followed : null;
    return (
        <View onLayout={onLayout} style={styles.root} testID="session-work-timeline-scope">
            {names.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.names}>
                    <SegmentedTabBar presentation="plain" segmentSizing="content" role="radiogroup"
                        accessibilityLabel={t('sessionWork.timeline.follow')} testIDPrefix="session-work-timeline-follow"
                        // Beside the chat the names stand alone; with more room, or alone on a phone, each has its Agent's mark.
                        tabs={names.map(({ key, members }) => ({ id: key,
                            label: members.length > 1 ? `${nameOf(key)} +${members.length - 1}` : nameOf(key),
                            icon: props.size === 'pane' ? undefined : renderMark(members[0]!.agentId, 13, members[0]!) }))}
                        activeTabId={shownFollowed} onSelectTab={(key) => setFollowed((current) => (current === key ? null : key))} />
                </ScrollView>
            ) : null}
            {width > 0 ? (
                <HappierWorkTimelineView
                    timeline={timeline}
                    size={props.size}
                    live={props.live}
                    width={width}
                    formatTime={formatTime}
                    unknownTimeLabel={t('sessionWork.timeline.unknownTime')}
                    describe={describe}
                    renderMark={renderMark}
                    readPress={readPress}
                    highlightKey={shownFollowed}
                    accessibilityLabel={t('sessionWork.view.timeline')}
                    testIDPrefix="session-work-timeline"
                    theme={theme}
                    host={WORK_HOST}
                />
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12 },
    names: { paddingHorizontal: theme.space.s8 },
    end: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
}));
