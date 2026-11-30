// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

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
