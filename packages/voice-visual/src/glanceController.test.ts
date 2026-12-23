import { expect, it } from 'vitest';

import { createGlanceController, type GlanceHost } from './glanceController.js';

function setup() {
    const surface = new AbortController();
    const events: unknown[] = [];
    let current: string | null = null;
    const host: GlanceHost = {
        readAttemptId: () => current,
        async beginHold(expectedAttempt, signal) {
            events.push(['hold', expectedAttempt]);
            await Promise.resolve();
            if (signal.aborted) return { ok: false, errorCode: 'hold_cancelled' };
            signal.addEventListener('abort', () => { events.push('cancel'); }, { once: true });
            return { ok: true, held: {
                release: async () => { events.push('release'); },
            } };
        },
    };
    return { surface, events, host, setAttempt: (id: string) => { current = id; } };
}

it('cancels a released idle hold before delayed acquisition and permits a fresh gesture', async () => {
    const { surface, events, host, setAttempt } = setup();
    const glance = createGlanceController(host, surface.signal);
    const pending = glance.beginHold();
    glance.releaseHold();
    await expect(pending).resolves.toMatchObject({ errorCode: 'hold_cancelled' });
    setAttempt('voice');
    await expect(glance.beginHold()).resolves.toEqual({ ok: true });
    glance.releaseHold();
    expect(events).toEqual([['hold', null], ['hold', 'voice'], 'release']);
});

it('cancels a started gesture when its mounted surface goes away', async () => {
    const { surface, events, host } = setup();
    const glance = createGlanceController(host, surface.signal);
    await glance.beginHold();
    surface.abort();
    glance.releaseHold();
    expect(events).toEqual([['hold', null], 'cancel']);
});
