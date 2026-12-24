import { prepareExecuteSpawnSessionRequest } from '@/daemon/startup/prepareExecuteSpawnSessionRequest';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { ensureSessionDirectory } from '@/daemon/startup/ensureSessionDirectory';

import {
  SPAWN_SESSION_ERROR_CODES,
  projectSpawnValidationFailure,
  type SpawnSessionOptions,
  type SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { SESSION_PROJECT_FILES_OPEN_CHILDREN_V1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { invokeReviewedProjectOpen } from '@/workspaces/activation/invokeReviewedProjectOpen';

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    getLogPath: () => '/tmp/happier-spawn-test.log',
  },
}));

import { createSpawnNewSessionLifecycleActionHandler } from './createSpawnNewSessionLifecycleActionHandler';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';

// Native process lifecycle boundary; resume now observes construction after its webhook.
const nativeStartup = {
  stopSession: async () => true,
  awaitAgentSessionOpen: async ({ sessionId }: { sessionId: string }) => ({
    status: 'opened' as const, request: { kind: 'create' as const, sessionId, cwd: '/tmp/project' },
  }),
};

describe('createSpawnNewSessionLifecycleActionHandler', () => {
  it('keeps admitted spawn authority invocation-only for the exact native credential child', async () => {
    const input = { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } };
    const target = { kind: 'machine' as const, machineId: 'guest' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'spawn-native', target, input };
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-home-proof', binding: {
      serverIdentityId: 'home', accountId: 'member', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId: 'session.spawn_new', requestId: 'spawn-native', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      machineId: 'guest', custodianAccountId: 'member', installationId: 'guest-installation', target, accountEncryptionMode: 'plain',
    } });
    const machineAdmission = { actorAccountId: 'member', custodianAccountId: 'member', machineId: 'guest',
      installationId: 'guest-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const verifyMachineAdmissionCurrent = async () => true;
    let launched: SpawnSessionOptions | undefined;
    const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launched = options;
      return { type: 'success', sessionId: 'session-native' };
    } });
    expect(await handler(input, { machineAdmission, verifyMachineAdmissionCurrent, callerInputAuthorization,
      originalActionEnvelope })).toMatchObject({ type: 'success' });
    expect(launched?.spawnActionContext).toMatchObject({ callerInputAuthorization, originalActionEnvelope, machineAdmission });
    expect(launched?.spawnActionContext?.verifyMachineAdmissionCurrent).toBe(verifyMachineAdmissionCurrent);
    const environment = await resolveSpawnChildEnvironment({ options: launched!, processEnv: {}, profileEnvironmentVariables: {},
      daemonSpawnHooks: null, logDebug() {}, logInfo() {}, logWarn() {} });
    expect(JSON.stringify(environment)).not.toContain('admitted-home-proof');
    expect(await handler({ ...input, spawnActionContext: launched?.spawnActionContext })).toMatchObject({
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
  });
  it.each([false, true])('accepts the canonical Agent target without a legacy backend target (model selection: %s)', async withModel => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const modelSelection = { v: 1 as const, updatedAt: 1791524847849,
      ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' } };
    // Physical Session runner launch is the boundary. Request admission remains real.
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId: 'agent-session' }));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    expect(await handler({ directory: '/home/ubuntu', agentTarget, ...(withModel ? { modelSelection } : {}) }))
      .toMatchObject({ type: 'success', sessionId: 'agent-session' });
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({ agentTarget, ...(withModel ? { modelSelection } : {}) });
    expect(spawnSession.mock.calls[0]?.[0].backendTarget).toBeUndefined();
  });

  it('refuses a fresh private spawn with an unadmitted Preset before launching', async () => {
    const launch = vi.fn();
    const start = createSpawnNewSessionLifecycleActionHandler({
      spawnSession: async options => {
        const admitted = await prepareExecuteSpawnSessionRequest({
          request: { options, credentials: { token: 'test-owner', encryption: null } },
          validateEnvVarRecordStrict,
        });
        if ('type' in admitted) return admitted;
        launch();
        return { type: 'success', sessionId: 'unexpected-session' };
      },
    });

    expect(await start({ directory: '/repo', profileId: 'focused',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServices: { v: 2, bindingsByServiceId: {} },
    })).toMatchObject({ type: 'error', errorDetail: { code: 'invalid_params' } });
    expect(launch).not.toHaveBeenCalled();
  });

  it('rejects a model selected for another canonical Agent before runner launch', async () => {
    const spawnSession = vi.fn();
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    expect(await handler({ directory: '/home/ubuntu',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: null, modelId: 'gpt-5' } },
    })).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('keeps legacy backend model admission normalized by the same spawn schema', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId: 'legacy-session' }));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    expect(await handler({ directory: '/home/ubuntu',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      modelId: ' claude-haiku-4-5 ', modelUpdatedAt: 1,
    })).toMatchObject({ type: 'success', sessionId: 'legacy-session' });
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject({
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: null, modelId: 'claude-haiku-4-5' } },
    });
  });

  it('does not launch an admitted foreign requester with the custodian Account', async () => {
    const launched: SpawnSessionOptions[] = [];
    // Process launch is the boundary; Machine admission has already been verified by RPC transport.
    const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async (options) => {
      launched.push(options);
      return { type: 'success', sessionId: 'wrong-owner-session' };
    } });
    expect(await handler({ directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } }, {
      machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true,
    })).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE });
    expect(launched).toEqual([]);
  });

  it('stamps requester attribution only from current admitted owner context, not author fields', async () => {
    let launched: SpawnSessionOptions | undefined;
    const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async (options) => {
      launched = options;
      return { type: 'success', sessionId: 'owner-session' };
    } });
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine',
      installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const input = { directory: '/repo', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } };
    expect(await handler(input, { machineAdmission, verifyMachineAdmissionCurrent: async () => true }))
      .toMatchObject({ type: 'success', sessionId: 'owner-session' });
    expect(launched).toMatchObject({ requesterWorkAttributionV1: {
      serverId: 'home', accountId: 'alice', machineId: 'machine', installationId: 'installation',
    } });
    launched = undefined;
    expect(await handler(input, { machineAdmission, verifyMachineAdmissionCurrent: async () => false }))
      .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE });
    expect(launched).toBeUndefined();
    expect(await handler({ ...input, requesterWorkAttributionV1: { serverId: 'home', accountId: 'bob',
      machineId: 'machine', installationId: 'installation' } })).toMatchObject({
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(await handler({ ...input, requesterSessionRuntimeContext: { credentials: { token: 'authored' } } }))
      .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
  });

  it('forwards a validated tool policy to the daemon launch and rejects malformed policy before spawning', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId: 'policy-session' }));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const policy = { allowedTools: ['mcp__wilson-intake__*'], unlistedTools: 'deny' };
    const input = { directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'test-agent', configuredBackendId: 'test-agent', sourceKind: 'configured' },
      ...policy };
    await expect(handler(input)).resolves.toMatchObject({ type: 'success' });
    expect(spawnSession.mock.calls[0]?.[0]).toMatchObject(policy);
    await expect(handler({ ...input, unlistedTools: 'allow' })).resolves.toMatchObject({
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(spawnSession).toHaveBeenCalledTimes(1);
  });
  it('creates a Bot through admitted daemon spawn controls before Agent startup without an instruction document', async () => {
    const identity = { bot: { kind: 'bot' }, createdAsBot: true };
    let initialMetadata: unknown;
    // A configured test Agent avoids probing a host-installed CLI. Process launch
    // is the boundary; admission, child env and metadata creation stay real.
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession: async (options) => {
      const environment = await resolveSpawnChildEnvironment({
        options, processEnv: {}, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      if (!environment.ok) throw new Error(environment.errorMessage);
      const childEnvironment = buildSpawnChildProcessEnv({ processEnv: {}, extraEnv: environment.extraEnvForChild });
      initialMetadata = createSessionMetadata({
        flavor: 'test-agent', machineId: 'machine-1', directory: options.directory,
        launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: childEnvironment }),
      }).metadata;
      return { type: 'success', sessionId: 'bot-session' };
    } });
    const createdBot = await handler({ directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'test-agent', configuredBackendId: 'test-agent', sourceKind: 'configured' },
      identity, memoryEnabled: false });
    expect(createdBot, JSON.stringify(createdBot)).toMatchObject({
      type: 'success', sessionId: 'bot-session',
    });
    expect(initialMetadata).toMatchObject({ ...identity, work: { memoryEnabled: false } });
    expect(initialMetadata).not.toHaveProperty('work.memoryDocRef');
    expect(await handler({ directory: '/tmp/project', identity, existingSessionId: 'retained-session' })).toMatchObject({
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
  });
  it('materializes fresh managed allocations without ordinary directory approval', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-managed-spawn-'));
    try {
      const directories = createManagedSessionDirectories({ activeServerDir });
      const sessionCreationTag = deriveSessionCreationTagV1({
        callerCreationNamespace: 'user', creationKey: 'managed-first-send',
      });
      const allocation = directories.prepareForCreation({ sessionCreationTag });
      // Process launch is the boundary; directory admission uses the real owners.
      const handler = createSpawnNewSessionLifecycleActionHandler({
        spawnSession: async (options) => {
          const prepared = options.directoryKind === 'managed'
            ? await directories.prepareForSpawn(options)
            : await ensureSessionDirectory({
              directory: options.directory,
              approvedNewDirectoryCreation: options.approvedNewDirectoryCreation ?? false,
            });
          if (!prepared.ok) return 'response' in prepared ? prepared.response : {
            type: 'error', errorCode: prepared.errorCode, errorMessage: 'Managed allocation unavailable',
          };
          return { type: 'success', sessionId: 'managed-created' };
        },
      });
      await expect(handler({
        directory: allocation.directory,
        directoryKind: 'managed',
        sessionCreationTag,
        approvedNewDirectoryCreation: false,
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      })).resolves.toEqual({ type: 'success', sessionId: 'managed-created' });
      await expect(access(allocation.directory)).resolves.toBeUndefined();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
  it('acknowledges a cancellation signal before spawning a process', async () => {
    const spawnSession = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    await expect(handler({
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    }, { signal: controller.signal })).resolves.toEqual({
      type: 'error',
      errorCode: 'cancelled',
      errorMessage: 'cancelled',
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('preserves accepted spawn identity for method-specific RPC projection', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      spawnNonce: 'spawn-nonce-1',
      sessionIdStatus: 'pending',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    await expect(handler({
      directory: '/tmp/project',
      spawnNonce: 'spawn-nonce-1',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    })).resolves.toEqual({
      type: 'success',
      spawnNonce: 'spawn-nonce-1',
      sessionIdStatus: 'pending',
    });
  });

  it('validates and forwards the canonical Team credential binding to the daemon spawn owner', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-created',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const teamCredentialBinding = {
      v: 1 as const,
      slot: { kind: 'provider_model' as const },
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      deliveryMode: 'brokered' as const,
    };

    await expect(handler({
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      teamCredentialBindings: [teamCredentialBinding],
    })).resolves.toEqual({ type: 'success', sessionId: 'session-created' });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ teamCredentialBindings: [teamCredentialBinding] }));

    await expect(handler({
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      teamCredentialBindings: [{ ...teamCredentialBinding, unexpected: true }],
    })).resolves.toEqual(expect.objectContaining({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    }));
    expect(spawnSession).toHaveBeenCalledTimes(1);
  });

  it('forwards the admitted creation identity, immutable recipe, and initial title to the daemon owner', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-created',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession, ...nativeStartup });
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: 'creation-1',
    });
    const secretReferenceOverlay = {
      v: 1 as const,
      bindings: {
        ANTHROPIC_API_KEY: {
          ref: 'happier:shared-secret:v1:shared-anthropic',
          revision: 7,
        },
      },
    };
    const sessionCreationCorrespondence = SessionCreationCorrespondenceV1Schema.parse({
      v: 1,
      sessionCreationTag,
      recipe: {
        execution: { machineId: 'machine-exact', directory: { kind: 'path', path: '/tmp/project' } },
        organization: { folderId: 'folder-original', tagIds: ['tag-original'] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
        modelSelection: null,
        profileId: 'profile-shared',
        allowedTools: ['mcp__wilson-intake__*'],
        unlistedTools: 'deny',
        identity: { bot: { kind: 'bot' }, createdAsBot: true },
        memoryEnabled: false,
        secretReferenceOverlay,
        requestedPermissionMode: null,
        agentModeId: null,
        configuration: null,
        connectedServices: null,
        capabilitySelection: null,
        transcriptStorage: null,
        terminal: null,
        agentSessionStartupInstructionsMarkerV1: null,
        checkout: null,
      },
    });

    const createdSession = await handler({
      directory: '/tmp/project',
      machineId: 'machine-exact',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      sessionCreationTag,
      sessionCreationCorrespondence,
      initialTitle: 'Atomic initial title',
    });
    expect(createdSession, JSON.stringify(createdSession)).toEqual({ type: 'success', sessionId: 'session-created' });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionCreationTag,
      sessionCreationCorrespondence,
      profileId: 'profile-shared',
      allowedTools: ['mcp__wilson-intake__*'],
      unlistedTools: 'deny',
      secretReferenceOverlay,
      initialTitle: 'Atomic initial title',
      identity: { bot: { kind: 'bot' }, createdAsBot: true },
      memoryEnabled: false,
    }));
    await expect(handler({ directory: '/tmp/project', sessionCreationTag,
      sessionCreationCorrespondence, memoryEnabled: true })).resolves.toMatchObject({
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    // A retained birth recipe is retry evidence, not authority to reset an attached Session.
    await expect(handler({ directory: '/tmp/project', existingSessionId: 'retained-session',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      sessionCreationTag, sessionCreationCorrespondence })).resolves.toMatchObject({ type: 'success' });
    expect(spawnSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('identity');
    expect(spawnSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('memoryEnabled');
    expect(spawnSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('allowedTools');
    expect(spawnSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('unlistedTools');
  });

  it('fails closed before spawn when duplicate launch references disagree with immutable correspondence', async () => {
    const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'unexpected-policy-spawn' }));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: 'creation-conflict',
    });
    const correspondence = SessionCreationCorrespondenceV1Schema.parse({
      v: 1,
      sessionCreationTag,
      recipe: {
        execution: { machineId: 'machine-exact', directory: { kind: 'path', path: '/tmp/project' } },
        organization: { folderId: null, tagIds: [] },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
        },
        modelSelection: null,
        profileId: 'profile-original',
        allowedTools: ['mcp__wilson-intake__*'],
        unlistedTools: 'deny',
        secretReferenceOverlay: {
          v: 1,
          bindings: {
            OPENAI_API_KEY: {
              ref: 'happier:shared-secret:v1:original',
              revision: 3,
            },
          },
        },
        requestedPermissionMode: null,
        agentModeId: null,
        configuration: null,
        connectedServices: null,
        capabilitySelection: null,
        transcriptStorage: null,
        terminal: null,
        agentSessionStartupInstructionsMarkerV1: null,
        checkout: null,
      },
    });

    for (const conflicting of [
      { allowedTools: ['Bash'], unlistedTools: 'deny' as const },
      { allowedTools: correspondence.recipe.allowedTools, unlistedTools: 'ask' as const },
      {
        profileId: 'profile-other',
        secretReferenceOverlay: correspondence.recipe.secretReferenceOverlay,
      },
      {
        profileId: correspondence.recipe.profileId,
        secretReferenceOverlay: {
          v: 1 as const,
          bindings: {
            OPENAI_API_KEY: {
              ref: 'happier:shared-secret:v1:other',
              revision: 4,
            },
          },
        },
      },
    ]) {
      await expect(handler({
        directory: '/tmp/project',
        backendTarget: {
          kind: 'backend',
          backendId: 'review-bot',
          configuredBackendId: 'review-bot',
          sourceKind: 'configured',
        },
        sessionCreationTag,
        sessionCreationCorrespondence: correspondence,
        ...conflicting,
      })).resolves.toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      });
    }

    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('rejects a malformed launch overlay before invoking the daemon spawn owner', async () => {
    const spawnSession = vi.fn();
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    await expect(handler({
      directory: '/tmp/project',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      profileId: 'profile-shared',
      secretReferenceOverlay: {
        v: 1,
        bindings: {
          OPENAI_API_KEY: {
            ref: 'not-a-canonical-reference',
            revision: 1,
          },
        },
      },
    })).resolves.toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('keeps private spawn request and result identities out of persistent diagnostics', async () => {
    const privateDirectory = '/Users/private-user/work/client-project';
    const privateMachineId = 'machine-private-identity';
    const privateProfileId = 'profile-private-identity';
    const privateBackendId = 'backend-private-identity';
    const privateEnvironmentKey = 'PRIVATE_CUSTOMER_TOKEN';
    const privateEnvironmentValue = 'private-environment-value';
    const privateSessionId = 'session-private-identity';
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: privateSessionId,
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    await handler({
      directory: privateDirectory,
      machineId: privateMachineId,
      profileId: privateProfileId,
      backendTarget: {
        kind: 'backend',
        backendId: privateBackendId,
        configuredBackendId: privateBackendId,
        sourceKind: 'configured',
      },
      environmentVariables: {
        [privateEnvironmentKey]: privateEnvironmentValue,
      },
    });

    const diagnostics = JSON.stringify(vi.mocked(logger.debug).mock.calls);
    for (const privateFact of [
      privateDirectory,
      privateMachineId,
      privateProfileId,
      privateBackendId,
      privateEnvironmentKey,
      privateEnvironmentValue,
      privateSessionId,
    ]) {
      expect(diagnostics).not.toContain(privateFact);
    }
    expect(logger.debug).toHaveBeenCalledWith(
      '[API MACHINE] Session spawn succeeded',
    );
  });

  it('derives a stable fresh-spawn nonce from the caller session id when none is provided', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-1',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const input = {
      directory: '/tmp/project',
      sessionId: 'pending-session-1',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    } as const;

    await handler(input);
    await handler(input);

    const firstSpawnNonce = spawnSession.mock.calls[0]?.[0].spawnNonce;
    const secondSpawnNonce = spawnSession.mock.calls[1]?.[0].spawnNonce;
    expect(firstSpawnNonce).toEqual(expect.any(String));
    expect(firstSpawnNonce).toBe(secondSpawnNonce);
  });

  it('carries current Codex selection through runtimeDescriptorV1 only', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-1',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    const result = await handler({
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });

    expect(result).toEqual({ type: 'success', sessionId: 'session-1' });
    const spawnOptions = spawnSession.mock.calls[0]?.[0];
    expect(spawnOptions?.runtimeDescriptorV1).toEqual({
      v: 1,
      agentId: 'codex',
      agent: { backendMode: 'acp' },
    });
    expect(spawnOptions).not.toHaveProperty('backendMode');
    expect(spawnOptions).not.toHaveProperty('codexBackendMode');
  });

  it('preserves exact opaque execution-authorization request-id bytes', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-1',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });

    await handler({
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      executionAuthorization: {
        provenance: 'user_request',
        requestId: ' request-1 ',
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      executionAuthorization: {
        provenance: 'user_request',
        requestId: ' request-1 ',
      },
    }));
  });

  it.each(['present_user', 'account_automation'] as const)(
    'retains the admitted %s authority when the receiving Resume adds requester attribution',
    async callerAuthority => {
      const sessionId = 'stopped-session';
      const handler = createSpawnNewSessionLifecycleActionHandler({
        ...nativeStartup,
        spawnSession: async options => options.executionAuthorization?.provenance === 'user_request'
          ? { type: 'success', sessionId }
          : projectSpawnValidationFailure('held_by_person'),
      });
      const result = await handler({
        type: 'resume-session', sessionId, directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        executionAuthorization: { provenance: 'user_request', requestId: 'send-to-stopped-session' },
      }, {
        callerAuthority,
        localActionContext: { requesterWorkAttributionV1: {
          serverId: 'home', accountId: 'requester', machineId: 'fixture-machine', installationId: 'fixture-installation',
        } },
      });
      expect(result).toMatchObject(callerAuthority === 'present_user'
        ? { type: 'success', sessionId }
        : { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
          errorDetail: { kind: 'launch_error', code: 'held_by_person' } });
    },
  );

  it('strictly parses, freezes, and forwards global Voice startup instructions for fresh spawn', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-voice',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const agentSessionStartupInstructionsV1 = {
      v: 1,
      id: 'happier.global_voice_agent',
      revision: 2,
      instructions: 'Global Voice startup instructions.',
    } as const;

    await expect(handler({
      directory: '/tmp/voice',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      agentSessionStartupInstructionsV1,
    })).resolves.toEqual({ type: 'success', sessionId: 'session-voice' });

    const forwarded = spawnSession.mock.calls[0]?.[0].agentSessionStartupInstructionsV1;
    expect(forwarded).toEqual(agentSessionStartupInstructionsV1);
    expect(forwarded).not.toBe(agentSessionStartupInstructionsV1);
    expect(Object.isFrozen(forwarded)).toBe(true);
  });

  it('rejects malformed startup instructions without forwarding or exposing their text', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success',
      sessionId: 'session-voice',
    } as const));
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession });
    const privateInstructionText = 'PRIVATE STARTUP INSTRUCTION SENTINEL';

    const result = await handler({
      directory: '/tmp/voice',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      agentSessionStartupInstructionsV1: {
        v: 1,
        id: 'happier.global_voice_agent',
        revision: 2,
        instructions: privateInstructionText,
        unexpected: true,
      },
    });

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'Invalid agent session startup instructions',
    });
    expect(JSON.stringify(result)).not.toContain(privateInstructionText);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it.each<{ phase: string; result: SpawnSessionResult }>([
    { phase: 'already-running runner', result: { type: 'success', sessionId: 'session-voice' } },
    { phase: 'accepted launch', result: { type: 'success', spawnNonce: 'resume-start', sessionIdStatus: 'pending' } },
    { phase: 'directory consent', result: { type: 'requestToApproveDirectoryCreation', directory: '/tmp/voice' } },
  ])('forwards startup instructions for the supported resume-session path and retains $phase custody', async ({ result }) => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => result);
    const handler = createSpawnNewSessionLifecycleActionHandler({ spawnSession, ...nativeStartup });
    const agentSessionStartupInstructionsV1 = {
      v: 1,
      id: 'happier.global_voice_agent',
      revision: 2,
      instructions: 'Global Voice startup instructions.',
    } as const;

    await expect(handler({
      type: 'resume-session',
      sessionId: 'session-voice',
      directory: '/tmp/voice',
      spawnNonce: 'resume-start',
      agentSessionStartupInstructionsV1,
    })).resolves.toEqual(result);

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'session-voice',
      agentSessionStartupInstructionsV1,
    }));
  });

  it('recreates a missing managed resume folder only with explicit request consent', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-resume-consent-'));
    try {
      const directories = createManagedSessionDirectories({ activeServerDir });
      const allocation = await directories.materializeForFreshSpawn({ sessionCreationTag: 'creation:resume-consent' });
      await directories.bind({ allocationId: allocation.allocationId, sessionId: 'managed-session' });
      await rm(allocation.directory, { recursive: true });
      // The process boundary consumes the real directory owner's preparation.
      const handler = createSpawnNewSessionLifecycleActionHandler({
        ...nativeStartup,
        spawnSession: async (options) => {
          const prepared = await directories.prepareForSpawn(options);
          return prepared.ok
            ? { type: 'success', sessionId: 'managed-session' }
            : { type: 'error', errorCode: prepared.errorCode, errorMessage: 'Managed folder missing' };
        },
      });
      for (const approvedNewDirectoryCreation of [undefined, false]) {
        await expect(handler({
          type: 'resume-session',
          sessionId: 'managed-session',
          directory: allocation.directory,
          ...(approvedNewDirectoryCreation === undefined ? {} : { approvedNewDirectoryCreation }),
        })).resolves.toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING });
        await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      await expect(handler({
        type: 'resume-session',
        sessionId: 'managed-session',
        directory: allocation.directory,
        approvedNewDirectoryCreation: true,
      })).resolves.toEqual({ type: 'success', sessionId: 'managed-session' });
      await expect(access(allocation.directory)).resolves.toBeUndefined();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('forwards admitted localActionContext.hostReviewedChild on spawnActionContext for reviewed target projects.open', async () => {
    const input = { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } };
    const target = { kind: 'machine' as const, machineId: 'guest' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'spawn-target-open', target, input };
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-home-proof', binding: {
      serverIdentityId: 'home', accountId: 'member', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId: 'session.spawn_new', requestId: 'spawn-target-open', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      machineId: 'guest', custodianAccountId: 'member', installationId: 'guest-installation', target, accountEncryptionMode: 'plain',
    } });
    const machineAdmission = { actorAccountId: 'member', custodianAccountId: 'member', machineId: 'guest',
      installationId: 'guest-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const verifyMachineAdmissionCurrent = async () => true;
    const openRequest = {
      serverId: 'home',
      machineId: 'guest',
      source: { kind: 'folder' as const, path: '/workspace' },
      materialization: { kind: 'attach' as const, targetManaged: { managedId: 'devcontainer-1', controller: { machineId: 'host', installationId: 'host-inst' } } },
    };
    const opened = {
      kind: 'opened' as const,
      workspace: {
        v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'ws-target',
        managedId: 'devcontainer-1', controller: { machineId: 'host', installationId: 'host-inst' }, rootPath: '/workspace',
      },
      directory: '/workspace',
      setup: 'notRequired' as const,
    };
    const executeChild = vi.fn(async () => ({ ok: true as const, result: opened }));
    const hostReviewedChild = createHostReviewedChildPortV1({
      actionId: 'session.spawn_new',
      input,
      context: { surface: 'ui', authority: 'present_user', runtimeAccountId: 'member', externalActionTarget: target, externalActionExecutionAuthorization: callerInputAuthorization },
      plan: { children: [{ action: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.action, role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role }] },
      reviewAdmitted: true,
      execute: executeChild,
    });

    // Path A: RPC session.spawn_new ingress + localActionContext.hostReviewedChild from cliActionDeps directTransport
    let launchedFromRpc: SpawnSessionOptions | undefined;
    const rpcHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedFromRpc = options;
      return { type: 'success', sessionId: 'session-target-open-rpc' };
    } });
    expect(await rpcHandler(input, {
      machineAdmission,
      verifyMachineAdmissionCurrent,
      callerInputAuthorization,
      originalActionEnvelope,
      localActionContext: { surface: 'ui', authority: 'present_user', hostReviewedChild },
    })).toMatchObject({ type: 'success', sessionId: 'session-target-open-rpc' });
    expect(launchedFromRpc?.spawnActionContext).toMatchObject({ callerInputAuthorization, originalActionEnvelope, machineAdmission });
    expect(launchedFromRpc?.spawnActionContext?.verifyMachineAdmissionCurrent).toBe(verifyMachineAdmissionCurrent);
    expect(launchedFromRpc?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    await expect(invokeReviewedProjectOpen({
      request: openRequest,
      role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
      invokeReviewedChild: launchedFromRpc?.spawnActionContext?.hostReviewedChild?.invoke,
    })).resolves.toEqual({ ok: true, opened });
    expect(executeChild).toHaveBeenCalledTimes(1);

    // Path B: in-process directTransport (e.g. sessionServerStartMachineBinding) carrying localActionContext.hostReviewedChild without top-level RPC envelope
    let launchedFromDirect: SpawnSessionOptions | undefined;
    const directHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedFromDirect = options;
      return { type: 'success', sessionId: 'session-target-open-direct' };
    } });
    expect(await directHandler(input, {
      localActionContext: { surface: 'cli', authority: 'account_automation', serverId: 'home', hostReviewedChild },
    })).toMatchObject({ type: 'success', sessionId: 'session-target-open-direct' });
    expect(launchedFromDirect?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedFromDirect?.spawnActionContext?.callerInputAuthorization).toBeUndefined();
    await expect(invokeReviewedProjectOpen({
      request: openRequest,
      role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
      invokeReviewedChild: launchedFromDirect?.spawnActionContext?.hostReviewedChild?.invoke,
    })).resolves.toEqual({ ok: true, opened });
    expect(executeChild).toHaveBeenCalledTimes(2);

    // Half-bound callerInputAuthorization without originalActionEnvelope must not be promoted into spawnActionContext
    let launchedHalfBound: SpawnSessionOptions | undefined;
    const halfBoundHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedHalfBound = options;
      return { type: 'success', sessionId: 'session-half-bound' };
    } });
    expect(await halfBoundHandler(input, {
      callerInputAuthorization,
      localActionContext: { surface: 'cli', authority: 'account_automation', hostReviewedChild },
    })).toMatchObject({ type: 'success', sessionId: 'session-half-bound' });
    expect(launchedHalfBound?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedHalfBound?.spawnActionContext?.callerInputAuthorization).toBeUndefined();
    expect(launchedHalfBound?.spawnActionContext?.externalActionExecutionAuthorization).toBeUndefined();
    expect(launchedHalfBound?.spawnActionContext?.originalActionEnvelope).toBeUndefined();

    // Vice-versa RPC half-bound: originalActionEnvelope without callerInputAuthorization must not leak
    let launchedRpcEnvelopeOnly: SpawnSessionOptions | undefined;
    const rpcEnvelopeOnlyHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedRpcEnvelopeOnly = options;
      return { type: 'success', sessionId: 'session-rpc-envelope-only' };
    } });
    expect(await rpcEnvelopeOnlyHandler(input, {
      originalActionEnvelope,
      localActionContext: { surface: 'cli', authority: 'account_automation', hostReviewedChild },
    })).toMatchObject({ type: 'success', sessionId: 'session-rpc-envelope-only' });
    expect(launchedRpcEnvelopeOnly?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedRpcEnvelopeOnly?.spawnActionContext?.originalActionEnvelope).toBeUndefined();
    expect(launchedRpcEnvelopeOnly?.spawnActionContext?.externalActionExecutionAuthorization).toBeUndefined();

    // Cross-source mismatch: unpaired RPC originalActionEnvelope + localActionContext.externalActionExecutionAuthorization must not pair
    let launchedCrossSource: SpawnSessionOptions | undefined;
    const crossSourceHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedCrossSource = options;
      return { type: 'success', sessionId: 'session-cross-source' };
    } });
    expect(await crossSourceHandler(input, {
      originalActionEnvelope,
      localActionContext: {
        surface: 'cli',
        authority: 'account_automation',
        externalActionExecutionAuthorization: callerInputAuthorization,
        hostReviewedChild,
      },
    })).toMatchObject({ type: 'success', sessionId: 'session-cross-source' });
    expect(launchedCrossSource?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedCrossSource?.spawnActionContext?.originalActionEnvelope).toBeUndefined();
    expect(launchedCrossSource?.spawnActionContext?.externalActionExecutionAuthorization).toBeUndefined();

    // directTransport localActionContext half-bound vs paired authorization/envelope
    // (a) only externalActionExecutionAuthorization (no originalActionEnvelope)
    let launchedLocalAuthOnly: SpawnSessionOptions | undefined;
    const localAuthOnlyHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedLocalAuthOnly = options;
      return { type: 'success', sessionId: 'session-local-auth-only' };
    } });
    expect(await localAuthOnlyHandler(input, {
      localActionContext: {
        surface: 'cli',
        authority: 'account_automation',
        externalActionExecutionAuthorization: callerInputAuthorization,
        hostReviewedChild,
      },
    })).toMatchObject({ type: 'success', sessionId: 'session-local-auth-only' });
    expect(launchedLocalAuthOnly?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedLocalAuthOnly?.spawnActionContext?.externalActionExecutionAuthorization).toBeUndefined();
    expect(launchedLocalAuthOnly?.spawnActionContext?.originalActionEnvelope).toBeUndefined();

    // (b) only originalActionEnvelope (no externalActionExecutionAuthorization)
    let launchedLocalEnvOnly: SpawnSessionOptions | undefined;
    const localEnvOnlyHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedLocalEnvOnly = options;
      return { type: 'success', sessionId: 'session-local-env-only' };
    } });
    expect(await localEnvOnlyHandler(input, {
      localActionContext: {
        surface: 'cli',
        authority: 'account_automation',
        originalActionEnvelope,
        hostReviewedChild,
      },
    })).toMatchObject({ type: 'success', sessionId: 'session-local-env-only' });
    expect(launchedLocalEnvOnly?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedLocalEnvOnly?.spawnActionContext?.externalActionExecutionAuthorization).toBeUndefined();
    expect(launchedLocalEnvOnly?.spawnActionContext?.originalActionEnvelope).toBeUndefined();

    // (c) both externalActionExecutionAuthorization and originalActionEnvelope present in localActionContext
    let launchedLocalPaired: SpawnSessionOptions | undefined;
    const localPairedHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedLocalPaired = options;
      return { type: 'success', sessionId: 'session-local-paired' };
    } });
    expect(await localPairedHandler(input, {
      localActionContext: {
        surface: 'cli',
        authority: 'account_automation',
        externalActionExecutionAuthorization: callerInputAuthorization,
        originalActionEnvelope,
        hostReviewedChild,
      },
    })).toMatchObject({ type: 'success', sessionId: 'session-local-paired' });
    expect(launchedLocalPaired?.spawnActionContext?.hostReviewedChild).toBe(hostReviewedChild);
    expect(launchedLocalPaired?.spawnActionContext?.externalActionExecutionAuthorization).toBe(callerInputAuthorization);
    expect(launchedLocalPaired?.spawnActionContext?.originalActionEnvelope).toBe(originalActionEnvelope);

    // Reviewed child context must never inherit the parent's localActionContext.hostReviewedChild port
    let launchedReviewedChildRpc: SpawnSessionOptions | undefined;
    const reviewedChildRpcHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedReviewedChildRpc = options;
      return { type: 'success', sessionId: 'session-reviewed-child-rpc' };
    } });
    expect(await reviewedChildRpcHandler(input, {
      machineAdmission,
      verifyMachineAdmissionCurrent,
      callerInputAuthorization,
      originalActionEnvelope,
      reviewedChildActionContext: {},
      localActionContext: { surface: 'ui', authority: 'present_user', hostReviewedChild },
    } as Parameters<typeof reviewedChildRpcHandler>[1])).toMatchObject({ type: 'success', sessionId: 'session-reviewed-child-rpc' });
    expect(launchedReviewedChildRpc?.spawnActionContext?.hostReviewedChild).toBeUndefined();

    let launchedReviewedChildDirect: SpawnSessionOptions | undefined;
    const reviewedChildDirectHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedReviewedChildDirect = options;
      return { type: 'success', sessionId: 'session-reviewed-child-direct' };
    } });
    expect(await reviewedChildDirectHandler(input, {
      localActionContext: { surface: 'cli', authority: 'account_automation', hostReviewedChild, reviewedChildActionContext: {} },
    })).toMatchObject({ type: 'success', sessionId: 'session-reviewed-child-direct' });
    expect(launchedReviewedChildDirect?.spawnActionContext).toBeUndefined();
  });

  it('fails closed with credential_scope_denied when hostReviewedChild is absent from localActionContext', async () => {
    const input = { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } };
    const target = { kind: 'machine' as const, machineId: 'guest' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'spawn-no-child', target, input };
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-home-proof', binding: {
      serverIdentityId: 'home', accountId: 'member', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId: 'session.spawn_new', requestId: 'spawn-no-child', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      machineId: 'guest', custodianAccountId: 'member', installationId: 'guest-installation', target, accountEncryptionMode: 'plain',
    } });
    const openRequest = {
      serverId: 'home',
      machineId: 'guest',
      source: { kind: 'folder' as const, path: '/workspace' },
      materialization: { kind: 'attach' as const, targetManaged: { managedId: 'devcontainer-1', controller: { machineId: 'host', installationId: 'host-inst' } } },
    };

    // Case 1: remote spawn-happy-session with authorization/envelope but no hostReviewedChild
    let launchedRemote: SpawnSessionOptions | undefined;
    const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedRemote = options;
      return { type: 'success', sessionId: 'session-remote' };
    } });
    expect(await handler(input, { callerInputAuthorization, originalActionEnvelope })).toMatchObject({ type: 'success' });
    expect(launchedRemote?.spawnActionContext?.hostReviewedChild).toBeUndefined();
    await expect(invokeReviewedProjectOpen({
      request: openRequest,
      role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
      invokeReviewedChild: launchedRemote?.spawnActionContext?.hostReviewedChild?.invoke,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'credential_scope_denied',
      error: 'credential_scope_denied',
      effectAttempted: false,
    });

    // Case 2: localActionContext without hostReviewedChild and without authorization/envelope
    let launchedLocal: SpawnSessionOptions | undefined;
    const localHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
      launchedLocal = options;
      return { type: 'success', sessionId: 'session-local' };
    } });
    // Authored DTO cannot smuggle hostReviewedChild
    expect(await localHandler({ ...input, hostReviewedChild: { invoke: async () => ({ ok: true, result: {} }) } }, {
      localActionContext: { surface: 'cli', authority: 'present_user' },
    })).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST });
    expect(launchedLocal).toBeUndefined();

    // Valid spawn with localActionContext lacking hostReviewedChild yields no spawnActionContext and fails closed
    expect(await localHandler(input, {
      localActionContext: { surface: 'cli', authority: 'present_user' },
    })).toMatchObject({ type: 'success' });
    expect(launchedLocal?.spawnActionContext).toBeUndefined();
    await expect(invokeReviewedProjectOpen({
      request: openRequest,
      role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
      invokeReviewedChild: launchedLocal?.spawnActionContext?.hostReviewedChild?.invoke,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'credential_scope_denied',
      error: 'credential_scope_denied',
      effectAttempted: false,
    });
  });

  describe('another person started on this Machine', () => {
    const input = { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } };
    const target = { kind: 'machine' as const, machineId: 'owner-machine' };
    const originalActionEnvelope = { v: 1 as const, requestId: 'restricted-start', target, input };
    const admit = (starter: 'restricted guest' | 'full guest' | 'owner') => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-root', binding: {
      serverIdentityId: 'home', accountId: starter === 'owner' ? 'owner' : 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId: 'session.spawn_new', requestId: 'restricted-start', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      machineId: 'owner-machine', custodianAccountId: 'owner', installationId: 'owner-installation', target, accountEncryptionMode: 'plain',
      ...(starter === 'restricted guest' ? { restrictedTarget: true } : {}),
    } });
    // Process launch is the boundary: each case records whether, and with what scope, the daemon was asked to start.
    const run = async (context: Parameters<ReturnType<typeof createSpawnNewSessionLifecycleActionHandler>>[1]) => {
      const launched: SpawnSessionOptions[] = [];
      const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: 'home', spawnSession: async options => {
        launched.push(options);
        return { type: 'success', sessionId: 'started' };
      } });
      return { result: await handler(input, context), launched };
    };
    const ui = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home' };

    it('launches a Restricted start scoped to its person from the pair the Machine admitted', async () => {
      const restricted = admit('restricted guest');
      const admitted = await run({ localActionContext: { ...ui, externalActionExecutionAuthorization: restricted, originalActionEnvelope } });
      expect(admitted.result).toMatchObject({ type: 'success', sessionId: 'started' });
      expect(admitted.launched[0]?.spawnActionContext?.externalActionExecutionAuthorization).toBe(restricted);
    });

    it.each([
      ['Restricted', 'local', 'restricted guest'], ['Restricted', 'RPC', 'restricted guest'],
      ['Full', 'local', 'full guest'], ['Full', 'RPC', 'full guest'],
    ] as const)('refuses a %s start whose %s envelope was lost, before any launch, instead of starting it as the owner', async (_class, source, starter) => {
      const authorization = admit(starter);
      const lost = await run(source === 'local'
        ? { localActionContext: { ...ui, externalActionExecutionAuthorization: authorization } }
        : { callerInputAuthorization: authorization });
      expect(lost.result).toMatchObject({ type: 'error', errorDetail: { code: 'credential_scope_denied' } });
      expect(lost.launched).toEqual([]);
    });

    it('refuses a Full start without its own admission, also when its Preset was opened before', async () => {
      const refused = await run({ localActionContext: { ...ui, externalActionExecutionAuthorization: admit('full guest'), originalActionEnvelope,
        admittedPresetSecretBindingsV1: { requirements: [], bindings: {} } } });
      expect(refused.result).toMatchObject({ type: 'error', errorDetail: { code: 'credential_scope_denied' } });
      expect(refused.launched).toEqual([]);
    });

    it("keeps the Machine owner's own start unscoped", async () => {
      const own = await run({ localActionContext: { ...ui, externalActionExecutionAuthorization: admit('owner') } });
      expect(own.result).toMatchObject({ type: 'success', sessionId: 'started' });
      expect(own.launched[0]?.spawnActionContext).toBeUndefined();
    });
  });
});
