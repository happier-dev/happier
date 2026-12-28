import { afterEach, describe, expect, it } from 'vitest';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';

const run = createRunDirs({ runLabel: 'core' });

type UnknownRecord = Record<string, unknown>;

type SpawnResponse = {
  success: boolean;
  sessionId?: string;
  error?: string;
  errorCode?: string;
};

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

async function spawnClaudeSession(params: Readonly<{
  daemon: StartedDaemon;
  workspaceDir: string;
  environmentVariables: NodeJS.ProcessEnv;
  accountSettingsVersionHint?: number;
}>): Promise<SpawnResponse> {
  const body: UnknownRecord = {
    directory: params.workspaceDir,
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    terminal: { mode: 'plain' },
    environmentVariables: params.environmentVariables,
  };
  if (typeof params.accountSettingsVersionHint === 'number') {
    body.accountSettingsVersionHint = params.accountSettingsVersionHint;
  }

  const spawnRes = await daemonControlPostJson<SpawnResponse>({
    port: params.daemon.state.httpPort,
    path: '/spawn-session',
    controlToken: params.daemon.state.controlToken,
    body,
    timeoutMs: 90_000,
  });

  expect(spawnRes.status).toBe(200);
  return spawnRes.data;
}

async function findDaemonAccountSettingsCachePath(daemonHomeDir: string): Promise<string> {
  const matches: string[] = [];
  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
        continue;
      }
      if (entry.isFile() && entry.name === 'account.settings.cache.json') {
        matches.push(fullPath);
      }
    }
  }

  await visit(join(daemonHomeDir, 'servers'));
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one daemon account settings cache file under ${daemonHomeDir}; found ${matches.length}`);
  }
  return matches[0]!;
}

async function readDaemonCachedAccountSettings(daemonHomeDir: string): Promise<UnknownRecord> {
  const cachePath = await findDaemonAccountSettingsCachePath(daemonHomeDir);
  const raw = await readFile(cachePath, 'utf8');
  const parsed = asRecord(JSON.parse(raw) as unknown);
  if (!parsed) throw new Error(`Expected daemon account settings cache object at ${cachePath}`);
  return parsed;
}

describe('core e2e: daemon spawn account settings version hints', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  it('continues daemon spawn when the requested account settings version is unavailable', async () => {
    const testDir = run.testDir(`daemon-spawn-account-settings-version-hint-${randomUUID()}`);
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'legacy',
    });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
    const daemonEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
      HAPPIER_E2E_DAEMON_CLI_SNAPSHOT_MODE: 'testdir',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    };

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: daemonEnv,
    });

    const spawnRes = await spawnClaudeSession({
      daemon,
      workspaceDir,
      environmentVariables: daemonEnv,
      accountSettingsVersionHint: 1_000_000,
    });

    expect(spawnRes.success).toBe(true);
    expect(typeof spawnRes.sessionId).toBe('string');
  }, 240_000);

  it('refreshes the daemon account settings cache before spawning with a settings version hint', async () => {
    const testDir = run.testDir(`daemon-spawn-account-settings-prompt-personalization-${randomUUID()}`);
    server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'legacy',
    });

    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));
    const daemonEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_CLAUDE_PATH: fakeClaudePath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
      HAPPIER_E2E_DAEMON_CLI_SNAPSHOT_MODE: 'testdir',
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    };

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: daemonEnv,
    });

    const account = { baseUrl: server.baseUrl, token: auth.token };
    const material = resolveCliAccountScopedCryptoMaterial({
      token: auth.token,
      encryption: { type: 'legacy', secret: auth.accountSigningSeed },
    });
    const settingsVersion = await upsertEncryptedAccountSettingsV2({
      ...account,
      material,
      writePolicy: await readEncryptedAccountWritePolicy(account),
      settings: {
        schemaVersion: 2,
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'disabled',
          responseOptions: 'disabled',
        },
      },
    });

    const spawnRes = await spawnClaudeSession({
      daemon,
      workspaceDir,
      accountSettingsVersionHint: settingsVersion,
      environmentVariables: daemonEnv,
    });

    expect(spawnRes.success).toBe(true);
    expect(typeof spawnRes.sessionId).toBe('string');

    const cache = await readDaemonCachedAccountSettings(daemonHomeDir);
    expect(cache.settingsVersion).toBe(settingsVersion);
    const settingsContent = asRecord(cache.settingsContent);
    if (!settingsContent) throw new Error('Expected cached settingsContent object');
    if (settingsContent.t !== 'encrypted' || typeof settingsContent.c !== 'string') {
      throw new Error('Expected encrypted cached Account settings');
    }
    const cachedSettings = asRecord(openAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material,
      ciphertext: settingsContent.c,
    })?.value);
    if (!cachedSettings) throw new Error('Expected decryptable cached Account settings');
    expect(cachedSettings.codingPromptBehaviorV1).toEqual({
      v: 1,
      sessionTitleUpdates: 'disabled',
      responseOptions: 'disabled',
    });
  }, 240_000);
});
