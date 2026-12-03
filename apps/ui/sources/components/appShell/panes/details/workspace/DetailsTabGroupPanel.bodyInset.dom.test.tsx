/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View, Text, ScrollView } = await import('react-native');
  const mock = createReanimatedModuleMock();
  return { ...mock, default: { ...mock.default, View, Text, ScrollView }, View, Text, ScrollView };
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { View } = await import('react-native');
const { DetailsTabGroupPanel } = await import('./DetailsTabGroupPanel');
type PanelProps = React.ComponentProps<typeof DetailsTabGroupPanel>;

describe('Details tab body spacing', () => {
  it('leaves the page top inset between the tab strip and each tab body', async () => {
    const { HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/presentation');
    const pane = { setActiveDetailsTab: vi.fn(), pinDetailsTab: vi.fn(), unpinDetailsTab: vi.fn(), closeDetailsTab: vi.fn() } as unknown as PanelProps['pane'];
    const tabs = ['sql', 'file'].map(kind => ({ key: kind, kind, title: kind, resource: null, isPinned: true, isPreview: false }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<DetailsTabGroupPanel pane={pane}
        group={{ id: 'group', tabKeys: tabs.map(tab => tab.key), activeTabKey: 'sql', tabs, isFocused: true }}
        renderTabContent={tab => <View testID={`body-${tab.key}`} />} />));
      const panels = container.querySelectorAll<HTMLElement>('[role=tabpanel]');
      expect(panels).toHaveLength(2);
      for (const panel of panels) expect(Number.parseFloat(getComputedStyle(panel).paddingTop)).toBe(HAPPIER_PAGE_METRICS.pageHeaderPaddingTopPx);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
