import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tracking = vi.hoisted(() => ({
    inFlight: 0,
    maxInFlight: 0,
}));

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
            tracking.inFlight += 1;
            tracking.maxInFlight = Math.max(tracking.maxInFlight, tracking.inFlight);
            await new Promise<void>(resolve => setTimeout(resolve, 15));
            try {
                return await actual.readFile(...args);
            } finally {
                tracking.inFlight -= 1;
            }
        }),
    };
});

import { selectRequiredAgentLaunchFiles } from './requiredLaunchFiles';

const tempDirs: string[] = [];
afterEach(async () => {
    tracking.inFlight = 0;
    tracking.maxInFlight = 0;
    await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('selectRequiredAgentLaunchFiles concurrency cost contract (W74)', () => {
    it('reads independent required launch files concurrently instead of sequentially', async () => {
        const root = await mkdtemp(join(tmpdir(), 'w74-req-launch-'));
        tempDirs.push(root);
        const runtimeHome = join(root, 'runtime-home');
        const requiredFiles: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            const file = join(root, `ext-${i}.json`);
            await writeFile(file, JSON.stringify({ index: i }));
            requiredFiles.push(file);
        }

        const result = await selectRequiredAgentLaunchFiles({
            runtimeHome,
            args: requiredFiles,
            environment: {},
            selectedMaterials: [],
            requiredFiles,
            signal: new AbortController().signal,
        });

        expect(result.selectedMaterials).toHaveLength(6);
        expect(result.requiredFiles).toHaveLength(6);
        expect(tracking.maxInFlight).toBeGreaterThanOrEqual(4);
    });
});
