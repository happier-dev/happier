import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { JsonlFollower } from './followJsonlFile';

describe('JsonlFollower backlog drain complexity', () => {
    it('drains a large capped backlog in O(N) without repeated full-buffer split/join or stack overflow', async () => {
        const root = await mkdtemp(join(tmpdir(), 'jsonl-follower-backlog-'));
        const filePath = join(root, 'rollout.jsonl');
        const totalLines = 150_000;
        const payload = Array.from({ length: totalLines }, (_, i) => `{"i":${i}}`).join('\n') + '\n';
        await writeFile(filePath, payload, 'utf8');

        let receivedCount = 0;
        let firstLine = '';
        let lastLine = '';
        const follower = new JsonlFollower({
            filePath,
            pollIntervalMs: 60_000,
            pollPolicy: {
                maxDrainBytesPerTick: payload.length + 1024,
                maxDrainRowsPerTick: 5_000,
            },
            onLine: (line) => {
                if (receivedCount === 0) firstLine = line;
                lastLine = line;
                receivedCount += 1;
            },
        });

        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            // 150,000 lines drained in 30 capped ticks of 5,000 lines each.
            for (let tick = 0; tick < 30; tick += 1) {
                await follower.drainNow();
            }

            expect(receivedCount).toBe(totalLines);
            expect(firstLine).toBe('{"i":0}');
            expect(lastLine).toBe(`{"i":${totalLines - 1}}`);
            // Incremental indexOf('\n') scanning never splits the whole buffer into an array of lines.
            expect(splitSpy).not.toHaveBeenCalled();
        } finally {
            splitSpy.mockRestore();
            await follower.stop().catch(() => {});
            await rm(root, { recursive: true, force: true });
        }
    });
});
