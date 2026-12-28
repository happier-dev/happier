import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import {
  buildAgyRestrictedSettings,
  createAgyRestrictedSettingsOverlay,
} from './agyRestrictedSettingsOverlay';

describe('agyRestrictedSettingsOverlay', () => {
  it('builds read_only settings that preserve user deny rules, drop allow rules, and preserve non-permission fields', () => {
    const result = buildAgyRestrictedSettings(
      {
        model: 'Orchestrator (Neon)',
        trustedWorkspaces: ['/tmp/ws'],
        toolPermission: 'always-proceed',
        agentMode: 'auto',
        permissions: {
          allow: ['command(*)', 'write_file(*)'],
          ask: ['mcp(custom/*)'],
          deny: ['read_file(.env)', 'write_file(*)'],
        },
      },
      'read_only',
    );

    expect(result).toEqual({
      model: 'Orchestrator (Neon)',
      trustedWorkspaces: ['/tmp/ws'],
      toolPermission: 'request-review',
      agentMode: '',
      permissions: {
        allow: [],
        ask: ['mcp(custom/*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'],
        deny: ['read_file(.env)', 'write_file(*)'],
      },
    });
  });

  it('builds no_tools settings that deny read, write, command, and web tools in strict mode', () => {
    const result = buildAgyRestrictedSettings(
      {
        model: 'Orchestrator (Neon)',
        toolPermission: 'always-proceed',
        agentMode: 'auto',
        permissions: {
          allow: ['read_file(*)', 'command(*)'],
          deny: ['read_file(.env)', 42],
        },
      },
      'no_tools',
    );

    expect(result).toEqual({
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
    });
  });

  it('creates an ephemeral overlay under antigravity-cli without modifying user settings and cleans it up', async () => {
    await withTempDir('agy-overlay-', async (profileDir) => {
      const appDataDir = join(profileDir, 'antigravity-cli');
      await mkdir(appDataDir, { recursive: true });
      const userSettingsPath = join(appDataDir, 'settings.json');
      const original = JSON.stringify({
        model: 'Orchestrator (Neon)',
        toolPermission: 'always-proceed',
        permissions: { allow: ['command(*)'], deny: ['read_file(.env)'] },
      });
      await writeFile(userSettingsPath, original);

      const overlay = await createAgyRestrictedSettingsOverlay({
        profileDir,
        restriction: 'read_only',
      });
      expect(overlay.cliDirName).toMatch(/^\.happier-run-/);
      expect(overlay.overlayDir).toBe(join(appDataDir, overlay.cliDirName));

      const overlaid = JSON.parse(await readFile(join(overlay.overlayDir, 'settings.json'), 'utf8'));
      expect(overlaid).toMatchObject({
        model: 'Orchestrator (Neon)',
        toolPermission: 'request-review',
        agentMode: '',
        permissions: {
          allow: [],
          ask: ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'],
          deny: ['read_file(.env)', 'write_file(*)'],
        },
      });
      expect(await readFile(userSettingsPath, 'utf8')).toBe(original);

      await overlay.cleanup();
      expect(existsSync(overlay.overlayDir)).toBe(false);
      expect(await readFile(userSettingsPath, 'utf8')).toBe(original);
    });
  });

  it('strips a leading UTF-8 BOM and preserves user ask and deny rules', async () => {
    await withTempDir('agy-overlay-bom-', async (profileDir) => {
      const appDataDir = join(profileDir, 'antigravity-cli');
      await mkdir(appDataDir, { recursive: true });
      const userSettingsPath = join(appDataDir, 'settings.json');
      await writeFile(
        userSettingsPath,
        `\uFEFF${JSON.stringify({
          model: 'Gemini 4',
          permissions: {
            allow: ['write_file(*)'],
            ask: ['mcp(custom/*)', 'command(*)'],
            deny: ['read_file(.secret)'],
          },
        })}`,
      );

      const overlay = await createAgyRestrictedSettingsOverlay({
        profileDir,
        restriction: 'read_only',
      });
      try {
        const overlaid = JSON.parse(await readFile(join(overlay.overlayDir, 'settings.json'), 'utf8'));
        expect(overlaid).toEqual({
          model: 'Gemini 4',
          agentMode: '',
          toolPermission: 'request-review',
          permissions: {
            allow: [],
            ask: ['mcp(custom/*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'],
            deny: ['read_file(.secret)', 'write_file(*)'],
          },
        });
      } finally {
        await overlay.cleanup();
      }
    });
  });

  it.each([
    { label: 'missing settings.json', contents: null },
    { label: 'corrupt JSON', contents: '{broken' },
    { label: 'JSON null', contents: 'null' },
    { label: 'JSON array', contents: '["not-an-object"]' },
  ])('falls back to a strict empty base when user settings is $label', async ({ contents }) => {
    await withTempDir('agy-overlay-fallback-', async (profileDir) => {
      const appDataDir = join(profileDir, 'antigravity-cli');
      if (contents !== null) {
        await mkdir(appDataDir, { recursive: true });
        await writeFile(join(appDataDir, 'settings.json'), contents);
      }

      const overlay = await createAgyRestrictedSettingsOverlay({
        profileDir,
        restriction: 'no_tools',
      });
      try {
        const overlaid = JSON.parse(await readFile(join(overlay.overlayDir, 'settings.json'), 'utf8'));
        expect(overlaid).toEqual({
          agentMode: '',
          toolPermission: 'strict',
          permissions: {
            allow: [],
            ask: ['mcp(*)'],
            deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)'],
          },
        });
      } finally {
        await overlay.cleanup();
      }
    });
  });
});
