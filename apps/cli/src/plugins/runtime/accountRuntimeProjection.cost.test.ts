import { describe, expect, it, vi } from 'vitest';
import * as scmRuntimeRegistry from '@/scm/pluginBackends/runtimeRegistry';
import * as manifestDigest from '@happier-dev/protocol/plugins/manifest/digest';
import * as admission from '@/plugins/projection/registry/normalize/admission';
import { createRuntimeDiagnostics } from './composition/runtimeDiagnostics';
import { projectAccountContributionRegistry } from './accountContributionProjection';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';

describe('Account plugin runtime projection and diagnostics cost', () => {
  it('skips SCM backend registry construction in createRuntimeDiagnostics when no SCM plugin is affected', () => {
    const scmSpy = vi.spyOn(scmRuntimeRegistry, 'createPluginScmBackendRegistryFromRuntimeRegistry');
    try {
      const contributions = getResolvedContributionRegistry();
      createRuntimeDiagnostics({
        contributions,
        activation: {
          activatedPluginIds: new Set<string>(),
          pluginDiagnosticsByPluginId: {},
          scmBackendsById: new Map(),
          scmBackendRegistrations: [],
          envAllowedNamesByPluginId: new Map(),
        } as never,
      });
      expect(scmSpy).toHaveBeenCalledTimes(0);

      // Even when an SCM plugin is already activated, querying diagnostics for a non-SCM plugin
      // (e.g. happier.design during activateContributionsOnDemand) must not rebuild the SCM registry.
      const scmPluginId = contributions.scmBackends?.[0]?.pluginId;
      if (scmPluginId) {
        const withActiveScm = createRuntimeDiagnostics({
          contributions,
          activation: {
            activatedPluginIds: new Set<string>([scmPluginId, 'happier.design']),
            pluginDiagnosticsByPluginId: {},
            scmBackendsById: new Map(),
            scmBackendRegistrations: [],
            envAllowedNamesByPluginId: new Map(),
          } as never,
        });
        const callsAfterInit = scmSpy.mock.calls.length;
        withActiveScm.readCurrentScmBackendDiagnostics(['happier.design']);
        expect(scmSpy.mock.calls.length).toBe(callsAfterInit);
      }
    } finally {
      scmSpy.mockRestore();
    }
  });

  it('caches bundled manifest digests and scoped single-plugin projections across repeated reads', () => {
    const digestSpy = vi.spyOn(manifestDigest, 'computePluginManifestDigestV2');
    try {
      const host = getResolvedContributionRegistry();
      const design = (host.pluginDeclarations ?? []).find((plugin) => plugin.pluginId === 'happier.design');
      expect(design).toBeTruthy();
      const selected = [{ declaration: design!, custodyId: 'custody-design-1' }];
      const first = projectAccountContributionRegistry({ host, accountScopeKey: 'scope-a', selected });
      const callsAfterFirst = digestSpy.mock.calls.length;
      const second = projectAccountContributionRegistry({ host, accountScopeKey: 'scope-a', selected });
      const third = projectAccountContributionRegistry({ host, accountScopeKey: 'scope-b', selected });
      expect(second).toBe(first);
      expect(third.actions.every((action) => action.pluginId === 'happier.design')).toBe(true);
      expect(callsAfterFirst).toBeLessThanOrEqual(1);
      expect(digestSpy.mock.calls.length).toBe(callsAfterFirst);
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('reuses the already-admitted bundled contribution graph regardless of declaration sort order', () => {
    const host = getResolvedContributionRegistry();
    const locator = loadCurrentBundledPluginLocatorResult();
    const sortedSelected = [...locator.loadedPlugins]
      .sort((a, b) => a.pluginId.localeCompare(b.pluginId))
      .map((declaration) => ({ declaration, custodyId: `custody:${declaration.pluginId}` }));
    const admitSpy = vi.spyOn(admission, 'admitPluginContributionGraph');
    try {
      const projected = projectAccountContributionRegistry({ host, accountScopeKey: 'scope-full-sorted', selected: sortedSelected });
      expect(projected.actions.length).toBeGreaterThan(0);
      expect(admitSpy).toHaveBeenCalledTimes(0);
    } finally {
      admitSpy.mockRestore();
    }
  });
});
