import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { buildAgentProviderLimitDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import { ExternalSessionAgentIdSchema } from '@happier-dev/protocol';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
  resolveExecutablePluginRuntimeRegistry,
  type ResolvedExecutablePluginRuntimeRegistry,
} from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

const acquireAuthoritativePluginRuntimeRegistryLease = vi.hoisted(() => vi.fn());
vi.mock('@/plugins/runtime/reload/runtimeLease', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/plugins/runtime/reload/runtimeLease')>(),
  acquireAuthoritativePluginRuntimeRegistryLease,
}));

import {
  classifyConnectedServiceRuntimeFailureForTarget,
  getConnectedServiceRuntimeAuthAdapter,
  getConnectedServiceStateSharingDescriptor,
  resolveConnectedServiceSwitchContinuity,
  resolveConnectedServiceGenerationApplicationScope,
  resolveConnectedServicePredictiveSoftSwitchCapability,
} from './catalogHooks';
import { evaluatePredictiveSoftSwitchPolicy } from './accountGroups/switching/predictiveSoftSwitchPolicy';
import { serializeConnectedServiceChildSelectionValues } from './connectedServiceChildEnvironment';
import { ConnectedServiceRuntimeRegistry } from './runtimeRegistry/registry';
import { verifyProviderActivityOutcome } from './recovery/verifyProviderActivityOutcome';

async function readAgentSwitchTimings(agent: ResolvedAgentContribution) {
  const purposes = agent.richDefinition?.definition.connectedAccounts ?? [];
  if (purposes.length === 0) return [];
  const agentId = ExternalSessionAgentIdSchema.parse(agent.id);
  const observed = [];
  for (const purpose of purposes) {
    if (!agent.pluginId) throw new Error(`The Agent ${agentId} has no declaring plugin`);
    const serviceId = buildQualifiedPluginContributionKey(
      qualifyPluginContributionReferenceV1(purpose.service, agent.pluginId),
    );
    const capability = await resolveConnectedServicePredictiveSoftSwitchCapability(agentId, {
      serviceId, groupId: 'pool', activeProfileId: 'work', profileId: 'work',
    });
    const timing = capability === 'supported_in_turn' ? 'mid_turn'
      : capability === 'supported' ? 'turn_end' : undefined;
    observed.push({ agentId, purpose: purpose.purpose, declaration: purpose.accountSwitchTiming, timing });
  }
  return observed;
}

describe('connected-service catalog hooks', () => {
  let runtime!: ResolvedExecutablePluginRuntimeRegistry;

  beforeAll(async () => {
    runtime = await resolveExecutablePluginRuntimeRegistry({
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development',
        registeredRootId: `connected-service-catalog-test:${pluginId}`,
        canonicalRoot: rootPath,
        observedRevision: 1,
      }),
    });
    acquireAuthoritativePluginRuntimeRegistryLease.mockImplementation(async () => ({
      registry: runtime,
      source: 'ephemeral',
      durableRevision: runtime.durableRevision ?? -1,
      release: async () => {},
    }));
  });

  afterAll(async () => {
    await runtime?.dispose();
  });

  it('attributes Run quota evidence to the admitted service and leaves plain throttling unbound', async () => {
    const serviceId = 'happier.agent.kimi/kimi-code';
    const selection = {
      kind: 'group', serviceId, activeProfileId: 'work', groupId: 'pool', fallbackProfileId: 'backup',
      generation: 4, policy: null, credentialRevision: 'csr_abcdefghijklmnopqrstuv',
    } as const;
    const registry = new ConnectedServiceRuntimeRegistry();
    const target = registry.registerRunTarget({
      runKey: 'quota-run', pid: 123, agentId: 'kimi',
      connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([selection]),
    });
    const usage = buildAgentProviderLimitDiagnostic({
      message: 'Organization quota exhausted', limitCategory: 'usage_limit', quotaScope: 'organization',
    });
    const rateLimit = buildAgentProviderLimitDiagnostic({
      message: 'Too many requests', limitCategory: 'rate_limit',
    });

    await expect(classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic: usage }))
      .resolves.toMatchObject({
        serviceId, profileId: 'work', groupId: 'pool', groupGeneration: 4,
        expectedCredentialRevision: selection.credentialRevision, quotaScope: 'organization',
      });
    await expect(classifyConnectedServiceRuntimeFailureForTarget({ target, diagnostic: rateLimit }))
      .resolves.toBeNull();

    const tool = { ...selection, serviceId: 'happier.scm.forge.github/github-account' } as const;
    const toolOnly = registry.registerRunTarget({
      runKey: 'tool-only-run', pid: 124, agentId: 'kimi',
      connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([tool]),
    });
    await expect(classifyConnectedServiceRuntimeFailureForTarget({ target: toolOnly, diagnostic: usage })).resolves.toBeNull();

    const multiService = registry.registerRunTarget({
      runKey: 'multi-service-run', pid: 124, agentId: 'kimi',
      connectedServiceSelectionsEnvRaw: serializeConnectedServiceChildSelectionValues([selection, tool]),
    });
    await expect(classifyConnectedServiceRuntimeFailureForTarget({ target: multiService, diagnostic: usage }))
      .resolves.toMatchObject({ serviceId, profileId: 'work', groupId: 'pool' });
  });

  it.each([
    ['codex', 'happier.agent.codex/openai-codex', 'per_session_runtime'],
    ['ohMyPi', 'happier.agent.codex/openai-codex', 'per_session_runtime'],
    ['gemini', 'happier.agent.gemini/gemini-account', 'per_session_runtime'],
    ['pi', 'happier.agent.codex/openai-codex', 'request_time_auth'],
    ['pi', 'happier.agent.claude/claude-subscription', 'request_time_auth'],
    ['pi', 'happier.agent.gemini/gemini-account', 'per_session_runtime'],
    ['claude', 'happier.agent.claude/claude-subscription', 'shared_group_auth_surface'],
  ] as const)('projects %s credential application from runtime auth rather than its native home', async (agentId, serviceId, scope) => {
    const application = await resolveConnectedServiceGenerationApplicationScope(serviceId, agentId);
    expect(application, JSON.stringify(runtime.pluginDiagnosticsByPluginId[`happier.agent.${agentId.toLowerCase()}`])).toEqual({
      status: 'supported', scope, ownerId: agentId,
    });
  });

  it.each([
    ['droid', 'happier.agent.droid/factory-cloud', 'request_time_auth'],
    ['devin', 'happier.agent.devin/devin-cloud-account', 'request_time_auth'],
    ['codex', 'happier.agent.codex/openai-codex', 'per_session_runtime'],
    ['cursor', 'happier.agent.cursor/cursor-account', 'per_session_runtime'],
  ] as const)('applies a changed account of the %s cloud as that cloud reads it', async (agentId, serviceId, scope) => {
    await expect(resolveConnectedServiceGenerationApplicationScope(serviceId, agentId, 'cloud')).resolves.toEqual({
      status: 'supported', scope, ownerId: agentId,
    });
  });

  it.each([
    ['codex', 'happier.agent.codex/openai-codex', 'supported_in_turn'],
    ['codex', 'happier.agent.codex/openai-codex-access-token', 'unsupported'],
    ['codex', 'happier.agent.kimi/kimi-code', 'unsupported'],
    ['codex', 'happier.voice.openai/openai', 'unsupported'],
    ['ohMyPi', 'happier.agent.codex/openai-codex', 'unsupported'],
    ['gemini', 'happier.agent.gemini/gemini-account', 'unsupported'],
    ['pi', 'happier.agent.codex/openai-codex', 'supported'],
    ['claude', 'happier.agent.claude/claude-subscription', 'supported_in_turn'],
  ] as const)('projects %s predictive capability from live auth application rather than materialization', async (agentId, serviceId, expected) => {
    await expect(resolveConnectedServicePredictiveSoftSwitchCapability(agentId, {
      serviceId, groupId: 'pool', activeProfileId: 'work', profileId: 'work',
    })).resolves.toBe(expected);
  });

  it('projects switch timing from the application capability of each catalog Agent purpose', async () => {
    const observed = [];
    for (const agent of runtime.contributes.agents) {
      observed.push(...await readAgentSwitchTimings(agent));
    }
    expect(observed.map(({ agentId }) => agentId)).toEqual(expect.arrayContaining(['codex', 'claude', 'pi']));
    expect(observed.filter(({ declaration, timing }) => declaration !== timing)).toEqual([]);
  });

  it('reads the same switch capability from an admitted external Agent', async () => {
    const pluginId = 'acme.agent.switch-timing';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { agents: [{
          id: 'switch-timing', title: 'Switch Timing', primary: 'sessions', runtime: { kind: 'custom' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          connectedAccounts: [{
            purpose: 'upstream',
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            accountSwitchTiming: 'mid_turn', materializationKinds: ['httpHeaders'],
          }],
        }] } }),
        files: {
          'runner.mjs': `export async function createRuntime() { throw new Error('Unexpected Session open'); }`,
          'daemon.mjs': `
          import { createRuntime } from './runner.mjs';
          export function activate(api) {
            api.agents.register('switch-timing', createRuntime, {
              sessionRunnerFactory: { module: './runner.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
              connectedAccountLaunch: { continuity: { runtimeAuthAdapter: {
                classifyRuntimeAuthFailure() { return null; },
                async materializeActiveProfile() { return { supported: true, supportsInTurnApply: true }; },
                canHotApply() { return { supported: false }; },
                async hotApply() { return { applied: false }; },
                async refreshActiveProfile() { return { status: 'unsupported' }; },
              } } },
            });
          }
        ` },
      }],
      runtimeOptions: { pluginIds: [pluginId, 'happier.agent.codex'] },
    });
    try {
      const agent = fixture.registry.contributes.agents.find((row) => row.pluginId === pluginId);
      if (!agent) throw new Error('The authored external Agent was not admitted');
      expect(agent.provenance).toBe('external');
      expect(fixture.registry.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);
      acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
        ...fixture.lease, release: async () => {},
      });
      await expect(readAgentSwitchTimings(agent)).resolves.toEqual([
        { agentId: agent.id, purpose: 'upstream', declaration: 'mid_turn', timing: 'mid_turn' },
      ]);
    } finally {
      await fixture.dispose();
    }
  });

  it.each(['soft_threshold', 'same_provider_account_exhausted'] as const)(
    'allows Claude %s application during an active turn through the current plugin', async (reason) => {
      const capability = await resolveConnectedServicePredictiveSoftSwitchCapability('claude', {
        serviceId: 'happier.agent.claude/claude-subscription', groupId: 'pool', activeProfileId: 'work',
      });
      expect(evaluatePredictiveSoftSwitchPolicy({
        reason, predictiveSoftSwitchMode: capability, turnState: { inFlight: true },
      })).toEqual({ status: 'allow' });
    },
  );

  it.each([
    { serviceId: 'happier.agent.claude/claude-subscription', profileId: 'work' },
    { serviceId: 'happier.agent.claude/anthropic', groupId: 'pool', activeProfileId: 'work' },
  ])('keeps Claude predictive switching unsupported outside subscription pools (%j)', async (selection) => {
    await expect(resolveConnectedServicePredictiveSoftSwitchCapability('claude', selection))
      .resolves.toBe('unsupported');
  });

  it('loads focused Agent-auth hooks from the authoritative runtime catalog', async () => {
    await expect(getConnectedServiceRuntimeAuthAdapter('codex')).resolves.toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      canHotApply: expect.any(Function),
    });
    await expect(getConnectedServiceStateSharingDescriptor('codex')).resolves.toMatchObject({
      providerId: 'codex',
      providerSupportStatus: 'supported',
    });
  });

  it('keeps unsupported continuity fail-closed when no provider hook exists', async () => {
    await expect(resolveConnectedServiceSwitchContinuity('kilo', {
      sessionId: 'session-1',
      agentId: 'kilo',
      serviceId: 'openai',
      previousBinding: {
        source: 'native',
        selection: 'native',
        serviceId: 'openai',
        profileId: null,
        groupId: null,
      },
      nextBinding: {
        source: 'connected',
        selection: 'profile',
        serviceId: 'openai',
        profileId: 'work',
        groupId: null,
      },
      fromBindings: { v: 2, bindingsByServiceId: { openai: { source: 'native' } } },
      toBindings: {
        v: 2,
        bindingsByServiceId: {
          openai: { source: 'connected', selection: 'profile', profileId: 'work' },
        },
      },
    })).resolves.toEqual({
      mode: 'unsupported',
      reason: 'provider_unsupported',
    });
  });

  it('resolves switch continuity from an external Agent current catalog declaration', async () => {
    acquireAuthoritativePluginRuntimeRegistryLease.mockImplementationOnce(async () => ({
      registry: {
        acquireAgentCatalogEntry: async () => ({
          id: 'acme.example-agent',
          cliSubcommand: 'acme.example-agent',
          connectedAccountServiceIds: ['com.acme.agent/acme-service'],
          connectedAccountSwitchContinuity: {
            continuityMode: 'restart_same_home',
            supportedTransitions: ['native_to_connected'],
          },
        }),
      },
      release: async () => {},
    }));

    await expect(resolveConnectedServiceSwitchContinuity('acme.example-agent' as never, {
      sessionId: 'session-external',
      agentId: 'acme.example-agent' as never,
      serviceId: 'com.acme.agent/acme-service' as never,
      previousBinding: {
        source: 'native',
        selection: 'native',
        serviceId: 'com.acme.agent/acme-service' as never,
        profileId: null,
        groupId: null,
      },
      nextBinding: {
        source: 'connected',
        selection: 'profile',
        serviceId: 'com.acme.agent/acme-service' as never,
        profileId: 'work',
        groupId: null,
      },
      fromBindings: { v: 2, bindingsByServiceId: {} },
      toBindings: { v: 2, bindingsByServiceId: {} },
    })).resolves.toEqual({ mode: 'restart_same_home' });
  });

  it('resolves provider state sharing descriptors from provider-owned hooks', async () => {
    await expect(getConnectedServiceStateSharingDescriptor('codex')).resolves.toMatchObject({
      providerId: 'codex',
      providerSupportStatus: 'supported',
      config: {
        supported: true,
        modes: ['linked', 'copied', 'isolated'],
        entries: expect.arrayContaining([
          expect.objectContaining({ path: 'config.toml', mode: 'force_copied' }),
        ]),
      },
      state: {
        supported: true,
        modes: ['isolated', 'shared'],
        entries: expect.arrayContaining([
          expect.objectContaining({ path: 'sessions', mode: 'linked' }),
        ]),
      },
      authIsolation: {
        mode: 'materialized_home',
        secretEntries: ['auth.json', 'accounts'],
      },
    });
    await expect(getConnectedServiceStateSharingDescriptor('claude')).resolves.toMatchObject({
      providerId: 'claude',
      providerSupportStatus: 'supported',
      state: {
        supported: true,
        entries: expect.arrayContaining([
          expect.objectContaining({ path: 'projects', mode: 'linked' }),
        ]),
        symlinkUnavailableDegradePolicy: 'block_continuity',
      },
      authIsolation: {
        mode: 'materialized_home',
        secretEntries: expect.arrayContaining(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_API_KEY']),
      },
    });
    await expect(getConnectedServiceStateSharingDescriptor('pi')).resolves.toMatchObject({
      providerId: 'pi',
      providerSupportStatus: 'supported',
      state: {
        supported: true,
        entries: expect.arrayContaining([
          expect.objectContaining({ path: 'sessions', mode: 'linked' }),
        ]),
      },
      authIsolation: {
        mode: 'materialized_home',
        secretEntries: expect.arrayContaining(['auth.json']),
      },
    });
    await expect(getConnectedServiceStateSharingDescriptor('gemini')).resolves.toMatchObject({
      providerId: 'gemini',
      providerSupportStatus: 'supported',
      authIsolation: {
        mode: 'process_env',
        secretEntries: expect.arrayContaining(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']),
      },
    });
    await expect(getConnectedServiceStateSharingDescriptor('opencode')).resolves.toMatchObject({
      providerId: 'opencode',
      providerSupportStatus: 'supported',
      authIsolation: {
        mode: 'process_env',
        secretEntries: expect.arrayContaining(['OPENCODE_AUTH_CONTENT', 'opencode/auth.json']),
      },
    });
    await expect(getConnectedServiceStateSharingDescriptor('kilo')).resolves.toMatchObject({
      providerId: 'kilo',
      providerSupportStatus: 'unsupported',
    });
  });

  it('resolves existing-session auth switch continuity from the public Agent declaration', async () => {
    const baseParams = {
      sessionId: 'sess_1',
      agentId: 'gemini' as const,
      serviceId: 'happier.agent.gemini/gemini-account' as const,
      fromBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.gemini/gemini-account': { source: 'native' as const } } },
      toBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.gemini/gemini-account': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' } } },
      previousBinding: {
        source: 'native' as const,
        selection: 'native' as const,
        serviceId: 'happier.agent.gemini/gemini-account' as const,
        profileId: null,
        groupId: null,
      },
      nextBinding: {
        source: 'connected' as const,
        selection: 'profile' as const,
        serviceId: 'happier.agent.gemini/gemini-account' as const,
        profileId: 'work',
        groupId: null,
      },
    };

    await expect(resolveConnectedServiceSwitchContinuity('gemini', baseParams)).resolves.toEqual({
      mode: 'restart_same_home',
    });
    await expect(resolveConnectedServiceSwitchContinuity('gemini', {
      ...baseParams,
      previousBinding: { ...baseParams.previousBinding, source: 'connected', selection: 'group', profileId: 'old', groupId: 'pool' },
      nextBinding: { ...baseParams.nextBinding, selection: 'group', profileId: 'work', groupId: 'pool' },
      fromBindings: { v: 2, bindingsByServiceId: { 'happier.agent.gemini/gemini-account': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'old' } } },
      toBindings: { v: 2, bindingsByServiceId: { 'happier.agent.gemini/gemini-account': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'work' } } },
    })).resolves.toEqual({ mode: 'restart_same_home' });
    const claudeParams = {
      ...baseParams,
      agentId: 'claude' as const,
      serviceId: 'happier.agent.claude/anthropic' as const,
      previousBinding: { ...baseParams.previousBinding, serviceId: 'happier.agent.claude/anthropic' as const },
      nextBinding: { ...baseParams.nextBinding, serviceId: 'happier.agent.claude/anthropic' as const },
      fromBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': { source: 'native' as const } } },
      toBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' } } },
    };
    await expect(resolveConnectedServiceSwitchContinuity('claude', claudeParams)).resolves.toEqual({
      mode: 'restart_shared_state_required',
    });

    const codexNativeToConnectedParams = {
      ...baseParams,
      agentId: 'codex' as const,
      serviceId: 'happier.agent.codex/openai-codex' as const,
      previousBinding: { ...baseParams.previousBinding, serviceId: 'happier.agent.codex/openai-codex' as const },
      nextBinding: { ...baseParams.nextBinding, serviceId: 'happier.agent.codex/openai-codex' as const },
      fromBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' as const } } },
      toBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' } } },
    };
    await expect(resolveConnectedServiceSwitchContinuity('codex', codexNativeToConnectedParams)).resolves.toEqual({
      mode: 'hot_apply',
    });
    await expect(resolveConnectedServiceSwitchContinuity('codex', {
      ...codexNativeToConnectedParams,
      previousBinding: {
        source: 'connected' as const,
        selection: 'profile' as const,
        serviceId: 'happier.agent.codex/openai-codex' as const,
        profileId: 'old',
        groupId: null,
      },
      fromBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'old' } } },
    })).resolves.toEqual({ mode: 'hot_apply' });
    await expect(resolveConnectedServiceSwitchContinuity('codex', {
      ...codexNativeToConnectedParams,
      previousBinding: {
        source: 'connected' as const,
        selection: 'profile' as const,
        serviceId: 'happier.agent.codex/openai-codex' as const,
        profileId: 'old',
        groupId: null,
      },
      nextBinding: {
        source: 'native' as const,
        selection: 'native',
        serviceId: 'happier.agent.codex/openai-codex' as const,
        profileId: null,
        groupId: null,
      },
      fromBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'old' } } },
      toBindings: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' as const } } },
    })).resolves.toEqual({ mode: 'restart_shared_state_required' });
  });

  it('classifies Gemini numeric provider failure through the declared runtime auth adapter', async () => {
    const geminiAdapter = await getConnectedServiceRuntimeAuthAdapter('gemini');
    expect(geminiAdapter?.classifyRuntimeAuthFailure({
      target: { agentId: 'gemini', targetId: 'run-gemini' },
      error: { code: 'acp_turn_failed', details: { requestErrorCode: 429 } },
      selection: { kind: 'group', serviceId: 'happier.agent.gemini/gemini-account',
        groupId: 'current-group', activeProfileId: 'current-profile', generation: 3,
        credentialRevision: 'csr_abcdefghijklmnopqrstuv' },
    })).toMatchObject({ kind: 'rate_limit', limitCategory: 'rate_limit',
      serviceId: 'happier.agent.gemini/gemini-account', groupId: 'current-group', profileId: 'current-profile',
      groupGeneration: 3, expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv' });
  });

  it('verifies Gemini provider activity against the actual qualified runtime selection', async () => {
    const selection = {
      kind: 'profile' as const,
      serviceId: 'happier.agent.gemini/gemini-account' as const,
      profileId: 'work',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
    };
    const raw = JSON.stringify([selection]);
    await expect(verifyProviderActivityOutcome({
      target: {
        agentId: 'gemini', runtimeIdentityKey: 'runtime-gemini',
        connectedServiceSelections: [selection],
        connectedServiceSelectionsEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: raw },
      },
      reportedSelectionsEnvRaw: raw,
      event: 'assistant_message_end',
    })).resolves.toEqual({ status: 'verified', targets: [{
      serviceId: selection.serviceId, profileId: 'work', groupId: null,
      groupGeneration: null, credentialRevision: selection.credentialRevision,
    }] });
  });

  it('loads focused runtime auth adapters from Agent registration', async () => {
    await expect(getConnectedServiceRuntimeAuthAdapter('claude')).resolves.toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      canHotApply: expect.any(Function),
    });
    await expect(getConnectedServiceRuntimeAuthAdapter('codex')).resolves.toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      canHotApply: expect.any(Function),
      refreshActiveProfile: expect.any(Function),
    });
    const geminiAdapter = await getConnectedServiceRuntimeAuthAdapter('gemini');
    expect(geminiAdapter).toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      verifyProviderOutcome: expect.any(Function),
    });
    await expect(geminiAdapter?.verifyProviderOutcome?.({
      target: { agentId: 'gemini' },
      selections: [{
        kind: 'profile',
        serviceId: 'happier.agent.gemini/gemini-account',
        profileId: 'work',
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      }],
      outcome: { kind: 'provider_activity', event: 'assistant_message_end' },
    })).resolves.toMatchObject({
      status: 'verified',
      targets: [expect.objectContaining({
        serviceId: 'happier.agent.gemini/gemini-account',
        profileId: 'work',
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      })],
    });
    await expect(getConnectedServiceRuntimeAuthAdapter('antigravity')).resolves.toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      canHotApply: expect.any(Function),
    });
    await expect(getConnectedServiceRuntimeAuthAdapter('opencode')).resolves.toBeNull();
    await expect(getConnectedServiceRuntimeAuthAdapter('pi')).resolves.toMatchObject({
      classifyRuntimeAuthFailure: expect.any(Function),
      canHotApply: expect.any(Function),
    });
    await expect(getConnectedServiceRuntimeAuthAdapter('ohMyPi')).resolves.toBeNull();
  });

});
