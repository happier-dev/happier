// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// `PRODUCT_ANALYTICS_THEME=dark` renders the same page on the dark theme for the side-by-side with the lab.
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(
    process.env.PRODUCT_ANALYTICS_THEME === 'dark'
      ? { theme: (await import('@/theme')).darkTheme as never }
      : undefined,
  ),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installWebLayoutBridge();

const { ProductAnalyticsSpecimen } =
  await import('@/components/dev/deployments/ProductAnalyticsSpecimen');
const { ModalProvider } = await import('@/modal');
const { PRODUCT_ANALYTICS_NOW } = await import('@/dev/testkit/fixtures/productAnalyticsFixtures');
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');

/** `PRODUCT_ANALYTICS_SHOTS=<dir>` keeps each measured frame as visual evidence beside the lab's. */
const shot = (name: string) =>
  process.env.PRODUCT_ANALYTICS_SHOTS
    ? {
        screenshotPath: `${process.env.PRODUCT_ANALYTICS_SHOTS}/${name}-${process.env.PRODUCT_ANALYTICS_THEME ?? 'light'}.png`,
      }
    : {};

it('stands the breakdown cards two by two on a desktop and recomposes the page for a phone', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="overview" phone={false} /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const desk = await measureWebLayout(host, {
      viewport: { width: 1440, height: 2000 },
      settle: (replay) => act(replay),
      ...shot('overview-desk'),
    });
    const pages = desk.rect(`${id}.card.pages`)!;
    const sources = desk.rect(`${id}.card.sources`)!;
    const devices = desk.rect(`${id}.card.devices`)!;
    expect(Math.abs(pages.top - sources.top)).toBeLessThan(2);
    expect(sources.left).toBeGreaterThan(pages.right - 2);
    expect(devices.top).toBeGreaterThan(pages.bottom - 2);
    // The KPI tiles share one row and the trend's deploy rail sits inside its card.
    expect(
      Math.abs(
        desk.rect(`${id}.kpi.visitors`)!.top -
          desk.rect(`${id}.kpi.conversionRate`)!.top,
      ),
    ).toBeLessThan(2);
    // Retention sits under the funnel across the column, its stickiness strip on the title's line.
    const retention = desk.rect(`${id}.retention`)!;
    expect(retention.top).toBeGreaterThan(desk.rect(`${id}.card.funnel`)!.bottom - 2);
    expect(Math.abs(desk.rect(`${id}.retention.mau`)!.top - retention.top)).toBeLessThan(24);

    const phone = await measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      settle: (replay) => act(replay),
      ...shot('overview-phone'),
    });
    const phonePages = phone.rect(`${id}.card.pages`)!;
    const phoneSources = phone.rect(`${id}.card.sources`)!;
    expect(phoneSources.top).toBeGreaterThan(phonePages.bottom - 2);
    // Two by two, then Conversion rate across the strip (BRIEF §12 phone).
    const visitors = phone.rect(`${id}.kpi.visitors`)!;
    expect(
      Math.abs(visitors.top - phone.rect(`${id}.kpi.visits`)!.top),
    ).toBeLessThan(2);
    expect(phone.rect(`${id}.kpi.pageviews`)!.top).toBeGreaterThan(
      visitors.bottom - 2,
    );
    expect(phone.rect(`${id}`)!.right).toBeLessThanOrEqual(390);
    // The cohort table keeps every column inside the 390 px card: no clipped D30 and no sideways scroll.
    const phoneRetention = phone.rect(`${id}.card.retention`)!;
    expect(phoneRetention.right).toBeLessThanOrEqual(390);
    const today = Math.floor(PRODUCT_ANALYTICS_NOW / 86_400_000) * 86_400_000;
    const d30 = phone.rect(`${id}.retention.cohort.${today}.d30`)!;
    expect(d30.width).toBeGreaterThan(0);
    expect(d30.right).toBeLessThanOrEqual(phoneRetention.right);
    expect(phone.rect(`${id}.retention.stickiness`)!.right).toBeLessThanOrEqual(phoneRetention.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('wraps the active filter chips and Clear all inside a 390 px phone line', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="filter" phone /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const phone = await measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      settle: (replay) => act(replay),
      ...shot('filter-phone'),
    });
    const line = phone.rect(`${id}.filter-line`);
    const clearAll = phone.rect(`${id}.clear-all`);
    expect(line.right).toBeLessThanOrEqual(phone.rect(id).right);
    expect(line.clipped ?? false).toBe(false);
    expect(clearAll.width).toBeGreaterThan(0);
    expect(clearAll.left).toBeGreaterThanOrEqual(line.left);
    expect(clearAll.right).toBeLessThanOrEqual(line.right);

    // The named-funnel strip wraps inside the funnel card on the same phone column.
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="funnels" phone /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const funnels = await measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      settle: (replay) => act(replay),
      ...shot('funnels-phone'),
    });
    const card = funnels.rect(`${id}.funnel`);
    for (const funnelId of ['pricing-to-signup', 'checkout', 'trial-activation']) {
      const pill = funnels.rect(`${id}.funnel.funnels:${funnelId}`);
      expect(pill.width).toBeGreaterThan(0);
      expect(pill.right).toBeLessThanOrEqual(card.right);
      expect(pill.clipped ?? false).toBe(false);
    }
    expect(funnels.rect(`${id}.funnel.new`).right).toBeLessThanOrEqual(card.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
