// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

import { installShippedNativeFrameScheduler } from './shippedNativeLegendRuntime';

// Real timers: fake timers install their own paired rAF/cancel and would hide the Worklets mock's.
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 50));

it('cancels a frame the Worklets mock scheduled, so no callback runs after its owner stopped', async () => {
    // Importing the aliased module is what installs the Worklets mock's timer-backed frame on the global.
    await import('react-native-worklets');
    installShippedNativeFrameScheduler();

    const frame = vi.fn();
    const handle = requestAnimationFrame(frame);
    cancelAnimationFrame(handle);
    await settle();

    expect(frame).not.toHaveBeenCalled();
});

it('still runs a frame nobody cancelled', async () => {
    await import('react-native-worklets');
    installShippedNativeFrameScheduler();

    const frame = vi.fn();
    requestAnimationFrame(frame);
    await settle();

    expect(frame).toHaveBeenCalledTimes(1);
});
