import { t } from '@/text';

import { readMomentParts } from './formatMoment';

/** "resets 22:37": when a limit starts over, with the word its language puts before a time, a day or a date. */
export function formatLimitReset(atMs: number, nowMs: number): string {
  return t('usage.board.plans.capacityResets', { time: t('usage.board.plans.resetMoment', readMomentParts(atMs, nowMs)) });
}
