// @vitest-environment jsdom

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

// Initialise the catalog before evaluating this leaf in the integration runner.
await import('@/agents/backendCatalog/agentCatalogProjection');
const { UsageCostFactsReading } = await import('./UsageCostFactsReading');
const { UsageWidgetBody } = await import('./UsageWidgetBodyHost.web');

it('fits the Cost facts loader in the remembered room during both desktop loading phases', async () => {
  // The host imports its shell first. Only the subsequent lazy chunk waits.
  const bodyChunk = createDeferred<void>();
  vi.doMock('./UsageWidgetBody', async importOriginal => {
    await bodyChunk.promise;
    return importOriginal();
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      // The production 184 px card with two facts and no lead leaves 138 px inside the clipped body.
      <>
        <View testID="chunk-room" style={{ width: 990, height: 138, overflow: 'hidden' }}>
          <UsageWidgetBody id="usage_cost_facts" input={{}} serverId="home" testID="cost-facts-chunk" />
        </View>
        <View testID="accounting-room" style={{ width: 990, height: 138, overflow: 'hidden' }}>
          <UsageCostFactsReading testID="cost-facts-accounting" />
        </View>
      </>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 }, settle: replay => act(replay) });
    const chunk = layout.rect('cost-facts-chunk.loading');
    const accounting = layout.rect('cost-facts-accounting');
    expect(chunk.height).toBeGreaterThan(0);
    expect(chunk.height).toBe(accounting.height);
    expect(chunk.bottom).toBeLessThanOrEqual(layout.rect('chunk-room').bottom);
    expect(accounting.bottom).toBeLessThanOrEqual(layout.rect('accounting-room').bottom);
  } finally {
    await act(async () => root.unmount());
    bodyChunk.resolve();
    vi.doUnmock('./UsageWidgetBody');
    host.remove();
  }
});
