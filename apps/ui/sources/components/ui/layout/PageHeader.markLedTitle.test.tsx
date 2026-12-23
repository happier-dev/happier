import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { NavigationTitleChromeProvider, PageHeader } from '@/components/ui/layout/PageHeader';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
);

type Screen = Awaited<ReturnType<typeof renderScreen>>;
let screen: Screen | null = null;

afterEach(async () => {
  await screen?.unmount();
  screen = null;
});

const publisher = () => ({ setTitle: vi.fn(), setPageTitle: vi.fn(), setBack: vi.fn() });
function Back() {
  return null;
}

// A mark that leads the title is half of one identity line: under phone title chrome the page keeps that line
// (mark and title together), the bar keeps the destination name and Back, as a page that asks to keep its title.
// Both cases open as a deep link with no history Back, where only an entity page puts its Back in the bar.
it('a phone page whose mark leads its title keeps the title beside the mark, and the bar keeps Back and the destination name (J5 S1)', async () => {
  const chrome = publisher();
  screen = await renderScreen(
    <NavigationBackChromeProvider control={Back}>
      <NavigationTitleChromeProvider showsTitle showsBack={false} publisher={chrome}>
        <PageHeader
          testID="header"
          title="Security review of main"
          navigationTitle="Reviews"
          leading={<React.Fragment />}
          markSpan="title"
        />
      </NavigationTitleChromeProvider>
    </NavigationBackChromeProvider>,
  );

  expect(screen.getTextContent()).toContain('Security review of main');
  expect(chrome.setTitle).toHaveBeenCalledWith('Reviews');
  expect(chrome.setTitle).not.toHaveBeenCalledWith('Security review of main');
  expect(chrome.setBack).toHaveBeenCalledWith(expect.anything());
});

it('a phone page without a mark leaves its title to the bar, as before (J5 S1)', async () => {
  const chrome = publisher();
  screen = await renderScreen(
    <NavigationBackChromeProvider control={Back}>
      <NavigationTitleChromeProvider showsTitle showsBack={false} publisher={chrome}>
        <PageHeader testID="header" title="Security review of main" navigationTitle="Reviews" markSpan="title" />
      </NavigationTitleChromeProvider>
    </NavigationBackChromeProvider>,
  );

  expect(screen.getTextContent()).not.toContain('Security review of main');
  expect(chrome.setTitle).toHaveBeenCalledWith('Security review of main');
  expect(chrome.setBack).not.toHaveBeenCalled();
});
