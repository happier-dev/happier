import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { configuration } from '@/configuration';
import type { ApiMachineClient } from '@/api/apiMachine';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { readProcessIdentityByPid } from '../processIdentity';
import { createOnChildExited } from './onChildExited';
import { publishOrphanedStartupSessionEnds } from './publishOrphanedStartupSessionEnds';
import { readOrphanedDeadPlainRunnerMarkers } from './reattachFromMarkers';
import { createStopSession } from './stopSession';
import { waitForExistingSessionExitIfStopRequested } from './waitForExistingSessionExitIfStopRequested';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';
import { readTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { resolveTrackedSessionTerminalHostExitCandidate, shouldRetainTrackedTerminalHostExitMarker } from './disconnectedTerminalHostSupervision';
import { listSessionMarkers, writeSessionMarker } from '../sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('Stop of an already-dead tracked runner', () => {
  it.each(['recycled PID', 'same process', 'unknown start'] as const)(
    'settles only a proven ended adopted runner (%s)', async mode => {
      await withConfiguredDaemonTestHome({ prefix: 'stop-adopted-generation-' }, async ({ homeDir }) => {
        const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        const exited = once(child, 'exit');
        try {
          await once(child, 'message');
          const pid = child.pid!;
          const observed = await readProcessIdentityByPid(pid, { fields: [] });
          if (observed?.processStartTimeMs === undefined) throw new Error('Runner generation unavailable');
          const reused = mode === 'recycled PID';
          const processStartTimeMs = mode === 'unknown start' ? undefined
            : observed.processStartTimeMs - (reused ? 60_000 : 0);
          const sessionId = 'adopted-runner';
          const trackingKey = legacyPidSessionTrackingKey(pid);
          const tracked: TrackedSession = { trackingKey, pid, startedBy: 'daemon', happySessionId: sessionId, processStartTimeMs };
          await writeSessionMarker({
            trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon', cwd: homeDir, processStartTimeMs,
          });
          const sessions = new Map([[trackingKey, tracked]]);
          const onExit = createOnChildExited({
            trackedSessionsByKey: sessions,
            spawnResourceCleanupByKey: new Map(),
            sessionAttachCleanupByKey: new Map(),
            getApiMachineForSessions: () => null,
          });
          const stop = createStopSession({
            trackedSessionsByKey: sessions,
            areTrackedRunnersExited: ({ runners }) => waitForTrackedRunnerProcessesExit({
              runners, timeoutMs: 0, pollIntervalMs: 0,
            }),
            waitForTrackedRunnersExit: async ({ runners }) => {
              await waitForExistingSessionExitIfStopRequested({
                sessionId, trackedSessionsByKey: sessions, expectedRunners: runners,
                timeoutMs: 0, pollIntervalMs: 0, onExitObserved: onExit,
              });
              return !sessions.has(trackingKey);
            },
          });

          const result = await stop(sessionId, reused ? undefined : { beforeSignalExactTrackedRunner: () => false });
          if (reused) {
            expect(result).toEqual({ status: 'stopped' });
            expect(sessions.size).toBe(0);
            expect(await listSessionMarkers()).toEqual([expect.objectContaining({ trackingKey, processStartTimeMs })]);
            const orphans = await readOrphanedDeadPlainRunnerMarkers();
            expect(orphans).toEqual([expect.objectContaining({ sessionId, trackingKey, processStartTimeMs })]);
            expect(await publishOrphanedStartupSessionEnds({
              serverId: configuration.activeServerId, orphanedDeadDaemonSessions: orphans,
              apiMachine: {
                captureMachineSessionTerminal: async () => ({ v: 1, status: 'already_inactive', sessionId }),
                finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive Session was finalized again'); },
                enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('Unexpected turn end'); },
              },
            })).toEqual([]);
            expect(await listSessionMarkers()).toEqual([]);
          } else {
            expect(result).toMatchObject({ status: 'incomplete', reason: 'runner_signal_incomplete' });
            expect(sessions.get(trackingKey)).toBe(tracked);
            expect(await listSessionMarkers()).toEqual([expect.objectContaining({ trackingKey })]);
          }
          expect(child.exitCode).toBeNull();
          expect(child.signalCode).toBeNull();
          expect(process.kill(pid, 0)).toBe(true);
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          await exited;
        }
      });
    },
  );

  it.each([
    ['capture', 'archived'], ['capture', 'not_found'], ['capture', 'unsupported'],
    ['finalize', 'archived'], ['finalize', 'not_found'], ['finalize', 'unsupported'],
  ] as const)('completes cleanup without repeating a permanent terminal refusal (%s %s)', async (phase, reason) => {
    await withConfiguredDaemonTestHome({ prefix: 'dead-runner-permanent-' }, async ({ homeDir }) => {
      const child = spawn(process.execPath, ['-e', "process.send('ready');process.on('message',()=>process.exit(0))"], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      const exited = once(child, 'exit');
      await once(child, 'message');
      const identity = await readProcessIdentityByPid(child.pid!);
      child.send('exit');
      await exited;
      if (!identity || identity.processStartTimeMs === undefined) throw new Error('Owned runner identity unavailable');
      const pid = child.pid!;
      const sessionId = 'dead-runner-permanent';
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, childProcess: child, startedBy: 'daemon', happySessionId: sessionId,
        activeTurnId: 'turn-no-longer-addressable', processStartTimeMs: identity.processStartTimeMs,
        processCommandHash: identity.processCommandHash };
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: sessionId, startedBy: 'daemon', cwd: homeDir,
        processStartTimeMs: identity.processStartTimeMs, processCommandHash: identity.processCommandHash });
      const sessions = new Map([[tracked.trackingKey, tracked]]);
      let captures = 0;
      let resourcesReleased = false;
      const machine = {
        captureMachineSessionTerminal: async () => {
          captures += 1;
          return phase === 'capture' ? { v: 1, status: 'rejected', sessionId, reason } as const
            : { v: 1, status: 'captured', sessionId, authority: { kind: 'generation', publisherGeneration: '7' } } as const;
        },
        finalizeMachineSessionTerminal: async () => ({ v: 1, status: 'rejected', sessionId, reason } as const),
        enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('Permanently unavailable terminal must not stage a turn'); },
      } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal' | 'enqueueDaemonTerminalExactTurnEnd'>;
      const onExit = createOnChildExited({
        trackedSessionsByKey: sessions,
        spawnResourceCleanupByKey: new Map([[tracked.trackingKey, () => { resourcesReleased = true; }]]),
        sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => machine as ApiMachineClient,
      });
      const stop = createStopSession({
        trackedSessionsByKey: sessions,
        areTrackedRunnersExited: ({ runners }) => waitForTrackedRunnerProcessesExit({
          runners, timeoutMs: 0, pollIntervalMs: 0,
        }),
        waitForTrackedRunnersExit: async ({ runners }) => {
          await waitForExistingSessionExitIfStopRequested({
            sessionId, trackedSessionsByKey: sessions, expectedRunners: runners,
            timeoutMs: configuration.daemonStopSessionWaitForExitMs,
            pollIntervalMs: configuration.daemonStopSessionWaitForExitPollIntervalMs,
            onExitObserved: onExit,
          });
          return runners.every(({ trackingKey }) => !sessions.has(trackingKey));
        },
      });
      expect(await stop(sessionId)).toEqual({ status: 'stopped' });
      expect(resourcesReleased).toBe(true);
      expect(sessions.size).toBe(0);
      expect(await listSessionMarkers()).toEqual([]);
      await onExit(pid, { reason: 'process-missing', code: null, signal: null });
      expect(captures).toBe(1);
    });
  });

  it.each(['plain', 'missing-owned-host', 'missing-owned-launch-host'] as const)('settles final Session presence and inventory, retaining truthful Home retry custody (%s)', async (presentation) => {
    await withConfiguredDaemonTestHome({ prefix: 'dead-runner-stop-' }, async ({ homeDir }) => {
      const child = spawn(process.execPath, ['-e', "process.send('ready')"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const exited = once(child, 'exit');
      await once(child, 'message');
      await exited;
      const pid = child.pid!;
      const sessionId = 'dead-runner-stop';
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, childProcess: child, startedBy: 'daemon', happySessionId: sessionId,
        ...(presentation !== 'plain' ? {
          hostedTerminal: { mode: 'tmux' as const },
          publishedTerminalControlServiceabilityAttachmentId: 'already-retired-host',
        } : {}),
        ...(presentation === 'missing-owned-launch-host' ? {
          spawnOptions: { directory: homeDir, terminal: { mode: 'tmux' as const } },
        } : {}),
      };
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: sessionId, startedBy: 'daemon', cwd: homeDir });
      const sessions = new Map([[tracked.trackingKey, tracked]]);
      let homeAvailable = false;
      let finalPresenceObserved = false;
      let unexpectedExitObserved = false;
      // The Machine transport is the external boundary; stop, physical probes,
      // exit classification, durable staging and inventory cleanup remain real.
      const machine = {
        captureMachineSessionTerminal: async () => {
          if (!homeAvailable) throw new Error('Home unavailable');
          finalPresenceObserved = true;
          return { v: 1, status: 'already_inactive', sessionId } as const;
        },
      } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal'>;
      const onExit = createOnChildExited({
        trackedSessionsByKey: sessions,
        spawnResourceCleanupByKey: new Map(),
        sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => machine as ApiMachineClient,
        onUnexpectedExit: () => { unexpectedExitObserved = true; },
        shouldPreserveSessionMarkerOnExit: ({ trackedSession }) => shouldRetainTrackedTerminalHostExitMarker({
          tracked: trackedSession, happyHomeDir: homeDir,
        }),
        onFinalTrackedSessionExitStaged: async ({ pid, trackedSession }) => {
          const attachmentInfo = await readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId });
          // Production exit wiring delegates final-host selection to this real owner.
          const candidate = await resolveTrackedSessionTerminalHostExitCandidate({
            tracked: trackedSession, pid, happyHomeDir: homeDir, attachmentInfo,
          });
          expect(candidate).toBeNull();
        },
      });
      const stop = createStopSession({
        trackedSessionsByKey: sessions,
        areTrackedRunnersExited: ({ runners }) => waitForTrackedRunnerProcessesExit({
          runners, timeoutMs: 0, pollIntervalMs: 0,
        }),
        waitForTrackedRunnersExit: async ({ runners }) => {
          await waitForExistingSessionExitIfStopRequested({
            sessionId, trackedSessionsByKey: sessions, expectedRunners: runners,
            timeoutMs: configuration.daemonStopSessionWaitForExitMs,
            pollIntervalMs: configuration.daemonStopSessionWaitForExitPollIntervalMs,
            onExitObserved: onExit,
          });
          return runners.every(({ trackingKey }) => !sessions.has(trackingKey));
        },
      });

      expect((await stop(sessionId)).status).toBe('incomplete');
      expect(sessions.get(tracked.trackingKey)).toBe(tracked);
      expect(finalPresenceObserved).toBe(false);
      expect(unexpectedExitObserved).toBe(false);
      homeAvailable = true;
      expect(await stop(sessionId)).toEqual({ status: 'stopped' });
      expect(finalPresenceObserved).toBe(true);
      expect(sessions.size).toBe(0);
      expect(await listSessionMarkers()).toEqual([]);
      expect(unexpectedExitObserved).toBe(false);
    });
  });
});
