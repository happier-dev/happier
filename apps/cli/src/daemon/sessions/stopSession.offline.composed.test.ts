import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { configuration } from '@/configuration';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import axios, { AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { StopSessionResultSchema, SessionMetadataTuplePatchV1Schema, createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { MachineSessionTerminalCaptureResponseV1Schema } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { hostedSessionFixture } from '../testkit/hostedSession.testkit';
import { readProcessIdentityByPid } from '../processIdentity';
import { readSessionMarker, writeSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import type { ApiMachineClient } from '@/api/apiMachine';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createOnChildExited } from './onChildExited';
import { createStopSession } from './stopSession';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';
import { resolveTrackedSessionTerminalHostExitCandidate, shouldRetainTrackedTerminalHostExitMarker } from './disconnectedTerminalHostSupervision';
import { retireExactTerminalControlServiceability, retireStoppedPlainRunnerControlServiceability } from './retireTerminalControlServiceability';
import { reattachTrackedSessionsFromMarkers, readOrphanedDeadPlainRunnerMarkers } from './reattachFromMarkers';
import { publishOrphanedStartupSessionEnds } from './publishOrphanedStartupSessionEnds';
import { recoverStrandedTerminalControlServiceability } from './recoverStrandedTerminalControlServiceability';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { retireObservedSessionRunnerMetadata } from './plainRunnerRetirement';
import { retireOrphanedTerminalControlServiceability } from './retireOrphanedTerminalControlServiceability';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createStorageCategoryCatalog } from '@/storage/categoryCatalog';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { readStorageStoppedSessions } from '../resources/readStorageStoppedSession';

describe.skipIf(process.platform !== 'linux')('offline Stop through physical exit, marker custody and Home recovery', () => {
  it('publishes the unrequested end of a shared hosted command once after Home returns', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'offline-hosted-exit-' }, async ({ homeDir }) => {
      // The local host can report one command ending while its process serves other Sessions.
      const identity = await readProcessIdentityByPid(process.pid);
      if (identity?.processStartTimeMs === undefined) throw new Error('Fixture host identity unavailable');
      const trackingKey = mintSessionTrackingKey();
      const sessionId = 'naturally-ended-session';
      const runner = { trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon' as const,
        processStartTimeMs: identity.processStartTimeMs };
      const exit = { reason: 'process-exited', code: 0, signal: null, trackingKey } as const;
      const tracked: TrackedSession = { ...runner, hostedSession: hostedSessionFixture({ hasReportedCommandEnd: () => true }) };
      const trackedSessionsByKey = new Map([[trackingKey, tracked]]);
      await writeSessionMarker({ ...runner, cwd: homeDir, activeTurnId: 'running-turn' });
      const onExit = createOnChildExited({
        trackedSessionsByKey, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => null, deferUnpublishedExitToMarkerRecovery: true,
      });
      await onExit(process.pid, exit);
      expect(trackedSessionsByKey.size).toBe(0);
      expect(await readSessionMarker(trackingKey)).toMatchObject({ hostedCommandEnded: true });

      const authority = { kind: 'generation', publisherGeneration: '7' } as const;
      const finalize = vi.fn(async () => ({ v: 1 as const, status: 'closed' as const, sessionId }));
      const enqueue = vi.fn(async () => {});
      const reconnect = async () => publishOrphanedStartupSessionEnds({
        serverId: configuration.activeServerId,
        orphanedDeadDaemonSessions: await readOrphanedDeadPlainRunnerMarkers(),
        apiMachine: {
          captureMachineSessionTerminal: async () => ({ v: 1, status: 'captured', sessionId, authority }),
          finalizeMachineSessionTerminal: finalize,
          enqueueDaemonTerminalExactTurnEnd: enqueue,
        },
      });
      await expect(reconnect()).resolves.toEqual([]);
      expect(await readSessionMarker(trackingKey)).toBeNull();
      await expect(reconnect()).resolves.toEqual([]);
      expect(finalize).toHaveBeenCalledExactlyOnceWith({ sessionId, authority });
      expect(enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId, turnId: 'running-turn' }));
    });
  });

  it('recovers the ended runner when its old PID belongs to a different process', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'offline-stop-reused-pid-' }, async ({ homeDir }) => {
      const observed = await readProcessIdentityByPid(process.pid);
      if (observed?.processStartTimeMs === undefined) throw new Error('Fixture process identity unavailable');
      const marker = {
        happyHomeDir: homeDir,
        happySessionId: 'stopped-session',
        trackingKey: mintSessionTrackingKey(),
        pid: process.pid,
        startedBy: 'daemon' as const,
        processStartTimeMs: observed.processStartTimeMs - 10_000,
        activeTurnId: 'old-turn',
      };
      await writeSessionMarker(marker);
      const { processStartTimeMs: _oldGeneration, ...unproven } = marker;
      const unprovenKey = mintSessionTrackingKey();
      await writeSessionMarker({ ...unproven, trackingKey: unprovenKey, happySessionId: 'unproven-session' });
      const expected = [{
        sessionId: marker.happySessionId, trackingKey: marker.trackingKey, pid: marker.pid,
        processStartTimeMs: marker.processStartTimeMs, activeTurnId: marker.activeTurnId,
      }];
      const recovery = await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: new Map() });
      expect({
        startup: recovery.orphanedDeadDaemonSessions,
        reconnect: await readOrphanedDeadPlainRunnerMarkers(),
      }).toEqual({ startup: expected, reconnect: expected });
      const enqueue = vi.fn(async () => {});
      await expect(publishOrphanedStartupSessionEnds({
        serverId: 'home',
        orphanedDeadDaemonSessions: recovery.orphanedDeadDaemonSessions,
        apiMachine: {
          captureMachineSessionTerminal: async sessionId => ({ v: 1, status: 'already_inactive', sessionId }),
          enqueueDaemonTerminalExactTurnEnd: enqueue,
          finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive'); },
        },
      })).resolves.toEqual([]);
      expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: marker.happySessionId, turnId: 'old-turn' }));
      expect(await readSessionMarker(marker.trackingKey)).toBeNull();
      expect(await readSessionMarker(unprovenKey)).not.toBeNull();
      expect(await readProcessIdentityByPid(process.pid)).toMatchObject({ processStartTimeMs: observed.processStartTimeMs });
    });
  });

  it.each(['bound', 'missing-owned-host', 'mode-only', 'mode-only-offline', 'terminal-started-offline', 'missing-marker', 'live-child',
    'unreported-dead-runner', 'unreported-live-runner', 'never-ready', 'ready-retired',
    'never-ready-e2ee', 'ready-retired-e2ee', 'session-host-offline'] as const)('releases only durably recoverable dead custody: %s', async wiring => {
    await withConfiguredDaemonTestHome({ prefix: 'offline-stop-' }, async ({ homeDir }) => {
      const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
        { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const exited = once(child, 'exit');
      await once(child, 'message');
      const pid = child.pid!;
      const identity = await readProcessIdentityByPid(pid);
      if (!identity) throw new Error('Owned fixture process identity unavailable');
      // A native runner can publish hostPid before its webhook binds it to the
      // tracked launcher. Stop must re-prove that metadata owner, not ignore it.
      const unreported = wiring === 'unreported-dead-runner' || wiring === 'unreported-live-runner';
      const nativeChild = unreported ? spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }) : null;
      const nativeExited = nativeChild ? once(nativeChild, 'exit') : null;
      if (nativeChild) await once(nativeChild, 'message');
      const nativeIdentity = nativeChild?.pid ? await readProcessIdentityByPid(nativeChild.pid) : null;
      if (nativeChild && !nativeIdentity) throw new Error('Owned native runner identity unavailable');
      const sessionId = `offline-stop-${wiring}`;
      const startedBy = wiring === 'terminal-started-offline' ? 'terminal' as const : 'daemon' as const;
      const hosted = wiring === 'session-host-offline';
      const trackingKey = hosted ? mintSessionTrackingKey() : legacyPidSessionTrackingKey(pid);
      const hostedExit = { reason: 'process-exited', code: 0, signal: null, trackingKey } as const;
      const tracked: TrackedSession = { trackingKey, pid, ...(!hosted ? { childProcess: child } : {}), startedBy, happySessionId: sessionId,
        processStartTimeMs: identity.processStartTimeMs, processCommandHash: identity.processCommandHash,
        stopRequestedAtMs: Date.now(), spawnOptions: { directory: homeDir },
        ...(hosted ? { hostedSession: { ...hostedSessionFixture({ hasReportedCommandEnd: () => true }),
          readReportedExit: () => hostedExit } } : {}),
        ...(wiring === 'missing-owned-host' ? { hostedTerminal: { mode: 'tmux' as const },
          publishedTerminalControlServiceabilityAttachmentId: 'retired-owned-host' } : {}) };
      if (wiring !== 'missing-marker') await writeSessionMarker({ trackingKey, pid, happySessionId: sessionId, startedBy,
        processStartTimeMs: identity.processStartTimeMs, processCommandHash: identity.processCommandHash });
      const modeOnly = wiring === 'mode-only' || wiring === 'mode-only-offline';
      const alreadyAbsent = wiring.startsWith('never-ready') || wiring.startsWith('ready-retired');
      const accountMode = wiring.endsWith('-e2ee') ? 'e2ee' : 'plain';
      const secret = new Uint8Array(32).fill(7);
      const credentials = { token: 'fixture', encryption: accountMode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
      const accountCurrentness = { mode: accountMode, version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: accountMode === 'e2ee'
          ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint)
          : null, updatedAt: 1 };
      let online = wiring === 'mode-only' || unreported || alreadyAbsent;
      let retired = false;
      let retirementResult: Awaited<ReturnType<typeof retireExactTerminalControlServiceability>> | undefined;
      const raw = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 0,
        metadataVersion: 1, metadata: JSON.stringify({ path: homeDir, machineId: 'fixture-machine',
          hostPid: nativeChild?.pid ?? pid, hostProcessStartTimeMs: nativeIdentity?.processStartTimeMs ?? identity.processStartTimeMs,
          ...(modeOnly ? { terminal: { mode: 'tmux' } } : {}),
          ...(wiring === 'missing-owned-host' ? { terminal: { mode: 'tmux', controlServiceabilityV1: {
            v: 1, attachmentId: 'retired-owned-host', state: 'servable', observedAt: 1 } } } : {}) }) });
      const refusal = () => Object.assign(new Error('Home unreachable'), { code: 'ECONNREFUSED' });
      const response = { status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
      // Only genuine HTTP/socket carriers are replaced; all lifecycle, storage,
      // metadata production and strict consumer schemas below remain real.
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (!online) throw refusal();
        return { ...response, data: String(url).includes('/v2/sessions/') ? { session: raw } : accountCurrentness };
      });
      const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        if (!online) throw refusal();
        const parsed = SessionMetadataTuplePatchV1Schema.parse(body);
        // Migration preserves the legacy tuple; the following owner write retires it.
        if (parsed.mode === 'owner_migration') {
          raw.metadataLayoutVersion = 1;
          raw.metadata = parsed.target.sharedMetadata.ciphertext;
          raw.ownerMetadata = parsed.target.ownerMetadata;
          raw.agentState = parsed.target.agentState.ciphertext;
          raw.metadataVersion += 1;
          return { ...response, data: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
        }
        if (parsed.mode !== 'owner') throw new Error('Expected an owner retirement write');
        if (modeOnly) expect.soft(parsed).toMatchObject({ mode: 'owner', ownerMetadata: { t: 'plain', v: { runtime: {
          lifecycleState: 'stopped', lifecycleStateSince: expect.any(Number), terminal: { mode: 'tmux' },
        } } } });
        else if (!alreadyAbsent) expect.soft(parsed).toMatchObject({ mode: 'owner', ownerMetadata: { t: 'plain', v: { runtime: {
          terminal: { mode: wiring === 'missing-owned-host' ? 'tmux' : 'plain', controlServiceabilityV1: {
            retired: true, ...(wiring === 'missing-owned-host' ? { attachmentId: 'retired-owned-host' } : {}) } } } } } });
        raw.ownerMetadata = parsed.ownerMetadata;
        raw.agentState = parsed.agentState.ciphertext;
        if (alreadyAbsent) expect(tryDecryptSessionOwnerMetadataView({ credentials,
          accountEncryptionMode: accountMode, rawSession: raw })).toMatchObject({
          lifecycleState: 'stopped', lifecycleStateSince: expect.any(Number),
          terminal: { mode: 'plain', controlServiceabilityV1: { retired: true } },
        });
        retired = true;
        return { ...response, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
      });
      let terminalClosed = false;
      const machine = {
        captureMachineSessionTerminal: async () => {
          if (!online) throw refusal();
          return MachineSessionTerminalCaptureResponseV1Schema.parse(hosted && !terminalClosed
            ? { v: 1, status: 'captured', sessionId, authority: { kind: 'generation', publisherGeneration: '7' } }
            : { v: 1, status: 'already_inactive', sessionId });
        },
        finalizeMachineSessionTerminal: async (target) => {
          expect(hosted).toBe(true);
          expect(target).toEqual({ sessionId, authority: { kind: 'generation', publisherGeneration: '7' } });
          terminalClosed = true;
          return { v: 1, status: 'closed', sessionId };
        },
        enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('No turn identity must not invent a turn mutation'); },
      } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal' | 'enqueueDaemonTerminalExactTurnEnd'>;
      const sessions = new Map([[tracked.trackingKey, tracked]]);
      const onExit = createOnChildExited({ trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(),
        sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine as ApiMachineClient,
        shouldPreserveSessionMarkerOnExit: () => shouldRetainTrackedTerminalHostExitMarker({ tracked, happyHomeDir: homeDir }),
        onFinalTrackedSessionExitStaged: async () => {
          await resolveTrackedSessionTerminalHostExitCandidate({ tracked, pid, happyHomeDir: homeDir, attachmentInfo: null });
        } });
      const retire = async (stoppedAt?: number, expectedRunner = { pid, startTimeMs: identity.processStartTimeMs }) => {
        const input = { credentials, sessionId, terminalMode: 'plain' as const,
          expectedRunner, stoppedAt };
        const retirement = await retireExactTerminalControlServiceability(input);
        retirementResult = retirement;
        if (!alreadyAbsent) expect(retirement).toBe(unreported ? 'superseded' : 'retired');
        return retirement;
      };
      const observeExit = async ({ runners }: Pick<Parameters<typeof waitForTrackedRunnerProcessesExit>[0], 'runners'>, onExitObserved?: typeof onExit) =>
        await waitForTrackedRunnerProcessesExit({ runners, timeoutMs: 0, pollIntervalMs: 0,
          onExitObserved });
      try {
        if (wiring !== 'live-child' && !hosted) { child.kill('SIGTERM'); await exited; }
        if (wiring === 'unreported-dead-runner') { nativeChild!.kill('SIGTERM'); await nativeExited; }
        if (alreadyAbsent) {
          // A never-ready launch need not publish its runner tuple. A READY
          // runner's ordinary exit owner removes that tuple before a later Stop.
          const metadata = wiring.startsWith('never-ready') ? { path: homeDir, machineId: 'fixture-machine' }
            : await retireObservedSessionRunnerMetadata({ metadata: { ...JSON.parse(raw.metadata!),
                lifecycleState: 'running', lifecycleStateSince: Date.now() }, sessionId,
              happyHomeDir: homeDir, trackedSession: tracked,
              expectedRunner: { pid, startTimeMs: identity.processStartTimeMs! } });
          expect(metadata).not.toHaveProperty('hostPid');
          const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: accountMode,
            metadata, agentState: null, ...(accountMode === 'e2ee'
              ? { storedContentMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy' }
              : { storedContentMode: 'plain' }) });
          Object.assign(raw, { encryptionMode: accountMode, metadataLayoutVersion: fields.metadataLayoutVersion,
            metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState });
        }
        const stop = createStopSession({ trackedSessionsByKey: sessions, areTrackedRunnersExited: observeExit,
          onChildExited: onExit,
          waitForTrackedRunnersExit: async input => await observeExit(input, onExit)
            && input.runners.every(({ trackingKey }) => !sessions.has(trackingKey)),
          retireAbsentTerminalControlServiceability: ({ stoppedAt }) =>
            retireStoppedPlainRunnerControlServiceability({ sessionId, trackedSession: tracked,
              publishRetirement: expectedRunner => retire(stoppedAt, expectedRunner) }),
          // Exact retirement must settle its own idempotent cases without the
          // optional untracked recovery path lending a second topology proof.
          recoverStrandedTerminalControlServiceability: alreadyAbsent ? undefined : input => recoverStrandedTerminalControlServiceability({
            ...input, credentials: { token: 'fixture', encryption: null }, currentMachineId: 'fixture-machine',
            loadTerminalHostAdapters: async () => ({}),
            retireExactTerminalControlServiceability: target => retireExactTerminalControlServiceability({
              ...target, credentials: { token: 'fixture', encryption: null },
            }),
          }),
          // Refuse OS effect authority for the live-child sensitivity vector.
          retireUpstreamAuthorityBeforeProcessStop: wiring === 'live-child' ? async () => false : undefined });
        const result = StopSessionResultSchema.parse(await stop(sessionId));
        if (hosted) {
          expect(result).toEqual({ status: 'stopped' });
          expect(sessions.size).toBe(0);
          expect((await readProcessIdentityByPid(pid))?.processStartTimeMs).toBe(identity.processStartTimeMs);
          expect(await readSessionMarker(trackingKey)).toMatchObject({ happySessionId: sessionId });
          expect(terminalClosed).toBe(false);
          const restartedSessions = new Map();
          const recovered = await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: restartedSessions });
          expect(restartedSessions.size).toBe(0);
          expect(recovered.orphanedDeadDaemonSessions).toEqual(await readOrphanedDeadPlainRunnerMarkers());
          expect(recovered.orphanedDeadDaemonSessions).toEqual([expect.objectContaining({ sessionId, trackingKey })]);
          online = true;
          expect(await publishOrphanedStartupSessionEnds({ serverId: configuration.activeServerId, apiMachine: machine,
            orphanedDeadDaemonSessions: recovered.orphanedDeadDaemonSessions,
            retireTerminalControlServiceability: marker => retireOrphanedTerminalControlServiceability({ marker, credentials }),
          })).toEqual([]);
          expect(terminalClosed).toBe(true);
          expect(retired).toBe(true);
          expect(await readSessionMarker(trackingKey)).toBeNull();
        } else if (alreadyAbsent) {
          expect(result).toEqual({ status: 'stopped' });
          expect(retirementResult).toBe('retired');
          expect(retired).toBe(true);
          expect(sessions.size).toBe(0);
          expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
          if (wiring.startsWith('never-ready')) {
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
              expect(String(url)).toMatch(/\/v2\/sessions\/read-batch$/u);
              return { ...response, data: SessionReadBatchResponseV1Schema.parse({
                results: SessionReadBatchRequestV1Schema.parse(body).sessionIds.map(id => ({
                  sessionId: id,
                  detail: id === sessionId ? { status: 200, body: { session: raw } } : { status: 404, body: { error: 'not_found' } },
                })),
              }) };
            });
            try {
              const allocations = createManagedSessionDirectories({ activeServerDir: homeDir });
              const allocation = await allocations.materializeForFreshSpawn({ sessionCreationTag: 'stopped-storage' });
              await allocations.bind({ allocationId: allocation.allocationId, sessionId });
              const liveCwd = join(homeDir, 'another-workspace');
              const uploads = (cwd: string, id: string) => join(cwd, '.happier', 'uploads', 'artifacts', id);
              const stopped = uploads(homeDir, sessionId);
              const live = uploads(liveCwd, 'live');
              const unmatched = uploads(liveCwd, 'unmatched');
              const misplaced = uploads(liveCwd, sessionId);
              const misplacedLive = uploads(homeDir, 'live');
              for (const path of [stopped, live, unmatched, misplaced, misplacedLive]) await mkdir(path, { recursive: true });
              const readInUsePaths = () => ({ reliable: true, paths: [] });
              const catalogDeps = { happyHomeDir: homeDir, activeServerDir: homeDir,
                now: () => Date.now() + 40 * 86_400_000,
                readProjects: () => ({ status: 'ready', projects: [] }),
                readInUsePaths,
                readTrackedSessions: () => [{ sessionId: 'live', cwd: liveCwd, running: true }],
                readStoppedSessions: (ids: readonly string[]) => readStorageStoppedSessions({ credentials, machineId: 'fixture-machine', sessionIds: ids }),
              } satisfies Parameters<typeof createStorageCategoryCatalog>[0];
              const catalog = createStorageCategoryCatalog({ ...catalogDeps, managedSessionDirectories: allocations });
              const byPath = new Map((await catalog.discover()).map(item => [item.path, item]));
              for (const path of [allocation.directory, stopped]) {
                expect(byPath.get(path)).toMatchObject({ sessionId, verdict: 'caution', categoryGroup: { id: 'stopped' } });
              }
              expect(byPath.get(live)).toMatchObject({ sessionId: 'live', verdict: 'keep', reason: { code: 'in_use' } });
              for (const path of [unmatched, misplaced, misplacedLive]) {
                expect.soft(byPath.get(path)).toMatchObject({ verdict: 'check' });
                expect.soft(byPath.get(path)).not.toHaveProperty('sessionId');
              }
              await expect(catalog.discoverPage([stopped], readInUsePaths())).resolves.toEqual(expect.arrayContaining([
                expect.objectContaining({ path: stopped, sessionId, verdict: 'caution', categoryGroup: { id: 'stopped', olderThanDays: 30 } }),
              ]));
              const ordinaryWorkspace = createStorageCategoryCatalog(catalogDeps);
              const scoped = (await ordinaryWorkspace.discoverPage([stopped], readInUsePaths())).find(item => item.path === stopped);
              expect(scoped).toMatchObject({ sessionId, verdict: 'caution' });
              // Pile Add uses the operation catalog with the exact selected path.
              await expect(ordinaryWorkspace.discover([stopped])).resolves.toEqual(expect.arrayContaining([
                expect.objectContaining({ itemId: scoped?.itemId, path: stopped, sessionId, verdict: 'caution' }),
              ]));
            } finally {
              post.mockRestore();
            }
          }
        } else if (unreported) {
          expect(retirementResult).toBe('superseded');
          expect(result).toEqual(wiring === 'unreported-dead-runner' ? { status: 'stopped' }
            : { status: 'incomplete', reason: 'tracked_runner_absent' });
          expect(retired).toBe(wiring === 'unreported-dead-runner');
          expect(sessions.size).toBe(0);
          if (wiring === 'unreported-live-runner') expect(nativeChild!.exitCode === null && nativeChild!.signalCode === null).toBe(true);
        } else if (wiring === 'mode-only') {
          expect(result).toEqual({ status: 'stopped' });
          expect(retirementResult).toBe('retired');
          expect(sessions.size).toBe(0);
          // The exit owner retains exact marker evidence until Home finality
          // and control retirement converge through the existing recovery owner.
          expect(await readSessionMarker(tracked.trackingKey)).toMatchObject({ happySessionId: sessionId });
          const recovery = await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: sessions });
          expect(await publishOrphanedStartupSessionEnds({ serverId: configuration.activeServerId, apiMachine: machine,
            orphanedDeadDaemonSessions: recovery.orphanedDeadDaemonSessions,
            retireTerminalControlServiceability: async () => { await retire(); } })).toEqual([]);
          expect(await readSessionMarker(tracked.trackingKey)).toBeNull();
          expect(retired).toBe(true);
        } else if (wiring === 'bound' || wiring === 'missing-owned-host' || wiring === 'mode-only-offline'
            || wiring === 'terminal-started-offline') {
          expect(result).toEqual({ status: 'stopped' });
          // This fixture's zero-budget probe may finish before exit staging.
          // Join that existing lifecycle before driving connected-edge recovery.
          await onExit(pid, { reason: 'process-missing', code: null, signal: null });
          expect(sessions.has(tracked.trackingKey)).toBe(false);
          expect(await readSessionMarker(tracked.trackingKey)).toMatchObject({ happySessionId: sessionId, processStartTimeMs: identity.processStartTimeMs });
          online = true;
          // Reconnect scans disk independently of retained in-memory custody;
          // startup reattachment's already-adopted flag is not physical liveness.
          const orphanedDeadDaemonSessions = await readOrphanedDeadPlainRunnerMarkers();
          expect(orphanedDeadDaemonSessions).toEqual([{ trackingKey: tracked.trackingKey, pid, sessionId, processStartTimeMs: identity.processStartTimeMs }]);
          const input = { serverId: configuration.activeServerId, apiMachine: machine, orphanedDeadDaemonSessions,
            retireTerminalControlServiceability: async () => { await retire(); } };
          // Machine finality is reachable before the metadata HTTP path. Its
          // success alone must not erase the remaining retirement obligation.
          get.mockRejectedValueOnce(refusal());
          expect(await publishOrphanedStartupSessionEnds(input)).toEqual(orphanedDeadDaemonSessions);
          expect(await readSessionMarker(tracked.trackingKey)).not.toBeNull();
          expect(await publishOrphanedStartupSessionEnds(input)).toEqual([]);
          expect(retired).toBe(!modeOnly);
          expect(await readSessionMarker(tracked.trackingKey)).toBeNull();
        } else {
          expect(result.status).toBe('incomplete');
          expect(sessions.get(tracked.trackingKey)).toBe(tracked);
          expect(retired).toBe(false);
          if (wiring === 'live-child') expect(child.exitCode === null && child.signalCode === null).toBe(true);
        }
      } finally {
        get.mockRestore(); patch.mockRestore();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        if (nativeChild && nativeChild.exitCode === null && nativeChild.signalCode === null) nativeChild.kill('SIGKILL');
        await exited;
        await nativeExited;
      }
    });
  });
});
