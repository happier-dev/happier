import { beforeEach, expect, it, vi } from 'vitest';

// The daemon's control route is another process; it prepares and releases the home.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
  release: vi.fn<typeof import('@/daemon/controlClient')['releaseExecutionRunConnectedServices']>(),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  releaseExecutionRunConnectedServices: daemon.release,
}));

import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';

beforeEach(() => {
  daemon.prepare.mockReset().mockResolvedValue({ ok: true, result: { activationId: 'home-activation', env: {} } } as never);
  daemon.release.mockReset();
});

it.each([
  { scenario: 'releases', release: async () => ({ ok: true, released: true }) },
  { scenario: 'cannot release', release: async () => { throw new Error('Release failed'); } },
])('keeps the preparation failure when it $scenario the prepared Agent home', async ({ release }) => {
  daemon.release.mockImplementation(release as never);
  const refused = new Error('The Agent account launch was refused');
  const createExecutionRunBackend = vi.fn();
  const resolution = { backendId: 'codex', agentId: 'codex', provenance: 'first_party', backend: { id: 'codex', agentId: 'codex' },
    agent: { id: 'codex', provenance: 'first_party',
      catalogEntry: { prepareConnectedAccountLaunchEnvironment: () => { throw refused; } } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend } }, executionSurfaces: {}, diagnostics: [] };
  const runtime = createExecutionRunRuntime({ cwd: '/repo', scope: 'session_owned', runId: 'run-with-home', backendId: 'codex',
    launchAuthority: 'requester', runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    permissionMode: 'default', connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
    engineRegistry: { resolveForBackendId: async () => resolution, resolveForAgentTarget: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });

  await expect(runtime.provisionRuntime()).rejects.toBe(refused);

  expect(createExecutionRunBackend).not.toHaveBeenCalled();
  expect(daemon.release).toHaveBeenCalledTimes(1);
  expect(daemon.release).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-with-home', activationId: 'home-activation' }));
});

it.each([
  { scope: 'detached', home: '/guest/native-home' },
  { scope: 'session_owned', home: '/guest/native-home' },
  { scope: 'detached', home: undefined },
] as const)('uses only the guest’s admitted Gemini home ($scope, $home)', async ({ scope, home }) => {
  const env = home === undefined ? {} : { GEMINI_CLI_HOME: home };
  daemon.prepare.mockResolvedValue({ ok: true, result: { activationId: 'guest-home', env } } as never);
  const stopped = new Error('Stopped at the Agent process boundary');
  let launchEnvironment: ReturnType<typeof buildLaunchEnvironment> | undefined;
  const resolution = { backendId: 'gemini', agentId: 'gemini', provenance: 'first_party', backend: { id: 'gemini', agentId: 'gemini' },
    agent: { id: 'gemini', provenance: 'first_party', catalogEntry: {
      getConnectedServiceStateSharingDescriptor: async () => ({ nativeHome: { environmentKey: 'GEMINI_CLI_HOME' } }),
      // An Agent preference may fall back to the computer owner's home.
      resolveSessionRuntimePreferences: async () => ({ environmentVariables: { GEMINI_CLI_HOME: '/machine-owner-home' } }),
    } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
      launchEnvironment = buildLaunchEnvironment(options);
      throw stopped;
    } } }, executionSurfaces: {}, diagnostics: [] };
  const launch = { launchAuthority: 'requester' } as const;
  const runtime = createExecutionRunRuntime({ ...launch, cwd: '/repo', scope, runId: 'guest-run', backendId: 'gemini',
    permissionMode: 'default', connectedServices: null,
    start: { intent: 'agent', retentionPolicy: 'resumable' }, engineRegistry: { resolveForBackendId: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });

  await runInHostedSessionScope({ environment: {
    ...process.env, HOME: '/machine-owner-home', GEMINI_CLI_HOME: '/machine-owner-home', GEMINI_API_KEY: 'machine-owner-key',
  } }, async () => {
    await expect(runtime.provisionRuntime()).rejects.toBe(stopped);
  });
  expect(launchEnvironment?.values.GEMINI_CLI_HOME).toBe(home);
  expect(launchEnvironment?.values).not.toHaveProperty('GEMINI_API_KEY');
});
