import { chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => vi.unstubAllEnvs());

async function writeModeRecordingAgyFixture(dir: string): Promise<string> {
  const script = writeAcpTestAgentScript({
    dir,
    fileName: 'agy-mode-probe',
    source: `#!${process.execPath}
      const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(join(dir, 'launches.jsonl'))}, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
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

describe.skipIf(process.platform === 'win32')('agy executionRunBackendFactory', () => {
  it.each([
    { permissionMode: 'read_only', expectedArgs: ['acp', '--sandbox'], expectedModes: ['plan'] },
    { permissionMode: 'read-only', expectedArgs: ['acp', '--sandbox'], expectedModes: ['plan'] },
    { permissionMode: 'no_tools', expectedArgs: ['acp', '--sandbox'], expectedModes: ['plan'] },
    { permissionMode: 'plan', expectedArgs: ['acp', '--sandbox'], expectedModes: ['plan'] },
    { permissionMode: 'workspace_write', expectedArgs: ['acp'], expectedModes: ['auto'] },
    { permissionMode: 'yolo', expectedArgs: ['acp'], expectedModes: ['auto'] },
    { permissionMode: 'full_access', expectedArgs: ['acp'], expectedModes: [] },
  ] as const)('launches $permissionMode with args $expectedArgs and sets modes $expectedModes', async ({ permissionMode, expectedArgs, expectedModes }) => {
    await withTempDir('agy-exec-mode-', async (dir) => {
      const agy = await writeModeRecordingAgyFixture(dir);
      vi.stubEnv('HAPPIER_AGY_PATH', agy);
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
      expect(launches).toEqual([{ args: expectedArgs }]);
      expect(modes).toEqual(expectedModes);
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
