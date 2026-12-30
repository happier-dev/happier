import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
  GROK_CONNECTED_ACCOUNT_SERVICE, KIMI_CODE_API_BASE_ENV, KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_SELECTED_CODE_API_KEY_ENV, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, OPENAI_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_SELECTED_API_KEY_ENV, XAI_SELECTED_API_KEY_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { parse as parseToml } from 'smol-toml';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import type { ApiClient } from '@/api/api';
import { bindHostedSessionWorkingDirectory, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

import { prepareFxConnectedAccount } from '../../../../../packages/plugins/fx/src/agent/auth/connectedAccount';
import { FX_PLUGIN } from '../../../../../packages/plugins/fx/src/manifest';
import { GROK_CONNECTED_ACCOUNT_MODE_ENV } from '../../../../../packages/plugins/grok/src/connectedAccounts/service';
import { activate as activateGrok, PLUGIN_MANIFEST as grokManifest } from '../../../../../packages/plugins/grok/src/manifest';
import { prepareProviderLaunch } from '../lifecycle/prepareLaunch';
import { createProviderLaunchResourceScope } from '../lifecycle/resourceScope';
import { projectSelectedProviderSnapshot } from '../settings/read';
import { createRuntimeProviderSpawnAuthorizationAttempt } from './authorize';
import catalogFixture from './providerKeyReplacement.fixture.json';
import { createProviderRedactionLease } from './redaction';
import { ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

const catalog = ProviderConnectionsCatalogV1Schema.parse(catalogFixture.initial.catalog);
const gateway = catalog.connections[0]!;
const modelId = catalog.manualModelsByConnectionId[gateway.id]![0]!.id;
const providerKey = 'chosen-provider-fixture-key';
const providerKeyRef = catalog.secretBindingsByConnectionId[gateway.id]!.account!.apiKey!;
const { connectionTombstones: _, ...selectedCatalog } = catalog;
const snapshot = projectSelectedProviderSnapshot({
  machineId: 'machine-a', revision: catalogFixture.initial.revision, catalog: selectedCatalog,
  credentials: [{ ref: providerKeyRef, value: providerKey }],
}, { scopeKey: 'fixture-account', ownerAccountId: catalogFixture.ownerAccountId, withoutAccountSignIn: false });
const accountKey = 'connected-account-fixture-key';

let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  const sources = [
    { agentId: 'fx', manifest: FX_PLUGIN.manifest, activate: FX_PLUGIN.activate,
      factory: 'createFxAgentRuntime', externalSessions: 'fxExternalSessionsContribution' },
    { agentId: 'grok', manifest: grokManifest, activate: activateGrok,
      factory: 'createGrokAgentRuntime', externalSessions: 'grokExternalSessionsContribution' },
  ];
  runtime = await createAuthoredAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    plugins: await Promise.all(sources.map(async ({ agentId, manifest, activate, factory, externalSessions }) => {
      const assets = Object.fromEntries(await Promise.all((manifest.contributes.resources ?? []).flatMap(resource =>
        resource.kind === 'asset' && typeof resource.path === 'string'
          ? [readFile(join(import.meta.dirname, '../../../../../packages/plugins', agentId, resource.path))
            .then(contents => [resource.path, contents] as const)]
          : [])));
      return { manifest, replaceExisting: true,
        files: { ...assets, '.happier-plugin-build/daemon.js': 'export function activate() {}',
          '.happier-plugin-build/agent/runtime/factory.js': `export function ${factory}() {}
export const ${externalSessions} = {};` },
        instantiateCommittedModule: () => ({ activate }),
      };
    })),
  });
});
afterAll(async () => { await runtime?.dispose(); });

const fxSources = [
  { title: 'Codex', purpose: 'openai-codex', service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE, env: {}, kind: 'oauth' },
  { title: 'OpenAI', purpose: 'openai-api-key', service: OPENAI_CONNECTED_ACCOUNT_SERVICE,
    env: { [OPENAI_SELECTED_API_KEY_ENV]: accountKey }, kind: 'token' },
  { title: 'Kimi', purpose: 'kimi-api-key', service: KIMI_CONNECTED_ACCOUNT_SERVICE,
    env: { [KIMI_SELECTED_CODE_API_KEY_ENV]: accountKey, [KIMI_CODE_API_BASE_ENV]: 'https://account.test/v1' }, kind: 'token' },
  { title: 'xAI', purpose: 'xai-api-key', service: GROK_CONNECTED_ACCOUNT_SERVICE,
    env: { [XAI_SELECTED_API_KEY_ENV]: accountKey }, kind: 'token' },
] as const;
const grokSource = { title: 'xAI', purpose: 'primary', service: GROK_CONNECTED_ACCOUNT_SERVICE,
  env: { [GROK_CONNECTED_ACCOUNT_MODE_ENV]: 'api-key' }, kind: 'token' } as const;

async function observeLaunch(agentId: 'fx' | 'grok', source: (typeof fxSources)[number] | typeof grokSource, useProvider: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'provider-account-launch-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const resources = createProviderLaunchResourceScope();
  onTestFinished(() => resources.release());
  const redaction = createProviderRedactionLease({ values: [] });
  onTestFinished(() => redaction.close());
  const home = join(root, 'home');
  await mkdir(home);
  const processEnv = { HOME: home, USERPROFILE: home, HAPPIER_GROK_NATIVE_HOME: join(home, '.grok') };

  const identity = { pluginId: `happier.agent.${agentId}`, localId: agentId };
  const admitted = runtime.registry.contributes.agents.find(agent => agent.identity?.pluginId === identity.pluginId
    && agent.identity.localId === identity.localId);
  if (!admitted) throw new Error(`Missing ${agentId} Agent. Admitted: ${runtime.registry.contributes.agents.map(agent => agent.id).join(', ')}`);
  const effectiveBackendTarget = { kind: 'agent', identity } as const;
  const agentTargetKey = buildBackendTargetKeyV2(effectiveBackendTarget);
  const selection = useProvider ? { v: 1 as const, updatedAt: 1,
    ref: { agentTargetKey, providerConnectionId: gateway.id, modelId } } : undefined;
  const fixture = createForegroundPurposeOwnerFixture({
    consumer: identity, service: source.service, purpose: source.purpose,
    async materializeAccount({ request }) {
      if (request.kind === 'environment') return { kind: 'environment', env: { ...source.env } };
      if (agentId === 'grok' && request.kind === 'files') return { kind: 'files', files: {
        'auth.json': Buffer.from(JSON.stringify({ api_key: accountKey })),
      } };
      throw new Error('Unexpected Account materialization request');
    },
  });
  const account = { service: source.service, accountId: 'selected-account' };
  const connectedServices = { v: 2 as const, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(source.service)]: { source: 'connected' as const, selection: 'profile' as const, profileId: account.accountId },
  } };
  const launch = await prepareProviderLaunch({
    selection, machineId: 'machine-a', agentId: admitted.id, backendTarget: effectiveBackendTarget,
    previousBinding: null, connectedServices, featureEnabled: true,
    resolvePrerequisites: async () => ({ ok: true }),
    createAuthorizationAttempt: input => createRuntimeProviderSpawnAuthorizationAttempt({
      ...input, lease: runtime.lease, getAccountSettingsSnapshot: () => snapshot,
      resolveAddresses: async () => ['1.1.1.1'], materializationBaseDir: join(root, 'provider'),
      sessionGrantedSecrets: new Map([[providerKeyRef, providerKey]]),
    }),
  });
  if (!launch.ok) throw new Error(JSON.stringify(launch.error));
  if (launch.kind !== 'provider' && launch.kind !== 'native') throw new Error('Expected external or native launch');
  if (launch.kind === 'provider') resources.register(launch.attempt.cleanupOnFailure);

  const credentials = { token: 'fixture-account', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
  const api = { getAccountEncryptionMode: async () => 'e2ee' } as unknown as ApiClient;
  const connected = await prepareDaemonConnectedServices({
    options: { directory: root, backendTarget: { kind: 'backend', backendId: admitted.id, sourceKind: 'built_in' },
      modelSelection: selection,
      connectedServices: launch.kind === 'provider' ? launch.connectedServices ?? undefined : connectedServices },
    requestedSessionId: '', normalizedExistingSessionId: '', effectiveResume: '',
    catalogAgentId: admitted.id, credentials, api, processEnv, accountSettingsSnapshot: snapshot,
    activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'accounts'),
    connectedServiceRefreshCoordinator: null, pluginRuntimeRegistry: runtime.registry,
    connectedAccountsOwner: fixture.owner, activatePurposeBindings: fixture.owner.activatePurposeBindings,
    qualifiedConnectedAccountApi: {
      listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service: account.service,
        accounts: [{ ref: account, status: 'connected', authenticationModeId: 'api-key',
          revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
          configurationReady: true, configurationRevision: null, kind: source.kind, expiresAt: null, scopes: [] }],
      }),
      readGroup: async () => { throw new Error('Unexpected Account group lookup'); },
    },
  });
  if (!connected.ok) throw new Error(JSON.stringify(connected.result));
  resources.register(async () => {
    connected.auth?.materializationPurposeLease?.dispose();
    await connected.auth?.cleanupOnExit?.();
  });

  // Real daemon launch projection stops at the process boundary. The FX
  // runner subsequently applies the same native-account preparation as ACP.
  const child = await runInHostedSessionScope({ environment: processEnv }, () => {
    bindHostedSessionWorkingDirectory(root);
    return prepareDaemonSpawnChildEnvironment({
      options: connected.options, resolvedAgentId: admitted.id, effectiveModelSelection: selection,
      admittedAgentCliLaunch: { ok: true }, terminal: undefined, profileEnvironmentVariables: {},
      daemonSpawnHooks: null, pluginRuntimeRegistry: runtime.registry, processEnv,
      connectedServiceAuth: connected.auth, connectedServiceMaterializationIdentity: connected.materializationIdentity,
      providerBindingAttempt: launch.kind === 'provider' ? launch.attempt : null,
      providerAgentTargetKey: launch.kind === 'provider' ? launch.agentTargetKey : null,
      launchResourceScope: resources, providerDiagnosticRedactionLease: redaction,
    });
  });
  if (!child.ok) throw new Error(JSON.stringify(child.result));
  const env = buildSpawnChildProcessEnv({ processEnv, extraEnv: child.extraEnvForChild,
    unsetEnvKeys: child.spawnEnvironment.unsetEnvKeys });
  if (agentId === 'grok') {
    const config = parseToml(await readFile(join(env.GROK_HOME!, 'config.toml'), 'utf8'));
    return { env, config };
  }
  const fx = await prepareFxConnectedAccount({ values: env, unset: [] }, undefined, modelId);
  if (!fx?.values.HOME) throw new Error('Expected FX native launch environment');
  const config: unknown = JSON.parse(await readFile(join(fx.values.HOME, '.fx/settings.json'), 'utf8'));
  return { env: fx.values, config };
}

it.each(fxSources)('launches FX with the chosen Provider and a connected $title account', async (source) => {
  const { env, config } = await observeLaunch('fx', source, true);
  expect(env.FX_PROVIDER).toBe('happier');
  expect(config).toMatchObject({ provider: 'happier', models: { happier: modelId },
    providers: { happier: { protocol: 'openai-responses', base_url: 'https://gateway.test/v1',
      auth: { type: 'bearer', env: 'HAPPIER_FX_PROVIDER_API_KEY' } } } });
  expect(env.HAPPIER_FX_PROVIDER_API_KEY).toBe(providerKey);
});

it('launches FX with its connected OpenAI account when no Provider is selected', async () => {
  const { env, config } = await observeLaunch('fx', fxSources[1], false);
  expect(env.FX_PROVIDER).toBe('happier');
  expect(config).toMatchObject({ models: { happier: modelId },
    providers: { happier: { protocol: 'openai-chat-completions', base_url: 'https://api.openai.com/v1' } } });
  expect(env.HAPPIER_FX_PROVIDER_API_KEY).toBe(accountKey);
});

it('launches Grok with the chosen Provider and without the selected xAI account material', async () => {
  const { env, config } = await observeLaunch('grok', grokSource, true);
  expect(config).toMatchObject({ models: { default: modelId },
    model: { [modelId]: { base_url: 'https://gateway.test/v1', api_backend: 'responses', env_key: 'HAPPIER_GROK_PROVIDER_API_KEY' } } });
  expect(env.HAPPIER_GROK_PROVIDER_API_KEY).toBe(providerKey);
  expect(env[GROK_CONNECTED_ACCOUNT_MODE_ENV]).toBeUndefined();
  await expect(readFile(join(env.GROK_HOME!, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
