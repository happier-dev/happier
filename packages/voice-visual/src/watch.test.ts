import { expect, it, vi } from 'vitest';
import type { VoiceVisualComputerBinding, VoiceVisualComputerFrame, VoiceVisualComputerFrameSubscription } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { createVoicePictureMarks } from './computerSharing.js';
import {
    createBrowserWatchSource, createComputerRegionWatchSource, createVoiceWatch, readHeldRegion,
    type VoiceWatchEvent, type VoiceWatchSource,
} from './watch.js';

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
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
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
    const { binding } = heldComputer({ x: 0, y: 0, width: 1, height: 1 });
    const release = vi.fn();
    const publish = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
    const { subscribe, deliver } = frameFeed(release);
    const source = createComputerRegionWatchSource(binding, subscribe);
    if (!source) throw new Error('Expected a held Computer picture');
    watch.start(source);
    expect(publish).not.toHaveBeenCalled();
    deliver(frame());
    expect(publish.mock.calls.flat()).toEqual([{ kind: 'region', status: 'watching' }]);
    deliver(frame(0));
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
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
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
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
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
    const watch = createVoiceWatch(attempt.signal)(publish, vi.fn());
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
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
    watch.start(browser.source);
    watch.stop();
    browser.emit({ status: 'matched' });
    expect(browser.release).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({ kind: 'browser', status: 'stopped' });
});

function heldComputer(rect: { x: number; y: number; width: number; height: number }) {
    const share = new AbortController();
    const marks = createVoicePictureMarks(share.signal);
    const picture = { id: 'held', image: { width: 4, height: 2, scale: 1 }, uri: 'data:image/png;base64,AQID' };
    marks.present(picture);
    marks.update(picture, 'person', [{ id: 'box', kind: 'rectangle', color: 'red', size: 'm', rect }]);
    const binding = { signal: share.signal, marks } as unknown as VoiceVisualComputerBinding;
    return { binding, share };
}

/** A 4x2 RGBA frame (8 pixels); `lit` pixels are white, the rest black. */
function frame(...lit: number[]): VoiceVisualComputerFrame {
    const rgba = new Uint8Array(4 * 2 * 4);
    for (let index = 0; index < 8; index += 1) rgba.set(lit.includes(index) ? [255, 255, 255, 255] : [0, 0, 0, 255], index * 4);
    return { status: 'frame', width: 4, height: 2, rgba };
}

/** A decoder boundary fixture: the Watch supplies the region for each input picture. */
function frameFeed(release: () => void = () => {}) {
    let deliver!: (next: VoiceVisualComputerFrame) => void;
    const subscribe: VoiceVisualComputerFrameSubscription = (receive, _signal, selectRegion) => {
        deliver = next => {
            if (next.status === 'unavailable') {
                receive(next);
                return;
            }
            const { x, y, width, height } = selectRegion(next);
            const rowBytes = width * 4;
            const rgba = Uint8Array.from({ length: rowBytes * height }, (_, byte) => {
                const row = y + Math.floor(byte / rowBytes);
                return next.rgba[(row * next.width + x) * 4 + byte % rowBytes]!;
            });
            receive({ status: 'frame', width, height, rgba });
        };
        return release;
    };
    return { subscribe, deliver: (next: VoiceVisualComputerFrame) => deliver(next) };
}

it('uses the person\'s crop or marks when selecting a region', () => {
    const image = { width: 4, height: 2, scale: 1 };
    expect(readHeldRegion({ v: 1, image, marks: [] })).toBeNull();
    expect(readHeldRegion({ v: 1, image, marks: [
        { id: 'a', kind: 'arrow', color: 'red', size: 'm', from: { x: 1, y: 0.5 }, to: { x: 2.5, y: 1 } },
    ] })).toEqual({ x: 1, y: 0, width: 2, height: 1 });
    expect(readHeldRegion({ v: 1, image, crop: { x: 2, y: 0, width: 2, height: 2 }, marks: [] })).toEqual({ x: 2, y: 0, width: 2, height: 2 });
});

it.each([
    { x: -3, y: 0, width: 2, height: 2 },
    { x: 4, y: 0, width: 2, height: 2 },
    { x: 0, y: -3, width: 2, height: 2 },
    { x: 0, y: 2, width: 2, height: 2 },
])('refuses a marked area outside the picture (%j)', rect => {
    const { binding } = heldComputer(rect);
    expect(createComputerRegionWatchSource(binding, frameFeed().subscribe)).toBeNull();
});

it('watches only the part of a marked area that overlaps the picture', () => {
    const { binding } = heldComputer({ x: 2, y: -1, width: 3, height: 2 });
    const feed = frameFeed();
    const source = createComputerRegionWatchSource(binding, feed.subscribe);
    expect(source?.area).toBe('marked_region');
    const receive = vi.fn();
    const stop = source!.subscribe(receive, binding.signal);
    try {
        feed.deliver(frame());
        feed.deliver(frame(1, 6, 7));
        expect(receive.mock.calls).toEqual([[{ status: 'observing' }]]);
        feed.deliver(frame(1, 2, 6, 7));
        expect(receive.mock.lastCall).toEqual([{ status: 'changed' }]);
    } finally { stop?.(); }
});

it('alerts on a change inside the marked region only, with no work for unchanged frames or movement outside it', () => {
    const { binding } = heldComputer({ x: 0, y: 0, width: 2, height: 2 });
    const publish = vi.fn();
    const release = vi.fn();
    const { subscribe, deliver } = frameFeed(release);
    const source = createComputerRegionWatchSource(binding, subscribe);
    if (!source) throw new Error('Expected a held region');
    createVoiceWatch(new AbortController().signal)(publish, vi.fn()).start(source);

    const sequence = Array.from({ length: 20 }, (_, index) => frame(index % 2 ? 3 : 7));
    const set = vi.spyOn(Uint8Array.prototype, 'set');
    try {
        sequence.slice(0, 2).forEach(deliver);
        const copiedBytes = () => set.mock.calls.reduce((bytes, [row]) => bytes + row.length, 0);
        const twoFrames = copiedBytes();
        sequence.slice(2).forEach(deliver);
        expect(copiedBytes()).toBe(twoFrames);
        expect(twoFrames).toBe(16);
    } finally {
        set.mockRestore();
    }
    expect(publish.mock.calls.flat()).toEqual([{ kind: 'region', status: 'watching' }]);
    expect(release).not.toHaveBeenCalled();

    deliver(frame(3, 5)); // one pixel inside the region (column 1, row 1)
    deliver(frame(3, 4)); // a late frame after the one-shot watch has already ended
    expect(publish.mock.calls.flat()).toEqual([{ kind: 'region', status: 'watching' }, { kind: 'region', status: 'changed' }]);
    expect(release).toHaveBeenCalledOnce();
});

it('releases the watch when the region changes shape with the same byte count', () => {
    const { binding } = heldComputer({ x: 0, y: 0, width: 4, height: 2 });
    const publish = vi.fn();
    const release = vi.fn();
    const { subscribe, deliver } = frameFeed(release);
    const source = createComputerRegionWatchSource(binding, subscribe);
    if (!source) throw new Error('Expected a held region');
    createVoiceWatch(new AbortController().signal)(publish, vi.fn()).start(source);

    deliver(frame());
    const next = frame(0);
    if (next.status !== 'frame') throw new Error('Expected pixels');
    deliver({ ...next, width: 2, height: 4 });
    expect(publish.mock.calls.flat()).toEqual([
        { kind: 'region', status: 'watching' },
        { kind: 'region', status: 'unavailable', code: 'region_geometry_changed' },
    ]);
    expect(release).toHaveBeenCalledOnce();
});

it('ends a region watch when Voice stops sharing the computer or the frame source disconnects', () => {
    const stopped = heldComputer({ x: 0, y: 0, width: 4, height: 2 });
    const publish = vi.fn();
    const release = vi.fn();
    const watch = createVoiceWatch(new AbortController().signal)(publish, vi.fn());
    watch.start(createComputerRegionWatchSource(stopped.binding, () => release)!);
    stopped.share.abort();
    expect(publish).toHaveBeenLastCalledWith({ kind: 'region', status: 'unavailable', code: 'target_unavailable' });
    expect(release).toHaveBeenCalledOnce();

    const lost = heldComputer({ x: 0, y: 0, width: 4, height: 2 });
    const { subscribe, deliver } = frameFeed(release);
    watch.start(createComputerRegionWatchSource(lost.binding, subscribe)!);
    deliver(frame());
    deliver({ status: 'unavailable', code: 'stream_ended' });
    expect(publish).toHaveBeenLastCalledWith({ kind: 'region', status: 'unavailable', code: 'stream_ended' });
    expect(release).toHaveBeenCalledTimes(2);
});

it('watches the whole shared picture when nothing was held or marked, and offers no watch after sharing ended', () => {
    const share = new AbortController();
    const binding = { signal: share.signal, marks: createVoicePictureMarks(share.signal) } as unknown as VoiceVisualComputerBinding;
    const publish = vi.fn();
    const { subscribe, deliver } = frameFeed();
    const source = createComputerRegionWatchSource(binding, subscribe);
    if (!source) throw new Error('Expected the shared picture');
    createVoiceWatch(new AbortController().signal)(publish, vi.fn()).start(source);
    deliver(frame(3));
    deliver(frame(3));
    expect(publish.mock.calls.flat()).toEqual([{ kind: 'region', status: 'watching' }]);
    deliver(frame(7));
    expect(publish).toHaveBeenLastCalledWith({ kind: 'region', status: 'changed' });

    share.abort();
    expect(createComputerRegionWatchSource(binding, () => () => {})).toBeNull();
});
