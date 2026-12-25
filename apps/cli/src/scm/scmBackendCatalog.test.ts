import { describe, expect, it } from 'vitest';

import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

import type { ScmBackendRegistry } from './registry';
import { resolveDefaultScmBackendRegistry } from './scmBackendCatalog';

async function withFirstPartyScmRuntime<T>(
  run: (registry: ScmBackendRegistry) => T | Promise<T>,
): Promise<T> {
  const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
    pluginIds: [
      'happier.scm.backend.git',
      'happier.scm.backend.sapling',
    ],
  });
  try {
    return await run(await resolveDefaultScmBackendRegistry({
      pluginRuntimeRegistry: runtimeRegistry,
    }));
  } finally {
    await runtimeRegistry.dispose();
  }
}

describe('scmBackendCatalog', () => {
  it('refuses uncustodied forge Actions at activation without poisoning healthy backends', async () => {
    // A source-only registry without the daemon's development-root admission
    // must not publish executable Actions with invented source custody.
    const runtime = await resolveExecutablePluginRuntimeRegistry({
      pluginIds: ['happier.scm.backend.git', 'happier.scm.forge.azure-devops'],
    });
    try {
      const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: runtime });
      expect(registry.listBackends().map((backend) => backend.id)).toEqual(['happier.scm.backend.git/git']);
      expect(runtime.activatedPluginIds.has('happier.scm.forge.azure-devops')).toBe(false);
      expect(runtime.targetActionInvocations?.has('happier.scm.forge.azure-devops', 'triage-prepare-review-workspace')).toBe(false);
      expect(runtime.targetActivationFacts).toEqual(expect.arrayContaining([
        expect.objectContaining({ pluginId: 'happier.scm.forge.azure-devops', status: 'unavailable' }),
      ]));
    } finally {
      await runtime.dispose();
    }
  });

  it.each(['selected', 'all'] as const)('publishes admitted forge Actions with the host occurrence and source custody (%s plugins)', async (scope) => {
    const fixture = await createAdmittedPluginRuntimeFixture({
      runtimeOptions: scope === 'selected'
        ? { pluginIds: ['happier.scm.backend.git', 'happier.scm.forge.azure-devops'] }
        : {},
    });
    try {
      const runtime = fixture.registry;
      const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: runtime });
      expect(registry.listBackends().map((backend) => backend.id)).toEqual(scope === 'selected'
        ? ['happier.scm.backend.git/git']
        : ['happier.scm.backend.git/git', 'happier.scm.backend.sapling/sapling']);
      expect(runtime.targetActionInvocations?.has('happier.scm.forge.azure-devops', 'triage-prepare-review-workspace')).toBe(true);
      expect(runtime.readPluginSourceCustody?.('happier.scm.forge.azure-devops')).toEqual(expect.objectContaining({ kind: 'development' }));
      expect(runtime.targetActivationFacts).toEqual(expect.arrayContaining([
        expect.objectContaining({
          pluginId: 'happier.scm.forge.azure-devops',
          status: 'active',
          occurrenceId: runtime.readPluginOccurrenceId?.('happier.scm.forge.azure-devops'),
        }),
      ]));
    } finally {
      await fixture.dispose();
    }
  });

  it('keeps forge activation outside a backend-scoped admitted runtime', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({
      runtimeOptions: { pluginIds: ['happier.scm.backend.git', 'happier.scm.backend.sapling'] },
    });
    try {
      const runtime = fixture.registry;
      const registry = await resolveDefaultScmBackendRegistry({ pluginRuntimeRegistry: runtime });
      expect(registry.listBackends().map((backend) => backend.id)).toEqual([
        'happier.scm.backend.git/git',
        'happier.scm.backend.sapling/sapling',
      ]);
      expect([...runtime.activatedPluginIds].sort()).toEqual([
        'happier.scm.backend.git',
        'happier.scm.backend.sapling',
      ]);
      if (!runtime.activatePluginsForValidation) throw new Error('Missing runtime activation validation');
      await expect(runtime.activatePluginsForValidation(['happier.scm.forge.azure-devops'])).resolves.toEqual([]);
    } finally {
      await fixture.dispose();
    }
  });

  it('routes static support through provider-owned grouped capability declarations', async () => {
    await withFirstPartyScmRuntime((registry) => {
      const backends = registry.listBackends();

      expect(backends.map((backend) => ({
        id: backend.id,
        hasGroupedDeclaration: 'declaredCapabilities' in backend,
        flatCapabilities: backend.getCapabilities({
          mode: backend.id === 'happier.scm.backend.git/git' ? '.git' : '.sl',
        }),
      }))).toEqual([
        expect.objectContaining({
          id: 'happier.scm.backend.git/git',
          hasGroupedDeclaration: true,
          flatCapabilities: expect.objectContaining({
            readStatus: true,
            writeCommit: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            readBranches: true,
            changeSetModel: 'index',
            supportedDiffAreas: ['included', 'pending', 'both'],
          }),
        }),
        expect.objectContaining({
          id: 'happier.scm.backend.sapling/sapling',
          hasGroupedDeclaration: true,
          flatCapabilities: expect.objectContaining({
            readStatus: true,
            writeCommit: true,
            writeRemoteFetch: false,
            writeRemotePull: false,
            writeRemotePush: false,
            readBranches: false,
            changeSetModel: 'working-copy',
            supportedDiffAreas: ['pending', 'both'],
          }),
        }),
      ]);
    });
  });

  it('keeps unknown repo mode from exposing full flat backend capabilities', async () => {
    await withFirstPartyScmRuntime((registry) => {
      for (const backend of registry.listBackends()) {
        expect(backend.getCapabilities({ mode: null })).toEqual(expect.objectContaining({
          readStatus: false,
          writeCommit: false,
          writeRemotePush: false,
          worktreeCreate: false,
        }));
      }
    });
  });
});
