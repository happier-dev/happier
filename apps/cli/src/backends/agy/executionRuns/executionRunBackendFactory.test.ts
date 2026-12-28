import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => vi.unstubAllEnvs());

async function writeModeRecordingAgyFixture(dir: string, appDataDir: string): Promise<string> {
  const script = writeAcpTestAgentScript({
    dir,
    fileName: 'agy-mode-probe',
    source: `#!${process.execPath}
      const fs = require('node:fs');
      const path = require('node:path');
      const args = process.argv.slice(2);
      const cliDirIndex = args.indexOf('--cli_dir_name');
      const cliDirName = cliDirIndex >= 0 ? args[cliDirIndex + 1] : null;
      const overlaidSettings = cliDirName
        ? JSON.parse(fs.readFileSync(path.join(${JSON.stringify(appDataDir)}, cliDirName, 'settings.json'), 'utf8'))
        : null;
      fs.appendFileSync(${JSON.stringify(join(dir, 'launches.jsonl'))}, JSON.stringify({ args, overlaidSettings }) + '\\n');
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (request.method === 'session/set_mode') {
          fs.appendFileSync(${JSON.stringify(join(dir, 'modes.jsonl'))}, JSON.stringify(request.params.modeId) + '\\n');
        }
        const result = request.method === 'initialize'
          ? { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' }, agentCapabilities: { loadSession: true } }
          : request.method === 'session/new'
            ? {
                sessionId: 'mode-session',
                modes: {
                  currentModeId: 'default',
                  availableModes: [
                    { id: 'default', name: 'Default' },
                    { id: 'accept-edits', name: 'Accept edits' },
                    { id: 'auto', name: 'Auto' },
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

const READ_ONLY_EXPECTED_SETTINGS = {
  model: 'Orchestrator (Neon)',
  toolPermission: 'request-review',
  agentMode: '',
  permissions: {
    allow: [],
    ask: ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'],
    deny: ['read_file(.env)', 'write_file(*)'],
  },
};

const NO_TOOLS_EXPECTED_SETTINGS = {
  model: 'Orchestrator (Neon)',
  toolPermission: 'strict',
  agentMode: '',
  permissions: {
    allow: [],
    ask: ['mcp(*)'],
    deny: [
      'read_file(.env)',
      'read_file(*)',
      'write_file(*)',
      'command(*)',
      'read_url(*)',
      'execute_url(*)',
    ],
  },
};

describe.skipIf(process.platform === 'win32')('agy executionRunBackendFactory', () => {
  it.each([
    { permissionMode: 'read_only', restricted: 'read_only', expectedModes: ['plan'] },
    { permissionMode: 'read-only', restricted: 'read_only', expectedModes: ['plan'] },
    { permissionMode: 'plan', restricted: 'read_only', expectedModes: ['plan'] },
    { permissionMode: 'no_tools', restricted: 'no_tools', expectedModes: [] },
    { permissionMode: 'workspace_write', restricted: null, expectedModes: ['auto'] },
    { permissionMode: 'yolo', restricted: null, expectedModes: ['auto'] },
    { permissionMode: 'full_access', restricted: null, expectedModes: [] },
  ] as const)('launches $permissionMode with the expected args, modes, and settings overlay', async ({ permissionMode, restricted, expectedModes }) => {
    await withTempDir('agy-exec-mode-', async (dir) => {
      const home = join(dir, 'home');
      const appDataDir = join(home, '.gemini', 'antigravity-cli');
      await mkdir(appDataDir, { recursive: true });
      const userSettingsPath = join(appDataDir, 'settings.json');
      const originalUserSettings = JSON.stringify({
        model: 'Orchestrator (Neon)',
        toolPermission: 'always-proceed',
        agentMode: 'auto',
        permissions: { allow: ['command(*)'], deny: ['read_file(.env)'] },
      });
      await writeFile(userSettingsPath, originalUserSettings);

      const agy = await writeModeRecordingAgyFixture(dir, appDataDir);
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
      vi.stubEnv('HOME', home);
      vi.stubEnv('GEMINI_HOME', '');
      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: `run_${permissionMode}`,
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode,
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
      });
      try {
        await backend.startSession();
      } finally {
        await backend.dispose();
      }
      const launches = (await readFile(join(dir, 'launches.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      const modes = await readFile(join(dir, 'modes.jsonl'), 'utf8')
        .then((raw) => raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)))
        .catch(() => []);
      if (restricted) {
        expect(launches).toEqual([{
          args: ['acp', '--sandbox', '--cli_dir_name', expect.stringMatching(/^\.happier-run-/)],
          overlaidSettings: restricted === 'no_tools' ? NO_TOOLS_EXPECTED_SETTINGS : READ_ONLY_EXPECTED_SETTINGS,
        }]);
      } else {
        expect(launches).toEqual([{ args: ['acp'], overlaidSettings: null }]);
      }
      expect(modes).toEqual(expectedModes);
      const remainingEntries = await readdir(appDataDir);
      expect(remainingEntries.filter((entry) => entry.startsWith('.happier-run-'))).toEqual([]);
      expect(await readFile(userSettingsPath, 'utf8')).toBe(originalUserSettings);
    });
  });

  it('preserves raw no_tools and read_only permission handler decisions inside the execution run', async () => {
    const { createExecutionRunPermissionHandler } = await import('@/agent/executionRuns/policy/executionRunPermissionDecision');
    const noTools = createExecutionRunPermissionHandler({ backendId: 'agy', permissionMode: 'no_tools' });
    const readOnly = createExecutionRunPermissionHandler({ backendId: 'agy', permissionMode: 'read_only' });
    await expect(noTools.handleToolCall('t1', 'read_file', { Path: '/tmp/a' })).resolves.toEqual({ decision: 'denied' });
    await expect(readOnly.handleToolCall('t2', 'write_file', { Path: '/tmp/a' })).resolves.toEqual({ decision: 'denied' });
  });
});
