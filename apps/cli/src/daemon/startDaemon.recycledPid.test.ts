import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { uptime } from 'node:os';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

// Regression for https://github.com/happier-dev/happier/issues/342 (reboot variant reported on
// 2026-11-22): after a reboot, daemon.state.json and its lock still name the previous boot's
// daemon PID, and the kernel has handed that PID to an unrelated program. A cold start must take
// over the dead publication without signalling the unrelated process.

const STARTUP_REACHED_LIFECYCLE_LOCK = 'test: startup reached the daemon lifecycle lock';
const MACHINE_ID = 'machine-recycled-pid';
const SERVICE_LABEL = 'com.happier.cli.daemon.default';
/** Arguments that make a live process look like the background service's daemon. */
const DAEMON_COMMAND_LINE = ['/opt/happier/node_modules/@happier-dev/cli/package-dist/index.mjs', 'daemon', 'start-sync'];
// A shutdown can remove the state and still leave the lock, which names the PID on its own.
const PREVIOUS_BOOT_RECORDS = [
    { record: 'state and lock', lockOnly: false },
    { record: 'a lock without state', lockOnly: true },
] as const;

const {
    waitForInitialCredentialsMock,
    authAndSetupMachineIfNeededMock,
    ensureMachineRegisteredMock,
    startCaffeinateMock,
    reapCurrentLifecycleDaemonOrphansBeforeStartMock,
    evaluateDaemonStartupServiceConflictMock,
} = vi.hoisted(() => ({
    waitForInitialCredentialsMock: vi.fn(async () => ({ action: 'continue' as const, daemonLockHandle: null })),
    authAndSetupMachineIfNeededMock: vi.fn(async () => ({
        credentials: { token: 'test-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } },
        machineId: 'machine-recycled-pid',
    })),
    ensureMachineRegisteredMock: vi.fn(async (opts: Readonly<{ machineId: string }>) => ({
        machine: {},
        machineId: opts.machineId,
        didRotateMachineId: false,
    })),
    startCaffeinateMock: vi.fn((): boolean => false),
    reapCurrentLifecycleDaemonOrphansBeforeStartMock: vi.fn(async () => ({ stoppedPids: [], preservedPids: [], failedPids: [] })),
    evaluateDaemonStartupServiceConflictMock: vi.fn(async () => ({ kind: 'none' as const })),
}));

vi.mock('./startup/waitForInitialCredentials', () => ({
    waitForInitialCredentials: waitForInitialCredentialsMock,
}));

// Relay boundary: authentication and machine registration talk to the server.
vi.mock('@/ui/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/ui/auth')>()),
    authAndSetupMachineIfNeeded: authAndSetupMachineIfNeededMock,
}));

vi.mock('@/api/machine/ensureMachineRegistered', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/api/machine/ensureMachineRegistered')>()),
    ensureMachineRegistered: ensureMachineRegisteredMock,
}));

// First call after the lifecycle lock is taken; the test stops startup there.
vi.mock('@/integrations/caffeinate', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/integrations/caffeinate')>()),
    startCaffeinate: startCaffeinateMock,
}));

vi.mock('./multiDaemon', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./multiDaemon')>()),
    reapCurrentLifecycleDaemonOrphansBeforeStart: reapCurrentLifecycleDaemonOrphansBeforeStartMock,
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/daemon/ownership/daemonServiceInventory')>()),
    evaluateDaemonStartupServiceConflict: evaluateDaemonStartupServiceConflictMock,
}));

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

describe('startDaemon cold start over a recycled daemon PID', () => {
    const daemonLifecycleProcessEvents = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection', 'exit', 'beforeExit'] as const;
    let processListenersBeforeTest = daemonLifecycleProcessEvents.map((event) => [event, process.rawListeners(event)] as const);
    const envScope = createEnvKeyScope([
        'HAPPIER_HOME_DIR',
        'HAPPIER_ACTIVE_SERVER_ID',
        'HAPPIER_PUBLIC_RELEASE_CHANNEL',
        'HAPPIER_DAEMON_STARTUP_SOURCE',
        'HAPPIER_DAEMON_SERVICE_LABEL',
        'HAPPIER_DAEMON_RUNTIME_ID',
        'HAPPIER_DAEMON_TAKEOVER',
        'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
        'HAPPIER_DAEMON_HTTP_TIMEOUT',
        'HAPPIER_DAEMON_PING_TIMEOUT_MS',
    ]);
    const spawnedChildren: ChildProcess[] = [];

    beforeEach(() => {
        processListenersBeforeTest = daemonLifecycleProcessEvents.map((event) => [event, process.rawListeners(event)] as const);
    });

    afterEach(() => {
        while (spawnedChildren.length > 0) spawnedChildren.pop()?.kill('SIGKILL');
        for (const [event, originalListeners] of processListenersBeforeTest) {
            const retainedListeners = new Set(originalListeners);
            for (const listener of process.rawListeners(event) as Array<(...args: any[]) => void>) {
                if (!retainedListeners.has(listener)) process.removeListener(event, listener);
            }
        }
        envScope.restore();
        vi.restoreAllMocks();
        startCaffeinateMock.mockReset();
        startCaffeinateMock.mockImplementation(() => false);
        vi.resetModules();
    });

    async function spawnLiveProcess(extraArgs: readonly string[] = []): Promise<number> {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...extraArgs], { stdio: 'ignore' });
        spawnedChildren.push(child);
        await new Promise<void>((resolve, reject) => {
            child.once('spawn', resolve);
            child.once('error', reject);
        });
        return child.pid!;
    }

    async function prepareRebootedHome(homeDir: string, recordedPid: number, { lockOnly = false, processInstanceFingerprint }: Readonly<{
        lockOnly?: boolean;
        processInstanceFingerprint?: string;
    }> = {}) {
        envScope.patch({
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_ACTIVE_SERVER_ID: 'cloud',
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
            // The generated systemd unit: background service started with `daemon start-sync --takeover`.
            HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
            HAPPIER_DAEMON_SERVICE_LABEL: SERVICE_LABEL,
            HAPPIER_DAEMON_RUNTIME_ID: undefined,
            HAPPIER_DAEMON_TAKEOVER: undefined,
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined,
            HAPPIER_DAEMON_HTTP_TIMEOUT: '500',
            HAPPIER_DAEMON_PING_TIMEOUT_MS: '500',
        });
        vi.resetModules();

        const [{ configuration }, { writeDaemonState }, { ApiClient }, { resolveComparableCliVersion }, { startDaemon }, { logger }] = await Promise.all([
            import('@/configuration'),
            import('@/persistence'),
            import('@/api/api'),
            import('./resolveComparableCliVersion'),
            import('./startDaemon'),
            import('@/ui/logger'),
        ]);
        vi.spyOn(ApiClient, 'create').mockResolvedValue({} as Awaited<ReturnType<typeof ApiClient.create>>);

        // Published by the same CLI version during the previous boot; nothing listens on its port now.
        const previousBootAt = Date.now() - uptime() * 1000 - 3 * 24 * 60 * 60 * 1000;
        mkdirSync(dirname(configuration.daemonLockFile), { recursive: true });
        writeFileSync(configuration.daemonLockFile, String(recordedPid), 'utf8');
        utimesSync(configuration.daemonLockFile, new Date(previousBootAt), new Date(previousBootAt));
        writeDaemonState({
            pid: recordedPid,
            processInstanceFingerprint,
            lifecycleLockMtimeMs: statSync(configuration.daemonLockFile).mtimeMs,
            httpPort: 1,
            startedAt: previousBootAt,
            lastHeartbeatAt: previousBootAt,
            controlToken: 'previous-boot-control-token',
            startedWithCliVersion: resolveComparableCliVersion({ fallbackVersion: configuration.currentCliVersion, readFileSyncImpl: readFileSync }),
            startedWithPublicReleaseChannel: 'stable',
            startupSource: 'background-service',
            serviceLabel: SERVICE_LABEL,
            machineId: MACHINE_ID,
        });
        if (lockOnly) unlinkSync(configuration.daemonStateFile);

        const observed = { lockOwnerAfterAcquire: null as string | null, exitCodes: [] as Array<number | undefined> };
        startCaffeinateMock.mockImplementation(() => {
            observed.lockOwnerAfterAcquire = readFileSync(configuration.daemonLockFile, 'utf8').trim();
            throw new Error(STARTUP_REACHED_LIFECYCLE_LOCK);
        });
        vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
            observed.exitCodes.push(code);
            throw new Error(`process.exit(${code ?? ''})`);
        }) as typeof process.exit);

        const readStopRefusal = async (): Promise<string | null> => {
            logger.flushSync();
            return /Daemon stop is incomplete[^"\\\n]*/.exec(await readFile(logger.logFilePath, 'utf8'))?.[0] ?? null;
        };
        return { startDaemon, observed, readStopRefusal };
    }

    it.each(PREVIOUS_BOOT_RECORDS)('takes over $record whose PID now belongs to an unrelated live process of the same user', async ({ lockOnly }) => {
        await withTempDir('happier-start-daemon-recycled-pid-', async (homeDir) => {
            const recycledPid = await spawnLiveProcess();
            const { startDaemon, observed, readStopRefusal } = await prepareRebootedHome(homeDir, recycledPid, { lockOnly });

            await startDaemon({ takeover: true }).catch(() => undefined);

            expect(await readStopRefusal()).toBeNull();
            expect(startCaffeinateMock).toHaveBeenCalledTimes(1);
            expect(observed.lockOwnerAfterAcquire).toBe(String(process.pid));
            expect(isPidAlive(recycledPid)).toBe(true);
        });
    }, 60_000);

    it.skipIf(process.platform === 'win32').each(PREVIOUS_BOOT_RECORDS)('takes over $record from the previous boot whose PID now belongs to another user', async ({ lockOnly }) => {
        await withTempDir('happier-start-daemon-recycled-foreign-pid-', async (homeDir) => {
            // PID 1 always exists on POSIX and is not a Happier daemon. Probe it as another user's
            // process (kill(pid, 0) -> EPERM) regardless of the user running the test.
            const foreignPid = 1;
            const realKill = process.kill.bind(process);
            vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
                if (pid === foreignPid && (signal === 0 || signal === undefined)) {
                    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
                }
                return realKill(pid, signal);
            }) as typeof process.kill);
            const consoleLog = vi.spyOn(console, 'log');
            const { startDaemon, observed, readStopRefusal } = await prepareRebootedHome(homeDir, foreignPid, { lockOnly });

            await startDaemon({ takeover: true }).catch(() => undefined);

            expect(consoleLog).not.toHaveBeenCalledWith('Daemon already running with matching version');
            expect(await readStopRefusal()).toBeNull();
            expect(startCaffeinateMock).toHaveBeenCalledTimes(1);
            expect(observed.lockOwnerAfterAcquire).toBe(String(process.pid));
        });
    }, 60_000);

    it('takes over state and lock whose PID now belongs to a daemon that did not publish them', async () => {
        await withTempDir('happier-start-daemon-recycled-daemon-pid-', async (homeDir) => {
            // Two relays on one machine swapped PIDs over the reboot.
            const otherDaemonPid = await spawnLiveProcess(DAEMON_COMMAND_LINE);
            const { startDaemon, observed } = await prepareRebootedHome(homeDir, otherDaemonPid, { processInstanceFingerprint: 'previous-boot-instance' });

            await startDaemon({ takeover: true }).catch(() => undefined);

            expect(observed.exitCodes[0]).not.toBe(0);
            expect(startCaffeinateMock).toHaveBeenCalledTimes(1);
            expect(observed.lockOwnerAfterAcquire).toBe(String(process.pid));
            expect(isPidAlive(otherDaemonPid)).toBe(true);
        });
    }, 60_000);

    it('takes over state and lock whose PID the starting daemon itself got back', async () => {
        await withTempDir('happier-start-daemon-recycled-own-pid-', async (homeDir) => {
            const { startDaemon, observed } = await prepareRebootedHome(homeDir, process.pid, { processInstanceFingerprint: 'previous-boot-instance' });

            await startDaemon({ takeover: true }).catch(() => undefined);

            expect(observed.exitCodes[0]).not.toBe(0);
            expect(startCaffeinateMock).toHaveBeenCalledTimes(1);
        });
    }, 60_000);

    it('stands down for a live daemon that published the state and lock itself', async () => {
        await withTempDir('happier-start-daemon-live-owner-', async (homeDir) => {
            const livePid = await spawnLiveProcess(DAEMON_COMMAND_LINE);
            const processInstanceFingerprint = readProcessInstanceFingerprintSync(livePid, { fixedPsEnvironment: true });
            expect(processInstanceFingerprint).not.toBeNull();
            const consoleLog = vi.spyOn(console, 'log');
            const { startDaemon, observed } = await prepareRebootedHome(homeDir, livePid, { processInstanceFingerprint: processInstanceFingerprint! });

            await startDaemon({ takeover: true }).catch(() => undefined);

            expect(consoleLog).toHaveBeenCalledWith('Daemon already running with matching version');
            expect(observed.exitCodes[0]).toBe(0);
            expect(startCaffeinateMock).not.toHaveBeenCalled();
            expect(isPidAlive(livePid)).toBe(true);
        });
    }, 60_000);
});
