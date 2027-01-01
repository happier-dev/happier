// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View: HostView, ScrollView, Text } = await import('react-native');
  return createReanimatedModuleMock({ hostComponents: { View: HostView, ScrollView, Text } });
});
vi.mock('@shopify/react-native-skia', async () =>
  (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { t } = await import('@/text');
const { AgentSessionRow, SessionTableHead } = await import('./StorageAgentSessionsPage');
const { PileBar } = await import('./PileBar');

async function measure(width: number, content: React.ReactNode, texts: readonly string[]) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<View style={{ width, height: 600 }}>{content}</View>));
  try {
    return await measureWebLayout(host, { viewport: { width: 1000, height: 900 }, texts: [...texts], settle: replay => act(replay) });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

const TITLE = 'Relay reconnect backoff';
const row: LocalHistorySessionRowV1 = { source: { agentId: 'claude', sourceKey: 'native' }, remoteSessionId: 'relay', title: TITLE, project: '/work/happier',
  updatedAtMs: 1_790_000_000_000, sizeBytes: 12_400_000, subagentTranscripts: 2, linkedSessionId: null, leavesAtMs: null, kept: false, ref: null, item: null };

it('stands the table head\u2019s box and name over the rows\u2019 own (lab lhTable)', async () => {
  const name = t('machineStorage.localHistory.columns.session');
  const layout = await measure(760, <ItemList><ItemGroup>
    <SessionTableHead tick={{ state: 'group-unchecked', onToggle: () => {} }} sort="newest" onSort={() => {}} />
    <AgentSessionRow row={row} source={undefined} namesAgent={false} removable serverId="home" compact={false} disabled={false} showDivider={false}
      collect={{ state: 'available', onToggle: () => {} }} />
  </ItemGroup></ItemList>, [name, TITLE]);
  expect(layout.rect('local-history-collect-all').left).toBeCloseTo(layout.rect('local-history-session-relay-collect').left, 0);
  expect(layout.textRects(name)[0]!.left).toBeCloseTo(layout.textRects(TITLE)[0]!.left, 0);
});

it('stands the words above Keep and Review on a phone, so none of them is cut (lab lhTable)', async () => {
  const note = 'Codex has no date to move.';
  const layout = await measure(358, <PileBar compact placement="card" bar={{ kind: 'ready', count: 3, freesBytes: 1_400_000_000 }} note={note}
    keepAction={{ label: 'Keep 30 more days', onPress: () => {} }} onReview={() => {}} />, [note]);
  const keep = layout.rect('machine-storage-pile-keep'), review = layout.rect('machine-storage-pile-review');
  expect(keep.top).toBeGreaterThanOrEqual(layout.textRects(note)[0]!.bottom);
  expect(review.left).toBeGreaterThanOrEqual(keep.right);
  expect(keep.top).toBeCloseTo(review.top, 0);
  expect(review.right - keep.left).toBeGreaterThan(310);
});
