// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { ReviewStrip } from './ReviewStrip';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
const scope = {
  tabs: [{ id: 'turn', label: 'Dieser Zug' }, { id: 'session', label: 'Diese Session' }, { id: 'uncommitted', label: 'Nicht committet' }],
  active: 'uncommitted', onSelect: () => {},
};

// A file in the Session's side panel stands 378 px wide by default: the arrows lay outside it, out of reach.
it.each([
  [320, undefined], [320, 17], [378, undefined], [378, 17], [506, undefined], [506, 17], [1100, undefined],
])('keeps every review control inside a %i px pane (minimum text size %s)', async (width, minimumFontSize) => {
  await preloadTranslations('de');
  await setPreferredLanguageFromSettings('de');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const measure = (name: string) => measureWebLayout(host, { viewport: { width, height: 160 }, texts: ['Nächste Datei'], minimumFontSize, settle: replay => act(replay),
    ...(shots ? { screenshotPath: `${shots}/strip-${name}-${width}-${minimumFontSize ?? 'normal'}.png` } : {}) });
  const reachable = (layout: Awaited<ReturnType<typeof measure>>, ids: readonly string[]) => {
    for (const id of ids) {
      const box = layout.rect(id);
      expect(box.left, id).toBeGreaterThanOrEqual(0);
      expect(box.right, id).toBeLessThanOrEqual(width);
      expect(box.receivesPointer, id).toBe(true);
    }
  };
  try {
    await act(async () => root.render(<View style={{ width }}>
      <ReviewStrip testID="strip" scope={scope} current={1} total={12} onPrevious={() => {}} onNext={() => {}} onKeepAll={() => {}} />
    </View>));
    const open = await measure('open');
    const controls = ['file-changes-scope:turn', 'file-changes-scope:session', 'file-changes-scope:uncommitted',
      'review-strip-previous', 'review-strip-next', 'review-strip-keep-all'];
    reachable(open, controls);
    if (width === 1100) {
      // With room for all of it, the strip stays the one line it was.
      expect(open.rect('strip').height).toBeLessThanOrEqual(40);
      expect(open.rect('review-strip-next').top).toBeLessThan(open.rect('file-changes-scope:turn').bottom);
    }

    await act(async () => root.render(<View style={{ width }}>
      <ReviewStrip testID="strip" scope={scope} current={0} total={12}
        complete={{ filesLeft: 3, nextFileName: 'WorkspaceProvider.tabOrder.test.tsx', onNextFile: () => {} }} />
    </View>));
    reachable(await measure('done'), ['review-strip-next-file', 'review-strip-next-file-arrow']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await setPreferredLanguageFromSettings('en');
  }
}, 120_000);
