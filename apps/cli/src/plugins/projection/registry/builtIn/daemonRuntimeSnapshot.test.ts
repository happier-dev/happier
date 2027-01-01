import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedContributionRegistry, ResolvedPluginEnablement } from '../types';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '../sources/generatedBundledPluginManifests';

const mocks = vi.hoisted(() => ({
  packagedRegistry: undefined as ResolvedContributionRegistry | undefined,
  resolveBuiltInContributions: vi.fn(),
  createResolvedContributionRegistry: vi.fn((input: unknown) => input),
  admittedState: null as null | Readonly<{
    catalog: unknown;
    revision: Readonly<{ bundledPluginEnabledById?: Readonly<Record<string, boolean>> }>;
  }>,
  machineEnabledById: undefined as Readonly<Record<string, boolean>> | undefined,
}));

vi.mock('./packagedRegistry', () => ({
  readPackagedContributionRegistry: () => mocks.packagedRegistry,
}));

vi.mock('../resolveBuiltInContributions', () => ({
  resolveBuiltInContributions: (...args: unknown[]) => mocks.resolveBuiltInContributions(...args),
}));

vi.mock('../createResolvedContributionRegistry', () => ({
  createResolvedContributionRegistry: (input: unknown) => mocks.createResolvedContributionRegistry(input),
}));

vi.mock('@/plugins/store/registry/admittedState', () => ({
  readAdmittedPluginRegistryStateSync: () => mocks.admittedState,
  resolveBundledPluginMachineEnablement: () => mocks.machineEnabledById,
}));

function makeFakeRegistry(marker: string): ResolvedContributionRegistry {
  return Object.freeze({
    marker,
    machineRoles: [
      {
        pluginId: 'happier.agent.claude',
        definition: {
          id: 'worker',
          title: 'Worker',
          description: 'Worker role',
          defaultActive: true,
        },
      },
    ],
    agents: [],
    agentDefinitionsById: {},
    catalogEntriesById: {},
    systemToolsById: {},
    managedDependenciesByKey: {},
    mcpServers: [],
  }) as unknown as ResolvedContributionRegistry;
}

describe('daemonRuntimeSnapshot packaged registry reuse', () => {
  let releaseMachineRoles: (() => void) | null = null;

  beforeEach(() => {
    vi.resetModules();
    mocks.packagedRegistry = undefined;
    mocks.admittedState = null;
    mocks.machineEnabledById = undefined;
    mocks.resolveBuiltInContributions.mockReset();
    mocks.createResolvedContributionRegistry.mockClear();
    mocks.resolveBuiltInContributions.mockImplementation(() => makeFakeRegistry('live-built-in'));
  });

  afterEach(() => {
    releaseMachineRoles?.();
    releaseMachineRoles = null;
  });

  it('reuses the packaged contribution registry when all bundled plugins are enabled without re-projecting from disk', async () => {
    const packaged = makeFakeRegistry('packaged');
    mocks.packagedRegistry = packaged;

    const mod = await import('./daemonRuntimeSnapshot');
    const forPlugins = mod.getDaemonRuntimeContributionRegistryForPlugins(['happier.agent.claude']);
    const forPlugin = mod.getDaemonRuntimeContributionRegistryForPlugin('happier.agent.claude');
    const full = mod.getDaemonRuntimeContributionRegistry();

    expect((forPlugins as unknown as { marker: string }).marker).toBe('packaged');
    expect((forPlugin as unknown as { marker: string }).marker).toBe('packaged');
    expect((full as unknown as { marker: string }).marker).toBe('packaged');
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(0);
    expect(mocks.createResolvedContributionRegistry).toHaveBeenCalledTimes(0);
    expect(forPlugins.pluginEnablementById?.['happier.agent.claude']?.enabled).toBe(true);
  });

  it('does not cache pre-role-binding enablement across single-plugin, multi-plugin, or full lookups', async () => {
    mocks.packagedRegistry = makeFakeRegistry('packaged');

    const [{ bindMachineRoleAdmission }, mod] = await Promise.all([
      import('./machineRoles'),
      import('./daemonRuntimeSnapshot'),
    ]);
    const beforeSingle = mod.getDaemonRuntimeContributionRegistryForPlugin('happier.agent.claude');
    const beforeMulti = mod.getDaemonRuntimeContributionRegistryForPlugins(['happier.agent.claude']);
    expect(beforeSingle.pluginEnablementById?.['happier.agent.claude']?.inactiveMachineRoleIds).toBeUndefined();
    expect(beforeMulti.pluginEnablementById?.['happier.agent.claude']?.inactiveMachineRoleIds).toBeUndefined();

    releaseMachineRoles = bindMachineRoleAdmission(() => ({
      rolesV1: { active: [] },
    }));

    const afterSingle = mod.getDaemonRuntimeContributionRegistryForPlugin('happier.agent.claude');
    const afterFull = mod.getDaemonRuntimeContributionRegistry();
    expect(afterSingle.pluginEnablementById?.['happier.agent.claude']?.inactiveMachineRoleIds).toEqual([
      'happier.agent.claude/worker',
    ]);
    expect(afterFull.pluginEnablementById?.['happier.agent.claude']?.inactiveMachineRoleIds).toEqual([
      'happier.agent.claude/worker',
    ]);
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(0);
  });

  it('falls back to live built-in projection when any bundled plugin is disabled or explicit enablement omits a bundled plugin', async () => {
    mocks.packagedRegistry = makeFakeRegistry('packaged');
    const firstPluginId = BUNDLED_FIRST_PARTY_PLUGIN_METADATA[0]!.pluginId;
    const allEnabled: Record<string, ResolvedPluginEnablement> = {};
    for (const plugin of BUNDLED_FIRST_PARTY_PLUGIN_METADATA) {
      allEnabled[plugin.pluginId] = Object.freeze({ accountEnabled: true, machineEnabled: true, enabled: true });
    }
    const withOneDisabled: Record<string, ResolvedPluginEnablement> = {
      ...allEnabled,
      [firstPluginId]: Object.freeze({
        accountEnabled: true,
        machineEnabled: false,
        enabled: false,
      }),
    };

    const mod = await import('./daemonRuntimeSnapshot');
    const disabledResult = mod.getDaemonRuntimeContributionRegistry({
      pluginEnablementById: withOneDisabled,
    });
    expect((disabledResult as unknown as { marker: string }).marker).toBe('live-built-in');
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(1);

    const partialMap: Record<string, ResolvedPluginEnablement> = {
      [firstPluginId]: Object.freeze({ accountEnabled: true, machineEnabled: true, enabled: true }),
    };
    const partialResult = mod.getDaemonRuntimeContributionRegistry({
      pluginEnablementById: partialMap,
    });
    expect((partialResult as unknown as { marker: string }).marker).toBe('live-built-in');
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(2);
  });

  it('falls back to live built-in projection when machine enablement disables a bundled plugin', async () => {
    mocks.packagedRegistry = makeFakeRegistry('packaged');
    const firstPluginId = BUNDLED_FIRST_PARTY_PLUGIN_METADATA[0]!.pluginId;
    mocks.admittedState = {
      catalog: {},
      revision: { bundledPluginEnabledById: { [firstPluginId]: false } },
    };
    mocks.machineEnabledById = { [firstPluginId]: false };

    const mod = await import('./daemonRuntimeSnapshot');
    const result = mod.getDaemonRuntimeContributionRegistryForPlugins([firstPluginId]);
    expect((result as unknown as { marker: string }).marker).toBe('live-built-in');
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(1);
  });

  it('falls back to live built-in projection when no packaged contribution registry is available', async () => {
    mocks.packagedRegistry = undefined;

    const mod = await import('./daemonRuntimeSnapshot');
    const result = mod.getDaemonRuntimeContributionRegistryForPlugins(['happier.agent.claude']);
    expect((result as unknown as { marker: string }).marker).toBe('live-built-in');
    expect(mocks.resolveBuiltInContributions).toHaveBeenCalledTimes(1);
  });
});
