import { describe, expect, it } from 'vitest';

import { PluginContributesV2Schema } from './v2.js';

const search = {
  id: 'media/search',
  title: 'Search photos',
  scopes: ['global'],
  surfaces: ['ui'],
  placementBindings: [],
  dangerLevel: 'safe',
  execution: { target: 'daemon' },
};
const acquire = { ...search, id: 'media/acquire', title: 'Acquire photo' };
const source = { id: 'photos', kinds: ['photo'], search: search.id, acquire: acquire.id };

describe('mediaSource contribution admission', () => {
  it('admits a source with same-plugin search and acquire Actions alongside declarative registries', () => {
    const control = PluginContributesV2Schema.parse({ actions: [search, acquire] });
    expect(control.actions).toHaveLength(2);
    const contributed = PluginContributesV2Schema.safeParse({
      actions: [search, acquire],
      mediaSource: [source],
    });
    expect(contributed.success).toBe(true);
    expect(contributed.success && 'mediaSource' in contributed.data && contributed.data.mediaSource).toEqual([source]);
    expect(control.registrySources).toEqual([]);
  });

  it('refuses a source whose acquire role points outside its own declared Actions', () => {
    expect(PluginContributesV2Schema.safeParse({
      actions: [search, acquire],
      mediaSource: [{ ...source, acquire: 'foreign.plugin/media/acquire' }],
    }).success).toBe(false);
  });
});
