import { versionCodeIsId } from '@/components/projects/deployments/versions/versionWords';
import type { ExperimentVisitorOutcome, ExperimentVisitorRecord, ExperimentVisitorRecordResult, ExperimentVisitorRecordRound, ExperimentVisitorRecordVersion } from '@/sync/domains/workflows/experimentVisitorRecord';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { findLast } from '@/utils/findLast';

import { EXPERIMENT_BEFORE_ID, type ExperimentCurrentTry, type ExperimentTry, type ExperimentTryOutcome, type ExperimentView } from './experimentView';
import type { ExperimentVisitorNow, ExperimentVisitorRound, ExperimentVisitorShown, ExperimentVisitorVersion } from './experimentVisitorView';

export type ExperimentVisitorWords = Readonly<{
    /** What the site says and a path of measured tries doesn't. */
    outcome: (outcome: ExperimentVisitorVerdictWord) => string;
    /** Why it didn’t stay, where there is little room. */
    short: (kind: 'better' | 'worse' | 'too_few' | 'better_not_best') => string;
    /** What the numbers mean, after them. */
    said: (kind: 'clear' | 'you_decide' | 'little_better' | 'little_worse' | 'also_better') => string;
    /** "10 instead of 3 of 100, with 1,851 visitors." */
    numbers: (numbers: ExperimentVisitorNumbers) => string;
    few: (numbers: ExperimentVisitorNumbers) => string;
    /** The version from before, which no round named. */
    before: () => string;
    /** Why the site refused something, or can’t read its numbers. */
    refused: (code: string, place: string | undefined) => string;
}>;
type ExperimentVisitorNumbers = Readonly<{ value: string; before: string; count: number; visitors: string }>;
type ExperimentVisitorVerdictWord = 'did_better' | 'too_close' | 'too_few' | 'better_not_best';

const OUTCOMES: Readonly<Record<ExperimentVisitorOutcome, ExperimentTryOutcome>> = {
    kept: 'kept', tie: 'tie', worse: 'worse', broke: 'broke', left_out: 'left_out', unmeasured: 'unmeasured',
    too_close: 'unresolved', too_few: 'unresolved', better_not_best: 'left_out',
};

const tryId = (round: number, versionId: string) => `round:${round}:${versionId}`;

/** An experiment with visitors, as its page draws it: only what the Run records, on top of what every experiment has. */
export function readExperimentVisitorView(view: ExperimentView, record: ExperimentVisitorRecord, words: ExperimentVisitorWords): ExperimentView {
    // The rounds name what they made. What was there before them goes by its ID, so it is called what it is.
    const unnamed = (version: ExperimentVisitorRecordVersion) => version.id === record.rounds[0]?.bestVersionId && versionCodeIsId(version) && version.name === version.id;
    const versions = new Map(record.versions.map((version) => [version.id, unnamed(version) ? { ...version, name: words.before() } : version]));
    const pictures: Record<string, ExperimentVisitorVersion> = {};
    const show = (id: string, versionId: string | undefined) => {
        const version = versionId === undefined ? undefined : versions.get(versionId);
        if (version?.picture) pictures[id] = draw(version);
    };
    show(EXPERIMENT_BEFORE_ID, record.rounds[0]?.bestVersionId);
    const { question } = record;
    const asked = question && !question.expired && view.end === null ? question : undefined;
    const baselineVersionId = record.failedBuild?.baselineVersionId;
    const serving = baselineVersionId === undefined ? undefined : versions.get(baselineVersionId);
    // The version from before every round needs no name: it is today’s.
    const online = baselineVersionId === undefined ? undefined : serving === undefined || baselineVersionId === record.rounds[0]?.bestVersionId ? {} : { name: serving.name };
    const split = findLast(record.rounds, (round) => round.split !== undefined)?.split;
    const visitors = {
        pictures, now: readNow(view, record, versions, words),
        ...(split === undefined || record.projectSourceId === undefined || record.place === undefined ? {} : { site: { serverId: split.serverId, projectSourceId: record.projectSourceId, environmentId: split.environmentId } }),
        ...(record.failedBuild ? { failedBuild: { ...record.failedBuild, ...(online === undefined ? {} : { online }) } } : {}),
        rounds: record.rounds.flatMap((round) => {
            const drawn = readRound(view, round, versions);
            // The next round is made before anybody is asked: nobody has seen it, so it belongs to the ones that wait.
            const next = round.shown === undefined && round.results === undefined ? record.question?.nextVersionIds ?? [] : [];
            return drawn === null ? [] : [{ ...drawn, ...(next.length > 0 ? { ready: next.length } : {}), tryIds: (round.shown ?? next).map((id) => tryId(round.round, id)) }];
        }),
    };
    /** Where a version was kept: later rounds stand on it. */
    const keptAt = new Map<string, string>();
    const tries: ExperimentTry[] = [];
    for (const round of record.rounds) {
        const baseId = round.bestVersionId === undefined ? null : keptAt.get(round.bestVersionId) ?? null;
        // Stopping before the reading still leaves the versions people were shown.
        const results: readonly ExperimentVisitorRecordResult[] = round.results
            ?? (view.end === 'stopped' ? (round.shown ?? []).map(versionId => ({ versionId })) : []);
        for (const result of results) {
            const id = tryId(round.round, result.versionId);
            const version = versions.get(result.versionId);
            if (version === undefined) continue;
            const { outcome } = result;
            show(id, version.id);
            // Accepting the answer closes the question before Keep finishes. The counted result still stands.
            const favoured = outcome === undefined && view.end === null && (result.versionId === question?.favouredVersionId
                || record.keep?.state !== 'refused' && result.versionId === round.favouredVersionId);
            const better = outcome === 'kept' || favoured;
            const word = better && outcome === undefined ? 'did_better' : outcome === 'too_close' || outcome === 'too_few' || outcome === 'better_not_best' ? outcome : undefined;
            if (better) keptAt.set(version.id, id);
            tries.push({
                id, order: round.round, name: version.name, baseId,
                comparisonBase: result.baseValue ?? null, improved: round.favouredVersionId === result.versionId,
                value: outcome === 'unmeasured' ? null : result.value ?? null, outcome: better ? 'kept' : outcome === undefined ? 'unresolved' : OUTCOMES[outcome], readings: [],
                ...(version.change ? { change: version.change } : {}), ...(word === undefined ? {} : readVerdict(view, result, word, asked?.asks.includes('winner') === true, words)), ...readLimits(result),
            });
        }
    }
    const standsOn = (round: ExperimentVisitorRecordRound | undefined) => (round?.bestVersionId === undefined ? undefined : keptAt.get(round.bestVersionId)) ?? findLast(tries, (item) => item.outcome === 'kept')?.id ?? null;
    const last = record.rounds.at(-1);
    const open = last?.results === undefined ? last : undefined;
    // The next ones are ready and wait for a yes; the Run may have begun their round already.
    const nextId = question && !question.expired && question.asks.includes('next_round') ? question.nextVersionIds[0] : undefined;
    const first = versions.get(nextId ?? open?.shown?.[0] ?? '');
    const order = open?.round ?? (last?.round ?? 0) + 1;
    const current: ExperimentCurrentTry | null = view.end !== null || first === undefined ? null : {
        id: tryId(order, first.id), order, name: first.name, baseId: standsOn(open), stage: nextId === undefined ? 'measuring' : 'needs_you', readings: [], readingsDone: 0, readingsTotal: 0,
        ...(first.change ? { change: first.change } : {}),
    };
    if (current !== null) show(current.id, first?.id);
    const before = record.rounds.flatMap((round) => round.results ?? []).find((result) => result.baseValue !== undefined)?.baseValue ?? view.before.value;
    return {
        ...view, before: { ...view.before, value: before }, tries, bestId: findLast(tries, (item) => item.outcome === 'kept')?.id ?? null, confirmed: null,
        current, visitors,
        ...(view.end !== null && record.startRefusal ? { end: 'failed' as const, endReason: words.refused(record.startRefusal, record.place) } : {}),
    };
}

function readNumbers(view: ExperimentView, { value, baseValue, assigned }: ExperimentVisitorRecordResult): ExperimentVisitorNumbers | undefined {
    return value === undefined || baseValue === undefined || assigned === undefined ? undefined
        : { value: view.measure.formatBare(value), before: view.measure.format(baseValue), count: assigned, visitors: formatWithCachedNumberFormatter(assigned) };
}

/** The site’s word on a version, and what it stands on: with few visitors, or a small difference, the number alone would say too much. */
function readVerdict(view: ExperimentView, result: ExperimentVisitorRecordResult, word: ExperimentVisitorVerdictWord, asked: boolean, words: ExperimentVisitorWords): Pick<ExperimentTry, 'reason' | 'verdict'> {
    const change = result.value === undefined || result.baseValue === undefined ? 0 : (result.value - result.baseValue) * (view.measure.lowerIsBetter ? -1 : 1);
    const numbers = readNumbers(view, result);
    const after = word === 'did_better' ? [words.said('clear'), ...(asked ? [words.said('you_decide')] : [])] : word === 'better_not_best' ? [words.said('also_better')]
        : word === 'too_few' || change === 0 ? [] : [words.said(change > 0 ? 'little_better' : 'little_worse')];
    return {
        ...(word === 'did_better' ? {} : { reason: word !== 'too_close' ? words.short(word) : change === 0 ? words.outcome(word) : words.short(change > 0 ? 'better' : 'worse') }),
        verdict: { word: words.outcome(word), ...(word === 'too_few' ? { few: true as const } : {}), ...(numbers === undefined ? {} : { said: [word === 'too_few' ? words.few(numbers) : words.numbers(numbers), ...after].join(' ') }) },
    };
}

function readLimits({ limits }: ExperimentVisitorRecordResult): Pick<ExperimentTry, 'mustStay'> {
    const mustStay = (limits ?? []).flatMap(({ id, name, judgment }) => name === undefined ? [] : [{ id, name, state: judgment === 'within' ? 'held' as const : judgment === 'worse' ? 'broke' as const : 'unsure' as const }]);
    return mustStay.length === 0 ? {} : { mustStay };
}

function draw(version: ExperimentVisitorRecordVersion): ExperimentVisitorVersion {
    return { id: version.id, name: version.name, value: version.value, ...(versionCodeIsId(version) ? { codeIsId: true } : {}), picture: version.picture ?? null };
}

function readRound(view: ExperimentView, round: ExperimentVisitorRecordRound, versions: ReadonlyMap<string, ExperimentVisitorRecordVersion>): ExperimentVisitorRound | null {
    const share = (place: number) => round.shares?.[place] === undefined ? {} : { percent: round.shares[place] };
    const shown = (round.shown ?? []).flatMap((id, index): ExperimentVisitorShown[] => {
        const version = versions.get(id);
        const result = round.results?.find((entry) => entry.versionId === id);
        return version === undefined ? [] : [{ ...draw(version), ...share(index + 1), ...(result?.value === undefined ? {} : { reading: { value: view.measure.format(result.value), visitors: result.assigned } }) }];
    });
    const base = round.results?.find((entry) => entry.baseValue !== undefined);
    const best = round.bestVersionId === undefined ? undefined : versions.get(round.bestVersionId);
    const reasons = [...new Set((round.dropped ?? []).map((entry) => entry.reason))];
    if (shown.length === 0 && round.made === undefined && !round.ideas?.length) return null;
    return {
        order: round.round, shown,
        best: best === undefined ? null : { ...draw(best), ...share(0), ...(base?.baseValue === undefined ? {} : { reading: { value: view.measure.format(base.baseValue), visitors: base.baseAssigned } }) },
        ...(round.made === undefined ? {} : { made: round.made, ...(round.dropped === undefined ? {} : { working: round.made - round.dropped.length }) }),
        ...(reasons.length === 0 ? {} : { dropped: reasons }),
        ...(round.ideas === undefined ? {} : { ideas: round.ideas.flatMap(({ versionId, picture = versions.get(versionId)?.picture, fate }) => {
            const version = versions.get(versionId);
            const value = version?.value ?? (picture === undefined ? undefined : { kind: 'text' as const, text: '' });
            return value === undefined ? [] : [{ id: versionId, value, ...(version !== undefined && versionCodeIsId(version) ? { name: version.name, codeIsId: true } : {}), picture: picture ?? null, ...(fate === undefined ? {} : { fate }) }];
        }) }),
    };
}

/** What stands at the bottom of the page. Null when the Run doesn't say it: nothing is made up. */
function readNow(view: ExperimentView, record: ExperimentVisitorRecord, versions: ReadonlyMap<string, ExperimentVisitorRecordVersion>, words: ExperimentVisitorWords): ExperimentVisitorNow | null {
    const numbers = (versionId: string) => {
        const result = findLast(record.rounds.flatMap((round) => round.results ?? []), (entry) => entry.versionId === versionId);
        const read = result && readNumbers(view, result);
        return read && words.numbers(read);
    };
    const { keep, restore, question, stage } = record;
    if (restore) return { kind: 'back', ...(record.place === undefined ? {} : { place: record.place }), ...restore };
    if (keep) {
        const version = versions.get(keep.versionId);
        return version === undefined ? null : { kind: 'kept', by: keep.by, name: version.name, line: numbers(version.id) ?? '', state: keep.state, ...(keep.problem ? { problem: words.refused(keep.problem, record.place) } : {}) };
    }
    if (question?.expired) return { kind: 'too_late' };
    if (question && view.end === null) {
        const { asks } = question;
        const asksWinner = asks.includes('winner');
        const favoured = asksWinner && question.favouredVersionId !== undefined ? versions.get(question.favouredVersionId) : undefined;
        const next = asks.includes('next_round') ? question.nextVersionIds.flatMap((id) => versions.get(id) ?? []) : [];
        const lastRead = findLast(record.rounds, (round) => round.results !== undefined);
        const drawn = favoured === undefined && asksWinner && lastRead ? readRound(view, lastRead, versions) : null;
        const choices = drawn === null ? [] : [...(drawn.best ? [drawn.best] : []), ...drawn.shown];
        if (!asksWinner && next.length === 0) return null;
        const shares = findLast(record.rounds, (round) => round.shares !== undefined)?.shares;
        return {
            kind: 'question', asks, nothingBetter: lastRead?.results?.every((result) => result.outcome !== undefined && result.outcome !== 'kept') === true, favoured: favoured ? { ...draw(favoured), numbers: numbers(favoured.id) } : null, ...(choices.length > 0 ? { choices, ...(drawn?.best && drawn.best.id === record.rounds[0]?.bestVersionId ? { beforeId: drawn.best.id } : {}) } : {}), next: next.map(draw),
            ...(drawn && lastRead?.readingCase ? { readingCase: lastRead.readingCase } : {}),
            nextPercent: shares?.[0] === undefined ? null : 100 - shares[0], nextResultOnMs: question.nextResultOnMs ?? null, answerUntilMs: question.answerUntilMs,
        };
    }
    const round = record.rounds.at(-1);
    if (view.end !== null || stage === undefined || round === undefined) return null;
    if (stage === 'reading') return { kind: 'reading', ...(record.readingProblem ? { problem: words.refused(record.readingProblem, record.place) } : {}) };
    if (stage === 'visitors') {
        const { enrollmentStartsAtMs, newVisitorsUntilMs, resultOnMs } = round;
        return enrollmentStartsAtMs === undefined || newVisitorsUntilMs === undefined || resultOnMs === undefined ? null
            : { kind: 'waiting', startedAtMs: enrollmentStartsAtMs, newVisitorsUntilMs, resultOnMs };
    }
    // Until the next ones are shown, whoever got a version in an earlier round still has it.
    return { kind: stage, round: round.round, ...(round.round > 1 && record.endsAtMs !== undefined ? { keptUntilMs: record.endsAtMs } : {}) };
}
