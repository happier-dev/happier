import { describe, expect, it } from 'vitest';

import { generateHookConfig } from './hookConfig';
import {
  hookHandlerKey,
  mergeHookConfig,
  migrateSourcePetHookConfig,
  removeGeneratedHookConfig,
  rollbackMigratedHookConfig,
} from './hookConfigMigration';

function generated() {
  return generateHookConfig({
    source: 'claude-code',
    sourceId: 'codex',
    bridgePath: '/Applications/Happier.app/Contents/MacOS/Happier',
    bridgeArgs: ['--bridge'],
    root: '/Users/tester/Library/Application Support/Happier/external-sources',
    platform: 'darwin',
  });
}

describe('hookConfigMigration', () => {
  it('merges into existing JSON config preserving user hooks and unrelated settings, and is idempotent', () => {
    const existing = {
      theme: 'dark',
      hooks: {
        UserPromptSubmit: [{
          matcher: 'custom',
          hooks: [{ type: 'command', command: '/usr/local/bin/my-hook', timeout: 10 }],
        }],
        Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/stop-hook', timeout: 5 }] }],
      },
    };
    const first = mergeHookConfig(existing, generated());
    expect(first.addedCount).toBeGreaterThan(0);
    expect(first.config.theme).toBe('dark');
    const submit = (first.config.hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>).UserPromptSubmit!;
    expect(submit[0]?.hooks[0]?.command).toBe('/usr/local/bin/my-hook');
    expect(submit.some((group) => group.hooks.some((handler) => hookHandlerKey(handler as never).includes('/Applications/Happier.app')))).toBe(true);

    const second = mergeHookConfig(first.config, generated());
    expect(second.addedCount).toBe(0);
    expect(second.config).toEqual(first.config);
  });

  it('rolls back only generated handlers, retaining user hooks and later unrelated edits', () => {
    const existing = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/user-stop', timeout: 5 }] }],
      },
    };
    const merged = mergeHookConfig(existing, generated());
    const configWithLaterEdit = {
      ...merged.config,
      laterSetting: true,
    };
    const removed = removeGeneratedHookConfig(configWithLaterEdit, generated());
    expect(removed.removedCount).toBeGreaterThan(0);
    expect(removed.config.laterSetting).toBe(true);
    expect(removed.config.hooks).toEqual(existing.hooks);
  });

  it('can migrate legacy SourcePet hook paths and restore the previous snapshot', () => {
    const legacyHandler = {
      type: 'command' as const,
      command: '/Old/SourcePet Desktop',
      args: ['--bridge', 'hook', '--source', 'codex', '--source-kind', 'claude-code', '--root', '/Old/root'],
      timeout: 3,
      onFailure: 'continue' as const,
    };
    const existing = {
      hooks: {
        UserPromptSubmit: [{
          hooks: [
            { type: 'command', command: '/usr/local/bin/keep-me', timeout: 5 },
            legacyHandler,
          ],
        }],
      },
    };
    const migration = migrateSourcePetHookConfig({
      existing,
      generated: generated(),
      matchLegacyHandler: (handler) => handler.command === '/Old/SourcePet Desktop',
    });
    expect(migration.removedCount).toBe(1);
    expect(JSON.stringify(migration.config)).not.toContain('/Old/SourcePet Desktop');
    expect(JSON.stringify(migration.config)).toContain('/usr/local/bin/keep-me');
    expect(JSON.stringify(migration.config)).toContain('/Applications/Happier.app');
    expect(rollbackMigratedHookConfig(migration, generated())).toEqual(existing);
  });
});
