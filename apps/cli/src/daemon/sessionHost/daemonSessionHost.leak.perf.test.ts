import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-daemon-session-host-leak-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
  return home;
});

// Model a daemon outside the worker's finite jobs slice. The launch composer stays real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const filesystem = await importOriginal<typeof import('node:fs/promises')>();
  return { ...filesystem, readFile: (...args: Parameters<typeof filesystem.readFile>) =>
    args[0] === '/proc/self/cgroup' ? Promise.resolve('0::/\n') : filesystem.readFile(...args) };
});

const hostSockets = vi.hoisted(() => new Set<import('node:net').Socket>());
vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>();
  return {
    ...actual,
    createServer: ((...args: unknown[]) => {
      const listener = args.find((arg): arg is (socket: import('node:net').Socket) => void => typeof arg === 'function');
      const options = args.find((arg) => typeof arg === 'object' && arg !== null);
      const observed = (socket: import('node:net').Socket) => {
        hostSockets.add(socket);
        socket.once('close', () => hostSockets.delete(socket));
        listener?.(socket);
      };
      return options ? actual.createServer(options as import('node:net').ServerOpts, observed) : actual.createServer(observed);
    }) as typeof actual.createServer,
  };
});

const census = vi.hoisted(() => ({
  startHost: null as null | (() => Promise<EventEmitter>),
  hostChildren: [] as Array<EventEmitter & { stdout: PassThrough; stderr: PassThrough; exitCode: number | null; signalCode: string | null }>,
}));

async function mockChildProcess(importOriginal: () => Promise<typeof import('node:child_process')>) {
  const actual = await importOriginal();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const argv = (args[1] ?? []) as readonly string[];
      if (argv.includes('session-host')) {
        const child = Object.assign(new EventEmitter(), {
          pid: 2_000_002,
          exitCode: null,
          signalCode: null,
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: () => true,
        });
        census.hostChildren.push(child);
        void census.startHost!().then(() => child.stdout.write(`happier-session-host-ready ${process.pid}\n`));
        return child as unknown as ReturnType<typeof actual.spawn>;
      }
      return actual.spawn(...args);
    },
  };
}
vi.mock('node:child_process', mockChildProcess);
vi.mock('child_process', mockChildProcess);

const peerHelper = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/subprocess/supervision/processCustody', async (original) => ({
  ...(await original<typeof import('@/subprocess/supervision/processCustody')>()),
  resolveProcessCustodyPeerIdentityExecutable: () => peerHelper.path,
}));

import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { configuration } from '@/configuration';
import { startSessionHost, type SessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { describeProtectedSessionHostAccountCurrentness } from '@/session/transport/rpc/localSessionRpcChannel';

import { createDaemonSessionHost } from './daemonSessionHost';

function resolvePeerHelper(): string {
  const staged = resolveProcessCustodySupportExecutable(process.platform);
  if (staged) {
    try {
      execFileSync(staged, ['peer-identity'], { stdio: 'ignore', timeout: 10_000 });
      return staged;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOEXEC' && code !== 'EACCES' && code !== 'ENOENT') return staged;
    }
  }
  const out = join(testHome, 'happier-process-custody-test');
  execFileSync('go', ['build', '-o', out, '.'], {
    cwd: resolvePath(__dirname, '../../../native/processcustody'),
    stdio: 'ignore',
    timeout: 600_000,
  });
  return out;
}

const liveHosts = new Set<Readonly<{ process: EventEmitter; host: SessionHost }>>();

afterEach(async () => {
  for (const entry of [...liveHosts]) {
    entry.process.emit('SIGTERM');
    await entry.host.whenEnded;
  }
  liveHosts.clear();
  census.hostChildren.length = 0;
});

afterAll(async () => {
  await rm(testHome, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('daemonSessionHost long-running leak contracts', () => {
  it('releases per-session requester currentness streams, sockets, and waitForHostReady readline listeners when hosted sessions end', async () => {
    peerHelper.path ??= resolvePeerHelper();
    const releaseByTrackingKey = new Map<string, () => void>();
    census.startHost = async () => {
      const hostProcess = new EventEmitter();
      const child = census.hostChildren.at(-1);
      const hostExit = vi.fn<(code: number) => void>((code) => {
        for (const socket of hostSockets) socket.destroy();
        if (child && child.exitCode === null && child.signalCode === null) {
          child.exitCode = code;
          child.emit('exit', code, null);
        }
      });
      const host = await startSessionHost({
        runSessionCommand: async (argv) => {
          const trackingKey = argv[1] ?? '';
          const termination = registerRunnerTerminationHandlers({
            process: hostProcess,
            exit: hostExit,
            onTerminate: () => undefined,
          });
          await Promise.race([
            new Promise<void>((resolve) => {
              releaseByTrackingKey.set(trackingKey, resolve);
            }),
            termination.whenTerminated,
          ]);
          termination.dispose();
        },
        readTrustedCaller: () => captureProcessBirthWitness(process.pid),
        process: hostProcess,
        exit: hostExit,
      });
      const live = { process: hostProcess, host };
      liveHosts.add(live);
      void host.whenEnded.then(() => liveHosts.delete(live));
      return hostProcess;
    };

    const daemonHost = createDaemonSessionHost({
      processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
      directory: testHome,
      logDebug: () => {},
    });

    // Anchor session keeps the shared session-host process alive across sequential requester sessions.
    const anchor = await daemonHost.addSession({
      trackingKey: 'anchor',
      argv: ['codex', 'anchor'],
      env: {},
      cwd: testHome,
    });
    expect(anchor.status).toBe('added');

    // Contract 1: waitForHostReady must close its readline listener once the host reports ready.
    const hostChild = census.hostChildren.at(-1)!;
    const expectedDebugStdoutListeners = process.env.DEBUG ? 1 : 0;
    expect(hostChild.stdout.listenerCount('data')).toBe(expectedDebugStdoutListeners);

    const baselineSockets = hostSockets.size;
    let activeSubscriptions = 0;

    // Run 12 sequential requester-scoped sessions on the same long-lived session-host.
    const sequentialSessions = 12;
    for (let i = 0; i < sequentialSessions; i += 1) {
      const sessionId = `req-session-${i}`;
      const trackingKey = `req-track-${i}`;
      const added = await daemonHost.addSession(
        {
          trackingKey,
          argv: ['codex', trackingKey],
          env: {},
          cwd: testHome,
        },
        {
          scope: describeProtectedSessionHostAccountCurrentness({
            accountId: 'requester-acct',
            serverId: 'srv-1',
            sessionId,
            token: `token-${i}`,
          }),
          subscribe: (listener) => {
            activeSubscriptions += 1;
            listener({
              mode: 'plain',
              version: 1,
              updatedAt: 1,
              signingKeyFingerprint: null,
              contentKeyFingerprint: null,
            });
            return () => {
              activeSubscriptions -= 1;
            };
          },
        },
      );
      expect(added.status).toBe('added');
      if (added.status !== 'added') throw new Error('Expected session admission');

      // End the hosted requester session and wait for exit settlement.
      releaseByTrackingKey.get(trackingKey)?.();
      await expect(added.session.ended).resolves.toMatchObject({ exitCode: 0, hostLost: false });
    }

    // Contract 2: ended per-session requester currentness streams release their subscriptions and OS sockets.
    await vi.waitFor(() => {
      expect(activeSubscriptions).toBe(0);
      expect(hostSockets.size).toBe(baselineSockets);
    }, { timeout: 10_000 });

    releaseByTrackingKey.get('anchor')?.();
    if (anchor.status === 'added') {
      await anchor.session.ended;
    }
  }, 60_000);
});
