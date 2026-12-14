import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { ItemGroup, ItemGroupDefaultSurfaceProvider } = await import('@/components/ui/lists/ItemGroup');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { VitalsSheet, VitalsTile, VitalsValue } = await import('./VitalsSheet');

afterEach(() => standardCleanup());

// D6-10: the Processes tiles stand inside the bare section that caps the table, and started 4 px left of the page
// header and of the same tiles on the Overview, which stand on the page itself.
it('starts its tiles on the same text edge on the page and inside a bare section of it', async () => {
  const sheet = (testID: string) => (
    <VitalsSheet columns={3}>{[<VitalsTile key="cpu" testID={testID} label="CPU" value={<VitalsValue value="46" unit="%" />} />]}</VitalsSheet>
  );
  const screen = await renderScreen(
    // Page sections lie flat by default (Appearance).
    <ItemGroupDefaultSurfaceProvider value="flat">
      <ListPresentationProvider value="page">
        {sheet('on-page')}
        <ItemGroup header="none" surface="none">{sheet('in-section')}</ItemGroup>
      </ListPresentationProvider>
    </ItemGroupDefaultSurfaceProvider>,
  );
  const number = (value: unknown) => (typeof value === 'number' ? value : 0);
  const textStart = (testID: string) => {
    let offset = 0;
    for (let node: typeof screen.root | null = screen.findAllByTestId(testID).find((entry) => typeof entry.type === 'string')!; node; node = node.parent) {
      if (typeof node.type !== 'string') continue;
      const style = flattenTestStyle(node.props.style);
      offset += number(style.marginLeft ?? style.marginHorizontal) + number(style.paddingLeft ?? style.paddingHorizontal);
    }
    return offset;
  };
  expect(textStart('on-page')).toBeGreaterThan(0);
  expect(textStart('in-section')).toBe(textStart('on-page'));
});
