import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';

describe('memoryWorker pushed eligibility economy', () => {
  const envSnapshot = snapshotEnvValues(['HAPPIER_HOME_DIR', 'HAPPIER_LOG_LEVEL', 'HAPPIER_SERVER_URL']);
  let homeDir: string | null = null;
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    vi.resetModules();
    vi.restoreAllMocks();
    restoreEnvValues(envSnapshot);
    await closeServer?.();
    closeServer = null;
    if (homeDir) {
      await removeTempDir(homeDir);
      homeDir = null;
    }
  });

  it('opens Session metadata only when a transcript row or retained index needs it', async () => {
    homeDir = await createTempDir('memory-pushed-economy-');
    const sessionId = 'cmv3zero00000000000000001';
    let sessionSeq = 0;
    let hasUserMessage = false;
    let probes = 0;
    let fetchByIdCount = 0;
    const sessionRow = () => ({
      id: sessionId,
      machineId: 'machine_1',
      seq: sessionSeq,
      createdAt: 2000,
      updatedAt: 3000,
      active: true,
      activeAt: 3000,
      archivedAt: null,
      encryptionMode: 'plain' as const,
      metadata: JSON.stringify({ machineId: 'machine_1', path: '/repo' }),
      metadataVersion: 1,
      agentState: null,
      agentStateVersion: 0,
      dataEncryptionKey: null,
      share: null,
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const reply = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/v1/account/encryption/currentness') {
        return reply(200, { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      }
      if (url.pathname === `/v2/sessions/${sessionId}`) {
        fetchByIdCount++;
        return reply(200, { session: sessionRow() });
      }
      if (url.pathname === '/v2/sessions' || url.pathname === '/v2/sessions/archived') {
        return reply(200, { sessions: [], nextCursor: null, hasNext: false });
      }
      if (url.pathname === `/v1/sessions/${sessionId}/messages`) {
        probes++;
        return reply(200, {
          messages: hasUserMessage ? [{
            id: 'm1', seq: sessionSeq, createdAt: 3000, updatedAt: 3000, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hi' } } },
          }] : [],
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: null,
        });
      }
      return reply(404, { error: 'not_found' });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.resetModules();
    applyEnvValues({ HAPPIER_HOME_DIR: homeDir, HAPPIER_LOG_LEVEL: 'silent', HAPPIER_SERVER_URL: base });

    const account = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    account.resetActiveAccountSettingsSnapshotForTests();
    account.setActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey: 'memory-zero-seq',
      settingsVersion: 1,
      loadedAtMs: 1,
      settings: accountSettingsParse({}),
      settingsSecretsReadKeys: [],
    });
    const { writeMemorySettingsToDisk } = await import('@/settings/memorySettings');
    await writeMemorySettingsToDisk({ v: 1, enabled: true, enabledAtMs: 1000, indexMode: 'hints', backfillPolicy: 'new_only' });

    const { startMemoryWorker } = await import('./testkit/startMemoryWorker');
    const credentials = { token: 'memory-zero-seq-token', encryption: null };
    const worker = await startMemoryWorker({
      credentials,
      machineId: 'machine_1',
    });
    try {
      // Creation and metadata changes can carry zero even without a locality proof.
      for (let i = 0; i < 4; i++) {
        await worker.noteSessionChanged!({
          sessionId,
          pushed: { transcriptSeq: 0 },
        });
      }
      expect(fetchByIdCount).toBe(0);

      expect(probes).toBe(0);
      // A positive seq can denote an event and older Homes may omit the seq.
      sessionSeq = 1;
      await worker.noteSessionChanged!({ sessionId, pushed: { transcriptSeq: 1 } });
      await worker.noteSessionChanged!({ sessionId });
      expect(probes).toBeGreaterThan(0);
      expect(fetchByIdCount).toBe(0);

      sessionSeq = 2;
      hasUserMessage = true;
      await worker.noteSessionChanged!({
        sessionId,
        pushed: { transcriptSeq: 2, localityUnchanged: true },
      });
      expect(fetchByIdCount).toBe(1);
    } finally {
      await worker.stop();
      account.resetActiveAccountSettingsSnapshotForTests();
    }
  });
});
