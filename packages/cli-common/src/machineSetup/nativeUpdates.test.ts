import { describe, expect, it, vi } from 'vitest';
import { observeNativeUpdates, createNativeUpdatesSteps } from './nativeUpdates.js';
import type { NativeRun } from './nativeSystemBackend.js';
import { dnf5Fixtures } from './nativeUpdates.dnf5.fixtures.js';
import { applyMachineSetupEffectPlan, checkMachineSetupEffectPlan } from './index.js';
import { createMachineSetupNativeBackend } from './nativeBackend.js';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const missing = { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
type Waiting = { name: string; version: string; architecture: string; security: boolean };
const upgrades = (packages: readonly Waiting[]) => packages.map(pkg => `Inst ${pkg.name} [1.0] (${pkg.version} `
    + `Debian:12.9/stable${pkg.security ? ', Debian-Security:12/stable-security' : ''} [${pkg.architecture}])\n`).join('') + `${packages.length} upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`;
const downloadedLists = 'Package files:\n 100 /var/lib/dpkg/status\n     release a=now\n'
    + ' 500 http://deb.example.org/debian bookworm/main amd64 Packages\n     release v=12.9,o=Debian,a=stable\nPinned packages:\n';
const simulates = (executable: string, args: readonly string[]) => executable === 'apt-get' && args.includes('-s');
function aptRun(packages: readonly Waiting[], rebootCode = 1): NativeRun {
    return async (executable, args) => {
        if (simulates(executable, args)) return ok(upgrades(packages));
        if (executable === 'apt-get') return ok('apt 2.6');
        if (executable === 'dpkg') return ok('amd64\n');
        if (executable === 'apt-cache') return ok(downloadedLists);
        if (executable === 'dpkg-query') return ok();
        if (executable === 'test' && args.join(' ') === '-e /var/run/reboot-required') return { ...ok(), code: rebootCode };
        throw new Error(`Unexpected command ${executable}`);
    };
}
const security = { name: 'openssl', version: '3.0.2-1ubuntu1.20', architecture: 'amd64', security: true };
const ordinary = { name: 'curl', version: '8.5.0-2', architecture: 'amd64', security: false };


// Real process output provenance is recorded beside every fixture. Installed rows
// model repository selections; selector flags still pass through the OS boundary.
function dnf5Run(mode: 'updates' | 'empty' | 'security-failure' | 'reboot-failure' = 'updates'): NativeRun {
    return async (executable, args) => {
        if (executable === 'apt-get') return missing;
        if (executable === 'rpm') return dnf5Fixtures.architecture.result;
        if (executable !== 'dnf') throw new Error('Unexpected executable');
        if (args.includes('--version')) return dnf5Fixtures.version.result;
        if (args.includes('versionlock')) return ok();
        if (args.includes('needs-restarting')) {
            expect(args).toEqual(['--quiet', 'needs-restarting']);
            return mode === 'reboot-failure' ? dnf5Fixtures.rebootFailure.result : dnf5Fixtures.reboot.result;
        }
        expect(args).toContain('repoquery');
        expect(args).toContain('--upgrades');
        expect(args).toContain('--latest-limit=1');
        expect(args).not.toContain('--setopt=exit_on_lock=True');
        const security = args.includes('--security');
        if (security && mode === 'security-failure') return dnf5Fixtures.rebootFailure.result;
        if (mode === 'empty') return security ? dnf5Fixtures.emptySecurity.result : dnf5Fixtures.emptyAll.result;
        const format = args[args.indexOf('--queryformat') + 1];
        return format === dnf5Fixtures.packages.command[6]
            ? security ? dnf5Fixtures.securityPackage.result : dnf5Fixtures.packages.result
            : dnf5Fixtures.packagesWithoutNewline.result;
    };
}

describe('native OS updates', () => {
    // Recorded on Ubuntu 26.04 (apt 3.2) on 2026-12-24. python-apt listed the same three updates there; the new kernel
    // packages an update pulls in are not updates themselves.
    it('counts the updates in a recorded apt-get simulation and leaves new packages out', async () => {
        const recorded = `Calculating upgrade...
The following NEW packages will be installed:
  linux-modules-7.0.0-56-generic
The following packages will be upgraded:
  bpftool linux-generic linux-tools-common
3 upgraded, 1 newly installed, 0 to remove and 0 not upgraded.
Inst bpftool [7.7.0+7.0.0-48.48] (7.7.0+7.0.0-56.56 Ubuntu:26.04/resolute-updates [amd64])
Inst linux-modules-7.0.0-56-generic (7.0.0-56.56 Ubuntu:26.04/resolute-updates [amd64]) []
Inst linux-generic [7.0.0-48.48] (7.0.0-56.56 Ubuntu:26.04/resolute-updates [amd64]) []
Inst linux-tools-common [7.0.0-48.48] (7.0.0-56.56 Ubuntu:26.04/resolute-updates [all])
Conf bpftool (7.7.0+7.0.0-56.56 Ubuntu:26.04/resolute-updates [amd64])
`;
        const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) =>
            simulates(executable, args) ? ok(recorded) : aptRun([])(executable, args, env) });
        expect(result.candidates?.all).toEqual([
            { name: 'bpftool', version: '7.7.0+7.0.0-56.56' }, { name: 'linux-generic', version: '7.0.0-56.56' },
            { name: 'linux-tools-common', version: '7.0.0-56.56' },
        ]);
        expect(result.observation).toMatchObject({ pendingAll: 3, pendingSecurity: 0 });
    });

    // Recorded on a hosted Debian 12 computer without python-apt whose package lists were never downloaded, 2026-12-24.
    it('says the package lists were never downloaded instead of nothing waiting', async () => {
        const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) =>
            simulates(executable, args) ? ok('Calculating upgrade...\n0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n')
                : executable === 'apt-cache' ? ok('Package files:\n 100 /var/lib/dpkg/status\n     release a=now\nPinned packages:\n')
                    : executable === 'python3' ? { code: 1, stdout: '', stderr: "ModuleNotFoundError: No module named 'apt'" }
                        : aptRun([])(executable, args, env) });
        expect(result).toEqual({ observation: { status: 'unavailable', backend: 'apt', reason: 'package_lists_missing',
            rebootNeeded: false, checkedAt: expect.any(Number) } });
    });

    it('starts every apt observation probe before candidate inspection returns', async () => {
        let releaseCandidates!: () => void;
        const pendingCandidates = new Promise<void>(resolve => { releaseCandidates = resolve; });
        let signalCandidateStart!: () => void;
        const candidateStarted = new Promise<void>(resolve => { signalCandidateStart = resolve; });
        const probes: string[] = [];
        const native = aptRun([security]);
        const observation = observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) => {
            if (executable !== 'apt-get') probes.push(executable);
            if (simulates(executable, args)) {
                signalCandidateStart();
                await pendingCandidates;
            }
            return native(executable, args, env);
        } });

        try {
            await candidateStarted;
            expect([...probes].sort()).toEqual(['apt-cache', 'dpkg', 'dpkg-query', 'test']);
        } finally {
            releaseCandidates();
            await observation;
        }
        expect((await observation).observation).toMatchObject({ pendingAll: 1, pendingSecurity: 1, rebootNeeded: false });
    });

    it('reports held packages and leaves them out of both upgrade scopes', async () => {
        const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) =>
            executable === 'dpkg-query'
                ? ok('openssl\thold ok installed\t3.0.2-1ubuntu1.19\tamd64\n')
                : aptRun([ordinary, security])(executable, args, env) });

        expect(result.candidates?.held).toEqual(['openssl']);
        expect(result.observation).toMatchObject({ pendingAll: 1, pendingSecurity: 0, heldPackages: ['openssl'] });
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: result.candidates! })).toEqual([]);
        expect(createNativeUpdatesSteps({ scope: 'all', candidates: result.candidates! })).toMatchObject([
            { kind: 'package', packages: [{ name: 'curl', version: ordinary.version }] },
        ]);
    });

    it.each(['4.22.0', 'dnf5 version 5.2.6'] as const)('excludes a versionlocked RPM from exact selections (%s)', async version => {
        const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args) => {
            if (executable === 'apt-get') return missing;
            if (executable === 'rpm') return ok('x86_64');
            if (args.includes('--version')) return ok(version);
            if (args.includes('versionlock')) return ok(version.startsWith('4.')
                ? 'openssl-libs-1:3.2.1-1.fc41.*\n!curl-0:8.5.0-1.fc41.*\n'
                : 'Package name: openssl-libs\nevr = 1:3.2.1-1.fc41\n\nPackage name: curl\nevr != 8.5.0-1.fc41\n');
            if (args.includes('needs-restarting')) return ok();
            return ok(args.includes('--security') ? 'openssl-libs\t1:3.2.1-2.fc41\tx86_64\n'
                : 'curl\t0:8.5.0-2.fc41\tx86_64\nopenssl-libs\t1:3.2.1-2.fc41\tx86_64\n');
        } });
        expect(result.observation).toMatchObject({ pendingAll: 1, pendingSecurity: 0, heldPackages: ['openssl-libs'] });
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: result.candidates! })).toEqual([]);
    });

    it.each(['hold', 'release'] as const)('runs the exact reviewed apt %s and verifies it', async operation => {
        let held = operation === 'release';
        const effects: string[][] = [];
        const backend = createMachineSetupNativeBackend({ platform: 'linux', run: async ({ executable, args }) => {
            if (executable === 'dpkg-query') return ok(`openssl\t${held ? 'hold' : 'install'} ok installed\t3.0.2\tamd64\n`);
            if (executable === 'apt-mark') {
                effects.push([...args]);
                held = args[0] === 'hold';
                return ok();
            }
            throw new Error(`Unexpected command ${executable}`);
        } });
        const plan = await checkMachineSetupEffectPlan({
            basis: { kind: 'updates', machineId: 'one', scope: 'all', hold: { name: 'openssl', operation } },
            steps: [{ id: 'os-update-hold', kind: 'packageHold', manager: 'apt', name: 'openssl', operation }],
            backend,
        });
        expect(plan.nativeFacts[0]?.status).toBe('drifted');
        expect((await applyMachineSetupEffectPlan({ plan, backend })).status).toBe('applied');
        expect(effects).toEqual([[operation === 'hold' ? 'hold' : 'unhold', '--', 'openssl']]);
    });

    it.each(['4.22.0', 'dnf5 version 5.2.6'] as const)('holds and releases an exact installed RPM (%s)', async version => {
        let held = false;
        const effects: string[][] = [];
        const name = 'openssl-libs';
        const backend = createMachineSetupNativeBackend({ platform: 'linux', run: async ({ executable, args }) => {
            if (executable === 'rpm') return ok(`${name}\t1:3.2.1-1.fc41\n`);
            if (executable !== 'dnf') throw new Error(`Unexpected command ${executable}`);
            if (args.includes('--version')) return ok(version);
            if (args.includes('list')) return ok(!held ? '' : version.startsWith('4.')
                ? `${name}-1:3.2.1-1.fc41.*\n`
                : `Package name: ${name}\nevr = 1:3.2.1-1.fc41\n`);
            effects.push([...args]);
            held = args.includes('add');
            return ok();
        } });
        for (const operation of ['hold', 'release'] as const) {
            const plan = await checkMachineSetupEffectPlan({
                basis: { kind: 'updates', machineId: 'one', scope: 'all', hold: { name, operation } },
                steps: [{ id: 'os-update-hold', kind: 'packageHold', manager: 'dnf', name, operation }],
                backend,
            });
            expect(plan.nativeFacts[0]?.status).toBe('drifted');
            expect((await applyMachineSetupEffectPlan({ plan, backend })).status).toBe('applied');
        }
        const exact = `${name}-1:3.2.1-1.fc41`;
        expect(effects).toEqual([
            ['--quiet', 'versionlock', 'add', exact],
            ['--quiet', 'versionlock', 'delete', version.startsWith('4.') ? `${exact}.*` : name],
        ]);
        expect(held).toBe(false);
    });

    it.each([
        { scope: 'all', upgrade: false }, { scope: 'security', upgrade: false },
        { scope: 'all', upgrade: true }, { scope: 'security', upgrade: true },
    ] as const)('reviews and applies interrupted package configuration ($scope, upgrades=$upgrade)', async ({ scope, upgrade }) => {
        let configured = false, curlVersion = '8.4.0-1';
        const effects: string[][] = [];
        // Only OS command execution is substituted; update selection, exact review,
        // package observation and Apply/Verify use the real production owners.
        const run: NativeRun = async (executable, args) => {
            if (simulates(executable, args)) return ok(upgrade && curlVersion !== ordinary.version ? upgrades([ordinary]) : upgrades([]));
            if (executable === 'dpkg-query') {
                const rows = [
                    `dracut\tinstall ok ${configured ? 'installed' : 'half-configured'}\t110-11ubuntu0.1\tall\n`,
                    `curl\tinstall ok installed\t${curlVersion}\tamd64\n`,
                ];
                const selected = args.includes('--') ? args.slice(args.indexOf('--') + 1) : null;
                return ok(rows.filter(row => !selected || selected.includes(row.split('\t')[0]!)).join(''));
            }
            if (executable === 'dpkg' && args[0] === '--print-architecture') return ok('amd64\n');
            if (executable === 'apt-get' && args[0] === '--version') return ok('apt 3.2\n');
            if (executable === 'test') return { ...ok(), code: 1 };
            if (executable === 'lslocks') return ok('{"locks":[]}');
            if (executable === 'apt-cache' && args.length === 1) return ok(downloadedLists);
            if (executable === 'apt-cache') return args[0] === 'policy'
                ? ok(`Candidate: ${ordinary.version}\n  ${ordinary.version} 500\n`)
                : ok(`Package: curl\nVersion: ${ordinary.version}\nArchitecture: amd64\n`);
            effects.push([executable, ...args]);
            if (executable === 'dpkg') {
                expect(args).toEqual(['--configure', '--', 'dracut']);
                configured = true;
            } else {
                expect(executable).toBe('apt-get');
                expect(configured).toBe(true);
                expect(args).toContain(`curl=${ordinary.version}`);
                curlVersion = ordinary.version;
            }
            return ok();
        };
        const observed = await observeNativeUpdates({ platform: 'linux', run });
        expect(observed.observation).toMatchObject({ status: 'drifted', reason: 'native_effect_failed',
            pendingAll: upgrade ? 1 : 0, pendingSecurity: 0 });
        const backend = createMachineSetupNativeBackend({ run: command => run(command.executable, command.args, command.env) });
        const steps = createNativeUpdatesSteps({ scope, candidates: observed.candidates! });
        expect(steps).toMatchObject([{ kind: 'package', packages: [
            ...(upgrade && scope === 'all' ? [{ name: ordinary.name, version: ordinary.version }] : []),
            { name: 'dracut', version: '110-11ubuntu0.1' },
        ] }]);
        const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: 'guest', scope }, steps: [...steps], backend });
        expect(plan.nativeFacts).toMatchObject([{ status: 'drifted' }]);
        expect(effects).toEqual([]);
        expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied' });
        expect(configured).toBe(true);
        expect(effects.filter(command => command[0] === 'apt-get')).toHaveLength(upgrade && scope === 'all' ? 1 : 0);
        expect((await observeNativeUpdates({ platform: 'linux', run })).observation).toMatchObject({
            status: upgrade && scope === 'security' ? 'drifted' : 'satisfied',
        });
    });

    it('explains a no-removal refusal while allowing a security subset from the same census', async () => {
        let securityInstalled = false;
        const native = aptRun([]);
        const run: NativeRun = async (executable, args, env) => {
            if (simulates(executable, args)) return ok(upgrades([ordinary, securityInstalled ? null : security]
                .filter(pkg => pkg !== null)).replace('0 to remove', '1 to remove')
                + 'Remv existing-package [1.0]\n');
            const packages = [ordinary, security].filter(pkg => args.includes(pkg.name));
            if (executable === 'dpkg-query') return ok([ordinary, security]
                .filter(pkg => !args.includes('--') || packages.includes(pkg))
                .map(pkg => `${pkg.name}\tinstall ok installed\t${pkg === security && securityInstalled ? pkg.version : '1.0'}\tamd64\n`)
                .join(''));
            if (executable === 'apt-cache' && args[0] === 'policy' && args.length > 1)
                return ok(packages.map(pkg => `${pkg.name}:\n  Candidate: ${pkg.version}\n  ${pkg.version} 500\n`).join(''));
            if (executable === 'apt-cache' && args[0] === 'show')
                return ok([ordinary, security].filter(pkg => args.includes(`${pkg.name}=${pkg.version}`))
                    .map(pkg => `Package: ${pkg.name}\nVersion: ${pkg.version}\nArchitecture: amd64\n\n`).join(''));
            if (executable === 'lslocks') return ok('{"locks":[]}');
            if (executable === 'apt-get' && args[0] === 'install') {
                expect(args).toContain('--no-remove');
                if (args.includes(`curl=${ordinary.version}`)) return {
                    code: 100, stdout: 'private-test-output', stderr: 'E: Packages need to be removed but remove is disabled.\nprivate-test-stderr',
                };
                expect(args).toContain(`openssl=${security.version}`);
                securityInstalled = true;
                return ok();
            }
            return native(executable, args, env);
        };
        const { candidates } = await observeNativeUpdates({ platform: 'linux', run });
        const backend = createMachineSetupNativeBackend({ run: command => run(command.executable, command.args, command.env) });
        const apply = async (scope: 'all' | 'security') => {
            const steps = createNativeUpdatesSteps({ scope, candidates: candidates! });
            const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: 'guest', scope }, steps: [...steps], backend });
            return applyMachineSetupEffectPlan({ plan, backend });
        };
        const refused = await apply('all');
        expect(refused).toMatchObject({ status: 'failed', failure: {
            remedy: expect.stringMatching(/remov.*Hold/i),
            nativeCommand: { command: 'apt-get', exitCode: 100 },
        } });
        expect(JSON.stringify(refused)).not.toContain('private-test');
        expect(await apply('security')).toMatchObject({ status: 'applied' });
        expect(securityInstalled).toBe(true);
    });

    it.each(['apt', 'dnf'] as const)('timestamps the completed %s check rather than a later read', async manager => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
        const native = manager === 'apt' ? aptRun([]) : dnf5Run('empty');
        const run: NativeRun = async (executable, args, env) => {
            const result = await native(executable, args, env);
            if (executable === 'test' || args.includes('needs-restarting')) clock.mockReturnValue(2_000);
            return result;
        };
        try {
            const result = await observeNativeUpdates({ platform: 'linux', run });
            expect(result.observation).toMatchObject({ checkedAt: 2_000 });
            clock.mockReturnValue(3_000);
            expect(result.observation).toMatchObject({ checkedAt: 2_000 });
            expect((await observeNativeUpdates({ platform: 'linux', run: native })).observation)
                .toMatchObject({ checkedAt: 3_000 });
        } finally { clock.mockRestore(); }
    });

    it('applies the exact DNF5 candidates from the updates page', async () => {
        let installed = false;
        const run: NativeRun = async (executable, args, env) => {
            // Fedora 43 DNF 5.2.18 rejects a standalone separator for both commands.
            if (executable === 'dnf' && args.includes('--')) {
                return { code: 2, stdout: '', stderr: 'Unknown argument "--" for command.' };
            }
            if (executable === 'rpm' && args[0] === '--query') {
                const { stdout } = dnf5Fixtures.packages.result;
                return ok(installed ? stdout : stdout.replace('5.2.32-1.fc41', '5.2.31-1.fc41').replace('41-33', '41-32'));
            }
            if (executable === 'dnf' && args.includes('install')) {
                expect(args).toEqual(['--assumeyes', 'install', 'bash-0:5.2.32-1.fc41.x86_64', 'fedora-release-common-0:41-33.noarch']);
                installed = true;
                return ok();
            }
            if (executable === 'dnf' && args.includes('repoquery') && !args.includes('--upgrades')) {
                expect(args).toEqual(['--quiet', 'repoquery', '--arch=x86_64,noarch', '--queryformat',
                    dnf5Fixtures.packages.command[6], 'bash', 'fedora-release-common']);
                return dnf5Fixtures.packages.result;
            }
            return dnf5Run(installed ? 'empty' : 'updates')(executable, args, env);
        };
        const result = await observeNativeUpdates({ platform: 'linux', run });
        const backend = createMachineSetupNativeBackend({ platform: 'linux', run: command => run(command.executable, command.args, command.env) });
        const steps = createNativeUpdatesSteps({ scope: 'all', candidates: result.candidates! });
        const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: 'guest', scope: 'all' }, steps: [...steps], backend });
        expect(plan.nativeFacts).toMatchObject([{ status: 'drifted' }]);
        expect(installed).toBe(false);
        expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied' });
        expect((await observeNativeUpdates({ platform: 'linux', run })).observation).toMatchObject({ status: 'satisfied', pendingAll: 0 });
        expect(result.observation).toEqual({ status: 'drifted', backend: 'dnf', pendingAll: 2, pendingSecurity: 1, rebootNeeded: false, heldPackages: [], checkedAt: expect.any(Number) });
        expect(createNativeUpdatesSteps({ scope: 'all', candidates: result.candidates! })).toEqual([
            { id: 'os-updates', kind: 'package', manager: 'dnf', packages: [
                { name: 'bash', version: '0:5.2.32-1.fc41' }, { name: 'fedora-release-common', version: '0:41-33' },
            ] },
        ]);
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: result.candidates! })).toEqual([
            { id: 'os-updates', kind: 'package', manager: 'dnf', packages: [{ name: 'bash', version: '0:5.2.32-1.fc41' }] },
        ]);
    });

    it('recognizes empty DNF5 selections including the no-advisory diagnostic', async () => {
        const result = await observeNativeUpdates({ platform: 'linux', run: dnf5Run('empty') });
        expect(result.observation).toEqual({ status: 'satisfied', backend: 'dnf', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false, heldPackages: [], checkedAt: expect.any(Number) });
        expect(createNativeUpdatesSteps({ scope: 'all', candidates: result.candidates! })).toEqual([]);
    });

    it('keeps DNF5 security-query and reboot failures unavailable rather than reporting a clean host', async () => {
        for (const failure of ['security-failure', 'reboot-failure'] as const) {
            expect(await observeNativeUpdates({ platform: 'linux', run: dnf5Run(failure) })).toEqual({
                observation: { status: 'unavailable', backend: 'dnf', reason: 'required_fact_unavailable' },
            });
        }
    });

    it('rejects unrepresentable DNF5 multilib and malformed package rows', async () => {
        for (const stdout of [dnf5Fixtures.packages.result.stdout.replace('x86_64', 'i686'), dnf5Fixtures.packagesWithoutNewline.result.stdout]) {
            const run: NativeRun = (executable, args, env) => args.includes('repoquery')
                ? Promise.resolve(ok(stdout)) : dnf5Run()(executable, args, env);
            expect(await observeNativeUpdates({ platform: 'linux', run })).toEqual({
                observation: { status: 'unavailable', backend: 'dnf', reason: 'required_fact_unavailable' },
            });
        }
    });

    it('plans only exact security candidates and publishes the native reboot marker', async () => {
        const result = await observeNativeUpdates({ platform: 'linux', run: aptRun([ordinary, security], 0) });
        expect(result.observation).toEqual({ status: 'drifted', backend: 'apt', pendingAll: 2, pendingSecurity: 1, rebootNeeded: true, heldPackages: [], checkedAt: expect.any(Number) });
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: result.candidates! })).toEqual([
            { id: 'os-updates', kind: 'package', manager: 'apt', packages: [{ name: security.name, version: security.version }] },
        ]);
        expect(createNativeUpdatesSteps({ scope: 'all', candidates: result.candidates! })[0]).toMatchObject({ packages: [
            { name: ordinary.name, version: ordinary.version }, { name: security.name, version: security.version },
        ] });
    });

    it('distinguishes an empty native result from absent or malformed security inspection', async () => {
        const empty = await observeNativeUpdates({ platform: 'linux', run: aptRun([]) });
        expect(empty.observation).toEqual({ status: 'satisfied', backend: 'apt', pendingAll: 0, pendingSecurity: 0, rebootNeeded: false, heldPackages: [], checkedAt: expect.any(Number) });
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: empty.candidates! })).toEqual([]);
        for (const response of [missing, ok('{"packages":[]}'), ok(JSON.stringify({ architecture: 'amd64', packages: [{ ...security, security: undefined }] }))]) {
            const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) =>
                simulates(executable, args) ? response : aptRun([])(executable, args, env) });
            expect(result).toMatchObject({ observation: { status: 'unavailable', backend: 'apt', reason: 'required_fact_unavailable' } });
            expect(result.candidates).toBeUndefined();
            expect(result.observation.pendingAll).toBeUndefined();
        }
    });

    it('keeps unreadable or non-configurable dpkg states unavailable rather than reporting zero updates as clean', async () => {
        for (const response of [
            { code: 2, stdout: '', stderr: 'Permission denied' },
            ok('dracut\tinstall ok half-installed\t110-11ubuntu0.1\tall\n'),
            ok('dracut\tinstall reinstreq half-configured\t110-11ubuntu0.1\tall\n'),
            ok('dracut\tinstall ok triggers-awaited\t110-11ubuntu0.1\tall\n'),
        ]) {
            const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args, env) =>
                executable === 'dpkg-query' ? response : aptRun([])(executable, args, env) });
            expect(result).toEqual({ observation: { status: 'unavailable', backend: 'apt', reason: 'required_fact_unavailable' } });
        }
    });

    it('refuses foreign or duplicate package architectures the exact package owner cannot express', async () => {
        for (const packages of [[{ ...security, architecture: 'i386' }], [security, security]]) {
            const result = await observeNativeUpdates({ platform: 'linux', run: aptRun(packages) });
            expect(result.observation.status).toBe('unavailable');
            expect(result.candidates).toBeUndefined();
        }
    });

    it('uses DNF security metadata separately and recognizes the native reboot exit code', async () => {
        const commands: string[][] = [];
        const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args) => {
            commands.push([executable, ...args]);
            if (executable === 'apt-get') return missing;
            if (executable === 'rpm') return ok('x86_64');
            if (args.includes('--version')) return ok('4.22.0');
            if (args.includes('versionlock')) return ok();
            if (args.includes('needs-restarting')) return { ...ok('Reboot is required'), code: 1 };
            return ok(args.includes('--security') ? 'openssl\t1:3.0.2-1\tx86_64\n' : 'curl\t0:8.5.0-2\tx86_64\nopenssl\t1:3.0.2-1\tx86_64\n');
        } });
        expect(result.observation).toEqual({ status: 'drifted', backend: 'dnf', pendingAll: 2, pendingSecurity: 1, rebootNeeded: true, heldPackages: [], checkedAt: expect.any(Number) });
        expect(createNativeUpdatesSteps({ scope: 'security', candidates: result.candidates! })[0]).toMatchObject({ manager: 'dnf', packages: [{ name: 'openssl', version: '1:3.0.2-1' }] });
        expect(commands.filter(command => command.includes('repoquery')).every(command => command.includes('--upgrades'))).toBe(true);
    });

    it('never treats a missing DNF plugin or failed security selector as a clean system', async () => {
        for (const failed of ['needs-restarting', '--security']) {
            const result = await observeNativeUpdates({ platform: 'linux', run: async (executable, args) => {
                if (executable === 'apt-get') return missing;
                if (executable === 'rpm') return ok('x86_64');
                if (args.includes('--version')) return ok('4.22.0');
                if (args.includes('versionlock')) return ok();
                if (args.includes(failed)) return { code: 1, stdout: '', stderr: 'No such command' };
                if (args.includes('needs-restarting')) return ok();
                return ok('openssl\t1:3.0.2-1\tx86_64\n');
            } });
            expect(result.observation).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
            expect(result.observation.rebootNeeded).toBeUndefined();
        }
    });

    it('runs no inspectors on unsupported platforms and distinguishes no Linux manager from denied inspection', async () => {
        for (const platform of ['darwin', 'win32'] as const) {
            expect(await observeNativeUpdates({ platform, run: async () => { throw new Error('Unsupported platform must not run commands'); } }))
                .toEqual({ observation: { status: 'unsupported', reason: 'required_fact_unavailable' } });
        }
        expect(await observeNativeUpdates({ platform: 'linux', run: async () => missing }))
            .toEqual({ observation: { status: 'unsupported', reason: 'required_fact_unavailable' } });
        expect(await observeNativeUpdates({ platform: 'linux', run: async () => ({ ...missing, errorCode: 'EACCES' }) }))
            .toEqual({ observation: { status: 'unavailable', reason: 'needs_admin_to_check' } });
    });
});
