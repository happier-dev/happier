import { t } from '@/text';
import { readExperimentAim, readExperimentAimTimes, type ExperimentStartDraft, type ExperimentStartSubject } from './experimentStartDraft';
import { readExperimentBestValue, type ExperimentCurrentTry, type ExperimentEnd, type ExperimentTry, type ExperimentView } from './experimentView';

type Kind = Pick<ExperimentView, 'compared' | 'chosen'>;

export function describeExperimentReason(item: ExperimentTry, view: Kind): string {
    return item.reason ?? describeExperimentOutcome(item, view);
}

/** Versions side by side are the best one or not; a path keeps a try or doesn't. */
export function describeExperimentOutcome(item: ExperimentTry, view: Kind): string {
    if (view.compared && item.outcome === 'kept') return t(view.chosen ? 'experiments.chosenOne' : 'experiments.compareBest');
    if (view.compared && item.outcome === 'worse') return t(view.chosen ? 'experiments.notChosen' : 'experiments.compareNotBest');
    switch (item.outcome) {
        case 'kept': return t('experiments.outcomeKept');
        case 'tie': return t('experiments.outcomeTie');
        case 'worse': return t('experiments.outcomeWorse');
        case 'broke': return t('experiments.outcomeBroke');
        case 'not_confirmed': return t('experiments.outcomeNotConfirmed');
        case 'left_out': return t('experiments.outcomeLeftOut');
        case 'unmeasured': return t('experiments.outcomeUnmeasured');
    }
}

export function describeExperimentStage(current: Pick<ExperimentCurrentTry, 'stage' | 'readingsDone' | 'readingsTotal'>): string {
    const progress = { number: Math.min(current.readingsDone + 1, current.readingsTotal), count: current.readingsTotal };
    switch (current.stage) {
        case 'queued': return t('experiments.stageQueued');
        case 'needs_you': return t('experiments.stageNeedsYou');
        case 'making': return t('experiments.stageMaking');
        case 'measuring': return t('experiments.stageMeasuring', progress);
        case 'checking': return t('experiments.stageChecking');
        case 'measuring_again': return t('experiments.stageMeasuringAgain', progress);
    }
}

export function describeExperimentEnd(end: ExperimentEnd): string {
    switch (end) {
        case 'reached': return t('experiments.endReached');
        case 'tries': return t('experiments.endTries');
        case 'money': return t('experiments.endMoney');
        case 'time': return t('experiments.endTime');
        case 'stuck': return t('experiments.endStuck');
        case 'nothing_better': return t('experiments.endNothingBetter');
        case 'stopped': return t('experiments.endStopped');
        case 'failed': return t('experiments.endFailed');
    }
}

export function describeExperimentConfirmation(confirmed: 'held' | 'did_not_hold' | 'not_known', ownCheck: boolean): string {
    return confirmed === 'held' ? ownCheck ? t('experiments.endHeldOwnCheck') : t('experiments.endHeld') : confirmed === 'did_not_hold' ? t('experiments.endDidNotHold') : t('experiments.endNotKnown');
}

/** Where it stands in one sentence, and what it took. */
export function describeExperimentHeadline(view: ExperimentView): Readonly<{ sentence: string; tally: string }> {
    const { measure } = view;
    const best = readExperimentBestValue(view);
    const before = view.before.value;
    const bestName = view.tries.find((item) => item.id === view.bestId)?.name ?? null;
    const helped = view.tries.filter((item) => item.outcome === 'kept').length;
    return {
        sentence: before === null || best === null ? t('experiments.headlineMeasuring')
            : best !== before ? t(view.end ? 'experiments.headlineBetter' : 'experiments.headlineBetterSoFar', { now: measure.formatBare(best), before: measure.format(before) })
            : view.end ? t('experiments.headlineStays', { value: measure.format(before) }) : t('experiments.headlineSame', { value: measure.format(before) }),
        tally: view.chosen && bestName !== null ? t('experiments.chosenTally', { name: bestName }) : view.compared ? t('experiments.compareTally', { count: view.tries.length, best: bestName })
            : t('experiments.tally', { count: view.tries.length, helped }),
    };
}

export function describeExperimentTime(hours: number): string {
    return hours < 1 ? t('experiments.timeMinutes', { count: Math.max(1, Math.round(hours * 60)) }) : t('experiments.timeHours', { count: Number(hours.toFixed(1)) });
}

/** The person's choices as the message that asks an agent to work out the measurement and propose the experiment. */
export function describeExperimentRequest(subject: ExperimentStartSubject, draft: ExperimentStartDraft): string {
    const unit = draft.unit.trim();
    const value = readExperimentAim(subject, draft);
    const times = readExperimentAimTimes(draft.aim);
    const time = describeExperimentTime(draft.hours);
    return t('experiments.request', {
        objective: draft.objective.trim(),
        enough: `${t(`experiments.comparators.${draft.comparator}`)} ${draft.goodEnough.trim()} ${unit}`,
        aim: draft.aim === 'enough' || draft.way !== 'keep_trying' ? null
            : value !== null ? `${value} ${unit}` : times !== null ? t('experiments.aimTimes', { count: times }) : draft.ownAim.trim(),
        bold: t(`experiments.bold.${draft.boldness}.title`),
        limits: draft.way === 'keep_trying' ? t('experiments.optionsSummary', { tries: draft.maxTries, time }) : `${t(`experiments.ways.${draft.way}.title`)} · ${t('experiments.optionsSummaryTime', { time })}`,
        mustStay: draft.mustStay.map((item) => item.trim()).filter((item) => item !== ''),
        note: draft.note.trim(),
    });
}
