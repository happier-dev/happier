import { describe, expect, it } from 'vitest';

import {
  CODEX_ACP_DEP_ID,
  BUILT_IN_INSTALLABLE_CONTRIBUTIONS,
  GH_DEP_ID,
  GH_GITHUB_REPO,
  GH_INSTALLABLE_DESCRIPTOR,
  INSTALLABLES_CATALOG,
  INSTALLABLE_KEYS,
} from './index.js';
import * as installables from './index.js';

function createManagedPypiWheelDescriptor(key = 'pypi-wheel-tool') {
  return installables.InstallableDependencyDescriptorSchema.parse({
    id: key,
    key,
    kind: 'dep',
    version: '1',
    capabilityId: `dep.${key}`,
    display: {
      name: 'PyPI Wheel Tool',
    },
    description: 'Runtime tool contributed through a PyPI wheel asset',
    source: {
      kind: 'managed_pypi_wheel_asset',
      distribution: 'google-antigravity',
      versionSpecifier: '>=0.1.3,<0.2.0',
      assetPathByPlatform: {
        'darwin-arm64': 'google/antigravity/bin/localharness',
      },
      executable: true,
      installConsent: 'host_managed_required',
      autoUpdateMode: 'auto',
    },
    binary: {
      commands: ['localharness'],
      systemFirst: false,
      managedFallback: true,
    },
    defaultPolicy: {
      autoInstallWhenNeeded: false,
      autoUpdateMode: 'auto',
    },
    consent: {
      install: 'required',
      update: 'required',
    },
  });
}

describe('installables catalog', () => {
  it.each([
    ['local-embeddings', 'happier-memory-runtime'],
    ['local-voice-runtime', 'happier-voice-runtime'],
    ['difftastic', 'happier-difftastic'],
  ])('exposes %s through the verified first-party runtime owner', (key, componentId) => {
    const entry = BUILT_IN_INSTALLABLE_CONTRIBUTIONS.find((value) => value.descriptor.key === key);
    expect(entry?.descriptor).toMatchObject({
      capabilityId: `dep.${key}`,
      source: { kind: 'first_party_runtime', componentId },
      defaultPolicy: { autoInstallWhenNeeded: true, autoUpdateMode: 'off' },
    });
    expect(installables.InstallableSourceSchema.safeParse({ kind: 'first_party_runtime', componentId: 'happier-cli' }).success).toBe(false);
  });

  it('does not register provider-owned Codex ACP as a protocol/core built-in', () => {
    expect(BUILT_IN_INSTALLABLE_CONTRIBUTIONS.map((entry) => [
      entry.owner.ownerId,
      entry.descriptor.key,
    ])).not.toContainEqual(['happier.core', INSTALLABLE_KEYS.CODEX_ACP]);
  });

  it('does not export provider-owned Codex ACP descriptor policy from protocol', () => {
    expect(Object.prototype.hasOwnProperty.call(installables, 'CODEX_ACP_INSTALLABLE_DESCRIPTOR')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(installables, 'CODEX_ACP_DIST_TAG')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(installables, 'isCuratedFirstPartyInstallableOwner')).toBe(false);
  });

  it('has unique keys', () => {
    const keys = INSTALLABLES_CATALOG.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('has unique capability ids', () => {
    const ids = INSTALLABLES_CATALOG.map((e) => e.capabilityId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('registers gh as an optional generic installable dependency', () => {
    const ghCatalogEntry = INSTALLABLES_CATALOG.find((entry) => entry.key === INSTALLABLE_KEYS.GH);

    expect(ghCatalogEntry).toEqual(expect.objectContaining({
      key: INSTALLABLE_KEYS.GH,
      kind: 'dep',
      capabilityId: GH_DEP_ID,
      sourceKind: 'github_release_binary',
      defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
      experimental: false,
    }));
    expect(GH_INSTALLABLE_DESCRIPTOR).toEqual(expect.objectContaining({
      key: INSTALLABLE_KEYS.GH,
      kind: 'dep',
      capabilityId: GH_DEP_ID,
      description: expect.stringMatching(/github cli/i),
      source: { kind: 'github_release_binary', repo: GH_GITHUB_REPO, distTag: 'latest' },
      binary: expect.objectContaining({
        commands: ['gh'],
        systemFirst: true,
        managedFallback: true,
      }),
      consent: {
        install: 'required',
        update: 'required',
      },
    }));
    expect(GH_GITHUB_REPO).toBe('cli/cli');
  });

  it('projects contribution-owned installable presentation metadata for neutral hosts', () => {
    const projected = installables.projectInstallableContribution({
      owner: {
        provenance: 'external_plugin',
        ownerId: 'acme.installables',
        pluginId: 'acme.installables',
      },
      descriptor: GH_INSTALLABLE_DESCRIPTOR,
    });

    expect(projected).toEqual(expect.objectContaining({
      pluginId: 'acme.installables',
      description: GH_INSTALLABLE_DESCRIPTOR.description,
      ui: GH_INSTALLABLE_DESCRIPTOR.ui,
    }));
  });

  it('keeps GitHub CLI release selection and archive layout with the GH contribution', () => {
    const asset = installables.GH_RUNTIME_INSTALLABLE_POLICY.selectReleaseAsset({
      tag_name: 'v2.74.2',
      assets: [{
        name: 'gh_2.74.2_macOS_arm64.zip',
        browser_download_url: 'https://example.invalid/gh.zip',
      }],
    }, { platform: 'darwin', arch: 'arm64' });

    expect(installables.GH_RUNTIME_INSTALLABLE_POLICY.archiveLayout).toBe('bin_directory');
    expect(asset).toEqual(expect.objectContaining({
      name: 'gh_2.74.2_macOS_arm64.zip',
      version: '2.74.2',
    }));
  });

  it('registers az as an optional system-first Azure DevOps dependency without managed install', () => {
    const azCatalogEntry = INSTALLABLES_CATALOG.find((entry) => entry.key === 'az');
    const azDescriptor = Reflect.get(installables, 'AZ_INSTALLABLE_DESCRIPTOR');

    expect(azCatalogEntry).toEqual(expect.objectContaining({
      key: 'az',
      kind: 'dep',
      capabilityId: 'dep.az',
      sourceKind: 'manual_only',
      defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
      experimental: false,
    }));
    expect(azDescriptor).toEqual(expect.objectContaining({
      key: 'az',
      kind: 'dep',
      capabilityId: 'dep.az',
      description: expect.stringMatching(/azure cli/i),
      source: {
        kind: 'manual_only',
        setupUrl: expect.stringMatching(/^https:\/\/learn\.microsoft\.com\//),
      },
      binary: expect.objectContaining({
        commands: ['az'],
        systemFirst: true,
        managedFallback: false,
      }),
      consent: {
        install: 'required',
        update: 'required',
      },
    }));
  });

  it('exports descriptor schemas for every FD-0041 installable source kind', () => {
    expect(typeof installables.InstallableDependencyDescriptorSchema?.parse).toBe('function');

    const base = {
      id: 'example-tool',
      key: 'example-tool',
      kind: 'dep',
      version: '1',
      capabilityId: 'dep.example-tool',
      display: {
        name: 'Example Tool',
      },
      description: 'Example dependency used by a plugin',
      binary: {
        commands: ['example-tool'],
        systemFirst: true,
      },
      defaultPolicy: {
        autoInstallWhenNeeded: false,
        autoUpdateMode: 'notify',
      },
      consent: {
        install: 'required',
        update: 'required',
      },
    };

    const sourceByKind = {
      github_release_binary: {
        kind: 'github_release_binary',
        repo: 'owner/repo',
        distTag: 'latest',
      },
      managed_package: {
        kind: 'managed_package',
        packageName: '@scope/example-tool',
        packageManager: 'managed_js_runtime',
      },
      vendor_recipe: {
        kind: 'vendor_recipe',
        recipeId: 'example.vendor.recipe',
        commandsPreview: ['brew install example-tool'],
      },
      manual_only: {
        kind: 'manual_only',
        setupUrl: 'https://example.com/setup',
      },
      managed_pypi_wheel_asset: {
        kind: 'managed_pypi_wheel_asset',
        distribution: 'google-antigravity',
        versionSpecifier: '>=0.1.3,<0.2.0',
        assetPathByPlatform: {
          'darwin-arm64': 'google/antigravity/bin/localharness',
          'linux-x64': 'google/antigravity/bin/localharness',
          'linux-arm64': 'google/antigravity/bin/localharness',
          'win32-x64': 'google/antigravity/bin/localharness.exe',
          'win32-arm64': 'google/antigravity/bin/localharness.exe',
        },
        executable: true,
        compatibilityProbe: 'antigravity-localharness-v1',
        installConsent: 'host_managed_required',
        autoUpdateMode: 'auto',
        trustedPublisher: 'Google LLC',
      },
    } as const;

    for (const source of Object.values(sourceByKind)) {
      expect(installables.InstallableDependencyDescriptorSchema.parse({
        ...base,
        source,
      }).source.kind).toBe(source.kind);
    }
  });

  it('accepts shared plugin descriptor base metadata on installable descriptors', () => {
    expect(installables.InstallableDependencyDescriptorSchema.parse({
      id: 'example-tool',
      key: 'example-tool',
      kind: 'dep',
      version: '1',
      capabilityId: 'dep.example-tool',
      displayKey: 'installables.exampleTool.name',
      descriptionKey: 'installables.exampleTool.description',
      groupId: 'developer-tools',
      order: 10,
      capabilityGates: ['scm.installables'],
      permissionGates: ['scm.read'],
      redaction: 'masked',
      hidden: false,
      clearWhenEmpty: 'omit',
      display: {
        name: 'Example Tool',
      },
      description: 'Example dependency used by a plugin',
      source: {
        kind: 'manual_only',
        setupUrl: 'https://example.com/setup',
      },
      binary: {
        commands: ['example-tool'],
        systemFirst: true,
      },
      defaultPolicy: {
        autoInstallWhenNeeded: false,
        autoUpdateMode: 'notify',
      },
      consent: {
        install: 'required',
        update: 'required',
      },
    })).toEqual(expect.objectContaining({
      key: 'example-tool',
      displayKey: 'installables.exampleTool.name',
      capabilityGates: ['scm.installables'],
      clearWhenEmpty: 'omit',
    }));
  });

  it('applies shared plugin descriptor base secret-key validation to installable descriptors', () => {
    expect(installables.InstallableDependencyDescriptorSchema.safeParse({
      id: 'example-tool',
      key: 'example-tool',
      kind: 'dep',
      version: '1',
      capabilityId: 'dep.example-tool',
      display: {
        name: 'Example Tool',
      },
      description: 'Example dependency used by a plugin',
      source: {
        kind: 'manual_only',
        setupUrl: 'https://example.com/setup',
      },
      binary: {
        commands: ['example-tool'],
        systemFirst: true,
      },
      defaultPolicy: {
        autoInstallWhenNeeded: false,
        autoUpdateMode: 'notify',
      },
      consent: {
        install: 'required',
        update: 'required',
      },
      token: 'must-not-be-inline',
    }).success).toBe(false);
  });

  it('resolves installables with deterministic built-in, bundled, external precedence and diagnostics', () => {
    expect(typeof installables.resolveInstallablesRegistry).toBe('function');

    const builtIn = installables.InstallableDependencyDescriptorSchema.parse({
      id: INSTALLABLE_KEYS.CODEX_ACP,
      key: INSTALLABLE_KEYS.CODEX_ACP,
      kind: 'dep',
      version: '1',
      capabilityId: CODEX_ACP_DEP_ID,
      display: {
        name: 'Codex ACP',
      },
      description: 'Codex ACP dependency',
      source: {
        kind: 'github_release_binary',
        repo: 'zed-industries/codex-acp',
        distTag: 'latest',
      },
      binary: {
        commands: ['codex-acp'],
        systemFirst: true,
      },
      defaultPolicy: {
        autoInstallWhenNeeded: true,
        autoUpdateMode: 'auto',
      },
      consent: {
        install: 'not_required',
        update: 'not_required',
      },
      stability: {
        experimental: true,
      },
    });

    const externalShadow = installables.InstallableDependencyDescriptorSchema.parse({
      ...builtIn,
      display: {
        name: 'Shadow Codex ACP',
      },
    });

    const registry = installables.resolveInstallablesRegistry({
      builtIns: [{
        owner: {
          provenance: 'built_in',
          ownerId: 'happier.core',
        },
        descriptor: builtIn,
      }],
      externalPlugins: [{
        owner: {
          provenance: 'external_plugin',
          ownerId: 'acme.shadow',
          pluginId: 'acme.shadow',
        },
        descriptor: externalShadow,
      }],
    });

    expect(registry.descriptors.map((entry) => entry.descriptor.key)).toEqual([INSTALLABLE_KEYS.CODEX_ACP]);
    expect(registry.descriptorsByKey[INSTALLABLE_KEYS.CODEX_ACP]?.owner.ownerId).toBe('happier.core');
    expect(registry.diagnostics).toEqual([
      expect.objectContaining({
        code: 'installable_duplicate_key',
        disabledOwnerId: 'acme.shadow',
        disabledProvenance: 'external_plugin',
        existingOwnerId: 'happier.core',
        existingProvenance: 'built_in',
        conflictedField: 'key',
      }),
    ]);
  });

  it.each(['constructor', 'toString', '__proto__'])('registers a plugin installable keyed %s and still diagnoses its duplicate', (key) => {
    const descriptor = { ...installables.AZ_INSTALLABLE_DESCRIPTOR, id: key, key, capabilityId: `dep.${key}` };
    const contribution = (ownerId: string) => ({ owner: { provenance: 'external_plugin' as const, ownerId, pluginId: ownerId }, descriptor });
    const registry = installables.resolveInstallablesRegistry({ externalPlugins: [contribution('acme.first'), contribution('acme.second')] });

    expect(registry.descriptors.map((entry) => entry.owner.ownerId)).toEqual(['acme.first']);
    expect(registry.descriptorsByKey[key]?.owner.ownerId).toBe('acme.first');
    expect(registry.descriptorsByCapabilityId[`dep.${key}`]?.owner.ownerId).toBe('acme.first');
    expect(registry.diagnostics).toMatchObject([{ code: 'installable_duplicate_key', disabledOwnerId: 'acme.second', existingOwnerId: 'acme.first' }]);
  });

  it('does not resolve inherited object members as installables', () => {
    const registry = installables.resolveInstallablesRegistry({});
    expect(registry.descriptorsByKey['constructor']).toBeUndefined();
    expect(registry.descriptorsByCapabilityId['constructor']).toBeUndefined();
  });

  it('admits managed PyPI wheel asset descriptors from external plugins', () => {
    const descriptor = createManagedPypiWheelDescriptor('external-pypi-wheel-tool');

    const registry = installables.resolveInstallablesRegistry({
      externalPlugins: [{
        owner: {
          provenance: 'external_plugin',
          ownerId: 'acme.installables',
          pluginId: 'acme.installables',
        },
        descriptor,
      }],
    });

    expect(registry.descriptorsByKey[descriptor.key]?.descriptor).toBe(descriptor);
    expect(registry.diagnostics).toEqual([]);
  });

  it('allows managed PyPI wheel asset descriptors from bundled first-party plugins', () => {
    const descriptor = createManagedPypiWheelDescriptor('first-party-pypi-wheel-tool');

    const registry = installables.resolveInstallablesRegistry({
      bundledFirstPartyPlugins: [{
        owner: {
          provenance: 'bundled_first_party_plugin',
          ownerId: 'happier.antigravity',
          pluginId: 'happier.antigravity',
        },
        descriptor,
      }],
    });

    expect(registry.descriptorsByKey[descriptor.key]?.descriptor).toBe(descriptor);
    expect(registry.diagnostics).toEqual([]);
  });

  it('keeps deterministic conflict handling when an external wheel descriptor shadows a bundled descriptor', () => {
    const descriptor = createManagedPypiWheelDescriptor('conflicted-pypi-wheel-tool');

    const registry = installables.resolveInstallablesRegistry({
      bundledFirstPartyPlugins: [{
        owner: {
          provenance: 'bundled_first_party_plugin',
          ownerId: 'happier.antigravity',
          pluginId: 'happier.antigravity',
        },
        descriptor,
      }],
      externalPlugins: [{
        owner: {
          provenance: 'external_plugin',
          ownerId: 'acme.installables',
          pluginId: 'acme.installables',
        },
        descriptor,
      }],
    });

    expect(registry.descriptorsByKey[descriptor.key]?.owner.ownerId).toBe('happier.antigravity');
    expect(registry.diagnostics).toEqual([
      expect.objectContaining({
        code: 'installable_duplicate_key',
        disabledOwnerId: 'acme.installables',
        existingOwnerId: 'happier.antigravity',
      }),
    ]);
  });

  it('diagnoses same shared-group duplicates when nested descriptor fields differ', () => {
    const builtIn = installables.InstallableDependencyDescriptorSchema.parse({
      id: 'shared-tool',
      key: 'shared-tool',
      kind: 'dep',
      version: '1',
      capabilityId: 'dep.shared-tool',
      display: {
        name: 'Shared Tool',
      },
      description: 'Shared dependency',
      source: {
        kind: 'manual_only',
        setupUrl: 'https://example.com/shared-tool',
      },
      binary: {
        commands: ['shared-tool'],
        systemFirst: true,
      },
      defaultPolicy: {
        autoInstallWhenNeeded: false,
        autoUpdateMode: 'notify',
      },
      consent: {
        install: 'required',
        update: 'required',
      },
    });

    const nestedChange = installables.InstallableDependencyDescriptorSchema.parse({
      ...builtIn,
      display: {
        name: 'Shared Tool Plugin Variant',
      },
    });

    const registry = installables.resolveInstallablesRegistry({
      builtIns: [{
        owner: {
          provenance: 'built_in',
          ownerId: 'happier.core',
          sharedGroupId: 'shared-tool-family',
        },
        descriptor: builtIn,
      }],
      bundledFirstPartyPlugins: [{
        owner: {
          provenance: 'bundled_first_party_plugin',
          ownerId: 'happier.shared-tool-plugin',
          pluginId: 'happier.shared-tool-plugin',
          sharedGroupId: 'shared-tool-family',
        },
        descriptor: nestedChange,
      }],
    });

    expect(registry.diagnostics).toEqual([
      expect.objectContaining({
        code: 'installable_duplicate_key',
        disabledOwnerId: 'happier.shared-tool-plugin',
      }),
    ]);
  });
});
