import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { LiveStreamInputLayer } from '@/components/stream/LiveStreamInputLayer';
import { RemoteViewerControlBar } from '@/components/stream/RemoteViewerControlBar';

// Frame measurement is an OS image boundary absent from the host renderer.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 1280, height: 800 }) });
});

// The primary-pointer media queries are the platform boundary: the control bar stands only for a finger.
const pointer = vi.hoisted(() => ({ coarse: false }));
Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: (query: string) => ({
  matches: query === '(pointer: coarse)' || query === '(hover: none)' ? pointer.coarse
    : query === '(pointer: fine)' || query === '(hover: hover)' ? !pointer.coarse : false,
  media: query, onchange: null, addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
}) });
afterEach(() => { pointer.coarse = false; });

import {
  BrowserStreamedTarget,
  type BrowserStreamedPageRect,
  type BrowserStreamedSurfaceRuntime,
} from './BrowserStreamedTarget';

/** A frame the player has drawn: a 1280×800 desktop page the agent's viewer sized, watched from a narrow pane. */
function watchedRuntime(viewport = { width: 1280, height: 800, deviceScaleFactor: 1 }): BrowserStreamedSurfaceRuntime {
  return {
    machineName: 'NLDW4',
    playerState: {
      phase: 'playing',
      selectedCodec: null,
      activeRenderer: 'image',
      lastFrameUrl: 'data:image/png;base64,AA==',
      lastFrameAtMs: 1,
      decodedFrames: 1,
      droppedFrames: 0,
      bufferedBytes: 0,
      diagnostic: null,
      renderEvent: null,
    } as unknown as NonNullable<BrowserStreamedSurfaceRuntime['playerState']>,
    input: {
      sourceId: 'source_1',
      streamId: 'stream_1',
      send: () => {},
      viewport,
    },
  };
}

it('draws a controlling mouse viewer’s destination inside the picture and hides it on exit or a phone', async () => {
  const view = (size: 'details' | 'phone', destination: string | null) => {
    const runtime = watchedRuntime();
    const input = { ...runtime.input!, viewerInput: { controlling: true, controlEpoch: 1 }, hoveredLink: destination };
    return <SurfaceStateSizeProvider size={size}>
      <BrowserStreamedTarget runtime={{ ...runtime, input }} agentName="Agent" testID="hover" />
    </SurfaceStateSizeProvider>;
  };
  const screen = await renderScreen(view('details', null));
  try {
    await act(async () => screen.findHostByTestId('hover-live')!.props.onLayout({ nativeEvent: { layout: { width: 800, height: 500 } } }));
    expect(screen.findByTestId('hover-hovered-link')).toBeNull();
    await act(async () => screen.findHostByTestId('hover-live')!.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } }));
    await screen.update(view('details', 'https://hover.test/next'));
    expect(screen.findByTestId('hover-hovered-link')).not.toBeNull();
    await act(async () => screen.findHostByTestId('hover-live')!.props.onPointerLeave?.());
    expect(screen.findByTestId('hover-hovered-link')).toBeNull();
    await act(async () => screen.findHostByTestId('hover-live')!.props.onPointerEnter({ nativeEvent: { pointerType: 'mouse' } }));
    await screen.update(view('phone', 'https://hover.test/next'));
    expect(screen.findByTestId('hover-hovered-link')).toBeNull();
  } finally { await screen.unmount(); }
});

it.each([false, true])('picks a press from the displayed page while scroll still reaches Chrome (controlling=%s)', async controlling => {
  const runtime = watchedRuntime();
  const pointer = vi.fn();
  const pick = Object.assign(vi.fn(), { writing: false, pointer });
  const send = vi.fn();
  const sendInput = vi.fn();
  const view = (editing: boolean) => <BrowserStreamedTarget
    agentName="Agent" testID="edit-press" onPagePress={editing ? pick : undefined}
    runtime={{ ...runtime, input: { ...runtime.input!, send, sendInput, viewerInput: { controlling, controlEpoch: 1 } } }}
  />;
  const screen = await renderScreen(view(true));
  try {
    await act(async () => screen.findHostByTestId('edit-press-live')!.props.onLayout({ nativeEvent: { layout: { width: 800, height: 500 } } }));
    await act(async () => screen.findHostByTestId('edit-press-live')!.props.onPointerLeave());
    await act(async () => screen.findHostByTestId('edit-press-live')!.props.onPointerEnter({ nativeEvent: { pointerType: 'mouse' } }));
    expect(pointer.mock.calls).toEqual([[false], [true]]);
    const press = async () => act(async () => {
      const input = screen.findHostByTestId('edit-press-input-capture')!;
      input.props.onFocus();
      input.props.onResponderStart({ nativeEvent: { locationX: 200, locationY: 250, timestamp: 1 } });
      input.props.onResponderRelease({ nativeEvent: { locationX: 200, locationY: 250, timestamp: 2 } });
    });
    send.mockClear();
    sendInput.mockClear();
    await press();
    await vi.waitFor(() => expect(pick).toHaveBeenCalled());
    const layerBefore = screen.root.findByType(LiveStreamInputLayer);
    for (const key of ['Enter', ' ', 'a']) await act(async () => {
      screen.findHostByTestId('edit-press-input-capture')!.props.onKeyDown({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect([layerBefore.props.onClipboardShortcut, layerBefore.props.onFileDrop]).toEqual([undefined, undefined]);
    expect(pick.mock.calls).toEqual([[{ x: 320, y: 400 }, { width: 1280, height: 800 }]]);
    expect(send).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();

    const layer = screen.root.findByType(LiveStreamInputLayer);
    await act(async () => layer.props.onGesture({ eventId: 'wheel', action: {
      kind: 'wheel', point: { x: 0.25, y: 0.5 }, deltaX: 0, deltaY: 42, orientation: 'portrait', viewport: layer.props.viewport!, content: layer.props.content!,
    } }));
    expect(sendInput.mock.calls.concat(send.mock.calls).map(([input]) => input))
      .toEqual([expect.objectContaining({ kind: 'wheel', deltaY: 42 })]);
    send.mockClear();
    sendInput.mockClear();

    pick.writing = true;
    await screen.update(view(true));
    await act(async () => {
      screen.findHostByTestId('edit-press-input-capture')!.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(sendInput.mock.calls.concat(send.mock.calls).map(([input]) => input))
      .toEqual([expect.objectContaining({ kind: 'key', key: 'Enter' })]);

    await screen.update(view(false));
    await press();
    expect(pick).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(sendInput.mock.calls.length + send.mock.calls.length).toBeGreaterThan(0));
  } finally { await screen.unmount(); }
});

describe('BrowserStreamedTarget of a Chrome tab that ended', () => {
  const end = { end: 'tabClosed' as const, title: 'Tab closed in Chrome', detail: 'Reopen it to continue' };

  it('keeps the last picture and says how old it is; without one it says what happened in its place', async () => {
    const screen = await renderScreen(<BrowserStreamedTarget runtime={{ ...watchedRuntime(), terminal: true }} chromeTabEnd={end} agentName="Agent" testID="stream" />);
    expect(screen.findByTestId('stream-player')).not.toBeNull();
    expect(screen.findByTestId('stream-last-picture-note')).not.toBeNull();
    expect(screen.findByTestId('stream-chrome-ended')).toBeNull();
    await screen.update(<BrowserStreamedTarget runtime={{ machineName: 'NLDW4', playerState: null, terminal: true }} chromeTabEnd={end} agentName="Agent" testID="stream" />);
    expect(screen.findByTestId('stream-chrome-ended')).not.toBeNull();
    expect(screen.getTextContent()).toContain(end.title);
    await screen.unmount();
  });

  it('rings the page only while this viewer is the person in control of it', async () => {
    const controlled = (controlling: boolean) => { const runtime = watchedRuntime(); return <BrowserStreamedTarget agentName="Agent" testID="stream" humanInControl
      runtime={{ ...runtime, input: { ...runtime.input!, viewerInput: { controlling, controlEpoch: 2 } } }} />; };
    const screen = await renderScreen(controlled(true));
    expect(screen.findByTestId('stream-control-ring')).not.toBeNull();
    await screen.update(controlled(false));
    expect(screen.findByTestId('stream-control-ring')).toBeNull();
    await screen.unmount();
  });
});

it('asks the person to resume a stopped Session before using its Browser', async () => {
  const screen = await renderScreen(<BrowserStreamedTarget agentName="Agent" testID="stream" runtime={{
    machineName: 'NLDW4',
    playerState: null,
    discoveryFailure: { ok: false, errorCode: 'session_not_running', error: 'Session is not running' },
  }} />);
  try {
    expect(screen.findByTestId('stream-unavailable')).not.toBeNull();
    expect(screen.getTextContent()).toMatch(/Resume (?:the Session|it)/i);
  } finally { await screen.unmount(); }
});

describe('BrowserStreamedTarget page placement', () => {
  it.each([undefined, 'phone'] as const)('offers a soft keyboard only on phone surfaces (size=%s)', async size => {
    pointer.coarse = true;
    const runtime = watchedRuntime();
    const controlled: BrowserStreamedSurfaceRuntime = { ...runtime, input: { ...runtime.input!,
      viewerInput: { controlling: true, controlEpoch: 1 } as NonNullable<NonNullable<BrowserStreamedSurfaceRuntime['input']>['viewerInput']>,
      editableTarget: { editable: true, inputMode: 'text', secret: false, multiline: false }, sendInput: vi.fn() } };
    const screen = await renderScreen(<SurfaceStateSizeProvider size={size}>
      <BrowserStreamedTarget runtime={controlled} agentName="Agent" testID="stream" />
    </SurfaceStateSizeProvider>);
    await act(async () => screen.findHostByTestId('stream-live')!.props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
    try {
      const keyboard = screen.root.findByType(RemoteViewerControlBar).props.actions.keyboard;
      if (size === 'phone') {
        expect(keyboard).toMatchObject({ available: true, showKeyboard: expect.any(Function), hideKeyboard: expect.any(Function) });
        expect(screen.findByTestId('stream-input-controls-keyboard')?.props.disabled).toBe(false);
      } else {
        expect(keyboard).toBeUndefined();
        expect(screen.findByTestId('stream-input-controls-keyboard')).toBeNull();
      }
    } finally { await screen.unmount(); }
  });

  it('remaps the same point of the displayed image after its aspect changes in place', async () => {
    const send = vi.fn();
    const reports = vi.fn();
    const runtime = watchedRuntime({ width: 400, height: 300, deviceScaleFactor: 1 });
    const target = (frameUrl: string) => <BrowserStreamedTarget
      runtime={{ ...runtime, input: { ...runtime.input!, send,
        viewerInput: { controlling: true, controlEpoch: 1 } },
        playerState: { ...runtime.playerState!, selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg', lastFrameUrl: frameUrl } }}
      agentName="Agent" onPageRectChange={reports} testID="resize" />;
    const screen = await renderScreen(target('data:image/jpeg;base64,AQID'));
    try {
      await act(async () => screen.findHostByTestId('resize-live')!.props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }));
      const imageLoaded = (width: number, height: number) => act(async () => {
        screen.findHostByTestId('resize-player-frame')!.props.onLoad?.({ nativeEvent: { source: { width, height } } });
      });
      await imageLoaded(400, 300);
      const initial = reports.mock.lastCall?.[0];
      expect(initial).toMatchObject({ x: 0, y: 0, width: 400, height: 300 });
      const click = async (x: number, y: number) => act(async () => {
        const input = screen.findHostByTestId('resize-input-capture')!;
        input.props.onFocus();
        input.props.onResponderStart({ nativeEvent: { locationX: x, locationY: y, timestamp: 1 } });
        input.props.onResponderRelease({ nativeEvent: { locationX: x, locationY: y, timestamp: 2 } });
      });
      const tap = expect.objectContaining({ kind: 'tap', x: 0.25, y: 0.5 });
      await click(100, 150);
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(tap));
      send.mockClear();
      await screen.update(target('data:image/jpeg;base64,BAUG'));
      await imageLoaded(400, 150);
      const resized = reports.mock.lastCall?.[0];
      expect(resized).toMatchObject({ x: 0, y: 0, width: 400, height: 150 });
      await click(100, 225);
      await click(100, 75);
      await vi.waitFor(() => expect(send.mock.calls.map(([event]) => event).filter(event => event.kind === 'tap')).toEqual([tap]));
    } finally { await screen.unmount(); }
  });

  it('draws a watched page across the pane width from the top, not centred between grey bars', async () => {
    const rects: (BrowserStreamedPageRect | null)[] = [];
    const onPageRectChange = vi.fn((rect: BrowserStreamedPageRect | null) => {
      rects.push(rect);
    });
    const screen = await renderScreen(
      <BrowserStreamedTarget
        runtime={watchedRuntime()}
        agentName="Agent"
        onPageRectChange={onPageRectChange}
        testID="stream"
      />,
    );
    await act(async () => {
      screen
        .findHostByTestId('stream-live')
        ?.props.onLayout({
          nativeEvent: { layout: { x: 0, y: 0, width: 380, height: 700 } },
        });
    });
    const rect = rects.filter(Boolean).at(-1);
    expect(rect).toMatchObject({ x: 0, y: 0, width: 380 });
    expect(rect?.height).toBeCloseTo(237.5);
  });

  it('draws a page smaller than the pane at its own size, centred, never blown up (DESIGN-ACCEPT-138 fix 21)', async () => {
    const rects: (BrowserStreamedPageRect | null)[] = [];
    const screen = await renderScreen(
      <BrowserStreamedTarget
        runtime={watchedRuntime({ width: 390, height: 500, deviceScaleFactor: 3 })}
        agentName="Agent"
        onPageRectChange={rect => { rects.push(rect); }}
        testID="stream"
      />,
    );
    await act(async () => {
      screen.findHostByTestId('stream-live')?.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 598, height: 760 } },
      });
    });
    expect(rects.filter(Boolean).at(-1)).toMatchObject({ x: 104, y: 130, width: 390, height: 500 });
  });

  it('takes the page once when the page editor opens, and leaves it to a viewer who takes it later', async () => {
    const runtime = watchedRuntime();
    const sendInput = vi.fn();
    const watched = (controlEpoch: number, controlling: boolean): BrowserStreamedSurfaceRuntime => ({ ...runtime, input: { ...runtime.input!,
      viewerInput: { controlling, controlEpoch } as NonNullable<NonNullable<BrowserStreamedSurfaceRuntime['input']>['viewerInput']>, sendInput } });
    const page = (takesPage: boolean, next: BrowserStreamedSurfaceRuntime) => <BrowserStreamedTarget runtime={next} humanInControl agentName="Agent" takesPage={takesPage} testID="stream" />;
    const screen = await renderScreen(page(false, watched(0, false)));
    await act(async () => {
      screen.findHostByTestId('stream-live')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 770, height: 660 } } });
    });
    expect(sendInput).not.toHaveBeenCalled();
    await screen.update(page(true, watched(0, false)));
    expect(sendInput.mock.calls).toEqual([[expect.objectContaining({ kind: 'viewport', width: 770, height: 660 })]]);
    await screen.update(page(true, watched(1, true)));
    // The editor around the page already says whose it is.
    expect(screen.findByTestId('stream-control-ring')).toBeNull();
    sendInput.mockClear();
    await screen.update(page(true, watched(2, false)));
    expect(sendInput).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('sizes a controlled page to the whole stage under the finger\'s floating control bar', async () => {
    pointer.coarse = true;
    const rects: (BrowserStreamedPageRect | null)[] = [];
    const runtime = watchedRuntime({ width: 390, height: 700, deviceScaleFactor: 3 });
    const controlled: BrowserStreamedSurfaceRuntime = { ...runtime, input: { ...runtime.input!,
      viewerInput: { controlling: true, controlEpoch: 1 } as NonNullable<NonNullable<BrowserStreamedSurfaceRuntime['input']>['viewerInput']>,
      sendInput: vi.fn() } };
    const screen = await renderScreen(
      <BrowserStreamedTarget runtime={controlled} agentName="Agent" onPageRectChange={rect => { rects.push(rect); }} testID="stream" />,
    );
    await act(async () => {
      screen.findHostByTestId('stream-live')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } });
    });
    // The bar's box stands on the stage's foot and is 128 tall, floating over the page: the page keeps the whole
    // stage, and the gesture owner may lift its foot by what the bar covers.
    await act(async () => {
      screen.findHostByTestId('stream-input-controls')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 572, width: 390, height: 128 } } });
    });
    expect(rects.filter(Boolean).at(-1)).toMatchObject({ x: 0, y: 0, width: 390, height: 700 });
    expect(controlled.input!.sendInput).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'viewport', width: 390, height: 700 }));
    expect(screen.findByTestId('stream-input')!.props.coveredBottom).toBe(128);
    await screen.unmount();
  });
});
