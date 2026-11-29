// @vitest-environment jsdom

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
const { UsageCostFactsReading } = await import('./UsageCostFactsWidget');

it('fits the wide Cost facts reading state in the room remembered from the settled card', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      // Cut 61's 184 px card has 150 px beneath its header and inset at 1440.
      <View testID="remembered-room" style={{ width: 990, height: 150, overflow: 'hidden' }}>
        <UsageCostFactsReading testID="cost-facts-reading" />
      </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 }, settle: replay => act(replay) });
    const room = layout.rect('remembered-room');
    const placeholder = layout.rect('cost-facts-reading');
    expect(placeholder.height).toBeGreaterThan(0);
    expect(placeholder.bottom).toBeLessThanOrEqual(room.bottom);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
