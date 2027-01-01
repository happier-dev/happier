import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  buildTrackedSessionRespawnEnvironmentVariables,
  buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
  buildSpawnSessionOptionsFromRespawnDescriptorV1,
  replaceSessionRunnerRespawnModelBinding,
  SessionRunnerRespawnDescriptorV1Schema,
  writeSessionRunnerRespawnDescriptorForPersistence,
} from './sessionRunnerRespawnDescriptor';
import { createSessionRunnerRespawnManager } from './sessionRunnerRespawn';
import { resolveRespawnSessionOptionsWithRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/respawn';
import {
  HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  serializeConnectedServiceMaterializedEnvKeys,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import {
  ProviderConnectionIdSchema,
} from '@happier-dev/protocol';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

const HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY =
  'HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_V1_JSON';

/**
 * Provenance-pinned compatibility reader: the discriminating persisted slice of
 * ../remote-dev/apps/cli/src/daemon/processSupervision/sessionRunnerRespawnDescriptor.ts
 * and packages/protocol/src/backendTargets/backendTargetRef.ts at HEAD
 * 490a27a7435b414f9c70e82b1774f416d180f6bd, including the working-tree hashes
 * re-attested on 2026-07-14. Known optional fields still reject incompatible
 * values when present, so the legacy backend-target union must be modeled here.
 */
const REMOTE_DEV_BACKEND_TARGET_REF_V1_READER = z.union([
  z.object({
    kind: z.literal('builtInAgent'),
    agentId: z.string().check(z.minLength(1)),
  }),
  z.object({
    kind: z.literal('configuredAcpBackend'),
    backendId: z.string().check(z.minLength(1)),
  }),
]);

const REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER = z.looseObject({
  version: z.literal(1),
  directory: z.string(),
  backendTarget: z.optional(REMOTE_DEV_BACKEND_TARGET_REF_V1_READER),
  vendorResumeId: z.optional(z.string()),
  modelId: z.optional(z.string()),
  modelUpdatedAt: z.optional(z.number().check(z.int())),
  terminal: z.optional(z.looseObject({
    mode: z.optional(z.enum(['plain', 'tmux', 'windows_terminal', 'windows_console'])),
    tmux: z.optional(z.looseObject({
      sessionName: z.optional(z.string()),
      isolated: z.optional(z.boolean()),
      tmpDir: z.optional(z.union([z.string(), z.null()])),
    })),
  })),
});

const REMOTE_DEV_NATIVE_RESPAWN_DESCRIPTOR_V1 = {
  version: 1 as const,
  directory: '/tmp/repo',
  backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' },
  modelId: 'legacy-native',
  modelUpdatedAt: 7,
};

describe('sessionRunnerRespawnDescriptor', () => {
  it.each(['native', 'team_resource'] as const)('retains the exact V2 %s source after persisted respawn', (source) => {
    const ref = { source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'selected-model',
      ...(source === 'team_resource' ? { resourceId: 'resource-1', teamId: 'team-1', expectedResourceRevision: 4,
        deliveryMode: 'brokered' as const } : {}) };
    const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 42, ref });
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({ directory: '/workspace',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }, modelSelection });
    expect(descriptor).not.toBeNull();
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse(
      JSON.parse(JSON.stringify(writeSessionRunnerRespawnDescriptorForPersistence(descriptor!))),
    ));
    expect(restored.modelSelection).toEqual(modelSelection);
  });
  it('keeps a placed Session on its target across a daemon restart (reattach and respawn read the marker)', () => {
    const managedTargetPlacement = { managedId: 'managed-row-1', workspaceRoot: '/workspace' };
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({ directory: '/tmp/p03-cmuse', managedTargetPlacement, nativeSandbox: 'on' } as SpawnSessionOptions);
    const persisted = JSON.parse(JSON.stringify(writeSessionRunnerRespawnDescriptorForPersistence(descriptor!)));
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse(persisted));
    expect(restored.managedTargetPlacement).toEqual(managedTargetPlacement);
    expect(restored.nativeSandbox).toBe('on');
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse({ version: 1, directory: '/tmp/x' })))
      .not.toHaveProperty('managedTargetPlacement');
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({ version: 1, directory: '/tmp/x', managedTargetPlacement: { managedId: '' } }).success).toBe(false);
  });
  it('folds predecessor MCP selection into the canonical carrier and preserves both kinds on restart', () => {
    const mcp = { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['linear'], forceExcludeServerIds: [] };
    const skills = { v: 1, forceIncludeSkillIds: ['lint'], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native-review'] };
    const legacy = SessionRunnerRespawnDescriptorV1Schema.parse({ version: 1, directory: '/workspace', mcpSelection: mcp });
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(legacy)).toMatchObject({ capabilitySelection: { mcp } });
    const canonical = SessionRunnerRespawnDescriptorV1Schema.parse({ version: 1, directory: '/workspace', capabilitySelection: { mcp, skills } });
    const persisted = writeSessionRunnerRespawnDescriptorForPersistence(canonical);
    const resumed = buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse(persisted));
    expect(resumed).toMatchObject({ capabilitySelection: { mcp, skills } });
    expect(persisted).not.toHaveProperty('mcpSelection');
  });
  it('round-trips configured Agent restart identity through persisted descriptor bytes', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'my-acp', configuredBackendId: 'my-acp', sourceKind: 'configured' },
    });
    expect(descriptor).not.toBeNull();
    const persisted = writeSessionRunnerRespawnDescriptorForPersistence(descriptor!);
    const restored = SessionRunnerRespawnDescriptorV1Schema.parse(JSON.parse(JSON.stringify(persisted)));
    expect(restored.agentTarget).toEqual({
      kind: 'agent',
      identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
      definitionId: 'my-acp',
    });
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(restored).agentTarget).toEqual(restored.agentTarget);
  });

  it.each([
    ['refused', false, false],
    ['allowed', true, true],
    ['left open', undefined, true],
  ] as const)('keeps a start that %s creating its folder that way after a daemon restart and a crash', async (_label, approved, expected) => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/workspace/project', approvedNewDirectoryCreation: approved,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(
      SessionRunnerRespawnDescriptorV1Schema.parse(JSON.parse(JSON.stringify(descriptor))),
    );
    expect(restored.approvedNewDirectoryCreation).toBe(expected);
    vi.useFakeTimers();
    try {
      const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId: 'sess-1' }));
      const manager = createSessionRunnerRespawnManager({
        enabled: true, maxRestarts: null, baseDelayMs: 50, maxDelayMs: 50, jitterMs: 0, random: () => 0,
        isSessionAlreadyRunning: () => false, logDebug: () => {}, logWarn: () => {},
        resolveRespawnOptions: async ({ sessionId, spawnOptions, vendorResumeId, defaultOptions }) => (
          resolveRespawnSessionOptionsWithRuntimeSnapshot({ sessionId, spawnOptions, vendorResumeId, defaultOptions,
            readPersistedSessionMetadata: async () => ({ path: '/workspace/project', flavor: 'codex', codexSessionId: 'native-1' }) })),
        spawnSession,
      });
      manager.handleUnexpectedExit({ startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(111), pid: 111,
        happySessionId: 'sess-1', spawnOptions: { ...restored, resume: 'native-1' } }, { reason: 'process-missing', code: null, signal: null });
      await vi.advanceTimersByTimeAsync(50);
      expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({ directory: '/workspace/project', approvedNewDirectoryCreation: expected });
    } finally {
      vi.useRealTimers();
    }
  });

  it('respawns Claude with the saved native binding and without the retiring account home', async () => {
    const serviceId = 'happier.agent.claude/anthropic';
    const connectedServices = {
      v: 2 as const, bindingsByServiceId: {
        [serviceId]: { source: 'native' as const },
      },
    };
    const trackedOptions = {
      directory: '/workspace/project',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      connectedServices: {
        v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId: 'saved-account' },
        },
      },
      environmentVariables: {
        CLAUDE_CONFIG_DIR: '/provider/materialized',
        PROJECT_VALUE: 'keep-this',
        [HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]:
          serializeConnectedServiceMaterializedEnvKeys(['CLAUDE_CONFIG_DIR'])!,
      },
    } satisfies SpawnSessionOptions;
    const replacement = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId: 'sess-1', vendorResumeId: 'claude-conversation',
      spawnOptions: trackedOptions, defaultOptions: trackedOptions,
      readPersistedSessionMetadata: async () => ({
        path: trackedOptions.directory, flavor: 'claude', claudeSessionId: 'claude-conversation',
        connectedServices, connectedServicesUpdatedAt: 2,
      }),
    });

    expect(replacement.connectedServices).toEqual(connectedServices);
    expect(replacement.environmentVariables).toEqual({ PROJECT_VALUE: 'keep-this' });
    expect(replacement.observedRespawnVendorResumeId?.value).toBe('claude-conversation');
  });

  it('preserves rich replacement defaults when Home returns no metadata', async () => {
    const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } as const;
    const profile = (profileId: string) => ({
      v: 1 as const, bindingsByServiceId: {
        'claude-subscription': { source: 'connected' as const, selection: 'profile' as const, profileId },
      },
    });
    const defaultOptions = {
      directory: '/workspace/default', backendTarget, directoryKind: 'managed',
      approvedNewDirectoryCreation: true, permissionMode: 'default', permissionModeUpdatedAt: 1,
      connectedServices: profile('default-account'), initialTranscriptAfterSeq: 37,
      modelSelection: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'default-model',
      } },
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-model',
        teamId: 'team', expectedResourceRevision: 1, deliveryMode: 'brokered' }],
    } satisfies SpawnSessionOptions;
    const options = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId: 'sess-1', defaultOptions, vendorResumeId: 'observed-conversation',
      spawnOptions: {
        directory: '/workspace/tracked', backendTarget, directoryKind: 'managed',
        permissionMode: 'acceptEdits', permissionModeUpdatedAt: 2, connectedServices: profile('tracked-account'),
        modelSelection: { v: 1, updatedAt: 2, ref: {
          agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'tracked-model',
        } },
      },
      readPersistedSessionMetadata: async () => null,
    });

    expect(options).toEqual({ ...defaultOptions, observedRespawnVendorResumeId: { agentTargetKey: 'agent:happier.agent.claude/claude', value: 'observed-conversation' } });
  });

  it.each([
    { path: '/workspace/project', flavor: 'claude' },
    { path: '/workspace/project', flavor: 'claude', claudeSessionId: 'older-home-conversation' },
  ])('preserves the retiring Claude conversation independently of the first Home read (%j)', async metadata => {
    vi.useFakeTimers();
    try {
      const sessionId = 'sess-1';
      const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId }));
      const manager = createSessionRunnerRespawnManager({
        enabled: true, maxRestarts: null, baseDelayMs: 50, maxDelayMs: 50, jitterMs: 0, random: () => 0,
        isSessionAlreadyRunning: () => false, logDebug: () => {}, logWarn: () => {},
        resolveRespawnOptions: async (input) => await resolveRespawnSessionOptionsWithRuntimeSnapshot({
          ...input, readPersistedSessionMetadata: async () => metadata,
        }),
        spawnSession,
      });
      manager.handleUnexpectedExit({
        startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(111), pid: 111, happySessionId: sessionId,
        vendorResumeId: 'original-claude-conversation',
        spawnOptions: { directory: '/workspace/project',
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
      }, { reason: 'process-missing', code: null, signal: null });
      await vi.advanceTimersByTimeAsync(50);
      expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({
        existingSessionId: sessionId,
        observedRespawnVendorResumeId: { agentTargetKey: 'agent:happier.agent.claude/claude', value: 'original-claude-conversation' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains managed directory classification across daemon restart without retaining recreation consent', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/private/chat', directoryKind: 'managed', approvedNewDirectoryCreation: true,
      freshSessionCreation: true, managedDirectorySeed: { sourceSessionId: 'source', sourcePath: '/private/source' },
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });
    expect(descriptor).not.toBeNull();
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({ directoryKind: 'managed', approvedNewDirectoryCreation: false });
    expect(restored).not.toHaveProperty('freshSessionCreation');
    expect(restored).not.toHaveProperty('managedDirectorySeed');
  });

  it('rejects a Provider binding model that disagrees with the retained active selection', () => {
    const spawnOptions = {
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1,
        updatedAt: 10,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
          modelId: 'selection-model',
        },
      },
      providerBindingMetadataV1: {
        v: 1,
        connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
        contributionKey: 'plugin.gateway/gateway',
        connectionRevision: 2,
        model: { id: 'binding-model', name: 'Binding model' },
        protocol: 'openai-responses',
        materialization: 'engineConfig',
        adapterBindingKey: 'gateway',
        compatibilityFingerprint: 'compatibility-v1',
        bindingSecurityFingerprint: 'security-v1',
        displaySnapshot: {
          providerName: 'Gateway',
          connectionName: 'Work',
          connectionRole: 'named',
          connectionDisplayNameMode: 'custom',
        },
      },
    } satisfies SpawnSessionOptions;
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toBeNull();
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 2,
      directory: spawnOptions.directory,
      backendTarget: spawnOptions.backendTarget,
      modelSelection: spawnOptions.modelSelection,
      providerBindingMetadataV1: spawnOptions.providerBindingMetadataV1,
    }).success).toBe(false);

    const {
      model: _omittedModel,
      ...bindingWithoutModel
    } = spawnOptions.providerBindingMetadataV1;
    expect(buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      ...spawnOptions,
      providerBindingMetadataV1: bindingWithoutModel,
    })).toBeNull();
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 2,
      directory: spawnOptions.directory,
      backendTarget: spawnOptions.backendTarget,
      modelSelection: spawnOptions.modelSelection,
      providerBindingMetadataV1: bindingWithoutModel,
    }).success).toBe(false);
  });
  it('imports flat Oh My Pi continuation and persists only structured Agent identity', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'backend',
        backendId: 'ohMyPi',
        sourceKind: 'built_in',
      },
      modelSelection: {
        v: 1,
        updatedAt: 42,
        ref: {
          agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
          providerConnectionId: null,
          modelId: 'anthropic/claude-sonnet-4-6',
        },
      },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'ohMyPi',
        agent: {
          backendMode: 'acp',
          providerSessionId: 'omp-session-1',
        },
      },
    } satisfies SpawnSessionOptions);

    const persisted = writeSessionRunnerRespawnDescriptorForPersistence(descriptor!);
    expect(persisted).toMatchObject({
      version: 1,
      agentIdentity: {
        pluginId: 'happier.agent.ohmypi',
        localId: 'ohmypi',
      },
      modelSelection: {
        ref: {
          agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
        },
      },
      runtimeDescriptorV1: {
        agentIdentity: {
          pluginId: 'happier.agent.ohmypi',
          localId: 'ohmypi',
        },
      },
    });
    expect(persisted).not.toHaveProperty('backendTarget');
    expect(persisted).not.toHaveProperty('backendTargetV2');
    expect(JSON.stringify(persisted)).not.toContain('ohMyPi');

    const reread = SessionRunnerRespawnDescriptorV1Schema.parse(persisted);
    const respawnOptions = buildSpawnSessionOptionsFromRespawnDescriptorV1(reread);
    expect(respawnOptions).toMatchObject({
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.ohmypi',
          localId: 'ohmypi',
        },
      },
      runtimeDescriptorV1: {
        agentId: 'ohMyPi',
      },
    });
    expect(respawnOptions).not.toHaveProperty('backendTarget');
  });

  it('imports the predecessor Oh My Pi continuation envelope and rewrites it structurally', () => {
    const imported = SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'builtInAgent',
        agentId: 'ohMyPi',
      },
      modelId: 'anthropic/claude-sonnet-4-6',
      modelUpdatedAt: 42,
      agentRuntimeDescriptorV1: {
        v: 1,
        providerId: 'ohMyPi',
        provider: {
          backendMode: 'acp',
          vendorSessionId: 'omp-session-1',
        },
      },
    });

    expect(imported).toMatchObject({
      backendTarget: {
        kind: 'builtInAgent',
        agentId: 'ohMyPi',
      },
      runtimeDescriptorV1: {
        agentId: 'ohMyPi',
        agent: {
          backendMode: 'acp',
          vendorSessionId: 'omp-session-1',
        },
      },
      modelSelection: {
        ref: {
          agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
        },
      },
    });

    const persisted = writeSessionRunnerRespawnDescriptorForPersistence(imported);
    expect(persisted).toMatchObject({
      agentIdentity: {
        pluginId: 'happier.agent.ohmypi',
        localId: 'ohmypi',
      },
      runtimeDescriptorV1: {
        agentIdentity: {
          pluginId: 'happier.agent.ohmypi',
          localId: 'ohmypi',
        },
      },
    });
    expect(JSON.stringify(persisted)).not.toContain('ohMyPi');
  });

  it('imports a flat Oh My Pi continuation selection key once', () => {
    expect(SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'builtInAgent',
        agentId: 'ohMyPi',
      },
      modelSelection: {
        v: 1,
        updatedAt: 42,
        ref: {
          agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
          providerConnectionId: null,
          modelId: 'anthropic/claude-sonnet-4-6',
        },
      },
    })).toMatchObject({
      modelSelection: {
        ref: {
          agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
        },
      },
    });
  });

  it('writes Provider-bound continuity under a version the predecessor V1 reader rejects', () => {
    const providerBindingMetadataV1 = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_work'),
      contributionKey: 'plugin.openrouter/openrouter',
      connectionRevision: 3,
      model: { id: 'vendor/model', name: 'Vendor model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'openrouter',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      managedPurposeBindings: {
        v: 1 as const,
        bindings: [{
          purpose: {
            consumer: {
              pluginId: 'happier.provider.gateway',
              localId: 'gateway',
            },
            purpose: 'upstream',
          },
          target: {
            kind: 'group' as const,
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            groupId: 'team',
          },
        }],
      },
      displaySnapshot: {
        providerName: 'OpenRouter',
        connectionName: 'Work',
        connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1,
        updatedAt: 9,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: providerBindingMetadataV1.connectionId,
          modelId: 'vendor/model',
        },
      },
      providerBindingMetadataV1,
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({ version: 2, providerBindingMetadataV1 });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(false);
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse(descriptor).success).toBe(true);
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      ...descriptor!,
      backendTargetV2: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    }).success).toBe(false);
  });

  it('accepts the predecessor V1 native vector and keeps native V1 writes readable by that predecessor', () => {
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(
      REMOTE_DEV_NATIVE_RESPAWN_DESCRIPTOR_V1,
    ).success).toBe(true);
    expect(SessionRunnerRespawnDescriptorV1Schema.parse(
      REMOTE_DEV_NATIVE_RESPAWN_DESCRIPTOR_V1,
    ).modelSelection).toEqual({
      v: 1,
      updatedAt: 7,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: null,
        modelId: 'legacy-native',
      },
    });

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1,
        updatedAt: 8,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: null,
          modelId: 'native-current',
        },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      modelId: 'native-current',
      modelUpdatedAt: 8,
    });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(true);
  });

  it('writes configured native V1 targets in the predecessor shape and restores the canonical target', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
      },
      modelSelection: {
        v: 1,
        updatedAt: 9,
        ref: {
          agentTargetKey: 'backend:review-bot:configured:review-bot',
          providerConnectionId: null,
          modelId: 'native-configured',
        },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      modelId: 'native-configured',
      modelUpdatedAt: 9,
    });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(true);
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!)).toMatchObject({
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
    });
    expect(descriptor).not.toHaveProperty('backendTargetV2');
  });

  it('normalizes configured runtime carriers to the same executable definition', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: {
        kind: 'backend',
        backendId: 'customAcpRuntimeCarrier',
        configuredBackendId: 'kiro',
        sourceKind: 'configured',
      },
      modelSelection: {
        v: 1,
        updatedAt: 10,
        ref: {
          agentTargetKey: 'backend:customAcpRuntimeCarrier:configured:kiro',
          providerConnectionId: null,
          modelId: 'native-configured',
        },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'kiro' },
      modelId: 'native-configured',
      modelUpdatedAt: 10,
    });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(true);
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!)).toMatchObject({
      backendTarget: {
        kind: 'backend',
        backendId: 'kiro',
        configuredBackendId: 'kiro',
        sourceKind: 'configured',
      },
      modelSelection: {
        ref: {
          agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:kiro',
        },
      },
    });
  });

  it('imports equivalent configured target carriers and rejects contradictory definitions', () => {
    const backendTarget = { kind: 'configuredAcpBackend' as const, backendId: 'kiro' };
    const backendTargetV2 = {
      kind: 'backend' as const,
      backendId: 'customAcpRuntimeCarrier',
      configuredBackendId: 'kiro',
      sourceKind: 'configured' as const,
    };
    const modelSelection = {
      v: 1 as const,
      updatedAt: 10,
      ref: {
        agentTargetKey: 'backend:customAcpRuntimeCarrier:configured:kiro',
        providerConnectionId: null,
        modelId: 'native-configured',
      },
    };

    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget,
      backendTargetV2,
      modelSelection,
    }).success).toBe(true);
    expect(SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget,
      modelSelection,
    }).modelSelection?.ref.agentTargetKey).toBe('agent:happier.agent.custom-acp/custom-acp:definition:kiro');
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget,
      modelSelection: {
        ...modelSelection,
        ref: { ...modelSelection.ref, agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot' },
      },
    }).success).toBe(false);
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTargetV2,
    }).success).toBe(false);
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget,
      backendTargetV2: {
        kind: 'backend',
        backendId: 'customAcpRuntimeCarrier',
        configuredBackendId: '   ',
      },
    }).success).toBe(false);
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget,
      backendTargetV2: {
        kind: 'backend',
        backendId: 'customAcpRuntimeCarrier',
        configuredBackendId: 'review-bot',
      },
    }).success).toBe(false);
  });

  it('writes the predecessor runtime-learned vendor resume identity without inventing a spawn-time resume', () => {
    const buildWithPredecessorVendorResumeOption = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions as unknown as (
      spawnOptions: SpawnSessionOptions,
      options: Readonly<{ vendorResumeId?: string }>,
    ) => ReturnType<typeof buildSessionRunnerRespawnDescriptorV1FromSpawnOptions>;

    const descriptor = buildWithPredecessorVendorResumeOption({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
    }, {
      // The Agent minted this id. A persisted respawn descriptor is what a cold
      // daemon hands back to it, so it must carry the exact bytes -- surrounding
      // whitespace, newline and base64 punctuation included.
      vendorResumeId: '  provider\nses/AB+cd==  ',
    });

    expect(descriptor).toMatchObject({
      version: 1,
      vendorResumeId: '  provider\nses/AB+cd==  ',
    });
    expect(descriptor).not.toHaveProperty('resume');
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(true);
  });

  it('round-trips non-secret provider binding continuity metadata through planned respawns', () => {
    const providerBindingMetadataV1 = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_work'),
      contributionKey: 'plugin.openrouter/openrouter',
      connectionRevision: 3,
      model: { id: 'vendor/model', name: 'Vendor model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'openrouter',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      managedPurposeBindings: {
        v: 1 as const,
        bindings: [{
          purpose: {
            consumer: {
              pluginId: 'happier.provider.gateway',
              localId: 'gateway',
            },
            purpose: 'upstream',
          },
          target: {
            kind: 'group' as const,
            service: {
              pluginId: 'happier.connected-account.openai',
              localId: 'openai',
            },
            groupId: 'team',
          },
        }],
      },
      displaySnapshot: {
        providerName: 'OpenRouter',
        connectionName: 'Work',
        connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const spawnOptions = {
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      modelSelection: {
        v: 1 as const,
        updatedAt: 9,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: providerBindingMetadataV1.connectionId,
          modelId: 'vendor/model',
        },
      },
      providerBindingMetadataV1,
    } as SpawnSessionOptions & { providerBindingMetadataV1: typeof providerBindingMetadataV1 };

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toMatchObject({ providerBindingMetadataV1 });
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!)).toMatchObject({ providerBindingMetadataV1 });
  });

  it('refuses orphaned Provider continuity metadata instead of respawning as native', () => {
    const orphanedBinding = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_work'),
      contributionKey: 'plugin.openrouter/openrouter',
      connectionRevision: 3,
      model: { id: 'provider-model', name: 'Provider model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'openrouter',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: {
        providerName: 'OpenRouter', connectionName: 'Work', connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const raw = {
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      providerBindingMetadataV1: orphanedBinding,
    };

    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse(raw).success).toBe(false);
    expect(buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(raw)).toBeNull();
  });

  it('leaves a gateway choice to the Session record while a shared Team account paid for the start', () => {
    const started: SpawnSessionOptions = { directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'claude' },
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'shared' } } };
    const paidByTeam: SpawnSessionOptions = { ...started, teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
      resourceId: 'resource', teamId: 'team', expectedResourceRevision: 2, deliveryMode: 'brokered' }] };
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(paidByTeam);
    expect(descriptor).toMatchObject({ directory: '/tmp/project' });
    expect(descriptor).not.toHaveProperty('modelSelection');
    // A surviving runner still holds the shared account's old address after a daemon restart.
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!).teamCredentialBindings).toEqual([
      { ...paidByTeam.teamCredentialBindings![0], providerModelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'shared' } }]);
    // The second restart rebuilds the record from the restored options, which hold no model choice.
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(restored)?.teamCredentialBindings).toEqual(restored.teamCredentialBindings);
    // Without that account the gateway itself must have been opened.
    expect(buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(started)).toBeNull();
  });

  it('remembers across a daemon restart that a shared account of the chosen pool pays, until the model changes', () => {
    const agentTargetKey = 'agent:happier.agent.claude/claude';
    const binding = { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 2, deliveryMode: 'brokered' } as const;
    const started: SpawnSessionOptions = { directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'claude' },
      teamCredentialBindings: [binding],
      modelSelection: { v: 2, updatedAt: 1, ref: { source: 'connected_account', agentTargetKey, modelId: 'shared', endpointTemplateId: 'api',
        purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' } } } };
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(started)!;
    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse(
      writeSessionRunnerRespawnDescriptorForPersistence(descriptor)));
    expect(restored.teamCredentialBindings).toEqual([binding]);
    const moved = replaceSessionRunnerRespawnModelBinding(descriptor, { ...started, teamCredentialBindings: undefined,
      modelSelection: { v: 1, updatedAt: 2, ref: { agentTargetKey, providerConnectionId: null, modelId: 'own' } } })!;
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(moved)).not.toHaveProperty('teamCredentialBindings');
  });

  it('refuses stale Provider binding continuity when the respawn selection is explicitly native', () => {
    const providerBindingMetadataV1 = {
      v: 1 as const, connectionId: ProviderConnectionIdSchema.parse('pc_old'),
      contributionKey: 'plugin:old:old', connectionRevision: 1,
      protocol: 'openai-responses' as const, materialization: 'engineConfig' as const,
      adapterBindingKey: 'old', compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: { providerName: 'Old', connectionName: 'Old', connectionRole: 'default' as const, connectionDisplayNameMode: 'automatic' as const },
    };
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1, updatedAt: 10,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'native-model' },
      },
      providerBindingMetadataV1,
    });

    expect(descriptor).toBeNull();
  });

  it('round-trips paired provider-bound model identity and reads deployed bare descriptors as native', () => {
    const providerBindingMetadataV1 = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_work'),
      contributionKey: 'plugin.openrouter/openrouter',
      connectionRevision: 3,
      model: { id: 'provider-model', name: 'Provider model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'openrouter',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: {
        providerName: 'OpenRouter', connectionName: 'Work', connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const spawnOptions = {
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1,
        updatedAt: 42,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
          modelId: 'provider-model',
        },
      },
      providerBindingMetadataV1,
    } satisfies SpawnSessionOptions;
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);
    expect(descriptor?.modelSelection).toEqual(spawnOptions.modelSelection);
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!).modelSelection).toEqual(spawnOptions.modelSelection);

    expect(SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: spawnOptions.backendTarget,
      modelId: 'legacy-native',
      modelUpdatedAt: 7,
    }).modelSelection).toEqual({
      v: 1,
      updatedAt: 7,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'legacy-native' },
    });
  });

  it('rejects a malformed canonical model selection instead of falling back to a legacy native model', () => {
    expect(SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: {
        v: 1,
        updatedAt: 8,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_work',
          modelId: '',
        },
      },
      modelId: 'legacy-native',
      modelUpdatedAt: 7,
    }).success).toBe(false);
  });

  it('canonicalizes legacy agentRuntimeDescriptorV1 respawn carriers onto runtimeDescriptorV1', () => {
    const descriptor = SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      agentRuntimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: {
          backendMode: 'appServer',
          providerSessionId: 'runtime-thread',
        },
      },
    });

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'runtime-thread',
        },
      },
    });
    expect(descriptor).not.toHaveProperty('agentRuntimeDescriptorV1');

    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor)).toMatchObject({
      directory: '/tmp/repo',
      approvedNewDirectoryCreation: true,
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'runtime-thread',
        },
      },
    });
  });

  it('supersedes a released flat codexBackendMode hint with an admitted runtimeDescriptorV1', () => {
    const parsed = SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      codexBackendMode: 'acp',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
    });

    expect(parsed.success).toBe(true);
    const descriptor = parsed.success ? parsed.data : null;
    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
    });
    expect(descriptor).not.toHaveProperty('codexBackendMode');
  });

  it('round-trips canonical MCP selection through the respawn descriptor', () => {
    const spawnOptions = {
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      resume: 'vendor-session-1',
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      } },
    } satisfies SpawnSessionOptions;

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      } },
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      resume: 'vendor-session-1',
      approvedNewDirectoryCreation: true,
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      } },
    });
  });

  it('round-trips existingSessionId through the respawn descriptor', () => {
    const spawnOptions = {
      directory: '/tmp/repo ',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      existingSessionId: 'sess-existing-runtime',
    } satisfies SpawnSessionOptions;

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo ',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      existingSessionId: 'sess-existing-runtime',
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo ',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      existingSessionId: 'sess-existing-runtime',
      approvedNewDirectoryCreation: true,
    });
  });

  it('round-trips connected-service materialization identity through the respawn descriptor', () => {
    const identity = {
      v: 1,
      id: 'csm_respawn',
      createdAt: 123,
    };
    const identityJson = JSON.stringify(identity);
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServiceMaterializationIdentityV1: identity,
      environmentVariables: {
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: identityJson,
      },
    } as SpawnSessionOptions & Record<string, unknown>);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      connectedServiceMaterializationIdentityV1: identity,
      environmentVariables: {
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: identityJson,
      },
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServiceMaterializationIdentityV1: identity,
      environmentVariables: {
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: identityJson,
      },
      approvedNewDirectoryCreation: true,
    });
  });

  it('round-trips windows terminal modes through the respawn descriptor', () => {
    const spawnOptions = {
      directory: 'C:\\repo',
      terminal: {
        mode: 'windows_terminal',
      },
      windowsRemoteSessionLaunchMode: 'windows_terminal',
      windowsRemoteSessionConsole: 'visible',
      windowsTerminalWindowName: 'happier-qa',
    } satisfies SpawnSessionOptions;

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: 'C:\\repo',
      terminal: {
        mode: 'windows_terminal',
      },
      windowsRemoteSessionLaunchMode: 'windows_terminal',
      windowsRemoteSessionConsole: 'visible',
      windowsTerminalWindowName: 'happier-qa',
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: 'C:\\repo',
      terminal: {
        mode: 'windows_terminal',
      },
      windowsRemoteSessionLaunchMode: 'windows_terminal',
      windowsRemoteSessionConsole: 'visible',
      windowsTerminalWindowName: 'happier-qa',
      approvedNewDirectoryCreation: true,
    });
  });

  it('round-trips zellij topology through the respawn descriptor', () => {
    const spawnOptions = {
      directory: '/tmp/repo',
      terminal: {
        mode: 'zellij',
      },
    } satisfies SpawnSessionOptions;

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      terminal: {
        mode: 'zellij',
      },
    });
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!)).toMatchObject({
      directory: '/tmp/repo',
      terminal: {
        mode: 'zellij',
      },
    });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(false);
  });

  it('round-trips Herdr terminal placement through the respawn descriptor', () => {
    const spawnOptions = {
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      terminal: {
        mode: 'herdr',
        herdr: { sessionName: 'work' },
      },
    } satisfies SpawnSessionOptions;

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);

    expect(descriptor?.terminal).toEqual(spawnOptions.terminal);
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!).terminal).toEqual(spawnOptions.terminal);
  });

  it('tolerates newer persisted respawn fields while preserving known ones', () => {
    const parsed = SessionRunnerRespawnDescriptorV1Schema.safeParse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      futureFlag: true,
    });

    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data : null).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    });
  });

  it('fails closed when a V1 backendTarget carrier is injected into canonical spawn options before respawn persistence', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' } as never,
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
    });
    expect(descriptor?.backendTarget).toBeUndefined();
  });

  it('persists current Codex runtime selection only through runtimeDescriptorV1', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });
    expect(descriptor).not.toHaveProperty('codexBackendMode');
    expect(descriptor).not.toHaveProperty('experimentalCodexAcp');
    const persisted = writeSessionRunnerRespawnDescriptorForPersistence(descriptor!);
    expect(persisted).toHaveProperty('runtimeDescriptorV1');
    expect(persisted).not.toHaveProperty('agentRuntimeDescriptorV1');
    expect(persisted).not.toHaveProperty('codexBackendMode');

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored).not.toHaveProperty('codexBackendMode');
    expect(restored).not.toHaveProperty('experimentalCodexAcp');
  });

  it('hydrates released experimentalCodexAcp descriptors onto runtimeDescriptorV1', () => {
    const descriptor = SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      experimentalCodexAcp: true,
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });
    expect(descriptor).not.toHaveProperty('codexBackendMode');
    expect(descriptor).not.toHaveProperty('experimentalCodexAcp');

    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored).not.toHaveProperty('codexBackendMode');
    expect(restored).not.toHaveProperty('experimentalCodexAcp');
  });

  it('hydrates released experimentalCodexResume descriptors onto runtimeDescriptorV1', () => {
    const descriptor = SessionRunnerRespawnDescriptorV1Schema.parse({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      experimentalCodexResume: true,
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });
    expect(descriptor).not.toHaveProperty('codexBackendMode');
    expect(descriptor).not.toHaveProperty('experimentalCodexResume');

    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored).not.toHaveProperty('codexBackendMode');
  });

  it('round-trips a current Codex runtime descriptor without a legacy mode shadow', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
    });
    expect(descriptor).not.toHaveProperty('codexBackendMode');

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored).not.toHaveProperty('codexBackendMode');
  });

  it('round-trips the fresh-session spawn nonce through daemon restart continuity', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      spawnNonce: '  nonce-survives-restart  ',
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      spawnNonce: 'nonce-survives-restart',
    });
    expect(REMOTE_DEV_RESPAWN_DESCRIPTOR_V1_READER.safeParse(descriptor).success).toBe(true);
    expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!)).toMatchObject({
      spawnNonce: 'nonce-survives-restart',
    });
  });

  it('round-trips agent mode overrides through the respawn descriptor', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      agentModeId: 'plan',
      agentModeUpdatedAt: 42,
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      agentModeId: 'plan',
      agentModeUpdatedAt: 42,
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      agentModeId: 'plan',
      agentModeUpdatedAt: 42,
      approvedNewDirectoryCreation: true,
    });
  });

  it('round-trips session config-option overrides without workspace context through the respawn descriptor', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 10,
        overrides: {
          speed: { updatedAt: 10, value: 'fast' },
        },
      },
    } satisfies SpawnSessionOptions);

    expect(descriptor).toMatchObject({
      version: 1,
      directory: '/tmp/repo',
      sessionConfigOptionOverrides: {
        v: 1,
        overrides: {
          speed: { value: 'fast' },
        },
      },
    });

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!);
    expect(restored).toMatchObject({
      directory: '/tmp/repo',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      sessionConfigOptionOverrides: {
        v: 1,
        overrides: {
          speed: { value: 'fast' },
        },
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored).not.toHaveProperty('workspaceId');
    expect(restored).not.toHaveProperty('workspaceLocationId');
    expect(restored).not.toHaveProperty('workspaceCheckoutId');
  });

  it('persists safe respawn environment variables and seals the rest for continuity', () => {
    const credentials = {
      type: 'dataKey' as const,
      machineKey: new Uint8Array(32).fill(7),
    };

    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(
      {
        directory: '/tmp/repo',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        environmentVariables: {
          CLAUDE_CONFIG_DIR: '/tmp/claude-config',
          CODEX_HOME: '/tmp/codex-home',
          CODEX_SQLITE_HOME: '/tmp/codex-state',
          OPENAI_API_KEY: 'test-key',
        },
        connectedServices: {
          v: 1,
          bindings: {
            codex: { profileId: 'work' },
          },
        },
      } satisfies SpawnSessionOptions,
      {
        accountContent: {
          material: credentials,
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        },
      },
    );

    expect(descriptor).toMatchObject({
      environmentVariables: {
        CLAUDE_CONFIG_DIR: '/tmp/claude-config',
        CODEX_HOME: '/tmp/codex-home',
        CODEX_SQLITE_HOME: '/tmp/codex-state',
      },
      connectedServices: {
        bindings: {
          codex: { profileId: 'work' },
        },
      },
    });
    expect(descriptor).toMatchObject({
      sealedEnvironmentVariables: {
        format: 'account_scoped_v1',
        ciphertext: expect.any(String),
      },
    });
    expect(descriptor?.environmentVariables).not.toHaveProperty('OPENAI_API_KEY');

    const restored = buildSpawnSessionOptionsFromRespawnDescriptorV1(descriptor!, {
      encryptionMaterial: credentials,
    });
    expect(restored).toMatchObject({
      connectedServices: {
        bindings: {
          codex: { profileId: 'work' },
        },
      },
      environmentVariables: {
        CLAUDE_CONFIG_DIR: '/tmp/claude-config',
        CODEX_HOME: '/tmp/codex-home',
        CODEX_SQLITE_HOME: '/tmp/codex-state',
        OPENAI_API_KEY: 'test-key',
      },
      approvedNewDirectoryCreation: true,
    });
    expect(restored.environmentVariables).toMatchObject({
      OPENAI_API_KEY: 'test-key',
    });
  });

  it.each([
    ['small', 'token-only-secret'],
    ['large', 'token-only-secret'.repeat(3_200)],
  ])('restores a %s sealed launch environment from the persisted marker', async (_size, secret) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-respawn-device-secret-'));
    try {
      const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({
        path: join(home, 'device-local-secret-key.json'),
      });
      const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(
        {
          directory: '/tmp/repo',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          environmentVariables: {
            CODEX_HOME: '',
            LOWCLI_EMPTY: '',
            OPENAI_API_KEY: `${secret} \n`,
          },
        },
        { deviceLocalSecretStorage },
      );

      expect(descriptor?.sealedEnvironmentVariables).toMatchObject({
        format: 'device_local_v1',
        ciphertext: expect.any(String),
      });
      expect(descriptor?.sealedEnvironmentVariables?.ciphertext).not.toContain(
        'token-only-secret',
      );
      const persisted = writeSessionRunnerRespawnDescriptorForPersistence(descriptor!);
      const restored = SessionRunnerRespawnDescriptorV1Schema.parse(JSON.parse(JSON.stringify(persisted)));
      expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(restored, {
        deviceLocalSecretStorage,
      }).environmentVariables).toEqual({
        CODEX_HOME: '',
        LOWCLI_EMPTY: '',
        OPENAI_API_KEY: `${secret} \n`,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('builds tracked respawn environment variables from expanded env plus safe child runtime locators only', () => {
    const identityJson = JSON.stringify({ v: 1, id: 'csm_child_env', createdAt: 321 });
    expect(buildTrackedSessionRespawnEnvironmentVariables({
      expandedEnvironmentVariables: {
        OPENAI_API_KEY: 'sk-openai',
        ANTHROPIC_AUTH_TOKEN: 'sk-anthropic',
        CODEX_HOME: '/tmp/codex-home',
      },
      extraEnvForChild: {
        CLAUDE_CONFIG_DIR: '/tmp/claude-config',
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: identityJson,
        HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON: '["OPENAI_API_KEY"]',
        HAPPIER_SESSION_REQUESTED_DIRECTORY: '/tmp/repo',
        HAPPIER_CODEX_BACKEND_MODE: 'acp',
      },
    })).toEqual({
      OPENAI_API_KEY: 'sk-openai',
      ANTHROPIC_AUTH_TOKEN: 'sk-anthropic',
      CODEX_HOME: '/tmp/codex-home',
      CLAUDE_CONFIG_DIR: '/tmp/claude-config',
      [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: identityJson,
    });
  });

  it('never persists provider-owned values even when their keys are otherwise safe respawn locators', () => {
    expect(buildTrackedSessionRespawnEnvironmentVariables({
      expandedEnvironmentVariables: {
        PROFILE_ONLY: 'profile-value',
      },
      extraEnvForChild: {
        CODEX_HOME: '/tmp/provider-secret-home',
        CLAUDE_CONFIG_DIR: '/tmp/provider-secret-config',
        HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON: '["CODEX_HOME","CLAUDE_CONFIG_DIR"]',
      },
      excludedEnvironmentVariableKeys: ['codex_home', 'CLAUDE_CONFIG_DIR'],
    })).toEqual({
      PROFILE_ONLY: 'profile-value',
    });
  });

});
