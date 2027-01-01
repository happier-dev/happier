import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  useWindowDimensions: () => ({ width: 1200, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

import { StackOptionsHeader } from '@/components/navigation/Header';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { useBottomFooterExtent } from '@/modal/components/card/bottomFooterExtent';
import { ReviewWalkFrame } from './ReviewWalkFrame';

afterEach(() => { vi.unstubAllGlobals(); standardCleanup(); });

it('names the walk in a phone bar that its route leaves unnamed', async () => {
  const page = await renderScreen(<NavigationTitleChromeProvider showsTitle>
    <ReviewWalkFrame title="Parcels to Norway" line="1 of 3" onBack={() => undefined} undo={null} bars={[]} cardKey="one" wentBy={null}
      more={false} swipe={null} answers={[]} />
  </NavigationTitleChromeProvider>);
  const options = Object.assign({ headerTitle: '' }, ...page.root.findAllByType('StackScreen' as never).map(node => node.props.options));
  const bar = await renderScreen(<StackOptionsHeader options={options} routeName="reviews/[id]" canGoBack={false} onBack={() => undefined} />);
  expect(bar.getTextContent()).toContain('Parcels to Norway');
  expect(bar.getTextContent()).toContain('1 of 3');
});

it('keeps the room of its answers free of a passing notice while they stand at the bottom of the window', async () => {
  const kept: number[] = [];
  const Notice = () => { kept.push(useBottomFooterExtent()); return null; };
  const page = await renderScreen(<><ReviewWalkFrame title="Parcels to Norway" line="1 of 3" onBack={() => undefined} undo={null} bars={[]} cardKey="one"
    wentBy={null} more={false} swipe={null} answers={[]} /><Notice /></>);
  const layout = (testID: string, size: object) => act(async () => { page.findByTestId(testID)!.props.onLayout({ nativeEvent: { layout: size } }); });
  await layout('review-one', { width: 390 });
  await layout('review-one:answers-foot', { height: 76 });
  expect(kept.at(-1)).toBe(76);
  await layout('review-one', { width: 1200 });
  expect(kept.at(-1)).toBe(0);
});

it('shows the keys beside the answers only where the page has room for them', async () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('navigator', { maxTouchPoints: 0 });
  const answers = [['Leave it', 'x'], ['Later', 'q'], ['Ask', 'w'], ['Fix it', 'z']].map(([label, letter]) => ({ id: label!, label: label!, letter, onPress: () => undefined }));
  const page = await renderScreen(<ReviewWalkFrame title="Parcels to Norway" line="1 of 3" onBack={() => undefined} undo={null} bars={[]} cardKey="one"
    wentBy={null} more={false} swipe={null} answers={answers} />);
  const width = (value: number) => act(async () => { page.findByTestId('review-one')!.props.onLayout({ nativeEvent: { layout: { width: value } } }); });
  await width(1200);
  for (const letter of ['X', 'Q', 'W', 'Z']) expect(page.getTextContent()).toContain(letter);
  await width(390);
  for (const letter of ['X', 'Q', 'W', 'Z']) expect(page.getTextContent()).not.toContain(letter);
  expect(page.getTextContent()).toContain('Later');
});
