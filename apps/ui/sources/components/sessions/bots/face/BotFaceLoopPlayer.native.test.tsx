import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { findAllHostTestInstances, renderScreen, standardCleanup } from '@/dev/testkit';
import { readReanimatedFrameCallbacks, resetReanimatedFrameCallbacks } from '@/dev/testkit/mocks/reanimated';
import { BotFace } from './BotFace';
import type { BotFaceIdentity } from './botFaceIdentity';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
// Skia is the native paint boundary: each `Canvas` host is one native drawing surface. The raster producer, the
// face's motion and the loop player stay real (the native adapters, as iOS and Android load them).
vi.mock('@shopify/react-native-skia', async () =>
  (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock(),
);

afterEach(async () => {
  await standardCleanup();
  vi.useRealTimers();
  resetReanimatedFrameCallbacks();
});

const identity: BotFaceIdentity = { body: 'octopus', colour: 'orchid', seed: 5 };

/** Wall time passes for the attention clock, and any moment it starts plays its frames to the end. */
async function live(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 500) {
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    act(() => {
      for (let n = 0; n < 40; n++) {
        for (const record of readReanimatedFrameCallbacks()) {
          if (!record.handle.isActive || record.handle.callbackId === -1) continue;
          record.run({ timestamp: elapsed + n * 16, timeSincePreviousFrame: 16, timeSinceFirstFrame: n * 16 });
        }
      }
    });
  }
}

it('draws a working Lively face on one native canvas through its resting loop, with no growth over time', async () => {
  vi.useFakeTimers();
  const styles = ['dither', 'solid', 'pixel'] as const;
  const screen = await renderScreen(<>
    {styles.map((style, index) => <BotFace key={style} identity={{ ...identity, seed: index + 1 }} style={style} size={30}
      mood="working" motion motionMode="lively" />)}
  </>);
  try {
    const canvases = () => findAllHostTestInstances(screen.root, node => node.type === 'Canvas').length;
    const seen: number[] = [];
    for (let window = 0; window < 6; window++) {
      await live(5000);
      seen.push(canvases());
    }
    console.info('BOTFACE_LOOP_CANVASES', JSON.stringify({ faces: styles.length, perWindow: seen }));
    for (const count of seen) expect(count).toBe(styles.length);
  } finally {
    await screen.unmount();
  }
});
