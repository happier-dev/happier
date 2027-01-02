import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { describeVersionFailure } from '@/components/projects/deployments/versions/useVersionEffect';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { readExperimentAim, readExperimentAimTimes, type ExperimentStartDraft, type ExperimentStartSubject } from './experimentStartDraft';
import { hasUnkeptBetterVersion, isBeforeFirstVisitors, isExperimentBetterNotBest, listExperimentOpenTries, isExperimentGain, readExperimentBestValue, readExperimentTryBase, readExperimentNotHeld, type ExperimentCurrentTry, type ExperimentEnd, type ExperimentTry, type ExperimentView } from './experimentView';
import type { ExperimentViewLabels } from './experimentViewFromRun';
import type { ExperimentVisitorWords } from './experimentVisitorRun';

type Kind = Pick<ExperimentView, 'compared' | 'chosen' | 'measure' | 'confirmed'>;

/** It was judged: a number that is measured another way doesn't count. */
export function describeExperimentMeasurementChanged(): ExperimentViewLabels['measurementChanged'] {
    return { reason: t('experiments.measurementChanged'), verdict: { word: t('experiments.measurementChangedOutcome'), said: t('experiments.measurementChangedBody') } };
}

export function describeExperimentMeasurementUnverified(): ExperimentViewLabels['measurementUnverified'] {
    return { reason: t('experiments.measurementUnverified'), verdict: { word: t('experiments.measurementChangedOutcome'), said: t('experiments.measurementUnverifiedBody') } };
}

export function describeExperimentReason(item: ExperimentTry, view: Kind): string {
    return item.reason ?? describeExperimentNotHeld(item, view) ?? describeExperimentOutcome(item, view);
}

/** "1.8, then 2.4 s" for a try whose number didn't hold. */
export function describeExperimentNotHeld(item: ExperimentTry, view: Kind): string | null {
    const numbers = readExperimentNotHeld(item);
    return numbers && t('experiments.notHeld', { first: view.measure.formatBare(numbers.first), again: view.measure.format(numbers.again) });
}

/** Versions side by side are the best one or not; a path keeps a try or doesn't. */
export function describeExperimentOutcome(item: ExperimentTry, view: Kind): string {
    if (item.verdict) return item.verdict.word;
    if (view.compared && item.outcome === 'kept') return t(view.chosen ? 'experiments.chosenOne' : 'experiments.compareBest');
    if (!view.compared && isExperimentBetterNotBest(item)) return t('experiments.betterNotBest');
    if (view.compared && item.outcome === 'worse') return t(view.chosen ? 'experiments.notChosen' : 'experiments.compareNotBest');
    switch (item.outcome) {
        case 'kept': return t('experiments.outcomeKept');
        case 'tie': return t('experiments.outcomeTie');
        case 'worse': return t(view.measure.isTime && view.measure.lowerIsBetter ? 'experiments.outcomeSlower' : 'experiments.outcomeWorse');
        case 'broke': return t('experiments.outcomeBroke');
        // Measuring it again gave no answer, so nobody knows whether it holds.
        case 'not_confirmed': return t(view.confirmed === 'not_known' ? 'experiments.rounds.unresolved' : 'experiments.outcomeNotConfirmed');
        case 'left_out': return t('experiments.outcomeLeftOut');
        case 'unresolved': return t('experiments.rounds.unresolved');
        case 'unmeasured': return t('experiments.outcomeUnmeasured');
    }
}

/** What stands at Before while it has no number: nobody was counted, it couldn't be measured, or it is being measured. */
export function describeExperimentUnmeasuredBefore(view: ExperimentView): string {
    if (isBeforeFirstVisitors(view) || view.visitors !== undefined && view.end === null && view.tries.length > 0) return t('experiments.noMeasurements');
    return t(view.before.problem !== undefined || view.end !== null ? 'experiments.outcomeUnmeasured' : 'experiments.beingMeasured');
}

export const EXPERIMENT_VISITOR_WORDS: ExperimentVisitorWords = {
    outcome: (outcome) => t(`experimentVisitors.outcome.${outcome}`), short: (kind) => t(`experimentVisitors.short.${kind}`), said: (kind) => t(`experimentVisitors.said.${kind}`),
    numbers: (numbers) => t('experimentVisitors.question.numbers', numbers), few: (numbers) => t('experimentVisitors.said.few', numbers),
    before: () => t('experiments.before'),
    refused: (code, place) => code === 'fallback_unverified'
        ? t('experimentVisitors.missingEarlier')
        : describeVersionFailure(code, place),
};

/** Where an experiment with visitors is, in the few words beside a name: its round, or that it waits for an answer. */
export function describeExperimentVisitorRound(view: ExperimentView): string | null {
    const { current, visitors } = view;
    if (!visitors || view.end !== null) return null;
    return visitors.now?.kind === 'question' ? t('experimentVisitors.round.asks') : current ? t('experimentVisitors.now.round', { count: current.order }) : null;
}

/** What the message field asks for: a word for what comes next, and after the end simply a message to the Agent. */
/** The Agent of the Session an experiment came from, by the name a person knows. */
export function describeExperimentAgent(agentId: string | null): string {
    return agentId === null ? t('experiments.changes.agent') : resolveAgentCatalogTitle(agentId);
}

export function describeExperimentMessagePlaceholder(view: Pick<ExperimentView, 'end' | 'visitors'>, agentId: string | null, sessionOnly = false): string {
    if (view.end === null && !sessionOnly) return t(view.visitors ? 'experimentVisitors.round.say' : 'experiments.sayNext');
    return agentId === null ? t('experiments.sayAfter') : t('session.collaboration.discussion.controls.writeTo', { name: resolveAgentCatalogTitle(agentId) });
}

export function describeExperimentStage(current: Pick<ExperimentCurrentTry, 'stage' | 'readingsDone' | 'readingsTotal'>): string {
    const progress = { number: Math.min(current.readingsDone + 1, current.readingsTotal), count: current.readingsTotal };
    switch (current.stage) {
        case 'queued': return t('experiments.stageQueued');
        case 'needs_you': return t('experiments.stageNeedsYou');
        case 'making': return t('experiments.stageMaking');
        case 'waiting': return t('experiments.sideBySide.waiting');
        case 'measured': return t('experiments.sideBySide.measured');
        case 'measuring': return t('experiments.stageMeasuring', progress);
        case 'checking': return t('experiments.stageChecking');
        case 'measuring_again': return t('experiments.stageMeasuringAgain', progress);
    }
}

/** One of several versions that the page isn't about right now: it is being made with the others, or waits. */
export function describeExperimentBeside(item: ExperimentCurrentTry): string {
    return item.stage === 'making' ? t('experiments.sideBySide.beingMade') : describeExperimentStage(item);
}

/** The try that was just resumed says that it goes on; every other one stays what it is. */
export function describeExperimentResumed(view: ExperimentView, item: Pick<ExperimentCurrentTry, 'id'> | null): string | null {
    return view.paused && view.resuming && view.hold === undefined && item?.id === view.current?.id ? t('session.resuming') : null;
}

/** What the experiment itself says while it stands still. Its open tries keep the words for what they are. */
export function describeExperimentPause(view: ExperimentView): string | null {
    return view.paused ? describeExperimentResumed(view, view.current) ?? t('experiments.paused') : null;
}

/** What is being tried, in one line: in the path, on a phone and for a screen reader. */
export function describeExperimentOpenTry(view: ExperimentView, item: ExperimentCurrentTry): string {
    return describeExperimentResumed(view, item) ?? describeExperimentVisitorRound(view) ?? (view.beside?.length ? describeExperimentBeside(item) : describeExperimentStage(item));
}

/** What happens now while several versions are on their way: all of them are made at once, then it names those still being made, then one is measured and the others wait. */
export function describeExperimentSideBySide(view: ExperimentView): Readonly<{ title: string; line: string }> | null {
    const { current, beside, waitsFor } = view;
    if (view.collectsIdeas) return { title: t('experiments.sideBySide.collecting'), line: t('experiments.sideBySide.collectingLine') };
    if (waitsFor) return { title: joinList(waitsFor.map(({ name }) => name)), line: describeExperimentBeside(waitsFor.find(({ stage }) => stage === 'making') ?? waitsFor[0]!) };
    if (!current || !beside) return null;
    const open = listExperimentOpenTries(view);
    const first = open[0]!.order === 1;
    if (open.every((item) => item.stage === 'making' || item.stage === 'queued')) {
        return { title: t(first ? 'experiments.sideBySide.first' : 'experiments.sideBySide.next', { count: open.length }), line: t(current.begunDifferently ? 'experiments.sideBySide.begunDifferently' : 'experiments.sideBySide.ownCopies') };
    }
    const waiting = beside.filter((item) => item.stage === 'waiting').length;
    return { title: current.name, line: current.stage === 'measuring' && waiting > 0 ? `${describeExperimentStage(current)}. ${t('experiments.sideBySide.wait', { count: waiting })}` : describeExperimentStage(current) };
}

export function describeExperimentEnd(end: ExperimentEnd, measure: ExperimentView['measure']): string {
    switch (end) {
        case 'reached': return t('experiments.endReached');
        case 'tries': return t('experiments.endTries');
        case 'money': return t('experiments.endMoney');
        case 'time': return t('experiments.endTime');
        case 'stuck': return t('experiments.endStuck');
        case 'nothing_better': return t('experiments.endNothingBetter');
        case 'fell_short': return measure.target === null ? t('experiments.endTries') : t('experiments.notGoodEnough', { target: measure.formatTarget(measure.target) });
        case 'stopped': return t('experiments.endStopped');
        case 'failed': return t('experiments.endFailed');
    }
}

export function describeExperimentConfirmation(confirmed: 'held' | 'did_not_hold' | 'not_known', ownCheck: boolean): string {
    return confirmed === 'held' ? ownCheck ? t('experiments.endHeldOwnCheck') : t('experiments.endHeld') : confirmed === 'did_not_hold' ? t('experiments.endDidNotHold') : t('experiments.endNotKnown');
}

/** Over the ideas: how many there are so far, and what comes of them. */
export function describeExperimentIdeas(view: ExperimentView, ideas: NonNullable<ExperimentView['ideas']>, openingConcurrency = 0): Readonly<{ sentence: string | null; tally: string | null }> {
    const { sentence } = describeExperimentHeadline(view);
    const count = ideas.found.length;
    const opening = ideas.found.filter(({ goesFirst }) => goesFirst).length;
    return view.end === null ? { sentence: t('experiments.ideas.found', { count }),
        tally: opening > 1 && opening <= openingConcurrency ? t('experiments.sideBySide.soon', { count: opening }) : null }
        : { sentence, tally: t(ideas.unfinished ? 'experiments.ideas.unfinished' : 'experiments.ideas.noneTried', { count }) };
}

/** Where it stands in one sentence, and what it took. The sentence is missing while nothing was measured and nothing is. */
export function describeExperimentHeadline(view: ExperimentView): Readonly<{ sentence: string | null; tally: string | null }> {
    const { measure } = view;
    const bestTry = view.tries.find((item) => item.id === view.bestId);
    const best = view.visitors && bestTry ? bestTry.value : readExperimentBestValue(view);
    const before = view.visitors && bestTry ? readExperimentTryBase(view, bestTry) : view.before.value;
    const bestName = bestTry?.name ?? null;
    if (view.chosen && view.end !== null && bestName !== null && view.confirmed && view.confirmed !== 'held') {
        return { sentence: describeExperimentConfirmation(view.confirmed, false), tally: t('experiments.chosenTally', { name: bestName }) };
    }
    const visitorFailure = view.visitors !== undefined && view.end === 'failed';
    /** Stopped before the visitors of any round were counted. */
    const uncounted = view.visitors !== undefined && view.end === 'stopped' && view.tries.every((item) => item.outcome === 'unresolved' && item.value === null && item.verdict === undefined);
    if (!visitorFailure && !(uncounted && view.tries.length > 0) && before === null && (view.end !== null || view.before.problem !== undefined)) {
        return { sentence: `${t('experiments.headlineUnmeasured')}.`, tally: t('experiments.tallyUnmeasured', { count: view.tries.length }) };
    }
    const kept = view.tries.filter((item) => item.outcome === 'kept');
    const helped = view.visitors
        ? new Set(kept.filter((item) => item.improved && isExperimentGain(view, readExperimentTryBase(view, item), item.value)).map((item) => item.order)).size
        : kept.length;
    /** Nobody was counted, or nobody has decided: then no round is said to have helped or not. */
    const undecided = helped === 0 && view.tries.some((item) => item.outcome === 'unresolved' ? item.value === null || item.verdict === undefined : item.value === null && (item.outcome === 'kept' || item.outcome === 'unmeasured'));
    // A round is over once its versions were read.
    const rounds = new Set(view.tries.map((item) => item.order)).size;
    const words =
        // Once a round was read without a number, nothing measures it any more.
        // What broke or was stopped before its first round was read, or broke without a gain, says nothing about the number.
        view.visitors && (before === null || best === before) && (visitorFailure || uncounted) || isBeforeFirstVisitors(view) || view.visitors && before === null && rounds > 0 ? null : before === null || best === null ? t('experiments.headlineMeasuring')
            : best !== before ? t(view.end ? 'experiments.headlineBetter' : 'experiments.headlineBetterSoFar', { now: measure.formatBare(best), before: measure.formatSpelled(before) })
            : view.end ? t('experiments.headlineStays', { value: measure.formatSpelled(before) }) : t('experiments.headlineSame', { value: measure.formatSpelled(before) });
    return {
        sentence: words === null ? null : `${words}.`,
        tally: view.visitors ? rounds === 1 && helped === 0 && view.tries.some((item) => item.outcome === 'left_out' && item.verdict === undefined) ? t('experimentVisitors.tallyLeftOut')
            : undecided ? t('experimentVisitors.tallyOpen', { count: rounds }) : t('experimentVisitors.tally', { count: rounds, helped }) : view.chosen && bestName !== null ? t('experiments.chosenTally', { name: bestName }) : hasUnkeptBetterVersion(view) ? t('experiments.compareTallyNotKept', { count: view.tries.length }) : view.compared ? t('experiments.compareTally', { count: view.tries.length, best: bestName })
            : view.tries.length === 1 && view.tries[0]!.outcome === 'left_out' ? t('experiments.tallyLeftOut')
            // While others of its round are on their way, nothing is said about the one that failed.
            : view.beside?.length && view.tries.every((item) => item.outcome === 'unmeasured') ? t('experiments.sideBySide.notYet')
            // A try without a number of its own neither helped nor failed to.
            : view.tries.length > 0 && view.tries.every((item) => item.outcome === 'unmeasured') ? t('experiments.tallyNotMeasured')
            : view.tries.length > 0 && view.tries.every((item) => item.outcome === 'unmeasured' || item.outcome === 'unresolved' && item.verdict === undefined) ? t('experiments.rounds.tallyUnresolved')
            : view.collectsIdeas && view.tries.length === 0 ? view.end !== null ? t('experiments.tallyUnmeasured', { count: 0 }) : null
            : t('experiments.tally', { count: view.tries.length, helped }),
    };
}

export function describeExperimentTime(hours: number): string {
    return hours < 1 ? t('experiments.timeMinutes', { count: Math.max(1, Math.round(hours * 60)) }) : t('experiments.timeHours', { count: Number(hours.toFixed(1)) });
}

const CLOCK = Object.freeze({ hour: 'numeric', minute: '2-digit' } as const);
const DAY_AND_CLOCK = Object.freeze({ ...CLOCK, weekday: 'short', day: 'numeric', month: 'short' } as const);

/** "07:00"; a time about a day away or later says its day too. */
export function describeExperimentEndsAt(atMs: number, nowMs: number): string {
    return formatWithCachedDateTimeFormatter(atMs, undefined, atMs - nowMs < 23 * 3_600_000 ? CLOCK : DAY_AND_CLOCK);
}

/** What stops it, said while the options are closed: a time for this start, how long for each start of a schedule. One change and a comparison end by themselves. */
export function describeExperimentLimits(draft: ExperimentStartDraft, nowMs: number, spelled = false): string | null {
    if (draft.way !== 'keep_trying') return null;
    if (draft.when === 'schedule' || draft.endsAtMs === undefined) return t('experiments.optionsSummary', { tries: draft.maxTries, time: describeExperimentTime(draft.hours) });
    // An agent on another computer has no use for a clock time alone.
    const time = `${describeExperimentEndsAt(draft.endsAtMs, nowMs)}${spelled ? ` (${describeExperimentTime((draft.endsAtMs - nowMs) / 3_600_000)})` : ''}`;
    return `${t('experiments.atMostTries', { tries: draft.maxTries })} · ${t('experiments.endsBy', { time })}`;
}

/** "10 times", and the word for two. */
export function describeExperimentAimTimes(times: number): string {
    return times === 2 ? t('experiments.aimTwice') : t('experiments.aimTimes', { count: times });
}

/** The one line a measuring command prints, with the names it is asked for and a number in its place. */
export function writeExperimentReadingLine(asked: Readonly<{ measure: string; unit: string; subject: string }>): string {
    const at = new Date().setHours(0, 0, 0, 0);
    return JSON.stringify({ kind: 'value', measure: asked.measure, unit: asked.unit, subject: asked.subject, period: { from: at, to: at + 1000 }, value: 2.4, coverage: 'complete' });
}

/** The person's choices as the message that asks an agent to work out the measurement and propose the experiment. */
export function describeExperimentRequest(subject: ExperimentStartSubject, draft: ExperimentStartDraft, nowMs = Date.now()): string {
    const unit = draft.unit.trim();
    const value = readExperimentAim(subject, draft);
    const times = readExperimentAimTimes(draft.aim);
    const goesOn = draft.way === 'keep_trying' && draft.whenEnough === 'go_on';
    const limits = [describeExperimentLimits(draft, nowMs, true),
        ...(goesOn ? [`${t('experiments.whenEnoughTitle')}: ${t('experiments.whenEnough.go_on.title')}`] : []),
        ...(draft.way === 'keep_trying' && draft.afterRound === 'ask_me' ? [`${t('experiments.rounds.afterTitle')}: ${t('experiments.rounds.after.ask_me.title')}`] : [])].join(' · ');
    return t('experiments.request', {
        objective: draft.objective.trim(),
        enough: `${t(`experiments.comparators.${draft.comparator}`)} ${draft.goodEnough.trim()} ${unit}`,
        aim: draft.aim === 'enough' || draft.way !== 'keep_trying' ? null
            : value !== null ? `${value} ${unit}` : times !== null ? describeExperimentAimTimes(times) : draft.ownAim.trim(),
        bold: t(`experiments.bold.${draft.boldness}.title`),
        limits: draft.way === 'keep_trying' ? limits : t(`experiments.ways.${draft.way}.title`),
        mustStay: draft.mustStay.map((item) => item.trim()).filter((item) => item !== ''),
        note: draft.note.trim(),
    });
}

/** "under 2 s" standing alone, where nothing comes before it. */
export function capitalizeExperimentWords(words: string): string {
    return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}
