import * as React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginConnectedAccountAuthenticationV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { PublicProviderOfferV1 } from '@happier-dev/protocol/plans/providerOffersV1';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import { darkTheme } from '@/theme';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { resetProviderOffersResourceForTests } from '@/hooks/server/useProviderOffers';
import {
  primeServerFeaturesSnapshot,
  resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { t } from '@/text';

import { ConnectedAccountSignupOffer } from './ConnectedAccountSignupOffer';
import { readServiceSignupUrl } from '@/sync/domains/providerOffers/signupLink';

// The system browser is the boundary: the links open outside Happier.
const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({
  openExternalUrl: openBrowser,
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native-unistyles', async () => {
  const { darkTheme } = await import('@/theme');
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
});

function luminance(hex: string): number {
  const channels = hex.replace('#', '').match(/.{2}/g);
  if (!channels || channels.length !== 3) throw new Error(`Expected opaque RGB color: ${hex}`);
  const [r, g, b] = channels.map((value) => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const service = { pluginId: 'happier.machine.railway', localId: 'railway' };
// Railway's manifest shape: OAuth first, then the token method that names the sign-up page.
const authentication: Pick<PluginConnectedAccountAuthenticationV2, 'modes'> = {
  modes: [
    {
      id: 'token',
      title: 'Account API token',
      kind: 'manual',
      outcomeReconciliation: 'none',
      setup: {
        url: 'https://railway.com/account/tokens',
        signupUrl: 'https://railway.com/',
        checklist: [],
      },
      fields: [
        {
          id: 'token',
          title: 'API token',
          schema: { type: 'string', minLength: 1 },
          secret: true,
        },
      ],
    },
  ],
};
const railwayOffer = (
  kind: PublicProviderOfferV1['kind'],
  userBenefit?: string,
): PublicProviderOfferV1 => ({
  ...{ pluginId: service.pluginId, descriptorId: service.localId },
  kind,
  url: 'https://railway.com/?referralCode=hcloud',
  ...(userBenefit ? { userBenefit } : {}),
  validUntil: '2027-11-30T00:00:00.000Z',
});

// The read crosses the real request path (stored credentials, endpoint resolution): let it settle.
const flush = () =>
  act(async () => {
    for (let turn = 0; turn < 20; turn += 1)
      await new Promise((resolve) => setTimeout(resolve, 5));
  });

describe('ConnectedAccountSignupOffer', () => {
  const homes = createHomeGovernanceHarness();
  let offers: () => Response | Promise<Response>;
  let offerReads: string[];
  let dispose: (() => void) | null = null;

  async function onHome(serverUrl: string, paid: boolean) {
    await homes.addHome({ name: 'Signup', serverUrl, accountId: 'signup-account', currentAccount: true });
    const server = await upsertAndActivateServer({ serverUrl });
    const binding = await activateStorageAccountScope({
      serverId: server.id,
      accountId: 'signup-account',
    });
    dispose = () => binding.dispose();
    primeServerFeaturesSnapshot({
      serverId: server.id,
      snapshot: {
        status: 'ready',
        features: createRootLayoutFeaturesResponse({ features: { plans: { enabled: true, paid: { enabled: paid } } } }),
      },
    });
    return server.id;
  }
  const render = () =>
    renderScreen(
      <ConnectedAccountSignupOffer
        service={service}
        signupUrl={readServiceSignupUrl(authentication)}
        serviceName="Railway"
      />,
    );
  const setShowReferralLinks = (value: boolean) =>
    act(async () => {
      const state = getStorage().getState();
      state.applySettingsLocal({ showReferralLinks: value });
    });

  beforeEach(() => {
    resetProviderOffersResourceForTests();
    resetAccountPlanResourceForTests();
    offerReads = [];
    offers = () => Response.json({ offers: [] });
    setRuntimeFetch(async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/provider-offers')) {
        offerReads.push(url);
        return offers();
      }
      return homes.request(input, init);
    });
  });

  afterEach(async () => {
    await act(async () => {
      dispose?.();
      await homes.reset();
    });
    dispose = null;
    openBrowser.mockClear();
    vi.mocked(Modal.alert).mockClear();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
    await standardCleanup();
  });

  it('uses the external-link Action policy for both referral and plain-page links', async () => {
    const serverId = await onHome('https://qa-plans.example.test', true);
    offers = () => Response.json({ offers: [railwayOffer('referral_credit')] });
    await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
    const screen = await render();
    await flush();

    await screen.pressByTestIdAsync('connect-sheet:signup:create');
    await screen.pressByTestIdAsync('connect-sheet:signup:plain');

    expect(openBrowser).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
      expect.any(String), t('actionConfirmations.turnedOffMessage'), expect.any(Array),
    ));
  });

  it('discloses a referral credit with its benefit and opens the plain page without the referral', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    offers = () =>
      Response.json({
        offers: [railwayOffer('referral_credit', 'Get $20 of Railway credit')],
      });
    const screen = await render();
    await flush();

    expect(offerReads).toHaveLength(1);
    expect(offerReads[0]).toMatch(/region=[A-Z]{2}&platformMode=web/);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:benefit'),
    ).not.toHaveLength(0);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:disclosure'),
    ).not.toHaveLength(0);
    await act(async () => {
      await screen.findByTestId('connect-sheet:signup:create').props.onPress();
    });
    await act(async () => {
      await screen.findByTestId('connect-sheet:signup:plain').props.onPress();
    });
    expect(openBrowser.mock.calls.map(([url]) => url)).toEqual([
      'https://railway.com/?referralCode=hcloud',
      'https://railway.com/',
    ]);
  });

  it('opens the plugin sign-up page with no disclosure when referral links are off', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    offers = () =>
      Response.json({
        offers: [railwayOffer('referral_credit', 'Get $20 of Railway credit')],
      });
    await setShowReferralLinks(false);
    const screen = await render();
    await flush();

    expect(
      screen.findAllHostsByTestId('connect-sheet:signup'),
    ).not.toHaveLength(0);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:disclosure'),
    ).toHaveLength(0);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:benefit'),
    ).toHaveLength(0);
    await act(async () => {
      await screen.findByTestId('connect-sheet:signup:create').props.onPress();
    });
    expect(openBrowser.mock.calls.map(([url]) => url)).toEqual([
      'https://railway.com/',
    ]);
  });

  it('opens the plain page on an iPhone without asking for offers when referral links are off', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    await setShowReferralLinks(false);
    const os = vi.spyOn(Platform, 'OS', 'get').mockReturnValue('ios');
    try {
      const screen = await render();
      expect(screen.findAllHostsByTestId('connect-sheet:signup')).not.toHaveLength(0);
      expect(offerReads).toHaveLength(0);
    } finally {
      os.mockRestore();
    }
  });

  it('shows a promo benefit without the referral disclosure', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    offers = () =>
      Response.json({ offers: [railwayOffer('promo', 'Get $250 of credit')] });
    const screen = await render();
    await flush();

    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:benefit'),
    ).not.toHaveLength(0);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:disclosure'),
    ).toHaveLength(0);
  });

  it('falls back to the plain sign-up page when the offers read fails', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    offers = () => new Response('down', { status: 503 });
    const screen = await render();
    await flush();

    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:create'),
    ).not.toHaveLength(0);
    expect(
      screen.findAllHostsByTestId('connect-sheet:signup:disclosure'),
    ).toHaveLength(0);
  });

  it.each([
    ['an empty answer', () => Response.json({ offers: [] })],
    ['a failed read', () => new Response('down', { status: 503 })],
  ])('offers no referral from an earlier open while a reopened read is pending, then settles on %s', async (_name, settle) => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    // An earlier case turned referral links off in the shared settings store.
    await setShowReferralLinks(true);
    offers = () => Response.json({ offers: [railwayOffer('referral_credit', 'Get $20 of Railway credit')] });
    const first = await render();
    await flush();
    expect(first.findAllHostsByTestId('connect-sheet:signup:benefit')).not.toHaveLength(0);
    await first.unmount();

    const held = createDeferred<Response>();
    offers = () => held.promise;
    const reopened = await render();
    await flush();
    expect(offerReads).toHaveLength(2);
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:create')).toHaveLength(0);
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:benefit')).toHaveLength(0);

    await act(async () => held.resolve(settle()));
    await flush();
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:benefit')).toHaveLength(0);
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:disclosure')).toHaveLength(0);
    await act(async () => {
      await reopened.findByTestId('connect-sheet:signup:create')!.props.onPress();
    });
    expect(openBrowser.mock.calls.map(([url]) => url)).toEqual(['https://railway.com/']);
  });

  it.each([
    ['an empty answer', () => Response.json({ offers: [] })],
    ['a failed read', () => new Response('down', { status: 503 })],
  ])('ignores a pending referral from the closed sheet when the reopened read settles on %s', async (_name, settle) => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    await setShowReferralLinks(true);
    const late = createDeferred<Response>();
    offers = () => late.promise;
    const first = await render();
    await vi.waitFor(() => expect(offerReads).toHaveLength(1));

    const sibling = await render();
    await flush();
    expect(offerReads).toHaveLength(1);
    await first.unmount();
    await sibling.unmount();

    const held = createDeferred<Response>();
    offers = () => held.promise;
    const reopened = await render();
    await flush();

    await act(async () => late.resolve(Response.json({ offers: [railwayOffer('referral_credit', 'Get $20 of Railway credit')] })));
    await flush();
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:benefit')).toHaveLength(0);
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:disclosure')).toHaveLength(0);
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:create')).toHaveLength(0);
    expect(offerReads).toHaveLength(2);

    await act(async () => held.resolve(settle()));
    await flush();
    expect(reopened.findAllHostsByTestId('connect-sheet:signup:benefit')).toHaveLength(0);
    await act(async () => {
      await reopened.findByTestId('connect-sheet:signup:create')!.props.onPress();
    });
    expect(openBrowser.mock.calls.map(([url]) => url)).toEqual(['https://railway.com/']);
  });

  it('shows nothing and reads nothing on a custom Home with limits only', async () => {
    await onHome('https://happier.self-hosted.test', false);
    const screen = await render();
    await flush();

    expect(screen.findAllHostsByTestId('connect-sheet:signup')).toHaveLength(0);
    expect(offerReads).toHaveLength(0);
  });

  it('shows nothing and reads nothing when paid plans are off', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, false);
    const screen = await render();
    await flush();

    expect(screen.findAllHostsByTestId('connect-sheet:signup')).toHaveLength(0);
    expect(offerReads).toHaveLength(0);
  });

  it('keeps the signup question readable on the dark Connect sheet', async () => {
    await onHome(HAPPIER_CLOUD_SERVER_URL, true);
    const screen = await render();
    await flush();

    const question = screen.findAll((node) => typeof node.type === 'string'
      && node.props.accessibilityRole === 'header')[0];
    expect(question).toBeDefined();
    const foreground = StyleSheet.flatten(question.props.style)?.color ?? '#000000';
    const background = darkTheme.colors.surface.base;
    const bright = Math.max(luminance(foreground), luminance(background));
    const dim = Math.min(luminance(foreground), luminance(background));
    expect((bright + 0.05) / (dim + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
