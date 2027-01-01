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
        if (request.method === 'initialize') {
          fs.writeFileSync(${JSON.stringify(join(dir, 'capabilities.json'))}, JSON.stringify(request.params.clientCapabilities));
        }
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
    { permissionMode: 'full_access', restricted: null, expectedModes: ['auto'] },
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

  it.each([true, false])('advertises form elicitation when the run can collect answers (%s)', async (interactive) => {
    await withTempDir('agy-exec-elicitation-', async (dir) => {
      const home = join(dir, 'home');
      const appDataDir = join(home, '.gemini', 'antigravity-cli');
      await mkdir(appDataDir, { recursive: true });
      vi.stubEnv('HAPPIER_AGY_PATH', await writeModeRecordingAgyFixture(dir, appDataDir));
      vi.stubEnv('HOME', home);
      vi.stubEnv('GEMINI_HOME', '');
      const backend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_ask',
        backendId: 'agy',
        permissionMode: 'default',
        ...(interactive ? { interactivePermissionHandler: { handleToolCall: async () => ({ decision: 'denied' as const }) } } : {}),
      });
      try {
        await backend.startSession();
        const capabilities = JSON.parse(await readFile(join(dir, 'capabilities.json'), 'utf8'));
        expect(capabilities.elicitation?.form !== undefined).toBe(interactive);
      } finally {
        await backend.dispose();
      }
    });
  });

  it('preserves raw no_tools and read_only permission handler decisions inside the execution run', async () => {
    const { createExecutionRunPermissionHandler } = await import('@/agent/executionRuns/policy/executionRunPermissionDecision');
    const noTools = createExecutionRunPermissionHandler({ backendId: 'agy', permissionMode: 'no_tools' });
    const readOnly = createExecutionRunPermissionHandler({ backendId: 'agy', permissionMode: 'read_only' });
    await expect(noTools.handleToolCall('t1', 'read_file', { Path: '/tmp/a' })).resolves.toEqual({ decision: 'denied' });
    await expect(readOnly.handleToolCall('t2', 'write_file', { Path: '/tmp/a' })).resolves.toEqual({ decision: 'denied' });
  });

  it('cancels the turn on permission denial in default mode but allows recovery in read_only mode over a real ACP subprocess', async () => {
    await withTempDir('agy-exec-deny-behavior-', async (dir) => {
      const home = join(dir, 'home');
      await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
      const script = writeAcpTestAgentScript({
        dir,
        fileName: 'agy-deny-probe',
        source: `#!${process.execPath}
          let deferredPromptId = null;
          let cancelCount = 0;
          const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
          require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
            if (!line.trim()) return;
            const msg = JSON.parse(line);
            if (msg.method === 'initialize') {
              send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' }, agentCapabilities: { loadSession: true } } });
              return;
            }
            if (msg.method === 'session/new') {
              send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'deny-sess' } });
              return;
            }
            if (msg.method === 'session/cancel') {
              cancelCount += 1;
              return;
            }
            if (msg.method === 'session/prompt') {
              deferredPromptId = msg.id;
              send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'deny-sess', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', status: 'pending', kind: 'execute', title: 'Bash', rawInput: { command: ['rm', '-rf', 'nope'] } } } });
              send({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'deny-sess', toolCall: { toolCallId: 'tc-1', kind: 'execute', title: 'Bash' }, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Deny' }] } });
              return;
            }
            if (!msg.method && msg.id === 'perm-1' && deferredPromptId !== null) {
              const promptId = deferredPromptId;
              deferredPromptId = null;
              setTimeout(() => {
                send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'deny-sess', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ outcome: msg.result?.outcome ?? null, cancelCount }) } } } });
                send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
              }, 25);
              return;
            }
            if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });
          });
        `,
      });
      await chmod(script, 0o755);
      vi.stubEnv('HAPPIER_AGY_PATH', script);
      vi.stubEnv('HOME', home);
      vi.stubEnv('GEMINI_HOME', '');

      // 1. Default mode: denying via interactivePermissionHandler cancels the turn.
      const defaultBackend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_default_deny',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'default',
        interactivePermissionHandler: { handleToolCall: async () => ({ decision: 'denied' }) },
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
      });
      try {
        const started = await defaultBackend.startSession();
        await defaultBackend.sendPrompt(started.sessionId, 'try shell');
        await expect(defaultBackend.waitForResponseComplete?.(1_000)).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        await defaultBackend.dispose();
      }

      // 2. read_only mode: denying does not cancel; agent receives denial and completes cleanly.
      const readOnlyBackend = createExecutionRunBackend({
        cwd: dir,
        runId: 'run_ro_deny',
        backendId: 'agy',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        permissionMode: 'read_only',
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
      });
      let assistantText = '';
      readOnlyBackend.onMessage((msg) => {
        if (msg.type === 'model-output' && typeof msg.textDelta === 'string') {
          assistantText += msg.textDelta;
        }
      });
      try {
        const started = await readOnlyBackend.startSession();
        await readOnlyBackend.sendPrompt(started.sessionId, 'try shell');
        await expect(readOnlyBackend.waitForResponseComplete?.(1_000)).resolves.toEqual({ kind: 'completed', stopReason: 'end_turn' });
        expect(JSON.parse(assistantText)).toEqual({
          outcome: { outcome: 'selected', optionId: 'deny' },
          cancelCount: 0,
        });
      } finally {
        await readOnlyBackend.dispose();
      }
    });
  });
});
