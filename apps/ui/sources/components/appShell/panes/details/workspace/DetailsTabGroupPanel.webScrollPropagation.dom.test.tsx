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

const WheelView = View as unknown as React.ComponentType<Record<string, unknown>>;

describe('DetailsTabGroupPanel web wheel/touch propagation', () => {
  it('delivers wheel/touchmove to React handlers inside a tab while keeping them away from document-level scroll locks', async () => {
    // A scrollable tab body (such as a subagent transcript) consumes React wheel/touch input.
    const tabWheel = vi.fn();
    const tabTouchMove = vi.fn();
    const documentWheel = vi.fn();
    const documentTouchMove = vi.fn();
    const pane = {
      setActiveDetailsTab: vi.fn(),
      pinDetailsTab: vi.fn(),
      unpinDetailsTab: vi.fn(),
      closeDetailsTab: vi.fn(),
    } as unknown as PanelProps['pane'];
    const tabState = {
      key: 'review',
      kind: 'file',
      title: 'Review',
      isPinned: false,
      isPreview: false,
      resource: { kind: 'file', path: 'Review' },
    } as unknown as PanelProps['group']['tabs'][number];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    document.addEventListener('wheel', documentWheel);
    document.addEventListener('touchmove', documentTouchMove);

    try {
      await act(async () => root.render(
        <DetailsTabGroupPanel
          pane={pane}
          group={{ id: 'group:1', tabKeys: ['review'], activeTabKey: 'review', tabs: [tabState], isFocused: true }}
          testIds={{ tab: (key: string) => `strip-tab-${key}` }}
          renderTabContent={() => <WheelView testID="tab-scroll" onWheel={tabWheel} onTouchMove={tabTouchMove} />}
        />,
      ));
      const target = await vi.waitFor(() => {
        const node = container.querySelector<HTMLElement>('[data-testid="tab-scroll"]');
        if (!node) throw new Error('tab body not rendered');
        return node;
      });

      await act(async () => {
        target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
        target.dispatchEvent(new Event('touchmove', { bubbles: true }));
      });

      expect(tabWheel).toHaveBeenCalledTimes(1);
      expect(tabTouchMove).toHaveBeenCalledTimes(1);
      expect(documentWheel).not.toHaveBeenCalled();
      expect(documentTouchMove).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('wheel', documentWheel);
      document.removeEventListener('touchmove', documentTouchMove);
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
