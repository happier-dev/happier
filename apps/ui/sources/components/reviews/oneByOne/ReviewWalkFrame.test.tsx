import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

import { StackOptionsHeader } from '@/components/navigation/Header';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { ReviewWalkFrame } from './ReviewWalkFrame';

afterEach(standardCleanup);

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
