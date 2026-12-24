import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

/** A Home that settles a guest's turn only for a call that carries the start it signed for them. */
describe('a scoped Session whose runner is gone', () => {
  const guestSession = 'guest-session';
  const ownSession = 'own-session';
  const sent: Array<Readonly<{ sessionId: string; withStart: boolean; signIn: string | undefined }>> = [];
  const previousEnv = { home: process.env.HAPPIER_HOME_DIR, server: process.env.HAPPIER_SERVER_URL };
  let home: Server;
  let homeDir: string;

  beforeEach(async () => {
    sent.length = 0;
    homeDir = await mkdtemp(join(tmpdir(), 'happier-scoped-turn-end-'));
    home = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const received: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const signed = decodeExternalActionHttpBodyV1(received);
        const { sessionId } = (signed?.body ?? received) as ReturnType<typeof turnEnd>;
        const start = signed?.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        sent.push({ sessionId, withStart: start !== undefined, signIn: request.headers.authorization });
        const accepted = sessionId === ownSession || start !== undefined;
        response.writeHead(accepted ? 200 : 403, { 'content-type': 'application/json' });
        response.end(JSON.stringify(accepted ? { success: true, receipt: { ...turnEnd(sessionId), decision: 'applied', appliedAt: 2 } } : { error: 'forbidden' }));
      });
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    process.env.HAPPIER_HOME_DIR = homeDir;
    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${(home.address() as AddressInfo).port}`;
    vi.resetModules();
  });

  afterEach(async () => {
    await new Promise(resolve => home.close(resolve));
    for (const [name, value] of [['HAPPIER_HOME_DIR', previousEnv.home], ['HAPPIER_SERVER_URL', previousEnv.server]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(homeDir, { recursive: true, force: true });
  });

  async function recordExitedGuestRunner() {
    const { configuration } = await import('@/configuration');
    const { readOrCreateInstallationIdentitySync } = await import('@/daemon/identity/store');
    const { writeSessionMarker } = await import('@/daemon/sessionRegistry');
    const { installationId } = readOrCreateInstallationIdentitySync();
    const attribution = { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'machine', installationId };
    const trackingKey = legacyPidSessionTrackingKey(12_351);
    await writeSessionMarker({ trackingKey, pid: 12_351, processStartTimeMs: 1, happySessionId: guestSession,
      respawn: { version: 1, directory: homeDir, vendorResumeId: 'conversation' },
      scopedSessionRequester: { homeServerIdentityId: 'home', attribution, start: { v: 1, token: 'signed-start', binding: {
        actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine', installationId,
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId: 'machine' } } } } });
    return trackingKey;
  }

  async function openMachine() {
    const { ApiMachineClient } = await import('./apiMachine');
    const { configuration } = await import('@/configuration');
    const { readInstallationIdentityIfExistsSync } = await import('@/daemon/identity/store');
    const { createRequesterSessionRuntimeContextResolver, resolveRequesterSessionBootstrapFromCustody } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
    const serverId = configuration.activeServerId;
    const attribution = { serverId, accountId: 'guest', machineId: 'machine', installationId: readInstallationIdentityIfExistsSync()!.installationId };
    const trackingKey = legacyPidSessionTrackingKey(12_351);
    // As the daemon wires it. Nobody's sign-in is kept for the guest's Session, and the owner's must not stand in for it.
    const resolve = createRequesterSessionRuntimeContextResolver({
      trackedSessions: new Map([[trackingKey, { trackingKey, startedBy: 'daemon', pid: 12_351, happySessionId: guestSession,
        requesterWorkAttributionV1: attribution }]]),
      getCreateRuntime: () => async () => { throw new Error('A sign-in was found where none is kept'); },
      recoverBootstrap: request => resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: configuration.happyHomeDir, serverId,
        sessionId: request.sessionId, serverHttpBaseUrl: configuration.serverUrl,
        machineAdmissionBoundary: { machineId: 'machine', daemonToken: 'machine-bearer', isHomeCurrent: () => true,
          readInstallation: readInstallationIdentityIfExistsSync, getObservedServerIdentityId: () => 'home' },
        ...(request.attribution ? { expectedAttribution: request.attribution } : {}),
        legacyOwnerCredentials: { token: 'machine-bearer', encryption: null } }),
    });
    return new ApiMachineClient('machine-bearer', { id: 'machine', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
      { requesterSessionRuntime: { serverId, resolve, release: async () => undefined } });
  }
  const turnEnd = (sessionId: string) => ({ v: 1, sessionId, mutationId: `daemon-observed-exit:${sessionId}`, action: 'end_session',
    turnId: 'turn-1', observedAt: 1 } as const);

  it('ends the turn at the Home with the start signed for that person, and adds it to no other Session', async () => {
    await recordExitedGuestRunner();
    const machine = await openMachine();
    try {
      await machine.enqueueDaemonTerminalExactTurnEnd(turnEnd(guestSession));
      await machine.enqueueDaemonTerminalExactTurnEnd(turnEnd(ownSession));
      await vi.waitFor(() => expect(new Set(sent.map(call => call.sessionId)).size).toBe(2), { timeout: 5_000 });
      expect(sent).toEqual([{ sessionId: guestSession, withStart: true, signIn: 'Bearer machine-bearer' },
        { sessionId: ownSession, withStart: false, signIn: 'Bearer machine-bearer' }]);
    } finally {
      await machine.shutdown();
    }
  });

  it('sends a turn end that was still waiting when this Machine went off', async () => {
    const trackingKey = await recordExitedGuestRunner();
    const { configuration } = await import('@/configuration');
    const { removeSessionMarker } = await import('@/daemon/sessionRegistry');
    const { resolveSessionClientDurableMutationJournalPaths } = await import('./session/client/transport/mutations/sessionClientDurableMutationPersistence');
    const { mkdir, writeFile } = await import('node:fs/promises');
    await removeSessionMarker(trackingKey);
    const { queuePath } = resolveSessionClientDurableMutationJournalPaths({ activeServerDir: configuration.activeServerDir,
      sessionId: guestSession, custody: 'daemon' });
    await mkdir(join(queuePath, '..'), { recursive: true });
    const payload = turnEnd(guestSession);
    await writeFile(queuePath, JSON.stringify({ v: 1, mutations: [{ kind: 'session_turn_mutation', mutationId: payload.mutationId,
      payload, createdAt: 1, attempts: 0, nextAttemptAt: 0 }] }));
    const machine = await openMachine();
    try {
      await machine.recoverDaemonTerminalSessionMutationJournals({
        bindUsageLimitRecoveryJournals: async boundSessionIds => ({ boundSessionIds, retainedSessionIds: [] }) });
      expect(sent).toEqual([{ sessionId: guestSession, withStart: true, signIn: 'Bearer machine-bearer' }]);
    } finally {
      await machine.shutdown();
    }
  });
});
