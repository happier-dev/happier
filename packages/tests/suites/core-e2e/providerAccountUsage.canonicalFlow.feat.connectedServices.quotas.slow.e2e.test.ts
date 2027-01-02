import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ExecutionRunStartResponseSchema,
  buildProviderAccountUsageRecordId,
  readProviderAccountUsageRecordIdsFromMetadata,
} from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { fetchJson } from '../../src/testkit/http';
import { createTestAuth } from '../../src/testkit/auth';
import { type StartedServer, startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import {
  readFakeCodexAppServerRequestLog,
  writeFakeCodexAppServerScript,
} from '../../src/testkit/codexAppServerRemoteHarness';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });

const plainProviderUsageServerEnv: NodeJS.ProcessEnv = {
  HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
  HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: 'true',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
  HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
  HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: 'none',
};

type SafeParseResult<T> = { success: true; data: T } | { success: false };
type ParseSchema<T> = { safeParse: (input: unknown) => SafeParseResult<T> };

async function callPlainSessionRpc<TReq, TRes>(params: Readonly<{
  ui: SocketCollector;
  sessionId: string;
  method: string;
  req: TReq;
  schema: ParseSchema<TRes>;
  timeoutMs?: number;
}>): Promise<TRes> {
  const method = params.method.startsWith(`${params.sessionId}:`)
    ? params.method
    : `${params.sessionId}:${params.method}`;
  const ack = await params.ui.rpcCall<{ ok?: unknown; result?: unknown; error?: unknown; errorCode?: unknown }>(
    method,
    params.req as never,
    params.timeoutMs ?? 30_000,
  );
  if (!ack || ack.ok !== true) {
    throw new Error(`Plain RPC failed: ${params.method}; ack=${JSON.stringify(ack)}`);
  }
  const result = ack.result;
  if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
    throw new Error(`Plain RPC returned application error: ${params.method}; result=${JSON.stringify(result)}`);
  }
  const parsed = params.schema.safeParse(result);
  if (!parsed.success) {
    throw new Error(`Plain RPC returned invalid response: ${params.method}; result=${JSON.stringify(result)}`);
  }
  return parsed.data;
}

async function writeNativeUsageReceiptPreload(testDir: string, receiptLogPath: string): Promise<string> {
  const preloadPath = join(testDir, 'capture-native-usage-receipt.mjs');
  // Observe the completed loopback receipt in the real client without intercepting the request.
  await writeFile(preloadPath, `
    import { subscribe } from 'node:diagnostics_channel';
    import { appendFileSync } from 'node:fs';

    const pending = new WeakMap();
    subscribe('undici:request:headers', ({ request, response }) => {
      if (request.method === 'POST' && request.path === '/provider-account-usage-snapshot') {
        pending.set(request, { status: response.statusCode, chunks: [] });
      }
    });
    subscribe('undici:request:bodyChunkReceived', ({ request, chunk }) => {
      pending.get(request)?.chunks.push(Buffer.from(chunk));
    });
    subscribe('undici:request:trailers', ({ request }) => {
      const receipt = pending.get(request);
      if (!receipt) return;
      pending.delete(request);
      const { ok, result, errorCode } = JSON.parse(Buffer.concat(receipt.chunks).toString('utf8'));
      appendFileSync(${JSON.stringify(receiptLogPath)}, JSON.stringify({
        origin: request.origin, status: receipt.status, ok, errorCode,
        observation: result?.status, recordId: result?.recordId, persisted: result?.persisted,
        persistenceStatus: result?.persistence?.status, persistenceReason: result?.persistence?.reason,
      }) + '\\n');
    });
  `, 'utf8');
  return pathToFileURL(preloadPath).href;
}

describe('core e2e: provider account usage canonical flow', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    daemon = null;
    server = null;
  });

  it('records daemon-spawn native Codex app-server usage without a connected-service binding', async () => {
    const testDir = run.testDir(`provider-account-usage-codex-daemon-${randomUUID()}`);
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: plainProviderUsageServerEnv,
    });
    const serverBaseUrl = server.baseUrl;
    const auth = await createTestAuth(serverBaseUrl);
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    const codexHome = resolve(join(testDir, 'codex-home'));
    await mkdir(daemonHomeDir, { recursive: true });
    await initGitRepo({ repoDir: workspaceDir });
    const sourcePath = join(workspaceDir, 'README.md');
    await writeFile(sourcePath, '# Provider usage fixture\n', 'utf8');
    execGit(workspaceDir, ['add', 'README.md']);
    execGit(workspaceDir, ['commit', '-m', 'Initial review baseline']);
    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspaceDir, encoding: 'utf8' }).trim();
    await writeFile(sourcePath, '# Provider usage fixture\n\nReview this change.\n', 'utf8');
    execGit(workspaceDir, ['commit', '-am', 'Add a change for Review']);
    await mkdir(codexHome, { recursive: true });

    const subjectId = `acct_daemon_${randomUUID()}`;
    await writeFile(join(codexHome, 'auth.json'), `${JSON.stringify({ account_id: subjectId })}\n`, 'utf8');
    await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: serverBaseUrl,
      auth,
      mode: 'tokenOnly',
    });

    const requestLogPath = resolve(join(testDir, 'fake-codex-app-server.requests.jsonl'));
    const fakeAppServer = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath });
    const receiptLogPath = join(testDir, 'native-usage-receipts.jsonl');
    await writeFile(receiptLogPath, '');
    const receiptPreload = await writeNativeUsageReceiptPreload(testDir, receiptLogPath);
    const rateLimitSnapshot = {
      rateLimits: {
        planType: 'team',
        account: { email: 'daemon-codex@example.test' },
        primary: { usedPercent: 66, resetsAt: 1_768_010_000 },
      },
    };
    const codexEnv = {
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: serverBaseUrl,
      HAPPIER_WEBAPP_URL: serverBaseUrl,
      HAPPIER_CODEX_PATH: fakeAppServer,
      HAPPIER_CODEX_APP_SERVER_BIN: fakeAppServer,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import', receiptPreload].filter(Boolean).join(' '),
      HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '2000',
      HAPPIER_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      CODEX_HOME: codexHome,
      HAPPIER_E2E_FAKE_CODEX_APP_SERVER_RATE_LIMITS_JSON: JSON.stringify(rateLimitSnapshot),
    };

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      snapshotDir: resolve(join(testDir, 'cli-dist')),
      env: {
        ...process.env,
        ...codexEnv,
      },
    });

    const controlToken = (daemon.state as { controlToken?: string }).controlToken;
    const spawnRes = await daemonControlPostJson<{ success?: boolean; sessionId?: string }>({
      port: daemon.state.httpPort,
      path: '/spawn-session',
      controlToken,
      body: {
        directory: workspaceDir,
        agent: 'codex',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        codexBackendMode: 'appServer',
        terminal: { mode: 'plain' },
        environmentVariables: codexEnv,
      },
      timeoutMs: 60_000,
    });

    expect(spawnRes.status).toBe(200);
    expect(spawnRes.data?.success).toBe(true);
    const sessionId = spawnRes.data?.sessionId;
    expect(typeof sessionId).toBe('string');
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('Missing sessionId from daemon spawn-session');
    }

    const ui = createUserScopedSocketCollector(serverBaseUrl, auth.token);
    ui.connect();
    try {
      await waitFor(() => ui.isConnected(), {
        timeoutMs: 20_000,
        context: 'Codex provider account usage daemon-spawn UI socket connects',
      });

      const started = await callPlainSessionRpc({
        ui,
        sessionId,
        method: SESSION_RPC_METHODS.EXECUTION_RUN_START,
        req: {
          intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'Trigger Codex app-server account usage recording.',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
          intentInput: {
            engineId: 'codex',
            reviewers: [{ kind: 'engine', engineId: 'codex' }],
            instructions: 'Trigger Codex app-server account usage recording.',
            changeType: 'committed',
            base: { kind: 'commit', baseCommit },
          },
        },
        schema: ExecutionRunStartResponseSchema,
        timeoutMs: 40_000,
      });
      expect(started.runId).toEqual(expect.any(String));

      await waitFor(async () => {
        const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
        return requests.some((entry) => entry.method === 'account/rateLimits/read');
      }, {
        timeoutMs: 45_000,
        intervalMs: 250,
        context: 'Codex daemon-spawn app-server reads account usage',
      });

      const recordId = buildProviderAccountUsageRecordId({
        providerId: 'openai-codex',
        accountSubjectId: subjectId,
        subjectKind: 'account',
        quotaScope: 'account',
      });
      const daemonOrigin = `http://127.0.0.1:${daemon.state.httpPort}`;
      let receipt: unknown;
      await waitFor(async () => {
        const lines = (await readFile(receiptLogPath, 'utf8')).trim().split('\n').filter(Boolean);
        receipt = lines.map((line) => JSON.parse(line)).find((entry) => entry.origin === daemonOrigin);
        return receipt !== undefined;
      }, {
        timeoutMs: 60_000,
        intervalMs: 250,
        context: 'native Codex app-server receives the daemon usage receipt',
      });
      expect(receipt).toMatchObject({
        origin: daemonOrigin,
        status: 200,
        ok: true,
        observation: 'snapshot_advanced',
        recordId,
        persisted: false,
        persistenceStatus: 'not_persisted',
        persistenceReason: 'no_current_qualified_source',
      });

      const projection = await fetchJson<{ error?: string }>(
        `${serverBaseUrl}/v4/connect/qualified/provider-account-usage/record?recordId=${encodeURIComponent(recordId)}`,
        { headers: { Authorization: `Bearer ${auth.token}` }, timeoutMs: 10_000 },
      );
      expect(projection.status).toBe(404);
      expect(projection.data).toEqual({ error: 'provider_account_usage_not_found' });
      const { metadata } = await readDecryptedSessionMetadataV2({
        baseUrl: serverBaseUrl,
        token: auth.token,
        sessionId,
        accountEncryptionMode: 'plain',
      });
      expect(readProviderAccountUsageRecordIdsFromMetadata(metadata)).toEqual([]);
    } finally {
      ui.close();
    }
  });
});
