/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import type { AgentInputContentPopoverRenderArgs } from './AgentInputContentPopover';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
installPopoverCommonModuleMocks({
  reactNative: async () => {
    const nativeWeb =
      await vi.importActual<typeof import('react-native-web')>(
        'react-native-web',
      );
    const dimensions = () => ({
      width: viewport.width,
      height: viewport.height,
      scale: 1,
      fontScale: 1,
    });
    return {
      ...nativeWeb,
      // Viewport dimensions are a platform boundary; the real sheet, popover and RNW refs run below it.
      Dimensions: {
        get: dimensions,
        addEventListener: nativeWeb.Dimensions.addEventListener.bind(
          nativeWeb.Dimensions,
        ),
      },
      useWindowDimensions: dimensions,
    };
  },
});

const { AgentInputContentPopover } = await import('./AgentInputContentPopover');
const { View, Text } = await import('react-native');
const { SheetDragZone } = await import('@/modal/components/card/sheetDragDismiss');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function Surface(
  props: Readonly<{
    phonePresentation?: 'sheet';
    phoneSheetHeightFraction?: number;
    onArgs: (args: AgentInputContentPopoverRenderArgs) => void;
    onRequestClose?: () => void;
  }>,
) {
  const anchorRef = React.useRef<React.ElementRef<typeof View>>(null);
  return (
    <View>
      <View ref={anchorRef} testID="status-row" />
      <AgentInputContentPopover
        open
        anchor="row"
        anchorRef={anchorRef}
        {...(props.phonePresentation
          ? { phonePresentation: props.phonePresentation }
          : {})}
        phoneSheetHeightFraction={props.phoneSheetHeightFraction}
        header={{ title: 'Side question', placement: 'label' }}
        scrollEnabled={false}
        onRequestClose={props.onRequestClose ?? (() => {})}
        content={(args) => {
          props.onArgs(args);
          return (
            <View testID="side-question-body">
              {/* The body leads with its own title; it is where a finger takes the sheet down. */}
              <SheetDragZone testID="side-question-header">
                <Text>Which debounce does search use?</Text>
              </SheetDragZone>
            </View>
          );
        }}
      />
    </View>
  );
}

it('presents a reading surface on a phone as the undimmed sheet that leads with its own title', async () => {
  let args: AgentInputContentPopoverRenderArgs | undefined;
  await act(async () =>
    root.render(
      <Surface
        phonePresentation="sheet"
        onArgs={(next) => {
          args = next;
        }}
      />,
    ),
  );
  expect(
    document.querySelector('[data-testid="side-question-body"]'),
  ).not.toBeNull();
  expect(args?.presentation).toBe('sheet');
  // The medium detent is the owner's half screen, bounded by the composer popover's height cap.
  expect(args?.maxHeight).toBeGreaterThan(0);
  expect(args?.maxHeight).toBeLessThanOrEqual(
    Math.min(420, viewport.height / 2),
  );
  // Undimmed: the transcript above stays readable and live, and the sheet keeps no band of its own.
  expect(document.querySelector('[data-testid="modal-scrim"]')).toBeNull();
  expect(
    document.querySelector('[data-testid="popover-sheet.close"]'),
  ).toBeNull();
});

it('dims the screen behind a sheet that is chosen from and lets it hold its share of the phone', async () => {
  let args: AgentInputContentPopoverRenderArgs | undefined;
  await act(async () =>
    root.render(<Surface phonePresentation="sheet" phoneSheetHeightFraction={0.86} onArgs={(next) => { args = next; }} />),
  );
  expect(args?.presentation).toBe('sheet');
  expect(document.querySelector('[data-testid="modal-scrim"]')).not.toBeNull();
  // Past half the screen and past the desktop cap (420), within its share.
  expect(args?.maxHeight).toBeGreaterThan(viewport.height / 2);
  expect(args?.maxHeight).toBeLessThanOrEqual(Math.round(viewport.height * 0.86));
});

it('keeps every other composer popover on its phone panel', async () => {
  let args: AgentInputContentPopoverRenderArgs | undefined;
  await act(async () =>
    root.render(
      <Surface
        onArgs={(next) => {
          args = next;
        }}
      />,
    ),
  );
  expect(args?.presentation).not.toBe('sheet');
  expect(
    document.querySelector('[data-testid="popover-sheet.close"]'),
  ).toBeNull();
});

// The pointer is the browser boundary; react-native-web's responder system and the sheet's drag run for real beneath it.
// Each event is one frame after the last, as from a finger: a move at the previous one's time is a duplicate to the responder.
let pointerTime = 1_000;
function drag(target: Element, fromY: number, toY: number) {
  const at = (type: string, y: number, buttons: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: 100, clientY: y });
    // jsdom has no page scroll, so the page point is the client point (a browser fills it in).
    Object.defineProperties(event, { pageX: { value: 100 }, pageY: { value: y }, timeStamp: { value: (pointerTime += 16) } });
    target.dispatchEvent(event);
  };
  act(() => {
    at('mousedown', fromY, 1);
    for (let step = 1; step <= 4; step += 1) at('mousemove', fromY + ((toY - fromY) * step) / 4, 1);
    at('mouseup', toY, 0);
  });
}

it('takes the undimmed sheet down when its own title is dragged down, and leaves it on an upward drag (QA-1 pass 2)', async () => {
  const onRequestClose = vi.fn();
  await act(async () =>
    root.render(<Surface phonePresentation="sheet" onArgs={() => {}} onRequestClose={onRequestClose} />),
  );
  const header = document.querySelector('[data-testid="side-question-header"]')!;
  expect(header).not.toBeNull();
  drag(header, 400, 360);
  expect(onRequestClose).not.toHaveBeenCalled();
  drag(header, 400, 640);
  expect(onRequestClose).toHaveBeenCalledTimes(1);
});
