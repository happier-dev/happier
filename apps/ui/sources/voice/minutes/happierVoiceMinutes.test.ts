import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { happierVoiceAddMinutesLabel, projectHappierVoiceMinutes } from './happierVoiceMinutes';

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
