import { describe, expect, it } from 'vitest';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('notification destination picker admission', () => {
  it('admits the authored search form against the provider role input schema', () => {
    expect(() => parsePluginManifest(PLUGIN_MANIFEST)).not.toThrow();
  });

  it('asks only for the place, never for the connection the picker already supplied', () => {
    const setup = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === 'notifications/setup');
    expect(setup?.inputHints?.fields.map(field => field.path)).toEqual(['query']);
  });
});
