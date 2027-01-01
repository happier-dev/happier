import * as React from 'react';
import { Platform, ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import {
    buildHappierWorkTimeline,
    readHappierWorkTimelineRoom,
    focusHappierWorkTimeline,
    HappierWorkStatusWord,
    HappierWorkTimelineView,
    joinHappierFacts,
    type HappierWorkTimelineActor,
    type HappierWorkTimelineInput,
    type HappierWorkTimelineItem,
    type HappierWorkTimelineLegendMark,
    type HappierWorkTimelineSize,
    type HappierWorkTimelineWords,
} from '@happier-dev/plugin-ui/presentation';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { Text } from '@/components/ui/text/Text';
import { isWorkStatusFailure, isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { formatWorkflowRunRowTitle } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { exactWorkflowRunWindowId } from '@/sync/domains/workflows/workflowRunListActions';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { readSessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useSessionDisplayNameProjections, useStorage } from '@/sync/domains/state/storage';
import { findKnownModelName } from '@/sync/domains/models/knownModelName';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { projectSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { joinList } from '@/utils/text/joinList';
import type { SessionWorkTimelineLocatorV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { presentWorkItem } from './WorkItemRow';
import { SessionWorkTimelineBar } from './SessionWorkTimelineBar';
import { readSessionRelationRecord } from './reportSubtree';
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

const EXCHANGE_WORDS = {
    ask: 'sessionWork.timeline.asked',
    answer: 'sessionWork.timeline.answered',
    report: 'sessionWork.timeline.wrote',
    message: 'sessionWork.timeline.wrote',
} as const;

function describeEvent(event: Exclude<Extract<TimelineItem, { kind: 'event' }>['event'], { kind: 'others' }>, nameOf: (key: string) => string, onlyMine: ReadonlySet<string>): HappierWorkTimelineWords {
    switch (event.kind) {
        case 'exchange': {
            const recipient = marked(nameOf(event.recipientKey));
            const sender = nameOf(event.senderKey);
            if (sender === '') return { title: readNames(t('sessionWork.timeline.withheld', { name: recipient })) };
            return { title: readNames(t(EXCHANGE_WORDS[event.messageKind ?? 'message'], { sender: marked(sender), recipient })) };
        }
        case 'notice': {
            const names = { name: marked(nameOf(event.branchKey)), recipient: marked(nameOf(event.recipientKey)) };
            return { title: readNames(event.about === 'quiet' ? t('sessionWork.timeline.heardQuiet', names)
                : event.about === 'stopped' ? t('sessionWork.timeline.heardStopped', names) : t('sessionWork.timeline.heardNoResult', names)) };
        }
        case 'agent_changed': {
            const model = event.modelId === null ? null
                : findKnownModelName({ agentId: event.agentId, agentTargetKey: event.agentId, modelId: event.modelId, serverId: null }) ?? event.modelId;
            return { title: readNames(t('sessionWork.timeline.changedTo', { name: marked(nameOf(event.branchKey)), agent: model ?? resolveAgentCatalogTitle(event.agentId) })) };
        }
        case 'person_step': {
            const name = marked(nameOf(event.branchKey));
            return { title: readNames(onlyMine.has(event.branchKey) ? t('stepIn.event.wrote', { who: null, names: name }) : t('sessionWork.timeline.personWrote', { name })) };
        }
        case 'interruption': return { title: readNames(describeHalt(event.cause, marked(nameOf(event.branchKey)))) };
        case 'resumed': return { title: readNames(t('sessionWork.timeline.wentOn', { name: marked(nameOf(event.branchKey)) })) };
    }
}

/** The word how one stands is said in, whether it is written or only read out. */
const readEndWord = (item: WorkItem) => presentWorkItem(item).unread ? describeWorkStatusBucket('finished') : item.status.word;

/** How one ended, in the state's own word; still at work is the turning mark alone, so the sentence keeps the line.
 *  That nobody has read it yet is a dot beside it, not its ending. */
function WorkTimelineEnd({ item, theme }: Readonly<{ item: WorkItem; theme: ReturnType<typeof useWorkTheme> }>) {
    const { unread } = presentWorkItem(item);
    if (resolveWorkStatusRowMark(item.status) === 'working' && !item.status.informativeWord) {
        return (
            <View accessible accessibilityLabel={item.status.word} style={styles.end}>
                <WorkStatusRowMark status={item.status} testIDSuffix={`session-work-timeline:${item.key}`} />
            </View>
        );
    }
    return (
        <View style={styles.end}>
            {unread ? <WorkStatusRowMark status={item.status} testIDSuffix={`session-work-timeline:${item.key}`} /> : null}
            <HappierWorkStatusWord tone={item.status.tone} theme={theme}>{readEndWord(item)}</HappierWorkStatusWord>
        </View>
    );
}

/** Who failed, waits for a person or stands at a limit is seen, however many others there are. */
const needsOwnLine = ({ status }: WorkItem) => isWorkStatusFailure(status) || isWorkStatusNeedsYou(status) || status.hasCurrentRequest === true || status.state === 'usage_limited';

type TimelineInput = HappierWorkTimelineInput<SessionWorkTimelineLocatorV1>;

/** On a phone the lead and one branch have room: whoever was last heard of, or is still at work. */
function readNews({ lead, branches, events }: TimelineInput): string | null {
    const own = branches.filter(({ starterKey }) => starterKey === null || starterKey === lead.key);
    const keys = new Set(own.map(({ key }) => key));
    let news: string | null = null;
    let newsAtMs = -Infinity;
    for (const event of events) {
        if (event.kind !== 'exchange' || event.atMs === null || event.atMs < newsAtMs) continue;
        const partner = [event.senderKey, event.recipientKey].find(key => keys.has(key));
        if (partner) [news, newsAtMs] = [partner, event.atMs];
    }
    return news ?? (own.find(({ end }) => end.kind === 'ongoing') ?? own[0])?.key ?? null;
}

function readMarks({ branches, events }: TimelineInput): readonly HappierWorkTimelineLegendMark[] {
    const ends = new Set(branches.map(({ end }) => end.kind));
    const kinds = new Set(events.map(({ kind }) => kind));
    const messages = new Set(events.flatMap(event => event.kind === 'exchange' ? [event.messageKind === 'ask' || event.messageKind === 'answer' ? event.messageKind : 'told'] : []));
    return [
        ...(branches.length > 0 ? ['started' as const] : []),
        ...(ends.has('returned') ? ['returned' as const] : []),
        ...(ends.has('ended') ? ['ended' as const] : []),
        ...(messages.has('ask') ? ['asked' as const] : []),
        ...(messages.has('answer') ? ['answered' as const] : []),
        ...(messages.has('told') ? ['told' as const] : []),
        ...(kinds.has('person_step') ? ['person' as const] : []),
        ...(kinds.has('interruption') ? ['still' as const] : []),
    ];
}

/**
 * The Session's work as lines through time: who began whom, and how each ended. Read after the end it is what
 * happened of the job. Mounted only while it is the shown view, so a closed one reads nothing.
 */
export const SessionWorkTimeline = React.memo(function SessionWorkTimeline({ sessionId, lifetime, ...view }: Omit<React.ComponentProps<typeof SessionWorkTimelineContent>, 'history' | 'onRetry' | 'lifetime'> & Readonly<{
    sessionId: string;
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const { history, retry } = useSessionWorkTimelineHistory({ sessionId, lifetime, projection: view.projection });
    return <SessionWorkTimelineContent {...view} history={history} onRetry={retry} lifetime={lifetime} />;
});

export const SessionWorkTimelineContent = React.memo(function SessionWorkTimelineContent(props: Readonly<{
    lead: HappierWorkTimelineActor;
    history: SessionWorkTimelineHistory | null;
    onRetry: () => void;
    lifetime?: ServerAccountScopeLifetime | null;
    serverId: string | null;
    /** The lead still has work under it, so its line runs to now. */
    live: boolean;
    projection: WorkProjection;
    size: HappierWorkTimelineSize;
    onOpenItem: (item: WorkItem) => void;
    canOpenItem?: (item: WorkItem) => boolean;
    readWorkflowRunPress?: (runId: string, title: string) => () => void;
    /** It has its place for itself: the bar stays, the lines scroll under it. Else the page it stands in scrolls. */
    fills?: boolean;
    /** Room at the end for what stands over it. */
    endSpace?: number;
}>) {
    const { canOpenItem, history, lead, onOpenItem, projection, readWorkflowRunPress, serverId } = props;
    const router = useRouter();
    const onOpenMessage = React.useCallback((locator: SessionWorkTimelineLocatorV1) => {
        router.push(buildScopedSessionRouteHref({ sessionId: locator.sessionId, serverId, messageId: locator.messageId }) as never);
    }, [router, serverId]);
    const theme = useWorkTheme();
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const [followed, setFollowed] = React.useState<string | null>(null);
    const [groupKey, setGroupKey] = React.useState<string | null>(null);
    const [showsMessages, setShowsMessages] = React.useState(true);
    const [opened, setOpened] = React.useState<ReadonlySet<string>>(() => new Set());
    const { theme: appTheme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const itemByKey = React.useMemo(() => new Map([
        ...projection.sessions, ...projection.archivedSessions, ...projection.workflows, ...projection.backgroundRuns, ...projection.agents,
    ].map((item) => [item.key, item] as const)), [projection]);
    const told = React.useMemo(() => projectSessionWorkTimeline({ active: true, lead, projection, history }), [history, lead, projection]);
    const input = React.useMemo(() => {
        if (told === null || width === 0 || props.size === 'phone') return told;
        const apart = new Set(told.branches.flatMap(({ key }) => { const item = itemByKey.get(key); return item && needsOwnLine(item) ? [key] : []; }));
        return { ...told, fold: { columns: readHappierWorkTimelineRoom(width), apart } };
    }, [itemByKey, props.size, told, width]);
    const whole = React.useMemo(() => input ? buildHappierWorkTimeline(input) : null, [input]);
    const branchByKey = React.useMemo(() => new Map(input?.branches.map(branch => [branch.key, branch] as const)), [input]);
    // Whose line a phone opens with stays, also when others are heard of later.
    const news = React.useRef<string | null>(null);
    const oneBranch = props.size === 'phone' && (whole?.lines.length ?? 0) > 2;
    if (oneBranch && input && (news.current === null || !branchByKey.has(news.current))) news.current = readNews(input);
    const group = groupKey === null ? null : whole?.lines.find(({ key, members }) => key === groupKey && members.length > 1) ?? null;
    const shownFollowed = followed !== null && branchByKey.has(followed) ? followed : oneBranch ? news.current : null;
    const timeline = React.useMemo(() => {
        if (!input || !whole) return null;
        const shown = showsMessages ? input : { ...input, events: input.events.filter(({ kind }) => kind !== 'exchange') };
        if (group) return buildHappierWorkTimeline({ ...focusHappierWorkTimeline(shown, new Set([lead.key, ...group.members.map(({ key }) => key)])), separate: true });
        if (!oneBranch || shownFollowed === null) return showsMessages ? whole : buildHappierWorkTimeline(shown);
        const line = whole.lines.find(({ members }) => members.some(({ key }) => key === shownFollowed));
        const branch = new Set(line?.members.map(({ key }) => key) ?? [shownFollowed]);
        return buildHappierWorkTimeline(focusHappierWorkTimeline(shown,
            new Set([lead.key, ...branch, ...input.branches.flatMap(({ key, starterKey }) => starterKey !== null && branch.has(starterKey) ? [key] : [])])));
    }, [group, input, lead.key, oneBranch, showsMessages, shownFollowed, whole]);
    // A helper handed over, or the Session a Run came back to, is no longer in this Work; its own title still names it.
    const outsideWork = React.useMemo(() => {
        if (!serverId) return [];
        const returns = new Set(told?.branches.flatMap(({ end }) => end.kind === 'returned' ? [end.recipientKey] : []));
        const members = history?.kind === 'ready'
            ? history.pages.flatMap(page => page.members.map(({ sessionId }) => `session:${sessionId}`)) : [];
        return [...new Set([...returns, ...members])].flatMap(key => key === lead.key || itemByKey.get(key)?.title ? [] : [{
            key, sessionId: key.slice('session:'.length), serverId, isReturn: returns.has(key) && !itemByKey.has(key),
        }]);
    }, [history, itemByKey, lead.key, serverId, told]);
    useSessionContentDemand(outsideWork, { tag: 'sessionWork.timeline', hydrate: 'unsettled', contentDemand: 'list-display', active: props.lifetime != null });
    const outsideTitles = useSessionDisplayNameProjections(outsideWork, projectSessionDisplayTitle);
    const missingReturnRunIds = React.useMemo(() => [...(told?.workflowReturns ?? [])].flatMap(([key, { runId }]) =>
        itemByKey.get(key)?.title ? [] : [runId]), [itemByKey, told]);
    const returnRuns = useWorkflowRunWindow(exactWorkflowRunWindowId(missingReturnRunIds), {
        accountLifetime: props.lifetime,
        enabled: props.lifetime != null && missingReturnRunIds.length > 0,
        readMode: 'complete',
        includeFailureDetails: false,
    });
    const returnRunNames = React.useMemo(() => new Map(returnRuns.rows.map(row => [
        `run:${row.id}`, formatWorkflowRunRowTitle(row),
    ])), [returnRuns.rows]);
    const { outsideNames, returnActors } = React.useMemo(() => {
        const outsideNames = new Map<string, string>();
        const returnActors = new Map<string, HappierWorkTimelineActor>();
        for (const [index, { key, isReturn }] of outsideWork.entries()) {
            const title = outsideTitles[index] || t('session.untitled');
            outsideNames.set(key, title);
            if (isReturn) returnActors.set(key, { key, title, agentId: null, startedAtMs: null });
        }
        return { outsideNames, returnActors };
    }, [outsideTitles, outsideWork]);
    const nameOf = React.useCallback((key: string) => key === '' ? ''
        : (key === lead.key ? lead.title : itemByKey.get(key)?.title || returnRunNames.get(key) || outsideNames.get(key)) || (told?.workflowReturns?.has(key) ? formatWorkflowRunRowTitle(null) : t('session.untitled')),
    [itemByKey, lead, outsideNames, returnRunNames, told]);
    // The Home tells that a person wrote, not who. Where nobody else takes part it was the reader.
    const written = React.useMemo(() => [...new Set(input?.events.flatMap(event => event.kind === 'person_step' ? [event.branchKey] : []))], [input]);
    const mine = useStorage(useShallow(state => written.filter(key => {
        const source = readSessionRelationRecord(state.sessions, key.slice('session:'.length), serverId, state.sessionListRowsByServerId);
        return source !== undefined && readSessionPresentationRecord(source).hasOtherNamedCollaborator === false;
    })));
    const onlyMine = React.useMemo(() => new Set(mine), [mine]);
    // The day is said where it changes; the lines under it need only the clock.
    const formatTime = React.useCallback((atMs: number, previousAtMs: number | null) => formatMoment(atMs,
        previousAtMs !== null && new Date(previousAtMs).toDateString() === new Date(atMs).toDateString() ? atMs : Date.now()), []);
    // A line of many is named by its first and how many more.
    const nameMembers = React.useCallback((members: readonly { key: string }[]) => members.length < 2 ? members.map(({ key }) => marked(nameOf(key)))
        : [marked(nameOf(members[0]!.key)), t('sessionWork.board.more', { count: String(members.length - 1) })], [nameOf]);
    const describe = React.useCallback((item: TimelineItem): HappierWorkTimelineWords => {
        switch (item.kind) {
            case 'lead_started': return { title: readNames(t('sessionWork.timeline.began', { names: marked(nameOf(lead.key)) })), strong: true };
            case 'started': {
                const names = joinList(item.lines.flatMap(({ members }) => nameMembers(members)));
                return { title: readNames(item.starterKey === null || nameOf(item.starterKey) === ''
                    ? t('sessionWork.timeline.began', { names })
                    : t('sessionWork.timeline.beganWith', { starter: marked(nameOf(item.starterKey)), names })) };
            }
            case 'finished': {
                const { members, returnToKey } = item.line;
                const failed = members.map(({ key }) => itemByKey.get(key)).filter((work) => work !== undefined && isWorkStatusFailure(work.status));
                const name = joinList(failed.length > 0 ? failed.map((work) => marked(work!.title)) : nameMembers(members));
                if (failed.length > 0) return { title: readNames(t('sessionWork.timeline.noResult', { name })), detail: joinHappierFacts(...failed[0]!.facts) || null };
                if (returnToKey === null && members.every(({ key }) => itemByKey.get(key)?.status.glyph === 'pause')) return { title: readNames(t('sessionWork.timeline.wasStopped', { name })) };
                const ending = members.length === 1 ? members[0]?.end : undefined;
                if (returnToKey !== null && ending?.kind === 'returned' && ending.messageKind === 'answer') {
                    return { title: readNames(t('sessionWork.timeline.answered', { sender: name, recipient: marked(nameOf(returnToKey)) })) };
                }
                return { title: readNames(returnToKey === null ? t('sessionWork.timeline.finished', { name })
                    : t('sessionWork.timeline.cameBack', { name, recipient: marked(nameOf(returnToKey)) })) };
            }
            case 'now': {
                const members = item.line?.members ?? [];
                const work = members.length === 1 ? itemByKey.get(members[0]!.key) : undefined;
                return {
                    title: item.line === null ? [{ name: nameOf(lead.key) }] : readNames(joinList(nameMembers(members))),
                    detail: work ? joinHappierFacts(...work.facts) || null : null,
                    trailing: work ? <WorkTimelineEnd item={work} theme={theme} /> : null,
                    trailingWord: work ? readEndWord(work) : null,
                };
            }
            case 'event': {
                if (item.event.kind !== 'others') return describeEvent(item.event, nameOf, onlyMine);
                const { items } = item.event;
                const count = items.length;
                const expanded = opened.has(item.key);
                return {
                    title: [items.every(other => other.kind === 'event' && other.event.kind === 'exchange') ? t('sessionWork.timeline.messagesBetween', { count }) : t('sessionWork.timeline.thingsBetween', { count })],
                    expanded,
                    trailing: <Icon name={expanded ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.secondaryText} />,
                    below: expanded ? <View style={styles.others}>{items.map((other, index) => (
                        <View key={other.key} style={styles.other}>
                            <Text variant="meta" style={styles.quiet}>{other.atMs === null ? '—' : formatTime(other.atMs, items[index - 1]?.atMs ?? item.atMs)}</Text>
                            <Text variant="meta" style={[styles.quiet, styles.otherWords]}>{describe(other).title.map((part, at) => typeof part === 'string' ? part
                                : <Text key={at} variant="meta" style={styles.name}>{part.name}</Text>)}</Text>
                        </View>
                    ))}</View> : undefined,
                };
            }
        }
    }, [formatTime, itemByKey, lead, nameMembers, nameOf, onlyMine, opened, theme]);
    const readPress = React.useCallback((item: TimelineItem) => {
        if (item.kind === 'event' && (item.event.kind === 'exchange' || item.event.kind === 'notice')) {
            const locator = item.event.open;
            return locator ? () => onOpenMessage(locator) : undefined;
        }
        if (item.kind === 'event' && item.event.kind === 'others') return () => setOpened((current) => {
            const next = new Set(current);
            if (!next.delete(item.key)) next.add(item.key);
            return next;
        });
        const together = item.kind === 'started' ? item.lines.find(({ members }) => members.length > 1) : item.kind === 'now' && (item.line?.members.length ?? 0) > 1 ? item.line : null;
        if (together) return () => setGroupKey(together.key);
        const line = item.kind === 'finished' || item.kind === 'now' ? item.line : item.kind === 'started' && item.lines.length === 1 ? item.lines[0]! : null;
        const key = item.kind === 'event' && (item.event.kind === 'interruption' || item.event.kind === 'resumed') ? item.event.branchKey
            : line?.members.length === 1 ? line.members[0]!.key : undefined;
        if (key === undefined) return;
        const work = itemByKey.get(key);
        if (work) return canOpenItem?.(work) !== false ? () => onOpenItem(work) : undefined;
        const returned = told?.workflowReturns?.get(key);
        if (returned) return readWorkflowRunPress?.(returned.runId, nameOf(key));
    }, [canOpenItem, itemByKey, nameOf, onOpenItem, onOpenMessage, readWorkflowRunPress, told]);
    const renderMark = React.useCallback((agentId: string | null, size: number, actor: HappierWorkTimelineActor) => {
        const work = itemByKey.get(actor.key);
        const historical = history?.kind === 'ready' && actor.key.startsWith('session:');
        return <AgentMarkGlyph agentId={agentId ?? (historical ? null : work?.agentId ?? null)}
            iconName={work && !historical ? presentWorkItem(work).iconName : undefined} size={size} />;
    }, [history, itemByKey]);
    const readOffstage = React.useCallback((key: string) => returnActors.get(key) ?? branchByKey.get(key) ?? null, [branchByKey, returnActors]);
    const marks = React.useMemo(() => input ? readMarks(input) : [], [input]);
    const scrollRef = React.useRef<ScrollView>(null);
    // While it goes on, now is what one came to see: the end stays in view as helpers arrive, until the reader looks back.
    const looksBack = React.useRef(false);
    const scrolled = React.useRef({ y: 0, height: 0 });
    const onScroll = React.useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        const next = { y: nativeEvent.contentOffset.y, height: nativeEvent.contentSize.height };
        if (next.y < scrolled.current.y && next.height >= scrolled.current.height) looksBack.current = true;
        scrolled.current = next;
    }, []);
    if (history?.kind === 'unavailable') {
        return <SurfaceStateCard testID="session-work-timeline-error" kind="error" size="line" title={t('sessionWork.timeline.loadFailed')}
            action={{ label: t('common.retry'), onPress: props.onRetry }} />;
    }
    if (!timeline || !whole || !input) return <SurfaceStateCard testID="session-work-timeline-loading" kind="loading" size="line" title={t('common.loading')} />;
    // Nobody to tell apart: one helper is out and back again. A phone's lead branches off once; whoever that one began comes with it.
    const names = whole.lines.length < 2 ? [] : oneBranch ? whole.lines.filter(({ depth }) => (depth ?? 1) === 1) : whole.lines;
    const lineName = ({ key, members }: (typeof names)[number]) => members.length > 1 ? `${nameOf(key)} +${members.length - 1}` : nameOf(key);
    const bar = (
        <SessionWorkTimelineBar size={props.size} marks={marks} followed={shownFollowed}
            names={names.map(line => ({ key: line.key, label: lineName(line), icon: renderMark(line.members[0]!.agentId, 13, line.members[0]!) }))}
            onFollow={key => setFollowed(current => current === key && !oneBranch ? null : key)}
            group={group ? { name: lineName(group), close: () => setGroupKey(null) } : null}
            messages={input.events.some(({ kind }) => kind === 'exchange') ? { shown: showsMessages, toggle: () => setShowsMessages(shown => !shown) } : null} />
    );
    const lines = (
        <View onLayout={onLayout} testID="session-work-timeline-scope">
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
                    highlightKey={group || oneBranch ? null : shownFollowed}
                    readOffstage={group || oneBranch || returnActors.size > 0 ? readOffstage : undefined}
                    reducedMotion={reducedMotion}
                    choiceKey={[shownFollowed, group?.key, showsMessages].join()}
                    accessibilityLabel={t('sessionWork.view.timeline')}
                    testIDPrefix="session-work-timeline"
                    theme={theme}
                    host={WORK_HOST}
                />
            ) : null}
        </View>
    );
    if (!props.fills) return <View><View style={styles.pinned}>{bar}</View>{lines}</View>;
    return (
        <View style={styles.fills}>
            <View style={styles.inset}>{bar}</View>
            {/* A press may open something in place: what one reads must not move away. */}
            <View style={styles.fills} onStartShouldSetResponderCapture={() => { looksBack.current = true; return false; }}>
                <ScrollView ref={scrollRef} style={styles.fills} contentContainerStyle={[styles.inset, { paddingBottom: props.endSpace ?? 24 }]} testID="session-work-timeline-scroll"
                    onScroll={onScroll} scrollEventThrottle={32}
                    onContentSizeChange={() => {
                        if (props.live && width > 0 && !looksBack.current) scrollRef.current?.scrollToEnd({ animated: false });
                    }}>
                    {lines}
                </ScrollView>
                <ScrollEdgeFades color={appTheme.colors.surface.base} size={6} edges={{ top: true }} />
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    fills: { flex: 1, minHeight: 0 },
    inset: { paddingHorizontal: theme.space.s16 },
    pinned: { ...(Platform.OS === 'web' ? { position: 'sticky' as 'absolute', top: 0 } : {}), zIndex: 6, backgroundColor: theme.colors.surface.base },
    end: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    others: { paddingBottom: theme.space.s8, gap: theme.space.s2 },
    other: { flexDirection: 'row', gap: 10 },
    otherWords: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    name: { color: theme.colors.text.primary },
}));
