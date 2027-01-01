import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';


import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ScmBackendPluginRuntimeRegistry } from './pluginBackends/runtimeRegistry';
import { readCurrentHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { GIT_SCM_BACKEND_CONTRIBUTION } from '../../../../packages/plugins/scm-git/src/manifest';

import {
  runWithScmBackendRegistryLease,
} from './scmBackendCatalog';

const {
  acquireAuthoritativePluginRuntimeRegistryLeaseMock,
  releaseLeaseMock,
} = vi.hoisted(() => ({
  acquireAuthoritativePluginRuntimeRegistryLeaseMock: vi.fn<(...args: unknown[]) => unknown>(),
  releaseLeaseMock: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
  acquireAuthoritativePluginRuntimeRegistryLease: acquireAuthoritativePluginRuntimeRegistryLeaseMock,
}));

function createContributionRegistry(): ResolvedContributionRegistry {
  return createResolvedContributionRegistry({});
}

function createRuntimeRegistry(contributes: ResolvedContributionRegistry): ScmBackendPluginRuntimeRegistry & Pick<ResolvedExecutablePluginRuntimeRegistry, 'activateContributionsOnDemand'> {
  return {
    contributes,
    scmHostingProvidersById: new Map(),
    scmBackendsById: new Map(),
    scmBackendRegistrations: Object.freeze([]),
    activateContributionsOnDemand: async () => [],
  };
}

describe('SCM backend registry runtime lease convergence', () => {
  beforeEach(() => {
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockReset();
    releaseLeaseMock.mockReset();
  });

  it('activates hosting-provider producers before backend consumers and then re-reads the authoritative registry', async () => {
    const contributes = {
      ...createContributionRegistry(),
      activationTargets: Object.freeze([
        { pluginId: 'acme.scm', manifest: { contributes: {} } },
        { pluginId: 'acme.hosting', manifest: { contributes: {} } },
      ]),
      scmBackends: Object.freeze([{
        pluginId: 'acme.scm',
        definition: { id: 'git-like' },
      }]),
      scmHostingProviders: Object.freeze([{
        pluginId: 'acme.hosting',
        definition: { id: 'forge' },
      }]),
    } as unknown as ResolvedContributionRegistry;
    const runtimeRegistry = createRuntimeRegistry(contributes);
    const order: string[] = [];
    Object.defineProperty(runtimeRegistry, 'scmBackendRegistrations', {
      configurable: true,
      get() {
        order.push('read');
        return Object.freeze([]);
      },
    });
    const demand = vi.spyOn(runtimeRegistry, 'activateContributionsOnDemand').mockImplementation(async (demands) => {
      order.push(`demand:${demands.map((entry) => entry.family).join(',')}`);
      return [];
    });
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry,
      source: 'active',
      release: releaseLeaseMock,
    });
    releaseLeaseMock.mockResolvedValue(undefined);

    expect(order).toEqual([]);
    await runWithScmBackendRegistryLease(undefined, async () => undefined);

    expect(demand).toHaveBeenCalledTimes(2);
    expect(demand).toHaveBeenNthCalledWith(1, [
      { pluginId: 'acme.hosting', family: 'scmHostingProviders', localId: 'forge' },
    ]);
    expect(demand).toHaveBeenNthCalledWith(2, [
      { pluginId: 'acme.scm', family: 'scmBackends', localId: 'git-like' },
    ]);
    expect(order).toEqual([
      'demand:scmHostingProviders',
      'demand:scmBackends',
      'read',
    ]);
    expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
  });

  it('can prepare a Workflow checkout while optional hosting providers are unavailable', async () => {
    const contributes = {
      ...createContributionRegistry(),
      scmHostingProviders: Object.freeze([{
        pluginId: 'acme.hosting',
        definition: { id: 'forge' },
      }]),
    } as unknown as ResolvedContributionRegistry;
    const runtimeRegistry = createRuntimeRegistry(contributes);
    vi.spyOn(runtimeRegistry, 'activateContributionsOnDemand').mockRejectedValue(new Error('hosting unavailable'));
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry, source: 'active', release: releaseLeaseMock,
    });

    const { prepareWorkflowAcceptedWorkspaceTarget } = await import('@/daemon/workflows/resolveWorkflowWorkspace');
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: process.cwd() },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'action', id: 'machines', actionId: 'machines.list', input: {} },
      ] },
    })).resolves.toMatchObject({ ok: true, workspaceTarget: { project: { directory: process.cwd() } } });
  });

  it('retains the authoritative runtime lease until the complete SCM operation settles', async () => {
    const runtimeRegistry = createRuntimeRegistry(createContributionRegistry());
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry,
      source: 'active',
      release: releaseLeaseMock,
    });
    releaseLeaseMock.mockResolvedValue(undefined);

    let finishOperation!: () => void;
    let markOperationStarted!: () => void;
    const operationStarted = new Promise<void>((resolve) => {
      markOperationStarted = resolve;
    });
    const operation = runWithScmBackendRegistryLease(undefined, async (registry) => {
      expect(registry.listBackends()).toEqual([]);
      expect(releaseLeaseMock).not.toHaveBeenCalled();
      markOperationStarted();
      await new Promise<void>((resolve) => {
        finishOperation = resolve;
      });
      expect(releaseLeaseMock).not.toHaveBeenCalled();
      return 'settled';
    });

    await operationStarted;
    expect(acquireAuthoritativePluginRuntimeRegistryLeaseMock).toHaveBeenCalledTimes(1);
    expect(releaseLeaseMock).not.toHaveBeenCalled();

    finishOperation();
    await expect(operation).resolves.toBe('settled');
    expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
  });

  it('releases the authoritative runtime lease when an SCM operation fails', async () => {
    const runtimeRegistry = createRuntimeRegistry(createContributionRegistry());
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry,
      source: 'active',
      release: releaseLeaseMock,
    });
    releaseLeaseMock.mockResolvedValue(undefined);

    await expect(runWithScmBackendRegistryLease(undefined, async () => {
      throw new Error('operation failed');
    })).rejects.toThrow('operation failed');

    expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
  });

  it('releases the authoritative runtime lease when SCM activation fails', async () => {
    const contributes = {
      ...createContributionRegistry(),
      scmBackends: Object.freeze([{
        pluginId: 'acme.scm',
        definition: { id: 'failing' },
      }]),
    } as unknown as ResolvedContributionRegistry;
    const runtimeRegistry = createRuntimeRegistry(contributes);
    vi.spyOn(runtimeRegistry, 'activateContributionsOnDemand').mockRejectedValue(
      new Error('activation failed'),
    );
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry,
      source: 'active',
      release: releaseLeaseMock,
    });
    releaseLeaseMock.mockResolvedValue(undefined);

    await expect(runWithScmBackendRegistryLease(undefined, async () => undefined))
      .rejects.toThrow('activation failed');

    expect(releaseLeaseMock).toHaveBeenCalledTimes(1);
  });

  it('defers hosting-provider activation on workspace location probes until a backend resolves remotes', async () => {
    const contributes = {
      ...createContributionRegistry(),
      scmBackends: Object.freeze([{
        pluginId: 'acme.scm',
        definition: { id: 'git-like' },
      }]),
      scmHostingProviders: Object.freeze([{
        pluginId: 'acme.hosting',
        definition: { id: 'forge' },
      }]),
    } as unknown as ResolvedContributionRegistry;
    const runtimeRegistry = createRuntimeRegistry(contributes);
    const demand = vi.spyOn(runtimeRegistry, 'activateContributionsOnDemand').mockResolvedValue([]);
    acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
      registry: runtimeRegistry,
      source: 'active',
      release: releaseLeaseMock,
    });
    releaseLeaseMock.mockResolvedValue(undefined);

    const { inspectWorkspaceLocationOutcome } = await import('./workspace/workspaceLocationInspection');

    // Ordinary location probe omits includeRepositoryIdentity -> must not activate hosting providers.
    await inspectWorkspaceLocationOutcome({ candidatePath: process.cwd() });
    expect(demand).toHaveBeenCalledTimes(1);
    expect(demand).toHaveBeenCalledWith([
      { pluginId: 'acme.scm', family: 'scmBackends', localId: 'git-like' },
    ]);

    // Accepted checkout registration requests repository identity -> defers hosting providers
    // until a backend actually resolves remotes, rather than activating all forges up front.
    demand.mockClear();
    await inspectWorkspaceLocationOutcome({ candidatePath: process.cwd(), includeRepositoryIdentity: true });
    expect(demand).toHaveBeenCalledTimes(1);
    expect(demand).toHaveBeenCalledWith([
      { pluginId: 'acme.scm', family: 'scmBackends', localId: 'git-like' },
    ]);
  });

  it('activates only marker-matching local SCM backends for a cwd and activates hosting providers lazily when remotes are resolved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-scm-cwd-probe-'));
    try {
      const gitDir = join(root, 'git-repo', 'nested');
      const symlinkedGitDir = join(root, 'linked-nested');
      const slDir = join(root, 'sl-repo', 'nested');
      const plainDir = join(root, 'plain');
      await mkdir(join(root, 'git-repo', '.git'), { recursive: true });
      await mkdir(gitDir, { recursive: true });
      await symlink(gitDir, symlinkedGitDir);
      await mkdir(join(root, 'sl-repo', '.sl'), { recursive: true });
      await mkdir(slDir, { recursive: true });
      await mkdir(plainDir, { recursive: true });

      const contributes = {
        ...createContributionRegistry(),
        scmBackends: Object.freeze([
          { pluginId: 'happier.scm.git', definition: GIT_SCM_BACKEND_CONTRIBUTION },
          { pluginId: 'happier.scm.sapling', definition: { id: 'sapling', kind: 'sapling' } },
          { pluginId: 'acme.scm.custom', definition: { id: 'custom-vcs', kind: 'custom' } },
        ]),
        scmHostingProviders: Object.freeze([
          {
            pluginId: 'happier.scm.github',
            definition: { id: 'github', kind: 'github', title: 'GitHub', capabilities: ['detect'] },
          },
        ]),
      } as unknown as ResolvedContributionRegistry;

      const makeRuntime = () => {
        const hostingMap = new Map<string, any>();
        const runtime = {
          contributes,
          scmHostingProvidersById: hostingMap,
          scmBackendsById: new Map(),
          scmBackendRegistrations: Object.freeze([{
            pluginId: 'happier.scm.git',
            registration: {
              id: 'git',
              runtime: {
                repoModes: ['.git'],
                capabilities: {
                  detection: { repository: { support: 'supported' } },
                  read: {},
                  changeSet: { model: 'index', diffAreas: ['included', 'pending'] },
                  commit: {},
                  remote: {},
                  branch: {},
                  worktree: {},
                  lifecycle: {},
                  hosting: {},
                  checkpoints: {},
                  workspaceIntegration: {},
                  tooling: {},
                  freshness: {},
                },
                commands: [],
              },
              handlers: {
                detection: {
                  detectRepo: async () => {
                    const services = readCurrentHostingProviderRuntimeServices();
                    const hostingRegistry = await services?.resolveScmHostingProviderRegistry?.({
                      statusRemotes: [{ remoteName: 'origin', remoteUrl: 'https://github.com/org/repo.git' }],
                    });
                    const detected = hostingRegistry?.detectRemote({
                      remoteName: 'origin',
                      remoteUrl: 'https://github.com/org/repo.git',
                    });
                    return {
                      isRepo: detected?.kind === 'resolved',
                      rootPath: join(root, 'git-repo'),
                      mode: '.git' as const,
                    };
                  },
                },
              },
            },
          }]),
          activateContributionsOnDemand: vi.fn(async (demands: readonly { family: string; pluginId: string; localId: string }[]) => {
            for (const entry of demands) {
              if (entry.family === 'scmHostingProviders' && entry.localId === 'github') {
                hostingMap.set('happier.scm.github/github', {
                  pluginId: 'happier.scm.github',
                  occurrenceId: 'occ-1',
                  registration: {
                    id: 'github',
                    adapter: {
                      routing: {
                        detectRemote: () => ({
                          id: 'happier.scm.github/github',
                          kind: 'github',
                          displayName: 'GitHub',
                          baseUrl: 'https://github.com',
                          urlSafety: { allowedSchemes: ['https:'] },
                        }),
                      },
                    },
                  },
                });
              }
            }
            return [];
          }),
        } as unknown as ScmBackendPluginRuntimeRegistry & Pick<ResolvedExecutablePluginRuntimeRegistry, 'activateContributionsOnDemand'>;
        return runtime;
      };

      // Confine marker probes to `root` so ambient ancestor markers (e.g. `/tmp/.git`) never leak into the test.
      const realRoot = await localWorkspaceSource.realpath(root);
      const confinedLocalSource = {
        ...localWorkspaceSource,
        lstat: async (targetPath: string) => {
          if (targetPath !== realRoot && !targetPath.startsWith(`${realRoot}/`)) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          }
          return await localWorkspaceSource.lstat(targetPath);
        },
      };

      await runWithWorkspaceSource(confinedLocalSource, async () => {
        // 1. Git repo: activates git + custom, skips sapling and defers hosting providers until resolveScmHostingProviderRegistry runs.
        const gitRuntime = makeRuntime();
        acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
          registry: gitRuntime, source: 'active', release: releaseLeaseMock,
        });
        await runWithScmBackendRegistryLease(undefined, async (registry) => {
          expect(gitRuntime.activateContributionsOnDemand).toHaveBeenCalledTimes(1);
          expect(gitRuntime.activateContributionsOnDemand).toHaveBeenCalledWith([
            { pluginId: 'happier.scm.git', family: 'scmBackends', localId: 'git' },
            { pluginId: 'acme.scm.custom', family: 'scmBackends', localId: 'custom-vcs' },
          ]);
          const selected = await registry.selectBackend({ cwd: gitDir, workingDirectory: gitDir });
          expect(selected?.backend.id).toBe('happier.scm.git/git');
          expect(gitRuntime.activateContributionsOnDemand).toHaveBeenCalledTimes(2);
          expect(gitRuntime.activateContributionsOnDemand).toHaveBeenNthCalledWith(2, [
            { pluginId: 'happier.scm.github', family: 'scmHostingProviders', localId: 'github' },
          ]);
        }, { cwd: gitDir, includeHostingProviders: true });

        // 1b. Symlinked subdir inside Git repo follows realpath and still activates git.
        const symlinkRuntime = makeRuntime();
        acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
          registry: symlinkRuntime, source: 'active', release: releaseLeaseMock,
        });
        await runWithScmBackendRegistryLease(undefined, async () => undefined, { cwd: symlinkedGitDir, includeHostingProviders: true });
        expect(symlinkRuntime.activateContributionsOnDemand).toHaveBeenCalledWith([
          { pluginId: 'happier.scm.git', family: 'scmBackends', localId: 'git' },
          { pluginId: 'acme.scm.custom', family: 'scmBackends', localId: 'custom-vcs' },
        ]);

        // 2. Sapling repo: activates sapling + custom, skips git and hosting providers up front.
        const slRuntime = makeRuntime();
        acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
          registry: slRuntime, source: 'active', release: releaseLeaseMock,
        });
        await runWithScmBackendRegistryLease(undefined, async () => undefined, { cwd: slDir, includeHostingProviders: true });
        expect(slRuntime.activateContributionsOnDemand).toHaveBeenCalledTimes(1);
        expect(slRuntime.activateContributionsOnDemand).toHaveBeenCalledWith([
          { pluginId: 'happier.scm.sapling', family: 'scmBackends', localId: 'sapling' },
          { pluginId: 'acme.scm.custom', family: 'scmBackends', localId: 'custom-vcs' },
        ]);

        // 3. Non-repo directory: skips both git and sapling, keeps custom third-party backend.
        const plainRuntime = makeRuntime();
        acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
          registry: plainRuntime, source: 'active', release: releaseLeaseMock,
        });
        await runWithScmBackendRegistryLease(undefined, async () => undefined, { cwd: plainDir, includeHostingProviders: true });
        expect(plainRuntime.activateContributionsOnDemand).toHaveBeenCalledTimes(1);
        expect(plainRuntime.activateContributionsOnDemand).toHaveBeenCalledWith([
          { pluginId: 'acme.scm.custom', family: 'scmBackends', localId: 'custom-vcs' },
        ]);

        // 4. Custom registry scmCommandRunner (e.g. agent isolation): fails open and activates all backends.
        const isolatedRuntime = { ...makeRuntime(), scmCommandRunner: vi.fn() } as unknown as ReturnType<typeof makeRuntime>;
        acquireAuthoritativePluginRuntimeRegistryLeaseMock.mockResolvedValue({
          registry: isolatedRuntime, source: 'active', release: releaseLeaseMock,
        });
        await runWithScmBackendRegistryLease(undefined, async () => undefined, { cwd: plainDir, includeHostingProviders: true });
        expect(isolatedRuntime.activateContributionsOnDemand).toHaveBeenCalledWith([
          { pluginId: 'happier.scm.git', family: 'scmBackends', localId: 'git' },
          { pluginId: 'happier.scm.sapling', family: 'scmBackends', localId: 'sapling' },
          { pluginId: 'acme.scm.custom', family: 'scmBackends', localId: 'custom-vcs' },
        ]);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
