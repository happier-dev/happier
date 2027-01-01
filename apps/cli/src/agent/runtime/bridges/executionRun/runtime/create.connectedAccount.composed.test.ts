import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

// The daemon's control route is another process; it answers with the chosen account's values.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';

import { findCatalogEntry } from '@/agent/catalog/registry';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { configuration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';
import type { PreparedExecutionRunProviderLaunch } from './providerLaunch';

/** Real: the Agent plugins' account declarations and the Run's launch preparation. The Agent itself is the boundary. */
let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude', 'happier.agent.kimi'] } });
}, 120_000);
afterAll(async () => { await plugins?.dispose(); });
afterEach(() => { vi.unstubAllEnvs(); });

/** What the daemon opened for a model that was picked from another account. */
const pickedModel = { providerBinding: { v: 1, source: { kind: 'connected_account' }, model: { id: 'picked-model' } },
  environment: { ANTHROPIC_BASE_URL: 'https://picked.example.test', ANTHROPIC_AUTH_TOKEN: 'picked-key' }, unsetEnvKeys: [],
  additionalRedactionValues: [], sanitizeDiagnosticText: (value: string) => value, revalidateBeforeCommit: async () => ({ ok: true }),
  cleanupOnExit: null } as unknown as PreparedExecutionRunProviderLaunch;

async function openRun(agentId: 'claude' | 'codex', modelId?: string, picked?: PreparedExecutionRunProviderLaunch) {
  daemon.prepare.mockReset().mockImplementation(async input => ({ ok: true, result: { activationId: 'activation',
    producedConnectedAccountPurposes: ['kimi-code-api-key'], connectedServicesBindings: input.connectedServices,
    env: { KIMI_API_KEY: 'chosen-key', KIMI_CODE_ANTHROPIC_BASE_URL: 'https://kimi.example.test/anthropic',
      KIMI_CODE_BASE_URL: 'https://kimi.example.test/v1' } } }) as never);
  let opened: CreateCliExecutionRunBackendParams | undefined;
  const stopped = new Error('Stopped at the Agent boundary');
  const resolution = { backendId: agentId, agentId, provenance: 'first_party', backend: { id: agentId, agentId },
    agent: { id: agentId, provenance: 'first_party', catalogEntry: findCatalogEntry(agentId) },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      opened = options;
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
    'happier.agent.kimi/kimi-code': { source: 'connected', selection: 'profile', profileId: 'chosen' } } };
  const run = createExecutionRunRuntime({ launchAuthority: 'installed_account', cwd: configuration.happyHomeDir, scope: 'detached',
    runId: `run-${agentId}`, backendId: agentId, permissionMode: 'default', ...(modelId ? { modelId } : {}),
    connectedServices,
    ...(picked ? { backendTarget: { kind: 'builtInAgent', agentId },
      modelSelection: { source: 'connected_account', purpose: { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' },
        endpointTemplateId: 'messages', agentTargetKey: `agent:happier.agent.${agentId}/${agentId}`, modelId: 'picked-model' },
      resolveAccountSettingsSnapshot: Object.assign(async () => null, { admittedAccountScopeKey: 'account:owner' }),
      providerLaunch: { prepareLaunch: async () => ({ ...picked, connectedServices }) } } : {}),
    start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
    engineRegistry: { resolveForBackendId: async () => resolution,
      contributions: picked ? plugins.registry.contributes : { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  const failure: unknown = await run.provisionRuntime().then(() => null, error => error);
  return { failure, started: failure instanceof Error && failure.message === stopped.message, purposes: opened?.runnerConnectedAccountPurposes,
    materialization: opened?.runnerConnectedAccountMaterialization,
    environment: opened && buildLaunchEnvironment(opened)?.values };
}

it("starts a Claude Run on the chosen account's address with that account's key", async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'ambient-key');
  expect(await openRun('claude', 'kimi-model')).toMatchObject({ started: true, purposes: ['kimi-code-api-key'], environment: {
    ANTHROPIC_BASE_URL: 'https://kimi.example.test/anthropic', ANTHROPIC_API_KEY: 'chosen-key' } });
});

it('keeps the address and key of a model picked from another account', async () => {
  const { started, environment } = await openRun('claude', undefined, pickedModel);
  expect(started).toBe(true);
  expect(environment).toMatchObject({ ANTHROPIC_BASE_URL: 'https://picked.example.test', ANTHROPIC_AUTH_TOKEN: 'picked-key' });
});

it("starts a Codex Run on the chosen account's address with that account's key", async () => {
  const { started, purposes, environment, materialization } = await openRun('codex', 'kimi-model');
  expect(started).toBe(true);
  expect(purposes).toEqual(['kimi-code-api-key']);
  expect(environment?.KIMI_API_KEY === 'chosen-key').toBe(true);
  expect(materialization).toMatchObject({ v: 1, kind: 'engineConfig' });
  if (materialization?.kind !== 'engineConfig') throw new Error('Missing Codex engine configuration');
  const { config, modelProvider } = materialization.engineConfig;
  expect(config).toMatchObject({
    [`model_providers.${modelProvider}`]: { base_url: 'https://kimi.example.test/v1', env_key: 'KIMI_API_KEY' },
  });
});

// Kimi names no default model for another Agent.
it.each(['claude', 'codex'] as const)('asks for a model when a %s Run on such an account has none', async agentId => {
  expect((await openRun(agentId)).failure).toMatchObject({ message: expect.stringMatching(/^Choose a model/) });
});
