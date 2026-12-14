// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

/**
 * Delta check 38 (cut 78): a task's Notes chapter holds the source's targeted surface. Opened cold, that child's host
 * drew its page-shaped loading skeleton (4 rows, 232 px) in a slot that settles to one reading line, so "Add a blocker"
 * below it travelled about 220 px under the pointer. A host's loading state takes its size from the placement it is
 * mounted into: in a line placement it reserves the one reading line the loaded child draws there.
 */

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mount(
  element: React.ReactElement,
  width: number,
  texts: readonly string[],
) {
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } =
    await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const context = createSurfaceContext();
  installWebLayoutBridge();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <View testID="column" style={{ width }}>
          {element}
        </View>
      </PluginUiProvider>,
    );
  });
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 400), height: 700 },
    texts,
  });
}

describe(
  'a plugin surface loading in its placement, as a browser lays it out',
  { timeout: 300_000 },
  () => {
    it('reserves the one reading line a line placement settles to, not a page of skeleton rows', async () => {
      const { Text } = await import('@happier-dev/plugin-ui/components');
      const { SurfaceStateSizeProvider } =
        await import('@/components/ui/surfaces/surfaceStateSize');
      const { PluginSurfaceFallback } = await import('./PluginSurfaceFallback');
      const layout = await mount(
        <>
          <SurfaceStateSizeProvider size="line">
            <View testID="loading-slot">
              <PluginSurfaceFallback
                testID="child"
                state="loading"
                reasonCode="targeted_child_inventory_pending"
              />
            </View>
          </SurfaceStateSizeProvider>
          {/* What the loaded child draws in that slot: one reading line ("Add notes…"). */}
          <View testID="settled-slot">
            <Text variant="reading" tone="muted" value="Add notes…" />
          </View>
        </>,
        683,
        ['Add notes…'],
      );
      const loading = layout.rect('loading-slot');
      const settled = layout.rect('settled-slot');
      expect(settled.height).toBeGreaterThan(0);
      expect(Math.abs(loading.height - settled.height)).toBeLessThanOrEqual(1);
    });

    it('keeps the page-shaped skeleton where no placement sizes it', async () => {
      const { PluginSurfaceFallback } = await import('./PluginSurfaceFallback');
      const layout = await mount(
        <View testID="page-slot">
          <PluginSurfaceFallback
            testID="page"
            state="loading"
            reasonCode="targeted_child_inventory_pending"
          />
        </View>,
        683,
        [],
      );
      expect(
        layout.rects.get('page-loading-skeleton:skeleton-row')?.length ?? 0,
      ).toBeGreaterThan(1);
    });
  },
);
