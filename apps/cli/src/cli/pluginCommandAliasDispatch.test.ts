import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, designActionName } from '../../../../packages/plugins/design/src/actions/designActionIds';
import { designActions } from '../../../../packages/plugins/design/src/actions/designActions';
import { PLUGIN_MANIFEST as designManifest } from '../../../../packages/plugins/design/src/manifest';

import { reloadConfiguration } from '@/configuration';
import * as daemonControl from '@/daemon/controlClient';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalContext';
import { openSessionMcpBoundary } from './commands/sessionMcpBoundary.testkit';
import { dispatchCli } from './dispatch';
import { handlePluginCommandCliCommand } from './pluginCommandContributions';

const envScope = createEnvKeyScope([
  'HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK',
]);
let home: string | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  envScope.restore();
  reloadConfiguration();
  if (home) await removeTempDir(home);
});

it('dispatches an admitted Action alias through the simple CLI handler', async () => {
  home = await createTempDir('happier-action-cli-alias-');
  envScope.patch({
    HAPPIER_HOME_DIR: home,
    // A service-managed caller never starts a daemon. Its transport is the
    // only substituted boundary; ownership and command admission stay real.
    HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
    HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '0',
  });
  reloadConfiguration();

  const pluginRoot = join(home, 'alias-plugin');
  const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
  const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
    id: 'acme.alias-dispatch',
    contributes: { actions: [{
      id: 'add', title: 'Add note', scopes: ['global'], surfaces: ['cli'],
      execution: { target: 'daemon' }, dangerLevel: 'safe',
      inputSchema: {
        type: 'object', properties: { value: { type: 'string' } },
        required: ['value'], additionalProperties: false,
      },
      cli: { path: ['notes', 'add'] },
    }] },
  }));
  await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(pluginRoot, 'daemon.mjs'), 'throw new Error("CLI discovery must not load plugin execution code");\nexport function activate() {}\n');
  await seedCurrentLocalPathPluginFixture({
    happyHomeDir: home, pluginRoot, pluginId: manifest.id, manifestVersion: manifest.version, devWatch: true,
  });

  // This facade is the daemon network boundary; the registry, parsers,
  // availability evaluator and daemon ownership path are not mocked.
  const execute = vi.spyOn(daemonControl, 'requestDaemonPluginActionExecution').mockResolvedValue({
    matched: true, result: { ok: true, result: { stored: 'hello' } },
  });
  const invokeAlias = async (args = ['memo', 'add', '--value', 'hello', '--json']) => {
    const output = captureStdoutJsonOutput<unknown>();
    const previousExitCode = process.exitCode;
    try {
      await handlePluginCommandCliCommand('memo', {
        args,
        rawArgv: ['happier', ...args],
        terminalRuntime: null,
      });
      return output.json();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  };

  // Without the alias producer, the real command path refuses dispatch.
  expect(await invokeAlias()).toMatchObject({
    ok: false, kind: 'plugin_command', error: { code: 'plugin_command_unknown' },
  });
  expect(execute).not.toHaveBeenCalled();

  const aliasedManifest = PluginManifestV2Schema.parse({
    ...manifest,
    contributes: { ...manifest.contributes, actions: manifest.contributes.actions.map(action => ({
      ...action, cli: { path: ['notes', 'add'], aliases: [['memo', 'add']] },
    })) },
  });
  await writeFile(manifestPath, JSON.stringify(aliasedManifest));
  await seedCurrentLocalPathPluginFixture({
    happyHomeDir: home, pluginRoot, pluginId: manifest.id, manifestVersion: manifest.version,
    devWatch: true, replaceExisting: true,
  });

  expect(await invokeAlias()).toMatchObject({
    ok: true, kind: 'plugin_command',
    data: { commandId: 'acme.alias-dispatch/add', actionId: 'acme.alias-dispatch/add', result: { stored: 'hello' } },
  });
  expect(execute.mock.calls).toHaveLength(1);
  expect(execute.mock.calls[0]?.[0]).toEqual({
    actionId: 'acme.alias-dispatch/add', input: { value: 'hello' }, surface: 'cli',
  });
  expect(await invokeAlias(['memo', 'add', '--input', '{}', '--json'])).toMatchObject({
    ok: false, kind: 'plugin_command', error: { code: 'plugin_command_arguments_invalid' },
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

it.runIf(supportsSessionMcpLocalTransport()).each(['daemon', 'session'] as const)(
  'cancels a Design update before saving through the %s',
  async route => {
    home = await createTempDir('happier-design-cli-interrupt-');
    envScope.patch({
      HAPPIER_HOME_DIR: home,
      HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
      HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '0',
    });
    reloadConfiguration();

    const update = designActions[DESIGN_ACTION_IDS.update];
    const declaration = designManifest.contributes.actions?.find(action => action.id === DESIGN_ACTION_IDS.update);
    if (!declaration?.cli) throw new Error('Design update CLI declaration missing');
    const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
      id: DESIGN_PLUGIN_ID, contributes: { actions: [declaration] },
    }));
    const pluginRoot = join(home, 'design-plugin');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(manifest));
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n');
    await seedCurrentLocalPathPluginFixture({
      happyHomeDir: home, pluginRoot, pluginId: manifest.id, manifestVersion: manifest.version, devWatch: true,
    });

    const entered = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const input = {
      ref: { kind: 'artifact', serverId: 'home', artifactId: 'work' },
      expectedRevision: revision, projectKey: 'web',
    };
    const artifact = {
      artifactId: 'work', header: { kind: 'design_work.v1', title: 'Untitled design' },
      revision, access: 'owner', body: '',
    };
    const save = vi.fn(async () => ({ artifactId: 'work', revision }));
    const hold = async (actionId: string, value: unknown, boundarySignal?: AbortSignal) => {
      expect(actionId).toBe(route === 'session' ? designActionName(DESIGN_ACTION_IDS.update) : `${DESIGN_PLUGIN_ID}/${DESIGN_ACTION_IDS.update}`);
      expect(value).toEqual(input);
      const signal = boundarySignal ?? new AbortController().signal;
      const onAbort = () => cancelled.resolve();
      if (signal.aborted) onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      // Only the Home Action service is supplied by the fixture.
      const context = {
        signal, accountScope: { serverId: 'home', accountId: 'person' },
        services: { actions: { async execute(action: string) {
          if (action === 'artifact.update') return await save();
          if (action !== 'artifact.get') throw new Error(`Unexpected Home Action: ${action}`);
          entered.resolve();
          await Promise.race([cancelled.promise, release.promise]);
          signal.throwIfAborted();
          return { artifact };
        } } },
      } as unknown as PluginAccountActionContext;
      try {
        return { ok: true as const, result: await update.run(input, context) };
      } catch (error) {
        if (!signal.aborted) throw error;
        return { ok: false as const, errorCode: 'cancelled' as const, error: 'Cancelled' };
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const execute = vi.spyOn(daemonControl, 'requestDaemonPluginActionExecution')
      .mockImplementation(async (request, options) => ({
        matched: true, result: await hold(request.actionId, request.input, options?.signal),
      }));
    const boundary = route === 'session' ? await openSessionMcpBoundary(false, {
      execute: async (id, value, context) => await hold(id, value, context?.signal),
    }) : null;
    const previousExitCode = process.exitCode;
    const output = captureStdoutJsonOutput<unknown>();
    const args = [...declaration.cli.path, '--input', JSON.stringify(input), '--json'];
    const invocation = dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
    void invocation.catch(() => undefined);
    let atBoundary = false;
    let interrupted = false;
    void entered.promise.then(() => { atBoundary = true; });
    void cancelled.promise.then(() => { interrupted = true; });
    try {
      if (boundary) await vi.waitFor(() => expect(boundary.calls).toContainEqual(expect.objectContaining({
        name: 'action_execute', arguments: expect.objectContaining({ actionId: designActionName(DESIGN_ACTION_IDS.update) }),
      })));
      await vi.waitFor(() => expect(atBoundary).toBe(true));
      process.emit('SIGINT');
      await vi.waitFor(() => expect(interrupted).toBe(true));
      await invocation.catch(() => undefined);
      expect(save).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledTimes(route === 'daemon' ? 1 : 0);
    } finally {
      release.resolve();
      await invocation.catch(() => undefined);
      output.restore();
      process.exitCode = previousExitCode;
      await boundary?.close();
      if (boundary) vi.unstubAllEnvs();
    }
  },
);
