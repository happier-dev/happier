import { createXaiPortableConnectedAccountRuntime, XAI_CREDENTIAL_KEY } from '../../../../../../packages/plugins/grok/src/connectedAccounts/portableRuntime';
import { buildConnectedServiceCredentialSpawnErrorResult } from '../diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { describe, expect, it, vi } from 'vitest';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey, PluginAgentContributionV2Schema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { projectAgentConnectedAccountLaunchCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/antigravity/src/manifest';
import { antigravityConnectedAccountLaunch } from '../../../../../../packages/plugins/antigravity/src/agent/connectedServices/continuity';
import { antigravityConnectedAccountRuntime } from '../../../../../../packages/plugins/antigravity/src/connectedAccounts/antigravityConnectedAccountRuntime';
import { PLUGIN_MANIFEST as CURSOR_MANIFEST } from '../../../../../../packages/plugins/cursor/src/manifest';
import { CURSOR_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../../packages/plugins/cursor/src/agent/connectedAccount';
import { cursorConnectedAccountRuntime } from '../../../../../../packages/plugins/cursor/src/connectedAccounts/runtime';
import { COPILOT_PLUGIN } from '../../../../../../packages/plugins/copilot/src/manifest';
import { COPILOT_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../../packages/plugins/copilot/src/agent/auth/services/continuity';
import { COPILOT_PREFLIGHT_SESSION_CONTROLS } from '../../../../../../packages/plugins/copilot/src/agent/acp/preflight';
import { createCopilotAgentRuntime } from '../../../../../../packages/plugins/copilot/src/agent/runtime/factory';
import { materializeGithubCredential } from '../../../../../../packages/plugins/scm-github/src/auth/credentialMaterialization';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CODEX_PLUGIN } from '../../../../../../packages/plugins/codex/src/manifest';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { resolveExplicitSpawnScopedEnvironmentFromProcessEnv } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createManagedServiceCredentialFileOwner } from '@/plugins/runtime/invocation/services/managedServiceCredentialFileOwner';
import { GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { geminiConnectedAccountRuntime } from '../../../../../../packages/plugins/gemini/src/connectedAccounts/runtime';
import { PI_PLUGIN } from '../../../../../../packages/plugins/pi/src/manifest';
import { OPENCODE_PLUGIN } from '../../../../../../packages/plugins/opencode/src/manifest';
import { PLUGIN_MANIFEST as QWEN_MANIFEST, activate as activateQwen } from '../../../../../../packages/plugins/qwen/src/manifest';

import {
  materializeQualifiedConnectedAccountLaunchUses,
} from './materializeQualifiedConnectedAccountLaunchUses';

const consumer = Object.freeze({
  pluginId: 'acme.example-agent',
  localId: 'example',
});
const service = Object.freeze({
  pluginId: 'acme.example-auth',
  localId: 'account',
});
const purpose = Object.freeze({ consumer, purpose: 'launch' });
const account = Object.freeze({ service, accountId: 'account-1' });

describe('materializeQualifiedConnectedAccountLaunchUses', () => {
  it.each([
    { agentId: 'pi', plugin: PI_PLUGIN },
    { agentId: 'opencode', plugin: OPENCODE_PLUGIN },
    { agentId: 'qwen', plugin: { manifest: QWEN_MANIFEST, activate: activateQwen } },
  ])('owns Gemini ADC for $agentId while preserving API-key selection', async ({ agentId, plugin }) => {
    const rootDir = await mkdtemp(join(tmpdir(), 'gemini-adc-host-'));
    const activation = await createPluginTestkit({ manifest: plugin.manifest, module: { activate: plugin.activate } });
    const fileKey = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1.fileEnvironmentKey;
    const service = { pluginId: 'happier.agent.gemini', localId: 'gemini-account' };
    const serviceId = buildQualifiedPluginContributionKey(service);
    const identity = { pluginId: plugin.manifest.id, localId: agentId };
    const selected = { service, accountId: 'selected-gemini' };
    const adc = JSON.stringify({ type: 'service_account', client_id: '123', client_email: 'fixture@example.invalid',
      project_id: 'synthetic-project', private_key: 'fixture-only' });
    const credentialFileOwner = createManagedServiceCredentialFileOwner({ rootDir });
    const signal = new AbortController().signal;
    try {
      const { connectedAccountLaunch } = activation.registration('agents', agentId)!;
      const catalogEntry = projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: identity.pluginId, agentId,
        hostAccess: PluginManifestV2Schema.parse(plugin.manifest).hostAccess, connectedAccountLaunch: connectedAccountLaunch!, isCurrent: () => true });
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId,
        contributions: { agentDefinitionsById: new Map([[agentId, {
          identity, catalogEntry, richDefinition: {
            definition: PluginAgentContributionV2Schema.parse(plugin.manifest.contributes.agents?.find(row => row.id === agentId)),
          },
        }]]) },
        bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: selected.accountId } } },
      });
      if (!snapshot) throw new Error('Expected the Agent launch declaration');
      for (const modeId of ['api-key', 'service-account'] as const) {
        const cleanups: (() => void | Promise<void>)[] = [];
        try {
          const launch = await materializeQualifiedConnectedAccountLaunchUses({
            snapshot, signal, credentialFileOwner,
            retainCredentialFileCleanup: cleanup => cleanups.push(() => cleanup.dispose()),
            credentialFileScope: { occurrenceId: 'fixture', pluginId: identity.pluginId,
              contributionQualifiedId: buildQualifiedPluginContributionKey(identity), operationId: 'fixture' },
            connectedAccountsOwner: {
              async getBinding({ purpose }) {
                return { purpose: purpose.purpose, service, account: selected, target: { kind: 'account', displayName: 'Selected' } };
              },
              async materialize({ request, expectedAccount }) {
                expect(expectedAccount).toEqual(selected);
                return await geminiConnectedAccountRuntime.materialize(request, {
                  signal, account: selected, plugin: { id: service.pluginId, version: '0.0.0' },
                  contribution: { id: service.localId, qualifiedId: serviceId }, surface: 'background', invokedAtMs: 1,
                  services: createUnavailablePluginServices(),
                  credentials: { async get(key) { return key === 'apiKey' ? 'fixture-key' : key === 'serviceAccountJson' ? adc : null; } },
                  configuration: { target: { kind: 'account', account: selected, modeId }, revision: 'fixture', values: {}, async getSecret() { return null; } },
                });
              },
            },
          });
          if (modeId === 'api-key') {
            expect(launch.env.GEMINI_API_KEY).toBe('fixture-key');
            expect(launch.env[fileKey]).toBeUndefined();
            expect(launch.unsetEnvKeys).toContain(fileKey);
            expect(cleanups).toHaveLength(0);
          } else {
            const path = launch.env[fileKey];
            expect(await readFile(path, 'utf8')).toBe(adc);
            expect(launch.unsetEnvKeys).not.toContain(fileKey);
            expect(cleanups).toHaveLength(1);
            await cleanups[0]!();
            await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          }
        } finally {
          await Promise.all(cleanups.map(dispose => dispose()));
        }
      }
    } finally {
      await activation.dispose();
      await rm(rootDir, { force: true, recursive: true });
    }
  });

  it('isolates a selected Codex subscription from ambient API keys while preserving explicit Machine login', async () => {
    const activation = await createPluginTestkit({ manifest: CODEX_PLUGIN.manifest, module: { activate: CODEX_PLUGIN.activate } });
    try {
      const identity = { pluginId: CODEX_PLUGIN.manifest.id, localId: 'codex' };
      const agent = activation.registration('agents', 'codex')!;
      const contributions = { agentDefinitionsById: new Map([['codex', {
        identity, richDefinition: { definition: PluginAgentContributionV2Schema.parse(CODEX_PLUGIN.manifest.contributes.agents?.[0]) },
        catalogEntry: projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: identity.pluginId, agentId: 'codex', isCurrent: () => true,
          hostAccess: PluginManifestV2Schema.parse(CODEX_PLUGIN.manifest).hostAccess, connectedAccountLaunch: agent.connectedAccountLaunch! }),
      }]]) };
      const inherited = { OPENAI_API_KEY: 'machine-openai', CODEX_API_KEY: 'machine-codex', PATH: '/bin' };
      for (const source of ['connected', 'native'] as const) {
        const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', contributions,
          bindings: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': source === 'connected'
            ? { source, selection: 'profile', profileId: 'selected-subscription' } : { source } } } });
        if (!snapshot) throw new Error('Codex launch declaration unavailable');
        const prepared = await materializeQualifiedConnectedAccountLaunchUses({ snapshot,
          connectedAccountsOwner: { getBinding: async () => null, materialize: async () => { throw new Error('Native home has already been materialized'); } },
          signal: new AbortController().signal });
        const child = { ...stripUnsetEnvironmentVariables(inherited, prepared.unsetEnvKeys), ...prepared.env, CODEX_HOME: '/selected/home' };
        expect(child).toEqual(source === 'connected' ? { PATH: '/bin', CODEX_HOME: '/selected/home' } : { ...inherited, CODEX_HOME: '/selected/home' });
      }
    } finally { await activation.dispose(); }
  });
  it('retains the authentication cause when an OAuth account cannot produce the required API key', async () => {
    const runtime = createXaiPortableConnectedAccountRuntime();
    const signal = new AbortController().signal;
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] }),
        update: async () => { throw new Error('Launch must not edit preferences'); }, subscribe: () => ({ dispose() {} }) },
      selectTarget: async () => { throw new Error('Launch must not prompt'); },
      resolveTarget: async target => target.kind === 'account' ? { displayName: target.account.accountId, account: target.account } : null,
      materializeAccount: async ({ request }) => runtime.materialize(request, {
        account, plugin: { id: service.pluginId, version: '1.0.0' },
        contribution: { id: service.localId, qualifiedId: buildQualifiedPluginContributionKey(service) },
        surface: 'background', invokedAtMs: 0, services: createUnavailablePluginServices(), signal,
        credentials: { async get(key) {
          expect(key).toBe(XAI_CREDENTIAL_KEY);
          return JSON.stringify({ mode: 'subscription', accessToken: 'fixture-subscription-token' });
        } },
        configuration: { target: { kind: 'account', account, modeId: 'device' }, revision: 'configuration-1', values: {}, async getSecret() { return null; } },
      }),
      projectTargetAccounts: async () => { throw new Error('No account inventory needed'); },
      assertTargetAccountMaterializable: async () => { throw new Error('No account inventory needed'); },
    });
    let failure: unknown;
    try {
      await materializeQualifiedConnectedAccountLaunchUses({ connectedAccountsOwner: owner, signal,
        snapshot: { purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account } }],
          environmentUses: [{ purpose, serviceRefs: [service], environmentKey: 'XAI_API_KEY' }] } });
    } catch (error) { failure = error; }
    const spawn = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'pi', error: failure });
    expect(spawn).toMatchObject({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
      errorDetail: { kind: 'launch_error', code: 'credential_unavailable',
        failureCause: { phase: 'authentication', code: 'credential_unavailable', failureReason: 'authentication_required', retryable: false } } });
    if (!spawn) throw new Error('Expected typed launch refusal');
    const projected = projectSessionSpawnFailure(spawn);
    expect(projected.retryable).toBe(false);
    expect(SessionSpawnLaunchErrorV1Schema.parse('launchError' in projected ? projected.launchError : undefined)).toMatchObject({
      code: 'credential_unavailable', failureCause: { phase: 'authentication', code: 'credential_unavailable' },
    });
    expect(JSON.stringify(spawn)).not.toContain('fixture-subscription-token');
  });


  it('prepares the selected Copilot GitHub environment once for model probing and runtime opening', async () => {
    const manifest = COPILOT_PLUGIN.manifest;
    const agentId = 'copilot';
    const identity = { pluginId: manifest.id, localId: agentId };
    const service = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
    const account = { service, accountId: 'selected-github-account' };
    let acquisitions = 0;
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [{
        purpose: { consumer: identity, purpose: 'github-copilot' }, target: { kind: 'account', account },
      }] }),
        update: async () => { throw new Error('Launch must not edit preferences'); }, subscribe: () => ({ dispose() {} }) },
      selectTarget: async () => { throw new Error('Launch must not prompt'); },
      resolveTarget: async target => target.kind === 'account' ? { displayName: target.account.accountId, account: target.account } : null,
      materializeAccount: async ({ request, signal }) => materializeGithubCredential(request, {
        account, plugin: { id: service.pluginId, version: manifest.version },
        contribution: { id: service.localId, qualifiedId: buildQualifiedPluginContributionKey(service) },
        surface: 'background', invokedAtMs: 0, services: createUnavailablePluginServices(), signal,
        credentials: { async get(key) { expect(key).toBe('token'); acquisitions += 1; return 'gho_fixture-selected'; } },
        configuration: { target: { kind: 'account', account, modeId: 'copilot-token' }, revision: 'configuration-1', values: {}, async getSecret() { return null; } },
      }),
      projectTargetAccounts: async () => { throw new Error('No account inventory needed'); },
      assertTargetAccountMaterializable: async () => { throw new Error('No account inventory needed'); },
    });
    const catalogEntry = projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: identity.pluginId, agentId, isCurrent: () => true,
      hostAccess: PluginManifestV2Schema.parse(manifest).hostAccess, connectedAccountLaunch: COPILOT_CONNECTED_ACCOUNT_LAUNCH });
    const definition = PluginAgentContributionV2Schema.parse(manifest.contributes.agents?.[0]);
    const contributions = { agentDefinitionsById: new Map([[agentId, {
      ...projectManifestAgentContribution({ definition, pluginId: manifest.id, provenance: 'first_party', source: { kind: 'bundled' } }),
      identity, catalogEntry,
    }]]), catalogEntriesById: {} };
    const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId, contributions,
      bindings: { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
        source: 'connected', selection: 'profile', profileId: account.accountId,
      } } } });
    if (!snapshot) throw new Error('Copilot launch declaration unavailable');
    const signal = new AbortController().signal;
    const prepared = await materializeQualifiedConnectedAccountLaunchUses({ connectedAccountsOwner: owner, snapshot, signal });
    const inherited = { GH_TOKEN: 'gho_other', GITHUB_TOKEN: 'github_pat_other', COPILOT_GITHUB_TOKEN: 'gho_native',
      COPILOT_PROVIDERS_CONFIG: '/other/providers.json', COPILOT_PROVIDER_BASE_URL: 'https://other.example',
      COPILOT_PROVIDER_API_KEY: 'other-key', HOME: '/native/home' };
    // Run the prepared credentials through the actual daemon spawn and runner
    // explicit-environment carrier before opening the native plugin.
    const spawned = await resolveSpawnChildEnvironment({ options: { directory: '/workspace' }, resolvedAgentId: agentId,
      pluginRuntimeRegistry: { contributes: contributions, agentRuntimesByAgentId: new Map() } as never,
      profileEnvironmentVariables: { HOME: inherited.HOME }, daemonSpawnHooks: null,
      // Any installed program satisfies the CLI check; it is never started.
      processEnv: { ...inherited, HAPPIER_COPILOT_PATH: process.execPath },
      logDebug() {}, logInfo() {}, logWarn() {},
      connectedServiceAuth: { env: { ...prepared.env }, unsetEnvKeys: prepared.unsetEnvKeys,
        qualifiedPurposeBindingSnapshot: snapshot, cleanupOnFailure: null, cleanupOnExit: null },
    });
    if (!spawned.ok) throw new Error(spawned.errorMessage);
    const childEnvironment = { ...stripUnsetEnvironmentVariables(inherited, spawned.unsetEnvKeys), ...spawned.extraEnvForChild };
    const scoped = resolveExplicitSpawnScopedEnvironmentFromProcessEnv(childEnvironment);
    const launchEnvironment = resolveNativeAgentLaunchEnvironment({ processEnv: childEnvironment,
      environmentVariables: scoped?.env, unsetEnvironmentVariables: scoped?.unsetEnvKeys });
    const probeEnvironment = launchEnvironment.values;
    expect(probeEnvironment).toEqual({ COPILOT_GITHUB_TOKEN: 'gho_fixture-selected', HOME: '/native/home' });
    const unexpectedProbe = async (): Promise<never> => { throw new Error('Copilot reads its models over ACP only'); };
    const models = await COPILOT_PREFLIGHT_SESSION_CONTROLS.probeModels({
      cwd: '/workspace', accountSettings: null, environment: Object.fromEntries(Object.keys(probeEnvironment).map(name => [name, true])), signal,
      runDeclaredSystemToolCommand: unexpectedProbe, probeDeclaredAcpCatalogs: unexpectedProbe, resolveDeclaredSystemTool: unexpectedProbe,
      withDeclaredManagedService: unexpectedProbe, withDeclaredJsonRpcClient: unexpectedProbe,
      // The native ACP process is the host boundary, receiving the same launch preparation.
      async probeDeclaredAcpSessionControls() {
        expect(probeEnvironment.COPILOT_GITHUB_TOKEN).toBe('gho_fixture-selected');
        return { currentModelId: 'native-model', models: [{ modelId: 'native-model', name: 'Native' }], modes: null, configOptions: null };
      },
    }, undefined);
    expect(models).toEqual([expect.objectContaining({ modelId: 'native-model' })]);
    const open = vi.fn(async (_request: unknown) => ({ dispose: async () => {} }));
    const context = { signal, services: { connectedAccounts: {
      getBinding: (purpose: string) => owner.getBinding({ purpose: { consumer: identity, purpose },
        serviceRefs: purpose === 'github-copilot' ? [service] : [{ pluginId: 'happier.agent.codex', localId: 'openai-codex' }], signal }),
      materialize: async () => { throw new Error('Already admitted launch material must not be acquired twice'); },
    } }, protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext;
    const runtime = await createCopilotAgentRuntime({} as never);
    if (!runtime.sessions) throw new Error('Copilot runtime has no Session owner');
    await runtime.sessions.open({ kind: 'create', sessionId: 'copilot-selected', cwd: '/workspace',
      connectedAccounts: [{ purpose: 'github-copilot', account }], launchEnvironment,
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'native-model', updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
    }, context);
    expect(open.mock.calls[0]?.[0]).toMatchObject({ launchEnvironment: { values: probeEnvironment } });
    expect(acquisitions).toBe(1);
  });

  it('delivers a selected Cursor key through the real producer and leaves subsequent native launches unchanged', async () => {
    const agentId = 'cursor';
    const identity = { pluginId: CURSOR_MANIFEST.id, localId: agentId };
    const service = { pluginId: CURSOR_MANIFEST.id, localId: 'cursor-account' };
    const account = { service, accountId: 'selected-cursor-account' };
    let acquisitions = 0;
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }),
        update: async () => { throw new Error('Launch must not edit preferences'); }, subscribe: () => ({ dispose() {} }) },
      selectTarget: async () => { throw new Error('Launch must not prompt'); },
      resolveTarget: async target => target.kind === 'account' ? { displayName: target.account.accountId, account: target.account } : null,
      materializeAccount: async ({ request, signal }) => cursorConnectedAccountRuntime.materialize!(request, {
        account, plugin: { id: service.pluginId, version: CURSOR_MANIFEST.version },
        contribution: { id: service.localId, qualifiedId: buildQualifiedPluginContributionKey(service) },
        surface: 'background', invokedAtMs: 0, services: createUnavailablePluginServices(), signal,
        credentials: { async get(key) {
          if (key !== 'apiKey') return null;
          acquisitions += 1;
          return 'fixture-selected-key';
        } },
        configuration: { target: { kind: 'account', account, modeId: 'api-key' }, revision: 'configuration-1', values: {}, async getSecret() { return null; } },
      }),
      projectTargetAccounts: async () => { throw new Error('No account inventory needed'); },
      assertTargetAccountMaterializable: async () => { throw new Error('No account inventory needed'); },
    });
    const contributions = { agentDefinitionsById: new Map([[agentId, {
      identity, richDefinition: { definition: PluginAgentContributionV2Schema.parse(CURSOR_MANIFEST.contributes.agents?.[0]) },
      catalogEntry: projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: identity.pluginId, agentId, isCurrent: () => true,
        hostAccess: PluginManifestV2Schema.parse(CURSOR_MANIFEST).hostAccess, connectedAccountLaunch: CURSOR_CONNECTED_ACCOUNT_LAUNCH }),
    }]]) };
    const inherited = { CURSOR_API_KEY: 'fixture-native-key', HOME: '/native/home', SHELL: '/bin/zsh' };
    const launch = async (source: 'connected' | 'native') => {
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId, contributions,
        bindings: { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: source === 'connected'
          ? { source, selection: 'profile', profileId: account.accountId } : { source } } } });
      if (!snapshot) throw new Error('Cursor launch declaration unavailable');
      const lease = owner.activatePurposeBindings({
        subject: { kind: 'operation', operationId: `cursor-launch-${source}`, consumer: identity,
          sessionId: 'cursor-session', isCurrent: () => true },
        purposes: snapshot.purposes,
        bindings: snapshot.bindings,
      });
      try {
        const materialized = await materializeQualifiedConnectedAccountLaunchUses({
          connectedAccountsOwner: owner, snapshot, exactPurposeBindingSubjectId: lease.subjectId,
          expectedAccountsByPurposeKey: new Map(snapshot.bindings.flatMap(binding => binding.target.kind === 'account'
            ? [[qualifiedPurposeKey(binding.purpose), binding.target.account] as const] : [])),
          signal: new AbortController().signal,
        });
        return { ...stripUnsetEnvironmentVariables(inherited, materialized.unsetEnvKeys), ...materialized.env };
      } finally { lease.dispose(); }
    };
    expect(await launch('connected')).toEqual({ ...inherited, CURSOR_API_KEY: 'fixture-selected-key' });
    expect(await launch('native')).toEqual(inherited);
    expect(acquisitions).toBe(1);
  });

  it('consumes the Antigravity producer declaration for connected file-token storage while preserving a subsequent native launch', async () => {
    const agentId = 'antigravity';
    const declaration = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.[0]);
    const identity = { pluginId: PLUGIN_MANIFEST.id, localId: agentId };
    const service = { pluginId: PLUGIN_MANIFEST.id, localId: 'antigravity-account' };
    const account = { service, accountId: 'selected-account' };
    const catalogEntry = projectAgentConnectedAccountLaunchCatalogEntry({
      pluginId: identity.pluginId, agentId, isCurrent: () => true,
      hostAccess: PluginManifestV2Schema.parse(PLUGIN_MANIFEST).hostAccess,
      connectedAccountLaunch: antigravityConnectedAccountLaunch,
    });
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [{
          purpose: { consumer: identity, purpose: 'model_upstream' }, target: { kind: 'account', account },
        }] }),
        update: async () => { throw new Error('Launch must not edit Account settings'); },
        subscribe: () => ({ dispose() {} }) },
      selectTarget: async () => { throw new Error('Launch must not prompt'); },
      resolveTarget: async target => target.kind === 'account'
        ? { displayName: target.account.accountId, account: target.account } : null,
      // The host account boundary invokes the genuine provider materializer.
      materializeAccount: async ({ request, signal }) => antigravityConnectedAccountRuntime.materialize(request, {
        account, plugin: { id: service.pluginId, version: PLUGIN_MANIFEST.version },
        contribution: { id: service.localId, qualifiedId: buildQualifiedPluginContributionKey(service) },
        surface: 'background', invokedAtMs: 0, services: createUnavailablePluginServices(),
        signal, credentials: { async get() { return null; } },
        configuration: { target: { kind: 'account', account, modeId: 'oauth-personal' }, revision: 'configuration-1', values: {}, async getSecret() { return null; } },
      }),
      projectTargetAccounts: async () => { throw new Error('No Account listing needed'); },
      assertTargetAccountMaterializable: async () => { throw new Error('No Account listing needed'); },
    });
    const contributions = { agentDefinitionsById: new Map([[agentId, {
      identity, richDefinition: { definition: declaration }, catalogEntry,
    }]]) };
    const inheritedEnvironment = {
      GOOGLE_APPLICATION_CREDENTIALS: '/native/application.json', SHELL: '/bin/zsh',
    };
    const launch = async (source: 'connected' | 'native') => {
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId, contributions, bindings: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(service)]: source === 'connected'
            ? { source, selection: 'profile', profileId: account.accountId } : { source },
        } },
      });
      if (!snapshot) throw new Error('AGY declared launch snapshot unavailable');
      const materialized = await materializeQualifiedConnectedAccountLaunchUses({
        connectedAccountsOwner: owner, snapshot, signal: new AbortController().signal,
      });
      return { ...stripUnsetEnvironmentVariables(inheritedEnvironment, materialized.unsetEnvKeys), ...materialized.env };
    };
    // An inherited cloud credential must not sign in instead of the selected account.
    expect(await launch('connected')).toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', SHELL: '/bin/zsh' });
    expect(await launch('native')).toEqual(inheritedEnvironment);
  });

  it('suppresses only declared keys of a bound purpose and preserves explicit native launch environment', async () => {
    const catalogEntry = projectAgentConnectedAccountLaunchCatalogEntry({
      pluginId: consumer.pluginId,
      agentId: 'acme.example' as never,
      isCurrent: () => true,
      connectedAccountLaunch: {
        environmentUnsetUses: [
          { purpose: 'launch', environmentKey: 'AGY_ACP_CCPA_BASE_URL' },
          { purpose: 'launch', environmentKey: 'AGY_ACP_CCPA_PROJECT' },
          { purpose: 'unbound', environmentKey: 'UNRELATED_NATIVE_VALUE' },
        ],
      },
    });
    const owner = createConnectedAccountPurposeBindingOwner({
      store: {
        read: async () => ({ v: 1, bindings: [] }),
        update: async () => { throw new Error('Launch projection must not edit Account settings'); },
        subscribe: () => ({ dispose() {} }),
      },
      selectTarget: async () => { throw new Error('Launch projection must not prompt'); },
      resolveTarget: async target => target.kind === 'account'
        ? { displayName: target.account.accountId, account: target.account } : null,
      materializeAccount: async () => { throw new Error('Unsetting inherited values needs no credential disclosure'); },
      projectTargetAccounts: async () => { throw new Error('No Account listing needed'); },
      assertTargetAccountMaterializable: async () => { throw new Error('No Account listing needed'); },
    });
    const contributions = { agentDefinitionsById: new Map([['acme.example', {
      identity: consumer,
      richDefinition: { definition: { connectedAccounts: [
        { purpose: 'launch', service }, { purpose: 'unbound', service: { ...service, localId: 'other' } },
      ] } },
      catalogEntry,
    }]]) };
    const materialize = async (source: 'connected' | 'native') => {
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: 'acme.example', contributions,
        bindings: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(service)]: source === 'connected'
            ? { source, selection: 'profile', profileId: account.accountId } : { source },
        } },
      });
      if (!snapshot) throw new Error('Declared Agent launch snapshot unavailable');
      return await materializeQualifiedConnectedAccountLaunchUses({
        connectedAccountsOwner: owner, snapshot, signal: new AbortController().signal,
      });
    };
    expect(await materialize('connected')).toEqual({
      env: {}, unsetEnvKeys: ['AGY_ACP_CCPA_BASE_URL', 'AGY_ACP_CCPA_PROJECT'], producedPurposeKeys: [],
    });
    // A fresh native projection after connected use must not retain purpose-owned removal.
    expect(await materialize('native')).toEqual({ env: {}, unsetEnvKeys: [], producedPurposeKeys: [] });
  });

  it('keeps account selection and credential-file paths in their canonical host owners', async () => {
    const getBinding = vi.fn(async () => ({ account }));
    const materialize = vi.fn(async (input: Readonly<{
      request: Readonly<{ kind: 'environment' | 'files' }>;
    }>) => input.request.kind === 'environment'
      ? { kind: 'environment' as const, env: { EXAMPLE_TOKEN: 'secret' } }
      : { kind: 'files' as const, files: { 'auth.json': new Uint8Array([1, 2, 3]) } });
    const dispose = vi.fn();
    const credentialFileMaterialize = vi.fn(async (input: Readonly<{
      retainCleanup(cleanup: Readonly<{ dispose(): void }>): void;
    }>) => {
      input.retainCleanup({ dispose });
      return {
        pathsByFileId: { '0': '/host-owned/auth.json' },
        dispose,
      };
    });
    const retainedCleanups: Array<Readonly<{ dispose(): void | Promise<void> }>> = [];

    const environment = await materializeQualifiedConnectedAccountLaunchUses({
      connectedAccountsOwner: { getBinding, materialize } as never,
      credentialFileOwner: { materialize: credentialFileMaterialize } as never,
      snapshot: {
        purposes: [purpose],
        bindings: [{ purpose, target: { kind: 'account', account } }],
        environmentUses: [{
          purpose,
          serviceRefs: [service],
          environmentKey: 'EXAMPLE_TOKEN',
        }],
        fileEnvironmentUses: [{
          purpose,
          serviceRefs: [service],
          fileId: 'auth.json',
          environmentKey: 'EXAMPLE_AUTH_FILE',
        }],
      },
      sessionId: 'session-1',
      signal: new AbortController().signal,
      credentialFileScope: {
        occurrenceId: 'generation-1',
        pluginId: consumer.pluginId,
        contributionQualifiedId: 'acme.example-agent/agents/example',
        sessionId: 'session-1',
      },
      retainCredentialFileCleanup(cleanup) {
        retainedCleanups.push(cleanup);
      },
    });

    expect(environment).toEqual({
      env: { EXAMPLE_TOKEN: 'secret', EXAMPLE_AUTH_FILE: '/host-owned/auth.json' },
      unsetEnvKeys: [],
      producedPurposeKeys: [qualifiedPurposeKey(purpose)],
    });
    expect(getBinding).toHaveBeenCalledTimes(1);
    expect(materialize).toHaveBeenCalledTimes(2);
    expect(materialize).toHaveBeenNthCalledWith(1, expect.objectContaining({
      expectedAccount: account,
      request: { kind: 'environment', keys: ['EXAMPLE_TOKEN'] },
    }));
    expect(materialize).toHaveBeenNthCalledWith(2, expect.objectContaining({
      expectedAccount: account,
      request: { kind: 'files', fileIds: ['auth.json'] },
    }));
    expect(credentialFileMaterialize).toHaveBeenCalledWith(expect.objectContaining({
      files: { '0': new Uint8Array([1, 2, 3]) },
    }));
    expect(retainedCleanups).toHaveLength(1);
  });
});
