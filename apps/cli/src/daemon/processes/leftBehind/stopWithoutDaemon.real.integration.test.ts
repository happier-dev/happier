import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { createTestTempDirectory } from '../../../../../../scripts/testing/process/temporaryDirectories.mjs';

import { projectPath } from '@/projectPath';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { readProcessCensus, type ProcessStartIdentity } from '@/processes/census/processCensus';
import { formatProcessOwnerTag, PROCESS_OWNER_ENV_KEY, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { readTestProcessPid, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { listHappierProcessRoots, readProcessOwnershipBootTimeMs } from '../roots/listHappierProcessRoots';
import { createLeftBehindPass } from './leftBehindPass';

let cleanupTargets: Array<{ pid: number; start?: ProcessStartIdentity }> = [];
let home: ReturnType<typeof createTestTempDirectory> | undefined;
const children: ChildProcess[] = [];

afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (cleanupTargets.length) await terminateProcessTree({ targets: cleanupTargets, tree: true, graceMs: 300 });
    await Promise.all(cleanupTargets.map(target => waitForProcessExit(target.pid)));
    cleanupTargets = [];
    home?.cleanup();
    home = undefined;
});

/**
 * The observed ADS c5 remainder: the daemon-launched Session host carries the
 * Home's daemon tag, its Agent starts a detached grandchild (own session and
 * process group), and the host dies with the daemon, reparenting the grandchild.
 */
async function leaveDaemonTaggedRemainder(happierHomeDir: string) {
    const ownerTag = formatProcessOwnerTag({ happierHomeDir, owner: { kind: 'happier' } });
    const host = spawnInlineNodeTestProcess([
        'const { spawn } = require("node:child_process");',
        'spawn(process.execPath, ["-e", "console.log(String(process.pid)); setInterval(() => {}, 1000)"],',
        '  { detached: true, stdio: ["ignore", "inherit", "ignore"] });',
        'setInterval(() => {}, 1000);',
    ].join('\n'), { env: { ...process.env, [PROCESS_OWNER_ENV_KEY]: ownerTag }, stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(host);
    if (!host.pid) throw new Error('Session host fixture did not spawn');
    const grandchildPid = await readTestProcessPid(host, { timeoutMs: 10_000 });
    cleanupTargets.push({ pid: grandchildPid });
    const before = await readProcessCensus({ freshness: 'fresh', pids: [grandchildPid] });
    if (before.status !== 'ok') throw new Error(`fixture census unavailable: ${before.reason}`);
    const grandchild = before.rows.find(row => row.pid === grandchildPid);
    if (!grandchild) throw new Error('fixture census lost the grandchild');
    expect(grandchild.ownerTag).toBe(ownerTag);
    host.kill('SIGKILL');
    expect(await waitForProcessExit(host.pid)).toBe(true);
    cleanupTargets = [{ pid: grandchildPid, start: grandchild.start }];
    return { grandchildPid, start: grandchild.start };
}

function runSourceCli(args: readonly string[], happierHomeDir: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_HOME_DIR: happierHomeDir };
    delete env[PROCESS_OWNER_ENV_KEY];
    const child = spawn(process.execPath, [
        '--conditions=happier-source', '--import', join(projectPath(), '..', '..', 'packages', 'cli-common', 'registerSourceRuntime.mjs'),
        join(projectPath(), 'src', 'index.ts'), ...args,
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', code => resolve({ code, stdout, stderr }));
    });
}

describe.skipIf(process.platform === 'win32')('daemon stop --kill-sessions without a running daemon', () => {
    it('ends a retained Session runner and leaves a recycled marker PID alone', async () => {
        home = createTestTempDirectory('happier-stop-retained-sessions-');
        const markerDir = join(home.root, 'tmp', 'daemon-sessions.preview');
        await mkdir(markerDir, { recursive: true });
        const pids = new Map<string, number>();
        const env = { ...process.env };
        delete env[PROCESS_OWNER_ENV_KEY];
        for (const [sessionId, stale] of [['surviving-runner', false], ['recycled-pid', true]] as const) {
            const runner = spawnInlineNodeTestProcess('console.log(String(process.pid)); setInterval(() => {}, 1000)',
                { env, stdio: ['ignore', 'pipe', 'ignore'] });
            children.push(runner);
            const pid = await readTestProcessPid(runner, { timeoutMs: 10_000 });
            pids.set(sessionId, pid);
            const snapshot = await readProcessCensus({ freshness: 'fresh', pids: [pid], fields: [] });
            const birth = snapshot.status === 'ok' ? snapshot.rows.find(row => row.pid === pid)?.start.startTimeMs : undefined;
            if (birth === undefined) throw new Error('Fixture runner birth unavailable');
            const now = Date.now();
            await writeFile(join(markerDir, `${legacyPidSessionTrackingKey(pid)}.json`), JSON.stringify({ pid, happySessionId: sessionId,
                happyHomeDir: home.root, processStartTimeMs: birth + Number(stale), startedBy: 'daemon', createdAt: now, updatedAt: now }));
        }

        const result = await runSourceCli(['daemon', 'stop', '--kill-sessions', '--json'], home.root);

        expect({ code: result.code, stderr: result.stderr }).toMatchObject({ code: 0 });
        expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, status: 'not_running',
            endedSessionProcesses: [{ pid: pids.get('surviving-runner'), owner: { kind: 'session', sessionId: 'surviving-runner' } }] });
        expect(await waitForProcessExit(pids.get('surviving-runner')!)).toBe(true);
        expect(children[1]).toMatchObject({ exitCode: null, signalCode: null });
    }, 60_000);

    it('ends the dead daemon\'s detached Session remainder through the left-behind owner and reports it as JSON', async () => {
        home = createTestTempDirectory('happier-stop-no-daemon-');
        const remainder = await leaveDaemonTaggedRemainder(home.root);

        const result = await runSourceCli(['daemon', 'stop', '--kill-sessions', '--json'], home.root);

        expect({ code: result.code, stderr: result.stderr }).toMatchObject({ code: 0 });
        expect(JSON.parse(result.stdout)).toMatchObject({
            ok: true, status: 'not_running',
            endedSessionProcesses: [{ pid: remainder.grandchildPid, owner: { kind: 'happier' } }],
        });
        expect(await waitForProcessExit(remainder.grandchildPid)).toBe(true);
    }, 60_000);

    it('lets the next daemon\'s startup left-behind pass classify the same remainder as left behind', async () => {
        home = createTestTempDirectory('happier-startup-left-behind-');
        const happierHomeDir = home.root;
        const remainder = await leaveDaemonTaggedRemainder(happierHomeDir);
        // The next daemon necessarily starts after the remainder it inherits.
        const nextDaemon = spawnInlineNodeTestProcess('setInterval(() => {}, 1000)', { stdio: 'ignore' });
        children.push(nextDaemon);
        const selfPid = nextDaemon.pid;
        if (!selfPid) throw new Error('next daemon fixture did not spawn');
        const bootTimeMs = await readProcessOwnershipBootTimeMs();
        const daemonScopeKey = resolveProcessOwnerScopeKey(happierHomeDir);
        const ownership = createProcessOwnershipRuntime({ daemonScopeKey, selfPid,
            listRoots: snapshot => ({ roots: listHappierProcessRoots({ snapshot, selfPid, happierHomeDir, daemonScopeKey, bootTimeMs }), bootTimeMs }) });
        // Classification first: the pass consumes exactly this row decision.
        const observed = await ownership.readOwners({ freshness: 'fresh', fields: ['cgroup', 'ownershipEnvironment'] });
        if (observed.status !== 'ok') throw new Error(`ownership census unavailable: ${observed.reason}`);
        expect(observed.rows.find(row => row.pid === selfPid)?.start.startTimeMs)
            .toBeGreaterThan(remainder.start.startTimeMs);
        expect(observed.rows.find(row => row.pid === remainder.grandchildPid))
            .toMatchObject({ owner: { kind: 'happier' }, ownerEnded: true, level: 'left_behind' });
        const pass = createLeftBehindPass({ processOwnershipRuntime: ownership });
        try {
            const current = await pass.readCurrent();
            if (current.status !== 'ok') throw new Error(`left-behind observation unavailable: ${current.reason}`);
            expect(current.items).toContainEqual(expect.objectContaining({
                pid: remainder.grandchildPid, start: remainder.start, owner: expect.objectContaining({ kind: 'happier' }),
            }));
        } finally { pass.dispose(); }
    }, 60_000);
});
