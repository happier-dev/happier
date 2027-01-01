import { convertLegacyAutomationRecipeToInlineWorkflowV1 } from '@happier-dev/protocol/automations/automationLegacyWorkflowV1';
import { resolveAgentNativeSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import { probeAgentModelsBestEffort } from '@/capabilities/probes/agentModelsProbe';
import { describe, expect, it } from 'vitest';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { resolveSessionMessageModel } from '@/session/services/resolveSessionMessageModel';
import { encryptStoredSessionPayload, readSessionMetadataViews } from '@/session/transport/encryption/sessionEncryptionContext';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

it('passes native preflight for a converted Gemini Auto schedule before opening the Preset', async () => {
  const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({ machineId: 'machine-1', legacyTemplate: {
    targetType: 'new_session', template: {
      directory: '/workspace', agent: 'gemini', profileId: 'gemini-key-launch-signinkinds', modelId: 'auto', modelUpdatedAt: 13,
    },
  } });
  if (converted.kind !== 'available') throw new Error(converted.reason);
  const target = { kind: 'backend', backendId: 'gemini', sourceKind: 'built_in' } as const;
  const { modelSelection, profileId } = converted.definition.defaults;
  const scope = createProviderLaunchResourceScope();
  const runtimeBoundary = new Error('Runtime acquisition reached');
  try {
    await expect(prepareDaemonProviderLaunch({
      options: { directory: converted.project.directory, backendTarget: target, profileId: profileId ?? undefined },
      effectiveBackendTarget: target, catalogAgentId: 'gemini', modelSelection: modelSelection ?? undefined,
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
      normalizedExistingSessionId: '', processEnv: {}, launchResourceScope: scope,
      pluginRuntimeLease: { currentRegistry: null, projectRefusals: undefined,
        acquire: async () => { throw runtimeBoundary; }, release: async () => {} },
    })).rejects.toBe(runtimeBoundary);
  } finally { await scope.release(); }
});

describe('a retained App-created Gemini Session', () => {
  // 0.2 App useCreateNewSession sent Auto. The Gemini runner persisted this flat
  // override and subsequently published the native session ID.
  const releasedMetadata = {
    flavor: 'gemini', machineId: 'machine-1', path: '/workspace', geminiSessionId: 'gemini-native-1',
    modelOverrideV1: { v: 1, updatedAt: 13, modelId: 'auto' },
  };
  const target = { kind: 'backend', backendId: 'gemini', sourceKind: 'built_in' } as const;

  function openReleasedSession(mode: 'plain' | 'e2ee' = 'plain') {
    const secret = new Uint8Array(32).fill(7);
    const rawSession = {
      encryptionMode: mode,
      metadata: mode === 'plain' ? JSON.stringify(releasedMetadata) : encryptStoredSessionPayload({
        mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: releasedMetadata,
      }),
    };
    const { ownerMetadata } = readSessionMetadataViews({
      rawSession, accountEncryptionMode: mode,
      credentials: { token: 't', encryption: mode === 'plain' ? null : { type: 'legacy', secret } },
    });
    if (!ownerMetadata) throw new Error('Expected the retained owner metadata');
    return { rawSession, metadata: ownerMetadata };
  }

  it.each(['plain', 'e2ee'] as const)('passes preflight on reopen and reaches runtime acquisition (%s)', async mode => {
    const options = buildInactiveSessionResumeSpawnOptions({
      sessionId: 'session-1', ...openReleasedSession(mode),
    });
    if (!options) throw new Error('Expected resume options from the retained Session');
    const scope = createProviderLaunchResourceScope();
    const runtimeBoundary = new Error('Runtime acquisition reached');
    try {
      await expect(prepareDaemonProviderLaunch({
        options,
        effectiveBackendTarget: target, catalogAgentId: 'gemini', modelSelection: options.modelSelection,
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
        normalizedExistingSessionId: 'session-1', processEnv: {}, launchResourceScope: scope,
        pluginRuntimeLease: { currentRegistry: null, projectRefusals: undefined,
          acquire: async () => { throw runtimeBoundary; }, release: async () => {} },
      })).rejects.toBe(runtimeBoundary);
    } finally { await scope.release(); }
  });

  it('does not send a pinned model on a prompt that wakes the Session', () => {
    expect(resolveSessionMessageModel({ metadata: openReleasedSession().metadata, sessionActive: false }))
      .toEqual({ modelId: '', selection: null });
  });

  it('inherits Automatic when branching the Session', () => {
    expect(resolveForkInheritedOverridesFromMetadata(openReleasedSession().metadata, target).spawn.modelSelection)
      .toBeUndefined();
  });
});

describe('native spawn selection diagnostics', () => {
  it('offers the captured explicit model policy and admits it instead of rejecting against default alone', async () => {
    const catalog = await probeAgentModelsBestEffort({ agentId: 'qwen', cwd: '/workspace', env: {} });
    expect(catalog).toMatchObject({ supportsFreeform: true });
    expect(resolveAgentNativeSpawnDefinitiveRejection({ agentId: 'qwen',
      selection: { modelId: 'gpt-4.1-nano', providerConnectionId: null } })).toEqual({ ok: true });
  });
  it.each([
    { options: {}, code: 'agent_startup_model_reconciliation_failed', reason: 'model_selection_invalid', nativeCode: 'model_not_selectable' },
    { options: { agentModeId: '' }, code: 'agent_startup_invalid_state', reason: 'session_configuration_invalid', nativeCode: 'session_mode_not_selectable' },
    { options: { sessionConfigOptionOverrides: { v: 1 as const, updatedAt: Number.NaN, overrides: {} } }, code: 'agent_startup_invalid_state', reason: 'session_configuration_invalid', nativeCode: 'session_config_invalid' },
  ])('preserves $nativeCode through the public spawn result before runtime acquisition', async ({ options, code, reason, nativeCode }) => {
    const target = { kind: 'backend', backendId: 'qwen', sourceKind: 'built_in' } satisfies NonNullable<Parameters<typeof prepareDaemonProviderLaunch>[0]['options']['backendTarget']>;
    const scope = createProviderLaunchResourceScope();
    try {
      const result = await prepareDaemonProviderLaunch({
        options: { directory: '/workspace', backendTarget: target, ...options }, effectiveBackendTarget: target,
        catalogAgentId: 'qwen', modelSelection: { v: 1, updatedAt: 1794595150491,
          ref: { agentTargetKey: 'agent:happier.agent.qwen/qwen', providerConnectionId: null, modelId: '' } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
        normalizedExistingSessionId: '', processEnv: {}, launchResourceScope: scope,
        pluginRuntimeLease: { currentRegistry: null, projectRefusals: undefined, acquire: async () => { throw new Error('Invalid input must refuse before activation'); }, release: async () => {} },
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected selection refusal');
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(result.result)))
        .toMatchObject({ type: 'error', retryable: false, launchError: {
          code,
          failureCause: { phase: 'client_start', failureReason: reason, providerErrorCode: nativeCode, retryable: false },
        } });
    } finally { await scope.release(); }
  });
});
