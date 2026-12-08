import { expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';

import { PROCESS_ROW_EXIT_MS, PROCESSES_MOTION, useProcessRowExit } from './processesMotion';

it.each([false, true])('cancels a row exit on unmount (fade started: %s)', async (fadeStarted) => {
  const view = await renderHook(useProcessRowExit);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const start = vi.fn();
    const finish = vi.fn();
    view.getCurrent()(PROCESSES_MOTION.cleanupStaggerMs, start, finish);
    if (fadeStarted) await vi.advanceTimersByTimeAsync(PROCESSES_MOTION.cleanupStaggerMs);
    expect(start).toHaveBeenCalledTimes(fadeStarted ? 1 : 0);
    expect(finish).not.toHaveBeenCalled();

    await view.unmount();
    await vi.advanceTimersByTimeAsync(PROCESSES_MOTION.cleanupStaggerMs + PROCESS_ROW_EXIT_MS);

    expect(start).toHaveBeenCalledTimes(fadeStarted ? 1 : 0);
    expect(finish).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('finishes a mounted row exit after the fade and collapse', async () => {
  const view = await renderHook(useProcessRowExit);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const start = vi.fn();
    const finish = vi.fn();
    view.getCurrent()(PROCESSES_MOTION.cleanupStaggerMs, start, finish);

    await vi.advanceTimersByTimeAsync(PROCESSES_MOTION.cleanupStaggerMs);
    expect(start).toHaveBeenCalledOnce();
    expect(finish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(PROCESS_ROW_EXIT_MS);
    expect(finish).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
    vi.useRealTimers();
  }
});
