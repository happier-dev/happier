import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
        retainNativeJournal: true,
      });

      try {
        expect(prepared.env.GEMINI_CLI_HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.HOME).toBe(prepared.cliHomeDir);
        expect(prepared.env.XDG_CONFIG_HOME).toBe(join(prepared.cliHomeDir, '.config'));
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'oauth_creds.json'), 'utf8')).toContain('oauth-token');
        expect(existsSync(join(prepared.cliHomeDir, '.gemini', 'mcp-oauth-tokens.json'))).toBe(false);
        expect(JSON.parse(readFileSync(join(prepared.cliHomeDir, '.gemini', 'projects.json'), 'utf8'))).toEqual(projects);
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'tmp', 'custom-workspace-slug', 'chats', 'session-seed.jsonl'), 'utf8')).toContain('"seed"');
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

  it('retains the selected project journal across overlapping launch homes and their cleanup', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const selectedHome = join(sourceHome, 'selected');
      const cwd = join(sourceHome, 'workspace');
      const projectDir = join('tmp', 'ws-custom-dir');
      const chatFile = join(projectDir, 'chats', 'session-new.jsonl');
      const markerFile = join(projectDir, '.project_root');
      const sourceGeminiDir = join(selectedHome, '.gemini');
      const config = { processEnv: { HOME: sourceHome, GEMINI_CLI_HOME: selectedHome }, retainNativeJournal: true };

      const first = createGeminiMcpCliEnvironment(config);
      const second = createGeminiMcpCliEnvironment(config);
      try {
        const firstGeminiDir = join(first.cliHomeDir, '.gemini');
        const secondGeminiDir = join(second.cliHomeDir, '.gemini');
        mkdirSync(join(firstGeminiDir, projectDir, 'chats'), { recursive: true });
        writeFileSync(join(firstGeminiDir, markerFile), cwd, 'utf8');
        writeFileSync(join(firstGeminiDir, chatFile), '{"sessionId":"new"}\n', 'utf8');
        appendFileSync(join(secondGeminiDir, chatFile), '{"turn":2}\n', 'utf8');

        expect(readFileSync(join(sourceGeminiDir, chatFile), 'utf8')).toBe('{"sessionId":"new"}\n{"turn":2}\n');
        expect(readFileSync(join(sourceGeminiDir, markerFile), 'utf8')).toBe(cwd);
        expect(existsSync(join(sourceHome, '.gemini', chatFile))).toBe(false);
      } finally {
        first.cleanup();
        second.cleanup();
      }

      const reopened = createGeminiMcpCliEnvironment(config);
      try {
        expect(readFileSync(join(reopened.cliHomeDir, '.gemini', markerFile), 'utf8')).toBe(cwd);
        expect(readFileSync(join(reopened.cliHomeDir, '.gemini', chatFile), 'utf8')).toBe('{"sessionId":"new"}\n{"turn":2}\n');
      } finally {
        reopened.cleanup();
      }
    });
  });

  it('opens the retained journal when the source registry cannot be copied', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const cwd = join(sourceHome, 'workspace');
      const geminiDir = join(sourceHome, '.gemini');
      const projectDir = join('tmp', 'workspace-1');
      mkdirSync(join(geminiDir, projectDir), { recursive: true });
      writeFileSync(join(geminiDir, projectDir, '.project_root'), cwd);
      // A directory at the registry path produces a copy failure even for privileged test users.
      mkdirSync(join(geminiDir, 'projects.json'));

      const prepared = createGeminiMcpCliEnvironment({ processEnv: { HOME: sourceHome }, retainNativeJournal: true });
      try {
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', projectDir, '.project_root'), 'utf8')).toBe(cwd);
      } finally {
        prepared.cleanup();
      }
    });
  });

  it('reports the journal path when the selected home cannot hold a native journal', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir);
      writeFileSync(join(geminiDir, 'tmp'), 'not a directory');

      expect(() => createGeminiMcpCliEnvironment({ processEnv: { HOME: sourceHome }, retainNativeJournal: true }))
        .toThrow(expect.objectContaining({
          code: 'gemini_journal_unavailable',
          journalRoot: join(geminiDir, 'tmp'),
        }));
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
