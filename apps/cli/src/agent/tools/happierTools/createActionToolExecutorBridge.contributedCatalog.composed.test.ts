import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

// Filesystem availability is the boundary: keep Triage's artifact unavailable
// while its real declaration, Account selection and Action admission stay live.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
    if (String(args[0]).replaceAll('\\', '/').endsWith('/triage/dist/happier-plugin-ui/ui-artifacts.json')) {
      throw new Error('Fixture Account artifact unavailable');
    }
    return actual.readFileSync(...args);
  } };
});

it.each([false, true])('executes the Account Action returned by Session tool search (daemon-bound=%s)', async daemonBound => {
  const home = await mkdtemp(join(tmpdir(), 'action-tool-catalog-'));
  const app = fastify();
  const { pluginId } = await registerAuthoredAccountActionRelease(app, 'owner');
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: 'http://action-tool-catalog.test' });
  try {
    const executor = createCliActionExecutor({ token: 'fixture',
      credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      happyHomeDir: home, sessionId: 'catalog-session', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ path: '/repo', machineId: 'catalog-machine', workDepth: 0 }),
      serverId: 'action-tool-catalog', serverHttpBaseUrl: 'http://action-tool-catalog.test' });
    const daemon = daemonBound ? await createSessionDaemonAuthorityFixture({ sessionId: 'catalog-session',
      execute: async operation => executor.execute(operation.actionId, operation.input, { surface: operation.surface ?? 'agent' }),
    }) : undefined;
    const sessionExecutor = daemon ? createSessionAccountActionExecutor({
      base: createCliActionExecutor({ token: '', sessionId: 'catalog-session', mode: 'plain', ctx: null,
        // The uncredentialed Machine IPC catalog contains no Account release.
        requestPluginActionExecution: async request => ({ matched: true,
          result: await createActionExecutor(createUnavailableActionTransportDeps()).execute(
            request.actionId, request.input, { surface: request.surface }),
        }),
      }),
      client: { sessionId: 'catalog-session',
        getServerBinding: () => ({ serverId: 'action-tool-catalog', serverUrl: 'http://action-tool-catalog.test' }),
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} }, updateMetadata() {},
        getActiveTurnAdmissionWitness: () => ({ turnId: 'host-turn', inputId: 'host-input', userMessageSeq: 1,
          userMessageSeqs: [1], agentStartCaller: { kind: 'session', sessionId: 'catalog-session', starterDepth: 0, turnDepth: 0 } }),
      },
    }) : executor;
    try {
    for (const surface of ['agent', 'mcp'] as const) {
      const execute = vi.fn(sessionExecutor.execute);
      const bridge = createActionToolExecutorBridge({ surface, executor: { execute }, prepareContributedToolInputAtExecution: true });
      const search = await bridge.executeActionByToolName('action_spec_search', { query: `${pluginId}/actions/echo` }, 'catalog-session');
      expect(search, JSON.stringify(search)).toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([
        expect.objectContaining({ id: `${pluginId}/actions/echo` }),
      ]) } });
      if (!search.ok) throw new Error('Expected successful discovery');
      const { actionSpecs } = z.object({ actionSpecs: z.array(z.object({ id: z.string() })) }).parse(search.result);
      execute.mockClear();
      const execution = await bridge.executeActionByToolName('action_execute', {
        actionId: actionSpecs.find(action => action.id === `${pluginId}/actions/echo`)!.id,
        input: { key: surface },
      }, 'catalog-session');
      expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: { key: surface, surface } });
      expect(execute.mock.calls.map(([id]) => id)).toEqual([`${pluginId}/actions/echo`]);
    }
    } finally { await daemon?.close(); }
  } finally { restore(); await app.close(); await rm(home, { recursive: true, force: true }); }
});

it('reads a bundled Account Action from the catalog that advertised it despite a different Machine development declaration', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bundled-action-tool-catalog-'));
  const pluginId = 'happier.triage';
  const localId = 'entries/resolve-resource-v1';
  const id = `${pluginId}/actions/${localId}`;
  const declaration = loadCurrentBundledPluginLocatorResult({ pluginIds: [pluginId] }).loadedPlugins
    .find(plugin => plugin.pluginId === pluginId);
  if (!declaration) throw new Error('Missing bundled Triage declaration');
  const pluginRoot = join(home, 'triage-development');
  await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
  await writeFile(join(pluginRoot, '.happier-plugin/plugin.json'), JSON.stringify({ ...declaration.manifest,
    contributes: { ...declaration.manifest.contributes,
      actions: declaration.manifest.contributes.actions.filter(action => action.id !== localId) } }));
  await writeFile(join(pluginRoot, '.happier-plugin/daemon.js'), 'export function activate() {}');
  await seedCurrentLocalPathPluginFixture({ happyHomeDir: home, pluginRoot, pluginId,
    manifestVersion: declaration.manifest.version, devWatch: true });
  const app = fastify();
  await registerAuthoredAccountActionRelease(app, 'owner', { includeBundledPluginIds: [pluginId] });
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: 'http://bundled-action-tool-catalog.test' });
  try {
    const machineCatalog = createActionExecutor(createUnavailableActionTransportDeps());
    const executor = createCliActionExecutor({ token: 'fixture',
      credentials: { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' },
      happyHomeDir: home, sessionId: 'catalog-session', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ path: '/repo', machineId: 'catalog-machine', workDepth: 0 }),
      serverId: 'bundled-action-tool-catalog', serverHttpBaseUrl: 'http://bundled-action-tool-catalog.test',
      // Only daemon IPC is replaced. Its catalog has no matching Machine Action;
      // preserve the real metadata owner's typed unknown_action refusal.
      requestPluginActionExecution: async request => request.actionId === 'action.spec.get'
        ? { matched: true, result: await machineCatalog.execute('action.spec.get', request.input, { surface: request.surface }) }
        : { matched: false },
    });
    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor });
    expect(await bridge.executeActionByToolName('action_spec_search', { query: id }, 'catalog-session'))
      .toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([expect.objectContaining({ id })]) } });
    expect(await bridge.executeActionByToolName('action_spec_get', { id }, 'catalog-session'))
      .toMatchObject({ ok: true, result: { actionSpec: { id } } });
    // Execution must reach Account custody and preserve its typed load cause,
    // rather than reinterpret the Machine catalog's absence as unknown_action.
    const result = await bridge.executeActionByToolName('action_execute', { actionId: id,
      input: { v: 1, resource: { kind: 'issue', url: 'https://github.com/example/repo/issues/1' } } }, 'catalog-session');
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false,
      errorCode: 'plugin_account_execution_artifact_unavailable',
      effectAttempted: false,
      details: {
        name: 'PluginError',
        code: 'plugin_account_execution_artifact_unavailable',
        message: expect.stringMatching(/Update Happier/),
        actionHandlerInvocation: 'notStarted',
      },
    });
  } finally { restore(); await app.close(); await rm(home, { recursive: true, force: true }); }
});
