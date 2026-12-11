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

/**
 * Phone funnel (lab native-analytics-1202 overview at 390 px, live audit VNA-04): each step's event or page and its
 * predicate read whole beside the step's figures. They were cut to `purchase_complet…` and `$pageview · path = …`.
 */
it('reads every funnel step name and predicate whole on a 390 px phone', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product.funnel';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="overview" phone /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const phone = await measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      settle: (replay) => act(replay),
      ...shot('funnel-phone'),
    });
    const texts = [...phone.rects.keys()].filter((key) => /^.+\.step\.\d+\.(title|detail)$/.test(key) && key.startsWith(id));
    expect(texts.length).toBeGreaterThanOrEqual(4);
    for (const key of texts) {
      const text = phone.rect(key);
      expect({ key, clipped: text.clipped ?? false }).toEqual({ key, clipped: false });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

/**
 * KPI tiles take the data owner's metric numerals: the full step on a desktop strip, the compact step in the phone
 * grid (lab native-analytics-1202: 30/36 desktop, 24/30 phone), with each tile's label one card inset from the card's
 * edge rather than the card's inset plus the tile's own (live audit VNA-03: label at x45 inside a card at x16).
 */
it('sets the KPI numerals by width and keeps the tiles on the card inset', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product';
  const { HAPPIER_DATA_METRICS } = await import('@happier-dev/plugin-ui/presentation');
  try {
    for (const phone of [false, true]) {
      await act(async () =>
        root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen key={String(phone)} state="overview" phone={phone} /></ModalProvider></AppPresentationPlatformProvider>),
      );
      const layout = await measureWebLayout(host, {
        viewport: { width: phone ? 390 : 1440, height: 2400 },
        settle: (replay) => act(replay),
        ...shot(phone ? 'kpi-phone' : 'kpi-desk'),
      });
      const step = phone ? HAPPIER_DATA_METRICS.compactMetricValue : HAPPIER_DATA_METRICS.metricValue;
      const value = layout.rect(`${id}.kpi.visitors.value`);
      expect({ phone, fontSize: value.fontSize, lineHeight: value.lineHeight })
        .toEqual({ phone, fontSize: step.fontSize, lineHeight: step.lineHeight });
      const card = layout.rect(`${id}.hero`);
      const label = layout.rect(`${id}.kpi.visitors.label`);
      // One card inset (16) from the card's edge, as the lab draws it; never the card's and the tile's together.
      const inset = label.left - card.left;
      expect({ phone, inset, withinCardInset: inset >= 13.5 && inset <= 17 }).toMatchObject({ phone, withinCardInset: true });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

// QA-8: at 390 px the Before and After window labels ran into each other under the comparison chart.
it('keeps each deploy comparison window label inside its own window on a 390 px phone', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product.trend';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="deploy" phone /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const measure = () => measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      settle: (replay) => act(replay),
      ...shot('deploy-compare-phone'),
    });
    await measure();
    const tag = host.querySelector<HTMLElement>(`[data-testid="${id}.tag.v1.4.2"]`)!;
    await act(async () => tag.click());
    const layout = await measure();
    const before = layout.rect(`${id}.impact.window.before`);
    const after = layout.rect(`${id}.impact.window.after`);
    const chart = layout.rect(`${id}.chart`);
    expect(before.right).toBeLessThanOrEqual(after.left);
    expect(before.left).toBeGreaterThanOrEqual(chart.left);
    expect(after.right).toBeLessThanOrEqual(chart.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
