import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    applyMachineSetupEffectPlan,
    applyMachineSetupEffectPlans,
    checkMachineSetupEffectPlan,
    createMachineSetupEffectPlan,
    type MachineRecipeStepV1,
    type MachineSetupBackend,
    type MachineSetupProgressV1,
    type MachineSetupStepObservationV1,
} from './index.js';
import { createNativePackageBackend } from './nativePackageBackend.js';
import { createNativeSystemBackend, type LocalAccountFilesReader, type NativeRun } from './nativeSystemBackend.js';
import { createWorkspaceAccessBackend } from './workspaceAccess.js';

const ok = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr });

describe('machineSetup pass 2 cost contracts', () => {
    it('batches DNF repoquery-n across 20 unversioned packages into 1 spawn (20 -> 1)', async () => {
        const names = Array.from({ length: 20 }, (_, i) => `pkg-${i}`);
        const repoqueryCalls: readonly string[][] = [];
        const run: NativeRun = async (executable, args) => {
            if (executable === 'dnf' && args[0] === '--version') return ok('4.19.0\n');
            if (executable === 'rpm' && args[0] === '--eval') return ok('x86_64\n');
            if (executable === 'rpm' && args[0] === '--query') {
                return {
                    code: names.length,
                    stdout: names.map(name => `package ${name} is not installed`).join('\n') + '\n',
                    stderr: '',
                };
            }
            if (executable === 'dnf' && args.includes('repoquery-n')) {
                (repoqueryCalls as string[][]).push([...args]);
                const separator = args.indexOf('--');
                const queried = separator >= 0 ? args.slice(separator + 1) : [];
                return ok(queried.map(name => `${name}\t0:1.2.3-1.el9\tx86_64`).join('\n') + '\n');
            }
            throw new Error(`unexpected command: ${executable} ${args.join(' ')}`);
        };

        const backend = createNativePackageBackend(run);
        const step: Extract<MachineRecipeStepV1, { kind: 'package' }> = {
            id: 'dnf-updates',
            kind: 'package',
            manager: 'dnf',
            state: 'present',
            packages: names.map(name => ({ name })),
        };
        const result = await backend.observe(step);

        expect(result.status).toBe('drifted');
        expect(result.facts.candidates).toEqual(names.map(name => `${name}-0:1.2.3-1.el9.x86_64`));
        expect(repoqueryCalls).toHaveLength(1);
    });

    it('batches APT apt-cache policy and show across 20 packages into 2 spawns (40 -> 2)', async () => {
        const names = Array.from({ length: 20 }, (_, i) => `apt-pkg-${i}`);
        let policyCalls = 0;
        let showCalls = 0;
        const run: NativeRun = async (executable, args) => {
            if (executable === 'dpkg' && args[0] === '--print-architecture') return ok('amd64\n');
            if (executable === 'apt-get' && args[0] === '--version') return ok('apt 2.7.14 (amd64)\n');
            if (executable === 'dpkg-query') return { code: 1, stdout: '', stderr: '' };
            if (executable === 'lslocks') return ok(JSON.stringify({ locks: [] }));
            if (executable === 'apt-cache' && args[0] === 'policy') {
                policyCalls += 1;
                const sep = args.indexOf('--');
                const queried = sep >= 0 ? args.slice(sep + 1) : [];
                const stdout = queried.map(name => [
                    `${name}:`,
                    '  Installed: (none)',
                    '  Candidate: 2.0-1',
                    '  Version table:',
                    '     2.0-1 500',
                    '        500 http://archive.ubuntu.com/ubuntu noble/main amd64 Packages',
                ].join('\n')).join('\n') + '\n';
                return ok(stdout);
            }
            if (executable === 'apt-cache' && args[0] === 'show') {
                showCalls += 1;
                const sep = args.indexOf('--');
                const queried = sep >= 0 ? args.slice(sep + 1) : [];
                const stdout = queried.map(spec => {
                    const [name, version] = spec.split('=');
                    return `Package: ${name}\nVersion: ${version}\nArchitecture: amd64\n`;
                }).join('\n');
                return ok(stdout);
            }
            throw new Error(`unexpected command: ${executable} ${args.join(' ')}`);
        };

        const backend = createNativePackageBackend(run);
        const step: Extract<MachineRecipeStepV1, { kind: 'package' }> = {
            id: 'apt-updates',
            kind: 'package',
            manager: 'apt',
            state: 'present',
            packages: names.map(name => ({ name })),
        };
        const result = await backend.observe(step);

        expect(result.status).toBe('drifted');
        expect(result.facts.unresolvedPackages).toEqual([]);
        expect(policyCalls).toBe(1);
        expect(showCalls).toBe(1);
    });

    it('batches Brew apply across 10 formulae into 1 install spawn and avoids double-observe in applyMachineSetupEffectPlan', async () => {
        const names = Array.from({ length: 10 }, (_, i) => `tool-${i}`);
        const installed = new Set<string>();
        let infoCalls = 0;
        const installCalls: readonly string[][] = [];
        const prefixDir = await mkdtemp(join(tmpdir(), 'happier-brew-prefix-'));
        try {
            const uid = (await stat(prefixDir)).uid;
            const run: NativeRun = async (executable, args) => {
                if (executable === 'brew' && args[0] === '--version') return ok('Homebrew 4.3.0\n');
                if (executable === 'id' && args[0] === '-u') return ok(`${uid}\n`);
                if (executable === 'brew' && args[0] === '--prefix') return ok(`${prefixDir}\n`);
                if (executable === 'brew' && args[0] === 'info') {
                    infoCalls += 1;
                    return ok(JSON.stringify({
                        formulae: names.map(name => ({
                            name,
                            full_name: name,
                            installed: installed.has(name) ? [{ version: '1.0.0' }] : [],
                            versions: { stable: '1.0.0' },
                        })),
                        casks: [],
                    }));
                }
                if (executable === 'brew' && args[0] === 'install') {
                    (installCalls as string[][]).push([...args]);
                    const sep = args.indexOf('--');
                    for (const name of args.slice(sep + 1)) installed.add(name);
                    return ok('');
                }
                throw new Error(`unexpected command: ${executable} ${args.join(' ')}`);
            };

            const system = createNativeSystemBackend(run, run, 'darwin');
            const step: Extract<MachineRecipeStepV1, { kind: 'package' }> = {
                id: 'brew-tools',
                kind: 'package',
                manager: 'brew',
                state: 'present',
                packages: names.map(name => ({ name, kind: 'formula' })),
            };
            const plan = await checkMachineSetupEffectPlan({
                basis: { kind: 'setup', machineId: 'machine-1', desiredRevision: 1 },
                steps: [step],
                backend: system,
            });
            expect(infoCalls).toBe(1);

            const applied = await applyMachineSetupEffectPlan({ plan, backend: system });
            expect(applied.status).toBe('applied');
            expect(installCalls).toHaveLength(1);
            // Preflight observe (1) + post-apply verify observe (1) = 2 additional calls (NOT 3 with duplicate observe inside apply)
            expect(infoCalls).toBe(3);
        } finally {
            await rm(prefixDir, { recursive: true, force: true });
        }
    });

    it('uses Linux /etc/passwd + /etc/group fast path in inspectGroup (0 subprocesses for 10 members)', async () => {
        const members = Array.from({ length: 10 }, (_, i) => `user${i}`);
        let runCalls = 0;
        const run: NativeRun = async (executable, args) => {
            runCalls += 1;
            if (executable === 'getent' && args[1] === 'group') return ok(`devteam:x:2000:${members.slice(0, 5).join(',')}\n`);
            if (executable === 'getent' && args[1] === 'passwd') {
                const name = args[2]!;
                const idx = members.indexOf(name);
                return ok(`${name}:x:${1000 + idx}:${1000 + idx}::/home/${name}:/bin/sh\n`);
            }
            if (executable === 'id' && args[0] === '-G') return ok('1000\n');
            return ok('');
        };
        const files: LocalAccountFilesReader = {
            readFile: async path => {
                if (path === '/etc/nsswitch.conf') return 'passwd: files\ngroup: files\ninitgroups: files\n';
                if (path === '/etc/group') return `devteam:x:2000:${members.slice(0, 5).join(',')}\n`;
                if (path === '/etc/passwd') {
                    return members.map((m, i) => `${m}:x:${1000 + i}:${1000 + i}::/home/${m}:/bin/sh`).join('\n') + '\n';
                }
                throw new Error(`unexpected file: ${path}`);
            },
        };

        const system = createNativeSystemBackend(run, undefined, 'linux', files);
        const obs = await system.observe({
            id: 'group-check',
            kind: 'group',
            name: 'devteam',
            members,
        });

        expect(obs.status).toBe('drifted');
        expect(obs.facts.presentMembers).toEqual(members.slice(0, 5));
        expect(obs.facts.missingMembers).toEqual(members.slice(5));
        expect(runCalls).toBe(0);
    });

    it('observes independent checks and steps concurrently in checkMachineSetupEffectPlan and applyMachineSetupEffectPlans', async () => {
        const steps: MachineRecipeStepV1[] = Array.from({ length: 8 }, (_, i) => ({
            id: `cmd-${i}`,
            kind: 'command',
            executable: 'true',
            args: [],
            check: { executable: 'true', args: [], unsatisfiedExitCodes: [1] },
        }));

        let inFlight = 0;
        let peakInFlight = 0;
        const receivedObserved: Array<MachineSetupStepObservationV1 | undefined> = [];
        const backend: MachineSetupBackend = {
            async observe(step) {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise(resolve => setTimeout(resolve, 15));
                inFlight -= 1;
                return { stepId: step.id, status: step.id === 'cmd-0' ? 'drifted' : 'satisfied', facts: {} };
            },
            async apply(_step, observed) {
                receivedObserved.push(observed);
            },
        };

        const plan = await checkMachineSetupEffectPlan({
            basis: { kind: 'setup', machineId: 'machine-1', desiredRevision: 1 },
            steps,
            backend,
        });
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
        expect(plan.nativeFacts.map(f => f.stepId)).toEqual(steps.map(s => s.id));

        peakInFlight = 0;
        const progress: MachineSetupProgressV1[] = [];
        // Replace cmd-0 observation so apply runs and then verifies as satisfied
        let cmd0Applied = false;
        const applyBackend: MachineSetupBackend = {
            async observe(step) {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise(resolve => setTimeout(resolve, 15));
                inFlight -= 1;
                return {
                    stepId: step.id,
                    status: step.id === 'cmd-0' && !cmd0Applied ? 'drifted' : 'satisfied',
                    facts: {},
                };
            },
            async apply(_step, observed) {
                cmd0Applied = true;
                receivedObserved.push(observed);
            },
        };
        const result = await applyMachineSetupEffectPlans({
            plans: [{ plan: createMachineSetupEffectPlan({ basis: plan.basis, steps, nativeFacts: plan.nativeFacts }) }],
            backend: applyBackend,
            onProgress: event => progress.push(event),
        });
        expect(result.status).toBe('applied');
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
        expect(progress.slice(0, steps.length).map(e => e.stepId)).toEqual(steps.map(s => s.id));
        expect(receivedObserved.at(-1)?.stepId).toBe('cmd-0');
    });

    it('skips chown/chmod on already-compliant files in workspaceAccess.apply while repairing drifted files', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-ws-access-'));
        try {
            const rootStat = await stat(root);
            const uid = rootStat.uid;
            const gid = rootStat.gid;
            // Make root and 40 files compliant (dir: 0o2770, files: 0o660)
            await chmod(root, 0o2770);
            const compliantFiles: string[] = [];
            for (let i = 0; i < 40; i++) {
                const filePath = join(root, `compliant-${String(i).padStart(2, '0')}.txt`);
                await writeFile(filePath, `ok-${i}`);
                await chmod(filePath, 0o660);
                compliantFiles.push(filePath);
            }
            const driftedDir = join(root, 'sub');
            await mkdir(driftedDir, { mode: 0o2770 });
            await chmod(driftedDir, 0o2770);
            const driftedFile = join(driftedDir, 'drifted.txt');
            await writeFile(driftedFile, 'needs-group-rw');
            await chmod(driftedFile, 0o600);

            // Capture ctimeNs after a small tick so any redundant chown/chmod would bump ctime
            await new Promise(resolve => setTimeout(resolve, 20));
            const beforeCtime = await Promise.all(compliantFiles.map(async f => (await stat(f, { bigint: true })).ctimeNs));

            const run: NativeRun = async (executable, args) => {
                if (executable === 'getent' && args[1] === 'passwd') return ok(`agent:x:${uid}:${gid}::/tmp:/bin/sh\n`);
                if (executable === 'getent' && args[1] === 'group') return ok(`wsgrp:x:${gid}:agent\n`);
                throw new Error(`unexpected command: ${executable} ${args.join(' ')}`);
            };

            const ws = createWorkspaceAccessBackend(run);
            const step: Extract<MachineRecipeStepV1, { kind: 'workspaceAccess' }> = {
                id: 'ws-step',
                kind: 'workspaceAccess',
                path: root,
                group: 'wsgrp',
                agentUsername: 'agent',
            };
            const beforeObs = await ws.observe(step);
            expect(beforeObs.status).toBe('drifted');

            await ws.apply(step);

            const afterObs = await ws.observe(step);
            expect(afterObs.status).toBe('satisfied');
            const afterCtime = await Promise.all(compliantFiles.map(async f => (await stat(f, { bigint: true })).ctimeNs));
            // Compliant files must not be redundantly fchown/fchmod'd (which bumps ctime)
            const touchedCompliant = afterCtime.filter((ct, idx) => ct !== beforeCtime[idx]).length;
            expect(touchedCompliant).toBe(0);
            expect((await stat(driftedFile)).mode & 0o777).toBe(0o660);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
