import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { buildServiceCommandEnv } from '@happier-dev/cli-common/service';
import { z } from 'zod/mini';

import { resolveDaemonStartupSourceFromEnv } from '../ownership/daemonOwnershipMetadata';
import { readUnifiedProcessCgroupRelativePath } from '../platform/linux/readUnifiedProcessCgroupRelativePath';

const UNIT_FAILED_MESSAGE_ID = 'd9b373ed55a64feb8242e02dbe79a49c';
const JournalRecord = z.object({
    __REALTIME_TIMESTAMP: z.string(),
    _COMM: z.literal('systemd'),
    _UID: z.string(),
    _PID: z.optional(z.string()),
    UNIT: z.optional(z.string()),
    USER_UNIT: z.optional(z.string()),
    MESSAGE_ID: z.literal(UNIT_FAILED_MESSAGE_ID),
    UNIT_RESULT: z.literal('start-limit-hit'),
});

export async function readDaemonStartLimitReachedAt(native: Readonly<{
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    uid?: number;
    readCgroup?: () => Promise<string | null>;
    run?: (...args: Parameters<typeof execFileWithDeadline>) => Promise<{ stdout: string | Buffer }>;
}> = {}): Promise<number | undefined> {
    const { platform = process.platform, env = process.env, uid = process.getuid?.(),
        readCgroup = () => readUnifiedProcessCgroupRelativePath(process.pid, '/proc'),
        run = execFileWithDeadline } = native;
    if (platform !== 'linux' || resolveDaemonStartupSourceFromEnv(env) !== 'background-service' || uid === undefined) return;
    try {
        const cgroup = await readCgroup();
        const parts = cgroup?.split('/');
        const unit = parts?.at(-1);
        if (!unit?.endsWith('.service')) return;
        const user = parts?.includes(`user@${uid}.service`) === true;
        if (unit === `user@${uid}.service`) return;

        // Query the manager's own structured failure, not the unit's output or an exit count.
        const args = [
            ...(user ? ['--user', `USER_UNIT=${unit}`, `_UID=${uid}`] : [`UNIT=${unit}`, '_UID=0', '_PID=1']),
            '_COMM=systemd', `MESSAGE_ID=${UNIT_FAILED_MESSAGE_ID}`, 'UNIT_RESULT=start-limit-hit',
            '--no-pager', '--lines=1', '--output=json',
            '--output-fields=__REALTIME_TIMESTAMP,_COMM,_UID,_PID,UNIT,USER_UNIT,MESSAGE_ID,UNIT_RESULT',
        ];
        const { stdout } = await run('journalctl', args,
            { encoding: 'utf8', env: buildServiceCommandEnv({ cmd: 'journalctl', args, env, uid }) });
        if (!String(stdout).trim()) return;
        const record = JournalRecord.safeParse(JSON.parse(String(stdout)));
        if (!record.success) return;
        const entry = record.data;
        if (user ? entry.USER_UNIT !== unit || entry._UID !== String(uid)
            : entry.UNIT !== unit || entry._UID !== '0' || entry._PID !== '1') return;
        const microseconds = Number(entry.__REALTIME_TIMESTAMP);
        if (Number.isSafeInteger(microseconds) && microseconds > 0) return Math.floor(microseconds / 1_000);
    } catch {
        // Systems can deny journal access or retain no record. The daemon still connects.
    }
    return undefined;
}
