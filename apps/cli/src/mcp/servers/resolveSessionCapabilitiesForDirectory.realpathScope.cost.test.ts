import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { realpathSyncSpy } = vi.hoisted(() => ({
  realpathSyncSpy: vi.fn<(value: string) => string>(),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  realpathSyncSpy.mockImplementation((value: string) => actual.realpathSync(value));
  return {
    ...actual,
    realpathSync: Object.assign(
      (value: string) => realpathSyncSpy(String(value)),
      { native: actual.realpathSync.native },
    ),
  };
});

import {
  McpServersSettingsV1Schema,
  mcpPluginItemIdV1,
  type McpPluginItemV1,
} from '@happier-dev/protocol/mcp/servers/settingsV1';
import { resolveSessionCapabilitiesForDirectory } from './resolveSessionCapabilitiesForDirectory';

const tempDirs: string[] = [];

afterEach(() => {
  realpathSyncSpy.mockClear();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveSessionCapabilitiesForDirectory realpath scope cost contract', () => {
  it('skips synchronous realpathSync calls for foreign-machine workspace rules and null-directory projections while preserving same-machine symlink resolution', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-realpath-scope-'));
    tempDirs.push(root);
    const realWorkspace = join(root, 'real-repo');
    const nestedDir = join(realWorkspace, 'packages', 'app');
    mkdirSync(nestedDir, { recursive: true });
    const symlinkWorkspace = join(root, 'linked-repo');
    symlinkSync(realWorkspace, symlinkWorkspace);

    const foreignWorkspaceBindings = Array.from({ length: 20 }, (_, i) => ({
      id: `foreign-binding-${i}`,
      serverId: 'server-1',
      enabled: true,
      target: { t: 'workspace' as const, machineId: `foreign-machine-${i % 4}`, workspaceRoot: `/mnt/offline-nfs-${i}/repo-${i}` },
      createdAt: 0,
      updatedAt: 0,
    }));

    const foreignConfigOverrides = Array.from({ length: 10 }, (_, i) => ({
      target: { t: 'workspace' as const, machineId: `foreign-machine-${i % 3}`, workspaceRoot: `/mnt/foreign-override-${i}/repo` },
      envPatch: { FOO: { t: 'literal' as const, v: `val-${i}` } },
    }));

    const pluginItemId = mcpPluginItemIdV1({ pluginId: 'demo', localId: 'item' });
    const settings = McpServersSettingsV1Schema.parse({
      v: 1,
      strictMode: false,
      servers: [
        {
          id: 'server-1',
          name: 'alpha',
          transport: 'stdio',
          stdio: { command: 'alpha', args: [] },
          env: {},
          configOverrides: [
            ...foreignConfigOverrides,
            {
              target: { t: 'workspace', machineId: 'machine-local', workspaceRoot: symlinkWorkspace },
              envPatch: { LOCAL_MATCH: { t: 'literal', v: '1' } },
            },
          ],
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: pluginItemId,
          name: 'demo-plugin-mcp',
          transport: 'stdio',
          stdio: { command: 'demo', args: [] },
          env: {},
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      bindings: [
        ...foreignWorkspaceBindings,
        {
          id: 'local-binding',
          serverId: 'server-1',
          enabled: true,
          target: { t: 'workspace', machineId: 'machine-local', workspaceRoot: symlinkWorkspace },
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });

    const pluginConfig = settings.servers[1]!;
    const catalogSettings = { ...settings, servers: [settings.servers[0]!] };
    const mcpPluginItems: readonly McpPluginItemV1[] = [
      {
        itemId: pluginItemId,
        name: 'demo-plugin-mcp',
        config: pluginConfig,
        rules: Array.from({ length: 10 }, (_, i) => ({
          id: `foreign-plugin-rule-${i}`,
          serverId: pluginItemId,
          enabled: true,
          target: { t: 'workspace' as const, machineId: `foreign-machine-${i % 2}`, workspaceRoot: `/mnt/foreign-plugin-${i}/repo` },
          createdAt: 0,
          updatedAt: 0,
        })),
      },
    ];

    const skills = {
      items: [{ skillId: 'skill-local', name: 'Local Skill' }],
      rules: [
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `foreign-skill-rule-${i}`,
          skillId: 'skill-local',
          enabled: false,
          target: { t: 'workspace' as const, machineId: `foreign-machine-${i % 2}`, workspaceRoot: `/mnt/foreign-skill-${i}/repo` },
          createdAt: 0,
          updatedAt: 0,
        })),
        {
          id: 'local-skill-rule',
          skillId: 'skill-local',
          enabled: true,
          target: { t: 'workspace' as const, machineId: 'machine-local', workspaceRoot: symlinkWorkspace },
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    };

    realpathSyncSpy.mockClear();
    const resolved = resolveSessionCapabilitiesForDirectory({
      settings: catalogSettings,
      mcpPluginItems,
      skills,
      machineId: 'machine-local',
      directory: nestedDir,
    });

    // Functional parity: same-machine symlinked workspace binding + configOverride + skill rule still match.
    expect(resolved.selectedServersByName.alpha?.bindingId).toBe('local-binding');
    expect(resolved.skills.items[0]).toMatchObject({ selected: true, reason: 'rule_on' });

    // Cost contract: zero foreign-machine workspace paths hit fs.realpathSync.
    const calledPaths = realpathSyncSpy.mock.calls.map(([arg]) => String(arg));
    const foreignCalls = calledPaths.filter((p) => p.includes('/mnt/'));
    expect(foreignCalls).toEqual([]);
    expect(calledPaths.length).toBeLessThanOrEqual(2);

    // Null-directory (neutral machine) projection must invoke zero workspace realpathSync calls.
    realpathSyncSpy.mockClear();
    const neutral = resolveSessionCapabilitiesForDirectory({
      settings: catalogSettings,
      mcpPluginItems,
      skills,
      machineId: 'machine-local',
      directory: null,
    });
    expect(neutral.selectedServersByName.alpha).toBeUndefined();
    expect(realpathSyncSpy).toHaveBeenCalledTimes(0);
  });
});
