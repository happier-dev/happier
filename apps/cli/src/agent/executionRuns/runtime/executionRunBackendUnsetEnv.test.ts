import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv';
import { createCodexAcpBackend } from '@/backends/codex/acp/backend';
import { buildCopilotAcpBackendOptions } from '@/backends/copilot/acp/backend';
import { createGeminiBackend } from '@/backends/gemini/acp/backend';
import { createOpenCodeBackend } from '@/backends/opencode/acp/backend';
import { createPiBackend } from '@/backends/pi/acp/backend';
import { PiRpcBackend } from '@/backends/pi/rpc/PiRpcBackend';
import * as persistence from '@/persistence';
import { withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function writeEnvRecorderAcpScript(dir: string, fileName: string, outFile: string): Promise<string> {
  const script = writeAcpTestAgentScript({
    dir,
    fileName,
    source: `#!${process.execPath}
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({
        PARENT_CS_SECRET: process.env.PARENT_CS_SECRET ?? null,
        CHILD_OVERRIDE: process.env.CHILD_OVERRIDE ?? null,
        UNRELATED_KEEP: process.env.UNRELATED_KEEP ?? null,
      }));
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line);
        const result = msg.method === 'initialize'
          ? { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] }
          : msg.method === 'session/new'
            ? { sessionId: 'sess-1' }
            : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      });
    `,
  });
  await chmod(script, 0o755);
  return script;
}

describe('non-catalog backend unsetEnv propagation', () => {
  it('strips unsetEnv keys in prepareClaudeSubprocessEnv while preserving explicit envOverlay overrides', () => {
    const env = prepareClaudeSubprocessEnv({
      baseEnv: {
        ANTHROPIC_API_KEY: 'parent-secret',
        CLAUDE_CONFIG_DIR: '/parent/claude',
        KEEP_ME: 'yes',
      },
      envOverlay: {
        CLAUDE_CONFIG_DIR: '/child/claude',
      },
      unsetEnv: ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR'],
    });

    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe('/child/claude');
    expect(env.KEEP_ME).toBe('yes');
  });

  it('forwards unsetEnv through buildCopilotAcpBackendOptions and excludes unset keys from CLI resolution env', async () => {
    await withTempDir('copilot-unset-env-', async (dir) => {
      const fakeCopilot = await writeEnvRecorderAcpScript(dir, 'copilot', join(dir, 'unused.json'));
      vi.stubEnv('HAPPIER_COPILOT_PATH', fakeCopilot);
      vi.stubEnv('PARENT_CS_SECRET', 'leaked');

      const opts = buildCopilotAcpBackendOptions({
        cwd: dir,
        env: { CHILD_OVERRIDE: 'child' },
        unsetEnv: ['PARENT_CS_SECRET'],
      });

      expect(opts.unsetEnv).toEqual(['PARENT_CS_SECRET']);
      expect(opts.env?.CHILD_OVERRIDE).toBe('child');
    });
  });

  it.each(['execution_run', 'ephemeral_task'] as const)('uses the admitted account in a spawned configured ACP %s', async (isolationScope) => {
    await withTempDir('configured-acp-run-', async (dir) => {
      vi.spyOn(persistence, 'readCredentials').mockResolvedValue({
        token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32) },
      });
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', '[]');
      vi.stubEnv('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON', JSON.stringify(['PARENT_CS_SECRET', 'CHILD_OVERRIDE']));
      vi.stubEnv('PARENT_CS_SECRET', 'parent-secret');
      vi.stubEnv('CHILD_OVERRIDE', 'parent-value');
      vi.stubEnv('UNRELATED_KEEP', 'keep-value');

      const output = join(dir, 'configured.json');
      const script = await writeEnvRecorderAcpScript(dir, 'configured-acp.cjs', output);
      const materialized = join(dir, 'run-account');
      await writeFile(materialized, 'test material');
      const release = vi.fn(async () => { await rm(materialized); });
      const backendId = 'review-bot';
      const ephemeral = isolationScope === 'ephemeral_task';
      const { createExecutionRunBackend } = await import('./createExecutionRunBackend');
      const backend = createExecutionRunBackend({
        cwd: dir,
        backendId: 'customAcp',
        backendTarget: { kind: 'configuredAcpBackend', backendId },
        permissionMode: 'read_only',
        isolationScope,
        connectedServicesEnv: ephemeral ? undefined : { CHILD_OVERRIDE: 'selected-account' },
        connectedServicesCleanup: release,
        accountSettings: {
          acpCatalogSettingsV1: { v: 2, backends: [{
            id: backendId, name: backendId, title: 'Review bot',
            command: process.execPath, args: [script], createdAt: 0, updatedAt: 0,
          }] },
        },
      });
      try {
        await backend.startSession();
        expect(JSON.parse(await readFile(output, 'utf8'))).toEqual({
          PARENT_CS_SECRET: ephemeral ? 'parent-secret' : null,
          CHILD_OVERRIDE: ephemeral ? 'parent-value' : 'selected-account',
          UNRELATED_KEEP: 'keep-value',
        });
      } finally {
        await Promise.all([backend.dispose(), backend.dispose()]);
      }
      expect(release).toHaveBeenCalledTimes(1);
      await expect(readFile(materialized)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it.skipIf(process.platform === 'win32')('strips inherited env keys in native ACP backends', async () => {
    await withTempDir('backends-unset-env-', async (dir) => {
      vi.stubEnv('PARENT_CS_SECRET', 'parent-secret-value');
      vi.stubEnv('UNRELATED_KEEP', 'keep-value');
      vi.stubEnv('OPENAI_API_KEY', 'parent-openai-key');
      vi.stubEnv('GEMINI_API_KEY', 'parent-gemini-key');

      // Codex ACP backend: strips inherited OPENAI_API_KEY from auth detection and forwards unsetEnv
      const codexOut = join(dir, 'codex.json');
      const codexScript = await writeEnvRecorderAcpScript(dir, 'codex-acp', codexOut);
      const { backend: codexBackend } = createCodexAcpBackend({
        cwd: dir,
        env: { HAPPIER_CODEX_ACP_BIN: codexScript, CHILD_OVERRIDE: 'codex-child' },
        unsetEnv: ['PARENT_CS_SECRET', 'OPENAI_API_KEY'],
      });
      expect((codexBackend as unknown as { options: { unsetEnv?: readonly string[]; authentication?: unknown } }).options).toMatchObject({
        unsetEnv: ['PARENT_CS_SECRET', 'OPENAI_API_KEY'],
      });
      expect((codexBackend as unknown as { options: { authentication?: unknown } }).options.authentication).toBeUndefined();
      await codexBackend.dispose();

      // Gemini ACP backend
      const geminiOut = join(dir, 'gemini.json');
      const geminiScript = await writeEnvRecorderAcpScript(dir, 'gemini', geminiOut);
      const { backend: geminiBackend } = createGeminiBackend({
        cwd: dir,
        env: { HAPPIER_GEMINI_PATH: geminiScript, CHILD_OVERRIDE: 'gemini-child' },
        unsetEnv: ['PARENT_CS_SECRET', 'GEMINI_API_KEY'],
      });
      try {
        await geminiBackend.startSession();
        expect(JSON.parse(await readFile(geminiOut, 'utf8'))).toEqual({
          PARENT_CS_SECRET: null,
          CHILD_OVERRIDE: 'gemini-child',
          UNRELATED_KEEP: 'keep-value',
        });
      } finally {
        await geminiBackend.dispose();
      }

      // OpenCode ACP backend
      const opencodeOut = join(dir, 'opencode.json');
      const opencodeScript = await writeEnvRecorderAcpScript(dir, 'opencode', opencodeOut);
      const opencodeBackend = createOpenCodeBackend({
        cwd: dir,
        env: { HAPPIER_OPENCODE_PATH: opencodeScript, CHILD_OVERRIDE: 'opencode-child' },
        unsetEnv: ['PARENT_CS_SECRET'],
      });
      try {
        await opencodeBackend.startSession();
        expect(JSON.parse(await readFile(opencodeOut, 'utf8'))).toEqual({
          PARENT_CS_SECRET: null,
          CHILD_OVERRIDE: 'opencode-child',
          UNRELATED_KEEP: 'keep-value',
        });
      } finally {
        await opencodeBackend.dispose();
      }

      // Pi backend records unsetEnv on PiRpcBackend options
      const piScript = await writeEnvRecorderAcpScript(dir, 'pi', join(dir, 'pi.json'));
      const piBackend = createPiBackend({
        cwd: dir,
        env: { HAPPIER_PI_PATH: piScript, CHILD_OVERRIDE: 'pi-child' },
        unsetEnv: ['PARENT_CS_SECRET'],
      });
      expect(piBackend).toBeInstanceOf(PiRpcBackend);
      expect((piBackend as PiRpcBackend).options.unsetEnv).toEqual(['PARENT_CS_SECRET']);
      await piBackend.dispose();
    });
  });
});
