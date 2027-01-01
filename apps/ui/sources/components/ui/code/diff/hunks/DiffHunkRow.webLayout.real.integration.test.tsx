// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { DiffHunkInfo } from '../diffViewerTypes';

/** Why a change cannot be discarded, as a browser fits it into a wide and a narrow code column. */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
  const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
  const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return { ...mock, default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});

installWebLayoutBridge();

const REASON = 'Individual changes cannot be discarded in untracked files.';
const hunk: DiffHunkInfo = { index: 0, hunkIndex: 0, key: 'hunk', oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, sectionHeading: '',
  rangeStart: 1, rangeEnd: 1, rangeSide: 'new', firstChangeLineId: 'line', revealLineId: 'line', changeLineIds: ['line'] };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

describe('the reason beside a change that cannot be discarded', () => {
  it.each([
    { device: 'desktop', width: 260 }, { device: 'desktop', width: 490 }, { device: 'phone', width: 328 }, { device: 'phone', width: 298 },
  ])('reads whole in a $width px column on a $device', async ({ device, width }) => {
    const viewport = device === 'phone' ? { width: 390, height: 844 } : { width: 1200, height: 800 };
    vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
    const { DiffHunkRow } = await import('./DiffHunkRow');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <View style={{ width }}>
        <DiffHunkRow hunk={hunk} review={{ currentIndex: 0, actions: { keep: () => {}, discard: () => {} },
          disabledReason: (_hunk, action) => action === 'discard' ? REASON : null }} />
      </View>,
    ));
    const layout = await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
    const row = layout.rect('diff-hunk-row-0');
    const reason = layout.rect('diff-hunk-reason-0');
    expect(reason.text).toBe(REASON);
    expect(reason.scrollWidth!).toBeLessThanOrEqual(reason.clientWidth!);
    expect(reason.width).toBeGreaterThan(100);
    expect(reason.right).toBeLessThanOrEqual(row.right + 0.5);
    expect(reason.bottom).toBeLessThanOrEqual(row.bottom + 0.5);
    if (device === 'phone') return;
    // The name and both buttons keep the first line; a narrow column says the reason beneath them.
    const keep = layout.rect('diff-hunk-keep-0');
    expect(keep.right).toBeLessThanOrEqual(row.right + 0.5);
    expect(layout.rect('diff-hunk-discard-0').right).toBeLessThanOrEqual(keep.left + 0.5);
    if (width < 320) expect(reason.top).toBeGreaterThanOrEqual(keep.bottom - 4);
  });
});
