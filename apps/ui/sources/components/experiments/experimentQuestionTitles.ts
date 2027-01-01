import { t } from '@/text';

import { isExperimentMeasuredTwice, type ExperimentTry, type ExperimentView } from './experimentView';
import type { ExperimentVisitorNow } from './experimentVisitorView';

/** What is asked between two tries. */
export function describeExperimentTryQuestion(view: ExperimentView, item: ExperimentTry): string {
    return item.value === null ? item.name
        : t('experiments.rounds.askTitle', { name: item.name, value: view.measure.format(item.value), twice: isExperimentMeasuredTwice(view, item) });
}

/** What is asked after a round with visitors. */
export function describeExperimentVisitorQuestion({ asks, favoured, next }: Pick<Extract<ExperimentVisitorNow, { kind: 'question' }>, 'asks' | 'favoured' | 'next'>): string {
    const showsNext = asks.includes('next_round') && next.length > 0;
    if (favoured) return showsNext ? t('experimentVisitors.question.favoursAndNext', { name: favoured.name, next: next.length })
        : t('experimentVisitors.question.favours', { name: favoured.name });
    return asks.includes('winner') ? t('experimentVisitors.question.noWinner') : t('experimentVisitors.question.ready', { count: next.length });
}
