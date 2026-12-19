// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

installWebLayoutBridge();

const { SupporterOfferBlock } = await import('./SupporterOfferBlock');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function measure(width: number, compact: boolean) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width }}>
        <SupporterOfferBlock
          compact={compact}
          previewNumber={11}
          primary
          fromLabel="From $3, monthly or once"
          onSupport={() => {}}
        />
      </View>,
    ),
  );
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 480), height: 1200 },
    settle: (replay) => act(replay),
  });
}

/**
 * Plan 04 offer block (`s2-offer s3-fill`): beside the pass, the content fills the pass's height and the call to
 * action stands at its foot, level with the pass's bottom edge (live audit VNB-01: the CTA stood ~89 px above it).
 */
it('stands the Support call to action level with the pass bottom on a wide page', async () => {
  const layout = await measure(760, false);
  const pass = layout.rect('supporter-offer-pass');
  const cta = layout.rect('supporter-offer-cta');
  const caption = layout.rect('supporter-pass-preview-caption');
  expect(cta.left).toBeGreaterThan(pass.right);
  expect(Math.abs(cta.bottom - pass.bottom)).toBeLessThanOrEqual(1);
  // The caption still hangs tight under the pass, as a preview's label.
  expect(caption.top).toBeGreaterThanOrEqual(pass.bottom);
  expect(caption.top - pass.bottom).toBeLessThan(16);
});

it('keeps the phone stack: pass, then the content with the call to action under it', async () => {
  const layout = await measure(358, true);
  const pass = layout.rect('supporter-offer-pass');
  const cta = layout.rect('supporter-offer-cta');
  expect(cta.top).toBeGreaterThan(
    layout.rect('supporter-pass-preview-caption').bottom,
  );
  expect(cta.top - pass.bottom).toBeLessThan(400);
});
