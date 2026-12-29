import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook, renderScreen } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';
import type { StoreListingReference } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';

const openStoreSpy = vi.fn();
const pushRetainingCurrentSpy = vi.fn();
const location = vi.hoisted(() => ({ pathname: '/projects' }));

vi.mock('@/components/appShell/panes/details/detailsPaneAvailability', () => ({
  useDetailsPaneAvailable: () => true,
}));
vi.mock('@/components/settings/plugins/model/usePluginsOpenItem', () => ({
  usePluginsOpenItem: () => ({ openStore: openStoreSpy, storeOpenItem: null }),
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  Stack: { Screen: () => null },
  useIsFocused: () => true,
  useIsPresented: () => true,
  useLocalSearchParams: () => ({}),
  usePathname: () => location.pathname,
  useRouter: () => ({ pushRetainingCurrent: pushRetainingCurrentSpy }),
}));
vi.mock('@/components/settings/plugins/model/useStoreProjectScope', () => ({
  useStoreProjectScope: () => ({ project: null }),
}));
vi.mock('@/components/settings/plugins/model/useStoreMachineScope', () => ({
  useStoreMachineScope: () => null,
  useStoreChosenMachine: () => null,
  useStoreBrowserProfileScope: () => null,
}));
vi.mock('@/utils/navigation/useNavigationFocusReturn', () => ({
  useNavigationFocusReturn: () => (fn: () => unknown) => fn(),
}));
vi.mock('./StoreSoftwarePage', () => ({
  StoreSoftwareRouteListing: ({ onClose }: { onClose: () => void }) =>
    React.createElement('button', { testID: 'mock-store-software-close', onPress: onClose }, 'Software Listing'),
}));

import { useOpenStoreListing } from './StoreListing';

const softwareRef: StoreListingReference = {
  type: 'software',
  value: { kind: 'software', id: 'railpack' } as never,
};

describe('useOpenStoreListing inside a modal', () => {
  beforeEach(() => {
    openStoreSpy.mockClear();
    pushRetainingCurrentSpy.mockClear();
  });

  it('stacks the Store listing sheet above the covering modal and retains the draft underneath on close', async () => {
    let closeDraftRef: (() => void) | null = null;
    function DraftModal({ onClose }: { onClose: () => void }) {
      closeDraftRef = onClose;
      const [draftValue, setDraftValue] = React.useState('initial');
      const openListing = useOpenStoreListing();
      return React.createElement(
        React.Fragment,
        null,
        React.createElement('button', {
          testID: 'draft-mutate',
          onPress: () => setDraftValue('kept-user-draft'),
        }, draftValue),
        React.createElement('button', {
          testID: 'draft-open-store',
          onPress: () => openListing(softwareRef),
        }, 'Open Railpack Setup'),
      );
    }

    const screen = await renderScreen(React.createElement(ModalProvider, null, React.createElement('div')));
    try {
      await act(async () => {
        Modal.show({ component: DraftModal, props: {} });
      });
      await act(async () => {
        screen.pressByTestId('draft-mutate');
      });
      expect(screen.findByTestId('draft-mutate')?.props.children).toBe('kept-user-draft');

      await act(async () => {
        screen.pressByTestId('draft-open-store');
      });

      // Must stack a modal sheet above DraftModal rather than opening the page Details pane or navigating underneath.
      expect(openStoreSpy).not.toHaveBeenCalled();
      expect(pushRetainingCurrentSpy).not.toHaveBeenCalled();
      expect(screen.findByTestId('mock-store-software-close')).toBeTruthy();

      // Closing the stacked listing sheet returns to the untouched DraftModal.
      await act(async () => {
        screen.pressByTestId('mock-store-software-close');
      });
      await vi.waitFor(() => {
        expect(screen.findByTestId('mock-store-software-close')).toBeNull();
      });
      expect(screen.findByTestId('draft-mutate')?.props.children).toBe('kept-user-draft');
    } finally {
      await act(async () => {
        closeDraftRef?.();
      });
    }
  });
});

describe('useOpenStoreListing on a page', () => {
  beforeEach(() => {
    openStoreSpy.mockClear();
    pushRetainingCurrentSpy.mockClear();
  });

  it.each([
    { pathname: '/projects/one/environments/two', opens: 'page' },
    { pathname: '/plugins', opens: 'pane' },
  ])('opens the listing as a $opens from $pathname', async ({ pathname, opens }) => {
    // Only the Store's own page shows the listing beside itself; anywhere else that choice would open nothing.
    location.pathname = pathname;
    const hook = await renderHook(useOpenStoreListing);
    try {
      await act(async () => { hook.getCurrent()(softwareRef); });
      expect(openStoreSpy).toHaveBeenCalledTimes(opens === 'pane' ? 1 : 0);
      expect(pushRetainingCurrentSpy).toHaveBeenCalledTimes(opens === 'page' ? 1 : 0);
    } finally {
      await hook.unmount();
      location.pathname = '/projects';
    }
  });
});
