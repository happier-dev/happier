import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ watch: vi.fn(), stat: vi.fn() }));
vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    boundary.stat.mockImplementation(fs.stat);
    return { ...fs, stat: boundary.stat };
});
vi.mock('node:fs', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs')>();
    boundary.watch.mockImplementation(fs.watch);
    return { ...fs, watch: boundary.watch };
});

import { createDeferred } from '@/testkit/async/deferred';
import { startFileWatcher } from './startFileWatcher';

describe('startFileWatcher steady-state burst coalescing and stat economy', () => {
    it('coalesces duplicate change events during an in-flight callback and avoids redundant parent stats', async () => {
        boundary.watch.mockClear();
        const directory = await mkdtemp(join(tmpdir(), 'native-watch-burst-'));
        const file = join(directory, 'session.jsonl');
        const firstDelivery = createDeferred<void>();
        let calls = 0;
        let stop = () => {};
        try {
            await writeFile(file, '{}\n');
            await new Promise<void>((resolve) => {
                stop = startFileWatcher(file, async () => {
                    calls += 1;
                    if (calls === 1) await firstDelivery.promise;
                }, { emitInitial: false, onWatcherAttached: resolve });
            });

            const watcher = boundary.watch.mock.results[0].value;
            boundary.stat.mockClear();

            // Emit 100 rapid write events on the same watched transcript while the first handler is busy.
            watcher.emit('change', 'change', 'session.jsonl');
            await vi.waitFor(() => expect(calls).toBe(1));
            for (let i = 0; i < 99; i += 1) {
                watcher.emit('change', 'change', 'session.jsonl');
            }
            firstDelivery.resolve();

            await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
            await new Promise((resolve) => setTimeout(resolve, 30));

            // 99 duplicate queued 'change' events during one in-flight handler must collapse to 1 trailing wakeup.
            expect(calls).toBe(2);
            // Named 'change' writes never rename the parent directory and must not stat(directory) on every write.
            const parentStatsDuringChanges = boundary.stat.mock.calls.filter(([path]) => path === directory).length;
            expect(parentStatsDuringChanges).toBe(0);

            // On a named 'rename', observeDirectory validates parent identity once; the subscriber must not stat(directory) a second time.
            boundary.stat.mockClear();
            const callsBeforeRename = calls;
            watcher.emit('change', 'rename', 'session.jsonl');
            await vi.waitFor(() => expect(calls).toBe(callsBeforeRename + 1));
            const parentStatsDuringRename = boundary.stat.mock.calls.filter(([path]) => path === directory).length;
            expect(parentStatsDuringRename).toBe(1);
        } finally {
            firstDelivery.resolve();
            stop();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
