import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createPluginStateStore } from '@/plugins/store/state.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';

import { executePluginDevLoopAction } from './actions';

describe('executePluginDevLoopAction cancellation', () => {
  it('forwards the canonical Action cancellation signal into daemon reload control', async () => {
    await withTempDir('happier-plugin-reload-', async happyHomeDir => {
      const controller = new AbortController();
      const pluginId = 'acme.author';
      const sourceRoot = join(happyHomeDir, 'source');
      await createPluginStateStore({ happyHomeDir }).write({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
          [pluginId]: {
            source: {
              kind: 'path', locator: sourceRoot, resolvedPath: sourceRoot,
              manifestPath: join(sourceRoot, '.happier-plugin', 'plugin.json'),
              trustPolicy: 'prompt', installPolicy: 'link', devWatch: true,
            },
            compatibility: { status: 'compatible', diagnostics: [] },
            install: { mode: 'link', manifestVersion: '1.0.0' },
            state: { enabled: true },
          },
        },
      });
      const controlPluginDevelopment = vi.fn(async () => ({
        kind: 'status' as const,
        status: { roots: [], plugins: [] },
      }));

      await expect(executePluginDevLoopAction({
        actionId: 'plugins.reload',
        input: { pluginId },
        happyHomeDir,
        context: { signal: controller.signal },
      }, { controlPluginDevelopment })).resolves.toMatchObject({
        ok: true,
        kind: 'plugins_reload',
      });

      expect(controlPluginDevelopment).toHaveBeenCalledWith({ kind: 'reload', rootPath: sourceRoot },
        { signal: controller.signal });
    });
  });

  it('registers an explicit development root through daemon control', async () => {
    const controlPluginDevelopment = vi.fn(async () => ({
      kind: 'status' as const,
      status: { roots: [], plugins: [] },
    }));

    await expect(executePluginDevLoopAction({
      actionId: 'plugins.dev.submit',
      input: {
        projectRoot: '/plugins/acme.author',
        sdkRegistryOrigin: 'https://registry.example.test',
      },
    }, { controlPluginDevelopment })).resolves.toMatchObject({
      ok: true,
      kind: 'plugins_dev_submit',
    });

    expect(controlPluginDevelopment).toHaveBeenCalledWith({
      kind: 'registerExplicit',
      rootPath: '/plugins/acme.author',
      sdkRegistryOrigin: 'https://registry.example.test',
    }, {});
  });
});
