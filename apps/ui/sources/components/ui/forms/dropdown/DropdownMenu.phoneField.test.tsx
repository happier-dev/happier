import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HappierFieldBoxTrigger } from '@happier-dev/plugin-ui/presentation';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const popovers = vi.hoisted(() => ({
  opened: [] as Array<
    Readonly<{
      anchorRef: unknown;
      matchAnchorWidth: unknown;
      phonePresentation: unknown;
      placement: unknown;
      flip?: unknown;
    }>
  >,
}));

// A phone's window: the device type comes from the presentation window, as on a 390 pt screen.
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
// The portal and window measurement are the boundary; the menu, its rows and its trigger stay real.
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    undefined,
    {
      onRender: (props) => {
        if (!props.open) return;
        popovers.opened.push({
          anchorRef: props.anchorRef,
          phonePresentation: props.phonePresentation,
          placement: props.placement,
          flip: props.flip,
          matchAnchorWidth:
            props.portal && typeof props.portal === 'object'
              ? props.portal.matchAnchorWidth
              : undefined,
        });
      },
    },
  ),
);

// A phone browser: the web device type reads the user agent (a system boundary) beside the window size.
vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', maxTouchPoints: 5 });
const { DropdownMenu } = await import('./DropdownMenu');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');

afterEach(() => {
  standardCleanup();
  popovers.opened.length = 0;
});

// R3 D2 (lab dt12-cf-accountp): on a phone a page field's choices hang below their field at its width, like on a
// computer; the screen-wide panel opening upward covered the field's own label and the card above it.
it('hangs a page field select below its field box at the box width on a phone', async () => {
  const screen = await renderScreen(
    <ListPresentationProvider value="page">
      <DropdownMenu
        open
        onOpenChange={() => {}}
        selectedId="web"
        onSelect={() => {}}
        items={[
          { id: 'web', title: 'web' },
          { id: 'worker', title: 'worker' },
        ]}
        itemTrigger={{ title: 'Worker' }}
      />
    </ListPresentationProvider>,
  );
  await vi.waitFor(() => expect(popovers.opened.length).toBeGreaterThan(0));
  const box = screen.findByType(HappierFieldBoxTrigger);
  expect(popovers.opened.at(-1)).toEqual({
    anchorRef: box.props.boxRef,
    matchAnchorWidth: true,
    phonePresentation: undefined,
    placement: 'bottom',
    flip: false,
  });
});

it('keeps every other menu the phone panel', async () => {
  await renderScreen(
    <DropdownMenu
      open
      onOpenChange={() => {}}
      onSelect={() => {}}
      items={[{ id: 'rename', title: 'Rename' }]}
      trigger={() => null}
    />,
  );
  await vi.waitFor(() => expect(popovers.opened.length).toBeGreaterThan(0));
  expect(popovers.opened.at(-1)?.phonePresentation).toBe('panel');
});

it('hangs a caller-drawn field trigger\'s choices from its field box the same way (the connected account field)', async () => {
  const box = React.createRef<import('react-native').View>();
  await renderScreen(
    <ListPresentationProvider value="page">
      <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} fieldAnchorRef={box}
        items={[{ id: 'studio', title: 'Lumen Studio' }]} trigger={() => null} />
    </ListPresentationProvider>,
  );
  await vi.waitFor(() => expect(popovers.opened.length).toBeGreaterThan(0));
  expect(popovers.opened.at(-1)).toMatchObject({ anchorRef: box, phonePresentation: undefined, placement: 'bottom', flip: false });
});
