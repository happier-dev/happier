import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  isMemorySessionSearchHitV1,
  MemorySearchResultV1Schema,
  MemorySettingsV1Schema,
  MemoryWindowV1Schema,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { buildTestAccountCliAuthCredentials, readTestHomeServerIdentityId, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { createTestAccountMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import {
  callEncryptedMachineRpc,
  MemoryEnsureUpToDateAckSchema,
  postEncryptedSessionMessage,
} from '../../src/testkit/memoryRpc';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: memory hints search + window roundtrip', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    daemon = null;
    server = null;
  });

  it('generates a summary shard and can search + fetch a decrypted window', async () => {
    const testDir = run.testDir('memory-hints-roundtrip');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      },
    });
    const homeId = await readTestHomeServerIdentityId(server.baseUrl);
    const { auth, terminal } = await createPqEnrolledTestAccount(server.baseUrl, homeId);
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth: terminal, mode: 'dataKey' }));
    if (!credentials) throw new Error('Memory fixture requires enrolled Account credentials');

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    await mkdir(daemonHomeDir, { recursive: true });

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir, serverUrl: server.baseUrl, auth: terminal, mode: 'dataKey',
    });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      requireMachineControlReady: true,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: server.baseUrl,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'memory-hints-json',
      },
    });

    const seedSession = await prepareRetainedEncryptedSession(server.baseUrl, credentials);
    const { sessionId, dataKey } = await seedSession({
      path: daemonHomeDir, host: 'e2e', machineId: seeded.machineId,
    });

    const sentinel = `OPENCLAW_MEMORY_SENTINEL_${randomUUID()}`;

    const postMessage = (payload: unknown) => postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      secret: dataKey,
      encryptionVariant: 'dataKey',
      payload,
    });
    await postMessage({ role: 'user', content: { type: 'text', text: `We talked about ${sentinel} and Openclaw.` } });
    await postMessage({ role: 'agent', content: { type: 'text', text: `Yep, ${sentinel} is important for memory search.` } });
    await postMessage({ role: 'user', content: { type: 'text', text: `Please remember ${sentinel}.` } });
    await postMessage({ role: 'agent', content: { type: 'text', text: `Noted: ${sentinel} should be searchable later.` } });
    await postMessage({ role: 'user', content: { type: 'text', text: `Ok great. ${sentinel}.` } });

    const rpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: server.baseUrl });

    const settings = await callEncryptedMachineRpc({
      rpc,
      machineId: seeded.machineId,
      method: RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET,
      req: {
        v: 1,
        enabled: true,
        indexMode: 'hints',
        backfillPolicy: 'all_history',
        hints: { updateMode: 'continuous', idleDelayMs: 0, windowSizeMessages: 5 },
      },
      schema: MemorySettingsV1Schema,
      timeoutMs: 60_000,
    });
    expect(settings.enabled).toBe(true);

    await callEncryptedMachineRpc({
      rpc,
      machineId: seeded.machineId,
      method: RPC_METHODS.DAEMON_MEMORY_ENSURE_UP_TO_DATE,
      req: { sessionId },
      schema: MemoryEnsureUpToDateAckSchema,
      timeoutMs: 90_000,
    });

    const searchRes = await callEncryptedMachineRpc({
      rpc,
      machineId: seeded.machineId,
      method: RPC_METHODS.DAEMON_MEMORY_SEARCH,
      req: { v: 1, query: sentinel, scope: { type: 'global' }, mode: 'auto', maxResults: 5 },
      schema: MemorySearchResultV1Schema,
      timeoutMs: 90_000,
    });

    expect(searchRes.ok).toBe(true);
    if (!searchRes.ok) return;
    const hit = searchRes.hits[0];
    if (!hit || !isMemorySessionSearchHitV1(hit)) throw new Error('expected a Session memory hit');
    expect(hit.sessionId).toBe(sessionId);

    const windowRes = await callEncryptedMachineRpc({
      rpc,
      machineId: seeded.machineId,
      method: RPC_METHODS.DAEMON_MEMORY_GET_WINDOW,
      req: { v: 1, sessionId, seqFrom: hit.seqFrom, seqTo: hit.seqTo },
      schema: MemoryWindowV1Schema,
      timeoutMs: 90_000,
    });

    const combined = windowRes.snippets.map((s) => s.text).join('\n');
    expect(combined).toContain(sentinel);
  }, 240_000);
});
