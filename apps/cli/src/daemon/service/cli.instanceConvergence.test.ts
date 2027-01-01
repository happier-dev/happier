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
    vi.resetModules();
});

it.each([
    { platform: 'darwin', ring: 'stable', releaseChannel: 'stable', ringArgs: [] },
    { platform: 'linux', ring: 'publicdev', releaseChannel: 'dev', ringArgs: ['--ring', 'dev'] },
] as const)('converges a pinned $ring install on $platform for an environment-selected Home', async ({ platform, ring, releaseChannel, ringArgs }) => {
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
            const statePath = join(homeDir, 'servers/full-live-qa-b/daemon.state.json');
            // The service manager and its launched process are the OS boundary; planning, installed-definition
            // checks, persistence, relay selection and daemon ownership remain real.
            vi.doMock('node:child_process', async (importOriginal) => ({
                ...await importOriginal<typeof import('node:child_process')>(),
                spawnSync: vi.fn((command: string, args: readonly string[] = []) => {
                    if (command === 'systemctl' || command === 'launchctl') lifecycleCommands.push([...args]);
                    if ((command === 'systemctl' && args[1] === 'stop') || (command === 'launchctl' && args[0] === 'bootout')) {
                        serviceStarted = false;
                        rmSync(statePath, { force: true });
                    }
                    if ((command === 'launchctl' && args[0] === 'bootstrap')
                        || (command === 'systemctl' && args[1] === 'restart')) {
                        serviceStarted = true;
                        mkdirSync(dirname(statePath), { recursive: true });
                        writeFileSync(statePath, JSON.stringify({
                            pid: daemonOwner.pid,
                            httpPort: controlPort,
                            controlToken,
                            startedAt: Date.now(),
                            startedWithCliVersion: currentVersion,
                            startedWithPublicReleaseChannel: releaseChannel,
                            startupSource: 'background-service',
                            serviceLabel,
                        } satisfies DaemonLocallyPersistedState));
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
            const instanceArgs = ['--instance', 'full-live-qa-b', ...ringArgs, '--json'];
            const runService = async (action: string, args: string[] = []) => {
                const output = captureStdoutJsonOutput<{ ok: boolean; error?: string; reason?: string; serviceStep?: string }>();
                try {
                    await runDaemonServiceCliCommand({ argv: [action, ...instanceArgs, ...args] });
                    const result = output.json();
                    expect(result.ok, [action, ...args, result.error, result.reason, result.serviceStep].filter(Boolean).join(' ')).toBe(true);
                } finally {
                    output.restore();
                }
            };
            await runService('install', ['--autostart', 'on-demand']);
            expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel, startedWithPublicReleaseChannel: releaseChannel });
            await runService('stop');
            expect(await readDaemonState()).toBeNull();
            const installedPath = resolveDaemonServicePaths(resolveDaemonServiceCliRuntimeFromEnv({
                channel: ring, targetMode: 'pinned', instanceId: 'full-live-qa-b',
            })).installedPath;
            const definition = readFileSync(installedPath, 'utf8');
            lifecycleCommands.length = 0;
            await runService('install');
            expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel, startedWithPublicReleaseChannel: releaseChannel });
            expect(readFileSync(installedPath, 'utf8')).toBe(definition);
            if (platform === 'linux') expect(lifecycleCommands.some(args => args.includes('enable'))).toBe(false);
            await runService('stop');
            await runService('install', ['--keep-disabled']);
            expect(await readDaemonState()).toBeNull();
            expect(readFileSync(installedPath, 'utf8')).toBe(definition);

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
                httpPort: 43125,
                startedAt: Date.now(),
                startedWithCliVersion: currentVersion,
                startupSource: 'manual',
            } satisfies DaemonLocallyPersistedState));
            await runService('install', ['--takeover']);
            expect(stopManualOwner).toHaveBeenCalledOnce();
            expect(await readDaemonState()).toMatchObject({ pid: daemonOwner.pid, serviceLabel });
            expect(readFileSync(installedPath, 'utf8')).toBe(definition);
        } finally {
            expect(await daemonOwner.kill()).toBe(true);
        }
    });
});
