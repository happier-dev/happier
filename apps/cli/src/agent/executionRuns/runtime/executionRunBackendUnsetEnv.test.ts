import { chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpBackendCapabilitiesV1Schema } from '@happier-dev/protocol';

import { createConfiguredAcpBackend } from '@/agent/acp/catalog/configured/createConfiguredAcpBackend';
import type { ResolvedConfiguredAcpBackend } from '@/agent/acp/catalog/configured/resolveConfiguredAcpBackendFromAccountSettings';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv';
import { createCodexAcpBackend } from '@/backends/codex/acp/backend';
import { buildCopilotAcpBackendOptions } from '@/backends/copilot/acp/backend';
import { createGeminiBackend } from '@/backends/gemini/acp/backend';
import { createOpenCodeBackend } from '@/backends/opencode/acp/backend';
import { createPiBackend } from '@/backends/pi/acp/backend';
import { PiRpcBackend } from '@/backends/pi/rpc/PiRpcBackend';
import { withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => vi.unstubAllEnvs());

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

  it.skipIf(process.platform === 'win32')('strips inherited env keys in spawned configured ACP, codex ACP, gemini ACP, and opencode ACP backends', async () => {
    await withTempDir('backends-unset-env-', async (dir) => {
      vi.stubEnv('PARENT_CS_SECRET', 'parent-secret-value');
      vi.stubEnv('UNRELATED_KEEP', 'keep-value');
      vi.stubEnv('OPENAI_API_KEY', 'parent-openai-key');
      vi.stubEnv('GEMINI_API_KEY', 'parent-gemini-key');

      // 1. Configured ACP backend
      const configuredOut = join(dir, 'configured.json');
      const configuredScript = await writeEnvRecorderAcpScript(dir, 'configured-acp', configuredOut);
      const configuredBackendDef: ResolvedConfiguredAcpBackend = {
        backendId: 'review-bot',
        name: 'review-bot',
        title: 'Review Bot',
        command: configuredScript,
        args: [],
        env: {},
        transportProfile: 'generic',
        capabilities: AcpBackendCapabilitiesV1Schema.parse({}),
      };
      const configuredBackend = createConfiguredAcpBackend({
        cwd: dir,
        backend: configuredBackendDef,
        launchEnv: { CHILD_OVERRIDE: 'configured-child' },
        unsetEnv: ['PARENT_CS_SECRET'],
      });
      try {
        await configuredBackend.startSession();
        expect(JSON.parse(await readFile(configuredOut, 'utf8'))).toEqual({
          PARENT_CS_SECRET: null,
          CHILD_OVERRIDE: 'configured-child',
          UNRELATED_KEEP: 'keep-value',
        });
      } finally {
        await configuredBackend.dispose();
      }

      // 2. Codex ACP backend: strips inherited OPENAI_API_KEY from auth detection and forwards unsetEnv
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

      // 3. Gemini ACP backend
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

      // 4. OpenCode ACP backend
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

      // 5. Pi backend records unsetEnv on PiRpcBackend options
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
