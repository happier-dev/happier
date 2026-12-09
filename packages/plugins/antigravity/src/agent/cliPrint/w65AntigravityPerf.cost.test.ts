import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAntigravityExternalSessionsContribution } from './externalSessions.js';

const tempDirs: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('W65-PLUGINS-P6 Antigravity performance cost contracts', () => {
    it('candidate index scan avoids O(N^2) full-result JSON.stringify per matched candidate', async () => {
        const home = await mkdtemp(join(tmpdir(), 'w65-agy-perf-'));
        tempDirs.push(home);
        const brainDir = join(home, '.gemini', 'antigravity-cli', 'brain');
        await mkdir(brainDir, { recursive: true });

        const count = 60;
        for (let i = 0; i < count; i += 1) {
            const convId = `alpha-conv-${String(i + 1).padStart(4, '0')}`;
            const logsDir = join(brainDir, convId, '.system_generated', 'logs');
            await mkdir(logsDir, { recursive: true });
            await writeFile(
                join(logsDir, 'transcript_full.jsonl'),
                JSON.stringify({ id: `m-${i}`, type: 'USER_INPUT', text: `alpha task ${i}` }) + '\n',
            );
        }

        const contribution = createAntigravityExternalSessionsContribution({ env: { HOME: home } });
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const result = await contribution.listCandidates({
            source: { kind: 'antigravityCliPrint' },
            searchTerm: 'alpha',
            maxItems: count,
            maxSerializedBytes: 512 * 1024,
            deadlineAtMs: Date.now() + 10_000,
            signal: new AbortController().signal,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.message);
        expect(result.value.candidates).toHaveLength(count);

        // On HEAD: candidate loop stringifies the full growing candidates array on every iteration (O(N^2)).
        // After: incremental byte accounting stringifies each candidate once (linear).
        const totalChars = stringifySpy.mock.results.reduce(
            (sum, entry) => sum + (typeof entry.value === 'string' ? entry.value.length : 0),
            0,
        );
        expect(totalChars).toBeLessThan(80_000);
    });
});
