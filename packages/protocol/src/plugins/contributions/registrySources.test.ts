import { describe, expect, it } from 'vitest';
import { createPluginRegistrySourceDescriptorV1 } from '../../registries/registryPluginSourcesV1.js';
import { PluginRegistrySourceContributionV1Schema } from './registrySources.js';

const gitSource = { id: 'team-skills', title: 'Team skills', format: 'git', kinds: ['skill'], url: 'https://github.com/acme/skills' };

describe('registry source declarations', () => {
  it('projects a packaged asset catalog through the same admission path as packaged apps and starters', () => {
    const source = { id: 'illustrations', title: 'Illustrations', format: 'happier-catalog',
      packageContent: { path: 'src/registry/illustrations.json' } };
    for (const kind of ['asset', 'app', 'starter']) {
      const definition = PluginRegistrySourceContributionV1Schema.parse({ ...source, kinds: [kind] });
      expect(createPluginRegistrySourceDescriptorV1({ pluginId: 'happier.design', pluginVersion: '1.0.0',
        occurrenceId: 'installed-design', definition, suppliers: ['machine'] })).toMatchObject({
        id: 'happier.design/illustrations', kinds: [kind],
        packageContent: { path: source.packageContent.path, occurrenceId: 'installed-design' },
      });
    }
    expect(PluginRegistrySourceContributionV1Schema.safeParse({
      ...source, kinds: ['asset'], packageContent: { path: '../illustrations.json' },
    }).success).toBe(false);
  });

  it('admits only credential-free HTTPS descriptors whose kinds belong to their format', () => {
    expect(PluginRegistrySourceContributionV1Schema.parse(gitSource)).toEqual(gitSource);
    expect(PluginRegistrySourceContributionV1Schema.safeParse({ ...gitSource, format: 'happier-catalog', kinds: ['skill', 'plugin'] }).success).toBe(true);
    for (const invalid of [
      { ...gitSource, kinds: ['mcpServer'] }, { ...gitSource, kinds: [] },
      { ...gitSource, ref: '' }, { ...gitSource, url: 'not a URL' },
      { ...gitSource, url: 'http://github.com/acme/skills' }, { ...gitSource, url: 'https://token@github.com/acme/skills' },
      { ...gitSource, url: 'https://acme:secret@github.com/acme/skills' },
      { ...gitSource, token: { secretRef: 'secret' } }, { ...gitSource, npmRegistryProfileId: 'private' },
      { ...gitSource, format: 'skills-sh' }, { ...gitSource, format: 'happier-npm' },
    ]) expect(PluginRegistrySourceContributionV1Schema.safeParse(invalid).success).toBe(false);
  });
});
