// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const WINDOW = vi.hoisted(() => ({ width: 640, height: 900, scale: 2, fontScale: 1 }));

// The browser window is the boundary: 640 px, what a 1280 px screen leaves at 200 % zoom. The bar and its choices stay real.
vi.mock('react-native', async () => ({
  ...await vi.importActual<typeof import('react-native')>('react-native-web'),
  Dimensions: { get: () => WINDOW, addEventListener: () => ({ remove: () => {} }) },
  useWindowDimensions: () => WINDOW,
}));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

await import('@/agents/backendCatalog/agentCatalogProjection');
const { UsageFilterBar, usageTokensCostMetricOptions } = await import('./UsageFilterBar');

it('keeps Tokens and Cost inside the page beside an open sidebar', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <View testID="page" style={{ width: 270 }}>
        <UsageFilterBar
          period={{ relative: '7days' }}
          costBasis="auto"
          costBasisOptions={['auto']}
          costBasisPending={false}
          coverageIncomplete={false}
          scopeFilters={[]}
          metricOptions={usageTokensCostMetricOptions()}
          metric="tokens"
          onMetricChange={() => {}}
          onPeriodChange={async () => true}
          onCostBasisChange={async () => true}
          testID="filters"
        />
      </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 640, height: 900 }, settle: replay => act(replay) });
    const page = layout.rect('page');
    const cost = layout.rect('filters.metric:cost');
    expect(cost.width).toBeGreaterThan(0);
    expect(cost.right).toBeLessThanOrEqual(page.right);
    expect(layout.rect('filters.period:all').right).toBeLessThanOrEqual(page.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
