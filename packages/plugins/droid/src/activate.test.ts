import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('activate', () => {
  it('reexports the activation compiled by its canonical public plugin definition', async () => {
    expect(Object.keys(PLUGIN_MANIFEST.contributes).sort()).toEqual([
      'agents',
      'connectedAccountDescriptors',
      'resources',
      'systemTools',
      'ui',
    ]);
    expect(await import('./manifest.js')).toEqual(expect.objectContaining({
      DROID_PLUGIN: expect.objectContaining({ manifest: PLUGIN_MANIFEST, activate }),
    }));
  });

  it('binds the Droid ACP launch leaf', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const registration = activation.registration('agents', 'droid');
      expect(registration?.factory).toBeTypeOf('function');
      expect(registration?.sessionRunnerFactory).toMatchObject({ module: './agent/runtime/factory', export: 'createDroidAgentRuntime' });
      expect(registration).not.toHaveProperty('cliSessionCommand');
    } finally {
      await activation.dispose();
    }
  });
});
