import { describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createArtifactCoverQueue, type ArtifactCoverAddress } from './artifactCoverQueue';

const frames = [{ svg: '<svg/>', width: 300, height: 176 }];
const light = { artifactId: 'poster', revision: '1', theme: 'light' } as const;

describe('phone Artifact cover queue', () => {
    it('draws one visible card at a time, skips a card scrolled out before service and closes when idle', async () => {
        const first = createDeferred<string | null>();
        const frameNeeded = vi.fn();
        const write = vi.fn(async () => 'file:///poster.png');
        const draw = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce('png');
        const queue = createArtifactCoverQueue({ read: async () => null, write }, draw, frameNeeded);
        const prepare = vi.fn(async () => frames);
        const poster = vi.fn();
        const final = vi.fn();
        queue.request({ ...light, prepare }, poster);
        const leave = queue.request({ ...light, artifactId: 'offscreen', prepare }, vi.fn());
        queue.request({ ...light, artifactId: 'final', prepare }, final);
        await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
        expect(prepare).toHaveBeenCalledTimes(3);
        leave();
        first.resolve('png');
        await vi.waitFor(() => expect(final).toHaveBeenCalledWith('file:///poster.png'));
        expect(write.mock.calls.map(([address]: unknown[]) => (address as ArtifactCoverAddress).artifactId))
            .toEqual(['poster', 'final']);
        expect(frameNeeded.mock.calls).toEqual([[true], [false]]);
    });

    it('serves a kept revision while the renderer is busy, without opening the kept Design', async () => {
        const first = createDeferred<string | null>();
        const draw = vi.fn(() => first.promise);
        const queue = createArtifactCoverQueue({
            read: async ({ artifactId }) => artifactId === 'kept' ? 'file:///kept.png' : null,
            write: async () => null,
        }, draw, vi.fn());
        queue.request({ ...light, prepare: async () => frames }, vi.fn());
        await vi.waitFor(() => expect(draw).toHaveBeenCalledOnce());
        const prepare = vi.fn(async () => frames);
        const publish = vi.fn();
        queue.request({ ...light, artifactId: 'kept', prepare }, publish);
        try {
            await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('file:///kept.png'));
            expect(prepare).not.toHaveBeenCalled();
        } finally {
            queue.clear();
            first.resolve(null);
        }
    });

    it('closes on leaving and never publishes bytes from a raster that finishes after cancellation', async () => {
        const late = createDeferred<string | null>();
        const frameNeeded = vi.fn();
        const write = vi.fn(async () => 'file:///poster.png');
        const draw = vi.fn(() => late.promise);
        const queue = createArtifactCoverQueue({ read: async () => null, write }, draw, frameNeeded);
        const publish = vi.fn();
        queue.request({ ...light, prepare: async () => frames }, publish);
        await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
        queue.clear();
        expect(frameNeeded).toHaveBeenLastCalledWith(false);
        late.resolve('png');
        await late.promise;
        expect(write).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it('reuses the exact cached revision/theme and keeps tiles when a different revision or theme fails to draw', async () => {
        const read = vi.fn(async (address: ArtifactCoverAddress) =>
            address.revision === light.revision && address.theme === light.theme ? 'file:///cached.png' : null);
        const write = vi.fn(async () => 'file:///poster.png');
        const draw = vi.fn().mockRejectedValueOnce(new Error('WebView closed')).mockResolvedValueOnce(null);
        const queue = createArtifactCoverQueue({ read, write }, draw, vi.fn());
        const prepare = vi.fn(async () => frames);
        const cached = vi.fn();
        const dark = vi.fn();
        const revised = vi.fn();
        queue.request({ ...light, prepare }, cached);
        queue.request({ ...light, theme: 'dark', prepare }, dark);
        queue.request({ ...light, revision: '2', prepare }, revised);
        await vi.waitFor(() => expect(revised).toHaveBeenCalledWith(null));
        expect(cached).toHaveBeenCalledWith('file:///cached.png');
        expect(dark).toHaveBeenCalledWith(null);
        expect(draw).toHaveBeenCalledTimes(2);
        expect(write).not.toHaveBeenCalled();
    });
});
