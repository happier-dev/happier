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
 * A pane's band header as a browser lays it out (UI system pass 2026-12-01): the band's title sits on the shell's
 * one title row, the centre of the band, level with the band's controls, the rail's first icon and every column
 * title; its live line hangs beneath it. The mark still centres on the title and its line as one unit.
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
// The in-app text size is device-local storage, outside the header owner.
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1 }));

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function measureBand(withLine: boolean) {
  const { PaneHeader } = await import('./PaneHeader');
  const { HappierShellTitleRowContext } = await import('@happier-dev/plugin-ui/presentation');
  host = document.createElement('div');
  document.body.appendChild(host);
  installWebLayoutBridge(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      // The desktop shell places this pane, so its band heads the shell's title row.
      <HappierShellTitleRowContext.Provider value>
      <View testID="column" style={{ width: 900 }}>
        <PaneHeader
          testID="header"
          title="Fix the flaky sync test"
          leading={<View testID="mark" style={{ width: 20, height: 20 }} />}
          line={
            withLine
              ? { segments: ['happier', 'main', '2 min ago'] }
              : undefined
          }
          actions={<View testID="action" style={{ width: 32, height: 32 }} />}
        />
      </View>
      </HappierShellTitleRowContext.Provider>,
    );
  });
  return measureWebLayout(host, { viewport: { width: 900, height: 300 } });
}

const centre = (rect: { top: number; bottom: number }) =>
  (rect.top + rect.bottom) / 2;

describe(
  "a pane's band header, as a browser lays it out",
  { timeout: 300_000 },
  () => {
    it.each([true, false])(
      'centres the title on the band, level with its controls (live line: %s)',
      async (withLine) => {
        const layout = await measureBand(withLine);
        const band = layout.rect('header');
        const title = layout.rect('header.title');
        const action = layout.rect('action');
        expect(Math.abs(centre(title) - centre(band))).toBeLessThanOrEqual(1);
        expect(Math.abs(centre(title) - centre(action))).toBeLessThanOrEqual(1);
        // The live line stays inside the band.
        if (withLine) {
          const line = layout.rect('header.subtitle');
          expect(line.top).toBeGreaterThanOrEqual(title.bottom - 1);
          expect(line.bottom).toBeLessThanOrEqual(band.bottom);
          // The mark centres on the title and its line as one unit.
          expect(
            Math.abs(
              centre(layout.rect('mark')) - (title.top + line.bottom) / 2,
            ),
          ).toBeLessThanOrEqual(1);
        }
      },
    );
  },
);
