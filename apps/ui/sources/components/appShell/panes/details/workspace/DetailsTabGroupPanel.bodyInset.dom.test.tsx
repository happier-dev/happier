/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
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
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { DetailsTabGroupPanel } = await import('./DetailsTabGroupPanel');
type PanelProps = React.ComponentProps<typeof DetailsTabGroupPanel>;

function ScopedPanel({ scopeId, ...props }: Omit<PanelProps, 'pane'> & { scopeId: string }) {
  const pane = useAppPaneScope(scopeId);
  return <DetailsTabGroupPanel {...props} pane={pane} />;
}

describe('Details tab body spacing', () => {
  it('links each tab to its own panel when two pane scopes mount the same tabs', async () => {
    const tabs = ['browser_launchpad', 'file'].map(key => ({ key, kind: 'file', title: key, resource: null, isPinned: true, isPreview: false }));
    const group = { id: 'group', tabKeys: tabs.map(tab => tab.key), activeTabKey: tabs[0]!.key, tabs, isFocused: true };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<AppPaneProvider>
        {['session/home-a', 'session_home-a'].map(scopeId => (
          <div key={scopeId} data-pane-scope={scopeId}>
            <ScopedPanel scopeId={scopeId} group={group}
              renderTabContent={tab => <View testID={`body-${tab.key}`} />} />
          </div>
        ))}
      </AppPaneProvider>));
      const ariaIds = [...container.querySelectorAll('[role=tab], [role=tabpanel]')].map(element => element.id);
      expect(ariaIds).toHaveLength(8);
      expect(ariaIds).not.toContain('');
      expect(new Set(ariaIds).size).toBe(ariaIds.length);
      for (const scope of container.querySelectorAll('[data-pane-scope]')) {
        for (const tab of scope.querySelectorAll('[role=tab]')) {
          const panel = document.getElementById(tab.getAttribute('aria-controls')!);
          expect(panel).not.toBeNull();
          expect(scope.contains(panel)).toBe(true);
          expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
        }
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('leaves the page top inset between the tab strip and each page, and none above a file or a browser, which start with their own band', async () => {
    const { HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/presentation');
    const tabs = ['sql', 'file', 'browser-view'].map(kind => ({ key: kind, kind, title: kind, resource: null, isPinned: true, isPreview: false }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<AppPaneProvider><ScopedPanel scopeId="spacing"
        group={{ id: 'group', tabKeys: tabs.map(tab => tab.key), activeTabKey: 'sql', tabs, isFocused: true }}
        renderTabContent={tab => <View testID={`body-${tab.key}`} />} /></AppPaneProvider>));
      const panels = container.querySelectorAll<HTMLElement>('[role=tabpanel]');
      const inset = HAPPIER_PAGE_METRICS.pageHeaderPaddingTopPx;
      expect([...panels].map(panel => Number.parseFloat(getComputedStyle(panel).paddingTop))).toEqual([inset, 0, 0]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
