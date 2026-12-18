import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDirSync } from '@/testkit/fs/tempDir';

import { createGeminiMcpCliEnvironment } from './createGeminiMcpCliEnvironment';

describe('createGeminiMcpCliEnvironment', () => {
  it('copies Gemini auth files and scrubs copied MCP servers from the temporary CLI home', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(join(geminiDir, 'oauth_creds.json'), JSON.stringify({ access_token: 'oauth-token' }), 'utf8');
      writeFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), JSON.stringify([{ serverName: 'knowledge', token: { accessToken: 'mcp-token' } }]), 'utf8');
      writeFileSync(join(geminiDir, 'settings.json'), JSON.stringify({
        theme: 'dark',
        mcpServers: {
          user_stdio: { command: 'user-server', env: { USER_TOKEN: 'user-secret' } },
        },
      }), 'utf8');

      const prepared = createGeminiMcpCliEnvironment({
        cwd: '/tmp/workspace',
        processEnv: { HOME: sourceHome },
      });

      try {
        expect(prepared.env.GEMINI_CLI_HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.XDG_CONFIG_HOME).toBe(join(prepared.cliHomeDir, '.config'));
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'oauth_creds.json'), 'utf8')).toContain('oauth-token');
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'mcp-oauth-tokens.json'), 'utf8')).toContain('mcp-token');
        expect(prepared.env.HAPPIER_GEMINI_MCP_ENV_QA_STDIO_QA_TOKEN).toBeUndefined();

        const settings = JSON.parse(readFileSync(join(prepared.cliHomeDir, '.gemini', 'settings.json'), 'utf8')) as {
          theme?: string;
          mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
        };
        expect(settings.theme).toBe('dark');
        expect(settings).not.toHaveProperty('mcpServers');
        expect(JSON.stringify(settings)).not.toContain('secret');
        expect(JSON.stringify(settings)).not.toContain('user-secret');

        // Simulate a session: rotated MCP tokens and a chat transcript written into the temp home.
        writeFileSync(join(prepared.cliHomeDir, '.gemini', 'mcp-oauth-tokens.json'), JSON.stringify([{ serverName: 'knowledge', token: { accessToken: 'rotated-mcp-token' } }]), 'utf8');
        const chatDir = join(prepared.cliHomeDir, '.gemini', 'tmp', 'my-project', 'chats');
        mkdirSync(chatDir, { recursive: true });
        writeFileSync(join(chatDir, 'session-2026-01-01-abc.jsonl'), '{"sessionId":"abc"}\n', 'utf8');

        prepared.cleanup();
        expect(() => readFileSync(join(prepared.cliHomeDir, '.gemini', 'settings.json'), 'utf8')).toThrow();
        // Rotated tokens and chat transcripts must be synced back to the real home.
        expect(readFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), 'utf8')).toContain('rotated-mcp-token');
        expect(readFileSync(join(geminiDir, 'tmp', 'my-project', 'chats', 'session-2026-01-01-abc.jsonl'), 'utf8')).toContain('"abc"');
      } finally {
        prepared.cleanup();
      }
    });
  });

  it('fails closed when copied Gemini settings with MCP servers cannot be parsed', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(
        join(geminiDir, 'settings.json'),
        '{ "theme": "dark", "mcpServers": { "user_stdio": { "command": "user-server", "env": { "USER_TOKEN": "user-secret" } } ',
        'utf8',
      );

      const prepared = createGeminiMcpCliEnvironment({
        cwd: '/tmp/workspace',
        processEnv: { HOME: sourceHome },
      });

      try {
        const settingsPath = join(prepared.cliHomeDir, '.gemini', 'settings.json');
        const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
          mcpServers?: Record<string, unknown>;
        };

        expect(settings).not.toHaveProperty('mcpServers');
        expect(JSON.stringify(settings)).not.toContain('user-secret');
      } finally {
        prepared.cleanup();
      }
    });
  });
});
