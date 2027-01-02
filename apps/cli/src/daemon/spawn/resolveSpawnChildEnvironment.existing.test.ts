import { describe, expect, it } from 'vitest';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectAgentSessionConfigurationFromMetadataSnapshot, resolveNativeAgentProviderBindingConfiguration } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import type { Metadata } from '@/api/types';
import { createDeferredStartupMetadataPlan } from '@/agent/runtime/startup/createDeferredStartupMetadataPlan';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildClaudeEffortCliArgs } from '../../../../../packages/plugins/claude/src/agent/runtime/reasoningEffort';
import { CLAUDE_SPEED_OPTION_ID } from '../../../../../packages/plugins/claude/src/agent/runtime/speed';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

describe('existing native state launch admission', () => {
  it('refuses an existing-state handoff launch without admitted Session metadata', async () => {
    const result = await resolveSpawnChildEnvironment({
      options: { directory: '/repo', resume: 'native-session', handoffStateTransfer: 'existing' },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
  });
});

describe('connected-account selection at Session launch', () => {
  const bindings = (profileId: string): ConnectedServiceBindingsV2 => ({
    v: 2,
    bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId },
    },
  });

  it.each([200, undefined])('preserves the admitted selection and its timestamp (%s)', async (updatedAt) => {
    const connectedServices = bindings('selected');
    const result = await resolveSpawnChildEnvironment({
      options: { directory: '/repo', connectedServices,
        ...(updatedAt !== undefined ? { existingSessionId: 'session-1', connectedServicesUpdatedAt: updatedAt } : {}) },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!result.ok) throw new Error(result.errorMessage);
    const launchControlMetadata = captureSessionLaunchControlMetadata({ processEnvironment: result.extraEnvForChild });
    const { metadata } = createSessionMetadata({
      flavor: 'claude', machineId: 'machine-1', directory: '/repo', launchControlMetadata,
    });
    if (updatedAt === undefined) {
      expect(metadata.connectedServices).toEqual(connectedServices);
      expect(metadata.connectedServicesUpdatedAt).toBeUndefined();
      return;
    }
    const merged = mergeSessionMetadataForStartup({
      current: { ...metadata, connectedServices: bindings('previous'), connectedServicesUpdatedAt: 100 },
      next: metadata, nowMs: 300, mode: 'attach',
    });
    expect(merged).toMatchObject({ connectedServices, connectedServicesUpdatedAt: updatedAt });
  });
});

describe('admitted launch choices on a runner without owner metadata', () => {
  const purpose = { consumer: { pluginId: 'fixture.gateway', localId: 'gateway' }, purpose: 'upstream' };
  const sharedRef = { source: 'team_resource', resourceId: 'lent-model', expectedResourceRevision: 4, deliveryMode: 'direct' };
  const modelId = 'claude-sonnet-5-5';

  async function launch(sourceRef: Readonly<Record<string, unknown>>, withChoices = true) {
    const processEnv = {
      HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON: JSON.stringify({
        v: 1, updatedAt: 190, overrides: {
          [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'high', updatedAt: 190 },
        },
      }),
    };
    const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 100, ref: {
      agentTargetKey: 'agent:happier.agent.claude/claude', modelId, ...sourceRef,
    } });
    const result = await resolveSpawnChildEnvironment({
      options: { directory: '/repo', existingSessionId: 'session-lent',
        ...(withChoices ? { sessionConfigOptionOverrides: { v: 1, updatedAt: 153, overrides: {
          [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'low', updatedAt: 150 },
          [CLAUDE_SPEED_OPTION_ID]: { value: 'fast', updatedAt: 151 },
          another_option: { value: false, updatedAt: 153 },
        } } } : {}) },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv,
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!result.ok) throw new Error(result.errorMessage);
    const plan = createDeferredStartupMetadataPlan({
      flavor: 'claude', initialMachineId: 'borrowed-machine', directory: '/repo', startedBy: 'daemon',
      initialPermissionMode: 'default',
      ...(withChoices ? { explicitPermissionMode: 'read-only', explicitPermissionModeUpdatedAt: 155,
        sessionModeId: 'plan', sessionModeUpdatedAt: 156 } as const : {}),
      modelSelection,
      launchControlMetadata: captureSessionLaunchControlMetadata({
        processEnvironment: buildSpawnChildProcessEnv({ processEnv, extraEnv: result.extraEnvForChild }),
      }),
    });
    const teamBinding = sessionModelSelectionV2TeamBindingIntent(modelSelection);
    return {
      modelSelection,
      merge: (current: Metadata) => mergeSessionMetadataForStartup({
        current, next: plan.initialMetadata, mode: 'attach', nowMs: 200, ...plan.startupMetadataOverrides,
        capturedTeamCredentialBinding: teamBinding, acceptedTeamCredentialBinding: teamBinding,
      }),
    };
  }

  it.each([
    { name: 'Team resource', ref: { ...sharedRef, teamId: 'team-1' } },
    { name: 'personal loan', ref: { ...sharedRef, teamId: null } },
    { name: 'Connected Account', ref: { source: 'connected_account', purpose, endpointTemplateId: 'inference' } },
    { name: 'native', ref: { source: 'native' } },
  ])('passes Low down to the first Claude launch for $name', async ({ ref }) => {
    const { modelSelection, merge } = await launch(ref);
    const metadata = merge(createTestMetadata({ flavor: 'claude' }));
    expect(metadata.modelSelectionIntentV2).toEqual(modelSelection);
    expect(metadata).toMatchObject({ permissionMode: 'read-only', permissionModeUpdatedAt: 155 });

    const model: AgentSessionProviderBinding['model'] = {
      id: modelId,
      name: 'Admitted model',
      capabilities: { reasoningControls: 'supported' },
      modelOptions: [{
        id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Effort', type: 'select', currentValue: 'high',
        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
      }],
    };
    const source: NonNullable<AgentSessionProviderBinding['source']> | undefined =
      modelSelection.ref.source === 'team_resource'
        ? { kind: 'team_resource', resourceId: modelSelection.ref.resourceId, resourceRevision: 4, reasoningEffortDefault: 'high' }
        : modelSelection.ref.source === 'connected_account'
          ? { kind: 'connected_account', purpose, account: { service: purpose.consumer, accountId: 'selected-account' } }
          : undefined;
    const binding: AgentSessionProviderBinding | undefined = source && {
      source, model, materialization: { v: 1, kind: 'spawnEnv' },
      upstream: { protocol: 'anthropic', normalizedUrl: 'http://127.0.0.1:8000/v1', credential: 'apiKey' },
    };
    const unset = { value: null, updatedAtMs: 0 };
    const snapshot = projectAgentSessionConfigurationFromMetadataSnapshot({
      metadata, modelSelection: modelSelection.ref, model: { value: modelId, updatedAtMs: modelSelection.updatedAt },
      mode: unset, permissionIntent: unset, providerModelOptions: binding?.model.modelOptions,
    });
    const { configuration } = resolveNativeAgentProviderBindingConfiguration(snapshot, binding, 'start');
    const effort = configuration.options[PROVIDER_REASONING_EFFORT_OPTION_ID];
    expect(buildClaudeEffortCliArgs({ modelId, effort: typeof effort?.value === 'string' ? effort.value : undefined,
      providerModel: binding?.model })).toEqual(['--effort', 'low']);
    expect(effort?.updatedAtMs).toBe(150);
  });

  it('keeps independently stamped Speed and other choices alongside the explicit Mode', async () => {
    const { merge } = await launch({ source: 'native' });
    expect(merge(createTestMetadata({ flavor: 'claude' }))).toMatchObject({
      sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 156 },
      sessionConfigOptionOverridesV1: { overrides: {
        [CLAUDE_SPEED_OPTION_ID]: { value: 'fast', updatedAt: 151 },
        another_option: { value: false, updatedAt: 153 },
      } },
    });
  });

  it('keeps newer stored options and a Mode clear over a stale launch and keeps other options from the launch', async () => {
    const { merge } = await launch({ source: 'native' });
    const current = createTestMetadata({
      flavor: 'claude',
      sessionModeOverrideV1: { v: 1, modeId: null, updatedAt: 160 },
      sessionConfigOptionOverridesV1: { v: 1, updatedAt: 160, overrides: {
        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: null, updatedAt: 160 },
        [CLAUDE_SPEED_OPTION_ID]: { value: 'standard', updatedAt: 151 },
      } },
    });
    expect(merge(current)).toMatchObject({
      sessionModeOverrideV1: { v: 1, modeId: null, updatedAt: 160 },
      sessionConfigOptionOverridesV1: { v: 1, updatedAt: 160, overrides: {
        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: null, updatedAt: 160 },
        [CLAUDE_SPEED_OPTION_ID]: { value: 'standard', updatedAt: 151 },
        another_option: { value: false, updatedAt: 153 },
      } },
    });
  });

  it('keeps retained choices when starting with process defaults', async () => {
    const { merge } = await launch({ source: 'native' }, false);
    const retained = createTestMetadata({
      flavor: 'claude',
      permissionMode: 'read-only', permissionModeUpdatedAt: 10,
      sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 10 },
      sessionConfigOptionOverridesV1: { v: 1, updatedAt: 10, overrides: {
        [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'low', updatedAt: 10 },
      } },
    });
    expect(merge(retained)).toMatchObject({
      permissionMode: retained.permissionMode, permissionModeUpdatedAt: retained.permissionModeUpdatedAt,
      sessionModeOverrideV1: retained.sessionModeOverrideV1,
      sessionConfigOptionOverridesV1: retained.sessionConfigOptionOverridesV1,
    });
  });
});
