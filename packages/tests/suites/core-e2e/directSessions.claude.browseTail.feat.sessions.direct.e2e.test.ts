import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import { readExternalSessionFollowPolicyV1, readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  ExternalSessionOperationProgressV1Schema,
  ExternalSessionTakeoverStartInputV1Schema,
  readExternalHistoryImportV1FromMetadata,
} from '@happier-dev/protocol/sessions';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';
import { fetchJson } from '../../src/testkit/http';
import { fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { fetchSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const daemonStartupTimeoutMs = 90_000;

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('core e2e: direct Claude sessions browse/link/tail', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  it('lists provider-backed Claude sessions, links one idempotently, and tails appended log lines', async () => {
    const testDir = run.testDir('direct-sessions-claude-browse-tail');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', 'proj-direct-core', 'sess-direct-core.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', 'proj-direct-core'), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'core-u1', cwd: '/tmp/direct-core-project', message: { content: 'first direct core message' } }),
        jsonlLine({ type: 'assistant', uuid: 'core-a1', cwd: '/tmp/direct-core-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'first direct core reply' }] } }),
        jsonlLine({ type: 'user', uuid: 'core-u2', cwd: '/tmp/direct-core-project', message: { content: 'latest direct core message' } }),
        jsonlLine({ type: 'assistant', uuid: 'core-a2', cwd: '/tmp/direct-core-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'latest direct core reply' }] } }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      },
    });
    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'tokenOnly',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: {
        ...process.env,
        CI: '1',
        // This path is already covered by cliDist coverage; using the source entrypoint
        // keeps the direct-session flow stable under lane load.
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ token: seeded.token, serverUrl: server.baseUrl });

    let candidatesResult: any = null;
    await waitFor(
      async () => {
        const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST}`, {
          machineId: seeded.machineId,
          providerId: 'claude',
          source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
          limit: 20,
        });
        if (!res.ok) return false;
        candidatesResult = res.result;
        if ((candidatesResult as { ok?: unknown })?.ok === false) {
          throw new Error(`direct candidates rpc returned ${JSON.stringify(candidatesResult)}`);
        }
        return Array.isArray((candidatesResult as any)?.candidates) && (candidatesResult as any).candidates.length > 0;
      },
      { timeoutMs: 30_000, context: 'direct Claude candidates available' },
    );

    expect(candidatesResult).toEqual(expect.objectContaining({
      ok: true,
      candidates: expect.arrayContaining([
        expect.objectContaining({
          remoteSessionId: 'sess-direct-core',
        }),
      ]),
    }));

    const status = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET}`, {
      machineId: seeded.machineId,
      sessionId: 'sess_placeholder',
      providerId: 'claude',
      remoteSessionId: 'sess-direct-core',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
    });
    const statusResult = unwrapDataKeyRpcResult(status, 'direct Claude session status');
    expect(statusResult).toEqual(expect.objectContaining({
      ok: true,
      machineOnline: true,
      runnerActive: false,
      canTakeOverDirect: false,
      canTakeOverPersist: false,
    }));

    const firstLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-core',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
    });
    const firstLinkResult = unwrapDataKeyRpcResult(firstLink, 'direct Claude first link');
    expect(firstLinkResult).toEqual(expect.objectContaining({
      ok: true,
      created: true,
    }));

    const secondLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-core',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
    });
    const secondLinkResult = unwrapDataKeyRpcResult(secondLink, 'direct Claude second link');
    expect((secondLinkResult as any)?.sessionId).toBe((firstLinkResult as any)?.sessionId);
    expect(secondLinkResult).toEqual(expect.objectContaining({
      ok: true,
      created: false,
    }));

    const page = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-core',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
      direction: 'older',
      maxItems: 2,
    });
    const pageResult = unwrapDataKeyRpcResult(page, 'direct Claude transcript page');
    expect(pageResult).toEqual(expect.objectContaining({
      ok: true,
      hasMore: true,
      nextCursor: expect.any(String),
      tailCursor: expect.any(String),
      items: expect.arrayContaining([
        expect.objectContaining({
          raw: expect.objectContaining({
            role: 'user',
          }),
        }),
      ]),
    }));
    expect(((pageResult as any).items as any[]).some((item) => item?.raw?.content?.text === 'latest direct core message')).toBe(true);

    if (!isRecord(pageResult) || typeof pageResult.tailCursor !== 'string') throw new Error('Missing Claude transcript tail cursor');
    const tailCursor = pageResult.tailCursor;
    const tailStart = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-core',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
      cursor: tailCursor,
    });
    const tailStartResult = unwrapDataKeyRpcResult(tailStart, 'direct Claude transcript tail start');
    expect(tailStartResult).toEqual(expect.objectContaining({
      ok: true,
      items: [],
      nextCursor: tailCursor,
      truncated: false,
    }));

    await appendFile(
      claudeSessionFile,
      jsonlLine({ type: 'user', uuid: 'core-u3', cwd: '/tmp/direct-core-project', message: { content: 'appended direct core message' } }),
      'utf8',
    );

    let tailResult: any = null;
    await waitFor(
      async () => {
        const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`, {
          machineId: seeded.machineId,
          providerId: 'claude',
          remoteSessionId: 'sess-direct-core',
          source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
          cursor: tailCursor,
        });
        if (!res.ok) return false;
        tailResult = unwrapDataKeyRpcResult(res, 'direct Claude transcript tail read_after');
        return Array.isArray((tailResult as any)?.items) && (tailResult as any).items.some((item: any) => item?.raw?.content?.text === 'appended direct core message');
      },
      { timeoutMs: 20_000, context: 'direct Claude tail catches appended line' },
    );

    expect(tailResult).toEqual(expect.objectContaining({
      ok: true,
      items: expect.arrayContaining([
        expect.objectContaining({
          raw: expect.objectContaining({
            role: 'user',
            content: expect.objectContaining({
              text: 'appended direct core message',
            }),
          }),
        }),
      ]),
    }));
  }, 240_000);

  it('keeps detached background-follow metadata fresh without importing direct transcript rows', async () => {
    const testDir = run.testDir('direct-sessions-claude-background-follow');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', 'proj-direct-background', 'sess-direct-background.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', 'proj-direct-background'), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'bg-u1', cwd: '/tmp/direct-background-project', message: { content: 'background follow seed prompt' } }),
        jsonlLine({ type: 'assistant', uuid: 'bg-a1', cwd: '/tmp/direct-background-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'background follow seed reply' }] } }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
      },
    });
    const auth = await createTestAuth(server.baseUrl);

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'dataKey',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: server.baseUrl });

    const link = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-background',
      titleHint: 'Detached background follow fixture',
      directoryHint: '/tmp/direct-background-project',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-background' },
    });
    const linkResult = unwrapDataKeyRpcResult(link, 'direct Claude detached background-follow link');
    expect(linkResult).toEqual(expect.objectContaining({
      ok: true,
      created: true,
    }));
    const sessionId = (linkResult as { sessionId: string }).sessionId;

    const follow = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET}`, {
      machineId: seeded.machineId,
      sessionId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-background',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-background' },
      enabled: true,
    });
    const followResult = unwrapDataKeyRpcResult(follow, 'direct Claude detached background-follow policy set');
    expect(followResult).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
    }));

    await waitFor(
      async () => {
        const metadata = await fetchSessionMetadataV2({
          baseUrl: server!.baseUrl,
          token: auth.token,
          sessionId,
          machineKeys: [auth.accountMachineKey],
        });
        const link = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
        return readExternalSessionFollowPolicyV1(link?.followPolicyV1, 'stored')?.policy === 'background_follow';
      },
      { timeoutMs: 30_000, context: 'background-follow policy persisted on linked direct session' },
    );

    await appendFile(
      claudeSessionFile,
      jsonlLine({
        type: 'assistant',
        uuid: 'bg-a2',
        cwd: '/tmp/direct-background-project',
        message: { model: 'claude-test', content: [{ type: 'text', text: 'detached background follow delta' }] },
      }),
      'utf8',
    );

    await waitFor(
      async () => {
        const metadata = await fetchSessionMetadataV2({
          baseUrl: server!.baseUrl,
          token: auth.token,
          sessionId,
          machineKeys: [auth.accountMachineKey],
        });
        const directSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
        const attention = isRecord(metadata.externalSessionAttentionV1) ? metadata.externalSessionAttentionV1 : null;
        return Boolean(
          directSession
            && typeof directSession.lastKnownActivityAtMs === 'number'
            && attention
            && typeof attention.observedProgressToken === 'string'
            && attention.observedProgressToken.length > 0
            && typeof attention.observedAtMs === 'number'
            && attention.viewedProgressToken === undefined,
        );
      },
      { timeoutMs: 30_000, context: 'detached background-follow metadata advances after external transcript activity' },
    );

    const metadataAfter = await fetchSessionMetadataV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      machineKeys: [auth.accountMachineKey],
    });
    expect(readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadataAfter)).toEqual(expect.objectContaining({
      v: 1,
      agentId: 'claude',
      remoteSessionId: 'sess-direct-background',
      followPolicyV1: expect.objectContaining({
        v: 1,
        policy: 'background_follow',
      }),
      lastKnownActivityAtMs: expect.any(Number),
    }));
    expect(metadataAfter.externalSessionAttentionV1).toEqual(expect.objectContaining({
      v: 1,
      observedProgressToken: expect.any(String),
      observedAtMs: expect.any(Number),
    }));

    const storedMessages = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
    expect(storedMessages).toEqual([]);
  }, 240_000);

  it('keeps detached background-follow metadata fresh after an attached lease expires without an explicit detach', async () => {
    const testDir = run.testDir('direct-sessions-claude-background-follow-after-expiry');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', 'proj-direct-background-expiry', 'sess-direct-background-expiry.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', 'proj-direct-background-expiry'), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'bgx-u1', cwd: '/tmp/direct-background-expiry-project', message: { content: 'background expiry seed prompt' } }),
        jsonlLine({ type: 'assistant', uuid: 'bgx-a1', cwd: '/tmp/direct-background-expiry-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'background expiry seed reply' }] } }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
      },
    });
    const auth = await createTestAuth(server.baseUrl);

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'dataKey',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
        HAPPIER_DIRECT_SESSIONS_ATTACH_LEASE_TTL_MS: '1000',
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: server.baseUrl });

    const link = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-background-expiry',
      titleHint: 'Attached expiry background follow fixture',
      directoryHint: '/tmp/direct-background-expiry-project',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-background-expiry' },
    });
    const linkResult = unwrapDataKeyRpcResult(link, 'direct Claude attached-expiry background-follow link');
    expect(linkResult).toEqual(expect.objectContaining({
      ok: true,
      created: true,
    }));
    const sessionId = (linkResult as { sessionId: string }).sessionId;

    const attach = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH}`, {
      machineId: seeded.machineId,
      sessionId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-background-expiry',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-background-expiry' },
      ttlMs: 1_000,
    });
    const attachResult = unwrapDataKeyRpcResult(attach, 'direct Claude attach before background-follow expiry');
    expect(attachResult).toEqual(expect.objectContaining({
      ok: true,
      renewed: false,
    }));

    const follow = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET}`, {
      machineId: seeded.machineId,
      sessionId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-background-expiry',
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-background-expiry' },
      enabled: true,
    });
    const followResult = unwrapDataKeyRpcResult(follow, 'direct Claude attached-expiry background-follow policy set');
    expect(followResult).toEqual(expect.objectContaining({
      ok: true,
      enabled: true,
    }));

    await waitFor(
      async () => {
        const metadata = await fetchSessionMetadataV2({
          baseUrl: server!.baseUrl,
          token: auth.token,
          sessionId,
          machineKeys: [auth.accountMachineKey],
        });
        const link = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
        return readExternalSessionFollowPolicyV1(link?.followPolicyV1, 'stored')?.policy === 'background_follow';
      },
      { timeoutMs: 30_000, context: 'attached-expiry background-follow policy persisted on linked direct session' },
    );

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 3_000));

    await appendFile(
      claudeSessionFile,
      jsonlLine({
        type: 'assistant',
        uuid: 'bgx-a2',
        cwd: '/tmp/direct-background-expiry-project',
        message: { model: 'claude-test', content: [{ type: 'text', text: 'attached expiry detached delta' }] },
      }),
      'utf8',
    );

    await waitFor(
      async () => {
        const metadata = await fetchSessionMetadataV2({
          baseUrl: server!.baseUrl,
          token: auth.token,
          sessionId,
          machineKeys: [auth.accountMachineKey],
        });
        const directSession = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
        const attention = isRecord(metadata.externalSessionAttentionV1) ? metadata.externalSessionAttentionV1 : null;
        return Boolean(
          directSession
            && typeof directSession.lastKnownActivityAtMs === 'number'
            && attention
            && typeof attention.observedProgressToken === 'string'
            && attention.observedProgressToken.length > 0
            && typeof attention.observedAtMs === 'number'
            && attention.viewedProgressToken === undefined,
        );
      },
      { timeoutMs: 30_000, context: 'attached-expiry background-follow metadata advances after external transcript activity' },
    );
  }, 240_000);

  it('converts a linked direct Claude session to persisted mode and resumes it through the persisted runner', async () => {
    const testDir = run.testDir('direct-sessions-claude-takeover-persist');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const workspaceDir = resolve(join(testDir, 'direct-persist-project'));
    await mkdir(workspaceDir, { recursive: true });
    const claudeProjectId = resolveClaudeProjectId(workspaceDir);
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', claudeProjectId, 'sess-direct-persist.jsonl'));
    const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', claudeProjectId), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'queue-operation', operation: 'enqueue', sessionId: 'sess-direct-persist' }),
        jsonlLine({ type: 'queue-operation', operation: 'dequeue', sessionId: 'sess-direct-persist' }),
        jsonlLine({ type: 'user', uuid: 'persist-u1', cwd: workspaceDir, message: { content: 'direct import hello' } }),
        jsonlLine({
          type: 'assistant',
          uuid: 'persist-a1',
          cwd: workspaceDir,
          message: {
            model: 'claude-test',
            content: [{ type: 'text', text: 'direct import reply' }],
          },
        }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      },
    });
    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });

    const seeded = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'tokenOnly',
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir,
        HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    const machineRpc = createTestAccountMachineRpcClient({ token: seeded.token, serverUrl: server.baseUrl });

    let candidatesResult: any = null;
    await waitFor(
      async () => {
        const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST}`, {
          machineId: seeded.machineId,
          providerId: 'claude',
          source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: claudeProjectId },
          limit: 20,
        });
        if (!res.ok) return false;
        candidatesResult = res.result;
        return Array.isArray((candidatesResult as any)?.candidates)
          && (candidatesResult as any).candidates.some((candidate: any) => candidate?.remoteSessionId === 'sess-direct-persist');
      },
      { timeoutMs: 30_000, context: 'direct Claude persist candidate available' },
    );

    const link = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`, {
      machineId: seeded.machineId,
      providerId: 'claude',
      remoteSessionId: 'sess-direct-persist',
      titleHint: 'Direct persist fixture',
      directoryHint: workspaceDir,
      source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: claudeProjectId },
    });
    const linkResult = unwrapDataKeyRpcResult(link, 'direct Claude persisted link');
    expect(linkResult).toEqual(expect.objectContaining({
      ok: true,
      created: true,
    }));
    const sessionId = (linkResult as { sessionId: string }).sessionId;

    const readMetadata = () => fetchSessionMetadataV2({
      baseUrl: server!.baseUrl,
      token: auth.token,
      sessionId,
      accountEncryptionMode: 'plain',
    });
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(await readMetadata());
    if (!linked?.qualifiedIdentity) throw new Error('Expected the linked Claude source identity');
    const takeoverInput = ExternalSessionTakeoverStartInputV1Schema.parse({
      request: {
        v: 1,
        idempotencyKey: randomUUID(),
        sessionId,
        source: {
          machineId: seeded.machineId,
          remoteSessionId: 'sess-direct-persist',
          qualifiedIdentity: linked.qualifiedIdentity,
          linkGeneration: String(linked.linkedAtMs),
        },
        plan: 'takeover',
        targetDirectory: workspaceDir,
        targetRuntimeMode: 'terminal',
        targetStorageMode: 'persisted',
      },
    });
    const takeoverPersist = await machineRpc.call(
      `${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START}`,
      takeoverInput,
      60_000,
    );
    const started = unwrapDataKeyRpcResult(takeoverPersist, 'direct Claude takeover persist');
    expect(started).toMatchObject({ ok: true });
    const startProgress = ExternalSessionOperationProgressV1Schema.parse(isRecord(started) ? started.progress : undefined);
    expect(['running', 'completed']).toContain(startProgress.status);

    await waitFor(
      async () => {
        const metadata = await readMetadata();
        const operation = metadata.externalSessionOperationV1;
        const progress = ExternalSessionOperationProgressV1Schema.safeParse(isRecord(operation) ? operation.progress : undefined);
        if (!progress.success || progress.data.operationId !== startProgress.operationId) return false;
        if (progress.data.status === 'failed') {
          const code = progress.data.error?.runtimeIssueV1?.code ?? progress.data.error?.code;
          throw new Error(`Persisted Claude takeover failed in ${progress.data.phase}: ${code}`);
        }
        return progress.data.status === 'completed' && progress.data.currentStorageState === 'hosted';
      },
      { timeoutMs: 60_000, failFast: true, context: 'direct session metadata converted to persisted' },
    );

    await waitFor(
      async () => (await fetchSessionV2(server!.baseUrl, auth.token, sessionId)).active,
      { timeoutMs: 60_000, context: 'direct Claude persisted runner becomes active' },
    );

    const metadataAfter = await readMetadata();
    expect(readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadataAfter)).toBeNull();
    expect(readExternalHistoryImportV1FromMetadata(metadataAfter)).toMatchObject({
      v: 1,
      agentId: 'claude',
      remoteSessionId: 'sess-direct-persist',
    });
    expect(metadataAfter.path).toBe(workspaceDir);

    const importedMessages = await fetchJson<any>(`${server.baseUrl}/v1/sessions/${sessionId}/messages?limit=20`, {
      headers: { Authorization: `Bearer ${auth.token}` },
      timeoutMs: 20_000,
    });
    expect(importedMessages.status).toBe(200);
    expect(importedMessages.data?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        content: expect.objectContaining({
          t: 'plain',
          v: expect.objectContaining({
            role: 'user',
            content: expect.objectContaining({
              text: 'direct import hello',
            }),
          }),
        }),
      }),
    ]));

    const prompt = 'persisted follow-up prompt';
    const sent = await runCliJson({
      testDir,
      cliHomeDir: daemonHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: server.baseUrl,
      env: process.env,
      label: 'send-to-taken-over-claude',
      args: ['session', 'send', sessionId, prompt, '--json'],
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      acceptedExitCodes: [1],
      timeoutMs: 60_000,
    });
    expect(sent.ok, isRecord(sent.error) && typeof sent.error.code === 'string' ? sent.error.code : sent.kind).toBe(true);

    const persistedInvocation = await waitForFakeClaudeInvocation(
      fakeClaudeLogPath,
      (invocation) => invocation.argv.includes('--resume') && invocation.argv.includes('sess-direct-persist'),
      { timeoutMs: 60_000, pollMs: 100 },
    );
    expect(persistedInvocation.mode).toBe('sdk');
    await waitForFakeClaudeUserText(
      fakeClaudeLogPath,
      (text) => text.includes(prompt),
      { invocationId: persistedInvocation.invocationId, timeoutMs: 60_000, pollMs: 100 },
    );
  }, 360_000);
});
