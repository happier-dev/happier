import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDirSync } from '@/testkit/fs/tempDir';

import { createGeminiMcpCliEnvironment } from './createGeminiMcpCliEnvironment';

describe('createGeminiMcpCliEnvironment', () => {
  it('copies Gemini auth and safe settings into a private home without native history or MCP grants', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(join(geminiDir, 'oauth_creds.json'), JSON.stringify({ access_token: 'oauth-token' }), 'utf8');
      writeFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), JSON.stringify([{ serverName: 'knowledge', token: { accessToken: 'mcp-token' } }]), 'utf8');
      const projects = { projects: { [join(sourceHome, 'workspace')]: 'custom-workspace-slug' } };
      writeFileSync(join(geminiDir, 'projects.json'), JSON.stringify(projects), 'utf8');
      const seedChatDir = join(geminiDir, 'tmp', 'custom-workspace-slug', 'chats');
      mkdirSync(seedChatDir, { recursive: true });
      writeFileSync(join(seedChatDir, 'session-seed.jsonl'), '{"sessionId":"seed"}\n', 'utf8');
      writeFileSync(join(geminiDir, 'settings.json'), JSON.stringify({
        theme: 'dark',
        mcpServers: {
          user_stdio: { command: 'user-server', env: { USER_TOKEN: 'user-secret' } },
        },
      }), 'utf8');

      const prepared = createGeminiMcpCliEnvironment({
        processEnv: { HOME: sourceHome },
      });

      try {
        expect(prepared.env.GEMINI_CLI_HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.XDG_CONFIG_HOME).toBe(join(prepared.cliHomeDir, '.config'));
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'oauth_creds.json'), 'utf8')).toContain('oauth-token');
        expect(existsSync(join(prepared.cliHomeDir, '.gemini', 'mcp-oauth-tokens.json'))).toBe(false);
        expect(existsSync(join(prepared.cliHomeDir, '.gemini', 'projects.json'))).toBe(false);
        expect(existsSync(join(prepared.cliHomeDir, '.gemini', 'tmp'))).toBe(false);
        expect(prepared.env.HAPPIER_GEMINI_MCP_ENV_QA_STDIO_QA_TOKEN).toBeUndefined();

        const settings = JSON.parse(readFileSync(join(prepared.cliHomeDir, '.gemini', 'settings.json'), 'utf8')) as {
          theme?: string;
          mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
        };
        expect(settings.theme).toBe('dark');
        expect(settings).not.toHaveProperty('mcpServers');
        expect(JSON.stringify(settings)).not.toContain('secret');
        expect(JSON.stringify(settings)).not.toContain('user-secret');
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
