// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
// Animated hosts are the same react-native-web hosts the page draws, so a style list reaches them already resolved.
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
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
const { ProductTrendChart } = await import('./ProductTrendChart');
const { ModalProvider } = await import('@/modal');
const { PRODUCT_ANALYTICS_NOW } = await import('@/dev/testkit/fixtures/productAnalyticsFixtures');
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');

it.each([
  { width: 324, vsPrevious: false },
  { width: 324, vsPrevious: true },
  { width: 784, vsPrevious: false },
  { width: 784, vsPrevious: true },
])('fits 168 visible current bars at $width px (comparison $vsPrevious)', async ({ width, vsPrevious }) => {
  const hour = 3_600_000;
  const now = Math.floor(PRODUCT_ANALYTICS_NOW / hour) * hour;
  const values = { visitors: 4, visits: 4, pageviews: 4, bounceRate: 0.25, conversionRate: 0.25 };
  const trend = Array.from({ length: 168 }, (_, index) => ({
    at: now - (168 - index) * hour,
    values,
    previous: values,
  }));
  const host = document.createElement('div');
  host.style.width = `${width}px`;
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <AppPresentationPlatformProvider><ModalProvider>
        <ProductTrendChart metric="visitors" trend={trend} reading={false} bucketMs={hour}
          markers={[]} form="bar" onFormChange={() => {}} vsPrevious={vsPrevious}
          onVsPreviousChange={() => {}} impact={null} onPressRelease={() => {}} onCloseImpact={() => {}}
          offlineSince={null} now={now} locale="en" phone={width === 324} testID="dense" />
      </ModalProvider></AppPresentationPlatformProvider>,
    ));
    const layout = await measureWebLayout(host, {
      viewport: { width, height: 600 }, settle: (replay) => act(replay),
    });
    const bars = trend.map((_, index) => layout.rect(`dense.chart-bar-${index}-0`));
    expect(Math.min(...bars.map(bar => bar.width))).toBeGreaterThan(0);
    expect(bars.at(-1)!.right).toBeLessThanOrEqual(layout.rect('dense.chart').right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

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
    // One line of controls, then the live count, then the numbers, all on one left edge.
    expect(phone.rect(`${id}.live`).top).toBeGreaterThanOrEqual(phone.rect(`${id}.filter-line`).bottom);
    expect(phone.rect(`${id}.hero`).top).toBeGreaterThanOrEqual(phone.rect(`${id}.live`).bottom);
    const rangeChip = phone.rect('project-deployments.telemetry.window');
    expect(Math.abs((rangeChip.top + rangeChip.bottom) / 2 - (phone.rect(`${id}.filter-line`).top + phone.rect(`${id}.filter-line`).bottom) / 2)).toBeLessThan(2);
    expect(phone.rect(`${id}.live.dot`).left).toBeCloseTo(phonePages.left, 0);
    expect(phone.rect(`${id}.filter-line`).left).toBeCloseTo(phonePages.left, 0);
    // A long source name gives way; its share stays in the card's last column with the rows above it.
    const longRow = phone.rect(`${id}.sources.row.news.ycombinator.com.share`);
    expect(longRow.width).toBeGreaterThan(0);
    expect(longRow.right).toBeCloseTo(phone.rect(`${id}.sources.row.x.com.share`).right, 0);
    // The leading number across the strip, then two by two.
    const visitors = phone.rect(`${id}.kpi.visitors`)!;
    const visits = phone.rect(`${id}.kpi.visits`)!;
    expect(visits.top).toBeGreaterThan(visitors.bottom - 2);
    expect(visitors.width).toBeGreaterThan(visits.width * 1.8);
    expect(Math.abs(visits.top - phone.rect(`${id}.kpi.pageviews`)!.top)).toBeLessThan(2);
    expect(phone.rect(`${id}`)!.right).toBeLessThanOrEqual(390);
    // The cohort table keeps every column inside the 390 px card: no clipped D30 and no sideways scroll.
    const phoneRetention = phone.rect(`${id}.card.retention`)!;
    expect(phoneRetention.right).toBeLessThanOrEqual(390);
    const today = Math.floor(PRODUCT_ANALYTICS_NOW / 86_400_000) * 86_400_000;
    const d30 = phone.rect(`${id}.retention.cohort.${today}.d30`)!;
    expect(d30.width).toBeGreaterThan(0);
    expect(d30.right).toBeLessThanOrEqual(phoneRetention.right);
    expect(phone.rect(`${id}.retention.stickiness`)!.right).toBeLessThanOrEqual(phoneRetention.right);

    // The width the Telemetry tab has beside a sidebar at 1300 px still holds all five numbers in one row.
    const midWidth = await measureWebLayout(host, {
      viewport: { width: 704, height: 900 },
      settle: (replay) => act(replay),
    });
    const midHero = midWidth.rect(`${id}.hero`);
    expect(midHero.width).toBeCloseTo(672, 0);
    const first = midWidth.rect(`${id}.kpi.visitors`);
    const last = midWidth.rect(`${id}.kpi.conversionRate`);
    expect(last.top).toBeCloseTo(first.top, 0);
    expect(last.left).toBeGreaterThan(first.right);

    // The date heading should remain readable when the browser enlarges small text.
    const enlarged = await measureWebLayout(host, {
      viewport: { width: 390, height: 3000 },
      minimumFontSize: 16,
      texts: ['First seen'],
      settle: (replay) => act(replay),
    });
    expect(enlarged.textRects('First seen')).toEqual([expect.objectContaining({ clipped: false })]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('puts only the code on a card while the tab waits for its first event', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product.onboarding';
  try {
    for (const phone of [false, true]) {
      await act(async () =>
        root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen key={String(phone)} state="onboarding" phone={phone} /></ModalProvider></AppPresentationPlatformProvider>),
      );
      const layout = await measureWebLayout(host, {
        viewport: { width: phone ? 390 : 1440, height: 900 },
        settle: (replay) => act(replay),
        ...shot(phone ? 'onboarding-phone' : 'onboarding-desk'),
      });
      const code = layout.rect(`${id}.code`);
      expect(layout.rect(`${id}.snippet`).left).toBeGreaterThan(code.left);
      expect(layout.rect(`${id}.listening`).top).toBeGreaterThanOrEqual(code.bottom);
      expect(code.right).toBeLessThanOrEqual(phone ? 390 : 1440);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('marks the unobserved tail of the Product trend when the collector is offline', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const trend = 'project-deployments.telemetry.product.trend';
  const chart = `${trend}.chart`;
  const hour = 3_600_000;
  const lastBucket = Math.floor(PRODUCT_ANALYTICS_NOW / hour) * hour;
  try {
    for (const state of ['overview', 'offline'] as const) {
      await act(async () =>
        root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen key={state} state={state} phone /></ModalProvider></AppPresentationPlatformProvider>),
      );
      const layout = await measureWebLayout(host, {
        viewport: { width: 390, height: 844 },
        settle: (replay) => act(replay),
        ...shot(`${state}-trend-phone`),
      });
      // The SVG host adapter preserves native testID and authored geometry.
      const gapAt = (at: number) => host.querySelector(`[testid="${chart}-gap-${at}"]`);
      expect(gapAt(lastBucket - 4 * hour)).toBeNull();
      const lastGap = gapAt(lastBucket);
      if (state === 'offline') {
        expect(Number(lastGap?.getAttribute('width'))).toBeGreaterThan(0);
        expect(lastGap?.getAttribute('fill')).toMatch(/^url\(#/);
        const page = 'project-deployments.telemetry.product';
        const coverage = layout.rect(`${page}.offline`);
        expect(coverage.width).toBeGreaterThan(0);
        expect(coverage.clipped ?? false).toBe(false);
        expect.soft(coverage.left).toBeCloseTo(layout.rect(`${page}.filter-line`).left, 0);
        const history = host.querySelector<HTMLElement>(`[data-testid="${chart}-history-control"]`);
        expect(history).not.toBeNull();
        const key = (key: string) => act(async () => {
          history?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        });
        const readout = () => {
          const result = host.querySelector(`[data-testid="${trend}.readout"]`);
          expect(result).not.toBeNull();
          return result?.textContent;
        };
        await key('End');
        for (let offset = 0; offset < 5; offset++) await key('ArrowLeft');
        expect(readout()).toContain('vs previous');
        await key('ArrowRight');
        expect(readout()).not.toContain('vs previous');
        const at = lastBucket - 4 * hour;
        const clock = new Intl.DateTimeFormat('en', { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(at);
        expect.soft(history?.getAttribute('aria-label')).toContain(clock);
        expect.soft(readout()).toContain(clock);
        expect.soft(readout()).not.toContain(String(at));
      } else {
        expect(lastGap).toBeNull();
        expect(host.querySelector(`[data-testid="project-deployments.telemetry.product.offline"]`)).toBeNull();
      }
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('keeps the active filters on a fixed-height scrolling rail with Clear all visible on a 390 px phone', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen key="unfiltered" state="overview" phone /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const unfiltered = await measureWebLayout(host, { viewport: { width: 390, height: 3000 }, settle: act });
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen key="filtered" state="filter" phone={false} /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const measure = (width: 390 | 1440, name: string) => measureWebLayout(host, {
      viewport: { width, height: 3000 },
      settle: (replay) => act(replay),
      ...shot(name),
    });
    const assertPhoneRail = (phone: Awaited<ReturnType<typeof measure>>) => {
      const line = phone.rect(`${id}.filter-line`);
      const clearAll = phone.rect(`${id}.clear-all`);
      const rail = phone.rect(`${id}.filter-rail`);
      expect(line.height).toBe(unfiltered.rect(`${id}.filter-line`).height);
      expect(rail.scrollWidth).toBeGreaterThan(rail.clientWidth ?? 0);
      expect(line.right).toBeLessThanOrEqual(phone.rect(id).right);
      expect(line.clipped ?? false).toBe(false);
      expect(line.bottom).toBeLessThanOrEqual(phone.rect(`${id}.live`).top);
      expect(clearAll.width).toBeGreaterThan(0);
      expect(clearAll.left).toBeGreaterThanOrEqual(rail.right);
      expect(clearAll.right).toBeLessThanOrEqual(phone.rect(id).right);
      const live = phone.rect(`${id}.live`);
      expect((clearAll.top + clearAll.bottom) / 2).toBeCloseTo((live.top + live.bottom) / 2, 0);
    };
    assertPhoneRail(await measure(390, 'filter-phone'));
    const desktop = await measure(1440, 'filter-desk');
    expect(desktop.rect(`${id}.filter-line`).width).toBeGreaterThan(390);
    expect(desktop.rect(`${id}.live`).left).toBeGreaterThanOrEqual(desktop.rect(`${id}.filter-line`).right);
    assertPhoneRail(await measure(390, 'filter-desk-to-phone'));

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
    const tag = host.querySelector<HTMLElement>(`[data-testid="${id}.tag.receipt-142"]`)!;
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

// The release comparison at the width the Environment page gives it inside the shell (about 820 px) and on a phone.
it.each([
  ['column', 880, false],
  ['phone', 390, true],
] as const)('reads the release comparison whole: one line per figure, averages on the line\'s own scale (%s)', async (name, width, phone) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product';
  const { HAPPIER_DATA_METRICS } = await import('@happier-dev/plugin-ui/presentation');
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="deploy" phone={phone} /></ModalProvider></AppPresentationPlatformProvider>),
    );
    const measure = () => measureWebLayout(host, {
      viewport: { width, height: 3000 },
      settle: (replay) => act(replay),
      ...shot(`deploy-compare-${name}`),
    });
    await measure();
    await act(async () => host.querySelector<HTMLElement>(`[data-testid="${id}.trend.tag.receipt-142"]`)!.click());
    await measure();
    const layout = await measure();
    for (const metric of ['conversionRate', 'visitors', 'bounceRate']) {
      const figures = layout.rect(`${id}.kpi.impact.${metric}.figures`);
      expect({ metric, height: figures.height, clipped: figures.clipped ?? false })
        .toEqual({ metric, height: HAPPIER_DATA_METRICS.statValue.lineHeight, clipped: false });
    }
    // The fixture falls from 4.8 % to 3.9 %: on the chart's own zoomed scale the drop is a visible step, below the chip.
    const anchor = layout.rect(`${id}.trend.impact.anchor`);
    const before = layout.rect(`${id}.trend.impact.average.before`);
    const after = layout.rect(`${id}.trend.impact.average.after`);
    expect(before.top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(after.top - before.top).toBeGreaterThan(40);
    // One gap between neighbouring cards, across and down.
    if (!phone) {
      const pages = layout.rect(`${id}.card.pages`);
      const across = layout.rect(`${id}.card.sources`).left - pages.right;
      const down = layout.rect(`${id}.card.events`).top - pages.bottom;
      expect(Math.abs(across - down)).toBeLessThan(2);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

// The editor's fields and actions ran to the dialog's edge, with Save and Delete loose in its body.
it.each([1440, 390])('keeps the funnel editor on the sheet\'s inset with its actions in the footer (%i px)', async (width) => {
  const viewport = [
    [document.documentElement, 'clientWidth', width], [document.documentElement, 'clientHeight', 900],
    [window.screen, 'width', width], [window.screen, 'height', 900],
  ] as const;
  const previous = viewport.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  viewport.forEach(([target, key, value]) => Object.defineProperty(target, key, { configurable: true, value }));
  window.dispatchEvent(new Event('resize'));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const id = 'project-deployments.telemetry.product.funnel';
  try {
    await act(async () =>
      root.render(<AppPresentationPlatformProvider><ModalProvider><ProductAnalyticsSpecimen state="funnels" phone={width === 390} /></ModalProvider></AppPresentationPlatformProvider>),
    );
    await act(async () => host.querySelector<HTMLElement>(`[data-testid="${id}.edit"]`)!.click());
    // The sheet portals outside the host, so the document itself is measured.
    const measure = () => measureWebLayout(document.body, {
      viewport: { width, height: 900 },
      settle: (replay) => act(replay),
      ...shot(`funnel-editor-${width === 390 ? 'phone' : 'desk'}`),
    });
    await measure();
    const layout = await measure();
    const body = layout.rect(`${id}.editor`);
    const field = layout.rect(`${id}.editor.name`);
    expect(field.left - body.left).toBeGreaterThanOrEqual(12);
    expect(body.right - field.right).toBeGreaterThanOrEqual(12);
    const save = layout.rect(`${id}.editor.save`);
    expect(save.top).toBeGreaterThanOrEqual(body.bottom - 1);
    expect(save.right).toBeLessThanOrEqual(body.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    viewport.forEach(([target, key], index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    });
    window.dispatchEvent(new Event('resize'));
  }
});
