import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createKeptSessionsStore, readKeptSessionActivity } from './keptSessions';

describe('kept native session records', () => {
    it('persists private records and only publishes a changed earliest notice', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-kept-sessions-'));
        try {
            const filename = join(directory, 'kept.json');
            const notices: Array<number | null> = [];
            const store = createKeptSessionsStore({ filename, initialDueAtMs: null, publishDueAtMs: (dueAt) => { notices.push(dueAt); } });
            const first = { agentId: 'claude', sourceKey: 'main', remoteSessionId: 'first', activityMs: 100, keptMs: 300, touchedMtimeMs: 299.5 };
            const second = { ...first, remoteSessionId: 'second', activityMs: 200, keptMs: 400, touchedMtimeMs: null };
            await store.change(async (records) => ({ records: [...records, first], dueAtMs: 250, value: undefined }));
            await store.change(async (records) => ({ records: [...records, second], dueAtMs: 250, value: undefined }));
            expect(notices).toEqual([250]);
            expect(JSON.parse(await readFile(filename, 'utf8'))).toMatchObject({ records: [first, second] });
            if (process.platform !== 'win32') expect((await stat(filename)).mode & 0o777).toBe(0o600);
            const restarted = createKeptSessionsStore({ filename, initialDueAtMs: 250, publishDueAtMs: (dueAt) => { notices.push(dueAt); } });
            await restarted.change(async (records) => ({ records: records.slice(1), dueAtMs: 350, value: undefined }));
            expect(await restarted.read()).toEqual([second]);
            expect(notices).toEqual([250, 350]);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('preserves the true activity for the exact touched time and expires a keep on new activity', () => {
        const record = { agentId: 'claude', sourceKey: 'main', remoteSessionId: 'first', activityMs: 100, keptMs: 300, touchedMtimeMs: 299.5 };
        expect(readKeptSessionActivity(record, 299.5)).toBe(100);
        expect(readKeptSessionActivity(record, 400)).toBeNull();
        const recordOnly = { ...record, touchedMtimeMs: null };
        expect(readKeptSessionActivity(recordOnly, 299)).toBe(100);
        expect(readKeptSessionActivity(recordOnly, 301)).toBeNull();
    });
});
