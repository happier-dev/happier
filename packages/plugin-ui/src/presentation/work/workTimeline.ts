import type { HappierWorkTimelineItem } from './WorkTimelineView.js';

/** What a line said to another: it asked, answered or reported. A plain message has none. */
type HappierWorkTimelineMessageKind = 'ask' | 'answer' | 'report';

export type HappierWorkTimelineActor = Readonly<{
    key: string;
    title: string | null;
    agentId: string | null;
    startedAtMs: number | null;
}>;

export type HappierWorkTimelineEnd =
    | Readonly<{ kind: 'ongoing' }>
    | Readonly<{ kind: 'ended'; atMs: number | null }>
    | Readonly<{ kind: 'returned'; atMs: number | null; recipientKey: string; messageKind?: HappierWorkTimelineMessageKind }>;

export type HappierWorkTimelineBranch = HappierWorkTimelineActor & Readonly<{
    starterKey: string | null;
    /** Who it stands under now. Only where nobody knows its starter, and only to fold it with theirs: it is no claim that they began it. */
    underKey?: string;
    end: HappierWorkTimelineEnd;
}>;

type HappierWorkTimelinePoint = Readonly<{ key: string; atMs: number | null }>;

export type HappierWorkTimelineEvent<TOpen> = HappierWorkTimelinePoint & (
    | Readonly<{ kind: 'agent_changed'; branchKey: string; agentId: string; modelId: string | null }>
    | Readonly<{ kind: 'exchange'; senderKey: string; recipientKey: string; open: TOpen | null; messageKind?: HappierWorkTimelineMessageKind }>
    /** What the recipient was told about a line, not by whoever has it: nothing crosses from there. */
    | Readonly<{ kind: 'notice'; branchKey: string; recipientKey: string; about: 'quiet' | 'stopped' | 'no_result'; open: TOpen | null }>
    | Readonly<{ kind: 'person_step'; branchKey: string; step: 'input' | 'approval' | 'answer' | 'pause' | 'resume' | 'handover' }>
    /** Where a line stood still, and where it was seen going on. */
    | Readonly<{ kind: 'interruption'; branchKey: string; cause: 'stopped' | 'limit' | 'computer' | 'failed' }>
    | Readonly<{ kind: 'resumed'; branchKey: string }>
    /** What went on between those that aren't drawn, in one row ({@link focusHappierWorkTimeline}). */
    | Readonly<{ kind: 'others'; items: readonly HappierWorkTimelineItem<TOpen>[] }>
);

export type HappierWorkTimelineInput<TOpen> = Readonly<{
    lead: HappierWorkTimelineActor;
    branches: readonly HappierWorkTimelineBranch[];
    events: readonly HappierWorkTimelineEvent<TOpen>[];
    /** Each has a line of its own, also those that began together. */
    separate?: boolean;
    /**
     * Where more lines than this run beside each other, those with the same starter become one, whenever they began;
     * who has none that is known goes with those of whoever it stands under.
     * `apart` keeps its own line: who failed, waits for a person or stands at a limit is never hidden in one.
     */
    fold?: Readonly<{ columns: number; apart: ReadonlySet<string> }>;
}>;

export type HappierWorkTimelineLine = Readonly<{
    key: string;
    members: readonly HappierWorkTimelineBranch[];
    column: number;
    depth: number | null;
    startRow: number;
    endRow: number | null;
    startFromKey: string | null;
    returnToKey: string | null;
}>;

export type HappierWorkTimelineRow<TOpen> = Readonly<{
    atMs: number | null;
    events: readonly HappierWorkTimelineEvent<TOpen>[];
}>;

export type HappierWorkTimeline<TOpen> = Readonly<{
    lead: HappierWorkTimelineActor;
    leadStartRow: number;
    columnCount: number;
    rows: readonly HappierWorkTimelineRow<TOpen>[];
    lines: readonly HappierWorkTimelineLine[];
}>;

const minimumGroupSize = 8;

/** Those that began together, from one starter. With `apart` also those that began at different times, but for these. */
function groupStarts(branches: readonly HappierWorkTimelineBranch[], apart?: ReadonlySet<string>): HappierWorkTimelineBranch[][] {
    // Whoever began others keeps a line, so theirs have one to leave from.
    const homeOf = ({ starterKey, underKey }: HappierWorkTimelineBranch) => starterKey ?? (apart && underKey) ?? null;
    const starters = apart && new Set(branches.map(homeOf));
    const groups: HappierWorkTimelineBranch[][] = [];
    const byStarter = new Map<string, Map<number, HappierWorkTimelineBranch[]>>();
    for (const branch of branches) {
        const { startedAtMs } = branch;
        const homeKey = homeOf(branch);
        if (homeKey === null || startedAtMs === null || apart?.has(branch.key) || starters?.has(branch.key)) {
            groups.push([branch]);
            continue;
        }
        let byTime = byStarter.get(homeKey);
        if (!byTime) {
            byTime = new Map();
            byStarter.set(homeKey, byTime);
        }
        const time = apart ? 0 : startedAtMs;
        const group = byTime.get(time);
        if (group) group.push(branch);
        else {
            const members = [branch];
            byTime.set(time, members);
            groups.push(members);
        }
    }
    return groups.flatMap((group) => group.length >= minimumGroupSize
        ? [apart ? group.sort((left, right) => left.startedAtMs! - right.startedAtMs!) : group] : group.map((member) => [member]));
}

function readLineEnd(members: readonly HappierWorkTimelineBranch[]): HappierWorkTimelineEnd {
    const first = members[0]!.end;
    if (members.length === 1) return first;

    const ends = members.map(({ end }) => end);
    if (ends.some((end) => end.kind === 'ongoing')) return { kind: 'ongoing' };
    let latest: number | null = -Infinity;
    for (const end of ends) {
        if (end.kind === 'ongoing' || end.atMs === null) {
            latest = null;
            break;
        }
        latest = Math.max(latest, end.atMs);
    }
    if (first.kind === 'returned' && ends.every((end) => end.kind === 'returned' && end.recipientKey === first.recipientKey)) {
        return { kind: 'returned', atMs: latest, recipientKey: first.recipientKey };
    }
    return { kind: 'ended', atMs: latest };
}

function readBranchDepths(leadKey: string, branches: readonly HappierWorkTimelineBranch[]): ReadonlyMap<string, number> {
    const children = new Map<string, string[]>();
    for (const { key, starterKey } of branches) {
        if (starterKey === null) continue;
        const siblings = children.get(starterKey);
        if (siblings) siblings.push(key);
        else children.set(starterKey, [key]);
    }
    const depths = new Map([[leadKey, 0]]);
    // Map iteration visits each child added below, even when its start isn't dated.
    for (const [parent, depth] of depths) {
        for (const key of children.get(parent) ?? []) {
            if (!depths.has(key)) depths.set(key, depth + 1);
        }
    }
    return depths;
}

/**
 * The same job with the lead and only some of the others drawn. What one of them had to do with somebody else stays, and
 * what a person did; what the rest did between themselves folds into one row where it happened.
 */
export function focusHappierWorkTimeline<TOpen>(input: HappierWorkTimelineInput<TOpen>, shown: ReadonlySet<string>): HappierWorkTimelineInput<TOpen> {
    const drawn = (key: string) => key !== input.lead.key && shown.has(key);
    const isShown = (event: HappierWorkTimelineEvent<TOpen>): boolean => {
        if (event.kind === 'person_step' || event.kind === 'others') return true;
        if (event.kind === 'exchange') return drawn(event.senderKey) || drawn(event.recipientKey);
        return event.branchKey === input.lead.key || drawn(event.branchKey);
    };
    // `null` is something that is drawn: it ends the row of the others before it.
    const told: Readonly<{ at: number; item: HappierWorkTimelineItem<TOpen> | null }>[] = [];
    const depths = readBranchDepths(input.lead.key, input.branches);
    for (const branch of input.branches) {
        const { key, startedAtMs, starterKey, end } = branch;
        const visible = drawn(key);
        const line: HappierWorkTimelineLine = { key, members: [branch], column: 0, depth: depths.get(key) ?? null, startRow: 0, endRow: null,
            startFromKey: starterKey, returnToKey: end.kind === 'returned' ? end.recipientKey : null };
        told.push({ at: startedAtMs ?? -Infinity, item: visible ? null : { kind: 'started', key: `start:${key}`, atMs: startedAtMs, starterKey, lines: [line] } });
        if (end.kind !== 'ongoing') told.push({ at: end.atMs ?? Infinity, item: visible ? null : { kind: 'finished', key: `end:${key}`, atMs: end.atMs, line } });
    }
    for (const event of input.events) told.push({ at: event.atMs ?? Infinity, item: isShown(event) ? null : { kind: 'event', key: `event:${event.key}`, atMs: event.atMs, event } });
    told.sort((left, right) => left.at === right.at ? 0 : left.at - right.at);
    const others: HappierWorkTimelineEvent<TOpen>[] = [];
    let open: HappierWorkTimelineItem<TOpen>[] = [];
    const close = () => {
        const first = open[0];
        if (first) others.push({ kind: 'others', key: `others:${first.key}`, atMs: first.atMs, items: open });
        open = [];
    };
    for (const { item } of told) {
        if (item) open.push(item);
        else close();
    }
    close();
    return { ...input, branches: input.branches.filter(({ key }) => drawn(key)), events: [...input.events.filter(isShown), ...others] };
}

export function buildHappierWorkTimeline<TOpen>(input: HappierWorkTimelineInput<TOpen>): HappierWorkTimeline<TOpen> {
    const timeline = layOutTimeline(input, input.separate ? input.branches.map(branch => [branch]) : groupStarts(input.branches));
    return !input.fold || input.separate || timeline.columnCount <= input.fold.columns ? timeline
        : layOutTimeline(input, groupStarts(input.branches, input.fold.apart));
}

function layOutTimeline<TOpen>(input: HappierWorkTimelineInput<TOpen>, groups: readonly (readonly HappierWorkTimelineBranch[])[]): HappierWorkTimeline<TOpen> {
    type StagedLine = Omit<HappierWorkTimelineLine, 'column'>;
    type Row = { atMs: number | null; events: HappierWorkTimelineEvent<TOpen>[]; starts: StagedLine[] };
    const createRow = (atMs: number | null): Row => ({ atMs, events: [], starts: [] });
    const unknownStart = createRow(null);
    const unknownEnd = createRow(null);
    const dated = new Map<number, Row>();
    const rowAt = (atMs: number | null, unknown: Row): Row => {
        if (atMs === null) return unknown;
        let row = dated.get(atMs);
        if (!row) {
            row = createRow(atMs);
            dated.set(atMs, row);
        }
        return row;
    };

    const leadStart = rowAt(input.lead.startedAtMs, unknownStart);
    const depths = readBranchDepths(input.lead.key, input.branches);
    const staged = groups.map((members) => {
        const first = members[0]!;
        const end = readLineEnd(members);
        return {
            members, first, end,
            start: rowAt(first.startedAtMs, unknownStart),
            finish: end.kind === 'ongoing' ? null : rowAt(end.atMs, unknownEnd),
        };
    });
    for (const event of input.events) rowAt(event.atMs, unknownEnd).events.push(event);

    const rows = [
        ...(leadStart === unknownStart || staged.some(({ start }) => start === unknownStart) ? [unknownStart] : []),
        ...[...dated.entries()].sort(([a], [b]) => a - b).map(([, row]) => row),
        ...(unknownEnd.events.length > 0 || staged.some(({ finish }) => finish === unknownEnd) ? [unknownEnd] : []),
    ];
    const rowIndices = new Map(rows.map((row, index) => [row, index]));
    for (const { members, first, end, start, finish } of staged) {
        start.starts.push({
            key: first.key,
            members,
            depth: depths.get(first.key) ?? null,
            startRow: rowIndices.get(start)!,
            endRow: finish ? rowIndices.get(finish)! : null,
            // One line says who began it only where that holds for all of it.
            startFromKey: members.every(({ starterKey }) => starterKey === first.starterKey) ? first.starterKey : null,
            returnToKey: end.kind === 'returned' ? end.recipientKey : null,
        });
    }

    // Starts and finishes on a shared row remain separate lines. A column is available for the next row.
    const freeColumns: number[] = [];
    const releaseAfter = new Map<number, number[]>();
    const lines: HappierWorkTimelineLine[] = [];
    let columnCount = 1;
    rows.forEach((row, rowIndex) => {
        for (const start of row.starts) {
            const column = freeColumns.pop() ?? columnCount++;
            lines.push({ ...start, column });
            if (start.endRow !== null && rows[start.endRow]?.atMs !== null) {
                const release = releaseAfter.get(start.endRow);
                if (release) release.push(column);
                else releaseAfter.set(start.endRow, [column]);
            }
        }
        const released = releaseAfter.get(rowIndex);
        if (released) {
            freeColumns.push(...released);
            freeColumns.sort((a, b) => b - a);
        }
    });
    return {
        lead: input.lead,
        leadStartRow: rowIndices.get(leadStart)!,
        columnCount,
        rows: rows.map(({ atMs, events }) => ({ atMs, events })),
        lines,
    };
}
