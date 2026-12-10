import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { LocalHistorySource } from './inventory';
import { createLocalHistoryService } from './localHistoryService';

const dayMs = 86_400_000;

describe('Local History native keep', () => {
    it('checks only due locators after restart and drops a keep after native activity', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
        const logPath = join(directory, 'session.jsonl');
        try {
            const old = new Date('2025-01-01T00:00:00.000Z');
            const initial = old.getTime() + 90 * dayMs;
            let time = initial;
            let sourceAvailable = true;
            await writeFile(logPath, '{"fixture":true}\n');
            await utimes(logPath, old, old);
            const notices: Array<number | null> = [];
            const source: LocalHistorySource = {
                key: { agentId: 'fixture', sourceKey: 'native' }, label: 'Fixture', storage: 'files',
                async listMetadata() { throw new Error('Keep and due do not enumerate the source'); },
                async describe(candidates, _signal, includeCompanions) {
                    expect(includeCompanions).toBe(false);
                    expect(candidates).toEqual([{ remoteSessionId: 'session', linkData: { project: 'fixture' } }]);
                    const current = await stat(logPath);
                    return [{
                        remoteSessionId: 'session', exists: true, paths: [logPath],
                        mtimeMs: current.mtimeMs, sizeBytes: current.size, subagentTranscripts: null,
                    }];
                },
                retention: {
                    async read() {
                        return { currentDays: 30, never: false, defaultDays: 30, minDays: 1, neverDays: 36500, presets: [30, 90], writable: true };
                    },
                },
                async keep() {
                    const before = await stat(logPath);
                    await utimes(logPath, before.atime, new Date(time));
                    return { activityMs: before.mtimeMs, touchedMtimeMs: (await stat(logPath)).mtimeMs, linkData: { project: 'fixture' } };
                },
            };
            const deps = {
                machineId: 'machine', activeServerDir: directory, now: () => time,
                discover: async () => sourceAvailable ? [source] : [],
                publishKeptDueAtMs: async (notice: number | null) => { notices.push(notice); },
            };
            const service = createLocalHistoryService(deps);
            expect(await service.keep({ items: [{ source: source.key, remoteSessionId: 'session' }] })).toEqual({ changed: 1 });
            expect(await readFile(logPath, 'utf8')).toBe('{"fixture":true}\n');
            const expectedNotice = initial + 23 * dayMs;
            expect(notices).toEqual([expectedNotice]);
            const restarted = createLocalHistoryService({ ...deps, initialKeptDueAtMs: expectedNotice });
            expect(await restarted.due()).toEqual({ rows: [] });
            time = expectedNotice;
            sourceAvailable = false;
            expect(await restarted.due()).toEqual({ rows: [] });
            expect((await restarted.status({})).keptDueAtMs).toBe(expectedNotice);
            sourceAvailable = true;
            expect((await restarted.status({})).keptDueAtMs).toBe(expectedNotice);
            expect(await restarted.due()).toMatchObject({ rows: [{
                remoteSessionId: 'session', kept: true, updatedAtMs: old.getTime(), leavesAtMs: initial + 30 * dayMs,
            }] });
            await utimes(logPath, new Date(time), new Date(time));
            expect(await restarted.due()).toEqual({ rows: [] });
            expect(notices).toEqual([expectedNotice, null]);
        } finally {
            await rm(directory, { force: true, recursive: true });
        }
    });
});
