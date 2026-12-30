import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import { buildLaunchdPlistXml } from '@happier-dev/cli-common/service';
import { afterEach, describe, expect, it, vi } from 'vitest';

const {
    createOutputBuilderMock,
    applyCliUninstallPlanMock,
    uninstallHappierServiceMock,
} = vi.hoisted(() => ({
    createOutputBuilderMock: vi.fn(),
    applyCliUninstallPlanMock: vi.fn(async ({ plan }) => ({
        removedPaths: [plan.installation.path],
        serviceTargets: [],
        actions: plan.kind === 'npm-global-installation'
            ? [{
                command: [plan.command.cmd, ...plan.command.args].join(' '),
                reason: 'npm-global-installation',
            }]
            : [],
    })),
    uninstallHappierServiceMock: vi.fn(async () => undefined),
}));

vi.mock('@happier-dev/cli-common/output', async () => {
    const actual = await vi.importActual<typeof import('@happier-dev/cli-common/output')>('@happier-dev/cli-common/output');
    return {
        ...actual,
        createOutputBuilder: createOutputBuilderMock,
    };
});

vi.mock('@happier-dev/cli-common/happierRuntime', async () => {
    const actual = await vi.importActual<typeof import('@happier-dev/cli-common/happierRuntime')>('@happier-dev/cli-common/happierRuntime');
    return {
        ...actual,
        applyCliUninstallPlan: applyCliUninstallPlanMock,
        discoverHappierServices: (params: Parameters<typeof actual.discoverHappierServices>[0]) => {
            const home = params?.processEnv?.HOME;
            if (!home) throw new Error('Service discovery requires a fixture home');
            return actual.discoverHappierServices({
                ...params,
                roots: [
                    { path: join(home, 'services'), scope: 'user' },
                    ...(params?.platform === 'darwin' ? [{ path: join(home, 'system-services'), scope: 'system' as const }] : []),
                ],
                commands: { run: () => 'ActiveState=active\nSubState=running\n' },
            });
        },
        uninstallHappierService: uninstallHappierServiceMock,
    };
});

import { runSupportCli } from '../cli/runSupportCli.js';
import { runCleanupSupportCommand } from './cleanupSupportCommand.js';
import { collectSupportMaintenanceContext } from '../runtime/collectSupportMaintenanceContext.js';

async function withDaemonServices(
    inventory: 'default' | 'desktop' | 'coexisting' | 'orphan' | 'duplicate' | 'known-pair' | 'unknown-home',
    run: (collect: () => ReturnType<typeof collectSupportMaintenanceContext>, orphanPath: string) => Promise<void>,
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'happier-support-services-'));
    try {
        const processEnv = { HOME: root, HAPPIER_HOME_DIR: join(root, '.happier'), PATH: '' };
        const { currentPath, binaryPath } = resolveInstalledFirstPartyComponentPaths({
            componentId: 'happier-cli',
            channel: 'stable',
            processEnv,
        });
        const servicesDir = join(root, 'services');
        await mkdir(currentPath, { recursive: true });
        await mkdir(servicesDir);

        const desktopEnv = {
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'pinned',
            HAPPIER_DAEMON_SERVICE_MANAGED_BY: 'desktop',
            HAPPIER_HOME_DIR: processEnv.HAPPIER_HOME_DIR,
            HAPPIER_SERVER_URL: 'https://home.example.test',
        };
        const writeService = (label: string, executable: string, env: Record<string, string>) =>
            writeFile(join(servicesDir, `${label}.service`), [
                '[Service]',
                `ExecStart=${JSON.stringify(executable)} daemon start-sync`,
                ...Object.entries(env).map(([name, value]) => `Environment=${name}=${JSON.stringify(value)}`),
                '',
            ].join('\n'));

        if (inventory !== 'desktop') {
            await writeService('happier-daemon.default', binaryPath, {
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
                HAPPIER_HOME_DIR: processEnv.HAPPIER_HOME_DIR,
            });
        }
        if (inventory !== 'default' && inventory !== 'known-pair' && inventory !== 'unknown-home') {
            await writeService('happier-daemon.home', binaryPath, desktopEnv);
        }
        if (inventory === 'orphan') {
            await writeService('happier-daemon.orphan', join(root, 'old', 'happier'), {
                HAPPIER_HOME_DIR: processEnv.HAPPIER_HOME_DIR,
                HAPPIER_SERVER_URL: 'https://old.example.test',
            });
        } else if (inventory === 'duplicate') {
            await writeService('happier-daemon.home-copy', binaryPath, desktopEnv);
        } else if (inventory === 'known-pair' || inventory === 'unknown-home') {
            await writeService('happier-daemon.known-copy', binaryPath, {
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
                HAPPIER_HOME_DIR: processEnv.HAPPIER_HOME_DIR,
            });
        }
        if (inventory === 'unknown-home') {
            const defaultEnv = { HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following' };
            await writeService('happier-daemon.unknown-first', binaryPath, defaultEnv);
            await writeService('happier-daemon.unknown-second', binaryPath, defaultEnv);
        }

        await run(
            () => collectSupportMaintenanceContext({ processEnv, platform: 'linux' }),
            join(servicesDir, 'happier-daemon.orphan.service'),
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

describe('runCleanupSupportCommand', () => {
    function installOutputBuilderMock(): void {
        lines.length = 0;
        createOutputBuilderMock.mockReset();
        createOutputBuilderMock.mockReturnValue({
            line: (value: string) => {
                lines.push(String(value));
            },
            blank: () => {
                lines.push('');
            },
            bullets: (items: readonly string[]) => {
                lines.push(...items.map((item) => `* ${item}`));
            },
            checklist: () => undefined,
            numbered: () => undefined,
            definitionList: (rows: readonly { label: string; value: string }[]) => {
                lines.push(...rows.map((row) => `${row.label}=${row.value}`));
            },
            section: (title: string, build?: (section: any) => void) => {
                lines.push(`[${title}]`);
                build?.({
                    line: (value: string) => {
                        lines.push(String(value));
                    },
                    blank: () => {
                        lines.push('');
                    },
                    bullets: (items: readonly string[]) => {
                        lines.push(...items.map((item) => `* ${item}`));
                    },
                    checklist: () => undefined,
                    numbered: () => undefined,
                    definitionList: (rows: readonly { label: string; value: string }[]) => {
                        lines.push(...rows.map((row) => `${row.label}=${row.value}`));
                    },
                    section: () => undefined,
                    render: () => lines.join('\n'),
                    items: () => [],
                });
            },
            render: () => lines.join('\n'),
            items: () => [],
        });
    }

    const lines: string[] = [];

    afterEach(() => {
        applyCliUninstallPlanMock.mockClear();
        uninstallHappierServiceMock.mockClear();
    });

    it('shows the current background services before the cleanup actions preview', async () => {
        installOutputBuilderMock();
        const result = await runCleanupSupportCommand(
            { json: false, yes: false },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'hdev',
                    currentReleaseChannel: 'preview',
                    services: [
                        {
                            id: 'systemd-user:happier-daemon.preview.cloud',
                            serviceType: 'daemon',
                            platform: 'linux',
                            backend: 'systemd-user',
                            label: 'happier-daemon.preview.cloud',
                            verification: 'verified',
                            targetMode: 'default-following',
                            ring: 'preview',
                            instanceId: 'cloud',
                            scope: 'user',
                            definitionPath: '/home/tester/.config/systemd/user/happier-daemon.preview.cloud.service',
                            executablePath: '/Users/tester/.happier/cli-preview/current/happier',
                            installed: true,
                            running: true,
                            serverUrl: 'https://relay.preview.example.test',
                            publicServerUrl: 'https://relay.preview.example.test',
                        },
                    ],
                    warnings: [
                        {
                            code: 'DAEMON_STARTED_WITH_DIFFERENT_CLI',
                            title: 'Version mismatch',
                            severity: 'warning',
                            details: ['happier daemon restart'],
                        },
                    ],
                }),
                presentation: {
                    banner: (title, options) => `banner:${title}:${options?.subtitle ?? ''}`,
                    bullets: (items) => items.map((item) => `* ${item}`).join('\n'),
                    checklist: () => '',
                    definitionList: (rows) => rows.map((row) => `${row.label}=${row.value}`).join('\n'),
                    sectionTitle: (title) => `[${title}]`,
                },
            },
        );

        expect(result.output).toContain('[Current background service]');
        expect(result.output).toContain('happier-daemon.preview.cloud');
        expect(result.output).toContain('default background service');
        expect(result.output).toContain('running');
        expect(result.output).toContain('[Actions]');
    });

    it('previews manual follow-up commands using the preferred Happier CLI shim', async () => {
        const result = await runCleanupSupportCommand(
            { json: true, yes: false },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'hprev',
                    currentReleaseChannel: 'preview',
                    warnings: [
                        {
                            code: 'DAEMON_STARTED_WITH_DIFFERENT_CLI',
                            title: 'Version mismatch',
                            severity: 'warning',
                            details: ['happier daemon restart'],
                        },
                    ],
                }),
            },
        );

        expect(JSON.parse(result.output)).toEqual({
            ok: true,
            executed: false,
            actions: [
                { command: 'hprev daemon restart', reason: 'DAEMON_STARTED_WITH_DIFFERENT_CLI' },
            ],
        });
    });

    it.each(['default', 'desktop', 'coexisting', 'orphan'] as const)('only removes orphans from the %s service inventory', async (inventory) => {
        await withDaemonServices(inventory, async (collect, orphanPath) => {
            const context = await collect();
            expect(context.services).toHaveLength({ default: 1, desktop: 1, coexisting: 2, orphan: 3 }[inventory]);
            const deps = { collectMaintenanceContext: () => context };
            const preview = await runCleanupSupportCommand({ json: true, yes: false }, deps);
            expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
            const applied = await runCleanupSupportCommand({ json: true, yes: true }, deps);
            const hasOrphan = inventory === 'orphan';

            if (hasOrphan) {
                expect(context.warnings.map((warning) => warning.code)).toContain('ORPHAN_DAEMON_SERVICE');
            } else {
                expect.soft(context.warnings).toEqual([]);
            }
            expect.soft(JSON.parse(preview.output).actions).toEqual(hasOrphan
                ? [expect.objectContaining({ command: 'remove background service happier-daemon.orphan' })]
                : []);
            expect.soft(JSON.parse(applied.output)).toMatchObject({
                executedActions: hasOrphan ? ['remove:happier-daemon.orphan'] : [],
                actions: [],
            });
            expect(uninstallHappierServiceMock.mock.calls).toEqual(hasOrphan
                ? [[expect.objectContaining({ label: 'happier-daemon.orphan', definitionPath: orphanPath })]]
                : []);
        });
    });

    it('warns when two Desktop pins target the same Home', async () => {
        await withDaemonServices('duplicate', async (collect) => {
            const context = await collect();
            expect(context.warnings.map((warning) => warning.code)).toEqual([
                'CONFLICTING_PINNED_DAEMON_SERVICES_FOR_SERVER',
            ]);
        });
    });

    it('keeps the only default service when cleanup prefers a different ring', async () => {
        await withDaemonServices('orphan', async (collect, orphanPath) => {
            const context = await collect();
            const deps = { collectMaintenanceContext: () => ({
                ...context, preferredCliCommand: 'hprev' as const, currentReleaseChannel: 'preview' as const,
            }) };
            const install = { command: 'hprev service install --yes', reason: 'INSTALL_DEFAULT_FOLLOWING_DAEMON_SERVICE' };
            const preview = await runCleanupSupportCommand({ json: true, yes: false }, deps);
            expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
            const applied = await runCleanupSupportCommand({ json: true, yes: true }, deps);

            expect.soft(JSON.parse(preview.output).actions).toEqual([
                expect.objectContaining({ command: 'remove background service happier-daemon.orphan' }),
                install,
            ]);
            expect.soft(JSON.parse(applied.output)).toMatchObject({
                executedActions: ['remove:happier-daemon.orphan'], actions: [install],
            });
            expect(uninstallHappierServiceMock.mock.calls).toEqual([[expect.objectContaining({
                label: 'happier-daemon.orphan', definitionPath: orphanPath,
            })]]);
        });
    });

    it.each(['duplicate default', 'local orphan'] as const)('scopes launchd cleanup to this Home with a %s', async (scenario) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-support-launchd-'));
        const getuid = typeof process.getuid === 'function' ? vi.spyOn(process, 'getuid').mockReturnValue(0) : undefined;
        try {
            const processEnv = { HOME: root, HAPPIER_HOME_DIR: join(root, '.happier'), PATH: '' };
            const { currentPath, binaryPath } = resolveInstalledFirstPartyComponentPaths({
                componentId: 'happier-cli', channel: 'stable', processEnv,
            });
            const userRoot = join(root, 'services');
            const systemRoot = join(root, 'system-services');
            await Promise.all([currentPath, userRoot, systemRoot].map((dir) => mkdir(dir, { recursive: true })));
            const defaultLabel = 'com.happier.cli.daemon.default';
            const orphanLabel = 'com.happier.cli.daemon.orphan';
            const writeService = async (dir: string, label: string, env: Record<string, string>, executable = binaryPath) => {
                const definitionPath = join(dir, `${label}.plist`);
                await writeFile(definitionPath, buildLaunchdPlistXml({
                    label, programArgs: [executable, 'daemon', 'start-sync'], env,
                    stdoutPath: join(root, 'stdout'), stderrPath: join(root, 'stderr'),
                }));
                return definitionPath;
            };
            const localHome = { HAPPIER_HOME_DIR: processEnv.HAPPIER_HOME_DIR };
            // The foreign default is in the preferred user scope and sorts before the local default.
            await writeService(userRoot, 'com.happier.cli.daemon.away', {
                HAPPIER_HOME_DIR: join(root, '.other'), HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            });
            await writeService(userRoot, 'com.happier.cli.daemon.desktop', {
                ...localHome, HAPPIER_DAEMON_SERVICE_MANAGED_BY: 'desktop', HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'pinned',
                HAPPIER_SERVER_URL: 'https://home.example.test',
            });
            const duplicate = scenario === 'duplicate default';
            if (duplicate) await writeService(userRoot, defaultLabel, localHome);
            const target = duplicate
                ? await writeService(systemRoot, defaultLabel, localHome)
                : await writeService(userRoot, orphanLabel, localHome, join(root, 'old', 'happier'));
            const context = await collectSupportMaintenanceContext({ processEnv, platform: 'darwin' });
            expect(context.services).toHaveLength(duplicate ? 4 : 3);
            const deps = { collectMaintenanceContext: () => context };
            const preview = await runCleanupSupportCommand({ json: true, yes: false }, deps);
            expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
            const applied = await runCleanupSupportCommand({ json: true, yes: true }, deps);
            const removal = duplicate ? defaultLabel : orphanLabel;
            const install = { command: 'happier service install --yes', reason: 'INSTALL_DEFAULT_FOLLOWING_DAEMON_SERVICE' };
            expect.soft(JSON.parse(preview.output).actions).toEqual([
                expect.objectContaining({ command: `remove background service ${removal}` }),
                ...(duplicate ? [] : [install]),
            ]);
            expect.soft(JSON.parse(applied.output)).toMatchObject({
                executedActions: [`remove:${removal}`], actions: duplicate ? [] : [install],
            });
            expect(uninstallHappierServiceMock.mock.calls).toEqual([[expect.objectContaining({
                label: removal, definitionPath: target, scope: duplicate ? 'system' : 'user',
            })]]);
        } finally {
            getuid?.mockRestore();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('warns in preview and apply and leaves all services alone when a default has unknown Home', async () => {
        await withDaemonServices('unknown-home', async (collectMaintenanceContext) => {
            const context = await collectMaintenanceContext();
            expect(context.services?.filter((service) => service.happierHomeDir === null)).toEqual([
                expect.objectContaining({ label: 'happier-daemon.unknown-first', instanceId: null }),
                expect.objectContaining({ label: 'happier-daemon.unknown-second', instanceId: null }),
            ]);
            expect(context.warnings).toContainEqual(expect.objectContaining({
                code: 'DUPLICATE_DEFAULT_FOLLOWING_DAEMON_SERVICE',
            }));

            const run = (...flags: string[]) => runSupportCli(['cleanup', ...flags], {
                collectMaintenanceContext: () => context,
                stdout: { write: () => {} },
            });
            const preview = await run('--json');
            const applied = await run('--json', '--yes');
            const warning = /missing Happier home metadata.*unknown-first\.service.*unknown-second\.service/u;
            expect.soft(JSON.parse(preview.stdout)).toMatchObject({ executed: false, actions: [] });
            expect.soft(JSON.parse(applied.stdout)).toMatchObject({ executedActions: [], actions: [] });
            for (const result of [preview, applied]) {
                expect.soft((JSON.parse(result.stdout).manualWarnings ?? []).join('\n')).toMatch(warning);
            }
            for (const flags of [[], ['--yes']]) {
                installOutputBuilderMock();
                const result = await run(...flags);
                expect.soft(result.stdout).toMatch(warning);
            }
            expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
            expect(applyCliUninstallPlanMock).not.toHaveBeenCalled();
        });
    });

    it('removes the duplicate when both default services have a known Home', async () => {
        await withDaemonServices('known-pair', async (collectMaintenanceContext) => {
            const result = await runSupportCli(['cleanup', '--json', '--yes'], {
                collectMaintenanceContext,
                stdout: { write: () => {} },
            });
            expect(JSON.parse(result.stdout).executedActions).toEqual(['remove:happier-daemon.known-copy']);
            expect(uninstallHappierServiceMock.mock.calls).toEqual([[expect.objectContaining({
                label: 'happier-daemon.known-copy',
            })]]);
        });
    });

    it.each(['cleanup', 'repair'])('only previews `%s --dry-run --yes`', async (command) => {
        uninstallHappierServiceMock.mockClear();
        applyCliUninstallPlanMock.mockClear();
        const run = (...flags: string[]) => runSupportCli([command, '--json', ...flags], {
            collectMaintenanceContext: async () => ({
                preferredCliCommand: 'happier',
                currentReleaseChannel: 'stable',
                services: [{
                    id: 'launchd:com.happier.cli.daemon.cloud',
                    serviceType: 'daemon',
                    platform: 'darwin',
                    backend: 'launchd',
                    label: 'com.happier.cli.daemon.cloud',
                    verification: 'verified',
                    targetMode: 'pinned',
                    ring: 'stable',
                    instanceId: 'cloud',
                    scope: 'user',
                    definitionPath: '/Users/tester/Library/LaunchAgents/com.happier.cli.daemon.cloud.plist',
                    executablePath: '/tmp/orphaned/happier',
                    installed: true,
                    running: false,
                }],
                warnings: [{ code: 'ORPHAN_DAEMON_SERVICE', title: 'Orphan daemon', severity: 'warning' }],
            }),
            stdout: { write: () => {} },
            stderr: { write: () => {} },
        });

        const preview = await run('--dry-run', '--yes');

        expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
        expect(applyCliUninstallPlanMock).not.toHaveBeenCalled();
        expect(preview).toEqual(await run());
        expect(JSON.parse(preview.stdout)).toMatchObject({
            executed: false,
            actions: expect.arrayContaining([
                expect.objectContaining({ command: 'remove background service com.happier.cli.daemon.cloud' }),
            ]),
        });
    });

    it('does not delegate service cleanup through the installed CLI when --yes is provided', async () => {
        const result = await runCleanupSupportCommand(
            { json: true, yes: true },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'happier',
                    currentReleaseChannel: 'stable',
                    services: [
                        {
                            id: 'launchd:com.happier.cli.daemon.cloud',
                            serviceType: 'daemon',
                            platform: 'darwin',
                            backend: 'launchd',
                            label: 'com.happier.cli.daemon.cloud',
                            verification: 'verified',
                            targetMode: 'pinned',
                            ring: 'stable',
                            instanceId: 'cloud',
                            scope: 'user',
                            definitionPath: '/Users/tester/Library/LaunchAgents/com.happier.cli.daemon.cloud.plist',
                            executablePath: '/tmp/orphaned/happier',
                            installed: true,
                            running: false,
                            serverUrl: 'https://api.happier.dev',
                            publicServerUrl: 'https://api.happier.dev',
                        },
                    ],
                    warnings: [
                        {
                            code: 'ORPHAN_DAEMON_SERVICE',
                            title: 'Orphan daemon',
                            severity: 'warning',
                            details: ['happier service repair --yes'],
                        },
                    ],
                }),
            },
        );

        expect(JSON.parse(result.output)).toEqual(expect.objectContaining({
            ok: true,
            executed: true,
            executedActions: ['remove:com.happier.cli.daemon.cloud'],
        }));
        expect(uninstallHappierServiceMock).toHaveBeenCalledTimes(1);
    });

    it('renders a human-readable applied summary when --yes is provided without --json', async () => {
        installOutputBuilderMock();
        const result = await runCleanupSupportCommand(
            { json: false, yes: true },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'happier',
                    currentReleaseChannel: 'stable',
                    installations: {
                        get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
                        activeInvocation: null,
                        installations: [
                            {
                                id: 'npmGlobal:/opt/homebrew/bin/happier',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/bin/happier',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli/bin/happier.mjs',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 0,
                                managedRoot: '/opt/homebrew',
                                packageManager: null,
                            },
                            {
                                id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                shimName: null,
                                onPath: false,
                                managedRoot: '/opt/homebrew',
                                packageManager: {
                                    kind: 'npmGlobal',
                                    executablePath: '/opt/homebrew/bin/npm',
                                    packageName: '@happier-dev/cli',
                                },
                            },
                            {
                                id: 'managed:stable:/Users/tester/.happier/cli/current',
                                source: 'firstPartyManaged',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '2.0.0',
                                path: '/Users/tester/.happier/cli/current',
                                realPath: '/Users/tester/.happier/cli/current',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 1,
                                managedRoot: '/Users/tester/.happier/cli',
                                packageManager: null,
                            },
                        ],
                    },
                    services: [],
                    warnings: [{
                        code: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH',
                        title: 'Multiple installs on PATH',
                        severity: 'warning',
                        details: ['happier doctor --json'],
                    }],
                }),
                presentation: {
                    banner: (title, options) => `banner:${title}:${options?.subtitle ?? ''}`,
                    bullets: (items) => items.map((item) => `* ${item}`).join('\n'),
                    checklist: () => '',
                    definitionList: (rows) => rows.map((row) => `${row.label}=${row.value}`).join('\n'),
                    sectionTitle: (title) => `[${title}]`,
                },
            },
        );

        expect(result.executed).toBe(true);
        expect(result.output).toContain('banner:Support cleanup applied:1 action(s)');
        expect(result.output).toContain('[Applied]');
        expect(result.output).toContain('/Users/tester/.happier/cli/current');
        expect(result.output).not.toContain('"executedActions"');
    });

    it('previews direct PATH-install cleanup actions for duplicate happier shims', async () => {
        const result = await runCleanupSupportCommand(
            { json: true, yes: false },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'happier',
                    currentReleaseChannel: 'stable',
                    installations: {
                        get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
                        activeInvocation: null,
                        installations: [
                            {
                                id: 'npmGlobal:/opt/homebrew/bin/happier',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/bin/happier',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli/bin/happier.mjs',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 0,
                                managedRoot: '/opt/homebrew',
                                packageManager: null,
                            },
                            {
                                id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                shimName: null,
                                onPath: false,
                                managedRoot: '/opt/homebrew',
                                packageManager: {
                                    kind: 'npmGlobal',
                                    executablePath: '/opt/homebrew/bin/npm',
                                    packageName: '@happier-dev/cli',
                                },
                            },
                            {
                                id: 'managed:stable:/Users/tester/.happier/cli/current',
                                source: 'firstPartyManaged',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '2.0.0',
                                path: '/Users/tester/.happier/cli/current',
                                realPath: '/Users/tester/.happier/cli/current',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 1,
                                managedRoot: '/Users/tester/.happier/cli',
                                packageManager: null,
                            },
                        ],
                    },
                    services: [],
                    warnings: [{
                        code: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH',
                        title: 'Multiple installs on PATH',
                        severity: 'warning',
                        details: ['happier doctor --json'],
                    }],
                }),
            },
        );

        expect(JSON.parse(result.output)).toEqual({
            ok: true,
            executed: false,
            actions: [
                {
                    command: 'uninstall Happier CLI at /Users/tester/.happier/cli/current',
                    reason: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH',
                },
            ],
        });
        expect(applyCliUninstallPlanMock).not.toHaveBeenCalled();
    });

    it('previews root-required background-service cleanup as manual follow-up when not running as root', async () => {
        const getuidSpy = typeof process.getuid === 'function'
            ? vi.spyOn(process, 'getuid').mockReturnValue(501)
            : null;
        try {
            const result = await runCleanupSupportCommand(
                { json: true, yes: false },
                {
                    collectMaintenanceContext: async () => ({
                        preferredCliCommand: 'happier',
                        currentReleaseChannel: 'stable',
                        services: [
                            {
                                id: 'systemd-user:happier-daemon.stable.cloud.user',
                                serviceType: 'daemon',
                                platform: 'linux',
                                backend: 'systemd-user',
                                label: 'happier-daemon.stable.cloud.user',
                                verification: 'verified',
                                targetMode: 'default-following',
                                ring: 'stable',
                                instanceId: 'cloud-user',
                                scope: 'user',
                                definitionPath: '/home/tester/.config/systemd/user/happier-daemon.stable.cloud.user.service',
                                executablePath: '/opt/happier/bin/happier',
                                installed: true,
                                running: true,
                                happierHomeDir: '/home/tester/.happier',
                                serverUrl: 'https://api.happier.dev',
                                publicServerUrl: 'https://api.happier.dev',
                            },
                            {
                                id: 'systemd-system:happier-daemon.stable.cloud',
                                serviceType: 'daemon',
                                platform: 'linux',
                                backend: 'systemd-system',
                                label: 'happier-daemon.stable.cloud',
                                verification: 'verified',
                                targetMode: 'default-following',
                                ring: 'stable',
                                instanceId: 'cloud-system',
                                scope: 'system',
                                definitionPath: '/etc/systemd/system/happier-daemon.stable.cloud.service',
                                executablePath: '/opt/happier/bin/happier',
                                installed: true,
                                running: true,
                                happierHomeDir: '/home/tester/.happier',
                                serverUrl: 'https://api.happier.dev',
                                publicServerUrl: 'https://api.happier.dev',
                            },
                        ],
                        warnings: [
                            {
                                code: 'DUPLICATE_DEFAULT_FOLLOWING_DAEMON_SERVICE',
                                title: 'Duplicate daemon services',
                                severity: 'warning',
                                details: ['happier service repair --yes'],
                            },
                        ],
                    }),
                },
            );

            expect(JSON.parse(result.output)).toEqual({
                ok: true,
                executed: false,
                actions: [
                    {
                        command: 'sudo npx @happier-dev/support cleanup --yes',
                        reason: 'SYSTEM_BACKGROUND_SERVICE_REPAIR_REQUIRES_ROOT',
                    },
                ],
            });
        } finally {
            getuidSpy?.mockRestore();
        }
    });

    it('executes direct PATH-install cleanup actions for duplicate happier shims', async () => {
        const result = await runCleanupSupportCommand(
            { json: true, yes: true },
            {
                collectMaintenanceContext: async () => ({
                    preferredCliCommand: 'happier',
                    currentReleaseChannel: 'stable',
                    installations: {
                        get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
                        activeInvocation: null,
                        installations: [
                            {
                                id: 'npmGlobal:/opt/homebrew/bin/happier',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/bin/happier',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli/bin/happier.mjs',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 0,
                                managedRoot: '/opt/homebrew',
                                packageManager: null,
                            },
                            {
                                id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                source: 'npmGlobal',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '1.0.0',
                                path: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
                                shimName: null,
                                onPath: false,
                                managedRoot: '/opt/homebrew',
                                packageManager: {
                                    kind: 'npmGlobal',
                                    executablePath: '/opt/homebrew/bin/npm',
                                    packageName: '@happier-dev/cli',
                                },
                            },
                            {
                                id: 'managed:stable:/Users/tester/.happier/cli/current',
                                source: 'firstPartyManaged',
                                components: ['happier-cli', 'happier-daemon'],
                                ring: 'stable',
                                version: '2.0.0',
                                path: '/Users/tester/.happier/cli/current',
                                realPath: '/Users/tester/.happier/cli/current',
                                shimName: 'happier',
                                onPath: true,
                                pathOrder: 1,
                                managedRoot: '/Users/tester/.happier/cli',
                                packageManager: null,
                            },
                        ],
                    },
                    services: [],
                    warnings: [{
                        code: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH',
                        title: 'Multiple installs on PATH',
                        severity: 'warning',
                        details: ['happier doctor --json'],
                    }],
                }),
            },
        );

        expect(JSON.parse(result.output)).toEqual({
            ok: true,
            executed: true,
            executedActions: ['uninstall:/Users/tester/.happier/cli/current'],
            actions: [],
        });
        expect(applyCliUninstallPlanMock).toHaveBeenCalledTimes(1);
    });

    it('leaves system-scoped background-service cleanup as manual follow-up when not running as root', async () => {
        const getuidSpy = typeof process.getuid === 'function'
            ? vi.spyOn(process, 'getuid').mockReturnValue(501)
            : null;
        try {
            const result = await runCleanupSupportCommand(
                { json: true, yes: true },
                {
                    collectMaintenanceContext: async () => ({
                        preferredCliCommand: 'happier',
                        currentReleaseChannel: 'stable',
                        services: [
                            {
                                id: 'systemd-user:happier-daemon.stable.cloud.user',
                                serviceType: 'daemon',
                                platform: 'linux',
                                backend: 'systemd-user',
                                label: 'happier-daemon.stable.cloud.user',
                                verification: 'verified',
                                targetMode: 'default-following',
                                ring: 'stable',
                                instanceId: 'cloud-user',
                                scope: 'user',
                                definitionPath: '/home/tester/.config/systemd/user/happier-daemon.stable.cloud.user.service',
                                executablePath: '/opt/happier/bin/happier',
                                installed: true,
                                running: true,
                                happierHomeDir: '/home/tester/.happier',
                                serverUrl: 'https://api.happier.dev',
                                publicServerUrl: 'https://api.happier.dev',
                            },
                            {
                                id: 'systemd-system:happier-daemon.stable.cloud',
                                serviceType: 'daemon',
                                platform: 'linux',
                                backend: 'systemd-system',
                                label: 'happier-daemon.stable.cloud',
                                verification: 'verified',
                                targetMode: 'default-following',
                                ring: 'stable',
                                instanceId: 'cloud-system',
                                scope: 'system',
                                definitionPath: '/etc/systemd/system/happier-daemon.stable.cloud.service',
                                executablePath: '/opt/happier/bin/happier',
                                installed: true,
                                running: true,
                                happierHomeDir: '/home/tester/.happier',
                                serverUrl: 'https://api.happier.dev',
                                publicServerUrl: 'https://api.happier.dev',
                            },
                        ],
                        warnings: [
                            {
                                code: 'DUPLICATE_DEFAULT_FOLLOWING_DAEMON_SERVICE',
                                title: 'Duplicate daemon services',
                                severity: 'warning',
                                details: ['happier service repair --yes'],
                            },
                        ],
                    }),
                },
            );

            expect(JSON.parse(result.output)).toEqual({
                ok: true,
                executed: true,
                executedActions: [],
                actions: [
                    {
                        command: 'sudo npx @happier-dev/support cleanup --yes',
                        reason: 'SYSTEM_BACKGROUND_SERVICE_REPAIR_REQUIRES_ROOT',
                    },
                ],
            });
            expect(uninstallHappierServiceMock).not.toHaveBeenCalled();
        } finally {
            getuidSpy?.mockRestore();
        }
    });
});
