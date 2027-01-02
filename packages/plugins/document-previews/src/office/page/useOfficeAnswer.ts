import { useCallback, useEffect, useRef, useState } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { officePlaceKey, type OfficePlace, type OfficeSource } from '../address.js';
import { OfficeInspectResultSchema, OfficeSettleResultSchema, type OfficeChange, type OfficeInspectResult, type OfficeSettleResult } from '../contracts.js';
import { OFFICE_ACTION_REFS } from '../officeActionIds.js';
import { openOfficePlace } from './openOfficePlace.js';
import type { OfficeMark } from '../viewer/adapter.js';
import type { useOfficeDocument } from './useOfficeDocument.js';

type Entry = Extract<OfficeInspectResult, { kind: 'review_group' }>['changes'][number];
/** One place of the answer. `delta` holds its old and new words, as far as its `change` could be read. */
export type OfficeAnswerEntry = Entry & Readonly<{ change?: OfficeChange; delta?: OfficeChange['changes'][number]; earlierVersionGone?: boolean }>;
type SettledFile = Extract<OfficeSettleResult, { kind: 'settled_group' }>['files'][number];
type Group = Readonly<{
    id: string;
    entries: readonly Entry[];
    /** How many files of the answer could not be read; they are never named. */
    unread: number;
}>;
type Kind = 'undo' | 'keep';
type Changes = Readonly<Record<string, OfficeChange>>;

/** What one press did when a file was left: shown until the person lets it be. */
export type OfficeAnswerOutcome = Readonly<{
    groupId: string;
    kind: Kind;
    done: number;
    left: readonly Exclude<SettledFile, { status: 'done' }>[];
    /** The files of the answer, to tell two of the same name apart. */
    files: readonly OfficeSource[];
    /** Where the first named file that was left is opened. */
    entry?: Entry;
    again: boolean;
    /** The last press got no answer. */
    failed?: true;
}>;

export function fileKey(source: OfficeSource): string {
    return JSON.stringify(source.kind === 'artifact' ? [source.artifactId] : [source.machineId, source.workspaceId, source.path]);
}

function severalFiles(group: Omit<Group, 'id'> | undefined): readonly Entry[] | null {
    return group && new Set(group.entries.map(entry => fileKey(entry.source))).size + group.unread > 1 ? group.entries : null;
}

/** What an entry did, as its change tells it: the entries of one change stand in its own order. */
function deltaOf(entries: readonly Entry[], entry: Entry, change: OfficeChange | undefined) {
    return change?.changes[entries.filter(other => other.changeId === entry.changeId).indexOf(entry)];
}

/** What the answer did in one file before the change that waits there, the newest first. */
function earlierMarks(entries: readonly Entry[] | null, changes: Changes, file: string | undefined, changeId: string, here?: Entry): readonly OfficeMark[] {
    const before = (entries ?? []).filter(entry => fileKey(entry.source) === file && entry.changeId !== changeId);
    return [...new Set(before.map(entry => entry.changeId))].reverse().flatMap((id): OfficeMark[] => {
        const change = changes[id];
        const gone = change?.notices.includes('earlier_version_gone');
        return [
            ...before.filter(entry => entry.changeId === id).flatMap((entry): OfficeMark[] => {
                const delta = deltaOf(entries!, entry, change);
                return delta ? [{ ...delta, place: entry.place, ...gone && entry.place.format === 'docx' ? { before: null, beforeText: undefined } : {},
                    kind: 'change', current: entry === here }] : [];
            }),
            ...(change?.consequences ?? []).map(delta => ({ ...delta, kind: 'consequence' as const })),
        ];
    });
}

/** One Agent answer that changed several files, as the page of one of them shows and settles it. */
export function useOfficeAnswer({ host, surface, signal, office, source, opening, active, onDone }: Readonly<{
    host: Pick<PluginUiHostApi, 'executeAction' | 'activeComposer'>;
    surface: Pick<SurfaceContext, 'target' | 'accountScope'>;
    signal: AbortSignal;
    office: ReturnType<typeof useOfficeDocument>;
    source: OfficeSource | undefined;
    /** The place this page was opened at. */
    opening: Readonly<{ place: OfficePlace }> | null;
    /** Whether the person sees this page; it stays alive behind another file. */
    active: boolean;
    /** All files are settled: how many, or none when that had already happened elsewhere. `last`: the one file another try settled, and whether the page goes there now. */
    onDone(kind: Kind, files: number, last?: Readonly<{ name: string; leaving: boolean }>): void;
}>) {
    const { review } = office;
    const change = review?.state === 'prepared' ? review.change : undefined;
    const groupId = change?.groupId;
    const own = source && fileKey(source);
    const mine = (entry: Entry) => fileKey(entry.source) === own;
    const [groups, setGroups] = useState<Readonly<Record<string, Group>>>({});
    const newest = useRef(groups);
    const group = groupId ? groups[groupId] : undefined;
    const [at, setAt] = useState<Entry | null>(null);
    const [moving, setMoving] = useState(false);
    const [problem, setProblem] = useState<Readonly<{ name: string; words?: string }> | null>(null);
    const [outcome, setOutcome] = useState<OfficeAnswerOutcome | null>(null);
    const [settling, setSettling] = useState<Kind | null>(null);
    const settlingNow = useRef(false);
    /** The bar counts on over the answer it was pressed for until that is settled. */
    const keepGroup = (next: Group) => {
        newest.current = { ...newest.current, [next.id]: next };
        if (!settlingNow.current) setGroups(newest.current);
    };
    const seen = useRef(active);
    seen.current = active;

    const read = useCallback(async (id: string) => {
        const result = OfficeInspectResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.inspect, { groupId: id }, { signal }));
        return result.kind === 'review_group' ? { entries: result.changes, unread: result.unreadableFileCount } : { entries: [], unread: 0 };
    }, [host, signal]);

    /** The changes besides the one on this page, read once each for their words. */
    const words = useRef(new Map<string, Promise<OfficeChange | undefined>>());
    const [changes, setChanges] = useState<Changes>({});
    const readWords = (wanted: readonly Entry[], shown: string | undefined) => Promise.all([...new Set(wanted.map(entry => entry.changeId))].map(changeId => {
        if (changeId === shown) return undefined;
        const reading = words.current.get(changeId) ?? host.executeAction(OFFICE_ACTION_REFS.inspect, { changeId }, { signal }).then(value => {
            const result = OfficeInspectResultSchema.parse(value);
            const read = result.kind === 'review' ? result.change : undefined;
            if (read && !signal.aborted) setChanges(last => ({ ...last, [changeId]: read }));
            return read;
        // The place still says which change it is; the next list asks again.
        }).catch(() => { words.current.delete(changeId); return undefined; });
        words.current.set(changeId, reading);
        return reading;
    }));

    /** The document asks before it shows a change, so that its bar and its marks stand complete at once. */
    const readAnswer = async (next: OfficeChange & Readonly<{ groupId: string }>) => {
        const known = newest.current[next.groupId];
        const found = settlingNow.current && known ? known : await read(next.groupId).catch(() => null);
        // Without its other files the change is answered by itself, as one of a single file is.
        const answer = found ?? known ?? { entries: [], unread: 0 };
        // Other files are read when they are listed.
        const told = await readWords(answer.entries.filter(mine), next.changeId);
        if (signal.aborted) return [];
        keepGroup({ ...answer, id: next.groupId });
        return earlierMarks(severalFiles(answer), Object.fromEntries(told.flatMap(change => change ? [[change.changeId, change]] : [])), own, next.changeId);
    };

    const entries = severalFiles(group);
    /** Which of this file's drawn changes an entry is. */
    const drawn = (entry: Entry) => entry.changeId !== change?.changeId ? -1
        : (entries ?? []).filter(other => other.changeId === entry.changeId).indexOf(entry);
    const same = (left: Entry, right: Entry) => left.changeId === right.changeId && officePlaceKey(left.place) === officePlaceKey(right.place);
    const standing = entries && at ? entries.find(entry => same(entry, at)) : undefined;
    const here = entries ? standing ?? entries.find(entry => mine(entry) && drawn(entry) === review?.index) ?? entries.find(mine) : undefined;

    const arrived = useRef<typeof opening>(null);
    useEffect(() => {
        if (!entries || !opening || arrived.current === opening) return;
        arrived.current = opening;
        const entry = entries.find(entry => mine(entry) && officePlaceKey(entry.place) === officePlaceKey(opening.place));
        if (!entry) return;
        setAt(entry);
        // The page goes to its opening place by itself.
        if (drawn(entry) >= 0) void office.showChange(drawn(entry), { stays: true });
    });

    // Another file's page may have settled the answer while this one stood behind it.
    const behind = useRef(false);
    useEffect(() => {
        if (!active) { behind.current = true; return; }
        if (behind.current && entries && !settlingNow.current) void office.checkReview();
        behind.current = false;
    }, [active]);

    const goTo = async (entry: Entry) => {
        if (moving) return;
        setMoving(true);
        setProblem(null);
        try {
            if (!mine(entry)) await openOfficePlace({ host, surface, signal }, entry.source, entry.place);
            else {
                if (drawn(entry) >= 0) await office.showChange(drawn(entry));
                else await office.goTo(entry.place);
                setAt(entry);
            }
        } catch (error) {
            if (signal.aborted) return;
            const cause = isPluginError(error) ? error.data.failureCause : undefined;
            const refused = cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'restricted_machine';
            setProblem({ name: entry.name, ...refused && isPluginError(error) ? { words: error.message } : {} });
        } finally {
            setMoving(false);
        }
    };

    const settle = async (kind: Kind, before: OfficeAnswerOutcome | null) => {
        const id = before?.groupId ?? groupId;
        if (!id || settlingNow.current) return;
        settlingNow.current = true;
        setSettling(kind);
        setProblem(null);
        const known = newest.current[id] ?? { entries: [], unread: 0 };
        let next: OfficeAnswerOutcome | null = before;
        /** The one file another try settled, when it isn't the one on this page. */
        let last: Entry | undefined;
        /** What became of the file on this page; null when it was left as it is. */
        const run = async () => {
            if (before) next = { ...before, failed: true };
            const result = OfficeSettleResultSchema.parse(await host.executeAction(OFFICE_ACTION_REFS.settle, { groupId: id, operation: { kind } }, { signal }));
            if (result.kind !== 'settled_group') throw new Error();
            const now = await read(id).catch(() => known);
            keepGroup({ id, ...now });
            const open = now.entries;
            const left = result.files.filter(file => file.status !== 'done');
            const done = (before?.done ?? 0) + result.files.length - left.length;
            const named = left.flatMap(file => 'source' in file ? [fileKey(file.source)] : []);
            next = left.length === 0 ? null : { groupId: id, kind, done, left, again: before !== null,
                files: before?.files ?? known.entries.map(entry => entry.source),
                entry: [...open, ...known.entries].find(entry => named.includes(fileKey(entry.source))) };
            if (!next) {
                const file = before && result.files.length === 1 ? result.files[0] : undefined;
                const only = file && 'source' in file ? file : undefined;
                last = only && before?.entry && fileKey(before.entry.source) === fileKey(only.source) && !mine(before.entry) ? before.entry : undefined;
                if (!last) onDone(kind, result.files.length ? done : 0, only ? { name: only.name, leaving: false } : undefined);
            }
            if (result.files.length && open.some(mine)) return null;
            const remains = result.files.some(file => file.status === 'done' && fileKey(file.source) === own && file.previousPictureMayRemain);
            return kind === 'undo' ? { kind: 'undone' as const } : { kind: 'kept' as const, ...remains ? { previousPictureMayRemain: true as const } : {} };
        };
        try {
            if (review) await office.settleAnswer(kind, run);
            else await run();
        } catch {
            // Said by what stands there; `run` has noted it.
        } finally {
            settlingNow.current = false;
            setSettling(null);
            setGroups(newest.current);
            setOutcome(next);
        }
        if (!last || signal.aborted) return;
        // Whoever looks at something else by now stays there.
        const leaving = seen.current;
        // Said first: this page can be gone once the other file stands in its place.
        onDone(kind, 1, { name: last.name, leaving });
        if (leaving) await openOfficePlace({ host, surface, signal }, last.source, last.place).catch(() => undefined);
    };

    const index = here && entries ? entries.indexOf(here) : -1;
    const places = entries?.map((entry): OfficeAnswerEntry => {
        const of = entry.changeId === change?.changeId ? change : changes[entry.changeId];
        return { ...entry, change: of, delta: deltaOf(entries, entry, of),
            earlierVersionGone: of?.notices.includes('earlier_version_gone') };
    });
    const earlier = change ? earlierMarks(entries, changes, own, change.changeId, here) : [];
    useEffect(() => { if (change) office.markEarlier(change.changeId, earlier); }, [change?.changeId, JSON.stringify(earlier)]);
    // A new change is answered first. The version from before is drawn first, too.
    const shownOutcome = outcome && !(review?.change && review.change.groupId !== outcome.groupId)
        && (settling !== null || !review?.busy) ? outcome : null;
    return {
        readAnswer,
        answer: places && here ? { entries: places, unread: group?.unread ?? 0, index, drawn: drawn(here) >= 0, moving } : null,
        problem,
        outcome: shownOutcome,
        settling,
        show: (index: number) => { const entry = entries?.[index]; if (entry) void goTo(entry); },
        readAllWords: () => { if (entries) void readWords(entries, change?.changeId); },
        settle: (kind: Kind) => settle(kind, null),
        again: async () => { if (outcome) await settle(outcome.kind, outcome); },
        openLeft: () => { if (outcome?.entry) void goTo(outcome.entry); },
        leave() {
            setOutcome(null);
            setProblem(null);
            // The file on this page was the one that changed: its own card would only say it again.
            if (review?.state === 'changed') void office.keep();
        },
    };
}
