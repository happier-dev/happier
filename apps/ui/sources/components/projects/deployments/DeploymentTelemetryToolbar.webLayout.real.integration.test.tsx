// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

import { DeploymentTelemetryToolbar } from './DeploymentTelemetryToolbar';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

it('restores the full strip when the same toolbar widens with Traces selected', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const tabs = ['Endpoints', 'Traces', 'Exceptions', 'Queries', 'Logs', 'App LLM calls'].map(label => ({ id: label, label }));
  try {
    await act(async () => root.render(
      <DeploymentTelemetryToolbar
        tabs={<SegmentedTabBar tabs={tabs} activeTabId="Traces" onSelectTab={() => {}}
          segmentSizing="content" overflow={{ label: 'More', testID: 'telemetry.more' }} testIDPrefix="telemetry.tab" />}
        status={<span>Receiving · 18:51</span>}
        controls={<div style={{ display: 'flex', gap: 8 }}><button>1 h</button><button>24 h</button><button>7 d</button><button>⋯</button></div>}
      />,
    ));
    const measure = (width: number) => measureWebLayout(host, { viewport: { width, height: 800 }, settle: replay => act(replay) });
    expect((await measure(1440)).rects.has('telemetry.tab:App LLM calls')).toBe(true);
    const narrow = await measure(390);
    expect(narrow.rects.has('telemetry.more')).toBe(true);
    expect(narrow.rects.has('telemetry.tab:Traces')).toBe(true);
    const widened = await measure(1440);
    expect(widened.rects.has('telemetry.more')).toBe(false);
    for (const tab of tabs) expect(widened.rects.has(`telemetry.tab:${tab.id}`)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([358, 1268])('stands the tabs, the controls and the quiet status on one left edge, the status last, at %i px', async (width) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <DeploymentTelemetryToolbar
        tabs={<div data-testid="tabs" style={{ height: 32 }} />}
        status={<span data-testid="status">Kept on a computer for 7 days · 12 MB of 1 GB</span>}
        controls={<div data-testid="controls" style={{ width: 190, height: 32 }} />}
      />,
    ));
    const layout = await measureWebLayout(host, { viewport: { width, height: 800 }, settle: replay => act(replay) });
    const tabs = layout.rect('tabs');
    const controls = layout.rect('controls');
    const status = layout.rect('status');
    expect(controls.left).toBeCloseTo(tabs.left, 0);
    expect(status.left).toBeCloseTo(tabs.left, 0);
    expect(controls.top).toBeGreaterThanOrEqual(tabs.bottom);
    expect(status.top).toBeGreaterThanOrEqual(controls.bottom);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([
  ['a withdrawn collector', { reason: 'The machine that keeps this telemetry is no longer available to you.', action: 'Choose another machine' }],
  ['an offline collector', { presentation: 'chip', reason: 'NLDW6-3-11-20 with a long computer name is offline', action: 'Open machine' }],
] as const)('keeps the status of %s inside a phone, its action within reach', async (_name, status) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <DeploymentTelemetryToolbar
        tabs={<div style={{ height: 32 }} />}
        status={<SurfaceFreshnessLine testID="status" tone="warning" reason={status.reason}
          {...('presentation' in status ? { presentation: status.presentation } : {})}
          action={{ label: status.action, onPress: () => {}, testID: 'status-choose' }} />}
        controls={<div data-testid="controls" style={{ width: 190, height: 32 }} />}
      />,
    ));
    const phone = await measureWebLayout(host, { viewport: { width: 358, height: 800 }, settle: replay => act(replay) });
    const text = phone.rect('status-text');
    const action = phone.rect('status-choose');
    expect(phone.rect('status').left).toBeGreaterThanOrEqual(0);
    expect(text.left).toBeGreaterThanOrEqual(0);
    expect(action.right).toBeLessThanOrEqual(358);
    // The words and their action never cover each other: beside, or beneath.
    expect(action.left >= text.right - 1 || action.top >= text.bottom - 1).toBe(true);
    expect(phone.rect('controls').right).toBeLessThanOrEqual(358);
    expect(phone.rect('controls').top >= phone.rect('status').bottom || phone.rect('controls').bottom <= phone.rect('status').top).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
