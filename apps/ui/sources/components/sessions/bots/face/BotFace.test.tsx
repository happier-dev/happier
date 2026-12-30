import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createNativeScrollEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { BotFace } from './BotFace';
import { BOT_FACE_MOMENT_MS } from './useBotFaceMoment';
import type { BotFaceIdentity } from './botFaceIdentity';
import { readReanimatedFrameCallbacks, resetReanimatedFrameCallbacks } from '@/dev/testkit/mocks/reanimated';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { standardCleanup } from '@/dev/testkit';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@shopify/react-native-skia', async () =>
  (
    await import('@/dev/testkit/mocks/reactNativeSkia')
  ).createReactNativeSkiaMock(),
);
const timingCompletions = vi.hoisted(() => [] as Array<(finished?: boolean) => void>);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const boundary = createReanimatedModuleMock();
  return {
    ...boundary,
    withTiming: <T,>(
      value: T,
      config?: Parameters<typeof boundary.withTiming>[1],
      complete?: Parameters<typeof boundary.withTiming>[2],
    ) => {
      if (complete) timingCompletions.push(complete);
      return boundary.withTiming(value, config);
    },
  };
});
// Select the web paint adapter and observe the Canvas2D surface below.
vi.mock('./BotFaceRasterView', async () => import('./BotFaceRasterView.web'));
vi.mock('./BotFaceLoopPlayer', async () => import('./BotFaceLoopPlayer.web'));

// Collect the real store graph before the platform-clock test window starts.
const { storage } = await import('@/sync/domains/state/storageStore');
const { SessionBotFace } = await import('./SessionBotFace');
const { useSetting } = await import('@/sync/store/settingsReadHooks');

// The browser frame clock is a platform boundary: a manual queue counts every frame callback the face asks for.
const clock = {
  now: 0,
  queue: new Map<number, FrameRequestCallback>(),
  next: 1,
  requested: 0,
};
function advance(ms: number) {
  const end = clock.now + ms;
  while (clock.now < end) {
    clock.now = Math.min(end, clock.now + 16);
    const due = [...clock.queue.values()];
    clock.queue.clear();
    for (const callback of due) callback(clock.now);
  }
}
const paints: number[] = [];
const canvas = {
  getContext: () => ({
    putImageData: () => {
      paints.push(clock.now);
    },
  }),
};
const identity: BotFaceIdentity = {
  body: 'octopus',
  colour: 'orchid',
  seed: 5,
};

beforeEach(() => {
  timingCompletions.length = 0;
  resetReanimatedFrameCallbacks();
  clock.now = 0;
  clock.queue.clear();
  clock.requested = 0;
  paints.length = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    clock.requested++;
    const id = clock.next++;
    clock.queue.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    clock.queue.delete(id);
  });
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
});

function driveMotionFrames(start: number, count: number) {
  let ran = 0;
  act(() => {
  for (let n = 0; n < count; n++) {
    for (const record of readReanimatedFrameCallbacks()) {
      if (!record.handle.isActive || record.handle.callbackId === -1) continue;
      record.run({ timestamp: start + n * 16, timeSincePreviousFrame: 16, timeSinceFirstFrame: n * 16 });
      ran++;
    }
  }
  });
  return ran;
}

it.each([undefined, 'Session face'])('exposes an image role only for a named face (%s)', async accessibilityLabel => {
  const screen = await renderScreen(<BotFace identity={identity} style="pixel" size={24} mood="quiet" testID="semantic-face" accessibilityLabel={accessibilityLabel} />);
  expect(screen.findByTestId('semantic-face')?.props.accessibilityRole).toBe(accessibilityLabel ? 'image' : undefined);
  expect(screen.findByTestId('semantic-face')?.props.accessibilityLabel).toBe(accessibilityLabel);
});

it('releases discarded artwork on replacement and unmount while a live face reuses its drawings', async () => {
  const { generateBotFaceShape } = await import('@happier-dev/protocol/sessions/identity/sessionBotFaceV1');
  const { BotFaceRasterView } = await import('./BotFaceRasterView');
  const faces = Array.from({ length: 12 }, (_, seed) => ({ ...identity, shape: generateBotFaceShape(seed + 630) }));
  const render = (at: BotFaceIdentity, mood: 'quiet' | 'working' = 'quiet') => <BotFace identity={at} style="dither" size={24} mood={mood} />;
  const live = await renderScreen(render(identity));
  const liveImage = live.findByType(BotFaceRasterView).props.image;
  const mirror = await renderScreen(render(identity));
  expect(mirror.findByType(BotFaceRasterView).props.image).toBe(liveImage);
  await mirror.unmount();
  const picker = await renderScreen(render(faces[0]!));
  const discarded: unknown[] = [];
  for (const at of faces) {
    await picker.update(render(at));
    discarded.push(picker.findByType(BotFaceRasterView).props.image);
  }
  await picker.unmount();
  for (const [index, at] of faces.entries()) {
    const reopened = await renderScreen(render(at));
    expect(reopened.findByType(BotFaceRasterView).props.image).not.toBe(discarded[index]);
    await reopened.unmount();
  }
  await live.update(render(identity, 'working'));
  await live.update(render(identity));
  expect(live.findByType(BotFaceRasterView).props.image).toBe(liveImage);
  await live.unmount();
  const fresh = await renderScreen(render(identity));
  expect(fresh.findByType(BotFaceRasterView).props.image).not.toBe(liveImage);
  await fresh.unmount();
});

it('plays a working Lively face as a compositor loop: no React commit per mutter step or nod once it has bowed', async () => {
  vi.useFakeTimers();
  for (const style of ['dither', 'pixel', 'dots'] as const) {
    let commits = 0;
    const loops: { keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
    // The Web Animations API is the platform boundary that plays the loop.
    const host = { animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      loops.push({ keyframes, options });
      return { cancel: () => {}, currentTime: 0 };
    } };
    const screen = await renderScreen(
      <React.Profiler id="face" onRender={() => { commits++; }}>
        <BotFace identity={identity} style={style} size={24} mood="working" motion motionMode="lively" />
      </React.Profiler>,
      { createNodeMock: node => (node.type === 'canvas' ? canvas : host) },
    );
    // The live drawing hands off when it meets the phase-aligned loop; its clock then has no pending work.
    await act(async () => { await vi.runAllTimersAsync(); });
    const settled = commits;
    for (let t = 0; t < 10_000; t += 50) await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    console.info('BOTFACE_WORKING_COMMITS_PER_10S', style, commits - settled);
    expect(commits - settled, style).toBe(0);
    expect(driveMotionFrames(0, 120), style).toBe(0);
    expect(vi.getTimerCount(), style).toBe(0);
    // One stepped layer per distinct drawing, at least the mutter's four steps, each repeating forever.
    expect(loops.length, style).toBeGreaterThanOrEqual(4);
    expect(loops.every(loop => loop.options.iterations === Infinity), style).toBe(true);
    await act(async () => { screen.unmount(); });
  }
});

it('plays every settled Lively face\'s looks and nods as a compositor loop: no React commit per turn step while idle', async () => {
  vi.useFakeTimers();
  for (const mood of ['quiet', 'done', 'failed', 'needsYou'] as const) {
    for (const style of ['dither', 'pixel', 'dots'] as const) {
      let commits = 0;
      const loops: KeyframeAnimationOptions[] = [];
      // The Web Animations API is the platform boundary that plays the loop.
      const host = { animate: (_keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
        loops.push(options);
        return { cancel: () => {}, currentTime: 0 };
      } };
      const screen = await renderScreen(
        <React.Profiler id="face" onRender={() => { commits++; }}>
          <BotFace identity={identity} style={style} size={24} mood={mood} motion motionMode="lively" />
        </React.Profiler>,
        { createNodeMock: node => (node.type === 'canvas' ? canvas : host) },
      );
      // A face that bowed into its mood live hands off once its drawing meets the loop's (a one-time commit).
      for (let t = 0; t < 30_000; t += 250) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      const settled = commits;
      for (let t = 0; t < 10_000; t += 50) await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      console.info('BOTFACE_IDLE_COMMITS_PER_10S', mood, style, commits - settled);
      // A quiet face's R7 idle gestures (every 14–40 s) are finite moments of their own and may start in this window.
      if (mood !== 'quiet') expect(commits - settled, `${mood} ${style}`).toBe(0);
      else expect(commits - settled, `${mood} ${style}`).toBeLessThanOrEqual(2);
      expect(loops.length, `${mood} ${style}`).toBeGreaterThan(0);
      expect(loops.every(loop => loop.iterations === Infinity), `${mood} ${style}`).toBe(true);
      await act(async () => { screen.unmount(); });
    }
  }
});

it('rests on a still "…" in Reactions only and Still: no timer and no repaint', async () => {
  vi.useFakeTimers();
  for (const mode of ['reactions', 'still'] as const) {
    paints.length = 0;
    const screen = await mount(<BotFace identity={identity} style="dither" size={24} mood="working" motion motionMode={mode} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(vi.getTimerCount(), mode).toBe(0);
    expect(paints, mode).toHaveLength(1);
    await act(async () => { screen.unmount(); });
  }
});

it('marks a working Bot with its face alone: no ring, and the needs-you dot stays', async () => {
  const { BotFaceMarker } = await import('../BotFaceMarker');
  const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');
  const { AppRailBadge } = await import('@/components/navigation/shell/appRail/AppRailBadge');
  const facts = { seed: 'marker', face: null };
  for (const motion of [false, true]) {
    const working = await mount(<BotFaceMarker facts={facts} size={24} activity="working" motion={motion} />);
    expect(working.findAllByType(ActivitySpinner)).toHaveLength(0);
    expect(working.findAllByType(AppRailBadge)).toHaveLength(0);
    await working.update(<BotFaceMarker facts={facts} size={24} activity="needsYou" motion={motion} />);
    expect(working.findAllByType(AppRailBadge)).toHaveLength(1);
    await act(async () => { working.unmount(); });
  }
});

it('draws a Dither or Solid reaction as redrawn poses, then paints nothing more at rest (R8: no moved picture)', async () => {
  for (const style of ['dither', 'solid'] as const) {
    paints.length = 0;
    let parents = 0;
    function Parent(props: Readonly<{ mood: 'quiet' | 'working' }>) {
      parents++;
      return <BotFace identity={identity} style={style} size={24} mood={props.mood} motion motionMode="reactions" />;
    }
    const screen = await mount(<Parent mood="quiet" />);
    await screen.update(<Parent mood="working" />);
    const before = paints.length;
    // One act per frame: the platform delivers each frame on its own task.
    for (let n = 0; n < 60; n++) driveMotionFrames(n * 16, 1);
    const during = paints.length - before;
    expect(during, style).toBeGreaterThan(3);
    expect(during, style).toBeLessThan(60);
    const settled = paints.length;
    expect(driveMotionFrames(2000, 60)).toBe(0);
    expect(paints.length).toBe(settled);
    expect(parents).toBe(2);
    await act(async () => { screen.unmount(); });
  }
});

it('draws a repeated Dither or Solid moment once: later plays reuse its pose drawings, and one play draws only visible steps', async () => {
  // The canvas is the paint boundary: each painted buffer is one drawing; a reused drawing paints the same buffer.
  const buffers: unknown[] = [];
  const counting = { getContext: () => ({ putImageData: (image: { data: unknown }) => { paints.push(clock.now); buffers.push(image.data); } }) };
  for (const style of ['dither', 'solid'] as const) {
    buffers.length = 0;
    const screen = await renderScreen(<BotFace identity={identity} style={style} size={24} mood="quiet" motion motionMode="reactions" />,
      { createNodeMock: node => (node.type === 'canvas' ? counting : null) });
    const perPlay: number[] = [];
    for (let play = 0; play < 4; play++) {
      const seen = new Set(buffers);
      pointer(screen, 'onPointerLeave', 'mouse');
      pointer(screen, 'onPointerEnter', 'mouse');
      for (let n = 0; n < 80; n++) driveMotionFrames(play * 4000 + n * 16, 1);
      perPlay.push(new Set(buffers.filter(b => !seen.has(b))).size);
    }
    console.info('R10A_DRAWS_PER_PERK', style, JSON.stringify(perPlay));
    expect(perPlay[0], style).toBeGreaterThan(2);
    // A drawing per visible step, not per frame: the play ran 80 frames.
    expect(perPlay[0], style).toBeLessThan(40);
    expect(perPlay.slice(1), style).toEqual([0, 0, 0]);
    await act(async () => { screen.unmount(); });
  }
});

it.each(['dither', 'solid', 'pixel'] as const)('keeps the %s face on its own canvas through moments: a moment changes the drawing, not the canvas', async (style) => {
  // Each host canvas the renderer creates is one mount (on native, one Skia surface).
  const created: object[] = [];
  // The pointer perk alone (no brain, so no resting loop takes the slot): the moment's own drawing path.
  const screen = await renderScreen(<BotFace identity={identity} style={style} size={24} mood="quiet" motion="interaction" motionMode="reactions" />,
    { createNodeMock: node => { if (node.type !== 'canvas') return null; const host = { ...canvas }; created.push(host); return host; } });
  try {
    expect(created).toHaveLength(1);
    const plays = 3;
    for (let play = 0; play < plays; play++) {
      pointer(screen, 'onPointerLeave', 'mouse');
      pointer(screen, 'onPointerEnter', 'mouse');
      for (let n = 0; n < 80; n++) driveMotionFrames(play * 4000 + n * 16, 1);
      // The face keeps its own canvas; the one canvas a moment adds is the outgoing mouth's, for its fade.
      expect(created.length, style).toBe(2 + play);
    }
    console.info('BOTFACE_CANVAS_MOUNTS', style, JSON.stringify({ initial: 1, afterThreeMoments: created.length }));
  } finally {
    await act(async () => { screen.unmount(); });
  }
});

it('reacts once per activity change and never replays a reaction missed while hidden', async () => {
  const face = (mood: 'quiet' | 'working' | 'needsYou', visible = true) =>
    <BotFace identity={identity} style="pixel" size={24} mood={mood} visible={visible} motion motionMode="reactions" />;
  const screen = await mount(face('quiet'));
  expect(driveMotionFrames(0, 120)).toBe(0);
  await screen.update(face('working'));
  expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
  expect(driveMotionFrames(2000, 120)).toBe(0);
  await screen.update(face('working'));
  expect(driveMotionFrames(4000, 120)).toBe(0);
  await screen.update(face('needsYou', false));
  await screen.update(face('needsYou'));
  expect(driveMotionFrames(6000, 120)).toBe(0);
});

it('holds still under a surface its presentation owner hides, and moves again when it is presented', async () => {
  vi.useFakeTimers();
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const face = (presented: boolean) => (
    <PluginSurfaceFocusEligibilityProvider active={presented}>
      <BotFace identity={identity} style="solid" size={24} mood="quiet" motion motionMode="lively" />
    </PluginSurfaceFocusEligibilityProvider>
  );
  const screen = await mount(face(false));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  // The face's own `visible` defaults to true; only the presentation owner says it is hidden.
  expect(vi.getTimerCount()).toBe(0);
  await screen.update(face(true));
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(vi.getTimerCount()).toBe(1);
  await screen.update(face(false));
  expect(vi.getTimerCount()).toBe(0);
});

it('stops the attention clock when hidden, Still or Reduce motion wins', async () => {
  vi.useFakeTimers();
  const face = (mode: 'lively' | 'still', visible = true) =>
    <BotFace identity={identity} style="solid" size={24} mood="quiet" visible={visible} motion motionMode={mode} />;
  const screen = await mount(face('lively'));
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(vi.getTimerCount()).toBe(1);
  await screen.update(face('lively', false));
  expect(vi.getTimerCount()).toBe(0);
  await screen.update(face('still'));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => { setReducedMotionPreferenceOverride(true); });
  await screen.update(face('lively'));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(vi.getTimerCount()).toBe(0);
  expect(driveMotionFrames(3000, 10)).toBe(0);
});

it('uses the scroll host viewport to stop offscreen rail faces and resume a visible working face', async () => {
  vi.useFakeTimers();
  const content = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 2000 }) };
  const tracker = createNearViewportTracker({ quantum: 1, initialViewportHeight: 100, overscan: false, readContentNode: () => content });
  const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracker}>
    <BotFace identity={identity} style="solid" size={24} mood="working" motion motionMode="lively" />
  </PluginUiScrollActivityProvider>, {
    // The DOM measurement and raster canvas are real system boundaries.
    createNodeMock: node => node.type === 'canvas' ? canvas : {
      getBoundingClientRect: () => ({ left: 0, top: 1000, width: 24, height: 24 }),
      animate: () => { loops++; return { cancel: () => { loops--; }, currentTime: 0 }; },
    },
  });
  let loops = 0;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(vi.getTimerCount()).toBe(0);
  expect(loops).toBe(0);
  await act(async () => { tracker.onScroll(createNativeScrollEvent({
    contentOffset: { x: 0, y: 990 }, layoutMeasurement: { width: 100, height: 100 }, contentSize: { width: 100, height: 2000 },
    contentInset: { top: 0, bottom: 0, left: 0, right: 0 }, zoomScale: 1,
  })); });
  // Visible again, it bows live, then plays its working loop on the animation driver with no clock.
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(vi.getTimerCount()).toBe(0);
  expect(loops).toBeGreaterThanOrEqual(4);
  await screen.unmount();
  expect(loops).toBe(0);
});

it('stops offscreen hero moments, shows the current face on return, and reacts to the next visible fact', async () => {
  const content = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 2000 }) };
  const tracker = createNearViewportTracker({ quantum: 1, initialViewportHeight: 100, overscan: false, readContentNode: () => content });
  const face = (mood: 'quiet' | 'needsYou') => <PluginUiScrollActivityProvider tracker={tracker}>
    <BotFace identity={identity} style="pixel" size={64} mood={mood} />
  </PluginUiScrollActivityProvider>;
  const screen = await renderScreen(face('quiet'), {
    createNodeMock: node => node.type === 'canvas' ? canvas : {
      getBoundingClientRect: () => ({ left: 0, top: 1000, width: 64, height: 64 }),
    },
  });
  const scroll = async (y: number) => act(async () => { tracker.onScroll(createNativeScrollEvent({
    contentOffset: { x: 0, y }, layoutMeasurement: { width: 100, height: 100 }, contentSize: { width: 100, height: 2000 },
    contentInset: { top: 0, bottom: 0, left: 0, right: 0 }, zoomScale: 1,
  })); });
  await play(200);
  expect(clock.requested).toBe(0);
  await scroll(990);
  await play(200);
  expect(clock.requested).toBeGreaterThan(0);
  await scroll(0);
  expect(clock.queue.size).toBe(0);
  await screen.update(face('needsYou'));
  const stoppedAt = clock.requested;
  const paintedAt = paints.length;
  await play(1000);
  expect(clock.requested).toBe(stoppedAt);
  expect(paints.length).toBe(paintedAt);
  await scroll(990);
  await play(100);
  expect(clock.requested).toBe(stoppedAt);
  await screen.update(face('quiet'));
  await play(BOT_FACE_MOMENT_MS.quiet + 100);
  expect(clock.requested).toBeGreaterThan(stoppedAt);
  expect(clock.queue.size).toBe(0);
  const settledAt = paints.length;
  await play(500);
  expect(paints.length).toBe(settledAt);
  await screen.unmount();
});
afterEach(async () => {
  await standardCleanup();
  vi.useRealTimers();
  setReducedMotionPreferenceOverride(null);
  vi.unstubAllGlobals();
});

it('shares one attention clock across resting faces, and removes it when none is eligible', async () => {
  vi.useFakeTimers();
  const faces = (mode: 'lively' | 'reactions' | 'still', visible = true) => <>
    {[1, 2, 3].map(seed => <BotFace key={seed} identity={{ ...identity, seed }} style="dither" size={24}
      mood="quiet" motion motionMode={mode} visible={visible} />)}
  </>;
  const screen = await mount(faces('lively'));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(vi.getTimerCount()).toBe(1);
  const before = paints.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  // They look around: each turn bucket is a repaint, and the R7 gestures stay finite frame callbacks.
  expect(paints.length).toBeGreaterThan(before);
  expect(vi.getTimerCount()).toBe(1);
  await screen.update(faces('reactions'));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(vi.getTimerCount()).toBe(0);
  const resting = paints.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(paints.length).toBe(resting);
  await screen.update(faces('lively', false));
  expect(vi.getTimerCount()).toBe(0);
  await screen.update(faces('still'));
  expect(vi.getTimerCount()).toBe(0);
});

it('answers new completion and failure watermarks once, learning hidden terminal facts silently', async () => {
  const face = (completedAt: number, failedAt: number | null = null, visible = true) =>
    <BotFace identity={identity} style="dither" size={24} mood="quiet" motion motionMode="reactions"
      completedAt={completedAt} failedAt={failedAt} visible={visible} />;
  const screen = await mount(face(1));
  expect(driveMotionFrames(0, 10)).toBe(0);
  await screen.update(face(2));
  expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
  expect(driveMotionFrames(2000, 10)).toBe(0);
  await screen.update(face(2));
  expect(driveMotionFrames(3000, 10)).toBe(0);
  await screen.update(face(2, 3));
  expect(driveMotionFrames(4000, 120)).toBeGreaterThan(0);
  await screen.update(face(4, 3, false));
  await screen.update(face(4, 3));
  expect(driveMotionFrames(6000, 120)).toBe(0);
});

it('reacts once to an already-typed failure even when its observation timestamp is unavailable', async () => {
  const face = (mood: 'quiet' | 'failed', visible = true) =>
    <BotFace identity={identity} style="dither" size={24} mood={mood} motion motionMode="reactions" visible={visible} />;
  const screen = await mount(face('quiet'));
  await screen.update(face('failed'));
  expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
  await screen.update(face('failed'));
  expect(driveMotionFrames(2000, 120)).toBe(0);
  await screen.update(face('quiet', false));
  await screen.update(face('failed', false));
  await screen.update(face('failed'));
  expect(driveMotionFrames(4000, 120)).toBe(0);
});

/** Advance frame by frame, committing each one, as a browser would. */
async function play(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 16) await act(async () => { advance(16); });
}

async function mount(element: React.ReactElement) {
  return renderScreen(element, {
    createNodeMock: (node) => (node.type === 'canvas' ? canvas : null),
  });
}

it('keeps list faces still: no frame clock, and a repaint only when the mood changes', async () => {
  const screen = await mount(
    <BotFace identity={identity} style="dither" size={24} mood="quiet" />,
  );
  await act(async () => {
    advance(5000);
  });
  expect(clock.requested).toBe(0);
  expect(paints).toHaveLength(1);
  await screen.update(
    <BotFace identity={identity} style="dither" size={24} mood="working" />,
  );
  expect(clock.requested).toBe(0);
  expect(paints).toHaveLength(2);
});

it('lets a resting Lively hero look around and breathe after its moment, and keeps Still and hidden heroes asleep', async () => {
  vi.useFakeTimers();
  const hero = (mode: 'lively' | 'still', visible = true) => <BotFace identity={identity} style="solid" size={64} mood="quiet" motionMode={mode} visible={visible} />;
  const screen = await mount(hero('lively'));
  await act(async () => { advance(BOT_FACE_MOMENT_MS.quiet + 100); });
  const settled = paints.length;
  for (let t = 0; t < 30_000; t += 100) await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(paints.length).toBeGreaterThan(settled);
  const breath = screen.root.findAll(node => node.props.testID === 'bot-face-hero-breath');
  expect(breath).toHaveLength(1);
  await screen.update(hero('still'));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(vi.getTimerCount()).toBe(0);
  expect(screen.root.findAll(node => node.props.testID === 'bot-face-hero-breath')).toHaveLength(0);
  await screen.update(hero('lively', false));
  expect(vi.getTimerCount()).toBe(0);
});

it('plays the perk and holds its look when its host takes keyboard focus, never in Still', async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, () => void>();
  const host = { addEventListener: (type: string, fn: () => void) => listeners.set(type, fn), removeEventListener: (type: string) => listeners.delete(type), matches: () => true };
  // The DOM is the platform boundary: the face's node finds its focusable pin or row.
  const nodeMock = (node: { type: unknown }) => node.type === 'canvas' ? canvas : { closest: () => host, getBoundingClientRect: () => ({ left: 0, top: 0, width: 24, height: 24 }) };
  for (const mode of ['reactions', 'still'] as const) {
    listeners.clear();
    const screen = await renderScreen(<BotFace identity={identity} style="pixel" size={24} mood="quiet" motion motionMode={mode} />, { createNodeMock: nodeMock });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    if (mode === 'still') { expect(listeners.size, mode).toBe(0); await screen.unmount(); continue; }
    expect(listeners.has('focus')).toBe(true);
    act(() => { listeners.get('focus')!(); });
    expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
    act(() => { listeners.get('blur')!(); });
    await screen.unmount();
    expect(listeners.size).toBe(0);
  }
});

it('plays one bounded hero moment from the leaf, then rests with no further frames', async () => {
  let parentRenders = 0;
  function Parent(props: { mood: 'quiet' | 'needsYou' }) {
    parentRenders++;
    return (
      <BotFace identity={identity} style="dither" size={96} mood={props.mood} />
    );
  }
  const screen = await mount(<Parent mood="quiet" />);
  await play(BOT_FACE_MOMENT_MS.quiet + 100);
  const played = paints.length;
  expect(played).toBeGreaterThan(10);
  expect(parentRenders).toBe(1);
  const requested = clock.requested;
  await act(async () => {
    advance(10_000);
  });
  expect(clock.requested).toBe(requested);
  expect(paints).toHaveLength(played);
  // A mood change is a new moment.
  await screen.update(<Parent mood="needsYou" />);
  await play(BOT_FACE_MOMENT_MS.needsYou + 100);
  expect(paints.length).toBeGreaterThan(played + 5);
  expect(clock.queue.size).toBe(0);
});

it('renders zero animation frames under reduced motion or when its surface is hidden, and stops mid-moment', async () => {
  setReducedMotionPreferenceOverride(true);
  const reduced = await mount(
    <BotFace identity={identity} style="solid" size={64} mood="needsYou" />,
  );
  await act(async () => {
    advance(2000);
  });
  expect(clock.requested).toBe(0);
  await reduced.unmount();
  setReducedMotionPreferenceOverride(null);

  const hidden = await mount(
    <BotFace
      identity={identity}
      style="pixel"
      size={64}
      mood="quiet"
      visible={false}
    />,
  );
  await act(async () => {
    advance(2000);
  });
  expect(clock.requested).toBe(0);
  await hidden.update(
    <BotFace identity={identity} style="pixel" size={64} mood="quiet" />,
  );
  await act(async () => {
    advance(200);
  });
  expect(clock.requested).toBeGreaterThan(0);
  await hidden.update(
    <BotFace
      identity={identity}
      style="pixel"
      size={64}
      mood="quiet"
      visible={false}
    />,
  );
  const stoppedAt = clock.requested;
  await act(async () => {
    advance(5000);
  });
  expect(clock.requested).toBe(stoppedAt);
  expect(clock.queue.size).toBe(0);
});

/** The pointer is a platform boundary: hover-in and press-in arrive as host pointer events on the face. */
function pointer(screen: Awaited<ReturnType<typeof mount>>, type: 'onPointerEnter' | 'onPointerLeave' | 'onPointerDown', pointerType: 'mouse' | 'touch') {
  const host = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props[type] === 'function')[0];
  expect(host).toBeDefined();
  act(() => { host!.props[type]({ nativeEvent: { pointerType } }); });
}

it.each(['finished', 'skipped'] as const)('leaves only the target Pixel drawing after a %s resting fade', async (fade) => {
  const { BotFaceRasterView } = await import('./BotFaceRasterView');
  const face = (mood: 'quiet' | 'needsYou') => (
    <BotFace identity={identity} style="pixel" size={24} mood={mood} motion="interaction" motionMode="reactions" />
  );
  const screen = await mount(face('quiet'));
  const drawings = () => screen.findAllByType(BotFaceRasterView).map(node => node.props.image);
  const oldDrawing = drawings()[0];
  const target = await mount(face('needsYou'));
  const targetDrawing = target.findByType(BotFaceRasterView).props.image;
  expect(oldDrawing).not.toBe(targetDrawing);
  try {
    if (fade === 'skipped') await act(async () => { reactNativeWebAppState.emit('background'); });
    await screen.update(face('needsYou'));
    if (fade === 'finished') {
      expect(drawings()).toEqual([oldDrawing, targetDrawing]);
      await act(async () => { timingCompletions.at(-1)?.(true); });
    }
    expect(drawings()).toHaveLength(1);
    expect(drawings()[0]).toBe(targetDrawing);
  } finally {
    await act(async () => { reactNativeWebAppState.emit('active'); });
  }
});

it.each([false, true])('preserves a hover perk when the earlier fade settles with finished=%s', async (finished) => {
  const { BotFaceRasterView } = await import('./BotFaceRasterView');
  const face = (mood: 'quiet' | 'needsYou') => (
    <BotFace identity={identity} style="pixel" size={24} mood={mood} motion="interaction" motionMode="reactions" />
  );
  const screen = await mount(face('quiet'));
  await screen.update(face('needsYou'));
  const finishFade = timingCompletions.at(-1);
  const drawings = () => screen.findAllByType(BotFaceRasterView).map(node => node.props.image);
  const restingTarget = drawings().at(-1);
  pointer(screen, 'onPointerEnter', 'mouse');
  const perk = drawings();
  expect(perk).toHaveLength(2);
  expect(perk.at(-1)).not.toBe(restingTarget);
  // A completion dispatched to JS before the perk arrived can be delivered after it.
  await act(async () => { finishFade?.(finished); });
  expect(drawings()).toEqual(perk);
  expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
  expect(drawings()).toEqual([restingTarget]);
});

it('plays one finite hover perk per hover-in on a resting face, without rendering its parent per frame', async () => {
  let parents = 0;
  function Parent(props: Readonly<{ mode: 'lively' | 'reactions' }>) {
    parents++;
    return <BotFace identity={identity} style="pixel" size={24} mood="quiet" motion motionMode={props.mode} />;
  }
  const screen = await mount(<Parent mode="reactions" />);
  expect(driveMotionFrames(0, 10)).toBe(0);
  pointer(screen, 'onPointerEnter', 'mouse');
  expect(driveMotionFrames(0, 120)).toBeGreaterThan(0);
  expect(driveMotionFrames(2000, 10)).toBe(0);
  // Still hovering: a click is not a hover-in, and neither is the enter Chrome re-sends when the mouth layers swap
  // under a resting pointer (observed live: without a leave it looped the perk for as long as the pointer stayed).
  pointer(screen, 'onPointerDown', 'mouse');
  pointer(screen, 'onPointerEnter', 'mouse');
  expect(driveMotionFrames(3000, 10)).toBe(0);
  pointer(screen, 'onPointerLeave', 'mouse');
  pointer(screen, 'onPointerEnter', 'mouse');
  expect(driveMotionFrames(4000, 120)).toBeGreaterThan(0);
  expect(driveMotionFrames(6000, 10)).toBe(0);
  expect(parents).toBe(1);
  // Touch plays on press-in; the hover that touch synthesises does not add a second perk.
  await screen.update(<Parent mode="lively" />);
  pointer(screen, 'onPointerEnter', 'touch');
  expect(driveMotionFrames(7000, 10)).toBe(0);
  pointer(screen, 'onPointerDown', 'touch');
  expect(driveMotionFrames(8000, 120)).toBeGreaterThan(0);
  expect(driveMotionFrames(10000, 10)).toBe(0);
});

it('renders zero hover perk frames in Still or under Reduce motion', async () => {
  const face = (mode: 'lively' | 'still') =>
    <BotFace identity={identity} style="dots" size={24} mood="quiet" motion motionMode={mode} />;
  const screen = await mount(face('still'));
  pointer(screen, 'onPointerEnter', 'mouse');
  pointer(screen, 'onPointerDown', 'touch');
  expect(driveMotionFrames(0, 60)).toBe(0);
  await act(async () => { setReducedMotionPreferenceOverride(true); });
  await screen.update(face('lively'));
  pointer(screen, 'onPointerEnter', 'mouse');
  pointer(screen, 'onPointerDown', 'touch');
  expect(driveMotionFrames(1000, 60)).toBe(0);
});

it('reads the Bot default only for inheriting faces and leaves explicit and unrelated subscribers asleep', async () => {
  const before = storage.getState();
  storage.getState().applySettingsLocal({ botFaceStyle: 'dither', botMotion: 'still' });
  const commits = { inherited: 0, explicit: 0, unrelated: 0 };
  const inherited = { seed: 'inherited', face: null };
  const explicit = { seed: 'explicit', face: { style: 'pixel' as const } };
  function Unrelated() { useSetting('avatarStyle'); return null; }
  const faces = (explicitFacts: React.ComponentProps<typeof SessionBotFace>['facts'] = explicit) => <>
    <React.Profiler id="inherited" onRender={() => { commits.inherited++; }}><SessionBotFace facts={inherited} size={24} /></React.Profiler>
    <React.Profiler id="explicit" onRender={() => { commits.explicit++; }}><SessionBotFace facts={explicitFacts} size={24} /></React.Profiler>
    <React.Profiler id="unrelated" onRender={() => { commits.unrelated++; }}><Unrelated /></React.Profiler>
  </>;
  const screen = await renderScreen(faces());
  try {
    commits.inherited = 0; commits.explicit = 0; commits.unrelated = 0;
    await act(async () => { storage.getState().applySettingsLocal({ wrapLinesInDiffs: !before.settings.wrapLinesInDiffs }); });
    expect(commits).toEqual({ inherited: 0, explicit: 0, unrelated: 0 });
    await act(async () => { storage.getState().applySettingsLocal({ botFaceStyle: 'solid' }); });
    console.info('LIVING_BOTS_DEFAULT_READ_SCOPE', JSON.stringify(commits));
    expect(commits).toEqual({ inherited: 1, explicit: 0, unrelated: 0 });
    expect(screen.findAllByType(BotFace).map(node => node.props.style)).toEqual(['solid', 'pixel']);
    await screen.update(faces({ ...explicit, face: null }));
    commits.inherited = 0; commits.explicit = 0; commits.unrelated = 0;
    await act(async () => { storage.getState().applySettingsLocal({ botFaceStyle: 'dots' }); });
    expect(commits).toEqual({ inherited: 1, explicit: 1, unrelated: 0 });
    expect(screen.findAllByType(BotFace).map(node => node.props.style)).toEqual(['dots', 'dots']);
  } finally { await screen.unmount(); storage.setState(before, true); }
});

it.each([3, 12])('hides %s resting Lively faces in the commit that hides them, with no follow-up reset render', async (count) => {
  let commits = 0;
  const faces = (visible: boolean) => (
    <React.Profiler id="faces" onRender={() => { commits += 1; }}>
      {Array.from({ length: count }, (_, index) => (
        <BotFace key={index} identity={{ ...identity, seed: index }} style="solid" size={24} mood="quiet" visible={visible} motion motionMode="lively" />
      ))}
    </React.Profiler>
  );
  const screen = await mount(faces(true));
  // Let any appearance moment finish: the faces are at rest.
  await act(async () => { advance(5000); });
  commits = 0;
  await screen.update(faces(false));
  await act(async () => {});
  expect(commits).toBe(1);
});

it.each([3, 12])('stops %s resting Lively faces when the app is hidden without rendering them, and resumes on return', async (count) => {
  vi.useFakeTimers();
  let commits = 0;
  const screen = await mount(
    <React.Profiler id="faces" onRender={() => { commits += 1; }}>
      {Array.from({ length: count }, (_, index) => (
        <BotFace key={index} identity={{ ...identity, seed: index }} style="solid" size={24} mood="quiet" motion motionMode="lively" />
      ))}
    </React.Profiler>,
  );
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(vi.getTimerCount()).toBe(1);
    commits = 0;
    // The OS app state is the host boundary `useHostActivelyViewed` watches on web and native.
    await act(async () => { reactNativeWebAppState.emit('background'); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(commits).toBe(0);
    await act(async () => { reactNativeWebAppState.emit('active'); });
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    await act(async () => { reactNativeWebAppState.emit('active'); });
  }
});

it('holds a face mid-moment while the app is hidden, without rendering it or swapping in its loop, and finishes on return', async () => {
  let commits = 0;
  const face = (mood: 'quiet' | 'working') => (
    <React.Profiler id="face" onRender={() => { commits += 1; }}>
      <BotFace identity={identity} style="pixel" size={24} mood={mood} motion motionMode="reactions" />
    </React.Profiler>
  );
  const screen = await mount(face('quiet'));
  try {
    await screen.update(face('working'));
    expect(driveMotionFrames(0, 5)).toBeGreaterThan(0);
    commits = 0;
    await act(async () => { reactNativeWebAppState.emit('background'); });
    expect(driveMotionFrames(100, 120)).toBe(0);
    expect(commits).toBe(0);
    await act(async () => { reactNativeWebAppState.emit('active'); });
    expect(driveMotionFrames(2100, 5)).toBeGreaterThan(0);
  } finally {
    await act(async () => { reactNativeWebAppState.emit('active'); });
  }
});

it('hides a working Lively face playing its loop without rendering it or cancelling into a still face render', async () => {
  vi.useFakeTimers();
  let commits = 0;
  let loops = 0;
  const screen = await renderScreen(
    <React.Profiler id="face" onRender={() => { commits += 1; }}>
      <BotFace identity={identity} style="solid" size={24} mood="working" motion motionMode="lively" />
    </React.Profiler>, {
      createNodeMock: node => node.type === 'canvas' ? canvas : {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 24, height: 24 }),
        animate: () => { loops++; return { cancel: () => { loops--; }, currentTime: 0 }; },
      },
    });
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(loops).toBeGreaterThan(0);
    commits = 0;
    await act(async () => { reactNativeWebAppState.emit('background'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(loops).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(commits).toBe(0);
    await act(async () => { reactNativeWebAppState.emit('active'); });
    expect(loops).toBeGreaterThan(0);
  } finally {
    await act(async () => { reactNativeWebAppState.emit('active'); });
    await screen.unmount();
  }
});

it('stops the mounted Lively loop in Reactions only and still plays a new reaction', async () => {
  vi.useFakeTimers();
  let loops = 0;
  const face = (motionMode: 'lively' | 'reactions', completedAt: number) =>
    <BotFace identity={identity} style="solid" size={24} mood="working" motion motionMode={motionMode} completedAt={completedAt} />;
  const screen = await renderScreen(face('lively', 1), {
    createNodeMock: node => node.type === 'canvas' ? canvas : {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 24, height: 24 }),
      animate: () => { loops++; return { cancel: () => { loops--; }, currentTime: 0 }; },
    },
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(loops).toBeGreaterThan(0);
  await screen.update(face('reactions', 1));
  expect(loops).toBe(0);
  expect(driveMotionFrames(4000, 120)).toBe(0);
  await screen.update(face('reactions', 2));
  expect(driveMotionFrames(6000, 120)).toBeGreaterThan(0);
  await screen.unmount();
});
