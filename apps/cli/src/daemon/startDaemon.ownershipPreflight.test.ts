import { readFile } from 'node:fs/promises';
import type { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import { chmodSync, mkdirSync, watch, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnSleepyDetachedProcess, spawnStoppableHttpDaemon } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { projectPath } from '@/projectPath';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { waitForProcessExit } from '@/testkit/process/spawn';

// Collect the real startup graph before individual behavior-test deadlines.
// Runtime state still reloads from each test's own persisted OS fixtures.
await withTempDir('happier-start-daemon-collect-', async (homeDir) => {
    const collectionEnv = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    try {
        collectionEnv.patch({ HAPPIER_HOME_DIR: homeDir });
        await import('./startDaemon');
    } finally {
        collectionEnv.restore();
        vi.resetModules();
    }
});

let ownerProcess: ReturnType<typeof spawnSleepyDetachedProcess> | undefined;
function spawnOwner() {
    ownerProcess ??= spawnSleepyDetachedProcess([join(projectPath(), 'package-dist/index.mjs'), 'daemon', 'start-sync']);
    return ownerProcess;
}

/** A running daemon that answers its own control calls and ends when it is asked to stop. */
async function spawnControlledOwner() {
    const httpPort = await reserveEphemeralPort();
    const owner = spawnStoppableHttpDaemon(httpPort, 200, { controlToken: 'control-token' });
    ownerProcess = owner;
    expect(await waitForHttpReady(httpPort)).toBe(true);
    return { pid: owner.pid, httpPort, controlToken: 'control-token' };
}

/** A computer whose service manager can be asked; the test Home's own PATH has no commands. */
function provideSystemctl(homeDir: string): string {
    const bin = join(homeDir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'systemctl'), 0o755);
    return bin;
}

async function expectCredentialGateReached(expected: boolean) {
    const { logger } = await import('@/ui/logger');
    logger.flushSync();
    const diagnostic = await readFile(logger.logFilePath, 'utf8');
    expect(diagnostic.includes('[DAEMON RUN] Waiting for credentials'), diagnostic).toBe(expected);
}

async function startUntilCredentialGate(startDaemon: () => Promise<void>) {
    const { logger } = await import('@/ui/logger');
    // Subscribe before startup, like the logger's existing OS log observer.
    // Only the containing test bounds this wait; daemon Stop owns its deadline.
    let inspectLog: () => Promise<void>;
    let watcher: ReturnType<typeof watch> | undefined;
    const credentialGate = new Promise<void>((resolve, reject) => {
        inspectLog = async () => {
            try {
                logger.flushSync();
                if ((await readFile(logger.logFilePath, 'utf8')).includes('[DAEMON RUN] Waiting for credentials')) resolve();
            } catch (error) { reject(error); }
        };
        watcher = watch(dirname(logger.logFilePath), { persistent: false }, () => { void inspectLog(); });
        watcher.on('error', reject);
    });
    const startup = startDaemon();
    try {
        void inspectLog!();
        await Promise.race([credentialGate, startup.then(() => expectCredentialGateReached(true))]);
        const { readDaemonState } = await import('@/persistence');
        const { configuration } = await import('@/configuration');
        expect(await readDaemonState()).toMatchObject({
            pid: process.pid,
            httpPort: 0,
            startedWithCliVersion: configuration.currentCliVersion,
            startupSource: process.env.HAPPIER_DAEMON_STARTUP_SOURCE ?? 'manual',
        });
        if (ownerProcess) expect(await waitForProcessExit(ownerProcess.pid)).toBe(true);
        // Retire the actual credential waiter only after its observable admission.
        process.emit('SIGTERM');
        await expect(startup).resolves.toBeUndefined();
        expect(await readDaemonState()).toBeNull();
    } catch (error) {
        logger.flushSync();
        throw new Error(await readFile(logger.logFilePath, 'utf8'), { cause: error });
    } finally {
        watcher?.close();
        process.emit('SIGTERM');
        await startup.catch(() => {});
    }
}

describe('startDaemon ownership preflight', () => {
    const startupEvents = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection', 'exit', 'beforeExit'] as const;
    // Process overloads name each startup event separately; this cleanup treats them as one listener set.
    const processEvents: EventEmitter = process;
    let listenersBefore = new Map<string, ReturnType<EventEmitter['listeners']>>();
    const envScope = createEnvKeyScope([
        'PATH',
        'HAPPIER_HOME_DIR',
        'HAPPIER_ACTIVE_SERVER_ID',
        'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL',
        'HAPPIER_PUBLIC_SERVER_URL',
        'HAPPIER_WEBAPP_URL',
        'HAPPIER_PUBLIC_RELEASE_CHANNEL',
        'HAPPIER_DAEMON_STARTUP_SOURCE',
        'HAPPIER_DAEMON_RUNTIME_ID',
        'HAPPIER_DAEMON_TAKEOVER',
        'HAPPIER_DAEMON_SERVICE_PLATFORM',
        'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
        'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
        'HAPPIER_DAEMON_SERVICE_CHANNEL',
        'HAPPIER_DAEMON_SERVICE_TARGET_MODE',
        'HAPPIER_DAEMON_WAIT_FOR_AUTH',
        'HAPPIER_HOME_CARRIER_POLICY',
        'HAPPIER_LOG_LEVEL',
    ]);
    let inputTty: boolean | undefined;
    let outputTty: boolean | undefined;

    beforeEach(() => {
        listenersBefore = new Map(startupEvents.map(event => [event, processEvents.listeners(event)]));
        // A daemon process logs at this level by itself; these tests read its log for where the start has got to.
        envScope.patch({ HAPPIER_DAEMON_WAIT_FOR_AUTH: '1', HAPPIER_LOG_LEVEL: 'debug' });
        inputTty = process.stdin.isTTY;
        outputTty = process.stdout.isTTY;
        Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
        Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
    });

    afterEach(async () => {
        await ownerProcess?.kill();
        ownerProcess = undefined;
        envScope.restore();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: inputTty });
        Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: outputTty });
        for (const event of startupEvents) {
            for (const listener of processEvents.listeners(event)) {
                if (!listenersBefore.get(event)?.includes(listener)) {
                    processEvents.removeListener(event, listener as (...args: unknown[]) => void);
                }
            }
        }
        vi.resetModules();
    });

    it.each(['manual', 'background-service'] as const)('publishes %s ownership before an unavailable Home and releases it on shutdown', async startupSource => {
        await withTempDir('happier-start-daemon-home-wait-', async homeDir => {
            envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: 'transport-wait',
                HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_PUBLIC_SERVER_URL: undefined,
                HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: 'https://home.example.test',
                HAPPIER_DAEMON_STARTUP_SOURCE: startupSource, HAPPIER_HOME_CARRIER_POLICY: 'standard_only',
                HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir });
            const { reloadConfiguration } = await import('@/configuration');
            reloadConfiguration();
            const { seedTestServerProfile } = await import('@/testkit/serverProfiles');
            await seedTestServerProfile({ id: 'transport-wait', homeId: 'srv_startup_fixture',
                serverUrl: 'https://home.example.test' });
            const { getServerProfile } = await import('@/server/serverProfiles');
            expect((await getServerProfile('transport-wait')).homeConnectionDescriptor?.homeServerIdentityId)
                .toBe('srv_startup_fixture');
            const { writeCredentialsTokenOnly, readDaemonState, readDaemonLockSnapshot } = await import('@/persistence');
            await writeCredentialsTokenOnly({ token: 'fixture-startup-terminal' });
            let observedRequest!: () => void;
            const requested = new Promise<void>(resolve => { observedRequest = resolve; });
            const unavailableHome = vi.fn<typeof fetch>(async () => {
                observedRequest();
                throw new TypeError('fixture Home is unreachable');
            });
            vi.stubGlobal('fetch', unavailableHome);
            vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
            const { startDaemon } = await import('./startDaemon');
            const startup = startDaemon();
            try {
                await Promise.race([requested, startup.then(() => { throw new Error('Startup ended before Home preparation'); })]);
                expect(String(unavailableHome.mock.calls[0]?.[0])).toBe('https://home.example.test/v1/features');
                expect(await readDaemonState()).toMatchObject({ pid: process.pid, httpPort: 0,
                    startupSource, machineControlReady: false });
                expect(readDaemonLockSnapshot()?.pid).toBe(process.pid);
            } finally {
                process.emit('SIGTERM');
                await startup;
            }
            expect(await readDaemonState()).toBeNull();
            expect(readDaemonLockSnapshot()).toBeNull();
        });
    });

    it('fails closed before auth setup when a different relay owner already owns the relay', async () => {
        await withTempDir('happier-start-daemon-owner-conflict-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_LOCAL_SERVER_URL: undefined,
                HAPPIER_PUBLIC_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_WEBAPP_URL: 'https://app.happier.dev',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }, { logger }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
                import('@/ui/logger'),
            ]);

            writeDaemonState({
                pid: spawnOwner().pid,
                httpPort: 43110,
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'background-service',
                serviceLabel: 'com.happier.cli.daemon.default',
            });

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
                return undefined as never;
            }) as typeof process.exit);

            await expect(startDaemon()).resolves.toBeUndefined();
            expect(exitSpy).toHaveBeenCalledTimes(1);
            expect(exitSpy).toHaveBeenCalledWith(1);

            logger.flushSync();
            const logContent = await readFile(logger.logFilePath, 'utf8');
            expect(logContent).toContain('Relay ownership conflict prevented daemon startup');
            expect(logContent).toContain('already owns this relay');
            expect(logContent).not.toContain('[DAEMON RUN][FATAL] Failed somewhere unexpectedly');
            exitSpy.mockRestore();
        });
    });

    it('exits with code 0 for background-service ownership conflicts without falling through to the fatal handler', async () => {
        await withTempDir('happier-start-daemon-owner-conflict-background-service-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }, { logger }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
                import('@/ui/logger'),
            ]);

            writeDaemonState({
                pid: spawnOwner().pid,
                httpPort: 43111,
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'background-service',
                serviceLabel: 'com.happier.cli.daemon.default',
            });

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
                return undefined as never;
            }) as typeof process.exit);

            await expect(startDaemon()).resolves.toBeUndefined();
            expect(exitSpy).toHaveBeenCalledTimes(1);
            logger.flushSync();
            const logContent = await readFile(logger.logFilePath, 'utf8');
            expect(exitSpy, logContent).toHaveBeenCalledWith(0);
            expect(logContent).toContain('Relay ownership conflict prevented daemon startup');
            expect(logContent).not.toContain('[DAEMON RUN][FATAL] Failed somewhere unexpectedly');
            exitSpy.mockRestore();
        });
    });

    it('allows takeover to continue past a manual relay runtime conflict', async () => {
        await withTempDir('happier-start-daemon-takeover-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_TAKEOVER: '1',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
            ]);

            writeDaemonState({
                ...await spawnControlledOwner(),
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'manual',
                runtimeId: 'runtime-manual',
            });

            await startUntilCredentialGate(startDaemon);
            await expectCredentialGateReached(true);
        });
    });

    it('allows a self-restart to replace the current manual relay runtime without an explicit takeover flag', async () => {
        await withTempDir('happier-start-daemon-self-restart-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_STARTUP_SOURCE: 'self-restart',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
            ]);

            writeDaemonState({
                ...await spawnControlledOwner(),
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'manual',
                runtimeId: 'runtime-manual',
            });

            await startUntilCredentialGate(startDaemon);
            await expectCredentialGateReached(true);
        });
    });

    it('allows replacing a stale manual relay runtime without an explicit takeover flag', async () => {
        await withTempDir('happier-start-daemon-stale-manual-replace-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
            ]);

            writeDaemonState({
                ...await spawnControlledOwner(),
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'stable',
                startupSource: 'manual',
                runtimeId: 'runtime-manual',
            });

            await startUntilCredentialGate(startDaemon);
            await expectCredentialGateReached(true);
        });
    });

    it('allows takeover to continue past a legacy manual relay runtime conflict when startup source is missing', async () => {
        await withTempDir('happier-start-daemon-legacy-manual-takeover-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_TAKEOVER: '1',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
            ]);

            writeDaemonState({
                ...await spawnControlledOwner(),
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                runtimeId: 'runtime-legacy-manual',
            });

            await startUntilCredentialGate(startDaemon);
            await expectCredentialGateReached(true);
        });
    });

    it('reuses an inherited runtime id for startup', async () => {
        envScope.patch({
            HAPPIER_DAEMON_RUNTIME_ID: 'runtime-self-restart',
        });
        const { resolveDaemonRuntimeId } = await import('./startDaemon');

        expect(resolveDaemonRuntimeId(process.env)).toBe('runtime-self-restart');
    });

    it('exits cleanly when background-service startup finds another relay owner', async () => {
        await withTempDir('happier-start-daemon-service-conflict-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            });
            vi.resetModules();

            const [{ writeDaemonState }, { startDaemon }] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
            ]);

            writeDaemonState({
                pid: spawnOwner().pid,
                httpPort: 43120,
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'manual',
                runtimeId: 'runtime-manual',
            });

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
                return undefined as never;
            }) as typeof process.exit);

            try {
                await expect(startDaemon()).resolves.toBeUndefined();
            } finally {
                exitSpy.mockRestore();
            }

            await expectCredentialGateReached(false);
        });
    });

    it('fails closed before auth setup when a background service is installed for the active relay', async () => {
        await withTempDir('happier-start-daemon-installed-service-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_LOCAL_SERVER_URL: undefined,
                HAPPIER_PUBLIC_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_WEBAPP_URL: 'https://app.happier.dev',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                PATH: provideSystemctl(homeDir),
                HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
                HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
                HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: homeDir,
                HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            });
            vi.resetModules();

            const [
                { startDaemon },
                { logger },
                { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServicePaths },
            ] = await Promise.all([
                import('./startDaemon'),
                import('@/ui/logger'),
                import('@/daemon/service/cli'),
            ]);
            const runtime = resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env });
            const paths = resolveDaemonServicePaths(runtime);
            mkdirSync(dirname(paths.installedPath), { recursive: true });
            writeFileSync(
                paths.installedPath,
                renderSystemdServiceUnit({
                    description: 'Happier Daemon',
                    execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
                    env: {
                        HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
                        HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
                        HAPPIER_HOME_DIR: homeDir,
                        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                    },
                    wantedBy: 'default.target',
                }),
                'utf-8',
            );

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
                return undefined as never;
            }) as typeof process.exit);
            const flushSpy = vi.spyOn(logger, 'flushSync');

            try {
                await expect(startDaemon()).resolves.toBeUndefined();
                expect(flushSpy).toHaveBeenCalledTimes(1);
                expect(flushSpy.mock.invocationCallOrder[0]!).toBeLessThan(exitSpy.mock.invocationCallOrder[0]!);
            } finally {
                exitSpy.mockRestore();
                flushSpy.mockRestore();
            }

            logger.flushSync();
            const logContent = await readFile(logger.logFilePath, 'utf8');
            expect(logContent).toContain('Installed background service prevented manual daemon startup');
            expect(logContent).toContain('happier service start');
            await expectCredentialGateReached(false);
        });
    });

    it('does not stop the current manual relay runtime before reporting an installed-service conflict during takeover', async () => {
        await withTempDir('happier-start-daemon-installed-service-takeover-', async (homeDir) => {
            envScope.patch({
                HAPPIER_HOME_DIR: homeDir,
                HAPPIER_ACTIVE_SERVER_ID: 'cloud',
                HAPPIER_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_LOCAL_SERVER_URL: undefined,
                HAPPIER_PUBLIC_SERVER_URL: 'https://api.happier.dev',
                HAPPIER_WEBAPP_URL: 'https://app.happier.dev',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_DAEMON_TAKEOVER: '1',
                PATH: provideSystemctl(homeDir),
                HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
                HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
                HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: homeDir,
                HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            });
            vi.resetModules();

            const [
                { writeDaemonState },
                { startDaemon },
                { logger },
                { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServicePaths },
            ] = await Promise.all([
                import('@/persistence'),
                import('./startDaemon'),
                import('@/ui/logger'),
                import('@/daemon/service/cli'),
            ]);
            const runtime = resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env });
            const paths = resolveDaemonServicePaths(runtime);
            mkdirSync(dirname(paths.installedPath), { recursive: true });
            writeFileSync(
                paths.installedPath,
                renderSystemdServiceUnit({
                    description: 'Happier Daemon',
                    execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
                    env: {
                        HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
                        HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
                        HAPPIER_HOME_DIR: homeDir,
                        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                    },
                    wantedBy: 'default.target',
                }),
                'utf-8',
            );

            writeDaemonState({
                ...await spawnControlledOwner(),
                startedAt: Date.now(),
                startedWithCliVersion: '0.0.0-other',
                startedWithPublicReleaseChannel: 'preview',
                startupSource: 'manual',
                runtimeId: 'runtime-manual',
            });

            const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
                return undefined as never;
            }) as typeof process.exit);

            try {
                await expect(startDaemon()).resolves.toBeUndefined();
            } finally {
                exitSpy.mockRestore();
            }

            expect(isPidPresent(ownerProcess!.pid)).toBe(true);
            await expectCredentialGateReached(false);

            logger.flushSync();
            const logContent = await readFile(logger.logFilePath, 'utf8');
            expect(logContent).toContain('Installed background service prevented manual daemon startup');
        });
    });
});
