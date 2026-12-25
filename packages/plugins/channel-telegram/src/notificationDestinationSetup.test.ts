import { describe, expect, it } from 'vitest';
import { resolveEffectiveInputFields } from '@happier-dev/plugin-sdk/actions';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('notification destination picker admission', () => {
  it('admits the authored search form against the provider role input schema', () => {
    expect(() => parsePluginManifest(PLUGIN_MANIFEST)).not.toThrow();
  });

  it('asks only for the place, never for the connection the picker already supplied', () => {
    const setup = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === 'notifications/setup');
    const hints = setup?.inputHints as Parameters<typeof resolveEffectiveInputFields>[0]['inputHints'];
    // The host draws a schema field nobody declared under a generic name, so the connection stays declared.
    expect(hints?.fields.map(field => field.path)).toEqual(['connectionId', 'query']);
    expect(resolveEffectiveInputFields({ inputHints: hints }, { connectionId: 'connection-1' }).map(field => field.path))
      .toEqual(['query']);
  });
});
