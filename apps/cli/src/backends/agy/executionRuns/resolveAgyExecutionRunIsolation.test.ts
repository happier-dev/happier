import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { withTempDir } from '@/testkit/fs/tempDir';

const FILE_TOKEN_STORAGE = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';
const PARENT_SELECTIONS = JSON.stringify([{ kind: 'profile', serviceId: 'antigravity', profileId: 'parent' }]);
const CHILD_SELECTIONS = JSON.stringify([{ kind: 'profile', serviceId: 'antigravity', profileId: 'child-b' }]);

afterEach(() => vi.unstubAllEnvs());

async function writeEnvRecordingAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({
    dir,
    fileName: 'agy-env-probe',
    source: `#!${process.execPath}
      const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(join(dir, 'launches.jsonl'))}, JSON.stringify({
        args: process.argv.slice(2),
        geminiHome: process.env.GEMINI_HOME ?? null,
        selections: process.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON ?? null,
        materializedKeys: process.env.HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON ?? null,
        targetRoot: process.env.HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT ?? null,
        fileTokenStorage: process.env.${FILE_TOKEN_STORAGE} ?? null,
      }) + '\\n');
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        const result = request.method === 'initialize'
          ? { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' }, agentCapabilities: { loadSession: true } }
          : request.method === 'session/new'
            ? {
                sessionId: 'ephemeral-env-session',
                modes: {
                  currentModeId: 'default',
                  availableModes: [
                    { id: 'default', name: 'Default' },
                    { id: 'accept-edits', name: 'Accept edits' },
                    { id: 'plan', name: 'Plan' },
                  ],
                },
              }
            : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
      });
    `,
  });
  await chmod(script, 0o755);
  return script;
}

async function writeConversationFile(profileDir: string, sessionId: string): Promise<string> {
  const convDir = join(profileDir, 'antigravity-cli', 'conversations');
  await mkdir(convDir, { recursive: true });
  const filePath = join(convDir, `${sessionId}.db`);
  await writeFile(filePath, 'conversation');
  return filePath;
}

async function readLaunches(dir: string): Promise<Array<Record<string, unknown>>> {
  return (await readFile(join(dir, 'launches.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe.skipIf(process.platform === 'win32')('agy execution-run connected-service env isolation', () => {
  it('strips parent connected-service env from native child runs and targets the machine profile for ephemeral cleanup', async () => {
    await withTempDir('agy-cs-isolation-', async (dir) => {
      const agy = await writeEnvRecordingAgyFixture(dir);
      const fakeHome = join(dir, 'home');
      const machineProfile = join(fakeHome, '.gemini');
      const parentProfile = join(dir, 'parent-cs');
      await mkdir(fakeHome, { recursive: true });
      vi.stubEnv('HOME', fakeHome);
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('GEMINI_HOME', parentProfile);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', PARENT_SELECTIONS);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['GEMINI_HOME']));
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT', parentProfile);
      vi.stubEnv(FILE_TOKEN_STORAGE, '1');

      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_native_isolated',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'workspace_write',
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
      });
      try {
        const { sessionId } = await backend.startSession();
        await writeConversationFile(parentProfile, sessionId);
        await writeConversationFile(machineProfile, sessionId);
      } finally {
        await backend.dispose();
      }

      const launches = await readLaunches(dir);
      expect(launches).toEqual([{
        args: ['acp'],
        geminiHome: null,
        selections: null,
        materializedKeys: null,
        targetRoot: null,
        fileTokenStorage: null,
      }]);
      expect(await readdir(join(machineProfile, 'antigravity-cli', 'conversations'))).toEqual([]);
      expect(await readdir(join(parentProfile, 'antigravity-cli', 'conversations'))).toEqual(['ephemeral-env-session.db']);
    });
  });

  it('uses child connected account B profile and keeps parent markers stripped', async () => {
    await withTempDir('agy-cs-child-b-', async (dir) => {
      const agy = await writeEnvRecordingAgyFixture(dir);
      const parentProfile = join(dir, 'parent-cs');
      const childProfile = join(dir, 'child-b-cs');
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('GEMINI_HOME', parentProfile);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', PARENT_SELECTIONS);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['GEMINI_HOME']));
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT', parentProfile);

      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_child_b',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'workspace_write',
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
        connectedServicesEnv: {
          GEMINI_HOME: childProfile,
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: CHILD_SELECTIONS,
        },
      });
      try {
        const { sessionId } = await backend.startSession();
        await writeConversationFile(parentProfile, sessionId);
        await writeConversationFile(childProfile, sessionId);
      } finally {
        await backend.dispose();
      }

      const launches = await readLaunches(dir);
      expect(launches).toEqual([{
        args: ['acp', '--gemini-dir', childProfile, '--app-data-dir', 'antigravity-cli'],
        geminiHome: childProfile,
        selections: CHILD_SELECTIONS,
        materializedKeys: null,
        targetRoot: null,
        fileTokenStorage: '1',
      }]);
      expect(await readdir(join(childProfile, 'antigravity-cli', 'conversations'))).toEqual([]);
      expect(await readdir(join(parentProfile, 'antigravity-cli', 'conversations'))).toEqual(['ephemeral-env-session.db']);
    });
  });

  it('keeps parent connected-service env for ephemeral_task scope', async () => {
    await withTempDir('agy-cs-ephemeral-task-', async (dir) => {
      const agy = await writeEnvRecordingAgyFixture(dir);
      const parentProfile = join(dir, 'parent-cs');
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('GEMINI_HOME', parentProfile);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', PARENT_SELECTIONS);
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['GEMINI_HOME']));
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT', parentProfile);

      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'task_inherit_parent',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'no_tools',
        isolationScope: 'ephemeral_task',
        start: { intent: 'scm.commit_message', retentionPolicy: 'ephemeral' },
      });
      try {
        const { sessionId } = await backend.startSession();
        await writeConversationFile(parentProfile, sessionId);
      } finally {
        await backend.dispose();
      }

      const launches = await readLaunches(dir);
      expect(launches).toEqual([{
        args: [
          'acp',
          '--gemini-dir',
          parentProfile,
          '--app-data-dir',
          'antigravity-cli',
          '--sandbox',
          '--cli_dir_name',
          expect.stringMatching(/^\.happier-run-/),
        ],
        geminiHome: parentProfile,
        selections: PARENT_SELECTIONS,
        materializedKeys: JSON.stringify(['GEMINI_HOME']),
        targetRoot: parentProfile,
        fileTokenStorage: '1',
      }]);
      expect(await readdir(join(parentProfile, 'antigravity-cli', 'conversations'))).toEqual([]);
      expect((await readdir(join(parentProfile, 'antigravity-cli'))).filter((entry) => entry.startsWith('.happier-run-'))).toEqual([]);
    });
  });
});
