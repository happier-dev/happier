import axios from 'axios';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, formatSharedSavedSecretRefV1, ProviderConnectionIdSchema, ProviderSettingsV1Schema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { composeProviderSettingsV1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';

const closing: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of closing.splice(0)) await close(); });

/** One Provider address, with the keys and questions that reached it. */
async function openProviderAddress(path: string) {
  const received: { url: string | undefined; authorization: string | undefined; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    received.push({ url: request.url, authorization: request.headers.authorization, body });
    response.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closing.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback Provider');
  return { baseUrl: `http://127.0.0.1:${address.port}${path}`, received };
}

it('continues a stopped Session at the address its connection has now, with the key only there', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
  const resources = createProviderLaunchResourceScope();
  const oldAddress = await openProviderAddress('/old');
  const newAddress = await openProviderAddress('/new');
  const machineId = 'machine-changed-address';
  const connectionId = ProviderConnectionIdSchema.parse('pc_changed_address');
  const modelId = 'local-model';
  const key = 'fixture-key-for-the-new-address';
  const keyRef = formatSharedSavedSecretRefV1('changed-address-key');
  const credentials = { token: 'changed-address-token', encryption: null };
  const homeUrl = 'https://home.test';
  // The Home answers the features and the key's row; every other address is real.
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => String(request instanceof Request ? request.url : request).startsWith(homeUrl)
    ? new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} })),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
    : realFetch(request, init));
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { resources: [{ resourceId: 'changed-address-key', encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref: keyRef, source: 'shared_resource', relationship: 'owner', name: 'Local', kind: 'apiKey', ownerAccountId: 'owner', revision: 1,
      materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'changed-address-key', mode: 'plain',
      content: { v: 1, name: 'Local', kind: 'apiKey', value: key } }) }] } });
  try {
    await runtime.registry.activateContributionsOnDemand([{ pluginId: 'happier.agent.codex', family: 'agents', localId: 'codex' }]);
    /** The connection as its owner saved it, turned on for exactly this address. */
    const connectionAt = (baseUrl: string, revision: number) => {
      const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{ v: 1, id: connectionId, role: 'named', displayName: 'Local', displayNameMode: 'custom',
          revision, createdAt: 1, updatedAt: revision, source: { kind: 'custom', template: normalizeCustomProviderTemplateV1({
            name: 'Local', protocol: 'openai-responses', baseUrl, credentialStyle: 'bearer', catalog: 'manual' }) } }],
        manualModelsByConnectionId: { [connectionId]: [{ id: modelId, name: 'Local model', addedAt: 1 }] },
        secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: keyRef } } },
      });
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: settings,
        registry: runtime.registry.contributes, dnsEvidenceByEndpointUrl: new Map() });
      if (resolved.status !== 'resolved') throw new Error(`Expected a local Provider: ${resolved.status}`);
      return ProviderSettingsV1Schema.parse({ ...settings, machineGrants: [{ v: 1, connectionId, machineId,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolved.record.endpointSetFingerprint, confirmedAt: revision }] });
    };
    const before = connectionAt(oldAddress.baseUrl, 1);
    /** The new address, saved through the Account's own owner by whoever `context` names. */
    const saveNewAddress = async (context: Parameters<ReturnType<typeof createAccountProviderActionExecuteV1>>[1]) => {
      let catalog = splitProviderSettingsV1(before).catalog;
      const saved = await createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 2, readDefinitions: async () => [],
        readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
        writeCatalog: async input => { catalog = input.catalog; return { status: 'updated' }; } })(
        parseProviderActionRequestV1('providers.connections.update', { action: 'update', connectionId, expectedRevision: 1,
          template: normalizeCustomProviderTemplateV1({ name: 'Local', protocol: 'openai-responses', baseUrl: newAddress.baseUrl,
            credentialStyle: 'bearer', catalog: 'manual' }) }), context);
      expect(saved).toMatchObject({ ok: true });
      return composeProviderSettingsV1(catalog, {});
    };
    const after = await saveNewAddress({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    const snapshot = (settings: typeof before): ActiveAccountSettingsSnapshot => ({ source: 'network',
      settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
      providerConnectionsCatalog: { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(settings).catalog } });
    const executable = await writeExecutableShim({ dir: runtime.happyHomeDir,
      fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
      contents: process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : '#!/bin/sh\necho 1.0.0\n' });
    const backendTarget = { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const;
    const options = { directory: runtime.happyHomeDir, machineId, backendTarget };
    const common = { effectiveBackendTarget: backendTarget, catalogAgentId: 'codex' as const,
      modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId } },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null,
      pluginRuntimeLease: { currentRegistry: runtime.registry, acquire: async () => runtime.lease, release: async () => {} },
      launchResourceScope: resources, resolveProvidersFeatureEnabled: () => true, providerRuntimeHomeDir: runtime.happyHomeDir,
      processEnv: { [resolveAgentCliOverrideEnvKey('codex')]: executable } };
    const account = (settings: typeof before) => {
      const accountSettingsSnapshot = snapshot(settings);
      return { accountSettingsSnapshot, savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
        credentials, snapshot: accountSettingsSnapshot, serverHttpBaseUrl: homeUrl, isCurrent: async () => true }) };
    };
    const started = await prepareDaemonProviderLaunch({ ...common, ...account(before), options, persistedProviderBinding: null,
      normalizedExistingSessionId: '' });
    if (!started.ok || !started.attempt) throw new Error(JSON.stringify(started));
    const stopped = started.attempt.authorization.sessionBindingMetadata;
    const continueStopped = (settings: typeof before, reopened: Partial<Parameters<typeof prepareDaemonProviderLaunch>[0]> = {
      options: { ...options, existingSessionId: 'stopped-session' }, normalizedExistingSessionId: 'stopped-session',
    }) => prepareDaemonProviderLaunch({ ...common, options, normalizedExistingSessionId: '', ...reopened,
      persistedProviderBinding: stopped, ...account(settings) });

    // Somebody else's change: the start stops there, before any key is read, until the person turns it on.
    expect(await continueStopped(await saveNewAddress({}))).toMatchObject({
      ok: false, result: { errorDetail: { providerError: { code: 'provider_not_enabled_on_machine' } } } });

    // Another person's stopped Session names itself only in its reopening.
    expect(await continueStopped(after, { options: { ...options,
      scopedSessionReopen: { sessionId: 'stopped-session', waitingMessageId: 'waiting', requestedAt: 1, requester: { homeServerIdentityId: 'home',
        attribution: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } } } } }))
      .toMatchObject({ ok: true, providerSessionId: 'stopped-session' });

    const continued = await continueStopped(after);
    expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true });
    if (!continued.ok || !continued.attempt || !('materializeAfterHooks' in continued.attempt)) throw new Error('Expected the Session to continue');
    const materialized = await continued.attempt.materializeAfterHooks();
    if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
    const launch = materialized.materialization.launchMaterialization;
    if (launch.kind !== 'engineConfig') throw new Error('Expected the configuration Codex starts with');
    // The Agent's place: it asks where, and with what, its own start tells it to.
    const engineConfig = launch.engineConfig as { modelProvider: string; config: Record<string, { base_url: string; env_key: string }> };
    const provider = engineConfig.config[`model_providers.${engineConfig.modelProvider}`]!;
    const agentKey = materialized.materialization.providerEnvironmentOverlay.find(entry => entry.name === provider.env_key)?.value;
    await fetch(`${provider.base_url}/responses`, { method: 'POST',
      headers: { authorization: `Bearer ${agentKey}` }, body: 'the next question' });

    expect(newAddress.received).toEqual([{ url: '/new/responses', authorization: `Bearer ${key}`, body: 'the next question' }]);
    expect(oldAddress.received).toEqual([]);
    expect(JSON.stringify(materialized.materialization)).not.toContain(oldAddress.baseUrl);
  } finally {
    await resources.release();
    await runtime.dispose();
  }
});
