import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, PieceMark, PiecePicture, type PieceGroup, type PiecePictureGroup } from '@happier-dev/plugin-ui/presentation';

import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useOpenAppSection } from '@/components/appShell/workspace/destinationRoute';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useSessionDoing } from '@/components/sessions/work/useSessionDoing';
import { SessionQuestionCard } from '@/components/sessions/work/WorkSessionQuestion';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { PieceGroupBoard, type PieceGroupBoardPart } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeviceType } from '@/utils/platform/responsive';
import { startOfLocalDayMs } from '@/utils/time/localDay';

import type { AssignmentWorkEntry, AssignmentWorkPeriod } from '../library/assignmentRunsToday';
import { describeWorkflowRunProgress } from '../presentation/workflowRunProgress';
import type { WorkflowAssignmentPiece } from './WorkflowAssignmentPiecePane';

/** What came in over the period, as its words, its hours or days, and the Board every other work has. */
export function WorkflowAssignmentWorkView({ work, period, onPeriod, onOpenBeside, notice }: Readonly<{
    work: Readonly<{ entries: readonly AssignmentWorkEntry[]; done: number }> | null;
    period: AssignmentWorkPeriod;
    onPeriod: (period: AssignmentWorkPeriod) => void;
    /** Shows a card's Session or Run beside the Board, where the page has the room. */
    onOpenBeside?: (piece: WorkflowAssignmentPiece) => void;
    /** Why it can't be read, or that it is being read. */
    notice: React.ReactNode;
}>): React.ReactElement {
    const phone = useDeviceType() === 'phone';
    const theme = useWorkTheme();
    const openSection = useOpenAppSection();
    const locale = usePreferredLanguage();
    const hasRoomBeside = useDetailsPaneAvailable();
    const open = React.useCallback((entry: AssignmentWorkEntry) => {
        const piece = hasRoomBeside ? readPieceBeside(entry) : null;
        if (piece !== null && onOpenBeside !== undefined) onOpenBeside(piece);
        else openSection(entry.href);
    }, [hasRoomBeside, onOpenBeside, openSection]);
    const format = React.useMemo(() => {
        const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
        const dayAndTime = new Intl.DateTimeFormat(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
        return {
            // An hour with AM or PM needs no minutes, and fits under its marks.
            hour: time.resolvedOptions().hour12 ? new Intl.DateTimeFormat(locale, { hour: 'numeric' }) : time,
            day: new Intl.DateTimeFormat(locale, { weekday: 'short' }),
            wholeDay: new Intl.DateTimeFormat(locale, { weekday: 'long' }),
            at: (atMs: number, today: number) => (atMs >= today ? time : dayAndTime).format(atMs),
        };
    }, [locale]);
    const today = startOfLocalDayMs(Date.now());

    // What waits for the person, works or waits stands in the order it came; what is done, the last one first.
    const entries = React.useMemo(() => [...work?.entries ?? []].sort((left, right) =>
        left.group === 'done' && right.group === 'done' ? right.at - left.at : left.at - right.at), [work]);
    const byKey = React.useMemo(() => new Map(entries.map(entry => [entry.key, entry])), [entries]);
    const times = React.useMemo((): readonly PiecePictureGroup[] => {
        const marks = new Map<number, AssignmentWorkEntry[]>();
        for (const entry of [...work?.entries ?? []].sort((left, right) => left.at - right.at)) {
            const start = period === 'week' ? startOfLocalDayMs(entry.at) : startOfHourMs(entry.at);
            const found = marks.get(start);
            if (found) found.push(entry);
            else marks.set(start, [entry]);
        }
        return [...marks].map(([start, own]) => ({
            key: String(start), title: (period === 'week' ? format.day : format.hour).format(start), summary: '', progress: 'now',
            marks: own.map(entry => ({ key: entry.key, state: entry.group, step: 0 })),
        }));
    }, [format, period, work]);
    const describe = React.useCallback((key: string) => {
        const entry = byKey.get(key);
        return entry ? { title: entry.title, state: describePieceGroup(entry.group), detail: format.at(entry.at, today) } : { title: '', state: '' };
    }, [byKey, format, today]);
    const openMark = React.useCallback((key: string) => {
        const entry = byKey.get(key);
        if (entry) open(entry);
    }, [byKey, open]);

    // The week's earlier days lie on a stack each; what was done today stays to be read.
    const stacksDone = React.useCallback((entry: AssignmentWorkEntry) => entry.at < today, [today]);
    const partOf = React.useCallback((entry: AssignmentWorkEntry): PieceGroupBoardPart | null => {
        if (entry.group !== 'done' || !stacksDone(entry)) return null;
        const day = startOfLocalDayMs(entry.at);
        return { key: String(day), title: day === startOfLocalDayMs(today - 1) ? t('sessionHistory.yesterday') : format.wholeDay.format(day) };
    }, [format, stacksDone, today]);
    const anatomy = React.useMemo((): CollectionAnatomy<AssignmentWorkEntry> => ({
        glyph: entry => <PieceMark state={entry.group} size={15} theme={theme} />,
        columnTitles: { title: t('sessionWork.title') },
        title: entry => entry.title,
        titleQuiet: entry => entry.group === 'done',
        accessibilityLabel: entry => [entry.title, describePieceGroup(entry.group), format.at(entry.at, today)].join(', '),
        card: {
            age: entry => <Text variant="meta" style={styles.quiet}>{format.at(entry.at, today)}</Text>,
            facts: entry => entry.worker === null && entry.group !== 'working' && readOutcome(entry) === null ? null : <WorkerLine entry={entry} />,
        },
    }), [format, theme, today]);
    const asking = React.useMemo(() => entries.flatMap(entry => entry.group === 'needs_you' && entry.worker !== null ? [{ entry, worker: entry.worker }] : []), [entries]);
    const questions = React.useMemo(() => asking.length === 0 ? null : <View style={styles.asking}>{asking.map(({ entry, worker }) =>
        <SessionQuestionCard key={entry.key} besidePrimary={!phone} serverId={worker.serverId} onOpen={() => open(entry)}
            item={{ key: entry.key, title: entry.title, open: { kind: 'session', sessionId: worker.sessionId }, status: { word: describePieceGroup('needs_you') } }} />)}</View>,
    [asking, open, phone]);
    // On a phone what asks stands over the groups: no card says it a second time.
    const gathered = React.useMemo(() => phone || questions === null ? undefined
        : [{ column: 'needs_you' as const, keys: new Set(asking.map(({ entry }) => entry.key)), content: questions }], [asking, phone, questions]);
    const onBoard = React.useMemo(() => phone && questions !== null ? entries.filter(({ group, worker }) => group !== 'needs_you' || worker === null) : entries, [entries, phone, questions]);

    const headline = work && t(period === 'today' ? 'workflows.page.assignmentToday' : 'workflows.page.assignmentWeek', { admitted: work.entries.length, done: work.done });
    return <View style={styles.page}>
        <View style={phone ? styles.headPhone : styles.head}>
            <View style={phone ? styles.numbersPhone : styles.numbers}>
                {headline === null ? null : <Text variant="title" accessibilityRole="header" accessibilityLiveRegion="polite" testID="workflow-assignment-today" style={styles.headline}>
                    {headline.split(/(\d+)/).map((words, at) => at % 2 === 1 ? <Text key={at} variant="title" style={styles.number}>{words}</Text> : words)}
                </Text>}
                <View style={phone ? null : styles.period}>
                    <SegmentedTabBar<AssignmentWorkPeriod> tabs={[{ id: 'today', label: t('usage.today') }, { id: 'week', label: t('usage.summary.thisWeek') }]}
                        activeTabId={period} onSelectTab={onPeriod} testIDPrefix="workflow-work-period" segmentSizing={phone ? 'equal' : 'content'} />
                </View>
            </View>
            {headline === null || times.length === 0 ? null : <View style={phone ? null : styles.picture}>
                <PiecePicture theme={theme} groups={times} times={period === 'week' ? 'days' : 'hours'} describe={describe} onOpen={openMark}
                    accessibilityLabel={headline} emptyLabel={headline} testID="workflow-work-picture" />
            </View>}
        </View>
        {notice}
        {work === null ? null : <>
            {phone ? questions : null}
            <View style={phone ? styles.boardPhone : styles.board}>
                <PieceGroupBoard entries={onBoard} layout={phone ? 'tabs' : 'columns'} anatomy={anatomy} partOf={partOf} stacksDone={stacksDone}
                    readAtMs={readAtMs} gathered={gathered} emptyTabs={EMPTY_TABS} onOpen={open} testID="workflow-work-board" />
            </View>
        </>}
    </View>;
}

/** The groups an issue goes through keep their tab on a phone. Who needs the person stands over them. */
const EMPTY_TABS: readonly PieceGroup[] = ['working', 'waiting', 'ready_for_review', 'done'];

const readAtMs = (entry: AssignmentWorkEntry) => entry.at;

function startOfHourMs(atMs: number): number {
    const hour = new Date(atMs);
    hour.setMinutes(0, 0, 0);
    return hour.getTime();
}

/** As from a Session's Work: a Session and a Run open beside the Board, a Task on its own page. */
function readPieceBeside({ href, run, task, worker }: AssignmentWorkEntry): WorkflowAssignmentPiece | null {
    if (worker !== null && href === buildScopedSessionRouteHref(worker)) return { kind: 'session', id: worker.sessionId };
    return task === null ? { kind: 'run', id: run.id } : null;
}

/** What came out of it: the pull request its Task names, else the report's first line. */
function readOutcome({ report, task }: AssignmentWorkEntry): string | null {
    const url = task?.handoff?.prRef.url;
    if (url !== undefined) return [t('sessionsList.library.pullRequest'), /\/(\d+)\/?$/.exec(url)?.[1]].filter(Boolean).join(' ');
    return report?.split('\n').map(line => line.trim()).find(Boolean) ?? null;
}

/** Who is on it, and what it does now or what came out of it. */
function WorkerLine({ entry }: Readonly<{ entry: AssignmentWorkEntry }>) {
    const { worker } = entry;
    const working = entry.group === 'working';
    const agentId = useSessionSelector(worker?.sessionId ?? '', worker?.serverId, session => session ? readSessionPresentationAgentId(session) : null);
    const doing = useSessionDoing(working ? worker : null);
    // Until the Run has given the work to somebody, its own steps say how far it is.
    const line = working ? doing ?? (entry.task === null ? describeWorkflowRunProgress(entry.run.stepProgress) : null) : readOutcome(entry);
    return <>
        {worker === null ? null : <View style={working ? null : styles.standsBack}><AgentMarkGlyph agentId={agentId ?? null} size={14} /></View>}
        {line ? <Text variant="meta" numberOfLines={2} style={styles.line}>{line}</Text> : null}
    </>;
}

const styles = StyleSheet.create(theme => ({
    page: { flexGrow: 1, minWidth: 0, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    head: { flexDirection: 'row', alignItems: 'flex-end', gap: 40, paddingTop: theme.space.s32, paddingBottom: theme.space.s20 },
    headPhone: { gap: theme.space.s16, paddingTop: theme.space.s16, paddingBottom: theme.space.s16 },
    numbers: { flexShrink: 0, gap: 14 },
    numbersPhone: { gap: 14 },
    headline: { fontSize: 21, lineHeight: 28, letterSpacing: -0.3, color: theme.colors.text.secondary },
    /** The figures lead the line; the words around them stay a page's title. */
    number: { fontSize: 34, letterSpacing: -1.1, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    period: { alignSelf: 'flex-start' },
    picture: { flex: 1, minWidth: 0 },
    // The Board stands in from the page's text by less than the page does: its columns end at the page's edges.
    board: { flexGrow: 1, marginHorizontal: theme.space.s16 - HAPPIER_PAGE_METRICS.pageTextInsetPx },
    // The groups' own row and cards stand in from their edges; on a phone they begin where the page's text does.
    boardPhone: { marginTop: theme.space.s24, marginHorizontal: -theme.space.s16, gap: 14 },
    asking: { gap: 12 },
    quiet: { color: theme.colors.text.secondary },
    line: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    standsBack: { opacity: 0.5 },
}));
