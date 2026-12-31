import * as React from 'react';
import type { TodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

import { describePieceRefusal, moveOwnTask, putOwnTaskFirst } from './editOwnTask';
import { planOwnTaskStart, startOwnTasks, type GiveTo, type OwnTaskStart } from './giveOwnTasks';
import { readSelectedWorkStopTarget, type SelectedWorkStopTarget } from './selectedWorkStop';
import { useSessionWorkSources } from './sessionWorkSources';
import { readTaskPieceBases, type TaskPieceBasis } from './sessionWorkTaskItems';
import type { WorkPiece } from './workPieces';
import type { WorkItem } from './workProjection';
import { describeGoOnFailure, useWorkStops, type WorkStops } from './workStops';

export type WorkPieceVerb = 'again' | 'next' | 'accept' | 'give' | 'leave';
const VERBS = ['again', 'next', 'accept', 'give', 'leave'] as const;

/** Where a piece that was left out stood before, and the version leaving it out made. */
type Left = Readonly<{ state: TodoStateV1; version: number; held: boolean }>;

export type WorkPieceOutcome = Readonly<{
    verb: WorkPieceVerb | 'back';
    /** What came of it for each chosen piece; a skipped one never fitted, and of an unknown one nobody can say. */
    rows: readonly Readonly<{ key: string; title: string; status: 'ok' | 'failed' | 'unknown' | 'skipped'; word: string; why?: string }>[];
    /** What one Undo takes back, while it stands here. */
    left?: ReadonlyMap<string, Left>;
    /** The starts that were asked for: Try again asks for the same ones, so none happens twice. */
    starts?: ReadonlyMap<string, OwnTaskStart>;
    /** How many came back without whoever had them. */
    freed?: number;
}>;

export type WorkPieceVerbs = Readonly<{
    /** Only what fits at least one of them, with how many it fits. */
    offers: readonly Readonly<{ verb: WorkPieceVerb; applies: number }>[];
    busy: WorkPieceOutcome['verb'] | null;
    run: (verb: Exclude<WorkPieceVerb, 'give'>) => Promise<void>;
    /** Starts a new agent on each piece. Whoever works on one stops once the new one has it. */
    give: (to: GiveTo) => Promise<void>;
    /** The Agents that have the chosen pieces a new one can go on with. */
    holderAgentIds: ReadonlySet<string>;
    /** Once more for those that failed, as they stand now. */
    retry: (outcome: WorkPieceOutcome) => Promise<void>;
    /** Takes back everything that was left out. */
    undo: (outcome: WorkPieceOutcome) => Promise<void>;
}>;

/** Those on a piece that can go on again: failed, or stopped by somebody. */
function readRestartable({ failedHelpers, stoppedHelpers }: WorkStops, piece: WorkPiece): Readonly<{ failed: readonly string[]; stopped: readonly string[] }> {
    if (piece.group !== 'failed' && piece.group !== 'stopped') return { failed: [], stopped: [] };
    return {
        failed: piece.workerKeys.filter(key => {
            const helper = failedHelpers.get(key);
            return helper !== undefined && helper.outcome?.status !== 'pending' && helper.outcome?.status !== 'done';
        }),
        stopped: piece.workerKeys.filter(key => stoppedHelpers.some(helper => helper.key === key)),
    };
}

const GIVABLE: ReadonlySet<WorkPiece['group']> = new Set<WorkPiece['group']>(['can_start', 'failed', 'stopped', 'ready_for_review']);

/** Who has to stop before somebody else goes on; null where that can't be done, or would stop more than was chosen. */
function readHolderStops(piece: WorkPiece, stops: WorkStops, workers: readonly WorkItem[], pieces: readonly WorkPiece[], selection: ReadonlySet<string>): readonly SelectedWorkStopTarget[] | null {
    const { lead } = stops;
    if (!lead || piece.workerKeys.length === 0) return null;
    if (pieces.some(other => other.group === 'working' && !selection.has(other.key) && other.workerKeys.some(key => piece.workerKeys.includes(key)))) return null;
    const targets = piece.workerKeys.flatMap(key => {
        const worker = workers.find(item => item.key === key);
        return (worker && readSelectedWorkStopTarget(worker, lead)) ?? [];
    });
    return targets.length === piece.workerKeys.length ? targets : null;
}

/** What waits, failed or came back. Work somebody is on right now is stopped, not left out. */
const LEAVABLE: ReadonlySet<WorkPiece['group']> = new Set<WorkPiece['group']>(['waiting', 'can_start', 'failed', 'ready_for_review']);

function fits(verb: Exclude<WorkPieceOutcome['verb'], 'give'>, piece: WorkPiece, basis: TaskPieceBasis | undefined, stops: WorkStops, accountId: string | undefined): boolean {
    switch (verb) {
        case 'again': {
            if (basis?.state === 'canceled') return true;
            const { failed, stopped } = readRestartable(stops, piece);
            return failed.length + stopped.length > 0;
        }
        // Only what can start now can come next, and only the person's own Tasks have an order of theirs.
        case 'next': return piece.group === 'can_start' && basis !== undefined && basis.address.ownerAccountId === accountId;
        case 'accept': return piece.group === 'ready_for_review' && basis?.returnToAccept !== undefined;
        case 'leave': return basis?.state !== undefined && LEAVABLE.has(piece.group);
        case 'back': return basis?.state === 'canceled';
    }
}

export function describePieceVerb(verb: WorkPieceVerb): string {
    return verb === 'again' ? t('sessionWork.workflowCapacity.retry') : verb === 'next' ? t('stepIn.pieces.next') : verb === 'accept' ? t('stepIn.pieces.accept') : verb === 'give' ? t('stepIn.pieces.give') : t('stepIn.pieces.leave');
}

/** What can be done with the chosen pieces themselves, each through whoever owns it: its Task, or the helper that has it. */
export function useWorkPieceVerbs(input: Readonly<{
    pieces: readonly WorkPiece[];
    selection: ReadonlySet<string>;
    workers: readonly WorkItem[];
    onOutcome: (outcome: WorkPieceOutcome) => void;
}>): WorkPieceVerbs {
    const { pieces, selection, workers, onOutcome } = input;
    const sources = useSessionWorkSources();
    const stops = useWorkStops();
    const bases = React.useMemo(() => readTaskPieceBases(sources?.taskItems), [sources?.taskItems]);
    const { acceptSelectedTaskReturns, execute, binding } = useMountedActionExecution(stops.lead?.serverId);
    const [busy, setBusy] = React.useState<WorkPieceOutcome['verb'] | null>(null);
    const running = React.useRef(false);
    const scope = binding?.scope;
    const fitsNow = (verb: WorkPieceOutcome['verb'], piece: WorkPiece): boolean => {
        const basis = bases.get(piece.key);
        if (verb !== 'give') return fits(verb, piece, basis, stops, scope?.accountId);
        return basis !== undefined && (GIVABLE.has(piece.group) || piece.group === 'working' && readHolderStops(piece, stops, workers, pieces, selection) !== null);
    };

    const accept = async (chosen: readonly WorkPiece[]): Promise<ReadonlyMap<string, string>> => {
        const problems = new Map(chosen.map(({ key }) => [key, t('errors.operationFailed')]));
        if (!binding?.isCurrent()) return problems;
        const answers = await acceptSelectedTaskReturns(binding, chosen.map(({ key }) => {
            const { address, version, returnToAccept } = bases.get(key)!;
            return { ...address, expectedVersion: version, returnVersion: returnToAccept! };
        }));
        answers.forEach(({ result }, index) => {
            const { key } = chosen[index]!;
            if (!result.ok) {
                problems.set(key, describePieceRefusal(result.errorCode, result.error));
                return;
            }
            const answer = result.result as Readonly<{ status?: string; reason?: string }>;
            if (answer.status === 'applied') problems.delete(key);
            else problems.set(key, describePieceRefusal(answer.reason ?? 'invalid_action_output'));
        });
        return problems;
    };

    /** Personal Tasks can share one list row: each write ends before the next begins. */
    const move = async (chosen: readonly WorkPiece[], change: (key: string) => Readonly<{ state: TodoStateV1; expectedVersion: number }>) => {
        const problems = new Map<string, string>();
        const versions = new Map<string, number>();
        for (const { key } of chosen) {
            const answer = scope ? await moveOwnTask(scope, bases.get(key)!.address, change(key)) : { problem: t('errors.operationFailed') };
            if ('problem' in answer) problems.set(key, answer.problem);
            else versions.set(key, answer.version);
        }
        return { problems, versions };
    };

    const goOnAgain = async (chosen: readonly WorkPiece[]): Promise<ReadonlyMap<string, string>> => {
        const leftOut = chosen.filter(({ key }) => bases.get(key)?.state === 'canceled');
        const restartable = new Map(chosen.filter(piece => !leftOut.includes(piece)).map(piece => [piece.key, readRestartable(stops, piece)]));
        const all = [...restartable.values()];
        const [tried, wentOn, { problems }] = await Promise.all([
            stops.tryAgain([...new Set(all.flatMap(({ failed }) => failed))]),
            stops.goOn([...new Set(all.flatMap(({ stopped }) => stopped))]),
            move(leftOut, key => ({ state: 'unstarted', expectedVersion: bases.get(key)!.version })),
        ]);
        const outcomes = new Map([...tried, ...wentOn].map(outcome => [outcome.target.key, outcome]));
        for (const [key, { failed, stopped }] of restartable) {
            const missed = [...failed, ...stopped].find(helper => outcomes.get(helper)?.status !== 'done');
            if (missed !== undefined) problems.set(key, describeGoOnFailure(outcomes.get(missed)) ?? t('stepIn.noAnswer'));
        }
        return problems;
    };

    /** The last goes first, so that they keep the order they stand in here. */
    const putFirst = async (chosen: readonly WorkPiece[]): Promise<ReadonlyMap<string, string>> => {
        const problems = new Map<string, string>();
        for (const { key } of [...chosen].reverse()) {
            const problem = scope ? await putOwnTaskFirst(scope, bases.get(key)!.address) : t('errors.operationFailed');
            if (problem !== null) problems.set(key, problem);
        }
        return problems;
    };

    const giveOn = async (chosen: readonly WorkPiece[], to: GiveTo | undefined, before: WorkPieceOutcome | undefined) => {
        const starts = new Map(chosen.flatMap(piece => {
            const { key, title } = piece;
            const asked = before?.starts?.get(key);
            const basis = asked?.basis ?? bases.get(key);
            if (!basis) return [];
            const start = asked ? { ...asked, basis } : to && planOwnTaskStart({ basis, title,
                to: stops.lead ? { ...to, manager: { sessionId: stops.lead.sessionId } } : to,
                holders: piece.group === 'working' ? readHolderStops(piece, stops, workers, pieces, selection) ?? [] : [] });
            return start ? [[key, start] as const] : [];
        }));
        const answers = scope ? await startOwnTasks((actionId, value, target) => execute(actionId, value, { retainEffectResult: true, ...target }), scope, starts) : undefined;
        const taken = [...starts].flatMap(([key, { holders }]) => answers?.get(key)?.status === 'ok' ? holders : []);
        if (taken.length > 0) stops.stop([...new Map(taken.map(target => [target.key, target])).values()]);
        return { starts, answers };
    };

    const act = async (verb: WorkPieceOutcome['verb'], chosen: readonly WorkPiece[], before?: WorkPieceOutcome, to?: GiveTo) => {
        if (running.current) return;
        // What was just left out goes back from the version that made, whether or not this page has read it again.
        const undoing = verb === 'back' && before?.verb === 'leave';
        const fitting = chosen.filter(piece => undoing || before?.starts?.has(piece.key) || fitsNow(verb, piece));
        running.current = true;
        setBusy(verb);
        try {
            let left = before?.left;
            let problems: ReadonlyMap<string, string> = new Map();
            let starts = before?.starts;
            const unknown = new Set<string>();
            if (verb === 'give') {
                const given = await giveOn(fitting, to, before);
                const refused = new Map<string, string>();
                const asked = new Map<string, OwnTaskStart>([...(starts ?? []), ...given.starts]);
                for (const { key } of fitting) {
                    const answer = given.answers?.get(key);
                    if (answer?.status === 'unknown') unknown.add(key);
                    else if (answer?.status !== 'ok') refused.set(key, answer?.why ?? t('errors.operationFailed'));
                    if (answer?.status === 'failed' && answer.taskRefused) asked.set(key, { ...given.starts.get(key)!, basis: null });
                }
                problems = refused;
                starts = asked;
            } else if (verb === 'accept') problems = fitting.length === 0 ? new Map() : await accept(fitting);
            else if (verb === 'again') problems = await goOnAgain(fitting);
            else if (verb === 'next') problems = await putFirst(fitting);
            else if (verb === 'back') {
                ({ problems } = await move(fitting, key => {
                    const known = left?.get(key);
                    return { state: known?.state ?? 'unstarted', expectedVersion: undoing ? known!.version : bases.get(key)!.version };
                }));
            } else {
                const moved = await move(fitting, key => ({ state: 'canceled', expectedVersion: bases.get(key)!.version }));
                problems = moved.problems;
                left = new Map([...(left ?? []), ...[...moved.versions].map(([key, version]) => {
                    const { state, claimed } = bases.get(key)!;
                    const held = claimed || state === 'started';
                    return [key, { state: held ? 'unstarted' : state!, version, held }] as const;
                })]);
            }
            const words = describeOutcomeWords(verb);
            const now = chosen.map((piece): WorkPieceOutcome['rows'][number] => {
                const { key, title } = piece;
                if (!fitting.includes(piece)) return { key, title, status: 'skipped', word: describePieceGroup(piece.group) };
                if (unknown.has(key)) return { key, title, status: 'unknown', word: t('stepIn.noAnswer') };
                const why = problems.get(key);
                return why === undefined ? { key, title, status: 'ok', word: words.done } : { key, title, status: 'failed', word: words.not, why };
            });
            const order = { failed: 0, unknown: 1, ok: 2, skipped: 3 };
            const again = new Set(now.map(({ key }) => key));
            const rows = [...now, ...(undoing ? [] : before?.rows.filter(({ key }) => !again.has(key)) ?? [])].sort((a, b) => order[a.status] - order[b.status]);
            const freed = verb === 'back' ? rows.filter(({ key, status }) => status === 'ok' && left?.get(key)?.held).length : 0;
            onOutcome({ verb, rows, ...(left?.size ? { left } : {}), ...(starts?.size ? { starts } : {}), ...(freed > 0 ? { freed } : {}) });
        } finally {
            running.current = false;
            setBusy(null);
        }
    };
    const chosen = pieces.filter(({ key }) => selection.has(key));
    return {
        busy,
        offers: VERBS.flatMap(verb => {
            const applies = chosen.filter(piece => fitsNow(verb, piece)).length;
            return applies > 0 ? [{ verb, applies }] : [];
        }),
        run: verb => act(verb, chosen),
        give: to => act('give', chosen, undefined, to),
        holderAgentIds: new Set(chosen.filter(piece => fitsNow('give', piece)).flatMap(piece => piece.workerKeys)
            .flatMap(key => workers.find(item => item.key === key)?.agentId ?? [])),
        retry: outcome => {
            const failed = new Set(outcome.rows.filter(({ status }) => status === 'failed' || status === 'unknown').map(({ key }) => key));
            return act(outcome.verb, pieces.filter(({ key }) => failed.has(key)), outcome);
        },
        undo: outcome => act('back', pieces.filter(({ key }) => outcome.left?.has(key)), outcome),
    };
}

function describeOutcomeWords(verb: WorkPieceOutcome['verb']): Readonly<{ done: string; not: string }> {
    switch (verb) {
        case 'again': return { done: t('stepIn.pieces.goesOn'), not: t('stepIn.pieces.notOn') };
        case 'next': return { done: t('stepIn.pieces.isNext'), not: t('stepIn.pieces.notNext') };
        case 'accept': return { done: t('stepIn.pieces.accepted'), not: t('stepIn.pieces.notAccepted') };
        case 'give': return { done: t('stepIn.pieces.given'), not: t('stepIn.pieces.notGiven') };
        case 'leave': return { done: t('stepIn.pieces.left'), not: t('stepIn.pieces.notLeft') };
        case 'back': return { done: t('stepIn.pieces.isBack'), not: t('stepIn.pieces.notBack') };
    }
}

/** "3 accepted, 1 not": the whole of it in one line, by its name where it was one piece. */
export function describePieceOutcome({ verb, rows }: WorkPieceOutcome): string {
    const count = (wanted: typeof rows[number]['status']) => rows.filter(({ status }) => status === wanted).length;
    const done = count('ok');
    const failed = count('failed');
    const unknown = count('unknown');
    const skipped = count('skipped');
    if (rows.length === 1) return `${rows[0]!.title}: ${rows[0]!.word}`;
    const said = verb === 'again' ? t('stepIn.pieces.countOn', { count: done })
        : verb === 'next' ? t('stepIn.pieces.countNext', { count: done })
        : verb === 'accept' ? t('stepIn.pieces.countAccepted', { count: done })
        : verb === 'give' ? t('stepIn.pieces.countGiven', { count: done })
        : verb === 'leave' ? t('stepIn.pieces.countLeft', { count: done }) : t('stepIn.pieces.countBack', { count: done });
    return [said, failed > 0 ? t('stepIn.pieces.countNot', { count: failed }) : null, unknown > 0 ? t('stepIn.pieces.countUnknown', { count: unknown }) : null, skipped > 0 ? t('stepIn.pieces.countSkipped', { count: skipped }) : null]
        .filter(Boolean).join(', ');
}

/** What it means for them afterwards, where that isn't plain: left out isn't lost, and what came back may have nobody. */
export function describePieceAftermath({ verb, rows, freed }: WorkPieceOutcome): string | null {
    const count = rows.filter(({ status }) => status === 'ok').length;
    if (verb === 'leave' && count > 0) return t('stepIn.pieces.stays', { count });
    if (verb === 'next' && count > 0) return t('stepIn.pieces.firstInLine', { count });
    if (verb === 'give' && count > 0) return t('stepIn.pieces.givenStays');
    return freed ? t('stepIn.pieces.nobody', { count: freed, total: count }) : null;
}
