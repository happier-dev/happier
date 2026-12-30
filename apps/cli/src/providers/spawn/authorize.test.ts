import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { AgentProviderBindingMaterializationV1Schema } from '@happier-dev/protocol/providers/materialization/v1';
import axios from 'axios';
import { logger } from '@/ui/logger';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { CODEBUDDY_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/codebuddy/src/agent/providerBinding/adapter';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildDurableOutboundSessionMessagePayload } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { beginSessionLaunchSecretRedaction } from '@/plugins/runtime/providerBindings/runtimeDiagnosticRedaction';
import { CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/claude/src/agent/providerBinding/adapter';
import { PRINTED_KEY_FORMS, expectSecretMaskedEverywhere, storeWhatAgentRepeats } from '@/agent/runtime/session/transcripts/repeatedSecret.testkit';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FX_STATE_SHARING } from '../../../../../packages/plugins/fx/src/agent/auth/connectedAccount';
import { createManagedRunLaunchFixture } from '../lifecycle/managedRunLaunch.testkit';
import { materializeLeasedAgentProviderBinding, readLeasedAgentProviderNativeHome, prepareLeasedAgentProviderBinding } from '@/plugins/runtime/providerBindings/adapter';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type {
  AgentProviderBindingMaterializationV1,
} from '@happier-dev/protocol';
import {
  ProviderConnectionIdSchema,
  accountSettingsParse,
  DEFAULT_PROVIDER_SETTINGS_V1,
  FeaturesResponseSchema,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
  ProviderCredentialTransportV1Schema,
  SessionModelSelectionV1Schema,
  createProviderErrorV1,
} from '@happier-dev/protocol';

import { prepareProviderSpawnAuthorization, resolveProviderSpawnDefinitiveRejection, type ProviderSpawnAuthorization } from './resolve';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import type { ApiClient } from '@/api/api';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveProviderConnectionForMachine } from '../registry';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import {
  createProviderSpawnAuthorizationAttempt,
  createRuntimeProviderSpawnAuthorizationAttempt,
  filterSuppressedConnectedServiceBindings,
} from './authorize';
import { createAuthoritativeProviderSnapshotReader } from '../lifecycle/currentAccountSettingsSnapshot';
import { createProviderRedactionLease } from './redaction';
import { ProviderOperationAbandonedError } from '../operationLifetime';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readPersistedProviderResumeState } from '../lifecycle/readPersistedResumeSelection';

// Filesystem removal is the teardown boundary; the registered Agent stays real.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

// Count the admitted flow without replacing either canonical decision.
vi.mock('./resolve', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./resolve')>();
  return {
    ...actual,
    resolveProviderSpawnDefinitiveRejection: vi.fn(actual.resolveProviderSpawnDefinitiveRejection),
    prepareProviderSpawnAuthorization: vi.fn(actual.prepareProviderSpawnAuthorization),
  };
});

type ExternalProviderSpawnAuthorization = Extract<
  ProviderSpawnAuthorization,
  { deployment: { kind: 'external' } }
>;

const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
const transport = ProviderCredentialTransportV1Schema.parse({
  id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
  destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
});

function authorization(): ExternalProviderSpawnAuthorization {
  return {
    deployment: { kind: 'external' },
    ticket: {
      connectionId, connectionRevision: 1, machineId: 'machine-a',
      connectionSecurityFingerprint: 'connection-security:v1:one',
      bindingSecurityFingerprint: 'binding-security:v1:one',
      grantFingerprint: 'account-grant:v1:one',
      selectedSecretBindingId: 'secret-a',
      selectedSecretRecordFingerprint: 'saved-secret-record:v1:one',
    },
    bindingSecurityFingerprint: 'binding-security:v1:one',
    observationAuthorizationFingerprint: 'observation-authorization:v1:one',
    binding: {
      v: 1,
      agentTargetKey: 'codex',
      selection: { connectionId, model: { id: 'model-a', name: 'Model A' } },
      contributionKey: 'acme.gateway/gateway',
      endpoint: {
        endpointTemplateId: 'responses', normalizedUrl: 'https://gateway.example/v1',
        protocol: 'openai-responses', publicHeaders: {},
      },
      runtimeCredentialTransport: transport,
      compatibilityFingerprint: 'compatibility:v1:one',
    },
    prepared: { v: 1, materialization: 'engineConfig', adapterBindingKey: 'gateway' },
    support: {
      acceptsProtocols: ['openai-responses'], required: {},
      credentialSupport: { supportsNoAuth: false, apiKeyTransports: [] },
      authIsolation: { suppressConnectedServiceIds: ['openai-codex'], ownedEnvKeys: ['PROVIDER_KEY'] },
      materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
    },
    adapterVersion: 1,
    credentialReference: {
      kind: 'apiKey', secretId: 'secret-a', secretRecordFingerprint: 'saved-secret-record:v1:one',
    },
    sessionBindingMetadata: {
      v: 1,
      connectionId,
      contributionKey: 'acme.gateway/gateway',
      connectionRevision: 1,
      model: { id: 'model-a', name: 'Model A' },
      protocol: 'openai-responses',
      materialization: 'engineConfig',
      adapterBindingKey: 'gateway',
      compatibilityFingerprint: 'compatibility:v1:one',
      bindingSecurityFingerprint: 'binding-security:v1:one',
      displaySnapshot: {
        providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'default',
        connectionDisplayNameMode: 'automatic',
      },
    },
  };
}




describe('provider spawn authorization lifecycle', () => {
  it('launches a requester’s Pi Provider from private Session state without borrowing the custodian’s native home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-pi-requester-provider-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.pi;
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity });
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: [identity.pluginId],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } } });
    onTestFinished(() => runtime.dispose());
    await runtime.registry.activateContributionsOnDemand([{ ...identity, family: 'agents' }]);
    const nativeHome = readLeasedAgentProviderNativeHome({ lease: runtime.lease, agentId: 'pi' });
    const homeKey = nativeHome?.descriptor.nativeHome?.environmentKey;
    if (!nativeHome || !homeKey) throw new Error('Pi activation did not supply its native home');

    const ownerHome = join(root, 'machine-custodian');
    const ownerPiHome = join(ownerHome, '.pi', 'agent');
    await mkdir(join(ownerPiHome, 'sessions'), { recursive: true });
    await writeFile(join(ownerPiHome, 'auth.json'), 'synthetic-custodian-login');
    await writeFile(join(ownerPiHome, 'sessions', 'custodian.jsonl'), 'synthetic-custodian-history');
    const processEnv = { HOME: ownerHome, USERPROFILE: ownerHome, [homeKey]: ownerPiHome,
      OPENAI_API_KEY: 'synthetic-custodian-key', UNKNOWN_VENDOR_TOKEN: 'synthetic-custodian-token' };
    const sessionId = 'different-requester-session';
    const options = { directory: root, existingSessionId: sessionId,
      backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'pi' } as const };
    const connected = await prepareDaemonConnectedServices({
      options, allowNativeAccountCredentials: false, accountSettingsSnapshot: null,
      normalizedExistingSessionId: sessionId, requestedSessionId: '', effectiveResume: '',
      catalogAgentId: 'pi', credentials: { token: 'synthetic-requester', encryption: null },
      api: new Proxy({} as ApiClient, { get() { throw new Error('Unexpected Account credential read'); } }),
      activeServerDir: join(root, 'requester'), connectedServicesMaterializationBaseDir: join(root, 'materialized'),
      connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: runtime.registry,
    });
    if (!connected.ok) throw new Error(JSON.stringify(connected.result));
    const isolatedRoot = connected.auth?.targetMaterializedRoot;
    if (!isolatedRoot) throw new Error('Expected requester native-home materialization');
    await mkdir(join(isolatedRoot, 'sessions'), { recursive: true });
    await writeFile(join(isolatedRoot, 'sessions', 'requester.jsonl'), 'synthetic-requester-history');

    const initial = authorization();
    const prepared = prepareLeasedAgentProviderBinding({ lease: runtime.lease, agentId: 'pi',
      input: { v: 1, agentTargetKey, bindingKey: connectionId } });
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: { ...initial, binding: { ...initial.binding, agentTargetKey },
        sessionBindingMetadata: { ...initial.sessionBindingMetadata, materialization: 'configFile' } },
      nativeHome: { ...nativeHome, sourceEnvironment: processEnv, homeDir: ownerHome },
      materializationBaseDir: join(root, 'requester', 'provider'),
      resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: 'synthetic-requester-key' } }),
      materialize: ({ binding, credential }) => materializeLeasedAgentProviderBinding({
        lease: runtime.lease, agentId: 'pi', prepared, binding, credential,
      }),
    });
    const launchResourceScope = createProviderLaunchResourceScope();
    launchResourceScope.register(attempt.cleanupOnFailure);
    let released = false;
    onTestFinished(async () => { if (!released) await launchResourceScope.release(); });
    const providerDiagnosticRedactionLease = createProviderRedactionLease({ values: [] });
    onTestFinished(() => providerDiagnosticRedactionLease.close());
    const child = await prepareDaemonSpawnChildEnvironment({
      options, resolvedAgentId: 'pi', effectiveModelSelection: undefined, terminal: undefined,
      allowNativeAccountCredentials: false, admittedAgentCliLaunch: { ok: true },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, pluginRuntimeRegistry: runtime.registry, processEnv,
      connectedServiceAuth: connected.auth, connectedServiceMaterializationIdentity: connected.materializationIdentity,
      providerBindingAttempt: attempt, providerAgentTargetKey: agentTargetKey,
      launchResourceScope, providerDiagnosticRedactionLease,
    });
    expect(child, child.ok ? undefined : JSON.stringify(child.result)).toMatchObject({ ok: true });
    if (!child.ok) return;
    const env = buildSpawnChildProcessEnv({ processEnv, extraEnv: child.extraEnvForChild,
      unsetEnvKeys: child.spawnEnvironment.unsetEnvKeys });
    const providerHome = env[homeKey];
    if (!providerHome) throw new Error('Expected Pi Provider native home');
    expect(await realpath(providerHome)).not.toBe(await realpath(isolatedRoot));
    expect(env.HAPPIER_PI_PROVIDER_API_KEY).toBe('synthetic-requester-key');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.UNKNOWN_VENDOR_TOKEN).toBeUndefined();
    expect(await realpath(join(providerHome, 'sessions'))).toBe(await realpath(join(isolatedRoot, 'sessions')));
    expect(await readFile(join(providerHome, 'sessions', 'requester.jsonl'), 'utf8')).toBe('synthetic-requester-history');
    await expect(readFile(join(providerHome, 'sessions', 'custodian.jsonl'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(providerHome, 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(providerHome, 'models.json'), 'utf8')).toContain('model-a');

    await launchResourceScope.release();
    released = true;
    await expect(realpath(providerHome)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(providerHome, 'models.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(isolatedRoot, 'sessions', 'requester.jsonl'), 'utf8')).toBe('synthetic-requester-history');
    expect(await readFile(join(ownerPiHome, 'auth.json'), 'utf8')).toBe('synthetic-custodian-login');
    expect(await readFile(join(ownerPiHome, 'sessions', 'custodian.jsonl'), 'utf8')).toBe('synthetic-custodian-history');
  });

  it('stores CodeBuddy public switch values verbatim and masks the acquired bearer in a Hosted Session', async () => {
    const initial = authorization();
    const prepared = CODEBUDDY_PROVIDER_BINDING_ADAPTER_V1.prepare();
    const bearer = 'synthetic-codebuddy-bearer';
    const protectedValue = 'explicitly-protected-provider-value';
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: {
        ...initial,
        binding: { ...initial.binding, endpoint: { ...initial.binding.endpoint, publicHeaders: { 'x-fixture-feature': 'control-enabled' } } },
        prepared,
      },
      resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: bearer } }),
      materialize: async ({ binding, credential }) => ({
        ...CODEBUDDY_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1, binding, credential, prepared }),
        additionalRedactionValues: [protectedValue],
      }),
      materializationBaseDir: tmpdir(),
    });

    try {
      const result = await attempt.materializeAfterHooks();
      if (!result.ok) throw new Error(result.error.code);
      const environment = Object.fromEntries(result.materialization.providerEnvironmentOverlay.map(entry => [entry.name, entry.value ?? undefined]));
      expect(environment.CODEBUDDY_DISABLE_PRODUCT_CACHE).toBe('1');
      expect(environment.ACC_PRODUCT_CONFIG_V3).toContain(bearer);

      await runAddedHostedSession({ environment, workingDirectory: tmpdir(), end: () => {} }, async () => {
        const registration = beginSessionLaunchSecretRedaction(result.redactionLease.values());
        try {
          const message = `start1end control-enabled ${environment.CODEBUDDY_AUTH_TOKEN}`;
          const durable = (text: string) => buildDurableOutboundSessionMessagePayload({ mode: 'plain', ctx: null }, {
            content: { role: 'agent', content: { type: 'acp', data: { type: 'message', message: text } } },
            sessionId: 'session-codebuddy', localId: 'fixture-local-id',
          }).payload;
          expect(durable(`Bearer ${bearer} ${protectedValue}`)).toMatchObject({
            t: 'plain', v: { content: { data: { message: '[redacted] [redacted]' } } },
          });
          expect(durable(message)).toMatchObject({
            t: 'plain', v: { content: { data: { message } } },
          });
          for (const print of PRINTED_KEY_FORMS) expectSecretMaskedEverywhere(await storeWhatAgentRepeats(print(bearer)), bearer);
        } finally {
          registration.close();
        }
      });
    } finally {
      attempt.cleanupOnFailure();
    }
  });

  it('hides a Provider key given to Claude as x-api-key in its answer, tool output, error and log', async () => {
    const initial = authorization();
    const key = 'synthetic-anthropic-provider-key';
    const connection = { v: 1, agentTargetKey: 'backend:claude:built_in', connectionId } as const;
    const apiKeyTransport = ProviderCredentialTransportV1Schema.parse({ id: 'x-api-key', protocols: ['anthropic'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' } });
    const prepared = CLAUDE_PROVIDER_BINDING_ADAPTER_V1.prepare(connection);
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: { ...initial, prepared, binding: { ...initial.binding, agentTargetKey: connection.agentTargetKey,
        endpoint: { ...initial.binding.endpoint, protocol: 'anthropic' }, runtimeCredentialTransport: apiKeyTransport } },
      resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: key } }),
      materialize: async ({ binding }) => AgentProviderBindingMaterializationV1Schema.parse(await CLAUDE_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1, binding, prepared,
        credential: { kind: 'apiKey', transport: apiKeyTransport, value: key } })),
      materializationBaseDir: tmpdir(),
    });
    try {
      const result = await attempt.materializeAfterHooks();
      if (!result.ok) throw new Error(result.error.code);
      // This Agent does hold the key.
      const environment = Object.fromEntries(result.materialization.providerEnvironmentOverlay.map(entry => [entry.name, entry.value ?? undefined]));
      expect(environment.ANTHROPIC_API_KEY === key).toBe(true);
      await runAddedHostedSession({ environment, workingDirectory: tmpdir(), end: () => {} }, async () => {
        const registration = beginSessionLaunchSecretRedaction(result.redactionLease.values());
        try {
          for (const print of PRINTED_KEY_FORMS) expectSecretMaskedEverywhere(await storeWhatAgentRepeats(print(key)), key);
        } finally {
          registration.close();
        }
      });
    } finally {
      attempt.cleanupOnFailure();
    }
  });

  it('retains native journals when the Session is committed after Provider authorization', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-late-session-'));
    const createAttempt = (sessionId?: string) => createProviderSpawnAuthorizationAttempt({
      initial: authorization(), sessionId,
      resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: 'fixture-secret' } }),
      materialize: async () => ({ v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: '.fx/settings.json', utf8: '{}' }] }),
      materializationBaseDir: join(base, 'materialized'),
      nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING },
        sourceEnvironment: { HOME: join(base, 'native') }, homeDir: base },
    });
    const initial = createAttempt();
    const resumed = createAttempt('committed-session');
    try {
      const first = await initial.materializeAfterHooks('committed-session');
      if (!first.ok) throw new Error(first.error.code);
      const home = first.materialization.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value;
      if (!home) throw new Error('Expected native HOME');
      const journal = join(home, '.fx/sessions/v2/native-session');
      await mkdir(journal, { recursive: true });
      await writeFile(join(journal, 'log.jsonl'), 'failed upstream turn fixture');
      initial.cleanupOnFailure();
      expect(await readFile(join(journal, 'log.jsonl'), 'utf8')).toBe('failed upstream turn fixture');
      const next = await resumed.materializeAfterHooks();
      if (!next.ok) throw new Error(next.error.code);
      expect(next.materialization.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value).toBe(home);
      expect(await readFile(join(journal, 'log.jsonl'), 'utf8')).toBe('failed upstream turn fixture');
    } finally {
      initial.cleanupOnFailure(); resumed.cleanupOnFailure();
      await rm(base, { recursive: true, force: true });
    }
  });
  it('does not latch a pre-adoption retained check and ignores desired Q after exact custody binds', () => {
    let retainedPolicyCurrent = true;
    let exactRetainedRuntimeCurrent = true;
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: () => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      }),
      materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
      materializationBaseDir: '/unused',
      sessionId: 'session-retained-p',
      isRetainedPolicyCurrent: () => retainedPolicyCurrent,
    });

    expect(attempt.isRetainedAuthorizationCurrent({})).toBe(false);
    expect(attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent: () => exactRetainedRuntimeCurrent,
    })).toBe(true);
    expect(attempt.isRetainedAuthorizationCurrent({})).toBe(true);
    expect(exactRetainedRuntimeCurrent).toBe(true);
  });

  it.each([
    {
      label: 'exact runtime release',
      revoke: (state: { exactCurrent: boolean; retainedPolicyCurrent: boolean }) => {
        state.exactCurrent = false;
      },
    },
    {
      label: 'settings, account, grant, trust, or security revocation',
      revoke: (state: { exactCurrent: boolean; retainedPolicyCurrent: boolean }) => {
        state.retainedPolicyCurrent = false;
      },
    },
  ])('never restores retained P after $label', ({ revoke }) => {
    const state = {
      exactCurrent: true,
      retainedPolicyCurrent: true,
    };
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: () => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      }),
      materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
      materializationBaseDir: '/unused',
      sessionId: 'session-retained-p',
      isRetainedPolicyCurrent: () => state.retainedPolicyCurrent,
    });
    const isExactRetainedRuntimeCurrent = () => state.exactCurrent;

    expect(attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent,
    })).toBe(true);

    revoke(state);
    expect(attempt.isRetainedAuthorizationCurrent({})).toBe(false);

    state.exactCurrent = true;
    state.retainedPolicyCurrent = true;
    expect(attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent,
    })).toBe(false);
  });

  it('fails closed and permanently when the exact custody callback throws after binding', () => {
    let shouldThrow = false;
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: () => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      }),
      materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
      materializationBaseDir: '/unused',
      sessionId: 'session-retained-p',
      isRetainedPolicyCurrent: () => true,
    });
    const isExactRetainedRuntimeCurrent = () => {
      if (shouldThrow) throw new Error('custody unavailable');
      return true;
    };

    expect(attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent,
    })).toBe(true);
    shouldThrow = true;
    expect(attempt.isRetainedAuthorizationCurrent({})).toBe(false);
    shouldThrow = false;
    expect(attempt.isRetainedAuthorizationCurrent({
      isExactRetainedRuntimeCurrent,
    })).toBe(false);
  });



  async function createAdmittedSpawnFixture(credentialKind: 'apiKey' | 'none') {
    const pluginId = 'example.spawn-count';
    const contributionKey = `${pluginId}/gateway`;
    const definition = ProviderContributionV1Schema.parse({
      v: 1, id: 'gateway', name: 'Gateway', kind: 'cloud',
      endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl: 'https://gateway.example/v1',
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } }],
      ...(credentialKind === 'apiKey' ? { credential: { kind: 'apiKey', required: true, transports: [transport] } } : {}),
      catalog: { source: 'static', manualModelPolicy: 'allowed', staticModels: [
        { id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' },
      ] },
    });
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { providers: [definition] } }),
        files: { 'daemon.mjs': 'export function activate() {}' } }],
      runtimeOptions: { pluginIds: [pluginId, 'happier.agent.codex'] },
    });
    onTestFinished(() => runtime.dispose());
    const initial = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
      v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
      displayName: 'Gateway', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1,
    }] });
    const connection = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine-a',
      providerSettings: initial, registry: runtime.registry.contributes,
      dnsEvidenceByEndpointUrl: new Map([['https://gateway.example/v1', ['8.8.8.8']]]) });
    expect(connection).toMatchObject({ status: 'resolved' });
    if (connection.status !== 'resolved') throw new Error('Expected external fixture connection');
    const granted = ProviderSettingsV1Schema.parse({ ...initial,
      accountGrants: [{ v: 1, connectionId, confirmedAt: 1,
        connectionSecurityFingerprint: connection.record.connectionSecurityFingerprint }],
      ...(credentialKind === 'apiKey' ? { secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: 'happier:shared-secret:v1:secret-a' } } } } : {}),
    });
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKeyForToken('spawn-count-token'),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(granted).catalog },
    };
    // Home answers the key's row: Fetch reads the features, Axios the row.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(
      FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} }),
    ), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { resources: [{ resourceId: 'secret-a', encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref: 'happier:shared-secret:v1:secret-a', source: 'shared_resource', relationship: 'owner', name: 'Fixture key', kind: 'apiKey',
        ownerAccountId: 'spawn-count-account', revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'secret-a', mode: 'plain',
        content: { v: 1, name: 'Fixture key', kind: 'apiKey', value: 'fixture-key' } }) }] } });
    onTestFinished(() => { vi.restoreAllMocks(); });
    const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
      credentials: { token: 'spawn-count-token', encryption: null }, snapshot, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true });
    return { runtime, snapshot, savedSecretOperationContext };
  }

  it.each(['apiKey', 'none'] as const)('admits and materializes a %s Provider through the real Agent adapter', async (credentialKind) => {
    const { runtime, snapshot, savedSecretOperationContext } = await createAdmittedSpawnFixture(credentialKind);
    vi.mocked(resolveProviderSpawnDefinitiveRejection).mockClear();
    vi.mocked(prepareProviderSpawnAuthorization).mockClear();
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } }), machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      lease: runtime.lease, getAccountSettingsSnapshot: () => snapshot, savedSecretOperationContext,
      materializationBaseDir: '/unused', sessionId: 'spawn-count', resolveAddresses: async () => ['8.8.8.8'],
    });
    expect(result.ok, result.ok ? undefined : result.error.code).toBe(true);
    if (result.ok) {
      try {
        if (!('materializeAfterHooks' in result.attempt)) throw new Error('Expected external Provider attempt');
        const materialized = await result.attempt.materializeAfterHooks();
        expect(materialized.ok, materialized.ok ? undefined : materialized.error.code).toBe(true);
        if (materialized.ok) expect(materialized.materialization.launchMaterialization.kind).toBe('engineConfig');
      } finally {
        result.attempt.cleanupOnFailure();
      }
    }
    expect(resolveProviderSpawnDefinitiveRejection).toHaveBeenCalledOnce();
    expect(prepareProviderSpawnAuthorization).toHaveBeenCalledOnce();
    if (!result.ok) return;
    const previous = result.attempt.authorization.sessionBindingMetadata;
    for (const modelId of ['model-a', 'model-b', 'freeform-model']) {
      const restored = readPersistedProviderResumeState({ providerBindingV1: previous,
        modelSelectionIntentV1: { v: 1, updatedAt: 2, selection: {
          agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId,
        } },
      });
      if (!restored.selection) throw new Error('Expected persisted Resume intent');
      const resumed = await createRuntimeProviderSpawnAuthorizationAttempt({
        selection: restored.selection, machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
        lease: runtime.lease, getAccountSettingsSnapshot: () => snapshot, savedSecretOperationContext,
        materializationBaseDir: '/unused', sessionId: 'spawn-count', resolveAddresses: async () => ['8.8.8.8'],
      });
      expect(resumed.ok, `${credentialKind}/${modelId}: ${resumed.ok ? '' : resumed.error.code}`).toBe(true);
      if (!resumed.ok) continue;
      try {
        const next = resumed.attempt.authorization.sessionBindingMetadata;
        expect(next.model?.id).toBe(modelId);
        if (!('materializeAfterHooks' in resumed.attempt)) throw new Error('Expected external Resume Provider attempt');
        const materialized = await resumed.attempt.materializeAfterHooks();
        expect(materialized.ok, materialized.ok ? undefined : materialized.error.code).toBe(true);
        if (materialized.ok) expect(materialized.materialization.launchMaterialization.kind).toBe('engineConfig');
      } finally {
        resumed.attempt.cleanupOnFailure();
      }
    }
  });

  it('lets an admitted launch finish across an Account switch and never materializes the old Account secret after it', async () => {
    const { runtime, snapshot, savedSecretOperationContext } = await createAdmittedSpawnFixture('apiKey');
    let current: ActiveAccountSettingsSnapshot = snapshot;
    const admit = () => createRuntimeProviderSpawnAuthorizationAttempt({
      selection: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } }), machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      lease: runtime.lease, getAccountSettingsSnapshot: () => current, savedSecretOperationContext,
      materializationBaseDir: '/unused', sessionId: 'account-switch', resolveAddresses: async () => ['8.8.8.8'],
    });
    const otherAccount: ActiveAccountSettingsSnapshot = { ...snapshot, scopeKey: 'other-account' };

    // Admitted work finishes: an Account switch after materialization does not abort the launch.
    const finishing = await admit();
    if (!finishing.ok || !('materializeAfterHooks' in finishing.attempt)) throw new Error('Expected admitted external attempt');
    try {
      await expect(finishing.attempt.materializeAfterHooks()).resolves.toMatchObject({ ok: true });
      current = otherAccount;
      await expect(finishing.attempt.revalidateBeforeEffect()).resolves.toEqual({ ok: true });
      await expect(finishing.attempt.revalidateBeforeCommit()).resolves.toEqual({ ok: true });
    } finally { finishing.attempt.cleanupOnFailure(); }

    // Cross-person negative: once another Account is active, the admitted Account's secret is not acquired.
    current = snapshot;
    const switched = await admit();
    if (!switched.ok || !('materializeAfterHooks' in switched.attempt)) throw new Error('Expected admitted external attempt');
    try {
      current = otherAccount;
      await expect(switched.attempt.materializeAfterHooks()).resolves.toEqual({ ok: false,
        error: expect.objectContaining({ code: 'provider_authorization_changed' }) });
    } finally { switched.attempt.cleanupOnFailure(); }

    // The local cancel signal still stops an admitted launch.
    current = snapshot;
    const controller = new AbortController();
    const cancelled = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
      } }), machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      lease: runtime.lease, getAccountSettingsSnapshot: () => current, savedSecretOperationContext, signal: controller.signal,
      materializationBaseDir: '/unused', sessionId: 'account-switch-cancel', resolveAddresses: async () => ['8.8.8.8'],
    });
    if (!cancelled.ok) throw new Error(cancelled.error.code);
    try {
      controller.abort();
      await expect(cancelled.attempt.revalidateBeforeCommit()).rejects.toBeInstanceOf(ProviderOperationAbandonedError);
    } finally { cancelled.attempt.cleanupOnFailure(); }
  });

  it('rejects a missing Provider connection before Agent activation', async () => {
    const pluginId = 'happier.agent.codex';
    const getAccountSettingsSnapshot = vi.fn(() => ({
      source: 'network' as const,
      settings: {} as ActiveAccountSettingsSnapshot['settings'],
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
    }) as ActiveAccountSettingsSnapshot);
    const activateContributionsOnDemand = vi.fn(async () => [{
      pluginId,
      diagnostics: [{
        code: 'plugin_activation_failed',
        message: 'fixture activation details must not escape',
      }],
    }]);
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: SessionModelSelectionV1Schema.parse({
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'backend:codex:built_in',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      }),
      machineId: 'machine-a',
      agentTargetKey: 'backend:codex:built_in',
      agentId: 'codex',
      lease: {
        source: 'active',
        durableRevision: -1,
        release: async () => undefined,
        registry: {
          activatedPluginIds: new Set(),
          contributes: {
            agentDefinitionsById: new Map([['codex', {
              pluginId,
              identity: { pluginId, localId: 'codex' },
            }]]),
          },
          activateContributionsOnDemand,
        } as never,
      },
      getAccountSettingsSnapshot,
      materializationBaseDir: '/unused',
      sessionId: 'session-activation-failure',
    });

    expect(result).toMatchObject({ ok: false });
    expect(getAccountSettingsSnapshot).toHaveBeenCalledOnce();
    expect(activateContributionsOnDemand).not.toHaveBeenCalled();
  });

  it('does not relabel diagnostics from an active Agent plugin as activation failure', async () => {
    const pluginId = 'happier.agent.codex';
    const getAccountSettingsSnapshot = vi.fn(() => null);
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: SessionModelSelectionV1Schema.parse({
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'backend:codex:built_in',
          providerConnectionId: connectionId,
          modelId: 'model-a',
        },
      }),
      machineId: 'machine-a',
      agentTargetKey: 'backend:codex:built_in',
      agentId: 'codex',
      lease: {
        source: 'active',
        durableRevision: -1,
        release: async () => undefined,
        registry: {
          activatedPluginIds: new Set([pluginId]),
          contributes: {
            agentDefinitionsById: new Map([['codex', {
              pluginId,
              identity: { pluginId, localId: 'codex' },
            }]]),
          },
          activateContributionsOnDemand: async () => [{
            pluginId,
            diagnostics: [{
              code: 'plugin_activation_advisory',
              message: 'fixture advisory',
            }],
          }],
        } as never,
      },
      getAccountSettingsSnapshot,
      materializationBaseDir: '/unused',
      sessionId: 'session-active-advisory',
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'provider_connection_not_found' },
    });
    expect(getAccountSettingsSnapshot).toHaveBeenCalledOnce();
  });

  it('filters only selected-intake native auth services and leaves unrelated services intact', () => {
    expect(filterSuppressedConnectedServiceBindings({
      bindings: { v: 2, bindingsByServiceId: {
        'acme.agent/native-auth': { source: 'connected', selection: 'profile', profileId: 'selected' },
        'other.agent/native-auth': { source: 'connected', selection: 'profile', profileId: 'unrelated' },
      } },
      suppressConnectedServiceIds: ['acme.agent/native-auth'],
    })).toEqual({ bindings: { v: 2, bindingsByServiceId: {
      'other.agent/native-auth': { source: 'connected', selection: 'profile', profileId: 'unrelated' },
    } }, suppressedServiceIds: ['acme.agent/native-auth'] });
    expect(filterSuppressedConnectedServiceBindings({
      bindings: {
        v: 2,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'codex-work' },
          'acme.external/accounts': { source: 'connected', selection: 'profile', profileId: 'external-work' },
        },
      },
      suppressConnectedServiceIds: ['openai-codex'],
    })).toEqual({
      bindings: {
        v: 2,
        bindingsByServiceId: {
          'acme.external/accounts': { source: 'connected', selection: 'profile', profileId: 'external-work' },
        },
      },
      suppressedServiceIds: ['openai-codex'],
    });
    expect(filterSuppressedConnectedServiceBindings({
      bindings: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'codex-work' },
      } },
      suppressConnectedServiceIds: ['openai-codex'],
    })).toEqual({ bindings: null, suppressedServiceIds: ['openai-codex'] });
    // An empty caller selection was not cleared by Provider authority and
    // must retain its existing distinct Account-defaulting semantics.
    expect(filterSuppressedConnectedServiceBindings({
      bindings: { v: 2, bindingsByServiceId: {} }, suppressConnectedServiceIds: ['openai-codex'],
    })).toEqual({ bindings: { v: 2, bindingsByServiceId: {} }, suppressedServiceIds: [] });
  });

  it('uses its admitted authorization and materializes credentials once', async () => {
    const events: string[] = [];
    const materialization: AgentProviderBindingMaterializationV1 = {
      v: 1, kind: 'engineConfig',
      env: [{ name: 'PROVIDER_KEY', value: 'secret-value', source: 'provider' }],
      engineConfig: { provider: 'gateway' },
    };
    const resolveCredential = vi.fn(() => {
      events.push('decrypt');
      return { ok: true as const, credential: { kind: 'apiKey' as const, value: 'secret-value' } };
    });
    const materialize = vi.fn(async () => {
      events.push('materialize');
      return materialization;
    });
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential,
      materialize,
      materializationBaseDir: '/unused',
      sessionId: 'session-a',
    });

    const late = await attempt.materializeAfterHooks();
    expect(late.ok).toBe(true);
    expect(events).toEqual(['decrypt', 'materialize']);
    expect(await attempt.revalidateBeforeCommit()).toEqual({ ok: true });
    expect(events).toEqual(['decrypt', 'materialize']);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(resolveCredential).toHaveBeenCalledTimes(1);
    attempt.cleanupOnFailure();
  });

  it('registers raw and rendered credentials before materialization', async () => {
    const base = authorization();
    const initial: ExternalProviderSpawnAuthorization = {
      ...base,
      binding: {
        ...base.binding,
        endpoint: {
          ...base.binding.endpoint,
          publicHeaders: {
            'x-tenant': 'public-tenant-value',
            'x-routing': 'public-routing-value',
          },
        },
      },
    };
    const observedValues: string[][] = [];
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial,
      resolveCredential: () => ({ ok: true as const, credential: { kind: 'apiKey' as const, value: 'secret-value' } }),
      materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
      materializationBaseDir: '/unused',
      sessionId: 'session-redaction',
      createRedactionLease: ({ values }) => {
        observedValues.push([...values]);
        return createProviderRedactionLease({ values });
      },
    });

    await expect(attempt.materializeAfterHooks()).resolves.toMatchObject({ ok: true });
    expect(observedValues).toEqual([['secret-value', 'Bearer secret-value']]);
    attempt.cleanupOnFailure();
  });

  it('accepts an empty public header without weakening the redaction lease empty-secret invariant', async () => {
    const base = authorization();
    const initial: ExternalProviderSpawnAuthorization = {
      ...base,
      binding: {
        ...base.binding,
        endpoint: {
          ...base.binding.endpoint,
          publicHeaders: { 'x-optional-routing': '' },
        },
      },
    };
    const materialize = vi.fn(async (): Promise<AgentProviderBindingMaterializationV1> => ({
      v: 1,
      kind: 'spawnEnv',
      env: [],
    }));
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial,
      resolveCredential: () => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      }),
      materialize,
      materializationBaseDir: '/unused',
      sessionId: 'session-empty-public-header',
    });

    await expect(attempt.materializeAfterHooks()).resolves.toMatchObject({ ok: true });
    expect(materialize).toHaveBeenCalledTimes(1);
    attempt.cleanupOnFailure();
  });

  it('keeps captured authorization when only the connection revision changes', async () => {
    const makeSnapshot = (settingsVersion: number, connectionRevision: number): ActiveAccountSettingsSnapshot => ({
      source: 'network',
      settings: { connectionRevision } as never,
      settingsVersion,
      loadedAtMs: settingsVersion,
      settingsSecretsReadKeys: [],
      scopeKey: 'account-a',
    });
    const initialSnapshot = makeSnapshot(1, 1);
    let currentSnapshot: ActiveAccountSettingsSnapshot | null = initialSnapshot;
    const readSnapshot = createAuthoritativeProviderSnapshotReader({
      initial: initialSnapshot,
      mode: 'live',
      readCurrent: () => currentSnapshot,
    });
    const resolveAuthorization = (): ExternalProviderSpawnAuthorization => {
      const base = authorization();
      const snapshot = readSnapshot();
      if (!snapshot) throw new Error('authoritative settings unavailable');
      const connectionRevision = (snapshot.settings as unknown as { connectionRevision: number }).connectionRevision;
      return { ...base, ticket: { ...base.ticket, connectionRevision } };
    };
    const close = vi.fn();
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: resolveAuthorization(),
      resolveCredential: () => ({ ok: true as const, credential: { kind: 'apiKey' as const, value: 'secret-value' } }),
      materialize: async () => ({ v: 1, kind: 'spawnEnv', env: [] }),
      materializationBaseDir: '/unused',
      sessionId: 'session-settings-revalidation',
      createRedactionLease: ({ values }) => createProviderRedactionLease({ values, onClose: close }),
    });

    await expect(attempt.materializeAfterHooks()).resolves.toMatchObject({ ok: true });
    currentSnapshot = makeSnapshot(2, 2);
    await expect(attempt.revalidateBeforeCommit()).resolves.toEqual({ ok: true });
    expect(close).not.toHaveBeenCalled();
    attempt.cleanupOnFailure();
    expect(close).toHaveBeenCalledTimes(1);
    expect(attempt.takeCleanupOnExit()).toBeNull();
  });

  it('maps a late secret-store/decryption exception to a stable provider refusal', async () => {
    const materialize = vi.fn(async (): Promise<AgentProviderBindingMaterializationV1> => ({
      v: 1,
      kind: 'engineConfig',
      env: [],
      engineConfig: {},
    }));
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: vi.fn(() => {
        throw new Error('encrypted envelope parser detail must not escape');
      }),
      materialize,
      materializationBaseDir: '/unused',
      sessionId: 'session-secret-error',
    });

    await expect(attempt.materializeAfterHooks()).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'provider_secret_missing',
        failureCause: { errorClass: 'Error', errorCode: null },
        connectionId: 'pc_gateway',
        machineId: 'machine-a',
      },
    });
    expect(materialize).not.toHaveBeenCalled();
    attempt.cleanupOnFailure();
  });

  it('preserves a typed adapter/materialization provider refusal instead of relabeling it as continuity drift', async () => {
    const adapterError = createProviderErrorV1('provider_credential_transport_unavailable', {
      connectionId,
      machineId: 'machine-a',
    });
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: vi.fn(() => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      })),
      materialize: vi.fn(async () => { throw adapterError; }),
      materializationBaseDir: '/unused',
      sessionId: 'session-adapter-error',
    });

    await expect(attempt.materializeAfterHooks()).resolves.toEqual({ ok: false, error: adapterError });
    attempt.cleanupOnFailure();
  });

  it('labels an untyped materialization exception as a stable materialization failure', async () => {
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: vi.fn(() => ({
        ok: true as const,
        credential: { kind: 'apiKey' as const, value: 'secret-value' },
      })),
      materialize: vi.fn(async () => {
        throw new Error('adapter internals and secret-value must not escape');
      }),
      materializationBaseDir: '/unused',
      sessionId: 'session-materialization-error',
    });

    const failure = await attempt.materializeAfterHooks();
    expect(failure).toMatchObject({
      ok: false,
      error: {
        code: 'provider_materialization_failed',
        failureCause: { errorClass: 'Error', errorCode: null },
        connectionId,
        machineId: 'machine-a',
        retryable: false,
        action: 'review_connection',
      },
    });
    // Nothing about the connection failed, so nobody is sent to review it.
    if (failure.ok) throw new Error('Expected a refusal');
    expect(describeProviderRefusalV1(failure.error)).toMatch(/reinstall Happier/);
    expect(describeProviderRefusalV1(failure.error)).not.toContain('Review the Provider connection');
    attempt.cleanupOnFailure();
  });
});


it('retains the real Agent materialization failure when redaction teardown also fails', async () => {
  const fixture = await createManagedRunLaunchFixture({ materializationUrl: 'http://127.0.0.1:0' });
  onTestFinished(() => fixture.cleanup());
  const registered = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId: fixture.agentId });
  if (!registered) throw new Error('Missing admitted fixture Agent adapter');
  const initial: ExternalProviderSpawnAuthorization = { ...authorization(),
    binding: { ...authorization().binding, agentTargetKey: fixture.agentTargetKey },
    prepared: { v: 1, materialization: 'spawnEnv' }, support: registered.support };
  const cleanupError = Object.assign(new Error('private redaction teardown fixture'), { code: 'EBUSY' });
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  onTestFinished(() => diagnostic.mockRestore());
  const attempt = createProviderSpawnAuthorizationAttempt({
    initial,
    resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: 'fixture-private' } }),
    materialize: ({ authorization: admitted, binding, credential }) => materializeLeasedAgentProviderBinding({
      lease: fixture.lease, agentId: fixture.agentId, binding, prepared: admitted.prepared, credential,
    }),
    materializationBaseDir: fixture.happyHomeDir,
    createRedactionLease: ({ values }) => createProviderRedactionLease({ values,
      // The close notification is a caller-owned teardown boundary.
      onClose: () => { throw cleanupError; } }),
  });
  const failure = await attempt.materializeAfterHooks();
  expect(failure).toMatchObject({ ok: false, error: { code: 'provider_materialization_failed',
    failureCause: { errorClass: 'TypeError', errorCode: 'ECONNREFUSED' } } });
  if (failure.ok) throw new Error('Expected a refusal');
  expect(describeProviderRefusalV1(failure.error)).toContain('Review the Provider connection');
  expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
    failureCause: expect.objectContaining({ errorClass: 'Error', errorCode: 'EBUSY' }),
  }));
  expect(JSON.stringify([failure, diagnostic.mock.calls])).not.toContain('fixture-private');
});


it.each(['generation', 'retained'] as const)('reports ordered cleanup failures for a %s Agent materialization', async owner => {
  const fixture = await createManagedRunLaunchFixture({ materializationFiles: [{ relativePath: 'config.json', utf8: '{}' }] });
  onTestFinished(() => fixture.cleanup());
  const registered = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId: fixture.agentId });
  if (!registered) throw new Error('Missing admitted fixture Agent adapter');
  const initial: ExternalProviderSpawnAuthorization = { ...authorization(),
    binding: { ...authorization().binding, agentTargetKey: fixture.agentTargetKey },
    prepared: { v: 1, materialization: 'configFile' }, support: registered.support };
  const physicalError = Object.assign(new Error('private physical cleanup fixture'), { code: 'EACCES' });
  const redactionError = Object.assign(new Error('private redaction cleanup fixture'), { code: 'EBUSY' });
  const order: string[] = [];
  const attempt = createProviderSpawnAuthorizationAttempt({
    initial,
    resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: 'fixture-private' } }),
    materialize: ({ authorization: admitted, binding, credential }) => materializeLeasedAgentProviderBinding({
      lease: fixture.lease, agentId: fixture.agentId, binding, prepared: admitted.prepared, credential,
    }),
    materializationBaseDir: fixture.happyHomeDir,
    createRedactionLease: ({ values }) => createProviderRedactionLease({ values,
      onClose: () => { order.push('redaction'); throw redactionError; } }),
  });
  const materialized = await attempt.materializeAfterHooks();
  expect(materialized.ok).toBe(true);
  if (!materialized.ok || materialized.materialization.launchMaterialization.kind !== 'configFile') throw new Error('Expected real file materialization');
  const root = materialized.materialization.launchMaterialization.rootPath;
  const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(rmSync).mockImplementation((path, options) => {
    if (path === root && options?.recursive) { order.push('physical'); throw physicalError; }
    return actualFs.rmSync(path, options);
  });
  try {
    const cleanup = owner === 'retained' ? attempt.takeCleanupOnExit() : attempt.cleanupOnFailure;
    if (!cleanup) throw new Error('Missing cleanup custody');
    let failure: unknown;
    try { cleanup(); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw failure;
    expect(failure.errors).toEqual([physicalError, redactionError]);
    expect(failure.cause).toBe(physicalError);
    expect(order).toEqual(['physical', 'redaction']);
    expect(projectActionFailureCauseV1(failure)).toMatchObject({ errorClass: 'Error', errorCode: 'EACCES' });
    expect(JSON.stringify(projectActionFailureCauseV1(failure))).not.toContain('private');
  } finally { vi.mocked(rmSync).mockImplementation(actualFs.rmSync); }
});


it('preserves AbortError identity and diagnoses failed materialization teardown', async () => {
  const cancelled = new Error('private cancellation fixture');
  cancelled.name = 'AbortError';
  const cleanupError = Object.assign(new Error('private cancelled cleanup fixture'), { code: 'EBUSY' });
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  onTestFinished(() => diagnostic.mockRestore());
  const attempt = createProviderSpawnAuthorizationAttempt({
    initial: authorization(),
    resolveCredential: () => ({ ok: true, credential: { kind: 'apiKey', value: 'fixture-private' } }),
    materialize: async () => {
      // The real fetch boundary rejects with the caller's cancellation reason.
      const signal = AbortSignal.abort(cancelled) as NonNullable<Parameters<typeof fetch>[1]>['signal'];
      await fetch('http://127.0.0.1:0', { signal });
      return { v: 1, kind: 'spawnEnv', env: [] };
    },
    materializationBaseDir: '/unused',
    createRedactionLease: ({ values }) => createProviderRedactionLease({ values,
      onClose: () => { throw cleanupError; } }),
  });
  await expect(attempt.materializeAfterHooks()).rejects.toBe(cancelled);
  expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
    failureCause: expect.objectContaining({ errorClass: 'Error', errorCode: 'EBUSY' }),
  }));
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private cancelled cleanup fixture');
});
