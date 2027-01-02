import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlTokenHeader';
import { spawnDaemonLifecycleOwner } from '@/testkit/process/daemonLifecycleOwner';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import type { DaemonLocallyPersistedState } from '@/persistence';

import { resolveDaemonServiceLaunchdLabel } from './plan';

afterEach(() => {
    vi.doUnmock('node:child_process');
    vi.doUnmock('./commandExistsInPath');
    vi.doUnmock('node:os');
    vi.doUnmock('node:fs');
    vi.doUnmock('node:fs/promises');
    vi.doUnmock('@happier-dev/cli-common/firstPartyRuntime');
    vi.resetModules();
});

it.each([
    { platform: 'darwin', ring: 'stable', releaseChannel: 'stable', ringArgs: [], system: false },
    { platform: 'linux', ring: 'publicdev', releaseChannel: 'dev', ringArgs: ['--ring', 'dev'], system: false },
    { platform: 'linux', ring: 'stable', releaseChannel: 'stable', ringArgs: [], system: true },
] as const)('converges a pinned $ring install on $platform for an environment-selected Home (system: $system)', async ({ platform, ring, releaseChannel, ringArgs, system }) => {
    const serviceLabel = resolveDaemonServiceLaunchdLabel('full-live-qa-b', ring);
    await withConfiguredDaemonTestHome({
        prefix: 'happier-service-instance-convergence-',
        env: {
            HAPPIER_DAEMON_SERVICE_PLATFORM: platform,
            HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: undefined,
            HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: undefined,
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined,
            HAPPIER_ACTIVE_SERVER_ID: 'full-live-qa-b',
            HAPPIER_SERVER_URL: 'http://127.0.0.1:43282',
            HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined,
            HAPPIER_WEBAPP_URL: undefined,
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: undefined,
            HAPPIER_DAEMON_SERVICE_INSTANCE_ID: undefined,
            HAPPIER_DAEMON_SERVICE_SERVER_URL: undefined,
            HAPPIER_DAEMON_SERVICE_PUBLIC_SERVER_URL: undefined,
            HAPPIER_DAEMON_SERVICE_WEBAPP_URL: undefined,
            HAPPIER_DAEMON_SERVICE_NODE_PATH: process.execPath,
            HAPPIER_DAEMON_SERVICE_ENTRY_PATH: join(process.cwd(), 'src/index.ts'),
            HAPPIER_DAEMON_SERVICE_MANAGED_BY: 'desktop',
            HAPPIER_DAEMON_SERVICE_BUNDLE_ID: 'dev.happier.app.fullqa02',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            HAPPIER_DAEMON_SERVICE_CHANNEL: undefined,
            HAPPIER_DAEMON_SERVICE_OWNERSHIP_WAIT_TIMEOUT_MS: '250',
            HAPPIER_DAEMON_SERVICE_OWNERSHIP_WAIT_POLL_MS: '10',
            HAPPIER_DAEMON_SERVICE_OWNERSHIP_STABLE_MS: '20',
        },
    }, async ({ homeDir }) => {
        await writeDaemonSettingsFixture(homeDir, {
            activeServerId: 'cloud',
            servers: {
                cloud: { id: 'cloud', name: 'Cloud', serverUrl: 'https://api.happier.dev', webappUrl: 'https://app.happier.dev' },
                'full-live-qa-b': { id: 'full-live-qa-b', name: 'QA B', serverUrl: 'http://127.0.0.1:43282', webappUrl: 'http://127.0.0.1:43282' },
            },
        });
        vi.resetModules();
        if (system) {
            process.env.HAPPIER_DAEMON_SERVICE_USER_HOME_DIR = homeDir;
            process.env.HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR = homeDir;
            // Redirect the system-unit filesystem and root privilege check to the test boundary.
            const uid = vi.spyOn(process, 'getuid').mockReturnValue(0);
            onTestFinished(() => uid.mockRestore());
            const redirect = (path: unknown) => typeof path === 'string' && path.startsWith('/etc/systemd/system')
                ? path.replace('/etc/systemd/system', join(homeDir, 'systemd')) : path;
            vi.doMock('node:fs', async (importOriginal) => {
                const fs = await importOriginal<typeof import('node:fs')>();
                return { ...fs,
                    existsSync: (path: Parameters<typeof fs.existsSync>[0]) => Reflect.apply(fs.existsSync, fs, [redirect(path)]),
                    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => Reflect.apply(fs.readFileSync, fs, [redirect(args[0]), ...args.slice(1)]),
                    readdirSync: (...args: Parameters<typeof fs.readdirSync>) => Reflect.apply(fs.readdirSync, fs, [redirect(args[0]), ...args.slice(1)]),
                };
            });
            vi.doMock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
                const runtime = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
                return { ...runtime, withDesktopResourceOwnership: (input: Parameters<typeof runtime.withDesktopResourceOwnership>[0]) =>
                    runtime.withDesktopResourceOwnership({ ...input, resourcePath: redirect(input.resourcePath) as string }),
                };
            });
            vi.doMock('node:fs/promises', async (importOriginal) => {
                const fs = await importOriginal<typeof import('node:fs/promises')>();
                return { ...fs,
                    mkdir: (...args: Parameters<typeof fs.mkdir>) => Reflect.apply(fs.mkdir, fs, [redirect(args[0]), ...args.slice(1)]),
                    writeFile: (...args: Parameters<typeof fs.writeFile>) => Reflect.apply(fs.writeFile, fs, [redirect(args[0]), ...args.slice(1)]),
                    readFile: (...args: Parameters<typeof fs.readFile>) => Reflect.apply(fs.readFile, fs, [redirect(args[0]), ...args.slice(1)]),
                    readdir: (...args: Parameters<typeof fs.readdir>) => Reflect.apply(fs.readdir, fs, [redirect(args[0]), ...args.slice(1)]),
                    chmod: (...args: Parameters<typeof fs.chmod>) => Reflect.apply(fs.chmod, fs, [redirect(args[0]), ...args.slice(1)]),
                    lstat: (...args: Parameters<typeof fs.lstat>) => Reflect.apply(fs.lstat, fs, [redirect(args[0]), ...args.slice(1)]),
                };
            });
        }
        const daemonOwner = spawnDaemonLifecycleOwner();
        try {
            // The pinned service only needs the daemon's authenticated ping boundary.
            const controlToken = 'fixture-control';
            const controlServer = createServer((request, response) => {
                request.resume();
                if (request.method !== 'POST' || request.url !== '/ping') {
                    response.writeHead(404).end();
                } else if (request.headers[DAEMON_CONTROL_TOKEN_HEADER] !== controlToken) {
                    response.writeHead(401).end();
                } else {
                    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok' }));
                }
            });
            controlServer.listen(0, '127.0.0.1');
            await once(controlServer, 'listening');
            onTestFinished(() => new Promise<void>(resolve => controlServer.close(() => resolve())));
            const address = controlServer.address();
            if (!address || typeof address === 'string') throw new Error('Missing daemon control fixture address');
            const controlPort = address.port;
            // Keep the OS user home disposable without adding service-specific home overrides
            // absent from the reported command environment.
            vi.doMock('node:os', async (importOriginal) => {
                const actual = await importOriginal<typeof import('node:os')>();
                return {
                    ...actual,
                    homedir: () => homeDir,
                    userInfo: () => ({ ...actual.userInfo(), homedir: homeDir }),
                };
            });
            // The worker is isolated from the installed services on the host.
            vi.doMock('./commandExistsInPath', () => ({ commandExistsInPath: () => true }));
            let serviceStarted = false;
            let currentVersion = '';
            const lifecycleCommands: string[][] = [];
            let pendingOwner: ReturnType<typeof setTimeout> | undefined;
            onTestFinished(() => { if (pendingOwner) clearTimeout(pendingOwner); });
            const systemctlAction = (args: readonly string[]) => args[system ? 0 : 1];
            const statePath = join(homeDir, 'servers/full-live-qa-b/daemon.state.json');
            // The service manager and its launched process are the OS boundary; planning, installed-definition
            // checks, persistence, relay selection and daemon ownership remain real.
            vi.doMock('node:child_process', async (importOriginal) => ({
                ...await importOriginal<typeof import('node:child_process')>(),
                spawnSync: vi.fn((command: string, args: readonly string[] = []) => {
                    if (command === 'systemctl' || command === 'launchctl') lifecycleCommands.push([...args]);
                    if ((command === 'systemctl' && systemctlAction(args) === 'stop') || (command === 'launchctl' && args[0] === 'bootout')) {
                        serviceStarted = false;
                        rmSync(statePath, { force: true });
                    }
                    if ((command === 'launchctl' && args[0] === 'bootstrap')
                        || (command === 'systemctl' && systemctlAction(args) === 'restart')) {
                        serviceStarted = true;
                        mkdirSync(dirname(statePath), { recursive: true });
                        const publishOwner = () => writeFileSync(statePath, JSON.stringify({
                            pid: daemonOwner.pid,
                            httpPort: controlPort,
                            controlToken,
                            startedAt: Date.now(),
                            startedWithCliVersion: currentVersion,
                            startedWithPublicReleaseChannel: releaseChannel,
                            startupSource: 'background-service',
                            serviceLabel,
                        } satisfies DaemonLocallyPersistedState));
                        if (system) pendingOwner = setTimeout(publishOwner, 35);
                        else publishOwner();
                    }
                    return {
                        status: command === 'launchctl' && args[0] === 'print' && !serviceStarted ? 1 : 0,
                        stdout: Buffer.from(command === 'launchctl' && args[0] === 'print' && serviceStarted
                            ? 'state = running\nruns = 1\n' : ''),
                        stderr: Buffer.from(''),
                    };
                }),
            }));

            const [{ runDaemonServiceCliCommand, resolveDaemonServicePaths, resolveDaemonServiceCliRuntimeFromEnv }, { configuration }, { readDaemonState }] = await Promise.all([
                import('./cli'),
                import('@/configuration'),
                import('@/persistence'),
            ]);
            currentVersion = configuration.currentCliVersion;
            const modeArgs = system ? ['--mode', 'system', '--system-user', 'fixture'] : [];
            const instanceArgs = ['--instance', 'full-live-qa-b', ...ringArgs, ...modeArgs, '--json'];
            const runService = async (action: string, args: string[] = [], expectedError?: string) => {
                const priorExitCode = process.exitCode;
                const output = captureStdoutJsonOutput<{ ok: boolean; error?: string; reason?: string; serviceStep?: string }>();
                try {
                    await runDaemonServiceCliCommand({ argv: [action, ...instanceArgs, ...args] });
                    const result = output.json();
                    if (expectedError) {
                        expect(result).toMatchObject({ ok: false, error: expectedError });
                        return;
                    }
                    expect(result.ok, [action, ...args, result.error, result.reason, result.serviceStep].filter(Boolean).join(' ')).toBe(true);
                } finally {
                    output.restore();
                    process.exitCode = priorExitCode;
                }
            };
            let priorDefinition: { path: string; content: string } | undefined;
            if (!system) {
                await runService('install', ['--autostart', 'on-demand']);
                expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel, startedWithPublicReleaseChannel: releaseChannel });
                await runService('stop');
                expect(await readDaemonState()).toBeNull();
                const installedPath = resolveDaemonServicePaths(resolveDaemonServiceCliRuntimeFromEnv({
                    channel: ring, targetMode: 'pinned', instanceId: 'full-live-qa-b',
                })).installedPath;
                const definition = readFileSync(installedPath, 'utf8');
                priorDefinition = { path: installedPath, content: definition };
                lifecycleCommands.length = 0;
                await runService('install');
                expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel, startedWithPublicReleaseChannel: releaseChannel });
                expect(readFileSync(installedPath, 'utf8')).toBe(definition);
                if (platform === 'linux') expect(lifecycleCommands.some(args => args.includes('enable'))).toBe(false);
                await runService('stop');
                await runService('install', ['--keep-disabled']);
                expect(await readDaemonState()).toBeNull();
                expect(readFileSync(installedPath, 'utf8')).toBe(definition);
            }

            // The local control transport stops the manual owner before the service manager starts its replacement.
            const controlClient = await import('@/daemon/controlClient');
            const stopManualOwner = vi.spyOn(controlClient, 'stopDaemon').mockImplementation(async () => {
                rmSync(statePath, { force: true });
                return { status: 'stopped', method: 'graceful' };
            });
            onTestFinished(() => { stopManualOwner.mockRestore(); });
            mkdirSync(dirname(statePath), { recursive: true });
            writeFileSync(statePath, JSON.stringify({
                pid: daemonOwner.pid,
                httpPort: controlPort,
                controlToken,
                startedAt: Date.now(),
                startedWithCliVersion: currentVersion,
                startupSource: 'manual',
            } satisfies DaemonLocallyPersistedState));
            if (system) {
                await runService('install', [], 'owner_conflict');
                expect(stopManualOwner).not.toHaveBeenCalled();
                expect(lifecycleCommands.some(args => args.includes('restart'))).toBe(false);
            }
            await runService('install', ['--takeover']);
            expect(stopManualOwner).toHaveBeenCalledOnce();
            expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel });
            if (priorDefinition) expect(readFileSync(priorDefinition.path, 'utf8')).toBe(priorDefinition.content);
        } finally {
            expect(await daemonOwner.kill()).toBe(true);
        }
    });
});
