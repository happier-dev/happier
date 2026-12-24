import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { windowsSystemToolCommand } from '@happier-dev/cli-common/process';
import { readProcessCensus } from '@/processes/census/processCensus';
import { descendantsOf, indexCensus, membersOfCgroup, membersOfJob, membersOfPgid, protectedSet } from '@/processes/tree/processTree';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { PROCESS_TERMINATION_GRACE_MS } from '@/subprocess/supervision/terminationPolicy';
import { createProcessTreeTerminator, type ProcessTreeTerminationInput, type ProcessTreeTerminationResult } from './terminateProcessTree';

const { createProcessTreeOwner } = createRequire(import.meta.url)(resolveCliRuntimeAssetPath('scripts', 'process_tree.cjs')) as {
    createProcessTreeOwner(adapters: Record<string, unknown>): {
        terminateTargets(input: ProcessTreeTerminationInput): Promise<ProcessTreeTerminationResult>;
    };
};

describe('owned shell Stop', () => {
    it.each([false, true])('never advances past a terminated wait (detached=%s)', async detached => {
        const windows = process.platform === 'win32';
        const child = spawn(windows ? windowsSystemToolCommand('powershell.exe') : '/bin/sh', windows
            ? ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output READY; Start-Sleep -Seconds 120; Write-Output UNEXPECTED_END']
            : ['-c', 'echo READY; sleep 120; echo UNEXPECTED_END'], {
            detached, stdio: ['ignore', 'pipe', 'pipe'],
        });
        const closed = once(child, 'close');
        let output = '';
        child.stdout.on('data', chunk => { output += chunk.toString(); });
        child.stderr.on('data', chunk => { output += chunk.toString(); });
        const terminate = createProcessTreeTerminator();
        try {
            if (!output.includes('READY')) await once(child.stdout, 'data');
            // Readiness includes the actual sleeping descendant, not just the
            // shell's preceding write, which can arrive before sleep is spawned.
            let ready = false;
            while (!ready) {
                const census = await readProcessCensus({ freshness: 'fresh', pids: [child.pid!], includeDescendants: true, fields: [] });
                ready = census.status === 'ok' && descendantsOf(indexCensus(census.rows), [child.pid!]).length > 0;
            }
            const started = Date.now();
            const result = await terminate({ targets: [{ pid: child.pid! }] });
            await closed;
            expect(output).not.toContain('UNEXPECTED_END');
            expect(result.status, JSON.stringify(result)).toBe('complete');
            if (!windows) expect(child.signalCode).not.toBeNull();
            console.info(`shell Stop platform=${process.platform} detached=${detached} elapsedMs=${Date.now() - started}`);
        } finally {
            await terminate({ targets: [{ pid: child.pid! }], firstSignal: 'SIGKILL' });
        }
    });

    it('checks each live member immediately before termination without freezing the tree', async () => {
        const rows = new Map([[process.pid, { pid: process.pid, ppid: 1, state: 'running', start: { startTimeMs: 1 }, principal: { kind: 'uid', value: '1000' } }],
            ...Array.from({ length: 20 }, (_, i) => [4100 + i, { pid: 4100 + i, ppid: i ? 4100 : 1, state: 'running', start: { startTimeMs: i + 2 }, principal: { kind: 'uid', value: '1000' } }] as const)]);
        let reads = 0;
        let lastReadPids: readonly number[] | undefined;
        const terminated: number[] = [];
        const owner = createProcessTreeOwner({ platform: 'linux', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            // The OS census and signal syscalls are the genuine system boundary.
            readProcessCensus: async (input: { pids?: readonly number[] }) => {
                reads++; lastReadPids = input.pids;
                return { status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() };
            },
            kill(pid: number, signal: NodeJS.Signals) {
                expect(signal).toBe('SIGTERM');
                expect(lastReadPids).toEqual([pid]);
                terminated.push(pid); rows.delete(pid);
            },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4101 }, { pid: 4100 }], waitForExit: false });
        expect(result.status).toBe('complete');
        expect(result.outcomes).toHaveLength(20);
        // Admission, round discovery and settlement are constant; native checks
        // scale with signalled members, never with unrelated host processes.
        expect(reads).toBe(terminated.length + 3);
        expect(terminated[0]).toBe(4100);
    });

    it('reports a denied member without suspending the other admitted members', async () => {
        const rows = new Map([process.pid, 4100, 4101].map(pid => [pid, { pid, ppid: pid === 4101 ? 4100 : 1,
            state: 'running', start: { startTimeMs: pid }, principal: { kind: 'uid', value: '1000' } }]));
        const signals: Array<[number, NodeJS.Signals]> = [];
        const owner = createProcessTreeOwner({ platform: 'linux', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            kill(pid: number, signal: NodeJS.Signals) {
                signals.push([pid, signal]);
                if (pid === 4101) throw Object.assign(new Error('denied'), { code: 'EPERM' });
                rows.delete(pid);
            },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4100 }], graceMs: 1 });
        expect(result.status).toBe('incomplete');
        expect(signals).toEqual([[4100, 'SIGTERM'], [4101, 'SIGTERM']]);
        expect(result.outcomes).toContainEqual({ pid: 4101, outcome: 'refused', reason: 'permission_denied' });
    });

    it.each([false, true])('checkpoints a new child generation at the final identity check (reused PID: %s)', async reusedPid => {
        const principal = { kind: 'uid', value: '1000' };
        const row = (pid: number, ppid: number) => ({ pid, ppid, start: { startTimeMs: pid }, state: 'running', principal });
        const rows = new Map([process.pid, 4100].map(pid => [pid, row(pid, 1)]));
        if (reusedPid) rows.set(4101, row(4101, 4100));
        const newChild = { ...row(4101, 4100), start: { startTimeMs: 4201 } };
        const signals: number[] = [];
        const retained = new Map<number, ProcessTreeTerminationInput['targets'][number]>();
        const owner = createProcessTreeOwner({ platform: 'linux', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async (input: { pids?: readonly number[]; fields?: readonly string[] }) => {
                if (input.pids?.[0] === 4100 && input.fields?.length === 0) rows.set(4101, newChild);
                return { status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() };
            },
            kill(pid: number) { signals.push(pid); rows.delete(pid); },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4100, start: { startTimeMs: 4100 } }], graceMs: 1,
            verifyDescendantsBeforeSignal: true,
            retainBeforeSignal: async witnesses => {
                for (const witness of witnesses) retained.set(witness.pid, witness);
            } });
        expect(result.status).toBe('incomplete');
        expect(signals).toEqual([]);
        expect(rows.has(4100)).toBe(true);
        expect(rows.has(4101)).toBe(true);
        expect(retained.get(4101)).toEqual({ pid: 4101, start: newChild.start });
    });

    it('ends the Agent although one of its children runs as another user', async () => {
        const row = (pid: number, ppid: number, value = '1000') => ({ pid, ppid, start: { startTimeMs: pid }, state: 'running', principal: { kind: 'uid', value } });
        const rows = new Map([row(process.pid, 1), row(4100, 1), row(4101, 4100, '0')].map(entry => [entry.pid, entry]));
        const retained: number[] = [];
        const owner = createProcessTreeOwner({ platform: 'linux', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            kill(pid: number) { rows.delete(pid); },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4100, start: { startTimeMs: 4100 } }], graceMs: 1,
            verifyDescendantsBeforeSignal: true,
            retainBeforeSignal: async witnesses => { retained.push(...witnesses.map(({ pid }) => pid)); } });
        // The child stays and is recorded, so Stop isn't finished; the Agent itself has ended.
        expect(result.status).toBe('incomplete');
        expect([...rows.keys()]).toEqual([process.pid, 4101]);
        expect(retained).toContain(4101);
    });

    it('records descendants before a signal can make the tree undiscoverable', async () => {
        const principal = { kind: 'uid', value: '1000' };
        const rows = new Map([process.pid, 4100, 4101, 4102].map(pid => [pid, { pid, ppid: pid > 4100 ? pid - 1 : 1,
            state: 'running', start: { startTimeMs: pid }, principal }]));
        let permitLeaf = false;
        let retained: ProcessTreeTerminationInput['targets'] = [];
        const owner = createProcessTreeOwner({ platform: 'linux', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            kill(pid: number) {
                if (pid === 4102 && !permitLeaf) throw Object.assign(new Error('denied'), { code: 'EPERM' });
                rows.delete(pid);
            },
        });
        const first = await owner.terminateTargets({ targets: [{ pid: 4100, start: { startTimeMs: 4100 } }], graceMs: 1,
            retainBeforeSignal: async witnesses => { retained = witnesses; } });
        expect(first.status).toBe('incomplete');
        expect(rows.has(4100)).toBe(false);
        expect(rows.has(4101)).toBe(false);
        expect(rows.has(4102)).toBe(true);
        expect(retained).toContainEqual({ pid: 4102, start: { startTimeMs: 4102 } });
        permitLeaf = true;
        expect((await owner.terminateTargets({ targets: retained, graceMs: 1 })).status).toBe('complete');
        expect(rows.has(4102)).toBe(false);
    });

    it('leaves Windows descendants to taskkill /T and the existing force round after a headless gentle failure', async () => {
        const rows = new Map([process.pid, 4100, 4101].map(pid => [pid, { pid, ppid: pid === 4101 ? 4100 : 1,
            state: 'running', start: { startTimeMs: pid }, principal: { kind: 'sid', value: 'fixture-owner' } }]));
        const requests: Array<{ pid: number; tree: boolean; force: boolean }> = [];
        const owner = createProcessTreeOwner({ platform: 'win32', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            taskkillWindowsProcessTree: async (input: { pid: number; tree: boolean; force: boolean }) => {
                requests.push(input);
                if (!input.force) throw Object.assign(new Error('headless'), { code: 1 });
                rows.delete(4100); rows.delete(4101);
            },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4100 }], graceMs: 1 });
        expect(result.status).toBe('complete');
        expect(requests.map(({ pid, tree, force }) => ({ pid, tree, force }))).toEqual([
            { pid: 4100, tree: true, force: false }, { pid: 4100, tree: true, force: true },
        ]);
    });

    it('confirms Windows child exit when taskkill needs longer than the target grace', async () => {
        const childPid = 4100;
        const rows = new Map([process.pid, childPid].map(pid => [pid, {
            pid, ppid: pid === childPid ? process.pid : 1, state: 'running',
            start: { startTimeMs: pid }, principal: { kind: 'sid', value: 'fixture-owner' },
        }]));
        const graceMs = PROCESS_TERMINATION_GRACE_MS;
        const owner = createProcessTreeOwner({ platform: 'win32', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            taskkillWindowsProcessTree: async ({ pid, timeoutMs }: { pid: number; timeoutMs?: number }) => {
                await new Promise<void>((resolve, reject) => {
                    const completion = setTimeout(() => {
                        clearTimeout(deadline);
                        rows.delete(pid);
                        resolve();
                    }, graceMs * 2);
                    const deadline = timeoutMs === undefined ? undefined : setTimeout(() => {
                        clearTimeout(completion);
                        reject(Object.assign(new Error('taskkill deadline'), { killed: true }));
                    }, timeoutMs);
                });
            },
        });
        vi.useFakeTimers();
        try {
            const result = owner.terminateTargets({ targets: [{ pid: childPid }], firstSignal: 'SIGKILL', graceMs });
            await vi.runAllTimersAsync();
            expect(await result).toMatchObject({ status: 'complete', outcomes: [{ pid: childPid, outcome: 'ended' }] });
        } finally {
            vi.useRealTimers();
        }
    });

    it('never grants Windows /T authority over a refused descendant', async () => {
        const rows = new Map([process.pid, 4100, 4101].map(pid => [pid, { pid, ppid: pid === 4101 ? 4100 : 1,
            state: 'running', start: { startTimeMs: pid }, principal: { kind: 'sid', value: pid === 4101 ? 'other-owner' : 'fixture-owner' } }]));
        const requests: Array<{ pid: number; tree: boolean }> = [];
        const owner = createProcessTreeOwner({ platform: 'win32', indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid,
            readProcessCensus: async () => ({ status: 'ok', rows: [...rows.values()], capturedAtMs: Date.now() }),
            taskkillWindowsProcessTree: async (input: { pid: number; tree: boolean }) => { requests.push(input); rows.delete(input.pid); },
        });
        const result = await owner.terminateTargets({ targets: [{ pid: 4100 }], waitForExit: false });
        expect(result.status).toBe('incomplete');
        expect(requests.map(({ pid, tree }) => ({ pid, tree }))).toEqual([{ pid: 4100, tree: false }]);
        expect(rows.has(4101)).toBe(true);
    });
});
