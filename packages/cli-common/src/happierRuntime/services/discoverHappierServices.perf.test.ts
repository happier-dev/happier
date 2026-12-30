import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildLaunchdPlistXml } from '../../service/launchd.js';
import { renderSystemdServiceUnit } from '../../service/systemd.js';
import { renderWindowsScheduledTaskWrapperPs1 } from '../../service/windows.js';

import { discoverHappierServices } from './discoverHappierServices.js';

describe('discoverHappierServices performance and multi-platform contracts', () => {
    it('skips reading unrelated non-Happier systemd units and skips systemctl probes for discarded candidates across user and system roots', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-services-perf-systemd-'));
        try {
            const userRoot = join(root, 'systemd-user');
            const systemRoot = join(root, 'systemd-system');
            await mkdir(userRoot, { recursive: true });
            await mkdir(systemRoot, { recursive: true });

            const daemonUnitPath = join(userRoot, 'happier-daemon.default.service');
            const stackUnitPath = join(userRoot, 'dev.happier.stack.qa.service');
            const serverUnitPath = join(systemRoot, 'happier-server-stable.service');
            await writeFile(
                daemonUnitPath,
                renderSystemdServiceUnit({
                    description: 'Happier Daemon',
                    execStart: ['/usr/bin/happier', 'daemon', 'start-sync'],
                    env: { HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    wantedBy: 'default.target',
                }),
                'utf8',
            );
            await writeFile(
                stackUnitPath,
                renderSystemdServiceUnit({
                    description: 'Happier Stack',
                    execStart: ['/usr/bin/hstack', 'run'],
                    env: {},
                    wantedBy: 'default.target',
                }),
                'utf8',
            );
            await writeFile(
                serverUnitPath,
                renderSystemdServiceUnit({
                    description: 'Happier Server',
                    execStart: ['/usr/bin/happier-server', 'serve'],
                    env: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    wantedBy: 'multi-user.target',
                }),
                'utf8',
            );

            const candidateUnitPaths: string[] = [];
            for (let i = 1; i <= 3; i += 1) {
                const candidatePath = join(userRoot, `happier-daemon.candidate-${i}.service`);
                candidateUnitPaths.push(candidatePath);
                await writeFile(
                    candidatePath,
                    renderSystemdServiceUnit({
                        description: `Candidate ${i}`,
                        execStart: ['/usr/bin/happier', 'serve'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: `candidate-${i}`, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        wantedBy: 'default.target',
                    }),
                    'utf8',
                );
            }

            await writeFile(
                join(userRoot, 'happy-daemon.preview.cloud.service'),
                renderSystemdServiceUnit({
                    description: 'Upstream Happy Daemon',
                    execStart: ['/usr/bin/happy', 'daemon', 'start-sync'],
                    wantedBy: 'default.target',
                }),
                'utf8',
            );
            for (let i = 0; i < 20; i += 1) {
                await writeFile(
                    join(userRoot, `unrelated-user-unit-${i}.service`),
                    `[Unit]\nDescription=Unrelated User ${i}\n[Service]\nExecStart=/usr/bin/true\n`,
                    'utf8',
                );
            }
            for (let i = 0; i < 10; i += 1) {
                await writeFile(
                    join(systemRoot, `unrelated-system-unit-${i}.service`),
                    `[Unit]\nDescription=Unrelated System ${i}\n[Service]\nExecStart=/usr/bin/true\n`,
                    'utf8',
                );
            }

            const readPaths: string[] = [];
            const commandsRun: string[][] = [];
            const spyReadFile = (async (filePath: Parameters<typeof readFile>[0], options?: Parameters<typeof readFile>[1]) => {
                readPaths.push(String(filePath));
                return await readFile(filePath, options as BufferEncoding);
            }) as typeof readFile;

            const inventory = await discoverHappierServices({
                platform: 'linux',
                roots: [
                    { path: userRoot, scope: 'user' },
                    { path: systemRoot, scope: 'system' },
                ],
                fs: { readFile: spyReadFile },
                commands: {
                    run: ({ cmd, args }) => {
                        commandsRun.push([cmd, ...args]);
                        return 'ActiveState=active\nSubState=running\nUnitFileState=enabled\n';
                    },
                },
            });

            expect(inventory.services).toEqual([
                expect.objectContaining({
                    label: 'dev.happier.stack.qa',
                    scope: 'user',
                    backend: 'systemd-user',
                    verification: 'verified',
                    running: true,
                    enabled: true,
                }),
                expect.objectContaining({
                    label: 'happier-daemon.default',
                    scope: 'user',
                    backend: 'systemd-user',
                    verification: 'verified',
                    running: true,
                    enabled: true,
                }),
                expect.objectContaining({
                    label: 'happier-server-stable',
                    scope: 'system',
                    backend: 'systemd-system',
                    verification: 'verified',
                    running: true,
                    enabled: true,
                }),
            ]);

            const expectedHappierReads = [daemonUnitPath, stackUnitPath, serverUnitPath, ...candidateUnitPaths].sort();
            expect([...readPaths].sort()).toEqual(expectedHappierReads);
            expect(commandsRun).toHaveLength(3);
            expect(commandsRun.map((cmd) => cmd[cmd.indexOf('show') + 1]).sort()).toEqual([
                'dev.happier.stack.qa.service',
                'happier-daemon.default.service',
                'happier-server-stable.service',
            ]);

            // Deep mode still skips unrelated units while surfacing and probing candidates.
            readPaths.length = 0;
            commandsRun.length = 0;
            const deepInventory = await discoverHappierServices({
                platform: 'linux',
                deep: true,
                roots: [
                    { path: userRoot, scope: 'user' },
                    { path: systemRoot, scope: 'system' },
                ],
                fs: { readFile: spyReadFile },
                commands: {
                    run: ({ cmd, args }) => {
                        commandsRun.push([cmd, ...args]);
                        return 'ActiveState=active\nSubState=running\nUnitFileState=enabled\n';
                    },
                },
            });
            expect(deepInventory.services).toHaveLength(6);
            expect([...readPaths].sort()).toEqual(expectedHappierReads);
            expect(commandsRun).toHaveLength(6);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('skips unrelated Windows ps1 scripts and discarded candidate task probes while preserving scheduled-task parity', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-services-perf-win32-'));
        try {
            const userRoot = join(root, 'user-services');
            const systemRoot = join(root, 'system-services');
            await mkdir(userRoot, { recursive: true });
            await mkdir(systemRoot, { recursive: true });

            const verifiedUserWrapper = join(userRoot, 'happier-daemon.default.ps1');
            const unregisteredCandidateWrapper = join(userRoot, 'happier-daemon.candidate-unregistered.ps1');
            const missingTaskWrapper = join(userRoot, 'happier-daemon.missing-wrapper.ps1');
            const verifiedSystemWrapper = join(systemRoot, 'happier-server-stable.ps1');

            await writeFile(
                verifiedUserWrapper,
                renderWindowsScheduledTaskWrapperPs1({
                    workingDirectory: 'C:\\Users\\tester',
                    programArgs: ['C:\\Happier\\happier.exe', 'daemon', 'start-sync'],
                    env: { HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: 'C:\\out.log',
                    stderrPath: 'C:\\err.log',
                }),
                'utf8',
            );
            await writeFile(
                unregisteredCandidateWrapper,
                renderWindowsScheduledTaskWrapperPs1({
                    workingDirectory: 'C:\\Users\\tester',
                    programArgs: ['C:\\Happier\\happier.exe', 'serve'],
                    env: { HAPPIER_ACTIVE_SERVER_ID: 'candidate-unregistered', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: 'C:\\out.log',
                    stderrPath: 'C:\\err.log',
                }),
                'utf8',
            );
            await writeFile(
                verifiedSystemWrapper,
                renderWindowsScheduledTaskWrapperPs1({
                    workingDirectory: 'C:\\ProgramData\\happier',
                    programArgs: ['C:\\Happier\\happier-server.exe', 'serve'],
                    env: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: 'C:\\out.log',
                    stderrPath: 'C:\\err.log',
                }),
                'utf8',
            );
            for (let i = 0; i < 15; i += 1) {
                await writeFile(join(userRoot, `unrelated-helper-${i}.ps1`), `Write-Host "unrelated ${i}"\n`, 'utf8');
            }
            for (let i = 0; i < 5; i += 1) {
                await writeFile(join(systemRoot, `unrelated-system-${i}.ps1`), `Write-Host "unrelated ${i}"\n`, 'utf8');
            }

            const readPaths: string[] = [];
            const statusQueries: string[][] = [];
            const inventory = await discoverHappierServices({
                platform: 'win32',
                roots: [
                    { path: userRoot, scope: 'user' },
                    { path: systemRoot, scope: 'system' },
                ],
                fs: {
                    readFile: (async (filePath: Parameters<typeof readFile>[0], options?: Parameters<typeof readFile>[1]) => {
                        readPaths.push(String(filePath));
                        return await readFile(filePath, options as BufferEncoding);
                    }) as typeof readFile,
                },
                commands: {
                    run: ({ cmd, args }) => {
                        if (cmd === 'powershell.exe') {
                            if (!args.some((arg) => arg.includes('.GetFolder('))) {
                                statusQueries.push([...args]);
                                return JSON.stringify(['happier-daemon.default', 'happier-daemon.missing-wrapper', 'happier-server-stable']
                                    .map((taskName) => ({ taskName, status: { exists: true, enabled: true, stateValue: 4 } })));
                            }
                            return JSON.stringify([
                                '\\Happier\\happier-daemon.default',
                                '\\Happier\\happier-daemon.missing-wrapper',
                            ]);
                        }
                        if (cmd !== 'schtasks') return null;
                        if (args.includes('/XML')) {
                            const taskName = String(args[args.indexOf('/TN') + 1] ?? '');
                            const wrapperPath = taskName.endsWith('happier-daemon.default')
                                ? verifiedUserWrapper
                                : missingTaskWrapper;
                            return `<Task><Actions><Exec><Command>powershell.exe</Command><Arguments>-File "${wrapperPath}"</Arguments></Exec></Actions></Task>`;
                        }
                        return null;
                    },
                },
            });

            expect(inventory.services).toEqual([
                expect.objectContaining({
                    label: 'happier-daemon.default',
                    scope: 'user',
                    backend: 'schtasks-user',
                    verification: 'verified',
                    running: true,
                    enabled: true,
                }),
                expect.objectContaining({
                    label: 'happier-daemon.missing-wrapper',
                    scope: 'user',
                    backend: 'schtasks-user',
                    verification: 'candidate',
                    running: true,
                    enabled: true,
                }),
                expect.objectContaining({
                    label: 'happier-server-stable',
                    scope: 'system',
                    backend: 'schtasks-system',
                    verification: 'verified',
                    running: true,
                    enabled: true,
                }),
            ]);

            expect([...readPaths].sort()).toEqual([
                unregisteredCandidateWrapper,
                verifiedUserWrapper,
                missingTaskWrapper,
                verifiedSystemWrapper,
            ].sort());
            expect(statusQueries).toHaveLength(1);
            expect(statusQueries.some((args) => args.some((arg) => arg.includes('candidate-unregistered')))).toBe(false);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('isolates launchctl print-disabled per domain without aliasing, preserves custom plist labels, skips candidate probes, and retains no cross-invocation state', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-services-perf-darwin-domains-'));
        try {
            const agentsRoot = join(root, 'LaunchAgents');
            const daemonsRoot = join(root, 'LaunchDaemons');
            await mkdir(agentsRoot, { recursive: true });
            await mkdir(daemonsRoot, { recursive: true });

            for (const id of ['s1', 's2', 'shared'] as const) {
                const label = `com.happier.cli.daemon.${id}`;
                await writeFile(
                    join(agentsRoot, `${label}.plist`),
                    buildLaunchdPlistXml({
                        label,
                        programArgs: ['/usr/local/bin/happier', 'daemon', 'start-sync'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: id, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        stdoutPath: join(root, `user-${id}.out.log`),
                        stderrPath: join(root, `user-${id}.err.log`),
                        runAtLoad: true,
                    }),
                    'utf8',
                );
            }
            await writeFile(
                join(agentsRoot, 'com.happier.cli.daemon.cand.plist'),
                buildLaunchdPlistXml({
                    label: 'com.happier.cli.daemon.cand',
                    programArgs: ['/usr/local/bin/happier', 'serve'],
                    env: { HAPPIER_ACTIVE_SERVER_ID: 'cand', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: join(root, 'user-cand.out.log'),
                    stderrPath: join(root, 'user-cand.err.log'),
                    runAtLoad: true,
                }),
                'utf8',
            );
            // Custom filename whose internal plist Label identifies a verified Happier self-host service.
            await writeFile(
                join(agentsRoot, 'custom-alias-name.plist'),
                buildLaunchdPlistXml({
                    label: 'happier-server-custom',
                    programArgs: ['/usr/local/bin/happier-server', 'serve'],
                    env: { HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: join(root, 'custom.out.log'),
                    stderrPath: join(root, 'custom.err.log'),
                    runAtLoad: true,
                }),
                'utf8',
            );
            await writeFile(
                join(agentsRoot, 'unrelated-apple.plist'),
                buildLaunchdPlistXml({
                    label: 'com.apple.unrelated',
                    programArgs: ['/usr/bin/true'],
                    env: {},
                    stdoutPath: join(root, 'apple.out.log'),
                    stderrPath: join(root, 'apple.err.log'),
                    runAtLoad: false,
                }),
                'utf8',
            );

            for (const id of ['sys1', 'sys2', 'shared'] as const) {
                const label = `com.happier.cli.daemon.${id}`;
                await writeFile(
                    join(daemonsRoot, `${label}.plist`),
                    buildLaunchdPlistXml({
                        label,
                        programArgs: ['/usr/local/bin/happier', 'daemon', 'start-sync'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: id, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        stdoutPath: join(root, `sys-${id}.out.log`),
                        stderrPath: join(root, `sys-${id}.err.log`),
                        runAtLoad: true,
                    }),
                    'utf8',
                );
            }
            await writeFile(
                join(daemonsRoot, 'com.happier.cli.daemon.syscand.plist'),
                buildLaunchdPlistXml({
                    label: 'com.happier.cli.daemon.syscand',
                    programArgs: ['/usr/local/bin/happier', 'serve'],
                    env: { HAPPIER_ACTIVE_SERVER_ID: 'syscand', HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                    stdoutPath: join(root, 'sys-cand.out.log'),
                    stderrPath: join(root, 'sys-cand.err.log'),
                    runAtLoad: true,
                }),
                'utf8',
            );

            let disabledByDomain: Record<string, string[]> = {
                'gui/501': ['com.happier.cli.daemon.s2', 'com.happier.cli.daemon.shared'],
                system: ['com.happier.cli.daemon.sys2'],
            };

            const runDiscovery = async () => {
                const printDisabledCalls: string[][] = [];
                const stateCalls: string[][] = [];
                const inventory = await discoverHappierServices({
                    platform: 'darwin',
                    uid: 501,
                    roots: [
                        { path: agentsRoot, scope: 'user' },
                        { path: daemonsRoot, scope: 'system' },
                    ],
                    commands: {
                        run: ({ cmd, args }) => {
                            if (cmd !== 'launchctl') return null;
                            if (args[0] === 'print-disabled') {
                                printDisabledCalls.push([...args]);
                                const disabledLabels = disabledByDomain[args[1] ?? ''] ?? [];
                                return [
                                    'disabled services = {',
                                    ...disabledLabels.map((label) => `\t"${label}" => disabled`),
                                    '}',
                                ].join('\n');
                            }
                            if (args[0] === 'print') {
                                stateCalls.push([...args]);
                                return `${args[1]} = {\n\tstate = running\n\tpid = 1234\n}\n`;
                            }
                            return null;
                        },
                    },
                });
                return { inventory, printDisabledCalls, stateCalls };
            };

            const first = await runDiscovery();
            expect(first.inventory.services.map((service) => [service.scope, service.label, service.enabled, service.running])).toEqual([
                ['user', 'com.happier.cli.daemon.s1', true, true],
                ['user', 'com.happier.cli.daemon.s2', false, true],
                ['user', 'com.happier.cli.daemon.shared', false, true],
                ['system', 'com.happier.cli.daemon.shared', true, true],
                ['system', 'com.happier.cli.daemon.sys1', true, true],
                ['system', 'com.happier.cli.daemon.sys2', false, true],
                ['user', 'happier-server-custom', true, true],
            ]);
            expect(first.stateCalls).toHaveLength(7);
            expect(first.printDisabledCalls).toEqual([
                ['print-disabled', 'gui/501'],
                ['print-disabled', 'system'],
            ]);

            // Flip disabled states and verify a fresh invocation reads updated per-domain state.
            disabledByDomain = {
                'gui/501': ['com.happier.cli.daemon.s1'],
                system: ['com.happier.cli.daemon.sys1', 'com.happier.cli.daemon.shared'],
            };
            const second = await runDiscovery();
            expect(second.inventory.services.map((service) => [service.scope, service.label, service.enabled])).toEqual([
                ['user', 'com.happier.cli.daemon.s1', false],
                ['user', 'com.happier.cli.daemon.s2', true],
                ['user', 'com.happier.cli.daemon.shared', true],
                ['system', 'com.happier.cli.daemon.shared', false],
                ['system', 'com.happier.cli.daemon.sys1', false],
                ['system', 'com.happier.cli.daemon.sys2', true],
                ['user', 'happier-server-custom', true],
            ]);
            expect(second.printDisabledCalls).toEqual([
                ['print-disabled', 'gui/501'],
                ['print-disabled', 'system'],
            ]);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('handles failed launchctl and systemctl spawns and partial root errors cleanly without domain or cross-invocation pollution', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-services-perf-errors-'));
        try {
            // 1. macOS: a failing launchctl print-disabled in gui/501 is attempted once per invocation,
            //    does not affect the sibling system domain, and recovers cleanly on the next invocation.
            const agentsRoot = join(root, 'LaunchAgents');
            const daemonsRoot = join(root, 'LaunchDaemons');
            await mkdir(agentsRoot, { recursive: true });
            await mkdir(daemonsRoot, { recursive: true });
            for (const id of ['u1', 'u2'] as const) {
                const label = `com.happier.cli.daemon.${id}`;
                await writeFile(
                    join(agentsRoot, `${label}.plist`),
                    buildLaunchdPlistXml({
                        label,
                        programArgs: ['/usr/local/bin/happier', 'daemon', 'start-sync'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: id, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        stdoutPath: join(root, `${id}.out.log`),
                        stderrPath: join(root, `${id}.err.log`),
                        runAtLoad: true,
                    }),
                    'utf8',
                );
            }
            for (const id of ['d1', 'd2'] as const) {
                const label = `com.happier.cli.daemon.${id}`;
                await writeFile(
                    join(daemonsRoot, `${label}.plist`),
                    buildLaunchdPlistXml({
                        label,
                        programArgs: ['/usr/local/bin/happier', 'daemon', 'start-sync'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: id, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        stdoutPath: join(root, `${id}.out.log`),
                        stderrPath: join(root, `${id}.err.log`),
                        runAtLoad: true,
                    }),
                    'utf8',
                );
            }

            let failUserDomain = true;
            const domainProbes: string[] = [];
            const darwinRun = () => discoverHappierServices({
                platform: 'darwin',
                uid: 501,
                roots: [
                    { path: agentsRoot, scope: 'user' },
                    { path: daemonsRoot, scope: 'system' },
                ],
                commands: {
                    run: ({ cmd, args }) => {
                        if (cmd !== 'launchctl') return null;
                        if (args[0] === 'print-disabled') {
                            const domain = String(args[1] ?? '');
                            domainProbes.push(domain);
                            if (domain === 'gui/501' && failUserDomain) {
                                throw new Error('launchctl gui/501 spawn failed');
                            }
                            if (domain === 'system') {
                                return 'disabled services = {\n\t"com.happier.cli.daemon.d2" => disabled\n}\n';
                            }
                            return 'disabled services = {}\n';
                        }
                        if (args[0] === 'print') {
                            return `${args[1]} = {\n\tstate = running\n\tpid = 99\n}\n`;
                        }
                        return null;
                    },
                },
            });

            const failedUserRun = await darwinRun();
            expect(failedUserRun.services.map((service) => [service.label, service.enabled])).toEqual([
                ['com.happier.cli.daemon.d1', true],
                ['com.happier.cli.daemon.d2', false],
                ['com.happier.cli.daemon.u1', null],
                ['com.happier.cli.daemon.u2', null],
            ]);
            expect(domainProbes).toEqual(['gui/501', 'system']);

            domainProbes.length = 0;
            failUserDomain = false;
            const recoveredRun = await darwinRun();
            expect(recoveredRun.services.map((service) => [service.label, service.enabled])).toEqual([
                ['com.happier.cli.daemon.d1', true],
                ['com.happier.cli.daemon.d2', false],
                ['com.happier.cli.daemon.u1', true],
                ['com.happier.cli.daemon.u2', true],
            ]);
            expect(domainProbes).toEqual(['gui/501', 'system']);

            // 2. Linux: failed systemctl spawn stays isolated per unit; missing sibling root is ignored;
            //    non-ENOENT partial root error rejects cleanly with service_inventory_unavailable.
            const linuxUserRoot = join(root, 'systemd-user');
            await mkdir(linuxUserRoot, { recursive: true });
            for (const id of ['ok', 'fail'] as const) {
                await writeFile(
                    join(linuxUserRoot, `happier-daemon.${id}.service`),
                    renderSystemdServiceUnit({
                        description: `Happier ${id}`,
                        execStart: ['/usr/bin/happier', 'daemon', 'start-sync'],
                        env: { HAPPIER_ACTIVE_SERVER_ID: id, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' },
                        wantedBy: 'default.target',
                    }),
                    'utf8',
                );
            }
            const linuxWithMissingRoot = await discoverHappierServices({
                platform: 'linux',
                roots: [
                    { path: join(root, 'missing-system-root'), scope: 'system' },
                    { path: linuxUserRoot, scope: 'user' },
                ],
                commands: {
                    run: ({ args }) => {
                        if (args.includes('happier-daemon.fail.service')) {
                            throw new Error('systemctl spawn failed');
                        }
                        return 'ActiveState=active\nSubState=running\nUnitFileState=enabled\n';
                    },
                },
            });
            expect(linuxWithMissingRoot.services.map((service) => [service.label, service.running, service.enabled])).toEqual([
                ['happier-daemon.fail', null, null],
                ['happier-daemon.ok', true, true],
            ]);

            const notADirectoryPath = join(root, 'not-a-directory');
            await writeFile(notADirectoryPath, 'regular file', 'utf8');
            await expect(discoverHappierServices({
                platform: 'linux',
                roots: [
                    { path: linuxUserRoot, scope: 'user' },
                    { path: notADirectoryPath, scope: 'system' },
                ],
                commands: { run: () => '' },
            })).rejects.toMatchObject({ code: 'service_inventory_unavailable' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
