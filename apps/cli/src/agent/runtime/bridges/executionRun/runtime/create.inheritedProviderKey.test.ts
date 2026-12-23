import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createExecutionRunNativeOperationOwner } from '@/daemon/agentRuntime/executionRunNativeOperation';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { CODEX_PROVIDER_OWNED_ENV_KEYS } from '../../../../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { createExecutionRunCodedError, projectExecutionRunError } from '../errors';

const providerRequirements = { acceptsProtocols: ['openai-responses'], required: { streaming: true },
  credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
  authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [...CODEX_PROVIDER_OWNED_ENV_KEYS] },
  materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true };

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'dummy-value');
  vi.stubEnv('HTTPS_PROXY', 'http://proxy.test:3128');
});
afterEach(() => { vi.unstubAllEnvs(); });

/** Stops at the Agent boundary and returns the launch environment the Agent would be opened with. */
async function openRun(
  scope: 'session_owned' | 'detached',
  prepareRunTeamCredentialProviderBinding?: Parameters<typeof createExecutionRunRuntime>[0]['prepareRunTeamCredentialProviderBinding'],
) {
  let launch: ReturnType<typeof buildLaunchEnvironment> | undefined;
  const stopped = createExecutionRunCodedError('provider_start_refused', 'Stop at the Agent boundary');
  const resolution = { backendId: 'codex', agentId: 'codex', provenance: 'first_party',
    runtimeOwner: { selected: { kind: 'plugin_engine' } }, backend: { id: 'codex', agentId: 'codex' },
    agent: { id: 'codex', provenance: 'first_party', definition: { providerRequirements } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      launch = buildLaunchEnvironment(options);
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const runtime = createExecutionRunRuntime({ cwd: '/repo', scope, runId: 'run-inherited-key', backendId: 'codex',
    permissionMode: 'default', connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
    ...(prepareRunTeamCredentialProviderBinding ? {
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
        expectedResourceRevision: 3, agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
        modelId: 'model-1', deliveryMode: 'brokered' },
      prepareRunTeamCredentialProviderBinding,
    } : {}),
    engineRegistry: { resolveForBackendId: async () => resolution, contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  if (prepareRunTeamCredentialProviderBinding) {
    const failure = await runtime.provisionRuntime().catch((error: unknown) => error);
    expect(projectExecutionRunError(failure)).toMatchObject({ code: 'provider_start_refused' });
  } else {
    await expect(runtime.provisionRuntime()).rejects.toBe(stopped);
  }
  if (!launch) throw new Error('The Agent boundary was not reached');
  return launch;
}

/** The daemon's real admission of the child launch, for the Machine owner's own Session Agent. */
async function admit(env: Readonly<Record<string, string>>) {
  const lifetime = new AbortController();
  const owner = createExecutionRunNativeOperationOwner({ ingress: { signal: lifetime.signal },
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    resolveRequesterIdentity: async () => ({ kind: 'isolated', separationRequired: false,
      requester: { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' } }),
    providerEnvironmentKeys: CODEX_PROVIDER_OWNED_ENV_KEYS,
    machine: { readMemberFolderOwner: async () => null,
      prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); } } });
  try { return await owner.prepareNativeOperation('/repo', lifetime.signal, 'run-inherited-key', { env }); }
  finally { await owner.disposeNativeOperation(); }
}

it('starts a Session’s Codex Run without the host’s inherited Provider key', async () => {
  const launch = await openRun('session_owned');
  expect(Object.keys(launch.values)).not.toContain('OPENAI_API_KEY');
  expect(Object.keys(launch.values)).toContain('HTTPS_PROXY');
  await expect(admit(launch.values)).resolves.toMatchObject({ workingDirectory: '/repo' });
});

it('keeps a Provider key the person set for the Session', async () => {
  vi.stubEnv(HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify(['OPENAI_API_KEY']));
  expect(Object.keys((await openRun('session_owned')).values)).toContain('OPENAI_API_KEY');
});

it('resolves a detached Run’s launch values separately', async () => {
  expect(Object.keys((await openRun('detached')).values)).toContain('OPENAI_API_KEY');
});

it('preserves a Run startup refusal when the provider resource fails to close', async () => {
  const cleanup = vi.fn(async () => { throw new Error('Injected provider cleanup failure'); });
  await openRun('detached', async () => ({
    providerBinding: {
      source: { kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 3 },
      model: { id: 'model-1', name: 'Model 1' },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:43123/v1', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' },
    },
    environmentOverlay: [],
    additionalRedactionValues: [],
    cleanup,
  }));
  expect(cleanup).toHaveBeenCalledOnce();
});
