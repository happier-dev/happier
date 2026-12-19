import { expect, it, vi } from 'vitest';
import { createBrowserWatchSource, createRegionWatchSource, createVoiceWatch, type VoiceWatchEvent, type VoiceWatchSource } from './watch.js';

function feed<K extends VoiceWatchSource['kind']>(kind: K) {
    type E = VoiceWatchEvent<K>;
    const lifetime = new AbortController();
    const release = vi.fn();
    let emit!: (event: E) => void;
    const subscribe = vi.fn((receive: (event: E) => void, _signal: AbortSignal) => {
        emit = receive;
        return release;
    });
    const source = { kind, signal: lifetime.signal, subscribe };
    return { source, lifetime, release, emit: (event: E) => emit(event) };
}

it('reports a terminal Run once and releases its subscription', () => {
    const run = feed('run');
    const publish = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal, publish, vi.fn());
    watch.start(run.source);
    run.emit({ status: 'observing' });
    run.emit({ status: 'finished', runStatus: 'succeeded' });
    run.emit({ status: 'finished', runStatus: 'succeeded' });
    expect(publish.mock.calls.flat()).toEqual([
        { kind: 'run', status: 'watching' }, { kind: 'run', status: 'finished', runStatus: 'succeeded' },
    ]);
    expect(run.release).toHaveBeenCalledOnce();
});

it('keeps a held-region watch subscribed without a viewer and reports the first cropped change', () => {
    const baseline = new Uint8Array([0, 0, 0, 255]);
    const release = vi.fn();
    const publish = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal, publish, vi.fn());
    let deliver!: (sample: { status: 'sample'; pixels: Uint8Array }) => void;
    const source = createRegionWatchSource(new AbortController().signal, baseline, receive => {
        deliver = receive;
        return release;
    });
    watch.start(source);
    deliver({ status: 'sample', pixels: new Uint8Array(baseline) });
    expect(publish.mock.calls.flat()).toEqual([{ kind: 'region', status: 'watching' }]);
    deliver({ status: 'sample', pixels: new Uint8Array([0, 1, 0, 255]) });
    expect(publish).toHaveBeenLastCalledWith({ kind: 'region', status: 'changed' });
    expect(release).toHaveBeenCalledOnce();
});

it('aborts the old Browser wait on redirect and suppresses its late match', async () => {
    const selection = {
        attemptId: 'voice', accountScope: { serverId: 'home', accountId: 'requester' }, machineId: 'machine',
        access: 'see', signal: new AbortController().signal,
        target: { browserSessionId: 'browser', viewId: 'view', navigationGeneration: 13 },
    } as const;
    let match!: (result: { status: 'matched' }) => void;
    const wait = vi.fn((_selection: typeof selection, _signal: AbortSignal) =>
        new Promise<{ status: 'matched' }>(resolve => { match = resolve; }));
    const browser = createBrowserWatchSource(selection, (admitted, signal) => {
        expect(admitted).toBe(selection);
        return wait(selection, signal);
    });
    const run = feed('run');
    const publish = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal, publish, vi.fn());
    watch.start(browser);
    const signal = wait.mock.calls[0]![1];
    watch.start(run.source);
    match({ status: 'matched' });
    await Promise.resolve();
    expect(signal.aborted).toBe(true);
    expect(publish).toHaveBeenLastCalledWith({ kind: 'run', status: 'watching' });
    run.emit({ status: 'unavailable', code: 'machine_disconnected' });
    expect(publish).toHaveBeenLastCalledWith({ kind: 'run', status: 'unavailable', code: 'machine_disconnected' });
});

it('settles when a source retires synchronously during subscription', () => {
    const publish = vi.fn();
    const release = vi.fn();
    const sourceLifetime = new AbortController();
    const watch = createVoiceWatch(new AbortController().signal, publish, vi.fn());
    watch.start({
        kind: 'browser', signal: sourceLifetime.signal,
        subscribe() {
            sourceLifetime.abort('browser_navigation_changed');
            return release;
        },
    });
    expect(publish).toHaveBeenLastCalledWith({ kind: 'browser', status: 'unavailable', code: 'browser_navigation_changed' });
    expect(release).toHaveBeenCalledOnce();
});

it('ends on attempt teardown and cannot subscribe again', () => {
    const attempt = new AbortController();
    const region = feed('region');
    const publish = vi.fn();
    const watch = createVoiceWatch(attempt.signal, publish, vi.fn());
    watch.start(region.source);
    attempt.abort('voice_disconnected');
    watch.start(region.source);
    expect(region.source.subscribe).toHaveBeenCalledOnce();
    expect(region.release).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({ kind: 'region', status: 'unavailable', code: 'voice_disconnected' });
});

it('manually stops an ongoing watch without waiting for another source event', () => {
    const browser = feed('browser');
    const publish = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal, publish, vi.fn());
    watch.start(browser.source);
    watch.stop();
    browser.emit({ status: 'matched' });
    expect(browser.release).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({ kind: 'browser', status: 'stopped' });
});
