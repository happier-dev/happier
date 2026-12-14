import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliDataKeyAuthForServer } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { createDataKeyRpcClient, createRpcClient, unwrapDataKeyRpcResult, unwrapRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import {
  fakeClaudeFixturePath,
  readFakeClaudeLogEvents,
  waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';

const run = createRunDirs({ runLabel: 'core' });
const daemonStartupTimeoutMs = 90_000;

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDirectSessionRunnerActiveStatus(value: unknown): value is { ok: true; runnerActive: true } {
  return isRecord(value) && value.ok === true && value.runnerActive === true;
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
      },
    });
    const auth = await createTestAuth(server.baseUrl);

    const machineKey = Uint8Array.from(randomBytes(32));
    const seeded = await seedCliDataKeyAuthForServer({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      token: auth.token,
      machineKey,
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
      },
    });

    const ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
    ui.connect();

    try {
      await waitFor(() => ui.isConnected(), { timeoutMs: 20_000, context: 'socket connected for direct sessions e2e' });

      const machineRpc = createDataKeyRpcClient(ui, machineKey);

      let candidatesResult: any = null;
      await waitFor(
        async () => {
          const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST}`, {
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

      const status = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET}`, {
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
        canTakeOverDirect: true,
        canTakeOverPersist: false,
      }));

      const firstLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE}`, {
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

      const secondLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE}`, {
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

      const page = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
        direction: 'older',
      });
      const pageResult = unwrapDataKeyRpcResult(page, 'direct Claude transcript page');
      expect(pageResult).toEqual(expect.objectContaining({
        ok: true,
        hasMore: true,
        items: expect.arrayContaining([
          expect.objectContaining({
            raw: expect.objectContaining({
              role: 'user',
            }),
          }),
        ]),
      }));
      expect(((pageResult as any).items as any[]).some((item) => item?.raw?.content?.text === 'latest direct core message')).toBe(true);

      const tailStart = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
        cursor: 'tail',
      });
      const tailStartResult = unwrapDataKeyRpcResult(tailStart, 'direct Claude transcript tail start');
      expect(tailStartResult).toEqual(expect.objectContaining({
        ok: true,
        items: [],
      }));

      await appendFile(
        claudeSessionFile,
        jsonlLine({ type: 'user', uuid: 'core-u3', cwd: '/tmp/direct-core-project', message: { content: 'appended direct core message' } }),
        'utf8',
      );

      let tailResult: any = null;
      await waitFor(
        async () => {
          const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER}`, {
            machineId: seeded.machineId,
            providerId: 'claude',
            remoteSessionId: 'sess-direct-core',
            source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
            cursor: (tailStartResult as any)?.nextCursor ?? 'tail',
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
    } finally {
      ui.close();
    }
  }, 240_000);

  it.each(process.platform === 'win32' ? ['native'] : ['native', 'Windows history on POSIX'])(
    'converts a linked direct Claude session to persisted mode and resumes it (%s)', async (variant) => {
    const foreignWorkspace = variant !== 'native';
    const testDir = run.testDir(foreignWorkspace ? 'direct-claude-cross-platform-takeover' : 'direct-sessions-claude-takeover-persist');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const workspaceDir = resolve(join(testDir, foreignWorkspace ? 'selected-workspace ' : 'selected-workspace'));
    await mkdir(workspaceDir, { recursive: true });
    const originalWorkspace = foreignWorkspace ? 'C:\\Users\\me' : workspaceDir;
    const claudeProjectId = foreignWorkspace ? 'C--Users-me' : resolveClaudeProjectId(workspaceDir);
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', claudeProjectId, 'sess-direct-persist.jsonl'));
    const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', claudeProjectId), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'queue-operation', operation: 'enqueue', sessionId: 'sess-direct-persist' }),
        jsonlLine({ type: 'queue-operation', operation: 'dequeue', sessionId: 'sess-direct-persist' }),
        jsonlLine({ type: 'user', uuid: 'persist-u1', sessionId: 'sess-direct-persist', cwd: originalWorkspace, message: { content: 'direct import hello' } }),
        jsonlLine({
          type: 'assistant',
          uuid: 'persist-a1',
          sessionId: 'sess-direct-persist',
          cwd: originalWorkspace,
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
    const auth = await createTestAuth(server.baseUrl);

    const machineKey = Uint8Array.from(randomBytes(32));
    const seeded = await seedCliDataKeyAuthForServer({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      token: auth.token,
      machineKey,
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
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
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-session-${randomUUID()}`,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    });

    const ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
    ui.connect();

    try {
      await waitFor(() => ui.isConnected(), { timeoutMs: 20_000, context: 'socket connected for direct takeover persist e2e' });

      const machineRpc = createRpcClient(ui, { type: 'plain' });

      let candidatesResult: any = null;
      await waitFor(
        async () => {
          const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST}`, {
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

      const link = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-persist',
        titleHint: 'Direct persist fixture',
        directoryHint: originalWorkspace,
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: claudeProjectId },
      });
      const linkResult = unwrapRpcResult(link, 'direct Claude persisted link');
      expect(linkResult).toEqual(expect.objectContaining({
        ok: true,
        created: true,
      }));
      const sessionId = (linkResult as { sessionId: string }).sessionId;

      if (foreignWorkspace) {
        const refused = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST}`, {
          machineId: seeded.machineId,
          sessionId,
        }, 60_000);
        expect(unwrapRpcResult(refused, 'foreign Claude workspace selection')).toMatchObject({
          ok: false,
          errorDetail: { kind: 'workspace_path_platform_mismatch' },
        });
      }
      const takeoverPersist = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST}`, {
        machineId: seeded.machineId,
        sessionId,
        ...(foreignWorkspace ? { workspaceDirectory: workspaceDir } : {}),
      }, 60_000);
      const takeoverPersistResult = unwrapRpcResult(takeoverPersist, 'direct Claude takeover persist');
      expect(takeoverPersistResult).toEqual({ ok: true, converted: true });

      await waitFor(
        async () => {
          const session = await fetchSessionV2(server!.baseUrl, auth.token, sessionId);
          const metadata = JSON.parse(session.metadata) as Record<string, unknown>;
          return !('directSessionV1' in metadata) && typeof metadata.externalHistoryImportV1 === 'object' && metadata.path === workspaceDir;
        },
        { timeoutMs: 60_000, context: 'direct session metadata converted to persisted' },
      );

	      await waitFor(
	        async () => {
	          const status = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET}`, {
	            machineId: seeded.machineId,
	            sessionId,
	            providerId: 'claude',
	            remoteSessionId: 'sess-direct-persist',
	            source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: claudeProjectId },
	          });
	          const statusResult = unwrapRpcResult(status, 'direct Claude persisted takeover status');
	          return isDirectSessionRunnerActiveStatus(statusResult);
	        },
	        { timeoutMs: 60_000, context: 'direct Claude persisted runner becomes active' },
	      );

      const sessionAfter = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      const metadataAfter = JSON.parse(sessionAfter.metadata) as Record<string, unknown>;
      expect(metadataAfter.directSessionV1).toBeUndefined();
      expect(metadataAfter.externalHistoryImportV1).toEqual(expect.objectContaining({
        v: 1,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-persist',
      }));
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

      const stopped = await daemonControlPostJson<{ status: string }>({
        port: daemon.state.httpPort,
        path: '/stop-session',
        controlToken: daemon.state.controlToken,
        body: { sessionId },
      });
      expect(stopped.status).toBe(200);
      expect(['stopped', 'requested']).toContain(stopped.data.status);
      await waitFor(
        async () => {
          const listed = await daemonControlPostJson<{ children: Array<{ happySessionId: string }> }>({
            port: daemon!.state.httpPort,
            path: '/list',
            controlToken: daemon!.state.controlToken,
          });
          return listed.status === 200 && !listed.data.children.some((child) => child.happySessionId === sessionId);
        },
        { timeoutMs: 30_000, context: 'daemon releases the converted session runner before queued resume' },
      );

      const resumeIn = (directory: string) => machineRpc.call(`${seeded.machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`, {
        type: 'resume-session',
        sessionId,
        directory,
        approvedNewDirectoryCreation: false,
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        terminal: { mode: 'plain' },
      }, 60_000);
      if (foreignWorkspace) {
        const missingDirectory = join(workspaceDir, 'missing-at-resume');
        const missing = await resumeIn(missingDirectory);
        expect(unwrapRpcResult(missing, 'resume after the selected directory disappears')).toEqual({
          type: 'requestToApproveDirectoryCreation',
          directory: missingDirectory,
        });
        await expect(stat(missingDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
      }

      const localId = `persisted-post-${randomUUID()}`;
      const postPersistPrompt = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/pending`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': localId,
        },
        body: JSON.stringify({
          localId,
          messageRole: 'user',
          requestedAction: { v: 1, kind: 'enqueue' },
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'persisted follow-up prompt' },
              meta: {
                source: 'ui',
                sentFrom: 'e2e',
                claudeRemoteAgentSdkEnabled: false,
                claudeUnifiedTerminalEnabled: true,
                claudeUnifiedTerminalHost: 'auto',
                claudeUnifiedTerminalResumeChoice: 'resume_full_session',
              },
            },
          },
        }),
        timeoutMs: 20_000,
      });
      expect(postPersistPrompt.status).toBe(200);

      const resumed = await resumeIn(workspaceDir);
      expect(unwrapRpcResult(resumed, 'resume in the selected workspace')).toMatchObject({ type: 'success', sessionId });

      const deliveredText = await waitForFakeClaudeUserText(
        fakeClaudeLogPath,
        (text) => text.includes('persisted follow-up prompt'),
        { timeoutMs: 60_000, pollMs: 100 },
      );
      expect(deliveredText).toContain('persisted follow-up prompt');
      if (foreignWorkspace) {
        const events = await readFakeClaudeLogEvents(fakeClaudeLogPath);
        const promptEvent = events.find((event) =>
          event.type === 'sdk_stdin' && event.userTextPreview === deliveredText);
        expect(promptEvent?.invocationId).toEqual(expect.any(String));
        const invocation = events.find((event) =>
          event.type === 'invocation' && event.invocationId === promptEvent?.invocationId);
        expect(invocation?.cwd).toBe(workspaceDir);
        const argv = Array.isArray(invocation?.argv) ? invocation.argv : [];
        const resumeIndex = argv.indexOf('--resume');
        expect(resumeIndex).toBeGreaterThanOrEqual(0);
        expect(argv[resumeIndex + 1]).toBe('sess-direct-persist');

        const missingDirectory = join(workspaceDir, 'missing-at-resume');
        const whileRunning = await resumeIn(missingDirectory);
        expect(unwrapRpcResult(whileRunning, 'resume when another runner has started')).toEqual({
          type: 'requestToApproveDirectoryCreation',
          directory: missingDirectory,
        });
        await expect(stat(missingDirectory)).rejects.toMatchObject({ code: 'ENOENT' });

        const otherWorkspace = join(testDir, 'selected-workspace');
        await mkdir(otherWorkspace);
        const conflicting = await resumeIn(otherWorkspace);
        expect(unwrapRpcResult(conflicting, 'replace the workspace of a running session')).toMatchObject({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        });
        const workspaceAlias = join(testDir, 'workspace-alias');
        await symlink(workspaceDir, workspaceAlias);
        for (const spelling of [workspaceDir, workspaceDir + '/', workspaceAlias]) {
          const matching = await resumeIn(spelling);
          expect(unwrapRpcResult(matching, 'resume in the running session workspace'), spelling).toMatchObject({
            type: 'success',
            sessionId,
            runnerAcceptance: 'preexisting_or_adopted',
          });
        }
      }
    } finally {
      ui.close();
    }
  }, 360_000);
});
