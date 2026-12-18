import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
      const seedChatDir = join(geminiDir, 'tmp', 'workspace', 'chats');
      mkdirSync(seedChatDir, { recursive: true });
      writeFileSync(join(seedChatDir, 'session-seed.jsonl'), '{"sessionId":"seed"}\n', 'utf8');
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
        // Project chats from the real home are seeded so session/load can find them.
        expect(readFileSync(join(prepared.cliHomeDir, '.gemini', 'tmp', 'workspace', 'chats', 'session-seed.jsonl'), 'utf8')).toContain('"seed"');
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
        const chatDir = join(prepared.cliHomeDir, '.gemini', 'tmp', 'workspace', 'chats');
        writeFileSync(join(chatDir, 'session-2026-01-01-abc.jsonl'), '{"sessionId":"abc"}\n', 'utf8');

        prepared.cleanup();
        expect(() => readFileSync(join(prepared.cliHomeDir, '.gemini', 'settings.json'), 'utf8')).toThrow();
        // Rotated tokens and chat transcripts must be synced back to the real home.
        expect(readFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), 'utf8')).toContain('rotated-mcp-token');
        expect(readFileSync(join(geminiDir, 'tmp', 'workspace', 'chats', 'session-2026-01-01-abc.jsonl'), 'utf8')).toContain('"abc"');

        // A fresh environment must see the synced-back chat so it can be reopened.
        const reopened = createGeminiMcpCliEnvironment({
          cwd: '/tmp/workspace',
          processEnv: { HOME: sourceHome },
        });
        try {
          expect(readFileSync(join(reopened.cliHomeDir, '.gemini', 'tmp', 'workspace', 'chats', 'session-2026-01-01-abc.jsonl'), 'utf8')).toContain('"abc"');
        } finally {
          reopened.cleanup();
        }
      } finally {
        prepared.cleanup();
      }
    });
  });

  it('seeds chats via the projects.json mapping and never clobbers newer transcripts', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      const mappedChats = join(geminiDir, 'tmp', 'ws-custom-dir', 'chats');
      mkdirSync(mappedChats, { recursive: true });
      writeFileSync(join(geminiDir, 'projects.json'), JSON.stringify({ projects: { '/tmp/workspace': 'ws-custom-dir' } }), 'utf8');
      writeFileSync(join(mappedChats, 'session-map.jsonl'), '{"v":0}\n', 'utf8');

      const envA = createGeminiMcpCliEnvironment({ cwd: '/tmp/workspace', processEnv: { HOME: sourceHome } });
      const envB = createGeminiMcpCliEnvironment({ cwd: '/tmp/workspace', processEnv: { HOME: sourceHome } });
      try {
        // Seeded through the registry mapping, not the cwd basename.
        expect(readFileSync(join(envA.cliHomeDir, '.gemini', 'tmp', 'ws-custom-dir', 'chats', 'session-map.jsonl'), 'utf8')).toContain('"v":0');
        // B appends a turn and cleans up first.
        writeFileSync(join(envB.cliHomeDir, '.gemini', 'tmp', 'ws-custom-dir', 'chats', 'session-map.jsonl'), '{"v":1}\n', 'utf8');
      } finally {
        envB.cleanup();
      }
      expect(readFileSync(join(mappedChats, 'session-map.jsonl'), 'utf8')).toContain('"v":1');
      // A cleans up last without changes: must not roll the transcript back.
      envA.cleanup();
      expect(readFileSync(join(mappedChats, 'session-map.jsonl'), 'utf8')).toContain('"v":1');
    });
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)('continues sync-back for other transcripts when one destination is unwritable', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      const prepared = createGeminiMcpCliEnvironment({
        cwd: '/tmp/workspace',
        processEnv: { HOME: sourceHome },
      });
      const tempChatsA = join(prepared.cliHomeDir, '.gemini', 'tmp', 'workspace', 'chats');
      const tempChatsB = join(prepared.cliHomeDir, '.gemini', 'tmp', 'other-project', 'chats');
      mkdirSync(tempChatsA, { recursive: true });
      mkdirSync(tempChatsB, { recursive: true });
      writeFileSync(join(tempChatsA, 'a.jsonl'), '{"s":"a"}\n', 'utf8');
      writeFileSync(join(tempChatsB, 'b.jsonl'), '{"s":"b"}\n', 'utf8');
      const blockedDir = join(geminiDir, 'tmp', 'workspace', 'chats');
      mkdirSync(blockedDir, { recursive: true });
      chmodSync(blockedDir, 0o500);
      try {
        prepared.cleanup();
      } finally {
        chmodSync(blockedDir, 0o700);
      }
      // The unwritable destination loses only its own file; the other project's transcript must survive.
      expect(readFileSync(join(geminiDir, 'tmp', 'other-project', 'chats', 'b.jsonl'), 'utf8')).toContain('"b"');
    });
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)('does not overwrite an unverifiable destination transcript', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      const chatsDir = join(geminiDir, 'tmp', 'workspace', 'chats');
      mkdirSync(chatsDir, { recursive: true });
      const destPath = join(chatsDir, 'session-x.jsonl');
      writeFileSync(destPath, '{"existing":true}\n', 'utf8');
      chmodSync(destPath, 0o000);

      const prepared = createGeminiMcpCliEnvironment({
        cwd: '/tmp/workspace',
        processEnv: { HOME: sourceHome },
      });
      try {
        const tempChats = join(prepared.cliHomeDir, '.gemini', 'tmp', 'workspace', 'chats');
        mkdirSync(tempChats, { recursive: true });
        writeFileSync(join(tempChats, 'session-x.jsonl'), '{"updated":true}\n', 'utf8');
        prepared.cleanup();
      } finally {
        chmodSync(destPath, 0o600);
      }
      expect(readFileSync(destPath, 'utf8')).toContain('"existing":true');
      expect(readFileSync(destPath, 'utf8')).not.toContain('"updated"');
    });
  });

  it('does not overwrite newer MCP tokens when this home never changed them', () => {
    withTempDirSync('happier-gemini-source-home-', (sourceHome) => {
      const geminiDir = join(sourceHome, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), JSON.stringify([{ token: { accessToken: 'original' } }]), 'utf8');

      const prepared = createGeminiMcpCliEnvironment({
        cwd: '/tmp/workspace',
        processEnv: { HOME: sourceHome },
      });
      try {
        // Another backend refreshes the real grant while this home is alive.
        writeFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), JSON.stringify([{ token: { accessToken: 'newer-grant' } }]), 'utf8');
      } finally {
        prepared.cleanup();
      }
      expect(readFileSync(join(geminiDir, 'mcp-oauth-tokens.json'), 'utf8')).toContain('newer-grant');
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
