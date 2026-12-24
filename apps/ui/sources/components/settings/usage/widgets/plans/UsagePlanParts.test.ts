import * as React from 'react';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { collectNodeText, renderScreen, standardCleanup } from '@/dev/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getPreferredLanguage,
  preloadTranslationsForSettings,
  setPreferredLanguageFromSettings,
  t,
} from '@/text';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

import { formatPlanCountdown, formatPlanResetPhrase, planAccountStatesMode, planPaceReasonText, readPlanAccountsStatement, planWindowStatement, UsagePlanAccountStates } from './UsagePlanParts';
import type { UsagePlanAccount, UsagePlanWindow } from './usagePlansModel';
import type { UsagePlanAccountName } from './useUsagePlans';

const previousLanguage = getPreferredLanguage();
beforeEach(async () => {
  await preloadTranslationsForSettings('en');
  setPreferredLanguageFromSettings('en');
});
afterEach(() => {
  standardCleanup();
  setPreferredLanguageFromSettings(previousLanguage);
});

const now = new Date(2026, 9, 10, 12).getTime();
const date = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(getPreferredLanguage(), options).format(at);

describe('exhausted-window presentation', () => {
  it('gives observed exhaustion priority over a depletion projection, preserving future and unknown cases', () => {
    const window: UsagePlanWindow = { key: 'weekly', meterId: 'weekly', label: 'Weekly', remainingFraction: 0,
      resetAtMs: now + 3600000, windowDurationMs: 7200000, tone: 'danger', estimated: false, comparable: true,
      paceUnavailable: null, pace: { evenPaceRemainingFraction: 0.5, projectedRemainingFraction: 0,
        projectedUsedFraction: 1.2, depletesAtMs: now, observedCurve: [], qualification: 'confirmed',
        sampleCount: 2, empiricalRange: null, windowStartAtMs: now - 3600000 } };
    expect(planWindowStatement(window, now)).toMatchObject({ kind: 'used_up', tone: 'warning' });
    expect(planWindowStatement({ ...window, pace: null }, now)).toMatchObject({ kind: 'used_up' });
    expect(planWindowStatement({ ...window, resetAtMs: null }, now).text).toContain(t('usage.board.plans.resetNotGiven'));
    expect(planWindowStatement({ ...window, remainingFraction: 0.1 }, now)).toMatchObject({ kind: 'depletes' });
    expect(planWindowStatement({ ...window, remainingFraction: null, pace: null }, now)).toMatchObject({ kind: 'unavailable' });
  });
});

describe('a window reset, said one way', () => {
  const HOUR = 3_600_000;
  it('names the reset with its noun wherever a window is ahead, and says a passed one has reset', () => {
    const ahead = t('usage.board.plans.capacityResets', { time: t('connectedServicesCollection.meterResetsIn', {
      time: t('connectedServices.quota.duration.daysHours', { days: 2, hours: 4 }) }) });
    expect(formatPlanResetPhrase(now + 52 * HOUR, now)).toBe(ahead);
    expect(formatPlanResetPhrase(now - HOUR, now)).toBe(t('usage.board.plans.resetPassed'));
    expect(formatPlanCountdown(now - HOUR, now)).toBe(t('usage.board.plans.resetPassed'));
    expect(formatPlanResetPhrase(now - HOUR, now)).not.toBe(t('connectedServices.quota.duration.outdated'));
  });

  it('says a window whose reset has passed waits for its next reading, and an ended one is outside its window', () => {
    const window: UsagePlanWindow = { key: 'five', meterId: 'five', label: 'Five-hour', remainingFraction: 0.4,
      resetAtMs: now - HOUR, windowDurationMs: 5 * HOUR, tone: 'neutral', estimated: false, comparable: true,
      paceUnavailable: 'outside_window', pace: null };
    expect(planWindowStatement(window, now)).toMatchObject({ kind: 'unavailable', text: t('usage.board.plans.paceAwaitingReading') });
    expect(planPaceReasonText('outside_window')).toBe(t('usage.board.plans.paceAwaitingReading'));
    expect(planPaceReasonText('outside_window', 'ended')).toBe(t('usage.board.plans.paceOutsideWindow'));
  });
});

describe('readPlanAccountsStatement', () => {
  const account = (id: string, status: UsagePlanAccount['state']['status'], current: boolean, asOfMs?: number) =>
    ({ key: id, accountId: id, state: { source: 'quota', status, ...(asOfMs ? { asOfMs } : {}) },
      read: current ? { current: {} } : null, observedAtMs: current ? now : null }) as unknown as UsagePlanAccount;
  const nameOf = (entry: UsagePlanAccount): UsagePlanAccountName => ({
    title: entry.accountId, qualifier: '', serviceLabel: 'Claude', legacyServiceId: null,
  });

  it('states one shared partial read once, for every account, with the oldest time', () => {
    const statement = readPlanAccountsStatement([
      account('a', 'stale', true, now - 2000), account('b', 'stale', true, now - 1000), account('c', 'partial', false),
    ], nameOf);
    expect(statement).toMatchObject({ kind: 'partial', asOf: now - 2000, accounts: 3 });
    expect(statement?.other?.reason).toBe('Partial history');
  });

  it('says an older reading by its time alone, never as partial history (acceptance 11-22 #24)', () => {
    const statement = readPlanAccountsStatement([account('a', 'stale', true, now - 2000), account('b', 'stale', true, now - 1000)], nameOf);
    expect(statement).toMatchObject({ kind: 'partial', asOf: now - 2000, other: { kind: 'partial', reason: '' } });
  });

  it('names only the affected accounts and lets a failure lead', () => {
    const statement = readPlanAccountsStatement([
      account('fresh', 'available', true), account('lost', 'error', true), account('slow', 'pending', false),
    ], nameOf);
    expect(statement).toMatchObject({ kind: 'failed', accounts: 2 });
    expect(statement?.other?.reason).toBe(t('usage.board.page.coverageFailed', { sources: 'lost, slow' }));
  });

  it.each(['pending', 'error'] as const)('renders the held accounts and the separate %s reason on the same line', async (status) => {
    const accountWithRefusal = (id: string): UsagePlanAccount => {
      const entry = account(id, 'error', false);
      return { ...entry, state: { ...entry.state, source: `quota:${id}`, errorCode: 'ownership_unproven' } };
    };
    const accounts = [accountWithRefusal('Work'), accountWithRefusal('Research'), account('spare', status, false)];
    const slice = resolveUsagePageAggregation({ queries: [normalizeUsageQuery({})], nowMs: now },
      bundledUsageModelPriceCatalog).results[0]!;
    const screen = await renderScreen(React.createElement(UsagePlanAccountStates, {
      accounts, nameOf, slice, testID: 'plan-state', onRetry: () => {}, leadsAccountStates: true,
    }));

    const line = screen.findHostByTestId('plan-state-text');
    expect(line).not.toBeNull();
    const text = collectNodeText(line!).join('');
    expect(text).toContain(t('connectedServices.errors.quotaOwnershipUnproven', {
      accounts: t('connectedServices.purposeTargets.poolAccounts', { count: 2 }),
    }));
    expect(text).toContain(status === 'pending'
      ? t('usage.board.page.coveragePending', { sources: t('connectedServices.purposeTargets.poolAccounts', { count: 1 }) })
      : t('usage.board.page.coverageFailed', { sources: 'spare' }));
  });

  it('says nothing when every account read is current', () => {
    expect(readPlanAccountsStatement([account('a', 'available', true), account('b', 'partial', true)], nameOf)).toBeNull();
  });

  it.each(['available', 'stale'] as const)('states partial history beside an %s head', (status) => {
    const entry = account('a', status, true, now - 2000);
    const partial = { ...entry, read: { ...entry.read!, pageFacts: { historyStatus: 'partial' } } } as UsagePlanAccount;
    expect(readPlanAccountsStatement([partial], nameOf)).toMatchObject({
      kind: 'partial', asOf: now - 2000, accounts: 1, other: { reason: 'Partial history' },
    });
  });

  it('counts outstanding accounts, clears settled reads and never calls an unissued read pending', () => {
    const accounts = [account('a', 'pending', true), account('b', 'pending', true), account('c', 'available', true)];
    expect(readPlanAccountsStatement(accounts, nameOf)).toMatchObject({ kind: 'pending', accounts: 2 });
    expect(readPlanAccountsStatement(accounts, nameOf)?.other?.reason).toBe(t('usage.board.page.coveragePending', {
      sources: t('connectedServices.purposeTargets.poolAccounts', { count: 2 }),
    }));
    expect(readPlanAccountsStatement(accounts.map(entry => ({ ...entry, state: { ...entry.state, status: 'available' } })), nameOf)).toBeNull();
    expect(readPlanAccountsStatement([account('unissued', 'not_loaded', false)], nameOf)?.kind).toBe('partial');
  });

  it('keeps first-read coverage pending when an unanswered account follows an unobserved answer', () => {
    const accounts = [account('observed', 'available', true), account('unobserved', 'partial', false), account('reading', 'pending', false)];
    expect(readPlanAccountsStatement(accounts, nameOf)).toMatchObject({ kind: 'pending' });
    expect(readPlanAccountsStatement(accounts, nameOf)?.other?.reason).toBe(t('usage.board.page.coveragePending', {
      sources: t('connectedServices.purposeTargets.poolAccounts', { count: 1 }),
    }));
    expect(readPlanAccountsStatement(accounts.slice(0, 2), nameOf)?.kind).toBe('partial');
  });
});

describe('planAccountStatesMode', () => {
  it('holds a body with nothing to draw on the first-load skeleton while the page header names the pending read', () => {
    const quota = [{ source: 'quota:work', status: 'pending' as const }];
    expect(planAccountStatesMode('pending', true, true, quota)).toBe('reading');
    // Beside other content the header's mention is enough, and a host without the header keeps the line.
    expect(planAccountStatesMode('pending', true, false, quota)).toBe('hidden');
    expect(planAccountStatesMode('pending', false, true, quota)).toBe('line');
  });
  it('lets the page carry a shared quota failure and keeps a standalone failure as a line', () => {
    const quota = [{ source: 'quota:work', status: 'error' as const }];
    // A body with nothing else to draw still says why in one line; the page header keeps the Retry (acceptance 11-22 #21).
    expect(planAccountStatesMode('failed', true, true, quota)).toBe('reason');
    expect(planAccountStatesMode('failed', true, false, quota)).toBe('hidden');
    expect(planAccountStatesMode('failed', false, true, quota)).toBe('line');
  });
});
