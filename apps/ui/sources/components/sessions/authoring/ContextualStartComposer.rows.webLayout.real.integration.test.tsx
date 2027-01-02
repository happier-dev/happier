// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const view = vi.hoisted(() => ({ width: 1440, height: 900 }));
// The window is a platform boundary: the same form first in a desktop sheet, then in a phone's.
vi.mock('react-native', async () => ({
  ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
  useWindowDimensions: () => ({ ...view, scale: 1, fontScale: 1 }),
  Dimensions: { get: () => ({ ...view, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const native = await import('react-native');
  const mock = createReanimatedModuleMock();
  const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
  return { ...mock, ...Animated, default: Animated };
});
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

installWebLayoutBridge();
const { ContextualStartComposerBody, useContextualStartComposer } = await import('./ContextualStartComposer');
const { getStorage } = await import('@/sync/domains/state/storage');

const ROWS = [
  { id: 'session:short', label: 'Short place', subtitle: 'nl1' },
  { id: 'session:long', label: 'Long place', subtitle: 'appqa-journey-w18-a-computer-with-a-very-long-name-nl1 · ~/projects/happier/apps/ui' },
  { id: 'session:setup', label: 'Own setup', subtitle: 'A model with a very long name · every permission · ~/projects/happier/apps/ui' },
  { id: 'session:bare', label: 'No fact' },
  { id: 'session:here', label: 'Try the app', subtitle: '23h ago · Claude Code' },
].map(row => ({ ...row, onSelect: () => undefined }));

function Form() {
  const model = useContextualStartComposer({
    enabled: true,
    sections: [{ category: 'session', section: { kind: 'static', id: 'agents-sessions', title: 'Your sessions', options: ROWS } }],
    selectedIds: new Set<string>(),
    where: null,
    search: { value: '', onChange: () => undefined },
  }, { who: ['session'], machine: 'fixed', folder: 'fixed' });
  return <ContextualStartComposerBody model={model} details={new Map([['session:setup', () => null]])} />;
}

afterEach(() => { Object.assign(view, { width: 1440, height: 900 }); });

it.each([
  ['a desktop sheet', { width: 1440, height: 900 }, 512],
  ['a phone sheet', { width: 390, height: 844 }, 350],
] as const)('ends every row with its box in one column on the form\'s edge in %s, however long its fact is', async (_name, viewport, width) => {
  Object.assign(view, viewport);
  const state = getStorage().getState();
  state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: {
    ...state.settings.collectionDisplayPreferencesV1, participantPicker: { presentation: 'table' } } }, 1);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{ paddingHorizontal: 24 }}><View testID="form" style={{ width }}><Form /></View></View>));
    const layout = await measureWebLayout(host, { viewport: view, texts: ROWS.map(row => row.label),
      settle: async (replay) => { await act(replay); } });
    const form = layout.rect('form');
    const boxes = [...host.querySelectorAll('[data-testid*=":option-checkbox:"]')].map(node => node.getAttribute('data-testid')!);
    expect(boxes).toHaveLength(ROWS.length);
    ROWS.forEach((row, index) => {
      const box = layout.rect(boxes[index]!);
      const name = layout.textRects(row.label)[0]!;
      expect(Math.abs(box.right - form.right), `${row.label}: box at the form's edge`).toBeLessThanOrEqual(1);
      expect(box.top, `${row.label}: box beside its name`).toBeLessThan(name.bottom);
      expect(name.right, `${row.label}: name before its box`).toBeLessThan(box.left);
    });
    // A Session on the chosen Machine says its time and Agent in full, so Sessions of one name are told apart.
    const line = [...host.querySelectorAll('*')].find(node => node.childElementCount === 0 && node.textContent === '23h ago · Claude Code') as HTMLElement;
    expect(line.offsetWidth).toBeGreaterThan(0);
    expect(line.scrollWidth, 'time and Agent are whole').toBeLessThanOrEqual(line.offsetWidth + 1);
    // The search stands on the same two edges as the form's other fields.
    const search = layout.rect('contextual-start-who:header');
    expect(Math.abs(search.left - form.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(search.right - form.right)).toBeLessThanOrEqual(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 120_000);
