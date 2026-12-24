import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it } from 'vitest';

import { activate } from './activate.js';
import { createFxAgentRuntime } from './agent/runtime/factory.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('activate', () => {
  it('reexports the activation compiled by its canonical public plugin definition', async () => {
    expect(Object.keys(PLUGIN_MANIFEST.contributes).sort()).toEqual([
      'agents',
      'resources',
      'systemTools',
      'ui',
    ]);
    expect(await import('./manifest.js')).toEqual(expect.objectContaining({
      FX_PLUGIN: expect.objectContaining({ manifest: PLUGIN_MANIFEST, activate }),
    }));
  });

  it('binds one FX runtime for the daemon and the Session runner, and its interactive terminal', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const registration = activation.registration('agents', 'fx');
      expect(registration?.externalSessions).toBeDefined();
      expect(registration?.factory).toBe(createFxAgentRuntime);
      expect(registration?.sessionRunnerFactory).toMatchObject({ export: createFxAgentRuntime.name });
      expect(registration).not.toHaveProperty('cliSessionCommand');
      // The host appends `argv` after the Agent CLI executable it resolved, so
      // the leaf contributes arguments only.
      const runtime = await createFxAgentRuntime({
        plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'fx' },
        signal: new AbortController().signal,
      });
      await expect(runtime.surfaces?.terminal?.resolveLaunch({
        sessionId: 'session', cwd: '/workspace', metadata: {}, modelSelection: null,
      })).resolves.toMatchObject({ argv: [] });
    } finally {
      await activation.dispose();
    }
  });
});
