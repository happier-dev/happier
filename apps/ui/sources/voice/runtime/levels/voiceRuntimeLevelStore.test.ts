import { describe, expect, it, vi } from 'vitest';

import { createVoiceRuntimeLevelStore } from './voiceRuntimeLevelStore';

describe('createVoiceRuntimeLevelStore', () => {
  it('shares a deadline timer across 60 streaming frames and expires after the last frame', () => {
    vi.useFakeTimers();
    try {
      const setTimer = vi.fn((task: () => void, ms: number) => setTimeout(task, ms));
      const clearTimer = vi.fn((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
      const store = createVoiceRuntimeLevelStore({ setTimer, clearTimer });
      const writer = store.open({ channel: 'input', sourceId: 'stream' });
      for (let frame = 0; frame < 60; frame++) {
        writer.write(0.6);
        vi.advanceTimersByTime(16.6);
      }
      expect(setTimer.mock.calls.length).toBeLessThanOrEqual(7);
      expect(clearTimer).not.toHaveBeenCalled();
      vi.advanceTimersByTime(162);
      expect(store.getSnapshot().inputLevel).toBeGreaterThan(0);
      vi.advanceTimersByTime(2);
      expect(store.getSnapshot().inputLevel).toBe(0);
      writer.close();
    } finally { vi.useRealTimers(); }
  });
  it('keeps room noise exactly silent without publishing per-sample changes, then admits speech', () => {
    const store = createVoiceRuntimeLevelStore();
    const input = store.open({ channel: 'input', sourceId: 'room' });
    const changed = vi.fn();
    store.subscribe('input', changed);
    for (let i = 0; i < 60; i += 1) input.write(0.002);
    expect(store.getSnapshot().inputLevel).toBe(0);
    expect(changed).not.toHaveBeenCalled();
    input.write(0.04);
    expect(store.getSnapshot().inputLevel).toBeCloseTo(0.026);
    input.write(0.002);
    expect(store.getSnapshot().inputLevel).toBe(0);
    input.close();
  });
  it('keeps input and output ownership independent and clamps invalid samples', () => {
    const store = createVoiceRuntimeLevelStore();
    const input = store.open({ channel: 'input', sourceId: 'capture-a' });
    const output = store.open({ channel: 'output', sourceId: 'playback-a' });

    input.write(2);
    output.write(Number.NaN);

    expect(store.getSnapshot().inputLevel).toBeGreaterThan(0);
    expect(store.getSnapshot().inputLevel).toBeLessThanOrEqual(1);
    expect(store.getSnapshot().outputLevel).toBe(0);
  });

  it('makes a superseded writer inert so stale attempts cannot overwrite a new stream', () => {
    const store = createVoiceRuntimeLevelStore();
    const stale = store.open({ channel: 'input', sourceId: 'capture-a' });
    const current = store.open({ channel: 'input', sourceId: 'capture-b' });

    current.write(0.8);
    const currentLevel = store.getSnapshot().inputLevel;
    stale.write(1);
    stale.close();

    expect(store.getSnapshot().inputLevel).toBe(currentLevel);
  });

  it('resets an active channel after its sample stream goes stale', () => {
    vi.useFakeTimers();
    try {
      const store = createVoiceRuntimeLevelStore({ staleAfterMs: 120 });
      const input = store.open({ channel: 'input', sourceId: 'capture-a' });
      input.write(0.7);

      vi.advanceTimersByTime(119);
      expect(store.getSnapshot().inputLevel).toBeGreaterThan(0);
      vi.advanceTimersByTime(1);
      expect(store.getSnapshot().inputLevel).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('notifies only the changed channel and resets it on close', () => {
    const store = createVoiceRuntimeLevelStore();
    const inputListener = vi.fn();
    const outputListener = vi.fn();
    store.subscribe('input', inputListener);
    store.subscribe('output', outputListener);
    const input = store.open({ channel: 'input', sourceId: 'capture-a' });

    expect(store.getSnapshot()).toMatchObject({
      inputLevel: 0,
      inputSourceActive: true,
      outputSourceActive: false,
    });

    input.write(0.5);
    input.close();

    expect(inputListener).toHaveBeenCalledTimes(3);
    expect(inputListener).toHaveBeenNthCalledWith(1, { level: 0, sourceActive: true });
    expect(inputListener).toHaveBeenLastCalledWith({ level: 0, sourceActive: false });
    expect(store.getSnapshot().inputSourceActive).toBe(false);
    expect(outputListener).not.toHaveBeenCalled();
  });

  it('publishes source lifecycle changes without waking lifecycle listeners for frame-rate samples', () => {
    const store = createVoiceRuntimeLevelStore();
    const sourceActivityListener = vi.fn();
    store.subscribeSourceActivity(sourceActivityListener);

    const input = store.open({ channel: 'input', sourceId: 'capture-a' });
    for (let index = 0; index < 300; index += 1) {
      input.write((index % 10) / 10);
    }
    input.close();

    expect(sourceActivityListener).toHaveBeenCalledTimes(2);
    expect(sourceActivityListener).toHaveBeenNthCalledWith(1, {
      inputSourceActive: true,
      outputSourceActive: false,
    });
    expect(sourceActivityListener).toHaveBeenLastCalledWith({
      inputSourceActive: false,
      outputSourceActive: false,
    });
  });

  it('keeps an active but silent source distinct from an unavailable meter', () => {
    const store = createVoiceRuntimeLevelStore();
    const output = store.open({ channel: 'output', sourceId: 'playback-a' });

    output.write(0);
    expect(store.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: true });

    output.close();
    expect(store.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: false });
  });

  it('notifies subscriber presence only on 0-to-1 and 1-to-0 transitions per channel', () => {
    const store = createVoiceRuntimeLevelStore();
    const outputPresence = vi.fn();
    const inputPresence = vi.fn();
    const stopOutputPresence = store.subscribeHasSubscribers('output', outputPresence);
    const stopInputPresence = store.subscribeHasSubscribers('input', inputPresence);

    const offA = store.subscribe('output', () => {});
    const offB = store.subscribe('output', () => {});
    expect(outputPresence).toHaveBeenCalledTimes(1);
    expect(outputPresence).toHaveBeenLastCalledWith(true);
    expect(inputPresence).not.toHaveBeenCalled();

    offA();
    expect(outputPresence).toHaveBeenCalledTimes(1);

    offB();
    expect(outputPresence).toHaveBeenCalledTimes(2);
    expect(outputPresence).toHaveBeenLastCalledWith(false);

    // Repeating an already-detached unsubscribe does not re-notify.
    offB();
    expect(outputPresence).toHaveBeenCalledTimes(2);

    stopOutputPresence();
    stopInputPresence();
    const offC = store.subscribe('output', () => {});
    offC();
    expect(outputPresence).toHaveBeenCalledTimes(2);
  });
});
