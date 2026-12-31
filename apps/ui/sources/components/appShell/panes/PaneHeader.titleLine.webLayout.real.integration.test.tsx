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
 * A pane's band header as a browser lays it out (UI system pass 2026-12-01): the title row is one horizontal axis,
 * the centre of the band, level with the band's controls, the rail's first icon and every column title. A two-line
 * identity (title over its live line) is one element centred on that axis, and the mark centres on it (owner,
 * 2026-12-01, 20:35Z).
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
  installWebLayoutBridge();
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
      'centres the identity on the band, level with its controls (live line: %s)',
      async (withLine) => {
        const layout = await measureBand(withLine);
        const band = layout.rect('header');
        const title = layout.rect('header.title');
        const action = layout.rect('action');
        const line = withLine ? layout.rect('header.subtitle') : null;
        // The identity: the title alone, or the title over its live line as one element.
        const identity = { top: title.top, bottom: line ? line.bottom : title.bottom };
        expect(Math.abs(centre(identity) - centre(band))).toBeLessThanOrEqual(1);
        expect(Math.abs(centre(identity) - centre(action))).toBeLessThanOrEqual(1);
        if (line) {
          // Tight: the line directly under the title, from its text edge, inside the band.
          expect(line.top - title.bottom).toBeLessThanOrEqual(1);
          expect(Math.abs(line.left - title.left)).toBeLessThanOrEqual(1);
          expect(line.bottom).toBeLessThanOrEqual(band.bottom);
        }
        // The mark centres on the identity.
        expect(Math.abs(centre(layout.rect('mark')) - centre(identity))).toBeLessThanOrEqual(1);
      },
    );

    it('stands a large header\'s short crumb title level with the control before it', async () => {
      const { PaneHeader } = await import('./PaneHeader');
      host = document.createElement('div');
      document.body.appendChild(host);
      installWebLayoutBridge();
      root = createRoot(host);
      await act(async () => {
        root!.render(
          <View testID="column" style={{ width: 640 }}>
            <PaneHeader testID="header" size="large" title="New task" titleTextStyle={{ fontSize: 13, lineHeight: 18 }}
              leading={<View testID="mark" style={{ width: 120, height: 20 }} />} />
          </View>,
        );
      });
      const layout = await measureWebLayout(host, { viewport: { width: 640, height: 300 } });
      expect(Math.abs(centre(layout.rect('header.title')) - centre(layout.rect('mark')))).toBeLessThanOrEqual(1);
    });
  },
);
