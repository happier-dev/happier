import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import * as ownerEnvelopes from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as persistence from '@/persistence';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { persistTerminalEnrollmentCredential } from '@/auth/persistTerminalEnrollmentCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { fetchSessionsPage } from '@/session/transport/http/sessionsHttp';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { writeMemorySettingsToDisk } from '@/settings/memorySettings';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture, createSessionRuntimeManagedSubtreeRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { readMemorySessionLocality } from './inventory/refreshMemoryInventory';
import { openSummaryShardIndexDb } from './summaryShardIndexDb';
import type { MemoryIndexerConnection, MemoryIndexerHost } from './memoryIndexerBoundary';
import { connectInProcessMemoryIndexer } from './testkit/inProcessMemoryIndexer';
import { startMemoryWorker } from './testkit/startMemoryWorker';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => {
  resetActiveAccountSettingsSnapshotForTests();
  withdrawActiveProjectAccountRowsSnapshot();
  env.restore();
  reloadConfiguration();
});

const homeId = 'srv_12345678901234567890123456789016';
const accountId = 'rotated-memory-owner';
const machineId = 'machine-1';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;

/**
 * A Machine paired again after two recovery-key replacements, running the real memory worker and in-process indexer
 * against the Account's Home over HTTP. Session rows are written by the real writers: `current` with the paired
 * sign-in, `retained` with the original legacy secret, as it was written before the replacements.
 */
async function pairedMemoryDaemon(dir: string) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  onTestFinished(async () => { await home.close(); });
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  reloadConfiguration();
  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const credentials = (await persistence.readStoredCredentialsForServerId(configuration.activeServerId))!;
  expect(credentials.encryption?.type).toBe('rotatedContent');
  // The daemon's held Account Settings lifetime; document admission is bound to it.
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    scopeKey: resolveAccountSettingsScopeKey(credentials), settingsVersion: home.state.settings.version, loadedAtMs: 1,
    settingsSecretsReadKeys: [] });

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.currentness.accountScopedWriteV2At });
  const store = async (id: string, writer: typeof original | typeof credentials) => {
    const key = await createResourceDataKey({ credentials: writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: writer, accountEncryptionMode: 'e2ee',
      storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey', writePolicy, agentState: null,
      metadata: { path: '', host: 'fixture-host', machineId, flavor: 'claude', summary: { text: id, updatedAt: 5 },
        sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({ machineId, agentPath: '/agent/project', machinePath: '/host/project' }) } });
    home.state.sessions.set(id, createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(id),
      seq: 2, encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey, agentState: null,
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata }));
  };

  await writeMemorySettingsToDisk({ v: 1, enabled: true, indexMode: 'hints', hints: { enabled: false } });
  let indexerHost!: MemoryIndexerHost;
  let indexerConnection!: MemoryIndexerConnection;
  const worker = await startMemoryWorker({ credentials, machineId, deps: {
    connectIndexer: async host => {
      indexerHost = host;
      indexerConnection = await connectInProcessMemoryIndexer({ credentials, machineId, host, fetchDecryptedTranscriptPageAfterSeq: async () => [] });
      return indexerConnection;
    },
  } });
  onTestFinished(async () => { await worker.stop(); });
  const tier1DbPath = worker.getTier1DbPath()!;
  /** Memory this Machine already indexed for the Session before the pass under test. */
  const indexed = (sessionId: string) => {
    const db = openSummaryShardIndexDb({ dbPath: tier1DbPath });
    try {
      db.insertSummaryShard({ sessionId, seqFrom: 1, seqTo: 2, createdAtFromMs: 1, createdAtToMs: 2,
        summary: `${sessionId} transcript about migrations`, keywords: ['migrations'], entities: [], decisions: [] });
    } finally { db.close(); }
  };
  const searchable = () => {
    const db = openSummaryShardIndexDb({ dbPath: tier1DbPath });
    try { return db.search({ query: 'migrations', scope: { type: 'global' }, maxResults: 10 }).map(hit => hit.sessionId).sort(); }
    finally { db.close(); }
  };
  /** Runs one worker operation and returns its result with the history reads it made. */
  const counted = async <T>(run: () => Promise<T>) => {
    const before = home.state.historyReads;
    const result = await run();
    return { result, historyReads: home.state.historyReads - before };
  };
  return { home, credentials, original, store, worker, indexed, searchable, counted,
    inventory: (signal?: AbortSignal) => indexerConnection.inventory(signal),
    commitHint: (...args: Parameters<MemoryIndexerHost['commitHint']>) => indexerHost.commitHint(...args) };
}

describe('memory on a Machine paired again after two recovery-key replacements', () => {
  it('publishes a hint for an older Session under its current write custody', async () => {
    await withTempDir('rotated-memory-hint-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained', d.original);
      const shard = { v: 1 as const, seqFrom: 1, seqTo: 2, createdAtFromMs: 1, createdAtToMs: 2,
        summary: 'Retained transcript summary', keywords: [], entities: [], decisions: [] };
      await d.commitHint({ sessionId: 'retained', sessionEncryptionMode: 'e2ee', shardPayload: shard, synopsisPayload: null });
      expect(d.home.state.sessionKeyRefreshes.map(row => row.sessionId)).toEqual(['retained']);
      const { resolveSessionEncryptionContextFromCredentials, openSessionStoredContent } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const ctx = resolveSessionEncryptionContextFromCredentials(d.credentials, d.home.state.sessions.get('retained')!);
      const record = [...d.home.state.sessionRecords.get('retained')!.values()][0];
      expect(openSessionStoredContent({ mode: 'e2ee', ctx: ctx!, content: record.content })).toEqual(shard);
      expect(d.home.state.unexpected).toEqual([]);
    });
  });

  it('commits the changed Goal and its notice for an older own Session', async () => {
    await withTempDir('rotated-goal-notice-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained', d.original);
      const { createDaemonSessionMutationCustody } = await import('@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody');
      const { splitDurableRegisteredSessionStateMetadata } = await import('@/agent/runtime/registry/pluginMetadataDurability');
      const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
      const { resolveSessionEncryptionContextFromCredentials, openSessionStoredContent, tryDecryptSessionOwnerMetadataView } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const custody = createDaemonSessionMutationCustody({ credentials: d.credentials });
      try {
        const sessionWorkStateV1 = { v: 1, backendId: 'codex', updatedAt: 1, primaryItemId: 'goal',
          items: [{ id: 'goal', kind: 'goal', origin: 'vendor', status: 'active', title: 'Finish the review', updatedAt: 1 }] };
        const { mutations } = splitDurableRegisteredSessionStateMetadata({
          sessionId: 'retained', current: {}, candidate: { sessionWorkStateV1 }, source: 'daemon',
        });
        const mutation = mutations.find((item): item is import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes').DaemonWorkStateFieldMutation =>
          item.fieldId === 'runtime.workState' && item.source === 'daemon' && item.deliveryClass === 'durable_required');
        if (!mutation) throw new Error('Expected the Goal mutation');
        const rawSession = (await fetchSessionById({ reason: 'session-control', token, sessionId: 'retained' }))!;
        const cancellation = new AbortController();
        const delivery = custody.stageWorkState({ mutation, rawSession, signal: cancellation.signal });
        void delivery.catch(() => {});
        try {
          await vi.waitFor(() => {
            expect(d.home.state.sessionKeyRefreshes.map(row => row.sessionId)).toEqual(['retained']);
            expect(d.home.state.messages.get('retained')).toHaveLength(1);
          }, { timeout: 3500 });
          await delivery;
        } finally {
          cancellation.abort();
          await delivery.catch(() => {});
        }
        const stored = d.home.state.sessions.get('retained')!;
        expect(tryDecryptSessionOwnerMetadataView({ credentials: d.credentials, accountEncryptionMode: 'e2ee', rawSession: stored }))
          .toMatchObject({ sessionWorkStateV1 });
        const ctx = resolveSessionEncryptionContextFromCredentials(d.credentials, stored)!;
        expect(openSessionStoredContent({ mode: 'e2ee', ctx, content: d.home.state.messages.get('retained')![0].content }))
          .toMatchObject({ role: 'agent', content: { type: 'event', data: { type: 'goal-changed' } } });
        expect(d.home.state.sessionKeyRefreshes.map(row => row.sessionId)).toEqual(['retained']);
        expect(d.home.state.unexpected).toEqual([]);
      } finally {
        await custody.close();
      }
    });
  });

  it('excludes an unreadable V1 recipient without borrowing the owner’s recovery history', async () => {
    await withTempDir('rotated-memory-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained', d.original);
      const session = (await fetchSessionsPage({ token, activeOnly: false, limit: 1 })).sessions[0]!;
      // Change only the access projection. The same envelope is recoverable for its owner.
      const { effectiveAccess } = createSessionRuntimeManagedSubtreeRecordFixture({ id: session.id });
      const input = { credentials: d.credentials, machineId, accountEncryptionMode: 'e2ee' as const };
      expect(await d.counted(() => readMemorySessionLocality({ ...input, session: { ...session, effectiveAccess } })))
        .toEqual({ result: false, historyReads: 0 });
      expect(await d.counted(() => readMemorySessionLocality({ ...input, session })))
        .toEqual({ result: true, historyReads: 1 });
    });
  });

  it('retains a historical owner on this Machine even when shared presentation cannot open', async () => {
    await withTempDir('rotated-memory-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained', d.original);
      await d.store('current', d.credentials);
      const current = d.home.state.sessions.get('current')!;
      const retained = d.home.state.sessions.get('retained')!;
      // Only the owner envelope needs history. Keep a current Session key but
      // ciphertext it cannot open, without another row lending its history.
      d.home.state.sessions.delete('current');
      d.home.state.sessions.set('retained', { ...retained, dataEncryptionKey: current.dataEncryptionKey });
      d.indexed('retained');
      const scope = await d.counted(() => d.worker.resolveDocumentSearchScope!({ type: 'global' }));
      expect.soft(scope).toMatchObject({ result: { state: 'ready' }, historyReads: 1 });
      const changed = await d.counted(() => d.worker.noteSessionChanged!({ sessionId: 'retained' }));
      expect.soft(changed.historyReads).toBe(1);
      expect.soft(d.searchable()).toEqual(['retained']);
      await d.worker.reconcileRetainedSessionAccess();
      expect(d.searchable()).toEqual(['retained']);
      expect(d.home.state.unexpected).toEqual([]);
    });
  });

  it('keeps an indexed Session during a temporary Home history outage', async () => {
    await withTempDir('rotated-memory-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained', d.original);
      d.indexed('retained');
      d.home.state.historyStatus = 503;
      const attempt = await d.counted(() => d.worker.reconcileRetainedSessionAccess());
      expect(attempt.historyReads).toBeGreaterThan(0);
      expect(d.searchable()).toEqual(['retained']);
      await d.worker.noteSessionChanged!({ sessionId: 'retained' });
      await d.worker.ensureUpToDate('retained');
      expect(d.searchable()).toEqual(['retained']);
      d.home.state.historyStatus = 200;
      await d.worker.reconcileRetainedSessionAccess();
      expect(d.searchable()).toEqual(['retained']);
    });
  });

  it('keeps a retained Session indexed through an inventory pass and admits its documents, one history read each', async () => {
    await withTempDir('rotated-memory-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      const unexpected = () => JSON.stringify(d.home.state.unexpected);

      // A current-custody page: the pass and the document sync read no history.
      await d.store('current', d.credentials);
      d.indexed('current');
      // An explicit global refresh is one inventory pass followed by one global document sync.
      const opens = vi.spyOn(ownerEnvelopes, 'openAdmittedSessionOwnerMetadataEnvelopeV1');
      try {
        expect(await d.counted(() => d.worker.ensureUpToDate())).toMatchObject({ historyReads: 0 });
        expect.soft(opens.mock.calls.length).toBe(2);
        opens.mockClear();
        expect(await d.counted(() => d.worker.resolveDocumentSearchScope!({ type: 'global' })), unexpected())
          .toMatchObject({ result: { state: 'ready' }, historyReads: 0 });
        expect.soft(opens.mock.calls.length).toBe(1);
        opens.mockClear();
        await d.worker.noteSessionChanged!({ sessionId: 'current' });
        expect.soft(opens.mock.calls.length).toBe(1);
      } finally { opens.mockRestore(); }

      // The same Machine's Session written before the replacements, already indexed here.
      await d.store('retained', d.original);
      d.indexed('retained');
      const refreshed = await d.counted(() => d.worker.ensureUpToDate());
      expect(d.searchable(), unexpected()).toEqual(['current', 'retained']);
      // One read for the inventory pass and one for the global document sync it is followed by.
      expect(refreshed.historyReads).toBe(2);

      // One global document sync over the mixed set admits both Sessions with a single history read.
      expect(await d.counted(() => d.worker.resolveDocumentSearchScope!({ type: 'global' })), unexpected())
        .toMatchObject({ result: { state: 'ready' }, historyReads: 1 });
      expect(d.searchable()).toEqual(['current', 'retained']);
      expect(d.home.state.unexpected).toEqual([]);
    });
  });

  it('remembers definite locality across inventory passes for unchanged old Sessions', async () => {
    await withTempDir('rotated-memory-repeat-', async dir => {
      const d = await pairedMemoryDaemon(dir);
      await d.store('retained-a', d.original);
      await d.store('retained-b', d.original);

      expect((await d.counted(() => d.inventory())).historyReads).toBeGreaterThan(0);
      expect((await d.counted(() => d.inventory())).historyReads).toBe(0);
      expect(d.home.state.unexpected).toEqual([]);
    });
  });
});
