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
 * A detail's large header as a browser lays it out (polish-1130 §2, owner 2026-11-30): the mark centres on the
 * title's first line however the name wraps, and the facts line starts at the mark's left edge, the page header's
 * line gap under the title. The reason that needs the person leads that line.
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

const SHORT_TITLE = 'Order total rounds down';
const TITLE =
  'feat(store): install from a pasted manifest URL and review what it reaches before it installs';

async function measureHeader(width: number, facts?: readonly string[], name = facts ? SHORT_TITLE : TITLE) {
  const { PaneHeader } = await import('./PaneHeader');
  host = document.createElement('div');
  document.body.appendChild(host);
  installWebLayoutBridge();
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <View testID="column" style={{ width }}>
        <PaneHeader
          testID="header"
          size="large"
          titleNumberOfLines={2}
          title={name}
          leading={name === '' ? undefined : <View testID="mark" style={{ width: 18, height: 18 }} />}
          line={{
            ...(facts ? {} : { attention: { text: 'Review requested', tone: 'attention' as const } }),
            leading: <View testID="source" style={{ width: 14, height: 14 }} />,
            segments: facts ?? [
              'happier-dev/happier#661',
              'Mika Tanaka opened 1 day ago',
            ],
          }}
          {...(facts ? { actions: <View testID="actions" style={{ width: 72, height: 32 }} />, onClose: () => {} } : {})}
        />
      </View>,
    );
  });
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 400), height: 400 },
    texts: facts ?? ['Review requested'],
  });
}

// The first measurement launches the browser.
describe("a detail's large header, as a browser lays it out", { timeout: 300_000 }, () => {
  it.each([750, 390])(
    "centres the mark on the title's first line and starts the facts at the mark's edge (%ipx)",
    async (width) => {
      const layout = await measureHeader(width);
      const mark = layout.rect('mark');
      const title = layout.rect('header.title');
      const reason = layout.rect('header.attention');
      const source = layout.rect('source');
      // The name wraps at both widths; the mark keeps to its first line.
      const titleLine = 28;
      expect(title.bottom - title.top).toBeGreaterThan(titleLine);
      expect(
        Math.abs((mark.top + mark.bottom) / 2 - (title.top + titleLine / 2)),
      ).toBeLessThanOrEqual(1);
      // The facts line runs under both from the mark's left edge, the page header's line gap under the title.
      expect(Math.abs(reason.left - mark.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(reason.top - title.bottom - 4)).toBeLessThanOrEqual(2);
      // The reason leads the line: the source's mark follows it, beside it or on the next line where the line is short.
      expect(source.left > reason.right || source.top >= reason.bottom).toBe(true);
    },
  );

  it('keeps only the name beside the controls at 390: the facts run beneath them, on one line and near the name', async () => {
    const facts = ['Happier tasks', 'You opened it 3 hours ago'];
    const layout = await measureHeader(390, facts);
    const title = layout.rect('header.title');
    const actions = layout.rect('actions');
    const [first, last] = facts.map(fact => layout.textRects(fact)[0]!);
    expect(title.right).toBeLessThanOrEqual(actions.left);
    expect(first.top).toBeGreaterThanOrEqual(actions.bottom);
    expect(Math.abs(first.top - title.bottom - 4)).toBeLessThanOrEqual(2);
    expect(Math.abs(first.top - last.top)).toBeLessThanOrEqual(1);
    expect(last.right).toBeGreaterThan(actions.left);
  });

  it('keeps the facts beside the controls where the host already names the thing', async () => {
    const layout = await measureHeader(390, ['Happier tasks'], '');
    const facts = layout.textRects('Happier tasks')[0]!;
    const actions = layout.rect('actions');
    expect(Math.abs(facts.top - actions.top)).toBeLessThanOrEqual(8);
    expect(facts.bottom).toBeLessThanOrEqual(actions.bottom);
    expect(facts.right).toBeLessThanOrEqual(actions.left);
  });
});
