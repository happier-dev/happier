import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readlink } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createLinuxCensusReader, createLinuxPssReader } from './linux';
import { readLinuxProcFile } from './linuxProcfs';

function procStat(pid: number, cpu = 12, start = pid * 10) {
    return `${pid} (worker) ${['S', '1', '42', '42', '0', '42', ...Array(5).fill('0'), String(cpu), '8', ...Array(6).fill('0'), String(start), '4096', '3'].join(' ')}`;
}

describe('Linux proportional footprint', () => {
    it('measures requested process generations, including valid zero PSS, and omits inaccessible or recycled PIDs', async () => {
        let recycledReads = 0;
        const read = createLinuxPssReader({
            async readFile(path) {
                const match = /^\/proc\/(\d+)\/(stat|smaps_rollup)$/u.exec(path);
                if (!match) throw new Error('Unrequested procfs file');
                const pid = Number(match[1]);
                if (match[2] === 'stat') return procStat(pid, 12, pid * 10 + (pid === 44 ? recycledReads++ : 0));
                if (pid === 43) throw Object.assign(new Error('denied'), { code: 'EACCES' });
                return `Rss: 777 kB\nPss: ${pid === 45 ? 0 : 17} kB\nPss_Dirty: 3 kB\n`;
            },
        });
        const rows = [42, 43, 44, 45, 46].map(pid => ({
            pid, start: { startTimeMs: pid * 100, native: `linux-proc:${pid === 46 ? 1 : pid * 10}` },
        }));
        expect(await read(rows)).toEqual(new Map([[42, 17 * 1024], [45, 0]]));
    });
});

describe('Linux census freshness', () => {
    it.skipIf(process.platform !== 'linux')('drops a process reaped between procfs reads and still observes its sibling', async () => {
        const ending = spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        const sibling = spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        const endingClosed = once(ending, 'close');
        const siblingClosed = once(sibling, 'close');
        try {
            await Promise.all([once(ending, 'spawn'), once(sibling, 'spawn')]);
            const endingPid = ending.pid!;
            const siblingPid = sibling.pid!;
            const endingProc = `/proc/${endingPid}`;
            let finishCgroupRead!: () => void;
            const cgroupRead = new Promise<void>(resolve => { finishCgroupRead = resolve; });
            const read = createLinuxCensusReader({
                readdir,
                readlink,
                async readFile(path, encoding) {
                    if (path === `${endingProc}/cgroup`) {
                        return readLinuxProcFile(path, encoding).finally(finishCgroupRead);
                    }
                    if (path === `${endingProc}/cmdline`) {
                        await cgroupRead;
                        ending.stdin.end();
                        await endingClosed;
                    }
                    return readLinuxProcFile(path, encoding);
                },
            });
            const census = await read({
                pids: [endingPid, siblingPid], selfPid: process.pid,
                fields: ['cgroup', 'argv'], capturedAtMs: Date.now(),
            });
            if (census.status !== 'ok') throw new Error(`Census unavailable: ${census.reason}`);
            expect(census.rows.find(row => row.pid === siblingPid)?.argv).toEqual(['/bin/cat']);
            expect(census.rows.find(row => row.pid === endingPid)).toBeUndefined();
            expect(census.partial?.find(row => row.pid === endingPid)).toBeUndefined();
        } finally {
            ending.stdin.end();
            sibling.stdin.end();
            await Promise.allSettled([endingClosed, siblingClosed]);
        }
    });

    it('refreshes command, principal and generation evidence without retaining private fields across observations', async () => {
        const pids = [42, 100];
        const files = new Map<string, string | Buffer>();
        for (const pid of pids) {
            files.set(`/proc/${pid}/stat`, procStat(pid));
            files.set(`/proc/${pid}/status`, 'Uid:\t1000\n');
            files.set(`/proc/${pid}/cmdline`, 'worker\0argument\0');
            files.set(`/proc/${pid}/cgroup`, '0::/user.slice\n');
            files.set(`/proc/${pid}/environ`, 'SECRET=private\0HAPPIER_PROCESS_OWNER=owner\0HAPPIER_HOME_DIR=/home/user\0');
        }
        const auxv = Buffer.alloc(32);
        auxv.writeBigUInt64LE(6n, 0);
        auxv.writeBigUInt64LE(4096n, 8);
        files.set('/proc/self/auxv', auxv);
        const reads = new Map<string, number>();
        const denied = new Set<string>();
        const reader = createLinuxCensusReader({
            async readFile(path) {
                reads.set(path, (reads.get(path) ?? 0) + 1);
                if (denied.has(path)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
                const value = files.get(path);
                if (value === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                return value;
            },
            async readdir() { return pids.map(String); },
            async readlink(path) { reads.set(path, (reads.get(path) ?? 0) + 1); return path.endsWith('/exe') ? '/usr/bin/worker' : '/work'; },
        });
        const input = { selfPid: 42, capturedAtMs: 1000, logicalCpus: 4 };
        const first = await reader(input);
        if (first.status !== 'ok') throw new Error('Initial fixture unavailable');
        const second = await reader({ ...input, capturedAtMs: 2000 });
        expect(second).toEqual({ ...first, capturedAtMs: 2000 });
        expect(reads.get('/proc/100/stat')).toBe(2);
        expect(reads.get('/proc/100/status')).toBe(2);
        expect(reads.get('/proc/100/environ')).toBe(2);
        expect(reads.get('/proc/100/cmdline')).toBe(2);
        expect(reads.get('/proc/100/cgroup')).toBe(2);
        expect(reads.get('/proc/100/cwd')).toBe(2);
        expect(reads.get('/proc/100/exe')).toBe(2);
        denied.add('/proc/100/cgroup');
        const deniedCgroup = await reader({ ...input, fields: ['cgroup'] });
        expect(deniedCgroup.status === 'ok' && deniedCgroup.partial).toContainEqual({ pid: 100, missing: ['cgroup'] });
        denied.clear();
        files.set('/proc/100/cgroup', '11:memory:/docker/container\n10:cpu,cpuacct:/docker/container\n');
        const unsupportedCgroup = await reader({ ...input, fields: ['cgroup'] });
        expect(unsupportedCgroup.status === 'ok' && unsupportedCgroup.rows.find(row => row.pid === 100)?.cgroup).toBeUndefined();
        expect(unsupportedCgroup.status === 'ok' ? unsupportedCgroup.partial ?? [] : []).toContainEqual({ pid: 100, missing: ['cgroup'] });
        const identityOnly = await reader({ ...input, fields: [] });
        expect(identityOnly.status === 'ok' && identityOnly.partial?.some(row => row.missing.includes('cgroup'))).not.toBe(true);
        files.delete('/proc/100/cgroup');
        files.delete('/proc/100/cmdline');
        const vanishedDuringEnrichment = await reader({ ...input, fields: ['cgroup', 'argv'] });
        if (vanishedDuringEnrichment.status !== 'ok') throw new Error('Remaining census unavailable');
        expect(vanishedDuringEnrichment.rows.some(row => row.pid === 100)).toBe(false);
        expect(vanishedDuringEnrichment.partial ?? []).not.toContainEqual(expect.objectContaining({ pid: 100 }));
        files.set('/proc/100/cgroup', '0::/user.slice\n');
        expect(first.status === 'ok' && first.rows.find(row => row.pid === 100)).toMatchObject({
            ownerTag: 'owner', ownershipEnvironment: { HAPPIER_HOME_DIR: '/home/user' },
        });
        expect(first.status === 'ok' && first.rows.find(row => row.pid === 100)?.ownershipEnvironment).not.toHaveProperty('SECRET');
        const selected = { ...input, pids: [42, 100] };
        files.set('/proc/100/environ', 'SECRET=changed-private\0HAPPIER_PROCESS_OWNER=new-owner\0HAPPIER_HOME_DIR= /new/home \0');
        files.set('/proc/100/cmdline', 'new-worker\0');
        const commandChanged = await reader(selected);
        expect(commandChanged.status === 'ok' && commandChanged.rows.find(row => row.pid === 100)).toMatchObject({
            argv: ['new-worker'], ownerTag: 'new-owner', ownershipEnvironment: { HAPPIER_HOME_DIR: '/new/home' },
        });
        if (commandChanged.status !== 'ok') throw new Error('Command fixture unavailable');
        denied.add('/proc/100/status');
        const unreadable = await reader(selected);
        if (unreadable.status !== 'ok') throw new Error('Unreadable-principal fixture unavailable');
        const unknownPrincipal = unreadable.rows.find(row => row.pid === 100)!;
        expect(unknownPrincipal.principal).toBeNull();
        expect(unknownPrincipal.argv).toBeUndefined();
        expect(unknownPrincipal.ownershipEnvironment).toBeUndefined();
        expect(unreadable.partial).toContainEqual({ pid: 100, missing: ['status'] });
        denied.clear();
        files.delete('/proc/100/status');
        const vanishedStatus = await reader(selected);
        expect(vanishedStatus.status === 'ok' && vanishedStatus.rows.some(row => row.pid === 100)).toBe(false);
        files.set('/proc/100/status', 'Uid:\t1000\n');
        files.set('/proc/100/environ', 'SECRET=still-private\0');
        const environmentRemoved = await reader(selected);
        if (environmentRemoved.status !== 'ok') throw new Error('Environment fixture unavailable');
        const withoutEnvironment = environmentRemoved.rows.find(row => row.pid === 100)!;
        expect(withoutEnvironment.ownerTag).toBeUndefined();
        expect(withoutEnvironment.ownershipEnvironment).toBeUndefined();
        files.set('/proc/100/status', 'Uid:\t2000\n');
        const principalChanged = await reader(selected);
        if (principalChanged.status !== 'ok') throw new Error('Principal fixture unavailable');
        const foreign = principalChanged.rows.find(row => row.pid === 100)!;
        expect(foreign.principal?.value).toBe('2000');
        expect(foreign.argv).toBeUndefined();
        expect(foreign.cwd).toBeUndefined();
        expect(foreign.executablePath).toBeUndefined();
        files.set('/proc/100/status', 'Uid:\t1000\n');
        files.set('/proc/100/stat', procStat(100, 0, 9999));
        const generationChanged = await reader(selected);
        if (generationChanged.status !== 'ok') throw new Error('Generation fixture unavailable');
        const recycled = generationChanged.rows.find(row => row.pid === 100)!;
        expect(recycled.start.native).toBe('linux-proc:9999');
        expect(recycled.cpuTimeUs).toBe(80000);
        const identity = await reader({ ...selected, fields: [] });
        expect(identity.status === 'ok' && identity.rows.find(row => row.pid === 100)).toMatchObject({ memory: null, cpuTimeUs: null });
        expect(identity.status === 'ok' && identity.rows.find(row => row.pid === 100)?.argv).toBeUndefined();
        const fullAgain = await reader(selected);
        expect(fullAgain.status === 'ok' && fullAgain.rows.find(row => row.pid === 100)).toMatchObject({ memory: { bytes: 12288 }, cpuTimeUs: 80000, argv: ['new-worker'] });
        files.delete('/proc/100/stat');
        const gone = await reader(selected);
        expect(gone.status === 'ok' && gone.rows.some(row => row.pid === 100)).toBe(false);
    });

    it('reads only the target PID subtree for targeted descendant census and bounds full-host /proc read concurrency', async () => {
        const selfPid = 42;
        const targetPid = 500;
        const childPid = 501;
        const unrelatedPids = Array.from({ length: 200 }, (_, index) => 1000 + index);
        const allPids = [selfPid, targetPid, childPid, ...unrelatedPids];
        const readPids = new Set<number>();
        let inFlightStatReads = 0;
        let maxInFlightStatReads = 0;
        const reader = createLinuxCensusReader({
            async readdir(path) {
                if (path === '/proc') return allPids.map(String);
                if (path === `/proc/${targetPid}/task`) return [String(targetPid)];
                if (path === `/proc/${childPid}/task`) return [String(childPid)];
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
            async readlink() { return '/work'; },
            async readFile(path) {
                const match = /^\/proc\/(\d+)\//u.exec(path);
                const pid = match ? Number(match[1]) : 0;
                if (pid > 0) readPids.add(pid);
                if (path === `/proc/${targetPid}/task/${targetPid}/children`) return `${childPid}\n`;
                if (path === `/proc/${childPid}/task/${childPid}/children`) return '';
                if (path.endsWith('/stat')) {
                    inFlightStatReads += 1;
                    maxInFlightStatReads = Math.max(maxInFlightStatReads, inFlightStatReads);
                    await new Promise(resolve => setImmediate(resolve));
                    inFlightStatReads -= 1;
                    return procStat(pid);
                }
                if (path.endsWith('/status')) return 'Uid:\t1000\n';
                if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                if (path.endsWith('/cmdline')) return 'proc\0';
                if (path.endsWith('/environ')) return '';
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
        });
        const targeted = await reader({
            selfPid,
            pids: [targetPid],
            includeDescendants: true,
            capturedAtMs: 1_000,
            logicalCpus: 4,
            fields: ['ownershipEnvironment', 'cgroup'],
        });
        expect(targeted.status).toBe('ok');
        if (targeted.status !== 'ok') throw new Error('expected ok');
        expect(targeted.rows.map(row => row.pid).sort((a, b) => a - b)).toEqual([selfPid, targetPid, childPid]);
        // Cost contract: zero unrelated host PIDs touched.
        expect([...readPids].filter(pid => pid >= 1000)).toEqual([]);

        // Full-host scan bounds concurrent /proc reads instead of launching unbounded Promise.all.
        maxInFlightStatReads = 0;
        const full = await reader({
            selfPid,
            capturedAtMs: 2_000,
            logicalCpus: 4,
            fields: [],
        });
        expect(full.status).toBe('ok');
        if (full.status !== 'ok') throw new Error('expected ok');
        expect(full.rows).toHaveLength(allPids.length);
        expect(maxInFlightStatReads).toBeGreaterThan(1);
        expect(maxInFlightStatReads).toBeLessThanOrEqual(64);
    });

    it('still reads cgroup under own_principal scope when selfUid is unavailable', async () => {
        const reader = createLinuxCensusReader({
            async readdir() { return ['42', '100']; },
            async readlink() { return '/work'; },
            async readFile(path) {
                if (path === '/proc/42/status') throw Object.assign(new Error('denied'), { code: 'EACCES' });
                if (path === '/proc/100/status') return 'Uid:\t2000\n';
                if (path === '/proc/42/stat') return procStat(42);
                if (path === '/proc/100/stat') return procStat(100);
                if (path.endsWith('/cgroup')) return '0::/user.slice\n';
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
        });
        const result = await reader({
            selfPid: 42,
            scope: 'own_principal',
            capturedAtMs: 1_000,
            logicalCpus: 4,
            fields: ['cgroup'],
        });
        expect(result.status).toBe('ok');
        if (result.status !== 'ok') throw new Error('expected ok');
        expect(result.rows.find(row => row.pid === 100)?.cgroup).toBe('/user.slice');
    });

    it('pre-filters /proc/<pid> by allowedUids via lstatSync before reading procfs files while preserving selfUid, member UIDs, and setsid survivors', async () => {
        const selfPid = 42;
        const setsidSurvivorPid = 500;
        const memberPid = 501;
        const sharedAgentPid = 502;
        const vanishedPid = 503;
        const deniedPid = 504;
        const unrelatedPids = Array.from({ length: 200 }, (_, index) => 2000 + index);
        const allPids = [selfPid, setsidSurvivorPid, memberPid, sharedAgentPid, vanishedPid, deniedPid, ...unrelatedPids];
        const uidByPid = new Map<number, number>([
            [selfPid, 1000],
            [setsidSurvivorPid, 1000],
            [memberPid, 2401],
            [sharedAgentPid, 998],
            ...unrelatedPids.map((pid, index): [number, number] => [pid, index % 2 === 0 ? 0 : 3000]),
        ]);
        const readFiles: string[] = [];
        const readLinks: string[] = [];
        const lstatCalls: number[] = [];

        const reader = createLinuxCensusReader({
            async readdir() { return allPids.map(String); },
            lstatSync(path) {
                const pid = Number(path.split('/')[2]);
                lstatCalls.push(pid);
                if (pid === vanishedPid) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                if (pid === deniedPid) throw Object.assign(new Error('denied'), { code: 'EACCES' });
                const uid = uidByPid.get(pid);
                if (uid === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                return { uid };
            },
            async readlink(path) {
                readLinks.push(path);
                return '/work';
            },
            async readFile(path) {
                readFiles.push(path);
                const match = /^\/proc\/(\d+)\//u.exec(path);
                const pid = match ? Number(match[1]) : 0;
                const uid = uidByPid.get(pid);
                if (uid === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                if (path.endsWith('/stat')) return procStat(pid);
                if (path.endsWith('/status')) return `Uid:\t${uid}\n`;
                if (path.endsWith('/cgroup')) return `0::/user.slice/pid-${pid}\n`;
                if (path.endsWith('/environ')) {
                    if (pid === setsidSurvivorPid) return 'HAPPIER_PROCESS_OWNER=v1.scope.terminal.t1\0';
                    return '';
                }
                if (path.endsWith('/cmdline')) return 'proc\0';
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
        });

        const filtered = await reader({
            selfPid,
            scope: 'all',
            capturedAtMs: 1_000,
            logicalCpus: 4,
            fields: ['cgroup', 'ownershipEnvironment'],
            allowedUids: new Set([1000, 2401, 998]),
        });
        expect(filtered.status).toBe('ok');
        if (filtered.status !== 'ok') throw new Error('expected ok');
        expect(filtered.rows.map(row => row.pid).sort((a, b) => a - b)).toEqual([
            selfPid, setsidSurvivorPid, memberPid, sharedAgentPid,
        ]);
        expect(filtered.rows.find(row => row.pid === setsidSurvivorPid)).toMatchObject({
            ownerTag: 'v1.scope.terminal.t1',
            cgroup: '/user.slice/pid-500',
        });
        expect(filtered.rows.find(row => row.pid === memberPid)).toMatchObject({
            principal: { kind: 'uid', value: '2401' },
            cgroup: '/user.slice/pid-501',
        });
        expect(filtered.rows.find(row => row.pid === sharedAgentPid)).toMatchObject({
            principal: { kind: 'uid', value: '998' },
            cgroup: '/user.slice/pid-502',
        });
        // Cost contract: zero procfs file reads for unrelated host UIDs or ENOENT/EACCES races.
        expect(readFiles.filter(path => {
            const match = /^\/proc\/(\d+)\//u.exec(path);
            const pid = match ? Number(match[1]) : 0;
            return pid >= 2000 || pid === vanishedPid || pid === deniedPid;
        })).toEqual([]);
        // Minimal field projection: zero cmdline/cwd/exe/auxv reads.
        expect(readFiles.filter(path => path.endsWith('/cmdline') || path.endsWith('/auxv'))).toEqual([]);
        expect(readLinks).toEqual([]);
        expect(lstatCalls.length).toBeGreaterThanOrEqual(unrelatedPids.length);

        // Fail-open when allowedUids is undefined: all live host PIDs are still observed.
        readFiles.length = 0;
        const unfiltered = await reader({
            selfPid,
            scope: 'all',
            capturedAtMs: 2_000,
            logicalCpus: 4,
            fields: [],
        });
        expect(unfiltered.status).toBe('ok');
        if (unfiltered.status !== 'ok') throw new Error('expected ok');
        expect(unfiltered.rows).toHaveLength(4 + unrelatedPids.length);
    });

    it('uses chunked setImmediate-yielding readFileSync, skips status when non-root lstatSync UID is known, respects cwdPids, and handles ENOENT/EACCES races', async () => {
        const selfPid = 42;
        const listenerPid = 500;
        const setsidSurvivorPid = 501;
        const memberPid = 502;
        const vanishedStatPid = 503;
        const deniedCgroupPid = 504;
        const extraOwnPids = Array.from({ length: 140 }, (_, index) => 600 + index);
        const unrelatedPids = Array.from({ length: 50 }, (_, index) => 3000 + index);
        const allPids = [
            selfPid, listenerPid, setsidSurvivorPid, memberPid,
            vanishedStatPid, deniedCgroupPid, ...extraOwnPids, ...unrelatedPids,
        ];
        const uidByPid = new Map<number, number>([
            [selfPid, 1000],
            [listenerPid, 1000],
            [setsidSurvivorPid, 1000],
            [memberPid, 2401],
            [vanishedStatPid, 1000],
            [deniedCgroupPid, 1000],
            ...extraOwnPids.map((pid): [number, number] => [pid, 1000]),
            ...unrelatedPids.map((pid): [number, number] => [pid, 0]),
        ]);
        const asyncReads: string[] = [];
        const syncReads: string[] = [];
        const syncLinks: string[] = [];
        let immediateYields = 0;
        let stopCountingYields = false;
        const scheduleYieldProbe = () => {
            if (stopCountingYields) return;
            setImmediate(() => {
                if (stopCountingYields) return;
                immediateYields += 1;
                scheduleYieldProbe();
            });
        };

        const reader = createLinuxCensusReader({
            async readdir() { return allPids.map(String); },
            lstatSync(path) {
                const pid = Number(path.split('/')[2]);
                const uid = uidByPid.get(pid);
                if (uid === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                return { uid };
            },
            async readFile(path) {
                asyncReads.push(path);
                if (path === `/proc/${selfPid}/status`) return 'Uid:\t1000\n';
                throw Object.assign(new Error(`unexpected async readFile(${path})`), { code: 'ENOENT' });
            },
            async readlink(path) {
                throw Object.assign(new Error(`unexpected async readlink(${path})`), { code: 'ENOENT' });
            },
            readFileSync(path, encoding) {
                syncReads.push(path);
                const match = /^\/proc\/(\d+)\//u.exec(path);
                const pid = match ? Number(match[1]) : 0;
                if (pid === vanishedStatPid && path.endsWith('/stat')) {
                    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                }
                if (pid === deniedCgroupPid && path.endsWith('/cgroup')) {
                    throw Object.assign(new Error('denied'), { code: 'EACCES' });
                }
                if (path.endsWith('/stat')) return procStat(pid);
                if (path.endsWith('/status')) return `Uid:\t${uidByPid.get(pid) ?? 1000}\n`;
                if (path.endsWith('/cgroup')) return `0::/user.slice/pid-${pid}\n`;
                if (path.endsWith('/environ')) {
                    const content = pid === setsidSurvivorPid
                        ? 'SECRET=abc\0HAPPIER_PROCESS_OWNER=v1.scope.terminal.t1\0HAPPIER_HOME_DIR=/home/h\0'
                        : 'PATH=/usr/bin\0HOME=/home/user\0';
                    return encoding === 'utf8' ? content : Buffer.from(content, 'utf8');
                }
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
            readlinkSync(path) {
                syncLinks.push(path);
                return '/workspace/app';
            },
        });

        scheduleYieldProbe();
        const result = await reader({
            selfPid,
            scope: 'all',
            capturedAtMs: 5_000,
            logicalCpus: 4,
            fields: ['cgroup', 'ownershipEnvironment'],
            allowedUids: new Set([1000, 2401]),
            cwdPids: [listenerPid],
        });
        stopCountingYields = true;

        expect(result.status).toBe('ok');
        if (result.status !== 'ok') throw new Error('expected ok');
        expect(result.rows.some(row => row.pid === vanishedStatPid)).toBe(false);
        expect(result.rows.find(row => row.pid === setsidSurvivorPid)).toMatchObject({
            ownerTag: 'v1.scope.terminal.t1',
            ownershipEnvironment: { HAPPIER_HOME_DIR: '/home/h' },
            cgroup: `/user.slice/pid-${setsidSurvivorPid}`,
        });
        expect(result.rows.find(row => row.pid === memberPid)).toMatchObject({
            principal: { kind: 'uid', value: '2401' },
            cgroup: `/user.slice/pid-${memberPid}`,
        });
        expect(result.rows.find(row => row.pid === listenerPid)?.cwd).toBe('/workspace/app');
        expect(result.rows.find(row => row.pid === setsidSurvivorPid)?.cwd).toBeUndefined();
        expect(result.partial).toContainEqual({ pid: deniedCgroupPid, missing: ['cgroup'] });

        // Zero async readFile calls for per-PID procfs data (at most selfStatus fallback if needed).
        expect(asyncReads.filter(path => path !== `/proc/${selfPid}/status`)).toEqual([]);
        // Zero /status reads for non-self PIDs whose non-root UID was established by lstatSync.
        expect(syncReads.filter(path => path.endsWith('/status') && path !== `/proc/${selfPid}/status`)).toEqual([]);
        // Only listenerPid gets /cwd readlink.
        expect(syncLinks).toEqual([`/proc/${listenerPid}/cwd`]);
        // 145 PIDs across chunked sync reads must yield to the event loop via setImmediate.
        expect(immediateYields).toBeGreaterThanOrEqual(2);
    });

    it('chunks allowedUids lstatSync pre-filtering across event-loop yields and skips /status for non-root PIDs on full-host readRowSync scans', async () => {
        const selfPid = 42;
        const nonRootPids = Array.from({ length: 240 }, (_, index) => 1000 + index);
        const rootNonDumpablePid = 900;
        const allPids = [selfPid, rootNonDumpablePid, ...nonRootPids];
        const uidByPid = new Map<number, number>([
            [selfPid, 1000],
            [rootNonDumpablePid, 0],
            ...nonRootPids.map((pid): [number, number] => [pid, 2000 + (pid % 5)]),
        ]);
        const syncReads: string[] = [];
        let preFilterYields = 0;
        let stopPreFilterProbe = false;
        const schedulePreFilterProbe = () => {
            if (stopPreFilterProbe) return;
            setImmediate(() => {
                if (stopPreFilterProbe) return;
                preFilterYields += 1;
                schedulePreFilterProbe();
            });
        };

        const reader = createLinuxCensusReader({
            async readdir() { return allPids.map(String); },
            lstatSync(path) {
                const pid = Number(path.split('/')[2]);
                const uid = uidByPid.get(pid);
                if (uid === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
                return { uid };
            },
            async readlink() { return '/work'; },
            async readFile(path) {
                if (path === `/proc/${selfPid}/status`) return 'Uid:\t1000\n';
                throw Object.assign(new Error('unexpected async read'), { code: 'ENOENT' });
            },
            readFileSync(path) {
                syncReads.push(path);
                const match = /^\/proc\/(\d+)\//u.exec(path);
                const pid = match ? Number(match[1]) : 0;
                if (path.endsWith('/stat')) return procStat(pid);
                if (path.endsWith('/status')) {
                    // Non-dumpable process owned by root on procfs dir, actual UID 1000 in /status.
                    if (pid === rootNonDumpablePid) return 'Uid:\t1000\n';
                    return `Uid:\t${uidByPid.get(pid) ?? 1000}\n`;
                }
                throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            },
        });

        // (1) allowedUids lstatSync pre-filter over 242 PIDs must yield across chunks
        // instead of blocking the event loop in one synchronous filter pass, while
        // still reading zero procfs files for filtered-out UIDs.
        schedulePreFilterProbe();
        const filtered = await reader({
            selfPid,
            scope: 'all',
            capturedAtMs: 6_000,
            logicalCpus: 4,
            fields: [],
            allowedUids: new Set([1000]),
        });
        stopPreFilterProbe = true;
        expect(filtered.status).toBe('ok');
        if (filtered.status !== 'ok') throw new Error('expected ok');
        expect(filtered.rows.map(row => row.pid)).toEqual([selfPid]);
        expect(syncReads.filter(path => !path.startsWith(`/proc/${selfPid}/`))).toEqual([]);
        expect(preFilterYields).toBeGreaterThanOrEqual(4);

        // (2) Unfiltered full-host sync scan with lstatSync must skip /proc/<pid>/status
        // for all non-root PIDs while still falling back to /status for uid === 0.
        syncReads.length = 0;
        const full = await reader({
            selfPid,
            scope: 'all',
            capturedAtMs: 7_000,
            logicalCpus: 4,
            fields: [],
        });
        expect(full.status).toBe('ok');
        if (full.status !== 'ok') throw new Error('expected ok');
        expect(full.rows).toHaveLength(allPids.length);
        expect(full.rows.find(row => row.pid === rootNonDumpablePid)?.principal).toEqual({ kind: 'uid', value: '1000' });
        expect(full.rows.find(row => row.pid === nonRootPids[0])?.principal).toEqual({ kind: 'uid', value: '2000' });
        expect(syncReads.filter(path => path.endsWith('/status') && path !== `/proc/${selfPid}/status`)).toEqual([
            `/proc/${rootNonDumpablePid}/status`,
        ]);
    });
});
