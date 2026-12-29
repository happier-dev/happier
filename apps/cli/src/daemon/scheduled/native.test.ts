import { userInfo } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

const { cronProgramMissing } = vi.hoisted(() => ({ cronProgramMissing: { value: false } }));
const spool = '/var/spool/cron/crontabs';
const spoolFile = () => `${spool}/${userInfo().username}`;
const denied = () => Object.assign(new Error('Permission denied'), { code: 'EACCES' });

vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    const statSync = ((path, options) => {
        if (path === spoolFile()) throw denied();
        return actual.statSync(path, options);
    }) as typeof actual.statSync;
    return { ...actual, statSync };
});

// Only OS file/process boundaries are replaced. The process completion helper,
// native reader and all schedule parsers run through their production path.
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    const directory = await actual.stat('.');
    return { ...actual,
        stat: async (path: string) => path === spool ? directory : actual.stat(path),
        access: async (path: string, mode: number) => {
            if (path === spool) throw denied();
            return actual.access(path, mode);
        },
        readFile: async () => '17 * * * * root TOKEN=secret echo private',
        readdir: async () => { throw Object.assign(new Error('private OS detail'), { code: 'EACCES' }); },
    };
});
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, execFile: (command: string, args: string[], _options: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void) => {
        const child = new actual.ChildProcess();
        const absent = command === 'crontab';
        queueMicrotask(() => {
            if (absent && cronProgramMissing.value) {
                callback(Object.assign(new Error('spawn crontab ENOENT'), { code: 'ENOENT' }), '', '');
                child.emit('close', -2, null);
                return;
            }
            const stdout = args[0] === 'list-timers' ? '[{"unit":"daily.timer","next":null,"last":0}]'
                : 'TimersCalendar={ OnCalendar=*-*-* 00:00:00 ; next_elapse=never }\nId=daily.timer\n';
            callback(absent ? Object.assign(new Error('not installed'), { code: 1, stderr: 'no crontab for test\n' }) : null,
                absent ? '' : stdout, absent ? 'no crontab for test\n' : '');
            child.emit('exit', absent ? 1 : 0, null);
            child.emit('close', absent ? 1 : 0, null);
        });
        return child;
    } };
});

import { readNativeScheduledSources } from './native';
import { createScheduledObservation } from './observation';

describe.skipIf(process.platform !== 'linux')('native scheduled source isolation', () => {
    it.each([false, true])('reports no user cron jobs behind a protected spool (program missing: %s)', async (missing) => {
        // Observed on an ordinary Debian account: the spool directory can be
        // stat'ed, the user's file cannot, and crontab -l reports an empty table.
        cronProgramMissing.value = missing;
        const observation = createScheduledObservation();
        try {
            const request = { serverId: 'home', machineId: 'machine', pageSize: 10 };
            await observation.list(request);
            const snapshot = await observation.list(request);
            expect(snapshot.kind).toBe('snapshot');
            expect(snapshot.kind === 'snapshot' && snapshot.sources.find(source => source.source === 'cron:user'))
                .toEqual({ source: 'cron:user', kind: 'available', totalJobs: 0, jobs: [] });
        } finally {
            observation.dispose();
            cronProgramMissing.value = false;
        }
    });

    it('settles unreadable cron.d separately from valid cron, absent user crontab and systemd timers', async () => {
        const sources = await readNativeScheduledSources();
        expect(sources).toEqual([
            { source: 'cron:/etc/crontab', kind: 'available', jobs: [
                { id: '/etc/crontab:1', name: 'root', schedule: '17 * * * *' },
            ] },
            { source: 'cron:/etc/cron.d', kind: 'unavailable', reason: 'native_EACCES' },
            { source: 'cron:user', kind: 'available', jobs: [] },
            { source: 'systemd:timers', kind: 'available', jobs: [
                { id: 'daily.timer', name: 'daily.timer', schedule: 'OnCalendar=*-*-* 00:00:00' },
            ] },
        ]);
        expect(JSON.stringify(sources)).not.toMatch(/secret|private|next_elapse/);
    });
});
