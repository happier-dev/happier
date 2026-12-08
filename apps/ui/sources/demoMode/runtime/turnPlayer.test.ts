import { afterEach, expect, it, vi } from 'vitest';
import { createTurnPlayer } from './turnPlayer';

afterEach(() => vi.useRealTimers());

it('advances finite steps without replaying a materialized arrival or canceling ambient work', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const player = createTurnPlayer({ now: Date.now, setTimeout, clearTimeout });
    player.play('session', [
        { atMs: 0, apply: () => events.push('prompt') },
        { atMs: 1_200, apply: () => events.push('text') },
        { atMs: 12_500, apply: () => events.push('approval') },
    ]);
    player.play('ambient', [{ atMs: 7_000, apply: () => events.push('completed') },
        { atMs: 11_000, apply: () => events.push('review') }]);
    expect(events).toEqual(['prompt']);
    vi.advanceTimersByTime(1_200);
    expect(events).toEqual(['prompt', 'text']);
    player.materialize('session');
    expect(events).toEqual(['prompt', 'text', 'approval']);
    vi.runAllTimers();
    expect(events).toEqual(['prompt', 'text', 'approval', 'completed', 'review']);
    expect(vi.getTimerCount()).toBe(0);
});

it('cancels a turn independently and supports still capture without scheduling timers', () => {
    vi.useFakeTimers();
    const player = createTurnPlayer({ now: Date.now, setTimeout, clearTimeout });
    const approval = vi.fn();
    const ambient = vi.fn();
    player.play('session', [{ atMs: 12_500, apply: approval }]);
    player.play('ambient', [{ atMs: 7_000, apply: ambient }]);
    player.cancel('session');
    vi.runAllTimers();
    expect(approval).not.toHaveBeenCalled();
    expect(ambient).toHaveBeenCalledOnce();
    const still = createTurnPlayer({ now: Date.now, setTimeout, clearTimeout }, true);
    still.play('session', [{ atMs: 12_500, apply: approval }]);
    expect(approval).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});
