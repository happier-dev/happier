import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createExecutionRunNativeOperationOwner } from '@/daemon/agentRuntime/executionRunNativeOperation';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { CODEX_PROVIDER_OWNED_ENV_KEYS } from '../../../../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';
import { redactTranscriptSecrets, runInExecutionRunTranscriptSecretScope, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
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
  secretReferenceEnvironment?: Readonly<Record<string, string>>,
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
  const runtime = createExecutionRunRuntime({ launchAuthority: 'installed_account', cwd: '/repo', scope, runId: 'run-inherited-key', backendId: 'codex',
    permissionMode: 'default', connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
    ...(secretReferenceEnvironment ? { secretReferenceEnvironment } : {}),
    ...(prepareRunTeamCredentialProviderBinding ? {
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'resource-1', teamId: 'team-1',
        expectedResourceRevision: 3, agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
        modelId: 'model-1', deliveryMode: 'brokered' },
      prepareRunTeamCredentialProviderBinding,
    } : {}),
    engineRegistry: { resolveForBackendId: async () => resolution, contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });
  if (prepareRunTeamCredentialProviderBinding || secretReferenceEnvironment) {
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
    providerEnvironmentKeys: CODEX_PROVIDER_OWNED_ENV_KEYS, sessionAccountId: 'owner',
    machine: { readMemberFolderOwner: async () => null,
      prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); } } });
  try { return await owner.prepareNativeOperation('/repo', lifetime.signal, 'run-inherited-key',
    { env, sessionEnvironmentKeys: ['OPENAI_API_KEY'] }); }
  finally { await owner.disposeNativeOperation(); }
}

const binding = { providerBinding: {
  source: { kind: 'team_resource', resourceId: 'resource-1', resourceRevision: 3 },
  model: { id: 'model-1', name: 'Model 1' },
  upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:43123/v1', credential: 'apiKey' },
  materialization: { v: 1, kind: 'spawnEnv' },
} as const, environmentOverlay: [], additionalRedactionValues: [] };

describe.each(['session_owned', 'detached'] as const)('%s Run on a computer with an exported Provider key', scope => {
  it('passes the exported key on when nothing is picked', async () => {
    const launch = await openRun(scope);
    expect(Object.keys(launch.values)).toEqual(expect.arrayContaining(['OPENAI_API_KEY', 'HTTPS_PROXY']));
    if (scope === 'session_owned') await expect(admit(launch.values)).resolves.toMatchObject({ workingDirectory: '/repo' });
  });

  it.each([
    { picked: 'another key', team: false },
    { picked: 'a Provider', team: true },
  ])('keeps the exported key out when $picked is picked', async ({ team }) => {
    const launch = team ? await openRun(scope, async () => ({ ...binding, cleanup: async () => {} }))
      : await openRun(scope, undefined, { CODEX_API_KEY: 'picked' });
    expect(Object.keys(launch.values)).toContain('HTTPS_PROXY');
    expect(Object.keys(launch.values)).not.toContain('OPENAI_API_KEY');
    expect(launch.unset).toContain('OPENAI_API_KEY');
    if (!team) expect(launch.values.CODEX_API_KEY).toBe('picked');
  });

  it("uses a picked Provider, not the Preset's saved key, and keeps its other secrets", async () => {
    const launch = await openRun(scope, async () => ({ ...binding, cleanup: async () => {} }),
      { CODEX_API_KEY: 'the-preset-own-key', DEPLOY_TOKEN: 'deploy' });
    expect(Object.keys(launch.values)).not.toContain('CODEX_API_KEY');
    expect(launch.values.DEPLOY_TOKEN).toBe('deploy');
  });
});

it.each(['session_owned', 'detached'] as const)("keeps the picked Provider's key out of what a %s Run writes", async scope => {
  await runInExecutionRunTranscriptSecretScope(new Map(), async () => {
    await openRun(scope, async () => ({ ...binding, additionalRedactionValues: ['fixture-run-provider-key'], cleanup: async () => {} }));
    expect(redactTranscriptSecrets('Using fixture-run-provider-key now.')).toBe(`Using ${TRANSCRIPT_SECRET_REDACTED} now.`);
  });
});

it('preserves a Run startup refusal when the provider resource fails to close', async () => {
  const cleanup = vi.fn(async () => { throw new Error('Injected provider cleanup failure'); });
  await openRun('detached', async () => ({ ...binding, cleanup }));
  expect(cleanup).toHaveBeenCalledOnce();
});
