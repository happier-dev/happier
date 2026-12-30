import { describe, expect, it, vi } from 'vitest';

describe('reading the current daemon’s service manager start limit', () => {
    const unit = 'happier-daemon.official.service';
    const failure = 'd9b373ed55a64feb8242e02dbe79a49c';
    const fields = { USER_UNIT: unit, _COMM: 'systemd', _UID: '1002', MESSAGE_ID: failure,
        UNIT_RESULT: 'start-limit-hit', __REALTIME_TIMESTAMP: '1798508460454278' };
    const env = { HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service' };
    const readCgroup = async () => `/user.slice/user-1002.slice/user@1002.service/app.slice/${unit}`;

    it('sends the newest structured manager timestamp for the actual user or system unit', async () => {
        const { readDaemonStartLimitReachedAt } = await import('./readDaemonStartLimitReachedAt');
        const userQuery = vi.fn(async () => ({ stdout: JSON.stringify(fields) }));
        expect(await readDaemonStartLimitReachedAt({ platform: 'linux', env, uid: 1002, readCgroup, run: userQuery }))
            .toBe(1798508460454);
        expect(userQuery).toHaveBeenCalledWith('journalctl',
            expect.arrayContaining(['--user', `USER_UNIT=${unit}`, '_UID=1002', 'UNIT_RESULT=start-limit-hit']), expect.any(Object));

        const systemQuery = vi.fn(async () => ({ stdout: JSON.stringify({ ...fields, USER_UNIT: undefined,
            UNIT: unit, _UID: '0', _PID: '1' }) }));
        expect(await readDaemonStartLimitReachedAt({ platform: 'linux', env, uid: 1002,
            readCgroup: async () => `/system.slice/${unit}`, run: systemQuery })).toBe(1798508460454);
        expect(systemQuery).toHaveBeenCalledWith('journalctl',
            expect.arrayContaining([`UNIT=${unit}`, '_PID=1']), expect.any(Object));
    });

    it('ignores another unit, exit failures, unreadable journals and a non-systemd launch', async () => {
        const { readDaemonStartLimitReachedAt } = await import('./readDaemonStartLimitReachedAt');
        const run = vi.fn<() => Promise<{stdout: string}>>();
        const input = { platform: 'linux', env, uid: 1002, readCgroup, run } as const;
        for (const patch of [{ USER_UNIT: 'other.service' }, { UNIT_RESULT: 'exit-code' }, { _UID: '0' }]) {
            run.mockResolvedValueOnce({ stdout: JSON.stringify({ ...fields, ...patch }) });
            expect(await readDaemonStartLimitReachedAt(input)).toBeUndefined();
        }
        run.mockRejectedValueOnce(new Error('journal unavailable'));
        expect(await readDaemonStartLimitReachedAt(input)).toBeUndefined();
        run.mockClear();
        expect(await readDaemonStartLimitReachedAt({ ...input, env: {} })).toBeUndefined();
        expect(await readDaemonStartLimitReachedAt({ ...input, platform: 'darwin' })).toBeUndefined();
        expect(await readDaemonStartLimitReachedAt({ ...input, platform: 'win32' })).toBeUndefined();
        expect(await readDaemonStartLimitReachedAt({ ...input, readCgroup: async () => '/session.scope' })).toBeUndefined();
        expect(run).not.toHaveBeenCalled();
    });
});
