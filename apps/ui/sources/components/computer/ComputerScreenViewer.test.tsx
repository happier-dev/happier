import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { PixelRatio, StyleSheet } from 'react-native';

import { renderScreen } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { RemoteViewerControlBar } from '@/components/stream/RemoteViewerControlBar';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { PhoneFloatingChromeFixture } from '@/dev/testkit/fixtures/phoneFloatingChromeFixture';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { LiveStreamInputLayer } from '@/components/stream/LiveStreamInputLayer';
import { BrowserPresenceCapsule } from '@/components/browser/copresence/BrowserPresenceCapsule';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { withComputerPngNativeGeometry } from '@happier-dev/protocol/computer/v1';
import type { VoiceVisualComputerBinding } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createComputerControlClient, getComputerSessionProjection, publishComputerStreamInputFailure } from '@/sync/domains/computer/computerControlClient';
import { projectComputerCopresence } from '@/sync/domains/computer/presence';
import type { MachineLiveStreamRelayEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { createComputerWatchStream, type ComputerScreenStreamRequest } from './ComputerScreenStreamScope';

import {
  ComputerScreenViewer,
  resolveComputerPresenceCapsule,
  type ComputerScreenViewerProps,
} from './ComputerScreenViewer';

vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({ localUri: 'file:///inter.ttf' }) } }));
vi.mock('react-native', async () => {
  const React = await import('react');
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  // Image sizing is a platform boundary; retain the real viewer and input geometry.
  return createReactNativeWebMock({
    Image: Object.assign(
      (props: Record<string, unknown>) => {
        const { source, onLoad } = props as { source?: { uri: string }; onLoad?: (event: unknown) => void };
        React.useLayoutEffect(() => {
          onLoad?.({ nativeEvent: { source: { width: 800, height: 600, uri: 'image' } } });
        }, [source?.uri, onLoad]);
        return React.createElement('Image', props);
      },
      {
        getSize: (
          _url: string,
          success: (width: number, height: number) => void,
        ) => success(800, 600),
      },
    ),
  });
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key, params) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  });
});
// The browser's primary-pointer media queries are the platform boundary: the remote-control bar
// stands over the picture only for a finger (a precise pointer by default here).
const pointer = vi.hoisted(() => ({ coarse: false }));
Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: (query: string) => ({
  matches: query === '(pointer: coarse)' || query === '(hover: none)' ? pointer.coarse
    : query === '(pointer: fine)' || query === '(hover: hover)' ? !pointer.coarse : false,
  media: query, onchange: null, addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
}) });
afterEach(() => { pointer.coarse = false; });

it.each([
  ['on the page that is shown', true],
  // The desktop workspace shows its own tabs and hides the page tree that holds the call's runtimes.
  ['while the page tree around the call is hidden', false],
])('reads only the marked region %s across resize, Stop and remount', async (_where, presented) => {
  const { ActiveComputerWatch } = await import('./ComputerWatchRuntime');
  const { openComputerRegionWatch } = await import('./computerPicture');
  const { registerVoiceVisualFeature } = await import('@/voice/visual/registerVoiceVisualFeature');
  const { getStorage } = await import('@/sync/domains/state/storage');
  const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
  const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
  await installVoicePictureCanvas();
  const attempt = new AbortController();
  const scope = { serverId: 'home', accountId: 'requester' };
  const accountLifetime = { scope, isCurrent: () => !attempt.signal.aborted, onRetire: () => ({ dispose() {} }) };
  const registration = await registerVoiceVisualFeature({ attemptId: 'region', signal: attempt.signal, readAccountScope: () => scope });
  if (!registration.available) throw new Error('Expected the mounted visual attempt');
  const feature = registration;
  const source = { machineId: 'machine', provider: 'cua', target: { kind: 'display', displayId: 'main' } } as const;
  const binding = await feature.reviewComputerShare({ source, access: 'see', processingDestination: 'Voice' }, {
    sourceId: 'screen', signal: attempt.signal, accountLifetime,
  }).share();
  if (!('marks' in binding)) throw new Error('Expected the Computer selection');
  async function picture(size: number, lit: readonly (readonly [number, number])[] = []) {
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#0000ff';
    context.fillRect(0, 0, size, size);
    context.fillStyle = '#00ff00';
    for (const [x, y] of lit) context.fillRect(x, y, 1, 1);
    const blob = await canvas.convertToBlob();
    return `data:image/png;base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
  }
  const frame = { id: 'held', image: { width: 4, height: 4, scale: 1 }, uri: await picture(4) };
  binding.marks.present(frame);
  binding.marks.update(frame, 'person', [{ id: 'marked', kind: 'rectangle', color: 'red', size: 's', rect: { x: 1, y: 1, width: 2, height: 2 } }]);

  const corners = [[1, 1], [4, 1], [1, 4], [4, 4]] as const;
  const baseline = await picture(6);
  const cornerFrames = await Promise.all(corners.map((_, index) => picture(6, corners.slice(0, index + 1))));
  const outside = await picture(6, [...corners, [0, 1], [5, 4]]);
  const outsideAgain = await picture(6, [...corners, [2, 0], [3, 5]]);
  const resized = await picture(10);
  const resizedOutside = await picture(10, [[1, 2]]);
  const resizedInside = await picture(10, [[1, 2], [2, 2]]);
  const Canvas = OffscreenCanvas;
  const readbacks: number[] = [];
  vi.stubGlobal('OffscreenCanvas', class extends Canvas {
    constructor(width: number, height: number) {
      super(width, height);
      const context = this.getContext('2d')!;
      const readPixels = context.getImageData.bind(context);
      context.getImageData = (...rect) => {
        const pixels = readPixels(...rect);
        readbacks.push(pixels.data.byteLength);
        return pixels;
      };
    }
  });

  const deliveries = new Set<(envelope: MachineLiveStreamRelayEnvelopeV1) => void>();
  const admissions: string[] = [];
  const sent: MachineLiveStreamRelayEnvelopeV1[] = [];
  const stream: ComputerScreenStreamRequest = {
    scope: { serverId: scope.serverId, machineId: source.machineId, source: { kind: 'machine-person', personId: scope.accountId } },
    machineId: source.machineId, serverId: scope.serverId, accountLifetime, sourceId: binding.sourceId, machineName: 'Machine',
    onStatusChange() {},
    transport: {
      resolveSocket: async () => ({ scopeUserId: scope.accountId, machineId: source.machineId, viewerId: scope.accountId, socketId: 'viewer',
        onSocketIdChange: () => () => {}, sendEnvelope: envelope => { sent.push(envelope); },
        onEnvelope(listener) { deliveries.add(listener); return () => { deliveries.delete(listener); }; },
        disconnect: async () => {},
      }),
      openRelay: async ({ streamId }) => { admissions.push(streamId); return { ok: true, streamId }; },
    },
  };
  function Viewer() {
    const watch = React.useSyncExternalStore(feature.regionWatch.subscribe, feature.regionWatch.readStream, feature.regionWatch.readStream);
    return <ComputerScreenViewer {...props({ streamInput: stream, watchStream: watch })} />;
  }
  function App({ viewer }: Readonly<{ viewer: boolean }>) {
    return <><PluginSurfaceFocusEligibilityProvider active={presented}><ActiveComputerWatch feature={feature} /></PluginSurfaceFocusEligibilityProvider>{viewer ? <Viewer /> : null}</>;
  }
  const previous = getStorage().getState();
  getStorage().setState({ settingsScope: scope, settings: { ...previous.settings, voice: {
    ...previous.settings.voice, visual: { ...previous.settings.voice.visual, observationMode: 'live_watch' },
  } } });
  const screen = await renderScreen(<App viewer />);
  let started: Promise<string | null> | undefined;
  try {
    await vi.waitFor(() => expect(admissions).toHaveLength(1));
    feature.regionWatch.offer(binding, () => openComputerRegionWatch(binding, stream));
    await act(() => { started = feature.regionWatch.startOffered(binding); });
    await vi.waitFor(() => expect(admissions).toHaveLength(2));
    const activeStream = admissions[1]!;
    expect(deliveries.size).toBe(1);
    async function relay(sequence: number, uri: string, streamId = activeStream) {
      const base64 = uri.split(',')[1]!;
      await act(async () => {
        for (const listener of deliveries) listener({ v: 1, sourceMachineId: source.machineId, targetMachineId: source.machineId, viewerSocketId: 'viewer',
          message: { kind: 'frame', frame: { v: 1, streamId, sequence, timestampMs: sequence,
            payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: base64, payloadSizeBytes: Buffer.from(base64, 'base64').length } },
        });
      });
    }
    const decodeBitmap = createImageBitmap;
    const decode = vi.spyOn(globalThis, 'createImageBitmap');
    function holdNextDecode() {
      const gate = createDeferred<void>();
      const started = createDeferred<void>();
      const finished = createDeferred<void>();
      decode.mockImplementationOnce(async (...args) => {
        const bitmap = await decodeBitmap(...args);
        started.resolve();
        await gate.promise;
        finished.resolve();
        return bitmap;
      });
      return { gate, started, finished };
    }
    await relay(1, baseline);
    await expect(started).resolves.toBeNull();
    await vi.waitFor(() => expect(readbacks).toEqual([4 * 4 * 4]));
    await act(async () => screen.update(<App viewer={false} />));
    for (const [index, changed] of cornerFrames.entries()) {
      await relay(index + 2, changed);
      await vi.waitFor(() => expect(feature.regionWatch.read(binding)).toMatchObject({ kind: 'region', status: 'watching', changes: index + 1 }));
    }
    await relay(6, outside);
    await vi.waitFor(() => expect(readbacks).toEqual(Array(6).fill(64)));
    expect(feature.regionWatch.read(binding)).toMatchObject({ kind: 'region', status: 'watching', changes: 4 });
    expect(admissions).toHaveLength(2);

    const resizing = holdNextDecode();
    await relay(7, outsideAgain);
    await resizing.started.promise;
    await relay(8, resized);
    resizing.gate.resolve();
    await vi.waitFor(() => expect(readbacks.slice(6)).toEqual([4 * 4 * 4, 6 * 6 * 4]));
    expect(feature.regionWatch.read(binding)).toMatchObject({ status: 'watching', changes: 4 });
    await relay(9, resizedOutside);
    await vi.waitFor(() => expect(readbacks.slice(8)).toEqual([6 * 6 * 4]));
    expect(feature.regionWatch.read(binding)).toMatchObject({ status: 'watching', changes: 4 });
    await relay(10, resizedInside);
    await vi.waitFor(() => expect(feature.regionWatch.read(binding)).toMatchObject({ status: 'watching', changes: 5 }));
    expect(admissions).toHaveLength(2);
    await act(async () => feature.stopWatching(binding));

    await act(() => { started = feature.regionWatch.startOffered(binding); });
    await vi.waitFor(() => expect(admissions).toHaveLength(3));
    const cancelling = holdNextDecode();
    await relay(1, baseline, admissions[2]);
    await cancelling.started.promise;
    await act(async () => feature.stopWatching(binding));
    await expect(started).resolves.toBe('tool_cancelled');
    cancelling.gate.resolve();
    await act(async () => cancelling.finished.promise);
    expect(feature.regionWatch.read(binding)).toMatchObject({ status: 'stopped' });
    expect(deliveries.size).toBe(0);
    expect(sent).toContainEqual(expect.objectContaining({ message: { kind: 'control', control: expect.objectContaining({ kind: 'stop', streamId: admissions[2] }) } }));

    await act(async () => screen.update(<></>));
    await act(async () => screen.update(<App viewer={false} />));
    await act(() => { started = feature.regionWatch.startOffered(binding); });
    await vi.waitFor(() => expect(admissions).toHaveLength(4));
    const previousReadbacks = readbacks.length;
    await relay(1, cornerFrames[0]!, admissions.at(-1));
    await expect(started).resolves.toBeNull();
    await vi.waitFor(() => expect(readbacks.slice(previousReadbacks)).toEqual([64]));
    expect(feature.regionWatch.read(binding)).toMatchObject({ kind: 'region', status: 'watching' });
    await relay(2, cornerFrames[1]!, admissions.at(-1));
    await vi.waitFor(() => expect(feature.regionWatch.read(binding)).toMatchObject({ kind: 'region', status: 'watching', changes: 1 }));
  } finally {
    attempt.abort();
    await screen.unmount();
    getStorage().setState({ settings: previous.settings, settingsScope: previous.settingsScope });
    vi.unstubAllGlobals();
  }
});

function props(
  overrides: Partial<ComputerScreenViewerProps> = {},
): ComputerScreenViewerProps {
  return {
    agent: { agentId: null, name: 'Claude' },
    targetTitle: 'Simulator — iPhone 17',
    targetKind: 'window',
    machineName: 'mac-vm-1',
    shared: true,
    stream: null,
    presence: { kind: 'agent', activity: null, target: null, controlEpoch: 0 },
    agentActing: false,
    onTakeControl: vi.fn(async () => ({ status: 'taken' }) as never),
    onHandBack: vi.fn(),
    onCheckAgain: vi.fn(),
    onChooseWindow: vi.fn(),
    onStopSharing: vi.fn(),
    testID: 'v',
    ...overrides,
  };
}

function pictureStage(screen: Awaited<ReturnType<typeof renderScreen>>) {
  // The viewport belongs to the picture's ancestor, not the first measured
  // control in the chrome surrounding it.
  let stage = screen.findHostByTestId('v-picture')?.parent ?? null;
  while (stage && (typeof stage.type !== 'string' || typeof stage.props.onLayout !== 'function')) {
    stage = stage.parent;
  }
  if (!stage) throw new Error('Expected the picture viewport layout owner');
  return stage;
}

describe('ComputerScreenViewer', () => {
  it.each([2, 20])('updates %i watch pictures without redrawing the controls', async frameCount => {
    const watchStream = createComputerWatchStream({
      scope: { serverId: 'home', machineId: 'machine', source: { kind: 'machine-person', personId: 'requester' } },
      machineId: 'machine', serverId: 'home', sourceId: 'source', machineName: 'Machine',
    });
    const readAgentName = vi.fn(() => 'Agent');
    const agent = { agentId: null, get name() { return readAgentName(); } };
    const publishFrame = async (decodedFrames: number) => {
      const uri = `data:image/jpeg;base64,${Buffer.from([decodedFrames, 2, 3]).toString('base64')}`;
      await act(async () => watchStream.publish({
        machineName: 'Machine', input: null,
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: uri, decodedFrames, droppedFrames: 0, bufferedBytes: 0 },
      }));
      return uri;
    };
    await publishFrame(0);
    const screen = await renderScreen(<ComputerScreenViewer {...props({ watchStream, agent })} />);
    try {
      expect(readAgentName).toHaveBeenCalled();
      readAgentName.mockClear();
      for (let frame = 1; frame <= frameCount; frame += 1) {
        const uri = await publishFrame(frame);
        expect(screen.findHostByTestId('v-player-frame')?.props.source).toEqual({ uri });
      }
      expect(readAgentName).toHaveBeenCalledTimes(0);
      await act(async () => watchStream.publish(null));
      expect(readAgentName).toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it('uses the pixels at the displayed arrow, including the arrowhead, to retire guidance', async () => {
    const { createVoicePictureMarks } = await import('../../../../../packages/voice-visual/src/computerSharing');
    const { createComputerDesktopGuidanceSource } = await import('../../../../../packages/voice-visual/src/desktopGuidancePresentation');
    const { showDesktopGuidance } = await import('../../../../../packages/voice-visual/src/desktopGuidance');
    const { createComputerGuidancePicture } = await import('./computerPicture');
    const { installVoicePictureCanvas } = await import('@/dev/testkit/harness/voicePictureCanvas');
    await installVoicePictureCanvas();
    const attempt = new AbortController();
    const marks = createVoicePictureMarks(attempt.signal);
    const binding: VoiceVisualComputerBinding = {
      accountScope: { serverId: 'home', accountId: 'requester' },
      source: { machineId: 'machine', provider: 'cua', target: { kind: 'window', displayId: 'main', windowId: 'window', pid: 12 } },
      access: 'see', processingDestination: 'Voice', sourceId: 'source', signal: attempt.signal, marks,
      release: () => attempt.abort(),
    };
    const makePng = async (caret: boolean, scroll: boolean) => {
      const canvas = new OffscreenCanvas(100, 100);
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 100, 100);
      context.fillStyle = '#000000';
      if (caret) context.fillRect(85, 80, 1, 10);
      if (scroll) context.fillRect(43, 36, 1, 1);
      return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    };
    const held = { id: 'held', image: { width: 100, height: 100, scale: 1 },
      uri: `data:image/png;base64,${Buffer.from(await makePng(false, false)).toString('base64')}`,
      geometry: { captureWidth: 100, captureHeight: 100, nativeWidth: 100, nativeHeight: 100, originX: 20, originY: 40,
        scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 100, height: 100 } } };
    marks.present(held);
    marks.update(held, 'voice', [{ id: 'arrow', kind: 'arrow', from: { x: 20, y: 30 }, to: { x: 60, y: 30 }, color: 'blue', size: 's' }]);
    marks.update(held, 'person', [{ id: 'caret', kind: 'step', at: { x: 85, y: 80 }, color: 'red', size: 's' }]);

    const picture = createComputerGuidancePicture();
    const viewer = async (x: number, caret: boolean, scroll: boolean, decodedFrames: number) => {
      const png = await makePng(caret, scroll);
      const frame = withComputerPngNativeGeometry(png, { kind: 'window', bounds: { x, y: 40, width: 100, height: 100 }, scaleFactor: 1 });
      return <ComputerScreenViewer {...props({
        onPictureChange: picture.report, onFrameChange: picture.reportFrame,
        stream: { machineName: 'machine', input: null,
          playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
            lastFrameUrl: `data:image/jpeg;base64,${Buffer.from(frame).toString('base64')}`, decodedFrames, droppedFrames: 0, bufferedBytes: 0 } },
      })} />;
    };
    const screen = await renderScreen(await viewer(20, false, false, 1));
    const Canvas = OffscreenCanvas;
    let compared = 0;
    vi.stubGlobal('OffscreenCanvas', class extends Canvas {
      constructor(width: number, height: number) {
        super(width, height);
        const context = this.getContext('2d')!;
        const read = context.getImageData.bind(context);
        context.getImageData = (...args) => {
          const pixels = read(...args);
          compared += 1;
          return pixels;
        };
      }
    });
    try {
      const source = createComputerDesktopGuidanceSource(binding, { ...picture, primaryDisplayHeight: 900 }, attempt.signal, () => 'point');
      if (!source) throw new Error('Expected native guidance for the live window');
      const invoke = vi.fn(async (_command: string, _args?: unknown) => {});
      const shown = await showDesktopGuidance(invoke, source, { route: '/desktop/voice-guidance', releaseShortcut: 'Escape' });
      if (!shown.ok) throw new Error('Expected the live overlay to open');
      await vi.waitFor(() => expect(compared).toBe(2));
      await screen.update(await viewer(20, true, false, 2));
      await vi.waitFor(() => expect(compared).toBe(3));
      expect(shown.point({ pictureKey: held.id, point: { x: 40, y: 30 } })).toBe(true);
      await screen.update(await viewer(60, true, false, 3));
      await vi.waitFor(() => expect(compared).toBe(4));
      await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('desktop_native_overlay_set_bounds', { bounds: [60, 760, 100, 100] }));
      await shown.setInput('pointer');
      expect(shown.point({ pictureKey: held.id, point: { x: 40, y: 30 } })).toBe(true);
      await screen.update(await viewer(60, true, true, 4));
      await expect(shown.done).resolves.toEqual({ code: 'picture_retired' });
    } finally {
      attempt.abort();
      await screen.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('maps input to the newly displayed frame when a shared window resizes', async () => {
    const send = vi.fn();
    const target = (lastFrameUrl: string) => <ComputerScreenViewer {...props({
      presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'source', streamId: 'stream', send },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl, decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } },
    })} />;
    const screen = await renderScreen(target('data:image/jpeg;base64,AQID'));
    try {
      await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }));
      const imageLoaded = (cssWidth: number, cssHeight: number) => act(async () => {
        const source = { width: cssWidth * PixelRatio.get(), height: cssHeight * PixelRatio.get() };
        screen.findHostByTestId('v-player-frame')!.props.onLoad?.({ nativeEvent: { source } });
      });
      const picture = () => StyleSheet.flatten(screen.findHostByTestId('v-picture')!.props.style);
      await imageLoaded(400, 300);
      expect(picture()).toMatchObject({ left: 0, top: 0, width: 400, height: 300 });
      const click = (x: number, y: number) => act(async () => {
        const input = screen.findHostByTestId('v-input-capture')!;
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
      expect(picture()).toMatchObject({ left: 0, top: 75, width: 400, height: 150 });
      await click(100, 25);
      await click(100, 150);
      await vi.waitFor(() => expect(send.mock.calls.map(([event]) => event).filter(event => event.kind === 'tap')).toEqual([tap]));
    } finally { await screen.unmount(); }
  });

  it.each(['replace', 'remove', 'remove without Annotate', 'reset'] as const)('handles %s across captures while Voice guidance is held', async change => {
    const { AnnotatorCanvas } = await import('@/components/ui/media/annotation/AnnotatorCanvas');
    const { AnnotatorPalette } = await import('@/components/ui/media/annotation/AnnotatorPalette');
    const { registerVoiceVisualFeature } = await import('@/voice/visual/registerVoiceVisualFeature');
    const { useMachineComputerVoiceShare } = await import('./useMachineComputerVoiceShare');
    const attempt = new AbortController();
    const scope = { serverId: 'home', accountId: 'requester' };
    const accountLifetime = { scope, isCurrent: () => !attempt.signal.aborted, onRetire: () => ({ dispose() {} }) };
    const feature = await registerVoiceVisualFeature({ attemptId: 'repeat-guidance', signal: attempt.signal, readAccountScope: () => scope });
    if (!feature.available) throw new Error('Expected the mounted visual attempt');
    const source = { machineId: 'machine', provider: 'cua', target: { kind: 'window', displayId: ':1', windowId: 7, pid: 3 } } as const;
    const binding = await feature.reviewComputerShare({ source, access: 'use', processingDestination: 'Voice' }, {
      sourceId: 'shared-window', signal: attempt.signal, accountLifetime,
    }).share();
    if (!('marks' in binding)) throw new Error('Expected the shared window');
    const execute = createActionExecutor(createActionExecutorBoundaryFixture({
      mediaAnnotation: async request => feature.executeComputerAnnotation(request),
    })).execute;
    const context = { surface: 'voice', voiceActionTransport: 'mounted_client', authority: 'account_automation',
      serverId: scope.serverId, expectedAccountId: scope.accountId, runtimeAccountId: scope.accountId } as const;
    const geometry = { captureWidth: 120, captureHeight: 80, nativeWidth: 120, nativeHeight: 80,
      originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 120, height: 80 } };
    const capture = async (captureId: string, base64: string, shared = binding) => {
      const result = await feature.executeComputerAction('computer.capture', {}, scope, async () => ({ ok: true, result: {
        status: 'captured', sourceId: shared.sourceId, target: shared.source.target, provider: shared.source.provider, captureId, geometry,
        frame: { mimeType: 'image/png', base64 },
      } }));
      if (!result.ok || !result.result || typeof result.result !== 'object' || !('target' in result.result)) {
        throw new Error('Expected the capture target returned to Voice');
      }
      return result.result.target;
    };
    const Viewer = () => {
      const voice = useMachineComputerVoiceShare({ feature, accountLifetime,
        scope: { serverId: scope.serverId, machineId: source.machineId, source: { kind: 'machine-person', personId: scope.accountId } },
        selection: { sourceId: binding.sourceId, selectedTarget: source.target, provider: source.provider, access: 'use',
          consentGranted: true, approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false } },
        execute,
      });
      return <><ComputerScreenViewer {...props({ heldAnnotation: voice.heldAnnotation })} />{voice.controls}</>;
    };
    const screen = await renderScreen(<Viewer />);
    const arrow = (id: string, x: number) => ({ kind: 'mark.add', mark: { id, kind: 'arrow', color: 'blue', size: 'm',
      from: { x: 100, y: 100 }, to: { x, y: 500 } } } as const);
    async function apply(target: unknown, edit: object) {
      let result: Awaited<ReturnType<typeof execute>> | undefined;
      await act(async () => { result = await execute('media.annotation.apply', { scope, target, ...edit }, context); });
      return result;
    }
    async function layOutHeldPicture() {
      const stage = screen.findHostByTestId('computer-held-annotation')?.findAll(
        node => typeof node.type === 'string' && typeof node.props.onLayout === 'function',
      )[0];
      if (!stage) throw new Error('Expected the held picture viewport');
      await act(async () => stage.props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }));
    }
    const canvas = () => screen.root.findByType(AnnotatorCanvas).props;
    try {
      const first = await capture('first', 'AQID');
      const firstDraw = await apply(first, { operations: [arrow('voice-arrow', 500)] });
      expect(firstDraw, JSON.stringify(firstDraw)).toMatchObject({ ok: true, result: { status: 'replaced' } });
      await layOutHeldPicture();
      expect(canvas().guidance?.marks).toMatchObject([{ id: 'voice-arrow', to: { x: 60, y: 40 } }]);

      let second: unknown;
      await act(async () => { second = await capture('second', 'BAUG'); });
      expect(second).not.toEqual(first);
      expect(await apply(second, { operations: [arrow('voice-arrow', 750)] })).toMatchObject({ ok: true, result: { status: 'replaced' } });
      await layOutHeldPicture();
      expect(canvas().annotator.source.uri).toBe('data:image/png;base64,BAUG');
      expect(canvas().guidance?.marks).toMatchObject([{ id: 'voice-arrow', to: { x: 90, y: 40 } }]);
      if (change === 'replace') return;

      // Voice's mark already holds the picture, so the person can draw there without pressing Annotate.
      if (change !== 'remove without Annotate') await screen.pressByTestIdAsync('computer-voice-mark');
      const { annotator } = screen.root.findByType(AnnotatorPalette).props;
      const personMark = { ...arrow('person-arrow', 200).mark, to: { x: 80, y: 50 }, from: { x: 10, y: 10 } };
      await act(async () => annotator.apply([{ kind: 'mark.add', mark: personMark }]));
      // The old address must still be rejected for geometry-dependent operations.
      expect(await apply(first, { operations: [arrow('stale-add', 250)] })).toMatchObject({
        result: { status: 'unavailable', reason: 'annotation.targetUnavailable' },
      });
      const edit = change === 'reset' ? { reset: true } : { operations: [{ kind: 'mark.remove', id: 'voice-arrow' }] };
      const expected = { ok: true, result: { status: change === 'reset' ? 'reverted' : 'replaced' } };
      expect(await apply(first, edit)).toMatchObject(expected);
      expect(canvas().guidance?.marks).toMatchObject([{ id: 'voice-arrow', to: { x: 90, y: 40 } }]);
      expect(annotator.store.getState().document.marks).toEqual([personMark]);

      expect(await apply(second, edit)).toMatchObject(expected);
      expect(canvas().guidance?.marks).toEqual([]);
      expect(annotator.store.getState().document.marks).toEqual([personMark]);

      // Done is what lets the next question see the live window again.
      binding.marks.didSendDrawing(binding.marks.read()!.person);
      expect(binding.marks.shouldReusePicture('automatic')).toBe(true);
      await screen.pressByTestIdAsync('computer-voice-mark');
      expect(binding.marks.shouldReusePicture('automatic')).toBe(false);

      const next = await feature.reviewComputerShare({
        source: { ...source, machineId: 'other-machine' }, access: 'use', processingDestination: 'Voice',
      }, { sourceId: 'other-window', signal: attempt.signal, accountLifetime }).share();
      if (!('marks' in next)) throw new Error('Expected the other shared window');
      const third = await capture('third', 'BwgJ', next);
      expect(await apply(third, { operations: [arrow('voice-arrow', 750)] })).toMatchObject({ ok: true, result: { status: 'replaced' } });
      const held = next.marks.read()!;
      next.marks.update(held.picture, 'person', [personMark]);
      for (const obsolete of [second, { kind: 'capture', captureRef: 'invented' }]) {
        const remove = { operations: [{ kind: 'mark.remove', id: 'voice-arrow' }] };
        for (const edit of [remove, { reset: true }, { operations: [{ kind: 'reset' }] }]) {
          expect(await apply(obsolete, edit)).toMatchObject({ result: { status: 'unavailable', reason: 'annotation.targetUnavailable' } });
          expect(next.marks.read()?.voice.marks).toMatchObject([{ id: 'voice-arrow' }]);
          expect(next.marks.read()?.person.marks).toEqual([personMark]);
        }
      }
    } finally {
      await screen.unmount();
      attempt.abort();
    }
  });

  it('uses the existing annotation palette over a held picture and leaves no live input surface beneath it', async () => {
    const { AnnotatorPalette } = await import('@/components/ui/media/annotation/AnnotatorPalette');
    const send = vi.fn();
    const onDocumentChange = vi.fn();
    const source = { uri: 'data:image/png;base64,AQID', width: 800, height: 600, scale: 1 };
    const document = { v: 1 as const, image: { width: 800, height: 600, scale: 1 }, marks: [] };
    const live = props({ presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const screen = await renderScreen(<ComputerScreenViewer {...live} />);
    try {
      await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
      expect(screen.root.findAllByType(LiveStreamInputLayer)).toHaveLength(1);
      await screen.update(<ComputerScreenViewer {...live} heldAnnotation={{ id: 'held', source, document, onDocumentChange }} />);
      expect(screen.root.findAllByType(LiveStreamInputLayer)).toHaveLength(0);
      const { annotator } = screen.root.findByType(AnnotatorPalette).props;
      await screen.pressByTestIdAsync('annotator-tool-ellipse');
      await act(async () => annotator.apply([{ kind: 'mark.add', mark: { id: 'mark', kind: 'ellipse',
        rect: { x: 4, y: 5, width: 20, height: 11 }, color: 'red', size: 'm' } }]));
      expect(onDocumentChange).toHaveBeenLastCalledWith(expect.objectContaining({ marks: [expect.objectContaining({ id: 'mark' })] }), 'edit');
      expect(send).not.toHaveBeenCalled();
      await screen.update(<ComputerScreenViewer {...live} />);
      expect(screen.root.findAllByType(LiveStreamInputLayer)).toHaveLength(1);
    } finally { await screen.unmount(); }
  });

  it.each([false, true])('keeps one Undo and Redo pair over a held picture (compact %s) and hangs the desktop bar from the picture foot', async compact => {
    const { AnnotatorHistoryButtons, AnnotatorPalette } = await import('@/components/ui/media/annotation/AnnotatorPalette');
    const source = { uri: 'data:image/png;base64,AQID', width: 800, height: 600, scale: 1 };
    const document = { v: 1 as const, image: { width: 800, height: 600, scale: 1 }, marks: [] };
    const live = props({ compact, presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send: vi.fn() },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const screen = await renderScreen(<ComputerScreenViewer {...live}
      heldAnnotation={{ id: 'held', source, document, onDocumentChange: vi.fn() }} />);
    try {
      const held = screen.findHostByTestId('computer-held-annotation');
      const stage = held?.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')[0];
      if (!stage) throw new Error('Expected the held picture viewport');
      await act(async () => stage.props.onLayout({ nativeEvent: { layout: { width: 1000, height: 700 } } }));
      expect(screen.root.findAllByType(AnnotatorHistoryButtons)).toHaveLength(1);
      expect(screen.root.findByType(AnnotatorPalette).props.layout).toBe(compact ? 'phone' : 'bar');
      const bar = screen.findHostByTestId('computer-held-annotation-bar');
      if (compact) {
        expect(bar).toBeNull();
        return;
      }
      if (!bar) throw new Error('Expected the desktop annotation bar');
      await act(async () => bar.props.onLayout({ nativeEvent: { layout: { width: 400, height: 44 } } }));
      // The picture fits above the bar's room and the two stand centred as one group: 24 + 600 + 8 + 44 + 24 = 700.
      expect(StyleSheet.flatten(screen.findHostByTestId('computer-held-annotation-picture')?.props.style)).toMatchObject({ top: 24, height: 600, width: 800, left: 100 });
      expect(StyleSheet.flatten(screen.findHostByTestId('computer-held-annotation-bar')?.props.style)).toMatchObject({ top: 632 });
    } finally { await screen.unmount(); }
  });

  it.each(['computer_element_stale', 'point_outside_capture'] as const)('routes native %s through the Action client to fresh capture', async code => {
    // The remote daemon is the boundary; Action parsing, the client and viewer recovery stay real.
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: async () =>
      ({ ok: false, errorCode: code, error: code }) }));
    const client = createComputerControlClient({ machineId: 'native-failure-machine', sessionId: 'native-failure-session' }, executor.execute);
    const result = await client.observe();
    expect(result).toMatchObject({ ok: false, code });
    if (result.ok) throw new Error('Expected the daemon refusal');
    const onCheckAgain = vi.fn();
    const onChooseWindow = vi.fn();
    const onRefresh = vi.fn();
    const screen = await renderScreen(<ComputerScreenViewer {...props({ failure: result.code, onCheckAgain, onChooseWindow, onRefresh })} />);
    await screen.pressByTestIdAsync('v-recovery-action');
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    expect(onChooseWindow).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it.each([
    // A Machine's page and a Session's floating picture are not phone-sized panes, yet a phone shows them.
    { compact: true, size: undefined }, { compact: true, size: 'pane' }, { compact: true, size: 'phone' },
    { compact: false, size: undefined }, { compact: false, size: 'details' },
  ] as const)('offers a soft keyboard on a phone whichever host shows it (compact=$compact, size=$size)', async ({ compact, size }) => {
    pointer.coarse = true;
    const screen = await renderScreen(<SurfaceStateSizeProvider size={size}>
      <ComputerScreenViewer {...props({ compact, presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
        stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send: vi.fn() },
          playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
            lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } })} />
    </SurfaceStateSizeProvider>);
    await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
    try {
      const keyboard = screen.root.findByType(RemoteViewerControlBar).props.actions.keyboard;
      if (compact) {
        expect(keyboard).toMatchObject({ available: true, showKeyboard: expect.any(Function), hideKeyboard: expect.any(Function) });
        expect(screen.findByTestId('v-input-controls-keyboard')?.props.disabled).toBe(false);
      } else {
        expect(keyboard).toBeUndefined();
        expect(screen.findByTestId('v-input-controls-keyboard')).toBeNull();
      }
    } finally { await screen.unmount(); }
  });

  it('retains the native background refusal through the input failure bus while control stays unconfirmed', async () => {
    const scope = { machineId: 'background-machine', sessionId: 'background-session' };
    const target = { kind: 'window', displayId: ':73', pid: 42, windowId: 123 } as const;
    const sourceId = 'background-source';
    // The daemon is the boundary; the projection, failure bus, recovery and viewer remain real.
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({ runtimeActionExecute: async ({ actionId }) => {
      if (actionId === 'computer.target.get') return { sourceId, selectedTarget: target, access: 'use', consentGranted: true,
        approvalDisplay: { machineDisplayName: 'Studio', requiresTargetSelection: false, target: { kind: 'window', title: 'Editor' } } };
      if (actionId === 'computer.control.status') return { sourceId, target, controller: 'human', controlEpoch: 2, stopping: false, uncertain: true };
      throw new Error(`Unexpected Computer Action: ${actionId}`);
    } }));
    const projection = getComputerSessionProjection(scope, executor.execute);
    const onCheckAgain = vi.fn();
    function ProjectedViewer({ pictureUp = true }: { pictureUp?: boolean }) {
      const snapshot = React.useSyncExternalStore(projection.subscribe, projection.getSnapshot);
      return <ComputerScreenViewer {...props({ onCheckAgain, failure: snapshot.failure,
        presence: projectComputerCopresence({ status: snapshot.status, stopRequested: false }),
        stream: pictureUp ? { machineName: 'Studio', input: { sourceId, streamId: 'background-stream', send: vi.fn() },
          playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
            lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } : null })} />;
    }
    const screen = await renderScreen(<ProjectedViewer />);
    try {
      await act(async () => { await projection.refresh(); });
      await act(async () => { publishComputerStreamInputFailure(scope, sourceId, 'background_unavailable'); });
      expect(projection.getSnapshot()).toMatchObject({ failure: 'background_unavailable',
        status: { controller: 'human', uncertain: true } });
      expect(screen.getTextContent()).toContain('background_unavailable');
      expect(screen.getTextContent()).toContain('computerUse.presentation.inputUnknown');
      expect(screen.findHostByTestId('v-picture')).not.toBeNull();
      expect(screen.findByTestId('v-input')).toBeNull();
      expect(screen.root.findByType(BrowserPresenceCapsule).props.presence.kind).toBe('unconfirmed');
      await screen.pressByTestIdAsync('v-recovery-action');
      expect(onCheckAgain).toHaveBeenCalledTimes(1);
      expect(projection.getSnapshot().status?.uncertain).toBe(true);
      await screen.update(<ProjectedViewer pictureUp={false} />);
      expect(screen.root.findByType(SurfaceStateCard).props.reason).toContain('background_unavailable');
      expect(screen.getTextContent()).toContain('computerUse.presentation.inputUnknown');
      expect(screen.root.findByType(BrowserPresenceCapsule).props.presence.kind).toBe('unconfirmed');
    } finally { await screen.unmount(); }
  });

  it('reveals the typed refusal reason while retaining the last picture and Check again', async () => {
    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    const browser = await installBrowserRuntimeForTests({ url: 'https://computer-viewer.test/' });
    const { installReactDomPortalBoundaryForTests } = await import('@/dev/testkit/mocks/reactDom');
    const portal = installReactDomPortalBoundaryForTests();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      const { ModalProvider } = await import('@/modal');
      const onRefresh = vi.fn();
      const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error',
        errorCode: 'machine_unavailable', httpStatus: 403 } as const;
      const actionFailure = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden', failureCause, requestId: 'screen-request',
        effectAttempted: false, details: { reason: 'machine_offline', privatePath: '/private/test-data' } } as const;
      screen = await renderScreen(<ModalProvider><ComputerScreenViewer {...props({
        failure: actionFailure.errorCode, actionFailure, onRefresh,
        stream: { machineName: 'machine', playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } },
      })} /></ModalProvider>);
      expect(screen.findHostByTestId('v-picture')).not.toBeNull();
      await screen.pressByTestIdAsync('v-recovery-action');
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(screen.getTextContent()).not.toContain('rpc.admission.machine');
      await screen.pressByTestIdAsync('v-recovery-action-1');
      const revealed = screen.getTextContent();
      expect(revealed).toContain('RPC_FORBIDDEN');
      expect(revealed).toContain('rpc.admission.machine');
      expect(revealed).toContain('machine_unavailable');
      expect(revealed).toContain('screen-request');
      expect(revealed).toContain('machine_offline');
      expect(revealed).toContain('false');
      expect(revealed).not.toContain('/private/test-data');
      expect(screen.findHostByTestId('v-picture')).not.toBeNull();
    } finally {
      await screen?.unmount();
      portal.restore();
      browser.restore();
    }
  });

  it.each(['returned', 'thrown'] as const)('reveals a %s recording-list refusal without hiding the picture or deciding Start availability', async delivery => {
    const { useSessionComputerRecording } = await import('./useSessionComputerRecording');
    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    const browser = await installBrowserRuntimeForTests({ url: 'https://computer-recording.test/' });
    const { installReactDomPortalBoundaryForTests } = await import('@/dev/testkit/mocks/reactDom');
    const portal = installReactDomPortalBoundaryForTests();
    const refusal = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'PRIVATE_RECORDING_MESSAGE', requestId: 'recording-list-refusal',
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } } as const;
    const { createUiActionExecutorBoundary } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({ runtimeActionExecute: async () => {
      if (delivery === 'thrown') throw refusal;
      return refusal;
    } }), 'recording-list-person');
    const { ModalProvider } = await import('@/modal');
    function RecorderViewer() {
      const recording = useSessionComputerRecording({ sessionId: 'recording-list-session', machineId: 'recording-list-machine',
        serverId: 'recording-list-server', sourceId: 'recording-list-source', enabled: true,
        execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, surface: 'ui' }) });
      return <ComputerScreenViewer {...props({ recording,
        stream: { machineName: 'machine', playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } },
      })} />;
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      screen = await renderScreen(<ModalProvider><RecorderViewer /></ModalProvider>);
      await act(async () => { await import('@/dev/testkit/hooks/flushHookEffects').then(({ flushHookEffects }) => flushHookEffects()); });
      expect(screen.findHostByTestId('v-picture')).not.toBeNull();
      expect(screen.root.findByType(DropdownMenu).props.items.some((item: { id: string }) => item.id === 'record')).toBe(true);
      expect(screen.findByTestId('v-recording-failure')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain('rpc.admission.machine');
      await screen.pressByTestIdAsync('v-recording-failure-action');
      expect(screen.getTextContent()).toContain('recording-list-refusal');
      expect(screen.getTextContent()).toContain('rpc.admission.machine');
      expect(screen.getTextContent()).not.toContain('PRIVATE_RECORDING_MESSAGE');
      expect(screen.findHostByTestId('v-picture')).not.toBeNull();
    } finally { await screen?.unmount(); portal.restore(); browser.restore(); }
  });

  it('keeps presence outside the input viewport and uses the inline footer layout', async () => {
    pointer.coarse = true;
    const viewerProps = props({ compact: true,
      presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send: vi.fn() },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const screen = await renderScreen(<SurfaceStateSizeProvider size="phone"><ComputerScreenViewer {...viewerProps} /></SurfaceStateSizeProvider>);
    const stage = pictureStage(screen);
    await act(async () => stage.props.onLayout({ nativeEvent: { layout: { width: 320, height: 380 } } }));
    await screen.pressByTestIdAsync('v-input-controls-tabs:touch');

    // The viewport owns picture/input geometry; the existing inline primitive owns the footer's
    // reserved space. Actual browser hit testing remains a loaded-runtime QA check.
    expect(stage.findAllByType(BrowserPresenceCapsule).length).toBe(0);
    // A finger in control: the touch bar rests as the presence capsule, never a band of its own.
    expect(screen.root.findAllByType(BrowserPresenceCapsule).length).toBe(0);
    expect(screen.findByTestId('v-input-controls-surface-hand-back')).not.toBeNull();
    // Touch unfolded Escape's row above the capsule; the keyboard stays in the capsule itself.
    expect(screen.findByTestId('v-input-controls-key-Escape')?.props.disabled).toBe(false);
    expect(screen.findByTestId('v-input-controls-keyboard')?.props.disabled).toBe(false);

    // The floating/Session host owns its own footer, so the embedded body must not add another.
    await screen.update(<SurfaceStateSizeProvider size="phone"><ComputerScreenViewer {...viewerProps} chrome="none" /></SurfaceStateSizeProvider>);
    expect(screen.findByTestId('v-presence-frame')).toBeNull();
    await screen.unmount();
  });
  it('keeps the whole stage for the picture under the floating touch bar, and lets the picture\'s foot be lifted clear of it', async () => {
    const viewerProps = props({ presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send: vi.fn() },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const pictureBottom = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
      const picture = StyleSheet.flatten(screen.findHostByTestId('v-picture')!.props.style) as { top: number; height: number };
      return picture.top + picture.height;
    };
    // A mouse drives the picture directly: no bar, and the picture has the whole stage.
    const mouse = await renderScreen(<ComputerScreenViewer {...viewerProps} />);
    await act(async () => pictureStage(mouse).props.onLayout({ nativeEvent: { layout: { width: 800, height: 400 } } }));
    expect(mouse.findHostByTestId('v-input-controls')).toBeNull();
    const whole = pictureBottom(mouse);
    expect(whole).toBeGreaterThan(300);
    await mouse.unmount();

    pointer.coarse = true;
    const touch = await renderScreen(<ComputerScreenViewer {...viewerProps} />);
    await act(async () => pictureStage(touch).props.onLayout({ nativeEvent: { layout: { width: 800, height: 400 } } }));
    // The bar's box stands on the stage's foot and is 100 tall, floating over the picture: the picture keeps the
    // whole stage (no band cut off its foot), and the gesture owner may lift the foot by what the bar covers.
    await act(async () => touch.findHostByTestId('v-input-controls')!.props.onLayout({
      nativeEvent: { layout: { x: 0, y: 300, width: 800, height: 100 } } }));
    expect(pictureBottom(touch)).toBe(whole);
    expect(touch.findByTestId('v-input')!.props.coveredBottom).toBe(100);
    await touch.unmount();
  });
  it('folds "You have control · Hand back" into the touch bar, so the controlling phone reads one band (DESIGN-ACCEPT-142 4)', async () => {
    pointer.coarse = true;
    const onHandBack = vi.fn();
    const viewerProps = props({ onHandBack, presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send: vi.fn() },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const screen = await renderScreen(<ComputerScreenViewer {...viewerProps} />);
    await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } }));
    expect(screen.findHostByTestId('v-input-controls')).not.toBeNull();
    // No second band: the presence footer steps aside while the bar carries its control.
    expect(screen.findByTestId('v-presence-frame')).toBeNull();
    // The capsule's state and Hand back stand at rest, no drawer to open first.
    expect(screen.findByTestId('v-input-controls-state')).not.toBeNull();
    await screen.pressByTestIdAsync('v-input-controls-surface-hand-back');
    expect(onHandBack).toHaveBeenCalledTimes(1);
    await screen.unmount();

    // A mouse has no bar: the footer keeps its capsule and its Hand back.
    pointer.coarse = false;
    const mouse = await renderScreen(<ComputerScreenViewer {...viewerProps} />);
    await act(async () => pictureStage(mouse).props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
    expect(mouse.findByTestId('v-presence-frame')).not.toBeNull();
    await mouse.unmount();
  });
  it('mounts remote control panels on the live Machine viewer and sends keys and clipboard through its input owner', async () => {
    pointer.coarse = true;
    const send = vi.fn();
    const clipboardShortcut = vi.fn(async (_action: 'copy' | 'cut' | 'paste') => ({ ok: true as const }));
    const viewerProps = props({ presence: { kind: 'human', controlEpoch: 1, interruptedCompletion: null },
      stream: { machineName: 'machine', input: { sourceId: 'computer-source', streamId: 'stream', send, clipboardShortcut },
        playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
          lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } } });
    const screen = await renderScreen(<ComputerScreenViewer {...viewerProps} />);
    await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
    expect(screen.findByTestId('v-input-controls')).not.toBeNull();
    // The person holds the picture, so the bar rests as the presence capsule; Touch unfolds the keys.
    await screen.pressByTestIdAsync('v-input-controls-tabs:touch');
    await screen.pressByTestIdAsync('v-input-controls-tabs:modifiers');
    await screen.pressByTestIdAsync('v-input-controls-modifier-control');
    // A held modifier waits across drawers for the next key: Escape stands in the unfolded keys row.
    await screen.pressByTestIdAsync('v-input-controls-tabs:arrows');
    await screen.pressByTestIdAsync('v-input-controls-key-Escape');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'keyboard_key', key: 'Escape', modifiers: ['control'] }));
    await screen.pressByTestIdAsync('v-input-controls-key-ArrowLeft');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'keyboard_key', key: 'ArrowLeft' }));
    await screen.pressByTestIdAsync('v-input-controls-tabs:clipboard');
    await screen.pressByTestIdAsync('v-input-controls-paste');
    await screen.pressByTestIdAsync('v-input-controls-copy');
    expect(clipboardShortcut.mock.calls.map(call => call[0])).toEqual(['paste', 'copy']);
    expect(screen.findByTestId('v-input-controls-keyboard')).toBeNull();
    await screen.update(<ComputerScreenViewer {...viewerProps} presence={{ kind: 'agent', activity: null, target: null, controlEpoch: 2 }} />);
    // Once the agent has the screen again, the person watches: the bar leaves with their control.
    expect(screen.findHostByTestId('v-input-controls')).toBeFalsy();
    await screen.unmount();
  });
  it('allows hover only while this source is controlled by the person, preserving right-tap takeover', async () => {
    const send = vi.fn();
    const inputProps = props({ stream: { machineName: 'machine',
      input: { sourceId: 'computer-source', streamId: 'stream', send },
      playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
        lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 },
    } });
    const screen = await renderScreen(<ComputerScreenViewer {...inputProps} />);
    await act(async () => pictureStage(screen).props.onLayout({ nativeEvent: { layout: { width: 800, height: 600 } } }));
    const inputLayer = () => screen.root.findByType(LiveStreamInputLayer).props as React.ComponentProps<typeof LiveStreamInputLayer>;
    expect(inputLayer().supports('tap', 'right')).toBe(true);
    expect(inputLayer().supports('move')).toBe(false);
    const geometry = { viewport: { width: 800, height: 600 }, content: { x: 0, y: 0, width: 800, height: 600 },
      orientation: 'portrait' as const };
    await act(async () => inputLayer().onGesture({ eventId: 'right', action: {
      ...geometry, kind: 'tap', button: 'right', point: { x: 0.4, y: 0.43 },
    } }));
    expect(send.mock.calls.map(([control]) => control)).toEqual([
      expect.objectContaining({ kind: 'tap', button: 'right', x: 0.4, y: 0.43 }),
    ]);
    await screen.update(<ComputerScreenViewer {...inputProps} presence={{ kind: 'human', controlEpoch: 1, interruptedCompletion: null }} />);
    expect(inputLayer().supports('move')).toBe(true);
    await screen.update(<ComputerScreenViewer {...inputProps} />);
    expect(inputLayer().supports('move')).toBe(false);
  });
  it('shows connecting while the share selection is unread, then shows a confirmed empty selection', async () => {
    const screen = await renderScreen(<ComputerScreenViewer {...props({ shared: false, selectionPending: true })} />);
    expect(screen.findByTestId('v-not-shared')).toBeNull();
    expect(screen.findByTestId('v-connecting')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.notSharedTitle');
    await screen.update(<ComputerScreenViewer {...props({ shared: false, selectionPending: false, targetTitle: null })} />);
    expect(screen.findByTestId('v-not-shared')).not.toBeNull();
    // The card says nothing is shared; the pane's tab already names the surface, so the bar names only
    // the Machine, once, as its identity chip (no "Computer · On mac-vm-1" line).
    expect(screen.findByTestId('v-title')).toBeNull();
    expect(screen.findByTestId('v-machine')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.onMachine');
  });

  it('names no stand-in agent mid-sentence on a Machine with no Session agent (stop hint, picker card)', async () => {
    const machine = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', agentless: true })} />);
    const card = machine.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(card?.props.reason).toBe('computerUse.presentation.unavailableBodyMachine');
    const { computerTargetPickerChrome } = await import('./showComputerTargetPicker');
    const chrome = computerTargetPickerChrome({ agentName: 'The agent', agentless: true, machineName: 'mac-vm-1' });
    if (chrome.kind !== 'card') throw new Error('Expected card chrome');
    expect(chrome.title).toBe('computerUse.picker.titleMachine');
    expect(chrome.subtitle).toBe('computerUse.picker.descriptionMachine');
    const session = computerTargetPickerChrome({ agentName: 'Claude', machineName: 'mac-vm-1' });
    expect(session.title).toBe('computerUse.picker.title:{"agent":"Claude"}');
  });

  it('asks for a window for agents on the Machine when there is no Session agent to name', async () => {
    const machine = await renderScreen(<ComputerScreenViewer {...props({ shared: false, selectionPending: false, agentless: true })} />);
    expect(machine.getTextContent()).toContain('computerUse.presentation.notSharedBodyMachine');
    expect(machine.getTextContent()).not.toContain('computerUse.presentation.notSharedBody:');
    const session = await renderScreen(<ComputerScreenViewer {...props({ shared: false, selectionPending: false })} />);
    expect(session.getTextContent()).toContain('computerUse.presentation.notSharedBody:{"agent":"Claude"}');
  });

  it('keeps a removed-access refusal visible after the owner retires the selection, with no choose or repair bypass', async () => {
    const screen = await renderScreen(
      <ComputerScreenViewer
        {...props({ shared: false, failure: 'forbidden' })}
      />,
    );
    expect(screen.findByTestId('v-not-shared')).toBeNull();
    expect(screen.findByTestId('v-recovery')).toBeTruthy();
    expect(screen.findByTestId('v-recovery-action')).toBeNull();
  });
  it.each(['driver_unavailable', 'driver_result_invalid', 'driver_version_mismatch', 'driver_protocol_error'] as const)(
    'offers the native installation repair for %s before selection is available',
    async (failure) => {
      const onRepairDriver = vi.fn();
      const screen = await renderScreen(
        <ComputerScreenViewer
          {...props({ shared: false })}
          failure={failure}
          actionFailure={{ ok: false, errorCode: failure, error: failure, details: {
            installHint: { actionId: 'machines.capabilities.install', capabilityId: 'dep.computer-agent-desktop' },
          } }}
          onRepairDriver={onRepairDriver}
        />,
      );
      expect(screen.findByTestId('v-not-shared') === null).toBe(true);
      expect(screen.findByTestId('v-recovery')).toBeTruthy();
      await screen.pressByTestIdAsync('v-recovery-action');
      expect(onRepairDriver).toHaveBeenCalledTimes(1);
    },
  );

  it('says the driver is being installed while the installation runs, not that it is unavailable', async () => {
    const screen = await renderScreen(
      <ComputerScreenViewer
        {...props({ shared: false })}
        failure="driver_unavailable"
        actionFailure={{ ok: false, errorCode: 'driver_unavailable', error: 'driver_unavailable', details: {
          installHint: { actionId: 'machines.capabilities.install', capabilityId: 'dep.computer-agent-desktop' },
        } }}
        onRepairDriver={vi.fn()}
        repairingDriver
      />,
    );
    expect(screen.findByTestId('v-recovery')).toBeTruthy();
    expect(screen.getTextContent()).toContain('computerUse.presentation.driverInstalling');
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.driverMissing');
  });

  it.each(['stale_capture', 'human_input_interruption_uncertain'] as const)(
    'keeps the frame and recaptures without input replay for %s',
    async (failure) => {
      const onCheckAgain = vi.fn();
      const screen = await renderScreen(
        <ComputerScreenViewer
          {...props({
            onCheckAgain,
            presence: {
              kind: 'human',
              controlEpoch: 1,
              interruptedCompletion: null,
            },
            stream: {
              machineName: 'mac-vm-1',
              input: {
                sourceId: 'computer-window-a',
                streamId: 'stream-a',
                send: vi.fn(),
              },
              playerState: {
                phase: 'playing',
                selectedCodec: 'image.mjpeg',
                activeRenderer: 'mjpeg',
                lastFrameUrl: 'data:image/jpeg;base64,AQID',
                decodedFrames: 1,
                droppedFrames: 0,
                bufferedBytes: 0,
              },
            },
          })}
          failure={failure}
        />,
      );
      await act(async () =>
        screen.root
          .findAll((node) => typeof node.props.onLayout === 'function')[0]
          .props.onLayout({
            nativeEvent: { layout: { width: 800, height: 600 } },
          }),
      );
      expect(screen.findByTestId('v-player')).toBeTruthy();
      expect(screen.findByTestId('v-recovery')).toBeTruthy();
      await screen.pressByTestIdAsync('v-recovery-action');
      expect(onCheckAgain).toHaveBeenCalledTimes(1);
      expect(screen.findByTestId('v-input')).toBeNull();
    },
  );

  it('says once that control isn’t allowed and offers no Take control while the machine denies input', async () => {
    const denied = await renderScreen(
      <ComputerScreenViewer {...props({ inputDenied: true })} />,
    );
    const text = denied.getTextContent();
    expect(
      text.split('computerUse.presentation.controlNotAllowed').length - 1,
    ).toBe(1);
    expect(denied.findByTestId('v-presence-take-control')).toBeNull();
    expect(
      resolveComputerPresenceCapsule(props({ inputDenied: true }))
        .onTakeControl,
    ).toBeUndefined();

    const granted = await renderScreen(
      <ComputerScreenViewer {...props({ inputDenied: false })} />,
    );
    expect(granted.getTextContent()).not.toContain(
      'computerUse.presentation.controlNotAllowed',
    );
    expect(granted.findByTestId('v-presence-take-control')).toBeTruthy();
  });

  it('offers no Take control and says the agent only sees when the share is see-only', async () => {
    const seeOnly = resolveComputerPresenceCapsule(props({ access: 'see' }));
    expect(seeOnly.onTakeControl).toBeUndefined();
    expect(seeOnly.agentNote).toContain('computerUse.presentation.seeOnly');
    const rendered = await renderScreen(
      <ComputerScreenViewer {...props({ access: 'see' })} />,
    );
    expect(rendered.findByTestId('v-presence-take-control')).toBeNull();

    const use = resolveComputerPresenceCapsule(props({ access: 'use' }));
    expect(use.onTakeControl).toBeDefined();
    expect(use.agentNote).toBeUndefined();
  });

  it('tells the person who clicked into a window nobody else has that no agent has it, not that one waits', async () => {
    const human = { kind: 'human', controlEpoch: 1, interruptedCompletion: null } as const;
    const own = await renderScreen(<ComputerScreenViewer {...props({ access: 'use', openHereOnly: true, presence: human })} />);
    expect(own.getTextContent()).toContain('computerUse.presentation.openHereDetail');
    expect(own.getTextContent()).not.toContain('browserPresence.pausedUntilHandBack');
    expect(own.findByTestId('v-presence-hand-back')).toBeTruthy();
    const session = await renderScreen(<ComputerScreenViewer {...props({ access: 'use', presence: human })} />);
    expect(session.getTextContent()).toContain('browserPresence.pausedUntilHandBack');
  });

  it('says in its bar what the person allowed, and names what a stop is letting go of (lab computer LV, K)', async () => {
    const screen = await renderScreen(<ComputerScreenViewer {...props({ access: 'use', presence: { kind: 'stopping', controlEpoch: 1 } })} />);
    expect(screen.findByTestId('v-access')).toBeTruthy();
    expect(screen.getTextContent()).toContain('computerUse.presentation.canSeeAndUse');
    expect(screen.getTextContent()).toContain('computerUse.presentation.stoppingDetail');
    await screen.update(<ComputerScreenViewer {...props({ access: 'see' })} />);
    expect(screen.getTextContent()).toContain('computerUse.presentation.canSee');
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.canSeeAndUse');
    // A phone's bar keeps its room for the window and the Machine.
    await screen.update(<ComputerScreenViewer {...props({ access: 'use', compact: true })} />);
    expect(screen.findByTestId('v-access')).toBeNull();
  });

  it('shows the key that takes control only where there is a keyboard', async () => {
    vi.stubGlobal('window', { matchMedia: globalThis.matchMedia, addEventListener: () => {}, removeEventListener: () => {} });
    try {
      const screen = await renderScreen(<ComputerScreenViewer {...props({ access: 'use' })} />);
      expect(screen.findByTestId('v-presence-take-control')).toBeTruthy();
      expect(screen.getTextContent()).toContain('Esc');
      pointer.coarse = true;
      const phone = await renderScreen(<ComputerScreenViewer {...props({ access: 'use', compact: true })} />);
      expect(phone.findByTestId('v-presence-take-control')).toBeTruthy();
      expect(phone.getTextContent()).not.toContain('Esc');
    } finally { vi.unstubAllGlobals(); }
  });

  it('never says the window closed when the stream stopped on a failure: it says it is unavailable and retries', async () => {
    const onRetry = vi.fn();
    const stopped = (reasonCode?: string) =>
      props({
        stream: {
          machineName: 'mac-vm-1',
          onRetry,
          playerState: {
            phase: 'stopped',
            selectedCodec: null,
            activeRenderer: null,
            avccChunks: [],
            decodedFrames: 0,
            droppedFrames: 0,
            bufferedBytes: 0,
            ...(reasonCode ? { diagnostic: { reasonCode } } : {}),
          },
        },
      });
    const failed = await renderScreen(
      <ComputerScreenViewer
        {...stopped('stream_encryption_material_unavailable')}
      />,
    );
    expect(failed.findByTestId('v-ended')).toBeNull();
    expect(failed.findByTestId('v-unavailable')).toBeTruthy();
    await failed.pressByTestIdAsync('v-unavailable-card-action');
    expect(onRetry).toHaveBeenCalledTimes(1);

    expect(failed.findByTestId('v-presence-frame')).toBeTruthy();

    const ended = await renderScreen(<ComputerScreenViewer {...stopped()} />);
    expect(ended.findByTestId('v-ended')).toBeTruthy();
    // Nobody controls a window that is gone (lab computer ST).
    expect(ended.findByTestId('v-presence-frame')).toBeNull();
  });

  it('keeps the last picture dimmed with its time and a way to retry while the stream is paused', async () => {
    const onRetry = vi.fn();
    const paused = await renderScreen(
      <ComputerScreenViewer
        {...props({
          stream: {
            machineName: 'mac-vm-1',
            onRetry,
            playerState: {
              phase: 'error',
              selectedCodec: null,
              activeRenderer: null,
              // A decoded frame is held (the picture owner's own evidence of a renderable frame).
              avccChunks: [new Uint8Array([0])],
              lastFrameUrl: 'blob:last-frame',
              lastFrameAtMs: Date.UTC(2026, 9, 10, 14, 2),
              decodedFrames: 1,
              droppedFrames: 0,
              bufferedBytes: 0,
            },
          },
        })}
      />,
    );
    expect(paused.findByTestId('v-paused-scrim')).toBeTruthy();
    // Only the held picture dims; the empty stage around a small window keeps its own paint.
    const stage = pictureStage(paused);
    await act(async () => stage.props.onLayout({ nativeEvent: { layout: { width: 1600, height: 1200 } } }));
    const picture = StyleSheet.flatten(paused.findByTestId('v-picture')!.props.style);
    expect(StyleSheet.flatten(paused.findByTestId('v-paused-scrim')!.props.style)).toMatchObject({
      left: picture.left, top: picture.top, width: picture.width, height: picture.height,
    });
    expect(paused.getTextContent()).toContain(
      'computerUse.presentation.paused:{"time":',
    );
    await paused.pressByTestIdAsync('v-stalled-action');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('opens the picture again from the line that says why it stopped, although the share itself is fine', async () => {
    const onRetry = vi.fn();
    const onRefresh = vi.fn();
    const stoppedBy = (reasonCode: string) => props({ onRefresh, stream: { machineName: 'mac-vm-1', onRetry,
      playerState: { phase: 'error', selectedCodec: null, activeRenderer: null, avccChunks: [new Uint8Array([0])],
        lastFrameUrl: 'blob:last-frame', lastFrameAtMs: Date.UTC(2026, 9, 10, 14, 2), decodedFrames: 1, droppedFrames: 0,
        bufferedBytes: 0, diagnostic: { reasonCode } } } });
    // Without an install hint the driver line had no way out; the Machine's own check never restarts the picture.
    for (const reasonCode of ['driver_unavailable', 'machine_unreachable']) {
      onRetry.mockClear();
      const screen = await renderScreen(<ComputerScreenViewer {...stoppedBy(reasonCode)} />);
      await screen.pressByTestIdAsync('v-recovery-action');
      expect(onRetry).toHaveBeenCalledTimes(1);
      await screen.unmount();
    }
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('keeps a way back when the Machine also says its driver is down and nothing can be installed', async () => {
    const onRetry = vi.fn();
    const onRefresh = vi.fn();
    const driverDown = { failure: 'driver_unavailable', onRefresh,
      actionFailure: { ok: false, errorCode: 'driver_unavailable', error: 'driver_unavailable' } } as const;
    const stopped = await renderScreen(<ComputerScreenViewer {...props({ ...driverDown, stream: { machineName: 'mac-vm-1', onRetry,
      playerState: { phase: 'error', selectedCodec: null, activeRenderer: null, avccChunks: [new Uint8Array([0])],
        lastFrameUrl: 'blob:last-frame', lastFrameAtMs: Date.UTC(2026, 9, 10, 14, 2), decodedFrames: 1, droppedFrames: 0,
        bufferedBytes: 0, diagnostic: { reasonCode: 'driver_unavailable' } } } })} />);
    // Opening the picture starts the driver, and the Machine is asked again, so its old answer goes too.
    await stopped.pressByTestIdAsync('v-recovery-action');
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await stopped.unmount();
    // Before a window is known there is no picture to open: the Machine is asked again.
    const unshared = await renderScreen(<ComputerScreenViewer {...props({ ...driverDown, shared: false })} />);
    await unshared.pressByTestIdAsync('v-recovery-action');
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('never says a Machine that answers isn\u2019t answering when its screen read fails before anything is shared', async () => {
    // The Machine is reachable (presence says so) but the Computer read failed: the cause is its
    // screen, not the Machine. "isn't answering" stays for a Machine that is actually unreachable.
    const online = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', shared: false, machineOnline: true })} />);
    const card = online.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(card?.props.title).toBe('computerUse.presentation.screenUnavailableTitle:{"machine":"mac-\u2060vm-\u20601"}');
    expect(card?.props.reason).toBe('computerUse.presentation.screenUnavailableBody');
    expect(card?.props.diagnosticCode).toBe('MACHINE_RPC_TIMEOUT');
    expect(card?.props.action?.label).toBe('computerUse.permission.checkAgain');
    // An unreachable Machine still says so.
    const offline = await renderScreen(<ComputerScreenViewer {...props({ failure: 'machine_unreachable', shared: false, machineOnline: false })} />);
    expect(offline.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery')?.props.title)
      .toBe('computerUse.presentation.offlineTitle:{"machine":"mac-\u2060vm-\u20601"}');
  });

  it('tells a failed reopen as the same calm unavailable state as a lost stream, its code only under Details', async () => {
    const failed = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT' })} />);
    const card = failed.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    const lost = await renderScreen(<ComputerScreenViewer {...props()} />);
    const lostCard = lost.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-unavailable-card');
    expect(card).toBeDefined();
    expect(lostCard).toBeDefined();
    expect(card?.props.kind).toBe(lostCard?.props.kind);
    expect(card?.props.iconName).toBe(lostCard?.props.iconName);
    expect(card?.props.title).toBe('computerUse.presentation.unavailableTitle');
    expect(card?.props.reason).toBe('computerUse.presentation.unavailableBody:{"agent":"Claude"}');
    expect(card?.props.diagnosticCode).toBe('MACHINE_RPC_TIMEOUT');
    // A see-only share offers no Take control, so it does not promise a stop here.
    const seeOnly = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', access: 'see' })} />);
    const seeOnlyCard = seeOnly.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(seeOnlyCard).toBeDefined();
    expect(seeOnlyCard?.props.reason).toBeUndefined();
    // Before any window is known to be shared, a call that timed out names the Machine that didn't
    // answer and promises no stop: there is no window to show and no capsule offering Take control.
    const unshared = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', shared: false })} />);
    const unsharedCard = unshared.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(unsharedCard).toBeDefined();
    expect(unsharedCard?.props.title).toBe('computerUse.presentation.offlineTitle:{"machine":"mac-\u2060vm-\u20601"}');
    expect(unsharedCard?.props.reason).toBeUndefined();
    // It reads like the offline Machine card, not a hidden window.
    expect(unsharedCard?.props.iconName).toBeUndefined();
    // Nor does the bar claim that nothing is shared: the read that would say so failed.
    const unread = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', shared: false, targetTitle: null })} />);
    expect(unread.findByTestId('v-title')).toBeNull();
    // A Machine whose name isn't readable yet is never a blank in the sentence.
    const unnamed = await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', shared: false, machineName: null })} />);
    expect(unnamed.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery')?.props.title)
      .toBe('computerUse.presentation.offlineTitle:{"machine":"computerUse.presentation.tabFallback"}');
    expect(unsharedCard?.props.diagnosticCode).toBe('MACHINE_RPC_TIMEOUT');
  });

  it('says a failed Stop sharing failed and offers it again, never a generic unavailable window', async () => {
    const onStopSharing = vi.fn();
    const heldPicture = {
      machineName: 'mac-vm-1',
      playerState: {
        phase: 'error' as const, selectedCodec: null, activeRenderer: null, avccChunks: [new Uint8Array([0])],
        lastFrameUrl: 'blob:last-frame', lastFrameAtMs: Date.UTC(2026, 9, 10, 14, 2), decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0,
      },
    };
    // Over the held picture: one line that names the failed press, with the press again.
    const over = await renderScreen(<ComputerScreenViewer {...props({ stream: heldPicture, failure: 'MACHINE_RPC_TIMEOUT', stopFailed: true, onStopSharing })} />);
    expect(over.getTextContent()).toContain('computerUse.presentation.stopFailed');
    expect(over.getTextContent()).not.toContain('computerUse.presentation.unavailableTitle');
    await over.pressByTestIdAsync('v-recovery-action');
    expect(onStopSharing).toHaveBeenCalledTimes(1);
    // Without a picture: the card says the same, its code under Details.
    const card = (await renderScreen(<ComputerScreenViewer {...props({ failure: 'MACHINE_RPC_TIMEOUT', stopFailed: true, onStopSharing })} />))
      .findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(card?.props.title).toBe('computerUse.presentation.stopFailed');
    expect(card?.props.diagnosticCode).toBe('MACHINE_RPC_TIMEOUT');
    card?.props.action?.onPress();
    expect(onStopSharing).toHaveBeenCalledTimes(2);
    // While the stop is in flight the person sees that it is under way.
    const stopping = await renderScreen(<ComputerScreenViewer {...props({ stream: heldPicture, stopping: true })} />);
    expect(stopping.getTextContent()).toContain('computerUse.presentation.stopping');
    // One line says it: the paused-stream capsule doesn't repeat that the picture is held.
    expect(stopping.getTextContent()).not.toContain('computerUse.presentation.paused');
  });

  it('names an unreachable machine with its one recovery and no fault code to look up', async () => {
    const screen = await renderScreen(
      <ComputerScreenViewer
        {...props({ shared: false, failure: 'machine_unreachable' })}
      />,
    );
    expect(screen.getTextContent()).toContain(
      'computerUse.presentation.offlineTitle:{"machine":"mac-\u2060vm-\u20601"}',
    );
    expect(screen.findByTestId('v-recovery-action')).toBeTruthy();
    expect(screen.getTextContent()).not.toContain('common.details');
  });

  it('says the machine isn’t answering instead of a generic failure, and shows the missing permission in the picture', async () => {
    const offline = await renderScreen(
      <ComputerScreenViewer {...props({ machineOnline: false })} />,
    );
    expect(offline.getTextContent()).toContain(
      'computerUse.presentation.offlineTitle:{"machine":"mac-\u2060vm-\u20601"}',
    );
    expect(offline.getTextContent()).not.toContain(
      'computerUse.presentation.unavailableTitle',
    );

    // Nothing to choose on a machine that cannot answer: no "No window is shared" before the failure arrives.
    const unshared = await renderScreen(
      <ComputerScreenViewer
        {...props({ shared: false, machineOnline: false })}
      />,
    );
    expect(unshared.getTextContent()).toContain(
      'computerUse.presentation.offlineTitle:{"machine":"mac-\u2060vm-\u20601"}',
    );
    expect(unshared.findByTestId('v-not-shared')).toBeNull();
    expect(unshared.getTextContent()).toContain(
      'computerUse.permission.checkAgain',
    );

    const onOpenSettings = vi.fn();
    const denied = await renderScreen(
      <ComputerScreenViewer
        {...props({
          shared: false,
          grants: { capture: 'denied', input: 'granted' },
          onOpenSettings,
        })}
      />,
    );
    expect(denied.getTextContent()).toContain(
      'computerUse.permission.title:{"machine":"mac-\u2060vm-\u20601"}',
    );
    // Nobody acts on a screen that cannot be seen: no presence capsule beside the card.
    expect(denied.findByTestId('v-presence')).toBeNull();
    await denied.pressByTestIdAsync('v-permission-card-open-settings');
    expect(onOpenSettings).toHaveBeenCalledWith('capture');
  });

  it('uses the canonical reachability explanation in the offline card', async () => {
    const screen = await renderScreen(<ComputerScreenViewer {...props({
      machineOnline: false,
      offlineReason: 'NODE4-5-40-40 is out of reach',
    })} />);
    expect(screen.getTextContent()).toContain('NODE4-5-40-40 is out of reach');
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.offlineBody');
    await screen.update(<ComputerScreenViewer {...props({
      machineOnline: false, failure: 'machine_unreachable',
      offlineReason: 'NODE4-5-40-40 is out of reach',
    })} />);
    expect(screen.getTextContent()).toContain('NODE4-5-40-40 is out of reach');
    expect(screen.getTextContent()).not.toContain('computerUse.presentation.offlineBody');
  });

  it('keeps the known Machine cause when a shared stream refresh fails with a generic timeout', async () => {
    const screen = await renderScreen(<ComputerScreenViewer {...props({
      machineOnline: false, failure: 'MACHINE_RPC_TIMEOUT',
      offlineReason: 'Studio is out of reach',
    })} />);
    const card = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'v-recovery');
    expect(card?.props.title).toBe('Studio is out of reach');
    expect(card?.props.reason).toBeUndefined();
  });

  // The menu's popover portal is a platform boundary; its items and selection are this viewer's own.
  const viewMenu = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
    screen.tree.root.findByType(DropdownMenu).props;

  it('offers Record in the view menu, and while recording shows the capsule and Discard instead', async () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    const onDiscard = vi.fn();
    const idle = await renderScreen(
      <ComputerScreenViewer {...props({ shared: true, recording: { recording: null, onStart, onStop, onDiscard } })} />,
    );
    expect(viewMenu(idle).items.map((item) => item.id)).toContain('record');
    await act(async () => { viewMenu(idle).onSelect('record'); });
    expect(onStart).toHaveBeenCalledTimes(1);

    const running = { recordingId: 'recording-1', status: 'recording', startedAtMs: Date.now(), durationMs: 0 } as never;
    const active = await renderScreen(
      <ComputerScreenViewer {...props({ shared: true, recording: { recording: running, onStart, onStop, onDiscard } })} />,
    );
    await active.pressByTestIdAsync('v-recording-stop');
    expect(onStop).toHaveBeenCalledWith(running);
    expect(viewMenu(active).items.map((item) => item.id)).not.toContain('record');
    await act(async () => { viewMenu(active).onSelect('discard-recording'); });
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('leaves identity to the floating frame when the picture is the viewer', async () => {
    const framed = await renderScreen(
      <ComputerScreenViewer {...props({ chrome: 'none' })} />,
    );
    expect(framed.findByTestId('v-title')).toBeNull();
    expect(framed.findByTestId('v-more')).toBeNull();
    const pane = await renderScreen(<ComputerScreenViewer {...props()} />);
    expect(pane.findByTestId('v-title')).toBeTruthy();
  });

  it('says over the picture, while a stop is unconfirmed, that nobody can use the window from Happier and what helps', async () => {
    const stream = {
      machineName: 'mac-vm-1',
      playerState: {
        phase: 'playing' as const, selectedCodec: null, activeRenderer: null, lastFrameUrl: 'blob:frame', avccChunks: [],
        lastFrameAtMs: Date.now(), decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0,
      },
    };
    const held = await renderScreen(
      <ComputerScreenViewer {...props({ appName: 'Simulator', stream, presence: { kind: 'unconfirmed', controlEpoch: 2 } })} />,
    );
    const line = held.findByTestId('v-unconfirmed');
    expect(line).not.toBeNull();
    expect(held.getTextContent()).toContain('computerUse.presentation.unconfirmedWarning:{"agent":"Claude","target":"Simulator","machine":"mac-\u2060vm-\u20601"}');
    expect(held.getTextContent()).toContain('computerUse.presentation.unconfirmedStuckHint');
    const watched = await renderScreen(<ComputerScreenViewer {...props({ appName: 'Simulator', stream })} />);
    expect(watched.findByTestId('v-unconfirmed')).toBeNull();
  });

  it('never draws a small shared window past its own pixels: it stays its native size, centred on the stage', async () => {
    const live = await renderScreen(
      <ComputerScreenViewer
        {...props({
          stream: {
            machineName: 'mac-vm-1',
            playerState: {
              phase: 'playing',
              selectedCodec: 'image.mjpeg',
              activeRenderer: 'mjpeg',
              lastFrameUrl: 'blob:frame',
              avccChunks: [],
              lastFrameAtMs: Date.now(),
              decodedFrames: 1,
              droppedFrames: 0,
              bufferedBytes: 0,
            },
          },
        })}
      />,
    );
    const stage = pictureStage(live);
    // The mocked frame is 800x600 device pixels; the stage is twice that. One device pixel per image pixel.
    const native = {
      width: 800 / PixelRatio.get(),
      height: 600 / PixelRatio.get(),
    };
    await act(async () =>
      stage.props.onLayout({
        nativeEvent: { layout: { width: 1600, height: 1200 } },
      }),
    );
    expect(
      StyleSheet.flatten(live.findByTestId('v-picture')!.props.style),
    ).toMatchObject({
      left: (1600 - native.width) / 2,
      top: (1200 - native.height) / 2,
      ...native,
    });
    // A stage smaller than the picture still fits it down, as before.
    await act(async () =>
      stage.props.onLayout({
        nativeEvent: { layout: { width: 200, height: 1200 } },
      }),
    );
    expect(
      StyleSheet.flatten(live.findByTestId('v-picture')!.props.style),
    ).toMatchObject({ left: 0, width: 200, height: 150 });
  });

  it('keeps its presence capsule above the phone cockpit tab bar, and leaves the floating frame to itself', async () => {
    const reservedBy = async (chrome: 'bar' | 'none') => {
      const screen = await renderScreen(
        <SessionCockpitBottomChromeHeightContext.Provider value={84}>
          <ComputerScreenViewer {...props({ chrome })} />
        </SessionCockpitBottomChromeHeightContext.Provider>,
      );
      return (
        StyleSheet.flatten(screen.findByTestId('v')!.props.style)
          ?.paddingBottom ?? 0
      );
    };
    expect(await reservedBy('bar')).toBe(84);
    expect(await reservedBy('none')).toBe(0);
  });

  it('ends above the Voice bar that floats over the phone tab bar', async () => {
    const screen = await renderScreen(
      <PhoneFloatingChromeFixture bar={56} voice={70}><ComputerScreenViewer {...props({ chrome: 'bar' })} /></PhoneFloatingChromeFixture>,
    );
    expect(StyleSheet.flatten(screen.findHostByTestId('v')!.props.style).paddingBottom).toBe(126);
  });
});


it('publishes only the visible stream retry and existing diagnostic disclosure, retiring stale addresses', async () => {
  const { serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
  const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
  const { executeCurrentUiContextAction } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
  const home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://computer-retry.test', accountId: 'owner', currentAccount: true }],
    route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
  let retries = 0;
  function Viewer({ held = false, diagnostic = false }) {
    reader = useOptionalCurrentUiContextReader();
    const [retrying, setRetrying] = React.useState(false);
    return <ComputerScreenViewer {...props({ stream: {
      machineName: 'mac-vm-1', onRetry: () => { retries++; setRetrying(true); },
      playerState: { phase: retrying ? 'reconnecting' : 'error', selectedCodec: null, activeRenderer: null,
        avccChunks: held ? [new Uint8Array([0])] : [], decodedFrames: held ? 1 : 0, droppedFrames: 0, bufferedBytes: 0,
        ...(held ? { lastFrameUrl: 'blob:last-frame', lastFrameAtMs: 1 } : {}),
        ...(diagnostic ? { diagnostic: { reasonCode: 'stream_encryption_material_unavailable', effectAttempted: false,
          failureCause: { phase: 'computer.source.view', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null } } } : {}) },
    } })} />;
  }
  const screen = await renderMountedCurrentUiContext(<Viewer diagnostic />);
  const commands = () => reader!.readCurrentUiContext()!.commands;
  const invoke = (id: string) => executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke', input: { commandId: id }, context: { surface: 'agent' } });
  try {
    // Existing diagnostic disclosure is the control for this exact mounted fixture.
    const control = commands().find(row => row.title.endsWith(': approvals.technicalDetails'));
    expect(control).toBeDefined();
    await act(async () => { expect(await invoke(control!.id)).toMatchObject({ ok: true }); });
    expect(screen.findByTestId('v-unavailable-card-details-code')).toBeTruthy();
    await screen.update(<Viewer key="retry" />);
    expect(commands().map(row => row.title)).toEqual(['common.retry']);
    const retry = commands()[0]!;
    await act(async () => { expect(await invoke(retry.id)).toMatchObject({ ok: true }); });
    expect(retries).toBe(1);
    expect(screen.findByTestId('v-connecting')).toBeTruthy();
    expect(commands()).toEqual([]);
    await act(async () => { expect(await invoke(retry.id)).toMatchObject({ ok: false }); });
    await screen.update(<Viewer key="held" held />);
    expect(commands().map(row => row.title)).toEqual(['common.retry']);
    await screen.pressByTestIdAsync('v-stalled-action');
    expect(retries).toBe(2);
    expect(commands()).toEqual([]);
    await screen.update(<Viewer key="diagnostic" diagnostic />);
    const titles = commands().map(row => row.title);
    expect(titles.sort()).toEqual(['common.retry', 'computerUse.presentation.unavailableTitle: approvals.technicalDetails'].sort());
    const details = commands().find(row => row.title.endsWith(': approvals.technicalDetails'))!;
    await act(async () => { expect(await invoke(details.id)).toMatchObject({ ok: true }); });
    expect(screen.getTextContent()).toContain('stream_encryption_material_unavailable');
    expect(screen.getTextContent()).toContain('computer.source.view');
    expect(screen.getTextContent()).toContain('ECONNREFUSED');
    expect(screen.getTextContent()).toContain('approvals.failureTechnicalLabels.effectAttempted: false');
    await screen.pressByTestIdAsync('v-unavailable-card-details-toggle');
    expect(screen.getTextContent()).not.toContain('stream_encryption_material_unavailable');
    await screen.update(<Viewer key="gone" held />);
    await act(async () => { expect(await invoke(details.id)).toMatchObject({ ok: false }); });
  } finally { await screen.unmount(); await home.dispose(); }
});


it('opens the retained-picture failure Details through its visible mounted control', async () => {
  const { serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
  const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
  const { executeCurrentUiContextAction } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
  const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
  const { installReactDomPortalBoundaryForTests } = await import('@/dev/testkit/mocks/reactDom');
  const browser = await installBrowserRuntimeForTests({ url: 'https://computer-details.test/' });
  const portal = installReactDomPortalBoundaryForTests();
  const home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://computer-details-home.test', accountId: 'owner', currentAccount: true }],
    route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const { Modal } = await import('@/modal');
  let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
  function Reader() { reader = useOptionalCurrentUiContextReader(); return null; }
  const failure = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden', requestId: 'details-reference',
    effectAttempted: false, details: { reason: 'machine_offline' } } as const;
  const viewer = <ComputerScreenViewer {...props({ failure: failure.errorCode, actionFailure: failure,
    stream: { machineName: 'machine', playerState: { phase: 'playing', selectedCodec: 'image.mjpeg', activeRenderer: 'mjpeg',
      lastFrameUrl: 'data:image/jpeg;base64,AQID', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0 } },
  })} />;
  const screen = await renderMountedCurrentUiContext(<><Reader />{viewer}</>, { withModalProvider: true });
  try {
    const inventory = () => reader!.readCurrentUiContext()!.commands;
    expect(inventory().map(row => row.title)).toEqual(['common.details']);
    await screen.pressByTestIdAsync('v-recovery-action-1');
    expect(screen.getTextContent()).toContain('details-reference');
    await act(async () => { Modal.hideAll(); });
    expect(screen.getTextContent()).not.toContain('details-reference');
    const details = inventory()[0]!;
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: details.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    expect(screen.getTextContent()).toContain('details-reference');
    await act(async () => { Modal.hideAll(); });
    await screen.update(<Reader />);
    expect(inventory()).toEqual([]);
    expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: details.id }, context: { surface: 'agent' } })).toMatchObject({ ok: false });
  } finally { await act(async () => { Modal.hideAll(); }); await screen.unmount(); await home.dispose(); portal.restore(); browser.restore(); }
});
