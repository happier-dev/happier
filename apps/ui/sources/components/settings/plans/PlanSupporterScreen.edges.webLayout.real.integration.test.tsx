// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { invalidateAccountPlan, resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { t } from '@/text';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/qr', () => ({ QRCode: () => null }));

installWebLayoutBridge();
// The Home's HTTP and the Account credential are the boundary; the plan read, the feature decisions and the page stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { ItemGroupDefaultSurfaceProvider } = await import('@/components/ui/lists/ItemGroup');
const { PlanSupporterScreen } = await import('./PlanSupporterScreen');

function setViewport(width: number, height: number) {
  for (const [target, key, value] of [
    [document.documentElement, 'clientWidth', width],
    [document.documentElement, 'clientHeight', height],
    [window.screen, 'width', width],
    [window.screen, 'height', height],
    [window, 'innerWidth', width],
    [window, 'innerHeight', height],
  ] as const) Object.defineProperty(target, key, { configurable: true, value });
  window.dispatchEvent(new Event('resize'));
}

const limits = (days: number, pins: number, hostedCustody: boolean) => ({
  sessionRetentionDays: days, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: pins,
  artifactStorageBytes: 500_000_000, ...(hostedCustody ? { voiceMinutesPerMonth: 60, includedManagedServers: 3 } : {}),
});
const price = (amountMinor: number) => ({ interval: 'month' as const, amountMinor, currency: 'usd', checkoutUrl: 'https://buy.example.test/x' });
const plan: AccountPlanResponseV1 = {
  plan: null,
  limits: limits(60, 50, false),
  usage: { pinnedSessions: 31, artifactStorageBytes: 1_000_000 },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
  customerReferralsAvailable: true,
  offers: {
    plans: [
      { id: 'plus', name: 'Plus', limits: limits(365, 500, false), prices: [price(699)] },
      { id: 'pro', name: 'Pro', limits: limits(365, 1000, true), prices: [price(1900)] },
    ],
    baseLimits: limits(60, 50, false), graceDays: 90, teams: null, supporter: null, portalUrl: null,
  },
};

let binding: Readonly<{ dispose(): void }> | null = null;
beforeEach(async () => {
  await homes.reset();
  resetAccountPlanResourceForTests();
});
afterEach(() => {
  binding?.dispose();
  binding = null;
});

it('reads the plan for an unfocused visible pane and stops refreshing when it becomes hidden', async () => {
  const serverId = await homes.addHome({
    name: 'Happier Cloud', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId: 'account-1',
    accountEncryptionMode: 'plain', currentAccount: true, plansEnabled: true, paidPlansEnabled: true,
  });
  binding = await activateStorageAccountScope({ serverId, accountId: 'account-1' });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: plan }) });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
  const render = (presented: boolean) => act(async () => root.render(
    <DestinationInstanceContext.Provider value={{
      tabId: 'plans', ref: { kind: 'settings', params: {} }, pathname: '/settings/plans',
      focused: false, visible: presented, isFocused: () => false,
      navigation,
    }}>
      <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
        <ItemGroupDefaultSurfaceProvider value="flat"><PlanSupporterScreen plans supporter /></ItemGroupDefaultSurfaceProvider>
      </PluginSurfaceFocusEligibilityProvider>
    </DestinationInstanceContext.Provider>,
  ));
  const planReads = () => homes.requestsFor('/v1/account/plan').length
    + homes.requestsFor('/v1/account/plan?includeQuota=1').length;
  try {
    await render(false);
    expect(planReads()).toBe(0);
    await render(true);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(planReads()).toBe(1);
      expect(homes.requestsFor('/v1/account/plan?includeQuota=1')).toHaveLength(1);
      expect(host.querySelector('[data-testid="plan-ladder"]')).not.toBeNull();
    }, { timeout: 10_000, interval: 50 });
    await render(false);
    await act(async () => invalidateAccountPlan());
    expect(planReads()).toBe(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([
  { name: 'projected offers', projected: true, localVoiceEnabled: true },
  { name: 'a legacy Home', projected: false, localVoiceEnabled: true },
  { name: 'projected offers with Voice switched off', projected: true, localVoiceEnabled: false },
])('uses the correct Voice Pack availability over two Plans opens with $name', async ({ projected, localVoiceEnabled }) => {
  const serverId = await homes.addHome({
    name: 'Happier Cloud', serverUrl: HAPPIER_CLOUD_SERVER_URL, accountId: 'account-voice',
    accountEncryptionMode: 'plain', currentAccount: true, plansEnabled: true, paidPlansEnabled: true,
    hostedVoiceEnabled: true,
  });
  binding = await activateStorageAccountScope({ serverId, accountId: 'account-voice' });
  // The balance transport uses the applied Home URL. The storage helper seeds a placeholder URL.
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const voicePacks = [{ minutes: 200, amountMinor: 1200, currency: 'USD' }];
  homes.answer(serverId, 'GET /v1/account/plan', { body: {
    ...plan, offers: { ...plan.offers, ...(projected && { voicePacks }) },
  } });
  homes.answer(serverId, 'GET /v1/voice/balance', { body: {
    remainingSeconds: 120, monthlyIncludedSeconds: 120, packRemainingSeconds: 0,
    resetsAt: '2027-01-01T00:00:00Z', planId: null, canPurchaseTopUp: true, packOffers: voicePacks, status: 'ready',
  } });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const storage = getStorage();
  const { featureToggles } = storage.getState().settings;
  const packRow = () => host.querySelector('[data-testid="plan-add-on-voice"]');
  try {
    storage.getState().applySettingsLocal({ featureToggles: { ...featureToggles, voice: localVoiceEnabled } });
    for (let open = 0; open < 2; open++) {
      await act(async () => root.render(<PlanSupporterScreen plans supporter />));
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(host.querySelector('[data-testid="plan-ladder"]')).not.toBeNull();
      }, { timeout: 60_000, interval: 50 });
      if (localVoiceEnabled) {
        await vi.waitFor(() => expect(packRow()?.textContent).toContain('$12'), { timeout: 60_000, interval: 50 });
      } else {
        expect(packRow()).toBeNull();
      }
      if (!projected) {
        await vi.waitFor(() => expect(homes.requestsFor('/v1/voice/balance')).toHaveLength(open + 1), { timeout: 60_000, interval: 50 });
      }
      await act(async () => root.render(null));
      expect(homes.requestsFor('/v1/voice/balance')).toHaveLength(projected ? 0 : open + 1);
    }
  } finally {
    await act(async () => root.unmount());
    storage.getState().applySettingsLocal({ featureToggles });
    host.remove();
  }
});

// Design acceptance T1: the section titles, the first plan, the limits' dividers and the closing text each started on
// their own edge (424, 436, 408 and 471 at 1440).
it.each([
  ['a wide page', 1092],
  ['a phone', 390],
])('starts the titles, the first plan, the dividers and the closing text on one edge on %s', async (_name, width) => {
  const viewport = { width, height: 2600 };
  setViewport(viewport.width, viewport.height);
  const serverId = await homes.addHome({
    name: 'Happier Cloud',
    serverUrl: HAPPIER_CLOUD_SERVER_URL,
    accountId: 'account-1',
    accountEncryptionMode: 'plain',
    currentAccount: true,
    plansEnabled: true,
    paidPlansEnabled: true,
  });
  binding = await activateStorageAccountScope({ serverId, accountId: 'account-1' });
  homes.answer(serverId, 'GET /v1/account/plan', { select: () => ({ body: plan }) });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <div style={{ width }}>
        <ItemGroupDefaultSurfaceProvider value="flat"><PlanSupporterScreen plans supporter /></ItemGroupDefaultSurfaceProvider>
      </div>,
    ));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(host.querySelector('[data-testid="plan-ladder"]')).not.toBeNull();
    }, { timeout: 60_000, interval: 50 });
    const title = t('planSurface.quota.title');
    const trust = t('planSurface.trustLine');
    const layout = await measureWebLayout(host, {
      viewport, texts: [title, trust], settle: (replay: () => void | Promise<void>) => act(replay),
    });
    const firstFact = [...layout.rects.keys()].find((id) => id.startsWith('plan-ladder-fact-'))!;
    const edge = Math.round(layout.textRects(title)[0]!.left);
    expect({
      firstPlan: Math.round(layout.rect(firstFact).left),
      custody: Math.round(layout.rect('plan-custody-line').left),
      divider: Math.round(layout.rects.get('plan-quota-storage-rule')?.[0]?.left ?? -1),
      trust: Math.round(layout.textRects(trust)[0]!.left),
    }).toEqual({ firstPlan: edge, custody: edge, divider: edge, trust: edge });
    // Design acceptance: the code's button stood as a row of its own, and Star and Funding each in a group of their own.
    const code = layout.rect('plan-referral-code');
    const apply = layout.rect('plan-referral-apply');
    const star = layout.rect('plan-star-github');
    expect({
      applyBesideCode: apply.left >= code.left + code.width && apply.top < code.top + code.height && apply.left + apply.width <= width,
      fundingUnderStar: Math.abs(layout.rect('plan-funding-entry').top - (star.top + star.height)) <= 1,
    }).toEqual({ applyBesideCode: true, fundingUnderStar: true });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 300_000);
