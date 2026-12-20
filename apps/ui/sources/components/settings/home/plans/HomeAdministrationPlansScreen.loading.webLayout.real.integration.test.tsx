// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { homePlansEditorReadFixture } from '@/dev/testkit/fixtures/homePlansEditorFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const { View, ScrollView, Text } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return createReanimatedModuleMock({
    hostComponents: { View, ScrollView, Text },
  });
});
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const { HomeAdministrationPlansScreen } =
  await import('./HomeAdministrationPlansScreen');
const { HOME_PLANS_SECTION_SHAPE, homePlansSectionTitle } =
  await import('./homePlansEditorModel');

const PHONE = { width: 390, height: 2300 };

/** A phone window: the page decides phone from the window, before any layout. */
function setViewport(width: number, height: number) {
  for (const [target, key, value] of [
    [document.documentElement, 'clientWidth', width],
    [document.documentElement, 'clientHeight', height],
    [window.screen, 'width', width],
    [window.screen, 'height', height],
    [window, 'innerWidth', width],
    [window, 'innerHeight', height],
  ] as const)
    Object.defineProperty(target, key, { configurable: true, value });
  window.dispatchEvent(new Event('resize'));
}

const settle = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

// Lab apPlans-loading at 390: the loading shape held no place for the plan switch, so every section moved down by the
// switch's height when the limits landed.
it('holds the plan switch slot on a phone while the limits load, so no section moves when they land', async () => {
  setViewport(PHONE.width, PHONE.height);
  const serverId = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: 'account-ada',
    plansEnabled: true,
    paidPlansEnabled: true,
  });
  harness.answer(serverId, '/v1/home/governance/get', {
    body: homeGovernanceProjectionFixture(),
  });
  let land!: () => void;
  harness.answer(serverId, '/v1/home/plans/editor/read', {
    respondAfter: new Promise<void>((resolve) => {
      land = resolve;
    }),
    body: homePlansEditorReadFixture(),
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <div style={{ width: PHONE.width }}>
          <HomeAdministrationPlansScreen serverId={serverId} />
        </div>,
      ),
    );
    await settle(800);
    const titles = HOME_PLANS_SECTION_SHAPE.map(({ id }) =>
      homePlansSectionTitle(id),
    );
    const options = {
      viewport: PHONE,
      texts: titles,
      settle: (replay: () => void | Promise<void>) => act(replay),
    };
    const loading = await measureWebLayout(host, options);
    expect(loading.rects.has('home-plans-loading')).toBe(true);

    land();
    // The editor lands when its held read answers, not after a fixed delay a loaded runner can outlast.
    await vi.waitFor(async () => {
      await settle(50);
      expect(host.querySelector('[data-testid="home-plans-editor"]')).not.toBeNull();
    }, { timeout: 60_000, interval: 50 });
    await settle(300);
    const loaded = await measureWebLayout(host, options);
    const landed = [...loaded.rects.keys()].filter((id) => id.startsWith('home-'));
    expect(landed.includes('home-plans-editor'), landed.join(' ')).toBe(true);
    expect(landed.includes('home-plans-plan:pro'), landed.join(' ')).toBe(true);

    // Every section title stands where the loading shape put it, measured from the top of the page's body (the
    // header's facts line can wrap differently once the Home names its Team plan; that is the header's own line).
    const titleOffsets = (
      measurement: Awaited<ReturnType<typeof measureWebLayout>>,
      body: string,
    ) =>
      titles.map((title) => {
        const boxes = measurement.textRects(title);
        expect(boxes.length, title).toBeGreaterThan(0);
        return Math.round(boxes[0]!.top - measurement.rect(body).top);
      });
    expect(titleOffsets(loaded, 'home-plans-editor')).toEqual(
      titleOffsets(loading, 'home-plans-loading'),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 300_000);
