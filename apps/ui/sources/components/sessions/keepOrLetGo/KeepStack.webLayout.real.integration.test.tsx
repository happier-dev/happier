// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// The swipe layer is a real react-native-web view, so Chromium measures the row it draws.
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const { View: HostView, ScrollView, Text } = await import('react-native');
  return createReanimatedModuleMock({
    hostComponents: { View: HostView, ScrollView, Text },
  });
});
vi.mock('@shopify/react-native-skia', async () =>
    (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  '@legendapp/list/react-native',
  async (original) =>
    (
      await import('@/dev/testkit/mocks/legendList')
    ).createCapturingLegendListMock({
      original: await original<Record<string, unknown>>(),
    }).module,
);

installWebLayoutBridge();

const { KeepStack } = await import('./KeepStack');

const TITLE = 'Fix the relay reconnect after sleep';
const LEAVING =
  'Leaves Cloud on Dec 14 · stays on studio-mac, where the agent log still lives';
const ITEMS = [
  {
    id: 'relay',
    title: TITLE,
    subtitle: 'studio-mac · last active Oct 15',
    rowMeta: LEAVING,
  },
  {
    id: 'notes',
    title: 'Draft the release notes',
    subtitle: 'devbox · last active Oct 16',
    rowMeta: 'Leaves Cloud on Dec 15 · no local copy',
  },
];

async function measureListAt(width: number) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <View testID="sheet-body" style={{ width }}>
        <KeepStack
          items={ITEMS}
          onKeep={async () => ({ ok: true })}
          onComplete={() => {}}
          onOpen={() => {}}
        />
      </View>,
    ),
  );
  // The sheet opens on the deck; the rows are one switch away.
  await act(async () =>
    host
      .querySelector<HTMLElement>('[data-testid="keep-stack-view:list"]')!
      .click(),
  );
  try {
    const layout = await measureWebLayout(host, {
      viewport: { width: 1000, height: 900 },
      texts: [TITLE, LEAVING],
      settle: (replay) => act(replay),
    });
    const title = layout.textRects(TITLE)[0]!;
    const leaving = layout.textRects(LEAVING)[0]!;
    return { title, leaving, keep: layout.rect('keep-stack-row-keep-relay') };
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

async function measureDecisionsAt(width: number) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <View testID="sheet-body" style={{ width }}>
        <KeepStack
          items={ITEMS.map((item) => ({ ...item, keepLabel: 'Keep for another 30 days' }))}
          onKeep={async () => ({ ok: true })}
          onComplete={() => {}}
        />
      </View>,
    ),
  );
  try {
    const layout = await measureWebLayout(host, {
      viewport: { width: 1000, height: 900 },
      texts: [TITLE, ITEMS[0]!.subtitle],
      settle: (replay) => act(replay),
    });
    return { title: layout.textRects(TITLE)[0]!, place: layout.textRects(ITEMS[0]!.subtitle)[0]!, letGo: layout.rect('keep-stack-let-go'), keep: layout.rect('keep-stack-keep') };
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

it('stacks Let go above Keep on a phone sheet, each across its whole width (lab lhKeep)', async () => {
  const { letGo, keep } = await measureDecisionsAt(326);
  expect(keep.top).toBeGreaterThanOrEqual(letGo.bottom);
  expect(letGo.width).toBeGreaterThan(300);
  expect(keep.width).toBeCloseTo(letGo.width, 0);
});

it('keeps Let go and Keep side by side on a desktop sheet', async () => {
  const { letGo, keep } = await measureDecisionsAt(528);
  expect(keep.left).toBeGreaterThanOrEqual(letGo.right);
  expect(keep.top).toBeCloseTo(letGo.top, 0);
});

it('ends the card\u2019s title line with where and when, and drops them beneath it on a phone sheet (lab lhKeep)', async () => {
  const wide = await measureDecisionsAt(528);
  expect(wide.place.left).toBeGreaterThanOrEqual(wide.title.right);
  expect(wide.place.top).toBeLessThan(wide.title.bottom);
  const phone = await measureDecisionsAt(326);
  expect(phone.place.top).toBeGreaterThanOrEqual(phone.title.bottom - 1);
});

// The sheet is `md` (560 px, list 528) on a desktop. On a 390 px phone its list is 286 px wide, and Open with
// Keep beside the text left the text ~45 px (QA-8).
it('moves the row actions beneath the text on a phone sheet so titles and the local-copy line read whole', async () => {
  const { title, leaving, keep } = await measureListAt(286);
  expect(title.width).toBeGreaterThan(200);
  expect(keep.top).toBeGreaterThanOrEqual(leaving.bottom);
  // What happens to the local copy is a sentence; it wraps instead of ending in an ellipsis.
  expect(leaving.textFragments?.length ?? 0).toBeGreaterThan(1);
});

it('keeps the actions on the text line where the sheet is wide enough for both', async () => {
  const { title, leaving, keep } = await measureListAt(528);
  expect(keep.left).toBeGreaterThanOrEqual(title.right);
  expect(keep.top).toBeLessThan(leaving.bottom);
});
