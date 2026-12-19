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
        async submitText(input) { events.push(input); return { ok: false, errorCode: 'adapter_unavailable' }; },
        classifyDirectedSpeech: text => text === 'stop' ? 'stop_playback' : text === 'hang up' ? 'hang_up' : null,
        stopPlayback: id => { events.push(['stop', id]); },
        endAttempt: id => { events.push(['end', id]); },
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

it('starts idle typing text-only, distinguishes quiet playback, and preserves a host refusal', async () => {
    const { surface, host, events, setAttempt } = setup();
    const glance = createGlanceController(host, surface.signal);
    await expect(glance.submitText('open the failed run', 'spoken')).resolves.toMatchObject({ errorCode: 'adapter_unavailable' });
    setAttempt('voice');
    await glance.submitText('now explain it', 'quiet');
    expect(events).toEqual([
        { text: 'open the failed run', expectedAttemptId: null, replyMode: 'text_only', signal: surface.signal },
        { text: 'now explain it', expectedAttemptId: 'voice', replyMode: 'quiet', signal: surface.signal },
    ]);
});

it('routes only directed speech for the originating attempt and distinguishes Stop from Hang Up', async () => {
    const { surface, host, events, setAttempt } = setup();
    const glance = createGlanceController(host, surface.signal);
    setAttempt('voice');
    await expect(glance.handleDirectedSpeech('voice', 'dictation', 'hang up')).resolves.toBe(false);
    await expect(glance.handleDirectedSpeech('voice', 'conversation', "don't stop")).resolves.toBe(false);
    await expect(glance.handleDirectedSpeech('old', 'conversation', 'hang up')).resolves.toBe(false);
    await expect(glance.handleDirectedSpeech('voice', 'conversation', 'stop')).resolves.toBe(true);
    await expect(glance.handleDirectedSpeech('voice', 'conversation', 'hang up')).resolves.toBe(true);
    expect(events).toEqual([['stop', 'voice'], ['end', 'voice']]);
});
