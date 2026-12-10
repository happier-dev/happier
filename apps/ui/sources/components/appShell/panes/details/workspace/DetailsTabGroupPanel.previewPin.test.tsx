import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { DetailsTabHeader } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { PaneRegionProvider } from '@/components/appShell/panes/paneRegion';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { renderPluginNavigationActions } from '@/components/plugins/surfaces/pluginPageHeaderActions';

import { DetailsTabGroupPanel } from './DetailsTabGroupPanel';
import type { DetailsTabState } from './detailsWorkspaceTypes';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
  const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
  return createExpoVectorIconsMock();
});

type MenuRow = { title: string; testID: string; onSelect: () => void };

// The one preview tab of a Session's Details (a plugin destination opened by the rail lands the same way: the
// default open intent is a preview). Its strip folds because the page draws its own header.
const headers: ReadonlyArray<readonly [string, (entry: DetailsTabState) => React.ReactNode]> = [
  ['a plugin page header', () => renderPluginNavigationActions(null, 'page')],
  ['a core Details tab header', (entry) => <DetailsTabHeader testID={`header-${entry.key}`} title={entry.title} />],
];
const sizes = [['a wide pane', 'details'], ['a phone', 'phone']] as const;

describe('a single preview Details tab whose strip folds still offers Pin and Unpin', () => {
  describe.each(sizes)('on %s', (_sizeName, size) => {
    it.each(headers)('%s: Pin pins the previewed tab and Unpin returns it', async (_name, renderHeader) => {
      const handles: { pane?: AppPaneScopeApi } = {};
      function Pane() {
        const scope = useAppPaneScope('session:preview-pin');
        handles.pane = scope;
        const group = scope.scopeState?.details.groups?.[0];
        if (!group) return null;
        return (
          <SurfaceStateSizeProvider size={size}>
            <DetailsTabGroupPanel
              pane={scope}
              group={group}
              collapseSingleTabStrip
              testIds={{ tab: (key: string) => `strip-tab-${key}` }}
              renderHeaderLeadingActions={() => null}
              renderHeaderActions={() => null}
              renderTabContent={renderHeader}
            />
          </SurfaceStateSizeProvider>
        );
      }
      const screen = await renderScreen(
        <AppPaneProvider>
          <PluginSurfaceFocusEligibilityProvider active>
            <PaneRegionProvider region="details"><Pane /></PaneRegionProvider>
          </PluginSurfaceFocusEligibilityProvider>
        </AppPaneProvider>,
      );
      const menuRows = (): MenuRow[] => screen.root.findAll((node) => Array.isArray(node.props?.actions)
        && typeof node.props?.testID === 'string' && /menu$/.test(node.props.testID))
        .flatMap((node) => node.props.actions as MenuRow[]);
      try {
        const tab = createWorkspaceFileDetailsTab('retry.ts');
        await act(async () => handles.pane!.openDetailsTab(tab));
        const group = () => handles.pane!.scopeState!.details.groups![0]!;
        expect(group().tabs).toHaveLength(1);
        expect(group().tabs[0]).toMatchObject({ isPreview: true, isPinned: false });
        // The strip is folded: nothing but the page's own header is on screen.
        expect(screen.findAllHostsByTestId(`strip-tab-${tab.key}`)).toHaveLength(0);

        const pin = menuRows().find((row) => row.title === 'session.detailsPanel.pinTabA11y');
        expect(pin, 'Pin in the folded header’s ⋯').toBeDefined();
        await act(async () => pin!.onSelect());
        expect(group().tabs[0]).toMatchObject({ isPinned: true, isPreview: false });

        const unpin = menuRows().find((row) => row.title === 'session.detailsPanel.unpinTabA11y');
        expect(unpin, 'Unpin in the folded header’s ⋯').toBeDefined();
        await act(async () => unpin!.onSelect());
        expect(group().tabs[0]).toMatchObject({ isPinned: false, isPreview: true });
      } finally {
        await screen.unmount();
      }
    });
  });
});
