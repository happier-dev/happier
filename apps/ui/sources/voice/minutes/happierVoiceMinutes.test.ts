import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import {
  formatHappierVoiceDuration,
  formatHappierVoiceLastCall,
  formatHappierVoiceMonthPair,
  happierVoiceAddMinutesLabel,
  projectHappierVoiceMinutes,
} from './happierVoiceMinutes';

const empty = {
  remainingSeconds: 0,
  monthlyIncludedSeconds: 30 * 60,
  packRemainingSeconds: 0,
  resetsAt: '2027-01-01T00:00:00Z',
  planId: 'plus',
  canPurchaseTopUp: true,
  packOffers: [{ minutes: 75, amountMinor: 875, currency: 'EUR' }, { minutes: 240, amountMinor: 2195, currency: 'EUR' }],
  status: 'depleted',
} as const;

describe('happierVoiceAddMinutesLabel', () => {
  it('names the pack and its price once no minutes are left', () => {
    expect(happierVoiceAddMinutesLabel(projectHappierVoiceMinutes({ ...empty, packOffers: [...empty.packOffers] })))
      .toBe(t('settingsVoice.pages.minutes.addPack', { minutes: 75, amount: '€8.75' }));
  });

  it('stays a plain Add minutes while minutes remain', () => {
    expect(happierVoiceAddMinutesLabel(projectHappierVoiceMinutes({
      ...empty, packOffers: [...empty.packOffers], remainingSeconds: 240, status: 'low',
    }))).toBe(t('settingsVoice.pages.minutes.addMinutes'));
  });
});

describe('projectHappierVoiceMinutes', () => {
  const cases = [30, 60, 61].flatMap(includedSeconds =>
    [0, 7].flatMap(packSeconds =>
      [includedSeconds, Math.floor(includedSeconds / 2), 0].map(monthlySeconds => ({
        includedSeconds, packSeconds, monthlySeconds,
      })),
    ),
  );

  it.each(cases)('keeps the $includedSeconds-second grant and $packSeconds pack seconds at $monthlySeconds monthly seconds', ({
    includedSeconds, packSeconds, monthlySeconds,
  }) => {
    const remainingSeconds = monthlySeconds + packSeconds;
    const capacity = includedSeconds + packSeconds;
    const minutes = projectHappierVoiceMinutes({
      ...empty, packOffers: [...empty.packOffers], monthlyIncludedSeconds: includedSeconds,
      remainingSeconds, packRemainingSeconds: packSeconds, status: remainingSeconds > 0 ? 'low' : 'depleted',
    });
    expect(minutes).toMatchObject({
      remainingSeconds,
      month: {
        includedSeconds,
        remainingSeconds: monthlySeconds,
        fillFraction: monthlySeconds / includedSeconds,
        meterWeight: includedSeconds,
      },
      packRemainingSeconds: packSeconds,
      packMeterWeight: packSeconds ? Math.max(packSeconds, capacity * 0.1) : 0,
    });
    expect(minutes.lightProgress).toBeCloseTo(remainingSeconds ? 0.18 + 0.82 * remainingSeconds / capacity : 0);
  });
});

describe('Happier Voice amounts as a person reads them', () => {
  /** An amount, and each part of the last call, stays on one line. */
  const joined = (text: string) => text.replace(/ /g, '\u00a0');
  const project = (includedSeconds: number, monthlySeconds: number, lastCall?: { monthlySeconds: number; packSeconds: number }) =>
    projectHappierVoiceMinutes({
      ...empty, packOffers: [...empty.packOffers], monthlyIncludedSeconds: includedSeconds, remainingSeconds: monthlySeconds,
    }, lastCall);

  it.each([[0, '0 min'], [1, '1 s'], [59, '59 s'], [60, '1 min'], [61, '1 min'], [1792, '29 min'], [1800, '30 min']])(
    'reads %i seconds as %s', (seconds, text) => {
      expect(formatHappierVoiceDuration(seconds)).toBe(joined(text));
    });

  it.each([
    [1800, 1800, '30', '30 min'],
    [1800, 1792, '29', '30 min'],
    [1800, 30, '30 s', '30 min'],
    [1800, 0, '0', '30 min'],
    [61, 61, '1', '1 min'],
    [61, 59, '59 s', '1 min'],
    [30, 30, '30', '30 s'],
    [30, 0, '0', '30 s'],
  ])('of a %i-second month with %i left says %s of %s', (included, left, leftText, totalText) => {
    const { month } = project(included, left);
    expect(month && formatHappierVoiceMonthPair(month)).toEqual({ left: joined(leftText), total: joined(totalText) });
  });

  it.each([
    [{ monthlySeconds: 192, packSeconds: 0 }, ['4 min from this month']],
    [{ monthlySeconds: 0, packSeconds: 120 }, ['2 min from a pack']],
    [{ monthlySeconds: 30, packSeconds: 120 }, ['30 s from this month', '2 min from a pack']],
    [{ monthlySeconds: 0, packSeconds: 0 }, null],
    [undefined, null],
  ])('names only what the last call used: %o', (lastCall, parts) => {
    expect(formatHappierVoiceLastCall(project(1800, 600, lastCall))).toBe(parts && `Last call: ${parts.map(joined).join(' · ')}`);
  });
});
