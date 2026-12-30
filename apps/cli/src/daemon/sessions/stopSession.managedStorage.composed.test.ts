import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { promisify } from 'node:util';
import axios, { AxiosHeaders } from 'axios';
import { expect, it, vi } from 'vitest';

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
} from '@happier-dev/protocol';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { ApiMachineClient } from '@/api/apiMachine';
import { readProcessIdentityByPid } from '../processIdentity';
import { readStorageStoppedSessions } from '../resources/readStorageStoppedSession';
import { writeSessionMarker } from '../sessionRegistry';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { createOnChildExited } from './onChildExited';
import { legacyPidSessionTrackingKey, type TrackedSessionMap } from './sessionTrackingKey';
import { createStopSession } from './stopSession';
import { waitForExistingSessionExitIfStopRequested } from './waitForExistingSessionExitIfStopRequested';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';

it.skipIf(process.platform !== 'linux')('keeps a recently stopped managed Git Session in Storage and the Pile under an idle host cwd', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'stop-managed-storage-' }, async ({ homeDir }) => {
    const sessionId = 'managed-session';
    const machineId = 'fixture-machine';
    const activeServerDir = join(homeDir, 'server');
    const allocations = createManagedSessionDirectories({ activeServerDir });
    const { allocationId, directory } = await allocations.materializeForFreshSpawn({ sessionCreationTag: 'managed-git' });
    await allocations.bind({ allocationId, sessionId });
    await promisify(execFile)('git', ['init', '-q', directory]);

    const child = spawn(process.execPath, ['-e', "process.send('ready'); process.on('message', () => process.exit(0))"], {
      cwd: directory, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const exited = once(child, 'exit');
    let stoppedAt: number;
    const sessions: TrackedSessionMap = new Map();
    try {
      await once(child, 'message');
      const pid = child.pid!;
      const identity = await readProcessIdentityByPid(pid);
      if (identity?.processStartTimeMs === undefined) throw new Error('Owned runner identity unavailable');
      const trackingKey = legacyPidSessionTrackingKey(pid);
      const runner = { trackingKey, pid, startedBy: 'daemon', happySessionId: sessionId, cwd: directory,
        processStartTimeMs: identity.processStartTimeMs, processCommandHash: identity.processCommandHash } as const;
      await writeSessionMarker(runner);
      sessions.set(trackingKey, { ...runner, childProcess: child, spawnOptions: { directory } });
      const machine = {
        captureMachineSessionTerminal: async () => ({ v: 1, status: 'already_inactive', sessionId } as const),
        finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive Session was finalized again'); },
        enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('Unexpected turn end'); },
      } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal' | 'enqueueDaemonTerminalExactTurnEnd'>;
      const onExit = createOnChildExited({
        trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => machine as ApiMachineClient,
      });
      const stop = createStopSession({
        trackedSessionsByKey: sessions, onChildExited: onExit,
        areTrackedRunnersExited: ({ runners }) => waitForTrackedRunnerProcessesExit({ runners, timeoutMs: 0, pollIntervalMs: 0 }),
        waitForTrackedRunnersExit: async ({ runners }) => {
          await waitForExistingSessionExitIfStopRequested({
            sessionId, trackedSessionsByKey: sessions, expectedRunners: runners, timeoutMs: 0, pollIntervalMs: 0,
            onExitObserved: onExit,
          });
          return runners.every(({ trackingKey }) => !sessions.has(trackingKey));
        },
      });
      child.send('exit');
      await exited;
      stoppedAt = Date.now();
      expect(await stop(sessionId)).toEqual({ status: 'stopped' });
      expect(sessions.size).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }

    // The runner had already published its owner lifecycle tuple before the daemon returned Stop.
    const secret = new Uint8Array(32).fill(7);
    const credentials = { token: 'fixture', encryption: { type: 'legacy' as const, secret } };
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy',
      metadata: { path: directory, machineId, lifecycleState: 'stopped', lifecycleStateSince: stoppedAt }, agentState: null,
    });
    const raw = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'e2ee',
      metadataLayoutVersion: fields.metadataLayoutVersion, metadataVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState });
    const accountCurrentness = { mode: 'e2ee', version: 1, signingKeyFingerprint: null, updatedAt: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: credentials.encryption }).contentPublicKeyFingerprint),
    };
    const response = { status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(String(url)).toMatch(/account.*encryption/u);
      return { ...response, data: accountCurrentness };
    });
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
      const readStoppedSessions = (sessionIds: readonly string[]) => readStorageStoppedSessions({ credentials, machineId, sessionIds });
      expect((await readStoppedSessions([sessionId])).get(sessionId)).toEqual({ sessionId, cwd: directory, running: false, stoppedAt });
      const { createStorageService } = await import('@/storage/storageService');
      const { createStoragePolicyFixture } = await import('@/storage/storagePolicy.testkit');
      const { createGitScmBackendRuntimeRegistration } = await import('../../../../../packages/plugins/scm-git/src/backend');
      const { createRegisteredScmBackendAdapter } = await import('@/scm/pluginBackends/registeredScmBackendAdapter');
      const { createScmBackendRegistry } = await import('@/scm/registry');
      const { createHostScmHostingProviderRuntimeServices } = await import('@/scm/hostingProviders/runtimeServices');
      const registration = createGitScmBackendRuntimeRegistration();
      const backend = createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' },
        qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
        hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({
          contributes: {}, scmHostingProvidersById: new Map(),
        }),
      });
      const actor = { accountId: 'fixture-owner', kind: 'person' as const, custodianAccountId: 'fixture-owner',
        assertCurrent: async () => {}, assertCurrentAuthority: async () => {} };
      let cwdPaths = [homeDir];
      const service = createStorageService({
        machineId, homeDir, resourcesPolicy: await createStoragePolicyFixture(),
        scmRegistry: createScmBackendRegistry([backend]), readVolumes: () => [],
        activityLog: await createActivityLog({ activeServerDir, resourceSummary: { reportAutomaticAction() {} } }),
        catalog: {
          happyHomeDir: homeDir, activeServerDir, managedSessionDirectories: allocations, tempRoot: join(homeDir, 'absent-tmp'),
          readProjects: () => ({ status: 'ready', projects: [] }),
          readInUsePaths: () => ({ reliable: true, paths: [], cwdPaths }),
          readTrackedSessions: () => [...sessions.values()].map(session => ({
            sessionId: session.happySessionId!, cwd: session.spawnOptions!.directory, running: true,
          })),
          readStoppedSessions,
        },
      });
      try {
        await service.refresh();
        const findRow = async () => (await service.categoryList('sessionFolders', { actor })).items.find(row => row.path === directory);
        const item = await findRow();
        if (!item) throw new Error('Managed directory is missing from measured Session folders');
        expect.soft(item).toMatchObject({ verdict: 'keep', reason: { code: 'recent' }, collectable: true,
          size: { allocatedBytes: expect.any(Number) } });
        const ref = { itemId: item.itemId, path: directory };
        await expect(service.pileSet({ machineId, add: [ref] }, { actor })).resolves.toMatchObject({ items: [ref] });
        await expect(service.pileGet({ actor })).resolves.toMatchObject({ items: [ref] });
        await expect(service.itemsCheck([ref], { actor })).resolves.toMatchObject({
          staying: [{ item: ref, reason: { code: 'unsupported', detail: { cause: 'checkout_reference_owner_unavailable' } } }],
        });
        cwdPaths = [homeDir, directory];
        await service.refresh();
        expect(await findRow()).toMatchObject({ itemId: ref.itemId, verdict: 'keep', reason: { code: 'in_use' } });
      } finally {
        service.dispose();
      }
    } finally {
      post.mockRestore();
      get.mockRestore();
    }
  });
});

it.skipIf(process.platform !== 'linux')('offers Stop in Storage review when a live cwd has no census Session binding', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'active-managed-storage-' }, async ({ homeDir }) => {
    const sessionId = 'running-session';
    const machineId = 'fixture-machine';
    const activeServerDir = join(homeDir, 'server');
    const allocations = createManagedSessionDirectories({ activeServerDir });
    const { allocationId, directory } = await allocations.materializeForFreshSpawn({ sessionCreationTag: 'managed-active' });
    await allocations.bind({ allocationId, sessionId });
    const { createStorageService } = await import('@/storage/storageService');
    const { createStoragePolicyFixture } = await import('@/storage/storagePolicy.testkit');
    const { buildStorageReview, selectStorageReviewApply, selectStorageReviewApplyAfterStop } =
      await import('../../../../ui/sources/components/machines/storage/storageReviewModel');
    const actor = { accountId: 'fixture-owner', kind: 'person' as const, custodianAccountId: 'fixture-owner',
      assertCurrent: async () => {}, assertCurrentAuthority: async () => {} };
    let running = true;
    const service = createStorageService({
      machineId, homeDir, resourcesPolicy: await createStoragePolicyFixture(), readVolumes: () => [],
      activityLog: await createActivityLog({ activeServerDir, resourceSummary: { reportAutomaticAction() {} } }),
      catalog: {
        happyHomeDir: homeDir, activeServerDir, managedSessionDirectories: allocations, tempRoot: join(homeDir, 'absent-tmp'),
        readProjects: () => ({ status: 'ready', projects: [] }),
        readInUsePaths: () => ({ reliable: true, paths: [], cwdPaths: running ? [homeDir, directory] : [homeDir] }),
        readTrackedSessions: () => [{ sessionId, cwd: directory, running, ...(running ? {} : { stoppedAt: Date.now() }) }],
      },
    });
    try {
      await service.refresh();
      const list = await service.categoryList('sessionFolders', { actor });
      const row = list.items.find(item => item.path === directory);
      if (!row) throw new Error('Managed directory is missing from measured Session folders');
      const ref = { itemId: row.itemId, path: directory };
      await service.pileSet({ machineId, add: [ref] }, { actor });
      const checked = await service.itemsCheck([ref], { actor });
      const review = buildStorageReview(checked, []);
      const selected = new Set([ref.itemId]);
      expect(selectStorageReviewApply(review, new Set(), 'trash').count).toBe(0);
      expect(selectStorageReviewApply(review, selected, 'trash').holders).toEqual([sessionId]);
      expect(checked.items[0]?.reason).toMatchObject({ code: 'in_use', detail: { sessionId } });
      running = false;
      const afterStop = buildStorageReview(await service.itemsCheck([ref], { actor }), []);
      expect(selectStorageReviewApplyAfterStop(review, selected, afterStop, 'trash')).toMatchObject({ count: 1, holders: [] });
    } finally {
      service.dispose();
    }
  });
});
